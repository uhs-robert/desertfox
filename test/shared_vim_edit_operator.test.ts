import assert from "node:assert/strict";
import { test } from "node:test";
import { field, press, run, shown } from "./support/vim_edit_run.ts";

const last_result = (start: string, keys: string) => {
  const f = press(field(start), keys);
  return { f, result: f.results[f.results.length - 1]! };
};

test("dw deletes to the next word", () => {
  assert.equal(run("|one two three", "dw"), "|two three");
  assert.equal(run("|one two three", "2dw"), "|three");
  assert.equal(run("|one two three", "d2w"), "|three");
  assert.equal(run("|one two three four five", "2d2w"), "|five");
});

test("cw on a word acts as ce", () => {
  assert.equal(run("|one two three", "cwX<Escape>"), "|X two three");
  assert.equal(run("|one two three", "2cwX<Escape>"), "|X three");
  assert.equal(run("o|ne two", "cwX<Escape>"), "o|X two");
  assert.equal(run("on|e two", "cwX<Escape>"), "on|X two");
  assert.equal(run("on|e two", "2cwX<Escape>"), "on|X");
  assert.equal(run("|a b", "cWX<Escape>"), "|X b");
});

test("cw on a blank acts as dw", () => {
  assert.equal(run("one| two", "cwX<Escape>"), "one|Xtwo");
});

test("dw on the last word of a line stays on the line", () => {
  assert.equal(run("one |two\nthree", "dw"), "one| \nthree");
  assert.equal(run("|one\nthree", "dw"), "|\nthree");
  assert.equal(run("|one two\nthree", "2dw"), "|\nthree");
});

test("dw on the last word of the text deletes to the end", () => {
  assert.equal(run("one |two", "dw"), "one| ");
  assert.equal(run("one tw|o", "dw"), "one t|w");
  assert.equal(run("|a", "dw"), "|");
  assert.equal(run("one |two  ", "dw"), "one| ");
});

test("dw on an empty line deletes the row, as the line break ends in column 0", () => {
  assert.equal(run("a\n|\nb", "dw"), "a\n|b");
  assert.equal(run("|a\n\nb", "2dw"), "|b");
  assert.equal(run("x |a\n\nb", "2dw"), "x| \nb");
});

test("a word motion from an empty row stops at column 0 of the next row and keeps its indent", () => {
  assert.equal(run("  ab\n|\n  cd", "dw"), "  ab\n  |cd");
  assert.equal(run("  ab\n|\n  cd", "cwX<Escape>"), "  ab\n|X\n  cd");
  assert.equal(run("  ab\n|\n  cd", "yw"), "  ab\n|\n  cd");
  assert.equal(run("  ab\n|\n  cd", "ywP"), "  ab\n|\n\n  cd");
});

test("ciw on an empty row starts an insert, and de on the last character takes it", () => {
  assert.equal(run("a\n|\nb", "ciwX<Escape>"), "a\n|X\nb");
  assert.equal(run("|", "ciwX<Escape>"), "|X");
  assert.equal(run("a\n|\nb", "diw"), "a\n|\nb");
  assert.equal(run("ab|c", "de"), "a|b");
  assert.equal(run("|a", "de"), "|");
});

test("de db dge take the ends their motions set", () => {
  assert.equal(run("|one two", "de"), "| two");
  assert.equal(run("one |two", "db"), "|two");
  assert.equal(run("one tw|o", "dge"), "o|n");
});

test("d with line motions", () => {
  assert.equal(run("one |two three", "d$"), "one| ");
  assert.equal(run("one |two three", "D"), "one| ");
  assert.equal(run("one |two three", "d0"), "|two three");
  assert.equal(run("  one |two", "d^"), "  |two");
  assert.equal(run("|\nb", "d$"), "|\nb");
  assert.equal(run("|a\nb\nc", "2D"), "|c");
});

test("dd deletes whole lines and leaves the caret on the first non-blank", () => {
  assert.equal(run("a\n|b\nc", "dd"), "a\n|c");
  assert.equal(run("a\nb\n|c", "dd"), "a\n|b");
  assert.equal(run("|only", "dd"), "|");
  assert.equal(run("a\n|b\n  c", "dd"), "a\n  |c");
  assert.equal(run("|a\nb\nc\nd", "2dd"), "|c\nd");
  assert.equal(run("|a\nb\nc\nd", "d2d"), "|c\nd");
});

test("dd with a count over the last line is refused, and over more lines than remain it takes them all", () => {
  const { f, result } = last_result("a\nb\n|c", "2dd");
  assert.equal(result.refused, true);
  assert.equal(f.text, "a\nb\nc");
  assert.equal(run("a\nb\n|c\nd", "9dd"), "a\n|b");
});

test("dj dk dG dgg act on whole lines", () => {
  assert.equal(run("a\n|b\nc\nd", "dj"), "a\n|d");
  assert.equal(run("a\nb\n|c\nd", "dk"), "a\n|d");
  assert.equal(run("a\n|b\nc\nd", "dG"), "|a");
  assert.equal(run("a\nb\n|c\nd", "dgg"), "|d");
  const { f, result } = last_result("a\n|b", "dj");
  assert.equal(result.refused, true);
  assert.equal(f.text, "a\nb");
});

