// The editor box and the CodeMirror 5, CodeMirror 6, Ace and Monaco adapters against stand-in instances. Objects the content script makes are refused by the page unless `into_page` copied them, an engine edit is one undo step, an editor that cannot take the mode has no box, and the other cursors stay.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { Adapter } from "../../src/content/vim_editor/box.ts";
import { FakeAce, fake_ace_root } from "../support/fake_ace.ts";
import { FakeCm5, fake_root, install_page_globals } from "../support/fake_cm5.ts";
import { FakeCm6, fake_cm6_root, install_key_globals } from "../support/fake_cm6.ts";
import { FakeMonacoEditor, fake_monaco_global, fake_monaco_root } from "../support/fake_monaco.ts";

install_page_globals();
install_key_globals();
const page_window: { monaco?: unknown } = {};
Object.assign(globalThis, { window: { wrappedJSObject: page_window } });
const { create_session } = await import("../../src/shared/vim_session/session.ts");
const { MAX_TEXT_LENGTH, accepts, create_editor_box, run_editor_command } = await import("../../src/content/vim_editor/box.ts");
const { ace } = await import("../../src/content/vim_editor/ace.ts");
const { cm5 } = await import("../../src/content/vim_editor/cm5.ts");
const { cm6 } = await import("../../src/content/vim_editor/cm6.ts");
const { monaco } = await import("../../src/content/vim_editor/monaco.ts");

// One editor of each kind behind the same few handles. `steps` counts the undo steps of the editor, `merge_last` joins its last step to the one before, `cursors` the cursors other than the primary one, as flat ranges.
type Kit = {
  adapter: Adapter<never>;
  root: Element;
  text: () => string;
  steps: () => number;
  merge_last: () => void;
  cursors: (list?: { anchor: number; head: number }[]) => { anchor: number; head: number }[];
  primary: (at: number) => void;
};
const kits: Record<string, (text: string) => Kit> = {
  cm5: (text) => {
    const editor = new FakeCm5(text);
    return { adapter: cm5 as unknown as Adapter<never>, root: fake_root(editor), text: () => editor.text, steps: () => editor.done.length, merge_last: () => void editor.done.pop(), cursors: (list) => (list ? (editor.others = list) : editor.others), primary: (at) => (editor.anchor = editor.head = at) };
  },
  cm6: (text) => {
    const editor = new FakeCm6(text);
    const set = (ranges: { anchor: number; head: number }[]) => (editor.state.selection.ranges = ranges);
    return {
      adapter: cm6 as unknown as Adapter<never>,
      root: fake_cm6_root(editor),
      text: () => editor.text,
      steps: () => editor.done.length, merge_last: () => void editor.done.pop(),
      cursors: (list) => (list && set([editor.state.selection.main, ...list]), editor.state.selection.ranges.slice(1)),
      primary: (at) => set([{ anchor: at, head: at }, ...editor.state.selection.ranges.slice(1)]),
    };
  },
  ace: (text) => {
    const editor = new FakeAce(text);
    return { adapter: ace as unknown as Adapter<never>, root: fake_ace_root(editor), text: () => editor.text, steps: () => editor.done.length, merge_last: () => void editor.done.pop(), cursors: (list) => (list ? (editor.others = list) : editor.others), primary: (at) => (editor.anchor = editor.head = at) };
  },
  monaco: (text) => {
    const editor = new FakeMonacoEditor(text);
    page_window.monaco = fake_monaco_global([editor]);
    return {
      adapter: monaco as unknown as Adapter<never>,
      root: fake_monaco_root(),
      text: () => editor.text,
      steps: () => editor.elements.length,
      merge_last: () => void editor.elements.pop(),
      cursors: (list) => {
        if (list) editor.ranges = [editor.ranges[0]!, ...list];
        return editor.ranges.slice(1);
      },
      primary: (at) => (editor.ranges[0] = { anchor: at, head: at }),
    };
  },
};

