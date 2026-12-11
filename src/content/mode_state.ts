// The mode of this frame and its two one-shot flags: "pass the next key" and "read the next sequence in normal mode". Pure, so the transitions are testable.

import type { Mode } from "../shared/index.ts";
import type { MediaStep } from "../shared/messages/tab.ts";
import { is_caret_mode } from "../shared/command.ts";
import type { BadgeMode } from "../shared/command.ts";

// The mode a fullscreen change brings, or the media mode starting or ending in another frame, or undefined when the mode stays. Normal mode starts the media mode and the item mode. The two also take each other, so `aa` in item mode and the Escape back from media mode reach every frame in either order. Insert, ignore, hint and the reading modes win, and only the held mode ends with the step (visual item mode ends with item mode's).
// `held` is the mode the step is for: item mode takes the same step, started and ended by the background (`tab_item.ts`).
export const fullscreen_step = (mode: Mode, has_fullscreen_element: boolean, held: Mode = "media"): Mode | undefined =>
  has_fullscreen_element ? (mode === "normal" || mode === (held === "media" ? "item" : "media") ? held : undefined) : mode === held || (held === "item" && mode === "item_visual") ? "normal" : undefined;

// A frame skips the step that its own report of the mode caused. That step can arrive after the frame left the mode (a site key that ends its fullscreen at once), and would put it back.
export const takes_media_step = (step: MediaStep, frame_id: number): boolean => step.from !== frame_id;

// Hint and command line mode, the two that return to where they began.
const is_line = (mode: Mode): boolean => mode === "hint" || mode === "cmdline";

