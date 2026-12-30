import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { BROWSER_MODULE_PROTOCOL_VERSION } from "../../src/shared/browser_module_protocol.ts";
import { BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY, BROWSER_MODULE_FROM_MODULE_STORAGE_KEY, BROWSER_MODULE_STATE_STORAGE_KEY, BROWSER_MODULE_STATUS_STORAGE_KEY } from "../../src/shared/config/storage_keys.ts";
import { COMMANDS_FILE, create_firefox, key_event, source_of } from "./fake_firefox.ts";
import type { FakeEvent } from "./fake_firefox.ts";

const PANEL_FILE = "desertfox-cmdline-panel.js";
const BASE_URI = "moz-extension://uuid/";
const KEY = "0f8fad5b-d9cb-469f-a165-70867728950e";
const OPENED = { ok: true, value: JSON.stringify({ key: KEY }) };
type Reply = { reply_to: string; ok: boolean; error?: string; value?: string };
type Listener = (event: { preventDefault(): void; data?: unknown }) => void;

// Just enough of a XUL element: attributes, style, listeners and children.
function fake_element(local_name: string, log: string[]) {
  const listeners = new Map<string, Listener[]>();
  const element = {
    localName: local_name,
    id: "",
    attributes: new Map<string, string>(),
    style: { setProperty(name: string, value: string) { this[name] = value; } } as Record<string, unknown> & { setProperty(name: string, value: string): void },
    children: [] as unknown[],
    state: "closed",
    setAttribute: (name: string, value: string) => void element.attributes.set(name, value),
    removeAttribute: (name: string) => void element.attributes.delete(name),
    addEventListener: (type: string, listener: Listener) => void listeners.set(type, [...(listeners.get(type) ?? []), listener]),
    removeEventListener: (type: string, listener: Listener) => void listeners.set(type, (listeners.get(type) ?? []).filter((each) => each !== listener)),
    fire: (type: string, data?: unknown) => {
      const event = { prevented: false, data, preventDefault: () => void (event.prevented = true) };
      for (const listener of listeners.get(type) ?? []) listener(event);
      return event;
    },
    appendChild: (child: unknown) => void element.children.push(child),
    // A removed element no longer answers `getElementById`.
    remove: () => {
      element.id = "";
      log.push(`remove ${local_name}`);
    },
  };
  return element;
}

