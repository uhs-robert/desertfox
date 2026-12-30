import assert from "node:assert/strict";
import { test } from "node:test";
import { RuntimeRefusal } from "../../src/shared/command.ts";
import "../../src/background/command_modules.ts";
import { create_browser_module, key_rows_of, module_setting_on, read_bar_config, stored_setting_on, tab_id_of_key, tab_state_of } from "../../src/background/browser_module.ts";
import type { CheckCommandArgs } from "../../src/background/browser_module.ts";
import { create_module_call } from "../../src/background/browser_module_call.ts";
import { apply_mode_report, create_tab_modes } from "../../src/background/tab_modes.ts";
import type { TabModeRecord } from "../../src/background/tab_modes.ts";
import { DEVTOOLS_CMDLINE_KEY, DEVTOOLS_HINT_KEY, DEVTOOLS_HINT_SEMICOLON_KEY, DEVTOOLS_SEARCH_KEYS, DEVTOOLS_TOOL_KEYS, DEVTOOLS_TREE_KEYS, DEVTOOLS_VISUAL_KEY, DEVTOOLS_VISUAL_KEYS, EXTENSION_TO_MODULE_KINDS, MAX_ERROR_CHARS, MESSAGE_MIN_GAP_MS, MODULE_TO_EXTENSION_KINDS, validate_message } from "../../src/shared/browser_module_protocol.ts";
import { BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY, BROWSER_MODULE_FROM_MODULE_STORAGE_KEY, BROWSER_MODULE_HELLO_STORAGE_KEY, BROWSER_MODULE_STATE_STORAGE_KEY, BROWSER_MODULE_STATUS_STORAGE_KEY, DEFAULT_MAX_AGE_MS, HELLO_MIN_INTERVAL_MS, MAX_KEY_ROWS, MAX_NOTICE_COUNT, NOTICE_MIN_GAP_MS } from "../../src/shared/browser_module_protocol.ts";
import { hello_of, hello_with } from "../support/module_hello.ts";
import type { KindTable } from "../../src/shared/browser_module_protocol.ts";
import { MAX_REPLAY_TABS, validate_module_state } from "../../src/shared/browser_module_protocol.ts";
import { COMPILED_KEYMAP_STORAGE_KEY, COMPILED_KEYMAP_VERSION } from "../../src/shared/prefix_tree.ts";
import type { CompiledKeymap, TreeLeaf, TreeNode } from "../../src/shared/prefix_tree.ts";
import { check_args } from "../../src/shared/registry/check_args.ts";
import { registry } from "../../src/shared/registry/builtin.ts";
import { CONFIG_STATUS_STORAGE_KEY, DISABLED_STORAGE_KEY, TAB_MODE_STORAGE_PREFIX } from "../../src/shared/config/storage_keys.ts";

const real_check: CheckCommandArgs = (id, args) => {
  const command = registry.get(id);
  const checked = command && check_args(command, args);
  return checked?.ok ? checked.args : undefined;
};

const leaf = (id: string, args?: Record<string, unknown>, more: Partial<TreeLeaf> = {}): TreeLeaf => ({ kind: "leaf", steps: [{ invocation: { id, ...(args && { args }) }, runs_in: "background", count_rule: "repeat" }], ...more });
const keymap = (children: Record<string, TreeNode>): CompiledKeymap => ({ format_version: COMPILED_KEYMAP_VERSION, modes: { normal: { kind: "branch", children } }, mode_indicator: "always", which_key_delay_ms: 0, toast_ms: 1, toast_error_ms: 1 });

test("key rows take single-key leaves of the listed commands and follow a remap", () => {
  const rows = key_rows_of(keymap({ J: leaf("tab.next"), K: leaf("tab.prev"), j: leaf("scroll.lines", { count: 10 }), x: leaf("tab.close"), g: { kind: "branch", children: { g: leaf("scroll.to", { percent: 0 }) } } }), real_check);
  assert.deepEqual(rows.map((row) => [row.key, row.id]), [["J", "tab.next"], ["K", "tab.prev"], ["j", "scroll.lines"]]);
  assert.deepEqual(rows[2]!.args, { count: 10 });
  assert.deepEqual(key_rows_of(keymap({ "<A-j>": leaf("tab.next") }), real_check).map((row) => row.key), ["<A-j>"]);
});

test("the registry owns arg limits and defaults: a count the registry accepts is kept, a default is filled from it", () => {
  const [big, plain] = key_rows_of(keymap({ a: leaf("scroll.lines", { count: 10001 }), b: leaf("scroll.pages", { fraction: 0.5 }) }), real_check);
  assert.deepEqual(big!.args, { count: 10001 });
  assert.deepEqual(plain!.args, { fraction: 0.5, count: 1 });
});

test("key rows skip guarded leaves, args the registry refuses, multi-step leaves and an absent keymap, and stop at the cap", () => {
  assert.deepEqual(key_rows_of(undefined, real_check), []);
  const two = leaf("tab.next");
  two.steps.push(two.steps[0]!);
  assert.deepEqual(key_rows_of(keymap({ a: leaf("tab.next", undefined, { when_focus: "input" }), b: leaf("scroll.lines", { count: "x" }), c: two, d: leaf("scroll.lines", { count: 1 }), e: leaf("scroll.lines", { count: 1, evil: "x" }) }), real_check).map((row) => row.key), ["d"]);
  const many = Object.fromEntries(Array.from({ length: MAX_KEY_ROWS + 5 }, (_, index) => [`<F${index + 1}>`, leaf("tab.next")]));
  assert.equal(key_rows_of(keymap(many), real_check).length, MAX_KEY_ROWS);
});

test("a tab record gives its mode and live mark, and only tab mode keys name a tab", () => {
  assert.deepEqual(tab_state_of({ top_mode: "insert", live: true }), { mode: "insert", live: true });
  assert.deepEqual(tab_state_of({ awaiting_commit: true }), { mode: "normal", live: false });
  const session = (mode: "vim" | "insert", badge?: "vim_insert") => ({ top_mode: mode, ...(badge && { top_badge: badge }), live: true }) as const;
  // The bar across a session: enter, insert, Escape back, leave.
  const steps = [session("vim"), session("insert", "vim_insert"), session("vim"), { top_mode: "normal", live: true } as const].map((record) => tab_state_of(record, true).mode);
  assert.deepEqual(steps, ["vim", "vim_insert", "vim", "normal"]);
  assert.equal(tab_state_of(session("insert"), true).mode, "insert", "plain insert stays insert");
  const block = { top_mode: "insert", top_badge: "vim_visual_block", live: true } as const;
  assert.equal(tab_state_of(block, true, true, true).mode, "vim_visual_block", "a module with bar_vim_block draws block visual");
  assert.equal(tab_state_of(block, true, true).mode, "vim_visual", "a module without it draws VIM [V]");
  // A module without `bar_vim` skips a mode it does not know and keeps the old one, so it gets insert for the whole session.
  assert.deepEqual([session("vim"), session("insert", "vim_insert")].map((record) => tab_state_of(record).mode), ["insert", "insert"]);
  const replace = { top_mode: "insert", top_badge: "vim_replace", live: true } as const;
  assert.equal(tab_state_of(replace, true, true).mode, "vim_replace", "a module with bar_vim_replace draws Replace");
  assert.equal(tab_state_of(replace, true).mode, "vim_insert", "a module with bar_vim only draws it as the insert of the session");
  assert.equal(tab_state_of(replace).mode, "insert", "a module with no vim parts gets insert");
  assert.equal(tab_state_of({ top_mode: "normal", live: true }).mode, "normal");
  assert.equal(tab_id_of_key(`${TAB_MODE_STORAGE_PREFIX}12`), "12");
  assert.equal(tab_id_of_key(`${TAB_MODE_STORAGE_PREFIX}insert_12`), undefined);
});

const TEST_KINDS: { from_module: KindTable; from_extension: KindTable } = {
  from_module: { push: { args: { n: "int" }, reply: false }, ask: { args: { axis: "axis" }, reply: true } },
  from_extension: { note: { args: {}, reply: true }, nudge: { args: { n: "int" }, reply: false } },
};

const BAR_CONFIG = { left: ["mode", "pending"] as ("mode" | "pending")[], right: ["tabs"] as "tabs"[], border: "auto" as const };

function setup(options: { on?: boolean; disabled?: boolean; records?: Record<string, TabModeRecord>; bar_setting?: boolean; theme?: unknown; blur_on_load?: boolean; relative_tab_numbers?: boolean; kinds?: typeof TEST_KINDS; more?: Partial<Parameters<typeof create_browser_module>[0]> } = {}) {
  const data = new Map<string, unknown>();
  const bar_changes = { count: 0 };
  const config = { bar_setting: options.bar_setting ?? true, theme: options.theme as unknown, on: options.on ?? true, disabled: options.disabled ?? false, records: options.records ?? {}, now: 10_000, gets: [] as string[], refuse: false, refusal: "No mark z" };
  const timers: (() => void)[] = [];
  const calls: unknown[] = [];
  const replies: unknown[] = [];
  const statuses: unknown[] = [];
  const session = {
    get: async (key: string | string[]) => {
      config.gets.push(...[key].flat());
      return Object.fromEntries([key].flat().filter((name) => data.has(name)).map((name) => [name, data.get(name)]));
    },
    set: async (items: Record<string, unknown>) => void Object.entries(items).forEach(([key, value]) => data.set(key, structuredClone(value))),
    remove: async (keys: string | string[]) => void [keys].flat().forEach((key) => data.delete(key)),
  };
  const module = create_browser_module({
    session: session as never,
    is_on: async () => config.on,
    read_disabled: async () => config.disabled,
    ...(options.blur_on_load === undefined ? {} : { read_blur_on_load: async () => options.blur_on_load! }),
    ...(options.relative_tab_numbers === undefined ? {} : { read_relative_tab_numbers: async () => options.relative_tab_numbers! }),
    read_keymap: async () => keymap({ J: leaf("tab.next") }),
    read_tab_records: async () => config.records,
    check_args: real_check,
    read_bar_config: async () => (config.bar_setting ? BAR_CONFIG : undefined),
    read_theme: async () => config.theme,
    on_bar_change: () => void bar_changes.count++,
    kinds: options.kinds ?? TEST_KINDS,
    handlers: {
      push: async (args) => void calls.push(["push", args]),
      ask: async (args) => {
        if (args.axis === "y") throw new Error("boom");
        if (config.refuse) throw new RuntimeRefusal(config.refusal);
        calls.push(["ask", args]);
      },
    },
    on_reply: (reply) => void replies.push(reply),
    on_status: (status) => void statuses.push(status),
    now: () => config.now,
    later: (run) => void timers.push(run),
    ...options.more,
  });
  // The queue is first in, first out, and a sync asks for an input read behind itself, so three turns settle it.
  const flush = async () => {
    for (let turn = 0; turn < 3; turn++) await module.tab_changed("0", undefined);
  };
  const hello_reads = () => config.gets.filter((key) => key === BROWSER_MODULE_HELLO_STORAGE_KEY).length;
  // The module says it built the bar, and the extension has read it.
  const raise_bar = async () => {
    data.set(BROWSER_MODULE_HELLO_STORAGE_KEY, hello_with("statusbar"));
    config.now += HELLO_MIN_INTERVAL_MS + 1;
    module.read_hello();
    timers.splice(0).forEach((run) => run());
    await flush();
  };
  // A hello of the given module level, read by the extension.
  const say_level = async (level?: number, off?: string[]) => {
    data.set(BROWSER_MODULE_HELLO_STORAGE_KEY, { v: 1, module_version: "1", ...(level !== undefined && { level }), ...(off && { off }) });
    config.now += HELLO_MIN_INTERVAL_MS + 1;
    module.read_hello();
    timers.splice(0).forEach((run) => run());
    await flush();
  };
  return { data, config, timers, module, flush, calls, replies, statuses, hello_reads, bar_changes, raise_bar, say_level };
}
const status_of = (data: Map<string, unknown>) => (data.get(BROWSER_MODULE_STATUS_STORAGE_KEY) as { result: string } | undefined)?.result;

