// The ways of gg and G in the lists that take no Home or End (browser_module/desertfox-devtools.js): the walk of the Inspector markup, the presses of the Storage tree, the press and the loads of the Storage table, and what ends each of them.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Node } from "./chrome_dom.ts";
import { toolbox_in } from "./devtools_toolbox.ts";
import { Element } from "./devtools_toolbox.ts";
import { COMMANDS_FILE, create_firefox, key_event, source_of } from "./fake_firefox.ts";

const settle = () => new Promise((resolve) => setImmediate(resolve));
const MARKUP = "chrome://devtools/content/inspector/markup/markup.html";
const STORAGE = "chrome://devtools/content/storage/index.xhtml";
const MAX_ROW_STEPS = 500;
const MAX_LOADS = 20;
// 2 s in polls of 50 ms.
const LOAD_POLLS = 40;
// What holds a hidden row of the Storage tree.
const CLOSED_CHILDREN = ".tree-widget-item:not([expanded]) + ul";
const shift = { shiftKey: true };
const row = (keys: string, op: string) => ({ keys: keys.split(" "), op });
const state = (extra: Record<string, unknown> = {}) => ({ v: 1, enabled: true, keys: [], tabs: {}, keymap_modes: { devtools: [row("j", "down"), row("g g", "first"), row("G", "last"), row("g t", "tool_next")] }, ...extra });

type Firefox = ReturnType<typeof create_firefox>;
type Window = ReturnType<Firefox["make_window"]>;

async function started() {
  const firefox = create_firefox({ extra_files: { [COMMANDS_FILE]: source_of(COMMANDS_FILE) } });
  firefox.start_extension();
  firefox.write_state(state());
  const window = browser_window(firefox);
  await settle();
  return { firefox, window };
}
function browser_window(firefox: Firefox) {
  const window = firefox.make_window();
  window.load();
  window.add_tab();
  return window;
}

// A panel document whose `list` holds the focused element. `focus_on` moves the focus of the window, as the core reads it.
function panel_in(window: Window, uri: string) {
  const dom = toolbox_in(window.win);
  const root = new Node("#root");
  const html = dom.element("html");
  root.append(html);
  Object.assign(dom.doc, { documentURI: uri, documentElement: html });
  Object.assign(dom.view, {
    Event: class {
      type: string;
      constructor(type: string) {
        this.type = type;
      }
    },
    MouseEvent: class {
      type: string;
      constructor(type: string) {
        this.type = type;
      }
    },
  });
  const focus_on = (element: Node | null) => Object.assign(window.win.document, { commandDispatcher: { focusedElement: element } });
  const press_at = (target: Node, key: string, patch = {}) => window.press(key_event(key, { target, originalTarget: target, ...patch })).prevented;
  return { dom, html, root, focus_on, press_at };
}

// The markup view with `count` nodes and the one at `at` selected, which Down moves. `-1` selects none.
function markup_of(window: Window, count: number, at: number) {
  const panel = panel_in(window, MARKUP);
  const list = panel.html;
  const focused = panel.dom.element("body");
  list.append(focused);
  const rows = Array.from({ length: count }, () => panel.dom.element("div"));
  const tree = { at, arrows: 0, reached: [] as string[] };
  const select = (index: number) => {
    tree.at = index;
    list.query[".tag-line[selected]"] = index < 0 ? [] : [rows[index]!];
  };
  select(at);
  focused.dispatchEvent = (event) => {
    tree.reached.push(event.key);
    if (event.key !== "ArrowDown") return true;
    tree.arrows++;
    if (tree.at + 1 < rows.length) select(tree.at + 1);
    return true;
  };
  panel.focus_on(focused);
  return { ...panel, list, focused, rows, tree, select, press: (key: string, patch = {}) => panel.press_at(focused, key, patch) };
}

