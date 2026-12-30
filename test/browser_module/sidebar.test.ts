import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import "../../src/background/command_modules.ts";
import { create_browser_module, tab_range_rows_of } from "../../src/background/browser_module.ts";
import { compile_config } from "../../src/background/compile.ts";
import { DEFAULT_SITE_ROWS } from "../../src/background/default_site_rows.ts";
import { create_strip_find_handlers, FIND_PRIVATE_REFUSAL } from "../../src/commands/find.ts";
import { BROWSER_MODULE_PROTOCOL_VERSION, EXTENSION_TO_MODULE_KINDS, MODULE_TO_EXTENSION_KINDS, SIDEBAR_COMMAND_IDS, SIDEBAR_ONCE_KIND, sidebar_keys_of, tab_range_keys_of, validate_message_list, validate_scope_tree } from "../../src/shared/browser_module_protocol.ts";
import { BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY, BROWSER_MODULE_FROM_MODULE_STORAGE_KEY } from "../../src/shared/config/storage_keys.ts";
import { empty_config } from "../../src/shared/config/config_load.ts";
import { DEFAULT_KEYMAP } from "../../src/shared/keys/default_keymap.ts";
import { registry } from "../../src/shared/registry/builtin.ts";
import { check_args } from "../../src/shared/registry/check_args.ts";
import { COMMANDS_FILE, create_firefox, IME_ENABLED, key_event, source_of } from "./fake_firefox.ts";
import type { FakeEvent } from "./fake_firefox.ts";

const SIDEBAR_FILE = "desertfox-sidebar.js";
const TIP = "@mozilla.org/text-input-processor;1";
const HISTORY_URL = "chrome://browser/content/sidebar/sidebar-history.html";
const OPEN_TABS_URL = "chrome://browser/content/sidebar/sidebar-opentabs.html";
const CUSTOMIZE_URL = "chrome://browser/content/sidebar/sidebar-customize.html";
const BOOKMARKS_URL = "chrome://browser/content/places/bookmarksSidebar.xhtml";

const SIDEBAR_KEYS = [
  { keys: ["j"], id: "sidebar.down" },
  { keys: ["k"], id: "sidebar.up" },
  { keys: ["g", "g"], id: "sidebar.first" },
  { keys: ["G"], id: "sidebar.last" },
  { keys: ["<Enter>"], id: "sidebar.open" },
  { keys: ["l"], id: "sidebar.expand" },
  { keys: ["h"], id: "sidebar.collapse" },
  { keys: ["d"], id: "sidebar.close_item" },
  { keys: ["/"], id: "sidebar.filter" },
  { keys: ["<Escape>"], id: "sidebar.leave" },
];
const SELECT_ROWS = [...SIDEBAR_KEYS, { keys: ["<Space>"], id: "sidebar.select" }, { keys: ["J"], id: "sidebar.move_down" }, { keys: ["K"], id: "sidebar.move_up" }];
const state = (patch: Record<string, unknown> = {}) => ({ v: BROWSER_MODULE_PROTOCOL_VERSION, enabled: true, keys: [], tabs: {}, sidebar_keys: SIDEBAR_KEYS, ...patch });

type Listener = (event: FakeEvent) => void;
type FakeNode = {
  localName: string;
  id: string;
  className?: string;
  type?: string;
  ownerDocument: FakeDocument;
  parentElement: FakeNode | null;
  isConnected: boolean;
  shadowRoot?: { activeElement: FakeNode | null; querySelectorAll(selector: string): FakeNode[] };
  host?: FakeNode;
  attributes: Record<string, string>;
  focused: number;
  [name: string]: unknown;
};
type FakeDocument = { documentURI: string; activeElement: FakeNode | null; nodes: FakeNode[]; querySelectorAll(selector: string): FakeNode[]; querySelector(selector: string): FakeNode | null; [name: string]: unknown };

function make_document(url: string): FakeDocument {
  const doc: FakeDocument = {
    documentURI: url,
    activeElement: null,
    nodes: [],
    querySelectorAll: (selector: string) => (selector === "*" ? doc.nodes : doc.nodes.filter((node) => selector.split(", ").includes(node.localName))),
    querySelector: (selector: string) => doc.querySelectorAll(selector)[0] ?? null,
  };
  return doc;
}

// A node of `doc`. `parent` is its parent element, `inside` the strip id its `closest` finds.
function make_node(doc: FakeDocument, localName: string, more: Partial<FakeNode> & { inside?: string } = {}): FakeNode {
  const { inside, ...rest } = more;
  const node: FakeNode = {
    localName,
    id: "",
    ownerDocument: doc,
    parentElement: null,
    isConnected: true,
    attributes: {},
    focused: 0,
    getAttribute: (name: string) => node.attributes[name] ?? null,
    hasAttribute: (name: string) => name in node.attributes,
    setAttribute: (name: string, value: string) => void (node.attributes[name] = value),
    removeAttribute: (name: string) => void delete node.attributes[name],
    getRootNode: () => doc,
    closest: (selector: string) => (inside !== undefined && selector === `#${inside}` ? node : null),
    focus() {
      node.focused++;
      doc.activeElement = node;
    },
    ...rest,
  };
  doc.nodes.push(node);
  return node;
}

function make_target() {
  const listeners = new Map<string, Set<Listener>>();
  const key = (type: string, options: unknown) => `${type}:${options === true || (typeof options === "object" && options !== null && (options as { capture?: boolean }).capture === true) ? "capture" : "bubble"}`;
  return {
    addEventListener(type: string, listener: Listener, options?: unknown) {
      listeners.set(key(type, options), (listeners.get(key(type, options)) ?? new Set()).add(listener));
    },
    removeEventListener(type: string, listener: Listener, options?: unknown) {
      listeners.get(key(type, options))?.delete(listener);
    },
    fire(type: string, event: FakeEvent) {
      for (const phase of ["capture", "bubble"]) for (const listener of [...(listeners.get(`${type}:${phase}`) ?? [])]) listener(event);
    },
    count: () => [...listeners.values()].reduce((sum, set) => sum + set.size, 0),
  };
}

// `one_window_object`: the window list gives the window as its own files see it, as in Firefox, so what two features keep per window meets.
function setup({ one_window_object = false, written = state() as unknown, vertical = false, panel_url = HISTORY_URL, core_patch = (source: string) => source, sidebar_patch = (source: string) => source } = {}) {
  const firefox = create_firefox({ extra_files: { [SIDEBAR_FILE]: sidebar_patch(source_of(SIDEBAR_FILE)), [COMMANDS_FILE]: source_of(COMMANDS_FILE) }, patch_source: (name, source) => (name === "desertfox-browser.js" ? core_patch(source) : source) });
  const watchers = new Set<{ observe(subject: unknown, topic: string): void }>();
  const typed: string[] = [];
  const timers: (() => void)[] = [];
  let dispatch_typed = (_key: string): unknown => undefined;
  firefox.Services.ww = {
    registerNotification: (observer: { observe(subject: unknown, topic: string): void }) => watchers.add(observer),
    unregisterNotification: (observer: { observe(subject: unknown, topic: string): void }) => watchers.delete(observer),
  };
  firefox.Components.interfaces.nsITextInputProcessor = {};
  firefox.Components.classes[TIP] = {
    // As in Firefox, a typed key goes through the window's listeners like any other.
    createInstance: () => ({
      beginInputTransaction: () => true,
      keydown: (event: { key: string }) => {
        typed.push(event.key);
        dispatch_typed(event.key);
      },
      keyup: () => undefined,
    }),
  };
  firefox.start_extension();
  if (written !== null) firefox.write_state(written);

  const fake = firefox.make_window();
  const { tab, browser } = fake.add_tab();
  const own = make_target();
  const root = make_target();
  const main_doc = make_document("chrome://browser/content/browser.xhtml");
  const panel_doc = make_document(panel_url);
  const sidebar_browser = make_node(main_doc, "browser", { id: "sidebar", contentDocument: panel_doc });
  const page = browser as unknown as FakeNode;
  Object.assign(page, { ownerDocument: main_doc, isConnected: true, focused: 0, focus: () => ((page.focused as number)++, (main_doc.activeElement = page)) });

  // The strip: three tabs, the middle one in a group, and the group's label.
  const strip_tabs = ["a", "b", "c"].map((id) => make_node(main_doc, "tab", { id, inside: "tabbrowser-tabs" }));
  const group = { collapsed: false, labelElement: null as FakeNode | null, display: "block" };
  const label = make_node(main_doc, "label", { id: "group-label", inside: "tabbrowser-tabs", group, click() {} });
  group.labelElement = label;
  strip_tabs[1]!.group = group;
  const removed: unknown[] = [];
  // The removed tabs whose group Firefox saves when it holds no other tab.
  const group_saving: unknown[] = [];
  // Each tab's browser container, where Firefox docks the tab's DevTools.
  const containers = new Map<unknown, FakeNode>();
  const container_of = (each_tab: { browser: unknown }) => {
    const contains = (node: FakeNode | null): boolean => !!node && (node === container || contains(node.parentElement));
    const container = make_node(main_doc, "vbox", { contains });
    Object.assign(each_tab, { linkedBrowser: each_tab.browser });
    containers.set(each_tab.browser, container);
    return container;
  };
  const all_tabs_panel: number[] = [];
  const strip_events = make_target();
  const tab_container = { verticalMode: vertical, ariaFocusableItems: [strip_tabs[0], label, strip_tabs[1], strip_tabs[2]], ariaFocusedItem: null as FakeNode | null, addEventListener: strip_events.addEventListener, removeEventListener: strip_events.removeEventListener };
  const win = fake.win as unknown as Record<string, unknown> & { gBrowser: Record<string, unknown> };
  Object.assign(win, {
    windowRoot: root,
    addEventListener: own.addEventListener,
    removeEventListener: own.removeEventListener,
    location: { href: "chrome://browser/content/browser.xhtml" },
    setTimeout: (run: () => void) => timers.push(run),
    KeyboardEvent: class {
      key: string;
      constructor(_type: string, init: { key: string }) {
        this.key = init.key;
      }
    },
    SidebarController: { browser: sidebar_browser },
    getComputedStyle: (element: { display?: string }) => ({ display: element.display ?? "block" }),
    gTabsPanel: { showAllTabsPanel: () => all_tabs_panel.push(1) },
  });
  Object.assign(main_doc, { readyState: "complete", documentElement: { getAttribute: (name: string) => (name === "windowtype" ? "navigator:browser" : null) }, commandDispatcher: { focusedElement: null } });
  win.document = main_doc;
  // The fake window reads its selected tab through getters, which Object.assign cannot write.
  Object.defineProperties(win.gBrowser, { selectedTab: { value: tab, writable: true }, selectedBrowser: { value: page, writable: true } });
  Object.assign(win.gBrowser, {
    tabContainer: tab_container,
    removeTab: (each: unknown) => removed.push(each),
    removeTabs: (list: unknown[], options?: { animate?: boolean }) => {
      assert.equal(options?.animate, false, "the extension counts a tab that closes with an animation as shown");
      removed.push(...list);
      group_saving.push(...list);
    },
    getBrowserContainer: (each: unknown) => containers.get(each),
  });
  const own_window = (): typeof win => vm.runInContext("globalThis", fake.win.context!);
  firefox.Services.wm = { getEnumerator: () => [one_window_object && fake.win.context ? own_window() : win] };
  fake.load();

  // The focus in the main document's view: the deepest element, with `commandDispatcher` naming the element the window holds.
  const focus = (node: FakeNode | null) => {
    if (node === null) return;
    if (node.ownerDocument === panel_doc) {
      panel_doc.activeElement = node;
      (main_doc.commandDispatcher as { focusedElement: unknown }).focusedElement = node;
    } else {
      main_doc.activeElement = node;
      (main_doc.commandDispatcher as { focusedElement: unknown }).focusedElement = node;
    }
    own.fire("focus", key_event("focus", { target: node, originalTarget: node }));
  };
  const press = (key: string, patch: Partial<FakeEvent> = {}) => {
    const target = (main_doc.commandDispatcher as { focusedElement: unknown }).focusedElement;
    const event = key_event(key, { target, originalTarget: target, ...patch });
    root.fire("keydown", event);
    if (!event.stopped) own.fire("keydown", event);
    return event;
  };
  dispatch_typed = (key: string) => press(key);
  // Runs the timers the timers start too, as the event loop does before the next key.
  const run_timers = () => {
    while (timers.length > 0) timers.splice(0).forEach((run) => run());
  };
  return { own_window, firefox, win, fake, main_doc, panel_doc, page, tab, container_of, strip_tabs, label, group, tab_container, strip_events, removed, group_saving, all_tabs_panel, typed, timers, run_timers, focus, press, root, own, watchers };
}

// A tab that the window's tabbrowser knows, so a panel row's close finds its window.
type FakeTabOf = { localName: string; linkedBrowser: object; hidden: boolean; closing: boolean; isConnected: boolean };
function tab_in(gBrowser: Record<string, unknown>, more: Partial<FakeTabOf> = {}, node: object = {}): FakeTabOf {
  const tab = Object.assign(node, { localName: "tab", linkedBrowser: {}, hidden: false, closing: false, isConnected: true, ...more });
  const known = gBrowser["getTabForBrowser"] as ((browser: unknown) => unknown) | undefined;
  gBrowser["getTabForBrowser"] = (browser: unknown) => (browser === tab.linkedBrowser ? tab : known?.(browser));
  return tab;
}

const panel_row = (doc: FakeDocument, more: Partial<FakeNode> = {}) => make_node(doc, "sidebar-tab-row", { attributes: { tabindex: "0" }, ...more });

test("in a panel row j, k, gg, G, Enter, l and h type the arrow keys once the key's event is over", () => {
  const { panel_doc, focus, press, typed, run_timers } = setup();
  focus(panel_row(panel_doc));
  for (const key of ["j", "k", "g", "g", "G", "Enter", "l", "h"]) assert.ok(press(key).prevented, `${key} was not taken`);
  assert.deepEqual(typed, [], "a key went out inside the key's event");
  run_timers();
  assert.deepEqual(typed, ["ArrowDown", "ArrowUp", "Home", "End", "Enter", "ArrowRight", "ArrowLeft"]);
});

test("a typed Enter goes on to the panel and is not taken again as sidebar.open", () => {
  const { panel_doc, focus, press, typed, run_timers } = setup();
  focus(panel_row(panel_doc));
  press("Enter");
  run_timers();
  assert.deepEqual(typed, ["Enter"]);
});

test("a typed key is dropped when the focus left the panel before it went out", () => {
  const { panel_doc, page, main_doc, focus, press, typed, run_timers } = setup();
  const row = panel_row(panel_doc);
  focus(row);
  press("j");
  // As in Firefox, the panel document keeps its own active element after the window's focus moves on.
  focus(page);
  assert.equal(panel_doc.activeElement, row);
  run_timers();
  focus(row);
  press("j");
  focus(make_node(main_doc, "toolbarbutton"));
  run_timers();
  assert.deepEqual(typed, []);
});

test("in the search box only Escape is taken, and it moves the focus to the list", () => {
  const { panel_doc, focus, press, typed, run_timers } = setup();
  const row = panel_row(panel_doc);
  const input = make_node(panel_doc, "input", { type: "search" });
  focus(input);
  for (const key of ["j", "k", "g", "G", "d", "/", "Enter"]) assert.equal(press(key).prevented, false, `${key} was taken in the search box`);
  run_timers();
  assert.deepEqual(typed, []);
  assert.ok(press("Escape").prevented);
  assert.equal(row.focused, 1);
});

test("an Escape that an input method holds (keyCode 229) reaches neither a vim session nor the list", () => {
  const { firefox, panel_doc, focus, press } = setup();
  const row = panel_row(panel_doc);
  const heard: string[] = [];
  (firefox.Services.desertfox_browser_module as { share_vim_field(field: object): void }).share_vim_field({ key: (_win: unknown, _event: unknown, token: string) => heard.push(token) > 0 });
  focus(make_node(panel_doc, "input", { type: "search" }));
  assert.equal(press("Escape", { keyCode: 229 }).prevented, false);
  assert.deepEqual([heard, row.focused], [[], 0]);
  assert.ok(press("Escape").prevented);
  assert.deepEqual(heard, ["<Escape>"]);
});

test("Escape in the search box goes to the page when the list has no row that takes the focus", () => {
  const empty = setup();
  empty.focus(make_node(empty.panel_doc, "input", { type: "search" }));
  assert.ok(empty.press("Escape").prevented);
  assert.equal(empty.page.focused, 1);
  const hidden = setup();
  const row = panel_row(hidden.panel_doc, { focus: () => (row.focused += 1) });
  hidden.focus(make_node(hidden.panel_doc, "input", { type: "search" }));
  assert.ok(hidden.press("Escape").prevented);
  assert.deepEqual([row.focused, hidden.page.focused], [1, 1]);
});

// The Customize page: two checkboxes and a link, with a hidden and a disabled checkbox between them.
function customize_page() {
  const page = setup({ panel_url: CUSTOMIZE_URL });
  const clicks: string[] = [];
  const control = (localName: string, id: string, more: Partial<FakeNode> = {}) => make_node(page.panel_doc, localName, { id, click: () => clicks.push(id), ...more });
  const first = control("input", "first", { type: "checkbox" });
  control("input", "hidden", { type: "checkbox", checkVisibility: () => false });
  control("input", "disabled", { type: "checkbox", disabled: true });
  const second = control("input", "second", { type: "checkbox" });
  const link = control("a", "link", { attributes: { href: "about:preferences" } });
  return { ...page, clicks, first, second, link };
}

test("on the Customize page j, k, gg and G move the focus between its controls, and skip a hidden or disabled one", () => {
  const { focus, press, typed, run_timers, first, second, link, panel_doc } = customize_page();
  focus(first);
  assert.ok(press("j").prevented);
  assert.equal(panel_doc.activeElement, second);
  press("j");
  assert.equal(panel_doc.activeElement, link);
  press("j");
  assert.equal(panel_doc.activeElement, link, "j went past the last control");
  press("k");
  assert.equal(panel_doc.activeElement, second);
  press("G");
  assert.equal(panel_doc.activeElement, link);
  press("g");
  press("g");
  assert.equal(panel_doc.activeElement, first);
  run_timers();
  assert.deepEqual(typed, [], "an arrow key was typed into a page that does not take it");
});

test("on the Customize page with no control focused, j goes to the first control and a count repeats it", () => {
  const { focus, press, first, link, panel_doc } = customize_page();
  focus(make_node(panel_doc, "body"));
  press("j");
  assert.equal(panel_doc.activeElement, first);
  press("2");
  press("j");
  assert.equal(panel_doc.activeElement, link);
  focus(make_node(panel_doc, "body"));
  press("k");
  assert.equal(panel_doc.activeElement, link, "k with no control focused went to the first control");
});

test("on the Customize page an input that is no checkbox takes no Enter click", () => {
  const { focus, press, clicks, panel_doc } = customize_page();
  const text = make_node(panel_doc, "input", { id: "text", type: "range", click: () => clicks.push("text") });
  focus(text);
  press("Enter");
  assert.deepEqual(clicks, []);
});

test("on the Customize page Enter clicks a checkbox and leaves a link to Firefox, and Escape goes back to the page", () => {
  const { focus, press, clicks, first, link, page } = customize_page();
  focus(first);
  assert.ok(press("Enter").prevented);
  assert.deepEqual(clicks, ["first"]);
  focus(link);
  assert.equal(press("Enter").prevented, false, "Enter was taken on a link");
  assert.deepEqual(clicks, ["first"]);
  assert.ok(press("Escape").prevented);
  assert.equal(page.focused, 1);
});

test("on the Customize page Tab, Space, h, l, d and / stay Firefox's", () => {
  const { focus, press, first, run_timers, typed } = customize_page();
  focus(first);
  for (const key of ["Tab", " ", "h", "l", "d", "/"]) assert.equal(press(key).prevented, false, `${key} was taken`);
  run_timers();
  assert.deepEqual(typed, []);
});

test("opening Customize from the sidebar focuses its first control, and a page that is not Customize keeps its focus", () => {
  for (const [url, expected] of [[CUSTOMIZE_URL, 1], [HISTORY_URL, 0]] as const) {
    const { win, own, panel_doc } = setup({ panel_url: url });
    const first = make_node(panel_doc, "input", { type: "checkbox" });
    const content = make_target();
    (win.SidebarController as { browser: Record<string, unknown> }).browser.contentWindow = content;
    own.fire("SidebarShown", key_event("SidebarShown", {}));
    content.fire("SidebarFocused", key_event("SidebarFocused", {}));
    assert.equal(first.focused, expected, url);
  }
});

test("a field inside a shadow root counts as a field", () => {
  const { panel_doc, focus, press } = setup();
  const inner = make_node(panel_doc, "input", { type: "text" });
  const host = make_node(panel_doc, "moz-input-search", { shadowRoot: { activeElement: inner, querySelectorAll: () => [] } });
  panel_doc.activeElement = host;
  focus(host);
  assert.equal(press("j").prevented, false);
});

test("the page, the toolbars, an add-on's sidebar and the horizontal strip keep their keys", () => {
  const add_on = setup({ panel_url: "chrome://browser/content/webext-panels.xhtml" });
  add_on.focus(panel_row(add_on.panel_doc));
  assert.equal(add_on.press("j").prevented, false, "j was taken in an add-on's sidebar");
  const { page, main_doc, strip_tabs, focus, press } = setup();
  focus(page);
  assert.equal(press("j").prevented, false, "j was taken in the page");
  focus(make_node(main_doc, "toolbarbutton"));
  assert.equal(press("j").prevented, false, "j was taken on a toolbar");
  focus(strip_tabs[0]!);
  assert.equal(press("j").prevented, false, "j was taken in the horizontal strip");
});

test("nothing is taken with the module off, without a sidebar table, or while a menu or a walking panel is open", () => {
  for (const written of [state({ enabled: false }), state({ sidebar_keys: undefined }), state({ sidebar_keys: "junk" })]) {
    const { panel_doc, focus, press } = setup({ written });
    focus(panel_row(panel_doc));
    assert.equal(press("j").prevented, false, JSON.stringify(written));
  }
  const { panel_doc, main_doc, focus, press } = setup();
  focus(panel_row(panel_doc));
  const popups: Record<string, unknown>[] = [];
  main_doc.querySelectorAll = (selector: string) => (selector === "menupopup, panel" ? (popups as unknown as FakeNode[]) : main_doc.nodes);
  const popup = (localName: string, id: string, attributes: Record<string, string> = {}, multiview = false) => ({ localName, id, state: "open", hasAttribute: (name: string) => name in attributes, getAttribute: (name: string) => attributes[name] ?? null, querySelector: () => (multiview ? {} : null) });
  popups.push(popup("menupopup", "ignores", { ignorekeys: "true" }), popup("panel", "identity-popup"));
  assert.ok(press("j").prevented, "a menu that ignores keys or a plain panel took the key away");
  // Firefox's select popup sets "false" once its search box blurs, and "shortcuts" on Windows. It takes keys with either.
  for (const owner of [popup("menupopup", "contentAreaContextMenu"), popup("menupopup", "ContentSelectDropdownPopup", { ignorekeys: "false" }), popup("menupopup", "ContentSelectDropdownPopup", { ignorekeys: "shortcuts" }), popup("panel", "appMenu-popup", {}, true), popup("panel", "unified-extensions-panel", {}, true), popup("panel", "downloadsPanel"), popup("panel", "sidebar-tools-overflow")]) {
    popups.push(owner);
    assert.equal(press("j").prevented, false, `j was taken under ${owner.id}`);
    popups.pop();
  }
});

test("the sidebar takes no key while another feature holds the window's keys, and takes them again after the release", () => {
  const { firefox, win, panel_doc, focus, press } = setup();
  focus(panel_row(panel_doc));
  const core = firefox.Services.desertfox_browser_module as { hold_keys(win: unknown, owner: string): void; release_keys(win: unknown, owner: string): void };
  core.hold_keys(win, "chrome_hints");
  assert.equal(press("j").prevented, false, "j was taken while a hint session held the keys");
  core.release_keys(win, "chrome_hints");
  assert.ok(press("j").prevented, "j was not taken after the release");
});

test("gg needs both keys: a g then another key runs that key alone, and Escape, a focus move or the window going to the back drop the g", () => {
  const { panel_doc, focus, press, typed, run_timers, own } = setup();
  const row = panel_row(panel_doc);
  focus(row);
  assert.ok(press("g").prevented, "the first g was not held");
  press("j");
  run_timers();
  assert.deepEqual(typed, ["ArrowDown"]);
  press("g");
  assert.ok(press("Escape").prevented);
  assert.equal(press("g").prevented, true);
  focus(row);
  press("g");
  run_timers();
  assert.deepEqual(typed, ["ArrowDown"], "a g after a focus move ran gg");
  own.fire("deactivate", key_event("deactivate"));
  press("g");
  run_timers();
  assert.deepEqual(typed, ["ArrowDown"], "a g after the window going to the back ran gg");
  press("g");
  run_timers();
  assert.deepEqual(typed, ["ArrowDown", "Home"]);
});

test("d closes the open tabs row's tab, and is left alone in history and bookmarks", () => {
  const open_tabs = setup({ panel_url: OPEN_TABS_URL });
  const row_tab = tab_in(open_tabs.win.gBrowser);
  const row = panel_row(open_tabs.panel_doc, { tabElement: row_tab });
  const cell = make_node(open_tabs.panel_doc, "button", { parentElement: row });
  open_tabs.focus(cell);
  assert.ok(open_tabs.press("d").prevented);
  assert.deepEqual([open_tabs.removed, open_tabs.group_saving], [[row_tab], [row_tab]], "the close does not save the group of its only tab");
  for (const panel_url of [HISTORY_URL, BOOKMARKS_URL]) {
    const { panel_doc, focus, press, removed, typed, run_timers } = setup({ panel_url });
    focus(panel_row(panel_doc, { tabElement: row_tab }));
    assert.equal(press("d").prevented, false, panel_url);
    run_timers();
    assert.deepEqual([removed, typed], [[], []]);
  }
});

test("/ focuses the panel's search box", () => {
  const { panel_doc, focus, press } = setup();
  const box = make_node(panel_doc, "moz-input-search");
  focus(panel_row(panel_doc));
  assert.ok(press("/").prevented);
  assert.equal(box.focused, 1);
});

test("in the vertical strip j and k move the strip's focus, gg and G go to the ends, Enter selects, d closes and / asks for the find line", () => {
  const { win, strip_tabs, label, tab_container, removed, all_tabs_panel, focus, press, typed } = setup({ vertical: true });
  win.gBrowser.selectedTab = strip_tabs[0];
  focus(strip_tabs[0]!);
  press("j");
  assert.equal(tab_container.ariaFocusedItem, label);
  press("j");
  press("j");
  press("j");
  assert.equal(tab_container.ariaFocusedItem, strip_tabs[2], "j went past the last item");
  press("k");
  assert.equal(tab_container.ariaFocusedItem, strip_tabs[1]);
  press("g");
  press("g");
  assert.equal(tab_container.ariaFocusedItem, strip_tabs[0]);
  press("G");
  assert.equal(tab_container.ariaFocusedItem, strip_tabs[2]);
  assert.ok(press("Enter").prevented);
  assert.equal(win.gBrowser.selectedTab, strip_tabs[2]);
  assert.ok(press("d").prevented);
  assert.deepEqual(removed, [strip_tabs[2]]);
  assert.ok(press("/").prevented);
  assert.deepEqual(all_tabs_panel, [], "the all tabs panel opened before the extension refused the find");
  assert.deepEqual(typed, [], "the strip typed arrow keys");
});

// The workspace sheet hides the group of a label with no shown tab, and Firefox's list still holds the label. DesertFox walks the vertical strip only: the horizontal strip keeps Firefox's own keys, so it has no walk to skip with.
test("in the vertical strip j, k, gg and G pass the label of a hidden group", () => {
  const { strip_tabs, label, group, tab_container, focus, press } = setup({ vertical: true });
  group.display = "none";
  focus(strip_tabs[0]!);
  tab_container.ariaFocusedItem = strip_tabs[0]!;
  press("j");
  assert.equal(tab_container.ariaFocusedItem, strip_tabs[1], "j stopped on the hidden label");
  press("k");
  assert.equal(tab_container.ariaFocusedItem, strip_tabs[0], "k stopped on the hidden label");
  press("G");
  assert.equal(tab_container.ariaFocusedItem, strip_tabs[2]);
  press("g");
  press("g");
  assert.equal(tab_container.ariaFocusedItem, strip_tabs[0]);
  group.display = "block";
  press("j");
  assert.equal(tab_container.ariaFocusedItem, label, "the label is back in the walk once its group shows");
});

test("gg and G pass a hidden label at either end of the list", () => {
  const { strip_tabs, label, group, tab_container, focus, press } = setup({ vertical: true });
  group.display = "none";
  focus(strip_tabs[1]!);
  tab_container.ariaFocusableItems = [label, ...strip_tabs];
  tab_container.ariaFocusedItem = strip_tabs[1]!;
  press("g");
  press("g");
  assert.equal(tab_container.ariaFocusedItem, strip_tabs[0], "gg stopped on the hidden first label");
  tab_container.ariaFocusableItems = [...strip_tabs, label];
  press("G");
  assert.equal(tab_container.ariaFocusedItem, strip_tabs[2], "G stopped on the hidden last label");
});

test("a focus left on a label that is now hidden counts as the selected tab", () => {
  const { win, strip_tabs, label, group, tab_container, focus, press } = setup({ vertical: true });
  group.display = "none";
  win.gBrowser.selectedTab = strip_tabs[2];
  focus(strip_tabs[2]!);
  tab_container.ariaFocusedItem = label;
  press("k");
  assert.equal(tab_container.ariaFocusedItem, strip_tabs[1], "k moved from the hidden label's place, not from the first item");
  tab_container.ariaFocusedItem = label;
  win.gBrowser.selectedTab = strip_tabs[0];
  press("Enter");
  assert.equal(win.gBrowser.selectedTab, strip_tabs[0], "Enter acted on the hidden label");
});

test("a window with no computed style keeps every label in the vertical walk", () => {
  const { win, strip_tabs, label, group, tab_container, focus, press } = setup({ vertical: true });
  group.display = "none";
  (win as Record<string, unknown>).getComputedStyle = undefined;
  focus(strip_tabs[0]!);
  tab_container.ariaFocusedItem = strip_tabs[0]!;
  press("j");
  assert.equal(tab_container.ariaFocusedItem, label);
});

test("in the vertical strip h folds the focused tab's group onto its label and l unfolds it", () => {
  const { strip_tabs, label, group, tab_container, focus, press } = setup({ vertical: true });
  focus(strip_tabs[1]!);
  tab_container.ariaFocusedItem = strip_tabs[1]!;
  press("h");
  assert.equal(group.collapsed, true);
  assert.equal(tab_container.ariaFocusedItem, label);
  press("l");
  assert.equal(group.collapsed, false);
  tab_container.ariaFocusedItem = strip_tabs[0]!;
  assert.equal(press("h").prevented, false, "h was taken on a tab in no group");
});

