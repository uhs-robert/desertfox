// The load of `vim_editor` at the start of a session in a code editor: the real bundle host, the real `vim` bundle and the real `vim_editor` bundle against a stand-in CodeMirror 5, with loads the test answers by hand. The keys wait for the load, a field that left meanwhile starts nothing, an editor that refuses once the bundle is in fails the start with no message, and an engine edit is one undo step.

import assert from "node:assert/strict";
import { test } from "node:test";
import { create_bundle_host } from "../../src/content/bundle_host.ts";
import type { PageHostApi } from "../../src/content/bundle_host.ts";
import { create_mode_state } from "../../src/content/mode_state.ts";
import type { BundleName } from "../../src/shared/bundles.ts";
import { fake_clone_into, FakeCm5, fake_root, install_page_globals } from "../support/fake_cm5.ts";
import { make_fake_slate, paragraphs, shown } from "../support/fake_slate.ts";

class FakeTextarea {
  localName = "textarea";
  type = "textarea";
  getAttribute = () => null;
  disabled = false;
  isConnected = true;
  isContentEditable = false;
  selectionStart = 0;
  validity = { badInput: false };
  root: Element;
  constructor(root: Element) {
    this.root = root;
  }
  matches = () => false;
  closest(selector: string) {
    return selector.split(",").includes(".CodeMirror") ? this.root : null;
  }
  getRootNode = () => ({});
}

install_page_globals();
Object.assign(globalThis, { document: { activeElement: null }, getComputedStyle: () => ({ direction: "ltr" }), HTMLTextAreaElement: FakeTextarea, HTMLInputElement: class {}, browser: { runtime: { id: "x", onMessage: { addListener: () => {} }, sendMessage: async () => undefined } } });

let pages = 0;

function fresh_page(text = "abc def") {
  const state = create_mode_state();
  const host = create_bundle_host();
  const answers = new Map<BundleName, (loaded: boolean) => void>();
  const requested: BundleName[] = [];
  const editor = new FakeCm5(text);
  const frame = { field: undefined as FakeTextarea | undefined | null, replay: undefined as (() => void) | undefined };
  frame.field = new FakeTextarea(fake_root(editor));
  host.connect({
    // The `text` bundle, which every start of the mode asks for, comes at once.
    request_bundle_: (name) => (name === "text" ? Promise.resolve(true) : new Promise<boolean>((resolve) => (requested.push(name), answers.set(name, resolve)))),
    on_idle_: () => {
      if (host.is_loading_() || !frame.replay) return;
      const replay = frame.replay;
      frame.replay = undefined;
      replay();
    },
    hold_first_: () => {}, drop_held_: () => {},
    show_error_: () => {},
    set_mode_: state.set_mode_,
  });
  state.listen((mode) => host.enter_mode_(mode));
  const page_host = Object.assign(host.api, { focused_: () => (frame.field ?? null) as unknown as Element | null, vim_part_: () => {} }) as unknown as PageHostApi;
  const page = { desertfox_host: page_host, addEventListener: () => {}, wrappedJSObject: {}, desertfox_editor: undefined as unknown };
  Object.assign(globalThis, { window: page });
  // The page's own copy of each bundle runs as its script loads.
  const vim_arrives = async () => {
    await import(`../../src/content/vim/main.ts?editor_page=${++pages}`);
    answers.get("vim")!(true);
  };
  const editor_arrives = async () => {
    await import(`../../src/content/vim_editor/main.ts?editor_page=${++pages}`);
    answers.get("vim_editor")!(true);
  };
  const enter = () => {
    state.set_mode_("insert");
    state.enter_vim_();
    const answer = host.run_command_("vim.start", "vim", {}, "");
    // The entry handler (`handlers/vim.ts`): a failed start ends the session.
    void answer.then((outcome) => outcome.ok || state.leave_vim_());
    return answer;
  };
  const delete_char = () => host.run_command_("vim.edit", "vim", { edit: "delete_char" }, "");
  const undo = () => host.run_command_("vim.undo", "vim", {}, "");
  return { state, host, answers, requested, editor, frame, page, vim_arrives, editor_arrives, enter, delete_char, undo };
}

const settle = () => new Promise((resolve) => setTimeout(resolve));

test("the keys wait for vim_editor and replay once the session has started on the editor", async () => {
  const page = fresh_page();
  const started = page.enter();
  await page.vim_arrives();
  await settle();
  assert.deepEqual(page.requested, ["vim", "vim_editor"], "an editor field loads vim_editor, not vim_rich or vim_virtual");
  assert.equal(page.host.is_loading_(), true, "the keys wait");
  let pressed: Promise<unknown> | undefined;
  page.frame.replay = () => (pressed = page.delete_char());
  await page.editor_arrives();
  assert.deepEqual(await started, { ok: true });
  await settle();
  assert.deepEqual(await pressed, { ok: true });
  assert.equal(page.editor.text, "bc def", "x took the first character through the editor's own model");
  assert.equal(page.editor.done.length, 1);
});

test("a field that lost the focus while vim_editor loaded starts nothing", async () => {
  const page = fresh_page();
  const started = page.enter();
  await page.vim_arrives();
  await settle();
  page.frame.field = null;
  page.state.focus_left_editable_();
  await page.editor_arrives();
  assert.deepEqual(await started, { ok: true });
  await settle();
  assert.equal(page.host.is_loading_(), false);
  assert.equal(page.state.get_mode_(), "normal");
  assert.equal(page.editor.done.length, 0);
});

