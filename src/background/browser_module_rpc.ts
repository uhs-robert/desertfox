// The background end of DesertFox's own page code on a locked page (the PDF viewer, Reader View, another add-on's tab page and the rest), where the browser module runs `content.js` and the bundles in a sandbox (`src/content/locked_shim.ts`).
// It answers the page's calls through the message table, stands in for `tabs.sendMessage` to such a tab, and keeps the snapshots of read-only data the page needs whole. Nothing is written or served while the `browser_module_pages` setting is off.
// A sidebar panel or popup of another add-on (`surfaces.ts`) calls through the same kinds, on a path of its own that takes nothing from a tab's.
// Every call is foreign input from chrome storage: the base channel (`browser_module.ts`) checks the envelope and the size, this file checks the message and builds the sender itself.

import type { ModuleArgs, ModuleReply, ModuleStatus, PageAnswer, Snapshot, SnapshotPart } from "../shared/browser_module_protocol.ts";
import { BROWSER_MODULE_PROTOCOL_VERSION, encode_keymap_value, json_bytes, locked_route_of, MAX_ERROR_CHARS, MAX_KEYMAP_DECODED_BYTES, MAX_STATE_TABS, snapshot_cap, SNAPSHOT_PART_NAMES, SNAPSHOT_PARTS, validate_snapshot } from "../shared/browser_module_protocol.ts";
import { BROWSER_MODULE_LOCKED_TABS_STORAGE_KEY, BROWSER_MODULE_SNAPSHOT_WARNINGS_STORAGE_KEY, CONFIG_STATUS_STORAGE_KEY } from "../shared/config/storage_keys.ts";
import { COMPILED_KEYMAP_STORAGE_KEY } from "../shared/prefix_tree.ts";
import { touches_settings } from "../shared/storage_watch.ts";
import { THEME_STORAGE_KEY } from "../shared/theme/apply.ts";
import { best_effort, keep_chain } from "../shared/swallow.ts";
import { create_surface_rows, is_surface_id, REFUSED_SURFACE_MESSAGE, SURFACE_KINDS_ON, surface_frame_of, surface_kind_of_code, surface_of_frame, surface_route_of } from "./surfaces.ts";
import type { SurfaceKind, SurfaceSender } from "./surfaces.ts";

type SessionStorage = Pick<typeof browser.storage.session, "get" | "set" | "remove">;
type Sender = browser.runtime.MessageSender;
type Sent = { ok: true; id: string } | { ok: false; problem: string };
// What the locked tabs key holds per tab: the address and document of the page code's first call, and the documents that later loads left.
type LockedTab = { url?: string; document_id?: number; left?: number[] };
const LEFT_DOCUMENTS_KEPT = 8;
// The args of a surface's page call (`surfaces.ts`), whose shapes the kind row checked. Any of the optional ones can be missing.
type SurfaceCall = { tab_id: number; document_id: number; message: string; addon?: number; surface?: number; surface_kind?: number; surface_private?: number; address?: string };
// Where a push goes. A surface's `tab_id` is -1.
type PushTarget = { tab_id: number; document_id: number; surface?: number };

// Whether both settings are on in the stored config status, for the reason `module_setting_on` gives.
export async function pages_setting_on(storage: Pick<typeof browser.storage.local, "get">): Promise<boolean> {
  const settings = await status_settings(storage);
  return settings?.browser_module === true && settings.browser_module_pages === true;
}

// Whether the setting for the pages of other add-ons is on too.
export async function addons_setting_on(storage: Pick<typeof browser.storage.local, "get">): Promise<boolean> {
  const settings = await status_settings(storage);
  return settings?.browser_module === true && settings.browser_module_pages === true && settings.browser_module_addons === true;
}

async function status_settings(storage: Pick<typeof browser.storage.local, "get">): Promise<Record<string, unknown> | undefined> {
  const status = (await storage.get(CONFIG_STATUS_STORAGE_KEY))[CONFIG_STATUS_STORAGE_KEY] as { settings?: Record<string, unknown> } | undefined;
  return status?.settings;
}

