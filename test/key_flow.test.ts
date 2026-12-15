// The hold in the key flow: Space in a group keeps it open. These cases drive its lifecycle: leaving by Escape, a key outside, a second Space, Backspace, a mode change and a lost focus.
// Then a half-typed insert sequence: the keys a break or the timeout ends type as text, as in vim, and every way out that leaves the field drops them.
import assert from "node:assert/strict";
import { test } from "node:test";
import { create_key_flow } from "../src/content/key_flow.ts";
import type { PendingPrefix } from "../src/content/key_flow.ts";
import { create_mode_state } from "../src/content/mode_state.ts";
import { compile_keymap, create_matcher, event_to_token } from "../src/shared/keys/index.ts";
import { merge_keymaps, default_layer_of } from "../src/background/keymap_merge.ts";
import type { KeymapConfig } from "../src/shared/index.ts";

const KEYMAP: KeymapConfig = { normal: { tgx: { id: "deep" }, ti: { id: "t.i" }, zi: { id: "zoom.in" }, zo: { id: "zoom.out" }, J: { id: "tab.next" }, i: { id: "mode.insert" }, "<Escape>": { id: "esc" } }, tab_visual: { j: { id: "range.extend" }, d: { id: "tab.close" }, yy: { id: "tab.copy" }, "<Escape>": { id: "mode.escape" } }, mode_parents: { tab_visual: { parent: "normal", leave: true } } };

function make_hold_flow(on_leaf?: (id: string, state: ReturnType<typeof create_mode_state>) => void) {
  const state = create_mode_state();
  const ran: string[] = [];
  const panels: (PendingPrefix | undefined)[] = [];
  const flow = create_key_flow({
    in_editable_field_: () => false,
    user_input_seen_: () => false,
    blur_window_open_: () => false,
    escape_to_page_: () => false,
    get_mode_: state.get_mode_,
    take_pass_next_: state.take_pass_next_, take_once_: state.take_once_,
    run_leaf_: (leaf) => void (ran.push(String(leaf.steps[0]?.invocation.id)), on_leaf?.(String(leaf.steps[0]?.invocation.id), state)),
    leave_insert_: () => state.escape(),
    is_loading_: () => false,
    loading_sink_bundles_: () => [],
    sink_of_: () => undefined,
    on_prefix_: (prefix) => void panels.push(prefix),
  });
  state.listen(() => flow.reset_sequence_());
  const { compiled } = compile_keymap(merge_keymaps(KEYMAP, {}), {}, () => ({ ok: true }) as never, undefined, default_layer_of(KEYMAP, {}));
  flow.set_matcher_(create_matcher(compiled));
  return { state, ran, panels, flow, matcher: create_matcher(compiled), type: (...tokens: string[]) => tokens.map((token) => flow.handle_token_(token)) };
}

test("Space opens the panel at once and each leaf runs with the panel kept", () => {
  const { ran, panels, type } = make_hold_flow();
  assert.deepEqual(type("z", "<Space>", "i", "i", "o"), ["cancel", "cancel", "cancel", "cancel", "cancel"]);
  assert.deepEqual(ran, ["zoom.in", "zoom.in", "zoom.out"]);
  assert.deepEqual(panels.at(-1), { mode: "normal", typed_: ["z"], held_: true });
  assert.equal(panels.filter((panel) => panel === undefined).length, 1, "no hide between the leaves");
});

test("Escape leaves the hold, and the next key starts from the root", () => {
  const { ran, panels, type } = make_hold_flow();
  type("z", "<Space>", "i", "<Escape>");
  assert.equal(panels.at(-1), undefined);
  type("i");
  assert.deepEqual(ran, ["zoom.in", "esc", "mode.insert"]);
});

test("a key outside the group ends the hold and runs as a first key", () => {
  const { ran, panels, type } = make_hold_flow();
  type("z", "<Space>", "J", "o");
  assert.deepEqual(ran, ["tab.next"]);
  assert.equal(panels.at(-1), undefined);
});

test("a second Space ends the hold and the page does not scroll", () => {
  const { panels, flow, type } = make_hold_flow();
  type("z", "<Space>");
  assert.equal(flow.handle_token_("<Space>"), "cancel");
  assert.equal(panels.at(-1), undefined);
  assert.equal(flow.handle_token_("<Space>"), "pass");
});

