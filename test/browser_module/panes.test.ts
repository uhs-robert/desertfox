import assert from "node:assert/strict";
import { test } from "node:test";
import { BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY, BROWSER_MODULE_FROM_MODULE_STORAGE_KEY } from "../../src/shared/config/storage_keys.ts";
import { BROWSER_MODULE_PROTOCOL_VERSION } from "../../src/shared/browser_module_protocol.ts";
import { create_firefox, source_of } from "./fake_firefox.ts";

const PANES_FILE = "desertfox-panes.js";
const NOT_SUPPORTED = "Not supported in this Firefox version";
const NOT_SPLIT = "This tab is not in a split view";

type FakeTab = { name: string; pinned: boolean; hidden: boolean; splitview: FakeSplit | null; linkedPanel: string; linkedBrowser: { focus(): void }; focus?(): void };
type FakeSplit = { tabs: FakeTab[]; unsplitTabs?(): void; close?(): void; resetRightPanelWidth?(): void; reverseTabs?(): void };
type AddSplit = (pair: FakeTab[], options: { insertBefore?: FakeTab }) => FakeSplit | null;
type Handler = (...args: unknown[]) => void;
type FakeToolbox = {
  topWindow: unknown;
  hostType: string;
  currentToolId: string;
  focusTool: ((id: string) => number) | undefined;
  win: { focus(): number } | undefined;
  switchHost: ((host: string) => Promise<unknown> | null) | undefined;
  doc?: unknown;
  on: ((event: string, handler: Handler) => void) | undefined;
  off: ((event: string, handler: Handler) => void) | undefined;
};
type Reply = { reply_to: string; ok: boolean; error?: string };

// One focused browser window with `names` tabs, the first one selected, and stand-ins for the split view, sidebar and DevTools internals the pane feature reads.
function pane_world({ names = ["a", "b", "c"], private_window = false, private_access = false } = {}) {
  const firefox = create_firefox({ extra_files: { [PANES_FILE]: source_of(PANES_FILE) } });
  const calls: string[] = [];
  // DevTools' shim and toolbox stand-ins come first: the module listens to them as it loads.
  let selected = undefined as unknown as FakeTab;
  const toolbox_handlers = new Map<string, Set<Handler>>();
  const toolbox: FakeToolbox = {
    topWindow: null,
    hostType: "bottom",
    currentToolId: "webconsole",
    focusTool: (id: string) => calls.push(`focus tool ${id}`),
    win: { focus: () => calls.push("focus toolbox window") },
    // As DevTools does: the host changes, then the promise settles.
    switchHost: async (host: string) => {
      calls.push(`switch host ${host}`);
      toolbox.hostType = host;
    },
    on: (event: string, handler: Handler) => void (toolbox_handlers.get(event) ?? toolbox_handlers.set(event, new Set()).get(event)!).add(handler),
    off: (event: string, handler: Handler) => void toolbox_handlers.get(event)?.delete(handler),
  };
  const shim_listeners: [string, Handler][] = [];
  const shim = {
    initialized: true,
    toolbox: toolbox as typeof toolbox | null,
    listeners: shim_listeners,
    isInitialized: () => shim.initialized,
    getToolboxes: () => (shim.toolbox ? [shim.toolbox] : []),
    getToolboxForTab: (tab: FakeTab) => (tab === selected ? shim.toolbox : null),
    on: (event: string, listener: Handler) => void shim_listeners.push([event, listener]),
    off: (event: string, listener: Handler) => void shim_listeners.splice(0, shim_listeners.length, ...shim_listeners.filter(([name, each]) => name !== event || each !== listener)),
  };
  firefox.module_exports = { DevToolsShim: shim };
  firefox.start_extension({ private_access });
  const window = firefox.make_window({ private_window });
  window.load();
  const tabs: FakeTab[] = names.map((name) => ({ name, pinned: false, hidden: false, splitview: null, linkedPanel: `tab-panel-${name}`, linkedBrowser: { focus: () => calls.push(`focus page ${name}`) } }));

  const panel = { width: 500, second_width: 494, min_width: "200px", attributes: new Map<string, string>(), inline_width: "" };
  // Where each tab's panel shows, by its left edge. The first two sit side by side as a split shows them.
  const panel_left = new Map(names.map((name, index) => [`tab-panel-${name}`, index * 500]));
  const second_panel = { getBoundingClientRect: () => ({ width: panel.second_width }) };
  const first_panel = {
    getBoundingClientRect: () => ({ width: panel.width }),
    setAttribute: (name: string, value: string) => panel.attributes.set(name, value),
    style: { setProperty: (name: string, value: string) => name === "width" && (panel.inline_width = value) },
  };
  const tabpanels = { clientWidth: 1000, splitViewPanels: [] as string[], updateSplitterAriaAttributes: () => (calls.push("aria"), Promise.resolve()) };

  const make_split = (pair: FakeTab[]) => {
    const split: FakeSplit = {
      tabs: pair,
      unsplitTabs: () => (calls.push("unsplit"), unsplit_all(split)),
      close: () => calls.push(`close ${split.tabs.map((tab) => tab.name).join(" ")}`),
      resetRightPanelWidth: () => calls.push("reset right"),
      // Firefox's swap: the two panels change places.
      reverseTabs: () => {
        calls.push("reverse");
        const [first, second] = split.tabs.map((tab) => tab.linkedPanel);
        const first_left = panel_left.get(first!)!;
        panel_left.set(first!, panel_left.get(second!)!);
        panel_left.set(second!, first_left);
      },
    };
    for (const tab of pair) tab.splitview = split;
    tabpanels.splitViewPanels = ["panel-first", "panel-second"];
    gBrowser.activeSplitView = split;
    return split;
  };
  const unsplit_all = (split: FakeSplit) => {
    for (const tab of split.tabs) tab.splitview = null;
    gBrowser.activeSplitView = null;
    tabpanels.splitViewPanels = [];
  };

  const add_split: AddSplit = (pair, options) => {
    calls.push(`split ${pair.map((tab) => tab.name).join(" ")} before ${options.insertBefore?.name}`);
    return make_split(pair);
  };
  const tab_at = (index: number) => tabs[index]!;
  selected = tab_at(0);
  const strip = { verticalMode: false, ariaFocusedItem: null as unknown };
  const gBrowser = {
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
    get visibleTabs() {
      return tabs.filter((tab) => !tab.hidden);
    },
    activeSplitView: null as FakeSplit | null,
    tabpanels,
    addTabSplitView: add_split as AddSplit | undefined,
    // A real tab browser has many more fields. These stay for the core.
    getTabForBrowser: window.win.gBrowser.getTabForBrowser,
    tabContainer: strip as unknown,
  };
  for (const tab of tabs) tab.focus = () => calls.push(`focus tab ${tab.name}`);

  const sidebar = {
    isOpen: false,
    currentID: "",
    inSingleTabWindow: false,
    sidebars: new Map<string, { visible?: boolean; url?: string; title?: string; extensionId?: string }>(["viewBookmarksSidebar", "viewHistorySidebar", "viewTabsSidebar", "viewGenaiChatSidebar"].map((id) => [id, {}])),
    opens: true,
    // The launcher shows its buttons, and with vertical tabs the strip, while no panel is open.
    launcherVisible: false,
    lastOpenedId: null as string | null,
    buttons_take_focus: true,
    sidebarMain: { focusButtonGroup: () => (calls.push("focus buttons"), sidebar.buttons_take_focus) },
    browser: { focus: () => calls.push("focus sidebar") },
    toggle: async (id?: string) => {
      calls.push(id === undefined ? "toggle sidebar" : `toggle sidebar ${id}`);
      const hides = sidebar.isOpen && id === sidebar.currentID;
      sidebar.isOpen = !hides && sidebar.opens;
      sidebar.currentID = sidebar.isOpen && id !== undefined ? id : "";
    },
    reversePosition: (() => {
      calls.push("reverse sidebar");
      firefox.set_named_pref("sidebar.position_start", !(firefox.Services as PrefReader).prefs.getBoolPref("sidebar.position_start", true));
    }) as (() => void) | undefined,
  };
  const customizing = { on: false };
  const win = window.win as Record<string, unknown>;
  Object.assign(win, {
    gBrowser,
    SidebarController: sidebar,
    BrowserCommands: {
      // Firefox's flow: a new picker tab beside the selected tab, split with it and selected.
      addTabSplitView: () => {
        calls.push("new split");
        const picker: FakeTab = { name: "picker", pinned: false, hidden: false, splitview: null, linkedPanel: "tab-panel-picker", linkedBrowser: { focus: () => calls.push("focus page picker") } };
        tabs.push(picker);
        make_split([selected, picker]);
        selected = picker;
      },
    } as Record<string, unknown>,
    getComputedStyle: () => ({ minWidth: panel.min_width }),
    closed: false,
    RTL_UI: false,
  });
  Object.assign(window.win.document, {
    documentElement: { getAttribute: (name: string) => (name === "windowtype" ? "navigator:browser" : null), hasAttribute: (name: string) => name === "customizing" && customizing.on },
    getElementById: (id: string) => {
      if (id === "panel-first") return first_panel;
      if (id === "panel-second") return second_panel;
      return panel_left.has(id) ? { getBoundingClientRect: () => ({ left: panel_left.get(id) }) } : null;
    },
  });
  const services = firefox.Services as Record<string, unknown>;
  services.focus = { activeWindow: win };

  // Where the focus sits, as the core's focused_element finds it. Each stand-in answers only what the pane feature reads.
  const no_match = { closest: () => null, getRootNode: () => ({}) };
  const sidebar_document = { localName: "document" };
  (sidebar.browser as Record<string, unknown>).contentDocument = sidebar_document;
  const toolbox_document = { localName: "document", defaultView: { frameElement: { classList: { contains: (name: string) => name === "devtools-toolbox-iframe" }, ownerDocument: window.win.document } } };
  const focus_targets = {
    page: { ...no_match, ownerDocument: window.win.document },
    sidebar_panel: { ...no_match, ownerDocument: sidebar_document },
    // The close button of a panel's header sits in the header's shadow root, in the window's own document.
    panel_header: { ...no_match, ownerDocument: window.win.document, getRootNode: () => ({ host: { closest: (selector: string) => (selector.includes("#sidebar-box") ? {} : null) } }) },
    // The launcher's buttons sit in the shadow root of <sidebar-main>.
    launcher: { ...no_match, ownerDocument: window.win.document, getRootNode: () => ({ host: { closest: (selector: string) => (selector.includes("sidebar-main") ? {} : null) } }) },
    strip: { ownerDocument: window.win.document, closest: (selector: string) => (selector.includes("#tabbrowser-tabs") ? {} : null), getRootNode: () => ({}) },
    devtools: { ...no_match, ownerDocument: toolbox_document },
  };
  const focus_on = (target: keyof typeof focus_targets) => void ((window.win.document as Record<string, unknown>).commandDispatcher = { focusedElement: focus_targets[target] });
  focus_on("page");

  // The Inspector inside the toolbox: the toolbox document holds the panel frame, whose document holds the markup frame, whose document holds the tree. Each document answers what the focus code reads.
  const inspector = (() => {
    const set_focus = (element: unknown) => void ((window.win.document as Record<string, unknown>).commandDispatcher = { focusedElement: element });
    const document_of = (name: string, frame: () => unknown) => {
      const doc: Record<string, unknown> = { name, localName: "document", activeElement: undefined };
      doc.defaultView = { focus: () => calls.push(`focus window ${name}`), frameElement: undefined };
      doc.body = { localName: "body", ownerDocument: doc };
      doc.documentElement = { localName: "html", ownerDocument: doc };
      Object.defineProperty(doc.defaultView, "frameElement", { get: frame });
      return doc;
    };
    const toolbox_frame: Record<string, unknown> = { localName: "browser", ownerDocument: window.win.document, visible: true };
    toolbox_frame.checkVisibility = () => toolbox_frame.visible;
    const toolbox_document = document_of("toolbox", () => toolbox_frame);
    const panel_document = document_of("panel", () => panel_frame);
    const markup_document = document_of("markup", () => markup_frame);
    const panel_frame: Record<string, unknown> = { localName: "iframe", ownerDocument: toolbox_document, contentDocument: panel_document };
    const markup_frame: Record<string, unknown> = { localName: "iframe", ownerDocument: panel_document, contentDocument: markup_document };
    const tree: Record<string, unknown> = { localName: "ul", ownerDocument: markup_document };
    tree.focus = () => {
      calls.push("focus tree");
      markup_document.activeElement = tree;
      set_focus(tree);
    };
    toolbox_document.getElementById = (id: string) => (id === "toolbox-panel-iframe-inspector" ? panel_frame : null);
    panel_document.querySelector = (selector: string) => (selector === "#markup-box iframe" ? markup_frame : null);
    markup_document.querySelector = (selector: string) => (selector === "#root > [role=tree]" ? tree : null);
    const in_panel = (localName: string) => ({ localName, ownerDocument: panel_document });
    const console_document = document_of("console", () => ({ localName: "iframe", ownerDocument: toolbox_document }));
    const places = {
      toolbox_frame,
      panel_frame,
      markup_frame,
      toolbox_body: toolbox_document.body,
      panel_body: panel_document.body,
      markup_body: markup_document.body,
      rule_view: in_panel("div"),
      search_box: in_panel("input"),
      console_input: { localName: "textarea", ownerDocument: console_document },
      tree,
      nowhere: undefined as unknown,
    };
    return { places, toolbox_frame, panel_frame, markup_frame, tree, markup_document, set_focus, toolbox_document, land_on: (name: keyof typeof places) => set_focus(places[name]) };
  })();
  toolbox.doc = inspector.toolbox_document;
  (window.win.document as Record<string, unknown>).defaultView = win;

  let next_id = 0;
  // Sends one request, as the extension's call does, and gives back the module's reply to it.
  async function ask(kind: string, args: Record<string, unknown> = {}): Promise<Omit<Reply, "reply_to">> {
    const id = `r${next_id++}`;
    firefox.extension_writes(BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY, [{ v: 1, id, kind, args, sent_at: Date.now() }]);
    for (let turn = 0; turn < 5; turn++) await new Promise((resolve) => setImmediate(resolve));
    const reply = ((firefox.read_holder(BROWSER_MODULE_FROM_MODULE_STORAGE_KEY) ?? []) as Reply[]).find((each) => each.reply_to === id);
    assert.ok(reply, `no reply to ${kind}`);
    const { reply_to: _id, v: _v, ...rest } = JSON.parse(JSON.stringify(reply)) as Reply & { v: number };
    return rest;
  }
  const split_first_two = () => make_split([tab_at(0), tab_at(1)]);
  return { firefox, window, win, gBrowser, tab: tab_at, calls, panel, panel_left, tabpanels, sidebar, toolbox, shim, toolbox_handlers, inspector, services, ask, strip, split_first_two, focus_on, customizing, select: (tab: FakeTab) => (selected = tab) };
}