function panel_world({ private_window = false, private_access = false, enabled = true, popup_set = true, content_part = true, hold_ms = 1500 } = {}) {
  const firefox = create_firefox({ extra_files: { [COMMANDS_FILE]: source_of(COMMANDS_FILE).replace("LINE_HOLD_MS = 1500", `LINE_HOLD_MS = ${hold_ms}`), [PANEL_FILE]: source_of(PANEL_FILE) } });
  const extension = Object.assign(firefox.start_extension({ private_access }), {
    remote: true,
    remoteType: "extension",
    policy: { browsingContextGroupId: 42 },
    principal: { name: "the extension principal" },
    baseURI: { resolve: (path: string) => BASE_URI + path },
  });
  firefox.write_state({ v: BROWSER_MODULE_PROTOCOL_VERSION, enabled, keys: [], tabs: {}, tree: { children: { ":": "forward" }, line_keys: [":"] } });
  const log: string[] = [];
  const opener = { localName: "browser", innerWindowID: 10, focus: () => log.push("focus opener"), getBoundingClientRect: () => ({ width: 800, height: 600 }) };
  const tab_a = { linkedBrowser: opener, closing: false };
  const tab_b = { linkedBrowser: { localName: "browser" }, closing: false };
  const emitted: unknown[] = [];
  const content_styles = new Map<string, { value: string; priority: string }>();
  const content = { style: { setProperty: (name: string, value: string, priority: string) => void content_styles.set(name, { value, priority }) } };
  // The element each panel was opened or moved against.
  const anchors: unknown[] = [];
  // The offsets the panel opened at and each move, as [x, y].
  const offsets: number[][] = [];
  firefox.module_exports = {
    ExtensionParent: {
      GlobalManager: { getExtension: (id: string) => (id === extension.id ? extension : undefined) },
      apiManager: { global: { tabTracker: { getId: (tab: unknown) => (tab === tab_a ? 7 : tab === tab_b ? 8 : -1) } }, emit: (name: string, browser: unknown) => emitted.push([name, browser]) },
    },
  };
  const window = firefox.make_window({ private_window });
  window.load();
  let selected: typeof tab_a | typeof tab_b = tab_a;
  const created: ReturnType<typeof fake_element>[] = [];
  const tab_container = fake_element("tabs", log);
  const popups = fake_element("popupset", log);
  const gBrowser = window.win.gBrowser as Record<string, unknown>;
  Object.defineProperty(gBrowser, "selectedTab", { get: () => selected });
  Object.defineProperty(gBrowser, "selectedBrowser", { get: () => selected.linkedBrowser });
  gBrowser.getTabForBrowser = (browser: unknown) => [tab_a, tab_b].find((tab) => tab.linkedBrowser === browser) ?? null;
  gBrowser.tabContainer = tab_container;
  const progress_listeners = new Set<{ onLocationChange(browser: unknown, progress: { isTopLevel: boolean }, request: unknown, location: unknown, flags: number): void }>();
  gBrowser.addTabsProgressListener = (listener: never) => void progress_listeners.add(listener);
  gBrowser.removeTabsProgressListener = (listener: never) => void progress_listeners.delete(listener);
  const location_change = (browser: unknown, flags = 0) => progress_listeners.forEach((listener) => listener.onLocationChange(browser, { isTopLevel: true }, null, null, flags));
  const loaded: { url: string; principal: unknown }[] = [];
  const messages: unknown[] = [];
  Object.assign(window.win.document, {
    getElementById: (id: string) => (id === "mainPopupSet" && popup_set ? popups : created.find((element) => element.id === id && element.localName === "panel") ?? null),
    createXULElement: (name: string) => {
      const element = fake_element(name, log);
      if (name === "panel") {
        Object.assign(element, {
          // Firefox's panel draws its frame on this part of its shadow tree.
          shadowRoot: { querySelector: (selector: string) => (content_part && selector === '[part="content"]' ? content : null) },
          openPopup: (anchor: unknown, options: { x: number; y: number }) => {
            anchors.push(anchor);
            offsets.push([options.x, options.y]);
            element.state = "open";
            element.fire("popupshown");
          },
          hidePopup: () => {
            element.state = "closed";
            element.fire("popuphidden");
          },
          moveToAnchor: (anchor: unknown, _position: string, x: number, y: number) => (anchors.push(anchor), offsets.push([x, y]), log.push(`move to ${y}`)),
        });
      } else {
        const resize_listeners: ((message: { data: unknown }) => void)[] = [];
        Object.assign(element, {
          focus: () => log.push("focus panel browser"),
          fixupAndLoadURIString: (url: string, options: { triggeringPrincipal: unknown }) => loaded.push({ url, principal: options.triggeringPrincipal }),
          messageManager: {
            addMessageListener: (name: string, listener: (message: { data: unknown }) => void) => name === "Extension:BrowserResized" && resize_listeners.push(listener),
            removeMessageListener: () => undefined,
            loadFrameScript: (url: string) => messages.push(url),
            sendAsyncMessage: (name: string, data: unknown) => messages.push([name, data]),
          },
          resized: (height: unknown) => resize_listeners.forEach((listener) => listener({ data: { height } })),
        });
      }
      created.push(element);
      return element;
    },
  });
  const services = firefox.Services as Record<string, unknown>;
  // The window as the module's files see it, which the holds are kept by.
  const global: typeof window.win = vm.runInContext("globalThis", window.win.context!);
  services.focus = { activeWindow: global };
  services.uuid = { generateUUID: () => ({ toString: () => `{${KEY}}` }) };
  let next_id = 0;
  async function ask(args: Record<string, unknown>, kind = "cmdline_panel.open"): Promise<Omit<Reply, "reply_to">> {
    const id = `r${next_id++}`;
    firefox.extension_writes(BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY, [{ v: 1, id, kind, args, sent_at: Date.now() }]);
    for (let turn = 0; turn < 5; turn++) await new Promise((resolve) => setImmediate(resolve));
    const reply = ((firefox.read_holder(BROWSER_MODULE_FROM_MODULE_STORAGE_KEY) ?? []) as Reply[]).find((each) => each.reply_to === id);
    assert.ok(reply, "no reply");
    const { reply_to: _id, v: _v, ...rest } = JSON.parse(JSON.stringify(reply)) as Reply & { v: number };
    return rest;
  }
  const panel = () => created.find((element) => element.localName === "panel");
  const browser = () => created.find((element) => element.localName === "browser") as (ReturnType<typeof fake_element> & { resized(height: unknown): void }) | undefined;
  return { global, content_styles, firefox, extension, window, tab_a, tab_b, anchors, offsets, popups, ask, log, loaded, messages, emitted, panel, browser, tab_container, select_b: () => void (selected = tab_b), created, opener, other_browser: tab_b.linkedBrowser, location_change, progress_listeners };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

test("the panel opens over the selected tab with DesertFox's own page, its principal and its process, and only after it is shown", async () => {
  const world = panel_world();
  const reply = await world.ask({ tab_id: 7 });
  assert.deepEqual(reply, OPENED);
  const browser = world.browser()!;
  assert.equal(browser.attributes.get("remoteType"), "extension");
  assert.equal(browser.attributes.get("initialBrowsingContextGroupId"), 42);
  assert.equal(browser.attributes.get("webextension-view-type"), "popup");
  // Remote: the page loads one microtask after the frame loader exists.
  assert.deepEqual(world.loaded, []);
  browser.fire("XULFrameLoaderCreated");
  await settle();
  // The key in the address is the one the reply carries, so the background admits this page alone.
  assert.deepEqual(world.loaded, [{ url: `${BASE_URI}cmdline.html?panel=${KEY}`, principal: world.extension.principal }]);
  assert.deepEqual(world.emitted, [["extension-browser-inserted", browser]]);
  assert.ok(world.panel()!.children.includes(browser), "the browser joined the panel when it was shown");
  assert.ok(world.log.includes("focus panel browser"));
  // The page grows the panel upward, within the page's height.
  browser.resized(200);
  assert.equal(browser.style.height, "200px");
  assert.ok(world.log.includes("move to 400"));
  browser.resized(5000);
  assert.equal(browser.style.height, "600px");
  browser.resized("tall");
  assert.equal(browser.style.height, "600px");
});

// What the page does when its line started: it titles its document, and the module reads the browser's title.
const line_started = (browser: ReturnType<typeof fake_element>, title = "1") => {
  Object.assign(browser, { contentTitle: title });
  browser.fire("pagetitlechanged");
};

test("the panel keeps Escape from closing itself only once the page says its line started, and takes the attribute back when it hides", async () => {
  const world = panel_world();
  await world.ask({ tab_id: 7 });
  const panel = world.panel()!;
  const browser = world.browser()!;
  browser.fire("XULFrameLoaderCreated");
  await settle();
  browser.resized(120);
  assert.equal(panel.attributes.has("ignorekeys"), false, "a size alone proves only that the page drew");
  for (const title of ["", "DesertFox command line", "11", "ready"]) {
    line_started(browser, title);
    assert.equal(panel.attributes.has("ignorekeys"), false, `a title of ${JSON.stringify(title)} is no signal`);
  }
  line_started(browser);
  assert.equal(panel.attributes.get("ignorekeys"), "true");
  panel.fire("popuphidden");
  assert.equal(panel.attributes.has("ignorekeys"), false);
  line_started(browser);
  assert.equal(panel.attributes.has("ignorekeys"), false, "a title after the panel hid does nothing");
});

test("a panel opened again after the first one hid starts without the attribute, until its own page says its line started", async () => {
  const world = panel_world();
  await world.ask({ tab_id: 7 });
  world.browser()!.fire("XULFrameLoaderCreated");
  await settle();
  line_started(world.browser()!);
  world.browser()!.fire("DOMWindowClose");
  assert.equal(world.panel()!.state, "closed");
  assert.deepEqual(await world.ask({ tab_id: 7 }), OPENED);
  const again = world.created.filter((element) => element.localName === "panel")[1]!;
  assert.ok(again, "a second panel");
  assert.equal(again.attributes.has("ignorekeys"), false);
  const second_browser = world.created.filter((element) => element.localName === "browser")[1]!;
  second_browser.fire("XULFrameLoaderCreated");
  await settle();
  line_started(second_browser);
  assert.equal(again.attributes.get("ignorekeys"), "true");
});

test("the title the module waits for is the one the command line page sets", async () => {
  const { readFileSync } = await import("node:fs");
  const module_title = /const READY_TITLE = "([^"]+)"/.exec(source_of(PANEL_FILE))?.[1];
  const page_title = /document\.title = "([^"]+)"/.exec(readFileSync(new URL("../../src/cmdline/page.ts", import.meta.url), "utf8"))?.[1];
  assert.ok(module_title);
  assert.equal(module_title, page_title);
});