test("Escape goes back to the page region that had the focus, and to the shown page when that one is hidden", () => {
  const { win, fake, main_doc, page, tab, container_of, panel_doc, focus, press } = setup();
  const devtools = make_node(main_doc, "iframe", { className: "devtools-toolbox-bottom-iframe", parentElement: container_of(tab) });
  focus(devtools);
  focus(panel_row(panel_doc));
  assert.ok(press("Escape").prevented);
  assert.equal(devtools.focused, 1);
  // A second tab's page had the focus, then its tab went to the background.
  const other = fake.add_tab();
  const other_page = other.browser as unknown as FakeNode;
  Object.assign(other_page, { ownerDocument: main_doc, isConnected: true, focused: 0, focus: () => (other_page.focused as number)++ });
  focus(other_page);
  focus(panel_row(panel_doc));
  press("Escape");
  assert.equal(other_page.focused, 0);
  assert.equal(page.focused, 1);
  win.gBrowser.selectedTab = other.tab;
  focus(other_page);
  focus(panel_row(panel_doc));
  press("Escape");
  assert.equal(other_page.focused, 1);
});

test("Escape skips a docked DevTools whose tab went to the background", () => {
  const { win, fake, main_doc, tab, container_of, panel_doc, focus, press } = setup();
  const devtools = make_node(main_doc, "iframe", { className: "devtools-toolbox-bottom-iframe", parentElement: container_of(tab) });
  focus(devtools);
  const other = fake.add_tab();
  container_of(other);
  const other_page = other.browser as unknown as FakeNode;
  Object.assign(other_page, { ownerDocument: main_doc, isConnected: true, focused: 0, focus: () => (other_page.focused as number)++ });
  win.gBrowser.selectedTab = other.tab;
  win.gBrowser.selectedBrowser = other_page;
  focus(panel_row(panel_doc));
  assert.ok(press("Escape").prevented);
  assert.deepEqual([devtools.focused, other_page.focused], [0, 1]);
});

test("an action that meets a changed Firefox leaves the key to Firefox and logs one line", () => {
  const { win, firefox, strip_tabs, focus, press } = setup({ vertical: true });
  focus(strip_tabs[0]!);
  (win.gBrowser.tabContainer as Record<string, unknown>).ariaFocusableItems = undefined;
  assert.equal(press("j").prevented, false);
  win.gBrowser.tabContainer = { verticalMode: true, get ariaFocusableItems(): unknown {
    throw new Error("changed");
  }, ariaFocusedItem: null };
  assert.equal(press("j").prevented, false);
  press("j");
  assert.equal(firefox.errors.filter((line) => line.includes("in the sidebar keys")).length, 1);
});

test("a core without the sidebar surface leaves the feature off, and the module on", () => {
  const { firefox, panel_doc, focus, press } = setup({ core_patch: (source) => source.replace("      sidebar_row: (win, keys)", "      sidebar_row_gone: (win, keys)") });
  focus(panel_row(panel_doc));
  assert.equal(press("j").prevented, false);
  assert.ok(firefox.errors.some((line) => line.includes("no sidebar_row")));
  assert.equal(typeof firefox.Services.desertfox_browser_module, "object");
});

test("the module's shut down takes the feature's listeners away", () => {
  const { firefox, root, own, watchers } = setup();
  assert.ok(root.count() > 0 && watchers.size === 1);
  (firefox.Services.desertfox_browser_module as { shut_down(): void }).shut_down();
  assert.equal(root.count(), 0);
  assert.equal(own.count(), 0);
  assert.equal(watchers.size, 0);
});

test("the core's type_key types only the arrow keys, Home, End and Enter, and nothing from a field or DevTools", () => {
  // No sidebar table, so the typed keys reach no sidebar row.
  const { firefox, win, main_doc, panel_doc, focus, typed, run_timers } = setup({ written: state({ sidebar_keys: undefined }) });
  const core = firefox.Services.desertfox_browser_module as { type_key(win: unknown, key: string, still_holds: () => boolean): boolean };
  focus(panel_row(panel_doc));
  for (const key of ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "Enter"]) assert.equal(core.type_key(win, key, () => true), true, key);
  for (const key of ["a", "Delete", "Tab", "Escape", "F5"]) assert.equal(core.type_key(win, key, () => true), false, key);
  assert.equal(core.type_key(win, "ArrowDown", () => false), true);
  run_timers();
  assert.deepEqual(typed, ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "Enter"]);

  focus(make_node(panel_doc, "textarea"));
  assert.equal(core.type_key(win, "ArrowDown", () => true), false, "typed into a field");
  focus(panel_row(panel_doc));
  (win.windowUtils as { IMEStatus: number }).IMEStatus = IME_ENABLED;
  assert.equal(core.type_key(win, "ArrowDown", () => true), false, "typed while a remote field had the focus");
  (win.windowUtils as { IMEStatus: number }).IMEStatus = 0;
  const toolbox_doc = make_document("about:devtools-toolbox");
  focus(make_node(toolbox_doc, "div"));
  assert.equal(core.type_key(win, "ArrowDown", () => true), false, "typed into DevTools");
  focus(make_node(main_doc, "toolbarbutton"));
  core.type_key(win, "ArrowDown", () => true);
  focus(make_node(panel_doc, "input"));
  run_timers();
  assert.equal(typed.length, 7, "typed after a field took the focus");
});

test("the core's sidebar table takes what sidebar_keys_of takes and nothing it refuses", () => {
  const tables: unknown[] = [
    SIDEBAR_KEYS,
    "j",
    Array.from({ length: 33 }, (_, index) => ({ keys: [`<F${index + 1}>`], id: "sidebar.down" })),
    [null],
    [{ keys: "j", id: "sidebar.down" }],
    [{ keys: [], id: "sidebar.down" }],
    [{ keys: ["g", "g", "g"], id: "sidebar.first" }],
    [{ keys: ["two words"], id: "sidebar.down" }],
    [{ keys: ["j"], id: "sidebar.down" }, { keys: ["j"], id: "sidebar.up" }],
    [{ keys: ["g"], id: "sidebar.last" }, { keys: ["g", "g"], id: "sidebar.first" }],
    [{ keys: ["g", "g"], id: "sidebar.first" }, { keys: ["g"], id: "sidebar.last" }],
  ];
  for (const table of tables) {
    const { firefox, win } = setup({ written: state({ sidebar_keys: table }) });
    const core = firefox.Services.desertfox_browser_module as { sidebar_row(win: unknown, keys: string[]): { id?: string; prefix?: true } | undefined };
    const rows = sidebar_keys_of(table);
    const probe = rows?.[0]?.keys ?? (Array.isArray(table) && Array.isArray((table[0] as { keys?: unknown })?.keys) ? ((table[0] as { keys: string[] }).keys) : ["j"]);
    assert.equal(core.sidebar_row(win, probe)?.id, rows?.[0]?.id, JSON.stringify(table));
  }
  const { firefox, win } = setup();
  const core = firefox.Services.desertfox_browser_module as { sidebar_row(win: unknown, keys: string[]): unknown };
  assert.deepEqual(JSON.parse(JSON.stringify(core.sidebar_row(win, ["g"]))), { prefix: true });
  assert.deepEqual(JSON.parse(JSON.stringify(core.sidebar_row(win, ["g", "g"]))), { id: "sidebar.first" });
  assert.equal(core.sidebar_row(win, ["x"]), undefined);
});

// ---- The one-shot normal prefix, `<A-o>`.

const ONCE_TREE = {
  children: {
    j: { native: "scroll.lines", args: { count: 10 }, count_rule: "repeat" },
    "0": { native: "scroll.to", args: { percent: 0, axis: "x" } },
    g: { children: { g: { native: "scroll.to", args: { percent: 0, axis: "y" } }, t: "forward" } },
    ":": "forward",
  },
  line_keys: [":"],
};
const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
const settle = () => new Promise((resolve) => setImmediate(resolve));

function once_setup(options: Parameters<typeof setup>[0] = {}) {
  const made = setup({ written: state({ tree: ONCE_TREE }), ...options });
  const env = options.one_window_object ? { ...made, win: made.own_window() } : made;
  (env.firefox.Services.focus as { activeWindow: unknown }).activeWindow = env.win;
  const core = env.firefox.Services.desertfox_browser_module as { keys_held_by(win: unknown): unknown; hold_keys(win: unknown, owner: string): boolean; shut_down(): void };
  let sent = 0;
  const from_module = () => plain(env.firefox.read_holder(BROWSER_MODULE_FROM_MODULE_STORAGE_KEY) ?? []) as { id?: string; kind?: string; args?: Record<string, unknown>; reply_to?: string; ok?: boolean; error?: string }[];
  const write = (message: Record<string, unknown>) => {
    const list = (plain(env.firefox.read_holder(BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY) ?? []) as unknown[]).slice(-10);
    env.firefox.extension_writes(BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY, [...list, { v: 1, sent_at: Date.now(), ...message }]);
  };
  // What the background sends on `<A-o>`, and the module's reply.
  const arm = async () => {
    const id = `r${sent++}`;
    write({ id, kind: SIDEBAR_ONCE_KIND, args: {} });
    await settle();
    return from_module().find((message) => message.reply_to === id);
  };
  const runs = () => from_module().filter((message) => message.kind === "run").map((message) => message.args);
  const answer_runs = () => from_module().filter((message) => message.kind === "run").forEach((message) => write({ reply_to: message.id, ok: true }));
  const scrolls = () => env.firefox.sent_to_frames.map(({ data }) => plain(data) as { id: string; args: Record<string, unknown> });
  const held = () => core.keys_held_by(env.win);
  return { ...env, core, arm, runs, answer_runs, scrolls, held, write };
}

test("<A-o> arms only with the focus in the sidebar, and the hello names no flag for it", async () => {
  const { firefox, page, panel_doc, focus, arm, held } = once_setup();
  assert.equal(Object.hasOwn(firefox.hello() as object, "sidebar_once"), false);
  focus(page);
  assert.deepEqual(await arm(), { v: 1, reply_to: "r0", ok: false, error: "The focus is not in the sidebar" });
  assert.equal(held(), undefined);
  focus(panel_row(panel_doc));
  assert.equal((await arm())?.ok, true);
  assert.equal(held(), "sidebar_once");
});

test("the arm refuses with no tree, another feature's hold, the window behind or the switch off", async () => {
  const no_tree = once_setup({ written: state() });
  no_tree.focus(panel_row(no_tree.panel_doc));
  assert.equal((await no_tree.arm())?.ok, false);
  const other = once_setup();
  other.focus(panel_row(other.panel_doc));
  other.core.hold_keys(other.win, "chrome_hints");
  assert.equal((await other.arm())?.ok, false);
  assert.equal(other.held(), "chrome_hints");
  const behind = once_setup();
  behind.focus(panel_row(behind.panel_doc));
  (behind.firefox.Services.focus as { activeWindow: unknown }).activeWindow = null;
  assert.equal((await behind.arm())?.ok, false);
  const off = once_setup({ written: state({ tree: ONCE_TREE, enabled: false }) });
  off.focus(panel_row(off.panel_doc));
  assert.equal((await off.arm())?.ok, false);
  assert.equal(off.held(), undefined);
});

test("after <A-o> a native leaf runs on the selected page, with its count, and the sidebar keys come back", async () => {
  const { page, panel_doc, focus, press, arm, scrolls, held, typed, run_timers } = once_setup();
  focus(panel_row(panel_doc));
  await arm();
  assert.ok(press("j").prevented);
  assert.equal(held(), undefined, "the hold outlived the leaf");
  await arm();
  for (const key of ["3", "j"]) assert.ok(press(key).prevented);
  await arm();
  press("g");
  press("g");
  await arm();
  // 0 is bound, so it is no count.
  press("0");
  assert.deepEqual(scrolls().map(({ id }) => id), ["scroll.lines", "scroll.lines", "scroll.lines", "scroll.lines", "scroll.to", "scroll.to"]);
  assert.deepEqual(scrolls().at(-2)?.args, { percent: 0, axis: "y" });
  assert.equal(page.focused, 0);
  press("j");
  run_timers();
  assert.deepEqual(typed, ["ArrowDown"], "j after the leaf did not move the sidebar");
});

test("a forward leaf goes out as a run with its keys and count, and the focus comes back to the sidebar element", async () => {
  const { page, panel_doc, focus, press, arm, runs, answer_runs, run_timers } = once_setup();
  const row = panel_row(panel_doc);
  focus(row);
  await arm();
  for (const key of ["2", "g", "t"]) assert.ok(press(key).prevented);
  assert.deepEqual(runs(), [{ keys: "g t", count: 2 }]);
  // The command moved the focus to the page.
  focus(page);
  answer_runs();
  await settle();
  run_timers();
  assert.equal(row.focused, 1);
});

test("a key that opens the command line leaves the focus where the line put it", async () => {
  const { main_doc, panel_doc, focus, press, arm, runs, answer_runs, run_timers } = once_setup();
  const row = panel_row(panel_doc);
  focus(row);
  await arm();
  press(":");
  assert.deepEqual(runs(), [{ keys: ":", count: 0 }]);
  focus(make_node(main_doc, "toolbarbutton"));
  answer_runs();
  await settle();
  run_timers();
  assert.equal(row.focused, 0);
});

test("Escape and <A-o> again end the hold and run nothing, and a key the tree lacks goes out as a run, so the extension says why", async () => {
  const { panel_doc, focus, press, arm, runs, scrolls, held, typed, run_timers } = once_setup();
  focus(panel_row(panel_doc));
  for (const keys of [["f"], ["g", "x"], ["2", "y"]]) {
    await arm();
    for (const key of keys) assert.ok(press(key).prevented, key);
    assert.equal(held(), undefined, keys.join(""));
  }
  assert.deepEqual(runs(), [{ keys: "f", count: 0 }, { keys: "g x", count: 0 }, { keys: "y", count: 0 }]);
  // The chord last: a request this soon after it only confirms.
  for (const [key, patch] of [["Escape"], ["o", { altKey: true }]] as [string, Partial<FakeEvent>?][]) {
    await arm();
    assert.ok(press(key, patch).prevented, key);
    assert.equal(held(), undefined, key);
  }
  run_timers();
  assert.deepEqual([runs().length, scrolls(), typed], [3, [], []]);
});

const E_TREE = { children: { e: { children: { H: "forward", L: "forward", J: "forward", S: { native: "scroll.to", args: { percent: 0, axis: "y" } } } }, g: { children: { t: "forward" } } } };

test("e in a sidebar place holds the window's keys inside the e group, and a leaf goes out as a run of e and its key", async () => {
  const { panel_doc, focus, press, runs, held, answer_runs, run_timers } = once_setup({ written: state({ tree: E_TREE }) });
  focus(panel_row(panel_doc));
  assert.ok(press("e").prevented);
  assert.equal(held(), "sidebar_once");
  assert.ok(press("J", { shiftKey: true }).prevented);
  assert.equal(held(), undefined);
  assert.deepEqual(runs(), [{ keys: "e J", count: 0 }]);
  answer_runs();
  await settle();
  run_timers();
});

test("module_once is true while <A-o> waits in the sidebar, false after the command ran or the timeout, and the e group never sets it", async () => {
  const { panel_doc, focus, press, arm, core, win, run_timers } = once_setup({ written: state({ tree: { ...ONCE_TREE, children: { ...ONCE_TREE.children, ...E_TREE.children } } }) });
  const once = () => (core as unknown as { module_once(win: unknown): boolean }).module_once(win);
  focus(panel_row(panel_doc));
  assert.equal(once(), false);
  await arm();
  assert.equal(once(), true);
  press("j");
  assert.equal(once(), false, "the command ran");
  await arm();
  run_timers();
  assert.equal(once(), false, "the wait timed out");
  press("e");
  assert.equal(core.keys_held_by(win), "sidebar_once");
  assert.equal(once(), false, "the e group walk is no one-shot prefix");
});

test("the auto-repeat of an e held since before the focus came here starts no walk, and the next e does", () => {
  for (const vertical of [false, true]) {
    const { panel_doc, strip_tabs, focus, press, held } = once_setup({ written: state({ tree: E_TREE }), vertical });
    focus(vertical ? strip_tabs[0]! : panel_row(panel_doc));
    for (let repeat = 0; repeat < 3; repeat++) {
      const event = press("e", { repeat: true });
      assert.ok(event.prevented && event.stopped, "Firefox got the repeat");
      assert.equal(held(), undefined);
    }
    press("e");
    assert.equal(held(), "sidebar_once");
  }
});

// The walk reads a repeated e as the group key again, so a held e refuses nothing.
test("the auto-repeat of a held e in the sidebar ends nothing and sends nothing", async () => {
  const { panel_doc, focus, press, runs, held, answer_runs, run_timers } = once_setup({ written: state({ tree: E_TREE }) });
  focus(panel_row(panel_doc));
  press("e");
  for (let repeat = 0; repeat < 3; repeat++) assert.ok(press("e", { repeat: true }).prevented);
  assert.equal(held(), "sidebar_once");
  press("J", { shiftKey: true });
  assert.deepEqual(runs(), [{ keys: "e J", count: 0 }]);
  answer_runs();
  await settle();
  run_timers();
});

test("a remapped pane group key holds the group in the sidebar, and e no longer does", async () => {
  // With no e in the tree, e falls through to nothing and stays Firefox's.
  const tree = { children: { Q: { children: { H: "forward", J: "forward" } }, g: { children: { t: "forward" } } } };
  const { panel_doc, focus, press, runs, held, answer_runs, run_timers } = once_setup({ written: state({ tree, pane_groups: ["Q"] }) });
  focus(panel_row(panel_doc));
  assert.equal(press("e").prevented, false);
  assert.ok(press("Q", { shiftKey: true }).prevented);
  assert.equal(held(), "sidebar_once");
  assert.ok(press("J", { shiftKey: true }).prevented);
  assert.deepEqual(runs(), [{ keys: "Q J", count: 0 }]);
  answer_runs();
  await settle();
  run_timers();
});

test("e in the sidebar ends on Escape, an unknown key and the idle time, and a digit after e is no count", async () => {
  const { panel_doc, focus, press, runs, held, run_timers } = once_setup({ written: state({ tree: E_TREE }) });
  focus(panel_row(panel_doc));
  press("e");
  assert.ok(press("Escape").prevented);
  assert.equal(held(), undefined);
  press("e");
  press("x");
  assert.equal(held(), undefined);
  assert.deepEqual(runs(), [{ keys: "e x", count: 0 }]);
  press("e");
  assert.equal(held(), "sidebar_once");
  run_timers();
  assert.equal(held(), undefined, "the idle time did not end the hold");
});

test("e arms no hold in a field, in the page, with no e group in the tree, with a held window or with a modifier", async () => {
  const field = once_setup({ written: state({ tree: E_TREE }) });
  field.focus(make_node(field.panel_doc, "input", { type: "search" }));
  assert.equal(field.press("e").prevented, false);
  assert.equal(field.held(), undefined);

  const page = once_setup({ written: state({ tree: E_TREE }) });
  // The page's own walk takes it there, so the sidebar holds nothing and sends nothing.
  page.focus(page.page);
  page.press("e");
  // Every sidebar walk holds the window's keys, so no hold means the sidebar's walk never saw e.
  assert.equal(page.held(), undefined);
  page.run_timers();
  assert.deepEqual(page.typed, []);

  const bare = once_setup();
  bare.focus(panel_row(bare.panel_doc));
  assert.equal(bare.press("e").prevented, false);
  assert.equal(bare.held(), undefined);

  const other = once_setup({ written: state({ tree: E_TREE }) });
  other.focus(panel_row(other.panel_doc));
  other.core.hold_keys(other.win, "hints");
  assert.equal(other.press("e").prevented, false);
  assert.equal(other.held(), "hints");

  const ctrl = once_setup({ written: state({ tree: E_TREE }) });
  ctrl.focus(panel_row(ctrl.panel_doc));
  assert.equal(ctrl.press("e", { ctrlKey: true }).prevented, false);
  assert.equal(ctrl.held(), undefined);
});

test("the e hold ends when the focus leaves the sidebar place or the window loses it", async () => {
  const moved = once_setup({ written: state({ tree: E_TREE }) });
  moved.focus(panel_row(moved.panel_doc));
  moved.press("e");
  moved.focus(moved.page);
  assert.equal(moved.held(), undefined);
  const blurred = once_setup({ written: state({ tree: E_TREE }) });
  blurred.focus(panel_row(blurred.panel_doc));
  blurred.press("e");
  blurred.own.fire("deactivate", key_event("deactivate"));
  assert.equal(blurred.held(), undefined);
});

test("the idle time waits while the which-key panel is on screen, and starts over when the panel goes", async () => {
  const { main_doc, panel_doc, focus, arm, press, held, timers } = once_setup();
  const children: { className: string }[] = [];
  Object.assign((main_doc as unknown as { documentElement: object }).documentElement, { children });
  const tick = () => timers.splice(0).forEach((run) => run());
  focus(panel_row(panel_doc));
  await arm();
  press("g");
  children.push({ className: "desertfox-whichkey-host" });
  for (let turn = 0; turn < 5; turn++) {
    tick();
    assert.equal(held(), "sidebar_once", "the panel is up, so the walk waits");
  }
  children.length = 0;
  tick();
  assert.equal(held(), "sidebar_once", "the panel just went: the idle time starts over");
  tick();
  assert.equal(held(), undefined, "no panel, so the idle time ended it");
});

test("the hold ends after the idle time, on a focus move out of the place, the window going to the back, the window closing and the module shutting down", async () => {
  const idle = once_setup();
  idle.focus(panel_row(idle.panel_doc));
  await idle.arm();
  idle.press("g");
  idle.run_timers();
  assert.equal(idle.held(), undefined, "the idle time did not end it");
  assert.equal(idle.press("j").prevented, true, "j after the idle end was not the sidebar's");

  const moved = once_setup();
  moved.focus(panel_row(moved.panel_doc));
  await moved.arm();
  moved.focus(moved.page);
  assert.equal(moved.held(), undefined, "a focus move did not end it");
  // The page's walk takes j now: the sidebar holds nothing, and its own j moves no row.
  moved.press("j");
  moved.run_timers();
  assert.deepEqual([moved.held(), moved.typed], [undefined, []]);

  const blurred = once_setup();
  blurred.focus(panel_row(blurred.panel_doc));
  await blurred.arm();
  blurred.own.fire("deactivate", key_event("deactivate"));
  assert.equal(blurred.held(), undefined, "the window going to the back did not end it");

  const closed = once_setup();
  closed.focus(panel_row(closed.panel_doc));
  await closed.arm();
  closed.own.fire("unload", key_event("unload"));
  assert.equal(closed.held(), undefined, "the window closing did not end it");

  const shut = once_setup();
  shut.focus(panel_row(shut.panel_doc));
  await shut.arm();
  shut.core.shut_down();
  assert.equal(shut.held(), undefined, "the shut down did not end it");
});

test("the hold lets a key go and ends when DesertFox went away, the switch went off or a menu opened", async () => {
  const gone = once_setup();
  gone.focus(panel_row(gone.panel_doc));
  await gone.arm();
  gone.firefox.extension = undefined;
  assert.equal(gone.press("j").prevented, false);
  assert.equal(gone.held(), undefined);

  const off = once_setup();
  off.focus(panel_row(off.panel_doc));
  await off.arm();
  off.firefox.write_state(state({ tree: ONCE_TREE, enabled: false }));
  assert.equal(off.press("j").prevented, false);
  assert.equal(off.held(), undefined);

  const menu = once_setup();
  menu.focus(panel_row(menu.panel_doc));
  await menu.arm();
  menu.main_doc.querySelectorAll = (selector: string) => (selector === "menupopup, panel" ? ([{ localName: "menupopup", id: "context", state: "open", hasAttribute: () => false, getAttribute: () => null }] as unknown as FakeNode[]) : menu.main_doc.nodes);
  assert.equal(menu.press("j").prevented, false);
  assert.equal(menu.held(), undefined);
});

test("a new DesertFox ends the hold", async () => {
  const { firefox, panel_doc, focus, arm, held } = once_setup();
  focus(panel_row(panel_doc));
  await arm();
  firefox.start_extension();
  assert.equal(held(), undefined);
});

test("a core without the prefix calls keeps the sidebar keys and leaves <A-o> off", () => {
  const { firefox, panel_doc, focus, press } = setup({ core_patch: (source) => source.replace("      key_walk(win, options)", "      key_walk_gone(win, options)") });
  focus(panel_row(panel_doc));
  assert.ok(press("j").prevented);
  assert.ok(firefox.errors.some((line) => line.includes("<A-o> stays off")));
});

const chord_state = (patch: Record<string, unknown> = {}) => state({ tree: ONCE_TREE, normal_once_keys: ["<A-o>"], ...patch });
const alt_o: Partial<FakeEvent> = { altKey: true };

test("the chord's own keydown holds the keys, so a j typed at once scrolls the page, and the shortcut's late ask only confirms", async () => {
  const { panel_doc, focus, press, arm, scrolls, held, typed, run_timers } = once_setup({ written: chord_state() });
  focus(panel_row(panel_doc));
  assert.ok(press("o", alt_o).prevented, "the chord went on to Firefox");
  assert.equal(held(), "sidebar_once");
  assert.ok(press("j").prevented);
  assert.deepEqual(scrolls().map(({ id }) => id), ["scroll.lines"]);
  assert.equal((await arm())?.ok, true);
  assert.equal(held(), undefined, "the late ask started a second hold");
  run_timers();
  assert.deepEqual(typed, []);
});

test("a double chord ends the hold, and the shortcut's ask for either press starts none", async () => {
  const { panel_doc, focus, press, arm, held } = once_setup({ written: chord_state() });
  focus(panel_row(panel_doc));
  press("o", alt_o);
  press("o", alt_o);
  assert.equal(held(), undefined);
  assert.equal((await arm())?.ok, true);
  assert.equal((await arm())?.ok, true);
  assert.equal(held(), undefined);
});

test("without the state's chord list the keydown is left to the shortcut", () => {
  const { panel_doc, focus, press, held } = once_setup();
  focus(panel_row(panel_doc));
  assert.equal(press("o", alt_o).prevented, false);
  assert.equal(held(), undefined);
});

test("in the vertical strip the chord holds, j scrolls the page and leaves the strip's focus, and d closes no tab", async () => {
  const { strip_tabs, tab_container, removed, focus, press, scrolls, runs, held } = once_setup({ written: chord_state(), vertical: true });
  focus(strip_tabs[0]!);
  tab_container.ariaFocusedItem = strip_tabs[0]!;
  assert.ok(press("o", alt_o).prevented);
  press("j");
  assert.deepEqual(scrolls().map(({ id }) => id), ["scroll.lines"]);
  assert.equal(tab_container.ariaFocusedItem, strip_tabs[0]);
  press("o", alt_o);
  assert.ok(press("d").prevented);
  assert.deepEqual([removed, runs(), held()], [[], [{ keys: "d", count: 0 }], undefined]);
});

test("after a key that opens the line the hold eats the keys typed fast until the extension answers or the focus leaves", async () => {
  const { strip_tabs, removed, focus, press, runs, held, answer_runs, page } = once_setup({ one_window_object: true, written: chord_state(), vertical: true });
  focus(strip_tabs[0]!);
  press("o", alt_o);
  press(":");
  for (const key of ["b", "d"]) assert.ok(press(key).prevented, key);
  assert.equal(held(), "sidebar_once");
  assert.deepEqual([removed, runs()], [[], [{ keys: ":", count: 0 }]]);
  answer_runs();
  await settle();
  assert.equal(held(), undefined, "the answer did not end the hold");
  press("o", alt_o);
  press(":");
  focus(page);
  assert.equal(held(), undefined, "the focus move did not end the hold");
});

test("each key restarts the idle time, a focus move inside the place keeps the hold, and a second ask starts a fresh walk", async () => {
  const { panel_doc, focus, press, arm, held, timers, runs } = once_setup();
  const row = panel_row(panel_doc);
  focus(row);
  await arm();
  press("g");
  // The timer the arm set is stale once g restarted it.
  timers.shift()!();
  assert.equal(held(), "sidebar_once", "a key did not restart the idle time");
  focus(panel_row(panel_doc));
  assert.equal(held(), "sidebar_once", "a focus move inside the panel ended the hold");
  await settle();
  // A request with no chord typed here, from a module path or an older extension, starts the walk again.
  await arm();
  press("t");
  assert.deepEqual(runs(), [{ keys: "t", count: 0 }]);
  assert.equal(held(), undefined);
  while (timers.length > 0) timers.shift()!();
  assert.equal(held(), undefined);
});

test("a leaf that moves the focus on purpose keeps it where it went", async () => {
  const { page, panel_doc, focus, press, runs, answer_runs, run_timers } = once_setup({ written: chord_state({ focus_keys: ["g t"] }) });
  const row = panel_row(panel_doc);
  focus(row);
  press("o", alt_o);
  press("g");
  press("t");
  assert.deepEqual(runs(), [{ keys: "g t", count: 0 }]);
  focus(page);
  answer_runs();
  await settle();
  run_timers();
  assert.equal(row.focused, 0);
});

test("the sidebar takes a tree only where validate_scope_tree takes it", async () => {
  const trees: unknown[] = [
    ONCE_TREE,
    { children: {} },
    { children: { j: "back" } },
    { children: { "two words": "forward" } },
    { children: { j: { native: "scroll.lines", args: { count: 1 }, count_rule: { param: "count" } } } },
    { children: { j: { native: "scroll.lines", args: { count: 1 }, count_rule: { param: "nope" } } } },
    { children: { j: "forward" }, line_keys: ["j k l m n o p q r"] },
    { children: { j: "forward" }, hint_keys: "f" },
    { children: { "": "forward" } },
    { children: { a: { children: { b: { children: { c: { children: { d: { children: { e: { children: { f: { children: { g: { children: { h: { children: { i: "forward" } } } } } } } } } } } } } } } } } },
    { children: { a: { children: { b: { children: { c: { children: { d: { children: { e: { children: { f: { children: { g: { children: { h: "forward" } } } } } } } } } } } } } } } },
    { children: { x: "forward", y: "z".repeat(40_000) } },
  ];
  for (const tree of trees) {
    const { panel_doc, focus, arm } = once_setup({ written: state({ tree }) });
    focus(panel_row(panel_doc));
    assert.equal((await arm())?.ok, validate_scope_tree(tree).ok, JSON.stringify(tree).slice(0, 80));
  }
});

