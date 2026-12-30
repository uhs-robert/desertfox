// The virtual caret: a caret and a selection this bundle keeps for an input with no caret API (email, number), where a script can neither read nor place the browser's own. Vim mode works on such a field through the box below, and each edit lands as one write of the value.
// The measured Firefox behavior is in `docs/firefox-behavior.md`, "Edits and undo in text fields".

// What this file reads and calls on the field.
export type VirtualField = {
  value: string;
  type: string;
  maxLength: number;
  readOnly: boolean;
  autocomplete: string;
  validity: { badInput: boolean };
  dispatchEvent: (event: Event) => boolean;
};

// The face vim mode's direct adapter sees (its `TextBox`), with the caret and the selection kept here. `type` and `autocomplete` let the secret field test read the field.
export type VirtualBox = {
  readonly value: string;
  readonly selectionStart: number;
  readonly selectionEnd: number;
  readonly selectionDirection: string;
  readonly maxLength: number;
  readonly readOnly: boolean;
  readonly localName: string;
  readonly type: string;
  readonly autocomplete: string;
  setSelectionRange: (start: number, end: number, direction?: string) => void;
};

// One field's kept state. `written_` is the value after this file's last write: a value that differs was changed by something else, so the undo stacks no longer fit it. `told_` is the value the page last got a `change` event for. `browser_caret_at_end_` is true while the browser's own caret is surely at the end of the text: after a write, or after the browser typed there itself. `browser_types_` is true once this insert handed a key to the browser, which then keeps the typing at the end: the text it shows (`-3.`) can differ from `value` (`-3`) with no `badInput`. `in_session_` goes false when the vim session ends with the focus still in the field, which keeps the state only for its `change` on blur. `typing_` is true while the typed edits of this insert share one undo entry, as Vim undoes one insert in one step.
export type Kept = { box_: VirtualBox; start_: number; end_: number; backward_: boolean; undo_: string[]; redo_: string[]; written_: string; told_: string; browser_caret_at_end_: boolean; browser_types_: boolean; in_session_: boolean; typing_: boolean };

export type VirtualDeps = {
  // The value the field would hold after a write of `text`: Firefox's own sanitizing, read from a detached input of the same type.
  sanitized_: (field: VirtualField, text: string) => string;
  // A kept caret or the text moved, so the drawn caret follows.
  moved_: () => void;
};

const SINGLE_LINE = /[\r\n]/g;
const VIRTUAL_TYPES = /^(?:email|number)$/;

// The caret one character back or forward, a whole code point, so an emoji is never split.
export const character_step = (text: string, at: number, back: boolean): number => {
  const step = (text.codePointAt(back ? at - 2 : at) ?? 0) > 0xffff ? 2 : 1;
  return Math.max(0, Math.min(text.length, back ? at - step : at + step));
};

// The caret one word back or forward, as Firefox on Linux moves it: back to the start of a word, forward past the blanks to the end of the next one. A word is a run of word characters or a run of other non-blank characters.
const word_step = (text: string, at: number, back: boolean): number => {
  const run = back ? /(?:\w+|[^\w\s]+)?\s*$/ : /^\s*(?:\w+|[^\w\s]+)?/;
  const taken = run.exec(back ? text.slice(0, at) : text.slice(at))![0].length;
  return back ? at - taken : at + taken;
};

// The span a delete key takes from a collapsed caret: a character, a word or the rest of the line, back or forward.
function delete_span(text: string, at: number, input_type: string): [number, number] {
  const back = /Backward/.test(input_type);
  const to = /Line/.test(input_type) ? (back ? 0 : text.length) : (/Word/.test(input_type) ? word_step : character_step)(text, at, back);
  return back ? [to, at] : [at, to];
}

const first_difference = (before: string, after: string): number => {
  let at = 0;
  while (at < before.length && before[at] === after[at]) at++;
  return at;
};

// The browser's own caret shows, and none is drawn, while a number field shows partial text, or while the browser types at the end in an insert: `value` can read the text without its partial end (`-3` for `-3.`). Vim mode draws its block over the kept caret.
export const browser_caret_shows = (field: VirtualField, state: Kept, insert: boolean): boolean => field.validity.badInput || (insert && state.browser_types_);

