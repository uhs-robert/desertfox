import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import "../../src/background/command_modules.ts";
import { chrome_hint_keys_of_keymap, sidebar_rows_of, tab_range_rows_of, which_key_table_of_keymap } from "../../src/background/browser_module.ts";
import { compile_config } from "../../src/background/compile.ts";
import { DEFAULT_SITE_ROWS } from "../../src/background/default_site_rows.ts";
import * as protocol from "../../src/shared/browser_module_protocol.ts";
import { BROWSER_MODULE_PROTOCOL_VERSION, DEVTOOLS_TOOL_SECOND_KEYS } from "../../src/shared/browser_module_protocol.ts";
import type { ScopeTree, WhichKeyTable } from "../../src/shared/browser_module_protocol.ts";
import { locked_page_command_ids, scope_tree_of } from "../../src/shared/browser_module_scope.ts";
import { empty_config } from "../../src/shared/config/config_load.ts";
import { DEFAULT_KEYMAP } from "../../src/shared/keys/default_keymap.ts";
import { registry } from "../../src/shared/registry/builtin.ts";
import { check_args } from "../../src/shared/registry/check_args.ts";
import { UI_STYLE_NAMES } from "../../src/shared/ui_style_names.ts";
import { plain } from "./chrome_windows.ts";
import { COMMANDS_FILE, create_firefox, IME_DISABLED, IME_ENABLED, key_event, source_of } from "./fake_firefox.ts";
import type { FakeEvent } from "./fake_firefox.ts";

const WHICH_KEY_FILE = "desertfox-whichkey.js";
const KEYMAP = compile_config({ config: empty_config(), default_keymap: DEFAULT_KEYMAP, default_site_rows: DEFAULT_SITE_ROWS, get_command: (id) => registry.get(id), enum_sources: {} }).compiled;
const real_check = (id: string, args: Record<string, unknown> | undefined) => {
  const command = registry.get(id);
  const checked = command && check_args(command, args);
  return checked?.ok ? checked.args : undefined;
};
const TREE = scope_tree_of(KEYMAP, locked_page_command_ids(registry.list()), real_check);
const TABLE = which_key_table_of_keymap(KEYMAP, TREE, (id) => registry.get(id), {}, { mode_rows: { sidebar_keys: sidebar_rows_of(KEYMAP, real_check), chrome_hint_keys: chrome_hint_keys_of_keymap(KEYMAP), tab_range_keys: tab_range_rows_of(KEYMAP, real_check), devtools_keys: DEVTOOLS_TOOL_SECOND_KEYS } })!;
const COLORS = { bg_core: "#101010", fg_core: "#cdd6f4", primary: "#89b4fa", secondary: "#b4befe" };
const state = (patch: Record<string, unknown> = {}) => ({ v: BROWSER_MODULE_PROTOCOL_VERSION, enabled: true, keys: [], tabs: {}, tree: TREE, which_key: TABLE, bar_theme: { dark: COLORS, light: { ...COLORS, bg_core: "#eff1f5" } }, ...patch });

// The few parts of the chrome DOM the panel builds with. Text goes in as text nodes, and nothing here parses markup.
class FakeElement {
  localName: string;
  className = "";
  title = "";
  text = "";
  children: (FakeElement | string)[] = [];
  parentNode: FakeElement | null = null;
  shadow: FakeElement | undefined;
  shadow_mode: string | undefined;
  adoptedStyleSheets: unknown[] = [];
  attrs = new Map<string, string>();
  style_values = new Map<string, string>();
  style = {
    cssText: "",
    gridTemplateColumns: "",
    visibility: "",
    setProperty: (name: string, value: string) => void this.style_values.set(name, value),
    removeProperty: (name: string) => void this.style_values.delete(name),
  };
  constructor(local_name: string) {
    this.localName = local_name;
  }
  get textContent(): string {
    return this.text + this.children.map((child) => (typeof child === "string" ? child : child.textContent)).join("");
  }
  set textContent(text: string) {
    this.text = String(text);
    this.children = [];
  }
  getAttribute(name: string) {
    return this.attrs.get(name) ?? null;
  }
  setAttribute(name: string, value: string) {
    this.attrs.set(name, value);
  }
  append(...items: (FakeElement | string)[]) {
    for (const item of items) {
      if (typeof item !== "string") {
        item.remove();
        item.parentNode = this;
      }
      this.children.push(item);
    }
  }
  replaceChildren(...items: (FakeElement | string)[]) {
    for (const child of this.children) if (typeof child !== "string") child.parentNode = null;
    this.children = [];
    this.append(...items);
  }
  remove() {
    if (!this.parentNode) return;
    this.parentNode.children = this.parentNode.children.filter((child) => child !== this);
    this.parentNode = null;
  }
  attachShadow({ mode }: { mode: string }) {
    this.shadow = new FakeElement("#shadow");
    this.shadow_mode = mode;
    return this.shadow;
  }
  all(): FakeElement[] {
    return this.children.flatMap((child) => (typeof child === "string" ? [] : [child, ...child.all(), ...(child.shadow ? [child.shadow, ...child.shadow.all()] : [])]));
  }
}

type Core = { show_root_list(win: unknown): void; hide_root_list(win: unknown): void; module_pending(win: unknown): unknown; shut_down(): void; watch_pending(fn: (win: unknown) => void): () => void; set_pending_keys(win: unknown, source: unknown, keys: unknown, options?: { held?: boolean }): boolean };

const BASE_URL = "moz-extension://0123abcd-0000-4000-8000-00000000cafe/";
// A look file value that no answer ever comes for.
const HANG = "\0hang";
const LOOK_FILES: Record<string, string | undefined> = { [`${BASE_URL}ui_styles/reticle/panels.css`]: "/*reticle look*/", [`${BASE_URL}ui_styles/neovim/panels.css`]: "/*neovim look*/" };

function make_chrome_window(firefox: ReturnType<typeof create_firefox>, { fail_progress = false, dark = true, look_files = LOOK_FILES } = {}) {
  // The addresses the panel asked the package for, and a package that answers from `look_files`.
  const fetched: string[] = [];
  const window = firefox.make_window();
  // The look read's deadline (1500 ms) waits for the test to fire it, apart from the window's other timers, and the clock that spaces a retry moves only when the test says so.
  const deadlines: Array<{ run: () => void; live: boolean }> = [];
  const plain_set_timeout = window.win.setTimeout;
  const plain_clear_timeout = window.win.clearTimeout;
  let clock_ms = 0;
  const root = new FakeElement("html");
  root.setAttribute("windowtype", "navigator:browser");
  const progress_listeners = new Set<{ onLocationChange(progress: unknown, request: unknown, location: unknown, flags: number): void }>();
  Object.assign(window.win.document, { documentElement: root, createElementNS: (_ns: string, tag: string) => new FakeElement(tag), createElement: (tag: string) => new FakeElement(tag) });
  Object.assign(window.win, {
    innerHeight: 800,
    TextEncoder,
    performance: { now: () => clock_ms },
    setTimeout: (run: () => void, ms: number) => (ms === 1500 ? -deadlines.push({ run, live: true }) : plain_set_timeout(run)),
    clearTimeout: (handle: number) => (handle < 0 ? void (deadlines[-handle - 1]!.live = false) : plain_clear_timeout(handle)),
    fetch: async (url: string) => {
      fetched.push(url);
      const text = look_files[url];
      if (text === HANG) return new Promise(() => {});
      if (text === undefined) throw new Error("no such file");
      return { ok: true, text: async () => text };
    },
    matchMedia: () => ({ matches: dark }),
    CSSStyleSheet: class {
      text = "";
      replaceSync(text: string) {
        this.text = text;
      }
    },
  });
  Object.assign(window.win.gBrowser, {
    addProgressListener: (listener: never) => {
      if (fail_progress) throw new Error("addProgressListener changed");
      progress_listeners.add(listener);
    },
    removeProgressListener: (listener: never) => void progress_listeners.delete(listener),
  });
  window.load();
  const first = window.add_tab();
  const second = window.add_tab();
  let on = first.browser;
  const press = (key: string, patch: Partial<FakeEvent> = {}) => window.press(key_event(key, { target: on, originalTarget: on, ...patch }));
  const type = (...keys: string[]) => keys.map((key) => press(key));
  const on_tab = (tab: typeof first) => {
    on = tab.browser;
    window.select(tab);
    window.fire_tab_select();
  };
  const host = () => root.children.find((child): child is FakeElement => typeof child !== "string" && child.className === "desertfox-whichkey-host");
  const shown = () => {
    const panel = host()?.shadow?.children[0];
    if (!host() || typeof panel !== "object") return undefined;
    const elements = panel.all();
    return {
      title: elements.find((element) => element.className === "chip")?.textContent,
      rows: elements.filter((element) => element.className.startsWith("row ") || element.className === "row").map((row) => row.textContent),
      footer: elements.find((element) => element.className === "footer")?.textContent,
      frame: elements.find((element) => element.className.startsWith("frame"))?.className,
    };
  };
  const load_document = (flags = 0) => {
    first.browser.innerWindowID++;
    for (const listener of [...progress_listeners]) listener.onLocationChange({ isTopLevel: true }, null, null, flags);
  };
  const fire_look_deadline = () => deadlines.filter((one) => one.live).forEach((one) => ((one.live = false), one.run()));
  const advance_clock = (ms: number) => void (clock_ms += ms);
  return { window, root, first, second, press, type, on_tab, host, shown, load_document, progress_listeners, fetched, fire_look_deadline, advance_clock };
}

