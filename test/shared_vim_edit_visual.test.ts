import assert from "node:assert/strict";
import { test } from "node:test";
import { field, press, run } from "./support/vim_edit_run.ts";

const ends = (start: string, keys: string) => {
  const f = press(field(start), keys);
  return { mode: f.state.mode, anchor: f.anchor, caret: f.caret, text: f.text };
};

test("v starts a selection at the caret, motions move its caret end", () => {
  assert.deepEqual(ends("|one two", "v"), { mode: "visual", anchor: 0, caret: 0, text: "one two" });
  assert.deepEqual(ends("|one two", "ve"), { mode: "visual", anchor: 0, caret: 2, text: "one two" });
  assert.deepEqual(ends("|one two", "v3l"), { mode: "visual", anchor: 0, caret: 3, text: "one two" });
  assert.deepEqual(ends("|one\ntwo", "vj"), { mode: "visual", anchor: 0, caret: 4, text: "one\ntwo" });
});

test("o swaps the ends, v and V switch or leave the mode, Escape leaves it", () => {
  assert.deepEqual(ends("|one two", "vwo"), { mode: "visual", anchor: 4, caret: 0, text: "one two" });
  assert.equal(ends("|ab", "vV").mode, "visual_line");
  assert.equal(ends("|ab", "Vv").mode, "visual");
  assert.equal(ends("|ab", "vv").mode, "normal");
  assert.equal(ends("|ab", "VV").mode, "normal");
  assert.deepEqual(ends("|abc", "vl<Escape>"), { mode: "normal", anchor: 1, caret: 1, text: "abc" });
});

test("text objects select in visual mode and grow", () => {
  assert.deepEqual(ends("o|ne two", "viw"), { mode: "visual", anchor: 0, caret: 2, text: "one two" });
  assert.deepEqual(ends("o|ne two", "vaw"), { mode: "visual", anchor: 0, caret: 3, text: "one two" });
  assert.deepEqual(ends("o|ne two three", "vawaw"), { mode: "visual", anchor: 0, caret: 7, text: "one two three" });
});

test("pair objects and iW select in visual mode", () => {
  assert.deepEqual(ends("a (b |c) d", "vi("), { mode: "visual", anchor: 3, caret: 5, text: "a (b c) d" });
  assert.deepEqual(ends("a (b |c) d", "va("), { mode: "visual", anchor: 2, caret: 6, text: "a (b c) d" });
  assert.deepEqual(ends("a o|ne.two c", "viW"), { mode: "visual", anchor: 2, caret: 8, text: "a one.two c" });
  assert.deepEqual(ends("a o|ne.two c", "vaW"), { mode: "visual", anchor: 2, caret: 9, text: "a one.two c" });
  assert.deepEqual(ends("a |one.two c.d", "vaWaW"), { mode: "visual", anchor: 2, caret: 12, text: "a one.two c.d" });
  assert.equal(run('x "a|b" y', 'vi"c1<Escape>'), 'x "|1" y');
  assert.equal(run("f(a, b|)", "vi(y$p"), "f(a, b)a, |b");
});

test("ip and ap in visual mode switch to linewise and act on whole rows", () => {
  assert.equal(run("a\n|b\n\nc", "vipd"), "|\nc");
  assert.equal(run("a\n|b\n\nc", "vapd"), "|c");
  assert.equal(run("a\n|b\n\nc", "Vipy"), "|a\nb\n\nc");
  assert.equal(run("a\n|b\n\nc\nd", "vipdjvipd"), "|");
  assert.equal(run("|a\n\nb\n\nc", "vipip<Escape>"), "a\n|\nb\n\nc");
});

test("d x c s y act on the selection and return to normal mode", () => {
  assert.equal(run("|one two", "ved"), "| two");
  assert.equal(run("|one two", "vex"), "| two");
  assert.equal(run("|one two", "vecX<Escape>"), "|X two");
  assert.equal(run("|one two", "vesX<Escape>"), "|X two");
  assert.equal(run("|one two", "veyP"), "on|eone two");
  assert.equal(ends("|one two", "ved").mode, "normal");
});

