// The DevTools tool keys (gt, gT) and tab keys (J, K), and the prefix hold under them (browser_module/desertfox-devtools.js), against a small stand-in for a docked toolbox.
import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import * as protocol from "../../src/shared/browser_module_protocol.ts";
import { BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY } from "../../src/shared/config/storage_keys.ts";
import type { Node } from "./chrome_dom.ts";
import { toolbox_in } from "./devtools_toolbox.ts";
import type { Element } from "./devtools_toolbox.ts";
import { COMMANDS_FILE, create_firefox, key_event, source_of } from "./fake_firefox.ts";
import type { FakeEvent } from "./fake_firefox.ts";

const settle = () => new Promise((resolve) => setImmediate(resolve));
const STATE = { v: 1, enabled: true, keys: [{ key: "J", id: "tab.next", args: {} }, { key: "K", id: "tab.prev", args: {} }], tabs: {} };
const TABLE = [...protocol.DEVTOOLS_TREE_KEYS, ...protocol.DEVTOOLS_FLAGGED_KEYS.flatMap(({ keys }) => keys)];

// `with_walk` loads the commands feature, which hands out the one-shot walk (`key_walk`).
function started({ table = TABLE as unknown, written = STATE as unknown, with_walk = false } = {}) {
  const firefox = create_firefox(with_walk ? { extra_files: { [COMMANDS_FILE]: source_of(COMMANDS_FILE) } } : {});
  firefox.start_extension();
  const window = firefox.make_window();
  window.load();
  const first = window.add_tab();
  const second = window.add_tab();
  firefox.write_state(written);
  const dom = toolbox_in(window.win);
  const tree = dom.element("div");
  let sent = 0;
  const push = async (keys: unknown) => {
    firefox.extension_writes(BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY, [{ v: 1, id: `t${sent++}`, kind: "devtools.keys", args: { keys }, sent_at: Date.now() }]);
    await settle();
  };
  if (table !== null) void push(table);
  const press = (key: string, patch = {}, target: Node = tree) => window.press(key_event(key, { target, originalTarget: target, ...patch })).prevented;
  const chords = (target: Element = tree) => target.dispatched.map(({ key, code, keyCode, ctrlKey }) => `${ctrlKey ? "C-" : ""}${key} ${code} ${keyCode}`);
  return { firefox, window, dom, tree, press, push, chords, first, second };
}

const NEXT = "C-] BracketRight 221";
const PREV = "C-[ BracketLeft 219";

test("the hello says devtools_tools: the devtools part runs, so the extension may push the tool and tab rows", async () => {
  const { firefox } = started();
  await settle();
  assert.equal(((firefox.hello() as { off?: string[] }).off ?? []).includes("devtools"), false);
});

test("gt sends Ctrl+] and gT sends Ctrl+[ once to the focused element, and each key of the pair stops there", async () => {
  const { press, chords, tree } = started();
  await settle();
  assert.equal(press("g"), true);
  assert.equal(press("t"), true);
  assert.equal(press("g"), true);
  assert.equal(press("T", { shiftKey: true }), true);
  assert.deepEqual(chords(), [NEXT, PREV]);
  assert.equal(press("t"), false, "t with no g before it is DevTools'");
  assert.equal(press("T", { shiftKey: true }), false);
  assert.equal(tree.dispatched.length, 2);
});

test("a key after g that is no t or T ends the hold and goes on to its own row: g j moves the tree, and a later t is DevTools'", async () => {
  const { press, chords } = started();
  await settle();
  press("g");
  assert.equal(press("j"), true);
  assert.equal(press("t"), false);
  assert.deepEqual(chords(), ["ArrowDown ArrowDown 40"]);
  press("g");
  assert.equal(press("x"), false, "a key with no row ends the hold and passes");
  assert.equal(press("t"), false);
  press("g");
  press("g");
  assert.equal(press("t"), true, "a second g starts the hold again");
  assert.deepEqual(chords(), ["ArrowDown ArrowDown 40", NEXT]);
});

test("a modifier on the second key ends the hold and sends nothing: Ctrl+t, Alt+T, Meta+t", async () => {
  const { press, chords } = started();
  await settle();
  for (const patch of [{ ctrlKey: true }, { altKey: true }, { metaKey: true }]) {
    press("g");
    assert.equal(press("t", patch), false, JSON.stringify(patch));
    assert.equal(press("t"), false, "the hold ended");
  }
  assert.deepEqual(chords(), []);
});

