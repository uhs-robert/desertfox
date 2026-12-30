// One undo for a whole macro replay, without a page: the session over plain boxes that keep a history as Firefox does, and over ones that merge, lose or lack it.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Exec, TextBox } from "../../src/shared/vim_session/direct_adapter.ts";
import { create_session } from "../../src/shared/vim_session/session.ts";
import { create_vim_macro } from "../../src/shared/vim_session/vim_macro.ts";
import { create_insert_press } from "../../src/shared/vim_session/vim_insert_replay.ts";
import { create_replay_undo } from "../../src/shared/vim_session/vim_replay_undo.ts";
import type { ReplayUndo } from "../../src/shared/vim_session/vim_replay_undo.ts";
import { plain_box } from "../support/plain_box.ts";
import { open_undo_page } from "../support/undo_page.ts";

type Field = { box: TextBox; exec: Exec; secret?: boolean; type?: (text: string) => void };

function setup(texts: string[], { wrap = (field: Field): Field => field, on_input = (_box: TextBox): void => {} } = {}) {
  let command = "";
  const fields = texts.map((text): Field => {
    const plain = plain_box(text, 0, () => {
      undo.count_(command);
      session.count_input_({ inputType: command } as InputEvent);
      on_input(plain.box);
    });
    return wrap({ box: plain.box, exec: plain.exec as Exec, type: (typed) => ((command = "insertText"), plain.type(typed)) });
  });
  const page = { field: fields[0]!, mode: "vim" };
  const exec: Exec = (name, text) => {
    undo.before_edit_();
    command = name;
    return page.field.exec(name, text);
  };
  const undo: ReplayUndo = create_replay_undo<Field>({ focused_: () => page.field, as_box_: (field) => field?.box, is_secret_: (field) => !!field.secret, session_: () => session });
  const macro = create_vim_macro({
    session_: () => session,
    vim_field_: () => page.mode === "vim" && page.field,
    press_insert_key_: (key) => press(session.open_insert_()!, key),
    record_: () => {},
    hand_back_: () => {},
  });
  const session = create_session<Field>({
    key_read_: macro.key_read_,
    focused_: () => page.field,
    as_box_: (field) => field?.box,
    is_secret_: () => !!page.field.secret,
    show_toast_: () => {},
    set_mode_: (mode) => void (page.mode = mode),
    set_part_: () => {},
    block: () => undefined,
    indent: () => ({ width: 2, expand: true }),
    load_block_: () => undefined,
    hold_keys_: () => {},
    drop_held_: () => {},
    read_register_: async () => undefined,
    write_registers_: () => {},
    exec,
  });
  const press = create_insert_press({ exec_: exec, enter_: () => false, is_editor_: () => false });
  session.start();
  // The steps of a macro: vim keys, or the insert keys after `insert:`, or the Escape between them.
  let playing = false;
  const play = async (...steps: string[]) => {
    if (!playing) undo.begin_();
    playing = true;
    for (const step of steps) {
      if (step === "Escape") ((page.mode = "vim"), session.start(true));
      else if (step.startsWith("insert:")) await macro.replay_(step.slice(7), true);
      else await macro.replay_(step);
    }
  };
  const end = () => ((playing = false), undo.end_());
  const replay = async (...steps: string[]) => (await play(...steps), end());
  const focus = (at: number) => {
    // Firefox has no field focused while `focusout` runs.
    page.field = undefined as unknown as Field;
    session.focus_left_();
    session.exit();
    page.field = fields[at]!;
    page.mode = "vim";
    session.start();
  };
  const key = (...keys: string[]) => keys.map((one) => session.run([one], undefined, undefined) as { ok: boolean; message?: string }).at(-1)!;
  const escape = () => ((page.mode = "vim"), session.start(true));
  return { fields, box: fields[0]!.box, page, undo, session, play, end, replay, focus, key, escape };
}