function started({ written = state() as unknown, fail_progress = false, dark = true, look_files = LOOK_FILES } = {}) {
  const firefox = create_firefox({ extra_files: { [COMMANDS_FILE]: source_of(COMMANDS_FILE), [WHICH_KEY_FILE]: source_of(WHICH_KEY_FILE) } });
  firefox.start_extension();
  const chrome = make_chrome_window(firefox, { fail_progress, dark, look_files });
  if (written !== null) firefox.write_state(written);
  const core = firefox.Services.desertfox_browser_module as Core;
  return { firefox, core, ...chrome };
}

const rows_of = (path: string) => TABLE.panels[path]!.rows.map((row) => `${row.keys}➜${row.command}`);

test("a prefix shows its panel after the delay, drawn from the table with the page panel's look", () => {
  const { type, shown, window, host, firefox } = started();
  type("g");
  assert.equal(shown(), undefined, "nothing before the delay");
  window.run_timers();
  assert.deepEqual(shown(), { title: "+Go", rows: rows_of("g"), footer: "ESCclose", frame: "frame square" });
  assert.equal(host()!.shadow_mode, "closed");
  assert.match(host()!.style.cssText, /pointer-events: none/);
  assert.deepEqual(firefox.errors, []);
});

test("a hold shows its group's panel at once, with the leave footer, and keeps it after a key", () => {
  const { type, press, shown, window } = started();
  type("g");
  press(" ");
  // The hold needs no delay, only the zero-length timer of the page panel's timer.
  window.run_timers();
  assert.deepEqual(shown(), { title: "+Go", rows: rows_of("g"), footer: "SPCleaveESCclose", frame: "frame square" });
  press("x");
  window.run_timers();
  assert.equal(shown()?.footer, "SPCleaveESCclose");
});

test("the panel takes the theme's colors as checked hex values, by the color scheme, and leaves a bad one to the sheet's default", () => {
  const dark = started({ written: state({ bar_theme: { dark: { ...COLORS, primary: "red; background: url(x)" }, light: COLORS } }) });
  dark.type("g");
  dark.window.run_timers();
  const values = dark.host()!.style_values;
  assert.equal(values.get("--desertfox-bg-core"), "#101010");
  assert.equal(values.get("--desertfox-fg-core"), "#cdd6f4");
  assert.equal(values.has("--desertfox-primary"), false);
  const light = started({ dark: false });
  light.type("g");
  light.window.run_timers();
  assert.equal(light.host()!.style_values.get("--desertfox-bg-core"), "#eff1f5");
  const none = started({ written: state({ bar_theme: undefined }) });
  none.type("g");
  none.window.run_timers();
  assert.equal(none.host()!.style_values.size, 0);
});

test("a panel that is up follows the next prefix key at once, and a leaf hides it", () => {
  const { type, shown, window } = started();
  type("g");
  window.run_timers();
  type("o");
  assert.equal(shown(), undefined, "the next key hides the old panel first");
  window.run_timers();
  assert.deepEqual(shown()?.rows, rows_of("g o"));
  assert.equal(shown()?.title, "+Go » +Open quickmark");
});

test("a leaf, a key that ends no sequence and Escape each hide the panel", () => {
  for (const ending of ["g", "ö", "Escape"]) {
    const { type, shown, window } = started();
    type("g");
    window.run_timers();
    assert.ok(shown(), ending);
    type(ending);
    assert.equal(shown(), undefined, ending);
    window.run_timers();
    assert.equal(shown(), undefined, `${ending}: no panel comes back`);
  }
});

test("a key that arrives during the delay cancels it, so a stale panel never draws", () => {
  const leaf = started();
  leaf.type("g", "g");
  leaf.window.run_timers();
  assert.equal(leaf.shown(), undefined, "gg ran before the delay ended");
  const deeper = started();
  deeper.type("g", "o");
  deeper.window.run_timers();
  assert.deepEqual(deeper.shown()?.rows, rows_of("g o"), "only the newest prefix draws");
});

test("a guard reset hides the panel: a key typed in a field ends the sequence", () => {
  const { type, press, shown, window } = started();
  type("g");
  window.run_timers();
  window.win.windowUtils.IMEStatus = IME_ENABLED;
  press("a");
  assert.equal(shown(), undefined);
  window.win.windowUtils.IMEStatus = IME_DISABLED;
});

test("a tab switch, a load of another document and the window losing the focus each hide the panel and its pending delay", () => {
  const tab = started();
  tab.type("g");
  tab.window.run_timers();
  tab.on_tab(tab.second);
  assert.equal(tab.shown(), undefined, "tab switch");
  const pending_tab = started();
  pending_tab.type("g");
  pending_tab.on_tab(pending_tab.second);
  pending_tab.window.run_timers();
  assert.equal(pending_tab.shown(), undefined, "a tab switch during the delay");

  const load = started();
  load.type("g");
  load.window.run_timers();
  load.load_document(1);
  assert.ok(load.shown(), "a move within the page keeps it");
  load.load_document();
  assert.equal(load.shown(), undefined, "another document");
  const silent = started();
  silent.type("g");
  silent.first.browser.innerWindowID++;
  silent.window.run_timers();
  assert.equal(silent.shown(), undefined, "a document change with no event still draws nothing");

  const blur = started();
  blur.type("g");
  blur.window.run_timers();
  blur.window.fire("deactivate");
  assert.equal(blur.shown(), undefined, "window blur");
});

test("the pref, the toolbar switch and the consent setting turning off mid-panel each hide it", () => {
  const pref = started();
  pref.type("g");
  pref.window.run_timers();
  pref.firefox.set_pref(false);
  assert.equal(pref.shown(), undefined, "pref off");
  const toolbar = started();
  toolbar.type("g");
  toolbar.window.run_timers();
  toolbar.firefox.write_state(state({ enabled: false }));
  assert.equal(toolbar.shown(), undefined, "toolbar switch off");
  const consent = started();
  consent.type("g");
  consent.window.run_timers();
  // The setting turning off removes the state, as the extension's `storage.session.remove` does.
  const extension = consent.firefox.extension!;
  const old_value = extension.bucket.get("desertfox_browser_module_state");
  extension.bucket.delete("desertfox_browser_module_state");
  extension.listeners.forEach((listener) => listener({ desertfox_browser_module_state: { oldValue: old_value } }));
  assert.equal(consent.shown(), undefined, "the state removed");
});

test("a new tree hides the panel, and a rewrite with the same tree and table keeps it", () => {
  const { type, shown, window, firefox } = started();
  type("g");
  window.run_timers();
  firefox.write_state(state({ tabs: { "9": { mode: "normal", live: false } } }));
  assert.ok(shown(), "same tree");
  const tree: ScopeTree = structuredClone(TREE);
  delete tree.children["J"];
  firefox.write_state(state({ tree }));
  assert.equal(shown(), undefined, "a new tree ends the walk and the panel");
});

test("a table change takes effect at the next sequence, read once per sequence", () => {
  const { type, shown, window, firefox } = started();
  type("g");
  window.run_timers();
  const renamed: WhichKeyTable = structuredClone(TABLE);
  renamed.panels["g"]!.title = ["+Elsewhere"];
  firefox.write_state(state({ which_key: renamed }));
  assert.equal(shown()?.title, "+Go");
  type("Escape", "g");
  window.run_timers();
  assert.equal(shown()?.title, "+Elsewhere");
});

test("which-key off, no table, or a prefix with no panel draws nothing and sets no timer", () => {
  for (const written of [state({ which_key: undefined }), state({ which_key: { ...TABLE, delay_ms: 0 } })]) {
    const { type, shown, window } = started({ written });
    type("g");
    assert.equal(window.timer_count(), 0);
    window.run_timers();
    assert.equal(shown(), undefined);
  }
  const counted = started();
  counted.type("5");
  counted.window.run_timers();
  assert.equal(counted.shown(), undefined, "a bare count lists nothing");
});

