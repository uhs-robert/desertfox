// Block visual mode over a string. Every expected text is what vim 9.2 gives for the same keys (vim -Nu NONE -es, feedkeys), except the rows marked as deviations. A `|` marks the caret before its character. Text after `=` is typed in insert mode.

import assert from "node:assert/strict";
import { test } from "node:test";
import { BLOCK_OPS } from "../src/shared/vim_edit/block.ts";
import { clamp_caret, initial_state, vim_key } from "../src/shared/vim_edit/index.ts";
import type { BlockOps, Edit, Indent, VimResult } from "../src/shared/vim_edit/index.ts";
import { field, press, shown, SHIFT_VIEW } from "./support/vim_edit_run.ts";

const block: BlockOps = { ...BLOCK_OPS, draw_: () => {}, clear_: () => {} };
const land = (text: string, edit: Edit | undefined): string => (edit ? text.slice(0, edit.start) + edit.insert + text.slice(edit.end) : text);

// Keys are single characters or `<Name>` tokens. After an insert command the characters are typed until `<Escape>`, which copies them into the other rows and rests the caret as the session does.
function play(start: string, keys: string, with_block: BlockOps | null = block, indent: Indent = { width: 4, expand: true }) {
  let text = start.replace("|", "");
  let caret = Math.max(0, start.indexOf("|"));
  let anchor = caret;
  let state = initial_state();
  let inserting: NonNullable<VimResult["insert"]> | undefined;
  let typed = "";
  let last_typed = "";
  let refused = false;
  const type_in = (insert: NonNullable<VimResult["insert"]>, what: string): void => {
    text = text.slice(0, caret) + what.repeat(insert.count) + text.slice(caret);
    caret += what.length * insert.count;
    const copies = insert.fill && what && !what.includes("\n");
    const edit = copies ? block.fill_(text, insert.fill!, what.repeat(insert.count)) : undefined;
    text = land(text, edit);
    if (copies && insert.fill?.home !== undefined) caret = clamp_caret(text, insert.fill.home);
    else if (caret > 0 && text[caret - 1] !== "\n") caret--;
    anchor = caret;
  };
  for (const key of keys.match(/<(?:C-.|[A-Z][A-Za-z0-9]*)>|=[^<]*|./gsu)!) {
    if (inserting && key === "<Escape>") {
      last_typed = typed;
      type_in(inserting, typed);
      inserting = undefined;
      typed = "";
    } else if (inserting) typed += key === "<Enter>" ? "\n" : key.slice(1);
    else {
      const replay = key === "." && state.mode === "normal";
      const result = vim_key(state, key, { text, caret, anchor, block: with_block ?? undefined, indent });
      state = result.state;
      text = land(text, result.edit);
      caret = result.caret;
      anchor = result.anchor;
      refused ||= result.refused === true;
      if (replay && result.insert) type_in(result.insert, last_typed);
      else if (result.insert) inserting = result.insert;
    }
  }
  return { shown: text.slice(0, caret) + "|" + text.slice(caret), state, refused, register: state.registers['"'] };
}
const run = (start: string, keys: string): string => play(start, keys).shown;
// The same with the settings `shiftwidth` and `expandtab`.
const run_at = (width: number, expand: boolean, start: string, keys: string): string => play(start, keys, block, { width, expand }).shown;

test("I types at the left column of every row, skips a row that ends before it and keeps a row that ends at it", () => {
  assert.equal(run("|abcdef\nab\nabcdefgh", "lll<C-v>jjI=X<Escape>"), "abc|Xdef\nab\nabcXdefgh");
  assert.equal(run("|abcdef\nab\nabcdefgh", "ll<C-v>jjI=X<Escape>"), "ab|Xcdef\nabX\nabXcdefgh");
  assert.equal(run("a|bc\nabc\nabc", "<C-v>jjI=XY<Escape>"), "a|XYbc\naXYbc\naXYbc");
  assert.equal(run("|abc\n\nabc", "<C-v>jjI=X<Escape>"), "|Xabc\nX\nXabc");
  assert.equal(run("abc\nabcdef\nab|cdef\nabcd", "<C-v>kkI=X<Escape>"), "ab|Xc\nabXcdef\nabXcdef\nabcd");
  assert.equal(run("abcdefgh\nab\nabc|def", "<C-v>kkI=X<Escape>"), "abc|Xdefgh\nab\nabcXdef");
});