test("g in an editable field or a frame of another process passes, and a t after it is no tool key", async () => {
  const { press, dom, chords } = started();
  await settle();
  const input = dom.element("input");
  const frame = dom.element("iframe");
  for (const target of [input, frame]) {
    assert.equal(press("g", {}, target), false, target.localName);
    assert.equal(press("t", {}, target), false, target.localName);
    assert.deepEqual(chords(target), []);
  }
});

test("the hold ends on a blur of the element, a click in the window, a page hide, a new hello, the pref off and its time", async () => {
  const ends: Record<string, (env: ReturnType<typeof started>) => void | Promise<void>> = {
    "a blur": ({ dom, tree }) => {
      tree.focus();
      dom.doc.focus_on(null);
    },
    "a click": ({ window }) => void window.fire("mousedown"),
    "a page hide": ({ dom }) => void dom.view.fire("pagehide", { target: dom.view }),
    "a new hello": async ({ firefox }) => {
      firefox.start_extension();
      await settle();
    },
    "the pref off": ({ firefox }) => firefox.set_pref(false),
    "its time": ({ window }) => window.run_timers(),
  };
  for (const [name, end] of Object.entries(ends)) {
    const env = started();
    await settle();
    env.tree.focus();
    assert.equal(env.press("g"), true, name);
    await end(env);
    assert.equal(env.press("t"), false, `t after ${name}`);
    assert.deepEqual(env.chords(), [], name);
  }
});

type PendingCore = { module_pending(win: unknown): unknown };
// The core runs in its own realm, so the answer is copied into this one to compare.
const pending_of = (env: ReturnType<typeof started>) => {
  const answer = (env.firefox.Services.desertfox_browser_module as PendingCore).module_pending(vm.runInContext("globalThis", env.window.win.context!));
  return answer === undefined ? undefined : JSON.parse(JSON.stringify(answer));
};

test("g lists its second keys in the which-key panel of the devtools set while it holds, and every end clears them", async () => {
  const ends: Record<string, (env: ReturnType<typeof started>) => void | Promise<void>> = {
    "t": ({ press }) => void press("t"),
    "T": ({ press }) => void press("T", { shiftKey: true }),
    "a key with a row": ({ press }) => void press("j"),
    "a key with no row": ({ press }) => void press("x"),
    "a modifier": ({ press }) => void press("t", { ctrlKey: true }),
    "another element": ({ press, dom }) => void press("t", {}, dom.element("div")),
    "a blur": ({ dom, tree }) => {
      tree.focus();
      dom.doc.focus_on(null);
    },
    "a click": ({ window }) => void window.fire("mousedown"),
    "a page hide": ({ dom }) => void dom.view.fire("pagehide", { target: dom.view }),
    "a new hello": async ({ firefox }) => {
      firefox.start_extension();
      await settle();
    },
    "the pref off": ({ firefox }) => firefox.set_pref(false),
    "its time": ({ window }) => window.run_timers(),
  };
  for (const with_walk of [false, true]) {
    for (const [name, end] of Object.entries(ends)) {
      const env = started({ with_walk });
      await settle();
      env.tree.focus();
      assert.equal(env.press("g"), true, name);
      assert.deepEqual(pending_of(env), { keys: ["g"], source: "devtools", held: true }, `g, ${name}`);
      await end(env);
      assert.equal(pending_of(env), undefined, `after ${name}, with the walk ${with_walk}`);
    }
  }
});

test("a second g restarts the hold with the keys still set, and the module going off clears them", async () => {
  const env = started();
  await settle();
  env.press("g");
  env.press("g");
  assert.deepEqual(pending_of(env), { keys: ["g"], source: "devtools", held: true });
  env.press("t");
  assert.equal(pending_of(env), undefined);
  env.press("g");
  env.firefox.write_state({ ...STATE, enabled: false });
  await settle();
  assert.equal(pending_of(env), undefined);
});

test("e sets no pending keys, so the devtools set lists only the g group", async () => {
  const env = started({ written: { ...STATE, pane_groups: ["e"] } });
  await settle();
  env.press("e");
  assert.equal(pending_of(env), undefined);
});

test("Escape after g ends the hold, clears the panel keys and stays out of DevTools, and sends no chord", async () => {
  const env = started();
  await settle();
  assert.equal(env.press("g"), true);
  assert.equal(env.press("Escape"), true);
  assert.equal(pending_of(env), undefined);
  assert.equal(env.press("t"), false, "the hold ended");
  assert.deepEqual(env.chords(), []);
});

