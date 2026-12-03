// The window keys: the core's listener on the window root, which takes the chords of the state's `window_keys` from every surface of a browser window. A fake op stands for the pane move, which pane_graph.test.ts drives for real.
import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import * as protocol from "../../src/shared/browser_module_protocol.ts";
import { BROWSER_MODULE_PROTOCOL_VERSION } from "../../src/shared/browser_module_protocol.ts";
import { BROWSER_MODULE_FROM_MODULE_STORAGE_KEY } from "../../src/shared/config/storage_keys.ts";
import { is_window_chord } from "../../src/shared/keys/window_chord.ts";
import { COMMANDS_FILE, CORE_FILE, create_firefox, IME_ENABLED, key_event, source_of } from "./fake_firefox.ts";
import type { FakeEvent } from "./fake_firefox.ts";
import { hello_with } from "../support/module_hello.ts";

const ROWS = [
  { key: "<A-h>", op: "pane.focus_toward", direction: "left" },
  { key: "<A-l>", op: "pane.focus_toward", direction: "right" },
];
const TREE = { children: { g: { children: { g: { native: "scroll.to", args: { percent: 0, axis: "y" } } } }, "<C-v>": { native: "mode.pass_next", args: {} }, "<S-Escape>": { native: "mode.set", args: { mode: "ignore" } }, ":": "forward" }, line_keys: [":"] };
const state = (patch: Record<string, unknown> = {}) => ({ v: BROWSER_MODULE_PROTOCOL_VERSION, enabled: true, keys: [], tabs: {}, tree: TREE, window_keys: ROWS, ...patch });

type Result = { ok: boolean; notice?: string };
type Core = {
  set_hello_flag(name: string, on: boolean): boolean;
  define_window_op(op: string, run: (win: unknown, direction: string) => Result): void;
  on_window_key(fn: (win: unknown) => boolean): void;
  hold_keys(win: unknown, owner: string): boolean;
  keys_held_by?(win: unknown): string | undefined;
  module_pending(win: unknown): { keys: string[] } | undefined;
  shut_down(): void;
};

function started({ written = state() as unknown, with_op = true, private_window = false, private_access = false, pref = true, os = "Linux" } = {}) {
  const firefox = create_firefox({ pref, extra_files: { [COMMANDS_FILE]: source_of(COMMANDS_FILE) } });
  firefox.start_extension({ private_access });
  firefox.Services.appinfo = { OS: os };
  const window = firefox.make_window({ private_window });
  window.load();
  const { tab, browser } = window.add_tab();
  if (written !== null) firefox.write_state(written);
  const core = firefox.Services.desertfox_browser_module as unknown as Core;
  // The window as its own files see it, which is the one the core knows.
  const own_win = vm.runInContext("globalThis", window.win.context!) as unknown;
  const moves: string[] = [];
  const op = { result: { ok: true } as Result, run: (direction: string) => void moves.push(direction) };
  if (with_op)
    core.define_window_op("pane.focus_toward", (_win, direction) => {
      op.run(direction);
      return op.result;
    });
  const press = (key: string, patch: Partial<FakeEvent> = {}) => window.press(key_event(key, { altKey: true, target: browser, originalTarget: browser, ...patch }));
  const plain_key = (key: string) => press(key, { altKey: false });
  const sent = (kind: string) => ((firefox.read_holder(BROWSER_MODULE_FROM_MODULE_STORAGE_KEY) ?? []) as { kind?: string; args: Record<string, unknown> }[]).filter((message) => message.kind === kind).map(({ args }) => JSON.parse(JSON.stringify(args)) as Record<string, unknown>);
  return { firefox, window, own_win, core, tab, browser, moves, op, press, plain_key, sent };
}

// Spent, and gone on to Firefox's menu bar.
const is_spent = (event: FakeEvent) => event.prevented && !event.stopped;
const is_untouched = (event: FakeEvent) => !event.prevented && !event.stopped;