test("the Alt keyup after a chord the module took stops too, so Firefox opens no menu bar, and other Alt keyups pass", () => {
  const { panel_doc, focus, press, root, own, held } = once_setup({ written: chord_state() });
  const alt_up = () => {
    const event = key_event("Alt");
    root.fire("keyup", event);
    return event.prevented;
  };
  focus(panel_row(panel_doc));
  assert.equal(alt_up(), false, "a lone Alt keyup stopped");
  press("o", alt_o);
  assert.equal(alt_up(), true, "the Alt keyup after the arming chord went on");
  assert.equal(alt_up(), false, "a second Alt keyup stopped");
  press("o", alt_o);
  assert.equal(held(), undefined);
  assert.equal(alt_up(), true, "the Alt keyup after the chord that ended the hold went on");
  // Any Alt key the hold stops owes its keyup too, a chord the tree lacks among them.
  press("o", alt_o);
  alt_up();
  assert.ok(press("p", alt_o).prevented);
  assert.equal(alt_up(), true, "the Alt keyup after <A-p> in the hold went on");
  // The window going to the back drops what it owed.
  press("o", alt_o);
  own.fire("deactivate", key_event("deactivate"));
  assert.equal(alt_up(), false, "the Alt keyup after the window went to the back stopped");
  const plain = once_setup();
  plain.focus(panel_row(plain.panel_doc));
  plain.press("o", alt_o);
  const event = key_event("Alt");
  plain.root.fire("keyup", event);
  assert.equal(event.prevented, false, "an Alt keyup stopped after a chord the module left to Firefox");
});

test("a held chord's auto-repeat neither ends the hold nor starts a new one", () => {
  const { panel_doc, focus, press, held } = once_setup({ written: chord_state() });
  focus(panel_row(panel_doc));
  press("o", alt_o);
  for (let repeat = 0; repeat < 3; repeat++) assert.ok(press("o", { ...alt_o, repeat: true }).prevented);
  assert.equal(held(), "sidebar_once");
  press("Escape");
  press("o", { ...alt_o, repeat: true });
  assert.equal(held(), undefined, "an auto-repeat started a hold");
});

// ---- The hint start: the sidebar matches the `hint.browser` binding and calls the start chrome hints lend.

const HINT_KEYS = [[";", "c"]];
const SYNCED_URL = "chrome://browser/content/sidebar/sidebar-syncedtabs.html";

// Lends what chrome hints lend, with a start that records its calls and answers `answer`. The matcher stands in for chrome hints' own, with its shape: the keys held, `done` and `keys` for a whole binding.
// `page_keys`: the page tree's hint keys the lent `sidebar_page_keys` answers, whose start records into `page_calls`.
function with_lent_start(run: ReturnType<typeof setup>, answer = true, page_keys?: string[][], page_calls: Record<string, unknown>[] = []) {
  const calls: Record<string, unknown>[] = [];
  // The token of an event, as the real matcher reads it: a chord or a named key is `<...>`.
  const token_of = (event: { key: string; ctrlKey?: boolean; altKey?: boolean }) => (event.ctrlKey ? `<C-${event.key}>` : event.altKey ? `<A-${event.key}>` : event.key.length > 1 ? `<${event.key}>` : event.key);
  const match_binding = (bindings: string[][], held: string[], event: { key: string; ctrlKey?: boolean; altKey?: boolean }) => {
    const step = (keys: string[]) => {
      const going = bindings.filter((binding) => keys.length <= binding.length && keys.every((key, index) => binding[index] === key));
      if (going.some((binding) => binding.length === keys.length)) return { take: true, held: [], done: true, keys };
      return going.length > 0 ? { take: true, held: keys } : undefined;
    };
    return step([...held, token_of(event)]) ?? (held.length > 0 ? step([token_of(event)]) : undefined) ?? { take: false, held: [] };
  };
  (run.firefox.Services.desertfox_browser_module as { share_page_hints(entry: unknown): void }).share_page_hints({ handles: () => false, start: () => false, match_binding, start_sidebar: (args: Record<string, unknown>) => (calls.push(args), answer), ...(page_keys && { sidebar_page_keys: () => page_keys, start_sidebar_page: (args: Record<string, unknown>) => (page_calls.push(args), answer) }) });
  return calls;
}

test(";c in a panel list starts the lent hints with the whole binding, and gg still works after it", () => {
  const run = setup({ written: state({ chrome_hint_keys: HINT_KEYS }) });
  const calls = with_lent_start(run);
  run.focus(panel_row(run.panel_doc));
  assert.ok(run.press(";").prevented, "the first ; was not held");
  assert.equal(calls.length, 0);
  const second = run.press("c");
  assert.ok(second.prevented);
  assert.equal(calls.length, 1);
  assert.deepEqual([calls[0]!.keys, calls[0]!.window], ["; c", run.win]);
  assert.equal((calls[0]!.event as { isTrusted: boolean }).isTrusted, true);
  run.run_timers();
  assert.deepEqual(run.typed, [], "the binding moved the list");
  run.press("g");
  assert.ok(run.press("g").prevented);
  run.run_timers();
  assert.deepEqual(run.typed, ["Home"], "gg stopped working after a ;c");
  assert.equal(calls.length, 1);
});

// The page tree's `c` and `y` groups would take the second key of `;c` and `;yl`.
const CUSTOMIZE_HINT_TREE = { children: { f: "forward", t: "forward", c: { children: { w: "forward" } }, y: { children: { l: "forward" } } }, line_keys: [] };
function customize_hint_setup(chrome_hint_keys: string[][], page_keys: string[][] = [["f"], [";", "y", "l"], [";", "e"], [";", "g", "g"]]) {
  const run = once_setup({ panel_url: CUSTOMIZE_URL, vertical: true, written: state({ tree: CUSTOMIZE_HINT_TREE, normal_once_keys: ["<A-o>"], chrome_hint_keys }) });
  const page_calls: Record<string, unknown>[] = [];
  const calls = with_lent_start(run, true, page_keys, page_calls);
  const first = make_node(run.panel_doc, "input", { type: "checkbox" });
  const second = make_node(run.panel_doc, "input", { type: "checkbox" });
  run.focus(first);
  const module_pending = () => (run.core as unknown as { module_pending(win: unknown): unknown }).module_pending(run.win);
  return { ...run, first, second, calls, page_calls, module_pending };
}

for (const keys of [[";", "c"], [";", "y", "l"], [";", "e"], [";", "g", "g"]]) {
  const name = keys.join("");
  test(`on the Customize page no key of ${name} is taken, walked or listed, and the key after it is walked again`, () => {
    const run = customize_hint_setup(HINT_KEYS);
    for (const key of keys) {
      assert.equal(run.press(key).prevented, false, `${key} of ${name} was taken`);
      assert.equal(run.held(), undefined, `${key} of ${name} started the walk`);
      assert.equal(run.module_pending(), undefined, `${key} of ${name} was listed`);
    }
    run.run_timers();
    assert.deepEqual([run.calls.length, run.page_calls.length, run.typed], [0, 0, []]);
    assert.ok(run.press("t").prevented, `t was not walked after ${name}`);
  });
}

test("on the Customize page a row key that goes on with a held hint key does not act, and a key off the hint key is dropped", () => {
  const run = customize_hint_setup(HINT_KEYS, [[";", "j"]]);
  run.press(";");
  assert.equal(run.press("j").prevented, false, "the j of ;j was taken");
  assert.equal(run.second.focused, 0, "the j of ;j moved the focus");
  run.press(";");
  assert.equal(run.press("t").prevented, false, "the t after ; was taken");
  assert.equal(run.held(), undefined, "the t after ; was walked");
  assert.ok(run.press("t").prevented, "a t after the dropped pair was not walked");
});

test("on the Customize page a count typed before a hint key is gone once it completes, drops or waits", () => {
  for (const keys of [[";"], [";", "g"], [";", "c"]]) {
    const run = customize_hint_setup(HINT_KEYS, [[";", "g"], [";", "x"]]);
    const third = make_node(run.panel_doc, "input", { type: "checkbox" });
    run.press("3");
    for (const key of keys) run.press(key);
    run.press("j");
    assert.deepEqual([run.second.focused, third.focused], [1, 0], `the 3 before ${keys.join("")} counted j`);
  }
});

test("on the Customize page the auto-repeat of a hint key's keys starts no walk and drops no hint key", () => {
  const last = customize_hint_setup(HINT_KEYS);
  last.press(";");
  last.press("c");
  assert.equal(last.press("c", { repeat: true }).prevented, false, "the held-down c was taken");
  assert.equal(last.held(), undefined, "the held-down c started the walk");
  assert.ok(last.press("c").prevented, "a new c was not walked");

  const middle = customize_hint_setup(HINT_KEYS);
  middle.press(";");
  middle.press("y");
  assert.equal(middle.press("y", { repeat: true }).prevented, false, "the held-down y was taken");
  assert.equal(middle.press("l").prevented, false);
  assert.equal(middle.held(), undefined);

  const row = customize_hint_setup(HINT_KEYS, [[";", "j"]]);
  row.press(";");
  row.press("j");
  row.press("j", { repeat: true });
  assert.equal(row.second.focused, 0, "the held-down j of ;j moved the focus");
  const third = make_node(row.panel_doc, "input", { type: "checkbox" });
  row.press("j");
  row.press("j", { repeat: true });
  assert.deepEqual([row.second.focused, third.focused], [1, 1], "a j held down after ;j stopped repeating");
});

test("a hint key typed in the strip after one on the Customize page starts hints", () => {
  const run = customize_hint_setup(HINT_KEYS);
  run.press(";");
  run.press("c");
  run.focus(run.strip_tabs[0]!);
  assert.ok(run.press(";").prevented);
  run.press("c");
  assert.equal(run.calls.length, 1);
});

test("on the Customize page a g binding starts no hints, and gg still goes to the first control", () => {
  for (const binding of [["g", "B"], ["g"]]) {
    const run = customize_hint_setup([binding]);
    run.focus(run.second);
    run.press("g");
    assert.ok(run.press("g").prevented, `gg was not taken with ${binding.join("")} bound`);
    assert.equal(run.first.focused, 1);
    run.press("g");
    if (binding.length > 1) assert.equal(run.press("B").prevented, false, "the B of gB was taken");
    assert.equal(run.calls.length, 0);
  }
});

test("on the Customize page a hint key starts no hints and is not walked, and the key after one that begins no path is dropped", () => {
  const tree = { children: { f: "forward", t: "forward" }, line_keys: [] };
  const run = once_setup({ panel_url: CUSTOMIZE_URL, written: state({ tree, normal_once_keys: ["<A-o>"], chrome_hint_keys: HINT_KEYS }) });
  const calls = with_lent_start(run, true, [["f"]]);
  const page_calls: unknown[] = [];
  run.focus(make_node(run.panel_doc, "input", { type: "checkbox" }));
  assert.equal(run.press("f").prevented, false, "f was walked on Customize");
  assert.equal(run.press("g").prevented, true);
  assert.equal(run.press(";").prevented, false, ";c was taken on Customize");
  assert.deepEqual([calls.length, page_calls.length], [0, 0]);
  assert.equal(run.press("t").prevented, false, "the t after ; was walked");
  assert.equal(run.held(), undefined, "the t after ; started the walk");
  assert.ok(run.press("t").prevented, "an unbound key that is no hint key stopped falling through");
});

test(";c in the vertical strip starts the lent hints", () => {
  const run = setup({ vertical: true, written: state({ chrome_hint_keys: HINT_KEYS }) });
  const calls = with_lent_start(run);
  run.focus(run.strip_tabs[0]!);
  assert.ok(run.press(";").prevented);
  assert.ok(run.press("c").prevented);
  assert.equal(calls.length, 1);
});

test("a ; typed before the one-shot chord does not join a c typed after the sequence, and ;c works again after it", async () => {
  const run = once_setup({ written: state({ tree: ONCE_TREE, normal_once_keys: ["<A-o>"], chrome_hint_keys: HINT_KEYS }) });
  const calls = with_lent_start(run);
  run.focus(panel_row(run.panel_doc));
  run.press(";");
  assert.ok(run.press("o", { altKey: true }).prevented);
  assert.equal(run.held(), "sidebar_once");
  assert.ok(run.press("Escape").prevented);
  assert.equal(run.held(), undefined);
  run.press("c");
  assert.deepEqual(calls, [], "the ; from before the sequence started hints");
  run.press(";");
  run.press("c");
  assert.equal(calls.length, 1);
});

test("a binding that is not whole, one typed in the search box, a refused start or no lent start leave the keys as they were", () => {
  const half = setup({ written: state({ chrome_hint_keys: HINT_KEYS }) });
  const half_calls = with_lent_start(half);
  half.focus(panel_row(half.panel_doc));
  half.press(";");
  half.press("j");
  half.press("c");
  assert.deepEqual(half_calls, [], "; j c counted as ;c");
  half.run_timers();
  assert.deepEqual(half.typed, ["ArrowDown"]);

  const field = setup({ written: state({ chrome_hint_keys: HINT_KEYS }) });
  const field_calls = with_lent_start(field);
  field.focus(make_node(field.panel_doc, "input", { type: "search" }));
  field.press(";");
  assert.equal(field.press("c").prevented, false);
  assert.deepEqual(field_calls, []);

  const refused = setup({ written: state({ chrome_hint_keys: HINT_KEYS }) });
  const refused_calls = with_lent_start(refused, false);
  refused.focus(panel_row(refused.panel_doc));
  refused.press(";");
  assert.equal(refused.press("c").prevented, false, "a refused start still took the key");
  assert.equal(refused_calls.length, 1);

  const none = setup({ written: state({ chrome_hint_keys: HINT_KEYS }) });
  none.focus(panel_row(none.panel_doc));
  none.press(";");
  assert.equal(none.press("c").prevented, false);

  const unbound = setup();
  const unbound_calls = with_lent_start(unbound);
  unbound.focus(panel_row(unbound.panel_doc));
  unbound.press(";");
  unbound.press("c");
  assert.deepEqual(unbound_calls, []);
});

test("a page hint key goes to the lent page start with a count of 0, a two-key one is held and shown as pending, and ;c still goes to the ;c start", () => {
  const run = setup({ written: state({ chrome_hint_keys: HINT_KEYS }) });
  const page_calls: Record<string, unknown>[] = [];
  const calls = with_lent_start(run, true, [["F"], [";", "y"]], page_calls);
  run.focus(panel_row(run.panel_doc));
  assert.ok(run.press("F").prevented);
  assert.deepEqual(page_calls.map(({ keys, count, window }) => [keys, count, window === run.win]), [["F", 0, true]]);
  assert.ok(run.press(";").prevented, "the first key of ; y reached Firefox");
  assert.deepEqual(pending_of(run), { keys: [";"], source: "sidebar" });
  assert.ok(run.press("y").prevented);
  assert.deepEqual(page_calls.map(({ keys }) => keys), ["F", "; y"]);
  assert.equal(pending_of(run), null);
  run.press(";");
  run.press("c");
  assert.deepEqual([calls.length, page_calls.length], [1, 2]);
});

test("a sidebar row on the first key of a page hint key wins, a later key of a held hint key is the hint's, and a refused page start leaves the key to Firefox", () => {
  const run = setup({ written: state() });
  const page_calls: Record<string, unknown>[] = [];
  with_lent_start(run, true, [["j"]], page_calls);
  run.focus(panel_row(run.panel_doc));
  assert.ok(run.press("j").prevented);
  run.run_timers();
  assert.deepEqual([run.typed, page_calls], [["ArrowDown"], []]);
  const later = setup({ written: state() });
  const later_calls: Record<string, unknown>[] = [];
  with_lent_start(later, true, [[";", "y", "l"], [";", "h"]], later_calls);
  later.focus(panel_row(later.panel_doc));
  assert.ok([";", "y", "l"].every((key) => later.press(key).prevented));
  later.run_timers();
  assert.deepEqual([later.typed, later_calls.map(({ keys }) => keys)], [[], ["; y l"]], "the l of ;yl ran the sidebar's expand");
  assert.ok(later.press(";").prevented);
  assert.ok(later.press("j").prevented, "a key off every path after ; is tried alone");
  later.run_timers();
  assert.deepEqual(later.typed, ["ArrowDown"]);
  const refused = setup({ written: state() });
  const refused_calls: Record<string, unknown>[] = [];
  with_lent_start(refused, false, [["F"]], refused_calls);
  refused.focus(panel_row(refused.panel_doc));
  assert.equal(refused.press("F").prevented, false);
  assert.equal(refused_calls.length, 1);
});

test("a held hint key takes the pane group key as its next key, and e alone still holds the group", () => {
  const run = once_setup({ written: state({ tree: E_TREE }) });
  const page_calls: Record<string, unknown>[] = [];
  with_lent_start(run, true, [[";", "e"]], page_calls);
  run.focus(panel_row(run.panel_doc));
  assert.ok(run.press(";").prevented);
  assert.ok(run.press("e").prevented);
  assert.equal(run.held(), undefined, "the e of ;e started the pane group");
  assert.deepEqual(page_calls.map(({ keys }) => keys), ["; e"]);
  assert.ok(run.press("e").prevented);
  assert.equal(run.held(), "sidebar_once");
  run.press("Escape");
});

test("a refused start on the last key of a held hint key takes the key and runs no sidebar row", () => {
  const run = setup({ written: state() });
  const page_calls: Record<string, unknown>[] = [];
  with_lent_start(run, false, [[";", "y", "l"]], page_calls);
  run.focus(panel_row(run.panel_doc));
  assert.ok([";", "y", "l"].every((key) => run.press(key).prevented));
  run.run_timers();
  assert.deepEqual([run.typed, page_calls.length], [[], 1], "the l of a refused ;yl expanded the row");
});

test("the keys work in the synced tabs panel, old and new", () => {
  for (const panel_url of [SYNCED_URL, "chrome://browser/content/syncedtabs/sidebar.html"]) {
    const { panel_doc, focus, press, typed, run_timers } = setup({ panel_url });
    focus(panel_row(panel_doc));
    assert.ok(press("j").prevented, panel_url);
    run_timers();
    assert.deepEqual(typed, ["ArrowDown"]);
  }
});

test("the which-key root list shows at once after <A-o> and closes on the first key, and a prefix shows as the walk's pending keys", () => {
  const { firefox, win, panel_doc, focus, press } = once_setup({ written: chord_state() });
  const core = firefox.Services.desertfox_browser_module as { watch_root_list(fn: (win: unknown, shown: boolean) => void): void; module_pending(win: unknown): unknown };
  const told: boolean[] = [];
  core.watch_root_list((at, shown) => at === win && told.push(shown));
  focus(panel_row(panel_doc));
  press("o", alt_o);
  assert.deepEqual(told, [true]);
  press("g");
  assert.deepEqual(told, [true, false]);
  assert.deepEqual(plain(core.module_pending(win)), { keys: ["g"] });
  press("Escape");
  assert.equal(core.module_pending(win), undefined);
  // An arm that ends with no key closes the list too.
  press("o", alt_o);
  press("Escape");
  assert.deepEqual(told, [true, false, true, false]);
});

test("e shows no root list: the group's keys are the walk's pending keys from the start", () => {
  const { firefox, win, panel_doc, focus, press } = once_setup({ written: state({ tree: E_TREE }) });
  const core = firefox.Services.desertfox_browser_module as { watch_root_list(fn: (win: unknown, shown: boolean) => void): void; module_pending(win: unknown): unknown };
  const told: boolean[] = [];
  core.watch_root_list((at, shown) => at === win && told.push(shown));
  focus(panel_row(panel_doc));
  press("e");
  assert.deepEqual([told, plain(core.module_pending(win))], [[], { keys: ["e"] }]);
});

test("e<Space> holds the group open, so each key runs and the hold goes on until Space ends it", async () => {
  const { panel_doc, focus, press, runs, held, scrolls } = once_setup({ written: state({ tree: E_TREE }) });
  focus(panel_row(panel_doc));
  for (const key of ["e", " ", "S", "S"]) assert.ok(press(key, {}).prevented, key);
  assert.equal(held(), "sidebar_once");
  press("H", { shiftKey: true });
  assert.deepEqual([runs(), scrolls().map(({ id }) => id)], [[{ keys: "e H", count: 0 }], ["scroll.to", "scroll.to"]]);
  assert.ok(press(" ").prevented);
  assert.equal(held(), undefined);
});

test("in the sidebar's search box a key that binds nothing after the chord is eaten and never sent, and the request alone arms nothing there", async () => {
  const { panel_doc, focus, press, arm, runs, held } = once_setup({ written: chord_state() });
  const search = make_node(panel_doc, "input", { type: "search" });
  focus(search);
  assert.equal((await arm())?.ok, false);
  assert.equal(held(), undefined);
  assert.ok(press("o", alt_o).prevented);
  assert.ok(press("p").prevented);
  assert.equal(held(), undefined);
  assert.deepEqual(runs(), []);
  // A bound key still runs.
  press("o", alt_o);
  press("g");
  press("t");
  assert.deepEqual(runs(), [{ keys: "g t", count: 0 }]);
});

test("keys typed after a line key go to the line's text once: the opener of the panel, or the extension's held_keys.take", async () => {
  const { firefox, win, panel_doc, focus, press, write, answer_runs } = once_setup({ one_window_object: true, written: chord_state() });
  const core = firefox.Services.desertfox_browser_module as { claim_line_keys(win: unknown): { take(): string[] } };
  focus(panel_row(panel_doc));
  press("o", alt_o);
  press(":");
  for (const key of ["b", "d", "Backspace", "e"]) assert.ok(press(key).prevented, key);
  assert.deepEqual(plain(core.claim_line_keys(win).take()), ["b", "d", "<Backspace>", "e"]);
  assert.deepEqual(plain(core.claim_line_keys(win).take()), [], "the keys were given twice");
  answer_runs();
  await settle();
  press("o", alt_o);
  press(":");
  press("x");
  write({ id: "h0", kind: "held_keys.take", args: {} });
  await settle();
  const from_module = plain(firefox.read_holder(BROWSER_MODULE_FROM_MODULE_STORAGE_KEY)) as { reply_to?: string; ok?: boolean; value?: string }[];
  assert.deepEqual(from_module.find((message) => message.reply_to === "h0"), { v: 1, reply_to: "h0", ok: true, value: "x" });
});

test("the answer of held_keys.take leaves the module's list once the extension took its request back", async () => {
  const { firefox, panel_doc, focus, press, write, answer_runs } = once_setup({ one_window_object: true, written: chord_state() });
  focus(panel_row(panel_doc));
  press("o", alt_o);
  press(":");
  answer_runs();
  await settle();
  press("o", alt_o);
  press(":");
  press("x");
  write({ id: "h0", kind: "held_keys.take", args: {} });
  await settle();
  const stored = () => JSON.stringify(firefox.read_holder(BROWSER_MODULE_FROM_MODULE_STORAGE_KEY));
  assert.ok(stored().includes('"value":"x"'), "the answer is in the list while its request is");
  firefox.extension_writes(BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY, []);
  assert.equal(stored().includes('"value":"x"'), false);
});

test("on an about: page with site rules the walk reads the tree of its address, and an off page arms nothing", () => {
  const page_tree = { children: { Q: "forward" } };
  const ruled = once_setup({ written: chord_state({ address_trees: [{ sites: ["about:config"], tree: page_tree }] }) });
  (ruled.page as unknown as { currentURI: { spec: string } }).currentURI = { spec: "about:config" };
  ruled.focus(panel_row(ruled.panel_doc));
  ruled.press("o", alt_o);
  ruled.press("Q", { shiftKey: true });
  assert.deepEqual(ruled.runs(), [{ keys: "Q", count: 0 }]);
  const off = once_setup({ written: chord_state({ address_trees: [{ sites: ["about:config"], tree: { children: {} }, off: true }] }) });
  (off.page as unknown as { currentURI: { spec: string } }).currentURI = { spec: "about:config" };
  off.focus(panel_row(off.panel_doc));
  assert.equal(off.press("o", alt_o).prevented, false);
  assert.equal(off.held(), undefined);
});

test("a tab switch ends the sequence, but not while the line opens", async () => {
  const { panel_doc, focus, press, held, strip_events, answer_runs } = once_setup({ written: chord_state() });
  focus(panel_row(panel_doc));
  press("o", alt_o);
  press("g");
  strip_events.fire("TabSelect", key_event("TabSelect"));
  assert.equal(held(), undefined);
  press("o", alt_o);
  press(":");
  strip_events.fire("TabSelect", key_event("TabSelect"));
  assert.equal(held(), "sidebar_once");
  answer_runs();
  await settle();
  assert.equal(held(), undefined);
});

test("a reply after a cancel or under a newer sequence brings no focus back, and one after the leaf does", async () => {
  const { page, panel_doc, focus, press, answer_runs, run_timers } = once_setup({ written: chord_state() });
  const row = panel_row(panel_doc);
  focus(row);
  press("o", alt_o);
  press("g");
  press("t");
  focus(page);
  focus(row);
  press("o", alt_o);
  focus(page);
  answer_runs();
  await settle();
  run_timers();
  assert.equal(row.focused, 0, "a reply under a newer sequence took the focus back");
  const done = once_setup({ written: chord_state() });
  const done_row = panel_row(done.panel_doc);
  done.focus(done_row);
  done.press("o", alt_o);
  done.press("g");
  done.press("t");
  done.focus(done.page);
  done.answer_runs();
  await settle();
  done.run_timers();
  assert.equal(done_row.focused, 1);
});

test("a forwarded leaf inside a Space hold that the user then cancels brings no focus back with its late reply", async () => {
  const { page, panel_doc, focus, press, answer_runs, run_timers, runs } = once_setup({ written: state({ tree: E_TREE }) });
  const row = panel_row(panel_doc);
  focus(row);
  for (const key of ["e", " ", "H"]) press(key, { shiftKey: key === "H" });
  assert.deepEqual(runs(), [{ keys: "e H", count: 0 }]);
  press("Escape");
  focus(page);
  answer_runs();
  await settle();
  run_timers();
  assert.equal(row.focused, 0);
});

test("held_keys.take moves no focus when the focus already left the sidebar place or the module's line panel is open", async () => {
  const left = once_setup({ written: chord_state() });
  left.focus(panel_row(left.panel_doc));
  left.press("o", alt_o);
  left.press(":");
  left.focus(make_node(left.main_doc, "toolbarbutton"));
  left.write({ id: "h2", kind: "held_keys.take", args: {} });
  await settle();
  assert.equal(left.page.focused, 0, "the focus moved after it left the sidebar");
  const panel = once_setup({ written: chord_state() });
  panel.focus(panel_row(panel.panel_doc));
  panel.press("o", alt_o);
  panel.press(":");
  panel.main_doc.getElementById = (id: string) => (id === "desertfox-cmdline-panel" ? { state: "showing" } : null);
  panel.write({ id: "h3", kind: "held_keys.take", args: {} });
  await settle();
  assert.equal(panel.page.focused, 0, "the focus moved while the line panel opened");
});

test("after a line key a reset ends the wait at the next key, and the extension's held_keys.take ends the hold and moves the window's focus to the page line", async () => {
  const reset = once_setup({ one_window_object: true, written: chord_state() });
  reset.focus(panel_row(reset.panel_doc));
  reset.press("o", alt_o);
  reset.press(":");
  reset.firefox.write_state(chord_state({ tree: { ...ONCE_TREE, children: { ...ONCE_TREE.children, q: "forward" } } }));
  reset.press("x");
  assert.equal(reset.held(), undefined, "the sidebar kept eating keys after the reset");
  const { page, panel_doc, focus, press, write, held } = once_setup({ one_window_object: true, written: chord_state() });
  focus(panel_row(panel_doc));
  press("o", alt_o);
  press(":");
  press("a");
  write({ id: "h1", kind: "held_keys.take", args: {} });
  await settle();
  assert.equal(held(), undefined, "the hold outlived the take");
  assert.equal(page.focused, 1, "the line in the page did not get the window's focus");
});

// ---- The tab range in the vertical strip, `v`.

const RANGE_KEYS = [
  { keys: ["<Escape>"], kind: "end" },
  { keys: ["G"], kind: "move" },
  { keys: ["d"], kind: "act" },
  { keys: ["g", "a"], kind: "act" },
  { keys: ["g", "g"], kind: "move" },
  { keys: ["j"], kind: "move" },
  { keys: ["k"], kind: "move" },
  { keys: ["p"], kind: "act" },
];
const range_state = (patch: Record<string, unknown> = {}) => state({ sidebar_keys: [...SIDEBAR_KEYS, { keys: ["v"], id: "sidebar.visual" }], tab_range_keys: RANGE_KEYS, ...patch });

function range_setup(options: Parameters<typeof setup>[0] = {}) {
  const env = setup({ vertical: true, written: range_state(), ...options });
  const from_module = () => plain(env.firefox.read_holder(BROWSER_MODULE_FROM_MODULE_STORAGE_KEY) ?? []) as { id?: string; kind?: string; args?: Record<string, unknown> }[];
  const write = (message: Record<string, unknown>) => {
    const list = (plain(env.firefox.read_holder(BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY) ?? []) as unknown[]).slice(-10);
    env.firefox.extension_writes(BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY, [...list, { v: 1, sent_at: Date.now(), ...message }]);
  };
  const is_range = (message: { kind?: string }) => message.kind === "tab_range.start" || message.kind === "tab_range.key";
  const runs = () => from_module().filter(is_range).map((message) => message.args);
  const kinds = () => from_module().filter(is_range).map((message) => message.kind);
  // The extension's answer to the newest range request. `value` says whether its range goes on.
  const answer = async (ok: boolean, value?: "on" | "off" | "dropped") => {
    write({ reply_to: from_module().filter(is_range).at(-1)!.id, ok, ...(ok ? {} : { error: "refused" }), ...(value && { value }) });
    await settle();
  };
  // The strip has the focus on its first tab, and the strip's own focus sits on `item`.
  const in_strip = (item: FakeNode) => {
    env.win.gBrowser.selectedTab = env.strip_tabs[0];
    env.focus(env.strip_tabs[0]!);
    env.tab_container.ariaFocusedItem = item;
  };
  const start = async (item = env.strip_tabs[2]!) => {
    in_strip(item);
    assert.ok(env.press("v").prevented, "v was not taken");
    await settle();
  };
  return { ...env, runs, kinds, answer, in_strip, start };
}

test("v in the strip makes the focused tab the active one, starts the range there, and j, gg, k and G go to the extension while the strip's focus stays", async () => {
  const { win, strip_tabs, tab_container, press, runs, kinds, start } = range_setup();
  await start();
  assert.equal(win.gBrowser.selectedTab, strip_tabs[2]);
  assert.equal(strip_tabs[2]!.focused, 1, "the tab took no focus before the switch, so Firefox would take it from the strip");
  for (const key of ["j", "g", "g", "k", "G"]) assert.ok(press(key).prevented, `${key} was not taken`);
  await settle();
  assert.deepEqual(runs(), [{ keys: "v" }, { keys: "j" }, { keys: "g g" }, { keys: "k" }, { keys: "G" }]);
  assert.deepEqual(kinds(), ["tab_range.start", "tab_range.key", "tab_range.key", "tab_range.key", "tab_range.key"]);
  assert.equal(tab_container.ariaFocusedItem, strip_tabs[2], "a range key moved the strip's focus");
});

