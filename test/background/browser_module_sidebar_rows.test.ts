import assert from "node:assert/strict";
import { test } from "node:test";
import "../../src/background/command_modules.ts";
import { arm_sidebar_once, create_browser_module, take_held_keys, focus_keys_of_keymap, pane_groups_of_keymap, sidebar_groups_of_keymap, normal_once_keys_of_keymap, sidebar_rows_of, tab_range_rows_of } from "../../src/background/browser_module.ts";
import { compile_config } from "../../src/background/compile.ts";
import { DEFAULT_SITE_ROWS } from "../../src/background/default_site_rows.ts";
import { empty_config } from "../../src/shared/config/config_load.ts";
import { DEFAULT_KEYMAP } from "../../src/shared/keys/default_keymap.ts";
import { registry } from "../../src/shared/registry/builtin.ts";
import { check_args } from "../../src/shared/registry/check_args.ts";
import type { CheckCommandArgs } from "../../src/background/browser_module.ts";
import { range_run_of } from "../../src/shared/browser_module_scope.ts";
import { BROWSER_MODULE_PROTOCOL_VERSION, BROWSER_MODULE_STATE_STORAGE_KEY, focus_keys_of, MAX_KEY_ROWS, normal_once_keys_of, tab_range_keys_of } from "../../src/shared/browser_module_protocol.ts";
import type { ModuleArgs, ModuleStatus } from "../../src/shared/browser_module_protocol.ts";
import { create_module_call } from "../../src/background/browser_module_call.ts";
import { COMPILED_KEYMAP_VERSION } from "../../src/shared/prefix_tree.ts";
import type { CompiledKeymap, TreeLeaf, TreeNode } from "../../src/shared/prefix_tree.ts";

// The sidebar commands join the registry with the sidebar mode, so these tests pass a check that accepts any args.
const any_args: CheckCommandArgs = (_id, args) => args ?? {};
const leaf = (id: string, more: Partial<TreeLeaf> = {}): TreeLeaf => ({ kind: "leaf", steps: [{ invocation: { id }, runs_in: "background", count_rule: "repeat" }], ...more });
const branch = (children: Record<string, TreeNode>): TreeNode => ({ kind: "branch", children });
const keymap = (sidebar: Record<string, TreeNode>): CompiledKeymap =>
  ({ format_version: COMPILED_KEYMAP_VERSION, modes: { normal: branch({ J: leaf("tab.next") }), sidebar: branch(sidebar) }, mode_indicator: "always", which_key_delay_ms: 0, toast_ms: 1, toast_error_ms: 1 }) as unknown as CompiledKeymap;

test("sidebar rows take one- and two-key leaves of the sidebar commands from the sidebar mode, in key order", () => {
  const rows = sidebar_rows_of(keymap({ k: leaf("sidebar.up"), j: leaf("sidebar.down"), g: branch({ g: leaf("sidebar.first") }), "<Escape>": leaf("sidebar.leave"), G: leaf("sidebar.last") }), any_args);
  assert.deepEqual(rows, [
    { keys: ["<Escape>"], id: "sidebar.leave" },
    { keys: ["G"], id: "sidebar.last" },
    { keys: ["g", "g"], id: "sidebar.first" },
    { keys: ["j"], id: "sidebar.down" },
    { keys: ["k"], id: "sidebar.up" },
  ]);
});

test("an older module keeps the default d as the close, drops any other duplicate key, and gets the inert row it shadows", () => {
  const table = keymap({ d: leaf("sidebar.duplicate"), Y: leaf("sidebar.duplicate"), D: leaf("sidebar.inert"), x: leaf("sidebar.close_item") });
  assert.deepEqual(sidebar_rows_of(table, any_args), [
    { keys: ["D"], id: "sidebar.inert" },
    { keys: ["d"], id: "sidebar.close_item" },
    { keys: ["x"], id: "sidebar.close_item" },
  ]);
  assert.deepEqual(sidebar_rows_of(table, any_args, false, false, true), [
    { keys: ["D"], id: "sidebar.inert" },
    { keys: ["Y"], id: "sidebar.duplicate" },
    { keys: ["d"], id: "sidebar.duplicate" },
    { keys: ["x"], id: "sidebar.close_item" },
  ]);
});

