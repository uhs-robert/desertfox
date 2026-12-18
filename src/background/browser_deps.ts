// The Firefox side of the router and the startup: each function wraps one browser call.

import { title_for_address } from "./bookmark_title.ts";
import type { CommandDef } from "../shared/command.ts";
import type { MergedConfig } from "../shared/config.ts";
import { engine_of_page } from "../shared/engines/index.ts";
import type { PageInfo } from "../shared/engines/index.ts";
import { DEFAULT_CONTAINER_NAME, DEFAULT_COOKIE_STORE_ID } from "../shared/container_store.ts";
import type { ContainerStore, Refusal, BackgroundToContent, EditorDone, TabAnswer, ToastKind } from "../shared/messages/index.ts";
import type { EnumSources } from "../shared/registry/check_args.ts";
import { is_dynamic_values } from "../shared/registry/params.ts";
import { registry } from "../shared/registry/builtin.ts";
import { runs_with_empty } from "./availability.ts";
import { create_bundle_loader } from "./bundle_loader.ts";
import { browser_module_call } from "./browser_module_call.ts";
import { with_address_bar } from "./browser_module_run.ts";
import type { BundleLoaderDeps, LoadSender } from "./bundle_loader.ts";
import type { StepRoutes } from "./tab_steps.ts";
import { is_extension_page } from "./extension_page.ts";
import type { ImageDeps, ImageKind } from "./image_actions.ts";
import { create_load_log } from "./load_log.ts";
import { browser_timing_log } from "./timing_browser.ts";
import type { RepeatMemory } from "./repeat_memory.ts";
import type { ReinjectDeps } from "./reload.ts";
import { BUNDLE_LOADS_STORAGE_KEY, DISABLED_STORAGE_KEY } from "../shared/config/storage_keys.ts";
import { deliver_refusal, deliver_toast } from "./refusal.ts";
import type { RouterDeps } from "./router.ts";
import { ask_page_bundle, ask_selection, cleaned_module_selection } from "./selection_ask.ts";
import type { SelectionAskDeps } from "./selection_ask.ts";
import { browser_jump_store } from "./jump_store.ts";
import { in_browser_is_other_addon_page } from "./text_origin.ts";
import type { SnippetDeps } from "./snippets.ts";
import { is_surface_frame } from "./surfaces.ts";
import { best_effort, ignore_refusal, refused_as } from "../shared/swallow.ts";

declare const browser: MessagingBrowser;

// A locked page has no content script, so a send to it fails first and then goes through the browser module (`browser_module_rpc.ts`). Unset while the module is not wired.
// A surface (`surfaces.ts`) is reached by its frame id through the module alone, and nothing about a tab ever stands in for it.
type LockedTabs = { is_locked_tab: (tab_id: number) => Promise<boolean>; send_to_locked_tab: (tab_id: number, message: unknown, frame_id?: number) => Promise<unknown>; send_to_surface?: (frame_id: number, message: unknown) => Promise<unknown>; is_live_surface?: (frame_id: number) => Promise<boolean> };
let locked_tabs: LockedTabs | undefined;
export const reach_locked_tabs = (route: LockedTabs): void => {
  locked_tabs = route;
};

// The AI chatbot's page (`chat_page.ts`) is a surface that no `tabs.sendMessage` to a frame reaches. Its frame ids go to it, and its bundles load through the module.
type ChatRoute = { owns: (frame_id: number) => Promise<boolean>; send: (frame_id: number, message: unknown) => Promise<unknown>; load: (document_id: string, name: string, retry: boolean) => Promise<void>; each_frame: () => Promise<number[]> };
let chat_route: ChatRoute | undefined;
export const reach_chat_pages = (route: ChatRoute): void => {
  chat_route = route;
};
// A message for every chatbot page that is up, as `tree_updated` goes to every tab. Not awaited by the caller.
export async function send_to_chat_pages(message: BackgroundToContent): Promise<void> {
  for (const frame_id of (await chat_route?.each_frame()) ?? []) void best_effort(send_to_tab(-1, message, frame_id));
}