test("A types after the right column, pads a short row with spaces and pads a short first row", () => {
  assert.equal(run("|abcdef\nab\nabcdefgh", "lll<C-v>jjA=X<Escape>"), "abc|dXef\nab  X\nabcdXefgh");
  assert.equal(run("ab\nabcdef\nabc|defgh\nabcd", "<C-v>kkA=X<Escape>"), "ab|  X\nabcdXef\nabcdXefgh\nabcd");
  assert.equal(run("|abc\n\nabc", "<C-v>jjA=X<Escape>"), "|aXbc\n X\naXbc");
  assert.equal(run("ab\nabcdef\nabc|defgh\nabcd", "<C-v>kkA<Escape>"), "ab | \nabcdef\nabcdefgh\nabcd");
  assert.equal(run("|abcde\nabcde", "ll<C-v>jlA=XY<Escape>"), "ab|cdXYe\nabcdXYe");
});

test("A after $ types at the end of every row", () => {
  assert.equal(run("a|bcdef\nab\nabcdefgh", "<C-v>jj$A=X<Escape>"), "a|bcdefX\nabX\nabcdefghX");
  assert.equal(run("|abc\n\nabc", "<C-v>jj$A=X<Escape>"), "|abcX\nX\nabcX");
  assert.equal(run("|abcdef\nab\nabcdefgh", "lll<C-v>jj$A=XY<Escape>"), "abc|defXY\nabXY\nabcdefghXY");
});

test("a count repeats the typed text in every row, and a typed line break copies nothing", () => {
  assert.equal(run("a|bc\nabc\nabc", "<C-v>jj2I=XY<Escape>"), "a|XYXYbc\naXYXYbc\naXYXYbc");
  assert.equal(run("a|bc\nabc", "<C-v>jI=X<Enter>=Y<Escape>"), "aX\n|Ybc\nabc");
});

test("d takes the covered part of each row, and a row too short has none", () => {
  assert.equal(run("|abcdef\nab\nabcdefgh", "lll<C-v>jjd"), "abc|ef\nab\nabcefgh");
  assert.equal(run("abc|def\nab\nabc", "<C-v>jd"), "ab|ef\nab\nabc");
  assert.equal(run("abc|def\nab\nabc", "<C-v>jjd"), "abc|ef\nab\nabc");
  assert.equal(run("|abcdef\nab\nabcdefgh", "lll<C-v>jjlld"), "ab|c\nab\nabcgh");
  assert.equal(run("|abcdef\nab\nabcdefgh", "lll<C-v>jjhhd"), "a|ef\na\naefgh");
  assert.equal(run("a|bcdef\nabcdef", "<C-v>j$d"), "|a\na");
  assert.equal(run("|abcdef\n\nabc", "ll<C-v>jjd"), "ab|def\n\nab");
});

test("c deletes the block and types in every row, with the caret on the last typed character", () => {
  assert.equal(run("|abcdef\nab\nabcdefgh", "lll<C-v>jjc=XY<Escape>"), "abcX|Yef\nab\nabcXYefgh");
  assert.equal(run("ab|cdef\nabcdef", "<C-v>j2c=Z<Escape>"), "ab|Zdef\nabZdef");
  assert.equal(run("ab\nabcdef\nabc|defgh\nabcd", "<C-v>kkc=X<Escape>"), "ab|X\nabXef\nabXefgh\nabcd");
});

test("r and ~ act on the covered part of each row", () => {
  assert.equal(run("ab\nabcdef\nabc|defgh\nabcd", "<C-v>kkrZ"), "a|b\nabZZef\nabZZefgh\nabcd");
  assert.equal(run("|abcdef\nab\nabcdefgh", "lll<C-v>jj~"), "abc|Def\nab\nabcDefgh");
  assert.equal(run("a|bcd\nabcd", "<C-v>jlrQ"), "a|QQd\naQQd");
  assert.equal(run("ab\nabcdef\nabc|defgh\nabcd", "<C-v>kk~"), "a|b\nabCDef\nabCDefgh\nabcd");
});

test("$ keeps the block at the end of every row, and a move after it ends that", () => {
  assert.equal(run("a|bcdef\nab\nabcdefgh", "<C-v>jj$d"), "|a\na\na");
  assert.equal(run("a|bcd\nabcd", "<C-v>j$hd"), "|a\na");
  assert.equal(run("abcd\nab|cd\nabcdef", "<C-v>j$ohd"), "abcd\n|a\na");
});

