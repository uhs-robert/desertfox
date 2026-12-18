import assert from "node:assert/strict";
import { test } from "node:test";
import { BROWSER_MODULE_PROTOCOL_VERSION, MAX_HISTORY_STEPS } from "../../src/shared/browser_module_protocol.ts";
import { BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY, BROWSER_MODULE_FROM_MODULE_STORAGE_KEY } from "../../src/shared/config/storage_keys.ts";
import { create_firefox, source_of } from "./fake_firefox.ts";

const FILE = "desertfox-history.js";
type Reply = { ok: boolean; error?: string };

// Tab a is a loaded tab at entry 3 of 6 (index 0 to 5), and tab b is a discarded tab with no browsing context. `jumps` lists every `gotoIndex` as `name:index`.
function world({ private_window = false } = {}) {
  const firefox = create_firefox({ extra_files: { [FILE]: source_of(FILE) } });
  firefox.start_extension({ private_access: false });
  firefox.write_state({ v: BROWSER_MODULE_PROTOCOL_VERSION, enabled: true, keys: [], tabs: {} });
  const window = firefox.make_window({ private_window });
  const a = window.add_tab();
  const b = window.add_tab();
  const jumps: string[] = [];
  const history: { index: number; count: number; requestedIndex?: number } = { index: 3, count: 6 };
  for (const [name, tab] of [["a", a], ["b", b]] as const) {
    Object.assign(tab.browser as object, { gotoIndex: (index: number) => jumps.push(`${name}:${index}`) });
  }
  Object.assign(a.browser as object, { browsingContext: { sessionHistory: history } });
  window.load();
  for (const tab of [a.tab, b.tab]) Object.assign(tab, { closing: false, ownerGlobal: { closed: false } });
  const services = firefox.Services as Record<string, unknown>;
  const wm = services.wm as { getEnumerator(type: string | null): unknown[] };
  services.wm = { getEnumerator: (type: string | null) => (type === "navigator:browser" ? [window.win] : wm.getEnumerator(type)) };
  window.select(a.tab);
  const tracker = (window.win as unknown as { ChromeUtils: { importESModule(url: string): { ExtensionParent: { apiManager: { global: { tabTracker: { getId(tab: unknown): number } } } } } } }).ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs").ExtensionParent.apiManager.global.tabTracker;
  const ids = { a: tracker.getId(a.tab), b: tracker.getId(b.tab) };
  let next_id = 0;
  async function ask(args: Record<string, unknown>, between?: () => void): Promise<Reply> {
    const id = `r${next_id++}`;
    firefox.extension_writes(BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY, [{ v: 1, id, kind: "page_history.go", args, sent_at: Date.now() }]);
    between?.();
    for (let turn = 0; turn < 8; turn++) await new Promise((resolve) => setImmediate(resolve));
    const reply = ((firefox.read_holder(BROWSER_MODULE_FROM_MODULE_STORAGE_KEY) ?? []) as (Reply & { reply_to: string })[]).find((each) => each.reply_to === id);
    assert.ok(reply, "no reply");
    return { ok: reply.ok, ...(reply.error === undefined ? {} : { error: reply.error }) };
  }
  return { firefox, a, b, ids, ask, jumps, history };
}

test("a jump goes exactly that many entries from the current one, back or forward", async () => {
  const { ids, ask, jumps } = world();
  assert.deepEqual(await ask({ tab_id: ids.a, steps: -2 }), { ok: true });
  assert.deepEqual(await ask({ tab_id: ids.a, steps: 2 }), { ok: true });
  assert.deepEqual(jumps, ["a:1", "a:5"]);
});

test("a jump past either end stops at the first or last entry, however large", async () => {
  const { ids, ask, jumps } = world();
  assert.deepEqual(await ask({ tab_id: ids.a, steps: -4 }), { ok: true });
  assert.deepEqual(await ask({ tab_id: ids.a, steps: 3 }), { ok: true });
  assert.deepEqual(await ask({ tab_id: ids.a, steps: -MAX_HISTORY_STEPS }), { ok: true });
  assert.deepEqual(await ask({ tab_id: ids.a, steps: MAX_HISTORY_STEPS }), { ok: true });
  assert.deepEqual(jumps, ["a:0", "a:5", "a:0", "a:5"]);
});

test("a jump that would land on the current entry moves nothing and still answers ok", async () => {
  const { ids, ask, jumps, history } = world();
  history.index = 0;
  assert.deepEqual(await ask({ tab_id: ids.a, steps: -3 }), { ok: true });
  history.index = 5;
  assert.deepEqual(await ask({ tab_id: ids.a, steps: 3 }), { ok: true });
  assert.deepEqual(jumps, []);
});

test("a step count of 0 or past MAX_HISTORY_STEPS is refused by the core and reaches no handler", async () => {
  const { ids, ask, jumps } = world();
  for (const steps of [0, 1.5, MAX_HISTORY_STEPS + 1, -MAX_HISTORY_STEPS - 1, "3", null, undefined]) {
    assert.equal((await ask({ tab_id: ids.a, steps })).ok, false, String(steps));
  }
  assert.deepEqual(jumps, []);
});

