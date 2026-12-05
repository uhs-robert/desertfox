import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { BROWSER_MODULE_PROTOCOL_VERSION, has_hello_feature, KEYMAP_MODE_OPS, validate_module_hello } from "../../src/shared/browser_module_protocol.ts";
import "../../src/background/command_modules.ts";
import { compile_config } from "../../src/background/compile.ts";
import { DEFAULT_SITE_ROWS } from "../../src/background/default_site_rows.ts";
import { keymap_mode_rows_of } from "../../src/background/browser_module_keymap_modes.ts";
import { empty_config } from "../../src/shared/config/config_load.ts";
import { DEFAULT_KEYMAP } from "../../src/shared/keys/default_keymap.ts";
import { registry } from "../../src/shared/registry/builtin.ts";
import { check_args } from "../../src/shared/registry/check_args.ts";
import { COMMANDS_FILE, create_firefox, IME_ENABLED, key_event, source_of } from "./fake_firefox.ts";
import type { FakeEvent } from "./fake_firefox.ts";

const WALK_FILE = "desertfox-popup-walk.js";
const TIP = "@mozilla.org/text-input-processor;1";

type Listener = (event: FakeEvent) => void;
type Node = { localName: string; id?: string; [name: string]: unknown };

// An event target that keeps its listeners by type and capture flag, as Firefox does.
function make_target() {
  const listeners = new Map<string, Set<Listener>>();
  const once_of = new WeakMap<Listener, Listener>();
  const key = (type: string, options: unknown) => `${type}:${options === true || (typeof options === "object" && options !== null && (options as { capture?: boolean }).capture === true) ? "capture" : "bubble"}`;
  return {
    addEventListener(type: string, listener: Listener, options?: unknown) {
      const once = typeof options === "object" && options !== null && (options as { once?: boolean }).once === true;
      const set = listeners.get(key(type, options)) ?? new Set();
      listeners.set(key(type, options), set);
      if (!once) return void set.add(listener);
      const wrapped: Listener = (event) => {
        set.delete(wrapped);
        listener(event);
      };
      once_of.set(listener, wrapped);
      set.add(wrapped);
    },
    removeEventListener(type: string, listener: Listener, options?: unknown) {
      listeners.get(key(type, options))?.delete(once_of.get(listener) ?? listener);
    },
    fire(type: string, event: FakeEvent) {
      for (const phase of ["capture", "bubble"]) for (const listener of [...(listeners.get(`${type}:${phase}`) ?? [])]) listener(event);
    },
    count: () => [...listeners.values()].reduce((sum, set) => sum + set.size, 0),
  };
}

const popup = (localName: string, id = "", attributes: Record<string, string> = {}, holds_multiview = false): Node & { state: string } => ({
  localName,
  id,
  state: "open",
  getAttribute: (name: string) => attributes[name] ?? null,
  hasAttribute: (name: string) => name in attributes,
  querySelector: (selector: string) => (selector === "panelmultiview" && holds_multiview ? { localName: "panelmultiview" } : null),
});

// `lend_matcher` loads the commands feature too, which lends the keymap mode matcher.
function setup({ pref = true, state = { v: BROWSER_MODULE_PROTOCOL_VERSION, enabled: true, keys: [], tabs: {} } as unknown, start_extension = true, fail_watcher = false, lend_matcher = false } = {}) {
  const firefox = create_firefox({ pref, extra_files: { [WALK_FILE]: source_of(WALK_FILE), ...(lend_matcher && { [COMMANDS_FILE]: source_of(COMMANDS_FILE) }) } });
  const watchers = new Set<{ observe(subject: unknown, topic: string): void }>();
  const open_windows: { win: { closed: boolean } }[] = [];
  const typed: { window: string; key: string }[] = [];
  const timers: (() => void)[] = [];
  firefox.Services.ww = {
    registerNotification(observer: { observe(subject: unknown, topic: string): void }) {
      if (fail_watcher) throw new Error("ww changed");
      watchers.add(observer);
    },
    unregisterNotification: (observer: { observe(subject: unknown, topic: string): void }) => watchers.delete(observer),
  };
  firefox.Services.wm = { getEnumerator: () => open_windows.filter((each) => !each.win.closed).map((each) => each.win) };
  firefox.Components.interfaces.nsITextInputProcessor = {};
  let refuse_typing = false;
  firefox.Components.classes[TIP] = {
    createInstance: () => {
      let target: { type: string } | undefined;
      return {
        beginInputTransaction(win: { type: string }) {
          target = win;
          return !refuse_typing;
        },
        keydown: (event: { key: string }) => typed.push({ window: target!.type, key: event.key }),
        keyup: () => undefined,
      };
    },
  };

  // A chrome window of `type` with the parts the walk reads. A browser window also gets the fake's tabs and the loader.
  function chrome_window(type: string, { browser_window = undefined as ReturnType<typeof firefox.make_window> | undefined, loaded = true } = {}) {
    const base: object = browser_window?.win ?? {};
    const own = make_target();
    const root = make_target();
    let focused: Node | undefined;
    const elements = new Map<string, Node>();
    // The popups a test showed, which the core's menu check reads back from the document.
    const shown: Node[] = [];
    const win = Object.assign(base, {
      type,
      closed: false,
      location: { href: loaded ? `chrome://browser/content/${type}.xhtml` : "about:blank" },
      windowUtils: { IMEStatus: 0 },
      windowRoot: root,
      // The fake's own listeners are replaced: the core attaches through these, and a key reaches them after the window root.
      addEventListener: own.addEventListener,
      removeEventListener: own.removeEventListener,
      document: {
        readyState: loaded ? "complete" : "uninitialized",
        documentElement: { getAttribute: (name: string) => (name === "windowtype" && loaded ? type : null) },
        commandDispatcher: {
          get focusedElement() {
            return focused;
          },
          // Firefox's move into a panel's first focusable item. A test panel names it as `first_item`, and `on_advance` lets a test act as Firefox does meanwhile.
          advanceFocusIntoSubtree(panel: { first_item?: Node }) {
            record.on_advance?.(panel);
            if (panel.first_item) focused = panel.first_item;
          },
        },
        querySelectorAll: (selector: string) => shown.filter((node) => selector.split(",").some((name) => name.trim() === node.localName)),
        getElementById: (id: string) => elements.get(id) ?? null,
      },
      setTimeout: (run: () => void) => timers.push(run),
      clearTimeout: (handle: number) => void (timers[handle - 1] &&= () => undefined),
      KeyboardEvent: class {
        key: string;
        constructor(_type: string, init: { key: string }) {
          this.key = init.key;
        }
      },
      close() {
        win.closed = true;
        own.fire("unload", key_event("unload"));
      },
    });
    const record = {
      win,
      root,
      on_advance: undefined as undefined | ((panel: unknown) => void),
      own,
      elements,
      focus(node: Node | undefined) {
        focused = node;
      },
      finish_load() {
        win.location.href = `chrome://browser/content/${type}.xhtml`;
        win.document.readyState = "complete";
        win.document.documentElement.getAttribute = (name: string) => (name === "windowtype" ? type : null);
        own.fire("load", key_event("load"));
      },
      show(node: Node) {
        if (!shown.includes(node)) shown.push(node);
        own.fire("popupshown", key_event("popupshown", { originalTarget: node, target: node }));
      },
      hide(node: Node & { state: string }) {
        node.state = "closed";
        own.fire("popuphidden", key_event("popuphidden", { originalTarget: node, target: node }));
      },
      // The window root hears a key first, then the window's capture listeners (the core's).
      press(key: string, patch: Partial<FakeEvent> = {}) {
        const event = key_event(key, { target: focused, originalTarget: focused, ...patch });
        root.fire("keydown", event);
        if (!event.stopped) own.fire("keydown", event);
        return event;
      },
      listener_count: () => own.count() + root.count(),
    };
    open_windows.push(record);
    return record;
  }

  if (start_extension) firefox.start_extension();
  if (state !== null && start_extension) firefox.write_state(state);
  const fake_browser = firefox.make_window();
  const browser = chrome_window("navigator:browser", { browser_window: fake_browser });
  const tab = fake_browser.add_tab();
  // The page element takes a focus call, as a real one does.
  (tab.browser as { focus?: () => void }).focus ??= () => undefined;
  // The first window loads the core and the feature files, as the loader does.
  fake_browser.load();
  const open = (type: string, { loaded = false } = {}) => {
    const record = chrome_window(type, { loaded });
    notify_open(record.win);
    return record;
  };
  const notify_open = (win: unknown) => [...watchers].forEach((watcher) => watcher.observe(win, "domwindowopened"));
  const notify_closed = (win: unknown) => [...watchers].forEach((watcher) => watcher.observe(win, "domwindowclosed"));
  const run_timers = () => timers.splice(0).forEach((run) => run());
  return {
    firefox,
    browser,
    tab,
    open,
    notify_open,
    notify_closed,
    typed,
    run_timers,
    watcher_count: () => watchers.size,
    refuse_typing: () => (refuse_typing = true),
  };
}

