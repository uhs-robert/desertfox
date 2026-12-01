// The pane graph of desertfox-panes.js: eh, ej, ek and el by where the panes show, ee there and back, and the resize of the pane with the focus. Each window here has its panes at fake rectangles.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY, BROWSER_MODULE_FROM_MODULE_STORAGE_KEY } from "../../src/shared/config/storage_keys.ts";
import vm from "node:vm";
import { MODULE_NOTICES } from "../../src/shared/browser_module_protocol.ts";
import { create_firefox, key_event, source_of } from "./fake_firefox.ts";

const PANES_FILE = "desertfox-panes.js";
const NOT_SUPPORTED = "Not supported in this Firefox version";
const OK = { ok: true };
const refused = (error: string) => ({ ok: false, error });
const NOTHING = { left: "Nothing to focus on the left", right: "Nothing to focus on the right", up: "Nothing to focus above", down: "Nothing to focus below" } as const;

type Direction = keyof typeof NOTHING;
type Box = [left: number, top: number, right: number, bottom: number];
type Reply = { reply_to: string; v: number; ok: boolean; error?: string };

// An element with a rectangle, in a tree that `contains` follows. `host` makes it the content of that element's shadow root.
class FakeElement {
  box: Box | undefined;
  visible = true;
  popup = false;
  localName = "box";
  stack: FakeElement | undefined;
  // Hidden by a CSS visibility, which Firefox reports only when asked.
  faded = false;
  closing?: boolean;
  parent: FakeElement | undefined;
  host: FakeElement | undefined;
  ownerDocument: unknown;
  constructor(ownerDocument: unknown, { box, parent, host }: { box?: Box; parent?: FakeElement; host?: FakeElement } = {}) {
    this.ownerDocument = ownerDocument;
    this.box = box;
    this.parent = parent;
    this.host = host;
  }
  contains(node: FakeElement): boolean {
    for (let each: FakeElement | undefined = node; each; each = each.parent) if (each === this) return true;
    return false;
  }
  getRootNode() {
    return { host: this.host };
  }
  closest(selector: string): FakeElement | null {
    if (selector === ".browserStack") return this.stack ?? null;
    if (selector.includes("sidebar-main")) {
      for (let each: FakeElement | undefined = this; each; each = each.parent) if (selector.split(", ").includes(each.localName)) return each;
      return null;
    }
    return this.popup && selector.includes("panel") ? this : null;
  }
  checkVisibility(options: { visibilityProperty?: boolean } = {}) {
    return this.visible && !(options.visibilityProperty === true && this.faded);
  }
  getBoundingClientRect() {
    const [left, top, right, bottom] = this.box ?? [0, 0, 0, 0];
    return { left, top, width: right - left, height: bottom - top };
  }
}

type FakeTab = { name: string; closing?: boolean; splitview: { tabs: FakeTab[] } | null; linkedPanel: string; linkedBrowser: FakeElement & { focus(): void }; focus(): void; frame?: FakeElement; toolbox?: { hostType: string; currentToolId: string; focusTool(): void } };

// A window whose selected tab is `a`. Each helper adds one pane where the caller puts it, and a pane's focus call moves the window's focus there, as Firefox does.
function graph_world({ page = [300, 80, 1000, 700] as Box } = {}) {
  const firefox = create_firefox({ extra_files: { [PANES_FILE]: source_of(PANES_FILE) } });
  firefox.start_extension();
  const window = firefox.make_window();
  window.load();
  const win = window.win as Record<string, any>;
  const doc = window.win.document as Record<string, any>;
  const calls: string[] = [];
  const focus_at = (element: unknown) => void (doc["commandDispatcher"] = { focusedElement: element });
  const element = (box?: Box, parent?: FakeElement) => new FakeElement(doc, { ...(box && { box }), ...(parent && { parent }) });
  // An element inside a frame of this process that `frame` embeds.
  const inside_frame = (frame: FakeElement) => new FakeElement({ defaultView: { frameElement: null, browsingContext: { embedderElement: frame } } });

  const tabs: FakeTab[] = [];
  const add_tab = (name: string, box: Box): FakeTab => {
    const browser = Object.assign(element(box), { focus: () => (calls.push(`page ${name}`), focus_at(browser)) });
    const tab: FakeTab = { name, splitview: null, linkedPanel: `panel-${name}`, linkedBrowser: browser, focus: () => (calls.push(`strip tab ${name}`), focus_at(element(undefined, strip))) };
    tabs.push(tab);
    return tab;
  };
  const strip: FakeElement & { verticalMode?: boolean; ariaFocusedItem?: unknown } = Object.assign(element(), { verticalMode: false, ariaFocusedItem: null });
  const a = add_tab("a", page);
  let selected = a;
  win["gBrowser"] = {
    get selectedTab() {
      return selected;
    },
    set selectedTab(tab: FakeTab) {
      calls.push(`select ${tab.name}`);
      selected = tab;
    },
    get selectedBrowser() {
      return selected.linkedBrowser;
    },
    tabContainer: strip,
    getTabForBrowser: window.win.gBrowser.getTabForBrowser,
  };
  const sidebar_box = element();
  sidebar_box.localName = "#sidebar-box";
  const sidebar_browser = Object.assign(element(undefined, sidebar_box), { focus: () => (calls.push("panel"), focus_at(inside_frame(sidebar_browser))) });
  const launcher = Object.assign(element(), { focusButtonGroup: () => (calls.push("launcher"), sidebar.buttons_take_focus) });
  launcher.localName = "sidebar-main";
  strip.localName = "#tabbrowser-tabs";
  strip.parent = launcher;
  const sidebar = { isOpen: false, launcherVisible: false, buttons_take_focus: true, lastOpenedId: null, sidebarMain: launcher, browser: sidebar_browser, toggle: async () => void calls.push("toggle") };
  win["SidebarController"] = sidebar;
  const shim = { isInitialized: () => true, getToolboxForTab: (tab: FakeTab) => tab.toolbox ?? null };
  firefox.module_exports = { DevToolsShim: shim };
  // The screen is not the window: the window's corner sits at 2000, 50 and the display scale is 2.
  Object.assign(window.win.windowUtils, { toScreenRect: (x: number, y: number, width: number, height: number) => ({ x: 2000 + 2 * x, y: 50 + 2 * y, width: 2 * width, height: 2 * height }) });
  Object.assign(win, { closed: false, RTL_UI: false });
  Object.assign(doc, {
    defaultView: window.win,
    documentElement: { getAttribute: (name: string) => (name === "windowtype" ? "navigator:browser" : null) },
    getElementById: (id: string) => {
      if (id === "sidebar-box") return sidebar_box;
      const tab = tabs.find((each) => each.linkedPanel === id);
      return tab ? { querySelector: () => tab.frame ?? null } : null;
    },
  });
  (firefox.Services as Record<string, unknown>)["focus"] = { activeWindow: win };
  a.linkedBrowser.focus();
  calls.length = 0;

  let next_id = 0;
  async function ask(kind: string, args: Record<string, unknown>): Promise<Omit<Reply, "reply_to" | "v">> {
    const id = `g${next_id++}`;
    firefox.extension_writes(BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY, [{ v: 1, id, kind, args, sent_at: Date.now() }]);
    for (let turn = 0; turn < 5; turn++) await new Promise((resolve) => setImmediate(resolve));
    const reply = ((firefox.read_holder(BROWSER_MODULE_FROM_MODULE_STORAGE_KEY) ?? []) as Reply[]).find((each) => each.reply_to === id);
    assert.ok(reply, `no reply to ${kind}`);
    const { reply_to: _id, v: _v, ...rest } = JSON.parse(JSON.stringify(reply)) as Reply;
    return rest;
  }
  const toward = (direction: Direction) => ask("pane.focus_toward", { direction });
  // Runs the moves and gives the panes they landed on. A tab selection stays out, so a page is named by its tab alone.
  const walk = async (...directions: Direction[]) => {
    calls.length = 0;
    for (const direction of directions) assert.deepEqual(await toward(direction), OK, `${direction} after ${calls.join(", ")}`);
    return calls.filter((call) => !call.startsWith("select"));
  };
  const ee = () => ask("pane.focus_region", { region: "sidebar" });
  const open_panel = (box: Box) => {
    sidebar.isOpen = true;
    sidebar_box.box = box;
  };
  const show_strip = (box: Box) => {
    sidebar.launcherVisible = true;
    strip.verticalMode = true;
    launcher.box = box;
  };
  const split_with = (name: string, box: Box) => {
    const partner = add_tab(name, box);
    const splitview = { tabs: [a, partner] };
    for (const tab of splitview.tabs) tab.splitview = splitview;
    return partner;
  };
  const dock = (tab: FakeTab, hostType: string, box: Box) => {
    const frame = element(box);
    tab.frame = frame;
    tab.toolbox = { hostType, currentToolId: "inspector", focusTool: () => (calls.push(`tools ${tab.name}`), focus_at(inside_frame(frame))) };
    return frame;
  };
  return { firefox, window, win, doc, calls, a, sidebar, sidebar_box, sidebar_browser, launcher, strip, shim, element, inside_frame, focus_at, ask, toward, walk, ee, open_panel, show_strip, split_with, dock, selected: () => selected.name, select: (tab: FakeTab) => void (selected = tab) };
}

