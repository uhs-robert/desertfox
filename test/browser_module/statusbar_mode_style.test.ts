// The mode style of the status bar: text or badge from the bar config, the pseudo-element dashes, and the contrast fallback of the text style.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BAR_COLORS, BAR_CONFIG, create_bar_fixture } from "./statusbar_window.ts";

const state_with = (mode: string, bar: Record<string, unknown> = BAR_CONFIG, extra: Record<string, unknown> = {}) => ({ v: 1, enabled: true, keys: [], tabs: { "1": { mode, live: true } }, bar, ...extra });

function started(options = {}) {
  const fixture = create_bar_fixture(options);
  fixture.firefox.start_extension({ private_access: true });
  fixture.load();
  return fixture;
}

const css_of = (fixture: ReturnType<typeof started>) => decodeURIComponent([...fixture.sheets][0]!.replace("data:text/css;charset=utf-8,", ""));
const ink = (fixture: ReturnType<typeof started>, role: string) => fixture.bar()!.style_values.get(`--dfx-ink-${role}`);
const THEME = { bar_theme: { dark: BAR_COLORS, light: BAR_COLORS } };

test("the style is text unless the config says badge, and the label text is the same in both", () => {
  for (const [config, expected] of [[BAR_CONFIG, "text"], [{ ...BAR_CONFIG, mode_style: "text" }, "text"], [{ ...BAR_CONFIG, mode_style: "badge" }, "badge"], [{ ...BAR_CONFIG, mode_style: "wavy" }, "text"]] as const) {
    const fixture = started();
    fixture.firefox.write_state(state_with("normal", config));
    fixture.run_frames();
    assert.equal(fixture.bar()!.getAttribute("data-mode-style"), expected);
    assert.deepEqual(fixture.widgets("left"), ["NORMAL"]);
    assert.equal(fixture.bar()!.find((node) => node.className === "dfx-live")!.textContent, "NORMAL");
  }
});