test("the hold keeps no timer once it ended", async () => {
  const { press, window } = started();
  await settle();
  press("g");
  assert.equal(window.timer_count(), 1);
  press("t");
  assert.equal(window.timer_count(), 0);
});

test("a g in another element does not complete in this one", async () => {
  const { press, dom, chords, tree } = started();
  await settle();
  const other = dom.element("div");
  press("g", {}, other);
  assert.equal(press("t", {}, tree), false);
  assert.deepEqual(chords(), []);
});

test("J and K switch browser tabs from DevTools, and a held g does not eat them", async () => {
  const { press, window } = started();
  await settle();
  assert.equal(press("J"), true);
  assert.equal(press("K"), true);
  press("g");
  assert.equal(press("J"), true);
  assert.deepEqual(window.tab_moves, [1, -1, 1]);
});

test("J and K in a field or with a modifier stay DevTools'", async () => {
  const { press, dom, window } = started();
  await settle();
  assert.equal(press("J", {}, dom.element("input")), false);
  assert.equal(press("J", { ctrlKey: true }), false);
  assert.deepEqual(window.tab_moves, []);
});

test("a table without the rows, as from an older extension, takes none of these keys", async () => {
  const { press, chords, window } = started({ table: protocol.DEVTOOLS_TREE_KEYS });
  await settle();
  press("g");
  assert.equal(press("t"), false);
  assert.equal(press("J"), false);
  assert.deepEqual(chords(), []);
  assert.deepEqual(window.tab_moves, []);
});

test("the Ctrl+] the module sends comes back to the core and passes: no row takes a Ctrl chord", async () => {
  const { press } = started();
  await settle();
  assert.equal(press("]", { ctrlKey: true, isTrusted: true }), false);
  assert.equal(press("[", { ctrlKey: true, isTrusted: true }), false);
});

test("J and K in a DevTools window act on the newest browser window, and not on a private window the module may not touch", async () => {
  const { firefox } = started();
  const devtools_window = firefox.make_window({ devtools_window: true });
  devtools_window.open();
  const normal = firefox.make_window();
  normal.load();
  normal.add_tab();
  const private_window = firefox.make_window({ private_window: true });
  private_window.load();
  private_window.add_tab();
  firefox.write_state(STATE);
  await settle();
  const target = devtools_window.devtools_document().element("div");
  const in_devtools_window = (key: string) => devtools_window.press(key_event(key, { target, originalTarget: target })).prevented;
  firefox.most_recent_window = normal.win;
  assert.equal(in_devtools_window("J"), true);
  assert.equal(in_devtools_window("K"), true);
  assert.deepEqual(normal.tab_moves, [1, -1]);
  firefox.most_recent_window = private_window.win;
  assert.equal(in_devtools_window("J"), false, "no private access: the key stays DevTools'");
  assert.deepEqual(private_window.tab_moves, []);
  firefox.most_recent_window = null;
  assert.equal(in_devtools_window("J"), false);
});

const E_STATE = { ...STATE, tree: { children: { e: { children: { H: "forward", L: "forward", J: "forward", S: { native: "scroll.to", args: { percent: 0, axis: "y" } } } }, g: { children: { t: "forward" } } } } };
const E_SIDE = { shiftKey: true };

function runs_of(firefox: ReturnType<typeof create_firefox>) {
  const sent = (firefox.read_holder("desertfox_browser_module_from_module") ?? []) as { kind?: string; args?: unknown }[];
  return JSON.parse(JSON.stringify(sent.filter((message) => message.kind === "run").map((message) => message.args)));
}

test("e then H, L or J sends the keys to the extension and adds no hello flag or table row", async () => {
  const { firefox, press } = started({ written: E_STATE });
  await settle();
  assert.equal(protocol.DEVTOOLS_FLAGGED_KEYS.flatMap(({ keys }) => keys).concat(protocol.DEVTOOLS_TREE_KEYS).some(({ key }) => key === "e"), false);
  for (const second of ["H", "L", "J"]) {
    assert.equal(press("e", {}), true);
    assert.equal(press(second, E_SIDE), true, second);
  }
  assert.deepEqual(runs_of(firefox), [{ keys: "e H", count: 0 }, { keys: "e L", count: 0 }, { keys: "e J", count: 0 }]);
});

