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
const to_page = (pos: Pos): Pos => into_page({ line: pos.line, ch: pos.ch });
const plain = (pos: Pos): Pos => ({ line: pos.line, ch: pos.ch });

// The primary selection is the one that `getCursor` reports. `listSelections` is in document order, so the primary is found in it by its ends.
const primary_of = (editor: Cm5, ranges: { anchor: Pos; head: Pos }[]): number => {
  const [anchor, head] = [editor.getCursor("anchor"), editor.getCursor("head")];
  const same = (a: Pos, b: Pos) => a.line === b.line && a.ch === b.ch;
  return Math.max(0, ranges.findIndex((range) => same(range.anchor, anchor) && same(range.head, head)));
};

export const cm5: Adapter<Cm5> = {
  find: (root) => page_of<{ CodeMirror?: Cm5 }>(root)?.CodeMirror,
  text: (editor) => editor.getValue(),
  selection: (editor) => {
    return { anchor: editor.indexFromPos(to_page(editor.getCursor("anchor"))), head: editor.indexFromPos(to_page(editor.getCursor("head"))) };
  },
  // Only the primary selection changes. The other cursors go back as they were, in one copy that `into_page` makes.
  select: (editor, anchor, head) => {
    const ranges = editor.listSelections();
    const at = primary_of(editor, ranges);
    const next = ranges.map((range, index) => (index === at ? { anchor: plain(editor.posFromIndex(anchor)), head: plain(editor.posFromIndex(head)) } : { anchor: plain(range.anchor), head: plain(range.head) }));
    editor.setSelections(into_page(next), at);
  },
  replace: (editor, start, end, text) => editor.replaceRange(text, to_page(editor.posFromIndex(start)), to_page(editor.posFromIndex(end)), "desertfox"),
  undo: (editor) => editor.undo(),
  redo: (editor) => editor.redo(),
  read_only: (editor) => !!editor.getOption("readOnly"),
  own_vim: (editor) => /^vim/.test(String(editor.getOption("keyMap"))),
};
