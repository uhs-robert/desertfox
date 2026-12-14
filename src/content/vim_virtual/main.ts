// The `vim_virtual` bundle: vim mode in an email or a number input, the types with no caret API. It keeps a virtual caret per field (`box.ts`), draws it (`draw.ts`) and owns the typing in an insert of the session.
// The `vim` bundle reads it through `window.desertfox_virtual`, and its `vim.start` loads this bundle first for such a field. Behavior is in `docs/design/keys.md`, section "Vim mode".

import type { PageHostApi } from "../bundle_host.ts";
import type { FieldCaret } from "../../shared/messages/content.ts";
import { best_effort } from "../../shared/swallow.ts";
import { create_virtual_boxes } from "./box.ts";
import type { VirtualBox } from "./box.ts";
import { create_caret_drawing } from "./draw.ts";

declare const browser: MessagingBrowser;

type VirtualWindow = { desertfox_host?: PageHostApi; desertfox_virtual?: { box_: (field: Element) => VirtualBox | undefined; exec_: (command: "insertText" | "delete" | "undo" | "redo", text?: string) => boolean | undefined; end_: () => void } };
const page = window as unknown as VirtualWindow;

function start(host: PageHostApi): void {
  // Firefox sanitizes a value as it is written. A detached input of the same type shows the result before the page sees any event.
  const scratch = document.createElement("input");
  const boxes = create_virtual_boxes({
    sanitized_: (field, text) => {
      scratch.type = field.type;
      scratch.multiple = (field as HTMLInputElement).multiple;
      scratch.value = text;
      return scratch.value;
    },
    moved_: () => drawing.wake(),
  });
  const kept_field = (target: EventTarget | Element | null | undefined): HTMLInputElement | undefined => (target && boxes.kept_of_(target as HTMLInputElement) ? (target as HTMLInputElement) : undefined);
  const focused_kept = () => kept_field(host.focused_());
  // A window listener sees the shadow host as the target of an event in a field inside a shadow root. The path starts at the field itself.
  const kept_target = (event: Event) => kept_field(event.composedPath()[0]);
  // A user sheet hides the browser's caret, which a script cannot place, in the focused field. A page reads no inline style or attribute of it.
  let caret_hidden = false;
  const hide_caret = (hidden: boolean): void => {
    if (hidden !== caret_hidden) void best_effort(browser.runtime.sendMessage({ type: "field_caret", hidden: (caret_hidden = hidden) } satisfies FieldCaret));
  };
  const drawing = create_caret_drawing(() => {
    // While a number field shows partial text, the browser types there, so its own caret shows and none is drawn. `value` can read the text without its partial end (`-3` for `-3.`), so the typing the browser took counts too.
    const field = focused_kept();
    const state = field && boxes.kept_of_(field)!;
    if (field?.validity.badInput || state?.browser_types_) return void hide_caret(false);
    hide_caret(!!field);
    return state && { field, start: state.box_.selectionStart, end: state.box_.selectionEnd, insert: host.get_mode() === "insert" };
  });
  // A kept field lives only from the start of a vim session to its end, so a kept field in insert mode is in an insert of the session.
  const in_insert = (event: Event): HTMLInputElement | undefined => (event.isTrusted && host.get_mode() === "insert" ? kept_target(event) : undefined);

  page.desertfox_virtual = {
    // A field gets its state only in vim mode, so a click or a key in plain insert mode never starts one. A field in a closed shadow root gets none: its events show only the shadow host.
    box_: (field) => {
      const box = (host.get_mode() === "vim" || boxes.kept_of_(field as HTMLInputElement)) && (field.getRootNode() as ShadowRoot).mode !== "closed" ? boxes.box_of_(field as HTMLInputElement) : undefined;
      drawing.wake();
      return box;
    },
    // The session ended with the field still focused, for any mode but its own insert.
    end_: () => {
      const field = focused_kept();
      if (field) boxes.close_(field);
      drawing.wake();
    },
    // Undefined when the focus is in no kept field, so the `vim` bundle runs the page's own command.
    exec_: (command, text) => {
      const field = focused_kept();
      return field && boxes.exec_(field, command, text);
    },
  };
  // The `vim` bundle calls it to load this bundle. Loading is all it does.
  host.register_handler_("vim_virtual.ready", () => {});

  // An insert of the session types at the kept caret: the browser's edit would land at the end of the text. The page sees only this bundle's `beforeinput` and `input`, not the cancelled one. A composition cannot be cancelled, so IME text still lands at the end.
  window.addEventListener(
    "beforeinput",
    (event) => {
      const field = in_insert(event);
      const input = event as InputEvent;
      if (!field || !event.cancelable) return;
      const landed = boxes.typed_(field, input.inputType, input.data ?? input.dataTransfer?.getData("text/plain") ?? "");
      if (landed === undefined) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!landed) host.show_toast_("The field did not take the edit");
    },
    true,
  );
  window.addEventListener(
    "keydown",
    (event) => {
      const field = in_insert(event);
      if (field && !event.altKey && !event.metaKey) boxes.move_(field, event.key, event.ctrlKey, event.shiftKey);
    },
    true,
  );
  window.addEventListener("input", (event) => {
    const field = event.isTrusted && kept_target(event);
    if (field) boxes.native_input_(field);
  }, true);
  // Firefox's own `change` and one the page sent both tell the page the value.
  window.addEventListener("change", (event) => boxes.told_(event.composedPath()[0] as HTMLInputElement), true);
  window.addEventListener("mousedown", (event) => boxes.clicked_(event.composedPath()[0] as HTMLInputElement), true);
  window.addEventListener("focusout", (event) => {
    boxes.end_(event.composedPath()[0] as HTMLInputElement);
    drawing.wake();
  }, true);
  // A field that left the page sends no focusout, so the next focus clears the drawing and shows the caret again.
  window.addEventListener("focusin", drawing.wake, true);
}

const host = page.desertfox_host;
if (!page.desertfox_virtual && host) start(host);