test("in an open menu j, k, h and l become the four arrow keys once the letter's event is over", () => {
  const { browser, typed, run_timers, tab } = setup();
  browser.focus(tab.browser as Node);
  const menu = popup("menupopup", "contentAreaContextMenu");
  browser.show(menu);
  for (const key of ["j", "k", "h", "l"]) {
    const event = browser.press(key);
    assert.ok(event.prevented && event.stopped, `${key} was not taken`);
  }
  assert.deepEqual(typed, [], "an arrow key went out inside the letter's event");
  run_timers();
  assert.deepEqual(
    typed.map(({ key }) => key),
    ["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight"],
  );
});

test("in an open menu G types End and gg types Home, with no wait between the two g keys", () => {
  const { browser, tab, typed, run_timers } = setup();
  browser.focus(tab.browser as Node);
  browser.show(popup("menupopup", "contentAreaContextMenu"));
  assert.ok(browser.press("G", { shiftKey: true }).prevented, "G was not taken");
  const first = browser.press("g");
  assert.ok(first.prevented, "the first g reached the menu's access keys");
  assert.ok(browser.press("g").prevented, "the second g was not taken");
  run_timers();
  assert.deepEqual(typed.map(({ key }) => key), ["End", "Home"]);
  browser.press("g");
  run_timers();
  browser.press("g");
  run_timers();
  assert.deepEqual(typed.map(({ key }) => key), ["End", "Home", "Home"], "a pause between the two g keys ended the sequence");
  browser.press("g");
  browser.press("j");
  browser.press("g");
  run_timers();
  assert.deepEqual(typed.map(({ key }) => key), ["End", "Home", "Home", "ArrowDown"], "a key between the two g keys did not end the sequence");
});

// The More tools panel: a plain XUL panel with a button group that ignores Home and End, so G and gg focus its last and first button.
function more_tools_panel(items: { disabled?: boolean; hidden?: boolean }[]) {
  const buttons = items.map((item, index) => ({ localName: "moz-button", id: `tool${index}`, disabled: false, hidden: false, ...item, focused: false, focus() { this.focused = true; } }));
  const group = { children: buttons, activeChild: undefined as unknown };
  return { panel: { ...popup("panel", "sidebar-tools-overflow"), querySelector: (selector: string) => (selector === "#tools-overflow-list" ? group : null) }, buttons, group };
}

test("in the More tools panel j and k type the arrows, and G and gg focus the last and first button, skipping hidden and disabled ones", () => {
  const { browser, tab, typed, run_timers } = setup();
  browser.focus(tab.browser as Node);
  const { panel, buttons, group } = more_tools_panel([{ hidden: true }, {}, {}, { disabled: true }]);
  browser.show(panel);
  assert.ok(browser.press("j").prevented && browser.press("k").prevented, "j or k was not taken");
  run_timers();
  assert.deepEqual(typed.map(({ key }) => key), ["ArrowDown", "ArrowUp"]);
  assert.ok(browser.press("G", { shiftKey: true }).prevented, "G was not taken");
  run_timers();
  assert.ok(buttons[2]!.focused && group.activeChild === buttons[2], "G did not focus the last usable button");
  browser.press("g");
  assert.ok(browser.press("g").prevented, "gg was not taken");
  run_timers();
  assert.ok(buttons[1]!.focused && group.activeChild === buttons[1], "gg did not focus the first usable button");
  assert.equal(typed.length, 2, "G or gg typed a key as well");
});

test("a G typed in the More tools panel that closes before the key acts does nothing", () => {
  const { browser, tab, run_timers } = setup();
  browser.focus(tab.browser as Node);
  const { panel, buttons } = more_tools_panel([{}, {}]);
  browser.show(panel);
  browser.press("G", { shiftKey: true });
  browser.hide(panel);
  run_timers();
  assert.ok(!buttons[1]!.focused, "a closed panel took the focus");
});

test("in a walking panel gg types Home, a g with another key after it is left alone, and the note dies with the popup", () => {
  const { browser, tab, typed, run_timers } = setup();
  browser.focus(tab.browser as Node);
  assert.equal(browser.press("g").prevented, false, "g was taken with nothing to walk");
  const app_menu = popup("panel", "appMenu-popup", {}, true);
  browser.show(app_menu);
  assert.equal(browser.press("g").prevented, false, "the first g was taken from the page under a panel, where the page keeps its own g keys");
  assert.ok(browser.press("g").prevented, "gg did not walk the panel");
  run_timers();
  browser.press("g");
  assert.equal(browser.press("B", { shiftKey: true }).prevented, false, "B was taken");
  browser.press("g");
  browser.hide(app_menu);
  browser.press("g");
  run_timers();
  assert.deepEqual(typed.map(({ key }) => key), ["Home"]);
});

test("in the address bar's results G clears the selection and selects back from the end, and g is the field's", () => {
  const walk = setup();
  const { bar, selections } = address_bar(walk);
  tab_into(walk, bar);
  assert.ok(walk.browser.press("G", { shiftKey: true }).prevented, "G did not walk the results");
  assert.ok(walk.browser.press("G", { shiftKey: true }).prevented);
  assert.deepEqual(selections, ["clear", "up 1", "clear", "up 1"]);
  assert.equal(walk.browser.press("g").prevented, false, "g was taken from the address bar");
  assert.equal(walk.browser.press("g").prevented, false, "gg was taken from the address bar");
  assert.deepEqual(walk.typed, []);
});

test("the walk takes the letter before the core, so a scroll key row does not scroll the page under a menu", () => {
  const { firefox, browser, tab, typed, run_timers } = setup({ state: { v: BROWSER_MODULE_PROTOCOL_VERSION, enabled: true, keys: [{ key: "j", id: "scroll.lines", args: { count: 1 } }], tabs: {} } });
  browser.focus(tab.browser as Node);
  browser.press("j");
  assert.equal(firefox.sent_to_frames.length, 1, "with no menu open the core scrolls");
  browser.show(popup("menupopup"));
  browser.press("j");
  run_timers();
  assert.equal(firefox.sent_to_frames.length, 1, "the core scrolled under the menu");
  assert.deepEqual(typed.map(({ key }) => key), ["ArrowDown"]);
});

test("the app menu and the downloads panel walk, a permission prompt and a plain panel do not", () => {
  const { browser, tab, typed, run_timers } = setup();
  browser.focus(tab.browser as Node);
  const prompt = popup("panel", "notification-popup");
  browser.show(prompt);
  assert.equal(browser.press("j").prevented, false, "j was taken under a permission prompt with the focus in the page");
  const plain = popup("panel", "identity-box-panel");
  browser.show(plain);
  assert.equal(browser.press("j").prevented, false, "j was taken in a panel with no multi-view");
  const downloads = popup("panel", "downloadsPanel");
  browser.show(downloads);
  assert.ok(browser.press("j").prevented);
  run_timers();
  browser.hide(downloads);
  const app_menu = popup("panel", "appMenu-popup", {}, true);
  browser.show(app_menu);
  assert.ok(browser.press("l").prevented);
  run_timers();
  browser.hide(app_menu);
  assert.equal(browser.press("j").prevented, false, "j was taken after the app menu closed");
  assert.deepEqual(typed.map(({ key }) => key), ["ArrowDown", "ArrowRight"]);
});

// A panel that hid with the focus inside it: Firefox leaves the window with no focused element.
function hidden_downloads_panel(options = {}) {
  const world = setup(options);
  const { browser, tab, firefox } = world;
  let page_focuses = 0;
  (tab.browser as { focus?: () => void }).focus = () => void page_focuses++;
  (firefox.Services.focus as { activeWindow: unknown }).activeWindow = browser.win;
  const panel = popup("panel", "downloadsPanel");
  browser.show(panel);
  browser.focus({ localName: "richlistbox" });
  browser.hide(panel);
  browser.focus(undefined);
  return { ...world, panel, page_focuses: () => page_focuses, services: firefox.Services as { focus: { activeWindow: unknown } } };
}

test("a walking panel that hides and leaves the focus nowhere gives the focus to the selected page", () => {
  const { run_timers, page_focuses } = hidden_downloads_panel();
  assert.equal(page_focuses(), 0, "the focus moved inside the hide event");
  run_timers();
  assert.equal(page_focuses(), 1);
});

test("a key that arrives while the panel is hiding does not skip the focus recovery", () => {
  const world = setup();
  const { browser, tab, firefox, run_timers } = world;
  let page_focuses = 0;
  (tab.browser as { focus?: () => void }).focus = () => void page_focuses++;
  (firefox.Services.focus as { activeWindow: unknown }).activeWindow = browser.win;
  const panel = popup("panel", "downloadsPanel");
  browser.show(panel);
  panel.state = "hiding";
  browser.press("j");
  browser.hide(panel);
  run_timers();
  assert.equal(page_focuses, 1);
});

test("the app menu gives the focus back too, a plain panel does not", () => {
  const { browser, tab, firefox, run_timers } = setup();
  let page_focuses = 0;
  (tab.browser as { focus?: () => void }).focus = () => void page_focuses++;
  (firefox.Services.focus as { activeWindow: unknown }).activeWindow = browser.win;
  const plain = popup("panel", "identity-box-panel");
  browser.show(plain);
  browser.hide(plain);
  run_timers();
  assert.equal(page_focuses, 0, "a panel the walk does not take moved the focus");
  const app_menu = popup("panel", "appMenu-popup", {}, true);
  browser.show(app_menu);
  browser.hide(app_menu);
  run_timers();
  assert.equal(page_focuses, 1);
});

