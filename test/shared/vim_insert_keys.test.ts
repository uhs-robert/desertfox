// The insert keys of a macro without a page: what each kind of change is recorded as, and that the recorded keys make the same change again.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { TextBox } from "../../src/shared/vim_session/direct_adapter.ts";
import { change_between, CLICK_KEY, create_insert_record, edit_keys, INSERT_EVENTS } from "../../src/shared/vim_session/vim_insert_record.ts";
import { create_insert_press } from "../../src/shared/vim_session/vim_insert_replay.ts";
import { plain_box } from "../support/plain_box.ts";

// `|` marks the caret, or the two ends of the selection.
const shown = (marked: string) => {
  const start = marked.indexOf("|");
  const end = marked.lastIndexOf("|");
  return { text_: marked.replaceAll("|", ""), start_: start, end_: end === start ? start : end - 1 };
};
const keys = (was: string, now: string) => edit_keys(shown(was), shown(now)).join(" ");

const setup = (marked: string, { multiline = true, editor = false, enter = false, enter_with = [] as unknown[] } = {}) => {
  const { text_, start_, end_ } = shown(marked);
  const plain = plain_box(text_);
  const box: TextBox = plain.box;
  if (multiline) Object.assign(box, { localName: "textarea" });
  box.setSelectionRange(start_, end_);
  const insert = { box, inputs: 0, moved: false };
  const press = create_insert_press({ exec_: plain.exec, enter_: (...held) => (enter_with.push(...held), enter ? false : plain.exec("insertText", "\n")), is_editor_: () => editor });
  const marked_now = () => (box.selectionStart === box.selectionEnd ? `${box.value.slice(0, box.selectionStart!)}|${box.value.slice(box.selectionEnd!)}` : `${box.value.slice(0, box.selectionStart!)}|${box.value.slice(box.selectionStart!, box.selectionEnd!)}|${box.value.slice(box.selectionEnd!)}`);
  return { box, insert, marked_now, press_in: press, press: (tokens: string) => tokens.split(" ").map((token) => press(insert, token)) };
};
const pressed = (marked: string, tokens: string, options = {}) => {
  const { press, marked_now } = setup(marked, options);
  press(tokens);
  return marked_now();
};

test("each kind of change comes out as the keys that make it", () => {
  assert.equal(keys("a|a", "aa|a"), "a", "typed beside an equal character");
  assert.equal(keys("ab|", "a|"), "<Backspace>");
  assert.equal(keys("aa|a", "a|a"), "<Backspace>");
  assert.equal(keys("a|aa", "a|a"), "<Delete>");
  assert.equal(keys("f|", "f(|)"), "() <ArrowLeft>", "a closed pair");
  assert.equal(keys("f(|)", "f|"), "<Backspace> <Delete>", "a pair taken back");
  assert.equal(keys("  if|", "  if\n    |"), "\n <Space> <Space> <Space> <Space>", "an indent");
  assert.equal(keys("a |old| b", "a n|  b"), "n <Space> <ArrowLeft>");
  assert.equal(keys("a |old| b", "a | b"), "<Backspace>");
  assert.equal(keys("a |old| b", 'a "|old|" b'), '"old" <ArrowLeft> <ArrowLeft> <ArrowLeft> <ArrowLeft> <S-ArrowRight> <S-ArrowRight> <S-ArrowRight>');
  assert.equal(keys("teh|", "the |"), "<Backspace> <Backspace> he <Space>", "a correction");
  assert.equal(keys("|", "a <b> c|"), "a <Space> < b> <Space> c", "a paste, with no token that reads as a key");
  assert.equal(keys("\u{1f600}|", "\u{1f601}|"), "<Backspace> \u{1f601}", "no half of an emoji");
});

test("long text splits into tokens that fit a step", () => {
  const tokens = edit_keys(shown("|"), shown(`${"\u{1f600}".repeat(100)}|`));
  assert.deepEqual(tokens.map((token) => token.length), [60, 60, 60, 20]);
});

