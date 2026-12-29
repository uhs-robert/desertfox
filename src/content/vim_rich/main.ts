// The `vim_rich` bundle: vim mode in a contenteditable box, such as a chat page's message field. It reads the box as flat text (`text.ts`) and edits it through the page's editing commands (`box.ts`). The `vim` bundle reads it through `window.desertfox_rich`, and its `vim.start` loads this bundle first. Behavior is in `docs/design/keys.md`, section "Vim mode".

import type { PageHostApi } from "../bundle_host.ts";
import { create_rich_box, run_command } from "../../shared/vim_rich/box.ts";
import type { RichBox, RichCommand } from "../../shared/vim_rich/box.ts";
import { retype } from "../../shared/vim_rich/retype.ts";
import { after_edit, before_edit } from "../../shared/vim_rich/edit_order.ts";

type RichWindow = { desertfox_host?: PageHostApi; desertfox_rich?: { box_: (host: Element) => RichBox | undefined; exec_: (command: RichCommand, text?: string) => boolean | null | undefined } };
const page = window as unknown as RichWindow;

function start(host: PageHostApi): void {
  const boxes = new WeakMap<Element, RichBox>();
  const rich = (page.desertfox_rich = {
    // A box for an editing host, the same object for each call on it. Undefined for anything else, so the `vim` bundle asks the other box providers.
    box_: (element: Element) => {
      if (!(element as HTMLElement).isContentEditable) return undefined;
      let box = boxes.get(element);
      if (!box) {
        const made = create_rich_box(window, element as HTMLElement);
        made.retype_ = (history, is_undo, walk) => retype(window, made, history, is_undo, walk);
        boxes.set(element, (box = made));
      }
      return box;
    },
    // Undefined when the focus is in no open host, so the `vim` bundle runs the page's own command.
    exec_: (command: RichCommand, text?: string) => {
      const element = host.focused_();
      const box = element && boxes.get(element);
      return box && run_command(window, element as HTMLElement, box, command, text);
    },
  });
  // Also for a box that vim mode never saw, since its edits lie in the same history. An event that a page script sends is no edit.
  // An editor with a history of its own counts too: Firefox also records what the user types there in the shared one.
  // A form field inside an editing host is editable content too, but the browser keeps its history apart.
  const heard = (event: Event): void => {
    const field = event.composedPath()[0] as Element;
    const box = event.isTrusted && !/^(input|textarea|select)$/.test(field.localName) && rich.box_(field);
    if (!box) return;
    if (event.type === "input") after_edit(box, (event as InputEvent).inputType, getSelection()?.focusNode);
    else before_edit(box);
  };
  window.addEventListener("beforeinput", heard, true);
  window.addEventListener("input", heard, true);
  // The `vim` bundle calls it to load this bundle. Loading is all it does.
  host.register_handler_("vim_rich.ready", () => {});
}

const host = page.desertfox_host;
if (!page.desertfox_rich && host) start(host);
