// The focus edge: the module marks the window and the one focused region with `desertfox-focus`, follows the focus, and takes the mark off with the region, the setting and the window.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BAR_CONFIG, create_bar_fixture, FakeNode } from "./statusbar_window.ts";

const state_with = (bar: Record<string, unknown> = BAR_CONFIG) => ({ v: 1, enabled: true, keys: [], tabs: { "1": { mode: "normal", live: true } }, bar });

// A chrome element of the main document. `closest` answers only for the selectors the test gives it.
function chrome_element(fixture: ReturnType<typeof create_bar_fixture>, local_name: string, options: { classes?: string[]; closest?: Record<string, FakeNode> } = {}) {
  const node = new FakeNode("el") as FakeNode & Record<string, unknown>;
  Object.assign(node, {
    localName: local_name,
    ownerDocument: fixture.win.document,
    classList: { contains: (name: string) => (options.classes ?? []).includes(name) },
    closest: (selector: string) => options.closest?.[selector] ?? null,
  });
  return node;
}

// An element inside a frame of this process, as the sidebar's search box or the toolbox's console input is: its document's window names the frame element.
function framed_element(frame: unknown) {
  return { ownerDocument: { defaultView: { frameElement: frame } } };
}

function started(options = {}, bar: Record<string, unknown> = BAR_CONFIG) {
  const fixture = create_bar_fixture(options);
  fixture.firefox.start_extension({ private_access: true });
  fixture.load();
  const win = fixture.win as Record<string, any>;
  win.SidebarController = { isOpen: false };
  win.gBrowser.activeSplitView = null;
  win.gBrowser.docked = null as unknown;
  win.gBrowser.getBrowserContainer = () => ({ querySelector: () => win.gBrowser.docked });
  const sidebar_box = chrome_element(fixture, "vbox");
  sidebar_box.id = "sidebar-box";
  const sidebar_browser = chrome_element(fixture, "browser", { closest: { "#sidebar-box": sidebar_box } });
  const strip = chrome_element(fixture, "box");
  strip.id = "vertical-tabs";
  const strip_tab = chrome_element(fixture, "tab", { closest: { "#vertical-tabs": strip } });
  const toolbox = chrome_element(fixture, "browser", { classes: ["devtools-toolbox-iframe"] });
  const page = fixture.tabs[0]!.browser as Record<string, unknown>;
  Object.assign(page, { ownerDocument: fixture.win.document, classList: { contains: () => false }, closest: () => null });
  // Any read of the page's content fails the test, as the module must never make one.
  for (const name of ["contentDocument", "contentWindow", "contentPrincipal"]) Object.defineProperty(page, name, { get: () => assert.fail(`the module read ${name} of a page`) });
  fixture.firefox.write_state(state_with(bar));
  fixture.run_frames();
  const focus = (element: unknown) => {
    (fixture.win.document as { commandDispatcher: { focusedElement: unknown } }).commandDispatcher.focusedElement = element;
    fixture.window.fire("focusin");
    fixture.run_frames();
  };
  const marks = () => ({ root: fixture.root.getAttribute("desertfox-focus"), sidebar: sidebar_box.getAttribute("desertfox-focus"), strip: strip.getAttribute("desertfox-focus"), toolbox: toolbox.getAttribute("desertfox-focus"), page: (page as { getAttribute: (name: string) => string | null }).getAttribute("desertfox-focus") });
  return { fixture, win, focus, marks, sidebar_inner: framed_element(sidebar_browser), toolbox_inner: framed_element(toolbox), strip_tab, page, toolbox, sidebar_box, strip };
}

const NONE = { root: null, sidebar: null, strip: null, toolbox: null, page: null };

test("the mark moves with the focus: page, sidebar, DevTools and back", () => {
  const edge = started();
  edge.win.SidebarController.isOpen = true;
  edge.win.gBrowser.docked = edge.toolbox;
  edge.focus(edge.page);
  assert.deepEqual(edge.marks(), { ...NONE, root: "page", page: "page" });
  edge.focus(edge.sidebar_inner);
  assert.deepEqual(edge.marks(), { ...NONE, root: "sidebar", sidebar: "sidebar" });
  edge.focus(edge.toolbox_inner);
  assert.deepEqual(edge.marks(), { ...NONE, root: "devtools", toolbox: "devtools" });
  edge.focus(edge.strip_tab);
  assert.deepEqual(edge.marks(), { ...NONE, root: "strip", strip: "strip" });
  edge.focus(edge.page);
  assert.deepEqual(edge.marks(), { ...NONE, root: "page", page: "page" });
});

