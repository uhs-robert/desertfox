import assert from "node:assert/strict";
import { test } from "node:test";
import "../../src/background/command_modules.ts";
import { compile_config } from "../../src/background/compile.ts";
import { DEFAULT_SITE_ROWS } from "../../src/background/default_site_rows.ts";
import { create_browser_module } from "../../src/background/browser_module.ts";
import { create_line_hints } from "../../src/background/browser_module_line_hints.ts";
import type { LineHintDeps } from "../../src/background/browser_module_line_hints.ts";
import { PANEL_FRAME_ID } from "../../src/background/cmdline_panel.ts";
import type { CallResult } from "../../src/background/browser_module_call.ts";
import { BROWSER_MODULE_HELLO_STORAGE_KEY, BROWSER_MODULE_STATE_STORAGE_KEY, HELLO_FEATURE_BITS, HELLO_MIN_INTERVAL_MS } from "../../src/shared/browser_module_protocol.ts";
import type { ModuleArgs, ModuleHello, ModuleState } from "../../src/shared/browser_module_protocol.ts";
import { locked_page_command_ids } from "../../src/shared/browser_module_scope.ts";
import { empty_config } from "../../src/shared/config/config_load.ts";
import { DEFAULT_KEYMAP } from "../../src/shared/keys/default_keymap.ts";
import { parse_command_line } from "../../src/shared/registry/command_line.ts";
import { registry } from "../../src/shared/registry/builtin.ts";
import { check_args } from "../../src/shared/registry/check_args.ts";
import type { CheckedArgs } from "../../src/shared/command.ts";
import type { CompiledKeymap } from "../../src/shared/prefix_tree.ts";

const real_check = (id: string, args: Record<string, unknown> | undefined) => {
  const command = registry.get(id);
  const checked = command && check_args(command, args);
  return checked?.ok ? checked.args : undefined;
};
const compiled = (): CompiledKeymap => compile_config({ config: empty_config(), default_keymap: DEFAULT_KEYMAP, default_site_rows: DEFAULT_SITE_ROWS, get_command: (id) => registry.get(id), enum_sources: {} }).compiled;

// The checked args of a typed line, as the router hands them to the stand-in.
function typed_args(line: string): CheckedArgs {
  const parsed = parse_command_line(registry as never, line);
  assert.equal(parsed.kind, "invocation", line);
  const args = real_check("hint.run", (parsed as { invocation: { args?: Record<string, unknown> } }).invocation.args);
  assert.ok(args, line);
  return args;
}

const bit = (name: keyof typeof HELLO_FEATURE_BITS): number => 1 << HELLO_FEATURE_BITS[name];
const hello_with = (...names: (keyof typeof HELLO_FEATURE_BITS)[]): ModuleHello => ({ v: 1, module_version: "1", b: names.reduce((sum, name) => sum + bit(name), 0).toString(16) });
const WITH_LINE = hello_with("cmdline_hints", "hint_links", "hint_filters");

function stubs(options: { hello?: ModuleHello | undefined; minted?: CallResult; started?: { ok: true } | { ok: false; error: string } } = {}) {
  const calls: { kind: string; args: ModuleArgs }[] = [];
  const starts: { start: number; chosen: unknown }[] = [];
  const deps: LineHintDeps = {
    read_hello: async () => ("hello" in options ? options.hello : WITH_LINE),
    call: async (kind, args) => (calls.push({ kind, args }), options.minted ?? { ok: true, value: "4242" }),
    start: async (start, chosen) => (starts.push({ start, chosen }), options.started ?? { ok: true }),
  };
  return { run: create_line_hints(deps), calls, starts };
}

const REFUSED = { ok: false, message: "This hint does not run on this page" };

test("a typed hint line over the panel asks the module for a token for the line's tab, then starts the session with it", async () => {
  const { run, calls, starts } = stubs();
  assert.deepEqual(await run("hint.run", typed_args("hint --links --rapid --action=background"), 7, PANEL_FRAME_ID), { ok: true });
  assert.deepEqual(calls, [{ kind: "page_hints.start_line", args: { tab_id: 7 } }]);
  assert.deepEqual(starts, [{ start: 4242, chosen: { ok: true, action: "background", rapid: true } }]);
});

