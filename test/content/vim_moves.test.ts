// The keys that a `vim.move` command stands for.

import assert from "node:assert/strict";
import { test } from "node:test";

Object.assign(globalThis, { window: {} });
const { move_keys } = await import("../../src/content/vim/main.ts");

test("big turns a word motion into its capital and leaves every other unit alone", () => {
  assert.deepEqual(move_keys({ unit: "word", direction: "forward", big: true }), ["W"]);
  assert.deepEqual(move_keys({ unit: "word", direction: "back", big: true }), ["B"]);
  assert.deepEqual(move_keys({ unit: "word_end", direction: "forward", big: true }), ["E"]);
  assert.deepEqual(move_keys({ unit: "word_end", direction: "back", big: true }), ["g", "E"]);
  assert.deepEqual(move_keys({ unit: "line", direction: "forward", big: true }), ["j"], "J would join lines");
  assert.deepEqual(move_keys({ unit: "line", direction: "back", big: true }), ["k"]);
  assert.deepEqual(move_keys({ unit: "char", direction: "forward", big: true }), ["l"]);
});

test("the pair unit is the percent key and the paragraph unit the brace keys", () => {
  assert.deepEqual(move_keys({ unit: "pair" }), ["%"]);
  assert.deepEqual(move_keys({ unit: "paragraph", direction: "forward" }), ["}"]);
  assert.deepEqual(move_keys({ unit: "paragraph", direction: "back" }), ["{"]);
});
