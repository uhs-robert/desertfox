// One `u` or `<C-r>` in a box whose own steps lie below edits that no undo of the browser can take out. The text of the next place goes in by typing, as ordinary edits of the page.

import type { History } from "../vim_session/vim_history.ts";
import { cuts_of, run_command } from "./box.ts";
import type { RichBox, RichCommand } from "./box.ts";
import { drop_run_above, is_buried, newest_run, sure_steps_made } from "./edit_order.ts";
import type { RichWindow } from "./text.ts";

// Firefox types a blank at the edge of a row as a no-break space, also where the place had a plain one.
const plain_blanks = (form: string): string => form.replaceAll("&nbsp;", " ");
// The tags that typing cannot bring back.
const marks_of = (form: string): string => "" + form.match(/<(?!\/|(p|div|br|li)\b)[^>]*>/g);
// Without any attribute, because a page can set a new style at each edit, and what was typed here is taken back by count.
const shape_of = (form: string): string => form.replace(/(<\w+)[^>]*/g, "$1");

// Answers as `walk` does. False from here means that the box could not take the text and is as it was, with the reason in `refusal_`.
export function retype(win: RichWindow, box: RichBox, history: History, is_undo: boolean, walk: () => boolean | string): boolean | string {
  const { places_: places, at_: at } = history;
  const to = at + (is_undo ? -1 : 1);
  const goal = places[to];
  if (!places[is_undo ? at : to]?.way_.typed_) {
    const took = walk();
    if (took !== false || !goal || !is_undo || !box.refusal_ || !is_buried(box)) return took;
  }
  // Below the oldest place lie only the steps of the typing.
  if (!goal) return false;
  const { value, form_: form, host_: host } = box;
  let caret = box.selectionStart;
  const goal_form = plain_blanks((is_undo ? goal.left_ : goal.came_)!);
  const shape = shape_of(form);
  const is_restored = (): boolean => shape_of(box.form_) === shape;
  // From here on the page's history leads to none of the places.
  const leave_page_history = (): void => {
    const run = newest_run();
    if (run?.box_ === box) run.is_typed_back_ = true;
    for (const place of places) place.way_.typed_ = true;
  };
  if (marks_of(form) === marks_of(goal_form)) {
    const below = newest_run();
    const steps_before = sure_steps_made;
    // The page can move the focus at an input event, and the rest of the text would go into the other box, or into a form field inside this one. Lexical takes an edit into its text even from a cancelled event, so it must not hear of it.
    const keep_out = (event: Event): void => {
      if (event.composedPath()[0] === host) return;
      event.stopImmediatePropagation();
      event.preventDefault();
    };
    const run_over_all = (command: RichCommand, text?: string): boolean => {
      // For an undo as well: it brings the focus back, and Firefox undoes nothing without a selection.
      box.setSelectionRange(0, box.value.length);
      return run_command(win, host, box, command, text);
    };
    win.addEventListener("beforeinput", keep_out, true);
    try {
      run_over_all("insertText", goal.text_);
      if (plain_blanks(box.form_) === goal_form) {
        caret = cuts_of(value, goal.text_, 0)[0]?.start_ ?? caret;
        leave_page_history();
        history.at_ = to;
        return true;
      }
      // Never a step more than the typing made, because the next one is the other box's. The count can be too low, and the old text is then typed. It is read again at each turn, because the page can undo too. `left` ends the loop where the page hides the events.
      for (let left = sure_steps_made; left-- > steps_before && sure_steps_made > steps_before && !is_restored() && run_over_all("undo"); );
      if (is_restored() && !box.undo_broke_off_) drop_run_above(below);
      else {
        // Steps are left, or Firefox broke off its undo of a new row and left the text half changed. It was never seen to do that right after the typing, only once the page had run in between.
        run_over_all("insertText", value);
        leave_page_history();
      }
    } finally {
      win.removeEventListener("beforeinput", keep_out, true);
      box.setSelectionRange(caret, caret);
    }
    box.undo_broke_off_ = false;
    // The page would redo the typing that was taken back, so the newer places are reached by typing too.
    for (const { way_ } of places.slice(at + 1)) way_.typed_ = true;
    history.barred_ = box.value;
  }
  box.refusal_ = is_restored() ? "Not possible after the edits in another box" : "The text changed";
  return false;
}
