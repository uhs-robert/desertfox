// The direct adapter and the session of vim mode, with a fake box that has the page's undo stack and the page behaviors measured in docs/firefox-behavior.md: a cancelled `beforeinput` (where `insertText` still answers true), a handler that resets the value, a `maxlength` and a read-only box.

import assert from "node:assert/strict";
import { test } from "node:test";
import { edit_between, land_edit, walk_history } from "../../src/shared/vim_session/direct_adapter.ts";
import type { Exec, TextBox } from "../../src/shared/vim_session/direct_adapter.ts";
import { create_session } from "../../src/shared/vim_session/session.ts";
import type { SessionDeps } from "../../src/shared/vim_session/session.ts";
import { BLOCK_OPS } from "../../src/shared/vim_edit/block.ts";
import type { Register, RegisterWrite } from "../../src/shared/vim_edit/index.ts";

type Snapshot = { value: string; start: number; end: number };

// What the page does to an edit, set per test.
// `on_history` runs after an undo or a redo, `on_input` after any other edit.
type Page = { cancel_input?: boolean; no_redo?: boolean; on_input?: (box: FakeBox) => void; on_history?: (box: FakeBox) => void };

class FakeBox implements TextBox {
  localName = "textarea";
  type = "textarea";
  isConnected = true;
  disabled = false;
  maxLength = -1;
  readOnly = false;
  selectionStart: number | null = 0;
  selectionEnd: number | null = 0;
  selectionDirection: string | null = null;
  page: Page = {};
  undo_stack: Snapshot[] = [];
  redo_stack: Snapshot[] = [];
  // Every write of the value from outside an `execCommand` call. The adapter must make none: it would clear the undo stack of the page.
  outside_writes = 0;
  inside_exec = false;
  private text = "";
  get value(): string {
    return this.text;
  }
  set value(next: string) {
    if (!this.inside_exec) this.outside_writes++;
    this.text = next;
  }
  setSelectionRange(start: number, end: number, direction?: string): void {
    this.selectionStart = Math.min(start, this.text.length);
    this.selectionEnd = Math.min(end, this.text.length);
    if (direction) this.selectionDirection = direction;
  }
  snapshot(): Snapshot {
    return { value: this.text, start: this.selectionStart!, end: this.selectionEnd! };
  }
  // Firefox selects the text that an undo or a redo restores.
  restore(from: Snapshot): void {
    const before = this.text;
    let start = 0;
    while (start < before.length && start < from.value.length && before[start] === from.value[start]) start++;
    let tail = 0;
    while (tail < before.length - start && tail < from.value.length - start && before.at(-1 - tail) === from.value.at(-1 - tail)) tail++;
    this.text = from.value;
    this.selectionStart = start;
    this.selectionEnd = from.value.length - tail;
  }
}

const box_with = (text: string, caret = 0, page: Page = {}): FakeBox => {
  const box = new FakeBox();
  box.inside_exec = true;
  box.value = text;
  box.inside_exec = false;
  box.setSelectionRange(caret, caret);
  box.page = page;
  return box;
};

// `execCommand` on the focused box, as Firefox answers it: `insertText` says true even when the page cancels, `delete` and the history commands say false.
function make_exec(box: FakeBox, log: string[], on_call?: () => void): Exec {
  return (command, text) => {
    log.push(command === "insertText" ? `insertText ${JSON.stringify(text)} @${box.selectionStart}-${box.selectionEnd}` : `${command} @${box.selectionStart}-${box.selectionEnd}`);
    on_call?.();
    if (command === "undo" || command === "redo") {
      const [from, to] = command === "undo" ? [box.undo_stack, box.redo_stack] : [box.redo_stack, box.undo_stack];
      if (box.page.cancel_input || (command === "redo" && box.page.no_redo)) return false;
      const target = from.pop();
      if (!target) return false;
      to.push(box.snapshot());
      box.inside_exec = true;
      box.restore(target);
      box.inside_exec = false;
      box.page.on_history?.(box);
      return true;
    }
    if (box.page.cancel_input) return command === "insertText";
    if (box.readOnly) return false;
    const start = box.selectionStart!;
    const end = box.selectionEnd!;
    if (command === "delete" && start === end) return false;
    let insert = command === "insertText" ? text! : "";
    if (box.localName === "input") insert = insert.replace(/[\r\n]/g, "");
    let next = box.value.slice(0, start) + insert + box.value.slice(end);
    if (box.maxLength >= 0) next = next.slice(0, box.maxLength);
    box.undo_stack.push(box.snapshot());
    box.redo_stack.length = 0;
    box.inside_exec = true;
    box.value = next;
    box.inside_exec = false;
    box.setSelectionRange(start + insert.length, start + insert.length);
    box.page.on_input?.(box);
    return true;
  };
}

type Setup = { parts: (string | undefined)[]; box: FakeBox; deps: SessionDeps; log: string[]; modes: string[]; toasts: string[]; written: RegisterWrite[][]; reads: string[]; draws: string[]; block_events: string[]; drops: string[]; holds: Promise<unknown>[]; store: Map<string, Register>; focus: { element: FakeBox | null }; session: ReturnType<typeof create_session> };

function setup(text: string, caret = 0, options: { page?: Page; secret?: boolean; block?: boolean } = {}): Setup {
  const box = box_with(text, caret, options.page);
  const log: string[] = [];
  const modes: string[] = [];
  const toasts: string[] = [];
  const written: RegisterWrite[][] = [];
  const reads: string[] = [];
  const holds: Promise<unknown>[] = [];
  const parts: (string | undefined)[] = [];
  const draws: string[] = [];
  const block_events: string[] = [];
  const drops: string[] = [];
  const store = new Map<string, Register>();
  const focus = { element: box as FakeBox | null };
  const deps: SessionDeps = {
    focused_: () => focus.element as unknown as Element | null,
    as_box_: (element) => (element && (element as unknown as FakeBox).isConnected && !(element as unknown as FakeBox).disabled ? (element as unknown as Element & TextBox) : undefined),
    is_secret_: () => options.secret === true,
    show_toast_: (message) => toasts.push(message),
    set_mode_: (mode) => {
      modes.push(mode);
      session.exit(mode);
    },
    set_part_: (part) => parts.push(part),
    block: () => (options.block ? { ...BLOCK_OPS, draw_: (_box, ends) => (draws.push(`${ends.anchor} ${ends.caret}`), block_events.push("draw")), clear_: () => void block_events.push(`clear after ${log.length} edits`) } : undefined),
    indent: () => ({ width: 4, expand: true }),
    load_block_: () => undefined,
    hold_keys_: (until) => holds.push(until),
    drop_held_: () => void drops.push("dropped"),
    read_register_: async (name) => (reads.push(name), store.get(name)),
    write_registers_: (wrote) => written.push([...wrote]),
    exec: (command, text) => make_exec(focus.element ?? box, log)(command, text),
  };
  const session = create_session(deps);
  session.start();
  return { draws, block_events, drops, parts, box, deps, log, modes, toasts, written, reads, holds, store, focus, session };
}

// Types keys as the key layer hands them over: the first key through a command, the rest through the sink.
const type = async (s: Setup, ...keys: string[]) => {
  for (const key of keys) {
    const first = s.session.on_token(key);
    if (first === "pass") await s.session.run([key], undefined, undefined);
  }
};

test("x is one range delete after the selection is set, and never writes the value outside execCommand", async () => {
  const s = setup("hello world", 6);
  await type(s, "x");
  assert.equal(s.box.value, "hello orld");
  assert.deepEqual(s.log, ["delete @6-7"]);
  assert.equal(s.box.outside_writes, 0);
  assert.equal(s.box.selectionStart, 6);
});

test("3dw is one delete call, so it is one undo step", async () => {
  const s = setup("one two three four", 0);
  await s.session.run(["d"], undefined, 3);
  await type(s, "w");
  assert.equal(s.box.value, "four");
  assert.equal(s.log.length, 1);
  assert.equal(s.box.undo_stack.length, 1);
});

test("cw lands as one insertText over the word, then the mode goes to insert and the caret stays at the start", async () => {
  const s = setup("foo bar", 0);
  await type(s, "c", "w");
  assert.equal(s.box.value, " bar");
  assert.equal(s.log.length, 1);
  assert.deepEqual(s.modes, ["insert"]);
  assert.equal(s.box.selectionStart, 0);
});

test("a change that adds text is one insertText over the span (p over text, o)", async () => {
  const s = setup("ab\ncd", 0);
  s.store.set('"', { text: "ZZ", linewise: false });
  await s.session.run(["p"], undefined, undefined);
  assert.equal(s.box.value, "aZZb\ncd");
  assert.deepEqual(s.log, ['insertText "ZZ" @1-1']);
  await s.session.run(["o"], undefined, undefined);
  assert.equal(s.box.value, "aZZb\n\ncd");
  assert.equal(s.log.length, 2);
  assert.deepEqual(s.modes, ["insert"]);
});

test("when the page cancels beforeinput, insertText says true but the value did not change: a toast, the session stays in vim mode and nothing is tried again", async () => {
  const s = setup("hello", 0, { page: { cancel_input: true } });
  const outcome = await s.session.run(["x"], undefined, undefined);
  assert.equal((outcome as { ok: boolean }).ok, false);
  assert.match((outcome as { message: string }).message, /did not take the edit/, "a cancelled insertText answers true, but nothing changed");
  assert.deepEqual(s.modes, [], "the session stays in vim mode, not in its insert");
  assert.equal(s.log.length, 1);
  assert.equal(s.box.value, "hello");
  s.session.start();
  const put = setup("hello", 0, { page: { cancel_input: true } });
  put.store.set('"', { text: "ab", linewise: false });
  const outcome_put = (await put.session.run(["p"], undefined, undefined)) as { ok: boolean; message: string };
  assert.equal(outcome_put.ok, false);
  assert.equal(put.log.length, 1, "insertText that answers true is not a success");
});

test("a page that resets the value in its input handler leaves the session in vim mode, and the page's value stays", async () => {
  const s = setup("hello", 0, { page: { on_input: (box) => ((box.inside_exec = true), (box.value = "hello"), (box.inside_exec = false)) } });
  const outcome = (await s.session.run(["x"], undefined, undefined)) as { ok: boolean; message: string };
  assert.equal(outcome.ok, false);
  assert.match(outcome.message, /did not take the edit/);
  assert.deepEqual(s.modes, []);
  assert.equal(s.box.value, "hello");
  assert.equal(s.box.outside_writes, 0);
});

test("a box at its maxlength refuses a longer edit with a toast and stays in the mode", async () => {
  const s = setup("abcd", 1);
  s.box.maxLength = 4;
  s.store.set('"', { text: "ZZ", linewise: false });
  const outcome = (await s.session.run(["p"], undefined, undefined)) as { ok: boolean; message: string };
  assert.equal(outcome.ok, false);
  assert.match(outcome.message, /full/);
  assert.deepEqual(s.modes, []);
  assert.equal(s.box.value.length <= 4, true);
});

test("a read-only box takes motions and refuses an edit without leaving the mode", async () => {
  const s = setup("hello", 0);
  s.box.readOnly = true;
  await type(s, "l", "l");
  assert.equal(s.box.selectionStart, 2);
  const outcome = (await s.session.run(["x"], undefined, undefined)) as { ok: boolean; message: string };
  assert.equal(outcome.ok, false);
  assert.match(outcome.message, /read-only/);
  assert.deepEqual(s.modes, []);
  assert.equal(s.log.length, 0, "no execCommand on a read-only box");
});

test("a single-line input takes the edit without line breaks", async () => {
  const s = setup("ab", 0);
  s.box.localName = "input";
  s.store.set('"', { text: "x", linewise: true });
  const outcome = (await s.session.run(["p"], undefined, undefined)) as { ok: boolean };
  assert.equal(outcome.ok, true);
  assert.equal(s.box.value, "abx");
});

test("u is one page undo and ctrl-r one page redo, each times its count, and the caret is placed after them", async () => {
  const s = setup("one two three", 0);
  await type(s, "x");
  s.box.setSelectionRange(0, 0);
  await type(s, "x");
  await type(s, "x");
  assert.equal(s.box.value, " two three");
  const stack = s.box.undo_stack.length;
  // A delete over a selection merges with no other, as measured in p68_vim_edit, so each x is a step.
  assert.equal(stack, 3);
  s.log.length = 0;
  await s.session.run(["u"], undefined, 2);
  assert.deepEqual(s.log.map((entry) => entry.split(" ")[0]), ["undo", "undo"]);
  assert.equal(s.box.undo_stack.length, 1);
  assert.equal(s.box.selectionStart, s.box.selectionEnd, "the restored text is selected by Firefox, so the adapter collapses it");
  s.log.length = 0;
  await s.session.run(["<C-r>"], undefined, undefined);
  assert.deepEqual(s.log.map((entry) => entry.split(" ")[0]), ["redo"]);
  assert.equal(s.box.selectionStart, s.box.selectionEnd);
  assert.equal(s.box.redo_stack.length, 1);
});

test("u with nothing to undo tells so and stops at the first refusal of the page", async () => {
  const s = setup("abc", 0);
  const outcome = (await s.session.run(["u"], undefined, 3)) as { ok: boolean; message: string };
  assert.equal(outcome.ok, false);
  assert.match(outcome.message, /Nothing to undo/);
  assert.equal(s.log.length, 1);
});

