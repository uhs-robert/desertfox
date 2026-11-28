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

test("a mode color that fails 4.5 on the bar background falls back to the theme text color, and one that passes stays", () => {
  const fixture = started();
  fixture.firefox.write_state(state_with("ignore", BAR_CONFIG, THEME));
  fixture.run_frames();
  assert.equal(ink(fixture, "ignore"), undefined, "no background known, nothing is checked");

  const dark = started({ root_style: { "bar-background": "rgb(12, 14, 19)" } });
  dark.firefox.write_state(state_with("ignore", BAR_CONFIG, THEME));
  dark.run_frames();
  assert.match(ink(dark, "ignore")!, /var\(--desertfox-fg-core/);
  assert.equal(ink(dark, "normal"), undefined);
  assert.equal(ink(dark, "caret"), undefined);

  const light = started({ scheme_dark: false, root_style: { "bar-background": "rgb(250, 250, 250)" } });
  light.firefox.write_state(state_with("caret", BAR_CONFIG, THEME));
  light.run_frames();
  assert.match(ink(light, "caret")!, /var\(--desertfox-fg-core/);
  assert.match(ink(light, "ignore")!, /var\(--desertfox-fg-core/);
});

test("the check follows a theme change and the badge style, and a role without its own color uses the normal one", () => {
  const fixture = started({ root_style: { "bar-background": "rgb(12, 14, 19)" } });
  fixture.firefox.write_state(state_with("normal", BAR_CONFIG, THEME));
  fixture.run_frames();
  assert.match(ink(fixture, "ignore")!, /fg-core/);
  assert.equal(ink(fixture, "command"), undefined, "command reads as normal, which passes");

  fixture.firefox.write_state(state_with("normal", BAR_CONFIG, { bar_theme: { dark: { ...BAR_COLORS, mode_ignore: "#ffffff" }, light: BAR_COLORS } }));
  fixture.run_frames();
  assert.equal(ink(fixture, "ignore"), undefined);

  fixture.firefox.write_state(state_with("normal", { ...BAR_CONFIG, mode_style: "badge" }, THEME));
  fixture.run_frames();
  assert.equal(ink(fixture, "ignore"), undefined, "the badge style needs no fallback");
});