test("one u takes back a replay of commands, inserts, caret keys and an open Replace run, and one redo brings it back", async () => {
  const { box, replay, key } = setup(["one two three four"]);
  key("x");
  await replay("d w i", "insert:a b <Backspace> <ArrowLeft> c", "Escape", "2 x", "A", "insert:!", "Escape", "0 R z y <Escape>");
  const made = box.value;
  for (const _ of [1, 2]) {
    key("u");
    assert.equal(box.value, "ne two three four");
    key("<C-r>");
    assert.equal(box.value, made);
  }
  key("u", "u");
  assert.equal(box.value, "one two three four", "the edit before the replay is a group of its own");
  key("<C-r>", "<C-r>");
  assert.equal(box.value, made);
});

test("2u takes the replay and the edit before it", async () => {
  const { box, replay, key, session } = setup(["abcdef"]);
  key("x");
  await replay("x", "x");
  session.run(["u"], undefined, 2);
  assert.equal(box.value, "abcdef");
});

test("a text that shows again in the middle of the replay does not stop the undo, also when the replay changed nothing", async () => {
  const { box, replay, key } = setup(["abc"]);
  key("x");
  await replay("i", "insert:q <Backspace> z", "Escape");
  assert.equal(box.value, "zbc");
  key("u");
  assert.equal(box.value, "bc");
  key("u");
  assert.equal(box.value, "abc", "no step of the replay is left below");
  key("<C-r>", "<C-r>");
  assert.equal(box.value, "zbc");
  key("u");
  await replay("i", "insert:q <Backspace>", "Escape");
  assert.equal(box.value, "bc");
  key("u");
  key("u");
  assert.equal(box.value, "abc");
});

test("the user's edits after the replay are their own undo, also typing that goes on in the insert it left open", async () => {
  const { box, fields, replay, key, escape } = setup(["abc"]);
  await replay("x");
  key("x");
  key("u");
  assert.equal(box.value, "bc");
  key("u");
  assert.equal(box.value, "abc");
  await replay("x i", "insert:a <ArrowLeft> b");
  fields[0]!.type!("me");
  escape();
  assert.equal(box.value, "bmeabc");
  key("u");
  assert.equal(box.value, "babc");
  key("u");
  assert.equal(box.value, "abc");
});

test("a replay that failed or was cut short is one undo for the part it did", async () => {
  const { box, replay, key } = setup(["abc def"]);
  await replay("x x f Q");
  assert.equal(box.value, "c def");
  key("u");
  assert.equal(box.value, "abc def");
  assert.equal(key("u").message, "Nothing to undo");
});

test("a replay with only motions leaves the undo groups alone", async () => {
  const { box, replay, key, session } = setup(["abcd"]);
  session.run(["R"], undefined, undefined);
  for (const typed of ["x", "y", "<Escape>"]) session.on_token(typed);
  await replay("l l 0");
  key("u");
  assert.equal(box.value, "abcd", "the Replace run goes in one");
});

test("u in the macro: past the start of the replay, inside it, and before an edit that cuts off the redo", async () => {
  const { box, replay, key } = setup(["abcdef"]);
  key("x", "x");
  await replay("u");
  assert.equal(box.value, "bcdef");
  key("u");
  assert.equal(box.value, "cdef", "the undo of an undo");
  key("<C-r>");
  assert.equal(box.value, "bcdef");
  key("u", "u", "u");
  assert.equal(box.value, "abcdef");

  key("x");
  await replay("x x u");
  assert.equal(box.value, "cdef");
  key("u");
  assert.equal(box.value, "bcdef");
  key("u");
  assert.equal(box.value, "abcdef");

  key("x", "x");
  await replay("u $ x");
  assert.equal(box.value, "bcde");
  key("u");
  assert.equal(box.value, "cdef");
  key("<C-r>");
  assert.equal(box.value, "bcde");
});

test("each field that a replay edited gets its own undo, and the user's own groups stay out of it", async () => {
  const { fields, play, end, focus, key } = setup(["one two", "abcd"]);
  await play("d w x");
  focus(1);
  await play("x", "x");
  end();
  assert.deepEqual(fields.map(({ box }) => box.value), ["wo", "cd"]);
  key("u");
  assert.deepEqual(fields.map(({ box }) => box.value), ["wo", "abcd"]);
  focus(0);
  key("u");
  assert.deepEqual(fields.map(({ box }) => box.value), ["one two", "abcd"]);
  key("<C-r>");
  assert.equal(fields[0]!.box.value, "wo");
});

