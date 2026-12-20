import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import "../../src/background/command_modules.ts";
import { compile_config } from "../../src/background/compile.ts";
import { DEFAULT_SITE_ROWS } from "../../src/background/default_site_rows.ts";
import { BROWSER_MODULE_PROTOCOL_VERSION, has_hello_feature, MAX_LINE_KEYS, MODULE_COMMAND_ARGS, validate_module_hello } from "../../src/shared/browser_module_protocol.ts";
import type { ScopeTree } from "../../src/shared/browser_module_protocol.ts";
import { locked_page_command_ids, scope_tree_of } from "../../src/shared/browser_module_scope.ts";
import { empty_config } from "../../src/shared/config/config_load.ts";
import { DEFAULT_KEYMAP } from "../../src/shared/keys/default_keymap.ts";
import { event_to_token } from "../../src/shared/keys/token.ts";
import { registry } from "../../src/shared/registry/builtin.ts";
import { check_args } from "../../src/shared/registry/check_args.ts";
import { BAD_POPUP_TABLES } from "../support/keymap_mode_rows.ts";
import { COMMANDS_FILE, create_firefox, IME_ENABLED, key_event, PAGE_KEYS_FILE, source_of } from "./fake_firefox.ts";
import type { FakeEvent } from "./fake_firefox.ts";
import { MODULE_FEATURES, MODULE_LEVEL } from "../../src/shared/browser_module_levels.ts";

// The hello lists every part but these as off.
const off_but = (...parts: string[]) => Object.keys(MODULE_FEATURES).filter((part) => !parts.includes(part));

const DEFAULT_TREE = scope_tree_of(
  compile_config({ config: empty_config(), default_keymap: DEFAULT_KEYMAP, default_site_rows: DEFAULT_SITE_ROWS, get_command: (id) => registry.get(id), enum_sources: {} }).compiled,
  locked_page_command_ids(registry.list()),
  (id, args) => {
    const command = registry.get(id);
    const checked = command && check_args(command, args);
    return checked?.ok ? checked.args : undefined;
  },
);
const ROWS = [{ key: "J", id: "tab.next", args: {} }];
const state = (patch: Record<string, unknown> = {}) => ({ v: BROWSER_MODULE_PROTOCOL_VERSION, enabled: true, keys: ROWS, tabs: {}, tree: DEFAULT_TREE, ...patch });
const plain = (value: unknown) => JSON.parse(JSON.stringify(value));

type Core = { share_locked_page_rule(rule: { hint_notice(browser: unknown): string | undefined }): void; claim_line_keys(win: unknown, options?: { from?: unknown; on_escape?: () => void; keeps?: (event: unknown) => boolean }): { take(): string[]; end(): void }; take_cancelled_line(win: unknown): boolean; module_pending(win: unknown): unknown; set_hello_flag(name: unknown, on: unknown): boolean; status(): { commands: string[] } };

// One window with two tabs, the core, the tab and scroll feature and the commands feature loaded, and the state written.
function started({ written = state() as unknown, private_window = false, private_access = false, with_visual = false } = {}) {
  const firefox = create_firefox({ extra_files: { [COMMANDS_FILE]: source_of(COMMANDS_FILE), [PAGE_KEYS_FILE]: source_of(PAGE_KEYS_FILE), ...(with_visual && { "desertfox-visual.js": source_of("desertfox-visual.js"), "desertfox-media.js": source_of("desertfox-media.js") }) } });
  firefox.start_extension({ private_access });
  const window = firefox.make_window({ private_window });
  window.load();
  const first = window.add_tab();
  const second = window.add_tab();
  if (written !== null) firefox.write_state(written);
  const core = firefox.Services.desertfox_browser_module as Core;
  let on = first.browser;
  const press = (key: string, patch: Partial<FakeEvent> = {}) => window.press(key_event(key, { target: on, originalTarget: on, ...patch }));
  const type = (...keys: string[]) => keys.map((key) => press(key));
  const on_tab = (tab: typeof first) => {
    on = tab.browser;
    window.select(tab);
  };
  // The run requests the module wrote, as { keys, count }.
  const runs = () => ((firefox.read_holder("desertfox_browser_module_from_module") ?? []) as { kind?: string; args?: unknown }[]).filter((message) => message.kind === "run").map((message) => plain(message.args));
  return { firefox, window, first, second, core, press, type, on_tab, runs };
}

test("the committed bundle runs: it defines page.stop and takes keys, and the feature files define every command of the protocol", () => {
  const { core, firefox } = started({ with_visual: true });
  assert.deepEqual(plain(core.status().commands).sort(), Object.keys(MODULE_COMMAND_ARGS).sort());
  assert.deepEqual(firefox.errors, []);
});

test("a forward leaf sends its keys and the count, and every key of the sequence is stopped", () => {
  const { type, runs, window } = started();
  const events = type("x", "x");
  assert.ok(events.every((event) => event.prevented && event.stopped));
  type("5", "x", "x");
  type("g", "t");
  type("<", "<");
  assert.deepEqual(runs(), [{ keys: "x x", count: 0 }, { keys: "x x", count: 5 }, { keys: "g t", count: 0 }, { keys: "< <", count: 0 }]);
  assert.deepEqual(window.tab_moves, []);
});

test("a native leaf runs in the module: J, gg, xp and a scroll count", () => {
  const { type, press, runs, window, first, firefox } = started();
  type("J");
  assert.deepEqual(window.tab_moves, [1]);
  type("g", "g");
  type("x", "p");
  assert.equal(first.browser.stops, 1);
  type("3");
  press("d", { ctrlKey: true });
  assert.deepEqual(plain(firefox.sent_to_frames.filter(({ name }) => name.endsWith(":scroll")).map(({ data }) => data)), [
    { id: "scroll.to", args: { percent: 0, axis: "y" }, repeat: false },
    { id: "scroll.pages", args: { fraction: 0.5, count: 3 }, repeat: false },
  ]);
  assert.deepEqual(runs(), []);
});

// The extension answers the oldest `run` the module wrote and has not answered yet.
const answer_run = (firefox: ReturnType<typeof started>["firefox"], index: number, reply: Record<string, unknown> = { ok: true }) => {
  const asked = ((firefox.read_holder("desertfox_browser_module_from_module") ?? []) as { id?: string; kind?: string }[]).filter((message) => message.kind === "run");
  firefox.extension_writes("desertfox_browser_module_from_extension", [{ v: BROWSER_MODULE_PROTOCOL_VERSION, reply_to: asked[index]!.id, ...reply }]);
};

test("a count on J, K, gT, ]t and [t goes to the extension as one run, at any count, and the module switches no tab", () => {
  const { type, runs, window, firefox } = started();
  [["9", "9", "9", "J"], ["2", "K"], ["5", "g", "T"], ["3", "]", "t"], ["4", "[", "t"]].forEach((keys, index) => {
    type(...keys);
    answer_run(firefox, index);
  });
  assert.deepEqual(runs(), [
    { keys: "J", count: 999 },
    { keys: "K", count: 2 },
    { keys: "g T", count: 5 },
    { keys: "] t", count: 3 },
    { keys: "[ t", count: 4 },
  ]);
  assert.deepEqual(window.tab_moves, []);
});

test("a key without a count, or with a count of 1, stays a native switch", () => {
  const { type, runs, window } = started();
  type("J");
  type("1", "K");
  assert.deepEqual(window.tab_moves, [1, -1]);
  assert.deepEqual(runs(), []);
});

test("an extension that refuses or never answers the counted switch never gets it a second time and the module never runs it natively", () => {
  for (const settle of ["refuse", "silence"]) {
    const { type, runs, window, firefox } = started();
    type("3", "J");
    if (settle === "refuse") answer_run(firefox, 0, { ok: false, error: "Refused" });
    else window.run_timers();
    assert.deepEqual(window.tab_moves, [], settle);
    assert.deepEqual(runs(), [{ keys: "J", count: 3 }], `${settle}: one run only`);
    type("J");
    assert.deepEqual(window.tab_moves, [1], `${settle}: a later J without a count is native`);
  }
});

test("the kill switch while a counted switch is in flight leaves the module taking no key, and the late answer runs nothing", () => {
  const { type, press, runs, window, firefox } = started();
  type("3", "J");
  firefox.write_state(state({ enabled: false }));
  assert.equal(press("J").prevented, false, "the module is off, so the key goes to the page");
  answer_run(firefox, 0);
  assert.deepEqual(window.tab_moves, []);
  assert.deepEqual(runs(), [{ keys: "J", count: 3 }]);
});

test("keys the tree leaves out reach the page: f, c and v", () => {
  const { press, runs } = started();
  for (const key of ["f", "c", "v"]) assert.equal(press(key).prevented, false, key);
  assert.deepEqual(runs(), []);
});

// The commands feature with a stand-in for the locked pages feature's rule: the notice each tab browser gets, as the test sets it.
function with_notices() {
  const setup = started();
  const notices = new Map<unknown, string | undefined>();
  setup.core.share_locked_page_rule({ hint_notice: (browser) => notices.get(browser) });
  return { ...setup, notices };
}

test("where hints cannot run, the hint keys are claimed and the first one per document is sent, so the extension says why", () => {
  const { press, type, runs, first, notices } = with_notices();
  notices.set(first.browser, "pages_off");
  assert.ok(press("f").prevented, "f is claimed");
  assert.ok(press("f").prevented, "f stays claimed after the notice");
  assert.ok(type(";", "l").every((event) => event.prevented), "a hint sequence is claimed");
  assert.deepEqual(runs(), [{ keys: "f", count: 0 }], "one notice per document");
  first.browser.innerWindowID = 11;
  type("3", "F");
  assert.deepEqual(runs(), [{ keys: "f", count: 0 }, { keys: "F", count: 0 }], "a new document says it again, without the count");
  type("x", "x");
  assert.deepEqual(runs().at(-1), { keys: "x x", count: 0 }, "the tree's own keys still run");
});

test("a hint key whose send failed leaves the document unmarked, so the next one tries again and stays claimed", () => {
  const { press, runs, first, notices, core } = with_notices();
  notices.set(first.browser, "not_here");
  const send = (core as unknown as { send: (...args: unknown[]) => unknown }).send;
  (core as unknown as { send: unknown }).send = () => ({ ok: false, problem: "the module or DesertFox is off" });
  assert.ok(press("f").prevented, "a failed send still claims the key");
  (core as unknown as { send: unknown }).send = send;
  press("f");
  press("f");
  assert.deepEqual(runs(), [{ keys: "f", count: 0 }]);
});

test("an about: page claims the hint keys too, and a page with no notice, a web page among them, leaves them to the page", () => {
  const { press, runs, first, second, on_tab, notices } = with_notices();
  notices.set(first.browser, "not_here");
  assert.ok(press("f").prevented);
  on_tab(second);
  for (const key of ["f", "F"]) assert.equal(press(key).prevented, false, key);
  assert.deepEqual(runs(), [{ keys: "f", count: 0 }]);
});

test("the hint keys go to the page at once when the notice ends, as when browser_module_pages turns on", () => {
  const { press, runs, first, notices, core, window } = with_notices();
  notices.set(first.browser, "pages_off");
  assert.ok(press(";").prevented, "a hint prefix is claimed");
  notices.set(first.browser, undefined);
  assert.equal(press("f").prevented, false, "the half-typed ; ends with the notice, and f goes to the page");
  assert.equal(core.module_pending(window.win), undefined);
  assert.equal(press("F").prevented, false);
  assert.deepEqual(runs(), []);
});

test("no hint key is claimed with the focus in a field, where DesertFox is live, or from a tree with no hint keys", () => {
  const field = with_notices();
  field.notices.set(field.first.browser, "not_here");
  field.window.win.windowUtils.IMEStatus = IME_ENABLED;
  assert.equal(field.press("f").prevented, false);
  const live = with_notices();
  live.notices.set(live.first.browser, "pages_off");
  live.firefox.report(live.first.browser, { inner: 10, listeners: 1, field: false });
  assert.equal(live.press("f").prevented, false);
  const older = with_notices();
  older.notices.set(older.first.browser, "pages_off");
  const { hint_keys: _hint_keys, ...tree } = DEFAULT_TREE;
  older.firefox.write_state(state({ tree }));
  assert.equal(older.press("f").prevented, false);
  for (const each of [field, live, older]) assert.deepEqual(each.runs(), []);
});

test("on a page chrome hints label, every hint key starts them with its keys and count, stays claimed, and sends no notice", () => {
  const { press, type, runs, first, second, on_tab, notices, core, window } = with_notices();
  const starts: { window: unknown; browser: unknown; keys: string; count: number; trusted: boolean }[] = [];
  (core as unknown as { share_page_hints(entry: unknown): void }).share_page_hints({
    handles: () => true,
    start: ({ window: win, browser, event, keys, count }: { window: unknown; browser: unknown; event: { isTrusted: boolean }; keys: string; count: number }) => (starts.push({ window: win, browser, keys, count, trusted: event.isTrusted }), true),
  });
  notices.set(first.browser, "page_hints");
  assert.ok(press("f").prevented);
  assert.ok(press("f").prevented, "a second press did not start again");
  assert.ok(type("3", "F").every((event) => event.prevented));
  assert.ok(type(";", "y", "l").every((event) => event.prevented));
  assert.deepEqual(starts.map(({ keys, count }) => ({ keys, count })), [{ keys: "f", count: 0 }, { keys: "f", count: 0 }, { keys: "F", count: 3 }, { keys: "; y l", count: 0 }]);
  // The window comes through the vm context as its global, so its tab browser names it.
  assert.ok(starts.every((start) => (start.window as { gBrowser: unknown }).gBrowser === window.win.gBrowser && start.browser === first.browser && start.trusted));
  assert.deepEqual(runs(), [], "a page hint key sent a notice");
  on_tab(second);
  assert.equal(press("f").prevented, false, "a tab with no notice lost its f");
  assert.equal(starts.length, 4);
});

test("with the page rule saying page_hints but no start lent, a hint key is still claimed and goes nowhere", () => {
  const { press, runs, first, notices } = with_notices();
  notices.set(first.browser, "page_hints");
  assert.ok(press("f").prevented);
  assert.deepEqual(runs(), []);
});

test("a tree binding wins over a hint key on its way", () => {
  const { press, runs, first, notices, firefox } = with_notices();
  notices.set(first.browser, "pages_off");
  firefox.write_state(state({ tree: { children: { f: "forward" }, hint_keys: ["f", "f g"] } }));
  press("f");
  assert.deepEqual(runs(), [{ keys: "f", count: 0 }]);
  press("f");
  assert.deepEqual(runs().length, 2, "f runs its binding each time, never the notice");
});

test("the token of a key event is event_to_token's, for every key shape", () => {
  const shapes = [
    key_event("J"),
    key_event("$", { shiftKey: true }),
    key_event(" "),
    key_event("Escape", { shiftKey: true }),
    key_event("D", { ctrlKey: true, shiftKey: true }),
    key_event("в", { ctrlKey: true, code: "KeyD" }),
    key_event("в", { code: "KeyD" }),
    key_event("F5"),
    key_event("ArrowDown", { shiftKey: true }),
    key_event("k", { altKey: true, metaKey: true }),
  ];
  for (const event of shapes) {
    const token = event_to_token(event)!;
    const tree: ScopeTree = { children: { [token]: "forward" } };
    const { press, runs } = started({ written: state({ tree }) });
    const { target: _target, originalTarget: _original, ...shape } = event;
    press(event.key, shape);
    assert.deepEqual(runs(), [{ keys: token, count: 0 }], `the module did not read ${JSON.stringify(event.key)} as ${token}`);
  }
});

test("a remap starts the sequence again, and a rewrite of the same tree keeps it", () => {
  const before: ScopeTree = { children: { g: { children: { t: "forward" } } } };
  const after: ScopeTree = { children: { g: { children: { u: "forward" } }, t: "forward" } };
  const { firefox, type, runs } = started({ written: state({ tree: before }) });
  type("g");
  firefox.write_state(state({ tree: structuredClone(before), tabs: { "9": { mode: "normal", live: false } } }));
  type("t");
  type("g");
  firefox.write_state(state({ tree: after }));
  type("t");
  assert.deepEqual(runs(), [{ keys: "g t", count: 0 }, { keys: "t", count: 0 }]);
});