test("sync writes the state while the setting is on and removes it when off", async () => {
  const { data, config, module, flush } = setup({ records: { [`${TAB_MODE_STORAGE_PREFIX}3`]: { top_mode: "normal", live: true }, [`${TAB_MODE_STORAGE_PREFIX}insert_3`]: true as never } });
  await module.sync();
  await flush();
  assert.deepEqual(data.get(BROWSER_MODULE_STATE_STORAGE_KEY), { v: 1, enabled: true, keys: [{ key: "J", id: "tab.next", args: {} }], insert_keys: [], tabs: { "3": { mode: "normal", live: true } }, bar: BAR_CONFIG, page_hints: true, hint_reload: true, hint_mode_keys: [] });
  assert.deepEqual(data.get(BROWSER_MODULE_STATUS_STORAGE_KEY), { result: "waiting" });
  config.on = false;
  await module.sync();
  assert.equal([BROWSER_MODULE_STATE_STORAGE_KEY, BROWSER_MODULE_STATUS_STORAGE_KEY, BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY].some((key) => data.has(key)), false);
});

test("the setting turning on writes the state and turning off clears it, read from the stored config status", async () => {
  const local = new Map<string, unknown>([[CONFIG_STATUS_STORAGE_KEY, { settings: { browser_module: false } }]]);
  const storage = { get: async (key: string) => (local.has(key) ? { [key]: local.get(key) } : {}) };
  assert.equal(await module_setting_on(storage), false);
  const { data, module, flush, config } = setup();
  const watched = (value: boolean) => {
    local.set(CONFIG_STATUS_STORAGE_KEY, { settings: { browser_module: value } });
    return value;
  };
  // The module under test reads the same stored value, as main.ts does.
  const sync_with = async (value: boolean) => {
    config.on = await module_setting_on({ get: async (key: string) => ({ [key]: { settings: { browser_module: watched(value) } } }) });
    module.storage_changed({ [CONFIG_STATUS_STORAGE_KEY]: {} }, "local");
    await flush();
  };
  await sync_with(true);
  assert.ok(data.has(BROWSER_MODULE_STATE_STORAGE_KEY), "turned on, the state is written");
  await sync_with(false);
  assert.equal(data.has(BROWSER_MODULE_STATE_STORAGE_KEY), false, "turned off, the state is gone");
  await sync_with(true);
  assert.ok(data.has(BROWSER_MODULE_STATE_STORAGE_KEY));
  assert.equal(await module_setting_on({ get: async () => ({}) }), false, "no status yet means off");
  assert.equal(await module_setting_on({ get: async (key: string) => ({ [key]: { settings: { browser_module: "yes" } } }) }), false);
});

test("the state carries blur_on_load only while the setting is on, read from the stored config status", async () => {
  for (const [blur_on_load, expected] of [[true, true], [false, undefined], [undefined, undefined]] as const) {
    const { data, module } = setup(blur_on_load === undefined ? {} : { blur_on_load });
    await module.sync();
    assert.equal((data.get(BROWSER_MODULE_STATE_STORAGE_KEY) as { blur_on_load?: boolean }).blur_on_load, expected, String(blur_on_load));
  }
  const status = (settings: Record<string, unknown>) => ({ get: async (key: string) => ({ [key]: { settings } }) });
  assert.equal(await stored_setting_on(status({ blur_on_load: true }), "blur_on_load"), true);
  assert.equal(await stored_setting_on(status({ blur_on_load: "yes", browser_module: true }), "blur_on_load"), false);
});


test("the state carries relative_tab_numbers only while the setting is on, with or without the status bar", async () => {
  for (const [relative_tab_numbers, expected] of [[true, true], [false, undefined], [undefined, undefined]] as const) {
    const { data, module } = setup({ bar_setting: false, ...(relative_tab_numbers !== undefined && { relative_tab_numbers }) });
    await module.sync();
    assert.equal((data.get(BROWSER_MODULE_STATE_STORAGE_KEY) as { relative_tab_numbers?: boolean }).relative_tab_numbers, expected, String(relative_tab_numbers));
  }
});

test("the toolbar switch off writes enabled false and no keys", async () => {
  const { data, module } = setup({ disabled: true });
  await module.sync();
  assert.deepEqual(data.get(BROWSER_MODULE_STATE_STORAGE_KEY), { v: 1, enabled: false, keys: [], tabs: {}, bar: BAR_CONFIG, page_hints: true, hint_reload: true, hint_mode_keys: [] });
});

test("a tab change patches one tab, and a removed record drops it", async () => {
  const { data, module } = setup();
  await module.sync();
  await module.tab_changed("5", { top_mode: "insert", live: true });
  assert.deepEqual((data.get(BROWSER_MODULE_STATE_STORAGE_KEY) as { tabs: unknown }).tabs, { "5": { mode: "insert", live: true } });
  await module.tab_changed("5", undefined);
  assert.deepEqual((data.get(BROWSER_MODULE_STATE_STORAGE_KEY) as { tabs: unknown }).tabs, {});
});

test("a hello event on the session area reads the hello and nothing else does", async () => {
  const { data, module, flush, hello_reads } = setup();
  data.set(BROWSER_MODULE_HELLO_STORAGE_KEY, { v: 1, module_version: "0.2", level: 5, off: ["panes"] });
  module.storage_changed({ [BROWSER_MODULE_HELLO_STORAGE_KEY]: {} }, "sync");
  module.storage_changed({ other: {} }, "session");
  module.storage_changed({ [BROWSER_MODULE_HELLO_STORAGE_KEY]: {} }, "local");
  await flush();
  assert.equal(hello_reads(), 0, "another area or key reads nothing");
  assert.equal(status_of(data), undefined);
  module.storage_changed({ [BROWSER_MODULE_HELLO_STORAGE_KEY]: {} }, "session");
  await flush();
  assert.deepEqual(data.get(BROWSER_MODULE_STATUS_STORAGE_KEY), { result: "matched", module_version: "0.2", module_v: 1, level: 5, off: ["panes"] });
  assert.equal(hello_reads(), 1);
});

test("a flood of hellos, with the queue busy and syncs between, reads at most once a second and the last hello wins", async () => {
  const { data, config, timers, module, flush, hello_reads } = setup();
  for (let index = 0; index < 50; index++) {
    data.set(BROWSER_MODULE_HELLO_STORAGE_KEY, { v: 1, module_version: `v${index}` });
    module.storage_changed({ [BROWSER_MODULE_HELLO_STORAGE_KEY]: {} }, "session");
    if (index % 5 === 0) void module.sync();
    void module.tab_changed(String(index), { top_mode: "normal", live: true });
    config.now += 15;
  }
  await flush();
  assert.equal(hello_reads(), 1, "within one second, one read");
  assert.equal(timers.length, 1, "the rest wait for one timer");
  config.now += HELLO_MIN_INTERVAL_MS;
  timers.shift()!();
  await flush();
  assert.equal(hello_reads(), 2);
  assert.equal((data.get(BROWSER_MODULE_STATUS_STORAGE_KEY) as { module_version: string }).module_version, "v49");
});

test("a hello inside the interval is read when the timer fires, and only then", async () => {
  const { data, config, timers, module, flush } = setup();
  data.set(BROWSER_MODULE_HELLO_STORAGE_KEY, { v: 1, module_version: "1" });
  module.read_hello();
  await flush();
  assert.equal(status_of(data), "matched");
  data.set(BROWSER_MODULE_HELLO_STORAGE_KEY, { v: 2, module_version: "2" });
  config.now += 100;
  module.read_hello();
  await flush();
  assert.equal(timers.length, 1);
  assert.equal(status_of(data), "matched", "a timer that does nothing leaves the old status: the barrier cannot satisfy this");
  config.now += HELLO_MIN_INTERVAL_MS;
  timers[0]!();
  await flush();
  assert.equal(status_of(data), "mismatch");
});

test("a timer that fires before the interval ended waits again", async () => {
  const { data, config, timers, module, flush, hello_reads } = setup();
  data.set(BROWSER_MODULE_HELLO_STORAGE_KEY, { v: 1, module_version: "1" });
  module.read_hello();
  await flush();
  module.read_hello();
  await flush();
  const before = hello_reads();
  timers.shift()!();
  await flush();
  assert.equal(hello_reads(), before, "the interval had not ended");
  assert.equal(timers.length, 1);
  config.now += HELLO_MIN_INTERVAL_MS;
  timers.shift()!();
  await flush();
  assert.equal(hello_reads(), before + 1);
});

test("a junk hello gives an invalid status and leaves the state alone", async () => {
  const { data, config, module, flush } = setup();
  await module.sync();
  await flush();
  config.now += HELLO_MIN_INTERVAL_MS;
  const before = JSON.stringify(data.get(BROWSER_MODULE_STATE_STORAGE_KEY));
  data.set(BROWSER_MODULE_HELLO_STORAGE_KEY, { v: 1, module_version: "x".repeat(500) });
  module.read_hello();
  await flush();
  assert.equal(status_of(data), "invalid");
  assert.equal(JSON.stringify(data.get(BROWSER_MODULE_STATE_STORAGE_KEY)), before);
});

const outbox_of = (data: Map<string, unknown>) => (data.get(BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY) ?? []) as Record<string, unknown>[];
const from_module = (data: Map<string, unknown>, list: unknown[]) => data.set(BROWSER_MODULE_FROM_MODULE_STORAGE_KEY, list);