test("an action ends the range once the extension says so, a refused one keeps it, and a key after the range ended drops it", async () => {
  const { strip_tabs, label, tab_container, press, runs, answer, start } = range_setup();
  await start();
  press("p");
  await settle();
  await answer(true, "off");
  tab_container.ariaFocusedItem = strip_tabs[0]!;
  press("j");
  assert.equal(tab_container.ariaFocusedItem, label, "j after the action did not move the strip's focus");
  await start();
  press("g");
  press("a");
  await settle();
  await answer(false);
  press("j");
  await settle();
  // A refused action kept the range, and the extension now says this j came once it was over.
  await answer(true, "off");
  tab_container.ariaFocusedItem = strip_tabs[0]!;
  press("j");
  assert.equal(tab_container.ariaFocusedItem, label, "j after the range ended did not move the strip's focus");
  await settle();
  assert.deepEqual(runs().map((args) => args?.["keys"]), ["v", "p", "v", "g a", "j"]);
});

test("Escape ends the range at once, and a key off the table ends it with the table's end and goes on as a sidebar key", async () => {
  const { strip_tabs, label, tab_container, all_tabs_panel, press, runs, start } = range_setup();
  await start();
  assert.ok(press("Escape").prevented);
  tab_container.ariaFocusedItem = strip_tabs[0]!;
  press("j");
  assert.equal(tab_container.ariaFocusedItem, label);
  await start();
  assert.ok(press("/").prevented, "/ did not run as a sidebar key");
  await settle();
  assert.deepEqual(runs().map((args) => args?.["keys"]), ["v", "<Escape>", "v", "<Escape>"]);
});

test("a refused start, a tab switch, a focus move out of the strip and a new DesertFox each end the range", async () => {
  const ends = async (end: (env: ReturnType<typeof range_setup>) => Promise<void> | void, why: string) => {
    const env = range_setup();
    await env.start();
    await end(env);
    env.in_strip(env.strip_tabs[0]!);
    env.press("j");
    assert.equal(env.tab_container.ariaFocusedItem, env.label, `j did not move the strip's focus after ${why}`);
    return env.runs().map((args) => args?.["keys"]);
  };
  assert.deepEqual(await ends((env) => env.answer(false), "a refused start"), ["v"]);
  assert.deepEqual(await ends((env) => env.strip_events.fire("TabSelect", key_event("TabSelect")), "a tab switch"), ["v"]);
  assert.deepEqual(
    await ends(async (env) => {
      env.focus(env.page);
      await settle();
    }, "a focus move"),
    ["v", "<Escape>"],
  );
  // A new DesertFox has a message list of its own, so only the j matters there.
  await ends((env) => {
    env.firefox.start_extension();
    env.firefox.write_state(range_state());
  }, "a new DesertFox");
});

test("<A-o> inside a range ends it with the table's end and keeps the hold, so a later strip key no longer drives the range", async () => {
  const env = range_setup({ written: range_state({ tree: ONCE_TREE, normal_once_keys: ["<A-o>"] }) });
  await env.start();
  assert.ok(env.press("o", { altKey: true }).prevented);
  const core = env.firefox.Services.desertfox_browser_module as { keys_held_by(win: unknown): unknown };
  assert.equal(core.keys_held_by(env.win), "sidebar_once");
  env.press("Escape");
  env.in_strip(env.strip_tabs[0]!);
  env.press("j");
  assert.equal(env.tab_container.ariaFocusedItem, env.label, "j after the chord still went to the range");
  await settle();
  assert.deepEqual(env.runs().map((args) => args?.["keys"]), ["v", "<Escape>"]);
});

test("v takes nothing in a panel, on a group label or without a range table, and nothing reaches the extension", async () => {
  const panel = range_setup();
  panel.focus(panel_row(panel.panel_doc));
  assert.equal(panel.press("v").prevented, false, "v was taken in a panel");
  const on_label = range_setup();
  on_label.in_strip(on_label.label);
  assert.equal(on_label.press("v").prevented, false, "v was taken on a group label");
  const no_table = range_setup({ written: range_state({ tab_range_keys: undefined }) });
  no_table.in_strip(no_table.strip_tabs[2]!);
  assert.equal(no_table.press("v").prevented, false, "v was taken without a range table");
  assert.equal(no_table.win.gBrowser.selectedTab, no_table.strip_tabs[0]);
  await settle();
  assert.deepEqual([panel.runs(), on_label.runs(), no_table.runs()], [[], [], []]);
});

// `g a` opens the command line.
const LINE_RANGE_KEYS = RANGE_KEYS.map((row) => (row.keys.join(" ") === "g a" ? { ...row, line: true } : row));
const held_for_line = (env: { firefox: ReturnType<typeof setup>["firefox"]; own_window: () => unknown }) => plain((env.firefox.Services.desertfox_browser_module as { claim_line_keys(win: unknown): { take(): string[] } }).claim_line_keys(env.own_window()).take());

test("the keys typed behind a range key that opens the line go to the line and run nothing in the strip, on a range and on a selection, and its repeats are dropped", async () => {
  const range = range_setup({ one_window_object: true, written: range_state({ tab_range_keys: LINE_RANGE_KEYS }) });
  await range.start();
  const selection = selection_setup({ one_window_object: true, written: range_state({ sidebar_keys: [...SELECT_ROWS, { keys: ["v"], id: "sidebar.visual" }], tab_range_keys: LINE_RANGE_KEYS }) });
  selection.at("t1", "t3");
  selection.press("Space");
  for (const [what, env] of Object.entries({ range, selection })) {
    const focused = env.tab_container.ariaFocusedItem;
    env.press("g");
    env.press("a");
    assert.ok(env.press("a", { repeat: true }).prevented, what);
    for (const key of ["a", "d", "j", "x", ":", "Space", "J", "v"]) assert.ok(env.press(key).prevented, `${what}: ${key}`);
    await settle();
    assert.deepEqual(env.runs(), [{ keys: "v" }, { keys: "g a" }], what);
    assert.deepEqual([env.removed, env.tab_container.ariaFocusedItem === focused], [[], true], what);
    assert.deepEqual(held_for_line(env), ["a", "d", "j", "x", ":", "<Space>", "J", "v"], what);
  }
});

test("a range key that opens no line holds nothing, and any reply to one that does gives the strip its keys back", async () => {
  const env = range_setup({ one_window_object: true, written: range_state({ tab_range_keys: LINE_RANGE_KEYS }) });
  await env.start();
  env.press("p");
  await settle();
  env.press("j");
  await settle();
  assert.deepEqual(env.runs(), [{ keys: "v" }, { keys: "p" }, { keys: "j" }]);
  for (const [ok, next] of [[false, "the refused line key kept the range"], [true, "the range went on"]] as const) {
    env.press("g");
    env.press("a");
    env.press("d");
    await settle();
    await env.answer(ok, ok ? "on" : undefined);
    const before = env.runs().length;
    env.press("k");
    await settle();
    assert.deepEqual(env.runs().slice(before - 1), [{ keys: "g a" }, { keys: "k" }], next);
  }
});

test("Escape behind a range key that opens the line cancels the line and leaves the range to the reply", async () => {
  const env = range_setup({ one_window_object: true, written: range_state({ tab_range_keys: LINE_RANGE_KEYS }) });
  await env.start();
  env.press("g");
  env.press("a");
  assert.ok(env.press("Escape").prevented);
  await settle();
  assert.deepEqual(env.runs(), [{ keys: "v" }, { keys: "g a" }], "Escape went out as the range's end");
  assert.equal((env.firefox.Services.desertfox_browser_module as { take_cancelled_line(win: unknown): boolean }).take_cancelled_line(env.own_window()), true);
  await env.answer(true, "off");
  assert.equal(env.page.focused, 0);
});

test("the core's range table takes what tab_range_keys_of takes, and names its first end row", () => {
  for (const table of [RANGE_KEYS, "j", [{ keys: ["j"], kind: "jump" }], [{ keys: ["g"], kind: "move" }, { keys: ["g", "g"], kind: "move" }], [{ keys: ["j"], kind: "move" }, { keys: ["j"], kind: "end" }]]) {
    const { firefox, win } = setup({ written: range_state({ tab_range_keys: table }) });
    const core = firefox.Services.desertfox_browser_module as { tab_range_row(win: unknown, keys: string[]): { kind?: string } | undefined };
    const rows = tab_range_keys_of(table);
    assert.equal(core.tab_range_row(win, ["j"])?.kind, rows?.find((row) => row.keys.join(" ") === "j")?.kind, JSON.stringify(table));
  }
  const { firefox, win } = setup({ written: range_state() });
  const core = firefox.Services.desertfox_browser_module as { tab_range_row(win: unknown, keys: string[]): unknown; tab_range_end(win: unknown): unknown };
  assert.deepEqual(plain(core.tab_range_row(win, ["g"])), { prefix: true });
  const marked = setup({ written: range_state({ tab_range_keys: [{ keys: ["a"], kind: "act", line: true }, { keys: ["b"], kind: "act", line: 1 }] }) });
  const marked_core = marked.firefox.Services.desertfox_browser_module as { tab_range_row(win: unknown, keys: string[]): unknown };
  assert.deepEqual(["a", "b"].map((key) => plain(marked_core.tab_range_row(marked.win, [key]))), [{ kind: "act", line: true }, { kind: "act" }]);
  assert.deepEqual(plain(core.tab_range_end(win)), ["<Escape>"]);
  const off = setup({ written: range_state({ enabled: false }) });
  assert.equal((off.firefox.Services.desertfox_browser_module as { tab_range_end(win: unknown): unknown }).tab_range_end(off.win), undefined);
});

// ---- The half-typed keys the sidebar tells the core, which the which-key panel reads through module_pending.

type PendingCore = { module_pending(win: unknown): unknown };
const pending_of = (env: { firefox: ReturnType<typeof setup>["firefox"]; win: unknown }) => plain((env.firefox.Services.desertfox_browser_module as PendingCore).module_pending(env.win) ?? null);

test("a held g goes to the core as the sidebar's keys, and Escape, a completed or failed key, a focus move, the window going to the back, a tab switch and the window closing clear it", () => {
  const ends: [string, (env: ReturnType<typeof setup>) => void][] = [
    ["Escape", (env) => env.press("Escape")],
    ["gg", (env) => env.press("g")],
    ["a key that binds nothing", (env) => env.press("x")],
    ["a row of one key", (env) => env.press("j")],
    ["a focus move", (env) => env.focus(env.page)],
    ["the window going to the back", (env) => env.own.fire("deactivate", key_event("deactivate"))],
    ["a tab switch", (env) => env.strip_events.fire("TabSelect", key_event("TabSelect"))],
    ["the window closing", (env) => env.own.fire("unload", key_event("unload"))],
  ];
  for (const [why, end] of ends) {
    const env = setup();
    env.focus(panel_row(env.panel_doc));
    env.press("g");
    assert.deepEqual(pending_of(env), { keys: ["g"], source: "sidebar" }, why);
    end(env);
    assert.equal(pending_of(env), null, why);
  }
});

test("the keys of a hint.browser binding go to the core as they are held, and a started binding clears them", () => {
  const run = setup({ written: state({ chrome_hint_keys: [["g", "x", "B"]] }) });
  const calls = with_lent_start(run);
  run.focus(panel_row(run.panel_doc));
  run.press("g");
  assert.deepEqual(pending_of(run), { keys: ["g"], source: "sidebar" });
  run.press("x");
  assert.deepEqual(pending_of(run), { keys: ["g", "x"], source: "sidebar" });
  run.press("B");
  assert.equal(calls.length, 1);
  assert.equal(pending_of(run), null);
});

test("no keys go to the core from the search box, and a g held before <A-o> gives way to the walk", () => {
  const field = setup();
  field.focus(make_node(field.panel_doc, "input", { type: "search" }));
  field.press("g");
  assert.equal(pending_of(field), null);

  const once = once_setup({ written: chord_state() });
  once.focus(panel_row(once.panel_doc));
  once.press("g");
  once.press("o", alt_o);
  assert.equal(pending_of(once), null, "the sidebar's g showed under the root list");
  once.press("g");
  assert.deepEqual(pending_of(once), { keys: ["g"] }, "the walk's own g");
  once.press("Escape");
  assert.equal(pending_of(once), null);
});

test("a range prefix goes to the core as the range's keys, and its second key, Escape, a reply that ends the range or a tab switch clear it", async () => {
  const ends: [string, (env: ReturnType<typeof range_setup>) => unknown][] = [
    ["ga", (env) => env.press("a")],
    ["Escape", (env) => env.press("Escape")],
    ["a tab switch", (env) => env.strip_events.fire("TabSelect", key_event("TabSelect"))],
    ["a focus move", (env) => env.focus(env.page)],
    ["a reply that ends the range", (env) => env.answer(true, "off")],
  ];
  for (const [why, end] of ends) {
    const env = range_setup();
    await env.start();
    if (why === "a reply that ends the range") {
      env.press("p");
      await settle();
    }
    env.press("g");
    assert.deepEqual(pending_of(env), { keys: ["g"], source: "range" }, why);
    await end(env);
    assert.equal(pending_of(env), null, why);
  }
});

test("a key a range prefix does not bind is spent: gd sends nothing and the range goes on, and Escape after g drops only the g", async () => {
  const env = range_setup();
  await env.start();
  env.press("g");
  assert.ok(env.press("d").prevented, "d after g reached the sidebar");
  assert.equal(pending_of(env), null, "the g stayed in the which-key panel");
  env.press("j");
  env.press("g");
  assert.ok(env.press("Escape").prevented);
  assert.equal(pending_of(env), null);
  env.press("k");
  await settle();
  assert.deepEqual(env.runs(), [{ keys: "v" }, { keys: "j" }, { keys: "k" }], "a stray key ran alone, or Escape ended the range");
  env.press("g");
  env.press("a");
  await settle();
  assert.deepEqual(env.runs().at(-1), { keys: "g a" });
});

test("in a range the auto-repeat of a spent key or of a pending first key does nothing, and a held j still moves", async () => {
  const env = range_setup();
  await env.start();
  env.press("g");
  for (let again = 0; again < 3; again++) env.press("g", { repeat: true });
  assert.deepEqual(pending_of(env), { keys: ["g"], source: "range" }, "the repeat of g dropped or finished the prefix");
  env.press("d");
  for (let again = 0; again < 3; again++) assert.ok(env.press("d", { repeat: true }).prevented);
  env.press("g");
  env.press("Escape");
  env.press("Escape", { repeat: true });
  env.press("j");
  for (let again = 0; again < 2; again++) env.press("j", { repeat: true });
  await settle();
  assert.deepEqual(env.runs(), [{ keys: "v" }, { keys: "j" }, { keys: "j" }, { keys: "j" }], "a held key ran, ended the range or stopped moving");
});

// The insert table's rows in a panel's text field, as in a field on a page. <C-r> has a row and the box still leaves it to Firefox.
const INSERT_ROWS = [
  { key: "<C-r>", id: "register.paste" },
  { key: "<A-?>", id: "help.whichkey" },
  { key: "<C-[>", id: "mode.escape" },
];

function field_setup(options: { written?: unknown; draws?: boolean } = {}) {
  const draws = options.draws ?? true;
  const env = setup({ written: state({ insert_keys: INSERT_ROWS }), ...options });
  const make_field = () => make_node(env.panel_doc, "input", { type: "search" });
  const sent = () => (plain(env.firefox.read_holder(BROWSER_MODULE_FROM_MODULE_STORAGE_KEY) ?? []) as unknown[]).length;
  const core = env.firefox.Services.desertfox_browser_module as { watch_root_list(fn: (win: unknown, shown: boolean) => void): () => void };
  const shown: boolean[] = [];
  core.watch_root_list((_win, is_shown) => (shown.push(is_shown), draws));
  return { ...env, make_field, sent, shown };
}

test("<C-r> in a panel's search box is left to Firefox, and nothing goes to the extension", () => {
  const world = field_setup();
  world.focus(world.make_field());
  assert.equal(world.press("r", { ctrlKey: true }).prevented, false);
  assert.equal(world.press("a").prevented, false);
  assert.equal(world.sent(), 0);
});

test("<A-?> and the remapped Escape are left alone with no insert table, outside a field, in the strip and in the page", () => {
  const none = field_setup({ written: state() });
  none.focus(none.make_field());
  assert.equal(none.press("?", { altKey: true }).prevented, false);
  const outside = field_setup();
  outside.focus(panel_row(outside.panel_doc));
  assert.equal(outside.press("?", { altKey: true }).prevented, false);
  outside.focus(outside.page);
  assert.equal(outside.press("?", { altKey: true }).prevented, false);
  assert.deepEqual([none.shown, outside.shown], [[], []]);
});

test("<A-?> in a panel's search box shows the root list, and stays Firefox's when nothing draws it", () => {
  const world = field_setup();
  world.focus(world.make_field());
  assert.ok(world.press("?", { altKey: true }).prevented);
  assert.deepEqual(world.shown, [true]);
  const bare = field_setup({ draws: false });
  bare.focus(bare.make_field());
  assert.equal(bare.press("?", { altKey: true }).prevented, false);
});

test("the Escape the user remapped leaves the search box for the list, and <A-Escape> stays unbound there", () => {
  const world = field_setup();
  const row = panel_row(world.panel_doc);
  world.focus(world.make_field());
  assert.equal(world.press("Escape", { altKey: true }).prevented, false, "<A-Escape> was taken");
  assert.equal(row.focused, 0);
  assert.ok(world.press("[", { ctrlKey: true }).prevented);
  assert.equal(row.focused, 1);
});

test("the Alt keyup after <A-?> in the search box stops too, so Firefox opens no menu bar, and with no list drawn it passes", () => {
  const alt_up = (world: ReturnType<typeof field_setup>) => {
    const event = key_event("Alt");
    world.root.fire("keyup", event);
    return event.prevented;
  };
  const world = field_setup();
  world.focus(world.make_field());
  assert.equal(alt_up(world), false, "a lone Alt keyup stopped");
  world.press("?", { altKey: true });
  assert.equal(alt_up(world), true);
  const bare = field_setup({ draws: false });
  bare.focus(bare.make_field());
  bare.press("?", { altKey: true });
  assert.equal(alt_up(bare), false, "the Alt keyup stopped though Firefox kept the key");
});

test("a key the sidebar takes while the root list is up hides the list, because the window never hears it", () => {
  const world = field_setup();
  world.focus(world.make_field());
  world.press("?", { altKey: true });
  assert.ok(world.press("[", { ctrlKey: true }).prevented);
  assert.deepEqual(world.shown, [true, false]);
});

test("a g held before the extension's ask arms <A-o> leaves the core, so no sidebar panel shows under the hold", async () => {
  const env = once_setup();
  env.focus(panel_row(env.panel_doc));
  env.press("g");
  assert.deepEqual(pending_of(env), { keys: ["g"], source: "sidebar" });
  assert.equal((await env.arm())?.ok, true);
  assert.equal(env.held(), "sidebar_once");
  assert.equal(pending_of(env), null);
});

// ---- The fall-through: a key no sidebar row binds runs as on a locked page, through the walk of `<A-o>`.

const FALL_TREE = {
  children: {
    j: { native: "scroll.lines", args: { count: 10 }, count_rule: "repeat" },
    J: { native: "tab.next", args: {} },
    "<C-d>": { native: "scroll.pages", args: { fraction: 0.5, count: 1 } },
    t: "forward",
    ":": "forward",
    y: { children: { y: "forward" } },
    g: { children: { g: { native: "scroll.to", args: { percent: 0, axis: "y" } }, t: "forward", T: "forward", V: { native: "mode.caret", args: {} } } },
    i: { native: "mode.insert", args: {} },
    V: { native: "mode.visual", args: { line: 1 } },
    "<C-v>": { native: "mode.pass_next", args: {} },
  },
  line_keys: [":"],
};

function fall_setup(options: Parameters<typeof setup>[0] = {}) {
  const env = once_setup({ written: state({ tree: FALL_TREE }), ...options });
  const advanced: number[] = [];
  // As in Firefox, the switch fires TabSelect inside the leaf, and the event bubbles from the strip to the window.
  Object.assign(env.tab_container, { advanceSelectedTab: (step: number) => (advanced.push(step), env.strip_events.fire("TabSelect", key_event("TabSelect")), env.own.fire("TabSelect", key_event("TabSelect"))) });
  const core = env.firefox.Services.desertfox_browser_module as { watch_root_list(fn: (win: unknown, shown: boolean) => void): void };
  const told: boolean[] = [];
  core.watch_root_list((at, shown) => at === env.win && told.push(shown));
  return { ...env, advanced, told };
}

test("a key no sidebar row binds runs its native leaf on the selected tab, the focus stays and the next key is the sidebar's again", () => {
  const { page, panel_doc, focus, press, advanced, scrolls, held, typed, run_timers } = fall_setup();
  const row = panel_row(panel_doc);
  focus(row);
  assert.ok(press("J").prevented);
  assert.equal(held(), undefined, "the hold outlived the leaf");
  // Firefox's tab switch takes the focus from the sidebar, and the walk brings it back: its own switch does not cancel it.
  focus(page);
  run_timers();
  assert.equal(row.focused, 1);
  focus(row);
  assert.ok(press("d", { ctrlKey: true }).prevented);
  assert.deepEqual([advanced, scrolls().map(({ id }) => id)], [[1], ["scroll.pages"]]);
  // j is the sidebar table's, though the tree binds it too.
  press("j");
  run_timers();
  assert.deepEqual([typed, scrolls().length], [["ArrowDown"], 1]);
});

const LIST_TREE = { children: { ...FALL_TREE.children, "<A-?>": { native: "help.whichkey", args: {} }, ",": { children: { "?": { native: "help.whichkey", args: {} } } } } };
// The root list calls, in order: the list asked for, or false for a hide. `draws` names the lists the state holds.
function watch_lists(env: { firefox: ReturnType<typeof fall_setup>["firefox"] }, draws: (which: string | undefined) => boolean = () => true) {
  const lists: unknown[] = [];
  const core = env.firefox.Services.desertfox_browser_module as { watch_root_list(fn: (win: unknown, shown: boolean, which?: string) => boolean): void };
  core.watch_root_list((_win, shown, which) => (lists.push(shown ? (which ?? "normal") : false), draws(which)));
  return lists;
}

test("the key of help.whichkey in a panel shows the sidebar's list, takes the Alt keyup too, and the next key hides it and still runs", () => {
  const env = fall_setup({ written: state({ tree: LIST_TREE }) });
  const lists = watch_lists(env);
  env.focus(panel_row(env.panel_doc));
  const event = env.press("?", { altKey: true });
  assert.ok(event.prevented && event.stopped);
  assert.deepEqual([lists, env.held()], [["keymap:sidebar"], undefined], "the key started a walk");
  const up = key_event("Alt");
  env.root.fire("keyup", up);
  assert.ok(up.prevented);
  env.press("j");
  env.run_timers();
  assert.deepEqual([lists, env.typed], [["keymap:sidebar", false], ["ArrowDown"]]);
  // A path of two keys falls into the walk, which ends with the list up.
  env.press(",");
  assert.ok(env.press("?").prevented);
  assert.deepEqual([lists.at(-1), env.held()], ["keymap:sidebar", undefined]);
});

test("an extension that sends no sidebar list keeps the normal one", () => {
  const env = fall_setup({ written: state({ tree: LIST_TREE }) });
  const lists = watch_lists(env, (which) => which === undefined);
  env.focus(panel_row(env.panel_doc));
  assert.ok(env.press("?", { altKey: true }).prevented);
  assert.deepEqual(lists.slice(0, 2), ["keymap:sidebar", "normal"]);
});

test("the key of help.whichkey in a tab range shows the range's list and keeps the range, and with no list it ends the range as before", async () => {
  const drawn = range_setup({ written: range_state({ tree: LIST_TREE }) });
  const lists = watch_lists(drawn);
  await drawn.start();
  assert.ok(drawn.press("?", { altKey: true }).prevented);
  assert.deepEqual(lists, ["keymap:range"]);
  drawn.press("j");
  assert.deepEqual(drawn.kinds(), ["tab_range.start", "tab_range.key"]);
  assert.deepEqual(drawn.runs().at(-1), { keys: "j" });
  const older = range_setup({ written: range_state({ tree: LIST_TREE }) });
  watch_lists(older, () => false);
  await older.start();
  older.press("?", { altKey: true });
  assert.deepEqual(older.runs().at(-1), { keys: "<Escape>" });
});

test("the key of help.whichkey after a range's first key draws the range's list and ends the pending key, and another stray key stays spent", async () => {
  const env = range_setup({ written: range_state({ tree: LIST_TREE }) });
  const lists = watch_lists(env);
  await env.start();
  env.press("g");
  assert.ok(env.press("?", { altKey: true }).prevented);
  assert.deepEqual([lists, pending_of(env)], [["keymap:range"], null], "the list was not drawn, or the g stayed pending");
  env.press("g");
  env.press("a");
  await settle();
  assert.deepEqual(env.runs().at(-1), { keys: "g a" }, "the next key did not start fresh");
  env.press("g");
  env.press("d");
  assert.ok(env.press("d", { repeat: true }).prevented, "the stray d was not spent");
  assert.deepEqual([lists.filter(Boolean), pending_of(env)], [["keymap:range"], null], "the stray d drew a list");
});

test("n and N fall through to the page keys in a panel as before, while d there still does not", () => {
  const tree = { ...FALL_TREE, children: { ...FALL_TREE.children, n: "forward", N: "forward", d: "forward" } };
  const { panel_doc, focus, press, runs, run_timers } = fall_setup({ written: state({ tree, sidebar_keys: FIND_ROWS }) });
  focus(panel_row(panel_doc));
  assert.ok(press("n").prevented, "n did not reach the walk");
  run_timers();
  assert.ok(press("N").prevented, "N did not reach the walk");
  assert.deepEqual(runs(), [{ keys: "n", count: 0 }, { keys: "N", count: 0 }]);
  press("d");
  assert.equal(runs().length, 2, "d in a panel reached the page tree");
});

test("a forwarded key goes out as a run, a prefix holds for its next key, and no root list stays up", async () => {
  const { win, firefox, panel_doc, focus, press, runs, held, told, answer_runs, run_timers } = fall_setup();
  focus(panel_row(panel_doc));
  assert.ok(press("t").prevented);
  assert.deepEqual(runs(), [{ keys: "t", count: 0 }]);
  assert.deepEqual(told, [], "a one-key leaf showed the root list");
  assert.ok(press("y").prevented);
  assert.equal(held(), "sidebar_once");
  assert.deepEqual(plain((firefox.Services.desertfox_browser_module as PendingCore).module_pending(win)), { keys: ["y"] });
  assert.deepEqual(told, [], "a prefix showed the root list");
  assert.ok(press("y").prevented);
  assert.deepEqual(runs(), [{ keys: "t", count: 0 }, { keys: "y y", count: 0 }]);
  assert.equal(held(), undefined);
  // The idle time ends a prefix with no second key.
  press("y");
  run_timers();
  assert.equal(held(), undefined);
  answer_runs();
  await settle();
  run_timers();
});

test(": falls through to the line, and the keys typed fast go to its text until the extension answers", async () => {
  const { firefox, win, panel_doc, focus, press, runs, held, answer_runs } = fall_setup({ one_window_object: true });
  const core = firefox.Services.desertfox_browser_module as { claim_line_keys(win: unknown): { take(): string[] } };
  focus(panel_row(panel_doc));
  assert.ok(press(":").prevented);
  assert.deepEqual(runs(), [{ keys: ":", count: 0 }]);
  for (const key of ["b", "d"]) assert.ok(press(key).prevented, key);
  assert.equal(held(), "sidebar_once");
  assert.equal(core.claim_line_keys(win).take().join(""), "bd");
  answer_runs();
  await settle();
  assert.equal(held(), undefined);
});

test("the g held for gg begins gt and gT in the walk, and gg and g then a row key stay the sidebar's", async () => {
  const { panel_doc, focus, press, runs, scrolls, held, typed, run_timers, answer_runs } = fall_setup();
  focus(panel_row(panel_doc));
  for (const [first, second] of [["g", "t"], ["g", "T"]]) {
    assert.ok(press(first!).prevented);
    assert.ok(press(second!).prevented, `${first}${second}`);
    assert.equal(held(), undefined);
  }
  assert.deepEqual(runs(), [{ keys: "g t", count: 0 }, { keys: "g T", count: 0 }]);
  press("g");
  press("g");
  press("g");
  press("j");
  run_timers();
  assert.deepEqual([typed, scrolls()], [["Home", "ArrowDown"], []]);
  answer_runs();
  await settle();
  run_timers();
});

test("a key that begins no path of the tree goes on to Firefox at once, and so does a key off the tree after a prefix, with no run", () => {
  const { panel_doc, focus, press, runs, held } = fall_setup();
  focus(panel_row(panel_doc));
  for (const [key, patch] of [["q"], ["Tab"], ["F5"], ["t", { ctrlKey: true }], ["E"]] as [string, Partial<FakeEvent>?][]) {
    assert.equal(press(key, patch).prevented, false, key);
    assert.equal(held(), undefined, key);
  }
  // The g of gg went to the sidebar, and gq binds nothing.
  press("g");
  assert.equal(press("q").prevented, false);
  press("y");
  press("q");
  assert.equal(held(), undefined);
  assert.deepEqual(runs(), []);
});

test("mode keys stay Firefox's: i, V, <C-v> and gV start no walk and run nothing", () => {
  const { panel_doc, focus, press, runs, scrolls, held } = fall_setup();
  focus(panel_row(panel_doc));
  for (const [key, patch] of [["i"], ["V"], ["v", { ctrlKey: true }]] as [string, Partial<FakeEvent>?][]) {
    assert.equal(press(key, patch).prevented, false, key);
    assert.equal(held(), undefined, key);
  }
  press("g");
  assert.equal(press("V").prevented, false);
  assert.deepEqual([held(), runs(), scrolls()], [undefined, [], []]);
});

test("a mode key after a prefix that fell through ends the walk and goes on to Firefox", () => {
  const tree = { children: { z: { children: { i: { native: "mode.insert", args: {} }, z: "forward" } } } };
  const { panel_doc, focus, press, runs, held } = fall_setup({ written: state({ tree }) });
  focus(panel_row(panel_doc));
  assert.ok(press("z").prevented);
  assert.equal(press("i").prevented, false);
  assert.deepEqual([held(), runs()], [undefined, []]);
});

const CHAT_URL = "chrome://browser/content/genai/chat.html";

test("in the AI chat's start page a key falls through and no row of the sidebar table runs", () => {
  const { panel_doc, focus, press, advanced, typed, run_timers, held, page } = fall_setup({ panel_url: CHAT_URL });
  focus(make_node(panel_doc, "body"));
  for (const key of ["Enter", "d", "/", "Escape", "5", " ", "Tab"]) assert.equal(press(key).prevented, false, `${key} was taken`);
  assert.ok(press("J").prevented);
  assert.deepEqual(advanced, [1]);
  run_timers();
  assert.deepEqual([typed, held(), page.focused], [[], undefined, 0]);
});

