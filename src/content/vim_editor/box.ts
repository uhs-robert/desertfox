// The box of a code editor for the `vim` bundle: the same `TextBox` shape a textarea has, read and edited through an adapter. The editor keeps its own text, so the box never writes its hidden textarea.

import { writable_text } from "../../shared/vim_rich/text.ts";

// The part of a textarea that the `vim` bundle reads, which `TextBox` in its `direct_adapter.ts` has too. A bundle folder imports no other bundle, so the shape is written out here and the two match by their types.
export type EditorBox = {
  readonly value: string;
  readonly selectionStart: number;
  readonly selectionEnd: number;
  readonly selectionDirection: "forward" | "backward";
  readonly readOnly: boolean;
  maxLength: number;
  own_history_: boolean;
  localName: string;
  setSelectionRange: (start: number, end: number, direction?: "forward" | "backward") => void;
  // Why the last edit was refused, where the editor gives a reason.
  refusal_?: string | undefined;
  // The rest is for an editor with formats and images. See `TextBox`, and `RangeSource` for `host_` and `edge_at_`, by which its rows are measured and drawn.
  readonly rich_?: boolean;
  readonly form_: string | undefined;
  readonly writable_?: (text: string, in_block?: boolean) => string;
  readonly typing_refusal_: string | false | undefined;
  readonly host_: HTMLElement;
  readonly edge_at_?: (index: number) => DomPoint | undefined;
};

export type DomPoint = { node: Node; offset: number };

// What each editor kind gives: the instance behind a root, and the reads and edits on it. Indexes are flat UTF-16 offsets into the text. The names end in `_` because they never leave the extension scripts, so the build shortens them.
export type Adapter<Editor> = {
  find_: (root: Element) => Editor | undefined;
  text_: (editor: Editor) => string;
  selection_: (editor: Editor) => { anchor_: number; head_: number };
  select_: (editor: Editor, anchor: number, head: number) => void;
  // A string back means that the page did not take the edit. It is the reason, or empty where the editor gives none.
  replace_: (editor: Editor, start: number, end: number, text: string) => string | void;
  // False when the editor took no step. An adapter that cannot tell answers nothing, and the caller compares the text.
  history_: (editor: Editor, direction: "undo" | "redo") => boolean | void;
  // Left out where a read-only editor takes no focus as a field.
  read_only_?: (editor: Editor) => boolean;
  // An editor with formats and images has all three of these: the whole document as a text, the DOM point of an index, and why a row takes no typing.
  form_?: (editor: Editor) => string;
  edge_at_?: (editor: Editor, root: Element, index: number) => DomPoint | undefined;
  typing_refusal_?: (editor: Editor, index: number) => string | false;
};

// Each key reads the whole text, so a larger document is left to the editor.
export const MAX_TEXT_LENGTH = 1_000_000;

let last_failure = "";

// An editor the mode can drive: it has an instance, takes edits and is not too large. One that runs its own vim is already refused by `has_own_vim` in `editable.ts`, before this bundle loads.
// A "\r" in the text refuses the editor: the engine counts a line break as one character, and a page's own model counts "\r\n" as two, so the caret of an edit with a line break would land one off.
// A page call that throws (a Monaco editor with no model, a replaced method) is a refusal too.
export function accepts<Editor>(adapter: Adapter<Editor>, root: Element): boolean {
  try {
    const editor = adapter.find_(root);
    if (!editor || adapter.read_only_?.(editor)) return false;
    const text = adapter.text_(editor);
    // Read once here, because a circular document throws, and that must not happen in the middle of a command.
    adapter.form_?.(editor);
    return text.length <= MAX_TEXT_LENGTH && !text.includes("\r");
  } catch (error) {
    // Logs when the message differs from the last one logged, so a failure that repeats on each key logs once.
    const message = String(error);
    if (message !== last_failure) console.warn("desertfox: vim_editor", error);
    last_failure = message;
    return false;
  }
}

const range_of = <Editor>(adapter: Adapter<Editor>, editor: Editor) => {
  const { anchor_, head_ } = adapter.selection_(editor);
  return { start_: Math.min(anchor_, head_), end_: Math.max(anchor_, head_), backward_: head_ < anchor_ };
};

// The getters and `setSelectionRange` throw when the editor is lost or a page call fails. The key that reads them stops there (`guard_key` in `vim_session/session.ts`), so no write follows a failed read.
export function create_editor_box<Editor>(adapter: Adapter<Editor>, root: Element): EditorBox {
  const editor = (): Editor => adapter.find_(root)!;
  const range = () => range_of(adapter, editor());
  return {
    get value() {
      return adapter.text_(editor());
    },
    get selectionStart() {
      return range().start_;
    },
    get selectionEnd() {
      return range().end_;
    },
    get selectionDirection() {
      return range().backward_ ? "backward" : "forward";
    },
    get readOnly() {
      return !!adapter.read_only_?.(editor());
    },
    maxLength: -1,
    own_history_: true,
    localName: "textarea",
    get form_() {
      return adapter.form_?.(editor());
    },
    ...(adapter.form_ && { rich_: true, writable_: writable_text, edge_at_: (index: number) => adapter.edge_at_!(editor(), root, index) }),
    get typing_refusal_() {
      return adapter.typing_refusal_?.(editor(), range().start_);
    },
    host_: root as HTMLElement,
    setSelectionRange: (start, end, direction) => (direction === "backward" ? adapter.select_(editor(), end, start) : adapter.select_(editor(), start, end)),
  };
}

// One engine edit: the text over the selection, with the caret after it, as the page's `insertText` leaves it, or a `delete` of the selection, or the editor's own undo or redo.
export function run_editor_command<Editor>(adapter: Adapter<Editor>, root: Element, command: "insertText" | "delete" | "undo" | "redo", text = "", box?: EditorBox): boolean {
  const editor = adapter.find_(root);
  if (!editor) return false;
  if (command === "undo" || command === "redo") {
    const was = adapter.text_(editor);
    return adapter.history_(editor, command) ?? adapter.text_(editor) !== was;
  }
  const { start_, end_ } = range_of(adapter, editor);
  const insert = command === "insertText" ? text : "";
  const refusal = adapter.replace_(editor, start_, end_, insert);
  if (box) box.refusal_ = refusal as string | undefined;
  if (refusal !== undefined) return false;
  adapter.select_(editor, start_ + insert.length, start_ + insert.length);
  return true;
}
