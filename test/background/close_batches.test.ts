import assert from "node:assert/strict";
import { test } from "node:test";
import { create_close_batches } from "../../src/background/close_batches.ts";
import type { ClosedEntry } from "../../src/background/close_batches.ts";
import { close_tabs } from "../../src/background/tab_actions.ts";

const yield_now = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

// Firefox's closed tabs: each window keeps its newest 25, as `browser.sessionstore.max_tabs_undo` says. The clock moves 1 ms per close.
// As `getRecentlyClosed` does, the list shows the newest 25 entries of all windows and hides the rest, and it lists the closed tabs of open
// windows only: a window's earlier closed tabs go inside its window entry when it closes, and come back as tab entries when the window reopens.
function make_browser() {
  const tabs = new Map<number, { url: string; incognito: boolean; window: number }>();
  let closed: ClosedEntry[] = [];
  const window_of_session = new Map<string, number>();
  const filed_in_window = new Map<string, ClosedEntry[]>();
  let clock = 1000;
  let next_session = 1;
  const restored: string[] = [];
  const by_newest = (a: ClosedEntry, b: ClosedEntry) => b.lastModified - a.lastModified;
  const push = (entry: ClosedEntry, window?: number) => {
    closed = [entry, ...closed];
    const kept_by_window = closed.filter((each) => each.tab && window_of_session.get(each.tab.sessionId!) === window);
    closed = closed.filter((each) => !kept_by_window.slice(25).includes(each));
  };
  const browser = {
    open: (id: number, url: string, incognito = false, window = 1) => void tabs.set(id, { url, incognito, window }),
    tab: (id: number) => tabs.get(id),
    // One remove, as `close_tabs` makes them. `delay` turns let the parallel closes finish out of order.
    remove: async (id: number, delay = 0) => {
      for (let turn = 0; turn < delay; turn++) await yield_now();
      const tab = tabs.get(id);
      if (!tab) throw new Error("Invalid tab ID");
      tabs.delete(id);
      clock += 1;
      const session_id = `s${next_session++}`;
      window_of_session.set(session_id, tab.window);
      // A private tab is listed only while its window is open, as Firefox does.
      push({ lastModified: clock, tab: { sessionId: session_id, url: tab.url, incognito: tab.incognito } }, tab.window);
    },
    // The last tab of a window closes the window: Firefox lists a window entry holding that tab, with the window's closed tabs filed inside it.
    remove_last_of_window: (id: number) => {
      const tab = tabs.get(id)!;
      tabs.delete(id);
      clock += 1;
      const filed = closed.filter((entry) => entry.tab && window_of_session.get(entry.tab.sessionId!) === tab.window);
      closed = closed.filter((entry) => !filed.includes(entry));
      const session_id = `w${next_session++}`;
      filed_in_window.set(session_id, filed);
      push({ lastModified: clock, window: { sessionId: session_id, tabs: [{ url: tab.url }] } });
    },
    // Several tabs close their window at once: one window entry holds all of them.
    close_window: (ids: number[]) => {
      const urls = ids.map((id) => tabs.get(id)!.url);
      for (const id of ids) tabs.delete(id);
      clock += 1;
      push({ lastModified: clock, window: { sessionId: `w${next_session++}`, tabs: urls.map((url) => ({ url })) } });
    },
    restore: async (session_id: string) => {
      await yield_now();
      const index = closed.findIndex((entry) => (entry.tab?.sessionId ?? entry.window?.sessionId) === session_id);
      if (index === -1) throw new Error("no session");
      closed.splice(index, 1);
      closed = [...closed, ...(filed_in_window.get(session_id) ?? [])].sort(by_newest);
      restored.push(session_id);
    },
    closed: () => closed.slice(0, 25),
    stored_count: () => closed.length,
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
    restore: browser.restore,
    ...(pending_wait_ms !== undefined && { pending_wait_ms }),
  });
}