test("the AI chat's start page shows the normal key list, since the sidebar's rows do not run there", () => {
  const env = fall_setup({ panel_url: CHAT_URL, written: state({ tree: LIST_TREE }) });
  const lists = watch_lists(env);
  env.focus(make_node(env.panel_doc, "body"));
  env.press("?", { altKey: true });
  assert.ok(env.press(",").prevented);
  env.press("?");
  assert.deepEqual(lists.filter((list) => list !== false), ["normal", "normal"]);
});

test("the chat takes no key with a provider chosen, with the focus in a provider's page, or in a field", () => {
  const chosen = fall_setup({ panel_url: CHAT_URL });
  (chosen.firefox.Services.prefs as { setStringPref(name: string, value: string): void }).setStringPref("browser.ml.chat.provider", "https://chat.example");
  chosen.focus(make_node(chosen.panel_doc, "body"));
  assert.equal(chosen.press("J").prevented, false, "with a provider");
  for (const [localName, more] of [["browser", { isRemoteBrowser: true }], ["input", { type: "text" }]] as const) {
    const env = fall_setup({ panel_url: CHAT_URL });
    env.focus(make_node(env.panel_doc, localName, more));
    assert.equal(env.press("J").prevented, false, localName);
    assert.deepEqual(env.advanced, [], localName);
  }
});

test("nothing falls through from the search box, while another feature holds the keys, with the module off or with an older core", () => {
  const field = fall_setup();
  field.focus(make_node(field.panel_doc, "input", { type: "search" }));
  for (const key of ["J", "t", ":", "g", "t"]) assert.equal(field.press(key).prevented, false, key);
  assert.deepEqual([field.runs(), field.advanced, field.held()], [[], [], undefined]);

  const other = fall_setup();
  other.focus(panel_row(other.panel_doc));
  other.core.hold_keys(other.win, "hints");
  assert.equal(other.press("J").prevented, false);
  assert.deepEqual(other.advanced, []);

  const off = fall_setup({ written: state({ tree: FALL_TREE, enabled: false }) });
  off.focus(panel_row(off.panel_doc));
  assert.equal(off.press("J").prevented, false);

  const without = (names: string[]) => (source: string) => names.reduce((text, name) => text.replace(`      ${name}(win`, `      ${name}_gone(win`).replace(`      ${name}: (win)`, `      ${name}_gone: (win)`), source);
  for (const gone of [["key_walk"], ["walk_tree", "scope_tree"]]) {
    const older = fall_setup({ core_patch: without(gone) });
    older.focus(panel_row(older.panel_doc));
    assert.equal(older.press("J").prevented, false, gone.join());
    assert.deepEqual(older.advanced, [], gone.join());
  }
  // A core with the state's tree alone still gates on it.
  const no_walk_tree = fall_setup({ core_patch: without(["walk_tree"]) });
  no_walk_tree.focus(panel_row(no_walk_tree.panel_doc));
  assert.ok(no_walk_tree.press("J").prevented);
});

// Firefox's async switch focuses the new tab's page after the walk's own return, then fires TabSwitchDone.
function late_switch_setup(options: Parameters<typeof setup>[0] = {}) {
  const env = fall_setup(options);
  const row = panel_row(env.panel_doc);
  env.focus(row);
  const switch_done = () => env.own.fire("TabSwitchDone", key_event("TabSwitchDone"));
  // `J`, the walk's return with the focus still on the row, then Firefox's late page focus.
  const leaf = () => {
    env.press("J");
    env.run_timers();
  };
  return { ...env, row, switch_done, leaf };
}

test("a tab switch leaf takes the focus back at TabSwitchDone from the page Firefox focused late", () => {
  const { page, row, focus, switch_done, leaf } = late_switch_setup();
  leaf();
  focus(page);
  switch_done();
  assert.equal(row.focused, 1);
  // A focus in the sidebar before the late page focus uses nothing up.
  focus(row);
  leaf();
  focus(row);
  focus(page);
  switch_done();
  assert.equal(row.focused, 2);
});

test("a tab switch leaf keeps the row's focus when the page takes it inside the key, before TabSelect, as a tab that is still rendered does", async () => {
  const env = late_switch_setup();
  const advance = env.tab_container as unknown as { advanceSelectedTab(step: number): void };
  const select = advance.advanceSelectedTab;
  advance.advanceSelectedTab = (step) => (env.focus(env.page), select(step));
  env.press("J");
  await Promise.resolve();
  assert.equal(env.row.focused, 1);
});

test("a list move while the switch is under way moves the place the focus goes back to", () => {
  const env = late_switch_setup();
  const next_row = panel_row(env.panel_doc);
  env.leaf();
  env.press("j");
  env.run_timers();
  env.focus(next_row);
  env.focus(env.page);
  env.switch_done();
  assert.deepEqual([env.row.focused, next_row.focused], [0, 1]);
});

test("a key, a click, the window going to the back, the time bound, a focus off the page or another tab keep the focus where it went after a tab switch leaf", () => {
  const cases: [string, (env: ReturnType<typeof late_switch_setup>) => void][] = [
    ["an Escape to the page", (env) => (env.press("Escape"), env.focus(env.page))],
    ["a click", (env) => (env.root.fire("mousedown", key_event("mousedown")), env.focus(env.page))],
    ["the window going to the back", (env) => (env.own.fire("deactivate", key_event("deactivate")), env.focus(env.page))],
    ["a focus on the toolbar", (env) => env.focus(make_node(env.main_doc, "toolbarbutton"))],
    ["another tab selected", (env) => (env.focus(env.page), ((env.win.gBrowser as Record<string, unknown>).selectedTab = {}))],
    ["the time bound", (env) => (env.firefox.run_timers(), env.focus(env.page))],
  ];
  for (const [name, between] of cases) {
    const env = late_switch_setup();
    env.leaf();
    between(env);
    env.switch_done();
    env.run_timers();
    assert.equal(env.row.focused, 0, name);
  }
  // A TabSwitchDone with the focus off the page uses the pull back up, so a later page focus stays.
  const env = late_switch_setup();
  env.leaf();
  env.focus(make_node(env.main_doc, "toolbarbutton"));
  env.switch_done();
  env.focus(env.page);
  env.switch_done();
  assert.equal(env.row.focused, 0);
});

// `gt` goes to the extension, which switches the tab before or after Firefox focuses the new page, and answers on its own time.
function forwarded_switch_setup(options: Parameters<typeof setup>[0] = {}) {
  const env = late_switch_setup(options);
  // As in Firefox, the row's own focus call moves the window's focus.
  env.row.focus = () => ((env.row.focused += 1), env.focus(env.row));
  const select_event = () => {
    env.strip_events.fire("TabSelect", key_event("TabSelect"));
    env.own.fire("TabSelect", key_event("TabSelect"));
  };
  const answer = async () => {
    env.answer_runs();
    await settle();
    env.run_timers();
  };
  // The page gets the focus, and the keeper's turn comes after Firefox's own call.
  const page_focus = async () => {
    env.focus(env.page);
    await settle();
  };
  const focused = () => (env.main_doc.commandDispatcher as { focusedElement: unknown }).focusedElement;
  return { ...env, select_event, answer, page_focus, focused };
}

test("a key the extension runs keeps the row's focus when its answer comes before or after the page gets the focus", async () => {
  for (const order of ["answer first", "page focus first"]) {
    const env = forwarded_switch_setup();
    const idle = env.own.count() + env.root.count();
    env.press("g");
    env.press("t");
    assert.equal(env.runs().length, 1);
    env.select_event();
    if (order === "answer first") await env.answer();
    await env.page_focus();
    assert.equal(env.focused(), env.row, order);
    if (order === "page focus first") await env.answer();
    assert.equal(env.focused(), env.row, order);
    assert.equal(env.own.count() + env.root.count(), idle, `${order}: a listener stayed`);
  }
});

test("an answer that comes after a click ended the wait moves no focus", async () => {
  const env = forwarded_switch_setup();
  env.press("g");
  env.press("t");
  env.select_event();
  env.root.fire("mousedown", key_event("mousedown"));
  env.own.fire("mousedown", key_event("mousedown"));
  await env.page_focus();
  await env.answer();
  env.switch_done();
  assert.equal(env.focused(), env.page);
});

test("a chord bound to a tab switch and typed twice keeps the row's focus, and a chord that runs nothing here ends the wait", async () => {
  const tree = { children: { "<C-n>": { native: "tab.next", args: {} } } };
  const env = forwarded_switch_setup({ written: state({ tree }) });
  env.press("n", { ctrlKey: true });
  env.press("n", { ctrlKey: true });
  assert.deepEqual(env.advanced, [1, 1]);
  await env.page_focus();
  assert.equal(env.focused(), env.row);
  const other = forwarded_switch_setup({ written: state({ tree }) });
  other.press("n", { ctrlKey: true });
  other.press("l", { ctrlKey: true });
  await other.page_focus();
  other.switch_done();
  assert.equal(other.focused(), other.page);
});

test("Enter during a switch ends the wait, since the row it opens can move the focus, and a typed arrow does not", async () => {
  for (const [key, kept] of [["Enter", false], ["j", true]] as const) {
    const env = forwarded_switch_setup();
    env.press("J");
    env.press(key);
    env.run_timers();
    assert.deepEqual(env.typed, [key === "j" ? "ArrowDown" : "Enter"]);
    await env.page_focus();
    env.switch_done();
    assert.equal(env.focused(), kept ? env.row : env.page, key);
  }
});

test("a key on the state's focus_keys and one that opens the command line leave the focus where they put it, also during a switch", async () => {
  for (const [name, keys] of [["a focus key", ["g", "t"]], ["the command line", [":"]]] as const) {
    const env = forwarded_switch_setup({ written: state({ tree: FALL_TREE, focus_keys: ["g t"] }) });
    env.press("J");
    for (const key of keys) env.press(key);
    env.select_event();
    await env.page_focus();
    env.switch_done();
    assert.equal(env.focused(), env.page, name);
  }
});

test("a panel that shows another page during the switch takes no focus back", async () => {
  const env = forwarded_switch_setup();
  env.press("J");
  (env.win.SidebarController as { browser: { contentDocument: unknown } }).browser.contentDocument = make_document(BOOKMARKS_URL);
  await env.page_focus();
  env.switch_done();
  assert.equal(env.focused(), env.page);
});

test("a leaf that throws leaves no wait behind, and the next switch is the user's own", async () => {
  const env = forwarded_switch_setup();
  const idle = env.own.count() + env.root.count();
  const core = env.firefox.Services.desertfox_browser_module as unknown as { key_walk(...args: unknown[]): object };
  const key_walk = core.key_walk;
  core.key_walk = (...args) => ({ ...key_walk(...args), feed: () => { throw new Error("the walk changed"); } });
  env.press("J");
  assert.equal(env.own.count() + env.root.count(), idle);
  env.select_event();
  await env.page_focus();
  assert.equal(env.focused(), env.page);
});

// On a text key, which ends no wait by itself. In Firefox a wait can also end too late on Enter or Escape, because microtasks run between two listeners of one key.
const TEXT_KEY_ROWS = [...SIDEBAR_KEYS, { keys: ["o"], id: "sidebar.open" }, { keys: ["q"], id: "sidebar.leave" }];

test("a tab opened from the strip during a switch keeps the focus on its page", async () => {
  const env = fall_setup({ written: state({ tree: FALL_TREE, sidebar_keys: TEXT_KEY_ROWS }), vertical: true });
  const [first, second] = env.strip_tabs as [FakeNode, FakeNode];
  for (const tab of [first, second]) tab.focus = () => env.focus(tab);
  env.focus(first);
  env.press("J");
  env.tab_container.ariaFocusedItem = second;
  let selected: unknown = env.tab;
  // As for a tab that is still rendered: its page has the focus before TabSelect.
  Object.defineProperty(env.win.gBrowser, "selectedTab", { get: () => selected, set: (tab) => ((selected = tab), env.focus(env.page), env.own.fire("TabSelect", key_event("TabSelect"))) });
  assert.ok(env.press("o").prevented);
  await settle();
  env.own.fire("TabSwitchDone", key_event("TabSwitchDone"));
  assert.equal(selected, second);
  assert.equal((env.main_doc.commandDispatcher as { focusedElement: unknown }).focusedElement, env.page);
});

test("leaving to the page during a switch keeps the focus there", async () => {
  const env = forwarded_switch_setup({ written: state({ tree: FALL_TREE, sidebar_keys: TEXT_KEY_ROWS }) });
  env.page.focus = () => env.focus(env.page);
  env.press("J");
  assert.ok(env.press("q").prevented);
  await settle();
  env.switch_done();
  assert.equal(env.focused(), env.page);
});

test("a tab that a command from Firefox's sidebar opens leaves the focus on the row", async () => {
  const env = forwarded_switch_setup();
  env.press("g");
  env.press("t");
  env.own.fire("TabOpen", key_event("TabOpen", { target: env.win.gBrowser.selectedTab }));
  env.select_event();
  await env.page_focus();
  assert.equal(env.focused(), env.row);
});

test("a Space hold goes on after a leaf that moved the focus to the page inside the key", async () => {
  const tree = { children: { z: { children: { J: { native: "tab.next", args: {} } } } } };
  const env = forwarded_switch_setup({ written: state({ tree }) });
  const advance = env.tab_container as unknown as { advanceSelectedTab(step: number): void };
  const select = advance.advanceSelectedTab;
  advance.advanceSelectedTab = (step) => (env.focus(env.page), select(step));
  env.press("z");
  env.press(" ");
  env.press("J");
  await settle();
  assert.equal(env.focused(), env.row);
  assert.equal(env.held(), "sidebar_once");
  env.press("J");
  assert.deepEqual(env.advanced, [1, 1]);
});

test("a held g and a key that begins no path with it drop the g, and the key falls through alone", () => {
  const { panel_doc, focus, press, advanced, held } = fall_setup();
  focus(panel_row(panel_doc));
  press("g");
  assert.ok(press("J").prevented);
  assert.deepEqual([advanced, held()], [[1], undefined]);
});

test("the fall-through reads the site rule tree the walk reads: its passed keys, its mode leaves and its own keys", () => {
  const page_tree = { children: { x: { native: "mode.insert", args: {} }, Q: "forward" } };
  const env = fall_setup({ written: state({ tree: { children: { ...FALL_TREE.children, x: "forward" }, line_keys: [":"] }, address_trees: [{ sites: ["about:config"], tree: page_tree }] }) });
  (env.page as unknown as { currentURI: { spec: string } }).currentURI = { spec: "about:config" };
  env.focus(panel_row(env.panel_doc));
  for (const key of ["J", "x"]) {
    assert.equal(env.press(key).prevented, false, key);
    assert.equal(env.held(), undefined, key);
  }
  assert.ok(env.press("Q").prevented);
  assert.deepEqual([env.runs(), env.advanced], [[{ keys: "Q", count: 0 }], []]);
});

// A launcher button or a header button: in the window's document, and in a shadow root or not.
const launcher_button = (doc: FakeDocument, inside: "sidebar-main" | "#sidebar-box", more: Partial<FakeNode> = {}) => {
  const host = make_node(doc, inside, { closest: (selector: string) => (selector.split(", ").includes(inside) ? host : null) } as Partial<FakeNode>);
  return make_node(doc, "button", { getRootNode: () => ({ host }), ...more } as Partial<FakeNode>);
};

test("on the launcher buttons and the panel header the pane group and a plain key run, and the sidebar's rows do not", async () => {
  for (const inside of ["sidebar-main", "#sidebar-box"] as const) {
    const tree = { children: { ...FALL_TREE.children, ...E_TREE.children, d: "forward" }, line_keys: [":"] };
    const { main_doc, focus, press, runs, held, typed, advanced, run_timers } = fall_setup({ written: state({ tree }) });
    const button = launcher_button(main_doc, inside);
    focus(button);
    assert.ok(press("e").prevented, inside);
    assert.equal(held(), "sidebar_once");
    press("H", { shiftKey: true });
    assert.deepEqual(runs(), [{ keys: "e H", count: 0 }]);
    run_timers();
    focus(button);
    assert.ok(press("J").prevented);
    assert.deepEqual(advanced, [1]);
    run_timers();
    focus(button);
    // j and d are rows of the sidebar's table and keys of the tree: the tree's run.
    press("j");
    assert.ok(press("d").prevented);
    assert.deepEqual([typed, runs().at(-1)], [[], { keys: "d", count: 0 }]);
    press("e", { repeat: true });
    assert.equal(held(), undefined, "a repeat started a walk");
  }
});

test("the buttons keep Enter, Space, Escape, Tab, the arrows and every chord, and an unbound letter", () => {
  for (const inside of ["sidebar-main", "#sidebar-box"] as const) {
    const named = ["Enter", "Escape", "Tab", "ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight", "Home", "End", "F1"].map((key) => `<${key}>`);
    const tree = { children: { ...FALL_TREE.children, ...Object.fromEntries([...named, "<Space>", "<C-e>", "<A-e>"].map((key) => [key, "forward"])) } };
    const { main_doc, focus, press, runs, held } = fall_setup({ written: state({ tree }) });
    focus(launcher_button(main_doc, inside));
    for (const key of [...named.map((token) => token.slice(1, -1)), " ", "z"]) assert.equal(press(key).prevented, false, `${inside} ${key}`);
    for (const chord of [{ ctrlKey: true }, { altKey: true }]) assert.equal(press("e", chord).prevented, false, inside);
    assert.equal(press("d", { ctrlKey: true }).prevented, false);
    assert.deepEqual([runs(), held()], [[], undefined]);
  }
});

test("a field among the buttons types its letters, and so does the open list of the panel switcher", () => {
  const { main_doc, win, focus, press, runs, held } = fall_setup({ written: state({ tree: { children: { ...FALL_TREE.children, ...E_TREE.children } } }) });
  focus(Object.assign(launcher_button(main_doc, "#sidebar-box"), { localName: "input", type: "search" }));
  for (const key of ["e", "t", "J"]) assert.equal(press(key).prevented, false, key);
  focus(launcher_button(main_doc, "#sidebar-box"));
  const list = { open: true };
  Object.assign(win.document as object, { getElementById: (id: string) => (id === "sidebar-panel-header" ? { switcher: { panelList: list } } : null) });
  for (const key of ["e", "t", "J"]) assert.equal(press(key).prevented, false, `open list ${key}`);
  list.open = false;
  assert.ok(press("e").prevented);
  assert.deepEqual([runs(), held()], [[], "sidebar_once"]);
});

test("the panel's own browser and a button elsewhere in the window are no sidebar buttons", () => {
  const { main_doc, focus, press, held } = once_setup({ written: state({ tree: E_TREE }) });
  focus(Object.assign(launcher_button(main_doc, "#sidebar-box"), { localName: "browser" }));
  assert.equal(press("e").prevented, false);
  focus(make_node(main_doc, "toolbarbutton"));
  assert.equal(press("e").prevented, false);
  assert.equal(held(), undefined);
});

test("in the vertical strip a key no row binds falls through too, and the strip's focus stays", () => {
  const { strip_tabs, tab_container, focus, press, advanced, runs } = fall_setup({ vertical: true });
  focus(strip_tabs[0]!);
  tab_container.ariaFocusedItem = strip_tabs[0]!;
  // This table has no strip select rows, as one written for a module before them: J is still the next tab.
  assert.ok(press("J").prevented);
  assert.ok(press("t").prevented);
  assert.deepEqual([advanced, runs(), tab_container.ariaFocusedItem], [[1], [{ keys: "t", count: 0 }], strip_tabs[0]]);
});

test("with the strip select rows J moves the tab in the strip and is no tab switch there, while a panel still falls through to the next tab", () => {
  const strip = fall_setup({ vertical: true, written: state({ tree: FALL_TREE, sidebar_keys: SELECT_ROWS }) });
  Object.assign(strip.win.gBrowser, { moveTabsAfter: () => undefined });
  strip.focus(strip.strip_tabs[0]!);
  strip.tab_container.ariaFocusedItem = strip.strip_tabs[0]!;
  assert.ok(strip.press("J").prevented);
  assert.deepEqual(strip.advanced, []);
  const panel = fall_setup({ written: state({ tree: FALL_TREE, sidebar_keys: SELECT_ROWS }) });
  panel.focus(panel_row(panel.panel_doc));
  assert.ok(panel.press("J").prevented);
  assert.deepEqual(panel.advanced, [1]);
});

// ---- Counts: digits before a key.

const press_all = (press: (key: string) => unknown, keys: string) => [...keys].forEach((key) => press(key));

test("a count before j repeats the move, and the next j moves once", () => {
  const { panel_doc, focus, press, typed, run_timers } = fall_setup();
  focus(panel_row(panel_doc));
  for (const key of ["3", "j"]) assert.ok(press(key).prevented, key);
  run_timers();
  assert.deepEqual(typed, ["ArrowDown", "ArrowDown", "ArrowDown"]);
  press("j");
  run_timers();
  assert.equal(typed.length, 4);
  press_all(press, "2k");
  run_timers();
  assert.deepEqual(typed.slice(4), ["ArrowUp", "ArrowUp"]);
});

test("a count over 100 stops at 100 repeats", () => {
  const { panel_doc, focus, press, typed, run_timers } = fall_setup();
  focus(panel_row(panel_doc));
  press_all(press, "5000j");
  run_timers();
  assert.equal(typed.length, 100);
});

test("a count before l and h repeats them, and before G, gg, Enter and d it is dropped", () => {
  const { panel_doc, focus, press, typed, run_timers, removed } = fall_setup();
  focus(panel_row(panel_doc));
  press_all(press, "2l");
  press_all(press, "2h");
  press_all(press, "4G");
  press_all(press, "4gg");
  press_all(press, "3");
  press("Enter");
  run_timers();
  assert.deepEqual(typed, ["ArrowRight", "ArrowRight", "ArrowLeft", "ArrowLeft", "End", "Home", "Enter"]);
  press("j");
  run_timers();
  assert.equal(typed.at(-1), "ArrowDown");
  assert.equal(typed.length, 8, "a dropped count came back");
  assert.deepEqual(removed, []);
});

test("in the open tabs panel a count before d closes one tab", () => {
  const env = setup({ panel_url: OPEN_TABS_URL });
  const tab_element = tab_in(env.win.gBrowser);
  const row = panel_row(env.panel_doc, { tabElement: tab_element } as Partial<FakeNode>);
  env.focus(row);
  press_all(env.press, "3d");
  assert.equal(env.removed.length, 1);
});

test("Escape clears a count", () => {
  const { panel_doc, focus, press, typed, run_timers } = fall_setup();
  focus(panel_row(panel_doc));
  press_all(press, "5");
  press("Escape");
  press("j");
  run_timers();
  assert.deepEqual(typed, ["ArrowDown"]);
});

test("a focus move clears a count", () => {
  const { panel_doc, focus, press, typed, run_timers } = fall_setup();
  const row = panel_row(panel_doc);
  focus(row);
  press("5");
  focus(panel_row(panel_doc));
  press("j");
  run_timers();
  assert.deepEqual(typed, ["ArrowDown"]);
});

test("digits typed in the search box stay text, and a 0 alone is no count", () => {
  const env = fall_setup();
  env.focus(make_node(env.panel_doc, "input", { type: "search" }));
  for (const key of ["3", "0", "j"]) assert.equal(env.press(key).prevented, false, key);
  env.focus(panel_row(env.panel_doc));
  // The tree binds no 0, so it begins no path: it goes to Firefox, and a count does not start.
  assert.equal(env.press("0").prevented, false);
  env.press("j");
  env.run_timers();
  assert.deepEqual(env.typed, ["ArrowDown"]);
});

test("a 0 follows the page's rule: a key of the tree when no count is typed, a digit after one", () => {
  const env = fall_setup({ written: state({ tree: { children: { ...FALL_TREE.children, "0": "forward" }, line_keys: [":"] } }) });
  env.focus(panel_row(env.panel_doc));
  assert.ok(env.press("0").prevented);
  assert.deepEqual(env.runs(), [{ keys: "0", count: 0 }]);
  press_all(env.press, "10j");
  env.run_timers();
  assert.equal(env.typed.length, 10);
  assert.equal(env.runs().length, 1);
});

test("a digit a sidebar row binds is the row's", () => {
  const env = fall_setup({ written: state({ tree: FALL_TREE, sidebar_keys: [...SIDEBAR_KEYS, { keys: ["5"], id: "sidebar.close_item" }] }) });
  env.focus(panel_row(env.panel_doc));
  press_all(env.press, "2j");
  env.run_timers();
  assert.equal(env.typed.length, 2);
});

test("a count before a key that falls through goes into the walk: 3t, 3gt and 3: run with count 3", async () => {
  const env = fall_setup();
  env.focus(panel_row(env.panel_doc));
  press_all(env.press, "3t");
  assert.deepEqual(env.runs(), [{ keys: "t", count: 3 }]);
  press_all(env.press, "12");
  env.press("g");
  assert.ok(env.press("t").prevented);
  assert.equal(env.held(), undefined);
  assert.deepEqual(env.runs().at(-1), { keys: "g t", count: 12 });
  press_all(env.press, "3:");
  assert.deepEqual(env.runs().at(-1), { keys: ":", count: 3 });
  env.answer_runs();
  await settle();
  env.run_timers();
});

test("a count before a prefix of the tree keeps the walk pending for its second key", () => {
  const env = fall_setup();
  env.focus(panel_row(env.panel_doc));
  press_all(env.press, "2y");
  assert.equal(env.held(), "sidebar_once");
  env.press("y");
  assert.deepEqual(env.runs(), [{ keys: "y y", count: 2 }]);
});

test("a count before a key the tree lacks goes to Firefox and is gone, and the count does not reach the next key", () => {
  const env = fall_setup();
  env.focus(panel_row(env.panel_doc));
  press_all(env.press, "3");
  assert.equal(env.press("q").prevented, false);
  env.press("t");
  assert.deepEqual(env.runs(), [{ keys: "t", count: 0 }]);
});

test("a digit the tree binds at its root runs its binding with no count typed, and counts once one is typed", () => {
  const env = fall_setup({ written: state({ tree: { children: { ...FALL_TREE.children, "5": "forward" }, line_keys: [":"] } }) });
  env.focus(panel_row(env.panel_doc));
  assert.ok(env.press("5").prevented);
  assert.deepEqual(env.runs(), [{ keys: "5", count: 0 }]);
  press_all(env.press, "25t");
  assert.deepEqual(env.runs().at(-1), { keys: "t", count: 25 });
});

test("a held g that begins no path with the next key drops its count too: 3g: runs : with count 0", () => {
  const env = fall_setup();
  env.focus(panel_row(env.panel_doc));
  press_all(env.press, "3g:");
  assert.deepEqual(env.runs(), [{ keys: ":", count: 0 }]);
});

test("a count before a native leaf reaches the leaf: 3 then a repeating scroll key scrolls three times", () => {
  const env = fall_setup({ written: state({ tree: { children: { x: { native: "scroll.lines", args: { count: 10 }, count_rule: "repeat" } } } }) });
  env.focus(panel_row(env.panel_doc));
  press_all(env.press, "3x");
  assert.deepEqual(env.scrolls().map(({ id }) => id), ["scroll.lines", "scroll.lines", "scroll.lines"]);
  env.press("x");
  assert.equal(env.scrolls().length, 4);
});

test("in the strip a count before j moves the strip's focus that many items, clamped to the last", () => {
  const { strip_tabs, tab_container, focus, press } = fall_setup({ vertical: true });
  focus(strip_tabs[0]!);
  tab_container.ariaFocusedItem = strip_tabs[0]!;
  press_all(press, "2j");
  assert.equal(tab_container.ariaFocusedItem, strip_tabs[1]);
  press_all(press, "99j");
  assert.equal(tab_container.ariaFocusedItem, strip_tabs.at(-1));
});

// ---- Container keys in the vertical strip, `c` and `C`.

const C_TREE = { children: { c: { children: { a: "forward", b: "forward" } }, C: { children: { a: "forward" } }, g: { children: { t: "forward" } } } };

// The strip holds the focus on its first tab, which is the active one, and the strip's own focus sits on `item`.
function container_setup(options: Parameters<typeof setup>[0] = {}) {
  const env = once_setup({ vertical: true, written: state({ tree: C_TREE, sidebar_groups: ["c", "C"] }), ...options });
  env.win.gBrowser.selectedTab = env.strip_tabs[0];
  env.focus(env.strip_tabs[0]!);
  env.tab_container.ariaFocusedItem = env.strip_tabs[2]!;
  return env;
}

test("c in the strip makes the focused tab the active one and holds the group, and c a goes out as a run of c a", async () => {
  const { win, strip_tabs, press, runs, held, core } = container_setup();
  assert.ok(press("c").prevented);
  assert.equal(win.gBrowser.selectedTab, strip_tabs[2]);
  assert.equal(held(), "sidebar_once");
  assert.deepEqual(plain((core as unknown as { module_pending(win: unknown): unknown }).module_pending(win)), { keys: ["c"] });
  assert.ok(press("a").prevented);
  assert.deepEqual(runs(), [{ keys: "c a", count: 0 }]);
  assert.equal(win.gBrowser.selectedTab, strip_tabs[2], "an action must keep the focused tab active, not restore the old one");
  assert.equal(held(), undefined);
});

test("C walks its group the same way", async () => {
  const { win, strip_tabs, press, runs } = container_setup();
  assert.ok(press("C", { shiftKey: true }).prevented);
  assert.equal(win.gBrowser.selectedTab, strip_tabs[2]);
  press("a");
  assert.deepEqual(runs(), [{ keys: "C a", count: 0 }]);
});

test("the active tab comes back on Escape, on a key the group lacks, on the idle time and on the window going to the back", async () => {
  for (const [name, end] of [
    ["Escape", (env: ReturnType<typeof container_setup>) => env.press("Escape")],
    ["a key the group lacks", (env: ReturnType<typeof container_setup>) => env.press("x")],
    ["the idle time", (env: ReturnType<typeof container_setup>) => env.run_timers()],
    ["the window going to the back", (env: ReturnType<typeof container_setup>) => env.own.fire("deactivate", key_event("deactivate"))],
  ] as const) {
    const env = container_setup();
    env.press("c");
    assert.equal(env.win.gBrowser.selectedTab, env.strip_tabs[2], name);
    end(env);
    assert.equal(env.win.gBrowser.selectedTab, env.strip_tabs[0], name);
    assert.equal(env.held(), undefined, name);
    assert.equal(env.strip_tabs[0]!.focused >= 1, true, name);
  }
});

test("a failed key still goes out as a run, so the extension says why it does not run", async () => {
  const { press, runs } = container_setup();
  press("c");
  press("x");
  assert.deepEqual(runs(), [{ keys: "c x", count: 0 }]);
});