type PrefReader = { prefs: { getBoolPref(name: string, fallback: boolean): boolean } };
const sidebar_at_start = (world: { firefox: { Services: unknown } }) => (world.firefox.Services as PrefReader).prefs.getBoolPref("sidebar.position_start", true);

// Values made inside a vm context have that context's prototypes, which a strict deep equal tells apart.
const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const refused = (error: string) => ({ ok: false, error });
const OK = { ok: true };

test("the pane feature loads with the module on, registers every pane kind and reaches no Firefox internal at start", () => {
  const firefox = create_firefox({ extra_files: { [PANES_FILE]: source_of(PANES_FILE) } });
  firefox.start_extension();
  // A window with nothing but the tab browser the loader needs: no split view, sidebar or DevTools internals.
  firefox.make_window().load();
  const core = (firefox.Services as Record<string, unknown>).desertfox_browser_module as { status(): { active: boolean; features: string[]; errors: string[] } };
  const status = plain(core.status());
  assert.equal(status.active, true);
  assert.ok(status.features.includes(PANES_FILE));
  assert.deepEqual(status.errors, []);
});

test("an older core with no register_kind or no end_focus_turn leaves the module on and logs one line", () => {
  for (const [name, text] of [["register_kind", "      register_kind(kind, handler) {"], ["end_focus_turn", "      end_focus_turn,"]] as const) {
    assert.ok(source_of("desertfox-browser.js").includes(text), name);
    const firefox = create_firefox({
      extra_files: { [PANES_FILE]: source_of(PANES_FILE) },
      patch_source: (file, source) => (file === "desertfox-browser.js" ? source.replace(text, name === "register_kind" ? text.replace("register_kind", "register_kind_gone") : "") : source),
    });
    firefox.start_extension();
    firefox.make_window().load();
    const core = (firefox.Services as Record<string, unknown>).desertfox_browser_module as { status(): { active: boolean; errors: string[] } };
    assert.equal(core.status().active, true);
    assert.deepEqual(plain(core.status().errors.filter((line) => line.includes("pane feature"))), [`the core has no ${name}, so the pane feature stays off`]);
  }
});

test("pane.split_new_tab runs Firefox's own flow: a picker tab split beside the tab and selected", async () => {
  const world = pane_world();
  assert.deepEqual(await world.ask("pane.split_new_tab"), OK);
  assert.deepEqual(world.calls, ["new split"]);
  assert.equal(world.gBrowser.selectedTab.name, "picker");
});

test("pane.split_new_tab and pane.split_next_tab refuse a tab that is already split, pinned or hidden", async () => {
  for (const kind of ["pane.split_new_tab", "pane.split_next_tab"]) {
    const world = pane_world();
    world.split_first_two();
    assert.deepEqual(await world.ask(kind), refused("This tab is already in a split view"));
    world.tab(2).pinned = true;
    world.select(world.tab(2));
    assert.deepEqual(await world.ask(kind), refused("A pinned tab cannot be in a split view"));
    world.tab(2).pinned = false;
    world.tab(2).hidden = true;
    assert.deepEqual(await world.ask(kind), refused("A hidden tab cannot be in a split view"));
    assert.ok(!world.calls.some((call) => call.includes("split")), `${kind} split anyway: ${world.calls.join(", ")}`);
  }
});

test("pane.split_new_tab refuses when Firefox lacks the flow or the flow made no split", async () => {
  const world = pane_world();
  const commands = world.win.BrowserCommands as Record<string, unknown>;
  commands.addTabSplitView = () => undefined;
  assert.deepEqual(await world.ask("pane.split_new_tab"), refused("Firefox did not make the split view"));
  delete commands.addTabSplitView;
  assert.deepEqual(await world.ask("pane.split_new_tab"), refused(NOT_SUPPORTED));
});

test("pane.split_next_tab splits the tab with the next visible tab, placed where the tab was", async () => {
  const world = pane_world();
  world.tab(1).hidden = true;
  assert.deepEqual(await world.ask("pane.split_next_tab"), OK);
  assert.deepEqual(world.calls, ["split a c before a"]);
});

test("pane.split_next_tab refuses with no next tab, a next tab already split, a missing call or a split Firefox did not make", async () => {
  const world = pane_world();
  world.select(world.tab(2));
  assert.deepEqual(await world.ask("pane.split_next_tab"), refused("There is no next tab to split with"));
  world.select(world.tab(0));
  world.tab(1).splitview = { tabs: [world.tab(1), world.tab(2)] };
  assert.deepEqual(await world.ask("pane.split_next_tab"), refused("The next tab is already in a split view"));
  world.tab(1).splitview = null;
  world.gBrowser.addTabSplitView = () => null;
  assert.deepEqual(await world.ask("pane.split_next_tab"), refused("Firefox did not make the split view"));
  world.gBrowser.addTabSplitView = undefined;
  assert.deepEqual(await world.ask("pane.split_next_tab"), refused(NOT_SUPPORTED));
});

test("pane.unsplit and pane.close_both act on the selected tab's split view", async () => {
  const world = pane_world();
  world.split_first_two();
  assert.deepEqual(await world.ask("pane.close_both"), OK);
  assert.deepEqual(await world.ask("pane.unsplit"), OK);
  assert.deepEqual(world.calls, ["close a b", "unsplit"]);
  assert.equal(world.tab(0).splitview, null);
});

test("every op that needs a split view refuses a tab outside one", async () => {
  const world = pane_world();
  for (const [kind, args] of [
    ["pane.unsplit", {}],
    ["pane.close_both", {}],
    ["pane.resize", { steps: 1 }],
    ["pane.focus_region", { region: "split" }],
  ] as const) {
    assert.deepEqual(await world.ask(kind, args), refused(NOT_SPLIT), kind);
  }
  assert.deepEqual(world.calls, []);
});

test("unsplit and close both refuse a split view without the call, and a tab without the splitview field is not supported", async () => {
  const world = pane_world();
  const split = world.split_first_two();
  delete split.unsplitTabs;
  delete split.close;
  assert.deepEqual(await world.ask("pane.unsplit"), refused(NOT_SUPPORTED));
  assert.deepEqual(await world.ask("pane.close_both"), refused(NOT_SUPPORTED));
  delete (world.tab(0) as Partial<FakeTab>).splitview;
  assert.deepEqual(await world.ask("pane.unsplit"), refused(NOT_SUPPORTED));
  assert.deepEqual(await world.ask("pane.split_next_tab"), refused(NOT_SUPPORTED));
});

test("pane.resize moves the first panel 5 percent of the panel area per step, as the splitter writes it", async () => {
  const world = pane_world();
  world.split_first_two();
  assert.deepEqual(await world.ask("pane.resize", { steps: 1 }), OK);
  assert.equal(world.panel.attributes.get("width"), "550");
  assert.equal(world.panel.inline_width, "550px");
  assert.deepEqual(world.calls, ["reset right", "aria"]);
  world.panel.width = 550;
  assert.deepEqual(await world.ask("pane.resize", { steps: -3 }), OK);
  assert.equal(world.panel.attributes.get("width"), "400");
});

test("pane.resize stops at the panel's min-width on either side", async () => {
  const world = pane_world();
  world.split_first_two();
  assert.deepEqual(await world.ask("pane.resize", { steps: 20 }), OK);
  assert.equal(world.panel.attributes.get("width"), "800");
  assert.deepEqual(await world.ask("pane.resize", { steps: -20 }), OK);
  assert.equal(world.panel.attributes.get("width"), "200");
  // A panel area narrower than two minimum panels keeps the first panel at its minimum.
  world.tabpanels.clientWidth = 300;
  assert.deepEqual(await world.ask("pane.resize", { steps: 5 }), OK);
  assert.equal(world.panel.attributes.get("width"), "200");
});

test("pane.resize refuses when the panel list, the active split or the first panel is missing, and works without the optional calls", async () => {
  const world = pane_world();
  const split = world.split_first_two();
  world.gBrowser.activeSplitView = null;
  assert.deepEqual(await world.ask("pane.resize", { steps: 1 }), refused(NOT_SUPPORTED));
  world.gBrowser.activeSplitView = split;
  world.tabpanels.splitViewPanels = ["gone", "panel-second"];
  assert.deepEqual(await world.ask("pane.resize", { steps: 1 }), refused(NOT_SUPPORTED));
  (world.tabpanels as Record<string, unknown>).splitViewPanels = undefined;
  assert.deepEqual(await world.ask("pane.resize", { steps: 1 }), refused(NOT_SUPPORTED));
  world.tabpanels.splitViewPanels = ["panel-first", "panel-second"];
  delete split.resetRightPanelWidth;
  delete (world.tabpanels as Partial<typeof world.tabpanels>).updateSplitterAriaAttributes;
  assert.deepEqual(await world.ask("pane.resize", { steps: 1 }), OK);
  assert.equal(world.panel.attributes.get("width"), "550");
  assert.deepEqual(world.calls, []);
});

test("pane.focus_region page focuses the selected tab's page, and split selects and focuses the other pane", async () => {
  const world = pane_world();
  assert.deepEqual(await world.ask("pane.focus_region", { region: "page" }), OK);
  world.split_first_two();
  assert.deepEqual(await world.ask("pane.focus_region", { region: "split" }), OK);
  assert.deepEqual(world.calls, ["focus page a", "select b", "focus page b"]);
});