test("a yank leaves the caret at the start of the selection", () => {
  assert.equal(run("one |two", "vby"), "|one two");
  assert.equal(run("|one two", "vey"), "|one two");
});

test("V works on whole lines", () => {
  assert.equal(run("a\n|b\nc", "Vd"), "a\n|c");
  assert.equal(run("a\n|b\nc", "Vjd"), "|a");
  assert.equal(run("|a\nb\nc", "Vjd"), "|c");
  assert.equal(run("a\n|b", "Vyp"), "a\nb\n|b");
  assert.equal(run("a\n|b\nc", "VcX<Escape>"), "a\n|X\nc");
});

test("a selection that ends on an empty line takes its line break", () => {
  assert.equal(run("a\n|\nb", "vd"), "a\n|b");
});

test("$ in visual mode takes the line break, until another key moves the caret", () => {
  assert.equal(run("|abc\nd", "v$d"), "|d");
  assert.equal(run("|abc\nd", "v$yP"), "|abc\nabc\nd");
  assert.equal(run("|abc\nd", "v$hd"), "|\nd");
  assert.equal(run("|abc\nd", "v$hhd"), "|c\nd");
  assert.equal(run("|abc\nd", "v$2hd"), "|c\nd");
  assert.equal(run("|abc\nd\ne", "v$jd"), "|e");
});

test("a backward selection starts on its own row's break, o keeps the break and a move drops it", () => {
  assert.equal(run("abc\nd|ef\ngh", "vk$d"), "abc|f\ngh");
  assert.equal(run("|abc\nd", "v$od"), "|d");
  assert.equal(run("|abc\nd", "v$old"), "|a\nd");
  assert.equal(run("|abc\nd", "v$hd"), "|\nd");
  assert.equal(run("|abc\nd", "v$hhd"), "|c\nd");
  assert.equal(run("|abc\nd", "v$2hd"), "|c\nd");
});

test(". after a visual change through the break keeps the break", () => {
  assert.equal(run("|abc\ndef\nghi\njk", "v$dj."), "def\n|jk");
  assert.equal(run("|abc\ndef\nghi\njk", "v$jd."), "|");
});

test("~ toggles the selected text", () => {
  assert.equal(run("|abc", "vl~"), "|ABc");
  assert.equal(run("|abc\ndef", "V~"), "|ABC\ndef");
});

test("p replaces the selection with the register and keeps the old text in the register", () => {
  assert.equal(run("|one two", "yiwwviwp"), "one on|e");
  assert.equal(run("|one two", "yiwwviwpP"), "one ontw|oe");
  assert.equal(run("|one two", "yiwwviwP"), "one on|e");
});

test("P in visual mode leaves the register alone", () => {
  assert.equal(run("|one two", "yiwwviwPbP"), "one on|eone");
});

test("a linewise register into a characterwise selection splits the line, a characterwise one into rows makes a row", () => {
  assert.equal(run("|a\nb", "yyjvp"), "a\n\n|a\n");
  assert.equal(run("|ab\ncd", "ylj" + "Vp"), "ab\n|a");
});

test("a count extends a visual motion", () => {
  assert.deepEqual(ends("|abcdef", "v2l"), { mode: "visual", anchor: 0, caret: 2, text: "abcdef" });
});

test("unbound keys cancel in visual mode and the selection stays", () => {
  assert.deepEqual(ends("|abc", "vlQ"), { mode: "visual", anchor: 0, caret: 1, text: "abc" });
});

test("J joins the selected rows as one edit, and a single row joins with the next", () => {
  assert.equal(run("|a\nb\nc\nd", "VjjJ"), "a b| c\nd");
  assert.equal(run("|a\nb\nc", "vJ"), "a| b\nc");
  assert.equal(ends("|a\nb", "VjJ").mode, "normal");
  assert.equal(run("|a\nb\nc\nd", "vj$J"), "a| b\nc\nd", "after $ the selection reaches the break and joins no row more");
  assert.equal(run("|a\n\nb", "vjJ"), "|a\nb", "a selection that ends on an empty row joins that row only");
});

