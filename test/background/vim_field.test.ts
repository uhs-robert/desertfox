// The background half of vim mode in the history and bookmarks search boxes: the session on a mirror box, kept in `storage.session` between any two requests.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { create_matcher } from "../../src/shared/keys/index.ts";
import type { Register, RegisterWrite } from "../../src/shared/vim_edit/index.ts";
import { create_key_loop } from "../../src/shared/vim_session/key_loop.ts";
import { VIM_FIELD_STORAGE_KEY } from "../../src/shared/config/storage_keys.ts";
import { create_vim_field, is_vim_field_record, VIM_FIELD_IDLE_MS, VIM_FIELD_TURN_MS, vim_field_handlers } from "../../src/background/vim_field.ts";
import { create_browser_module, vim_field_keys_of_keymap } from "../../src/background/browser_module.ts";
import { MESSAGE_MIN_GAP_MS, vim_field_answer_of } from "../../src/shared/browser_module_protocol.ts";
import type { ModuleArgs } from "../../src/shared/browser_module_protocol.ts";
import { BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY, BROWSER_MODULE_FROM_MODULE_STORAGE_KEY, BROWSER_MODULE_HELLO_STORAGE_KEY, BROWSER_MODULE_STATE_STORAGE_KEY } from "../../src/shared/config/storage_keys.ts";
import { RuntimeRefusal } from "../../src/shared/command.ts";
import type { VimField, VimFieldAnswer, VimFieldDeps, VimFieldRecord, VimFieldRequest } from "../../src/background/vim_field.ts";
import type { TextOrigin } from "../../src/background/text_origin.ts";
import { plain_box } from "../support/plain_box.ts";
import { compiled_default_keymap } from "../support/default_keymap_tree.ts";

const KEYMAP = compiled_default_keymap();

// `storage.session` as JSON, so only plain data survives a write, as it does across a restart.
function fake_session() {
  let data: Record<string, string> = {};
  const fake = {
    fail_writes: false,
    // Set to hold every write until the test lets it go.
    hold: undefined as Promise<void> | undefined,
    writes: 0,
    // The stored list, one entry per window: `peek` gives a lone entry as itself, and `put` stores one entry as the whole list.
    entries: (): unknown[] => (VIM_FIELD_STORAGE_KEY in data ? (JSON.parse(data[VIM_FIELD_STORAGE_KEY]!) as unknown[]) : []),
    peek: (): unknown => (VIM_FIELD_STORAGE_KEY in data ? ((list: unknown[]) => (list.length === 1 ? list[0] : list))(JSON.parse(data[VIM_FIELD_STORAGE_KEY]!) as unknown[]) : undefined),
    put: (value: unknown) => void (data[VIM_FIELD_STORAGE_KEY] = JSON.stringify([value])),
    area: {
      get: async (key: string) => (key in data ? { [key]: JSON.parse(data[key]!) as unknown } : {}),
      set: async (items: Record<string, unknown>) => {
        await fake.hold;
        if (fake.fail_writes) throw new Error("quota");
        fake.writes++;
        data = { ...data, ...Object.fromEntries(Object.entries(items).map(([key, value]) => [key, JSON.stringify(value)])) };
      },
      remove: async (key: string) => {
        const { [key]: _, ...rest } = data;
        data = rest;
      },
    },
  };
  return fake;
}

// The register store as the session sees it: a yank fills its named register and the unnamed one.
function fake_registers() {
  const values = new Map<string, Register>();
  const origins: TextOrigin[] = [];
  const reads: string[] = [];
  const yanks: { name: string; text: string; writes_clipboard: boolean | undefined }[] = [];
  return {
    values,
    origins,
    reads,
    yanks,
    read: async (name: string) => (reads.push(name), values.get(name)),
    yank: async (name: string, text: Register, origin: TextOrigin, writes_clipboard?: boolean) => {
      origins.push(origin);
      yanks.push({ name, text: text.text, writes_clipboard });
      if (name !== "") values.set(name, text);
      values.set('"', text);
    },
  };
}

type World = ReturnType<typeof world>;

function world({ is_private = false } = {}) {
  const storage = fake_session();
  const registers = fake_registers();
  const clock = { now: 1_000_000 };
  const deps: VimFieldDeps = {
    session: () => storage.area as unknown as ReturnType<VimFieldDeps["session"]>,
    keymap: async () => KEYMAP,
    registers: registers as unknown as VimFieldDeps["registers"],
    tab_window: async (tab_id) => ({ window_id: tab_id * 10, is_private }),
    now: () => clock.now,
  };
  // A new handler is a background that restarted: it shares nothing with the last one but storage.
  const restart = (): VimField => create_vim_field(deps);
  return { storage, registers, clock, deps, restart };
}

const request = (over: Partial<VimFieldRequest> & Pick<VimFieldRequest, "seq">): VimFieldRequest => ({ tab_id: 1, place: "history", session: 1, op: "keys", keys: "", text: "", start: 0, end: 0, backward: 0, max_length: -1, ...over });
const parsed = (text: string): VimFieldAnswer => JSON.parse(text) as VimFieldAnswer;
// Nothing in `storage.session` holds the box's text: no record, or only the mark of an ended session.
const holds_no_text = (stored: unknown): boolean => stored === undefined || (stored as { ended?: unknown }).ended === true;

