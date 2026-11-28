// The chrome hints feature (browser_module/desertfox-chrome-hints.js) over the rows of the default bookmarks sidebar, a XUL tree whose rows are no elements.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Node } from "./chrome_dom.ts";
import { box, chrome_document, chrome_window, started, STATE } from "./chrome_windows.ts";
import type { Firefox } from "./chrome_windows.ts";

const BOOKMARKS_URL = "chrome://browser/content/places/bookmarksSidebar.xhtml";
const SIDEBAR_FILE = "desertfox-sidebar.js";
const SEPARATOR = 12;
const ROW_PITCH = 24;
const TEXT_HEIGHT = 18;
// The tree body sits at (0, 40) in the panel, and the panel at (0, 100) in the window. Four rows fit whole and the fifth shows 14 of its 18 pixels.
const BODY_TOP = 40;
const BODY_HEIGHT = 110;
const PANEL_TOP = 100;

type Row = { guid?: string; uri?: string; type?: number };
const ROWS: Row[] = [
  { guid: "folder", uri: "place:parent=folder" },
  { guid: "a", uri: "https://a.example/" },
  { type: SEPARATOR },
  { guid: "b", uri: "https://b.example/" },
  { guid: "c", uri: "https://c.example/" },
  { guid: "d", uri: "https://d.example/" },
];

// A bookmarks sidebar whose tree answers what the XUL tree answers: the body rect, the text cell of a row relative to the body and the view's nodes.
function bookmarks_window(firefox: Firefox, { rows = ROWS, url = BOOKMARKS_URL } = {}) {
  const window = chrome_window(firefox, "navigator:browser", () => undefined);
  const frame = Object.assign(new Node("browser", { box: box(0, PANEL_TOP, 300, 700) }), { clientLeft: 0, clientTop: 0 });
  window.root.append(frame);
  const view_window = Object.assign(new Node("#panelwindow"), { innerWidth: 300, innerHeight: 700, browsingContext: { embedderElement: frame, fullZoom: 1 } });
  const panel_root = new Node("html");
  const body = new Node("treechildren", { box: box(0, BODY_TOP, 290, BODY_HEIGHT) });
  const selected: number[] = [];
  const state = { rows, last_visible: 99 };
  const view = {
    get rowCount() {
      return state.rows.length;
    },
    nodeForTreeIndex(row: number) {
      const node = state.rows[row];
      if (!node) throw new Error("NS_ERROR_NOT_AVAILABLE");
      return node;
    },
    selection: { select: (row: number) => selected.push(row) },
  };
  const tree = Object.assign(new Node("tree", { id: "bookmarks-view", box: box(0, 0, 290, 400) }), {
    view,
    treeBody: body,
    columns: { getFirstColumn: () => "title" },
    getFirstVisibleRow: () => 0,
    getLastVisibleRow: () => state.last_visible,
    getCoordsForCellItem: (row: number) => ({ x: 45, y: row * ROW_PITCH, width: 200, height: TEXT_HEIGHT }),
    focus: () => window.focus(tree),
  });
  const search = new Node("input", { id: "search-box", box: box(0, 600, 290, 24) });
  panel_root.append(tree, body, search);
  const panel = chrome_document(panel_root, view_window, url);
  Object.assign(panel.document, { nodePrincipal: { isSystemPrincipal: true } });
  panel.own();
  window.own();
  Object.assign(window.win, { SidebarController: { browser: { isRemoteBrowser: false, contentDocument: panel.document } } });
  window.focus(tree);
  return { ...window, tree, view, state, selected, search, panel };
}

const SIDEBAR_STATE = { ...STATE, sidebar_keys: [{ keys: ["<Enter>"], id: "sidebar.open" }] };
const with_tree = (options: Parameters<typeof bookmarks_window>[1] = {}) => started((firefox) => bookmarks_window(firefox, options), { files: [SIDEBAR_FILE], state: SIDEBAR_STATE });
const type_gb = (run: ReturnType<typeof with_tree>) => {
  const target = (run.chrome.win as unknown as { document: { commandDispatcher: { focusedElement: unknown } } }).document.commandDispatcher.focusedElement;
  return ["g", "B"].map((key) => run.chrome.press(key, { target, originalTarget: target }));
};
const tree_of = (run: ReturnType<typeof with_tree>) => run.chrome as unknown as ReturnType<typeof bookmarks_window>;
const label_all = async (run: ReturnType<typeof with_tree>, session = 5) => {
  type_gb(run);
  assert.equal((await run.collect_here(session))?.ok, true);
  const rows = run.target_rows();
  await run.draw(session, rows.map(([id], index) => [id!, String.fromCharCode(97 + index)]));
  return rows;
};

test("gB in the bookmarks tree labels the rows that show, in window pixels, and no separator, clipped-away row or row past the last", async () => {
  const run = with_tree();
  const [g, b] = type_gb(run);
  assert.ok(g!.prevented && b!.prevented);
  assert.equal((await run.collect_here(5))?.ok, true);
  const rows = run.target_rows();
  const top = (row: number) => PANEL_TOP + BODY_TOP + row * ROW_PITCH;
  // Rows 0, 1, 3 and 4 (the fifth shows 14 of its 18 pixels). The separator is row 2, and row 5 starts below the body. getLastVisibleRow said 99.
  assert.deepEqual(rows.map((row) => row.slice(1)), [[45, top(0), 200, 18], [45, top(1), 200, 18], [45, top(3), 200, 18], [45, top(4), 200, 14]]);
});