test("u places the caret at the start of the restored text", async () => {
  const s = setup("hello world", 6);
  await type(s, "d", "w");
  assert.equal(s.box.value, "hello ");
  await s.session.run(["u"], undefined, undefined);
  assert.equal(s.box.value, "hello world");
  assert.deepEqual([s.box.selectionStart, s.box.selectionEnd], [6, 6]);
});

test("the page changes the value between d and w: the motion reads the new text", async () => {
  const s = setup("one two", 0);
  await type(s, "d");
  s.box.page = {};
  (s.box as unknown as { text: string }).text = "xx yy zz";
  await type(s, "w");
  assert.equal(s.box.value, "yy zz");
});

test("the box is removed between d and w: the key ends the mode, is spent and edits nothing", async () => {
  const s = setup("one two", 0);
  await type(s, "d");
  s.box.isConnected = false;
  s.focus.element = null;
  assert.equal(s.session.on_token("w"), "handled");
  assert.deepEqual(s.modes, ["normal"]);
  assert.equal(s.log.length, 0);
});

test("focus moves to another box between d and w: the half-typed command is dropped and w does not edit the new box", async () => {
  const s = setup("one two", 0);
  const other = box_with("alpha beta", 0);
  await type(s, "d");
  s.focus.element = other;
  assert.equal(s.session.on_token("w"), "pass");
  assert.equal(other.value, "alpha beta");
  assert.equal(s.box.value, "one two");
  assert.deepEqual(s.log, []);
});

test("leaving the mode and entering it again leaves no pending operator and no own-edit flag", async () => {
  const s = setup("one two three", 0);
  await type(s, "d");
  s.session.exit();
  s.session.start();
  assert.equal(s.session.on_token("w"), "pass", "nothing is pending after the mode ended");
  await s.session.run(["w"], undefined, undefined);
  assert.equal(s.box.value, "one two three");
  assert.equal(s.box.selectionStart, 4);
});

test("an Escape with an operator pending clears it and is spent, and with nothing pending it goes on to the keymap", async () => {
  const s = setup("one two", 0);
  await type(s, "d");
  assert.equal(s.session.on_token("<Escape>"), "handled");
  assert.equal(s.session.on_token("<Escape>"), "pass");
  assert.equal(s.log.length, 0);
});

test("a chord, Tab and a function key pass while a command is half-typed, and the command stays", async () => {
  const s = setup("one two", 0);
  await type(s, "d");
  for (const key of ["<C-q>", "<Tab>", "<S-Tab>", "<F5>"]) assert.equal(s.session.on_token(key), "pass", key);
  assert.equal(s.session.on_token("w"), "handled");
  assert.equal(s.box.value, "two");
});

test("a count after the operator and a count before it multiply", async () => {
  const s = setup("a b c d e f g h", 0);
  await s.session.run(["d"], undefined, 2);
  await type(s, "2", "w");
  assert.equal(s.box.value, "e f g h");
});

test("a yank writes the unnamed register once, through the store, and a named yank writes both", async () => {
  const s = setup("hello world", 0);
  await type(s, "y");
  await type(s, "w");
  assert.equal(s.written.length, 1);
  assert.deepEqual(s.written[0]!.find((write) => write.name === '"')?.register, { text: "hello ", linewise: false });
  await s.session.run(["y"], "a", undefined);
  await type(s, "y");
  const named = s.written.at(-1)!;
  assert.deepEqual(named.map((write) => write.name).sort(), ['"', "a"]);
  assert.equal(s.box.value, "hello world", "a yank edits nothing");
  assert.equal(s.log.length, 0);
});

test("a put reads the register from the store first and holds the keys until it is read", async () => {
  const s = setup("ab", 0);
  s.store.set("a", { text: "XY", linewise: false });
  const answered = s.session.run(["p"], "a", undefined);
  assert.equal(s.holds.length, 1);
  await answered;
  assert.deepEqual(s.reads, ["a"]);
  assert.equal(s.box.value, "aXYb");
});

test(". after a put reads the register of the put again, and puts what the store holds now", async () => {
  const s = setup("ab", 0);
  s.store.set("a", { text: "X", linewise: false });
  await s.session.run(["p"], "a", undefined);
  assert.equal(s.box.value, "aXb");
  s.store.set("a", { text: "Y", linewise: false });
  await s.session.run(["."], undefined, undefined);
  assert.deepEqual(s.reads, ["a", "a"]);
  assert.equal(s.box.value, "aXYb");
});

test(". after a change whose last key is a p argument (rp, dfp) reads no register", async () => {
  const s = setup("abcpd", 0);
  await type(s, "r", "p");
  await s.session.run(["."], undefined, undefined);
  await type(s, "d", "f", "p");
  await s.session.run(["."], undefined, undefined);
  assert.deepEqual(s.reads, []);
  assert.equal(s.holds.length, 0);
});

test(". after a visual put reads the unnamed register again, which the put swapped for the text it replaced", async () => {
  const s = setup("ab cd", 0);
  s.store.set('"', { text: "ZZ", linewise: false });
  await type(s, "v", "l");
  s.session.on_token("p");
  await Promise.all(s.holds);
  assert.equal(s.box.value, "ZZ cd");
  const swapped = s.written.at(-1)!.find((write) => write.name === '"')!.register;
  assert.equal(swapped.text, "ab");
  s.store.set('"', swapped);
  s.box.setSelectionRange(3, 3);
  await s.session.run(["."], undefined, undefined);
  await Promise.all(s.holds);
  assert.deepEqual(s.reads, ['"', '"']);
  assert.equal(s.box.value, "ZZ ab", ". puts over as many characters as the visual put replaced");
});

test(". after a put of a block register loads the block bundle, as the put did", async () => {
  const s = setup("ab", 0, { block: true });
  const loads: string[] = [];
  s.deps.load_block_ = () => (loads.push("load"), Promise.resolve({ ok: true }));
  s.store.set('"', { text: "X", linewise: false, block: 1 });
  await s.session.run(["p"], undefined, undefined);
  await Promise.all(s.holds);
  await s.session.run(["."], undefined, undefined);
  await Promise.all(s.holds);
  assert.deepEqual(loads, ["load", "load"]);
});

test("a put of an empty register edits nothing", async () => {
  const s = setup("ab", 0);
  await s.session.run(["p"], undefined, undefined);
  assert.equal(s.box.value, "ab");
  assert.equal(s.log.length, 0);
});

test("a register the engine does not take (the search register) is refused before any key reaches it", async () => {
  const s = setup("ab", 0);
  const outcome = (await s.session.run(["p"], "/", undefined)) as { ok: boolean; message: string };
  assert.equal(outcome.ok, false);
  assert.match(outcome.message, /not available/);
  assert.equal(s.log.length, 0);
});

test("a password box takes edits and reads and writes no register", async () => {
  const s = setup("secret", 0, { secret: true });
  s.store.set('"', { text: "LEAK", linewise: false });
  await s.session.run(["p"], undefined, undefined);
  assert.deepEqual(s.reads, []);
  assert.equal(s.box.value, "secret");
  await type(s, "d");
  await type(s, "w");
  assert.equal(s.box.value, "");
  assert.ok(s.written.every((wrote) => wrote.length === 0), "the engine reports no write for a secret box");
  await s.session.run(["y"], "a", undefined);
  assert.deepEqual(s.reads, []);
});

test("a linewise yank is written with its kind and read back as lines", async () => {
  const s = setup("one\ntwo", 0);
  await type(s, "y", "y");
  assert.deepEqual(s.written.at(-1)!.find((write) => write.name === '"')?.register, { text: "one", linewise: true });
  s.store.set('"', { text: "one", linewise: true });
  await s.session.run(["p"], undefined, undefined);
  assert.equal(s.box.value, "one\none\ntwo");
});

test("a page that rewrites the value to another text gets the changed message", async () => {
  const s = setup("hello", 0, { page: { on_input: (box) => ((box.inside_exec = true), (box.value = "HELLO"), (box.inside_exec = false)) } });
  const outcome = (await s.session.run(["x"], undefined, undefined)) as { ok: boolean; message: string };
  assert.match(outcome.message, /changed the edit/);
});

test("a put that does not fit the maxlength lands nothing, not a part of it", async () => {
  const s = setup("abc", 0);
  s.box.maxLength = 4;
  s.store.set('"', { text: "XY", linewise: false });
  const outcome = (await s.session.run(["p"], undefined, undefined)) as { ok: boolean; message: string };
  assert.equal(outcome.ok, false);
  assert.match(outcome.message, /full/);
  assert.equal(s.box.value, "abc");
  assert.equal(s.log.length, 0);
  s.store.set('"', { text: "X", linewise: false });
  assert.equal(((await s.session.run(["p"], undefined, undefined)) as { ok: boolean }).ok, true);
  assert.equal(s.box.value, "aXbc");
});

test("a selection the mouse made is a visual selection, so i is the start of a text object and nothing types", async () => {
  const s = setup("hello world", 0);
  s.box.setSelectionRange(0, 5);
  s.session.mouse_up_();
  await s.session.run(["i"], undefined, undefined);
  assert.deepEqual(s.modes, []);
  assert.equal(s.log.length, 0);
  assert.equal(s.parts.at(-1), "vim_visual");
});

test("a selection that no mouse made (the page's undo, a refused edit, a focus by Tab) collapses and starts no visual mode", async () => {
  for (const key of ["i", "j", "x"]) {
    const s = setup("hello world", 0);
    s.box.setSelectionRange(0, 5);
    await s.session.run([key], undefined, undefined);
    assert.equal(s.parts.at(-1), undefined, key);
    assert.equal(s.box.selectionStart, s.box.selectionEnd, key);
  }
  const s = setup("hello world", 0);
  s.box.setSelectionRange(0, 5);
  s.session.mouse_up_();
  s.box.setSelectionRange(2, 2);
  s.session.mouse_up_();
  await s.session.run(["j"], undefined, undefined);
  assert.equal(s.parts.at(-1), undefined, "a click that selects nothing starts no visual mode");
  const stale = setup("hello world", 0);
  stale.session.mouse_up_();
  stale.box.setSelectionRange(0, 5);
  await stale.session.run(["j"], undefined, undefined);
  assert.equal(stale.parts.at(-1), undefined, "a selection after the click, with no mouse, is not visual");
});

test("ctrl-[ with an operator pending clears it as Escape does, and with nothing pending it goes to the keymap", async () => {
  const s = setup("one two", 0);
  await type(s, "d");
  assert.equal(s.session.on_token("<C-[>"), "handled");
  assert.equal(s.session.on_token("w"), "pass", "the operator is gone");
  assert.equal(s.session.on_token("<C-[>"), "pass");
});

// A read of the store that the test answers by hand.
function hold_reads(s: Setup): { answer: (register: Register | undefined) => void } {
  let answer!: (register: Register | undefined) => void;
  s.deps.read_register_ = () => new Promise((resolve) => (answer = resolve));
  return { answer: (register) => answer(register) };
}

test("a register read that resolves after the session ended edits nothing", async () => {
  const s = setup("ab", 0);
  const read = hold_reads(s);
  const outcome = s.session.run(["p"], "a", undefined);
  s.session.exit();
  read.answer({ text: "XY", linewise: false });
  assert.deepEqual(await outcome, { ok: true, cancelled: true });
  assert.equal(s.box.value, "ab");
  assert.deepEqual(s.log, []);
});

test("a register read that resolves after the focus moved to another box edits neither box", async () => {
  const s = setup("one two", 0);
  const other = box_with("alpha", 0);
  const read = hold_reads(s);
  const outcome = s.session.run(["p"], undefined, undefined);
  s.focus.element = other;
  read.answer({ text: "XY", linewise: false });
  assert.deepEqual(await outcome, { ok: true, cancelled: true });
  assert.equal(other.value, "alpha");
  assert.equal(s.box.value, "one two");
  assert.deepEqual(s.log, []);
});

test("a read that resolves after the session ended and began again in the same box edits nothing", async () => {
  const s = setup("ab", 0);
  const read = hold_reads(s);
  const outcome = s.session.run(["p"], "a", undefined);
  s.session.exit();
  s.session.start();
  read.answer({ text: "XY", linewise: false });
  await outcome;
  assert.equal(s.box.value, "ab");
});

test("the return from an insert steps the caret one character left, but not past the start of its row", () => {
  for (const [text, caret, expected] of [["abc", 3, 2], ["abc", 0, 0], ["ab\ncd", 3, 3], ["ab\ncd", 4, 3], ["a😀", 3, 1]] as const) {
    const s = setup(text, caret);
    s.session.start(true);
    assert.equal(s.box.selectionStart, expected, `${JSON.stringify(text)} at ${caret}`);
    assert.equal(s.box.selectionEnd, expected);
    s.session.start();
    assert.equal(s.box.selectionStart, expected, "a start with no return leaves the caret");
  }
});

// Native typing in the insert of a session: the user types at the caret.
const typing = (box: FakeBox, text: string) => {
  const at = box.selectionStart!;
  box.inside_exec = true;
  box.value = box.value.slice(0, at) + text + box.value.slice(box.selectionEnd!);
  box.inside_exec = false;
  box.setSelectionRange(at + text.length, at + text.length);
};
// Escape from the insert of a session: the key layer starts the session again, with the return flag.
const escape_insert = (s: Setup) => s.session.start(true);

