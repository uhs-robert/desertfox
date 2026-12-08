// The closes that took several tabs at once, so `u` can reopen one whole, and the tabs each `u` reopened, so `<C-r>` can close them again.
// Behavior: `docs/design/interfaces_tabs.md`, "Batch undo".

import { CLOSE_BATCHES_STORAGE_KEY, CLOSE_REDO_STORAGE_KEY } from "../shared/config/storage_keys.ts";
import { ignore_refusal, refused_as, warn_and_go } from "../shared/swallow.ts";
import { create_write_queue } from "./store_turns.ts";

// A batch knows its tabs only by address and time: Firefox gives a closed tab its session id when the close ends, and the closes run in parallel, so
// their entries come in any order. `ended_at` is absent while the close runs, and stays absent when the background stopped during it.
type StoredBatch = { id: string; started_at: number; ended_at?: number; urls: string[] };

// What `sessions.getRecentlyClosed` gives, newest first. `lastModified` is the close time in ms.
export type ClosedEntry = {
  lastModified: number;
  tab?: { sessionId?: string | undefined; url?: string | undefined; incognito?: boolean | undefined } | undefined;
  window?: { sessionId?: string | undefined; incognito?: boolean | undefined; tabs?: { url?: string | undefined }[] | undefined } | undefined;
};

// A tab that `u` reopened. Its address is the closed entry's: a tab that has not finished loading can still show another one.
type ReopenedTab = { id: number; window_id: number; url: string };
// One record per `u`, oldest first. Every close of a DesertFox command adds one to `epoch`, so a `u` that a close overtook keeps no record.
type StoredRedo = { epoch: number; records: ReopenedTab[][] };

export type LiveTab = { id: number; window_id: number; url: string; incognito: boolean };

export type CloseBatchDeps = {
  storage: Pick<typeof browser.storage.session, "get" | "set">;
  now: () => number;
  new_id: () => string;
  // The tabs of these ids that still exist.
  tabs_of: (tab_ids: readonly number[]) => Promise<LiveTab[]>;
  recently_closed: () => Promise<ClosedEntry[]>;
  // The tabs the entry came back as, in the order of the entry's tabs. `url` is undefined when the browser gives none.
  restore: (session_id: string) => Promise<{ id: number; window_id: number; incognito: boolean; url: string | undefined }[]>;
  // `PENDING_WAIT_MS` unless set. Tests shorten it.
  pending_wait_ms?: number;
};

// Firefox keeps 25 closed tabs, so an older batch has nothing left to reopen.
const MAX_BATCHES = 25;
// One `<C-r>` per `u`, and `u` reaches back no further than the 25 batches.
const MAX_REDO_RECORDS = 25;
// `now` can be coarser than the close times Firefox records (reduced timer precision), so the end of a batch reaches a little further.
const END_SLACK_MS = 1000;
// How long `u` waits for a batch close that is still running. A page that asks whether to leave can hold its close for good.
const PENDING_WAIT_MS = 2000;
// The span of a batch with no end that no close of this background runs: the background stopped during its close.
const ORPHAN_SPAN_MS = 60_000;
// A batch that closed its window comes back in steps: the window first, then the tabs Firefox filed inside it. Each step reads the list again.
const MAX_RESTORE_ROUNDS = 4;

const session_id_of = (entry: ClosedEntry): string | undefined => entry.tab?.sessionId ?? entry.window?.sessionId;
const urls_of = (entry: ClosedEntry): string[] => (entry.tab ? [entry.tab.url ?? ""] : (entry.window?.tabs ?? []).map((tab) => tab.url ?? ""));
const is_private = (entry: ClosedEntry): boolean => !!(entry.tab?.incognito ?? entry.window?.incognito);

// The addresses of `batch` without one copy of each address in `gone`.
function without_urls(batch: StoredBatch, gone: readonly string[]): StoredBatch {
  const urls = [...batch.urls];
  for (const url of gone) {
    const at = urls.indexOf(url);
    if (at !== -1) urls.splice(at, 1);
  }
  return { ...batch, urls };
}