// Resolves when the browser module snapshot write that a config change started is done (`settled` of `browser_module_rpc.ts`). Unset while the module is not wired.
let snapshot_settled: (() => Promise<void>) | undefined;
export const reach_snapshot_settled = (settled: (() => Promise<void>) | undefined): void => {
  snapshot_settled = settled;
};
export const wait_for_snapshot = (): Promise<void> => snapshot_settled?.() ?? Promise.resolve();

// The status bar's message slot, which the browser module owns. Unset while the module is not wired.
type BarToasts = { show_toast: (tab_id: number, is_private: boolean, allow_private: boolean, text: string, kind: ToastKind) => Promise<boolean> };
let bar_toasts: BarToasts | undefined;
export const reach_bar_toasts = (route: BarToasts): void => {
  bar_toasts = route;
};

// A private tab's text reaches the bar only where the extension may run in private windows, as the module's own bar needs.
// The bar draws only the selected tab, and fullscreen hides it. A minimized window shows nothing either. Customize mode is not seen here and keeps the notice off (see the design doc).
export const bar_shows_tab = (tab: { active?: boolean | undefined }, window_state: string | undefined): boolean => tab.active === true && window_state !== "fullscreen" && window_state !== "minimized";

async function show_in_bar(tab_id: number, text: string, kind: ToastKind): Promise<boolean> {
  return refused_as(show_in_bar_now(tab_id, text, kind), false);
}
async function show_in_bar_now(tab_id: number, text: string, kind: ToastKind): Promise<boolean> {
  if (!bar_toasts) return false;
  const tab = await ignore_refusal(browser.tabs.get(tab_id));
  if (!tab || !bar_shows_tab(tab, (await ignore_refusal(browser.windows.get(tab.windowId ?? -1)))?.state)) return false;
  const is_private = tab.incognito === true;
  return bar_toasts.show_toast(tab_id, is_private, is_private && (await browser.extension.isAllowedIncognitoAccess()), text, kind);
}

// Whether the tab, or the frame a notice is for, shows another add-on's page. Its script reads the notice, and the page's own gate can come too late: a notice sent as the tab navigates reaches the page before its first keymap read.
async function shows_addon_page_now(tab_id: number, frame_id?: number): Promise<boolean> {
  if (in_browser_is_other_addon_page((await ignore_refusal(browser.tabs.get(tab_id)))?.url)) return true;
  if (frame_id === undefined || frame_id <= 0) return false;
  return in_browser_is_other_addon_page((await refused_as(browser.webNavigation.getFrame({ tabId: tab_id, frameId: frame_id }), null))?.url);
}

const shows_addon_page = (tab_id: number, frame_id?: number): Promise<boolean> => refused_as(shows_addon_page_now(tab_id, frame_id), false);

// Without a frame id the message reaches every frame, which shows a toast in each.
export async function send_to_tab<R extends BackgroundToContent>(tab_id: number, message: R, frame_id?: number): Promise<TabAnswer<R>> {
  if (is_surface_frame(frame_id)) {
    const chat = chat_route;
    if (chat && frame_id !== undefined && (await chat.owns(frame_id))) return (await chat.send(frame_id, message)) as TabAnswer<R>;
    if (!locked_tabs?.send_to_surface) throw new Error("no browser module");
    return (await locked_tabs.send_to_surface(frame_id!, message)) as TabAnswer<R>;
  }
  try {
    return (await browser.tabs.sendMessage(tab_id, message, frame_id === undefined ? {} : { frameId: frame_id })) as TabAnswer<R>;
  } catch (error) {
    if (locked_tabs && (await refused_as(locked_tabs.is_locked_tab(tab_id), false))) return (await locked_tabs.send_to_locked_tab(tab_id, message, frame_id)) as TabAnswer<R>;
    throw error;
  }
}

// The external editor's result. A field on another add-on's tab page has no content script to take it, so the send goes through `send_to_tab` and its fallback to the module.
export const send_editor_done = (tab_id: number, frame_id: number, message: EditorDone): Promise<unknown> => send_to_tab(tab_id, message, frame_id);

