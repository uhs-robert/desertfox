import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { UI_STYLE_FONTS } from "../src/shared/ui_style_fonts.ts";
import { UI_STYLE_NAMES } from "../src/shared/ui_style_names.ts";
import { ui_style_file } from "./support/ui_style_files.ts";

const PANELS = Object.fromEntries(UI_STYLE_NAMES.map((name) => [name, ui_style_file(name, "panels.css")]));

test("every font file a style lists is in its own folder, under a private family name", () => {
  const families = new Set<string>();
  for (const name of UI_STYLE_NAMES) {
    for (const font of UI_STYLE_FONTS[name]) {
      assert.ok(font.file.startsWith(`ui_styles/${name}/fonts/`), `${font.file} is not in the ${name} folder`);
      assert.ok(existsSync(new URL(`../src/${font.file}`, import.meta.url)), `${font.file} is missing`);
      assert.match(font.family, /^desertfox-[a-z-]+$/, "a private family name no page text uses");
      assert.ok(!families.has(font.family), `${font.family} is listed twice`);
      families.add(font.family);
    }
  }
});

test("neovim lists no font file and names no private family, because it draws with system faces", () => {
  assert.deepEqual(UI_STYLE_FONTS.neovim, []);
  assert.doesNotMatch(PANELS["neovim"]!, /desertfox-reticle/);
});

test("each Reticle family sits first in a font stack of panels.css, then the installed copy of the same face, then a system face", () => {
  const css = PANELS["reticle"]!;
  assert.deepEqual(UI_STYLE_FONTS.reticle.map((font) => font.family), ["desertfox-reticle-mono", "desertfox-reticle-sans"]);
  for (const stack of css.match(/var\(--desertfox-font-family(?:-mono)?, [^)]*\)/g)!) {
    assert.match(stack, /^var\(--desertfox-font-family(?:-mono)?, (?:desertfox-reticle-mono, "Share Tech Mono", ui-monospace|desertfox-reticle-sans, "Jura", system-ui)/, stack);
  }
  assert.ok(css.includes("desertfox-reticle-mono") && css.includes("desertfox-reticle-sans"));
});

test("panels.css loads no font itself", () => {
  for (const name of UI_STYLE_NAMES) assert.doesNotMatch(PANELS[name]!.replace(/\/\*[^]*?\*\//g, ""), /@font-face|url\(/, name);
});
