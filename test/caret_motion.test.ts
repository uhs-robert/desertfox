import assert from "node:assert/strict";
import { test } from "node:test";
import { after_base, base_start, char_class, find_char, line_start_of, find_char_hit, find_char_matches, move_once } from "../src/shared/text_motion.ts";
import type { TextMotion } from "../src/shared/text_motion.ts";
import { selected_span, selected_text, swap_ends, with_caret } from "../src/content/caret/selection_state.ts";

// Indexes: "foo bar.baz" is 0-10, its "\n" is 11, the empty line is 12, "  qux quux" is 13-22, "\n" is 23, "last" is 24-27.
const TEXT = "foo bar.baz\n\n  qux quux\nlast";

const motion = (unit: TextMotion["unit"], flags: Partial<TextMotion> = {}): TextMotion => ({ unit, direction: "forward", big: false, ...flags });

function after(from: number, steps: TextMotion[]): number {
  return steps.reduce((at, step) => move_once(TEXT, at, step), from);
}

test("w walks to word starts, stops on punctuation and on the empty line", () => {
  assert.deepEqual([0, 4, 7, 8, 12, 13].map((from) => move_once(TEXT, from, motion("word"))), [4, 7, 8, 12, 15, 15]);
  assert.equal(move_once(TEXT, 24, motion("word")), 27);
});

test("W treats punctuation as part of the word", () => {
  assert.equal(move_once(TEXT, 4, motion("word", { big: true })), 12);
});

test("b walks back to word starts", () => {
  assert.deepEqual([4, 12, 15, 8, 0].map((from) => move_once(TEXT, from, motion("word", { direction: "back" }))), [0, 8, 12, 7, 0]);
  assert.equal(move_once(TEXT, 12, motion("word", { direction: "back", big: true })), 4);
});

test("e walks to word ends across lines", () => {
  assert.deepEqual([0, 2, 6, 8, 10].map((from) => move_once(TEXT, from, motion("word_end"))), [2, 6, 7, 10, 17]);
  assert.equal(move_once(TEXT, 4, motion("word_end", { big: true })), 10);
});

test("ge and gE walk back to word ends, stop on the empty line and go on past it", () => {
  const back_end = (from: number, big = false) => move_once(TEXT, from, motion("word_end", { direction: "back", big }));
  assert.deepEqual([8, 7, 4, 2, 15, 14, 12, 24, 0].map((from) => back_end(from)), [7, 6, 2, 0, 12, 12, 10, 22, 0]);
  assert.deepEqual([8, 15, 24].map((from) => back_end(from, true)), [2, 12, 22]);
});

test("h and l stay on their line", () => {
  assert.equal(move_once(TEXT, 10, motion("char")), 10);
  assert.equal(move_once(TEXT, 9, motion("char")), 10);
  assert.equal(move_once(TEXT, 13, motion("char", { direction: "back" })), 13);
  assert.equal(move_once(TEXT, 15, motion("char", { direction: "back" })), 14);
});

test("gg and G go to the first non-blank of the first and last line", () => {
  assert.equal(move_once(TEXT, 19, motion("start")), 0);
  assert.equal(move_once(TEXT, 3, motion("end")), 24);
});

test("a count repeats the motion", () => {
  assert.equal(after(0, [motion("word"), motion("word"), motion("word")]), 8);
  assert.equal(after(0, [motion("char"), motion("char"), motion("char"), motion("char")]), 4);
});

test("empty text keeps the caret at 0", () => {
  assert.equal(move_once("", 0, motion("word")), 0);
});

test("visual mode keeps the anchor and includes both ends", () => {
  let cursor = { anchor: 8, caret: 8 };
  cursor = with_caret(cursor, move_once(TEXT, cursor.caret, motion("word_end")), true);
  assert.deepEqual(cursor, { anchor: 8, caret: 10 });
  assert.equal(selected_text(TEXT, selected_span(cursor)), "baz");
  const swapped = swap_ends(cursor);
  assert.deepEqual(swapped, { anchor: 10, caret: 8 });
  assert.equal(selected_text(TEXT, selected_span(swapped)), "baz");
});