test("Backspace in a hold ends the hold and keeps the group", () => {
  const { ran, panels, type } = make_hold_flow();
  type("z", "<Space>", "i", "<Backspace>");
  assert.deepEqual(panels.at(-1), { mode: "normal", typed_: ["z"] });
  type("o");
  assert.deepEqual(ran, ["zoom.in", "zoom.out"]);
  type("o");
  assert.deepEqual(ran, ["zoom.in", "zoom.out"], "the group closed after one leaf");
});

test("a mode change ends the hold, so the next normal key does not land in the old group", () => {
  const { state, ran, type } = make_hold_flow();
  type("z", "<Space>", "i");
  state.set_mode_("hint");
  state.set_mode_("normal");
  type("o");
  assert.deepEqual(ran, ["zoom.in"]);
});

test("losing the focus to another frame ends the hold", () => {
  const { ran, panels, flow, type } = make_hold_flow();
  type("z", "<Space>");
  flow.end_hold_();
  assert.equal(panels.at(-1), undefined);
  type("i");
  assert.deepEqual(ran, ["mode.insert"]);
});

test("a lost focus with no hold leaves a half-typed sequence alone", () => {
  const { ran, flow, type } = make_hold_flow();
  type("z");
  flow.end_hold_();
  type("i");
  assert.deepEqual(ran, ["zoom.in"]);
});

test("a mode change inside run_leaf_ ends the hold and shows no panel again", () => {
  const { ran, panels, type } = make_hold_flow((id, state) => id === "zoom.in" && state.set_mode_("hint"));
  type("z", "<Space>", "i");
  assert.equal(panels.at(-1), undefined);
  type("o");
  assert.deepEqual(ran, ["zoom.in"]);
});

test("a second Space inside a nested group of a hold ends the hold", () => {
  const { flow, panels, type } = make_hold_flow();
  type("t", "<Space>", "g");
  assert.equal(flow.handle_token_("<Space>"), "cancel");
  assert.equal(panels.at(-1), undefined);
});

test("Backspace in a nested group of a hold keeps the outer group and no hold", () => {
  const { ran, panels, type } = make_hold_flow();
  type("t", "<Space>", "g", "<Backspace>");
  assert.deepEqual(panels.at(-1), { mode: "normal", typed_: ["t"] });
  type("i", "i");
  assert.deepEqual(ran, ["t.i", "mode.insert"], "the group closed after one leaf");
});

test("the auto-repeat of the Space that opened a hold does not end it", () => {
  const { ran, flow, type } = make_hold_flow();
  type("z", "<Space>");
  assert.equal(flow.handle_token_("<Space>", true), "cancel");
  type("i");
  assert.deepEqual(ran, ["zoom.in"]);
});

test("a typed count shows in the pending prefix, bare or with keys, and the hold keeps its group", () => {
  const { panels, type } = make_hold_flow();
  type("3");
  assert.deepEqual(panels.at(-1), { mode: "normal", typed_: [], count_: 3 });
  type("z");
  assert.deepEqual(panels.at(-1), { mode: "normal", typed_: ["z"], count_: 3 });
  type("<Escape>", "z", "<Space>");
  assert.deepEqual(panels.at(-1), { mode: "normal", typed_: ["z"], held_: true });
});

test("Backspace after a count and a prefix key keeps the count on show", () => {
  const { panels, type } = make_hold_flow();
  type("3", "z", "<Backspace>");
  assert.deepEqual(panels.at(-1), { mode: "normal", typed_: [], count_: 3 });
  type("<Backspace>");
  assert.equal(panels.at(-1), undefined);
});

test("in normal mode a key a group does not bind still runs as a first key", () => {
  const { ran, type } = make_hold_flow();
  type("z", "J");
  assert.deepEqual(ran, ["tab.next"]);
});

const INSERT_KEYMAP: KeymapConfig = {
  normal: { zi: { id: "zoom.in" } },
  insert: { zq: { id: "insert.zq" }, abc: { id: "insert.abc" }, "y<Space>q": { id: "insert.space" }, "<C-x>s": { id: "insert.chord" }, "jg": { id: "insert.group_j" }, "jh": { id: "insert.group_h" }, jab: { id: "insert.jab" }, jcd: { id: "insert.jcd" } },
  browser: { "<A-j>": { id: "tab.next" } },
};