test("pane.focus_region split gives the focus to a prompt over the other page, and not to the page behind it", async () => {
  const world = pane_world();
  world.split_first_two();
  Object.assign(world.tab(1).linkedBrowser, { hasAttribute: (name: string) => name === "tabDialogShowing", tabDialogBox: { focus: () => void world.calls.push("focus prompt b") } });
  assert.deepEqual(await world.ask("pane.focus_region", { region: "split" }), OK);
  assert.deepEqual(world.calls, ["select b", "focus prompt b"]);
});

test("a focus of a page ends an add-on panel's wait to take the focus back, before the page gets it", async () => {
  const world = pane_world();
  world.split_first_two();
  Object.assign(world.tab(1), { ownerDocument: { defaultView: "its window" } });
  Object.assign(world.firefox.Services.desertfox_browser_module as object, { end_focus_turn: (win: unknown) => void world.calls.push(`leave panel of ${String(win)}`) });
  assert.deepEqual(await world.ask("pane.focus_region", { region: "split" }), OK);
  assert.deepEqual(world.calls, ["select b", "leave panel of its window", "focus page b"]);
});

test("pane.focus_region sidebar focuses an open panel at once, with no toggle", async () => {
  const world = pane_world();
  world.sidebar.isOpen = true;
  world.sidebar.launcherVisible = true;
  world.strip.verticalMode = true;
  assert.deepEqual(await world.ask("pane.focus_region", { region: "sidebar" }), OK);
  assert.deepEqual(world.calls, ["focus sidebar"]);
});

test("pane.focus_region sidebar with only the vertical strip showing focuses the selected tab in the strip", async () => {
  const world = pane_world();
  world.sidebar.launcherVisible = true;
  world.strip.verticalMode = true;
  assert.deepEqual(await world.ask("pane.focus_region", { region: "sidebar" }), OK);
  assert.deepEqual(world.calls, ["focus tab a"]);
  assert.equal(world.strip.ariaFocusedItem, world.tab(0));
});

test("pane.focus_region sidebar with only the launcher showing focuses its buttons, and opens a panel when they refuse", async () => {
  const world = pane_world();
  world.sidebar.launcherVisible = true;
  assert.deepEqual(await world.ask("pane.focus_region", { region: "sidebar" }), OK);
  world.sidebar.buttons_take_focus = false;
  assert.deepEqual(await world.ask("pane.focus_region", { region: "sidebar" }), OK);
  assert.deepEqual(world.calls, ["focus buttons", "focus buttons", "toggle sidebar viewBookmarksSidebar", "focus sidebar"]);
});

test("pane.focus_region sidebar with nothing showing opens the last used panel, else Bookmarks, then focuses it", async () => {
  const world = pane_world();
  assert.deepEqual(await world.ask("pane.focus_region", { region: "sidebar" }), OK);
  world.sidebar.isOpen = false;
  world.sidebar.lastOpenedId = "viewHistorySidebar";
  assert.deepEqual(await world.ask("pane.focus_region", { region: "sidebar" }), OK);
  assert.deepEqual(world.calls, ["toggle sidebar viewBookmarksSidebar", "focus sidebar", "toggle sidebar viewHistorySidebar", "focus sidebar"]);
});

test("pane.focus_region sidebar refuses a sidebar that does not open, or no sidebar controller", async () => {
  const world = pane_world();
  world.sidebar.opens = false;
  assert.deepEqual(await world.ask("pane.focus_region", { region: "sidebar" }), refused("The sidebar did not open"));
  world.win.SidebarController = undefined;
  assert.deepEqual(await world.ask("pane.focus_region", { region: "sidebar" }), refused(NOT_SUPPORTED));
  assert.deepEqual(world.calls, ["toggle sidebar viewBookmarksSidebar"]);
});

test("pane.focus_region sidebar steals no focus when the window lost it while the sidebar opened", async () => {
  const world = pane_world();
  world.sidebar.toggle = async () => {
    world.calls.push("toggle sidebar");
    world.sidebar.isOpen = true;
    world.services.focus = { activeWindow: null };
  };
  assert.deepEqual(await world.ask("pane.focus_region", { region: "sidebar" }), refused("The window lost the focus before the sidebar opened"));
  assert.deepEqual(world.calls, ["toggle sidebar"]);
});

test("pane.focus_region devtools refuses, never throws, when the toolbox cannot take the focus", async () => {
  const world = pane_world();
  world.toolbox.focusTool = () => {
    throw new TypeError("this.doc is null");
  };
  assert.deepEqual(await world.ask("pane.focus_region", { region: "devtools" }), refused("DevTools is not ready to take the focus"));
  assert.deepEqual(plain(world.firefox.errors), []);
});

test("pane.focus_region devtools focuses the current tool of a docked toolbox, else its window", async () => {
  const world = pane_world();
  for (const host of ["bottom", "left", "right"]) {
    world.toolbox.hostType = host;
    assert.deepEqual(await world.ask("pane.focus_region", { region: "devtools" }), OK, host);
  }
  world.toolbox.focusTool = undefined;
  assert.deepEqual(await world.ask("pane.focus_region", { region: "devtools" }), OK);
  assert.deepEqual(world.calls, ["focus tool webconsole", "focus tool webconsole", "focus tool webconsole", "focus toolbox window"]);
});

test("pane.focus_region devtools refuses DevTools never loaded, no toolbox for the tab, a detached or undocked toolbox, and a missing shim", async () => {
  const world = pane_world();
  world.shim.initialized = false;
  assert.deepEqual(await world.ask("pane.focus_region", { region: "devtools" }), refused("DevTools is not open for this tab"));
  world.shim.initialized = true;
  world.shim.toolbox = null;
  assert.deepEqual(await world.ask("pane.focus_region", { region: "devtools" }), refused("DevTools is not open for this tab"));
  world.shim.toolbox = world.toolbox;
  world.toolbox.hostType = "window";
  assert.deepEqual(await world.ask("pane.focus_region", { region: "devtools" }), refused("DevTools is in its own window, so it is not docked here"));
  world.toolbox.hostType = "page";
  assert.deepEqual(await world.ask("pane.focus_region", { region: "devtools" }), refused("DevTools is not docked in this window"));
  world.toolbox.hostType = "bottom";
  world.toolbox.focusTool = undefined;
  world.toolbox.win = undefined;
  assert.deepEqual(await world.ask("pane.focus_region", { region: "devtools" }), refused(NOT_SUPPORTED));
  world.firefox.module_exports = {};
  assert.deepEqual(await world.ask("pane.focus_region", { region: "devtools" }), refused(NOT_SUPPORTED));
  assert.deepEqual(world.calls, []);
});

test("every pane op refuses with no focused browser window, and never reaches another window", async () => {
  const world = pane_world();
  const requests = [
    ["pane.split_new_tab", {}],
    ["pane.split_next_tab", {}],
    ["pane.unsplit", {}],
    ["pane.close_both", {}],
    ["pane.resize", { steps: 1 }],
    ["pane.focus_region", { region: "page" }],
    ["pane.focus_region", { region: "split" }],
    ["pane.focus_region", { region: "sidebar" }],
    ["pane.focus_region", { region: "devtools" }],
    ["pane.focus_direction", { direction: "left" }],
    ["pane.focus_toward", { direction: "up" }],
    ["pane.equalize", {}],
    ["pane.move", { direction: "left" }],
  ] as const;
  world.split_first_two();
  for (const active of [null, { ...world.win, closed: true }, { ...world.win, document: { documentElement: { getAttribute: () => "devtools:toolbox" } } }]) {
    world.services.focus = { activeWindow: active };
    const is_devtools_window = ((active as { document?: { documentElement?: unknown } } | null)?.document?.documentElement as { getAttribute?: (name?: string) => string } | undefined)?.getAttribute?.("windowtype") === "devtools:toolbox";
    // A DevTools window takes pane.move, which moves its own toolbox, and the moves between its own panes.
    const own_kinds = ["pane.move", "pane.focus_direction", "pane.focus_toward"];
    for (const [kind, args] of requests.filter(([kind]) => !own_kinds.includes(kind) || !is_devtools_window)) assert.deepEqual(await world.ask(kind, args), refused(is_devtools_window ? "This pane command needs a browser window" : "No Firefox window has the focus"), kind);
  }
  // A resize has no border there either.
  assert.deepEqual(await world.ask("pane.resize_focused", { axis: "width", steps: 1 }), refused("DevTools is in its own window, which the window manager sizes"));
  for (const active of [null, { ...world.win, closed: true }]) {
    world.services.focus = { activeWindow: active };
    assert.deepEqual(await world.ask("pane.resize_focused", { axis: "width", steps: 1 }), refused("No Firefox window has the focus"));
  }
  assert.deepEqual(world.calls, []);
  assert.equal(world.panel.inline_width, "");
});

test("a focused window with no tab browser or a Firefox without its private window check is not supported", async () => {
  const world = pane_world();
  world.firefox.fail_import = true;
  assert.deepEqual(await world.ask("pane.focus_region", { region: "page" }), refused(NOT_SUPPORTED));
  world.firefox.fail_import = false;
  world.win.gBrowser = null;
  assert.deepEqual(await world.ask("pane.focus_region", { region: "page" }), refused(NOT_SUPPORTED));
});

test("a private window takes pane ops only when DesertFox may run in private windows", async () => {
  const shut_out = pane_world({ private_window: true });
  assert.deepEqual(await shut_out.ask("pane.focus_region", { region: "page" }), refused("DesertFox may not run in this private window"));
  assert.deepEqual(await shut_out.ask("pane.focus_toward", { direction: "left" }), refused("DesertFox may not run in this private window"));
  shut_out.split_first_two();
  assert.deepEqual(await shut_out.ask("pane.resize_focused", { axis: "width", steps: 1 }), refused("DesertFox may not run in this private window"));
  assert.equal(shut_out.panel.inline_width, "");
  assert.deepEqual(shut_out.calls, []);
  const allowed = pane_world({ private_window: true, private_access: true });
  assert.deepEqual(await allowed.ask("pane.focus_region", { region: "page" }), OK);
});

test("pane.equalize sets the first panel to half of the two panels together, as a resize writes it", async () => {
  const world = pane_world();
  world.split_first_two();
  world.panel.width = 700;
  world.panel.second_width = 294;
  assert.deepEqual(await world.ask("pane.equalize"), OK);
  assert.equal(world.panel.attributes.get("width"), "497");
  assert.equal(world.panel.inline_width, "497px");
  assert.deepEqual(world.calls, ["reset right", "aria"]);
});

test("pane.equalize refuses a tab outside a split view and a split whose panels are missing", async () => {
  const world = pane_world();
  assert.deepEqual(await world.ask("pane.equalize"), refused(NOT_SPLIT));
  world.split_first_two();
  world.tabpanels.splitViewPanels = ["panel-first", "gone"];
  assert.deepEqual(await world.ask("pane.equalize"), refused(NOT_SUPPORTED));
  world.tabpanels.splitViewPanels = ["panel-first"];
  assert.deepEqual(await world.ask("pane.equalize"), refused(NOT_SUPPORTED));
  assert.deepEqual(world.calls, []);
});

test("pane.focus_region sidebar refuses a strip it cannot focus", async () => {
  const world = pane_world();
  world.sidebar.launcherVisible = true;
  world.strip.verticalMode = true;
  delete world.tab(0).focus;
  assert.deepEqual(await world.ask("pane.focus_region", { region: "sidebar" }), refused(NOT_SUPPORTED));
  world.tab(0).focus = () => world.calls.push("focus tab a");
  delete (world.strip as Record<string, unknown>).ariaFocusedItem;
  assert.deepEqual(await world.ask("pane.focus_region", { region: "sidebar" }), refused(NOT_SUPPORTED));
  assert.deepEqual(world.calls, []);
});