test("a load of vim_editor that fails answers failed, and the field is back in insert", async () => {
  const page = fresh_page();
  const started = page.enter();
  await page.vim_arrives();
  await settle();
  let replayed_in: string | undefined;
  page.frame.replay = () => (replayed_in = page.state.get_mode_());
  page.answers.get("vim_editor")!(false);
  const outcome = await started;
  assert.equal(outcome.ok, false);
  assert.match((outcome as { message: string }).message, /could not load vim_editor/);
  await settle();
  assert.equal(replayed_in, "insert");
});

const refusals: [string, (editor: FakeCm5) => void][] = [
  ["a read-only editor", (editor) => void (editor.read_only = true)],
  ["a document over the cap", (editor) => void (editor.text = "x".repeat(1_000_001))],
];

// The start answers a failure with no message. The entry handler (`handlers/vim.ts`) takes it as the end of the mode: it leaves the session for insert and shows nothing, because the message is empty.
const REFUSED = { ok: false, message: "" };

for (const [name, refuse] of refusals) {
  test(`${name} refuses once the bundle is in: the start fails with no message, no toast, no edit`, async () => {
    const page = fresh_page();
    refuse(page.editor);
    const started = page.enter();
    await page.vim_arrives();
    await settle();
    let replayed: { mode: string; in_vim: boolean } | undefined;
    page.frame.replay = () => (replayed = { mode: page.state.get_mode_(), in_vim: page.state.in_vim_() });
    await page.editor_arrives();
    assert.deepEqual(await started, REFUSED);
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(page.host.is_loading_(), false, "the held keys are let go");
    assert.deepEqual(replayed, { mode: "insert", in_vim: false }, "a key typed during the load replays in plain insert, with no vim session left");
    assert.equal(page.answers.has("ui"), false, "no toast bundle was asked for");
    assert.equal(page.editor.done.length, 0);
  });
}

// The page's own vim is read before the bundle: the field does not take the mode, so nothing loads and the start fails with no message.
test("an editor with its own vim key map starts nothing and loads no vim_editor", async () => {
  const page = fresh_page();
  page.editor.key_map = "vim";
  const started = page.enter();
  await page.vim_arrives();
  assert.deepEqual(await started, REFUSED);
  assert.deepEqual(page.requested, ["vim"], "vim_editor was not asked for");
});

test("an editor that turns read-only after the bundle loaded refuses at the next entry", async () => {
  const page = fresh_page();
  const started = page.enter();
  await page.vim_arrives();
  await settle();
  await page.editor_arrives();
  assert.deepEqual(await started, { ok: true });
  page.state.leave_vim_();
  page.editor.read_only = true;
  assert.deepEqual(await page.enter(), REFUSED);
  assert.equal(page.answers.has("ui"), false);
});

test("two engine edits are two undo steps, and one undo takes back the last one", async () => {
  const page = fresh_page();
  const started = page.enter();
  await page.vim_arrives();
  await settle();
  await page.editor_arrives();
  await started;
  await page.delete_char();
  await page.delete_char();
  assert.equal(page.editor.text, "c def");
  assert.equal(page.editor.done.length, 2);
  await page.undo();
  assert.equal(page.editor.text, "bc def");
});

test("vim_editor answers no exec for a focus outside its editors, so the next plug runs it", async () => {
  const page = fresh_page();
  const started = page.enter();
  await page.vim_arrives();
  await settle();
  await page.editor_arrives();
  await started;
  const hook = page.page.desertfox_editor as { exec_: (command: string, text?: string) => unknown };
  page.frame.field = null;
  assert.equal(hook.exec_("insertText", "x"), undefined);
  assert.equal(page.editor.text, "abc def");
});

// Slate cancels the typing it takes, so the session hears of it through `beforeinput` alone.
test("typing in a Slate editor after a refused u lets <C-r> redo what the editor's own undo took back", async () => {
  const page = fresh_page();
  // A history of another shape, as Discord's, so the session takes a refused edit back and bars the redo.
  const editor = make_fake_slate(paragraphs("one", "two"), { snapshots_: true });
  const caret = { path: [0, 0], offset: 0 };
  editor.selection = fake_clone_into({ anchor: caret, focus: caret });
  const fiber = { return: null, memoizedProps: { editor } };
  page.frame.field = Object.assign(new FakeTextarea(null as unknown as Element), {
    localName: "div",
    type: undefined as unknown as string,
    isContentEditable: true,
    matches: (selector: string) => selector === "[data-slate-editor]",
    closest: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    wrappedJSObject: { __reactFiber$k3x: fiber },
  });
  const listeners: [string, (event: unknown) => void][] = [];
  page.page.addEventListener = ((type: string, run: (event: unknown) => void) => void listeners.push([type, run])) as () => void;
  const fire = (inputType: string) => listeners.filter(([type]) => type === "beforeinput").forEach(([, run]) => run({ inputType }));
  const keys = (typed: string) => page.host.run_command_("vim.keys", "vim", { keys: typed }, "");
  const started = page.enter();
  await page.vim_arrives();
  await settle();
  await page.editor_arrives();
  assert.deepEqual(await started, { ok: true });

  const { deleteBackward } = editor;
  editor.deleteBackward = () => {};
  assert.equal((await keys("J")).ok, false);
  editor.deleteBackward = deleteBackward;
  await keys("i");
  await settle();
  fire("insertText");
  editor.insertText("Z");
  const typed = shown(editor.children);
  fire("historyUndo");
  editor.undo();
  page.state.enter_vim_();
  await page.host.run_command_("vim.start", "vim", { back: 1 }, "");
  assert.deepEqual(await keys("<C-r>"), { ok: true });
  assert.equal(shown(editor.children), typed);
});