// The module's side of a session over a real box: a queue of keys, one request at a time, the edit of each answer landed in the box, and the keys after an insert typed as text.
function module_over(world: World, text: string, caret: number, { batch, restart_each }: { batch: number; restart_each: boolean }) {
  const { box, exec, type: type_text } = plain_box(text, caret);
  let handler = world.restart();
  let mode: string = "vim";
  let seq = 0;
  const send = async (op: "keys" | "back", keys: string[]): Promise<VimFieldAnswer> => {
    if (restart_each) handler = world.restart();
    // A request each 30 ms, as fast typing sends them, so a long script stays under the rate limit.
    world.clock.now += 30;
    const answer = parsed(await handler.keys(request({ seq: ++seq, op, keys: keys.join(" "), text: box.value, start: box.selectionStart!, end: box.selectionEnd!, backward: Number(box.selectionDirection === "backward") })));
    assert.equal(answer.seq, seq);
    if (answer.edit) {
      box.setSelectionRange(answer.edit[0], answer.edit[1]);
      exec(answer.edit[2] === "" ? "forwardDelete" : "insertText", answer.edit[2]);
    }
    box.setSelectionRange(answer.start, answer.end, answer.backward ? "backward" : "forward");
    mode = answer.mode;
    return answer;
  };
  const type = (token: string): void => {
    if (token === "<Backspace>") exec("delete");
    else type_text(token === "<Space>" ? " " : token);
  };
  return {
    box,
    mode: () => mode,
    async keys(tokens: string[]) {
      let at = 0;
      while (at < tokens.length && mode !== "end") {
        if (mode === "vim_insert") {
          const token = tokens[at++]!;
          if (token === "<Escape>") await send("back", []);
          else type(token);
          continue;
        }
        const answer = await send("keys", tokens.slice(at, at + batch));
        at += answer.used;
      }
    },
  };
}

// The same keys through the shared key loop on a real box, as the command line runs them.
async function real_box(text: string, caret: number, tokens: string[]) {
  const { box, exec, type } = plain_box(text, caret);
  const registers = fake_registers();
  let mode = "vim";
  let writing: Promise<unknown> = Promise.resolve();
  const loop = create_key_loop<object>({
    matcher: create_matcher(KEYMAP),
    focused_: () => box,
    as_box_: () => box,
    is_secret_: () => false,
    show_toast_: () => {},
    set_mode_: (next) => void (mode = next === "insert" ? "insert" : "end"),
    set_part_: () => {},
    read_register_: async (name) => (await writing, registers.values.get(name)),
    write_registers_: (wrote: readonly RegisterWrite[]) => {
      const unnamed = wrote.find(({ name }) => name === '"');
      if (unnamed) writing = registers.yank(wrote.find((write) => /^[a-z]$/.test(write.name))?.name ?? "", unnamed.register, { is_private: false, from_addon: false });
    },
    exec,
  });
  loop.session.start();
  for (const token of tokens) {
    if (mode === "end") break;
    if (mode === "insert") {
      if (token === "<Escape>") {
        loop.session.start(true);
        mode = "vim";
      } else {
        if (token === "<Backspace>") exec("delete");
        else type(token === "<Space>" ? " " : token);
        loop.session.count_input_();
      }
      continue;
    }
    if (loop.press(token) === "leave") mode = "end";
    await loop.reading();
  }
  return { text: box.value, start: box.selectionStart, end: box.selectionEnd, registers: Object.fromEntries(registers.values) };
}

const SCRIPTS: [text: string, caret: number, keys: string][] = [
  ["one two three four", 0, "2 d w"],
  ["one two three", 0, "c w n e w <Escape> w ."],
  ["one two three", 4, "x . . u u <C-r>"],
  ["alpha beta gamma", 0, "y i w w w P"],
  ['alpha beta gamma', 0, '" a y i w w " a P u'],
  ["find the o here", 0, "f o ; x"],
  ["replace me", 0, "R a b c <Escape> w ."],
  ["start", 0, "A <Space> t a i l <Escape> u <C-r>"],
  ["abc def ghi", 0, "v e d $ p"],
  ["one two three", 0, "i x y <Backspace> z <Escape> w . 0 u"],
  ["one two", 0, "3 i a b <Escape> u"],
  ["mixed Case", 0, "~ ~ ~ w g U i w"],
  ["one two three four five", 0, "d 2 w . u u <C-r>"],
  ["keep", 0, "d d i n e w <Escape>"],
  ["one two three", 8, "c i w X <Escape> b . u"],
  ["a".repeat(60), 0, `R ${"b ".repeat(45)}<Escape> u`],
  ["one two three", 0, "y i w w P . u"],
  ["one two three", 0, '" a y i w $ " a p .'],
  ["one two three four", 18, "g <Space> e e"],
];

for (const [text, caret, script] of SCRIPTS) {
  test(`"${script}" on "${text}" ends the same through the stored mirror as in a real box, with any batch and a restart between any two requests`, async () => {
    const tokens = script.split(" ");
    const expected = await real_box(text, caret, tokens);
    for (const [batch, restart_each] of [[1, false], [1, true], [3, true], [16, false]] as const) {
      const here = world();
      const module = module_over(here, text, caret, { batch, restart_each });
      await module.keys(tokens);
      const got = { text: module.box.value, start: module.box.selectionStart, end: module.box.selectionEnd, registers: Object.fromEntries(here.registers.values) };
      assert.deepEqual(got, expected, `batch ${batch}, restart ${restart_each}`);
    }
  });
}

test("a half-typed binding, register name and operator survive a restart and still need their last key", async () => {
  const here = world();
  const text = "one two three four";
  let answer = parsed(await here.restart().keys(request({ seq: 1, keys: '" a 2', text })));
  assert.deepEqual([answer.edit, answer.pending], [undefined, ['"', "a", "2"]]);
  answer = parsed(await here.restart().keys(request({ seq: 2, keys: "d", text })));
  assert.equal(answer.edit, undefined, "an operator alone edits nothing");
  answer = parsed(await here.restart().keys(request({ seq: 3, keys: "w", text })));
  assert.deepEqual(answer.edit, [0, 8, ""]);
  assert.equal(here.registers.values.get("a")?.text, "one two ");
});