test("module_pending drops the half-typed keys when the tree changes or goes, and keeps them through a rewrite of the same tree", () => {
  const tree: ScopeTree = { children: { g: { children: { t: "forward" } } } };
  const { firefox, type, core, window: fake } = started({ written: state({ tree }) });
  const win = vm.runInContext("globalThis", fake.win.context!);
  type("g");
  firefox.write_state(state({ tree: structuredClone(tree), tabs: { "9": { mode: "normal", live: false } } }));
  assert.deepEqual(plain(core.module_pending(win)), { keys: ["g"] });
  firefox.write_state(state({ tree: { children: { g: { children: { u: "forward" } } } } }));
  assert.equal(core.module_pending(win), undefined);
  type("g");
  firefox.write_state(state({ tree: undefined }));
  assert.equal(core.module_pending(win), undefined);
});

test("a half-typed sequence ends when the tab switches or the page loads another document", () => {
  const { type, press, runs, on_tab, first, second } = started();
  type("g");
  on_tab(second);
  type("t");
  assert.deepEqual(runs(), []);
  on_tab(first);
  type("x");
  first.browser.innerWindowID = 11;
  assert.equal(press("x").prevented, true);
  assert.deepEqual(runs(), []);
});

test("module_pending gives the selected tab's half-typed keys and count, and nothing for another tab", () => {
  const { type, core, window: fake, on_tab, second } = started();
  // The status bar asks with its own global, which is how the core saw the window.
  const window = { win: vm.runInContext("globalThis", fake.win.context!), select: fake.select };
  assert.equal(core.module_pending(window.win), undefined);
  type("5");
  assert.deepEqual(plain(core.module_pending(window.win)), { keys: [], count: 5 });
  type("g");
  assert.deepEqual(plain(core.module_pending(window.win)), { keys: ["g"], count: 5 });
  window.select(second);
  assert.equal(core.module_pending(window.win), undefined);
  on_tab(second);
  type("x");
  assert.deepEqual(plain(core.module_pending(window.win)), { keys: ["x"] });
});

test("Shift+Escape gives every key to the page in that tab until it is pressed again or the page loads", () => {
  const { press, type, runs, window, first, on_tab, second } = started();
  assert.equal(press("Escape", { shiftKey: true }).prevented, true);
  assert.equal(press("J").prevented, false);
  assert.ok(type("x", "x").every((event) => !event.prevented));
  on_tab(second);
  press("J");
  assert.deepEqual(window.tab_moves, [1]);
  on_tab(first);
  assert.equal(press("j").prevented, false);
  press("Escape", { shiftKey: true });
  press("J");
  assert.deepEqual(window.tab_moves, [1, 1]);
  press("Escape", { shiftKey: true });
  first.browser.innerWindowID = 12;
  press("J");
  assert.deepEqual(window.tab_moves, [1, 1, 1]);
  assert.deepEqual(runs(), []);
});

test("nothing is taken where DesertFox is live, in a field, or in another mode", () => {
  const live = started();
  live.firefox.report(live.first.browser, { inner: 10, listeners: 1, field: false });
  assert.equal(live.press("x").prevented, false);
  assert.equal(live.press(":", { shiftKey: true }).prevented, false);

  const field = started();
  field.window.win.windowUtils.IMEStatus = IME_ENABLED;
  assert.ok(field.type("x", "x", "J").every((event) => !event.prevented));
  assert.equal(field.press("Escape", { shiftKey: true }).prevented, false);

  const insert = started({ written: state({ tabs: { "1": { mode: "insert", live: false } } }) });
  assert.equal(insert.press("x").prevented, false);
  for (const each of [live, field, insert]) assert.deepEqual(each.runs(), []);
});

test("a key a guard refuses ends the half-typed sequence: x, a field, then x closes nothing", () => {
  const { press, type, runs, window } = started();
  type("x");
  window.win.windowUtils.IMEStatus = IME_ENABLED;
  assert.equal(press("a").prevented, false);
  window.win.windowUtils.IMEStatus = 0;
  type("x");
  assert.deepEqual(runs(), []);
  const live = started();
  live.type("g");
  live.firefox.report(live.first.browser, { inner: 10, listeners: 1, field: false });
  live.press("q");
  live.firefox.report(live.first.browser, { inner: 10, listeners: 0, field: false });
  live.type("t");
  assert.deepEqual(live.runs(), []);
  // A key outside a page (the browser UI or DevTools) ends it too.
  const outside = started();
  outside.type("g");
  outside.window.press(key_event("a", { target: { localName: "input", ownerDocument: outside.window.win.document } }));
  outside.type("t");
  assert.deepEqual(outside.runs(), []);
});

test("a sequence typed before the module or the toolbar switch went off does not finish after it comes back", () => {
  const tree: ScopeTree = { children: { g: { children: { t: "forward" } } } };
  const { firefox, type, runs } = started({ written: state({ tree }) });
  type("g");
  firefox.set_pref(false);
  firefox.set_pref(true);
  type("t");
  type("g");
  firefox.write_state(state({ enabled: false, tree: undefined }));
  firefox.write_state(state({ tree }));
  type("t");
  type("g", "t");
  assert.deepEqual(runs(), [{ keys: "g t", count: 0 }]);
});

test("with no tree a single-key row wins over the module's own : and Shift+Escape", () => {
  const keys = [...ROWS, { key: ":", id: "tab.prev", args: {} }, { key: "<S-Escape>", id: "tab.prev", args: {} }];
  const { press, window } = started({ written: state({ tree: undefined, keys }) });
  press(":", { shiftKey: true });
  press("Escape", { shiftKey: true });
  assert.deepEqual(window.tab_moves, [-1, -1]);
  assert.deepEqual(window.address_bar, []);
  press("J");
  assert.deepEqual(window.tab_moves, [-1, -1, 1]);
});

test("with no tree or a bad one, the single-key rows decide", () => {
  for (const tree of [undefined, { children: { x: "run anything" } }]) {
    const { press, type, runs, window, firefox } = started({ written: state({ tree }) });
    assert.ok(type("x", "x").every((event) => !event.prevented));
    press("J");
    assert.deepEqual(window.tab_moves, [1]);
    assert.deepEqual(runs(), []);
    assert.equal(firefox.errors.some((line) => line.includes("the key tree was refused")), tree !== undefined);
  }
});

const HOLD_TREE: ScopeTree = {
  children: { e: { children: { x: "forward", y: "forward", j: { native: "tab.next", args: {} }, i: { native: "mode.insert", args: {} } } }, y: { children: { y: "forward" } }, o: "forward", j: { native: "tab.next", args: {} } },
  register_keys: true,
};
// `module_pending` is asked with the window's own global, as the status bar does.
const hold_world = (tree: ScopeTree = HOLD_TREE) => {
  const world = started({ written: state({ tree }) });
  const pending = () => world.core.module_pending(vm.runInContext("globalThis", world.window.win.context!));
  return { ...world, pending };
};

test("Space in a group holds it: each leaf runs with its full path, a second Space ends the hold and is consumed", () => {
  const { press, type, runs, pending, window } = hold_world();
  type("e");
  assert.equal(press(" ").prevented, true);
  assert.deepEqual(plain(pending()), { keys: ["e"], held: true });
  assert.equal(press("x").prevented, true);
  assert.equal(press("y").prevented, true);
  assert.deepEqual(runs(), [{ keys: "e x", count: 0 }, { keys: "e y", count: 0 }]);
  assert.deepEqual(plain(pending()), { keys: ["e"], held: true });
  assert.equal(press(" ").prevented, true);
  assert.equal(pending(), undefined);
  // The hold is over: x is no longer bound at the root, so it goes to the page.
  assert.equal(press("x").prevented, false);
});

test("a key that breaks a prefix, or leaves a hold, runs as a first key with its own path", () => {
  const { press, type, runs } = hold_world();
  type("y", "o");
  type("e", " ", "o");
  assert.equal(press("x").prevented, false);
  assert.deepEqual(runs(), [{ keys: "o", count: 0 }, { keys: "o", count: 0 }]);
});

test("a leaf that sets a mode inside a hold ends the hold", () => {
  const { type, pending } = hold_world();
  type("e", " ", "i");
  assert.equal(pending(), undefined);
});

test("a hold ignores the auto-repeat of its opening Space, takes a native leaf and ends on a tab switch", () => {
  const { press, type, runs, window, on_tab, second, pending } = hold_world();
  type("e");
  press(" ");
  assert.equal(press(" ", { repeat: true }).prevented, true);
  assert.deepEqual(plain(pending()), { keys: ["e"], held: true });
  press("j");
  assert.deepEqual(window.tab_moves, [1]);
  on_tab(second);
  assert.equal(pending(), undefined);
  assert.equal(press("x").prevented, false);
  assert.deepEqual(runs(), []);
});

test("Escape in a hold ends it and reaches the page, as on a web page", () => {
  const { press, type, pending, window } = hold_world();
  type("e");
  press(" ");
  assert.equal(press("Escape").prevented, false);
  assert.equal(pending(), undefined);
});

test("a register before a forward leaf goes first in the keys, and the keys do nothing without the tree's flag", () => {
  const { press, type, runs } = hold_world();
  type('"', "a", "y", "y");
  type("3", '"', "b", "y", "y");
  assert.deepEqual(runs(), [{ keys: '" a y y', count: 0 }, { keys: '" b y y', count: 3 }]);
  const { register_keys: _flag, ...older } = HOLD_TREE;
  const without = hold_world(older);
  assert.ok(without.type('"', "a", "y", "y").every((event) => event.prevented));
  assert.deepEqual(without.runs(), []);
  assert.equal(press('"').prevented, true);
});

test("a register before a native leaf runs it, and before a hint key does nothing", () => {
  const { press, type, runs, window } = hold_world();
  type('"', "a", "j");
  assert.deepEqual(window.tab_moves, [1]);
  assert.equal(press('"').prevented, true);
  assert.equal(press("a").prevented, true);
  assert.equal(press("Escape").prevented, false);
  assert.deepEqual(runs(), []);
});

test("a register before a hint key on a page chrome hints label does nothing and keeps the key", () => {
  const { type, runs, first, notices, core } = with_notices();
  const starts: string[] = [];
  (core as unknown as { share_page_hints(entry: unknown): void }).share_page_hints({ handles: () => true, start: ({ keys }: { keys: string }) => (starts.push(keys), true) });
  notices.set(first.browser, "page_hints");
  assert.ok(type('"', "a", "f").every((event) => event.prevented));
  assert.deepEqual([starts, runs()], [[], []]);
});

test(": opens the address bar with df, unless the tree binds it", () => {
  // An older extension's tree, from before the command line panel, has no `:`.
  const { [":"]: _colon, ...older_children } = DEFAULT_TREE.children;
  const { press, window } = started({ written: state({ tree: { children: older_children } }) });
  assert.equal(press(":", { shiftKey: true }).prevented, true);
  assert.deepEqual(window.address_bar, ["df "]);
  // A current tree binds it, so the module forwards it and the background opens the panel.
  assert.equal(DEFAULT_TREE.children[":"], "forward");
  const bound = started();
  bound.press(":", { shiftKey: true });
  assert.deepEqual(bound.window.address_bar, []);
  assert.deepEqual(bound.runs(), [{ keys: ":", count: 0 }]);
});

test("after a key that opens the line, the keys typed before the line has the focus run nothing, and the line gets them once, in order", () => {
  const { type, press, runs, core, window } = started();
  const win = vm.runInContext("globalThis", window.win.context!);
  press(":", { shiftKey: true });
  const held = type("u", "x", "x", "Backspace", "!");
  assert.ok(held.every((event) => event.prevented && event.stopped));
  assert.deepEqual(runs(), [{ keys: ":", count: 0 }]);
  const held_keys = core.claim_line_keys(win);
  assert.equal(press("<").prevented, true, "the opener's hold goes on from the key's");
  assert.deepEqual(plain(held_keys.take()), ["u", "x", "x", "<Backspace>", "!", "<"]);
  assert.deepEqual(plain(held_keys.take()), [], "the keys were given twice");
  assert.equal(window.timer_count(), 0, "the hold's timer outlived it");
  type("u");
  assert.deepEqual(runs(), [{ keys: ":", count: 0 }, { keys: "u", count: 0 }]);
  // A prompt key (`o`) opens the line too. A key that runs at once does not hold.
  press("o");
  assert.equal(press("u").prevented, true);
  core.claim_line_keys(win).take();
  type("x", "x", "u");
  assert.deepEqual(runs().slice(2), [{ keys: "o", count: 0 }, { keys: "x x", count: 0 }, { keys: "u", count: 0 }]);
});

test("the hold ends on Escape, a tab switch, leaving the window and its time limit", () => {
  const ends: [string, (world: ReturnType<typeof started>) => void][] = [
    ["Escape", (world) => assert.equal(world.press("Escape").prevented, true)],
    ["a tab switch", (world) => world.window.fire_tab_select()],
    ["leaving the window", (world) => world.window.fire("deactivate")],
    ["the time limit", (world) => world.window.run_timers()],
  ];
  for (const [what, end] of ends) {
    const world = started();
    world.press(":", { shiftKey: true });
    end(world);
    world.type("u");
    assert.deepEqual(world.runs(), [{ keys: ":", count: 0 }, { keys: "u", count: 0 }], what);
    assert.equal(world.window.timer_count(), 0, what);
    assert.deepEqual(plain(world.core.claim_line_keys(vm.runInContext("globalThis", world.window.win.context!)).take()), [], what);
  }
});

// A world whose `:` was pressed and whose line's opener took the hold over.
function claimed(options: { keeps?: (event: unknown) => boolean } = {}) {
  const world = started();
  const win = vm.runInContext("globalThis", world.window.win.context!);
  world.press(":", { shiftKey: true });
  world.type("a");
  let escapes = 0;
  const held = world.core.claim_line_keys(win, { on_escape: () => void escapes++, ...options });
  return { ...world, win, held, escapes: () => escapes };
}

test("the opener's hold takes every key of the window, also one in a field, in DevTools or in the panel, and keeps Enter, Backspace and Ctrl keys in order", () => {
  const { press, held, runs } = claimed();
  const elsewhere = { localName: "browser", id: "the panel's" };
  const events = [press("Enter"), press("Backspace", { target: elsewhere, originalTarget: elsewhere }), press("w", { ctrlKey: true }), press(" ", { shiftKey: true }), press("B")];
  assert.ok(events.every((event) => event.prevented && event.stopped));
  // A chord with Alt goes on with its default prevented, or the menu bar reads Alt as pressed alone.
  const alt = press("n", { altKey: true });
  assert.deepEqual([alt.prevented, alt.stopped], [true, false]);
  // A modifier alone and a key of an input method are no keys of the line.
  assert.equal(press("Shift").prevented, false);
  assert.equal(press("k", { isComposing: true }).prevented, false);
  assert.equal(press("k", { isTrusted: false }).prevented, false);
  assert.deepEqual(plain(held.take()), ["a", "<Enter>", "<Backspace>", "<C-w>", "<Space>", "B", "<A-n>"]);
  press("u");
  assert.deepEqual(runs(), [{ keys: ":", count: 0 }, { keys: "u", count: 0 }], "the keys are the page's again");
});

test("the opener's hold ends with its keys dropped: on Escape, which it tells its opener, a tab switch, leaving the window, its time limit, the opener's end and the module going off", () => {
  const ends: [string, number, (world: ReturnType<typeof claimed>) => void][] = [
    ["Escape", 1, (world) => assert.equal(world.press("Escape").prevented, true)],
    ["a tab switch", 0, (world) => world.window.fire_tab_select()],
    ["leaving the window", 0, (world) => world.window.fire("deactivate")],
    ["the time limit", 0, (world) => world.window.run_timers()],
    ["the opener", 0, (world) => world.held.end()],
    ["the kill switch", 0, (world) => world.firefox.write_state(state({ enabled: false }))],
  ];
  for (const [what, escapes, end] of ends) {
    const world = claimed();
    end(world);
    assert.deepEqual(plain(world.held.take()), [], what);
    assert.equal(world.escapes(), escapes, what);
    assert.equal(world.window.timer_count(), 0, what);
    assert.deepEqual(world.runs(), [{ keys: ":", count: 0 }], `${what}: a held key ran on the page`);
  }
});