test("a page alone has no neighbour on any side", async () => {
  const world = graph_world();
  for (const direction of ["left", "right", "up", "down"] as const) assert.deepEqual(await world.toward(direction), refused(NOTHING[direction]));
  assert.deepEqual(world.calls, []);
});

test("the panes of a split view are neighbours by where they show, so a right-to-left window needs nothing more", async () => {
  const world = graph_world({ page: [0, 80, 500, 700] });
  world.split_with("b", [504, 80, 1000, 700]);
  assert.deepEqual(await world.walk("right", "left"), ["page b", "page a"]);
  assert.deepEqual(await world.toward("left"), refused(NOTHING.left));
  const mirrored = graph_world({ page: [504, 80, 1000, 700] });
  mirrored.win["RTL_UI"] = true;
  mirrored.split_with("b", [0, 80, 500, 700]);
  assert.deepEqual(await mirrored.walk("left", "right"), ["page b", "page a"]);
});

test("the sidebar panel and the strip are panes of their own, on either side of the window", async () => {
  const left = graph_world({ page: [300, 80, 1000, 700] });
  left.show_strip([0, 80, 48, 700]);
  left.open_panel([49, 80, 299, 700]);
  assert.deepEqual(await left.walk("left", "left", "right", "right"), ["panel", "strip tab a", "panel", "page a"]);
  const right = graph_world({ page: [0, 80, 700, 700] });
  right.show_strip([952, 80, 1000, 700]);
  right.open_panel([701, 80, 951, 700]);
  assert.deepEqual(await right.walk("right", "right", "left", "left"), ["panel", "strip tab a", "panel", "page a"]);
});

test("in a split view the sidebar leads to the pane beside it, and that pane becomes the selected tab", async () => {
  const world = graph_world({ page: [300, 80, 650, 700] });
  const b = world.split_with("b", [650, 80, 1000, 700]);
  world.open_panel([0, 80, 300, 700]);
  world.select(b);
  world.focus_at(world.inside_frame(world.sidebar_browser));
  assert.deepEqual(await world.walk("right"), ["page a"]);
  assert.equal(world.selected(), "a");
  assert.deepEqual(await world.walk("left"), ["panel"], "from the left pane the sidebar is one move away");
});

test("DevTools at the bottom is below its page, and up goes back", async () => {
  const world = graph_world({ page: [300, 80, 1000, 450] });
  world.dock(world.a, "bottom", [300, 450, 1000, 700]);
  assert.deepEqual(await world.walk("down", "up"), ["tools a", "page a"]);
  assert.deepEqual(await world.toward("up"), refused(NOTHING.up));
});

test("DevTools at a side sits between its page and what lies behind it", async () => {
  const world = graph_world({ page: [300, 80, 700, 700] });
  world.open_panel([0, 80, 300, 700]);
  world.dock(world.a, "right", [700, 80, 1000, 700]);
  assert.deepEqual(await world.walk("right", "left", "left"), ["tools a", "page a", "panel"]);
  assert.deepEqual(await world.toward("down"), refused(NOTHING.down));
  const between = graph_world({ page: [600, 80, 1000, 700] });
  between.open_panel([0, 80, 300, 700]);
  between.dock(between.a, "left", [300, 80, 600, 700]);
  assert.deepEqual(await between.walk("left", "left", "right", "right"), ["tools a", "panel", "tools a", "page a"]);
});

test("a split view with DevTools in one tab walks three columns in order, and the tab of the pane becomes the selected one", async () => {
  const world = graph_world({ page: [0, 80, 300, 700] });
  const b = world.split_with("b", [650, 80, 1000, 700]);
  world.dock(world.a, "right", [300, 80, 650, 700]);
  assert.deepEqual(await world.walk("right", "right", "left", "left"), ["tools a", "page b", "tools a", "page a"]);
  b.linkedBrowser.box = [650, 80, 1000, 400];
  world.dock(b, "bottom", [650, 400, 1000, 700]);
  world.select(b);
  b.linkedBrowser.focus();
  assert.deepEqual(await world.walk("down"), ["tools b"]);
  assert.deepEqual(await world.walk("left"), ["tools a"]);
  assert.equal(world.selected(), "a", "the DevTools of the other pane selected its tab");
});

test("panes level with each other go by the last focus, then by the longer facing edge", async () => {
  const world = graph_world({ page: [300, 80, 1000, 500] });
  world.open_panel([0, 80, 300, 700]);
  world.dock(world.a, "bottom", [300, 500, 1000, 700]);
  world.focus_at(world.inside_frame(world.sidebar_browser));
  assert.deepEqual(await world.walk("right"), ["page a"], "with nothing remembered the taller page wins");
  assert.deepEqual(await world.walk("down", "left", "right"), ["tools a", "panel", "tools a"], "the way back is to DevTools, which had the focus");
  assert.deepEqual(await world.walk("up", "left", "right"), ["page a", "panel", "page a"]);
});

test("ee from DevTools is remembered, so right from the sidebar goes back to DevTools", async () => {
  const world = graph_world({ page: [300, 80, 1000, 500] });
  world.open_panel([0, 80, 300, 700]);
  const frame = world.dock(world.a, "bottom", [300, 500, 1000, 700]);
  world.focus_at(world.inside_frame(frame));
  assert.deepEqual(await world.ee(), OK);
  assert.deepEqual(await world.walk("right"), ["tools a"]);
});

test("a hidden pane is no target: no size, not visible, a detached DevTools, or a tab that is closing", async () => {
  const world = graph_world();
  world.open_panel([0, 80, 0, 700]);
  assert.deepEqual(await world.toward("left"), refused(NOTHING.left), "no width");
  world.open_panel([0, 80, 300, 700]);
  world.sidebar_box.visible = false;
  assert.deepEqual(await world.toward("left"), refused(NOTHING.left), "not visible");
  world.sidebar_box.visible = true;
  world.sidebar_box.faded = true;
  assert.deepEqual(await world.toward("left"), refused(NOTHING.left), "hidden by its CSS visibility");
  world.dock(world.a, "window", [300, 500, 1000, 700]);
  assert.deepEqual(await world.toward("down"), refused(NOTHING.down), "a window of its own");
  const b = world.split_with("b", [1000, 80, 1400, 700]);
  b.closing = true;
  assert.deepEqual(await world.toward("right"), refused(NOTHING.right), "a closing tab");
  assert.deepEqual(world.calls, []);
});

test("a closed sidebar stays closed, and the launcher that gives its buttons no focus refuses", async () => {
  const world = graph_world();
  assert.deepEqual(await world.toward("left"), refused(NOTHING.left));
  world.sidebar.launcherVisible = true;
  world.launcher.box = [0, 80, 48, 700];
  assert.deepEqual(await world.walk("left"), ["launcher"]);
  world.sidebar.buttons_take_focus = false;
  assert.deepEqual(await world.toward("left"), refused("The sidebar buttons did not take the focus"));
  assert.ok(!world.calls.includes("toggle"));
});

test("the panes are read when the move runs, so one that closed since the key is passed over", async () => {
  const world = graph_world({ page: [600, 80, 1000, 700] });
  world.show_strip([0, 80, 48, 700]);
  world.open_panel([48, 80, 300, 700]);
  world.dock(world.a, "left", [300, 80, 600, 700]);
  assert.deepEqual(await world.walk("left"), ["tools a"]);
  // DevTools closes under the focus, and the panel goes too.
  delete world.a.toolbox;
  delete world.a.frame;
  world.a.linkedBrowser.box = [48, 80, 1000, 700];
  world.sidebar.isOpen = false;
  world.focus_at(null);
  assert.deepEqual(await world.walk("left"), ["strip tab a"]);
});

test("DevTools that closes between the key and its focus call refuses and throws nothing", async () => {
  const world = graph_world({ page: [300, 80, 1000, 450] });
  world.dock(world.a, "bottom", [300, 450, 1000, 700]);
  world.a.toolbox!.focusTool = () => {
    throw new Error("the document is gone");
  };
  assert.deepEqual(await world.toward("down"), refused("DevTools is not ready to take the focus"));
});

test("a focus that is nowhere or in a popup starts from the selected tab's page", async () => {
  const world = graph_world();
  world.open_panel([0, 80, 300, 700]);
  const popup = world.element([100, 100, 200, 200]);
  popup.popup = true;
  for (const nowhere of [null, world.doc["documentElement"], popup]) {
    world.focus_at(nowhere);
    assert.deepEqual(await world.walk("left"), ["panel"]);
  }
});

test("a toolbar starts the move from its own place, so down reaches the pane under it", async () => {
  const world = graph_world({ page: [0, 80, 500, 700] });
  world.split_with("b", [504, 80, 1000, 700]);
  world.focus_at(world.element([600, 0, 900, 40]));
  assert.deepEqual(await world.walk("down"), ["page b"]);
  world.focus_at(world.element([600, 0, 900, 40]));
  assert.deepEqual(await world.toward("up"), refused(NOTHING.up));
});