test("half-typed keys that the keymap no longer leads on from are dropped, and run nothing", async () => {
  const here = world();
  await here.restart().keys(request({ seq: 1, keys: "g", text: "one two" }));
  const record = here.storage.peek() as VimFieldRecord;
  here.storage.put({ ...record, typed_keys: ["d"] });
  const answer = parsed(await here.restart().keys(request({ seq: 2, keys: "x", text: "one two" })));
  assert.deepEqual([answer.edit, answer.pending], [[0, 1, ""], []]);
});

test("no answer goes out before its record is stored", async () => {
  const here = world();
  let release: () => void = () => {};
  here.storage.hold = new Promise((resolve) => void (release = resolve));
  let answered = false;
  const pending = here.restart().keys(request({ seq: 1, keys: "x", text: "abc" })).then((text) => ((answered = true), text));
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(answered, false);
  assert.equal(here.storage.peek(), undefined);
  release();
  const answer = parsed(await pending);
  assert.equal((here.storage.peek() as VimFieldRecord).answer, JSON.stringify(answer));
});

test("a failed write refuses the request and leaves the stored session as it was", async () => {
  const here = world();
  const field = here.restart();
  await field.keys(request({ seq: 1, keys: "x", text: "abc" }));
  const before = here.storage.peek();
  here.storage.fail_writes = true;
  await assert.rejects(field.keys(request({ seq: 2, keys: "x", text: "bc" })), /could not be stored/);
  assert.deepEqual(here.storage.peek(), before);
});

test("a repeated request number answers the stored answer and runs nothing, a lower one is refused, a skipped one starts fresh", async () => {
  const here = world();
  const first = await here.restart().keys(request({ seq: 1, keys: "x", text: "abcd" }));
  const writes = here.storage.writes;
  assert.equal(await here.restart().keys(request({ seq: 1, keys: "x", text: "bcd" })), first);
  assert.equal(here.storage.writes, writes, "the repeat wrote nothing");
  await here.restart().keys(request({ seq: 2, keys: "x", text: "bcd" }));
  await assert.rejects(here.restart().keys(request({ seq: 1, keys: "x", text: "cd" })), /older/);
  // `u` after a skipped number has no history to walk: the session started again from the box's text.
  const skipped = parsed(await here.restart().keys(request({ seq: 5, keys: "u", text: "cd" })));
  assert.equal(skipped.edit, undefined);
  assert.equal((here.storage.peek() as VimFieldRecord).seq, 5);
});

test("a late request of an older session is refused, and a newer session replaces the record", async () => {
  const here = world();
  await here.restart().keys(request({ session: 2, seq: 1, keys: "x", text: "abc" }));
  await assert.rejects(here.restart().keys(request({ session: 1, seq: 9, keys: "x", text: "bc" })), /older/);
  await here.restart().keys(request({ session: 3, seq: 1, keys: "l", text: "new text" }));
  const record = here.storage.peek() as VimFieldRecord;
  assert.deepEqual([record.session, record.box.text, record.box.undo], [3, "new text", []]);
});

test("a broken record counts as none: the request starts fresh and replaces it", async () => {
  for (const broken of [{ v: 1, session: 1, seq: 1 }, "text", { ...{ v: 99 } }, null]) {
    const here = world();
    await here.restart().keys(request({ seq: 1, keys: "x", text: "abc" }));
    const record = here.storage.peek() as VimFieldRecord;
    here.storage.put(broken === null ? { ...record, session_state: { ...record.session_state, state: null } } : broken);
    const answer = parsed(await here.restart().keys(request({ seq: 2, keys: "x", text: "bc" })));
    assert.deepEqual(answer.edit, [0, 1, ""]);
    assert.equal((here.storage.peek() as VimFieldRecord).seq, 2);
  }
});

test("a Replace run goes on after each restart, and u and redo take it whole", async () => {
  const here = world();
  let text = "hello";
  let seq = 0;
  let [start, end] = [0, 0];
  const press = async (keys: string) => {
    const answer = parsed(await here.restart().keys(request({ seq: ++seq, keys, text, start, end })));
    const { edit } = answer;
    ({ start, end } = answer);
    if (edit) text = text.slice(0, edit[0]) + edit[2] + text.slice(edit[1]);
    return text;
  };
  for (const keys of ["x", "R", "a", "b"]) await press(keys);
  assert.equal(await press("<Escape>"), "ablo");
  assert.equal(await press("u"), "ello");
  assert.equal(await press("<C-r>"), "ablo");
  assert.equal(await press("u"), "ello");
  assert.equal(await press("u"), "hello");
});

test("a record of version 3 counts as none, since it keeps the undo history as groups", async () => {
  const here = world();
  await here.restart().keys(request({ seq: 1, keys: "R", text: "hello" }));
  await here.restart().keys(request({ seq: 2, keys: "a", text: "hello" }));
  const record = here.storage.peek() as VimFieldRecord;
  here.storage.put({ ...record, v: 3, session_state: { ...record.session_state, history: undefined, groups: [], redo_groups: [] } });
  const answer = parsed(await here.restart().keys(request({ seq: 3, keys: "x", text: "aello" })));
  assert.deepEqual(answer.edit, [0, 1, ""], "x is a command, not a character of the run");
});

