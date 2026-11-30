// `]]` and `[[` on Firefox's PDF viewer, where a page is pdf.js's own and not a link. The toolbar buttons move it in every language, and their order follows the viewer's spread mode.
// Kept in step with `move_pdf_pages` in browser_module/desertfox-page-keys.js, which serves the viewer while it has no page code.

import type { FollowDirection } from "./follow_links.ts";

const BUTTON_IDS = { next: "next", prev: "previous" };

// Undefined anywhere else. No page can give itself the content type of a PDF, and the toolbar tells the viewer from a document that only has the type.
export const pdf_page_button = (page: Document, direction: FollowDirection): HTMLButtonElement | null | undefined =>
  page.contentType === "application/pdf" ? page.querySelector<HTMLButtonElement>(`#toolbarContainer button#${BUTTON_IDS[direction]}`) : undefined;

// pdf.js disables the button at the end of the document, at once with the page number. False when it was disabled before the first click.
export function move_pdf_pages(button: HTMLButtonElement, steps: number): boolean {
  if (button.disabled) return false;
  for (let step = 0; step < steps && !button.disabled; step++) button.click();
  return true;
}
