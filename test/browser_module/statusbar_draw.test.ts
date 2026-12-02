// The status bar in a fake window: the hello flags it sets, what it draws from the state, how it treats a hostile state, how it drops widgets in a narrow bar, and that it leaves nothing behind at unload.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BAR_COLORS, BAR_CONFIG, create_bar_fixture, FakeNode } from "./statusbar_window.ts";
import { MODULE_FEATURES, MODULE_LEVEL } from "../../src/shared/browser_module_levels.ts";

// The hello lists every part but these as off.
const off_but = (...parts: string[]) => Object.keys(MODULE_FEATURES).filter((part) => !parts.includes(part));

const state_with = (tab: Record<string, unknown>, bar: Record<string, unknown> = BAR_CONFIG, extra: Record<string, unknown> = {}) => ({
  v: 1,
  enabled: true,
  keys: [],
  tabs: { "1": { mode: "normal", live: true, ...tab } },
  bar,
  ...extra,
});

function started(options = {}) {
  const fixture = create_bar_fixture(options);
  fixture.firefox.start_extension({ private_access: true });
  fixture.load();
  return fixture;
}

test("the bar sets bar and bar_message in the core's hello, and a hello that comes later has them too", () => {
  const early = started();
  assert.deepEqual(early.firefox.hello(), { v: 1, module_version: "1.0.0", level: MODULE_LEVEL, off: off_but("devtools", "statusbar"), devtools_hints: true, devtools_visual: true, devtools_search: true, devtools_tools: true, bar: true, bar_message: true, f: "c", b: "8" });

  const late = create_bar_fixture();
  late.load();
  assert.equal(late.firefox.hello(), undefined);
  late.firefox.start_extension({ private_access: true });
  assert.deepEqual(late.firefox.hello(), { v: 1, module_version: "1.0.0", level: MODULE_LEVEL, off: off_but("devtools", "statusbar"), devtools_hints: true, devtools_visual: true, devtools_search: true, devtools_tools: true, bar: true, bar_message: true, f: "c", b: "8" });
});

test("the bar says nothing in the hello while the module is off", () => {
  const fixture = create_bar_fixture();
  fixture.firefox.set_pref(false);
  fixture.firefox.start_extension({ private_access: true });
  fixture.load();
  assert.equal(fixture.firefox.hello(), undefined);
  assert.equal(fixture.bar()!.hasAttribute("data-on"), false);
});

test("the kill pref of the bar takes bar true back out of the hello and hides the bar", () => {
  const fixture = started();
  fixture.firefox.write_state(state_with({}));
  fixture.run_frames();
  assert.equal(fixture.bar()!.hasAttribute("data-on"), true);
  fixture.firefox.set_named_pref("desertfox.browser_module.statusbar", false);
  fixture.run_frames();
  assert.deepEqual(fixture.firefox.hello(), { v: 1, module_version: "1.0.0", level: MODULE_LEVEL, off: off_but("devtools"), devtools_hints: true, devtools_visual: true, devtools_search: true, devtools_tools: true, f: "c", b: "8" });
  assert.equal(fixture.bar()!.hasAttribute("data-on"), false);
  fixture.firefox.set_named_pref("desertfox.browser_module.statusbar", undefined);
  fixture.run_frames();
  assert.equal((fixture.firefox.hello() as { bar?: boolean }).bar, true);
});

test("a state without bar settings draws nothing, and one with them draws the mode, keys and tab place", () => {
  const fixture = started({ tab_count: 3 });
  fixture.firefox.write_state({ v: 1, enabled: true, keys: [], tabs: {} });
  fixture.run_frames();
  assert.equal(fixture.bar()!.hasAttribute("data-on"), false);
  assert.equal(fixture.root.style_values.get("--desertfox-statusbar-height"), "0px");

  fixture.firefox.write_state(state_with({ mode: "insert", pending: ["g"], count: 3, recording: "q" }));
  fixture.run_frames();
  assert.equal(fixture.bar()!.hasAttribute("data-on"), true);
  assert.deepEqual(fixture.widgets("left"), ["INSERT", "3g", "recording @q"]);
  assert.deepEqual(fixture.widgets("right"), ["[1/3]"]);
});

test("pass-next and a site label replace the mode name, and a switched-off DesertFox hides the mode", () => {
  const fixture = started();
  fixture.firefox.write_state(state_with({ mode: "normal", pass: true }));
  fixture.run_frames();
  assert.deepEqual(fixture.widgets("left"), ["PASS"]);
  fixture.firefox.write_state(state_with({ mode: "normal", site: "SHEETS" }));
  fixture.run_frames();
  assert.deepEqual(fixture.widgets("left"), ["SHEETS"]);
  fixture.firefox.write_state({ ...state_with({}), enabled: false });
  fixture.run_frames();
  assert.deepEqual(fixture.widgets("left"), []);
});

test("a tab that waits for <A-o> shows the return mode in parentheses, and pass-next wins over it", () => {
  const fixture = started();
  for (const [record, expected] of [[{ mode: "insert", once: true }, "(INSERT)"], [{ mode: "normal", once: true }, "(NORMAL)"], [{ mode: "visual", once: true }, "(VISUAL)"], [{ mode: "normal", once: true, site: "SHEETS" }, "(SHEETS)"], [{ mode: "insert", once: true, pass: true }, "PASS"], [{ mode: "insert", once: "yes" }, "INSERT"], [{ mode: "insert", once: false }, "INSERT"]] as const) {
    fixture.firefox.write_state(state_with(record));
    fixture.run_frames();
    assert.deepEqual(fixture.widgets("left"), [expected], JSON.stringify(record));
  }
});

test("a tab with no record is in normal mode", () => {
  const fixture = started();
  fixture.firefox.write_state({ ...state_with({}), tabs: {} });
  fixture.run_frames();
  assert.deepEqual(fixture.widgets("left"), ["NORMAL"]);
});

