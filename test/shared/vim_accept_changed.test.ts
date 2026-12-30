// The session on an editor that lands an edit in its own way, as a mail editor does when a new line splits a quote or when two blocks join, and on a box whose text holds characters that typing cannot make.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { Register } from "../../src/shared/vim_edit/index.ts";
import { BLOCK_OPS } from "../../src/shared/vim_edit/block.ts";
import type { Exec, TextBox } from "../../src/shared/vim_session/direct_adapter.ts";
import { create_session } from "../../src/shared/vim_session/session.ts";
import { writable_text } from "../../src/shared/vim_rich/text.ts";
import { plain_box } from "../support/plain_box.ts";

type Options = { accept_changed?: boolean; own_way?: boolean; cancels?: boolean; rich?: boolean; strays?: boolean; counts_steps?: boolean };

// An editor with `own_way` makes two line breaks of each one it inserts, and leaves one behind where a delete takes whole rows.
function open_editor(text: string, caret = 0, { accept_changed = true, own_way = true, cancels = false, rich = false, strays = false, counts_steps = false }: Options = {}) {
  const { box: field, exec: plain_exec, type: type_plain } = plain_box(text, caret);
  const box: TextBox = Object.assign(field, { localName: "textarea", ...(rich && { writable_: writable_text }) });
  const editor = { mid: false, own_way, breaks_every_delete: false, eats_next: false, steps: 0, merges: false, lands: "" };
  const toasts: string[] = [];
  const store = new Map<string, Register>();
  let mode: "insert" | "normal" = "normal";
  let part: string | undefined;
  // One undo entry holds the edit and the typing before it, as ProseMirror makes them within 500 ms.
  const merge_last = (added: string): boolean => {
    const changed = box.value.slice(0, box.selectionStart!) + added + box.value.slice(box.selectionEnd!);
    plain_exec("undo");
    box.setSelectionRange(0, box.value.length);
    return plain_exec("insertText", changed);
  };
  // With `strays` the first edit moves the focus to another field, and `ran_away` lists what the session ran there.
  const { box: other_field, exec: other_exec } = plain_box("other");
  const other: TextBox = other_field;
  let away = false;
  const ran_away: string[] = [];
  const exec: Exec = (command, insert = "") => {
    if (away) {
      ran_away.push(command);
      return other_exec(command, insert);
    }
    if (strays && command !== "undo" && command !== "redo") away = true;
    if (cancels) return true;
    // A contenteditable box in Firefox: each edit reports its one step, and Enters that follow each other at one caret then share it.
    if (counts_steps && command !== "undo" && command !== "redo") {
      box.landed_cuts_ = 1;
      if (insert === "\n") return (type_plain(insert), true);
      return plain_exec(command, insert);
    }
    if (!editor.own_way || command === "undo" || command === "redo") return plain_exec(command, insert);
    if (editor.lands) {
      box.setSelectionRange(0, box.value.length);
      return plain_exec("insertText", editor.lands);
    }
    if (editor.merges) return merge_last("X");
    if (editor.steps) return Array.from({ length: editor.steps }, () => plain_exec("insertText", "X")).every(Boolean);
    const selected = box.value.slice(box.selectionStart!, box.selectionEnd!);
    if (editor.eats_next) box.setSelectionRange(box.selectionStart!, box.selectionEnd! + 1);
    if (command === "delete") return editor.breaks_every_delete || selected.includes("\n") ? plain_exec("insertText", "\n") : plain_exec("delete");
    const done = plain_exec("insertText", insert.replaceAll("\n", "\n\n"));
    // The caret on the empty row between the two breaks.
    if (editor.mid) box.setSelectionRange(box.selectionStart! - 1, box.selectionStart! - 1);
    return done;
  };
  const session = create_session<TextBox>({
    focused_: () => (away ? other : box),
    as_box_: (found) => found ?? undefined,
    is_secret_: () => false,
    show_toast_: (message) => toasts.push(message),
    set_mode_: (next) => {
      mode = next;
      session.exit(next);
    },
    set_part_: (next) => (part = next),
    block: () => ({ ...BLOCK_OPS, draw_: () => {}, clear_: () => {} }),
    indent: () => ({ width: 2, expand: true }),
    load_block_: () => undefined,
    hold_keys_: () => {},
    drop_held_: () => {},
    read_register_: async (name) => store.get(name),
    write_registers_: (wrote) => wrote.forEach(({ name, register }) => store.set(name, register)),
    exec,
    accept_changed_: accept_changed,
  });
  session.start();
  // Typing as the page reports it: an input event follows each insertion, and the session counts it as the real host does.
  const type_text = (text: string): void => {
    type_plain(text);
    session.count_input_({ inputType: "insertText" } as InputEvent);
  };
  // Keys as a host sends them: in an insert they type, and Escape comes back to the session.
  const press = async (keys: string): Promise<void> => {
    for (const key of keys.match(/<[^>]+>|./gs)!) {
      if (mode === "insert") {
        if (key === "<Escape>") {
          mode = "normal";
          session.start(true);
        } else type_text(key);
      } else if (session.on_token(key) === "pass") {
        const outcome = await session.run([key], undefined, undefined);
        if (!outcome.ok) toasts.push(outcome.message);
      } else await new Promise((resolve) => setTimeout(resolve));
    }
  };
  // The user moves the focus to the other field, or back.
  const focus_other = (to_other: boolean): void => void (away = to_other);
  return { box, other, editor, plain_exec, focus_other, caret_key: (key: string) => session.caret_key_({ key } as KeyboardEvent), ran_away, toasts, store, press, type_text, mode: () => (mode === "insert" ? "insert" : (part ?? "normal")) };
}