test("the recorded keys of any change make that change again", () => {
  // A fixed seed, so a failure repeats.
  let seed = 7;
  const random = (below: number) => (seed = (seed * 48271) % 2147483647) % below;
  const text = () => Array.from({ length: random(7) }, () => ["a", "b", " ", "\n", "<", "\u{1f600}", "e\u0301"][random(7)]).join("");
  const place = (value: string) => {
    const at = random(value.length + 1);
    return /[\udc00-\udfff\u0301]/.test(value[at] ?? "") ? at - 1 : at;
  };
  for (let round = 0; round < 3000; round++) {
    const before = text();
    const after = text();
    const [start, end] = [place(before), random(3) ? undefined : place(before)];
    const was = { text_: before, start_: Math.min(start!, end ?? start!), end_: Math.max(start!, end ?? start!) };
    const at = place(after);
    const { box, press } = setup("|");
    box.value = before;
    box.setSelectionRange(was.start_, was.end_);
    const tokens = edit_keys(was, { text_: after, start_: at, end_: at });
    if (tokens.length) press(tokens.join(" "));
    // An unmoved selection has no keys of its own, and the recorder never asks for them.
    assert.deepEqual([box.value, box.selectionStart], [after, at], JSON.stringify([was, after, at, tokens]));
  }
});

test("change_between never cuts an emoji in half", () => {
  assert.deepEqual(change_between("\u{1f600}", "\u{1f601}"), [0, 0]);
  assert.deepEqual(change_between("ab", "aXb"), [1, 1]);
});

test("caret keys move as in the browser", () => {
  assert.equal(pressed("ab|c", "<ArrowLeft>"), "a|bc");
  assert.equal(pressed("a|b|c", "<ArrowLeft>"), "a|bc", "to the start of a selection");
  assert.equal(pressed("a|b|c", "<ArrowRight>"), "ab|c");
  assert.equal(pressed("|", "<ArrowLeft> <ArrowRight> <C-ArrowRight> <C-ArrowLeft>"), "|");
  assert.equal(pressed("a\u{1f600}|", "<ArrowLeft>"), "a|\u{1f600}");
  assert.equal(pressed("one two|", "<C-ArrowLeft>"), "one |two");
  assert.equal(pressed("|one two", "<C-ArrowRight> <C-ArrowRight>"), "one two|");
  assert.equal(pressed("abcd\nx\nefgh|", "<ArrowUp> <ArrowUp>"), "abcd|\nx\nefgh", "over a shorter line");
  assert.equal(pressed("abc|d\nx\nefgh", "<ArrowDown> <ArrowDown>"), "abcd\nx\nefg|h");
  assert.equal(pressed("abcd|\nx\nefgh", "<ArrowDown> y <ArrowDown>"), "abcd\nxy\nef|gh", "typing starts the column again");
  assert.equal(pressed("ab|c", "<ArrowUp>"), "|abc");
  assert.equal(pressed("a|bc", "<ArrowDown>"), "abc|");
  assert.equal(pressed("a\n  b|c\nd", "<Home>"), "a\n|  bc\nd");
  assert.equal(pressed("a\n  b|c\nd", "<Home>", { editor: true }), "a\n  |bc\nd");
  assert.equal(pressed("a\n  |bc\nd", "<Home>", { editor: true }), "a\n|  bc\nd");
  assert.equal(pressed("a\nb|c\nd", "<End>"), "a\nbc|\nd");
  assert.equal(pressed("a\nb|c\nd", "<C-End>"), "a\nbc\nd|");
  assert.equal(pressed("a\nb|c\nd", "<C-Home>"), "|a\nbc\nd");
  assert.equal(pressed("ab|cd", "<S-ArrowLeft> <S-ArrowLeft> x"), "x|cd");
  assert.equal(pressed("ab|cd", "<S-ArrowRight> <S-ArrowRight> <S-ArrowLeft>"), "ab|c|d");
  assert.equal(pressed("ab|cd", "<C-a> x"), "x|");
});

test("a word key stops past the whole last character of the word", () => {
  // An emoji is a word of its own, and an accented letter is part of the word before it.
  for (const word of ["\u{1f600}", "ae\u0301", "e\u0301"]) {
    assert.equal(pressed(`|${word} x`, "<C-ArrowRight> Z"), `${word}Z| x`);
    assert.equal(pressed(`|${word} x`, "<C-Delete>"), "| x");
    assert.equal(pressed(`|${word} x`, "<CS-ArrowRight> Z"), "Z| x");
  }
});

test("a change inside a character and its marks replays to the same text", () => {
  const changes = [
    ["xe\u0301|", "xe|"],
    ["xe\u0301|", "x|"],
    ["x|e\u0301", "x|"],
    ["xe\u0301\u0323|", "xe\u0301|"],
    ["cafe\u0301|", "cafe|"],
    ["cafe\u0301|", "caf\u00e9|"],
    ["x\u0915\u093f|", "x\u0915|"],
    ["e|x", "e\u0301|x"],
    ["ae\u0301|", "ao\u0301|"],
    ["e\u0301e\u0301|", "e\u0301|"],
  ];
  for (const [was, now] of changes) assert.equal(pressed(was!, keys(was!, now!)), now, JSON.stringify([was, now]));
});