test("a record whose undo history no session can have written counts as none", async () => {
  type History = NonNullable<VimFieldRecord["session_state"]["history"]>;
  const undo_after = async (spoil: (history: History) => unknown) => {
    const here = world();
    await here.restart().keys(request({ seq: 1, keys: "x", text: "abc" }));
    const record = here.storage.peek() as VimFieldRecord;
    const history = structuredClone(record.session_state.history!);
    const spoilt = spoil(history) ?? history;
    here.storage.put({ ...record, session_state: { ...record.session_state, history: spoilt } } as object);
    return parsed(await here.restart().keys(request({ seq: 2, keys: "u", text: "bc" }))).edit;
  };
  assert.deepEqual(await undo_after(() => undefined), [0, 0, "a"], "the record as it was written");
  const spoils: Record<string, (history: History) => unknown> = {
    "a count past any run": ({ places }) => void (places[1]![1][4] = 1e9),
    "a negative count": ({ places }) => void (places[1]![1][0] = -1),
    "half a step": ({ places }) => void (places[1]![1][3] = 1.5),
    "a count that is no number": ({ places }) => void (places[1]![1][2] = "2" as never),
    "a missing count": ({ places }) => void places[1]![1].pop(),
    "a place past the list": (history) => void (history.at = 2),
    "a place before the list": (history) => void (history.at = -1),
    "no places": () => ({ at: 0, places: [] }),
    "a text that is no text": ({ places }) => void (places[0]![0] = 5 as never),
    "a mark that is no text": (history) => void (history.floor = 5 as never),
    "no list": () => ({ at: 0 }),
  };
  for (const [what, spoil] of Object.entries(spoils)) assert.equal(await undo_after(spoil), undefined, what);
});

test("text the user changed outside the session is taken as it is, and the session's undo no longer walks into it", async () => {
  const here = world();
  await here.restart().keys(request({ seq: 1, keys: "x", text: "abc" }));
  const answer = parsed(await here.restart().keys(request({ seq: 2, keys: "u", text: "pasted" })));
  assert.equal(answer.edit, undefined);
});

test("a selection the last answer did not leave becomes visual mode", async () => {
  const here = world();
  await here.restart().keys(request({ seq: 1, keys: "l", text: "one two" }));
  const answer = parsed(await here.restart().keys(request({ seq: 2, keys: "d", text: "one two", start: 4, end: 7 })));
  assert.deepEqual([answer.edit, answer.mode], [[4, 7, ""], "vim"]);
});

test("the answer stops at the key that enters an insert, and Escape from it comes back as one undo step", async () => {
  const here = world();
  const first = parsed(await here.restart().keys(request({ seq: 1, keys: "c w X Y", text: "one two" })));
  assert.deepEqual([first.used, first.mode, first.edit], [2, "vim_insert", [0, 3, ""]]);
  const back = parsed(await here.restart().keys(request({ seq: 2, op: "back", text: "XY two", start: 2, end: 2 })));
  assert.deepEqual([back.mode, back.start], ["vim", 1]);
  const undone = parsed(await here.restart().keys(request({ seq: 3, keys: "u", text: "XY two", start: 1, end: 1 })));
  assert.deepEqual(undone.edit, [0, 2, "one"]);
});

test("Escape with nothing half typed ends the session", async () => {
  const here = world();
  assert.equal(parsed(await here.restart().keys(request({ seq: 1, keys: "<Escape>", text: "a" }))).mode, "end");
});

test("visual and Replace modes come back in the answer, with the half-typed keys", async () => {
  const here = world();
  assert.equal(parsed(await here.restart().keys(request({ seq: 1, keys: "v", text: "abc" }))).mode, "vim_visual");
  assert.equal(parsed(await here.restart().keys(request({ seq: 2, keys: "<Escape> R", text: "abc" }))).mode, "vim_replace");
  assert.deepEqual(parsed(await here.restart().keys(request({ seq: 3, keys: "<Escape> d i", text: "abc" }))).pending, ["d", "i"]);
});

test("a yank in a private window goes to the private registers, never as add-on text", async () => {
  const here = world({ is_private: true });
  await here.restart().keys(request({ seq: 1, keys: "y i w", text: "secret" }));
  assert.deepEqual(here.registers.origins, [{ is_private: true, from_addon: false }]);
});

test('"+ and "* in a field of the page go to the clipboard register: a yank asks the store to write it, and a put reads it as +', async () => {
  const here = world();
  await here.restart().keys(request({ seq: 1, keys: '" + y i w', text: "secret" }));
  await here.restart().keys(request({ seq: 2, keys: '" * y i w', text: "secret", session: 1 }));
  assert.deepEqual(here.registers.yanks, [
    { name: "+", text: "secret", writes_clipboard: true },
    { name: "+", text: "secret", writes_clipboard: true },
  ]);
  here.registers.values.set("+", { text: "from outside", linewise: false });
  const put = vim_field_answer_of(await here.restart().keys(request({ seq: 3, keys: '" * P', text: "abc", session: 1 })), { seq: 3, keys: 3, text: "abc" });
  assert.equal(put?.edit?.[2], "from outside");
  assert.deepEqual(here.registers.reads.slice(-1), ["+"]);
  const plain = vim_field_answer_of(await here.restart().keys(request({ seq: 4, keys: "x", text: "abc", session: 1 })), { seq: 4, keys: 1, text: "abc" });
  assert.deepEqual(here.registers.yanks.at(-1), { name: "", text: "a", writes_clipboard: true }, "a plain delete names no register, so the store leaves the clipboard alone");
  assert.equal(plain?.mode, "vim");
});

test("a second request while one runs is refused, and so is a flood", async () => {
  const here = world();
  const field = here.restart();
  let release: () => void = () => {};
  here.storage.hold = new Promise((resolve) => void (release = resolve));
  const first = field.keys(request({ seq: 1, keys: "x", text: "abc" }));
  await assert.rejects(field.keys(request({ seq: 2, keys: "x", text: "bc" })), /still running/);
  release();
  await first;
  here.storage.hold = undefined;
  let refused = 0;
  for (let seq = 2; seq < 50; seq++) await field.keys(request({ seq, keys: "l", text: "bc" })).catch(() => refused++);
  assert.ok(refused > 0);
});

