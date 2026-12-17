// Vim mode: how it starts and ends, and that no key types in it. The key flow and the mode state run with the compiled default keymap and a fake field that tests move, remove or disable.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import "../../src/background/command_modules.ts";
import { compile_config } from "../../src/background/compile.ts";
import { empty_config } from "../../src/shared/config/config_load.ts";
import { DEFAULT_KEYMAP } from "../../src/shared/keys/default_keymap.ts";
import { cancels_unbound_key, create_key_flow } from "../../src/content/key_flow.ts";
import { create_mode_state } from "../../src/content/mode_state.ts";
import { create_matcher } from "../../src/shared/keys/index.ts";
import { registry } from "../../src/shared/registry/builtin.ts";

const { compiled } = compile_config({ config: empty_config(), default_keymap: DEFAULT_KEYMAP, get_command: (id) => registry.get(id), enum_sources: { search_engines: ["site"], containers: [] } });

// `field` is the focused box: "text" takes vim mode, "email" is a field that does not, null is no field.
function make_flow(loading = { on: false }) {
  const state = create_mode_state();
  const page = { field: null as "text" | "email" | null };
  const ran: string[] = [];
  const left: string[] = [];
  const flow = create_key_flow({
    focused_: () => ({}),
    user_input_seen_: () => false,
    blur_window_open_: () => false,
    in_editable_field_: () => page.field !== null,
    escape_to_page_: () => false,
    // The same wiring main.ts does.
    get_mode_: state.get_mode_,
    take_pass_next_: state.take_pass_next_,
    take_once_: state.take_once_,
    run_leaf_: (leaf) => {
      const id = leaf.steps[0]!.invocation.id;
      ran.push(id);
      if (id === "vim.enter" && page.field === "text") state.enter_vim_();
      // The session adapter sets insert mode and stays in the session: only the field ends it.
      if (id === "vim.enter_insert") state.set_mode_("insert");
      if (id === "mode.escape") (state.escape(), (page.field = null));
    },
    leave_insert_: () => (left.push("leave"), state.escape(), (page.field = null)),
    is_loading_: () => loading.on,
    loading_sink_bundles_: () => [],
    sink_of_: () => undefined,
    on_prefix_: () => {},
  });
  flow.set_matcher_(create_matcher(compiled));
  state.listen(() => flow.reset_sequence_());
  const focus_field = (kind: "text" | "email" = "text") => ((page.field = kind), state.focus_entered_editable_());
  const blur_field = () => ((page.field = null), state.focus_left_editable_());
  const press = (token: string) => flow.handle_token_(token);
  return { state, page, ran, left, flow, focus_field, blur_field, press };
}

test("Escape in a field leaves it as before and Alt+N enters vim mode", () => {
  const { state, ran, focus_field, press } = make_flow();
  focus_field();
  assert.equal(state.get_mode_(), "insert");
  press("<Escape>");
  assert.deepEqual(ran, ["mode.escape"]);
  assert.equal(state.get_mode_(), "normal");
  focus_field();
  press("<A-n>");
  assert.deepEqual(ran, ["mode.escape", "vim.enter"]);
  assert.equal(state.get_mode_(), "vim");
});

test("Alt+N in a field that cannot take the mode does nothing", () => {
  const { state, focus_field, press } = make_flow();
  focus_field("email");
  press("<A-n>");
  assert.equal(state.get_mode_(), "insert");
});

test("no key types in vim mode, and only focus moves, function keys and chords reach the page", () => {
  const { state, focus_field, press } = make_flow();
  focus_field();
  press("<A-n>");
  for (const token of ["Z", "q", "/", "'", "<Space>", "<Enter>", "<Backspace>", "<Delete>", "<S-Enter>", "m", "@", "%"]) assert.equal(press(token), "cancel", token);
  for (const token of ["<Tab>", "<S-Tab>", "<F5>", "<F12>", "<Home>", "<PageDown>", "<C-c>", "<C-a>", "<C-z>", "<A-Left>", "<M-c>"]) assert.equal(press(token), "pass", token);
  assert.equal(state.get_mode_(), "vim");
});

test("i goes back to insert mode in the same field, and a click away then ends insert mode", () => {
  const { state, ran, focus_field, blur_field, press } = make_flow();
  focus_field();
  press("<A-n>");
  assert.equal(press("i"), "cancel");
  assert.deepEqual(ran, ["vim.enter", "vim.enter_insert"]);
  assert.equal(state.get_mode_(), "insert");
  assert.equal(press("a"), "pass");
  assert.equal(state.is_manual_insert_(), false);
  assert.equal(state.in_vim_(), true, "the session holds in its insert");
  blur_field();
  assert.equal(state.get_mode_(), "normal");
  assert.equal(state.in_vim_(), false);
});

