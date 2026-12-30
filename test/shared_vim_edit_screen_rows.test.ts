import assert from "node:assert/strict";
import { test } from "node:test";
import { field, press, shown, SHIFT_VIEW } from "./support/vim_edit_run.ts";
import type { BoxOf } from "../src/shared/vim_edit/index.ts";

// Every line wraps after `width` characters, each 10 wide on rows 20 apart. A character in `hidden` is not drawn, as a collapsed blank is not.
function boxes(text: string, width: number, hidden = ""): BoxOf {
  const drawn: ({ left: number; top: number; bottom: number } | undefined)[] = [];
  let row = 0;
  let col = 0;
  for (const char of text) {
    if (char === "\n") {
      drawn.push(undefined);
      row++;
      col = 0;
      continue;
    }
    if (col === width) (row++, (col = 0));
    if (hidden.includes(char)) drawn.push(undefined);
    else drawn.push({ left: col++ * 10, top: row * 20, bottom: row * 20 + 16 });
  }
  return (from) => drawn[from];
}

type Setup = { width?: number; wrapped?: boolean; hidden?: string };
function wrapped(start: string, { width = 4, wrapped: on = true, hidden }: Setup = {}) {
  const f = field(start);
  f.view = { ...SHIFT_VIEW, wrapped_rows_: on, row_boxes_: () => boxes(f.text, width, hidden) };
  return f;
}
const run = (start: string, keys: string, setup?: Setup): string => shown(press(wrapped(start, setup), keys));

// Rows of four: `abcd` `efgh` `ij` | `` | `klmnop` as `klmn` `op`.
test("j and k move one wrapped row and keep their column, over line breaks too", () => {
  assert.equal(run("a|bcdefghij\n\nklmnop", "j"), "abcde|fghij\n\nklmnop");
  assert.equal(run("a|bcdefghij\n\nklmnop", "jj"), "abcdefghi|j\n\nklmnop");
  assert.equal(run("a|bcdefghij\n\nklmnop", "jjj"), "abcdefghij\n|\nklmnop");
  assert.equal(run("abc|defghij\n\nklmnop", "jjjj"), "abcdefghij\n\nklm|nop");
  assert.equal(run("abc|defghij\n\nklmnop", "jjjjk"), "abcdefghij\n|\nklmnop");
  assert.equal(run("abc|defghij\n\nklmnop", "jjjjkk"), "abcdefghi|j\n\nklmnop");
  assert.equal(run("abc|defghij\n\nklmnop", "jjjjkkk"), "abcdefg|hij\n\nklmnop");
});

test("the first and the last row refuse the move", () => {
  const top = press(wrapped("a|bcdefgh"), "k");
  assert.equal(shown(top), "a|bcdefgh");
  assert.equal(top.results.at(-1)!.refused, true);
  const bottom = press(wrapped("abcde|fgh"), "j");
  assert.equal(shown(bottom), "abcde|fgh");
  assert.equal(bottom.results.at(-1)!.refused, true);
  assert.equal(run("|abcdefgh", "9gj"), "abcd|efgh");
});

test("after $ the caret aims for the end of each row", () => {
  assert.equal(run("|abcdefghij\nkl", "$j"), "abcdefghij\nk|l");
  assert.equal(run("abcdefgh|ij\nklmnopq", "$jj"), "abcdefghij\nklmnop|q");
  assert.equal(run("|ab\ncdefghij", "$j"), "ab\ncde|fghij");
  // Visual mode takes the line break only where the row's end is the line's.
  const mid = press(wrapped("|ab\ncdefghij"), "v$j");
  assert.equal(mid.caret, 6);
  assert.equal(shown(press(mid, "d")), "|ghij");
  assert.equal(shown(press(wrapped("|ab\ncd\nef"), "v$jd")), "|ef");
});

test("a typed count, an operator and a doubled operator go by lines of the text", () => {
  assert.equal(run("a|bcdefgh\nij\nklmnop", "2j"), "abcdefgh\nij\nk|lmnop");
  assert.equal(run("a|bcdefgh\nij\nklmnop", "1j"), "abcdefgh\ni|j\nklmnop");
  assert.equal(run("a|bcdefgh\nij\nkl", "dj"), "|kl");
  assert.equal(run("a|bcdefgh\nij\nkl", "2dd"), "|kl");
  assert.equal(run("abcdefgh\ni|j\nklmnop", "dk"), "|klmnop");
});