test("v draws the selection with the native selection and reports the part, and Escape collapses it", async () => {
  const s = setup("hello world", 0);
  await type(s, "v", "l", "l");
  assert.deepEqual([s.box.selectionStart, s.box.selectionEnd], [0, 3]);
  assert.equal(s.parts.at(-1), "vim_visual");
  await type(s, "<Escape>");
  assert.deepEqual([s.box.selectionStart, s.box.selectionEnd], [2, 2]);
  assert.equal(s.parts.at(-1), undefined);
  await type(s, "V");
  assert.equal(s.parts.at(-1), "vim_visual_line");
});

test("a visual delete is one range delete, and a visual change is one insertText followed by the session insert", async () => {
  const s = setup("one two three", 0);
  await type(s, "v", "e", "d");
  assert.equal(s.box.value, " two three");
  assert.deepEqual(s.log, ["delete @0-3"]);
  assert.equal(s.parts.at(-1), undefined);
  await type(s, "V", "c");
  assert.equal(s.box.value, "");
  assert.deepEqual(s.modes, ["insert"]);
  assert.equal(s.box.outside_writes, 0);
});

test("a visual put reads the register first, and a password reads none", async () => {
  const s = setup("ab cd", 0);
  s.store.set('"', { text: "ZZ", linewise: false });
  await type(s, "v", "l");
  s.session.on_token("p");
  await Promise.all(s.holds);
  assert.equal(s.box.value, "ZZ cd");
  assert.deepEqual(s.reads, ['"']);
  const secret = setup("ab cd", 0, { secret: true });
  secret.store.set('"', { text: "ZZ", linewise: false });
  await type(secret, "v", "l", "p");
  assert.deepEqual(secret.reads, []);
});

test("a mouse selection in normal mode becomes a visual selection on the next key", async () => {
  const s = setup("hello world", 0);
  s.box.setSelectionRange(2, 7);
  s.session.mouse_up_();
  await s.session.run(["d"], undefined, undefined);
  assert.equal(s.box.value, "heorld");
  const backward = setup("hello world", 0);
  backward.box.setSelectionRange(2, 7);
  backward.box.selectionDirection = "backward";
  backward.session.mouse_up_();
  await backward.session.run(["y"], undefined, undefined);
  assert.equal(backward.box.selectionStart, 2);
});

test("the page changes the value in visual mode: the ends are clamped to the new text", async () => {
  const s = setup("hello world", 0);
  await type(s, "v", "$");
  s.box.inside_exec = true;
  s.box.value = "hi";
  s.box.inside_exec = false;
  await type(s, "d");
  assert.equal(s.box.value, "");
});

test("a field that goes away in visual mode ends the session with no edit", async () => {
  const s = setup("hello", 0);
  await type(s, "v", "l");
  s.box.isConnected = false;
  await type(s, "d");
  assert.equal(s.box.value, "hello");
  assert.deepEqual(s.modes, ["normal"]);
  assert.equal(s.parts.at(-1), undefined);
});

test(". repeats a change with its count, and a change with its typed text types the text again", async () => {
  const s = setup("one two three four", 0);
  await type(s, "d", "w");
  await s.session.run(["."], undefined, undefined);
  assert.equal(s.box.value, "three four");
  const c = setup("aa bb cc dd", 0);
  await type(c, "c", "w");
  typing(c.box, "XY");
  escape_insert(c);
  assert.equal(c.box.selectionStart, 1);
  await type(c, "w");
  await c.session.run(["."], undefined, undefined);
  assert.equal(c.box.value, "XY XY cc dd");
  assert.equal(c.box.selectionStart, 4, "the caret rests on the last typed character");
  assert.deepEqual(c.log.map((entry) => entry.split(" ")[0]), ["delete", "delete", "insertText"], "the replay is the delete and the typed text, and the first typing was native");
});

test("a count before i repeats the typed text when the insert ends, and o puts it on new lines", async () => {
  const s = setup("a", 0);
  await s.session.run(["i"], undefined, 3);
  typing(s.box, "x");
  escape_insert(s);
  assert.equal(s.box.value, "xxxa");
  const o = setup("a", 0);
  await o.session.run(["o"], undefined, 2);
  typing(o.box, "b");
  escape_insert(o);
  assert.equal(o.box.value, "a\nb\nb");
  await o.session.run(["."], undefined, undefined);
  assert.equal(o.box.value, "a\nb\nb\nb\nb");
});

test(". after the page changed the value acts on the new text", async () => {
  const s = setup("one two three", 0);
  await type(s, "d", "w");
  s.box.inside_exec = true;
  s.box.value = "alpha beta";
  s.box.inside_exec = false;
  s.box.setSelectionRange(0, 0);
  await s.session.run(["."], undefined, undefined);
  assert.equal(s.box.value, "beta");
});

test(". repeats a visual change over the same amount of text", async () => {
  const s = setup("abcd efgh", 0);
  await type(s, "v", "l", "d");
  await s.session.run(["."], undefined, undefined);
  assert.equal(s.box.value, " efgh");
});

test("the typed text of a change goes to another field, but never into or out of a password", async () => {
  const s = setup("aa bb", 0);
  await type(s, "c", "w");
  typing(s.box, "Q");
  escape_insert(s);
  const other = box_with("cc dd", 0);
  s.focus.element = other;
  await s.session.run(["."], undefined, undefined);
  assert.equal(other.value, "Q dd", "Vim's repeat carries the text across fields");
  const secret = setup("aa bb", 0, { secret: true });
  await type(secret, "c", "w");
  typing(secret.box, "PW");
  escape_insert(secret);
  await secret.session.run(["."], undefined, undefined);
  assert.equal(secret.box.value.includes("PW"), true, "a password repeats within its session");
  secret.session.focus_left_();
  const again = box_with("zz yy", 0);
  secret.focus.element = again;
  await secret.session.run(["."], undefined, undefined);
  assert.equal(again.value.includes("PW"), false, "the text of a password is gone once the focus leaves");
});

test("the text typed in a password is dropped when the session ends", async () => {
  const s = setup("aa bb", 0, { secret: true });
  await type(s, "c", "w");
  typing(s.box, "PW");
  escape_insert(s);
  s.session.exit("normal");
  s.session.start();
  s.box.setSelectionRange(0, 0);
  await s.session.run(["."], undefined, undefined);
  assert.equal(s.box.value.includes("PW"), false);
});

test("a visual J joins the rows and a visual r replaces the characters, each as one edit", async () => {
  const s = setup("a\nb\nc", 0);
  await type(s, "V", "j", "J");
  assert.equal(s.box.value, "a b\nc");
  assert.equal(s.log.length, 1);
  const r = setup("a😀b", 0);
  await type(r, "v", "l", "l", "r", "x");
  assert.equal(r.box.value, "xxx");
  assert.equal(r.log.length, 1);
});

test("a yank or delete in a password sends no register write", async () => {
  const s = setup("secret word", 0, { secret: true });
  await type(s, "y", "w");
  await type(s, "d", "w");
  await type(s, "x");
  await type(s, "v", "e", "y");
  await type(s, "v", "e", "d");
  assert.deepEqual(s.written.flat(), []);
  assert.deepEqual(s.reads, []);
});

test("the caret follows the text of a put in a single-line input that drops the line breaks", async () => {
  const s = setup("x", 0);
  s.box.localName = "input";
  s.store.set('"', { text: "ab", linewise: true });
  await s.session.run(["p"], undefined, undefined);
  assert.equal(s.box.value, "xab");
  assert.equal(s.box.selectionStart, 1);
});

test("an insert that ends without Escape leaves no text of the one before for .", async () => {
  const s = setup("aa bb cc", 0);
  await type(s, "c", "w");
  typing(s.box, "foo");
  escape_insert(s);
  await type(s, "w");
  await type(s, "c", "w");
  typing(s.box, "bar");
  s.session.exit("normal");
  s.session.start();
  s.box.setSelectionRange(0, 0);
  await s.session.run(["."], undefined, undefined);
  assert.equal(s.box.value.includes("foo"), false);
});

test("R lands one insertText per key and reports the replace part until Escape", async () => {
  const s = setup("abcdef", 0);
  await s.session.run(["R"], undefined, undefined);
  assert.equal(s.parts.at(-1), "vim_replace");
  await type(s, "x", "y", "z");
  assert.equal(s.box.value, "xyzdef");
  assert.deepEqual(s.log, ['insertText "x" @0-1', 'insertText "y" @1-2', 'insertText "z" @2-3']);
  assert.equal(s.box.outside_writes, 0);
  await type(s, "<Backspace>");
  assert.equal(s.box.value, "xycdef");
  await type(s, "<Escape>");
  assert.equal(s.parts.at(-1), undefined);
  assert.equal(s.box.selectionStart, 1);
  assert.deepEqual(s.modes, [], "Replace is part of vim mode, so the mode never leaves it");
});

test("u undoes the whole Replace run, the count repeat included, and the redo puts it back", async () => {
  const s = setup("abcdefgh", 0);
  await s.session.run(["R"], undefined, 3);
  await type(s, "x", "y", "<Escape>");
  assert.equal(s.box.value, "xyxyxygh");
  await s.session.run(["u"], undefined, undefined);
  assert.equal(s.box.value, "abcdefgh");
  await s.session.run(["<C-r>"], undefined, undefined);
  assert.equal(s.box.value, "xyxyxygh");
});

test("u after a Replace run and a plain edit takes the edit first, then the run", async () => {
  const s = setup("abcdef", 0);
  await s.session.run(["R"], undefined, undefined);
  await type(s, "x", "y", "<Escape>");
  await s.session.run(["x"], undefined, undefined);
  assert.equal(s.box.value, "xcdef");
  await s.session.run(["u"], undefined, undefined);
  assert.equal(s.box.value, "xycdef");
  await s.session.run(["u"], undefined, undefined);
  assert.equal(s.box.value, "abcdef");
});

test("an arrow ends the run: u takes back the text typed after it, then the text before it", async () => {
  const s = setup("abcdef", 0);
  await s.session.run(["R"], undefined, undefined);
  await type(s, "x", "y", "<ArrowLeft>", "z", "<Escape>");
  assert.equal(s.box.value, "xzcdef");
  await s.session.run(["u"], undefined, undefined);
  assert.equal(s.box.value, "xycdef");
  await s.session.run(["u"], undefined, undefined);
  assert.equal(s.box.value, "abcdef");
});

test("a field that changed under Replace (a paste) starts a new run, so Backspace only moves", async () => {
  const s = setup("abcdef", 0);
  await s.session.run(["R"], undefined, undefined);
  await type(s, "x", "y");
  s.box.value = "xyPASTEcdef";
  s.box.setSelectionRange(7, 7);
  await type(s, "<Backspace>");
  assert.equal(s.box.value, "xyPASTEcdef");
  assert.equal(s.box.selectionStart, 6);
});

test("Enter in a single-line input types nothing in Replace", async () => {
  const s = setup("abc", 0);
  s.box.localName = "input";
  await s.session.run(["R"], undefined, undefined);
  await type(s, "x", "<Enter>", "y");
  assert.equal(s.box.value.replace(/[xy]/g, "").length, 1, "the line break is dropped, so y replaces nothing it should not");
  assert.equal(s.box.value.includes("\n"), false);
});

test("a Replace key that grows the text past the maxlength lands nothing and toasts, and an overwrite still fits", async () => {
  const s = setup("ab", 0);
  s.box.maxLength = 2;
  await s.session.run(["R"], undefined, undefined);
  await type(s, "x", "y");
  assert.equal(s.box.value, "xy");
  await type(s, "z");
  assert.equal(s.box.value, "xy");
  assert.deepEqual(s.toasts, ["The field is full"]);
});

test("a read-only box and a page that cancels the edit leave Replace with a message", async () => {
  const locked = setup("abc", 0);
  locked.box.readOnly = true;
  await locked.session.run(["R"], undefined, undefined);
  const outcome = (await locked.session.run(["x"], undefined, undefined)) as { ok: boolean; message: string };
  assert.match(outcome.message, /read-only/);
  assert.equal(locked.box.value, "abc");
  const refused = setup("abc", 0, { page: { cancel_input: true } });
  await refused.session.run(["R"], undefined, undefined);
  await type(refused, "x");
  assert.equal(refused.box.value, "abc");
  assert.equal(refused.parts.at(-1), undefined, "the session left Replace");
});

// A native paste: the page's own edit, which the session does not make, with its step on the page's undo stack.
const paste = (s: Setup, text: string) => {
  s.box.undo_stack.push(s.box.snapshot());
  typing(s.box, text);
};

test("u after a paste that followed a Replace run takes back the paste only", async () => {
  const s = setup("abcdefgh", 0);
  await s.session.run(["R"], undefined, undefined);
  await type(s, "x", "y", "<Escape>");
  paste(s, "PASTE");
  await s.session.run(["u"], undefined, undefined);
  assert.equal(s.box.value, "xycdefgh");
});

test("a paste inside Replace starts a new undo group, so u takes back the text typed after it", async () => {
  const s = setup("abcdefgh", 0);
  await s.session.run(["x"], undefined, undefined);
  await s.session.run(["R"], undefined, undefined);
  await type(s, "1", "2");
  paste(s, "PP");
  await type(s, "3", "<Escape>");
  await s.session.run(["u"], undefined, undefined);
  assert.equal(s.box.value, "12PPdefgh");
});