test("a key typed where the user moved the focus to ends the opener's hold and stays there", () => {
  const search_box = { localName: "input" };
  const { press, held, escapes } = claimed({ keeps: (event) => (event as { target?: unknown }).target !== search_box });
  press("b");
  assert.equal(press("c", { target: search_box, originalTarget: search_box }).prevented, false);
  assert.equal(escapes(), 0);
  assert.deepEqual(plain(held.take()), []);
});

test("a full hold drops the later keys, never the earlier ones", () => {
  const { press, held } = claimed();
  const typed = ["a", ...Array.from({ length: MAX_LINE_KEYS + 5 }, (_, index) => String(index % 10))];
  for (const key of typed.slice(1)) assert.equal(press(key).prevented, true);
  assert.equal(press("Enter").prevented, true);
  assert.deepEqual(plain(held.take()), typed.slice(0, MAX_LINE_KEYS));
});

test("a claim keeps the end of the hold it takes over, and a claim with none before it starts one", async () => {
  const { core, press, window } = started();
  const win = vm.runInContext("globalThis", window.win.context!);
  const delays: number[] = [];
  const set_timeout = window.win.setTimeout;
  (window.win as { setTimeout: unknown }).setTimeout = (run: () => void, ms: number) => (delays.push(ms), set_timeout(run));
  press(":", { shiftKey: true });
  await new Promise((resolve) => setTimeout(resolve, 50));
  core.claim_line_keys(win).end();
  core.claim_line_keys(win);
  const [from_key, from_claim, alone] = delays as [number, number, number];
  assert.equal(from_key, 1500);
  assert.ok(from_claim > 0 && from_claim <= 1451, `the claim gave the keys ${from_claim} ms more`);
  assert.equal(alone, 1500);
});

test("a newer claim carries the keys on, and the older one can neither take nor end them", () => {
  const { core, win, press, held } = claimed();
  const newer = core.claim_line_keys(win);
  press("b");
  held.end();
  assert.deepEqual(plain(held.take()), []);
  assert.deepEqual(plain(newer.take()), ["a", "b"]);
});

test("a line that opens in another window gets the keys of both windows, and no key of a third", () => {
  const { firefox, core, win, held, press, window, first } = claimed();
  held.end();
  const devtools = firefox.make_window({ devtools_window: true });
  devtools.open();
  const devtools_win = devtools.win;
  const other = firefox.make_window();
  other.load();
  other.add_tab();
  core.claim_line_keys(devtools_win);
  const in_devtools = (key: string) => devtools.press(key_event(key, { target: devtools.win, originalTarget: devtools.win }));
  assert.equal(in_devtools("a").prevented, true);
  const moved = core.claim_line_keys(win, { from: devtools_win });
  // The DevTools window loses the focus while the browser window comes to the front.
  assert.equal(in_devtools("b").prevented, true);
  devtools.fire("deactivate");
  press("c");
  other.press(key_event("z", { target: first.browser, originalTarget: first.browser }));
  assert.deepEqual(plain(moved.take()), ["a", "b", "c"]);
  assert.equal(in_devtools("d").prevented, false);
  assert.deepEqual([window.timer_count(), devtools.timer_count()], [0, 0]);
});

test("a private window's hold and a normal window's keep their own keys", () => {
  const firefox = create_firefox({ extra_files: { [COMMANDS_FILE]: source_of(COMMANDS_FILE) } });
  firefox.start_extension({ private_access: true });
  const [normal, secret] = [false, true].map((private_window) => {
    const window = firefox.make_window({ private_window });
    window.load();
    const { browser } = window.add_tab();
    return { window, press: (key: string) => window.press(key_event(key, { target: browser, originalTarget: browser })) };
  }) as [{ window: ReturnType<typeof firefox.make_window>; press: (key: string) => FakeEvent }, { window: ReturnType<typeof firefox.make_window>; press: (key: string) => FakeEvent }];
  firefox.write_state(state());
  const core = firefox.Services.desertfox_browser_module as Core;
  const [normal_keys, secret_keys] = [normal, secret].map(({ window }) => core.claim_line_keys(vm.runInContext("globalThis", window.win.context!))) as [ReturnType<Core["claim_line_keys"]>, ReturnType<Core["claim_line_keys"]>];
  normal.press("n");
  secret.press("s");
  assert.deepEqual(plain(normal_keys.take()), ["n"]);
  secret.press("t");
  assert.deepEqual(plain(secret_keys.take()), ["s", "t"]);
});

test("a line cancelled in one window stops no line of another", () => {
  const { firefox, core, press, window } = started();
  const other = firefox.make_window();
  other.load();
  other.add_tab();
  press(":", { shiftKey: true });
  press("Escape");
  const [win, other_win] = [window, other].map((each) => vm.runInContext("globalThis", each.win.context!));
  assert.equal(core.take_cancelled_line(other_win), false);
  assert.equal(core.take_cancelled_line(win), true);
  assert.equal(core.take_cancelled_line(win), false, "one Escape cancelled two lines");
});

test("a line key whose answer comes with no line open gives the keys back to the page", () => {
  const { firefox, press, runs, window } = started();
  press(":", { shiftKey: true });
  press("u");
  assert.deepEqual(runs(), [{ keys: ":", count: 0 }], "the key is held");
  answer_run(firefox, 0);
  assert.equal(window.timer_count(), 0);
  press("u");
  assert.deepEqual(runs(), [{ keys: ":", count: 0 }, { keys: "u", count: 0 }]);
});

test("a tree from before the line keys holds nothing", () => {
  const { line_keys: _line_keys, ...older } = DEFAULT_TREE;
  const { press, type, runs } = started({ written: state({ tree: older }) });
  press(":", { shiftKey: true });
  type("u");
  assert.deepEqual(runs(), [{ keys: ":", count: 0 }, { keys: "u", count: 0 }]);
});

test("in a private window / and ? stay with Firefox and start no hold, while n still goes to the extension", () => {
  const priv = started({ private_window: true, private_access: true });
  const prevented = [priv.press("/").prevented, priv.press("?", { shiftKey: true }).prevented];
  assert.deepEqual(prevented, [false, false]);
  priv.type("n");
  assert.deepEqual(priv.runs(), [{ keys: "n", count: 0 }]);
  const normal = started();
  assert.equal(normal.press("/").prevented, true);
  assert.deepEqual(normal.runs(), [{ keys: "/", count: 0 }]);
});

const bar_request = (text: unknown, tab_id?: number) => [{ v: BROWSER_MODULE_PROTOCOL_VERSION, id: "bar1", kind: "address_bar.open", args: { text, ...(tab_id !== undefined && { tab_id }) }, sent_at: Date.now() }];
const replies = (firefox: ReturnType<typeof create_firefox>) => plain(((firefox.read_holder("desertfox_browser_module_from_module") ?? []) as { reply_to?: string }[]).filter((message) => message.reply_to === "bar1"));

test("address_bar.open types df and the text into the focused window's address bar and never submits it", async () => {
  const { firefox, window } = started();
  (firefox.Services.focus as { activeWindow: unknown }).activeWindow = window.win;
  firefox.extension_writes("desertfox_browser_module_from_extension", bar_request("open.url \u0007--where=tab "));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(window.address_bar, ["df open.url --where=tab "]);
  assert.deepEqual(replies(firefox), [{ v: BROWSER_MODULE_PROTOCOL_VERSION, reply_to: "bar1", ok: true }]);
});

test("address_bar.open adds the keys typed while the line opened and ends their hold", async () => {
  const { firefox, window, press, type, runs } = started();
  // The window the keys came from, as the core sees it.
  (firefox.Services.focus as { activeWindow: unknown }).activeWindow = vm.runInContext("globalThis", window.win.context!);
  press(":", { shiftKey: true });
  type("t", "a", "b");
  firefox.extension_writes("desertfox_browser_module_from_extension", bar_request(""));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(window.address_bar, ["df tab"]);
  type("u");
  assert.deepEqual(runs(), [{ keys: ":", count: 0 }, { keys: "u", count: 0 }]);
});

test("address_bar.open fills the bar only while the tab that asked is the focused window's selected tab", async () => {
  const { firefox, window, second } = started();
  (firefox.Services.focus as { activeWindow: unknown }).activeWindow = window.win;
  // The fake numbers tabs in the order they are first asked about, so the selected first tab is 1.
  firefox.extension_writes("desertfox_browser_module_from_extension", bar_request("open.url ", 1));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(window.address_bar, ["df open.url "]);
  window.select(second);
  firefox.extension_writes("desertfox_browser_module_from_extension", [{ ...bar_request("open.url ", 1)[0]!, id: "bar2" }]);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(window.address_bar, ["df open.url "]);
  const refused = plain(((firefox.read_holder("desertfox_browser_module_from_module") ?? []) as { reply_to?: string }[]).filter((message) => message.reply_to === "bar2"));
  assert.deepEqual(refused, [{ v: BROWSER_MODULE_PROTOCOL_VERSION, reply_to: "bar2", ok: false, error: "The tab that asked is no longer selected" }]);
});

test("address_bar.open refuses with no focused window, a private window DesertFox may not use, or the toolbar switch off", async () => {
  const switched_off = started({ written: state({ enabled: false }) });
  (switched_off.firefox.Services.focus as { activeWindow: unknown }).activeWindow = switched_off.window.win;
  switched_off.firefox.extension_writes("desertfox_browser_module_from_extension", bar_request("open.url "));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(switched_off.window.address_bar, []);
  assert.equal(replies(switched_off.firefox)[0]?.ok, false);
  for (const [private_window, focused] of [[false, false], [true, true]] as const) {
    const { firefox, window } = started({ private_window });
    if (focused) (firefox.Services.focus as { activeWindow: unknown }).activeWindow = window.win;
    firefox.extension_writes("desertfox_browser_module_from_extension", bar_request("open.url "));
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(window.address_bar, []);
    assert.equal(replies(firefox)[0]?.ok, false);
  }
});

test("set_hello_flag takes a part out of the hello's off list, puts it back, and refuses other names and values", () => {
  const { firefox, core } = started();
  const hello = (...on: string[]) => ({ v: BROWSER_MODULE_PROTOCOL_VERSION, module_version: "1.0.0", level: MODULE_LEVEL, off: off_but("devtools", "commands", ...on) });
  assert.equal(core.set_hello_flag("statusbar", true), true);
  assert.deepEqual(plain(firefox.hello()), hello("statusbar"));
  const checked = validate_module_hello(firefox.hello());
  assert.ok(checked.ok && has_hello_feature(checked.value, "bar"));
  for (const [name, on] of [["keys", true], ["bar", true], ["statusbar", "yes"], ["statusbar", 1]] as const) assert.equal(core.set_hello_flag(name, on), false, `${name} ${on}`);
  assert.equal(firefox.errors.filter((line) => line.includes("refused the hello part")).length, 3);
  core.set_hello_flag("statusbar", false);
  assert.deepEqual(plain(firefox.hello()), hello());
});

test("a part set while the pref is off goes in the hello when it comes on", () => {
  const { firefox, core } = started();
  firefox.set_pref(false);
  core.set_hello_flag("statusbar", true);
  assert.equal(firefox.hello(), undefined);
  firefox.set_pref(true);
  assert.deepEqual(plain(firefox.hello()), { v: BROWSER_MODULE_PROTOCOL_VERSION, module_version: "1.0.0", level: MODULE_LEVEL, off: off_but("devtools", "commands", "statusbar") });
});

// A page in this process (about:preferences) whose search box holds the focus, and the key target that reaches it.
function in_process_field(browser: unknown) {
  const page_document: Record<string, unknown> = { designMode: "off", activeElement: undefined, defaultView: { browsingContext: { isContent: true, parent: null, top: { embedderElement: browser } } } };
  const field = { localName: "input", type: "search", blurs: 0, ownerDocument: page_document, blur() { this.blurs++; page_document.activeElement = undefined; } };
  page_document.activeElement = field;
  return { field, page_document, target: { target: field, originalTarget: field } };
}

test("Escape in a field on a page in this process blurs it, stops the page's own Escape and leaves keys working", () => {
  const { press, first, window, runs } = started();
  const { field, target } = in_process_field(first.browser);
  const escape = press("Escape", target);
  assert.deepEqual([field.blurs, escape.prevented, escape.stopped], [1, true, true]);
  press("J", { target: first.browser, originalTarget: first.browser });
  assert.deepEqual(window.tab_moves, [1]);
  assert.deepEqual(runs(), []);
});

test("Escape in a field on a page in another process asks its frame script for a blur marked escape", () => {
  const { press, first, firefox } = started();
  firefox.report(first.browser, { inner: 10, listeners: 0, field: true, text_field: true });
  const escape = press("Escape");
  assert.equal(escape.prevented, true);
  assert.deepEqual(firefox.sent_to_frames.filter(({ name }) => name.endsWith(":blur")).map(({ data }) => plain(data)), [{ inner: 10, escape: true }]);
});

test("Escape leaves the field alone with a modifier, with no field, in a tab DesertFox runs in, in an ignored tab, while a feature holds the keys and with the module off", () => {
  const cases: [string, (world: ReturnType<typeof started>, page: ReturnType<typeof in_process_field>) => Partial<FakeEvent>][] = [
    ["Shift", () => ({ shiftKey: true })],
    ["Ctrl", () => ({ ctrlKey: true })],
    ["no field", (_world, page) => ((page.page_document.activeElement = undefined), {})],
    ["a live tab", (world) => (world.firefox.report(world.first.browser, { inner: 10, listeners: 1, field: true }), {})],
    ["a feature holding the keys", (world) => (vm.runInContext(`Services.desertfox_browser_module.hold_keys(this, "feature")`, (world.window.win as { context: vm.Context }).context), {})],
    ["the toolbar switch off", (world) => (world.firefox.write_state(state({ enabled: false })), {})],
  ];
  for (const [what, prepare] of cases) {
    const world = started();
    const page = in_process_field(world.first.browser);
    const patch = prepare(world, page);
    const escape = world.press("Escape", { ...page.target, ...patch });
    assert.equal(page.field.blurs, 0, what);
    assert.equal(escape.stopped && what !== "Shift", false, what);
  }
  const ignored = started();
  const page = in_process_field(ignored.first.browser);
  ignored.press("Escape", { shiftKey: true });
  const escape = ignored.press("Escape", page.target);
  assert.deepEqual([page.field.blurs, escape.prevented], [0, false], "an ignored tab");
});

test("Escape leaves a field in a subdialog, a field in an iframe of a remote page, and a design mode page", () => {
  const dialog = started();
  const page = in_process_field(dialog.first.browser);
  (page.page_document.defaultView as { browsingContext: { parent: unknown } }).browsingContext.parent = {};
  const kept = dialog.press("Escape", page.target);
  assert.deepEqual([page.field.blurs, kept.prevented], [0, false], "a subdialog");

  const frame = started();
  frame.firefox.report(frame.first.browser, { inner: 10, listeners: 0, field: false });
  frame.window.win.windowUtils.IMEStatus = IME_ENABLED;
  const passed = frame.press("Escape");
  assert.deepEqual([passed.prevented, frame.firefox.sent_to_frames.filter(({ name }) => name.endsWith(":blur")).length], [false, 0], "a field in an iframe");

  const editable = started();
  const design = in_process_field(editable.first.browser);
  design.page_document.designMode = "on";
  const body = { localName: "body", ownerDocument: design.page_document, blur: () => assert.fail("body was blurred") };
  design.page_document.activeElement = body;
  const ended = editable.press("Escape", { target: body, originalTarget: body });
  assert.equal(ended.prevented, false, "design mode keeps Escape for the page");
});

test("Escape on a remote design mode page, or after an older frame script's report, passes to the page", () => {
  for (const [what, report] of [
    ["design mode", { inner: 10, listeners: 0, field: true, text_field: false }],
    ["an older report", { inner: 10, listeners: 0, field: true }],
  ] as const) {
    const { press, first, firefox } = started();
    firefox.report(first.browser, report);
    const escape = press("Escape");
    assert.equal(escape.prevented, false, what);
    assert.deepEqual(firefox.sent_to_frames.filter(({ name }) => name.endsWith(":blur")), [], what);
  }
});

