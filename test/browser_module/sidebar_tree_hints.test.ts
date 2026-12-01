// The chrome hints feature (browser_module/desertfox-chrome-hints.js) over the rows of the default bookmarks sidebar, a XUL tree whose rows are no elements.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Node } from "./chrome_dom.ts";
import { box, chrome_document, chrome_window, plain, settle, started, STATE } from "./chrome_windows.ts";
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

type Row = { bookmarkGuid?: string; uri?: string; type?: number };
const ROWS: Row[] = [
  { bookmarkGuid: "folder", uri: "place:parent=folder" },
  { bookmarkGuid: "a", uri: "https://a.example/" },
  { type: SEPARATOR },
  { bookmarkGuid: "b", uri: "https://b.example/" },
  { bookmarkGuid: "c", uri: "https://c.example/" },
  { bookmarkGuid: "d", uri: "https://d.example/" },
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
  const state = { rows, last_visible: 99, first_visible: 0 };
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
    getFirstVisibleRow: () => state.first_visible,
    getLastVisibleRow: () => state.last_visible,
    getCoordsForCellItem: (row: number) => ({ x: 45, y: (row - state.first_visible) * ROW_PITCH, width: 200, height: TEXT_HEIGHT }),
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
const type_binding = (run: ReturnType<typeof with_tree>) => {
  const target = (run.chrome.win as unknown as { document: { commandDispatcher: { focusedElement: unknown } } }).document.commandDispatcher.focusedElement;
  return [";", "c"].map((key) => run.chrome.press(key, { target, originalTarget: target }));
};
const tree_of = (run: ReturnType<typeof with_tree>) => run.chrome as unknown as ReturnType<typeof bookmarks_window>;
// The user's keys spelling the label of rows[index] (labels are a, b, c in order), once the labels have been seen a while.
const type_label = (run: ReturnType<typeof with_tree>, index: number) => {
  run.chrome.clock.now += 301;
  run.chrome.press(String.fromCharCode(97 + index));
};
const pick_row = async (run: ReturnType<typeof with_tree>, rows: number[][], index: number) => {
  type_label(run, index);
  return run.pick(5, rows[index]![0]!);
};
const label_all = async (run: ReturnType<typeof with_tree>, session = 5) => {
  type_binding(run);
  assert.equal((await run.collect_here(session))?.ok, true);
  const rows = run.target_rows();
  await run.draw(session, rows.map(([id], index) => [id!, String.fromCharCode(97 + index)]));
  return rows;
};

test(";c in the bookmarks tree labels the rows that show, in window pixels, and no separator, clipped-away row or row past the last", async () => {
  const run = with_tree();
  const [g, b] = type_binding(run);
  assert.ok(g!.prevented && b!.prevented);
  assert.equal((await run.collect_here(5))?.ok, true);
  const rows = run.target_rows();
  const top = (row: number) => PANEL_TOP + BODY_TOP + row * ROW_PITCH;
  // Rows 0, 1, 3 and 4 (the fifth shows 14 of its 18 pixels). The separator is row 2, and row 5 starts below the body. getLastVisibleRow said 99.
  assert.deepEqual(rows.map((row) => row.slice(1)), [[45, top(0), 200, 18], [45, top(1), 200, 18], [45, top(3), 200, 18], [45, top(4), 200, 14]]);
});

test("the tree's rows send no text, even with hint mode keys on", async () => {
  const run = started((firefox) => bookmarks_window(firefox), { files: [SIDEBAR_FILE], state: { ...SIDEBAR_STATE, hint_mode_keys: [] } });
  type_binding(run);
  await run.collect_here(5);
  assert.equal(run.target_rows().length, 4);
  assert.deepEqual(run.pushes("chrome_hints.texts"), []);
});

test("a pick selects the row, focuses the tree and types Enter, with the window's keys held for that key only", async () => {
  const run = with_tree();
  const rows = await label_all(run);
  const sidebar = tree_of(run);
  sidebar.focus(sidebar.search);
  assert.equal((await pick_row(run, rows, 2))?.ok, true);
  assert.deepEqual(sidebar.selected, [3]);
  assert.equal((sidebar.win as unknown as { document: { commandDispatcher: { focusedElement: unknown } } }).document.commandDispatcher.focusedElement, sidebar.tree);
  assert.deepEqual(run.typed, []);
  run.chrome.fire_timers();
  assert.deepEqual(run.typed, ["Enter"]);
  assert.equal(run.held(), "chrome_hints.typed", "the sidebar's own listener would read the typed Enter as its open key");
  run.chrome.fire_timers();
  assert.equal(run.held(), undefined);
});

test("an Enter that reaches the panel while the pick's hold lasts is left to Firefox, not run as the sidebar's open row", async () => {
  const run = with_tree();
  const rows = await label_all(run);
  await pick_row(run, rows, 0);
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
  sidebar.state.rows = [ROWS[0]!, { bookmarkGuid: "new", uri: "https://new.example/" }, ...ROWS.slice(1)];
  const reply = await pick_row(run, rows, 2);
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
  assert.equal((await pick_row(run, rows, 1))?.ok, true);
  tree_of(run).state.rows = [...ROWS.slice(1), ROWS[0]!];
  run.chrome.fire_timers();
  assert.deepEqual(run.typed, []);
  assert.equal(run.held(), undefined);
  assert.ok(run.firefox.errors.some((line: string) => line.includes("tree row was not opened: the row moved")), "the dropped key left no log");
});

test("a tree whose view now holds other nodes, or that left the document, refuses the pick", async () => {
  const replaced = with_tree();
  const rows = await label_all(replaced);
  tree_of(replaced).tree.view = { ...tree_of(replaced).view, nodeForTreeIndex: () => ({ bookmarkGuid: "other", uri: "https://other.example/" }) } as never;
  assert.equal((await pick_row(replaced, rows, 0))?.ok, false);
  const gone = with_tree();
  const gone_rows = await label_all(gone);
  tree_of(gone).tree.remove();
  assert.equal((await pick_row(gone, gone_rows, 0))?.ok, false);
  assert.deepEqual([...replaced.typed, ...gone.typed], []);
});

test("a tree that scrolled by a whole row moves the labels up and leaves the row that left the view with no label and no pick", async () => {
  const run = with_tree();
  const rows = await label_all(run);
  const sidebar = tree_of(run);
  sidebar.state.first_visible = 1;
  const draw_again = async (gen: number) => {
    run.send("chrome_hints.draw", { session: 5, gen, part: 0, parts: 1, typed: "", labels: JSON.stringify(rows.map(([id], index) => [id, String.fromCharCode(97 + index)])) });
    await new Promise((resolve) => setImmediate(resolve));
  };
  await draw_again(2);
  const top = (row: number) => PANEL_TOP + BODY_TOP + (row - 1) * ROW_PITCH;
  assert.deepEqual(run.chrome.labels().map((label) => label.top), [top(1), top(3), top(4)].map((value) => `${value}px`), "row 0 kept a label at its old place");
  const reply = await pick_row(run, rows, 0);
  assert.equal(reply?.ok, false);
  assert.deepEqual(sidebar.selected, []);
  run.chrome.fire_timers();
  assert.deepEqual(run.typed, []);
});

test("a ;c pick of a row that scrolled one row and stays in view types nothing", async () => {
  const run = with_tree();
  const rows = await label_all(run);
  const sidebar = tree_of(run);
  // Row 1 stays in view, one row higher than its label.
  sidebar.state.first_visible = 1;
  assert.equal((await pick_row(run, rows, 1))?.error, "The hint's target moved");
  assert.deepEqual(sidebar.selected, []);
  run.chrome.fire_timers();
  assert.deepEqual(run.typed, []);
});

test("a row scrolled out of the visible range is refused at the pick even when its index still names its node", async () => {
  const run = with_tree();
  const rows = await label_all(run);
  type_label(run, 0);
  tree_of(run).state.first_visible = 1;
  assert.equal((await run.pick(5, rows[0]![0]!))?.ok, false);
});

test(";c in a tree scrolled down starts at the first visible row", async () => {
  const run = with_tree();
  tree_of(run).state.first_visible = 2;
  type_binding(run);
  assert.equal((await run.collect_here(5))?.ok, true);
  const top = (row: number) => PANEL_TOP + BODY_TOP + (row - 2) * ROW_PITCH;
  // Row 2 is the separator, rows 3 and 4 show whole, row 5 is cut by the body.
  assert.deepEqual(run.target_rows().map((row) => row.slice(2, 3)), [[top(3)], [top(4)], [top(5)]]);
});

test("a pick with no typed label opens nothing, so an extension message alone cannot open a bookmark", async () => {
  const run = with_tree();
  const rows = await label_all(run);
  const reply = await run.pick(5, rows[0]![0]!);
  assert.equal(reply?.ok, false);
  assert.deepEqual(tree_of(run).selected, []);
  run.chrome.fire_timers();
  assert.deepEqual(run.typed, []);
});

test("a bookmark of the same address with another guid taking the index refuses the pick", async () => {
  const run = with_tree();
  const rows = await label_all(run);
  const sidebar = tree_of(run);
  sidebar.state.rows = [ROWS[0]!, ROWS[1]!, ROWS[2]!, { bookmarkGuid: "copy", uri: "https://b.example/" }, ...ROWS.slice(4)];
  const reply = await pick_row(run, rows, 2);
  assert.equal(reply?.ok, false);
  assert.match(String(reply?.error), /moved/);
});

test("a key-held start that began before the typed Enter keeps its hold, and the Enter is dropped", async () => {
  const run = with_tree();
  const rows = await label_all(run);
  assert.equal((await pick_row(run, rows, 1))?.ok, true);
  const core = run.firefox.Services.desertfox_browser_module as { hold_keys(win: unknown, owner: string): boolean };
  assert.equal(core.hold_keys(run.chrome.win, "chrome_hints"), true);
  run.chrome.fire_timers();
  run.chrome.fire_timers();
  assert.deepEqual(run.typed, []);
  assert.equal(run.held(), "chrome_hints");
});

test("an empty tree, a tree with no body and a search box focus give nothing to label", async () => {
  const empty = with_tree({ rows: [] });
  type_binding(empty);
  assert.equal((await empty.collect_here(5))?.ok, false);
  const typed_in_search = with_tree();
  const sidebar = tree_of(typed_in_search);
  sidebar.focus(sidebar.search);
  assert.ok(!type_binding(typed_in_search).some((event) => event.prevented));
  assert.deepEqual(typed_in_search.tokens(), []);
});

// ---- Page hint keys over the tree: a link action takes a row's bookmark address, read from its node at the pick.

const PAGE_STATE = { ...SIDEBAR_STATE, page_hints: true, tree: { children: {}, hint_keys: ["F", "; y"] } };

function page_tree(rows: Row[] = ROWS) {
  const run = started((firefox) => bookmarks_window(firefox, { rows }), { files: [SIDEBAR_FILE], state: PAGE_STATE });
  const opened: string[] = [];
  Object.assign((run.chrome.win as unknown as { gBrowser: object }).gBrowser, { selectedTab: { userContextId: 0 }, addTab: (address: string) => (opened.push(address), {}) });
  Object.assign(run.firefox.Services.scriptSecurityManager as object, { createNullPrincipal: () => ({}) });
  const press = (keys: string[]) => keys.map((key) => run.chrome.press(key, { target: tree_of(run).tree, originalTarget: tree_of(run).tree }));
  const collect = async (action: string, more: Record<string, unknown> = {}) => {
    const id = run.send("page_hints.collect", { session: 5, start: run.pushes("page_hints.want").at(-1)?.start, action, colors: "", ...more });
    await settle();
    return run.reply(id);
  };
  const labelled = async () => {
    const rows_now = run.target_rows();
    await run.draw(5, rows_now.map(([id], index) => [id!, String.fromCharCode(97 + index)]));
    return rows_now;
  };
  return { ...run, opened, press, collect, labelled };
}

test("F in the bookmarks tree labels only the bookmarks with a web address, and a pick opens the bookmark's address without typing Enter", async () => {
  const run = page_tree([...ROWS.slice(0, 4), { bookmarkGuid: "js", uri: "javascript:alert(1)" }]);
  assert.ok(run.press(["F"])[0]!.prevented);
  assert.equal((await run.collect("tab"))?.ok, true);
  const rows = await run.labelled();
  const top = (row: number) => PANEL_TOP + BODY_TOP + row * ROW_PITCH;
  // Not the folder (row 0), the separator (row 2) or the javascript: bookmark (row 4).
  assert.deepEqual(rows.map((row) => row[2]), [top(1), top(3)]);
  assert.equal((await pick_row(run, rows, 1))?.ok, true);
  assert.deepEqual(run.opened, ["https://b.example/"]);
  assert.deepEqual(tree_of(run).selected, [], "the pick selected the row as follow does");
  run.chrome.fire_timers();
  assert.deepEqual(run.typed, [], "the pick typed Enter");
  assert.equal(JSON.stringify(run.from_module()).includes("b.example"), false, "the address crossed to the extension");
});

test("a yank of a bookmark row leaves its address for page_links.read, and a folder gets no label", async () => {
  const run = page_tree();
  run.press([";", "y"]);
  assert.equal((await run.collect("yank", { filter: "links" }))?.ok, true);
  const rows = await run.labelled();
  assert.equal(rows.length, 3, "the folder or the separator got a label");
  assert.equal((await pick_row(run, rows, 0))?.ok, true);
  const core = run.firefox.Services.desertfox_browser_module as { take_picked_links(tag: number, tab?: unknown): unknown };
  assert.deepEqual(JSON.parse(JSON.stringify(core.take_picked_links(5, (run.chrome.win as unknown as { gBrowser: { selectedTab: unknown } }).gBrowser.selectedTab))), [["https://a.example/", ""]]);
});

test("a tree row that moved, scrolled out or scrolled one row between the collect and the pick opens nothing", async () => {
  const moved = page_tree();
  moved.press(["F"]);
  await moved.collect("tab");
  const rows = await moved.labelled();
  tree_of(moved).state.rows = [{ bookmarkGuid: "new", uri: "https://new.example/" }, ...ROWS];
  assert.equal((await pick_row(moved, rows, 0))?.error, "The hint's target moved");
  const scrolled = page_tree();
  scrolled.press(["F"]);
  await scrolled.collect("tab");
  const scrolled_rows = await scrolled.labelled();
  tree_of(scrolled).state.first_visible = 3;
  assert.equal((await pick_row(scrolled, scrolled_rows, 0))?.error, "The hint's target moved");
  const one_row = page_tree();
  one_row.press(["F"]);
  await one_row.collect("tab");
  const one_row_rows = await one_row.labelled();
  // Row 1 stays in view, one row higher than its label.
  tree_of(one_row).state.first_visible = 1;
  assert.equal((await pick_row(one_row, one_row_rows, 0))?.error, "The hint's target moved");
  assert.deepEqual([...moved.opened, ...scrolled.opened, ...one_row.opened], []);
});

test("r in the bookmarks tree reads the rows again: a row that moved keeps its id, also where two rows show one address", async () => {
  const run = started((firefox) => bookmarks_window(firefox), { files: [SIDEBAR_FILE], state: { ...SIDEBAR_STATE, hint_reload: true } });
  const rows = await label_all(run);
  run.chrome.clock.now += 301;
  const sidebar = tree_of(run);
  sidebar.state.rows = [ROWS[0]!, { bookmarkGuid: "new", uri: "https://new.example/" }, ...ROWS.slice(1)];
  const target = sidebar.tree;
  run.chrome.press("r", { target, originalTarget: target });
  assert.equal((plain(await run.reload(5, 1)) as { value?: string }).value, "sent");
  const again = run.read_rows(5, 1);
  assert.equal(again[0]![0], rows[0]![0]);
  assert.equal(again[2]![0], rows[1]![0], "the row that moved down got another id");
  assert.ok(again[1]![0]! > rows.at(-1)![0]!, "a new row took an old id");
  assert.equal(new Set(again.map(([id]) => id)).size, again.length);
  await run.draw(5, again.map(([id], index) => [id!, "sdfg"[index]!]), 2, { read: 1 });
  run.chrome.clock.now += 301;
  run.chrome.press("f", { target, originalTarget: target });
  assert.equal((await run.pick(5, again[2]![0]!))?.ok, true);
  assert.deepEqual(sidebar.selected, [2]);

  const twins = started((firefox) => bookmarks_window(firefox, { rows: [{ uri: "https://twin.example/" }, { uri: "https://twin.example/" }] as Row[] }), { files: [SIDEBAR_FILE], state: { ...SIDEBAR_STATE, hint_reload: true } });
  const both = await label_all(twins);
  twins.chrome.press("r", { target: tree_of(twins).tree, originalTarget: tree_of(twins).tree });
  await twins.reload(5, 1);
  assert.deepEqual(twins.read_rows(5, 1), both);
});

test("a rapid copy in the bookmarks tree has no late read", async () => {
  const run = started((firefox) => bookmarks_window(firefox), { files: [SIDEBAR_FILE], state: { ...PAGE_STATE, hint_reload: true } });
  for (const key of [";", "y"]) run.chrome.press(key, { target: tree_of(run).tree, originalTarget: tree_of(run).tree });
  run.send("page_hints.collect", { session: 5, start: run.pushes("page_hints.want").at(-1)?.start, action: "yank", colors: "", filter: "links", rapid: 1 });
  await settle();
  const rows = run.target_rows();
  await run.draw(5, rows.map(([id], index) => [id!, String.fromCharCode(97 + index)]));
  assert.equal((await pick_row(run, rows, 0))?.ok, true);
  assert.equal(run.held(), "chrome_hints", "the session is not rapid");
  tree_of(run).state.rows = [{ bookmarkGuid: "new", uri: "https://new.example/" }, ...ROWS];
  run.chrome.pass_time(250);
  await settle();
  assert.deepEqual(run.read_rows(5, 1), []);
});