test("a Replace run after a refused edit is a group of its own", async () => {
  const s = setup("abcdefgh", 0);
  await s.session.run(["x"], undefined, undefined);
  await s.session.run(["R"], undefined, undefined);
  await type(s, "1", "2");
  s.box.page.cancel_input = true;
  await type(s, "3");
  s.box.page.cancel_input = false;
  await s.session.run(["R"], undefined, undefined);
  await type(s, "4", "<Escape>");
  const after_run = s.box.value;
  await s.session.run(["u"], undefined, undefined);
  assert.equal(after_run.includes("4"), true);
  assert.match(s.box.value, /^12/, "the first run stays");
  assert.equal(s.box.value.includes("4"), false, "the second run is undone");
});

test("p typed in Replace is a character and reads no register", async () => {
  const s = setup("abc", 0);
  await s.session.run(["R"], undefined, undefined);
  await type(s, "p", "P");
  assert.equal(s.box.value, "pPc");
  assert.deepEqual(s.reads, []);
});

test("<C-h> after an operator goes to the page and keeps the operator", async () => {
  const s = setup("abc", 0);
  await type(s, "d");
  assert.equal(s.session.on_token("<C-h>"), "pass");
});

test("a focus loss keeps the undo groups of a box that is not a password", async () => {
  const s = setup("abcdefgh", 0);
  await s.session.run(["R"], undefined, undefined);
  await type(s, "x", "y", "z", "<Escape>");
  s.session.focus_left_();
  await s.session.run(["u"], undefined, undefined);
  assert.equal(s.box.value, "abcdefgh");
});

test("an insert that changed no text keeps the undo groups of the run before it", async () => {
  const s = setup("abcdefgh", 0);
  await s.session.run(["R"], undefined, undefined);
  await type(s, "x", "y", "<Escape>");
  await s.session.run(["i"], undefined, undefined);
  escape_insert(s);
  await s.session.run(["u"], undefined, undefined);
  assert.equal(s.box.value, "abcdefgh");
});

test("text typed in an insert after a run is a group of its own, and the run keeps its group", async () => {
  const s = setup("abcdefgh", 0);
  await s.session.run(["R"], undefined, undefined);
  await type(s, "x", "y", "<Escape>");
  await s.session.run(["a"], undefined, undefined);
  paste(s, "Q");
  escape_insert(s);
  await s.session.run(["u"], undefined, undefined);
  assert.equal(s.box.value, "xycdefgh");
  await s.session.run(["u"], undefined, undefined);
  assert.equal(s.box.value, "abcdefgh");
});

test("text typed in an insert where the caret moved splits it, so u takes one step as in Vim", async () => {
  const s = setup("abcdefgh", 0);
  await s.session.run(["R"], undefined, undefined);
  await type(s, "x", "y", "<Escape>");
  await s.session.run(["a"], undefined, undefined);
  paste(s, "Q");
  s.session.caret_key_({ key: "Home" } as KeyboardEvent);
  s.box.setSelectionRange(0, 0);
  paste(s, "W");
  escape_insert(s);
  await s.session.run(["u"], undefined, undefined);
  assert.equal(s.box.value, "xyQcdefgh");
  await s.session.run(["u"], undefined, undefined);
  assert.equal(s.box.value, "xycdefgh", "the run lost its group, so u takes one step");
});

test("a blur that ends the mode keeps the undo groups, and the return to the mode still undoes the whole run", async () => {
  const s = setup("abcdefgh", 0);
  await s.session.run(["R"], undefined, undefined);
  await type(s, "x", "y", "z", "<Escape>");
  s.session.exit("normal");
  s.session.start();
  await s.session.run(["u"], undefined, undefined);
  assert.equal(s.box.value, "abcdefgh");
});

test("an undo that the page cancels leaves the group, so the next u still takes the whole run", async () => {
  const s = setup("abcdefgh", 0);
  await s.session.run(["R"], undefined, undefined);
  await type(s, "x", "y", "<Escape>");
  s.box.page.cancel_input = true;
  const outcome = (await s.session.run(["u"], undefined, undefined)) as { ok: boolean };
  assert.equal(outcome.ok, false);
  s.box.page.cancel_input = false;
  await s.session.run(["u"], undefined, undefined);
  assert.equal(s.box.value, "abcdefgh");
});

test("a Replace key that the maxlength refuses leaves the run as it was: Backspace restores and . repeats only what landed", async () => {
  const s = setup("abc", 2);
  s.box.maxLength = 4;
  await s.session.run(["R"], undefined, undefined);
  await type(s, "x", "y", "z");
  assert.equal(s.box.value, "abxy");
  assert.equal(s.parts.at(-1), "vim_replace", "Replace stays on");
  await type(s, "<Backspace>", "<Backspace>");
  assert.equal(s.box.value, "abc");
  await type(s, "x", "y", "z", "<Escape>");
  assert.equal(s.box.value, "abxy");
  s.box.setSelectionRange(0, 0);
  await s.session.run(["."], undefined, undefined);
  assert.equal(s.box.value, "xyxy", "the refused z is not typed again");
});

test("a read-only box leaves the Replace run as it was", async () => {
  const s = setup("abc", 0);
  await s.session.run(["R"], undefined, undefined);
  await type(s, "x");
  s.box.readOnly = true;
  await type(s, "y");
  s.box.readOnly = false;
  assert.equal(s.box.value, "xbc");
  await type(s, "<Backspace>");
  assert.equal(s.box.value, "abc");
  assert.equal(s.parts.at(-1), "vim_replace");
});

test("a refused key inside a Replace run keeps the run one undo group", async () => {
  const s = setup("abc", 0);
  s.box.maxLength = 3;
  await s.session.run(["R"], undefined, undefined);
  await type(s, "x", "y", "z", "w", "<Backspace>", "<Escape>");
  assert.equal(s.box.value, "xyc");
  await s.session.run(["u"], undefined, undefined);
  assert.equal(s.box.value, "abc");
});

// Native typing in the insert of a session, with its own step on the page's undo stack, as Firefox merges typing into one step.
const typed_step = paste;

test("Escape at the end of an insert sets the caret and scrolls to it, also where the caret stays at the start of a row", async () => {
  for (const [typed, caret] of [["", 4], ["ab", 5]] as const) {
    const s = setup("one", 0);
    const seen: string[] = [];
    await type(s, "o");
    if (typed) typed_step(s, typed);
    const set_selection = s.box.setSelectionRange.bind(s.box);
    Object.assign(s.box, { setSelectionRange: (start: number, end: number) => (seen.push(`caret ${start}`), set_selection(start, end)), reveal_: (index: number) => void seen.push(`reveal ${index}`) });
    escape_insert(s);
    assert.deepEqual(seen, [`caret ${caret}`, `reveal ${caret}`]);
  }
});

test("cw foo<Esc> is one u, and <C-r> puts it back in one step", async () => {
  const s = setup("one two", 0);
  await type(s, "c", "w");
  typed_step(s, "foo");
  escape_insert(s);
  assert.equal(s.box.value, "foo two");
  assert.equal(s.box.undo_stack.length, 2, "the delete and the typing are two steps of the page");
  await s.session.run(["u"], undefined, undefined);
  assert.equal(s.box.value, "one two");
  await s.session.run(["<C-r>"], undefined, undefined);
  assert.equal(s.box.value, "foo two");
});

test("o, s, S, A and . after cw are each one u", async () => {
  for (const keys of [["o"], ["s"], ["S"], ["A"], ["I"], ["O"]]) {
    const s = setup("ab cd\nef", 1);
    await s.session.run(keys, undefined, undefined);
    typed_step(s, "XY");
    escape_insert(s);
    await s.session.run(["u"], undefined, undefined);
    assert.equal(s.box.value, "ab cd\nef", keys.join(""));
  }
  const s = setup("ab cd ef", 0);
  await type(s, "c", "w");
  typed_step(s, "X");
  escape_insert(s);
  await type(s, "w");
  await s.session.run(["."], undefined, undefined);
  assert.equal(s.box.value, "X X ef");
  await s.session.run(["u"], undefined, undefined);
  assert.equal(s.box.value, "X cd ef", "the replay is one group");
});

test("a count before i is one u with the repeat it types", async () => {
  const s = setup("ab", 0);
  await s.session.run(["i"], undefined, 3);
  typed_step(s, "x");
  escape_insert(s);
  assert.equal(s.box.value, "xxxab");
  await s.session.run(["u"], undefined, undefined);
  assert.equal(s.box.value, "ab");
});

test("block c, I and A are each one u, the copy into the other rows included", async () => {
  for (const [keys, typed, after] of [
    [["c"], "XY", "aXYc\naXYc\nabc"],
    [["I"], "XY", "aXYbc\naXYbc\nabc"],
    [["A"], "XY", "abXYc\nabXYc\nabc"],
  ] as const) {
    const s = setup("abc\nabc\nabc", 1, { block: true });
    await type(s, "<C-v>", "j", ...keys);
    typed_step(s, typed);
    escape_insert(s);
    assert.equal(s.box.value, after, keys[0]);
    await s.session.run(["u"], undefined, undefined);
    assert.equal(s.box.value, "abc\nabc\nabc", keys[0]);
    await s.session.run(["<C-r>"], undefined, undefined);
    assert.equal(s.box.value, after, `${keys[0]} redo`);
  }
});

test("redo after a partial undo puts back the groups in order", async () => {
  const s = setup("one two three", 0);
  await type(s, "c", "w");
  typed_step(s, "A");
  escape_insert(s);
  await type(s, "w", "c", "w");
  typed_step(s, "B");
  escape_insert(s);
  await type(s, "w", "x");
  assert.equal(s.box.value, "A B hree");
  await s.session.run(["u"], undefined, 2);
  assert.equal(s.box.value, "A two three");
  await s.session.run(["<C-r>"], undefined, undefined);
  assert.equal(s.box.value, "A B three");
  await s.session.run(["u"], undefined, undefined);
  await s.session.run(["u"], undefined, undefined);
  assert.equal(s.box.value, "one two three");
  await s.session.run(["<C-r>"], undefined, 3);
  assert.equal(s.box.value, "A B hree");
});

test("a password keeps no text for its groups, so u after cw takes one page step", async () => {
  const s = setup("one two", 0, { secret: true });
  await type(s, "c", "w");
  typed_step(s, "foo");
  escape_insert(s);
  await s.session.run(["u"], undefined, undefined);
  assert.equal(s.box.value, " two");
});

// An editor that merged the group's first edit into the typing before it, as ProseMirror does within 500 ms: the step of the edit is gone, so no undo lands on the text before the group.
const merge_last_two = (s: Setup) => void s.box.undo_stack.splice(-1, 1);

test("an editor that merged the edit into older typing: u walks back to the group's end and takes one step, so older text stays", async () => {
  const s = setup("abcd", 0);
  paste(s, "1");
  paste(s, "2");
  await type(s, "x");
  assert.equal(s.box.value, "12bcd");
  merge_last_two(s);
  s.log.length = 0;
  await s.session.run(["u"], undefined, undefined);
  assert.equal(s.box.value, "1abcd", "the older 1 stays");
  assert.deepEqual(s.log.map((entry) => entry.split(" ")[0]), ["undo", "undo", "undo", "redo", "redo", "undo"]);
  await s.session.run(["<C-r>"], undefined, undefined);
  assert.equal(s.box.value, "12bcd");
});

test("a merged x in a box with a long history walks at most the steps its group can take, and then comes back", async () => {
  const s = setup("a", 0);
  for (let at = 0; at < 200; at++) paste(s, "z\n");
  await type(s, "x");
  merge_last_two(s);
  s.log.length = 0;
  await s.session.run(["u"], undefined, undefined);
  const kinds = s.log.map((entry) => entry.split(" ")[0]);
  // The delete may make 3 entries, and 9 more: 12 steps of the walk, then the single step.
  assert.equal(kinds.filter((kind) => kind === "undo").length, 12 + 1);
  assert.equal(kinds.filter((kind) => kind === "redo").length, 12);
  assert.equal(s.box.value, "z\n".repeat(199) + "a");
});

// The page's editing command as a rich box lands it: a text over rows with the same row count is one command, so one undo entry, per changed row, last row first.
const rowwise = (s: Setup): Exec => {
  const exec = make_exec(s.box, s.log);
  return (command, text) => {
    const start = s.box.selectionStart!;
    let end = s.box.selectionEnd!;
    const was = s.box.value.slice(start, end).split("\n");
    const now = (text ?? "").split("\n");
    if ((command !== "insertText" && command !== "delete") || was.length === 1 || was.length !== now.length) return exec(command, text);
    for (let row = was.length - 1; row >= 0; row--) {
      const from = end - was[row]!.length;
      s.box.setSelectionRange(from, end);
      if (was[row] !== now[row]) exec(now[row] ? "insertText" : "delete", now[row]);
      end = from - 1;
    }
    return true;
  };
};