const at_address = (tab: { browser: unknown }, spec: string) => void ((tab.browser as { currentURI?: { spec: string } }).currentURI = { spec });
const PAGE_TREE: ScopeTree = { children: { Q: "forward" } };
const address_state = (entries: unknown[]) => state({ address_trees: entries });

test("on an about: page the module walks the tree of its address and not the global one", () => {
  const { first, type, runs } = started({ written: address_state([{ sites: ["about:config"], tree: PAGE_TREE }]) });
  at_address(first, "about:config#x");
  const [q, x] = [type("Q")[0]!, type("x")[0]!];
  assert.ok(q.prevented && q.stopped);
  assert.equal(x.prevented, false, "a key the rule freed or never bound is left to the page");
  assert.deepEqual(runs(), [{ keys: "Q", count: 0 }]);
  at_address(first, "about:support");
  type("x", "x");
  assert.deepEqual(runs().at(-1), { keys: "x x", count: 0 });
});

test("the longest pattern that covers the address wins, and a prefix covers the longer address", () => {
  const short: ScopeTree = { children: { a: "forward" } };
  const long: ScopeTree = { children: { b: "forward" } };
  const { first, type, runs } = started({ written: address_state([{ sites: ["about:conf*"], tree: short }, { sites: ["about:config*"], tree: long }]) });
  at_address(first, "about:config?x");
  type("a", "b");
  at_address(first, "about:conf");
  type("a", "b");
  assert.deepEqual(runs(), [{ keys: "b", count: 0 }, { keys: "a", count: 0 }]);
});

test("an off entry leaves every key to the page, the single-key rows too", () => {
  const { first, type, press, runs, window } = started({ written: address_state([{ sites: ["about:config"], tree: { children: {} }, off: true }]) });
  at_address(first, "about:config");
  const events = [...type("J", "x", "x", "i", "v"), press("v", { ctrlKey: true }), press("Escape", { shiftKey: true })];
  assert.equal(events.length, 7);
  assert.ok(events.every((event) => !event.prevented), "i, <C-v> and <S-Escape> go to the page too");
  assert.deepEqual(window.tab_moves, []);
  assert.deepEqual(runs(), []);
});

test("a private window keeps the global tree and an older state with no entries is unchanged", () => {
  const entry = { sites: ["about:config"], tree: { children: {} }, off: true };
  const { first, type, runs } = started({ written: address_state([entry]), private_window: true, private_access: true });
  at_address(first, "about:config");
  type("x", "x");
  assert.deepEqual(runs(), [{ keys: "x x", count: 0 }]);
  const plain_state = started();
  at_address(plain_state.first, "about:config");
  plain_state.type("x", "x");
  assert.deepEqual(plain_state.runs(), [{ keys: "x x", count: 0 }]);
});

test("a bad entry is left out and the others stay, and a half-typed sequence ends when the entries change", () => {
  const bad = [{ sites: ["about:*"], tree: PAGE_TREE }, { sites: ["about:config"] }, "junk", { sites: ["https://a.test/*"], tree: PAGE_TREE }];
  const { first, firefox, type, runs } = started({ written: address_state(bad) });
  at_address(first, "about:config");
  type("Q", "x", "x");
  assert.deepEqual(runs(), [{ keys: "x x", count: 0 }]);
  const gt: ScopeTree = { children: { g: { children: { t: "forward" } } } };
  firefox.write_state(address_state([{ sites: ["about:config"], tree: gt }]));
  type("g");
  firefox.write_state(address_state([{ sites: ["about:config"], tree: { children: { g: { children: { u: "forward" } } } } }]));
  type("t");
  assert.equal(runs().length, 1);
});

test("on an off about: page Escape in a field goes to the page, and stays the module's elsewhere", () => {
  const escape_in_field = (entries: unknown[]) => {
    const { first, firefox, press } = started({ written: address_state(entries) });
    at_address(first, "about:config");
    firefox.report(first.browser, { inner: 10, listeners: 0, field: true, text_field: true });
    return press("Escape").prevented;
  };
  assert.equal(escape_in_field([]), true);
  assert.equal(escape_in_field([{ sites: ["about:config"], tree: { children: {} }, off: true }]), false);
});

test("an exact pattern wins a tie with a prefix pattern of the same base", () => {
  const exact: ScopeTree = { children: { a: "forward" } };
  const prefix: ScopeTree = { children: { b: "forward" } };
  const { first, type, runs } = started({ written: address_state([{ sites: ["about:config*"], tree: prefix }, { sites: ["about:config"], tree: exact }]) });
  at_address(first, "about:config");
  type("a", "b");
  at_address(first, "about:config?x");
  type("a", "b");
  assert.deepEqual(runs(), [{ keys: "a", count: 0 }, { keys: "b", count: 0 }]);
});

// ---- The module's own modes: insert, ignore, pass-next, and the keys a field takes.

const MODE_ATTRIBUTE = "desertfox-module-mode";
const DOCUMENT_ATTRIBUTE = "desertfox-module-document";
const CTRL_BRACKET: Partial<FakeEvent> = { ctrlKey: true };
const mode_of = (browser: unknown) => (browser as { getAttribute(name: string): string | null }).getAttribute(MODE_ATTRIBUTE);

// A page in this process whose field holds the focus and records every event dispatched to it, for the Escape the module sends.
// `system_page` models a page of the parent process: its events are trusted, and they reach the window's key listener again, as Gecko delivers them.
function page_with_field(browser: unknown, system_page?: { deliver(event: FakeEvent): void }) {
  const { field, page_document, target } = in_process_field(browser);
  const sent: { type: string; key: string; keyCode: number; trusted: boolean }[] = [];
  class KeyboardEvent {
    isTrusted = system_page !== undefined;
    type = "";
    key = "";
    keyCode = 0;
    constructor(type: string, init: { key: string; keyCode: number }) {
      Object.assign(this, { type, key: init.key, keyCode: init.keyCode });
    }
  }
  (page_document.defaultView as Record<string, unknown>)["KeyboardEvent"] = KeyboardEvent;
  Object.assign(field, {
    dispatchEvent: (event: KeyboardEvent) => {
      sent.push({ type: event.type, key: event.key, keyCode: event.keyCode, trusted: event.isTrusted });
      if (event.type === "keydown") system_page?.deliver(key_event(event.key, { isTrusted: true, keyCode: event.keyCode, target: field, originalTarget: field }));
    },
  });
  return { field, page_document, target, sent };
}

test("i starts insert mode: every key reaches the page, the attribute says insert, and a load ends it", () => {
  const { press, type, window, first, runs } = started();
  assert.equal(press("i").prevented, true);
  assert.equal(mode_of(first.browser), "insert");
  assert.equal(first.browser.getAttribute(DOCUMENT_ATTRIBUTE), "10");
  assert.ok(["J", "j", "x", "i", ":", "<"].every((key) => !press(key).prevented), "no key is taken");
  assert.ok(type("x", "x").every((event) => !event.prevented));
  assert.deepEqual([window.tab_moves, runs()], [[], []]);
  first.browser.innerWindowID = 12;
  press("J");
  assert.deepEqual(window.tab_moves, [1], "the new document is in normal mode");
});

test("Escape leaves insert mode and is consumed, as on a web page, and the keys work again", () => {
  const { press, window, first, runs } = started();
  press("i");
  const escape = press("Escape");
  assert.deepEqual([escape.prevented, escape.stopped, mode_of(first.browser)], [true, true, null]);
  assert.equal(first.browser.getAttribute(DOCUMENT_ATTRIBUTE), null);
  press("J");
  assert.deepEqual(window.tab_moves, [1]);
  assert.equal(press("Escape").prevented, false, "in normal mode with no field the page gets Escape");
  assert.deepEqual(runs(), []);
});

test("Escape in insert mode with a field blurs it too, on a page in this process and in another one", () => {
  const local = started();
  const page = page_with_field(local.first.browser);
  local.press("i", { target: local.first.browser, originalTarget: local.first.browser });
  assert.equal(page.field.blurs, 0);
  const escape = local.press("Escape", page.target);
  assert.deepEqual([page.field.blurs, escape.prevented, mode_of(local.first.browser)], [1, true, null]);

  const remote = started();
  remote.firefox.report(remote.first.browser, { inner: 10, listeners: 0, field: true, text_field: true });
  remote.press("i");
  const left = remote.press("Escape");
  assert.deepEqual([left.prevented, mode_of(remote.first.browser)], [true, null]);
  assert.deepEqual(remote.firefox.sent_to_frames.filter(({ name }) => name.endsWith(":blur")).map(({ data }) => plain(data)), [{ inner: 10, escape: true }]);
});

test("a key typed in a field in insert mode goes to the page and the mode stays", () => {
  const { press, first } = started();
  const page = page_with_field(first.browser);
  press("i");
  const typed = press("a", page.target);
  assert.deepEqual([typed.prevented, mode_of(first.browser), page.field.blurs], [false, "insert", 0]);
});

test("insert mode belongs to its tab, and a state of the extension with a tab record in another mode still wins over it", () => {
  const { press, type, window, first, second, on_tab } = started();
  press("i");
  on_tab(second);
  press("J");
  assert.deepEqual(window.tab_moves, [1], "the other tab is in normal mode");
  on_tab(first);
  assert.equal(press("J").prevented, false);
  assert.equal(mode_of(second.browser), null);
  assert.ok(type("x", "x").every((event) => !event.prevented));
});

test("the insert table decides the leave keys: with only <C-[> in it, Escape goes to the page and <C-[> leaves", () => {
  const written = state({ insert_keys: [{ key: "<C-[>", id: "mode.escape" }] });
  const world = started({ written });
  world.press("i");
  assert.deepEqual([world.press("Escape").prevented, mode_of(world.first.browser)], [false, null], "an unbound Escape passes and leaves insert, as on a web page");
  world.press("i");
  const left = world.press("[", CTRL_BRACKET);
  assert.deepEqual([left.prevented, mode_of(world.first.browser)], [true, null]);

  const field = started({ written });
  const page = page_with_field(field.first.browser);
  assert.deepEqual([field.press("Escape", page.target).prevented, page.field.blurs], [false, 0], "plain Escape leaves a field alone");
  const blurred = field.press("[", { ...page.target, ...CTRL_BRACKET });
  assert.deepEqual([blurred.prevented, page.field.blurs], [true, 1], "<C-[> blurs it");
});

test("an empty insert table blurs no field, and its unbound Escape ends insert mode and passes", () => {
  const world = started({ written: state({ insert_keys: [] }) });
  const page = page_with_field(world.first.browser);
  assert.deepEqual([world.press("Escape", page.target).prevented, page.field.blurs], [false, 0]);
  world.press("i", { target: world.first.browser, originalTarget: world.first.browser });
  assert.deepEqual([world.press("Escape").prevented, mode_of(world.first.browser)], [false, null], "an unbound Escape still ends insert mode and goes to the page");
});

test("with no insert table (an older extension) the plain Escape leaves insert and blurs, as it always did, and <C-[> does not", () => {
  const world = started();
  const page = page_with_field(world.first.browser);
  assert.deepEqual([world.press("[", { ...page.target, ...CTRL_BRACKET }).prevented, page.field.blurs], [false, 0]);
  assert.deepEqual([world.press("Escape", page.target).prevented, page.field.blurs], [true, 1]);
});

test("<A-Escape> in a field sends the page an untrusted Escape, takes the key and does not blur", () => {
  const world = started({ written: state({ insert_keys: [{ key: "<A-Escape>", id: "page.send_key" }, { key: "<Escape>", id: "mode.escape" }] }) });
  const page = page_with_field(world.first.browser);
  const sent = world.press("Escape", { ...page.target, altKey: true });
  assert.deepEqual([sent.prevented, sent.stopped, page.field.blurs], [true, true, 0]);
  assert.deepEqual(plain(page.sent), [
    { type: "keydown", key: "Escape", keyCode: 27, trusted: false },
    { type: "keyup", key: "Escape", keyCode: 27, trusted: false },
  ]);
});

test("<A-Escape> on a system page: the trusted Escape the module sends does not reach its own key handling again", () => {
  const world = started({ written: state({ insert_keys: [{ key: "<A-Escape>", id: "page.send_key" }, { key: "<Escape>", id: "mode.escape" }] }) });
  const redelivered: FakeEvent[] = [];
  const page = page_with_field(world.first.browser, { deliver: (event) => redelivered.push(world.window.press(event)) });
  world.press("Escape", { ...page.target, altKey: true });
  assert.deepEqual(plain(page.sent).map((each: { trusted: boolean }) => each.trusted), [true, true]);
  assert.deepEqual([redelivered.length, redelivered.some((event) => event.prevented), page.field.blurs], [1, false, 0], "the page sees the Escape, and nothing blurs the field");
  assert.equal(world.press("Escape", page.target).prevented, true, "a key the user types afterwards works again");
});

test("an Escape in a field after <C-v> goes to the page, not to the blur row", () => {
  const { press, first } = started();
  const page = page_with_field(first.browser);
  press("v", { ctrlKey: true, target: first.browser, originalTarget: first.browser });
  assert.deepEqual([press("Escape", page.target).prevented, page.field.blurs, mode_of(first.browser)], [false, 0, null]);
});

test("<S-Escape> in a field ends ignore mode, and every other key there still goes to the page", () => {
  const { press, first } = started();
  const page = page_with_field(first.browser);
  press("Escape", { shiftKey: true, target: first.browser, originalTarget: first.browser });
  assert.equal(mode_of(first.browser), "ignore");
  assert.equal(press("a", page.target).prevented, false);
  assert.equal(mode_of(first.browser), "ignore");
  const left = press("Escape", { ...page.target, shiftKey: true });
  assert.deepEqual([left.prevented, mode_of(first.browser)], [true, null]);
});

test("a shut down takes the mode attributes off every tab it marked", () => {
  const { press, first, core } = started();
  press("i");
  assert.equal(mode_of(first.browser), "insert");
  (core as unknown as { shut_down(): void }).shut_down();
  assert.deepEqual([mode_of(first.browser), first.browser.getAttribute(DOCUMENT_ATTRIBUTE)], [null, null]);
});

test("<A-Escape> on a page in another process asks its frame script for the Escape, and an unlisted key sends none", () => {
  const world = started({ written: state({ insert_keys: [{ key: "<A-Escape>", id: "page.send_key" }] }) });
  world.firefox.report(world.first.browser, { inner: 10, listeners: 0, field: true, text_field: true });
  assert.equal(world.press("Escape", { altKey: true }).prevented, true);
  assert.deepEqual(world.firefox.sent_to_frames.filter(({ name }) => name.endsWith(":send-escape")).map(({ data }) => plain(data)), [{ inner: 10 }]);
  world.press("a", { altKey: true });
  assert.equal(world.firefox.sent_to_frames.filter(({ name }) => name.endsWith(":send-escape")).length, 1);
});

test("<A-?> in a page field shows the root list, and a row for a command this version does not know is skipped", () => {
  const world = started({ written: state({ insert_keys: [{ key: "<A-?>", id: "help.whichkey" }, { key: "<C-q>", id: "future.command" }] }) });
  const page = page_with_field(world.first.browser);
  const core = world.firefox.Services.desertfox_browser_module as { watch_root_list(fn: (win: unknown, shown: boolean) => void): () => void };
  const shown: boolean[] = [];
  core.watch_root_list((_win, is_shown) => (shown.push(is_shown), true));
  assert.equal(world.press("q", { ...page.target, ctrlKey: true }).prevented, false);
  assert.deepEqual(shown, []);
  assert.equal(world.press("?", { ...page.target, altKey: true }).prevented, true);
  assert.deepEqual(shown, [true]);
  assert.deepEqual(world.firefox.sent_to_frames, []);
});

test("<A-?> acts in insert mode too, and with no help.whichkey row it is the page's", () => {
  const world = started({ written: state({ insert_keys: [{ key: "<A-?>", id: "help.whichkey" }] }) });
  const page = page_with_field(world.first.browser);
  world.press("i");
  const core = world.firefox.Services.desertfox_browser_module as { watch_root_list(fn: (win: unknown, shown: boolean) => void): () => void };
  const shown: boolean[] = [];
  core.watch_root_list((_win, is_shown) => (shown.push(is_shown), true));
  assert.equal(world.press("?", { ...page.target, altKey: true }).prevented, true);
  assert.deepEqual(shown, [true]);
  const bare = started({ written: state({ insert_keys: [{ key: "<Escape>", id: "mode.escape" }] }) });
  const bare_page = page_with_field(bare.first.browser);
  assert.equal(bare.press("?", { ...bare_page.target, altKey: true }).prevented, false);
});

