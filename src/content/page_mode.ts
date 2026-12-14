// The one mode state of this frame. Handlers and the key listener share it.

import type { BadgeMode, VimBadgeMode } from "../shared/command.ts";
import { deepest_focused_element, escape_enters_vim, takes_vim_mode } from "./editable.ts";
import { create_mode_state } from "./mode_state.ts";

export const page_mode = create_mode_state("normal", deepest_focused_element);

// The mode the badge and the mode reports name. A field that vim mode takes, where Escape enters it (`vim_on_escape`), reads as the insert of a vim session from the first focus. Other fields and a manual insert keep plain insert. A later vim part joins here.
export const shown_mode = (shown?: boolean): BadgeMode => {
  const mode = page_mode.badge_mode_(shown);
  return mode === "insert" && !page_mode.is_manual_insert_() && escape_enters_vim() && takes_vim_mode(deepest_focused_element()) ? "vim_insert" : mode;
};

// The vim part this frame last reported. `resend` sends the mode report, which `mark_` is called from.
export const create_part_reports = (resend: () => void) => {
  let reported: VimBadgeMode | undefined;
  const part = () => (/^vim_/.test(shown_mode()) ? (shown_mode() as VimBadgeMode) : undefined);
  return {
    mark_: () => (reported = part()),
    // A reply or a field change moves the part with no mode change, so the background still shows the old one.
    sync_: () => void (part() !== reported && resend()),
  };
};