// Session id to the batch that claims it. Each batch takes the entries in a span whose address it still misses. Every batch takes from its own
// span first, oldest batch first, and only then from the slack after its end, so a batch never takes the closes of the next one.
// A window entry holds the last tabs of a window that the batch closed with it.
function claim_entries(entries: readonly ClosedEntry[], batches: readonly StoredBatch[], end_of: (batch: StoredBatch) => number): Map<string, string> {
  const claimed = new Map<string, string>();
  const missing_of = new Map(batches.map((batch) => [batch.id, [...batch.urls]]));
  const claim_in = (batch: StoredBatch, from: number, to: number) => {
    for (const entry of entries.toReversed()) {
      const missing = missing_of.get(batch.id)!;
      const session_id = session_id_of(entry);
      if (session_id === undefined || claimed.has(session_id) || is_private(entry) || entry.lastModified < from || entry.lastModified > to) continue;
      const still_missing = without_urls({ ...batch, urls: missing }, urls_of(entry)).urls;
      if (still_missing.length === missing.length) continue;
      missing_of.set(batch.id, still_missing);
      claimed.set(session_id, batch.id);
    }
  };
  for (const batch of batches) claim_in(batch, batch.started_at, end_of(batch));
  for (const batch of batches) claim_in(batch, end_of(batch), end_of(batch) + END_SLACK_MS);
  return claimed;
}