test("sidebar rows skip other commands, guarded and multi-step leaves, three-key sequences, refused args and an absent mode", () => {
  const two = leaf("sidebar.down");
  two.steps.push(two.steps[0]!);
  const rows = sidebar_rows_of(
    keymap({ x: leaf("tab.close"), a: leaf("sidebar.down", { when_focus: "input" }), b: two, z: branch({ z: branch({ z: leaf("sidebar.first") }) }), d: leaf("sidebar.close_item") }),
    any_args,
  );
  assert.deepEqual(rows, [{ keys: ["d"], id: "sidebar.close_item" }]);
  assert.deepEqual(sidebar_rows_of(keymap({ j: leaf("sidebar.down") }), () => undefined), []);
  assert.deepEqual(sidebar_rows_of(undefined, any_args), []);
  const many = Object.fromEntries(Array.from({ length: MAX_KEY_ROWS + 5 }, (_, index) => [`<F${index + 1}>`, leaf("sidebar.down")]));
  assert.equal(sidebar_rows_of(keymap(many), any_args).length, MAX_KEY_ROWS);
});

test("the state carries the sidebar table, and none while the switch is off", async () => {
  for (const disabled of [false, true]) {
    const bucket: Record<string, unknown> = {};
    const module = create_browser_module({
      session: { get: async (key) => ({ [key as string]: bucket[key as string] }), set: async (items) => void Object.assign(bucket, items), remove: async () => undefined },
      is_on: async () => true,
      read_disabled: async () => disabled,
      read_keymap: async () => keymap({ j: leaf("sidebar.down") }),
      read_tab_records: async () => ({}),
      check_args: any_args,
      handlers: {},
      now: () => 0,
      later: () => undefined,
    });
    await module.sync();
    const written = bucket[BROWSER_MODULE_STATE_STORAGE_KEY] as { sidebar_keys?: unknown };
    assert.deepEqual(written.sidebar_keys, disabled ? undefined : [{ keys: ["j"], id: "sidebar.down" }]);
  }
});

// A module channel that answers each request as the module core would: `answer` is the reply's ok and error.
function module_answering(answer: { ok: boolean; error?: string; value?: string }, status: ModuleStatus["result"] = "matched") {
  const kinds: string[] = [];
  const module_call = create_module_call({
    send: async (kind, _args, on_id) => {
      kinds.push(kind);
      on_id?.("m1");
      setImmediate(() => module_call.hear({ v: BROWSER_MODULE_PROTOCOL_VERSION, reply_to: "m1", ...answer }));
      return { ok: true, id: "m1" };
    },
    withdraw: async () => undefined,
    read_status: async () => ({ result: status }) as ModuleStatus,
    later: () => () => undefined,
  });
  return { kinds, call: (kind: string, args: ModuleArgs) => module_call.call(kind, args) };
}

// The shortcut handler runs the page's own arm whenever arm_sidebar_once is false.
test("<A-o> falls back to the page arm, without a word, when a module older than sidebar.normal_once refuses the kind", async (t) => {
  const logged = [t.mock.method(console, "warn"), t.mock.method(console, "error"), t.mock.method(console, "info")];
  const older = module_answering({ ok: false, error: "the kind is not on the allow list" });
  assert.equal(await arm_sidebar_once(older.call), false);
  assert.deepEqual(older.kinds, ["sidebar.normal_once"]);
  assert.deepEqual(logged.map((spy) => spy.mock.callCount()), [0, 0, 0]);
});

test("<A-o> skips the page arm when the module armed the sidebar, and sends nothing with the module off", async () => {
  const known = module_answering({ ok: true });
  assert.equal(await arm_sidebar_once(known.call), true);
  assert.deepEqual(known.kinds, ["sidebar.normal_once"]);
  const outside = module_answering({ ok: false, error: "The focus is not in the sidebar" });
  assert.equal(await arm_sidebar_once(outside.call), false);
  const off = module_answering({ ok: true }, "waiting");
  assert.equal(await arm_sidebar_once(off.call), false);
  assert.deepEqual(off.kinds, []);
});

