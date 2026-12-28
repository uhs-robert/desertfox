// Macros of vim mode without a page: the session over a plain box, the keys a recording gets and their replay.
import assert from "node:assert/strict";
import { test } from "node:test";
import { create_session } from "../../src/shared/vim_session/session.ts";
import { create_vim_macro, joined_vim_keys, MAX_VIM_KEYS_CHARS } from "../../src/shared/vim_session/vim_macro.ts";
import { create_insert_press } from "../../src/shared/vim_session/vim_insert_replay.ts";
import type { Register } from "../../src/shared/vim_edit/index.ts";
import { plain_box } from "../support/plain_box.ts";

function setup(text: string, { caret = 0, secret = false, registers = {} as Record<string, Register>, on_input = () => {}, is_secret = () => secret } = {}) {
  const { box, exec } = plain_box(text, caret, () => on_input());
  const page = { field: box as typeof box | undefined, mode: "vim" };
  const recorded: string[] = [];
  const handed: string[][] = [];
  const toasts: string[] = [];
  const reads: string[] = [];
  const macro = create_vim_macro({
    session_: () => session,
    vim_field_: () => page.mode === "vim" && page.field,
    press_insert_key_: (key) => press(session.open_insert_()!, key),
    record_: (keys) => void recorded.push(keys),
    hand_back_: (keys) => void handed.push([...keys]),
  });
  const session = create_session<object>({
    key_read_: macro.key_read_,
    mouse_took_: macro.mouse_took_,
    focused_: () => page.field ?? null,
    as_box_: (field) => (field as typeof box | null) ?? undefined,
    is_secret_: is_secret,
    show_toast_: (message) => void toasts.push(message),
    set_mode_: (mode) => void (page.mode = mode),
    set_part_: () => {},
    block: () => undefined,
    indent: () => ({ width: 2, expand: true }),
    load_block_: () => undefined,
    hold_keys_: () => {},
    drop_held_: () => {},
    read_register_: async (name) => (reads.push(name), registers[name]),
    write_registers_: (wrote) => wrote.forEach(({ name, register }) => (registers[name] = register)),
    exec,
  });
  const press = create_insert_press({ exec_: exec, enter_: () => false, is_editor_: () => false });
  session.start();
  return { box, page, session, macro, recorded, handed, toasts, reads };
}

test("a command is recorded once, when it completes, with its count and register", async () => {
  const { session, macro, recorded } = setup("one two three four");
  session.run(["d"], undefined, 2);
  assert.deepEqual(recorded, [], "the operator alone is no command");
  macro.on_token_("w");
  await session.run(["y"], "a", undefined);
  macro.on_token_("w");
  session.run(["f", " "], undefined, undefined);
  assert.deepEqual(recorded, ["2 d w", '" a y w', "f <Space>"]);
});

test("an operator that the mode's end drops is not recorded, and neither is it put before the next command", () => {
  const { session, recorded } = setup("one two");
  session.run(["d"], undefined, undefined);
  session.exit();
  session.start();
  session.run(["x"], undefined, undefined);
  assert.deepEqual(recorded, ["x"]);
});

const GAP_MESSAGE = "Macro stopped: a character from a secret field was not recorded";

test("a secret field records a gap, and never the character, for each command that takes a typed one", () => {
  const { session, macro, recorded } = setup("abcabcabc", { secret: true });
  for (const key of ["f", "t"]) session.run([key, "c"], undefined, undefined);
  session.run(["d"], "a", 2);
  for (const key of ["f", "c"]) macro.on_token_(key);
  session.run(["r", "Z"], undefined, undefined);
  session.run(["R"], undefined, undefined);
  for (const key of ["s", "e", "<Backspace>", "<Escape>"]) macro.on_token_(key);
  assert.deepEqual(recorded, ["<Secret>", "<Secret>", "<Secret>", "<Secret>", "<Secret>"], "one gap for a whole Replace run, so its length stays out");
  recorded.length = 0;
  session.run(["v"], undefined, undefined);
  for (const key of ["F", "a", "r", "Q"]) macro.on_token_(key);
  session.run(["x"], undefined, undefined);
  assert.deepEqual(recorded, ["v", "<Secret>", "<Secret>", "x"]);
});