test("a skipped prefix waits for no delay of its own, as on a page", () => {
  const { type, shown, window } = started({ written: state({ which_key: { ...TABLE, skip: ["g"] } }) });
  type("g");
  window.run_timers();
  assert.equal(shown(), undefined);
  type("o");
  window.run_timers();
  assert.deepEqual(shown()?.rows, rows_of("g o"));
});

const ROOT_KEYS = ["<A-?>", "?"];
// The module's own tree holds `?` and `<A-?>` as help.whichkey leaves when the keymap binds them there.
const bound_tree = (tree: ScopeTree): ScopeTree => ({ ...tree, children: { ...tree.children, "?": { native: "help.whichkey", args: {} } } });

test("help.whichkey shows the root list at once, and the next key, Escape, a tab switch or a load hides it", async () => {
  for (const key of ROOT_KEYS) {
    for (const ending of ["j", "Escape", "tab", "load"]) {
      const { press, shown, window, on_tab, second, load_document, firefox } = started({ written: state({ tree: bound_tree(TREE) }) });
      press(key, key === "<A-?>" ? { key: "?", altKey: true } : {});
      assert.deepEqual(shown(), { title: "keys", rows: TABLE.root!.rows.map((row) => `${row.keys}➜${row.command}`), footer: "ESCclose", frame: "frame square" }, key);
      window.run_timers();
      // The next key is another event, so the opening key's own notice is over.
      await Promise.resolve();
      assert.ok(shown(), `${key}: it stays, the walk has no timeout`);
      if (ending === "tab") on_tab(second);
      else if (ending === "load") load_document();
      else press(ending);
      assert.equal(shown(), undefined, `${key} then ${ending}`);
      assert.deepEqual(firefox.errors, []);
    }
  }
});

test("help.whichkey draws nothing without a root panel or when the module may not act", () => {
  const { press, shown } = started({ written: state({ tree: bound_tree(TREE), which_key: { ...TABLE, root: undefined } }) });
  press("?");
  assert.equal(shown(), undefined);
  const off = started({ written: state({ tree: bound_tree(TREE), enabled: false }) });
  off.press("?");
  assert.equal(off.shown(), undefined);
});

test("the root list draws in the window of the key only, and a key closes only that window's list", async () => {
  const { firefox, press, shown } = started({ written: state({ tree: bound_tree(TREE) }) });
  const other = make_chrome_window(firefox);
  press("?");
  assert.ok(shown());
  assert.equal(other.shown(), undefined, "the other window draws nothing");
  other.press("?");
  assert.ok(other.shown());
  await Promise.resolve();
  press("j");
  assert.equal(shown(), undefined);
  assert.ok(other.shown(), "a key in one window leaves the other's list");
});

test("a prefix panel that is up gives way to the root list from , ? and the list stays after the keys' own notices", async () => {
  const { type, shown, window, firefox } = started();
  type(",");
  window.run_timers();
  assert.equal(shown()?.title, "+DesertFox");
  type("?");
  assert.equal(shown()?.title, "keys");
  window.run_timers();
  await Promise.resolve();
  assert.deepEqual(shown()?.rows, TABLE.root!.rows.map((row) => `${row.keys}➜${row.command}`), "the delay of the , panel drew nothing over the list");
  type("j");
  assert.equal(shown(), undefined);
  assert.deepEqual(firefox.errors, []);
});

test("show_root_list and hide_root_list open and close the list for a caller outside the key walk, and the next keydown closes it", async () => {
  const { core, window, shown, press, firefox } = started();
  const win = vm.runInContext("globalThis", window.win.context!);
  core.show_root_list(win);
  assert.equal(shown()?.title, "keys");
  await Promise.resolve();
  assert.ok(shown(), "the call's own turn does not close it");
  core.hide_root_list(win);
  assert.equal(shown(), undefined);
  core.show_root_list(win);
  await Promise.resolve();
  press("Shift");
  assert.equal(shown(), undefined, "a keydown the key walk never counts still closes it");
  press("Shift");
  core.hide_root_list(win);
  assert.deepEqual(firefox.errors, []);
});

test("show_root_list with \"hint\" draws the hint mode key list, and the same call with no panel name still draws the root list", async () => {
  const { core, window, shown, firefox } = started();
  const win = vm.runInContext("globalThis", window.win.context!);
  const rows_of_panel = (rows: { keys: string; command: string }[]) => rows.map((row) => `${row.keys}➜${row.command}`);
  (core.show_root_list as (win: unknown, which?: string) => void)(win, "hint");
  assert.deepEqual(shown()?.rows, rows_of_panel(TABLE.hint!.rows));
  core.hide_root_list(win);
  assert.equal(shown(), undefined);
  core.show_root_list(win);
  assert.deepEqual(shown()?.rows, rows_of_panel(TABLE.root!.rows));
  core.hide_root_list(win);
  assert.deepEqual(firefox.errors, []);
});

test("show_root_list with \"keymap:media\" draws the generic media root, falls back to the table's media panel from an older extension, and draws nothing with neither", () => {
  const generic = { title: ["keys"], rows: [{ keys: "l", command: "Seek forward" }] };
  const old_panel = { title: ["keys"], rows: [{ keys: "h", command: "Seek back" }] };
  const draw = (which_key: Record<string, unknown>) => {
    const { core, window, shown, firefox } = started({ written: state({ which_key: { ...TABLE, ...which_key } }) });
    show_list(core, window, "keymap:media");
    assert.deepEqual(firefox.errors, []);
    return shown()?.rows;
  };
  assert.deepEqual(draw({ media: old_panel, keymap_modes: { media: { panels: {}, root: generic } } }), ["l➜Seek forward"], "the generic root wins");
  assert.deepEqual(draw({ keymap_modes: { media: { panels: {}, root: generic } } }), ["l➜Seek forward"], "a generic root alone");
  assert.deepEqual(draw({ media: old_panel }), ["h➜Seek back"], "an extension from before the generic root");
  assert.equal(draw({}), undefined, "neither: no list, so the caller leaves the key to the page");
});

test("a hint list with no hint panel in the table draws nothing, and an unknown panel name falls back to the root list", () => {
  const { core, window, shown, firefox } = started({ written: state({ which_key: { ...TABLE, hint: undefined } }) });
  const win = vm.runInContext("globalThis", window.win.context!);
  (core.show_root_list as (win: unknown, which?: string) => void)(win, "hint");
  assert.equal(shown(), undefined);
  const other = started();
  const other_win = vm.runInContext("globalThis", other.window.win.context!);
  (other.core.show_root_list as (win: unknown, which?: string) => void)(other_win, "panels");
  assert.deepEqual(other.shown()?.rows, TABLE.root!.rows.map((row) => `${row.keys}➜${row.command}`), "an unknown name fell back to the root list");
  assert.deepEqual(firefox.errors, []);
  assert.deepEqual(other.firefox.errors, []);
});

test("a hostile hint panel leaves the table out", () => {
  const { core, window, shown } = started({ written: state({ which_key: { ...TABLE, hint: { title: ["keys"], rows: [{ keys: "a", command: "x\u202ey" }] } } }) });
  const win = vm.runInContext("globalThis", window.win.context!);
  (core.show_root_list as (win: unknown, which?: string) => void)(win, "hint");
  assert.equal(shown(), undefined);
  core.show_root_list(win);
  assert.equal(shown(), undefined, "the root list is part of the same table");
});

test("two shows in one turn leave one closing listener, and a key closes the list and removes it", async () => {
  const { core, window, shown, press, firefox } = started();
  const win = vm.runInContext("globalThis", window.win.context!);
  const base = window.listener_count("keydown");
  core.show_root_list(win);
  core.show_root_list(win);
  await Promise.resolve();
  assert.equal(window.listener_count("keydown"), base + 1);
  press("Shift");
  assert.equal(shown(), undefined);
  assert.equal(window.listener_count("keydown"), base, "the listener removed itself");
  core.show_root_list(win);
  await Promise.resolve();
  assert.ok(shown(), "a later show still works");
  assert.deepEqual(firefox.errors, []);
});

test("hide_root_list leaves a prefix panel alone", () => {
  const { core, window, shown, type } = started();
  const win = vm.runInContext("globalThis", window.win.context!);
  type(",");
  window.run_timers();
  assert.equal(shown()?.title, "+DesertFox");
  core.hide_root_list(win);
  assert.equal(shown()?.title, "+DesertFox");
});

test("a start that fails after the list is wired leaves the whichkey part off, so the hello says no which_key_root", () => {
  const { firefox } = started({ fail_progress: true });
  assert.equal(protocol.has_hello_feature(firefox.hello() as protocol.ModuleHello, "which_key_root"), false);
});

test("the module says which_key_root in its hello, so the extension sends the leaf only to a module that shows the list", () => {
  const { firefox } = started();
  assert.ok(protocol.has_hello_feature(firefox.hello() as protocol.ModuleHello, "which_key_root"));
});