test("o moves to the opposite corner and O to the other column of the same rows", () => {
  assert.equal(run("a|bcdef\nabcdef\nabcdef", "<C-v>jlOd"), "a|def\nadef\nabcdef");
  assert.equal(run("a|bcdef\nabcdef", "<C-v>jlod"), "a|def\nadef");
  assert.equal(run("a|bcdef\nabcdef", "<C-v>jlOA=X<Escape>"), "a|bcXdef\nabcXdef");
});

test("O keeps every row of the block when the other column is past the end of a short row", () => {
  assert.equal(run("|ab\nabcdef\nuvwxyz", "<C-v>jlllOd"), "|\ndef\nuvwxyz");
  assert.equal(run("|ab\nabcdef\nuvwxyz", "<C-v>jlllOOd"), "|\ndef\nuvwxyz");
  assert.equal(run("|ab\nabcdef\nuvwxyz", "<C-v>jlllOU"), "|AB\nABCdef\nuvwxyz");
});

test("a move after O keeps the width the other end rests on past a short row", () => {
  assert.equal(run("|ab\nabcdef\nuvwxyz\nabcdef", "<C-v>jlllOld"), "|a\nadef\nuvwxyz\nabcdef");
  assert.equal(run("|ab\nabcdef\nuvwxyz\nabcdef", "<C-v>jlllOjd"), "|\ndef\nxyz\nabcdef");
  assert.equal(run("|ab\nabcdef\nuvwxyz\nabcdef", "<C-v>jlllOjkd"), "|\ndef\nuvwxyz\nabcdef");
});

test("u and U change the case of the covered part of every row and put the caret at the top left", () => {
  assert.equal(run("a|bcdef\nab\nabcdefgh\nxyz", "<C-v>jjlU"), "a|BCdef\naB\naBCdefgh\nxyz");
  assert.equal(run("A|BCDEF\nAB\nABCDEFGH\nXYZ", "<C-v>jjlu"), "A|bcDEF\nAb\nAbcDEFGH\nXYZ");
  assert.equal(run("a|bcdef\nab\nabcdefgh\nxyz", "<C-v>jj$U"), "a|BCDEF\naB\naBCDEFGH\nxyz");
  assert.equal(run("abcdef\nab\nabcdefgh", "jl<C-v>jlU"), "abcdef\na|B\naBCdefgh");
  assert.equal(run("|abc\nde\nfghi", "<C-v>jjllOU"), "|ABC\nDE\nFGHi");
  assert.equal(run("|abc\nde\nfghi", "<C-v>jjllU"), "|ABC\nDE\nFGHi");
  assert.equal(run("a|bcdef\nabcdef", "<C-v>jl3U"), "a|BCdef\naBCdef");
  assert.equal(run("a|bcdef\nabcdef", "<C-v>jlu"), "a|bcdef\nabcdef");
  assert.equal(run("|\u00dfa\n\u00dfa", "<C-v>jU"), "|\u1e9ea\n\u1e9ea");
});

test("u and U write no register and leave the one that is there", () => {
  const played = play("a|bcd\nabcd", "<C-v>jlyU");
  assert.deepEqual(played.register, { text: "bc\nbc", linewise: false, block: 2 });
  assert.equal(play("a|bcd\nabcd", "<C-v>jlyjl<C-v>jlU").register?.text, "bc\nbc");
});

test(". repeats a u, U or ~ that changed nothing, not the change before it", () => {
  assert.equal(run("|xab\nab", "x<C-v>ju."), "|ab\nab");
  assert.equal(run("|xab\nab", "x<C-v>j~."), "|ab\nab");
});

test(". repeats u and U over the same rows and width from the caret", () => {
  assert.equal(run("|abcd\nabcd\nabcd\nabcd", "<C-v>jlUjj."), "ABcd\nABcd\n|ABcd\nABcd");
});

test("> adds the indent at the left column of every row, skips an empty row and a row that ends before it, and pads a row that ends at it", () => {
  assert.equal(run("|abcdef\nabc\nab", "<C-v>jjl>"), "|    abcdef\n    abc\n    ab");
  assert.equal(run("|abcdef\nabcdef", "l<C-v>j>"), "a|    bcdef\na    bcdef");
  assert.equal(run("a|bcdef\nabc\nab\n   \n \nxyzxyz", "<C-v>jjjjjl>"), "a|    bcdef\na    bc\na    b\n       \n     \nx    yzxyz");
  assert.equal(run("abc|def\nab\n\nxyzxyz", "<C-v>jjjl>"), "abc|    def\nab\n\nxyz    xyz");
  assert.equal(run("abc|def\nabc\nab\n   \n \nxyzxyz", "<C-v>jjjjjl>"), "abc|    def\nabc    \nab\n       \n \nxyz    xyz");
  assert.equal(run("abcd|ef\nab\nabcdef", "<C-v>jj>"), "abcd|    ef\nab\nabcd    ef");
  assert.equal(run("|\n\nabc", "<C-v>jj>"), "|\n\n    abc");
  assert.equal(run("|a\n\nabc", "<C-v>jj>"), "|    a\n\n    abc");
});

