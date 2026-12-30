// A stand-in for an Ace instance and the page boundary around it. Objects that the content script made are refused unless `cloneInto` copied them. Ace joins an edit to the one before it while `session.mergeUndoDeltas` is on, and turns it on after each edit, as the real session does until its own timer ends it.

import { as_page, require_page_object } from "./fake_cm5.ts";

type Pos = { row: number; column: number };
type Saved = { start: Pos; end: Pos; isBackwards: boolean };
type Entry = { text: string; anchor: number; head: number };

export class FakeAce {
  text: string;
  anchor = 0;
  head = 0;
  // Cursors other than the primary one, as flat ranges.
  others: { anchor: number; head: number }[] = [];
  read_only = false;
  handler_id = "ace/keyboard/ace";
  done: Entry[][] = [];
  undone: Entry[][] = [];
  session = {
    mergeUndoDeltas: false,
    doc: {
      positionToIndex: (pos: Pos): number => {
        require_page_object(pos, "row");
        const lines = this.text.split("\n");
        let index = 0;
        for (let row = 0; row < pos.row; row++) index += lines[row]!.length + 1;
        return index + pos.column;
      },
      indexToPosition: (index: number, _start: number): Pos => this.pos_of(index),
    },
    replace: (range: { start: Pos; end: Pos }, text: string): void => {
      require_page_object(range, "start");
      const start = this.session.doc.positionToIndex(range.start);
      const end = this.session.doc.positionToIndex(range.end);
      const entry = { text: this.text, anchor: this.anchor, head: this.head };
      if (this.session.mergeUndoDeltas && this.done.length > 0) this.done.at(-1)!.push(entry);
      else this.done.push([entry]);
      this.session.mergeUndoDeltas = true;
      this.undone = [];
      this.text = this.text.slice(0, start) + text + this.text.slice(end);
      const shift = (at: number) => (at >= end ? at - (end - start) + text.length : at);
      this.others = this.others.map((other) => ({ anchor: shift(other.anchor), head: shift(other.head) }));
      this.anchor = this.head = start + text.length;
    },
  };
  selection = {
    getSelectionAnchor: (): Pos => this.pos_of(this.anchor),
    getSelectionLead: (): Pos => this.pos_of(this.head),
    // The page's own list: the primary range first, then the others.
    toJSON: (): Saved | Saved[] => {
      const saved = (range: { anchor: number; head: number }): Saved => as_page({ start: this.pos_of(Math.min(range.anchor, range.head)), end: this.pos_of(Math.max(range.anchor, range.head)), isBackwards: range.head < range.anchor });
      const all = [saved({ anchor: this.anchor, head: this.head }), ...this.others.map(saved)];
      return this.others.length ? as_page(all) : all[0]!;
    },
    fromJSON: (data: Saved | Saved[]): void => {
      const all = Array.isArray(data) ? data : [data];
      const flat = all.map((range) => {
        const start = this.session.doc.positionToIndex(range.start);
        const end = this.session.doc.positionToIndex(range.end);
        return range.isBackwards ? { anchor: end, head: start } : { anchor: start, head: end };
      });
      ({ anchor: this.anchor, head: this.head } = flat[0]!);
      this.others = flat.slice(1);
    },
  };

  constructor(text: string) {
    this.text = text;
  }

  getValue(): string {
    return this.text;
  }

  getReadOnly(): boolean {
    return this.read_only;
  }

  getKeyboardHandler() {
    return { $id: this.handler_id };
  }

  undo(): void {
    this.step(this.done, this.undone);
  }

  redo(): void {
    this.step(this.undone, this.done);
  }

  private step(from: Entry[][], to: Entry[][]): void {
    const group = from.pop();
    if (!group) return;
    to.push([{ text: this.text, anchor: this.anchor, head: this.head }]);
    ({ text: this.text, anchor: this.anchor, head: this.head } = group[0]!);
    this.session.mergeUndoDeltas = false;
  }

  private pos_of(index: number): Pos {
    const before = this.text.slice(0, index).split("\n");
    return as_page({ row: before.length - 1, column: before.at(-1)!.length });
  }
}

// The root element of an editor, with the instance on it as `env.editor`, as `ace.edit` leaves it.
export const fake_ace_root = (editor?: FakeAce): Element => ({ wrappedJSObject: editor ? { env: { editor } } : {}, matches: (selector: string) => selector === ".ace_editor" }) as unknown as Element;
