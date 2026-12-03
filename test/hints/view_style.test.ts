import assert from "node:assert/strict";
import { test } from "node:test";
import { NEOVIM_PANELS as STYLE } from "../support/ui_style_files.ts";

const rule_of = (selector: string, child = "") => STYLE.match(new RegExp(`^:where\\(${selector.replace(/\./g, "\\.")}\\)${child} \\{([^}]*)\\}`, "m"))![1]!;

test("hint labels take every color from the theme variables, as the which-key panel does", () => {
  const label = rule_of(".desertfox-hint");
  assert.match(label, /background: var\(--primary\)/);
  assert.match(label, /color: var\(--label-text\)/);
  assert.match(label, /border: 1px solid var\(--primary\)/);
  assert.match(rule_of(".desertfox-hint", " b"), /opacity: \.6/);
  assert.match(STYLE, /--primary: var\(--desertfox-primary, #7fa3c9\)/);
  assert.match(STYLE, /--label-text: var\(--desertfox-bg-core, #0c0e13\)/);
});

test("a hint label rule holds no hard-coded color", () => {
  const label_rules = rule_of(".desertfox-hint") + rule_of(".desertfox-hint", " b");
  assert.doesNotMatch(label_rules.replace(/box-shadow:[^;]*;?/, "").replace(/var\([^)]*\)/g, ""), /#[0-9a-f]{3,8}\b/i);
});

test("the labels declare no theme variable, so a value set on the page or host reaches them", () => {
  assert.doesNotMatch(STYLE, /--desertfox-[a-z]+\s*:/);
});
