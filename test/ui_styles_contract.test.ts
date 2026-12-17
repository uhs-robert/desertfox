import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { css_limit_breaches } from "../src/background/css_limits.ts";
import { CMDLINE_STYLE } from "../src/cmdline/style.ts";
import { STYLE as MODE_STRUCTURE } from "../src/content/mode_indicator.ts";
import { STYLE as TOAST_STRUCTURE } from "../src/content/toast.ts";
import { STYLE as HINTS_STRUCTURE } from "../src/content/hints/view.ts";
import { STYLE as WHICHKEY_STRUCTURE } from "../src/shared/whichkey/style.ts";
import { UI_STYLE_NAMES } from "../src/shared/ui_style_names.ts";
import { ROLES } from "../src/shared/theme/roles.ts";
import { token_name } from "../src/shared/theme/tokens.ts";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

// The class names a ui style file may style: the panels' roots, their parts and the item box. `panels.css` targets nothing else.
const PANEL_CLASSES = new Set([
  "desertfox-toast", "error", "warning", "info", "success",
  "desertfox-mode",
  "desertfox-hints", "desertfox-hint", "desertfox-hint-text", "desertfox-hint-keys", "desertfox-hint-message",
  "desertfox-whichkey", "bar", "title", "chip", "frame", "square", "round", "chamfer", "body", "rows", "row", "group", "muted", "current", "divider", "key-slot", "key", "arrow", "label", "footer", "repeat",
  "desertfox-item-box", "desertfox-item-selected",
]);
const MODES = ["normal", "vim", "vim_insert", "vim_visual", "vim_visual_line", "vim_visual_block", "vim_replace", "insert", "ignore", "caret", "media", "item", "item_visual", "visual", "visual_line", "site"];