test("<A-?> in a page field stays the page's when nothing draws the list", () => {
  const world = started({ written: state({ insert_keys: [{ key: "<A-?>", id: "help.whichkey" }] }) });
  const page = page_with_field(world.first.browser);
  assert.equal(world.press("?", { ...page.target, altKey: true }).prevented, false);
});

test("a bad insert table is left out whole, so the plain Escape stays", () => {
  for (const insert_keys of [[{ key: "<Escape>", id: "mode.escape" }, { key: "<Escape>", id: "mode.escape" }], [{ key: 5, id: "mode.escape" }], "junk", Array.from({ length: 9 }, (_, index) => ({ key: `<F${index + 1}>`, id: "mode.escape" }))]) {
    const world = started({ written: state({ insert_keys }) });
    const page = page_with_field(world.first.browser);
    assert.deepEqual([world.press("Escape", page.target).prevented, page.field.blurs], [true, 1], JSON.stringify(insert_keys).slice(0, 40));
  }
});

test("<C-v> passes the next key to the page and then the keys walk again, and a sequence typed before it is dropped", () => {
  const { press, type, window, first, runs } = started();
  assert.equal(press("v", { ctrlKey: true }).prevented, true);
  assert.equal(mode_of(first.browser), "pass");
  assert.equal(press("J").prevented, false, "the next key goes to the page");
  assert.equal(mode_of(first.browser), null);
  assert.deepEqual(window.tab_moves, []);
  press("J");
  assert.deepEqual(window.tab_moves, [1]);
  type("x");
  press("v", { ctrlKey: true });
  assert.equal(press("x").prevented, false, "a key half-way into a sequence is passed too");
  assert.deepEqual(type("x", "x").map((event) => event.prevented), [true, true]);
  assert.deepEqual(runs(), [{ keys: "x x", count: 0 }]);
});

test("<C-v> twice passes the second <C-v> to the page, and a key in a field after <C-v> spends it", () => {
  const { press, first } = started();
  press("v", { ctrlKey: true });
  assert.equal(press("v", { ctrlKey: true }).prevented, false);
  assert.equal(mode_of(first.browser), null);
  const page = page_with_field(first.browser);
  press("v", { ctrlKey: true, target: first.browser, originalTarget: first.browser });
  press("a", page.target);
  assert.equal(mode_of(first.browser), null);
});

test("<S-Escape> gives every key to the page until <S-Escape>, and the dropped ignore keys are plain keys: `<S-Insert>` and `<AC-Escape>` reach the page, and `,i` is the `i` of insert mode", () => {
  const { press, window, first } = started();
  assert.equal(press("Escape", { shiftKey: true }).prevented, true);
  assert.equal(mode_of(first.browser), "ignore");
  assert.equal(press("J").prevented, false);
  assert.deepEqual(window.tab_moves, []);
  assert.equal(press("Escape", { shiftKey: true }).prevented, true);
  assert.equal(mode_of(first.browser), null);
  press("J");
  assert.deepEqual(window.tab_moves, [1]);
  assert.equal(press("Insert", { shiftKey: true }).prevented, false);
  assert.equal(press("Escape", { ctrlKey: true, altKey: true }).prevented, false);
  assert.equal(mode_of(first.browser), null);
  // `,` still opens a group but `,i` is not in it, so the matcher retries `i` as a first key.
  press(",");
  press("i");
  assert.equal(mode_of(first.browser), "insert");
});

test("with the E sidebar group in the tree, <S-Escape> still sets ignore mode and leaves it, and ignore mode passes E to the page", () => {
  assert.ok(DEFAULT_TREE.children.E, "the E group is in the locked-page tree");
  const { press, first } = started();
  assert.equal(press("Escape", { shiftKey: true }).prevented, true);
  assert.equal(mode_of(first.browser), "ignore");
  assert.equal(press("E", { shiftKey: true }).prevented, false);
  assert.equal(press("Escape", { shiftKey: true }).prevented, true);
  assert.equal(mode_of(first.browser), null);
});

test("the hard-coded <S-Escape> still toggles ignore mode with a state that has no tree, and shows the attribute", () => {
  const { press, first, window } = started({ written: state({ tree: undefined }) });
  press("Escape", { shiftKey: true });
  assert.equal(mode_of(first.browser), "ignore");
  press("Escape", { shiftKey: true });
  assert.equal(mode_of(first.browser), null);
  press("J");
  assert.deepEqual(window.tab_moves, [1]);
});

test("a tree with the mode keys pruned (an extension that has not seen the hello) keeps i and <C-v> with the page", () => {
  const children = Object.fromEntries(Object.entries(DEFAULT_TREE.children).filter(([token]) => !["i", "<C-v>"].includes(token)));
  const { press, first } = started({ written: state({ tree: { ...DEFAULT_TREE, children } }) });
  assert.equal(press("i").prevented, false);
  assert.equal(press("v", { ctrlKey: true }).prevented, false);
  assert.equal(mode_of(first.browser), null);
});

test("insert, ignore and pass-next exclude each other, and insert ends a pass-next", () => {
  const { press, first, type } = started();
  press("v", { ctrlKey: true });
  press("x");
  press("i");
  assert.equal(mode_of(first.browser), "insert");
  press("Escape");
  press("Escape", { shiftKey: true });
  assert.equal(mode_of(first.browser), "ignore");
  press("Escape", { shiftKey: true });
  assert.equal(mode_of(first.browser), null);
});

test("the commands part says it runs in the hello, so the hello says mode_keys", () => {
  const { firefox } = started();
  const checked = validate_module_hello(firefox.hello());
  assert.ok(checked.ok && has_hello_feature(checked.value, "mode_keys"));
});

// The `register.read` requests the module wrote, newest last, as { id, args }.
const register_reads = (firefox: ReturnType<typeof started>["firefox"]) =>
  ((firefox.read_holder("desertfox_browser_module_from_module") ?? []) as { id?: string; kind?: string; args?: unknown }[]).filter((message) => message.kind === "register.read").map((message) => ({ id: message.id!, args: plain(message.args) }));
const pastes = (firefox: ReturnType<typeof started>["firefox"]) => firefox.sent_to_frames.filter(({ name }) => name.endsWith(":paste")).map(({ data }) => plain(data));
const answer_register = (firefox: ReturnType<typeof started>["firefox"], id: string, reply: Record<string, unknown>) => firefox.extension_writes("desertfox_browser_module_from_extension", [{ v: BROWSER_MODULE_PROTOCOL_VERSION, reply_to: id, ...reply }]);
const PASTE_TABLE = { insert_keys: [{ key: "<C-r>", id: "register.paste" }, { key: "<Escape>", id: "mode.escape" }] };

test("<C-r> in a field takes the next key as a register name, asks the extension for it and writes the answer into the field", () => {
  const world = started({ written: state(PASTE_TABLE) });
  const page = page_with_field(world.first.browser);
  assert.deepEqual([world.press("r", { ...page.target, ctrlKey: true }).prevented, register_reads(world.firefox)], [true, []], "the key after <C-r> is waited for");
  assert.deepEqual(world.firefox.sent_to_frames.filter(({ name }) => name.endsWith(":paste-arm")).map(({ data }) => plain(data)), [{ inner: 10 }], "the frame script is told which field the paste is for");
  const named = world.press("a", page.target);
  assert.equal(named.prevented, true, "the register name is not typed into the field");
  const [read] = register_reads(world.firefox);
  assert.equal((read!.args as { name: string }).name, "a");
  assert.equal(Number.isInteger((read!.args as { tab_id: number }).tab_id), true);
  assert.deepEqual(pastes(world.firefox), [], "nothing is written before the answer");
  answer_register(world.firefox, read!.id, { ok: true, value: "pasted text" });
  assert.deepEqual(pastes(world.firefox), [{ inner: 10, text: "pasted text" }]);
});

test("<C-r> followed by a key that names no register, or Escape, asks for nothing and the key is consumed", () => {
  const world = started({ written: state(PASTE_TABLE) });
  const page = page_with_field(world.first.browser);
  for (const second of ["Escape", "Enter", "ArrowLeft", "1"]) {
    world.press("r", { ...page.target, ctrlKey: true });
    assert.equal(world.press(second, page.target).prevented, true, second);
  }
  assert.deepEqual(register_reads(world.firefox), []);
  assert.equal(world.press("a", page.target).prevented, false, "the wait ended with the key, so a plain key goes to the field again");
});

test("the text of a register reaches the page only while it is still the page and the tab it was asked for", () => {
  const world = started({ written: state(PASTE_TABLE) });
  const page = page_with_field(world.first.browser);
  const ask = (name: string) => {
    world.press("r", { ...page.target, ctrlKey: true });
    world.press(name, page.target);
    return register_reads(world.firefox).at(-1)!.id;
  };
  answer_register(world.firefox, ask("a"), { ok: false, error: "the register has no text" });
  answer_register(world.firefox, ask("b"), { ok: true, value: "x".repeat(2001) });
  assert.deepEqual(pastes(world.firefox), [], "a refusal and an over-long text paste nothing");
  const loaded = ask("c");
  world.first.browser.innerWindowID = 11;
  answer_register(world.firefox, loaded, { ok: true, value: "late" });
  assert.deepEqual(pastes(world.firefox), [], "a page that loaded meanwhile gets nothing");
  const switched = ask("d");
  world.on_tab(world.second);
  answer_register(world.firefox, switched, { ok: true, value: "late" });
  assert.deepEqual(pastes(world.firefox), [], "another tab gets nothing");
});

test("<C-r> is the page's with no register.paste row and in ignore mode, and outside a field it is the normal-mode key and reads no register", () => {
  const none = started({ written: state({ insert_keys: [{ key: "<Escape>", id: "mode.escape" }] }) });
  const field = page_with_field(none.first.browser);
  assert.equal(none.press("r", { ...field.target, ctrlKey: true }).prevented, false, "an older extension sends no paste row");
  const ignoring = started({ written: state(PASTE_TABLE) });
  const ignoring_field = page_with_field(ignoring.first.browser);
  ignoring.press("Escape", { shiftKey: true, target: ignoring.first.browser, originalTarget: ignoring.first.browser });
  assert.equal(ignoring.press("r", { ...ignoring_field.target, ctrlKey: true }).prevented, false);
  const outside = started({ written: state(PASTE_TABLE) });
  assert.equal(outside.press("r", { ctrlKey: true, target: outside.first.browser, originalTarget: outside.first.browser }).prevented, true, "tab.redo_close");
  assert.deepEqual([register_reads(none.firefox), register_reads(ignoring.firefox), register_reads(outside.firefox)], [[], [], []]);
});

test("<C-r> waits no longer once a key comes outside the field", () => {
  const world = started({ written: state(PASTE_TABLE) });
  const page = page_with_field(world.first.browser);
  world.press("r", { ...page.target, ctrlKey: true });
  world.press("x", { target: world.first.browser, originalTarget: world.first.browser });
  world.press("a", page.target);
  assert.deepEqual(register_reads(world.firefox), [], "the letter typed later in a field is no register name");
});

test("a page key goes to the frame script with its checked args and the count in steps, and with no page keys file the key stays the page's", () => {
  const world = started();
  world.type("3", "]", "h");
  world.type("z", "t");
  world.type("g", "i");
  const sent = world.firefox.sent_to_frames.filter(({ name }) => name.endsWith(":page-key")).map(({ data }) => plain(data));
  assert.deepEqual(sent, [
    { id: "page.heading", args: { direction: "next", steps: 3 }, inner: 10 },
    { id: "scroll.align", args: { position: "top" }, inner: 10 },
    { id: "page.focus_input", args: {}, inner: 10 },
  ]);
  const bare = create_firefox({ extra_files: { [COMMANDS_FILE]: source_of(COMMANDS_FILE) } });
  bare.start_extension();
  const window = bare.make_window();
  window.load();
  const tab = window.add_tab();
  window.select(tab.tab);
  bare.write_state(state());
  const pressed = [window.press(key_event("]", { target: tab.browser, originalTarget: tab.browser })), window.press(key_event("h", { target: tab.browser, originalTarget: tab.browser }))];
  assert.deepEqual(pressed.map((event) => event.prevented), [true, false], "] waits as a prefix, and h finds no command to run, so the page gets it");
  assert.deepEqual(bare.sent_to_frames, []);
  assert.deepEqual(bare.errors, []);
});

test("]] and [[ go to the frame script only while the tab shows the PDF viewer, a first press leaves its place in the jump list, and another page gets a notice, or a refusal in a replay", async () => {
  const world = started();
  const principal = { spec: "https://example.org/resource://pdf.js/web/viewer.html" };
  Object.assign(world.first.browser, { browsingContext: { currentWindowGlobal: { documentPrincipal: principal } } });
  const follows = () => world.firefox.sent_to_frames.filter(({ name, data }) => name.endsWith(":page-key") && (data as { id: string }).id === "page.follow").map(({ data }) => plain(data));
  const notices = () => ((world.firefox.read_holder("desertfox_browser_module_from_module") ?? []) as { kind?: string; args?: unknown }[]).filter((message) => message.kind === "notice.show").map((message) => plain(message.args));
  const [first_id, second_id] = [world.first, world.second].map(({ tab }) => world.firefox.tab_id_of(tab));
  world.type("3", "]", "]");
  world.type("]", "]");
  assert.deepEqual(notices(), [{ tab_id: first_id, notice: "page_no_next" }], "keys in a row send one notice");
  world.on_tab(world.second);
  world.press("[");
  world.press("[", { repeat: true });
  assert.equal(notices().length, 1, "a held key sends none");
  world.type("[", "[");
  assert.deepEqual(notices().at(-1), { tab_id: second_id, notice: "page_no_previous" });
  world.on_tab(world.first);
  const target = { window: world.window.win, browser: world.second.browser, tab: world.second.tab, repeat: false, instant: true };
  const refused = await (world.core as unknown as { run_command(id: string, args: unknown, context: unknown): Promise<unknown> }).run_command("page.follow", { direction: "next", steps: 1 }, target);
  assert.deepEqual(plain(refused), { ok: false, error: "Page moves need the PDF viewer here" });
  assert.deepEqual([follows(), frame_asks(world.firefox, "position")], [[], []], "another page gets no message and leaves no jump");
  assert.equal(notices().length, 2, "a replay shows its refusal, not a notice");
  principal.spec = "resource://pdf.js/web/viewer.html";
  world.type("3", "]", "]");
  world.press("[");
  world.press("[", { repeat: true });
  assert.deepEqual(follows(), [{ id: "page.follow", args: { direction: "next", steps: 3 }, inner: 10 }, { id: "page.follow", args: { direction: "prev", steps: 1 }, inner: 10 }]);
  assert.equal(frame_asks(world.firefox, "position").length, 1, "a held key pushes no second place");
});

// The `page_position` requests the module wrote, newest last, as { id, args }, and the questions it sent the frame script.
type World = ReturnType<typeof started>;
const position_requests = (firefox: World["firefox"]) =>
  ((firefox.read_holder("desertfox_browser_module_from_module") ?? []) as { id?: string; kind?: string; args?: unknown }[]).filter((message) => message.kind === "page_position").map((message) => ({ id: message.id!, args: plain(message.args) }));
const frame_asks = (firefox: World["firefox"], name?: string) =>
  firefox.sent_to_frames.filter((sent) => sent.name.endsWith(":page-ask")).map((sent) => sent.data as { name: string; req: number; inner: number; x?: number; y?: number }).filter((ask) => name === undefined || ask.name === name);
