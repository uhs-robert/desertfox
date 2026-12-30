// The scroll rule sits in two module files that cannot import each other. This keeps the copies equal and checks the rule.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const FILES = ["desertfox-tabs-scroll.js", "desertfox-print-dialog.js"];

function copy_of_rule(name: string) {
  const source = readFileSync(new URL(`../../browser_module/${name}`, import.meta.url), "utf8");
  const found = /^( *)function scroll_behavior\(box, repeat\) \{\n[\s\S]*?\n\1\}$/m.exec(source);
  assert.ok(found, `${name} has no scroll_behavior`);
  return found[0].replace(/^ {4}/gm, "");
}

const make_rule = (name: string) => new Function(`${copy_of_rule(name)}\nreturn scroll_behavior;`)() as (box: unknown, repeat: boolean) => string;
const box_in = (window: unknown) => ({ ownerDocument: { defaultView: window } });
const window_with = (reduce: boolean) => ({ matchMedia: (query: string) => ({ matches: query === "(prefers-reduced-motion: reduce)" && reduce }) });

test("the two copies of scroll_behavior are the same text", () => {
  assert.equal(copy_of_rule(FILES[0]!), copy_of_rule(FILES[1]!));
});

for (const name of FILES) {
  test(`${name}: smooth only for a first press with motion allowed`, () => {
    const rule = make_rule(name);
    assert.equal(rule(box_in(window_with(false)), false), "smooth");
    assert.equal(rule(box_in(window_with(false)), true), "instant");
    assert.equal(rule(box_in(window_with(true)), false), "instant");
    assert.equal(rule(box_in(window_with(true)), true), "instant");
  });

  test(`${name}: the query comes from the box's window, and a failed read stays smooth`, () => {
    const rule = make_rule(name);
    assert.equal(rule(box_in(null), false), "smooth");
  });
}