export type BrowserModuleRpcDeps = {
  session: SessionStorage;
  is_on: () => Promise<boolean>;
  // Whether page code may run on the tab pages of other add-ons, which `is_on` alone does not say.
  addons_on: () => Promise<boolean>;
  // The kinds of surface that may call. `SURFACE_KINDS_ON` when absent.
  surface_kinds_on?: readonly SurfaceKind[];
  // The address every page of DesertFox starts with. Page code never runs there.
  own_base: string;
  // Drops the tab's mode record, whose `live` mark keeps the module's keys off the tab.
  forget_mode: (tab_id: number) => Promise<void>;
  // The base channel's `send`. `on_id` hears the request id before the module can see the request, and returns false to leave it unwritten.
  send: (kind: string, args: ModuleArgs, on_id?: (id: string) => boolean | void) => Promise<Sent>;
  get_tab: (tab_id: number) => Promise<browser.tabs.Tab | undefined>;
  // The browser's id of the document in the tab's top frame, undefined when it cannot be read.
  top_document_of: (tab_id: number) => Promise<string | undefined>;
  // The message table's `dispatch`, with no sender counted as an extension page.
  dispatch: (message: unknown, sender: Sender) => Promise<unknown> | undefined | void;
  // What each snapshot holds now, or undefined for nothing.
  read_part: Record<SnapshotPart, () => Promise<unknown>>;
  // Hears the surfaces whose page code ended, or undefined for all, so what they reported goes with their rows.
  surfaces_ended?: (surfaces: number[] | undefined) => void;
};

// A message of the page that the background may take, or undefined. Its own `tab`, `frameId` or sender fields mean nothing: the sender is built apart.
function page_message_of(text: string): Record<string, unknown> | undefined {
  let message: unknown;
  try {
    message = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof message !== "object" || message === null || Array.isArray(message)) return undefined;
  const type = (message as { type?: unknown }).type;
  return locked_route_of(type) === "background" ? (message as Record<string, unknown>) : undefined;
}

// Every page that loses DesertFox's page code when the keymap or config part is dropped.
const LOCKED_SURFACES = "add-on popups, add-on tabs and sidebars, the PDF viewer, Reader View, view-source, the JSON viewer and blob pages";

// The pages the module may run DesertFox's page code in: Reader View, view-source: of a web or file page, a blob: that a web page made, and the PDF viewer and the JSON viewer, whose tabs show the document's own address. Never another about: page, whose principal is the system principal, and never an extension page or its source: `runs_on` adds the pages of other add-ons, which have a setting of their own.
export const runs_page_code = (address: string): boolean => address.startsWith("about:reader?") || /^(?:view-source:|blob:)?(?:https?|file):/.test(address);

// A page of an add-on. Its blob:, about:blank and view-source: documents have other addresses and never count.
const is_addon_address = (address: string): boolean => address.startsWith("moz-extension://");

// The address of a surface: the add-on's origin alone, so no path of a vault is stored or matched.
const ADDON_ORIGIN = /^moz-extension:\/\/[0-9a-f-]{36}\/$/;

// A search answers with typed arrays, whose JSON text has no length, so the page reads it as no match.
const as_plain_array = (_name: string, value: unknown): unknown => (ArrayBuffer.isView(value) ? Array.from(value as Int32Array) : value);

const answer_text = (answer: PageAnswer, replacer?: (name: string, value: unknown) => unknown): string => {
  try {
    return JSON.stringify(answer, replacer);
  } catch {
    return JSON.stringify({ error: "the answer is not plain data" } satisfies PageAnswer);
  }
};

const error_text = (error: unknown): string => (error instanceof Error ? error.message : String(error)).slice(0, MAX_ERROR_CHARS);

// A handler that throws, at once or later, gives an error answer and never reaches the background's own error path.
async function answer_of(run: () => Promise<unknown> | undefined | void): Promise<PageAnswer> {
  try {
    return { value: await run() };
  } catch (error) {
    return { error: error_text(error) };
  }
}

