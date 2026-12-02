import assert from "node:assert/strict";
import { test } from "node:test";
import "../../src/background/command_modules.ts";
import { compile_config } from "../../src/background/compile.ts";
import { DEFAULT_SITE_ROWS } from "../../src/background/default_site_rows.ts";
import { media_rows_of } from "../../src/background/browser_module_media_keys.ts";
import { create_browser_module } from "../../src/background/browser_module.ts";
import { BROWSER_MODULE_HELLO_STORAGE_KEY, BROWSER_MODULE_STATE_STORAGE_KEY, HELLO_FEATURE_BITS, HELLO_MIN_INTERVAL_MS } from "../../src/shared/browser_module_protocol.ts";
import type { ModuleState, ScopeNode } from "../../src/shared/browser_module_protocol.ts";
import { locked_page_command_ids, scope_tree_of } from "../../src/shared/browser_module_scope.ts";
import { MAX_MEDIA_PASS_KEYS, media_keys_of } from "../../src/shared/browser_module_protocol.ts";
import type { MediaKeys } from "../../src/shared/browser_module_protocol.ts";
import { empty_config } from "../../src/shared/config/config_load.ts";
import { DEFAULT_KEYMAP } from "../../src/shared/keys/default_keymap.ts";
import { registry } from "../../src/shared/registry/builtin.ts";
import { check_args } from "../../src/shared/registry/check_args.ts";
import type { CompiledKeymap } from "../../src/shared/prefix_tree.ts";

const find_command = (id: string) => registry.get(id);
const real_check = (id: string, args: Record<string, unknown> | undefined) => {
  const command = registry.get(id);
  const checked = command && check_args(command, args);
  return checked?.ok ? checked.args : undefined;
};
const compiled = (keymap: Record<string, unknown> = {}): CompiledKeymap =>
  compile_config({ config: { ...empty_config(), keymap: keymap as never }, default_keymap: DEFAULT_KEYMAP, default_site_rows: DEFAULT_SITE_ROWS, get_command: find_command, enum_sources: {} }).compiled;
const tree_of = (keymap: CompiledKeymap) => scope_tree_of(keymap, new Set([...locked_page_command_ids(registry.list()), "hint"]), real_check);
const pairs = (keys: MediaKeys | undefined) => (keys?.rows ?? []).map((row) => `${row.keys.join(" ")}=${row.action}${row.value ? `:${row.value}` : ""}`);

const DEFAULT_ROWS = ["$=seek:end", "%=seek:percent", ",=frame:down", ".=frame:up", "0=seek:reset", "<=speed:down", "<C-[>=leave", "<Escape>=leave", "<Space>=play_pause", "==speed:reset", ">=speed:up", "F=fullscreen", "H=skip:previous", "L=skip:next", "P=pip", "c=captions", "h=seek:down", "j=volume:down", "k=volume:up", "l=seek:up", "m=mute", "p=play_pause", "q=quality", "r=loop"];

test("the default keymap gives the media mode its own keys and leaves the hints and the line to the walk as full paths", () => {
  const keymap = compiled();
  const keys = media_rows_of(keymap, tree_of(keymap), real_check)!;
  assert.deepEqual(pairs(keys), DEFAULT_ROWS);
  assert.ok(!pairs(keys).includes("?=which_key"), "no row for ? without the media_which_key bit");
  assert.deepEqual([...pairs(media_rows_of(keymap, tree_of(keymap), real_check, true))].sort(), [...DEFAULT_ROWS, "<A-?>=which_key", "?=which_key"].sort());
  // `i` (the info line) goes only to a module with media_info, and reaches the page otherwise.
  assert.ok(!pairs(keys).includes("i=info"));
  assert.deepEqual(pairs(media_rows_of(keymap, tree_of(keymap), real_check, false, true)), [...DEFAULT_ROWS, "i=info"].sort());
  assert.deepEqual(keys.pass, [":", "; M", "; m", "; y m", "A", "f"], "full paths, so the rest of the ; group stays the page's");
  assert.deepEqual(media_keys_of(keys), keys);
});

test("a module without media_info gets no info row and no info key line, and one with it gets both", async () => {
  const { module, state, say_hello } = setup();
  await module.sync();
  await say_hello([HELLO_FEATURE_BITS.hint_media, HELLO_FEATURE_BITS.hint_media_mode, HELLO_FEATURE_BITS.media_which_key]);
  assert.ok(!pairs(state().media_keys).includes("i=info"));
  await say_hello([HELLO_FEATURE_BITS.hint_media, HELLO_FEATURE_BITS.hint_media_mode, HELLO_FEATURE_BITS.media_which_key, HELLO_FEATURE_BITS.media_info]);
  assert.ok(pairs(state().media_keys).includes("i=info"));
  assert.deepEqual(media_keys_of(state().media_keys), state().media_keys);
});