test("a block c over 9 rows in a box that makes one undo entry per row is one u", async () => {
  const rows = Array.from({ length: 9 }, () => "abc");
  const s = setup(rows.join("\n"), 1, { block: true });
  const session = create_session({ ...s.deps, exec: rowwise(s) });
  session.start();
  for (const key of ["<C-v>", "j", "j", "j", "j", "j", "j", "j", "j", "c"]) if (session.on_token(key) === "pass") await session.run([key], undefined, undefined);
  paste(s, "XY");
  session.start(true);
  assert.equal(s.box.value, Array.from({ length: 9 }, () => "aXYc").join("\n"));
  assert.equal(s.box.undo_stack.length, 18, "9 row deletes, the typing and 8 row copies");
  await session.run(["u"], undefined, undefined);
  assert.equal(s.box.value, rows.join("\n"));
});

test("Backspace past the start of the insert keeps the command one group", async () => {
  const s = setup("ab cd", 3);
  await type(s, "c", "w");
  assert.equal(s.box.value, "ab ");
  // Two native Backspaces, each its own step of the page's undo.
  for (let at = 0; at < 2; at++) {
    s.box.undo_stack.push(s.box.snapshot());
    (s.box as unknown as { text: string }).text = s.box.value.slice(0, -1);
    s.box.setSelectionRange(s.box.value.length, s.box.value.length);
  }
  escape_insert(s);
  assert.equal(s.box.value, "a");
  await s.session.run(["u"], undefined, undefined);
  assert.equal(s.box.value, "ab cd");
});

test("an undo step that changes nothing ends the walk, and takes no step after it", async () => {
  const s = setup("abc", 0);
  const exec = s.deps.exec!;
  let undos = 0;
  // The page answers every undo and changes nothing, as an editor that takes the key with nothing to walk.
  const session = create_session({ ...s.deps, exec: (command, text) => (command === "undo" ? (undos++, true) : exec(command, text)) });
  session.start();
  await session.run(["x"], undefined, undefined);
  await session.run(["u"], undefined, undefined);
  assert.equal(undos, 1, "one step of the walk and nothing more");
  assert.equal(s.box.value, "bc");
});

test("an entry with no text in it (a bold) after a command takes one u, and the next u takes the command", async () => {
  const s = setup("abc", 0);
  await type(s, "x");
  // The page's own entry that changes only the markup: its undo leaves the text as it is.
  s.box.undo_stack.push(s.box.snapshot());
  await s.session.run(["u"], undefined, undefined);
  assert.equal(s.box.value, "bc", "the command stays");
  await s.session.run(["u"], undefined, undefined);
  assert.equal(s.box.value, "abc");
});

test("typing with pauses makes an entry per burst, and the walk takes them all as one u", async () => {
  const s = setup("one two", 0);
  await type(s, "c", "w");
  for (const burst of ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k", "l"]) {
    s.session.count_input_();
    typed_step(s, burst);
  }
  escape_insert(s);
  assert.equal(s.box.value, "abcdefghijkl two");
  await s.session.run(["u"], undefined, undefined);
  assert.equal(s.box.value, "one two");
});

test("Ctrl+A or Cmd+A in the insert splits it as a caret key does", async () => {
  for (const shortcut of [{ ctrlKey: true }, { metaKey: true }]) {
    const s = setup("ab", 2);
    await s.session.run(["a"], undefined, undefined);
    typed_step(s, "x");
    s.session.caret_key_({ key: "a", ...shortcut } as unknown as KeyboardEvent);
    s.box.setSelectionRange(3, 3);
    typed_step(s, "y");
    escape_insert(s);
    await s.session.run(["u"], undefined, undefined);
    assert.equal(s.box.value, "abx");
  }
});

test("a walk to a text needs its cap", () => {
  const box = box_with("ab", 0);
  // @ts-expect-error A text goal with no cap would walk no step at all.
  walk_history(box, "undo", "a", make_exec(box, []));
  assert.ok(true);
});

// A page's own write of the value, which clears the undo and the redo of the field.
const page_writes = (box: FakeBox, text: string): void => {
  box.undo_stack.length = box.redo_stack.length = 0;
  (box as unknown as { text: string }).text = text;
  box.setSelectionRange(text.length, text.length);
};
const press = async (s: Setup, key: string) => (await s.session.run([key], undefined, undefined)) as { ok: boolean; message?: string };
// The field after `first` was typed and `second` added with `A`, which Firefox joins into one undo step. So the walk to `first` passes it and meets the empty field.
async function appended(first: string, second: string, page: Page, options: { secret?: boolean } = {}): Promise<Setup> {
  const s = setup("", 0, { page, ...options });
  paste(s, first);
  await type(s, "A");
  typed_step(s, second);
  escape_insert(s);
  merge_last_two(s);
  s.log.length = 0;
  return s;
}
const typed_in = (s: Setup) => s.log.filter((entry) => /^(insertText|delete)/.test(entry));
const fills_empty: Page = { on_history: (box) => box.value === "" && page_writes(box, "0") };

test("a page whose redo fails after the walk went too far: u types the earlier text in, and u and redo stop there", async () => {
  const s = setup("abcd", 0, { page: { no_redo: true } });
  paste(s, "1");
  paste(s, "2");
  await type(s, "x");
  merge_last_two(s);
  assert.equal((await press(s, "u")).ok, true);
  assert.equal(s.box.value, "12abcd");
  assert.equal(s.box.selectionStart, 0);
  assert.equal((await press(s, "u")).message, "Nothing to undo");
  assert.equal((await press(s, "<C-r>")).message, "Nothing to redo");
  assert.equal(s.box.value, "12abcd");
  assert.equal(s.box.outside_writes, 0);
});

test("a page that fills the empty field during the undo does not lose the text, also after new edits and a new start of the mode", async () => {
  const s = await appended("12", "34", fills_empty);
  assert.equal(s.box.value, "1234");
  assert.equal((await press(s, "u")).ok, true);
  assert.equal(s.box.value, "12");
  assert.equal((await press(s, "u")).message, "Nothing to undo");
  await type(s, "x");
  assert.equal((await press(s, "u")).ok, true);
  assert.equal(s.box.value, "12", "the new edit is one u");
  assert.equal((await press(s, "u")).message, "Nothing to undo");
  assert.equal((await press(s, "<C-r>")).ok, true);
  assert.notEqual(s.box.value, "12", "the new edit comes back");
  await press(s, "u");
  s.session.focus_left_();
  s.session.exit("normal");
  s.session.start();
  assert.equal((await press(s, "u")).message, "Nothing to undo", "the groups are gone, and the text stays");
  assert.equal(s.box.value, "12");
});

test("a count of u stops at the text it typed in", async () => {
  const s = await appended("12", "34", fills_empty);
  await s.session.run(["u"], undefined, 5);
  assert.equal(s.box.value, "12");
});

test("a field that loses the focus or is replaced at the last step of the walk gets no text, and neither does the one after it", async () => {
  for (const replaced of [false, true]) {
    const other = box_with("other", 0);
    const s: Setup = await appended("12", "34", {
      on_history: (box) => {
        page_writes(box, "0");
        box.isConnected = !replaced;
        s.focus.element = other;
      },
    });
    const outcome = await press(s, "u");
    assert.equal(outcome.ok, false);
    assert.match(outcome.message!, /focus left/);
    assert.deepEqual(typed_in(s), []);
    assert.equal(other.value, "other");
  }
});

// The redo that fails moves the focus, so the walk makes no later step that could see the move.
test("the focus is looked at once more after the walk, before any text is typed", async () => {
  const s = await appended("12", "34", {});
  const other = box_with("other", 0);
  const session = create_session({
    ...s.deps,
    exec: (command, text) => {
      if (command !== "redo") return s.deps.exec!(command, text);
      s.focus.element = other;
      return false;
    },
  });
  session.start();
  await session.run(["x"], undefined, undefined);
  merge_last_two(s);
  s.log.length = 0;
  const outcome = (await session.run(["u"], undefined, undefined)) as { ok: boolean; message: string };
  assert.match(outcome.message, /focus left/);
  assert.deepEqual(typed_in(s), []);
  assert.equal(other.value, "other");
});

test("a page that formats the text again keeps its own form, with one try and a toast, and the next u does not lose it", async () => {
  const format = (box: FakeBox): void => {
    const text = box.value.replace(/\D/g, "").replace(/\B(?=(\d{3})+$)/g, ",");
    if (text !== box.value) page_writes(box, text);
  };
  const s = setup("1234", 0, { page: { on_input: format, on_history: format } });
  await type(s, "x");
  assert.equal(s.box.value, "234");
  s.log.length = 0;
  assert.match((await press(s, "u")).message!, /could not return/);
  assert.equal(s.box.value, "1,234");
  assert.equal(typed_in(s).length, 1);
  assert.equal((await press(s, "u")).message, "Nothing to undo");
  assert.equal(s.box.value, "1,234");
});

test("a page that fills the field again while the text is typed in gets the text from before the key once, and the toast says that the text changed", async () => {
  const s = await appended("12", "34", fills_empty);
  s.box.page = { ...fills_empty, on_input: (box) => page_writes(box, "0") };
  const outcome = await press(s, "u");
  assert.equal(outcome.ok, false);
  assert.match(outcome.message!, /could not return, and the text changed$/);
  assert.deepEqual(typed_in(s), ['insertText "12" @0-1', 'insertText "1234" @0-1']);
  assert.equal(s.box.value, "0");
});

test("a page that cancels the text typed in is told of by the toast", async () => {
  const s: Setup = await appended("12", "34", { on_history: (box) => (page_writes(box, "0"), (box.page = { cancel_input: true })) });
  assert.match((await press(s, "u")).message!, /could not return/);
  assert.equal(s.box.value, "0");
});

test("a password gets no text typed in, and a rich box the text from before the key alone", async () => {
  const secret = await appended("12", "34", fills_empty, { secret: true });
  await press(secret, "u");
  assert.deepEqual(typed_in(secret), []);
  assert.equal(secret.box.value, "0");
  const rich = await appended("12", "34", fills_empty);
  Object.assign(rich.box, { rich_: true });
  assert.match((await press(rich, "u")).message!, /could not return$/);
  assert.deepEqual(typed_in(rich), ['insertText "1234" @0-1']);
  // A text field whose page turned it into a password after the edit keeps no text to walk to, so `u` is one step of the page.
  const turned = await appended("12", "34", fills_empty);
  turned.deps.is_secret_ = () => true;
  turned.log.length = 0;
  await press(turned, "u");
  assert.equal(turned.log.length, 1);
  assert.deepEqual(typed_in(turned), []);
});

test("a field that the page turns into a password during the walk gets no text typed in", async () => {
  let is_password = false;
  const s = await appended("12", "34", { on_history: (box) => box.value === "" && ((is_password = true), page_writes(box, "0")) });
  s.deps.is_secret_ = () => is_password;
  assert.match((await press(s, "u")).message!, /could not return/);
  assert.equal(is_password, true);
  assert.deepEqual(typed_in(s), []);
  assert.equal(s.box.value, "0");
});

// A page that writes its own text whenever the field is empty.
const refills: Page = { on_input: (box) => box.value === "" && page_writes(box, "0"), on_history: (box) => box.value === "" && page_writes(box, "0") };
const redo_and_undo_change_nothing = async (s: Setup, text: string) => {
  assert.equal((await press(s, "<C-r>")).message, "Nothing to redo");
  assert.equal(s.box.value, text);
  assert.equal((await press(s, "u")).message, "Nothing to undo");
  assert.equal(s.box.value, text);
};

test("u in a field that refuses the earlier, empty text puts the typed text back, and neither redo nor another u takes it", async () => {
  const s = setup("", 0, { page: refills });
  await type(s, "i");
  typed_step(s, "Order");
  escape_insert(s);
  assert.match((await press(s, "u")).message!, /could not return$/);
  assert.equal(s.box.value, "Order");
  await redo_and_undo_change_nothing(s, "Order");
});

test("u of a Replace run in a field that refuses the text from before it puts the run back, also with a count", async () => {
  for (const [after_run, count, kept] of [[[], undefined, "abc"], [["x"], 3, "ab"]] as const) {
    const s = setup("", 0, { page: refills });
    await type(s, "R", "a", "b", "c", "<Escape>", ...after_run);
    const outcome = (await s.session.run(["u"], undefined, count)) as { message?: string };
    assert.match(outcome.message!, /could not return$/);
    assert.equal(s.box.value, kept);
    await redo_and_undo_change_nothing(s, kept);
  }
});

test("a rich box that shows the wanted text, or the page's form of it, after a failed walk is left alone", async () => {
  for (const [shown, message] of [["12", undefined], ["1 2", /could not return$/]] as const) {
    // The page writes at the way back, after the walk passed the wanted text.
    const s = await appended("12", "34", { on_history: (box) => box.value !== "" && page_writes(box, shown) });
    Object.assign(s.box, { rich_: true });
    const outcome = await press(s, "u");
    if (message) assert.match(outcome.message!, message);
    else assert.equal(outcome.ok, true);
    assert.deepEqual(typed_in(s), []);
    assert.equal(s.box.value, shown);
  }
});

test("a page that dropped a character of the wanted text shows no form of it, so the text from before the key goes back", async () => {
  for (const [wanted, shown] of [["-1.5", "15"], ["a, b\n\n- c", "abc"], ["ok \u{1f600}\u{1f601}", "ok"], ["12", "1 2 and more"], ["\n", "\n0"]] as const) {
    const s = await appended(wanted, "xyz", { on_history: (box) => box.value === "" && page_writes(box, shown) });
    Object.assign(s.box, { rich_: true });
    assert.match((await press(s, "u")).message!, /could not return$/);
    assert.equal(s.box.value, `${wanted}xyz`);
  }
});

