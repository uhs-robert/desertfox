import assert from "node:assert/strict";
import { test } from "node:test";
import { field, press, run, shown } from "./support/vim_edit_run.ts";

// Every expected text below is what vim 9.2 gives for the same keys (vim -Nu NONE -es, feedkeys). A `|` marks the caret.

test("R overwrites the characters under the caret one by one", () => {
  assert.equal(run("|abcdef", "Rxy<Escape>"), "x|ycdef");
  assert.equal(run("a|bcdef", "Rxyz<Escape>"), "axy|zef");
  assert.equal(run("|abcdef", "R<Escape>"), "|abcdef");
  assert.equal(run("ab|cdef", "R<Escape>"), "a|bcdef");
  assert.equal(run("abcde|f", "R<Escape>"), "abcd|ef");
  assert.equal(run("|abc", "R<Space>x<Escape>"), " |xc");
  assert.equal(run("|abc\ndef", "Rxyzw<Escape>"), "xyz|w\ndef");
  assert.equal(run("|", "Rab<Escape>"), "a|b");
  assert.equal(run("a|bc\n\nd", "jRxy<Escape>"), "abc\nx|y\nd");
});

test("R appends at the end of a row and never replaces the line break", () => {
  assert.equal(run("a|bc", "Rxyzw<Escape>"), "axyz|w");
  assert.equal(run("abc|", "Rxy<Escape>"), "abx|y");
  assert.equal(run("abcdef|", "Rx<Escape>"), "abcde|x");
});

test("Enter in R breaks the row and replaces nothing", () => {
  assert.equal(run("|abcdef", "Rx<Enter>y<Escape>"), "x\n|ycdef");
  assert.equal(run("|abcdef", "Rxy<Enter>z<Backspace><Backspace><Escape>"), "x|ycdef");
  assert.equal(run("|abcdef", "R<Enter><Escape>"), "\n|abcdef");
  assert.equal(run("ab|c\ndef", "Rx<Enter><Enter>y<Escape>"), "abx\n\n|y\ndef");
});

test("Backspace restores the replaced character, then only moves left", () => {
  assert.equal(run("|abcdef", "Rxyz<Backspace><Escape>"), "x|ycdef");
  assert.equal(run("|abcdef", "Rxyz<Backspace><Backspace><Backspace><Escape>"), "|abcdef");
  assert.equal(run("|abcdef", "Rxy<Backspace><Backspace><Backspace>Z<Escape>"), "|Zbcdef");
  assert.equal(run("ab|cdef", "Rxy<Backspace><Backspace><Backspace>Z<Escape>"), "a|Zcdef");
  assert.equal(run("a|bcdef", "Rxy<Backspace><Backspace><Backspace><Backspace>Z<Escape>"), "|Zbcdef");
  assert.equal(run("a|b", "Rxyz<Backspace><Backspace><Escape>"), "a|x");
  assert.equal(run("a|b", "Rxyz<Backspace><Backspace><Backspace><Escape>"), "|ab");
  assert.equal(run("abc\n|def", "R<Backspace>Z<Escape>"), "abc|Z\ndef");
  assert.equal(run("abc\n|def", "Rx<Backspace><Backspace><Backspace>Z<Escape>"), "ab|Z\ndef");
  assert.equal(run("ab|cdef", "Rxy<C-h><Escape>"), "ab|xdef");
  assert.equal(run("ab|cdef", "R<Backspace>x<Escape>"), "a|xcdef");
  assert.equal(run("ab|cdef", "R<Backspace><Backspace>x<Backspace><Escape>"), "|abcdef");
  assert.equal(run("ab|cdef", "R<Backspace><Backspace>x<Backspace><Backspace><Backspace>Z<Escape>"), "|Zbcdef");
  assert.equal(run("ab|cdef", "Ry<Backspace><Backspace>x<Backspace><Backspace><Escape>"), "|abcdef");
  assert.equal(run("|abcdef", "Rxyz<Backspace>w<Escape>"), "xy|wdef");
});

test("a count repeats the net typed text over what follows at Escape", () => {
  assert.equal(run("|abcdefgh", "3Rab<Escape>"), "ababa|bgh");
  assert.equal(run("a|bc", "3Rab<Escape>"), "aababa|b");
  assert.equal(run("|abcdefgh", "3R<Escape>"), "|abcdefgh");
  assert.equal(run("|abcdef", "2Rxy<Backspace><Escape>"), "x|xcdef");
  assert.equal(run("|abcdefgh", "2Rx<Enter>y<Escape>"), "x\nyx\n|yefgh");
  assert.equal(run("|abcdefgh", "2Rxy<Backspace><Backspace><Escape>"), "|abcdefgh");
  assert.equal(run("|abcdef", "1Rxy<Escape>"), "x|ycdef");
  assert.equal(run("abcdef|", "2Rxy<Escape>"), "abcdexyx|y");
});

