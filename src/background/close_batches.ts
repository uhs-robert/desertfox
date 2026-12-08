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

  const settle_running = async (): Promise<void> => {
    if (running.size === 0) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([Promise.allSettled([...running]), new Promise((resolve) => (timer = setTimeout(resolve, deps.pending_wait_ms ?? PENDING_WAIT_MS)))]);
    clearTimeout(timer);
  };

  // The newest closed tab, as Firefox's own reopen takes it. A window entry is skipped: `window.undo_close` reopens those.
  const restore_newest_tab = async ({ entries, claimed }: { entries: readonly ClosedEntry[]; claimed: ReadonlyMap<string, string> }): Promise<boolean> => {
    const newest_tab = entries.find((entry) => entry.tab?.sessionId);
    if (!newest_tab) return false;
    await deps.restore(newest_tab.tab!.sessionId!);
    const batch_id = claimed.get(newest_tab.tab!.sessionId!);
    if (batch_id !== undefined) await drop_reopened(batch_id, urls_of(newest_tab));
    return true;
  };

  const record_close = async <T>(batch_id: string, tab_ids: readonly number[], close: () => Promise<T>): Promise<T> => {
    const tabs = await deps.tabs_of(tab_ids);
    if (tabs.length < 2 || tabs.some((tab) => tab.incognito)) return close();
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

  return {
    // Runs `close` as one batch when it takes more than one tab. A private window's closes are not recorded: `u` there reopens one tab, as before.
    record: async <T>(tab_ids: readonly number[], close: () => Promise<T>): Promise<T> => {
      if (tab_ids.length < 2) return close();
      const batch_id = deps.new_id();
      const recording = record_close(batch_id, tab_ids, close);
      running.add(recording);
      running_ids.add(batch_id);
      try {
        return await recording;
      } finally {
        running.delete(recording);
        running_ids.delete(batch_id);
      }
    },
    // Reopens the newest close: every tab of a batch when the newest closed tab belongs to one, else that tab. False when nothing was closed.
    // A batch reopens newest first, so each tab takes back the place it had when it closed.
    // The wait runs inside the turn, so a `u` queued behind another still waits for a batch close that started meanwhile.
    restore_last_close: (): Promise<boolean> =>
      undo_in_turn(async () => {
        await settle_running();
        let claims = await read_claims();
        const newest_close = claims.entries.find((entry) => entry.tab?.sessionId !== undefined || claims.claimed.has(session_id_of(entry) ?? ""));
        const batch_id = newest_close && claims.claimed.get(session_id_of(newest_close)!);
        if (batch_id === undefined) return restore_newest_tab(claims);
        for (let round = 0; round < MAX_RESTORE_ROUNDS; round++) {
          const batch_entries = claims.entries.filter((entry) => claims.claimed.get(session_id_of(entry) ?? "") === batch_id);
          if (batch_entries.length === 0) break;
          // A tab that is gone from the list since the read does not stop the rest.
          for (const entry of batch_entries) await ignore_refusal(deps.restore(session_id_of(entry)!));
          await drop_reopened(batch_id, batch_entries.flatMap(urls_of));
          claims = await read_claims();
        }
        // A close that outlasted the wait keeps its batch, so the next `u` reopens the tabs it closes after this one.
        if (!running_ids.has(batch_id)) await edit((stored) => stored.filter((each) => each.id !== batch_id));
        return true;
      }),
    // Reopens the newest closed tabs one at a time. Returns how many reopened.
    restore_tabs: (count: number): Promise<number> =>
      undo_in_turn(async () => {
        await settle_running();
        let restored = 0;
        while (restored < count && (await restore_newest_tab(await read_claims()))) restored++;
        return restored;
      }),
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
