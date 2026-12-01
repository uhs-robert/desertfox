// The keys of the devtools keymap mode (browser_module/desertfox-devtools.js): the state's rows on the lent matcher, the first and last row per document, the ends of a held first key, and the pushed table a module without rows keeps.
import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import * as protocol from "../../src/shared/browser_module_protocol.ts";
import { BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY } from "../../src/shared/config/storage_keys.ts";
import { Node } from "./chrome_dom.ts";
import { toolbox_in } from "./devtools_toolbox.ts";
import type { Element } from "./devtools_toolbox.ts";
import { COMMANDS_FILE, create_firefox, key_event, source_of } from "./fake_firefox.ts";

let sent = 0;
const settle = () => new Promise((resolve) => setImmediate(resolve));
const DEBUGGER = "chrome://devtools/content/debugger/index.html";
const CONSOLE = "chrome://devtools/content/webconsole/index.html";
const row = (keys: string, op: string) => ({ keys: keys.split(" "), op });
const ROWS = [["j", "down"], ["k", "up"], ["h", "collapse"], ["l", "expand"], ["g g", "first"], ["G", "last"], ["f", "hints"], ["v", "visual"], ["/", "search_focus"], ["g t", "tool_next"], ["g T", "tool_prev"], ["J", "tab_next"], ["K", "tab_prev"], [":", "cmdline"], ["?", "which_key"]].map(([keys, op]) => row(keys!, op!));
const TABLE = [...protocol.DEVTOOLS_TREE_KEYS, ...protocol.DEVTOOLS_FLAGGED_KEYS.flatMap(({ keys }) => keys)];
const state = (rows: unknown = ROWS, extra: Record<string, unknown> = {}) => ({ v: 1, enabled: true, keys: [], tabs: {}, ...(rows !== null && { keymap_modes: { devtools: rows } }), ...extra });
const NEXT = "C-] BracketRight 221";
const PREV = "C-[ BracketLeft 219";
const HOME = "Home Home 36";
const END = "End End 35";
const DOWN = "ArrowDown ArrowDown 40";
const shift = { shiftKey: true };

type Core = { module_pending(win: unknown): { keys: string[]; source?: string } | undefined; keys_held_by(win: unknown): unknown; watch_root_list(fn: (win: unknown, shown: boolean, which?: string) => boolean): void };

// `table` is the pushed table, null for an extension that pushes none. The state's rows are `rows`, null for an extension before the mode.
async function started({ rows = ROWS as unknown, table = TABLE as unknown, with_matcher = true, uri = DEBUGGER, list = "sources-list", extra = {} } = {}) {
  const firefox = create_firefox(with_matcher ? { extra_files: { [COMMANDS_FILE]: source_of(COMMANDS_FILE) } } : {});
  firefox.start_extension();
  const window = firefox.make_window();
  window.load();
  window.add_tab();
  window.add_tab();
  firefox.write_state(state(rows, extra));
  const push = async () => {
    firefox.extension_writes(BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY, [{ v: 1, id: `k${sent++}`, kind: "devtools.keys", args: { keys: table }, sent_at: Date.now() }]);
    await settle();
  };
  if (table !== null) await push();
  await settle();
  const surface = surface_of(window, uri, list);
  const core = firefox.Services.desertfox_browser_module as unknown as Core;
  return { firefox, window, core, push, ...surface };
}

// `list` is the class of the list that holds the focused element.
function surface_of(window: ReturnType<ReturnType<typeof create_firefox>["make_window"]>, uri: string, list = "sources-list") {
  const dom = toolbox_in(window.win);
  const boxes: Record<string, { scrollTop: number; scrollHeight: number }> = {};
  Object.assign(dom.doc, { documentURI: uri, querySelector: (selector: string) => boxes[selector] ?? null });
  const tree = dom.element("div");
  const holder = dom.element("div");
  holder.className = list;
  holder.append(tree);
  const press = (key: string, patch = {}, target: Node = tree) => window.press(key_event(key, { target, originalTarget: target, ...patch })).prevented;
  const typed = (target: Element = tree) => target.dispatched.map(({ key, code, keyCode, ctrlKey }) => `${ctrlKey ? "C-" : ""}${key} ${code} ${keyCode}`);
  return { dom, boxes, tree, press, typed };
}