test("the module says which_key_256 in its hello, so the extension sends it more than 64 panels", () => {
  const { firefox } = started();
  assert.ok(protocol.has_hello_feature(firefox.hello() as protocol.ModuleHello, "which_key_256"));
});

test("the module takes a table of 65 to 256 panels and drops one of 257", () => {
  const filler = (count: number) => Object.fromEntries(Array.from({ length: count }, (_, index) => [`<F${index + 1}>`, { title: ["+F"], rows: [{ keys: "a", command: "b" }] }]));
  for (const [others, drawn] of [[64, true], [255, true], [256, false]] as const) {
    const { type, shown, window } = started({ written: state({ which_key: { ...TABLE, panels: { g: TABLE.panels["g"]!, ...filler(others) } } }) });
    type("g");
    window.run_timers();
    assert.equal(shown()?.title === "+Go", drawn, `${others + 1} panels`);
  }
});

test("a hostile root panel leaves the table out, so a prefix draws nothing either", () => {
  for (const root of [{ title: ["keys"], rows: [] }, { title: ["keys"], rows: [{ keys: "a", command: "x‮y" }] }, "x"]) {
    const { press, type, shown, window, firefox } = started({ written: state({ tree: bound_tree(TREE), which_key: { ...TABLE, root } }) });
    press("?");
    type("g");
    window.run_timers();
    assert.equal(shown(), undefined);
    assert.deepEqual(firefox.errors, []);
  }
});

test("a hostile table draws nothing, and text never becomes markup", () => {
  const panel = TABLE.panels["g"]!;
  const hostile = [
    { ...TABLE, panels: { g: { ...panel, rows: [{ keys: "a", command: "x‮y" }] } } },
    { ...TABLE, panels: { g: { ...panel, title: ["\u0007"] } } },
    { ...TABLE, panels: { g: { ...panel, rows: [{ keys: "a", command: "x".repeat(61) }] } } },
    { ...TABLE, panels: { g: { ...panel, rows: [{ keys: { toString: "a" }, command: "x" }] } } },
    { ...TABLE, panels: { g: { ...panel, rows: [] } } },
    { ...TABLE, panels: { g: panel, pad: { title: [], rows: Array.from({ length: 80 }, () => ({ keys: "a", command: "x".repeat(60) })) }, more: "x".repeat(10_000_000) } },
    { ...TABLE, delay_ms: "300" },
    { ...TABLE, border: "url(x)" },
    { ...TABLE, panels: JSON.parse(`{"__proto__": ${JSON.stringify(panel)}}`) },
    "x",
  ];
  for (const which_key of hostile) {
    const { type, shown, window, firefox } = started({ written: state({ which_key }) });
    type("g");
    window.run_timers();
    assert.equal(shown(), undefined, JSON.stringify(which_key).slice(0, 80));
    assert.deepEqual(firefox.errors, []);
  }
  const markup = started({ written: state({ which_key: { ...TABLE, panels: { g: { title: ["<b>Go</b>"], rows: [{ keys: "<a>", command: "<img src=x onerror=alert(1)>" }] } } } }) });
  markup.type("g");
  markup.window.run_timers();
  assert.deepEqual(markup.shown()?.rows, ["<a>➜<img src=x onerror=alert(1)>"]);
  assert.equal(markup.shown()?.title, "<b>Go</b>");
  assert.doesNotMatch(source_of(WHICH_KEY_FILE), /innerHTML|outerHTML|insertAdjacentHTML|createContextualFragment|DOMParser|\.href\b|loadURI|fixupAndLoadURIString/);
});

test("the feature sends nothing and writes nothing: the half-typed keys stay in the module", () => {
  const { type, window, firefox } = started();
  const before = [...firefox.extension!.bucket.keys()].sort();
  type("g");
  window.run_timers();
  type("o");
  window.run_timers();
  assert.equal(firefox.read_holder("desertfox_browser_module_from_module"), undefined);
  assert.deepEqual([...firefox.extension!.bucket.keys()].sort(), before);
  assert.doesNotMatch(source_of("sources/whichkey.js"), /core\.send\b|extensionStorageSession\.(set|remove)\b/);
});

test("two windows each draw their own panel, and a reset in one leaves the other", () => {
  const { firefox, type, shown, window } = started();
  const other = make_chrome_window(firefox);
  type("g");
  window.run_timers();
  other.type("g");
  other.window.run_timers();
  assert.ok(shown() && other.shown());
  other.type("Escape");
  assert.equal(other.shown(), undefined);
  assert.ok(shown(), "the first window keeps its panel");
  firefox.set_pref(false);
  assert.equal(shown(), undefined, "a reset of every window hides them all");
});

test("a window that closes with its panel up lets go of the core's watcher and its listeners, with no error", () => {
  const { type, window, firefox, progress_listeners, core } = started();
  const win = vm.runInContext("globalThis", window.win.context!);
  type("g");
  window.close();
  assert.equal(progress_listeners.size, 0);
  assert.equal(window.listener_count("deactivate"), 0);
  window.run_timers();
  firefox.set_pref(false);
  assert.equal(core.module_pending(win), undefined);
  assert.deepEqual(firefox.errors, []);
});

test("a shut down hides the panel", () => {
  const { type, shown, window, core } = started();
  type("g");
  window.run_timers();
  core.shut_down();
  window.run_timers();
  assert.equal(shown(), undefined);
});

test("a shut down during the show delay leaves no panel behind", () => {
  const { type, shown, window, core } = started();
  type("g");
  core.shut_down();
  window.run_timers();
  assert.equal(shown(), undefined);
});

test("a failed start leaves this window without the panel, and the keys still work", () => {
  const { type, shown, window, firefox, first } = started({ fail_progress: true });
  assert.ok(firefox.errors.some((error) => /which-key panel is off in a window: Error: addProgressListener changed/.test(error)), firefox.errors.join("\n"));
  type("g");
  window.run_timers();
  assert.equal(shown(), undefined);
  type("Escape", "x", "p");
  assert.equal(first.browser.stops, 1, "xp still stops the page");
  assert.equal(window.listener_count("deactivate"), 0, "the start undid its listeners");
});

test("a watcher that throws is logged and the key still runs", () => {
  const { type, core, firefox, first } = started();
  core.watch_pending(() => {
    throw new Error("boom");
  });
  type("x", "p");
  assert.equal(first.browser.stops, 1);
  assert.ok(firefox.errors.some((error) => /a watcher of the half-typed keys failed: Error: boom/.test(error)));
});

test("the feature's copy of the names and limits equals src/shared", () => {
  // The source, as the bundle prints a number its own way.
  const source = source_of("sources/whichkey.js");
  const constant = (name: string) => new RegExp(`const ${name} = (\\d+);`).exec(source)?.[1];
  for (const name of ["MAX_WHICH_KEY_BYTES", "MAX_WHICH_KEY_PANELS", "MAX_WHICH_KEY_ROWS", "MAX_WHICH_KEY_ROOT_ROWS", "MAX_WHICH_KEY_TITLE_PARTS", "MAX_WHICH_KEY_LABEL_CHARS", "MAX_WHICH_KEY_SKIP", "MAX_WHICH_KEY_DELAY_MS", "MAX_KEY_CHARS", "MAX_SEQUENCE_KEYS", "MAX_WORKSPACE_SLOT"] as const) assert.equal(constant(name), String(protocol[name]), name);
  assert.equal(new RegExp(`const PROTOCOL_VERSION = (\\d+);`).exec(source)?.[1], String(BROWSER_MODULE_PROTOCOL_VERSION));
  assert.match(source, new RegExp(`const STATE_STORAGE_KEY = "${protocol.BROWSER_MODULE_STATE_STORAGE_KEY}";`));
  assert.deepEqual(JSON.parse(/const WHICH_KEY_BORDERS = (\[[^\]]*\]);/.exec(source)![1]!), protocol.WHICH_KEY_BORDERS);
  assert.equal(constant("MAX_WHICH_KEY_MODE_PANELS"), String(protocol.MAX_WHICH_KEY_MODE_PANELS));
  assert.equal(constant("MAX_KEYMAP_MODES"), String(protocol.MAX_WHICH_KEY_KEYMAP_MODES));
  assert.match(source, new RegExp(`const DEVTOOLS_ROWS_LIST = "${protocol.DEVTOOLS_ROWS_LIST}";`));
  assert.deepEqual(JSON.parse(/const WHICH_KEY_MODE_SOURCES = (\[[^\]]*\]);/.exec(source)![1]!), protocol.WHICH_KEY_MODE_SOURCES);
  assert.deepEqual(JSON.parse(/const PENDING_SOURCES = (\[[^\]]*\]);/.exec(source_of("desertfox-browser.js"))![1]!), [...protocol.WHICH_KEY_MODE_SOURCES, ...protocol.KEYMAP_MODE_NAMES.map((name) => `keymap:${name}`), "keymap:media"], "the core's list of sources");
  const roles = JSON.parse(/const THEME_ROLES = (\[[^\]]*\]);/.exec(source)![1]!) as string[];
  assert.ok(roles.every((role) => (protocol.BAR_ROLES as readonly string[]).includes(role)));
});

