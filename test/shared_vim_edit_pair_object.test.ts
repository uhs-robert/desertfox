import assert from "node:assert/strict";
import { test } from "node:test";
import { field, press, run } from "./support/vim_edit_run.ts";

const ends = (start: string, keys: string) => {
  const f = press(field(start), keys);
  return { mode: f.state.mode, anchor: f.anchor, caret: f.caret, text: f.text };
};

test("a quote object takes the pair around the caret, or the first pair ahead on the line", () => {
  assert.equal(run('say "h|i" now', 'di"'), 'say "|" now');
  assert.equal(run('say |"hi" now', 'di"'), 'say "|" now');
  assert.equal(run('say "hi|" now', 'di"'), 'say "|" now');
  assert.equal(run('a|b "x" "y"', 'di"'), 'ab "|" "y"');
  assert.equal(run('a|b "x', 'di"'), 'a|b "x');
  assert.equal(run("it's |here", "di'"), "it's |here");
  assert.equal(run("a `c|d` b", "da`"), "a |b");
});

test("a quote object works on the caret's line only", () => {
  assert.equal(run('a|b\n"x"', 'di"'), 'a|b\n"x"');
  assert.equal(run('"a\nb|" "c"', 'di"'), '"a\nb"|"c"');
});

test("a quote after the caret and before another pair pairs from the nearest quote behind, as vim does", () => {
  assert.equal(run('"a" |b "c"', 'di"'), '"a"|"c"');
});

test("a backslash escapes a quote", () => {
  assert.equal(run('"a\\"|b" c', 'di"'), '"|" c');
  assert.equal(run('x |"a\\"b" c', 'di"'), 'x "|" c');
  assert.equal(run('"a\\\\|" b', 'di"'), '"|" b');
});

test("a quote around takes the blanks after the pair, else the blanks before it", () => {
  assert.equal(run('say "h|i"  now', 'da"'), "say |now");
  assert.equal(run('say "h|i"', 'da"'), "sa|y");
  assert.equal(run('"h|i" now', 'da"'), "|now");
});

test("a count of two on a quote object takes the quotes without the blanks", () => {
  assert.equal(run('say "h|i" now', 'd2i"'), "say | now");
});

test("an empty quote pair changes between the quotes", () => {
  assert.equal(run('x |"" y', 'ci"Z<Escape>'), 'x "|Z" y');
  assert.equal(run('x "|" y', 'ci"Z<Escape>'), 'x "|Z" y');
  assert.equal(run('x "|" y', 'di"'), 'x "|" y');
});

test("a bracket object takes the innermost pair around the caret, a count takes outer pairs", () => {
  assert.equal(run("(a|b)", "di("), "(|)");
  assert.equal(run("(a|b)", "da)"), "|");
  assert.equal(run("f(a(b|c)d)", "dib"), "f(a(|)d)");
  assert.equal(run("f(a(b|c)d)", "d2ib"), "f(|)");
  assert.equal(run("f(a(b|c)d)", "d2ab"), "|f");
  assert.equal(run("f(a(b|c)d)", "d3ib"), "f(a(b|c)d)");
  assert.equal(run("x = [a, [b|, c], d]", "da["), "x = [a, |, d]");
  assert.equal(run("x = [a, [b|, c], d]", "di]"), "x = [a, [|], d]");
  assert.equal(run("a <b|> c", "di<"), "a <|> c");
  assert.equal(run("a <b|> c", "da>"), "a | c");
  assert.equal(run("{a|b}", "diB"), "{|}");
  assert.equal(run("{a|b}", "daB"), "|");
});

test("the caret on a bracket counts as inside its pair", () => {
  assert.equal(run("|(ab)", "di("), "(|)");
  assert.equal(run("(ab|)", "di("), "(|)");
  assert.equal(run("(a|b)c", "da("), "|c");
});

test("a bracket object outside any pair goes forward to the next opening bracket, as vim does", () => {
  assert.equal(run("|x (ab) y", "di("), "x (|) y");
  assert.equal(run("|x (a (b) c) y", "di("), "x (|) y");
  assert.equal(run("|x (a (b) c) y", "d2i("), "x (a (|) c) y");
  assert.equal(run("|x\n(ab)", "di("), "x\n(|)");
  assert.equal(run("|x (ab) y", "da("), "x | y");
  assert.equal(run("|x ) (ab) y", "di("), "|x ) (ab) y");
  assert.equal(run("a(b)|c", "di("), "a(b)|c");
  assert.equal(run("|ab", "da]"), "|ab");
});

