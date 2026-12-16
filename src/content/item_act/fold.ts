// The fold control of an item, which Space clicks when the item has no checkbox: the first shown `summary` of a `details` (a click opens or closes it), else the first shown element with `aria-expanded`. The second skips menu buttons, pressed toggle buttons and text fields, because a click on those opens a popup or focuses a field instead of folding a section.

import { checkbox_in, shown_label_of } from "./checkbox.ts";
import { first_shown } from "./first_shown.ts";

const FOLD = "[aria-expanded]:not([aria-haspopup],[aria-pressed],[role=combobox],input,textarea,[contenteditable])";

export const fold_control_in = (item: Element): Element | undefined => first_shown(item, "details > summary") ?? first_shown(item, FOLD);

// What Space clicks: the checkbox (the label of a hidden one), else the fold control. A `target` the row names is the one choice, so a miss refuses and never folds something else.
export const toggle_control_in = (item: Element, target = ""): Element | undefined => {
  const box = checkbox_in(item, target);
  return box ? shown_label_of(box) : target ? undefined : fold_control_in(item);
};