// A warning, info or success toast on the command's tab, with the notification fallback a refusal has. `desktop_fallback: false` drops the toast instead where neither the page nor the bar can show it.
export async function show_toast_on_tab(ctx: { tab_id?: number | undefined; frame_id?: number | undefined }, id: string, message: string, kind: ToastKind, { desktop_fallback = true, copied_chars }: { desktop_fallback?: boolean; copied_chars?: number | undefined } = {}): Promise<void> {
  await deliver_toast({ send_to_tab, show_in_bar, shows_addon_page, notify: desktop_fallback ? notify : async () => {} }, ctx.tab_id, { id, message }, kind, ctx.frame_id, copied_chars);
}

// A tab whose DesertFox page code runs in the browser module: Reader View, the PDF viewer and the other kinds of `runs_page_code`.
export const is_locked_page = (tab_id: number): Promise<boolean> => (locked_tabs ? refused_as(locked_tabs.is_locked_tab(tab_id), false) : Promise.resolve(false));

// How the mode steps of both modes reach a tab: the extension's message, then the module for a locked page.
export const step_routes: StepRoutes = {
  send_message: (tab_id, step, target) => browser.tabs.sendMessage(tab_id, step, target),
  is_locked: is_locked_page,
  send_locked: (tab_id, step, frame_id) => send_to_tab(tab_id, step, frame_id),
  document_of: async (tab_id, frame_id) => ((await refused_as(browser.webNavigation.getFrame({ tabId: tab_id, frameId: frame_id }), null)) as { documentId?: string } | null)?.documentId,
};

// A tab with no content script rejects the send, so a ping settles the question without content's help. The ping goes to one frame, the top one by default: on about:preferences the web iframes answer a tab-wide ping while the page itself has no page code. A key typed in an iframe asks about that iframe.
export async function has_content_script(tab_id: number, frame_id = 0): Promise<boolean> {
  if (is_surface_frame(frame_id) && (await chat_route?.owns(frame_id))) return true;
  if (is_surface_frame(frame_id)) return locked_tabs?.is_live_surface ? refused_as(locked_tabs.is_live_surface(frame_id), false) : false;
  try {
    await browser.tabs.sendMessage(tab_id, { type: "ping" }, { frameId: frame_id });
    return true;
  } catch {
    return locked_tabs ? refused_as(locked_tabs.is_locked_tab(tab_id), false) : false;
  }
}

export async function notify(refusal: Refusal): Promise<void> {
  await browser.notifications.create({ type: "basic", title: "DesertFox", message: refusal.message });
}

// What the page slots read. `current_page` in commands/open_target.ts reads the same, but importing it here loops
// through config_main.ts.
export async function page_of(tab_id: number | undefined): Promise<PageInfo | undefined> {
  const tab = tab_id === undefined ? undefined : await ignore_refusal(browser.tabs.get(tab_id));
  return tab?.url ? { url: tab.url, ...(tab.title ? { title: tab.title } : {}) } : undefined;
}

export async function container_names(): Promise<string[]> {
  // Returns false or rejects when containers are off.
  const identities = await ignore_refusal(browser.contextualIdentities.query({}));
  return Array.isArray(identities) ? identities.map((identity) => identity.name) : [];
}

// `default` first, then the containers. Empty with containers off, where a reopen has nowhere to go.
export async function container_stores(): Promise<ContainerStore[]> {
  const identities = await ignore_refusal(browser.contextualIdentities.query({}));
  if (!Array.isArray(identities) || identities.length === 0) return [];
  return [{ name: DEFAULT_CONTAINER_NAME, cookie_store_id: DEFAULT_COOKIE_STORE_ID }, ...identities.map((identity) => ({ name: identity.name, cookie_store_id: identity.cookieStoreId }))];
}

export async function read_disabled(): Promise<boolean> {
  return (await browser.storage.local.get(DISABLED_STORAGE_KEY))[DISABLED_STORAGE_KEY] === true;
}

type DisabledStorage = Pick<typeof browser.storage.local, "get">;
type ChangeEvent = Pick<typeof browser.storage.onChanged, "addListener">;

