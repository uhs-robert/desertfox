import assert from "node:assert/strict";
import { test } from "node:test";
import { create_close_batches } from "../../src/background/close_batches.ts";
import type { CloseBatchDeps, ClosedEntry } from "../../src/background/close_batches.ts";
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
  // Reopened tabs get fresh ids, and a reopened window a fresh id that its filed tabs then come back into.
  let next_tab = 1000;
  let next_window = 100;
  const reopened_window = new Map<number, number>();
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
    ids: () => [...tabs.keys()],
    navigate: (id: number, url: string) => void (tabs.get(id)!.url = url),
    move_to_window: (id: number, window: number) => void (tabs.get(id)!.window = window),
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
      window_of_session.set(session_id, tab.window);
      filed_in_window.set(session_id, filed);
      push({ lastModified: clock, window: { sessionId: session_id, tabs: [{ url: tab.url }] } });
    },
    // Several tabs close their window at once: one window entry holds all of them.
    close_window: (ids: number[]) => {
      const urls = ids.map((id) => tabs.get(id)!.url);
      const session_id = `w${next_session++}`;
      window_of_session.set(session_id, tabs.get(ids[0]!)!.window);
      for (const id of ids) tabs.delete(id);
      clock += 1;
      push({ lastModified: clock, window: { sessionId: session_id, tabs: urls.map((url) => ({ url })) } });
    },
    // Answers the tabs the entry came back as, as `sessions.restore` does.
    restore: async (session_id: string) => {
      await yield_now();
      const index = closed.findIndex((entry) => (entry.tab?.sessionId ?? entry.window?.sessionId) === session_id);
      if (index === -1) throw new Error("no session");
      const [entry] = closed.splice(index, 1);
      closed = [...closed, ...(filed_in_window.get(session_id) ?? [])].sort(by_newest);
      restored.push(session_id);
      const old_window = window_of_session.get(session_id) ?? 1;
      let window = reopened_window.get(old_window) ?? old_window;
      if (entry!.window) reopened_window.set(old_window, (window = next_window++));
      const incognito = !!(entry!.tab?.incognito ?? entry!.window?.incognito);
      return (entry!.tab ? [entry!.tab.url] : entry!.window!.tabs!.map((tab) => tab.url)).map((url) => {
        const id = next_tab++;
        tabs.set(id, { url: url!, incognito, window });
        return { id, window_id: window, incognito, url };
      });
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
  return create_close_batches({ ...deps_of(browser, data), ...(pending_wait_ms !== undefined && { pending_wait_ms }) });
}

