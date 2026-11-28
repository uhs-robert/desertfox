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
const SIDEBAR_FILE = "desertfox-sidebar.js";
const SIDEBAR_KEYS = [
  { keys: ["j"], id: "sidebar.down" },
  { keys: ["g", "g"], id: "sidebar.first" },
  { keys: ["<Escape>"], id: "sidebar.leave" },
];
const SIDEBAR_STATE = { ...STATE, sidebar_keys: SIDEBAR_KEYS };
type Make = Parameters<typeof started>[0];
// The gB binding in the sidebar's places is the sidebar feature's, so those tests load it beside chrome hints.
// Keys typed where the focus is, as the sidebar's own listener reads the target.
const typed_at_focus = (run: ReturnType<typeof started>, keys: string[]) => {
  const target = (run.chrome.win as unknown as { document: { commandDispatcher: { focusedElement: unknown } } }).document.commandDispatcher.focusedElement;
  return keys.map((key) => run.chrome.press(key, { target, originalTarget: target }));
};
const type_gb = (run: ReturnType<typeof started>) => typed_at_focus(run, ["g", "B"]);
const with_sidebar = (make: Make, state: Record<string, unknown> = SIDEBAR_STATE) => started(make, { files: [SIDEBAR_FILE], state });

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
  const run = with_sidebar(history);
  const [g, b] = type_gb(run);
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
  const run = with_sidebar(history);
  type_gb(run);
  await run.collect_here(5);
  const sidebar = run.chrome as unknown as ReturnType<typeof history>;
  const rows = run.target_rows();
  await run.draw(5, rows.map(([id], index) => [id!, String.fromCharCode(97 + index)]));
  assert.equal((await run.pick(5, rows[2]![0]!))?.ok, true);
  assert.deepEqual(sidebar.rows.map(({ main }) => main.clicks), [0, 1, 0]);
  assert.deepEqual(sidebar.rows.map(({ remove }) => remove.clicks), [0, 0, 0]);
  assert.equal(run.held(), undefined);
  type_gb(run);
  await run.collect_here(6);
  const again = run.target_rows().slice(-(1 + ROW_COUNT));
  await run.draw(6, again.map(([id], index) => [id!, String.fromCharCode(97 + index)]));
  assert.equal((await run.pick(6, again[0]![0]!))?.ok, true);
  assert.equal(sidebar.header.clicks, 1);
});

test("a row's text never goes to the extension, even with hint mode keys on", async () => {
  const run = with_sidebar(history, { ...SIDEBAR_STATE, hint_mode_keys: [] });
  const sidebar = run.chrome as unknown as ReturnType<typeof history>;
  sidebar.rows.forEach(({ row }, index) => row.setAttribute("title", `Private page ${index}`));
  sidebar.rows.forEach(({ row }) => (row.text = "Private title"));
  type_gb(run);
  await run.collect_here(5);
  assert.equal(run.target_rows().length, 1 + ROW_COUNT);
  assert.deepEqual(run.pushes("chrome_hints.texts"), []);
});

test("the synced tabs panel gets labels too", async () => {
  const run = with_sidebar((firefox) => sidebar_window(firefox, { url: SYNCED_URL }));
  type_gb(run);
  assert.equal((await run.collect_here(5))?.ok, true);
  assert.equal(run.target_rows().length, 1 + ROW_COUNT);
});

test("a panel off the list, one without the system principal and an add-on's sidebar get no start", () => {
  for (const options of [{ url: "chrome://browser/content/webext-panels.xhtml" }, { url: "chrome://browser/content/places/bookmarksSidebar.xhtml" }, { system: false }]) {
    const run = with_sidebar((firefox) => sidebar_window(firefox, options));
    assert.ok(!type_gb(run)[1]!.prevented, JSON.stringify(options));
    assert.deepEqual(run.tokens(), []);
  }
});

test("gB typed in the panel's search box starts nothing", () => {
  const run = with_sidebar((firefox) => {
    const window = sidebar_window(firefox);
    window.focus(window.search);
    return window;
  });
  assert.ok(!type_gb(run).some((event) => event.prevented));
  assert.deepEqual(run.tokens(), []);
});

test("a row that has not rendered its link yet gets no label", async () => {
  const run = with_sidebar((firefox) => {
    const window = sidebar_window(firefox);
    window.rows[1]!.row.openOrClosedShadowRoot = null;
    return window;
  });
  type_gb(run);
  await run.collect_here(5);
  assert.equal(run.target_rows().length, ROW_COUNT);
});