test("the core's copy of the op list, the row limit and the chord rule equals src/shared", () => {
  const source = source_of(CORE_FILE);
  assert.deepEqual(JSON.parse(JSON.stringify(vm.runInNewContext(/const WINDOW_KEY_OPS = (\[[^\]]*\]);/.exec(source)![1]!))), protocol.WINDOW_KEY_OPS);
  assert.equal(Number(/const MAX_WINDOW_KEYS = (\d+);/.exec(source)![1]), protocol.MAX_WINDOW_KEYS);
  const chord = vm.runInNewContext(/const WINDOW_CHORD = (\/.*\/u);/.exec(source)![1]!) as RegExp;
  const tokens = ["<A-h>", "<C-h>", "<AC-h>", "<AS-h>", "<CS-Tab>", "<ACS-F5>", "<A-,>", "h", "H", "<S-h>", "<M-h>", "<AM-h>", "<CM-h>", "<ACMS-h>", "<CA-h>", "<Escape>", "<A->", "<A-h>x", " <A-h>", "<A-a b>", `<A-${"x".repeat(21)}>`];
  for (const token of tokens) assert.equal(chord.test(token), is_window_chord(token), token);
  assert.deepEqual(tokens.filter(is_window_chord), ["<A-h>", "<C-h>", "<AC-h>", "<AS-h>", "<CS-Tab>", "<ACS-F5>", "<A-,>"]);
});

test("both sides read a window_keys table the same way: a bad table takes nothing, an unknown op or direction drops its row", () => {
  const row = (key: string, patch = {}) => ({ key, op: "pane.focus_toward", direction: "left", ...patch });
  const many = (count: number) => Array.from({ length: count }, (_, index) => row(`<A-${String.fromCharCode(97 + index)}>`));
  const cases: [unknown, string[] | undefined][] = [
    [undefined, undefined],
    ["<A-h>", undefined],
    [{ 0: row("<A-h>") }, undefined],
    [[row("<A-h>"), null], undefined],
    [[row("<A-h>"), row("h")], undefined],
    [[row("<A-h>"), row("<M-h>")], undefined],
    [[row("<A-h>"), row("<A-h>")], undefined],
    [[row("<A-h>"), { ...row("<A-l>"), key: 7 }], undefined],
    [many(17), undefined],
    [many(16), many(16).map(({ key }) => key)],
    [[row("<A-h>"), row("<A-l>", { op: "tab.close" })], ["<A-h>"]],
    [[row("<A-h>"), row("<A-l>", { op: "constructor" })], ["<A-h>"]],
    [[row("<A-h>"), row("<A-l>", { direction: "toString" })], ["<A-h>"]],
    [[row("<A-h>", { code: "anything", newer: true })], ["<A-h>"]],
    [[], []],
  ];
  for (const [value, keys] of cases) {
    const said = JSON.stringify(value);
    assert.deepEqual(protocol.window_keys_of(value)?.map(({ key }) => key), keys, said);
    const checked = protocol.validate_module_state(state({ window_keys: value }));
    assert.ok(checked.ok, said);
    const { press, moves } = started({ written: state({ window_keys: value }) });
    for (const letter of "hl") press(letter);
    assert.deepEqual(moves.length, (keys ?? []).filter((key) => key === "<A-h>" || key === "<A-l>").length, said);
  }
});

test("a window key is spent and moves the focus from a page, a text field, the address bar, the sidebar, docked DevTools and an about: page, and goes on to the menu bar", () => {
  const { window, press, moves, browser } = started();
  const main = window.win.document;
  const about = { designMode: "off", activeElement: { localName: "input" }, defaultView: { browsingContext: { isContent: true, top: { embedderElement: browser } } } };
  const targets: [string, unknown][] = [
    ["a page", browser],
    ["the address bar", { localName: "input", ownerDocument: main }],
    ["the sidebar", { localName: "browser", ownerDocument: main }],
    ["docked DevTools", window.devtools_document().element("div")],
    ["a field of an about: page", { localName: "input", ownerDocument: about }],
    ["no target", undefined],
  ];
  for (const [name, target] of targets) {
    moves.length = 0;
    const event = press("h", { target, originalTarget: target });
    assert.ok(is_spent(event), name);
    assert.deepEqual(moves, ["left"], name);
  }
  moves.length = 0;
  window.win.windowUtils.IMEStatus = IME_ENABLED;
  press("l");
  assert.deepEqual(moves, ["right"], "a text field of a web page");
});