test("a tab switch the user makes and the window closing end the group without putting the old tab back", async () => {
  for (const [name, end] of [
    ["a tab switch", (env: ReturnType<typeof container_setup>) => env.strip_events.fire("TabSelect", key_event("TabSelect"))],
    ["the window closing", (env: ReturnType<typeof container_setup>) => env.own.fire("unload", key_event("unload"))],
  ] as const) {
    const env = container_setup();
    env.press("c");
    end(env);
    assert.equal(env.held(), undefined, name);
    if (name !== "the window closing") assert.equal(env.win.gBrowser.selectedTab, env.strip_tabs[2], name);
    assert.equal((env.core as unknown as { module_pending(win: unknown): unknown }).module_pending(env.win), undefined, name);
  }
});

test("a tab closing ends the group: another tab closing lets the old tab come back, and the old tab closing leaves the choice", async () => {
  const other = container_setup();
  other.press("c");
  other.strip_events.fire("TabClose", key_event("TabClose", { target: other.strip_tabs[1] }));
  assert.equal(other.held(), undefined);
  assert.equal(other.win.gBrowser.selectedTab, other.strip_tabs[0]);
  assert.equal((other.core as unknown as { module_pending(win: unknown): unknown }).module_pending(other.win), undefined);
  const old = container_setup();
  old.press("c");
  old.strip_events.fire("TabClose", key_event("TabClose", { target: old.strip_tabs[0] }));
  assert.equal(old.held(), undefined);
  assert.equal(old.win.gBrowser.selectedTab, old.strip_tabs[2]);
});

test("a focus move out of the strip ends the group and keeps the choice", async () => {
  const env = container_setup();
  env.press("c");
  env.focus(env.page);
  assert.equal(env.held(), undefined);
  assert.equal(env.win.gBrowser.selectedTab, env.strip_tabs[2]);
});

test("an old tab that closed is not put back", async () => {
  const env = container_setup();
  env.press("c");
  Object.assign(env.strip_tabs[0]!, { isConnected: false });
  env.press("Escape");
  assert.equal(env.win.gBrowser.selectedTab, env.strip_tabs[2]);
});

test("the group takes no key in a panel, in a field, with no group named, with a modifier or with a sidebar row on the key", async () => {
  // In a panel and with no group named, c is a plain key of the tree: it falls through and acts on the active tab, as on a page.
  const panel = once_setup({ written: state({ tree: C_TREE, sidebar_groups: ["c", "C"] }) });
  const active = panel.win.gBrowser.selectedTab;
  panel.focus(panel_row(panel.panel_doc));
  panel.press("c");
  panel.press("a");
  assert.deepEqual([panel.runs(), panel.win.gBrowser.selectedTab === active], [[{ keys: "c a", count: 0 }], true]);

  const none = container_setup({ written: state({ tree: C_TREE }) });
  none.press("c");
  assert.equal(none.win.gBrowser.selectedTab, none.strip_tabs[0]);

  const ctrl = container_setup();
  assert.equal(ctrl.press("c", { ctrlKey: true }).prevented, false);
  assert.equal(ctrl.win.gBrowser.selectedTab, ctrl.strip_tabs[0]);

  const row = container_setup({ written: state({ tree: C_TREE, sidebar_groups: ["c", "C"], sidebar_keys: [...SIDEBAR_KEYS, { keys: ["c"], id: "sidebar.close_item" }] }) });
  row.press("c");
  assert.equal(row.held(), undefined);
});

test("a group that the walk cannot start leaves the active tab alone", async () => {
  const env = container_setup({ written: state({ tree: C_TREE, sidebar_groups: ["c", "C"] }) });
  env.core.hold_keys(env.win, "hints");
  assert.equal(env.press("c").prevented, false);
  assert.equal(env.win.gBrowser.selectedTab, env.strip_tabs[0]);
});

test("c on the tab that is already active changes no selection and puts none back", async () => {
  const env = container_setup();
  env.tab_container.ariaFocusedItem = env.strip_tabs[0]!;
  env.press("c");
  env.press("Escape");
  assert.equal(env.win.gBrowser.selectedTab, env.strip_tabs[0]);
});

// ---- The find in the vertical strip: `/` opens the extension's line, `strip_find.search` matches and highlights, n and N move.

const FIND_ROWS = [...SIDEBAR_KEYS, { keys: ["n"], id: "sidebar.find_next" }, { keys: ["N"], id: "sidebar.find_prev" }];
type Sent = { id: string; kind: string; args: Record<string, unknown> };

function find_setup(options: Parameters<typeof setup>[0] = {}) {
  const env = setup({ vertical: true, written: state({ sidebar_keys: FIND_ROWS }), ...options });
  const tab_labels: [string, string][] = [["Inbox", "https://mail.example.org/"], ["Docs", "https://wiki.example.org/inbox"], ["News", "https://news.example.net/"]];
  env.strip_tabs.forEach((node, index) => Object.assign(node, { label: tab_labels[index]![0], linkedBrowser: { currentURI: { spec: tab_labels[index]![1] } } }));
  const sheets: string[] = [];
  const sheet_texts: string[] = [];
  Object.assign(env.win.windowUtils as Record<string, unknown>, { USER_SHEET: 2, loadSheetUsingURIString: (uri: string) => (sheet_texts.push(decodeURIComponent(uri.replace(/^data:text\/css,/, ""))), sheets.push(`load ${uri.slice(0, 20)}`)), removeSheetUsingURIString: () => sheets.push("remove") });
  const from_module = () => plain(env.firefox.read_holder(BROWSER_MODULE_FROM_MODULE_STORAGE_KEY) ?? []) as (Sent & { reply_to?: string; ok?: boolean; value?: string; error?: string })[];
  const sent = (kind: string) => from_module().filter((message) => message.kind === kind);
  const tab_id = (env.win as unknown as { ChromeUtils: { importESModule(url: string): { ExtensionParent: { apiManager: { global: { tabTracker: { getId(tab: unknown): number } } } } } } }).ChromeUtils.importESModule("x").ExtensionParent.apiManager.global.tabTracker.getId(env.tab);
  Object.assign(env.tab, { closing: false });
  let next = 0;
  // The extension's `strip_find.search`, and the module's reply.
  async function search(text: string, step: number, id = tab_id) {
    const request = `s${next++}`;
    const list = (plain(env.firefox.read_holder(BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY) ?? []) as unknown[]).slice(-10);
    env.firefox.extension_writes(BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY, [...list, { v: 1, id: request, kind: "strip_find.search", args: { tab_id: id, text, step }, sent_at: Date.now() }]);
    for (let turn = 0; turn < 8; turn++) await settle();
    const reply = from_module().find((message) => message.reply_to === request);
    assert.ok(reply, "no reply");
    return { ok: reply.ok, error: reply.error, value: reply.value === undefined ? undefined : (JSON.parse(reply.value) as { result: number; current: number; total: number }) };
  }
  const marks = () => env.strip_tabs.map((node) => node.attributes["desertfox-strip-find"] ?? "");
  const reports = () => sent("strip_find.report").map((message) => [message.args["result"], message.args["current"], message.args["total"]]);
  env.focus(env.strip_tabs[0]!);
  return { ...env, sheets, sheet_texts, sent, search, marks, reports, tab_id };
}

test("a typed text highlights the tabs whose title or address holds it, and an empty text clears them", async () => {
  const { search, marks, sheets } = find_setup();
  assert.deepEqual((await search("inbox", 0)).value, { result: 0, current: 0, total: 2, limit: 1000000 } as never, "the title Inbox and the address of Docs both hold inbox");
  assert.deepEqual(marks(), ["match", "match", ""]);
  assert.equal(sheets.filter((line) => line.startsWith("load")).length, 1);
  assert.equal((await search("news.example.net", 0)).value?.total, 1, "an address alone matches");
  assert.deepEqual(marks(), ["", "", "match"]);
  assert.equal((await search("", 0)).value?.total, 0);
  assert.deepEqual(marks(), ["", "", ""]);
  assert.equal(sheets.at(-1), "remove");
  assert.equal((await search("zzz", 0)).value?.result, 1, "no match is the Finder's not found code");
});

test("the highlight draws in box-shadow, which a theme rule on a container tab's background does not reach", async () => {
  const { search, sheet_texts } = find_setup();
  await search("inbox", 0);
  const [fill_rule, current_rule] = sheet_texts[0]!.split("\n");
  assert.match(fill_rule!, /\.tab-background \{ box-shadow: inset 0 0 0 100vmax color-mix\(in srgb, Highlight 45%, transparent\) !important; \}/);
  assert.doesNotMatch(sheet_texts[0]!, /background-color|outline/, "a theme paints those on container and pinned tabs");
  assert.match(current_rule!, /="current"\] \.tab-background \{ box-shadow: inset 0 0 0 2px Highlight, inset 0 0 0 100vmax color-mix/);
});

test("a capital letter in the text makes it match case, as the page find does", async () => {
  const { search, marks } = find_setup();
  await search("DOCS", 0);
  assert.deepEqual(marks(), ["", "", ""]);
  await search("Docs", 0);
  assert.deepEqual(marks(), ["", "match", ""]);
  await search("docs", 0);
  assert.deepEqual(marks(), ["", "match", ""]);
});

test("Enter focuses the first match through the strip's own focus and marks it current", async () => {
  const { search, marks, strip_tabs, tab_container } = find_setup();
  const reply = await search("example", 1);
  assert.deepEqual(reply.value, { result: 0, current: 1, total: 3, limit: 1000000 } as never);
  assert.equal(tab_container.ariaFocusedItem, strip_tabs[0]);
  assert.deepEqual(marks(), ["current", "match", "match"]);
  assert.equal((await search("nothing at all", 1)).value?.result, 1);
  assert.equal(tab_container.ariaFocusedItem, strip_tabs[0], "an Enter with no match moved the focus");
});

test("n and N move between the matches, wrap round and report the place for the toast", async () => {
  const { search, press, marks, strip_tabs, tab_container, reports } = find_setup();
  await search("example", 1);
  press("n");
  assert.equal(tab_container.ariaFocusedItem, strip_tabs[1]);
  assert.deepEqual(marks(), ["match", "current", "match"]);
  press("n");
  press("n");
  assert.equal(tab_container.ariaFocusedItem, strip_tabs[0], "n did not wrap");
  press("N");
  assert.equal(tab_container.ariaFocusedItem, strip_tabs[2], "N did not wrap");
  press("N");
  assert.equal(tab_container.ariaFocusedItem, strip_tabs[1]);
  assert.deepEqual(reports(), [[0, 2, 3], [0, 3, 3], [2, 1, 3], [2, 3, 3], [0, 2, 3]]);
});

test("Escape clears the highlight and keeps the text, so n and N still move, with no highlight", async () => {
  const { search, press, marks, sheets, strip_tabs, tab_container, reports } = find_setup();
  await search("example", 1);
  assert.equal((await search("", 2)).ok, true);
  assert.deepEqual(marks(), ["", "", ""]);
  assert.equal(sheets.at(-1), "remove");
  press("n");
  assert.equal(tab_container.ariaFocusedItem, strip_tabs[1]);
  assert.deepEqual(marks(), ["", "", ""], "n showed the highlight again");
  assert.deepEqual(reports(), [[0, 2, 3]]);
});

test("Escape in the strip clears the highlight too, and the text stays for n", async () => {
  const { search, press, marks, strip_tabs, tab_container } = find_setup();
  await search("inbox", 0);
  press("Escape");
  assert.deepEqual(marks(), ["", "", ""]);
  tab_container.ariaFocusedItem = strip_tabs[0]!;
  press("n");
  assert.equal(tab_container.ariaFocusedItem, strip_tabs[1]);
});

test("a line that closes with no Enter or Escape clears the highlight, and one that ends with Enter keeps it", async () => {
  const env = find_setup();
  let hide: (() => void) | undefined;
  const line = { state: "open", addEventListener: (_type: string, listener: () => void) => void (hide = listener) };
  Object.assign(env.main_doc, { getElementById: (id: string) => (id === "desertfox-cmdline-panel" ? line : null) });
  await env.search("inbox", 0);
  assert.deepEqual(env.marks(), ["match", "match", ""]);
  hide!();
  assert.deepEqual(env.marks(), ["", "", ""], "a click away left the highlight");
  await env.search("inbox", 0);
  await env.search("inbox", 1);
  hide!();
  assert.deepEqual(env.marks(), ["current", "match", ""], "Enter's highlight was cleared when the line hid");
});

test("a tab in a collapsed group and a hidden tab are skipped", async () => {
  const { search, marks, group, strip_tabs } = find_setup();
  group.collapsed = true;
  assert.equal((await search("example", 0)).value?.total, 2, "the grouped tab matched while its group is folded");
  assert.deepEqual(marks(), ["match", "", "match"]);
  Object.assign(strip_tabs[2]!, { hidden: true });
  assert.equal((await search("example", 0)).value?.total, 1, "a hidden tab matched");
});

test("n with no earlier find, or no match, reports none and moves nothing", async () => {
  const { press, search, tab_container, reports } = find_setup();
  press("n");
  assert.deepEqual(reports(), [[1, 0, 0]]);
  assert.equal(tab_container.ariaFocusedItem, null);
  await search("zzz", 1);
  press("N");
  assert.deepEqual(reports().at(-1), [1, 0, 0]);
});

test("a private tab is refused as the page find refuses it, and n and N take no key in a panel", async () => {
  const { search, tab, page, marks, press, focus, panel_doc } = find_setup();
  (tab as unknown as { browser: Record<string, unknown> }).browser["private_browser"] = true;
  const refused = await search("inbox", 0);
  assert.deepEqual([refused.ok, refused.error], [false, "Find is off in private tabs"]);
  assert.deepEqual(marks(), ["", "", ""]);
  focus(panel_row(panel_doc));
  assert.equal(press("n").prevented, false, "n was taken in a panel");
  assert.ok(page);
});

test("the text is cut at 256 characters", async () => {
  const { search, strip_tabs, marks } = find_setup();
  Object.assign(strip_tabs[0]!, { label: "x".repeat(256) });
  assert.equal((await search("x".repeat(300), 0)).value?.total, 1, "the whole text was matched");
  assert.deepEqual(marks(), ["match", "", ""]);
  Object.assign(strip_tabs[0]!, { label: "x".repeat(255) });
  assert.equal((await search("x".repeat(300), 0)).value?.total, 0);
});

test("control and format characters are dropped from the text before it matches", async () => {
  const { search, marks } = find_setup();
  await search("In\u0000bo\u200bx", 0);
  assert.deepEqual(marks(), ["match", "", ""]);
});

test("a request for a tab that is gone, a horizontal strip or an unknown window is refused and highlights nothing", async () => {
  const gone = find_setup();
  assert.equal((await gone.search("inbox", 0, 9999)).ok, false);
  const horizontal = find_setup({ vertical: false });
  const reply = await horizontal.search("inbox", 0);
  assert.deepEqual([reply.ok, reply.error], [false, "The vertical tab strip is not on"]);
});

// The two texts of an extension that does not know the kind of an ask, read from the real sources: the message list check, and the background's reply for a listed kind with no handler.
async function unknown_kind_texts(asked = "strip_find.ask"): Promise<[string, string]> {
  const ask = { v: 1, id: "n1", kind: asked, args: { tab_id: 1 } };
  const without_ask = Object.fromEntries(Object.entries(MODULE_TO_EXTENSION_KINDS).filter(([kind]) => kind !== asked));
  const checked = validate_message_list([ask], without_ask, Date.now());
  assert.ok(checked.ok);
  const data = new Map<string, unknown>([[BROWSER_MODULE_FROM_MODULE_STORAGE_KEY, [ask]]]);
  const session = {
    get: async (key: string | string[]) => Object.fromEntries([key].flat().filter((name) => data.has(name)).map((name) => [name, data.get(name)])),
    set: async (items: Record<string, unknown>) => void Object.entries(items).forEach(([key, value]) => data.set(key, structuredClone(value))),
    remove: async () => undefined,
  };
  const background = create_browser_module({ session: session as never, is_on: async () => true, read_disabled: async () => false, read_keymap: async () => undefined, read_tab_records: async () => ({}), check_args: (() => ({ ok: true })) as never, kinds: { from_module: MODULE_TO_EXTENSION_KINDS, from_extension: EXTENSION_TO_MODULE_KINDS }, handlers: {}, now: () => 0, later: () => undefined });
  background.read_messages();
  await background.tab_changed("0", undefined);
  await background.tab_changed("0", undefined);
  const replies = (data.get(BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY) ?? []) as { error?: string }[];
  return [checked.value.refused[0]!.error, replies[0]!.error!];
}

// The module's reply to the ask, written as the extension would.
async function answer_ask(setup_result: ReturnType<typeof find_setup>, error?: string) {
  const { sent, firefox } = setup_result;
  const ask = sent("strip_find.ask").at(-1)!;
  const list = (plain(firefox.read_holder(BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY) ?? []) as unknown[]).slice(-10);
  firefox.extension_writes(BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY, [...list, { v: 1, sent_at: Date.now(), reply_to: ask.id, ...(error === undefined ? { ok: true } : { ok: false, error }) }]);
  await settle();
  await settle();
}

test("/ in the strip asks the extension for the find line over the selected tab and opens no panel while the ask is pending", async () => {
  const { press, sent, all_tabs_panel, tab_id } = find_setup();
  assert.ok(press("/").prevented);
  await settle();
  assert.deepEqual(sent("strip_find.ask").map((message) => message.args), [{ tab_id }]);
  assert.deepEqual(all_tabs_panel, []);
});

test("keys typed behind / in the strip are held for the line, and an ask the extension refuses gives them back to the strip", async () => {
  const env = find_setup({ one_window_object: true });
  const core = env.firefox.Services.desertfox_browser_module as { claim_line_keys(win: unknown): { take(): string[] } };
  env.press("/");
  for (const key of ["j", "x"]) assert.ok(env.press(key).prevented, key);
  assert.deepEqual(plain(core.claim_line_keys(env.own_window()).take()), ["j", "x"]);
  env.press("/");
  env.press("j");
  await settle();
  await answer_ask(env, "The tab that asked is gone");
  assert.deepEqual(plain(core.claim_line_keys(env.own_window()).take()), []);
});

test("/ in the strip of a private window opens no line, and the strip has its keys back once the extension answered", async () => {
  const env = find_setup({ one_window_object: true });
  const notices: string[] = [];
  const extension = create_strip_find_handlers({ is_private: async () => true, open_line: async () => assert.fail("a line opened"), refuse: async (_tab, message) => notices.push(message), toast: async () => undefined });
  env.press("/");
  assert.ok(env.press("x").prevented);
  await settle();
  // The handler settles after its notice, so the reply is ok.
  await extension["strip_find.ask"](env.sent("strip_find.ask")[0]!.args as never);
  assert.deepEqual(notices, [FIND_PRIVATE_REFUSAL]);
  await answer_ask(env);
  assert.equal(env.press("x").prevented, false);
});

test("/ Escape in the strip, and : Escape that falls through from it, cancel the line on its way", async () => {
  const env = find_setup({ one_window_object: true, written: state({ sidebar_keys: FIND_ROWS, tree: FALL_TREE }) });
  (env.firefox.Services.focus as { activeWindow: unknown }).activeWindow = env.own_window();
  const core = env.firefox.Services.desertfox_browser_module as { take_cancelled_line(win: unknown): boolean };
  for (const key of ["/", ":"]) {
    assert.ok(env.press(key).prevented, key);
    assert.ok(env.press("Escape").prevented, key);
    assert.deepEqual([core.take_cancelled_line(env.own_window()), core.take_cancelled_line(env.own_window())], [true, false], key);
  }
});

test("an extension that does not know the strip find, by either real text, gets the all tabs panel", async () => {
  for (const error of await unknown_kind_texts()) {
    const env = find_setup();
    env.press("/");
    await settle();
    await answer_ask(env, error);
    assert.deepEqual(env.all_tabs_panel, [1], error);
  }
});

test("any other refusal of the ask opens no panel and logs its text once per text", async () => {
  const env = find_setup();
  for (const error of ["the module shut down", "the request is too old", "The tab that asked is gone", "The tab that asked is gone", "Find is off in private tabs"]) {
    env.press("/");
    await settle();
    await answer_ask(env, error);
  }
  assert.deepEqual(env.all_tabs_panel, []);
  const logged = env.firefox.errors.filter((line) => line.includes("the strip find was refused"));
  assert.deepEqual(logged.map((line) => line.split(": ").at(-1)), ["the module shut down", "the request is too old", "The tab that asked is gone", "Find is off in private tabs"]);
});

test("/ in a panel still focuses the search box and asks the extension for nothing", async () => {
  const { panel_doc, focus, press, sent } = find_setup();
  const box = make_node(panel_doc, "moz-input-search");
  focus(panel_row(panel_doc));
  assert.ok(press("/").prevented);
  assert.equal(box.focused, 1);
  assert.deepEqual(sent("strip_find.ask"), []);
});

// Whether the hello lists the sidebar part as off. A missing hello fails the test, so no assertion passes without one.
const sidebar_off = (firefox: { hello(): unknown }) => {
  const hello = firefox.hello() as { off?: string[] } | undefined;
  assert.ok(hello !== undefined, "the module said no hello");
  return (hello.off ?? []).includes("sidebar");
};

test("the module says the strip find in its hello, and a window that closes drops its highlight", async () => {
  const { firefox, search, marks, win, own } = find_setup();
  assert.equal(sidebar_off(firefox), false, "the sidebar part is off in the hello");
  await search("inbox", 0);
  (own as unknown as { fire(type: string, event: unknown): void }).fire("unload", {});
  assert.deepEqual(marks(), ["", "", ""]);
  assert.ok(win);
});

// The sidebar says its part only after its last start step, so a start that fails there leaves it in `off`.
test("a sidebar whose last start step throws stays off in the hello", () => {
  const last_step = "for (const win of Services.wm.getEnumerator(BROWSER)) attach_when_loaded(win);";
  assert.ok(source_of(SIDEBAR_FILE).includes(last_step));
  const { firefox } = setup({ sidebar_patch: (source) => source.replace(last_step, `throw new Error("broken");\n      ${last_step}`) });
  assert.equal(sidebar_off(firefox), true);
  assert.equal(sidebar_off(setup().firefox), false, "the same start without the throw says the part");
});

// ---- `d` on the last shown tab of a window that hides others.

// A strip whose tab `c` is the only shown one. `panel` puts the focus on its open tabs row instead.
function close_setup({ panel = false, ...options }: Parameters<typeof setup>[0] & { panel?: boolean } = {}) {
  const env = setup(panel ? { panel_url: OPEN_TABS_URL, ...options } : { vertical: true, ...options });
  const [a, b, c] = env.strip_tabs.map((node) => tab_in(env.win.gBrowser, { hidden: true }, node)) as unknown as [FakeNode, FakeNode, FakeNode];
  c.hidden = false;
  env.win.gBrowser["tabs"] = [a, b, c];
  env.win.gBrowser.selectedTab = c;
  env.tab_container.ariaFocusableItems = [c];
  env.focus(panel ? panel_row(env.panel_doc, { tabElement: c }) : c);
  const sent = () => (plain(env.firefox.read_holder(BROWSER_MODULE_FROM_MODULE_STORAGE_KEY) ?? []) as Sent[]).filter((message) => message.kind === "tab_close.ask");
  const asked_ids = () => sent().map((message) => message.args);
  async function answer(reply: { ok: boolean; error?: string }) {
    const list = (plain(env.firefox.read_holder(BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY) ?? []) as unknown[]).slice(-10);
    env.firefox.extension_writes(BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY, [...list, { v: 1, sent_at: Date.now(), reply_to: sent().at(-1)!.id, ...reply }]);
    await settle();
    await settle();
  }
  const logged = () => env.firefox.errors.filter((line) => line.includes("the close of a last tab"));
  return { ...env, a, b, c, asked_ids, answer, logged };
}

for (const panel of [false, true]) {
  const place = panel ? "an open tabs row" : "the strip";

  test(`d on ${place} of the last shown tab sends its id alone and closes nothing, also after the ok`, async () => {
    const { press, asked_ids, removed, answer, firefox, c, logged } = close_setup({ panel });
    assert.ok(press("d").prevented);
    assert.deepEqual(asked_ids(), [{ tab_id: firefox.tab_id_of(c) }]);
    await answer({ ok: true });
    assert.deepEqual([removed, logged()], [[], []]);
  });

  test(`d on ${place} of the last shown tab closes it natively for an extension that does not know the ask, by either real text`, async () => {
    for (const error of await unknown_kind_texts("tab_close.ask")) {
      const { press, removed, answer, c } = close_setup({ panel });
      press("d");
      assert.deepEqual(removed, []);
      await answer({ ok: false, error });
      assert.deepEqual(removed, [c], error);
    }
  });
}

test("after the ok the strip's selected tab takes a focus that the closed tab lost, and no focus the user moved", async () => {
  const lost = close_setup();
  lost.press("d");
  lost.win.gBrowser.selectedTab = lost.a;
  lost.main_doc.activeElement = make_node(lost.main_doc, "body");
  (lost.main_doc.commandDispatcher as { focusedElement: unknown }).focusedElement = null;
  await lost.answer({ ok: true });
  assert.equal(lost.a.focused, 1);
  const moved = close_setup();
  moved.press("d");
  moved.win.gBrowser.selectedTab = moved.a;
  moved.focus(moved.page);
  await moved.answer({ ok: true });
  assert.equal(moved.a.focused, 0);
});

test("any other failed reply closes nothing and is logged once per text, and no reply closes nothing", async () => {
  const { press, removed, answer, logged } = close_setup();
  for (const error of ["the request is too old", "the request failed", "the request failed", "the module shut down", "Workspaces are off in private windows"]) {
    press("d");
    await answer({ ok: false, error });
  }
  press("d");
  await settle();
  assert.deepEqual(removed, []);
  assert.deepEqual(logged().map((line) => line.split(": ").at(-1)), ["the request is too old", "the request failed", "the module shut down", "Workspaces are off in private windows"]);
});

test("an ask that reaches nothing closes nothing, and a fresh d asks again", async () => {
  const { press, removed, logged, asked_ids, c } = close_setup({ core_patch: (source) => source.replace("      send(kind, args = {}, on_reply = undefined) {", '      send(kind, args = {}, on_reply = undefined) {\n        if (globalThis.unsent_left-- > 0) return { ok: false, problem: "the module or DesertFox is off" };').replace('"use strict";', '"use strict";\n  globalThis.unsent_left = 1;') });
  assert.ok(press("d").prevented);
  assert.deepEqual([removed, asked_ids(), logged().length], [[], [], 1]);
  press("d");
  assert.deepEqual([removed, asked_ids().length], [[], 1]);
  assert.ok(c);
});

test("a tab that closed before the unknown kind's reply is not closed again", async () => {
  const [error] = await unknown_kind_texts("tab_close.ask");
  for (const patch of [{ closing: true }, { isConnected: false }]) {
    const { press, removed, answer, c } = close_setup();
    press("d");
    Object.assign(c, patch);
    await answer({ ok: false, error });
    assert.deepEqual(removed, [], JSON.stringify(patch));
  }
});

test("a window that shows or hides no other tab, a private window and a tab already closing close natively with no ask", () => {
  const ways: [string, (env: ReturnType<typeof close_setup>) => void][] = [
    ["another shown tab", ({ a }) => (a.hidden = false)],
    ["no hidden tab", ({ win, c }) => (win.gBrowser["tabs"] = [c])],
    ["only closing hidden tabs", ({ a, b }) => ((a.closing = true), (b.closing = true))],
    ["a private window", ({ c }) => Object.assign(c.linkedBrowser as object, { private_browser: true })],
    ["the tab is closing", ({ c }) => (c.closing = true)],
  ];
  for (const [name, change] of ways) {
    const env = close_setup();
    change(env);
    assert.ok(env.press("d").prevented, name);
    assert.deepEqual([env.removed, env.asked_ids()], [[env.c], []], name);
  }
});

for (const panel of [false, true]) {
  test(`d on ${panel ? "the row of " : ""}the last unpinned tab beside pinned ones asks, and on one of two it does not`, () => {
    const last = close_setup({ panel });
    Object.assign(last.a, { hidden: false, pinned: true });
    assert.ok(last.press("d").prevented);
    assert.deepEqual([last.removed, last.asked_ids()], [[], [{ tab_id: last.firefox.tab_id_of(last.c) }]]);
    const one_of_two = close_setup({ panel });
    const { a, b, c, win } = one_of_two;
    Object.assign(a, { hidden: false, pinned: true });
    Object.assign(b, { hidden: false });
    win.gBrowser["tabs"] = [a, b, c, tab_in(win.gBrowser, { hidden: true })];
    assert.ok(one_of_two.press("d").prevented);
    assert.deepEqual([one_of_two.removed, one_of_two.asked_ids()], [[c], []]);
  });
}

test("the last unpinned tab beside a pinned one closes natively when no open tab is hidden", () => {
  for (const rest of [{ hidden: false, pinned: true }, { closing: true }]) {
    const { press, a, b, c, removed, asked_ids } = close_setup();
    Object.assign(a, { hidden: false, pinned: true });
    Object.assign(b, rest);
    press("d");
    assert.deepEqual([removed, asked_ids()], [[c], []], JSON.stringify(rest));
  }
});

test("beside a pinned tab, unpinned tabs that close already do not count as shown", () => {
  const { press, win, a, b, c, removed, asked_ids } = close_setup();
  Object.assign(a, { hidden: false, pinned: true });
  win.gBrowser["tabs"] = [a, b, c, tab_in(win.gBrowser, { closing: true })];
  press("d");
  assert.deepEqual([removed, asked_ids().length], [[], 1]);
});

test("d on a pinned tab closes it natively beside another pinned one, and asks when it is the last shown tab", () => {
  const beside = close_setup();
  Object.assign(beside.a, { hidden: false, pinned: true });
  Object.assign(beside.c, { pinned: true });
  beside.press("d");
  assert.deepEqual([beside.removed, beside.asked_ids()], [[beside.c], []]);
  const alone = close_setup();
  Object.assign(alone.c, { pinned: true });
  alone.press("d");
  assert.deepEqual([alone.removed, alone.asked_ids().length], [[], 1]);
});

test("a shown tab that is closing already does not count as shown", () => {
  const { press, a, removed, asked_ids } = close_setup();
  Object.assign(a, { hidden: false, closing: true });
  press("d");
  assert.deepEqual([removed, asked_ids().length], [[], 1]);
});

