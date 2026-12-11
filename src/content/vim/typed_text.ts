import type { BundleHostApi } from "../bundle_host.ts";

declare const browser: MessagingBrowser;

// True only while the mode's own edit runs, so the block below lets that edit through.
let own_edit = false;

// Runs one edit of the mode. The flag clears even when the edit throws: a stuck flag would turn the block off for the rest of the page.
export function as_own_edit<Result>(edit: () => Result): Result {
  own_edit = true;
  try {
    return edit();
  } finally {
    own_edit = false;
  }
}

const extension_alive = (): boolean => {
  try {
    return browser.runtime.id !== undefined;
  } catch {
    return false;
  }
};

const is_typing = (event: Event): boolean => /^insert(Comp.+)?Text$/.test((event as InputEvent).inputType);

// Vim mode takes no typed character, whatever key made it (AltGr, Option, a dead key). Paste, cut and delete go on, and so does the mode's own edit.
// A dead key that Firefox runs as a composition fires a `beforeinput` that cannot be cancelled, so that character can still land. A real IME stays out of scope.
export function block_typed_text(host: BundleHostApi): void {
  window.addEventListener(
    "beforeinput",
    (event) => {
      // After the extension reloads, this script's host no longer follows the mode, so it must not block a field for good.
      if (host.get_mode() === "vim" && event.isTrusted && !own_edit && is_typing(event) && extension_alive()) event.preventDefault();
    },
    true,
  );
}