export function create_browser_module_rpc(deps: BrowserModuleRpcDeps) {
  // The page's answers to pushes that are on their way, by the push's message id. In memory only, as the promise of a `tabs.sendMessage` is.
  const waiting = new Map<string, PushTarget & { resolve: (value: unknown) => void; reject: (error: Error) => void }>();

  // Whether page code may run on the page at `address` now.
  const runs_on = async (address: string): Promise<boolean> =>
    is_addon_address(address) ? !address.startsWith(deps.own_base) && (await deps.addons_on()) : runs_page_code(address) && (await deps.is_on());

  // One queue for every write of this file: the locked marks, their removal, the snapshots and the cleanup when the setting goes off. Two writes of the marks never interleave, so neither loses the other's tab.
  let queue: Promise<unknown> = Promise.resolve();
  const in_turn = <T>(step: () => Promise<T>): Promise<T> => {
    const run = queue.then(step);
    queue = keep_chain(run);
    return run;
  };

  const read_locked = async (): Promise<Record<string, LockedTab>> => {
    const stored: unknown = (await deps.session.get(BROWSER_MODULE_LOCKED_TABS_STORAGE_KEY))[BROWSER_MODULE_LOCKED_TABS_STORAGE_KEY];
    return typeof stored === "object" && stored !== null && !Array.isArray(stored) ? (stored as Record<string, LockedTab>) : {};
  };

  // A tab is locked from its document's first call until the module says the document is gone (`page_gone`). The next document marks it again with its own first call. A call from a gone document is refused, so a call the old document sent before a reload of the same address cannot mark the tab again. False when the call may not run.
  // A document never changes its origin, so a call under a new one is a tab that moved on while the old document's call was in flight. Marking it would hand the old page's text to the new page's store.
  const origin_of = (url: string): string => /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*/i.exec(url.replace(/^(?:(?:view-source|blob):)+/i, ""))?.[0].toLowerCase() ?? "";
  const mark_locked = (tab_id: number, url: string, document_id: number, module_at_start: number): Promise<boolean> =>
    in_turn(async () => {
      // A call that started before the module went off must not lock the tab again after its locks ended.
      if (module_at_start !== module_epoch || !(await deps.is_on())) return false;
      const locked = await read_locked();
      const entry = locked[tab_id] ?? {};
      if (entry.left?.includes(document_id)) return false;
      if (entry.document_id === document_id && entry.url !== undefined && origin_of(entry.url) !== origin_of(url)) return false;
      if (entry.url === url && entry.document_id === document_id) return true;
      if (!(tab_id in locked) && Object.keys(locked).length >= MAX_STATE_TABS) return false;
      await deps.session.set({ [BROWSER_MODULE_LOCKED_TABS_STORAGE_KEY]: { ...locked, [tab_id]: { ...entry, url, document_id } } });
      locked_urls.set(tab_id, url);
      return true;
    });

  // The address of each locked tab as its page code last called from it, so a change of the tab's address can be told from Firefox's repeated load events for the same page (a PDF reports two). A copy of the stored address, for the pushes that wait in memory.
  const locked_urls = new Map<number, string>();
  const without_fragment = (url: string): string => url.replace(/#.*$/s, "");

  // Counts the loads of each tab, and every setting off in `epoch`, so a push whose send spans one knows its page went away.
  const loads = new Map<number, number>();
  let epoch = 0;
  // Every end of a waiting push goes through here, once: the reply, a load, the tab closing, the setting or the module going off, or a failed send. A push has no deadline, because it can wait on the user.
  const settle_waiting = (id: string, why: string): void => {
    const entry = waiting.get(id);
    waiting.delete(id);
    entry?.reject(new Error(why));
  };
  const drop_waiting = (tab_id: number | undefined, why: string): void => {
    if (tab_id === undefined) {
      epoch += 1;
      surface_epoch += 1;
    } else loads.set(tab_id, (loads.get(tab_id) ?? 0) + 1);
    for (const [id, entry] of [...waiting]) if (tab_id === undefined || is_for_tab(entry, tab_id)) settle_waiting(id, why);
  };
  // No fact about a tab ends a wait of a surface.
  const is_for_tab = (entry: PushTarget, tab_id: number): boolean => entry.surface === undefined && entry.tab_id === tab_id;

  const surface_kinds_on = deps.surface_kinds_on ?? SURFACE_KINDS_ON;
  const surfaces_on = async (): Promise<boolean> => surface_kinds_on.length > 0 && (await deps.is_on()) && (await deps.addons_on());
  const surface_rows = create_surface_rows(deps.session);
  // What `loads` and `epoch` are for a tab: the documents that came and went in each surface, and every end of all surfaces.
  const surface_turns = new Map<number, number>();
  let surface_epoch = 0;
  const settle_surface_waits = (surface: number | undefined, why: string, document_id?: number): void => {
    for (const [id, entry] of [...waiting]) {
      if (entry.surface !== undefined && (surface === undefined || entry.surface === surface) && (document_id === undefined || entry.document_id === document_id)) settle_waiting(id, why);
    }
  };
  const drop_surface_waiting = (surface: number | undefined, why: string): void => {
    if (surface === undefined) surface_epoch += 1;
    else surface_turns.set(surface, (surface_turns.get(surface) ?? 0) + 1);
    settle_surface_waits(surface, why);
  };

  // No lock outlives the module: with no module to read the pushes, a locked tab is an ordinary tab again.
  let module_epoch = 0;
  const end_all_locks = (why: string): Promise<void> => {
    module_epoch += 1;
    drop_waiting(undefined, why);
    locked_urls.clear();
    return in_turn(async () => {
      if (Object.keys(await read_locked()).length > 0) await deps.session.remove(BROWSER_MODULE_LOCKED_TABS_STORAGE_KEY);
      await surface_rows.clear();
      deps.surfaces_ended?.(undefined);
    });
  };

  // The tab closed: its pushes reject, as a `tabs.sendMessage` to it would, and it keeps nothing.
  const forget_tab = (tab_id: number): Promise<void> => {
    drop_waiting(tab_id, "the tab closed");
    locked_urls.delete(tab_id);
    return in_turn(async () => {
      const locked = await read_locked();
      if (!(tab_id in locked)) return;
      delete locked[tab_id];
      await deps.session.set({ [BROWSER_MODULE_LOCKED_TABS_STORAGE_KEY]: locked });
    });
  };

  // Chrome's word that a document's page code ended (pagehide, or its window went away). Only chrome sees documents, so only this ends a lock: the tab's load events also fire for a page that stays. The id goes on the tab's left list, and a lock it held ends. A push of the module may come twice, and the second changes nothing.
  const page_gone = (args: ModuleArgs): Promise<void> => {
    const { tab_id, document_id, surface } = args as { tab_id: number; document_id: number; surface?: number };
    return surface === undefined ? tab_page_gone(tab_id, document_id) : surface_gone(surface, document_id);
  };
  const tab_page_gone = (tab_id: number, document_id: number): Promise<void> =>
    in_turn(async () => {
      // Its pushes get no answer from a page that is gone. A newer document's pushes stay.
      for (const [id, entry] of [...waiting]) if (is_for_tab(entry, tab_id) && entry.document_id === document_id) settle_waiting(id, "the page went away");
      const locked = await read_locked();
      const entry = locked[tab_id];
      const newer_document = entry?.document_id !== undefined && entry.document_id !== document_id;
      // The page code can leave an add-on's page that stays open: its setting went off, or the add-on stopped. No load clears the tab's record then, and the module would take no key there.
      // The record of a page that took the old one's place stays: that page holds the lock, or the old one was heard to go before.
      if (!newer_document && !entry?.left?.includes(document_id)) {
        const address = (await deps.get_tab(tab_id))?.url;
        if (address !== undefined && is_addon_address(address)) await deps.forget_mode(tab_id);
      }
      if (!(await deps.is_on())) return;
      if (entry === undefined && Object.keys(locked).length >= MAX_STATE_TABS) return;
      // A late word about a tab that closed would leave a row no close removes.
      if (entry === undefined && (await deps.get_tab(tab_id)) === undefined) return;
      const left = entry?.left?.includes(document_id) ? entry.left : [...(entry?.left ?? []), document_id].slice(-LEFT_DOCUMENTS_KEPT);
      if (!newer_document) locked_urls.delete(tab_id);
      await deps.session.set({ [BROWSER_MODULE_LOCKED_TABS_STORAGE_KEY]: { ...locked, [tab_id]: newer_document ? { ...entry, left } : { left } } });
    });

  // The same word for a surface. It never reads or writes a tab's record, lock or waits.
  const surface_gone = (surface: number, document_id: number): Promise<void> =>
    in_turn(async () => {
      if (!is_surface_id(surface)) return;
      const is_current = (await surface_rows.live_document_of(surface)) === document_id;
      if (is_current) drop_surface_waiting(surface, "the page went away");
      // A late word about a replaced document must not refuse a push on its way to the newer one.
      else settle_surface_waits(surface, "the page went away", document_id);
      if (is_current) deps.surfaces_ended?.([surface]);
      if (!(await surfaces_on())) return;
      await surface_rows.leave(surface, document_id);
      // A push that started after the first drop still read the old row.
      if (is_current) drop_surface_waiting(surface, "the page went away");
    });

  const window_removed = (window_id: number): Promise<void> =>
    in_turn(async () => {
      const gone = await surface_rows.forget_window(window_id);
      for (const surface of gone) drop_surface_waiting(surface, "the window closed");
      if (gone.length > 0) deps.surfaces_ended?.(gone);
    });

  const mark_surface = (surface: number, kind: SurfaceKind, document_id: number, tab: browser.tabs.Tab, epoch_at_start: number): Promise<boolean> =>
    in_turn(async () => {
      // A call that started before the surfaces ended must not bring one back, nor one whose window closed meanwhile.
      if (epoch_at_start !== surface_epoch || !(await surfaces_on()) || (await deps.get_tab(tab.id!)) === undefined) return false;
      const { ok, changed } = await surface_rows.enter(surface, { kind, document_id, window_id: tab.windowId });
      if (changed) drop_surface_waiting(surface, "the page went away");
      return ok;
    });

  // DesertFox's own address passes for a popup alone: its toolbar popup loads no page code of its own, and every other page of ours does.
  // A page call that names a surface. It answers every refusal as an error answer, because the base channel puts no text of a throw in its reply.
  // It shares no check with a tab's call: the lock, the loads and the top document are facts about the context tab, and a lock set here would lock a web tab.
  const surface_call = async (args: SurfaceCall): Promise<PageAnswer> => {
    const { tab_id, document_id, message, addon, surface, surface_private, address } = args;
    const epoch_at_start = surface_epoch;
    const kind = surface_kind_of_code(args.surface_kind);
    if (!is_surface_id(surface) || kind === undefined || !surface_kinds_on.includes(kind)) return { error: "DesertFox's page code does not run on this page" };
    if (addon !== 1 || address === undefined || !ADDON_ORIGIN.test(address) || (address === deps.own_base && kind !== "popup")) return { error: "DesertFox's page code does not run on this page" };
    if (!(await surfaces_on())) return { error: "the setting for page code on this page is off" };
    const request = page_message_of(message);
    if (request === undefined) return { error: "the message is not one a locked page may send" };
    const tab = await deps.get_tab(tab_id);
    if (tab === undefined || tab.id !== tab_id) return { error: "no such tab" };
    // The stores part private text by the context tab, so a panel it does not speak for writes to none of them.
    if (surface_private !== (tab.incognito ? 1 : 0)) return { error: "the panel and its tab differ in privacy" };
    const marked = await mark_surface(surface, kind, document_id, tab, epoch_at_start);
    // The surfaces can end while the mark reads, and the handler's write cannot be undone by the check after it.
    if (!marked || epoch_at_start !== surface_epoch) return { error: "the page went away" };
    const route = surface_route_of(request.type);
    if (route === "silent") return {};
    if (route === "refuse") return { value: REFUSED_SURFACE_MESSAGE };
    // No `id`, as for a tab's call, and no `documentId`: the top document of the context tab is another page.
    const sender = { tab, frameId: surface_frame_of(surface), url: address, surface_kind: kind } as Sender & SurfaceSender;
    // `from_line` would aim a key at the frame that the context tab's line was opened for.
    const { from_line: _, ...kept } = request;
    const answer = await answer_of(() => deps.dispatch("url" in kept ? { ...kept, url: address } : kept, sender));
    // The answer can hold page text, so it goes nowhere once the setting is off or its page went.
    const still_there = (await surfaces_on()) && epoch_at_start === surface_epoch && (await surface_rows.live_document_of(surface)) === document_id;
    return still_there ? answer : { error: "the page went away" };
  };

  // The base runs this outside its queue, so the dispatch may send to the same tab. The text it returns is the reply's value.
  const page_call = async (args: ModuleArgs): Promise<string> => {
    // Any of the surface's facts makes it a surface's call, so a broken one never passes for a call of the tab.
    if (["surface", "surface_kind", "surface_private", "address"].some((name) => args[name] !== undefined)) return answer_text(await surface_call(args as SurfaceCall), as_plain_array);
    // The kind row checked the arg shapes: `tab_id` and `document_id` are whole numbers and `message` text.
    const { tab_id, document_id, message, addon } = args as { tab_id: number; document_id: number; message: string; addon?: number };
    const load_at_start = loads.get(tab_id) ?? 0;
    const module_at_start = module_epoch;
    if (!(await deps.is_on())) throw new Error("the browser_module_pages setting is off");
    const request = page_message_of(message);
    if (request === undefined) throw new Error("the message is not one a locked page may send");
    const tab = await deps.get_tab(tab_id);
    if (tab === undefined || tab.id !== tab_id || tab.url === undefined) throw new Error("no such tab");
    if (!(await runs_on(tab.url))) throw new Error("DesertFox's page code does not run on this page");
    // The tab's address is the sender's below, and the stores decide by it what they may keep. A call of an add-on's page whose tab shows a web page by now, or the reverse, must not pass for a call of the other.
    if ((addon === 1) !== is_addon_address(tab.url)) throw new Error("the page went away");
    const top_document = await deps.top_document_of(tab_id);
    // A load that ran while the tab and its document were read left the document that sent this call, and no mark records it yet.
    if ((loads.get(tab_id) ?? 0) !== load_at_start) throw new Error("the page went away");
    if (!(await mark_locked(tab_id, tab.url, document_id, module_at_start))) throw new Error("the page went away");
    // The sender holds only what the browser says of the tab: no extension id, so no handler counts it as an extension page, and frame 0, the only frame the module runs in. An address the page names is the tab's.
    // The bundled types omit `documentId`. It lets the steps a handler later sends to this frame skip a document that replaced this one.
    const sender = { tab, frameId: 0, url: tab.url, ...(top_document !== undefined && { documentId: top_document }) } as Sender;
    const request_at_tab = "url" in request ? { ...request, url: tab.url } : request;
    const answer = answer_text(await answer_of(() => deps.dispatch(request_at_tab, sender)));
    // The answer can hold page text, so it goes nowhere once the setting for this page is off.
    if (!(await runs_on(tab.url))) throw new Error("the setting for page code on this page is off");
    return answer;
  };

  // The module's reply to a push. A reply to no waiting push does nothing, so a second one is harmless.
  const push_answered = (reply: ModuleReply): void => {
    const entry = waiting.get(reply.reply_to);
    if (entry === undefined) return;
    waiting.delete(reply.reply_to);
    if (!reply.ok) return entry.reject(new Error(reply.error ?? "the page refused the message"));
    let answer: unknown;
    try {
      answer = JSON.parse(reply.value ?? "{}");
    } catch {
      return entry.reject(new Error("the page's answer is not JSON"));
    }
    if (typeof answer !== "object" || answer === null || Array.isArray(answer)) entry.reject(new Error("the page's answer is not a table"));
    else if (typeof (answer as PageAnswer).error === "string") entry.reject(new Error((answer as PageAnswer).error));
    else entry.resolve((answer as PageAnswer).value);
  };

  const is_locked_tab = async (tab_id: number): Promise<boolean> => {
    if (!(await deps.is_on())) return false;
    const url = (await read_locked())[tab_id]?.url;
    const tab_url = (await deps.get_tab(tab_id))?.url;
    return url !== undefined && tab_url !== undefined && without_fragment(tab_url) === without_fragment(url) && (await runs_on(tab_url));
  };

  // In place of `tabs.sendMessage`: the module hands the message to the page, and the page's answer comes back in the reply. A locked page has one frame.
  const send_to_locked_tab = async (tab_id: number, message: unknown, frame_id?: number): Promise<unknown> => {
    if (frame_id !== undefined && frame_id !== 0) throw new Error("a locked page has only its top frame");
    const load_at_start = loads.get(tab_id) ?? 0;
    const epoch_at_start = epoch;
    const page_left = () => (loads.get(tab_id) ?? 0) !== load_at_start || epoch !== epoch_at_start;
    // The document whose first call locked the tab. None once chrome said it is gone.
    const document_id = (await read_locked())[tab_id]?.document_id;
    if (document_id === undefined) throw new Error("the page went away");
    return push_to({ tab_id, document_id }, message, page_left, () => epoch !== epoch_at_start);
  };

  const is_live_surface = async (frame_id: number): Promise<boolean> => {
    const surface = surface_of_frame(frame_id);
    return surface !== undefined && (await surfaces_on()) && (await surface_rows.live_document_of(surface)) !== undefined;
  };

  // In place of `tabs.sendMessage` for a surface. Nothing stands in for a surface that is gone.
  const send_to_surface = async (frame_id: number, message: unknown): Promise<unknown> => {
    const surface = surface_of_frame(frame_id);
    if (surface === undefined) throw new Error("no such panel or popup");
    const turn_at_start = surface_turns.get(surface) ?? 0;
    const epoch_at_start = surface_epoch;
    if (!(await surfaces_on())) throw new Error("the setting for page code on this page is off");
    const document_id = await surface_rows.live_document_of(surface);
    if (document_id === undefined) throw new Error("the page went away");
    const ended = () => surface_epoch !== epoch_at_start;
    return push_to({ tab_id: -1, document_id, surface }, message, () => ended() || (surface_turns.get(surface) ?? 0) !== turn_at_start, ended);
  };

  // `page_left`: the document went, or every page did (`all_ended`), since the caller read where to send.
  const push_to = async (to: PushTarget, message: unknown, page_left: () => boolean, all_ended: () => boolean): Promise<unknown> => {
    let answer: Promise<unknown> | undefined;
    let wait_id: string | undefined;
    // The wait is set before the module can see the push, so a fast reply finds it. A load or a setting off during the send sets none and leaves the push unwritten, so the next document never gets it.
    const on_id = (id: string): boolean => {
      if (page_left()) return false;
      wait_id = id;
      answer = new Promise<unknown>((resolve, reject) => waiting.set(id, { ...to, resolve, reject }));
      // A load can reject it before this function hands it back. The caller still gets the rejection.
      void best_effort(answer);
      return true;
    };
    let sent: Awaited<ReturnType<BrowserModuleRpcDeps["send"]>>;
    try {
      sent = await deps.send("page_push", { ...to, message: JSON.stringify(message) }, on_id);
    } catch (error) {
      if (wait_id !== undefined) settle_waiting(wait_id, error_text(error));
      throw error;
    }
    if (answer === undefined && page_left()) throw new Error(all_ended() ? "the browser_module_pages setting is off" : "the page went away");
    if (!sent.ok || answer === undefined) {
      if (wait_id !== undefined) settle_waiting(wait_id, sent.ok ? "the push was not sent" : sent.problem);
      throw new Error(sent.ok ? "the push was not sent" : sent.problem);
    }
    return answer;
  };

  // A dropped keymap or config part stops the page code on every locked page, so a drop says so on the help page and, once per part, in the console, instead of failing silently.
  const warned_over_cap = new Set<SnapshotPart>();
  const over_cap_lines = new Map<SnapshotPart, string>();
  const over_cap_line = (part: SnapshotPart, snapshot: unknown): string | undefined => {
    const size = json_bytes(snapshot);
    const cap = snapshot_cap(part);
    if (size === undefined || size <= cap) return undefined;
    const effect = part === "keymap" || part === "config" ? `DesertFox keys stop on ${LOCKED_SURFACES}` : `${LOCKED_SURFACES} go without it`;
    return `locked pages: the ${part} snapshot is ${size} bytes, over its cap of ${cap}, so ${effect}`;
  };
  const keymap_too_big_line = (decoded_bytes: number): string => `locked pages: the keymap is ${decoded_bytes} bytes decoded, over its limit of ${MAX_KEYMAP_DECODED_BYTES}, so DesertFox keys stop on ${LOCKED_SURFACES}`;
  // Written only when the lines change, so an open help page redraws only then. The first write of a background life also clears the lines a previous one left.
  let written_lines: string | undefined;
  const write_over_cap_lines = async (): Promise<void> => {
    const lines = [...over_cap_lines.values()];
    if (JSON.stringify(lines) === written_lines) return;
    await deps.session.set({ [BROWSER_MODULE_SNAPSHOT_WARNINGS_STORAGE_KEY]: lines });
    written_lines = JSON.stringify(lines);
  };

  // A part that fails its own check (over its cap) is removed, so the page reads nothing rather than an old copy.
  const write_parts = async (parts: readonly SnapshotPart[]): Promise<void> => {
    if (!(await deps.is_on())) {
      drop_waiting(undefined, "the browser_module_pages setting is off");
      locked_urls.clear();
      await deps.session.remove([...SNAPSHOT_PART_NAMES.map((part) => SNAPSHOT_PARTS[part].key), BROWSER_MODULE_LOCKED_TABS_STORAGE_KEY]);
      await surface_rows.clear();
      deps.surfaces_ended?.(undefined);
      over_cap_lines.clear();
      await write_over_cap_lines();
      return;
    }
    if (!(await deps.addons_on())) {
      drop_surface_waiting(undefined, "the browser_module_addons setting is off");
      await surface_rows.clear();
      deps.surfaces_ended?.(undefined);
    }
    for (const part of parts) {
      const read = await deps.read_part[part]();
      const decoded_bytes = part === "keymap" && read !== undefined ? json_bytes(read) : undefined;
      const too_big_line = decoded_bytes !== undefined && decoded_bytes > MAX_KEYMAP_DECODED_BYTES ? keymap_too_big_line(decoded_bytes) : undefined;
      const value = part === "keymap" && read !== undefined && too_big_line === undefined ? await encode_keymap_value(read) : read;
      const snapshot: Snapshot = { v: BROWSER_MODULE_PROTOCOL_VERSION, ...(value !== undefined && { value }), ...(part === "config" && surface_kinds_on.length > 0 && { surfaces: surface_kinds_on }) };
      const line = too_big_line ?? over_cap_line(part, snapshot);
      if (line === undefined) over_cap_lines.delete(part);
      else over_cap_lines.set(part, line);
      if (too_big_line === undefined && validate_snapshot(part, snapshot).ok) await deps.session.set({ [SNAPSHOT_PARTS[part].key]: snapshot });
      else {
        if (line !== undefined && !warned_over_cap.has(part)) {
          warned_over_cap.add(part);
          console.warn(`desertfox: ${line}`);
        }
        await deps.session.remove(SNAPSHOT_PARTS[part].key);
      }
    }
    await write_over_cap_lines();
  };
  const sync_parts = (parts: readonly SnapshotPart[]): Promise<void> => in_turn(() => write_parts(parts));

  return {
    handlers: { page_call, page_gone },
    // The base channel's `on_reply`.
    push_answered,
    is_locked_tab,
    send_to_locked_tab,
    is_live_surface,
    send_to_surface,
    window_removed,
    // Run at each background start. A setting change runs it too, through `storage_changed`.
    sync: () => sync_parts(SNAPSHOT_PART_NAMES),
    // Resolves once every snapshot part is written for the stored config, so the snapshot warning lines are current. It queues behind a write that a publish already started, and its own write is a no-op for the lines when they are unchanged. With page code off the write only clears.
    settled: () => sync_parts(SNAPSHOT_PART_NAMES),
    storage_changed(changes: Record<string, unknown>, area: string): void {
      if (area !== "local") return;
      // A settings change can turn the setting on or off, so it rewrites every part.
      if (touches_settings(changes, area)) void sync_parts(SNAPSHOT_PART_NAMES);
      else if (COMPILED_KEYMAP_STORAGE_KEY in changes) void sync_parts(["keymap", "which_key"]);
      if (THEME_STORAGE_KEY in changes) void sync_parts(["theme"]);
    },
    // A new address for the tab. Only a real change rejects the pushes on their way: the module answers a gone page's own pushes, and the lock ends on `page_gone`.
    tab_url_changed(tab_id: number, url: string): void {
      const locked_url = locked_urls.get(tab_id);
      if (locked_url === undefined || without_fragment(locked_url) === without_fragment(url)) return;
      locked_urls.delete(tab_id);
      drop_waiting(tab_id, "the page went away");
    },
    tab_removed: forget_tab,
    // Hears each change of the module's status. Anything but a matched module ends every lock and every waiting push.
    module_status_changed(status: ModuleStatus | undefined): Promise<void> | undefined {
      return status?.result === "matched" ? undefined : end_all_locks("the browser module is off");
    },
  };
}
