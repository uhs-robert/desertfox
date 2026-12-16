// The fold control of an item, which Space clicks when the item has no checkbox: the first shown `summary` of a `details` (a click opens or closes it), else the first shown element with `aria-expanded`.

import { first_shown } from "./first_shown.ts";

export const fold_control_in = (item: Element): Element | undefined => first_shown(item, "details > summary") ?? first_shown(item, "[aria-expanded]");
