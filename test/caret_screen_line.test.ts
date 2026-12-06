import assert from "node:assert/strict";
import { test } from "node:test";
import { crosses_frame_or_block_host, free_band, line_target, screen_line_target } from "../src/content/caret/screen_line.ts";
import type { TextModel, TextTree, TreeRun } from "../src/content/caret/text_model.ts";

type FakeDocument = { nodeType: 9; defaultView: { getComputedStyle: (host: unknown) => { display: string } } };

const view = { getComputedStyle: (host: unknown) => ({ display: (host as { display: string }).display }) };
const document_of = (): FakeDocument => ({ nodeType: 9, defaultView: view });
const shadow_in = (owner: FakeDocument, display: string) => ({ nodeType: 11, ownerDocument: owner, host: { display, ownerDocument: owner } });
const run_in = (tree: unknown): TreeRun => ({ tree: tree as TextTree, from: 0, to: 1 });

test("a run in one tree never needs the model's line", () => {
  const page = document_of();
  assert.equal(crosses_frame_or_block_host([run_in(page)]), false);
  assert.equal(crosses_frame_or_block_host([run_in(shadow_in(page, "block"))]), false);
});

test("an inline shadow host on the page's own document keeps Selection.modify's answer", () => {
  const page = document_of();
  assert.equal(crosses_frame_or_block_host([run_in(page), run_in(shadow_in(page, "inline")), run_in(page)]), false);
  assert.equal(crosses_frame_or_block_host([run_in(page), run_in(shadow_in(page, "inline-block"))]), false);
});

test("a block shadow host, on either side of the step, falls back to the model's line", () => {
  const page = document_of();
  assert.equal(crosses_frame_or_block_host([run_in(page), run_in(shadow_in(page, "block"))]), true);
  assert.equal(crosses_frame_or_block_host([run_in(shadow_in(page, "flex")), run_in(page)]), true);
});

test("a frame's document falls back to the model's line, and so does a shadow root in it", () => {
  const page = document_of();
  const frame = document_of();
  assert.equal(crosses_frame_or_block_host([run_in(page), run_in(frame)]), true);
  assert.equal(crosses_frame_or_block_host([run_in(shadow_in(page, "inline")), run_in(shadow_in(frame, "inline"))]), true);
});

// A model of three lines of 4 characters. Index 0..4 sit on the first row and the rest on the second.
function model_with(runs: TreeRun[]): TextModel {
  const box_of = (index: number) => ({ x: 0, y: index < 5 ? 0 : 20, left: 0, top: index < 5 ? 0 : 20, width: 5, height: 10 });
  return {
    text: "aaaa\nbbbb\ncccc",
    tree_runs_: () => runs,
    point_at_: (index: number) => {
      const owner = { defaultView: { frameElement: null }, createRange: () => ({ setStart() {}, setEnd() {}, getBoundingClientRect: () => box_of(index) }) };
      return { node: { nodeType: 3, length: 14, ownerDocument: owner }, offset: index };
    },
  } as unknown as TextModel;
}

test("line_target takes the model line only when the step crossed a frame or a block host", () => {
  const page = document_of();
  Object.assign(globalThis, { Node: { TEXT_NODE: 3 }, document: page, DOMRect: class { x = 0; y = 0; width = 0; height = 0; constructor(x: number, y: number, width: number, height: number) { Object.assign(this, { x, y, width, height }); } } });
  assert.equal(line_target(model_with([run_in(page)]), 2, 7, "forward"), 7);
  assert.equal(line_target(model_with([run_in(page), run_in(shadow_in(page, "inline"))]), 2, 7, "forward"), 7);
  assert.equal(line_target(model_with([run_in(page), run_in(shadow_in(page, "block"))]), 2, 7, "forward"), 5);
});

// One text node, offset equal to model index, whose selection's lineboundary move goes to the start of the offset's line.
function line_first_model(text: string): TextModel {
  const selection = { focusNode: null as unknown, focusOffset: 0, collapse(node: unknown, offset: number) {
    Object.assign(this, { focusNode: node, focusOffset: offset });
  }, modify() {
    this.focusOffset = text.lastIndexOf("\n", this.focusOffset - 1) + 1;
  } };
  const node = { nodeType: 3, ownerDocument: { getSelection: () => selection } };
  return { text, point_at_: (index: number) => ({ node, offset: index }), index_of_: (_node: unknown, offset: number) => offset } as unknown as TextModel;
}

test("^ skips the tabs and spaces of an indent, and stops at the line break of a blank line", () => {
  assert.equal(screen_line_target(line_first_model("x\n\t foo"), 6, { unit: "line_first", direction: "back" }).index, 4);
  assert.equal(screen_line_target(line_first_model("x\n\t\t\nbar"), 3, { unit: "line_first", direction: "back" }).index, 4);
});

test("a match goes into the larger free band beside the line, at each of its places", () => {
  // A window 800px tall.
  assert.deepEqual(free_band(800, undefined), { top: 0, bottom: 800 });
  // At the bottom with the list open, the band above is what is left.
  assert.deepEqual(free_band(800, { top: 420, bottom: 800 }), { top: 0, bottom: 420 });
  // At the top, the band below.
  assert.deepEqual(free_band(800, { top: 0, bottom: 56 }), { top: 56, bottom: 800 });
  // A card in the middle with room below it, and one whose list leaves more room above.
  assert.deepEqual(free_band(800, { top: 160, bottom: 216 }), { top: 216, bottom: 800 });
  assert.deepEqual(free_band(800, { top: 160, bottom: 700 }), { top: 0, bottom: 160 });
});

test("a match that already sits clear of the line stays in its band, and only one under the line or off screen goes to the larger band", () => {
  const card = { top: 160, bottom: 216 };
  // Visible above the card: no scroll down below it.
  assert.deepEqual(free_band(800, card, { top: 40, bottom: 60 }), { top: 0, bottom: 160 });
  // Visible below the card stays there too.
  assert.deepEqual(free_band(800, card, { top: 600, bottom: 620 }), { top: 216, bottom: 800 });
  // Under the card, or above the window, it goes to the larger band.
  assert.deepEqual(free_band(800, card, { top: 170, bottom: 190 }), { top: 216, bottom: 800 });
  assert.deepEqual(free_band(800, card, { top: -300, bottom: -280 }), { top: 216, bottom: 800 });
});