// The off flag in memory for the router, which reads it on every run. It refills from storage and follows `storage.onChanged` (the pattern of `keymap_source.ts`), so a restart of the background starts empty.
// A read before the first fill reads storage itself and waits for that fill, so the flag is never guessed. A change that lands during a fill wins over the stale read.
export function create_disabled_source(storage: DisabledStorage, changed: ChangeEvent): () => Promise<boolean> {
  let copy: boolean | undefined;
  let filling: Promise<boolean> | undefined;
  let generation = 0;
  const fill = (): Promise<boolean> => {
    const started = generation;
    const reading: Promise<boolean> = storage
      .get(DISABLED_STORAGE_KEY)
      .then((stored) => {
        // A change during the read has set the copy already.
        if (started === generation) copy = stored[DISABLED_STORAGE_KEY] === true;
        return copy ?? stored[DISABLED_STORAGE_KEY] === true;
      })
      .finally(() => {
        if (filling === reading) filling = undefined;
      });
    filling = reading;
    return reading;
  };
  changed.addListener((changes, area) => {
    if (area !== "local" || !(DISABLED_STORAGE_KEY in changes)) return;
    generation++;
    copy = changes[DISABLED_STORAGE_KEY]?.newValue === true;
  });
  return async () => copy ?? (await (filling ?? fill()));
}

const browser_disabled_source: (() => Promise<boolean>) | undefined = typeof browser === "undefined" || browser.storage?.onChanged === undefined ? undefined : create_disabled_source(browser.storage.local, browser.storage.onChanged);

// Containers are asked of the browser only for a command with a param that lists them: the query is a round trip to the parent process.
export function create_enum_sources(search_engines: () => Promise<string[]>, containers: () => Promise<string[]>): (command?: CommandDef) => Promise<EnumSources> {
  const reads_containers = (command: CommandDef) => (command.params ?? []).some((param) => is_dynamic_values(param.values) && param.values.from === "containers");
  return async (command) => ({
    search_engines: await search_engines(),
    ...(command === undefined || reads_containers(command) ? { containers: await containers() } : {}),
  });
}

// `open_panel`: the command line in a panel over a tab with no content script (`cmdline_panel.ts`). Only the background's own router opens one.
export function make_router_deps(get_config: () => Promise<MergedConfig>, repeat_memory: RepeatMemory, open_panel: (tab_id: number, text: string, from_addon?: boolean) => Promise<boolean> = async () => false): RouterDeps {
  const channels = { send_to_tab, show_in_bar, shows_addon_page, notify };
  return {
    get_command: (command_id) => registry.get(command_id),
    get_enum_sources: create_enum_sources(async () => Object.keys((await get_config()).search_engines), container_names),
    active_tab: async (window_id) => {
      const [tab] = await browser.tabs.query(window_id === undefined ? { active: true, currentWindow: true } : { active: true, windowId: window_id });
      return tab?.id === undefined ? undefined : { tab_id: tab.id, window_id: tab.windowId ?? -1, url: tab.url, incognito: tab.incognito };
    },
    get_tab: async (tab_id) => {
      const tab = await ignore_refusal(browser.tabs.get(tab_id));
      return tab?.id === undefined ? undefined : { tab_id: tab.id, window_id: tab.windowId ?? -1, url: tab.url, incognito: tab.incognito };
    },
    has_content_script,
    ask_selection: (tab_id, frame_id) => ask_selection(selection_ask_deps, tab_id, frame_id),
    read_offset: async (tab_id) => {
      const answer = (await ask_page_bundle(jump_offset_ask_deps, tab_id, 0)) as { x?: unknown; y?: unknown; url?: unknown } | undefined;
      return typeof answer?.x === "number" && typeof answer.y === "number" && typeof answer.url === "string" ? { x: answer.x, y: answer.y, url: answer.url } : undefined;
    },
    record_jump: (window_id, is_private, entry) => browser_jump_store.push(window_id, is_private, entry),
    runs_with_empty: async (command_id, args, param, context) => runs_with_empty(await get_config(), command_id, args, param, await page_of(context.tab_id)),
    is_other_addon_page: in_browser_is_other_addon_page,
    read_clipboard: () => navigator.clipboard.readText(),
    bookmark_title: async (url) => (url === undefined ? undefined : title_for_address(await browser.bookmarks.search({ url }), url)),
    search_query: async (url) => (url === undefined ? undefined : engine_of_page((await get_config()).search_engines, url)?.query),
    has_permission: (permission) => browser.permissions.contains({ permissions: [permission as browser._manifest.OptionalPermission] }),
    send_to_tab,
    open_cmdline: with_address_bar((tab_id, frame_id, text) => send_to_tab(tab_id, { type: "run_in_content", invocations: [{ id: "cmdline.open", args: { text }, bundle: "cmdline" }] }, frame_id), has_content_script, open_panel, (kind, args) => browser_module_call.call(kind, args)),
    show_refusal: (tab_id, refusal, frame_id) => deliver_refusal(channels, tab_id, refusal, frame_id),
    is_disabled: browser_disabled_source ?? read_disabled,
    repeat_memory,
    record_timing: (command_id, ms) => void browser_timing_log.record(command_id, ms),
  };
}

