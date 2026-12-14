// The virtual caret: a caret and a selection this bundle keeps for an input with no caret API (email, number), where a script can neither read nor place the browser's own. Vim mode works on such a field through the box below, and each edit lands as one write of the value.
// The measured Firefox behavior is in `docs/firefox-behavior.md`, "Edits and undo in text fields".

// What this file reads and calls on the field.
export type VirtualField = {
  value: string;
  type: string;
  maxLength: number;
  readOnly: boolean;
  autocomplete: string;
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

// One field's kept state. `written` is the value after this file's last write: a value that differs was changed by something else, so the undo stacks no longer fit it. `told` is the value the page last got a `change` event for.
export type Kept = { box: VirtualBox; start: number; end: number; backward: boolean; undo: string[]; redo: string[]; written: string; told: string };

export type VirtualDeps = {
  // The value the field would hold after a write of `text`: Firefox's own sanitizing, read from a detached input of the same type.
  sanitized: (field: VirtualField, text: string) => string;
  // A kept caret or the text moved, so the drawn caret follows.
  moved: () => void;
};

const SINGLE_LINE = /[\r\n]/g;

// The span a delete key takes from a collapsed caret: a character, a word or the rest of the line, back or forward. A word is a run of word characters or a run of other non-blank characters, with the blanks before it.
function delete_span(text: string, at: number, input_type: string): [number, number] {
  const back = /Backward/.test(input_type);
  if (/Line/.test(input_type)) return back ? [0, at] : [at, text.length];
  if (!/Word/.test(input_type)) return back ? [Math.max(0, at - 1), at] : [at, Math.min(text.length, at + 1)];
  const run = back ? /(?:\w+|[^\w\s]+)?\s*$/ : /^\s*(?:\w+|[^\w\s]+)?/;
  const taken = run.exec(back ? text.slice(0, at) : text.slice(at))![0].length;
  return back ? [at - taken, at] : [at, at + taken];
}

const first_difference = (before: string, after: string): number => {
  let at = 0;
  while (at < before.length && before[at] === after[at]) at++;
  return at;
};

export function create_virtual_boxes(deps: VirtualDeps) {
  const kept = new WeakMap<VirtualField, Kept>();

  function create(field: VirtualField): Kept {
    // A fresh field has its caret at the end, where Firefox leaves the browser's own after a write.
    const state: Kept = {
      start: field.value.length,
      end: field.value.length,
      backward: false,
      undo: [],
      redo: [],
      written: field.value,
      told: field.value,
      box: {
        get value() {
          return field.value;
        },
        get selectionStart() {
          return Math.min(state.start, field.value.length);
        },
        get selectionEnd() {
          return Math.min(state.end, field.value.length);
        },
        get selectionDirection() {
          return state.backward ? "backward" : "forward";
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
    state.start = Math.min(start, length);
    state.end = Math.min(Math.max(end, start), length);
    state.backward = backward;
    deps.moved();
  }

  // One write of the value, as the page sees an edit: a cancelable `beforeinput`, the write, then `input`. A result that Firefox would sanitize (a number that is not one, an email with blanks at an end) is refused before the page sees anything, since its `input` event would carry a value that never landed.
  // A `false` leaves the field as it was, and the adapter's check of the value tells the session why.
  function write(field: VirtualField, state: Kept, next: string, input_type: string, data: string | null, caret: number, history?: "undo" | "redo"): boolean {
    if (deps.sanitized(field, next) !== next) return false;
    const init = { inputType: input_type, data, bubbles: true, composed: true };
    if (!field.dispatchEvent(new InputEvent("beforeinput", { ...init, cancelable: true }))) return false;
    const before = field.value;
    if (!history) {
      state.undo.push(before);
      state.redo = [];
    } else (history === "undo" ? state.redo : state.undo).push(before);
    field.value = next;
    state.written = next;
    state.start = state.end = Math.min(caret, next.length);
    field.dispatchEvent(new InputEvent("input", init));
    deps.moved();
    return true;
  }

  // Undo and redo walk the kept stacks, because a value write clears the page's own. The caret goes to the start of the change, as the direct adapter leaves it after the page's undo.
  function walk(field: VirtualField, state: Kept, kind: "undo" | "redo"): boolean {
    const to = (kind === "undo" ? state.undo : state.redo).pop();
    if (to === undefined) return false;
    if (write(field, state, to, kind === "undo" ? "historyUndo" : "historyRedo", null, first_difference(field.value, to), kind)) return true;
    (kind === "undo" ? state.undo : state.redo).push(to);
    return false;
  }

  // A field whose value changed some other way (the page, a native edit) starts its history again, as a value write clears the page's.
  const fresh_history = (field: VirtualField, state: Kept): Kept => {
    if (field.value !== state.written) {
      state.undo = [];
      state.redo = [];
      state.written = field.value;
    }
    return state;
  };

  return {
    // The box of a field, the same object for each call while the field keeps its state.
    box_of: (field: VirtualField): VirtualBox => (kept.get(field) ?? create(field)).box,
    kept_of: (field: VirtualField): Kept | undefined => kept.get(field),
    // Vim mode's `execCommand` for a kept field: one edit over the kept selection, or one step of undo or redo. True when it landed.
    exec(field: VirtualField, command: "insertText" | "delete" | "undo" | "redo", text = ""): boolean {
      const state = fresh_history(field, kept.get(field) ?? create(field));
      if (command === "undo" || command === "redo") return walk(field, state, command);
      const value = field.value;
      const insert = command === "delete" ? "" : text;
      return write(field, state, value.slice(0, state.start) + insert + value.slice(state.end), insert ? "insertText" : "deleteContentBackward", insert, state.start + insert.length);
    },
    // A typed edit in an insert of the session, from a trusted `beforeinput`: the same write, at the kept caret. Undefined for an input type this file leaves to the browser (a line break, a composition, a cut, the page's undo).
    typed(field: VirtualField, input_type: string, data: string): boolean | undefined {
      const state = kept.get(field);
      if (!state || !/^(?:insert(?:Text|ReplacementText|FromPaste|FromDrop|FromYank)|delete(?:Content|Word|SoftLine|HardLine)(?:Backward|Forward))$/.test(input_type)) return undefined;
      fresh_history(field, state);
      const value = field.value;
      let [start, end] = [state.start, state.end];
      const insert = input_type.startsWith("delete") ? "" : data.replace(SINGLE_LINE, "");
      if (insert === "" && start === end) [start, end] = delete_span(value, start, input_type);
      const next = value.slice(0, start) + insert + value.slice(end);
      if (next === value) return true;
      // The field's limit counts as it does for typing: a write past it lands nothing.
      if (field.maxLength >= 0 && next.length > field.maxLength && next.length > value.length) return false;
      return write(field, state, next, input_type, insert || null, start + insert.length);
    },
    // A caret key in an insert of the session moves the kept caret, since the browser's own moves only its hidden one.
    move(field: VirtualField, key: string): void {
      const state = kept.get(field);
      if (!state) return;
      const length = field.value.length;
      const at = { ArrowLeft: state.start === state.end ? state.start - 1 : state.start, ArrowRight: state.start === state.end ? state.end + 1 : state.end, Home: 0, End: length }[key];
      if (at !== undefined) select(state, field, Math.max(0, Math.min(at, length)), Math.max(0, Math.min(at, length)));
    },
    // The browser edited the field itself (an IME composition, a cut): its own caret sits at the end of that edit, which a script cannot read, so the kept caret goes to the end.
    native_input(field: VirtualField): void {
      const state = kept.get(field);
      if (state) select(state, field, field.value.length, field.value.length);
    },
    // Firefox sent its own `change`, so the page has heard of the value it holds now.
    told(field: VirtualField): void {
      const state = kept.get(field);
      if (state) state.told = field.value;
    },
    // The focus left the field: the state goes, and the page gets the one `change` that the value writes did not send. Firefox sends its own before the blur when the user typed, and `told` keeps this one from repeating it.
    end(field: VirtualField): void {
      const state = kept.get(field);
      kept.delete(field);
      if (state && field.value !== state.told) field.dispatchEvent(new Event("change", { bubbles: true }));
    },
  };
}

export type VirtualBoxes = ReturnType<typeof create_virtual_boxes>;
