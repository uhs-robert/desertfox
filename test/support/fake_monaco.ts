// A stand-in for the Monaco global of a page and its editors. Objects that the content script made are refused unless `cloneInto` copied them, the page's own positions and selections need no copy, and an edit joins the open undo element until `pushUndoStop` closes it, as Monaco's does.

import { as_page, require_page_object } from "./fake_cm5.ts";

type Pos = { lineNumber: number; column: number };
type Range = { anchor: number; head: number };
type Entry = { text: string };

export const READ_ONLY_OPTION = 92;

// The page's own `Selection`: the anchor and the position of the cursor.
export class FakeSelection {
  start: Pos;
  end: Pos;
  constructor(anchor_line: number, anchor_column: number, line: number, column: number) {
    this.start = as_page({ lineNumber: anchor_line, column: anchor_column });
    this.end = as_page({ lineNumber: line, column });
    as_page(this);
  }
  getSelectionStart = (): Pos => this.start;
  getPosition = (): Pos => this.end;
}

export class FakeMonacoEditor {
  text: string;
  // The primary selection first.
  ranges: Range[] = [{ anchor: 0, head: 0 }];
  focused = true;
  read_only = false;
  // Each element is the text before it, and `open` says that the last one still takes edits.
  elements: Entry[] = [];
  undone: Entry[] = [];
  open = false;
  stops = 0;

  constructor(text: string) {
    this.text = text;
  }

  hasTextFocus = (): boolean => this.focused;

  getOption = (option: number): boolean => option === READ_ONLY_OPTION && this.read_only;

  getModel = () => ({
    getValue: (): string => this.text,
    getOffsetAt: (pos: Pos): number => {
      require_page_object(pos, "lineNumber");
      const lines = this.text.split("\n");
      let index = 0;
      for (let line = 1; line < pos.lineNumber; line++) index += lines[line - 1]!.length + 1;
      return index + pos.column - 1;
    },
    getPositionAt: (index: number): Pos => this.pos_of(index),
  });

  getSelections = () =>
    as_page(
      this.ranges.map((range) => {
        const anchor = this.pos_of(range.anchor);
        const head = this.pos_of(range.head);
        return new FakeSelection(anchor.lineNumber, anchor.column, head.lineNumber, head.column);
      }),
    );

  setSelections = (selections: FakeSelection[]): void => {
    this.ranges = selections.map((selection) => ({ anchor: this.getModel().getOffsetAt(selection.start), head: this.getModel().getOffsetAt(selection.end) }));
  };

  executeEdits = (_source: string, edits: { range: { start: Pos; end: Pos }; text: string }[]): void => {
    require_page_object(edits, "range");
    const [edit] = edits;
    const start = this.getModel().getOffsetAt(edit!.range.start);
    const end = this.getModel().getOffsetAt(edit!.range.end);
    if (!this.open) this.elements.push({ text: this.text });
    this.open = true;
    this.undone = [];
    this.text = this.text.slice(0, start) + edit!.text + this.text.slice(end);
    const shift = (at: number) => (at >= end ? at - (end - start) + edit!.text.length : at);
    this.ranges = this.ranges.map((range) => ({ anchor: shift(range.anchor), head: shift(range.head) }));
  };

  pushUndoStop = (): void => {
    this.open = false;
    this.stops += 1;
  };

  trigger = (_source: string, command: string, _args: null): void => {
    const from = command === "undo" ? this.elements : this.undone;
    const to = command === "undo" ? this.undone : this.elements;
    const entry = from.pop();
    if (!entry) return;
    to.push({ text: this.text });
    this.text = entry.text;
    this.open = false;
  };

  private pos_of(index: number): Pos {
    const before = this.text.slice(0, index).split("\n");
    return as_page({ lineNumber: before.length, column: before.at(-1)!.length + 1 });
  }
}

// The `monaco` global, as a page exposes it: the editors, the readOnly option number, and the page's own `Selection` and `Range` classes. A selection or a range keeps a start and an end position.
export const fake_monaco_global = (editors: FakeMonacoEditor[]) => ({
  editor: { getEditors: () => as_page([...editors]), EditorOption: { readOnly: READ_ONLY_OPTION } },
  Selection: FakeSelection,
  Range: {
    fromPositions: (from: Pos, to: Pos) => as_page({ start: from, end: to }),
  },
});

// Any element of a Monaco page: Monaco has no property on its root, so the editor comes from the global.
export const fake_monaco_root = (): Element => ({ wrappedJSObject: {}, matches: (selector: string) => selector === ".monaco-editor" }) as unknown as Element;