test("V, 3w, v, e yields the word the key test copies", () => {
  const text = "caret p7\nfoo bar.baz";
  let cursor = { anchor: 0, caret: 0 };
  for (let count = 0; count < 3; count++) cursor = with_caret(cursor, move_once(text, cursor.caret, motion("word")), false);
  cursor = { anchor: cursor.caret, caret: cursor.caret };
  cursor = with_caret(cursor, move_once(text, cursor.caret, motion("word_end")), true);
  assert.equal(selected_text(text, selected_span(cursor)), "bar");
});

test("word motions keep accented and non-Latin letters inside the word", () => {
  const text = "café über 日本語 x";
  assert.deepEqual([0, 5, 10].map((from) => move_once(text, from, motion("word"))), [5, 10, 14]);
  assert.deepEqual([0, 5].map((from) => move_once(text, from, motion("word_end"))), [3, 8]);
  assert.equal(move_once(text, 14, motion("word", { direction: "back" })), 10);
});

// "foo bar.baz" is 0-10, its "\n" is 11, the empty line is 12, "  qux quux" is 13-22.
const find = (from: number, char: string, direction: "forward" | "back", till: boolean, count = 1, again = false) => find_char(TEXT, from, { char, direction, till }, count, again);

test("f and t find the next match, exact case", () => {
  assert.equal(find(0, "b", "forward", false), 4);
  assert.equal(find(0, "b", "forward", true), 3);
  assert.equal(find(0, "B", "forward", false), 0);
  assert.equal(find(0, ".", "forward", false), 7);
});

test("F and T find backward", () => {
  assert.equal(find(10, "o", "back", false), 2);
  assert.equal(find(10, "o", "back", true), 3);
  assert.equal(find(10, "b", "back", true), 9);
});

test("a count picks the Nth match and too few matches do not move", () => {
  assert.equal(find(0, "o", "forward", false, 2), 2);
  assert.equal(find(0, "a", "forward", false, 3), 25);
  assert.equal(find(0, "a", "forward", false, 4), 0);
  assert.equal(find(0, "a", "forward", false, 2), 9);
});

test("a find reaches across line breaks, forward and back", () => {
  assert.equal(find(0, "q", "forward", false), 15);
  assert.equal(find(15, "f", "back", false), 0);
  assert.equal(find(12, "l", "forward", false), 24);
  assert.equal(find(0, "o", "forward", false, 3), 0);
});

test("a till find that would stop on a line break stops on the last character of the line", () => {
  assert.equal(find(0, "l", "forward", true), 22);
  assert.equal(find(26, "x", "back", true), 22);
  assert.equal(find_char("foo\nbar", 0, { char: "b", direction: "forward", till: true }, 1), 2);
});

test("the hit names the match, not the caret", () => {
  assert.deepEqual(find_char_hit(TEXT, 0, { char: "b", direction: "forward", till: true }, 1), { caret: 3, match: 4 });
  assert.equal(find_char_hit(TEXT, 0, { char: "Z", direction: "forward", till: false }, 1), undefined);
});

test("repeating a till find skips a match whose stop is where the caret already stands", () => {
  const till_b = { char: "b", direction: "forward", till: true } as const;
  assert.equal(find_char("a\nbxb", 0, till_b, 1), 0);
  assert.equal(find_char("a\nbxb", 0, till_b, 1, true), 3);
});

test("find_char_matches lists every start, exact case, with a surrogate pair whole", () => {
  assert.deepEqual(find_char_matches("abAb b", "b"), [1, 3, 5]);
  assert.deepEqual(find_char_matches("abAb b", "A"), [2]);
  assert.deepEqual(find_char_matches("a\u{1F600}b\u{1F600}", "\u{1F600}"), [1, 4]);
  assert.deepEqual(find_char_matches("", "a"), []);
  assert.deepEqual(find_char_matches("a b", " "), [1]);
});

test("repeating a till find steps over the adjacent match", () => {
  assert.equal(find(0, "o", "forward", true), 0);
  assert.equal(find(0, "o", "forward", true, 1, true), 1);
  assert.equal(find(10, "a", "back", true), 10);
  assert.equal(find(10, "a", "back", true, 1, true), 6);
});

