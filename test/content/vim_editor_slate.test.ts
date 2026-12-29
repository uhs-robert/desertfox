// The Slate adapter against a stand-in editor: every cut lands in the document or leaves it as it was, whole rows keep the kinds of their neighbors, images and mentions stay whole, an edit is one step of the history, and an editor or a document that is not as expected has no box.

import assert from "node:assert/strict";
import { test } from "node:test";
import { fake_clone_into, require_page_object } from "../support/fake_cm5.ts";
import { make_fake_slate, paragraphs, RICH_CONTENT, shown } from "../support/fake_slate.ts";
import type { Register } from "../../src/shared/vim_edit/index.ts";
import type { FakeNode, FakeSlate, FakeSlateOptions } from "../support/fake_slate.ts";

const page_window = {};
Object.assign(globalThis, { cloneInto: fake_clone_into, window: { wrappedJSObject: page_window } });
const { create_session } = await import("../../src/shared/vim_session/session.ts");
const { accepts, create_editor_box, run_editor_command } = await import("../../src/content/vim_editor/box.ts");
const { editor_of } = await import("../../src/content/vim_editor/find.ts");
const { slate } = await import("../../src/content/vim_editor/slate.ts");

const LINK = "__reactFiber$k3x";
// The host with React's link on it. The component with the editor is two steps up.
const root_of = (editor: unknown, { link = LINK, has_table = false, parts = [] as unknown[], other_copy = undefined as unknown } = {}): Element => {
  const fiber = { memoizedProps: { id: "f" }, return: { memoizedProps: null, return: { memoizedProps: { editor }, alternate: other_copy === undefined ? null : { memoizedProps: { editor: other_copy } }, return: null } } };
  return { wrappedJSObject: { __reactProps$k3x: {}, [link]: fiber }, matches: (selector: string) => selector === "[data-slate-editor]", closest: () => null, querySelector: () => (has_table ? {} : null), querySelectorAll: () => parts } as unknown as Element;
};

function open(content: FakeNode[], options: FakeSlateOptions = {}) {
  const editor = make_fake_slate(content, { check_: (value) => require_page_object(value, "path"), ...options });
  const root = root_of(editor);
  const box = create_editor_box(slate, root);
  const edit = (start: number, end: number, insert = "") => (box.setSelectionRange(start, end), run_editor_command(slate, root, insert ? "insertText" : "delete", insert, box));
  return { editor, root, box, edit, doc: () => shown(editor.children), steps: () => editor.history.undos!.length };
}

// The keys of a session on the box, and what each key left. The operations of a key are done before the next one, as in a page.
function drive(kit: ReturnType<typeof open>, store: Partial<Pick<Parameters<typeof create_session>[0], "read_register_" | "write_registers_">> = {}) {
  const toasts: string[] = [];
  const modes: string[] = [];
  const registers = new Map<string, Register>();
  const session = create_session({
    focused_: () => kit.root,
    as_box_: () => (accepts(slate, kit.root) ? kit.box : undefined),
    is_secret_: () => false,
    show_toast_: (message) => toasts.push(message),
    set_mode_: (mode) => (modes.push(mode), session.exit(mode)),
    set_part_: () => {},
    block: () => undefined,
    indent: () => ({ width: 4, expand: true }),
    load_block_: () => undefined,
    hold_keys_: () => {},
    drop_held_: () => {},
    read_register_: async (name) => registers.get(name),
    write_registers_: (wrote) => wrote.forEach(({ name, register }) => registers.set(name, register)),
    exec: (command, text) => run_editor_command(slate, kit.root, command, text, kit.box),
    ...store,
  });
  kit.box.setSelectionRange(0, 0);
  session.start();
  const press = async (...keys: string[]) => {
    let outcome;
    for (const key of keys) {
      outcome = await session.run([key], undefined, undefined);
      await Promise.resolve();
    }
    return outcome!;
  };
  return { session, press, toasts, modes };
}

