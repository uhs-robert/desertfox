import assert from "node:assert/strict";
import { test } from "node:test";
import { create_key_flow } from "../../src/content/key_flow.ts";
import type { PendingPrefix } from "../../src/content/key_flow.ts";
import { create_mode_state } from "../../src/content/mode_state.ts";
import { create_which_key_timer } from "../../src/shared/whichkey/timer.ts";
import { create_matcher } from "../../src/shared/keys/index.ts";
import { COMPILED_KEYMAP_VERSION } from "../../src/shared/prefix_tree.ts";
import type { CompiledKeymap, TreeNode } from "../../src/shared/prefix_tree.ts";

const DELAY_MS = 30;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const leaf = (id: string): TreeNode => ({ kind: "leaf", steps: [{ invocation: { id }, runs_in: "content", count_rule: "ignore" }] });

const keymap: CompiledKeymap = {
  format_version: COMPILED_KEYMAP_VERSION,
  mode_indicator: "always",
  which_key_delay_ms: DELAY_MS, toast_ms: 3000, toast_error_ms: 6000,
  modes: {
    normal: { kind: "branch", children: { j: leaf("down"), g: { kind: "branch", children: { g: leaf("top"), t: leaf("tab"), x: { kind: "branch", children: { x: leaf("close") } } } } } },
    caret: { kind: "branch", children: { g: { kind: "branch", children: { g: leaf("start") } } } },
  },
};

// The wiring main.ts does: key flow, timer, and a mode change that resets the sequence.
function make_page(delay_ms: number | undefined, skip?: string[]) {
  const state = create_mode_state();
  const shown: string[] = [];
  const hidden: boolean[] = [];
  const ran: [string | undefined, number | undefined][] = [];
  let panel_up = false;
  const follow_prefix = create_which_key_timer(
    () => delay_ms,
    (prefix: PendingPrefix | undefined, is_current, drawn) => {
      if (!prefix) return void (panel_up && (hidden.push(true), (panel_up = false)));
      // The bundle answers later, like the background does.
      void Promise.resolve().then(() => {
        if (!is_current()) return;
        shown.push(`${prefix.mode}:${prefix.typed_.join("")}`);
        panel_up = true;
        drawn();
      });
    },
    () => skip,
  );
  const flow = create_key_flow({
    focused_: () => ({}),
    user_input_seen_: () => false,
    blur_window_open_: () => false,
    get_mode_: state.get_mode_,
    take_pass_next_: state.take_pass_next_, take_once_: state.take_once_,
    in_editable_field_: () => false,
    escape_to_page_: () => false,
    is_loading_: () => false,
    loading_sink_bundles_: () => [],
    sink_of_: () => undefined,
    leave_insert_: () => state.escape(),
    run_leaf_: (leaf, count) => void ran.push([leaf.steps[0]?.invocation.id, count]),
    on_prefix_: follow_prefix,
  });
  state.listen(() => flow.reset_sequence_());
  flow.set_matcher_(create_matcher(keymap));
  return { state, flow, shown, hidden, ran, is_up: () => panel_up };
}

test("a prefix key starts the timer and the panel shows after the delay", async () => {
  const page = make_page(DELAY_MS);
  page.flow.handle_token_("g");
  assert.deepEqual(page.shown, []);
  await sleep(DELAY_MS + 40);
  assert.deepEqual(page.shown, ["normal:g"]);
});

test("the next key cancels the timer before it fires", async () => {
  const page = make_page(DELAY_MS);
  page.flow.handle_token_("g");
  await sleep(DELAY_MS / 2);
  page.flow.handle_token_("g");
  await sleep(DELAY_MS + 40);
  assert.deepEqual(page.shown, []);
});

test("the next key hides a panel that is up, and the longer prefix redraws it without the delay", async () => {
  const page = make_page(DELAY_MS);
  page.flow.handle_token_("g");
  await sleep(DELAY_MS + 40);
  assert.equal(page.is_up(), true);
  page.flow.handle_token_("x");
  assert.equal(page.is_up(), false);
  await sleep(DELAY_MS / 3);
  assert.deepEqual(page.shown, ["normal:g", "normal:gx"]);
});

test("a prefix typed after the panel closed waits the full delay again", async () => {
  const page = make_page(DELAY_MS);
  page.flow.handle_token_("g");
  await sleep(DELAY_MS + 40);
  page.flow.handle_token_("<Escape>");
  page.flow.handle_token_("g");
  await sleep(DELAY_MS / 3);
  assert.deepEqual(page.shown, ["normal:g"]);
});

