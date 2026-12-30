import assert from "node:assert/strict";
import { test } from "node:test";
import { field, press, shown } from "./support/vim_edit_run.ts";

// Expected results written from the rules of the targets.vim plugin, since `just test` cannot run it: the start, the keys, the text with `|` before the caret, and the unnamed register.
// A pair starts on the caret, ends on it, surrounds it, lies ahead or lies behind, in that order. `i` drops both separators and `a` keeps the leading one. Only the caret's row counts.
const RESULTS: [string, string, string, string][] = [
  ["a/b|b/c", "di/", "a/|/c", "bb"],
  ["a/b|b/c", "da/", "a|/c", "/bb"],
  ["a|/bb/c", "di/", "a/|/c", "bb"],
  ["a/bb|/c", "di/", "a/|/c", "bb"],
  ["a/b|/c/d", "di/", "a/b/|/d", "c"],
  ["a/bb|/c", "da/", "a|/c", "/bb"],
  ["|a/b/c", "di/", "a/|/c", "b"],
  ["a/b/c|", "di/", "a/|/c", "b"],
  ["a/b/c/d|", "di/", "a/b/|/d", "c"],
  ["|a/b/c/d", "da/", "a|/c/d", "/b"],
  ["a/b|/c/d", "da/", "a/b|/d", "/c"],
  ["a/bb|c/d/e", "ci/X<Escape>", "a/|X/d/e", "bbc"],
  ["a/b|b/c", "yi/", "a/|bb/c", "bb"],
  ["a/b|b/c", "ya/", "a|/bb/c", "/bb"],
  ["https://exam|ple.com/x", "di/", "https://|/x", "example.com"],
  ["https:|//example.com/x", "di/", "https:/|/example.com/x", ""],
  ["https:|//example.com/x", "ci/X<Escape>", "https:/|X/example.com/x", ""],
  ["a/\u0301b|b/c", "di/", "a/\u0301|/c", "bb"],
  ["a/\u0301b|b/c", "da/", "a|/c", "/\u0301bb"],
  ["a/\u0301b|b/c", "vi/d", "a/\u0301|/c", "bb"],
  ["a/\u0301|/b", "di/", "a/\u0301|/b", ""],
  ["https:|//example.com/x", "da/", "https:|/example.com/x", "/"],
  ["a/|\u{1F600}/b/c", "di/", "a/|/b/c", "\u{1F600}"],
  ["a/\u{1F600}/b|", "di/", "a/|/b", "\u{1F600}"],
  ["a/b\nc|/d/e", "di/", "a/b\nc/|/e", "d"],
  ["a/b/c\nd|e", "di/", "a/b/c\nd|e", ""],
  ["a/b\nc|/d", "di/", "a/b\nc|/d", ""],
  ["a|/b", "di/", "a|/b", ""],
  ["ab|c", "di/", "ab|c", ""],
  ["a/b|c", "di/", "a/b|c", ""],
  ["a/b|/c", "da/", "a|/c", "/b"],
  ["a|/b/c", "va/d", "a|/c", "/b"],
  ["a/b|b/c", "vi/d", "a/|/c", "bb"],
  ["a/b|b/c", "va/d", "a|/c", "/bb"],
  ["a/b|b/c", "vi/y", "a/|bb/c", "bb"],
  ["a.b|.c", "di.", "a.|.c", "b"],
  ["a.b|b.c", "di.", "a.|.c", "bb"],
  ["a-b|b-c", "di-", "a-|-c", "bb"],
  ["a_b|b_c", "di_", "a_|_c", "bb"],
  ["a,b|b,c", "di,", "a,|,c", "bb"],
  ["a&b|b&c", "di&", "a&|&c", "bb"],
  ["a&b|b&c", "da&", "a|&c", "&bb"],
  ["a/b|b-c-d", "di-", "a/bb-|-d", "c"],
  ["a/b|b-c", "di-", "a/b|b-c", ""],
  ["a b|b c", "di ", "a b|b c", ""],
  ["a/b|b/c", "d2i/", "a/b|b/c", ""],
  ["a/b|b/c", "2di/", "a/b|b/c", ""],
];

test("the separator objects pick the pair as targets.vim does", () => {
  for (const [start, keys, want, register] of RESULTS) {
    const f = press(field(start), keys);
    assert.equal(shown(f), want, `${JSON.stringify(start)} ${keys}`);
    assert.equal(f.state.registers['"']?.text ?? "", register, `${JSON.stringify(start)} ${keys} register`);
  }
});

test("a failed object changes nothing and is refused", () => {
  for (const [start, keys] of [["a|/b", "di/"], ["a/|/b", "yi/"], ["a/|/b", "vi/"], ["a/b|/c", "d2i/"], ["ab|c", "ya/"]] as const) {
    const f = press(field(start), keys);
    assert.equal(f.text, start.replace("|", ""), `${start} ${keys}`);
    assert.equal(f.results.at(-1)!.refused, true, `${start} ${keys}`);
  }
});

test("i between adjacent separators takes no text, and a takes the leading one", () => {
  assert.equal(press(field("a/|/b"), "da/").text, "a/b");
});

test("dot repeats the change in another field", () => {
  const first = press(field("a/b|b/c"), "di/");
  const second = press({ ...field("x/yyy|/z"), state: first.state }, ".");
  assert.equal(shown(second), "x/|/z");
});

test("a visual selection of a separator object turns V into v and recomputes a grown selection", () => {
  const line = press(field("a/b|b/c\nd"), "Vi/");
  assert.equal(line.state.mode, "visual");
  assert.deepEqual([line.anchor, line.caret], [2, 3]);
  const before = press(field("a/b/c|/d/e"), "vl");
  assert.notEqual(before.anchor, before.caret);
  const grown = press(before, "i/");
  assert.deepEqual([grown.anchor, grown.caret], [6, 6]);
});