test("a focus in a frame of this process counts as its pane's: a page, the launcher's shadow root, the strip", async () => {
  const world = graph_world();
  world.show_strip([0, 80, 300, 700]);
  world.focus_at(world.inside_frame(world.a.linkedBrowser));
  assert.deepEqual(await world.walk("left"), ["strip tab a"]);
  assert.deepEqual(await world.walk("right"), ["page a"]);
  world.focus_at(new FakeElement(world.doc, { host: world.launcher }));
  assert.deepEqual(await world.walk("right"), ["page a"]);
  assert.deepEqual(await world.toward("left"), OK);
  assert.deepEqual(await world.toward("left"), refused(NOTHING.left));
});

test("a missing shim or sidebar controller refuses a move that could pass over what it hides, and panes of a split view still move", async () => {
  const world = graph_world({ page: [300, 80, 600, 700] });
  world.split_with("b", [604, 80, 1000, 700]);
  world.open_panel([0, 80, 300, 700]);
  world.firefox.module_exports = {};
  for (const direction of ["left", "down"] as const) assert.deepEqual(await world.toward(direction), refused(NOT_SUPPORTED), direction);
  assert.deepEqual(await world.walk("right"), ["page b"]);
  world.focus_at(world.inside_frame(world.sidebar_browser));
  assert.deepEqual(await world.toward("left"), refused(NOTHING.left));
  assert.deepEqual(await world.walk("right"), ["page a"]);
  const bare = graph_world();
  delete bare.win["SidebarController"];
  assert.deepEqual(await bare.toward("left"), refused(NOT_SUPPORTED));
  assert.deepEqual(await bare.toward("right"), refused(NOTHING.right));
});

test("an error in the note for a later tie costs no focus", async () => {
  const world = graph_world();
  world.open_panel([0, 80, 300, 700]);
  world.shim.getToolboxForTab = () => {
    throw new Error("another Firefox");
  };
  assert.deepEqual(await world.ee(), OK);
  assert.deepEqual(world.calls, ["panel"]);
});

test("in Responsive Design Mode the page counts by the stack it scrolls in, not by the device's size", async () => {
  const world = graph_world({ page: [300, 80, 690, 924] });
  const stack = world.element([300, 80, 1000, 450]);
  world.a.linkedBrowser.stack = stack;
  world.a.linkedBrowser.parent = stack;
  world.open_panel([0, 80, 300, 700]);
  world.dock(world.a, "bottom", [300, 450, 1000, 700]);
  assert.deepEqual(await world.walk("down", "up", "left"), ["tools a", "page a", "panel"]);
  world.focus_at(null);
  assert.deepEqual(await world.walk("down"), ["tools a"], "a focus that is nowhere starts from the page");
});

test("a launcher that expands over the page on hover is still beside it, with a panel between them too", async () => {
  const world = graph_world({ page: [48, 80, 1000, 700] });
  world.show_strip([0, 80, 250, 700]);
  assert.deepEqual(await world.walk("left", "right"), ["strip tab a", "page a"]);
  world.open_panel([48, 80, 298, 700]);
  world.a.linkedBrowser.box = [298, 80, 1000, 700];
  assert.deepEqual(await world.walk("left", "left", "right", "right"), ["panel", "strip tab a", "panel", "page a"]);
  const right = graph_world({ page: [0, 80, 952, 700] });
  right.show_strip([750, 80, 1000, 700]);
  assert.deepEqual(await right.walk("right", "left"), ["strip tab a", "page a"]);
});

test("a pane that faces the start by no more than a border's width is no neighbour", async () => {
  const world = graph_world({ page: [0, 80, 500, 400] });
  const b = world.split_with("b", [500, 80, 1000, 700]);
  // DevTools below the left page shares its bottom right corner with the start of the right page's column.
  world.dock(world.a, "bottom", [0, 400, 500, 700]);
  b.linkedBrowser.box = [500, 80, 1000, 401];
  world.dock(b, "bottom", [500, 401, 1000, 700]);
  assert.deepEqual(await world.walk("right", "left", "down"), ["page b", "page a", "tools a"]);
  const corner = graph_world({ page: [0, 80, 500, 400] });
  corner.dock(corner.a, "bottom", [0, 399, 500, 700]);
  corner.open_panel([500, 399, 800, 700]);
  assert.deepEqual(await corner.toward("right"), refused(NOTHING.right), "one pixel of shared edge");
  corner.open_panel([500, 420, 800, 700]);
  assert.deepEqual(await corner.toward("right"), refused(NOTHING.right), "diagonal");
});

test("with nothing remembered the longer facing edge wins, whatever the order, and an edge a pixel off is level", async () => {
  for (const tools_left of [300, 301]) {
    const world = graph_world({ page: [300, 80, 1000, 200] });
    world.open_panel([0, 80, 300, 700]);
    world.dock(world.a, "bottom", [tools_left, 200, 1000, 700]);
    world.focus_at(world.inside_frame(world.sidebar_browser));
    assert.deepEqual(await world.walk("right"), ["tools a"], String(tools_left));
  }
});

test("a click counts for a tie once a pane key leaves from or lands on the pane", async () => {
  const clicked = graph_world({ page: [300, 80, 1000, 500] });
  clicked.open_panel([0, 80, 300, 700]);
  const frame = clicked.dock(clicked.a, "bottom", [300, 500, 1000, 700]);
  clicked.focus_at(clicked.inside_frame(frame));
  assert.deepEqual(await clicked.walk("left", "right"), ["panel", "tools a"], "left from DevTools, which a click focused");
  const landed = graph_world({ page: [300, 80, 1000, 500] });
  landed.open_panel([0, 80, 300, 700]);
  landed.dock(landed.a, "bottom", [300, 500, 1000, 700]);
  assert.deepEqual(await landed.walk("down"), ["tools a"]);
  landed.focus_at(landed.inside_frame(landed.sidebar_browser));
  assert.deepEqual(await landed.walk("right"), ["tools a"], "landed on DevTools before a click in the panel");
});

test("the move needs Firefox's screen rectangles", async () => {
  const world = graph_world();
  delete (world.window.win.windowUtils as Record<string, unknown>)["toScreenRect"];
  assert.deepEqual(await world.toward("left"), refused(NOT_SUPPORTED));
});

test("a background window takes no move, and the core refuses a direction off the list", async () => {
  const world = graph_world();
  world.open_panel([0, 80, 300, 700]);
  for (const direction of ["back", "", 1, null, undefined, "x".repeat(400)]) assert.equal((await world.ask("pane.focus_toward", { direction })).ok, false, String(direction));
  (world.firefox.Services as Record<string, unknown>)["focus"] = { activeWindow: null };
  assert.deepEqual(await world.toward("left"), refused("No Firefox window has the focus"));
  assert.deepEqual(world.calls, []);
});

test("the kind of an older extension walks the same graph", async () => {
  const world = graph_world();
  world.open_panel([0, 80, 300, 700]);
  assert.deepEqual(await world.ask("pane.focus_direction", { direction: "left" }), OK);
  assert.deepEqual(world.calls, ["panel"]);
  assert.equal((await world.ask("pane.focus_direction", { direction: "up" })).error, "pane.focus_direction direction has the wrong shape");
});

test("ee goes to the panel and back to the page", async () => {
  const world = graph_world();
  world.open_panel([0, 80, 300, 700]);
  assert.deepEqual(await world.ee(), OK);
  assert.deepEqual(await world.ee(), OK);
  assert.deepEqual(await world.ee(), OK);
  assert.deepEqual(world.calls, ["panel", "page a", "panel"]);
});

test("ee goes to the vertical strip and back, in a split view to the pane that had the focus", async () => {
  const world = graph_world({ page: [300, 80, 650, 700] });
  const b = world.split_with("b", [650, 80, 1000, 700]);
  world.show_strip([0, 80, 300, 700]);
  world.select(b);
  b.linkedBrowser.focus();
  world.calls.length = 0;
  assert.deepEqual(await world.ee(), OK);
  assert.deepEqual(await world.ee(), OK);
  assert.deepEqual(world.calls, ["strip tab b", "page b"]);
  assert.equal(world.selected(), "b");
});

test("ee goes back from the strip and the launcher buttons while a panel is open too, and from the panel's own header", async () => {
  const world = graph_world();
  world.show_strip([0, 80, 48, 700]);
  world.open_panel([48, 80, 300, 700]);
  for (const place of [world.element(undefined, world.strip), world.element(undefined, world.sidebar_box), new FakeElement(world.doc, { host: world.sidebar_box }), new FakeElement(world.doc, { host: world.launcher })]) {
    world.focus_at(place);
    world.calls.length = 0;
    assert.deepEqual(await world.ee(), OK);
    assert.deepEqual(world.calls, ["page a"]);
  }
});

test("ee goes to the launcher buttons with no panel, and back", async () => {
  const world = graph_world();
  world.sidebar.launcherVisible = true;
  world.launcher.box = [0, 80, 48, 700];
  assert.deepEqual(await world.ee(), OK);
  world.focus_at(new FakeElement(world.doc, { host: world.launcher }));
  assert.deepEqual(await world.ee(), OK);
  assert.deepEqual(world.calls, ["launcher", "page a"]);
});

test("ee from DevTools or a toolbar goes to the sidebar", async () => {
  const world = graph_world({ page: [300, 80, 1000, 450] });
  world.sidebar.launcherVisible = true;
  world.open_panel([48, 80, 300, 700]);
  const frame = world.dock(world.a, "bottom", [300, 450, 1000, 700]);
  for (const place of [world.inside_frame(frame), world.element([0, 0, 900, 40])]) {
    world.focus_at(place);
    world.calls.length = 0;
    assert.deepEqual(await world.ee(), OK);
    assert.deepEqual(world.calls, ["panel"]);
  }
});