test("gj and gk take a count and an operator, and dgj is characterwise", () => {
  assert.equal(run("a|bcdefghij", "gj"), "abcde|fghij");
  assert.equal(run("a|bcdefghij", "2gj"), "abcdefghi|j");
  assert.equal(run("abcdefghi|j", "2gk"), "a|bcdefghij");
  assert.equal(run("a|bcdefghij", "dgj"), "a|fghij");
  assert.equal(run("abcde|fghij", "dgk"), "a|fghij");
  assert.equal(run("a|bcdefghij", "cgjX<Escape>"), "a|Xfghij");
});

test("g0 g^ and g$ go to the ends of the row, and 0 ^ $ stay on the line", () => {
  assert.equal(run("abcde f|ghij", "g0"), "abcd|e fghij");
  assert.equal(run("abcd  g|hij", "g^"), "abcd  |ghij");
  assert.equal(run("abcde|fghij", "g$"), "abcdefg|hij");
  assert.equal(run("a|bcdefghij", "2g$"), "abcdefg|hij");
  assert.equal(run("abcde|fghij", "0"), "|abcdefghij");
  assert.equal(run("abcde|fghij", "$"), "abcdefghi|j");
  assert.equal(run("abcde|fghij", "dg$"), "abcde|ij");
  assert.equal(run("abcde|fghij", "dg0"), "abcd|fghij");
  assert.equal(run("a|bcdefghij", "g$j"), "abcdefg|hij");
  // `g$` keeps the column it lands on, so the `j` takes no line break.
  assert.equal(shown(press(wrapped("|abcdefgh\nij"), "vg$jd")), "|\nij");
});

test("after a plain g$ the caret keeps its column, and after a counted one it goes to the end of each row", () => {
  assert.equal(run("|abc\ndefgh", "g$gj", { width: 10 }), "abc\nde|fgh");
  assert.equal(run("|abcde\nab\nabcdefghij", "g$gjgj", { width: 10 }), "abcde\nab\nabcd|efghij");
  assert.equal(run("|abc\ndefgh", "g$dgj", { width: 10 }), "ab|fgh");
  assert.equal(run("|abc\ndefgh\nijklmnop", "2g$gj", { width: 10 }), "abc\ndefgh\nijklmno|p");
  assert.equal(run("|abc\ndefgh\nijklmnop", "2g$dgk", { width: 10 }), "a|b\nijklmnop");
  // The last row has no row below for the count, and the caret still goes to its end.
  assert.equal(run("abcd|efgh", "2g$"), "abcdefg|h");
});

test("after $ an operator with gj or gk takes the last character of the row it reaches", () => {
  for (const [start, keys] of [["|abc\ndef", "$ygj"], ["abc\n|def", "$ygk"]] as const) assert.equal(press(wrapped(start, { width: 10 }), keys).state.registers['"']!.text, "c\ndef", keys);
  assert.equal(run("|abc\ndef", "$dgj", { width: 10 }), "a|b");
  assert.equal(run("|abc\ndef", "$cgjX<Escape>", { width: 10 }), "ab|X");
  assert.equal(run("|ab\ncd\nefgh\nij", "$d2gj"), "|a\nij");
});

test("a count with too few rows cancels an operator, moves the caret and leaves the register", () => {
  for (const [start, keys, moved] of [
    ["a|bcdefghij", "d9gj", "abcdefghi|j"],
    ["a|bcdefghij", "9ygj", "abcdefghi|j"],
    ["a|bcdefghij", "d9g$", "abcdefghi|j"],
    ["abcde|fghij", "d9gk", "a|bcdefghij"],
    ["abcdefgh|ij", "d2g$", "abcdefghi|j"],
    ["abcdefgh|ij", "dgj", "abcdefgh|ij"],
  ] as const) {
    const f = press(wrapped(start), keys);
    assert.equal(shown(f), moved, keys);
    assert.equal(f.results.at(-1)!.refused, true, keys);
    assert.equal(f.state.registers['"'], undefined, keys);
  }
  // The next row motion still aims for the column that the canceled one aimed for, past the short row that clamped the caret.
  assert.equal(run("abc|defghi\nab", "d9gjgk", { width: 5 }), "abcdefgh|i\nab");
  assert.equal(run("ab\ncd\n|efghij", "$d3g$gk", { width: 5 }), "ab\ncd\nefgh|ij");
  // The canceled `c` starts no insert, so the next key is a command.
  assert.equal(run("a|bcdefghij", "c9gjx"), "abcdefgh|i");
  assert.equal(run("a|bcdefghij", "d2gj"), "a|j");
});