test("a dd the editor lands with a line more still fills the register, so p puts that line and not an older yank", async () => {
  const e = open_editor("aaa\nbbb\nccc");
  await e.press("yyjdd");
  assert.equal(e.box.value, "aaa\n\nccc");
  assert.deepEqual(e.store.get('"'), { text: "bbb", linewise: true });
  e.editor.own_way = false;
  await e.press("p");
  assert.equal(e.box.value, "aaa\n\nbbb\nccc");
  assert.deepEqual(e.toasts, []);
});

test("o types on where the editor put its caret, and . repeats that text and ends in normal mode", async () => {
  const e = open_editor("one\ntwo");
  await e.press("AOLD<Escape>");
  await e.press("oNEW<Escape>");
  assert.equal(e.box.value, "oneOLD\n\nNEW\ntwo");
  assert.equal(e.mode(), "normal");
  await e.press("j.");
  assert.equal(e.box.value, "oneOLD\n\nNEW\ntwo\n\nNEW");
  assert.equal(e.mode(), "normal");
  await e.press("x");
  assert.equal(e.box.value, "oneOLD\n\nNEW\ntwo\n\nNE");
});

test("3o ends with one Escape and keeps its count", async () => {
  const e = open_editor("one");
  await e.press("3oab<Escape>");
  assert.equal(e.box.value, "one\n\nab\n\nab\n\nab");
  assert.equal(e.mode(), "normal");
  assert.deepEqual(e.toasts, []);
  await e.press("u");
  assert.equal(e.box.value, "one");
});

test("a changed delete whose last key is an insert key stays in normal mode, and a changed c goes to insert", async () => {
  for (const keys of ["das", "dfo"]) {
    const e = open_editor("One.\nTwo o. Three.");
    e.editor.breaks_every_delete = true;
    await e.press(`j0${keys}`);
    assert.equal(e.mode(), "normal", keys);
    assert.deepEqual(e.toasts, [], keys);
    assert.ok(e.store.get('"')?.text, keys);
  }
  const e = open_editor("one\ntwo\nthree");
  await e.press("wcj");
  assert.equal(e.mode(), "insert");
  await e.press("new<Escape>");
  assert.equal(e.mode(), "normal");
  assert.equal(e.store.get('"')?.text, "two\nthree");
});