test("> and < take the left column of the block whichever end the caret is on, and a count multiplies the shift", () => {
  assert.equal(run("ab|cdef\nabcdef\nabcd", "<C-v>jjO>"), "ab|    cdef\nab    cdef\nab    cd");
  assert.equal(run("|ab\nabcdef\nabcdef", "jllll<C-v>jh>"), "ab\nabc|    def\nabc    def");
  assert.equal(run("|abcdef\nabcdef", "ll<C-v>jk>"), "ab|    cdef\nabcdef");
  assert.equal(run("a|bcdef\nabc\nab", "<C-v>jj2>"), "a|        bcdef\na        bc\na        b");
  assert.equal(run("a|bcdef\nabc\nab", "<C-v>jj$3>"), "a|            bcdef\na            bc\na            b");
  assert.equal(run("a|bcdef\nabc\nab", "<C-v>jj$>"), "a|    bcdef\na    bc\na    b");
  assert.equal(run_at(2, true, "|abc\nabc", "<C-v>j>"), "|  abc\n  abc");
});

test("> and < leave the mode, write no register and leave the one that is there", () => {
  const played = play("a|bcd\nabcd", "<C-v>jlyl<C-v>j>");
  assert.equal(played.state.mode, "normal");
  assert.deepEqual(played.register, { text: "bc\nbc", linewise: false, block: 2 });
  assert.equal(play("|abc\nabc", "<C-v>j<").state.mode, "normal");
});

test("< removes up to the shift of blanks that start at the left column, and nothing when the left column is no blank", () => {
  assert.equal(run("a|b  cd\nab  cd", "<C-v>j<"), "a|b  cd\nab  cd");
  assert.equal(run("a|    bcd\na    bcd", "<C-v>j<"), "a|bcd\nabcd");
  assert.equal(run("a|  bcd\na  bcd", "<C-v>j<"), "a|bcd\nabcd");
  assert.equal(run("a|  bcd\na  bcd", "<C-v>j3<"), "a|bcd\nabcd");
  assert.equal(run("a|      bcd\na      bcd", "<C-v>j2<"), "a|bcd\nabcd");
  assert.equal(run("|\t  bcd\n\t  bcd", "ll<C-v>j<"), "\t |bcd\n\t bcd");
});

test("a tab counts for the columns to its next stop of 8, and < turns a tab it cuts into spaces", () => {
  assert.equal(run("|a\tbcd\na\tbcd", "l<C-v>j<"), "a|   bcd\na   bcd");
  assert.equal(run("|\t\tbcd\n\t\tbcd", "<C-v>j<"), "|\t    bcd\n\t    bcd");
  assert.equal(run_at(4, false, "|x  \ty", "ll<C-v><"), "x |  y");
  assert.equal(run_at(4, false, "|x       y", "lll<C-v><"), "x  | y");
  assert.equal(run_at(4, false, "|\t\tbcd", "<C-v><"), "|\t    bcd");
  assert.equal(run_at(4, false, "|          x", "<C-v>2<"), "|  x");
  assert.equal(run_at(4, false, "|\t  bcd", "ll<C-v><"), "\t |bcd");
});

test("> rebuilds the blanks around the left column, with spaces for expandtab and tabs then spaces without it", () => {
  assert.equal(run("|\tbcd\n\tbcd", "l<C-v>j>"), " |           bcd\n            bcd");
  assert.equal(run("|\t  bcd", "ll<C-v>>"), "  |            bcd");
  assert.equal(run_at(4, false, "|abcd\nabcd", "l<C-v>j>"), "a|    bcd\na    bcd");
  assert.equal(run_at(4, false, "|abcd\nabcd", "l<C-v>j2>"), "a|\t bcd\na\t bcd");
  assert.equal(run_at(4, false, "|abcd\nabcd", "l<C-v>j3>"), "a|\t     bcd\na\t     bcd");
  assert.equal(run_at(8, false, "|abcd\nabcd", "l<C-v>j>"), "a|\t bcd\na\t bcd");
  assert.equal(run_at(4, false, "|abcdefghij", "llllll<C-v>>"), "abcdef|\t  ghij");
  assert.equal(run_at(4, false, "|\tabcd", "l<C-v>>"), "\t|    abcd");
  assert.equal(run_at(4, false, "|\t  bcd", "ll<C-v>>"), "\t |     bcd");
  assert.equal(run_at(4, false, "        |a\n        b", "<C-v>j>"), "|\t    a\n\t    b");
  assert.equal(run_at(4, false, "        |abc\n        b", "<C-v>j>"), "\t    ab|c\n\t    b");
  assert.equal(run_at(4, false, "|x  \ty", "ll<C-v>>"), "x\t|    y");
  assert.equal(run_at(4, false, "|       x  y", "lllll<C-v>3>"), "\t\t   |x  y");
});