test("the panel clears Firefox's own frame on its content part, so only the page's frame shows", async () => {
  const world = panel_world();
  await world.ask({ tab_id: 7 });
  const cleared = Object.fromEntries([...world.content_styles].map(([name, { value, priority }]) => [name, `${value} ${priority}`]));
  assert.deepEqual(cleared, { "border-style": "none important", padding: "0 important", "border-radius": "0 important", "box-shadow": "none important" });
  assert.equal(world.panel()!.style["--panel-box-shadow-margin"], "0px");
  // The class that did nothing on a panel of no type is gone.
  assert.equal(world.panel()!.attributes.has("class"), false);
});

test("a Firefox with no content part still opens the panel", async () => {
  const world = panel_world({ content_part: false });
  assert.deepEqual(await world.ask({ tab_id: 7 }), OPENED);
  assert.equal(world.content_styles.size, 0);
  assert.ok(world.firefox.errors.some((text) => text.includes("the command line panel has no content part")), "the missing part was not logged");
});

test("the page's window.close() closes the panel and the focus goes back to the page", async () => {
  const world = panel_world();
  await world.ask({ tab_id: 7 });
  const closed = world.browser()!.fire("DOMWindowClose");
  assert.equal(closed.prevented, true);
  assert.equal(world.panel()!.state, "closed");
  assert.ok(world.log.includes("remove panel"));
  assert.equal(world.log.at(-1), "focus opener");
});

test("a tab switch closes the panel and leaves the focus where the switch put it", async () => {
  const world = panel_world();
  await world.ask({ tab_id: 7 });
  world.select_b();
  world.tab_container.fire("TabSelect");
  assert.equal(world.panel()!.state, "closed");
  assert.equal(world.log.includes("focus opener"), false);
});

test("it refuses a tab that is not selected, a second panel, a window it may not act in and a Firefox with no popup set", async () => {
  {
    const world = panel_world();
    assert.deepEqual(await world.ask({ tab_id: 8 }), { ok: false, error: "The tab that asked is no longer selected" });
    assert.equal(world.created.length, 0);
    assert.deepEqual(await world.ask({ tab_id: 7 }), OPENED);
    assert.deepEqual(await world.ask({ tab_id: 7 }), { ok: false, error: "The command line is already open" });
  }
  assert.equal((await panel_world({ enabled: false }).ask({ tab_id: 7 })).ok, false);
  assert.equal((await panel_world({ private_window: true }).ask({ tab_id: 7 })).ok, false);
  assert.equal((await panel_world({ private_window: true, private_access: true }).ask({ tab_id: 7 })).ok, true);
  assert.deepEqual(await panel_world({ popup_set: false }).ask({ tab_id: 7 }), { ok: false, error: "This Firefox has no place for the panel" });
  assert.deepEqual(await panel_world().ask({ tab_id: "7" }), { ok: false, error: "cmdline_panel.open tab_id has the wrong shape" });
});

test("a load in the tab under the panel closes it, and a move within the page does not", async () => {
  const world = panel_world();
  await world.ask({ tab_id: 7 });
  world.location_change(world.other_browser);
  world.location_change(world.opener, 1);
  assert.equal(world.panel()!.state, "open");
  world.location_change(world.opener);
  assert.equal(world.panel()!.state, "closed");
  assert.equal(world.progress_listeners.size, 0, "the listener left with the panel");
});