test("the focus stays where it is when the window lost the activity before the timer ran", () => {
  const { run_timers, page_focuses, services } = hidden_downloads_panel();
  services.focus.activeWindow = {};
  run_timers();
  assert.equal(page_focuses(), 0);
});

test("the focus stays where it is when the module may not act any more", () => {
  const { run_timers, page_focuses, firefox } = hidden_downloads_panel();
  (firefox.Services.prefs as { setBoolPref(name: string, value: boolean): void }).setBoolPref("desertfox.browser_module.enabled", false);
  run_timers();
  assert.equal(page_focuses(), 0);
});

test("a panel that hides because another panel opens does not take the focus from it", () => {
  const { browser, run_timers, page_focuses } = hidden_downloads_panel();
  browser.show(popup("menupopup", "contentAreaContextMenu"));
  run_timers();
  assert.equal(page_focuses(), 0);
});

test("a window root or body with the focus counts as the focus nowhere", () => {
  for (const name of ["documentElement", "body"]) {
    const { browser, run_timers, page_focuses } = hidden_downloads_panel();
    const document = browser.win.document as unknown as Record<string, unknown>;
    document[name] = { localName: name };
    browser.focus(document[name] as Node);
    run_timers();
    assert.equal(page_focuses(), 1, `${name} blocked the focus`);
  }
});

test("a click that put the focus in a field before the timer ran keeps it", () => {
  const { browser, run_timers, page_focuses } = hidden_downloads_panel();
  browser.focus({ localName: "input" });
  run_timers();
  assert.equal(page_focuses(), 0);
});

test("a window that closed before the timer ran gets no focus", () => {
  const { browser, run_timers, page_focuses } = hidden_downloads_panel();
  browser.win.close();
  run_timers();
  assert.equal(page_focuses(), 0);
});

test("another extension's popup keeps its keys, but a menu open over it walks", () => {
  const { browser, typed, run_timers } = setup();
  const popup_browser = { localName: "browser", isRemoteBrowser: true, closest: (selector: string) => (selector === "panel" ? {} : null) };
  browser.focus(popup_browser);
  browser.show(popup("panel", "customizationui-widget-panel", {}, true));
  assert.equal(browser.press("j").prevented, false);
  browser.show(popup("menupopup"));
  assert.ok(browser.press("j").prevented);
  run_timers();
  assert.equal(typed.length, 1);
});

test("a field keeps its letters, unless a menu that takes keys is open over it", () => {
  const { browser, typed, run_timers } = setup();
  const field = { localName: "input", type: "text" };
  browser.focus(field);
  browser.show(popup("panel", "appMenu-popup", {}, true));
  assert.equal(browser.press("j").prevented, false, "j was taken from a field in a panel");
  const suggestions = popup("menupopup", "", { ignorekeys: "true" });
  browser.show(suggestions);
  assert.equal(browser.press("j").prevented, false, "j was taken through a menu that leaves keys to its field");
  browser.show(popup("menupopup", "menu_FilePopup"));
  assert.ok(browser.press("j").prevented, "a menu bar menu over the address bar did not walk");
  run_timers();
  assert.equal(typed.length, 1);
});

test("the core types from a field for menu_owns_keys only while it sees a menu that takes keys, at the call and when it types, and never into DevTools", () => {
  const { firefox, browser, typed, run_timers } = setup();
  type TypeKey = (win: unknown, key: string, still_holds: () => boolean, options?: { menu_owns_keys?: boolean }) => boolean;
  const type_key = (firefox.Services.desertfox_browser_module as { type_key: TypeKey }).type_key;
  const owns = { menu_owns_keys: true };
  browser.focus({ localName: "input", type: "text" });
  assert.equal(type_key(browser.win, "ArrowDown", () => true, owns), false, "the flag alone let a key into a field");
  browser.show(popup("menupopup", "", { ignorekeys: "true" }));
  assert.equal(type_key(browser.win, "ArrowDown", () => true, owns), false, "a menu that leaves keys to its field let a key in");
  const menu = popup("menupopup", "menu_FilePopup");
  browser.show(menu);
  assert.equal(type_key(browser.win, "ArrowDown", () => true), false, "an open menu let a key into a field without the flag");
  assert.equal(type_key(browser.win, "ArrowDown", () => true, owns), true);
  run_timers();
  assert.deepEqual(typed.map(({ key }) => key), ["ArrowDown"]);
  assert.equal(type_key(browser.win, "ArrowUp", () => true, owns), true);
  browser.hide(menu);
  run_timers();
  assert.deepEqual(typed.map(({ key }) => key), ["ArrowDown"], "the key went into the field after the menu closed");
  browser.show(menu);
  menu.state = "open";
  browser.focus({ localName: "input", type: "text", ownerDocument: { documentURI: "about:devtools-toolbox" } });
  assert.equal(type_key(browser.win, "ArrowDown", () => true, owns), false, "typed into DevTools under a menu");
});

const J_SCROLL_AND_J_HINTS = { v: BROWSER_MODULE_PROTOCOL_VERSION, enabled: true, keys: [{ key: "j", id: "scroll.lines", args: { count: 1 } }], tabs: {}, chrome_hint_keys: [["j", "B"]] };

test("with a hint binding that starts with j, an open panel the page's focus sits outside of still walks on j, and the page does not scroll", () => {
  const { firefox, browser, tab, typed, run_timers } = setup({ state: J_SCROLL_AND_J_HINTS });
  browser.focus(tab.browser as Node);
  for (const panel of [popup("panel", "downloadsPanel"), popup("panel", "appMenu-popup", {}, true)]) {
    browser.show(panel);
    assert.ok(browser.press("j").prevented, `${panel.id} did not walk`);
    run_timers();
    browser.hide(panel);
  }
  assert.equal(firefox.sent_to_frames.length, 0, "the core scrolled the page under a walking panel");
  assert.deepEqual(typed.map(({ key }) => key), ["ArrowDown", "ArrowDown"]);
});

test("menu_owns_keys finds a menu open in a dialog's own document, where the focused field is", () => {
  const { firefox, browser, typed, run_timers } = setup();
  type TypeKey = (win: unknown, key: string, still_holds: () => boolean, options?: { menu_owns_keys?: boolean }) => boolean;
  const type_key = (firefox.Services.desertfox_browser_module as { type_key: TypeKey }).type_key;
  const dialog_menu = popup("menupopup");
  const dialog_doc = { querySelectorAll: (selector: string) => (selector === "menupopup" ? [dialog_menu] : []) };
  browser.focus({ localName: "input", type: "text", ownerDocument: dialog_doc });
  assert.equal(type_key(browser.win, "ArrowDown", () => true, { menu_owns_keys: true }), true, "a menu in the dialog's document was not seen");
  run_timers();
  assert.deepEqual(typed.map(({ key }) => key), ["ArrowDown"]);
});

test("only a plain trusted letter walks: no modifier, no capital, no composition, no untrusted or prevented key", () => {
  const { browser, typed } = setup();
  browser.show(popup("menupopup"));
  for (const patch of [{ ctrlKey: true }, { altKey: true }, { metaKey: true }, { isTrusted: false }, { isComposing: true }, { defaultPrevented: true }]) assert.equal(browser.press("j", patch).prevented, false, JSON.stringify(patch));
  assert.equal(browser.press("J").prevented, false);
  assert.equal(browser.press("x").prevented, false);
  assert.equal(typed.length, 0);
});

test("the walk follows the module's gates: the pref, DesertFox, the state and its switch, and private access", () => {
  for (const options of [{ pref: false }, { start_extension: false }, { state: null }, { state: { v: BROWSER_MODULE_PROTOCOL_VERSION, enabled: false, keys: [], tabs: {} } }, { state: { v: BROWSER_MODULE_PROTOCOL_VERSION + 1, enabled: true, keys: [], tabs: {} } }]) {
    const { browser } = setup(options);
    browser.show(popup("menupopup"));
    assert.equal(browser.press("j").prevented, false, JSON.stringify(options));
  }
  const { firefox, browser } = setup();
  browser.show(popup("menupopup"));
  Object.assign(browser.win, { private_window: true });
  assert.equal(browser.press("j").prevented, false, "j walked in a private window without private access");
  firefox.extension!.privateBrowsingAllowed = true;
  assert.ok(browser.press("j").prevented);
});

test("the arrow key is dropped when the menu closed or the window closed before it went out", () => {
  const { browser, typed, run_timers } = setup();
  const menu = popup("menupopup");
  browser.show(menu);
  browser.press("j");
  browser.hide(menu);
  run_timers();
  assert.deepEqual(typed, [], "the arrow key went to whatever was under the closed menu");
});

