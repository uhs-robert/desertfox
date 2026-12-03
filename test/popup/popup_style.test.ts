import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const html = readFileSync("src/popup/popup.html", "utf8");
const sheet = readFileSync("src/ui_styles/reticle/pages.css", "utf8");
const style = html.slice(html.indexOf("<style>"), html.indexOf("</style>"));

test("the popup links the shared sheets around its own styles", () => {
  assert.ok(html.indexOf('href="page_base.css"') < html.indexOf("<style>"), "the base comes first, so the theme sheet that main.ts appends wins");
  assert.ok(html.indexOf("</style>") < html.indexOf('href="ui_styles/reticle/pages.css"'), "the Reticle sheet comes last, so its brackets follow the popup styles");
});

test("the popup declares no color of its own: every color is a theme role or a Reticle token", () => {
  assert.equal(style.match(/#[0-9a-fA-F]{3,8}\b/g), null);
  assert.equal(style.match(/\b(?:rgb|rgba|hsl|hsla)\(/g), null);
});

test("the popup takes its corners from --desertfox-radius with a square fallback and declares no radius itself", () => {
  assert.doesNotMatch(style, /--desertfox-radius:/);
  assert.equal(style.match(/border-radius: (?!var\(--desertfox-radius, 0\)|50%)[^;]+;/g), null);
});

test("the card is a Reticle box in the Reticle sheet, inside :where() so a rule of one class wins", () => {
  assert.match(sheet, /:where\([^)]*\.desertfox-popup-card\)\s*\{/);
  assert.match(sheet, /:where\([^)]*\.desertfox-popup-card\)::after\s*\{/);
  assert.doesNotMatch(style, /\.desertfox-popup-card[^{]*\{[^}]*(?:border|background):/, "a border or background here would beat the box rule");
});

test("the label font and the body font keep the user's font settings first", () => {
  assert.match(style, /var\(--desertfox-font-family, "Jura", system-ui, sans-serif\)/);
  assert.match(style, /font-family: var\(--reticle-font-label\)/);
});
