// The Ace adapter. The instance hangs on the root as `env.editor`. `ace.edit(root)` is the skipped obvious route: on a root with no `env` it builds a second editor over the page's own.

import type { Adapter } from "./box.ts";
import { into_page, page_of } from "./page_value.ts";

type Pos = { row: number; column: number };
type SavedRange = { start: Pos; end: Pos; isBackwards: boolean };
type Ace = {
  getValue: () => string;
  getReadOnly: () => boolean;
  undo: () => void;
  redo: () => void;
  selection: { getSelectionAnchor: () => Pos; getSelectionLead: () => Pos; toJSON: () => SavedRange | SavedRange[]; fromJSON: (data: SavedRange | SavedRange[]) => void };
  session: { mergeUndoDeltas: boolean; doc: { positionToIndex: (pos: Pos) => number; indexToPosition: (index: number, start: number) => Pos }; replace: (range: { start: Pos; end: Pos }, text: string) => void };
};

const index_of = (editor: Ace, pos: Pos): number => editor.session.doc.positionToIndex(pos);
const pos_of = (editor: Ace, index: number): Pos => editor.session.doc.indexToPosition(index, 0);

export const ace: Adapter<Ace> = {
  find_: (root) => page_of<{ env?: { editor?: Ace } }>(root)?.env?.editor,
  text_: (editor) => editor.getValue(),
  selection_: (editor) => ({ anchor_: index_of(editor, editor.selection.getSelectionAnchor()), head_: index_of(editor, editor.selection.getSelectionLead()) }),
  // `toJSON` and `fromJSON` take the page's own list of ranges, the primary one first, so the other cursors stay.
  select_: (editor, anchor, head) => {
    const data = editor.selection.toJSON();
    const primary = Array.isArray(data) ? data[0]! : data;
    primary.start = pos_of(editor, Math.min(anchor, head));
    primary.end = pos_of(editor, Math.max(anchor, head));
    primary.isBackwards = head < anchor;
    editor.selection.fromJSON(data);
  },
  // Ace joins an edit to the one before it while `mergeUndoDeltas` is on, and the flag stays on until a timer of its own turns it off. Edits that follow each other fast would be one undo step, so each starts a new group.
  replace_: (editor, start, end, text) => {
    editor.session.mergeUndoDeltas = false;
    editor.session.replace(into_page({ start: pos_of(editor, start), end: pos_of(editor, end) }), text);
  },
  history_: (editor, direction) => editor[direction](),
  read_only_: (editor) => editor.getReadOnly(),
};