test("watch_pending hears each key the taker saw and each reset, with the window or undefined for every window, until it stops", () => {
  const { type, press, core, window, firefox } = started();
  const win = vm.runInContext("globalThis", window.win.context!);
  const heard: unknown[] = [];
  const stop = core.watch_pending((changed) => heard.push(changed === win ? "this window" : changed));
  type("g", "g");
  window.win.windowUtils.IMEStatus = IME_ENABLED;
  press("a");
  window.win.windowUtils.IMEStatus = IME_DISABLED;
  firefox.set_pref(false);
  assert.deepEqual(heard, ["this window", "this window", "this window", undefined]);
  stop();
  firefox.set_pref(true);
  type("g");
  assert.equal(heard.length, 4);
});

// ---- Keys another feature holds half typed (`set_pending_keys`): the sidebar table and the strip's tab range.

const mode_rows_of = (source: "sidebar" | "range", path: string) => TABLE.modes![source]![path]!.rows.map((row) => `${row.keys}➜${row.command}`);
const window_of = (window: { win: { context?: unknown } }) => vm.runInContext("globalThis", window.win.context as vm.Context);

test("a feature's half-typed keys show the panel of its own set after the delay, and clearing them hides it", () => {
  const { core, window, shown } = started();
  const win = window_of(window);
  assert.equal(core.set_pending_keys(win, "sidebar", ["g"]), true);
  assert.equal(shown(), undefined, "nothing before the delay");
  window.run_timers();
  assert.deepEqual(shown(), { title: "+Go", rows: mode_rows_of("sidebar", "g"), footer: "ESCclose", frame: "frame square" });
  assert.notDeepEqual(shown()?.rows, rows_of("g"), "the sidebar g listed the Go group");
  core.set_pending_keys(win, "sidebar", undefined);
  assert.equal(shown(), undefined);
  core.set_pending_keys(win, "range", ["y"]);
  window.run_timers();
  assert.deepEqual([shown()?.title, shown()?.rows], ["+Copy", mode_rows_of("range", "y")]);
  core.set_pending_keys(win, "range", ["g"], { held: true });
  window.run_timers();
  assert.deepEqual([shown()?.rows, shown()?.footer], [mode_rows_of("range", "g"), "SPCleaveESCclose"]);
  core.set_pending_keys(win, "range", undefined);
  window.run_timers();
  assert.equal(shown(), undefined);
});

test("the DevTools g keys show the panel of the devtools set, held, with the labels of its second keys", () => {
  const { core, window, shown } = started();
  const win = window_of(window);
  assert.equal(core.set_pending_keys(win, "devtools", ["g"], { held: true }), true);
  window.run_timers();
  assert.deepEqual(shown(), { title: "+Go", rows: ["t➜Next tool", "T➜Previous tool"], footer: "SPCleaveESCclose", frame: "frame square" });
  core.set_pending_keys(win, "devtools", undefined);
  assert.equal(shown(), undefined);
});

test("set_pending_keys refuses a source off the list and bad keys, and one source's clear leaves another's keys", () => {
  const { core, window } = started();
  const win = window_of(window);
  for (const [source, keys] of [["panels", ["g"]], ["sidebar", []], ["sidebar", ["g x"]], ["sidebar", "g"], ["sidebar", Array(9).fill("g")], ["sidebar", ["\u0007"]]] as const) assert.equal(core.set_pending_keys(win, source, keys), false, JSON.stringify([source, keys]));
  assert.equal(core.module_pending(win), undefined);
  core.set_pending_keys(win, "sidebar", ["g"]);
  core.set_pending_keys(win, "range", undefined);
  assert.deepEqual(plain(core.module_pending(win)), { keys: ["g"], source: "sidebar" });
});

test("a page key drops a stale sidebar pending, the sidebar's clear leaves the walk, and keys set later reset the walk", () => {
  const { core, window, shown, type } = started();
  const win = window_of(window);
  core.set_pending_keys(win, "sidebar", ["g"]);
  type("g");
  assert.deepEqual(plain(core.module_pending(win)), { keys: ["g"] });
  window.run_timers();
  assert.deepEqual(shown()?.rows, rows_of("g"), "the stale sidebar g drew over the page walk");
  core.set_pending_keys(win, "sidebar", undefined);
  assert.deepEqual(plain(core.module_pending(win)), { keys: ["g"] }, "the sidebar cleared the page walk");
  window.run_timers();
  assert.deepEqual(shown()?.rows, rows_of("g"));
  type("Escape");
  assert.equal(core.module_pending(win), undefined, "the page key left the sidebar's keys");
  // Keys a feature sets while the walk holds keys reset the walk: the newer keys win.
  type("g");
  core.set_pending_keys(win, "range", ["y"]);
  assert.deepEqual(plain(core.module_pending(win)), { keys: ["y"], source: "range" }, "the walk under way hid the newer keys");
  window.run_timers();
  assert.deepEqual(shown()?.rows, mode_rows_of("range", "y"));
  core.set_pending_keys(win, "range", undefined);
  assert.equal(core.module_pending(win), undefined, "the walk came back after the feature cleared");
  // A page walk that ends while a feature's keys are set leaves no panel of them either: the page key dropped them.
  core.set_pending_keys(win, "sidebar", ["g"]);
  type("g", "g");
  window.run_timers();
  assert.deepEqual([core.module_pending(win), shown()], [undefined, undefined]);
});

test("g on the page, a click into the sidebar and g there show the sidebar's panel, and gg there leaves no page panel behind", () => {
  const { core, window, shown, type } = started();
  const win = window_of(window);
  type("g");
  window.run_timers();
  assert.deepEqual(shown()?.rows, rows_of("g"));
  // A click moves the focus with no key, so the walk still holds its g when the sidebar takes the next one.
  core.set_pending_keys(win, "sidebar", ["g"]);
  window.run_timers();
  assert.deepEqual([shown()?.title, shown()?.rows], ["+Go", mode_rows_of("sidebar", "g")]);
  core.set_pending_keys(win, "sidebar", undefined);
  window.run_timers();
  assert.deepEqual([core.module_pending(win), shown()], [undefined, undefined]);
});

test("a feature's keys end with a tab switch, a reset of every window and a shut down", () => {
  const tab = started();
  tab.core.set_pending_keys(window_of(tab.window), "sidebar", ["g"]);
  tab.on_tab(tab.second);
  tab.window.run_timers();
  assert.deepEqual([tab.core.module_pending(window_of(tab.window)), tab.shown()], [undefined, undefined], "tab switch");
  tab.on_tab(tab.first);
  assert.equal(tab.core.module_pending(window_of(tab.window)), undefined, "the keys came back with their tab");

  const off = started();
  off.core.set_pending_keys(window_of(off.window), "range", ["y"]);
  off.window.run_timers();
  assert.ok(off.shown());
  off.firefox.set_pref(false);
  off.window.run_timers();
  assert.deepEqual([off.core.module_pending(window_of(off.window)), off.shown()], [undefined, undefined], "module off");

  const shut = started();
  shut.core.set_pending_keys(window_of(shut.window), "sidebar", ["g"]);
  shut.core.shut_down();
  shut.window.run_timers();
  assert.deepEqual([shut.core.module_pending(window_of(shut.window)), shut.shown()], [undefined, undefined], "shut down");
});

test("two windows keep separate feature keys", () => {
  const { firefox, core, window, shown } = started();
  const other = make_chrome_window(firefox);
  core.set_pending_keys(window_of(window), "sidebar", ["g"]);
  core.set_pending_keys(window_of(other.window), "range", ["y"]);
  window.run_timers();
  other.window.run_timers();
  assert.deepEqual([shown()?.title, other.shown()?.title], ["+Go", "+Copy"]);
  core.set_pending_keys(window_of(other.window), "range", undefined);
  assert.equal(other.shown(), undefined);
  assert.deepEqual(plain(core.module_pending(window_of(window))), { keys: ["g"], source: "sidebar" });
  assert.ok(shown(), "the first window lost its panel");
});

