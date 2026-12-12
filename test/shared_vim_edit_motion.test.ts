import assert from "node:assert/strict";
import { test } from "node:test";
import { press, field, run, shown } from "./support/vim_edit_run.ts";

test("h l w b e move by characters and words, never off the line", () => {
  assert.equal(run("|hello world", "l"), "h|ello world");
  assert.equal(run("hell|o\nworld", "l"), "hell|o\nworld");
  assert.equal(run("h|ello", "h"), "|hello");
  assert.equal(run("|hello world", "w"), "hello |world");
  assert.equal(run("hello |world", "b"), "|hello world");
  assert.equal(run("|hello world", "e"), "hell|o world");
  assert.equal(run("hello wor|ld", "ge"), "hell|o world");
  assert.equal(run("|a.b c", "W"), "a.b |c");
  assert.equal(run("|one two three four", "3w"), "one two three |four");
});

test("j and k move by logical line and keep their column", () => {
  assert.equal(run("abc|def\nxy\nlonger line", "j"), "abcdef\nx|y\nlonger line");
  assert.equal(run("abc|def\nxy\nlonger line", "jj"), "abcdef\nxy\nlon|ger line");
  assert.equal(run("abc|def\nxy\nlonger line", "jjk"), "abcdef\nx|y\nlonger line");
  assert.equal(run("a\nb", "j"), "a\n|b");
  assert.equal(run("a\nb", "k"), "|a\nb");
  assert.equal(run("|a\n\nb", "j"), "a\n|\nb");
});

test("the kept column is dropped when another key moves the caret", () => {
  assert.equal(run("abc|def\nxy\nlonger line", "jhj"), "abcdef\nxy\n|longer line");
});

test("$ goes to the last character, 0 and ^ to the line start and the first non-blank", () => {
  assert.equal(run("|ab cd\nef", "$"), "ab c|d\nef");
  assert.equal(run("ab |cd\nef", "0"), "|ab cd\nef");
  assert.equal(run("ab |cd", "^"), "|ab cd");
  assert.equal(run("  ab |cd", "^"), "  |ab cd");
  assert.equal(run("|ab\ncd\nef", "2$"), "ab\nc|d\nef");
  assert.equal(run("a|b\ncd", "$j"), "ab\nc|d");
});

test("gg and G go to the first and last line, a count picks a line", () => {
  assert.equal(run("a\n  b\nc|", "gg"), "|a\n  b\nc");
  assert.equal(run("|a\n  b\nc", "G"), "a\n  b\n|c");
  assert.equal(run("|a\n  b\nc", "2G"), "a\n  |b\nc");
  assert.equal(run("a\nb\n|c", "2gg"), "a\n|b\nc");
  assert.equal(run("a\nb\n|c", "9G"), "a\nb\n|c");
});

test("f t F T ; and , find on the line only", () => {
  assert.equal(run("|a,b,c", "f,"), "a|,b,c");
  assert.equal(run("|a,b,c", "2f,"), "a,b|,c");
  assert.equal(run("|a,b,c", "t,"), "|a,b,c");
  assert.equal(run("|ab,c", "t,"), "a|b,c");
  assert.equal(run("a,b,|c", "F,"), "a,b|,c");
  assert.equal(run("a,b,|c", "T,"), "a,b,|c");
  assert.equal(run("|a,b,c,d", "f,;"), "a,b|,c,d");
  assert.equal(run("|a,b,c,d", "f,;;,"), "a,b|,c,d");
  assert.equal(run("|ab\nc,d", "f,"), "|ab\nc,d");
});

test("a repeated till find advances instead of staying put", () => {
  assert.equal(run("|a,b,c,d", "t,"), "|a,b,c,d");
  assert.equal(run("|a,b,c,d", "t,;"), "a,|b,c,d");
});

test("a motion with nowhere to go is refused", () => {
  const f = press(field("|abc"), "h");
  assert.equal(f.results[0]!.refused, true);
  assert.equal(shown(f), "|abc");
});

test("the caret stays on a character in normal mode", () => {
  assert.equal(run("abc|", "l"), "ab|c");
  assert.equal(run("ab|c\n", "j"), "abc\n|");
  assert.equal(run("|", "w"), "|");
});

test("dw on the last word stops at its line when only blanks follow on a later row", () => {
  assert.equal(run("|ab\n ", "dw"), "|\n ");
  assert.equal(run("|ab cd\n ", "d2w"), "|\n ");
});
