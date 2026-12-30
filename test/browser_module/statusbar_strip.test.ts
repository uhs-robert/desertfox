// The strip look of the status bar: joined colored sections with powerline arrows (CSS shapes), in place of the flat bar.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BAR_COLORS, BAR_CONFIG, create_bar_fixture } from "./statusbar_window.ts";

const STRIP_CONFIG = { ...BAR_CONFIG, look: "strip" };
const STRIP_COLORS = { bg_mantle: "#141c24", selection: "#1e2a38", fg_muted: "#9aa4b0", fg_core: "#d7dde5" };
const RIGHT_ARROW = "right";
const LEFT_ARROW = "left";
const state_with = (mode: string, bar: Record<string, unknown>, extra: Record<string, unknown> = {}, tab: Record<string, unknown> = {}) => ({ v: 1, enabled: true, keys: [], tabs: { "1": { mode, live: true, ...tab } }, bar, ...extra });

function started() {
  const fixture = create_bar_fixture();
  fixture.firefox.start_extension({ private_access: true });
  fixture.load();
  return fixture;
}
const side_nodes = (fixture: ReturnType<typeof started>, side: "left" | "right") => fixture.bar()!.find((node) => node.className === `dfx-side dfx-${side}`)!.children;
const describe_side = (fixture: ReturnType<typeof started>, side: "left" | "right") =>
  side_nodes(fixture, side).map((node) => (node.className === "dfx-sep" ? `${node.getAttribute("data-dir")}:${node.getAttribute("data-from")}>${node.getAttribute("data-to")}` : `${node.getAttribute("data-tone")}[${node.children.map((child) => child.textContent).join("|")}]`));
const css_of = (fixture: ReturnType<typeof started>) => decodeURIComponent([...fixture.sheets][0]!.replace("data:text/css;charset=utf-8,", ""));

test("the flat bar stays the default and the look rides on the bar config", () => {
  for (const [config, expected] of [[BAR_CONFIG, "bar"], [{ ...BAR_CONFIG, look: "bar" }, "bar"], [{ ...BAR_CONFIG, look: "neon" }, "bar"], [STRIP_CONFIG, "strip"]] as const) {
    const fixture = started();
    fixture.firefox.write_state(state_with("normal", config));
    fixture.run_frames();
    assert.equal(fixture.bar()!.getAttribute("data-look"), expected);
    assert.equal(fixture.bar()!.getAttribute("data-mode-role"), expected === "strip" ? "normal" : null);
  }
  const flat = started();
  flat.firefox.write_state(state_with("normal", BAR_CONFIG));
  flat.run_frames();
  assert.deepEqual(flat.widgets("left"), ["NORMAL"], "the flat bar draws no sections");
});

test("the strip joins the mode, the keys and the tab place in sections with arrows that blend into the next one", () => {
  const fixture = started();
  fixture.firefox.write_state(state_with("normal", STRIP_CONFIG, {}, { pending: ["g"], recording: "q" }));
  fixture.run_frames();
  assert.deepEqual(describe_side(fixture, "left"), ["accent[NORMAL]", `${RIGHT_ARROW}:accent>inner`, "inner[g|recording @q]", `${RIGHT_ARROW}:inner>bar`]);
  assert.deepEqual(describe_side(fixture, "right"), [`${LEFT_ARROW}:accent>bar`, "accent[[1/1]]"], "the tab place is the right edge section");
  assert.equal(fixture.bar()!.find((node) => node.className === "dfx-live")!.textContent, "NORMAL recording @q", "the arrows are not spoken");
  for (const arrow of fixture.bar()!.all().filter((node) => node.className === "dfx-sep")) assert.equal(arrow.getAttribute("aria-hidden"), "true");
});

test("the right side puts an arrow before each section and an inner section between the edge sections", () => {
  const fixture = started();
  fixture.firefox.write_state(state_with("normal", { ...STRIP_CONFIG, left: ["mode"], right: ["url", "tabs"] }));
  fixture.navigate(0, "https://example.com/");
  fixture.run_frames();
  assert.deepEqual(describe_side(fixture, "right"), [`${LEFT_ARROW}:inner>bar`, "inner[example.com]", `${LEFT_ARROW}:accent>inner`, "accent[[1/1]]"]);
});

test("the strip takes the mode color of the mode now, and a vim or ignore mode changes it", () => {
  const fixture = started();
  fixture.firefox.write_state(state_with("insert", STRIP_CONFIG));
  fixture.run_frames();
  assert.equal(fixture.bar()!.getAttribute("data-mode-role"), "insert");
  fixture.firefox.write_state(state_with("ignore", STRIP_CONFIG));
  fixture.run_frames();
  assert.equal(fixture.bar()!.getAttribute("data-mode-role"), "ignore");
  assert.deepEqual(describe_side(fixture, "left"), ["accent[IGNORE]", `${RIGHT_ARROW}:accent>bar`]);
});