test("a one-shot key bound to the info action reaches only a module with media_info, so an older module keeps its whole tree", async () => {
  const { module, state, say_hello } = setup(compiled({ normal: { ai: { id: "media.act", args: { action: "info" } } } }));
  const bound = () => JSON.stringify(state().tree).includes('"info"');
  await module.sync();
  await say_hello([HELLO_FEATURE_BITS.hint_media, HELLO_FEATURE_BITS.hint_media_mode]);
  assert.ok(!bound() && state().tree, "the tree stays and has no info key");
  await say_hello([HELLO_FEATURE_BITS.hint_media, HELLO_FEATURE_BITS.hint_media_mode, HELLO_FEATURE_BITS.media_info]);
  assert.ok(bound());
});

test("a remapped which-key key follows, and an unbound one takes no row", () => {
  const remapped = compiled({ media: { "?": null, W: { id: "help.whichkey" } } });
  assert.ok(pairs(media_rows_of(remapped, tree_of(remapped), real_check, true)).includes("W=which_key"));
  assert.ok(!pairs(media_rows_of(remapped, tree_of(remapped), real_check, true)).includes("?=which_key"));
  const unbound = compiled({ media: { "?": null, "<A-?>": null } });
  assert.deepEqual(pairs(media_rows_of(unbound, tree_of(unbound), real_check, true)).filter((row) => row.endsWith("=which_key")), []);
});

test("a remap in the media section follows, and an unbound key takes no row", () => {
  const keymap = compiled({ media: { m: "", M: { id: "media.act", args: { action: "mute" } }, x: { id: "mode.escape" } } });
  const rows = pairs(media_rows_of(keymap, tree_of(keymap), real_check));
  assert.ok(rows.includes("M=mute") && rows.includes("x=leave"), rows.join(" "));
  assert.ok(!rows.includes("m=mute"));
});

const setup = (keymap = compiled()) => {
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
  const say_hello = async (bits: number[], extra: Record<string, unknown> = {}) => {
    data.set(BROWSER_MODULE_HELLO_STORAGE_KEY, { v: 1, module_version: "1", mode_keys: true, ...extra, b: bits.reduce((sum, bit) => sum + 2 ** bit, 0).toString(16) });
    now += HELLO_MIN_INTERVAL_MS + 1;
    module.read_hello();
    timers.splice(0).forEach((run) => run());
    for (let turn = 0; turn < 4; turn++) await module.tab_changed("0", undefined);
  };
  return { module, state, say_hello };
};
const aa_of = (state: ModuleState) => ((state.tree?.children["a"] as { children?: Record<string, ScopeNode> } | undefined)?.children ?? {})["a"];

test("the table, aa and the mode's actions go only to a module whose hello says hint_media_mode, so an older module keeps its whole tree", async () => {
  const { module, state, say_hello } = setup();
  await module.sync();
  assert.equal(state().media_keys, undefined, "no hello yet");
  assert.equal(aa_of(state()), undefined);
  await say_hello([HELLO_FEATURE_BITS.hint_media]);
  assert.equal(state().media_keys, undefined, "a module with the one-shot keys only");
  assert.equal(aa_of(state()), undefined);
  assert.ok(state().tree?.children["a"], "the one-shot keys stay");
  await say_hello([HELLO_FEATURE_BITS.hint_media, HELLO_FEATURE_BITS.hint_media_mode]);
  assert.deepEqual(pairs(state().media_keys), DEFAULT_ROWS);
  assert.deepEqual(JSON.parse(JSON.stringify(aa_of(state()))), { native: "media.act", args: { action: "enter" }, count_rule: { param: "times" } });
});

test("a module without media_which_key gets no which_key row, so ? stays the page's, and one with it gets the row and the panel", async () => {
  const { module, state, say_hello } = setup();
  await module.sync();
  await say_hello([HELLO_FEATURE_BITS.hint_media, HELLO_FEATURE_BITS.hint_media_mode]);
  assert.ok(!pairs(state().media_keys).includes("?=which_key"));
  assert.equal(state().which_key?.media, undefined);
  await say_hello([HELLO_FEATURE_BITS.hint_media, HELLO_FEATURE_BITS.hint_media_mode, HELLO_FEATURE_BITS.media_which_key]);
  assert.ok(pairs(state().media_keys).includes("?=which_key"));
  assert.ok(state().which_key?.media);
});