test("a table with no panel set, or a hostile one, draws nothing for a feature's keys", () => {
  const { modes: _, ...without } = TABLE;
  const none = started({ written: state({ which_key: without }) });
  none.core.set_pending_keys(window_of(none.window), "sidebar", ["g"]);
  none.window.run_timers();
  assert.equal(none.shown(), undefined);
  const hostile = started({ written: state({ which_key: { ...TABLE, modes: { sidebar: { g: { title: ["x"], rows: [{ keys: "g", command: "\u202e" }] } } } } }) });
  hostile.core.set_pending_keys(window_of(hostile.window), "sidebar", ["g"]);
  hostile.type("g");
  hostile.window.run_timers();
  assert.equal(hostile.shown(), undefined, "a bad set must leave the whole table out");
});

test("a keymap mode's half-typed keys show its own panel, and show_root_list with the mode's name shows its root list", async () => {
  const popup = { title: ["popup"], rows: [{ keys: "j", command: "Next item" }, { keys: "g", command: "+1 key", more: true as const }] };
  const g = { title: ["+g"], rows: [{ keys: "g", command: "First item" }] };
  const { core, window, shown } = started({ written: state({ which_key: { ...TABLE, keymap_modes: { popup: { root: popup, panels: { g } } } } }) });
  const win = window_of(window);
  assert.equal(core.set_pending_keys(win, "keymap:popup", ["g"]), true);
  window.run_timers();
  assert.deepEqual(shown()?.rows, ["g➜First item"]);
  core.set_pending_keys(win, "keymap:popup", undefined);
  assert.equal(shown(), undefined);
  (core as unknown as { show_root_list(win: unknown, which: string): void }).show_root_list(win, "keymap:popup");
  assert.deepEqual(shown()?.rows, ["j➜Next item", "g➜+1 key"]);
  core.hide_root_list(win);
  (core as unknown as { show_root_list(win: unknown, which: string): void }).show_root_list(win, "devtools");
  assert.deepEqual(shown()?.rows, rows_of_root(), "a name that is no keymap mode shows the root list");
});

const rows_of_root = () => TABLE.root!.rows.map((row) => `${row.keys}➜${row.command}`);

test("the lists of the devtools rows replace the pushed table's lists for the source keymap:devtools, and a table without them keeps the pushed lists", () => {
  const pushed = { root: { title: ["devtools"], rows: [{ keys: "x", command: "Pushed root" }] }, panels: { g: { title: ["+g"], rows: [{ keys: "q", command: "Pushed g" }] } } };
  const own = { root: { title: ["devtools"], rows: [{ keys: "y", command: "Row root" }] }, panels: { g: { title: ["+g"], rows: [{ keys: "g", command: "First row" }] } } };
  const show = (core: unknown, win: unknown, which: string) => (core as { show_root_list(win: unknown, which: string): void }).show_root_list(win, which);
  const drawn = (keymap_modes: Record<string, unknown>) => {
    const { core, window, shown } = started({ written: state({ which_key: { ...TABLE, keymap_modes } }) });
    const win = window_of(window);
    core.set_pending_keys(win, "keymap:devtools", ["g"]);
    window.run_timers();
    const panel = shown()?.rows;
    core.set_pending_keys(win, "keymap:devtools", undefined);
    show(core, win, "keymap:devtools");
    return { panel, root: shown()?.rows };
  };
  assert.deepEqual(drawn({ devtools: pushed, devtools_rows: own }), { panel: ["g➜First row"], root: ["y➜Row root"] });
  assert.deepEqual(drawn({ devtools: pushed }), { panel: ["q➜Pushed g"], root: ["x➜Pushed root"] });
  assert.deepEqual(drawn({ devtools: pushed, devtools_rows: { panels: own.panels } }), { panel: ["g➜First row"], root: undefined }, "a rows list with no root leaves the pushed root out");
});

test("a keymap mode named devtools keeps its panels and root list apart from the devtools set and the root list", () => {
  const devtools_root = { title: ["devtools"], rows: [{ keys: "x", command: "Mode root" }] };
  const { core, window, shown } = started({ written: state({ which_key: { ...TABLE, keymap_modes: { devtools: { root: devtools_root, panels: { g: { title: ["+g"], rows: [{ keys: "q", command: "Mode g" }] } } } } } }) });
  const win = window_of(window);
  core.set_pending_keys(win, "devtools", ["g"], { held: true });
  window.run_timers();
  assert.deepEqual(shown()?.rows, TABLE.modes!.devtools!["g"]!.rows.map((row) => `${row.keys}➜${row.command}`), "the keymap mode replaced the devtools set");
  core.set_pending_keys(win, "devtools", undefined);
  const show = (which: string) => (core as unknown as { show_root_list(win: unknown, which: string): void }).show_root_list(win, which);
  show("keymap:devtools");
  assert.deepEqual(shown()?.rows, ["x➜Mode root"]);
  core.hide_root_list(win);
  show("devtools");
  assert.deepEqual(shown()?.rows, rows_of_root(), "the keymap mode took the plain root list");
});

const many_rows = (count: number) => ({ title: ["many"], rows: Array.from({ length: count }, (_, index) => ({ keys: `k${index}`, command: `c${index}` })) });
const show_list = (core: Core, window: { win: { context?: unknown } }, which?: string) => (core.show_root_list as (win: unknown, which?: string) => boolean | undefined)(window_of(window), which);

test("the hello says the whichkey part, so the extension sends as many mode names and first-key rows as this file reads, and a failed start gets the smaller limits", () => {
  const limits = ({ firefox }: ReturnType<typeof started>) => protocol.module_which_key_limits(firefox.hello() as protocol.ModuleHello);
  assert.deepEqual(limits(started()), { modes: protocol.MAX_WHICH_KEY_KEYMAP_MODES, root_rows: protocol.MAX_WHICH_KEY_ROOT_ROWS });
  assert.deepEqual(limits(started({ fail_progress: true })), { modes: protocol.LEGACY_MAX_WHICH_KEY_KEYMAP_MODES, root_rows: protocol.MAX_WHICH_KEY_ROWS });
});

// A window opened between an update and the restart runs this file against the old core, which refuses the part name and returns false.
test("this file on a core whose set_hello_flag refuses the part still starts and shows its panel", () => {
  const firefox = create_firefox({ extra_files: { [COMMANDS_FILE]: source_of(COMMANDS_FILE), [WHICH_KEY_FILE]: `Services.desertfox_browser_module.set_hello_flag = () => false;\n${source_of(WHICH_KEY_FILE)}` } });
  firefox.start_extension();
  const { type, shown, window } = make_chrome_window(firefox);
  firefox.write_state(state());
  type("g");
  window.run_timers();
  assert.equal(shown()?.title, "+Go");
  assert.deepEqual(firefox.errors, []);
});

test("a table over the name limit keeps its first 16 lists and every other panel", async () => {
  const letters = [..."abcdefghijklmnopqrst"];
  const keymap_modes = Object.fromEntries(letters.map((letter) => [`mode_${letter}`, { root: { title: ["keys"], rows: [{ keys: letter, command: "x" }] }, panels: {} }]));
  const { core, window, shown, type } = started({ written: state({ which_key: { ...TABLE, keymap_modes } }) });
  const list_of = (letter: string) => (show_list(core, window, `keymap:mode_${letter}`), shown()?.rows);
  for (const letter of ["a", "p"]) {
    assert.deepEqual(list_of(letter), [`${letter}➜x`]);
    core.hide_root_list(window_of(window));
  }
  assert.equal(list_of("q"), undefined, "the 17th name is dropped");
  await Promise.resolve();
  type("g");
  window.run_timers();
  assert.deepEqual(shown()?.rows, rows_of("g"));
});

test("a list over its row limit keeps its first rows: 96 of the root, 80 of any other", () => {
  const { core, window, shown } = started({ written: state({ which_key: { ...TABLE, root: many_rows(97), hint: many_rows(81), media: many_rows(81), keymap_modes: { caret: { root: many_rows(81), panels: {} }, media: { root: many_rows(81), panels: {} } }, panels: { ...TABLE.panels, g: many_rows(81) } } }) });
  for (const [which, kept] of [[undefined, 96], ["hint", 80], ["keymap:media", 80], ["keymap:caret", 80]] as const) {
    show_list(core, window, which);
    assert.deepEqual([shown()?.rows.length, shown()?.rows.at(-1)], [kept, `k${kept - 1}➜c${kept - 1}`], which ?? "root");
    core.hide_root_list(window_of(window));
  }
});

test("a bad row past the limit is never read, a bad one inside it still leaves the table out", () => {
  const bad = { keys: "", command: "x" };
  for (const [at, drawn] of [[96, true], [95, false]] as const) {
    const root = many_rows(97);
    root.rows[at] = bad;
    const { core, window, shown } = started({ written: state({ which_key: { ...TABLE, root } }) });
    show_list(core, window);
    assert.equal(shown() !== undefined, drawn, String(at));
  }
});