// The Storage tree: each path names a row ("type", "type/host", ...), closed at first, with the row `selected`. As in DevTools, a press opens a closed row or closes an open one, and a row that was not selected is selected and left open.
function storage_tree(window: Window, paths: string[], selected: string | null = paths[0] ?? null) {
  const panel = panel_in(window, STORAGE);
  const list = Object.assign(panel.dom.element("div"), { id: "storage-tree" });
  const focused = panel.dom.element("li");
  panel.html.append(list);
  list.append(focused);
  const rows = new Map<string, Element>();
  const open = new Set<string>();
  const tree = { selected, presses: [] as string[] };
  const draw = () => {
    for (const [path, element] of rows) {
      const parts = path.split("/");
      const parents = parts.slice(1).map((_, index) => parts.slice(0, index + 1).join("/"));
      const closed = parents.find((parent) => !open.has(parent));
      // A hidden row keeps its height, as in DevTools.
      element.clientHeight = 20;
      element.closest = (selector) => (selector === CLOSED_CHILDREN ? (closed === undefined ? null : rows.get(closed)!) : Element.prototype.closest.call(element, selector));
      element.className = `tree-widget-item${path === tree.selected ? " theme-selected" : ""}`;
    }
  };
  const add = (path: string) => {
    const element = panel.dom.element("div");
    element.dispatchEvent = (event) => {
      if (event.type !== "mousedown") return true;
      tree.presses.push(path);
      if (open.has(path)) open.delete(path);
      else open.add(path);
      if (tree.selected !== path) {
        tree.selected = path;
        open.add(path);
      }
      draw();
      // The press comes back through the window's listeners.
      window.fire("mousedown");
      return true;
    };
    rows.set(path, element);
    list.append(element);
    draw();
  };
  paths.forEach(add);
  panel.focus_on(focused);
  return { ...panel, list, focused, rows, open, tree, add, draw, press: (key: string, patch = {}) => panel.press_at(focused, key, patch) };
}
const TREE_PATHS = ["cache", "cache/a", "idb", "idb/a", "idb/a/db", "idb/a/db/store"];

// A Storage table of `total` rows that loads 50 at a time once its body scrolls. `loads()` lets the asked load arrive.
function table_of(window: Window, total: number) {
  const panel = panel_in(window, STORAGE);
  const list = Object.assign(panel.dom.element("div"), { id: "storage-table" });
  const body = Object.assign(panel.dom.element("hbox"), { className: "table-widget-body", scrollTop: 7, scrollHeight: 1000 });
  const hidden = Object.assign(panel.dom.element("div"), { className: "table-widget-column" });
  const column = Object.assign(panel.dom.element("div"), { className: "table-widget-column", clientWidth: 80 });
  panel.html.append(list);
  list.append(body);
  body.append(hidden, column);
  const cells: Element[] = [];
  const seen = { selected: -1, asked: false, scrolls: 0, presses: 0 };
  const add = (count: number) => {
    for (let n = 0; n < count && cells.length < total; n++) {
      const cell = Object.assign(panel.dom.element("label"), { className: "table-widget-cell", clientWidth: 80 });
      const index = cells.length;
      cell.dispatchEvent = (event) => {
        if (event.type !== "mousedown") return true;
        seen.selected = index;
        seen.presses++;
        // The press comes back through the window's listeners.
        window.fire("mousedown");
        return true;
      };
      cells.push(cell);
      column.append(cell);
    }
  };
  add(50);
  body.dispatchEvent = (event) => {
    seen.scrolls++;
    seen.asked = event.type === "scroll";
    return true;
  };
  const loads = () => {
    if (seen.asked) add(50);
    seen.asked = false;
  };
  panel.focus_on(body);
  return { ...panel, list, body, cells, seen, add, loads, press: (key: string, patch = {}) => panel.press_at(body, key, patch) };
}

const finish = (window: Window) => {
  for (let turn = 0; window.timer_count() > 0; turn++) {
    assert.ok(turn < 5000, "the walk never ends");
    window.run_timers();
  }
};

test("in the markup view G walks one node per turn to the last and stops there, and gg types Home", async () => {
  const { window } = await started();
  const list = markup_of(window, 6, 2);
  assert.equal(list.press("G", shift), true);
  assert.equal(list.tree.at, 3, "one step in the key's own turn");
  window.run_timers();
  assert.equal(list.tree.at, 4);
  finish(window);
  assert.deepEqual([list.tree.at, list.tree.arrows], [5, 4], "the last arrow moved nothing");
  list.press("g");
  list.press("g");
  finish(window);
  assert.deepEqual(list.tree.reached.slice(4), ["Home"]);
});

test("a markup view of one node takes one arrow, and one with no selected node or no nodes takes none", async () => {
  for (const [count, at, arrows] of [[1, 0, 1], [3, -1, 0], [0, -1, 0]] as const) {
    const { window } = await started();
    const list = markup_of(window, count, at);
    assert.equal(list.press("G", shift), true);
    assert.deepEqual([list.tree.at, list.tree.arrows, window.timer_count()], [at, arrows, 0], `${count}`);
  }
});