test("a request of the module runs its handler, is answered once, and a push is answered never", async () => {
  const { data, config, module, flush, calls } = setup();
  from_module(data, [{ v: 1, id: "a1", kind: "ask", args: { axis: "x" } }, { v: 1, id: "p1", kind: "push", args: { n: 4 } }]);
  module.storage_changed({ [BROWSER_MODULE_FROM_MODULE_STORAGE_KEY]: {} }, "session");
  await flush();
  assert.deepEqual(calls, [["ask", { axis: "x" }], ["push", { n: 4 }]]);
  assert.deepEqual(outbox_of(data), [{ v: 1, reply_to: "a1", ok: true }]);
  // The module rewrites its list with the same messages and one more: only the new one runs.
  config.now += HELLO_MIN_INTERVAL_MS;
  from_module(data, [{ v: 1, id: "a1", kind: "ask", args: { axis: "x" } }, { v: 1, id: "p1", kind: "push", args: { n: 4 } }, { v: 1, id: "a2", kind: "ask", args: { axis: "y" } }]);
  module.storage_changed({ [BROWSER_MODULE_FROM_MODULE_STORAGE_KEY]: {} }, "session");
  await flush();
  assert.equal(calls.length, 2);
  assert.deepEqual(outbox_of(data), [{ v: 1, reply_to: "a1", ok: true }, { v: 1, reply_to: "a2", ok: false, error: "the request failed" }]);
});

test("a handler's refusal goes back as the reply's error, so the module can show it", async () => {
  const { data, config, module, flush } = setup();
  config.refuse = true;
  from_module(data, [{ v: 1, id: "a3", kind: "ask", args: { axis: "x" } }]);
  module.storage_changed({ [BROWSER_MODULE_FROM_MODULE_STORAGE_KEY]: {} }, "session");
  await flush();
  assert.deepEqual(outbox_of(data), [{ v: 1, reply_to: "a3", ok: false, error: "No mark z" }]);
});

test("a refusal longer than the protocol's error cap goes back cut to it, so the reply stays valid", async () => {
  const { data, config, module, flush } = setup();
  config.refuse = true;
  config.refusal = "x".repeat(MAX_ERROR_CHARS + 30);
  from_module(data, [{ v: 1, id: "a4", kind: "ask", args: { axis: "x" } }]);
  module.storage_changed({ [BROWSER_MODULE_FROM_MODULE_STORAGE_KEY]: {} }, "session");
  await flush();
  assert.deepEqual(outbox_of(data), [{ v: 1, reply_to: "a4", ok: false, error: "x".repeat(MAX_ERROR_CHARS) }]);
});

test("an unlisted kind, bad args and a wrong version get an error reply or silence, never a handler", async () => {
  const { data, module, flush, calls } = setup();
  from_module(data, [{ v: 1, id: "u1", kind: "eval", args: { code: "1" } }, { v: 1, id: "b1", kind: "ask", args: { axis: "q" } }, { v: 1, id: "b2", kind: "push", args: { n: "x" } }, { v: 2, id: "w1", kind: "ask", args: { axis: "x" } }, "junk"]);
  module.storage_changed({ [BROWSER_MODULE_FROM_MODULE_STORAGE_KEY]: {} }, "session");
  await flush();
  assert.deepEqual(calls, []);
  assert.deepEqual(outbox_of(data).map((reply) => reply.reply_to), ["u1", "b1"]);
});

test("a kind with no handler answers an error when it expects a reply", async () => {
  const { data } = setup();
  from_module(data, [{ v: 1, id: "n1", kind: "ask", args: { axis: "x" } }]);
  const lone = create_browser_module({ session: { get: async (key: string | string[]) => Object.fromEntries([key].flat().filter((name) => data.has(name)).map((name) => [name, data.get(name)])), set: async (items: Record<string, unknown>) => void Object.entries(items).forEach(([key, value]) => data.set(key, value)), remove: async () => undefined } as never, is_on: async () => true, read_disabled: async () => false, read_keymap: async () => undefined, read_tab_records: async () => ({}), check_args: real_check, kinds: TEST_KINDS, handlers: {}, now: () => 0, later: () => undefined });
  lone.read_messages();
  await lone.tab_changed("0", undefined);
  await lone.tab_changed("0", undefined);
  assert.deepEqual(outbox_of(data), [{ v: 1, reply_to: "n1", ok: false, error: "no handler for this kind" }]);
});

test("the extension starts a call: a listed kind is written, an unlisted one is refused, and the module's reply is heard once", async () => {
  const { data, config, module, flush, replies } = setup();
  const sent = await module.send("note");
  assert.ok(sent.ok);
  assert.deepEqual(outbox_of(data).map((message) => [message.kind, message.id]), [["note", sent.ok ? sent.id : ""]]);
  assert.equal((await module.send("eval", { code: "1" })).ok, false);
  assert.equal((await module.send("nudge", { n: "x" })).ok, false);
  assert.ok((await module.send("nudge", { n: 2 })).ok);
  const id = sent.ok ? sent.id : "";
  from_module(data, [{ v: 1, reply_to: id, ok: true }]);
  module.storage_changed({ [BROWSER_MODULE_FROM_MODULE_STORAGE_KEY]: {} }, "session");
  await flush();
  config.now += HELLO_MIN_INTERVAL_MS;
  module.storage_changed({ [BROWSER_MODULE_FROM_MODULE_STORAGE_KEY]: {} }, "session");
  await flush();
  assert.deepEqual(replies, [{ v: 1, reply_to: id, ok: true }]);
  config.on = false;
  assert.equal((await module.send("note")).ok, false, "nothing is sent while the setting is off");
});

const REAL_KINDS = { from_module: MODULE_TO_EXTENSION_KINDS, from_extension: EXTENSION_TO_MODULE_KINDS };
const PANEL_UUID = "0b9f6a52-3c1d-4f5e-8a7b-1c2d3e4f5a6b";
const SCRUB_REQUESTS: [string, Record<string, unknown>][] = [["cmdline_panel.take_keys", { panel: PANEL_UUID }], ["held_keys.take", {}]];

for (const [kind, args] of SCRUB_REQUESTS) {
  test(`the first sync after a start removes a leftover ${kind} request, and keeps a bare reply and a request of another kind`, async () => {
    const { data, module } = setup({ kinds: REAL_KINDS });
    const reply = { v: 1, reply_to: "k1", ok: true };
    const other = { v: 1, id: "xold-1", kind: "devtools.keys", args: { keys: DEVTOOLS_TREE_KEYS }, sent_at: 10_000 };
    data.set(BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY, [{ v: 1, id: "xold-0", kind, args, sent_at: 10_000 }, reply, other]);
    await module.sync();
    assert.deepEqual(outbox_of(data).map((message) => message.reply_to ?? message.id), ["k1", "xold-1"]);
  });
}

test("a scrub request this background sent before its first sync stays and gets its answer", async () => {
  const { data, module, flush, replies } = setup({ kinds: REAL_KINDS });
  const sent = await module.send("cmdline_panel.take_keys", { panel: PANEL_UUID });
  assert.ok(sent.ok);
  const id = sent.ok ? sent.id : "";
  data.set(BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY, [{ v: 1, id: "xold-0", kind: "held_keys.take", args: {}, sent_at: 10_000 }, ...outbox_of(data)]);
  await module.sync();
  assert.deepEqual(outbox_of(data).map((message) => message.id), [id]);
  from_module(data, [{ v: 1, reply_to: id, ok: true, value: "abc" }]);
  module.storage_changed({ [BROWSER_MODULE_FROM_MODULE_STORAGE_KEY]: {} }, "session");
  await flush();
  assert.deepEqual(replies, [{ v: 1, reply_to: id, ok: true, value: "abc" }]);
});

test("a start write that fails removes the leftover scrub request at the next sync", async () => {
  const data = new Map<string, unknown>([[BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY, [{ v: 1, id: "xold-0", kind: "held_keys.take", args: {}, sent_at: 10_000 }]]]);
  let failing = 1;
  const session = {
    get: async (key: string) => ({ [key]: data.get(key) }),
    set: async (items: Record<string, unknown>) => {
      if (failing-- > 0) throw new Error("quota");
      Object.entries(items).forEach(([key, value]) => data.set(key, structuredClone(value)));
    },
    remove: async () => {},
  };
  const module = create_browser_module({ session: session as never, is_on: async () => true, read_disabled: async () => false, read_keymap: async () => keymap({ J: leaf("tab.next") }), read_tab_records: async () => ({}), check_args: real_check, kinds: REAL_KINDS, handlers: {}, now: () => 10_000, later: () => {} });
  await assert.rejects(module.sync(), /quota/);
  assert.equal(outbox_of(data).length, 1);
  await module.sync();
  assert.deepEqual(outbox_of(data), []);
});

test("the extension's list keeps at most 16 messages, newest last", async () => {
  const { data, module } = setup();
  for (let index = 0; index < 20; index++) await module.send("nudge", { n: index });
  const list = outbox_of(data);
  assert.equal(list.length, 16);
  assert.deepEqual((list.at(-1)!.args as { n: number }).n, 19);
});

test("the top frame's report sets live and a load start clears it with the record", async () => {
  assert.equal(apply_mode_report({}, { frame_id: 0, mode: "normal", focus: true }).live, true);
  assert.equal(apply_mode_report({}, { frame_id: 4, mode: "normal", focus: false }).live, undefined);
  const data = new Map<string, unknown>();
  const storage = {
    get: async (key: string | null) => (key === null ? Object.fromEntries(data) : data.has(key) ? { [key]: data.get(key) } : {}),
    set: async (items: Record<string, unknown>) => void Object.entries(items).forEach(([key, value]) => data.set(key, structuredClone(value))),
    remove: async (keys: string | string[]) => void [keys].flat().forEach((key) => data.delete(key)),
  };
  const modes = create_tab_modes(storage as never);
  await modes.report(1, { frame_id: 0, mode: "normal", focus: true });
  assert.equal((data.get(`${TAB_MODE_STORAGE_PREFIX}1`) as TabModeRecord).live, true);
  await modes.forget_on_navigation(1, { status: "loading" });
  assert.equal((data.get(`${TAB_MODE_STORAGE_PREFIX}1`) as TabModeRecord).live, undefined);
});

test("the module's list has its own short limit: a call a short gap after another is not held for a second", async () => {
  const { data, config, timers, module, flush, calls, hello_reads } = setup();
  const ask = (id: string) => from_module(data, [{ v: 1, id, kind: "ask", args: { axis: "x" } }]);
  const wake = () => module.storage_changed({ [BROWSER_MODULE_FROM_MODULE_STORAGE_KEY]: {} }, "session");
  ask("k1");
  wake();
  await flush();
  assert.equal(calls.length, 1);
  config.now += MESSAGE_MIN_GAP_MS;
  ask("k2");
  wake();
  await flush();
  assert.equal(calls.length, 2, "a gap of the short limit is enough");
  assert.equal(timers.length, 0);
  // Inside the gap the read waits for the gap, not for a second, and the later call still runs.
  config.now += 10;
  ask("k3");
  wake();
  await flush();
  assert.equal(calls.length, 2);
  assert.equal(timers.length, 1);
  config.now += MESSAGE_MIN_GAP_MS;
  timers.shift()!();
  await flush();
  assert.equal(calls.length, 3);
  assert.equal(hello_reads(), 0, "the hello was never read, so its own limit did not enter");
});