test("a typed mark is recorded as itself, and so is a letter typed before a lone mark", () => {
  for (const [letter, mark] of [["\u0915", "\u093f"], ["\u0e01", "\u0e34"], ["\u0628", "\u064e"], ["\u05d1", "\u05b7"], ["\u2764", "\ufe0f"], ["e", "\u0301"]]) {
    assert.equal(keys(`${letter}|`, `${letter}${mark}|`), mark);
    assert.equal(keys(`x|${letter}`, `x${mark}|${letter}`), mark);
  }
  assert.equal(keys("|\u0301", "e|\u0301"), "e");
  assert.equal(pressed("|\u0301", "e"), "e|\u0301");
});

test("a replacement that ends in a mark takes only what it replaced", () => {
  assert.equal(keys("a'|", "a\u0301|"), "<Backspace> \u0301", "a dead key");
  assert.equal(keys("a|b|", "a\u0301|"), "\u0301", "typed over a selection");
  // The old mark cannot go alone, so its letter goes with it.
  assert.equal(keys("x\u0915\u093f|", "x\u0915\u0941|"), "<Backspace> \u0915\u0941");
  for (const [was, now] of [["a'|", "a\u0301|"], ["x\u0915\u093f|", "x\u0915\u0941|"]]) assert.equal(pressed(was!, keys(was!, now!)), now);
});

test("deletes take the selection, or the character or the word beside the caret", () => {
  assert.equal(pressed("one two|", "<C-Backspace>"), "one |");
  assert.equal(pressed("|one two", "<C-Delete>"), "| two");
  assert.equal(pressed("a|b|c", "<Delete>"), "a|c");
  assert.equal(pressed("a\u{1f600}|", "<Backspace>"), "a|");
  assert.deepEqual(setup("|").press("<Backspace> <Delete>"), [true, true], "nothing to delete is no failure, as in Vim");
});

test("a key that has no effect answers false: an Enter that the page ignores, a Tab, a page key and a refused edit", () => {
  assert.deepEqual(setup("|", { enter: true }).press("<Enter>"), [false]);
  assert.deepEqual(setup("|").press("<Enter> <Tab> <PageDown>"), [true, false, false]);
  const { box, insert } = setup("ab|");
  const refused = create_insert_press({ exec_: () => true, enter_: () => false, is_editor_: () => false });
  assert.equal(refused(insert, "x"), false);
  const put_back = create_insert_press({ exec_: () => insert.inputs++, enter_: () => false, is_editor_: () => false });
  assert.equal(put_back(insert, "x"), true, "the page got the edit and took it back");
  assert.equal(box.value, "ab");
});

test("Enter tells the page of Shift and Ctrl", () => {
  const enter_with: unknown[] = [];
  setup("|", { enter_with }).press("<Enter> <S-Enter> <C-Enter>");
  assert.deepEqual(enter_with, [false, false, true, false, false, true]);
});

test("Up and Down never land inside an emoji", () => {
  assert.equal(pressed("\u{1f600}\na|b", "<ArrowUp>"), "|\u{1f600}\nab");
  assert.equal(pressed("a|b\n\u{1f600}", "<ArrowDown>"), "ab\n|\u{1f600}");
  assert.equal(pressed("abc|\na\u{1f600}", "<ArrowDown>"), "abc\na\u{1f600}|", "the end of a shorter line");
});

test("the column that Up and Down keep ends with its insert", () => {
  const { box, press, press_in, marked_now } = setup("abcd|\nx\nefgh");
  press("<ArrowDown>");
  box.setSelectionRange(1, 1);
  const next = { box, inputs: 0 };
  press_in(next, "<ArrowDown>");
  press_in(next, "<ArrowDown>");
  assert.equal(marked_now(), "abcd\nx\ne|fgh");
});

test("a caret key marks the insert as moved, so `.` and undo treat it as they do for the user's own", () => {
  const { insert, press } = setup("ab|");
  press("x");
  assert.equal(insert.moved, false);
  press("<ArrowLeft>");
  assert.equal(insert.moved, true);
});