test(". repeats > and < over the same rows and width from the caret, with the count of the first run", () => {
  assert.equal(run("|abc\nabc\nabc\nabc", "l<C-v>j>jj."), "a    bc\na    bc\na|    bc\na    bc");
  assert.equal(run("|abc\nabc\nabc\nabc", "l<C-v>j2>jj."), "a        bc\na        bc\na|        bc\na        bc");
  assert.equal(run("|abc\nabc\nabc\nabc", "l<C-v>j>j<C-v>j<"), "a    bc\na|bc\nabc\nabc");
  assert.equal(run("|x\nx", "<C-v>j<j."), "x\n|x");
});

test("I does not split an emoji at the block column of the first row", () => {
  assert.equal(run("a\u{1F600}x\nab|c", "<C-v>klI=Z<Escape>"), "aZ|\u{1F600}x\nabZc");
});

test("r replaces a base character and its combining mark once", () => {
  assert.equal(run("|a\u0301b", "<C-v>rQ"), "|Qb");
});

test(". repeats a block change over the same rows and width from the caret", () => {
  assert.equal(run("|abcdef\nabcdef\nabcdef\nabcdef", "<C-v>jlxjj."), "cdef\ncdef\n|cdef\ncdef");
  assert.equal(run("a|bc\nabc\nabc", "<C-v>jjI=X<Escape>j."), "aXbc\na|XXbc\naXXbc");
  assert.equal(run("a|bcde\nabcde\nab", "l<C-v>jlI=XY<Escape>j."), "abXYcde\nab|XYXYcde\nabXY");
  assert.equal(run("|abcd\nabcd\nabcd", "<C-v>j$A=Z<Escape>jj."), "abcdZ\nabcdZ\n|abcdZ");
  assert.equal(run("a|bcd\nabcd\n\nabcd", "<C-v>jlrQjj."), "aQQd\naQQd\n|\nQQcd");
  assert.equal(run("a|bcd\nabcd\nab\nabcd", "<C-v>jlrQjj."), "aQQd\naQQd\na|Q\naQQd");
  assert.equal(run("a|bc\nabc\nabc", "<C-v>jjc=X<Escape>l."), "aX|X\naXX\naXX");
});

test("a block of one row acts as v with a different I and A", () => {
  assert.equal(run("a|bcd", "<C-v>lI=X<Escape>"), "a|Xbcd");
  assert.equal(run("a|bcd", "<C-v>lA=X<Escape>"), "a|bcXd");
  assert.equal(run("a|bcd", "<C-v>ld"), "a|d");
});

test("x and d store the block as block text, with the rows joined by line breaks and the width of the block", () => {
  assert.deepEqual(play("|abcdef\nab\nabcdefgh", "lll<C-v>jjd").register, { text: "d\n \nd", linewise: false, block: 1 });
  assert.deepEqual(play("|abcdef\nabcdef", "l<C-v>jlx").register, { text: "bc\nbc", linewise: false, block: 2 });
  assert.deepEqual(play("|abcdef\nab\nabcdefgh", "l<C-v>jj$d").register, { text: "bcdef\nb\nbcdefgh", linewise: false, block: 7 });
});

test("y stores the block and rests the caret at its top left", () => {
  const yanked = play("abc|def\nabcdef", "<C-v>jly");
  assert.equal(yanked.shown, "abc|def\nabcdef");
  assert.deepEqual(yanked.state.registers["0"], { text: "de\nde", linewise: false, block: 2 });
  assert.equal(run("a|bcdef\nabcdef", "<C-v>jhy"), "|abcdef\nabcdef");
});