test("a page that failed to load once refuses later panels, so the extension opens the address bar", async () => {
  const world = panel_world();
  await world.ask({ tab_id: 7 });
  const browser = world.browser()!;
  delete (browser as { messageManager?: unknown }).messageManager;
  browser.fire("XULFrameLoaderCreated");
  await settle();
  assert.equal(world.panel()!.state, "closed");
  assert.deepEqual(await world.ask({ tab_id: 7 }), { ok: false, error: "The command line page did not load in this session" });
});

// ---- Over DevTools: a docked toolbox, a toolbox in a tab and a DevTools window.
const INSPECTED_BROWSER_ID = 66;
const toolbox_address = (id = INSPECTED_BROWSER_ID) => `about:devtools-toolbox?type=tab&id=${id}`;

// The browser window lists both tabs and tab A is the one the toolbox inspects.
function devtools_world() {
  const world = panel_world();
  const win = world.global as unknown as Record<string, unknown> & { gBrowser: Record<string, unknown>; document: Record<string, unknown> };
  (world.tab_a.linkedBrowser as Record<string, unknown>).browsingContext = { browserId: INSPECTED_BROWSER_ID };
  win.gBrowser.tabs = [world.tab_a, world.tab_b];
  const container = { name: "browser container", querySelector: (selector: string) => (selector === ".devtools-toolbox-iframe" && container.docked ? {} : null), docked: false, getBoundingClientRect: () => ({ width: 800, height: 700 }) };
  win.gBrowser.getBrowserContainer = () => container;
  (world.firefox.Services.wm as { getEnumerator: (type: string | null) => unknown[] }).getEnumerator = (type) => (type === "navigator:browser" ? [win] : []);
  return { ...world, win, container };
}

test("a docked toolbox anchors the panel to the tab's whole browser container, and Escape gives the focus back to the element that had it", async () => {
  const world = devtools_world();
  world.container.docked = true;
  const focused = { isConnected: true, ownerDocument: { documentURI: "chrome://devtools/content/webconsole/index.html", defaultView: { focus: () => world.log.push("focus DevTools view") } }, focus: () => world.log.push("focus DevTools element") };
  world.win.document.commandDispatcher = { focusedElement: focused };
  assert.deepEqual(await world.ask({ tab_id: 7 }), OPENED);
  assert.equal(world.anchors[0], world.container, "anchored to the container, below the toolbox");
  world.browser()!.fire("DOMWindowClose");
  assert.deepEqual(world.log.slice(-2), ["focus DevTools view", "focus DevTools element"]);
  assert.equal(world.log.includes("focus opener"), false, "not the page");
});

test("a strip find line gives the focus back to the strip item that had it, and a plain line gives it to the page", async () => {
  const strip = devtools_world();
  const item = { isConnected: true, ownerDocument: { documentURI: "chrome://browser/content/browser.xhtml", defaultView: { focus: () => strip.log.push("focus window") } }, focus: () => strip.log.push("focus strip item") };
  strip.win.document.commandDispatcher = { focusedElement: item };
  assert.deepEqual(await strip.ask({ tab_id: 7, strip: 1 }), OPENED);
  strip.browser()!.fire("DOMWindowClose");
  assert.deepEqual(strip.log.slice(-2), ["focus window", "focus strip item"]);
  assert.equal(strip.log.includes("focus opener"), false);
  const plain_line = devtools_world();
  plain_line.win.document.commandDispatcher = { focusedElement: item };
  await plain_line.ask({ tab_id: 7 });
  plain_line.browser()!.fire("DOMWindowClose");
  assert.equal(plain_line.log.at(-1), "focus opener");
});

test("a tab switch while the panel shows closes it and leaves the focus alone, also from a docked toolbox", async () => {
  const world = devtools_world();
  world.container.docked = true;
  const focused = { isConnected: true, ownerDocument: { documentURI: "about:devtools-toolbox", defaultView: { focus: () => world.log.push("focus DevTools view") } }, focus: () => world.log.push("focus DevTools element") };
  world.win.document.commandDispatcher = { focusedElement: focused };
  await world.ask({ tab_id: 7 });
  world.select_b();
  world.tab_container.fire("TabSelect");
  assert.equal(world.panel()!.state, "closed");
  assert.equal(world.log.some((entry) => entry.startsWith("focus DevTools") || entry === "focus opener"), false);
});

test("a page with no toolbox keeps its own anchor and its focus return", async () => {
  const world = devtools_world();
  await world.ask({ tab_id: 7 });
  assert.equal(world.anchors[0], world.opener);
  world.browser()!.fire("DOMWindowClose");
  assert.equal(world.log.at(-1), "focus opener");
});

test("a toolbox in a tab: the line opens in that browser window for the inspected tab, though the toolbox tab is the selected one", async () => {
  const world = devtools_world();
  world.select_b();
  (world.tab_b.linkedBrowser as Record<string, unknown>).currentURI = { spec: toolbox_address() };
  assert.deepEqual(await world.ask({ tab_id: 7 }), OPENED);
  assert.equal(world.anchors[0], world.container);
  // A toolbox tab whose address carries a remote id, or names a tab of another window, maps to nothing.
  const remote = devtools_world();
  remote.select_b();
  (remote.tab_b.linkedBrowser as Record<string, unknown>).currentURI = { spec: `about:devtools-toolbox?id=${INSPECTED_BROWSER_ID}&remoteId=abc&type=tab` };
  assert.equal((await remote.ask({ tab_id: 7 })).ok, false);
  const elsewhere = devtools_world();
  elsewhere.select_b();
  (elsewhere.tab_b.linkedBrowser as Record<string, unknown>).currentURI = { spec: toolbox_address() };
  elsewhere.win.gBrowser.tabs = [elsewhere.tab_b];
  assert.equal((await elsewhere.ask({ tab_id: 7 })).ok, false);
  // Another tab than the inspected one is still refused.
  const other = devtools_world();
  other.select_b();
  (other.tab_b.linkedBrowser as Record<string, unknown>).currentURI = { spec: toolbox_address(1) };
  assert.deepEqual(await other.ask({ tab_id: 7 }), { ok: false, error: "The tab that asked is no longer selected" });
  const plain_tab = devtools_world();
  plain_tab.select_b();
  assert.equal((await plain_tab.ask({ tab_id: 7 })).ok, false);
});

