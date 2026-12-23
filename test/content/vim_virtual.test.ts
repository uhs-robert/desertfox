// The virtual caret of the `vim_virtual` bundle, with a fake input that has no caret API (`selectionStart` null), Firefox's sanitizing of email and number values as measured in docs/firefox-behavior.md, and a page that can cancel `beforeinput`. The vim session runs on the box as it does in the page.

import assert from "node:assert/strict";
import { test } from "node:test";
import { browser_caret_shows, create_virtual_boxes } from "../../src/content/vim_virtual/box.ts";
import type { VirtualField } from "../../src/content/vim_virtual/box.ts";
import { create_session } from "../../src/shared/vim_session/session.ts";
import type { TextBox } from "../../src/shared/vim_session/direct_adapter.ts";

// Node has no InputEvent.
class FakeInputEvent extends Event {
  inputType: string;
  data: string | null;
  constructor(type: string, init: EventInit & { inputType?: string; data?: string | null }) {
    super(type, init);
    this.inputType = init.inputType ?? "";
    this.data = init.data ?? null;
  }
}
Object.assign(globalThis, { InputEvent: FakeInputEvent, getComputedStyle: (field: { direction?: string }) => ({ direction: field.direction ?? "ltr" }) });

const VALID_NUMBER = /^-?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][-+]?\d+)?$/;
// Firefox's rules: a number that is no valid floating-point number becomes "", an email loses its line breaks and the blanks at its ends.
const sanitized = (field: VirtualField, text: string): string => (field.type === "number" ? (text === "" || VALID_NUMBER.test(text) ? text : "") : text.replace(/[\r\n]/g, "").trim());

class FakeField implements VirtualField {
  maxLength = -1;
  readOnly = false;
  autocomplete = "";
  selectionStart = null;
  validity = { badInput: false };
  isConnected = true;
  // What the page saw, in order: `beforeinput insertText "x" @value`, `input ...` and `change`.
  seen: string[] = [];
  cancel_input = false;
  type: string;
  value: string;
  constructor(type: string, value: string) {
    this.type = type;
    this.value = value;
  }
  dispatchEvent(event: Event): boolean {
    const input = event as FakeInputEvent;
    this.seen.push(event.type === "change" ? `change ${this.value}` : `${event.type} ${input.inputType} ${JSON.stringify(input.data)} ${this.value}`);
    if (event.type === "beforeinput" && this.cancel_input) event.preventDefault();
    return !event.defaultPrevented;
  }
}