const RICH_TEXT = "Head\nitem one\nitem two\na bold b \ufffc c link d\n\ufffc\nlast row";

test("a document reads as one line for each block with text, with a placeholder for an image and a mention", () => {
  const { box } = open(RICH_CONTENT);
  assert.equal(box.value, RICH_TEXT);
});

test("every index of a rich document comes back from the selection, both ways round", () => {
  const { box } = open(RICH_CONTENT);
  for (let at = 0; at <= RICH_TEXT.length; at++) {
    box.setSelectionRange(at, at);
    assert.equal(box.selectionStart, at);
  }
  box.setSelectionRange(3, 30, "backward");
  assert.deepEqual([box.selectionStart, box.selectionEnd, box.selectionDirection], [3, 30, "backward"]);
});

test("a selection the page made reads by the text, a place past the end of its text and one in no text included", () => {
  const { editor, box } = open(RICH_CONTENT);
  const select = (path: number[], offset: number) => (editor.selection = fake_clone_into({ anchor: { path, offset }, focus: { path, offset } }));
  select([2, 5, 0], 2);
  assert.equal(box.selectionStart, RICH_TEXT.indexOf("nk d"));
  select([3, 0], 0);
  assert.equal(box.selectionStart, RICH_TEXT.lastIndexOf("\ufffc"));
  select([0, 0], 99);
  assert.equal(box.selectionStart, 4);
  select([9, 9], 0);
  assert.equal(box.selectionStart, 0);
});

test("a caret keeps its place in its text when the page changes another row", () => {
  const { editor, box } = open(paragraphs("one", "two"));
  box.setSelectionRange(5, 5);
  editor.children = [...paragraphs("one and more"), editor.children[1]!];
  assert.equal(box.selectionStart, 14);
});

const at = (text: string): number => RICH_TEXT.indexOf(text);
const IMAGE = RICH_TEXT.lastIndexOf("\ufffc");
for (const [name, start, end, insert, expected] of [
  ["a whole heading goes and the row below keeps its kind", 0, 5, "", "li:item one|li:item two|a *bold* b @ c [link] d|image:|last row"],
  ["both list items go with the list around them", 5, at("a bold"), "", "h1:Head|a *bold* b @ c [link] d|image:|last row"],
  ["the last row goes with the break before it", at("\nlast"), RICH_TEXT.length, "", "h1:Head|li:item one|li:item two|a *bold* b @ c [link] d|image:"],
  ["an image row goes whole", IMAGE, IMAGE + 2, "", "h1:Head|li:item one|li:item two|a *bold* b @ c [link] d|last row"],
  ["text inside a mark keeps the mark", at("bold") + 1, at("bold") + 3, "XY", "h1:Head|li:item one|li:item two|a *bXYd* b @ c [link] d|image:|last row"],
  ["a mention goes whole and the text around it stays", at("\ufffc"), at("\ufffc") + 2, "", "h1:Head|li:item one|li:item two|a *bold* b c [link] d|image:|last row"],
  ["a change on both sides of a mention keeps it", at("b \ufffc"), at("c link"), "B \ufffc C", "h1:Head|li:item one|li:item two|a *bold* B @ Cc [link] d|image:|last row"],
  ["a cut over two rows joins what is left of them", 2, 9, "", "h1:He one|li:item two|a *bold* b @ c [link] d|image:|last row"],
  ["a cut over three rows takes the one between them", 2, 18, "-", "h1:He- two|a *bold* b @ c [link] d|image:|last row"],
  ["a text with breaks makes rows", 4, 4, "\nnew\n", "h1:Head|h1:new|h1:|li:item one|li:item two|a *bold* b @ c [link] d|image:|last row"],
] as const) {
  test(`${name}, in one step that undo and redo walk`, () => {
    const { editor, root, box, edit, doc, steps } = open(RICH_CONTENT);
    const wanted = RICH_TEXT.slice(0, start) + insert + RICH_TEXT.slice(end);
    assert.equal(edit(start, end, insert), true);
    assert.equal(doc(), expected);
    assert.equal(box.value, wanted);
    assert.equal(steps(), 1);
    assert.equal(run_editor_command(slate, root, "undo"), true);
    assert.equal(editor.children, RICH_CONTENT);
    assert.equal(box.selectionStart, box.selectionEnd);
    assert.ok(box.selectionStart >= start && box.selectionStart <= Math.max(start, end) + 1, "the caret goes to the change");
    assert.equal(run_editor_command(slate, root, "undo"), false);
    assert.equal(run_editor_command(slate, root, "redo"), true);
    assert.equal(doc(), expected);
    assert.equal(run_editor_command(slate, root, "redo"), false);
  });
}

