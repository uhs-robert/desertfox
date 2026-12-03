import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";

const sheet = readFileSync("src/shared/reticle.css", "utf8");
const build = readFileSync("tools/build.mjs", "utf8");
// Share Tech Mono reserves the name "Share", so its file ships as the upstream TTF, never converted. Jura reserves no name, so its woff2 conversion is allowed.
const FONTS = { "Jura-Variable.woff2": "wOF2", "ShareTechMono-Regular.ttf": "\u0000\u0001\u0000\u0000" };
const LICENSES = ["OFL-Jura.txt", "OFL-ShareTechMono.txt"];

test("each bundled font is the expected file type that the sheet links and the build copies, with its licence", () => {
  for (const [file, magic] of Object.entries(FONTS)) {
    const bytes = readFileSync(`src/shared/fonts/${file}`);
    assert.equal(bytes.subarray(0, 4).toString("latin1"), magic, `${file} has the wrong file type`);
    assert.ok(sheet.includes(`url("fonts/${file}")`), `reticle.css does not link ${file}`);
  }
  for (const file of [...Object.keys(FONTS), ...LICENSES]) assert.ok(build.includes(`"${file}"`), `tools/build.mjs does not copy ${file}`);
  for (const file of LICENSES) assert.match(readFileSync(`src/shared/fonts/${file}`, "utf8"), /SIL OPEN FONT LICENSE Version 1\.1/, `${file} is not the OFL text`);
  assert.ok(build.includes('copyFile("src/shared/reticle.css"'), "tools/build.mjs does not copy reticle.css");
});

test("the sheet declares no color: every line and fill is a mix of the theme's roles", () => {
  assert.equal(sheet.match(/#[0-9a-fA-F]{3,8}\b/g), null);
  assert.equal(sheet.match(/\b(?:rgb|rgba|hsl|hsla|oklch|oklab|hwb)\(/g), null);
});

test("every rule is keyed on the look attribute, apart from the font declarations and the keyframes", () => {
  const outside = sheet.replace(/\/\*[\s\S]*?\*\//g, "").replace(/@font-face\s*\{[^}]*\}/g, "").replace(/@property[^{]*\{[^}]*\}/g, "").replace(/@media[^{]*\{/g, "");
  const selectors = [...outside.matchAll(/(^|\})\s*([^{}@]+)\{/g)].map((match) => match[2]!.trim());
  const unkeyed = selectors.filter((selector) => !selector.includes('[data-look="reticle"]') && !/^(\d+%(,\s*)?)+$/.test(selector) && selector !== "from");
  assert.deepEqual(unkeyed, []);
});

test("the user's font settings come before the bundled fonts in each stack", () => {
  assert.match(sheet, /--desertfox-font:[^;]*var\(--desertfox-font-family, "Jura"/);
  assert.match(sheet, /--reticle-font-label: var\(--desertfox-font-family-mono, "Share Tech Mono"/);
  assert.match(sheet, /--desertfox-font:[^;]*var\(--desertfox-font-scale, 1\)/);
});

test("the sheet adds no theme role", () => {
  const used = new Set([...sheet.matchAll(/var\(--desertfox-([a-z-]+)/g)].map((match) => match[1]!));
  const allowed = new Set(["primary", "bg-core", "bg-mantle", "fg-core", "font", "font-scale", "font-family", "font-family-mono", "mono"]);
  for (const name of used) assert.ok(allowed.has(name), `--desertfox-${name} is not a role or font variable the sheet may read`);
});

test("the help and new tab pages link the sheet after their own styles", () => {
  for (const page of ["src/help/home.html", "src/newtab/newtab.html"]) {
    const html = readFileSync(page, "utf8");
    assert.ok(html.indexOf('href="page_base.css"') < html.lastIndexOf("</style>"), `${page} links the base first`);
    assert.ok(html.lastIndexOf("</style>") < html.indexOf('href="reticle.css"'), `${page} does not link reticle.css after its styles`);
  }
});

test("the lock-on and the drawer glow play only when motion is allowed", () => {
  const plain = sheet.replace(/@media \(prefers-reduced-motion: no-preference\)[^{]*\{(?:[^{}]*\{[^}]*\})*[^}]*\}/g, "").replace(/@media \(max-width: 40rem\) and \(prefers-reduced-motion: no-preference\)\s*\{(?:[^{}]*\{[^}]*\})*[^}]*\}/g, "");
  assert.equal(plain.match(/\banimation:/g), null, "an animation rule sits outside a no-preference block");
  assert.equal(plain.match(/\btransition:/g), null, "a transition rule sits outside a no-preference block");
});