test("a text changed since the replay does not match it, and u takes one step", async () => {
  const { box, fields, replay, focus, key } = setup(["abcdef", ""]);
  await replay("x", "x");
  focus(1);
  fields[0]!.exec("insertText", "Z");
  focus(0);
  key("u");
  assert.equal(box.value, "cdef");
});

test("a page that writes the value during the replay clears the history, and u puts the text back", async () => {
  const upper = (target: TextBox): void => {
    const at = target.selectionStart!;
    if (target.value === target.value.toUpperCase()) return;
    target.value = target.value.toUpperCase();
    target.setSelectionRange(at, at);
  };
  const { box, replay, key } = setup(["ABC \u{1f600}"], { on_input: upper });
  await replay("x", "$ i", "insert:a b \u{1f601}", "Escape");
  const made = box.value;
  assert.equal(made, "BC AB\u{1f601}\u{1f600}");
  key("u");
  assert.equal(box.value, "ABC \u{1f600}");
  assert.equal(key("u").message, "Nothing to undo", "not the replay again");
  key("<C-r>");
  assert.equal(box.value, made);
  key("u");
  assert.equal(box.value, "ABC \u{1f600}");
});

test("a field that lost its history with the focus gets the text back", async () => {
  const { box, replay, focus, key } = setup(["1234", ""]);
  await replay("x", "x");
  focus(1);
  // The write and back clears the plain box's history, as the new box of a number input has none.
  const left = box.value;
  box.value = "";
  box.value = left;
  focus(0);
  key("u");
  assert.equal(box.value, "1234");
  key("<C-r>");
  assert.equal(box.value, "34");
});

// A page that fills the field at the next undo, which clears its history. So the walk finds neither text.
function filling(extra: Partial<TextBox> = {}, on_fill = (): void => {}) {
  const page = { fills: false };
  const s = setup(["12 \u{1f600}", "other"], {
    wrap: (field) => (Object.assign(field.box, extra), field),
    on_input: (box) => {
      if (!page.fills) return;
      page.fills = false;
      box.value = "0";
      on_fill();
    },
  });
  return { ...s, page_state: page };
}

test("a page that fills the field during the undo of a replay: u types the earlier text in, and redo the later one", async () => {
  const { box, replay, key, page_state, session } = filling();
  key("x");
  await replay("x", "i", "insert:z", "Escape");
  const made = box.value;
  page_state.fills = true;
  assert.equal(key("u").ok, true);
  assert.equal(box.value, "2 \u{1f600}");
  assert.equal(key("u").message, "Nothing to undo");
  page_state.fills = true;
  assert.equal(key("<C-r>").ok, true);
  assert.equal(box.value, made);
  key("u");
  key("x");
  key("u");
  assert.equal(key("u").message, "Nothing to undo");
  assert.equal(box.value, "2 \u{1f600}", "a new edit is a group of its own");
  session.exit("normal");
  session.start();
  assert.equal(key("u").message, "Nothing to undo");
  assert.equal(box.value, "2 \u{1f600}");
});

test("the undo of a replay puts the text from before the key into a rich field, and types nothing into a password field or the field the focus moved to", async () => {
  const rich = filling({ rich_: true });
  await rich.replay("x", "x");
  rich.page_state.fills = true;
  assert.match(rich.key("u").message!, /could not return/);
  assert.equal(rich.box.value, " \u{1f600}");

  const secret = filling();
  await secret.replay("x", "x");
  secret.fields[0]!.secret = true;
  secret.page_state.fills = true;
  secret.key("u");
  assert.equal(secret.box.value, "0");

  const moved: ReturnType<typeof filling> = filling({}, () => (moved.page.field = moved.fields[1]!));
  await moved.replay("x", "x");
  moved.page_state.fills = true;
  assert.match(moved.key("u").message!, /focus left/);
  assert.deepEqual(moved.fields.map(({ box }) => box.value), ["0", "other"]);
});

