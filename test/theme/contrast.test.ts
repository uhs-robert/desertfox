import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { built_in_theme_names, load_theme, oasis_theme } from "../../src/shared/theme/load.ts";
import { OASIS_THEMES, REPO_THEMES } from "../../src/shared/themes.ts";
import { is_role, LIGHT_INTENSITIES } from "../../src/shared/theme/roles.ts";
import type { RoleColors } from "../../src/shared/theme/roles.ts";

// WCAG relative luminance contrast ratio of two #rrggbb colors.
function contrast(first: string, second: string): number {
  const luminance = (color: string) => {
    const [r, g, b] = [1, 3, 5].map((at) => {
      const channel = Number.parseInt(color.slice(at, at + 2), 16) / 255;
      return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  };
  const [light, dark] = [luminance(first), luminance(second)].sort((a, b) => b - a);
  return (light! + 0.05) / (dark! + 0.05);
}

// All 96 sets: 16 themes, each dark and five light.
const sets: [string, RoleColors][] = Object.keys(OASIS_THEMES).flatMap((name) => [
  [`${name} dark`, oasis_theme(name)!.dark] as [string, RoleColors],
  ...LIGHT_INTENSITIES.map((intensity) => [`${name} light ${intensity}`, oasis_theme(name)!.light[intensity]] as [string, RoleColors]),
]);

// The contributed themes (themes/*.toml) have one dark and one light set each.
const contributed_sets: [string, RoleColors][] = Object.entries(REPO_THEMES).flatMap(([name, theme]) => [
  [`${name} dark`, theme.dark] as [string, RoleColors],
  [`${name} light`, theme.light] as [string, RoleColors],
]);

test("fg_core is readable on selection in every contributed set", () => {
  assert.ok(contributed_sets.length >= 26);
  const failing = contributed_sets
    .map(([name, colors]) => `${name} ${contrast(colors.fg_core, colors.selection).toFixed(2)}`)
    .filter((_, at) => contrast(contributed_sets[at]![1].fg_core, contributed_sets[at]![1].selection) < 4.5);
  assert.deepEqual(failing, []);
});

// fg_muted is for disabled text, so it has no floor.
test("fg_core is readable on bg_core, bg_mantle and selection in every set", () => {
  assert.equal(sets.length, 96);
  for (const [name, colors] of sets) {
    assert.ok(contrast(colors.fg_core, colors.bg_core) >= 4.5, `${name}: fg_core on bg_core`);
    assert.ok(contrast(colors.fg_core, colors.bg_mantle) >= 4.5, `${name}: fg_core on bg_mantle`);
    assert.ok(contrast(colors.fg_core, colors.selection) >= 4.5, `${name}: fg_core on selection`);
  }
});

// The worst fg_comment on bg_core is 3.98 (every light intensity), so 3.9 holds today's worst and catches a drop.
test("fg_comment stays at 3.9 or better on bg_core in every set", () => {
  for (const [name, colors] of sets) assert.ok(contrast(colors.fg_comment, colors.bg_core) >= 3.9, `${name}: ${contrast(colors.fg_comment, colors.bg_core).toFixed(2)}`);
});

// fg_dim colors the usage hint, on bg_core and the command line panel. tools/build_themes.ts raises it to 3:1 on both.
test("fg_dim is 3:1 or better on bg_core and bg_mantle in every set", () => {
  for (const [name, colors] of sets) {
    assert.ok(contrast(colors.fg_dim, colors.bg_core) >= 3, `${name}: bg_core ${contrast(colors.fg_dim, colors.bg_core).toFixed(2)}`);
    assert.ok(contrast(colors.fg_dim, colors.bg_mantle) >= 3, `${name}: bg_mantle ${contrast(colors.fg_dim, colors.bg_mantle).toFixed(2)}`);
  }
});

// The Reticle sheet's tokens, read from the sheet and evaluated against a theme's own colors. `var(--desertfox-x)` is a role, and `color-mix(in srgb, A p%, B)` is a straight blend of two values.
const BRACKET_FLOOR = 3;
const MUTED_FLOOR = 3;
const HAIRLINE_FLOOR = 1.5;
const FAINT_FLOOR = 1.2;
const reticle_sheet = readFileSync("src/ui_styles/reticle/pages.css", "utf8");
const to_hex = (channels: number[]) => `#${channels.map((channel) => Math.round(channel).toString(16).padStart(2, "0")).join("")}`;
const to_channels = (color: string) => [1, 3, 5].map((at) => Number.parseInt(color.slice(at, at + 2), 16));
function evaluate(expression: string, colors: RoleColors, tokens: Record<string, string>): string {
  const text = expression.trim();
  const mix = /^color-mix\(in srgb, (.+) (\d+)%, (.+)\)$/.exec(text);
  if (mix) {
    const [first, second] = [evaluate(mix[1]!, colors, tokens), evaluate(mix[3]!, colors, tokens)].map(to_channels);
    const share = Number(mix[2]) / 100;
    return to_hex(first!.map((channel, at) => channel * share + second![at]! * (1 - share)));
  }
  const reference = /^var\(--(desertfox|reticle)-([a-z-]+)\)$/.exec(text);
  assert.ok(reference, `cannot read ${text}`);
  if (reference[1] === "reticle") return evaluate(tokens[reference[2]!]!, colors, tokens);
  const role = reference[2]!.replaceAll("-", "_");
  assert.ok(is_role(role), `${role} is not a role`);
  return colors[role];
}
const reticle_expressions = Object.fromEntries([...reticle_sheet.matchAll(/--reticle-((?!font)[a-z-]+): ([^;]+);/g)].map((match) => [match[1]!, match[2]!]));
const reticle_at = (name: string, colors: RoleColors) => evaluate(`var(--reticle-${name})`, colors, reticle_expressions);

// Every built-in theme in both variants: the Oasis themes at every light intensity and the others' one light set.
const built_in_sets: [string, RoleColors][] = built_in_theme_names().flatMap((name) => [
  [`${name} dark`, load_theme(name, 3)!.dark] as [string, RoleColors],
  ...LIGHT_INTENSITIES.map((intensity) => [`${name} light ${intensity}`, load_theme(name, intensity)!.light] as [string, RoleColors]),
]);

test("the Reticle tokens are read from the sheet", () => {
  assert.deepEqual(Object.keys(reticle_expressions).sort(), ["accent", "hairline", "hairline-bright", "hairline-faint", "surface", "text-muted"]);
  assert.ok(built_in_sets.length >= 29 * 2);
});

// Reticle text is never harder to read than Classic's: the card fill is a mix toward bg_mantle (the Classic card), and muted text is stronger than the 65 percent mix the new tab page uses.
test("Reticle text is no harder to read than Classic text in every built-in theme", () => {
  for (const [name, colors] of built_in_sets) {
    const surface = reticle_at("surface", colors);
    const classic_card = contrast(colors.fg_core, colors.bg_mantle);
    assert.ok(contrast(colors.fg_core, surface) >= Math.min(4.5, classic_card), `${name}: fg_core on surface ${contrast(colors.fg_core, surface).toFixed(2)} against the Classic card ${classic_card.toFixed(2)}`);
    const muted = reticle_at("text-muted", colors);
    const classic_muted = to_hex(to_channels(colors.fg_core).map((channel, at) => channel * 0.65 + to_channels(colors.bg_core)[at]! * 0.35));
    for (const [ground, classic_ground] of [[colors.bg_core, colors.bg_core], [surface, colors.bg_mantle]] as const) {
      assert.ok(contrast(muted, ground) >= Math.max(MUTED_FLOOR, contrast(classic_muted, classic_ground)), `${name}: muted text ${contrast(muted, ground).toFixed(2)}`);
    }
  }
});

test("Reticle brackets and the accent tick stand out from the page in every built-in theme", () => {
  for (const [name, colors] of built_in_sets) {
    for (const token of ["hairline-bright", "accent"]) {
      const ratio = contrast(reticle_at(token, colors), colors.bg_core);
      assert.ok(ratio >= BRACKET_FLOOR, `${name}: ${token} on bg_core ${ratio.toFixed(2)}`);
    }
  }
});

test("a Reticle hairline stays visible and the faint one stays quieter, in every built-in theme", () => {
  for (const [name, colors] of built_in_sets) {
    const line = contrast(reticle_at("hairline", colors), colors.bg_core);
    const faint = contrast(reticle_at("hairline-faint", colors), colors.bg_core);
    assert.ok(line >= HAIRLINE_FLOOR, `${name}: hairline ${line.toFixed(2)}`);
    assert.ok(faint >= FAINT_FLOOR && faint < line, `${name}: faint ${faint.toFixed(2)} against ${line.toFixed(2)}`);
  }
});

// The command line and the in-page panels blend roles in their own style files. The blends repeat here, and the checks below tie them to the files, so a change in either place shows up as a failing test.
const blend = (first: string, share: number, second: string) => to_hex(to_channels(first).map((channel, at) => channel * share + to_channels(second)[at]! * (1 - share)));
// Accent text (primary and secondary) is a theme color picked for hue. The floor is 3, the WCAG AA level for large text and UI parts, because upstream accent colors rarely reach 4.5.
const ACCENT_TEXT_FLOOR = 3;
const CORE_TEXT_FLOOR = 4.5;
const panel_surface = (colors: RoleColors) => blend(colors.bg_mantle, 0.4, colors.bg_core);
const selected_row = (colors: RoleColors) => blend(colors.primary, 0.16, colors.bg_core);

test("the blends above are the ones the Reticle panel and command line files declare", () => {
  const panels = readFileSync("src/ui_styles/reticle/panels.css", "utf8");
  const cmdline = readFileSync("src/ui_styles/reticle/cmdline.css", "utf8");
  assert.match(panels, /--surface: color-mix\(in srgb, var\(--desertfox-bg-mantle, var\(--bg\)\) 40%, var\(--bg\)\)/);
  assert.match(cmdline, /--reticle-tick: color-mix\(in srgb, var\(--desertfox-primary\) 16%, var\(--desertfox-bg-core\)\)/);
  assert.match(cmdline, /\.desertfox-cmdline-row \{ background: color-mix\(in srgb, var\(--desertfox-bg-mantle, #141c24\) 40%, var\(--desertfox-bg-core\)\)/);
});

test("command line text is readable on its row, the selected row and the panel surface in every built-in theme", () => {
  for (const [name, colors] of built_in_sets) {
    const row = panel_surface(colors);
    const selected = selected_row(colors);
    const checks: [string, string, string][] = [
      ["fg_core on the row", colors.fg_core, row],
      ["primary prompt on the row", colors.primary, row],
      ["fg_core on the selected row", colors.fg_core, selected],
      ["primary match on the selected row", colors.primary, selected],
    ];
    for (const [label, text, ground] of checks) assert.ok(contrast(text, ground) >= (text === colors.fg_core ? CORE_TEXT_FLOOR : ACCENT_TEXT_FLOOR), `${name}: ${label} ${contrast(text, ground).toFixed(2)}`);
  }
});

test("which-key keys, titles and chips are readable on the panel surface in every built-in theme", () => {
  for (const [name, colors] of built_in_sets) {
    const surface = panel_surface(colors);
    for (const [label, text] of [["fg_core", colors.fg_core], ["primary", colors.primary], ["secondary", colors.secondary]] as const) {
      assert.ok(contrast(text, surface) >= (text === colors.fg_core ? CORE_TEXT_FLOOR : ACCENT_TEXT_FLOOR), `${name}: ${label} on the surface ${contrast(text, surface).toFixed(2)}`);
    }
  }
});