test("a horizontal tab strip is no sidebar for ee", async () => {
  const world = graph_world();
  world.open_panel([0, 80, 300, 700]);
  world.focus_at(world.element(undefined, world.strip));
  world.strip.parent = undefined;
  assert.deepEqual(await world.ee(), OK);
  assert.deepEqual(world.calls, ["panel"]);
});

test("a window key moves the focus by the same graph, at once, and says which side has nothing", async () => {
  const world = graph_world();
  const rows = (["left", "right", "up", "down"] as const).map((direction, index) => ({ key: `<A-${"hlkj"[index]}>`, op: "pane.focus_toward", direction }));
  world.firefox.write_state({ v: 1, enabled: true, keys: [], tabs: {}, window_keys: rows });
  world.open_panel([0, 80, 300, 700]);
  const press = (key: string) => world.window.press(key_event(key, { altKey: true, target: world.a.linkedBrowser, originalTarget: world.a.linkedBrowser }));
  // The fake window's own files see it through another object than the test does, which Firefox does not do.
  (world.firefox.Services as Record<string, unknown>)["focus"] = { activeWindow: vm.runInContext("globalThis", world.window.win.context!) };
  assert.ok(press("h").prevented);
  assert.deepEqual(world.calls, ["panel"]);
  assert.ok(press("h").prevented);
  const notices = () => ((world.firefox.read_holder(BROWSER_MODULE_FROM_MODULE_STORAGE_KEY) ?? []) as { kind?: string; args: { notice: string } }[]).filter(({ kind }) => kind === "notice.show").map(({ args }) => args.notice);
  assert.deepEqual(notices(), ["pane_none_left"]);
  for (const key of "jk") press(key);
  assert.deepEqual(notices(), ["pane_none_left", "pane_none_down", "pane_none_up"]);
  press("l");
  assert.deepEqual(world.calls, ["panel", "page a"]);
  (world.firefox.Services as Record<string, unknown>)["focus"] = { activeWindow: {} };
  assert.ok(press("h").prevented);
  assert.deepEqual(world.calls, ["panel", "page a"], "no window in the back moves its focus");
});

// ---- The panes inside DevTools.

const INSPECTOR = "chrome://devtools/content/inspector/index.xhtml";
const DEBUGGER = "chrome://devtools/content/debugger/index.html";
const NETWORK = "chrome://devtools/content/netmonitor/index.html";
const CONSOLE = "chrome://devtools/content/webconsole/index.html";
const STORAGE = "chrome://devtools/content/storage/index.xhtml";

type FocusWorld = { calls: string[]; focus_at(element: unknown): void };

class ToolElement extends FakeElement {
  selector = "";
  focusable = true;
  disabled = false;
  doc: FakeDocument;
  contentDocument?: FakeDocument;
  tool_children: ToolElement[] = [];
  constructor(doc: FakeDocument, selector: string, options: { box?: Box; parent?: FakeElement }) {
    super(doc, options);
    this.doc = doc;
    this.selector = selector;
  }
  querySelectorAll(selector: string) {
    return this.tool_children.filter((child) => child.selector === selector);
  }
  focus() {
    if (!this.focusable) return;
    this.doc.activeElement = this;
    this.doc.world.focus_at(this.contentDocument?.activeElement ?? this);
    this.doc.world.calls.push(this.selector);
  }
  blur() {
    this.doc.activeElement = this.doc.body;
    this.doc.world.focus_at(this.doc.body);
    this.doc.world.calls.push("bare document");
  }
}

// A DevTools document in its frame. A tool's elements carry the selector that finds them. `scale` is screen pixels per pixel of the document, which DevTools' zoom changes.
class FakeDocument {
  elements: ToolElement[] = [];
  body: ToolElement;
  documentElement: ToolElement;
  activeElement: ToolElement;
  defaultView: object | null;
  world: FocusWorld;
  documentURI: string;
  constructor(world: FocusWorld, documentURI: string, frame: unknown, scale = 2) {
    this.world = world;
    this.documentURI = documentURI;
    this.documentElement = new ToolElement(this, "html", {});
    this.body = this.activeElement = new ToolElement(this, "body", {});
    this.defaultView = {
      frameElement: null,
      browsingContext: { embedderElement: frame },
      focus() {},
      windowUtils: { toScreenRect: (x: number, y: number, width: number, height: number) => ({ x: 2000 + scale * x, y: 50 + scale * y, width: scale * width, height: scale * height }) },
    };
  }
  add(selector: string, box: Box, ...entries: string[]) {
    const root = new ToolElement(this, selector, { box });
    root.focusable = false;
    this.elements.push(root);
    for (const entry of entries) this.add_entry(root, entry);
    return root;
  }
  add_entry(root: ToolElement, selector: string) {
    const entry = new ToolElement(this, selector, { box: root.box!, parent: root });
    root.tool_children.push(entry);
    return entry;
  }
  querySelector(selector: string) {
    return this.elements.find((each) => each.selector === selector) ?? null;
  }
  querySelectorAll(selector: string) {
    return this.elements.filter((each) => each.selector === selector);
  }
}

// A toolbox document in a toolbox frame, and its tools each in a frame of it.
function toolbox_in(world: FocusWorld, frame: FakeElement) {
  const toolbox = new FakeDocument(world, "about:devtools-toolbox", frame);
  Object.assign(frame, { contentDocument: toolbox, classList: { contains: (name: string) => name === "devtools-toolbox-iframe" } });
  const tool = (url: string, box: Box, scale?: number) => {
    const tool_frame = toolbox.add(".toolbox-panel-iframe", box);
    tool_frame.focusable = true;
    tool_frame.contentDocument = new FakeDocument(world, url, tool_frame, scale);
    return tool_frame.contentDocument;
  };
  return { toolbox, tool };
}

const MARKUP = "#markup-box iframe";
const RULES = "#ruleview-container-focusable";
const COMPUTED = "#computed-container-focusable";
const EDITOR = ".cm-content, .CodeMirror textarea";

const BOTTOM: Box = [300, 700, 1000, 1000];
const docked_at_bottom = () => {
  const world = graph_world();
  const frame = world.dock(world.a, "bottom", BOTTOM);
  // A tool sits under the toolbox's row of tabs.
  return { ...world, frame, ...toolbox_in(world, frame) };
};
const wide_inspector = (doc: FakeDocument) => ({
  main: doc.add("#inspector-main-content", [300, 730, 600, 1000], MARKUP),
  rules: doc.add("#inspector-rules-container", [600, 730, 800, 1000], RULES),
  side: doc.add("#inspector-sidebar", [800, 730, 1000, 1000], COMPUTED),
});

test("the wide Inspector is three panes side by side: the markup, the rules and the side panel, and the page is above each", async () => {
  const world = docked_at_bottom();
  wide_inspector(world.tool(INSPECTOR, [300, 730, 1000, 1000]));
  assert.deepEqual(await world.walk("down", "right", "right"), [MARKUP, RULES, COMPUTED]);
  assert.deepEqual(await world.toward("right"), refused(NOTHING.right));
  assert.deepEqual(await world.toward("down"), refused(NOTHING.down));
  assert.deepEqual(await world.walk("left", "up", "down", "left"), [RULES, "page a", RULES, MARKUP], "down comes back to the pane left last");
});

test("the narrow Inspector has the markup above the rules and the side panel, and two panes when the rules are a tab of it", async () => {
  const world = graph_world();
  const frame = world.dock(world.a, "right", [1000, 80, 1400, 700]);
  const { tool } = toolbox_in(world, frame);
  const doc = tool(INSPECTOR, [1000, 110, 1400, 700]);
  doc.add("#inspector-main-content", [1000, 110, 1400, 450], MARKUP);
  const rules = doc.add("#inspector-rules-container", [1000, 450, 1200, 700], RULES);
  const side = doc.add("#inspector-sidebar", [1200, 450, 1400, 700], COMPUTED);
  assert.deepEqual(await world.walk("right", "down", "right", "up"), [MARKUP, RULES, COMPUTED, MARKUP]);
  rules.visible = false;
  side.box = [1000, 450, 1400, 700];
  assert.deepEqual(await world.walk("down", "left"), [COMPUTED, "page a"], "the page is beside the side panel too");
});

test("the Debugger's sources, editor and side panes are panes, and a collapsed one is none", async () => {
  const world = docked_at_bottom();
  const doc = world.tool(DEBUGGER, [300, 730, 1000, 1000]);
  doc.add(".sources-panel", [300, 730, 450, 1000], ".tree");
  doc.add(".editor-pane", [450, 730, 800, 1000], EDITOR);
  const side = doc.add(".secondary-panes-wrapper", [800, 730, 1000, 1000], "button");
  assert.deepEqual(await world.walk("down", "left", "right", "right"), [EDITOR, ".tree", EDITOR, "button"]);
  side.box = [1000, 730, 1000, 1000];
  assert.deepEqual(await world.walk("up", "down"), ["page a", EDITOR]);
  assert.deepEqual(await world.toward("right"), refused(NOTHING.right));
});