test("a field that turns into a password during the undo of a replay gets no text typed in, and u is one page step there", async () => {
  // The page clears the history with its own write, or an editor merged the replay into the edit before it. Both times the walk comes back to the text it started from.
  for (const [history, expected] of [["cleared", { value: "cdef", message: "Nothing to undo" }], ["merged", { value: "abcdef", message: undefined }]] as const) {
    const turned = { on: false };
    const typed: string[] = [];
    const wrap = (field: Field): Field => {
      const inner = history === "merged" ? merging().wrap(field) : field;
      const watched: Field = {
        ...inner,
        exec: (command, text) => {
          if (turned.on && command === "undo") watched.secret = true;
          if (turned.on && (command === "insertText" || command === "delete")) typed.push(command);
          return inner.exec(command, text);
        },
      };
      return watched;
    };
    const { box, fields, replay, key } = setup(["abcdef"], { wrap });
    key("x");
    await replay("x");
    if (history === "cleared") {
      box.value = "";
      box.value = "cdef";
    }
    turned.on = true;
    assert.equal(key("u").message, expected.message, history);
    assert.equal(fields[0]!.secret, true);
    assert.deepEqual(typed, [], history);
    assert.equal(box.value, expected.value, history);
  }
});

test("a page that formats the earlier text of a replay again keeps its own form", async () => {
  const { box, replay, key } = setup(["1234"], {
    on_input: (target) => {
      const text = target.value.replace(/\D/g, "").replace(/\B(?=(\d{3})+$)/g, ",");
      if (text !== target.value) target.value = text;
    },
  });
  await replay("x");
  assert.equal(box.value, "234");
  assert.match(key("u").message!, /could not return/);
  assert.equal(box.value, "1,234");
  assert.equal(key("u").message, "Nothing to undo");
  assert.equal(box.value, "1,234");
});

// An editor that keeps each run of edits as one entry, as ProseMirror does with edits less than 500 ms apart. `cut` starts a new entry. A `code` editor answers whether its text changed.
function merging(kind: "plain" | "rich" | "code" = "plain") {
  const state = { entries: [] as string[], redo: [] as string[], open: false };
  const wrap = (field: Field): Field => {
    const { box, exec } = field;
    if (kind === "rich") Object.assign(box, { writable_: (text: string) => text, rich_: true });
    if (kind === "code") Object.assign(box, { own_history_: true });
    return {
      ...field,
      exec: (command, text) => {
        if (command === "insertText" || command === "delete") {
          if (!state.open) state.entries.push(box.value);
          state.open = true;
          state.redo = [];
          return exec(command, text);
        }
        state.open = false;
        const [from, to] = command === "undo" ? [state.entries, state.redo] : [state.redo, state.entries];
        const next = from.pop();
        if (next === undefined) return false;
        const was = box.value;
        to.push(was);
        box.value = next;
        return kind !== "code" || next !== was;
      },
    };
  };
  return { wrap, cut: () => (state.open = false) };
}

test("an editor that merges the edits of the replay does not lose the user's older edits with them", async () => {
  // A code editor has no formats to read, so only the text says that the count of the replay is too high.
  for (const kind of ["rich", "code"] as const) {
    const { wrap, cut } = merging(kind);
    const { box, replay, key } = setup(["abcdefgh"], { wrap });
    key("x");
    cut();
    key("x");
    cut();
    await replay("x x x", "i", "insert:z", "Escape");
    assert.equal(box.value, "zfgh");
    for (const _ of [1, 2]) {
      key("u");
      assert.equal(box.value, "cdefgh", kind);
      key("<C-r>");
      assert.equal(box.value, "zfgh", kind);
    }
    key("u", "u");
    assert.equal(box.value, "bcdefgh", `${kind}: the older edits are still two commands`);
    key("u");
    assert.equal(box.value, "abcdefgh", kind);
  }
});

test("a replay that the editor merged in part goes back whole, also where its text shows again on the way", async () => {
  const { wrap, cut } = merging("code");
  const { box, play, end, key } = setup(["aaab"], { wrap });
  key("x");
  cut();
  // Two entries for four edits, and the first changes nothing in the end.
  await play("i", "insert:a <Backspace>", "Escape");
  cut();
  await play("x x");
  end();
  assert.equal(box.value, "b");
  key("u");
  assert.equal(box.value, "aab");
  key("<C-r>");
  assert.equal(box.value, "b");
  key("u", "u");
  assert.equal(box.value, "aaab");
});

