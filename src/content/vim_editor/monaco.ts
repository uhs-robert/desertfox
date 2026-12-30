// The Monaco adapter. A page that exposes the `monaco` global lists its editors, and the one with the text focus is the one that vim mode drives. Positions and selections come from the page's own classes, so they need no copy.

import type { Adapter } from "./box.ts";
import { into_page, page_window } from "./page_value.ts";

type Pos = object;
type Monaco = {
  hasTextFocus: () => boolean;
  getModel: () => { getValue: () => string; getOffsetAt: (pos: Pos) => number; getPositionAt: (index: number) => Pos };
  getSelections: () => { getSelectionStart: () => Pos; getPosition: () => Pos }[];
  setSelections: (selections: object[]) => void;
  executeEdits: (source: string, edits: { range: object; text: string }[]) => void;
  pushUndoStop: () => void;
  trigger: (source: string, command: "undo" | "redo", args: null) => void;
  getOption: (option: number) => unknown;
};
type MonacoGlobal = { editor: { getEditors: () => Monaco[]; EditorOption: { readOnly: number } }; Selection: new (anchor_line: number, anchor_column: number, line: number, column: number) => object; Range: { fromPositions: (from: Pos, to: Pos) => object } };
const global_monaco = () => page_window<{ monaco?: MonacoGlobal }>().monaco;

const offset_of = (editor: Monaco, pos: Pos): number => editor.getModel().getOffsetAt(pos);
const pos_of = (editor: Monaco, index: number): Pos => editor.getModel().getPositionAt(index);

export const monaco: Adapter<Monaco> = {
  find_: () => [...(global_monaco()?.editor.getEditors() ?? [])].find((editor) => editor.hasTextFocus()),
  text_: (editor) => editor.getModel().getValue(),
  // The first selection is the primary one.
  selection_: (editor) => {
    const primary = editor.getSelections()[0]!;
    return { anchor_: offset_of(editor, primary.getSelectionStart()), head_: offset_of(editor, primary.getPosition()) };
  },
  select_: (editor, anchor, head) => {
    const from = pos_of(editor, anchor) as { lineNumber: number; column: number };
    const to = pos_of(editor, head) as { lineNumber: number; column: number };
    const all = editor.getSelections();
    all[0] = new (global_monaco()!.Selection)(from.lineNumber, from.column, to.lineNumber, to.column) as never;
    editor.setSelections(all);
  },
  // The undo stops before and after make this edit a step of its own, apart from the typing next to it.
  replace_: (editor, start, end, text) => {
    editor.pushUndoStop();
    editor.executeEdits("desertfox", into_page([{ range: global_monaco()!.Range.fromPositions(pos_of(editor, start), pos_of(editor, end)), text }]));
    editor.pushUndoStop();
  },
  history_: (editor, direction) => editor.trigger("keyboard", direction, null),
  read_only_: (editor) => !!editor.getOption(global_monaco()!.editor.EditorOption.readOnly),
};