// A DevTools window of its own has the focus, and its toolbox is tab A's. The `:` key already put tab A in front.
function devtools_window_world({ toolbox_of_tab = "a" as "a" | "b" | "none" } = {}) {
  const world = devtools_world();
  const services = world.firefox.Services as { focus: { activeWindow: unknown } };
  const focused = { isConnected: true, ownerDocument: { documentURI: "chrome://devtools/content/inspector/index.xhtml", defaultView: { focus: () => world.log.push("focus DevTools view") } }, focus: () => world.log.push("focus DevTools element") };
  const devtools_window: Record<string, unknown> = {
    closed: false,
    document: { documentElement: { getAttribute: (name: string) => (name === "windowtype" ? "devtools:toolbox" : null) }, commandDispatcher: { focusedElement: focused } },
    focus: () => (world.log.push("focus DevTools window"), (services.focus.activeWindow = devtools_window)),
  };
  // The window turns active a moment after the call, as in Firefox.
  world.win.focus = () => {
    world.log.push("focus browser window");
    queueMicrotask(() => {
      services.focus.activeWindow = world.win;
      world.window.fire("activate");
    });
  };
  const toolbox = { topWindow: devtools_window };
  const inspected = { a: world.tab_a, b: world.tab_b, none: undefined }[toolbox_of_tab];
  Object.assign(world.firefox.module_exports, { DevToolsShim: { isInitialized: () => true, getToolboxes: () => [{ topWindow: world.win }, toolbox], getToolboxForTab: (tab: unknown) => (tab === inspected ? toolbox : null) } });
  services.focus.activeWindow = devtools_window;
  return { ...world, devtools_window, services };
}

test("from a DevTools window the line opens over the inspected page once its browser window has the focus, and Escape gives the focus back to the DevTools window", async () => {
  const world = devtools_window_world();
  assert.deepEqual(await world.ask({ tab_id: 7 }), OPENED);
  assert.equal(world.anchors[0], world.opener, "over the page, not a toolbox container");
  assert.ok(world.log.indexOf("focus browser window") < world.log.indexOf("focus panel browser"), "the window has the focus before the line takes it");
  world.browser()!.fire("DOMWindowClose");
  assert.deepEqual(world.log.slice(-3), ["focus DevTools window", "focus DevTools view", "focus DevTools element"]);
  assert.equal(world.log.includes("focus opener"), false, "not the page");
});

test("from a DevTools window the line leaves the focus alone when it left the browser window first", async () => {
  const world = devtools_window_world();
  await world.ask({ tab_id: 7 });
  world.services.focus.activeWindow = null;
  world.browser()!.fire("DOMWindowClose");
  assert.equal(world.log.some((entry) => entry.startsWith("focus DevTools") || entry === "focus opener"), false);
});

test("from a DevTools window it refuses a tab that is not the toolbox's, a toolbox that is no tab's and an inspected tab that is not in front, and focuses nothing", async () => {
  const refused = { ok: false, error: "The tab that asked is no longer selected" };
  for (const toolbox_of_tab of ["b", "none"] as const) {
    const world = devtools_window_world({ toolbox_of_tab });
    assert.deepEqual(await world.ask({ tab_id: 7 }), refused, toolbox_of_tab);
    assert.equal(world.created.length, 0);
    assert.equal(world.log.includes("focus browser window"), false);
  }
  const behind = devtools_window_world({ toolbox_of_tab: "b" });
  assert.deepEqual(await behind.ask({ tab_id: 8 }), refused, "tab B is the toolbox's but tab A is in front");
  assert.equal(behind.log.includes("focus browser window"), false);
});

test("from a DevTools window a browser window that never turns active opens no line, and the focus goes back to the DevTools window", async () => {
  const world = devtools_window_world();
  world.win.focus = () => void world.log.push("focus browser window");
  const reply = world.ask({ tab_id: 7 });
  await settle();
  world.window.run_timers();
  assert.deepEqual(await reply, { ok: false, error: "The browser window did not take the focus" });
  assert.equal(world.created.length, 0);
  assert.equal(world.log.at(-1), "focus DevTools window");
});

test("from a DevTools window a tab switch, a closed DevTools window or the module turned off while the browser window turns active opens no line", async () => {
  for (const change of ["tab switch", "DevTools window closed", "module off"] as const) {
    const world = devtools_window_world();
    world.win.focus = () => void world.log.push("focus browser window");
    const reply = world.ask({ tab_id: 7 });
    await settle();
    assert.ok(world.log.includes("focus browser window"), change);
    if (change === "tab switch") world.select_b();
    if (change === "DevTools window closed") world.devtools_window.closed = true;
    if (change === "module off") world.firefox.write_state({ v: BROWSER_MODULE_PROTOCOL_VERSION, enabled: false, keys: [], tabs: {} });
    await settle();
    world.services.focus.activeWindow = world.win;
    world.window.fire("activate");
    assert.deepEqual(await reply, { ok: false, error: "The tab that asked is no longer selected" }, change);
    assert.equal(world.created.length, 0, change);
    assert.equal(world.log.at(-1), change === "DevTools window closed" ? "focus browser window" : "focus DevTools window", change);
  }
});

