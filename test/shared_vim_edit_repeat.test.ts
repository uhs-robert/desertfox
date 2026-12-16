import assert from "node:assert/strict";
import { test } from "node:test";
import { field, press, run } from "./support/vim_edit_run.ts";
import { vim_key, initial_state } from "../src/shared/vim_edit/index.ts";
import { BLOCK_OPS } from "../src/shared/vim_edit/block.ts";

test(". repeats an edit with its operator, motion and count", () => {
  assert.equal(run("|abcd", "x."), "|cd");
  assert.equal(run("|a b c d", "dw."), "|c d");
  assert.equal(run("|a b c d e", "d2w."), "|e");
  assert.equal(run("|abcdef", "2x."), "|ef");
  assert.equal(run("|abc", "~."), "AB|c");
  assert.equal(run("|a\nb\nc", "J."), "a b| c");
  assert.equal(run("|abc", "rxl."), "x|xc");
  assert.equal(run("|a\nb", "yyp."), "a\na\n|a\nb");
});

test("a count on . replaces the count of the change", () => {
  assert.equal(run("|abcdefgh", "2x3."), "|fgh");
  assert.equal(run("|abcdefgh", "2x3.."), "|");
  assert.equal(run("|a b c d e f", "dw3."), "|e f");
});

test("a register of the change goes with it", () => {
  assert.equal(run("|ab", '"ayl"ap.'), "aa|ab");
});

test("a change that starts an insert is repeated up to the insert, the typed text is the adapter's", () => {
  const f = press(field("|one two"), "ciwX<Escape>w");
  press(f, ".");
  const result = f.results[f.results.length - 1]!;
  assert.equal(result.edit?.insert, "");
  assert.equal(f.text, "X ");
  assert.deepEqual(result.insert, { count: 1, fill: undefined });
  for (const keys of ["i", "a", "o", "O", "I", "A"]) assert.deepEqual(press(press(field("|ab"), keys + "<Escape>"), ".").results.pop()!.insert, { count: 1, fill: undefined }, keys);
});

test("motions, yanks and undo are not repeated", () => {
  assert.equal(run("|abcd", "xlyl."), "b|d");
  assert.equal(run("|abcd", "xu."), "|cd");
});

test(". with nothing to repeat is refused", () => {
  const result = press(field("|a"), ".").results[0]!;
  assert.equal(result.refused, true);
});

test("a visual change repeats on the same amount of text", () => {
  assert.equal(run("|abcd efgh", "vld."), "| efgh");
  assert.equal(run("|ab\ncd\nef\ngh", "Vjd."), "|");
  assert.equal(run("|abcdef", "vld."), "|ef");
  assert.equal(run("|abcdef", "vl~l."), "A|bCdef");
});

test("a failed command does not replace the last change", () => {
  assert.equal(run("|abc", "x9rZ."), "|c");
  assert.equal(run("|a b c", "dwf!."), "|c");
});

test("a repeat leaves the state ready for the next key", () => {
  let state = initial_state();
  const view = { text: "abcd", caret: 0, anchor: 0 };
  state = vim_key(state, "x", view).state;
  const repeated = vim_key(state, ".", { ...view, text: "bcd" });
  assert.equal(repeated.edit?.start, 0);
  assert.equal(repeated.state.parse.typed.length, 0);
});

test(". after d* searches again from the caret, and . after dn uses the current search", () => {
  assert.equal(run("f|oo bar foo baz foo", "d*."), "|foo baz foo");
  assert.equal(run("|foo bar foo bar foo bar", "*dn."), "|foo bar");
  assert.equal(run("|foo bar foo baz foo", "*dn."), "|foo");
});

test("n after a repeat uses the search of the last * or #", () => {
  assert.equal(run("|ab cd ab cd", "*x.n"), "|ab cd  cd");
  assert.equal(run("|ab cd ab cd", "*xn"), "|ab cd b cd");
});

test(". repeats a block > over the same rows and width from the caret", () => {
  const block = { ...BLOCK_OPS, draw_: () => {}, clear_: () => {} };
  let text = "ab\nab\nab\nab";
  let state = initial_state();
  let at = { caret: 1, anchor: 1 };
  for (const key of ["<C-v>", "j", ">", "j", "j", "."]) {
    const result = vim_key(state, key, { text, ...at, block, indent: { width: 2, expand: true } });
    state = result.state;
    if (result.edit) text = text.slice(0, result.edit.start) + result.edit.insert + text.slice(result.edit.end);
    at = { caret: result.caret, anchor: result.anchor };
  }
  assert.equal(text, "a  b\na  b\na  b\na  b");
});

test(". repeats a block u over the same rows and width from the caret", () => {
  const block = { ...BLOCK_OPS, draw_: () => {}, clear_: () => {} };
  let text = "ab\nab\nab\nab";
  let state = initial_state();
  let at = { caret: 0, anchor: 0 };
  for (const key of ["<C-v>", "j", "U", "j", "j", "."]) {
    const result = vim_key(state, key, { text, ...at, block });
    state = result.state;
    if (result.edit) text = text.slice(0, result.edit.start) + result.edit.insert + text.slice(result.edit.end);
    at = { caret: result.caret, anchor: result.anchor };
  }
  assert.equal(text, "Ab\nAb\nAb\nAb");
});

test(". repeats a block put at the new caret, with the same register", () => {
  const block = { ...BLOCK_OPS, draw_: () => {}, clear_: () => {} };
  const play = (keys: string[]): string => {
    let text = "abcd\nefgh\nijkl\nmnop\nqrst\nuvwx";
    let state = initial_state();
    let at = { caret: 0, anchor: 0 };
    for (const key of keys) {
      const result = vim_key(state, key, { text, ...at, block });
      state = result.state;
      if (result.edit) text = text.slice(0, result.edit.start) + result.edit.insert + text.slice(result.edit.end);
      at = { caret: result.caret, anchor: result.anchor };
    }
    return text;
  };
  // The same text as vim 9.2 gives.
  assert.equal(play(["<C-v>", "j", "l", "y", "j", "j", "p", "."]), "abcd\nefgh\niaabbjkl\nmeeffnop\nqrst\nuvwx");
});
