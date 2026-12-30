// The first element of an item that matches a selector and shows. The item counts too: a row can walk the controls themselves, as reddit's rows walk the `summary`.

import { is_shown } from "../shown.ts";

export const first_shown = (item: Element, selector: string): Element | undefined => [item, ...Array.from(item.querySelectorAll(selector))].find((element) => element.matches(selector) && is_shown(element));