test("the text style has no box and draws its dashes as pseudo-elements, and the badge rules stay", () => {
  const css = css_of(started());
  assert.match(css, /:not\(\[data-mode-style="badge"\]\) \.dfx-mode \{[^}]*background: none/);
  assert.match(css, /:not\(\[data-mode-style="badge"\]\) \.dfx-mode::before \{ content: "-- "/);
  assert.match(css, /:not\(\[data-mode-style="badge"\]\) \.dfx-mode::after \{ content: " --"/);
  assert.match(css, /\.dfx-mode\[data-role="normal"\] \{ background: var\(--desertfox-mode-normal\)/);
});

test("the one-shot return mode in parentheses draws in the normal role in both styles", () => {
  for (const mode_style of ["text", "badge"]) {
    const fixture = started();
    fixture.firefox.write_state(state_with("insert", { ...BAR_CONFIG, mode_style }, { tabs: { "1": { mode: "insert", live: true, once: true } } }));
    fixture.run_frames();
    assert.equal(fixture.bar()!.getAttribute("data-mode-style"), mode_style);
    assert.deepEqual(fixture.widgets("left"), ["(INSERT)"]);
    assert.equal(fixture.bar()!.find((node) => node.getAttribute("data-role") !== null)!.getAttribute("data-role"), "normal");
  }
});

const FALLBACK_TO_TOOLBAR = /var\(--toolbar-color/;

test("a mode color that fails 4.5 on the bar background falls back, and one that passes stays", () => {
  const fixture = started();
  fixture.firefox.write_state(state_with("ignore", BAR_CONFIG, THEME));
  fixture.run_frames();
  assert.equal(ink(fixture, "ignore"), undefined, "no background known, nothing is checked");

  const dark = started({ root_style: { "bar-background": "rgb(12, 14, 19)", "bar-color": "rgb(230, 230, 230)" } });
  dark.firefox.write_state(state_with("ignore", BAR_CONFIG, THEME));
  dark.run_frames();
  assert.match(ink(dark, "ignore")!, FALLBACK_TO_TOOLBAR);
  assert.equal(ink(dark, "normal"), undefined);
  assert.equal(ink(dark, "caret"), undefined);

  const light = started({ scheme_dark: false, root_style: { "bar-background": "rgb(250, 250, 250)", "bar-color": "rgb(20, 20, 20)" } });
  light.firefox.write_state(state_with("caret", BAR_CONFIG, THEME));
  light.run_frames();
  assert.match(ink(light, "caret")!, FALLBACK_TO_TOOLBAR);
  assert.match(ink(light, "ignore")!, FALLBACK_TO_TOOLBAR);
});

test("a toolbar text color that fails too gives black or white, whichever reads better", () => {
  for (const [background, toolbar_text, expected] of [["rgb(12, 14, 19)", "rgb(20, 20, 20)", "#fff"], ["rgb(250, 250, 250)", "rgb(240, 240, 240)", "#000"], ["rgb(12, 14, 19)", "", "#fff"]] as const) {
    const fixture = started({ root_style: { "bar-background": background, "bar-color": toolbar_text } });
    fixture.firefox.write_state(state_with("ignore", BAR_CONFIG, { bar_theme: { dark: { ...BAR_COLORS, mode_ignore: background === "rgb(250, 250, 250)" ? "#f0f0f0" : BAR_COLORS.mode_ignore }, light: BAR_COLORS } }));
    fixture.run_frames();
    assert.equal(ink(fixture, "ignore"), expected, `${background} with text ${toolbar_text}`);
  }
});

test("a translucent bar background is checked over the nearest opaque ancestor, and skipped when there is none", () => {
  const over = (bar: string, root?: string) => {
    const fixture = started({ root_style: { "bar-background": bar, "bar-color": "rgb(230, 230, 230)", ...(root && { "root-background": root }) } });
    fixture.firefox.write_state(state_with("ignore", BAR_CONFIG, THEME));
    fixture.run_frames();
    return ink(fixture, "ignore");
  };
  assert.match(over("rgba(0, 0, 0, 0)", "rgb(12, 14, 19)")!, FALLBACK_TO_TOOLBAR, "transparent shows the dark root");
  assert.match(over("rgba(12, 14, 19, 0.5)", "rgb(12, 14, 19)")!, FALLBACK_TO_TOOLBAR);
  assert.match(over("rgb(12 14 19 / 0.5)", "rgb(12, 14, 19)")!, FALLBACK_TO_TOOLBAR, "the space form with a slash alpha");
  assert.equal(over("rgba(0, 0, 0, 0)"), undefined, "no opaque ancestor, no check");
  assert.equal(over("rgba(0, 0, 0, 0)", "rgba(0, 0, 0, 0)"), undefined);
  assert.equal(over("color(srgb 0.1 0.1 0.1)", "rgb(12, 14, 19)"), undefined, "a form the module cannot read skips the check");
  assert.match(over("rgb(12, 14, 19)")!, FALLBACK_TO_TOOLBAR, "an opaque bar needs no ancestor");
});

test("a narrow bar counts the dashes of the text style, and the badge's padding in the badge style", () => {
  for (const [mode_style, widths] of [["text", ["NORMAL"]], ["badge", ["NORMAL", "[1/1]"]]] as const) {
    const fixture = started();
    fixture.firefox.write_state(state_with("normal", { left: ["mode"], right: ["tabs"], border: "square", mode_style }));
    fixture.run_frames();
    // 21 columns hold the badge (11 and 8) and not the text style (15 and 8).
    fixture.resize(8 * 21 + 16);
    fixture.run_frames();
    assert.deepEqual([...fixture.widgets("left"), ...fixture.widgets("right")], widths, mode_style);
  }
});

test("the check follows a theme change and the badge style, and a role without its own color uses the normal one", () => {
  const fixture = started({ root_style: { "bar-background": "rgb(12, 14, 19)", "bar-color": "rgb(230, 230, 230)" } });
  fixture.firefox.write_state(state_with("normal", BAR_CONFIG, THEME));
  fixture.run_frames();
  assert.match(ink(fixture, "ignore")!, FALLBACK_TO_TOOLBAR);
  assert.equal(ink(fixture, "command"), undefined, "command reads as normal, which passes");

  fixture.firefox.write_state(state_with("normal", BAR_CONFIG, { bar_theme: { dark: { ...BAR_COLORS, mode_ignore: "#ffffff" }, light: BAR_COLORS } }));
  fixture.run_frames();
  assert.equal(ink(fixture, "ignore"), undefined);

  fixture.firefox.write_state(state_with("normal", { ...BAR_CONFIG, mode_style: "badge" }, THEME));
  fixture.run_frames();
  assert.equal(ink(fixture, "ignore"), undefined, "the badge style needs no fallback");
});

test("the vim parts draw their labels, and Replace draws VIM [R] in the insert role", () => {
  for (const [mode, label, role] of [["vim", "VIM [N]", "normal"], ["vim_insert", "VIM [I]", "insert"], ["vim_visual", "VIM [V]", "visual"], ["vim_replace", "VIM [R]", "insert"], ["vim_visual_block", "VIM [VB]", "visual"]] as const) {
    const fixture = started();
    fixture.firefox.write_state(state_with(mode));
    fixture.run_frames();
    assert.deepEqual(fixture.widgets("left"), [label]);
    assert.equal(fixture.bar()!.find((node) => node.getAttribute("data-role") !== null)?.getAttribute("data-role"), role);
  }
});
