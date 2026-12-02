import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { BROWSER_MODULE_PROTOCOL_VERSION } from "../../src/shared/browser_module_protocol.ts";
import { create_firefox, key_event, source_of } from "./fake_firefox.ts";

// Two features that each run a mode through the core's claim list and hand-over. A test sets what each claim answers, and each records the keys it was offered and its leaves.
const feature = (name: string, remote: boolean) => `(function (scope) {
  const core = Services.desertfox_browser_module;
  if (typeof scope.gBrowser === "object" && scope.gBrowser !== null) return void core.adopt(Components.stack.filename.split(" -> ").pop());
  const own = (Services.desertfox_test_${name} = { answer: false, offered: [], leaves: 0, pending: undefined });
  core.claim_mode_keys(({ token, document, window }) => (own.offered.push([token, document === null ? "remote" : "local"]), own.pending && core.set_pending_keys(window, "keymap:media", own.pending), own.answer), { remote: ${remote} });
  own.enter = (win) => core.enter_mode(win, "${name}", () => (own.leaves++, core.leave_mode(win, "${name}")));
})(this);`;

const TAKER = `(function (scope) {
  const core = Services.desertfox_browser_module;
  if (typeof scope.gBrowser === "object" && scope.gBrowser !== null) return void core.adopt(Components.stack.filename.split(" -> ").pop());
  Services.desertfox_test_taker = { walked: [], resets: 0 };
  core.take_keys({ key: ({ event }) => (Services.desertfox_test_taker.walked.push(event.key), true), reset() { Services.desertfox_test_taker.resets++; }, pending: () => undefined });
})(this);`;

type Own = { pending?: string[] | undefined; answer: unknown; offered: [string, string][]; leaves: number; enter(win: unknown): boolean };

function world() {
  // Name order is load order, so `first` claims before `second`.
  const firefox = create_firefox({ extra_files: { "desertfox-mode-a-first.js": feature("first", false), "desertfox-mode-b-second.js": feature("second", true), "desertfox-mode-c-taker.js": TAKER } });
  firefox.start_extension();
  firefox.write_state({ v: BROWSER_MODULE_PROTOCOL_VERSION, enabled: true, keys: [], tabs: {} });
  const window = firefox.make_window();
  const a = window.add_tab();
  window.load();
  window.select(a.tab);
  const services = firefox.Services as unknown as { desertfox_test_first: Own; desertfox_test_second: Own; desertfox_test_taker: { walked: string[]; resets: number }; desertfox_browser_module: { mode_owner(win: unknown): string | undefined; module_pending(win: unknown): unknown; enter_mode(win: unknown, owner: unknown, leave: unknown): boolean } };
  const win = vm.runInContext("this", window.win.context!);
  // A page of this process: its element sits in a content document of the tab.
  const doc: Record<string, unknown> = { activeElement: null, designMode: "off" };
  doc.defaultView = { browsingContext: { isContent: true, top: { embedderElement: a.browser } } };
  const local = { localName: "div", ownerDocument: doc };
  const press = (key: string, target: unknown) => window.press(key_event(key, { target, originalTarget: target } as never));
  return { firefox, window, win, a, services, first: services.desertfox_test_first, second: services.desertfox_test_second, core: services.desertfox_browser_module, local_key: (key: string) => press(key, local), remote_key: (key: string) => press(key, a.browser), walked: () => JSON.parse(JSON.stringify(services.desertfox_test_taker.walked)) as string[] };
}

const plain = (value: unknown) => JSON.parse(JSON.stringify(value));

test("the claims are asked in the order they were made, and the first that takes the key wins", () => {
  const w = world();
  w.first.answer = true;
  w.second.answer = true;
  assert.ok(w.local_key("l").prevented);
  assert.deepEqual(plain(w.first.offered), [["l", "local"]]);
  assert.deepEqual(plain(w.second.offered), [], "the second claim was not asked");
  w.first.answer = false;
  assert.ok(w.local_key("j").prevented);
  assert.deepEqual(plain(w.second.offered), [["j", "local"]]);
  assert.deepEqual(w.walked(), [], "a taken key reaches no walk");
});

test("only a claim made with remote sees a key of a page in another process", () => {
  const w = world();
  w.second.answer = true;
  assert.ok(w.remote_key("l").prevented);
  assert.deepEqual(plain(w.first.offered), []);
  assert.deepEqual(plain(w.second.offered), [["l", "remote"]]);
});

test("a claim that answers page leaves the key to the page, with no walk and no later claim", () => {
  const w = world();
  w.first.answer = "page";
  w.second.answer = true;
  const event = w.local_key("d");
  assert.equal(event.prevented, false);
  assert.deepEqual(plain(w.second.offered), []);
  assert.deepEqual(w.walked(), []);
});

test("a key no claim takes goes on to the walk", () => {
  const w = world();
  assert.ok(w.local_key(";").prevented);
  assert.deepEqual(w.walked(), [";"]);
});

