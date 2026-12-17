// What the command line page asks of the background: the history to walk, the commands and the lists that bare words read from.

import type { CmdlineOpened } from "../shared/messages/content.ts";
import { CMDLINE_ADDON_LINE_STORAGE_PREFIX, CMDLINE_HISTORY_STORAGE_KEY, CMDLINE_LATEST_TICKET_STORAGE_PREFIX, CMDLINE_OPENER_STORAGE_PREFIX, CMDLINE_TARGET_STORAGE_PREFIX, CMDLINE_TICKET_STORAGE_PREFIX } from "../shared/config/storage_keys.ts";
import { keep_chain } from "../shared/swallow.ts";
import { LIST_KIND_MODES, MODES } from "../shared/command.ts";
import type { CommandMeta, Mode } from "../shared/command.ts";
import { key_labels } from "../shared/completion/keys.ts";
import { with_resolved_modes } from "../shared/keys/mode_parents.ts";
import type { CompiledKeymap } from "../shared/prefix_tree.ts";
import type { TextOrigin } from "./text_origin.ts";

export const HISTORY_LIMIT = 100;

type HistoryStorage = Pick<typeof browser.storage.local, "get" | "set" | "remove">;
type TicketStorage = Pick<typeof browser.storage.session, "get" | "set" | "remove">;

export type CmdlineServiceDeps = {
  storage: HistoryStorage;
  tickets: TicketStorage;
  new_ticket: () => string;
  is_other_addon_page: (address: string | undefined) => boolean;
  sources: () => Promise<CmdlineOpened["sources"]>;
  // What a tab list can reopen tabs in. Not asked of a private line.
  container_stores: () => Promise<CmdlineOpened["container_stores"]>;
  // Read on every open, after the config has loaded.
  page_config: () => Promise<Pick<CmdlineOpened, "commands" | "help_ids" | "command_aliases" | "theme_names" | "font_names" | "prompt" | "all_windows" | "statusbar_widgets" | "vim_on_escape">>;
  // The keys column for a line opened from `mode`.
  key_text: (mode: string) => Promise<CmdlineOpened["keys"]>;
  list_modes: () => Promise<CmdlineOpened["list_modes"]>;
  tab_count: (window_id: number) => Promise<number>;
  // False once the frame is gone from the tab.
  frame_exists: (tab_id: number, frame_id: number) => Promise<boolean>;
};

// The keys column of a line opened from `mode`. The trees are the global ones, as the help page reads them: the line does not know the page's site rows. A child mode lists the keys it takes from its parent too.
export const line_key_text = (keymap: CompiledKeymap | undefined, commands: readonly CommandMeta[], mode: string): CmdlineOpened["keys"] => Object.fromEntries(key_labels(keymap && with_resolved_modes(keymap), commands, mode));

// The resolved tree of each row kind's list mode, so the page needs no resolver, and the raw `list` tree, so the page tells a kind's own keys from the shared ones.
export function line_list_modes(keymap: CompiledKeymap | undefined): CmdlineOpened["list_modes"] {
  const modes = keymap && with_resolved_modes(keymap).modes;
  return Object.fromEntries([...LIST_KIND_MODES, "list" as const].flatMap((mode) => (modes?.[mode] ? [[mode, modes[mode]]] : [])));
}

// A repeated command moves to the newest place instead of filling the cap with copies.
export function add_to_history(history: readonly string[], text: string): string[] {
  return [...history.filter((entry) => entry !== text), text].slice(-HISTORY_LIMIT);
}