test("many writes in one frame draw once", () => {
  const fixture = started();
  fixture.run_frames();
  const before = fixture.frame_requests();
  for (let key = 0; key < 20; key++) fixture.firefox.write_state(state_with({ pending: ["g"], count: key + 1 }));
  assert.equal(fixture.frame_requests() - before, 1);
  assert.equal(fixture.run_frames(), 1);
  assert.deepEqual(fixture.widgets("left"), ["NORMAL", "20g"]);
});

test("every field of the state is text: a hostile state adds no element and no style", () => {
  const fixture = started();
  const markup = '<img src=x onerror="alert(1)">';
  fixture.firefox.write_state(
    state_with(
      { mode: markup, pending: [markup, "x".repeat(500), 5, null], count: "3; background:url(x)", site: markup.repeat(10), recording: markup },
      { ...BAR_CONFIG, left: ["mode", "pending", "evil", "site", "mode"], right: [markup, "tabs"] },
      { bar_theme: { dark: { ...BAR_COLORS, mode_normal: "red; background:url(https://example.com)", bg_core: "expression(1)" }, light: BAR_COLORS } },
    ),
  );
  fixture.run_frames();
  assert.deepEqual([...new Set(fixture.bar()!.all().map((node) => node.tag))].sort(), ["div", "span"]);
  const left = fixture.widgets("left");
  assert.equal(left[0], markup.slice(0, 24));
  assert.ok(left.every((text) => text.length <= 8 * 16 + 1));
  assert.equal(fixture.bar()!.style_values.has("--desertfox-mode-normal"), false);
  assert.equal(fixture.bar()!.style_values.has("--desertfox-bg-core"), false);
  assert.equal(fixture.bar()!.style_values.get("--desertfox-mode-insert"), BAR_COLORS.mode_insert);
});

test("a checked theme color reaches the bar, the one for the window's scheme", () => {
  const fixture = started({ scheme_dark: false });
  fixture.firefox.write_state(state_with({}, BAR_CONFIG, { bar_theme: { dark: BAR_COLORS, light: { ...BAR_COLORS, mode_normal: "#112233" } } }));
  fixture.run_frames();
  assert.equal(fixture.bar()!.style_values.get("--desertfox-mode-normal"), "#112233");
  fixture.scheme.matches = true;
  fixture.scheme.listeners.forEach((listener) => listener());
  fixture.run_frames();
  assert.equal(fixture.bar()!.style_values.get("--desertfox-mode-normal"), BAR_COLORS.mode_normal);
});

test("the command role color reaches the bar only when it is a checked color, and is absent otherwise", () => {
  const fixture = started();
  fixture.firefox.write_state(state_with({}, BAR_CONFIG, { bar_theme: { dark: { ...BAR_COLORS, mode_command: "#7fcf78" }, light: BAR_COLORS } }));
  fixture.run_frames();
  assert.equal(fixture.bar()!.style_values.get("--desertfox-mode-command"), "#7fcf78");
  fixture.firefox.write_state(state_with({}, BAR_CONFIG, { bar_theme: { dark: { ...BAR_COLORS, mode_command: "red; background:url(x)" }, light: BAR_COLORS } }));
  fixture.run_frames();
  assert.equal(fixture.bar()!.style_values.has("--desertfox-mode-command"), false);
});

test("a state of another version, or one that is not a table, draws nothing", () => {
  const fixture = started();
  fixture.firefox.write_state({ ...state_with({}), v: 2 });
  fixture.run_frames();
  assert.equal(fixture.bar()!.hasAttribute("data-on"), false);
  fixture.firefox.write_state("junk");
  fixture.run_frames();
  assert.equal(fixture.bar()!.hasAttribute("data-on"), false);
  assert.deepEqual(fixture.firefox.errors, []);
});

test("a narrow bar drops the widgets of the lowest priority first and never the mode", () => {
  const fixture = started({ tab_count: 2 });
  fixture.firefox.write_state(state_with({ pending: ["g"], recording: "q" }, { ...BAR_CONFIG, right: ["scroll", "tabs", "url"] }));
  fixture.firefox.emit_message("desertfox-statusbar:scroll", fixture.tabs[0]!.browser, { inner: 10, top: 50, max: 100 });
  fixture.navigate(0, "https://example.com/a");
  fixture.run_frames();
  fixture.resize(2000);
  fixture.run_frames();
  assert.deepEqual(fixture.widgets("right"), ["50%", "[1/2]", "example.com/a"]);
  // NORMAL, g, recording @q and the tab place need about 64 columns of 8 px.
  fixture.resize(8 * 44 + 16);
  fixture.run_frames();
  assert.deepEqual(fixture.widgets("right"), ["[1/2]"]);
  assert.equal(fixture.widgets("left")[0], "NORMAL");
  fixture.resize(8 * 8);
  fixture.run_frames();
  assert.deepEqual([fixture.widgets("left"), fixture.widgets("right")], [["NORMAL"], []]);
});

test("the scroll widget shows only for the document the report names", () => {
  const fixture = started();
  fixture.firefox.write_state(state_with({}, { ...BAR_CONFIG, right: ["scroll"] }));
  fixture.run_frames();
  assert.deepEqual(fixture.widgets("right"), []);
  fixture.firefox.emit_message("desertfox-statusbar:scroll", fixture.tabs[0]!.browser, { inner: 99, top: 0, max: 100 });
  fixture.run_frames();
  assert.deepEqual(fixture.widgets("right"), []);
  fixture.firefox.emit_message("desertfox-statusbar:scroll", fixture.tabs[0]!.browser, { inner: 10, top: 0, max: 100 });
  fixture.run_frames();
  assert.deepEqual(fixture.widgets("right"), ["Top"]);
  fixture.firefox.emit_message("desertfox-statusbar:scroll", fixture.tabs[0]!.browser, { inner: "10", top: 0, max: 0 });
  fixture.firefox.emit_message("desertfox-statusbar:scroll", fixture.tabs[0]!.browser, "junk");
  fixture.run_frames();
  assert.deepEqual(fixture.widgets("right"), ["Top"]);
  assert.deepEqual(fixture.firefox.errors, []);
});

