// A one-line text box with the editing commands vim mode uses: an undo stack that each edit fills and a write to `value` from outside empties, as Firefox does.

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
    value = next.text;
    box.setSelectionRange(next.start, next.end);
    on_input();
    return true;
  };
  const exec = (command: Parameters<Exec>[0] | "forwardDelete", insert = ""): boolean => {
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
  return { box, exec };
}