test("the message reads do not use up the hello's second", async () => {
  const { data, config, module, flush } = setup();
  data.set(BROWSER_MODULE_HELLO_STORAGE_KEY, { v: 1, module_version: "1" });
  from_module(data, []);
  module.storage_changed({ [BROWSER_MODULE_FROM_MODULE_STORAGE_KEY]: {} }, "session");
  await flush();
  config.now += 10;
  module.storage_changed({ [BROWSER_MODULE_HELLO_STORAGE_KEY]: {} }, "session");
  await flush();
  assert.equal(status_of(data), "matched", "the first hello read runs at once, whatever the message reads did");
});

// A module whose `ask` handler waits until the test settles it, with a clock that never makes the limiter wait.
function overlapping() {
  const data = new Map<string, unknown>();
  const runs: string[] = [];
  const pending = new Map<string, (value: string) => void>();
  const state = { on: true, clock: 0 };
  const module = create_browser_module({
    session: {
      get: async (key: string | string[]) => Object.fromEntries([key].flat().filter((name) => data.has(name)).map((name) => [name, structuredClone(data.get(name))])),
      set: async (items: Record<string, unknown>) => void Object.entries(items).forEach(([key, value]) => data.set(key, structuredClone(value))),
      remove: async (keys: string | string[]) => void [keys].flat().forEach((key) => data.delete(key)),
    } as never,
    is_on: async () => state.on,
    read_disabled: async () => false,
    read_keymap: async () => undefined,
    read_tab_records: async () => ({}),
    check_args: real_check,
    kinds: TEST_KINDS,
    handlers: {
      ask: (args) => new Promise<string>((resolve) => void (runs.push(String(args.axis)), pending.set(String(args.axis), resolve))),
      push: async (args) => void runs.push(`push ${String(args.n)}`),
    },
    now: () => (state.clock += MESSAGE_MIN_GAP_MS),
    later: () => assert.fail("the limiter waited"),
  });
  const settle = async () => {
    for (let turn = 0; turn < 20; turn++) await new Promise((resolve) => setImmediate(resolve));
  };
  const read = async (messages: unknown[]) => {
    data.set(BROWSER_MODULE_FROM_MODULE_STORAGE_KEY, messages);
    module.read_messages();
    await settle();
  };
  const replies = () => ((data.get(BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY) ?? []) as Record<string, unknown>[]).filter((message) => "reply_to" in message);
  return { data, runs, pending, state, read, settle, replies };
}
const ask_of = (id: string, axis: "x" | "y") => ({ v: 1, id, kind: "ask", args: { axis } });

test("two handlers run at once, their replies land in the order they settle, each by reply_to, and neither runs twice", async () => {
  const { runs, pending, read, settle, replies } = overlapping();
  const list = [ask_of("first", "x"), ask_of("second", "y")];
  await read(list);
  assert.deepEqual(runs, ["x", "y"], "the second started while the first still ran");
  pending.get("y")!("answer y");
  await settle();
  // The module rewrites its list while the first still runs.
  await read(list);
  pending.get("x")!("answer x");
  await settle();
  await read(list);
  assert.deepEqual(runs, ["x", "y"], "neither ran twice");
  assert.deepEqual(replies(), [
    { v: 1, reply_to: "second", ok: true, value: "answer y" },
    { v: 1, reply_to: "first", ok: true, value: "answer x" },
  ]);
});

test("a running request stays known after more than the remembered ids pass, so a rewrite does not start it again", async () => {
  const { runs, pending, read, settle, replies } = overlapping();
  const slow = ask_of("slow", "x");
  await read([slow]);
  for (let batch = 0; batch < 6; batch++) await read(Array.from({ length: 15 }, (_, index) => ({ v: 1, id: `p${batch}-${index}`, kind: "push", args: { n: index } })));
  await read([slow]);
  assert.equal(runs.filter((run) => run === "x").length, 1);
  pending.get("x")!("done");
  await settle();
  assert.deepEqual(replies().map((reply) => reply.reply_to), ["slow"]);
});

test("a reply that settles after the setting went off is not written", async () => {
  const { data, pending, read, settle, state } = overlapping();
  await read([ask_of("late", "x")]);
  state.on = false;
  pending.get("x")!("page text");
  await settle();
  assert.equal(data.has(BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY), false);
});
const THEME_COLORS = { bg_core: "#101010", mode_normal: "#89b4fa", mode_insert: "#a6e3a1", mode_ignore: "#f38ba8", mode_caret: "#cba6f7", mode_visual: "#f9e2af", mode_item: "#94e2d5", mode_media: "#fab387", mode_command: "#a6e3a1", fg_core: "#fff", primary: "#89b4fa", secondary: "#b4befe", accent: "#f5c2e7" };
const state_of = (data: Map<string, unknown>) => data.get(BROWSER_MODULE_STATE_STORAGE_KEY) as { tabs: Record<string, Record<string, unknown>>; bar_theme?: unknown };

test("a bar report with once lands in the tab's entry in the top frame, and the next report without it clears it", async () => {
  const { data, module, flush, raise_bar } = setup({ records: { [`${TAB_MODE_STORAGE_PREFIX}3`]: { top_mode: "insert", live: true } } });
  await module.sync();
  await flush();
  await raise_bar();
  await module.bar_report(3, 0, false, { once: true });
  assert.deepEqual(state_of(data).tabs["3"], { mode: "insert", live: true, once: true });
  await module.bar_report(3, 0, false, { once: "yes" });
  assert.deepEqual(state_of(data).tabs["3"], { mode: "insert", live: true });
});

test("a bar report lands in the tab's entry, a child frame changes only the pending keys and a repeat writes nothing", async () => {
  const { data, module, flush, raise_bar } = setup({ records: { [`${TAB_MODE_STORAGE_PREFIX}3`]: { top_mode: "normal", live: true } } });
  await module.sync();
  await flush();
  await raise_bar();
  await module.bar_report(3, 0, false, { pending: ["g"], count: 2, pass: true, site: "GMAIL", recording: "q", junk: 1 });
  assert.deepEqual(state_of(data).tabs["3"], { mode: "normal", live: true, pending: ["g"], count: 2, pass: true, site: "GMAIL", recording: "q" });
  await module.bar_report(3, 5, false, { pending: ["<Space>", "z"] });
  assert.deepEqual(state_of(data).tabs["3"], { mode: "normal", live: true, pending: ["<Space>", "z"], pass: true, site: "GMAIL", recording: "q" });
  const written = structuredClone(data.get(BROWSER_MODULE_STATE_STORAGE_KEY));
  data.delete(BROWSER_MODULE_STATE_STORAGE_KEY);
  await module.bar_report(3, 5, false, { pending: ["<Space>", "z"] });
  assert.equal(data.has(BROWSER_MODULE_STATE_STORAGE_KEY), false, "nothing changed, so nothing is written");
  data.set(BROWSER_MODULE_STATE_STORAGE_KEY, written);
});

test("a private tab's report never carries a site label", async () => {
  const { data, module, flush, raise_bar } = setup({ records: { [`${TAB_MODE_STORAGE_PREFIX}4`]: { top_mode: "normal", live: true } } });
  await module.sync();
  await flush();
  await raise_bar();
  await module.bar_report(4, 0, true, { pending: ["g"], site: "GMAIL" });
  assert.deepEqual(state_of(data).tabs["4"], { mode: "normal", live: true, pending: ["g"] });
});

test("the bar fields survive a mode change and a full sync, and go when the tab loads a new page or closes", async () => {
  const records: Record<string, TabModeRecord> = { [`${TAB_MODE_STORAGE_PREFIX}3`]: { top_mode: "normal", live: true } };
  const { data, module, flush, raise_bar } = setup({ records });
  await module.sync();
  await flush();
  await raise_bar();
  await module.bar_report(3, 0, false, { pending: ["g"] });
  await module.tab_changed("3", { top_mode: "insert", live: true });
  assert.deepEqual(state_of(data).tabs["3"], { mode: "insert", live: true, pending: ["g"] });
  await module.sync();
  await flush();
  assert.deepEqual(state_of(data).tabs["3"]!.pending, ["g"]);
  await module.tab_changed("3", { awaiting_commit: true });
  assert.deepEqual(state_of(data).tabs["3"], { mode: "normal", live: false });
  await module.bar_report(3, 0, false, { pending: ["g"] });
  await module.bar_report(3, 7, false, { pending: ["z"] });
  await module.tab_changed("3", undefined);
  assert.equal("3" in state_of(data).tabs, false);
  delete records[`${TAB_MODE_STORAGE_PREFIX}3`];
  await module.sync();
  await flush();
  assert.equal("3" in state_of(data).tabs, false);
  // The id is reused by a new tab, which must not inherit the child frame's keys.
  records[`${TAB_MODE_STORAGE_PREFIX}3`] = { top_mode: "normal", live: true };
  await module.sync();
  await flush();
  assert.deepEqual(state_of(data).tabs["3"], { mode: "normal", live: true });
});

test("the bar is active only with the module setting, the bar setting and a hello that says bar, and a page's ask reads no storage", async () => {
  const { data, config, module, flush, timers } = setup();
  const settle = async () => {
    await module.sync();
    await flush();
    config.now += HELLO_MIN_INTERVAL_MS + 1;
    module.read_hello();
    timers.splice(0).forEach((run) => run());
    await flush();
    return module.bar_active();
  };
  assert.equal(await settle(), false, "no hello yet");
  data.set(BROWSER_MODULE_HELLO_STORAGE_KEY, { v: 1, module_version: "1" });
  assert.equal(await settle(), false, "an older module that has no bar");
  data.set(BROWSER_MODULE_HELLO_STORAGE_KEY, hello_with("statusbar"));
  assert.equal(await settle(), true);
  const reads = config.gets.length;
  assert.equal(await module.bar_active(), true);
  assert.equal(config.gets.length, reads, "the answer is a copy");
  config.bar_setting = false;
  assert.equal(await settle(), false);
  config.bar_setting = true;
  data.set(BROWSER_MODULE_HELLO_STORAGE_KEY, { ...hello_with("statusbar"), v: 2 });
  assert.equal(await settle(), false, "another protocol version claims nothing");
  data.set(BROWSER_MODULE_HELLO_STORAGE_KEY, hello_with("statusbar"));
  assert.equal(await settle(), true);
  config.on = false;
  assert.equal(await settle(), false);
});