test("a yank of an empty pair empties the register, and a delete of one leaves it", () => {
  assert.equal(run("|abc\n()", "yiwjyi(P"), "abc\n(|)");
  assert.equal(run("|abc\n()", "yiwjdi(P"), "abc\n(ab|c)");
});

test("a delete of an empty pair is repeated by a dot", () => {
  assert.equal(run("|() (xy)", "di(f(."), "() (|)");
});

test("a selection that holds a quote keeps its anchor for another quote object", () => {
  assert.equal(run('"a|bc" xx "def"', 'v4li"d'), '"a|"');
  assert.equal(run('"a|bc"', 'vhi"d'), '"|"');
});

test("a bracket object ignores quotes and a bracket after a backslash", () => {
  assert.equal(run('f("a|)b")', "di("), 'f(|)b")');
  assert.equal(run("f(a \\) |b)", "di("), "f(|)");
});

test("an empty bracket pair changes between the brackets, and is not changed by d", () => {
  assert.equal(run("f(|)", "ci(Z<Escape>"), "f(|Z)");
  assert.equal(run("f(|)", "di("), "f(|)");
});

test("an inner brace object on its own lines takes the lines between, linewise", () => {
  assert.equal(run("if (x) {\n    fo|o\n}", "di{"), "if (x) {\n|}");
  assert.equal(run("if (x) {\n  foo\n  b|ar\n}", "di{"), "if (x) {\n|}");
  assert.equal(run("if (x) {\n    fo|o\n  }", "di{"), "if (x) {\n  |}");
  assert.equal(run("if (x) {\n    fo|o\n}", "ci{Z<Escape>"), "if (x) {\n|Z\n}");
  const f = press(field("if (x) {\n    fo|o\n}"), "yi{");
  assert.deepEqual(f.state.registers['"'], { text: "    foo", linewise: true });
});

test("an inner brace object not on its own lines is characterwise", () => {
  assert.equal(run("if (x) { fo|o }", "di{"), "if (x) {|}");
  assert.equal(run("f(\n  a,\n  b|)", "di("), "f(\n|)");
  assert.equal(run("{\n|}", "di{"), "{\n|}");
});

test("the caret on the indent before a brace counts as on that brace", () => {
  assert.equal(run("|  {\n  x\n  }", "di{"), "  {\n  |}");
});

test("an around brace object takes the braces and no more", () => {
  assert.equal(run("if (x) {\n    fo|o\n}\nz", "da{"), "if (x)| \nz");
});

test("iW and aW take a run of non-blanks", () => {
  assert.equal(run("a |one two  three", "diW"), "a | two  three");
  assert.equal(run("a one.t|wo  three", "diW"), "a |  three");
  assert.equal(run("a one.t|wo  three", "daW"), "a |three");
  assert.equal(run("a o|ne two three", "d2aW"), "a |three");
  assert.equal(run("a o|ne.two three", "ciWX<Escape>"), "a |X three");
  assert.equal(run("one two|", "daW"), "on|e");
});

test("iW on an empty row starts an insert when changed", () => {
  assert.equal(run("a\n|\nb", "ciWX<Escape>"), "a\n|X\nb");
});

test("an operator on a pair object repeats with a dot", () => {
  assert.equal(run('"a|b" "cd"', 'ci"Z<Escape>fc.'), '"Z" "|"');
  assert.equal(run("(a|b) (cd)", "di(f(."), "() (|)");
});

test("a pair object sets the register for a yank and the caret at its start", () => {
  const f = press(field('x "h|ey" y'), 'yi"');
  assert.equal(f.state.registers['"']!.text, "hey");
  assert.equal(f.caret, 3);
});

