// The keymap's `window` table: which rows stand at the compile, the rows the browser module gets, and what the lists of keys show with and without a module that takes them.
import assert from "node:assert/strict";
import { test } from "node:test";
import "../../src/background/command_modules.ts";
import { create_browser_module } from "../../src/background/browser_module.ts";
import { compile_config } from "../../src/background/compile.ts";
import { DEFAULT_SITE_ROWS } from "../../src/background/default_site_rows.ts";
import { create_keymap_messages } from "../../src/background/keymap_message.ts";
import type { KeymapEdits } from "../../src/background/edit_layers.ts";
import { page_keymap_for, keymap_snapshot_of } from "../../src/background/page_keymap.ts";
import { window_leaf_of, window_rows_of } from "../../src/background/window_keys.ts";
import { window_key_runs, window_table_note } from "../../src/help/keys_model.ts";
import { build_help_model, LISTED_KEYMAP_MODES } from "../../src/help/model.ts";
import { BROWSER_MODULE_STATE_STORAGE_KEY, validate_module_state } from "../../src/shared/browser_module_protocol.ts";
import type { ModuleState } from "../../src/shared/browser_module_protocol.ts";
import type { BindingRow } from "../../src/shared/messages/page.ts";
import { empty_config } from "../../src/shared/config/config_load.ts";
import type { MergedConfig } from "../../src/shared/config.ts";
import { key_labels } from "../../src/shared/completion/keys.ts";
import { KEYMAP_MODES, type KeymapConfig } from "../../src/shared/keymap.ts";
import { DEFAULT_KEYMAP } from "../../src/shared/keys/default_keymap.ts";
import { COMPILED_KEYMAP_STORAGE_KEY } from "../../src/shared/prefix_tree.ts";
import type { CompiledKeymap } from "../../src/shared/prefix_tree.ts";
import { check_args } from "../../src/shared/registry/check_args.ts";
import { registry } from "../../src/shared/registry/builtin.ts";
import { command_meta } from "../../src/shared/registry/index.ts";
import { shown_keymap } from "../../src/shared/window_table.ts";

const real_check = (id: string, args: Record<string, unknown> | undefined) => {
  const command = registry.get(id);
  const checked = command && check_args(command, args);
  return checked?.ok ? checked.args : undefined;
};
const FOCUS_UP = { id: "pane.focus_side", args: { direction: "up" } };
const NEXT_TAB = { id: "tab.next" };
function compiled(keymap: KeymapConfig = {}, { settings = {}, edits = {} }: { settings?: Partial<MergedConfig["settings"]>; edits?: KeymapEdits } = {}) {
  const config: MergedConfig = { ...empty_config(), keymap, settings: { ...empty_config().settings, ...settings } };
  return compile_config({ config, default_keymap: DEFAULT_KEYMAP, default_site_rows: DEFAULT_SITE_ROWS, get_command: (id) => registry.get(id), registry, enum_sources: {}, keymap_edits: edits });
}
const rows = (keymap: CompiledKeymap) => window_rows_of(keymap, real_check).map(({ key, direction }) => `${key}=${direction}`);
const DEFAULT_ROWS = ["<A-h>=left", "<A-j>=down", "<A-k>=up", "<A-l>=right"];
const without = (...keys: string[]) => DEFAULT_ROWS.filter((row) => !keys.some((key) => row.startsWith(key)));

test("the default window table moves the focus on Alt and h, j, k and l, and the chords beneath it keep their own commands", () => {
  const { compiled: keymap, warnings } = compiled();
  assert.deepEqual(rows(keymap), DEFAULT_ROWS);
  assert.deepEqual(window_rows_of(keymap, real_check)[0], { key: "<A-h>", op: "pane.focus_toward", direction: "left" });
  assert.deepEqual(warnings, []);
  const beneath = Object.fromEntries(Object.entries(keymap.modes.browser!.children).map(([key, node]) => [key, node.kind === "leaf" ? node.steps[0]!.invocation.id : ""]));
  assert.deepEqual(beneath, { "<A-j>": "tab.next", "<A-k>": "tab.prev", "<A-,>": "browser.focus_page", "<A-o>": "mode.normal_once" });
  assert.equal(Object.keys({ ...DEFAULT_KEYMAP.browser, ...DEFAULT_KEYMAP.window }).some((key) => key.startsWith("<AS-")), false, "no tab keys take the place of Alt+J and Alt+K");
  assert.equal((KEYMAP_MODES as readonly string[]).includes("window"), false, "the list content.js can reach");
});