test("a window that closes before the arrow key goes out gets none, and refused typing logs one line", () => {
  const walk = setup();
  const library = walk.open("Places:Organizer");
  library.finish_load();
  library.focus({ localName: "tree", id: "placesList" });
  assert.ok(library.press("j").prevented);
  library.win.close();
  walk.run_timers();
  assert.deepEqual(walk.typed, []);

  const refused = setup();
  refused.browser.show(popup("menupopup"));
  refused.refuse_typing();
  refused.browser.press("j");
  refused.browser.press("j");
  refused.run_timers();
  assert.equal(refused.firefox.errors.filter((line) => line.includes("refused to type")).length, 1);
});

test("the Library, Page Info and Picture-in-Picture walk with no popup open, attached once when they load", () => {
  const { open, typed, run_timers } = setup();
  for (const type of ["Places:Organizer", "Browser:page-info", "Toolkit:PictureInPicture"]) {
    const record = open(type);
    assert.equal(record.press("j").prevented, false, `${type} walked before its document loaded`);
    record.finish_load();
    record.focus({ localName: "tree" });
    assert.ok(record.press("j").prevented, type);
  }
  run_timers();
  assert.deepEqual(typed, [
    { window: "Places:Organizer", key: "ArrowDown" },
    { window: "Browser:page-info", key: "ArrowDown" },
    { window: "Toolkit:PictureInPicture", key: "ArrowDown" },
  ]);
  const other = open("Toolkit:dialog");
  other.finish_load();
  assert.equal(other.listener_count(), 0, "a window of another type got a listener");
});

test("a window already open at start is attached once, even when its open notice comes too", () => {
  const walk = setup();
  // The browser window was open when the feature started, so the enumerator gave it.
  const before = walk.browser.root.count();
  assert.equal(before, 2, "the walk's listener and the core's window key listener");
  walk.notify_open(walk.browser.win);
  assert.equal(walk.browser.root.count(), before);
  walk.browser.show(popup("menupopup"));
  walk.browser.press("j");
  walk.run_timers();
  assert.equal(walk.typed.length, 1, "a doubled listener typed two arrow keys");
});

test("Escape closes the Library from a tree with no search text, and not from the search box, with text or under a menu", () => {
  const walk = setup();
  const library = walk.open("Places:Organizer");
  library.finish_load();
  const search = { localName: "input", type: "search", value: "" };
  library.elements.set("searchFilter", search);
  library.focus(search);
  assert.equal(library.press("Escape").prevented, false, "Escape was taken in the search box");
  library.focus({ localName: "tree", id: "placesList" });
  search.value = "fox";
  assert.equal(library.press("Escape").prevented, false, "Escape closed the Library with search text");
  search.value = "";
  const menu = popup("menupopup", "placesContext");
  library.show(menu);
  assert.equal(library.press("Escape").prevented, false, "Escape closed the Library under its context menu");
  library.hide(menu);
  assert.equal(library.press("Escape", { shiftKey: true }).prevented, false);
  assert.ok(library.press("Escape").prevented);
  assert.equal(library.win.closed, false, "the Library closed inside the key's event");
  walk.run_timers();
  assert.equal(library.win.closed, true);
  assert.equal(walk.browser.press("Escape").prevented, false, "Escape was taken in a browser window");
});

test("a dialog list in the browser window walks, the browser window's own lists do not", () => {
  const { browser, typed, run_timers } = setup();
  const dialog_doc = { defaultView: { browsingContext: { embedderElement: { classList: { contains: (name: string) => name === "dialogFrame" } } } } };
  const list = { localName: "richlistbox", ownerDocument: dialog_doc };
  browser.focus(list);
  assert.ok(browser.press("j").prevented);
  run_timers();
  browser.focus({ localName: "richlistbox", ownerDocument: browser.win.document });
  assert.equal(browser.press("j").prevented, false);
  browser.focus(list);
  browser.press("k");
  browser.focus(undefined);
  run_timers();
  assert.deepEqual(typed.map(({ key }) => key), ["ArrowDown"], "the arrow key went out after the focus left the list");
});

test("closing a window takes its listeners, and the core turning off takes the whole walk down at once", () => {
  const walk = setup();
  const library = walk.open("Places:Organizer");
  library.finish_load();
  assert.ok(library.listener_count() > 0);
  library.win.close();
  assert.equal(library.listener_count(), 0, "a closed window kept a listener");
  const closed_early = walk.open("Browser:page-info");
  closed_early.win.close();
  walk.notify_closed(closed_early.win);
  assert.equal(closed_early.listener_count(), 0, "a window that closed before it loaded kept a listener");
  const pending = walk.open("Browser:page-info");
  const core = walk.firefox.Services.desertfox_browser_module as { shut_down(): void };
  walk.firefox.Services.desertfox_browser_module = "off";
  core.shut_down();
  assert.equal(walk.browser.listener_count(), 0, "the browser window kept a listener");
  assert.equal(walk.watcher_count(), 0, "the window watcher stayed");
  assert.equal(pending.listener_count(), 0, "a window still loading kept its load listener");
  pending.finish_load();
  assert.equal(pending.listener_count(), 0, "a window that loaded after the turn off got a listener");
});

test("a page field in another process keeps its letters under an open panel, as the window's input state says", () => {
  const { browser, tab, typed, run_timers } = setup();
  browser.focus(tab.browser as Node);
  Object.assign(browser.win, { windowUtils: { IMEStatus: IME_ENABLED } });
  browser.show(popup("panel", "downloadsPanel"));
  assert.equal(browser.press("j").prevented, false, "j was taken from a page field under the downloads panel");
  Object.assign(browser.win, { windowUtils: { IMEStatus: 0 } });
  assert.ok(browser.press("j").prevented);
  Object.assign(browser.win, { windowUtils: { IMEStatus: IME_ENABLED } });
  run_timers();
  assert.deepEqual(typed, [], "the arrow key went out after a page field took the focus");
});

test("a walk that fails to start logs one line and leaves the core and its keys running", () => {
  const { firefox, browser, tab } = setup({ fail_watcher: true, state: { v: BROWSER_MODULE_PROTOCOL_VERSION, enabled: true, keys: [{ key: "J", id: "tab.next", args: {} }], tabs: {} } });
  assert.ok(firefox.errors.some((line) => line.includes("popup walk is off")), firefox.errors.join("; "));
  const core = firefox.Services.desertfox_browser_module as { status(): { active: boolean } };
  assert.equal(typeof core, "object");
  assert.equal(core.status().active, true);
  browser.focus(tab.browser as Node);
  browser.show(popup("menupopup"));
  assert.equal(browser.root.count(), 1, "the failed walk left a listener beside the core's window key listener");
  assert.ok(browser.press("J").prevented, "the core stopped taking its keys");
});

test("the focus is read through a frame of this process, and a frame with no focused element ends the search", () => {
  const { browser, typed, run_timers } = setup();
  const dialog_doc = { defaultView: { browsingContext: { embedderElement: { classList: { contains: (name: string) => name === "dialogFrame" } } } }, activeElement: undefined as unknown };
  const list = { localName: "radiogroup", ownerDocument: dialog_doc };
  dialog_doc.activeElement = list;
  const frame = { localName: "browser", isRemoteBrowser: false, contentDocument: dialog_doc };
  browser.focus(frame);
  assert.ok(browser.press("j").prevented, "a radio group in a dialog frame did not walk");
  run_timers();
  dialog_doc.activeElement = undefined;
  assert.equal(browser.press("j").prevented, false);
  assert.deepEqual(typed.map(({ key }) => key), ["ArrowDown"]);
});

test("the walk leaves a window's keys alone while another feature holds them in the core", () => {
  const { firefox, browser, tab, typed, run_timers } = setup();
  const core = firefox.Services.desertfox_browser_module as { hold_keys(win: unknown, owner: string): void; release_keys(win: unknown, owner: string): void };
  browser.focus(tab.browser as Node);
  browser.show(popup("menupopup"));
  core.hold_keys(browser.win, "chrome_hints");
  assert.equal(browser.press("j").prevented, false, "the walk took a key another feature holds");
  core.release_keys(browser.win, "popup_walk");
  assert.equal(browser.press("j").prevented, false, "another owner's release ended the hold");
  core.release_keys(browser.win, "chrome_hints");
  assert.ok(browser.press("j").prevented, "the walk stayed off after the hold ended");
  run_timers();
  assert.deepEqual(typed.map(({ key }) => key), ["ArrowDown"]);
});

// ---- The address bar's results, walked by j and k after Tab.

// A bar (the address bar or the new search bar) with the focus in its input and its results open, after `behavior` (Firefox's `userSelectionBehavior`). It records each selection call.
function results_bar(walk: ReturnType<typeof setup>, behavior: string | undefined = "none") {
  const input_field = { localName: "input", type: "text", editor: { inserted: [] as string[], insertText(text: string) { this.inserted.push(text); } } };
  const selections: string[] = [];
  const bar = {
    inputField: input_field,
    controller: { userSelectionBehavior: behavior },
    view: { isOpen: true, clearSelection: () => void selections.push("clear"), selectBy: (amount: number, { reverse = false } = {}) => void selections.push(`${reverse ? "up" : "down"} ${amount}`) },
  };
  walk.browser.focus(input_field);
  return { bar, selections };
}
function address_bar(walk: ReturnType<typeof setup>, behavior?: string) {
  const made = results_bar(walk, behavior);
  Object.assign((walk.browser.win as unknown as { gURLBar: object }).gURLBar, made.bar);
  return made;
}

