// A text box over the undo history that its page would keep, with a vim session on it. It models what was measured of Firefox and of editors (docs/firefox-behavior.md): which edits share one step, and steps that change only the formats. `depth` says how far the page's history is walked, which the text alone does not.

import type { Exec, TextBox } from "../../src/shared/vim_session/direct_adapter.ts";
import { create_session } from "../../src/shared/vim_session/session.ts";

// `field` is an input or a textarea and `bare` a contenteditable box, both with the browser's history. `editor` is a rich editor that keeps its own and merges edits that follow each other fast. `code` is a code editor: its own history, and no markup to read.
export type PageKind = "field" | "bare" | "editor" | "code";
type Field = TextBox & { value: string; selectionStart: number; selectionEnd: number; bolds: number; own_edits: number; history: { done: Step[]; undone: Step[] } };
type Step = { field: Field; text: string; bolds: number; tears?: "armed" | "broke" };
export type VimOutcome = { ok: boolean; message?: string };

// `box` is the field under test and `other` a second one of the same kind. The contenteditable boxes of a page share one history, as in Firefox, and every other field has its own. The edits and the walks below act on the field that has the focus.
export function open_undo_page(kind: PageKind, text: string, other_text = "other") {
  const is_browser = kind === "field" || kind === "bare";
  const has_markup = kind === "bare" || kind === "editor";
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
    // The editor keeps its own history but is none that the box knows by name, until it takes a key.
    is_unlisted: false,
    // The browser breaks off its undo of the next row split: the rows are one again and it says nothing, but the step stays, nothing is left to redo, and no undo works until a selection is set. Taken again, it puts the end of the text in twice.
    tears_next_split: false,
    has_no_selection: false,
    // The broken-off undo leaves the row in a wrapper it did not have, which typing the text again does not remove.
    break_rewraps: false,
    // The page takes no undo and no redo.
    refuses_history: false,
    // The boxes refuse a step of the other one, as those of `vim_rich` do for every edit since they loaded.
    knows_order: false,
    // What the page does after each step of its history.
    on_history: (): void => {},
    // What the page does after each edit.
    on_edit: (): void => {},
    // Whether the last edit made a step, and whether it went into one from before `mark`.
    made_step: false,
    joined_older: false,
    mark: 0,
  };
  let marks = 0;
  // The input events in both fields, as the box of a contenteditable host counts them.
  let edits = 0;
  const count_edit = (field: Field): void => void (edits++, field.own_edits++, (field.undo_broke_off_ = false));
  const shared = { done: [], undone: [] };
  const make_field = (value: string): Field => {
    let takes_keys = false;
    const field = {
      localName: has_markup ? "div" : "textarea",
      maxLength: -1,
      readOnly: false,
      isConnected: true,
      value,
      selectionStart: 0,
      selectionEnd: 0,
      bolds: 0,
      own_edits: 0,
      history: kind === "bare" ? shared : { done: [], undone: [] },
      setSelectionRange(start: number, end: number) {
        page.has_no_selection = false;
        [field.selectionStart, field.selectionEnd] = [Math.min(start, field.value.length), Math.min(end, field.value.length)];
      },
      ...(has_markup && { rich_: true, writable_: (typed: string) => typed }),
    } as Field;
    Object.defineProperty(field, "own_history_", { get: () => takes_keys || (!is_browser && !page.is_unlisted), set: (takes: boolean) => (takes_keys = takes) });
    if (has_markup) {
      Object.defineProperty(field, "form_", { get: () => `${field.bolds}|${marks}|${field.value}` });
      Object.defineProperty(field, "turn_", { get: () => edits - field.own_edits });
      Object.defineProperty(field, "landed_cuts_", { get: () => (is_browser ? cuts : 0), set: (count: number) => (cuts = count) });
    }
    return field;
  };
  const box = make_field(text);
  const other = make_field(other_text);
  // None while a `focusout` runs.
  let focused: Field | null = box;
  // The field that the last edit or walk acts on.
  const here = (): Field => focused!;
  const now = (field: Field): Step => ({ field, text: field.value, bolds: field.bolds });
  const push = (next: string, joins: boolean): void => {
    const field = here();
    const { done } = field.history;
    page.made_step = true;
    count_edit(field);
    // The split that will break is a step of its own, as an `insertParagraph` after typing is.
    const tears = page.tears_next_split && next.split("\n").length > field.value.split("\n").length;
    if (tears || !joins || !done.length) done.push(now(field));
    else if (done.length === page.mark) page.joined_older = true;
    if (tears) {
      done.at(-1)!.tears = "armed";
      page.tears_next_split = false;
    }
    field.history.undone = [];
    field.value = next;
  };
  const edit = (insert: string, is_typing: boolean): void => {
    const field = here();
    const [start, end] = [field.selectionStart, field.selectionEnd];
    const typed = field.localName === "input" ? insert.replaceAll("\n", "") : insert;
    if (!typed && start === end && insert) return;
    for (cuts = 1; cuts < page.steps_of_next_edit; cuts++) (push(field.value, false), field.bolds++);
    push(field.value.slice(0, start) + typed + field.value.slice(end), page.steps_of_next_edit === 1 && (is_browser ? is_typing && start === end && typing_end === start : page.is_fast));
    page.steps_of_next_edit = 1;
    typing_end = typed ? start + typed.length : -1;
    field.setSelectionRange(start + typed.length, start + typed.length);
  };
  const walk = (command: "undo" | "redo"): boolean => {
    if (page.refuses_history || page.has_no_selection) return false;
    // The page can move the focus in `on_history`, and the key went to this one.
    const focused_field = here();
    const { history } = focused_field;
    const [from, to] = command === "undo" ? [history.done, history.undone] : [history.undone, history.done];
    if (page.knows_order && from.length && from.at(-1)!.field !== focused_field) {
      focused_field.refusal_ = from.some(({ field }) => field === focused_field) ? "Edits in another box are in the way" : "";
      return false;
    }
    const step = from.pop();
    typing_end = -1;
    page.is_fast = false;
    if (!step) return false;
    const { field } = step;
    if (step.tears === "armed" && command === "undo") {
      step.tears = "broke";
      from.push(step);
      to.length = 0;
      [field.value, field.undo_broke_off_, page.has_no_selection] = [step.text, true, true];
      if (page.break_rewraps) field.bolds++;
      page.on_history();
      return false;
    }
    const was = field.value;
    to.push(now(field));
    field.value = step.tears ? step.text + step.text.slice(-1) : step.text;
    field.bolds = step.bolds;
    count_edit(field);
    if (page.marks_every_step) marks++;
    page.on_history();
    if (!is_browser) focused_field.own_history_ = true;
    // A code editor answers by its text alone.
    return kind !== "code" || field.value !== was;
  };
  const exec: Exec = (command, insert = "") => {
    if (command === "undo" || command === "redo") return walk(command);
    edit(insert, command === "insertText");
    page.on_edit();
    return true;
  };
  let is_inserting = false;
  const toasts: string[] = [];
  const session = create_session<Field>({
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
    exec,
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
    other,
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
      here().setSelectionRange(here().selectionStart - 1, here().selectionStart - 1);
      typing_end = -1;
      page.is_fast = false;
    },
    bold: (): void => {
      push(here().value, false);
      here().bolds++;
      typing_end = -1;
      page.is_fast = false;
    },
    paste: (pasted: string): void => {
      here().setSelectionRange(0, 0);
      page.is_fast = false;
      edit(pasted, false);
      typing_end = -1;
    },
    // A write by a script, which empties the browser's history.
    write: (next: string): void => {
      const field = here();
      field.value = next;
      field.history.done.length = field.history.undone.length = 0;
    },
    // A write that leaves the history of the page alone, as `innerHTML` does in a contenteditable box.
    script_write: (next: string): void => {
      here().value = next;
      here().setSelectionRange(0, 0);
    },
    // The page moves the focus in the middle of an edit. The next key finds the other field.
    move_focus: (which: "box" | "other"): void => void (focused = which === "box" ? box : other),
    // Firefox has no field focused while `focusout` runs.
    focus: (which: "box" | "other"): void => {
      focused = null;
      session.focus_left_();
      session.exit();
      is_inserting = false;
      typing_end = -1;
      focused = which === "box" ? box : other;
      session.start();
    },
    // What ends the merging of an editor without an edit, such as a pause.
    pause: (): void => void (page.is_fast = false),
    native_undo: () => {
      walk("undo");
      if (is_inserting) session.count_input_({ inputType: "historyUndo" } as InputEvent);
    },
    depth: () => box.history.done.length,
    left_to_redo: () => box.history.undone.length,
    bolds: () => box.bolds,
    // Whether nothing a user can see parts two depths of the history. Only a code editor has steps of that kind.
    is_same_place: (one: number, two: number): boolean => {
      const { done, undone } = box.history;
      const text_at = (depth: number): string => (done[depth] ?? undone[undone.length - depth + done.length] ?? now(box)).text;
      const [from, to] = [Math.min(one, two), Math.max(one, two)];
      for (let depth = from; depth < to; depth++) if (kind !== "code" || text_at(depth) !== text_at(depth + 1)) return false;
      return true;
    },
  };
}