test("an old vim_field.end never removes a newer session, and running it twice changes nothing", async () => {
  const here = world();
  await here.restart().keys(request({ session: 2, seq: 1, keys: "x", text: "abc" }));
  await here.restart().end(1);
  assert.equal((here.storage.peek() as VimFieldRecord).session, 2);
  await here.restart().end(2);
  const ended = here.storage.peek();
  await here.restart().end(2);
  assert.deepEqual(here.storage.peek(), ended);
  assert.ok(holds_no_text(ended));
});

test("an end that comes while a request runs waits for it, so the request never stores the ended session again", async () => {
  const here = world();
  const field = here.restart();
  let release: () => void = () => {};
  here.storage.hold = new Promise((resolve) => void (release = resolve));
  const running = field.keys(request({ seq: 1, keys: "x", text: "abc" }));
  const ending = field.end(1);
  release();
  await Promise.all([running, ending]);
  assert.ok(holds_no_text(here.storage.peek()));
});

test("every clean-up of the search text removes the record, private windows included", async () => {
  const cases: [string, (field: VimField, here: World) => Promise<unknown>, boolean][] = [
    ["its window closes", (field) => field.window_removed(10), true],
    ["another window closes", (field) => field.window_removed(20), false],
    ["the setting goes off", (field) => field.clear(), true],
    ["10 minutes pass", (field, here) => ((here.clock.now += VIM_FIELD_IDLE_MS), field.drop_idle()), true],
    ["less time passes", (field, here) => ((here.clock.now += VIM_FIELD_IDLE_MS - 1), field.drop_idle()), false],
    ["the session ends", (field) => field.end(1), true],
  ];
  for (const is_private of [false, true])
    for (const [when, clean, goes] of cases) {
      const here = world({ is_private });
      await here.restart().keys(request({ seq: 1, keys: "x", text: "search text" }));
      await clean(here.restart(), here);
      assert.equal(holds_no_text(here.storage.peek()), goes, `${when}, private ${is_private}`);
    }
});

test("the last private window closing removes a private record, and leaves a normal one", async () => {
  for (const [is_private, has_private_window, goes] of [[true, false, true], [true, true, false], [false, false, false]] as const) {
    const here = world({ is_private });
    await here.restart().keys(request({ seq: 1, keys: "x", text: "search text" }));
    await here.restart().clear_private_without_window(async () => has_private_window);
    assert.equal(here.storage.peek() === undefined, goes, `private ${is_private}, private window open ${has_private_window}`);
  }
});

test("a broken record is removed by any clean-up, since no check could reach its text", async () => {
  const here = world();
  here.storage.put({ v: 1, box: { text: "search text" } });
  await here.restart().window_removed(99);
  assert.equal(here.storage.peek(), undefined);
});

test("a Replace run longer than the count a record may hold goes on, and its undo still takes it whole", async () => {
  const here = world();
  await here.restart().keys(request({ seq: 1, keys: "R", text: "abc" }));
  await here.restart().keys(request({ seq: 2, keys: "x", text: "abc" }));
  const record = here.storage.peek() as VimFieldRecord;
  const history = structuredClone(record.session_state.history!);
  // A run adds to both with each key, and these stand for the many keys before this one.
  history.places[1]![1][0] = history.places[1]![1][1] = 100_000;
  here.storage.put({ ...record, session_state: { ...record.session_state, history } });
  await here.restart().keys(request({ seq: 3, keys: "y", text: "xbc", start: 1, end: 1 }));
  const answer = parsed(await here.restart().keys(request({ seq: 4, keys: "z", text: "xyc", start: 2, end: 2 })));
  assert.equal(answer.mode, "vim_replace");
  assert.deepEqual(answer.edit, [2, 3, "z"]);
  await here.restart().keys(request({ seq: 5, keys: "<Escape>", text: "xyz", start: 3, end: 3 }));
  assert.deepEqual(parsed(await here.restart().keys(request({ seq: 6, keys: "u", text: "xyz", start: 2, end: 2 }))).edit, [0, 3, "abc"]);
});

test("a record over its size drops its undo history before the write", async () => {
  const here = world();
  const text = "w".repeat(1000);
  await here.restart().keys(request({ seq: 1, keys: "x", text }));
  const record = here.storage.peek() as VimFieldRecord;
  const big = [text.slice(1), [9, 1, 1, 0, 0, 0]];
  here.storage.put({ ...record, box: { ...record.box, undo: Array.from({ length: 40 }, () => ({ at: 0, removed: text, inserted: text })), redo: Array.from({ length: 40 }, () => ({ at: 0, removed: text, inserted: text })) }, session_state: { ...record.session_state, history: { places: Array(21).fill(big), at: 20 } } });
  await here.restart().keys(request({ seq: 2, keys: "l", text: text.slice(1) }));
  const kept = here.storage.peek() as VimFieldRecord;
  assert.ok(JSON.stringify(kept).length <= 128 * 1024);
  assert.deepEqual([kept.box.undo, kept.session_state.history], [[], undefined]);
});

test("a request of a session that the background read after its end is refused and stores no text, and a newer session starts", async () => {
  const here = world();
  await here.restart().end(1);
  await assert.rejects(here.restart().keys(request({ seq: 2, keys: "x", text: "search text" })), /ended/);
  assert.ok(holds_no_text(here.storage.peek()));
  await here.restart().keys(request({ session: 2, seq: 1, keys: "x", text: "search text" }));
  assert.deepEqual(here.storage.entries().map((entry) => (entry as VimFieldRecord).session), [1, 2]);
  await here.restart().window_removed(10);
  assert.ok(holds_no_text(here.storage.peek()), "the mark of the ended session stays until its idle time");
});