test("while chrome hints label one of Firefox's own pages the bar says HINT, and once their layer goes a focused field shows INSERT again", () => {
  const fixture = create_bar_fixture();
  const changes: (() => void)[] = [];
  Object.assign(fixture.window.win, { MutationObserver: class { constructor(callback: () => void) { changes.push(callback); } observe() {} disconnect() {} } });
  fixture.firefox.start_extension({ private_access: true });
  fixture.load();
  fixture.firefox.write_state({ v: 1, enabled: true, keys: [], tabs: {}, bar: BAR_CONFIG });
  fixture.firefox.emit_message("desertfox-browser-module:report", fixture.tabs[0]!.browser, { inner: 10, listeners: 0, field: true });
  fixture.run_frames();
  assert.equal(fixture.widgets("left")[0], "INSERT");
  const layer = new FakeNode("div");
  layer.className = "desertfox-page-hints";
  fixture.root.append(layer);
  changes.forEach((change) => change());
  fixture.run_frames();
  assert.equal(fixture.widgets("left")[0], "HINT");
  layer.remove();
  changes.forEach((change) => change());
  fixture.run_frames();
  assert.equal(fixture.widgets("left")[0], "INSERT");
  // The layer of chrome hints over the toolbars or a dialog is no page session.
  const other = new FakeNode("div");
  other.className = "desertfox-chrome-hints";
  fixture.root.append(other);
  changes.forEach((change) => change());
  fixture.run_frames();
  assert.equal(fixture.widgets("left")[0], "INSERT");
  assert.deepEqual(fixture.firefox.errors, []);
});

test("a tab with no record and a focused field shows INSERT, and nothing else a report says does", () => {
  const fixture = started();
  fixture.firefox.write_state({ v: 1, enabled: true, keys: [], tabs: {}, bar: BAR_CONFIG });
  const report = (data: unknown) => {
    fixture.firefox.emit_message("desertfox-browser-module:report", fixture.tabs[0]!.browser, data);
    fixture.run_frames();
    return fixture.widgets("left")[0];
  };
  assert.equal(report({ inner: 10, listeners: 0, field: false }), "NORMAL");
  assert.equal(report({ inner: 10, listeners: 0, field: true }), "INSERT");
  assert.equal(report({ inner: 99, listeners: 0, field: true }), "NORMAL", "another document");
  assert.equal(report({ inner: 10, listeners: 1, field: true }), "NORMAL", "a DesertFox listener runs");
  assert.equal(report({ inner: "10", listeners: 0, field: true }), "NORMAL", "junk");
  assert.equal(report("junk"), "NORMAL");
  assert.equal(report({ inner: 10, listeners: 0, field: true }), "INSERT");
  assert.equal(report({ inner: 10, listeners: 0, field: false }), "NORMAL", "the field lost the focus");
  fixture.firefox.write_state(state_with({ live: true }));
  assert.equal(report({ inner: 10, listeners: 0, field: true }), "NORMAL", "a live record");
  fixture.firefox.write_state(state_with({ mode: "caret", live: false }));
  assert.equal(report({ inner: 10, listeners: 0, field: true }), "CARET", "a record mode stays");
  assert.deepEqual(fixture.firefox.errors, []);
});

test("starting the bar asks every tab for a fresh field report", () => {
  const fixture = started();
  assert.ok(fixture.firefox.broadcasts.includes("desertfox-browser-module:report-now"));
});

test("the container widget names a container, hides the default one and ignores a color it does not know", () => {
  const fixture = create_bar_fixture();
  fixture.firefox.identity_service = {
    getPublicIdentityFromId: (id: number) => (id === 2 ? { color: "red; x" } : id === 1 ? { color: "blue" } : null),
    getUserContextLabel: (id: number) => (id === 1 ? "Work" : "Bank"),
  };
  fixture.firefox.start_extension({ private_access: true });
  fixture.load();
  fixture.firefox.write_state(state_with({}, { ...BAR_CONFIG, right: ["container"] }));
  fixture.run_frames();
  assert.deepEqual(fixture.widgets("right"), []);
  (fixture.tabs[0]!.tab as { userContextId?: number }).userContextId = 1;
  fixture.firefox.write_state(state_with({}, { ...BAR_CONFIG, right: ["container"] }));
  fixture.run_frames();
  assert.deepEqual(fixture.widgets("right"), ["Work"]);
  assert.equal(fixture.bar()!.find((node) => node.className === "dfx-dot")!.getAttribute("data-color"), "blue");
  (fixture.tabs[0]!.tab as { userContextId?: number }).userContextId = 2;
  fixture.firefox.write_state(state_with({}, { ...BAR_CONFIG, right: ["container"] }));
  fixture.run_frames();
  assert.equal(fixture.bar()!.find((node) => node.className === "dfx-dot")!.getAttribute("data-color"), "toolbar");
});

test("the bar's height reaches the window root, and is zero while the bar is hidden", () => {
  const fixture = started();
  fixture.firefox.write_state(state_with({}));
  fixture.run_frames();
  fixture.resize(1000, 30);
  assert.equal(fixture.root.style_values.get("--desertfox-statusbar-height"), "30px");
  fixture.resize(1000, 0);
  assert.equal(fixture.root.style_values.get("--desertfox-statusbar-height"), "0px");
  fixture.firefox.write_state({ v: 1, enabled: true, keys: [], tabs: {} });
  fixture.run_frames();
  assert.equal(fixture.root.style_values.get("--desertfox-statusbar-height"), "0px");
});

