// The AI chatbot's page in Firefox's sidebar: a web page in no tab, where Firefox runs `content.js` itself. Its messages reach the background with a `documentId` and no tab, so this file finds out whether the sender is that page and, if so, gives the message the sender of a surface (`surfaces.ts`, kind `chat`): the tab its window shows, a frame id of its own and the real address.
// The browser module does the two things the extension cannot: it names the page (`chat_page.find`) and loads a bundle into it (`chat_page.load`). Without a module that has them, the page gets one desktop notice per session and the base dispatch as before. See docs/design/browser_module.md, "The AI chatbot's page".

import type { ModuleArgs, ModuleHello } from "../shared/browser_module_protocol.ts";
import { has_hello_feature, CHAT_PAGE_NOT_THE_CHAT } from "../shared/browser_module_protocol.ts";
import { BROWSER_MODULE_CHAT_PAGES_STORAGE_KEY, BROWSER_MODULE_CHAT_NOTICE_STORAGE_KEY } from "../shared/config/storage_keys.ts";
import { keep_chain, warn_and_go } from "../shared/swallow.ts";
import { is_bundle_name } from "../shared/bundles.ts";
import type { BundleName } from "../shared/bundles.ts";
import type { CallResult } from "./browser_module_call.ts";
import { NEEDS_MODULE } from "./browser_module_call.ts";
import { REFUSED_CHAT_MESSAGE, SURFACE_ROUTES, surface_frame_of, surface_of_frame } from "./surfaces.ts";
import type { SurfaceRoute } from "./surfaces.ts";

type SessionStorage = Pick<typeof browser.storage.session, "get" | "set" | "remove">;
type Sender = browser.runtime.MessageSender & { documentId?: string; surface_kind?: "chat" };

// The page of one <browser>: the document that the chatbot shows now, its window and its privacy. No address and no text.
type ChatRow = { document_id: string; window_id: number; is_private: boolean };
type ChatRows = Record<string, ChatRow>;

// The documents whose asks the module did not take for the chatbot's, by `documentId`. Kept in memory only: the module answers the same again, and a document that the module could not yet see must not stay refused.
const NOT_CHAT_MS = 2000;
const MAX_NOT_CHAT = 64;
// One chatbot <browser> per window. The cap is far past any real number of windows.
const MAX_CHAT_ROWS = 32;

// The module's own run of a load can take as long as Firefox compiles the script. The loader's deadline is 10 s, so the call outlives it by a little and never answers first.
const LOAD_ANSWER_MS = 12_000;

// The bundles that a key of the user needs. `ui`, `whichkey`, `text` and the preloads load with no key, so they never raise the notice.
const KEY_BUNDLES: readonly BundleName[] = ["vim", "hints", "caret"];

const NO_CONTEXT_TAB = { ok: false as const, refusal: { id: "desertfox", message: "The chatbot's window shows no tab" } };

export const NOTICE_WITHOUT_MODULE = "Vim editing and hints need the DesertFox browser module in this sidebar";
export const NOTICE_OLD_MODULE = "Vim editing and hints need a newer DesertFox browser module in this sidebar. Run :browser_module.update, then restart Firefox";

// What the chatbot's page may send. A type that is `refuse` in a panel's table answers the refusal here, `silent` gets no answer. Four types differ from a panel's: the page reads its own keymap and key list, and loads its own bundles and hides its own caret, through this file.
const CHAT_ROUTES: Record<keyof typeof SURFACE_ROUTES, SurfaceRoute> = { ...SURFACE_ROUTES, read_keymap: "handle", list_keys: "handle", load_bundle: "handle", field_caret: "handle", read_keymap_state: "silent" };

export type ChatPageDeps = {
  session: SessionStorage;
  own_id: string;
  // The `browser_module_pages` setting, with the module's own.
  is_on: () => Promise<boolean>;
  // Whether a module is connected and matched now.
  is_matched: () => Promise<boolean>;
  read_hello: () => Promise<ModuleHello | undefined>;
  call: (kind: string, args: ModuleArgs, answer_ms?: number) => Promise<CallResult>;
  // The tab the window shows now. A surface's call names it as its context tab.
  active_tab: (window_id: number) => Promise<browser.tabs.Tab | undefined>;
  // `tabs.sendMessage` to a document by its id. Any live tab id will do for the first argument.
  send_to_document: (tab_id: number, document_id: string, message: unknown) => Promise<unknown>;
  notify: (text: string) => Promise<void>;
  // The surfaces that went, for the module's state.
  surfaces_ended: (surfaces: number[]) => void;
  now: () => number;
};

const is_record = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const is_http = (address: string | undefined): boolean => address !== undefined && /^https?:\/\//i.test(address);