// Frame 0 is the top frame: a snippet never runs in an iframe, whatever frame the key came from.
export const snippet_deps: SnippetDeps = {
  tab_url: async (tab_id) => (await browser.tabs.get(tab_id)).url,
  execute_in_top_frame: async (tab_id, code) => {
    const [result] = await browser.tabs.executeScript(tab_id, { code, frameId: 0, runAt: "document_idle" });
    return result;
  },
};

export const reinject_deps: ReinjectDeps = {
  list_tabs: async () => {
    const tabs = await browser.tabs.query({});
    return tabs.flatMap((tab) => (tab.id === undefined ? [] : [{ tab_id: tab.id, url: tab.url }]));
  },
  ping: has_content_script,
  inject: async (tab_id) => {
    await browser.tabs.executeScript(tab_id, { file: "content.js", allFrames: true, matchAboutBlank: true, runAt: "document_start" });
  },
};

const is_own_page = (sender: LoadSender) => is_extension_page(sender, browser.runtime.id, browser.runtime.getURL(""));

const bundle_load_log = create_load_log(
  { get: (key) => browser.storage.local.get(key), set: (items) => browser.storage.local.set(items) },
  BUNDLE_LOADS_STORAGE_KEY,
);

// Document start runs the script at once, so a page that is still loading does not hold the keys the bundle waits for.
export const bundle_loader_deps: BundleLoaderDeps = {
  load_chat: async ({ document_id }, name, retry) => {
    const started_ms = performance.now();
    let ok = false;
    try {
      if (!chat_route) throw new Error("no chatbot page support");
      await chat_route.load(document_id, name, retry);
      ok = true;
    } finally {
      void bundle_load_log.record({ tab_id: -1, frame_id: -1, file: `${name}.js`, ok, route: "chat_page", ms: performance.now() - started_ms });
    }
  },
  inject: async ({ tab_id, frame_id }, file) => {
    const started_ms = performance.now();
    let ok = false;
    try {
      await browser.tabs.executeScript(tab_id, { file, frameId: frame_id, matchAboutBlank: true, runAt: "document_start" });
      ok = true;
    } finally {
      void bundle_load_log.record({ tab_id, frame_id, file, ok, route: "execute_script", ms: performance.now() - started_ms });
    }
  },
  // The extension page's own script adds the tag (src/shared/page_bundle_tag.ts), because `executeScript` is refused there.
  add_script_tag: async ({ tab_id, frame_id }, file) => {
    const started_ms = performance.now();
    let ok = false;
    try {
      const answer = await send_to_tab(tab_id, { type: "add_bundle_script", file }, frame_id);
      if (!answer?.ok) throw new Error(answer?.message ?? "the page did not answer");
      ok = true;
    } finally {
      void bundle_load_log.record({ tab_id, frame_id, file, ok, route: "page_tag", ms: performance.now() - started_ms });
    }
  },
  is_extension_page: is_own_page,
  timeout_ms: 10_000,
};

// The one loader of the background, so the content script's asks and the selection ask share its deadline.
export const bundle_loader = create_bundle_loader(bundle_loader_deps);