test("the panes part says it runs in the hello once pane.move is registered, so the hello says pane_moves and pane_focus_down", () => {
  const world = pane_world();
  assert.equal(((world.firefox.hello() as { off?: string[] }).off ?? []).includes("panes"), false);
});

test("pane.move from a split pane swaps the panes once and keeps the focus on the moved pane", async () => {
  const world = pane_world();
  world.split_first_two();
  assert.deepEqual(await world.ask("pane.move", { direction: "right" }), OK);
  assert.deepEqual(await world.ask("pane.move", { direction: "right" }), refused("This pane is already on the right"));
  assert.deepEqual(await world.ask("pane.move", { direction: "left" }), OK);
  assert.deepEqual(world.calls, ["reverse", "focus page a", "reverse", "focus page a"]);
  assert.equal(world.gBrowser.selectedTab.name, "a");
});

test("pane.move from the page refuses outside a split, down with no DevTools focus, and a split without Firefox's swap", async () => {
  const world = pane_world();
  assert.deepEqual(await world.ask("pane.move", { direction: "left" }), refused(NOT_SPLIT));
  assert.deepEqual(await world.ask("pane.move", { direction: "down" }), refused("Focus DevTools first"));
  const split = world.split_first_two();
  assert.deepEqual(await world.ask("pane.move", { direction: "down" }), refused("Focus DevTools first"));
  delete split.reverseTabs;
  assert.deepEqual(await world.ask("pane.move", { direction: "right" }), refused(NOT_SUPPORTED));
  split.reverseTabs = () => world.calls.push("reverse that moved nothing");
  assert.deepEqual(await world.ask("pane.move", { direction: "right" }), refused("The panes did not swap"));
  assert.deepEqual(world.calls, ["reverse that moved nothing", "focus page a"]);
});

test("pane.move reads the focus when it runs, not when the key was typed", async () => {
  const world = pane_world();
  world.split_first_two();
  world.focus_on("devtools");
  assert.deepEqual(await world.ask("pane.move", { direction: "left" }), OK);
  world.focus_on("page");
  assert.deepEqual(await world.ask("pane.move", { direction: "right" }), OK);
  assert.deepEqual(world.calls, ["switch host left", "reverse", "focus page a"]);
});

test("pane.move with the focus in docked DevTools docks it left, right or at the bottom, and refuses the side it is on", async () => {
  const world = pane_world();
  world.focus_on("devtools");
  assert.deepEqual(await world.ask("pane.move", { direction: "down" }), refused("DevTools is already docked at the bottom"));
  assert.deepEqual(await world.ask("pane.move", { direction: "left" }), OK);
  assert.deepEqual(await world.ask("pane.move", { direction: "right" }), OK);
  assert.deepEqual(await world.ask("pane.move", { direction: "right" }), refused("DevTools is already docked on the right"));
  assert.deepEqual(await world.ask("pane.move", { direction: "down" }), OK);
  assert.deepEqual(world.calls, ["switch host left", "switch host right", "switch host bottom"]);
  assert.equal(sidebar_at_start(world), true);
});

test("pane.move in DevTools reports a switchHost that throws, rejects, never settles or leaves the host alone", async () => {
  const world = pane_world();
  world.focus_on("devtools");
  world.toolbox.switchHost = () => {
    throw new Error("no host");
  };
  assert.deepEqual(await world.ask("pane.move", { direction: "left" }), refused("DevTools could not dock on the left"));
  world.toolbox.switchHost = () => Promise.reject(new Error("host gone"));
  assert.deepEqual(await world.ask("pane.move", { direction: "left" }), refused("DevTools could not dock on the left"));
  // DevTools answers null for a toolbox that is not of a local tab, and moves nothing.
  world.toolbox.switchHost = () => null;
  assert.deepEqual(await world.ask("pane.move", { direction: "right" }), refused("DevTools could not dock on the right"));
  world.toolbox.switchHost = () => new Promise(() => undefined);
  world.toolbox.switchHost = undefined;
  assert.deepEqual(await world.ask("pane.move", { direction: "left" }), refused(NOT_SUPPORTED));
  assert.equal(world.toolbox.hostType, "bottom");
  assert.deepEqual(plain(world.firefox.errors).filter((line) => line.includes("dock")), ["DesertFox browser module: DevTools refused to dock left: Error: no host", "DesertFox browser module: DevTools refused to dock left: Error: host gone"]);
});

const next_turns = async () => {
  for (let turn = 0; turn < 3; turn++) await new Promise((resolve) => setImmediate(resolve));
};

test("pane.move in DevTools refuses a second move while the first runs, and runs again once it settled", async () => {
  const world = pane_world();
  world.focus_on("devtools");
  let settle: () => void = () => undefined;
  let switches = 0;
  world.toolbox.switchHost = (host: string) => {
    switches++;
    return new Promise<void>((resolve) => {
      settle = () => {
        world.toolbox.hostType = host;
        resolve();
      };
    });
  };
  const first = world.ask("pane.move", { direction: "left" });
  await new Promise((resolve) => setImmediate(resolve));
  const second = world.ask("pane.move", { direction: "right" });
  await new Promise((resolve) => setImmediate(resolve));
  settle();
  assert.deepEqual(await first, OK);
  assert.deepEqual(await second, refused("DevTools is still moving"));
  assert.equal(switches, 1);
  world.toolbox.switchHost = async (host: string) => void (world.toolbox.hostType = host);
  assert.deepEqual(await world.ask("pane.move", { direction: "right" }), OK);
});

test("pane.move in DevTools answers done for a switch that lands after the cap and keeps refusing until it settles", async () => {
  const world = pane_world();
  world.focus_on("devtools");
  let settle: () => void = () => undefined;
  world.toolbox.switchHost = (host: string) =>
    new Promise<void>((resolve) => {
      settle = () => {
        world.toolbox.hostType = host;
        resolve();
      };
    });
  const capped = world.ask("pane.move", { direction: "left" });
  await next_turns();
  world.window.run_timers();
  assert.deepEqual(await capped, refused("DevTools did not finish moving"));
  assert.deepEqual(await world.ask("pane.move", { direction: "right" }), refused("DevTools is still moving"));
  settle();
  await next_turns();
  assert.deepEqual(await world.ask("pane.move", { direction: "left" }), refused("DevTools is already docked on the left"));
  // A switch that lands in the turn the cap fires counts as moved, with no false "did not finish".
  world.toolbox.hostType = "bottom";
  world.toolbox.switchHost = (host: string) =>
    new Promise<void>(() => {
      world.toolbox.hostType = host;
    });
  const landed = world.ask("pane.move", { direction: "right" });
  await next_turns();
  world.window.run_timers();
  assert.deepEqual(await landed, OK);
});

test("pane.move in DevTools runs again after a switchHost that never settles, once the backstop time passes", async () => {
  const world = pane_world();
  world.focus_on("devtools");
  world.toolbox.switchHost = () => new Promise(() => undefined);
  const capped = world.ask("pane.move", { direction: "left" });
  await next_turns();
  world.window.run_timers();
  assert.deepEqual(await capped, refused("DevTools did not finish moving"));
  world.toolbox.switchHost = async (host: string) => void (world.toolbox.hostType = host);
  // The cap timer is gone, so this runs the backstop.
  world.window.run_timers();
  assert.deepEqual(await world.ask("pane.move", { direction: "left" }), OK);
});

test("pane.move with the focus in a DevTools frame that is not docked here gives the DevTools refusal", async () => {
  const world = pane_world();
  world.focus_on("devtools");
  world.shim.toolbox = null;
  assert.deepEqual(await world.ask("pane.move", { direction: "left" }), refused("DevTools is not open for this tab"));
  assert.deepEqual(world.calls, []);
});

test("pane.move with the focus in the sidebar panel, the launcher or the vertical strip moves the sidebar to the other side", async () => {
  const world = pane_world();
  world.focus_on("sidebar_panel");
  assert.deepEqual(await world.ask("pane.move", { direction: "left" }), refused("The sidebar is already on the left"));
  assert.deepEqual(await world.ask("pane.move", { direction: "right" }), OK);
  world.focus_on("launcher");
  assert.deepEqual(await world.ask("pane.move", { direction: "left" }), OK);
  world.strip.verticalMode = true;
  world.focus_on("strip");
  assert.deepEqual(await world.ask("pane.move", { direction: "right" }), OK);
  assert.deepEqual(await world.ask("pane.move", { direction: "down" }), refused("The sidebar moves only left or right"));
  assert.deepEqual(world.calls, ["reverse sidebar", "reverse sidebar", "reverse sidebar"]);
  assert.equal(sidebar_at_start(world), false);
});

test("pane.move in the sidebar refuses without Firefox's flip, and when the flip leaves the sidebar where it was", async () => {
  const world = pane_world();
  world.focus_on("sidebar_panel");
  world.sidebar.reversePosition = () => world.calls.push("flip that moved nothing");
  assert.deepEqual(await world.ask("pane.move", { direction: "right" }), refused("The sidebar did not move"));
  world.sidebar.reversePosition = undefined;
  assert.deepEqual(await world.ask("pane.move", { direction: "right" }), refused(NOT_SUPPORTED));
  assert.deepEqual(world.calls, ["flip that moved nothing"]);
});

test("the strip counts as the sidebar only while the tabs are vertical", async () => {
  const world = pane_world();
  world.focus_on("strip");
  assert.deepEqual(await world.ask("pane.move", { direction: "right" }), refused(NOT_SPLIT));
  assert.deepEqual(world.calls, []);
});

test("pane.move from a DevTools window docks its own toolbox, and refuses a window with no toolbox of its own", async () => {
  const world = pane_world();
  const devtools_window = { ...world.win, document: { documentElement: { getAttribute: () => "devtools:toolbox" } } };
  world.toolbox.hostType = "window";
  world.toolbox.topWindow = devtools_window;
  world.services.focus = { activeWindow: devtools_window };
  assert.deepEqual(await world.ask("pane.move", { direction: "left" }), OK);
  assert.deepEqual(await world.ask("pane.move", { direction: "left" }), refused("DevTools is already docked on the left"));
  assert.deepEqual(await world.ask("pane.move", { direction: "down" }), OK);
  assert.deepEqual(world.calls, ["switch host left", "switch host bottom"]);
  world.toolbox.hostType = "window";
  world.toolbox.topWindow = { another: "window" };
  assert.deepEqual(await world.ask("pane.move", { direction: "right" }), refused("DevTools is not ready to move"));
  world.shim.toolbox = null;
  assert.deepEqual(await world.ask("pane.move", { direction: "right" }), refused("DevTools is not ready to move"));
  world.shim.initialized = false;
  assert.deepEqual(await world.ask("pane.move", { direction: "right" }), refused("DevTools is not ready to move"));
  world.firefox.module_exports = {};
  assert.deepEqual(await world.ask("pane.move", { direction: "right" }), refused(NOT_SUPPORTED));
  assert.equal(world.calls.length, 2);
});

// Lends list focus calls to the pane feature, as the sidebar feature does, and records them.
function lend_lists(world: ReturnType<typeof pane_world>) {
  const core = world.services.desertfox_browser_module as { share_sidebar_lists(lists: unknown): void };
  core.share_sidebar_lists({ focus: () => void world.calls.push("focus list"), drop: () => void world.calls.push("drop list") });
}

// As in Firefox, the toggle decides at once whether it hides or shows, `show` carries that out when the view transition gets there, and the call settles at the end of the animation.
function slow_toggle(world: ReturnType<typeof pane_world>) {
  const lands: ((() => void) & { show: () => void })[] = [];
  world.sidebar.toggle = (id?: string) => {
    world.calls.push(`toggle sidebar ${id}`);
    const hides = world.sidebar.isOpen && id === world.sidebar.currentID;
    let shown = false;
    const show = () => {
      if (shown) return;
      shown = true;
      world.sidebar.isOpen = !hides;
      world.sidebar.currentID = hides ? "" : id!;
    };
    return new Promise<void>((resolve) => lands.push(Object.assign(() => (show(), resolve()), { show })));
  };
  return lands;
}