// Firefox's own Tab with the results open: the walk hears it first, then Firefox sets the selection state.
function tab_into(walk: ReturnType<typeof setup>, bar: { controller: { userSelectionBehavior: string | undefined } }, key = "Tab") {
  assert.equal(walk.browser.press(key).prevented, false, `the walk took ${key} from Firefox`);
  bar.controller.userSelectionBehavior = key === "Tab" ? "tab" : "arrow";
}

test("in the address bar j and k select through Firefox's own results once Tab or an arrow key moved into them, and type before that", () => {
  const walk = setup();
  const { bar, selections } = address_bar(walk);
  assert.equal(walk.browser.press("j").prevented, false, "j was taken while the user typed");
  assert.equal(walk.browser.press("k").prevented, false, "k was taken while the user typed");
  for (const key of ["Tab", "ArrowDown", "ArrowUp", "PageDown", "PageUp"]) {
    tab_into(walk, bar, key);
    const event = walk.browser.press("j");
    assert.ok(event.prevented && event.stopped, `j did not walk after ${key}`);
    assert.equal(bar.controller.userSelectionBehavior, "arrow", "j did not mark an arrow selection, as Firefox's own arrow key does");
    assert.ok(walk.browser.press("k").prevented, `k did not walk on after j, from ${key}`);
    assert.equal(walk.browser.press("x").prevented, false, "x was taken from the address bar");
  }
  tab_into(walk, bar);
  for (const key of ["h", "l", "J"]) assert.equal(walk.browser.press(key).prevented, false, `${key} was taken from the address bar`);
  for (const patch of [{ ctrlKey: true }, { altKey: true }, { metaKey: true }, { isTrusted: false }]) {
    tab_into(walk, bar);
    assert.equal(walk.browser.press("j", patch).prevented, false, JSON.stringify(patch));
  }
  walk.run_timers();
  assert.equal(selections.length, 10);
  assert.deepEqual(walk.typed, [], "an arrow key was typed into the address bar");
});

test("in the address bar a caret key, Ctrl+A, any other key or a mousedown hands the text back, so j types until the selection moves again", () => {
  const walk = setup();
  const { bar, selections } = address_bar(walk);
  // Firefox keeps `userSelectionBehavior` through these, so only the walk's own flag can tell.
  for (const leave of [() => walk.browser.press("End"), () => walk.browser.press("Home"), () => walk.browser.press("ArrowLeft"), () => walk.browser.press("ArrowRight"), () => walk.browser.press("a", { ctrlKey: true }), () => walk.browser.press("Delete"), () => walk.browser.own.fire("mousedown", key_event("mousedown"))]) {
    tab_into(walk, bar);
    leave();
    assert.equal(walk.browser.press("j").prevented, false, `j was taken after ${leave.toString()}`);
    assert.equal(walk.browser.press("k").prevented, false, "k was taken after j typed");
  }
  tab_into(walk, bar);
  walk.browser.press("Shift");
  assert.ok(walk.browser.press("j").prevented, "a Shift on its own ended the walk");
  bar.controller.userSelectionBehavior = "none";
  assert.equal(walk.browser.press("k").prevented, false, "k was taken after Firefox saw an edit");
  for (const behavior of [undefined, "mouse"]) {
    tab_into(walk, bar);
    bar.controller.userSelectionBehavior = behavior as string;
    assert.equal(walk.browser.press("j").prevented, false, `j was taken with userSelectionBehavior ${behavior}`);
  }
  tab_into(walk, bar);
  bar.view.isOpen = false;
  assert.equal(walk.browser.press("j").prevented, false, "j was taken with the results closed");
  assert.equal(selections.length, 1);
});

test("a Tab with no results open, or outside the bar, starts no walk", () => {
  const walk = setup();
  const { bar } = address_bar(walk);
  bar.view.isOpen = false;
  walk.browser.press("Tab");
  bar.view.isOpen = true;
  bar.controller.userSelectionBehavior = "tab";
  assert.equal(walk.browser.press("j").prevented, false, "a Tab with the results closed started a walk");
  walk.browser.focus({ localName: "input", type: "text" });
  walk.browser.press("Tab");
  walk.browser.focus(bar.inputField);
  assert.equal(walk.browser.press("j").prevented, false, "a Tab in another field started a walk");
});

test("the new search bar's results walk as the address bar's do, a menu over the bar keeps its keys, and the gates hold", () => {
  const walk = setup();
  const { bar, selections } = results_bar(walk);
  walk.browser.elements.set("searchbar-new", { localName: "moz-searchbar", ...bar });
  tab_into(walk, bar);
  assert.ok(walk.browser.press("j").prevented, "j did not walk the search bar's results");
  const menu = popup("menupopup", "menu_FilePopup");
  walk.browser.show(menu);
  assert.ok(walk.browser.press("j").prevented);
  walk.run_timers();
  assert.deepEqual(selections, ["down 1"]);
  assert.deepEqual(walk.typed.map(({ key }) => key), ["ArrowDown"], "j under the menu did not walk the menu");
  const gated = setup({ pref: false });
  const gated_bar = address_bar(gated);
  tab_into(gated, gated_bar.bar);
  assert.equal(gated.browser.press("j").prevented, false, "j walked with the pref off");
});

test("a select popup walks whatever its ignorekeys says, except true, in the walk and in the core's field check", () => {
  for (const value of ["false", "shortcuts", ""]) {
    const walk = setup();
    walk.browser.focus(walk.tab.browser as Node);
    const select_popup = popup("menupopup", "ContentSelectDropdownPopup", { ignorekeys: value });
    walk.browser.show(select_popup);
    assert.ok(walk.browser.press("j").prevented, `a select popup with ignorekeys="${value}" did not walk`);
    walk.browser.focus({ localName: "input", type: "text" });
    assert.ok(walk.browser.press("k").prevented, `a field under a menu with ignorekeys="${value}" kept its letter`);
    walk.run_timers();
    assert.deepEqual(walk.typed.map(({ key }) => key), ["ArrowDown", "ArrowUp"], `ignorekeys="${value}"`);
  }
  const walk = setup();
  walk.browser.show(popup("menupopup", "", { ignorekeys: "true" }));
  walk.browser.focus({ localName: "input", type: "text" });
  assert.equal(walk.browser.press("j").prevented, false);
});

// ---- Hint keys in the results: the walk matches the `hint.browser` binding and the page hint keys, and calls the starts chrome hints lend.

const HINT_STATE = { v: BROWSER_MODULE_PROTOCOL_VERSION, enabled: true, keys: [], tabs: {}, chrome_hint_keys: [[";", "c"]] };

// Lends starts as chrome hints do, with a matcher of the same rules for one-letter keys, and records each start. `refuse` makes each start answer false. `results` false lends an older entry with no results starts.
function lend_starts(walk: ReturnType<typeof setup>, { refuse = false, results = true, in_place = true as boolean | (() => boolean) } = {}) {
  const starts: string[] = [];
  const match_binding = (bindings: string[][], held: string[], event: FakeEvent) => {
    const step = (keys: string[]) => {
      const going = bindings.filter((binding) => keys.length <= binding.length && keys.every((key, index) => binding[index] === key));
      if (going.some((binding) => binding.length === keys.length)) return { take: true, held: [], done: true, keys };
      return going.length > 0 ? { take: true, held: keys } : undefined;
    };
    return step([...held, event.key]) ?? (held.length > 0 ? step([event.key]) : undefined) ?? { take: false, held: [] };
  };
  const start = (kind: string) => ({ keys }: { keys: string }) => (starts.push(`${kind} ${keys}`), !refuse);
  const entry = { handles: () => false, start: () => false, match_binding, sidebar_page_keys: () => [["f"]], start_place: start("place"), in_place: () => (typeof in_place === "function" ? in_place() : in_place), ...(results && { start_urlbar: start("browser"), start_urlbar_page: start("page") }) };
  (walk.firefox.Services.desertfox_browser_module as { share_page_hints(entry: unknown): void }).share_page_hints(entry);
  return starts;
}
const inserted = (bar: { inputField: { editor: { inserted: string[] } } }) => bar.inputField.editor.inserted;

test("after Tab or Down, ;c and a page hint key in the results start chrome hints over them, and none of their letters reach the field", () => {
  for (const key of ["Tab", "ArrowDown"]) {
    const walk = setup({ state: HINT_STATE });
    const starts = lend_starts(walk);
    const { bar } = address_bar(walk);
    tab_into(walk, bar, key);
    const semicolon = walk.browser.press(";");
    assert.ok(semicolon.prevented && semicolon.stopped, `; reached the field after ${key}`);
    const c = walk.browser.press("c");
    assert.ok(c.prevented && c.stopped, `c reached the field after ${key}`);
    tab_into(walk, bar, key);
    assert.ok(walk.browser.press("f").prevented, `f reached the field after ${key}`);
    assert.deepEqual(starts, ["browser ; c", "page f"]);
    assert.deepEqual(inserted(bar), []);
  }
});

