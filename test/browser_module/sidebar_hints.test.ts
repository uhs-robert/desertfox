// The chrome hints feature (browser_module/desertfox-chrome-hints.js) over the rows of the revamped sidebar panels and from the vertical tab strip.
// The sidebar's own hand-off of the binding is tested in sidebar.test.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Node } from "./chrome_dom.ts";
import { box, chrome_document, chrome_window, started, STATE } from "./chrome_windows.ts";
import type { Firefox } from "./chrome_windows.ts";

const HISTORY_URL = "chrome://browser/content/sidebar/sidebar-history.html";
const SYNCED_URL = "chrome://browser/content/sidebar/sidebar-syncedtabs.html";
const ROW_COUNT = 3;

// A row of the revamped panels: the main link and a delete button in the row's closed shadow root, the link filling the row as in Firefox.
function tab_row(top: number) {
  const row = new Node("sidebar-tab-row", { box: box(0, top, 290, 32) });
  const shadow = new Node("#shadow");
  const main = new Node("a", { id: "fxview-tab-row-main", box: box(0, top, 250, 32) });
  const remove = new Node("moz-button", { id: "fxview-tab-row-secondary-button", box: box(250, top, 40, 32) });
  shadow.append(main, remove);
  row.openOrClosedShadowRoot = shadow;
  shadow.host = row;
  return { row, main, remove };
}

// A browser window whose sidebar shows `url` at (0, 100), 300 wide, with a group header and ROW_COUNT rows and one row far below the view.
function sidebar_window(firefox: Firefox, { url = HISTORY_URL, system = true, panel_focus = true } = {}) {
  const window = chrome_window(firefox, "navigator:browser", () => undefined);
  const frame = Object.assign(new Node("browser", { box: box(0, 100, 300, 700) }), { clientLeft: 0, clientTop: 0 });
  window.root.append(frame);
  const view = Object.assign(new Node("#panelwindow"), { innerWidth: 300, innerHeight: 700, browsingContext: { embedderElement: frame, fullZoom: 1 } });
  const panel_root = new Node("html");
  const header = new Node("summary", { box: box(0, 0, 290, 24) });
  const rows = Array.from({ length: ROW_COUNT }, (_, index) => tab_row(30 + index * 40));
  const far = tab_row(5000);
  const search = new Node("input", { id: "search-box", box: box(0, 600, 290, 24) });
  panel_root.append(header, ...[...rows, far].map(({ row }) => row), search);
  const panel = chrome_document(panel_root, view, url);
  Object.assign(panel.document, { nodePrincipal: { isSystemPrincipal: system } });
  panel.own();
  window.own();
  const sidebar_browser = { isRemoteBrowser: false, contentDocument: panel.document };
  Object.assign(window.win, { SidebarController: { browser: sidebar_browser } });
  if (panel_focus) window.focus(rows[0]!.row);
  return { ...window, panel, header, rows, far, search, sidebar_browser };
}

const history = (firefox: Firefox) => sidebar_window(firefox);

test("gB with the focus in the history list labels the visible rows and the group header, and not the delete buttons or a row below the view", async () => {
  const run = started(history);
  const [g, b] = run.type_binding();
  assert.ok(g!.prevented && b!.prevented);
  const reply = await run.collect_here(5);
  assert.equal(reply?.ok, true, JSON.stringify(reply));
  const sidebar = run.chrome as unknown as ReturnType<typeof history>;
  const rows = run.target_rows();
  assert.equal(rows.length, 1 + ROW_COUNT, "a delete button, a hidden row or the header got no label, or one is missing");
  assert.deepEqual(rows.map((row) => row.slice(1, 3)), [[0, 100], [0, 130], [0, 170], [0, 210]], "the boxes are not in the window's pixels");
  assert.equal(sidebar.panel.document.querySelectorAll("sidebar-tab-row").length, ROW_COUNT + 1);
});

test("a row pick clicks the row's own link once, never its delete button, and picking the header folds it", async () => {
  const run = started(history);
  run.type_binding();
  await run.collect_here(5);
  const sidebar = run.chrome as unknown as ReturnType<typeof history>;
  const rows = run.target_rows();
  await run.draw(5, rows.map(([id], index) => [id!, String.fromCharCode(97 + index)]));
  assert.equal((await run.pick(5, rows[2]![0]!))?.ok, true);
  assert.deepEqual(sidebar.rows.map(({ main }) => main.clicks), [0, 1, 0]);
  assert.deepEqual(sidebar.rows.map(({ remove }) => remove.clicks), [0, 0, 0]);
  assert.equal(run.held(), undefined);
  run.type_binding();
  await run.collect_here(6);
  const again = run.target_rows().slice(-(1 + ROW_COUNT));
  await run.draw(6, again.map(([id], index) => [id!, String.fromCharCode(97 + index)]));
  assert.equal((await run.pick(6, again[0]![0]!))?.ok, true);
  assert.equal(sidebar.header.clicks, 1);
});