export function create_virtual_boxes(deps: VirtualDeps) {
  const kept = new WeakMap<VirtualField, Kept>();

  function create(field: VirtualField): Kept {
    // In an insert the browser types at the end, and its `input` can reach the recorder of a macro before this file hears of it.
    const shown_at = (at: number): number => Math.min(state.typing_ && state.browser_types_ ? Infinity : at, field.value.length);
    // A fresh field has its caret at the end, where Firefox leaves the browser's own after a write.
    const state: Kept = {
      start_: field.value.length,
      end_: field.value.length,
      backward_: false,
      undo_: [],
      redo_: [],
      written_: field.value,
      told_: kept.get(field)?.told_ ?? field.value,
      browser_caret_at_end_: field.value === "",
      browser_types_: false,
      in_session_: true,
      typing_: false,
      box_: {
        get value() {
          return field.value;
        },
        get selectionStart() {
          return shown_at(state.start_);
        },
        get selectionEnd() {
          return shown_at(state.end_);
        },
        get selectionDirection() {
          return state.backward_ ? "backward" : "forward";
        },
        get maxLength() {
          return field.maxLength;
        },
        get readOnly() {
          return field.readOnly;
        },
        localName: "input",
        get type() {
          return field.type;
        },
        get autocomplete() {
          return field.autocomplete;
        },
        setSelectionRange: (start, end, direction) => select(state, field, start, end, direction === "backward"),
      },
    };
    kept.set(field, state);
    return state;
  }

  function select(state: Kept, field: VirtualField, start: number, end: number, backward = false): void {
    const length = field.value.length;
    state.start_ = Math.min(start, length);
    state.end_ = Math.min(Math.max(end, start), length);
    state.backward_ = backward;
    deps.moved_();
  }

  // One write of the value, as the page sees an edit: a cancelable `beforeinput`, the write, then `input`. A result that Firefox would sanitize (a number that is not one, an email with blanks at an end) is refused before the page sees anything, since its `input` event would carry a value that never landed.
  // A `false` leaves the field as it was, and the adapter's check of the value tells the session why.
  function write(field: VirtualField, state: Kept, next: string, input_type: string, data: string | null, caret: number, history?: "undo" | "redo"): boolean {
    if (deps.sanitized_(field, next) !== next) return false;
    const init = { inputType: input_type, data, bubbles: true, composed: true };
    if (!field.dispatchEvent(new InputEvent("beforeinput", { ...init, cancelable: true }))) return false;
    const before = field.value;
    if (!history) {
      if (!state.typing_) state.undo_.push(before);
      state.redo_ = [];
    } else (history === "undo" ? state.redo_ : state.undo_).push(before);
    field.value = next;
    state.written_ = next;
    state.browser_caret_at_end_ = true;
    state.browser_types_ = false;
    state.start_ = state.end_ = Math.min(caret, next.length);
    field.dispatchEvent(new InputEvent("input", init));
    deps.moved_();
    return true;
  }

  // Undo and redo walk the kept stacks, because a value write clears the page's own. The caret goes to the start of the change, as the direct adapter leaves it after the page's undo.
  function walk(field: VirtualField, state: Kept, kind: "undo" | "redo"): boolean {
    // Vim refuses to undo in a buffer it cannot change (E21), and the entry stays for later.
    if (field.readOnly) return false;
    const to = (kind === "undo" ? state.undo_ : state.redo_).pop();
    if (to === undefined) return false;
    if (write(field, state, to, kind === "undo" ? "historyUndo" : "historyRedo", null, first_difference(field.value, to), kind)) return true;
    (kind === "undo" ? state.undo_ : state.redo_).push(to);
    return false;
  }

  // A field whose value changed some other way (the page, a native edit) starts its history again, as a value write clears the page's. A shorter value pulls the kept selection back inside it.
  const fresh_history = (field: VirtualField, state: Kept): Kept => {
    if (field.value !== state.written_) {
      state.undo_ = [];
      state.redo_ = [];
      state.written_ = field.value;
      // The typing after the page's change starts its own undo entry, so `u` goes back to the page's value.
      state.typing_ = false;
      select(state, field, state.start_, state.end_, state.backward_);
    }
    return state;
  };

  // The state of a field that is still virtual. One that the page turned into another type, with no focus move, ends its state here.
  // One whose text turned right-to-left (`dir=auto` and RTL typing) has left vim mode (`takes_vim_mode`), even in an insert that no mode change ends. Its state closes and keeps only the `change` for blur, so the browser types and shows its caret.
  function kept_of(field: VirtualField): Kept | undefined {
    const state = kept.get(field);
    if (state && !VIRTUAL_TYPES.test(field.type)) end(field);
    else if (state && getComputedStyle(field as unknown as Element).direction === "rtl") state.in_session_ = false;
    return state?.in_session_ ? kept.get(field) : undefined;
  }

  // The focus left the field: the state goes, and the page gets the one `change` that the value writes did not send. Firefox sends its own before the blur when the user typed, and `told_` keeps this one from repeating it.
  function end(field: VirtualField): void {
    const state = kept.get(field);
    kept.delete(field);
    if (state && field.value !== state.told_) field.dispatchEvent(new Event("change", { bubbles: true }));
  }

  return {
    // The box of a field, the same object for each call while the field keeps its state. The session asks for it at each key of vim mode, so the insert before it has ended and its typing is one undo entry. `browser_types_` stays: the field can still show partial text (`-3.`), which only the browser can go on typing in the next insert.
    box_of_: (field: VirtualField): VirtualBox => {
      const state = kept_of(field) ?? create(field);
      state.typing_ = false;
      return state.box_;
    },
    kept_of_: kept_of,
    // Vim mode's `execCommand` for a kept field: one edit over the kept selection, or one step of undo or redo. True when it landed.
    // In an insert only a macro calls it. A delete there can leave a number that is none yet, which the browser keeps. `value` reads `3.` without its end and `1e` as empty, and the macro goes on from what it read.
    exec_(field: VirtualField, command: "insertText" | "delete" | "undo" | "redo", text = "", in_insert = false): boolean {
      const state = fresh_history(field, kept.get(field) ?? create(field));
      if (command === "undo" || command === "redo") return walk(field, state, command);
      const value = field.value;
      const insert = command === "delete" ? "" : text;
      const caret = state.start_ + insert.length;
      const next = value.slice(0, state.start_) + insert + value.slice(state.end_);
      const is_partial = in_insert && !insert && field.type === "number" && deps.sanitized_(field, next) !== next;
      return write(field, state, is_partial ? next.replace(/.*e.*|\D+$/i, "") : next, insert ? "insertText" : "deleteContentBackward", insert, caret);
    },
    // A typed edit in an insert of the session, from a trusted `beforeinput`: the same write, at the kept caret. Undefined for an input type this file leaves to the browser (a line break, a composition, a cut, the page's undo).
    typed_(field: VirtualField, input_type: string, data: string): boolean | undefined {
      const state = kept_of(field);
      // A number field that shows partial text (`-`, `3.`) reads an empty value, so only the browser can go on typing there.
      if (!state || field.validity.badInput || !/^(?:insert(?:Text|ReplacementText|FromPaste|FromDrop|FromYank)|delete(?:Content|Word|SoftLine|HardLine)(?:Backward|Forward))$/.test(input_type)) return undefined;
      fresh_history(field, state);
      const value = field.value;
      let [start, end] = [state.start_, state.end_];
      const at_end = start === value.length;
      const deletes = input_type.startsWith("delete");
      const insert = deletes ? "" : data.replace(SINGLE_LINE, "");
      if (deletes && start === end) [start, end] = delete_span(value, start, input_type);
      const next = value.slice(0, start) + insert + value.slice(end);
      if (next === value) return true;
      // Typing a number goes through partial text (`-3.5` through `-` and `-3.`), and a delete can leave some (`1.5` to `1.`), which no write can hold. At the end of the text the browser types it, at its own caret, which a value write of the same text in two steps puts there. Its edits join the insert's undo entry.
      if (at_end && field.type === "number" && (state.browser_types_ || deps.sanitized_(field, next) !== next)) {
        if (!state.browser_caret_at_end_) (field.value = ""), (field.value = value);
        if (!state.typing_) state.undo_.push(value), (state.redo_ = []);
        state.browser_types_ = state.typing_ = true;
        return undefined;
      }
      // The field's limit counts as it does for typing: a write past it lands nothing.
      if (field.maxLength >= 0 && next.length > field.maxLength && next.length > value.length) return false;
      return write(field, state, next, input_type, insert || null, start + insert.length) && (state.typing_ = true);
    },
    // A caret key in an insert of the session moves the kept caret, since the browser's own moves only its hidden one. Ctrl moves by word and Shift extends the selection from its anchor. Ctrl+A selects the whole text, as it does natively.
    move_(field: VirtualField, key: string, by_word = false, extend = false): void {
      const state = kept_of(field);
      if (!state) return;
      const text = field.value;
      const [anchor, caret] = state.backward_ ? [state.end_, state.start_] : [state.start_, state.end_];
      const collapsed = state.start_ === state.end_;
      const step = (back: boolean) => (by_word ? word_step : character_step)(text, caret, back);
      const all = by_word && key === "a";
      const to = all ? 0 : { ArrowLeft: extend || collapsed ? step(true) : state.start_, ArrowRight: extend || collapsed ? step(false) : state.end_, Home: 0, End: text.length }[key];
      if (to === undefined) return;
      // A caret key ends the undo entry of the typing before it, as in Vim.
      state.browser_caret_at_end_ = state.browser_types_ = state.typing_ = false;
      if (all) select(state, field, 0, text.length);
      else if (extend) select(state, field, Math.min(anchor, to), Math.max(anchor, to), to < anchor);
      else select(state, field, to, to);
    },
    // The browser edited the field itself (an IME composition, a cut): its own caret sits at the end of that edit, which a script cannot read, so the kept caret goes to the end. Only typing that this file handed to the browser surely left that caret at the end of the text.
    native_input_(field: VirtualField): void {
      const state = kept_of(field);
      if (!state) return;
      state.browser_caret_at_end_ = state.browser_types_;
      // The browser's typing in the insert's undo entry keeps the history.
      if (state.typing_) state.written_ = field.value;
      select(state, field, field.value.length, field.value.length);
    },
    // Firefox sent its own `change`, so the page has heard of the value it holds now.
    told_(field: VirtualField): void {
      const state = kept.get(field);
      if (state) state.told_ = field.value;
    },
    end_: end,
    // A click moves the browser's own caret, which a script cannot read.
    clicked_(field: VirtualField): void {
      const state = kept_of(field);
      if (state) state.browser_caret_at_end_ = state.browser_types_ = state.typing_ = false;
    },
    // The vim session ended with the focus still in the field. Its `change` waits for the blur, when Firefox sends its own if the user typed.
    close_(field: VirtualField): void {
      const state = kept.get(field);
      if (state) state.in_session_ = false;
    },
  };
}

export type VirtualBoxes = ReturnType<typeof create_virtual_boxes>;