test("a flip of the bar tells the pages once, from a hello, from the setting and from the module turning off", async () => {
  const { data, config, module, flush, bar_changes } = setup();
  await module.sync();
  await flush();
  assert.equal(bar_changes.count, 0);
  data.set(BROWSER_MODULE_HELLO_STORAGE_KEY, hello_with("statusbar"));
  config.now += HELLO_MIN_INTERVAL_MS + 1;
  module.read_hello();
  await flush();
  assert.equal(bar_changes.count, 1);
  config.now += HELLO_MIN_INTERVAL_MS + 1;
  module.read_hello();
  await flush();
  assert.equal(bar_changes.count, 1, "no change, no word");
  config.on = false;
  await module.sync();
  assert.equal(bar_changes.count, 2, "the module turning off takes the bar away");
  assert.equal(await module.bar_active(), false);
  const local = (settings: unknown) => ({ get: async (key: string) => ({ [key]: { settings } }) });
  assert.equal(await read_bar_config(local({ browser_bar: false })), undefined);
  assert.deepEqual(await read_bar_config(local({ browser_bar_left: ["mode"], browser_bar_right: [], browser_bar_border: "round" })), { left: ["mode"], right: [], border: "round" }, "an absent style stays out of the config");
  assert.equal((await read_bar_config(local({ browser_bar_left: ["mode"], browser_bar_right: [], browser_bar_border: "round", browser_bar_mode_style: "badge" })))?.mode_style, "badge");
  assert.equal((await read_bar_config(local({ browser_bar_left: ["mode"], browser_bar_right: [], browser_bar_border: "round", browser_bar_mode_style: "box" })))?.mode_style, undefined, "a refused style is left out");
  const look = (value: unknown) => read_bar_config(local({ browser_bar_left: ["mode"], browser_bar_right: [], browser_bar_border: "round", browser_bar_look: value }));
  assert.equal((await look("strip"))?.look, "strip", "the strip look reaches the bar config");
  assert.equal((await look("bar"))?.look, "bar");
  assert.equal((await look("neon"))?.look, undefined, "a refused look is left out");
  const edge = (value: unknown) => read_bar_config(local({ browser_bar_left: ["mode"], browser_bar_right: [], browser_bar_border: "round", browser_focus_edge: value }));
  assert.equal((await edge(false))?.focus_edge, false, "the setting off reaches the bar config");
  assert.equal((await edge(true))?.focus_edge, true);
  assert.equal((await edge("no"))?.focus_edge, undefined, "a refused value is left out");
  assert.deepEqual((await read_bar_config(local({})))?.left, ["mode", "pending", "recording"], "an absent value is the default");
  assert.deepEqual((await read_bar_config(local({ browser_bar_left: ["nope"] })))?.border, "none", "a refused value is the default");
});

test("the state carries the bar settings while the bar setting is on and none when it is off", async () => {
  const { data, config, module, flush } = setup();
  await module.sync();
  await flush();
  assert.deepEqual((state_of(data) as { bar?: unknown }).bar, BAR_CONFIG);
  config.bar_setting = false;
  await module.sync();
  await flush();
  assert.equal("bar" in state_of(data), false);
});

test("the bar's reports are dropped when the bar goes away, and a load that keeps the old page keeps them", async () => {
  const records: Record<string, TabModeRecord> = { [`${TAB_MODE_STORAGE_PREFIX}3`]: { top_mode: "normal", live: true } };
  const { data, config, module, flush, raise_bar } = setup({ records });
  data.set(BROWSER_MODULE_HELLO_STORAGE_KEY, hello_with("statusbar"));
  await module.sync();
  await flush();
  await raise_bar();
  await module.bar_report(3, 0, false, { pending: ["g"], recording: "q" });
  await module.tab_changed("3", { top_mode: "normal", live: true, awaiting_commit: true });
  assert.deepEqual(state_of(data).tabs["3"], { mode: "normal", live: true }, "hidden while the load runs");
  await module.tab_changed("3", { top_mode: "normal", live: true });
  assert.deepEqual(state_of(data).tabs["3"], { mode: "normal", live: true, pending: ["g"], recording: "q" }, "the old page stayed");
  await module.bar_report(3, 7, false, { pending: ["z"] });
  config.bar_setting = false;
  await module.sync();
  await flush();
  assert.deepEqual(state_of(data).tabs["3"], { mode: "normal", live: true });
  config.bar_setting = true;
  await module.sync();
  await flush();
  assert.deepEqual(state_of(data).tabs["3"], { mode: "normal", live: true }, "nothing stale comes back");
});

test("a top frame report made while a child frame has the focus leaves the child's pending keys", async () => {
  const { data, module, flush, raise_bar } = setup({ records: { [`${TAB_MODE_STORAGE_PREFIX}3`]: { top_mode: "normal", live: true } } });
  await module.sync();
  await flush();
  await raise_bar();
  await module.bar_report(3, 7, false, { pending: ["g"], count: 2 });
  await module.bar_report(3, 0, false, { child: true, site: "FRAME" });
  assert.deepEqual(state_of(data).tabs["3"], { mode: "normal", live: true, pending: ["g"], count: 2, site: "FRAME" });
  await module.bar_report(3, 0, false, { pending: ["z"] });
  assert.deepEqual(state_of(data).tabs["3"], { mode: "normal", live: true, pending: ["z"] }, "a plain top report replaces the entry");
});

test("the state carries the bar theme from the stored theme and a theme change republishes it", async () => {
  const { data, config, module, flush } = setup({ theme: { dark: THEME_COLORS, light: { ...THEME_COLORS, bg_core: "#eff1f5" } } });
  await module.sync();
  await flush();
  const { accent: _, ...bar } = THEME_COLORS;
  assert.deepEqual(state_of(data).bar_theme, { dark: bar, light: { ...bar, bg_core: "#eff1f5" } });
  config.theme = { dark: { ...THEME_COLORS, mode_normal: "#000000" }, light: THEME_COLORS };
  module.storage_changed({ desertfox_theme: {} }, "local");
  await flush();
  assert.equal((state_of(data).bar_theme as { dark: { mode_normal: string } }).dark.mode_normal, "#000000");
  assert.equal((state_of(data).bar_theme as { dark: { mode_command: string } }).dark.mode_command, "#a6e3a1");
  config.theme = undefined;
  await module.sync();
  await flush();
  assert.equal("bar_theme" in state_of(data), false, "no theme, no field");
});

test("the state carries the name of the stored ui style only to a module of the ui style level, only when it is on the fixed list, and a change republishes it", async () => {
  const colors = { dark: THEME_COLORS, light: THEME_COLORS };
  const { data, config, module, flush, say_level } = setup({ theme: { ...colors, ui_style: { name: "neovim", panels: "a { color: red }" } } });
  await say_level(5);
  assert.equal((state_of(data) as { ui_style?: string }).ui_style, "neovim");
  assert.equal(JSON.stringify(state_of(data)).includes("color: red"), false, "the style text stays out of the state");
  config.theme = { ...colors, ui_style: { name: "reticle", panels: "" } };
  module.storage_changed({ desertfox_theme: {} }, "local");
  await flush();
  assert.equal((state_of(data) as { ui_style?: string }).ui_style, "reticle");
  for (const name of ["../neovim", 3, undefined]) {
    config.theme = { ...colors, ui_style: { name, panels: "" } };
    await module.sync();
    await flush();
    assert.equal("ui_style" in state_of(data), false, String(name));
  }
});

test("a module below the ui style level, with no level or with the which-key part off, gets no ui_style, and the field comes when its hello rises", async () => {
  const colors = { dark: THEME_COLORS, light: THEME_COLORS };
  const { data, say_level } = setup({ theme: { ...colors, ui_style: { name: "neovim", panels: "" } } });
  await say_level();
  assert.equal("ui_style" in state_of(data), false, "a hello with no level");
  await say_level(5 - 1);
  assert.equal("ui_style" in state_of(data), false, "one level below");
  await say_level(5);
  assert.equal((state_of(data) as { ui_style?: string }).ui_style, "neovim", "the state is written again at the level");
  await say_level(5, ["whichkey"]);
  assert.equal("ui_style" in state_of(data), false, "the which-key part off");
  await say_level(5);
  assert.equal((state_of(data) as { ui_style?: string }).ui_style, "neovim");
  await say_level(5 - 1);
  assert.equal("ui_style" in state_of(data), false, "a module that went back to an older file");
});

test("the terminal style goes only to a module that says which_key_ui_style_terminal (level 10), a lower module gets no ui_style for it, and the field comes when its hello rises", async () => {
  const colors = { dark: THEME_COLORS, light: THEME_COLORS };
  const { data, config, module, flush, say_level } = setup({ theme: { ...colors, ui_style: { name: "terminal", panels: "" } } });
  await say_level(5);
  assert.equal("ui_style" in state_of(data), false, "level 5 reads the base styles only");
  await say_level(10 - 1);
  assert.equal("ui_style" in state_of(data), false, "one level below the terminal feature");
  await say_level(10);
  assert.equal((state_of(data) as { ui_style?: string }).ui_style, "terminal", "the state is written again at the level");
  await say_level(10 - 1);
  assert.equal("ui_style" in state_of(data), false, "a module that went back to an older file");
  config.theme = { ...colors, ui_style: { name: "neovim", panels: "" } };
  module.storage_changed({ desertfox_theme: {} }, "local");
  await flush();
  assert.equal((state_of(data) as { ui_style?: string }).ui_style, "neovim", "a base style still reaches a level 9 module");
});

test("the modern style goes only to a module that says which_key_ui_style_modern (level 11)", async () => {
  const colors = { dark: THEME_COLORS, light: THEME_COLORS };
  const { data, say_level } = setup({ theme: { ...colors, ui_style: { name: "modern", panels: "" } } });
  await say_level(10);
  assert.equal("ui_style" in state_of(data), false, "the terminal level does not read modern");
  await say_level(11);
  assert.equal((state_of(data) as { ui_style?: string }).ui_style, "modern", "the state is written again at the level");
});

test("the top frame's count does not show for a child frame, whichever comes first", async () => {
  const { data, module, flush, raise_bar } = setup({ records: { [`${TAB_MODE_STORAGE_PREFIX}3`]: { top_mode: "normal", live: true } } });
  await module.sync();
  await flush();
  await raise_bar();
  // The count was typed in the top frame, then the focus moved to a child.
  await module.bar_report(3, 0, false, { count: 3 });
  await module.bar_report(3, 0, false, { child: true });
  assert.deepEqual(state_of(data).tabs["3"], { mode: "normal", live: true });
  await module.bar_report(3, 7, false, { pending: ["g"] });
  assert.deepEqual(state_of(data).tabs["3"], { mode: "normal", live: true, pending: ["g"] });
  // The child reported first and the top frame's report of the move came after, with the top's old count still stored.
  await module.bar_report(3, 0, false, { count: 3 });
  await module.bar_report(3, 7, false, { pending: ["g"], count: 2 });
  assert.deepEqual(state_of(data).tabs["3"], { mode: "normal", live: true, pending: ["g"], count: 2 });
  await module.bar_report(3, 0, false, { child: true, site: "FRAME" });
  assert.deepEqual(state_of(data).tabs["3"], { mode: "normal", live: true, pending: ["g"], count: 2, site: "FRAME" });
  // The child loses the focus: the top frame's own report brings its keys back and drops the child's.
  await module.bar_report(3, 0, false, {});
  assert.deepEqual(state_of(data).tabs["3"], { mode: "normal", live: true });
});