test("a Replace run whose field turns secret gets one gap, at its first left-out key", () => {
  for (const typed of [["a", "b", "c", "<Escape>"], ["a", "<Escape>"]]) {
    let secret = false;
    const { session, macro, recorded } = setup("abcdefgh", { is_secret: () => secret });
    session.run(["R"], undefined, undefined);
    for (const key of typed) {
      macro.on_token_(key);
      secret = true;
    }
    session.run(["x"], undefined, undefined);
    assert.deepEqual(recorded, ["R", "a", "<Secret>", "x"]);
    // The next run in the field gets its own.
    recorded.length = 0;
    session.run(["R"], undefined, undefined);
    for (const key of ["z", "<Escape>"]) macro.on_token_(key);
    assert.deepEqual(recorded, ["<Secret>"]);
  }
});

test("a command that is cancelled before its character leaves no gap", () => {
  const { session, macro, recorded } = setup("abcabc", { secret: true });
  session.run(["d"], undefined, undefined);
  for (const key of ["f", "<Escape>"]) macro.on_token_(key);
  session.run(["x"], undefined, undefined);
  assert.deepEqual(recorded, ["x"]);
});

test("a replay stops at a gap, out of visual mode and with a message, and runs nothing after it", async () => {
  const cases: [keys: string, replayed: string][] = [
    ["v f - d", "abc-def"],
    ["v t - d", "abc-def"],
    ["$ v F - d", "abc-def"],
    ["d f - x", "abc-def"],
    ["r Z $ x", "abc-def"],
    ["R Z Z <Escape> x", "abc-def"],
    ["f - d ; x", "abc-def"],
    ["x f - l .", "bc-def"],
    ["d f - u", "abc-def"],
    ["c f - <Escape> x", "abc-def"],
  ];
  for (const [keys, replayed] of cases) {
    const live = setup("abc-def", { secret: true });
    for (const key of keys.split(" ")) live.session.run([key], undefined, undefined);
    const again = setup("abc-def", { secret: true });
    assert.deepEqual(await again.macro.replay_(live.recorded.join(" ")), { ok: false, message: GAP_MESSAGE }, keys);
    assert.deepEqual([again.box.value, again.session.peek_().mode], [replayed, "normal"], keys);
  }
});

test("a replay that stops at a gap inside a Replace run leaves Replace mode", async () => {
  const { box, macro, session } = setup("abc-def", { secret: true });
  assert.deepEqual(await macro.replay_("R z <Secret> x"), { ok: false, message: GAP_MESSAGE });
  assert.deepEqual([box.value, session.peek_().mode], ["zbc-def", "normal"]);
});

test("a macro with no gap replays as before, in a secret field too", async () => {
  const { box, macro } = setup("abc-def", { secret: true });
  assert.deepEqual(await macro.replay_("v d"), { ok: true });
  assert.equal(box.value, "bc-def");
});

test("a command that is left out on a mouse selection still records the insert it entered", () => {
  const mouse = setup("one two three");
  mouse.box.setSelectionRange(4, 7);
  mouse.session.mouse_up_();
  mouse.session.run(["c"], undefined, undefined);
  assert.deepEqual([mouse.page.mode, mouse.recorded], ["insert", ["i"]]);
});

test("commands on a mouse selection stay out, and a visual mode that was recorded is closed", () => {
  const { box, session, macro, recorded } = setup("one two three");
  const drag = () => (box.setSelectionRange(4, 7), session.mouse_up_());
  drag();
  session.run(["l"], undefined, undefined);
  macro.on_token_("d");
  session.run(["x"], undefined, undefined);
  assert.deepEqual(recorded, ["x"]);
  session.run(["v"], undefined, undefined);
  drag();
  macro.on_token_("d");
  session.run(["x"], undefined, undefined);
  assert.deepEqual(recorded, ["x", "v", "<Escape>", "x"]);
});

test("a replay runs the keys as typed and records none of them", async () => {
  const { box, macro, recorded } = setup("one two three four");
  assert.deepEqual(await macro.replay_("2 d w v e d"), { ok: true });
  assert.deepEqual([box.value, recorded], [" four", []]);
  assert.deepEqual(await setup("a b").macro.replay_("f <Space>"), { ok: true });
});

test("a replay reads the store for a named register, a put and a repeated put", async () => {
  const registers = { a: { text: "A", linewise: false }, '"': { text: "U", linewise: false } };
  const { box, macro, reads } = setup("x", { registers });
  assert.deepEqual(await macro.replay_('" a p . p'), { ok: true });
  assert.equal(box.value, "xAAU");
  assert.deepEqual(reads, ["a", "a", "a", '"']);
});

test("a key that finds nothing ends the replay with no message, and live typing shows no toast for it", async () => {
  const { box, session, macro, toasts } = setup("one two");
  assert.deepEqual(await macro.replay_("x f Z x"), { ok: false, message: "" });
  assert.equal(box.value, "ne two");
  assert.deepEqual(session.run(["f", "Z"], undefined, undefined), { ok: true });
  session.run(["d"], undefined, undefined);
  assert.equal(macro.on_token_("k"), "handled");
  await Promise.resolve();
  assert.deepEqual(toasts, []);
  assert.deepEqual(await macro.replay_("x"), { ok: true }, "the live failure does not count for the next replay");
});

