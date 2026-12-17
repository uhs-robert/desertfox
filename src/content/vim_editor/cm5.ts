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
  getOption: (name: "readOnly") => unknown;
};

// A position of the page as a plain copy, as `cloneInto` needs it.
const plain = ({ line, ch }: Pos): Pos => ({ line, ch });
const key_of = (pos: Pos): string => pos.line + ":" + pos.ch;

export const cm5: Adapter<Cm5> = {
  find_: (root) => page_of<{ CodeMirror?: Cm5 }>(root)?.CodeMirror,
  text_: (editor) => editor.getValue(),
  selection_: (editor) => ({ anchor_: editor.indexFromPos(editor.getCursor("anchor")), head_: editor.indexFromPos(editor.getCursor("head")) }),
  // Only the primary selection changes: `getCursor` names it, and the list, which is in document order, is searched for its head. The list goes back as one `into_page` copy of plain ranges. `listSelections` hands out the editor's own array, so the page's list is copied and never written.
  select_: (editor, anchor, head) => {
    const ranges = [...editor.listSelections()];
    const primary = key_of(editor.getCursor("head"));
    const at = Math.max(0, ranges.findIndex((range) => key_of(range.head) === primary));
    ranges[at] = { anchor: editor.posFromIndex(anchor), head: editor.posFromIndex(head) };
    editor.setSelections(into_page(ranges.map((range) => ({ anchor: plain(range.anchor), head: plain(range.head) }))), at);
  },
  replace_: (editor, start, end, text) => editor.replaceRange(text, editor.posFromIndex(start), editor.posFromIndex(end), "desertfox"),
  history_: (editor, direction) => editor[direction](),
  read_only_: (editor) => !!editor.getOption("readOnly"),
};
