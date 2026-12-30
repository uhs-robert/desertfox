// Injects a bundle into a frame on request. The content script asks once per document, and a second ask
// while the first is still running joins it, so a bundle never runs twice because keys arrived during the load.

import { is_bundle_name } from "../shared/bundles.ts";
import type { BundleName } from "../shared/bundles.ts";
import type { RunResponse } from "../shared/messages/content.ts";

// The document id tells a new page in a frame from the one it replaced, so a request from the new page never joins a load of the old one.
// `in_extension_page` is set for a help, Settings or new tab page, which Firefox will not take an injection into.
// `chat` is set for the AI chatbot's page, which no `executeScript` of a tab reaches: the module loads the bundle (`chat_page.ts`).
export type BundleTarget = { tab_id: number; frame_id: number; document_id: string; in_extension_page: boolean; chat?: true };

export type BundleLoaderDeps = {
  inject: (target: BundleTarget, file: string) => Promise<void>;
  // Asks an extension page to add the script tag itself. Resolves once the script has run.
  add_script_tag: (target: BundleTarget, file: string) => Promise<void>;
  // Asks the browser module to load the bundle into the chatbot's page. `retry`: the page's word that an earlier ok left the bundle unregistered.
  load_chat?: (target: BundleTarget, name: BundleName, retry: boolean) => Promise<void>;
  // Whether the sender is one of this add-on's own top-level pages (`is_extension_page`).
  is_extension_page: (sender: LoadSender) => boolean;
  // Firefox can leave an injection into a navigating frame unanswered. Past this the load fails, so the page stops holding keys.
  timeout_ms: number;
};

// The sender of a runtime message. Firefox sets `documentId`, and the bundled types do not list it.
export type LoadSender = { surface_kind?: string | undefined; id?: string | undefined; url?: string | undefined; tab?: { id?: number | undefined; url?: string | undefined } | undefined; frameId?: number | undefined; documentId?: string | undefined };

const failure = (message: string): RunResponse => ({ ok: false, refusal: { id: "desertfox", message } });

export function create_bundle_loader(deps: BundleLoaderDeps) {
  const in_flight = new Map<string, Promise<RunResponse>>();

  async function inject_with_deadline(target: BundleTarget, name: BundleName, retry: boolean): Promise<RunResponse> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<RunResponse>((resolve) => {
      timer = setTimeout(() => resolve(failure(`DesertFox could not load ${name}: no answer in ${deps.timeout_ms} ms`)), deps.timeout_ms);
    });
    const injected = (target.chat ? (deps.load_chat?.(target, name, retry) ?? Promise.reject(new Error("no chatbot page support"))) : (target.in_extension_page ? deps.add_script_tag : deps.inject)(target, `${name}.js`))
      .then((): RunResponse => (target.chat ? { ok: true, check: true } : { ok: true }))
      .catch((error: unknown) => failure(`DesertFox could not load ${name}: ${error instanceof Error ? error.message : String(error)}`));
    try {
      return await Promise.race([injected, deadline]);
    } finally {
      clearTimeout(timer);
    }
  }

  // A retry never joins a load that is running: that load's answer is the one the page found wanting.
  function load(target: BundleTarget, name: BundleName, retry = false): Promise<RunResponse> {
    const key = `${target.tab_id}:${target.frame_id}:${target.document_id}:${name}${retry ? ":retry" : ""}`;
    const joined = in_flight.get(key);
    if (joined) return joined;
    const attempt = inject_with_deadline(target, name, retry).finally(() => {
      if (in_flight.get(key) === attempt) in_flight.delete(key);
    });
    in_flight.set(key, attempt);
    return attempt;
  }

  return {
    load,
    // The entry for a `load_bundle` message. The name is checked here because the sender is a page script.
    // `retry` is honored for the chatbot's page alone. A tab's bundle that registered nothing is the bundle's own gap, and a second run would only repeat it.
    answer: (sender: LoadSender, name: unknown, retry?: unknown): Promise<RunResponse> => {
      if (sender.tab?.id === undefined || !is_bundle_name(name)) return Promise.resolve(failure("DesertFox: unknown bundle request"));
      if (sender.surface_kind === "chat") return load({ tab_id: sender.tab.id, frame_id: sender.frameId ?? 0, document_id: sender.documentId ?? "", in_extension_page: false, chat: true }, name, retry === true);
      if (retry === true) return Promise.resolve({ ok: true });
      return load({ tab_id: sender.tab.id, frame_id: sender.frameId ?? 0, document_id: sender.documentId ?? "", in_extension_page: deps.is_extension_page(sender) }, name);
    },
  };
}