test("a key that vim mode leaves to Firefox ends the batch unused, so the module hands it and the keys after it on", async () => {
  for (const passed of ["<Tab>", "<F5>", "<C-t>", "<A-x>"]) {
    const here = world();
    const answer = parsed(await here.restart().keys(request({ seq: 1, keys: `x ${passed} x`, text: "abc" })));
    assert.deepEqual([answer.used, answer.edit], [1, [0, 1, ""]], passed);
  }
  const here = world();
  assert.equal(parsed(await here.restart().keys(request({ seq: 1, keys: "<Tab> x", text: "abc" }))).used, 0);
});

test("the mark of an ended session goes by the clean-up rules of its record, and refuses late requests until then", async () => {
  const here = world({ is_private: true });
  await here.restart().keys(request({ seq: 1, keys: "x", text: "search text" }));
  await here.restart().end(1);
  const field = here.restart();
  await field.drop_idle();
  await field.window_removed(20);
  await field.clear_private_without_window(async () => true);
  await assert.rejects(field.keys(request({ seq: 2, keys: "x", text: "earch text" })), /ended/);
  assert.ok(holds_no_text(here.storage.peek()) && here.storage.peek() !== undefined, "the mark stays");
  for (const clean of [() => field.window_removed(10), () => field.clear_private_without_window(async () => false), () => ((here.clock.now += VIM_FIELD_IDLE_MS), field.drop_idle()), () => field.clear()]) {
    await here.restart().end(1);
    here.storage.put({ ...(here.storage.peek() as object), window_id: 10, is_private: true, touched_at: here.clock.now });
    await clean();
    assert.equal(here.storage.peek(), undefined);
  }
});

test("a refusal of the batch comes back as the answer's note, and the module's check takes it", async () => {
  const here = world();
  const answer = await here.restart().keys(request({ seq: 1, keys: "u", text: "abc" }));
  assert.match(parsed(answer).note ?? "", /Nothing to undo/);
  assert.ok(vim_field_answer_of(answer, { seq: 1, keys: 1, text: "abc" }));
  assert.equal(parsed(await here.restart().keys(request({ seq: 2, keys: "x", text: "abc" }))).note, undefined, "a batch with no refusal has none");
});

test("a request for a tab that is gone is refused as a runtime refusal and stores nothing", async () => {
  const here = world();
  const field = create_vim_field({ ...here.deps, tab_window: () => Promise.reject(new Error("Invalid tab ID: 7")) });
  await assert.rejects(field.keys(request({ seq: 1, keys: "x", text: "secret" })), (error) => error instanceof RuntimeRefusal && /gone/.test(error.message));
  assert.equal(here.storage.peek(), undefined);
});

test("the handlers refuse a request whose args do not fit together, and an end needs a session number", async () => {
  const here = world();
  const handlers = vim_field_handlers(here.restart());
  const args = { tab_id: 1, place: "history", session: 1, seq: 1, op: "keys", keys: "x", text: "abc", start: 0, end: 0, backward: 0, max_length: -1 };
  assert.equal(parsed((await handlers["vim_field.keys"](args)) as string).edit?.join(" "), "0 1 ");
  for (const bad of [{ end: 4 }, { start: 2, end: 1 }, { keys: "" }, { op: "back" }, { backward: 2 }, { session: 0 }, { text: "a\nb", end: 0 }]) await assert.rejects(handlers["vim_field.keys"]({ ...args, seq: 2, ...bad }), /wrong shape/, JSON.stringify(bad));
  await handlers["vim_field.end"]({ session: 0 });
  assert.equal(is_vim_field_record(here.storage.peek()), true, "an end with no good number ends nothing");
  await handlers["vim_field.end"]({ session: 1 });
  assert.ok(holds_no_text(here.storage.peek()));
});

// The extension's channel with the real kinds and the real handlers, so the order in which it starts them is the one under test.
function channel(here: World) {
  const data = new Map<string, unknown>();
  const clock = { now: 50_000 };
  const timers: (() => void)[] = [];
  // How many of the next writes fail, as a full `storage.session` refuses them.
  const failing = { writes: 0 };
  const area = {
    get: async (key: string | string[]) => Object.fromEntries([key].flat().filter((name) => data.has(name)).map((name) => [name, structuredClone(data.get(name))])),
    set: async (items: Record<string, unknown>) => {
      if (failing.writes > 0 && failing.writes--) throw new Error("quota");
      Object.entries(items).forEach(([key, value]) => data.set(key, structuredClone(value)));
    },
    remove: async (keys: string | string[]) => void [keys].flat().forEach((key) => data.delete(key)),
  };
  const field = here.restart();
  const module = create_browser_module({
    session: area as never,
    is_on: async () => true,
    read_disabled: async () => false,
    read_keymap: async () => KEYMAP,
    read_tab_records: async () => ({}),
    check_args: () => ({}),
    handlers: vim_field_handlers(field),
    now: () => clock.now,
    later: (run) => void timers.push(run),
  });
  const settle = async () => {
    for (let turn = 0; turn < 12; turn++) await module.tab_changed("0", undefined);
  };
  // The module's list as it stands now, read after the gap the limiter keeps.
  const deliver = async (list: unknown[]) => {
    data.set(BROWSER_MODULE_FROM_MODULE_STORAGE_KEY, list);
    clock.now += MESSAGE_MIN_GAP_MS + 1;
    module.storage_changed({ [BROWSER_MODULE_FROM_MODULE_STORAGE_KEY]: {} }, "session");
    timers.splice(0).forEach((run) => run());
    await settle();
  };
  const outbox = () => (data.get(BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY) ?? []) as { reply_to: string; ok: boolean; value?: string; error?: string }[];
  return { data, clock, module, field, failing, deliver, settle, outbox };
}