// The recorder over a fake box. `act` is what the browser or the editor does with the key, between its keydown and its keyup.
function record_in(marked: string) {
  const { box } = setup(marked);
  const recorded: string[] = [];
  const page = { box: box as TextBox | undefined, playing: false, secret: false };
  const { on_event_, settle_ } = create_insert_record(() => ({ insert_: () => page.box && { box: page.box }, is_playing_: () => page.playing }), (tokens) => void recorded.push(tokens), () => null, () => page.secret);
  const send = (type: string, init: Record<string, unknown> = {}) => {
    assert.ok(INSERT_EVENTS.includes(type), type);
    const event = { type, isTrusted: true, defaultPrevented: false, preventDefault: () => void (event.defaultPrevented = true), ...init };
    on_event_(event as unknown as Event);
    return event;
  };
  const show = (now: string) => {
    const { text_, start_, end_ } = shown(now);
    box.value = text_;
    box.setSelectionRange(start_, end_);
  };
  // A key the browser itself acts on, with the events it sends.
  const native = (key: string, now: string, init = {}) => {
    send("keydown", { key, ...init });
    send("beforeinput");
    show(now);
    send("input");
    send("keyup", { key });
  };
  return { box, page, recorded, send, show, native, settle: settle_ };
}

test("typing, a Backspace, a word delete and a caret key are recorded in order, each once", () => {
  const { recorded, native, send, show } = record_in("|");
  native("a", "a|");
  native("b", "ab|");
  native("Backspace", "a|");
  native("Backspace", "|", { ctrlKey: true });
  send("keydown", { key: "ArrowUp" });
  send("keyup");
  send("keydown", { key: "x", altKey: true });
  show("|");
  send("keyup");
  assert.deepEqual(recorded, ["a", "b", "<Backspace>", "<C-Backspace>", "<ArrowUp>"]);
});

test("a Backspace that takes only an accent is kept as what it did, and one that takes a character as the key", () => {
  const { native, recorded } = record_in("xe\u0301|");
  native("Backspace", "xe|");
  native("Backspace", "x|");
  assert.deepEqual(recorded, ["<Backspace> e", "<Backspace>"]);
});

test("two keys that overlap, and a key still down at the Escape, are recorded in order", () => {
  const { recorded, send, show, settle } = record_in("|");
  send("keydown", { key: "a" });
  show("a|");
  send("input");
  send("keydown", { key: "ArrowLeft" });
  show("|a");
  send("keydown", { key: "b" });
  send("keyup");
  show("b|a");
  settle();
  settle();
  assert.deepEqual(recorded, ["a", "<ArrowLeft>"], "the keyup of the first key dropped nothing but the wait for the last one");
});

test("a page that rewrites the text in its input handler is not recorded, since it does so again on replay", () => {
  const { recorded, send, show } = record_in("|");
  for (const [key, typed, rewritten] of [["a", "a|", "A|"], ["b", "Ab|", "AB|"]] as const) {
    send("keydown", { key });
    send("beforeinput");
    show(typed);
    send("input");
    show(rewritten);
    send("keyup");
  }
  assert.deepEqual(recorded, ["a", "b"]);
});

test("a change of the page between two keys is not the user's", () => {
  const { recorded, native, show } = record_in("|");
  native("a", "a|");
  show("a saved|");
  native("b", "a savedb|");
  assert.deepEqual(recorded, ["a", "b"]);
});

test("an editor that takes the key itself: an indent as text, a key for its own list left out", () => {
  const { recorded, send, show } = record_in("  if|");
  send("keydown", { key: "Enter", defaultPrevented: true });
  show("  if\n    |");
  send("keyup");
  send("keydown", { key: "ArrowDown", defaultPrevented: true });
  send("keyup");
  send("keydown", { key: "o" });
  send("input");
  show("  if\n    o|");
  send("keyup");
  assert.deepEqual(recorded, ["\n <Space> <Space> <Space> <Space>", "o"]);
});

test("Enter stays a key when it breaks the line, when the page empties the box and when nothing changes", () => {
  const { recorded, native, send, show } = record_in("a|");
  native("Enter", "a\n|");
  send("keydown", { key: "Enter", defaultPrevented: true });
  show("|");
  send("keyup");
  send("keydown", { key: "Enter", shiftKey: true });
  send("keyup");
  assert.deepEqual(recorded, ["<Enter>", "<Enter>", "<S-Enter>"]);
});