test("a child frame that gets the focus back shows the keys it still holds", async () => {
  const { data, module, flush, raise_bar } = setup({ records: { [`${TAB_MODE_STORAGE_PREFIX}3`]: { top_mode: "normal", live: true } } });
  await module.sync();
  await flush();
  await raise_bar();
  await module.bar_report(3, 7, false, { pending: ["g"], count: 2 });
  // The focus leaves the child: the top frame's report drops the child's keys from the entry.
  await module.bar_report(3, 0, false, {});
  assert.deepEqual(state_of(data).tabs["3"], { mode: "normal", live: true });
  await module.bar_focus(3, 7);
  assert.deepEqual(state_of(data).tabs["3"], { mode: "normal", live: true, pending: ["g"], count: 2 });
  // A frame with nothing half typed shows nothing, and a closed tab forgets its frames.
  await module.bar_focus(3, 9);
  assert.deepEqual(state_of(data).tabs["3"], { mode: "normal", live: true });
  await module.tab_changed("3", undefined);
  await module.bar_focus(3, 7);
  assert.equal(state_of(data).tabs["3"], undefined);
});

test("a report that arrives after the bar went away is dropped", async () => {
  const { data, config, module, flush, raise_bar } = setup({ records: { [`${TAB_MODE_STORAGE_PREFIX}3`]: { top_mode: "normal", live: true } } });
  await module.sync();
  await flush();
  await raise_bar();
  config.bar_setting = false;
  await module.sync();
  await flush();
  await module.bar_report(3, 0, false, { pending: ["g"] });
  assert.deepEqual(state_of(data).tabs["3"], { mode: "normal", live: true });
  config.bar_setting = true;
  await module.sync();
  await flush();
  assert.deepEqual(state_of(data).tabs["3"], { mode: "normal", live: true }, "nothing came back");
});

test("a report that arrives while a load runs stays out of the state and shows when the old page stays", async () => {
  const { data, module, flush, raise_bar } = setup({ records: { [`${TAB_MODE_STORAGE_PREFIX}3`]: { top_mode: "normal", live: true } } });
  await module.sync();
  await flush();
  await raise_bar();
  await module.tab_changed("3", { top_mode: "normal", live: true, awaiting_commit: true });
  await module.bar_report(3, 0, false, { pending: ["g"] });
  assert.deepEqual(state_of(data).tabs["3"], { mode: "normal", live: true }, "hidden while the load runs");
  await module.tab_changed("3", { top_mode: "normal", live: true });
  assert.deepEqual(state_of(data).tabs["3"], { mode: "normal", live: true, pending: ["g"] }, "the kept report returns");
});

test("the extension stamps sent_at on its requests, and a module request older than its kind allows never runs", async () => {
  const { data, config, module, flush, calls } = setup();
  const sent = await module.send("note");
  assert.ok(sent.ok);
  assert.equal(outbox_of(data)[0]!.sent_at, config.now);
  from_module(data, [
    { v: 1, id: "old", kind: "ask", args: { axis: "x" }, sent_at: config.now - DEFAULT_MAX_AGE_MS - 1 },
    { v: 1, id: "stale_push", kind: "push", args: { n: 1 }, sent_at: 0 },
    { v: 1, id: "fresh", kind: "push", args: { n: 2 }, sent_at: config.now - 10 },
    { v: 1, id: "older_writer", kind: "push", args: { n: 3 } },
  ]);
  module.storage_changed({ [BROWSER_MODULE_FROM_MODULE_STORAGE_KEY]: {} }, "session");
  await flush();
  assert.deepEqual(calls, [["push", { n: 2 }], ["push", { n: 3 }]]);
  assert.deepEqual(outbox_of(data).filter((message) => "reply_to" in message), [{ v: 1, reply_to: "old", ok: false, error: "the request is too old" }]);
});

test("each status the module writes and its removal reach on_status", async () => {
  const { data, config, module, flush, statuses } = setup();
  await module.sync();
  await flush();
  assert.deepEqual(statuses, [{ result: "waiting" }]);
  config.now += 5000;
  data.set(BROWSER_MODULE_HELLO_STORAGE_KEY, { v: 1, module_version: "1.0" });
  module.storage_changed({ [BROWSER_MODULE_HELLO_STORAGE_KEY]: { newValue: {} } }, "session");
  await flush();
  assert.equal((statuses.at(-1) as { result: string }).result, "matched");
  config.on = false;
  await module.sync();
  assert.equal(statuses.at(-1), undefined);
  assert.equal(statuses.length, 3);
});

test("a call that timed out or lost its module leaves nothing in the list the module reads", async () => {
  const { data, config, module, flush } = setup();
  const timers: (() => void)[] = [];
  config.now = 20_000;
  const calls = create_module_call({
    send: (kind, args, on_id) => module.send(kind, args, on_id),
    withdraw: (id) => module.withdraw(id),
    read_status: async () => ({ result: "matched", module_version: "1", module_v: 1 }),
    later: (run) => {
      timers.push(run);
      return () => undefined;
    },
  });
  await module.sync();
  await flush();
  const timed_out = calls.call("note");
  const dropped = calls.call("note");
  const answered = calls.call("note");
  for (let turn = 0; turn < 5; turn++) await flush();
  assert.equal(outbox_of(data).length, 3);
  const [first, second, third] = outbox_of(data).map((message) => message.id as string);
  // The module answered the third call, so its request is not withdrawn and the reply settles it.
  calls.hear({ v: 1, reply_to: third!, ok: true });
  assert.deepEqual(await answered, { ok: true });
  timers[0]!();
  await timed_out;
  await flush();
  assert.deepEqual(outbox_of(data).map((message) => message.id), [second, third]);
  assert.ok(first);
  calls.status_changed(undefined);
  await dropped;
  await flush();
  assert.deepEqual(outbox_of(data).map((message) => message.id), [third]);
});

test("each new matched hello gets the DevTools key table once, and a mismatched hello gets none", async () => {
  const { data, config, module, flush, timers } = setup({ kinds: { from_module: MODULE_TO_EXTENSION_KINDS, from_extension: EXTENSION_TO_MODULE_KINDS } });
  const pushes = () => outbox_of(data).filter((message) => message.kind === "devtools.keys");
  const settle_reads = async () => {
    await flush();
    timers.splice(0).forEach((run) => run());
    await flush();
  };
  const hello = async (value: unknown) => {
    data.set(BROWSER_MODULE_HELLO_STORAGE_KEY, value);
    config.now += HELLO_MIN_INTERVAL_MS + 1;
    module.storage_changed({ [BROWSER_MODULE_HELLO_STORAGE_KEY]: { newValue: value } }, "session");
    await settle_reads();
  };
  await module.sync();
  await settle_reads();
  assert.deepEqual(pushes(), [], "no hello yet");
  await hello({ v: 2, module_version: "9" });
  assert.deepEqual(pushes(), [], "a mismatched module gets nothing");
  await hello({ v: 1, module_version: "1" });
  assert.equal(pushes().length, 1);
  assert.deepEqual(pushes()[0]!.args, { keys: DEVTOOLS_TREE_KEYS });
  config.now += HELLO_MIN_INTERVAL_MS + 1;
  await module.sync();
  await settle_reads();
  assert.equal(pushes().length, 1, "a sync with the same hello pushes nothing more");
  await hello({ v: 1, module_version: "1" });
  assert.equal(pushes().length, 2, "a hello said again, as after the pref went off and on, gets the table again");
  config.on = false;
  await module.sync();
  config.on = true;
  config.now += HELLO_MIN_INTERVAL_MS + 1;
  await module.sync();
  await settle_reads();
  assert.equal(pushes().length, 1, "the setting turned on again sends it to the module that is still there");
});

test("the rows past the tree keys and the visual keys go only to a module whose hello says the devtools part, since an older module refuses the whole table", async () => {
  const { data, config, module, flush, timers } = setup({ kinds: { from_module: MODULE_TO_EXTENSION_KINDS, from_extension: EXTENSION_TO_MODULE_KINDS } });
  const devtools_pushes = () => outbox_of(data).filter((message) => message.kind === "devtools.keys" || message.kind === "devtools.visual_keys");
  const pushes = () => devtools_pushes().filter((message) => message.kind === "devtools.keys");
  const hello = async (value: unknown) => {
    data.set(BROWSER_MODULE_HELLO_STORAGE_KEY, value);
    config.now += HELLO_MIN_INTERVAL_MS + 1;
    module.storage_changed({ [BROWSER_MODULE_HELLO_STORAGE_KEY]: { newValue: value } }, "session");
    await flush();
    timers.splice(0).forEach((run) => run());
    await flush();
  };
  await module.sync();
  await hello({ v: 1, module_version: "1", devtools_hints: true, devtools_visual: true, devtools_search: true, devtools_tools: true, f: "c" });
  assert.deepEqual(pushes().at(-1)!.args, { keys: DEVTOOLS_TREE_KEYS }, "a hello with no level says no feature, whatever its flags");
  await hello(hello_of({ off: ["devtools"] }));
  assert.deepEqual(pushes().at(-1)!.args, { keys: DEVTOOLS_TREE_KEYS }, "the devtools part off");
  assert.deepEqual(devtools_pushes().map((message) => message.kind), ["devtools.keys", "devtools.keys"], "no visual keys without the part");
  await hello(hello_of());
  const [visual, keys] = devtools_pushes().slice(-2);
  assert.equal(visual!.kind, "devtools.visual_keys");
  assert.deepEqual(visual!.args, { keys: DEVTOOLS_VISUAL_KEYS });
  assert.deepEqual(keys!.args, { keys: [...DEVTOOLS_TREE_KEYS, DEVTOOLS_HINT_KEY, DEVTOOLS_HINT_SEMICOLON_KEY, DEVTOOLS_VISUAL_KEY, ...DEVTOOLS_SEARCH_KEYS, ...DEVTOOLS_TOOL_KEYS, DEVTOOLS_CMDLINE_KEY] });
  for (const message of [visual, keys]) assert.ok(validate_message(message, EXTENSION_TO_MODULE_KINDS).ok);
});

test("a hello that changes while the DevTools table is on its way still gets its own table", async () => {
  const { data, config, module, flush, timers } = setup({ kinds: { from_module: MODULE_TO_EXTENSION_KINDS, from_extension: EXTENSION_TO_MODULE_KINDS } });
  const visual_pushes = () => outbox_of(data).filter((message) => message.kind === "devtools.visual_keys");
  const newer = hello_of();
  // The module rewrites its hello, adding a feature, while the write of the older hello's table is in flight.
  const write = data.set.bind(data);
  let overtaken = false;
  data.set = (key, value) => {
    if (key === BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY && !overtaken) {
      overtaken = true;
      write(BROWSER_MODULE_HELLO_STORAGE_KEY, newer);
      module.storage_changed({ [BROWSER_MODULE_HELLO_STORAGE_KEY]: { newValue: newer } }, "session");
    }
    return write(key, value);
  };
  await module.sync();
  data.set(BROWSER_MODULE_HELLO_STORAGE_KEY, hello_of({ off: ["devtools"] }));
  config.now += HELLO_MIN_INTERVAL_MS + 1;
  module.storage_changed({ [BROWSER_MODULE_HELLO_STORAGE_KEY]: { newValue: {} } }, "session");
  for (let turn = 0; turn < 3; turn++) {
    await flush();
    config.now += HELLO_MIN_INTERVAL_MS + 1;
    timers.splice(0).forEach((run) => run());
  }
  await flush();
  assert.ok(overtaken);
  assert.equal(visual_pushes().length, 1);
});

