import assert from "node:assert/strict";
import { test } from "node:test";
import { field, press, run, shown, SHIFT_VIEW } from "./support/vim_edit_run.ts";

test("x and dw fill the unnamed register, p and P put it back", () => {
  assert.equal(run("|abc", "xp"), "b|ac");
  assert.equal(run("|abc", "xP"), "|abc");
  assert.equal(run("|one two", "dwP"), "one| two");
  assert.equal(run("|one two", "dwp"), "tone| wo");
  assert.equal(run("|ab", "x3p"), "baa|a");
});

test("a charwise put of one line leaves the caret on its last character, of several lines on its first", () => {
  assert.equal(run("|ab cd", "yeP"), "a|bab cd");
  assert.equal(run("|ab\ncd", "vjyP"), "|ab\ncab\ncd");
});

test("yy and dd are linewise, p goes below and P above", () => {
  assert.equal(run("a\n|b\nc", "yyp"), "a\nb\n|b\nc");
  assert.equal(run("a\n|b\nc", "yyP"), "a\n|b\nb\nc");
  assert.equal(run("a\n  b\nc", "jyyGp"), "a\n  b\nc\n  |b");
  assert.equal(run("|a\nb", "ddp"), "b\n|a");
  assert.equal(run("|a\nb", "yy2p"), "a\n|a\na\nb");
  assert.equal(run("a\n|b", "yyp"), "a\nb\n|b");
});

test("a linewise put on the last line without a line break adds one", () => {
  assert.equal(run("|a", "yyp"), "a\n|a");
  assert.equal(run("|a", "yyP"), "|a\na");
});

test("yank moves the caret to the start of the range, and a yank of lines keeps it unless it reaches up", () => {
  assert.equal(run("one |two", "yb"), "|one two");
  assert.equal(run("|one two", "yw"), "|one two");
  assert.equal(run("a\nb|c\nd", "yk"), "|a\nbc\nd");
  assert.equal(run("a\nb|c\nd", "yj"), "a\nb|c\nd");
});

test("y does not edit", () => {
  const f = press(field("|one two"), "yw");
  assert.equal(f.results.every((result) => result.edit === undefined), true);
});

test("a named register keeps its text, an uppercase name appends", () => {
  assert.equal(run("|ab cd", '"ayw"Ayw"ap'), "aab ab| b cd");
  assert.equal(run("|ab cd", '"aywwP'), "ab ab| cd");
  assert.equal(run("|ab cd", '"ayww"bywgg"bP'), "c|dab cd");
});

test("the delete registers shift, the small delete register holds a short delete", () => {
  assert.equal(run("|a\nb\nc", 'dd' + 'dd"2p'), "c\n|a");
  assert.equal(run("|a\nb\nc", 'dddd"1p'), "c\n|b");
  assert.equal(run("|ab", 'x"-p'), "b|a");
});

test("the yank register 0 survives a delete", () => {
  assert.equal(run("|ab cd", 'yiwwdiw"0P'), "aba|b ");
  assert.equal(run("|ab cd", "yiwwdiwP"), "abc|d ");
});

test("the black hole register neither writes nor reads", () => {
  assert.equal(run("|abc", 'x"_xp'), "c|a");
  assert.equal(run("|abc", 'x"_p'), "|bc");
});

test("an unknown register name cancels, and the next key starts a new command", () => {
  assert.equal(run("|abc", '"?'), "|abc");
  assert.equal(run("|abc", '"?x'), "|bc");
});

test("writes are reported", () => {
  const f = press(field("|ab"), '"qyl');
  const last = f.results[f.results.length - 1]!;
  assert.deepEqual(last.wrote.map((write) => write.name), ["q", '"']);
  assert.deepEqual(last.wrote[0]!.register, { text: "a", linewise: false });
});

test("a secret field neither reads nor writes a register", () => {
  const f = press(field("|abc", true), "x");
  assert.equal(f.text, "bc");
  assert.deepEqual(f.results[0]!.wrote, []);
  assert.deepEqual(f.state.registers, {});
  const filled = press(field("|abc"), "x");
  const secret = { ...field("|bc", true), state: filled.state };
  press(secret, "p");
  assert.equal(secret.text, "bc");
});

test("a yanked empty row puts back as an empty row", () => {
  assert.equal(run("|", "yyp"), "\n|");
  assert.equal(run("a\n|\nb", "yyp"), "a\n\n|\nb");
  assert.equal(run("a\n|\nb", "yyP"), "a\n|\n\nb");
  assert.equal(run("a\n|\nb", "dd" + "p"), "a\nb\n|");
  assert.equal(run("a\n|\nb", "yy2p"), "a\n\n|\n\nb");
});

test("a put with an empty register is refused", () => {
  const f = press(field("|abc"), "p");
  assert.equal(f.results[0]!.refused, true);
  assert.equal(shown(f), "|abc");
});

test("a numbered shift empties register 9 when register 8 holds nothing", () => {
  assert.equal(run("|a\nb\nc", '"9dd' + "dd" + '"9p'), "|c");
});