test("from docked DevTools the move runs after the tool's own keydown listener, in the same dispatch, and a refusal and an error stay spent", () => {
  const { window, press, moves, op, sent, firefox } = started();
  const target = window.devtools_document().element("textarea");
  const seen_by_tool: { moves: number; prevented: boolean }[] = [];
  (window.win.windowRoot as { addEventListener(type: string, listener: (event: FakeEvent) => void): void }).addEventListener("keydown", (event) => void seen_by_tool.push({ moves: moves.length, prevented: event.prevented }));
  assert.ok(is_spent(press("h", { target, originalTarget: target })));
  assert.deepEqual(seen_by_tool, [{ moves: 0, prevented: true }]);
  assert.deepEqual(moves, ["left"]);
  op.result = { ok: false, notice: "pane_none_right" };
  press("l", { target, originalTarget: target });
  assert.deepEqual(sent("notice.show").map(({ notice }) => notice), ["pane_none_right"]);
  op.run = () => {
    throw new Error("Firefox changed");
  };
  assert.ok(is_spent(press("h", { target, originalTarget: target })));
  assert.equal(firefox.errors.filter((line) => line.includes("Firefox changed")).length, 1);
  assert.deepEqual(moves, ["left", "right"], "each chord moved once");
});

test("the extension's live page and the insert, hint and visual modes of a tab keep no window key, and the module changes no mode", () => {
  for (const mode of ["normal", "insert", "hint", "cmdline", "caret", "visual", "visual_line", "media", "grab", "item", "item_visual", "tab_visual"]) {
    const { press, moves } = started({ written: state({ tabs: { "1": { mode, live: true } } }) });
    assert.ok(is_spent(press("h")), mode);
    assert.deepEqual(moves, ["left"], mode);
  }
});

test("ignore mode keeps the chord for its page, and from the address bar of the same tab it acts", () => {
  const { window, press, moves } = started({ written: state({ tabs: { "1": { mode: "ignore", live: true } } }) });
  assert.ok(is_untouched(press("h")));
  assert.deepEqual(moves, []);
  const address_bar = { localName: "input", ownerDocument: window.win.document };
  assert.ok(is_spent(press("h", { target: address_bar, originalTarget: address_bar })));
  assert.deepEqual(moves, ["left"]);
});

test("on a page the module handles, its own ignore mode and pass-next keep the chord too", () => {
  const ignored = started();
  ignored.press("Escape", { altKey: false, shiftKey: true });
  assert.equal(ignored.press("h").prevented, false);
  assert.deepEqual(ignored.moves, []);

  const passing = started();
  passing.press("v", { altKey: false, ctrlKey: true });
  assert.equal(passing.press("h").prevented, false, "the key after pass-next is the page's");
  assert.deepEqual(passing.moves, []);
  assert.ok(is_spent(passing.press("h")), "the next one is the window's again");
});

test("an about: page whose site rules turn DesertFox off keeps the chord", () => {
  const { press, moves, browser } = started({ written: state({ address_trees: [{ sites: ["about:config"], tree: { children: {} }, off: true }] }) });
  Object.assign(browser, { currentURI: { spec: "about:config" } });
  assert.ok(is_untouched(press("h")));
  assert.deepEqual(moves, []);
});

test("with the pref off, DesertFox gone, the switch off, no state, or a private window DesertFox may not enter, the chord keeps what it ran before", () => {
  const gone = started();
  gone.firefox.extension = undefined;
  const setups = [gone, started({ pref: false }), started({ written: state({ enabled: false }) }), started({ written: null }), started({ private_window: true })];
  for (const [index, { press, moves }] of setups.entries()) {
    assert.ok(is_untouched(press("h")), String(index));
    assert.deepEqual(moves, [], String(index));
  }
  const allowed = started({ private_window: true, private_access: true });
  assert.ok(is_spent(allowed.press("h")));
});