type Env = Awaited<ReturnType<typeof started>>;
// A DevTools window runs no module script of its own, so the core gets its window object as it is.
const global_of = (window: Env["window"]) => (window.win.context ? vm.runInContext("globalThis", window.win.context) : window.win);
const pending_keys = (env: Env, window = env.window) => {
  const pending = env.core.module_pending(global_of(window));
  return pending === undefined ? undefined : `${pending.source}:${pending.keys.join(" ")}`;
};

test("the default rows run: the arrows, gg and G, the tool chords and the tab keys, and each key of a row stops there", async () => {
  const env = await started();
  for (const [key, patch] of [["j"], ["k"], ["h"], ["l"], ["g"], ["g"], ["G", shift], ["g"], ["t"], ["g"], ["T", shift], ["J", shift], ["K", shift]] as [string, object?][]) assert.equal(env.press(key, patch), true, key);
  assert.deepEqual(env.typed(), [DOWN, "ArrowUp ArrowUp 38", "ArrowLeft ArrowLeft 37", "ArrowRight ArrowRight 39", HOME, END, NEXT, PREV]);
  assert.deepEqual(env.window.tab_moves, [1, -1]);
  assert.equal(env.press("x"), false, "a key with no row is DevTools'");
});

test("the rows win over the pushed table: a remapped key runs, an unbound one is DevTools', and no pushed table is needed", async () => {
  for (const table of [TABLE, null]) {
    const env = await started({ rows: [row("s", "down"), row("z z", "last")], table });
    assert.equal(env.press("s"), true);
    assert.equal(env.press("z"), true);
    assert.equal(env.press("z"), true);
    for (const key of ["j", "g", "t", "f"]) assert.equal(env.press(key), false, key);
    assert.deepEqual(env.typed(), [DOWN, END]);
  }
});

test("an empty list runs no key of the mode, where missing rows bring the pushed table back", async () => {
  const empty = await started({ rows: [] });
  for (const key of ["j", "g", "G", "f", "J"]) assert.equal(empty.press(key), false, key);
  assert.deepEqual(empty.typed(), []);
  const missing = await started({ rows: null });
  assert.equal(missing.press("j"), true);
  // A bad table is no rows: two rows on one key.
  const bad = await started({ rows: [row("j", "up"), row("j", "down")] });
  assert.equal(bad.press("j"), true);
  assert.deepEqual(bad.typed(), [DOWN]);
});

test("with no rows the pushed table gets gg and G, and the tool keys keep their hold", async () => {
  for (const with_matcher of [true, false]) {
    const env = await started({ rows: null, with_matcher });
    for (const [key, patch] of [["g"], ["g"], ["G", shift], ["g"], ["t"], ["g"], ["T", shift]] as [string, object?][]) assert.equal(env.press(key, patch), true, key);
    assert.deepEqual(env.typed(), [HOME, END, NEXT, PREV]);
    env.press("g");
    assert.equal(pending_keys(env), "devtools:g", "the g panel of the pushed table");
    env.window.run_timers();
    assert.equal(env.press("g"), true);
    assert.deepEqual(env.typed().length, 4, "a g after the hold's time starts a new one");
  }
});

test("rows with no lent matcher leave the pushed table in charge", async () => {
  const env = await started({ rows: [row("s", "down")], with_matcher: false });
  assert.equal(env.press("s"), false);
  assert.equal(env.press("j"), true);
  assert.deepEqual(env.typed(), [DOWN]);
});

test("a pushed table without the tool row gets gg and G and no tool key, and with no table at all the module takes no key", async () => {
  const old = await started({ rows: null, table: protocol.DEVTOOLS_TREE_KEYS });
  assert.deepEqual([old.press("g"), old.press("g"), old.press("G", shift), old.press("g"), old.press("t")], [true, true, true, true, false]);
  assert.deepEqual(old.typed(), [HOME, END]);
  const none = await started({ rows: null, table: null });
  for (const key of ["j", "g", "G"]) assert.equal(none.press(key), false, key);
});

test("a pane group on G or g keeps its key with no rows", async () => {
  const env = await started({ rows: null, table: protocol.DEVTOOLS_TREE_KEYS, extra: { pane_groups: ["G"] } });
  assert.equal(env.press("G", shift), false);
  assert.deepEqual(env.typed(), []);
});