test("in the Library and Page Info gg types Home and ;c starts chrome hints through the lent start, and any other key drops the held ;", () => {
  for (const type of ["Places:Organizer", "Browser:page-info"]) {
    const walk = setup({ state: HINT_STATE });
    const starts = lend_starts(walk);
    const window = walk.open(type);
    window.finish_load();
    window.focus({ localName: "tree", id: "tree" });
    for (const key of ["g", "g"]) {
      const event = window.press(key);
      assert.ok(event.prevented && event.stopped, `${type}: ${key} reached chrome hints or the tree`);
    }
    walk.run_timers();
    assert.deepEqual(walk.typed.map(({ key }) => key), ["Home"], `${type}: gg did not type Home`);
    window.press(";");
    const c = window.press("c");
    assert.ok(c.prevented && c.stopped, `${type}: c was left to the tree`);
    assert.deepEqual(starts, ["place ; c"]);
    window.press(";");
    assert.ok(window.press("j").prevented, `${type}: j did not walk after a dropped ;`);
    walk.run_timers();
    assert.deepEqual(walk.typed.map(({ key }) => key), ["Home", "ArrowDown"]);
    window.press("g");
    walk.run_timers();
    window.press("g");
    walk.run_timers();
    assert.equal(walk.typed.length, 3, `${type}: a pause between the two g keys ended gg`);
  }
});

test("in the Library a user binding on g still starts chrome hints and gg still types Home", () => {
  const walk = setup({ state: { ...HINT_STATE, chrome_hint_keys: [["g", "B"]] } });
  const starts = lend_starts(walk);
  const library = walk.open("Places:Organizer");
  library.finish_load();
  library.focus({ localName: "tree", id: "tree" });
  library.press("g");
  library.press("g");
  walk.run_timers();
  assert.deepEqual(walk.typed.map(({ key }) => key), ["Home"]);
  library.press("g");
  assert.ok(library.press("B", { shiftKey: true }).prevented);
  assert.deepEqual(starts, ["place g B"]);
});

test("with chrome hints lent but no hint place under the focus (a panel open, the focus in the page), gg types Home and ;c is left to the page", () => {
  const walk = setup({ state: HINT_STATE });
  const starts = lend_starts(walk, { in_place: false });
  walk.browser.focus(walk.tab.browser as Node);
  walk.browser.show(popup("panel", "appMenu-popup", {}, true));
  assert.equal(walk.browser.press("g").prevented, false, "the first g was taken where chrome hints cannot start");
  assert.equal(walk.browser.press(";").prevented, false, "the first ; was taken where chrome hints cannot start");
  assert.equal(walk.browser.press("c").prevented, false, "c was taken");
  walk.browser.press("g");
  assert.ok(walk.browser.press("g").prevented, "gg did not walk the panel");
  walk.run_timers();
  assert.deepEqual(walk.typed.map(({ key }) => key), ["Home"]);
  assert.deepEqual(starts, [], "the walk started chrome hints outside a hint place");
});

test("a remapped binding that starts with g still starts chrome hints in a hint place, and a refused start is still taken", () => {
  const walk = setup({ state: { ...HINT_STATE, chrome_hint_keys: [["g", "x"]] } });
  const starts = lend_starts(walk, { refuse: true });
  const library = walk.open("Places:Organizer");
  library.finish_load();
  library.focus({ localName: "tree", id: "tree" });
  library.press("g");
  assert.ok(library.press("x").prevented);
  assert.deepEqual(starts, ["place g x"]);
  assert.equal(walk.typed.length, 0);
});

test("before the user moved into the results the hint keys are text, and so they are while composing, with chrome hints holding the window or with an older chrome hints", () => {
  const typing = setup({ state: HINT_STATE });
  const starts = lend_starts(typing);
  const { bar } = address_bar(typing);
  for (const key of [";", "c", "f"]) assert.equal(typing.browser.press(key).prevented, false, `${key} was taken while the user typed`);
  tab_into(typing, bar);
  typing.browser.press("x");
  assert.equal(typing.browser.press("f").prevented, false, "f was taken after an edit");
  assert.deepEqual(starts, []);

  const holding = setup({ state: HINT_STATE });
  lend_starts(holding);
  const held_bar = address_bar(holding).bar;
  (holding.firefox.Services.desertfox_browser_module as { hold_keys(win: unknown, owner: string): boolean }).hold_keys(holding.browser.win, "chrome_hints");
  tab_into(holding, held_bar);
  assert.equal(holding.browser.press(";").prevented, false, "; was taken while chrome hints held the window");

  const older = setup({ state: HINT_STATE });
  lend_starts(older, { results: false });
  const older_bar = address_bar(older).bar;
  tab_into(older, older_bar);
  assert.equal(older.browser.press(";").prevented, false, "; was taken with no results start to call");

  const composing = setup({ state: HINT_STATE });
  lend_starts(composing);
  const composing_bar = address_bar(composing).bar;
  tab_into(composing, composing_bar);
  assert.equal(composing.browser.press(";", { isComposing: true }).prevented, false, "a composing ; was taken");
});

test("a held ; goes back into the field ahead of a key off the binding, Escape, j, a pause or a click in the field, a click elsewhere drops it, and a refused start types its keys back", () => {
  const leaves: [string, (walk: ReturnType<typeof setup>) => void, boolean][] = [
    ["x", (walk) => walk.browser.press("x"), false],
    ["Escape", (walk) => walk.browser.press("Escape"), false],
    ["Ctrl+C", (walk) => walk.browser.press("c", { ctrlKey: true }), false],
    ["j", (walk) => walk.browser.press("j"), false],
    ["a pause", (walk) => walk.run_timers(), true],
    ["a click in the field", (walk) => walk.browser.own.fire("mousedown", key_event("mousedown", { target: (walk.browser.win as unknown as { gURLBar: { inputField: unknown } }).gURLBar.inputField })), true],
  ];
  for (const [what, leave] of leaves) {
    const walk = setup({ state: HINT_STATE });
    const starts = lend_starts(walk);
    const { bar, selections } = address_bar(walk);
    tab_into(walk, bar);
    walk.browser.press(";");
    walk.browser.press("Shift");
    assert.deepEqual(inserted(bar), [], `${what}: a Shift gave the ; back`);
    leave(walk);
    assert.deepEqual(inserted(bar), [";"], `${what}: the ; was lost`);
    walk.run_timers();
    assert.deepEqual(inserted(bar), [";"], `${what}: the ; went back twice`);
    assert.deepEqual(starts, [], what);
    assert.deepEqual(selections, [], `${what}: a key after the given back g walked the results`);
  }
  for (const target of [{ localName: "div", className: "urlbarView-row-inner" }, undefined]) {
    const walk = setup({ state: HINT_STATE });
    const starts = lend_starts(walk);
    const { bar } = address_bar(walk);
    tab_into(walk, bar);
    walk.browser.press(";");
    walk.browser.own.fire("mousedown", key_event("mousedown", { target, originalTarget: target }));
    walk.run_timers();
    walk.browser.press("x");
    assert.deepEqual(inserted(bar), [], "a click in the view or the page gave the ; back");
    assert.deepEqual(starts, []);
  }
  const refused = setup({ state: HINT_STATE });
  lend_starts(refused, { refuse: true });
  const { bar } = address_bar(refused);
  tab_into(refused, bar);
  refused.browser.press(";");
  assert.ok(refused.browser.press("c").prevented);
  assert.deepEqual(inserted(bar), [";c"]);
});

// ---- The popup rows of the state, walked by the matcher the commands feature lends.

const row = (keys: string, op: string) => ({ keys: keys.split(" "), op });
// The extension's default popup rows, with J in place of j.
const REMAPPED_ROWS = [row("J", "down"), row("k", "up"), row("h", "left"), row("l", "right"), row("G", "last"), row("g g", "first"), row("<Enter>", "activate"), row("<Escape>", "close"), row("?", "which_key")];
const rows_state = (rows: unknown[] = REMAPPED_ROWS, more: object = {}) => ({ v: BROWSER_MODULE_PROTOCOL_VERSION, enabled: true, keys: [], tabs: {}, keymap_modes: { popup: rows }, ...more });
type PendingCore = { module_pending(win: unknown): unknown; watch_root_list(fn: (win: unknown, shown: boolean, which?: string) => boolean): () => void };
const pending_core = (walk: ReturnType<typeof setup>) => walk.firefox.Services.desertfox_browser_module as unknown as PendingCore;
// Read across the sandbox's realm, so a deep equal compares values only.
const pending_keys = (walk: ReturnType<typeof setup>, win: unknown): unknown => JSON.parse(JSON.stringify(pending_core(walk).module_pending(win) ?? null));
const closable = (node: Node & { state: string }) => Object.assign(node, { hidePopup: () => void (node.state = "closed") });