function make_insert_flow(settings: { timeout?: boolean; timeoutlen?: number } = {}, escape_to_page = false) {
  const state = create_mode_state();
  const ran: string[] = [];
  const typed_text: string[] = [];
  const panels: (PendingPrefix | undefined)[] = [];
  // Each entry is a typed text or the decision of a key, in the order they reach the field.
  const order: string[] = [];
  // `on_type` runs inside the typing, as a page's input handler does.
  const flags: { in_field: boolean; on_type?: (() => void) | undefined } = { in_field: true };
  const flow = create_key_flow({
    in_editable_field_: () => flags.in_field,
    user_input_seen_: () => true,
    blur_window_open_: () => false,
    escape_to_page_: () => escape_to_page,
    get_mode_: state.key_mode_,
    take_pass_next_: state.take_pass_next_,
    take_once_: state.take_once_,
    run_leaf_: (leaf) => void ran.push(String(leaf.steps[0]?.invocation.id)),
    leave_insert_: () => state.escape(),
    is_loading_: () => false,
    loading_sink_bundles_: () => [],
    sink_of_: () => undefined,
    on_prefix_: (prefix) => void panels.push(prefix),
    type_text_: (text) => void (typed_text.push(text), order.push(`text ${text}`), flags.on_type?.()),
  });
  state.listen(() => flow.reset_sequence_());
  const { compiled } = compile_keymap(merge_keymaps(INSERT_KEYMAP, {}), settings, () => ({ ok: true }) as never, undefined, default_layer_of(INSERT_KEYMAP, {}));
  flow.set_matcher_(create_matcher(compiled), compiled.modes.browser);
  flow.set_timeoutlen_(compiled.timeoutlen);
  state.set_mode_("insert");
  const type = (...tokens: string[]) =>
    tokens.map((token) => {
      const decision = flow.handle_token_(token);
      order.push(`${token} ${decision}`);
      return decision;
    });
  return { state, ran, typed_text, panels, order, flags, flow, type };
}

test("a key that breaks an insert sequence types the held key first, then reaches the field", () => {
  const { typed_text, order, ran, panels, type } = make_insert_flow();
  assert.deepEqual(type("x", "z", "w"), ["pass", "cancel", "pass"]);
  assert.deepEqual(typed_text, ["z"]);
  assert.deepEqual(order, ["x pass", "z cancel", "text z", "w pass"]);
  assert.deepEqual(ran, []);
  assert.equal(panels.at(-1), undefined);
});

test("zzq types one z and then matches, as vim's jjk does", () => {
  const { typed_text, ran, type } = make_insert_flow();
  assert.deepEqual(type("z", "z", "q"), ["cancel", "cancel", "cancel"]);
  assert.deepEqual(typed_text, ["z"]);
  assert.deepEqual(ran, ["insert.zq"]);
});

test("a completed insert sequence types nothing, also after the timeout", (context) => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const { typed_text, ran, type } = make_insert_flow();
  type("z");
  context.mock.timers.tick(999);
  type("q");
  context.mock.timers.tick(5000);
  assert.deepEqual(typed_text, []);
  assert.deepEqual(ran, ["insert.zq"]);
});

test("a break deep in a sequence types every held key, and a break that leaves a new prefix restarts the wait", (context) => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const { typed_text, type, panels } = make_insert_flow();
  type("a", "b", "z");
  assert.deepEqual(typed_text, ["ab"]);
  assert.deepEqual(panels.at(-1), { mode: "insert", typed_: ["z"] });
  context.mock.timers.tick(1000);
  assert.deepEqual(typed_text, ["ab", "z"], "the second prefix types once, after its own wait");
  context.mock.timers.tick(5000);
  assert.deepEqual(typed_text, ["ab", "z"]);
});

test("Space types as a space, and a chord in the held keys types nothing", () => {
  const { typed_text, type } = make_insert_flow();
  type("y", "<Space>", "w");
  assert.deepEqual(typed_text, ["y "]);
  type("<C-x>", "w");
  assert.deepEqual(typed_text, ["y "], "no empty insert, which would delete a selection");
});

test("Escape after a held key types it and then leaves insert mode, as vim's j<Esc> does", () => {
  const { typed_text, order, state, type } = make_insert_flow();
  type("z", "<Escape>");
  assert.deepEqual(typed_text, ["z"]);
  assert.deepEqual(order, ["z cancel", "text z", "<Escape> pass"]);
  assert.equal(state.get_mode_(), "normal");
});

test("an Escape the site gives the page types the held key first", () => {
  const { typed_text, order, type } = make_insert_flow({}, true);
  type("z", "<Escape>");
  assert.deepEqual(typed_text, ["z"]);
  assert.deepEqual(order, ["z cancel", "text z", "<Escape> pass"]);
});