test("e ends on an unknown key, a native leaf, a modifier, a blur and its time, and sends nothing then", async () => {
  const ends: Record<string, (env: ReturnType<typeof started>) => boolean> = {
    "an unknown key": ({ press }) => press("x"),
    "a key that is no leaf to forward": ({ press }) => press("S", E_SIDE),
    "a modifier": ({ press }) => press("H", { shiftKey: true, ctrlKey: true }),
    "a blur": ({ dom, tree }) => (tree.focus(), dom.doc.focus_on(null), false),
    "its time": ({ window }) => (window.run_timers(), false),
  };
  for (const [name, end] of Object.entries(ends)) {
    const env = started({ written: E_STATE });
    await settle();
    env.tree.focus();
    assert.equal(env.press("e", {}), true, name);
    assert.equal(end(env), false, name);
    assert.equal(env.press("H", E_SIDE), false, `H after ${name}`);
    assert.deepEqual(runs_of(env.firefox), [], name);
  }
});

test("Escape after e ends the hold and stays out of DevTools, and sends nothing", async () => {
  const { firefox, press } = started({ written: E_STATE });
  await settle();
  assert.equal(press("e", {}), true);
  assert.equal(press("Escape"), true);
  assert.equal(press("H", E_SIDE), false);
  assert.deepEqual(runs_of(firefox), []);
});

test("e in a field or a frame, with no pushed table, no e group or the pref off passes, and a held e never outlives them", async () => {
  const field = started({ written: E_STATE });
  await settle();
  for (const target of [field.dom.element("input"), field.dom.element("iframe")]) {
    assert.equal(field.press("e", {}, target), false, target.localName);
    assert.equal(field.press("H", E_SIDE, target), false, target.localName);
  }
  const no_table = started({ written: E_STATE, table: null });
  await settle();
  assert.equal(no_table.press("e", {}), false);
  const no_group = started();
  await settle();
  assert.equal(no_group.press("e", {}), false);
  assert.equal(no_group.press("H", E_SIDE), false);
  assert.deepEqual(runs_of(no_group.firefox), []);
  const off = started({ written: E_STATE });
  await settle();
  off.press("e", {});
  off.firefox.set_pref(false);
  assert.equal(off.press("H", E_SIDE), false);
  assert.deepEqual(runs_of(off.firefox), []);
});

const remapped_state = (group: string, extra: Record<string, unknown> = {}) => ({ ...STATE, pane_groups: [group], tree: { children: { [group]: { children: { H: "forward", J: "forward" } }, e: { children: { H: "forward" } } } }, ...extra });

test("a partial move leaves both keys as groups", async () => {
  const { firefox, press } = started({ written: { ...remapped_state("Q"), pane_groups: ["e", "Q"] } });
  await settle();
  assert.equal(press("Q", E_SIDE), true);
  assert.equal(press("J", E_SIDE), true);
  assert.equal(press("e", {}), true);
  assert.equal(press("H", E_SIDE), true);
  assert.deepEqual(runs_of(firefox), [{ keys: "Q J", count: 0 }, { keys: "e H", count: 0 }]);
});

test("a remapped pane group key starts the group, and the old e is no longer the group", async () => {
  const { firefox, press } = started({ written: remapped_state("Q") });
  await settle();
  assert.equal(press("Q", E_SIDE), true);
  assert.equal(press("J", E_SIDE), true);
  assert.deepEqual(runs_of(firefox), [{ keys: "Q J", count: 0 }]);
  assert.equal(press("e", {}), false);
});

test("a state with no pane_groups keeps e, and a table row on the remapped key wins over the group", async () => {
  const plain = started({ written: E_STATE });
  await settle();
  assert.equal(plain.press("e", {}), true);
  const row_key = protocol.DEVTOOLS_TREE_KEYS[0]!.key;
  const clash = started({ written: remapped_state(row_key) });
  await settle();
  clash.press(row_key, E_SIDE);
  clash.press("H", E_SIDE);
  assert.equal(runs_of(clash.firefox).some((run: { keys: string }) => run.keys === `${row_key} H`), false);
});

test("e starts in a DevTools window of its own, which has no tab browser, and sends the same group keys", async () => {
  const { window, press, firefox } = started({ written: E_STATE });
  await settle();
  (window.win as { gBrowser?: unknown }).gBrowser = undefined;
  assert.equal(press("e", {}), true);
  assert.equal(press("J", E_SIDE), true);
  assert.deepEqual(runs_of(firefox), [{ keys: "e J", count: 0 }]);
});