test("a row's text never goes to the extension, even with hint mode keys on", async () => {
  const run = started(history, { state: { ...STATE, hint_mode_keys: [] } });
  const sidebar = run.chrome as unknown as ReturnType<typeof history>;
  sidebar.rows.forEach(({ row }, index) => row.setAttribute("title", `Private page ${index}`));
  sidebar.rows.forEach(({ row }) => (row.text = "Private title"));
  run.type_binding();
  await run.collect_here(5);
  assert.equal(run.target_rows().length, 1 + ROW_COUNT);
  assert.deepEqual(run.pushes("chrome_hints.texts"), []);
});

test("the synced tabs panel gets labels too", async () => {
  const run = started((firefox) => sidebar_window(firefox, { url: SYNCED_URL }));
  run.type_binding();
  assert.equal((await run.collect_here(5))?.ok, true);
  assert.equal(run.target_rows().length, 1 + ROW_COUNT);
});

test("a panel off the list, one without the system principal and an add-on's sidebar get no start", () => {
  for (const options of [{ url: "chrome://browser/content/webext-panels.xhtml" }, { url: "chrome://browser/content/places/bookmarksSidebar.xhtml" }, { system: false }]) {
    const run = started((firefox) => sidebar_window(firefox, options));
    assert.ok(!run.type_binding().some((event) => event.prevented), JSON.stringify(options));
    assert.deepEqual(run.tokens(), []);
  }
});

test("gB typed in the panel's search box starts nothing", () => {
  const run = started((firefox) => {
    const window = sidebar_window(firefox);
    window.focus(window.search);
    return window;
  });
  assert.ok(!run.type_binding().some((event) => event.prevented));
  assert.deepEqual(run.tokens(), []);
});

test("a row that has not rendered its link yet gets no label", async () => {
  const run = started((firefox) => {
    const window = sidebar_window(firefox);
    window.rows[1]!.row.openOrClosedShadowRoot = null;
    return window;
  });
  run.type_binding();
  await run.collect_here(5);
  assert.equal(run.target_rows().length, ROW_COUNT);
});

test("the lent start takes the sidebar's browser only for a whole binding of the state, with a trusted key and the focus in a labelled place", () => {
  const run = started(history);
  const sidebar = run.chrome as unknown as ReturnType<typeof history>;
  const lent = (run.firefox.Services.desertfox_browser_module as { page_hints(): { start(args: unknown): boolean } }).page_hints();
  const event = { isTrusted: true };
  const ask = (patch: Record<string, unknown> = {}) => lent.start({ window: run.chrome.win, browser: sidebar.sidebar_browser, event, keys: "g B", count: 0, ...patch });
  assert.equal(ask({ keys: "g x" }), false);
  assert.equal(ask({ event: { isTrusted: false } }), false);
  assert.deepEqual(run.tokens(), []);
  run.chrome.focus(sidebar.search);
  assert.equal(ask(), false, "a start from the search box");
  run.chrome.focus(sidebar.rows[0]!.row);
  assert.equal(ask(), true);
  assert.equal(run.held(), "chrome_hints");
  assert.equal(run.tokens().length, 1);
});

test("with vertical tabs gB in the strip labels the window's controls and a tab pick selects the tab", async () => {
  const run = started((firefox) => {
    const window = chrome_window(firefox, "navigator:browser", () => undefined);
    const strip = new Node("box", { id: "tabbrowser-tabs" });
    const tabs = [0, 1].map((index) => new Node("tab", { box: box(10, 100 + index * 40, 200, 32) }));
    strip.append(...tabs);
    const vertical = new Node("box", { id: "vertical-tabs" });
    vertical.append(strip);
    window.root.append(vertical);
    window.win.gBrowser = Object.assign(window.win.gBrowser as object, { tabContainer: { verticalMode: true } }) as never;
    window.own();
    window.focus(tabs[0]!);
    return Object.assign(window, { tabs });
  });
  const [g, b] = run.type_binding();
  assert.ok(g!.prevented && b!.prevented);
  assert.equal((await run.collect_here(5))?.ok, true);
  const rows = run.target_rows();
  assert.equal(rows.length, 2);
  await run.draw(5, rows.map(([id], index) => [id!, String.fromCharCode(97 + index)]));
  assert.equal((await run.pick(5, rows[1]![0]!))?.ok, true);
  const chrome = run.chrome as unknown as { tabs: Node[]; win: { gBrowser: { selectedTab: unknown } } };
  assert.equal(chrome.win.gBrowser.selectedTab, chrome.tabs[1]);
});

test("the horizontal strip keeps its keys", () => {
  const run = started((firefox) => {
    const window = chrome_window(firefox, "navigator:browser", () => undefined);
    const strip = new Node("box", { id: "tabbrowser-tabs" });
    const tab = new Node("tab", { box: box(10, 10, 100, 30) });
    strip.append(tab);
    window.root.append(strip);
    window.win.gBrowser = Object.assign(window.win.gBrowser as object, { tabContainer: { verticalMode: false } }) as never;
    window.own();
    window.focus(tab);
    return window;
  });
  assert.ok(!run.type_binding().some((event) => event.prevented));
});
