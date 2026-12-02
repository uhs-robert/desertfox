import assert from "node:assert/strict";
import { test } from "node:test";
import "../../src/background/command_modules.ts";
import { BROWSER_MODULE_PROTOCOL_VERSION, DEVTOOLS_ROWS_LIST, KEYMAP_MODE_FEATURES, KEYMAP_MODE_NAMES, KEYMAP_MODE_OPS, MAX_SEQUENCE_KEYS, LEGACY_MAX_WHICH_KEY_KEYMAP_MODES, WHICH_KEY_LIST_MODES, MAX_WHICH_KEY_KEYMAP_MODES, WHICH_KEY_ROOT_MODES, keymap_modes_of, validate_module_state, which_key_table_of } from "../../src/shared/browser_module_protocol.ts";
import { rows_matcher_keymap_of } from "../../src/shared/browser_module_scope.ts";
import { create_matcher } from "../../src/shared/keys/matcher.ts";
import { BAD_POPUP_TABLES } from "../support/keymap_mode_rows.ts";
import { DEFAULT_KEYMAP } from "../../src/shared/keys/default_keymap.ts";
import { registry } from "../../src/shared/registry/builtin.ts";

const row = (keys: string[], op: string) => ({ keys, op });

test("the mode names, ops and features name the same modes, and every param value of a mode's commands is an op", () => {
  assert.deepEqual([...KEYMAP_MODE_NAMES].sort(), Object.keys(KEYMAP_MODE_OPS).sort());
  assert.deepEqual(Object.keys(KEYMAP_MODE_FEATURES).sort(), Object.keys(KEYMAP_MODE_OPS).sort());
  const value_ops = [["popup", "popup.move", "direction", ""], ["devtools", "devtools.move", "direction", ""], ["devtools", "devtools.search", "step", "search_"], ["devtools", "devtools.tool", "direction", "tool_"]] as const;
  for (const [mode, id, name, op_prefix] of value_ops) {
    const values = registry.get(id)?.params?.find((param) => param.name === name)?.values;
    assert.ok(Array.isArray(values) && values.length > 0, id);
    for (const value of values) assert.ok((KEYMAP_MODE_OPS[mode] as readonly unknown[]).includes(`${op_prefix}${String(value)}`), `${id} ${String(value)}`);
  }
});

test("the rows keep chords and sequences up to the matcher's depth, and skip a row with an op the mode does not list", () => {
  const long = Array.from({ length: MAX_SEQUENCE_KEYS }, () => "a");
  assert.deepEqual(keymap_modes_of({ popup: [row(["j"], "down"), row(["<C-n>"], "down"), row(["g", "g"], "first"), row(long, "close"), row(["x"], "fly"), row(["y"], "open")] }), { popup: [row(["j"], "down"), row(["<C-n>"], "down"), row(["g", "g"], "first"), row(long, "close")] });
});

test("a devtools row keeps an op of the devtools list, and an op of the popup list alone is skipped", () => {
  assert.deepEqual(keymap_modes_of({ devtools: [row(["g", "g"], "first"), row(["/"], "search_focus"), row(["<Enter>"], "activate")] }), { devtools: [row(["g", "g"], "first"), row(["/"], "search_focus")] });
  assert.equal(Object.keys(DEFAULT_KEYMAP.devtools ?? {}).length, 18);
});

test("a bad popup table is dropped whole: a row that begins another, a bad token, too many keys or rows, a bad shape", () => {
  for (const bad of BAD_POPUP_TABLES) assert.equal(keymap_modes_of({ popup: bad }), undefined, JSON.stringify(bad));
  for (const bad of BAD_POPUP_TABLES) assert.deepEqual(keymap_modes_of({ popup: [row(["j"], "down")], devtools: bad }), { popup: [row(["j"], "down")] }, `devtools ${JSON.stringify(bad)}`);
  assert.equal(keymap_modes_of({ later_mode: [row(["j"], "down")] }), undefined, "an unknown mode name");
  assert.equal(keymap_modes_of("junk"), undefined);
});

test("the state keeps good keymap modes and leaves a bad table out without failing", () => {
  const state = { v: BROWSER_MODULE_PROTOCOL_VERSION, enabled: true, keys: [], tabs: {} };
  const good = validate_module_state({ ...state, keymap_modes: { popup: [row(["j"], "down")] } });
  assert.ok(good.ok && good.value.keymap_modes?.popup?.length === 1);
  const bad = validate_module_state({ ...state, keymap_modes: { popup: [row(["g"], "first"), row(["g", "g"], "first")] } });
  assert.ok(bad.ok && bad.value.keymap_modes === undefined);
});