test("the corner follows the setting, and auto follows the panes of the owner's Firefox", () => {
  const square = started();
  square.firefox.write_state(state_with({}, { ...BAR_CONFIG, border: "chamfer" }));
  square.run_frames();
  assert.equal(square.bar()!.getAttribute("data-corner"), "chamfer");

  const plain = started();
  plain.firefox.write_state(state_with({}, { ...BAR_CONFIG, border: "auto" }));
  plain.run_frames();
  assert.equal(plain.bar()!.getAttribute("data-corner"), "square");
  assert.equal(plain.bar()!.hasAttribute("data-textfox"), false);

  const rounded = started({ root_style: { "--tf-bg": "#222", "--tf-rounding": "10px" } });
  rounded.firefox.write_state(state_with({}, { ...BAR_CONFIG, border: "auto" }));
  rounded.run_frames();
  assert.equal(rounded.bar()!.getAttribute("data-corner"), "round");
  assert.equal(rounded.bar()!.style_values.get("--dfx-round"), "10px");
  assert.equal(rounded.bar()!.hasAttribute("data-textfox"), true);

  const bevel = started({ root_style: { "--tf-bg": "#222", "--tf-rounding": "0px", "nav-after": '""' } });
  bevel.firefox.write_state(state_with({}, { ...BAR_CONFIG, border: "auto" }));
  bevel.run_frames();
  assert.equal(bevel.bar()!.getAttribute("data-corner"), "chamfer");
});

