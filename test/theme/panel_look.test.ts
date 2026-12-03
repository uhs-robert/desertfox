import assert from "node:assert/strict";
import { test } from "node:test";
import { STYLE as MODE_STYLE } from "../../src/content/mode_indicator.ts";
import { STYLE as TOAST_STYLE } from "../../src/content/toast.ts";
import { STYLE as HINTS_STYLE } from "../../src/content/hints/view.ts";
import { STYLE as WHICHKEY_STYLE } from "../../src/shared/whichkey/style.ts";
import { fade_in, PANEL_MONO } from "../../src/shared/panel_look.ts";
import { readFileSync } from "node:fs";

const ITEM_STYLE = /const STYLE = `([^`]*(?:\$\{[^}]*\}[^`]*)*)`/.exec(readFileSync(new URL("../../src/content/item/overlay.ts", import.meta.url), "utf8"))![0];
const PANELS = { MODE_STYLE, TOAST_STYLE, HINTS_STYLE, WHICHKEY_STYLE, ITEM_STYLE };

test("the which-key sheet repeats the shared monospace stack, because it imports nothing", () => {
  assert.ok(WHICHKEY_STYLE.includes(PANEL_MONO));
});

test("no panel loads a font, registers a property or sets the font of the page", () => {
  for (const [name, style] of Object.entries(PANELS)) assert.doesNotMatch(style, /@font-face|@property|registerProperty|url\(/, name);
});

test("a panel draws its colors from theme roles: a hex value only follows a role as its var() fallback", () => {
  for (const [name, style] of Object.entries(PANELS)) {
    const without_fallbacks = style.replace(/var\(--desertfox-[a-z-]+, #[0-9a-f]{3,8}\)/g, "var()");
    assert.doesNotMatch(without_fallbacks, /#[0-9a-f]{3,8}\b/i, name);
  }
});

test("the fade is an opacity keyframe under no-preference motion and nothing else", () => {
  for (const style of [WHICHKEY_STYLE, TOAST_STYLE]) {
    assert.match(style, /@keyframes desertfox-fade-in \{ from \{ opacity: 0; \} \}/);
    assert.match(style, /@media \(prefers-reduced-motion: no-preference\) \{ [^{]+ \{ animation: desertfox-fade-in 140ms ease-out; \} \}/);
  }
  assert.match(fade_in(".x"), /\.x \{ animation/);
  for (const style of [MODE_STYLE, HINTS_STYLE, ITEM_STYLE]) assert.doesNotMatch(style, /animation|transition/);
});

test("the which-key shapes keep their outline and carry the brackets", () => {
  assert.match(WHICHKEY_STYLE, /\.chamfer \{ clip-path: polygon\(/);
  assert.match(WHICHKEY_STYLE, /\.round, \.round \.body \{ border-radius/);
  assert.match(WHICHKEY_STYLE, /\.frame::before \{[^}]*border-radius: inherit;[^}]*mask:/);
});

test("the filled hint labels stay filled", () => {
  assert.match(HINTS_STYLE, /\.desertfox-hint \{[^}]*background: var\(--primary\)/);
});