test("the which-key table keeps a mode's root and panels, and a bad one fails the table", () => {
  const panel = { title: ["+g"], rows: [{ keys: "g", command: "First item" }] };
  const table = { delay_ms: 200, border: "square", panels: {} };
  assert.deepEqual(which_key_table_of({ ...table, keymap_modes: { popup: { root: panel, panels: { g: panel } }, later_mode: { panels: {} } } })?.keymap_modes, { popup: { root: panel, panels: { g: panel } } });
  assert.equal(which_key_table_of({ ...table, keymap_modes: { popup: { panels: { g: { ...panel, rows: [{ keys: "g", command: "First‮item" }] } } } } }), undefined);
  assert.equal(which_key_table_of({ ...table, keymap_modes: { popup: { root: "junk", panels: {} } } }), undefined);
  assert.equal(which_key_table_of({ ...table, keymap_modes: { popup: { root: panel } } }), undefined);
  const hostile = which_key_table_of({ ...table, keymap_modes: { popup: { panels: JSON.parse(`{"__proto__": ${JSON.stringify(panel)}}`) } } });
  assert.equal(Object.getPrototypeOf(hostile?.keymap_modes?.popup?.panels), Object.prototype);
});

test("the which-key table keeps the root list of each other mode, a bad one fails the table, and the names past the first eight are the ones an older module never asks for", () => {
  const root = { title: ["keys"], rows: [{ keys: "j", command: "Next row" }] };
  const table = { delay_ms: 0, border: "square", panels: {} };
  const keymap_modes = Object.fromEntries(WHICH_KEY_ROOT_MODES.map((name) => [name, { root, panels: {} }]));
  assert.deepEqual(which_key_table_of({ ...table, keymap_modes })?.keymap_modes, keymap_modes);
  assert.equal(which_key_table_of({ ...table, keymap_modes: { ...keymap_modes, sidebar: { root: { ...root, rows: [] }, panels: {} } } }), undefined);
  assert.deepEqual([...WHICH_KEY_LIST_MODES].sort(), [...new Set([...KEYMAP_MODE_NAMES, ...WHICH_KEY_ROOT_MODES, DEVTOOLS_ROWS_LIST, "media"])].sort(), "every name a table can hold is in the ordered list, or the extension drops it");
  assert.ok(WHICH_KEY_LIST_MODES.length <= MAX_WHICH_KEY_KEYMAP_MODES);
  for (const name of ["popup", "sidebar", "range", "item", "item_visual", "grab", "devtools"] as const) assert.ok(WHICH_KEY_LIST_MODES.indexOf(name) < LEGACY_MAX_WHICH_KEY_KEYMAP_MODES, name);
});

test("the rows walk in the shared matcher: a sequence waits, a match gives its op, a stray key matches nothing, and digits are plain keys", () => {
  const matcher = create_matcher(rows_matcher_keymap_of("popup", [row(["j"], "down"), row(["g", "g"], "first"), row(["1"], "last"), row(["<C-n>"], "down")]));
  const op = (token: string) => {
    const result = matcher.feed("popup", token);
    return result.kind_ === "match" ? (result.leaf as { op?: string }).op : result.kind_;
  };
  assert.equal(op("j"), "down");
  assert.equal(op("g"), "pending");
  assert.equal(op("g"), "first");
  assert.equal(op("1"), "last");
  assert.equal(op("<C-n>"), "down");
  assert.equal(op("x"), "no_match");
  assert.equal(op("g"), "pending");
  assert.equal(op("j"), "down", "a stray key after a prefix tries again as a first key");
});

test("a __proto__ token stays a key of the rows' branches and sets no prototype", () => {
  const root = rows_matcher_keymap_of("popup", [row(["__proto__", "a"], "down"), row(["b", "__proto__"], "up")]).modes["popup" as never] as { children: Record<string, { children?: object }> };
  assert.deepEqual(Object.keys(root.children), ["__proto__", "b"]);
  assert.equal(Object.getPrototypeOf(root.children), Object.prototype);
  assert.equal(Object.getPrototypeOf(root.children["b"]!.children), Object.prototype);
});

test("the which-key table keeps the prefix panels of the media list, and a bad one fails the table", () => {
  const panel = { title: ["+Hints"], rows: [{ keys: "m", command: "Follow media" }] };
  const table = { delay_ms: 500, border: "square", panels: {} };
  const keymap_modes = { media: { panels: { ";": panel } } };
  assert.deepEqual(which_key_table_of({ ...table, keymap_modes })?.keymap_modes, keymap_modes);
  assert.equal(which_key_table_of({ ...table, keymap_modes: { media: { panels: { ";": { ...panel, rows: [] } } } } }), undefined);
});