test("Ctrl+R after a put-back leaves the text in an editor that takes a redo with nothing to redo for an undo", async () => {
  for (const keys of [["i"], ["R", "O", "r"]]) {
    const s = setup("", 0, { page: refills });
    Object.assign(s.box, { rich_: true });
    const exec = s.deps.exec!;
    const session = create_session({ ...s.deps, exec: (command, text) => exec(command === "redo" && !s.box.redo_stack.length ? "undo" : command, text) });
    session.start();
    await session.run([keys[0]!], undefined, undefined);
    if (keys.length === 1) (typed_step(s, "Or"), session.start(true));
    else for (const key of [...keys.slice(1), "<Escape>"]) session.on_token(key);
    await session.run(["u"], undefined, undefined);
    assert.equal(s.box.value, "Or");
    assert.equal(((await session.run(["<C-r>"], undefined, undefined)) as { message?: string }).message, "Nothing to redo");
    assert.equal(s.box.value, "Or");
  }
});

test("a bold made after a Replace run takes one u, which answers ok, and the next u takes the run", async () => {
  const s = setup("hello", 0);
  await type(s, "R", "a", "b", "<Escape>");
  // The page's own entry that changes only the markup.
  s.box.undo_stack.push(s.box.snapshot());
  assert.equal((await press(s, "u")).ok, true);
  assert.equal(s.box.value, "abllo");
  assert.equal((await press(s, "u")).ok, true);
  assert.equal(s.box.value, "hello");
});

test("the session keeps the last 20 Replace runs, as it does with other commands", async () => {
  const s = setup("a".repeat(60), 0);
  for (let run = 0; run < 25; run++) await type(s, "R", "b", "<Escape>", "l");
  assert.equal(s.session.save().history!.places.length, 21);
});

test("u of a Replace run types nothing into a password, or where the focus left the field during the walk", async () => {
  const secret = setup("", 0, { page: refills, secret: true });
  await type(secret, "R", "a", "b", "<Escape>");
  secret.log.length = 0;
  await press(secret, "u");
  await press(secret, "u");
  assert.deepEqual(typed_in(secret), []);
  const s = setup("", 0, { page: refills });
  const other = box_with("other", 0);
  await type(s, "R", "a", "b", "<Escape>");
  s.box.page = { on_history: (box) => box.value === "" && (page_writes(box, "0"), (s.focus.element = other)) };
  s.log.length = 0;
  assert.match((await press(s, "u")).message!, /focus left/);
  assert.deepEqual(typed_in(s), []);
  assert.equal(other.value, "other");
});

// Drops the page's undo entry that shows `text`, as an editor does that makes one step of two keys.
const merge_entry = (s: Setup, text: string): void => {
  const at = s.box.undo_stack.findIndex((entry) => entry.value === text);
  assert.ok(at > 0);
  s.box.undo_stack.splice(at, 1);
};

test("u of a Replace run whose keys the editor joined stops at the text from before the run, and redo at its end", async () => {
  for (const cuts of [0, 1]) {
    const s = setup("one", 0);
    // The box tells its cuts where the history is the browser's own.
    Object.defineProperty(s.box, "landed_cuts_", { get: () => cuts, set: () => undefined });
    await type(s, "x", "R", "a", "<Enter>", "<Enter>", "b", "<Escape>");
    merge_entry(s, "a\ne");
    for (const _ of [1, 2]) {
      await press(s, "u");
      assert.equal(s.box.value, "ne", `cuts ${cuts}`);
      await press(s, "<C-r>");
      assert.equal(s.box.value, "a\n\nb", `cuts ${cuts}`);
    }
    await s.session.run(["u"], undefined, 2);
    assert.equal(s.box.value, "one");
    await s.session.run(["<C-r>"], undefined, 2);
    assert.equal(s.box.value, "a\n\nb");
  }
});

test("an editor that takes a redo with nothing to redo for an undo brings a Replace run back whole, and u undoes no bold before the run", async () => {
  const s = setup("one two", 0);
  const exec = s.deps.exec!;
  const session = create_session({ ...s.deps, exec: (command, text) => exec(command === "redo" && !s.box.redo_stack.length ? "undo" : command, text) });
  session.start();
  await session.run(["x"], undefined, undefined);
  // A bold: an entry that leaves the text as it is.
  s.box.undo_stack.push(s.box.snapshot());
  const entries_before_run = s.box.undo_stack.length;
  await session.run(["R"], undefined, undefined);
  for (const key of ["a", "b", "<Escape>"]) session.on_token(key);
  s.box.undo_stack.splice(entries_before_run + 1);
  for (const _ of [1, 2]) {
    await session.run(["u"], undefined, undefined);
    assert.equal(s.box.value, "ne two");
    assert.equal(s.box.undo_stack.length, entries_before_run, "the bold stays");
    await session.run(["<C-r>"], undefined, undefined);
    assert.equal(s.box.value, "ab two");
  }
});

// An editor that keeps a Replace run in one entry of its own history, after `x` and a bold. The run comes back to its first text once, so `u` looks for that text again past the entry.
async function run_after_bold(exec_of: (box: FakeBox, exec: Exec) => Exec = (_, exec) => exec) {
  const s = setup("one two", 0);
  const session = create_session({ ...s.deps, exec: exec_of(s.box, s.deps.exec!) });
  session.start();
  const press_key = (key: string) => session.run([key], undefined, undefined) as Promise<{ ok: boolean; message?: string }>;
  await press_key("x");
  s.box.undo_stack.push(s.box.snapshot());
  const entries_with_bold = s.box.undo_stack.length;
  await press_key("R");
  for (const key of ["b", "<Backspace>", "c", "d", "<Escape>"]) session.on_token(key);
  s.box.undo_stack.splice(entries_with_bold + 1);
  return { box: s.box, press_key, entries_with_bold };
}

test("u of a Replace run that came back to its first text keeps a bold made before it, and one Ctrl+R brings the run back", async () => {
  const { box, press_key, entries_with_bold } = await run_after_bold();
  for (const _ of [1, 2]) {
    assert.equal((await press_key("u")).ok, true);
    assert.deepEqual([box.value, box.undo_stack.length], ["ne two", entries_with_bold], "the bold stays");
    await press_key("<C-r>");
    assert.equal(box.value, "cd two");
  }
});

test("u of that run at the start of a history whose editor still takes the key leaves the run undone", async () => {
  const s = setup("one two", 0);
  const exec = s.deps.exec!;
  // The box of an editor that takes an undo key with nothing to undo (Quill) answers false.
  const session = create_session({ ...s.deps, exec: (command, text) => exec(command, text) });
  session.start();
  await session.run(["R"], undefined, undefined);
  for (const key of ["b", "<Backspace>", "c", "d", "<Escape>"]) session.on_token(key);
  s.box.undo_stack.splice(1);
  await session.run(["u"], undefined, undefined);
  assert.equal(s.box.value, "one two");
  await session.run(["<C-r>"], undefined, undefined);
  assert.equal(s.box.value, "cde two");
});

test("a page that writes while u takes its extra step back loses no typed text", async () => {
  let writes = true;
  const { box, press_key } = await run_after_bold((target, exec) => (command, text) => {
    const took = exec(command, text);
    if (command === "redo" && writes) {
      writes = false;
      page_writes(target, "0");
    }
    return took;
  });
  Object.assign(box, { rich_: true });
  assert.match((await press_key("u")).message!, /could not return$/);
  assert.equal(box.value, "cd two");
  assert.equal((await press_key("<C-r>")).message, "Nothing to redo");
  assert.equal(box.value, "cd two");
});

test("a Replace run that Backspace took back to its first text twice is one u, and the next u takes the command before it", async () => {
  const s = setup("hello", 0);
  await type(s, "x", "R", ..."abcdefgh", ...Array<string>(8).fill("<Backspace>"), "b", "<Backspace>", "<Escape>");
  assert.equal(s.box.value, "ello");
  await press(s, "u");
  assert.equal(s.box.value, "ello");
  await press(s, "u");
  assert.equal(s.box.value, "hello");
});

test("a step in the middle of a Replace run that changes no text does not end its u", async () => {
  const s = setup("hello", 0);
  Object.defineProperty(s.box, "landed_cuts_", { get: () => 2, set: () => undefined });
  await type(s, "R", "a", "b");
  // A blank typed again: a second step of the same key.
  s.box.undo_stack.push(s.box.snapshot());
  await type(s, "c", "<Escape>");
  await press(s, "u");
  assert.equal(s.box.value, "hello");
  await press(s, "<C-r>");
  assert.equal(s.box.value, "abclo");
});

test("a text the page did not take in leaves no stop, so a later u goes on from the same text", async () => {
  const s = await appended("12", "34", fills_empty);
  s.box.page = { ...fills_empty, on_input: (box) => page_writes(box, "0") };
  assert.equal((await press(s, "u")).ok, false);
  assert.equal(s.box.value, "0");
  // The page puts another text there, and the user types the refused one over it.
  s.box.page = {};
  page_writes(s.box, "7");
  s.box.setSelectionRange(0, 1);
  s.deps.exec!("insertText", "0");
  assert.equal((await press(s, "u")).ok, true);
  assert.equal(s.box.value, "7");
});

test("the text typed in holds no half of an emoji", async () => {
  // Both share their first half, 0xd83d.
  const s = await appended("a\u{1f600}", "b", { on_history: (box) => box.value === "" && page_writes(box, "a\u{1f601}") });
  assert.equal((await press(s, "u")).ok, true);
  assert.equal(s.box.value, "a\u{1f600}");
  assert.deepEqual(typed_in(s), ['insertText "\u{1f600}" @1-3']);
});

test("the edit between two texts covers what differs and keeps an emoji whole at both ends", () => {
  for (const [now, text, edit] of [
    ["0", "12", { start: 0, end: 1, insert: "12" }],
    ["one two", "one new two", { start: 4, end: 4, insert: "new " }],
    ["aa", "a", { start: 1, end: 2, insert: "" }],
    // The same first half, then the same second half.
    ["x\u{1f600}y", "x\u{1f601}y", { start: 1, end: 3, insert: "\u{1f601}" }],
    ["x\u{1f600}y", "x\u{1fa00}y", { start: 1, end: 3, insert: "\u{1fa00}" }],
  ] as const) {
    assert.deepEqual(edit_between(now, text), edit);
  }
});

test("a page script that rewrote the box during the insert: u never undoes past the group", async () => {
  const s = setup("abc def", 0);
  paste(s, "1");
  await type(s, "c", "w");
  typed_step(s, "X");
  // The script writes the value, which clears the page's undo stack in Firefox.
  s.box.undo_stack.length = 0;
  (s.box as unknown as { text: string }).text = "X defZ";
  escape_insert(s);
  const outcome = (await s.session.run(["u"], undefined, undefined)) as { ok: boolean };
  assert.equal(outcome.ok, false);
  assert.equal(s.box.value, "X defZ");
});

test("a focus that leaves during the insert (Tab, a click) closes its group as Escape does", async () => {
  const s = setup("one two", 0);
  await type(s, "c", "w");
  s.session.count_input_();
  typed_step(s, "foo");
  s.session.focus_left_();
  s.session.exit("normal");
  s.session.start();
  await s.session.run(["u"], undefined, undefined);
  assert.equal(s.box.value, "one two");
});

// The box of the walk, and another editor the page moves the focus to after the walk's first step.
const focus_moves_on_undo = (s: Setup) => {
  const other = box_with("other", 0);
  other.undo_stack.push({ value: "older", start: 0, end: 0 });
  const exec = make_exec(s.box, s.log);
  const session = create_session({
    ...s.deps,
    exec: (command, text) => {
      const answer = (s.focus.element ?? s.box) === s.box ? exec(command, text) : make_exec(other, s.log)(command, text);
      if (command === "undo") s.focus.element = other;
      return answer;
    },
  });
  session.start();
  return { other, session };
};

test("a focus that moves to another editor during the walk stops it there and touches that editor not at all", async () => {
  const s = setup("abcd", 0);
  paste(s, "1");
  paste(s, "2");
  const { other, session } = focus_moves_on_undo(s);
  await session.run(["x"], undefined, undefined);
  merge_last_two(s);
  const outcome = (await session.run(["u"], undefined, undefined)) as { ok: boolean; message: string };
  assert.equal(outcome.ok, false);
  assert.match(outcome.message, /focus left/);
  assert.equal(other.value, "other", "no undo, redo or caret in the other editor");
  assert.equal(other.undo_stack.length, 1);
  assert.equal(s.box.value, "1abcd", "the walk stopped after its first step");
});

test("a step that changes no text in the middle of a walk is taken back with the rest", async () => {
  const s = setup("abcd", 0);
  paste(s, "1");
  // An older entry that changes only the markup.
  s.box.undo_stack.push(s.box.snapshot());
  paste(s, "2");
  await type(s, "x");
  merge_last_two(s);
  const outcome = (await s.session.run(["u"], undefined, undefined)) as { ok: boolean };
  assert.equal(outcome.ok, true, "the walk came back to the group's end");
  assert.equal(s.box.value, "1abcd", "then one step");
  assert.equal(s.box.undo_stack.length, 2, "the markup entry is applied again");
});