export function create_close_batches(deps: CloseBatchDeps) {
  const write_in_turn = create_write_queue();
  const redo_write_in_turn = create_write_queue();
  // `u` and `<C-r>` both run in this turn, so a redo never reads the stack while a `u` fills it.
  const undo_in_turn = create_write_queue();
  // The batch closes of this background that have not ended, from the first step of `record`. Only `u` waits on them: what they close is in storage.
  const running = new Set<Promise<unknown>>();
  const running_ids = new Set<string>();

  const read = async (): Promise<StoredBatch[]> => {
    const stored = (await deps.storage.get(CLOSE_BATCHES_STORAGE_KEY))[CLOSE_BATCHES_STORAGE_KEY];
    return Array.isArray(stored) ? (stored as StoredBatch[]) : [];
  };
  // A failed write loses the batch, and `u` then reopens its tabs one at a time.
  const edit = (change: (batches: StoredBatch[]) => StoredBatch[]) => write_in_turn(async () => deps.storage.set({ [CLOSE_BATCHES_STORAGE_KEY]: change(await read()).slice(-MAX_BATCHES) })).catch(warn_and_go("could not save the batch close"));
  // Tabs reopened by `u` leave their batch, so a later close of the same address is no part of it.
  const drop_reopened = (batch_id: string, urls: readonly string[]) => edit((batches) => batches.map((each) => (each.id === batch_id ? without_urls(each, urls) : each)));

  const end_of = (batch: StoredBatch): number => batch.ended_at ?? (running_ids.has(batch.id) ? Infinity : batch.started_at + ORPHAN_SPAN_MS);
  const read_claims = async () => {
    const entries = await deps.recently_closed();
    return { entries, claimed: claim_entries(entries, await read(), end_of) };
  };

  const read_redo = async (): Promise<StoredRedo> => {
    const stored = (await deps.storage.get(CLOSE_REDO_STORAGE_KEY))[CLOSE_REDO_STORAGE_KEY] as StoredRedo | undefined;
    return stored && Array.isArray(stored.records) ? stored : { epoch: 0, records: [] };
  };
  // A failed write loses the redo of the newest `u`, or keeps a stack that a close should have cleared. Each tab still has to match to close.
  const edit_redo = (change: (redo: StoredRedo) => StoredRedo) =>
    redo_write_in_turn(async () => {
      const redo = change(await read_redo());
      await deps.storage.set({ [CLOSE_REDO_STORAGE_KEY]: { ...redo, records: redo.records.slice(-MAX_REDO_RECORDS) } });
    }).catch(warn_and_go("could not save the redo"));
  // Reads go through the write turn too, so a clear queued before them counts.
  const redo_epoch = () => refused_as(redo_write_in_turn(async () => (await read_redo()).epoch), -1);
  const clear_redo = () => edit_redo((redo) => ({ epoch: redo.epoch + 1, records: [] }));
  const push_redo = (epoch: number, reopened: readonly ReopenedTab[]) => {
    if (reopened.length === 0) return;
    return edit_redo((redo) => (redo.epoch === epoch ? { ...redo, records: [...redo.records, [...reopened]] } : redo));
  };

  // Private tabs stay out of the redo, as they stay out of batches.
  const reopen = async (entry: ClosedEntry, reopened: ReopenedTab[]): Promise<void> => {
    const tabs = await deps.restore(session_id_of(entry)!);
    const urls = urls_of(entry);
    reopened.push(...tabs.flatMap((tab, index) => (tab.incognito ? [] : [{ id: tab.id, window_id: tab.window_id, url: urls[index] ?? tab.url ?? "" }])));
  };

  const settle_running = async (): Promise<void> => {
    if (running.size === 0) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([Promise.allSettled([...running]), new Promise((resolve) => (timer = setTimeout(resolve, deps.pending_wait_ms ?? PENDING_WAIT_MS)))]);
    clearTimeout(timer);
  };

  // The newest closed tab, as Firefox's own reopen takes it. A window entry is skipped: `window.undo_close` reopens those.
  const restore_newest_tab = async ({ entries, claimed }: { entries: readonly ClosedEntry[]; claimed: ReadonlyMap<string, string> }, reopened: ReopenedTab[]): Promise<boolean> => {
    const newest_tab = entries.find((entry) => entry.tab?.sessionId);
    if (!newest_tab) return false;
    await reopen(newest_tab, reopened);
    const batch_id = claimed.get(newest_tab.tab!.sessionId!);
    if (batch_id !== undefined) await drop_reopened(batch_id, urls_of(newest_tab));
    return true;
  };

  const record_close = async <T>(batch_id: string, tab_ids: readonly number[], close: () => Promise<T>, min_tabs: number): Promise<T> => {
    const tabs = await deps.tabs_of(tab_ids);
    if (tabs.length < min_tabs || tabs.some((tab) => tab.incognito)) return close();
    const batch: StoredBatch = { id: batch_id, started_at: deps.now(), urls: tabs.map((tab) => tab.url) };
    await edit((batches) => [...batches, batch]);
    try {
      return await close();
    } catch (error) {
      // A refused close can leave tabs open, and a later close of one of them is no part of this batch.
      const still_open = (await deps.tabs_of(tab_ids)).map((tab) => tab.url);
      await edit((batches) => batches.map((each) => (each.id === batch.id ? without_urls(each, still_open) : each)));
      throw error;
    } finally {
      const ended_at = deps.now();
      await edit((batches) => batches.map((each) => (each.id === batch.id ? { ...each, ended_at } : each)));
    }
  };

  // `record` without the redo clear, for the redo's own close.
  const record_keeping_redo = async <T>(tab_ids: readonly number[], close: () => Promise<T>, min_tabs = 2): Promise<T> => {
    if (tab_ids.length < min_tabs) return close();
    const batch_id = deps.new_id();
    const recording = record_close(batch_id, tab_ids, close, min_tabs);
    running.add(recording);
    running_ids.add(batch_id);
    try {
      return await recording;
    } finally {
      running.delete(recording);
      running_ids.delete(batch_id);
    }
  };

  // The tabs to close again, newest reopened first, and the reopened tabs they use up. Without a count that is the newest record, with one
  // as many tabs as the count, across records. A tab that closed, moved to another window or left its address is used up and skipped.
  const pick_redo = async (records: readonly ReopenedTab[][], count: number) => {
    const candidates = (count === 0 ? (records.at(-1) ?? []) : records.flat()).toReversed();
    const live = new Map((await deps.tabs_of(candidates.map((tab) => tab.id))).map((tab) => [tab.id, tab]));
    const unchanged = (tab: ReopenedTab) => {
      const now = live.get(tab.id);
      return now !== undefined && !now.incognito && now.window_id === tab.window_id && now.url === tab.url;
    };
    if (count === 0) return { closing: candidates.filter(unchanged), used: candidates };
    const closing: ReopenedTab[] = [];
    const used: ReopenedTab[] = [];
    for (const tab of candidates) {
      if (closing.length === count) break;
      used.push(tab);
      if (unchanged(tab)) closing.push(tab);
    }
    return { closing, used };
  };

  return {
    // Runs `close` as one batch when it takes more than one tab. A private window's closes are not recorded: `u` there reopens one tab, as before.
    // Every close clears the redo stack, as a change after an undo does in vim. Queued, not awaited: the clear needs only to come before a later `u` writes.
    // `min_tabs: 1` is for a close of whole windows: plain `u` skips a window entry that no batch claims, so even one tab needs its batch.
    record: <T>(tab_ids: readonly number[], close: () => Promise<T>, { min_tabs = 2 }: { min_tabs?: number } = {}): Promise<T> => {
      void clear_redo();
      return record_keeping_redo(tab_ids, close, min_tabs);
    },
    // For the closes that take no batch: a window close, the host's close verb, the sidebar's last tab close.
    clear_redo,
    // Reopens the newest close: every tab of a batch when the newest closed tab belongs to one, else that tab. False when nothing was closed.
    // A batch reopens newest first, so each tab takes back the place it had when it closed.
    // The wait runs inside the turn, so a `u` queued behind another still waits for a batch close that started meanwhile.
    restore_last_close: (): Promise<boolean> =>
      undo_in_turn(async () => {
        const epoch = await redo_epoch();
        await settle_running();
        let claims = await read_claims();
        const reopened: ReopenedTab[] = [];
        const newest_close = claims.entries.find((entry) => entry.tab?.sessionId !== undefined || claims.claimed.has(session_id_of(entry) ?? ""));
        const batch_id = newest_close && claims.claimed.get(session_id_of(newest_close)!);
        if (batch_id === undefined) {
          const restored = await restore_newest_tab(claims, reopened);
          await push_redo(epoch, reopened);
          return restored;
        }
        for (let round = 0; round < MAX_RESTORE_ROUNDS; round++) {
          const batch_entries = claims.entries.filter((entry) => claims.claimed.get(session_id_of(entry) ?? "") === batch_id);
          if (batch_entries.length === 0) break;
          // A tab that is gone from the list since the read does not stop the rest.
          for (const entry of batch_entries) await ignore_refusal(reopen(entry, reopened));
          await drop_reopened(batch_id, batch_entries.flatMap(urls_of));
          claims = await read_claims();
        }
        // A close that outlasted the wait keeps its batch, so the next `u` reopens the tabs it closes after this one.
        if (!running_ids.has(batch_id)) await edit((stored) => stored.filter((each) => each.id !== batch_id));
        await push_redo(epoch, reopened);
        return true;
      }),
    // Reopens the newest closed tabs one at a time. Returns how many reopened.
    restore_tabs: (count: number): Promise<number> =>
      undo_in_turn(async () => {
        const epoch = await redo_epoch();
        await settle_running();
        let restored = 0;
        const reopened: ReopenedTab[] = [];
        // A restore that fails partway still leaves the tabs before it open, and `<C-r>` must reach them.
        try {
          while (restored < count && (await restore_newest_tab(await read_claims(), reopened))) restored++;
        } finally {
          await push_redo(epoch, reopened);
        }
        return restored;
      }),
    // Closes again the tabs the newest `u` reopened, or with a count that many of the newest reopened tabs. Answers how many it closed.
    // Two or more close as one batch, so `u` reopens them whole. Its own close keeps the rest of the stack.
    // The close starts inside the turn but ends outside it: a page that asks whether to leave must not hold every later `u`, and a `u` behind
    // it waits for the batch as for any other.
    redo_close: async (count: number, close_in_window: (window_id: number, tab_ids: number[]) => Promise<unknown>): Promise<number> => {
      const { tabs, epoch, closing } = await undo_in_turn(async () => {
        const { epoch, records } = await redo_write_in_turn(read_redo);
        const { closing: tabs, used } = await pick_redo(records, count);
        const used_ids = new Set(used.map((tab) => tab.id));
        await edit_redo((redo) => ({ ...redo, records: redo.records.map((record) => record.filter((tab) => !used_ids.has(tab.id))).filter((record) => record.length > 0) }));
        const close_all = async () => {
          for (const window_id of new Set(tabs.map((tab) => tab.window_id))) await close_in_window(window_id, tabs.filter((tab) => tab.window_id === window_id).map((tab) => tab.id));
        };
        return { tabs, epoch, closing: tabs.length === 0 ? undefined : record_keeping_redo(tabs.map((tab) => tab.id), close_all) };
      });
      try {
        await closing;
      } catch (error) {
        // A refused close leaves tabs open. They go back on the stack as its newest record, unless a close cleared it meanwhile.
        const still_open = new Set((await deps.tabs_of(tabs.map((tab) => tab.id))).map((tab) => tab.id));
        await push_redo(epoch, tabs.filter((tab) => still_open.has(tab.id)).toReversed());
        throw error;
      }
      return tabs.length;
    },
  };
}

