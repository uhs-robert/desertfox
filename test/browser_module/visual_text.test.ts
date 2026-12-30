// The visual feature's text window (browser_module/sources/visual_text.js): the page text as the motions read it, the way between its indexes and DOM boundaries, and the caret and visual conversions.
import assert from "node:assert/strict";
import { test } from "node:test";
import { comment, el, text_document } from "./text_dom.ts";

type Point = { node: unknown; offset: number };
type TextWindow = { text: string; point_at(index: number): Point; index_at(node: unknown, offset: number): number | undefined; rank_at(node: unknown, offset: number): number | undefined; cuts_line_at(index: number): boolean; goes_on(direction: string): boolean };
type Cursor = { anchor: number; caret: number };
const VISUAL_TEXT = "../../browser_module/sources/visual_text.js";
const { text_window_of, caret_of_boundary, cursor_of_boundaries, boundaries_of_cursor, text_window_around, MAX_WINDOW_CHARS, WINDOW_REACH } = (await import(VISUAL_TEXT)) as {
  text_window_of(doc: unknown): TextWindow | undefined;
  text_window_around(doc: unknown, node: unknown, offset: number): TextWindow | undefined;
  caret_of_boundary(text: string, boundary: number): number;
  cursor_of_boundaries(text: string, anchor: number, focus: number): Cursor;
  boundaries_of_cursor(text: string, cursor: Cursor): { anchor: number; focus: number };
  MAX_WINDOW_CHARS: number;
  WINDOW_REACH: number;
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
  assert.deepEqual(boundaries_of_cursor(text, { anchor: 1, caret: 3 }), { anchor: 1, focus: 4 });
  assert.deepEqual(boundaries_of_cursor(text, { anchor: 3, caret: 1 }), { anchor: 4, focus: 1 });
  assert.deepEqual(boundaries_of_cursor(text, { anchor: 2, caret: 2 }), { anchor: 2, focus: 3 });
  for (const [anchor, focus] of [[1, 4], [4, 1], [0, 6], [5, 2]] as const) {
    const ends = boundaries_of_cursor(text, cursor_of_boundaries(text, anchor, focus));
    assert.deepEqual([ends.anchor, ends.focus], [anchor, focus], `${anchor} ${focus} round trip`);
  }
});