// ---- The place: the box of the panel inside its anchor (800 by 600 over a page, 800 by 700 over a docked toolbox's container).
const widths = (world: ReturnType<typeof panel_world>) => world.browser()!.style.width;

test("the bottom is the default place, and a place the module does not know means the bottom", async () => {
  for (const place of [undefined, "bottom", "middle", "TOP", "", "top ", "constructor"]) {
    const world = panel_world();
    assert.deepEqual(await world.ask(place === undefined ? { tab_id: 7 } : { tab_id: 7, place }), OPENED, String(place));
    assert.deepEqual(world.offsets, [[0, 560]], String(place));
    assert.equal(widths(world), "800px");
  }
  // The core refuses a value that is no text before the kind sees it.
  for (const place of [3, null, ["top"], { place: "top" }]) assert.equal((await panel_world().ask({ tab_id: 7, place })).ok, false, JSON.stringify(place));
});

async function loaded_world(place: string, win_box?: { width: number; height: number }) {
  const world = panel_world();
  if (win_box) (world.opener as { getBoundingClientRect: () => unknown }).getBoundingClientRect = () => win_box;
  await world.ask({ tab_id: 7, place });
  world.browser()!.fire("XULFrameLoaderCreated");
  await settle();
  return world;
}

test("a top line is flush to the top of the page, full width, and grows downward", async () => {
  const world = await loaded_world("top");
  assert.deepEqual(world.offsets, [[0, 0]]);
  assert.equal(widths(world), "800px");
  world.browser()!.resized(200);
  assert.deepEqual(world.offsets.at(-1), [0, 0]);
  assert.equal(world.browser()!.style.height, "200px");
  world.browser()!.resized(5000);
  assert.equal(world.browser()!.style.height, "600px", "no taller than the page");
});

test("a center line is a card of min(720px, 92% of the width) at 20% of the height, and grows downward within the room below", async () => {
  const world = await loaded_world("center");
  assert.deepEqual(world.offsets, [[40, 120]]);
  assert.equal(widths(world), "720px");
  world.browser()!.resized(200);
  assert.deepEqual(world.offsets.at(-1), [40, 120]);
  world.browser()!.resized(5000);
  assert.equal(world.browser()!.style.height, "480px", "the room below the offset");
  const narrow = panel_world();
  (narrow.opener as { getBoundingClientRect: () => unknown }).getBoundingClientRect = () => ({ width: 500, height: 600 });
  await narrow.ask({ tab_id: 7, place: "center" });
  assert.deepEqual(narrow.offsets, [[20, 120]]);
  assert.equal(widths(narrow), "460px");
});

test("a short window clamps the center card to the room below its offset", async () => {
  const world = await loaded_world("center", { width: 800, height: 60 });
  world.browser()!.resized(200);
  assert.equal(world.browser()!.style.height, "48px");
});

test("over a docked toolbox the top and center lines place against the browser container", async () => {
  for (const [place, expected] of [["top", [0, 0]], ["center", [40, 140]]] as const) {
    const world = devtools_world();
    world.container.docked = true;
    world.win.document.commandDispatcher = { focusedElement: { ownerDocument: { documentURI: "chrome://devtools/content/webconsole/index.html" } } };
    assert.deepEqual(await world.ask({ tab_id: 7, place }), OPENED);
    assert.equal(world.anchors[0], world.container, place);
    assert.deepEqual(world.offsets, [expected], place);
  }
});

test("the center card sizes match the in-page host and the shared constants", async () => {
  const { CENTER_CARD } = await import("../../src/shared/ui_style_placement.ts");
  const module_source = source_of(PANEL_FILE);
  assert.ok(module_source.includes(`CARD_TOP_FRACTION = ${CENTER_CARD.top_vh / 100}`));
  assert.ok(module_source.includes(`CARD_WIDTH_PX = ${CENTER_CARD.width_px}`));
  assert.ok(module_source.includes(`CARD_WIDTH_FRACTION = ${CENTER_CARD.width_vw / 100}`));
  const { readFileSync } = await import("node:fs");
  const host_source = readFileSync(new URL("../../src/cmdline/host.ts", import.meta.url), "utf8");
  assert.ok(host_source.includes(`top:${CENTER_CARD.top_vh}vh;margin:0 auto;width:min(${CENTER_CARD.width_px}px,${CENTER_CARD.width_vw}vw)`));
});

// ---- The keys typed while the line opens. The holds are the commands feature's own (commands.test.ts).

const take = (world: ReturnType<typeof panel_world>, panel = KEY) => world.ask({ panel }, "cmdline_panel.take_keys");
const press_on = (world: ReturnType<typeof panel_world>, key: string, target: unknown, patch: Partial<FakeEvent> = {}) => world.window.press(key_event(key, { target, originalTarget: target, ...patch }));

test("every key from the panel's opening until its page asks goes to the page once, with no gap as the panel shows", async () => {
  const world = panel_world();
  // Firefox shows the panel a moment after openPopup returns.
  let show = () => {};
  const create = world.window.win.document as unknown as { createXULElement(name: string): ReturnType<typeof fake_element> & { openPopup?: unknown } };
  const create_element = create.createXULElement;
  create.createXULElement = (name) => {
    const element = create_element(name);
    if (name === "panel") element.openPopup = () => ((element.state = "showing"), (show = () => ((element.state = "open"), element.fire("popupshown"))));
    return element;
  };
  assert.deepEqual(await world.ask({ tab_id: 7 }), OPENED);
  assert.equal(press_on(world, "a", world.opener).prevented, true, "before the panel shows the focus is still under it");
  show();
  const browser = world.browser()!;
  assert.equal(press_on(world, "b", browser).prevented, true);
  assert.equal(press_on(world, "Enter", browser).prevented, true);
  assert.deepEqual(await take(world), { ok: true, value: "a b <Enter>" });
  assert.equal(press_on(world, "c", browser).prevented, false, "the page takes its keys itself now");
  assert.deepEqual(await take(world), { ok: true, value: "" }, "a page that asks twice got keys twice");
});

