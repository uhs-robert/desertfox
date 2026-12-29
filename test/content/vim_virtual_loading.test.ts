// The load of `vim_virtual` at the start of a session in an email or number field: the real bundle host and the real `vim` bundle, with loads the test answers by hand. The keys wait until the session has started on the field, a field that left while the bundle loaded starts nothing, and a failed load answers failed.

import assert from "node:assert/strict";
import { test } from "node:test";
import { create_bundle_host } from "../../src/content/bundle_host.ts";
import type { PageHostApi } from "../../src/content/bundle_host.ts";
import { create_mode_state } from "../../src/content/mode_state.ts";
import type { BundleName } from "../../src/shared/bundles.ts";
import { create_virtual_boxes } from "../../src/content/vim_virtual/box.ts";
import type { VirtualField } from "../../src/content/vim_virtual/box.ts";

class FakeInput {
  localName = "input";
  type = "email";
  value = "ab@c.d";
  disabled = false;
  isConnected = true;
  maxLength = -1;
  readOnly = false;
  autocomplete = "";
  getAttribute = () => this.autocomplete;
  selectionStart = null;
  validity = { badInput: false };
  matches = () => false;
  closest = () => null;
  getRootNode = () => ({});
  dispatchEvent = () => true;
}
class FakeInputEvent extends Event {
  inputType: string;
  data: string | null;
  constructor(type: string, init: EventInit & { inputType?: string; data?: string | null }) {
    super(type, init);
    this.inputType = init.inputType ?? "";
    this.data = init.data ?? null;
  }
}

// Every message the page sends the background, such as a yank to the register store.
const sent: { type: string }[] = [];
Object.assign(globalThis, { document: { activeElement: null }, getComputedStyle: () => ({ direction: "ltr" }), HTMLInputElement: FakeInput, HTMLTextAreaElement: class {}, InputEvent: FakeInputEvent, browser: { runtime: { id: "x", onMessage: { addListener: () => {} }, sendMessage: async (message: { type: string }) => void sent.push(message) } } });

let pages = 0;