test("the hello says popup_keymap, and the walk's op table covers every popup op of the protocol", () => {
  const walk = setup({ lend_matcher: true });
  const hello = validate_module_hello(walk.firefox.hello());
  assert.ok(hello.ok && has_hello_feature(hello.value, "popup_keymap"));
  const source = readFileSync(new URL(`../../browser_module/${WALK_FILE}`, import.meta.url), "utf8");
  const typed_ops = Object.keys(JSON.parse(/const TYPED_BY_OP = (\{[^}]*\});/.exec(source)![1]!.replace(/(\w+):/g, '"$1":')) as object);
  assert.deepEqual([...KEYMAP_MODE_OPS.popup].filter((op) => !typed_ops.includes(op)), ["close", "which_key"], "an op of the protocol has no action in the walk");
});

test("with the popup rows a remapped J walks a menu and j is left alone, gg holds the popup prefix panel with no wait, and a key off the rows ends it", () => {
  const walk = setup({ state: rows_state(), lend_matcher: true });
  const { browser, tab, typed, run_timers } = walk;
  browser.focus(tab.browser as Node);
  browser.show(popup("menupopup", "contentAreaContextMenu"));
  assert.ok(browser.press("J", { shiftKey: true }).prevented, "the remapped J did not walk");
  assert.equal(browser.press("j").prevented, false, "j walked with no row for it");
  assert.ok(browser.press("g").prevented, "the first g reached the menu's access keys");
  assert.deepEqual(pending_keys(walk, browser.win), { keys: ["g"], source: "keymap:popup" });
  run_timers();
  assert.ok(browser.press("g").prevented);
  assert.equal(pending_keys(walk, browser.win), null, "gg left the panel open");
  browser.press("g");
  assert.equal(browser.press("x").prevented, false, "x was taken after a held g");
  assert.equal(pending_keys(walk, browser.win), null, "a key off the rows left the panel open");
  for (const key of ["G", "h", "l", "k"]) browser.press(key, { shiftKey: key === "G" });
  run_timers();
  assert.deepEqual(typed.map(({ key }) => key), ["ArrowDown", "Home", "End", "ArrowLeft", "ArrowRight", "ArrowUp"]);
});

test("a remapped key activates and closes, the default Enter and Escape rows stay with Firefox, and a closed menu or a click ends a held g", () => {
  const walk = setup({ state: rows_state([...REMAPPED_ROWS, row("o", "activate"), row("q", "close")]), lend_matcher: true });
  const { browser, tab, typed, run_timers } = walk;
  browser.focus(tab.browser as Node);
  const menu = closable(popup("menupopup", "contentAreaContextMenu"));
  browser.show(menu);
  assert.ok(browser.press("o").prevented, "o did not activate");
  assert.equal(browser.press("Enter").prevented, false, "the default Enter row was taken from Firefox");
  assert.equal(browser.press("Escape").prevented, false, "the default Escape row was taken from Firefox");
  run_timers();
  assert.deepEqual(typed.map(({ key }) => key), ["Enter"]);
  browser.press("g");
  assert.ok(browser.press("q").prevented, "q did not close the menu");
  assert.equal(menu.state, "closed");
  browser.hide(menu);
  const panel = closable(popup("panel", "appMenu-popup", {}, true));
  browser.show(panel);
  browser.press("g");
  assert.deepEqual(pending_keys(walk, browser.win), { keys: ["g"], source: "keymap:popup" });
  browser.own.fire("mousedown", key_event("mousedown", { target: tab.browser, originalTarget: tab.browser }));
  assert.equal(pending_keys(walk, browser.win), null, "a click left the held g");
  assert.ok(browser.press("q").prevented, "q did not close the panel");
  assert.equal(panel.state, "closed");
});

test("? shows the popup root list in a browser window and the next key the walk takes hides it, while the Library gets the keys and no list", () => {
  const walk = setup({ state: rows_state(), lend_matcher: true });
  const lists: string[] = [];
  pending_core(walk).watch_root_list((_win, shown, which) => (lists.push(`${shown} ${which}`), true));
  walk.browser.focus(walk.tab.browser as Node);
  walk.browser.show(popup("menupopup", "contentAreaContextMenu"));
  assert.ok(walk.browser.press("?", { shiftKey: true }).prevented, "? was left to the menu");
  assert.ok(walk.browser.press("k").prevented);
  assert.deepEqual(lists, ["true keymap:popup", "false undefined"]);
  const library = walk.open("Places:Organizer");
  library.finish_load();
  library.focus({ localName: "tree", id: "tree" });
  assert.equal(library.press("?", { shiftKey: true }).prevented, false, "the Library took ? with no list to show");
  assert.ok(library.press("J", { shiftKey: true }).prevented, "the remapped J did not walk the Library");
  assert.equal(lists.length, 2);
});

test("with no popup rows, a bad table or no lent matcher the fixed keys walk and a remapped row does nothing, and an empty table walks nothing", () => {
  const cases = { "no rows": { lend_matcher: true }, "a bad table": { state: rows_state([row("g", "first"), row("g g", "first")]), lend_matcher: true }, "no lent matcher": { state: rows_state() } };
  for (const [name, options] of Object.entries(cases)) {
    const walk = setup(options);
    walk.browser.focus(walk.tab.browser as Node);
    walk.browser.show(popup("menupopup"));
    assert.ok(walk.browser.press("j").prevented, `${name}: j did not walk`);
    assert.equal(walk.browser.press("J", { shiftKey: true }).prevented, false, `${name}: J walked`);
    walk.browser.press("g");
    walk.browser.press("g");
    walk.run_timers();
    assert.deepEqual(walk.typed.map(({ key }) => key), ["ArrowDown", "Home"], name);
  }
  const unbound = setup({ state: rows_state([]), lend_matcher: true });
  unbound.browser.focus(unbound.tab.browser as Node);
  unbound.browser.show(popup("menupopup"));
  assert.equal(unbound.browser.press("j").prevented, false, "j walked with every popup key unbound");
});

test("in a hint place with remapped rows ;c still starts chrome hints, gg and a new zz row walk, and the held g shows the popup panel", () => {
  const walk = setup({ state: rows_state([...REMAPPED_ROWS, row("z z", "last")], { chrome_hint_keys: [[";", "c"]] }), lend_matcher: true });
  const starts = lend_starts(walk);
  const library = walk.open("Places:Organizer");
  library.finish_load();
  library.focus({ localName: "tree", id: "tree" });
  library.press(";");
  const c = library.press("c");
  assert.ok(c.prevented && c.stopped, "c was left to the tree");
  assert.deepEqual(starts, ["place ; c"]);
  assert.equal(pending_keys(walk, library.win), null);
  library.press("g");
  assert.deepEqual(pending_keys(walk, library.win), { keys: ["g"], source: "keymap:popup" });
  for (const key of ["g", "z", "z", "J"]) assert.ok(library.press(key, { shiftKey: key === "J" }).prevented, `${key} was left to the tree`);
  assert.equal(library.press("j").prevented, false, "j walked with no row for it");
  walk.run_timers();
  assert.deepEqual(walk.typed.map(({ key }) => key), ["Home", "End", "ArrowDown"]);
});

test("in the address bar's results a remapped one-key row walks, and the default letter it replaced is text", () => {
  const walk = setup({ state: rows_state(), lend_matcher: true });
  const { bar, selections } = address_bar(walk);
  tab_into(walk, bar);
  assert.ok(walk.browser.press("J", { shiftKey: true }).prevented, "J did not walk the results");
  assert.equal(walk.browser.press("j").prevented, false, "j walked the results with no row for it");
  assert.deepEqual(selections, ["down 1"]);
});

test("a key another feature holds the window for never reaches the popup matcher, so it holds no prefix and shows no panel", () => {
  const walk = setup({ state: rows_state(), lend_matcher: true });
  const core = walk.firefox.Services.desertfox_browser_module as { hold_keys(win: unknown, owner: string): void; release_keys(win: unknown, owner: string): void };
  walk.browser.focus(walk.tab.browser as Node);
  walk.browser.show(popup("menupopup"));
  core.hold_keys(walk.browser.win, "chrome_hints");
  assert.equal(walk.browser.press("g").prevented, false, "the walk took a held key");
  assert.equal(pending_keys(walk, walk.browser.win), null, "a held key reached the popup matcher");
  core.release_keys(walk.browser.win, "chrome_hints");
  walk.browser.press("g");
  assert.ok(walk.browser.press("g").prevented, "a g before the hold ended finished gg");
  walk.run_timers();
  assert.deepEqual(walk.typed.map(({ key }) => key), ["Home"]);
});

test("in a hint place a walk key before g keeps the popup g panel, and a panel that closes drops its held g", () => {
  const walk = setup({ state: rows_state(REMAPPED_ROWS, { chrome_hint_keys: [[";", "c"]] }), lend_matcher: true });
  lend_starts(walk);
  const library = walk.open("Places:Organizer");
  library.finish_load();
  library.focus({ localName: "tree", id: "tree" });
  library.press("J", { shiftKey: true });
  assert.ok(library.press("g").prevented);
  assert.deepEqual(pending_keys(walk, library.win), { keys: ["g"], source: "keymap:popup" }, "the walk key before g cleared the g panel");
  const app_menu = popup("panel", "appMenu-popup", {}, true);
  walk.browser.show(app_menu);
  walk.browser.focus({ localName: "toolbarbutton", id: "appMenu-zoom" });
  assert.ok(walk.browser.press("g").prevented, "g was left to the panel");
  assert.deepEqual(pending_keys(walk, walk.browser.win), { keys: ["g"], source: "keymap:popup" });
  walk.browser.hide(app_menu);
  assert.equal(pending_keys(walk, walk.browser.win), null, "the closed panel kept its held g");
});