test(". types the net text of the last R again, and a count replaces the count", () => {
  assert.equal(run("|abcdefghij", "Rxyz<Backspace><Escape>l."), "xyx|yefghij");
  assert.equal(run("|abcdefghij", "Rxy<Escape>l3."), "xyxyxyx|yij");
  assert.equal(run("|abcdefghij", "2Rxy<Escape>l."), "xyxyxyx|yij");
  assert.equal(run("|abcdefghij", "2Rxy<Escape>l3."), "xyxyxyxyx|y");
  assert.equal(run("|abcdefghij", "Rxy<Escape>l.l."), "xyxyx|yghij");
  assert.equal(run("|abcdefghij", "Ra<Enter>b<Escape>l."), "a\nba\n|befghij");
  assert.equal(run("|abcdefghij", "Rab<Backspace><Backspace><Escape>l."), "|abcdefghij");
  assert.equal(run("|abcdefghij", "3Rxy<Escape>l."), "xyxyxyxyxyx|y");
  assert.equal(run("ab|cdefghij", "R<Backspace>x<Escape>0."), "|xxcdefghij");
  assert.equal(run("|abc", "Rxy<Escape>$."), "xyx|y");
  assert.equal(run("|abc", "Rx<Escape>j."), "|xbc");
});

test("arrows move inside R and start a new run (restore, undo and dot)", () => {
  assert.equal(run("|abcdefghij", "Rxy<ArrowLeft>z<Escape>"), "x|zcdefghij");
  assert.equal(run("|abcdefghij", "Rxy<ArrowLeft>z<Backspace><Escape>"), "|xycdefghij");
  assert.equal(run("|abcdefghij", "Rxy<ArrowLeft><Backspace><Backspace>Z<Escape>"), "|Zycdefghij");
  assert.equal(run("|abcdefghij", "Rxy<ArrowLeft><ArrowLeft><ArrowRight>Z<Backspace><Backspace><Escape>"), "|xycdefghij");
  assert.equal(run("|abcdefghij", "Rxy<ArrowRight>z<Backspace><Escape>"), "xy|cdefghij");
  assert.equal(run("|abcdefghij", "Rxy<ArrowLeft>zq<Backspace><Backspace><Backspace><Escape>"), "|xycdefghij");
  assert.equal(run("|abcdefghij", "Rxy<ArrowLeft><ArrowRight><Backspace><Escape>"), "|xycdefghij");
  assert.equal(run("|abcdefghij", "Rxy<ArrowLeft>z<Escape>0."), "|zxzcdefghij");
  assert.equal(run("|abcdefghij", "Rxy<ArrowLeft>z<Escape>$."), "xzcdefghi|zj");
  assert.equal(run("|abcdefghij", "Rxy<ArrowLeft>zq<Escape>0."), "z|qxzqdefghij");
  assert.equal(run("|abcdefghij", "Rxy<ArrowLeft>zq<Backspace><Escape>0."), "|zxzcdefghij");
  assert.equal(run("|abcdefghij", "Rxy<ArrowLeft><Escape>l."), "xx|ydefghij");
  assert.equal(run("|abcdefghij", "Rxy<ArrowLeft><Escape>"), "|xycdefghij");
  assert.equal(run("|abcdefghij", "3Rab<ArrowLeft>c<Escape>"), "a|ccdefghij");
  assert.equal(run("|abcdefghij", "3Rab<ArrowLeft><Escape>"), "|abcdefghij");
  assert.equal(run("|abcdefghij", "2Rxy<ArrowLeft>z<Escape>l."), "xz|zcdefghij");
  assert.equal(run("|abcdefghij", "Rxy<ArrowLeft>z<Escape>0.2."), "z|zzxzcdefghij");
  assert.equal(run("|abcdefghij", "Rxy<ArrowLeft>z<Escape>l3."), "xzzz|zcdefghij");
  assert.equal(run("abc\n|def", "Rx<ArrowLeft><ArrowLeft>Z<Escape>"), "abc\n|Zef");
  assert.equal(run("a|bc\ndef", "Rxy<ArrowRight><ArrowRight>Z<Escape>"), "axy|Z\ndef");
  assert.equal(run("ab|cdef\nxy", "Rab<ArrowDown>Z<Escape>"), "ababef\nxy|Z");
  assert.equal(run("abcdef\nxy", "$Ra<ArrowDown>Z<Escape>"), "abcdea\nxy|Z");
  assert.equal(run("|abcdef\nxy", "Ra<ArrowDown><ArrowDown>Z<Escape>"), "abcdef\nx|Z");
  assert.equal(run("abc\n|def", "Rx<ArrowUp><ArrowUp>Z<Escape>"), "a|Zc\nxef");
  assert.equal(run("|abcdef\nxy", "Rabcde<ArrowDown>Z<Escape>"), "abcdef\nxy|Z");
  assert.equal(run("|abcdef\nxy", "Rabcd<ArrowDown><ArrowUp>Z<Escape>"), "abcd|Zf\nxy");
  assert.equal(run("|abcdef\nxy\nklmnopq", "Rabcd<ArrowDown><ArrowDown>Z<Escape>"), "abcdef\nxy\nklmn|Zpq");
  assert.equal(run("|abcdef\n\nxyzuvw", "Rab<ArrowDown><ArrowDown>Z<Escape>"), "abcdef\n\nxy|Zuvw");
  assert.equal(run("ab|cdef\nghijkl", "Rxy<ArrowDown>z<Escape>"), "abxyef\nghij|zl");
});