test("an older extension sends no table and an older module has no op, and then nothing is taken", () => {
  const { window_keys: _, ...older } = state();
  assert.ok(is_untouched(started({ written: older }).press("h")));
  assert.ok(is_untouched(started({ with_op: false }).press("h")));
});

test("an untrusted key, one an input method composes, one another listener took, a plain key and a key with no row are left alone", () => {
  const { press, plain_key, moves } = started();
  for (const patch of [{ isTrusted: false }, { isComposing: true }, { keyCode: 229 }, { shiftKey: true }, { ctrlKey: true }, { metaKey: true }]) assert.equal(press("h", patch).prevented, false, JSON.stringify(patch));
  press("h", { defaultPrevented: true });
  assert.equal(press("j").prevented, false);
  assert.equal(plain_key("h").prevented, false);
  assert.equal(press("Alt").prevented, false);
  assert.deepEqual(moves, []);
});

test("a held chord moves once and its repeats are spent", () => {
  const { press, moves, sent, op } = started();
  press("h");
  op.result = { ok: false, notice: "pane_none_left" };
  for (let repeat = 0; repeat < 3; repeat++) assert.ok(is_spent(press("h", { repeat: true })));
  assert.deepEqual(moves, ["left"]);
  assert.deepEqual(sent("notice.show"), []);
});

test("no neighbour spends the chord and shows the notice, and any other refusal shows the general one", () => {
  for (const [notice, shown] of [["pane_none_left", "pane_none_left"], [undefined, "pane_stayed"], ["copied everything", "pane_stayed"]] as const) {
    const { press, op, sent } = started();
    op.result = { ok: false, ...(notice && { notice }) };
    assert.ok(is_spent(press("h")));
    assert.deepEqual(sent("notice.show"), [{ tab_id: 1, notice: shown }]);
  }
});

test("a move that throws leaves the chord to what it ran before and logs one line", () => {
  const { firefox, press, op } = started();
  op.run = () => {
    throw new Error("Firefox changed");
  };
  assert.ok(is_untouched(press("h")));
  assert.ok(is_untouched(press("h")));
  assert.equal(firefox.errors.filter((line) => line.includes("Firefox changed")).length, 1);
});

test("a feature that keeps the window's keys, by its answer or by a hold, spends the chord and nothing moves", () => {
  const answered = started();
  answered.core.on_window_key(() => true);
  assert.ok(is_spent(answered.press("h")));
  assert.deepEqual(answered.moves, []);

  const held = started();
  held.core.hold_keys(held.own_win, "chrome_hints");
  assert.ok(is_spent(held.press("h")));
  assert.deepEqual(held.moves, []);
  assert.deepEqual(held.sent("notice.show"), []);
});

test("a feature that throws as it drops its keys stops no other feature and no move", () => {
  const { core, press, moves, firefox } = started();
  let heard = 0;
  core.on_window_key(() => {
    throw new Error("no record");
  });
  core.on_window_key(() => (heard++, false));
  assert.ok(is_spent(press("h")));
  assert.deepEqual([moves, heard], [["left"], 1]);
  assert.ok(firefox.errors.some((line) => line.includes("no record")));
});

test("an open menu, an open walking panel and a panel with the focus keep the window's keys, and a menu that leaves them to its field does not", () => {
  const popup = (localName: string, patch: Record<string, unknown> = {}) => ({ localName, id: "some-popup", state: "open", getAttribute: () => null, querySelector: () => null, ...patch });
  const cases: [string, unknown[], boolean][] = [
    ["an open menu", [popup("menupopup")], true],
    ["a menu that is opening", [popup("menupopup", { state: "showing" })], true],
    ["a closed menu", [popup("menupopup", { state: "closed" })], false],
    ["an autocomplete menu", [popup("menupopup", { getAttribute: () => "true" })], false],
    ["a walking panel", [popup("panel", { id: "downloadsPanel" })], true],
    ["a doorhanger", [popup("panel", { id: "notification-popup", querySelector: () => ({}) })], false],
  ];
  for (const [name, popups, keeps] of cases) {
    const { window, press, moves } = started();
    Object.assign(window.win.document, { querySelectorAll: () => popups });
    assert.ok(is_spent(press("h")), name);
    assert.deepEqual(moves, keeps ? [] : ["left"], name);
  }
  // The command line panel's remote browser, and an element inside a frame of a panel.
  const { window, press, moves } = started();
  const panel_browser = { localName: "browser", ownerDocument: window.win.document, closest: (selector: string) => (selector.includes("panel") ? {} : null) };
  const inside = { localName: "input", closest: () => null, ownerDocument: { defaultView: { browsingContext: { embedderElement: panel_browser } } } };
  for (const target of [panel_browser, inside]) assert.ok(is_spent(press("h", { target, originalTarget: target })));
  assert.deepEqual(moves, []);
});