// An editor that takes the undo and redo keys also at the end of its history, as Quill does, and changes nothing there.
const quill_session = (s: Setup) => {
  const exec = make_exec(s.box, s.log);
  const session = create_session({ ...s.deps, exec: (command, text) => exec(command, text) });
  session.start();
  return session;
};

test("in an editor that takes the key at the end of its history, the walk back stops at the group's end and redoes no newer command", async () => {
  const s = setup("abcd", 0);
  const session = quill_session(s);
  paste(s, "1");
  await session.run(["x"], undefined, undefined);
  merge_last_two(s);
  await session.run(["x"], undefined, undefined);
  assert.equal(s.box.value, "1cd");
  await session.run(["u"], undefined, undefined);
  assert.equal(s.box.value, "1bcd");
  const outcome = (await session.run(["u"], undefined, undefined)) as { ok: boolean };
  assert.equal(outcome.ok, true);
  assert.equal(s.box.value, "abcd", "back at the group's end, then one step");
});

test("u with nothing to undo in an editor that takes the key anyway says so", async () => {
  const s = setup("abc", 0);
  const outcome = (await quill_session(s).run(["u"], undefined, undefined)) as { ok: boolean; message: string };
  assert.equal(outcome.ok, false);
  assert.match(outcome.message, /Nothing to undo/);
});

test("a count of u with nothing to undo in an editor that takes the key anyway sends one key", async () => {
  const s = setup("abc", 0);
  const session = quill_session(s);
  await session.run(["u"], undefined, 5);
  assert.equal(s.log.filter((entry) => entry.startsWith("undo")).length, 1);
  await session.run(["<C-r>"], undefined, undefined);
  assert.equal(s.log.filter((entry) => entry.startsWith("redo")).length, 1, "no group was pushed for the redo to walk");
});

test("a password insert that the focus leaves keeps no text, though the field no longer reads as secret", async () => {
  const s = setup("one two", 0);
  // The check reads the focused field, so once the focus has left it says the password is no secret.
  let asked_after_focus_left = 0;
  const session = create_session({ ...s.deps, is_secret_: () => (s.focus.element === s.box ? true : (asked_after_focus_left++, false)) });
  session.start();
  for (const key of ["c", "w"]) if (session.on_token(key) === "pass") await session.run([key], undefined, undefined);
  typed_step(s, "foo");
  s.focus.element = box_with("other", 0);
  session.focus_left_();
  assert.equal(asked_after_focus_left, 0, "the group goes by the secret state of the insert's start");
  s.focus.element = s.box;
  session.exit("normal");
  session.start();
  await session.run(["u"], undefined, undefined);
  assert.equal(s.box.value, " two", "no text kept, so u is one page step");
});

test("a key asks whether the field is a password once, so a page that moves focus mid-edit keeps no text", async () => {
  const s = setup("one two", 0);
  // The page moves focus during the edit, so only the first answer of each key says password.
  let asked = 0;
  const session = create_session({ ...s.deps, is_secret_: () => asked++ === 0 });
  session.start();
  for (const key of ["c", "w"]) {
    asked = 0;
    if (session.on_token(key) === "pass") await session.run([key], undefined, undefined);
  }
  typed_step(s, "foo");
  session.start(true);
  asked = 0;
  await session.run(["u"], undefined, undefined);
  assert.equal(s.box.value, " two", "no text kept, so u is one page step");
});

test("an entry with no text in it as the first step of a walk is a done u, and the group stays", async () => {
  const s = setup("abc", 0);
  await type(s, "x");
  s.box.undo_stack.push(s.box.snapshot());
  const outcome = (await s.session.run(["u"], undefined, undefined)) as { ok: boolean };
  assert.equal(outcome.ok, true);
  await s.session.run(["u"], undefined, undefined);
  assert.equal(s.box.value, "abc");
});

test("a walk that went past the group over a text with fewer rows comes all the way back before its single step", async () => {
  const s = setup("a", 1);
  // Each older edit adds a row, so the text the walk ends on has far fewer rows than the one it began on.
  for (let at = 0; at < 20; at++) paste(s, "\nz");
  s.box.setSelectionRange(0, 0);
  await type(s, "x");
  merge_last_two(s);
  const after = s.box.value;
  const outcome = (await s.session.run(["u"], undefined, undefined)) as { ok: boolean };
  assert.equal(outcome.ok, true);
  assert.equal(s.box.value, "a" + "\nz".repeat(19), "only the merged entry is undone");
  await s.session.run(["<C-r>"], undefined, undefined);
  assert.equal(s.box.value, after);
});

test("after a walk that fell back to one step, each later u is one page step", async () => {
  const s = setup("abcdef", 0);
  await type(s, "x");
  await type(s, "x");
  await type(s, "x");
  assert.equal(s.box.value, "def");
  merge_last_two(s);
  await s.session.run(["u"], undefined, undefined);
  assert.equal(s.box.value, "bcdef");
  const outcome = (await s.session.run(["u"], undefined, undefined)) as { ok: boolean };
  assert.equal(outcome.ok, true);
  assert.equal(s.box.value, "abcdef");
});

test("a caret key or a click in the insert splits it even when the caret comes back to the end", async () => {
  for (const move of ["key", "click"]) {
    const s = setup("ab", 2);
    await s.session.run(["a"], undefined, undefined);
    typed_step(s, "x");
    if (move === "key") s.session.caret_key_({ key: "ArrowLeft" } as KeyboardEvent);
    else s.session.mouse_up_();
    typed_step(s, "y");
    escape_insert(s);
    assert.equal(s.box.value, "abxy");
    await s.session.run(["u"], undefined, undefined);
    assert.equal(s.box.value, "abx", move);
  }
  const typed = setup("ab", 2);
  await typed.session.run(["a"], undefined, undefined);
  typed.session.caret_key_({ key: "q" } as KeyboardEvent);
  typed_step(typed, "x");
  escape_insert(typed);
  await typed.session.run(["u"], undefined, undefined);
  assert.equal(typed.box.value, "ab", "a typed key moves no caret");
});

test("the session keeps the last 20 groups, and a u past them takes one page step", async () => {
  const s = setup("", 0);
  for (let at = 0; at < 25; at++) {
    await s.session.run(["a"], undefined, undefined);
    typed_step(s, "a");
    typed_step(s, "b");
    escape_insert(s);
  }
  assert.equal(s.box.value, "ab".repeat(25));
  await s.session.run(["u"], undefined, 20);
  assert.equal(s.box.value, "ab".repeat(5));
  await s.session.run(["u"], undefined, undefined);
  assert.equal(s.box.value, "ab".repeat(4) + "a", "no group left, so one page step");
});

test("Escape ends Replace when the box refuses its count expansion, and `.` repeats the run once", async () => {
  const s = setup("abc", 2);
  s.box.maxLength = 4;
  await s.session.run(["R"], undefined, 3);
  await type(s, "x", "<Escape>");
  assert.equal(s.parts.at(-1), undefined, "Replace is off");
  assert.equal(s.box.value, "abx");
  assert.equal(s.box.selectionStart, 2, "the caret rests on the last typed character");
  s.box.setSelectionRange(0, 0);
  await s.session.run(["."], undefined, undefined);
  assert.equal(s.box.value, "xbx", "the dropped expansion is not recorded");
  await s.session.run(["u"], undefined, undefined);
  await s.session.run(["u"], undefined, undefined);
  assert.equal(s.box.value, "abc");
});

test("v after a selection the mouse made keeps the selection in visual mode", async () => {
  for (const [from, to, direction] of [[2, 7, "forward"], [2, 7, "backward"]] as const) {
    const s = setup("hello world again", 0);
    s.box.setSelectionRange(from, to);
    s.box.selectionDirection = direction;
    s.session.mouse_up_();
    await s.session.run(["v"], undefined, undefined);
    assert.equal(s.box.selectionStart, from, direction);
    assert.equal(s.box.selectionEnd, to, direction);
    assert.equal(s.parts.at(-1), "vim_visual", direction);
  }
});

test("a selection the mouse makes inside visual mode replaces the visual range", async () => {
  const s = setup("hello world again", 0);
  await s.session.run(["v", "l", "l"], undefined, undefined);
  s.box.setSelectionRange(6, 11);
  s.session.mouse_up_();
  await s.session.run(["l"], undefined, undefined);
  assert.equal(s.box.selectionStart, 6);
  assert.equal(s.box.selectionEnd, 12);
});

test("a mouse press that leaves the drawn visual range alone adopts nothing, so line visual keeps its columns", async () => {
  const s = setup("hello world\nagain here", 3);
  await s.session.run(["V"], undefined, undefined);
  const [start, end] = [s.box.selectionStart, s.box.selectionEnd];
  s.session.mouse_up_();
  await s.session.run(["j"], undefined, undefined);
  assert.equal(s.box.selectionStart, start);
  assert.ok((s.box.selectionEnd ?? 0) > (end ?? 0));
});

test("a mouse drag over exactly the drawn range the other way round is a new selection", async () => {
  const s = setup("hello world again", 0);
  await s.session.run(["v", "l", "l"], undefined, undefined);
  const [start, end] = [s.box.selectionStart!, s.box.selectionEnd!];
  s.box.setSelectionRange(start, end);
  s.box.selectionDirection = "backward";
  s.session.mouse_up_();
  await s.session.run(["l"], undefined, undefined);
  assert.equal(s.box.selectionStart, start + 1, "the caret is on the start now, so l moves it in");
  assert.equal(s.box.selectionEnd, end);
});

test("v keeps the direction of a backward one-character mouse selection", async () => {
  const s = setup("hello world", 0);
  s.box.setSelectionRange(2, 3);
  s.box.selectionDirection = "backward";
  s.session.mouse_up_();
  await s.session.run(["v"], undefined, undefined);
  assert.equal(s.box.selectionStart, 2);
  assert.equal(s.box.selectionEnd, 3);
  assert.equal(s.box.selectionDirection, "backward");
});

test("a mouse selection drops the motion goal of the key before it, so v does not reach through a line break", async () => {
  const s = setup("abc\ndef", 0);
  await s.session.run(["$"], undefined, undefined);
  s.box.setSelectionRange(0, 3);
  s.session.mouse_up_();
  await s.session.run(["v"], undefined, undefined);
  assert.equal(s.box.selectionStart, 0);
  assert.equal(s.box.selectionEnd, 3);
});

test("a block I types in the first row, and the escape copies it into the other rows and rests the caret at the block's left column", async () => {
  const s = setup("abcdef\nab\nabcdefgh", 3, { block: true });
  await type(s, "<C-v>", "j", "j", "I");
  assert.ok(s.parts.includes("vim_visual_block"));
  paste(s, "XY");
  escape_insert(s);
  assert.equal(s.box.value, "abcXYdef\nab\nabcXYdefgh");
  assert.equal(s.box.selectionStart, 3);
  assert.equal(s.box.outside_writes, 0, "the copy is a landed edit, so the page's undo stays");
  await s.session.run(["u"], undefined, undefined);
  assert.equal(s.box.value, "abcdef\nab\nabcdefgh", "the typing and the copy are one undo step");
});

test("a block insert copies nothing after a line break, and the key is refused without block operations", async () => {
  const typed_break = setup("abc\nabc", 1, { block: true });
  await type(typed_break, "<C-v>", "j", "I");
  typing(typed_break.box, "X\nY");
  escape_insert(typed_break);
  assert.equal(typed_break.box.value, "aX\nYbc\nabc");
  const none = setup("abc\nabc", 1);
  await type(none, "<C-v>");
  assert.equal(none.parts.at(-1), undefined, "no block operations: the key is refused and the mode stays");
});

test("the block is drawn through the block operations with the ends and the caret's want, and . repeats a block A", async () => {
  const s = setup("abcd\nabcd\nabcd", 1, { block: true });
  await type(s, "<C-v>", "j", "l");
  assert.equal(s.draws.at(-1), "1 7");
  await type(s, "A");
  typing(s.box, "Z");
  escape_insert(s);
  assert.equal(s.box.value, "abcZd\nabcZd\nabcd");
  await type(s, "j");
  await s.session.run(["."], undefined, undefined);
  assert.equal(s.box.value, "abcZd\nabcZZd\nabcZd", "the block A again from the caret, over the next two rows");
});

test("the first block key loads the bundle and holds the keys, and a failed load leaves the mode", async () => {
  const loads: ((outcome: { ok: boolean; message?: string }) => void)[] = [];
  const s = setup("abc\nabc", 0, { block: true });
  s.deps.load_block_ = () => new Promise((resolve) => loads.push(resolve as never)) as never;
  const kept = s.session.run(["<C-v>"], undefined, undefined) as Promise<{ ok: boolean }>;
  assert.equal(s.holds.length, 1);
  assert.equal(s.parts.at(-1), undefined);
  loads[0]!({ ok: false, message: "could not load" });
  assert.equal((await kept).ok, false);
  assert.equal(s.parts.at(-1), undefined, "the mode stays as it was");
});

test("< and > in a visual mode load the block bundle and shift the rows with the indent setting, and r then < loads nothing", async () => {
  const s = setup("a\n b", 0, { block: true });
  let loads = 0;
  s.deps.load_block_ = () => (loads++, undefined);
  await type(s, "V", "j", ">");
  assert.equal(s.box.value, "    a\n     b");
  assert.equal(loads, 1);
  s.deps.indent = () => ({ width: 2, expand: false });
  await type(s, "V", "<");
  assert.equal(s.box.value, "  a\n     b");
  await type(s, "V", "r", "<");
  assert.equal(s.box.value, "<<<\n     b");
  assert.equal(loads, 2, "only the two shifts asked for the bundle");
});