test("the pane groups are the one-key prefixes that mostly hold pane command leaves", () => {
  const keymap = (normal: unknown) => ({ format_version: COMPILED_KEYMAP_VERSION, modes: { normal }, mode_indicator: "always", which_key_delay_ms: 0, toast_ms: 1, toast_error_ms: 1 }) as unknown as CompiledKeymap;
  const pane = (...keys: string[]) => branch(Object.fromEntries(keys.map((key) => [key, leaf("pane.move")])));
  // The default group also holds two tab commands.
  assert.deepEqual(pane_groups_of_keymap(keymap(branch({ g: branch({ t: leaf("tab.goto") }), e: branch({ H: leaf("pane.focus"), L: leaf("pane.move"), p: leaf("tab.split_other") }) }))), ["e"]);
  // A partial move keeps the old key and adds the new one, a full move leaves one.
  assert.deepEqual(pane_groups_of_keymap(keymap(branch({ e: branch({ h: leaf("pane.focus_side"), l: leaf("pane.focus_side") }), Q: pane("H", "L", "J") }))), ["e", "Q"]);
  assert.deepEqual(pane_groups_of_keymap(keymap(branch({ Q: pane("H", "L") }))), ["Q"]);
  // A tie keeps both, in tree order.
  assert.deepEqual(pane_groups_of_keymap(keymap(branch({ Z: pane("H"), Q: pane("H") }))), ["Z", "Q"]);
  // A mixed prefix is never claimed, with one stray pane leaf or none.
  assert.deepEqual(pane_groups_of_keymap(keymap(branch({ g: branch({ B: leaf("hint.browser"), t: leaf("tab.goto"), p: leaf("pane.focus") }), ",": branch({ e: leaf("pane.focus"), r: leaf("config.reload"), s: leaf("tab.next") }) }))), []);
  // Modifier chords, a deeper prefix and a bare leaf are left out.
  assert.deepEqual(pane_groups_of_keymap(keymap(branch({ "<AC-e>": pane("H"), "<CS-e>": pane("H"), "<MS-e>": pane("H"), "<S-e>": pane("H") }))), ["<S-e>"]);
  // Exactly half pane leaves is not more than half.
  assert.deepEqual(pane_groups_of_keymap(keymap(branch({ x: branch({ a: leaf("pane.move"), b: leaf("tab.next") }) }))), []);
  assert.deepEqual(pane_groups_of_keymap(keymap(branch({ "<C-e>": pane("H"), "<A-x>": pane("H"), g: branch({ e: pane("H") }), x: leaf("pane.move") }))), []);
  // At most four, in tree order.
  assert.deepEqual(pane_groups_of_keymap(keymap(branch({ a: pane("H"), b: pane("H"), c: pane("H"), d: pane("H"), e: pane("H") }))), ["a", "b", "c", "d"]);
  assert.deepEqual(pane_groups_of_keymap(undefined), []);
});

test("the keys the module held behind a one-shot line key come back cleaned and capped, and an older or absent module gives none", async () => {
  const held = module_answering({ ok: true, value: "ab\u0007c\u202e" });
  assert.equal(await take_held_keys(held.call), "abc");
  assert.deepEqual(held.kinds, ["held_keys.take"]);
  assert.equal(await take_held_keys(module_answering({ ok: true, value: "x".repeat(40) }).call), "x".repeat(32));
  assert.equal(await take_held_keys(module_answering({ ok: false, error: "the kind is not on the allow list" }).call), "");
  const off = module_answering({ ok: true, value: "x" }, "waiting");
  assert.equal(await take_held_keys(off.call), "");
  assert.deepEqual(off.kinds, []);
});

