// The pane graph of desertfox-panes.js: eh, ej, ek and el by where the panes show, and ee there and back. Each window here has its panes at fake rectangles.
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
