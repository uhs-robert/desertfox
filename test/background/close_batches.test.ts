import assert from "node:assert/strict";
import { test } from "node:test";
import { create_close_batches } from "../../src/background/close_batches.ts";
import type { ClosedEntry } from "../../src/background/close_batches.ts";
import { close_tabs } from "../../src/background/tab_actions.ts";

const yield_now = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

// Firefox's closed-tab list, newest first, capped at 25 entries as `browser.sessionstore.max_tabs_undo` is. The clock moves 1 ms per close.
function make_browser() {
  const tabs = new Map<number, { url: string; incognito: boolean }>();
  let closed: ClosedEntry[] = [];
  let clock = 1000;
  let next_session = 1;
  const restored: string[] = [];
  const push = (entry: ClosedEntry) => (closed = [entry, ...closed].slice(0, 25));
  const browser = {
    open: (id: number, url: string, incognito = false) => void tabs.set(id, { url, incognito }),
    tab: (id: number) => tabs.get(id),
    // One remove, as `close_tabs` makes them. `delay` turns let the parallel closes finish out of order.
    remove: async (id: number, delay = 0) => {
      for (let turn = 0; turn < delay; turn++) await yield_now();
      const tab = tabs.get(id);
      if (!tab) throw new Error("Invalid tab ID");
      tabs.delete(id);
      clock += 1;
      // A private tab is listed only while its window is open, as Firefox does.
      push({ lastModified: clock, tab: { sessionId: `s${next_session++}`, url: tab.url, incognito: tab.incognito } });
    },
    // The last tab of a window closes the window: Firefox lists a window entry holding that tab.
    remove_last_of_window: (id: number) => {
      const tab = tabs.get(id)!;
      tabs.delete(id);
      clock += 1;
      push({ lastModified: clock, window: { sessionId: `w${next_session++}`, tabs: [{ url: tab.url }] } });
    },
    closed: () => closed,
    restored,
    tick: (ms: number) => void (clock += ms),
    now: () => clock,
  };
  return browser;
}

function make(browser: ReturnType<typeof make_browser>, data = new Map<string, unknown>(), pending_wait_ms?: number) {
  let id = 0;
  return create_close_batches({
    storage: {
      get: async (key: string) => (data.has(key) ? { [key]: structuredClone(data.get(key)) } : {}),
      set: async (items: Record<string, unknown>) => void Object.entries(items).forEach(([key, value]) => data.set(key, structuredClone(value))),
    } as never,
    now: browser.now,
    new_id: () => `b${++id}`,
    tabs_of: async (ids) => ids.flatMap((tab_id) => browser.tab(tab_id) ?? []),
    recently_closed: async () => (await yield_now(), browser.closed()),
    restore: async (session_id) => {
      await yield_now();
      const index = browser.closed().findIndex((entry) => (entry.tab?.sessionId ?? entry.window?.sessionId) === session_id);
      if (index === -1) throw new Error("no session");
      browser.closed().splice(index, 1);
      browser.restored.push(session_id);
    },
    ...(pending_wait_ms !== undefined && { pending_wait_ms }),
  });
}

function open_tabs(browser: ReturnType<typeof make_browser>, from: number, count: number, url_of = (id: number) => `https://a.test/${id}`, incognito = false): number[] {
  const ids = Array.from({ length: count }, (_, index) => from + index);
  for (const id of ids) browser.open(id, url_of(id), incognito);
  return ids;
}

// The batch close as `tab.act close` runs it: parallel single removes, finishing in reverse order.
const close_in_parallel = (browser: ReturnType<typeof make_browser>, ids: number[]) => close_tabs({ remove: ([id]) => browser.remove(id!, ids.length - ids.indexOf(id!)) }, ids);

test("one u reopens every tab of a batch whose closes finished out of order, newest close first", async () => {
  const browser = make_browser();
  const batches = make(browser);
  open_tabs(browser, 1, 1);
  await browser.remove(1);
  const ids = open_tabs(browser, 10, 12);
  assert.equal(await batches.record(ids, () => close_in_parallel(browser, ids)), 12);
  assert.equal(await batches.restore_last_close(), true);
  assert.equal(browser.restored.length, 12);
  assert.deepEqual(browser.closed().map((entry) => entry.tab?.url), ["https://a.test/1"]);
  // The next u is the single close from before the batch.
  assert.equal(await batches.restore_last_close(), true);
  assert.equal(browser.closed().length, 0);
  assert.equal(await batches.restore_last_close(), false);
});

test("a single close after a batch: u reopens that tab, and the next u the batch", async () => {
  const browser = make_browser();
  const batches = make(browser);
  const ids = open_tabs(browser, 10, 4);
  await batches.record(ids, () => close_in_parallel(browser, ids));
  open_tabs(browser, 50, 1);
  browser.tick(5000);
  await batches.record([50], () => browser.remove(50));
  await batches.restore_last_close();
  assert.equal(browser.restored.length, 1);
  assert.equal(browser.closed().length, 4);
  await batches.restore_last_close();
  assert.equal(browser.closed().length, 0);
});

test("a single close at an address the batch also closed stays out of the batch", async () => {
  const browser = make_browser();
  const batches = make(browser);
  const same = () => "https://a.test/same";
  open_tabs(browser, 1, 1, same);
  await browser.remove(1);
  browser.tick(50);
  const ids = open_tabs(browser, 10, 3, same);
  await batches.record(ids, () => close_in_parallel(browser, ids));
  open_tabs(browser, 20, 1, same);
  await browser.remove(20);
  await batches.restore_last_close();
  assert.equal(browser.closed().length, 4, "only the newest single close reopened");
  await batches.restore_last_close();
  assert.equal(browser.closed().length, 1, "the batch reopened and the older close stayed");
});