test("v moves by rows, V and Ctrl-V keep lines of the text", () => {
  const chars = press(wrapped("a|bcdefgh\nijkl"), "vj");
  assert.deepEqual([chars.anchor, chars.caret], [1, 5]);
  const lines = press(wrapped("a|bcdefgh\nijkl"), "Vj");
  assert.equal(lines.caret, 10);
  const block = press(wrapped("a|bcdefgh\nijkl"), "<C-v>j");
  assert.equal(block.caret, 10);
  assert.equal(press(wrapped("a|bcdefgh\nijkl"), "Vgj").caret, 5);
  // A block's corner after `gj` keeps the column the caret has on its line.
  const corner = press(wrapped("a|bcdefgh\nijklmn"), "<C-v>gjj");
  assert.equal(corner.caret, 14);
});

test("with the setting off j and k go by lines and gj still goes by rows", () => {
  assert.equal(run("a|bcdefgh\nijkl", "j", { wrapped: false }), "abcdefgh\ni|jkl");
  assert.equal(run("a|bcdefgh\nijkl", "gj", { wrapped: false }), "abcde|fgh\nijkl");
});

test("a box with no rows to read moves every row motion by lines", () => {
  const plain = (start: string, keys: string) => {
    const f = field(start);
    f.view = { wrapped_rows_: true };
    return shown(press(f, keys));
  };
  assert.equal(plain("a|bcdefgh\nijkl", "j"), "abcdefgh\ni|jkl");
  assert.equal(plain("a|bcdefgh\nijkl", "gj"), "abcdefgh\ni|jkl");
  assert.equal(plain("abcd|efgh", "g0"), "|abcdefgh");
  assert.equal(plain("ab|cd\nefgh\nij", "dgj"), "ab|gh\nij");
  // A provider that draws nothing, as for a textarea whose mirror wraps another way.
  assert.equal(run("a|bcdefgh\nijkl", "j", { hidden: "abcdefghijkl" }), "abcdefgh\ni|jkl");
});

test("a character with no box takes no column and does not stop a move", () => {
  // Rows of four drawn characters: `abcd` then `efgh`, with a blank that collapses between them.
  assert.equal(run("a|bcd efgh", "j", { hidden: " " }), "abcd e|fgh");
  assert.equal(run("abcd e|fgh", "k", { hidden: " " }), "a|bcd efgh");
});

test("dot repeats a change over rows from the new caret", () => {
  assert.equal(run("a|bcdefghijklmn", "dgj."), "a|jklmn");
});

test("a counted move keeps the column for the next move by rows, over a short or an empty line", () => {
  assert.equal(run("abcdefg|h\nx\nabcdefgh", "1jj", { width: 20 }), "abcdefgh\nx\nabcdefg|h");
  assert.equal(run("abcdefg|h\nx\n\nabcdefgh", "2jj", { width: 20 }), "abcdefgh\nx\n\nabcdefg|h");
  assert.equal(run("abcdefgh\nx\nabcdefg|h", "1kk", { width: 20 }), "abcdefg|h\nx\nabcdefgh");
  assert.equal(run("abcdefg|h\nx\nabcdefgh", "1jgj", { width: 20, wrapped: false }), "abcdefgh\nx\nabcdefg|h");
  // In a wrapped line the column on screen is kept, not the column of the line.
  assert.equal(run("abcde|fgh\nx\nabcdefgh", "1jj"), "abcdefgh\nx\na|bcdefgh");
});

test("a counted move after a move by rows takes the column of the line", () => {
  // Rows of four: `abcd` `efgh` `ijkl`, then `ABCD` `EFGH` `IJKL`.
  const text = "abcdefgh|ijkl\nABCDEFGHIJKL";
  assert.equal(run(text, "g$1j"), "abcdefghijkl\nABCDEFGHIJK|L");
  assert.equal(run("a|bcdefgh\nijklmnop", "j1j"), "abcdefgh\nijklm|nop");
  assert.equal(run("a|bcdefgh\nijklmnop", "gj1j"), "abcdefgh\nijklm|nop");
  assert.equal(run("abcdefgh\nijklm|nop", "gk1k"), "a|bcdefgh\nijklmnop");
  // Over a short row and an empty line the goal is the column, not where the caret was clamped to.
  assert.equal(run("abc|d\n\nefgh", "j1j"), "abcd\n\nefg|h");
  assert.equal(run("abcdef|gh\nx\nabcdefgh", "j1j"), "abcdefgh\nx\nab|cdefgh");
});

test("from a blank with no box a move by rows keeps the column it hangs after", () => {
  assert.equal(run("abcd| efgh", "j", { hidden: " " }), "abcd efg|h");
});

test("after a counted move that did not clamp, j keeps the column the caret stands in", () => {
  // The two blanks are not drawn, so column 4 of the middle line stands in the third column of its row.
  assert.equal(run("abcd|efg\n  xyzwvu\nabcdefgh", "1jj", { width: 20, hidden: " " }), "abcdefg\n  xyzwvu\nab|cdefgh");
});