// `focused` is the focused element, which tells a session its field from another one.
export function create_mode_state(initial: Mode = "normal", focused: () => unknown = () => undefined) {
  let mode = initial;
  // The one-shot flag that is armed: 1 passes the next key to the page, 2 reads the next key sequence as normal mode. Arming one drops the other.
  let armed: 0 | 1 | 2 = 0;
  // Insert entered by `i` has no field, so focus leaving a field must not end it. Only a mode set ends it.
  let manual_insert = false;
  // A field stays in a vim session from entry until Escape from vim mode or focus leaving it: the mode is `vim`, or `insert` entered from it.
  let in_vim = false;
  let vim_field: unknown;
  // The visual part of the session, which only the vim bundle knows. It shows in place of vim mode.
  let vim_part: BadgeMode | undefined;
  // Where hint and command line mode return to: media mode when they were opened from it, else normal.
  let back_mode: Mode = "normal";
  // The media mode began in item mode, so Escape goes back to item mode.
  let media_from_item = false;
  // True while Escape changes the mode, so the report it causes is the frame's own and not a step's.
  let escaping = false;
  let on_change: (mode: Mode) => void = () => {};
  let on_display_change: () => void = () => {};

  const follow_focus_to_ = (next: Mode) => {
    if (next === mode) return;
    in_vim = next === "vim" || (in_vim && next === "insert");
    // Focus ends media mode without set_mode_, so the origin is dropped here for every route out.
    if (next !== "media" && !is_line(next)) media_from_item = false;
    mode = next;
    vim_part = undefined;
    on_change(mode);
    on_display_change();
  };

  const set_mode_ = (next: Mode) => {
    // Insert from vim mode, or from the insert of its session, follows the field, as the mode it came from does.
    manual_insert = next === "insert" && mode !== "vim" && !in_vim;
    if (next === "media") media_from_item ||= mode === "item" || (is_line(mode) && back_mode === "item");
    if (is_line(next) && !is_line(mode)) back_mode = mode === "media" || mode === "item" ? mode : "normal";
    follow_focus_to_(next);
  };

  // Ignore mode is left only by its own binding, never by Escape. Hint and command line mode return to where they began.
  const escape = () => {
    if (mode === "ignore") return;
    escaping = true;
    try {
      set_mode_(is_line(mode) ? back_mode : mode === "item_visual" || (mode === "media" && media_from_item) ? "item" : "normal");
    } finally {
      escaping = false;
    }
  };

  // The session ends, and vim mode falls back to insert.
  const leave_vim = () => {
    const was_in = in_vim;
    in_vim = false;
    if (mode === "vim") follow_focus_to_("insert");
    else if (was_in) on_display_change();
  };

  const arm = (flag: typeof armed) => {
    armed = flag;
    on_display_change();
  };
  const take = (flag: typeof armed): boolean => {
    const was_armed = armed === flag;
    if (was_armed) arm(0);
    return was_armed;
  };

  return {
    // The media mode ended, and this is the mode to take (undefined: stay). `own` is a fullscreen that ended in this frame. A line or hint opened from media mode then closes to it, because Firefox spends the Escape on leaving fullscreen and the user did not ask to leave the mode. Otherwise hint and the line close to normal mode.
    media_ended_: (own?: boolean, held?: Mode): Mode | undefined => {
      if (own && is_line(mode) && back_mode === "media") return "media";
      back_mode = "normal";
      return fullscreen_step(mode, false, held);
    },
    // Set by each key in a panel of another add-on, before its leaf runs: the key broke a half-typed sequence or closed the which-key panel.
    key_ended_: false,
    is_escaping_: () => escaping,
    is_manual_insert_: () => manual_insert,
    in_vim_: () => in_vim,
    // The mode as the badge and the reports name it: insert inside a session reads `vim_insert`. `shown` follows the one-shot normal prefix, as the badge does.
    badge_mode_: (shown?: boolean): BadgeMode => {
      const own = shown && armed === 2 ? "normal" : mode;
      return in_vim && own === "insert" ? "vim_insert" : (own === "vim" && vim_part) || own;
    },
    set_vim_part_: (part: BadgeMode | undefined) => {
      if (mode === "vim" && part !== vim_part) (vim_part = part), on_display_change();
    },
    get_mode_: () => mode,
    set_mode_,
    listen: (listener: (mode: Mode) => void) => {
      on_change = listener;
    },
    // Fires after any change a mode indicator shows: the mode or a one-shot flag.
    listen_display_: (listener: () => void) => {
      on_display_change = listener;
    },
    is_pass_next_armed_: () => armed === 1,
    is_once_armed_: () => armed === 2,
    // The mode the keys read: normal while the one-shot normal prefix is armed. The frame's own mode stays, so a command that changes no mode leaves the frame in it.
    key_mode_: (): Mode => (armed === 2 ? "normal" : mode),
    // Normal, media, item, caret and both visual modes follow focus, so a field never loses typing to motion keys. Ignore, hint and command line modes keep the keys.
    // A field other than the session's ends the session: the page can drop the session's field without a focus event.
    focus_entered_editable_: () => {
      if (focused() !== vim_field) leave_vim();
      if (mode === "normal" || mode === "media" || mode === "item" || mode === "item_visual" || is_caret_mode(mode)) follow_focus_to_("insert");
    },
    focus_left_editable_: () => {
      if ((mode === "insert" && !manual_insert) || mode === "vim") follow_focus_to_("normal");
    },
    // Insert mode and vim mode follow the field, so neither move sets the manual flag that `i` sets: a click away still ends the mode. True when insert mode moved to vim mode.
    enter_vim_: (): boolean => {
      if (mode !== "insert") return false;
      manual_insert = false;
      vim_field = focused();
      follow_focus_to_("vim");
      return true;
    },
    leave_vim_: leave_vim,
    escape,
    arm_pass_next_: () => arm(1),
    // Hint and command line mode end first: their labels and line would go stale under a normal command.
    arm_once_: () => {
      if (is_line(mode)) escape();
      arm(2);
    },
    take_pass_next_: () => take(1),
    // Drops the one-shot normal prefix, true when it was armed.
    take_once_: () => take(2),
  };
}

export type ModeState = ReturnType<typeof create_mode_state>;