test("a batch larger than the 25 Firefox keeps reopens the 25 left, and a partly evicted one what remains", async () => {
  const browser = make_browser();
  const batches = make(browser);
  const big = open_tabs(browser, 100, 30);
  await batches.record(big, () => close_in_parallel(browser, big));
  assert.equal(browser.closed().length, 25);
  await batches.restore_last_close();
  assert.equal(browser.restored.length, 25);
  assert.equal(browser.closed().length, 0);

  const first = open_tabs(browser, 200, 10);
  await batches.record(first, () => close_in_parallel(browser, first));
  browser.tick(5000);
  const second = open_tabs(browser, 300, 20);
  await batches.record(second, () => close_in_parallel(browser, second));
  await batches.restore_last_close();
  assert.equal(browser.closed().length, 5, "the second batch reopened whole");
  await batches.restore_last_close();
  assert.equal(browser.closed().length, 0, "the five tabs left of the first batch reopened");
});

test("a batch whose last tab closed the window reopens that window with the tabs", async () => {
  const browser = make_browser();
  const batches = make(browser);
  const ids = open_tabs(browser, 10, 3);
  await batches.record(ids, async () => {
    await browser.remove(10);
    await browser.remove(11);
    browser.remove_last_of_window(12);
  });
  await batches.restore_last_close();
  assert.equal(browser.restored.length, 3);
  assert.ok(browser.restored.some((id) => id.startsWith("w")));
});

test("a window closed after a batch does not hide the batch from u", async () => {
  const browser = make_browser();
  const batches = make(browser);
  const ids = open_tabs(browser, 10, 3);
  await batches.record(ids, () => close_in_parallel(browser, ids));
  browser.tick(5000);
  open_tabs(browser, 40, 1);
  browser.remove_last_of_window(40);
  await batches.restore_last_close();
  assert.equal(browser.restored.length, 3);
  assert.deepEqual(browser.closed().map((entry) => entry.window?.sessionId !== undefined), [true]);
});

test("a private batch is not recorded, so u reopens one tab as before", async () => {
  const browser = make_browser();
  const data = new Map<string, unknown>();
  const batches = make(browser, data);
  const ids = open_tabs(browser, 10, 3, undefined, true);
  await batches.record(ids, () => close_in_parallel(browser, ids));
  assert.equal(data.size, 0);
  await batches.restore_last_close();
  assert.equal(browser.restored.length, 1);
});

test("after a browser restart the batches are gone and u reopens one tab", async () => {
  const browser = make_browser();
  const ids = open_tabs(browser, 10, 3);
  await make(browser).record(ids, () => close_in_parallel(browser, ids));
  const after_restart = make(browser, new Map());
  await after_restart.restore_last_close();
  assert.equal(browser.restored.length, 1);
});

test("a background restart keeps the batch, so u still reopens it whole", async () => {
  const browser = make_browser();
  const data = new Map<string, unknown>();
  const ids = open_tabs(browser, 10, 3);
  await make(browser, data).record(ids, () => close_in_parallel(browser, ids));
  await make(browser, data).restore_last_close();
  assert.equal(browser.restored.length, 3);
});

test("two u presses at once: the first reopens the batch, the second the close before it", async () => {
  const browser = make_browser();
  const batches = make(browser);
  open_tabs(browser, 1, 1);
  await browser.remove(1);
  const ids = open_tabs(browser, 10, 5);
  await batches.record(ids, () => close_in_parallel(browser, ids));
  assert.deepEqual(await Promise.all([batches.restore_last_close(), batches.restore_last_close()]), [true, true]);
  assert.equal(browser.restored.length, 6);
  assert.equal(browser.closed().length, 0);
});

test("u during a batch close waits for it and reopens the whole batch", async () => {
  const browser = make_browser();
  const batches = make(browser);
  const ids = open_tabs(browser, 10, 6);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const closing = batches.record(ids, async () => {
    await close_in_parallel(browser, ids.slice(0, 3));
    await gate;
    await close_in_parallel(browser, ids.slice(3));
  });
  await yield_now();
  const undo = batches.restore_last_close();
  await yield_now();
  release();
  await closing;
  assert.equal(await undo, true);
  assert.equal(browser.restored.length, 6);
});

test("u stops waiting on a close a page holds, and reopens what closed so far", async () => {
  const browser = make_browser();
  const batches = make(browser, new Map(), 20);
  const ids = open_tabs(browser, 10, 4);
  void batches.record(ids, async () => {
    await close_in_parallel(browser, ids.slice(0, 3));
    await new Promise(() => undefined);
  });
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(await batches.restore_last_close(), true);
  assert.equal(browser.restored.length, 3);
});

test("a count reopens single tabs, also after a batch close", async () => {
  const browser = make_browser();
  const batches = make(browser);
  const ids = open_tabs(browser, 10, 5);
  await batches.record(ids, () => close_in_parallel(browser, ids));
  assert.equal(await batches.restore_tabs(3), 3);
  assert.equal(browser.closed().length, 2);
  // The rest of the batch is still the newest close.
  await batches.restore_last_close();
  assert.equal(browser.closed().length, 0);
  assert.equal(await batches.restore_tabs(3), 0);
});