for (const [name, make] of Object.entries(kits)) {
  const open = (text: string) => {
    const kit = make(text);
    return { ...kit, box: create_editor_box(kit.adapter, kit.root) };
  };

  test(`${name}: a selection round-trips through flat indexes across a surrogate pair and a line feed`, () => {
    const { box } = open("a😀b\nc");
    box.setSelectionRange(3, 5);
    assert.deepEqual([box.selectionStart, box.selectionEnd, box.selectionDirection], [3, 5, "forward"]);
    box.setSelectionRange(1, 5, "backward");
    assert.deepEqual([box.selectionStart, box.selectionEnd, box.selectionDirection], [1, 5, "backward"]);
    assert.equal(box.value, "a😀b\nc");
  });

  test(`${name}: an engine edit lands once, as one undo step, with the caret after the text, and the next edit is a step of its own`, () => {
    const { root, adapter, box, steps } = open("hello world");
    box.setSelectionRange(0, 5);
    assert.equal(run_editor_command(adapter, root, "insertText", "yo"), true);
    assert.equal(box.value, "yo world");
    assert.equal(steps(), 1);
    assert.deepEqual([box.selectionStart, box.selectionEnd], [2, 2]);
    box.setSelectionRange(2, 8);
    run_editor_command(adapter, root, "delete");
    assert.equal(box.value, "yo");
    assert.equal(steps(), 2, "the next edit follows at once");
  });

  test(`${name}: undo and redo walk the editor's history`, () => {
    const { root, adapter, box } = open("abc");
    for (let round = 0; round < 2; round++) {
      box.setSelectionRange(0, 1);
      run_editor_command(adapter, root, "delete");
    }
    assert.equal(box.value, "c");
    run_editor_command(adapter, root, "undo");
    assert.equal(box.value, "bc");
    run_editor_command(adapter, root, "undo");
    assert.equal(box.value, "abc");
    run_editor_command(adapter, root, "redo");
    assert.equal(box.value, "bc");
  });

  test(`${name}: an undo or redo at the end of the history answers false`, () => {
    const { root, adapter, box } = open("abc");
    assert.equal(run_editor_command(adapter, root, "undo"), false);
    assert.equal(run_editor_command(adapter, root, "redo"), false);
    box.setSelectionRange(0, 1);
    run_editor_command(adapter, root, "delete");
    assert.equal(run_editor_command(adapter, root, "undo"), true);
    assert.equal(run_editor_command(adapter, root, "undo"), false);
    assert.equal(run_editor_command(adapter, root, "redo"), true);
    assert.equal(run_editor_command(adapter, root, "redo"), false);
  });

  test(`${name}: a history entry that changes no text does not end a walk early, so redo stays`, () => {
    const { root, adapter, box, text, steps, merge_last } = open("one");
    const edit = (start: number, end: number, insert: string) => (box.setSelectionRange(start, end), run_editor_command(adapter, root, "insertText", insert));
    const session = create_session({
      focused_: () => root,
      as_box_: () => box,
      is_secret_: () => false,
      show_toast_: () => {},
      set_mode_: () => {},
      set_part_: () => {},
      block: () => undefined,
      indent: () => ({ width: 4, expand: true }),
      load_block_: () => undefined,
      hold_keys_: () => {},
      drop_held_: () => {},
      read_register_: async () => undefined,
      write_registers_: () => {},
      exec: (command, insert) => run_editor_command(adapter, root, command, insert),
    });
    const press = (key: string) => (session.run([key], undefined, undefined), text());
    edit(0, 1, "o");
    edit(0, 0, "P");
    session.start();
    // The delete goes into the step of the `P`, so no step shows the text between them, and the walk for it meets the entry that changes nothing.
    assert.equal(press("x"), "Pne");
    merge_last();
    press("$");
    assert.equal(press("x"), "Pn");
    const made = steps();
    assert.deepEqual([press("u"), press("u"), press("<C-r>"), press("<C-r>")], ["Pne", "one", "Pne", "Pn"]);
    assert.equal(steps(), made, "nothing was typed in");
  });

  test(`${name}: only the primary selection moves, and the other cursors stay through a move and an edit`, () => {
    const { root, adapter, box, cursors, primary } = open("one two three");
    cursors([{ anchor: 0, head: 0 }]);
    primary(8);
    assert.deepEqual([box.selectionStart, box.selectionEnd], [8, 8]);
    box.setSelectionRange(4, 7);
    assert.deepEqual([box.selectionStart, box.selectionEnd], [4, 7]);
    assert.deepEqual(cursors(), [{ anchor: 0, head: 0 }]);
    run_editor_command(adapter, root, "delete");
    assert.equal(box.value, "one  three");
    assert.deepEqual(cursors(), [{ anchor: 0, head: 0 }], "an edit at the primary leaves the other cursor");
  });
}

test("the stand-ins refuse a plain object passed into a page call", () => {
  assert.throws(() => new FakeCm5("ab").indexFromPos({ line: 0, ch: 1 }), /Permission denied/);
  assert.throws(() => new FakeAce("ab").session.doc.positionToIndex({ row: 0, column: 1 }), /Permission denied/);
  assert.throws(() => new FakeMonacoEditor("ab").getModel().getOffsetAt({ lineNumber: 1, column: 1 }), /Permission denied/);
});