test("the lent sidebar start takes only a whole binding of the state, with a trusted key and the focus in a labelled place", () => {
  const run = with_sidebar(history);
  const sidebar = run.chrome as unknown as ReturnType<typeof history>;
  const lent = (run.firefox.Services.desertfox_browser_module as { page_hints(): { start_sidebar(args: unknown): boolean } }).page_hints();
  const event = { isTrusted: true };
  const ask = (patch: Record<string, unknown> = {}) => lent.start_sidebar({ window: run.chrome.win, event, keys: "g B", ...patch });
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

test("chrome hints alone leave the keys of the panel alone, so the sidebar's gg is never split", () => {
  const panel = started(history);
  assert.ok(!type_gb(panel).some((event) => event.prevented));
  assert.deepEqual(panel.tokens(), []);
  assert.equal(panel.held(), undefined);
});

// A browser window with the vertical strip and the sidebar's strip state, focus on the first tab.
function strip_window(firefox: Firefox) {
  const window = chrome_window(firefox, "navigator:browser", () => undefined);
  const strip = new Node("box", { id: "tabbrowser-tabs" });
  const tabs = [0, 1].map((index) => new Node("tab", { box: box(10, 100 + index * 40, 200, 32) }));
  strip.append(...tabs);
  const vertical = new Node("box", { id: "vertical-tabs" });
  vertical.append(strip);
  window.root.append(vertical);
  const tab_container = { verticalMode: true, ariaFocusableItems: tabs, ariaFocusedItem: null as Node | null };
  window.win.gBrowser = Object.assign(window.win.gBrowser as object, { tabContainer: tab_container }) as never;
  window.own();
  window.focus(tabs[0]!);
  return Object.assign(window, { tabs, tab_container });
}

test("chrome hints alone leave the keys of the vertical strip alone", () => {
  const strip = started(strip_window);
  assert.ok(!type_gb(strip).some((event) => event.prevented));
  assert.deepEqual(strip.tokens(), []);
});

// Both features on one window, with the keydown listeners of the window root in the order that Firefox may call them in.
for (const order of ["chrome hints first", "sidebar first"]) {
  const make = () => {
    const run = with_sidebar(history, { ...SIDEBAR_STATE, hint_mode_keys: [] });
    if (order === "sidebar first") {
      const listeners = run.chrome.window_root.listeners.get("keydown")!;
      const handlers = [...listeners].reverse();
      listeners.clear();
      handlers.forEach((handler) => listeners.add(handler));
    }
    return run;
  };

  test(`${order}: gB starts hints once, and the last key reaches no label until a separate label key`, async () => {
    const run = make();
    const [g, b] = type_gb(run);
    assert.ok(g!.prevented && b!.prevented);
    assert.equal(run.tokens().length, 1);
    assert.equal((await run.collect_here(5))?.ok, true);
    assert.deepEqual(run.pushes("chrome_hints.key"), [], "the B of the binding went out as a label key");
    const rows = run.target_rows();
    await run.draw(5, rows.map(([id], index) => [id!, String.fromCharCode(97 + index)]));
    typed_at_focus(run, ["b"]);
    run.chrome.fire_timers();
    assert.deepEqual(run.pushes("chrome_hints.key").map((args) => args.key), ["b"]);
  });

  test(`${order}: gg moves to the first row of the panel`, () => {
    const run = make();
    run.chrome.press("g", { target: (run.chrome as never as { rows: { row: Node }[] }).rows[0]!.row, originalTarget: (run.chrome as never as { rows: { row: Node }[] }).rows[0]!.row });
    const second = typed_at_focus(run, ["g"])[0]!;
    assert.ok(second.prevented, "the second g reached the page");
    assert.deepEqual(run.tokens(), []);
    assert.equal(run.held(), undefined);
    assert.deepEqual(run.typed, []);
    run.chrome.fire_timers();
    assert.deepEqual(run.typed, ["Home"]);
  });

  test(`${order}: in the vertical strip gg moves to the first tab and gB starts hints`, () => {
    const run = with_sidebar(strip_window, SIDEBAR_STATE);
    if (order === "sidebar first") {
      const listeners = run.chrome.window_root.listeners.get("keydown")!;
      const handlers = [...listeners].reverse();
      listeners.clear();
      handlers.forEach((handler) => listeners.add(handler));
    }
    const strip = run.chrome as unknown as ReturnType<typeof strip_window>;
    strip.tab_container.ariaFocusedItem = strip.tabs[1]!;
    assert.ok(typed_at_focus(run, ["g", "g"]).every((event) => event.prevented), "a g of gg reached Firefox");
    assert.equal(strip.tab_container.ariaFocusedItem, strip.tabs[0]);
    assert.deepEqual(run.tokens(), []);
    assert.ok(typed_at_focus(run, ["g", "B"]).every((event) => event.prevented));
    assert.equal(run.tokens().length, 1);
  });
}

test("gg then B starts nothing, and a binding of three keys is kept and consumed while it matches", async () => {
  const after_gg = with_sidebar(history, { ...SIDEBAR_STATE, chrome_hint_keys: [["g", "x", "B"]] });
  typed_at_focus(after_gg, ["g", "g"]);
  assert.ok(!typed_at_focus(after_gg, ["x"])[0]!.prevented, "gg left a g held, so x joined a binding");
  assert.ok(!typed_at_focus(after_gg, ["B"])[0]!.prevented);
  assert.deepEqual(after_gg.tokens(), []);
  const run2 = with_sidebar(history);
  typed_at_focus(run2, ["g", "g"]);
  assert.ok(!typed_at_focus(run2, ["B"])[0]!.prevented, "gg then B started hints");
  assert.deepEqual(run2.tokens(), []);
  const three = with_sidebar(history, { ...SIDEBAR_STATE, chrome_hint_keys: [["g", "x", "B"]] });
  const events = typed_at_focus(three, ["g", "x", "B"]);
  assert.ok(events.every((event) => event.prevented), "a key of the binding reached another listener");
  assert.equal(three.tokens().length, 1);
  const failed = with_sidebar(history, { ...SIDEBAR_STATE, chrome_hint_keys: [["g", "x", "B"]] });
  typed_at_focus(failed, ["g", "x", "j"]);
  failed.chrome.fire_timers();
  assert.deepEqual(failed.typed, ["ArrowDown"]);
  assert.deepEqual(failed.tokens(), []);
});

test("with vertical tabs gB in the strip labels the window's controls and a tab pick selects the tab", async () => {
  const run = with_sidebar(strip_window);
  const [g, b] = type_gb(run);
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
  const run = with_sidebar((firefox) => {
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
  assert.ok(!type_gb(run).some((event) => event.prevented));
});