test("a panel that never showed leaves the next prefix key on the full delay", async () => {
  const page = make_page(DELAY_MS);
  page.flow.handle_token_("g");
  await sleep(DELAY_MS / 3);
  page.flow.handle_token_("x");
  await sleep(DELAY_MS / 3);
  assert.deepEqual(page.shown, []);
  await sleep(DELAY_MS + 40);
  assert.deepEqual(page.shown, ["normal:gx"]);
});

test("a mode change cancels the timer", async () => {
  const page = make_page(DELAY_MS);
  page.flow.handle_token_("g");
  page.state.set_mode_("ignore");
  await sleep(DELAY_MS + 40);
  assert.deepEqual(page.shown, []);
});

test("a mode change hides a panel that is up", async () => {
  const page = make_page(DELAY_MS);
  page.flow.handle_token_("g");
  await sleep(DELAY_MS + 40);
  page.state.set_mode_("caret");
  assert.equal(page.is_up(), false);
});

test("a key that is not a prefix, or a bare count, starts no timer", async () => {
  const page = make_page(DELAY_MS);
  page.flow.handle_token_("j");
  page.flow.handle_token_("3");
  await sleep(DELAY_MS + 40);
  assert.deepEqual(page.shown, []);
});

test("a delay of zero or none turns which-key off", async () => {
  for (const delay of [0, undefined] as const) {
    const page = make_page(delay);
    page.flow.handle_token_("g");
    await sleep(DELAY_MS + 40);
    assert.deepEqual(page.shown, []);
  }
});

test("an answer that arrives after the next key finds its prefix no longer current", () => {
  const asked: (() => boolean)[] = [];
  const follow = create_which_key_timer(() => 1, (prefix, is_current) => void (prefix && asked.push(is_current)));
  follow({ mode: "normal", typed_: ["g"] });
  return sleep(10).then(() => {
    assert.equal(asked[0]?.(), true);
    follow(undefined);
    assert.equal(asked[0]?.(), false);
  });
});

test("Backspace drops the last key of the prefix and shows the parent group", async () => {
  const page = make_page(DELAY_MS);
  page.flow.handle_token_("g");
  page.flow.handle_token_("x");
  await sleep(DELAY_MS + 40);
  assert.equal(page.flow.handle_token_("<Backspace>"), "cancel");
  assert.equal(page.is_up(), false);
  await sleep(DELAY_MS + 40);
  assert.deepEqual(page.shown, ["normal:gx", "normal:g"]);
  // The shorter prefix is live: `g` completes `gg`.
  assert.equal(page.flow.handle_token_("g"), "cancel");
});

test("Backspace at the first level closes the panel and clears the prefix", async () => {
  const page = make_page(DELAY_MS);
  page.flow.handle_token_("g");
  await sleep(DELAY_MS + 40);
  assert.equal(page.is_up(), true);
  assert.equal(page.flow.handle_token_("<Backspace>"), "cancel");
  assert.equal(page.is_up(), false);
  await sleep(DELAY_MS + 40);
  assert.deepEqual(page.shown, ["normal:g"]);
  // No prefix is left: `x` alone is not the group's `x`, so it is not matched here.
  assert.equal(page.flow.handle_token_("x"), "pass");
});

test("Escape closes the panel and clears the prefix at any depth", async () => {
  const page = make_page(DELAY_MS);
  page.flow.handle_token_("g");
  page.flow.handle_token_("x");
  await sleep(DELAY_MS + 40);
  assert.equal(page.is_up(), true);
  page.flow.handle_token_("<Escape>");
  assert.equal(page.is_up(), false);
  assert.equal(page.flow.handle_token_("x"), "pass");
});

test("Backspace with no prefix pending goes to the page", () => {
  const page = make_page(DELAY_MS);
  assert.equal(page.flow.handle_token_("<Backspace>"), "pass");
});

test("Backspace keeps the count of a half-typed sequence", () => {
  const page = make_page(DELAY_MS);
  for (const token of ["3", "g", "x", "<Backspace>", "t"]) page.flow.handle_token_(token);
  assert.deepEqual(page.ran, [["tab", 3]]);
});