test("a toast lands in the tab's entry with an end time, survives a full sync and a load, and goes when it ends or the tab closes", async () => {
  const records: Record<string, TabModeRecord> = { [`${TAB_MODE_STORAGE_PREFIX}3`]: { top_mode: "normal", live: true } };
  const { data, config, module, flush, raise_bar } = setup({ records });
  await module.sync();
  await flush();
  assert.equal(await module.show_toast(3, false, false, "early", "info"), false, "no bar yet");
  await raise_bar();
  const start = config.now;
  assert.equal(await module.show_toast(3, false, false, "Copied\n the  address\u0007", "success"), true);
  assert.deepEqual(state_of(data).tabs["3"]!.toast, { id: 0, text: "Copied the address", kind: "success", until: start + 1 }, "the keymap gives the length");
  await module.show_toast(3, false, false, "no", "error");
  assert.deepEqual(state_of(data).tabs["3"]!.toast, { id: 1, text: "no", kind: "error", until: start + 1 }, "last write wins");
  await module.bar_report(3, 0, false, { pending: ["g"] });
  assert.equal((state_of(data).tabs["3"]!.toast as { text: string }).text, "no", "a page report keeps the toast");
  await module.sync();
  await flush();
  assert.equal((state_of(data).tabs["3"]!.toast as { text: string }).text, "no");
  config.now = start + 1;
  await module.sync();
  await flush();
  assert.equal("toast" in state_of(data).tabs["3"]!, false, "an ended toast is dropped at the next write");
  await module.show_toast(3, false, false, "again", "warning");
  await module.tab_changed("3", undefined);
  assert.equal("3" in state_of(data).tabs, false);
});

test("a toast text is cut to the cap, and an empty or private-and-barred one is refused", async () => {
  const { data, module, flush, raise_bar } = setup({ records: { [`${TAB_MODE_STORAGE_PREFIX}3`]: { top_mode: "normal", live: true } } });
  await module.sync();
  await flush();
  await raise_bar();
  assert.equal(await module.show_toast(3, false, false, "x".repeat(500), "info"), true);
  assert.equal((state_of(data).tabs["3"]!.toast as { text: string }).text.length, 200);
  assert.equal(await module.show_toast(3, false, false, " \n ", "info"), false);
  assert.equal(await module.show_toast(3, true, false, "secret title", "info"), false, "the extension may not run in private windows");
  assert.equal(JSON.stringify(data.get(BROWSER_MODULE_STATE_STORAGE_KEY)).includes("secret"), false);
  assert.equal(await module.show_toast(3, true, true, "private ok", "info"), true);
});

test("the bar going away takes the toasts with it", async () => {
  const { data, config, module, flush, raise_bar } = setup({ records: { [`${TAB_MODE_STORAGE_PREFIX}3`]: { top_mode: "normal", live: true } } });
  await module.sync();
  await flush();
  await raise_bar();
  await module.show_toast(3, false, false, "hello", "info");
  config.bar_setting = false;
  await module.sync();
  await flush();
  assert.equal(await module.show_toast(3, false, false, "x", "info"), false);
  config.bar_setting = true;
  await raise_bar();
  assert.equal("toast" in state_of(data).tabs["3"]!, false, "the old message does not return");
});

test("a toast on a tab with no record survives a full sync and is cleared when the tab closes", async () => {
  const { data, module, flush, raise_bar } = setup();
  await module.sync();
  await flush();
  await raise_bar();
  assert.equal(await module.show_toast(9, false, false, "no record", "info"), true);
  await module.sync();
  await flush();
  assert.equal((state_of(data).tabs["9"]!.toast as { text: string }).text, "no record");
  await module.tab_changed("9", undefined);
  assert.equal("9" in state_of(data).tabs, false);
  await module.sync();
  await flush();
  assert.equal("9" in state_of(data).tabs, false, "the map entry went with the tab");
});

const VISUAL_KINDS = { from_module: { "visual.report": MODULE_TO_EXTENSION_KINDS["visual.report"]! }, from_extension: TEST_KINDS.from_extension };
const visual_report = (id: string, tab_id: number, mode: string) => ({ v: 1, id, kind: "visual.report", args: { tab_id, mode } });

// The module's list as it stands now, read after the gap the limiter keeps.
async function deliver(world: ReturnType<typeof setup>, list: unknown[]) {
  from_module(world.data, list);
  world.config.now += MESSAGE_MIN_GAP_MS + 1;
  world.module.storage_changed({ [BROWSER_MODULE_FROM_MODULE_STORAGE_KEY]: {} }, "session");
  world.timers.splice(0).forEach((run) => run());
  await settle(world);
}

// The module says it runs the modes, and the extension has read the hello.
const settle = async (world: ReturnType<typeof setup>) => { for (let turn = 0; turn < 4; turn++) await world.flush(); };
async function raise_visual(world: ReturnType<typeof setup>, visual = true) {
  world.data.set(BROWSER_MODULE_HELLO_STORAGE_KEY, visual ? hello_with("statusbar", "visual") : hello_with("statusbar"));
  world.config.now += HELLO_MIN_INTERVAL_MS + 1;
  world.module.read_hello();
  world.timers.splice(0).forEach((run) => run());
  await settle(world);
}

test("a visual report shows the mode in the tab's entry, and normal takes it out again", async () => {
  const world = setup({ kinds: VISUAL_KINDS });
  await world.module.sync();
  await raise_visual(world);
  await deliver(world, [visual_report("v1", 7, "caret")]);
  assert.deepEqual(state_of(world.data).tabs["7"], { mode: "caret", live: false });
  await world.module.sync();
  await settle(world);
  assert.equal(state_of(world.data).tabs["7"]!.mode, "caret", "a full sync keeps it, as the tab has no record");
  await deliver(world, [visual_report("v1", 7, "caret"), visual_report("v2", 7, "visual_line")]);
  assert.equal(state_of(world.data).tabs["7"]!.mode, "visual_line");
  await deliver(world, [visual_report("v3", 7, "normal")]);
  assert.equal(state_of(world.data).tabs["7"]!.mode, "normal");
});

test("a visual report is ignored without the hello flag, for a bad mode, and for a tab with DesertFox's own page code", async () => {
  const none = setup({ kinds: VISUAL_KINDS });
  await none.module.sync();
  await raise_visual(none, false);
  await deliver(none, [visual_report("v1", 7, "caret")]);
  assert.equal("7" in state_of(none.data).tabs, false, "an older module that sends none, or a stray one, shows nothing");
  const bad = setup({ kinds: VISUAL_KINDS });
  await bad.module.sync();
  await raise_visual(bad);
  await deliver(bad, [visual_report("v1", 7, "insert")]);
  assert.equal("7" in state_of(bad.data).tabs, false);
  const live = setup({ kinds: VISUAL_KINDS, records: { [`${TAB_MODE_STORAGE_PREFIX}3`]: { top_mode: "insert", live: true } } });
  await live.module.sync();
  await raise_visual(live);
  await deliver(live, [visual_report("v1", 3, "caret")]);
  assert.equal(state_of(live.data).tabs["3"]!.mode, "insert", "the page's own mode wins");
});

test("a tab's visual mode goes when the tab closes, and when the module's hello stops saying it runs the modes", async () => {
  const world = setup({ kinds: VISUAL_KINDS });
  await world.module.sync();
  await raise_visual(world);
  await deliver(world, [visual_report("v1", 7, "visual")]);
  await world.module.tab_changed("7", undefined);
  assert.equal("7" in state_of(world.data).tabs, false);
  await deliver(world, [visual_report("v2", 8, "visual")]);
  assert.equal(state_of(world.data).tabs["8"]!.mode, "visual");
  await raise_visual(world, false);
  await world.module.sync();
  assert.equal("8" in state_of(world.data).tabs, false, "a module that restarted without the feature shows no stale mode");
});

test("a fresh record keeps a child frame's own mode, and takes the module's mode only over normal", async () => {
  const world = setup({ kinds: VISUAL_KINDS });
  await world.module.sync();
  await raise_visual(world);
  await world.module.tab_changed("5", { focused_child: { frame_id: 1, mode: "visual" } });
  assert.equal(state_of(world.data).tabs["5"]!.mode, "visual", "a non-live record in visual mode keeps its label");
  await deliver(world, [visual_report("v1", 6, "caret")]);
  await world.module.tab_changed("6", { awaiting_commit: true });
  assert.equal(state_of(world.data).tabs["6"]!.mode, "caret", "a loading tab with no mode of its own keeps the module's");
  await deliver(world, [visual_report("v2", 6, "normal")]);
  assert.equal(state_of(world.data).tabs["6"]!.mode, "normal", "the state entry's stale mode ends with the report");
});

const NOTICE_KINDS = { from_module: { "notice.show": MODULE_TO_EXTENSION_KINDS["notice.show"]! }, from_extension: TEST_KINDS.from_extension };
const notice = (id: string, args: Record<string, unknown>) => ({ v: 1, id, kind: "notice.show", args });

// A world whose notices reach the bar through `show_toast`, as main.ts sends them through the refusal path, with tabs 3 and 4 open.
async function notice_world() {
  const shown: unknown[][] = [];
  const asked: number[] = [];
  const open_tabs = new Set([3, 4]);
  // With `hold` on, each lookup waits until the test answers it from `waiting`.
  const lookups = { hold: false, waiting: [] as ((open: boolean) => void)[] };
  let module: ReturnType<typeof create_browser_module> | undefined;
  const world = setup({
    kinds: NOTICE_KINDS,
    more: {
      tab_exists: async (tab_id) => {
        asked.push(tab_id);
        return lookups.hold ? new Promise<boolean>((resolve) => void lookups.waiting.push(resolve)) : open_tabs.has(tab_id);
      },
      show_notice: async (tab_id, id, text, kind) => {
        shown.push([tab_id, id, text, kind]);
        await module!.show_toast(tab_id, false, false, text, kind);
      },
    },
  });
  module = world.module;
  await world.module.sync();
  await world.raise_bar();
  return { ...world, shown, asked, open_tabs, lookups };
}

test("a copy notice lands in the tab's bar entry as Copied N characters, built from the table", async () => {
  const world = await notice_world();
  await deliver(world, [notice("n1", { tab_id: 3, notice: "copied_chars", n: 12 })]);
  assert.deepEqual(world.shown, [[3, "module_notice.copied_chars", "Copied 12 characters", "success"]]);
  assert.deepEqual(state_of(world.data).tabs["3"]!.toast, { id: 0, text: "Copied 12 characters", kind: "success", until: world.config.now + 1 });
  world.config.now += NOTICE_MIN_GAP_MS;
  await deliver(world, [notice("n2", { tab_id: 3, notice: "copied_chars", n: 1 })]);
  assert.equal((state_of(world.data).tabs["3"]!.toast as { text: string }).text, "Copied 1 character");
});