test("<C-v> is refused without block operations, and the keys block mode has no use for are refused", () => {
  assert.equal(play("|abc", "<C-v>", null).state.mode, "normal");
  const refused = play("|abc\nabc", "<C-v>jJ");
  assert.equal(refused.refused, true);
  assert.equal(refused.state.mode, "visual_block");
  assert.equal(play("|abc\nabc", "<C-v>j<C-v>").state.mode, "normal");
  assert.equal(play("|abc\nabc", "<C-v>j<Escape>").state.mode, "normal");
  assert.equal(play("|abc\nabc", "vj<C-v>").state.mode, "visual_block");
});

test("p puts a block register after the caret's character, P at it, with the caret at the top left of the block", () => {
  assert.equal(run("|abcd\nefgh\nijkl", "<C-v>jlyG$p"), "abcd\nefgh\nijkl|ab\n    ef");
  assert.equal(run("|abcd\nefgh\nijkl", "<C-v>jlyGP"), "abcd\nefgh\n|abijkl\nef");
  assert.equal(run("|abcd\nefgh\nij\nx", "<C-v>jlyjjlp"), "abcd\nefgh\nij|ab\nx ef");
  assert.equal(run("|abcd\nefgh\nijkl", "<C-v>jjlyG$p"), "abcd\nefgh\nijkl|ab\n    ef\n    ij");
  assert.equal(run("|abcd\n\nijkl\n", "<C-v>jjlyjP"), "abcd\n|ab\n  ijkl\nij");
  assert.equal(run("|abcd\nefgh\nijkl\nm", "l<C-v>jjlyjjjP"), "abcd\nefgh\nijkl\n|bcm\nfg\njk");
});

test("a block put pads the rows to the block's width, pads a short row to the column and adds rows past the end", () => {
  assert.equal(run("|abcd\nefgh\nijkl\nm", "<C-v>jlyG2p"), "abcd\nefgh\nijkl\nm|abab\n efef");
  assert.equal(run("|abcd\nef\nijkl\nm", "<C-v>jjly$gg3P"), "|ababababcd\nefefefef\nijijijijkl\nm");
  assert.equal(run("|abcdef\nef\nijklmn\nm", "<C-v>jj$yG$p"), "abcdef\nef\nijklmn\nm|abcdef\n ef\n ijklmn");
  assert.equal(run("|abcdef\nef\nijklmn", "l<C-v>jj$yG$p"), "abcdef\nef\nijklmn|bcdef\n      f\n      jklmn");
  assert.equal(run("|abcdef\nef\nijklmn", "l<C-v>jj$yGp"), "abcdef\nef\ni|bcdefjklmn\n f\n jklmn");
  assert.equal(run("|abcdef\nef\nijklmn", "<C-v>jj$ygg$3p"), "abcdef|abcdefabcdefabcdef\nef    ef    ef    ef\nijklmnijklmnijklmnijklmn");
  assert.equal(run("|abcd\nefgh", "<C-v>jlylllp"), "abcd|ab\nefghef");
});

test("p over a block takes its place for each register kind", () => {
  assert.equal(run("|abcd\nefgh\nijkl\nmnop", "<C-v>jlyjj<C-v>jlp"), "abcd\nefgh\n|abkl\nefop");
  assert.equal(run("|abcd\nefgh\nijkl\nmnop", "<C-v>jlyjj<C-v>jlP"), "abcd\nefgh\n|abkl\nefop");
  assert.equal(run("|abcd\nefgh\nijkl\nmnop", "<C-v>jlyjj<C-v>jl2p"), "abcd\nefgh\n|ababkl\nefefop");
  assert.equal(run("|abcd\nefgh\nijkl\nmnop\nqrst", "<C-v>jjlyG<C-v>kp"), "abcd\nefgh\nijkl\n|abnop\nefrst\nij");
  assert.equal(run("|abcd\nefgh\nijkl\nmnop\nqrst", "<C-v>jlyG<C-v>kkp"), "abcd\nefgh\n|abjkl\nefnop\nrst");
  assert.equal(run("|abcd\nefgh\nijkl\nmnop", "ylyljj<C-v>jlp"), "abcd\nefgh\n|akl\naop");
  assert.equal(run("|abcd\nefgh\nijkl\nmnop\nqrst", "yljj<C-v>jjlp"), "abcd\nefgh\n|akl\naop\nast");
  assert.equal(run("|abcd\nefgh\nijkl\nmnop\nqrst", "vlyjj<C-v>jj2p"), "abcd\nefgh\naba|bjkl\nababnop\nababrst");
  assert.equal(run("|abcd\nefgh\nijkl\nmnop", "vjyjj<C-v>jlp"), "abcd\nefgh\n|abcd\nekl\nop");
  assert.equal(run("|abcd\nefgh\nijkl\nmnop", "yyjj<C-v>jlp"), "abcd\nefgh\nkl\nop\n|abcd");
  assert.equal(run("|abcd\nefgh\nijkl\nmnop", "yyjj<C-v>jlP"), "abcd\nefgh\n|abcd\nkl\nop");
  assert.equal(run("|abcd\nefgh\nijkl\nmnop\nqrst", "yl2jl<C-v>jjp"), "abcd\nefgh\ni|akl\nmaop\nqast");
  assert.equal(run("|abcd\nefgh\nijkl\nmnop\nqrst", "<C-v>jlyjj$<C-v>jjp"), "abcd\nefgh\nijk|ab\nmnoef\nqrs");
});