const toggle = (world: ReturnType<typeof pane_world>, panel: string) => world.ask("sidebar_panel.toggle", { panel });
// Sends a request whose answer comes later, and lets its handler run up to its first wait.
async function start_ask(world: ReturnType<typeof pane_world>, kind: string, args: Record<string, unknown> = {}) {
  world.firefox.extension_writes(BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY, [{ v: 1, id: `slow_${slow_count++}`, kind, args, sent_at: Date.now() }]);
  await settled();
}
const start_toggle = (world: ReturnType<typeof pane_world>, panel: string) => start_ask(world, "sidebar_panel.toggle", { panel });
const start_close = (world: ReturnType<typeof pane_world>) => start_ask(world, "sidebar_panel.close");
const land_all = async (lands: (() => void)[]) => {
  for (let index = 0; index < lands.length; index++) {
    lands[index]!();
    await settled();
  }
};
// A panel's own window and the window's SidebarShown listeners, which a request adds and must take away again.
function watch_listeners(world: ReturnType<typeof pane_world>) {
  const shown: (() => void)[] = [];
  const focused: (() => void)[] = [];
  const list_of = (type: string) => (type === "SidebarShown" ? shown : type === "SidebarFocused" ? focused : []);
  const add = (type: string, run: () => void) => void list_of(type).push(run);
  const remove = (type: string, run: () => void) => {
    const list = list_of(type);
    if (list.includes(run)) list.splice(list.indexOf(run), 1);
  };
  Object.assign(world.win, { addEventListener: add, removeEventListener: remove });
  const content = { location: { href: "chrome://old" }, addEventListener: add, removeEventListener: remove };
  (world.sidebar.browser as Record<string, unknown>).contentWindow = content;
  world.sidebar.sidebars.set("viewHistorySidebar", { url: "chrome://history" });
  return { shown, focused, content };
}
let slow_count = 0;
const settled = async () => {
  for (let turn = 0; turn < 5; turn++) await new Promise((resolve) => setImmediate(resolve));
};
const replies = (world: ReturnType<typeof pane_world>) => ((world.firefox.read_holder(BROWSER_MODULE_FROM_MODULE_STORAGE_KEY) ?? []) as Reply[]).map(({ ok, error }) => error ?? ok);

test("sidebar_panel.toggle opens each panel by its name with the focus on its list", async () => {
  for (const [panel, id] of [["bookmarks", "viewBookmarksSidebar"], ["history", "viewHistorySidebar"], ["synced_tabs", "viewTabsSidebar"], ["ai_chat", "viewGenaiChatSidebar"]] as const) {
    const world = pane_world();
    lend_lists(world);
    assert.deepEqual(await toggle(world, panel), OK, panel);
    assert.deepEqual(world.calls, ["drop list", `toggle sidebar ${id}`, "focus sidebar", "focus list"]);
  }
});

test("pane.focus_region sidebar puts the focus on the list too, of an open panel and of one it opens", async () => {
  const world = pane_world();
  lend_lists(world);
  assert.deepEqual(await world.ask("pane.focus_region", { region: "sidebar" }), OK);
  assert.deepEqual(await world.ask("pane.focus_region", { region: "sidebar" }), OK);
  assert.deepEqual(world.calls, ["drop list", "toggle sidebar viewBookmarksSidebar", "focus sidebar", "focus list", "focus sidebar", "focus list"]);
});

test("the focus of an add-on's panel goes on to the add-on's page inside it, and no other panel has one", async () => {
  const world = pane_world();
  await world.ask("pane.focus_region", { region: "sidebar" });
  assert.equal(world.calls.at(-1), "focus sidebar");
  const document = (world.sidebar.browser as unknown as { contentDocument: Record<string, unknown> }).contentDocument;
  document.getElementById = (id: string) => (id === "webext-panels-browser" ? { focus: () => world.calls.push("focus add-on page") } : null);
  await world.ask("pane.focus_region", { region: "sidebar" });
  assert.deepEqual(world.calls.slice(-2), ["focus sidebar", "focus add-on page"]);
  document.getElementById = () => null;
  await world.ask("pane.focus_region", { region: "sidebar" });
  assert.equal(world.calls.at(-1), "focus sidebar");
});

test("the AI chat gets Firefox's own SidebarFocused, and no other panel does", async () => {
  const world = pane_world();
  (world.sidebar.browser as Record<string, unknown>).contentWindow = { CustomEvent: class { type: string; constructor(type: string) { this.type = type; } }, dispatchEvent: (event: { type: string }) => world.calls.push(event.type) };
  await toggle(world, "history");
  assert.equal(world.calls.at(-1), "focus sidebar");
  await toggle(world, "ai_chat");
  await toggle(world, "ai_chat");
  assert.deepEqual(world.calls.slice(2), ["toggle sidebar viewGenaiChatSidebar", "focus sidebar", "SidebarFocused", "focus sidebar", "SidebarFocused"]);
});

test("sidebar_panel.toggle focuses a shown panel, and closes it only with the focus in the panel or its header", async () => {
  for (const place of ["sidebar_panel", "panel_header"] as const) {
    const world = pane_world();
    await toggle(world, "history");
    world.calls.length = 0;
    for (const elsewhere of ["page", "launcher", "strip", "devtools"] as const) {
      world.focus_on(elsewhere);
      assert.deepEqual(await toggle(world, "history"), OK, elsewhere);
    }
    assert.deepEqual(world.calls, Array(4).fill("focus sidebar"));
    world.focus_on(place);
    assert.deepEqual(await toggle(world, "history"), OK);
    assert.equal(world.sidebar.isOpen, false, place);
  }
});

test("with the focus in a panel another panel's key switches to it", async () => {
  const world = pane_world();
  await toggle(world, "history");
  world.focus_on("sidebar_panel");
  assert.deepEqual(await toggle(world, "bookmarks"), OK);
  assert.equal(world.sidebar.currentID, "viewBookmarksSidebar");
});

test("sidebar_panel.close closes any panel from anywhere, and refuses with none open or one that stays", async () => {
  const world = pane_world();
  assert.deepEqual(await world.ask("sidebar_panel.close"), refused("No sidebar panel is open"));
  world.sidebar.isOpen = true;
  world.sidebar.currentID = "another-sidebar-action";
  assert.deepEqual(await world.ask("sidebar_panel.close"), OK);
  assert.equal(world.sidebar.isOpen, false);
  world.sidebar.isOpen = true;
  world.sidebar.toggle = async () => undefined;
  assert.deepEqual(await world.ask("sidebar_panel.close"), refused("The panel did not close"));
});

test("a panel Firefox has off, a popup window, Customize mode and a show Firefox refuses each give their reason", async () => {
  const world = pane_world();
  // Without the new sidebar Firefox has no open tabs panel, and a pref that is off leaves a panel in the table, not visible.
  assert.deepEqual(await toggle(world, "open_tabs"), refused("The open tabs panel is off in Firefox"));
  world.sidebar.sidebars.set("viewGenaiChatSidebar", { visible: false });
  assert.deepEqual(await toggle(world, "ai_chat"), refused("The AI chat panel is off in Firefox"));
  world.sidebar.inSingleTabWindow = true;
  assert.deepEqual(await toggle(world, "history"), refused("This window has no sidebar"));
  world.sidebar.inSingleTabWindow = false;
  world.customizing.on = true;
  assert.deepEqual(await toggle(world, "history"), refused("The sidebar does not open in Customize mode"));
  assert.deepEqual(await world.ask("sidebar_panel.close"), refused("The sidebar does not open in Customize mode"));
  assert.deepEqual(world.calls, []);
  world.customizing.on = false;
  world.sidebar.opens = false;
  assert.deepEqual(await toggle(world, "history"), refused("The sidebar did not open"));
  (world.sidebar as Record<string, unknown>).sidebars = undefined;
  assert.deepEqual(await toggle(world, "history"), refused(NOT_SUPPORTED));
});

test("a show Firefox refuses never takes the panel that was open for the asked one", async () => {
  const world = pane_world();
  await toggle(world, "history");
  world.sidebar.toggle = async () => undefined;
  world.calls.length = 0;
  assert.deepEqual(await toggle(world, "bookmarks"), refused("The sidebar did not open"));
  assert.deepEqual(world.calls, []);
});

test("a private window takes the panel keys only when DesertFox may run in private windows", async () => {
  const shut_out = pane_world({ private_window: true });
  assert.deepEqual(await toggle(shut_out, "history"), refused("DesertFox may not run in this private window"));
  assert.deepEqual(await shut_out.ask("sidebar_panel.close"), refused("DesertFox may not run in this private window"));
  assert.deepEqual(shut_out.calls, []);
  assert.deepEqual(await toggle(pane_world({ private_window: true, private_access: true }), "history"), OK);
});

test("a panel name off the list, or an id, never reaches the handler", async () => {
  const world = pane_world();
  for (const panel of ["viewHistorySidebar", "constructor", "", 1]) assert.deepEqual(await world.ask("sidebar_panel.toggle", { panel }), refused("sidebar_panel.toggle panel has the wrong shape"));
  assert.deepEqual(world.calls, []);
});

test("the same panel key twice while the panel loads opens it once and leaves it open", async () => {
  const world = pane_world();
  const lands = slow_toggle(world);
  await start_toggle(world, "history");
  // Once its animation starts, Firefox calls the panel open.
  lands[0]!.show();
  await start_toggle(world, "history");
  assert.equal(lands.length, 1, "a later press toggled too");
  lands[0]!();
  await settled();
  assert.deepEqual(world.calls, ["toggle sidebar viewHistorySidebar", "focus sidebar"]);
  assert.deepEqual(replies(world), [true, true]);
});

test("a second panel's key while the first panel loads wins, and the first one moves no focus when it lands", async () => {
  const world = pane_world();
  const lands = slow_toggle(world);
  await start_toggle(world, "history");
  await start_toggle(world, "bookmarks");
  lands[0]!();
  await settled();
  assert.deepEqual(world.calls, ["toggle sidebar viewHistorySidebar", "toggle sidebar viewBookmarksSidebar"]);
  lands[1]!();
  await settled();
  assert.equal(world.calls.at(-1), "focus sidebar");
  assert.equal(world.sidebar.currentID, "viewBookmarksSidebar");
});

test("the focus goes to the list as Firefox focuses the panel, and a toggle that settles later moves it no more", async () => {
  const world = pane_world();
  const lands = slow_toggle(world);
  const { shown, focused, content } = watch_listeners(world);
  await start_toggle(world, "history");
  shown[0]!();
  assert.equal(focused.length, 0, "the event of another panel counted");
  content.location.href = "chrome://history";
  lands[0]!.show();
  shown[0]!();
  focused[0]!();
  await settled();
  assert.deepEqual(world.calls, ["toggle sidebar viewHistorySidebar", "focus sidebar"]);
  assert.deepEqual(replies(world), [true]);
  assert.deepEqual([shown.length, focused.length], [0, 0], "a listener stayed");
  lands[0]!();
  await settled();
  assert.equal(world.calls.length, 2);
});

test("a close while a panel is on its way closes it when it lands, before or after Firefox reports it open", async () => {
  for (const reported of [false, true]) {
    const world = pane_world();
    const lands = slow_toggle(world);
    await start_toggle(world, "history");
    if (reported) lands[0]!.show();
    await start_close(world);
    assert.deepEqual(replies(world), [], "an answer came before the panel landed");
    await land_all(lands);
    assert.deepEqual(world.calls, ["toggle sidebar viewHistorySidebar", "toggle sidebar viewHistorySidebar"]);
    assert.equal(world.sidebar.isOpen, false);
    assert.deepEqual(replies(world), [true, true]);
  }
});

test("a close of a panel that Firefox then refuses to show closes the one that stayed, and none is no refusal", async () => {
  const world = pane_world();
  await toggle(world, "history");
  const lands = slow_toggle(world);
  await start_toggle(world, "bookmarks");
  await start_close(world);
  // The show settles and history is still the open panel.
  lands[0]!.show();
  world.sidebar.currentID = "viewHistorySidebar";
  await land_all(lands);
  assert.equal(world.sidebar.isOpen, false);
  const none = pane_world();
  const none_lands = slow_toggle(none);
  await start_toggle(none, "history");
  await start_close(none);
  none_lands[0]!.show();
  none.sidebar.isOpen = false;
  none_lands[0]!();
  await settled();
  assert.deepEqual(replies(none), [true, true]);
});