test("an editor that is read-only, has no instance or holds too much text has no box", () => {
  const plain = new FakeCm5("ab");
  assert.equal(accepts(cm5, fake_root(plain)), true);
  const read_only = new FakeCm5("ab");
  read_only.read_only = true;
  assert.equal(accepts(cm5, fake_root(read_only)), false, "read-only");
  const no_cursor = new FakeCm5("ab");
  no_cursor.read_only = "nocursor";
  assert.equal(accepts(cm5, fake_root(no_cursor)), false, "nocursor");
  assert.equal(accepts(cm5, fake_root()), false, "no instance");
  assert.equal(accepts(cm5, fake_root(new FakeCm5("x".repeat(MAX_TEXT_LENGTH)))), true);
  assert.equal(accepts(cm5, fake_root(new FakeCm5("x".repeat(MAX_TEXT_LENGTH + 1)))), false, "over the cap");
});

test("an Ace editor that is read-only, has no instance or holds too much text has no box", () => {
  assert.equal(accepts(ace, fake_ace_root(new FakeAce("ab"))), true);
  const read_only = new FakeAce("ab");
  read_only.read_only = true;
  assert.equal(accepts(ace, fake_ace_root(read_only)), false, "read-only");
  assert.equal(accepts(ace, fake_ace_root()), false, "no instance");
  assert.equal(accepts(ace, fake_ace_root(new FakeAce("x".repeat(MAX_TEXT_LENGTH + 1)))), false, "over the cap");
});

test("a Monaco editor that is read-only, holds too much text or sits on a page with no monaco global has no box", () => {
  const open_page = (editor: FakeMonacoEditor) => ((page_window.monaco = fake_monaco_global([editor])), fake_monaco_root());
  assert.equal(accepts(monaco, open_page(new FakeMonacoEditor("ab"))), true);
  const read_only = new FakeMonacoEditor("ab");
  read_only.read_only = true;
  assert.equal(accepts(monaco, open_page(read_only)), false, "read-only");
  assert.equal(accepts(monaco, open_page(new FakeMonacoEditor("x".repeat(MAX_TEXT_LENGTH + 1)))), false, "over the cap");
  page_window.monaco = undefined;
  assert.equal(accepts(monaco, fake_monaco_root()), false, "no global");
});

test("Ace turns its merge flag off before an edit, so edits that follow each other fast are steps of their own", () => {
  const editor = new FakeAce("abcdef");
  const root = fake_ace_root(editor);
  const box = create_editor_box(ace, root);
  for (let round = 0; round < 3; round++) {
    box.setSelectionRange(0, 1);
    run_editor_command(ace, root, "delete");
  }
  assert.equal(editor.done.length, 3);
});

test("Monaco closes the undo element before and after an edit, so the typing next to it stays apart", () => {
  const editor = new FakeMonacoEditor("abcdef");
  page_window.monaco = fake_monaco_global([editor]);
  const root = fake_monaco_root();
  const box = create_editor_box(monaco, root);
  box.setSelectionRange(0, 1);
  run_editor_command(monaco, root, "delete");
  assert.equal(editor.stops, 2);
  assert.equal(editor.open, false);
});

test("Monaco drives the editor that has the text focus, and none when no editor has it", () => {
  const first = new FakeMonacoEditor("first");
  const second = new FakeMonacoEditor("second");
  first.focused = false;
  page_window.monaco = fake_monaco_global([first, second]);
  const root = fake_monaco_root();
  const box = create_editor_box(monaco, root);
  assert.equal(box.value, "second");
  box.setSelectionRange(0, 3);
  run_editor_command(monaco, root, "delete");
  assert.deepEqual([first.text, second.text], ["first", "ond"]);
  second.focused = false;
  assert.equal(accepts(monaco, root), false);
});

for (const [name, make] of Object.entries(kits)) {
  test(`${name}: a document with CRLF line breaks has no box, because the engine counts a break as one character`, () => {
    const { adapter, root } = make("one\r\ntwo");
    assert.equal(accepts(adapter, root), false);
    const lf = make("one\ntwo");
    assert.equal(accepts(lf.adapter, lf.root), true);
  });
}

// Runs `body` with `console.warn` collected. Each test throws its own message, because the last message logged is kept between tests.
const warnings_of = (body: () => void): unknown[][] => {
  const warnings: unknown[][] = [];
  const original_warn = console.warn;
  console.warn = (...args: unknown[]) => void warnings.push(args);
  try {
    body();
  } finally {
    console.warn = original_warn;
  }
  return warnings;
};
const throwing = (message: string) => (): never => {
  throw new Error(message);
};

test("a Monaco editor with no model has no box", () => {
  const editor = new FakeMonacoEditor("ab");
  page_window.monaco = fake_monaco_global([editor]);
  editor.getModel = (() => null) as never;
  assert.equal(warnings_of(() => assert.equal(accepts(monaco, fake_monaco_root()), false)).length, 1);
});

