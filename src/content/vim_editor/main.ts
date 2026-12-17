// The `vim_editor` bundle: vim mode in a code editor that keeps its own text, such as CodeMirror 5. It reads and edits the editor through its own model (`box.ts`, one adapter per editor in this folder). The `vim` bundle reads it through `window.desertfox_editor`, and its `vim.start` loads this bundle first. Behavior is in `docs/design/keys.md`, section "Vim mode".

import type { PageHostApi } from "../bundle_host.ts";
import { accepts, create_editor_box, run_editor_command } from "./box.ts";
import type { Adapter, EditorBox } from "./box.ts";
import { cm5 } from "./cm5.ts";
import { editor_of } from "./find.ts";
import type { EditorKind } from "./find.ts";

type EditorWindow = { desertfox_host?: PageHostApi; desertfox_editor?: { box_: (field: Element) => EditorBox | undefined; exec_: (command: "insertText" | "delete" | "undo" | "redo", text?: string) => boolean | undefined } };
const page = window as unknown as EditorWindow;

const ADAPTERS: Record<EditorKind, Adapter<never>> = { cm5: cm5 as unknown as Adapter<never> };

function start(host: PageHostApi): void {
  const boxes = new WeakMap<Element, EditorBox>();
  page.desertfox_editor = {
    // The box of the editor around a field, the same object for each call on one editor. A refusing editor (no instance, read-only, its own vim on, too large) has no box, and `vim.start` ends the mode there with no message, so the field types as plain insert. The `vim` bundle asks only for fields inside an editor.
    box_: (field) => {
      const found = editor_of(field);
      if (!found || !accepts(ADAPTERS[found.kind], found.root)) return undefined;
      let box = boxes.get(found.root);
      if (!box) boxes.set(found.root, (box = create_editor_box(ADAPTERS[found.kind], found.root)));
      return box;
    },
    // Undefined when the focus is in no open editor, so the `vim` bundle runs the next edit command.
    exec_: (command, text) => {
      const found = editor_of(host.focused_());
      return found && boxes.has(found.root) ? run_editor_command(ADAPTERS[found.kind], found.root, command, text) : undefined;
    },
  };
  // The `vim` bundle calls it to load this bundle. Loading is all it does.
  host.register_handler_("vim_editor.ready", () => {});
}

const host = page.desertfox_host;
if (!page.desertfox_editor && host) start(host);