test("a line key in the pane group of a DevTools window holds the keys typed behind it, and another key of the group holds nothing", async () => {
  const tree = { children: { e: { children: { J: "forward", o: "forward" } } }, line_keys: ["e o"] };
  for (const [key, holds] of [["o", true], ["J", false]] as const) {
    const { window, press, firefox } = started({ written: { ...STATE, tree }, with_walk: true });
    await settle();
    (window.win as { gBrowser?: unknown }).gBrowser = undefined;
    press("e", {});
    assert.equal(press(key, key === "J" ? E_SIDE : {}), true);
    assert.equal(press("q"), holds, `q behind e ${key}`);
    assert.deepEqual(runs_of(firefox), [{ keys: `e ${key}`, count: 0 }]);
    if (!holds) continue;
    const win = vm.runInContext("globalThis", window.win.context!);
    assert.deepEqual(JSON.parse(JSON.stringify((firefox.Services.desertfox_browser_module as { claim_line_keys(win: unknown): { take(): string[] } }).claim_line_keys(win).take())), ["q"]);
  }
});

test("toolbox_place names a docked toolbox even under its own about:devtools-toolbox document, and a toolbox tab and the page apart", async () => {
  const { firefox, window, dom, tree } = started();
  await settle();
  const core = firefox.Services.desertfox_browser_module as { toolbox_place(win: unknown, element: unknown): string | undefined };
  Object.assign(dom.doc, { nodePrincipal: { isSystemPrincipal: true } });
  assert.equal(core.toolbox_place(window.win, tree), "docked");
  // The same document with no docking frame above it is a toolbox opened as a tab.
  (dom.view as { browsingContext: unknown }).browsingContext = { embedderElement: { classList: { contains: () => false }, ownerDocument: window.win.document } };
  assert.equal(core.toolbox_place(window.win, tree), "tab");
  assert.equal(core.toolbox_place(window.win, { ownerDocument: window.win.document }), undefined);
});

// ---- The one-shot walk from DevTools: <A-o> and the pane group key, with a tab browser, docked or in a toolbox tab.

const ONCE_TREE = { children: { J: { native: "tab.next", args: {} }, g: { children: { t: "forward" } }, e: { children: { H: "forward", L: "forward", S: { native: "scroll.to", args: { percent: 0, axis: "y" } } } }, ":": "forward" }, line_keys: [":"] };
const ONCE_STATE = { ...STATE, normal_once_keys: ["<A-o>"], tree: ONCE_TREE };
const CHORD = { altKey: true };

function walk_world(written: unknown = ONCE_STATE) {
  const env = started({ written, with_walk: true });
  const key = (name: string, patch: Partial<FakeEvent> = {}, target: Node = env.tree) => env.window.press(key_event(name, { target, originalTarget: target, ...patch }));
  const core = env.firefox.Services.desertfox_browser_module as { watch_root_list(fn: (win: unknown, shown: boolean) => boolean): void; module_pending(win: unknown): unknown; claim_line_keys(win: unknown): { take(): string[] }; take_cancelled_line(win: unknown): boolean; keys_held_by(win: unknown): unknown };
  const root_lists: boolean[] = [];
  core.watch_root_list((_win, shown) => (root_lists.push(shown), true));
  const global = vm.runInContext("globalThis", (env.window.win as { context: vm.Context }).context);
  return { ...env, key, core, root_lists, global, runs: () => runs_of(env.firefox) };
}

test("<A-o> in DevTools runs one sequence of the page's tree: a count and two keys, a native leaf, and the next key is DevTools' again", async () => {
  const world = walk_world();
  await settle();
  const armed = world.key("o", CHORD);
  // The keydown goes on with its default prevented: the Firefox shortcut does not fire, and the menu bar sees a key after Alt.
  assert.deepEqual([armed.prevented, armed.stopped], [true, false]);
  assert.deepEqual(world.root_lists, [true], "the root list shows at once");
  assert.equal(world.core.keys_held_by(world.global), "devtools_once");
  assert.ok(["3", "g"].every((name) => world.key(name).prevented));
  assert.deepEqual(JSON.parse(JSON.stringify(world.core.module_pending(world.global))), { keys: ["g"], count: 3 });
  assert.equal(world.key("t").prevented, true);
  assert.deepEqual(world.runs(), [{ keys: "g t", count: 3 }]);
  assert.equal(world.key("t").prevented, false, "the one-shot is spent, so t is DevTools' again");
  assert.equal(world.core.keys_held_by(world.global), undefined);
  world.key("o", CHORD);
  assert.equal(world.key("J").prevented, true);
  assert.deepEqual(world.window.tab_moves, [1]);
});