test("Backspace shows the parent panel at once, without the delay", async () => {
  const page = make_page(DELAY_MS);
  page.flow.handle_token_("g");
  page.flow.handle_token_("x");
  await sleep(DELAY_MS + 40);
  page.flow.handle_token_("<Backspace>");
  await sleep(DELAY_MS / 3);
  assert.deepEqual(page.shown, ["normal:gx", "normal:g"]);
});

test("a new keymap cancels a pending panel and hides one that is up", async () => {
  const pending = make_page(DELAY_MS);
  pending.flow.handle_token_("g");
  pending.flow.set_matcher_(create_matcher(keymap));
  await sleep(DELAY_MS + 40);
  assert.deepEqual(pending.shown, []);

  const up = make_page(DELAY_MS);
  up.flow.handle_token_("g");
  await sleep(DELAY_MS + 40);
  assert.equal(up.is_up(), true);
  up.flow.set_matcher_(create_matcher(keymap));
  assert.equal(up.is_up(), false);
});

test("a prefix whose answer is pending or draws nothing leaves the next prefix on the full delay", async () => {
  const drawn_of: (() => void)[] = [];
  const asked: string[] = [];
  const follow = create_which_key_timer(() => DELAY_MS, (prefix, _is_current, drawn) => {
    if (!prefix) return;
    asked.push(prefix.typed_.join(""));
    drawn_of.push(drawn);
  });
  follow({ mode: "normal", typed_: ["g"] });
  await sleep(DELAY_MS + 40);
  // The answer never drew, so the ask is still pending or came back empty.
  follow({ mode: "normal", typed_: ["g", "x"] });
  await sleep(DELAY_MS / 3);
  assert.deepEqual(asked, ["g"]);
  await sleep(DELAY_MS + 40);
  assert.deepEqual(asked, ["g", "gx"]);
  drawn_of[1]?.();
  follow({ mode: "normal", typed_: ["g", "x", "x"] });
  await sleep(DELAY_MS / 3);
  assert.deepEqual(asked, ["g", "gx", "gxx"]);
});

test("a prefix on the skip list opens no panel by itself, and only an exact match counts", async () => {
  const page = make_page(DELAY_MS, ["g"]);
  page.flow.handle_token_("g");
  await sleep(DELAY_MS + 40);
  assert.deepEqual(page.shown, []);
  page.flow.handle_token_("x");
  await sleep(DELAY_MS + 40);
  assert.deepEqual(page.shown, ["normal:gx"]);
});

test("a skipped prefix still finishes its sequence", async () => {
  const page = make_page(DELAY_MS, ["g"]);
  page.flow.handle_token_("g");
  page.flow.handle_token_("g");
  assert.deepEqual(page.ran, [["top", undefined]]);
});

test("an entry of a longer prefix leaves the shorter one on the delay", async () => {
  const page = make_page(DELAY_MS, ["gx"]);
  page.flow.handle_token_("g");
  await sleep(DELAY_MS + 40);
  assert.deepEqual(page.shown, ["normal:g"]);
});

test("Backspace still shows the parent group when that group is on the skip list", async () => {
  const page = make_page(DELAY_MS, ["g"]);
  page.flow.handle_token_("g");
  page.flow.handle_token_("x");
  await sleep(DELAY_MS + 40);
  assert.deepEqual(page.shown, ["normal:gx"]);
  page.flow.handle_token_("<Backspace>");
  await sleep(DELAY_MS / 3);
  assert.deepEqual(page.shown, ["normal:gx", "normal:g"]);
});

test("a panel that is up follows the next prefix key even when that prefix is on the skip list", async () => {
  const page = make_page(DELAY_MS, ["gx"]);
  page.flow.handle_token_("g");
  await sleep(DELAY_MS + 40);
  page.flow.handle_token_("x");
  await sleep(DELAY_MS / 3);
  assert.deepEqual(page.shown, ["normal:g", "normal:gx"]);
});

test("a held prefix opens the panel even when the delay is zero", async () => {
  const shown: string[] = [];
  const follow = create_which_key_timer(() => 0, (prefix) => void (prefix && shown.push(prefix.typed_.join(""))));
  follow({ mode: "normal", typed_: ["z"] }, true);
  await sleep(5);
  assert.deepEqual(shown, []);
  follow({ mode: "normal", typed_: ["z"], held_: true }, true);
  await sleep(5);
  assert.deepEqual(shown, ["z"]);
});
