// The CodeMirror 5 adapter. The instance hangs on the root as the `CodeMirror` property, so no page global is needed.

import type { Adapter } from "./box.ts";
import { into_page, page_of } from "./page_value.ts";

type Pos = { line: number; ch: number };
type Cm5 = {
  getValue: () => string;
  listSelections: () => { anchor: Pos; head: Pos }[];
  indexFromPos: (pos: Pos) => number;
  posFromIndex: (index: number) => Pos;
  setSelection: (anchor: Pos, head: Pos) => void;
  // The origin has no `+` or `*` prefix, so CodeMirror never merges this change into the one before it: one engine edit is one undo step.
  replaceRange: (text: string, from: Pos, to: Pos, origin: string) => void;
  undo: () => void;
  redo: () => void;
  getOption: (name: "readOnly" | "keyMap") => unknown;
};

// A position of the page, read and made again here: the page call takes only the copy that `into_page` made.
const to_page = (pos: Pos): Pos => into_page({ line: pos.line, ch: pos.ch });
const pos_at = (editor: Cm5, index: number): Pos => to_page(editor.posFromIndex(index));

export const cm5: Adapter<Cm5> = {
  find: (root) => page_of<{ CodeMirror?: Cm5 }>(root)?.CodeMirror,
  text: (editor) => editor.getValue(),
  selection: (editor) => {
    const { anchor, head } = editor.listSelections()[0]!;
    return { anchor: editor.indexFromPos(to_page(anchor)), head: editor.indexFromPos(to_page(head)) };
  },
  select: (editor, anchor, head) => editor.setSelection(pos_at(editor, anchor), pos_at(editor, head)),
  replace: (editor, start, end, text) => editor.replaceRange(text, pos_at(editor, start), pos_at(editor, end), "desertfox"),
  undo: (editor) => editor.undo(),
  redo: (editor) => editor.redo(),
  read_only: (editor) => !!editor.getOption("readOnly"),
  own_vim: (editor) => /^vim/.test(String(editor.getOption("keyMap"))),
};
