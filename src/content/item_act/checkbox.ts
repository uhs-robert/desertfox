// The checkbox of an item. A site row can name it with `target`, a CSS selector. Otherwise it is the first native checkbox that shows, then the first element with role=checkbox that shows.

import { first_shown } from "./first_shown.ts";

const NATIVE_CHECKBOX = 'input[type="checkbox"]';
const ARIA_CHECKBOX = '[role="checkbox"]';

export const checkbox_in = (item: Element, target = ""): Element | undefined => {
  return target ? first_shown(item, target) : (first_shown(item, NATIVE_CHECKBOX) ?? first_shown(item, ARIA_CHECKBOX));
};