test("a visual selection takes a whole emoji or a base with its marks at either end", () => {
  const text = "a \u{1F600} e\u0301x";
  assert.deepEqual(boundaries_of_cursor(text, { anchor: 0, caret: 2 }), { anchor: 0, focus: 4 });
  assert.deepEqual(boundaries_of_cursor(text, { anchor: 2, caret: 0 }), { anchor: 4, focus: 0 });
  assert.deepEqual(boundaries_of_cursor(text, { anchor: 5, caret: 5 }), { anchor: 5, focus: 7 });
  assert.deepEqual(cursor_of_boundaries(text, 0, 4), { anchor: 0, caret: 2 });
  assert.deepEqual(cursor_of_boundaries(text, 4, 0), { anchor: 2, caret: 0 });
  assert.deepEqual(cursor_of_boundaries(text, 5, 7), { anchor: 5, caret: 5 });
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

// ---- The part of a long page around a boundary.

const row_text = (index: number) => `row ${String(index).padStart(5, "0")} holds some, words.`;
// 8,000 rows of 28 characters, over the cap.
const long_page = (row_props: Record<string, unknown> = {}) => text_document(el("body", ...Array.from({ length: 8000 }, (_, index) => el("p", row_props, row_text(index)))));

test("a part of a long page holds whole lines around the boundary, and tells a boundary before or after it from one inside", () => {
  const { document, text_nodes } = long_page();
  assert.equal(text_window_of(document), undefined, "the page is over the cap");
  const rows = text_nodes();
  const part = text_window_around(document, rows[4000], 6)!;
  const lines = part.text.split("\n");
  assert.ok(part.text.length > WINDOW_REACH && part.text.length <= 2 * WINDOW_REACH, `${part.text.length} characters`);
  const first = Number(lines[0]!.slice(4, 9));
  assert.deepEqual(lines, lines.map((_, index) => row_text(first + index)), "the rows in order, none of them cut");
  const index = part.index_at(rows[4000], 6)!;
  assert.equal(part.text.slice(index - 6, index + 3), "row 04000", "the index is the boundary's own");
  const point = part.point_at(index);
  assert.ok(point.node === rows[4000]);
  assert.equal(point.offset, 6);
  const last = first + lines.length - 1;
  assert.deepEqual([part.rank_at(rows[first], 0), part.index_at(rows[last], 0)], [0, part.text.length - lines.at(-1)!.length]);
  assert.deepEqual([part.rank_at(rows[first - 1], 28), part.rank_at(rows[0], 0), part.rank_at(rows[last + 1], 0), part.rank_at(rows[7999], 5)], [-Infinity, -Infinity, Infinity, Infinity]);
  assert.deepEqual([part.index_at(rows[first - 1], 3), part.index_at(rows[last + 1], 3)], [undefined, undefined]);
  assert.deepEqual([part.cuts_line_at(0), part.cuts_line_at(part.text.length - 1)], [false, false], "its edges are line edges");
});

test("a part at the page's start or end ends where the page does, and a boundary on an element, between rows or past the last row has a part that holds it", () => {
  const { document, text_nodes } = long_page();
  const rows = text_nodes();
  const top = text_window_around(document, rows[0], 0)!;
  assert.deepEqual([top.index_at(rows[0], 0), top.index_at(document.body, 0), top.text.startsWith(row_text(0))], [0, 0, true]);
  const bottom = text_window_around(document, rows[7999], 28)!;
  assert.equal(bottom.text.endsWith(row_text(7999)), true);
  assert.equal(bottom.index_at(rows[7999], 28), bottom.text.length);
  for (const [node, offset] of [[document.body, 0], [document.body, 4000], [document.body, 8000], [rows[4000]!.parentNode, 0], [rows[4000]!.parentNode, 1], [rows[4000], 28]] as const) {
    assert.notEqual(text_window_around(document, node, offset)!.index_at(node, offset), undefined, `offset ${offset}`);
  }
  assert.equal(text_window_around(document, el("p", "in a shadow tree").childNodes[0], 0), undefined);
});

test("a line longer than the part is cut on both sides and says so, and its text is never read whole", () => {
  const { document, text_nodes } = text_document(el("body", el("p", "before"), el("p", "ab ".repeat(100_000)), el("p", "after")));
  const [, long] = text_nodes();
  let read = 0;
  Object.defineProperty(long, "data", { get: () => assert.fail("the whole node was read") });
  Object.defineProperty(long, "length", { value: 300_000 });
  long!.substringData = (offset, count) => ((read += count), "ab ".repeat(100_000).slice(offset, offset + count));
  const part = text_window_around(document, long, 150_000)!;
  assert.ok(read <= 2 * WINDOW_REACH, `${read} characters read`);
  assert.equal(part.cuts_line_at(part.index_at(long, 150_000)!), true);
  assert.deepEqual([part.rank_at(long, 0), part.rank_at(long, 299_999)], [-Infinity, Infinity]);
  assert.deepEqual([part.goes_on("forward"), part.goes_on("back")], [true, true]);
  const start = text_window_around(document, long, 1)!;
  assert.deepEqual([start.goes_on("forward"), start.goes_on("back")], [true, false]);
  assert.equal(start.text.slice(0, 10), "before\nab ");
  assert.deepEqual([start.cuts_line_at(0), start.cuts_line_at(7)], [false, true], "the line before it is whole");
});

test("a part stops at its reach in nodes too, and does not enter rows that hide their text", () => {
  const { document, text_nodes } = text_document(el("body", el("p", "start"), ...Array.from({ length: 3000 }, () => el("p", { hidden: true, display: "none" }, "secret ".repeat(20))), el("p", "end")));
  const rows = text_nodes();
  assert.equal(text_window_around(document, rows.at(-1), 1)!.text, "start\nend", "3,000 hidden rows cost one each");
  const { document: wide, text_nodes: wide_nodes } = text_document(el("body", ...Array.from({ length: 2 * WINDOW_REACH }, () => el("b")), el("p", "end")));
  let styled = 0;
  const view = wide.defaultView;
  const getComputedStyle = view.getComputedStyle;
  view.getComputedStyle = (element) => (styled++, getComputedStyle(element));
  for (const node of wide.body.childNodes) Object.assign(node, { checkVisibility: () => (styled++, true) });
  assert.equal(text_window_around(wide, wide_nodes()[0], 1)!.text, "end");
  assert.ok(styled < 2 * WINDOW_REACH + 100, `${styled} style reads`);
});

test("a part keeps the cut line beside its center's line when no other text is between them, an empty line included", () => {
  const long = "cd ".repeat(8000);
  const { document, text_nodes } = text_document(el("body", el("p", long), el("p", el("br")), el("p", "middle"), el("p", el("br")), el("p", long)));
  const middle = text_nodes()[1]!;
  const part = text_window_around(document, middle, 2)!;
  const lines = part.text.split("\n");
  assert.deepEqual(lines.slice(1, -1), ["", "middle", ""]);
  assert.deepEqual([lines[0]!.endsWith("cd cd"), lines.at(-1)!.startsWith("cd cd")], [true, true]);
  assert.deepEqual([part.cuts_line_at(1), part.cuts_line_at(part.text.indexOf("middle")), part.cuts_line_at(part.text.length - 1)], [true, false, true]);
});

test("comments count in both directions, hold no text, and can be where a part starts", () => {
  const comments = () => Array.from({ length: WINDOW_REACH + 10 }, () => comment("a comment"));
  const { document, text_nodes } = text_document(el("body", el("p", "start"), ...comments(), el("p", "middle"), ...comments(), el("p", "x".repeat(100))));
  const part = text_window_around(document, text_nodes()[1], 0)!;
  assert.equal(part.text, "middle", "each side spends its reach on the comments");
  assert.deepEqual([part.goes_on("forward"), part.goes_on("back")], [true, true]);
});

test("the end of a part that ends with a <br> is the boundary after the <br> in its parent", () => {
  const body = el("body", el("p", "abc", el("br"), ...Array.from({ length: WINDOW_REACH + 10 }, () => el("b")), "more"));
  const { document, text_nodes } = text_document(body);
  const part = text_window_around(document, text_nodes()[0], 3)!;
  assert.equal(part.text, "abc\n");
  const end = part.point_at(4);
  // By identity: a failed deepEqual prints the whole page.
  assert.ok(end.node === body.childNodes[0]);
  assert.equal(end.offset, 2);
});