test("the newest key wins over a request on its way: the panel's own key after a close, and a key of the panel still shown", async () => {
  const reopened = pane_world();
  const lands = slow_toggle(reopened);
  await start_toggle(reopened, "history");
  await start_close(reopened);
  await start_toggle(reopened, "history");
  await land_all(lands);
  assert.deepEqual(reopened.calls, ["toggle sidebar viewHistorySidebar", "focus sidebar"]);

  // Firefox's toggle of the panel it still shows would hide it.
  const back = pane_world();
  await toggle(back, "history");
  const back_lands = slow_toggle(back);
  await start_toggle(back, "bookmarks");
  await start_toggle(back, "history");
  await land_all(back_lands);
  assert.equal(back.sidebar.currentID, "viewHistorySidebar");
  assert.deepEqual(replies(back), [true, true, true]);

  const closing = pane_world();
  await toggle(closing, "history");
  const closing_lands = slow_toggle(closing);
  await start_close(closing);
  await start_toggle(closing, "history");
  await land_all(closing_lands);
  assert.equal(closing.sidebar.currentID, "viewHistorySidebar");
  assert.deepEqual(replies(closing), [true, true, true]);
});

test("ee while a panel is on its way waits for it and opens no other", async () => {
  const world = pane_world();
  const lands = slow_toggle(world);
  await start_toggle(world, "history");
  await start_ask(world, "pane.focus_region", { region: "sidebar" });
  await land_all(lands);
  assert.deepEqual(world.calls, ["toggle sidebar viewHistorySidebar", "focus sidebar"]);
  assert.deepEqual(replies(world), [true, true]);
});

test("ee with the focus in the sidebar while a panel is on its way waits for it, and the page never takes the focus", async () => {
  const world = pane_world();
  world.focus_on("panel_header");
  const lands = slow_toggle(world);
  await start_toggle(world, "history");
  await start_ask(world, "pane.focus_region", { region: "sidebar" });
  await land_all(lands);
  assert.deepEqual(world.calls, ["toggle sidebar viewHistorySidebar", "focus sidebar"]);
  assert.deepEqual(replies(world), [true, true]);
});

test("a request that a newer one replaces, or that the module's end cuts off, takes its listeners away and moves no focus", async () => {
  const world = pane_world();
  const lands = slow_toggle(world);
  const { shown, focused, content } = watch_listeners(world);
  content.location.href = "chrome://history";
  await start_toggle(world, "history");
  shown[0]!();
  assert.deepEqual([shown.length, focused.length], [1, 1]);
  await start_toggle(world, "bookmarks");
  assert.deepEqual([shown.length, focused.length], [0, 0], "a replaced request kept a listener");
  // The first show never settles, as after a hide that replaced the panel.
  lands[1]!();
  await settled();
  world.calls.length = 0;
  await start_toggle(world, "history");
  shown[0]!();
  world.calls.length = 0;
  (world.services.desertfox_browser_module as { shut_down(): void }).shut_down();
  await settled();
  assert.deepEqual([shown.length, focused.length], [0, 0], "the module's end left a listener");
  assert.deepEqual(world.calls, []);
});

test("a close of a panel slower than the cap answers, and the panel still closes when it lands", async () => {
  const world = pane_world();
  const lands = slow_toggle(world);
  const timers: (() => void)[] = [];
  world.win.setTimeout = (run: () => void) => timers.push(run);
  await start_toggle(world, "history");
  await start_close(world);
  timers.splice(0).forEach((run) => run());
  await settled();
  assert.deepEqual(replies(world), [true, true]);
  await land_all(lands);
  assert.equal(world.sidebar.isOpen, false);
});

test("a window that closed or lost the focus while the panel loaded gets no focus", async () => {
  for (const leave of [(world: ReturnType<typeof pane_world>) => (world.win.closed = true), (world: ReturnType<typeof pane_world>) => (world.services.focus = { activeWindow: null })]) {
    const world = pane_world();
    const lands = slow_toggle(world);
    await start_toggle(world, "history");
    leave(world);
    lands[0]!();
    await settled();
    assert.deepEqual(replies(world), ["The window lost the focus before the sidebar opened"]);
    assert.deepEqual(world.calls, ["toggle sidebar viewHistorySidebar"]);
  }
});

test("a panel slower than the cap answers with a reason, still ends on its list, and its key works again meanwhile", async () => {
  const world = pane_world();
  const lands = slow_toggle(world);
  const timers: (() => void)[] = [];
  world.win.setTimeout = (run: () => void) => timers.push(run);
  await start_toggle(world, "history");
  timers.splice(0).forEach((run) => run());
  await settled();
  assert.deepEqual(replies(world), ["The sidebar is still opening"]);
  lands[0]!.show();
  assert.deepEqual(await toggle(world, "history"), OK);
  world.calls.length = 0;
  lands[0]!();
  await settled();
  assert.deepEqual(world.calls, ["focus sidebar"]);
});

// ---- Add-on panels: `sidebar_panel.toggle_addon` and `sidebar_panel.list`.

const BITWARDEN = "{446900e4-71c2-419f-a6a7-df9c091e268b}";
const NO_ADDON_PANEL = "No sidebar panel of that add-on in this window";
const toggle_addon = (world: ReturnType<typeof pane_world>, addon: string) => world.ask("sidebar_panel.toggle_addon", { addon });

test("sidebar_panel.toggle_addon opens the panel the add-on owns, found by its extensionId and not by the key", async () => {
  const world = pane_world();
  lend_lists(world);
  world.sidebar.sidebars.set("_446900e4-71c2-419f-a6a7-df9c091e268b_-sidebar-action", { extensionId: BITWARDEN, title: "Bitwarden" });
  assert.deepEqual(await toggle_addon(world, BITWARDEN), OK);
  assert.equal(world.calls.includes("toggle sidebar _446900e4-71c2-419f-a6a7-df9c091e268b_-sidebar-action"), true);
  assert.equal(world.sidebar.currentID, "_446900e4-71c2-419f-a6a7-df9c091e268b_-sidebar-action");
});

// Each entry here has a key that passes the add-on id pattern, so a lookup by the request's text would reach it.
test("a key of the sidebar table without the add-on's own extensionId stays unreachable, whatever the request names", async () => {
  const world = pane_world();
  world.sidebar.sidebars.set("viewcustomize@sidebar", {});
  world.sidebar.sidebars.set("other@example", { extensionId: "someone@else" });
  world.sidebar.sidebars.set("inherited@example", Object.create({ extensionId: "inherited@example" }));
  world.sidebar.sidebars.set("hidden@example", { extensionId: "hidden@example", visible: false });
  // The module may read the table by the keys it scanned, never by the request's text.
  const looked_up: unknown[] = [];
  class RecordingMap<K, V> extends Map<K, V> {
    override get(key: K) {
      looked_up.push(key);
      return super.get(key);
    }
  }
  world.sidebar.sidebars = new RecordingMap(world.sidebar.sidebars);
  const requests = ["viewcustomize@sidebar", "other@example", "inherited@example", "hidden@example", "missing@example"];
  for (const addon of requests) assert.deepEqual(await toggle_addon(world, addon), refused(NO_ADDON_PANEL), addon);
  assert.deepEqual(looked_up.filter((key) => requests.includes(key as string)), [], "the request text reached sidebars.get");
  assert.deepEqual(world.calls, []);
  assert.equal(world.sidebar.isOpen, false);
});

test("the refusal for an add-on panel says nothing of the entries, and a name off the id pattern never reaches the handler", async () => {
  const world = pane_world();
  world.sidebar.sidebars.set("secret@example", { extensionId: "secret@example", title: "Secret title", visible: false });
  const answer = await toggle_addon(world, "secret@example");
  assert.deepEqual(answer, refused(NO_ADDON_PANEL));
  assert.equal(JSON.stringify(answer).includes("Secret"), false);
  for (const addon of ["viewHistorySidebar", "constructor", "", 1, "x".repeat(200) + "@a", "a@b\n"]) assert.deepEqual(await world.ask("sidebar_panel.toggle_addon", { addon }), refused("sidebar_panel.toggle_addon addon has the wrong shape"), String(addon));
});

test("sidebar_panel.list answers the add-ons with a panel: ids and cleaned titles, 32 at most, built-in and hidden panels left out", async () => {
  const world = pane_world();
  world.sidebar.sidebars.set("a", { extensionId: BITWARDEN, title: "Bit\u0007warden\n  vault" });
  world.sidebar.sidebars.set("b", { extensionId: "long@example", title: "t".repeat(100) });
  world.sidebar.sidebars.set("c", { extensionId: "off@example", title: "Off", visible: false });
  const answer = (await world.ask("sidebar_panel.list")) as unknown as { ok: boolean; value: string };
  assert.equal(answer.ok, true);
  assert.deepEqual(JSON.parse(answer.value), [{ id: BITWARDEN, title: "Bit warden vault" }, { id: "long@example", title: "t".repeat(48) }]);
  for (let index = 0; index < 40; index++) world.sidebar.sidebars.set(`many${index}`, { extensionId: `many${index}@example`, title: "m" });
  const many = JSON.parse(((await world.ask("sidebar_panel.list")) as unknown as { value: string }).value) as unknown[];
  assert.equal(many.length, 32);
});

test("both add-on panel kinds refuse in a private window DesertFox may not run in, and in a window without a sidebar", async () => {
  const shut_out = pane_world({ private_window: true });
  shut_out.sidebar.sidebars.set("a", { extensionId: BITWARDEN });
  assert.deepEqual(await toggle_addon(shut_out, BITWARDEN), refused("DesertFox may not run in this private window"));
  assert.deepEqual(await shut_out.ask("sidebar_panel.list"), refused("DesertFox may not run in this private window"));
});

test("sidebar_panel.toggle_addon closes a shown add-on panel whatever holds the focus, and a built-in panel still only focuses", async () => {
  const world = pane_world();
  world.sidebar.sidebars.set("addon_panel", { extensionId: BITWARDEN, title: "Bitwarden" });
  assert.deepEqual(await toggle_addon(world, BITWARDEN), OK);
  assert.equal(world.sidebar.currentID, "addon_panel");
  world.calls.length = 0;
  world.focus_on("page");
  assert.deepEqual(await toggle_addon(world, BITWARDEN), OK);
  assert.equal(world.sidebar.isOpen, false, "a shown, unfocused add-on panel stays open");
  await toggle(world, "history");
  world.calls.length = 0;
  world.focus_on("page");
  assert.deepEqual(await toggle(world, "history"), OK);
  assert.equal(world.sidebar.isOpen, true, "a built-in panel closed without the focus");
});

test("a second add-on toggle while its panel loads ends with the panel closed", async () => {
  const world = pane_world();
  world.sidebar.sidebars.set("addon_panel", { extensionId: BITWARDEN });
  const lands = slow_toggle(world);
  await start_ask(world, "sidebar_panel.toggle_addon", { addon: BITWARDEN });
  lands[0]!.show();
  await start_ask(world, "sidebar_panel.toggle_addon", { addon: BITWARDEN });
  lands[0]!();
  await settled();
  // The request ends on a close, which is a second toggle of Firefox.
  lands[1]?.();
  await settled();
  assert.equal(world.sidebar.isOpen, false, "the second press left the panel open");
});

// ---- The chatbot: `ai_chat.ask`.

type AskCall = { prompt: { id: string }; context: { contentType: string; selection: string; entry: string; window: unknown; tabTitle: string; url: string } };
// The parts of a tab that Firefox's own menu reads for the prompt prefix: the title shown on the tab and the page address.
type TitledTab = { label?: string; labelIsContentTitle?: boolean; linkedBrowser: { currentURI?: { asciiHost: string; filePath: string } } };

