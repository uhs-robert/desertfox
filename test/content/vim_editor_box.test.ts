// The editor box and the CodeMirror 5 adapter against a stand-in instance. Objects the content script makes are refused by the page unless `into_page` copied them, an engine edit is one undo step, and an editor that cannot take the mode has no box.

import assert from "node:assert/strict";
import { test } from "node:test";
import { FakeCm5, fake_root, install_page_globals } from "../support/fake_cm5.ts";

install_page_globals();
Object.assign(globalThis, { window: { wrappedJSObject: {} } });
const { MAX_TEXT_LENGTH, accepts, create_editor_box, run_editor_command } = await import("../../src/content/vim_editor/box.ts");
const { cm5 } = await import("../../src/content/vim_editor/cm5.ts");

const open = (text: string) => {
  const editor = new FakeCm5(text);
  const root = fake_root(editor);
  return { editor, root, box: create_editor_box(cm5, root) };
};

test("the stand-in refuses a plain object passed into a page call", () => {
  const { editor } = open("ab");
  assert.throws(() => editor.indexFromPos({ line: 0, ch: 1 }), /Permission denied/);
});

test("a selection round-trips through flat indexes across a surrogate pair and a line feed", () => {
  const { box } = open("a😀b\nc");
  box.setSelectionRange(3, 5);
  assert.deepEqual([box.selectionStart, box.selectionEnd, box.selectionDirection], [3, 5, "forward"]);
  box.setSelectionRange(1, 5, "backward");
  assert.deepEqual([box.selectionStart, box.selectionEnd, box.selectionDirection], [1, 5, "backward"]);
  assert.equal(box.value, "a😀b\nc");
});

test("an engine edit lands once, as one undo step, with the caret after the text", () => {
  const { editor, root, box } = open("hello world");
  box.setSelectionRange(0, 5);
  assert.equal(run_editor_command(cm5, root, "insertText", "yo"), true);
  assert.equal(box.value, "yo world");
  assert.equal(editor.done.length, 1);
  assert.deepEqual([box.selectionStart, box.selectionEnd], [2, 2]);
  box.setSelectionRange(2, 8);
  run_editor_command(cm5, root, "delete");
  assert.equal(box.value, "yo");
  assert.equal(editor.done.length, 2, "the next edit is a step of its own, though it follows at once");
});

test("undo and redo walk the editor's history", () => {
  const { root, box } = open("abc");
  box.setSelectionRange(0, 1);
  run_editor_command(cm5, root, "delete");
  box.setSelectionRange(0, 1);
  run_editor_command(cm5, root, "delete");
  assert.equal(box.value, "c");
  run_editor_command(cm5, root, "undo");
  assert.equal(box.value, "bc");
  run_editor_command(cm5, root, "undo");
  assert.equal(box.value, "abc");
  run_editor_command(cm5, root, "redo");
  assert.equal(box.value, "bc");
});

test("an editor that is read-only, runs its own vim, has no instance or holds too much text has no box", () => {
  const plain = new FakeCm5("ab");
  assert.equal(accepts(cm5, fake_root(plain)), true);
  const read_only = new FakeCm5("ab");
  read_only.read_only = true;
  assert.equal(accepts(cm5, fake_root(read_only)), false, "read-only");
  const no_cursor = new FakeCm5("ab");
  no_cursor.read_only = "nocursor";
  assert.equal(accepts(cm5, fake_root(no_cursor)), false, "nocursor");
  for (const key_map of ["vim", "vim-insert", "vim-replace"]) {
    const own = new FakeCm5("ab");
    own.key_map = key_map;
    assert.equal(accepts(cm5, fake_root(own)), false, key_map);
  }
  assert.equal(accepts(cm5, fake_root()), false, "no instance");
  assert.equal(accepts(cm5, fake_root(new FakeCm5("x".repeat(MAX_TEXT_LENGTH)))), true);
  assert.equal(accepts(cm5, fake_root(new FakeCm5("x".repeat(MAX_TEXT_LENGTH + 1)))), false, "over the cap");
});

test("only the primary selection moves, whichever place it has in the list, and the other cursors stay", () => {
  const { editor, root, box } = open("one two three");
  // The primary cursor is the later one in the document, so index 0 of the list is a secondary cursor.
  editor.others = [{ anchor: 0, head: 0 }];
  editor.anchor = editor.head = 8;
  assert.deepEqual([box.selectionStart, box.selectionEnd], [8, 8], "the primary is read, not the first of the list");
  box.setSelectionRange(4, 7);
  assert.deepEqual([editor.anchor, editor.head], [4, 7]);
  assert.deepEqual(editor.others, [{ anchor: 0, head: 0 }]);
  run_editor_command(cm5, root, "delete");
  assert.equal(box.value, "one  three");
  assert.deepEqual(editor.others, [{ anchor: 0, head: 0 }], "an edit at the primary leaves the other cursor");
});
