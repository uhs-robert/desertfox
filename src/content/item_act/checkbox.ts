// The checkbox of an item. A site row can name it with `target`, a CSS selector. Otherwise it is the first native checkbox that shows, then the first element with role=checkbox or role=switch that shows. A control with aria-pressed is a toggle button (like, follow), never a box, so the role step skips it.

import { first_shown } from "./first_shown.ts";

const NATIVE_CHECKBOX = 'input[type="checkbox"]';
const ARIA_CHECKBOX = ':is([role="checkbox"],[role="switch"]):not([aria-pressed])';

export const checkbox_in = (item: Element, target = ""): Element | undefined => {
  return target ? first_shown(item, target) : (first_shown(item, NATIVE_CHECKBOX) ?? first_shown(item, ARIA_CHECKBOX));
};