test("gg and G type Home and End in each list of the table, scroll the console output, and leave every other list its keys", async () => {
  const lists: [string, string][] = [
    [DEBUGGER, "sources-list"],
    [DEBUGGER, "top-frames-list"],
    ["chrome://devtools/content/netmonitor/index.html", "requests-list-row-group"],
    ["chrome://devtools/content/netmonitor/index.html", "message-list-body"],
    ["chrome://devtools/content/accessibility/index.html", "treeTable"],
    ["chrome://devtools/content/memory/index.xhtml", "tree"],
    ["chrome://devtools/content/dom/index.html", "treeTable"],
  ];
  for (const [uri, list] of lists) {
    const env = await started({ uri, list });
    assert.deepEqual([env.press("g"), env.press("g"), env.press("G", shift)], [true, true, true], list);
    assert.deepEqual(env.typed(), [HOME, END], list);
    const elsewhere = await started({ uri, list: "other-list" });
    assert.equal(elsewhere.press("G", shift), false, `another list of ${uri}`);
    assert.deepEqual(elsewhere.typed(), []);
  }
  for (const rows of [ROWS, null]) {
    const markup = await started({ uri: "chrome://devtools/content/inspector/markup/markup.html", rows });
    assert.deepEqual([markup.press("g"), markup.press("g"), markup.press("G", shift)], [true, true, false], "the markup view takes Home and no End");
    assert.deepEqual(markup.typed(), [HOME]);
  }
  const output = await started({ uri: CONSOLE });
  output.boxes[".webconsole-output"] = { scrollTop: 40, scrollHeight: 900 };
  output.press("G", shift);
  assert.equal(output.boxes[".webconsole-output"]!.scrollTop, 900);
  output.press("g");
  output.press("g");
  assert.equal(output.boxes[".webconsole-output"]!.scrollTop, 0);
  assert.deepEqual(output.typed(), []);
  for (const uri of ["chrome://devtools/content/inspector/index.xhtml", "chrome://devtools/content/storage/index.xhtml", "chrome://devtools/content/application/index.html", "about:devtools-toolbox"]) {
    for (const rows of [ROWS, null]) {
      const env = await started({ uri, rows });
      assert.equal(env.press("G", shift), false, uri);
      env.press("g");
      env.press("g");
      assert.deepEqual(env.typed(), [], uri);
    }
  }
});

test("a chord, Enter, Escape or a key the module types never runs a row, so no typed key loops", async () => {
  const env = await started({ rows: [row("<C-j>", "down"), row("<Enter>", "down"), row("<Escape>", "down"), row("<ArrowDown>", "down"), row("<Home>", "first"), row("<End>", "last"), row("g <Enter>", "up"), row("<S-Tab>", "up")] });
  for (const [key, patch] of [["j", { ctrlKey: true }], ["Enter"], ["Escape"], ["ArrowDown"], ["Home"], ["End"]] as [string, object?][]) assert.equal(env.press(key, patch), false, key);
  env.press("g");
  assert.equal(env.press("Enter"), false);
  assert.deepEqual(env.typed(), []);
  assert.equal(env.press("Tab", shift), true, "Shift is no chord");
  assert.deepEqual(env.typed(), ["ArrowUp ArrowUp 38"]);
});

test("a field or a frame of another process takes every key, and a held g ends there", async () => {
  const env = await started();
  for (const target of [env.dom.element("input"), env.dom.element("iframe")]) {
    for (const key of ["j", "g", "G", "t", ":", "?"]) assert.equal(env.press(key, {}, target), false, `${target.localName} ${key}`);
    env.press("g");
    assert.equal(env.press("t", {}, target), false);
    assert.equal(env.press("t"), false, "the held g ended");
  }
  assert.deepEqual(env.typed(), []);
});

test("a key that ends no row after a first key runs its own row, and Escape ends it and stays out of DevTools", async () => {
  const env = await started();
  env.press("g");
  assert.equal(env.press("j"), true);
  assert.equal(env.press("t"), false);
  env.press("g");
  assert.equal(env.press("Escape"), true);
  assert.equal(pending_keys(env), undefined);
  assert.equal(env.press("t"), false);
  assert.equal(env.press("Escape"), false, "the next Escape is DevTools'");
  for (const patch of [{ ctrlKey: true }, { altKey: true }, { metaKey: true }]) {
    env.press("g");
    assert.equal(env.press("t", patch), false, JSON.stringify(patch));
    assert.equal(env.press("t"), false, "the chord ended it");
  }
  assert.deepEqual(env.typed(), [DOWN]);
});

