// A stand-in for a CodeMirror 5 instance and the page boundary around it. Objects made in the "content script" are refused when passed into a page call unless `cloneInto` made them, as Firefox refuses them. Its history merges a change only when the origin starts with `+` and repeats, so a test sees how many undo steps an edit made.

const made_by_page = new WeakSet<object>();

// `cloneInto` as Firefox gives it to a content script: a copy that the page accepts.
export const fake_clone_into = <Value extends object>(value: Value): Value => {
  const copy = { ...value };
  made_by_page.add(copy);
  return copy;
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
    return [{ anchor: this.pos_of(this.anchor), head: this.pos_of(this.head) }];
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

  setSelection(anchor: Pos, head: Pos): void {
    this.anchor = this.indexFromPos(anchor);
    this.head = this.indexFromPos(head);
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
export const fake_root = (editor?: FakeCm5): Element => ({ wrappedJSObject: editor ? { CodeMirror: editor } : {} }) as unknown as Element;