test("a cell is a character with its combining marks, an emoji is one cell", () => {
  assert.equal(run("|e\u0301bc", "Rxy<Escape>"), "x|yc");
  assert.equal(run("|e\u0301bc", "Rxy<Backspace><Escape>"), "|xbc");
  assert.equal(run("|\u{1f600}bc", "Rxy<Escape>"), "x|yc");
  assert.equal(run("|\u{1f600}bc", "Rx<Backspace><Escape>"), "|\u{1f600}bc");
  assert.equal(run("|a\u0301\u0301b", "Rx<Escape>"), "|xb");
  assert.equal(run("|abc", "R\u{1f600}<Escape>"), "|\u{1f600}bc");
  assert.equal(run("|abc", "R\u{1f600}\u{1f600}<Backspace><Escape>"), "|\u{1f600}bc");
  assert.equal(run("|abc", "Rx\u0301y<Escape>"), "x\u0301|y");
  assert.equal(run("|abc", "R\u00df<Escape>"), "|\u00dfbc");
  assert.equal(run("|abc", "Rx\u0301y<Backspace><Escape>"), "|x\u0301c");
  assert.equal(run("|abc", "Rx\u0301y<Backspace><Backspace><Escape>"), "|bc");
  assert.equal(run("|abcd", "Rx\u0301y<Backspace><Backspace><Backspace><Escape>"), "|bcd");
  assert.equal(run("|abcd", "Rx\u0301y<Backspace><Backspace><Backspace><Backspace>Z<Escape>"), "|Zcd");
});


test("a Replace run in a password box records no text, so . types nothing and changes nothing before it", () => {
  const typed = press(field("|abcdefgh", true), "xRab<Escape>");
  assert.equal(typed.state.last_change?.typed, "");
  const before = typed.text;
  assert.equal(press(typed, "l.").text, before);
  assert.equal(press(field("|abcdef"), "Rhunter<Escape>").state.last_change?.typed, "hunter");
});

test("a field that changed to another text of the same length starts a new run", () => {
  const f = press(field("|abc"), "Rx");
  f.text = "Qbc";
  press(f, "<Backspace>");
  assert.equal(f.text, "Qbc");
});

test("a click in the middle of a run keeps the run's text for .", () => {
  const f = press(field("|abcdef"), "Rxy");
  f.caret = 4;
  assert.equal(shown(press(f, "<Escape>$.")), "xycdex|y");
});

test("a move down lands on a whole character, and the next key replaces all of it", () => {
  assert.equal(run("a|b\n\u{1f600}z", "R<ArrowDown>Z<Escape>"), "ab\n|Zz");
  assert.equal(run("a|b\n\u{1f600}z", "R<ArrowDown>Z<ArrowUp>Y<Escape>"), "a|Y\nZz");
});

test("a count on . becomes the count of the change, so the next . repeats it", () => {
  assert.equal(run("|abcdefghijklmnop", "Rxy<Escape>l3.l."), "xyxyxyxyxyxyx|yop");
  assert.equal(run("|abcdefghijklmnop", "2Rxy<Escape>l3.l."), "xyxyxyxyxyxyxyx|y");
  assert.equal(run("|abcdefghijklmnop", "Rxy<Escape>l3.l2.l."), "xyxyxyxyxyxyxyx|y");
});