test("Escape and the chord again end the DevTools one-shot and run nothing, and the chord's auto-repeat ends nothing", async () => {
  const world = walk_world();
  await settle();
  world.key("o", CHORD);
  assert.equal(world.key("Escape").prevented, true, "Escape stays out of DevTools");
  assert.equal(world.key("t").prevented, false);
  world.key("o", CHORD);
  const again = world.key("o", CHORD);
  assert.deepEqual([again.prevented, again.stopped], [true, false]);
  assert.equal(world.key("t").prevented, false);
  world.key("o", CHORD);
  world.key("o", { ...CHORD, repeat: true });
  world.key("g");
  world.key("t");
  assert.deepEqual(world.runs(), [{ keys: "g t", count: 0 }]);
  assert.equal(world.key("o", { ...CHORD, repeat: true }).prevented, false, "a repeat arms nothing");
});

test("the DevTools one-shot ends after its idle time, on a click, a blur of the window, a tab switch, a page hide, a new hello and the module off", async () => {
  const enders: [string, (world: ReturnType<typeof walk_world>) => void][] = [
    ["the idle time", (world) => world.window.run_timers()],
    ["a click", (world) => world.window.fire("mousedown")],
    ["a blur of the window", (world) => world.window.fire("deactivate")],
    ["a tab switch", (world) => world.window.fire_tab_select()],
    ["a page hide", (world) => world.dom.view.fire("pagehide", {})],
    ["a new hello", (world) => world.firefox.ready_again()],
    ["the module off", (world) => world.firefox.write_state({ ...ONCE_STATE, enabled: false })],
  ];
  for (const [name, end] of enders) {
    const world = walk_world();
    await settle();
    world.key("o", CHORD);
    world.key("g");
    end(world);
    await settle();
    world.key("t");
    assert.deepEqual(world.runs(), [], name);
    assert.equal(world.core.keys_held_by(world.global), undefined, name);
  }
});

test("the DevTools one-shot's idle time waits while the which-key panel is on screen, and starts over when the panel goes", async () => {
  const world = walk_world();
  await settle();
  const children: { className: string }[] = [];
  Object.assign((world.window.win.document as { documentElement: object }).documentElement, { children });
  world.key("o", CHORD);
  world.key("g");
  children.push({ className: "desertfox-whichkey-host" });
  for (let turn = 0; turn < 5; turn++) {
    world.window.run_timers();
    assert.equal(world.core.keys_held_by(world.global), "devtools_once", "the panel is up, so the walk waits");
  }
  children.length = 0;
  world.window.run_timers();
  assert.equal(world.core.keys_held_by(world.global), "devtools_once", "the panel just went: the idle time starts over");
  world.window.run_timers();
  assert.equal(world.core.keys_held_by(world.global), undefined, "no panel, so the idle time ended it");
});

test("the one-shot walk marks the window once for <A-o> only, not for the e group, and clears it when the command runs or the wait ends", async () => {
  const world = walk_world();
  await settle();
  const once = () => (world.core as unknown as { module_once(win: unknown): boolean }).module_once(world.global);
  world.key("o", CHORD);
  assert.equal(once(), true);
  world.key("J");
  assert.equal(once(), false, "the command ran");
  world.key("o", CHORD);
  world.window.fire_tab_select();
  assert.equal(once(), false, "a tab switch ended it");
  world.key("e");
  assert.equal(world.core.keys_held_by(world.global), "devtools_once");
  assert.equal(once(), false, "the e group walk is no one-shot prefix");
});

test("a key the tree lacks after <A-o> goes out as a refusal outside a field, and from the console input it goes nowhere", async () => {
  const world = walk_world();
  await settle();
  world.key("o", CHORD);
  assert.equal(world.key("q").prevented, true);
  assert.deepEqual(world.runs(), [{ keys: "q", count: 0 }]);
  const input = world.dom.element("input");
  assert.equal(world.key("o", CHORD, input).prevented, true, "the chord arms in a field");
  assert.equal(world.key("q", {}, input).prevented, true, "the key is not typed into the field");
  assert.deepEqual(world.runs(), [{ keys: "q", count: 0 }], "the typed character never reaches the extension");
  assert.equal(world.key("q", {}, input).prevented, false);
  world.key("o", CHORD, input);
  assert.equal(world.key("J", {}, input).prevented, true, "a leaf runs from a field");
  assert.deepEqual(world.window.tab_moves, [1]);
});

