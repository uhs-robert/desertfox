// The checkbox of an item. A site row can name it with `target`, a CSS selector. Otherwise it is the first native checkbox that shows, then the first element with role=checkbox or role=switch that shows, then the first native checkbox that does not show but has a shown label (a styled switch hides its input with opacity:0 or a clip). A control with aria-pressed is a toggle button (like, follow), never a box, so the role step skips it.

import { is_shown } from "../shown.ts";
import { first_shown } from "./first_shown.ts";

const NATIVE_CHECKBOX = 'input[type="checkbox"]';
const ARIA_CHECKBOX = ':is([role="checkbox"],[role="switch"]):not([aria-pressed])';

// What a click on a hidden input goes through: its wrapping label or `label[for]`, whichever shows. A shown control is its own.
export const shown_label_of = (box: Element): Element | undefined => (is_shown(box) ? box : Array.from((box as HTMLInputElement).labels!).find(is_shown));

// A hidden input is returned itself, so its checked state reads as a native one does. A hidden box with no shown label is never taken.
export const checkbox_in = (item: Element, target = ""): Element | undefined => {
  return target ? first_shown(item, target) : (first_shown(item, NATIVE_CHECKBOX) ?? first_shown(item, ARIA_CHECKBOX) ?? Array.from(item.querySelectorAll(NATIVE_CHECKBOX)).find(shown_label_of));
};