test("the repeats of a d that asked are taken and dropped, with the focus in the strip or gone to the page, before and after the reply", async () => {
  const { press, focus, page, a, b, c, removed, asked_ids, answer, win, tab_container } = close_setup();
  press("d");
  for (let repeat = 0; repeat < 3; repeat++) assert.ok(press("d", { repeat: true }).stopped);
  await answer({ ok: true });
  // The other workspace shows, and the closed tab is gone.
  Object.assign(a, { hidden: false });
  Object.assign(b, { hidden: false });
  win.gBrowser["tabs"] = [a, b];
  win.gBrowser.selectedTab = b;
  tab_container.ariaFocusableItems = [a, b];
  focus(b);
  assert.ok(press("d", { repeat: true }).prevented);
  focus(page);
  assert.ok(press("d", { repeat: true }).prevented, "a repeat reached the page of the workspace shown next");
  assert.deepEqual([removed, asked_ids().length], [[], 1]);
  focus(b);
  press("d");
  assert.deepEqual(removed, [b], "a fresh d did not act on the workspace shown next");
  press("d", { repeat: true });
  assert.equal(removed.length, 2, "a held d that asked nothing stopped");
  assert.ok(c);
});

test("the repeats of a d that closed a tab go on in the strip, and are dropped once the focus left the sidebar", () => {
  const { press, focus, page, a, b, c, removed, main_doc, tab_container, win } = close_setup();
  for (const tab of [a, b]) tab.hidden = false;
  tab_container.ariaFocusableItems = [a, b, c];
  tab_container.ariaFocusedItem = c;
  press("d");
  tab_container.ariaFocusedItem = b;
  assert.ok(press("d", { repeat: true }).prevented);
  assert.deepEqual(removed, [c, b], "a held d stopped in the strip");
  focus(page);
  for (let repeat = 0; repeat < 3; repeat++) assert.ok(press("d", { repeat: true }).stopped, "a repeat reached the page");
  focus(a);
  win.gBrowser.selectedTab = a;
  tab_container.ariaFocusedItem = a;
  assert.ok(press("d", { repeat: true }).stopped);
  assert.deepEqual(removed, [c, b], "the repeats went on when the focus came back");
  focus(make_node(main_doc, "body"));
  assert.equal(press("d").prevented, false, "a fresh d in the page was taken");
  assert.equal(press("d", { repeat: true }).prevented, false, "the repeat of a d that closed nothing was taken");
});

test("the repeats of a panel's d are dropped in a search box and outside the panel", () => {
  for (const elsewhere of ["field", "page"]) {
    const env = close_setup({ panel: true });
    env.a.hidden = false;
    env.press("d");
    assert.deepEqual(env.removed, [env.c]);
    env.focus(elsewhere === "page" ? env.page : make_node(env.panel_doc, "input", { type: "search" }));
    assert.ok(env.press("d", { repeat: true }).stopped, elsewhere);
  }
});

test("a fresh d while the ask has no reply asks again, and another fresh key ends the drop", () => {
  const { press, asked_ids, removed } = close_setup();
  press("d");
  press("d");
  assert.equal(asked_ids().length, 2);
  press("j");
  press("d", { repeat: true });
  assert.equal(asked_ids().length, 3);
  assert.deepEqual(removed, []);
});

for (const panel of [false, true]) {
  test(`a fresh d on ${panel ? "the row of " : ""}a tab that was asked for asks again while another tab shows, and never closes it natively`, async () => {
    const { press, a, c, asked_ids, removed, answer, firefox } = close_setup({ panel });
    press("d");
    await answer({ ok: true });
    // The page asks whether to leave, so its tab stays open beside the other workspace.
    Object.assign(a, { hidden: false });
    press("d");
    assert.deepEqual([removed, asked_ids()], [[], [{ tab_id: firefox.tab_id_of(c) }, { tab_id: firefox.tab_id_of(c) }]]);
    await answer({ ok: false, error: "the request failed" });
    assert.deepEqual(removed, []);
  });
}

test("a two-key close row drops the repeats of its last key alone", () => {
  const { press, asked_ids } = close_setup({ written: state({ sidebar_keys: [...SIDEBAR_KEYS.filter(({ id }) => id !== "sidebar.close_item"), { keys: ["x", "d"], id: "sidebar.close_item" }] }) });
  press("x");
  press("d");
  assert.equal(asked_ids().length, 1);
  assert.ok(press("d", { repeat: true }).stopped);
  press("x");
  press("d");
  assert.equal(asked_ids().length, 2);
});

// A second window in the process, whose tabbrowser holds `tabs`.
function other_window(env: ReturnType<typeof setup>, tabs: Partial<FakeTabOf>[]) {
  const removed: unknown[] = [];
  const gBrowser: Record<string, unknown> = { removeTabs: (list: unknown[]) => removed.push(...list) };
  const held = tabs.map((more) => tab_in(gBrowser, more));
  gBrowser["tabs"] = held;
  env.firefox.Services.wm = { getEnumerator: () => [env.win, { closed: false, gBrowser }] };
  return { removed, held };
}

test("d on an open tabs row of another window closes the tab in that window", () => {
  const env = close_setup({ panel: true });
  const other = other_window(env, [{}, {}]);
  env.focus(panel_row(env.panel_doc, { tabElement: other.held[1] }));
  assert.ok(env.press("d").prevented);
  assert.deepEqual([env.removed, other.removed, env.asked_ids()], [[], [other.held[1]], []], "the panel's own window decided the close");
});

test("d on an open tabs row of another window's last shown tab asks for that tab, and the unknown kind's reply closes it there", async () => {
  const env = close_setup({ panel: true });
  const other = other_window(env, [{ hidden: true }, {}]);
  env.focus(panel_row(env.panel_doc, { tabElement: other.held[1] }));
  env.press("d");
  assert.deepEqual([env.removed, other.removed, env.asked_ids()], [[], [], [{ tab_id: env.firefox.tab_id_of(other.held[1]) }]]);
  await env.answer({ ok: false, error: (await unknown_kind_texts("tab_close.ask"))[0] });
  assert.deepEqual([env.removed, other.removed], [[], [other.held[1]]]);
});

test("d on a row whose tab no open window holds goes on to Firefox", () => {
  const env = close_setup({ panel: true });
  env.focus(panel_row(env.panel_doc, { tabElement: { localName: "tab", linkedBrowser: {} } }));
  assert.equal(env.press("d").prevented, false);
  assert.deepEqual([env.removed, env.asked_ids()], [[], []]);
});

test("with the module's pref off d is not taken, asks nothing and closes nothing", () => {
  const { firefox, press, removed, asked_ids } = close_setup();
  firefox.set_pref(false);
  assert.equal(press("d").prevented, false);
  assert.deepEqual([removed, asked_ids()], [[], []]);
});

// ---- The selection in the vertical strip: Space, J, K, Escape and the tab keys that act on the selection.

// Six tabs: t0 pinned, t1, then a group of t2 and t3 with its label, t4, and a collapsed group of t5 and t6 that shows its label only. The fake keeps Firefox's selection and moves.
function selection_setup(options: Parameters<typeof setup>[0] = {}) {
  const env = range_setup({ written: range_state({ sidebar_keys: [...SELECT_ROWS, { keys: ["v"], id: "sidebar.visual" }] }), ...options });
  const { win, main_doc, tab_container, firefox } = env;
  const tab = (name: string) => make_node(main_doc, "tab", { id: name, inside: "tabbrowser-tabs", pinned: false, multiselected: false });
  const tabs = ["t0", "t1", "t2", "t3", "t4"].map(tab);
  const hidden = ["t5", "t6"].map(tab);
  tabs[0]!.pinned = true;
  const open_group = { collapsed: false, labelElement: null as FakeNode | null };
  const open_label = make_node(main_doc, "label", { id: "open-label", inside: "tabbrowser-tabs", group: open_group, click() {} });
  const closed_group = { collapsed: true, labelElement: null as FakeNode | null };
  const closed_label = make_node(main_doc, "label", { id: "closed-label", inside: "tabbrowser-tabs", group: closed_group, click() {} });
  open_group.labelElement = open_label;
  closed_group.labelElement = closed_label;
  tabs[2]!.group = open_group;
  tabs[3]!.group = open_group;
  hidden.forEach((each) => (each.group = closed_group));
  const items: FakeNode[] = [tabs[0]!, tabs[1]!, open_label, tabs[2]!, tabs[3]!, tabs[4]!, closed_label];
  const by_name = (name: string) => [...tabs, ...hidden, open_label, closed_label].find((node) => node.id === name)!;
  Object.defineProperty(tab_container, "ariaFocusableItems", { get: () => items, configurable: true });
  const gb = win.gBrowser as Record<string, unknown>;
  // As in Firefox, a tab switch clears the selection.
  let active = gb["selectedTab"];
  Object.defineProperty(gb, "selectedTab", {
    get: () => active,
    set: (each) => {
      active = each;
      [...tabs, ...hidden].forEach((other) => (other.multiselected = false));
    },
    configurable: true,
  });
  Object.defineProperty(gb, "selectedTabs", {
    get: () => [...tabs, ...hidden].filter((each) => each.multiselected || each === gb["selectedTab"]).sort((a, b) => order().indexOf(a) - order().indexOf(b)),
    configurable: true,
  });
  Object.assign(gb, {
    addToMultiSelectedTabs: (each: FakeNode) => void (each.multiselected = true),
    removeFromMultiSelectedTabs: (each: FakeNode) => void (each.multiselected = false),
    clearMultiSelectedTabs: () => [...tabs, ...hidden].forEach((each) => (each.multiselected = false)),
  });
  // The strip's order with the hidden group's tabs after their label.
  const order = () => items.flatMap((item) => (item === closed_label ? [item, ...hidden] : [item]));
  const moves: [string, string, string][] = [];
  const move = (before: boolean) => (list: FakeNode[], target: FakeNode | typeof open_group | typeof closed_group) => {
    const group_of_target = target === open_group || target === closed_group;
    for (const each of list) items.splice(items.indexOf(each), 1);
    const span = items.map((item, index) => (item.group === target ? index : -1)).filter((index) => index >= 0);
    const at = group_of_target ? (before ? span[0]! : span.at(-1)! + 1) : items.indexOf(target as FakeNode) + (before ? 0 : 1);
    items.splice(at, 0, ...list);
    for (const each of list) moves.push([each.id, before ? "before" : "after", group_of_target ? (target === open_group ? "open-group" : "closed-group") : (target as FakeNode).id]);
  };
  Object.assign(gb, { moveTabsBefore: move(true), moveTabsAfter: move(false) });
  const names = () => items.map((item) => item.id);
  const selected_tabs = () => (gb["selectedTabs"] as FakeNode[]).filter((each) => each !== gb["selectedTab"]).map((each) => each.id);
  // The active tab is `active`, the strip holds the focus on it, and the strip's own focus sits on `item`.
  const at = (active: string, item = active) => {
    gb["selectedTab"] = by_name(active);
    env.focus(by_name(active));
    tab_container.ariaFocusedItem = by_name(item);
  };
  return { ...env, items, tabs, hidden, open_label, closed_label, by_name, names, selected_tabs, moves, at, firefox };
}

test("Space selects the focused tab and deselects it again, and the key does nothing on the active tab or a group label", () => {
  const { at, press, selected_tabs, by_name, tab_container } = selection_setup();
  at("t1", "t3");
  assert.ok(press("Space").prevented);
  assert.deepEqual(selected_tabs(), ["t3"]);
  tab_container.ariaFocusedItem = by_name("t4");
  press("Space");
  assert.deepEqual(selected_tabs(), ["t3", "t4"]);
  press("Space");
  assert.deepEqual(selected_tabs(), ["t3"]);
  tab_container.ariaFocusedItem = by_name("t1");
  assert.ok(press("Space").prevented);
  assert.equal(by_name("t1").multiselected, false, "the active tab was selected, so deselecting it would switch tabs");
  tab_container.ariaFocusedItem = by_name("open-label");
  assert.ok(press("Space").prevented);
  assert.deepEqual(selected_tabs(), ["t3"]);
});

test("Space and J fall through in a panel, where only the strip has a selection", () => {
  const env = selection_setup();
  env.focus(panel_row(env.panel_doc));
  assert.equal(env.press("Space").prevented, false);
  assert.equal(env.press("J").prevented, false);
  assert.deepEqual(env.names(), ["t0", "t1", "open-label", "t2", "t3", "t4", "closed-label"]);
});

test("J and K step a tab over a whole group, collapsed or open, and stop at the end of the strip", () => {
  const { at, press, names, tab_container, by_name, moves } = selection_setup();
  at("t1");
  assert.ok(press("J").prevented);
  assert.deepEqual(moves, [["t1", "after", "open-group"]]);
  assert.deepEqual(names(), ["t0", "open-label", "t2", "t3", "t1", "t4", "closed-label"]);
  assert.equal(tab_container.ariaFocusedItem, by_name("t1"), "the focus did not follow the moved tab");
  press("J");
  press("J");
  assert.equal(names().at(-1), "t1", "the tab did not step over the collapsed group");
  const before = moves.length;
  assert.ok(press("J").prevented, "J at the end was left to Firefox");
  assert.equal(moves.length, before);
  assert.equal(tab_container.ariaFocusedItem, by_name("t1"));
  press("K");
  assert.deepEqual(moves.at(-1), ["t1", "before", "closed-group"]);
});

test("a tab never changes group: the first and the last tab of a group stay in it, and a group label takes J and K and does nothing", () => {
  const { at, press, names, by_name, moves, tab_container } = selection_setup();
  const before = names();
  at("t1", "t2");
  assert.ok(press("K").prevented);
  at("t1", "t3");
  assert.ok(press("J").prevented);
  at("t1", "open-label");
  assert.ok(press("J").prevented && press("K").prevented);
  assert.deepEqual([names(), moves], [before, []]);
  tab_container.ariaFocusedItem = by_name("t3");
  press("K");
  assert.deepEqual(names().slice(2, 5), ["open-label", "t3", "t2"], "two tabs of one group swap");
});

test("a move stops at the pinned edge in both directions", () => {
  const { at, press, names, moves } = selection_setup();
  const before = names();
  at("t0");
  assert.ok(press("J").prevented);
  at("t1");
  assert.ok(press("K").prevented);
  assert.deepEqual([names(), moves], [before, []]);
});

test("J and K move every selected tab one place and keep the gaps, and stop as a whole when one is at the end or at a group edge", () => {
  const env = selection_setup();
  const { at, press, names, items, tabs, by_name, tab_container } = env;
  tabs[2]!.group = undefined;
  tabs[3]!.group = undefined;
  items.splice(0, items.length, tabs[1]!, tabs[2]!, tabs[3]!, tabs[4]!);
  at("t1", "t3");
  press("Space");
  assert.deepEqual(env.selected_tabs(), ["t3"]);
  tab_container.ariaFocusedItem = by_name("t4");
  assert.ok(press("J").prevented);
  assert.deepEqual(names(), ["t2", "t1", "t4", "t3"], "the selected t1 and t3 each moved one place down, and the focused t4 went up between them");
  assert.equal(tab_container.ariaFocusedItem, by_name("t4"), "the focus stayed on its own row");
  press("J");
  assert.deepEqual(names(), ["t2", "t1", "t4", "t3"], "t3 is at the end, so no tab moved");
  press("K");
  assert.deepEqual(names(), ["t1", "t2", "t3", "t4"]);
  press("K");
  assert.deepEqual(names(), ["t1", "t2", "t3", "t4"], "t1 is first, so no tab moved");
});

test("3J and 3K move the focused tab three places, over groups as three presses do, and the focus stays on its row", () => {
  const { at, press, names, moves, tab_container, by_name } = selection_setup();
  at("t1");
  press("3");
  assert.ok(press("J").prevented);
  assert.deepEqual(moves.map(([, side]) => side), ["after", "after", "after"]);
  assert.deepEqual(names(), ["t0", "open-label", "t2", "t3", "t4", "closed-label", "t1"]);
  assert.equal(tab_container.ariaFocusedItem, by_name("t1"));
  press("3");
  press("K");
  assert.equal(moves.length, 6, "three more moves up");
  assert.equal(names()[1], "t1");
});

test("a huge count on J stays bounded and stops at the end of the strip, and a count at the pinned edge or a group edge moves nothing", () => {
  const { at, press, names, moves } = selection_setup();
  at("t1");
  for (const digit of ["9", "9", "9", "9", "9", "9"]) press(digit);
  assert.ok(press("J").prevented);
  assert.equal(names().at(-1), "t1", "the tab ended at the last place");
  assert.ok(moves.length <= 100, `${moves.length} moves`);
  const before = names();
  const count = moves.length;
  press("5");
  press("J");
  assert.deepEqual([names(), moves.length], [before, count], "at the end, nothing moves");
  at("t0");
  press("4");
  assert.ok(press("J").prevented);
  at("t1", "t2");
  press("4");
  assert.ok(press("K").prevented);
  assert.deepEqual(names(), before, "the pinned edge and the group edge hold under a count");
});

test("a count moves every selected tab that many places", () => {
  const env = selection_setup();
  const { at, press, names, items, tabs, by_name, tab_container } = env;
  tabs[2]!.group = undefined;
  tabs[3]!.group = undefined;
  items.splice(0, items.length, tabs[1]!, tabs[2]!, tabs[3]!, tabs[4]!);
  at("t1", "t1");
  tab_container.ariaFocusedItem = by_name("t2");
  press("Space");
  tab_container.ariaFocusedItem = by_name("t1");
  press("2");
  press("J");
  assert.deepEqual(names(), ["t3", "t4", "t1", "t2"]);
});

test("a selection that includes a tab at a group edge moves nothing", () => {
  const { at, press, names, by_name, tab_container } = selection_setup();
  at("t1", "t3");
  press("Space");
  tab_container.ariaFocusedItem = by_name("t4");
  press("Space");
  const before = names();
  assert.ok(press("J").prevented);
  assert.deepEqual(names(), before, "t3 cannot leave its group, so t4 and t1 stayed");
});

test("the first Escape clears the selection and the second leaves the sidebar", () => {
  const { at, press, selected_tabs, by_name, tab_container, page } = selection_setup();
  at("t1", "t3");
  press("Space");
  tab_container.ariaFocusedItem = by_name("t4");
  press("Space");
  assert.deepEqual(selected_tabs(), ["t3", "t4"]);
  assert.ok(press("Escape").prevented);
  assert.deepEqual([selected_tabs(), page.focused], [[], 0]);
  assert.ok(press("Escape").prevented);
  assert.equal(page.focused, 1);
});

test("a tab key with a selection sends the range's start and then the key at once, closes nothing itself, and the range ends with the reply", async () => {
  const { at, press, selected_tabs, by_name, tab_container, runs, kinds, answer, removed } = selection_setup();
  at("t1", "t3");
  press("Space");
  tab_container.ariaFocusedItem = by_name("t4");
  press("Space");
  assert.ok(press("d").prevented);
  await settle();
  assert.deepEqual([kinds(), runs(), removed], [["tab_range.start", "tab_range.key"], [{ keys: "v" }, { keys: "d" }], []], "d closed the one tab, or a key waited for a reply");
  assert.deepEqual(selected_tabs(), ["t3", "t4"], "the module changed the selection itself");
  await answer(true, "off");
  tab_container.ariaFocusedItem = by_name("t1");
  press("j");
  assert.equal(tab_container.ariaFocusedItem, by_name("open-label"), "j after the action moved no focus, so the range stayed");
});

test("a refused tab key ends the module's range too, so the next j moves the focus, and the selection stays", async () => {
  const { at, press, selected_tabs, by_name, tab_container, answer, runs } = selection_setup();
  at("t1", "t3");
  press("Space");
  press("p");
  await settle();
  await answer(false);
  assert.deepEqual(selected_tabs(), ["t3"]);
  tab_container.ariaFocusedItem = by_name("t1");
  press("j");
  assert.equal(tab_container.ariaFocusedItem, by_name("open-label"));
  assert.deepEqual(runs(), [{ keys: "v" }, { keys: "p" }]);
});

test("a two-key tab row with a selection takes the sidebar's held g", async () => {
  const { at, press, runs } = selection_setup();
  at("t1", "t3");
  press("Space");
  assert.ok(press("g").prevented);
  assert.ok(press("a").prevented);
  await settle();
  assert.deepEqual(runs(), [{ keys: "v" }, { keys: "g a" }]);
});

test("with a selection a key after the first key of a two-key row that the row does not bind is spent, for the module's own held key and the sidebar's g, and gg stays the sidebar's", async () => {
  const written = range_state({ sidebar_keys: [...SELECT_ROWS, { keys: ["v"], id: "sidebar.visual" }], tab_range_keys: [...RANGE_KEYS.filter(({ keys }) => keys[0] !== "w"), { keys: ["w", "m"], kind: "act" }] });
  for (const first of ["w", "g"]) {
    const env = selection_setup({ written });
    env.at("t1", "t3");
    env.press("Space");
    assert.ok(env.press(first).prevented);
    assert.ok(env.press("d").prevented, `${first}d reached the sidebar`);
    await settle();
    assert.deepEqual([env.kinds(), env.removed, pending_of(env)], [[], [], null], `${first}d acted`);
  }
  const env = selection_setup({ written });
  env.at("t1", "t3");
  env.press("Space");
  env.press("g");
  env.press("g");
  await settle();
  assert.deepEqual(env.kinds(), [], "gg started a range");
});

test("with a selection the key of help.whichkey after a first key draws the sidebar list and ends the pending key, and another stray key stays spent", async () => {
  const written = range_state({ tree: LIST_TREE, sidebar_keys: [...SELECT_ROWS, { keys: ["v"], id: "sidebar.visual" }] });
  const env = selection_setup({ written });
  const lists = watch_lists(env);
  env.at("t1", "t3");
  env.press("Space");
  env.press("g");
  assert.ok(env.press("?", { altKey: true }).prevented);
  assert.deepEqual([lists, pending_of(env)], [["keymap:sidebar"], null], "the list was not drawn, or the g stayed pending");
  env.press("g");
  env.press("a");
  await settle();
  assert.deepEqual(env.runs(), [{ keys: "v" }, { keys: "g a" }], "the next key did not start fresh");
  const spent = selection_setup({ written });
  const spent_lists = watch_lists(spent);
  spent.at("t1", "t3");
  spent.press("Space");
  spent.press("g");
  spent.press("d");
  assert.ok(spent.press("d", { repeat: true }).prevented, "the stray d was not spent");
  assert.deepEqual([spent_lists, spent.kinds()], [[], []]);
});

test("with a selection the auto-repeat of a held first key or of a spent key does nothing, and a held d that was not spent still acts", async () => {
  const written = range_state({ sidebar_keys: [...SELECT_ROWS, { keys: ["v"], id: "sidebar.visual" }], tab_range_keys: [...RANGE_KEYS.filter(({ keys }) => keys[0] !== "w"), { keys: ["w", "m"], kind: "act" }] });
  const env = selection_setup({ written });
  env.at("t1", "t3");
  env.press("Space");
  env.press("w");
  env.press("w", { repeat: true });
  assert.deepEqual(pending_of(env), { keys: ["w"], source: "range" }, "the repeat of w dropped the prefix");
  env.press("d");
  env.press("d", { repeat: true });
  env.press("w");
  env.press("Escape");
  env.press("Escape", { repeat: true });
  await settle();
  assert.deepEqual([env.kinds(), env.removed, env.selected_tabs()], [[], [], ["t3"]], "a repeat acted on the selection");
  env.press("d");
  await settle();
  assert.deepEqual(env.kinds(), ["tab_range.start", "tab_range.key"], "a fresh d does not act");
});

test("with a selection the auto-repeat of the sidebar's held g keeps it held, d is then spent, and a second g press still makes gg", async () => {
  const env = selection_setup({ written: range_state({ sidebar_keys: [...SELECT_ROWS, { keys: ["v"], id: "sidebar.visual" }] }) });
  env.at("t1", "t3");
  env.press("Space");
  env.press("g");
  for (let again = 0; again < 3; again++) assert.ok(env.press("g", { repeat: true }).prevented);
  env.press("d");
  await settle();
  assert.deepEqual([env.kinds(), env.removed], [[], []], "a held g then d acted on the selection");
  env.press("g");
  assert.ok(env.press("g").prevented);
  await settle();
  assert.deepEqual([env.kinds(), pending_of(env)], [[], null], "gg did not stay the sidebar's");
});

test("with a selection gp and gr run as without a selection and act on no selected tab", async () => {
  const tree = { children: { g: { children: { p: "forward", r: "forward" } } } };
  const written = range_state({ tree, sidebar_keys: [...SELECT_ROWS, { keys: ["v"], id: "sidebar.visual" }], tab_range_keys: [...RANGE_KEYS, { keys: ["r"], kind: "act" }] });
  const env = selection_setup({ written });
  const runs = () => (plain(env.firefox.read_holder(BROWSER_MODULE_FROM_MODULE_STORAGE_KEY) ?? []) as { kind?: string; args?: unknown }[]).filter((message) => message.kind === "run").map((message) => message.args);
  env.at("t1", "t3");
  env.press("Space");
  press_all(env.press, "gp");
  press_all(env.press, "gr");
  await settle();
  assert.deepEqual([runs(), env.kinds()], [[{ keys: "g p", count: 0 }, { keys: "g r", count: 0 }], []], "gp or gr acted on the selection");
});

test("with a selection a pair that normal mode binds runs as without a selection: gt and 3gt reach the walk, and gd stays spent", async () => {
  const written = range_state({ tree: ONCE_TREE, sidebar_keys: [...SELECT_ROWS, { keys: ["v"], id: "sidebar.visual" }] });
  const env = selection_setup({ written });
  const runs = () => (plain(env.firefox.read_holder(BROWSER_MODULE_FROM_MODULE_STORAGE_KEY) ?? []) as { kind?: string; args?: unknown }[]).filter((message) => message.kind === "run").map((message) => message.args);
  env.at("t1", "t3");
  env.press("Space");
  env.press("g");
  assert.ok(env.press("t").prevented);
  assert.deepEqual(runs(), [{ keys: "g t", count: 0 }]);
  press_all(env.press, "3gt");
  assert.deepEqual(runs().at(-1), { keys: "g t", count: 3 });
  env.press("g");
  env.press("d");
  await settle();
  assert.deepEqual([runs().length, env.kinds(), env.removed], [2, [], []], "gd acted");
});

test("the first key of a two-key tab row with a selection shows as the range's pending key until its second key, a key off the row or a focus move", async () => {
  const ends: [string, (env: ReturnType<typeof selection_setup>) => unknown][] = [
    ["wm", (env) => env.press("m")],
    ["Escape", (env) => env.press("Escape")],
    ["a tab switch", (env) => env.strip_events.fire("TabSelect", key_event("TabSelect"))],
    ["a focus move", (env) => env.focus(env.page)],
  ];
  for (const [why, end] of ends) {
    const env = selection_setup({ written: range_state({ sidebar_keys: [...SELECT_ROWS, { keys: ["v"], id: "sidebar.visual" }], tab_range_keys: [...RANGE_KEYS.filter(({ keys }) => keys[0] !== "w"), { keys: ["w", "m"], kind: "act" }] }) });
    env.at("t1", "t3");
    env.press("Space");
    assert.ok(env.press("w").prevented);
    assert.deepEqual(pending_of(env), { keys: ["w"], source: "range" }, why);
    await end(env);
    assert.equal(pending_of(env), null, why);
    await settle();
    assert.deepEqual(env.runs(), why === "wm" ? [{ keys: "v" }, { keys: "w m" }] : [], why);
  }
});

test("with no select row in the table the tab keys keep their old meaning even with a selection", async () => {
  const env = selection_setup({ written: range_state() });
  env.at("t1", "t3");
  env.by_name("t4").multiselected = true;
  assert.ok(env.press("d").prevented);
  assert.deepEqual([env.runs(), env.removed], [[], [env.by_name("t3")]]);
});

test("v with a selection puts them back after the switch to the focused tab and sends the start and the moves at once", async () => {
  const { at, press, selected_tabs, runs } = selection_setup();
  at("t1", "t4");
  press("Space");
  assert.ok(press("v").prevented);
  assert.deepEqual(selected_tabs(), ["t1"], "the selection did not survive the switch to t4, where the extension's start reads them");
  press("j");
  press("j");
  await settle();
  assert.deepEqual(runs(), [{ keys: "v" }, { keys: "j" }, { keys: "j" }]);
});

test("with no selection d still closes the focused tab, and the module says the strip_marks feature in its hello", () => {
  const env = selection_setup();
  env.at("t1", "t3");
  assert.ok(env.press("d").prevented);
  assert.deepEqual(env.removed, [env.by_name("t3")]);
  assert.equal(sidebar_off(env.firefox), false, "the sidebar part is off in the hello");
});

// The list focus the sidebar feature lends the pane feature, with the window in front.
function list_setup(options: Parameters<typeof setup>[0] = {}) {
  const env = setup(options);
  (env.firefox.Services as Record<string, unknown>).focus = { activeWindow: env.win };
  const core = env.firefox.Services.desertfox_browser_module as { sidebar_lists(): { focus(win: unknown): boolean; drop(win: unknown): void } };
  const body = make_node(env.panel_doc, "body");
  const box = make_node(env.panel_doc, "input", { type: "search", blur: () => env.focus(body) });
  env.focus(box);
  const turn = () => env.timers.splice(0).forEach((run) => run());
  return { ...env, box, body, turn, lists: core.sidebar_lists() };
}

test("the list focus moves from the search box to the list at once", () => {
  const { win, panel_doc, lists, timers } = list_setup();
  const row = panel_row(panel_doc);
  assert.equal(lists.focus(win), true);
  assert.equal(panel_doc.activeElement, row);
  assert.equal(timers.length, 0);
});

test("with no list yet the search box lets go at once, and the list takes the focus when it renders", () => {
  const { win, panel_doc, lists, body, turn } = list_setup();
  assert.equal(lists.focus(win), true);
  assert.equal(panel_doc.activeElement, body);
  turn();
  const row = panel_row(panel_doc);
  turn();
  assert.equal(panel_doc.activeElement, row);
});

test("a panel that stays empty stops the wait and keeps the focus out of the search box", () => {
  const { win, panel_doc, lists, body, run_timers, timers } = list_setup();
  lists.focus(win);
  run_timers();
  assert.equal(timers.length, 0);
  assert.equal(panel_doc.activeElement, body);
});

test("the wait for a list ends when the focus goes to the page or the search box, the window goes, or it is dropped", () => {
  const ends: [string, (env: ReturnType<typeof list_setup>) => unknown][] = [
    ["page", (env) => env.focus(env.page)],
    ["search box", (env) => env.focus(env.box)],
    ["another window", (env) => ((env.firefox.Services as Record<string, unknown>).focus = { activeWindow: null })],
    ["closed window", (env) => (env.win.closed = true)],
    ["panel gone", (env) => (env.panel_doc.documentURI = "about:blank")],
    ["drop", (env) => env.lists.drop(env.win)],
    ["unload", (env) => env.own.fire("unload", key_event("unload"))],
  ];
  for (const [what, end] of ends) {
    const env = list_setup();
    env.lists.focus(env.win);
    end(env);
    const row = panel_row(env.panel_doc);
    env.run_timers();
    assert.equal(row.focused, 0, what);
    assert.equal(env.timers.length, 0, what);
  }
});

