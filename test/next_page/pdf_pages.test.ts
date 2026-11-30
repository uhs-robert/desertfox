// `]]` and `[[` on the PDF viewer (src/content/next_page/pdf_pages.ts): which document has page buttons, and how far a count moves.
import assert from "node:assert/strict";
import { test } from "node:test";
import { move_pdf_pages, pdf_page_button } from "../../src/content/next_page/pdf_pages.ts";

// pdf.js's button: each click moves one page and disables the button at the end at once.
function button_to_end(pages_left: number) {
  const button = { clicks: 0, get disabled() { return button.clicks >= pages_left; }, click: () => void button.clicks++ };
  return button;
}
const as_button = (button: ReturnType<typeof button_to_end>) => button as unknown as HTMLButtonElement;
const page = (contentType: string, buttons: Record<string, unknown>) => ({ contentType, querySelector: (selector: string) => buttons[selector] ?? null }) as unknown as Document;

test("the buttons are the viewer toolbar's own, and only a PDF document has them", () => {
  const buttons = { "#toolbarContainer button#next": "next button", "#toolbarContainer button#previous": "previous button" };
  assert.equal(pdf_page_button(page("application/pdf", buttons), "next"), "next button");
  assert.equal(pdf_page_button(page("application/pdf", buttons), "prev"), "previous button");
  assert.equal(pdf_page_button(page("text/html", buttons), "next"), undefined, "a web page with the same ids");
  assert.equal(pdf_page_button(page("application/pdf", {}), "next"), null, "a PDF with no viewer toolbar");
});

test("a count moves that many pages and stops where pdf.js disables the button", () => {
  const far = button_to_end(5);
  assert.equal(move_pdf_pages(as_button(far), 3), true);
  assert.equal(far.clicks, 3);
  assert.equal(move_pdf_pages(as_button(far), 99), true, "a move that ends early is a move");
  assert.equal(far.clicks, 5);
  assert.equal(move_pdf_pages(as_button(far), 1), false);
  assert.equal(far.clicks, 5, "a disabled button is not clicked");
});
