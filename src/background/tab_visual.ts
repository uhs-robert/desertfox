// The tab range of tab visual mode. Firefox's own multiselection is the display: the active tab is always in it, so the anchor is the
// active tab and only the cursor end moves. The record `{ anchor, cursor, marks? }` per window lives in `storage.session`.

import { TAB_VISUAL_STORAGE_PREFIX } from "../shared/config/storage_keys.ts";
import { RuntimeRefusal } from "../shared/command.ts";
import { counts_as_visible } from "../shared/tab_visible.ts";
import { keep_chain } from "../shared/swallow.ts";
import { create_write_queue } from "./store_turns.ts";

export type VisualTab = { id: number; index: number; active: boolean; highlighted: boolean; hidden: boolean; group_id: number };
// `marks` are the tabs that were selected beside the active one when a `start_marked` began the range. Each move keeps them selected with the range.
export type RangeRecord = { anchor: number; cursor: number; marks?: number[] };
export type VisualAction = "start" | "start_marked" | "down" | "up" | "first" | "last" | "end" | "keep";

export type TabVisualDeps = {
  tabs_in_window: (window_id: number) => Promise<VisualTab[]>;
  collapsed_group_ids: (window_id: number) => Promise<ReadonlySet<number>>;
  // Adds one tab to the selection or takes it out, and never makes it the active tab.
  set_highlighted: (tab_id: number, highlighted: boolean) => Promise<void>;
  read_record: (window_id: number) => Promise<RangeRecord | undefined>;
  write_record: (window_id: number, record: RangeRecord) => Promise<void>;
  remove_record: (window_id: number) => Promise<void>;
};

export { counts_as_visible } from "../shared/tab_visible.ts";

// Strip order without the tabs Firefox's own range skips: hidden tabs and tabs of a collapsed group. The active tab always counts.
export function visible_order(tabs: readonly VisualTab[], collapsed_groups: ReadonlySet<number>): VisualTab[] {
  return tabs.filter((tab) => counts_as_visible(tab) && (tab.active || !collapsed_groups.has(tab.group_id))).toSorted((a, b) => a.index - b.index);
}

// Moves are clamped at the ends. A cursor that left the order (closed, hidden) restarts from the anchor.
export function moved_cursor(order: readonly VisualTab[], record: RangeRecord, action: "down" | "up" | "first" | "last", count: number): number {
  const at = (id: number) => order.findIndex((tab) => tab.id === id);
  const from = at(record.cursor) >= 0 ? at(record.cursor) : at(record.anchor);
  const target = action === "first" ? 0 : action === "last" ? order.length - 1 : from + (action === "down" ? count : -count);
  return order[Math.min(order.length - 1, Math.max(0, target))]!.id;
}

// The tabs between the two ends, ends included, in strip order.
export function range_between(order: readonly VisualTab[], anchor: number, cursor: number): VisualTab[] {
  const ends = [anchor, cursor].map((id) => order.findIndex((tab) => tab.id === id)).toSorted((a, b) => a - b);
  return order.slice(ends[0]!, ends[1]! + 1);
}

// The longest an action waits for the moves before it. A noted run can sit behind a macro replay or a prompt, and the action must still run.
export const ACTION_WAIT_MS = 2000;

type NotedRun = { id: number; tab_id: number; settled: Promise<void>; settle: () => void };