test("an IME counts once, with the text it leaves", () => {
  const { recorded, send, show } = record_in("a|");
  send("keydown", { key: "Process" });
  send("compositionstart");
  show("ani|");
  send("input", { isComposing: true });
  send("keyup", { isComposing: true });
  send("keydown", { key: "Process", isComposing: true });
  show("a\u4f60|");
  send("input", { isComposing: false });
  assert.deepEqual(recorded, ["\u4f60"]);
});

test("text with no key before it is recorded: a paste from the menu and a correction", () => {
  const { recorded, send, show } = record_in("teh|");
  send("beforeinput");
  show("the|");
  send("input");
  send("paste");
  show("the end|");
  send("keydown", { key: "Shift" });
  assert.deepEqual(recorded, ["<Backspace> <Backspace> he", "<Space> end"]);
});

test("a click that moves the caret is told, and one that picks a suggestion is its text", () => {
  const { recorded, send, show } = record_in("ab|");
  send("mousedown");
  show("|ab");
  send("mouseup");
  send("mousedown");
  send("mouseup");
  show("abc|");
  send("keydown", { key: "Shift" });
  assert.deepEqual(recorded, [CLICK_KEY, "<Delete> <Delete> abc"]);
});

test("a click that leaves the box is told, and one on a suggestion is not told before the text shows", () => {
  const { recorded, send } = record_in("ab|");
  send("mousedown");
  send("mouseup");
  assert.deepEqual(recorded, []);
  send("focusout");
  assert.deepEqual(recorded, [CLICK_KEY]);
});

test("a selection that stays, such as for a copy, records nothing", () => {
  const { recorded, send } = record_in("|ab|");
  send("keydown", { key: "c", ctrlKey: true });
  send("keyup");
  send("keydown", { key: "Control" });
  assert.deepEqual(recorded, []);
});

test("nothing is recorded with no open insert, from a page's own events, or for a box that left", () => {
  const { page, recorded, send, show } = record_in("|");
  send("keydown", { key: "ArrowUp", isTrusted: false });
  send("keyup", { isTrusted: false });
  send("beforeinput", { isTrusted: false });
  show("page|");
  send("input", { isTrusted: false });
  page.box = undefined;
  send("keydown", { key: "a" });
  show("a|");
  send("input");
  assert.deepEqual(recorded, []);
});

test("a chord pressed while a macro plays does nothing in the box", () => {
  const { page, recorded, send } = record_in("ab|");
  page.playing = true;
  assert.equal(send("keydown", { key: "Backspace", ctrlKey: true }).defaultPrevented, true);
  page.box = undefined;
  assert.equal(send("keydown", { key: "Backspace", ctrlKey: true }).defaultPrevented, false);
  assert.deepEqual(recorded, []);
});

test("a letter that comes through as a macro ends types and is recorded, and one that waits is not", () => {
  const { page, recorded, send, show } = record_in("|");
  page.playing = true;
  send("keydown", { key: "x", defaultPrevented: true });
  show("macro|");
  send("input");
  assert.deepEqual(recorded, []);
  assert.equal(send("keydown", { key: "a" }).defaultPrevented, false);
  show("macroa|");
  send("input");
  assert.deepEqual(recorded, ["a"]);
});

test("text that a replay typed is not recorded after it, in an editor that cancels the edit and makes its own", () => {
  const { page, recorded, send, show, native } = record_in("|");
  page.playing = true;
  send("beforeinput", { defaultPrevented: true });
  show("macro|");
  page.playing = false;
  native("a", "macroa|");
  assert.deepEqual(recorded, ["a"]);
});

test("a key that waited for the macro types as it ends, and is recorded", () => {
  const { page, recorded, send, show } = record_in("|");
  page.playing = true;
  send("beforeinput");
  show("x|");
  send("input");
  assert.deepEqual(recorded, ["x"]);
});

test("an edit whose field turns secret before its input is not recorded", () => {
  const { page, recorded, send, show, native } = record_in("|");
  native("a", "a|");
  send("keydown", { key: "b" });
  page.secret = true;
  show("ab|");
  send("input");
  page.secret = false;
  send("keyup");
  assert.deepEqual(recorded, ["a"]);
});

test("Ctrl-A is one key with Caps Lock on and on a layout with no Latin letters", () => {
  const { recorded, native } = record_in("ab|");
  native("A", "|ab|", { ctrlKey: true, code: "KeyA" });
  native("Delete", "|");
  native("a", "a|");
  native("\u0444", "|a|", { ctrlKey: true, code: "KeyA" });
  assert.deepEqual(recorded, ["<C-a>", "<Delete>", "a", "<C-a>"]);
});
