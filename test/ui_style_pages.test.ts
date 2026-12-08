import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { cmdline_style_folder, FALLBACK_UI_STYLE, pages_style_folder, DEFAULT_UI_STYLE, UI_STYLE_NAMES, UI_STYLES_WITH_PAGES } from "../src/shared/ui_style_names.ts";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("a style with a pages layer links its own, and any other name links the Reticle layer", () => {
  for (const name of UI_STYLES_WITH_PAGES) assert.equal(pages_style_folder(name), name);
  for (const name of ["quickshell", "../reticle", "", undefined, 4, null]) assert.equal(pages_style_folder(name), "reticle", String(name));
});

test("a missing or unknown style name falls back to the default style for the command line and the pages alike", () => {
  assert.equal(FALLBACK_UI_STYLE, DEFAULT_UI_STYLE);
  for (const name of ["quickshell", "../reticle", "", undefined, 4, null]) {
    assert.equal(cmdline_style_folder(name), FALLBACK_UI_STYLE, String(name));
    assert.equal(pages_style_folder(name), FALLBACK_UI_STYLE, String(name));
  }
});

test("every built-in style has a pages layer today, so the fallback serves only a style that is added without one", () => {
  assert.deepEqual([...UI_STYLES_WITH_PAGES].sort(), [...UI_STYLE_NAMES].sort());
});

test("Home, New Tab, Commands and Settings follow the chosen pages layer before the theme sheet", () => {
  for (const file of ["src/help/main.ts", "src/newtab/main.ts"]) assert.match(read(file), /follow_ui_style_pages\(follow_theme\(/, file);
});

test("the new tab page marks again after a look switch and after each redraw that follows one, timed from the start of the draw", () => {
  const main = read("src/newtab/main.ts");
  assert.match(main, /follow_ui_style_pages\(follow_theme\([^)]*\), \(\) => remark_lock_on\(/);
  assert.match(main, /const started_at = Date\.now\(\);/);
  assert.match(main, /if \(first\) mark_lock_on_once\([^)]*\);\s*else remark_after_redraw\([^)]*, started_at\);/);
});

test("the toolbar popup links the Reticle layer itself and never follows the chosen style", () => {
  assert.match(read("src/popup/popup.html"), /<link rel="stylesheet" href="ui_styles\/reticle\/pages\.css">/);
  assert.doesNotMatch(read("src/popup/main.ts"), /follow_ui_style/);
});

test("the neovim pages layer holds no Reticle token", () => {
  const css = read("src/ui_styles/neovim/pages.css");
  assert.doesNotMatch(css, /--reticle-|@font-face|@property/);
});

const LOOKS = ["reticle", "neovim", "terminal", "modern"];
const keyframe_names = (css: string) => [...css.matchAll(/@keyframes ([\w-]+)/g)].map((match) => match[1]!);

test("each look plays its intro only when motion is allowed, and a marked box holds its first frame only before it starts", () => {
  const no_preference = /@media [^{]*prefers-reduced-motion: no-preference[^{]*\{(?:[^{}]*\{[^}]*\})*[^}]*\}/g;
  for (const look of LOOKS) {
    const css = read(`src/ui_styles/${look}/pages.css`);
    const plain = css.replace(no_preference, "").replace(/@keyframes [\w-]+ \{(?:[^{}]*\{[^}]*\})*[^}]*\}/g, "");
    assert.equal(plain.match(/\banimation:/g), null, `${look} has an animation rule outside a no-preference block`);
    for (const rule of css.match(/[^{}]*\{[^{}]*\banimation:[^{}]*\}/g) ?? []) {
      if (!/\[data-lock-on\]/.test(rule) || /animation: none|::after/.test(rule)) continue;
      assert.match(rule, /\b(backwards|both)\b/, `${look}: an intro animation without backwards fill: ${rule.trim()}`);
    }
  }
});

test("every look names its own keyframes, so a switch of look restarts the intro", () => {
  const seen = new Map<string, string>();
  for (const look of LOOKS) {
    const names = keyframe_names(read(`src/ui_styles/${look}/pages.css`));
    assert.ok(names.length > 0, look);
    for (const name of names) {
      assert.equal(seen.get(name), undefined, `${name} is in ${seen.get(name)} and ${look}`);
      seen.set(name, look);
      assert.ok(name.startsWith(`${look}-`), `${name} does not carry the ${look} prefix`);
    }
  }
});

test("the terminal caret blinks three times and stops", () => {
  assert.match(read("src/ui_styles/terminal/pages.css"), /::after \{ animation: terminal-intro-caret [^;]* 3;/);
});

test("the Commands cards carry the group number the neovim layer colors by", () => {
  assert.match(read("src/help/commands_view.ts"), /setAttribute\("data-accent"/);
  assert.match(read("src/ui_styles/neovim/pages.css"), /\[data-accent="4"\]/);
});