test("the state names the chords of mode.normal_once and the tree's forward keys that move the focus", () => {
  const compiled = { format_version: COMPILED_KEYMAP_VERSION, modes: { normal: branch({ g: branch({ t: leaf("tab.goto"), p: leaf("pane.focus") }), "<C-w>": leaf("browser.focus_page") }), browser: branch({ "<A-o>": leaf("mode.normal_once"), "<A-j>": leaf("tab.next"), "<A-p>": leaf("mode.normal_once") }) }, mode_indicator: "always", which_key_delay_ms: 0, toast_ms: 1, toast_error_ms: 1 } as unknown as CompiledKeymap;
  assert.deepEqual(normal_once_keys_of_keymap(compiled), ["<A-o>", "<A-p>"]);
  assert.deepEqual(normal_once_keys_of_keymap(undefined), []);
  const tree = { children: { g: { children: { t: "forward", p: "forward" } }, "<C-w>": "forward" } } as const;
  assert.deepEqual(focus_keys_of_keymap(compiled, tree), ["g p", "<C-w>"]);
  assert.deepEqual(normal_once_keys_of(["<A-o>", "two words"]), undefined);
  assert.deepEqual(focus_keys_of(["g p", 3]), undefined);
});

// ---- The tab range in the vertical strip.

const real_check: CheckCommandArgs = (id, args) => {
  const command = registry.get(id);
  const checked = command && check_args(command, args);
  return checked?.ok ? checked.args : undefined;
};
const compiled_default = (): CompiledKeymap => compile_config({ config: { ...empty_config(), keymap: {} }, default_keymap: DEFAULT_KEYMAP, default_site_rows: DEFAULT_SITE_ROWS, get_command: (id) => registry.get(id), enum_sources: {} }).compiled;

test("the default keymap gives the strip's range table, and the sidebar table the v that starts it", () => {
  const keymap = compiled_default();
  const rows = tab_range_rows_of(keymap, real_check);
  const by_kind = (kind: string) => rows.filter((row) => row.kind === kind).map((row) => row.keys.join(" "));
  assert.deepEqual(by_kind("move"), ["G", "g g", "j", "k"]);
  assert.deepEqual(by_kind("act"), ["R", "U", "W D", "W a", "b A", "b a", "b d", "d", "g A", "g a", "g d", "g w", "m", "p", "r", "u", "w m", "w n", "x", "y m", "y o", "y t", "y y"]);
  assert.deepEqual(by_kind("end"), ["<C-[>", "<Escape>"]);
  assert.deepEqual(rows.filter((row) => row.line).map((row) => row.keys.join(" ")), ["W a", "b A", "g a", "g w", "w m", "w n"], "the rows that open the command line");
  // The keys of normal mode that end the range first, and the key panel, need a page.
  assert.ok(!rows.some((row) => ["g t", "?", "<A-?>"].includes(row.keys.join(" "))));
  assert.deepEqual(tab_range_keys_of(rows), rows);
  assert.ok(sidebar_rows_of(keymap, real_check).some((row) => row.keys.join(" ") === "v" && row.id === "sidebar.visual"));
});

test("a row that keeps the range and ends in one prompted tab.act is an act row, and any other prompt is left out", () => {
  const step = (id: string, args: Record<string, unknown>, prompt?: string) => ({ invocation: { id, args, ...(prompt !== undefined && { prompt: { param: prompt } }) }, runs_in: "background" as const, count_rule: "repeat" as const });
  const keep = step("tab.visual", { action: "keep" });
  const ask = step("tab.act", { action: "workspace" }, "workspace");
  const leave = step("mode.set", { mode: "normal" });
  const rows_of = (steps: TreeLeaf["steps"], check = any_args, more: Partial<TreeLeaf> = {}) => tab_range_rows_of({ ...keymap({}), modes: { normal: branch({}), tab_visual: branch({ x: { kind: "leaf", steps, ...more } as TreeLeaf }) } } as unknown as CompiledKeymap, check);
  assert.deepEqual(rows_of([keep, leave, ask]), [{ keys: ["x"], kind: "act", line: true }]);
  assert.deepEqual(rows_of([keep, ask]), [{ keys: ["x"], kind: "act", line: true }]);
  for (const [why, steps] of Object.entries({ "no keep": [ask], "only a leave": [leave, ask], "a prompt that is not last": [ask, keep], "two keeps": [keep, keep, ask], "a range end": [step("tab.visual", { action: "end" }), ask], "an action before it": [keep, step("tab.act", { action: "pin" }), ask], "another command": [keep, step("workspace.open", {}, "name")], "two prompts": [keep, ask, ask] })) assert.deepEqual(rows_of(steps as TreeLeaf["steps"]), [], why);
  assert.deepEqual(rows_of([keep, ask], () => undefined), [], "the steps before the prompt are checked");
  assert.deepEqual(rows_of([keep, ask], any_args, { when_focus: "input" }), [], "a guard");
  assert.deepEqual(rows_of([keep, { ...ask, capture: "workspace" }]), [], "a capture on the prompt");
  assert.deepEqual(rows_of([keep, { ...ask, register: true }] as TreeLeaf["steps"]), [], "a register on the prompt");
  assert.equal(range_run_of({ ...keymap({}), modes: { sidebar: branch({ x: { kind: "leaf", steps: [keep, ask] } as TreeLeaf }) } } as unknown as CompiledKeymap, "sidebar", ["x"]), undefined, "a key of the sidebar's own tree");
});

