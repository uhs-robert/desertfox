import assert from "node:assert/strict";
import { test } from "node:test";
import "../../src/background/command_modules.ts";
import { compile_config } from "../../src/background/compile.ts";
import { DEFAULT_SITE_ROWS } from "../../src/background/default_site_rows.ts";
import { caret_rows_of, create_browser_module } from "../../src/background/browser_module.ts";
import { BROWSER_MODULE_HELLO_STORAGE_KEY, BROWSER_MODULE_STATE_STORAGE_KEY, caret_keys_of, HELLO_MIN_INTERVAL_MS } from "../../src/shared/browser_module_protocol.ts";
import type { CaretKeyRow, ModuleState } from "../../src/shared/browser_module_protocol.ts";
import { locked_page_command_ids } from "../../src/shared/browser_module_scope.ts";
import { empty_config } from "../../src/shared/config/config_load.ts";
import { DEFAULT_KEYMAP } from "../../src/shared/keys/default_keymap.ts";
import { registry } from "../../src/shared/registry/builtin.ts";
import { check_args } from "../../src/shared/registry/check_args.ts";
import type { CompiledKeymap } from "../../src/shared/prefix_tree.ts";
import { hello_with } from "../support/module_hello.ts";

const find_command = (id: string) => registry.get(id);
const real_check = (id: string, args: Record<string, unknown> | undefined) => {
  const command = registry.get(id);
  const checked = command && check_args(command, args);
  return checked?.ok ? checked.args : undefined;
};
const compiled = (keymap: Record<string, unknown> = {}): CompiledKeymap =>
  compile_config({ config: { ...empty_config(), keymap: keymap as never }, default_keymap: DEFAULT_KEYMAP, default_site_rows: DEFAULT_SITE_ROWS, get_command: find_command, enum_sources: {} }).compiled;
const pairs = (rows: CaretKeyRow[] | undefined) => (rows ?? []).map((row) => `${row.keys.join(" ")}=${row.op}`);

const CARET_DEFAULTS = ["$=line_end", "0=line_start", "B=big_word_back", "E=big_word_end_forward", "G=text_end", "W=big_word_forward", "^=line_first", "b=word_back", "e=word_end_forward", "g E=big_word_end_back", "g e=word_end_back", "g g=text_start", "h=char_back", "j=line_down", "k=line_up", "l=char_forward", "w=word_forward"];
const FIND_DEFAULTS = [",=find_repeat_back", ";=find_repeat", "F=find_char_back", "T=find_till_back", "f=find_char_forward", "t=find_till_forward"];
const LIST_ROW = "<A-?>=which_key";
const OBJECT_DEFAULTS = ["a s=object_sentence", "a w=object_word", "i s=object_sentence_inner", "i w=object_word_inner"];