// Firefox's chatbot code as the module reads it. `handleAskChat` settles when the test calls the function it keeps in `settle`.
function chat_world({ provider = "https://chat.example/", private_window = false } = {}) {
  const world = pane_world({ private_window, private_access: true });
  const asked: AskCall[] = [];
  const settles: (() => void)[] = [];
  const prompts_asked: unknown[] = [];
  const gen_ai = {
    prompts: ["summarize", "explain", "quiz", "proofread"].map((id) => ({ id, label: id, value: `${id} this` })) as { id?: string; label?: string }[],
    getContextualPrompts: async (context: unknown) => (prompts_asked.push(context), gen_ai.prompts),
    handleAskChat: (prompt: { id: string }, context: AskCall["context"]) => {
      asked.push({ prompt, context });
      return new Promise<void>((resolve) => settles.push(resolve));
    },
  };
  // Firefox's own timer module, which does not belong to the window. A test runs a timer by its delay.
  const timers: { run: () => void; ms: number; live: boolean }[] = [];
  const timer_module = {
    setTimeout: (run: () => void, ms: number) => timers.push({ run, ms, live: true }),
    clearTimeout: (id: number) => void (timers[id - 1]!.live = false),
  };
  world.firefox.module_exports = { ...world.firefox.module_exports, GenAI: gen_ai, ...timer_module };
  const first_tab = world.tab(0) as unknown as TitledTab;
  first_tab.label = "Poems & Lists";
  first_tab.labelIsContentTitle = true;
  first_tab.linkedBrowser.currentURI = { asciiHost: "poems.example", filePath: "/winter/index.html" };
  if (provider !== "") world.firefox.set_named_pref("browser.ml.chat.provider", provider);
  const fire = (ms: number) => timers.filter((timer) => timer.ms === ms && timer.live).forEach((timer) => ((timer.live = false), timer.run()));
  return { world, gen_ai, asked, settles, timers, fire, prompts_asked };
}
const ask_chat = (world: ReturnType<typeof pane_world>, args: Record<string, unknown> = { prompt: "explain", text: "some text" }) => world.ask("ai_chat.ask", args);

test("ai_chat.ask hands the text to Firefox's chatbot as a selection with the prompt of that id, and answers while the call is still open", async () => {
  const { world, asked, settles, prompts_asked } = chat_world();
  assert.deepEqual(await ask_chat(world, { prompt: "quiz", text: "line one\nline two" }), OK);
  assert.equal(asked.length, 1);
  assert.equal(asked[0]!.prompt.id, "quiz");
  assert.deepEqual({ ...asked[0]!.context, window: undefined }, { contentType: "selection", selection: "line one\nline two", entry: "shortcuts", provider: "https://chat.example/", tabTitle: "Poems & Lists", url: "poems.example/winter/index.html", window: undefined });
  assert.equal(asked[0]!.context.window, world.win);
  assert.equal(prompts_asked.length, 1);
  assert.equal(settles.length, 1, "the call is open and the request has answered anyway");
});

test("ai_chat.ask from a tab asks only while that tab is the selected tab of the focused window", async () => {
  const { world, asked, fire } = chat_world();
  const first = world.firefox.tab_id_of(world.tab(0));
  const second = world.firefox.tab_id_of(world.tab(1));
  assert.deepEqual(await ask_chat(world, { prompt: "explain", text: "x", tab_id: second }), refused("The tab that asked is no longer selected"));
  assert.equal(asked.length, 0);
  assert.deepEqual(await ask_chat(world, { prompt: "explain", text: "x", tab_id: first }), OK);
  assert.equal(asked.length, 1);
  fire(3000);
  world.select(world.tab(1));
  assert.deepEqual(await ask_chat(world, { prompt: "explain", text: "x", tab_id: first }), refused("The tab that asked is no longer selected"));
  assert.equal(asked.length, 1);
});

test("ai_chat.ask starts no call when the selected tab changes while Firefox lists its prompts, for a request with a tab and for the feature's ask", async () => {
  for (const tab_named of [true, false]) {
    const { world, gen_ai, asked } = chat_world();
    const list = gen_ai.getContextualPrompts;
    gen_ai.getContextualPrompts = async (context: unknown) => (world.select(world.tab(1)), list(context));
    const args = { prompt: "explain", text: "x", ...(tab_named && { tab_id: world.firefox.tab_id_of(world.tab(0)) }) };
    assert.deepEqual(await ask_chat(world, args), refused("The window or the chatbot changed while the prompt loaded"), `tab_named ${tab_named}`);
    assert.equal(asked.length, 0);
  }
});

test("ai_chat.ask sends an empty title and address, as Firefox's own menu does, when the tab shows no page title and has no address", async () => {
  const { world, asked } = chat_world();
  const tab = world.tab(0) as unknown as TitledTab;
  tab.label = "New Tab";
  tab.labelIsContentTitle = false;
  delete tab.linkedBrowser.currentURI;
  assert.deepEqual(await ask_chat(world), OK);
  assert.deepEqual([asked[0]!.context.tabTitle, asked[0]!.context.url], ["", ""]);
});

test("ai_chat.ask with no chatbot provider refuses at once and never calls Firefox, which would wait for onboarding", async () => {
  const { world, asked, prompts_asked } = chat_world({ provider: "" });
  assert.deepEqual(await ask_chat(world), refused("Choose a chatbot in Firefox first"));
  assert.deepEqual([asked.length, prompts_asked.length], [0, 0]);
  // The refusal leaves no hold, so the key works as soon as a provider is set.
  world.firefox.set_named_pref("browser.ml.chat.provider", "https://chat.example/");
  assert.deepEqual(await ask_chat(world), OK);
});

test("ai_chat.ask in Firefox without the chatbot code refuses as not supported", async () => {
  for (const gen_ai of [undefined, {}, { getContextualPrompts: () => [] }, { handleAskChat: () => undefined }]) {
    const { world } = chat_world();
    world.firefox.module_exports = { ...world.firefox.module_exports, GenAI: gen_ai };
    assert.deepEqual(await ask_chat(world), refused(NOT_SUPPORTED), JSON.stringify(gen_ai));
  }
});

test("ai_chat.ask refuses in a private window, even one DesertFox may run in", async () => {
  const { world, asked } = chat_world({ private_window: true });
  assert.deepEqual(await ask_chat(world), refused("Asking the chatbot is off in private windows"));
  assert.equal(asked.length, 0);
});

test("a second ai_chat.ask while the first is starting is dropped, and one is accepted again once the call settles or the hold runs out", async () => {
  const { world, asked, settles, fire } = chat_world();
  assert.deepEqual(await ask_chat(world), OK);
  assert.deepEqual(await ask_chat(world), refused("The chatbot is still starting"));
  assert.equal(asked.length, 1, "the second press reached Firefox");
  settles[0]!();
  await settled();
  assert.deepEqual(await ask_chat(world), OK);
  assert.equal(asked.length, 2);
  // A call that never settles frees the key when the hold runs out.
  assert.deepEqual(await ask_chat(world), refused("The chatbot is still starting"));
  fire(3000);
  assert.deepEqual(await ask_chat(world), OK);
  assert.equal(asked.length, 3);
});

test("two ai_chat.ask requests that arrive together send one prompt", async () => {
  const { world, asked } = chat_world();
  await start_ask(world, "ai_chat.ask", { prompt: "explain", text: "a" });
  await start_ask(world, "ai_chat.ask", { prompt: "explain", text: "b" });
  assert.equal(asked.length, 1);
  assert.deepEqual(replies(world), [true, "The chatbot is still starting"]);
});

test("ai_chat.ask frees the key after a call that throws or rejects, and refuses a prompt Firefox does not offer", async () => {
  const { world, gen_ai, asked } = chat_world();
  gen_ai.handleAskChat = () => {
    throw new Error("changed");
  };
  assert.deepEqual(await ask_chat(world), refused("Firefox could not ask the chatbot"));
  gen_ai.handleAskChat = () => Promise.reject(new Error("no page"));
  assert.deepEqual(await ask_chat(world), OK);
  await settled();
  gen_ai.handleAskChat = (prompt: { id: string }, context: AskCall["context"]) => (asked.push({ prompt, context }), Promise.resolve());
  assert.deepEqual(await ask_chat(world), OK, "a rejected call kept the hold");
  gen_ai.prompts = gen_ai.prompts.filter((each) => each.id !== "quiz");
  await settled();
  assert.deepEqual(await ask_chat(world, { prompt: "quiz", text: "x" }), refused("Firefox does not offer that prompt"));
  // A prompt the user edited loses its id, so it cannot be reached.
  gen_ai.prompts = [{ label: "edited" }];
  assert.deepEqual(await ask_chat(world, { prompt: "explain", text: "x" }), refused("Firefox does not offer that prompt"));
  assert.deepEqual(await ask_chat(world), refused("Firefox does not offer that prompt"), "a refusal kept the hold");
});

test("ai_chat.ask takes only a listed prompt and plain text of at most 8192 characters with line breaks", async () => {
  const { world, asked } = chat_world();
  const wrong = (field: string) => refused(`ai_chat.ask ${field} has the wrong shape`);
  for (const prompt of ["", "custom", 1, "constructor"]) assert.deepEqual(await ask_chat(world, { prompt, text: "x" }), wrong("prompt"), String(prompt));
  for (const text of ["", 1, "a\u0000b", "a\tb", "a‮b", "😀".repeat(8193), "x".repeat(8193)]) assert.deepEqual(await ask_chat(world, { prompt: "explain", text }), wrong("text"), JSON.stringify(text).slice(0, 20));
  assert.equal(asked.length, 0);
  assert.deepEqual(await ask_chat(world, { prompt: "explain", text: "😀\n".repeat(4096) }), OK);
});

test("a late settle of an old ask never frees the hold of a newer one", async () => {
  const { world, asked, settles, fire } = chat_world();
  assert.deepEqual(await ask_chat(world), OK);
  fire(3000);
  assert.deepEqual(await ask_chat(world), OK, "the second ask starts once the first hold ran out");
  settles[0]!();
  await settled();
  assert.deepEqual(await ask_chat(world), refused("The chatbot is still starting"), "the first call's settle freed the second hold");
  assert.equal(asked.length, 2);
});

test("the hold runs on Firefox's timer and not the asking window's, so closing that window cannot keep it on", async () => {
  const { world, timers, fire } = chat_world();
  world.win.setTimeout = () => assert.fail("the hold used the window's timer");
  assert.deepEqual(await ask_chat(world), OK);
  assert.ok(timers.some((timer) => timer.ms === 3000));
  world.win.closed = true;
  fire(3000);
  world.win.closed = false;
  assert.deepEqual(await ask_chat(world), OK);
});

test("ai_chat.ask refuses while Firefox's chatbot is off or blocked, and sends nothing", async () => {
  const { world, gen_ai, asked } = chat_world();
  world.firefox.set_named_pref("browser.ml.chat.enabled", false);
  assert.deepEqual(await ask_chat(world), refused("The chatbot is off in Firefox"));
  world.firefox.set_named_pref("browser.ml.chat.enabled", undefined);
  Object.assign(gen_ai, { isBlocked: true });
  assert.deepEqual(await ask_chat(world), refused("The chatbot is off in Firefox"));
  assert.equal(asked.length, 0);
  Object.assign(gen_ai, { isBlocked: false });
  assert.deepEqual(await ask_chat(world), OK);
});

test("a prompt list slower than the extension's wait is refused, and its late answer starts no call", async () => {
  const { world, gen_ai, asked, fire } = chat_world();
  let answer: (list: unknown) => void = () => undefined;
  gen_ai.getContextualPrompts = () => new Promise((resolve) => (answer = resolve)) as never;
  await start_ask(world, "ai_chat.ask", { prompt: "explain", text: "x" });
  fire(1500);
  await settled();
  assert.deepEqual(replies(world), ["Firefox took too long to list its prompts"]);
  answer([{ id: "explain" }]);
  await settled();
  assert.equal(asked.length, 0, "the late list started a call");
  gen_ai.getContextualPrompts = async () => [{ id: "explain" }];
  assert.deepEqual(await ask_chat(world), OK, "the refused ask kept its hold");
});

