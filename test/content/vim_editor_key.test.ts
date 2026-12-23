// A key in a code editor whose page read or write fails stops before any later write, ends the mode and logs, with the session and the box of the editor and a stand-in instance.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { SessionDeps } from "../../src/shared/vim_session/session.ts";
import { FakeAce, fake_ace_root } from "../support/fake_ace.ts";
import { install_page_globals } from "../support/fake_cm5.ts";
import { FakeMonacoEditor, fake_monaco_global, fake_monaco_root } from "../support/fake_monaco.ts";

install_page_globals();
const page_window: { monaco?: unknown } = {};
Object.assign(globalThis, { window: { wrappedJSObject: page_window } });
const { create_session } = await import("../../src/shared/vim_session/session.ts");
const { create_editor_box, run_editor_command } = await import("../../src/content/vim_editor/box.ts");
const { ace } = await import("../../src/content/vim_editor/ace.ts");
const { monaco } = await import("../../src/content/vim_editor/monaco.ts");

type Kit = { session: ReturnType<typeof create_session>; modes: string[] };

// A session on the box of an editor, as the `vim` bundle builds it: the engine edits go through `run_editor_command`.
function open(adapter: typeof ace | typeof monaco, root: Element): Kit {
  const box = create_editor_box(adapter as never, root);
  const modes: string[] = [];
  const deps: SessionDeps = {
    focused_: () => root,
    as_box_: () => box as never,
    is_secret_: () => false,
    show_toast_: () => {},
    set_mode_: (mode) => {
      modes.push(mode);
      session.exit(mode);
    },
    set_part_: () => {},
    block: () => undefined,
    indent: () => ({ width: 4, expand: true }),
    load_block_: () => undefined,
    hold_keys_: () => {},
    drop_held_: () => {},
    read_register_: async () => undefined,
    write_registers_: () => {},
    exec: (command, text) => run_editor_command(adapter as never, root, command, text),
  };
  const session = create_session(deps);
  session.start();
  return { session, modes };
}

const quiet = <Result>(body: () => Result): { result: Result; warnings: unknown[][] } => {
  const warnings: unknown[][] = [];
  const original_warn = console.warn;
  console.warn = (...args: unknown[]) => void warnings.push(args);
  try {
    return { result: body(), warnings };
  } finally {
    console.warn = original_warn;
  }
};

test("Ace: only getValue throws, the key stops, the caret does not move and the mode ends", () => {
  const editor = new FakeAce("one two");
  editor.anchor = editor.head = 4;
  const { session, modes } = open(ace, fake_ace_root(editor));
  editor.getValue = () => {
    throw new Error("getValue threw");
  };
  const { warnings } = quiet(() => session.run(["x"], undefined, undefined));
  assert.equal(editor.text, "one two");
  assert.equal(editor.head, 4, "the caret stayed");
  assert.deepEqual(modes, ["normal"]);
  assert.equal(warnings.length, 1);
});

test("Monaco: a selection read fails once and then recovers, and no edit lands", () => {
  const editor = new FakeMonacoEditor("one two");
  page_window.monaco = fake_monaco_global([editor]);
  const { session, modes } = open(monaco, fake_monaco_root());
  const working = editor.getSelections;
  let calls = 0;
  editor.getSelections = (() => {
    if (calls++ === 0) throw new Error("selection read threw once");
    return working();
  }) as never;
  const { warnings } = quiet(() => session.run(["x"], undefined, undefined));
  assert.equal(editor.text, "one two", "no edit landed");
  assert.equal(editor.elements.length, 0, "no undo step");
  assert.deepEqual(modes, ["normal"]);
  assert.equal(warnings.length, 1);
});
