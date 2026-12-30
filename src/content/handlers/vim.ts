import { deepest_focused_element, takes_vim_mode } from "../editable.ts";
import { bundles } from "../bundles.ts";
import { page_mode } from "../page_mode.ts";
import { show_toast } from "../ui_proxy.ts";
import type { ContentHandler } from "./types.ts";

// True when the focused box took the mode. Any other field stays in insert mode. The bundle loads at once and holds the keys until it is in. A bundle that does not load leaves the mode for insert mode, so the box still types.
// `back` is the return from an insert of the session: the caret steps left, as Vim does.
// `refused` runs when the mode ends at once with no message, as it does in a code editor that cannot take it.
export const enter_vim_mode = (back?: 1, refused?: () => void): boolean => {
  const field = deepest_focused_element();
  const entered = takes_vim_mode(field) && page_mode.enter_vim_();
  // A start that fails late must not end the session of another field.
  if (entered)
    void bundles.run_command_("vim.start", "vim", { back }, "").then((outcome) => {
      if (outcome.ok) return;
      const here = deepest_focused_element() === field;
      if (here) page_mode.leave_vim_();
      if (outcome.message) show_toast(outcome.message + (outcome.message.startsWith("DesertFox could not load") ? ". On a PDF or Reader View page an older browser module cannot load it: run :browser_module.update." : ""));
      else if (here) refused?.();
    });
  return entered;
};

// A field that cannot take the mode says so: the chord is bound, so the page never sees it.
export const vim_enter: ContentHandler = { run: () => (enter_vim_mode() ? undefined : { ok: false, message: "No Vim editing in this field" }) };
