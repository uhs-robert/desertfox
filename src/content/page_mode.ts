// The one mode state of this frame. Handlers and the key listener share it.

import type { BadgeMode } from "../shared/command.ts";
import { deepest_focused_element, takes_vim_mode, vim_on_escape } from "./editable.ts";
import { create_mode_state } from "./mode_state.ts";

export const page_mode = create_mode_state("normal", deepest_focused_element);

// The mode the badge and the mode reports name. A field that vim mode takes, where Escape enters it (`vim_on_escape`), reads as the insert of a vim session from the first focus. Other fields and a manual insert keep plain insert. A later vim part joins here.
export const shown_mode = (shown?: boolean): BadgeMode => {
  const mode = page_mode.badge_mode_(shown);
  return mode === "insert" && !page_mode.is_manual_insert_() && vim_on_escape() && takes_vim_mode(deepest_focused_element()) ? "vim_insert" : mode;
};