test("start goes to index 0 when the text opens with a line break", () => {
  assert.equal(line_start_of("\nabc", 0), 0);
  assert.equal(line_start_of("\nabc", 1), 1);
  assert.equal(line_start_of("a\nbc", 3), 2);
  assert.equal(move_once("\nabc", 2, motion("start")), 0);
});

test("e steps over an emoji and ends on the start of an emoji that closes the word", () => {
  const text = "\u{1F600} a b\u{1F600}\u{1F600}";
  assert.equal(move_once(text, 0, motion("word_end")), 3);
  assert.equal(move_once(text, 3, motion("word_end")), 5);
  assert.equal(move_once(text, 5, motion("word_end")), 8);
  assert.equal(move_once("a\u{1F600}", 0, motion("word_end")), 1);
});

// The runs of vim 9.2's `utf_class` table (mbyte.c) as [first, last, class], class 2 punctuation and 4 and up one script each. The packed string in text_motion.ts must give exactly these.
const VIM_RUNS = [
  [0x37e, 0x37e, 2],
  [0x387, 0x387, 2],
  [0x55a, 0x55f, 2],
  [0x589, 0x589, 2],
  [0x5be, 0x5be, 2],
  [0x5c0, 0x5c0, 2],
  [0x5c3, 0x5c3, 2],
  [0x5f3, 0x5f4, 2],
  [0x60c, 0x60c, 2],
  [0x61b, 0x61b, 2],
  [0x61f, 0x61f, 2],
  [0x66a, 0x66d, 2],
  [0x6d4, 0x6d4, 2],
  [0x700, 0x70d, 2],
  [0x964, 0x965, 2],
  [0x970, 0x970, 2],
  [0xdf4, 0xdf4, 2],
  [0xe4f, 0xe4f, 2],
  [0xe5a, 0xe5b, 2],
  [0xf04, 0xf12, 2],
  [0xf3a, 0xf3d, 2],
  [0xf85, 0xf85, 2],
  [0x104a, 0x104f, 2],
  [0x10fb, 0x10fb, 2],
  [0x1361, 0x1368, 2],
  [0x166d, 0x166e, 2],
  [0x169b, 0x169c, 2],
  [0x16eb, 0x16ed, 2],
  [0x1735, 0x1736, 2],
  [0x17d4, 0x17dc, 2],
  [0x1800, 0x180a, 2],
  [0x200c, 0x206f, 2],
  [0x2070, 0x207f, 4],
  [0x2080, 0x2094, 5],
  [0x20a0, 0x27ff, 2],
  [0x2800, 0x28ff, 6],
  [0x2900, 0x2998, 2],
  [0x29d8, 0x29db, 2],
  [0x29fc, 0x29fd, 2],
  [0x2e00, 0x2e7f, 2],
  [0x3001, 0x3020, 2],
  [0x3040, 0x309f, 7],
  [0x30a0, 0x30ff, 8],
  [0x3300, 0x9fff, 9],
  [0xac00, 0xd7a3, 10],
  [0xf900, 0xfaff, 9],
  [0xfd3e, 0xfd3f, 2],
  [0xfe30, 0xfe6b, 2],
  [0xff00, 0xff0f, 2],
  [0xff1a, 0xff20, 2],
  [0xff3b, 0xff40, 2],
  [0xff5b, 0xff65, 2],
  [0x1d000, 0x1d24f, 2],
  [0x1d400, 0x1d7ff, 2],
  [0x1f000, 0x1f9ff, 2],
  [0x20000, 0x2a6df, 9],
  [0x2a700, 0x2b81f, 9],
  [0x2f800, 0x2fa1f, 9],
] as const;