test("the user's own key on a chord takes the default window row away, in any table, as an edit or on a site row", () => {
  const cases: [string, ReturnType<typeof compiled>][] = [
    ["browser", compiled({ browser: { "<A-j>": { id: "tab.close" } } })],
    ["browser, the default spelled out", compiled({ browser: { "<A-j>": NEXT_TAB } })],
    ["normal", compiled({ normal: { "<A-j>": NEXT_TAB } })],
    ["normal, as the start of a longer key", compiled({ normal: { "<A-j>x": NEXT_TAB } })],
    ["insert", compiled({ insert: { "<A-j>": { id: "mode.escape" } } })],
    ["popup", compiled({ popup: { "<A-j>": { id: "popup.move", args: { direction: "down" } } } })],
    ["another spelling", compiled({ normal: { "<A-J>": NEXT_TAB } })],
    ["a browser edit", compiled({}, { edits: { normal: { "<A-j>": "tab.next" } } })],
    ["a site row's bind", compiled({}, { settings: { site_rules: [{ site: "*://a.example/*", bind: { "<A-j>": NEXT_TAB } }] as never } })],
    ["a site row's keymap", compiled({}, { settings: { site_rules: [{ site: "*://a.example/*", keymap: { visual: { "<A-j>": { id: "mode.escape" } } } }] as never } })],
    ["a site row's pass", compiled({}, { settings: { site_rules: [{ site: "*://a.example/*", pass: "<A-j>" }] as never } })],
    ["an unbind in browser", compiled({ browser: { "<A-j>": null } })],
    ["an unbind in browser, as an edit", compiled({}, { edits: { browser: { "<A-j>": "" } } })],
    ["a site mode", compiled({}, { settings: { site_rules: [{ site: "*://a.example/*", modes: { own: { label: "Own", bind: { "<A-j>": NEXT_TAB } } } }] as never } })],
  ];
  for (const [where, { compiled: keymap, warnings }] of cases) {
    assert.deepEqual(rows(keymap), without("<A-j>"), where);
    assert.deepEqual(warnings, [], `${where} is the user's choice, not a mistake`);
  }
});

test("a user's own normal, insert or site key takes only the window row, and every default browser chord stays", () => {
  const browser_keys = (keymap: CompiledKeymap) => Object.keys(keymap.modes.browser!.children).sort();
  const all = browser_keys(compiled().compiled);
  const site = (rule: Record<string, unknown>) => ({ settings: { site_rules: [{ site: "*://a.example/*", ...rule }] as never } });
  const cases: [string, ReturnType<typeof compiled>][] = [
    ["normal <A-j>", compiled({ normal: { "<A-j>": { id: "tab.close" } } })],
    ["insert <A-k>", compiled({ insert: { "<A-k>": { id: "mode.escape" } } })],
    ["normal <A-l> as an edit", compiled({}, { edits: { normal: { "<A-l>": "tab.close" } } })],
    ["one site's <A-j>", compiled({}, site({ bind: { "<A-j>": NEXT_TAB } }))],
  ];
  for (const [name, { compiled: keymap }] of cases) assert.deepEqual(browser_keys(keymap), all, name);
});

test("a user key the compile refuses, an unbind in normal mode and a shipped site row leave the window row alone", () => {
  assert.deepEqual(rows(compiled({ normal: { "<A-j>": { id: "no.such" } } }).compiled), DEFAULT_ROWS);
  assert.deepEqual(rows(compiled({ normal: { "<A-j>": null } }).compiled), DEFAULT_ROWS);
  const { compiled: keymap } = compiled();
  const shipped = (keymap.site_rules ?? []).filter((rule) => rule.origin === "default");
  assert.ok(shipped.length > 0);
});

test("null restores the key beneath, and the user's own window row stands over every other table", () => {
  assert.deepEqual(rows(compiled({ window: { "<A-l>": null } }).compiled), without("<A-l>"));
  assert.deepEqual(rows(compiled({}, { edits: { window: { "<A-l>": "" } } }).compiled), without("<A-l>"));
  const own = compiled({ window: { "<A-j>": FOCUS_UP, "<C-A-x>": FOCUS_UP }, normal: { "<A-j>": NEXT_TAB } });
  assert.deepEqual(rows(own.compiled), ["<A-h>=left", "<A-j>=up", "<A-k>=up", "<A-l>=right", "<AC-x>=up"]);
  const none = compiled({ window: Object.fromEntries(Object.keys(DEFAULT_KEYMAP.window!).map((key) => [key, null])) });
  assert.deepEqual(rows(none.compiled), []);
  assert.equal(none.compiled.modes.window, undefined);
});