test("the Network list and its details are panes, and details that open since the last key count", async () => {
  const world = docked_at_bottom();
  const doc = world.tool(NETWORK, [300, 730, 1000, 1000]);
  const list = doc.add(".request-list-container", [300, 760, 1000, 1000], ".requests-list-row-group");
  assert.deepEqual(await world.walk("down"), [".requests-list-row-group"]);
  assert.deepEqual(await world.toward("right"), refused(NOTHING.right));
  list.box = [300, 760, 600, 1000];
  const details = doc.add(".network-details-bar", [600, 760, 1000, 1000], "button");
  assert.deepEqual(await world.walk("right", "left"), ["button", ".requests-list-row-group"]);
  details.box = [600, 760, 600, 760];
  assert.deepEqual(await world.toward("right"), refused(NOTHING.right));
});

test("the Network search or block panel is a pane beside the list", async () => {
  const world = docked_at_bottom();
  const doc = world.tool(NETWORK, [300, 730, 1000, 1000]);
  doc.add(".network-action-bar", [300, 760, 600, 1000], "input, textarea");
  doc.add(".request-list-container", [600, 760, 1000, 1000], ".requests-list-row-group");
  assert.deepEqual(await world.walk("down", "left", "right"), [".requests-list-row-group", "input, textarea", ".requests-list-row-group"]);
});

const FILTER_BAR = ".narrow .webconsole-filterbar-secondary";
const CONSOLE_SIDEBAR = ".webconsole-app > .sidebar > .sidebar-contents";

test("down from the page lands in the Console pane left last, with the object sidebar open and with the filter bar in two rows", async () => {
  for (const narrow of [false, true]) {
    const world = docked_at_bottom();
    const doc = world.tool(CONSOLE, [300, 730, 1000, 1000]);
    if (narrow) doc.add(FILTER_BAR, [300, 759, 800, 784]);
    doc.add(".webconsole-output", [300, narrow ? 784 : 759, 800, 960]);
    doc.add(".jsterm-input-container", [300, 960, 800, 1000], EDITOR);
    // The whole sidebar starts beside the first row of the filter bar.
    doc.add(".webconsole-app > .sidebar", [800, 730, 1000, 1000], "the sidebar's close button");
    doc.add(CONSOLE_SIDEBAR, [800, 759, 1000, 1000], "[tabindex='0']");
    assert.deepEqual(await world.walk("down"), ["bare document"], "the longer edge of the two");
    assert.deepEqual(await world.walk("up", "down", "right", "up", "down"), ["page a", "bare document", "[tabindex='0']", "page a", "[tabindex='0']"]);
    assert.deepEqual(await world.walk("left", "up", "down"), ["bare document", "page a", "bare document"]);
  }
});

test("down from the page reaches the output beside a multi-line input that starts a row above it", async () => {
  const world = docked_at_bottom();
  const doc = world.tool(CONSOLE, [300, 730, 1000, 1000]);
  const bar = doc.add(FILTER_BAR, [600, 759, 1000, 784]);
  doc.add(".jsterm-input-container", [300, 759, 600, 1000], EDITOR);
  doc.add(".webconsole-output", [600, 784, 1000, 1000]);
  assert.deepEqual(await world.walk("down", "left", "up", "down"), ["bare document", EDITOR, "page a", EDITOR]);
  assert.deepEqual(await world.walk("right", "up", "down"), ["bare document", "page a", "bare document"]);
  world.focus_at(new ToolElement(doc, "a filter", { box: bar.box!, parent: bar }));
  assert.deepEqual(await world.walk("down"), ["bare document"], "from a button of that row");
});

test("an entry hidden by its visibility, as in a tab panel that is not selected, is passed over", async () => {
  const world = docked_at_bottom();
  const doc = world.tool(DEBUGGER, [300, 730, 1000, 1000]);
  doc.add(".editor-pane", [450, 730, 1000, 1000], EDITOR);
  const sources = doc.add(".sources-panel", [300, 730, 450, 1000]);
  const [unselected, shown] = [doc.add_entry(sources, ".tree"), doc.add_entry(sources, ".tree")];
  unselected.faded = true;
  shown.focus = () => {
    ToolElement.prototype.focus.call(shown);
    world.calls.push("the shown tree");
  };
  assert.deepEqual(await world.walk("down", "left"), [EDITOR, ".tree", "the shown tree"]);
});

test("a pane left from its bare document does not come back to an older element", async () => {
  const world = docked_at_bottom();
  const doc = world.tool(INSPECTOR, [300, 730, 1000, 1000]);
  const { main } = wide_inspector(doc);
  doc.add_entry(main, "the search box").focus();
  assert.deepEqual(await world.walk("right", "left"), [RULES, "the search box"]);
  doc.activeElement = doc.body;
  world.focus_at(doc.body);
  assert.deepEqual(await world.walk("right", "left"), [RULES, MARKUP]);
});

test("the Console's output is above its input, takes the focus of its bare document, and a click there starts from it", async () => {
  const world = docked_at_bottom();
  const doc = world.tool(CONSOLE, [300, 730, 1000, 1000]);
  const output = doc.add(".webconsole-output", [300, 760, 1000, 960]);
  doc.add(".jsterm-input-container", [300, 960, 1000, 1000], EDITOR);
  assert.deepEqual(await world.walk("down", "down"), ["bare document", EDITOR]);
  assert.deepEqual(await world.walk("up", "up", "down"), ["bare document", "page a", "bare document"]);
  assert.deepEqual(await world.walk("down"), [EDITOR]);
  doc.activeElement = doc.body;
  world.focus_at(doc.body);
  assert.deepEqual(await world.walk("down"), [EDITOR], "a click in the output left the focus on the document");
  output.box = [300, 760, 1000, 760];
  assert.deepEqual(await world.walk("up", "down"), ["page a", EDITOR], "an empty output is no pane");
});

test("an output that scrolls takes the focus itself", async () => {
  const world = docked_at_bottom();
  const doc = world.tool(CONSOLE, [300, 730, 1000, 1000]);
  doc.add(".webconsole-output", [300, 760, 1000, 960]).focusable = true;
  assert.deepEqual(await world.walk("down"), [".webconsole-output"]);
});

test("the split console lies below the tool it is open with, and a tool with no panes of its own is one pane", async () => {
  const world = docked_at_bottom();
  world.tool(STORAGE, [300, 730, 1000, 880]);
  const doc = world.tool(CONSOLE, [300, 880, 1000, 1000]);
  doc.add(".jsterm-input-container", [300, 900, 1000, 1000], EDITOR);
  assert.deepEqual(await world.walk("down", "down", "up", "up"), [".toolbox-panel-iframe", EDITOR, ".toolbox-panel-iframe", "page a"]);
});

test("a tool that is not selected and a pane scrolled out of its frame are no target", async () => {
  const world = docked_at_bottom();
  const hidden = world.tool(DEBUGGER, [300, 730, 1000, 1000]);
  hidden.add(".editor-pane", [300, 730, 1000, 1000], EDITOR);
  world.toolbox.elements[0]!.faded = true;
  const doc = world.tool(INSPECTOR, [300, 730, 1000, 1000]);
  doc.add("#inspector-main-content", [300, 730, 600, 1000], MARKUP);
  doc.add("#inspector-sidebar", [1000, 730, 1300, 1000], COMPUTED);
  assert.deepEqual(await world.walk("down"), [MARKUP]);
  assert.deepEqual(await world.toward("right"), refused(NOTHING.right));
});

test("a pane takes the focus on the element it had, unless that element went, hid or lost its frame", async () => {
  const world = docked_at_bottom();
  const doc = world.tool(INSPECTOR, [300, 730, 1000, 1000]);
  const { main, rules } = wide_inspector(doc);
  const markup_frame = main.tool_children[0]!;
  const markup = new FakeDocument(world, "chrome://devtools/content/inspector/markup/markup.html", markup_frame);
  const line = new ToolElement(markup, "a line", {});
  const filter = doc.add_entry(rules, "the filter");
  filter.focus();
  assert.deepEqual(await world.walk("left", "right"), [MARKUP, "the filter"]);
  filter.disabled = true;
  filter.focusable = false;
  doc.activeElement = doc.body;
  world.focus_at(rules.tool_children[0]!);
  assert.deepEqual(await world.walk("left", "right"), [MARKUP, RULES]);
  line.focus();
  assert.deepEqual(await world.walk("right", "left"), [RULES, "a line"]);
  await world.walk("right");
  markup.defaultView = null;
  assert.deepEqual(await world.walk("left"), [MARKUP], "a markup view that loaded anew");
});

test("a DevTools toolbar starts a move from its own place, and the bare toolbox document from the first pane", async () => {
  const world = docked_at_bottom();
  wide_inspector(world.tool(INSPECTOR, [300, 730, 1000, 1000]));
  const tab = new ToolElement(world.toolbox, "a tool's tab", { box: [850, 700, 900, 730] });
  world.focus_at(tab);
  assert.deepEqual(await world.walk("down"), [COMPUTED]);
  world.focus_at(tab);
  assert.deepEqual(await world.walk("up"), ["page a"]);
  world.focus_at(world.toolbox.body);
  assert.deepEqual(await world.walk("right"), [RULES]);
});