test("a half-typed sequence of the page's walk ends without acting, and the move runs", () => {
  const { own_win, firefox, core, press, plain_key, moves } = started();
  plain_key("g");
  assert.deepEqual([...core.module_pending(own_win)!.keys], ["g"]);
  assert.ok(is_spent(press("h")));
  assert.equal(core.module_pending(own_win), undefined);
  plain_key("g");
  assert.deepEqual(moves, ["left"]);
  assert.deepEqual(firefox.sent_to_frames.filter(({ name }) => name.endsWith(":scroll")), [], "the g before the chord made no gg");
});

test("keys held for a command line that opens stay held, and the chord is spent", () => {
  const { press, plain_key, moves } = started();
  plain_key(":");
  assert.ok(is_spent(press("h")));
  assert.deepEqual(moves, []);
});

test("a held prefix and a one-shot walk of docked DevTools end without acting, and the move runs", () => {
  const { window, own_win, core, press, moves, sent, firefox } = started({ written: state({ normal_once_keys: ["<A-o>"] }) });
  const devtools = window.devtools_document();
  const target = devtools.element("div");
  Object.assign(target, { addEventListener() {}, removeEventListener() {} });
  Object.assign(target.ownerDocument.defaultView, { addEventListener() {}, removeEventListener() {} });
  firefox.extension_writes("desertfox_browser_module_from_extension", [{ v: 1, id: "keys", kind: "devtools.keys", args: { keys: [{ key: "g", action: "tool.prefix" }] }, sent_at: Date.now() }]);
  const at = { target, originalTarget: target };
  return Promise.resolve().then(() => {
    press("o", at);
    assert.ok(is_spent(press("h", at)));
    assert.deepEqual(moves, ["left"], "the armed walk ended and the move ran");
    assert.ok(is_spent(press("h", at)), "nothing holds the window's keys any more");
    press("g", { ...at, altKey: false });
    assert.deepEqual([...core.module_pending(own_win)!.keys], ["g"]);
    press("l", at);
    assert.equal(core.module_pending(own_win), undefined);
    assert.equal(press("t", { ...at, altKey: false }).prevented, false, "t after the chord is no gt");
    assert.deepEqual(moves, ["left", "left", "right"]);
    assert.deepEqual(sent("run"), [], "the chord reached no refusal");
  });
});

test("a prompt over the selected tab, over the window or in the sidebar spends the chord from every surface, after a half-typed sequence ended", () => {
  const { window, own_win, core, browser, press, plain_key, moves, sent } = started();
  const main = window.win.document;
  const surfaces = [browser, { localName: "browser", id: "sidebar", ownerDocument: main }, { localName: "input", ownerDocument: main }];
  plain_key("g");
  browser.setAttribute("tabDialogShowing", "true");
  for (const target of surfaces) assert.ok(is_spent(press("h", { target, originalTarget: target })));
  assert.equal(core.module_pending(own_win), undefined);
  browser.removeAttribute("tabDialogShowing");
  Object.assign(own_win as object, { gDialogBox: { isOpen: true } });
  assert.ok(is_spent(press("h")));
  Object.assign(own_win as object, { gDialogBox: { isOpen: false } });
  const dialog_frame = { localName: "browser", ownerDocument: main, closest: (selector: string) => (selector === ".dialogFrame" ? {} : null) };
  const inside = { localName: "input", closest: () => null, ownerDocument: { defaultView: { browsingContext: { embedderElement: dialog_frame } } } };
  assert.ok(is_spent(press("h", { target: inside, originalTarget: inside })));
  assert.deepEqual(moves, []);
  assert.deepEqual(sent("notice.show"), []);
  press("h");
  assert.deepEqual(moves, ["left"]);
});

