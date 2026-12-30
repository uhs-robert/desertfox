// A stand-in for a CodeMirror 5 instance and the page boundary around it. Objects made in the "content script" are refused when passed into a page call unless `cloneInto` made them, as Firefox refuses them. Its history merges a change only when the origin starts with `+` and repeats, so a test sees how many undo steps an edit made.

const made_by_page = new WeakSet<object>();

// `cloneInto` as Firefox gives it to a content script: a copy that the page accepts.
export const fake_clone_into = <Value extends object>(value: Value): Value => {
  const copy = (Array.isArray(value) ? [...value] : { ...value }) as Record<string, unknown>;
  for (const [key, inner] of Object.entries(copy)) if (inner && typeof inner === "object") copy[key] = fake_clone_into(inner);
  made_by_page.add(copy);
  return copy as Value;
};

// An object that the page made, and the page's refusal of any other: a plain object from the content script has no access.
export const as_page = <Value extends object>(value: Value): Value => (made_by_page.add(value), value);
export const require_page_object = (value: object, what: string): void => {
  if (!made_by_page.has(value)) throw new Error(`Permission denied to access property "${what}"`);
};

export const install_page_globals = (): void => {
  Object.assign(globalThis, { cloneInto: fake_clone_into });
};

type Pos = { line: number; ch: number };
const page_pos = (line: number, ch: number): Pos => {
  const pos = { line, ch };
  made_by_page.add(pos);
  return pos;
};
const check_page_object = (pos: Pos): void => {
  if (!made_by_page.has(pos)) throw new Error('Permission denied to access property "line"');
};

type Entry = { text: string; anchor: number; head: number };

export class FakeCm5 {
  text: string;
  anchor = 0;
  head = 0;
  // Cursors other than the primary one, as flat ranges. They move with the text as CodeMirror's do.
  others: { anchor: number; head: number }[] = [];
  read_only: boolean | "nocursor" = false;
  key_map = "default";
  // The states before each undo step, and before each undone step.
  done: Entry[] = [];
  undone: Entry[] = [];
  last_origin = "";

  constructor(text: string) {
    this.text = text;
  }

  getValue(): string {
    return this.text;
  }

  listSelections() {
    const all = [{ anchor: this.anchor, head: this.head, primary: true }, ...this.others.map((other) => ({ ...other, primary: false }))].sort((a, b) => Math.min(a.anchor, a.head) - Math.min(b.anchor, b.head));
    return all.map((range) => ({ anchor: this.pos_of(range.anchor), head: this.pos_of(range.head) }));
  }

  getCursor(which: "anchor" | "head"): Pos {
    return this.pos_of(which === "anchor" ? this.anchor : this.head);
  }

  indexFromPos(pos: Pos): number {
    check_page_object(pos);
    const lines = this.text.split("\n");
    let index = 0;
    for (let line = 0; line < pos.line; line++) index += lines[line]!.length + 1;
    return index + pos.ch;
  }

  posFromIndex(index: number): Pos {
    return this.pos_of(index);
  }

  setSelections(ranges: { anchor: Pos; head: Pos }[], primary: number): void {
    const flat = ranges.map((range) => ({ anchor: this.indexFromPos(range.anchor), head: this.indexFromPos(range.head) }));
    ({ anchor: this.anchor, head: this.head } = flat[primary]!);
    this.others = flat.filter((_range, index) => index !== primary);
  }

  replaceRange(text: string, from: Pos, to: Pos, origin: string): void {
    const start = this.indexFromPos(from);
    const end = this.indexFromPos(to);
    if (text === "" && start === end) return;
    const merges = origin.startsWith("+") && origin === this.last_origin && this.done.length > 0;
    if (!merges) this.done.push({ text: this.text, anchor: this.anchor, head: this.head });
    this.undone = [];
    this.last_origin = origin;
    this.text = this.text.slice(0, start) + text + this.text.slice(end);
    const shift = (at: number) => (at >= end ? at - (end - start) + text.length : at);
    this.others = this.others.map((other) => ({ anchor: shift(other.anchor), head: shift(other.head) }));
    this.anchor = this.head = start + text.length;
  }

  undo(): void {
    this.step(this.done, this.undone);
  }

  redo(): void {
    this.step(this.undone, this.done);
  }

  getOption(name: string): unknown {
    return name === "readOnly" ? this.read_only : name === "keyMap" ? this.key_map : undefined;
  }

  private step(from: Entry[], to: Entry[]): void {
    const entry = from.pop();
    if (!entry) return;
    to.push({ text: this.text, anchor: this.anchor, head: this.head });
    ({ text: this.text, anchor: this.anchor, head: this.head } = entry);
    this.last_origin = "";
  }

  private pos_of(index: number): Pos {
    const before = this.text.slice(0, index).split("\n");
    return page_pos(before.length - 1, before.at(-1)!.length);
  }
}

// The root element of an editor, with the instance on it as a page property.
export const fake_root = (editor?: FakeCm5): Element => ({ wrappedJSObject: editor ? { CodeMirror: editor } : {}, matches: () => false }) as unknown as Element;
