// A text box over the undo history that its page would keep, with a vim session on it. It models what was measured of Firefox and of editors (docs/firefox-behavior.md): which edits share one step, and steps that change only the formats. `depth` says how far the page's history is walked, which the text alone does not.

import type { Exec, TextBox } from "../../src/shared/vim_session/direct_adapter.ts";
import { create_session } from "../../src/shared/vim_session/session.ts";

// `field` is an input or a textarea and `bare` a contenteditable box, both with the browser's history. `editor` is a rich editor that keeps its own and merges edits that follow each other fast. `code` is a code editor: its own history, and no markup to read.
export type PageKind = "field" | "bare" | "editor" | "code";
type Step = { text: string; bolds: number };
export type VimOutcome = { ok: boolean; message?: string };

export function open_undo_page(kind: PageKind, text: string) {
  const is_browser = kind === "field" || kind === "bare";
  const has_markup = kind === "bare" || kind === "editor";
  const done: Step[] = [];
  let undone: Step[] = [];
  let bolds = 0;
  let cuts = 0;
  // Where the last typing ended while the next can still join its step.
  let typing_end = -1;
  const page = {
    // For an editor: the next edit falls within the time in which it merges.
    is_fast: false,
    // How many steps the next edit takes. The first ones change only the markup.
    steps_of_next_edit: 1,
    // Markup that something changes at every step, with no edit.
    marks_every_step: false,
    is_secret: false,
    // The page takes no undo and no redo.
    refuses_history: false,
    // What the page does after each step of its history.
    on_history: (): void => {},
    // Whether the last edit made a step, and whether it went into one from before `mark`.
    made_step: false,
    joined_older: false,
    mark: 0,
  };
  let marks = 0;
  const box = {
    localName: has_markup ? "div" : "textarea",
    maxLength: -1,
    readOnly: false,
    isConnected: true,
    own_history_: !is_browser,
    value: text,
    selectionStart: 0,
    selectionEnd: 0,
    setSelectionRange(start: number, end: number) {
      [box.selectionStart, box.selectionEnd] = [Math.min(start, box.value.length), Math.min(end, box.value.length)];
    },
    ...(has_markup && { rich_: true, writable_: (typed: string) => typed }),
  };
  if (has_markup) {
    Object.defineProperty(box, "form_", { get: () => `${bolds}|${marks}|${box.value}` });
    Object.defineProperty(box, "landed_cuts_", { get: () => (is_browser ? cuts : 0), set: (count: number) => (cuts = count) });
  }
  const now = (): Step => ({ text: box.value, bolds });
  const push = (next: string, joins: boolean): void => {
    page.made_step = true;
    if (!joins || !done.length) done.push(now());
    else if (done.length === page.mark) page.joined_older = true;
    undone = [];
    box.value = next;
  };
  const edit = (insert: string, is_typing: boolean): void => {
    const [start, end] = [box.selectionStart, box.selectionEnd];
    for (cuts = 1; cuts < page.steps_of_next_edit; cuts++) (push(box.value, false), bolds++);
    const next = box.value.slice(0, start) + insert + box.value.slice(end);
    push(next, page.steps_of_next_edit === 1 && (is_browser ? is_typing && start === end && typing_end === start : page.is_fast));
    page.steps_of_next_edit = 1;
    typing_end = insert ? start + insert.length : -1;
    box.setSelectionRange(start + insert.length, start + insert.length);
  };
  const walk = (command: "undo" | "redo"): boolean => {
    if (page.refuses_history) return false;
    const [from, to] = command === "undo" ? [done, undone] : [undone, done];
    const step = from.pop();
    typing_end = -1;
    page.is_fast = false;
    if (!step) return false;
    const was = box.value;
    to.push(now());
    box.value = step.text;
    bolds = step.bolds;
    if (page.marks_every_step) marks++;
    page.on_history();
    // A code editor answers by its text alone.
    return kind !== "code" || box.value !== was;
  };
  const exec: Exec = (command, insert = "") => {
    if (command === "undo" || command === "redo") return walk(command);
    edit(insert, command === "insertText");
    return true;
  };
  const other = { ...box, value: "other", own_history_: false, setSelectionRange() {} };
  let focused: TextBox = box;
  let is_inserting = false;
  const toasts: string[] = [];
  const session = create_session<TextBox>({
    focused_: () => focused,
    as_box_: (field) => field ?? undefined,
    is_secret_: () => page.is_secret,
    show_toast_: (message) => void toasts.push(message),
    set_mode_: (mode) => {
      is_inserting = mode === "insert";
      session.exit(mode);
    },
    set_part_: () => {},
    block: () => undefined,
    indent: () => ({ width: 4, expand: true }),
    load_block_: () => undefined,
    hold_keys_: () => {},
    drop_held_: () => {},
    read_register_: async () => undefined,
    write_registers_: () => {},
    exec: (command, insert) => (focused === box ? exec(command, insert) : false),
  });
  session.start();
  const press_one = async (key: string): Promise<VimOutcome> => {
    if (is_inserting && key === "<Escape>") {
      is_inserting = false;
      session.start(true);
    } else if (is_inserting) {
      edit(key, true);
      session.count_input_();
    } else if (session.on_token(key) === "pass") return session.run([key], undefined, undefined);
    return { ok: true };
  };
  return {
    box,
    page,
    session,
    exec,
    toasts,
    // Keys as a user presses them: `<Escape>` and the like in brackets, any other character by itself. In an insert the page types them.
    press: async (keys: string): Promise<VimOutcome> => {
      let outcome: VimOutcome = { ok: true };
      for (const key of keys.match(/<[^>]+>|[^]/g) ?? []) outcome = await press_one(key);
      return outcome;
    },
    // An arrow key in an insert, which ends the browser's step.
    press_left: (): void => {
      session.caret_key_({ key: "ArrowLeft" } as KeyboardEvent);
      box.setSelectionRange(box.selectionStart - 1, box.selectionStart - 1);
      typing_end = -1;
      page.is_fast = false;
    },
    bold: (): void => {
      done.push(now());
      undone = [];
      bolds++;
      typing_end = -1;
      page.is_fast = false;
      page.made_step = true;
    },
    paste: (pasted: string): void => {
      box.setSelectionRange(0, 0);
      page.is_fast = false;
      edit(pasted, false);
      typing_end = -1;
    },
    // A write by a script, which empties the browser's history.
    write: (next: string): void => {
      box.value = next;
      [done.length, undone] = [0, []];
    },
    focus: (which: "box" | "other"): void => {
      session.focus_left_();
      session.exit();
      focused = which === "box" ? box : other;
      session.start();
    },
    // What ends the merging of an editor without an edit, such as a pause.
    pause: (): void => void (page.is_fast = false),
    native_undo: () => {
      walk("undo");
      if (is_inserting) session.count_input_({ inputType: "historyUndo" } as InputEvent);
    },
    depth: () => done.length,
    left_to_redo: () => undone.length,
    bolds: () => bolds,
    // Whether nothing a user can see parts two depths of the history. Only a code editor has steps of that kind.
    is_same_place: (one: number, two: number): boolean => {
      const text_at = (depth: number): string => (done[depth] ?? undone[undone.length - depth + done.length] ?? now()).text;
      const [from, to] = [Math.min(one, two), Math.max(one, two)];
      for (let depth = from; depth < to; depth++) if (kind !== "code" || text_at(depth) !== text_at(depth + 1)) return false;
      return true;
    },
  };
}
