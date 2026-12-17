import type { Mode } from "../../shared/index.ts";
import type { LeaveTabInsert, RunRequest } from "../../shared/messages/content.ts";
import { bundles } from "../bundles.ts";
import type { BundleHostApi } from "../bundle_host.ts";
import { page_mode } from "../page_mode.ts";
import { vim_on_escape } from "../editable.ts";
import { site_mode } from "../site_mode.ts";
import { enter_vim_mode } from "./vim.ts";
import type { ContentHandler } from "./types.ts";
import { blur_focused_element, hand_focus_to_parent } from "./page.ts";
import { best_effort } from "../../shared/swallow.ts";

declare const browser: MessagingBrowser;

// A caret mode answers once caret.js has set it.
export const mode_set: ContentHandler = {
  run: (args) => {
    (bundles.api as BundleHostApi).keep_selection_ = args.keep as string;
    const set = bundles.set_mode_(args.mode as Mode);
    // Normal mode set over a focused field never blurs it, so a hidden input frame hands off here. A caret mode that waits on caret.js still reads as normal, and must keep the focus.
    if (args.mode === "normal") hand_focus_to_parent(false);
    return set;
  },
};

// The site mode is an overlay, not a mode, so this handler and the key listener are all that start and end it.
export const mode_site: ContentHandler = {
  run: (args) => {
    site_mode.set_(args.name === "off" ? undefined : (args.name as string));
  },
};

// What Escape does with no vim mode to enter: it ends the one-shot and the item and site modes, clears the search highlights, leaves insert mode and blurs the field.
const plain_escape = (repeat: boolean): void => {
  // In a sidebar panel of another add-on, an Escape that finds nothing to end leaves the panel, as in Firefox's own sidebar. A held key ends one thing only. A popup has no such leave: the module closes it.
  const may_leave = browser.runtime.in_sidebar && !repeat && !page_mode.key_ended_ && page_mode.get_mode_() === "normal" && !site_mode.name_ && document.activeElement === document.body;
  site_mode.set_();
  // After a search, Escape takes the highlights off. Without the bundle there are none.
  const cleared = [
    bundles.has_handler_("find.clear") && bundles.run_command_("find.clear", "caret", {}, "", false),
    bundles.has_handler_("hint.unhover") && bundles.run_command_("hint.unhover", "hints", {}, "", false),
  ];
  if (may_leave) void Promise.all(cleared).then((outcomes) => void (outcomes.some((outcome) => (outcome as { cancelled?: true }).cancelled) || best_effort(browser.runtime.sendMessage({ type: "run", invocations: [{ id: "pane.focus", args: { region: "page" } }], mode: "normal" } satisfies RunRequest))));
  if (page_mode.is_manual_insert_()) void best_effort(browser.runtime.sendMessage({ type: "leave_tab_insert" } satisfies LeaveTabInsert));
  // The end of the fullscreen also ends the media mode, so this call and the mode change agree.
  if (page_mode.get_mode_() === "media" && document.fullscreenElement) void document.exitFullscreen();
  page_mode.escape();
  blur_focused_element();
};

export const mode_escape: ContentHandler = {
  run: (_args, repeat) => {
    // With the setting on, Escape in a field that can take the mode enters it and keeps the focus. This runs from the command, so the typed-text flush, a rebound key and `<C-[>` all follow. The auto-repeat of a held Escape ends nothing, so it cannot leave the field it just entered.
    // A vim session holds until Escape from vim mode: Escape from its insert returns to vim mode, with the setting on or off. A held Escape ends nothing in the session.
    // A code editor that refuses the mode once its bundle is in gets the plain Escape instead, so it leaves the field as it does with the setting off.
    if (page_mode.in_vim_() ? repeat || enter_vim_mode(1) : vim_on_escape() && (enter_vim_mode(undefined, () => plain_escape(false)) || repeat)) return;
    plain_escape(repeat);
  },
};

// The key listener swallows the next key and lets the page have it.
export const mode_pass_next: ContentHandler = {
  run: () => page_mode.arm_pass_next_(),
};

// The key flow reads the next sequence as normal mode. The which-key panel lists the normal keys at once.
// A Firefox shortcut fires it while the focus is in the address bar, the sidebar or DevTools too. A page without the focus hears no blur that would drop the arm, so it does not arm.
export const mode_normal_once: ContentHandler = {
  run: () => {
    if (document.hasFocus()) page_mode.arm_once_();
  },
};
