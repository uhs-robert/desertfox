// Keys typed into the insert of a vim session while a macro plays. The `vim` bundle gives insert mode a sink for that time, and a mode with a sink holds its keys. After the macro the text types in the field and the sink gets the keys with no text.

import assert from "node:assert/strict";
import { test } from "node:test";
import { create_key_flow } from "../../src/content/key_flow.ts";
import type { Mode } from "../../src/shared/index.ts";
import { create_matcher } from "../../src/shared/keys/index.ts";
import { COMPILED_KEYMAP_VERSION } from "../../src/shared/prefix_tree.ts";
import type { CompiledKeymap } from "../../src/shared/prefix_tree.ts";

const leaf = (id: string) => ({ kind: "leaf" as const, steps: [{ invocation: { id }, runs_in: "content" as const, count_rule: "ignore" as const }] });
const keymap = { format_version: COMPILED_KEYMAP_VERSION, modes: { insert: { kind: "branch", children: { "<Escape>": leaf("mode.escape"), j: { kind: "branch", children: { k: leaf("mode.escape") } } } } } } as unknown as CompiledKeymap;

function make_flow() {
  const field = {};
  const page = { mode: "insert" as Mode, playing: true };
  const log: string[] = [];
  const flow = create_key_flow({
    focused_: () => field,
    user_input_seen_: () => true,
    blur_window_open_: () => false,
    in_editable_field_: () => true,
    escape_to_page_: () => false,
    get_mode_: () => page.mode,
    take_pass_next_: () => false,
    take_once_: () => false,
    run_leaf_: (ran) => (log.push(ran.steps[0]!.invocation.id), (page.mode = "vim"), undefined),
    leave_insert_: () => {},
    is_loading_: () => page.playing,
    loading_sink_bundles_: () => [],
    sink_of_: (mode) => (mode === "insert" && page.playing !== undefined ? { exit: () => {}, on_token_: (token, physical) => (physical === undefined ? (log.push(`sink ${token}`), "handled") : "pass") } : undefined),
    on_prefix_: () => {},
    type_text_: (text) => void log.push(`type ${text}`),
  });
  flow.set_matcher_(create_matcher(keymap));
  const press = (...tokens: string[]) => tokens.map((token) => flow.handle_token_(token, false, () => void log.push(`page ${token}`), null));
  const end = () => ((page.playing = false), flow.release());
  return { flow, press, end, log };
}

test("text and keys with no text wait, and run in the order they came", () => {
  const { press, end, log } = make_flow();
  assert.deepEqual(press("a", "<Space>", "<ArrowLeft>", "b", "<Backspace>", "<Escape>"), Array(6).fill("cancel"));
  assert.deepEqual(log, []);
  end();
  assert.deepEqual(log, ["type a", "type  ", "sink <ArrowLeft>", "type b", "sink <Backspace>", "mode.escape"]);
});

test("a sequence of insert mode keeps its meaning: a Backspace takes back its key, and any other key types it first", () => {
  const { press, end, log } = make_flow();
  press("j", "<Backspace>", "j", "<ArrowLeft>", "j", "k");
  end();
  assert.deepEqual(log, ["type j", "sink <ArrowLeft>", "mode.escape"]);
});

test("the keys of a macro that failed are dropped", () => {
  const { flow, press, end, log } = make_flow();
  press("a", "<ArrowLeft>");
  flow.drop_held_();
  end();
  assert.deepEqual(log, []);
});