test("a chamfer bar is clipped to the chamfer shape, and its border widths agree", () => {
  const fixture = started();
  const css = decodeURIComponent([...fixture.sheets][0]!.replace("data:text/css;charset=utf-8,", ""));
  const chamfer = css.match(/#desertfox-statusbar\[data-corner="chamfer"\]\s*\{([^}]*)\}/)?.[1] ?? "";
  assert.match(chamfer, /clip-path:\s*polygon\([^;]*--dfx-cut/);
  assert.match(chamfer, /overflow:\s*visible/);
  const fallbacks = new Set([...css.matchAll(/var\(--tf-border-width,\s*([^)]*)\)/g)].map((match) => match[1]));
  assert.equal(fallbacks.size, 1);
  const plain = css.match(/#desertfox-statusbar:not\(\[data-textfox\]\)\[data-corner="chamfer"\]::after\s*\{([^}]*)\}/)?.[1] ?? "";
  assert.match(plain, /inset:\s*calc\(-1 \* var\(--dfx-bw\)\) 0 0/);
});

test("the border setting none is the default and draws no ring, diagonal or clip", () => {
  const fixture = started();
  fixture.firefox.write_state(state_with({}, { ...BAR_CONFIG, border: "none" }));
  fixture.run_frames();
  assert.equal(fixture.bar()!.getAttribute("data-corner"), "none");
  const css = decodeURIComponent([...fixture.sheets][0]!.replace("data:text/css;charset=utf-8,", ""));
  const none = css.match(/#desertfox-statusbar\[data-corner="none"\]\s*\{([^}]*)\}/)?.[1] ?? "";
  assert.match(none, /border:\s*0/);
  assert.doesNotMatch(css, /\[data-corner="none"\]::after/);
  assert.doesNotMatch(none, /clip-path:\s*polygon/);
});

test("a private window without private access draws nothing", () => {
  const fixture = create_bar_fixture({ private_window: true });
  fixture.firefox.start_extension({ private_access: false });
  fixture.load();
  fixture.firefox.write_state(state_with({}));
  fixture.run_frames();
  assert.equal(fixture.bar()!.hasAttribute("data-on"), false);
});

test("a start that throws leaves no bar, reports once and keeps the module on", () => {
  const fixture = create_bar_fixture();
  (fixture.window.win.gBrowser as unknown as { addProgressListener: () => void }).addProgressListener = () => {
    throw new Error("progress listeners changed");
  };
  fixture.firefox.start_extension({ private_access: true });
  fixture.load();
  assert.equal(fixture.bar(), null);
  assert.equal(fixture.sheets.size, 0);
  assert.equal(fixture.root.style_values.has("--desertfox-statusbar-height"), false);
  assert.equal(fixture.firefox.errors.filter((text) => text.includes("status bar: did not start")).length, 1);
  assert.equal(typeof fixture.firefox.Services.desertfox_browser_module, "object");
  assert.equal(fixture.firefox.errors.filter((text) => text.includes("turned off")).length, 0);
});

test("a missing browser area builds no bar and says nothing in the hello", () => {
  const fixture = create_bar_fixture();
  fixture.root.children = [];
  fixture.firefox.start_extension({ private_access: true });
  fixture.load();
  assert.equal(fixture.bar(), null);
  assert.deepEqual(fixture.firefox.hello(), { v: 1, module_version: "1.0.0", level: MODULE_LEVEL, off: off_but("devtools"), devtools_hints: true, devtools_visual: true, devtools_search: true, devtools_tools: true, f: "c", b: "8" });
});

test("unload takes every listener, observer, sheet and the bar away", () => {
  const fixture = started();
  fixture.firefox.write_state(state_with({}));
  fixture.run_frames();
  assert.equal(fixture.sheets.size, 2, "the bar's sheet and the focus edge's");
  assert.ok(fixture.window.listener_count("unload") > 0);
  const ready_before = fixture.firefox.ready_listener_count();
  const pref_observers_before = fixture.firefox.pref_observer_count();
  const messages_before = fixture.firefox.message_listener_count();
  fixture.window.close();
  assert.equal(fixture.bar(), null);
  assert.equal(fixture.sheets.size, 0);
  assert.equal(fixture.root.style_values.has("--desertfox-statusbar-height"), false);
  assert.ok([...fixture.listener_counts.values()].every((count) => count === 0), "tab listeners");
  assert.equal(fixture.progress_listeners.size, 0);
  assert.equal(fixture.firefox.ready_listener_count(), ready_before - 1, "ready");
  assert.equal(fixture.firefox.pref_observer_count(), pref_observers_before - 1, "prefs (the fake keeps one observer for both names)");
  assert.equal(fixture.firefox.message_listener_count(), messages_before - 2, "scroll and field messages");
  assert.ok(fixture.resize_observers.every((observer) => observer.disconnected));
  assert.equal(fixture.firefox.extension!.listeners.size, 1, "only the core's storage listener is left");
  fixture.firefox.write_state(state_with({ mode: "insert" }));
  assert.equal(fixture.run_frames(), 0);
});

test("each window listens on its own, and the frame script loads once", () => {
  const first = started();
  const messages = first.firefox.message_listener_count();
  first.firefox.set_named_pref("desertfox.browser_module.statusbar", undefined);
  const scripts = () => first.firefox.frame_scripts.filter((url) => decodeURIComponent(url).includes("desertfox-statusbar:scroll")).length;
  assert.equal(scripts(), 1);
  first.window.close();
  assert.equal(first.firefox.message_listener_count(), messages - 2);
  assert.equal(scripts(), 1);
});

test("a flag the core rewrites for keeps bar and bar_message, because the core writes the hello", () => {
  const fixture = started();
  const core = fixture.firefox.Services.desertfox_browser_module as { set_hello_flag(name: string, on: boolean): boolean };
  assert.equal(core.set_hello_flag("which_key_root", true), true);
  assert.deepEqual(fixture.firefox.hello(), { v: 1, module_version: "1.0.0", level: MODULE_LEVEL, off: off_but("devtools", "statusbar"), devtools_hints: true, devtools_visual: true, devtools_search: true, devtools_tools: true, bar: true, bar_message: true, which_key_root: true, f: "c", b: "8" });
  fixture.firefox.set_named_pref("desertfox.browser_module.statusbar", false);
  assert.equal((fixture.firefox.hello() as { which_key_root?: boolean }).which_key_root, true);
  assert.equal((fixture.firefox.hello() as { bar?: boolean }).bar, undefined);
});

test("a draw that fails retracts bar true and hides the bar, so the corner badge returns", () => {
  const fixture = started();
  fixture.firefox.write_state(state_with({}));
  fixture.run_frames();
  assert.equal((fixture.firefox.hello() as { bar?: boolean }).bar, true);
  Object.defineProperty(fixture.window.win.gBrowser, "visibleTabs", {
    get: () => {
      throw new Error("visibleTabs changed");
    },
  });
  fixture.firefox.write_state(state_with({ mode: "insert" }));
  fixture.run_frames();
  assert.equal(fixture.bar()!.hasAttribute("data-on"), false);
  assert.equal(fixture.root.style_values.get("--desertfox-statusbar-height"), "0px");
  assert.deepEqual(fixture.firefox.hello(), { v: 1, module_version: "1.0.0", level: MODULE_LEVEL, off: off_but("devtools"), devtools_hints: true, devtools_visual: true, devtools_search: true, devtools_tools: true, f: "c", b: "8" });
  fixture.firefox.write_state(state_with({}));
  fixture.run_frames();
  assert.equal(fixture.bar()!.hasAttribute("data-on"), false, "the bar stays off for the session");
});

test("turning the bar back on asks every tab for its scroll place again", () => {
  const fixture = started();
  const asked = () => fixture.firefox.broadcasts.filter((name) => name === "desertfox-statusbar:report-now").length;
  const before = asked();
  fixture.firefox.set_named_pref("desertfox.browser_module.statusbar", false);
  assert.equal(asked(), before);
  fixture.firefox.set_named_pref("desertfox.browser_module.statusbar", undefined);
  assert.equal(asked(), before + 1);
});

test("a private window with private access shows no address and no container", () => {
  const fixture = create_bar_fixture({ private_window: true });
  fixture.firefox.identity_service = { getPublicIdentityFromId: () => ({ color: "blue" }), getUserContextLabel: () => "Work" };
  fixture.firefox.start_extension({ private_access: true });
  fixture.load();
  (fixture.tabs[0]!.tab as { userContextId?: number }).userContextId = 1;
  fixture.navigate(0, "https://example.com/secret");
  fixture.firefox.write_state(state_with({}, { ...BAR_CONFIG, right: ["url", "container", "tabs"] }));
  fixture.run_frames();
  assert.deepEqual(fixture.widgets("left"), ["NORMAL"]);
  assert.deepEqual(fixture.widgets("right"), ["[1/1]"]);
});

test("the live region is clipped, not hidden, so a screen reader hears it", () => {
  const fixture = started();
  const sheet = decodeURIComponent([...fixture.sheets][0]!);
  const rule = (name: string) => sheet.split("\n").find((line) => line.includes(`.${name} {`))!;
  assert.match(rule("dfx-live"), /clip-path: inset\(50%\)/);
  assert.doesNotMatch(rule("dfx-live"), /visibility/);
  assert.match(rule("dfx-probe"), /visibility: hidden/);
});

const toast_of = (patch: Record<string, unknown> = {}) => ({ id: 1, text: "Copied the address", kind: "success", until: Date.now() + 5000, ...patch });

test("a message takes the place of the pending keys and the macro register and never of the mode", () => {
  const fixture = started();
  fixture.firefox.write_state(state_with({ pending: ["g"], count: 3, recording: "q", toast: toast_of() }));
  fixture.run_frames();
  assert.deepEqual(fixture.widgets("left"), ["NORMAL", "Copied the address"]);
  const node = fixture.bar()!.find((each) => each.className === "dfx-widget dfx-message")!;
  assert.equal(node.getAttribute("data-kind"), "success");
  fixture.firefox.write_state(state_with({ pending: ["g"], count: 3, recording: "q" }));
  fixture.run_frames();
  assert.deepEqual(fixture.widgets("left"), ["NORMAL", "3g", "recording @q"]);
});

test("a message takes the first slot of the pending and recording widgets, on either side, and follows the mode with neither set", () => {
  const fixture = started();
  const bars = [
    [{ ...BAR_CONFIG, left: ["mode"], right: ["recording", "tabs"] }, ["NORMAL"], ["Copied the address", "[1/1]"]],
    [{ ...BAR_CONFIG, left: ["recording", "mode", "pending"], right: [] }, ["Copied the address", "NORMAL"], []],
    [{ ...BAR_CONFIG, left: ["mode", "tabs"], right: [] }, ["NORMAL", "Copied the address", "[1/1]"], []],
  ] as const;
  for (const [bar, left, right] of bars) {
    fixture.firefox.write_state(state_with({ recording: "q", toast: toast_of() }, bar as never));
    fixture.run_frames();
    assert.deepEqual([fixture.widgets("left"), fixture.widgets("right")], [left, right], JSON.stringify(bar));
  }
});

test("a message is drawn as text in the colour of its kind, and an unknown kind is info", () => {
  const fixture = started();
  const markup = '<img src=x onerror="alert(1)">';
  fixture.firefox.write_state(state_with({ toast: toast_of({ text: markup + "\u0007".repeat(3), kind: "evil; x" }) }));
  fixture.run_frames();
  assert.deepEqual(fixture.widgets("left"), ["NORMAL", markup]);
  assert.deepEqual([...new Set(fixture.bar()!.all().map((node) => node.tag))].sort(), ["div", "span"]);
  assert.equal(fixture.bar()!.find((each) => each.className === "dfx-widget dfx-message")!.getAttribute("data-kind"), "info");
  fixture.firefox.write_state(state_with({ toast: toast_of({ text: "y".repeat(500) }) }, BAR_CONFIG, { bar_theme: { dark: { ...BAR_COLORS, error: "#ff0000", warn: "red; x", info: "#0000ff", ok: "#00ff00" }, light: BAR_COLORS } }));
  fixture.run_frames();
  assert.equal(fixture.widgets("left")[1]!.length, 200);
  const style = fixture.bar()!.style_values;
  assert.deepEqual(["error", "warn", "info", "ok"].map((role) => style.get(`--desertfox-${role}`)), ["#ff0000", undefined, "#0000ff", "#00ff00"]);
});

test("a malformed or ended message draws nothing, and one that ends more than a minute ahead is not drawn", () => {
  const fixture = started();
  for (const toast of [toast_of({ until: Date.now() - 1 }), toast_of({ text: "" }), toast_of({ id: "1" }), toast_of({ until: "never" }), "Copied", null]) {
    fixture.firefox.write_state(state_with({ pending: ["g"], toast }));
    fixture.run_frames();
    assert.deepEqual(fixture.widgets("left"), ["NORMAL", "g"], JSON.stringify(toast));
  }
  fixture.firefox.write_state(state_with({ toast: toast_of({ until: Date.now() + 10 * 3600_000 }) }));
  fixture.run_frames();
  assert.deepEqual(fixture.widgets("left"), ["NORMAL"], "a claim of ten hours is a bad state and draws nothing");
  assert.equal(fixture.window.timer_count(), 0);
  fixture.firefox.write_state(state_with({ toast: toast_of({ until: Date.now() + 59_000 }) }));
  fixture.run_frames();
  assert.deepEqual(fixture.widgets("left"), ["NORMAL", "Copied the address"]);
  assert.deepEqual(fixture.firefox.errors, []);
});

test("the module hides the message at its end with its own timer, and puts the pending keys back", async () => {
  const fixture = started();
  fixture.firefox.write_state(state_with({ pending: ["g"], toast: toast_of({ until: Date.now() + 40 }) }));
  fixture.run_frames();
  assert.deepEqual(fixture.widgets("left"), ["NORMAL", "Copied the address"]);
  assert.equal(fixture.window.timer_count(), 1);
  await new Promise((done) => setTimeout(done, 80));
  fixture.window.run_timers();
  fixture.run_frames();
  assert.deepEqual(fixture.widgets("left"), ["NORMAL", "g"]);
  assert.equal(fixture.window.timer_count(), 0);
});

test("a narrow bar drops every other widget before it shortens the message, and shortens it before it drops it", () => {
  const fixture = started({ tab_count: 2 });
  fixture.firefox.write_state(state_with({ toast: toast_of({ text: "A long message that does not fit" }) }, { ...BAR_CONFIG, right: ["tabs", "url"] }));
  fixture.navigate(0, "https://example.com/a");
  fixture.run_frames();
  fixture.resize(2000);
  fixture.run_frames();
  assert.deepEqual([fixture.widgets("left"), fixture.widgets("right")], [["NORMAL", "A long message that does not fit"], ["[1/2]", "example.com/a"]]);
  fixture.resize(8 * 52);
  fixture.run_frames();
  assert.deepEqual([fixture.widgets("left"), fixture.widgets("right")], [["NORMAL", "A long message that does not fit"], []]);
  fixture.resize(8 * 24);
  fixture.run_frames();
  const [mode, message] = fixture.widgets("left");
  assert.equal(mode, "NORMAL");
  assert.ok(message!.endsWith("…") && message!.length < 32);
  assert.equal(fixture.bar()!.find((each) => each.className === "dfx-widget dfx-message")!.getAttribute("title"), "A long message that does not fit");
});

// Runs the loaded frame script against a fake tab and returns what it sent for that page.
type FakePage = { protocol: string; principal_spec?: string; content_principal?: boolean; scheme?: string; add_on?: boolean; document_uri?: string; content_type?: string; panels?: { top: number; scroll_height: number; client_height: number }[] };
function scroll_sent_for(page: FakePage): unknown[] {
  const fixture = started();
  const url = fixture.firefox.frame_scripts.find((entry) => decodeURIComponent(entry).includes("desertfox-statusbar:scroll"))!;
  const source = decodeURIComponent(url.slice(url.indexOf(",") + 1));
  const sent: unknown[] = [];
  const scrolling_element = { scrollTop: 40, scrollHeight: 500, clientHeight: 100 };
  const doc = {
    contentType: page.content_type ?? "text/html",
    documentURI: page.document_uri ?? `${page.protocol}//example`,
    scrollingElement: page.panels ? { scrollTop: 0, scrollHeight: 100, clientHeight: 100 } : scrolling_element,
    querySelectorAll: () => (page.panels ?? []).map((panel) => ({ scrollTop: panel.top, scrollHeight: panel.scroll_height, clientHeight: panel.client_height })),
    nodePrincipal: {
      spec: page.principal_spec ?? "",
      isContentPrincipal: page.content_principal ?? false,
      isSystemPrincipal: false,
      addonId: page.add_on ? "x@y" : "",
      schemeIs: (scheme: string) => scheme === page.scheme,
    },
  };
  const content = { document: doc, location: { protocol: page.protocol }, windowGlobalChild: { innerWindowId: 7 } };
  const timers: (() => void)[] = [];
  const fake_services = { prefs: { getBoolPref: () => true } };
  new Function("content", "Services", "ChromeUtils", "sendAsyncMessage", "addEventListener", "addMessageListener", source)(
    content,
    fake_services,
    { importESModule: () => ({ setTimeout: (callback: () => void) => timers.push(callback), clearTimeout() {} }) },
    (_name: string, data: unknown) => sent.push(data),
    () => {},
    () => {},
  );
  for (const run of timers.splice(0)) run();
  return sent;
}

test("the frame script reports the scroll place of the JSON viewer, blob: pages and Firefox's error pages, and of no web page", () => {
  const place = [{ inner: 7, top: 40, max: 400 }];
  assert.deepEqual(scroll_sent_for({ protocol: "https:", principal_spec: "resource://devtools/client/jsonview/", panels: [{ top: 40, scroll_height: 500, client_height: 100 }] }), place);
  assert.deepEqual(scroll_sent_for({ protocol: "file:", principal_spec: "resource://devtools/client/jsonview/", panels: [{ top: 40, scroll_height: 500, client_height: 100 }] }), place);
  assert.deepEqual(scroll_sent_for({ protocol: "blob:" }), place);
  assert.deepEqual(scroll_sent_for({ protocol: "view-source:" }), place);
  for (const name of ["neterror", "certerror", "httpsonlyerror", "blocked"]) {
    assert.deepEqual(scroll_sent_for({ protocol: "https:", content_principal: true, scheme: "about", document_uri: `about:${name}?e=x` }), place, name);
  }
  assert.deepEqual(scroll_sent_for({ protocol: "https:", principal_spec: "https://example.com" }), []);
  assert.deepEqual(scroll_sent_for({ protocol: "data:", principal_spec: "" }), []);
});

test("the frame script reads the shown panel of the JSON viewer, not its document", () => {
  const viewer = { protocol: "https:", principal_spec: "resource://devtools/client/jsonview/" };
  const hidden = { top: 0, scroll_height: 0, client_height: 0 };
  assert.deepEqual(scroll_sent_for({ ...viewer, panels: [{ top: 30, scroll_height: 600, client_height: 100 }, hidden] }), [{ inner: 7, top: 30, max: 500 }]);
  assert.deepEqual(scroll_sent_for({ ...viewer, panels: [hidden, { top: 5, scroll_height: 300, client_height: 100 }] }), [{ inner: 7, top: 5, max: 200 }]);
  assert.deepEqual(scroll_sent_for({ ...viewer, panels: [hidden] }), []);
});

test("the frame script refuses a look-alike of the JSON viewer and of an error page", () => {
  assert.deepEqual(scroll_sent_for({ protocol: "moz-foo:", principal_spec: "resource://devtools/client/jsonview/" }), []);
  assert.deepEqual(scroll_sent_for({ protocol: "https:", principal_spec: "https://devtools.example/client/jsonview/" }), []);
  const error = { protocol: "https:", content_principal: true, scheme: "about", document_uri: "about:neterror?e=x" };
  assert.deepEqual(scroll_sent_for({ ...error, add_on: true }), []);
  assert.deepEqual(scroll_sent_for({ ...error, scheme: "https" }), []);
  assert.deepEqual(scroll_sent_for({ ...error, content_principal: false }), []);
  assert.deepEqual(scroll_sent_for({ ...error, document_uri: "https://example.com/about:neterror?e=x" }), []);
  assert.deepEqual(scroll_sent_for({ ...error, document_uri: "about:blank" }), []);
});

// The module's mode as the commands feature marks it on the tab's <browser>: the mode and the document it was set in.
// A bar whose window has a MutationObserver that a test fires by hand, as Firefox fires it for an attribute change.
function started_watching() {
  const fixture = create_bar_fixture();
  const callbacks: (() => void)[] = [];
  Object.assign(fixture.window.win, { MutationObserver: class { constructor(callback: () => void) { callbacks.push(callback); } observe() {} disconnect() {} } });
  fixture.firefox.start_extension({ private_access: true });
  fixture.load();
  return Object.assign(fixture, { mutate: () => callbacks.forEach((callback) => callback()) });
}
const mark_mode = (fixture: ReturnType<typeof started_watching>, mode: string | undefined, inner = 10) => {
  const browser = fixture.tabs[0]!.browser;
  if (mode === undefined) (browser.removeAttribute("desertfox-module-mode"), browser.removeAttribute("desertfox-module-document"));
  else (browser.setAttribute("desertfox-module-mode", mode), browser.setAttribute("desertfox-module-document", String(inner)));
  fixture.mutate();
  fixture.run_frames();
  return fixture.widgets("left")[0];
};

test("the mode attribute of the tab's browser draws INSERT, IGNORE and PASS with no field, and its removal draws NORMAL again", () => {
  const fixture = started_watching();
  fixture.firefox.write_state({ v: 1, enabled: true, keys: [], tabs: {}, bar: BAR_CONFIG });
  fixture.run_frames();
  assert.equal(fixture.widgets("left")[0], "NORMAL");
  assert.equal(mark_mode(fixture, "insert"), "INSERT");
  assert.equal(mark_mode(fixture, "ignore"), "IGNORE");
  assert.equal(mark_mode(fixture, "pass"), "PASS");
  assert.equal(mark_mode(fixture, undefined), "NORMAL");
  assert.deepEqual(fixture.firefox.errors, []);
});

test("the media feature's attribute draws MEDIA for the document it names, and a mode of the commands feature wins over it", () => {
  const fixture = started_watching();
  fixture.firefox.write_state({ v: 1, enabled: true, keys: [], tabs: {}, bar: BAR_CONFIG });
  const browser = fixture.tabs[0]!.browser;
  const media = (inner: string | undefined) => {
    if (inner === undefined) browser.removeAttribute("desertfox-module-media");
    else browser.setAttribute("desertfox-module-media", inner);
    fixture.mutate();
    fixture.run_frames();
    return fixture.widgets("left")[0];
  };
  assert.equal(media("10"), "MEDIA");
  assert.equal(mark_mode(fixture, "ignore"), "IGNORE");
  assert.equal(mark_mode(fixture, undefined), "MEDIA");
  assert.equal(media("99"), "NORMAL", "a load ended the mode");
  assert.equal(media(undefined), "NORMAL");
  fixture.firefox.write_state(state_with({ live: true }));
  assert.equal(media("10"), "NORMAL", "DesertFox is live there");
  assert.deepEqual(fixture.firefox.errors, []);
});

test("the grab feature's attribute draws GRAB for the document it names", () => {
  const fixture = started_watching();
  fixture.firefox.write_state({ v: 1, enabled: true, keys: [], tabs: {}, bar: BAR_CONFIG });
  const browser = fixture.tabs[0]!.browser;
  const grab = (inner: string | undefined) => {
    if (inner === undefined) browser.removeAttribute("desertfox-module-grab");
    else browser.setAttribute("desertfox-module-grab", inner);
    fixture.mutate();
    fixture.run_frames();
    return fixture.widgets("left")[0];
  };
  assert.equal(grab("10"), "GRAB");
  assert.equal(grab("99"), "NORMAL", "a load ended the mode");
  assert.equal(grab(undefined), "NORMAL");
  assert.deepEqual(fixture.firefox.errors, []);
});

test("the mode attribute is read through its own checks: another document, a value the module never sets, and a live tab show nothing", () => {
  const fixture = started_watching();
  fixture.firefox.write_state({ v: 1, enabled: true, keys: [], tabs: {}, bar: BAR_CONFIG });
  assert.equal(mark_mode(fixture, "insert", 99), "NORMAL", "a load ended the mode");
  assert.equal(mark_mode(fixture, "hint"), "NORMAL");
  assert.equal(mark_mode(fixture, "<b>INSERT</b>"), "NORMAL");
  fixture.firefox.write_state(state_with({ live: true }));
  assert.equal(mark_mode(fixture, "ignore"), "NORMAL", "DesertFox is live there, so a flag left from before shows nothing");
  assert.deepEqual(fixture.firefox.errors, []);
});

test("the mode attribute wins over the field inference and over nothing a record says", () => {
  const fixture = started_watching();
  fixture.firefox.write_state({ v: 1, enabled: true, keys: [], tabs: {}, bar: BAR_CONFIG });
  fixture.firefox.emit_message("desertfox-browser-module:report", fixture.tabs[0]!.browser, { inner: 10, listeners: 0, field: true });
  fixture.run_frames();
  assert.equal(fixture.widgets("left")[0], "INSERT", "the field alone");
  assert.equal(mark_mode(fixture, "ignore"), "IGNORE", "ignore mode with a field focused");
  assert.equal(mark_mode(fixture, undefined), "INSERT");
  fixture.firefox.write_state(state_with({ mode: "caret", live: false }));
  assert.equal(mark_mode(fixture, "insert"), "CARET", "a record's own mode stays");
});

test("a message in the bar's slot shows beside the module's mode badge and never in its place", () => {
  const fixture = started_watching();
  fixture.firefox.write_state(state_with({ live: false, toast: toast_of() }));
  assert.deepEqual(mark_mode(fixture, "insert") && fixture.widgets("left"), ["INSERT", "Copied the address"]);
  assert.deepEqual(mark_mode(fixture, "pass") && fixture.widgets("left"), ["PASS", "Copied the address"]);
});

test("a change of the mode attribute draws: the bar watches the tab panels for it, and stops at unload", () => {
  const fixture = create_bar_fixture();
  const observed: { callback: () => void; target: unknown; options: { attributeFilter?: string[]; subtree?: boolean; attributes?: boolean }; disconnected: boolean }[] = [];
  Object.assign(fixture.window.win, {
    MutationObserver: class {
      entry: (typeof observed)[number];
      constructor(callback: () => void) {
        this.entry = { callback, target: undefined, options: {}, disconnected: false };
        observed.push(this.entry);
      }
      observe(target: unknown, options: (typeof observed)[number]["options"]) {
        Object.assign(this.entry, { target, options });
      }
      disconnect() {
        this.entry.disconnected = true;
      }
    },
  });
  fixture.firefox.start_extension({ private_access: true });
  fixture.load();
  const watching = observed.filter((each) => each.options.attributeFilter !== undefined);
  assert.equal(watching.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify([watching[0]!.options.attributes, watching[0]!.options.subtree, watching[0]!.options.attributeFilter])), [true, true, ["desertfox-module-mode", "desertfox-module-document", "desertfox-module-media", "desertfox-module-grab"]]);
  assert.equal(watching[0]!.target, (fixture.window.win.gBrowser as unknown as { tabpanels: unknown }).tabpanels);
  fixture.firefox.write_state({ v: 1, enabled: true, keys: [], tabs: {}, bar: BAR_CONFIG });
  fixture.run_frames();
  const browser = fixture.tabs[0]!.browser;
  browser.setAttribute("desertfox-module-mode", "insert");
  browser.setAttribute("desertfox-module-document", "10");
  watching[0]!.callback();
  assert.ok(fixture.run_frames() > 0, "the change asked for a frame");
  assert.equal(fixture.widgets("left")[0], "INSERT");
  fixture.window.close();
  assert.equal(watching[0]!.disconnected, true);
});