const keys_message = (id: string, seq: number, keys: string, text: string, session = 1) => ({ v: 1, id, kind: "vim_field.keys", sent_at: 50_000, args: { tab_id: 1, place: "history", session, seq, op: "keys", keys, text, start: 0, end: 0, backward: 0, max_length: -1 } });
const end_message = (id: string, session = 1) => ({ v: 1, id, kind: "vim_field.end", sent_at: 50_000, args: { session } });
const search_text_in = (data: Map<string, unknown>, text: string): boolean => [...data.values()].some((value) => JSON.stringify(value).includes(text));

test("keys then an end in one list run in order and leave no search text in storage or either message list", async () => {
  const here = world();
  const { data, deliver, outbox, clock } = channel(here);
  clock.now = 50_000;
  await deliver([keys_message("k1", 1, "x", "secret words"), end_message("e1")]);
  assert.ok(holds_no_text(here.storage.peek()), "the end ran after the keys");
  assert.ok(outbox().some((reply) => reply.reply_to === "k1" && reply.ok), "the request still counts as answered");
  assert.equal(outbox().find((reply) => reply.reply_to === "k1")?.value, undefined, "the end took the answer's value out");
  // The module drops its answered request with the end, as its own list then holds only the push.
  data.set(BROWSER_MODULE_FROM_MODULE_STORAGE_KEY, [end_message("e1")]);
  assert.equal(search_text_in(data, "ecret"), false);
});

test("an end that comes in a later list while the keys still run waits for them, and the answer's value goes too", async () => {
  const here = world();
  const { deliver, outbox, settle } = channel(here);
  let release: () => void = () => {};
  here.storage.hold = new Promise((resolve) => void (release = resolve));
  await deliver([keys_message("k1", 1, "x", "secret words")]);
  await deliver([keys_message("k1", 1, "x", "secret words"), end_message("e1")]);
  release();
  here.storage.hold = undefined;
  await settle();
  assert.ok(holds_no_text(here.storage.peek()));
  assert.equal(outbox().find((reply) => reply.reply_to === "k1")?.value, undefined);
});

test("each answer keeps its value for one write: the next write takes it out, and the newest answer keeps its own", async () => {
  const here = world();
  const { deliver, outbox } = channel(here);
  await deliver([keys_message("k1", 1, "x", "abc")]);
  assert.ok(outbox().find((reply) => reply.reply_to === "k1")?.value, "the module reads the first answer");
  await deliver([keys_message("k2", 2, "x", "bc")]);
  assert.equal(outbox().find((reply) => reply.reply_to === "k1")?.value, undefined);
  assert.ok(outbox().find((reply) => reply.reply_to === "k2")?.value);
});

test("a restarted background takes the value out of every answer in its list at its start, and keeps each reply_to", async () => {
  const here = world();
  const first = channel(here);
  await first.deliver([keys_message("k1", 1, "x", "secret words")]);
  assert.ok(first.outbox()[0]?.value);
  const again = create_browser_module({ session: { get: async (key: string) => ({ [key]: first.data.get(key) }), set: async (items: Record<string, unknown>) => void Object.entries(items).forEach(([key, value]) => first.data.set(key, value)), remove: async () => {} } as never, is_on: async () => true, read_disabled: async () => false, read_keymap: async () => KEYMAP, read_tab_records: async () => ({}), check_args: () => ({}), handlers: {}, now: () => 60_000, later: () => {} });
  await again.sync();
  assert.deepEqual(first.outbox().map((reply) => [reply.reply_to, reply.value]), [["k1", undefined]]);
});

test("the vim field keys reach the state only with the hello feature and a handler, from the keymap and vim_on_escape", async () => {
  const keys = vim_field_keys_of_keymap(KEYMAP, true);
  assert.deepEqual(keys && { ...keys, leave: [...keys.leave].sort(), chords: [...keys.chords].sort() }, { escape: true, enter: ["<A-n>"], leave: ["<C-[>", "<Escape>"], chords: ["<C-r>", "<C-v>"] });
  assert.equal(keys!.chords.includes("<C-o>"), false, "a chord of vim mode that runs no vim command stays Firefox's");
  const data = new Map<string, unknown>();
  const area = { get: async (key: string) => ({ [key]: data.get(key) }), set: async (items: Record<string, unknown>) => void Object.entries(items).forEach(([key, value]) => data.set(key, value)), remove: async (keys_: string | string[]) => void [keys_].flat().forEach((key) => data.delete(key)) };
  const build = (handlers: Record<string, (args: ModuleArgs) => Promise<string | void>>) => create_browser_module({ session: area as never, is_on: async () => true, read_disabled: async () => false, read_keymap: async () => KEYMAP, read_tab_records: async () => ({}), check_args: () => ({}), handlers, read_vim_on_escape: async () => false, now: () => 80_000, later: () => {} });
  const state = () => data.get(BROWSER_MODULE_STATE_STORAGE_KEY) as { vim_field?: unknown };
  data.set(BROWSER_MODULE_HELLO_STORAGE_KEY, { v: 1, module_version: "1", level: 26 });
  const with_handler = build(vim_field_handlers(world().restart()));
  with_handler.read_hello();
  await with_handler.sync();
  await with_handler.sync();
  assert.deepEqual((state().vim_field as { escape: boolean; enter: string[] }).enter, ["<A-n>"]);
  assert.equal((state().vim_field as { escape: boolean }).escape, false);
  data.set(BROWSER_MODULE_HELLO_STORAGE_KEY, { v: 1, module_version: "1", level: 25 });
  const older = build(vim_field_handlers(world().restart()));
  older.read_hello();
  await older.sync();
  await older.sync();
  assert.equal(state().vim_field, undefined, "a module before level 26 gets none");
  data.set(BROWSER_MODULE_HELLO_STORAGE_KEY, { v: 1, module_version: "1", level: 26 });
  const no_handler = build({});
  no_handler.read_hello();
  await no_handler.sync();
  await no_handler.sync();
  assert.equal(state().vim_field, undefined, "an extension with no handler writes none, so no key leads into a dead mode");
});