test("a walk stops after 500 steps, and the next G goes on from there", async () => {
  const { window } = await started();
  const list = markup_of(window, 800, 0);
  list.press("G", shift);
  finish(window);
  assert.equal(list.tree.at, MAX_ROW_STEPS);
  list.press("G", shift);
  finish(window);
  assert.equal(list.tree.at, 799);
});

test("in the Storage tree G presses the last row, again while a press opens more, and gg presses the first row once", async () => {
  const { window } = await started();
  const list = storage_tree(window, TREE_PATHS);
  assert.equal(list.press("G", shift), true);
  assert.deepEqual(list.tree.presses, ["idb"], "one press in the key's own turn");
  finish(window);
  assert.deepEqual(list.tree.presses, ["idb", "idb/a", "idb/a/db", "idb/a/db/store"]);
  assert.equal(list.open.has("cache"), false, "a row between stays closed");
  list.press("G", shift);
  finish(window);
  assert.equal(list.tree.presses.length, 4, "a second G on the last row presses nothing, so it closes nothing");
  list.press("g");
  list.press("g");
  finish(window);
  assert.deepEqual(list.tree.presses.slice(4), ["cache"]);
  list.press("g");
  list.press("g");
  finish(window);
  assert.deepEqual([list.tree.presses.length, list.open.has("cache")], [5, true], "nor does a second gg");
  list.press("G", shift);
  finish(window);
  assert.deepEqual(list.tree.presses.slice(5), ["idb/a/db/store"], "an open tree takes one press");
});

test("a Storage tree with no row, one row or a last row that opens nothing, and one with no row selected", async () => {
  for (const [paths, selected, pressed] of [
    [[], null, []],
    [["cache"], "cache", []],
    [["cache"], null, ["cache"]],
    [["cache", "cache/a", "local"], "cache", ["local"]],
  ] as [string[], string | null, string[]][]) {
    const { window } = await started();
    const list = storage_tree(window, paths, selected);
    assert.equal(list.press("G", shift), true);
    finish(window);
    assert.deepEqual(list.tree.presses, pressed, JSON.stringify(paths));
  }
});

test("a second G while the Storage tree is pressed goes on with one run, and gg ends it and goes to the first row", async () => {
  const { window } = await started();
  const list = storage_tree(window, TREE_PATHS);
  list.press("G", shift);
  list.press("G", shift);
  assert.equal(window.timer_count(), 1);
  finish(window);
  assert.deepEqual(list.tree.presses, TREE_PATHS.slice(2));
  const other = storage_tree(window, TREE_PATHS);
  other.press("G", shift);
  other.press("g");
  assert.deepEqual(other.tree.presses, ["idb"]);
  other.press("g");
  finish(window);
  assert.deepEqual(other.tree.presses, ["idb", "cache"]);
});

test("a Storage tree that changes while it is pressed: a new last row is pressed, a closed row ends on it, a tree that empties ends, and one that keeps growing ends after 10 presses", async () => {
  const { window } = await started();
  const grows = storage_tree(window, ["cache", "local", "local/a"]);
  grows.press("G", shift);
  grows.add("session");
  finish(window);
  assert.deepEqual(grows.tree.presses, ["local", "session"]);
  const closes = storage_tree(window, TREE_PATHS);
  closes.press("G", shift);
  closes.open.delete("idb");
  closes.draw();
  finish(window);
  assert.deepEqual(closes.tree.presses, ["idb"]);
  const empties = storage_tree(window, TREE_PATHS);
  empties.press("G", shift);
  for (const row of empties.rows.values()) row.remove();
  finish(window);
  assert.deepEqual(empties.tree.presses, ["idb"]);
  const endless = storage_tree(window, ["cache"], null);
  endless.press("G", shift);
  for (let turn = 0; window.timer_count() > 0; turn++) {
    assert.ok(turn < 50);
    endless.add(`more${turn}`);
    window.run_timers();
  }
  assert.equal(endless.tree.presses.length, 10);
});