test("a user's own w leaf in the range wins over wn and wm, which are skipped with a warning, and the strip keeps a whole table", () => {
  const { compiled, warnings } = compile_config({ config: { ...empty_config(), keymap: { tab_visual: { w: { id: "tab.act", args: { action: "pin" } } } } }, default_keymap: DEFAULT_KEYMAP, default_site_rows: DEFAULT_SITE_ROWS, get_command: (id) => registry.get(id), enum_sources: {} });
  assert.equal(warnings.length, 2, JSON.stringify(warnings));
  for (const key of ["wn", "wm"]) assert.ok(warnings.some((warning) => JSON.stringify(warning).includes(key)), key);
  const keys = tab_range_rows_of(compiled, real_check).map((row) => row.keys.join(" "));
  assert.deepEqual(keys.filter((key) => key.startsWith("w")), ["w"]);
  assert.ok(keys.includes("d"));
});

test("the range table leaves out a leaf with another command, two actions, a guard, a prompt or refused args, and is empty with no keymap", () => {
  const range = (children: Record<string, TreeNode>): CompiledKeymap => ({ ...keymap({}), modes: { normal: branch({}), tab_visual: branch(children) } }) as unknown as CompiledKeymap;
  const with_args = (id: string, args: Record<string, unknown>, more: Partial<TreeLeaf> = {}): TreeLeaf => ({ kind: "leaf", steps: [{ invocation: { id, args }, runs_in: "background", count_rule: "repeat" }], ...more });
  const mixed = with_args("tab.act", { action: "pin" });
  mixed.steps.push({ invocation: { id: "tab.next" }, runs_in: "background", count_rule: "repeat" });
  // The first close moves the focus out of the range, so a second one would close that tab.
  const two_acts = with_args("tab.act", { action: "close" });
  two_acts.steps.push(two_acts.steps[0]!);
  const rows = tab_range_rows_of(
    range({ c: two_acts, j: with_args("tab.visual", { action: "down" }), s: with_args("tab.visual", { action: "start" }), x: mixed, a: with_args("tab.act", { action: "pin" }, { when_focus: "input" }), q: with_args("mode.set", { mode: "insert" }), "<Escape>": with_args("mode.escape", {}) }),
    any_args,
  );
  assert.deepEqual(rows, [{ keys: ["<Escape>"], kind: "end" }, { keys: ["j"], kind: "move" }]);
  assert.deepEqual(tab_range_rows_of(range({ j: with_args("tab.visual", { action: "down" }) }), () => undefined), []);
  assert.deepEqual(tab_range_rows_of(undefined, any_args), []);
});

// ---- Container keys: the strip's groups and the range's container rows.

const compiled_with = (keymap_config: Record<string, unknown>, settings: Record<string, unknown> = {}): CompiledKeymap =>
  compile_config({ config: { ...empty_config(), keymap: keymap_config, settings }, default_keymap: DEFAULT_KEYMAP, default_site_rows: DEFAULT_SITE_ROWS, get_command: (id) => registry.get(id), enum_sources: {} }).compiled;

