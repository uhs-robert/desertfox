// A surface: the sidebar panel or toolbar popup of another add-on, where the browser module may run DesertFox's page code. It is no tab. A message of it names the tab its window shows (the context tab), so it carries a frame id that no frame of a tab has, and that id alone decides where its text came from, what it may send and where an answer goes.

import type { CommandDef } from "../shared/command.ts";
import type { BoundInvocation } from "../shared/invocation.ts";
import { BROWSER_MODULE_SURFACES_STORAGE_KEY } from "../shared/config/storage_keys.ts";
import { ADDON_PANEL_KEYS, ADDON_POPUP_KEYS, CHAT_PAGE_KEYS, is_own_key } from "../shared/key_sets.ts";
import type { OwnKeys } from "../shared/key_sets.ts";
import { MAX_STATE_SURFACES } from "../shared/browser_module_protocol.ts";
import type { ContentRequests } from "../shared/messages/map.ts";
import { PANEL_FRAME_ID } from "./cmdline_panel.ts";

// `chat` is the AI chatbot sidebar: no module sandbox, Firefox's own content script (`chat_page.ts`). It has no numeric code and is never in SURFACE_KINDS_ON, so the module never attaches it.
export type SurfaceKind = "sidebar" | "popup" | "chat";

// The one switch. It gates the calls of a kind here, and the module attaches only the kinds that the config snapshot names from it.
export const SURFACE_KINDS_ON: readonly SurfaceKind[] = ["sidebar", "popup"];

// The `surface_kind` of a page call.
const KIND_OF_CODE: readonly (SurfaceKind | undefined)[] = [undefined, "sidebar", "popup"];
export const surface_kind_of_code = (code: number | undefined): SurfaceKind | undefined => (code === undefined ? undefined : KIND_OF_CODE[code]);

// The sender the background builds for a surface's call carries its kind, which no sender of the browser has.
export type SurfaceSender = { surface_kind?: SurfaceKind };
export const surface_kind_of_sender = (sender: object): SurfaceKind | undefined => (sender as SurfaceSender).surface_kind;

// The keys of a kind. A surface of no known kind gets the popup's, which never runs a key on the tab.
export const own_keys_of = (kind: SurfaceKind | undefined): OwnKeys => (kind === "chat" ? CHAT_PAGE_KEYS : kind === "sidebar" ? ADDON_PANEL_KEYS : ADDON_POPUP_KEYS);

// The refusal of a key of the chatbot's page, which says so where an add-on's panel stays silent.
export const REFUSED_CHAT_MESSAGE = { ok: false as const, message: "This key does not work in the AI chat sidebar" };

// A surface id is the `browserId` of the `<browser>` that shows the surface.
export const MAX_SURFACE_ID = Number.MAX_SAFE_INTEGER - 2;
export const is_surface_id = (id: unknown): id is number => Number.isSafeInteger(id) && (id as number) >= 1 && (id as number) <= MAX_SURFACE_ID;

export const surface_frame_of = (surface: number): number => -(surface + 2);
export const is_surface_frame = (frame_id: number | undefined): boolean => frame_id !== undefined && Number.isSafeInteger(frame_id) && frame_id < PANEL_FRAME_ID;
// Undefined for the one frame id that takes the surface route and names no surface, -2.
export const surface_of_frame = (frame_id: number): number | undefined => (is_surface_frame(frame_id) && is_surface_id(-frame_id - 2) ? -frame_id - 2 : undefined);