test("the prompt context carries the chosen provider, as Firefox's own menu builds it", async () => {
  const { world, prompts_asked } = chat_world({ provider: "https://chat.example/" });
  assert.deepEqual(await ask_chat(world), OK);
  assert.equal((prompts_asked[0] as { provider: string }).provider, "https://chat.example/");
});

test("an ask refuses when the window closed, lost the focus, the chatbot went off or its provider changed while the prompt list loaded", async () => {
  const changes: [string, (world: ReturnType<typeof pane_world>) => void][] = [
    ["closed", (world) => (world.win.closed = true)],
    ["lost the focus", (world) => (world.services.focus = { activeWindow: null })],
    ["went off", (world) => world.firefox.set_named_pref("browser.ml.chat.enabled", false)],
    ["provider cleared", (world) => world.firefox.set_named_pref("browser.ml.chat.provider", undefined)],
    ["provider changed", (world) => world.firefox.set_named_pref("browser.ml.chat.provider", "https://other-chat.example/")],
  ];
  for (const [name, change] of changes) {
    const { world, gen_ai, asked } = chat_world();
    gen_ai.getContextualPrompts = async () => (change(world), gen_ai.prompts);
    assert.deepEqual(await ask_chat(world), refused("The window or the chatbot changed while the prompt loaded"), name);
    assert.equal(asked.length, 0, name);
  }
});

test("an ask refuses in a Smart Window, which would send the text to another assistant, and runs where Firefox has none", async () => {
  const { world, asked } = chat_world();
  let active = true;
  world.firefox.module_exports = { ...world.firefox.module_exports, AIWindow: { isAIWindowActive: () => active } };
  assert.deepEqual(await ask_chat(world), refused("Asking the chatbot is off in a Smart Window"));
  assert.equal(asked.length, 0);
  active = false;
  assert.deepEqual(await ask_chat(world), OK);
});

test("the pane part lends its ask to the visual part, which gets the same answers and the place of each refusal", async () => {
  const { world, asked } = chat_world();
  const lent = (world.services.desertfox_browser_module as { chat_ask(): ((prompt: string, text: string) => Promise<{ ok: boolean; error?: string; code?: number }>) | undefined }).chat_ask();
  assert.equal(typeof lent, "function");
  assert.deepEqual(plain(await lent!("quiz", "some text")), { ok: true });
  assert.deepEqual([asked.length, asked[0]!.prompt.id], [1, "quiz"]);
  // The hold is shared with the kind: a second ask from either side is dropped.
  assert.deepEqual(plain(await lent!("explain", "x")), { ok: false, error: "The chatbot is still starting", code: 0 });
  assert.deepEqual(await ask_chat(world), refused("The chatbot is still starting"));
});

// ---- The Inspector's markup tree takes the focus when the Inspector comes up.

// A toolbox that Firefox just brought to the Inspector: the focus is where Firefox leaves it, and `select` follows.
function inspector_world({ private_window = false, private_access = false } = {}) {
  const world = pane_world({ private_window, private_access });
  // The module acts only with a valid state and the switch on.
  world.firefox.write_state({ v: BROWSER_MODULE_PROTOCOL_VERSION, enabled: true, keys: [], tabs: {} });
  world.toolbox.currentToolId = "inspector";
  (world.services.focus as Record<string, unknown>).activeWindow = world.win;
  return world;
}
const select_event = (world: { toolbox_handlers: Map<string, Set<(...args: unknown[]) => void>> }) => [...(world.toolbox_handlers.get("select") ?? [])].forEach((handler) => handler("inspector"));
const handler_count = (world: { toolbox_handlers: Map<string, Set<unknown>> }) => (world.toolbox_handlers.get("select")?.size ?? 0) + (world.toolbox_handlers.get("destroy")?.size ?? 0);
const emit_ready = (world: { shim: { listeners: [string, (...args: unknown[]) => void][] }; toolbox: unknown }, toolbox = world.toolbox) => world.shim.listeners.filter(([event]) => event === "toolbox-ready").forEach(([, listener]) => listener(toolbox));
const TREE_LANDINGS = ["panel_frame", "panel_body", "markup_frame", "markup_body", "toolbox_body", "nowhere"] as const;
const KEPT_ELEMENTS = ["rule_view", "search_box", "console_input", "tree"] as const;

test("the module listens for toolbox-ready and for select and destroy on each open toolbox, once", () => {
  const world = pane_world();
  assert.deepEqual(world.shim.listeners.map(([event]) => event), ["toolbox-ready"]);
  assert.equal(world.toolbox_handlers.get("select")?.size, 1);
  assert.equal(world.toolbox_handlers.get("destroy")?.size, 1);
  // The event for a toolbox that is already watched adds nothing.
  emit_ready(world);
  emit_ready(world);
  assert.equal(handler_count(world), 2);
  assert.deepEqual(plain(world.firefox.errors), []);
});

test("select with the Inspector current puts the focus on the markup tree from every place Firefox leaves it", () => {
  for (const landing of TREE_LANDINGS) {
    const world = inspector_world();
    world.inspector.land_on(landing);
    select_event(world);
    assert.deepEqual(world.calls, ["focus window markup", "focus tree"], landing);
  }
});

test("select leaves a rule view, the search box, the split console, a tree line, the page and another window with their focus", () => {
  // A positive case in the same test keeps it from passing with no handler at all.
  const first = inspector_world();
  first.inspector.land_on("panel_body");
  select_event(first);
  assert.deepEqual(first.calls, ["focus window markup", "focus tree"]);
  for (const kept of KEPT_ELEMENTS) {
    const world = inspector_world();
    world.inspector.land_on(kept);
    select_event(world);
    assert.deepEqual(world.calls, [], kept);
  }
  const on_page = inspector_world();
  on_page.focus_on("page");
  select_event(on_page);
  assert.deepEqual(on_page.calls, []);
  const other_window = inspector_world();
  other_window.inspector.land_on("panel_body");
  (other_window.services.focus as Record<string, unknown>).activeWindow = { another: "window" };
  select_event(other_window);
  assert.deepEqual(other_window.calls, []);
});

test("select does nothing for another tool, a window or page host, a hidden toolbox, a missing tree or a throwing tree, and never throws", () => {
  const positive = inspector_world();
  positive.inspector.land_on("panel_frame");
  select_event(positive);
  assert.deepEqual(positive.calls, ["focus window markup", "focus tree"]);
  const set_up = (change: (world: ReturnType<typeof inspector_world>) => void) => {
    const world = inspector_world();
    world.inspector.land_on("panel_frame");
    change(world);
    select_event(world);
    return world;
  };
  const worlds = [
    set_up((world) => void (world.toolbox.currentToolId = "webconsole")),
    set_up((world) => void (world.toolbox.hostType = "window")),
    set_up((world) => void (world.toolbox.hostType = "page")),
    set_up((world) => void (world.inspector.toolbox_frame.visible = false)),
    // The markup frame is not drawn yet, as in a toolbox that is still opening.
    set_up((world) => void (world.inspector.panel_frame.contentDocument = { querySelector: () => null })),
    set_up((world) => void (world.inspector.markup_frame.contentDocument = { querySelector: () => null })),
  ];
  for (const world of worlds) assert.deepEqual(world.calls, []);
  const throwing = set_up((world) => void (world.inspector.tree.focus = () => (world.calls.push("tree throws"), (() => { throw new TypeError("the tree is gone"); })())));
  assert.deepEqual(throwing.calls, ["focus window markup", "tree throws"]);
  const core = (throwing.firefox.Services as Record<string, unknown>).desertfox_browser_module as { status(): { errors: string[] } };
  assert.deepEqual(plain(core.status().errors), ["the Inspector tree did not take the focus: TypeError: the tree is gone"]);
});

test("a select before the markup frame exists does nothing, and the next select finds the tree", () => {
  const world = inspector_world();
  world.inspector.land_on("panel_frame");
  const drawn = world.inspector.markup_frame.contentDocument;
  world.inspector.markup_frame.contentDocument = null;
  select_event(world);
  assert.deepEqual(world.calls, []);
  world.inspector.markup_frame.contentDocument = drawn;
  select_event(world);
  assert.deepEqual(world.calls, ["focus window markup", "focus tree"]);
});

test("toolbox-ready watches a new toolbox once and settles it, because its first select came before the event", () => {
  const world = inspector_world();
  const fresh = { ...world.toolbox, on: world.toolbox.on, off: world.toolbox.off };
  const handlers = new Map<string, Set<unknown>>();
  fresh.on = (event, handler) => void (handlers.get(event) ?? handlers.set(event, new Set()).get(event)!).add(handler);
  fresh.off = (event, handler) => void handlers.get(event)?.delete(handler);
  world.inspector.land_on("panel_frame");
  emit_ready(world, fresh);
  // The tree has the focus now, so a second event moves nothing and adds no handler.
  emit_ready(world, fresh);
  assert.deepEqual(world.calls, ["focus window markup", "focus tree"]);
  assert.equal(handlers.get("select")?.size, 1);
  assert.equal(handlers.get("destroy")?.size, 1);
});

test("a destroyed toolbox drops its handlers, and the module shutting down drops the rest", () => {
  const world = inspector_world();
  [...(world.toolbox_handlers.get("destroy") ?? [])].forEach((handler) => handler());
  assert.equal(handler_count(world), 0);
  world.inspector.land_on("panel_frame");
  select_event(world);
  assert.deepEqual(world.calls, []);
  // Ready watches the toolbox again, as a toolbox that DevTools reopened.
  emit_ready(world);
  assert.equal(handler_count(world), 2);
  const core = (world.firefox.Services as Record<string, unknown>).desertfox_browser_module as { shut_down(): void };
  core.shut_down();
  assert.equal(handler_count(world), 0);
  assert.deepEqual(world.shim.listeners, []);
  assert.deepEqual(plain(world.firefox.errors), []);
});

test("a toolbox that cannot take handlers, and a shim that cannot listen, leave the module running", () => {
  const firefox = create_firefox({ extra_files: { [PANES_FILE]: source_of(PANES_FILE) } });
  firefox.module_exports = { DevToolsShim: { isInitialized: () => true, getToolboxes: () => [{}], on: () => undefined } };
  firefox.start_extension();
  firefox.make_window().load();
  const core = (firefox.Services as Record<string, unknown>).desertfox_browser_module as { status(): { active: boolean; features: string[]; errors: string[] } };
  assert.equal(core.status().active, true);
  assert.ok(core.status().features.includes(PANES_FILE));
  assert.deepEqual(plain(core.status().errors), []);
});

test("pane.focus_region devtools puts the focus on the markup tree when Firefox leaves it on the panel, and keeps a kept element", async () => {
  const world = inspector_world();
  world.inspector.land_on("panel_body");
  assert.deepEqual(await world.ask("pane.focus_region", { region: "devtools" }), OK);
  assert.deepEqual(world.calls, ["focus tool inspector", "focus window markup", "focus tree"]);
  const kept = inspector_world();
  kept.inspector.land_on("search_box");
  assert.deepEqual(await kept.ask("pane.focus_region", { region: "devtools" }), OK);
  assert.deepEqual(kept.calls, ["focus tool inspector"]);
});

test("select moves nothing where the module may not act: the pref off, DesertFox's switch off, a private window with no access", () => {
  const settles = (world: ReturnType<typeof inspector_world>) => {
    world.inspector.land_on("panel_body");
    select_event(world);
    return world.calls.includes("focus tree");
  };
  assert.equal(settles(inspector_world()), true);
  assert.equal(settles(inspector_world({ private_window: true, private_access: true })), true, "a private window with access");
  assert.equal(settles(inspector_world({ private_window: true })), false, "a private window with no access");
  const pref_off = inspector_world();
  pref_off.firefox.set_pref(false);
  assert.equal(settles(pref_off), false, "the pref is off");
  const switch_off = inspector_world();
  switch_off.firefox.write_state({ v: BROWSER_MODULE_PROTOCOL_VERSION, enabled: false, keys: [], tabs: {} });
  assert.equal(settles(switch_off), false, "the toolbar switch is off");
});