test("enter_mode hands the window over: the old owner's leave runs once, and its own leave_mode after the hand-over keeps the new owner", () => {
  const w = world();
  assert.equal(w.core.mode_owner(w.win), undefined);
  assert.ok(w.first.enter(w.win));
  assert.equal(w.core.mode_owner(w.win), "first");
  assert.ok(w.second.enter(w.win));
  assert.equal(w.first.leaves, 1);
  assert.equal(w.core.mode_owner(w.win), "second");
  // A new start of the same owner is no hand-over.
  assert.ok(w.second.enter(w.win));
  assert.equal(w.second.leaves, 0);
  assert.ok(w.first.enter(w.win));
  assert.deepEqual([w.first.leaves, w.second.leaves], [1, 1]);
  assert.equal(w.core.mode_owner(w.win), "first");
});

test("enter_mode refuses a bad owner or leave, and a leave that throws still hands the window over", () => {
  const w = world();
  assert.equal(w.core.enter_mode(w.win, 3, () => {}), false);
  assert.equal(w.core.enter_mode(w.win, "first", "leave"), false);
  assert.equal(w.core.mode_owner(w.win), undefined);
  w.core.enter_mode(w.win, "broken", () => {
    throw new Error("leave failed");
  });
  assert.ok(w.second.enter(w.win));
  assert.equal(w.core.mode_owner(w.win), "second");
  assert.ok(w.firefox.errors.some((error) => error.includes("the broken mode did not leave cleanly")));
});

test("the visual feature hands its mode over too: caret mode ends when another mode takes the window", () => {
  const firefox = create_firefox({ extra_files: { "desertfox-visual.js": source_of("desertfox-visual.js") } });
  firefox.start_extension();
  firefox.write_state({ v: BROWSER_MODULE_PROTOCOL_VERSION, enabled: true, keys: [], tabs: {} });
  const window = firefox.make_window();
  const a = window.add_tab();
  window.load();
  window.select(a.tab);
  const doc = { activeElement: null, designMode: "off", defaultView: { getSelection: () => ({ rangeCount: 1, focusNode: { nodeType: 3 }, removeAllRanges() {}, modify() {} }), addEventListener() {}, removeEventListener() {} } };
  Object.assign(a.browser, { currentURI: { scheme: "about" }, contentWindow: { document: doc } });
  const win = vm.runInContext("this", window.win.context!);
  const core = firefox.Services.desertfox_browser_module as unknown as { run_command(id: string, args: unknown, context: unknown): boolean; mode_owner(win: unknown): string | undefined; enter_mode(win: unknown, owner: string, leave: () => void): boolean };
  core.run_command("mode.caret", {}, { window: win, browser: a.browser, tab: a.tab });
  assert.equal(core.mode_owner(win), "visual");
  assert.equal(firefox.read_pref("accessibility.browsewithcaret"), true);
  core.enter_mode(win, "media", () => {});
  assert.equal(firefox.read_pref("accessibility.browsewithcaret"), undefined, "caret mode gave the pref back");
  assert.equal(core.mode_owner(win), "media");
});

test("keys a claim reports while it takes a key stay, and the next key's claim finds the old ones ended", () => {
  const w = world();
  w.first.answer = true;
  w.first.pending = ["x"];
  assert.ok(w.local_key("l").prevented);
  assert.deepEqual(plain(w.core.module_pending(w.win)), { keys: ["x"], source: "keymap:media" });
  // The core ends the old keys before the claim runs, so a claim that reports nothing leaves none, and a key no claim takes ends them too.
  w.first.pending = undefined;
  assert.ok(w.local_key("l").prevented);
  assert.equal(w.core.module_pending(w.win), undefined);
  w.first.pending = ["x"];
  w.first.answer = false;
  w.local_key("j");
  w.first.pending = undefined;
  w.local_key("j");
  assert.equal(w.core.module_pending(w.win), undefined, "a key no claim took ended the keys of the claim before it");
});

test("the taker is reset only for a key a claim took, so its own state survives the keys no mode takes", () => {
  const w = world();
  const resets = () => w.services.desertfox_test_taker.resets;
  w.local_key("j");
  assert.equal(resets(), 0, "a key no claim took");
  w.first.answer = "page";
  w.local_key("j");
  assert.equal(resets(), 1, "a key a claim took");
  w.first.answer = true;
  w.first.pending = ["x"];
  w.local_key("j");
  assert.equal(resets(), 3, "one reset of set_pending_keys and one after the take");
  assert.deepEqual(plain(w.core.module_pending(w.win)), { keys: ["x"], source: "keymap:media" }, "the keys set while taking it stay");
  // The same keys set again by the next key, as the spent repeat of a Space does, stay too.
  w.local_key("j");
  assert.deepEqual(plain(w.core.module_pending(w.win)), { keys: ["x"], source: "keymap:media" });
});