test("a page call that throws in the refusal test ends in a refusal that logs once for a repeated message", () => {
  const editor = new FakeAce("ab");
  const root = fake_ace_root(editor);
  assert.equal(accepts(ace, root), true);
  editor.getValue = throwing("refusal test threw");
  const warnings = warnings_of(() => {
    assert.equal(accepts(ace, root), false);
    assert.equal(accepts(ace, root), false);
  });
  assert.equal(warnings.length, 1);
  const gone = fake_ace_root(editor);
  (gone as unknown as { wrappedJSObject: object }).wrappedJSObject = {
    get env(): never {
      throw new Error("instance destroyed");
    },
  };
  assert.equal(warnings_of(() => assert.equal(accepts(ace, gone), false)).length, 1, "a different message logs again");
});

test("the box getters, the setter and an edit throw on a page error, so the key that made the call can stop", () => {
  const editor = new FakeAce("hello");
  const root = fake_ace_root(editor);
  const box = create_editor_box(ace, root);
  editor.getValue = throwing("value threw");
  assert.throws(() => box.value, /value threw/);
  editor.selection.getSelectionAnchor = throwing("anchor threw");
  assert.throws(() => box.selectionStart, /anchor threw/);
  editor.selection.fromJSON = throwing("select threw");
  assert.throws(() => box.setSelectionRange(1, 2), /select threw/);
  (root as unknown as { wrappedJSObject: object }).wrappedJSObject = {};
  assert.throws(() => box.readOnly);
  assert.equal(run_editor_command(ace, root, "undo"), false, "no instance");
});

test("a replace that lands while the selection call throws leaves the new text once and throws", () => {
  const editor = new FakeAce("hello");
  editor.selection.fromJSON = throwing("select threw");
  assert.throws(() => run_editor_command(ace, fake_ace_root(editor), "insertText", "X"), /select threw/);
  assert.equal(editor.text, "Xhello");
});

test("CodeMirror 6: the view is found under the name of each version, and an editor with neither name, read-only or too large has no box", () => {
  assert.equal(accepts(cm6, fake_cm6_root(new FakeCm6("ab"), "cmTile")), true);
  assert.equal(accepts(cm6, fake_cm6_root(new FakeCm6("ab"), "cmView")), true);
  assert.equal(accepts(cm6, fake_cm6_root()), false, "neither name");
  const read_only = new FakeCm6("ab");
  read_only.state.readOnly = true;
  assert.equal(accepts(cm6, fake_cm6_root(read_only)), false, "read-only");
  assert.equal(accepts(cm6, fake_cm6_root(new FakeCm6("x".repeat(MAX_TEXT_LENGTH + 1)))), false, "over the cap");
});

test("CodeMirror 6: an undo or redo that changed nothing answers false, with a key binding and without one", () => {
  for (const binds_history of [true, false]) {
    const editor = new FakeCm6("abc");
    editor.binds_history = binds_history;
    const root = fake_cm6_root(editor);
    assert.equal(run_editor_command(cm6, root, "undo"), false);
    assert.equal(run_editor_command(cm6, root, "redo"), false);
    create_editor_box(cm6, root).setSelectionRange(0, 1);
    run_editor_command(cm6, root, "delete");
    assert.equal(run_editor_command(cm6, root, "undo"), binds_history);
    assert.equal(editor.text, binds_history ? "abc" : "bc");
  }
});

test("CodeMirror 6: undo and redo press the keys of the platform, with the key code that a Mac needs", () => {
  const pressed = (platform: string) => {
    install_key_globals(platform);
    const editor = new FakeCm6("abc");
    run_editor_command(cm6, fake_cm6_root(editor), "undo");
    run_editor_command(cm6, fake_cm6_root(editor), "redo");
    return editor.keys.map(({ key, keyCode, ctrlKey, metaKey, shiftKey }) => [key, keyCode, ctrlKey, metaKey, shiftKey]);
  };
  assert.deepEqual(pressed("MacIntel"), [["z", 90, false, true, false], ["z", 90, false, true, true]]);
  assert.deepEqual(pressed("Linux x86_64"), [["z", 90, true, false, false], ["y", 89, true, false, false]]);
});

test("CodeMirror 6: a moved selection scrolls into view, and an edit that the page drops leaves the caret inside the text", () => {
  const editor = new FakeCm6("ab");
  const root = fake_cm6_root(editor);
  create_editor_box(cm6, root).setSelectionRange(2, 2);
  assert.equal(editor.scrolled, 1);
  editor.drops_edits = true;
  assert.equal(run_editor_command(cm6, root, "insertText", "long text"), true);
  assert.equal(editor.text, "ab");
  assert.equal(editor.state.selection.main.head, 2);
});

test("CodeMirror 6: a line break goes in as the editor's own separator", () => {
  const editor = new FakeCm6("ab");
  editor.state.lineBreak = "\r\n";
  run_editor_command(cm6, fake_cm6_root(editor), "insertText", "x\ny");
  assert.equal(editor.text, "x\nyab");
});