export function create_cmdline_service(deps: CmdlineServiceDeps) {
  const read = async (): Promise<string[]> => {
    const stored = await deps.storage.get(CMDLINE_HISTORY_STORAGE_KEY);
    const history: unknown = stored[CMDLINE_HISTORY_STORAGE_KEY];
    return Array.isArray(history) ? history.filter((entry): entry is string => typeof entry === "string") : [];
  };
  // Two records in a row would both read the old list, so each waits for the one before.
  let last_write: Promise<unknown> = Promise.resolve();
  // Two redemptions of one ticket at once would both read it before either removed it, so each waits for the one
  // before. Per ticket, so a site that floods guessed tickets does not hold up the real one.
  const redemptions = new Map<string, Promise<unknown>>();
  const redeem = async (ticket: string): Promise<unknown> => {
    const key = CMDLINE_TICKET_STORAGE_PREFIX + ticket;
    const issued_for: unknown = (await deps.tickets.get(key))[key];
    await deps.tickets.remove(key);
    return issued_for;
  };

  return {
    // The host asks before it mounts the line and hands the ticket to its own frame only.
    // A line for a subframe's keys names that frame, and every other line clears the name, so a closed line's frame never carries over.
    issue_ticket: async (tab_id: number | undefined, target_frame?: number): Promise<string | undefined> => {
      if (tab_id === undefined) return undefined;
      const ticket = deps.new_ticket();
      const target_key = CMDLINE_TARGET_STORAGE_PREFIX + tab_id;
      // One write, so a slower request for an older line cannot clear a newer line's target after it.
      await deps.tickets.set({ [CMDLINE_TICKET_STORAGE_PREFIX + ticket]: tab_id, [CMDLINE_LATEST_TICKET_STORAGE_PREFIX + tab_id]: ticket, [target_key]: target_frame ?? null });
      return ticket;
    },
    // The frame a command from this tab's line acts in, or undefined when there is none or it is gone. A gone frame is forgotten, so the command runs where the line is.
    target_of: async (tab_id: number | undefined): Promise<number | undefined> => {
      if (tab_id === undefined) return undefined;
      const key = CMDLINE_TARGET_STORAGE_PREFIX + tab_id;
      const frame_id: unknown = (await deps.tickets.get(key))[key];
      if (typeof frame_id !== "number") return undefined;
      if (await deps.frame_exists(tab_id, frame_id)) return frame_id;
      await deps.tickets.remove(key);
      return undefined;
    },
    // The frame navigated or hid: its document is not the one the line was opened for.
    forget_target_frame: async (tab_id: number, frame_id: number): Promise<void> => {
      const key = CMDLINE_TARGET_STORAGE_PREFIX + tab_id;
      if ((await deps.tickets.get(key))[key] === frame_id) await deps.tickets.remove(key);
    },
    // Used up on the first try, so a frame reloaded with an old ticket gets nothing either.
    open: async (ticket: unknown, tab_id: number | undefined, frame_id: number | undefined, window_id: number | undefined, tab: { url?: string | undefined; index?: number | undefined; cookieStoreId?: string | undefined } = {}, incognito = false, mode: unknown = "normal"): Promise<CmdlineOpened | undefined> => {
      if (typeof ticket !== "string" || tab_id === undefined || frame_id === undefined || window_id === undefined) return undefined;
      const redeemed = (redemptions.get(ticket) ?? Promise.resolve()).then(() => redeem(ticket));
      const settled = keep_chain(redeemed);
      redemptions.set(ticket, settled);
      void settled.then(() => redemptions.get(ticket) === settled && redemptions.delete(ticket));
      if ((await redeemed) !== tab_id) return undefined;
      // A line that closed while its redemption was slow must not take the mark from the line that replaced it.
      const latest_key = CMDLINE_LATEST_TICKET_STORAGE_PREFIX + tab_id;
      if ((await deps.tickets.get(latest_key))[latest_key] !== ticket) return undefined;
      // The frame, not just the tab: any frame of the page can embed another `cmdline.html`, and that copy redeemed nothing.
      // Each line mounts a new frame and Firefox never reuses a frame id inside a tab, so the next line replaces the mark and a closed line's mark matches no live frame.
      await deps.tickets.set({ [CMDLINE_OPENER_STORAGE_PREFIX + tab_id]: frame_id, [CMDLINE_ADDON_LINE_STORAGE_PREFIX + tab_id]: deps.is_other_addon_page(tab.url) ? frame_id : null });
      // After the pending writes, so a line reopened at once already has the last command.
      await last_write;
      const status = { url: tab.url ?? "", tab_index: tab.index ?? 0, tab_count: await deps.tab_count(window_id) };
      // The mode comes from the page, so only a known mode names a tree.
      const keys = await deps.key_text(MODES.includes(mode as Mode) ? (mode as Mode) : "normal");
      return { history: await read(), list_modes: await deps.list_modes(), sources: await deps.sources(), container_stores: incognito ? [] : await deps.container_stores(), ...(!incognito && tab.cookieStoreId ? { current_cookie_store_id: tab.cookieStoreId } : {}), window_id, status, keys, ...(await deps.page_config()) };
    },
    // Whether this frame of the tab redeemed the tab's latest ticket, and the tab has not closed or navigated since.
    is_opener: async (tab_id: number | undefined, frame_id: number | undefined): Promise<boolean> => {
      if (tab_id === undefined || frame_id === undefined) return false;
      const key = CMDLINE_OPENER_STORAGE_PREFIX + tab_id;
      return (await deps.tickets.get(key))[key] === frame_id;
    },
    // Whether the line in this frame of the tab opened over a page of another add-on.
    opened_on_addon_page: async (tab_id: number | undefined, frame_id: number | undefined): Promise<boolean> => {
      if (tab_id === undefined || frame_id === undefined) return false;
      const key = CMDLINE_ADDON_LINE_STORAGE_PREFIX + tab_id;
      return (await deps.tickets.get(key))[key] === frame_id;
    },
    forget_opener: (tab_id: number): Promise<void> => deps.tickets.remove([CMDLINE_OPENER_STORAGE_PREFIX + tab_id, CMDLINE_ADDON_LINE_STORAGE_PREFIX + tab_id, CMDLINE_LATEST_TICKET_STORAGE_PREFIX + tab_id, CMDLINE_TARGET_STORAGE_PREFIX + tab_id]),
    // A new page in the tab is not the page that opened the line, and its own embedded copy of the line page must get nothing.
    forget_opener_on_navigation: async (tab_id: number, change: { status?: string | undefined }): Promise<void> => {
      if (change.status === "loading") await deps.tickets.remove([CMDLINE_OPENER_STORAGE_PREFIX + tab_id, CMDLINE_TARGET_STORAGE_PREFIX + tab_id]);
    },
    // For a browser-wide history clear: the typed lines hold page addresses. Waits for the writes before it, so a late record cannot bring the old list back.
    clear_history: (): Promise<void> => {
      const cleared = last_write.then(() => deps.storage.remove(CMDLINE_HISTORY_STORAGE_KEY));
      last_write = keep_chain(cleared);
      return cleared;
    },
    record: (text: string, { is_private, from_addon }: TextOrigin): Promise<void> => {
      if (is_private || from_addon || text.trim() === "") return Promise.resolve();
      const written = last_write.then(async () => deps.storage.set({ [CMDLINE_HISTORY_STORAGE_KEY]: add_to_history(await read(), text) }));
      last_write = keep_chain(written);
      return written;
    },
  };
}
