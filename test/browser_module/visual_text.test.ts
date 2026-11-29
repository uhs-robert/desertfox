// The visual feature's text window (browser_module/sources/visual_text.js): the page text as the motions read it, the way between its indexes and DOM boundaries, and the caret and visual conversions.
import assert from "node:assert/strict";
import { test } from "node:test";
import { el, text_document } from "./text_dom.ts";

type Point = { node: unknown; offset: number };
type TextWindow = { text: string; point_at(index: number): Point; index_at(node: unknown, offset: number): number | undefined };
type Cursor = { anchor: number; caret: number };
const VISUAL_TEXT = "../../browser_module/sources/visual_text.js";
const { text_window_of, caret_of_boundary, cursor_of_boundaries, boundaries_of_cursor, MAX_WINDOW_CHARS } = (await import(VISUAL_TEXT)) as {
  text_window_of(doc: unknown): TextWindow | undefined;
  caret_of_boundary(text: string, boundary: number): number;
  cursor_of_boundaries(text: string, anchor: number, focus: number): Cursor;
  boundaries_of_cursor(cursor: Cursor): { anchor: number; focus: number };
  MAX_WINDOW_CHARS: number;
};

function sample() {
  const body = el(
    "body",
    el("div", "  Hello, ", el("b", "big"), " world  "),
    "\n  ",
    el("div", { hidden: true }, "secret"),
    el("p", "foo-bar  baz"),
    el("pre", { white_space: "pre" }, "a\n\nb"),
    "x",
    el("br"),
    "y",
    el("script", "var z"),
  );
  return text_document(body);
}

test("the window reads the page as it shows: blanks collapse, hidden text and scripts stay out, and blocks, <br> and preformatted newlines end lines", () => {
  const { document } = sample();
  assert.equal(text_window_of(document)!.text, "Hello, big world\nfoo-bar baz\na\n\nb\nx\ny");
});

test("each index is a boundary in its text node, and a boundary maps back to the first character at or after it", () => {
  const { document, text_nodes } = sample();
  const window = text_window_of(document)!;
  const [hello, big, world] = text_nodes();
  assert.deepEqual(window.point_at(0), { node: hello, offset: 2 });
  assert.deepEqual(window.point_at(7), { node: big, offset: 0 });
  assert.equal(window.index_at(big, 0), 7);
  assert.equal(window.index_at(hello, 9), 7, "the end of one text node is the start of the next");
  assert.equal(window.index_at(hello, 0), 0, "a boundary before collapsed blanks takes the first character after them");
  // The line break after "world" sits right after its "d", so the boundary there is the line's end.
  assert.deepEqual(window.point_at(16), { node: world, offset: 6 });
  assert.equal(window.index_at(world, 6), 16);
  assert.equal(window.index_at(document.body, 0), 0, "an element boundary works too");
  assert.equal(window.index_at(document.body, document.body.childNodes.length), window.text.length, "the end of the page is past the last character");
  assert.deepEqual(window.point_at(window.text.length), { node: text_nodes().at(-2), offset: 1 }, "the end point is after the last character, not after the script");
});

test("a node the walker cannot reach gives no index, and a page with no text or too much gives no window", () => {
  const { document } = sample();
  const shadow_text = el("span", "in a shadow tree").childNodes[0];
  assert.equal(text_window_of(document)!.index_at(shadow_text, 0), undefined);
  assert.equal(text_window_of(text_document(el("body", "  ", el("div", { hidden: true }, "x"))).document), undefined);
  assert.equal(text_window_of(text_document(el("body", "y".repeat(MAX_WINDOW_CHARS + 1))).document), undefined);
  assert.ok(text_window_of(text_document(el("body", "y".repeat(MAX_WINDOW_CHARS))).document));
});

test("a caret boundary at a line's end is on the line's last character, and one past the text on its last character", () => {
  const text = "ab\n\ncd";
  assert.deepEqual([0, 1, 2, 3, 4, 6, 9].map((boundary) => caret_of_boundary(text, boundary)), [0, 1, 1, 3, 4, 5, 5]);
});

test("a visual selection takes both end characters, whichever way it runs", () => {
  const text = "abcdef";
  assert.deepEqual(cursor_of_boundaries(text, 1, 4), { anchor: 1, caret: 3 }, "a forward focus is after the caret's character");
  assert.deepEqual(cursor_of_boundaries(text, 4, 1), { anchor: 3, caret: 1 }, "a backward anchor is after the anchor's character");
  assert.deepEqual(cursor_of_boundaries(text, 2, 2), { anchor: 2, caret: 2 });
  assert.deepEqual(cursor_of_boundaries(text, 0, 9), { anchor: 0, caret: 5 });
  assert.deepEqual(boundaries_of_cursor({ anchor: 1, caret: 3 }), { anchor: 1, focus: 4 });
  assert.deepEqual(boundaries_of_cursor({ anchor: 3, caret: 1 }), { anchor: 4, focus: 1 });
  assert.deepEqual(boundaries_of_cursor({ anchor: 2, caret: 2 }), { anchor: 2, focus: 3 });
  for (const [anchor, focus] of [[1, 4], [4, 1], [0, 6], [5, 2]] as const) {
    const ends = boundaries_of_cursor(cursor_of_boundaries(text, anchor, focus));
    assert.deepEqual([ends.anchor, ends.focus], [anchor, focus], `${anchor} ${focus} round trip`);
  }
});

test("hidden visibility leaves text out unless a child shows again, a display: contents wrapper keeps its text, and a block of only <br> keeps its empty line", () => {
  const body = el("body", el("p", "one ", el("span", { visibility: "hidden" }, "secret ", el("b", { visibility: "visible" }, "shown ")), el("span", { display: "contents" }, "two"), " three"), el("div", el("br")), el("p", "four", el("br")), el("p", "five"));
  assert.equal(text_window_of(text_document(body).document)!.text, "one shown two three\n\nfour\nfive");
});

test("a <br>'s line break is the boundary before the <br> in its parent", () => {
  const body = el("body", el("p", "ab", el("br"), "cd"));
  const { document, text_nodes } = text_document(body);
  const window = text_window_of(document)!;
  const p = body.childNodes[0] as ReturnType<typeof el>;
  assert.equal(window.text, "ab\ncd");
  assert.deepEqual(window.point_at(2), { node: p, offset: 1 });
  assert.equal(window.index_at(p, 1), 2, "the boundary before the <br> is its line break");
  assert.equal(window.index_at(p, 2), 3, "the boundary after it is the next line's start");
  assert.equal(window.index_at(text_nodes()[0], 2), 2);
});

test("one text node over the read budget is never scanned, even when its blanks would collapse under the cap", () => {
  assert.equal(text_window_of(text_document(el("body", "a" + " ".repeat(2 * MAX_WINDOW_CHARS))).document), undefined);
  assert.ok(text_window_of(text_document(el("body", "a" + " ".repeat(MAX_WINDOW_CHARS))).document));
});