export type CloseBatches = ReturnType<typeof create_close_batches>;
export type RecordBatch = CloseBatches["record"];

let shared: CloseBatches | undefined;
export function shared_close_batches(): CloseBatches {
  return (shared ??= create_close_batches({
    storage: browser.storage.session,
    now: () => Date.now(),
    new_id: () => crypto.randomUUID(),
    tabs_of: async (tab_ids) => (await Promise.all(tab_ids.map((id) => ignore_refusal(browser.tabs.get(id))))).flatMap((tab) => (tab?.id === undefined ? [] : [{ id: tab.id, window_id: tab.windowId ?? -1, url: tab.url ?? "", incognito: tab.incognito }])),
    recently_closed: () => browser.sessions.getRecentlyClosed(),
    restore: async (session_id) => {
      const session = await browser.sessions.restore(session_id);
      const tabs = session.tab ? [session.tab] : (session.window?.tabs ?? []);
      return tabs.flatMap((tab) => (tab.id === undefined ? [] : [{ id: tab.id, window_id: tab.windowId ?? session.window?.id ?? -1, incognito: tab.incognito, url: tab.url }]));
    },
  }));
}

// For the deps of a command module: the shared instance is made on the first close, not when the module loads.
export const record_close_batch: RecordBatch = (tab_ids, close, options) => shared_close_batches().record(tab_ids, close, options);
export const clear_close_redo = (): Promise<void> => shared_close_batches().clear_redo();
