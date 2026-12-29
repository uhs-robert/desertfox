// The `vim_editor` bundle: vim mode in a code editor that keeps its own text, such as CodeMirror 5, CodeMirror 6, Ace or Monaco, and in a Slate editor. It reads and edits the editor through its own model (`box.ts`, one adapter per editor in this folder). The `vim` bundle reads it through `window.desertfox_editor`, and its `vim.start` loads this bundle first. Behavior is in `docs/design/keys.md`, section "Vim mode".

import type { PageHostApi } from "../bundle_host.ts";
import { SLATE_HOST } from "../editor_roots.ts";
import { accepts, create_editor_box, run_editor_command } from "./box.ts";
import type { EditorBox } from "./box.ts";
import { editor_of } from "./find.ts";

type EditorWindow = { desertfox_insert?: { insert_: () => { inputs: number } | undefined }; desertfox_host?: PageHostApi; desertfox_editor?: { box_: (field: Element) => EditorBox | undefined; exec_: (command: "insertText" | "delete" | "undo" | "redo", text?: string) => boolean | undefined } };
const page = window as unknown as EditorWindow;

function start(host: PageHostApi): void {
  const boxes = new WeakMap<Element, EditorBox>();
  page.desertfox_editor = {
    // The box of the editor around a field, the same object for each call on one editor. A refusing editor (no instance, read-only, too large) has no box, and `vim.start` ends the mode there with no message, so the field types as plain insert. The `vim` bundle asks only for fields inside an editor.
    box_: (field) => {
      const found = editor_of(field);
      if (!found || !accepts(found.adapter, found.root)) return undefined;
      let box = boxes.get(found.root);
      if (!box) boxes.set(found.root, (box = create_editor_box(found.adapter, found.root)));
      return box;
    },
    // Undefined when the focus is in no open editor, so the `vim` bundle runs the next edit command.
    exec_: (command, text) => {
      const found = editor_of(host.focused_());
      const box = found && boxes.get(found.root);
      return box && run_editor_command(found.adapter, found.root, command, text, box);
    },
  };
  // Slate cancels the typing it takes, so no `input` event follows for the session to count. Its insert counts the events here, and an undo then knows how many steps it can be.
  window.addEventListener("beforeinput", () => {
    const insert = host.focused_()?.matches(SLATE_HOST) && page.desertfox_insert?.insert_();
    if (insert) insert.inputs++;
  }, true);
  // The `vim` bundle calls it to load this bundle. Loading is all it does.
  host.register_handler_("vim_editor.ready", () => {});
}

const host = page.desertfox_host;
if (!page.desertfox_editor && host) start(host);