function deps_of(browser: ReturnType<typeof make_browser>, data: Map<string, unknown>): CloseBatchDeps {
  let id = 0;
  return {
    storage: {
      get: async (key: string) => (data.has(key) ? { [key]: structuredClone(data.get(key)) } : {}),
      set: async (items: Record<string, unknown>) => void Object.entries(items).forEach(([key, value]) => data.set(key, structuredClone(value))),
    } as never,
    now: browser.now,
    new_id: () => `b${++id}`,
    tabs_of: async (ids) => ids.flatMap((tab_id) => {
      const tab = browser.tab(tab_id);
      return tab ? [{ id: tab_id, window_id: tab.window, url: tab.url, incognito: tab.incognito }] : [];
    }),
    recently_closed: async () => (await yield_now(), browser.closed()),
    restore: browser.restore,
  };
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
  assert.equal(data.has("desertfox_close_batches"), false);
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

test("a batch that closed three whole windows at once reopens all three with one u", async () => {
  const browser = make_browser();
  const batches = make(browser);
  const kept = open_tabs(browser, 1, 2, undefined, false, 1);
  const windows = [open_tabs(browser, 10, 3, undefined, false, 2), open_tabs(browser, 20, 1, undefined, false, 3), open_tabs(browser, 30, 2, undefined, false, 4)];
  await batches.record(windows.flat(), async () => {
    await Promise.all(windows.map(async (ids) => browser.close_window(ids)));
  });
  await browser.remove(kept[1]!);
  await batches.restore_last_close();
  assert.equal(browser.restored.length, 1, "the newer single close first");
  await batches.restore_last_close();
  assert.equal(browser.restored.filter((id) => id.startsWith("w")).length, 3);
  assert.equal(browser.closed().length, 0);
});

test("a whole-window batch of one tab still reopens with u, ahead of an older closed tab", async () => {
  const browser = make_browser();
  const batches = make(browser);
  const older = open_tabs(browser, 1, 2);
  await browser.remove(older[1]!);
  const [lone] = open_tabs(browser, 10, 1, undefined, false, 2);
  await batches.record([lone!], async () => browser.close_window([lone!]), { min_tabs: 1 });
  await batches.restore_last_close();
  assert.deepEqual(browser.restored.map((id) => id[0]), ["w"], "the window, not the older tab");
});

test("closed private windows record no batch, so u does not reopen them", async () => {
  const browser = make_browser();
  const data = new Map<string, unknown>();
  const batches = make(browser, data);
  const windows = [open_tabs(browser, 10, 2, undefined, true, 2), open_tabs(browser, 20, 2, undefined, true, 3)];
  await batches.record(windows.flat(), async () => {
    for (const ids of windows) browser.close_window(ids);
  });
  assert.equal(data.has("desertfox_close_batches"), false);
  assert.equal(await batches.restore_last_close(), false, "a window entry is no single closed tab");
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

// `<C-r>` as `tab.redo_close` runs it, each window's tabs in one close. `windows` logs the window of each close.
function redo(batches: ReturnType<typeof make>, browser: ReturnType<typeof make_browser>, count = 0, windows: number[] = []) {
  return batches.redo_close(count, async (window, ids) => (windows.push(window), close_in_parallel(browser, ids)));
}

const open_urls = (browser: ReturnType<typeof make_browser>) => browser.ids().map((id) => browser.tab(id)!.url).toSorted();

test("redo closes the tabs u reopened by their new ids, as one batch that the next u reopens whole", async () => {
  const browser = make_browser();
  const batches = make(browser);
  const ids = open_tabs(browser, 10, 3);
  await batches.record(ids, () => close_in_parallel(browser, ids));
  await batches.restore_last_close();
  assert.equal(browser.ids().length, 3);
  assert.ok(browser.ids().every((id) => id >= 1000), "the reopened tabs have new ids");
  assert.equal(await redo(batches, browser), 3);
  assert.equal(browser.ids().length, 0);
  await batches.restore_last_close();
  assert.equal(browser.ids().length, 3, "u reopened the redo whole");
  assert.equal(await redo(batches, browser), 3, "and redo closes it again");
  assert.equal(await redo(batches, browser), 0, "the stack is empty");
});

test("each u call makes one record, and redo takes them newest first", async () => {
  const browser = make_browser();
  const batches = make(browser);
  open_tabs(browser, 1, 5);
  for (const id of [1, 2, 3, 4, 5]) await browser.remove(id);
  assert.equal(await batches.restore_tabs(3), 3);
  await batches.restore_last_close();
  assert.equal(await redo(batches, browser), 1, "the newest u reopened one tab");
  assert.deepEqual(open_urls(browser), ["https://a.test/3", "https://a.test/4", "https://a.test/5"]);
  assert.equal(await redo(batches, browser), 3, "3u was one record");
  assert.equal(browser.ids().length, 0);
});

test("a count closes that many of the newest reopened tabs, across records", async () => {
  const browser = make_browser();
  const batches = make(browser);
  open_tabs(browser, 1, 1);
  await browser.remove(1);
  browser.tick(5000);
  const ids = open_tabs(browser, 10, 4);
  await batches.record(ids, () => close_in_parallel(browser, ids));
  await batches.restore_last_close();
  await batches.restore_last_close();
  assert.equal(browser.ids().length, 5);
  assert.equal(await redo(batches, browser, 2), 2);
  assert.deepEqual(open_urls(browser), ["https://a.test/10", "https://a.test/11", "https://a.test/12"], "the single tab, reopened last, and the batch tab reopened last closed");
  assert.equal(await redo(batches, browser, 2), 2);
  assert.equal(await redo(batches, browser), 1, "the rest of the batch's record");
  assert.equal(browser.ids().length, 0);
});

test("the redo stack keeps the 25 newest records", async () => {
  const browser = make_browser();
  const batches = make(browser);
  // Firefox lists 25 closed tabs, so the 30 reopens come in two rounds. The closes in between bypass DesertFox and keep the stack.
  for (const [from, count] of [[1, 20], [21, 10]] as const) {
    open_tabs(browser, from, count);
    for (let id = from; id < from + count; id++) await browser.remove(id);
    for (let press = 0; press < count; press++) await batches.restore_last_close();
  }
  assert.equal(browser.ids().length, 30);
  let redone = 0;
  while ((await redo(batches, browser)) > 0) redone++;
  assert.equal(redone, 25);
  assert.equal(browser.ids().length, 5);
});

test("a DesertFox close clears the redo stack, and a close in Firefox's own tab strip does not", async () => {
  const browser = make_browser();
  const batches = make(browser);
  open_tabs(browser, 1, 3);
  for (const id of [1, 2]) await browser.remove(id);
  await batches.restore_last_close();
  await browser.remove(3);
  assert.equal(await redo(batches, browser), 1, "the close outside DesertFox kept the stack");
  await batches.restore_last_close();
  await batches.restore_last_close();
  open_tabs(browser, 50, 1);
  await batches.record([50], () => browser.remove(50));
  assert.equal(await redo(batches, browser), 0, "the close of tab 50 cleared both records");
});

test("redo's own close keeps the older records", async () => {
  const browser = make_browser();
  const batches = make(browser);
  open_tabs(browser, 1, 4);
  for (const id of [1, 2, 3, 4]) await browser.remove(id);
  await batches.restore_tabs(2);
  await batches.restore_tabs(2);
  assert.equal(await redo(batches, browser), 2);
  assert.equal(await redo(batches, browser), 2, "the older record survived the redo's batch close");
});

test("redo skips a reopened tab that closed, moved to another window or left its address", async () => {
  const browser = make_browser();
  const batches = make(browser);
  const ids = open_tabs(browser, 10, 4);
  await batches.record(ids, () => close_in_parallel(browser, ids));
  await batches.restore_last_close();
  const [closed, moved, navigated, kept] = browser.ids().toSorted((a, b) => browser.tab(a)!.url.localeCompare(browser.tab(b)!.url));
  await browser.remove(closed!);
  browser.move_to_window(moved!, 2);
  browser.navigate(navigated!, "https://b.test/");
  assert.equal(await redo(batches, browser), 1);
  assert.equal(browser.tab(kept!), undefined, "the unchanged tab closed");
  assert.ok(browser.tab(moved!) && browser.tab(navigated!), "the moved and the navigated tab stay");
});

test("a record with no tab left to close reports nothing and drops, so the next redo takes the older one", async () => {
  const browser = make_browser();
  const batches = make(browser);
  open_tabs(browser, 1, 2);
  for (const id of [1, 2]) await browser.remove(id);
  await batches.restore_last_close();
  await batches.restore_last_close();
  const newest = browser.ids().find((id) => browser.tab(id)!.url === "https://a.test/1")!;
  await browser.remove(newest);
  assert.equal(await redo(batches, browser), 0);
  assert.equal(await redo(batches, browser), 1);
  assert.equal(browser.ids().length, 0);
});

test("redo and u pressed at once run one after the other", async () => {
  const browser = make_browser();
  const batches = make(browser);
  const ids = open_tabs(browser, 10, 3);
  await batches.record(ids, () => close_in_parallel(browser, ids));
  await batches.restore_last_close();
  const [redone, restored] = await Promise.all([redo(batches, browser), batches.restore_last_close()]);
  assert.deepEqual([redone, restored], [3, true]);
  assert.equal(browser.ids().length, 3, "u reopened the batch the redo closed");
  const [restored_again, redone_again] = await Promise.all([batches.restore_last_close(), redo(batches, browser)]);
  assert.deepEqual([restored_again, redone_again], [false, 3], "the queued redo closed what the u before it reopened");
});

test("a close queued before redo empties the stack first", async () => {
  const browser = make_browser();
  const batches = make(browser);
  open_tabs(browser, 1, 2);
  await browser.remove(1);
  await batches.restore_last_close();
  const closing = batches.record([2], () => browser.remove(2));
  assert.equal(await redo(batches, browser), 0);
  await closing;
});

test("a u that a close overtakes keeps no record", async () => {
  const browser = make_browser();
  const batches = make(browser, new Map(), 1000);
  open_tabs(browser, 1, 1);
  await browser.remove(1);
  const ids = open_tabs(browser, 10, 2);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const held = batches.record(ids, async () => {
    await gate;
    await close_in_parallel(browser, ids);
  });
  await yield_now();
  const undo = batches.restore_last_close();
  await new Promise((resolve) => setTimeout(resolve, 5));
  open_tabs(browser, 50, 1);
  await batches.record([50], () => browser.remove(50));
  release();
  await Promise.all([held, undo]);
  assert.equal(await redo(batches, browser), 0, "the close of tab 50 came after u began, so u's record went with the clear");
});

test("a window whose tabs come back in rounds is one record, closed in the reopened window", async () => {
  const browser = make_browser();
  const batches = make(browser);
  const ids = open_tabs(browser, 10, 3, undefined, false, 2);
  await batches.record(ids, async () => {
    await browser.remove(10);
    await browser.remove(11);
    browser.remove_last_of_window(12);
  });
  await batches.restore_last_close();
  assert.equal(browser.ids().length, 3);
  const windows: number[] = [];
  assert.equal(await redo(batches, browser, 0, windows), 3);
  assert.deepEqual(windows, [100], "one close in the reopened window");
  assert.equal(browser.ids().length, 0);
});

test("redo reaches tabs in two windows, one close per window", async () => {
  const browser = make_browser();
  const batches = make(browser);
  const first = open_tabs(browser, 10, 2, undefined, false, 1);
  const second = open_tabs(browser, 20, 2, undefined, false, 2);
  await batches.record([...first, ...second], () => close_in_parallel(browser, [...first, ...second]));
  await batches.restore_last_close();
  const windows: number[] = [];
  assert.equal(await redo(batches, browser, 0, windows), 4);
  assert.deepEqual(windows.toSorted(), [1, 2]);
});

test("the redo stack survives a background restart and not a browser restart", async () => {
  const browser = make_browser();
  const data = new Map<string, unknown>();
  open_tabs(browser, 1, 2);
  for (const id of [1, 2]) await browser.remove(id);
  await make(browser, data).restore_last_close();
  await make(browser, data).restore_last_close();
  assert.equal(await redo(make(browser, data), browser), 1);
  assert.equal(await redo(make(browser, new Map()), browser), 0);
});

test("a reopened private tab stays out of the redo stack", async () => {
  const browser = make_browser();
  const data = new Map<string, unknown>();
  const batches = make(browser, data);
  open_tabs(browser, 1, 1, undefined, true);
  await browser.remove(1);
  await batches.restore_last_close();
  assert.equal(browser.ids().length, 1);
  assert.equal(data.has("desertfox_close_redo"), false);
  assert.equal(await redo(batches, browser), 0);
});

test("a redo held by a page that asks whether to leave does not hold the next u", async () => {
  const browser = make_browser();
  const batches = make(browser, new Map(), 20);
  open_tabs(browser, 1, 2);
  for (const id of [1, 2]) await browser.remove(id);
  await batches.restore_tabs(2);
  void batches.redo_close(0, () => new Promise(() => undefined));
  await yield_now();
  assert.equal(await batches.restore_tabs(1), 0, "u ran, with nothing left to reopen");
});

test("a counted u that fails partway still records the tabs it reopened", async () => {
  const browser = make_browser();
  const data = new Map<string, unknown>();
  open_tabs(browser, 1, 2);
  for (const id of [1, 2]) await browser.remove(id);
  let restores = 0;
  const batches = create_close_batches({
    ...deps_of(browser, data),
    restore: async (session_id) => {
      if (++restores === 2) throw new Error("no session");
      return browser.restore(session_id);
    },
  });
  await assert.rejects(batches.restore_tabs(2));
  assert.equal(browser.ids().length, 1);
  assert.equal(await redo(make(browser, data), browser), 1, "the tab that came back is on the stack");
});

test("a redo whose close is refused keeps the tabs still open, so the next redo tries again", async () => {
  const browser = make_browser();
  const batches = make(browser);
  const ids = open_tabs(browser, 10, 2);
  await batches.record(ids, () => close_in_parallel(browser, ids));
  await batches.restore_last_close();
  await assert.rejects(batches.redo_close(0, async () => {
    throw new Error("refused");
  }));
  assert.equal(browser.ids().length, 2);
  assert.equal(await redo(batches, browser), 2);
});
