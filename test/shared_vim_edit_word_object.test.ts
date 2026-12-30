import assert from "node:assert/strict";
import { test } from "node:test";
import { field, press, shown } from "./support/vim_edit_run.ts";

// Results of `vim -Nu NONE -es` 9.2 for the word objects, since `just test` cannot run vim: the start, the keys, the text with `|` before vim's cursor, and the unnamed register (a linewise one ends in "\n").
// The first rows are counted objects across rows, objects on an empty row, failed counts (the text stays and the cursor goes where vim's walk stopped) and fresh selections. The rest is a random sample over "ab .\n".
const VIM_RESULTS: [string, string, string, string][] = [
  ["|a\nb", "d2aw", "|", "a\nb\n"],
  ["|a\nb", "d2iw", "|", "a\nb\n"],
  ["|a\nb c", "d2aw", "|c", "a\nb "],
  ["|a\nb c", "y2iw", "|a\nb c", "a\nb"],
  ["a |b\nc d", "d2aw", "a |d", "b\nc "],
  ["a |b\nc d", "d2iw", "a | d", "b\nc"],
  ["|\nb c", "d2iw", "| c", "\nb"],
  ["|\nb c", "d2aw", "|", "\nb c\n"],
  ["|\nb c", "d3aw", "\nb |c", ""],
  ["|\nx y", "daw", "| y", "\nx"],
  ["|\nx y", "vawd", "| y", "\nx"],
  ["|\nx y", "cawX<Escape>", "|X y", "\nx"],
  ["|\nx y", "diw", "|\nx y", ""],
  ["|\nx y", "yaw", "|\nx y", "\nx"],
  ["|\nx y", "d2aw", "|", "\nx y\n"],
  ["x\n|\ny", "daw", "|x", "\ny\n"],
  ["|\n\nx y", "daw", "|x y", "\n\n"],
  ["a\n|\nb", "ciwX<Escape>", "a\n|X\nb", ""],
  ["a\n|\nb", "yiw", "a\n|\nb", ""],
  ["|\nbb", "c2iwX<Escape>", "|X", "\nbb"],
  ["|", "ciwX<Escape>", "|X", ""],
  ["|", "daw", "|", ""],
  ["|a b", "d3aw", "a |b", ""],
  ["a| b", "d3aw", "a |b", ""],
  ["|a", "d2aw", "|a", ""],
  ["|a b", "y3aw", "a |b", ""],
  ["|a b", "c3awX<Escape>", "a|b", " "],
  ["|a b", "d5iw", "a |b", ""],
  ["|ab", "d2aw", "a|b", ""],
  ["|a b", "d3iw", "|", "a b"],
  ["one |two three\nfour", "d9aw", "one two three\nfou|r", ""],
  ["xxxxxx|x\nxxxxxxxx\na b c", "jjd5awk", "xxxxxxx\nxxxx|xxxx\na b c", ""],
  ["ab\n|", "yiw", "a|b\n", "b\n"],
  ["ab\n|", "diw", "|a", "b\n"],
  ["ab\n|", "daw", "ab\n|", ""],
  ["ab\n|", "v2iwd", "|", "ab\n"],
  ["|a b", "v3awd", "|", "a b"],
  ["a|  ", "V2awd", "|", "a  \n"],
  ["a| b c", "Vawd", "a| c", " b"],
  ["one |two\nthree four", "v2awy", "one |two\nthree four", "two\nthree "],
  ["one\n|two three", "v3iwd", "one\n|", "two three"],
  ["|a\u0301 b\nc", "d2aw", "|\nc", "a\u0301 b"],
  ["\u{1F600}| x\ny", "d2aW", "|\u{1F600}", " x\ny"],
  ["x.|y z\n w", "d3aW", "|", "x.y z\n w\n"],
  ["  a |b\n  c", "d2aw", "  |a", " b\n  c"],
  ["a\tb|.c d", "c2iwX<Escape>", "a\tb|X d", ".c"],
  ["a\nb..a|.", "y2aW", "a\nb..a|.", ""],
  ["\n |ba.\n\n", "y3iW", "\n ba.\n\n|", ""],
  ["| ", "y3aW", "| ", ""],
  [".|bb", "v3iWd", "|", ".bb"],
  ["b.a abb|.", "c2awX<Escape>", "b.a ab|.", "b"],
  ["|a", "d3aw", "|a", ""],
  ["|.", "d2iw", "|.", ""],
  [".\n.|  ", "d2aw", ".\n. | ", ""],
  ["aa|a\na a", "d3aW", "|", "aaa\na a\n"],
  [".|.\na\n", "d3aW", "..\na\n|", ""],
  ["| \n\n", "v2awd", "|", " \n\n"],
  ["\n  ab|a", "d2iw", "\n  ab|a", ""],
  ["\n\nb |b \na", "y2iW", "\n\nb |b \na", "b "],
  ["aba|b.", "c3iwX<Escape>", "aba|.", "b"],
  [". | \na", "y2iW", ".|  \na", "  \na"],
  [".|  \n", "d3iw", ".  \n|", ""],
  ["| bb\na.b", "d2aw", "|.b", " bb\na"],
  ["|a", "y3iw", "|a", ""],
  ["a .\n|a\nb\n", "y2aw", "a .\n|a\nb\n", "a\nb"],
  ["|b", "y2iW", "|b", ""],
  ["\n |b\na ", "v3awd", "\n| ", "b\na "],
  ["|ba\na", "c3aWX<Escape>", "ba\n|a", ""],
  ["b\n\n| ", "d2iw", "b\n\n| ", ""],
  ["b \n\n|\nb", "d3aW", "b \n\n\n|b", ""],
  [" |.", "d3aw", " |.", ""],
  ["b\n..| b \n", "v3iwd", "b\n.|.\n", " b "],
  ["\na|b.\naab", "d2iw", "\n|\naab", "ab."],
  ["b\na |.b ", "v3iWd", "b\na| ", ".b "],
  ["..b|a", "y2iw", "..b|a", ""],
  [" b..|b", "v3iWd", "| ", "b..b"],
  ["aba  .\n| ", "d2aw", "aba  .\n| ", ""],
  ["\n|\n", "v2aWd", "\n|", "\n"],
  ["b|ab.\n .", "y2iW", "|bab.\n .", "bab.\n "],
  [".\n.|ab\na", "d3aW", ".\n.ab\n|a", ""],
  ["a\na|ab", "y2aW", "a\naa|b", ""],
  [" \na ba|.", "d3iW", " \na ba|.", ""],
  ["b|.\na\n ", "v3aWd", "|", "b.\na\n "],
  ["|b", "c3aWX<Escape>", "|b", ""],
  ["|\n\nb", "d3iw", "\n\n|b", ""],
  ["a\n.| ", "d2iw", "a\n.| ", ""],
];

test("aw, iw, aW and iW under an operator and on a fresh selection match vim 9.2", () => {
  for (const [start, keys, want, register] of VIM_RESULTS) {
    const f = press(field(start), keys);
    const taken = f.state.registers['"'];
    assert.equal(shown(f), want, `${JSON.stringify(start)} ${keys}`);
    assert.equal(taken ? taken.text + (taken.linewise ? "\n" : "") : "", register, `${JSON.stringify(start)} ${keys} register`);
  }
});

test("a failed count changes nothing, is refused and moves the caret where vim's walk stopped", () => {
  const f = press(field("|a b"), "d3aw");
  assert.equal(f.text, "a b");
  assert.equal(f.results.at(-1)!.refused, true);
  assert.equal(shown(f), "a |b");
});