test("each DevTools document measures its own elements, so a zoomed toolbox has its panes in the right places", async () => {
  const world = docked_at_bottom();
  const doc = world.tool(INSPECTOR, [300, 730, 1000, 1000], 4);
  doc.add("#inspector-main-content", [150, 365, 350, 500], MARKUP);
  doc.add("#inspector-sidebar", [350, 365, 500, 500], COMPUTED);
  assert.deepEqual(await world.walk("down", "right", "up"), [MARKUP, COMPUTED, "page a"]);
});

test("the sidebar and both toolboxes of a split view meet pane by pane, and a pane of the other tab selects it", async () => {
  const world = graph_world({ page: [300, 80, 600, 500] });
  world.open_panel([0, 80, 300, 1000]);
  const b = world.split_with("b", [600, 80, 1000, 500]);
  const left = toolbox_in(world, world.dock(world.a, "bottom", [300, 500, 600, 1000])).tool(CONSOLE, [300, 500, 600, 1000]);
  left.add(".jsterm-input-container", [300, 500, 600, 1000], EDITOR);
  const right = toolbox_in(world, world.dock(b, "bottom", [600, 500, 1000, 1000])).tool(INSPECTOR, [600, 500, 1000, 1000]);
  right.add("#inspector-main-content", [600, 500, 1000, 1000], MARKUP);
  assert.deepEqual(await world.walk("down", "right"), [EDITOR, MARKUP]);
  assert.equal(world.selected(), "b");
  assert.deepEqual(await world.walk("left", "left"), [EDITOR, "panel"]);
  assert.equal(world.selected(), "a");
  assert.deepEqual(await world.walk("right"), [EDITOR], "level with the page, and left last");
});

test("a tool that closes as the focus moves refuses, and the pane is gone at the next key", async () => {
  const world = docked_at_bottom();
  const doc = world.tool(INSPECTOR, [300, 730, 1000, 1000]);
  const { rules } = wide_inspector(doc);
  await world.walk("down");
  rules.tool_children[0]!.focus = () => {
    throw new Error("dead object");
  };
  assert.deepEqual(await world.toward("right"), refused("DevTools is not ready to take the focus"));
  doc.elements.splice(doc.elements.indexOf(rules), 1);
  assert.deepEqual(await world.walk("right"), [COMPUTED]);
});

test("a toolbox with no document yet is one pane, as it is for a resize whatever its tools", async () => {
  const world = graph_world();
  const frame = world.dock(world.a, "bottom", BOTTOM);
  assert.deepEqual(await world.walk("down", "up"), ["tools a", "page a"]);
  wide_inspector(toolbox_in(world, frame).tool(INSPECTOR, [300, 730, 1000, 1000]));
  await world.walk("down");
  assert.deepEqual(await world.ask("pane.resize_focused", { axis: "height", steps: 1 }), refused(NOT_SUPPORTED), "the fake frame has no area to size in");
});

// A DevTools window of its own, which holds one toolbox and no tab browser.
function devtools_window_world({ private_window = false, private_access = false } = {}) {
  const world = graph_world();
  if (private_window) world.firefox.start_extension({ private_access });
  const devtools = world.firefox.make_window({ devtools_window: true, private_window });
  devtools.open();
  const doc = devtools.win.document as unknown as Record<string, any>;
  const focus_at = (element: unknown) => void (doc["commandDispatcher"] = { focusedElement: element });
  const frame = new FakeElement(doc, { box: [0, 0, 900, 600] });
  doc["defaultView"] = devtools.win;
  doc["querySelector"] = (selector: string) => (selector === ".devtools-toolbox-iframe" ? frame : null);
  Object.assign(devtools.win.windowUtils, { toScreenRect: (x: number, y: number, width: number, height: number) => ({ x: 2000 + 2 * x, y: 50 + 2 * y, width: 2 * width, height: 2 * height }) });
  const in_window = { calls: world.calls, focus_at };
  (world.firefox.Services as Record<string, unknown>)["focus"] = { activeWindow: devtools.win };
  return { ...world, devtools, devtools_doc: doc, focus_at, frame, fill: () => toolbox_in(in_window, frame) };
}

test("a DevTools window moves between the panes of its own tool and reaches no browser window", async () => {
  const world = devtools_window_world();
  world.open_panel([0, 80, 300, 700]);
  const { toolbox, tool } = world.fill();
  const doc = tool(INSPECTOR, [0, 30, 900, 600]);
  doc.add("#inspector-main-content", [0, 30, 500, 600], MARKUP);
  doc.add("#inspector-sidebar", [500, 30, 900, 600], COMPUTED);
  doc.elements[0]!.tool_children[0]!.focus();
  assert.deepEqual(await world.walk("right", "left"), [COMPUTED, MARKUP]);
  for (const side of ["left", "up", "down"] as const) assert.deepEqual(await world.toward(side), refused(NOTHING[side]));
  for (const nowhere of [toolbox.body, world.devtools_doc["documentElement"], null]) {
    world.focus_at(nowhere);
    assert.deepEqual(await world.walk("right"), [COMPUTED]);
  }
  assert.deepEqual(await world.ask("pane.focus_region", { region: "page" }), refused("This pane command needs a browser window"));
});

test("a DevTools window with no toolbox yet refuses, as does one in a private window DesertFox may not enter", async () => {
  const world = devtools_window_world();
  assert.deepEqual(await world.toward("right"), refused("DevTools is not ready to take the focus"));
  world.devtools_doc["querySelector"] = () => null;
  assert.deepEqual(await world.toward("right"), refused("DevTools is not ready to take the focus"));
  for (const [private_access, error] of [[false, "DesertFox may not run in this private window"], [true, "DevTools is not ready to take the focus"]] as const) {
    assert.deepEqual(await devtools_window_world({ private_window: true, private_access }).toward("right"), refused(error));
  }
});

test("a window key moves inside a DevTools window, and its notice goes to the browser window", async () => {
  const world = devtools_window_world();
  const { tool } = world.fill();
  const doc = tool(CONSOLE, [0, 30, 900, 600]);
  doc.add(".webconsole-output", [0, 60, 900, 500]);
  doc.add(".jsterm-input-container", [0, 500, 900, 600], EDITOR);
  world.focus_at(doc.body);
  world.firefox.write_state({ v: 1, enabled: true, keys: [], tabs: {}, window_keys: [{ key: "<A-j>", op: "pane.focus_toward", direction: "down" }] });
  world.firefox.most_recent_window = world.win as never;
  const press = () => world.devtools.press(key_event("j", { altKey: true, target: doc.body, originalTarget: doc.body }));
  const spent = press();
  assert.ok(spent.prevented && !spent.stopped);
  assert.deepEqual(world.calls, [EDITOR]);
  press();
  const notices = ((world.firefox.read_holder(BROWSER_MODULE_FROM_MODULE_STORAGE_KEY) ?? []) as { kind?: string; args: { notice: string } }[]).filter(({ kind }) => kind === "notice.show").map(({ args }) => args.notice);
  assert.deepEqual(notices, ["pane_none_down"]);
  assert.deepEqual(world.calls, [EDITOR]);
});

test("ee back from the sidebar gives the focus to the prompt over the page", async () => {
  const world = graph_world();
  world.open_panel([0, 80, 300, 700]);
  assert.deepEqual(await world.ee(), OK);
  Object.assign(world.a.linkedBrowser, { hasAttribute: (name: string) => name === "tabDialogShowing", tabDialogBox: { focus: () => void world.calls.push("prompt a") } });
  assert.deepEqual(await world.ee(), OK);
  assert.deepEqual(world.calls, ["panel", "prompt a"]);
});

test("a page with a prompt over it gives the focus to the prompt", async () => {
  const world = graph_world({ page: [0, 80, 500, 700] });
  const b = world.split_with("b", [504, 80, 1000, 700]);
  const prompt = { focus: () => void world.calls.push("prompt b") };
  Object.assign(b.linkedBrowser, { hasAttribute: (name: string) => name === "tabDialogShowing", tabDialogBox: prompt });
  assert.deepEqual(await world.toward("right"), OK);
  assert.deepEqual(world.calls, ["select b", "prompt b"]);
});

test("the notice of each side says what the pane command's refusal says", () => {
  for (const direction of ["left", "right", "up", "down"] as const) assert.equal(MODULE_NOTICES[`pane_none_${direction}`].text(), NOTHING[direction]);
});

// ---- The resize of the pane with the focus.

const NO_SIDE_BORDER = refused("No side border to move here");
const NO_HEIGHT_BORDER = refused("No border to move up or down here");
type Styled = FakeElement & { style: { setProperty(name: string, value: string): void }; parentElement: { clientWidth: number; clientHeight: number; querySelector?(): unknown } };