const pass_of = (keymap: CompiledKeymap) => media_rows_of(keymap, tree_of(keymap), real_check)?.pass;

test("the pass paths follow a remap of a listed key, up to the eight keys of a sequence", () => {
  assert.deepEqual(pass_of(compiled({ normal: { f: null, fab: { id: "hint.run" } } })), [":", "; M", "; m", "; y m", "A", "f a b"]);
  const longest = "fabcdegh";
  assert.deepEqual(pass_of(compiled({ normal: { f: null, [longest]: { id: "hint.run" } } })), [":", "; M", "; m", "; y m", "A", [...longest].join(" ")]);
  // The tree holds no longer sequence, so the walk runs none.
  const past = compiled({ normal: { f: null, [`${longest}i`]: { id: "hint.run" } } });
  assert.deepEqual(pass_of(past), [":", "; M", "; m", "; y m", "A"]);
});

test("a listed key the user unbinds, or rebinds to a key of the mode's own, is no pass path", () => {
  assert.deepEqual(pass_of(compiled({ normal: { ";m": null, A: null } })), [":", "; M", "; y m", "f"]);
  assert.deepEqual(pass_of(compiled({ media: { f: null, "A": { id: "media.act", args: { action: "loop" } } } })), [":", "; M", "; m", "; y m"]);
  const rebound = compiled({ normal: { f: { id: "media.act", args: { action: "mute" } } } });
  assert.deepEqual(pass_of(rebound), [":", "; M", "; m", "; y m", "A"]);
  assert.ok(pairs(media_rows_of(rebound, tree_of(rebound), real_check)).includes("f=mute"), "a media action is a row");
});

test("more pass paths than the field holds refuse the whole table, so none is cut silently", () => {
  const hints = (count: number) => Object.fromEntries([..."abcdefghijklmnop"].slice(0, count).map((key) => [`f${key}`, { id: "hint.run" }]));
  // The five other paths of the default keymap take the rest of the field.
  assert.equal(pass_of(compiled({ normal: { f: null, ...hints(MAX_MEDIA_PASS_KEYS - 5) } }))?.length, MAX_MEDIA_PASS_KEYS);
  assert.equal(pass_of(compiled({ normal: { f: null, ...hints(MAX_MEDIA_PASS_KEYS - 4) } })), undefined);
});

const MEDIA_BITS = [HELLO_FEATURE_BITS.hint_media, HELLO_FEATURE_BITS.hint_media_mode, HELLO_FEATURE_BITS.media_which_key];
const media_panels_of = (state: ModuleState) => state.which_key?.keymap_modes?.media?.panels;
const rows_of_panel = (state: ModuleState, path: string) => media_panels_of(state)?.[path]?.rows.map((row) => row.keys);

test("the media mode's which-key panels list the paths of the table's pass list, so a path the module cannot run is never listed", async () => {
  const { module, state, say_hello } = setup();
  await module.sync();
  await say_hello(MEDIA_BITS, { m: 16 });
  assert.deepEqual(state().media_keys?.pass.filter((path) => path.startsWith(";")), ["; M", "; m", "; y m"]);
  assert.deepEqual(Object.keys(media_panels_of(state()) ?? {}).sort(), [";", "; y"]);
  assert.deepEqual(rows_of_panel(state(), ";")?.sort(), ["M", "m", "y"]);
  assert.deepEqual(rows_of_panel(state(), "; y"), ["m"]);
  assert.equal(state().which_key?.keymap_modes?.media?.root, undefined, "the key list stays the table's media panel");
  // An older module without hint_media_mode gets no table, so no panel lists a path it cannot run.
  await say_hello([HELLO_FEATURE_BITS.hint_media], { m: 16 });
  assert.equal(state().media_keys, undefined);
  assert.equal(media_panels_of(state()), undefined);
});

test("the media panels follow the pass list when an unbound key takes a group off it, and a delay of 0 sends none", async () => {
  const taken = compiled({ media: { ";": null } });
  const remapped = setup(taken);
  await remapped.module.sync();
  await remapped.say_hello(MEDIA_BITS, { m: 16 });
  assert.deepEqual(remapped.state().media_keys?.pass.filter((path) => path.startsWith(";")), []);
  assert.equal(media_panels_of(remapped.state()), undefined, "no pass path, no panel");
  const off = setup({ ...compiled(), which_key_delay_ms: 0 });
  await off.module.sync();
  await off.say_hello(MEDIA_BITS, { m: 16 });
  assert.ok(off.state().media_keys);
  assert.equal(media_panels_of(off.state()), undefined);
});