// The reply of `chat_page.find`, as foreign input.
function found_of(value: string | undefined, document_id: string): { surface: number; row: ChatRow } | undefined {
  let found: unknown;
  try {
    found = JSON.parse(value ?? "");
  } catch {
    return undefined;
  }
  if (!is_record(found) || !Number.isSafeInteger(found["surface"]) || (found["surface"] as number) < 1 || !Number.isSafeInteger(found["window_id"]) || typeof found["private"] !== "boolean") return undefined;
  return { surface: found["surface"] as number, row: { document_id, window_id: found["window_id"] as number, is_private: found["private"] } };
}

export function create_chat_page(deps: ChatPageDeps) {
  const not_chat = new Map<string, number>();
  // One ask of `find` per document at a time.
  const finding = new Map<string, Promise<{ surface: number; row: ChatRow } | undefined>>();

  const read_rows = async (): Promise<ChatRows> => {
    const stored: unknown = (await deps.session.get(BROWSER_MODULE_CHAT_PAGES_STORAGE_KEY))[BROWSER_MODULE_CHAT_PAGES_STORAGE_KEY];
    return is_record(stored) ? (stored as ChatRows) : {};
  };
  const write_rows = (rows: ChatRows): Promise<void> => deps.session.set({ [BROWSER_MODULE_CHAT_PAGES_STORAGE_KEY]: rows });

  // Reads and writes run in one queue, so two documents that arrive together never overwrite each other's row.
  let queue: Promise<unknown> = Promise.resolve();
  const in_turn = <T>(run: () => Promise<T>): Promise<T> => {
    const turn = queue.then(run, run);
    queue = keep_chain(turn);
    return turn;
  };

  const row_of_document = async (document_id: string): Promise<{ surface: number; row: ChatRow } | undefined> => {
    const found = Object.entries(await read_rows()).find(([, row]) => row.document_id === document_id);
    return found && { surface: Number(found[0]), row: found[1] };
  };

  async function ask_find(document_id: string): Promise<{ surface: number; row: ChatRow } | undefined> {
    const answer = await deps.call("chat_page.find", { document: document_id });
    if (!answer.ok) {
      if (answer.error === CHAT_PAGE_NOT_THE_CHAT) {
        if (not_chat.size >= MAX_NOT_CHAT) not_chat.delete(not_chat.keys().next().value!);
        not_chat.set(document_id, deps.now());
      }
      return undefined;
    }
    const found = found_of(answer.value, document_id);
    if (found === undefined) return undefined;
    const { surface, row } = found;
    await in_turn(async () => {
      const rows = await read_rows();
      // The <browser> shows one document, so this one takes the place of the last. A document that comes back from the back-forward cache takes it back.
      if (rows[surface] === undefined && Object.keys(rows).length >= MAX_CHAT_ROWS) delete rows[Object.keys(rows)[0]!];
      await write_rows({ ...rows, [surface]: row });
    });
    return found;
  }

  // The chatbot row of a document, asking the module once when none is known. Undefined when the document is not the chatbot's, or the module cannot say.
  async function resolve(document_id: string): Promise<{ surface: number; row: ChatRow } | undefined> {
    const known = await row_of_document(document_id);
    if (known) return known;
    const refused_at = not_chat.get(document_id);
    if (refused_at !== undefined && deps.now() - refused_at < NOT_CHAT_MS) return undefined;
    const pending = finding.get(document_id) ?? ask_find(document_id).finally(() => finding.delete(document_id));
    finding.set(document_id, pending);
    return pending;
  }

  // The once-per-session desktop notice. The flag is stored, so a restarted background does not repeat it.
  // The check and the write are one turn, so two messages that arrive together notify once.
  async function notice(text: string): Promise<void> {
    const first = await in_turn(async () => {
      if ((await deps.session.get(BROWSER_MODULE_CHAT_NOTICE_STORAGE_KEY))[BROWSER_MODULE_CHAT_NOTICE_STORAGE_KEY] === true) return false;
      await deps.session.set({ [BROWSER_MODULE_CHAT_NOTICE_STORAGE_KEY]: true });
      return true;
    });
    if (first) await deps.notify(text);
  }

  // Firefox gives the chatbot's messages no tab and no frame id. A frame inside the page is no candidate when it has one, and the module refuses a document that is not the top one.
  const is_candidate = (sender: Sender): sender is Sender & { documentId: string; url: string } =>
    sender.tab === undefined && sender.id === deps.own_id && (sender.frameId ?? 0) === 0 && typeof sender.documentId === "string" && sender.documentId.length > 0 && is_http(sender.url);

  // What the browser says of the page, with the facts of a surface in the place of the tab's: the context tab, a frame id of its own, and the kind. `undefined` when the window shows no tab.
  async function surface_sender(sender: Sender & { documentId: string }, surface: number, row: ChatRow): Promise<Sender | undefined> {
    const tab = await deps.active_tab(row.window_id);
    // The stores part private text by the context tab, so a window whose tab differs in privacy speaks for none of them.
    if (tab?.id === undefined || (tab.incognito === true) !== row.is_private) return undefined;
    return { ...sender, tab, frameId: surface_frame_of(surface), surface_kind: "chat" };
  }

  return {
    // The listener in front of the message table. `pass` is the table's own dispatch, which answers every sender that is no chatbot page as before.
    listener:
      (pass: (message: unknown, sender: browser.runtime.MessageSender) => Promise<unknown> | undefined | void) =>
      (message: unknown, sender: browser.runtime.MessageSender): Promise<unknown> | undefined | void => {
        const from = sender as Sender;
        const type = is_record(message) ? message["type"] : undefined;
        if (!is_candidate(from) || typeof type !== "string" || !Object.hasOwn(CHAT_ROUTES, type)) return pass(message, sender);
        const request = message as Record<string, unknown>;
        return (async (): Promise<unknown> => {
          const needs_key_bundle = type === "load_bundle" && KEY_BUNDLES.some((name) => name === request["name"]);
          if (!(await deps.is_matched())) {
            if (needs_key_bundle) await notice(NOTICE_WITHOUT_MODULE).catch(warn_and_go("chat_page.notice"));
            return pass(message, sender);
          }
          if (!has_hello_feature(await deps.read_hello(), "chat_page")) {
            if (needs_key_bundle) await notice(NOTICE_OLD_MODULE).catch(warn_and_go("chat_page.notice"));
            return pass(message, sender);
          }
          if (!(await deps.is_on())) return pass(message, sender);
          const found = await resolve(from.documentId);
          if (found === undefined) return pass(message, sender);
          const enriched = await surface_sender(from, found.surface, found.row);
          // A load needs an answer, or the page's keys stay held while it waits.
          if (enriched === undefined) return type === "load_bundle" ? NO_CONTEXT_TAB : undefined;
          const route = CHAT_ROUTES[type as keyof typeof CHAT_ROUTES];
          if (route === "silent") return undefined;
          if (route === "refuse") return REFUSED_CHAT_MESSAGE;
          if (type === "field_caret") {
            const answer = await deps.call("chat_page.caret", { document: from.documentId, hidden: request["hidden"] === true ? 1 : 0 });
            return answer.ok ? undefined : REFUSED_CHAT_MESSAGE;
          }
          return pass(message, enriched);
        })();
      },

    // The surface behind a frame id, when it is a chatbot's.
    owns: async (frame_id: number): Promise<boolean> => {
      const surface = surface_of_frame(frame_id);
      return surface !== undefined && (await read_rows())[surface] !== undefined;
    },

    // In place of `tabs.sendMessage` for a chatbot page. A page that no longer receives loses its row, as does one whose window shows no tab.
    send: async (frame_id: number, message: unknown): Promise<unknown> => {
      const surface = surface_of_frame(frame_id);
      const row = surface === undefined ? undefined : (await read_rows())[surface];
      if (surface === undefined || row === undefined) throw new Error("no such chatbot page");
      const tab = await deps.active_tab(row.window_id);
      if (tab?.id === undefined) throw new Error("the chatbot's window shows no tab");
      try {
        return await deps.send_to_document(tab.id, row.document_id, message);
      } catch (error) {
        // A send to a document that another has replaced says nothing of the new one.
        const removed = await in_turn(async () => {
          const rows = await read_rows();
          if (rows[surface]?.document_id !== row.document_id) return false;
          const { [surface]: _, ...rest } = rows;
          await write_rows(rest);
          return true;
        });
        if (removed) deps.surfaces_ended([surface]);
        throw error;
      }
    },

    // Every page that is up now, for a message that goes to all pages (a changed tree).
    each_frame: async (): Promise<number[]> => Object.keys(await read_rows()).map((surface) => surface_frame_of(Number(surface))),

    // Loads a bundle into the chatbot's page, by the module. `retry` is the page's word that an ok answer left the bundle unregistered.
    load: async (document_id: string, name: string, retry: boolean): Promise<void> => {
      if (!is_bundle_name(name)) throw new Error("unknown bundle");
      const answer = await deps.call("chat_page.load", { document: document_id, bundle: name, ...(retry && { retry: 1 }) }, LOAD_ANSWER_MS);
      if (!answer.ok) throw new Error(answer.error === NEEDS_MODULE ? "the browser module did not answer" : answer.error);
    },

    // A window closed: its chatbot page goes with it.
    window_removed: (window_id: number): Promise<void> =>
      in_turn(async () => {
        const rows = await read_rows();
        const gone = Object.entries(rows).filter(([, row]) => row.window_id === window_id);
        if (gone.length === 0) return;
        await write_rows(Object.fromEntries(Object.entries(rows).filter(([, row]) => row.window_id !== window_id)));
        deps.surfaces_ended(gone.map(([surface]) => Number(surface)));
      }),

    // The background started: the old pages' rows belong to a background that is gone, and their documents ask again.
    reset: (): Promise<void> => in_turn(() => deps.session.remove(BROWSER_MODULE_CHAT_PAGES_STORAGE_KEY)),
  };
}

export type ChatPage = ReturnType<typeof create_chat_page>;
