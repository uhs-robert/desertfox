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

test("% jumps to the match of the first bracket at or after the caret, through nesting and rows", () => {
  assert.equal(run("|x (a (b) c) y", "%"), "x (a (b) c|) y");
  assert.equal(run("x (a (b) c|) y", "%"), "x |(a (b) c) y");
  assert.equal(run("|(a\nb)", "%"), "(a\nb|)");
  assert.equal(run("|(a [b] }", "%"), "|(a [b] }");
  assert.equal(run("|no brackets", "%"), "|no brackets");
});

test("% skips brackets in quotes and escaped brackets, as vim does", () => {
  assert.equal(run("|(a ')' b)", "%"), "(a ')' b|)");
  assert.equal(run('x |(a "(" b) y', "%"), 'x (a "(" b|) y');
  assert.equal(run("|(a \\) b)", "%"), "(a \\) b|)");
});

test("d% and y% take the span from the caret through the match, and d% on a closer reaches back", () => {
  assert.equal(run("|x (a b) y", "d%"), "| y");
  assert.equal(run("x |(a\nb) y", "d%"), "x | y");
  assert.equal(run("x (a b|) y", "d%"), "x | y");
  assert.equal(run("|x (a b) y", "y%p"), "xx (a b|) (a b) y");
});

test("a count before % goes to that percent of the rows, and over 100 is refused", () => {
  assert.equal(run("|a\nb\nc\nd", "50%"), "a\n|b\nc\nd");
  assert.equal(run("|a\nb\nc\nd", "100%"), "a\nb\nc\n|d");
  const f = press(field("|a\nb"), "101%");
  assert.equal(f.results.at(-1)!.refused, true);
});

test("} and { go to the nearest empty row, and a row of blanks is not empty", () => {
  assert.equal(run("|a\nb\n\nc", "}"), "a\nb\n|\nc");
  assert.equal(run("|a\n \nb\n\nc", "}"), "a\n \nb\n|\nc");
  assert.equal(run("|a\n\nb\n\nc", "2}"), "a\n\nb\n|\nc");
  assert.equal(run("a\n\nb\n|c", "{"), "a\n|\nb\nc");
  assert.equal(run("a\nb|", "{"), "|a\nb");
});

test("} without a later empty row ends on the last character, and a count that runs out is refused", () => {
  assert.equal(run("|ab\ncd", "}"), "ab\nc|d");
  const f = press(field("|a\n\nb"), "3}");
  assert.equal(f.results.at(-1)!.refused, true);
});

test("d} and d{ follow the exclusive-to-linewise rule, and d} at the end of the text takes whole rows", () => {
  assert.equal(run("|a\nb\n\nc", "d}"), "|\nc");
  assert.equal(run("a\n\nb\n|c", "d{"), "a\n|c");
  assert.equal(run("|a\nb\nc", "d}"), "|");
  assert.equal(run("|a\n\nb", "d}"), "|\nb");
  assert.equal(run("x a| b\n\nc", "d}"), "x |a\n\nc");
  assert.equal(run("|a\nb\nc", "d2e"), "|");
});

test("% { and } move the caret in visual mode and extend the selection", () => {
  assert.equal(run("|(a b) c", "v%d"), "| c");
  assert.equal(run("|a\nb\n\nc", "v}d"), "|c");
});

test("d2w with the count running off a text that ends in an empty row keeps that row, as vim does", () => {
  assert.equal(run("a\n|\n\n", "d2w"), "a\n|");
  assert.equal(run("a\n|\n\n", "d2W"), "a\n|");
  assert.equal(run("a\n|\n\n", "d3w"), "a\n|");
});

test("c and y do not take whole rows for a multi-row span, only d does", () => {
  assert.equal(run("x\n|a\nb", "c2e"), "x\n|");
  assert.equal(run("x\n|a\nb", "d2e"), "|x");
  const f = press(field("x\n|a\nb"), "y2e");
  assert.deepEqual(f.state.registers['"'], { text: "a\nb", linewise: false });
  assert.equal(f.text, "x\na\nb");
});

test("% scans a long single row in one pass", () => {
  const text = `(${"a".repeat(80000)})`;
  const started = performance.now();
  const f = press(field(text), "%");
  assert.equal(f.caret, text.length - 1);
  assert.ok(performance.now() - started < 300, `took ${performance.now() - started} ms`);
});

test("a word motion that runs off a text ending in a line break follows the exclusive rule for column 0, as vim does", () => {
  assert.equal(run("aa\n\n|.\n\t\n()", "d2W"), "aa\n|");
  assert.equal(run("aa\n\n.\n|\t\n()", "d2W"), "aa\n\n|.");
  assert.equal(run("\n|a\n.((", "d3W"), "|");
  assert.equal(run("b\t.\n \n.\n| b", "d3w"), "b\t.\n \n.\n|");
  assert.equal(run("\n| \n", "d3W"), "\n|");
  assert.equal(run("\n|\t\n", "d2w"), "\n|");
});

