import assert from "node:assert/strict";
import { test } from "node:test";
import { field, press, run } from "./support/vim_edit_run.ts";

// "😀" takes two UTF-16 units. No command may leave half of it.
const lone_surrogate = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

test("x takes a whole emoji and the register holds it whole", () => {
  assert.equal(run("|😀a", "x"), "|a");
  assert.equal(run("a|😀b", "x"), "a|b");
  assert.equal(run("|ab", "x").includes("\ud83d"), false);
  const f = press(field("|😀a"), "x");
  assert.equal(f.state.registers['"']!.text, "😀");
});

test("h and l step over an emoji, also under an operator", () => {
  assert.equal(run("|a😀b", "ll"), "a😀|b");
  assert.equal(run("a😀|b", "hh"), "|a😀b");
  assert.equal(run("a|😀b", "lx"), "a|😀");
  assert.equal(run("a|😀b", "dl"), "a|b");
  assert.equal(run("a😀|b", "dh"), "a|b");
  assert.equal(run("|a😀b", "d2l"), "|b");
});

test("$ rests on a whole emoji and x takes it", () => {
  assert.equal(run("|a😀", "$"), "a|😀");
  assert.equal(run("|a😀", "$x"), "|a");
});

test("~ r and a handle an emoji whole", () => {
  assert.equal(run("|😀a", "~"), "😀|a");
  assert.equal(run("a|😀", "2~"), "a|😀");
  assert.equal(run("|😀", "rx"), "|x");
  assert.equal(run("|😀a", "2rx"), "x|x");
  assert.equal(run("|😀a", "3rx"), "|😀a");
  assert.equal(run("|😀b", "aX<Escape>"), "😀|Xb");
});

test("f t p yank and visual keep an emoji whole", () => {
  assert.equal(run("|a😀b", "f😀x"), "a|b");
  assert.equal(run("|a😀b", "yl$p"), "a😀ba".replace("ba", "b|a"));
  assert.equal(run("|😀a", "vd"), "|a");
  assert.equal(run("a|😀", "vd"), "|a");
  assert.equal(run("|😀a", "vly"), "|😀a");
});

test("T and its repeats stop after a whole emoji", () => {
  assert.equal(run("a😀b|c", "dT😀"), "a😀|c");
  assert.equal(run("a😀b|c", "T😀x"), "a😀|c");
  assert.equal(run("a😀b😀c|d", "T😀;"), "a😀|b😀cd");
});

test("; after t over an emoji advances, and dge takes the emoji whole", () => {
  assert.equal(run("|a😀x b x", "tx"), "a|😀x b x");
  assert.equal(run("|a😀x b x", "tx;"), "a😀x b| x");
  assert.equal(run("😀 |a", "dge"), "|");
});

test("a visual change repeats by characters, not by UTF-16 units", () => {
  assert.equal(run("|ab\n😀z", "vldj."), "\n|");
});

test("Escape from insert steps back over a whole emoji", () => {
  assert.equal(run("|", "i😀<Escape>"), "|😀");
});

test("no lone surrogate survives a set of commands over emoji text", () => {
  for (const keys of ["x", "$x", "lx", "Xp", "2x", "dw", "de", "db", "D", "d$", "~", "5~", "rx", "3rx", "dl", "dh", "vd", "v$d", "vlld", "yl$p", "yllP", "J", "cwZ<Escape>", "ciwZ<Escape>", "daw", "dT😀", "yT😀P", "$T😀x", "T😀;x", "t😀,x"]) {
    for (const start of ["|😀a😀b", "😀|a😀b", "😀a|😀b", "😀a😀|b", "|😀😀😀", "a😀😀|"]) {
      const f = press(field(start), keys);
      assert.equal(lone_surrogate.test(f.text), false, `${keys} on ${start} gave ${JSON.stringify(f.text)}`);
      assert.equal(lone_surrogate.test(f.state.registers['"']?.text ?? ""), false, `${keys} on ${start} wrote half an emoji`);
      assert.ok(!(f.text.charCodeAt(f.caret) >= 0xdc00 && f.text.charCodeAt(f.caret) <= 0xdfff), `${keys} on ${start} put the caret inside an emoji`);
    }
  }
});