test("the held keys go only to the page of the open panel", async () => {
  const world = panel_world();
  await world.ask({ tab_id: 7 });
  press_on(world, "a", world.browser());
  const refused = { ok: false, error: "That command line is not open" };
  assert.deepEqual(await take(world, "7c9e6679-7425-40de-944b-e07fc1f90ae7"), refused);
  assert.equal((await world.ask({ tab_id: 7 })).ok, false, "a second panel opened");
  press_on(world, "b", world.browser());
  assert.deepEqual(await take(world), { ok: true, value: "a b" }, "the refused second panel ended the first one's hold");
  world.browser()!.fire("DOMWindowClose");
  assert.deepEqual(await take(world), refused);
});

test("a page that never asks holds the keyboard for the hold's time only, and one that asks after it gets nothing", async () => {
  const world = panel_world();
  await world.ask({ tab_id: 7 });
  press_on(world, "a", world.browser());
  world.window.run_timers();
  assert.equal(world.panel()!.state, "open", "the line stays");
  assert.equal(press_on(world, "b", world.browser()).prevented, false);
  assert.deepEqual(await take(world), { ok: true, value: "" });
});

test("Escape while the line opens closes the panel at once and drops the keys before it", async () => {
  const world = panel_world();
  await world.ask({ tab_id: 7 });
  press_on(world, "a", world.browser());
  assert.equal(press_on(world, "Escape", world.browser()).prevented, true);
  assert.equal(world.panel()!.state, "closed");
  assert.equal(world.log.at(-1), "focus opener");
  assert.equal(world.window.timer_count(), 0);
  assert.equal(press_on(world, "j", world.opener).prevented, false, "a key after it is the page's");
  // The next line starts empty.
  await world.ask({ tab_id: 7 });
  assert.deepEqual(await take(world), { ok: true, value: "" });
});

test("a close, a tab switch, a load and a focus move while the line opens drop the keys", async () => {
  const field = { localName: "input" };
  const ends: [string, (world: ReturnType<typeof panel_world>) => void][] = [
    ["a close", (world) => world.browser()!.fire("DOMWindowClose")],
    ["a tab switch", (world) => (world.select_b(), world.tab_container.fire("TabSelect"))],
    ["a load in the tab", (world) => world.location_change(world.opener)],
    ["a focus move", (world) => assert.equal(press_on(world, "x", field).prevented, false, "the field lost its key")],
    ["leaving the window", (world) => world.window.fire("deactivate")],
  ];
  for (const [what, end] of ends) {
    const world = panel_world();
    await world.ask({ tab_id: 7 });
    press_on(world, "a", world.browser());
    end(world);
    const taken = await take(world);
    assert.ok(!taken.value, `${what}: ${taken.value}`);
    assert.equal(world.window.timer_count(), 0, what);
  }
});

test("the answer with the held keys leaves the module's stored list once the extension took its request back", async () => {
  const world = panel_world();
  await world.ask({ tab_id: 7 });
  press_on(world, "s", world.browser());
  assert.deepEqual(await take(world), { ok: true, value: "s" });
  const stored = () => JSON.stringify(world.firefox.read_holder(BROWSER_MODULE_FROM_MODULE_STORAGE_KEY));
  assert.ok(stored().includes('"value":"s"'), "dropped before the extension could read it");
  world.firefox.extension_writes(BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY, []);
  assert.equal(stored().includes('"value":"s"'), false);
  assert.ok(stored().includes(KEY), "the other answers stay");
});

test("from a DevTools window the keys typed until the browser window has the focus reach the line, and a line that does not open drops them", async () => {
  const opened = devtools_window_world();
  const answer = opened.ask({ tab_id: 7 });
  assert.deepEqual(await answer, OPENED);
  press_on(opened, "a", opened.browser());
  assert.deepEqual(await take(opened), { ok: true, value: "a" });
  const stuck = devtools_window_world();
  stuck.win.focus = () => undefined;
  const refused = stuck.ask({ tab_id: 7 });
  await settle();
  press_on(stuck, "a", stuck.opener);
  stuck.window.run_timers();
  assert.equal((await refused).ok, false);
  assert.equal(press_on(stuck, "b", stuck.opener).prevented, false);
});

test("a page that says it is ready without asking for its keys gets the next key itself", async () => {
  const world = panel_world();
  await world.ask({ tab_id: 7 });
  const browser = world.browser()!;
  assert.equal(press_on(world, "a", browser).prevented, true);
  line_started(browser, "DesertFox command line");
  assert.equal(press_on(world, "b", browser).prevented, true, "another title is no signal");
  line_started(browser);
  assert.equal(press_on(world, "c", browser).prevented, false);
  assert.equal(world.window.timer_count(), 0);
});