test("an exclusive motion that ends in column 0 stops at the line before, and is linewise from the first non-blank", () => {
  assert.equal(run("one\n|two", "db"), "|two");
  assert.equal(run("one\nt|wo", "db"), "one\n|wo");
  assert.equal(run("one two\n|three", "db"), "one| \nthree");
});

test("x X dl dh work within the line", () => {
  assert.equal(run("a|bc", "x"), "a|c");
  assert.equal(run("ab|c", "x"), "a|b");
  assert.equal(run("a|bcd", "2x"), "a|d");
  assert.equal(run("a|bcd", "9x"), "|a");
  assert.equal(run("a|bc", "X"), "|bc");
  assert.equal(run("|abc", "X"), "|abc");
  assert.equal(run("|\nb", "x"), "|\nb");
});

test("s S C change", () => {
  assert.equal(run("a|bc", "sX<Escape>"), "a|Xc");
  assert.equal(run("a|bcd", "2sX<Escape>"), "a|Xd");
  assert.equal(run("one |two three", "CX<Escape>"), "one |X");
  assert.equal(run("one |two\nx", "SX<Escape>"), "|X\nx");
  assert.equal(run("a\n|b\nc", "ccX<Escape>"), "a\n|X\nc");
  assert.equal(run("|\nb", "sX<Escape>"), "|X\nb");
});

test("r replaces characters and keeps the caret on the last one", () => {
  assert.equal(run("|abc", "rx"), "|xbc");
  assert.equal(run("|abc", "2rx"), "x|xc");
  assert.equal(run("|abc", "4rx"), "|abc");
  assert.equal(run("a|bc", "r<Enter>"), "a\n|c");
  assert.equal(run("|abcd", "3r<Enter>"), "\n|d");
  assert.equal(run("|abc", "r<Space>"), "| bc");
});

test("J joins lines with one space between", () => {
  assert.equal(run("|a\nb", "J"), "a| b");
  assert.equal(run("|a\n   b", "J"), "a| b");
  assert.equal(run("|a \nb", "J"), "a |b");
  assert.equal(run("|a\n)b", "J"), "a|)b");
  assert.equal(run("|a\nb\nc\nd", "3J"), "a b| c\nd");
  assert.equal(run("|a\nb", "3J"), "a| b");
  assert.equal(run("a\n|b", "J"), "a\n|b");
  assert.equal(run("|\nb", "J"), "|b");
});

test("~ toggles case, moves right and stops at the line end", () => {
  assert.equal(run("|aBc", "~"), "A|Bc");
  assert.equal(run("|aBc", "3~"), "Ab|C");
  assert.equal(run("|aBc", "9~"), "Ab|C");
  assert.equal(run("|12", "~"), "1|2");
});

test("o O open lines, and i a I A place the caret", () => {
  assert.equal(run("a|b\nc", "oX<Escape>"), "ab\n|X\nc");
  assert.equal(run("a|b\nc", "OX<Escape>"), "|X\nab\nc");
  assert.equal(run("a|b", "iX<Escape>"), "a|Xb");
  assert.equal(run("a|b", "aX<Escape>"), "ab|X");
  assert.equal(run("  a|b", "IX<Escape>"), "  |Xab");
  assert.equal(run("a|b", "AX<Escape>"), "ab|X");
  assert.equal(run("|", "aX<Escape>"), "|X");
});

test("insert commands report their count, an operator change does not", () => {
  assert.deepEqual(last_result("|a", "3i").result.insert, { count: 3, fill: undefined });
  assert.deepEqual(last_result("|a", "3cw").result.insert, { count: 1, fill: undefined });
  assert.equal(last_result("|a", "l").result.insert, undefined);
});

test("text objects after an operator", () => {
  assert.equal(run("one t|wo three", "diw"), "one | three");
  assert.equal(run("one t|wo three", "daw"), "one |three");
  assert.equal(run("one t|wo three", "ciwX<Escape>"), "one |X three");
  assert.equal(run("one two thr|ee", "daw"), "one tw|o");
  assert.equal(run("|a b c d", "d2aw"), "|c d");
  assert.equal(run("a o|ne two", "d2aW"), "|a");
  assert.equal(last_result("a o|ne two", "d2aW").f.state.registers['"']?.text, " one two");
  assert.equal(run("  |b", "daw"), " | ");
  assert.equal(run(" |b", "daw"), "| ");
  assert.equal(run("x  |b c", "d2aw"), "|x");
  assert.equal(run("One. T|wo. Three.", "dis"), "One. | Three.");
  assert.equal(run("one t|wo", "dix"), "one t|wo");
  assert.equal(run("one t|wo three", "diW"), "one | three");
  assert.equal(run("a(b, c|)", "ci(X<Escape>"), "a(|X)");
  assert.equal(run('say "h|i"', 'ci"X<Escape>'), 'say "|X"');
});