test("visual mode selects the inside of a pair, and a second object takes the pair with its delimiters", () => {
  assert.deepEqual(ends("(a|b c)", "vi("), { mode: "visual", anchor: 1, caret: 4, text: "(ab c)" });
  assert.deepEqual(ends("(a|b c)", "va("), { mode: "visual", anchor: 0, caret: 5, text: "(ab c)" });
  assert.deepEqual(ends("(a|b c)", "vi(i("), { mode: "visual", anchor: 1, caret: 4, text: "(ab c)" });
  assert.deepEqual(ends("f(a(b|c)d)", "vi(i("), { mode: "visual", anchor: 2, caret: 7, text: "f(a(bc)d)" });
  assert.deepEqual(ends("x \"h|i\" y", 'vi"'), { mode: "visual", anchor: 3, caret: 4, text: 'x "hi" y' });
  assert.deepEqual(ends('x "h|i" y', 'va"'), { mode: "visual", anchor: 2, caret: 6, text: 'x "hi" y' });
  assert.deepEqual(ends('x "h|i" y', 'vi"i"'), { mode: "visual", anchor: 2, caret: 5, text: 'x "hi" y' });
});

test("visual mode with a count takes outer pairs, and quotes with the quotes", () => {
  assert.deepEqual(ends("f(a(b|c)d)", "v2i("), { mode: "visual", anchor: 2, caret: 7, text: "f(a(bc)d)" });
  assert.deepEqual(ends('x "h|i" y', 'v2i"'), { mode: "visual", anchor: 2, caret: 5, text: 'x "hi" y' });
});

test("visual mode refuses an empty inner bracket object, and selects both quotes of an empty quote pair", () => {
  assert.deepEqual(ends("f(|)", "vi("), { mode: "visual", anchor: 2, caret: 2, text: "f()" });
  assert.deepEqual(ends('x "|" y', 'vi"'), { mode: "visual", anchor: 3, caret: 2, text: 'x "" y' });
});

test("visual line mode becomes characterwise on a pair object", () => {
  assert.equal(ends("(a|b)", "Vi(").mode, "visual");
  assert.equal(ends('"a|b"', 'Vi"').mode, "visual");
});

test("visual mode over an inner brace object on its own lines takes the line break after the last line", () => {
  assert.equal(run("if (x) {\n    fo|o\n}\nz", "vi{d"), "if (x) {\n|}\nz");
  assert.equal(run("if (x) {\n  a\n  b|\n}", "vi{y"), "if (x) {\n|  a\n  b\n}");
});

test("a visual change on a pair object repeats with a dot", () => {
  assert.equal(run("(a|b) (cd)", "vi(df(l."), "() (|)");
});

test("a pair object in visual mode on another line than the anchor is refused for quotes", () => {
  assert.deepEqual(ends('"a\nb|"', 'vki"'), { mode: "visual", anchor: 4, caret: 1, text: '"a\nb"' });
});

test("a refused pair object keeps a selection that runs through a line break", () => {
  assert.equal(run('{\n  foo\n}\nz', 'vi{i"d'), "{\n|}\nz");
});

test("a long indent before a brace is read once per row", () => {
  const started = Date.now();
  assert.equal(run("|" + " ".repeat(60000) + "{x}", "di{").length, 60003);
  assert.ok(Date.now() - started < 1000, `took ${Date.now() - started} ms`);
});

const last_refused = (start: string, keys: string): boolean | undefined => {
  const f = press(field(start), keys);
  return f.results[f.results.length - 1]!.refused;
};

test("ip takes the paragraph or the blank run under the caret, as whole rows", () => {
  assert.equal(run("a\n|b\n\nc", "dip"), "|\nc");
  assert.equal(run("a\nb\n|\n\nc", "dip"), "a\nb\n|c");
  assert.equal(run("a\n|b\n\nc", "yipP"), "|a\nb\na\nb\n\nc");
  assert.equal(run("a\n|b\n\nc", "cipX<Escape>"), "|X\n\nc");
  assert.equal(run("|a", "dip"), "|");
  assert.equal(run("|", "dip"), "|");
});

test("a row of blanks counts as blank", () => {
  assert.equal(run("a\n|b\n  \t\nc", "dip"), "  |\t\nc");
  assert.equal(run("a\n\n |\t\nc", "dip"), "a\n|c");
});

test("ap takes the paragraph and the blank rows after it, else the blank rows before it", () => {
  assert.equal(run("a\n|b\n\n\nc", "dap"), "|c");
  assert.equal(run("x\n\na\n|b", "dap"), "|x");
  assert.equal(run("a\n\n|\nb", "dap"), "|a");
  assert.equal(run("a\n\n|\n\nb", "dap"), "|a");
});

