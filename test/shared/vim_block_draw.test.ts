// The shared draw of a block: the caret's row as the native selection, the rest through the host's painter.

import assert from "node:assert/strict";
import { test } from "node:test";
import { draw_block } from "../../src/shared/vim_edit/block_draw.ts";
import type { BlockRows } from "../../src/shared/vim_edit/block_draw.ts";

function draw(text: string, anchor: number, caret: number) {
  const selections: [number, number][] = [];
  const painted: BlockRows[] = [];
  draw_block({ value: text, setSelectionRange: (start, end) => selections.push([start, end]) }, { anchor, caret, want: undefined }, (rows) => painted.push(rows));
  return { selections, painted };
}

test("the caret's row becomes the native selection and the painter gets every row's part once", () => {
  const { selections, painted } = draw("abcd\nabcd\nabcd", 1, 7);
  assert.deepEqual(selections, [[6, 8]]);
  assert.equal(painted.length, 1);
  assert.deepEqual(painted[0], { first_row: 0, caret_row: 1, parts: [[1, 3], [6, 8]] });
});

test("a row that ends before the block has no part, and a block of one row still calls the painter so it can clear", () => {
  const short = draw("abcdef\na\nabcdef", 3, 13);
  assert.deepEqual(short.painted[0]?.parts, [[3, 5], undefined, [12, 14]]);
  const one = draw("abcd", 1, 2);
  assert.deepEqual(one.selections, [[1, 3]]);
  assert.equal(one.painted[0]?.parts.length, 1);
});

test("a block of 2,000 rows is one painter call with a part for every row, and the caret row is the only native selection", () => {
  const text = Array.from({ length: 2000 }, () => "abcdef").join("\n");
  const selections: [number, number][] = [];
  const painted: BlockRows[] = [];
  draw_block({ value: text, setSelectionRange: (start, end) => selections.push([start, end]) }, { anchor: 1, caret: 1999 * 7 + 3, want: undefined }, (rows) => painted.push(rows));
  assert.equal(painted.length, 1);
  assert.deepEqual(selections, [[1999 * 7 + 1, 1999 * 7 + 4]]);
  assert.equal(painted[0]?.parts.length, 2000);
  assert.deepEqual(painted[0]?.parts[1500], [1500 * 7 + 1, 1500 * 7 + 4]);
});