// The frame script answers the oldest unanswered position question with the offset.
async function answer_position(world: World, browser: unknown, x: number, y: number) {
  const done = answered.get(world.firefox) ?? new Set<number>();
  answered.set(world.firefox, done);
  const ask = frame_asks(world.firefox, "position").find((each) => !done.has(each.req))!;
  done.add(ask.req);
  world.firefox.emit_message("desertfox-browser-module:page-reply", browser, { req: ask.req, inner: ask.inner, x, y });
  // The reply settles a promise, and the request is written a turn later.
  await new Promise((resolve) => setImmediate(resolve));
}
const answered = new WeakMap<object, Set<number>>();
const answer_extension = (world: World, id: string, reply: Record<string, unknown>) => world.firefox.extension_writes("desertfox_browser_module_from_extension", [{ v: BROWSER_MODULE_PROTOCOL_VERSION, reply_to: id, ...reply }]);

test("m and a send the page's offset and the letter, and a missing or bad letter sends nothing", async () => {
  const world = started();
  assert.equal(world.press("m").prevented, true, "the prefix is taken");
  const typed = world.press("a");
  assert.equal(typed.prevented, true, "the letter is not typed into the page");
  await answer_position(world, world.first.browser, 12, 340);
  assert.deepEqual(position_requests(world.firefox).map(({ args }) => args), [{ tab_id: position_requests(world.firefox)[0]!.args.tab_id, op: "mark.set", key: "a", left: 12, top: 340 }]);
  assert.equal(Number.isInteger(position_requests(world.firefox)[0]!.args.tab_id), true);
  for (const bad of ["1", "-", " "]) {
    world.press("m");
    assert.equal(world.press(bad).prevented, true, `${bad} is spent`);
  }
  assert.equal(frame_asks(world.firefox, "position").length, 1, "no question for a key that names no mark");
  assert.equal(position_requests(world.firefox).length, 1);
});

test("' and a letter, '' and the backtick ask for a mark jump, and the answer scrolls the page", async () => {
  const world = started();
  world.type("'", "a");
  await answer_position(world, world.first.browser, 0, 10);
  world.type("'", "'");
  await answer_position(world, world.first.browser, 0, 10);
  world.type("`", "B");
  await answer_position(world, world.first.browser, 0, 10);
  assert.deepEqual(position_requests(world.firefox).map(({ args }) => [args.op, args.key]), [["mark.jump", "a"], ["mark.jump", "'"], ["mark.jump", "B"]]);
  const [first] = position_requests(world.firefox);
  answer_extension(world, first!.id, { ok: true, value: JSON.stringify({ left: 3, top: 777 }) });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(frame_asks(world.firefox, "scroll_to").map(({ x, y }) => [x, y]), [[3, 777]]);
});

test("the answer scrolls only the page and the tab the key was typed on, and only a sane offset", async () => {
  const world = started();
  const send = async (key: string) => {
    world.type("'", key);
    await answer_position(world, world.first.browser, 0, 0);
    return position_requests(world.firefox).at(-1)!.id;
  };
  answer_extension(world, await send("a"), { ok: false, error: "the request failed" });
  answer_extension(world, await send("b"), { ok: true });
  answer_extension(world, await send("c"), { ok: true, value: "not json" });
  for (const value of [{ left: 1.5, top: 0 }, { left: 0, top: 1e9 }, { left: "0", top: 0 }, null, [1, 2]]) answer_extension(world, await send("d"), { ok: true, value: JSON.stringify(value) });
  const loaded = await send("e");
  world.first.browser.innerWindowID = 11;
  answer_extension(world, loaded, { ok: true, value: JSON.stringify({ left: 0, top: 5 }) });
  const switched = await send("f");
  world.on_tab(world.second);
  answer_extension(world, switched, { ok: true, value: JSON.stringify({ left: 0, top: 5 }) });
  assert.deepEqual(frame_asks(world.firefox, "scroll_to"), []);
});

test("a question the page answers late, for another document, or with a bad offset sends no request", async () => {
  const world = started();
  world.type("m", "a");
  const [ask] = frame_asks(world.firefox, "position");
  world.firefox.emit_message("desertfox-browser-module:page-reply", world.first.browser, { req: ask!.req, inner: 99, x: 0, y: 0 });
  world.type("m", "b");
  const [, second_ask] = frame_asks(world.firefox, "position");
  world.firefox.emit_message("desertfox-browser-module:page-reply", world.first.browser, { req: second_ask!.req, inner: second_ask!.inner, x: 0.5, y: 0 });
  assert.deepEqual(position_requests(world.firefox), []);
});

test("]' and [' and <C-o> and <C-i> and ]j and [j send their op with the count in steps", async () => {
  const world = started();
  const asked = async (...keys: string[]) => {
    world.type(...keys);
    await answer_position(world, world.first.browser, 0, 40);
    return position_requests(world.firefox).at(-1)!.args;
  };
  const ctrl = async (key: string) => {
    world.press(key, { ctrlKey: true });
    await answer_position(world, world.first.browser, 0, 40);
    return position_requests(world.firefox).at(-1)!.args;
  };
  const walked = [await asked("]", "'"), await asked("[", "'"), await ctrl("o"), await ctrl("i"), await asked("]", "j"), await asked("[", "j")];
  assert.deepEqual(walked.map((args) => [args.op, args.steps]), [["mark.next", 1], ["mark.prev", 1], ["jump.older", 1], ["jump.newer", 1], ["jump.newer", 1], ["jump.older", 1]]);
  assert.equal((await asked("3", "]", "'")).steps, 3);
  assert.equal((await asked("9", "9", "9", "9", "9", "[", "j")).steps, 1000, "a count is capped");
});

test("G, gg and the heading keys push the place they leave before they scroll, and a held key or the x axis does not", async () => {
  const world = started();
  const sent_order: string[] = [];
  const before = () => world.firefox.sent_to_frames.length;
  const start = before();
  world.type("G");
  const frames = world.firefox.sent_to_frames.slice(start).map((sent) => (sent.name.endsWith(":page-ask") ? `ask:${(sent.data as { name: string }).name}` : sent.name.split(":").at(-1)));
  assert.deepEqual(frames, ["ask:position", "scroll"], "the question reaches the page before the scroll");
  sent_order.push(...frames as string[]);
  await answer_position(world, world.first.browser, 0, 250);
  assert.deepEqual(position_requests(world.firefox).map(({ args }) => [args.op, args.left, args.top]), [["jump.push", 0, 250]]);
  world.type("g", "g");
  world.type("]", "h");
  world.type("}");
  assert.equal(frame_asks(world.firefox, "position").length, 4);
  world.press("G", { repeat: true });
  assert.equal(frame_asks(world.firefox, "position").length, 4, "a held key pushes once");
  world.press("j");
  world.press("d", { ctrlKey: true });
  assert.equal(frame_asks(world.firefox, "position").length, 4, "a plain scroll leaves nothing in the list");
});

test("a tree with no mark leaves, as an older extension sends, keeps m and the quote keys with the page", () => {
  const children = Object.fromEntries(Object.entries(DEFAULT_TREE.children).filter(([token]) => !["m", "'", "`"].includes(token)));
  const { press } = started({ written: state({ tree: { ...DEFAULT_TREE, children } }) });
  for (const key of ["m", "'", "`"]) assert.equal(press(key).prevented, false, key);
});

// ---- The one-shot walk the core hands out (`key_walk`), as the sidebar's prefix feeds it.

type Walk = { feed(event: FakeEvent): { kind: string; keys?: string; held?: boolean; forward?: boolean }; end(): void };
const walk_of = (core: Core, win: unknown, options: object = {}) => (core as unknown as { key_walk(win: unknown, options: object): Walk | undefined }).key_walk(win, options);

test("a one-shot walk runs one sequence of the tree with its count, starts inside a group, and refuses a group the tree lacks", () => {
  const tree: ScopeTree = { children: { g: { children: { t: "forward" } }, e: { children: { H: "forward" } }, ":": "forward" }, line_keys: [":"] };
  const { core, window: fake, runs } = started({ written: state({ tree }) });
  const window = { win: vm.runInContext("globalThis", fake.win.context!) };
  const walk = walk_of(core, window.win)!;
  assert.deepEqual(["3", "g"].map((key) => walk.feed(key_event(key)).kind), ["pending", "pending"]);
  assert.deepEqual(plain(core.module_pending(window.win)), { keys: ["g"], count: 3 });
  assert.deepEqual(plain(walk.feed(key_event("t"))), { kind: "ran", keys: "g t", held: false, forward: true });
  assert.deepEqual(runs(), [{ keys: "g t", count: 3 }]);
  walk.end();
  assert.equal(core.module_pending(window.win), undefined);
  const grouped = walk_of(core, window.win, { group: "e" })!;
  assert.deepEqual(plain(grouped.feed(key_event("x"))), { kind: "none", keys: "e x" });
  assert.equal(walk_of(core, window.win, { group: "Q" }), undefined);
});

test("after a one-shot line key the walk holds the typed text for the line, and a reset or a tab switch ends a walk under way", () => {
  const tree: ScopeTree = { children: { g: { children: { t: "forward" } }, ":": "forward" }, line_keys: [":"] };
  const { core, window: fake, first, second, press, on_tab } = started({ written: state({ tree }) });
  const window = { win: vm.runInContext("globalThis", fake.win.context!) };
  const walk = walk_of(core, window.win)!;
  assert.equal(walk.feed(key_event(":", { target: first.browser, originalTarget: first.browser })).kind, "line");
  assert.ok(["a", "b"].every((key) => press(key).prevented));
  walk.end();
  assert.equal(core.claim_line_keys(window.win).take().join(""), "ab", "the end of the walk dropped the line's text");
  const reset = walk_of(core, window.win)!;
  reset.feed(key_event("g"));
  // A key on the page starts the page's own walk.
  press("x");
  assert.equal(reset.feed(key_event("t")).kind, "ended", "a page key kept the one-shot walk");
  const switched = walk_of(core, window.win)!;
  switched.feed(key_event("g"));
  on_tab(second);
  assert.equal(switched.feed(key_event("t")).kind, "ended");
});

test("a walk's caller runs its native leaves, claims a forward leaf it names and starts the hint keys and its own hint paths", () => {
  const tree: ScopeTree = { children: { j: { native: "scroll.lines", args: { count: 10 }, count_rule: "repeat" }, g: { children: { g: { native: "scroll.to", args: { percent: 0, axis: "y" } } } }, ";": { children: { c: "forward" } }, t: "forward" }, hint_keys: ["f"] };
  const { core, window: fake, runs } = started({ written: state({ tree }) });
  const win = vm.runInContext("globalThis", fake.win.context!);
  const natives: unknown[] = [];
  const forwards: string[] = [];
  const hints: unknown[] = [];
  const options = {
    run_native: (id: string, args: unknown) => (natives.push([id, plain(args)]), true),
    forward: (keys: string) => (forwards.push(keys), keys === "; c"),
    hint_start: (keys: string, count: number) => void hints.push([keys, count]),
    hint_paths: ["z y"],
  };
  const run = (...keys: string[]) => {
    const walk = walk_of(core, win, options)!;
    const steps = keys.map((key) => walk.feed(key_event(key)).kind);
    walk.end();
    return steps;
  };
  assert.deepEqual(run("3", "j"), ["pending", "ran"]);
  assert.deepEqual(run("g", "g"), ["pending", "ran"]);
  assert.deepEqual(natives, [["scroll.lines", { count: 10 }], ["scroll.lines", { count: 10 }], ["scroll.lines", { count: 10 }], ["scroll.to", { percent: 0, axis: "y" }]]);
  assert.equal(fake.tab_moves.length, 0);
  assert.deepEqual(run(";", "c"), ["pending", "ran"]);
  assert.deepEqual(run("t"), ["ran"]);
  assert.deepEqual(forwards, ["; c", "t"]);
  assert.deepEqual(runs(), [{ keys: "t", count: 0 }], "the claimed leaf never went to the extension");
  assert.deepEqual(run("f"), ["ran"]);
  assert.deepEqual(run("z", "y"), ["pending", "ran"]);
  assert.deepEqual(hints, [["f", 0], ["z y", 0]]);
});

// ---- The one-shot prefix on a locked page: the chord arms one sequence of the page's walk, in a text field too.

const ONCE_CHORD = { altKey: true };
// A window with the chord bound, and a text field with the focus on the first tab.
function armed_world(patch: Record<string, unknown> = {}) {
  const world = started({ written: state({ normal_once_keys: ["<A-o>"], ...patch }) });
  const page = page_with_field(world.first.browser);
  const in_field = (key: string, extra: Partial<FakeEvent> = {}) => world.press(key, { ...page.target, ...extra });
  const chord = (extra: Partial<FakeEvent> = {}) => in_field("o", { ...ONCE_CHORD, ...extra });
  const root_lists: boolean[] = [];
  (world.core as unknown as { watch_root_list(fn: (win: unknown, shown: boolean) => void): void }).watch_root_list((_win, shown) => root_lists.push(shown));
  return { ...world, page, in_field, chord, root_lists };
}

test("<A-o> in a field runs one command of the tree, with a count or two keys, and the field gets its keys again after it", () => {
  const { chord, in_field, window, runs, root_lists, firefox } = armed_world();
  const armed = chord();
  // The keydown goes on with its default prevented: the Firefox shortcut does not fire, and the menu bar sees a key after Alt, so it does not open.
  assert.deepEqual([armed.prevented, armed.stopped], [true, false]);
  assert.deepEqual(root_lists, [true], "the root list shows at once");
  assert.equal(in_field("J").prevented, true);
  assert.deepEqual(window.tab_moves, [1]);
  assert.equal(in_field("J").prevented, false, "the one-shot is spent, so the field types the next key");
  chord();
  in_field("3");
  in_field("J");
  assert.deepEqual(window.tab_moves, [1], "a counted switch goes to the extension as one run");
  answer_run(firefox, 0);
  chord();
  assert.ok([in_field("g"), in_field("t")].every((event) => event.prevented));
  assert.deepEqual(runs(), [{ keys: "J", count: 3 }, { keys: "g t", count: 0 }]);
  assert.equal(in_field("t").prevented, false);
});

test("a key that binds nothing after the chord is dropped in a field and never sent, and outside a field it goes out as a refusal", () => {
  const { chord, in_field, press, runs } = armed_world();
  chord();
  assert.equal(in_field("c").prevented, true, "the key is not typed into the field");
  assert.deepEqual(runs(), [], "the typed character never reaches the extension");
  assert.equal(in_field("c").prevented, false);
  press("o", ONCE_CHORD);
  assert.equal(press("c").prevented, true);
  assert.deepEqual(runs(), [{ keys: "c", count: 0 }]);
});

test("Escape and the chord again end the one-shot and type nothing, and the chord's auto-repeat ends nothing", () => {
  const { chord, in_field, window } = armed_world();
  chord();
  assert.equal(in_field("Escape").prevented, true);
  assert.equal(in_field("J").prevented, false);
  chord();
  assert.equal(chord().prevented, true, "the second chord is taken too");
  assert.equal(in_field("J").prevented, false);
  chord();
  assert.equal(chord({ repeat: true }).prevented, true);
  in_field("J");
  assert.deepEqual(window.tab_moves, [1]);
  assert.equal(chord({ repeat: true }).prevented, false, "a repeat arms nothing");
});

test("the one-shot ends after its idle time, on a tab switch, when the window loses the focus, on a load, a reset and a new hello", () => {
  const enders: [string, (world: ReturnType<typeof armed_world>) => void][] = [
    ["the idle time", (world) => world.window.run_timers()],
    ["a tab switch", (world) => world.window.fire_tab_select()],
    ["a blur of the window", (world) => world.window.fire("deactivate")],
    ["a load", (world) => void ((world.first.browser as { innerWindowID: number }).innerWindowID = 11)],
    ["a reset", (world) => world.firefox.write_state(state({ normal_once_keys: ["<A-o>"], tree: { children: { J: DEFAULT_TREE.children["J"]! } } }))],
    ["a new hello with the state unchanged", (world) => world.firefox.ready_again()],
  ];
  for (const [name, end] of enders) {
    const world = armed_world();
    world.chord();
    end(world);
    assert.equal(world.in_field("J").prevented, false, name);
    assert.deepEqual(world.window.tab_moves, [], name);
  }
});