test("the strip is the badge whatever the mode style says, with no dashes", () => {
  const fixture = started();
  fixture.firefox.write_state(state_with("normal", { ...STRIP_CONFIG, mode_style: "text" }));
  fixture.run_frames();
  assert.equal(fixture.bar()!.getAttribute("data-mode-style"), "badge");
});

test("the strip's sheet takes the section colors from the theme roles and keeps the corner and TextFox out", () => {
  const css = css_of(started());
  assert.match(css, /\[data-look="strip"\]\[data-corner\] \{[^}]*margin: 0; padding: 0;[^}]*border: 0;[^}]*clip-path: none;/);
  assert.match(css, /\.dfx-seg\[data-tone="inner"\] \{ background: var\(--desertfox-selection\)/);
  assert.match(css, /\.dfx-sep\[data-to="bar"\] \{ --dfx-to: var\(--desertfox-bg-mantle\)/);
  assert.match(css, /\.dfx-sep \{[^}]*align-self: stretch;[^}]*background: var\(--dfx-to\)/);
  assert.match(css, /data-dir="right"\]::before \{[^}]*polygon\(0 0, 1px 0, 100% 50%, 1px 100%, 0 100%\)/, "the right-pointing slope starts at the section edge");
  assert.match(css, /data-dir="left"\]::before \{[^}]*polygon\(100% 0, calc\(100% - 1px\) 0, 0 50%, calc\(100% - 1px\) 100%, 100% 100%\)/, "the left-pointing slope starts at the section edge");
  assert.doesNotMatch(css, /Nerd Font/, "the arrows need no font");
  assert.match(css, /\[data-look="strip"\]\[data-mode-role="command"\] \{ --dfx-accent: var\(--desertfox-mode-command, var\(--desertfox-mode-normal\)\)/);
});

test("the strip roles reach the bar only as checked colors", () => {
  const fixture = started();
  fixture.firefox.write_state(state_with("normal", STRIP_CONFIG, { bar_theme: { dark: { ...BAR_COLORS, ...STRIP_COLORS, selection: "red; background:url(x)" }, light: BAR_COLORS } }));
  fixture.run_frames();
  const values = fixture.bar()!.style_values;
  assert.equal(values.get("--desertfox-bg-mantle"), "#141c24");
  assert.equal(values.get("--desertfox-fg-muted"), "#9aa4b0");
  assert.equal(values.has("--desertfox-selection"), false, "a role that is not a color is dropped and the sheet default stands");
});

test("a mode color that fails the contrast check on the inner section draws in a text role that passes", () => {
  const ink_of = (colors: Record<string, string>) => {
    const fixture = started();
    fixture.firefox.write_state(state_with("ignore", STRIP_CONFIG, { bar_theme: { dark: { ...BAR_COLORS, ...STRIP_COLORS, ...colors }, light: BAR_COLORS } }));
    fixture.run_frames();
    return fixture.bar()!.style_values.get("--dfx-ink-ignore");
  };
  assert.equal(ink_of({ mode_ignore: "#26323f" }), "var(--desertfox-fg-muted)", "the muted text role is the first fallback");
  assert.equal(ink_of({ mode_ignore: "#26323f", fg_muted: "#26323f" }), "var(--desertfox-fg-core)", "the core text role is the next");
  assert.equal(ink_of({ mode_ignore: "#26323f", fg_muted: "#26323f", fg_core: "#26323f" }), "#fff", "white when no role reads");
  assert.equal(ink_of({ mode_ignore: "#a3b3c3" }), undefined, "a color that reads is left alone");
});

test("a narrow strip drops widgets in the flat bar's order, and counts a column more per widget", () => {
  const sides = (columns: number): [string, string] => {
    const fixture = started();
    fixture.firefox.write_state(state_with("normal", { ...STRIP_CONFIG, left: ["mode", "recording", "pending"], right: ["tabs"] }, {}, { pending: ["g", "g"], recording: "q" }));
    fixture.run_frames();
    fixture.resize(columns * 8);
    fixture.run_frames();
    return [describe_side(fixture, "left").join(" "), describe_side(fixture, "right").join(" ")];
  };
  const [wide_left, wide_right] = sides(60);
  assert.ok(wide_left.includes("recording @q") && wide_left.includes("gg") && wide_right.includes("[1/1]"), "nothing drops with room");
  const [left, right] = sides(42);
  assert.ok(!right.includes("[1/1]") && left.includes("recording @q") && left.includes("gg"), "the tab place goes first: the strip needs 43 columns here");
  const [narrow_left, narrow_right] = sides(30);
  assert.ok(!narrow_right.includes("[1/1]") && !narrow_left.includes("recording @q") && narrow_left.includes("gg") && narrow_left.includes("NORMAL"), "then the register, while the pending keys and the mode stay");
});