// What ends a walk with no key of the list. Each leaves no timer, no listener and no later step.
const ENDS: Record<string, (env: { firefox: Firefox; window: Window; panel: ReturnType<typeof panel_in>; list: Element }) => void | Promise<void>> = {
  "a click": ({ window }) => void window.fire("mousedown"),
  "the wheel": ({ window }) => void window.fire("wheel"),
  "the window leaving the front": ({ window }) => void window.fire("deactivate"),
  "a closed window": ({ window }) => window.close(),
  "a page hide": ({ panel }) => void panel.dom.view.fire("pagehide", { target: panel.dom.view }),
  "the focus in another panel": ({ window, panel }) => void panel.focus_on(panel_in(window, "chrome://devtools/content/webconsole/index.html").html),
  "the focus in a field of the list": ({ panel, list }) => {
    const field = panel.dom.element("input");
    list.append(field);
    panel.focus_on(field);
  },
  "no focus": ({ panel }) => void panel.focus_on(null),
  "the list gone": ({ list, panel }) => (list === panel.html ? panel.root.replaceChildren() : list.remove()),
  "the pref off": ({ firefox }) => firefox.set_pref(false),
  "the switch off": async ({ firefox }) => {
    firefox.write_state(state({ enabled: false }));
    await settle();
  },
  "a new hello": async ({ firefox }) => {
    firefox.start_extension();
    await settle();
  },
  "a shut down": ({ firefox }) => (firefox.Services.desertfox_browser_module as unknown as { shut_down(): void }).shut_down(),
};

// These are seen only before the next step.
const SEEN_BY_THE_STEP = new Set(["the focus in another panel", "the focus in a field of the list", "no focus", "the list gone"]);

test("a click, the wheel, the focus or the list gone, a closed window or toolbox and the module going off end a walk, with no later step", async () => {
  for (const [name, end] of Object.entries(ENDS)) {
    const { firefox, window } = await started();
    const listeners = () => ["mousedown", "wheel", "deactivate", "unload"].map((type) => window.listener_count(type)).join();
    const list = markup_of(window, 60, 0);
    const before = listeners();
    list.press("G", shift);
    window.run_timers();
    assert.equal(list.tree.at, 2);
    await end({ firefox, window, panel: list, list: list.list });
    if (!SEEN_BY_THE_STEP.has(name)) assert.equal(window.timer_count(), 0, `the timer at once after ${name}`);
    window.run_timers();
    assert.equal(window.timer_count(), 0, `the timer after ${name}`);
    assert.equal(list.tree.arrows, 2, `steps after ${name}`);
    if (name !== "a closed window" && name !== "a shut down") assert.equal(listeners(), before, `the listeners after ${name}`);
  }
});

test("the same ends stop the presses in a Storage tree", async () => {
  for (const [name, end] of Object.entries(ENDS)) {
    const { firefox, window } = await started();
    const list = storage_tree(window, TREE_PATHS);
    list.press("G", shift);
    await end({ firefox, window, panel: list, list: list.list });
    if (!SEEN_BY_THE_STEP.has(name)) assert.equal(window.timer_count(), 0, `the timer at once after ${name}`);
    window.run_timers();
    assert.equal(window.timer_count(), 0, `the timer after ${name}`);
    assert.deepEqual(list.tree.presses, ["idb"], name);
  }
});

test("a key during the presses in a Storage tree ends them and does its own work", async () => {
  for (const [key, patch, taken] of [["j", {}, true], ["x", {}, false], ["x", { ctrlKey: true }, false], ["Escape", {}, true], ["g", {}, true]] as [string, object, boolean][]) {
    const { window } = await started();
    const list = storage_tree(window, TREE_PATHS);
    list.press("G", shift);
    assert.equal(list.press(key, patch), taken, key);
    window.run_timers();
    assert.deepEqual(list.tree.presses, ["idb"], key);
    assert.deepEqual(list.focused.dispatched.map((event) => event.key), key === "j" ? ["ArrowDown"] : [], key);
  }
});

test("the same ends stop the loads of a Storage table, with no later press or scroll", async () => {
  for (const [name, end] of Object.entries(ENDS)) {
    const { firefox, window } = await started();
    const table = table_of(window, 400);
    table.press("G", shift);
    table.loads();
    window.run_timers();
    assert.equal(table.seen.selected, 99, name);
    await end({ firefox, window, panel: table, list: table.list });
    if (!SEEN_BY_THE_STEP.has(name)) assert.equal(window.timer_count(), 0, `the timer at once after ${name}`);
    const { presses, scrolls } = table.seen;
    table.loads();
    window.run_timers();
    assert.equal(window.timer_count(), 0, `the timer after ${name}`);
    assert.deepEqual([table.seen.presses, table.seen.scrolls], [presses, scrolls], name);
  }
});