test("a lone page has no edge, and the page gets one only while the sidebar or a docked toolbox is open", () => {
  const edge = started();
  edge.focus(edge.page);
  assert.deepEqual(edge.marks(), NONE);
  edge.win.SidebarController.isOpen = true;
  edge.focus(edge.page);
  assert.equal(edge.marks().page, "page");
  edge.win.SidebarController.isOpen = false;
  edge.win.gBrowser.docked = edge.toolbox;
  edge.focus(edge.page);
  assert.equal(edge.marks().page, "page");
});

test("the mark leaves when the sidebar or the toolbox closes", () => {
  const edge = started();
  edge.win.SidebarController.isOpen = true;
  edge.focus(edge.sidebar_inner);
  assert.equal(edge.marks().sidebar, "sidebar");
  edge.win.SidebarController.isOpen = false;
  edge.focus(edge.sidebar_inner);
  assert.deepEqual(edge.marks(), NONE, "a closed sidebar that still holds the focus gets no mark");
  edge.focus(edge.page);
  assert.deepEqual(edge.marks(), NONE);

  edge.win.gBrowser.docked = edge.toolbox;
  edge.focus(edge.toolbox_inner);
  assert.equal(edge.marks().toolbox, "devtools");
  edge.win.gBrowser.docked = null;
  edge.focus(edge.toolbox_inner);
  assert.deepEqual(edge.marks(), NONE, "a closed toolbox that still holds the focus gets no mark");
  edge.focus(edge.page);
  assert.deepEqual(edge.marks(), NONE);
  edge.focus(null);
  assert.deepEqual(edge.marks(), NONE);
});

test("the page mark follows a tab switch", () => {
  const edge = started({ tab_count: 2 });
  edge.win.SidebarController.isOpen = true;
  const second = edge.fixture.tabs[1]!.browser as Record<string, unknown>;
  Object.assign(second, { ownerDocument: edge.fixture.win.document, classList: { contains: () => false }, closest: () => null, getAttribute: (name: string) => (second as { attributes: Map<string, string> }).attributes.get(name) ?? null });
  edge.focus(edge.page);
  assert.equal(edge.marks().page, "page");
  edge.fixture.select(1);
  edge.focus(second);
  assert.equal(edge.marks().page, null, "the first page lost the mark");
  assert.equal((second as { attributes: Map<string, string> }).attributes.get("desertfox-focus"), "page");
  assert.ok((edge.fixture.listener_counts.get("TabSelect") ?? 0) > 0, "a tab switch asks for a draw");
});

test("a pane of a split view keeps Firefox's own mark, and the sidebar still gets ours", () => {
  const edge = started();
  edge.win.gBrowser.activeSplitView = {};
  edge.win.SidebarController.isOpen = true;
  edge.focus(edge.page);
  assert.deepEqual(edge.marks(), NONE);
  edge.focus(edge.sidebar_inner);
  assert.equal(edge.marks().sidebar, "sidebar");
});

test("the setting off draws nothing, and turning it on draws at the next change", () => {
  const edge = started({}, { ...BAR_CONFIG, focus_edge: false });
  edge.win.SidebarController.isOpen = true;
  edge.focus(edge.sidebar_inner);
  assert.deepEqual(edge.marks(), NONE);
  edge.fixture.firefox.write_state(state_with({ ...BAR_CONFIG, focus_edge: true }));
  edge.fixture.run_frames();
  assert.equal(edge.marks().sidebar, "sidebar");
  edge.fixture.firefox.write_state(state_with({ ...BAR_CONFIG, focus_edge: false }));
  edge.fixture.run_frames();
  assert.deepEqual(edge.marks(), NONE, "turning the setting off takes the mark off at once");
});

test("a bar config without the field draws the edge, and a status bar that is off draws none", () => {
  const on = started();
  on.win.SidebarController.isOpen = true;
  on.focus(on.sidebar_inner);
  assert.equal(on.marks().sidebar, "sidebar");
  on.fixture.firefox.write_state({ v: 1, enabled: true, keys: [], tabs: {} });
  on.fixture.run_frames();
  assert.deepEqual(on.marks(), NONE, "no bar config, no edge");
});