test("rows join over a quote, which Backspace first makes a paragraph", () => {
  const { edit, doc } = open([...paragraphs("one"), { type: "quote", children: [{ text: "two" }] }]);
  assert.equal(edit(3, 4, " "), true);
  assert.equal(doc(), "one two");
});

test("edits in one turn that touch each other are steps of their own", () => {
  const { edit, doc, steps, root } = open(paragraphs("abcdef"));
  for (const start of [5, 4, 3]) edit(start, start + 1);
  assert.equal(doc(), "abc");
  assert.equal(steps(), 3);
  run_editor_command(slate, root, "undo");
  assert.equal(doc(), "abcd");
});

test("a cut into an image row is refused with a reason, and the document and both histories stay", () => {
  for (const [start, end, insert] of [[IMAGE, IMAGE + 1, ""], [IMAGE - 1, IMAGE, " "], [IMAGE + 1, IMAGE + 2, " "], [IMAGE, IMAGE, "x"], [IMAGE + 1, IMAGE + 1, "\n"], [0, IMAGE + 1, "x"]] as const) {
    const { editor, root, box, edit, steps } = open(RICH_CONTENT);
    edit(0, 1, "h");
    edit(1, 2, "E");
    run_editor_command(slate, root, "undo");
    const before = editor.children;
    assert.equal(edit(start, end, insert), false, `${start} ${end}`);
    assert.match(box.refusal_!, /image row/);
    assert.equal(editor.children, before);
    assert.equal(steps(), 1);
    assert.equal(run_editor_command(slate, root, "redo"), true, "what could be redone still can");
  }
});

// Each way a page can turn an edit down, with the edit of two parts that it stops halfway.
const REFUSALS: Record<string, (editor: FakeSlate) => void> = {
  "takes no text": (editor) => (editor.insertText = () => {}),
  "changes the text": (editor) => {
    const { insertText } = editor;
    editor.insertText = (text) => insertText(text.toUpperCase());
  },
  "throws at an insert": (editor) => {
    editor.insertText = () => {
      throw new Error("no text here");
    };
  },
  "does not join rows": (editor) => (editor.deleteBackward = () => {}),
};
for (const [name, refuse] of Object.entries(REFUSALS)) {
  test(`a page that ${name} gets its document back whole, and typing before the edit stays a step`, async () => {
    const { editor, box, edit, steps } = open(paragraphs("one", "two", "three"));
    edit(0, 0, "x");
    await Promise.resolve();
    const before = editor.children;
    refuse(editor);
    assert.equal(edit(4, 9, " two t"), false);
    assert.equal(editor.children, before);
    assert.equal(box.value, "xone\ntwo\nthree");
    assert.equal(steps(), 1);
  });
}

test("a history of another shape walks too, and the session takes a refused edit back with it", async () => {
  const kit = open(paragraphs("one two", "three"), { snapshots_: true });
  const { press } = drive(kit);
  await press("x");
  await press("j", "d", "d");
  assert.equal(kit.doc(), "ne two");
  await press("u");
  await press("u");
  assert.equal(kit.doc(), "one two|three");
  await press("<C-r>");
  assert.equal(kit.doc(), "ne two|three");
  const { deleteBackward } = kit.editor;
  kit.editor.deleteBackward = () => {};
  assert.deepEqual(await press("J"), { ok: false, message: "The field changed the edit" });
  assert.equal(kit.doc(), "ne two|three");
  kit.editor.deleteBackward = deleteBackward;
  assert.equal((await press("J")).ok, true);
  assert.equal(kit.doc(), "ne two three");
});