test("a browser chord after a held key types the key and runs the chord", (context) => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const { typed_text, order, ran, type } = make_insert_flow();
  type("z", "<A-j>");
  assert.deepEqual(ran, ["tab.next"]);
  assert.deepEqual(order, ["z cancel", "text z", "<A-j> cancel"]);
  context.mock.timers.tick(5000);
  assert.deepEqual(typed_text, ["z"]);
});

test("Backspace on a held key types nothing, as vim's j<BS> does", (context) => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const { typed_text, panels, type } = make_insert_flow();
  type("z", "<Backspace>");
  context.mock.timers.tick(5000);
  assert.deepEqual(typed_text, []);
  assert.equal(panels.at(-1), undefined);
});

test("Backspace in a longer sequence keeps the shorter prefix and its own wait", (context) => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const { typed_text, type } = make_insert_flow();
  type("a", "b");
  context.mock.timers.tick(900);
  type("<Backspace>");
  context.mock.timers.tick(999);
  assert.deepEqual(typed_text, []);
  context.mock.timers.tick(1);
  assert.deepEqual(typed_text, ["a"]);
});

test("a lone held key types once the timeout passes, and the next key starts fresh", (context) => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const { typed_text, panels, ran, type } = make_insert_flow();
  type("z");
  context.mock.timers.tick(999);
  assert.deepEqual(typed_text, []);
  context.mock.timers.tick(1);
  assert.deepEqual(typed_text, ["z"]);
  assert.equal(panels.at(-1), undefined);
  assert.deepEqual(type("q"), ["pass"]);
  assert.deepEqual(ran, []);
});

test("each key of the sequence restarts the timeout, as vim restarts timeoutlen", (context) => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const { typed_text, ran, type } = make_insert_flow();
  type("a");
  context.mock.timers.tick(600);
  type("b");
  context.mock.timers.tick(600);
  assert.deepEqual(typed_text, []);
  context.mock.timers.tick(400);
  assert.deepEqual(typed_text, ["ab"]);
  type("c");
  assert.deepEqual(ran, [], "c after the timeout is a fresh key");
});

test("a custom timeoutlen sets the wait", (context) => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const { typed_text, type } = make_insert_flow({ timeoutlen: 200 });
  type("z");
  context.mock.timers.tick(199);
  assert.deepEqual(typed_text, []);
  context.mock.timers.tick(1);
  assert.deepEqual(typed_text, ["z"]);
});

test("with timeout off a held key waits for the next key, as vim's notimeout does", (context) => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const { typed_text, ran, type } = make_insert_flow({ timeout: false });
  type("z");
  context.mock.timers.tick(10_000);
  assert.deepEqual(typed_text, []);
  type("q");
  assert.deepEqual(ran, ["insert.zq"]);
  type("z", "w");
  assert.deepEqual(typed_text, ["z"], "a break still types the held key");
});

test("a mode change while the timeout runs drops the held key", (context) => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const { typed_text, state, panels, type } = make_insert_flow();
  type("z");
  state.set_mode_("normal");
  context.mock.timers.tick(5000);
  assert.deepEqual(typed_text, []);
  assert.equal(panels.at(-1), undefined);
});

test("a lost window focus while the timeout runs drops the held key", (context) => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const { typed_text, flow, ran, type } = make_insert_flow();
  type("z");
  flow.end_hold_();
  context.mock.timers.tick(5000);
  assert.deepEqual(typed_text, []);
  type("q");
  assert.deepEqual(ran, [], "the sequence is gone");
});

test("a field that lost the focus when the timeout fires gets nothing", (context) => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const { typed_text, flags, panels, type } = make_insert_flow();
  type("z");
  flags.in_field = false;
  context.mock.timers.tick(1000);
  assert.deepEqual(typed_text, []);
  assert.equal(panels.at(-1), undefined);
});

test("normal mode sequences never time out", (context) => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const { typed_text, ran, state, flags, panels, type } = make_insert_flow();
  state.set_mode_("normal");
  flags.in_field = false;
  type("z");
  context.mock.timers.tick(10_000);
  assert.deepEqual(panels.at(-1), { mode: "normal", typed_: ["z"] });
  type("i");
  assert.deepEqual(ran, ["zoom.in"]);
  assert.deepEqual(typed_text, []);
});