test("module_once is true from the chord until the command runs, and after every other end", () => {
  const once_of = (world: ReturnType<typeof armed_world>) => (world.core as unknown as { module_once(win: unknown): boolean }).module_once(vm.runInContext("globalThis", world.window.win.context!));
  const world = armed_world();
  assert.equal(once_of(world), false);
  world.chord();
  assert.equal(once_of(world), true, "the chord armed it");
  world.in_field("3");
  assert.equal(once_of(world), true, "a count keeps waiting");
  world.in_field("J");
  assert.equal(once_of(world), false, "the command ran");
  const enders: [string, (world: ReturnType<typeof armed_world>) => void][] = [
    ["Escape", (each) => void each.in_field("Escape")],
    ["the chord again", (each) => void each.chord()],
    ["the idle time", (each) => each.window.run_timers()],
    ["a tab switch", (each) => each.window.fire_tab_select()],
  ];
  for (const [name, end] of enders) {
    const each = armed_world();
    each.chord();
    assert.equal(once_of(each), true, name);
    end(each);
    assert.equal(once_of(each), false, name);
  }
});

test("a walk that ends late leaves the mark of a newer walk, and a newer walk without once shows none", () => {
  const world = armed_world();
  const core = world.core as unknown as { module_once(win: unknown): boolean; key_walk(win: unknown, options: Record<string, unknown>): { end(): void } | undefined };
  const win = vm.runInContext("globalThis", world.window.win.context!);
  world.chord();
  assert.equal(core.module_once(win), true);
  // The chord's walk is still held by the commands feature when another feature starts its own.
  const second = core.key_walk(win, { once: true });
  assert.ok(second);
  world.window.run_timers();
  assert.equal(core.module_once(win), true, "the first walk's timeout cleared the second walk's mark");
  second.end();
  assert.equal(core.module_once(win), false);
  world.chord();
  assert.ok(core.key_walk(win, { group: "g" }));
  assert.equal(core.module_once(win), false, "a walk without once inherited the old mark");
});

test("a reset of the taker ends the one-shot mark, though the walk's own end is never called", () => {
  const resets: [string, (world: ReturnType<typeof armed_world>) => void][] = [
    ["a new tree", (world) => world.firefox.write_state(state({ normal_once_keys: ["<A-o>"], tree: { children: { J: DEFAULT_TREE.children["J"]! } } }))],
  ];
  for (const [name, reset] of resets) {
    const world = armed_world();
    const core = world.core as unknown as { module_once(win: unknown): boolean; key_walk(win: unknown, options: Record<string, unknown>): unknown };
    const win = vm.runInContext("globalThis", world.window.win.context!);
    // The sidebar's way: a walk from the core, held by its own feature, which the taker's reset does not end.
    assert.ok(core.key_walk(win, { once: true }));
    assert.equal(core.module_once(win), true, name);
    reset(world);
    assert.equal(core.module_once(win), false, name);
  }
});

test("only the user's own chord arms: not an untrusted one, not with another feature holding the keys, not with no chord in the state", () => {
  const untrusted = armed_world();
  assert.equal(untrusted.chord({ isTrusted: false }).prevented, false);
  assert.equal(untrusted.in_field("J").prevented, false);
  const held = armed_world();
  vm.runInContext(`Services.desertfox_browser_module.hold_keys(this, "feature")`, (held.window.win as { context: vm.Context }).context);
  assert.equal(held.chord().prevented, false);
  const unbound = armed_world({ normal_once_keys: undefined });
  assert.equal(unbound.chord().prevented, false);
  assert.equal(unbound.in_field("J").prevented, false);
});

test("in insert and ignore mode the one-shot runs one command and the mode stays", () => {
  for (const enter of [["i"], ["<S-Escape>"]]) {
    const { press, window, first } = armed_world();
    for (const key of enter) press(key === "<S-Escape>" ? "Escape" : key, key === "<S-Escape>" ? { shiftKey: true } : {});
    const mode = mode_of(first.browser);
    assert.ok(mode === "insert" || mode === "ignore", String(enter));
    assert.equal(press("o", ONCE_CHORD).prevented, true);
    assert.equal(press("J").prevented, true);
    assert.deepEqual(window.tab_moves, [1]);
    assert.equal(mode_of(first.browser), mode, "the mode stays");
    assert.equal(press("J").prevented, false, "the next key is the mode's again");
  }
});

test("after <A-o> : in a field the keys typed while the line opens go to the line, not into the field", () => {
  const { chord, in_field, core, window, runs } = armed_world();
  assert.ok(DEFAULT_TREE.line_keys?.includes(":"));
  chord();
  in_field(":");
  assert.deepEqual(runs(), [{ keys: ":", count: 0 }]);
  assert.ok(["a", "b"].map((key) => in_field(key)).every((event) => event.prevented));
  assert.equal(core.claim_line_keys(vm.runInContext("globalThis", window.win.context!)).take().join(""), "ab");
  assert.equal(in_field("c").prevented, false, "the line took its text, so the field types again");
});

test("the hint keys act as on the page: where hints cannot run the first one says why", () => {
  const world = armed_world();
  world.core.share_locked_page_rule({ hint_notice: () => "pages_off" });
  world.chord();
  assert.equal(world.in_field("f").prevented, true);
  assert.deepEqual(world.runs(), [{ keys: "f", count: 0 }]);
});

test("after <C-v> the chord goes to the page and arms nothing, in a field and outside one, as on a web page", () => {
  const { press, chord, in_field, window, first } = armed_world();
  press("v", { ctrlKey: true });
  assert.equal(mode_of(first.browser), "pass");
  assert.equal(press("o", ONCE_CHORD).prevented, false, "the chord passed to the page");
  assert.equal(mode_of(first.browser), null, "the passed chord ended pass-next");
  assert.equal(press("J").prevented, true, "J runs as a plain key, not as the one-shot's");
  press("v", { ctrlKey: true });
  assert.equal(chord().prevented, false);
  assert.equal(in_field("J").prevented, false, "the field types J: no one-shot is armed");
  assert.deepEqual(window.tab_moves, [1]);
});

// The window's focus as the core reads it, and the field that had it. Moving it elsewhere stands for a leaf that took the focus away.
function with_focus(world: ReturnType<typeof armed_world>) {
  const doc = world.window.win.document as Record<string, unknown>;
  const field = world.page.field as Record<string, unknown>;
  let focuses = 0;
  Object.assign(field, { isConnected: true, focus: () => void (focuses++, (doc["activeElement"] = field)) });
  doc["activeElement"] = field;
  (world.firefox.Services.focus as { activeWindow: unknown }).activeWindow = vm.runInContext("globalThis", world.window.win.context!);
  const move_away = () => void (doc["activeElement"] = { localName: "button", ownerDocument: world.page.page_document });
  return { focuses: () => focuses, move_away, back_to_field: () => void (doc["activeElement"] = field) };
}
const answer_runs = (firefox: ReturnType<typeof started>["firefox"]) =>
  firefox.extension_writes("desertfox_browser_module_from_extension", ((firefox.read_holder("desertfox_browser_module_from_module") ?? []) as { id?: string; kind?: string }[]).filter((message) => message.kind === "run").map((message) => ({ v: BROWSER_MODULE_PROTOCOL_VERSION, reply_to: message.id, ok: true })));

test("after the one-shot's leaf the focus goes back to the field: at once for a native leaf, at the answer for a forwarded one", () => {
  const world = armed_world();
  const focus = with_focus(world);
  world.chord();
  world.in_field("J");
  focus.move_away();
  world.window.run_timers();
  assert.equal(focus.focuses(), 1, "a native leaf gives the focus back");
  world.chord();
  world.in_field("g");
  world.in_field("t");
  focus.move_away();
  world.window.run_timers();
  assert.equal(focus.focuses(), 1, "a forwarded leaf waits for the answer");
  answer_runs(world.firefox);
  world.window.run_timers();
  assert.equal(focus.focuses(), 2, "the answer gives the focus back");
});

test("a click on a page between the forwarded key and its answer keeps the focus where the user put it", () => {
  const world = armed_world();
  const focus = with_focus(world);
  world.chord();
  world.in_field("g");
  world.in_field("t");
  focus.move_away();
  world.window.fire("mousedown");
  answer_runs(world.firefox);
  world.window.run_timers();
  assert.equal(focus.focuses(), 0, "the late return must not take the focus from the clicked page");
  assert.equal(world.window.listener_count("mousedown"), 0, "the cancelled walk left its listener");
  focus.back_to_field();
  world.chord();
  world.in_field("g");
  world.in_field("t");
  focus.move_away();
  answer_runs(world.firefox);
  world.window.run_timers();
  assert.equal(focus.focuses(), 1, "a later walk is not cancelled by the old click");
  assert.equal(world.window.listener_count("mousedown"), 0, "the finished walk left its listener");
});

test("a click during one walk's wait does not cancel the return of the walk after it", () => {
  const world = armed_world();
  const focus = with_focus(world);
  world.chord();
  world.in_field("g");
  world.in_field("t");
  focus.move_away();
  world.window.fire("mousedown");
  focus.back_to_field();
  world.chord();
  world.in_field("g");
  world.in_field("t");
  focus.move_away();
  answer_runs(world.firefox);
  world.window.run_timers();
  assert.equal(focus.focuses(), 1, "the newer walk gives the focus back");
});

test("a walk whose answer never comes leaves no listener once a newer walk starts, and a failed answer settles it", () => {
  const world = armed_world();
  const focus = with_focus(world);
  world.chord();
  world.in_field("g");
  world.in_field("t");
  assert.equal(world.window.listener_count("mousedown"), 1, "the walk waits for its answer");
  world.chord();
  assert.equal(world.window.listener_count("mousedown"), 0, "a newer walk took over");
  world.in_field("Escape");
  focus.back_to_field();
  world.chord();
  world.in_field("g");
  world.in_field("t");
  const writes = (world.firefox.read_holder("desertfox_browser_module_from_module") ?? []) as { id?: string; kind?: string }[];
  const last_run = writes.filter((message) => message.kind === "run").at(-1);
  world.firefox.extension_writes("desertfox_browser_module_from_extension", [{ v: BROWSER_MODULE_PROTOCOL_VERSION, reply_to: last_run?.id, ok: false, error: "too many calls wait for a reply" }]);
  world.window.run_timers();
  assert.equal(world.window.listener_count("mousedown"), 0, "a failed answer left its listener");
});

test("a click after the walk ended at its leaf and before the answer still cancels the return", () => {
  const world = armed_world();
  const focus = with_focus(world);
  const win = vm.runInContext("globalThis", world.window.win.context!);
  const walk = walk_of(world.core, win, { return_focus_to: world.page.field })!;
  walk.feed(key_event("g"));
  assert.equal(walk.feed(key_event("t")).kind, "ran");
  walk.end();
  focus.move_away();
  world.window.fire("mousedown");
  answer_runs(world.firefox);
  world.window.run_timers();
  assert.equal(focus.focuses(), 0, "the walk stopped listening at its end, before its answer");
  assert.equal(world.window.listener_count("mousedown"), 0);
});

test("a held walk that a newer walk replaced ends at its next key and starts no listener", () => {
  const tree: ScopeTree = { children: { e: { children: { x: "forward", y: "forward" } } } };
  const world = armed_world({ tree });
  with_focus(world);
  const win = vm.runInContext("globalThis", world.window.win.context!);
  const options = { return_focus_to: world.page.field };
  const held = walk_of(world.core, win, { ...options, group: "e" })!;
  held.feed(key_event(" "));
  assert.equal(held.feed(key_event("x")).kind, "ran");
  assert.equal(world.window.listener_count("mousedown"), 1);
  assert.ok(walk_of(world.core, win, options));
  assert.equal(world.window.listener_count("mousedown"), 0, "the newer walk stopped the older one");
  assert.equal(held.feed(key_event("y")).kind, "ended", "the replaced walk sends nothing");
  assert.equal(world.window.listener_count("mousedown"), 0, "the replaced walk listened again");
});

test("a press the page script made is no user input, and a newer one-shot leaves no listener behind", () => {
  const world = armed_world();
  const focus = with_focus(world);
  world.chord();
  world.in_field("g");
  world.in_field("t");
  assert.equal(world.window.listener_count("mousedown"), 1);
  focus.move_away();
  world.window.fire("mousedown", undefined, { isTrusted: false });
  answer_runs(world.firefox);
  world.window.run_timers();
  assert.equal(focus.focuses(), 1, "an untrusted press is no user input");
  world.chord();
  world.in_field("g");
  world.in_field("t");
  world.chord();
  world.in_field("Escape");
  assert.equal(world.window.listener_count("mousedown"), 0, "an ended walk left its listener");
});

test("the focus stays where the leaf put it in a field, and a late answer after a newer one-shot was cancelled moves no focus", () => {
  const world = armed_world();
  const focus = with_focus(world);
  world.chord();
  world.in_field("J");
  (world.window.win.document as Record<string, unknown>)["activeElement"] = { localName: "input", type: "text", ownerDocument: world.page.page_document };
  world.window.run_timers();
  assert.equal(focus.focuses(), 0, "a leaf that focused another field keeps it there");
  focus.back_to_field();
  world.chord();
  world.in_field("g");
  world.in_field("t");
  focus.move_away();
  world.chord();
  world.in_field("Escape");
  answer_runs(world.firefox);
  world.window.run_timers();
  assert.equal(focus.focuses(), 0, "the answer came after a newer one-shot started and was cancelled");
});

test("the answer to a forwarded leaf gives no focus back to a field in a page no longer shown: another tab selected or another document loaded", () => {
  const leaves: [string, (world: ReturnType<typeof armed_world>) => void][] = [
    ["another tab selected", (world) => world.window.select(world.second)],
    ["another document loaded", (world) => void ((world.first.browser as { innerWindowID: number }).innerWindowID = 11)],
  ];
  for (const [name, leave] of leaves) {
    const world = armed_world();
    const focus = with_focus(world);
    world.chord();
    world.in_field("g");
    world.in_field("t");
    focus.move_away();
    // No TabSelect and no key: the one-shot ended at its leaf, so only the page check stops the return.
    leave(world);
    answer_runs(world.firefox);
    world.window.run_timers();
    assert.equal(focus.focuses(), 0, name);
  }
});

test("in a Space hold the late answer to a focus_keys leaf asks for no focus return, though a later leaf's answer does", () => {
  const tree: ScopeTree = { children: { e: { children: { x: "forward", y: "forward" } } } };
  const world = armed_world({ tree, focus_keys: ["e x"] });
  with_focus(world);
  world.chord();
  for (const key of ["e", " ", "x", "y"]) world.in_field(key, {});
  assert.deepEqual(world.runs(), [{ keys: "e x", count: 0 }, { keys: "e y", count: 0 }]);
  const sent = ((world.firefox.read_holder("desertfox_browser_module_from_module") ?? []) as { id?: string; kind?: string }[]).filter((message) => message.kind === "run");
  const answer = (index: number) => world.firefox.extension_writes("desertfox_browser_module_from_extension", [{ v: BROWSER_MODULE_PROTOCOL_VERSION, reply_to: sent[index]!.id, ok: true }]);
  // The hold's idle timer would cancel the walk, so the test counts the focus returns the answers set up rather than running the timers.
  const timers = world.window.timer_count();
  answer(0);
  assert.equal(world.window.timer_count(), timers, "the answer to e x, a focus key, set up a focus return");
  answer(1);
  assert.equal(world.window.timer_count(), timers + 1, "the answer to e y sets up a focus return");
});

test("a line key's hold ends when the tab loads another document, so the new page's field keys are its own", () => {
  const { chord, in_field, core, window, first } = armed_world();
  chord();
  in_field(":");
  assert.equal(in_field("a").prevented, true, "the old document's key goes to the line");
  (first.browser as { innerWindowID: number }).innerWindowID = 11;
  assert.equal(in_field("b").prevented, false, "the new document's field types its key");
  assert.equal(core.claim_line_keys(vm.runInContext("globalThis", window.win.context!)).take().join(""), "", "the hold is over");
});