test("a table over the byte cap is left out whole, however long its lists are", () => {
  const root = { title: ["keys"], rows: Array.from({ length: 5000 }, () => ({ keys: "a", command: "x".repeat(20) })) };
  const { core, window, shown } = started({ written: state({ which_key: { ...TABLE, root } }) });
  show_list(core, window);
  assert.equal(shown(), undefined);
});

test("another add-on's panel: its keys show the panel of the surface set, and its root list the surface list, never the page's", () => {
  const surface = { g: { title: ["+Go"], rows: [{ keys: "g", command: "Top" }] } };
  const surface_root = { title: ["keys"], rows: [{ keys: "j", command: "Scroll down" }] };
  const { core, window, shown, firefox } = started({ written: state({ which_key: { ...TABLE, modes: { ...TABLE.modes, surface }, keymap_modes: { surface: { panels: {}, root: surface_root } } } }) });
  const win = window_of(window);
  assert.equal(core.set_pending_keys(win, "surface", ["g"]), true);
  window.run_timers();
  assert.deepEqual([shown()?.title, shown()?.rows], ["+Go", ["g➜Top"]]);
  core.set_pending_keys(win, "surface", ["d"]);
  window.run_timers();
  assert.equal(shown(), undefined, "a group of no panel key shows nothing");
  (core.show_root_list as (win: unknown, which?: string) => void)(win, "keymap:surface");
  assert.deepEqual(shown()?.rows, ["j➜Scroll down"]);
  core.hide_root_list(win);
  assert.deepEqual(firefox.errors, []);
});

// ---- The live workspace rows of `workspaces.read`.

const workspace_asks = (firefox: ReturnType<typeof started>["firefox"]) =>
  ((firefox.read_holder("desertfox_browser_module_from_module") ?? []) as { id?: string; kind?: string; args?: unknown }[]).filter((message) => message.kind === "workspaces.read").map((message) => ({ id: message.id!, args: plain(message.args) }));
const answer_workspaces = (firefox: ReturnType<typeof started>["firefox"], id: string, reply: Record<string, unknown>) => firefox.extension_writes("desertfox_browser_module_from_extension", [{ v: BROWSER_MODULE_PROTOCOL_VERSION, reply_to: id, ...reply }]);
const LIVE = JSON.stringify([
  { slot: 1, text: "mail (3)", current: true },
  { slot: 2, text: "code (5, sound) shown in another window", muted: true },
  { slot: 4, text: "notes (1)" },
]);
const static_w_rows = () => rows_of("w");
// The row classes of the panel up, by the row's text.
const row_classes = (host: FakeElement | undefined) => new Map((host?.shadow?.all() ?? []).filter((element) => element.className.startsWith("row")).map((row) => [row.textContent, row.className]));

test("the first key of a sequence that reaches the workspace rows asks once with the selected tab only, and the reply puts the live text and marks on the slot rows", () => {
  const { type, window, firefox, shown, host } = started();
  type("w");
  const asks = workspace_asks(firefox);
  assert.equal(asks.length, 1);
  assert.deepEqual(Object.keys(asks[0]!.args as object), ["tab_id"], "no key or text of the sequence leaves the module");
  answer_workspaces(firefox, asks[0]!.id, { ok: true, value: LIVE });
  window.run_timers();
  const rows = shown()!.rows;
  assert.ok(rows.includes("1➜mail (3)") && rows.includes("2➜code (5, sound) shown in another window") && rows.includes("4➜notes (1)"));
  assert.ok(!rows.some((row) => /^[35-9]➜/.test(row)), "a slot with no workspace has no row");
  assert.ok(rows.includes("w➜Open workspace"), "the other rows stay");
  const classes = row_classes(host());
  assert.equal(classes.get("1➜mail (3)"), "row current");
  assert.equal(classes.get("2➜code (5, sound) shown in another window"), "row muted");
  assert.equal(classes.get("4➜notes (1)"), "row");
  assert.deepEqual(firefox.errors, []);
});

test("a reply after the panel is up draws it again, and a sequence that reaches no workspace row asks nothing", () => {
  const { type, window, firefox, shown } = started();
  type("w");
  window.run_timers();
  assert.deepEqual(shown()!.rows, static_w_rows(), "the table's rows until the reply");
  answer_workspaces(firefox, workspace_asks(firefox)[0]!.id, { ok: true, value: LIVE });
  assert.ok(shown()!.rows.includes("1➜mail (3)"));
  type("Escape", "g");
  window.run_timers();
  assert.equal(workspace_asks(firefox).length, 1);
});

test("a late reply draws nothing once its sequence ended, and the next sequence keeps its own rows", () => {
  const { type, window, firefox, shown, on_tab, second } = started();
  type("w");
  const first_ask = workspace_asks(firefox)[0]!.id;
  type("Escape");
  answer_workspaces(firefox, first_ask, { ok: true, value: LIVE });
  assert.equal(shown(), undefined, "a closed panel stays closed");
  type("w");
  window.run_timers();
  assert.deepEqual(shown()!.rows, static_w_rows(), "the reply of the ended sequence is not the new one's");
  const second_ask = workspace_asks(firefox).at(-1)!.id;
  assert.notEqual(second_ask, first_ask);
  on_tab(second);
  answer_workspaces(firefox, second_ask, { ok: true, value: LIVE });
  assert.equal(shown(), undefined, "a tab switch ended the sequence the reply was for");
});

test("a refusal, as an older extension gives for the unknown kind, and a bad reply keep the table's rows", () => {
  const bad_values = [
    JSON.stringify([{ slot: 1, text: "a‮b" }]),
    JSON.stringify([{ slot: 0, text: "zero" }]),
    JSON.stringify([{ slot: 33, text: "far" }]),
    JSON.stringify([{ slot: 1, text: "x".repeat(61) }]),
    JSON.stringify([{ slot: 1, text: "" }]),
    JSON.stringify([{ slot: 1, text: "one" }, { slot: 1, text: "again" }]),
    JSON.stringify({ slot: 1, text: "not a list" }),
    "not json",
    JSON.stringify("x".repeat(13000)),
  ];
  for (const reply of [{ ok: false, error: "unknown kind" }, { ok: true }, ...bad_values.map((value) => ({ ok: true, value }))]) {
    const { type, window, firefox, shown } = started();
    type("w");
    answer_workspaces(firefox, workspace_asks(firefox)[0]!.id, reply);
    window.run_timers();
    assert.deepEqual(shown()!.rows, static_w_rows(), JSON.stringify(reply).slice(0, 80));
    assert.deepEqual(firefox.errors, []);
  }
  const empty = started();
  empty.type("w");
  answer_workspaces(empty.firefox, workspace_asks(empty.firefox)[0]!.id, { ok: true, value: "[]" });
  empty.window.run_timers();
  assert.deepEqual(empty.shown()!.rows, static_w_rows(), "a window with no workspace keeps the table's rows");
});

test("one ask waits per window: a sequence started before the reply takes that ask over and draws its rows", () => {
  const { type, window, firefox, shown } = started();
  type("w");
  type("Escape", "w");
  assert.equal(workspace_asks(firefox).length, 1, "the second sequence sends no ask of its own");
  window.run_timers();
  assert.deepEqual(shown()!.rows, static_w_rows());
  answer_workspaces(firefox, workspace_asks(firefox)[0]!.id, { ok: true, value: LIVE });
  assert.ok(shown()!.rows.includes("1➜mail (3)"), "the reply serves the sequence that is up now");
  type("Escape", "w");
  assert.equal(workspace_asks(firefox).length, 2, "the reply freed the window's ask");
});

test("an ask whose reply never comes frees the window after 2 s, and the next sequence asks again and draws its own reply", () => {
  // The sender's clock, read from the test, so the wait can pass without a real 2 s.
  let now = 1000;
  const firefox = create_firefox({
    extra_files: { [COMMANDS_FILE]: source_of(COMMANDS_FILE), [WHICH_KEY_FILE]: source_of(WHICH_KEY_FILE) },
    patch_source: (name, source) => (name === "desertfox-workspace-rows.js" ? source.replace("const now = Date.now();", "const now = Services.desertfox_test_now();") : source),
  });
  (firefox.Services as Record<string, unknown>)["desertfox_test_now"] = () => now;
  firefox.start_extension();
  const chrome = make_chrome_window(firefox);
  firefox.write_state(state());
  chrome.type("w");
  assert.equal(workspace_asks(firefox).length, 1);
  chrome.type("Escape");
  now += 1999;
  chrome.type("w");
  assert.equal(workspace_asks(firefox).length, 1, "the lost ask still waits");
  chrome.type("Escape");
  now += 1;
  chrome.type("w");
  const asks = workspace_asks(firefox);
  assert.equal(asks.length, 2, "the wait ran out, so the new sequence sends its own ask");
  answer_workspaces(firefox, asks[1]!.id, { ok: true, value: LIVE });
  chrome.window.run_timers();
  assert.ok(chrome.shown()!.rows.includes("1➜mail (3)"));
});