test("* and # go to the next and previous whole word, case sensitive, around the end of the text", () => {
  assert.equal(run("|foo bar foo baz foo", "*"), "foo bar |foo baz foo");
  assert.equal(run("foo bar foo baz |foo", "*"), "|foo bar foo baz foo");
  assert.equal(run("|foo bar foo baz foo", "#"), "foo bar foo baz |foo");
  assert.equal(run("foo bar foo baz fo|o", "#"), "foo bar |foo baz foo");
  assert.equal(run("|abc xabc abc Abc", "*"), "abc xabc |abc Abc");
  assert.equal(run("x\n|foo\nbar foo", "*"), "x\nfoo\nbar |foo");
  assert.equal(run("a|b", "*"), "|ab");
  assert.equal(run("fo|o bar", "*"), "|foo bar");
});

test("* on a non-keyword searches the next keyword on the line, else the punctuation run", () => {
  assert.equal(run("a |+++ b a b", "*"), "a +++ b a |b");
  assert.equal(run("a |+++ +++", "*"), "a +++ |+++");
  assert.equal(run("a +|++", "*"), "a |+++");
  assert.equal(run("a.|b a.b", "*"), "a.b a.|b");
  assert.equal(run("ab|-- ab--", "*"), "|ab-- ab--");
  assert.equal(run("abc | ", "*"), "abc | ");
  assert.equal(run("abc\n|\nabc", "*"), "abc\n|\nabc");
  assert.equal(press(field("abc\n|\nabc"), "*").results[0]!.refused, true);
});

test("n and N repeat the search in its direction and against it, and a count steps further", () => {
  assert.equal(run("|abc abc abc", "*n"), "abc abc |abc");
  assert.equal(run("|abc abc abc", "*N"), "|abc abc abc");
  assert.equal(run("|abc abc abc", "#nN"), "abc abc |abc");
  assert.equal(run("|abc abc abc", "2*"), "abc abc |abc");
  assert.equal(run("|abc abc abc", "5*"), "abc abc |abc");
  assert.equal(run("|abc abc abc", "*2n"), "|abc abc abc");
  assert.equal(run("|abc", "*"), "|abc");
});

test("n with no search is refused and changes nothing", () => {
  const f = press(field("a|bc abc"), "n");
  assert.equal(f.results[0]!.refused, true);
  assert.equal(shown(f), "a|bc abc");
  assert.equal(press(field("a|bc abc"), "N").results[0]!.refused, true);
});

test("a search made in a password box is not kept", () => {
  const f = press(field("|foo foo", true), "*");
  assert.equal(shown(f), "foo |foo");
  assert.equal(f.state.last_search, undefined);
  assert.equal(press(f, "n").results.at(-1)!.refused, true);
});

test("the search keys widen a visual selection", () => {
  assert.equal(run("|abc def abc", "v*d"), "|bc");
  assert.equal(run("|abc def abc", "*vnd"), "|bc");
});

test("a BMP emoji is a word of its own, and a combining mark stays with its base", () => {
  assert.equal(run("|❤ foo ❤", "*"), "❤ foo |❤");
  assert.equal(run("|café cafe café", "*"), "café cafe |café");
  assert.equal(run("|a❤b a❤b", "*"), "a❤b |a❤b");
});

test("Hiragana, Katakana, Han and Hangul are word classes of their own, as in vim", () => {
  assert.equal(run("|ひらカナ ひら ひらカナ", "*"), "ひらカナ |ひら ひらカナ");
  assert.equal(run("ab|カナ カナ", "*"), "abカナ |カナ");
  assert.equal(run("|한글ab 한글 한글ab", "*"), "한글ab |한글 한글ab");
  assert.equal(run("|abカナ", "w"), "ab|カナ");
  assert.equal(run("|abカナ", "e"), "a|bカナ");
  assert.equal(run("|ひら漢字", "e"), "ひ|ら漢字");
  assert.equal(run("|abひらカナ漢字", "diw"), "|ひらカナ漢字");
});

test("a zero-width space is a blank, and a character above Latin-1 is a word character unless vim's table says otherwise", () => {
  assert.equal(run("|a​b c", "w"), "a​|b c");
  assert.equal(run("|a†b c", "w"), "a|†b c");
  assert.equal(run("|aअb c", "w"), "aअb |c");
  assert.equal(run("|a×b c", "w"), "a×b |c");
  assert.equal(run("|aªb c", "w"), "a|ªb c");
});

test("# and * over emoji and CJK find the same run, as in vim", () => {
  assert.equal(run("a \u{1F600} b |\u{1F600}", "#"), "a |\u{1F600} b \u{1F600}");
  assert.equal(run("a \u{1F600} b |\u{1F600}", "*"), "a |\u{1F600} b \u{1F600}");
  assert.equal(run("\u6f22\u5b57 a |\u6f22\u5b57", "#"), "|\u6f22\u5b57 a \u6f22\u5b57");
  assert.equal(run("a |\u6f22\u5b57\u3072\u3089 \u6f22\u5b57", "*"), "a \u6f22\u5b57\u3072\u3089 |\u6f22\u5b57");
});