// A frame with its own bundle host and mode, and its own copy of the `vim` bundle, which registers on the host it finds as its script runs. The test answers each bundle load by hand.
function fresh_page() {
  const state = create_mode_state();
  const host = create_bundle_host();
  const answers = new Map<BundleName, (loaded: boolean) => void>();
  // `ends` counts the calls that end the field's kept state.
  const frame = { field: new FakeInput() as FakeInput | null, replay: undefined as (() => void) | undefined, ends: 0 };
  host.connect({
    // The `text` bundle, which every start of the mode asks for, comes at once.
    request_bundle_: (name) => (name === "text" ? Promise.resolve(true) : new Promise<boolean>((resolve) => answers.set(name, resolve))),
    // The key flow replays the held keys here, once nothing holds them.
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
  const page_host = Object.assign(host.api, { focused_: () => frame.field as unknown as Element | null, vim_part_: () => {} }) as unknown as PageHostApi;
  const page: { desertfox_host: PageHostApi; addEventListener: () => void; desertfox_virtual?: unknown } = { desertfox_host: page_host, addEventListener: () => {} };
  Object.assign(globalThis, { window: page });
  const vim_arrives = async () => {
    await import(`../../src/content/vim/main.ts?page=${++pages}`);
    answers.get("vim")!(true);
  };
  const virtual_arrives = () => {
    const boxes = create_virtual_boxes({ sanitized_: (_field, text) => text, moved_: () => {} });
    page.desertfox_virtual = {
      box_: (element: Element) => boxes.box_of_(element as unknown as VirtualField),
      end_: () => {
        frame.ends++;
        if (frame.field) boxes.close_(frame.field as unknown as VirtualField);
      },
      exec_: (command: "insertText" | "delete" | "undo" | "redo", text?: string) => frame.field && boxes.exec_(frame.field as unknown as VirtualField, command, text),
    };
    host.api.register_handler_("vim_virtual.ready", () => {});
    answers.get("vim_virtual")!(true);
  };
  const enter = () => {
    state.set_mode_("insert");
    state.enter_vim_();
    return host.run_command_("vim.start", "vim", {}, "");
  };
  // `d` as the keymap runs it in vim mode, and a key after it as the sink takes it.
  const press_d = () => host.run_command_("vim.operator", "vim", { operator: "delete" }, "");
  const sink_key = (key: string) => host.sink_of_("vim")!.on_token_(key);
  const press_i = () => host.run_command_("vim.enter_insert", "vim", { where: "here" }, "");
  return { state, host, answers, frame, vim_arrives, virtual_arrives, enter, press_d, sink_key, press_i };
}

const settle = () => new Promise((resolve) => setTimeout(resolve));

test("the keys wait for vim_virtual and replay once the session has started on the field, so a half-typed command survives", async () => {
  const page = fresh_page();
  const started = page.enter();
  await page.vim_arrives();
  await settle();
  assert.equal(page.host.is_loading_(), true, "the keys wait for vim_virtual");
  let operator: Promise<unknown> | undefined;
  page.frame.replay = () => (operator = page.press_d());
  page.virtual_arrives();
  assert.deepEqual(await started, { ok: true });
  await settle();
  assert.equal(page.host.is_loading_(), false);
  assert.deepEqual(await operator, { ok: true });
  // A start after the replayed `d` would have dropped it, and `0` would go to the keymap.
  assert.equal(page.sink_key("0"), "handled");
  assert.equal(page.frame.field!.value, "d", "a fresh field has its caret on its last character, and d0 takes the text before it");
});

test("a field that lost the focus while vim_virtual loaded starts no session, and the keys go on", async () => {
  const page = fresh_page();
  const started = page.enter();
  await page.vim_arrives();
  await settle();
  assert.equal(page.host.is_loading_(), true);
  page.frame.field = null;
  page.state.focus_left_editable_();
  page.virtual_arrives();
  assert.deepEqual(await started, { ok: true });
  await settle();
  assert.equal(page.host.is_loading_(), false);
  assert.equal(page.state.get_mode_(), "normal");
});

test("a load of vim_virtual that fails answers failed and holds no key, and the next entry loads it again", async () => {
  const page = fresh_page();
  const started = page.enter();
  await page.vim_arrives();
  await settle();
  let replayed_in: string | undefined;
  page.frame.replay = () => (replayed_in = page.state.get_mode_());
  page.answers.get("vim_virtual")!(false);
  const outcome = await started;
  assert.equal(outcome.ok, false);
  assert.match((outcome as { message: string }).message, /could not load vim_virtual/);
  await settle();
  assert.equal(page.host.is_loading_(), false);
  assert.equal(replayed_in, "insert", "the held key types in the field, not in a vim mode with no box");
  const again = page.enter();
  await settle();
  assert.equal(page.host.is_loading_(), true);
  page.virtual_arrives();
  assert.deepEqual(await again, { ok: true });
});

async function started_page() {
  const page = fresh_page();
  const started = page.enter();
  await page.vim_arrives();
  await settle();
  page.virtual_arrives();
  assert.deepEqual(await started, { ok: true });
  return page;
}

test("the kept state stays through the session's own insert and ends when the session falls back to plain insert", async () => {
  const page = await started_page();
  await page.press_i();
  assert.equal(page.state.get_mode_(), "insert");
  assert.equal(page.frame.ends, 0, "an insert of the session keeps the state");
  page.state.set_mode_("vim");
  page.state.leave_vim_();
  assert.equal(page.state.get_mode_(), "insert");
  assert.equal(page.frame.ends, 1, "plain insert mode types natively, with no kept caret");
});

test("a field seen as secret stays secret in the next session, though each session has a new box", async () => {
  const page = fresh_page();
  page.frame.field!.autocomplete = "one-time-code";
  const yank_line = () => page.host.run_command_("vim.edit", "vim", { edit: "yank_line" }, "");
  const started = page.enter();
  await page.vim_arrives();
  await settle();
  page.virtual_arrives();
  assert.deepEqual(await started, { ok: true });
  sent.length = 0;
  await yank_line();
  page.state.set_mode_("insert");
  page.frame.field!.autocomplete = "";
  assert.deepEqual(await page.enter(), { ok: true });
  await yank_line();
  await settle();
  assert.deepEqual(sent.filter((message) => message.type === "register_yank"), [], "no yank of the field's text reaches the register store");
});