test("a pair object that finds nothing is refused and changes nothing", () => {
  assert.equal(last_result("a|b", "di(").result.refused, true);
  assert.equal(last_result("a|b", 'ci"').result.refused, true);
});

test("a pair object over several lines follows the exclusive span rule", () => {
  assert.equal(run("f {\n  a\n  b|\n}", "di{"), "f {\n|}");
  assert.equal(run("f {\n  a|\n  b\n}", "ci{X<Escape>"), "f {\n|X\n}");
  assert.equal(run("f(\n  a|,\n  b)", "da("), "|f");
});

test("a paragraph object takes whole rows into a linewise register", () => {
  const f = press(field("a\n|b\n\nc"), "dip");
  assert.deepEqual(f.state.registers['"'], { text: "a\nb", linewise: true });
  assert.equal(run("|a\n\nb\n\nc", "d2apP"), "|a\n\nb\n\nc");
  assert.equal(run("a\n|b\n\nc", "yap"), "|a\nb\n\nc");
  assert.equal(run("a\n|b\n\nc", "dip."), "|c");
  assert.equal(last_result("a|b", "yap").result.refused, undefined);
  assert.equal(last_result("a|b", "d2ap").result.refused, true);
});

test("an unknown key cancels the pending operator", () => {
  assert.equal(run("|one two", "dQ"), "|one two");
  assert.equal(run("|one two", "dcw"), "one |two");
  assert.equal(run("|one two", "d<Escape>x"), "|ne two");
});

test("d* and dn take the text up to the match, exclusive", () => {
  assert.equal(run("|abc def abc", "d*"), "|abc");
  assert.equal(run("a|bc def abc", "d*"), "a|abc");
  assert.equal(run("|abc abc abc", "*dn"), "abc |abc");
  assert.equal(run("a|bc def abc abc", "*dn"), "abc def |abc");
  assert.equal(run("|abc abc abc", "d2*"), "|abc");
  assert.equal(run("|abc abc abc", "*dN"), "|abc abc");
  assert.equal(run("|abc abc abc", "2d2*"), "|abc abc");
  assert.equal(last_result("|abc def", "dn").result.refused, true);
});

test("d* that wraps takes the text back to the match, as in vim", () => {
  const f = press(field("foo bar foo baz |foo"), "d*");
  assert.equal(shown(f), "|foo");
  assert.deepEqual(f.state.registers['"'], { text: "foo bar foo baz ", linewise: false });
  assert.equal(run("f|oo bar foo", "d#"), "f|foo");
  assert.equal(run("foo bar fo|o", "d*"), "|o");
});

test("d* to the start of a later row follows the exclusive rule of vim", () => {
  assert.equal(run("|abc\nabc", "d*"), "|abc");
  assert.equal(run("a|bc\nabc", "d*"), "|a\nabc");
  assert.equal(run("x a|bc\nabc", "d*"), "x |a\nabc");
});

test("a search that lands on the caret takes nothing, still empties a yank and still repeats", () => {
  assert.equal(run("|abc def", "d*"), "|abc def");
  assert.equal(run("|abc def", "c*Z<Escape>"), "|Zabc def");
  const f = press(field("|abc def"), "yw");
  assert.equal(f.state.registers['"']!.text, "abc ");
  assert.deepEqual(press(f, "y*").state.registers['"'], { text: "", linewise: false });
  assert.equal(run("|abc def", "d*w."), "abc |def");
  assert.equal(press(field("|abc def"), "d*w.").results.at(-1)!.refused, undefined);
});

test("a yank of nothing empties the register where vim does, and a delete of nothing leaves it", () => {
  const taken = (start: string, keys: string) => press(press(field(start), "yw"), keys).state.registers['"']!.text;
  for (const [start, keys] of [["|abc def", "y0"], ["|abc def", "y^"], ["|abc def", "yh"], ["|abc def", "y*"], ["a\n|\nb", "y$"]] as const) assert.equal(taken(start, keys), "", `${start} ${keys}`);
  for (const [start, keys] of [["|abc def", "dh"], ["|abc def", "d0"]] as const) assert.equal(taken(start, keys), start.includes("abc") ? "abc " : "", `${start} ${keys}`);
});

// Cases below were compared with `vim -es` 9.2.
test("yiw, yiW and \"ayiw on an empty row set the register to an empty text, so a put adds nothing", () => {
  assert.equal(run("|ab\n\nc", "yljyiwP"), "ab\n|\nc");
  assert.equal(run("|ab\n\nc", "yljyiWP"), "ab\n|\nc");
  assert.equal(run("|ab\n\nc", 'yl"aylj"ayiw"aP'), "ab\n|\nc");
  // A counted object crosses rows: `y2iw` from the empty row takes its break and the next word.
  assert.equal(run("|ab\n\nc", "yljy2iwP"), "ab\n|\nc\nc");
  assert.equal(run("|ab\n\nbb", "jc2iwX<Escape>"), "ab\n|X");
});