test("a rich editor that merged the replay into the edit before it takes one step, and any other gets the text back", async () => {
  for (const [kind, expected] of [["rich", "abcdef"], ["plain", "bcdef"], ["filtered", "bcdef"]] as const) {
    const { wrap } = merging(kind === "rich" ? kind : "plain");
    const { box, replay, key } = setup(["abcdef"], { wrap });
    // A plain box that shares registers with a rich one filters its text and has no formats to lose.
    if (kind === "filtered") Object.assign(box, { writable_: (text: string) => text });
    key("x");
    await replay("x x");
    key("u");
    assert.equal(box.value, expected);
  }
});

test("a replay that starts with u right after another replay leaves the first one a single undo", async () => {
  const { box, replay, key } = setup(["abcdefgh"]);
  await replay("x x x");
  await replay("u");
  assert.equal(box.value, "abcdefgh");
  key("u");
  assert.equal(box.value, "defgh");
  key("u");
  assert.equal(box.value, "abcdefgh");
});

test("in a secret field u after a replay of only u brings the edit back", async () => {
  const { box, fields, replay, key } = setup(["abcdefgh"]);
  fields[0]!.secret = true;
  key("x", "x", "x");
  await replay("u");
  assert.equal(box.value, "cdefgh");
  key("u");
  assert.equal(box.value, "defgh");
});

test("a secret field goes back in one step and keeps no text, and an edit in between ends that", async () => {
  const { box, fields, page, replay, key } = setup(["secret"]);
  fields[0]!.secret = true;
  await replay("x x", "x");
  await replay("x");
  key("u");
  assert.equal(box.value, "ret");
  key("<C-r>");
  assert.equal(box.value, "et");
  key("u");
  assert.equal(box.value, "ret");
  await replay("x x");
  page.field.exec("insertText", "Q");
  key("u");
  assert.equal(box.value, "t", "one step, the typed character");
});

test("in a secret field u after the undo of a replay takes the step before it, and does not bring the replay back", async () => {
  const { box, fields, replay, key } = setup(["abcdefgh"]);
  fields[0]!.secret = true;
  key("x", "x");
  await replay("x x x");
  assert.equal(key("<C-r>").message, "Nothing to redo");
  key("u");
  assert.equal(box.value, "cdefgh");
  key("u");
  assert.equal(box.value, "bcdefgh");
  key("<C-r>");
  assert.equal(box.value, "cdefgh");
});

test("in a secret field a walk that the page stops halfway is taken back by its own steps, and one that took none changes nothing", async () => {
  let steps_left = Infinity;
  const wrap = (field: Field): Field => ({ ...field, exec: (command, text) => (command === "undo" || command === "redo" ? steps_left-- > 0 : true) && field.exec(command, text) });
  const { box, fields, replay, key } = setup(["abcdefghij"], { wrap });
  fields[0]!.secret = true;
  key("x", "x", "x", "x", "x");
  await replay("u u u");
  assert.equal(box.value, "cdefghij");
  steps_left = 0;
  assert.equal(key("u").message, "Nothing to undo");
  steps_left = 1;
  key("u");
  assert.equal(box.value, "defghij", "one of the three steps");
  steps_left = Infinity;
  key("<C-r>");
  assert.equal(box.value, "cdefghij", "nothing from before the macro");
});

test("a field that turns secret during the replay keeps no text either", async () => {
  const { box, fields, play, end, key } = setup(["secret"]);
  await play("x x");
  fields[0]!.secret = true;
  end();
  await play("x");
  end();
  key("u");
  assert.equal(box.value, "cret");
});

test("a replay that edits nothing of a box that is gone does not throw", async () => {
  const { fields, play, end } = setup(["abc"]);
  await play("x");
  Object.defineProperty(fields[0]!.box, "value", { get: () => { throw new Error("the editor is gone"); } });
  assert.doesNotThrow(() => end());
});

// A replay over the page of `undo_page.ts`, whose boxes have formats and count their steps.
function replay_on(page: ReturnType<typeof open_undo_page>) {
  const undo = create_replay_undo({ focused_: () => page.box, as_box_: (field) => field ?? undefined, is_secret_: () => false, session_: () => page.session });
  page.page.on_edit = () => undo.count_("deleteContentForward");
  page.page.on_history = () => undo.count_("historyUndo");
  return async (keys: string): Promise<void> => {
    undo.begin_();
    undo.before_edit_();
    await page.press(keys);
    undo.end_();
  };
}

