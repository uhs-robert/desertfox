// The closes that took several tabs at once, so `u` can reopen one whole. Behavior: `docs/design/interfaces_tabs.md`, "Batch undo".

import { CLOSE_BATCHES_STORAGE_KEY } from "../shared/config/storage_keys.ts";
import { ignore_refusal, warn_and_go } from "../shared/swallow.ts";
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

export type CloseBatchDeps = {
  storage: Pick<typeof browser.storage.session, "get" | "set">;
  now: () => number;
  new_id: () => string;
  // The tabs of these ids that still exist.
  tabs_of: (tab_ids: readonly number[]) => Promise<{ url: string; incognito: boolean }[]>;
  recently_closed: () => Promise<ClosedEntry[]>;
  restore: (session_id: string) => Promise<void>;
  // `PENDING_WAIT_MS` unless set. Tests shorten it.
  pending_wait_ms?: number;
};

// Firefox keeps 25 closed tabs, so an older batch has nothing left to reopen.
const MAX_BATCHES = 25;
// `now` can be coarser than the close times Firefox records (reduced timer precision), so the end of a batch reaches a little further.
const END_SLACK_MS = 1000;
// How long `u` waits for a batch close that is still running. A page that asks whether to leave can hold its close for good.
const PENDING_WAIT_MS = 2000;

const session_id_of = (entry: ClosedEntry): string | undefined => entry.tab?.sessionId ?? entry.window?.sessionId;
const urls_of = (entry: ClosedEntry): string[] => (entry.tab ? [entry.tab.url ?? ""] : (entry.window?.tabs ?? []).map((tab) => tab.url ?? ""));
const is_private = (entry: ClosedEntry): boolean => !!(entry.tab?.incognito ?? entry.window?.incognito);

// Session id to the batch that claims it. Each batch takes the entries in its time span whose address it still misses, oldest first: its own
// closes come before a close just after its end, which the slack lets in. A window entry is the last tab of a window that the batch closed with it.
function claim_entries(entries: readonly ClosedEntry[], batches: readonly StoredBatch[]): Map<string, string> {
  const claimed = new Map<string, string>();
  for (const batch of batches.toReversed()) {
    const missing = new Map<string, number>();
    for (const url of batch.urls) missing.set(url, (missing.get(url) ?? 0) + 1);
    const ends = batch.ended_at === undefined ? Infinity : batch.ended_at + END_SLACK_MS;
    const closed_during_batch = (entry: ClosedEntry) => entry.lastModified >= batch.started_at && entry.lastModified <= ends;
    for (const entry of entries.toReversed()) {
      const session_id = session_id_of(entry);
      if (session_id === undefined || claimed.has(session_id) || is_private(entry) || !closed_during_batch(entry)) continue;
      const matched = urls_of(entry).filter((url) => (missing.get(url) ?? 0) > 0);
      if (matched.length === 0) continue;
      for (const url of matched) missing.set(url, missing.get(url)! - 1);
      claimed.set(session_id, batch.id);
    }
  }
  return claimed;
}

export function create_close_batches(deps: CloseBatchDeps) {
  const write_in_turn = create_write_queue();
  const undo_in_turn = create_write_queue();
  // The batch closes of this background that have not ended. Only `u` waits on them: what they close is in storage.
  const running = new Set<Promise<unknown>>();

  const read = async (): Promise<StoredBatch[]> => {
    const stored = (await deps.storage.get(CLOSE_BATCHES_STORAGE_KEY))[CLOSE_BATCHES_STORAGE_KEY];
    return Array.isArray(stored) ? (stored as StoredBatch[]) : [];
  };
  // A failed write loses the batch, and `u` then reopens its tabs one at a time.
  const edit = (change: (batches: StoredBatch[]) => StoredBatch[]) => write_in_turn(async () => deps.storage.set({ [CLOSE_BATCHES_STORAGE_KEY]: change(await read()).slice(-MAX_BATCHES) })).catch(warn_and_go("could not save the batch close"));

  const settle_running = async (): Promise<void> => {
    if (running.size === 0) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([Promise.allSettled([...running]), new Promise((resolve) => (timer = setTimeout(resolve, deps.pending_wait_ms ?? PENDING_WAIT_MS)))]);
    clearTimeout(timer);
  };

  // The newest closed tab, as Firefox's own reopen takes it. A window entry is skipped: `window.undo_close` reopens those.
  const restore_newest_tab = async (entries: readonly ClosedEntry[]): Promise<boolean> => {
    const session_id = entries.find((entry) => entry.tab?.sessionId)?.tab?.sessionId;
    if (session_id === undefined) return false;
    await deps.restore(session_id);
    return true;
  };

  return {
    // Runs `close` as one batch when it takes more than one tab. A private window's closes are not recorded: `u` there reopens one tab, as before.
    record: async <T>(tab_ids: readonly number[], close: () => Promise<T>): Promise<T> => {
      if (tab_ids.length < 2) return close();
      const tabs = await deps.tabs_of(tab_ids);
      if (tabs.length < 2 || tabs.some((tab) => tab.incognito)) return close();
      const batch: StoredBatch = { id: deps.new_id(), started_at: deps.now(), urls: tabs.map((tab) => tab.url) };
      await edit((batches) => [...batches, batch]);
      const closing = close();
      running.add(closing);
      try {
        return await closing;
      } finally {
        running.delete(closing);
        const ended_at = deps.now();
        await edit((batches) => batches.map((each) => (each.id === batch.id ? { ...each, ended_at } : each)));
      }
    },
    // Reopens the newest close: every tab of a batch when the newest closed tab belongs to one, else that tab. False when nothing was closed.
    // A batch reopens newest first, so each tab takes back the place it had when it closed.
    restore_last_close: async (): Promise<boolean> => {
      await settle_running();
      return undo_in_turn(async () => {
        const entries = await deps.recently_closed();
        const batches = await read();
        const claimed = claim_entries(entries, batches);
        const newest_close = entries.find((entry) => entry.tab?.sessionId !== undefined || claimed.has(session_id_of(entry) ?? ""));
        const batch_id = newest_close && claimed.get(session_id_of(newest_close)!);
        if (batch_id === undefined) return restore_newest_tab(entries);
        const batch_session_ids = entries.flatMap((entry) => (claimed.get(session_id_of(entry) ?? "") === batch_id ? [session_id_of(entry)!] : []));
        // A tab that is gone from the list since the read does not stop the rest.
        for (const session_id of batch_session_ids) await ignore_refusal(deps.restore(session_id));
        await edit((stored) => stored.filter((each) => each.id !== batch_id));
        return true;
      });
    },
    // Reopens the newest closed tabs one at a time. Returns how many reopened.
    restore_tabs: async (count: number): Promise<number> => {
      await settle_running();
      return undo_in_turn(async () => {
        let restored = 0;
        while (restored < count && (await restore_newest_tab(await deps.recently_closed()))) restored++;
        return restored;
      });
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
    tabs_of: async (tab_ids) => (await Promise.all(tab_ids.map((id) => ignore_refusal(browser.tabs.get(id))))).flatMap((tab) => (tab ? [{ url: tab.url ?? "", incognito: tab.incognito }] : [])),
    recently_closed: () => browser.sessions.getRecentlyClosed(),
    restore: async (session_id) => void (await browser.sessions.restore(session_id)),
  }));
}

// For the deps of a command module: the shared instance is made on the first close, not when the module loads.
export const record_close_batch: RecordBatch = (tab_ids, close) => shared_close_batches().record(tab_ids, close);