test("a hold opened in insert mode stays open past the timeout", (context) => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const { typed_text, ran, panels, type } = make_insert_flow();
  type("j", "<Space>");
  context.mock.timers.tick(10_000);
  assert.deepEqual(typed_text, []);
  assert.deepEqual(panels.at(-1), { mode: "insert", typed_: ["j"], held_: true });
  type("g");
  assert.deepEqual(ran, ["insert.group_j"]);
});

test("a key that ends an insert hold types nothing, because the hold ran a leaf of its group", () => {
  for (const last of ["x", "<Escape>"]) {
    const { typed_text, ran, type } = make_insert_flow();
    type("j", "<Space>", "g", last);
    assert.deepEqual(ran, ["insert.group_j"]);
    assert.deepEqual(typed_text, [], `j typed again after ${last}`);
  }
});

test("on a non-Latin layout the held key types the letter the user typed, not its Latin stand-in", (context) => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const { typed_text, ran, flow } = make_insert_flow();
  // A Russian layout: о sits on the J key, ы on the S key, я on the Z key and й on the Q key.
  flow.handle_token_("о", false, undefined, "j");
  flow.handle_token_("ы", false, undefined, "s");
  assert.deepEqual(typed_text, ["о"]);
  flow.handle_token_("я", false, undefined, "z");
  context.mock.timers.tick(1000);
  assert.deepEqual(typed_text, ["о", "я"]);
  flow.handle_token_("я", false, undefined, "z");
  flow.handle_token_("й", false, undefined, "q");
  assert.deepEqual(ran, ["insert.zq"], "the Latin stand-in still matches");
});

test("Backspace keeps the typed letters of the shorter prefix", (context) => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const { typed_text, flow } = make_insert_flow();
  // ф sits on the A key and и on the B key.
  flow.handle_token_("ф", false, undefined, "a");
  flow.handle_token_("и", false, undefined, "b");
  flow.handle_token_("<Backspace>");
  context.mock.timers.tick(1000);
  assert.deepEqual(typed_text, ["ф"]);
});

test("a lost window focus drops a held insert key with timeout off too", () => {
  const { typed_text, ran, flow, type } = make_insert_flow({ timeout: false });
  type("z");
  flow.end_hold_();
  assert.deepEqual(type("q"), ["pass"]);
  assert.deepEqual(ran, []);
  assert.deepEqual(typed_text, []);
});

test("the field of a held insert key losing the focus drops the key, while a normal mode prefix stays", (context) => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const { typed_text, ran, state, flags, flow, type } = make_insert_flow();
  type("z");
  flow.field_left_();
  context.mock.timers.tick(5000);
  assert.deepEqual(typed_text, []);
  assert.deepEqual(type("q"), ["pass"]);
  state.set_mode_("normal");
  flags.in_field = false;
  type("z");
  flow.field_left_();
  type("i");
  assert.deepEqual(ran, ["zoom.in"]);
});

test("Backspace that ends an insert hold keeps the group's typed key, so the next key types it", () => {
  const { typed_text, type } = make_insert_flow();
  type("j", "<Space>", "<Backspace>", "x");
  assert.deepEqual(typed_text, ["j"]);
});

test("a letter outside the BMP held through the layout fallback types as itself", () => {
  const deseret = event_to_token({ key: "\u{10428}", code: "KeyJ", ctrlKey: false, altKey: false, shiftKey: false, metaKey: false });
  assert.equal(deseret, "\u{10428}", "one code point is a plain key, not a named one");
  const { typed_text, flow } = make_insert_flow();
  flow.handle_token_(deseret!, false, undefined, "j");
  flow.handle_token_("w");
  assert.deepEqual(typed_text, ["\u{10428}"]);
});

test("a page that moves the focus while the held key types restarts the breaking key in the new field", () => {
  const { typed_text, ran, flags, flow, type } = make_insert_flow();
  flags.on_type = () => flow.field_left_();
  type("z", "a");
  flags.on_type = undefined;
  type("b", "c");
  assert.deepEqual(typed_text, ["z"]);
  assert.deepEqual(ran, ["insert.abc"]);
});

test("a two-key leaf run in an insert hold keeps the typed keys in line for Backspace", () => {
  const { typed_text, ran, type } = make_insert_flow();
  type("j", "<Space>", "a", "b", "c", "<Backspace>", "x");
  assert.deepEqual(ran, ["insert.jab"]);
  assert.deepEqual(typed_text, ["j"]);
});