const folders = readdirSync(new URL("../src/ui_styles/", import.meta.url), { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
const classes_in = (css: string) => new Set([...css.replace(/\/\*[\s\S]*?\*\//g, "").replace(/url\([^)]*\)/g, "").matchAll(/\.(-?[a-z_][\w-]*)/gi)].map((match) => match[1]!).filter((name) => !/^\d/.test(name)));

// The selector of every style rule in a sheet, with the rules inside `@media` read as their own and `@keyframes` steps left out.
function rule_selectors(css: string): string[] {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const selectors: string[] = [];
  const walk = (from: number, to: number) => {
    let at = from;
    while (at < to) {
      const open = text.indexOf("{", at);
      if (open < 0 || open >= to) break;
      const prelude = text.slice(at, open).trim();
      let depth = 1;
      let close = open + 1;
      while (depth > 0 && close < text.length) depth += text[close++] === "{" ? 1 : text[close - 1] === "}" ? -1 : 0;
      assert.equal(depth, 0, `unmatched brace after "${prelude}"`);
      if (prelude.startsWith("@media")) walk(open + 1, close - 1);
      else if (!prelude.startsWith("@")) selectors.push(prelude);
      at = close;
    }
  };
  walk(0, text.length);
  return selectors;
}

// The arms of a selector list, split at the commas outside brackets.
function selector_arms(selector: string): string[] {
  const arms: string[] = [];
  let depth = 0;
  let start = 0;
  for (let at = 0; at < selector.length; at++) {
    if (selector[at] === "(" || selector[at] === "[") depth++;
    else if (selector[at] === ")" || selector[at] === "]") depth--;
    else if (selector[at] === "," && depth === 0) (arms.push(selector.slice(start, at).trim()), (start = at + 1));
  }
  return [...arms, selector.slice(start).trim()];
}

// The command line classes the page sets: every `desertfox-cmdline-*` name in the cmdline sources, plus the page's root.
function cmdline_classes(): Set<string> {
  // The status widget states are joined onto the class in `page.ts`, so no source holds the full names.
  const names = new Set<string>(["desertfox-cmdline", "desertfox-cmdline-status-ok", "desertfox-cmdline-status-warn"]);
  for (const file of readdirSync(new URL("../src/cmdline/", import.meta.url)).filter((name) => name.endsWith(".ts") || name.endsWith(".html"))) {
    for (const match of read(`src/cmdline/${file}`).matchAll(/desertfox-cmdline-[a-z-]+/g)) names.add(match[0].replace(/-$/, ""));
  }
  for (const match of CMDLINE_STYLE.matchAll(/desertfox-cmdline-[a-z-]+/g)) names.add(match[0]);
  return names;
}

test("every style folder holds the same files, and a pages layer only where the name table says so", () => {
  assert.deepEqual([...folders].sort(), [...UI_STYLE_NAMES].sort());
  for (const name of folders) {
    const files = readdirSync(new URL(`../src/ui_styles/${name}/`, import.meta.url)).filter((file) => file.endsWith(".css"));
    for (const required of ["panels.css", "cmdline.css"]) assert.ok(files.includes(required), `${name}/${required}`);
  }
});

for (const name of folders) {
  const panels_path = `src/ui_styles/${name}/panels.css`;
  if (!existsSync(new URL(`../${panels_path}`, import.meta.url))) continue;

  test(`${name}/panels.css styles only the classes of the contract`, () => {
    const unknown = [...classes_in(read(panels_path))].filter((cls) => !PANEL_CLASSES.has(cls));
    assert.deepEqual(unknown, []);
    for (const mode of [...read(panels_path).matchAll(/data-mode="([a-z_]+)"/g)].map((match) => match[1]!)) assert.ok(MODES.includes(mode), mode);
  });

  test(`${name}/panels.css declares no theme role token, because a declaration there would shadow the theme`, () => {
    const css = read(panels_path);
    for (const role of ROLES) assert.doesNotMatch(css, new RegExp(`${token_name(role)}\\s*:`), role);
    assert.doesNotMatch(css, /--desertfox-(font[a-z-]*|radius)\s*:/);
  });

  test(`${name}/panels.css scopes every arm of every selector with :where, so the surface class adds no weight`, () => {
    for (const selector of rule_selectors(read(panels_path))) for (const arm of selector_arms(selector)) assert.match(arm, /^:where\(/, `${arm} in ${selector}`);
  });

  test(`${name}/panels.css and cmdline.css pass the css limits (no @import, no remote url())`, () => {
    assert.deepEqual(css_limit_breaches({ "style.css": read(panels_path) }), []);
    // The one file a style may load is its own font, by a relative path in the folder `fonts/`. Everything else must pass the user CSS limits.
    const cmdline = read(`src/ui_styles/${name}/cmdline.css`);
    // Every url() of a font block, whatever its quoting, so a remote address in a block cannot hide there.
    const font_urls = [...cmdline.matchAll(/@font-face[^}]*\}/g)].flatMap((block) => [...block[0].matchAll(/url\(\s*(["']?)([^)"']*)\1\s*\)/g)].map((match) => match[2]!));
    for (const url of font_urls) assert.match(url, /^fonts\/[\w-]+\.(ttf|woff2)$/, url);
    assert.deepEqual(css_limit_breaches({ "style.css": cmdline.replace(/@font-face[^}]*\}/g, "") }), []);
  });

  test(`${name}/cmdline.css styles only classes the command line page sets`, () => {
    const known = cmdline_classes();
    const unknown = [...classes_in(read(`src/ui_styles/${name}/cmdline.css`))].filter((cls) => !known.has(cls) && !/^desertfox-cmdline/.test(cls));
    assert.deepEqual(unknown, []);
    assert.deepEqual([...classes_in(read(`src/ui_styles/${name}/cmdline.css`))].filter((cls) => /^desertfox-cmdline/.test(cls) && !known.has(cls)), []);
  });

  test(`${name}/cmdline.css sets no layout of the page or the panel, which the place owns (ui_style_placement.ts)`, () => {
    assert.deepEqual(place_breaches(read(`src/ui_styles/${name}/cmdline.css`)), []);
  });
}

// The layout of the command line page and its panel that `src/cmdline/style.ts` keys on the place. A style that set one would undo a place.
const PLACE_PROPERTY = /(?<![-\w])(position|inset|top|bottom|left|right|display|flex-direction|justify-content|order|width|max-width|height|max-height|margin|transform|translate|animation)\s*:/g;
// A rule on the page itself (html, body) or on the panel root, not on a part inside it.
const PAGE_OR_PANEL = /(^|[\s>+~])(html|body)([.:[\s]|$)|\.desertfox-cmdline$|\.desertfox-cmdline[:[]/;

// Each `selector { property }` that sets a place property on the page or the panel. Font and keyframe blocks hold no rule.
function place_breaches(sheet: string): string[] {
  const css = sheet.replace(/\/\*[\s\S]*?\*\//g, "").replace(/@(font-face|keyframes)[^{]*\{([^{}]*|\{[^{}]*\})*\}/g, "");
  return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].flatMap(([, selector, body]) =>
    selector_arms(selector!.trim())
      .filter((arm) => PAGE_OR_PANEL.test(arm))
      .flatMap((arm) => [...body!.matchAll(PLACE_PROPERTY)].map((match) => `${arm} { ${match[1]} }`)),
  );
}

// A structure sheet draws no look: a look rule there would not follow the chosen style.
const LOOK_PROPERTY = /(?<![-\w])(color|background|border|box-shadow|text-shadow|font|font-weight|font-style|font-size|font-family|text-transform|letter-spacing|opacity)\s*:/;
for (const [surface, structure] of Object.entries({ toast: TOAST_STRUCTURE, mode: MODE_STRUCTURE, hints: HINTS_STRUCTURE, whichkey: WHICHKEY_STRUCTURE })) {
  test(`the ${surface} structure sheet sets no color, line or font`, () => {
    assert.doesNotMatch(structure, LOOK_PROPERTY);
  });
}

test("the structure sheets keep the which_key_border shapes, because the setting and the clip are computed in code", () => {
  assert.match(WHICHKEY_STRUCTURE, /\.round, \.round \.body \{ border-radius:/);
  assert.match(WHICHKEY_STRUCTURE, /\.chamfer \{ clip-path: polygon\(/);
});

test("the Reticle command line draws no line between list rows", () => {
  const css = read("src/ui_styles/reticle/cmdline.css");
  assert.doesNotMatch(css, /\.desertfox-cmdline-item\s*\{/);
  assert.doesNotMatch(css, /inset 0 -1px/);
});

test("the place check catches a style that moves the panel or the page", () => {
  assert.deepEqual(place_breaches(".desertfox-cmdline { flex-direction: column; border-top: 1px solid; }"), [".desertfox-cmdline { flex-direction }"]);
  assert.deepEqual(place_breaches('body[data-placement="top"] { justify-content: end; }'), ['body[data-placement="top"] { justify-content }']);
  assert.deepEqual(place_breaches(".desertfox-cmdline-row { display: flex; } .desertfox-cmdline { --x: 1; border-top-width: 2px; }"), []);
});

test("the contract's own scans see an unwrapped arm of a selector list and an unclosed block", () => {
  assert.deepEqual(selector_arms(":where(.a, .b) .c, .d.e"), [":where(.a, .b) .c", ".d.e"]);
  assert.throws(() => rule_selectors(":where(.desertfox-toast) { color: red;"), /unmatched brace/);
});