test("a shift that waits for the bundle holds the keys, and a failed load leaves the mode", async () => {
  const loads: ((outcome: { ok: boolean; message?: string }) => void)[] = [];
  const s = setup("a\nb", 0, { block: true });
  await type(s, "V");
  s.deps.load_block_ = () => new Promise((resolve) => loads.push(resolve as never)) as never;
  const kept = s.session.on_token(">");
  assert.equal(kept, "handled");
  assert.equal(s.holds.length, 1);
  loads[0]!({ ok: false, message: "could not load" });
  await s.holds[0];
  assert.equal(s.box.value, "a\nb");
  assert.equal(s.parts.at(-1), "vim_visual_line", "the mode stays as it was");
  assert.equal(s.drops.length, 1);
});

test("a block load that finishes after the focus moved replays nothing and drops the held keys, as one that fails does", async () => {
  const loads: ((outcome: { ok: boolean; message?: string }) => void)[] = [];
  const s = setup("abc\nabc", 0, { block: true });
  s.deps.load_block_ = () => new Promise((resolve) => loads.push(resolve as never)) as never;
  const stale = s.session.run(["<C-v>"], undefined, undefined) as Promise<{ ok: boolean; cancelled?: boolean }>;
  s.focus.element = null;
  loads[0]!({ ok: true });
  assert.equal((await stale).cancelled, true);
  assert.equal(s.parts.at(-1), undefined, "no block mode started");
  assert.equal(s.drops.length, 1, "the stale load drops the held keys");
  s.focus.element = s.box;
  s.session.start();
  const failing = s.session.run(["<C-v>"], undefined, undefined) as Promise<{ ok: boolean }>;
  loads[1]!({ ok: false, message: "could not load" });
  assert.equal((await failing).ok, false);
  assert.equal(s.drops.length, 2, "the failed load drops them as well");
});

test("a put loads the block bundle only when the register it reads is a block, and a failed load leaves the text", async () => {
  const s = setup("xy\nzw", 0, { block: true });
  const ops = s.deps.block();
  let loaded = false;
  let loads = 0;
  s.deps.block = () => (loaded ? ops : undefined);
  s.deps.load_block_ = () => (loads++, loaded ? undefined : Promise.resolve((loaded = true, { ok: true })));
  s.store.set('"', { text: "ab", linewise: false });
  await s.session.run(["p"], undefined, undefined);
  assert.equal(s.box.value, "xaby\nzw");
  assert.equal(loads, 0, "characters need no bundle");
  s.store.set('"', { text: "ab\ncd", linewise: false, block: 2 });
  s.box.setSelectionRange(0, 0);
  await s.session.run(["P"], undefined, undefined);
  assert.equal(s.box.value, "abxaby\ncdzw");
  assert.equal(loads, 1);
  assert.equal(s.drops.length, 0);
  loaded = false;
  s.deps.load_block_ = () => Promise.resolve({ ok: false, message: "could not load" });
  s.box.setSelectionRange(0, 0);
  const failed = (await s.session.run(["p"], undefined, undefined)) as { ok: boolean };
  assert.equal(failed.ok, false);
  assert.equal(s.box.value, "abxaby\ncdzw", "nothing was put");
  assert.equal(s.drops.length, 1, "the held keys are dropped");
});

test("a block p over a selection is one undo step, and a yank loads no bundle for a block register", async () => {
  const s = setup("abcd\nefgh\nijkl", 0, { block: true });
  await type(s, "<C-v>", "j", "l", "y");
  s.store.set('"', { text: "ab\nef", linewise: false, block: 2 });
  await type(s, "j", "j", "<C-v>", "k", "l");
  await s.session.run(["p"], undefined, undefined);
  assert.equal(s.box.value, "abcd\nabgh\nefkl");
  await s.session.run(["u"], undefined, undefined);
  assert.equal(s.box.value, "abcd\nefgh\nijkl", "one u takes the whole put back");
  let loads = 0;
  s.deps.load_block_ = () => (loads++, undefined);
  s.store.set("a", { text: "ab\nef", linewise: false, block: 2 });
  await s.session.run(["y", "y"], "A", undefined);
  assert.equal(loads, 0);
  await s.session.run(["p"], "a", undefined);
  assert.equal(loads, 1, "a put of it loads the bundle");
});

test("a focus that moves while the block bundle loads after a register read replays nothing and drops the held keys", async () => {
  const loads: ((outcome: { ok: boolean }) => void)[] = [];
  const s = setup("xy\nzw", 0, { block: true });
  s.deps.load_block_ = () => new Promise((resolve) => loads.push(resolve as never)) as never;
  s.store.set('"', { text: "ab\ncd", linewise: false, block: 2 });
  const pending = s.session.run(["p"], undefined, undefined) as Promise<{ ok: boolean; cancelled?: boolean }>;
  await new Promise((resolve) => setTimeout(resolve));
  s.focus.element = null;
  loads[0]!({ ok: true });
  assert.equal((await pending).cancelled, true);
  assert.equal(s.drops.length, 1);
  assert.equal(s.box.value, "xy\nzw");
});

test("a block insert the page refuses to copy into the other rows shows a toast and steps the caret left", async () => {
  const s = setup("abc\nabc", 1, { block: true });
  await type(s, "<C-v>", "j", "I");
  typing(s.box, "X");
  s.box.page.cancel_input = true;
  escape_insert(s);
  assert.equal(s.toasts.length, 1);
  assert.match(s.toasts[0]!, /did not take the edit/);
  assert.equal(s.box.value, "aXbc\nabc");
  assert.equal(s.box.selectionStart, 1, "the caret steps left of the typed text");
});

test("a dot replay whose first insert the page refuses reports it and copies nothing", async () => {
  const s = setup("abc\nabc", 1, { block: true });
  await type(s, "<C-v>", "j", "I");
  typing(s.box, "X");
  escape_insert(s);
  assert.equal(s.box.value, "aXbc\naXbc");
  // The page refuses the first insert only, so a copy that ran anyway would land.
  let refusals = 1;
  Object.defineProperty(s.box.page, "cancel_input", { get: () => refusals-- > 0 });
  const outcome = await s.session.run(["."], undefined, undefined);
  assert.equal(outcome.ok, false);
  assert.equal(s.box.value, "aXbc\naXbc", "the row copy did not run");
});

test("a dot replay whose row copy the page refuses steps the caret left", async () => {
  const s = setup("abc\nabc", 1, { block: true });
  await type(s, "<C-v>", "j", "I");
  typing(s.box, "X");
  escape_insert(s);
  s.box.page.on_input = (box) => {
    box.page.cancel_input = true;
  };
  const outcome = await s.session.run(["."], undefined, undefined);
  assert.equal(outcome.ok, false);
  assert.equal(s.box.value, "aXXbc\naXbc", "the typing landed and the copy did not");
  assert.equal(s.box.selectionStart, 1, "one left of the end of the typed text");
});

test("a count expansion the page refuses shows a toast and copies nothing into the other rows", async () => {
  const s = setup("abc\nabc", 1, { block: true });
  await type(s, "<C-v>", "j", "2", "I");
  typing(s.box, "X");
  // The page refuses the count expansion only, so a copy that ran anyway would land.
  let refusals = 1;
  Object.defineProperty(s.box.page, "cancel_input", { get: () => refusals-- > 0 });
  escape_insert(s);
  assert.equal(s.toasts.length, 1);
  assert.equal(s.box.value, "aXbc\nabc", "no text reached the other rows");
});

test("a visual Ctrl-V starts block mode and refuses nothing", async () => {
  const s = setup("abc\nabc", 0, { block: true });
  await type(s, "v");
  await type(s, "<C-v>");
  assert.equal(s.parts.at(-1), "vim_visual_block");
  assert.deepEqual(s.toasts, []);
});

test("a block load that finishes after the session restarted replays nothing", async () => {
  const loads: ((outcome: { ok: boolean }) => void)[] = [];
  const s = setup("abc\nabc", 0, { block: true });
  s.deps.load_block_ = () => new Promise((resolve) => loads.push(resolve as never)) as never;
  const stale = s.session.run(["<C-v>"], undefined, undefined) as Promise<{ cancelled?: boolean }>;
  s.session.start();
  loads[0]!({ ok: true });
  assert.equal((await stale).cancelled, true);
  assert.equal(s.parts.at(-1), undefined, "no block mode started");
});

// The clipboard registers: the session reads and writes `+`, and `*` is `+` everywhere below the key layer.
test('"+p and "*p read the clipboard register, and a yank writes it beside the unnamed one', async () => {
  for (const name of ["+", "*"]) {
    const s = setup("ab", 0);
    s.store.set("+", { text: "XY", linewise: false });
    await s.session.run(["p"], name, undefined);
    assert.equal(s.box.value, "aXYb", name);
    assert.deepEqual(s.reads, ["+"], `${name} reads the register the store knows as +`);
    await s.session.run(["y", "y"], name, undefined);
    assert.deepEqual(s.written.at(-1)!.map((wrote) => wrote.name), ["+", '"'], name);
  }
});

test("a visual put and a dot repeat of a put read the clipboard register too", async () => {
  const s = setup("ab cd", 0);
  s.store.set("+", { text: "ZZ", linewise: false });
  await type(s, "v", "l", '"', "*");
  s.session.on_token("p");
  await Promise.all(s.holds);
  assert.equal(s.box.value, "ZZ cd");
  assert.deepEqual(s.reads, ["+"]);
  s.store.set("+", { text: "Q", linewise: false });
  await s.session.run(["."], undefined, undefined);
  assert.deepEqual(s.reads, ["+", "+"], "the dot reads the clipboard again, as vim does");
});

test("a clipboard register that the host says is lines puts them on their own lines below the cursor, and one line goes in at the cursor", async () => {
  const lines = setup("ab\ncd", 1);
  lines.store.set("+", { text: "one\ntwo", linewise: true });
  await lines.session.run(["p"], "+", undefined);
  assert.equal(lines.box.value, "ab\none\ntwo\ncd");
  const one = setup("ab\ncd", 0);
  one.store.set("+", { text: "X", linewise: false });
  await one.session.run(["p"], "+", undefined);
  assert.equal(one.box.value, "aXb\ncd");
});

test("a put from + keeps the keys after it held until the read answers, and holds them the moment it is asked", async () => {
  const s = setup("ab", 0);
  const read = hold_reads(s);
  const outcome = s.session.run(["p"], "+", undefined);
  assert.equal(s.holds.length, 1, "the keys are held before the read could answer");
  read.answer({ text: "XY", linewise: false });
  await s.holds[0];
  assert.equal(s.box.value, "aXYb");
  assert.deepEqual(await outcome, { ok: true });
});

test("an empty clipboard puts nothing and releases the keys", async () => {
  const s = setup("ab", 0);
  const read = hold_reads(s);
  const outcome = s.session.run(["p"], "+", undefined);
  read.answer(undefined);
  await outcome;
  assert.deepEqual([s.box.value, s.log], ["ab", []]);
});

test("a clipboard read that resolves after the session ended, the focus moved or the box went away edits nothing, and the held keys are released", async () => {
  for (const leave of [(s: Setup) => s.session.exit(), (s: Setup) => void (s.focus.element = box_with("alpha", 0)), (s: Setup) => void (s.box.isConnected = false)]) {
    const s = setup("ab", 0);
    const read = hold_reads(s);
    const outcome = s.session.run(["p"], "+", undefined);
    leave(s);
    read.answer({ text: "XY", linewise: false });
    assert.deepEqual(await outcome, { ok: true, cancelled: true });
    assert.equal(s.box.value, "ab");
    assert.deepEqual(s.log, []);
    await s.holds[0];
  }
});

test("two puts from + and * in a row land one after the other", async () => {
  const s = setup("one two", 0);
  s.store.set("+", { text: "X", linewise: false });
  await s.session.run(["p"], "+", undefined);
  await s.session.run(["p"], "*", undefined);
  assert.equal(s.box.value, "oXXne two");
});

test("the drawn block is cleared by the session: before the edit of a block key lands, on Escape and when the session exits, and not between block keys", async () => {
  const edited = setup("abcd\nabcd\nabcd", 1, { block: true });
  await type(edited, "<C-v>", "j", "l");
  const after_draws = edited.block_events.lastIndexOf("draw") + 1;
  assert.ok(edited.block_events.slice(edited.block_events.indexOf("draw")).every((event) => event === "draw"), "no clear while the block stays");
  await type(edited, "d");
  assert.equal(edited.block_events[after_draws], "clear after 0 edits", "the clear comes before the delete lands");
  assert.equal(edited.log.length, 1);

  const escaped = setup("abcd\nabcd", 1, { block: true });
  await type(escaped, "<C-v>", "j", "<Escape>");
  assert.equal(escaped.block_events.at(-1), "clear after 0 edits");

  const left = setup("abcd\nabcd", 1, { block: true });
  await type(left, "<C-v>", "j");
  left.session.exit();
  assert.equal(left.block_events.at(-1), "clear after 0 edits");
});