test("sessions in two windows each keep their record, so going back and forth refuses nothing and each ends alone", async () => {
  const here = world();
  const field = here.restart();
  // Tab 1 is in window 10 and tab 2 in window 20.
  const step = async (tab_id: number, seq: number, keys: string, text: string) => {
    here.clock.now += 100;
    return parsed(await field.keys(request({ tab_id, session: tab_id, seq, keys, text })));
  };
  await step(1, 1, "x", "abc");
  await step(2, 1, "x", "def");
  assert.deepEqual((await step(1, 2, "u", "bc")).edit, [0, 0, "a"], "window 10 goes on with its own undo");
  assert.deepEqual((await step(2, 2, "u", "ef")).edit, [0, 0, "d"]);
  await field.end(1);
  assert.deepEqual(here.storage.entries().map((entry) => [(entry as VimFieldRecord).window_id, "ended" in (entry as object)]), [[20, false], [10, true]]);
  await field.window_removed(20);
  assert.ok(holds_no_text(here.storage.peek()));
});

const flush = async (): Promise<void> => {
  for (let turn = 0; turn < 20; turn++) await new Promise((resolve) => setImmediate(resolve));
};

test("a storage call that never settles fails its turn at the deadline, so an end and the next session go on", async (t: TestContext) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const here = world();
  const field = here.restart();
  here.storage.hold = new Promise(() => {});
  let outcome = "pending";
  const stalled = field.keys(request({ seq: 1, keys: "x", text: "search text" })).then(
    () => void (outcome = "answered"),
    (error: Error) => void (outcome = error.message),
  );
  const ending = field.end(1);
  await flush();
  t.mock.timers.tick(VIM_FIELD_TURN_MS - 1);
  await flush();
  assert.equal(outcome, "pending");
  here.storage.hold = undefined;
  t.mock.timers.tick(1);
  await flush();
  await stalled;
  assert.match(outcome, /did not answer/);
  await ending;
  assert.ok(holds_no_text(here.storage.peek()), "the end ran after the stalled turn");
  here.clock.now += 1000;
  const fresh = parsed(await field.keys(request({ session: 2, seq: 1, keys: "x", text: "search text" })));
  assert.deepEqual(fresh.edit, [0, 1, ""], "the next session's first request is not refused as still running");
});

test("an answer list write that fails keeps the scrub marks, so the end still takes the text out", async () => {
  const here = world();
  const { deliver, outbox, failing } = channel(here);
  await deliver([keys_message("k1", 1, "x", "secret words")]);
  assert.ok(outbox().find((reply) => reply.reply_to === "k1")?.value);
  failing.writes = 1;
  await deliver([keys_message("k1", 1, "x", "secret words"), keys_message("k2", 2, "x", "ecret words")]);
  assert.ok(outbox().find((reply) => reply.reply_to === "k1")?.value, "the failed write left the list as it was");
  await deliver([keys_message("k1", 1, "x", "secret words"), keys_message("k2", 2, "x", "ecret words"), end_message("e1")]);
  assert.deepEqual(outbox().map((reply) => [reply.reply_to, reply.value]), [["k1", undefined]]);
});

test("a clean-up says when it dropped search text, and scrub_answers then takes it out of the answer list", async () => {
  const here = world();
  const { deliver, outbox, field, module } = channel(here);
  await deliver([keys_message("k1", 1, "x", "secret words")]);
  assert.equal(await field.window_removed(20), false);
  assert.equal(await field.window_removed(10), true);
  await module.scrub_answers();
  assert.deepEqual(outbox().map((reply) => [reply.reply_to, reply.value]), [["k1", undefined]]);
  await field.end(1);
  assert.equal(await field.drop_idle(), false, "a mark holds no text");
});

test("an answer passes the module's check for a put of any text, and for an undo that brings back a joined emoji", async () => {
  const emoji = "\u{1F469}\u200D\u{1F4BB}";
  for (const [register, text, landed] of [
    ["a\tb", "", "a\tb"],
    [emoji, "", emoji],
    ["\u001b[1mbold\u0000", "", "[1mbold"],
    ["w".repeat(1200), "abc", undefined],
  ] as const) {
    const here = world();
    here.registers.values.set('"', { text: register, linewise: false });
    const answer = vim_field_answer_of(await here.restart().keys(request({ seq: 1, keys: "P", text })), { seq: 1, keys: 1, text });
    assert.ok(answer, JSON.stringify(register.slice(0, 20)));
    assert.equal(answer.edit?.[2], landed);
    assert.equal(answer.note, landed === undefined ? "The field is full" : undefined);
    assert.equal(answer.mode, "vim");
  }
  const here = world();
  const cut = vim_field_answer_of(await here.restart().keys(request({ seq: 1, keys: "D", text: emoji })), { seq: 1, keys: 1, text: emoji });
  assert.deepEqual(cut?.edit, [0, emoji.length, ""]);
  const undone = vim_field_answer_of(await here.restart().keys(request({ seq: 2, keys: "u", text: "" })), { seq: 2, keys: 1, text: "" });
  assert.deepEqual(undone?.edit, [0, 0, emoji]);
});

test("a start scrub that fails runs again at the next sync", async () => {
  const { data, module, failing, outbox } = channel(world());
  data.set(BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY, [{ v: 1, reply_to: "k1", ok: true, value: "secret words" }]);
  failing.writes = 1;
  await assert.rejects(module.sync(), /quota/);
  assert.equal(outbox()[0]?.value, "secret words");
  await module.sync();
  assert.deepEqual(outbox().map((reply) => [reply.reply_to, reply.value]), [["k1", undefined]]);
});
