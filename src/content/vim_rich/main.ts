// The `vim_rich` bundle: vim mode in a contenteditable box, such as a chat page's message field. It reads the box as flat text (`text.ts`) and edits it through the page's editing commands (`box.ts`). The `vim` bundle reads it through `window.desertfox_rich`, and its `vim.start` loads this bundle first. Behavior is in `docs/design/keys.md`, section "Vim mode".

import type { PageHostApi } from "../bundle_host.ts";
import { create_rich_box, run_command } from "../../shared/vim_rich/box.ts";
import type { RichBox, RichCommand } from "../../shared/vim_rich/box.ts";

type RichWindow = { desertfox_host?: PageHostApi; desertfox_rich?: { box_: (host: Element) => RichBox | undefined; exec_: (command: RichCommand, text?: string) => boolean | undefined } };
const page = window as unknown as RichWindow;

function start(host: PageHostApi): void {
  const boxes = new WeakMap<Element, RichBox>();
  const open_box = (element: Element | null): RichBox | undefined => (element && boxes.get(element)) || undefined;
  page.desertfox_rich = {
    // A box for an editing host, the same object for each call on it. Undefined for anything else, so the `vim` bundle asks the other box providers.
    box_: (element) => {
      if (!(element as HTMLElement).isContentEditable) return undefined;
      let box = boxes.get(element);
      if (!box) boxes.set(element, (box = create_rich_box(window, element as HTMLElement)));
      return box;
    },
    // Undefined when the focus is in no open host, so the `vim` bundle runs the page's own command.
    exec_: (command, text) => {
      const element = host.focused_();
      const box = open_box(element);
      return box && run_command(window, element as HTMLElement, box, command, text);
    },
  };
  // The `vim` bundle calls it to load this bundle. Loading is all it does.
  host.register_handler_("vim_rich.ready", () => {});
}

const host = page.desertfox_host;
if (!page.desertfox_rich && host) start(host);