test("the list focus leaves Customize and a panel outside the table alone", () => {
  for (const panel_url of [CUSTOMIZE_URL, "chrome://browser/content/webext-panels.xhtml", "chrome://browser/content/genai/chat.html"]) {
    const { win, panel_doc, box, lists } = list_setup({ panel_url });
    panel_row(panel_doc);
    assert.equal(lists.focus(win), false, panel_url);
    assert.equal(panel_doc.activeElement, box, panel_url);
  }
});

// ---- The window keys (the core's `window_keys`), whose listener comes before the sidebar's own.

const WINDOW_KEYS = [{ key: "<A-h>", op: "pane.focus_toward", direction: "left" }];
// The fake window's own files see it through another object than the sidebar does, which Firefox does not do. The core listens with the sidebar's.
const same_window = (source: string) => source.replace("        listen_window_keys(win);\n", "        listen_window_keys([...Services.wm.getEnumerator(null)][0]);\n");
function window_key_setup(options: Parameters<typeof setup>[0] = {}) {
  const env = once_setup({ core_patch: same_window, ...options });
  const moves: string[] = [];
  (env.core as unknown as { define_window_op(op: string, run: (win: unknown, direction: string) => unknown): void }).define_window_op("pane.focus_toward", (_win, direction) => (moves.push(direction), { ok: true }));
  return { ...env, moves, chord: () => env.press("h", { altKey: true }) };
}

test("a window key ends the sidebar's one-shot walk and its held first keys without acting, and moves", async () => {
  const env = window_key_setup({ written: state({ tree: E_TREE, window_keys: WINDOW_KEYS }) });
  const { panel_doc, focus, press, held, moves, chord, runs, typed, run_timers } = env;
  focus(panel_row(panel_doc));
  press("e");
  assert.equal(held(), "sidebar_once");
  const event = chord();
  assert.ok(event.prevented && !event.stopped);
  assert.deepEqual([held(), moves], [undefined, ["left"]]);
  press("J", { shiftKey: true });
  await settle();
  assert.deepEqual(runs(), [], "the J after the chord is no eJ");
  press("g");
  chord();
  press("g");
  run_timers();
  assert.deepEqual(typed, [], "the g before the chord made no gg");
  assert.deepEqual(moves, ["left", "left"]);
});

test("a window key keeps the hold of a sidebar key that opens the command line, and moves nothing", () => {
  const { panel_doc, focus, press, held, moves, chord } = window_key_setup({ written: state({ tree: { children: { ":": "forward" }, line_keys: [":"] }, window_keys: WINDOW_KEYS }) });
  focus(panel_row(panel_doc));
  press(":");
  assert.equal(held(), "sidebar_once");
  const event = chord();
  assert.ok(event.prevented && !event.stopped);
  assert.deepEqual([held(), moves], ["sidebar_once", []]);
});

test("a panel's search box and the vertical strip give a window key up too", () => {
  const panel = window_key_setup({ written: state({ window_keys: WINDOW_KEYS }) });
  panel.focus(make_node(panel.panel_doc, "input", { type: "search" }));
  assert.ok(panel.chord().prevented);
  const strip = window_key_setup({ written: state({ window_keys: WINDOW_KEYS }), vertical: true });
  strip.focus(strip.strip_tabs[0]!);
  assert.ok(strip.chord().prevented);
  assert.deepEqual([panel.moves, strip.moves], [["left"], ["left"]]);
});

// ---- d copies the focused strip tab, x closes, D does nothing, and the repeats of a key that acted are spent.

const TAB_KEY_ROWS = [...SIDEBAR_KEYS.filter(({ keys }) => keys[0] !== "d"), { keys: ["d"], id: "sidebar.duplicate" }, { keys: ["x"], id: "sidebar.close_item" }, { keys: ["D"], id: "sidebar.inert" }];
// The normal keys d, x and D would reach without the sidebar's rows: each goes to the extension as a run.
const TAB_KEY_TREE = { children: { d: { children: { d: "forward" } }, x: { children: { x: "forward" } }, D: "forward", u: "forward", U: "forward" }, line_keys: [] };

function tab_keys_setup(options: Parameters<typeof setup>[0] = {}) {
  const env = setup({ vertical: true, written: state({ sidebar_keys: TAB_KEY_ROWS, tree: TAB_KEY_TREE }), ...options });
  (env.firefox.Services.focus as { activeWindow: unknown }).activeWindow = env.win;
  const copies: [string, boolean, Record<string, unknown>][] = [];
  // Firefox puts the strip's focus on the new tab, so the module has to put it back on the tab it copied.
  const copy_holds_focus = (tab: FakeNode, restore: boolean, more: Record<string, unknown>) => {
    copies.push([tab.id, restore, more]);
    env.tab_container.ariaFocusedItem = env.strip_tabs.find((other) => other !== tab) ?? null;
  };
  Object.assign(env.win.gBrowser, { tabs: env.strip_tabs, duplicateTab: copy_holds_focus });
  const walk_runs = () => (plain(env.firefox.read_holder(BROWSER_MODULE_FROM_MODULE_STORAGE_KEY) ?? []) as { kind?: string; args?: Record<string, unknown> }[]).filter((message) => message.kind === "run").map((message) => message.args);
  return { ...env, copies, walk_runs };
}

test("d copies the focused strip tab in the background right after it, switches no tab and keeps the strip's focus, and a group label takes no copy", () => {
  const { win, strip_tabs, label, tab_container, copies, focus, press, removed, walk_runs } = tab_keys_setup();
  win.gBrowser.selectedTab = strip_tabs[0];
  focus(strip_tabs[0]!);
  tab_container.ariaFocusedItem = strip_tabs[1]!;
  assert.ok(press("d").prevented);
  assert.deepEqual(plain(copies), [["b", true, { inBackground: true, tabIndex: 2 }]]);
  assert.equal(win.gBrowser.selectedTab, strip_tabs[0], "d switched tabs");
  assert.equal(tab_container.ariaFocusedItem, strip_tabs[1], "d moved the strip's focus");
  tab_container.ariaFocusedItem = label;
  assert.equal(press("d").prevented, false);
  assert.deepEqual([copies.length, removed, walk_runs()], [1, [], []]);
});

test("a held d copies once, and the next fresh d copies again", () => {
  const { win, strip_tabs, tab_container, copies, focus, press, walk_runs } = tab_keys_setup();
  win.gBrowser.selectedTab = strip_tabs[0];
  focus(strip_tabs[0]!);
  tab_container.ariaFocusedItem = strip_tabs[2]!;
  press("d");
  for (let repeat = 0; repeat < 3; repeat++) assert.ok(press("d", { repeat: true }).prevented, "a repeat of d went on to Firefox");
  assert.equal(copies.length, 1, "a held d copied on every repeat");
  press("d");
  assert.deepEqual([copies.length, walk_runs()], [2, []]);
});

test("x closes the focused strip tab, and D takes the key and does nothing, so normal mode's D never closes the active tab", () => {
  const { win, strip_tabs, tab_container, copies, focus, press, removed, walk_runs } = tab_keys_setup();
  win.gBrowser.selectedTab = strip_tabs[0];
  focus(strip_tabs[0]!);
  tab_container.ariaFocusedItem = strip_tabs[2]!;
  assert.ok(press("D").prevented);
  assert.ok(press("D", { repeat: true }).prevented);
  assert.deepEqual([removed, copies, walk_runs()], [[], [], []], "D acted or fell to normal mode");
  assert.ok(press("x").prevented);
  assert.deepEqual(removed, [strip_tabs[2]]);
});

test("in the open tabs panel x closes the row and d does nothing, and in history and bookmarks x, d and D close nothing and fall to no normal key", () => {
  const open_tabs = tab_keys_setup({ vertical: false, panel_url: OPEN_TABS_URL });
  const row_tab = tab_in(open_tabs.win.gBrowser);
  open_tabs.focus(panel_row(open_tabs.panel_doc, { tabElement: row_tab }));
  assert.equal(open_tabs.press("d").prevented, false);
  assert.deepEqual([open_tabs.removed, open_tabs.copies], [[], []]);
  assert.ok(open_tabs.press("x").prevented);
  assert.deepEqual(open_tabs.removed, [row_tab]);
  for (const panel_url of [HISTORY_URL, BOOKMARKS_URL]) {
    const { panel_doc, focus, press, removed, copies, typed, run_timers, walk_runs, firefox, win } = tab_keys_setup({ vertical: false, panel_url });
    focus(panel_row(panel_doc, { tabElement: row_tab }));
    for (const key of ["x", "x", "d", "d"]) assert.equal(press(key).prevented, false, `${panel_url} ${key}`);
    assert.ok(press("D").prevented, `${panel_url} D`);
    run_timers();
    const held = (firefox.Services.desertfox_browser_module as { keys_held_by(at: unknown): unknown }).keys_held_by(win);
    assert.deepEqual([removed, copies, typed, walk_runs(), held], [[], [], [], [], undefined], panel_url);
  }
});

test("the module says strip_tab_keys in its hello", () => {
  const { firefox } = tab_keys_setup();
  assert.equal(sidebar_off(firefox), false, "the sidebar part is off in the hello");
});

test("in a range J and K move the selected tabs and D does nothing, and the range goes on", async () => {
  const written = range_state({ sidebar_keys: [...SELECT_ROWS, { keys: ["v"], id: "sidebar.visual" }, { keys: ["D"], id: "sidebar.inert" }] });
  const { at, press, by_name, tab_container, runs, moves } = selection_setup({ written });
  at("t1", "t4");
  assert.ok(press("v").prevented);
  await settle();
  tab_container.ariaFocusedItem = by_name("t4");
  assert.ok(press("J").prevented);
  assert.ok(press("D").prevented);
  assert.ok(press("K").prevented);
  assert.ok(press("j").prevented);
  await settle();
  assert.deepEqual(runs().map((args) => args?.["keys"]), ["v", "j"], "J, K or D ended the range");
  assert.deepEqual(moves, [["t4", "after", "closed-group"], ["t4", "before", "closed-group"]]);
});

test("the repeats of a held range action are spent until the next fresh key: before the reply, and after it when the range is over", async () => {
  const written = range_state({ tree: TAB_KEY_TREE, tab_range_keys: [...RANGE_KEYS, { keys: ["u"], kind: "act" }, { keys: ["x"], kind: "act" }] });
  const env = range_setup({ written });
  (env.firefox.Services.focus as { activeWindow: unknown }).activeWindow = env.win;
  const walk_runs = () => (plain(env.firefox.read_holder(BROWSER_MODULE_FROM_MODULE_STORAGE_KEY) ?? []) as { kind?: string }[]).filter((message) => message.kind === "run");
  for (const key of ["u", "x"]) {
    await env.start();
    assert.ok(env.press(key).prevented);
    assert.ok(env.press(key, { repeat: true }).prevented);
    await settle();
    await env.answer(true, "off");
    for (let repeat = 0; repeat < 3; repeat++) assert.ok(env.press(key, { repeat: true }).prevented, `a repeat of ${key} went on`);
    await settle();
  }
  assert.deepEqual(env.runs().map((args) => args?.["keys"]), ["v", "u", "v", "x"], "a repeat went to the range again");
  assert.deepEqual([walk_runs(), env.removed], [[], []], "a repeat ran the key's normal meaning or closed the focused tab");
  env.press("u");
  await settle();
  assert.equal(walk_runs().length, 1, "a fresh u after the range is the walk's again");
});

test("with a selection the repeats of a held action are spent after the reply too", async () => {
  const written = range_state({ tree: TAB_KEY_TREE, sidebar_keys: [...SELECT_ROWS, { keys: ["v"], id: "sidebar.visual" }, { keys: ["x"], id: "sidebar.close_item" }], tab_range_keys: [...RANGE_KEYS, { keys: ["u"], kind: "act" }] });
  const env = selection_setup({ written });
  (env.firefox.Services.focus as { activeWindow: unknown }).activeWindow = env.win;
  env.at("t1", "t3");
  env.press("Space");
  env.press("u");
  await settle();
  await env.answer(true, "off");
  (env.win.gBrowser["clearMultiSelectedTabs"] as () => void)();
  env.press("u", { repeat: true });
  await settle();
  const walk_runs = (plain(env.firefox.read_holder(BROWSER_MODULE_FROM_MODULE_STORAGE_KEY) ?? []) as { kind?: string }[]).filter((message) => message.kind === "run");
  assert.deepEqual([env.runs().map((args) => args?.["keys"]), walk_runs], [["v", "u"], []]);
});

// An older module: no copy, no do-nothing action, and a key off the range table always ends the range. Its `decide` shadows a row whose id it has no action for, as every module has done since the sidebar keys came.
const as_older_module = (source: string) => {
  const without = [
    "      [DUPLICATE]: { panel: () => false, strip: strip_duplicate },\n      [INERT]: { panel: () => true, strip: () => true },\n",
    "        if (KEEPS_RANGE.has(own?.id)) {",
  ];
  for (const part of without) assert.ok(source.includes(part), `the module changed, so the older module stand-in is stale: ${part}`);
  return source.replace(without[0]!, "").replaceAll(without[1]!, "        if (false) {");
};

test("an older module given the D row does nothing on D, with nothing selected and on a range, and never falls to normal mode's D", async () => {
  const written = range_state({ tree: TAB_KEY_TREE, sidebar_keys: [...SIDEBAR_KEYS, { keys: ["v"], id: "sidebar.visual" }, { keys: ["D"], id: "sidebar.inert" }] });
  const env = range_setup({ written, sidebar_patch: as_older_module });
  (env.firefox.Services.focus as { activeWindow: unknown }).activeWindow = env.win;
  const walk_runs = () => (plain(env.firefox.read_holder(BROWSER_MODULE_FROM_MODULE_STORAGE_KEY) ?? []) as { kind?: string }[]).filter((message) => message.kind === "run");
  env.in_strip(env.strip_tabs[2]!);
  env.press("D");
  await env.start();
  env.press("D");
  await settle();
  assert.deepEqual([walk_runs(), env.removed], [[], []], "D ran normal mode's close");
  assert.deepEqual(env.runs().map((args) => args?.["keys"]), ["v", "<Escape>"], "D on the range should end it, as any key off the table does in an older module");
});

test("in a range a two-key sidebar binding of a move moves the tabs and keeps the range, Escape after its first key keeps the range, and another pair ends it", async () => {
  const rows = [...SELECT_ROWS.filter(({ keys }) => keys[0] !== "J"), { keys: ["v"], id: "sidebar.visual" }, { keys: ["z", "J"], id: "sidebar.move_down" }];
  const { at, press, by_name, tab_container, runs, moves } = selection_setup({ written: range_state({ sidebar_keys: rows }) });
  at("t1", "t4");
  assert.ok(press("v").prevented);
  await settle();
  tab_container.ariaFocusedItem = by_name("t4");
  assert.ok(press("z").prevented);
  assert.ok(press("J").prevented);
  assert.ok(press("z").prevented);
  assert.ok(press("Escape").prevented);
  assert.ok(press("j").prevented);
  await settle();
  assert.deepEqual(runs().map((args) => args?.["keys"]), ["v", "j"], "zJ or z then Escape ended the range");
  assert.deepEqual(moves, [["t4", "after", "closed-group"]]);
  press("z");
  press("k");
  await settle();
  assert.deepEqual(runs().map((args) => args?.["keys"]), ["v", "j", "<Escape>"], "z then a key that makes no keeping pair did not end the range");
});

// ---- M in the strip (`sidebar.drop`, hello feature `strip_drop`): the module names the focused tab, and the extension picks the side and runs the move.

const DROP_ROWS = [...SELECT_ROWS, { keys: ["v"], id: "sidebar.visual" }, { keys: ["M"], id: "sidebar.drop" }];

function drop_setup() {
  const env = selection_setup({ written: range_state({ sidebar_keys: DROP_ROWS }) });
  type Tracker = { getId(tab: unknown): number };
  const chrome_utils = (env.win as unknown as { ChromeUtils: { importESModule(url: string): { ExtensionParent: { apiManager: { global: { tabTracker: Tracker } } } } } }).ChromeUtils;
  const tracker = chrome_utils.importESModule("x").ExtensionParent.apiManager.global.tabTracker;
  const starts = () => (env.runs() as { keys?: string; focus_tab_id?: number }[]);
  return { ...env, id_of: (name: string) => tracker.getId(env.by_name(name)), starts };
}

test("M sends the focused tab's id with the key and never moves a tab itself, and the reply puts the focus on the first selected tab and clears the selection", async () => {
  const { at, press, runs, answer, selected_tabs, tab_container, by_name, names, id_of, starts } = drop_setup();
  at("t1", "t3");
  press("Space");
  tab_container.ariaFocusedItem = by_name("t4");
  press("Space");
  assert.deepEqual(selected_tabs(), ["t3", "t4"]);
  tab_container.ariaFocusedItem = by_name("t3");
  const before = names();
  assert.ok(press("M").prevented);
  await settle();
  assert.deepEqual(starts(), [{ keys: "M", focus_tab_id: id_of("t3") }]);
  assert.deepEqual(names(), before, "the module moved a tab: the extension's move is the only one");
  assert.equal(runs().length, 1);
  await answer(true, "dropped");
  assert.equal(tab_container.ariaFocusedItem, by_name("t1"), "the focus is on the first selected tab");
  assert.deepEqual(selected_tabs(), []);
});

test("M on a group label names a tab of the group and says the row is the label, and the module moves no tab", async () => {
  const { at, press, tab_container, open_label, id_of, starts, names } = drop_setup();
  at("t1", "t4");
  press("Space");
  tab_container.ariaFocusedItem = open_label;
  const before = names();
  press("M");
  await settle();
  assert.deepEqual(starts(), [{ keys: "M", focus_tab_id: id_of("t2"), focus_label: 1 }]);
  assert.deepEqual(names(), before);
});

test("M with no selection still asks the extension, which shows the note, and keeps the focus where it was", async () => {
  const { at, press, answer, tab_container, by_name, starts } = drop_setup();
  at("t1", "t3");
  press("M");
  await settle();
  assert.equal(starts().length, 1);
  await answer(true, "off");
  assert.equal(tab_container.ariaFocusedItem, by_name("t3"));
});

test("a refused drop leaves the selection and the focus alone", async () => {
  const { at, press, answer, selected_tabs, tab_container, by_name } = drop_setup();
  at("t1", "t3");
  press("Space");
  tab_container.ariaFocusedItem = by_name("t4");
  press("M");
  await settle();
  await answer(false);
  assert.deepEqual(selected_tabs(), ["t3"]);
  assert.equal(tab_container.ariaFocusedItem, by_name("t4"));
});

test("without a sidebar.drop row M is not taken in the strip, so it falls through as the normal key", () => {
  const { at, press } = selection_setup({ written: range_state({ sidebar_keys: SELECT_ROWS }) });
  at("t1", "t3");
  assert.equal(press("M").prevented, false);
});

test("a reply that moved nothing leaves the focus and the selection alone", async () => {
  const { at, press, answer, selected_tabs, tab_container, by_name } = drop_setup();
  at("t1", "t3");
  press("Space");
  tab_container.ariaFocusedItem = by_name("t4");
  press("M");
  await settle();
  await answer(true, "off");
  assert.deepEqual(selected_tabs(), ["t3"]);
  assert.equal(tab_container.ariaFocusedItem, by_name("t4"));
});

test("a late drop reply leaves a selection the user changed, or a focus the user moved, alone", async () => {
  for (const change of ["select", "focus"]) {
    const { at, press, answer, selected_tabs, tab_container, by_name } = drop_setup();
    at("t1", "t3");
    press("Space");
    tab_container.ariaFocusedItem = by_name("t4");
    press("M");
    await settle();
    if (change === "select") {
      tab_container.ariaFocusedItem = by_name("t4");
      press("Space");
    } else tab_container.ariaFocusedItem = by_name("t2");
    const selection = selected_tabs();
    const focused = tab_container.ariaFocusedItem;
    await answer(true, "dropped");
    assert.deepEqual(selected_tabs(), selection, change);
    assert.equal(tab_container.ariaFocusedItem, focused, change);
  }
});

test("M in a range sends the drop first and the range's end behind it, so the end's clearing never takes the range's tabs before the drop reads them", async () => {
  const { at, press, answer, runs, kinds, tab_container, by_name } = drop_setup();
  at("t1", "t3");
  assert.ok(press("v").prevented);
  await settle();
  await answer(true, "on");
  tab_container.ariaFocusedItem = by_name("t4");
  assert.ok(press("M").prevented);
  await settle();
  assert.deepEqual(kinds(), ["tab_range.start", "tab_range.start", "tab_range.key"]);
  assert.equal((runs()[1] as { keys: string }).keys, "M");
  assert.equal(typeof (runs()[1] as { focus_tab_id: number }).focus_tab_id, "number");
  assert.equal(press("j").prevented, true, "the strip still takes keys");
});

// ---- customize-prefix-leak: the second key of a prefix that hints share with commands.
// The tree and hint keys follow the defaults: `;` and `W` are hint prefixes (;ff, Wh) and command prefixes (;u, ;fe, Wu), and `u` and `e` bind alone.
const LEAK_TREE = {
  children: {
    u: "forward",
    J: "forward",
    e: { children: { H: "forward" } },
    ";": { children: { u: "forward", f: { children: { e: "forward", f: "forward" } } } },
    W: { children: { u: "forward", h: "forward" } },
  },
  line_keys: [],
};
// The sidebar refuses the focus hints, so ;ff is no hint key there, but ;c and f are.
const LEAK_HINT_KEYS = [["f"], [";", "c"], ["W", "h"]];
function leak_run(panel_url: string) {
  const run = once_setup({ panel_url, vertical: true, written: state({ tree: LEAK_TREE, normal_once_keys: ["<A-o>"], chrome_hint_keys: [] }) });
  with_lent_start(run, true, LEAK_HINT_KEYS);
  run.focus(panel_row(run.panel_doc));
  return run;
}
// A command whose first key is also a hint prefix runs as its whole path from the History panel, and never as its second key alone.
for (const [keys, sent] of [[[";", "u"], "; u"], [["W", "u"], "W u"], [[";", "f", "e"], "; f e"]] as const) {
  test(`in the History panel ${keys.join("")} runs the command "${sent}" and never its second key alone`, () => {
    const run = leak_run(HISTORY_URL);
    for (const key of keys) run.press(key);
    run.run_timers();
    assert.deepEqual(run.runs(), [{ keys: sent, count: 0 }]);
    assert.equal(run.held(), undefined);
  });
  test(`in the Customize panel ${keys.join("")} runs nothing and starts no walk`, () => {
    const run = leak_run(CUSTOMIZE_URL);
    const prevented = keys.map((key) => run.press(key).prevented);
    assert.equal(run.held(), undefined, "a walk started");
    assert.deepEqual(prevented, keys.map(() => false), "a key was taken");
    run.run_timers();
    assert.deepEqual(run.runs(), []);
  });
}
test("in the History panel a key bound at the root is dropped after a hint prefix that has no path with it, and walks again after", () => {
  for (const prefix of [";", "W"]) {
    const run = leak_run(HISTORY_URL);
    run.press(prefix);
    assert.ok(run.press("J").prevented, `the J after ${prefix} was left to Firefox`);
    assert.equal(run.held(), undefined);
    run.run_timers();
    assert.deepEqual(run.runs(), [], `the J after ${prefix} ran`);
    assert.ok(run.press("J").prevented);
    run.run_timers();
    assert.deepEqual(run.runs(), [{ keys: "J", count: 0 }]);
  }
});

test("in the History panel a hint prefix with a chord in it walks the whole path, with the chord as typed", () => {
  const tree = { children: { ";": { children: { "<C-x>": { children: { u: "forward" } } } } }, line_keys: [] };
  const run = once_setup({ panel_url: HISTORY_URL, vertical: true, written: state({ tree, normal_once_keys: ["<A-o>"], chrome_hint_keys: [] }) });
  with_lent_start(run, true, [[";", "<C-x>", "c"]]);
  run.focus(panel_row(run.panel_doc));
  run.press(";");
  run.press("x", { ctrlKey: true });
  run.press("u");
  run.run_timers();
  assert.deepEqual(run.runs(), [{ keys: "; <C-x> u", count: 0 }]);
});

test("on the Customize page ;f, the auto-repeat of f and then e start no pane group", () => {
  const run = leak_run(CUSTOMIZE_URL);
  run.press(";");
  run.press("f");
  assert.equal(run.press("f", { repeat: true }).prevented, false, "the held-down f was taken");
  assert.equal(run.press("e").prevented, false, "the e of ;fe was taken");
  assert.equal(run.held(), undefined, "the e of ;fe started the pane group");
});

test("in the History panel a dropped Alt chord after a hint prefix owes its Alt keyup, so Firefox opens no menu bar", () => {
  for (const prefix of [";", "W"]) {
    const run = leak_run(HISTORY_URL);
    run.press(prefix);
    assert.ok(run.press("x", { altKey: true }).prevented, `the Alt+x after ${prefix} was left to Firefox`);
    const up = key_event("Alt");
    run.root.fire("keyup", up);
    assert.ok(up.prevented, `the Alt keyup after a dropped Alt+x after ${prefix} went on`);
  }
});

// ---- Every path that stops an Alt key owes its Alt keyup, so Firefox opens no menu bar. Each test names one path of on_key.
function assert_alt_up_owed(env: { root: { fire(type: string, event: FakeEvent): void } }, path: string) {
  const up = key_event("Alt");
  env.root.fire("keyup", up);
  assert.ok(up.prevented, `the Alt keyup after ${path} went on`);
}
function alt_panel_run(patch: Record<string, unknown>, hint_keys = LEAK_HINT_KEYS) {
  const written = state({ tree: LEAK_TREE, normal_once_keys: ["<A-o>"], chrome_hint_keys: [], ...patch });
  const run = once_setup({ panel_url: HISTORY_URL, vertical: true, written });
  const starts: Record<string, unknown>[] = [];
  with_lent_start(run, true, hint_keys, starts);
  run.focus(panel_row(run.panel_doc));
  return { ...run, starts };
}

test("a row that runs on an Alt chord owes its Alt keyup", () => {
  const run = alt_panel_run({ sidebar_keys: [...SIDEBAR_KEYS, { keys: ["<A-x>"], id: "sidebar.down" }] });
  assert.ok(run.press("x", { altKey: true }).prevented, "the Alt+x row was left to Firefox");
  assert_alt_up_owed(run, "a row run");
});

test("a taken half of a hint binding on an Alt chord owes its Alt keyup", () => {
  const run = alt_panel_run({}, [[";", "<A-c>", "d"]]);
  run.press(";");
  assert.ok(run.press("c", { altKey: true }).prevented, "the Alt+c in ;cd was left to Firefox");
  assert_alt_up_owed(run, "the half of a hint binding");
});

test("a hint that starts or finishes on an Alt chord owes its Alt keyup", () => {
  const run = alt_panel_run({}, [[";", "<A-c>"]]);
  run.press(";");
  assert.ok(run.press("c", { altKey: true }).prevented, "the Alt+c ending ;<A-c> was left to Firefox");
  assert.equal(run.starts.length, 1, "the hint start did not run");
  assert_alt_up_owed(run, "a hint start");
});

test("a range key on an Alt chord in the strip owes its Alt keyup", async () => {
  const env = range_setup({ written: range_state({ tab_range_keys: [...RANGE_KEYS, { keys: ["<A-j>"], kind: "move" }] }) });
  await env.start();
  assert.ok(env.press("j", { altKey: true }).prevented, "the Alt+j in the range was left to Firefox");
  assert_alt_up_owed(env, "a range key");
});

test("a selection key on an Alt chord in the strip owes its Alt keyup", () => {
  const env = selection_setup({ written: range_state({ sidebar_keys: [...SELECT_ROWS, { keys: ["v"], id: "sidebar.visual" }], tab_range_keys: [...RANGE_KEYS, { keys: ["<A-d>"], kind: "act" }] }) });
  env.at("t1", "t3");
  env.press("Space");
  assert.ok(env.press("d", { altKey: true }).prevented, "the Alt+d on the selection was left to Firefox");
  assert_alt_up_owed(env, "a selection key");
});

test("the Alt chord that starts a fall-through group owes its Alt keyup", () => {
  const tree = { children: { "<A-e>": { children: { H: "forward" } } }, line_keys: [] };
  const run = alt_panel_run({ tree });
  assert.ok(run.press("e", { altKey: true }).prevented, "the Alt+e group start was left to Firefox");
  assert_alt_up_owed(run, "a fall-through group start");
});

// ---- The line mark of the strip's two tables, with the default keymap. line_hold.test.ts checks the key tree.

type SendKey = (win: unknown, kind: string, args: { keys?: string }, options?: { opens_line?: boolean }) => { ok: boolean };
// Records what each key goes out with, and whether it carries the line mark.
function line_marks(env: { firefox: ReturnType<typeof setup>["firefox"] }) {
  const core = env.firefox.Services.desertfox_browser_module as { send_key: SendKey };
  const { send_key } = core;
  const marks: [sent: string, opens_line: boolean][] = [];
  core.send_key = (win, kind, args, options) => (marks.push([args.keys ?? kind, options?.opens_line === true]), send_key(win, kind, args, options));
  return marks;
}
const pressed_as = (token: string): [string, Partial<FakeEvent>] => (token === "<Escape>" ? ["Escape", {}] : token === "<C-[>" ? ["[", { ctrlKey: true }] : token === "<Space>" ? [" ", {}] : [token, {}]);

test("of the default range keys, those whose command asks for a value go out with the line mark, and no other does", async () => {
  const { compiled } = compile_config({ config: empty_config(), default_keymap: DEFAULT_KEYMAP, default_site_rows: DEFAULT_SITE_ROWS, get_command: (id) => registry.get(id), enum_sources: {} });
  const rows = tab_range_rows_of(compiled, (id, args) => {
    const command = registry.get(id);
    const checked = command && check_args(command, args);
    return checked?.ok ? checked.args : undefined;
  });
  const asks = (keys: string[]) => JSON.stringify(keys.reduce<unknown>((node, token) => (node as { children: Record<string, unknown> }).children[token], (compiled.modes as Record<string, unknown>)["tab_visual"])).includes('"prompt"');
  assert.ok(rows.length > 20);
  for (const { keys } of rows) {
    const env = range_setup({ one_window_object: true, written: range_state({ tab_range_keys: rows }) });
    await env.start();
    const marks = line_marks(env);
    for (const token of keys) env.press(...pressed_as(token));
    assert.deepEqual(marks, [[keys.join(" "), asks(keys)]]);
  }
});

test("of the strip's commands only / goes out with the line mark", () => {
  for (const id of SIDEBAR_COMMAND_IDS) {
    const env = find_setup({ one_window_object: true, written: state({ sidebar_keys: [{ keys: ["q"], id }] }) });
    const marks = line_marks(env);
    env.press("q");
    assert.deepEqual(marks.filter(([, opens_line]) => opens_line), id === "sidebar.filter" ? [["strip_find.ask", true]] : [], id);
  }
});