test("the setting turned off before the extension took its request back, which deletes the extension's list, still drops the answer with the held keys", async () => {
  const world = panel_world();
  await world.ask({ tab_id: 7 });
  press_on(world, "s", world.browser());
  assert.deepEqual(await take(world), { ok: true, value: "s" });
  const { extensionStorageSession } = world.firefox.ChromeUtils.importESModule("x") as unknown as { extensionStorageSession: { remove(extension: unknown, keys: string[]): void } };
  extensionStorageSession.remove(world.extension, [BROWSER_MODULE_STATE_STORAGE_KEY, BROWSER_MODULE_STATUS_STORAGE_KEY, BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY]);
  const stored = JSON.stringify(world.firefox.read_holder(BROWSER_MODULE_FROM_MODULE_STORAGE_KEY));
  assert.equal(stored.includes('"value":"s"'), false);
  assert.ok(stored.includes(KEY), "the other answers stay");
});

test("the module turned off or shut down before the extension took its request back still drops the answer with the held keys", async () => {
  const core_of = (world: ReturnType<typeof panel_world>) => world.firefox.Services.desertfox_browser_module as { shut_down(): void };
  const ends: [string, (world: ReturnType<typeof panel_world>) => void][] = [
    ["the pref", (world) => world.firefox.set_pref(false)],
    ["the shut down", (world) => core_of(world).shut_down()],
  ];
  for (const [what, end] of ends) {
    const world = panel_world();
    await world.ask({ tab_id: 7 });
    press_on(world, "s", world.browser());
    assert.deepEqual(await take(world), { ok: true, value: "s" });
    end(world);
    world.firefox.extension_writes(BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY, []);
    const stored = JSON.stringify(world.firefox.read_holder(BROWSER_MODULE_FROM_MODULE_STORAGE_KEY));
    assert.equal(stored.includes('"value":"s"'), false, what);
    assert.ok(stored.includes(KEY), `${what}: the other answers stay`);
  }
});

// ---- Escape before the panel exists. `:` sends its request, and the extension's `cmdline_panel.open` comes a moment later.

const type_on_page = (world: ReturnType<typeof panel_world>, ...keys: string[]) => keys.map((key) => press_on(world, key, world.opener).prevented);
const panels = (world: ReturnType<typeof panel_world>) => world.created.filter(({ localName }) => localName === "panel").length;
// The extension's answer to the newest `:`.
const answer_line_key = (world: ReturnType<typeof panel_world>) => {
  const asked = (world.firefox.read_holder(BROWSER_MODULE_FROM_MODULE_STORAGE_KEY) as { id: string; kind?: string }[]).filter(({ kind }) => kind === "run").at(-1)!;
  world.firefox.extension_writes(BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY, [{ v: 1, reply_to: asked.id, ok: true }]);
};

test(": Escape opens no line and says ok, so the extension opens no address bar, and the next key is the page's", async () => {
  const world = panel_world();
  assert.deepEqual(type_on_page(world, ":", "a", "Escape"), [true, true, true]);
  assert.deepEqual(await world.ask({ tab_id: 7 }), OPENED);
  assert.equal(panels(world), 0);
  assert.equal(world.window.timer_count(), 0);
  assert.deepEqual(type_on_page(world, "j"), [false]);
});

test(": Escape : opens the second line only, with the letters typed behind it", async () => {
  const world = panel_world();
  type_on_page(world, ":", "x", "Escape", ":", "a", "b");
  assert.equal((await world.ask({ tab_id: 7 })).ok, true);
  assert.equal(panels(world), 0, "the first line opened");
  type_on_page(world, "c");
  assert.deepEqual(await world.ask({ tab_id: 7 }), OPENED);
  assert.equal(panels(world), 1);
  assert.deepEqual(await take(world), { ok: true, value: "a b c" });
});

test("two cancelled lines in a row open nothing, and the third line opens", async () => {
  const world = panel_world();
  type_on_page(world, ":", "Escape", ":", "Escape", ":", "a");
  for (const _ of [1, 2]) assert.equal((await world.ask({ tab_id: 7 })).ok, true);
  assert.equal(panels(world), 0);
  await world.ask({ tab_id: 7 });
  assert.equal(panels(world), 1);
  assert.deepEqual(await take(world), { ok: true, value: "a" });
});

test("a cancelled line whose open request never comes stops no later line: once the extension answered the key, once the hold's time is over, or on another tab", async () => {
  const ends: [string, (world: ReturnType<typeof panel_world>) => unknown, number][] = [
    ["the answer", answer_line_key, 7],
    ["the time", () => new Promise((resolve) => setTimeout(resolve, 60)), 7],
    ["another tab", (world) => world.select_b(), 8],
  ];
  for (const [what, end, tab_id] of ends) {
    const world = panel_world({ hold_ms: what === "the time" ? 30 : 1500 });
    Object.assign(world.tab_b.linkedBrowser, { getBoundingClientRect: () => ({ width: 800, height: 600 }) });
    type_on_page(world, ":", "Escape");
    await end(world);
    assert.deepEqual(await world.ask({ tab_id }), OPENED, what);
    assert.equal(panels(world), 1, what);
  }
});

test("Escape while a DevTools window gives way to the browser window opens no line and gives the focus back, and the next line opens", async () => {
  const world = devtools_window_world();
  const bring_forward = world.win.focus;
  world.win.focus = () => void world.log.push("focus browser window");
  const reply = world.ask({ tab_id: 7 });
  await settle();
  press_on(world, "a", world.opener);
  assert.equal(press_on(world, "Escape", world.opener).prevented, true);
  world.services.focus.activeWindow = world.win;
  world.window.fire("activate");
  assert.deepEqual(await reply, OPENED);
  assert.equal(panels(world), 0);
  assert.equal(world.log.at(-1), "focus DevTools window");
  world.win.focus = bring_forward;
  await world.ask({ tab_id: 7 });
  assert.equal(panels(world), 1);
  assert.deepEqual(await take(world), { ok: true, value: "" });
});