test("a window row with another command, several steps, a plain key, a sequence or past the limit is skipped with a warning", () => {
  const bad: [string, unknown][] = [["<A-x>", NEXT_TAB], ["<A-y>", [FOCUS_UP, FOCUS_UP]], ["x", FOCUS_UP], ["X", FOCUS_UP], ["<S-F5>", FOCUS_UP], ["<M-x>", FOCUS_UP], ["<A-z>x", FOCUS_UP]];
  for (const [key, binding] of bad) {
    const { compiled: keymap, warnings } = compiled({ window: { [key]: binding as never } });
    assert.deepEqual(rows(keymap), DEFAULT_ROWS, key);
    assert.equal(warnings.length, 1, key);
    assert.match(warnings[0]!, /^window: skipped/, key);
  }
  const many = compiled({ window: Object.fromEntries(Array.from({ length: 14 }, (_, index) => [`<C-A-${String.fromCharCode(97 + index)}>`, FOCUS_UP])) });
  assert.equal(rows(many.compiled).length, 16);
  assert.equal(many.warnings.filter((warning) => /at most 16 window keys/.test(warning)).length, 2);
  assert.equal(many.compiled.modes.window && Object.keys(many.compiled.modes.window.children).length, 16, "the lists show what the module gets");
});

test("a stored keymap with a row out of shape sends only the rows that fit", () => {
  const keymap = structuredClone(compiled().compiled);
  const children = keymap.modes.window!.children as Record<string, unknown>;
  children["x"] = children["<A-h>"];
  children["<A-x>"] = { kind: "branch", children: { y: children["<A-h>"] } };
  children["<A-y>"] = { kind: "leaf", steps: [{ invocation: { id: "tab.close", args: {} } }] };
  children["<A-z>"] = { kind: "leaf", steps: [{ invocation: { id: "pane.focus_side", args: { direction: "sideways" } } }] };
  assert.deepEqual(rows(keymap), DEFAULT_ROWS);
  assert.equal(window_leaf_of(keymap, "<A-y>", real_check), undefined);
  assert.equal(window_leaf_of(keymap, "<A-h>", real_check)?.steps[0]!.invocation.args?.["direction"], "left");
  assert.deepEqual(window_rows_of(undefined, real_check), []);
});

test("the module's state carries the rows with no hello, loses them with the table, and reads back through its own check", async () => {
  const written = async (keymap: CompiledKeymap, disabled = false) => {
    const data = new Map<string, unknown>();
    const module = create_browser_module({
      session: {
        get: async (key: string | string[]) => Object.fromEntries([key].flat().filter((name) => data.has(name)).map((name) => [name, data.get(name)])),
        set: async (items: Record<string, unknown>) => void Object.entries(items).forEach(([key, value]) => data.set(key, structuredClone(value))),
        remove: async (keys: string | string[]) => void [keys].flat().forEach((key) => data.delete(key)),
      } as never,
      is_on: async () => true,
      read_disabled: async () => disabled,
      read_keymap: async () => keymap,
      read_tab_records: async () => ({}),
      check_args: real_check,
      handlers: {},
      now: () => 10_000,
      later: () => undefined,
    });
    await module.sync();
    return data.get(BROWSER_MODULE_STATE_STORAGE_KEY) as ModuleState;
  };
  const state = await written(compiled().compiled);
  assert.deepEqual(state.window_keys?.map(({ key }) => key), ["<A-h>", "<A-j>", "<A-k>", "<A-l>"]);
  const checked = validate_module_state(state);
  assert.deepEqual(checked.ok && checked.value.window_keys, state.window_keys);
  assert.equal((await written(compiled({ window: { "<A-h>": null, "<A-j>": null, "<A-k>": null, "<A-l>": null } }).compiled)).window_keys, undefined);
  assert.equal((await written(compiled().compiled, true)).window_keys, undefined, "the toolbar switch is off");
});

test("a page gets no window table, from the background or in the locked page snapshot", async () => {
  const { compiled: keymap } = compiled();
  const reply = await page_keymap_for({ get: async () => ({ [COMPILED_KEYMAP_STORAGE_KEY]: keymap }) } as never, ["https://a.example/"]);
  assert.equal(reply?.keymap.modes.window, undefined);
  assert.ok(reply?.keymap.modes.browser?.children["<A-j>"]);
  assert.equal(keymap_snapshot_of(keymap)?.modes.window, undefined);
  assert.ok(keymap.modes.window, "the stored keymap keeps it");
});

