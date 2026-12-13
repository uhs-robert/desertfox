import assert from "node:assert/strict";
import { test } from "node:test";
import { field, press, run, shown } from "./support/vim_edit_run.ts";

// An emoji takes two UTF-16 units. No command may leave half of it.
const lone_surrogate = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

test("x takes a whole emoji and the register holds it whole", () => {
  assert.equal(run("|\u{1F600}a", "x"), "|a");
  assert.equal(run("a|\u{1F600}b", "x"), "a|b");
  assert.equal(run("|ab", "x").includes("\ud83d"), false);
  const f = press(field("|\u{1F600}a"), "x");
  assert.equal(f.state.registers['"']!.text, "\u{1F600}");
});

test("h and l step over an emoji, also under an operator", () => {
  assert.equal(run("|a\u{1F600}b", "ll"), "a\u{1F600}|b");
  assert.equal(run("a\u{1F600}|b", "hh"), "|a\u{1F600}b");
  assert.equal(run("a|\u{1F600}b", "lx"), "a|\u{1F600}");
  assert.equal(run("a|\u{1F600}b", "dl"), "a|b");
  assert.equal(run("a\u{1F600}|b", "dh"), "a|b");
  assert.equal(run("|a\u{1F600}b", "d2l"), "|b");
});

test("$ rests on a whole emoji and x takes it", () => {
  assert.equal(run("|a\u{1F600}", "$"), "a|\u{1F600}");
  assert.equal(run("|a\u{1F600}", "$x"), "|a");
});

test("~ r and a handle an emoji whole", () => {
  assert.equal(run("|\u{1F600}a", "~"), "\u{1F600}|a");
  assert.equal(run("a|\u{1F600}", "2~"), "a|\u{1F600}");
  assert.equal(run("|\u{1F600}", "rx"), "|x");
  assert.equal(run("|\u{1F600}a", "2rx"), "x|x");
  assert.equal(run("|\u{1F600}a", "3rx"), "|\u{1F600}a");
  assert.equal(run("|\u{1F600}b", "aX<Escape>"), "\u{1F600}|Xb");
});

test("f t p yank and visual keep an emoji whole", () => {
  assert.equal(run("|a\u{1F600}b", "f\u{1F600}x"), "a|b");
  assert.equal(run("|a\u{1F600}b", "yl$p"), "a\u{1F600}ba".replace("ba", "b|a"));
  assert.equal(run("|\u{1F600}a", "vd"), "|a");
  assert.equal(run("a|\u{1F600}", "vd"), "|a");
  assert.equal(run("|\u{1F600}a", "vly"), "|\u{1F600}a");
});

test("pair objects take an emoji inside whole and an emoji beside the delimiters", () => {
  assert.equal(run("(\u{1F600}|\u{1F600})", "di("), "(|)");
  assert.equal(run("\u{1F600}(a|\u{1F600})\u{1F600}", "da("), "\u{1F600}|\u{1F600}");
  assert.equal(run('\u{1F600} "\u{1F600}|a" \u{1F600}', 'di"'), '\u{1F600} "|" \u{1F600}');
  assert.equal(run('\u{1F600} |"a\u{1F600}" b', 'da"'), "\u{1F600} |b");
  assert.equal(run("\u{1F600}|\u{1F600}b \u{1F600}", "diW"), "| \u{1F600}");
  const again = press(field('x "|\u{1F600}\u{1F600}" y'), 'vi"i"d');
  assert.equal(shown(again), 'x | y');
  assert.equal(shown(press(field("|a\u{1F600} b"), "viWd")), "| b");
  assert.equal(lone_surrogate.test(press(field("|a\u{1F600} b"), "viW").text), false);
  assert.equal(press(field("|\u{1F600}\u{1F600} b"), "viWiW").caret, 4);
  const picked = press(field('x "\u{1F600}|\u{1F600}" y'), 'vi"');
  assert.deepEqual([picked.anchor, picked.caret], [3, 5]);
});

test("paragraph objects take rows of emoji whole", () => {
  assert.equal(run("\u{1F600}\n\u{1F600}|\u{1F600}\n\na", "dip"), "|\na");
  const picked = press(field("\u{1F600}\n\u{1F600}|\u{1F600}\n\na"), "vip");
  assert.deepEqual([picked.state.mode, picked.anchor, picked.caret], ["visual_line", 0, 3]);
  assert.equal(run("a\n\n\u{1F600}|x", "dap"), "|a");
});

