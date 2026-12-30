import assert from "node:assert/strict";
import { test } from "node:test";
import { field, press, run, shown } from "./support/vim_edit_run.ts";
import { vim_key, initial_state } from "../src/shared/vim_edit/index.ts";

const last_result = (start: string, keys: string) => {
  const f = press(field(start), keys);
  return f.results[f.results.length - 1]!;
};

test("a count before and after an operator multiply", () => {
  assert.equal(run("|a b c d e f g h", "2d3w"), "|g h");
  assert.equal(run("|a b c d e f g h", "3d2w"), "|g h");
});

test("0 is a digit after another digit and a motion alone", () => {
  assert.equal(run("|abcdefghijkl", "10x"), "|kl");
  assert.equal(run("ab|cd", "0"), "|abcd");
  assert.equal(run("ab|cd", "d0"), "|cd");
});

test("a huge count stays bounded", () => {
  assert.equal(run("|abc", "99999999999x"), "|");
});

test("u and the redo key ask the adapter, with the count", () => {
  assert.deepEqual(last_result("|a", "u").request, { kind: "undo", count: 1 });
  assert.deepEqual(last_result("|a", "3u").request, { kind: "undo", count: 3 });
  assert.deepEqual(last_result("|a", "<C-r>").request, { kind: "redo", count: 1 });
  assert.deepEqual(last_result("|a", "2<C-r>").request, { kind: "redo", count: 2 });
  assert.equal(last_result("|a", "u").edit, undefined);
});

test("Escape clears what is pending, and leaves the field only with nothing pending", () => {
  assert.equal(last_result("|a", "<Escape>").leave, true);
  assert.equal(last_result("|a", "<C-[>").leave, true);
  for (const pending of ["d", "3", '"a', "g", "f", "r", "2d", "di"]) assert.equal(last_result("|abc", `${pending}<Escape>`).leave, undefined, pending);
  assert.equal(run("|abc", "3<Escape>x"), "|bc");
});

test("Escape in visual mode ends the selection and does not leave the field", () => {
  const result = last_result("|abc", "v<Escape>");
  assert.equal(result.leave, undefined);
  assert.equal(result.state.mode, "normal");
  assert.equal(last_result("|abc", "v<Escape><Escape>").leave, true);
});

test("an unbound key is cancelled and changes nothing", () => {
  for (const key of ["z", "Q", "!", "<C-x>", "<F5>", "K"]) {
    const f = press(field("|abc"), key);
    assert.equal(f.text, "abc", key);
    assert.equal(f.results[0]!.edit, undefined, key);
    assert.equal(f.results[0]!.leave, undefined, key);
  }
});

test("the status shows the keys of a half-typed command", () => {
  const f = field("|abc");
  const status = (keys: string) => press(f, keys).results[f.results.length - 1]!.status;
  assert.equal(status('"a'), '"a');
  assert.equal(status("2"), '"a2');
  assert.equal(status("d"), '"a2d');
  assert.equal(status("l"), "");
});

test("g f t r wait for one more key", () => {
  assert.equal(run("a\nb\n|c", "gg"), "|a\nb\nc");
  assert.equal(run("|ab", "fb"), "a|b");
  assert.equal(run("|ab", "rg"), "|gb");
  assert.equal(run("|ab", "gQ"), "|ab");
});

test(";  and , without an earlier find are cancelled", () => {
  assert.equal(run("|a,b", ";"), "|a,b");
  assert.equal(run("|a,b", ","), "|a,b");
});

test("a key never changes the state it was given", () => {
  const state = initial_state();
  const before = JSON.stringify(state);
  vim_key(state, "d", { text: "abc", caret: 0, anchor: 0 });
  vim_key(state, "x", { text: "abc", caret: 0, anchor: 0 });
  assert.equal(JSON.stringify(state), before);
});

test("the caret rests on a character in normal mode wherever the page put it", () => {
  const result = vim_key(initial_state(), "l", { text: "abc", caret: 99, anchor: 99 });
  assert.equal(result.caret, 2);
  assert.equal(shown(press(field("abc|\nd"), "x")), "a|b\nd");
});

test("every command is one edit", () => {
  const f = press(field("|one two three\nfour five\nsix"), "3dwddJp~ocwX<Escape>P");
  for (const result of f.results) assert.ok(result.edit === undefined || typeof result.edit.insert === "string");
});

test("a pair object key waits after i and a, and an unknown key cancels", () => {
  assert.equal(last_result("(a|b)", "di").status, "di");
  assert.equal(last_result("(a|b)", "d2i").status, "d2i");
  assert.equal(run("(a|b)", "dix"), "(a|b)");
  assert.equal(run('"a|b"', 'di"'), '"|"');
  assert.equal(last_result("(a|b)", "di(").state.parse.operator, undefined);
});

test("a count before the operator and one after it multiply for a pair object", () => {
  assert.equal(run("f(a(b|c)d)", "2di("), "f(|)");
  assert.equal(run("f(a(b|c)d)", "d2i("), "f(|)");
  assert.equal(run("f(a(b|c)d)", "2d1i("), "f(|)");
});

// Cases below were compared with `vim -es` 9.2.
test("I goes after the blanks of a row that holds only blanks, and before the first word otherwise", () => {
  assert.equal(run("|   ", "IX<Escape>"), "   |X");
  assert.equal(run("|\t\t", "IX<Escape>"), "\t\t|X");
  assert.equal(run("| a ", "IX<Escape>"), " |Xa ");
  assert.equal(run("|", "IX<Escape>"), "|X");
  assert.equal(run("a\n |  \nb", "IX<Escape>"), "a\n   |X\nb");
});