test("a hint line with only the args a key maps works, and any other arg refuses before the module hears of it", async () => {
  const { run, calls, starts } = stubs();
  for (const line of ["hint", "hint --links", "hint --inputs", "hint --images --action=tab"]) assert.deepEqual(await run("hint.run", typed_args(line), 7, PANEL_FRAME_ID), { ok: true }, line);
  assert.equal(starts.length, 4);
  const before = calls.length;
  // A grab, a selector, a text filter, a register, a prompt, item mode, a delete, a rapid click, a caret start and a frame filter need page code.
  for (const line of ["hint --grab", "hint --custom a", "hint --text=x", "hint --register=a", "hint --prompt", "hint --lists", "hint --delete", "hint --rapid", "hint --caret", "hint --frames"]) assert.deepEqual(await run("hint.run", typed_args(line), 7, PANEL_FRAME_ID), REFUSED, line);
  assert.equal(calls.length, before, "no refused line reached the module");
  assert.equal(starts.length, 4);
});

test("a line that is not the panel's, another command and an older module are left to the router, and the module hears nothing", async () => {
  const hinted = typed_args("hint --links");
  for (const frame of [0, 3, undefined]) {
    const { run, calls } = stubs();
    assert.equal(await run("hint.run", hinted, 7, frame), undefined, `frame ${String(frame)}`);
    assert.deepEqual(calls, []);
  }
  const other = stubs();
  assert.equal(await other.run("scroll.lines", { lines: 1 }, 7, PANEL_FRAME_ID), undefined);
  assert.equal(await other.run("heading.go", { heading: "x" }, 7, PANEL_FRAME_ID), undefined);
  assert.deepEqual(other.calls, []);
  for (const hello of [undefined, hello_with("hint_links", "hint_filters"), { v: 1, module_version: "1", f: "hk hb hf hx ht rt" }]) {
    const { run, calls, starts } = stubs({ hello });
    assert.equal(await run("hint.run", hinted, 7, PANEL_FRAME_ID), undefined, JSON.stringify(hello));
    assert.deepEqual([calls, starts], [[], []]);
  }
});

test("the module refusing the tab (a wrong tab, a page it does not label) shows its reason and starts no session", async () => {
  for (const error of ["The tab that asked is no longer selected", "Hints do not run on this page"]) {
    const { run, starts } = stubs({ minted: { ok: false, error } });
    assert.deepEqual(await run("hint.run", typed_args("hint --links"), 7, PANEL_FRAME_ID), { ok: false, message: error });
    assert.deepEqual(starts, []);
  }
  const gone = stubs({ minted: { ok: false, error: "Needs the browser module" } });
  assert.equal(await gone.run("hint.run", typed_args("hint --links"), 7, PANEL_FRAME_ID), undefined);
});

test("a token the module made badly is never used: only a positive whole number under 2^31 starts a session", async () => {
  for (const value of [undefined, "", "0", "-5", "12.5", "abc", "2147483647", "99999999999", "1 2", "0x10"]) {
    const { run, starts } = stubs({ minted: { ok: true, ...(value !== undefined && { value }) } });
    const outcome = await run("hint.run", typed_args("hint --links"), 7, PANEL_FRAME_ID);
    assert.equal(outcome?.ok, false, String(value));
    assert.deepEqual(starts, [], String(value));
  }
});

test("a session that fails to collect shows the failure, and the rapid toggle follows the module's feature", async () => {
  const failed = stubs({ started: { ok: false, error: "Nothing to hint here" } });
  assert.deepEqual(await failed.run("hint.run", typed_args("hint --links"), 7, PANEL_FRAME_ID), { ok: false, message: "Nothing to hint here" });
  const toggling = stubs({ hello: hello_with("cmdline_hints", "hint_links", "hint_filters", "rapid_toggle") });
  await toggling.run("hint.run", typed_args("hint --links --action=background"), 7, PANEL_FRAME_ID);
  assert.deepEqual(toggling.starts[0]?.chosen, { ok: true, action: "background", rapid_toggle: true });
});

function setup() {
  const data = new Map<string, unknown>();
  let now = 10_000;
  const timers: (() => void)[] = [];
  const keymap = compiled();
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
    find_command: (id) => registry.get(id),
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

test("the state holds the `;;` key only for a module whose hello says cmdline_hints", async () => {
  const { module, state, say_hello } = setup();
  const has_line_key = () => state().tree?.line_keys?.includes("; ;") === true;
  await module.sync();
  assert.equal(has_line_key(), false, "no hello yet");
  await say_hello({ f: "v", b: "2" });
  assert.equal(has_line_key(), false, "a module without the bit");
  await say_hello({ f: "v", b: (bit("cmdline_hints") + 2).toString(16) });
  assert.equal(has_line_key(), true);
  assert.equal(state().tree?.children[";"] !== undefined, true);
  await say_hello({ f: "v", b: "2" });
  assert.equal(has_line_key(), false, "a module that went back to an older file");
});
