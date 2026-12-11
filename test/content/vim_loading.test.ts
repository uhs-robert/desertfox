// The first key after entry can arrive while the vim bundle still loads. The real bundle host and the real key flow run with the compiled default keymap: the keys wait for the load, none is typed, and they reach the sink in order. The typed-character block is tested here too, with a fake window.

import assert from "node:assert/strict";
import { test } from "node:test";
import "../../src/background/command_modules.ts";
import { compile_config } from "../../src/background/compile.ts";
import { create_bundle_host } from "../../src/content/bundle_host.ts";
import type { Sink } from "../../src/content/bundle_host.ts";
import { create_key_flow } from "../../src/content/key_flow.ts";
import { create_mode_state } from "../../src/content/mode_state.ts";
import { as_own_edit, block_typed_text } from "../../src/content/vim/typed_text.ts";
import { empty_config } from "../../src/shared/config/config_load.ts";
import { DEFAULT_KEYMAP } from "../../src/shared/keys/default_keymap.ts";
import { create_matcher } from "../../src/shared/keys/index.ts";
import { registry } from "../../src/shared/registry/builtin.ts";

const { compiled } = compile_config({ config: empty_config(), default_keymap: DEFAULT_KEYMAP, get_command: (id) => registry.get(id), enum_sources: { search_engines: ["site"], containers: [] } });

function make_page() {
  const state = create_mode_state();
  const host = create_bundle_host();
  const sunk: string[] = [];
  const ran: string[] = [];
  let finish_load: (loaded: boolean) => void = () => {};
  let flow: ReturnType<typeof create_key_flow>;
  host.connect({
    request_bundle_: () => new Promise<boolean>((resolve) => (finish_load = resolve)),
    on_idle_: () => flow.release(),
    hold_first_: (tokens) => flow.hold_first_(tokens),
    show_error_: () => {},
    set_mode_: state.set_mode_,
  });
  flow = create_key_flow({
    get_mode_: state.get_mode_,
    take_pass_next_: state.take_pass_next_,
    take_once_: state.take_once_,
    run_leaf_: (leaf) => void ran.push(leaf.steps[0]!.invocation.id),
    leave_insert_: () => {},
    in_editable_field_: () => true,
    user_input_seen_: () => true,
    blur_window_open_: () => false,
    escape_to_page_: () => false,
    is_loading_: host.is_loading_,
    loading_sink_bundles_: host.loading_sink_bundles_,
    sink_of_: host.sink_of_,
    on_prefix_: () => {},
  });
  flow.set_matcher_(create_matcher(compiled));
  state.listen((mode) => host.enter_mode_(mode));
  // What the bundle does when its script runs.
  const bundle_arrives = () => {
    const sink: Sink = { on_token_: (token) => (sunk.push(token), "handled"), exit: () => {} };
    host.api.register_sink_("vim", sink);
    host.api.register_handler_("vim.start", () => undefined);
    finish_load(true);
  };
  return { state, host, flow, sunk, ran, bundle_arrives, fail_load: () => finish_load(false) };
}

test("keys typed while the vim bundle loads are held and cancelled, then reach the sink in order", async () => {
  const page = make_page();
  page.state.set_mode_("insert");
  page.state.enter_vim_();
  void page.host.run_command_("vim.start", "vim", {}, "");
  assert.equal(page.flow.handle_token_("d"), "cancel");
  assert.equal(page.flow.handle_token_("w"), "cancel");
  assert.equal(page.flow.handle_token_("Z"), "cancel", "a letter that no key binds is not typed either");
  assert.deepEqual(page.sunk, []);
  page.bundle_arrives();
  await new Promise((resolve) => setTimeout(resolve));
  assert.deepEqual(page.sunk, ["d", "w", "Z"]);
});

test("a chord that no key binds still goes to the page while the bundle loads", () => {
  const page = make_page();
  page.state.set_mode_("insert");
  page.state.enter_vim_();
  void page.host.run_command_("vim.start", "vim", {}, "");
  assert.equal(page.flow.handle_token_("<C-v>"), "pass");
});

test("a bundle that does not load answers failed, so the entry can fall back to insert mode", async () => {
  const page = make_page();
  const answer = page.host.run_command_("vim.start", "vim", {}, "");
  page.fail_load();
  const outcome = await answer;
  assert.equal(outcome.ok, false);
  assert.match((outcome as { message: string }).message, /could not load vim/);
});

function typing_window() {
  const listeners: ((event: unknown) => void)[] = [];
  const target = { addEventListener: (_type: string, listener: (event: unknown) => void) => listeners.push(listener) };
  Object.assign(globalThis, { window: target, browser: { runtime: { id: "x" } } });
  return (event: { isTrusted?: boolean; inputType: string }) => {
    let cancelled = false;
    for (const listener of listeners) listener({ isTrusted: true, ...event, preventDefault: () => (cancelled = true) });
    return cancelled;
  };
}

test("the block cancels trusted typed text in vim mode, lets the mode's own edit and other input types through, and stands down in other modes", () => {
  const fire = typing_window();
  let mode = "vim";
  block_typed_text({ get_mode: () => mode } as never);
  assert.equal(fire({ inputType: "insertText" }), true);
  assert.equal(fire({ inputType: "insertCompositionText" }), true);
  assert.equal(fire({ inputType: "deleteContentBackward" }), false);
  assert.equal(fire({ inputType: "insertFromPaste" }), false);
  assert.equal(fire({ inputType: "insertText", isTrusted: false }), false);
  as_own_edit(() => assert.equal(fire({ inputType: "insertText" }), false));
  mode = "insert";
  assert.equal(fire({ inputType: "insertText" }), false);
});

test("an edit that throws does not leave the own-edit flag on", () => {
  const fire = typing_window();
  block_typed_text({ get_mode: () => "vim" } as never);
  assert.throws(() => as_own_edit(() => { throw new Error("page threw"); }));
  assert.equal(fire({ inputType: "insertText" }), true);
});

test("the block is on in vim mode and off in the insert of a session", async () => {
  const { create_mode_state } = await import("../../src/content/mode_state.ts");
  const state = create_mode_state();
  const fire = typing_window();
  block_typed_text({ get_mode: state.get_mode_ } as never);
  state.set_mode_("insert");
  state.enter_vim_();
  assert.equal(fire({ inputType: "insertText" }), true);
  state.set_mode_("insert");
  assert.equal(state.in_vim_(), true);
  assert.equal(fire({ inputType: "insertText" }), false);
  state.enter_vim_();
  assert.equal(fire({ inputType: "insertText" }), true);
});
