import assert from "node:assert/strict";
import { test } from "node:test";
import "../../src/background/command_modules.ts";
import { create_macro_step, create_module_turns } from "../../src/background/browser_module_macro_step.ts";
import { create_macro_recorder } from "../../src/background/macro_recorder.ts";
import { compile_config } from "../../src/background/compile.ts";
import { DEFAULT_SITE_ROWS } from "../../src/background/default_site_rows.ts";
import { address_trees_of_keymap, locked_page_command_ids } from "../../src/shared/browser_module_scope.ts";
import { empty_config } from "../../src/shared/config/config_load.ts";
import { DEFAULT_KEYMAP } from "../../src/shared/keys/default_keymap.ts";
import type { CompiledKeymap } from "../../src/shared/prefix_tree.ts";
import { registry } from "../../src/shared/registry/builtin.ts";
import { check_args } from "../../src/shared/registry/check_args.ts";

const LOCKED = locked_page_command_ids(registry.list());
const real_check = (id: string, args: Record<string, unknown> | undefined) => {
  const command = registry.get(id);
  const checked = command && check_args(command, args);
  return checked?.ok ? checked.args : undefined;
};
const compiled = (config: ReturnType<typeof empty_config> = empty_config()): CompiledKeymap => compile_config({ config, default_keymap: DEFAULT_KEYMAP, default_site_rows: DEFAULT_SITE_ROWS, get_command: (id) => registry.get(id), enum_sources: {} }).compiled;
const DEFAULT = compiled();
const NORMAL_TAB = 3;
const PRIVATE_TAB = 4;

type Gate = { open: () => void; fail: () => void; promise: Promise<void> };
const gate = (): Gate => {
  let open = () => {};
  let fail = () => {};
  const promise = new Promise<void>((resolve, reject) => ((open = resolve), (fail = () => reject(new Error("the run failed")))));
  return { open, fail, promise };
};
const turns_done = () => new Promise((resolve) => setTimeout(resolve, 5));

function world({ keymap = DEFAULT, wait_ms = 1000, replaying = false } = {}) {
  const clock = { now: 0 };
  const values = new Map<string, unknown>();
  const session = {
    get: async (key: string) => (values.has(key) ? { [key]: structuredClone(values.get(key)) } : {}),
    set: async (items: Record<string, unknown>) => void Object.entries(items).forEach(([key, value]) => values.set(key, structuredClone(value))),
    remove: async (key: string) => void values.delete(key),
  } as never;
  const recorder = create_macro_recorder({ session: () => session, tell_tabs: async () => {}, get_command: (id) => registry.get(id), is_replaying: () => replaying });
  const tabs: Record<number, { url: string; incognito: boolean }> = { [NORMAL_TAB]: { url: "about:preferences", incognito: false }, [PRIVATE_TAB]: { url: "about:preferences", incognito: true } };
  const step = create_macro_step({
    read_keymap: async () => keymap,
    check_args: real_check,
    read_tab: async (tab_id) => tabs[tab_id],
    recording_in: async (is_private) => (await recorder.register_of(is_private)) !== undefined,
    published_address_trees: async () => address_trees_of_keymap(keymap, LOCKED, real_check, undefined, true),
    record: (steps, is_private) => recorder.record_page(steps, { ok: true }, { is_private }),
    now: () => clock.now,
  });
  const turns = create_module_turns(wait_ms);
  // A router run of one step that waits on `until`, then records the way the router does, and settles as the module's `run` handler does.
  const run = turns.runs(async (args) => {
    const { id, until } = args as unknown as { id: string; until?: Promise<void> };
    try {
      await until;
    } catch (error) {
      await recorder.record([{ id }], { ok: false, message: "failed", failed_step: 0 }, { is_private: false });
      throw error;
    }
    await recorder.record([{ id }], { ok: true }, { is_private: false });
  });
  const stop_run = turns.runs(() => recorder.stop(false));
  const native = turns.steps(step);
  const steps_of = async (is_private = false) => (await recorder.stop(is_private)).steps;
  return { recorder, run, stop_run, native, steps_of, tabs, clock };
}

test("a native key is recorded from the keymap, with its count, into the recording of the tab's privacy", async () => {
  const { recorder, native, steps_of } = world();
  await recorder.start("a", false);
  await recorder.start("b", true);
  await native({ keys: "J", count: 3, tab_id: NORMAL_TAB });
  await native({ keys: "j", count: 0, tab_id: PRIVATE_TAB });
  assert.deepEqual((await steps_of(false)).map((kept) => [kept.id, kept.count]), [["tab.next", 3]]);
  assert.deepEqual((await steps_of(true)).map((kept) => kept.id), ["scroll.lines"]);
});

test("a step is dropped with no recording, for a forward key, a gone tab, a register, and keys or a count out of shape", async () => {
  const { recorder, native, steps_of } = world();
  await native({ keys: "J", count: 0, tab_id: NORMAL_TAB });
  await recorder.start("a", false);
  for (const args of [
    { keys: "x x", count: 0, tab_id: NORMAL_TAB },
    { keys: "g t", count: 0, tab_id: NORMAL_TAB },
    { keys: "J", count: 0, tab_id: 99 },
    { keys: '" a J', count: 0, tab_id: NORMAL_TAB },
    { keys: "J  J", count: 0, tab_id: NORMAL_TAB },
    { keys: "J", count: -1, tab_id: NORMAL_TAB },
    { keys: "J", count: 1.5, tab_id: NORMAL_TAB },
    { keys: Array(9).fill("g").join(" "), count: 0, tab_id: NORMAL_TAB },
    { keys: "zz zz", count: 0, tab_id: NORMAL_TAB },
  ]) await native(args);
  assert.deepEqual(await steps_of(), []);
});