test("the keymap mode matcher walks the state's popup rows, reports its half-typed keys under the mode and starts again on new rows", () => {
  const popup = [{ keys: ["j"], op: "down" }, { keys: ["g", "g"], op: "first" }, { keys: ["<C-n>"], op: "down" }, { keys: ["x"], op: "fly" }];
  const { firefox, core, window: fake } = started({ written: state({ keymap_modes: { popup } }) });
  const win = vm.runInContext("globalThis", fake.win.context!);
  const modes = (core as unknown as { keymap_modes(): { feed(win: unknown, mode: string, event: FakeEvent): unknown; reset(win: unknown, mode?: string): void } }).keymap_modes();
  const rows = (core as unknown as { keymap_mode_rows(win: unknown, mode: string): readonly { keys: string[]; op: string }[] | undefined }).keymap_mode_rows(win, "popup");
  assert.deepEqual(plain(rows), popup.slice(0, 3), "the row with an unknown op was kept");
  assert.ok(Object.isFrozen(rows) && Object.isFrozen(rows?.[0]));
  const feed = (key: string, patch: Partial<FakeEvent> = {}) => plain(modes.feed(win, "popup", key_event(key, patch)) ?? null);
  assert.deepEqual(feed("j"), { op: "down" });
  assert.deepEqual(feed("n", { ctrlKey: true }), { op: "down" });
  assert.deepEqual(feed("g"), { pending: true });
  assert.deepEqual(plain(core.module_pending(win)), { keys: ["g"], source: "keymap:popup" });
  assert.deepEqual(feed("g"), { op: "first" });
  assert.equal(core.module_pending(win), undefined);
  assert.equal(feed("x"), null, "a key with no row of a known op");
  assert.equal(feed("j", { shiftKey: false, key: "Shift" }), null, "a modifier alone");
  assert.deepEqual(feed("g"), { pending: true });
  modes.reset(win, "other");
  assert.deepEqual(plain(core.module_pending(win)), { keys: ["g"], source: "keymap:popup" }, "a reset of another mode ended this one");
  firefox.write_state(state({ keymap_modes: { popup: [{ keys: ["g", "t"], op: "last" }] } }));
  assert.equal(feed("t"), null, "new rows kept the old walk");
  assert.deepEqual(feed("g"), { pending: true });
  assert.deepEqual(feed("t"), { op: "last" });
  assert.deepEqual(feed("g"), { pending: true });
  modes.reset(win, "popup");
  assert.equal(core.module_pending(win), undefined);
  firefox.write_state(state({ keymap_modes: { popup: [{ keys: ["g"], op: "first" }, { keys: ["g", "g"], op: "first" }] } }));
  assert.equal(feed("g"), null, "a bad table still walks");
  assert.equal((core as unknown as { keymap_mode_rows(win: unknown, mode: string): unknown }).keymap_mode_rows(win, "popup"), undefined);
});

test("the core's copy of the keymap mode validator drops every bad popup table the protocol's drops", () => {
  const { firefox, core, window: fake } = started();
  const win = vm.runInContext("globalThis", fake.win.context!);
  const rows = () => (core as unknown as { keymap_mode_rows(win: unknown, mode: string): unknown }).keymap_mode_rows(win, "popup");
  for (const bad of BAD_POPUP_TABLES) {
    firefox.write_state(state({ keymap_modes: { popup: bad } }));
    assert.equal(rows(), undefined, JSON.stringify(bad));
  }
  firefox.write_state(state({ keymap_modes: { popup: [{ keys: ["j"], op: "down" }] } }));
  assert.ok(rows(), "a good table");
});

test("the core hands out the devtools rows beside the popup rows, and a bad devtools table leaves the popup rows", () => {
  const popup = [{ keys: ["j"], op: "down" }];
  const { firefox, core, window: fake } = started();
  const win = vm.runInContext("globalThis", fake.win.context!);
  const rows = (mode: string) => plain((core as unknown as { keymap_mode_rows(win: unknown, mode: string): unknown }).keymap_mode_rows(win, mode) ?? null);
  const good = [{ keys: ["g", "g"], op: "first" }, { keys: ["/"], op: "search_focus" }];
  firefox.write_state(state({ keymap_modes: { popup, devtools: [...good, { keys: ["x"], op: "activate" }] } }));
  assert.deepEqual([rows("popup"), rows("devtools")], [popup, good]);
  for (const bad of BAD_POPUP_TABLES) {
    firefox.write_state(state({ keymap_modes: { popup, devtools: bad } }));
    assert.deepEqual([rows("popup"), rows("devtools")], [popup, null], JSON.stringify(bad));
  }
});

test("a mode walk whose pending keys another source took starts again, so g then a page key then g is no gg", () => {
  const { core, window: fake, type } = started({ written: state({ keymap_modes: { popup: [{ keys: ["g", "g"], op: "first" }, { keys: ["j"], op: "down" }] } }) });
  const win = vm.runInContext("globalThis", fake.win.context!);
  const modes = (core as unknown as { keymap_modes(): { feed(win: unknown, mode: string, event: FakeEvent): unknown } }).keymap_modes();
  const feed = (key: string) => plain(modes.feed(win, "popup", key_event(key)) ?? null);
  assert.deepEqual(feed("g"), { pending: true });
  (core as unknown as { set_pending_keys(win: unknown, source: string, keys: string[]): boolean }).set_pending_keys(win, "sidebar", ["c"]);
  assert.deepEqual(feed("g"), { pending: true }, "the sidebar's keys left the old walk");
  assert.deepEqual(feed("g"), { op: "first" });
  assert.deepEqual(feed("g"), { pending: true });
  type("g");
  assert.deepEqual(feed("g"), { pending: true }, "the page's g left the old walk");
});

// With the mode features loaded the claims exist, so every key of a locked page is offered to them first. A key no mode takes must leave the taker's own state alone.
test("with the mode claims loaded, the keys typed after a key that opens the line are still held for the line", () => {
  const { type, press, runs, core, window } = started({ with_visual: true });
  const win = vm.runInContext("globalThis", window.win.context!);
  press(":", { shiftKey: true });
  type("a", "b");
  assert.equal(core.claim_line_keys(win).take().join(""), "ab");
  assert.deepEqual(runs(), [{ keys: ":", count: 0 }]);
});

test("with the mode claims loaded, the one-shot chord in insert mode still runs one command of the tree", () => {
  const world = started({ with_visual: true, written: state({ normal_once_keys: ["<A-o>"] }) });
  world.press("i");
  world.press("o", ONCE_CHORD);
  assert.equal(world.press("J").prevented, true);
  assert.deepEqual(world.window.tab_moves, [1]);
});

// Insert mode sequences in a field: `jk` leaves, and the first key is held back from the field until the sequence ends.
const SEQUENCE_TABLE = { insert_keys: [{ keys: ["j", "k"], id: "mode.escape" }, { keys: ["z", "q", "w"], id: "help.whichkey" }, { key: "<Escape>", id: "mode.escape" }], insert_timeout_ms: 1000 };
const held_types = (firefox: ReturnType<typeof started>["firefox"]) => firefox.sent_to_frames.filter(({ name }) => name.endsWith(":held-type")).map(({ data }) => plain(data));
const held_arms = (firefox: ReturnType<typeof started>["firefox"]) => firefox.sent_to_frames.filter(({ name }) => name.endsWith(":held-arm")).map(({ data }) => plain(data));
const sequence_world = (table: Record<string, unknown> = SEQUENCE_TABLE) => {
  const world = started({ written: state(table) });
  return { world, page: page_with_field(world.first.browser) };
};

test("j then k in a field runs mode.escape: neither key reaches the field, the field blurs and nothing is typed", () => {
  const { world, page } = sequence_world();
  const j = world.press("j", page.target);
  assert.deepEqual([j.prevented, j.stopped, page.field.blurs, held_arms(world.firefox)], [true, true, 0, [{ inner: 10 }]], "j is held and the frame script is told which field it belongs to");
  const k = world.press("k", page.target);
  assert.deepEqual([k.prevented, page.field.blurs, held_types(world.firefox)], [true, 1, []]);
  world.window.run_timers();
  assert.deepEqual(held_types(world.firefox), [], "the wait ended with the sequence");
});

test("j then a types ja in one message, with the a as `then` so a refused j cannot lose it, so a page of another process cannot read the a first", () => {
  const { world, page } = sequence_world();
  world.press("j", page.target);
  const a = world.press("a", page.target);
  assert.deepEqual([a.prevented, held_types(world.firefox)], [true, [{ inner: 10, text: "j", then: "a" }]]);
  world.window.run_timers();
  assert.equal(held_types(world.firefox).length, 1, "the key that broke the sequence ended its timer");
});

test("j then Tab types j and leaves the Tab to the page, which is the key a message could not order", () => {
  const { world, page } = sequence_world();
  world.press("j", page.target);
  const tab = world.press("Tab", page.target);
  assert.deepEqual([tab.prevented, held_types(world.firefox)], [false, [{ inner: 10, text: "j" }]]);
});

test("<C-r> then j reads register j and holds nothing: the register name is no sequence key", () => {
  const { world, page } = sequence_world({ ...SEQUENCE_TABLE, insert_keys: [...SEQUENCE_TABLE.insert_keys, { key: "<C-r>", id: "register.paste" }] });
  world.press("r", { ...page.target, ctrlKey: true });
  assert.equal(world.press("j", page.target).prevented, true);
  assert.deepEqual([register_reads(world.firefox).map((read) => (read.args as { name: string }).name), held_arms(world.firefox)], [["j"], []]);
});

test("j, j, k types the first j and then leaves", () => {
  const { world, page } = sequence_world();
  world.press("j", page.target);
  const second = world.press("j", page.target);
  assert.deepEqual([second.prevented, held_types(world.firefox)], [true, [{ inner: 10, text: "j" }]], "the second j breaks the first and is held itself");
  world.press("k", page.target);
  assert.deepEqual([page.field.blurs, held_types(world.firefox).length], [1, 1]);
});

test("a held key types after the timeout, once, and the timeout restarts with each key of a longer sequence", () => {
  const { world, page } = sequence_world();
  world.press("z", page.target);
  world.press("q", page.target);
  world.window.run_timers();
  assert.deepEqual(held_types(world.firefox), [{ inner: 10, text: "zq" }]);
  world.window.run_timers();
  assert.equal(held_types(world.firefox).length, 1, "typed once");
  const w = world.press("w", page.target);
  assert.equal(w.prevented, false, "w alone is no sequence");
});

test("with timeout off the held key waits for the next key and no timer runs", () => {
  const { world, page } = sequence_world({ insert_keys: SEQUENCE_TABLE.insert_keys });
  const before = world.window.timer_count();
  world.press("j", page.target);
  assert.equal(world.window.timer_count(), before);
  world.window.run_timers();
  assert.deepEqual(held_types(world.firefox), []);
  world.press("k", page.target);
  assert.equal(page.field.blurs, 1);
});

test("Backspace drops the last held key: z q Backspace j types z, and Backspace of the only held key leaves nothing held", () => {
  const { world, page } = sequence_world();
  world.press("z", page.target);
  world.press("q", page.target);
  assert.equal(world.press("Backspace", page.target).prevented, true);
  world.press("j", page.target);
  assert.deepEqual(held_types(world.firefox), [{ inner: 10, text: "z" }], "z, then j broke it: only z was left");
  const alone = sequence_world();
  alone.world.press("j", alone.page.target);
  assert.equal(alone.world.press("Backspace", alone.page.target).prevented, true);
  alone.world.window.run_timers();
  const k = alone.world.press("k", alone.page.target);
  assert.deepEqual([k.prevented, alone.page.field.blurs, held_types(alone.world.firefox)], [false, 0, []], "nothing is held after it");
});

test("space breaks a sequence and types its held keys, and a named key or a chord in it types nothing", () => {
  const { world, page } = sequence_world();
  world.press("j", page.target);
  const space = world.press(" ", page.target);
  assert.deepEqual([space.prevented, held_types(world.firefox)], [true, [{ inner: 10, text: "j", then: " " }]]);
  const named = sequence_world({ insert_keys: [{ keys: ["<F5>", "k"], id: "mode.escape" }], insert_timeout_ms: 1000 });
  named.world.press("F5", named.page.target);
  named.world.window.run_timers();
  assert.deepEqual(held_types(named.world.firefox), [], "a held function key has no text");
});

test("Escape while keys are held types them first and then leaves", () => {
  const { world, page } = sequence_world();
  world.press("j", page.target);
  const escape = world.press("Escape", page.target);
  assert.deepEqual([escape.prevented, page.field.blurs, held_types(world.firefox)], [true, 1, [{ inner: 10, text: "j" }]]);
});

// A field that loses the focus without a key has no event the module sees. The frame script types only into the field it armed (page_keys.test.ts), so the timer is harmless there.
test("a held key is dropped, never typed, when the tab changes, the window loses the focus, the page loads or a mode starts", async () => {
  const cases: [string, (each: ReturnType<typeof sequence_world>) => unknown][] = [
    ["a tab switch", ({ world }) => world.window.fire_tab_select()],
    ["leaving the window", ({ world }) => world.window.fire("deactivate")],
    ["a page load", ({ world }) => void (world.first.browser.innerWindowID = 11)],
    ["a mode change", ({ world }) => (world.core as unknown as { run_command(id: string, args: unknown, context: unknown): unknown }).run_command("mode.set", { mode: "ignore" }, { window: vm.runInContext("this", (world.window.win as { context: vm.Context }).context), browser: world.first.browser, tab: world.first.tab, repeat: false, instant: true })],
  ];
  for (const [what, change] of cases) {
    const each = sequence_world();
    assert.equal(each.world.press("j", each.page.target).prevented, true, `${what}: j is held`);
    await change(each); if (what === "a mode change") assert.equal(mode_of(each.world.first.browser), "ignore");
    each.world.window.run_timers();
    assert.deepEqual(held_types(each.world.firefox), [], `${what}: the timer types nothing`);
  }
});

test("after the focus moved, the next k is no sequence: it neither leaves nor drags the old j along", () => {
  const { world, page } = sequence_world();
  assert.equal(world.press("j", page.target).prevented, true, "j is held");
  const other = in_process_field(world.first.browser);
  const k = world.press("k", other.target);
  assert.deepEqual([k.prevented, other.field.blurs, page.field.blurs, held_types(world.firefox)], [false, 0, 0, []]);
});

test("a key outside a field ends the hold, and the held key is not typed there", () => {
  const { world, page } = sequence_world();
  assert.equal(world.press("j", page.target).prevented, true, "j is held");
  page.page_document.activeElement = undefined;
  world.press("x", { target: world.first.browser, originalTarget: world.first.browser });
  world.window.run_timers();
  assert.deepEqual(held_types(world.firefox), []);
});

test("a held key is not typed into another tab's page after a switch and back: the hold died with the switch", () => {
  const { world, page } = sequence_world();
  assert.equal(world.press("j", page.target).prevented, true, "j is held");
  world.on_tab(world.second);
  world.window.fire_tab_select();
  world.on_tab(world.first);
  world.window.fire_tab_select();
  world.window.run_timers();
  const k = world.press("k", page.target);
  assert.deepEqual([k.prevented, page.field.blurs, held_types(world.firefox)], [false, 0, []]);
});

test("in manual insert mode, a sequence leaves insert mode and the field, and a sequence key outside a field is the page's", () => {
  const world = started({ written: state(SEQUENCE_TABLE) });
  world.press("i");
  assert.equal(mode_of(world.first.browser), "insert");
  const page = page_with_field(world.first.browser);
  world.press("j", page.target);
  world.press("k", page.target);
  assert.deepEqual([mode_of(world.first.browser), page.field.blurs], [null, 1]);
  world.press("i");
  const outside = world.press("j", { target: world.first.browser, originalTarget: world.first.browser });
  assert.equal(outside.prevented, false, "with no field only the leave keys act");
});

test("sequences are off with no sequence rows: j is the field's own key, as before", () => {
  const { world, page } = sequence_world({ insert_keys: [{ key: "<Escape>", id: "mode.escape" }] });
  assert.deepEqual([world.press("j", page.target).prevented, world.press("k", page.target).prevented, held_arms(world.firefox)], [false, false, []]);
});

test("a sequence whose command cannot run here types its keys: the leave of a field that keeps its focus", () => {
  const { world, page } = sequence_world();
  world.press("j", page.target);
  // A field in a subdialog keeps its Escape, so the blur refuses.
  (page.page_document.defaultView as { browsingContext: { parent: unknown } }).browsingContext.parent = {};
  const k = world.press("k", page.target);
  assert.deepEqual([k.prevented, held_types(world.firefox)], [false, [{ inner: 10, text: "j" }]]);
});