test("a tab with no browsing context, as a discarded or lazy tab has, is refused and nothing moves", async () => {
  const { ids, ask, jumps } = world();
  assert.deepEqual(await ask({ tab_id: ids.b, steps: -2 }), { ok: false, error: "The tab has no session history to read" });
  assert.deepEqual(jumps, []);
});

test("a history that reads no usable index or count is refused", async () => {
  const { a, ids, ask, jumps } = world();
  for (const history of [{ index: undefined, count: 6 }, { index: 2, count: 0 }, { index: 2.5, count: 6 }, null]) {
    Object.assign(a.browser as object, { browsingContext: { sessionHistory: history } });
    assert.equal((await ask({ tab_id: ids.a, steps: -1 })).ok, false, JSON.stringify(history));
  }
  assert.deepEqual(jumps, []);
});

test("a tab that is gone, or closes between the request and the answer, is refused", async () => {
  const { a, ids, ask, jumps } = world();
  assert.deepEqual(await ask({ tab_id: 9999, steps: -2 }), { ok: false, error: "The tab that asked is gone" });
  assert.deepEqual(await ask({ tab_id: ids.a, steps: -2 }, () => void Object.assign(a.tab, { closing: true })), { ok: false, error: "The tab that asked is gone" });
  assert.deepEqual(jumps, []);
});

test("a tab that navigates between the request and the answer is jumped from the entry that holds when the module reads it", async () => {
  const { ids, ask, jumps, history } = world();
  assert.deepEqual(await ask({ tab_id: ids.a, steps: -2 }, () => void Object.assign(history, { index: 5 })), { ok: true });
  assert.deepEqual(jumps, ["a:3"]);
});

test("a window the module may not act in is refused", async () => {
  const hidden = world({ private_window: true });
  assert.deepEqual(await hidden.ask({ tab_id: hidden.ids.a, steps: -2 }), { ok: false, error: "The browser module may not act in this window" });
  assert.deepEqual(hidden.jumps, []);
});

test("a tab that is not selected is jumped all the same", async () => {
  const { b, ids, ask, jumps } = world();
  Object.assign(b.browser as object, { browsingContext: { sessionHistory: { index: 1, count: 4 } } });
  assert.deepEqual(await ask({ tab_id: ids.b, steps: 5 }), { ok: true });
  assert.deepEqual(jumps, ["b:3"]);
});

test("a Firefox that throws in gotoIndex gives a failed reply and leaves the module on", async () => {
  const { firefox, a, ids, ask } = world();
  Object.assign(a.browser as object, { gotoIndex: () => { throw new Error("gone"); } });
  assert.equal((await ask({ tab_id: ids.a, steps: -1 })).ok, false);
  assert.equal((firefox.hello() as { v?: number }).v, BROWSER_MODULE_PROTOCOL_VERSION);
});

// While a jump is pending, Firefox keeps `index` at the committed entry and names the pending one in `requestedIndex`. A distance given to `gotoIndex` is applied to the pending entry, so the clamp has to start there too.
test("a count asked while a jump is pending is clamped from the pending entry, and sent as a distance from the committed one", async () => {
  const { ids, ask, jumps, history } = world();
  Object.assign(history, { index: 4, count: 6, requestedIndex: 1 });
  assert.deepEqual(await ask({ tab_id: ids.a, steps: -3 }), { ok: true });
  assert.deepEqual(jumps, ["a:3"], "a distance of -1 from the pending entry 1 reaches 0");
});

test("a count that would pass the end from the pending entry, and one that lands on it, move nothing", async () => {
  const { ids, ask, jumps, history } = world();
  Object.assign(history, { index: 4, count: 6, requestedIndex: 0 });
  assert.deepEqual(await ask({ tab_id: ids.a, steps: -9 }), { ok: true });
  Object.assign(history, { requestedIndex: 5 });
  assert.deepEqual(await ask({ tab_id: ids.a, steps: 9 }), { ok: true });
  assert.deepEqual(jumps, []);
});

test("a forward count against a pending back jump goes from the pending entry", async () => {
  const { ids, ask, jumps, history } = world();
  Object.assign(history, { index: 4, count: 6, requestedIndex: 0 });
  assert.deepEqual(await ask({ tab_id: ids.a, steps: 2 }), { ok: true });
  assert.deepEqual(jumps, ["a:6"], "2 from the pending entry 0 is a distance of 2 from the committed 4");
});

test("with nothing pending, requestedIndex is -1 and the committed entry starts the count", async () => {
  const { ids, ask, jumps, history } = world();
  Object.assign(history, { requestedIndex: -1 });
  assert.deepEqual(await ask({ tab_id: ids.a, steps: -9 }), { ok: true });
  assert.deepEqual(jumps, ["a:0"]);
});