test("TextFox's frame mark is set only while the root has a TextFox style", () => {
  const plain = started();
  plain.win.SidebarController.isOpen = true;
  plain.focus(plain.sidebar_inner);
  assert.equal(plain.fixture.root.hasAttribute("desertfox-focus-frame"), false);
  const themed = started({ root_style: { "--tf-bg": "#101010" } });
  themed.win.SidebarController.isOpen = true;
  themed.focus(themed.sidebar_inner);
  assert.equal(themed.fixture.root.hasAttribute("desertfox-focus-frame"), true);
});

test("the edge sheet is a user sheet with a specificity above TextFox's important rule", () => {
  const edge = started();
  const origins = [...edge.fixture.sheet_origins.values()].sort();
  assert.deepEqual(origins, [1, 2], "the bar's sheet is an author sheet and the edge's is a user sheet, the origin of userChrome.css");
  const [uri] = [...edge.fixture.sheet_origins].find(([, origin]) => origin === 1)!;
  const css = decodeURIComponent(uri.replace("data:text/css;charset=utf-8,", ""));
  assert.match(css, /box#vertical-tabs\[desertfox-focus\]:not\(#_\) \{\s*border-color: var\(--tf-accent, Highlight\) !important/);
  assert.match(css, /--tf-bevel-line: var\(--tf-accent, Highlight\) !important/, "the chamfer corners take the accent too");
  assert.match(css, /outline: var\(--tf-border-width, 2px\) solid var\(--tf-accent, Highlight\) !important/);
});

test("unload takes the listeners, the sheet and the marks away", () => {
  const edge = started();
  edge.win.SidebarController.isOpen = true;
  edge.focus(edge.sidebar_inner);
  assert.equal(edge.fixture.window.listener_count("focusin"), 1);
  assert.equal(edge.fixture.window.listener_count("activate"), 1);
  edge.fixture.window.close();
  assert.equal(edge.fixture.window.listener_count("focusin"), 0);
  assert.equal(edge.fixture.window.listener_count("activate"), 0);
  assert.equal(edge.fixture.sheet_origins.size, 0);
  assert.deepEqual(edge.marks(), NONE);
});

test("a toolbox that closes with no focus event still takes the mark off: the tab panels' children ask for a draw, and the observer goes at unload", () => {
  const fixture = create_bar_fixture();
  const observers: { callback: () => void; options: { childList?: boolean; subtree?: boolean }; disconnected: boolean }[] = [];
  Object.assign(fixture.window.win, {
    MutationObserver: class {
      entry: (typeof observers)[number] = { callback: () => undefined, options: {}, disconnected: false };
      constructor(callback: () => void) {
        this.entry.callback = callback;
        observers.push(this.entry);
      }
      observe(_target: unknown, options: (typeof observers)[number]["options"]) {
        this.entry.options = options;
      }
      disconnect() {
        this.entry.disconnected = true;
      }
    },
  });
  fixture.firefox.start_extension({ private_access: true });
  fixture.load();
  const win = fixture.win as Record<string, any>;
  win.SidebarController = { isOpen: false };
  const toolbox = chrome_element(fixture, "browser", { classes: ["devtools-toolbox-iframe"] });
  let docked: unknown = toolbox;
  win.gBrowser.getBrowserContainer = () => ({ querySelector: () => docked });
  fixture.firefox.write_state(state_with());
  fixture.run_frames();
  (fixture.win.document as { commandDispatcher: { focusedElement: unknown } }).commandDispatcher.focusedElement = framed_element(toolbox);
  fixture.window.fire("focusin");
  fixture.run_frames();
  assert.equal(toolbox.getAttribute("desertfox-focus"), "devtools");
  docked = null;
  const children = observers.find((each) => each.options.childList === true)!;
  children.callback();
  assert.ok(fixture.run_frames() > 0, "the change asked for a frame");
  assert.equal(toolbox.getAttribute("desertfox-focus"), null);
  assert.equal(fixture.root.getAttribute("desertfox-focus"), null);
  fixture.window.close();
  assert.ok(observers.every((each) => each.disconnected));
});