// The page's own content script loads the bundle, because `executeScript` reaches no extension page and no page whose DesertFox code runs in the browser module. No handler has this id, so the run loads the bundle and then refuses.
export const load_page_bundle_by_message = (tab_id: number, frame_id: number): Promise<unknown> => send_to_tab(tab_id, { type: "run_in_content", invocations: [{ id: "page.size", bundle: "page" }] }, frame_id);

// The background knows no document id, so this load joins other selection loads only, never the content script's own load. A second run of page.js registers nothing.
const selection_ask_deps: SelectionAskDeps = {
  ask: (tab_id, frame_id) => send_to_tab(tab_id, { type: "get_selection" }, frame_id),
  load_page_bundle: async (tab_id, frame_id) => {
    // `executeScript` reaches no surface, and the tab is another page.
    if (is_surface_frame(frame_id)) return load_page_bundle_by_message(tab_id, frame_id);
    const in_extension_page = is_own_page({ id: browser.runtime.id, url: (await browser.tabs.get(tab_id)).url, frameId: frame_id });
    return bundle_loader.load({ tab_id, frame_id, document_id: "", in_extension_page }, "page");
  },
  read_from_module: async (tab_id) => {
    const read = await browser_module_call.call("selection.read", { tab_id });
    return read.ok ? cleaned_module_selection(read.value ?? "") : undefined;
  },
};

const jump_offset_ask_deps: SelectionAskDeps = { ...selection_ask_deps, ask: (tab_id, frame_id) => send_to_tab(tab_id, { type: "get_jump_offset" }, frame_id) };

// The decode runs in the background page, where the fetched bytes are same-origin, so no canvas is tainted. `createImageBitmap` rejects an SVG, which an `Image` element decodes.
async function decode_to_canvas(bytes: ArrayBuffer, kind: ImageKind): Promise<OffscreenCanvas> {
  const blob = new Blob([bytes], { type: kind === "svg" ? "image/svg+xml" : "" });
  if (kind !== "svg") {
    const bitmap = await createImageBitmap(blob);
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    canvas.getContext("2d")!.drawImage(bitmap, 0, 0);
    return canvas;
  }
  const address = URL.createObjectURL(blob);
  try {
    const image = new Image();
    image.src = address;
    await image.decode();
    // An SVG without a size has no natural one.
    const canvas = new OffscreenCanvas(image.naturalWidth || 512, image.naturalHeight || 512);
    canvas.getContext("2d")!.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas;
  } finally {
    URL.revokeObjectURL(address);
  }
}

// Reads at most `limit` bytes, and gives up (undefined) as soon as the body is longer.
async function read_limited(response: Response, limit: number): Promise<ArrayBuffer | undefined> {
  const reader = response.body?.getReader();
  if (!reader) return response.arrayBuffer();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (let part = await reader.read(); !part.done; part = await reader.read()) {
    total += part.value.byteLength;
    if (total > limit) {
      void reader.cancel();
      return undefined;
    }
    chunks.push(part.value);
  }
  const joined = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    joined.set(chunk, at);
    at += chunk.byteLength;
  }
  return joined.buffer;
}

export const image_deps: ImageDeps = {
  fetch_image: async (address, timeout_ms, credentials) => {
    // The signal also covers the body read.
    const response = await fetch(address, { credentials, signal: AbortSignal.timeout(timeout_ms) });
    const declared = Number(response.headers.get("content-length"));
    return { ok: response.ok, declared_bytes: Number.isFinite(declared) && declared > 0 ? declared : undefined, read: (limit) => read_limited(response, limit) };
  },
  render_png: async (bytes, kind) => (await (await decode_to_canvas(bytes, kind)).convertToBlob({ type: "image/png" })).arrayBuffer(),
  set_image_data: (bytes, type) => browser.clipboard.setImageData(bytes, type),
  start_download: async (address, context) => {
    await browser.downloads.download({ url: address, saveAs: false, incognito: context.incognito, ...(context.cookie_store_id === undefined ? {} : { cookieStoreId: context.cookie_store_id }) });
  },
};