// What the background does with a message of a surface. `handle`: the handler answers it. `silent`: the sender gets no answer and takes that as "nothing here", with no error for a send it does not await. `refuse`: the sender shows the reason.
// Most handlers act on `sender.tab`, which is only the context tab here, so a type is `handle` only where its handler reads the sender's frame first. A new type does not compile until it has a row.
export type SurfaceRoute = "handle" | "silent" | "refuse";
export const SURFACE_ROUTES = {
  run: "handle",
  mode_changed: "handle",
  bar_state: "handle",
  leave_tab_insert: "silent",
  load_bundle: "refuse",
  // A panel draws no list of keys. The module's which-key lists the panel's keys over the page.
  list_keys: "silent",
  read_repeat_preview: "silent",
  issue_cmdline_ticket: "silent",
  relay: "handle",
  frame_cue: "silent",
  open_cmdline: "silent",
  open_panel_cmdline: "refuse",
  take_panel_keys: "refuse",
  close_panel_cmdline: "refuse",
  record_cmdline: "refuse",
  complete_items: "refuse",
  open_help: "silent",
  record_step: "silent",
  read_keymap: "refuse",
  read_keymap_state: "handle",
  replay_end: "refuse",
  replay_stop: "silent",
  find_scan: "handle",
  image_action: "refuse",
  context_menu_pick: "refuse",
  inspect_pick: "refuse",
  read_hint_selectors: "handle",
  read_strip_patterns: "handle",
  register_read: "handle",
  register_write: "handle",
  register_yank: "handle",
  mark_set: "refuse",
  mark_jump: "refuse",
  mark_step: "refuse",
  jump_push: "silent",
  jump_step: "refuse",
  jump_leave: "silent",
  editor_open: "refuse",
  // No answer makes the hints bundle label its own frame. An `{ ok: false }` draws no labels.
  hint_frames_start: "silent",
  hint_frames_report: "silent",
  hint_frames_typed: "silent",
  hint_frames_pick: "silent",
  hint_frames_end: "silent",
  hint_frames_unhover: "silent",
  media_pin: "refuse",
  field_caret: "refuse",
  quality_report: "refuse",
  quality_probe: "refuse",
  record_timing: "silent",
  snippet_run: "refuse",
} as const satisfies Record<keyof ContentRequests, SurfaceRoute>;

export const surface_route_of = (type: unknown): SurfaceRoute => (typeof type === "string" && Object.hasOwn(SURFACE_ROUTES, type) ? SURFACE_ROUTES[type as keyof typeof SURFACE_ROUTES] : "refuse");

// The background commands that a key of a surface never runs on the tab: they record or replay, act on the tab's page where the key means the surface, or start a mode of the tab that nothing in a surface ends. `ai_chat.ask` sends text to a chatbot, which no key of a panel does. Any other one runs there, so a new command needs a row here or in test/support/surface_commands.ts.
export const SURFACE_NEVER_COMMANDS: readonly string[] = ["ai_chat.ask", "macro.record", "macro.stop", "macro.play", "command.repeat", "media.act", "page.screenshot", "hint.browser", "frame.exit", "mode.insert", "tab.visual"];

// The commands that a key of a surface runs as another one. `mode.insert` puts the whole tab in insert mode, so the panel takes the mode alone. The tab's page is not focused, so it cannot write the clipboard, and `copy.page` copies the tab's address in the background. The other split pane gets the focus through the module, which then does not give it back to the panel as after a tab command.
export const command_in_surface = ({ id, args }: BoundInvocation): BoundInvocation | undefined => {
  if (id === "mode.insert") return { id: "mode.set", args: { mode: "insert" } };
  if (id === "tab.split_other") return { id: "pane.focus", args: { region: "split" } };
  return id === "copy.url" ? { id: "copy.page", ...(args && { args }) } : undefined;
};

// What `place_of` reads of a command. A registry command has both, and a lookup of labels alone gives none, so no key runs on the tab.
export type CommandPlace = Partial<Pick<CommandDef, "runs_in" | "user_code">>;

// Where a key of a surface runs: on the surface when every step is one of its own, from a sidebar panel on the tab its window shows when every step is a background command that may go there, and nowhere otherwise, so a sequence never runs half. A step that asks for a value in the line runs nowhere. A popup runs no key on the tab.
export function place_of(invocations: readonly BoundInvocation[], get_command: (id: string) => CommandPlace | undefined, kind: SurfaceKind | undefined): "surface" | "tab" | undefined {
  if (invocations.every((invocation) => is_own_key(own_keys_of(kind), invocation))) return "surface";
  if (kind !== "sidebar" && kind !== "chat") return undefined;
  const may_walk = (invocation: BoundInvocation): boolean => {
    const command = get_command((command_in_surface(invocation) ?? invocation).id);
    return command?.runs_in === "background" && command.user_code !== true && !invocation.prompt && !SURFACE_NEVER_COMMANDS.includes(invocation.id);
  };
  return invocations.every(may_walk) ? "tab" : undefined;
}

// What a refused message answers. Every refused type whose answer can carry a reason takes this shape.
export const REFUSED_SURFACE_MESSAGE = { ok: false as const, message: "This key does not work in another add-on's panel or popup" };