test("a key during a walk ends it and does its own work: a row, a key with no row, a chord, a second G and gg", async () => {
  for (const [name, press, taken, at] of [
    ["j", [["j"]], true, 3],
    ["a key with no row", [["x"]], false, 2],
    ["a chord", [["x", { ctrlKey: true }]], false, 2],
    ["g", [["g"]], true, 2],
  ] as [string, [string, object?][], boolean, number][]) {
    const { window } = await started();
    const list = markup_of(window, 60, 0);
    list.press("G", shift);
    window.run_timers();
    for (const [key, patch] of press) assert.equal(list.press(key, patch), taken, name);
    window.run_timers();
    window.run_timers();
    assert.equal(list.tree.at, at, name);
  }
  const { window } = await started();
  const list = markup_of(window, 60, 0);
  list.press("G", shift);
  window.run_timers();
  list.press("G", shift);
  assert.equal(window.timer_count(), 1, "one walk at a time");
  assert.equal(list.tree.at, 3);
  list.press("g");
  list.press("g");
  finish(window);
  assert.deepEqual([list.tree.at, list.tree.reached.at(-1)], [3, "Home"]);
});

test("Shift alone, as the start of a second G, ends nothing", async () => {
  const { window } = await started();
  const list = markup_of(window, 60, 0);
  list.press("G", shift);
  list.press("Shift", shift);
  finish(window);
  assert.equal(list.tree.at, 59);
});

test("Escape during a walk ends it and stays out of DevTools, and the next Escape is DevTools'", async () => {
  const { window } = await started();
  const list = markup_of(window, 60, 0);
  list.press("G", shift);
  assert.equal(list.press("Escape"), true);
  assert.equal(window.timer_count(), 0);
  assert.equal(list.press("Escape"), false);
  assert.equal(list.tree.at, 1);
});

test("the walk's own arrow that comes back through the listener ends no walk", async () => {
  const { window } = await started();
  const list = markup_of(window, 6, 0);
  const move = list.focused.dispatchEvent.bind(list.focused);
  list.focused.dispatchEvent = (event) => {
    assert.equal(window.press(key_event(event.key, { target: list.focused, originalTarget: list.focused })).prevented, false);
    return move(event);
  };
  list.press("G", shift);
  finish(window);
  assert.equal(list.tree.at, 5);
});

test("a key in the toolbox of another window ends the walk of the first, so one walk runs at a time", async () => {
  const { firefox, window } = await started();
  const other = browser_window(firefox);
  await settle();
  const first = markup_of(window, 60, 0);
  const second = storage_tree(other, TREE_PATHS);
  first.press("G", shift);
  second.press("G", shift);
  window.run_timers();
  other.run_timers();
  assert.deepEqual([first.tree.at, second.tree.presses], [1, ["idb", "idb/a"]]);
  assert.deepEqual([window.timer_count(), other.timer_count()], [0, 1]);
});

test("a list that changes while it walks: new rows are walked too, and a walk with its selected row gone stops", async () => {
  const { window } = await started();
  const list = markup_of(window, 4, 0);
  list.press("G", shift);
  list.rows.push(list.dom.element("div"), list.dom.element("div"));
  finish(window);
  assert.equal(list.tree.at, 5);
  list.select(0);
  list.press("G", shift);
  list.select(-1);
  const { arrows } = list.tree;
  window.run_timers();
  assert.deepEqual([list.tree.arrows, window.timer_count()], [arrows, 0]);
});

test("a step whose own arrow closes the panel leaves no timer", async () => {
  const { window } = await started();
  const list = markup_of(window, 60, 0);
  const move = list.focused.dispatchEvent;
  list.focused.dispatchEvent = (event) => {
    list.dom.view.fire("pagehide", { target: list.dom.view });
    return move(event);
  };
  list.press("G", shift);
  assert.deepEqual([window.timer_count(), list.tree.arrows], [0, 1]);
});

test("a step that throws ends the walk, and the module stays on", async () => {
  const { window } = await started();
  const list = markup_of(window, 60, 0);
  list.press("G", shift);
  const move = list.focused.dispatchEvent;
  list.focused.dispatchEvent = () => {
    throw new Error("the panel changed");
  };
  window.run_timers();
  assert.equal(window.timer_count(), 0);
  list.focused.dispatchEvent = move;
  assert.equal(list.press("G", shift), true);
  finish(window);
  assert.equal(list.tree.at, 59);
});