test("T and its repeats stop after a whole emoji", () => {
  assert.equal(run("a\u{1F600}b|c", "dT\u{1F600}"), "a\u{1F600}|c");
  assert.equal(run("a\u{1F600}b|c", "T\u{1F600}x"), "a\u{1F600}|c");
  assert.equal(run("a\u{1F600}b\u{1F600}c|d", "T\u{1F600};"), "a\u{1F600}|b\u{1F600}cd");
});

test("; after t over an emoji advances, and dge takes the emoji whole", () => {
  assert.equal(run("|a\u{1F600}x b x", "tx"), "a|\u{1F600}x b x");
  assert.equal(run("|a\u{1F600}x b x", "tx;"), "a\u{1F600}x b| x");
  assert.equal(run("\u{1F600} |a", "dge"), "|");
});

test("a visual change repeats by characters, not by UTF-16 units", () => {
  assert.equal(run("|ab\n\u{1F600}z", "vldj."), "\n|");
});

test("Escape from insert steps back over a whole emoji", () => {
  assert.equal(run("|", "i\u{1F600}<Escape>"), "|\u{1F600}");
});

test("no lone surrogate survives a set of commands over emoji text", () => {
  for (const keys of ["x", "$x", "lx", "Xp", "2x", "dw", "de", "db", "D", "d$", "~", "5~", "rx", "3rx", "dl", "dh", "vd", "v$d", "vlld", "yl$p", "yllP", "J", "cwZ<Escape>", "ciwZ<Escape>", "daw", "diW", "daW", "di(", "da(", "ci\"X<Escape>", "va(d", "vi\"d", "dip", "dap", "vipd", "vapd", "dT\u{1F600}", "yT\u{1F600}P", "$T\u{1F600}x", "T\u{1F600};x", "t\u{1F600},x"]) {
    for (const start of ["|\u{1F600}a\u{1F600}b", "\u{1F600}|a\u{1F600}b", "\u{1F600}a|\u{1F600}b", "\u{1F600}a\u{1F600}|b", "|\u{1F600}\u{1F600}\u{1F600}", "a\u{1F600}\u{1F600}|"]) {
      const f = press(field(start), keys);
      assert.equal(lone_surrogate.test(f.text), false, `${keys} on ${start} gave ${JSON.stringify(f.text)}`);
      assert.equal(lone_surrogate.test(f.state.registers['"']?.text ?? ""), false, `${keys} on ${start} wrote half an emoji`);
      assert.ok(!(f.text.charCodeAt(f.caret) >= 0xdc00 && f.text.charCodeAt(f.caret) <= 0xdfff), `${keys} on ${start} put the caret inside an emoji`);
    }
  }
});

// Cases below were compared with `vim -es` 9.2.
test("e and 2e step over an emoji to the next word ends", () => {
  assert.equal(run("|\u{1F600} a b", "e"), "\u{1F600} |a b");
  assert.equal(run("|\u{1F600} a b", "2e"), "\u{1F600} a |b");
  assert.equal(run("|a\u{1F600}\u{1F600}b", "e"), "a\u{1F600}|\u{1F600}b");
});

test("w, e, dw and cw treat an astral letter as a word character", () => {
  assert.equal(run("|\u{10428}b c", "w"), "\u{10428}b |c");
  assert.equal(run("|\u{10428}b c", "e"), "\u{10428}|b c");
  assert.equal(run("|\u{10428}b c", "dw"), "|c");
  assert.equal(run("|\u{10428}b c", "cwX<Escape>"), "|X c");
});

test("an emoji is a word of its own, apart from punctuation and letters", () => {
  assert.equal(run("|\u{1F600}.", "dw"), "|.");
  assert.equal(run("|.\u{1F600}", "w"), ".|\u{1F600}");
  assert.equal(run("|a\u{1F600}", "cwX<Escape>"), "|X\u{1F600}");
  assert.equal(run("|\u{1F600}\u{1F600} a", "cwX<Escape>"), "|X a");
});

// Cases below were compared with `vim -es` 9.2.
test("Vr and V~ keep the caret on a character when the text changes length", () => {
  assert.equal(run("b\u{1F600}|\u00DF", "Vrx"), "|xxx");
  assert.equal(run("\u{1F600}\u{1F600}|a", "Vrx"), "|xxx");
  assert.equal(run("\u00DF\u{1F600}|.", "V~"), "|\u1E9E\u{1F600}.");
});