test("r puts one character in place of every selected character and keeps the line breaks", () => {
  assert.equal(run("|one two", "ver"), "on|e two", "a half-typed r changes nothing yet");
  assert.equal(run("|one two", "ver-"), "|--- two");
  assert.equal(run("|ab\ncd", "Vjrx"), "|xx\nxx");
  assert.equal(run("|a\u{1F600}b", "vllrx"), "|xxx", "an emoji is one character");
  assert.equal(ends("|ab", "vlrx").mode, "normal");
});

test("a visual J and a visual r repeat with . over the same amount of text", () => {
  assert.equal(run("|a\nb\nc\nd\ne", "VjJj."), "a b\nc| d\ne");
  assert.equal(run("|abcd efgh", "vlrxw."), "xxcd |xxgh");
});

// Cases below were compared with `vim -es` 9.2.
test("Vr, V~ and Vy put the caret on the row start unless the caret end is on a higher row", () => {
  assert.equal(run("a|bc", "Vrx"), "|xxx");
  assert.equal(run("a|bc", "V~"), "|ABC");
  assert.equal(run("a|bc", "Vy"), "|abc");
  assert.equal(run("abc\nde|f", "Vkrx"), "|xxx\nxxx");
  assert.equal(run("abc\nde|f", "Vk~"), "AB|C\nDEF");
  assert.equal(run("abc\nde|f", "Vky"), "ab|c\ndef");
  assert.equal(run("ab|c\ndef", "Vj~"), "|ABC\nDEF");
  assert.equal(run("ab|c\ndef", "Vjy"), "|abc\ndef");
  assert.equal(run("abc\nd|ef", "Vkj~"), "abc\n|DEF");
  assert.equal(run("abc\nd|ef", "Vkjy"), "abc\n|def");
  assert.equal(run("  ab|c\n def", "Vj~"), "|  ABC\n DEF");
});

// Cases below were compared with `vim -es` 9.2.
test("u and U lower or raise the selection, leave the mode and rest the caret at its start", () => {
  assert.equal(run("|Abc DeF\nxyZ ß\nQq", "vlllU"), "|ABC DeF\nxyZ ß\nQq");
  assert.equal(run("|Abc DeF\nxyZ ß\nQq", "vjlU"), "|ABC DEF\nXYZ ß\nQq");
  assert.equal(run("|Abc DeF\nxyZ ß\nQq", "Vu"), "|abc def\nxyZ ß\nQq");
  assert.equal(run("|Abc DeF\nxyZ ß\nQq", "jVkU"), "|ABC DEF\nXYZ ẞ\nQq");
  assert.equal(run("Abc |DeF\nxyZ ß", "vlu"), "Abc |deF\nxyZ ß");
  assert.equal(run("|Abc DeF", "vl3U"), "|ABc DeF");
  assert.equal(run("abcd\ne|fgh", "VklU"), "AB|CD\nEFGH");
  assert.equal(run("|ŉa", "vlU"), "|ŉA");
});

test("u and U write no register", () => {
  const f = press(field("|Abc"), "vly");
  press(f, "vlU");
  assert.equal(f.state.registers['"']?.text, "Ab");
});

test(". repeats u and U over the same amount of text", () => {
  assert.equal(run("|abcdef", "vlUll."), "AB|CDef");
  assert.equal(run("|ab\ncd\nef\ngh", "VUjj."), "AB\ncd\n|EF\ngh");
});

test(". repeats a visual u, U or ~ that changed nothing, not the change before it", () => {
  assert.equal(run("|xab\nab", "xvlu."), "|ab\nab");
  assert.equal(run("|xab\nab", "xVu."), "|ab\nab");
});