test("the block that p replaced is a block register, so a later put gives it back as a block", () => {
  assert.equal(run("|abcd\nefgh\nijkl\nmnop", "<C-v>jlyjj<C-v>jlpgg$p"), "abcd|ij\nefghmn\nabkl\nefop");
  assert.equal(run("|abcd\nefgh\nijkl\nmnop", "<C-v>jlyjj<C-v>jlpggp"), "a|ijbcd\nemnfgh\nabkl\nefop");
  assert.equal(run("|abcdef\nab\nabcdef", "ll<C-v>jj$dp"), "ab|cdef\nab\nabcdef");
  assert.equal(run("|abcdef\nab\nabcdef", "ll<C-v>jj$dgg$p"), "ab|cdef\nab\nabcdef");
  assert.equal(run("|abcdef\nab\nabcdef", "ll<C-v>jj$dggP"), "|cdefab\n    ab\ncdefab");
  assert.equal(run("|abcd\nefgh\nijkl\nmnop", "<C-v>jldjjp"), "cd\ngh\ni|abjkl\nmefnop");
});

test("a block register put in v and V", () => {
  assert.equal(run("|abcd\nefgh\nijkl\nmnop\nqrst", "<C-v>jlyjjvllp"), "abcd\nefgh\n|abl\nefmnop\nqrst");
  assert.equal(run("|abcd\nefgh\nijkl\nmnop\nqrst", "<C-v>jlyjjvlllp"), "abcd\nefgh\n|ab\nefmnop\nqrst");
  assert.equal(run("|abcd\nefgh\nijkl\nmnop\nqrst", "<C-v>jlyjjvj2p"), "abcd\nefgh\n|ababnop\nefefqrst");
  assert.equal(run("|abcd\nefgh\nijkl\nmnop\nqrst", "<C-v>jlyjjVp"), "abcd\nefgh\n|ab\nef\nmnop\nqrst");
  assert.equal(run("|abcd\nefgh\nijkl\nmnop\nqrst", "<C-v>jlyjjV2p"), "abcd\nefgh\n|ab\nef\nab\nef\nmnop\nqrst");
  assert.equal(run("|abcd\nefgh\nijkl\nmnop\nqrst", "<C-v>jlyjjvlP"), "abcd\nefgh\n|abkl\nefmnop\nqrst");
  assert.equal(run("|abcd\nefgh\nijkl", "<C-v>jlyG$vp"), "abcd\nefgh\nijk|ab\n   ef");
});

test("a named block register, the dot repeat and a block yank kept by append", () => {
  assert.equal(run("|abcd\nefgh\nijkl\nmnop\nqrst\nuvwx", "<C-v>jl\"ayjj<C-v>jl\"ap\"ap"), "abcd\nefgh\na|abbkl\neeffop\nqrst\nuvwx");
  assert.equal(run("|abcd\nefgh\nijkl\nmnop\nqrst\nuvwx", "<C-v>jl\"ayjj<C-v>jl\"aP\"ap"), "abcd\nefgh\na|abbkl\neeffop\nqrst\nuvwx");
  assert.equal(run("|abcd\nefgh\nijkl\nmnop\nqrst\nuvwx", "<C-v>jlyjjp."), "abcd\nefgh\nia|abbjkl\nmeeffnop\nqrst\nuvwx");
  assert.equal(run("|abcd\nefgh\nijkl\nmnop\nqrst\nuvwx", "<C-v>jlyjjjP."), "abcd\nefgh\nijkl\n|ababmnop\nefefqrst\nuvwx");
});