test("the lists show the window keys in place of the ones they cover while a module takes them, and leave them out otherwise", () => {
  const { compiled: keymap } = compiled({ ignore: { "<A-j>": { id: "mode.set", args: { mode: "normal" } } }, window: { "<A-j>": { id: "pane.focus_side", args: { direction: "down" } } } });
  const taken = shown_keymap(keymap, true);
  assert.deepEqual(Object.keys(taken.modes.browser!.children).sort(), ["<A-,>", "<A-o>"]);
  assert.ok(taken.modes.window);
  assert.ok(taken.modes.ignore!.children["<A-j>"], "an ignored page keeps its keys");
  const alone = shown_keymap(keymap, false);
  assert.equal(alone.modes.window, undefined);
  assert.deepEqual(alone.modes.browser, keymap.modes.browser);

  const commands = registry.list().map(command_meta);
  const help_keys = (shown: CompiledKeymap, id: string) => build_help_model(commands, shown, []).groups.flatMap((group) => group.commands).find((command) => command.id === id)!.keys.map((row) => `${row.mode} ${row.keys}`);
  assert.ok(help_keys(taken, "pane.focus_side").includes("window <A-h>"));
  assert.ok(!help_keys(taken, "tab.next").includes("browser <A-j>"));
  assert.ok(!help_keys(alone, "pane.focus_side").some((key) => key.startsWith("window")));
  assert.ok(help_keys(alone, "tab.next").includes("browser <A-j>"));
  // The keys column folds the rest of a command's keys into a number, so the count is what differs.
  assert.deepEqual([key_labels(alone, commands, "normal").get("tab.next"), key_labels(taken, commands, "normal").get("tab.next")], ["J ]t +1", "J ]t"]);
});

test("the key settings list the window table, say which keys it covers, and say why a default window key stands back", async () => {
  assert.ok(LISTED_KEYMAP_MODES.includes("window"));
  const stored: { edits: KeymapEdits } = { edits: { normal: { "<A-j>": "tab.close" } } };
  const config = empty_config();
  const compile = (edits: KeymapEdits) => compile_config({ config, default_keymap: DEFAULT_KEYMAP, get_command: (id) => registry.get(id), registry, enum_sources: {}, keymap_edits: edits });
  const state_now = async () => ({ config, layers: { keymap: stored.edits }, compile: (layers: { keymap: KeymapEdits }) => compile(layers.keymap) });
  const messages = create_keymap_messages({ default_keymap: DEFAULT_KEYMAP, registry, read_keymap_state: state_now, change_layers: async (_kind, decide) => void (stored.edits = decide(stored.edits, await state_now()) ?? stored.edits) });
  const list = async () => {
    const answer = await messages.list();
    assert.ok(answer.ok);
    return answer.bindings;
  };
  const listed = await list();
  const row = (all: readonly BindingRow[], mode: string, keys: string) => all.find((each) => each.mode === mode && each.keys === keys)!;
  assert.equal(row(listed, "window", "<A-j>").skipped, "gives way to what you set for this chord");
  assert.equal(row(listed, "browser", "<A-j>").skipped, undefined, "the default browser chord still runs");
  assert.equal(row(listed, "window", "<A-h>").skipped, undefined);
  stored.edits = { normal: { "<A-j>": "tab.close" } };
  assert.equal(window_key_runs(row(listed, "browser", "<A-k>"), listed, true), true);
  assert.equal(window_key_runs(row(listed, "browser", "<A-k>"), listed, false), false);
  assert.equal(window_key_runs(row(listed, "browser", "<A-j>"), listed, true), false, "the window key on it stands back");
  assert.equal(window_key_runs(row(listed, "window", "<A-l>"), listed, true), false);
  assert.notEqual(window_table_note(true), window_table_note(false));
  assert.match(window_table_note(true, true), /in a DevTools window/);
  assert.doesNotMatch(window_table_note(true), /DevTools/, "a module from before the panes inside DevTools");

  const bound = await messages.change({ type: "change_keymap", mode: "window", keys: "<A-x>", action: "set", text: "pane.focus_side up" });
  assert.ok(bound.ok, JSON.stringify(bound));
  assert.deepEqual(stored.edits.window, { "<A-x>": "pane.focus_side up" });
  for (const [keys, text] of [["<A-y>", "tab.next"], ["x", "pane.focus_side up"], ["<A-x>y", "pane.focus_side up"], ["<M-x>", "pane.focus_side up"]] as const) {
    const refused = await messages.change({ type: "change_keymap", mode: "window", keys, action: "set", text });
    assert.equal(refused.ok, false, `${keys} ${text}`);
  }
  await messages.change({ type: "change_keymap", mode: "window", keys: "<A-k>", action: "remove" });
  const removed = await list();
  assert.equal(row(removed, "window", "<A-k>").origin, "removed");
  assert.equal(window_key_runs(row(removed, "browser", "<A-k>"), removed, true), false, "the key beneath runs again");
});