test("an edit keeps the history at the 100 steps of slate-history, and a refused one leaves the list as it was", () => {
  const { editor, edit, steps } = open(paragraphs("one"));
  const old = Array.from({ length: 100 }, () => ({ operations: [{ type: "set_node" }], before: editor.children, selection: null }));
  const { undos } = editor.history;
  undos!.push(...old);
  const { insertText } = editor;
  editor.insertText = () => {};
  assert.equal(edit(0, 0, "x"), false);
  assert.equal(editor.history.undos, undos);
  assert.deepEqual([...undos!], old);
  editor.insertText = insertText;
  assert.equal(edit(0, 0, "x"), true);
  assert.equal(steps(), 100);
  assert.equal(undos![0], old[1]);
});

test("the text goes in where the removed run stood, though the delete left the caret in the mention behind it", () => {
  const { editor, edit, doc } = open([{ type: "p", children: [{ text: "gh ij", bold: true }, { text: "zcd ef" }, { type: "mention", children: [{ text: "" }] }, { text: "" }] }]);
  const { deleteFragment, insertText } = editor;
  const in_mention = { path: [0, 2, 0], offset: 0 };
  editor.deleteFragment = () => {
    deleteFragment();
    editor.selection = fake_clone_into({ anchor: in_mention, focus: in_mention });
  };
  editor.insertText = (text) => {
    if (editor.selection!.anchor.path.length < 3) insertText(text);
  };
  assert.equal(edit(5, 11, "XY"), true);
  assert.equal(doc(), "*gh ijXY*@");
});

test("a line break goes in as the soft one, so a chat that sends on the break of Enter sends nothing", () => {
  const { editor, edit, doc } = open(paragraphs("one"));
  editor.insertBreak = () => assert.fail("the message went out");
  edit(3, 3, "\n");
  assert.equal(doc(), "one|");
});

test("a key that begins an insert on an image row says why it does not, and typing there runs nothing", async () => {
  const kit = open(RICH_CONTENT);
  const { press, modes } = drive(kit);
  kit.box.setSelectionRange(IMAGE, IMAGE);
  for (const key of ["i", "a", "A", "I", "o", "O", "S", "C", "s"]) {
    const outcome = await press(key);
    assert.deepEqual(outcome, { ok: false, message: "No Vim editing in an image row" }, key);
  }
  assert.deepEqual(modes, []);
  assert.equal(kit.editor.children, RICH_CONTENT);
});

test("an undo of a format alone is a step", async () => {
  const kit = open(paragraphs("one"));
  const { press } = drive(kit);
  const bold = [{ type: "p", children: [{ text: "one", bold: true }] }];
  kit.editor.history.undos!.push({ operations: [{ type: "set_node" }], before: kit.editor.children, selection: null });
  kit.editor.children = bold;
  assert.deepEqual(await press("u"), { ok: true });
  assert.equal(kit.doc(), "one");
  assert.deepEqual(await press("u"), { ok: false, message: "Nothing to undo" });
});

test("a put of a yanked row drops its mention with no toast, since the register store keeps no placeholder", async () => {
  const stored = new Map<string, Register>();
  Object.assign(globalThis, {
    document: { activeElement: { isContentEditable: true, localName: "div" } },
    browser: {
      runtime: {
        sendMessage: async ({ type, name, text, linewise }: { type: string; name: string; text: string; linewise: boolean }) => (type === "register_read" ? stored.get(name) : void stored.set(name || '"', { text, linewise })),
      },
    },
  });
  const { read_stored, write_stored } = await import("../../src/content/vim/registers.ts");
  const kit = open(RICH_CONTENT);
  const { press, toasts } = drive(kit, { read_register_: read_stored, write_registers_: write_stored });
  kit.box.setSelectionRange(at("a bold"), at("a bold"));
  await press("y", "y", "p");
  assert.equal(kit.box.value.split("\n")[4], "a bold b  c link d");
  assert.deepEqual(toasts, []);
});

