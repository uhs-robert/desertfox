// The CodeMirror 5 adapter. The instance hangs on the root as the `CodeMirror` property, so no page global is needed.

import type { Adapter } from "./box.ts";
import { into_page, page_of } from "./page_value.ts";

type Pos = { line: number; ch: number };
type Cm5 = {
  getValue: () => string;
  listSelections: () => { anchor: Pos; head: Pos }[];
  getCursor: (which: "anchor" | "head") => Pos;
  setSelections: (ranges: { anchor: Pos; head: Pos }[], primary: number) => void;
  indexFromPos: (pos: Pos) => number;
  posFromIndex: (index: number) => Pos;
  // The origin has no `+` or `*` prefix, so CodeMirror never merges this change into the one before it: one engine edit is one undo step.
  replaceRange: (text: string, from: Pos, to: Pos, origin: string) => void;
  undo: () => void;
  redo: () => void;
  getOption: (name: "readOnly" | "keyMap") => unknown;
};

// A position of the page, read and made again here: the page call takes only the copy that `into_page` made.
const plain = ({ line, ch }: Pos): Pos => ({ line, ch });
const to_page = (pos: Pos): Pos => into_page(plain(pos));
const key_of = (pos: Pos): string => pos.line + ":" + pos.ch;

export const cm5: Adapter<Cm5> = {
  find: (root) => page_of<{ CodeMirror?: Cm5 }>(root)?.CodeMirror,
  text: (editor) => editor.getValue(),
  selection: (editor) => ({ anchor: editor.indexFromPos(to_page(editor.getCursor("anchor"))), head: editor.indexFromPos(to_page(editor.getCursor("head"))) }),
  // Only the primary selection changes: `getCursor` names it, and the list, which is in document order, is searched for its head. The other cursors go back as they were, in one copy that `into_page` makes.
  select: (editor, anchor, head) => {
    const ranges = [...editor.listSelections()];
    const primary = key_of(editor.getCursor("head"));
    const at = Math.max(0, ranges.findIndex((range) => key_of(range.head) === primary));
    ranges[at] = { anchor: editor.posFromIndex(anchor), head: editor.posFromIndex(head) };
    editor.setSelections(into_page(ranges.map((range) => ({ anchor: plain(range.anchor), head: plain(range.head) }))), at);
  },
  replace: (editor, start, end, text) => editor.replaceRange(text, to_page(editor.posFromIndex(start)), to_page(editor.posFromIndex(end)), "desertfox"),
  undo: (editor) => editor.undo(),
  redo: (editor) => editor.redo(),
  read_only: (editor) => !!editor.getOption("readOnly"),
  own_vim: (editor) => /^vim/.test(String(editor.getOption("keyMap"))),
};