test("<A-o> arms nothing on a frame of another process, in a DevTools window, with another feature holding the keys, untrusted or with no chord in the state", async () => {
  const frame = walk_world();
  await settle();
  assert.equal(frame.key("o", CHORD, frame.dom.element("iframe")).prevented, false);
  assert.equal(frame.core.keys_held_by(frame.global), undefined);
  const lone = walk_world();
  await settle();
  (lone.window.win as { gBrowser?: unknown }).gBrowser = undefined;
  assert.equal(lone.key("o", CHORD).prevented, false);
  const held = walk_world();
  await settle();
  vm.runInContext(`Services.desertfox_browser_module.hold_keys(this, "feature")`, (held.window.win as { context: vm.Context }).context);
  assert.equal(held.key("o", CHORD).prevented, false);
  const untrusted = walk_world();
  await settle();
  assert.equal(untrusted.key("o", { ...CHORD, isTrusted: false }).prevented, false);
  const unbound = walk_world({ ...ONCE_STATE, normal_once_keys: undefined });
  await settle();
  assert.equal(unbound.key("o", CHORD).prevented, false);
  assert.equal(unbound.key("g").prevented, true, "g is the tool prefix row");
  assert.deepEqual(unbound.runs(), []);
});

test("after <A-o> : in DevTools the keys typed while the line opens go to the line", async () => {
  const world = walk_world();
  await settle();
  world.key("o", CHORD);
  world.key(":", { shiftKey: true });
  assert.deepEqual(world.runs(), [{ keys: ":", count: 0 }]);
  assert.ok(["a", "b"].every((name) => world.key(name).prevented));
  assert.equal(world.core.claim_line_keys(world.global).take().join(""), "ab");
});

test("after <A-o> : in DevTools Escape cancels the line on its way", async () => {
  const world = walk_world();
  await settle();
  world.key("o", CHORD);
  world.key(":", { shiftKey: true });
  assert.ok(world.key("Escape").prevented);
  assert.equal(world.core.take_cancelled_line(world.global), true);
  assert.equal(world.core.keys_held_by(world.global), undefined);
});

test("e in docked DevTools starts the walk inside the group: e H forwards, e S runs the module's own leaf, e<Space> holds the group, and a key it lacks is refused", async () => {
  const world = walk_world();
  await settle();
  world.key("e", {});
  assert.deepEqual(world.root_lists, [], "a group shows its panel, not the root list");
  assert.deepEqual(JSON.parse(JSON.stringify(world.core.module_pending(world.global))), { keys: ["e"] });
  world.key("H", E_SIDE);
  world.key("e", {});
  assert.equal(world.key("S", E_SIDE).prevented, true, "a native leaf of the group runs");
  assert.deepEqual(world.runs(), [{ keys: "e H", count: 0 }]);
  world.key("e", {});
  for (const name of [" ", "H", "L"]) assert.equal(world.key(name, name === " " ? {} : E_SIDE).prevented, true, name);
  assert.deepEqual(JSON.parse(JSON.stringify(world.core.module_pending(world.global))), { keys: ["e"], held: true });
  world.key("Escape");
  world.key("e", {});
  assert.equal(world.key("x").prevented, true);
  assert.deepEqual(world.runs(), [{ keys: "e H", count: 0 }, { keys: "e H", count: 0 }, { keys: "e L", count: 0 }, { keys: "e x", count: 0 }]);
  assert.equal(world.key("x").prevented, false);
});

test("after a DevTools one-shot leaf the focus goes back to the DevTools element, unless the tab of the docked toolbox is no longer shown", async () => {
  for (const switched of [false, true]) {
    const world = walk_world();
    await settle();
    let focuses = 0;
    world.tree.focus = () => void focuses++;
    Object.defineProperty(world.tree, "isConnected", { value: true });
    const docking_frame = (world.dom.view as unknown as { browsingContext: { embedderElement: unknown } }).browsingContext.embedderElement;
    Object.assign(world.window.win.gBrowser, { getBrowserContainer: (browser: unknown) => ({ contains: (frame: unknown) => browser === world.first.browser && frame === docking_frame }) });
    (world.firefox.Services.focus as { activeWindow: unknown }).activeWindow = world.global;
    Object.assign(world.window.win.document, { activeElement: world.tree });
    world.key("o", CHORD);
    world.key("g");
    world.key("t");
    Object.assign(world.window.win.document, { activeElement: { localName: "button" } });
    if (switched) world.window.select(world.second);
    const sent = ((world.firefox.read_holder("desertfox_browser_module_from_module") ?? []) as { id?: string; kind?: string }[]).filter((message) => message.kind === "run");
    world.firefox.extension_writes(BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY, sent.map((message) => ({ v: 1, reply_to: message.id, ok: true })));
    world.window.run_timers();
    assert.equal(focuses, switched ? 0 : 1, switched ? "a hidden toolbox took the focus" : "the focus did not come back");
  }
});