test("p over a block puts lines below when the first row keeps nothing at the block's left column, as vim does", () => {
  assert.equal(run("|abc\nabc\nx", "yyll<C-v>jP"), "ab\n|abc\nab\nx");
  assert.equal(run("|abc\nabcd\nx", "yyll<C-v>jP"), "ab\n|abc\nabd\nx");
  assert.equal(run("|abc\nx", "yy$<C-v>P"), "ab\n|abc\nx");
  assert.equal(run("|abc\nabc\nx", "yyll<C-v>jp"), "ab\nab\n|abc\nx");
  assert.equal(run("|abc\nabc\nx", "yy<C-v>jP"), "|abc\nbc\nbc\nx");
  assert.equal(run("|abc\nabc\nx", "yyl<C-v>jlP"), "a\n|abc\na\nx");
  assert.equal(run("|abc\nabc\nx", "yy<C-v>jlP"), "|abc\nc\nc\nx");
});

test("a row that ends before the block is yanked as spaces of the block's width, and puts back as them", () => {
  assert.equal(run("|abcd\na\nabcd", "ll<C-v>jjlyG$p"), "abcd\na\nabcd|cd\n      \n    cd");
  assert.equal(run("|abcd\nab\nabcd", "lll<C-v>jjdgg$p"), "abc|d\nab  \nabcd");
  assert.equal(run("|ab\n\nab", "l<C-v>jjyG2P"), "ab\n\n|bbab\n  \nbb");
});

test("p over a block with an unset or empty register takes the block out and puts nothing, as vim does", () => {
  for (const register of [undefined, { text: "", linewise: false }]) {
    for (const key of ["p", "P"]) {
      const f = field("|abc\nabc");
      f.view = SHIFT_VIEW;
      if (register) f.state = { ...f.state, registers: { '"': register } };
      press(f, `<C-v>j${key}`);
      assert.equal(shown(f), "|bc\nbc");
    }
  }
});

test("a block put never splits a combining mark from its base, and a huge $ block still yanks", () => {
  // As vim 9.2 puts it: a mark counts as no width, so the block goes after the mark, and an emoji keeps its place.
  assert.equal(run("|AB\nCD\nxy\ne\u0301z", "<C-v>jyjjp").split("\n").at(-1), "e\u0301Cz");
  assert.equal(run("|AB\nCD\nxy\ne\u0301z", "<C-v>jyjjP").split("\n").at(-1), "Ce\u0301z");
  assert.equal(run("|AB\nCD\nxy\n\u{1F600}z", "<C-v>jyjjp").split("\n").at(-1), " C\u{1F600}z");
  // A short block row is not padded when nothing follows it, even after the marks.
  assert.equal(run("|AB\nC\nxy\ne\u0301", "<C-v>ljyjjp"), "AB\nC\nxABy\n|e\u0301C".replace("|",""));
  const rows = Array(200000).fill("ab").join("\n");
  assert.equal(play(`|${rows}`, "<C-v>G$y").register?.block, 2);
});

// Whatever the keys, a block edit leaves valid text: no half of an emoji and a caret inside the text.
test("random block keys keep the text and the caret valid", () => {
  let seed = 11;
  const next = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  const texts = ["a\u{1F600}b\u{1F600}\u{1F600}\n\u{1F600}x\nab", "abc\n\n\u{1F600}\n  d e", "x", "\n\nabcdef\nab"];
  const keys = ["j", "k", "l", "h", "$", "0", "o", "O", "d", "c", "y", "p", "P", "r", "~", "u", "U", "<", ">", "I", "A", "x", "s", ".", "<Escape>", "<C-v>", "v", "=\u{1F600}", "=z", "Q"];
  for (let run = 0; run < 800; run++) {
    const text = texts[Math.floor(next() * texts.length)]!;
    const script = Array.from({ length: 12 }, () => keys[Math.floor(next() * keys.length)]!).join("");
    const result = play(`|${text}`, `<C-v>${script.replace(/(=[^<]*)(?!.*<Escape>)/g, "")}`);
    assert.equal(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(result.shown), false, JSON.stringify(result.shown));
  }
});

test("a column inside an emoji starts at the emoji, so no row keeps half of one", () => {
  assert.equal(run("a|b\n\u{1F600}x", "<C-v>jld"), "|a\n");
  assert.equal(run("ab|c\n\u{1F600}x", "<C-v>jI=Z<Escape>"), "ab|Zc\nZ\u{1F600}x".replace("Z\u{1F600}x", "\u{1F600}Zx"));
});