function open_tabs(browser: ReturnType<typeof make_browser>, from: number, count: number, url_of = (id: number) => `https://a.test/${id}`, incognito = false, window = 1): number[] {
  const ids = Array.from({ length: count }, (_, index) => from + index);
  for (const id of ids) browser.open(id, url_of(id), incognito, window);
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
  open_tabs(browser, 40, 1, undefined, false, 2);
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

test("a batch that closed one window and tabs of another reopens whole", async () => {
  const browser = make_browser();
  const batches = make(browser);
  // Firefox lists at most 25 entries in all. The fake caps its one list, so the second window's tabs wait behind a closed window instead.
  const first = open_tabs(browser, 10, 20, undefined, false, 1);
  const second = open_tabs(browser, 40, 4, undefined, false, 2);
  await batches.record([...first, ...second], async () => {
    await close_in_parallel(browser, second.slice(0, 3));
    await close_in_parallel(browser, first);
    browser.remove_last_of_window(43);
  });
  await batches.restore_last_close();
  assert.equal(browser.closed().length, 0, "every tab of the batch reopened with one u");
});

test("a newer batch that starts in the millisecond the older one ends does not take its closes", async () => {
  const browser = make_browser();
  const batches = make(browser);
  const same = () => "https://a.test/same";
  const older = open_tabs(browser, 10, 2, same);
  await batches.record(older, () => close_in_parallel(browser, older));
  open_tabs(browser, 20, 1, same);
  open_tabs(browser, 21, 1);
  await batches.record([20, 21], () => close_in_parallel(browser, [20, 21]));
  await batches.restore_last_close();
  assert.deepEqual(browser.closed().map((entry) => entry.tab?.url), [same(), same()], "only the newer batch reopened");
});

test("a batch left open by a background restart stops matching after its span", async () => {
  const browser = make_browser();
  const data = new Map<string, unknown>();
  const ids = open_tabs(browser, 10, 2);
  // The background stopped during the close: the batch has no end, and the tabs never closed.
  data.set("desertfox_close_batches", [{ id: "old", started_at: browser.now(), urls: ids.map((id) => browser.tab(id)!.url) }]);
  browser.tick(10 * 60_000);
  await browser.remove(10);
  await browser.remove(11);
  const batches = make(browser, data);
  await batches.restore_last_close();
  assert.equal(browser.restored.length, 1, "two lone closes much later are no batch");
});

test("u right after x waits for the batch, even before its first step ran", async () => {
  const browser = make_browser();
  const batches = make(browser);
  open_tabs(browser, 1, 1);
  await browser.remove(1);
  const ids = open_tabs(browser, 10, 4);
  const closing = batches.record(ids, () => close_in_parallel(browser, ids));
  const undo = batches.restore_last_close();
  await closing;
  await undo;
  assert.deepEqual(browser.closed().map((entry) => entry.tab?.url), ["https://a.test/1"], "the batch reopened and the older close stayed");
});

test("a tab that a count reopened leaves its batch, so its next lone close is no part of it", async () => {
  const browser = make_browser();
  const batches = make(browser);
  const ids = open_tabs(browser, 10, 3);
  await batches.record(ids, () => close_in_parallel(browser, ids));
  assert.equal(await batches.restore_tabs(1), 1);
  const [reopened_url] = [...ids.map((id) => `https://a.test/${id}`)].filter((url) => !browser.closed().some((entry) => entry.tab?.url === url));
  open_tabs(browser, 50, 1, () => reopened_url!);
  await browser.remove(50);
  await batches.restore_last_close();
  assert.equal(browser.closed().length, 2, "u reopened the lone close only");
});

test("a batch of 20 tabs in each of two windows reopens whole, past the 25 entries one read shows", async () => {
  const browser = make_browser();
  const batches = make(browser);
  const first = open_tabs(browser, 100, 20, undefined, false, 1);
  const second = open_tabs(browser, 200, 20, undefined, false, 2);
  await batches.record([...first, ...second], () => close_in_parallel(browser, [...first, ...second]));
  assert.equal(browser.closed().length, 25, "one read shows 25 of the 40");
  await batches.restore_last_close();
  assert.equal(browser.restored.length, 40);
  assert.equal(browser.stored_count(), 0);
});

test("a u whose wait ran out mid-close keeps the batch, so the next u reopens the rest whole", async () => {
  const browser = make_browser();
  const batches = make(browser, new Map(), 20);
  const ids = open_tabs(browser, 10, 5);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const closing = batches.record(ids, async () => {
    await close_in_parallel(browser, ids.slice(0, 2));
    await gate;
    await close_in_parallel(browser, ids.slice(2));
  });
  await new Promise((resolve) => setTimeout(resolve, 5));
  await batches.restore_last_close();
  assert.equal(browser.restored.length, 2);
  release();
  await closing;
  await batches.restore_last_close();
  assert.equal(browser.restored.length, 5, "the three tabs closed after the first u reopened together");
});

test("a u queued behind another u waits for a batch close that started while it queued", async () => {
  const browser = make_browser();
  const batches = make(browser);
  open_tabs(browser, 1, 2);
  await browser.remove(1);
  await browser.remove(2);
  const first_u = batches.restore_last_close();
  const second_u = batches.restore_last_close();
  await yield_now();
  const ids = open_tabs(browser, 10, 4);
  // The batch is still closing when the first u ends.
  const closing = batches.record(ids, () => close_tabs({ remove: ([id]) => browser.remove(id!, 20 * (ids.indexOf(id!) + 1)) }, ids));
  await Promise.all([first_u, second_u, closing]);
  assert.deepEqual(browser.closed().map((entry) => entry.tab?.url), ["https://a.test/1"], "the second u reopened the whole batch");
});

test("a refused close keeps its open tabs out of the batch", async () => {
  const browser = make_browser();
  const batches = make(browser);
  const ids = open_tabs(browser, 10, 3);
  await assert.rejects(batches.record(ids, async () => {
    throw new Error("refused");
  }));
  await browser.remove(10);
  await browser.remove(11);
  await batches.restore_last_close();
  assert.equal(browser.restored.length, 1, "two lone closes after the refusal are no batch");
});

test("a window entry that repeats an address the batch misses once still leaves the batch's other tabs claimed", async () => {
  const browser = make_browser();
  const batches = make(browser);
  const twice = () => "https://a.test/twice";
  // Tab 21 shares the address of tab 20 and closes with its window, but the batch did not list it.
  open_tabs(browser, 20, 2, twice, false, 2);
  open_tabs(browser, 10, 1);
  await batches.record([20, 10], async () => {
    browser.close_window([20, 21]);
    await browser.remove(10);
  });
  await batches.restore_last_close();
  assert.equal(browser.closed().length, 0, "one u reopened the window and tab 10");
});