const ENDS: Record<string, (env: Env) => void | Promise<void>> = {
  "its time": ({ window }) => window.run_timers(),
  "a blur": ({ dom, tree }) => {
    tree.focus();
    dom.doc.focus_on(null);
  },
  "a click": ({ window }) => void window.fire("mousedown"),
  "a page hide": ({ dom }) => void dom.view.fire("pagehide", { target: dom.view }),
  "a new hello": async ({ firefox, push }) => {
    firefox.start_extension();
    await settle();
    firefox.write_state(state());
    await push();
  },
  "the pref off and on": ({ firefox }) => {
    firefox.set_pref(false);
    firefox.set_pref(true);
  },
  "the switch off and on": async ({ firefox }) => {
    firefox.write_state(state(ROWS, { enabled: false }));
    await settle();
    firefox.write_state(state());
    await settle();
  },
  "the rows gone and back": async (env) => {
    env.firefox.write_state(state(null));
    await settle();
    env.press("x");
    env.firefox.write_state(state());
    await settle();
  },
  "other rows": async ({ firefox }) => {
    firefox.write_state(state([...ROWS, row("s", "up")]));
    await settle();
  },
};
test("a held first key ends on its time, a blur, a click, a page hide, a new hello, the pref or the switch off and a change of the rows, so a late t or g is DevTools'", async () => {
  for (const [name, end] of Object.entries(ENDS)) {
    for (const second of ["t", "x"]) {
      const env = await started();
      env.tree.focus();
      assert.equal(env.press("g"), true, name);
      assert.equal(pending_keys(env), "keymap:devtools:g", name);
      await end(env);
      if (second === "x") assert.equal(env.press("x"), false, `x after ${name}`);
      else assert.equal(env.press("t"), false, `t after ${name}`);
      assert.deepEqual(env.typed(), [], name);
      assert.equal(pending_keys(env), undefined, `the pending keys after ${name}`);
      assert.equal(env.window.timer_count(), 0, `the timer after ${name}`);
      assert.equal(env.core.keys_held_by(global_of(env.window)), undefined, `the key hold after ${name}`);
      assert.deepEqual([env.press("g"), env.press("t")], [true, true], `gt works again after ${name}`);
    }
  }
});

test("the time, the blur, the click, the page hide and the module going off clear the pending keys, the key hold and the timer at once, with no key", async () => {
  const off: typeof ENDS = {
    "the pref off": ({ firefox }) => firefox.set_pref(false),
    "the switch off": async ({ firefox }) => {
      firefox.write_state(state(ROWS, { enabled: false }));
      await settle();
    },
  };
  for (const name of ["its time", "a blur", "a click", "a page hide", "a new hello", ...Object.keys(off)]) {
    const env = await started();
    env.tree.focus();
    env.press("g");
    await (off[name] ?? ENDS[name]!)(env);
    assert.equal(pending_keys(env), undefined, name);
    assert.equal(env.core.keys_held_by(global_of(env.window)), undefined, `the key hold after ${name}`);
    assert.equal(env.window.timer_count(), 0, `the timer after ${name}`);
  }
});

test("each key of a longer row starts the time again, and a finished row leaves no timer", async () => {
  const env = await started({ rows: [row("g z t", "tool_next")] });
  env.press("g");
  assert.equal(env.window.timer_count(), 1);
  env.press("z");
  assert.equal(env.window.timer_count(), 1);
  assert.equal(env.press("t"), true);
  assert.equal(env.window.timer_count(), 0);
  env.press("g");
  env.press("z");
  env.window.run_timers();
  assert.equal(env.press("t"), false);
  assert.deepEqual(env.typed(), [NEXT]);
});

test("a first key does not carry to another element, to a toolbox left behind in the same window or to a DevTools window of its own", async () => {
  const env = await started();
  const other = env.dom.element("div");
  env.press("g", {}, other);
  assert.equal(env.press("t"), false, "another element");
  const left_behind = surface_of(env.window, DEBUGGER);
  left_behind.press("g");
  assert.equal(env.press("t"), false, "another toolbox of the window");
  assert.equal(left_behind.press("t"), false, "back in the toolbox left behind");

  const own = env.firefox.make_window({ devtools_window: true });
  own.open();
  const windowed = surface_of(own, DEBUGGER);
  await settle();
  env.press("g");
  assert.equal(windowed.press("t"), false, "from docked to a window");
  assert.equal(pending_keys(env), undefined);
  assert.equal(env.press("t"), false, "and back");
  windowed.press("g");
  assert.equal(pending_keys(env, own), "keymap:devtools:g");
  assert.equal(env.press("t"), false, "from a window to docked");
  assert.equal(pending_keys(env, own), undefined);
  assert.equal(windowed.press("t"), false, "and back");
  assert.deepEqual([env.typed(), env.typed(other), left_behind.typed(), windowed.typed()], [[], [], [], []]);
});