test("Replace mode goes on after an Enter the editor changes, as one run and one undo group", async () => {
  const e = open_editor("abcdef\nxyz");
  await e.press("RXY<Enter>Z");
  assert.equal(e.mode(), "vim_replace");
  assert.equal(e.box.value, "XY\n\nZdef\nxyz");
  await e.press("dd<Escape>");
  assert.equal(e.mode(), "normal");
  assert.equal(e.box.value, "XY\n\nZddf\nxyz", "the letters typed on, and ran no command");
  await e.press("u");
  assert.equal(e.box.value, "abcdef\nxyz");
  await e.press("<C-r>");
  assert.equal(e.box.value, "XY\n\nZddf\nxyz");
});

test("u of a Replace run with Enters in one step of the box leaves the formatting made before the run", async () => {
  for (const keys of ["Ra<Enter><Enter>b", "R<Enter><Enter><Enter>"]) {
    const e = open_editor("hello", 0, { counts_steps: true });
    e.plain_exec("insertText", "x");
    // A bold by the page: a step of undo that leaves the text as it is.
    e.box.setSelectionRange(0, 0);
    e.plain_exec("insertText", "");
    await e.press(`${keys}<Escape>`);
    const made = e.box.value;
    for (const _ of [1, 2]) {
      await e.press("u");
      assert.equal(e.box.value, "xhello", keys);
      // The box's next step is still the bold. With the bold gone it would be the x.
      e.plain_exec("undo");
      assert.equal(e.box.value, "xhello", `${keys}: u took the step before the run`);
      e.plain_exec("redo");
      await e.press("<C-r>");
      assert.equal(e.box.value, made, keys);
    }
    assert.deepEqual(e.toasts, [], keys);
  }
});

test("u and Ctrl+R walk changed commands one by one", async () => {
  const e = open_editor("a\nb\nc");
  const states = [e.box.value];
  for (const keys of ["dd", "onew<Escape>", "p"]) {
    await e.press(keys);
    states.push(e.box.value);
  }
  assert.equal(new Set(states).size, 4);
  for (const state of states.slice(0, -1).reverse()) {
    await e.press("u");
    assert.equal(e.box.value, state);
  }
  for (const state of states.slice(1)) {
    await e.press("<C-r>");
    assert.equal(e.box.value, state);
  }
});

test("without the option a changed edit is a refusal that writes no register and starts no insert", async () => {
  const e = open_editor("aaa\nbbb\nccc", 0, { accept_changed: false });
  await e.press("dd");
  assert.deepEqual(e.toasts, ["The field changed the edit"]);
  assert.equal(e.store.size, 0);
  await e.press("o");
  assert.equal(e.mode(), "normal");
});

test("a delete that takes text outside the rows is a refusal with the option too, and u brings the text back", async () => {
  const e = open_editor("aaa\nbbb\nccc");
  e.editor.eats_next = true;
  await e.press("dd");
  assert.deepEqual(e.toasts, ["The field changed the edit"]);
  assert.equal(e.store.size, 0);
  await e.press("u");
  assert.equal(e.box.value, "aaa\nbbb\nccc");
});

test("a refused edit of a rich box leaves the text as it was, also without the option and after several steps", async () => {
  const e = open_editor("aaa\nbbb\nccc", 0, { accept_changed: false, rich: true });
  await e.press("x");
  e.editor.steps = 3;
  await e.press("jdd");
  assert.deepEqual(e.toasts, ["The field changed the edit"]);
  assert.equal(e.box.value, "aa\nbbb\nccc");
  await e.press("u");
  assert.equal(e.box.value, "aaa\nbbb\nccc", "one u takes the edit before the refused one");
});

test("a refused edit that the editor merged into older typing leaves that typing", async () => {
  const e = open_editor("aaa\nbbb\nccc", 0, { accept_changed: false, rich: true });
  e.type_text("old ");
  e.editor.merges = true;
  await e.press("jdd");
  assert.deepEqual(e.toasts, ["The field changed the edit"]);
  assert.ok(e.box.value.startsWith("old aaa\n"), e.box.value);
});