test("a mark key records the letter typed, and a letter that names no mark records nothing", async () => {
  const { recorder, native, steps_of } = world();
  await recorder.start("a", false);
  await native({ keys: "m b", count: 0, tab_id: NORMAL_TAB });
  await native({ keys: "m -", count: 0, tab_id: NORMAL_TAB });
  assert.deepEqual((await steps_of()).map((kept) => [kept.id, kept.args?.["key"]]), [["mark.add", "b"]]);
});

test("a replay's own module keys record nothing", async () => {
  const { recorder, native, steps_of } = world({ replaying: true });
  await recorder.start("a", false);
  await native({ keys: "J", count: 0, tab_id: NORMAL_TAB });
  assert.deepEqual(await steps_of(), []);
});

test("a run that ends after the native step arrives is still recorded first: gt then J", async () => {
  const { recorder, run, native, steps_of } = world();
  await recorder.start("a", false);
  const slow = gate();
  const running = run({ id: "tab.goto", until: slow.promise } as never);
  const stepped = native({ keys: "J", count: 0, tab_id: NORMAL_TAB });
  await turns_done();
  slow.open();
  await Promise.all([running, stepped]);
  assert.deepEqual((await steps_of()).map((kept) => kept.id), ["tab.goto", "tab.next"]);
});

test("a step with no run pending records at once, and a run after it waits for it", async () => {
  const { recorder, run, native, steps_of } = world();
  await recorder.start("a", false);
  const stepped = native({ keys: "J", count: 0, tab_id: NORMAL_TAB });
  const running = run({ id: "tab.goto" } as never);
  await Promise.all([stepped, running]);
  assert.deepEqual((await steps_of()).map((kept) => kept.id), ["tab.next", "tab.goto"]);
});

test("a run that fails, or settles as cancelled, still lets the step after it record, after it", async () => {
  const { recorder, run, native, steps_of } = world();
  await recorder.start("a", false);
  const failing = gate();
  const failed = run({ id: "page.back", until: failing.promise } as never);
  const stepped = native({ keys: "J", count: 0, tab_id: NORMAL_TAB });
  await turns_done();
  failing.fail();
  await assert.rejects(failed);
  await stepped;
  const cancelled = run({ id: "tab.goto" } as never);
  const after_cancel = native({ keys: "K", count: 0, tab_id: NORMAL_TAB });
  await Promise.all([cancelled, after_cancel]);
  assert.deepEqual((await steps_of()).map((kept) => kept.id), ["page.back", "tab.next", "tab.goto", "tab.prev"]);
});

test("a stop while a run is pending drops the step that waits on the run", async () => {
  const { recorder, run, native } = world();
  await recorder.start("a", false);
  const slow = gate();
  const running = run({ id: "tab.goto", until: slow.promise } as never);
  const stepped = native({ keys: "J", count: 0, tab_id: NORMAL_TAB });
  await turns_done();
  const stopped = await recorder.stop(false);
  slow.open();
  await Promise.all([running, stepped]);
  assert.deepEqual(stopped.steps, []);
  assert.equal(await recorder.register_of(false), undefined, "no step started a new recording");
});

test("J then the stop key: the stop's run waits for the step, so the macro holds J", async () => {
  const { recorder, native, stop_run } = world();
  await recorder.start("a", false);
  const stepped = native({ keys: "J", count: 0, tab_id: NORMAL_TAB });
  const [, stopped] = await Promise.all([stepped, stop_run({})]);
  assert.deepEqual(stopped.steps.map((kept) => kept.id), ["tab.next"]);
});

test("a run that never settles holds a step only for the wait, then the step records", async () => {
  const { recorder, run, native, steps_of } = world({ wait_ms: 20 });
  await recorder.start("a", false);
  void run({ id: "tab.goto", until: new Promise<void>(() => {}) } as never);
  await native({ keys: "J", count: 0, tab_id: NORMAL_TAB });
  assert.deepEqual((await steps_of()).map((kept) => kept.id), ["tab.next"]);
});

test("a site bind on the page's about: address decides what the key records", async () => {
  const site = compiled({ ...empty_config(), settings: { site_rules: [{ site: "about:preferences", bind: { J: { id: "tab.prev" } } }] } as never });
  const { recorder, native, steps_of } = world({ keymap: site });
  await recorder.start("a", false);
  await native({ keys: "J", count: 0, tab_id: NORMAL_TAB });
  assert.deepEqual((await steps_of()).map((kept) => kept.id), ["tab.prev"]);
});

test("the extension takes at most 20 steps a second, whatever the module sends", async () => {
  const { recorder, native, steps_of, clock } = world();
  await recorder.start("a", false);
  for (let index = 0; index < 25; index++) await native({ keys: "j", count: 0, tab_id: NORMAL_TAB });
  clock.now = 1000;
  await native({ keys: "J", count: 0, tab_id: NORMAL_TAB });
  const steps = await steps_of();
  assert.equal(steps.length, 21);
  assert.equal(steps.at(-1)?.id, "tab.next", "a new second takes steps again");
});