test("insert mode keeps its keys: unbound keys type, and <C-r> and <C-o> run their commands", () => {
  const { ran, focus_field, press } = make_flow();
  focus_field();
  for (const token of ["a", "j", "<Space>", "<Enter>", "<Backspace>", "/", "<C-c>"]) assert.equal(press(token), "pass", token);
  press("<C-r>");
  press("a");
  press("<C-o>");
  assert.deepEqual(ran, ["register.paste", "text.edit_external"]);
});

test("an unbound Escape in vim mode still leaves", () => {
  const state = create_mode_state();
  const left: string[] = [];
  const flow = create_key_flow({
    focused_: () => ({}),
    user_input_seen_: () => false,
    blur_window_open_: () => false,
    in_editable_field_: () => true,
    escape_to_page_: () => false,
    get_mode_: state.get_mode_,
    take_pass_next_: state.take_pass_next_,
    take_once_: state.take_once_,
    run_leaf_: () => {},
    leave_insert_: () => (left.push("leave"), state.escape()),
    is_loading_: () => false,
    loading_sink_bundles_: () => [],
    sink_of_: () => undefined,
    on_prefix_: () => {},
  });
  const without_escape = { ...compiled, modes: { ...compiled.modes, vim: { kind: "branch" as const, children: {} } } };
  flow.set_matcher_(create_matcher(without_escape));
  state.focus_entered_editable_();
  state.enter_vim_();
  flow.handle_token_("<Escape>");
  assert.deepEqual(left, ["leave"]);
  assert.equal(state.get_mode_(), "normal");
});

test("a key that arrives while a bundle loads waits in vim mode and never types", () => {
  const loading = { on: false };
  const { state, focus_field, press, flow } = make_flow(loading);
  focus_field();
  press("<A-n>");
  loading.on = true;
  assert.equal(press("Z"), "cancel");
  assert.equal(press("<Space>"), "cancel");
  loading.on = false;
  flow.release();
  assert.equal(state.get_mode_(), "vim");
});

test("focus leaving the field ends the mode: click, Tab, another window and blur() all fire a focusout", () => {
  for (const way of ["click elsewhere", "Tab", "another window", "blur()"]) {
    const { state, focus_field, blur_field, press } = make_flow();
    focus_field();
    press("<A-n>");
    assert.equal(state.get_mode_(), "vim", way);
    blur_field();
    assert.equal(state.get_mode_(), "normal", way);
  }
});

test("focus moving straight from one field to another ends the mode and the new field is in insert mode", () => {
  const { state, focus_field, blur_field, press } = make_flow();
  focus_field();
  press("<A-n>");
  blur_field();
  focus_field();
  assert.equal(state.get_mode_(), "insert");
  press("<A-n>");
  assert.equal(state.get_mode_(), "vim");
  blur_field();
  focus_field("email");
  assert.equal(state.get_mode_(), "insert");
});

test("vim mode entered from the insert mode of `i` drops the manual flag", () => {
  const { state } = make_flow();
  state.set_mode_("insert");
  assert.equal(state.is_manual_insert_(), true);
  assert.equal(state.enter_vim_(), true);
  assert.equal(state.get_mode_(), "vim");
  assert.equal(state.is_manual_insert_(), false);
  assert.equal(state.enter_vim_(), false, "only insert mode enters");
});

test("a mode other than insert never enters vim mode", () => {
  const { state } = make_flow();
  for (const mode of ["normal", "caret", "ignore"] as const) {
    state.set_mode_(mode);
    assert.equal(state.enter_vim_(), false, mode);
    assert.equal(state.get_mode_(), mode);
  }
});

test("cancels_unbound_key cancels a plain key in vim mode with or without a field", () => {
  assert.equal(cancels_unbound_key("vim", "a", true), true);
  assert.equal(cancels_unbound_key("vim", "a", false), true);
  assert.equal(cancels_unbound_key("vim", "<Tab>", true), false);
  assert.equal(cancels_unbound_key("vim", "<C-c>", true), false);
  assert.equal(cancels_unbound_key("insert", "a", true), false);
});

test("a keydown that composes text is ignored before the key flow, so Escape and Alt+N never act mid-composition", () => {
  const text = readFileSync("src/content/main.ts", "utf8");
  const keydown = text.slice(text.indexOf("function on_keydown"), text.indexOf("function on_keypress"));
  assert.ok(keydown.indexOf("event.isComposing") !== -1);
  assert.ok(keydown.indexOf("event.isComposing") < keydown.indexOf("key_flow.handle_token_"));
});