test("a reply for a sequence that ended while a later one took no ask draws nothing", () => {
  const { type, window, firefox, shown } = started();
  type("w");
  type("Escape", "w", "Escape");
  answer_workspaces(firefox, workspace_asks(firefox)[0]!.id, { ok: true, value: LIVE });
  window.run_timers();
  assert.equal(shown(), undefined);
});

test("a panel whose slot rows all lose their workspace shows nothing, and an empty reply keeps the table's rows", () => {
  const only_slots = { ...TABLE, panels: { ...TABLE.panels, w: { title: ["+Workspaces"], rows: [{ keys: "3", command: "Workspace 3", slot: 3 }, { keys: "5", command: "Workspace 5", slot: 5 }] } } };
  const { type, window, firefox, shown } = started({ written: state({ which_key: only_slots }) });
  type("w");
  window.run_timers();
  assert.deepEqual(shown()!.rows, ["3➜Workspace 3", "5➜Workspace 5"]);
  answer_workspaces(firefox, workspace_asks(firefox)[0]!.id, { ok: true, value: LIVE });
  assert.equal(shown(), undefined, "no workspace 3 or 5 exists, so no row is left");
  type("Escape", "w");
  answer_workspaces(firefox, workspace_asks(firefox).at(-1)!.id, { ok: true, value: "[]" });
  window.run_timers();
  assert.deepEqual(shown()!.rows, ["3➜Workspace 3", "5➜Workspace 5"]);
});

test("a table with no slot rows, as an older extension writes, asks nothing", () => {
  const unmarked = { ...TABLE, panels: Object.fromEntries(Object.entries(TABLE.panels).map(([path, panel]) => [path, { ...panel, rows: panel.rows.map(({ slot: _slot, ...row }) => row) }])) };
  const { type, window, firefox, shown } = started({ written: state({ which_key: unmarked }) });
  type("w");
  window.run_timers();
  assert.deepEqual(workspace_asks(firefox), []);
  assert.deepEqual(shown()!.rows, static_w_rows());
});

test("a private window asks nothing and keeps the table's rows", () => {
  const firefox = create_firefox({ extra_files: { [COMMANDS_FILE]: source_of(COMMANDS_FILE), [WHICH_KEY_FILE]: source_of(WHICH_KEY_FILE) } });
  firefox.start_extension({ private_access: true });
  const chrome = make_chrome_window(firefox);
  (chrome.window.win as { private_window?: boolean }).private_window = true;
  firefox.write_state(state());
  chrome.type("w");
  chrome.window.run_timers();
  assert.deepEqual(workspace_asks(firefox), []);
  assert.deepEqual(chrome.shown()!.rows, static_w_rows());
});

test("a bad slot on a row refuses the table, as a bad `more` does", () => {
  const bad = { ...TABLE, panels: { ...TABLE.panels, w: { ...TABLE.panels["w"]!, rows: [{ keys: "1", command: "Workspace 1", slot: 1.5 }] } } };
  const { type, window, shown } = started({ written: state({ which_key: bad }) });
  type("g");
  window.run_timers();
  assert.equal(shown(), undefined);
  assert.equal(protocol.which_key_table_of(bad), undefined);
  assert.deepEqual(protocol.which_key_table_of(TABLE)!.panels["w"]!.rows.filter((row) => row.slot !== undefined).map((row) => row.slot), [1, 2, 3, 4, 5, 6, 7, 8, 9]);
});

test("the workspace rows file's copy of the limits equals src/shared, and the kind sits in the core's copy", () => {
  const source = source_of("desertfox-workspace-rows.js");
  const constant = (name: string) => new RegExp(`const ${name} = (\\d+);`).exec(source)?.[1];
  assert.equal(constant("MAX_WORKSPACE_SLOT"), String(protocol.MAX_WORKSPACE_SLOT));
  assert.equal(constant("MAX_WHICH_KEY_LABEL_CHARS"), String(protocol.MAX_WHICH_KEY_LABEL_CHARS));
  assert.equal(constant("WORKSPACE_ROWS_BYTES"), String(protocol.MODULE_TO_EXTENSION_KINDS["workspaces.read"]!.max_bytes));
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const look_text = (host: FakeElement | undefined) => (host?.shadow?.adoptedStyleSheets[0] as { text: string } | undefined)?.text ?? "";

test("the panel draws the look of the stored style from the package, inside its own shadow root, and stays hidden until it is read", async () => {
  const { type, host, window, fetched, firefox } = started({ written: state({ ui_style: "neovim" }) });
  type("g");
  window.run_timers();
  assert.ok([...host()!.style_values.keys()].every((name) => /^--desertfox-(bg-core|fg-core|primary|secondary)$/.test(name)), "the host carries the theme colors and no look rule");
  assert.equal(host()!.style.visibility, "hidden");
  await settle();
  assert.deepEqual(fetched, [`${BASE_URL}ui_styles/neovim/panels.css`]);
  assert.match(look_text(host()), /\/\*neovim look\*\//);
  assert.ok(look_text(host()).indexOf("/*neovim look*/") < look_text(host()).indexOf("--desertfox-statusbar-height"), "the module's own rules follow the look");
  assert.equal(host()!.style.visibility, "");
  assert.deepEqual(firefox.errors, []);
});

test("a state with no style, an unknown name or a name that is not text reads as Reticle, and no other path is ever read", async () => {
  for (const given of [undefined, "quickshell", "../../neovim", "reticle/../neovim", 7, null, {}]) {
    const { type, host, window, fetched } = started({ written: state({ ui_style: given }) });
    type("g");
    window.run_timers();
    await settle();
    assert.deepEqual(fetched, [`${BASE_URL}ui_styles/reticle/panels.css`], String(given));
    assert.match(look_text(host()), /\/\*reticle look\*\//);
  }
});

test("the look is read once per name, and a new style restyles the open panel", async () => {
  const { type, press, host, window, fetched, firefox } = started({ written: state({ ui_style: "neovim" }) });
  type("g");
  window.run_timers();
  await settle();
  assert.equal(fetched.length, 1);
  press("Escape");
  firefox.write_state(state({ ui_style: "reticle" }));
  type("g");
  window.run_timers();
  await settle();
  assert.match(look_text(host()), /\/\*reticle look\*\//);
  assert.doesNotMatch(look_text(host()), /neovim look/);
  assert.equal(fetched.length, 2);
});

test("a look that cannot be read leaves the panel with its structure, shown, and the module running", async () => {
  const { type, host, window, shown, firefox } = started({ look_files: {} });
  type("g");
  window.run_timers();
  await settle();
  assert.doesNotMatch(look_text(host()), /look\*\//);
  assert.equal(host()!.style.visibility, "");
  assert.equal(shown()?.title, "+Go");
  assert.deepEqual(firefox.errors, []);
});

test("a read that never answers shows the panel with its structure at the deadline, and a later sequence reads again once the retry time has passed", async () => {
  const files = { ...LOOK_FILES, [`${BASE_URL}ui_styles/reticle/panels.css`]: HANG };
  const { type, press, host, window, fetched, fire_look_deadline, advance_clock } = started({ look_files: files });
  type("g");
  window.run_timers();
  await settle();
  assert.equal(host()!.style.visibility, "hidden", "hidden while the first read is under way");
  fire_look_deadline();
  await settle();
  assert.equal(host()!.style.visibility, "");
  assert.doesNotMatch(look_text(host()), /look\*\//);
  press("Escape");
  type("g");
  window.run_timers();
  await settle();
  assert.equal(fetched.length, 1, "no second read before the retry time");
  files[`${BASE_URL}ui_styles/reticle/panels.css`] = "/*reticle look*/";
  advance_clock(30000);
  press("Escape");
  type("g");
  window.run_timers();
  await settle();
  assert.equal(fetched.length, 2);
  assert.match(look_text(host()), /\/\*reticle look\*\//);
  assert.equal(host()!.style.visibility, "");
});

test("a look over the size cap is not drawn", async () => {
  const { type, host, window } = started({ look_files: { [`${BASE_URL}ui_styles/reticle/panels.css`]: "x".repeat(65537) } });
  type("g");
  window.run_timers();
  await settle();
  assert.doesNotMatch(look_text(host()), /xxxx/);
});

test("the feature's copy of the style names equals src/shared", () => {
  const source = source_of("sources/whichkey.js");
  assert.deepEqual(JSON.parse(/const UI_STYLE_NAMES = (\[[^\]]*\]);/.exec(source)![1]!), [...UI_STYLE_NAMES]);
  assert.match(source, /const FALLBACK_UI_STYLE = "reticle";/);
  assert.equal(protocol.ui_style_of("neovim"), "neovim");
  assert.equal(protocol.ui_style_of("../neovim"), undefined);
});
