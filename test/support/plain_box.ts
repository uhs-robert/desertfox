// A one-line text box with the editing commands vim mode uses: an undo stack that each edit fills and a write to `value` from outside empties, as Firefox does. An undo or a redo selects the text it puts back, also as Firefox does.

import type { Exec, TextBox } from "../../src/shared/vim_session/direct_adapter.ts";

type Snapshot = { text: string; start: number; end: number };

// `on_input` runs after each edit, as the `input` event does.
export function plain_box(text: string, caret = 0, on_input: () => void = () => {}) {
  let value = text;
  let undo: Snapshot[] = [];
  let redo: Snapshot[] = [];
  const box = {
    localName: "input",
    maxLength: -1,
    readOnly: false,
    selectionStart: caret as number | null,
    selectionEnd: caret as number | null,
    selectionDirection: null as string | null,
    get value() {
      return value;
    },
    set value(next: string) {
      if (next !== value) [undo, redo] = [[], []];
      value = next;
      box.selectionStart = box.selectionEnd = next.length;
    },
    setSelectionRange(start: number, end: number, direction?: string) {
      box.selectionStart = Math.min(start, value.length);
      box.selectionEnd = Math.min(end, value.length);
      box.selectionDirection = direction ?? null;
    },
  } satisfies TextBox;
  const snapshot = (): Snapshot => ({ text: value, start: box.selectionStart!, end: box.selectionEnd! });
  const walk = (from: Snapshot[], to: Snapshot[]): boolean => {
    const next = from.pop();
    if (!next) return false;
    to.push(snapshot());
    const was = value;
    value = next.text;
    let start = 0;
    while (start < was.length && start < value.length && was[start] === value[start]) start++;
    let tail = 0;
    while (tail < was.length - start && tail < value.length - start && was.at(-1 - tail) === value.at(-1 - tail)) tail++;
    box.setSelectionRange(start, value.length - tail);
    on_input();
    return true;
  };
  // Where the user's typing ended, while nothing else has edited the box since.
  let typing_at: number | undefined;
  const exec = (command: Parameters<Exec>[0] | "forwardDelete", insert = ""): boolean => {
    typing_at = undefined;
    if (command === "undo") return walk(undo, redo);
    if (command === "redo") return walk(redo, undo);
    let [start, end] = [box.selectionStart!, box.selectionEnd!];
    if (start === end && command === "delete") start = Math.max(0, start - 1);
    if (start === end && command === "forwardDelete") end = Math.min(value.length, end + 1);
    undo.push(snapshot());
    redo = [];
    const typed = command === "insertText" ? insert : "";
    value = value.slice(0, start) + typed + value.slice(end);
    box.setSelectionRange(start + typed.length, start + typed.length);
    on_input();
    return true;
  };
  // The user's typing. Characters typed in a row at one place are one undo step, as Firefox makes them.
  const type = (text: string): void => {
    const merges = typing_at !== undefined && typing_at === box.selectionStart && typing_at === box.selectionEnd;
    const kept = undo.at(-1);
    exec("insertText", text);
    if (merges) undo.splice(-2, 2, kept!);
    typing_at = box.selectionStart!;
  };
  return { box, exec, type };
}