test("the rows run in a DevTools window of its own: gg, G, gt and the 1 s rule", async () => {
  const env = await started();
  const own = env.firefox.make_window({ devtools_window: true });
  own.open();
  await settle();
  const windowed = surface_of(own, DEBUGGER);
  for (const [key, patch] of [["j"], ["g"], ["g"], ["G", shift], ["g"], ["t"]] as [string, object?][]) assert.equal(windowed.press(key, patch), true, key);
  assert.deepEqual(windowed.typed(), [DOWN, HOME, END, NEXT]);
  windowed.press("g");
  own.run_timers();
  assert.equal(windowed.press("t"), false);
  windowed.press("g");
  own.close();
  assert.equal(env.press("t"), false, "a window closed with a key held leaves nothing for the docked toolbox");
  assert.deepEqual([env.press("g"), env.press("t")], [true, true]);
});

test("a typed key that comes back through the listener passes and ends no Space hold, and a second Space ends the hold", async () => {
  const env = await started({ rows: [row("g d", "down"), row("g t", "tool_next")] });
  const passed: boolean[] = [];
  const record = env.tree.dispatchEvent.bind(env.tree);
  env.tree.dispatchEvent = (event) => {
    const came_back = env.window.press(key_event(event.key, { target: env.tree, originalTarget: env.tree, ctrlKey: event.ctrlKey }));
    passed.push(!came_back.prevented);
    return record(event);
  };
  for (const key of ["g", " ", "d", "d"]) assert.equal(env.press(key), true, key);
  assert.deepEqual(env.typed(), [DOWN, DOWN]);
  assert.deepEqual(passed, [true, true]);
  assert.equal(env.window.timer_count(), 1, "the open hold has its time");
  assert.equal(env.press(" "), true, "the second Space is spent");
  assert.equal(env.press("d"), false);
  for (const key of ["g", " "]) env.press(key);
  env.window.run_timers();
  assert.equal(env.press("d"), false, "a hold left open ends too");
});

test("the typed arrow keeps the repeat of a held j", async () => {
  const env = await started();
  const repeats: unknown[] = [];
  env.dom.view.KeyboardEvent = class {
    constructor(_type: string, init: { repeat?: boolean }) {
      repeats.push(init.repeat);
    }
  } as never;
  env.press("j");
  env.press("j", { repeat: true });
  assert.deepEqual(repeats, [false, true]);
});

test("? shows the DevTools list, and stays DevTools' where nothing draws one", async () => {
  const env = await started();
  assert.equal(env.press("?", shift), false);
  const asked: unknown[] = [];
  env.core.watch_root_list((_win, shown, which) => (asked.push(shown && which), true));
  assert.equal(env.press("?", shift), true);
  assert.deepEqual(asked[0], "keymap:devtools");
});

test("f asks for hints, and a first key held when hints take the window is gone after them", async () => {
  const env = await started();
  env.press("g");
  assert.equal(env.press("f"), true);
  assert.equal(pending_keys(env), undefined);
  assert.equal(env.press("t"), true, "the ask drops the letters");
  assert.deepEqual(env.typed(), []);
});

test("while another feature holds the window's keys a first key is not held and goes on", async () => {
  const env = await started();
  const core = env.core as unknown as { hold_keys(win: unknown, owner: string): boolean };
  core.hold_keys(global_of(env.window), "sidebar");
  assert.equal(env.press("g"), false);
  assert.equal(env.press("t"), false);
  assert.equal(env.press("j"), true);
  assert.deepEqual(env.typed(), [DOWN]);
});

test("a hint row inside a Space hold ends the hold, so the hints get the window's keys", async () => {
  const env = await started({ rows: [row("g d", "down"), row("g f", "hints")] });
  for (const key of ["g", " ", "f"]) assert.equal(env.press(key), true, key);
  assert.equal(env.core.keys_held_by(global_of(env.window)), "devtools_hints");
  assert.equal(pending_keys(env), undefined);
});

// A second browser window with a toolbox of its own, as a user has with two windows each docking DevTools.
function second_window(env: Env) {
  const window = env.firefox.make_window();
  window.load();
  window.add_tab();
  window.add_tab();
  return { window, ...surface_of(window, DEBUGGER) };
}