// The walk reads a repeated e as the group key again, so a held e refuses nothing.
test("the auto-repeat of a held e in DevTools ends nothing and sends nothing", async () => {
  const world = walk_world();
  await settle();
  world.key("e", {});
  for (let repeat = 0; repeat < 3; repeat++) assert.equal(world.key("e", { repeat: true }).prevented, true);
  world.key("H", E_SIDE);
  assert.deepEqual(world.runs(), [{ keys: "e H", count: 0 }]);
});

test("a key the tree lacks typed in a DevTools field goes nowhere, though the one-shot was armed outside a field", async () => {
  const world = walk_world();
  await settle();
  world.key("o", CHORD);
  assert.equal(world.key("q", {}, world.dom.element("input")).prevented, true);
  assert.deepEqual(world.runs(), [], "the typed character reached the extension");
});

const answer_runs_of = (world: ReturnType<typeof walk_world>) => {
  const sent = ((world.firefox.read_holder("desertfox_browser_module_from_module") ?? []) as { id?: string; kind?: string }[]).filter((message) => message.kind === "run");
  world.firefox.extension_writes(BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY, sent.map((message) => ({ v: 1, reply_to: message.id, ok: true })));
};

test("after <A-o> : in DevTools the answer to the line key ends the hold, so the window's keys are free again", async () => {
  const world = walk_world();
  await settle();
  world.key("o", CHORD);
  world.key(":", { shiftKey: true });
  assert.equal(world.core.keys_held_by(world.global), "devtools_once", "the hold waits for the line");
  answer_runs_of(world);
  await settle();
  assert.equal(world.core.keys_held_by(world.global), undefined);
});

test("after <A-o> : in DevTools the extension's take of the held text ends the hold and gives the page the focus", async () => {
  const world = walk_world();
  await settle();
  let page_focuses = 0;
  Object.assign(world.first.browser as object, { focus: () => void page_focuses++ });
  Object.assign(world.window.win.document, { activeElement: world.tree });
  Object.assign(world.dom.doc, { nodePrincipal: { isSystemPrincipal: true } });
  (world.firefox.Services.focus as { activeWindow: unknown }).activeWindow = world.global;
  world.key("o", CHORD);
  world.key(":", { shiftKey: true });
  world.key("a");
  world.firefox.extension_writes(BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY, [{ v: 1, id: "take1", kind: "held_keys.take", args: {}, sent_at: Date.now() }]);
  await settle();
  assert.equal(world.core.keys_held_by(world.global), undefined);
  assert.equal(page_focuses, 1, "the focus stayed in DevTools");
});

test("the key of help.whichkey shows the DevTools list and goes on with its default prevented, so the menu bar stays closed", async () => {
  const tree = { children: { "<A-?>": { native: "help.whichkey", args: {} } } };
  const alt = (env: ReturnType<typeof started>, target: Node = env.tree) => env.window.press(key_event("?", { altKey: true, target, originalTarget: target }));
  const watched = (env: ReturnType<typeof started>, draws = true) => {
    const asked: unknown[] = [];
    (env.firefox.Services.desertfox_browser_module as unknown as { watch_root_list(fn: (win: unknown, shown: boolean, which?: string) => boolean): void }).watch_root_list((_win, shown, which) => (shown && asked.push(which), draws));
    return asked;
  };
  const env = started({ written: { ...STATE, tree } });
  await settle();
  const asked = watched(env);
  const event = alt(env);
  assert.deepEqual([event.prevented, event.stopped, asked], [true, false, ["keymap:devtools"]]);
  // A field keeps the key, and so does a held g, which ends.
  assert.equal(alt(env, env.dom.element("input")).prevented, false);
  env.press("g");
  assert.equal(alt(env).prevented, true);
  assert.equal(env.press("t"), false, "the hold outlived the list");
  assert.equal(asked.length, 2);
  const bare = started({ written: { ...STATE, tree } });
  await settle();
  watched(bare, false);
  assert.equal(alt(bare).prevented, false, "nothing drew");
  const older = started({ table: null, written: { ...STATE, tree } });
  await settle();
  const none = watched(older);
  assert.equal(alt(older).prevented, false, "no pushed table");
  assert.deepEqual(none, []);
});