test("a row on a key the walk types stays Firefox's, so the typed key coming back types nothing more", () => {
  const walk = setup({ state: rows_state([...REMAPPED_ROWS, row("<ArrowDown>", "down"), row("<Home>", "first")]), lend_matcher: true });
  walk.browser.focus(walk.tab.browser as Node);
  walk.browser.show(popup("menupopup"));
  assert.ok(walk.browser.press("J", { shiftKey: true }).prevented);
  walk.run_timers();
  // Firefox delivers the typed arrow key as a trusted key in the same window.
  assert.equal(walk.browser.press("ArrowDown").prevented, false, "the typed arrow key was taken again");
  assert.equal(walk.browser.press("Home").prevented, false);
  walk.run_timers();
  assert.deepEqual(walk.typed.map(({ key }) => key), ["ArrowDown"], "one press typed more than one arrow key");
});

test("a keymap that unbinds every popup key publishes an empty table, which walks nothing, and no published table keeps the fixed keys", () => {
  const checked = (id: string, args: Record<string, unknown> | undefined) => {
    const command = registry.get(id);
    const result = command && check_args(command, args);
    return result?.ok ? result.args : undefined;
  };
  const keymap = { popup: Object.fromEntries(Object.keys(DEFAULT_KEYMAP.popup ?? {}).map((key) => [key, ""])) };
  const compiled = compile_config({ config: { ...empty_config(), keymap: keymap as never }, default_keymap: DEFAULT_KEYMAP, default_site_rows: DEFAULT_SITE_ROWS, get_command: (id) => registry.get(id), enum_sources: {} }).compiled;
  const published = keymap_mode_rows_of(compiled, checked, ["popup"]);
  for (const [name, keymap_modes] of Object.entries({ "every key unbound": published, "no table": undefined })) {
    const walk = setup({ state: { v: BROWSER_MODULE_PROTOCOL_VERSION, enabled: true, keys: [], tabs: {}, ...(keymap_modes && { keymap_modes }) }, lend_matcher: true });
    walk.browser.focus(walk.tab.browser as Node);
    walk.browser.show(popup("menupopup"));
    assert.equal(walk.browser.press("j").prevented, name === "no table", `${name}: j`);
    walk.run_timers();
    assert.equal(walk.typed.length, name === "no table" ? 1 : 0, name);
  }
});

// ---- A panel opened by a click leaves the focus in the page. The walk takes the focus into the panel, so the page hears none of the keys.

// A walking panel with one item to take the focus, in the active window, with chrome hints lent that call the panel's inside a hint place only once the focus is there.
function mouse_opened_panel(options = {}) {
  const walk = setup({ state: HINT_STATE, ...options });
  const { browser, tab, firefox } = walk;
  let page_focuses = 0;
  (tab.browser as { focus?: () => void }).focus = () => void page_focuses++;
  (firefox.Services.focus as { activeWindow: unknown }).activeWindow = browser.win;
  const panel = Object.assign(popup("panel", "downloadsPanel"), { first_item: undefined as unknown as Node });
  panel.first_item = { localName: "richlistitem", parentNode: panel };
  const starts = lend_starts(walk, { in_place: () => (browser.win.document as { commandDispatcher: { focusedElement: unknown } }).commandDispatcher.focusedElement === panel.first_item });
  browser.focus(tab.browser as Node);
  return { ...walk, panel, starts, page_focuses: () => page_focuses, services: firefox.Services as { focus: { activeWindow: unknown } } };
}

test("a walking panel opened with the focus in the page takes the focus at the first key, so gg types Home and the page hears no g", () => {
  const { browser, panel, typed, run_timers, starts } = mouse_opened_panel();
  browser.show(panel);
  assert.equal(browser.win.document.commandDispatcher.focusedElement?.localName, "browser", "the focus moved before any key");
  for (const key of ["g", "g"]) {
    const event = browser.press(key);
    assert.ok(event.prevented && event.stopped, `${key} reached the page`);
  }
  assert.equal(browser.win.document.commandDispatcher.focusedElement, panel.first_item);
  run_timers();
  assert.deepEqual(typed.map(({ key }) => key), ["Home"]);
  browser.press(";");
  assert.ok(browser.press("c").prevented, "c was left to the page");
  assert.deepEqual(starts, ["place ; c"], "chrome hints did not start from the panel");
});

test("a chord, a key that starts no longer row, and a focus Firefox already put in the panel, move nothing", () => {
  const { browser, panel, run_timers } = mouse_opened_panel();
  browser.show(panel);
  let moves = 0;
  browser.on_advance = () => void moves++;
  browser.press("g", { ctrlKey: true });
  browser.press("g", { altKey: true });
  assert.equal(moves, 0, "a chord moved the focus");
  browser.press("j");
  assert.equal(moves, 0, "j moved the focus, which hints started from the page rely on staying put");
  browser.focus({ localName: "richlistitem", parentNode: panel });
  browser.press("g");
  run_timers();
  assert.equal(moves, 0, "the walk moved a focus that was in the panel already");
});

test("a field in the page keeps the focus under a panel", () => {
  const { browser, panel } = mouse_opened_panel();
  const field = { localName: "input", type: "text" };
  browser.focus(field);
  browser.show(panel);
  browser.press("g");
  assert.equal(browser.win.document.commandDispatcher.focusedElement, field, "a field lost the focus to the panel");
});

test("a plain panel takes no focus, and a panel with nothing to focus hands the focus back to the page", () => {
  const plain = mouse_opened_panel();
  const identity = Object.assign(popup("panel", "identity-box-panel"), { first_item: { localName: "button" } });
  plain.browser.show(identity);
  plain.browser.press("g");
  assert.equal(plain.browser.win.document.commandDispatcher.focusedElement?.localName, "browser", "a panel the walk does not take got the focus");
  const empty = mouse_opened_panel();
  const page = empty.tab.browser as unknown as Node & { focus(): void };
  const elsewhere = { localName: "toolbarbutton" };
  empty.panel.first_item = undefined as unknown as Node;
  empty.browser.on_advance = () => empty.browser.focus(elsewhere);
  page.focus = () => empty.browser.focus(page);
  empty.browser.show(empty.panel);
  empty.browser.press("g");
  assert.equal(empty.browser.win.document.commandDispatcher.focusedElement, page, "the focus stayed on the next element of the window");
});

test("a panel that hides gives the focus back to the page", () => {
  const { browser, panel, run_timers, page_focuses } = mouse_opened_panel();
  browser.show(panel);
  browser.press("g");
  browser.hide(panel);
  browser.focus(undefined);
  assert.equal(page_focuses(), 0, "the focus moved inside the hide event");
  run_timers();
  assert.equal(page_focuses(), 1);
});

test("a panel that closes as the focus moves into it still gives the focus back, and takes no key after", () => {
  const { browser, panel, run_timers, page_focuses, typed } = mouse_opened_panel();
  browser.show(panel);
  browser.on_advance = () => browser.hide(panel);
  browser.press("g");
  browser.focus(undefined);
  run_timers();
  assert.equal(page_focuses(), 1);
  assert.equal(browser.press("j").prevented, false, "j was taken with no panel open");
  assert.deepEqual(typed, []);
});

test("the walk ending with the panel still open gives the focus back to the page", () => {
  const { browser, panel, page_focuses } = mouse_opened_panel();
  browser.show(panel);
  browser.press("g");
  assert.equal(page_focuses(), 0);
  browser.win.close();
  assert.equal(page_focuses(), 1);
});

test("a focus the walk did not take is not returned when the walk ends", () => {
  const { browser, panel, page_focuses } = mouse_opened_panel();
  browser.focus({ localName: "input", type: "text" });
  browser.show(panel);
  browser.press("g");
  browser.win.close();
  assert.equal(page_focuses(), 0);
});

test("a g that chrome hints hold the window's keys for, or that no lent start can take, leaves the focus in the page", () => {
  const held = mouse_opened_panel();
  let moves = 0;
  held.browser.on_advance = () => void moves++;
  const core = held.firefox.Services.desertfox_browser_module as { keys_held_by: (win: unknown) => unknown };
  core.keys_held_by = () => "chrome_hints";
  held.browser.show(held.panel);
  held.browser.press("g");
  assert.equal(moves, 0, "a g held for chrome hints moved the focus");
  core.keys_held_by = () => undefined;
  held.browser.press("g");
  assert.equal(moves, 1, "the move never happens, so the test above proves nothing");
  const bare = setup({ state: HINT_STATE });
  bare.browser.focus(bare.tab.browser as Node);
  const panel = Object.assign(popup("panel", "downloadsPanel"), { first_item: { localName: "richlistitem" } });
  bare.browser.on_advance = () => void moves++;
  bare.browser.show(panel);
  bare.browser.press("g");
  assert.equal(moves, 1, "a g moved the focus with no chrome hints lent");
});