test("the undo of a replay leaves a bold made right before it, and the next u takes the bold", async () => {
  for (const kind of ["bare", "editor"] as const) {
    const page = open_undo_page(kind, "abcdef");
    const replay = replay_on(page);
    await page.press("x");
    page.bold();
    await replay("xx");
    for (const _ of [1, 2]) {
      await page.press("u");
      assert.deepEqual([page.box.value, page.bolds()], ["bcdef", 1], kind);
      await page.press("<C-r>");
      assert.deepEqual([page.box.value, page.bolds()], ["def", 1], kind);
    }
    await page.press("u");
    await page.press("u");
    assert.deepEqual([page.box.value, page.bolds()], ["bcdef", 0], kind);
  }
});

test("replays one after the other keep the last 20 commands and the limit on large markup", async () => {
  const many = open_undo_page("field", "a".repeat(60));
  const replay = replay_on(many);
  for (let count = 0; count < 25; count++) await replay("xx");
  assert.equal(many.session.history_(many.box)!.places_.length, 21);
  await many.press("u");
  assert.equal(many.depth(), 48);

  const large = open_undo_page("bare", "a".repeat(1_500_000));
  const replay_large = replay_on(large);
  for (let count = 0; count < 5; count++) await replay_large("xx");
  assert.equal(large.session.history_(large.box)!.places_.length, 2, "three million characters each, with the markup");
});

// The page writes into the text after the edit with this number, so vim mode takes that edit back and refuses it.
function rewrite_edit(page: ReturnType<typeof open_undo_page>, number: number): void {
  const count_edit = page.page.on_edit;
  page.page.on_edit = () => {
    count_edit();
    if (--number === 0) page.box.value += "?";
  };
}

test("Ctrl+R after a replay does not land an edit that was refused in it", async () => {
  for (const kind of ["bare", "editor"] as const)
    for (const [refused_edit, left] of [[1, "bcdef"], [2, "cdef"], [4, "ef"]] as const) {
      const page = open_undo_page(kind, "abcdef");
      const replay = replay_on(page);
      await page.press("x");
      rewrite_edit(page, refused_edit);
      await replay("x".repeat(refused_edit));
      const label = `${kind}, edit ${refused_edit}`;
      assert.equal(page.box.value, left, label);
      assert.equal((await page.press("<C-r>")).message, "Nothing to redo", label);
      assert.equal(page.box.value, left, label);
      // The way back over the replay stays, and it stops at the refused edit again.
      if (refused_edit > 1) {
        await page.press("u");
        assert.equal(page.box.value, "bcdef", label);
        await page.press("<C-r>");
        assert.equal(page.box.value, left, label);
        assert.equal((await page.press("<C-r>")).message, "Nothing to redo", label);
      }
    }
});

test("the block on an edit refused before or in a replay lasts to the next edit, by hand, by . or by a replay", async () => {
  for (const refused_in of ["hand", "replay"])
    for (const next of ["x", ".", "replay"]) {
      const page = open_undo_page("bare", "abcdef");
      const replay = replay_on(page);
      const label = `${refused_in}, then ${next}`;
      await page.press("x");
      rewrite_edit(page, 1);
      await (refused_in === "hand" ? page.press("x") : replay("x"));
      await replay("l0");
      assert.equal((await page.press("<C-r>")).message, "Nothing to redo", label);
      await (next === "replay" ? replay("x") : page.press(next));
      assert.equal(page.box.value, "cdef", label);
      await page.press("u");
      assert.equal(page.box.value, "bcdef", label);
      await page.press("<C-r>");
      assert.equal(page.box.value, "cdef", label);
    }
});

test("the block on a refused edit goes with an edit that no command made, and stays after an event of a page script or an undo", async () => {
  for (const [isTrusted, inputType, message] of [[true, "formatBold", undefined], [true, "insertFromPaste", undefined], [false, "insertText", "Nothing to redo"], [true, "historyUndo", "Nothing to redo"]] as const) {
    const page = open_undo_page("bare", "abcdef");
    await page.press("x");
    rewrite_edit(page, 1);
    await page.press("x");
    page.session.count_input_({ isTrusted, inputType } as InputEvent);
    assert.equal((await page.press("<C-r>")).message, message, inputType);
  }
});

