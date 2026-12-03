import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { is_role } from "../src/shared/theme/roles.ts";

const sheet = readFileSync("src/ui_styles/reticle/pages.css", "utf8");
const base = readFileSync("src/shared/page_base.css", "utf8");
const build = readFileSync("tools/build.mjs", "utf8");
const PAGES = ["src/help/home.html", "src/newtab/newtab.html"];
// Share Tech Mono reserves the name "Share", so its file ships as the upstream TTF, never converted. Jura reserves no name, so its woff2 conversion is allowed.
const FONTS = { "Jura-Variable.woff2": "wOF2", "ShareTechMono-Regular.ttf": "\u0000\u0001\u0000\u0000" };
const LICENSES = ["OFL-Jura.txt", "OFL-ShareTechMono.txt"];

test("each bundled font is the expected file type that the base sheet links and the build copies, with its licence", () => {
  for (const [file, magic] of Object.entries(FONTS)) {
    const bytes = readFileSync(`src/ui_styles/reticle/fonts/${file}`);
    assert.equal(bytes.subarray(0, 4).toString("latin1"), magic, `${file} has the wrong file type`);
    assert.ok(sheet.includes(`url("fonts/${file}")`), `pages.css does not link ${file}`);
  }
  for (const file of [...Object.keys(FONTS), ...LICENSES]) assert.ok(build.includes(`"${file}"`), `tools/build.mjs does not copy ${file}`);
  for (const file of LICENSES) assert.match(readFileSync(`src/ui_styles/reticle/fonts/${file}`, "utf8"), /SIL OPEN FONT LICENSE Version 1\.1/, `${file} is not the OFL text`);
  assert.ok(build.includes('copyFile("src/ui_styles/reticle/pages.css"'), "tools/build.mjs does not copy pages.css");
});

test("the sheet declares no color: every line and fill is a mix of the theme's roles", () => {
  assert.equal(sheet.match(/#[0-9a-fA-F]{3,8}\b/g), null);
  assert.equal(sheet.match(/\b(?:rgb|rgba|hsl|hsla|oklch|oklab|hwb)\(/g), null);
});

test("no page or sheet keys a rule on a look attribute", () => {
  for (const [name, text] of [["pages.css", sheet], ["page_base.css", base], ...PAGES.map((page) => [page, readFileSync(page, "utf8")])] as const) assert.doesNotMatch(text, /data-look/, name);
});

test("the user's font settings come before the bundled fonts in each stack", () => {
  assert.match(sheet, /--desertfox-font:[^;]*var\(--desertfox-font-family, "Jura"/);
  assert.match(sheet, /--reticle-font-label: var\(--desertfox-font-family-mono, "Share Tech Mono"/);
  assert.match(sheet, /--desertfox-font:[^;]*var\(--desertfox-font-scale, 1\)/);
});

test("the sheet adds no theme role", () => {
  const used = new Set([...sheet.matchAll(/var\(--desertfox-([a-z-]+)/g)].map((match) => match[1]!));
  const settings_tokens = new Set(["font-family", "font-family-mono", "font-scale", "font", "mono", "radius"]);
  for (const name of used) assert.ok(settings_tokens.has(name) || is_role(name.replaceAll("-", "_")), `--desertfox-${name} is not a role or a font token`);
});

test("the help and new tab pages link the sheet after their own styles", () => {
  for (const page of PAGES) {
    const html = readFileSync(page, "utf8");
    assert.ok(html.indexOf('href="page_base.css"') < html.lastIndexOf("</style>"), `${page} links the base first`);
    assert.ok(html.lastIndexOf("</style>") < html.indexOf('href="ui_styles/reticle/pages.css"'), `${page} does not link pages.css after its styles`);
  }
});

test("the lock-on and the drawer glow play only when motion is allowed", () => {
  const no_preference = /@media [^{]*prefers-reduced-motion: no-preference[^{]*\{(?:[^{}]*\{[^}]*\})*[^}]*\}/g;
  const home = readFileSync("src/help/home.html", "utf8");
  const plain = sheet.replace(no_preference, "").replace(/@keyframes [\w-]+ \{(?:[^{}]*\{[^}]*\})*[^}]*\}/g, "");
  assert.equal(plain.match(/\banimation:/g), null, "an animation rule sits outside a no-preference block");
  assert.match(sheet, /prefers-reduced-motion: no-preference\) \{[^@]*\.desertfox-help-sidebar\[data-opening\] \{ animation: reticle-edge-glow/);
  assert.equal(home.match(/animation: reticle-/g), null, "the drawer glow belongs to the Reticle sheet");
});

// A custom property inherits into the closed shadow roots of the in-page panels, which read it with a 6px fallback. Declaring it on :root would square their corners on these pages.
test("the base sheet does not declare --desertfox-radius, so the panels on a page keep their corners", () => {
  assert.doesNotMatch(base, /--desertfox-radius:/);
});

// The same holds for the font: the panels read --desertfox-font into their closed shadow roots, so Jura on :root would replace the system font they draw in on Home and New Tab.
test("the sheet declares the page font below :root, so the panels keep their font", () => {
  const root_rules = [...sheet.matchAll(/(?:^|\n)([^\n{}]*:root[^\n{}]*)\{([^}]*)\}/g)].filter(([, selector]) => !selector!.includes("::selection"));
  assert.ok(root_rules.length > 0);
  for (const [, selector, declarations] of root_rules) assert.doesNotMatch(declarations!, /--desertfox-font\s*:/, selector!);
  assert.match(sheet, /:where\(body\) \{\s*--desertfox-font:/);
});

// Synthesized bold on a regular-only user font would flatten headings and emphasis, so only label-font rules turn synthesis off.
test("font synthesis is off only where the label font is set, never on :root", () => {
  assert.doesNotMatch(sheet, /:root[^{}]*\{[^}]*font-synthesis/);
  for (const [, declarations] of sheet.matchAll(/\{([^}]*font-synthesis: none[^}]*)\}/g)) assert.match(declarations!, /--reticle-font-label|--desertfox-mono/);
});

// A later look can dress the pages in place of Reticle, so the page files and the base sheet keep layout only.
test("the page files and the base sheet hold no Reticle token, font or look rule", () => {
  for (const [name, text] of [["page_base.css", base], ...PAGES.map((page) => [page, readFileSync(page, "utf8")])] as const) {
    assert.doesNotMatch(text, /--reticle-|Jura|Share Tech|reticle-edge-glow|data-lock-on/, name);
  }
});