test("with the option a torn word and two glued rows are refused and taken back", async () => {
  for (const [keys, result] of [["o", "he\nllo\nnext\nend"], ["jdd", "helloend"]] as const) {
    const e = open_editor("hello\nnext\nend", 0, { rich: true });
    e.editor.lands = result;
    await e.press(keys);
    assert.deepEqual(e.toasts, ["The field changed the edit"], keys);
    assert.equal(e.box.value, "hello\nnext\nend", keys);
  }
});

test("the letters typed after a refused change run no command until Escape, and each says so", async () => {
  for (const keys of ["cc", "o", "cj"]) {
    const e = open_editor("one\ntwo\nthree", 0, { cancels: true });
    await e.press(keys);
    const refusal = e.toasts.splice(0);
    const caret = e.box.selectionStart;
    await e.press("dGj");
    assert.deepEqual([refusal, e.toasts], [["The field did not take the edit"], Array(3).fill("Press Escape first")], keys);
    assert.equal(e.mode(), "normal");
    assert.equal(e.box.selectionStart, caret, "j moved nothing");
    await e.press("<Escape>j");
    assert.notEqual(e.box.selectionStart, caret, "Escape ends it");
  }
  const e = open_editor("one\ntwo", 0, { cancels: true });
  await e.press("ddj");
  assert.equal(e.box.selectionStart, 4, "a refused delete blocks no key");
});

test("a box says why it refused an edit", async () => {
  const e = open_editor("aaa\nbbb", 0, { cancels: true });
  e.box.refusal_ = "The selection is too large";
  await e.press("J");
  assert.deepEqual(e.toasts, ["The selection is too large"]);
  assert.equal(e.box.value, "aaa\nbbb");
  const stopped = open_editor("aaa\nbbb", 0, { rich: true });
  stopped.editor.steps = 3;
  stopped.box.refusal_ = "The selection is too large";
  await stopped.press("J");
  assert.deepEqual(stopped.toasts, ["The selection is too large"], "also when its first steps were taken back");
  assert.equal(stopped.box.value, "aaa\nbbb");
});

test("a refused edit leaves no range drawn", async () => {
  for (const keys of ["VjJ", "vjd", "jdd"]) {
    const e = open_editor("aaa\nbbb\nccc", 0, { cancels: true });
    await e.press(keys);
    assert.equal(e.toasts.length, 1, keys);
    assert.equal(e.mode(), "normal", keys);
    assert.equal(e.box.selectionEnd, e.box.selectionStart, keys);
  }
});

test("an edit that the editor did not take is a refusal with the option too", async () => {
  const e = open_editor("aaa\nbbb", 0, { cancels: true });
  await e.press("dd");
  assert.deepEqual(e.toasts, ["The field did not take the edit"]);
  assert.equal(e.store.size, 0);
});

const LEFT_OUT = ["An embedded item was left out"];

test("a put leaves the placeholder of an image out and says so, and the register keeps it", async () => {
  const e = open_editor("a\ufffcb\nc", 0, { own_way: false, rich: true });
  await e.press("yyp");
  assert.equal(e.box.value, "a\ufffcb\nab\nc");
  assert.deepEqual(e.toasts, LEFT_OUT);
  assert.equal(e.store.get('"')?.text, "a\ufffcb");
  await e.press(".");
  assert.equal(e.box.value, "a\ufffcb\nab\nab\nc");
});

test("a visual put and a put after a named register leave the placeholder out", async () => {
  const e = open_editor("a\ufffcb\nc", 0, { own_way: false, rich: true });
  await e.press("yyjVp");
  assert.equal(e.box.value, "a\ufffcb\nab");
  const named = open_editor("a\ufffcb\nc", 0, { own_way: false, rich: true });
  await named.press('"zyy"zP');
  assert.equal(named.box.value, "ab\na\ufffcb\nc");
});