test("the range gets a container row for each container key, and no row for the prefix that opens a prompt", () => {
  const rows = tab_range_rows_of(compiled_with({ container_keys: { w: "Work", h: "Home" } }), real_check);
  const keys = rows.map((row) => row.keys.join(" "));
  assert.ok(keys.includes("c w") && keys.includes("c h"), keys.join(","));
  assert.deepEqual(rows.find((row) => row.keys.join(" ") === "c w"), { keys: ["c", "w"], kind: "act" });
  assert.ok(!keys.some((key) => key.startsWith("C ")), "C got a row");
  assert.deepEqual(tab_range_keys_of(rows), rows);
});

test("a remapped reopen prefix moves the range's container rows, and an explicit range key wins over a generated one", () => {
  const remapped = tab_range_rows_of(compiled_with({ container_keys: { w: "Work" } }, { container_prefixes: { reopen: "X", tab: "Y" } }), real_check).map((row) => row.keys.join(" "));
  assert.ok(remapped.includes("X w") && !remapped.includes("c w"), remapped.join(","));
  const own = compiled_with({ container_keys: { w: "Work" }, tab_visual: { cw: { id: "tab.act", args: { action: "pin" } } } });
  const own_rows = tab_range_rows_of(own, real_check);
  assert.ok(own_rows.some((row) => row.keys.join(" ") === "c w"));
  const leaf_of = (own.modes as Record<string, TreeNode>)["tab_visual"] as TreeNode & { kind: "branch" };
  const c = leaf_of.children["c"] as TreeNode & { kind: "branch" };
  assert.equal((c.children["w"] as TreeLeaf).steps[0]!.invocation.args?.["action"], "pin");
});

test("container rows come last under the row cap: they fill only what the base rows leave, and the last go first", () => {
  // Single last keys: 36 of them are more than the room.
  const keys = Object.fromEntries([..."abcdefghijklmnopqrstuvwxyz0123456789"].map((key) => [key, `Box${key}`]));
  const base = tab_range_rows_of(compiled_default(), real_check);
  const rows = tab_range_rows_of(compiled_with({ container_keys: keys }), real_check);
  assert.equal(rows.length, MAX_KEY_ROWS);
  for (const row of base) assert.ok(rows.some((one) => one.keys.join(" ") === row.keys.join(" ")), `${row.keys.join(" ")} was cut`);
  assert.equal(rows.filter((row) => row.keys[0] === "c").length, MAX_KEY_ROWS - base.length);
  assert.deepEqual(tab_range_keys_of(rows), rows);
});

test("the strip's groups are the one-key prefixes with container keys, follow a remap, skip chords and sidebar rows, and are capped", () => {
  const sidebar = (keymap_config: Record<string, unknown>, settings: Record<string, unknown> = {}, rows: { keys: string[]; id: string }[] = []) =>
    sidebar_groups_of_keymap(compiled_with(keymap_config, settings), rows as never);
  assert.deepEqual(sidebar({ container_keys: { w: "Work" } }), ["c", "C"]);
  assert.deepEqual(sidebar({ container_keys: { w: "Work" } }, { container_prefixes: { reopen: "X", tab: "Y" } }), ["X", "Y"]);
  assert.deepEqual(sidebar({ container_keys: { w: "Work" } }, {}, [{ keys: ["c"], id: "sidebar.close_item" }]), ["C"]);
  assert.deepEqual(sidebar({}), []);
  assert.deepEqual(sidebar({ container_keys: { w: "Work" } }, { container_prefixes: { reopen: "<C-x>", tab: "C" } }), ["C"]);
  assert.deepEqual(sidebar_groups_of_keymap(undefined, []), []);
});

test("a user key that binds open.url with a container in its own group makes that group one", () => {
  const groups = sidebar_groups_of_keymap(compiled_with({ normal: { zw: { id: "open.url", args: { where: "tab", container: "Work" }, prompt: { param: "url" } } } }), []);
  assert.deepEqual(groups, ["z"]);
});
