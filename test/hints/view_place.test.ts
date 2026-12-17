import assert from "node:assert/strict";
import { test } from "node:test";
import { filter_label, place_label, top_page_position } from "../../src/content/hints/view.ts";

const fake_style = () => ({ display: "", visibility: "", left: "", top: "" });

test("a reposition keeps a label hidden that the typed prefix filtered out", () => {
  const style = fake_style();
  place_label(style, { left: 10, top: 20 });
  filter_label(style, false);
  place_label(style, { left: 15, top: 25 });
  assert.equal(style.display, "none");
  assert.equal(style.left, "15px");
});

test("typing does not reveal a label that has no box", () => {
  const style = fake_style();
  place_label(style, undefined);
  filter_label(style, true);
  assert.equal(style.visibility, "hidden");
});

test("a boxless label shows again when a later reposition finds a box", () => {
  const style = fake_style();
  place_label(style, undefined);
  place_label(style, { left: 5, top: 6 });
  assert.equal(style.visibility, "");
  assert.equal(style.top, "6px");
});

test("the label of a code editor's hidden input sits on the box of the editor", () => {
  const box_of_size = (left: number, top: number, width: number, height: number) => ({ getBoundingClientRect: () => ({ left, top, width, height, right: left + width, bottom: top + height }), getClientRects: () => [] as unknown[], children: [] as unknown[] });
  const input = box_of_size(0, 0, 0, 0);
  const root = box_of_size(30, 40, 400, 100);
  const position = top_page_position({ element: input as unknown as Element, box_: root as unknown as Element, frames: [] });
  assert.deepEqual(position, { left: 30, top: 40 });
});