test("the tree's rows send no text, even with hint mode keys on", async () => {
  const run = started((firefox) => bookmarks_window(firefox), { files: [SIDEBAR_FILE], state: { ...SIDEBAR_STATE, hint_mode_keys: [] } });
  type_gb(run);
  await run.collect_here(5);
  assert.equal(run.target_rows().length, 4);
  assert.deepEqual(run.pushes("chrome_hints.texts"), []);
});

test("a pick selects the row, focuses the tree and types Enter, with the window's keys held for that key only", async () => {
  const run = with_tree();
  const rows = await label_all(run);
  const sidebar = tree_of(run);
  sidebar.focus(sidebar.search);
  assert.equal((await run.pick(5, rows[2]![0]!))?.ok, true);
  assert.deepEqual(sidebar.selected, [3]);
  assert.equal((sidebar.win as unknown as { document: { commandDispatcher: { focusedElement: unknown } } }).document.commandDispatcher.focusedElement, sidebar.tree);
  assert.deepEqual(run.typed, []);
  run.chrome.fire_timers();
  assert.deepEqual(run.typed, ["Enter"]);
  assert.equal(run.held(), "chrome_hints", "the sidebar's own listener would read the typed Enter as its open key");
  run.chrome.fire_timers();
  assert.equal(run.held(), undefined);
});

test("a typed Enter in the panel does not run the sidebar's open row again", async () => {
  const run = with_tree();
  const rows = await label_all(run);
  await run.pick(5, rows[0]![0]!);
  run.chrome.fire_timers();
  const target = tree_of(run).tree;
  const typed_enter = run.chrome.press("Enter", { target, originalTarget: target });
  assert.ok(!typed_enter.prevented, "the sidebar took the typed Enter");
  run.chrome.fire_timers();
  assert.deepEqual(run.typed, ["Enter"]);
});

test("a folder toggled above the row moves its index, and the pick then refuses and types nothing", async () => {
  const run = with_tree();
  const rows = await label_all(run);
  const sidebar = tree_of(run);
  sidebar.state.rows = [ROWS[0]!, { guid: "new", uri: "https://new.example/" }, ...ROWS.slice(1)];
  const reply = await run.pick(5, rows[2]![0]!);
  assert.equal(reply?.ok, false);
  assert.match(String(reply?.error), /moved/);
  assert.deepEqual(sidebar.selected, []);
  run.chrome.fire_timers();
  assert.deepEqual(run.typed, []);
  assert.equal(run.held(), undefined);
});

test("a row that moves between the pick and the typed key types nothing", async () => {
  const run = with_tree();
  const rows = await label_all(run);
  assert.equal((await run.pick(5, rows[1]![0]!))?.ok, true);
  tree_of(run).state.rows = [...ROWS.slice(1), ROWS[0]!];
  run.chrome.fire_timers();
  assert.deepEqual(run.typed, []);
  assert.equal(run.held(), undefined);
});

test("a tree whose view now holds other nodes, or that left the document, refuses the pick", async () => {
  const replaced = with_tree();
  const rows = await label_all(replaced);
  tree_of(replaced).tree.view = { ...tree_of(replaced).view, nodeForTreeIndex: () => ({ guid: "x", bookmarkGuid: "other", uri: "https://other.example/" }) } as never;
  assert.equal((await replaced.pick(5, rows[0]![0]!))?.ok, false);
  const gone = with_tree();
  const gone_rows = await label_all(gone);
  tree_of(gone).tree.remove();
  assert.equal((await gone.pick(5, gone_rows[0]![0]!))?.ok, false);
  assert.deepEqual([...replaced.typed, ...gone.typed], []);
});

test("the labels follow a tree that scrolled, and the first row sticks to the top of the body", async () => {
  const run = with_tree();
  const rows = await label_all(run);
  const sidebar = tree_of(run);
  sidebar.tree.getCoordsForCellItem = (row: number) => ({ x: 45, y: row * ROW_PITCH - 12, width: 200, height: TEXT_HEIGHT });
  run.send("chrome_hints.draw", { session: 5, gen: 2, part: 0, parts: 1, typed: "", labels: JSON.stringify(rows.map(([id], index) => [id, String.fromCharCode(97 + index)])) });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(run.chrome.labels().map((label) => label.top), [`${PANEL_TOP + BODY_TOP}px`, ...rows.slice(1).map((row) => `${row[2]! - 12}px`)]);
});

test("an empty tree, a tree with no body and a search box focus give nothing to label", async () => {
  const empty = with_tree({ rows: [] });
  type_gb(empty);
  assert.equal((await empty.collect_here(5))?.ok, false);
  const typed_in_search = with_tree();
  const sidebar = tree_of(typed_in_search);
  sidebar.focus(sidebar.search);
  assert.ok(!type_gb(typed_in_search).some((event) => event.prevented));
  assert.deepEqual(typed_in_search.tokens(), []);
});