export function make_tab_visual_handler(deps: TabVisualDeps, action_wait_ms = ACTION_WAIT_MS) {
  const in_turn = create_write_queue();
  // The runs of `tab.visual` the background has received and whose move has not finished, oldest first. An action waits for those of its own tab, so it sees every move its page sent before it, however many steps each message takes on its way to the handler.
  // An entry settles when a move of its own run finishes or the run answers, whichever comes first. A later step of the run (a snippet that runs `tab.act`, a prompt) then holds no action. The run carries the entry's id in its context, so a move never settles another run's entry.
  const noted: NotedRun[] = [];
  let last_id = 0;
  const note = (tab_id: number): NotedRun => {
    let resolve!: () => void;
    const settled = new Promise<void>((done) => (resolve = done));
    const entry: NotedRun = {
      id: ++last_id,
      tab_id,
      settled,
      settle: () => {
        const at = noted.indexOf(entry);
        if (at >= 0) noted.splice(at, 1);
        resolve();
      },
    };
    noted.push(entry);
    return entry;
  };

  async function read_window(window_id: number) {
    const tabs = await deps.tabs_in_window(window_id);
    const active = tabs.find((tab) => tab.active);
    if (!active) throw new RuntimeRefusal("no active tab");
    return { tabs, active, order: visible_order(tabs, await deps.collapsed_group_ids(window_id)) };
  }

  // One tab at a time, and never the active tab. `tabs.highlight` sets the whole selection and makes its first tab active, so a tab switch that lands between the read and the call would be undone. Taking the active tab out would switch tabs too.
  const select_only = (tabs: readonly VisualTab[], wanted: ReadonlySet<number>) =>
    Promise.all(tabs.filter((tab) => !tab.active && tab.highlighted !== wanted.has(tab.id)).map((tab) => deps.set_highlighted(tab.id, !tab.highlighted)));

  // A selection made with the mouse goes: the range starts at the active tab alone.
  // `start_marked` is the strip's start: the selected tabs beside the active one stay as marks, so the range begins as the marked set.
  const start = async (window_id: number, keep_marks: boolean) => {
    const { tabs, active, order } = await read_window(window_id);
    if (order.length < 2) throw new RuntimeRefusal("Only one tab to select");
    const marks = keep_marks ? tabs.filter((tab) => tab.highlighted && !tab.active).map((tab) => tab.id) : [];
    await deps.write_record(window_id, { anchor: active.id, cursor: active.id, ...(marks.length > 0 && { marks }) });
    await select_only(tabs, new Set(marks));
  };

  // Only `start` or `start_marked` begins a range. A move with no record, or after a tab switch, is a late key or a typed command in normal mode, and does nothing.
  const move = async (window_id: number, action: "down" | "up" | "first" | "last", count: number) => {
    const { tabs, active, order } = await read_window(window_id);
    const record = await deps.read_record(window_id);
    if (record?.anchor !== active.id) return;
    const cursor = moved_cursor(order, record, action, count);
    await deps.write_record(window_id, { ...record, anchor: active.id, cursor });
    await select_only(tabs, new Set([...range_between(order, active.id, cursor).map((tab) => tab.id), ...(record.marks ?? [])]));
  };

  // A mouse selection with no record stays. Only the range's own tab ends it: the late `end` of a page that hid must not clear a range that `gv` has just started in another tab of the window. A range whose anchor tab is gone ends from any tab, and so does an `end` with no sending tab.
  const end = async (window_id: number, tab_id: number | undefined) => {
    const record = await deps.read_record(window_id);
    if (!record) return;
    const tabs = await deps.tabs_in_window(window_id);
    if (tab_id !== undefined && record.anchor !== tab_id && tabs.some((tab) => tab.id === record.anchor)) return;
    await deps.remove_record(window_id);
    await select_only(tabs, new Set());
  };

  // The tabs stay selected for a command line that acts on them, and a later `end` (the mode's exit, a focus move out of the strip) finds no record and clears nothing. Refused for any range but the sending tab's own, or the line would act on another tab's range or on the active tab alone.
  const keep = async (window_id: number, tab_id: number | undefined) => {
    const record = await deps.read_record(window_id);
    const active = (await deps.tabs_in_window(window_id)).find((tab) => tab.active);
    if (record === undefined || record.anchor !== active?.id || (tab_id ?? record.anchor) !== record.anchor) throw new RuntimeRefusal("The tab range has ended");
    await deps.remove_record(window_id);
  };

  const act = (window_id: number, { action, count = 1 }: { action: VisualAction; count?: number }, tab_id: number | undefined): Promise<void> => {
    switch (action) {
      case "start":
      case "start_marked":
        return start(window_id, action === "start_marked");
      case "end":
        return end(window_id, tab_id);
      case "keep":
        return keep(window_id, tab_id);
      case "down":
      case "up":
      case "first":
      case "last":
        return move(window_id, action, count);
    }
  };

  return {
    // `from` is the context of the run: the tab that sent it and the id of its noted entry.
    run: (window_id: number, args: { action: VisualAction; count?: number }, from: { tab_id?: number | undefined; noted_run?: number | undefined } = {}): Promise<void> => {
      const turn = in_turn(() => act(window_id, args, from.tab_id));
      if (from.noted_run !== undefined) void keep_chain(turn).then(() => noted.find((entry) => entry.id === from.noted_run)?.settle());
      return turn;
    },
    // Called as the run message arrives, with the sender's tab. The answer is the id the run carries.
    note_run: (tab_id: number): number => note(tab_id).id,
    answered: (id: number, answer: Promise<unknown>): void => {
      void keep_chain(answer).then(() => noted.find((entry) => entry.id === id)?.settle());
    },
    // The limit covers the whole wait, the queue included. Past it the action reads the selection as it is.
    idle: async (tab_id: number | undefined): Promise<void> => {
      const own = noted.filter((entry) => entry.tab_id === tab_id).map((entry) => entry.settled);
      let timer: ReturnType<typeof setTimeout> | undefined;
      const settled_moves = Promise.all(own).then(() => in_turn(async () => {}));
      await Promise.race([settled_moves, new Promise<void>((done) => (timer = setTimeout(done, action_wait_ms)))]);
      clearTimeout(timer);
    },
    forget_window: (window_id: number): Promise<void> => in_turn(() => deps.remove_record(window_id)),
    // The anchor of the window's range when it is the active tab, the one kind of range a move or an action may run on.
    range_anchor: (window_id: number): Promise<number | undefined> =>
      in_turn(async () => {
        const record = await deps.read_record(window_id);
        return record !== undefined && (await deps.tabs_in_window(window_id)).some((tab) => tab.active && tab.id === record.anchor) ? record.anchor : undefined;
      }),
  };
}

type SessionStorage = Pick<typeof browser.storage.session, "get" | "set" | "remove">;

// `storage` is a getter because the command module is imported where `browser` does not exist (the docs and the commands.json build).
export function session_record_store(session: () => SessionStorage): Pick<TabVisualDeps, "read_record" | "write_record" | "remove_record"> {
  const key_of = (window_id: number) => TAB_VISUAL_STORAGE_PREFIX + window_id;
  const storage = { get: (key: string) => session().get(key), set: (items: Record<string, unknown>) => session().set(items), remove: (key: string) => session().remove(key) };
  return {
    read_record: async (window_id) => {
      const stored = (await storage.get(key_of(window_id)))[key_of(window_id)] as Partial<RangeRecord> | undefined;
      if (typeof stored?.anchor !== "number" || typeof stored.cursor !== "number") return undefined;
      const marks = Array.isArray(stored.marks) ? stored.marks.filter((id): id is number => typeof id === "number") : [];
      return { anchor: stored.anchor, cursor: stored.cursor, ...(marks.length > 0 && { marks }) };
    },
    write_record: (window_id, record) => storage.set({ [key_of(window_id)]: record }),
    remove_record: (window_id) => storage.remove(key_of(window_id)),
  };
}