test("an info notice shows the web page's line from its position and list, and a list that is too long or too big shows nothing", async () => {
  const world = await notice_world();
  await deliver(world, [notice("n1", { tab_id: 3, notice: "media_info", n: 83, ns: [3725, 125, 80, 6, 2] })]);
  assert.deepEqual(world.shown, [[3, "module_notice.media_info", "1:23 of 1:02:05, 1.25x, volume 80%, loop, paused, 2 players", "info"]]);
  for (const ns of [[1, 2, 3, 4, 5, 6, 7], [1.5, 1, 1, 1, 1], [-1, 1, 1, 1, 1], [1_000_001, 1, 1, 1, 1], "1,2,3,4,5", [1, 2, 3, 4]]) {
    world.config.now += NOTICE_MIN_GAP_MS;
    await deliver(world, [notice("n2", { tab_id: 3, notice: "media_info", n: 5, ns })]);
  }
  assert.equal(world.shown.length, 1, "none of the bad lists showed");
});

test("notices are limited per tab: a burst shows one, another tab still gets its own, and the gap lets the next through", async () => {
  const world = await notice_world();
  await deliver(world, [notice("n1", { tab_id: 3, notice: "copied_chars", n: 1 }), notice("n2", { tab_id: 3, notice: "copied_chars", n: 2 }), notice("n3", { tab_id: 4, notice: "copied_chars", n: 3 })]);
  assert.deepEqual(world.shown.map(([tab_id, , text]) => [tab_id, text]), [[3, "Copied 1 character"], [4, "Copied 3 characters"]]);
  await deliver(world, [notice("n4", { tab_id: 3, notice: "copied_chars", n: 4 })]);
  assert.equal(world.shown.length, 2, "within the gap");
  world.config.now += NOTICE_MIN_GAP_MS;
  await deliver(world, [notice("n5", { tab_id: 3, notice: "copied_chars", n: 5 })]);
  assert.equal(world.shown.length, 3);
});

test("a pending tab lookup blocks every other notice for its tab, however long it waits, and the gap counts from the delivery", async () => {
  const world = await notice_world();
  world.lookups.hold = true;
  await deliver(world, [notice("n1", { tab_id: 3, notice: "copied_chars", n: 1 })]);
  world.config.now += NOTICE_MIN_GAP_MS * 4;
  await deliver(world, [notice("n2", { tab_id: 3, notice: "copied_chars", n: 2 }), notice("n3", { tab_id: 3, notice: "copied_chars", n: 3 })]);
  assert.equal(world.lookups.waiting.length, 1, "no second lookup starts for the tab");
  world.lookups.waiting.shift()!(true);
  await settle(world);
  assert.deepEqual(world.shown.map(([, , text]) => text), ["Copied 1 character"]);
  world.lookups.hold = false;
  await deliver(world, [notice("n4", { tab_id: 3, notice: "copied_chars", n: 4 })]);
  assert.equal(world.shown.length, 1, "within the gap of the delivery, though the request came long before");
  world.config.now += NOTICE_MIN_GAP_MS;
  await deliver(world, [notice("n5", { tab_id: 3, notice: "copied_chars", n: 5 })]);
  assert.equal(world.shown.length, 2);
});

test("a lookup that answers late that the tab is gone clears only its own mark, so a later notice still waits its turn", async () => {
  const world = await notice_world();
  world.lookups.hold = true;
  await deliver(world, [notice("n1", { tab_id: 3, notice: "copied_chars", n: 1 })]);
  world.config.now += NOTICE_MIN_GAP_MS * 4;
  await deliver(world, [notice("n2", { tab_id: 3, notice: "copied_chars", n: 2 })]);
  world.lookups.waiting.shift()!(false);
  await settle(world);
  assert.deepEqual(world.shown, [], "the gone tab shows nothing, and the notice that came while it waited was dropped");
  await deliver(world, [notice("n3", { tab_id: 3, notice: "copied_chars", n: 3 })]);
  await deliver(world, [notice("n4", { tab_id: 3, notice: "copied_chars", n: 4 })]);
  assert.equal(world.lookups.waiting.length, 1, "the newer lookup holds the tab");
  world.lookups.waiting.shift()!(true);
  await settle(world);
  assert.deepEqual(world.shown.map((row) => row[2]), ["Copied 3 characters"]);
});

test("a notice with an unknown id, a bad count, a bad or missing tab, or extra text shows nothing, and only the id and count are read", async () => {
  const world = await notice_world();
  const bad = [
    { tab_id: 3, notice: "copied_text", n: 1 },
    { tab_id: 3, notice: "toString", n: 1 },
    { tab_id: 3, notice: "copied_chars", n: MAX_NOTICE_COUNT + 1 },
    { tab_id: 3, notice: "copied_chars", n: -1 },
    { tab_id: 3, notice: "copied_chars", n: 1.5 },
    { tab_id: 3, notice: "copied_chars" },
    { tab_id: 3, notice: "copied_chars", n: 0 },
    { tab_id: "3", notice: "copied_chars", n: 1 },
    { tab_id: 3.5, notice: "copied_chars", n: 1 },
    { notice: "copied_chars", n: 1 },
  ];
  for (const [index, args] of bad.entries()) {
    world.config.now += NOTICE_MIN_GAP_MS;
    await deliver(world, [notice(`b${index}`, args)]);
  }
  assert.deepEqual(world.shown, [], "nothing reached the toast");
  await deliver(world, [notice("gone", { tab_id: 9, notice: "copied_chars", n: 1 })]);
  assert.deepEqual(world.asked, [9], "only the tab that passed the checks was looked up");
  assert.deepEqual(world.shown, [], "a tab that does not exist gets no toast");
  world.open_tabs.add(9);
  await deliver(world, [notice("opened", { tab_id: 9, notice: "copied_chars", n: 1 })]);
  assert.deepEqual(world.shown, [[9, "module_notice.copied_chars", "Copied 1 character", "success"]], "a missing tab does not spend the gap");
  world.shown.length = 0;
  world.config.now += NOTICE_MIN_GAP_MS;
  await deliver(world, [notice("extra", { tab_id: 4, notice: "copied_chars", n: 2, text: "secret page words" })]);
  assert.deepEqual(world.shown, [[4, "module_notice.copied_chars", "Copied 2 characters", "success"]], "a field the kind does not take never reaches the toast");
});

test("without the toast and tab deps a notice shows nothing and fails nothing", async () => {
  const world = setup({ kinds: NOTICE_KINDS });
  await world.module.sync();
  await world.raise_bar();
  await deliver(world, [notice("n1", { tab_id: 3, notice: "copied_chars", n: 1 })]);
  assert.equal("toast" in (state_of(world.data).tabs["3"] ?? {}), false);
});

// The tabs a macro replay reached, which the module holds keys on, go out only to a module that says `macro_replay_stop`.
async function replay_world(stops: boolean) {
  const world = setup();
  await world.module.sync();
  world.data.set(BROWSER_MODULE_HELLO_STORAGE_KEY, stops ? hello_with("commands") : hello_with());
  world.config.now += HELLO_MIN_INTERVAL_MS + 1;
  world.module.read_hello();
  world.timers.splice(0).forEach((run) => run());
  await settle(world);
  return world;
}
const replay_in = (data: Map<string, unknown>) => (data.get(BROWSER_MODULE_STATE_STORAGE_KEY) as { replay?: unknown }).replay;

test("each change of the reached tabs writes the field alone, a finished field then a cleared one, and a full sync keeps the running one", async () => {
  const world = await replay_world(true);
  const before = state_of(world.data);
  await world.module.replay_changed({ tabs: [4] });
  assert.deepEqual(state_of(world.data), { ...before, replay: { tabs: [4] } });
  await world.module.sync();
  assert.deepEqual(replay_in(world.data), { tabs: [4] }, "a sync mid-replay keeps the tabs");
  await world.module.replay_changed({ tabs: [4], finished: true });
  assert.deepEqual(replay_in(world.data), { tabs: [4], finished: true });
  await world.module.replay_changed(undefined);
  assert.deepEqual(state_of(world.data), before);
});

test("a background restart writes no replay field, so the module drops what it held", async () => {
  const world = await replay_world(true);
  // The session storage outlives the background, so the state still lists the tab. The new background published nothing.
  world.data.set(BROWSER_MODULE_STATE_STORAGE_KEY, { ...(world.data.get(BROWSER_MODULE_STATE_STORAGE_KEY) as object), replay: { tabs: [4] } });
  await world.module.sync();
  assert.equal(replay_in(world.data), undefined);
});

test("an older module, with no macro_replay_stop in its hello, gets no tab numbers", async () => {
  const world = await replay_world(false);
  await world.module.replay_changed({ tabs: [4] });
  await world.module.sync();
  assert.equal(replay_in(world.data), undefined);
});

test("the state validator keeps a good replay field and drops a bad one alone", () => {
  const base = { v: 1, enabled: true, keys: [], tabs: {} };
  for (const replay of [{ tabs: [1, 2] }, { tabs: [], finished: true }]) assert.deepEqual((validate_module_state({ ...base, replay }) as { value: { replay?: unknown } }).value.replay, replay);
  for (const replay of [{ tabs: [1.5] }, { tabs: [-1] }, { tabs: "1" }, { tabs: Array.from({ length: MAX_REPLAY_TABS + 1 }, (_, index) => index) }, null]) {
    const checked = validate_module_state({ ...base, replay });
    assert.ok(checked.ok && checked.value.replay === undefined, JSON.stringify(replay));
  }
  const finished_text = validate_module_state({ ...base, replay: { tabs: [3], finished: "yes" } });
  assert.deepEqual(finished_text.ok && finished_text.value.replay, { tabs: [3] });
});

test("a sync that runs while the replay ends writes the field it last published, so the finished write still finds the held keys", async () => {
  const gate = { wait: Promise.resolve() };
  const world = setup({ more: { read_keymap: async () => (await gate.wait, keymap({ J: leaf("tab.next") })) } });
  await world.module.sync();
  world.data.set(BROWSER_MODULE_HELLO_STORAGE_KEY, hello_with("commands"));
  world.config.now += HELLO_MIN_INTERVAL_MS + 1;
  world.module.read_hello();
  world.timers.splice(0).forEach((run) => run());
  await settle(world);
  await world.module.replay_changed({ tabs: [4] });
  const written: unknown[] = [];
  const set = world.data.set.bind(world.data);
  world.data.set = (key, value) => (key === BROWSER_MODULE_STATE_STORAGE_KEY && written.push((value as { replay?: unknown }).replay), set(key, value));
  // The sync starts while the replay runs, and its reads end after the replay ended.
  let release!: () => void;
  gate.wait = new Promise<void>((resolve) => (release = resolve));
  const syncing = world.module.sync();
  const ended = [world.module.replay_changed({ tabs: [4], finished: true }), world.module.replay_changed(undefined)];
  release();
  await Promise.all([syncing, ...ended]);
  assert.deepEqual(written, [{ tabs: [4] }, { tabs: [4], finished: true }, undefined], "the module sees finished before the field goes");
});