test("two docked toolboxes in two windows hold a first key each time, so the g of one never completes in the other", async () => {
  const env = await started();
  const other = second_window(env);
  await settle();
  env.press("g");
  other.press("g");
  assert.equal(pending_keys(env), undefined, "the first window's key ended when the second began");
  assert.equal(pending_keys(env, other.window), "keymap:devtools:g");
  assert.equal(env.press("t"), false, "a t in the first window is DevTools'");
  assert.equal(other.press("t"), false, "the second window's key ended with it");
  assert.deepEqual([env.typed(), other.typed()], [[], []]);
  assert.deepEqual([other.press("g"), other.press("t")], [true, true]);
  assert.deepEqual([env.press("g"), env.press("t")], [true, true]);
  assert.deepEqual([env.typed(), other.typed()], [[NEXT], [NEXT]]);
});

test("a window closed with a first key held ends only its own, and the other window's pending key stays", async () => {
  const env = await started();
  const other = second_window(env);
  await settle();
  env.press("g");
  env.window.close();
  assert.equal(pending_keys(env), undefined);
  assert.equal(env.core.keys_held_by(global_of(env.window)), undefined);
  assert.equal(env.window.timer_count(), 0);
  assert.deepEqual([other.press("g"), other.press("t")], [true, true], "the second window runs a row");
  other.press("g");
  other.window.close();
  assert.equal(pending_keys(env, other.window), undefined);
  assert.equal(other.window.timer_count(), 0);
});

test("a first key held in one panel ends when the focus moves to another panel of the toolbox, and the next key there is its own", async () => {
  const env = await started();
  const console_panel = surface_of(env.window, CONSOLE, "message-list");
  env.press("g");
  assert.equal(console_panel.press("t"), false, "the t in the Console is DevTools'");
  assert.equal(pending_keys(env), undefined);
  assert.equal(env.press("t"), false, "back in the Debugger the g is gone");
  console_panel.press("g");
  assert.equal(env.press("g"), true, "the Debugger starts its own g");
  assert.equal(env.press("t"), true);
  assert.deepEqual([env.typed(), console_panel.typed()], [[NEXT], []]);
});

test("rows that change while the toolbox is open apply to the next key: a new key runs, a removed one is DevTools', and an unbound mode runs no key", async () => {
  const env = await started();
  assert.equal(env.press("j"), true);
  env.firefox.write_state(state([row("x", "down"), row("g g", "first")]));
  await settle();
  assert.equal(env.press("x"), true, "a new row");
  assert.equal(env.press("j"), false, "a removed row");
  assert.deepEqual([env.press("g"), env.press("g")], [true, true], "a row kept");
  assert.deepEqual(env.typed(), [DOWN, DOWN, HOME]);
  env.firefox.write_state(state([]));
  await settle();
  assert.deepEqual([env.press("x"), env.press("g")], [false, false], "an empty list runs no key");
  env.firefox.write_state(state(null));
  await settle();
  assert.equal(env.press("j"), true, "no rows brings the pushed table back");
});

test("the rows change under a held first key: the held key never completes a row of the old list", async () => {
  const env = await started({ rows: [row("g t", "tool_next")] });
  env.press("g");
  env.firefox.write_state(state([row("g t", "tool_prev")]));
  await settle();
  assert.equal(env.press("t"), false);
  assert.deepEqual([env.press("g"), env.press("t")], [true, true]);
  assert.deepEqual(env.typed(), [PREV]);
});

test("the module shut down with a first key held leaves no pending key, key hold, timer or listener, and the next key is DevTools'", async () => {
  const env = await started();
  env.tree.focus();
  env.press("g");
  (env.firefox.Services.desertfox_browser_module as unknown as { shut_down(): void }).shut_down();
  assert.equal(env.core.keys_held_by(global_of(env.window)), undefined);
  assert.equal(env.window.timer_count(), 0);
  assert.equal(env.press("t"), false);
  assert.equal(env.press("j"), false, "the module takes no key after it stopped");
  assert.deepEqual(env.typed(), []);
});

test("the module started again over the same state runs the stored rows with no key held from before", async () => {
  const env = await started();
  env.press("g");
  env.firefox.ready_again();
  await settle();
  assert.equal(pending_keys(env), undefined, "a new hello dropped the held key");
  assert.equal(env.press("t"), false);
  assert.deepEqual([env.press("g"), env.press("t")], [true, true], "the stored rows still run");
});