// A graph_world whose boxes take an inline size, as Firefox's do: a write changes the box, and `writes` lists it. The computed limits of a box are in `limits`.
function resize_world(options: { page?: Box; rtl?: boolean } = {}) {
  const world = graph_world(options);
  const { win, doc, calls, sidebar, sidebar_box, launcher } = world;
  win["RTL_UI"] = options.rtl === true;
  const writes: string[] = [];
  const limits = new Map<unknown, Record<string, string>>();
  win["getComputedStyle"] = (element: unknown) => limits.get(element) ?? {};
  doc["defaultView"] = win;
  const splitter = (name: string) => ({ doCommand: () => void calls.push(`command ${name}`) });
  const sizeable = (name: string, element: FakeElement, area: [width: number, height: number], computed: Record<string, string>, own_splitter?: unknown): Styled => {
    limits.set(element, computed);
    const resized = (axis: string, size: number) => {
      const [left, top, right, bottom] = element.box!;
      element.box = axis === "width" ? [left, top, left + size, bottom] : [left, top, right, top + size];
    };
    return Object.assign(element, {
      style: { setProperty: (axis: string, value: string) => (writes.push(`${name} ${axis} ${value}`), resized(axis, parseFloat(value))) },
      parentElement: { clientWidth: area[0], clientHeight: area[1], querySelector: () => own_splitter },
    });
  };
  const ids = doc["getElementById"] as (id: string) => unknown;
  const panels = new Map<string, unknown>();
  doc["getElementById"] = (id: string) => (id === "sidebar-splitter" ? splitter("sidebar") : (panels.get(id) ?? ids(id)));
  const open_panel = (box: Box) => {
    world.open_panel(box);
    sizeable("panel", sidebar_box, [1000, 620], { minWidth: "200px", maxWidth: "750px" });
  };
  const container = world.element();
  const launcher_splitter = { shows: true, checkVisibility: (asked: { visibilityProperty?: boolean }) => launcher_splitter.shows || asked.visibilityProperty !== true };
  const state = {
    launcherExpanded: true,
    width: 240,
    get expandedLauncherWidth() {
      return state.width;
    },
    set expandedLauncherWidth(width: number) {
      writes.push(`strip ${width}`);
      state.width = width;
      container.box = [0, 80, width, 700];
    },
  };
  const show_strip = (box: Box, { expanded = true } = {}) => {
    world.show_strip(box);
    container.box = box;
    state.launcherExpanded = expanded;
    sizeable("container", container, [1000, 620], { minWidth: "auto", maxWidth: "750px" });
    Object.assign(sidebar, { _state: state, sidebarContainer: container, launcherSplitter: launcher_splitter });
  };
  const dock = (tab: FakeTab, host: "left" | "right" | "bottom", box: Box, computed: Record<string, string> = {}) => {
    const limits_of_host = host === "bottom" ? { minHeight: "29px", maxHeight: "595px" } : { minWidth: "74px", maxWidth: "975px" };
    return sizeable(`dock ${tab.name}`, world.dock(tab, host, box), [1000, 620], { ...limits_of_host, ...computed }, splitter(`dock ${tab.name}`));
  };
  // The tab `a` is the first tab of the split, which a right-to-left window shows on the right.
  const split_with = (name: string, box: Box) => {
    const partner = world.split_with(name, box);
    const first = { id: world.a.linkedPanel, box: world.a.linkedBrowser };
    const panel = sizeable("first panel", first.box, [1000, 620], { minWidth: "200px" });
    panels.set(first.id, Object.assign(Object.create(panel) as Styled, { setAttribute: () => undefined, querySelector: () => world.a.frame ?? null }));
    const get_style = win["getComputedStyle"] as (element: unknown) => unknown;
    win["getComputedStyle"] = (element: unknown) => (element === panels.get(first.id) ? { minWidth: "200px" } : get_style(element));
    Object.assign(win["gBrowser"] as object, { activeSplitView: world.a.splitview, tabpanels: { clientWidth: 1000, splitViewPanels: [first.id, partner.linkedPanel] } });
    return partner;
  };
  const resize = (axis: "width" | "height", steps: number) => world.ask("pane.resize_focused", { axis, steps });
  // Runs the resizes and gives the writes they made.
  const written = async (...sizes: ["width" | "height", number][]) => {
    writes.length = 0;
    for (const [axis, steps] of sizes) assert.deepEqual(await resize(axis, steps), OK, `${axis} ${steps}`);
    return [...writes];
  };
  const focus_panel = () => world.focus_at(world.inside_frame(world.sidebar_browser));
  const focus_strip = () => world.focus_at(world.element(undefined, world.strip));
  return { ...world, launcher, writes, limits, container, state, launcher_splitter, open_panel, show_strip, dock, split_with, resize, written, focus_panel, focus_strip };
}

test("in a split view the pane with the focus grows, so e> in the right pane moves the splitter left", async () => {
  const world = resize_world({ page: [0, 80, 500, 700] });
  const b = world.split_with("b", [500, 80, 1000, 700]);
  assert.deepEqual(await world.written(["width", 1], ["width", -2]), ["first panel width 550px", "first panel width 450px"]);
  world.select(b);
  b.linkedBrowser.focus();
  assert.deepEqual(await world.written(["width", 1], ["width", -2]), ["first panel width 400px", "first panel width 500px"]);
  assert.deepEqual(await world.written(["width", 20]), ["first panel width 200px"], "the first panel's min-width");
  assert.deepEqual(await world.written(["width", -20]), ["first panel width 800px"], "the other panel's share of it");
});

test("a right-to-left split view grows the pane with the focus too", async () => {
  const world = resize_world({ page: [500, 80, 1000, 700], rtl: true });
  const b = world.split_with("b", [0, 80, 500, 700]);
  assert.deepEqual(await world.written(["width", 1]), ["first panel width 550px"], "the first pane, on the right");
  world.select(b);
  b.linkedBrowser.focus();
  assert.deepEqual(await world.written(["width", 1]), ["first panel width 500px"], "the second pane, on the left");
});

test("a side dock grows with the focus in it, on either side, and shrinks when its page grows", async () => {
  for (const [host, box, page] of [["right", [700, 80, 1000, 700], [300, 80, 700, 700]], ["left", [300, 80, 600, 700], [600, 80, 1000, 700]]] as [("left" | "right"), Box, Box][]) {
    for (const rtl of [false, true]) {
      const world = resize_world({ page, rtl });
      const frame = world.dock(world.a, host, box);
      world.open_panel([0, 80, 300, 700]);
      world.focus_at(world.inside_frame(frame));
      assert.deepEqual(await world.written(["width", 2], ["width", -1]), ["dock a width 400px", "dock a width 350px"], host);
      assert.ok(world.calls.includes("command dock a"), "the splitter says what a drag's end says");
      world.a.linkedBrowser.focus();
      assert.deepEqual(await world.written(["width", 1], ["width", -3]), ["dock a width 300px", "dock a width 450px"], "the dock is nearer than the sidebar");
      assert.deepEqual(await world.resize("height", 1), NO_HEIGHT_BORDER);
      world.focus_at(world.inside_frame(frame));
      assert.deepEqual(await world.resize("height", 1), NO_HEIGHT_BORDER);
    }
  }
});

test("a side dock stays within Firefox's min-width, which follows the DevTools zoom, and its max-width", async () => {
  const world = resize_world({ page: [300, 80, 700, 700] });
  const frame = world.dock(world.a, "right", [700, 80, 1000, 700]);
  world.focus_at(world.inside_frame(frame));
  assert.deepEqual(await world.written(["width", 20], ["width", -20]), ["dock a width 975px", "dock a width 74px"]);
  world.limits.set(frame, { minWidth: "148px", maxWidth: "975px" });
  frame.box = [700, 80, 1000, 700];
  assert.deepEqual(await world.written(["width", -20]), ["dock a width 148px"]);
});

test("a box at its limit gets no write and no splitter command, and the call does not refuse", async () => {
  const world = resize_world({ page: [300, 80, 700, 700] });
  const frame = world.dock(world.a, "right", [700, 80, 1000, 700]);
  world.open_panel([0, 80, 300, 700]);
  for (const focus of [() => world.focus_at(world.inside_frame(frame)), world.focus_panel]) {
    focus();
    await world.written(["width", -20]);
    world.calls.length = 0;
    assert.deepEqual(await world.written(["width", -1], ["width", -3]), []);
    await world.written(["width", 20]);
    world.calls.length = 0;
    assert.deepEqual(await world.written(["width", 1]), []);
    assert.deepEqual(world.calls, []);
  }
});

test("a box with no minimum never shrinks to nothing, and one dragged below the least size keeps it", async () => {
  const world = resize_world({ page: [300, 80, 700, 700] });
  const frame = world.dock(world.a, "right", [700, 80, 1000, 700], { minWidth: "0px" });
  world.focus_at(world.inside_frame(frame));
  assert.deepEqual(await world.written(["width", -20]), ["dock a width 100px"]);
  frame.box = [960, 80, 1000, 700];
  assert.deepEqual(await world.written(["width", -1], ["width", 1]), ["dock a width 100px"]);
});

test("a bottom dock takes its height from both axes, within Firefox's limits, and its page moves it by height alone", async () => {
  const world = resize_world({ page: [300, 80, 1000, 400] });
  const frame = world.dock(world.a, "bottom", [300, 400, 1000, 700]);
  world.open_panel([0, 80, 300, 700]);
  world.focus_at(world.inside_frame(frame));
  assert.deepEqual(await world.written(["height", 1], ["width", 1], ["width", -2]), ["dock a height 331px", "dock a height 362px", "dock a height 300px"]);
  assert.deepEqual(await world.written(["height", 20], ["height", -20]), ["dock a height 595px", "dock a height 29px"]);
  world.a.linkedBrowser.focus();
  assert.deepEqual(await world.written(["height", -1], ["height", 1]), ["dock a height 60px", "dock a height 29px"]);
  assert.deepEqual(await world.written(["width", 1]), ["panel width 250px"], "width from the page is the sidebar");
});

