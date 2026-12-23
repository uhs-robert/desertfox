// The key loop of a host with no content script: the real default keymap and engine over one plain box. The same calls drive the command line and, later, a field in the browser's own UI.
import assert from "node:assert/strict";
import { test } from "node:test";
import "../../src/background/command_modules.ts";
import { registry } from "../../src/shared/registry/builtin.ts";
import { create_matcher } from "../../src/shared/keys/index.ts";
import { COMMAND_KEYS, create_key_loop } from "../../src/shared/vim_session/key_loop.ts";
import type { KeyLoopDeps } from "../../src/shared/vim_session/key_loop.ts";
import type { Register, RegisterWrite } from "../../src/shared/vim_edit/index.ts";
import type { KeymapConfig } from "../../src/shared/keymap.ts";
import { plain_box } from "../support/plain_box.ts";
import { compiled_default_keymap } from "../support/default_keymap_tree.ts";

function setup(text: string, { caret = 0, keymap, ...deps }: Partial<KeyLoopDeps<object>> & { caret?: number; keymap?: KeymapConfig } = {}) {
  const { box, exec } = plain_box(text, caret);
  const toasts: string[] = [];
  const modes: string[] = [];
  const written: RegisterWrite[][] = [];
  const loop = create_key_loop<object>({
    matcher: create_matcher(compiled_default_keymap(keymap)),
    focused_: () => box,
    as_box_: () => box,
    is_secret_: () => false,
    show_toast_: (message) => void toasts.push(message),
    set_mode_: (mode) => void modes.push(mode),
    set_part_: () => {},
    read_register_: async () => undefined,
    write_registers_: (wrote) => void written.push([...wrote]),
    exec,
    ...deps,
  });
  loop.session.start();
  const press = (...tokens: string[]) => tokens.map((token) => loop.press(token));
  return { box, loop, press, toasts, modes, written };
}

test("every vim command that the keymap can bind has its engine keys here", () => {
  // `vim.keys` is the macro step, which carries engine keys itself.
  const bindable = registry.list().filter((command) => command.modes?.includes("vim") && command.id.startsWith("vim.") && command.id !== "vim.keys").map((command) => command.id);
  assert.deepEqual(Object.keys(COMMAND_KEYS).sort(), bindable.sort());
});

test("a count and an operator edit the box, and the change key starts an insert", () => {
  const { box, press, modes } = setup("one two three four");
  press("2", "d", "w");
  assert.equal(box.value, "three four");
  press("c", "w");
  assert.deepEqual([box.value, modes.at(-1)], [" four", "insert"]);
});

test("a register name goes with the command, and the write carries it", async () => {
  const { loop, press, written } = setup("one two");
  press('"', "a", "y");
  await loop.reading();
  press("w");
  assert.deepEqual(written.at(-1)!.map(({ name }) => name).sort(), ['"', "a"]);
});

test("a put waits for its register, and the host sees the wait", async () => {
  let answer: (register: Register) => void = () => {};
  const { box, loop, press } = setup("ab", { read_register_: () => new Promise((resolve) => void (answer = resolve)) });
  assert.deepEqual(press("p"), ["handled"]);
  assert.ok(loop.reading(), "the put reads");
  answer({ text: "X", linewise: false });
  await loop.reading();
  assert.deepEqual([box.value, loop.reading()], ["aXb", undefined]);
});

test("a key bound to a put and an edit runs the edit after the put lands, and the keys after it wait for both", async () => {
  const answers: ((register: Register) => void)[] = [];
  const keymap = { vim: { Q: [{ id: "vim.put", args: { where: "after" } }, { id: "vim.put", args: { where: "after" } }, { id: "vim.edit", args: { edit: "delete_char" } }] } } as KeymapConfig;
  const { box, loop, press } = setup("ab", { keymap, read_register_: () => new Promise((resolve) => void answers.push(resolve)) });
  press("Q");
  const first = loop.reading();
  assert.deepEqual([box.value, answers.length], ["ab", 1], "nothing after the put ran yet");
  answers.shift()!({ text: "X", linewise: false });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual([box.value, answers.length, loop.reading() !== undefined], ["aXb", 1, true], "the second put waits, and the keys still wait");
  answers.shift()!({ text: "Y", linewise: false });
  await first;
  assert.deepEqual([box.value, loop.reading()], ["aXb", undefined], "x deleted the Y it put");
});

test("a key the user rebound runs its vim command", () => {
  const { box, press } = setup("one two", { keymap: { vim: { Q: { id: "vim.operator", args: { operator: "delete" } } } } as KeymapConfig });
  press("Q", "w");
  assert.equal(box.value, "two");
});

test("Escape drops an operator, a count, a register name and a first key, and only then leaves", () => {
  for (const half of [["d"], ["3"], ['"'], ['"', "a"], ["g"], ["d", "2"], ["f"], ["v"]]) {
    const { box, press } = setup("one two");
    press(...half);
    assert.deepEqual(press("<Escape>"), ["handled"], `after ${half.join("")}`);
    assert.deepEqual([press("<Escape>"), box.value], [["leave"], "one two"], `after ${half.join("")}`);
  }
});

test("an unbound plain key is taken and does nothing, and chords and caret keys pass to the host", () => {
  const { box, press } = setup("one");
  assert.deepEqual(press("Z", "q", "<Space>", "<Backspace>", "<Enter>"), ["handled", "handled", "handled", "handled", "handled"]);
  assert.deepEqual(press("<C-t>", "<A-n>", "<Tab>", "<End>", "<F5>"), ["pass", "pass", "pass", "pass", "pass"]);
  assert.equal(box.value, "one");
});

test("the row commands of vim_block say that a one-line field has none, and the keys after them still work", async () => {
  const { box, loop, press, toasts } = setup("one two");
  press("<C-v>");
  await loop.reading();
  press("v", ">");
  await loop.reading();
  assert.deepEqual(toasts, ["Not available in a one-line field", "Not available in a one-line field"]);
  press("<Escape>", "x");
  assert.equal(box.value, "ne two");
});

test("j and k go to the host with their count when it takes them, but not as a motion of an operator", () => {
  const steps: string[] = [];
  const { box, press } = setup("one two", { step_line: (direction, count) => void steps.push(`${direction} ${count}`) });
  press("j", "3", "k");
  assert.deepEqual(steps, ["next 1", "prev 3"]);
  press("d", "j");
  assert.deepEqual([steps.length, box.value], [2, "one two"]);
});

test("cancel ends a half-typed command, a count and a selection", () => {
  for (const half of ["d", "3", "v"]) {
    const { box, loop, press } = setup("one two");
    press(half);
    loop.cancel();
    press("x");
    assert.equal(box.value, "ne two", `after ${half}`);
  }
});

test("a macro key does nothing in these hosts, and the key after it keeps its meaning", () => {
  const { box, loop, press } = setup("abc");
  assert.deepEqual(press("q"), ["handled"]);
  assert.deepEqual(loop.typed_keys(), []);
  press("x", "3", "@", "x");
  assert.equal(box.value, "c", "x, then x with no count left");
});