test("a replay with no field, or whose edit takes the focus or the mode away, stops with a message", async () => {
  const refusal = { ok: false, message: "Macro needs Vim editing in a field" };
  const none = setup("one");
  none.page.field = undefined;
  assert.deepEqual(await none.macro.replay_("x"), refusal);
  assert.equal(none.box.value, "one");

  const other = plain_box("other");
  const moved = setup("one", { on_input: () => void (moved.page.field = other.box) });
  assert.deepEqual(await moved.macro.replay_("x x"), refusal);
  assert.deepEqual([moved.box.value, other.box.value], ["ne", "other"]);

  const inserted = setup("one");
  assert.deepEqual(await inserted.macro.replay_("i x"), refusal);
  assert.equal(inserted.box.value, "one");
  assert.deepEqual(inserted.recorded, [], "the replay's own insert key");
});

test("q and @ in visual mode go back to the keymap with their count, and stay arguments and text elsewhere", () => {
  const { session, macro, handed, recorded } = setup("a@b@c qq");
  session.run(["v"], undefined, undefined);
  assert.equal(macro.on_token_("3"), "handled");
  assert.equal(macro.on_token_("@"), "handled");
  assert.deepEqual(handed, [["3", "<@>"]]);
  assert.deepEqual([macro.on_token_("3"), macro.on_token_("<@>")], ["pass", "pass"]);
  assert.equal(session.peek_().mode, "visual");
  // The count is gone, so this moves by one.
  macro.on_token_("l");
  macro.on_token_("f");
  macro.on_token_("@");
  assert.deepEqual(recorded, ["v", "l", "f @"]);
  assert.equal(handed.length, 1);
  macro.on_token_("q");
  assert.deepEqual(handed[1], ["<q>"]);
});

test("insert keys run in the open insert only, and Escape gives `.` the text they typed", async () => {
  const { box, page, session, macro } = setup("one two");
  assert.deepEqual(await macro.replay_("x", true), { ok: false, message: "Macro needs Vim editing in a field" });
  assert.equal(box.value, "one two");
  await macro.replay_("c w");
  assert.deepEqual(await macro.replay_("a b c <Backspace> d", true), { ok: true });
  assert.equal(box.value, "abd two");
  page.mode = "vim";
  session.start(true);
  assert.deepEqual(await macro.replay_("w ."), { ok: true });
  assert.equal(box.value, "abd abd");
});

test("an insert key with no effect, or whose edit takes the field away, stops the replay with a message", async () => {
  const stopped = setup("one");
  await stopped.macro.replay_("i");
  assert.deepEqual(await stopped.macro.replay_("a <Tab> b", true), { ok: false, message: "Macro stopped at <Tab>" });
  assert.equal(stopped.box.value, "aone");
  const gone = setup("one", { on_input: () => void (gone.page.field = undefined) });
  await gone.macro.replay_("i");
  assert.deepEqual(await gone.macro.replay_("a b", true), { ok: false, message: "Macro needs Vim editing in a field" });
  assert.equal(gone.box.value, "aone");
});

test("an insert key that throws ends the replay, and the user's next commands are recorded", async () => {
  const { box, session, macro, recorded } = setup("one");
  await macro.replay_("i");
  const value = Object.getOwnPropertyDescriptor(box, "value")!;
  Object.defineProperty(box, "value", { get: () => { throw new Error("the editor is gone"); }, configurable: true });
  await assert.rejects(macro.replay_("x", true));
  Object.defineProperty(box, "value", value);
  session.start();
  session.run(["l"], undefined, undefined);
  assert.deepEqual(recorded, ["l"]);
});

test("steps join up to the size of one step, and never across modes or other commands", () => {
  const keys = (text: string, mode = "vim") => ({ id: "vim.keys", args: { mode, keys: text } });
  assert.deepEqual(joined_vim_keys(keys("d w"), keys("x")), keys("d w x"));
  assert.equal(joined_vim_keys(keys("x", "insert"), keys("x")), undefined);
  assert.equal(joined_vim_keys({ id: "vim.enter", args: {} }, keys("x")), undefined);
  assert.equal(joined_vim_keys(undefined, keys("x")), undefined);
  assert.equal(joined_vim_keys(keys("x".repeat(MAX_VIM_KEYS_CHARS - 1)), keys("x")), undefined);
});