test("the packed word class table gives every code point the class of vim's table", () => {
  const class_of = (code: number) => char_class(String.fromCodePoint(code), 0, false);
  const is_emoji = (code: number) => /\p{Emoji}/u.test(String.fromCodePoint(code));
  const is_blank = (code: number) => class_of(code) === 0;
  const wanted_in_runs = (code: number) => VIM_RUNS.find(([first, last]) => code >= first && code <= last)?.[2] ?? 1;
  for (let code = 0x100; code < 0x30000; code++) {
    if (code >= 0xd800 && code < 0xe000) continue;
    if (is_blank(code)) continue;
    assert.equal(class_of(code), is_emoji(code) ? 3 : wanted_in_runs(code), `U+${code.toString(16)}`);
  }
});

test("Hebrew keeps only three of its points as punctuation, as in vim", () => {
  assert.deepEqual([0x5bd, 0x5be, 0x5bf, 0x5c0, 0x5c1, 0x5c2, 0x5c3, 0x5c4].map((code) => char_class(String.fromCodePoint(code), 0, false)), [1, 2, 1, 2, 1, 1, 2, 1]);
});

test("a combining mark or a variation selector takes the class of its base", () => {
  assert.equal(char_class("a\u0301", 1, false), 1);
  assert.equal(char_class(".\u0301", 1, false), 2);
  assert.equal(char_class(" \u0301", 1, false), 0);
  assert.equal(char_class("\u2764\ufe0f", 1, false), 3);
  assert.equal(move_once("\u2764\ufe0fx y", 0, motion("word")), 2);
  assert.equal(move_once(".\u0301a b", 0, motion("word")), 2);
  assert.equal(move_once("e\u0301 x", 0, motion("word_end")), 3);
});

test("b, ge, B, E and gE walk over emoji and CJK as vim does", () => {
  const text = "a \u{1F600}. \u6f22\u5b57\u3072\u3089 b";
  const back = (from: number, big = false) => move_once(text, from, motion("word", { direction: "back", big }));
  const back_end = (from: number, big = false) => move_once(text, from, motion("word_end", { direction: "back", big }));
  assert.equal(back(4), 2);
  assert.equal(back(2), 0);
  assert.equal(back(11, true), 6);
  assert.equal(back_end(2), 0);
  assert.equal(back_end(6), 4);
  assert.equal(back_end(8), 7);
  assert.equal(back_end(11), 9);
  assert.equal(back_end(11, true), 9);
  assert.equal(move_once("\u{1F600}.", 2, motion("word_end", { direction: "back" })), 0);
  assert.equal(move_once(text, 2, motion("word_end", { big: true })), 4);
  assert.equal(move_once(text, 6, motion("word_end", { big: true })), 9);
});

test("a mark at the start of a line is a character of its own line", () => {
  const text = "a\n\u0301x";
  assert.equal(char_class(text, 2, false), 1);
  assert.equal(move_once(text, 0, motion("word")), 2);
  assert.equal(move_once(text, 0, motion("word_end")), 3);
  assert.equal(move_once("a\n\u0301 x", 0, motion("word")), 2);
  assert.equal(move_once("a\n\u0301 x", 2, motion("word")), 4);
});

test("after_base ends at a line break and takes no mark of the next line", () => {
  assert.equal(after_base("\ńx", 0), 1);
  assert.equal(after_base("áb", 0), 2);
  assert.equal(after_base("a\ń", 0), 1);
});

test("base_start never reuses a mark run from other text", () => {
  const marks = "́".repeat(5);
  const first = `ab${marks}c`;
  assert.equal(base_start(first, 4), 1);
  assert.equal(base_start(`xy${marks}c`, 4), 1);
  assert.equal(base_start(`a b${marks}`, 4), 2);
  assert.equal(base_start(`ab c${marks}`, 4), 3);
  assert.equal(base_start(`a\n${marks}`, 3), 2);
  assert.equal(base_start(first, 7), 7);
  assert.equal(base_start(first, 5), 1);
});

test("w crosses a long run of marks in linear time", () => {
  const text = `a b${"́".repeat(20000)} c`;
  const started = performance.now();
  assert.equal(move_once(text, 2, motion("word")), 20004);
  assert.equal(move_once(text, 20004, motion("word", { direction: "back" })), 2);
  // Linear takes a few ms and the quadratic scan took 17 s, so the wide limit does not flake.
  assert.ok(performance.now() - started < 1000);
});