test("in a split view a bottom dock moves the splitter by width and its own border by height", async () => {
  const world = resize_world({ page: [0, 80, 500, 400] });
  const b = world.split_with("b", [500, 80, 1000, 400]);
  const frame = world.dock(b, "bottom", [500, 400, 1000, 700]);
  world.select(b);
  world.focus_at(world.inside_frame(frame));
  assert.deepEqual(await world.written(["width", 1], ["height", 1]), ["first panel width 450px", "dock b height 331px"]);
  world.select(world.a);
  world.a.linkedBrowser.focus();
  assert.deepEqual(await world.resize("height", 1), NO_HEIGHT_BORDER, "the dock of the other pane is no border of this one");
});

test("the sidebar panel grows with the focus in it, on either side of the window, and has no height", async () => {
  for (const [box, page] of [[[0, 80, 300, 700], [300, 80, 1000, 700]], [[700, 80, 1000, 700], [0, 80, 700, 700]]] as [Box, Box][]) {
    for (const rtl of [false, true]) {
      const world = resize_world({ page, rtl });
      world.open_panel(box);
      world.focus_panel();
      assert.deepEqual(await world.written(["width", 1], ["width", -20], ["width", 20]), ["panel width 350px", "panel width 200px", "panel width 750px"]);
      assert.ok(world.calls.includes("command sidebar"));
      assert.deepEqual(await world.resize("height", 1), NO_HEIGHT_BORDER);
      world.focus_at(world.element(undefined, world.sidebar_box));
      assert.deepEqual(await world.written(["width", -1]), ["panel width 700px"], "the panel's header");
      world.a.linkedBrowser.focus();
      assert.deepEqual(await world.written(["width", 1], ["width", -1]), ["panel width 650px", "panel width 700px"], "the page");
      assert.deepEqual(await world.resize("height", 1), NO_HEIGHT_BORDER);
    }
  }
});

test("an expanded vertical strip grows with the focus in it, and the page moves it when no panel lies between", async () => {
  const world = resize_world({ page: [240, 80, 1000, 700] });
  world.show_strip([0, 80, 240, 700]);
  world.focus_strip();
  assert.deepEqual(await world.written(["width", 1], ["width", -20], ["width", 20]), ["strip 290", "strip 100", "strip 750"]);
  assert.deepEqual(await world.resize("height", 1), NO_HEIGHT_BORDER);
  world.a.linkedBrowser.focus();
  assert.deepEqual(await world.written(["width", 1]), ["strip 700"]);
  world.open_panel([240, 80, 540, 700]);
  assert.deepEqual(await world.written(["width", 1]), ["panel width 250px"]);
});

test("a collapsed strip, one that expands on hover and the launcher of a horizontal strip keep their width, and the page has no border there", async () => {
  const world = resize_world({ page: [48, 80, 1000, 700] });
  world.show_strip([0, 80, 48, 700], { expanded: false });
  const refuses = async (error: string) => {
    world.focus_strip();
    assert.deepEqual(await world.resize("width", 1), refused(error));
    world.a.linkedBrowser.focus();
    assert.deepEqual(await world.resize("width", 1), NO_SIDE_BORDER);
  };
  await refuses("Expand the tab strip first");
  world.state.launcherExpanded = true;
  world.launcher_splitter.shows = false;
  await refuses("Firefox fixes this width");
  world.strip.verticalMode = false;
  await refuses("Firefox fixes this width");
  assert.deepEqual(world.writes, []);
});

test("a page alone has no border, on either axis", async () => {
  const world = resize_world();
  assert.deepEqual(await world.resize("width", 1), NO_SIDE_BORDER);
  assert.deepEqual(await world.resize("height", -1), NO_HEIGHT_BORDER);
});

test("a toolbar, a popup and a focus that is nowhere resize the selected tab's page", async () => {
  const world = resize_world({ page: [300, 80, 1000, 700] });
  world.open_panel([0, 80, 300, 700]);
  const popup = world.element([0, 0, 50, 50]);
  popup.popup = true;
  for (const place of [world.element([0, 0, 900, 40]), popup, undefined]) {
    world.focus_at(place);
    assert.deepEqual(await world.written(["width", 1], ["width", -1]), ["panel width 250px", "panel width 300px"]);
  }
});

test("the panes are read when the resize runs: a closed or hidden pane, a closing tab and a detached DevTools take no resize", async () => {
  const world = resize_world({ page: [300, 80, 700, 700] });
  const frame = world.dock(world.a, "right", [700, 80, 1000, 700]);
  world.open_panel([0, 80, 300, 700]);
  world.focus_at(world.inside_frame(frame));
  frame.visible = false;
  assert.deepEqual(await world.written(["width", 1]), ["panel width 250px"], "a dock that does not show is no border");
  frame.visible = true;
  world.a.frame = undefined as never;
  assert.deepEqual(await world.written(["width", 1]), ["panel width 200px"], "the frame of a toolbox that closes is gone");
  world.a.toolbox!.hostType = "window";
  world.focus_at(undefined);
  assert.deepEqual(await world.written(["width", -1]), ["panel width 250px"], "DevTools left for its own window");
  world.sidebar.isOpen = false;
  world.focus_panel();
  assert.deepEqual(await world.resize("width", 1), NO_SIDE_BORDER, "the panel closed with the focus still noted in it");
  world.a.closing = true;
  assert.deepEqual(await world.resize("width", 1), NO_SIDE_BORDER, "the tab is closing");
});

test("DevTools that still moves to another side takes no resize", async () => {
  const world = resize_world({ page: [300, 80, 700, 700] });
  const frame = world.dock(world.a, "right", [700, 80, 1000, 700]);
  Object.assign(frame, { classList: { contains: (name: string) => name === "devtools-toolbox-iframe" } });
  world.focus_at(Object.assign(world.inside_frame(frame), { ownerDocument: { defaultView: { frameElement: frame } } }));
  let finish = () => {};
  Object.assign(world.a.toolbox!, { switchHost: () => new Promise<void>((resolve) => (finish = resolve)) });
  Object.assign(world.win, { setTimeout: () => 0, clearTimeout: () => undefined });
  const move = world.ask("pane.move", { direction: "left" }).catch(() => undefined);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(await world.resize("width", 1), refused("DevTools is still moving"));
  finish();
  await move;
  assert.deepEqual(await world.written(["width", 1]), ["dock a width 350px"]);
});

test("a resize acts in the window with the focus alone", async () => {
  const world = resize_world({ page: [300, 80, 1000, 700] });
  world.open_panel([0, 80, 300, 700]);
  const services = world.firefox.Services as Record<string, unknown>;
  const other_page = new FakeElement(undefined, { box: [0, 80, 1000, 700] });
  const other_doc = { documentElement: world.doc["documentElement"], getElementById: () => null, commandDispatcher: { focusedElement: other_page } };
  other_page.ownerDocument = other_doc;
  const other_tab = { name: "other", splitview: null, linkedPanel: "panel-other", linkedBrowser: other_page };
  services["focus"] = { activeWindow: { ...world.win, document: other_doc, SidebarController: { isOpen: false, launcherVisible: false }, gBrowser: { selectedTab: other_tab, tabContainer: {} } } };
  assert.deepEqual(await world.resize("width", 1), NO_SIDE_BORDER);
  services["focus"] = { activeWindow: null };
  assert.deepEqual(await world.resize("width", 1), refused("No Firefox window has the focus"));
  assert.deepEqual(world.writes, []);
  services["focus"] = { activeWindow: world.win };
  assert.deepEqual(await world.written(["width", 1]), ["panel width 250px"]);
});

test("a resize that cannot see DevTools, the sidebar or its box's area is not supported, and the core refuses args off the list", async () => {
  const world = resize_world({ page: [300, 80, 1000, 700] });
  world.open_panel([0, 80, 300, 700]);
  for (const args of [{ axis: "depth", steps: 1 }, { axis: "width", steps: 0 }, { axis: "width", steps: 21 }, { axis: "height", steps: 0.5 }, { steps: 1 }, { axis: "width" }]) assert.equal((await world.ask("pane.resize_focused", args)).ok, false, JSON.stringify(args));
  (world.sidebar_box as Styled).parentElement.clientWidth = 0;
  assert.deepEqual(await world.resize("width", 1), refused(NOT_SUPPORTED));
  (world.sidebar_box as Styled).parentElement.clientWidth = 1000;
  (world.sidebar as Record<string, unknown>)["isOpen"] = undefined;
  assert.deepEqual(await world.resize("width", 1), refused(NOT_SUPPORTED), "a sidebar it cannot read");
  world.win["SidebarController"] = undefined;
  assert.deepEqual(await world.resize("width", 1), refused(NOT_SUPPORTED), "no sidebar controller");
  Object.assign(world.win, { SidebarController: Object.assign(world.sidebar, { isOpen: true }) });
  world.firefox.module_exports = { DevToolsShim: {} };
  for (const axis of ["width", "height"] as const) assert.deepEqual(await world.resize(axis, 1), refused(NOT_SUPPORTED));
  delete (world.window.win.windowUtils as Record<string, unknown>)["toScreenRect"];
  assert.deepEqual(await world.resize("width", 1), refused(NOT_SUPPORTED));
  assert.deepEqual(world.writes, []);
});
