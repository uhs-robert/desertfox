import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_CHORDS, create_key_flow } from "../../src/content/key_flow.ts";
import { create_bundle_host } from "../../src/content/bundle_host.ts";
import { create_leaf_release } from "../../src/content/run_leaf.ts";
import { KEYMAP_WAIT_MS, make_macro_handlers } from "../../src/commands/macro.ts";
import { create_mode_state } from "../../src/content/mode_state.ts";
import { DEFAULT_KEYMAP } from "../../src/shared/keys/default_keymap.ts";
import { parse_sequence } from "../../src/shared/keys/notation.ts";
import { create_matcher } from "../../src/shared/keys/index.ts";
import { is_chord } from "../../src/shared/keys/token.ts";
import { COMPILED_KEYMAP_VERSION } from "../../src/shared/prefix_tree.ts";
import type { CompiledKeymap, TreeBranch, TreeLeaf } from "../../src/shared/prefix_tree.ts";

const leaf = (id: string, extra = {}): TreeLeaf => ({ kind: "leaf", steps: [{ invocation: { id }, runs_in: "content", count_rule: "ignore", ...extra }] });

Object.assign(globalThis, { document: { hidden: false } });

function make(with_keymap = true) {
  const host = create_bundle_host();
  const ran: string[] = [];
  const state = create_mode_state();
  const flags = { loading: false };
  const flow = create_key_flow({
    focused_: () => ({}),
    user_input_seen_: () => false,
    blur_window_open_: () => false,
    get_mode_: state.get_mode_,
    take_pass_next_: state.take_pass_next_, take_once_: state.take_once_,
    in_editable_field_: () => false,
    escape_to_page_: () => false,
    is_loading_: () => flags.loading || host.is_loading_(),
    loading_sink_bundles_: () => [],
    sink_of_: () => undefined,
    on_prefix_: () => {},
    leave_insert_: () => {},
    run_leaf_: (matched, _count, repeat) => void ran.push(`${matched.steps[0]!.invocation.id}${repeat ? " repeat" : ""}`),
  });
  const keymap: CompiledKeymap = { format_version: COMPILED_KEYMAP_VERSION, mode_indicator: "always", which_key_delay_ms: 0, toast_ms: 3000, toast_error_ms: 6000, modes: { normal: { kind: "branch", children: { G: leaf("scroll.to", { jump: true }), "<C-o>": leaf("page.jump") } } } };
  const browser_chords: TreeBranch = { kind: "branch", children: { "<C-t>": leaf("tab.new") } };
  const read_keymap = () => flow.set_matcher_(create_matcher(keymap), browser_chords);
  if (with_keymap) read_keymap();
  host.connect({ on_idle_: flow.release, hold_first_: flow.hold_first_ } as never);
  return { flow, ran, flags, read_keymap, state, host };
}

test("a held key replays with its repeat flag, so a queued auto-repeat of a jump key is a repeat", () => {
  const { flow, ran, flags } = make();
  flags.loading = true;
  assert.equal(flow.handle_token_("G", false), "cancel");
  assert.equal(flow.handle_token_("G", true), "cancel");
  flags.loading = false;
  flow.release();
  assert.deepEqual(ran, ["scroll.to", "scroll.to repeat"]);
});

test("a chord that only the browser chords bind waits behind a hold and runs after it, not in Firefox", () => {
  const { flow, ran, flags } = make();
  flags.loading = true;
  assert.equal(flow.handle_token_("<C-t>", false), "cancel");
  flags.loading = false;
  flow.release();
  assert.deepEqual(ran, ["tab.new"]);
});

test("a chord typed before the keymap is read waits if the default keymap binds it, and passes at once if not", () => {
  const { flow, ran, read_keymap } = make(false);
  assert.equal(flow.handle_token_("<C-o>", false, () => assert.fail("<C-o> must not go back to the page")), "cancel", "<C-o> must not reach Firefox's Open File");
  assert.equal(flow.handle_token_("<C-k>", false), "pass", "<C-k> is not a default chord");
  read_keymap();
  assert.deepEqual(ran, ["page.jump"]);
});

test("DEFAULT_CHORDS matches every normal-mode and browser chord of the default keymap and no other chord", () => {
  const bound = new Set<string>();
  for (const bindings of [DEFAULT_KEYMAP.normal, DEFAULT_KEYMAP.browser]) {
    for (const sequence of Object.keys(bindings ?? {})) for (const token of parse_sequence(sequence).tokens ?? []) if (is_chord(token)) bound.add(token);
  }
  for (const token of bound) assert.ok(DEFAULT_CHORDS.test(token), `${token} is bound in normal mode or the browser table but DEFAULT_CHORDS misses it`);
  const keys = [..."abcdefghijklmnopqrstuvwxyz0123456789,.[]/;'-=\\`", "Space", "Escape", "Enter", "Tab", "ArrowDown", "ArrowUp", "ArrowLeft", "Backspace", "F5"];
  for (const mods of ["C", "A", "M", "CS", "AS", "AC"]) {
    for (const key of keys) {
      const token = `<${mods}-${key}>`;
      if (DEFAULT_CHORDS.test(token)) assert.ok(bound.has(token), `${token} matches DEFAULT_CHORDS but normal mode and the browser table do not bind it`);
    }
  }
});

test("a browser chord typed during a load in a mode where browser chords do not run goes to Firefox", () => {
  const { flow, ran, flags, state } = make();
  state.set_mode_("caret");
  flags.loading = true;
  assert.equal(flow.handle_token_("<C-t>", false), "pass");
  flags.loading = false;
  flow.release();
  assert.deepEqual(ran, []);
});

const turns = () => new Promise((resolve) => setImmediate(resolve));

// The keys typed behind a record key, held as `main.ts` holds them.
function held_behind_record(ran_leaf: Promise<void>) {
  const held = make();
  const leaf_release = create_leaf_release();
  held.host.api.hold_keys_until_(leaf_release.after_(ran_leaf), true);
  assert.deepEqual([held.flow.handle_token_("<C-o>"), held.flow.handle_token_("G")], ["cancel", "cancel"]);
  return { ...held, leaf_release };
}

test("keys held behind a record key run when the new keymap is installed, ahead of the command's reply", async () => {
  const { ran, leaf_release } = held_behind_record(new Promise(() => {}));
  await turns();
  assert.deepEqual(ran, []);
  leaf_release.recording_changed_();
  await turns();
  assert.deepEqual(ran, ["page.jump", "scroll.to"]);
});

test("with a frame that never answers, keys held behind a record key run in order once the wait gives up", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const handlers = make_macro_handlers({ recorder: { start: async () => undefined } as never, store: {} as never, is_private: async () => false, toast: async () => undefined, reload_keymap: () => new Promise(() => {}), replay: () => undefined });
  const { ran } = held_behind_record(handlers.record({ tab_id: 1, window_id: 1, frame_id: 0, mode: "normal" }, { reg: "a" }));
  await turns();
  t.mock.timers.tick(KEYMAP_WAIT_MS - 1);
  await turns();
  assert.deepEqual(ran, []);
  t.mock.timers.tick(1);
  await turns();
  assert.deepEqual(ran, ["page.jump", "scroll.to"]);
});