// `document_id` is the document whose page code runs there now, and `left` the documents that went. A row made by a late word of chrome knows no kind and no window. No address, title or page text, and no mode.
type SurfaceRow = { kind?: SurfaceKind; document_id?: number; window_id?: number; left: number[] };
export type SurfaceRows = Record<string, SurfaceRow>;

// A row's surface also keys its entry in the module state, so both share one cap.
const MAX_SURFACES = MAX_STATE_SURFACES;
const LEFT_DOCUMENTS_KEPT = 8;

const with_left = (row: SurfaceRow | undefined, document_id: number): number[] => [...(row?.left ?? []).filter((id) => id !== document_id), document_id].slice(-LEFT_DOCUMENTS_KEPT);

// The surfaces whose page code called, in `storage.session`. The caller runs every write in one queue.
export function create_surface_rows(session: Pick<typeof browser.storage.session, "get" | "set" | "remove">) {
  const read = async (): Promise<SurfaceRows> => {
    const stored: unknown = (await session.get(BROWSER_MODULE_SURFACES_STORAGE_KEY))[BROWSER_MODULE_SURFACES_STORAGE_KEY];
    return typeof stored === "object" && stored !== null && !Array.isArray(stored) ? (stored as SurfaceRows) : {};
  };
  const write = (rows: SurfaceRows): Promise<void> => session.set({ [BROWSER_MODULE_SURFACES_STORAGE_KEY]: rows });

  // The rows with room for one more: at the cap a row with no live document goes, the oldest first, as browser ids count up. Undefined when every row is live.
  const rows_with_room = (rows: SurfaceRows): SurfaceRows | undefined => {
    if (Object.keys(rows).length < MAX_SURFACES) return rows;
    const dead = Object.keys(rows).find((surface) => rows[surface]!.document_id === undefined);
    if (dead === undefined) return undefined;
    const { [dead]: _, ...rest } = rows;
    return rest;
  };

  return {
    live_document_of: async (surface: number): Promise<number | undefined> => (await read())[surface]?.document_id,
    // A document's call. Refused for a document that left, for one that chrome attached before one it has seen there (its ids count up), and when no row is free. The document it takes the place of, if any, counts as left, so a late call of it cannot come back.
    enter: async (surface: number, at: { kind: SurfaceKind; document_id: number; window_id: number | undefined }): Promise<{ ok: boolean; changed: boolean }> => {
      const rows = await read();
      const row = rows[surface];
      if (row?.left.includes(at.document_id) || at.document_id < Math.max(row?.document_id ?? 0, ...(row?.left ?? []))) return { ok: false, changed: false };
      if (row?.document_id === at.document_id && row.kind === at.kind && row.window_id === at.window_id) return { ok: true, changed: false };
      const room = row === undefined ? rows_with_room(rows) : rows;
      if (room === undefined) return { ok: false, changed: false };
      const replaced = row?.document_id === at.document_id ? undefined : row?.document_id;
      const left = replaced === undefined ? (row?.left ?? []) : with_left(row, replaced);
      await write({ ...room, [surface]: { kind: at.kind, document_id: at.document_id, ...(at.window_id !== undefined && { window_id: at.window_id }), left } });
      return { ok: true, changed: row?.document_id !== at.document_id };
    },
    // Chrome's word that a document is gone. It can come before the document's first call, so a surface with no row gets one.
    leave: async (surface: number, document_id: number): Promise<void> => {
      const rows = await read();
      const row = rows[surface];
      const room = row === undefined ? rows_with_room(rows) : rows;
      if (room === undefined) return;
      const { document_id: live, ...rest } = row ?? { left: [] };
      await write({ ...room, [surface]: { ...rest, ...(live !== undefined && live !== document_id && { document_id: live }), left: with_left(row, document_id) } });
    },
    // The surfaces of a window that closed, which lose their rows.
    forget_window: async (window_id: number): Promise<number[]> => {
      const rows = await read();
      const [gone, kept] = [true, false].map((in_window) => Object.entries(rows).filter(([, row]) => (row.window_id === window_id) === in_window)) as [[string, SurfaceRow][], [string, SurfaceRow][]];
      if (gone.length > 0) await write(Object.fromEntries(kept));
      return gone.map(([surface]) => Number(surface));
    },
    clear: async (): Promise<void> => {
      if (Object.keys(await read()).length > 0) await session.remove(BROWSER_MODULE_SURFACES_STORAGE_KEY);
    },
  };
}