test("while a macro replay holds the selected tab's keys the chord is spent, and it moves again once the replay finished", () => {
  const { firefox, press, moves } = started();
  firefox.write_state(state({ replay: { tabs: [1] } }));
  assert.ok(is_spent(press("h")));
  firefox.write_state(state({ replay: { tabs: [7] } }));
  assert.ok(is_spent(press("h")));
  assert.deepEqual(moves, ["left"], "a replay in another tab holds nothing here");
  firefox.write_state(state({ replay: { tabs: [1], finished: true } }));
  press("l");
  assert.deepEqual(moves, ["left", "right"]);
});

test("a DevTools window takes its window keys ahead of every DevTools key, and another window of no kind takes none", async () => {
  const { firefox, moves, sent } = started({ written: state({ window_keys: [...ROWS, { key: "<C-g>", op: "pane.focus_toward", direction: "down" }] }) });
  const devtools = firefox.make_window({ devtools_window: true });
  devtools.open();
  const target = devtools.devtools_document().element("div");
  Object.assign(target, { addEventListener() {}, removeEventListener() {} });
  Object.assign(target.ownerDocument.defaultView, { addEventListener() {}, removeEventListener() {} });
  const at = { target, originalTarget: target };
  firefox.extension_writes("desertfox_browser_module_from_extension", [{ v: 1, id: "keys", kind: "devtools.keys", args: { keys: [{ key: "g", action: "tool.prefix" }] }, sent_at: Date.now() }]);
  await Promise.resolve();
  assert.ok(is_spent(devtools.press(key_event("h", { altKey: true, ...at }))));
  devtools.press(key_event("g", at));
  assert.ok(is_spent(devtools.press(key_event("g", { ctrlKey: true, ...at }))), "with the g of gt held");
  assert.deepEqual(moves, ["left", "down"]);
  assert.equal(devtools.press(key_event("t", at)).prevented, false, "the held g dropped");
  assert.deepEqual(sent("run"), []);

  firefox.write_state(state({ enabled: false }));
  assert.ok(is_untouched(devtools.press(key_event("h", { altKey: true, ...at }))));
  firefox.write_state(state());
  const other = firefox.make_window({ devtools_window: true });
  other.open();
  Object.assign(other.win.document, { documentElement: { getAttribute: () => "Browser:Other" } });
  assert.ok(is_untouched(other.press(key_event("h", { altKey: true, ...at }))));
  assert.deepEqual(moves, ["left", "down"]);
});

test("with nothing on that side a DevTools window's notice goes to the browser window the user had last, and nowhere without one the module may act in", () => {
  const { firefox, window, op, sent } = started();
  op.result = { ok: false, notice: "pane_none_left" };
  const devtools = firefox.make_window({ devtools_window: true });
  devtools.open();
  const press = () => devtools.press(key_event("h", { altKey: true }));
  assert.ok(is_spent(press()));
  assert.deepEqual(sent("notice.show"), []);
  firefox.most_recent_window = window.win as never;
  assert.ok(is_spent(press()));
  assert.deepEqual(sent("notice.show"), [{ tab_id: 1, notice: "pane_none_left" }]);
  firefox.most_recent_window = firefox.make_window({ private_window: true }).win as never;
  assert.ok(is_spent(press()));
  assert.equal(sent("notice.show").length, 1);
});