test("a combining mark stays with its base for w, e and dw", () => {
  assert.equal(run("|\u2764\ufe0fx y", "w"), "\u2764\ufe0f|x y");
  assert.equal(run("|\u2764\ufe0fx y", "dw"), "|x y");
  assert.equal(run("|.\u0301a b", "dw"), "|a b");
  assert.equal(run("|e\u0301 x", "e"), "e\u0301 |x");
  assert.equal(run("|a\u05c1a b", "w"), "a\u05c1a |b");
});

// Compared with `vim -es` 9.2: a mark on the next row is not part of an empty row, and a mark after an opening quote is inside the quote.
test("viw on an empty row takes no mark of the next row", () => {
  assert.equal(run("|\ńx", "viwd"), "|́x");
  assert.equal(run("|\ńx", "viwx"), "|́x");
});

test("di\" and ci\" keep the opening quote when a mark follows it", () => {
  assert.equal(run("\"́|x\"", 'di"'), '"|"');
  assert.equal(run("\"́|x\"", 'ci"Z<Escape>'), '"|Z"');
});

// Cases below were compared with `vim -es` 9.2.
test("w W e E from the last word land on the empty last row when the text ends with a line break", () => {
  assert.equal(run("|a\n\n\n\n", "e"), "a\n\n\n\n|");
  assert.equal(run("a  a.|b\n", "w"), "a  a.b\n|");
  assert.equal(run("a  a.|b\n", "W"), "a  a.b\n|");
  assert.equal(run("a  a.|b\n", "e"), "a  a.b\n|");
  assert.equal(run("|a\n", "E"), "a\n|");
  assert.equal(run("|a\n", "2w"), "a\n|");
  assert.equal(run("|a\n\n", "w"), "a\n|\n");
  assert.equal(run("a\n\n|", "w"), "a\n\n|");
});

// Cases below were compared with `vim -es` 9.2.
test("e and E under an operator reach the trailing empty row, so the line break goes too", () => {
  assert.equal(run("a |b\n", "de"), "a| ");
  assert.equal(run("a |b\n", "dE"), "a| ");
  assert.equal(run("a |b\n", "ved"), "a| ");
  assert.equal(run("a |b\n", "vEd"), "a| ");
  assert.equal(run("a |b\n", "vex"), "a| ");
  assert.equal(run("|a b\n", "d2e"), "|");
  assert.equal(run("|a\n", "y2ep"), "a|a\n\n");
});

// Compared with `vim -es` 9.2: backward ge also goes through the last-row walk.
test("ge and gE under an operator work from the trailing empty row and from the last word", () => {
  assert.equal(run("a b\n|", "dge"), "a| ");
  assert.equal(run("a b\n|", "dgE"), "a| ");
  assert.equal(run("a |b\n", "dge"), "|\n");
  assert.equal(run("a |b\n", "dgE"), "|\n");
});

// Compared with `vim -Nu NONE -es` 9.2 (gg first): a counted ge step that starts on the first character refuses the command and leaves the caret on the partial target.
test("a counted ge or gE under an operator refuses when a later step starts at the text start", () => {
  assert.equal(run("a |b\n", "d2ge"), "|a b\n");
  assert.equal(run("a |b\n", "d2gE"), "|a b\n");
  assert.equal(run("a b |c", "d3ge"), "|a b c");
  assert.equal(run("a b |c", "c3ge"), "|a b c");
  assert.equal(run("a b |c", "y3gep"), "|a b c");
  assert.equal(run("a\n|b", "d9ge"), "|a\nb");
  assert.equal(run("|a b", "d2gE"), "|a b");
  assert.equal(run("a . |b", "d3gE"), "|a . b");
  assert.equal(run("a.b |c", "d4ge"), "|a.b c");
  assert.equal(run("\n|a", "d2ge"), "|\na");
  const changed = press(field("a b |c"), "c3ge");
  assert.equal(changed.inserting, false);
  assert.equal(changed.state.mode, "normal");
  // A refusal resets the preferred column, as in vim.
  assert.equal(run("a\nabc|def", "kd2gej"), "a\n|abcdef");
});

test("a ge step that runs into the text start still succeeds and ends the walk", () => {
  assert.equal(run("a|b cd", "d3ge"), "| cd");
  assert.equal(run("ab |cd", "d3ge"), "|d");
  assert.equal(run(" |a", "d2ge"), "|");
  assert.equal(run("a b |c", "d2ge"), "|");
  assert.equal(run("a . |b", "d2gE"), "|");
  assert.equal(run("a.b |c", "d3ge"), "|");
  assert.equal(run("a.b |c", "d3gE"), "|");
  assert.equal(run("x\n\n\n|b", "d3ge"), "|");
});

test("a plain counted ge keeps the partial move", () => {
  assert.equal(run("a |b", "2ge"), "|a b");
});