test("in the Storage table G selects the last row of each load and ends on the last, and gg presses the first", async () => {
  const { window } = await started();
  const table = table_of(window, 120);
  assert.equal(table.press("G", shift), true);
  assert.deepEqual([table.seen.selected, table.body.scrollTop], [49, 1000], "the last row loaded, at once");
  for (const last of [99, 119]) {
    table.loads();
    window.run_timers();
    assert.equal(table.seen.selected, last);
  }
  table.loads();
  finish(window);
  assert.equal(table.seen.presses, 3, "a load that brings nothing presses nothing");
  table.press("g");
  table.press("g");
  assert.deepEqual([table.seen.selected, table.body.scrollTop, window.timer_count()], [0, 0, 0]);
});

test("a load that comes late is waited for, and one that brings nothing ends the wait after 2 s", async () => {
  const { window } = await started();
  const table = table_of(window, 120);
  table.press("G", shift);
  for (let poll = 0; poll < 3; poll++) window.run_timers();
  assert.equal(table.seen.presses, 1);
  table.loads();
  window.run_timers();
  assert.equal(table.seen.selected, 99);
  table.loads();
  window.run_timers();
  assert.equal(table.seen.selected, 119);
  let polls = 0;
  for (; window.timer_count() > 0; polls++) window.run_timers();
  assert.equal(polls, LOAD_POLLS);
});

test("a Storage table stops after 20 loads, on the last loaded row", async () => {
  const { window } = await started();
  const table = table_of(window, 2000);
  table.press("G", shift);
  for (let turn = 0; window.timer_count() > 0; turn++) {
    assert.ok(turn < 100);
    table.loads();
    window.run_timers();
  }
  assert.deepEqual([table.seen.selected, table.cells.length, table.seen.scrolls], [49 + 50 * MAX_LOADS, 50 + 50 * MAX_LOADS, MAX_LOADS]);
});

test("in a filtered Storage table with more rows to load, G and gg press the last and the first match and load nothing", async () => {
  const { window } = await started();
  const table = table_of(window, 120);
  for (const [index, cell] of table.cells.entries()) if (![4, 9, 20].includes(index)) cell.clientWidth = 0;
  assert.equal(table.press("G", shift), true);
  table.loads();
  finish(window);
  assert.deepEqual([table.seen.selected, table.cells.length, table.seen.scrolls, table.seen.presses], [20, 50, 0, 1]);
  assert.equal(table.body.scrollTop, 7, "a scroll to the end makes DevTools load");
  table.press("g");
  table.press("g");
  assert.deepEqual([table.seen.selected, table.seen.scrolls, window.timer_count()], [4, 0, 0]);
});

test("a Storage table: a filter's hidden rows are skipped, a table that shrinks ends the loads, one row is pressed and no row takes the key and nothing more", async () => {
  const filtered = table_of((await started()).window, 50);
  for (const cell of [...filtered.cells.slice(0, 3), ...filtered.cells.slice(40)]) cell.clientWidth = 0;
  filtered.press("G", shift);
  assert.equal(filtered.seen.selected, 39);
  filtered.press("g");
  filtered.press("g");
  assert.equal(filtered.seen.selected, 3);

  const { window } = await started();
  const shrinks = table_of(window, 400);
  shrinks.press("G", shift);
  shrinks.cells[49]!.remove();
  window.run_timers();
  assert.deepEqual([window.timer_count(), shrinks.seen.presses], [0, 1]);

  for (const count of [1, 0]) {
    const env = await started();
    const small = table_of(env.window, 50);
    for (const cell of small.cells.slice(count)) cell.remove();
    assert.equal(small.press("G", shift), true);
    finish(env.window);
    assert.equal(small.seen.selected, count - 1);
  }
});

test("in Storage the search box and a place outside both lists keep the keys", async () => {
  const { window } = await started();
  const table = table_of(window, 120);
  const field = table.dom.element("input");
  table.list.append(field);
  assert.equal(table.press_at(field, "G", shift), false);
  const outside = table.dom.element("div");
  table.html.append(outside);
  assert.equal(table.press_at(outside, "G", shift), false);
  assert.equal(window.timer_count(), 0);
});

test("in a DevTools window of its own G walks, and the window closed mid-walk takes the walk with it", async () => {
  const { firefox, window } = await started();
  const own = firefox.make_window({ devtools_window: true });
  own.open();
  await settle();
  const list = markup_of(own, 60, 0);
  assert.equal(list.press("G", shift), true);
  own.run_timers();
  assert.equal(list.tree.at, 2);
  own.close();
  assert.equal(own.timer_count(), 0);
  const docked = markup_of(window, 6, 0);
  docked.press("G", shift);
  finish(window);
  assert.equal(docked.tree.at, 5);
});
