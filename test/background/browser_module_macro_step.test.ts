import assert from "node:assert/strict";
import { test } from "node:test";
import "../../src/background/command_modules.ts";
import { create_macro_steps, create_module_turns } from "../../src/background/browser_module_macro_step.ts";
import { create_macro_recorder } from "../../src/background/macro_recorder.ts";
import { compile_config } from "../../src/background/compile.ts";
import { DEFAULT_SITE_ROWS } from "../../src/background/default_site_rows.ts";
import { address_trees_of_keymap, locked_page_command_ids } from "../../src/shared/browser_module_scope.ts";
import { empty_config } from "../../src/shared/config/config_load.ts";
import { DEFAULT_KEYMAP } from "../../src/shared/keys/default_keymap.ts";
import type { ModuleHello } from "../../src/shared/browser_module_protocol.ts";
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

function world({ keymap = DEFAULT, wait_ms = 1000, replaying = false, hello = undefined as ModuleHello | undefined } = {}) {
  const clock = { now: 0 };
  const values = new Map<string, unknown>();
  const session = {
    get: async (key: string) => (values.has(key) ? { [key]: structuredClone(values.get(key)) } : {}),
    set: async (items: Record<string, unknown>) => void Object.entries(items).forEach(([key, value]) => values.set(key, structuredClone(value))),
    remove: async (key: string) => void values.delete(key),
  } as never;
  const recorder = create_macro_recorder({ session: () => session, tell_tabs: async () => {}, get_command: (id) => registry.get(id), is_replaying: () => replaying });
  const tabs: Record<number, { url: string; incognito: boolean }> = { [NORMAL_TAB]: { url: "about:preferences", incognito: false }, [PRIVATE_TAB]: { url: "about:preferences", incognito: true } };
  const steps = create_macro_steps({
    read_keymap: async () => keymap,
    read_hello: async () => hello,
    check_args: real_check,
    read_tab: async (tab_id) => tabs[tab_id],
    recording_in: async (is_private) => (await recorder.register_of(is_private)) !== undefined,
    published_address_trees: async () => address_trees_of_keymap(keymap, LOCKED, real_check, undefined, true),
    record: (steps, tab) => recorder.record_page(steps, { ok: true }, { is_private: tab.incognito, from_addon: false }),
    now: () => clock.now,
  });
  const turns = create_module_turns(wait_ms);
  // A router run of one step that waits on `until`, then records the way the router does, and settles as the module's `run` handler does.
  const run = turns.runs(async (args) => {
    const { id, until } = args as unknown as { id: string; until?: Promise<void> };
    try {
      await until;
    } catch (error) {
      await recorder.record([{ id }], { ok: false, message: "failed", failed_step: 0 }, { is_private: false, from_addon: false });
      throw error;
    }
    await recorder.record([{ id }], { ok: true }, { is_private: false, from_addon: false });
  });
  const stop_run = turns.runs(() => recorder.stop(false));
  const native = turns.steps(steps.step);
  const in_mode = turns.steps(steps.mode_step);
  const steps_of = async (is_private = false) => (await recorder.stop(is_private)).steps;
  return { recorder, run, stop_run, native, in_mode, steps_of, tabs, clock };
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

test("a window key of a module that takes them records its pane move, and neither a count, another chord nor a module without them records one", async () => {
  const hello = { v: 1, module_version: "1.0.0", p: 1 };
  const taking = world({ hello });
  await taking.recorder.start("a", false);
  await taking.native({ keys: "<A-h>", count: 0, tab_id: NORMAL_TAB });
  await taking.native({ keys: "<A-h>", count: 2, tab_id: NORMAL_TAB });
  await taking.native({ keys: "<A-o>", count: 0, tab_id: NORMAL_TAB });
  await taking.native({ keys: "<A-h> <A-h>", count: 0, tab_id: NORMAL_TAB });
  assert.deepEqual((await taking.steps_of()).map((kept) => [kept.id, kept.args, kept.count]), [["pane.focus_side", { direction: "left" }, undefined]]);
  const older = world();
  await older.recorder.start("a", false);
  await older.native({ keys: "<A-h>", count: 0, tab_id: NORMAL_TAB });
  assert.deepEqual(await older.steps_of(), []);
});

test("a chord bound in both tables records the window key for a module that takes it, and the normal key for an older one", async () => {
  const keymap = compiled({ ...empty_config(), keymap: { normal: { "<A-j>": { id: "scroll.lines", args: { count: 10 } } }, window: { "<A-j>": { id: "pane.focus_side", args: { direction: "down" } } } } });
  for (const [hello, id] of [[{ v: 1, module_version: "1.0.0", p: 1 }, "pane.focus_side"], [undefined, "scroll.lines"]] as const) {
    const { recorder, native, steps_of } = world({ keymap, hello });
    await recorder.start("a", false);
    await native({ keys: "<A-j>", count: 0, tab_id: NORMAL_TAB });
    assert.deepEqual((await steps_of()).map((kept) => kept.id), [id]);
  }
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

// ---- The keys of the module's own modes (`macro.mode_step`).

const media = (keys: string, count = 0, tab_id = NORMAL_TAB) => ({ mode: "media", keys, count, tab_id });
const kept_of = (steps: readonly { id: string; args?: Record<string, unknown>; count?: number }[]) => steps.map(({ id, args, count }) => [id, args?.["action"] ?? null, args?.["value"] ?? null, count ?? null]);

test("a media mode key records the leaf of the keymap's media mode with its count, and Escape records the mode's own leave", async () => {
  const { recorder, in_mode, steps_of } = world();
  await recorder.start("a", false);
  await in_mode(media("l", 3));
  await in_mode(media("m"));
  await in_mode(media("a p"));
  await in_mode(media("<Escape>"));
  assert.deepEqual(kept_of(await steps_of()), [
    ["media.act", "seek", "up", 3],
    ["media.act", "mute", null, null],
    ["media.act", "play_pause", null, null],
    ["mode.escape", null, null, null],
  ]);
});

test("a remap in the keymap's media mode decides what the key records, never the message", async () => {
  const remapped = compiled({ ...empty_config(), keymap: { media: { l: { id: "media.act", args: { action: "mute" } } } } } as never);
  const { recorder, in_mode, steps_of } = world({ keymap: remapped });
  await recorder.start("a", false);
  await in_mode(media("l"));
  assert.deepEqual(kept_of(await steps_of()), [["media.act", "mute", null, null]]);
});

test("a mode key is dropped unless its keys are a row of the table the extension sends for that mode", async () => {
  const unbound = compiled({ ...empty_config(), keymap: { media: { "<Escape>": null } } } as never);
  const { recorder, in_mode, steps_of } = world({ keymap: unbound });
  await recorder.start("a", false);
  for (const args of [
    media("?"),
    media("z z"),
    media("j j"),
    media("<Escape>"),
    media("l", -1),
    media("l", 1_000_000),
    media("l  l"),
    media(Array(9).fill("a").join(" ")),
    media("l", 0, 99),
    { mode: "caret", keys: "y", count: 0, tab_id: NORMAL_TAB },
    { mode: "visual", keys: "f", count: 0, tab_id: NORMAL_TAB },
    { mode: "visual", keys: "f x y", count: 0, tab_id: NORMAL_TAB },
    { mode: "visual", keys: "f <Enter>", count: 0, tab_id: NORMAL_TAB },
    { mode: "visual", keys: "f ", count: 0, tab_id: NORMAL_TAB },
    { mode: "visual", keys: "f live", count: 0, tab_id: NORMAL_TAB },
    { mode: "item", keys: "q q", count: 0, tab_id: NORMAL_TAB },
  ]) await in_mode(args);
  assert.deepEqual(await steps_of(), [], "the which-key row, keys of no row, an unbound Escape, bad shapes, a gone tab and a caret key that is no row of its mode, a find with no character or a key that is none record nothing");
});

const caret_mode = (mode: string, keys: string, count = 0) => ({ mode, keys, count, tab_id: NORMAL_TAB });
const kept_caret = (steps: readonly { id: string; args?: Record<string, unknown>; count?: number }[]) => steps.map(({ id, args, count }) => [id, args?.["unit"] ?? args?.["action"] ?? args?.["mode"] ?? null, count ?? null]);

test("caret, visual and line visual keys record the leaf of their own mode, and Escape records the mode's leave", async () => {
  const { recorder, in_mode, steps_of } = world();
  await recorder.start("a", false);
  await in_mode(caret_mode("caret", "l", 3));
  await in_mode(caret_mode("caret", "v"));
  await in_mode(caret_mode("visual", "w"));
  await in_mode(caret_mode("visual", "y"));
  await in_mode(caret_mode("caret", "V"));
  await in_mode(caret_mode("visual_line", "j", 2));
  await in_mode(caret_mode("visual_line", "<Escape>"));
  assert.deepEqual(kept_caret(await steps_of()), [
    ["caret.move", "char", 3],
    ["mode.set", "visual", null],
    ["caret.move", "word", null],
    ["visual.act", "yank", null],
    ["mode.set", "visual_line", null],
    ["caret.move", "line", 2],
    ["mode.escape", null, null],
  ]);
});

test("a find records the find with its character and count, Space as a space, and ; and , as the repeat", async () => {
  const { recorder, in_mode, steps_of } = world();
  await recorder.start("a", false);
  await in_mode(caret_mode("caret", "f x", 3));
  await in_mode(caret_mode("visual", "T <Space>"));
  await in_mode(caret_mode("visual_line", "t é"));
  await in_mode(caret_mode("caret", ";"));
  await in_mode(caret_mode("caret", ",", 2));
  const kept = (await steps_of()).map(({ id, args, count }) => [id, args?.["char"] ?? args?.["unit"], args?.["direction"] ?? null, args?.["till"] ?? null, count ?? null]);
  assert.deepEqual(kept, [
    ["caret.find", "x", null, null, 3],
    ["caret.find", " ", "back", true, null],
    ["caret.find", "é", null, true, null],
    ["caret.move", "find_repeat", "forward", null, null],
    ["caret.move", "find_repeat", "back", null, 2],
  ]);
});

test("a text object records its leaf, a and i as the prefixes of its two keys", async () => {
  const { recorder, in_mode, steps_of } = world();
  await recorder.start("a", false);
  await in_mode(caret_mode("visual", "i w"));
  await in_mode(caret_mode("visual_line", "a s", 2));
  const kept = (await steps_of()).map(({ id, args, count }) => [id, args?.["object"], args?.["scope"] ?? null, count ?? null]);
  assert.deepEqual(kept, [
    ["visual.object", "word", "inner", null],
    ["visual.object", "sentence", "around", 2],
  ]);
});

test("an Escape bound to another mode records nothing, as the module leaves to normal", async () => {
  const remapped = compiled({ ...empty_config(), keymap: { caret: { "<Escape>": { id: "mode.set", args: { mode: "visual" } } } } } as never);
  const { recorder, in_mode, steps_of } = world({ keymap: remapped });
  await recorder.start("a", false);
  await in_mode(caret_mode("caret", "<Escape>"));
  assert.deepEqual(await steps_of(), []);
});

test("a key only another caret mode binds records nothing: y in caret mode, v in visual mode", async () => {
  const { recorder, in_mode, steps_of } = world();
  await recorder.start("a", false);
  await in_mode(caret_mode("caret", "y"));
  await in_mode(caret_mode("caret", "o"));
  assert.deepEqual(await steps_of(), []);
});

test("a mode key goes to the recording of its tab's privacy only, and records nothing with no recording or during a replay", async () => {
  const { recorder, in_mode, steps_of } = world();
  await in_mode(media("m"));
  await recorder.start("b", true);
  await in_mode(media("m"));
  await in_mode(media("l", 0, PRIVATE_TAB));
  assert.deepEqual(kept_of(await steps_of(true)), [["media.act", "seek", "up", null]]);
  const replaying = world({ replaying: true });
  await replaying.recorder.start("a", false);
  await replaying.in_mode(media("m"));
  assert.deepEqual(await replaying.steps_of(), []);
});

test("a mode key waits for a run that arrived before it, and shares the native keys' 20 a second", async () => {
  const { recorder, run, in_mode, native, steps_of, clock } = world();
  await recorder.start("a", false);
  const slow = gate();
  const running = run({ id: "tab.goto", until: slow.promise } as never);
  const stepped = in_mode(media("m"));
  await turns_done();
  slow.open();
  await Promise.all([running, stepped]);
  for (let index = 0; index < 19; index++) await native({ keys: "j", count: 0, tab_id: NORMAL_TAB });
  await in_mode(media("l"));
  clock.now = 1000;
  await in_mode(media("l"));
  const steps = await steps_of();
  assert.deepEqual([steps[0]?.id, steps[1]?.id, steps.length], ["tab.goto", "media.act", 22]);
  assert.equal(steps.filter((kept) => kept.id === "media.act").length, 2, "the 21st step of the second is dropped");
});

test("a parent's key that the media mode takes with a leave step records the key's own step, as the module ran it", async () => {
  const media_parent = DEFAULT.mode_parents!.media!;
  const leave_step = { ...DEFAULT.mode_parents!.item_visual!.leave!, invocation: { id: "mode.set", args: { mode: "normal" } } };
  const leaving: CompiledKeymap = { ...DEFAULT, mode_parents: { ...DEFAULT.mode_parents, media: { ...media_parent, leave: leave_step } } };
  const { recorder, in_mode, steps_of } = world({ keymap: leaving });
  await recorder.start("a", false);
  await in_mode(media("a p"));
  assert.deepEqual(kept_of(await steps_of()), [["media.act", "play_pause", null, null]]);
});
