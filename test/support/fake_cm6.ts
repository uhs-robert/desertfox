// A stand-in for a CodeMirror 6 view and the page boundary around it. A spec that the content script made is refused unless `cloneInto` copied it, and a selection is refused unless the page's own class made it. The history joins a change by its user event, as `history()` of @codemirror/commands does, and it answers only to the keys of `historyKeymap`.

import { require_page_object } from "./fake_cm5.ts";

type Range = { anchor: number; head: number };
type Spec = { changes?: { from: number; to: number; insert: string }; selection?: FakeSelection; userEvent?: string; scrollIntoView?: boolean };
type Entry = { doc: FakeDoc; selection: FakeSelection };

const JOINABLE = /^(input\.type|delete)($|\.)/;

class FakeDoc {
  private text: string;
  constructor(text: string) {
    this.text = text;
  }
  get length(): number {
    return this.text.length;
  }
  toString(): string {
    return this.text;
  }
}

class FakeSelection {
  ranges: Range[];
  static range(anchor: number, head: number): Range {
    return { anchor, head };
  }
  constructor(ranges: Range[]) {
    this.ranges = ranges;
  }
  get main(): Range {
    return this.ranges[0]!;
  }
  replaceRange(range: Range): FakeSelection {
    return new FakeSelection([range, ...this.ranges.slice(1)]);
  }
}

export class FakeCm6 {
  state: { doc: FakeDoc; selection: FakeSelection; readOnly: boolean; lineBreak: string };
  // False on a page with no `historyKeymap`, where no key undoes.
  binds_history = true;
  // An edit that the page's own filter drops.
  drops_edits = false;
  done: Entry[] = [];
  undone: Entry[] = [];
  keys: { key: string; keyCode: number; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }[] = [];
  scrolled = 0;
  private joins = false;

  constructor(text: string) {
    this.state = { doc: new FakeDoc(text), selection: new FakeSelection([{ anchor: 0, head: 0 }]), readOnly: false, lineBreak: "\n" };
  }

  get text(): string {
    return this.state.doc.toString();
  }

  contentDOM = {
    dispatchEvent: (event: FakeCm6["keys"][number]): boolean => {
      this.keys.push(event);
      if (!this.binds_history || !(event.ctrlKey || event.metaKey)) return true;
      if (event.key === "z" && !event.shiftKey) this.step(this.done, this.undone);
      else this.step(this.undone, this.done);
      return false;
    },
  };

  dispatch(spec: Spec): void {
    require_page_object(spec, "changes");
    const before = { doc: this.state.doc, selection: this.state.selection };
    if (spec.changes && !this.drops_edits) {
      const { from, to, insert } = spec.changes;
      if (!(this.joins && (!spec.userEvent || JOINABLE.test(spec.userEvent)))) this.done.push(before);
      this.undone = [];
      this.joins = true;
      const text = this.text.slice(0, from) + insert.replaceAll(this.state.lineBreak, "\n") + this.text.slice(to);
      const shift = (at: number) => (at >= to ? at - (to - from) + insert.length : Math.min(at, from));
      this.state = { ...this.state, doc: new FakeDoc(text), selection: new FakeSelection(this.state.selection.ranges.map(({ anchor, head }) => ({ anchor: shift(anchor), head: shift(head) }))) };
    }
    if (spec.selection) {
      if (!(spec.selection instanceof FakeSelection)) throw new TypeError("the selection is no EditorSelection");
      if (spec.selection.ranges.some(({ anchor, head }) => Math.max(anchor, head) > this.state.doc.length)) throw new RangeError("Selection points outside of document");
      this.state = { ...this.state, selection: spec.selection };
    }
    if (spec.scrollIntoView) this.scrolled++;
  }

  private step(from: Entry[], to: Entry[]): void {
    const entry = from.pop();
    if (!entry) return;
    to.push({ doc: this.state.doc, selection: this.state.selection });
    this.state = { ...this.state, ...entry };
    this.joins = false;
  }
}

// The `.cm-content` of an editor, with its view under the name of one version of the library.
export const fake_cm6_root = (editor?: FakeCm6, name: "cmTile" | "cmView" = "cmTile"): Element => ({ wrappedJSObject: editor ? { [name]: { view: editor } } : {}, matches: (selector: string) => selector === ".cm-content" }) as unknown as Element;

// The key event and the platform, which Node has no page for.
export const install_key_globals = (platform = "Linux x86_64"): void => {
  Object.defineProperty(globalThis, "navigator", { value: { platform }, configurable: true });
  Object.assign(globalThis, {
    KeyboardEvent: class {
      constructor(type: string, init: object) {
        Object.assign(this, { type }, init);
      }
    },
  });
};