test("a field that turns into a password in the replay keeps no text of an edit refused in it", async () => {
  const page = open_undo_page("bare", "abcdef");
  const undo = create_replay_undo({ focused_: () => page.box, as_box_: (field) => field ?? undefined, is_secret_: () => page.page.is_secret, session_: () => page.session });
  page.page.on_edit = () => undo.count_("deleteContentForward");
  rewrite_edit(page, 1);
  undo.begin_();
  undo.before_edit_();
  await page.press("x");
  const history = page.session.history_(page.box)!;
  assert.equal(history.barred_, "abcdef");
  let ended: typeof history | undefined;
  const { end_replay_ } = page.session;
  page.session.end_replay_ = (field, kept) => end_replay_(field, (ended = kept));
  page.page.is_secret = true;
  undo.end_();
  assert.equal(ended!.barred_, undefined);
});

test("a replay that made no undo step leaves the edits to redo, and one that did clears them", async () => {
  let cancels = false;
  // Firefox runs no command whose `beforeinput` the page cancels.
  const wrap = (field: Field): Field => ({ ...field, exec: (command, text) => !(cancels && /insert|delete/.test(command)) && field.exec(command, text) });
  for (const [name, first_redo, last] of [["u at the oldest text", "defgh", "efgh"], ["a canceled edit", "defgh", "efgh"], ["motions, with before_edit_ at every key", "defgh", "efgh"], ["an edit", "", ""], ["an edit and its undo", "bcdefgh", "cdefgh"]] as const) {
    const { box, undo, session, replay, key } = setup(["abcdefgh"], { wrap });
    await replay("x x x");
    key("x");
    key("u", "u");
    assert.equal(box.value, "abcdefgh", name);
    if (name === "u at the oldest text") await replay("u");
    else if (name === "a canceled edit") {
      cancels = true;
      await replay("x");
      cancels = false;
    } else if (name === "an edit") await replay("$ x");
    else if (name === "an edit and its undo") await replay("x u");
    else {
      undo.begin_();
      for (const motion of ["l", "l", "0"]) {
        undo.before_edit_();
        session.run([motion], undefined, undefined);
      }
      undo.end_();
    }
    if (name === "an edit") {
      assert.equal(key("<C-r>").message, "Nothing to redo", name);
      assert.equal(box.value, "abcdefg", name);
      continue;
    }
    key("<C-r>");
    assert.equal(box.value, first_redo, name);
    if (name === "an edit and its undo") continue;
    key("<C-r>");
    assert.equal(box.value, last, name);
    key("u", "u");
    assert.equal(box.value, "abcdefgh", name);
  }
});

test("a replay with no undo step in a password box leaves the one u of the replay before it", async () => {
  const { box, fields, undo, replay, key } = setup(["abcdef"]);
  fields[0]!.secret = true;
  await replay("x x x");
  undo.begin_();
  undo.before_edit_();
  undo.end_();
  key("u");
  assert.equal(box.value, "abcdef");
});

test("a field that turned into a password before a replay with no undo step keeps no text", async () => {
  const { box, fields, undo, session, key } = setup(["abcdef"]);
  key("x", "x");
  fields[0]!.secret = true;
  // An edit with no vim key before it, which the page cancels.
  undo.begin_();
  undo.before_edit_();
  undo.end_();
  // The session answers for a secret field with no history at all, so the field shows as a plain one again.
  fields[0]!.secret = false;
  assert.deepEqual(session.history_(box)!.places_.map(({ text_ }) => text_), ["cdef"]);
});

test("a . after a replay with no undo step is a command of its own and clears the edits to redo", async () => {
  const { box, replay, key } = setup(["abcdefgh"]);
  await replay("x x x");
  key("u");
  await replay("u");
  key(".");
  assert.equal(box.value, "bcdefgh");
  assert.equal(key("<C-r>").message, "Nothing to redo");
  key("u");
  assert.equal(box.value, "abcdefgh");
  assert.equal(key("u").message, "Nothing to undo");
});