test("a block yank or delete keeps its width in the register, a `$` block the width of its longest row", () => {
  const f = field("|abcdef\nab\nabcdefgh");
  f.view = SHIFT_VIEW;
  press(f, "l<C-v>jj$y");
  assert.deepEqual(f.state.registers['"'], { text: "bcdef\nb\nbcdefgh", linewise: false, block: 7 });
  assert.deepEqual(f.state.registers["0"], { text: "bcdef\nb\nbcdefgh", linewise: false, block: 7 });
  press(f, "gg<C-v>jld");
  assert.deepEqual(f.state.registers['"'], { text: "ab\nab", linewise: false, block: 2 });
  assert.equal(press(field("|abc"), "yl").state.registers['"']?.block, undefined);
});

test("an append keeps a block register's width, and whole lines or characters turn it into theirs", () => {
  const f = field("|abcd\nefgh\nijkl");
  f.view = SHIFT_VIEW;
  press(f, '<C-v>jl"ay<C-v>jjlll"Ay');
  assert.deepEqual(f.state.registers.a, { text: "ab\nef\nabcd\nefgh\nijkl", linewise: false, block: 2 });
  press(f, 'jj"Ayy');
  assert.deepEqual(f.state.registers.a, { text: "ab\nef\nabcd\nefgh\nijkl\nijkl", linewise: true });
  const chars = field("|abcd\nefgh");
  chars.view = SHIFT_VIEW;
  press(chars, '"ayl<C-v>jl"Ay');
  assert.deepEqual(chars.state.registers.a, { text: "aab\nef", linewise: false });
  press(chars, '<C-v>jl"by"Byl');
  assert.deepEqual(chars.state.registers.b, { text: "ab\nef\na", linewise: false, block: 2 });
});

test("a block register put without the block operations goes in as its text", () => {
  const f = field("|abcd\nefgh");
  f.view = SHIFT_VIEW;
  press(f, "<C-v>jly");
  const bare = { ...field("|xy"), state: f.state };
  press(bare, "p");
  assert.equal(shown(bare), "x|ab\nefy");
  assert.equal(press({ ...field("|xy", true), state: f.state }, "p").text, "xy");
});

test("a payload goes with its register through the numbered registers, and an append drops it", () => {
  const f = press(field("|one\ntwo\nthree"), "dd");
  const first = f.results.at(-1)!.took_!;
  first.register.payload = "held";
  press(f, "dd");
  assert.deepEqual([f.state.registers["2"], f.state.registers["1"]], [{ text: "one", linewise: true, payload: "held" }, { text: "two", linewise: true }]);
  const g = press(field("|one\ntwo"), '"ayy');
  g.results.at(-1)!.took_!.register.payload = "held";
  assert.equal(g.state.registers.a!.payload, "held");
  press(g, 'j"Ayy');
  assert.deepEqual(g.state.registers.a, { text: "one\ntwo", linewise: true });
});

test("a put reports its register, count, place and the line breaks it needs", () => {
  const put_of = (start: string, keys: string) => {
    const { count_, edit_, lead_, tail_, register } = press(field(start), keys).results.at(-1)!.put_!;
    return [register.text, count_, edit_.start, edit_.end, lead_, tail_];
  };
  assert.deepEqual(put_of("a|b", "x2p"), ["b", 2, 1, 1, "", ""]);
  assert.deepEqual(put_of("|one\ntwo", "yyp"), ["one", 1, 3, 3, "\n", ""]);
  assert.deepEqual(put_of("one\n|two", "yyP"), ["two", 1, 4, 4, "", "\n"]);
  assert.deepEqual(put_of("one\n|two", "yylvp"), ["two", 1, 5, 6, "\n", "\n"]);
  assert.deepEqual(put_of("one\n|two", "yykVp"), ["two", 1, 0, 3, "", ""]);
});

// The engine knows the clipboard registers by name only. A host fills `+` before a put and writes it from `wrote`.
test("+ and * are the clipboard register: a yank or delete writes + and the unnamed register, never 0, 1 or -", () => {
  for (const keys of ['"+yw', '"*yw', '"+dw', '"*x']) {
    const f = press(field("|ab cd"), keys);
    assert.deepEqual(f.results.at(-1)!.wrote.map(({ name }) => name), ["+", '"'], keys);
  }
});

test("a put from + or * reads the register the host put in +, and a plain put never does", () => {
  const with_clipboard = (): ReturnType<typeof field> => {
    const f = field("|ab");
    f.state = { ...f.state, registers: { "+": { text: "XY", linewise: false } } };
    return f;
  };
  for (const name of ["+", "*"]) {
    assert.equal(shown(press(with_clipboard(), `"${name}p`)), "aX|Yb", name);
    assert.equal(shown(press(with_clipboard(), `"${name}P`)), "X|Yab", name);
    assert.equal(shown(press(with_clipboard(), `v"${name}p`)), "X|Y" + "b", name);
  }
  const plain = press(with_clipboard(), "p");
  assert.equal(plain.results.at(-1)!.refused, true, "the unnamed register is empty");
});

test("a yank into + points the unnamed register at the same text, and a delete with no name leaves + alone", () => {
  assert.equal(run("|ab cd", '"+ywwp'), "ab cab| d");
  const f = press(field("|ab cd"), "dw");
  assert.equal(f.state.registers["+"], undefined);
});

test("a count and a dot repeat keep the clipboard register", () => {
  const f = field("|ab");
  f.state = { ...f.state, registers: { "+": { text: "X", linewise: false } } };
  assert.equal(shown(press(f, '"+3p')), "aXX|Xb");
  assert.equal(f.state.last_change?.register, "+");
  assert.equal(press(f, ".").text, "aXXXXXXb", "the dot puts the clipboard register again");
});