function setup(type: string, value: string) {
  const field = new FakeField(type, value);
  const boxes = create_virtual_boxes({ sanitized_: sanitized, moved_: () => {} });
  const modes: string[] = [];
  const toasts: string[] = [];
  const session = create_session({
    focused_: () => field as unknown as Element,
    as_box_: (element) => (element ? (boxes.box_of_(element as unknown as VirtualField) as unknown as Element & TextBox) : undefined),
    is_secret_: () => false,
    show_toast_: (message) => toasts.push(message),
    set_mode_: (mode) => {
      modes.push(mode);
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
    exec: (command, text) => boxes.exec_(field, command, text),
  });
  session.start();
  const keys = (...tokens: string[]) => tokens.map((token) => session.run([token], undefined, undefined));
  return { field, boxes, box: boxes.box_of_(field), session, keys, modes, toasts };
}

test("the kept caret stays where the keys put it, as the same box for the field", () => {
  const { field, boxes, box, keys } = setup("email", "john.doe@example.com");
  assert.equal(box.selectionStart, 20, "a fresh field has its caret at the end");
  keys("0", "w");
  assert.equal(box.selectionStart, 4);
  assert.equal(boxes.box_of_(field), box);
  keys("l");
  assert.equal(boxes.box_of_(field).selectionStart, 5);
});

test("an edit writes the value once and the page sees beforeinput, then input", () => {
  const { field, keys, box } = setup("email", "john.doe@example.com");
  keys("0", "x");
  assert.equal(field.value, "ohn.doe@example.com");
  assert.deepEqual(field.seen, ['beforeinput deleteContentBackward "" john.doe@example.com', 'input deleteContentBackward "" ohn.doe@example.com']);
  assert.equal(box.selectionStart, 0);
});

test("a cancelled beforeinput lands nothing and the session tells why", () => {
  const { field, keys, toasts } = setup("email", "a@b.c");
  field.cancel_input = true;
  const [outcome] = keys("x");
  assert.equal(field.value, "a@b.c");
  assert.deepEqual(outcome, { ok: false, message: "The field did not take the edit" });
  assert.deepEqual(field.seen, ['beforeinput deleteContentBackward "" a@b.c']);
  assert.deepEqual(toasts, []);
});

test("u and <C-r> walk the kept history, the caret at the start of each change", () => {
  const { field, keys, box } = setup("email", "john.doe@example.com");
  keys("0", "x", "x");
  assert.equal(field.value, "hn.doe@example.com");
  keys("u");
  assert.equal(field.value, "ohn.doe@example.com");
  assert.equal(box.selectionStart, 0);
  keys("u");
  assert.equal(field.value, "john.doe@example.com");
  assert.deepEqual(keys("u")[0], { ok: false, message: "Nothing to undo" });
  keys("<C-r>");
  assert.equal(field.value, "ohn.doe@example.com");
  assert.deepEqual(field.seen.slice(-2), ['beforeinput historyRedo null john.doe@example.com', 'input historyRedo null ohn.doe@example.com']);
});

test("a value the page or the user changed drops the kept history, as a value write clears the page's", () => {
  const { field, keys } = setup("email", "ab@c.d");
  keys("0", "x");
  field.value = "zz@c.d";
  assert.deepEqual(keys("u")[0], { ok: false, message: "Nothing to undo" });
  assert.equal(field.value, "zz@c.d");
});

test("a number edit whose result is no number refuses before the page sees anything, and x on the minus sign works", () => {
  const { field, keys } = setup("number", "5.5");
  const [outcome] = keys("$", "x");
  assert.deepEqual(outcome, { ok: true });
  const refused = keys("x");
  assert.equal(field.value, "5.5");
  assert.deepEqual(refused[0], { ok: false, message: "The field did not take the edit" });
  assert.deepEqual(field.seen, []);
  field.value = "-5";
  keys("0", "x");
  assert.equal(field.value, "5");
});

test("an email edit that sanitizing would change refuses before the page sees anything", () => {
  const { field, keys } = setup("email", "a@b.c");
  keys("0", "r", " ");
  assert.equal(field.value, "a@b.c");
  assert.deepEqual(field.seen, []);
});

test("typing in an insert lands at the kept caret: text, paste, deletes by character, word and line", () => {
  const { field, boxes, box } = setup("email", "ab@c.d");
  box.setSelectionRange(2, 2);
  assert.equal(boxes.typed_(field, "insertText", "x"), true);
  assert.equal(field.value, "abx@c.d");
  assert.equal(boxes.typed_(field, "insertFromPaste", "yz\n"), true);
  assert.equal(field.value, "abxyz@c.d");
  assert.equal(boxes.typed_(field, "deleteContentBackward", ""), true);
  assert.equal(field.value, "abxy@c.d");
  assert.equal(boxes.typed_(field, "deleteContentForward", ""), true);
  assert.equal(field.value, "abxyc.d");
  assert.equal(boxes.typed_(field, "deleteWordBackward", ""), true);
  assert.equal(field.value, "c.d");
  assert.equal(boxes.typed_(field, "deleteWordForward", ""), true);
  assert.equal(field.value, ".d");
  boxes.move_(field, "End");
  assert.equal(boxes.typed_(field, "deleteSoftLineBackward", ""), true);
  assert.equal(field.value, "");
  assert.equal(boxes.typed_(field, "insertCompositionText", "x"), undefined, "a composition goes to the browser");
  assert.equal(boxes.typed_(field, "insertLineBreak", ""), undefined);
});

test("the caret keys of an insert move the kept caret, and a native edit puts it at the end", () => {
  const { field, boxes, box } = setup("email", "ab@c.d");
  boxes.move_(field, "Home");
  assert.equal(box.selectionStart, 0);
  boxes.move_(field, "ArrowLeft");
  assert.equal(box.selectionStart, 0);
  boxes.move_(field, "ArrowRight");
  boxes.move_(field, "ArrowRight");
  assert.equal(box.selectionStart, 2);
  boxes.move_(field, "End");
  assert.equal(box.selectionStart, 6);
  boxes.move_(field, "Home");
  field.value = "ab@c.de";
  boxes.native_input_(field);
  assert.equal(box.selectionStart, 7);
});

test("typing that the field's limit or sanitizing refuses mid-text lands nothing", () => {
  const { field, boxes, box } = setup("number", "12");
  box.setSelectionRange(1, 1);
  assert.equal(boxes.typed_(field, "insertText", "-"), false, "1-2 is no number");
  assert.equal(field.value, "12");
  const email = setup("email", "ab");
  email.field.maxLength = 2;
  assert.equal(email.boxes.typed_(email.field, "insertText", "c"), false);
  assert.equal(email.field.value, "ab");
});

test("partial number text at the end goes to the browser, with its caret put at the end first unless a write already put it there", () => {
  const { field, boxes } = setup("number", "12");
  // Every write of the value, which the fake keeps as a plain field.
  const writes: string[] = [];
  let text = field.value;
  Object.defineProperty(field, "value", { get: () => text, set: (next: string) => void (writes.push(next), (text = next)) });
  assert.equal(boxes.typed_(field, "insertText", "."), undefined, "the browser types 12.");
  assert.deepEqual(writes, ["", "12"], "a write in two steps puts the browser's caret at the end");
  text = "";
  field.validity.badInput = true;
  assert.equal(boxes.typed_(field, "insertText", "5"), undefined, "while the field shows 12. only the browser types");
  assert.equal(boxes.typed_(field, "deleteContentBackward", ""), undefined);
  field.validity.badInput = false;
  text = "12.5";
  boxes.native_input_(field);
  writes.length = 0;
  assert.equal(boxes.typed_(field, "insertText", "e"), undefined);
  assert.deepEqual(writes, [], "after the browser typed at the end, its caret is there");
  const empty = setup("number", "");
  assert.equal(empty.boxes.typed_(empty.field, "insertText", "-"), undefined);
  assert.equal(empty.field.value, "", "an empty field needs no write");
});

test("a delete by character takes a whole emoji, and the caret keys step over one", () => {
  const { field, boxes, box } = setup("email", "a😀b@c.d");
  box.setSelectionRange(3, 3);
  boxes.move_(field, "ArrowLeft");
  assert.equal(box.selectionStart, 1);
  boxes.move_(field, "ArrowRight");
  assert.equal(box.selectionStart, 3);
  assert.equal(boxes.typed_(field, "deleteContentBackward", ""), true);
  assert.equal(field.value, "ab@c.d");
  box.setSelectionRange(0, 0);
  field.value = "😀@c.d";
  assert.equal(boxes.typed_(field, "deleteContentForward", ""), true);
  assert.equal(field.value, "@c.d");
});

test("Shift extends the kept selection from its anchor and Ctrl moves by word", () => {
  const { field, boxes, box } = setup("email", "john.doe@example.com");
  box.setSelectionRange(8, 8);
  boxes.move_(field, "ArrowLeft", false, true);
  boxes.move_(field, "ArrowLeft", false, true);
  assert.deepEqual([box.selectionStart, box.selectionEnd, box.selectionDirection], [6, 8, "backward"]);
  boxes.move_(field, "End", false, true);
  assert.deepEqual([box.selectionStart, box.selectionEnd, box.selectionDirection], [8, 20, "forward"]);
  boxes.move_(field, "ArrowLeft");
  assert.deepEqual([box.selectionStart, box.selectionEnd], [8, 8], "a plain key collapses to the start of the selection");
  boxes.move_(field, "ArrowLeft", true);
  assert.equal(box.selectionStart, 5, "back to the start of doe");
  boxes.move_(field, "ArrowRight", true);
  assert.equal(box.selectionStart, 8, "forward to the end of doe");
  boxes.move_(field, "ArrowLeft", true, true);
  assert.deepEqual([box.selectionStart, box.selectionEnd], [5, 8]);
  assert.equal(boxes.typed_(field, "insertText", "x"), true);
  assert.equal(field.value, "john.x@example.com");
});

test("a field the page turned into another type ends its state, with the change of its edits", () => {
  const { field, boxes, keys } = setup("email", "ab@c.d");
  keys("0", "x");
  field.type = "text";
  assert.equal(boxes.kept_of_(field), undefined);
  assert.equal(boxes.typed_(field, "insertText", "z"), undefined, "the browser types in it again");
  assert.deepEqual(field.seen.filter((seen) => seen.startsWith("change")), ["change b@c.d"]);
});

test("the end of the session fires one change when the value differs, none when it came back, and none after Firefox's own", () => {
  const changed = setup("email", "ab@c.d");
  changed.keys("0", "x");
  changed.boxes.end_(changed.field);
  changed.boxes.end_(changed.field);
  assert.deepEqual(changed.field.seen.filter((seen) => seen.startsWith("change")), ["change b@c.d"]);

  const undone = setup("email", "ab@c.d");
  undone.keys("0", "x", "u");
  undone.boxes.end_(undone.field);
  assert.deepEqual(undone.field.seen.filter((seen) => seen.startsWith("change")), []);

  const told = setup("email", "ab@c.d");
  told.keys("0", "x");
  told.boxes.told_(told.field);
  told.boxes.end_(told.field);
  assert.deepEqual(told.field.seen.filter((seen) => seen.startsWith("change")), []);
});

test("a field whose state ended starts fresh, its caret at the end again", () => {
  const { field, boxes, keys } = setup("email", "ab@c.d");
  keys("0");
  boxes.end_(field);
  assert.equal(boxes.kept_of_(field), undefined);
  assert.equal(boxes.box_of_(field).selectionStart, 6);
});

test("a click or a native edit away from the end puts the browser's caret where a script cannot read it, so partial number text writes the caret to the end again", () => {
  const { field, boxes, box } = setup("number", "1");
  box.setSelectionRange(1, 1);
  boxes.exec_(field, "insertText", "2");
  const writes: string[] = [];
  let text = field.value;
  Object.defineProperty(field, "value", { get: () => text, set: (next: string) => void (writes.push(next), (text = next)) });
  boxes.clicked_(field);
  assert.equal(boxes.typed_(field, "insertText", "."), undefined);
  assert.deepEqual(writes, ["", "12"], "after a click the write puts the browser's caret at the end");
  const cut = setup("number", "1");
  cut.box.setSelectionRange(1, 1);
  cut.boxes.exec_(cut.field, "insertText", "23");
  cut.field.value = "13";
  cut.boxes.native_input_(cut.field);
  const cut_writes: string[] = [];
  let cut_text = cut.field.value;
  Object.defineProperty(cut.field, "value", { get: () => cut_text, set: (next: string) => void (cut_writes.push(next), (cut_text = next)) });
  assert.equal(cut.boxes.typed_(cut.field, "insertText", "."), undefined);
  assert.deepEqual(cut_writes, ["", "13"], "a native cut mid-text leaves the browser's caret mid-text");
});

test("Ctrl+A in an insert selects the whole text, so the next key replaces it", () => {
  const { field, boxes, box } = setup("email", "ab@c.d");
  box.setSelectionRange(2, 2);
  boxes.move_(field, "a", true);
  assert.deepEqual([box.selectionStart, box.selectionEnd], [0, 6]);
  assert.equal(boxes.typed_(field, "insertText", "x"), true);
  assert.equal(field.value, "x");
});

test("a paste of only line breaks lands nothing and deletes nothing", () => {
  const { field, boxes, box } = setup("email", "ab@c.d");
  box.setSelectionRange(2, 2);
  assert.equal(boxes.typed_(field, "insertFromPaste", "\r\n"), true);
  assert.equal(field.value, "ab@c.d");
});

test("a value the page shortened pulls the kept caret back inside it before an edit", () => {
  const { field, boxes, box } = setup("email", "abcdef@g.h");
  box.setSelectionRange(10, 10);
  field.value = "ab@c";
  assert.equal(boxes.typed_(field, "deleteContentBackward", ""), true);
  assert.equal(field.value, "ab@", "Backspace takes the last character, not one past the end");
});

test("the typing of one insert is one undo step, the keys the browser typed at the end of a number too", () => {
  const { field, boxes, session, keys, modes } = setup("email", "ab@c.d");
  keys("A");
  assert.equal(modes.at(-1), "insert");
  for (const key of ["x", "y", "z"]) boxes.typed_(field, "insertText", key);
  assert.equal(field.value, "ab@c.dxyz");
  session.start(true);
  keys("u");
  assert.equal(field.value, "ab@c.d", "u takes back the whole insert");
  keys("<C-r>");
  assert.equal(field.value, "ab@c.dxyz");
  const number = setup("number", "1");
  number.keys("A");
  assert.equal(number.boxes.typed_(number.field, "insertText", "."), undefined, "the browser types 1.");
  number.field.value = "1";
  number.boxes.native_input_(number.field);
  assert.equal(number.boxes.typed_(number.field, "insertText", "5"), undefined);
  number.field.value = "1.5";
  number.boxes.native_input_(number.field);
  assert.equal(number.boxes.typed_(number.field, "insertText", "0"), undefined, "the browser goes on typing at the end");
  number.field.value = "1.50";
  number.boxes.native_input_(number.field);
  number.session.start(true);
  number.keys("u");
  assert.equal(number.field.value, "1");
  number.keys("<C-r>");
  assert.equal(number.field.value, "1.50");
});

test("a caret key in an insert starts a new undo step, as in Vim", () => {
  const { field, boxes, session, keys } = setup("email", "ab@c.d");
  keys("A");
  boxes.typed_(field, "insertText", "x");
  // The key reaches the window too, where vim mode marks the insert split.
  session.caret_key_({ key: "Home" } as KeyboardEvent);
  boxes.move_(field, "Home");
  boxes.typed_(field, "insertText", "y");
  session.start(true);
  keys("u");
  assert.equal(field.value, "ab@c.dx");
});

test("partial number text the browser typed stays the browser's after Escape, and vim mode draws its block meanwhile", () => {
  const { field, boxes, session, keys } = setup("number", "-3");
  keys("A");
  // Firefox shows `-3.` and `value` reads `-3`, with no badInput.
  assert.equal(boxes.typed_(field, "insertText", "."), undefined, "the browser types -3.");
  boxes.native_input_(field);
  assert.equal(browser_caret_shows(field, boxes.kept_of_(field)!, true), true, "the drawing hides while the browser types");
  session.start(true);
  assert.equal(browser_caret_shows(field, boxes.kept_of_(field)!, false), false, "VIM [N] draws its block");
  keys("A");
  const seen = field.seen.length;
  assert.equal(boxes.typed_(field, "insertText", "5"), undefined, "the browser types the 5 after its -3., which gives -3.5");
  assert.equal(field.value, "-3", "no write of -35");
  assert.equal(field.seen.length, seen);
});

test("a delete at the end that leaves partial number text goes to the browser", () => {
  for (const [value, input_type] of [["1.5", "deleteContentBackward"], ["-3", "deleteContentBackward"], ["1e5", "deleteContentBackward"]] as const) {
    const { field, boxes } = setup("number", value);
    assert.equal(boxes.typed_(field, input_type, ""), undefined, value);
    assert.equal(field.value, value, "the browser deletes, not a write");
  }
  const { field, boxes } = setup("number", "12");
  assert.equal(boxes.typed_(field, "deleteContentBackward", ""), true);
  assert.equal(field.value, "1", "a delete that leaves a number writes");
});

test("a macro's delete that leaves partial number text writes what the browser would answer for it", () => {
  for (const [value, left] of [["3.5", "3"], ["-3", ""], ["1e3", ""], ["1e-3", ""], ["12", "1"]] as const) {
    const { field, boxes } = setup("number", value);
    boxes.box_of_(field).setSelectionRange(value.length - 1, value.length);
    assert.equal(boxes.exec_(field, "delete", undefined, true), true, value);
    assert.equal(field.value, left, value);
  }
});

test("a macro's delete that the page cancels is asked once", () => {
  const { field, boxes } = setup("number", "123");
  boxes.box_of_(field).setSelectionRange(2, 3);
  field.cancel_input = true;
  assert.equal(boxes.exec_(field, "delete", undefined, true), false);
  assert.deepEqual([field.value, field.seen.length], ["123", 1]);
});

test("u and <C-r> refuse in a field the page made read-only, and the history waits", () => {
  const { field, keys } = setup("email", "ab@c.d");
  keys("x");
  assert.equal(field.value, "ab@c.");
  field.readOnly = true;
  assert.deepEqual(keys("u")[0], { ok: false, message: "Nothing to undo" });
  assert.equal(field.value, "ab@c.");
  field.readOnly = false;
  keys("u");
  assert.equal(field.value, "ab@c.d");
});

test("typing after the page changed the value mid-insert is its own undo step, back to the page's value", () => {
  const { field, boxes, session, keys } = setup("email", "ab@c.d");
  keys("A");
  boxes.typed_(field, "insertText", "x");
  field.value = "zz@c.d";
  boxes.typed_(field, "insertText", "y");
  assert.equal(field.value, "zz@c.dy");
  session.start(true);
  keys("u");
  assert.equal(field.value, "zz@c.d");
});

test("a field whose text turned right-to-left in an insert leaves its typing and drawing to the browser, and still gets its change on blur", () => {
  const { field, boxes, keys } = setup("email", "ab@c.d");
  keys("A");
  boxes.typed_(field, "insertText", "x");
  Object.assign(field, { direction: "rtl" });
  assert.equal(boxes.kept_of_(field), undefined, "the drawing and the listeners find no kept field");
  assert.equal(boxes.typed_(field, "insertText", "y"), undefined, "the browser types");
  boxes.end_(field);
  assert.equal(field.seen.at(-1), "change ab@c.dx");
});