test("a block put keeps the columns of a row that had an image", async () => {
  const e = open_editor("a\ufffcb\ncde", 0, { own_way: false, rich: true });
  await e.press("l<C-v>jyP");
  assert.equal(e.box.value, "a \ufffcb\ncdde");
  assert.deepEqual(e.toasts, LEFT_OUT);
});

test("Backspace in Replace mode cannot bring an image back, and the run goes on", async () => {
  const e = open_editor("a\ufffcb", 0, { own_way: false, rich: true });
  await e.press("RXY<Backspace>Z<Escape>");
  assert.equal(e.box.value, "XZ");
  assert.deepEqual(e.toasts, LEFT_OUT);
});

test("text typed with an image in it repeats without the placeholder, by . and by a count", async () => {
  const e = open_editor("", 0, { own_way: false, rich: true });
  await e.press("ia\ufffcb<Escape>.");
  assert.equal(e.box.value, "a\ufffcabb");
  const counted = open_editor("", 0, { own_way: false, rich: true });
  await counted.press("2ia\ufffcb<Escape>");
  assert.equal(counted.box.value, "a\ufffcbab");
  assert.deepEqual(counted.toasts, LEFT_OUT);
});

test("a box with no placeholders puts a real U+FFFC back", async () => {
  const e = open_editor("a\ufffcb", 0, { own_way: false });
  await e.press("yyp");
  assert.equal(e.box.value, "a\ufffcb\na\ufffcb");
  assert.deepEqual(e.toasts, []);
});

test("a rollback never runs a command in a field the edit moved the focus to", async () => {
  for (const accept_changed of [true, false]) {
    const e = open_editor("aaa\nbbb\nccc", 0, { accept_changed, rich: true, strays: true });
    e.editor.steps = 3;
    await e.press("jdd");
    assert.deepEqual(e.ran_away, [], `accept_changed ${accept_changed}`);
  }
});

test("Backspace in Replace mode takes back each line break the editor made of an Enter", async () => {
  const e = open_editor("ab", 1);
  await e.press("RX<Enter>");
  assert.equal(e.box.value, "aX\n\n");
  e.editor.own_way = false;
  await e.press("<Backspace><Backspace><Backspace>");
  assert.equal(e.box.value, "ab");
  assert.equal(e.mode(), "vim_replace");
});

test("Backspace in Replace mode gives back the overwritten letters when the editor leaves its caret between the two breaks", async () => {
  const e = open_editor("abcdef", 0);
  e.editor.mid = true;
  await e.press("RXY<Enter>");
  assert.equal(e.box.value, "XY\n\ncdef");
  assert.equal(e.box.selectionStart, 3);
  e.editor.own_way = false;
  await e.press("<Backspace><Backspace><Backspace><Backspace>");
  assert.equal(e.box.value.split("\n")[0], "ab");
});

test("Ctrl+R after a refused edit does not land it, with an edit before it or without", async () => {
  for (const first of ["", "x"]) {
    const e = open_editor("aaa\nbbb\nccc", 0, { rich: true });
    e.editor.own_way = false;
    if (first) await e.press(first);
    const text = e.box.value;
    e.editor.own_way = true;
    e.editor.lands = "broken";
    await e.press("jdd<C-r>");
    assert.equal(e.box.value, text);
    assert.deepEqual(e.toasts, ["The field changed the edit", "Nothing to redo"]);
    if (!first) continue;
    await e.press("u");
    assert.equal(e.box.value, "aaa\nbbb\nccc");
    await e.press("<C-r><C-r>");
    assert.equal(e.box.value, text);
  }
});

test("Ctrl+R after a refused repeat of an insert brings back the typed text only", async () => {
  const e = open_editor("aaa", 0, { rich: true });
  await e.press("2ix");
  e.editor.lands = "broken";
  await e.press("<Escape>");
  assert.equal(e.box.value, "xaaa");
  await e.press("<C-r>");
  assert.equal(e.box.value, "xaaa");
  await e.press("u");
  assert.equal(e.box.value, "aaa");
  await e.press("<C-r><C-r>");
  assert.equal(e.box.value, "xaaa");
  assert.deepEqual(e.toasts, ["The field changed the edit", "Nothing to redo", "Nothing to redo"]);
});