test("the default keymap gives each caret mode its moves, and the visual modes o, y and the text objects", () => {
  // 64 rows, the limit of a module whose hello says caret_keys: the visual modes hold more than 32 with ga.
  const tables = caret_rows_of(compiled(), real_check, 64)!;
  assert.deepEqual(pairs(tables.caret), [...[...CARET_DEFAULTS, ...FIND_DEFAULTS, "V=to_visual_line", "v=to_visual"].sort(), LIST_ROW]);
  assert.deepEqual(pairs(tables.visual), [...CARET_DEFAULTS.slice(0, -1), ...FIND_DEFAULTS, ...OBJECT_DEFAULTS, "g a=ask_explain", "V=to_visual_line", "m=menu", "o=swap", "w=word_forward", "y=yank"].sort().concat(LIST_ROW));
  assert.deepEqual(pairs(tables.visual_line), [...CARET_DEFAULTS.slice(0, -1), ...FIND_DEFAULTS, ...OBJECT_DEFAULTS, "g a=ask_explain", "V=to_caret", "m=menu", "o=swap", "v=to_visual", "w=word_forward", "y=yank"].sort().concat(LIST_ROW));
  assert.deepEqual([tables.caret!.length, tables.visual!.length, tables.visual_line!.length], [26, 33, 34]);
  // The arrows stay Firefox's own moves, the page finds have no op, and the live repeat under f is no row.
  for (const rows of Object.values(tables)) assert.ok(!rows.some((row) => /Arrow|live|^[nN/?*#sp]$/.test(row.keys.join(" "))), pairs(rows).join(","));
  assert.deepEqual(caret_keys_of(tables), tables);
});

test("a remap follows: an unbound j takes no row and the key bound in its place moves by line", () => {
  const tables = caret_rows_of(compiled({ caret: { j: "", n: { id: "caret.move", args: { unit: "line" } }, gs: { id: "caret.move", args: { unit: "start" } }, _: { id: "caret.move", args: { unit: "line_first" } } } }), real_check, 64)!;
  const caret = pairs(tables.caret);
  assert.ok(caret.includes("n=line_down") && caret.includes("g s=text_start") && caret.includes("g g=text_start") && caret.includes("_=line_first"), caret.join(","));
  assert.ok(!caret.some((row) => row.startsWith("j=")), caret.join(","));
  assert.ok(pairs(tables.visual).includes("j=line_down"), "the other modes keep their j");
});

test("a find is the row of its key with the character left to the module, whatever key holds it, and a find with a second step gets none", () => {
  const caret = pairs(caret_rows_of(compiled({ caret: { x: { id: "caret.find", args: { till: true, direction: "back" } }, X: { id: "caret.move", args: { unit: "find_repeat", direction: "back" } }, f: [{ id: "caret.find" }, { id: "caret.move", args: { unit: "char" } }] } }), real_check, 64)!.caret);
  assert.ok(caret.includes("x=find_till_back") && caret.includes("X=find_repeat_back") && caret.includes("t=find_till_forward"), caret.join(","));
  assert.ok(!caret.some((row) => row.startsWith("f")), caret.join(","));
});

test("each word and word end move gets its op in both directions and sizes, whatever key holds it", () => {
  const word_keys = { x: { unit: "word", big: true }, X: { unit: "word", direction: "back", big: true }, z: { unit: "word_end" }, Z: { unit: "word_end", direction: "back" }, q: { unit: "word_end", big: true }, Q: { unit: "word_end", direction: "back", big: true } };
  const remapped = Object.fromEntries(Object.entries(word_keys).map(([key, args]) => [key, { id: "caret.move", args }]));
  const caret = pairs(caret_rows_of(compiled({ caret: remapped }), real_check, 64)!.caret);
  for (const row of ["x=big_word_forward", "X=big_word_back", "z=word_end_forward", "Z=word_end_back", "q=big_word_end_forward", "Q=big_word_end_back"]) assert.ok(caret.includes(row), `${row} in ${caret.join(",")}`);
});

test("a yank into a register, a WORD move by line, and an arrow key or Escape bound to a move get no row", () => {
  const tables = caret_rows_of(compiled({ visual: { y: { id: "visual.act", args: { action: "yank", register: "a" } }, x: { id: "caret.move", args: { unit: "line", big: true } }, "<S-ArrowDown>": { id: "caret.move", args: { unit: "line" } }, "<Escape>": { id: "caret.move", args: { unit: "line" } } } }), real_check, 64)!;
  const visual = pairs(tables.visual);
  assert.ok(!visual.some((row) => /^(y|x|<S-ArrowDown>|<Escape>)=/.test(row)), visual.join(","));
  assert.ok(pairs(tables.visual_line).includes("y=yank"));
});

test("ga is the ask row of both visual modes, named by its prompt, and caret mode has none", () => {
  const tables = caret_rows_of(compiled({ visual: { gq: { id: "visual.act", args: { action: "ask", prompt: "quiz" } }, gs: { id: "visual.act", args: { action: "ask", prompt: "summarize" } }, gp: { id: "visual.act", args: { action: "ask", prompt: "proofread" } } } }), real_check, 64)!;
  const ask = (rows: CaretKeyRow[] | undefined) => pairs(rows).filter((row) => row.includes("=ask_"));
  assert.deepEqual(ask(tables.visual), ["g a=ask_explain", "g p=ask_proofread", "g q=ask_quiz", "g s=ask_summarize"]);
  assert.deepEqual(ask(tables.visual_line), ["g a=ask_explain"]);
  assert.deepEqual(ask(tables.caret), []);
});

test("a remapped mode.set leaf gets a switch row, and a switch to another mode gets none", () => {
  const tables = caret_rows_of(compiled({ caret: { x: { id: "mode.set", args: { mode: "visual" } }, z: { id: "mode.set", args: { mode: "normal" } } } }), real_check, 64)!;
  const caret = pairs(tables.caret);
  assert.ok(caret.includes("x=to_visual"), caret.join(","));
  assert.ok(!caret.some((row) => row.startsWith("z=")), caret.join(","));
});

test("a table where one row begins another is refused, and the mode keeps the module's fixed table", () => {
  const tables = caret_rows_of(compiled(), real_check, 64)!;
  const clash = { ...tables, caret: [...tables.caret!, { keys: ["g"], op: "text_end" as const }] };
  assert.deepEqual(caret_keys_of(clash), { visual: tables.visual, visual_line: tables.visual_line });
});

test("no keymap gives no tables, and a mode whose keys are all unbound gives an empty one", () => {
  assert.equal(caret_rows_of(undefined, real_check), undefined);
  const unbound = Object.fromEntries(Object.keys(DEFAULT_KEYMAP.caret!).map((key) => [key, ""]));
  const tables = caret_rows_of(compiled({ caret: unbound }), real_check, 64)!;
  assert.deepEqual(tables.caret, []);
  assert.ok(tables.visual!.length > 0);
});

const many_line_keys = (count: number) => Object.fromEntries(Array.from({ length: count }, (_, index) => [`<F${index + 1}>`, { id: "caret.move", args: { unit: "line" } }]));

test("a limit of 64 gives up to 64 rows per mode, and the rest are cut in key order with one log naming the mode", (t) => {
  const warned: string[] = [];
  t.mock.method(console, "warn", (text: string) => void warned.push(text));
  const keymap = compiled({ visual_line: many_line_keys(70) });
  const rows = caret_rows_of(keymap, real_check, 64)!.visual_line!;
  assert.equal(rows.length, 64);
  assert.deepEqual(rows, [...rows].sort((a, b) => (a.keys.join(" ") < b.keys.join(" ") ? -1 : 1)));
  caret_rows_of(keymap, real_check, 64);
  assert.equal(warned.length, 1, warned.join("\n"));
  assert.match(warned[0]!, /first 64 visual_line mode keys/);
});

test("the default limit gives no more than 32 rows per mode", (t) => {
  t.mock.method(console, "warn", () => {});
  const keymap = compiled({ caret: many_line_keys(70), visual: many_line_keys(70), visual_line: many_line_keys(70) });
  for (const limit of [undefined, 32] as const) {
    const tables = caret_rows_of(keymap, real_check, limit)!;
    for (const mode of ["caret", "visual", "visual_line"] as const) assert.equal(tables[mode]!.length, 32, `${mode} with ${String(limit)}`);
  }
});

function setup(keymap: CompiledKeymap = compiled()) {
  const data = new Map<string, unknown>();
  let now = 10_000;
  const timers: (() => void)[] = [];
  const module = create_browser_module({
    session: {
      get: async (key: string | string[]) => Object.fromEntries([key].flat().filter((name) => data.has(name)).map((name) => [name, data.get(name)])),
      set: async (items: Record<string, unknown>) => void Object.entries(items).forEach(([key, value]) => data.set(key, structuredClone(value))),
      remove: async (keys: string | string[]) => void [keys].flat().forEach((key) => data.delete(key)),
    } as never,
    is_on: async () => true,
    read_disabled: async () => false,
    read_keymap: async () => keymap,
    read_tab_records: async () => ({}),
    check_args: real_check,
    locked_commands: locked_page_command_ids(registry.list()),
    find_command,
    handlers: {},
    now: () => now,
    later: (run) => void timers.push(run),
  });
  const state = () => data.get(BROWSER_MODULE_STATE_STORAGE_KEY) as ModuleState;
  const say_hello = async (hello: Record<string, unknown>) => {
    data.set(BROWSER_MODULE_HELLO_STORAGE_KEY, { v: 1, module_version: "1", ...hello });
    now += HELLO_MIN_INTERVAL_MS + 1;
    module.read_hello();
    timers.splice(0).forEach((run) => run());
    for (let turn = 0; turn < 4; turn++) await module.tab_changed("0", undefined);
  };
  return { module, state, say_hello };
}

test("the state carries the caret tables only for a module whose hello says caret_keys", async () => {
  const { module, state, say_hello } = setup();
  await module.sync();
  assert.equal(state().caret_keys, undefined, "no hello yet");
  await say_hello(hello_with());
  assert.equal(state().caret_keys, undefined, "a module without the visual part");
  await say_hello(hello_with("visual"));
  assert.deepEqual(pairs(state().caret_keys?.caret), [...CARET_DEFAULTS, ...FIND_DEFAULTS, "V=to_visual_line", "v=to_visual"].sort().concat(LIST_ROW));
  await say_hello({ f: "v", b: "102", k: 64 });
  assert.equal(state().caret_keys, undefined, "a module that went back to a file with no level");
});

test("a module whose hello says caret_keys gets 64 rows per caret table, and loses the tables when its visual part goes off", async (t) => {
  t.mock.method(console, "warn", () => {});
  const { state, say_hello } = setup(compiled({ caret: many_line_keys(70) }));
  await say_hello(hello_with("visual"));
  assert.equal(state().caret_keys?.caret?.length, 64);
  await say_hello(hello_with());
  assert.equal(state().caret_keys, undefined);
  await say_hello(hello_with("visual"));
  assert.equal(state().caret_keys?.caret?.length, 64);
});

test("the list key follows the user's own binding per mode, and an unbound one has no row", () => {
  const tables = caret_rows_of(compiled({ caret: { "<A-?>": "", Q: { id: "help.whichkey" } }, visual: { "<A-?>": "" } }), real_check, 64)!;
  assert.deepEqual(pairs(tables.caret).filter((row) => row.endsWith("which_key")), ["Q=which_key"]);
  assert.deepEqual(pairs(tables.visual).filter((row) => row.endsWith("which_key")), []);
  assert.deepEqual(pairs(tables.visual_line).filter((row) => row.endsWith("which_key")), [LIST_ROW]);
});

test("a cut at 34 rows drops the list key and keeps every move that fit before it", (t) => {
  t.mock.method(console, "warn", () => {});
  const row = { id: "caret.move", args: { unit: "line" } };
  const listed = (extra: Record<string, unknown>) => pairs(caret_rows_of(compiled({ visual_line: extra }), real_check, 34)!.visual_line);
  assert.ok(listed({}).includes(LIST_ROW), "the default fits with its 33 other rows");
  const full = listed({ zz: row });
  assert.equal(full.length, 34);
  assert.ok(full.includes("z z=line_down") && !full.includes(LIST_ROW), full.join(","));
});