test("the host of a Slate editor is its own root, and React's link names the editor in each version", () => {
  const editor = make_fake_slate(paragraphs("ab"));
  const root = root_of(editor);
  assert.deepEqual(editor_of(root), { adapter: slate, root });
  assert.equal(accepts(slate, root), true);
  assert.equal(accepts(slate, root_of(editor, { link: "__reactInternalInstance$k3x" })), true, "React 16");
});

test("an editor that the other copy of the component does not name has no box", () => {
  const editor = make_fake_slate(paragraphs("ab"));
  assert.equal(accepts(slate, root_of(editor, { other_copy: make_fake_slate(paragraphs("cd")) })), false);
  assert.equal(accepts(slate, root_of(editor, { other_copy: editor })), true);
});

test("an editor without a method that is not asked for takes each edit whole or not at all", () => {
  const original_warn = console.warn;
  console.warn = () => {};
  try {
    for (const name of ["isInline", "insertText", "deleteFragment", "deleteBackward", "redo"] as const) {
      for (const [start, end, insert] of [[0, 0, "x"], [0, 2, ""], [1, 2, "y\nz"], [2, 5, "-"], [3, 4, ""], [0, 8, ""], [0, 11, "a\nb"]] as const) {
        const { editor, box, edit } = open(paragraphs("one", "two", "six"));
        editor[name] = undefined as never;
        const before = box.value;
        const landed = edit(start, end, insert);
        assert.equal(box.value, landed ? before.slice(0, start) + insert + before.slice(end) : before, `no ${name}: ${start} ${end}`);
      }
    }
  } finally {
    console.warn = original_warn;
  }
});

test("an editor that is not as expected has no box", () => {
  const refused = (root: Element) => {
    const original_warn = console.warn;
    console.warn = () => {};
    try {
      return !accepts(slate, root);
    } finally {
      console.warn = original_warn;
    }
  };
  const editor = () => make_fake_slate(paragraphs("ab"));
  assert.ok(refused(root_of(editor(), { link: "__reactOther$k3x" })), "no link");
  assert.ok(refused({ ...root_of(editor()), wrappedJSObject: {} } as unknown as Element), "no React");
  assert.ok(refused(root_of(undefined)), "no editor");
  assert.ok(refused(root_of({ children: [] })), "an object that is no editor");
  assert.ok(refused(root_of(editor(), { has_table: true })), "a table");
  for (const name of ["isVoid", "apply", "insertSoftBreak", "undo"]) assert.ok(refused(root_of({ ...editor(), [name]: undefined })), `no ${name}`);
  const looped: { memoizedProps: null; return?: unknown } = { memoizedProps: null };
  looped.return = looped;
  assert.ok(refused({ ...root_of(editor()), wrappedJSObject: { [LINK]: looped } } as unknown as Element), "a tree with no end");
  const circular: FakeNode = { type: "p", children: [{ text: "a" }] };
  circular.data = circular;
  for (const [name, content] of Object.entries({
    "text beside a block": [{ type: "p", children: [{ text: "a" }, { type: "p", children: [{ text: "b" }] }] }],
    "a block with nothing in it": [{ type: "p", children: [] }],
    "text at the top": [{ text: "a" }],
    "a text that is no string": [{ type: "p", children: [{ text: 5 }] }],
    "a node of neither kind": [{ type: "p" }],
    "a carriage return": paragraphs("a\r"),
    "a circular node": [circular],
    "no block": [],
  })) assert.ok(refused(root_of(make_fake_slate(content as FakeNode[]))), name);
});