test("Ctrl+R stops before a refused edit also when the u before it took an edit merged with the typing", async () => {
  const e = open_editor("bbb", 0, { rich: true });
  e.type_text("a");
  e.editor.merges = true;
  e.editor.own_way = true;
  // The editor lands this one as `X` in the undo entry of the typing.
  await e.press("rX");
  e.editor.merges = false;
  const text = e.box.value;
  e.editor.lands = "broken";
  await e.press("x");
  assert.equal(e.box.value, text);
  await e.press("u");
  assert.equal(e.box.value, "bbb");
  await e.press("<C-r><C-r>");
  assert.equal(e.box.value, text);
});

test("an edit after a refused one can be undone and redone", async () => {
  const e = open_editor("aaa\nbbb", 0, { rich: true });
  e.editor.lands = "broken";
  await e.press("dd");
  e.editor.own_way = false;
  await e.press("xu<C-r>");
  assert.equal(e.box.value, "aa\nbbb");
});

// A command `x`, and then an edit that the editor changes and the session takes back.
async function refused_after_x() {
  const e = open_editor("aaa\nbbb", 0, { rich: true });
  e.editor.own_way = false;
  await e.press("x");
  e.editor.own_way = true;
  e.editor.lands = "broken";
  await e.press("jdd");
  assert.deepEqual([e.box.value, e.toasts.splice(0)], ["aa\nbbb", ["The field changed the edit"]]);
  return e;
}

test("Ctrl+R does not land a refused edit after a motion or an edit in another field", async () => {
  for (const keys of ["l", "x"]) {
    const e = await refused_after_x();
    e.focus_other(true);
    await e.press(keys);
    assert.equal(e.other.value, keys === "x" ? "ther" : "other");
    e.focus_other(false);
    await e.press("<C-r>");
    assert.deepEqual([e.box.value, e.toasts], ["aa\nbbb", ["Nothing to redo"]], keys);
  }
});

test("Ctrl+R after the page's own undo redoes the older command and stops before the refused edit", async () => {
  const e = await refused_after_x();
  e.plain_exec("undo");
  assert.equal(e.box.value, "aaa\nbbb");
  await e.press("<C-r>");
  assert.equal(e.box.value, "aa\nbbb");
  await e.press("<C-r>");
  assert.deepEqual([e.box.value, e.toasts], ["aa\nbbb", ["Nothing to redo"]]);
});

test("a command after a refused edit can be redone, also one whose u the page ran and an insert that a caret key split", async () => {
  for (const splits of [false, true]) {
    const e = await refused_after_x();
    e.editor.own_way = false;
    if (splits) {
      await e.press("i");
      e.type_text("Z");
      e.caret_key("ArrowLeft");
      await e.press("<Escape>");
    } else await e.press("x");
    const text = e.box.value;
    assert.notEqual(text, "aa\nbbb");
    e.plain_exec("undo");
    assert.equal(e.box.value, "aa\nbbb");
    await e.press("<C-r>");
    assert.equal(e.box.value, text, `splits ${splits}`);
  }
});

test("Ctrl+R lands no refused edit after the page's own undo ran inside an insert, with or without a caret key", async () => {
  for (const splits of [false, true]) {
    const e = await refused_after_x();
    e.editor.own_way = false;
    await e.press("i");
    if (splits) e.caret_key("ArrowLeft");
    e.plain_exec("undo");
    assert.equal(e.box.value, "aaa\nbbb");
    await e.press("<Escape>");
    e.toasts.length = 0;
    await e.press("<C-r>");
    assert.equal(e.box.value, "aa\nbbb");
    await e.press("<C-r>");
    assert.deepEqual([e.box.value, e.toasts.at(-1)], ["aa\nbbb", "Nothing to redo"], `splits ${splits}`);
  }
});