test("a count takes more paragraphs and blank runs, and a count past the end is refused", () => {
  assert.equal(run("|a\n\nb\n\nc", "d2ip"), "|b\n\nc");
  assert.equal(run("|a\n\nb\n\nc", "d3ip"), "|\nc");
  assert.equal(run("|a\n\nb\n\nc", "d2ap"), "|c");
  assert.equal(run("|a\n\nb", "d3ip"), "|");
  assert.equal(run("|a\n\nb", "d5ap"), "|a\n\nb");
  assert.equal(last_refused("|a\n\nb", "d5ap"), true);
});

test("a form feed row or an nroff macro row starts a paragraph", () => {
  assert.equal(run("a\n|b\n.PP\nc", "dip"), "|.PP\nc");
  assert.equal(run("a\n.SH x\n|b", "dip"), "|a");
  assert.equal(run("a\nb\n\f\n|c", "dip"), "a\n|b");
  assert.equal(run("a\n|b\n.Px\nc", "dip"), "|");
});
test("ip in visual mode makes the selection linewise, and a second ip widens it by a paragraph", () => {
  assert.deepEqual(ends("a\n|b\n\nc", "vip"), { mode: "visual_line", anchor: 0, caret: 2, text: "a\nb\n\nc" });
  assert.deepEqual(ends("a\n|b\n\nc", "Vip"), { mode: "visual_line", anchor: 0, caret: 2, text: "a\nb\n\nc" });
  assert.deepEqual(ends("|a\nb\n\nc\n\n\nd", "vipip"), { mode: "visual_line", anchor: 0, caret: 4, text: "a\nb\n\nc\n\n\nd" });
  assert.deepEqual(ends("|a\n\nb\n\nc", "vapap"), { mode: "visual_line", anchor: 0, caret: 5, text: "a\n\nb\n\nc" });
  assert.deepEqual(ends("|a\n\nb\n\nc", "v3ip"), { mode: "visual_line", anchor: 0, caret: 3, text: "a\n\nb\n\nc" });
});

test("ip widens a selection that began below the caret backward, and keeps a charwise mode", () => {
  assert.deepEqual(ends("a\n\nb\n|c", "vkkip"), { mode: "visual", anchor: 5, caret: 0, text: "a\n\nb\nc" });
  assert.deepEqual(ends("a\n\nb\n|c", "Vkkip"), { mode: "visual_line", anchor: 5, caret: 0, text: "a\n\nb\nc" });
});

test("a widening that runs out of text moves as far as it can and is refused", () => {
  const f = press(field("|a\nb\n\nc"), "vip5ip");
  assert.deepEqual([f.state.mode, f.caret, f.results[f.results.length - 1]!.refused], ["visual_line", 5, true]);
});

test("V on a one-row paragraph widens from the caret row, where v takes just the row", () => {
  assert.deepEqual(ends("|a\n\nb", "Vip"), { mode: "visual_line", anchor: 0, caret: 2, text: "a\n\nb" });
  assert.deepEqual(ends("|a\n\nb", "vip"), { mode: "visual_line", anchor: 0, caret: 0, text: "a\n\nb" });
  assert.deepEqual(ends("|a\n\nb", "Vap"), { mode: "visual_line", anchor: 0, caret: 3, text: "a\n\nb" });
});

test("a paragraph object repeats with a dot, from an operator or from a visual selection", () => {
  const changed = press(field("|a\nb\n\nc\nd"), "cipX<Escape>jj.");
  assert.deepEqual([changed.text, changed.inserting], ["X\n\n", true]);
  assert.equal(run("|a\n\nb\n\nc\n\nd", "dap."), "|c\n\nd");
  assert.equal(run("|a\nb\n\nc\nd\n\ne\nf", "vipd."), "|d\n\ne\nf");
  assert.equal(run("|a\n\nb\n\nc", "vapd."), "|c");
});

test("the caret after a paragraph delete lands on a form feed, which is no blank in vim", () => {
  assert.equal(run("a\n|b\n\n\fx\nz", "dip"), "|\n\fx\nz");
  assert.equal(run("a\n|b\n\n\f\nz", "dap"), "|\f\nz");
  assert.equal(run("\fx\n|b", "kddiQ<Escape>"), "|Qb");
  assert.equal(run("|\fx", "l^iQ<Escape>"), "|Q\fx");
});
