// The box of a code editor for the `vim` bundle: the same `TextBox` shape a textarea has, read and edited through an adapter. The editor keeps its own text, so the box never writes its hidden textarea.

// The part of a textarea that the `vim` bundle reads, which `TextBox` in its `direct_adapter.ts` has too. A bundle folder imports no other bundle, so the shape is written out here and the two match by their types.
export type EditorBox = {
  readonly value: string;
  readonly selectionStart: number;
  readonly selectionEnd: number;
  readonly selectionDirection: "forward" | "backward";
  readonly readOnly: boolean;
  maxLength: number;
  localName: string;
  setSelectionRange: (start: number, end: number, direction?: "forward" | "backward") => void;
};

// What each editor kind gives: the instance behind a root, and the reads and edits on it. Indexes are flat UTF-16 offsets into the text.
export type Adapter<Editor> = {
  find: (root: Element) => Editor | undefined;
  text: (editor: Editor) => string;
  selection: (editor: Editor) => { anchor: number; head: number };
  select: (editor: Editor, anchor: number, head: number) => void;
  replace: (editor: Editor, start: number, end: number, text: string) => void;
  undo: (editor: Editor) => void;
  redo: (editor: Editor) => void;
  read_only: (editor: Editor) => boolean;
  own_vim: (editor: Editor) => boolean;
};

// Each key reads the whole text, so a larger document is left to the editor.
export const MAX_TEXT_LENGTH = 1_000_000;

// An editor the mode can drive: it has an instance, takes edits, runs no vim of its own and is not too large.
export function accepts<Editor>(adapter: Adapter<Editor>, root: Element): boolean {
  const editor = adapter.find(root);
  return !!editor && !adapter.read_only(editor) && !adapter.own_vim(editor) && adapter.text(editor).length <= MAX_TEXT_LENGTH;
}

const range_of = <Editor>(adapter: Adapter<Editor>, editor: Editor) => {
  const { anchor, head } = adapter.selection(editor);
  return { start: Math.min(anchor, head), end: Math.max(anchor, head), backward: head < anchor };
};

export function create_editor_box<Editor>(adapter: Adapter<Editor>, root: Element): EditorBox {
  const editor = (): Editor => adapter.find(root)!;
  return {
    get value() {
      return adapter.text(editor());
    },
    get selectionStart() {
      return range_of(adapter, editor()).start;
    },
    get selectionEnd() {
      return range_of(adapter, editor()).end;
    },
    get selectionDirection() {
      return range_of(adapter, editor()).backward ? "backward" : "forward";
    },
    get readOnly() {
      return adapter.read_only(editor());
    },
    maxLength: -1,
    localName: "textarea",
    setSelectionRange: (start, end, direction) => (direction === "backward" ? adapter.select(editor(), end, start) : adapter.select(editor(), start, end)),
  };
}

// One engine edit: the text over the selection, with the caret after it, as the page's `insertText` leaves it, or a `delete` of the selection, or the editor's own undo or redo.
export function run_editor_command<Editor>(adapter: Adapter<Editor>, root: Element, command: "insertText" | "delete" | "undo" | "redo", text = ""): boolean {
  const editor = adapter.find(root);
  if (!editor) return false;
  if (command === "undo" || command === "redo") adapter[command](editor);
  else {
    const { start, end } = range_of(adapter, editor);
    const insert = command === "insertText" ? text : "";
    adapter.replace(editor, start, end, insert);
    adapter.select(editor, start + insert.length, start + insert.length);
  }
  return true;
}