test("while a macro records in the window's privacy, a chord that moved the focus from a page goes to it as a macro.step of that tab", () => {
  const recording = (flag: string) => state({ tree: { ...TREE, [flag]: true } });
  const normal = started({ written: recording("records_keys") });
  normal.press("h");
  assert.deepEqual(normal.sent("macro.step"), [{ keys: "<A-h>", count: 0, tab_id: 1 }]);
  const address_bar = { localName: "input", ownerDocument: normal.window.win.document };
  normal.press("h", { target: address_bar, originalTarget: address_bar });
  normal.press("h", { repeat: true });
  normal.op.result = { ok: false, notice: "pane_none_left" };
  normal.press("h");
  assert.equal(normal.sent("macro.step").length, 1, "from the address bar, a repeat and a refused move record nothing");
  for (const setup of [started(), started({ written: recording("records_private_keys") }), started({ written: recording("records_keys"), private_window: true, private_access: true })]) {
    setup.press("h");
    assert.deepEqual(setup.sent("macro.step"), []);
  }
  const private_recording = started({ written: recording("records_private_keys"), private_window: true, private_access: true });
  private_recording.press("h");
  assert.equal(private_recording.sent("macro.step").length, 1);
});

test("on macOS an Option chord is read by the key's place, and elsewhere by its character", () => {
  const german = started({ os: "Darwin" });
  assert.ok(is_untouched(german.press("@", { code: "KeyL" })), "Option+L types @ on a German keyboard");
  for (const [key, code] of [["˙", "KeyH"], ["Dead", "KeyH"], ["h", "KeyH"]] as const) {
    const { press, moves } = started({ os: "Darwin" });
    assert.ok(is_spent(press(key, { code })), key);
    assert.deepEqual(moves, ["left"], key);
  }
  const linux = started();
  assert.equal(linux.press("˙", { code: "KeyH" }).prevented, false);
  assert.ok(is_spent(linux.press("р", { code: "KeyH" })), "a letter of another script is its Latin key");
  assert.equal(linux.press("d", { code: "KeyH" }).prevented, false, "a Dvorak d is no h");
});

test("the listener is there before the loader runs the module in a window, so it comes ahead of the features' own, and one key moves once", () => {
  const { firefox, moves } = started();
  const second = firefox.make_window();
  second.notify("domwindowopened");
  assert.equal(second.root_listener_count(), 1);
  let heard_prevented: boolean | undefined;
  (second.win.windowRoot as { addEventListener(type: string, listener: (event: FakeEvent) => void): void }).addEventListener("keydown", (event) => (heard_prevented = event.prevented));
  second.load();
  const { browser } = second.add_tab();
  second.press(key_event("h", { altKey: true, target: browser, originalTarget: browser }));
  assert.equal(heard_prevented, true);
  assert.deepEqual(moves, ["left"]);
});

test("a closed window and a shut down module leave no listener", () => {
  const { firefox, window, core, press } = started();
  const dialog = firefox.make_window();
  dialog.notify("domwindowopened");
  dialog.notify("domwindowclosed");
  assert.equal(dialog.root_listener_count(), 0);
  const second = firefox.make_window();
  second.load();
  second.close();
  assert.equal(second.root_listener_count(), 0);
  core.shut_down();
  assert.equal(window.root_listener_count(), 0);
  assert.ok(is_untouched(press("h")));
  const late = firefox.make_window();
  late.notify("domwindowopened");
  assert.equal(late.root_listener_count(), 0);
});

test("the hello says p only while a feature runs the window keys, and the status then says so", () => {
  const without = started({ with_op: false });
  assert.equal((without.firefox.hello() as Record<string, unknown>)["p"], undefined);
  const { firefox, core } = started();
  // The panes file says its last flag once it started, so the panes part is not in `off`.
  core.set_hello_flag("pane_focus_down", true);
  const hello = firefox.hello();
  assert.equal((hello as Record<string, unknown>)["p"], 2);
  assert.deepEqual(protocol.status_of_hello(hello), { result: "matched", module_version: (hello as { module_version: string }).module_version, module_v: BROWSER_MODULE_PROTOCOL_VERSION, level: (hello as { level: number }).level, off: (hello as { off: string[] }).off, takes_window_keys: true, moves_in_devtools: true });
  core.define_window_op("tab.close", () => ({ ok: true }));
  core.define_window_op("pane.focus_toward", () => ({ ok: false }));
  assert.equal(firefox.errors.filter((line) => line.includes("a window key op")).length, 2, "an op off the list and a second op are refused");
});

// The extension reads the window keys from pane_moves. `p` still parses as foreign input, for an extension from before the level.
test("a hello's p is read as foreign input, and the window keys follow the panes part", () => {
  const hello = (p: unknown) => ({ v: BROWSER_MODULE_PROTOCOL_VERSION, module_version: "1.0.0", p });
  for (const [p, level] of [[1, 1], [2, 2], [1000, protocol.MAX_PANE_LEVEL], [0, undefined], [-1, undefined], [1.5, undefined], ["1", undefined], [true, undefined], [null, undefined]] as const) {
    const checked = protocol.validate_module_hello(hello(p));
    assert.ok(checked.ok);
    assert.equal(checked.value.p, level, String(p));
    assert.equal(protocol.module_takes_window_keys(checked.value), false, String(p));
  }
  for (const [said, takes] of [[hello_with("panes"), true], [hello_with(), false]] as const) {
    assert.equal(protocol.takes_window_keys(protocol.status_of_hello(said)), takes);
    assert.equal(protocol.moves_in_devtools(protocol.status_of_hello(said)), takes);
  }
  assert.equal(protocol.takes_window_keys(protocol.status_of_hello({ ...hello_with("panes"), v: BROWSER_MODULE_PROTOCOL_VERSION + 1 })), false, "a module of another version takes nothing");
  assert.equal(protocol.takes_window_keys(undefined), false);
  assert.equal(protocol.moves_in_devtools(protocol.status_of_hello({ ...hello_with("panes"), v: BROWSER_MODULE_PROTOCOL_VERSION + 1 })), false);
  assert.equal(protocol.moves_in_devtools(undefined), false);
});

test("with the devtools rows pushed, a window chord ends a held first key and the move runs", async () => {
  const rows = [{ keys: ["g", "t"], op: "tool_next" }, { keys: ["g", "g"], op: "first" }];
  const { window, own_win, core, press, moves } = started({ written: state({ keymap_modes: { devtools: rows } }) });
  const devtools = window.devtools_document();
  const target = devtools.element("div");
  Object.assign(target, { addEventListener() {}, removeEventListener() {} });
  Object.assign(target.ownerDocument.defaultView, { addEventListener() {}, removeEventListener() {} });
  const at = { target, originalTarget: target };
  await Promise.resolve();
  press("g", { ...at, altKey: false });
  assert.deepEqual([...core.module_pending(own_win)!.keys], ["g"], "the row walk holds the g");
  assert.ok(is_spent(press("h", at)));
  assert.deepEqual(moves, ["left"], "the chord ended the held key and ran");
  assert.equal(core.module_pending(own_win), undefined);
  assert.equal(core.keys_held_by?.(own_win), undefined, "nothing holds the window's keys any more");
  assert.ok(is_spent(press("l", at)));
  assert.deepEqual(moves, ["left", "right"]);
});

test("with the devtools rows pushed, a DevTools window's chord ends a held first key too", async () => {
  const rows = [{ keys: ["g", "t"], op: "tool_next" }];
  const { firefox, moves, core } = started({ written: state({ window_keys: [...ROWS, { key: "<C-g>", op: "pane.focus_toward", direction: "down" }], keymap_modes: { devtools: rows } }) });
  const devtools = firefox.make_window({ devtools_window: true });
  devtools.open();
  const target = devtools.devtools_document().element("div");
  Object.assign(target, { addEventListener() {}, removeEventListener() {} });
  Object.assign(target.ownerDocument.defaultView, { addEventListener() {}, removeEventListener() {} });
  const at = { target, originalTarget: target };
  await Promise.resolve();
  devtools.press(key_event("g", at));
  assert.ok(is_spent(devtools.press(key_event("g", { ctrlKey: true, ...at }))), "with the g of gt held");
  assert.deepEqual(moves, ["down"]);
  assert.equal(core.keys_held_by?.(devtools.win), undefined);
  assert.equal(devtools.press(key_event("t", at)).prevented, false, "the held g dropped");
});
