// A macro replayed on a locked page: the steps that need page code go to the browser module as `macro.replay_step`, by the keys of the page's own keymap, and the rest go to the router, in the macro's order.
import assert from "node:assert/strict";
import { test } from "node:test";
import "../../src/background/command_modules.ts";
import { macro_mode_rows, macro_rows_of } from "../../src/background/browser_module_macro_modes.ts";
import { create_module_replay_step, MODE_REPLAY_STEP_KIND, mode_keys_of, native_keys_of, REPLAY_STEP_ANSWER_MS, REPLAY_STEP_KIND } from "../../src/background/browser_module_macro_replay.ts";
import type { ModuleReplayDeps } from "../../src/background/browser_module_macro_replay.ts";
import { MODULE_ANSWER_MS, NEEDS_MODULE } from "../../src/background/browser_module_call.ts";
import type { CallResult } from "../../src/background/browser_module_call.ts";
import { create_macro_steps } from "../../src/background/browser_module_macro_step.ts";
import { create_macro_recorder } from "../../src/background/macro_recorder.ts";
import { create_macro_replay } from "../../src/background/macro_replay.ts";
import type { MacroReplayDeps, ReplayStart, StepPlace } from "../../src/background/macro_replay.ts";
import type { PageReady, PageWatch } from "../../src/background/page_ready.ts";
import { compile_config } from "../../src/background/compile.ts";
import { DEFAULT_SITE_ROWS } from "../../src/background/default_site_rows.ts";
import { HELLO_FEATURE_BITS, MODE_REPLAY_NOT_HERE, notice_refusal } from "../../src/shared/browser_module_protocol.ts";
import type { ModuleArgs, ModuleHello } from "../../src/shared/browser_module_protocol.ts";
import { address_trees_of_keymap, counted_steps, locked_page_command_ids, native_allowed_by, without_list_guard } from "../../src/shared/browser_module_scope.ts";
import { empty_config } from "../../src/shared/config/config_load.ts";
import type { BoundInvocation } from "../../src/shared/invocation.ts";
import { DEFAULT_KEYMAP } from "../../src/shared/keys/default_keymap.ts";
import type { RunResponse } from "../../src/shared/messages/content.ts";
import type { CompiledKeymap, TreeBranch, TreeNode } from "../../src/shared/prefix_tree.ts";
import { registry } from "../../src/shared/registry/builtin.ts";
import { check_args } from "../../src/shared/registry/check_args.ts";
import { check_play_step } from "../../src/commands/macro.ts";

const LOCKED = locked_page_command_ids(registry.list());
const real_check = (id: string, args: Record<string, unknown> | undefined) => {
  const command = registry.get(id);
  const checked = command && check_args(command, args);
  return checked?.ok ? checked.args : undefined;
};
const compiled = (config: ReturnType<typeof empty_config> = empty_config()): CompiledKeymap => compile_config({ config, default_keymap: DEFAULT_KEYMAP, default_site_rows: DEFAULT_SITE_ROWS, get_command: (id) => registry.get(id), enum_sources: {} }).compiled;
const DEFAULT = compiled();
const LOCKED_TAB = 3;
const WEB_TAB = 4;
const REPLAY_HELLO: ModuleHello = { v: 1, module_version: "1.0.0", b: (1 << HELLO_FEATURE_BITS.macro_replay).toString(16) };

// The step a key records, as the recorder stores it: the leaf's own steps with the count.
function step_of(keys: string[], count?: number): BoundInvocation {
  let node: TreeNode | undefined = DEFAULT.modes.normal;
  for (const key of keys) node = node?.kind === "branch" ? node.children[key] : undefined;
  assert.ok(node?.kind === "leaf", `${keys.join("")} is a leaf`);
  const [step] = counted_steps(without_list_guard(node).steps, count);
  return { id: step!.id, ...(step!.args && { args: step!.args }), ...(step!.count !== undefined && { count: step!.count }) };
}
const SCROLL = step_of(["j"]);
const MARK_B = { id: "mark.add", args: { key: "b" } };
const NEXT_TAB = step_of(["J"]);

function module_world({ keymap = DEFAULT, hello = REPLAY_HELLO as ModuleHello | undefined, answer = (): CallResult => ({ ok: true }), mode_tables = undefined as ModuleReplayDeps["mode_tables"] } = {}) {
  const calls: ModuleArgs[] = [];
  const kinds: string[] = [];
  const waits: number[] = [];
  const refusals: string[] = [];
  const pages = new Map<number, { url: string; incognito: boolean; script: boolean }>([
    [LOCKED_TAB, { url: "about:preferences", incognito: false, script: false }],
    [WEB_TAB, { url: "https://example.com/", incognito: false, script: true }],
  ]);
  const deps: ModuleReplayDeps = {
    read_hello: async () => hello,
    get_command: (id) => registry.get(id),
    is_disabled: async () => false,
    has_content_script: async (tab_id) => pages.get(tab_id)?.script === true,
    read_tab: async (tab_id) => pages.get(tab_id),
    read_keymap: async () => keymap,
    published_address_trees: async () => address_trees_of_keymap(keymap, LOCKED, real_check),
    check_args: real_check,
    ...(mode_tables && { mode_tables }),
    call: async (kind, args, answer_ms) => {
      assert.ok(kind === REPLAY_STEP_KIND || kind === MODE_REPLAY_STEP_KIND, kind);
      kinds.push(kind);
      calls.push(args);
      waits.push(answer_ms);
      return answer();
    },
    show_refusal: async (_tab_id, refusal) => void refusals.push(refusal.message),
  };
  const place = (tab_id: number | undefined = LOCKED_TAB, step_number = 1): StepPlace => ({ tab_id, frame_id: 0, mode: "normal", step_number });
  return { run: create_module_replay_step(deps), calls, kinds, waits, refusals, pages, place };
}

test("a native step on a locked page goes to the module by its keys and count, never by its command", async () => {
  const { run, calls, place } = module_world();
  assert.deepEqual(await run(SCROLL, place()), { ok: true });
  assert.deepEqual(await run(step_of(["j"], 5), place()), { ok: true });
  assert.deepEqual(await run(MARK_B, place()), { ok: true });
  assert.deepEqual(calls, [
    { tab_id: LOCKED_TAB, keys: "j", count: 0 },
    { tab_id: LOCKED_TAB, keys: "j", count: 5 },
    { tab_id: LOCKED_TAB, keys: "m b", count: 0 },
  ]);
});

test("the router keeps a background step, a page with page code, an older module and a step no native key runs", async () => {
  const { run, calls, place } = module_world();
  assert.equal(await run(NEXT_TAB, place()), undefined, "tab.next runs in the background through the router");
  assert.equal(await run(SCROLL, place(WEB_TAB)), undefined, "the content script runs it");
  assert.equal(await run(SCROLL, { ...place(), tab_id: undefined }), undefined);
  assert.equal(await run({ id: "hint.run", args: { action: "here" } }, place()), undefined, "hints are no native key");
  assert.equal(await run({ id: "mark.add", args: { key: "-" } }, place()), undefined, "no mark has that name");
  assert.deepEqual(calls, []);
  const older = module_world({ hello: { v: 1, module_version: "1.0.0" } });
  assert.equal(await older.run(SCROLL, older.place()), undefined, "an older module keeps the needs-a-page stop");
  assert.deepEqual(older.calls, []);
});

test("a module refusal stops the replay with its text, an unanswered call is not run again, and no module hands back to the router", async () => {
  const refused = module_world({ answer: () => ({ ok: false, error: "The tab is gone" }) });
  assert.deepEqual(await refused.run(SCROLL, refused.place(LOCKED_TAB, 4)), { ok: false, refusal: { id: SCROLL.id, message: "The tab is gone" } });
  assert.deepEqual(refused.refusals, ["The tab is gone"], "the module's text as it is, as the router shows a step's own refusal");
  const unanswered = module_world({ answer: () => ({ ok: false, error: NEEDS_MODULE, unanswered: true }) });
  assert.equal((await unanswered.run(SCROLL, unanswered.place(LOCKED_TAB, 2)))?.ok, false);
  assert.deepEqual(unanswered.refusals, ["Macro stopped at step 2: the browser module did not answer"]);
  const gone = module_world({ answer: () => ({ ok: false, error: NEEDS_MODULE }) });
  assert.equal(await gone.run(SCROLL, gone.place()), undefined);
  assert.deepEqual(gone.refusals, []);
});

test("the call waits past the module's own worst case for a step: two frame waits and the extension's answer", async () => {
  const { run, waits, place } = module_world();
  await run(MARK_B, place());
  assert.deepEqual(waits, [REPLAY_STEP_ANSWER_MS]);
  assert.ok(REPLAY_STEP_ANSWER_MS > 2 * 3000 + MODULE_ANSWER_MS);
});

test("an unanswered step whose tab navigated is done, as on the router path, and one whose tab stayed stops the replay", async () => {
  const navigated = module_world({ answer: () => ({ ok: false, error: NEEDS_MODULE, unanswered: true }) });
  assert.deepEqual(await navigated.run(SCROLL, navigated.place(), async () => true), { ok: true });
  assert.deepEqual(navigated.refusals, []);
  const stayed = module_world({ answer: () => ({ ok: false, error: NEEDS_MODULE, unanswered: true }) });
  assert.equal((await stayed.run(SCROLL, stayed.place(LOCKED_TAB, 3), async () => false))?.ok, false);
  assert.deepEqual(stayed.refusals, ["Macro stopped at step 3: the browser module did not answer"]);
});

test("the keys come from the page's own site rules", async () => {
  const site = compiled({ ...empty_config(), settings: { site_rules: [{ site: "about:preferences", bind: { j: { id: "tab.prev" }, "<C-n>": SCROLL } }] } as never });
  const { run, calls, place, pages } = module_world({ keymap: site });
  await run(SCROLL, place());
  pages.set(LOCKED_TAB, { url: "about:addons", incognito: false, script: false });
  await run(SCROLL, place());
  assert.deepEqual(calls.map((call) => call["keys"]), ["<C-n>", "j"]);
});

test("a mark step never resolves to a binding of its own at the mark's letter", () => {
  // A capture branch with a key of its own beside the capture key, as a site bind can graft one.
  const keymap = structuredClone(DEFAULT);
  const marks = (keymap.modes.normal as TreeBranch).children["m"] as TreeBranch;
  marks.children["t"] = { kind: "leaf", steps: [{ invocation: { id: "scroll.to", args: { percent: 0, axis: "y" } }, runs_in: "content", count_rule: "ignore" }] };
  const allowed = native_allowed_by(undefined);
  assert.equal(native_keys_of(keymap, { id: "mark.add", args: { key: "t" } }, real_check, allowed), undefined, "m t would run mt");
  assert.deepEqual(native_keys_of(keymap, { id: "mark.add", args: { key: "u" } }, real_check, allowed), ["m", "u"]);
});

test("native_keys_of takes the shortest path and checks the args with their defaults filled", () => {
  const allowed = native_allowed_by(undefined);
  assert.deepEqual(native_keys_of(DEFAULT, SCROLL, real_check, allowed), ["j"]);
  assert.equal(native_keys_of(DEFAULT, { id: SCROLL.id, args: { ...SCROLL.args, count: 77 } }, real_check, allowed), undefined, "no key scrolls 77 lines");
  assert.deepEqual(native_keys_of(DEFAULT, { id: "mark.jump", args: { key: "b" } }, real_check, allowed)?.at(-1), "b");
});

type Watch = PageWatch & { navigate: () => void; answer: (ready: PageReady) => void };

// A replay whose router runs background steps and fails page steps on a locked tab, as it does with no page code, and whose module runs the rest when `module_open` lets each call go.
function replay_world(macro: BoundInvocation[]) {
  const log: string[] = [];
  let active: number | undefined = LOCKED_TAB;
  const watches: Watch[] = [];
  const pending: Array<(result: CallResult) => void> = [];
  const auto = { answer: true };
  const module = module_world();
  const values = new Map<string, unknown>();
  const session = {
    get: async (key: string) => (values.has(key) ? { [key]: structuredClone(values.get(key)) } : {}),
    set: async (items: Record<string, unknown>) => void Object.entries(items).forEach(([key, value]) => values.set(key, structuredClone(value))),
    remove: async (key: string) => void values.delete(key),
  } as never;
  let replay!: ReturnType<typeof create_macro_replay>;
  const recorder = create_macro_recorder({ session: () => session, tell_tabs: async () => {}, get_command: (id) => registry.get(id), is_replaying: () => replay.is_playing() });
  // The module's push for a key it ran, as a module before `macro_replay` would send for a replayed key.
  const push = create_macro_steps({
    read_keymap: async () => DEFAULT,
    read_hello: async () => REPLAY_HELLO,
    check_args: real_check,
    read_tab: async () => ({ url: "about:preferences", incognito: false }),
    recording_in: async (is_private) => (await recorder.register_of(is_private)) !== undefined,
    published_address_trees: async () => [],
    record: (steps, tab) => recorder.record_page(steps, { ok: true }, { is_private: tab.incognito, from_addon: false }),
    now: () => 0,
  }).step;
  const run_module = create_module_replay_step({
    read_hello: async () => REPLAY_HELLO,
    get_command: (id) => registry.get(id),
    is_disabled: async () => false,
    has_content_script: async () => false,
    read_tab: async () => ({ url: "about:preferences", incognito: false }),
    read_keymap: async () => DEFAULT,
    published_address_trees: async () => [],
    check_args: real_check,
    call: async (_kind, args) => {
      log.push(`module ${args["keys"]} ${args["count"]} in ${args["tab_id"]}`);
      await push({ keys: args["keys"] as string, count: args["count"] as number, tab_id: args["tab_id"] as number });
      return auto.answer ? { ok: true } : new Promise<CallResult>((resolve) => pending.push(resolve));
    },
    show_refusal: async (tab_id, refusal) => void log.push(`refuse ${tab_id} ${refusal.message}`),
  });
  const router = async (step: BoundInvocation, place: StepPlace): Promise<RunResponse> => {
    if (registry.get(step.id)?.runs_in !== "background") {
      log.push(`router refuses ${step.id}`);
      return { ok: false, refusal: { id: step.id, message: "needs a page" } };
    }
    log.push(`router ${step.id} in ${place.tab_id}`);
    if (step.id === "tab.next") active = (active ?? 0) + 1;
    return { ok: true };
  };
  const deps: MacroReplayDeps = {
    read_macro: async (register) => (register === "a" ? { steps: macro, from_addon: false } : undefined),
    run_step: async (step, place) => (await run_module(step, place)) ?? router(step, place),
    active_tab_id: async () => active,
    is_loading: async () => false,
    watch: () => {
      let navigated = false;
      let answer!: (ready: PageReady) => void;
      const done = new Promise<PageReady>((resolve) => (answer = resolve));
      const watch: Watch = { navigated: () => navigated, done: () => (log.push("wait"), navigated ? done : Promise.resolve<PageReady>("no_script")), stop: () => answer("gone"), navigate: () => (navigated = true), answer: (ready) => answer(ready) };
      watches.push(watch);
      return watch;
    },
    hold_keys: async () => {},
    show_refusal: async (tab_id, message) => void log.push(`refuse ${tab_id} ${message}`),
    check_play: check_play_step,
    last_played: { read: async () => undefined, write: async () => {} },
    sleep: async () => void (await new Promise<void>((resolve) => setImmediate(resolve))),
    next_turn: () => new Promise<void>((resolve) => setImmediate(resolve)),
  };
  replay = create_macro_replay(deps);
  const start: ReplayStart = { register: "a", tab_id: LOCKED_TAB, frame_id: 0, mode: "normal", is_private: false };
  const settle = async () => {
    for (let turn = 0; turn < 40; turn++) await new Promise((resolve) => setImmediate(resolve));
  };
  return { replay, log, start, watches, pending, auto, recorder, push, settle, module, set_active: (tab_id: number | undefined) => (active = tab_id) };
}

test("a replay keeps the macro's order across router steps and module steps, each waiting for the one before", async () => {
  const { replay, log, start, auto, pending, settle } = replay_world([SCROLL, NEXT_TAB, MARK_B, SCROLL]);
  auto.answer = false;
  const played = replay.play(start);
  await settle();
  assert.deepEqual(log, [`module j 0 in ${LOCKED_TAB}`], "the router step waits for the module's answer");
  pending.shift()!({ ok: true });
  await settle();
  assert.deepEqual(log.slice(1), [`router tab.next in ${LOCKED_TAB}`, "wait", `module m b 0 in ${LOCKED_TAB + 1}`]);
  auto.answer = true;
  pending.shift()!({ ok: true });
  assert.equal(await played, true);
  assert.deepEqual(log.at(-1), `module j 0 in ${LOCKED_TAB + 1}`);
});

test("a mark jump answers before the tab switch after it runs, and its refusal stops the replay before that switch", async () => {
  const MARK_JUMP = { id: "mark.jump", args: { key: "z" } };
  const ordered = replay_world([MARK_JUMP, NEXT_TAB]);
  ordered.auto.answer = false;
  const played = ordered.replay.play(ordered.start);
  await ordered.settle();
  assert.deepEqual(ordered.log, [`module ' z 0 in ${LOCKED_TAB}`], "gt waits for the jump's answer");
  ordered.pending.shift()!({ ok: true });
  assert.equal(await played, true);
  assert.equal(ordered.log[1], `router tab.next in ${LOCKED_TAB}`);

  const unset = replay_world([MARK_JUMP, NEXT_TAB]);
  unset.auto.answer = false;
  const stopped = unset.replay.play(unset.start);
  await unset.settle();
  unset.pending.shift()!({ ok: false, error: "No mark z" });
  assert.equal(await stopped, false);
  assert.deepEqual(unset.log.slice(1), [`refuse ${LOCKED_TAB} No mark z`]);
});

test("Escape during a module step ends the replay once the step answers, and no later step runs", async () => {
  const { replay, log, start, auto, pending, settle } = replay_world([SCROLL, SCROLL, NEXT_TAB]);
  auto.answer = false;
  const played = replay.play(start);
  await settle();
  replay.stop();
  pending.shift()!({ ok: true });
  assert.equal(await played, false);
  assert.deepEqual(log, [`module j 0 in ${LOCKED_TAB}`]);
});

test("a tab closed during a module step stops the replay with no refusal, and a module that finds the tab gone stops it with one", async () => {
  const closed = replay_world([SCROLL, NEXT_TAB]);
  closed.auto.answer = false;
  const played = closed.replay.play(closed.start);
  await closed.settle();
  closed.set_active(undefined);
  closed.pending.shift()!({ ok: true });
  assert.equal(await played, false);
  assert.deepEqual(closed.log, [`module j 0 in ${LOCKED_TAB}`]);

  const gone = replay_world([SCROLL, NEXT_TAB]);
  gone.auto.answer = false;
  const stopped = gone.replay.play(gone.start);
  await gone.settle();
  gone.pending.shift()!({ ok: false, error: "The tab is gone" });
  assert.equal(await stopped, false);
  assert.deepEqual(gone.log.slice(1), [`refuse ${LOCKED_TAB} The tab is gone`]);
});

test("a navigation during a module step waits for the new page before the next step", async () => {
  const { replay, log, start, auto, pending, watches, settle } = replay_world([SCROLL, NEXT_TAB]);
  auto.answer = false;
  const played = replay.play(start);
  await settle();
  watches.at(-1)!.navigate();
  pending.shift()!({ ok: true });
  await settle();
  assert.deepEqual(log, [`module j 0 in ${LOCKED_TAB}`, "wait"], "the next step waits for the page");
  watches.at(-1)!.answer("no_script");
  assert.equal(await played, true);
  assert.deepEqual(log.slice(2, 3), [`router tab.next in ${LOCKED_TAB}`]);
});

test("a count on the play repeats the macro and a count on the step goes to the module", async () => {
  const { replay, log, start } = replay_world([step_of(["j"], 4)]);
  assert.equal(await replay.play({ ...start, count: 3 }), true);
  assert.deepEqual(log, Array(3).fill(`module j 4 in ${LOCKED_TAB}`));
});

test("a step the module ran during a replay is not recorded, though a recording runs", async () => {
  const { replay, start, recorder, push } = replay_world([SCROLL, MARK_B, NEXT_TAB]);
  await recorder.start("b", false);
  assert.equal(await replay.play(start), true);
  await push({ keys: "J", count: 0, tab_id: LOCKED_TAB });
  assert.deepEqual((await recorder.stop(false)).steps.map((step) => step.id), ["tab.next"], "only the key pushed after the replay records");
});

test("with no module step the page step stops at the router's refusal, as before", async () => {
  const world = replay_world([NEXT_TAB, { id: "hint.run", args: { action: "here" } }, NEXT_TAB]);
  assert.equal(await world.replay.play(world.start), false);
  assert.deepEqual(world.log.filter((line) => line !== "wait"), [`router tab.next in ${LOCKED_TAB}`, "router refuses hint.run"]);
});

test("Escape while a module step waits for its answer ends the replay at once, sends the step once and runs nothing after it", async () => {
  const { replay, log, start, auto, pending, settle } = replay_world([SCROLL, SCROLL]);
  auto.answer = false;
  const played = replay.play(start);
  await settle();
  replay.stop_from(LOCKED_TAB);
  assert.equal(await played, false, "the replay ends with no answer from the module");
  assert.equal(replay.reached_tabs(), undefined, "the module's hold clears with it");
  pending.shift()!({ ok: true });
  await settle();
  assert.deepEqual(log, [`module j 0 in ${LOCKED_TAB}`], "a late answer runs nothing, and the step went out once");
});

test("Escape that lands before the step is sent sends no step", async () => {
  const { run, calls, place } = module_world();
  assert.deepEqual(await run(SCROLL, { ...place(), is_stopped: () => true }), { ok: true, cancelled: true });
  assert.deepEqual(calls, []);
});

// ---- Steps of the module's own modes (`macro.mode_replay_step`).

const MODE_HELLO: ModuleHello = { v: 1, module_version: "1.0.0", b: ((1 << HELLO_FEATURE_BITS.macro_replay) | (1 << HELLO_FEATURE_BITS.macro_mode_keys)).toString(16) };
const MUTE: BoundInvocation = { id: "media.act", args: { action: "mute" } };
// Every media action has an `a` key, so a step only the mode runs needs the user to unbind that key. `a%` goes too, for the percent step.
const MEDIA_MODE_ONLY = compiled({ ...empty_config(), keymap: { normal: { am: null, "a%": null } } } as never);
const SEEK_UP = (count?: number): BoundInvocation => ({ id: "media.act", args: { action: "seek", value: "up" }, ...(count !== undefined && { count }) });
const LEAVE: BoundInvocation = { id: "mode.escape" };

test("a step no normal key runs goes to the module as the row of each mode that runs it, with its count", async () => {
  const { run, calls, kinds, place } = module_world({ keymap: MEDIA_MODE_ONLY, hello: MODE_HELLO });
  assert.deepEqual(await run(MUTE, place()), { ok: true });
  assert.deepEqual(await run(LEAVE, place()), { ok: true });
  assert.deepEqual(await run({ id: "media.act", args: { action: "seek", value: "percent" }, count: 40 }, place()), { ok: true });
  assert.deepEqual(kinds, [MODE_REPLAY_STEP_KIND, MODE_REPLAY_STEP_KIND, MODE_REPLAY_STEP_KIND]);
  assert.deepEqual(calls, [
    { tab_id: LOCKED_TAB, rows: "media:m", count: 0 },
    { tab_id: LOCKED_TAB, rows: "caret:<Escape>\nvisual:<Escape>\nvisual_line:<Escape>\nitem:<C-[>\nitem_visual:<C-[>\nmedia:<C-[>", count: 0 },
    { tab_id: LOCKED_TAB, rows: "media:%", count: 40 },
  ]);
});

test("a replayed mode count is capped at the typed maximum, and the media mode keeps its own", async () => {
  const { run, calls, place } = module_world({ hello: MODE_HELLO });
  assert.deepEqual(await run({ id: "caret.move", args: { unit: "char", direction: "forward" }, count: 999999 }, place()), { ok: true });
  assert.deepEqual(await run({ id: "media.act", args: { action: "seek", value: "up" }, count: 150 }, place()), { ok: true });
  assert.deepEqual(calls.map((call) => call["count"]), [99, 150]);
});

test("a step a normal key runs natively stays a normal step, the media keys included", async () => {
  const { run, calls, kinds, place } = module_world({ hello: MODE_HELLO });
  assert.deepEqual(await run(SEEK_UP(3), place()), { ok: true });
  assert.deepEqual(await run({ id: "media.act", args: { action: "enter" } }, place()), { ok: true });
  assert.deepEqual(await run({ id: "media.act", args: { action: "seek", value: "percent" }, count: 40 }, place()), { ok: true });
  assert.deepEqual(await run(MUTE, place()), { ok: true });
  assert.deepEqual(kinds, [REPLAY_STEP_KIND, REPLAY_STEP_KIND, REPLAY_STEP_KIND, REPLAY_STEP_KIND]);
  assert.deepEqual(calls, [
    { tab_id: LOCKED_TAB, keys: "a l", count: 3 },
    { tab_id: LOCKED_TAB, keys: "a a", count: 0 },
    { tab_id: LOCKED_TAB, keys: "a %", count: 40 },
    { tab_id: LOCKED_TAB, keys: "a m", count: 0 },
  ]);
});

test("the router keeps a mode step for a module without macro_mode_keys, a page with page code, a step no row runs and a module that replays no such mode", async () => {
  const older = module_world({ keymap: MEDIA_MODE_ONLY });
  assert.equal(await older.run(MUTE, older.place()), undefined, "an older module keeps the needs-a-page stop");
  assert.equal(await older.run({ id: "caret.move", args: { unit: "char", direction: "forward" } }, older.place()), undefined, "and for a caret key");
  assert.deepEqual(older.calls, []);
  const { run, calls, place } = module_world({ keymap: MEDIA_MODE_ONLY, hello: MODE_HELLO });
  assert.equal(await run(MUTE, place(WEB_TAB)), undefined, "the content script runs it");
  assert.equal(await run({ id: "media.act", args: { action: "quality", value: "1080" } }, place()), undefined, "no row picks a quality");
  assert.equal(await run({ id: "caret.move", args: { unit: "find", direction: "forward" } }, place()), undefined, "a move that waits for a following character is no row");
  assert.equal(await run({ id: "caret.find_char", args: { direction: "forward" } }, place()), undefined, "and neither is a command with no module op");
  assert.deepEqual(calls, []);
  const not_here = module_world({ keymap: MEDIA_MODE_ONLY, hello: MODE_HELLO, answer: () => ({ ok: false, error: MODE_REPLAY_NOT_HERE }) });
  assert.equal(await not_here.run(MUTE, not_here.place()), undefined, "a module whose media feature did not start hands the step back");
  assert.deepEqual(not_here.refusals, []);
});

test("a caret move goes to the module as the row of each caret mode that binds it", async () => {
  const { run, calls, place } = module_world({ hello: MODE_HELLO });
  assert.deepEqual(await run({ id: "caret.move", args: { unit: "char", direction: "forward" }, count: 2 }, place()), { ok: true });
  assert.deepEqual(await run({ id: "visual.act", args: { action: "yank" } }, place()), { ok: true });
  assert.deepEqual(calls, [
    { tab_id: LOCKED_TAB, rows: "caret:l\nvisual:l\nvisual_line:l", count: 2 },
    { tab_id: LOCKED_TAB, rows: "visual:y\nvisual_line:y", count: 0 },
  ]);
});

test("a find goes to the module as its key and its character, Space as <Space>, and ; as its own row", async () => {
  const { run, calls, place } = module_world({ hello: MODE_HELLO });
  assert.deepEqual(await run({ id: "caret.find", args: { char: "x" }, count: 3 }, place()), { ok: true });
  assert.deepEqual(await run({ id: "caret.find", args: { char: " ", till: true, direction: "back" } }, place()), { ok: true });
  assert.deepEqual(await run({ id: "caret.find", args: { char: "é" } }, place()), { ok: true });
  assert.deepEqual(await run({ id: "caret.move", args: { unit: "find_repeat", direction: "back" } }, place()), { ok: true });
  assert.deepEqual(calls, [
    { tab_id: LOCKED_TAB, rows: "caret:f x\nvisual:f x\nvisual_line:f x", count: 3 },
    { tab_id: LOCKED_TAB, rows: "caret:T <Space>\nvisual:T <Space>\nvisual_line:T <Space>", count: 0 },
    { tab_id: LOCKED_TAB, rows: "caret:f é\nvisual:f é\nvisual_line:f é", count: 0 },
    { tab_id: LOCKED_TAB, rows: "caret:,\nvisual:,\nvisual_line:,", count: 0 },
  ]);
});

test("a text object goes to the module as its two keys in both visual modes", async () => {
  const { run, calls, place } = module_world({ hello: MODE_HELLO });
  assert.deepEqual(await run({ id: "visual.object", args: { object: "word", scope: "inner" }, count: 2 }, place()), { ok: true });
  assert.deepEqual(await run({ id: "visual.object", args: { object: "sentence" } }, place()), { ok: true });
  assert.deepEqual(calls, [
    { tab_id: LOCKED_TAB, rows: "visual:i w\nvisual_line:i w", count: 2 },
    { tab_id: LOCKED_TAB, rows: "visual:a s\nvisual_line:a s", count: 0 },
  ]);
});

test("mode_keys_of gives no find row for a character no key token holds", () => {
  for (const char of ["\u00a0", "\n", "ab"]) assert.deepEqual(mode_keys_of(DEFAULT, { id: "caret.find", args: { char } }, real_check), [], JSON.stringify(char));
});

test("the module's refusal of a mode step stops the replay with its text", async () => {
  const { run, refusals, place } = module_world({ keymap: MEDIA_MODE_ONLY, hello: MODE_HELLO, answer: () => ({ ok: false, error: "Not in media mode" }) });
  assert.deepEqual(await run(MUTE, place(LOCKED_TAB, 2)), { ok: false, refusal: { id: "media.act", message: "Not in media mode" } });
  assert.deepEqual(refusals, ["Not in media mode"]);
});

test("mode_keys_of takes the shortest row of each mode, only a row of one step, and follows a remap", () => {
  assert.deepEqual(mode_keys_of(MEDIA_MODE_ONLY, MUTE, real_check), [{ mode: "media", keys: ["m"] }]);
  assert.deepEqual(mode_keys_of(DEFAULT, { id: "media.act", args: { action: "play_pause" } }, real_check), [{ mode: "media", keys: ["<Space>"] }]);
  assert.deepEqual(mode_keys_of(DEFAULT, { id: "help.whichkey" }, real_check), [], "the which-key row records and replays nothing");
  const remapped = compiled({ ...empty_config(), keymap: { media: { m: null, M: { id: "media.act", args: { action: "mute" } } } } } as never);
  assert.deepEqual(mode_keys_of(remapped, MUTE, real_check), [{ mode: "media", keys: ["M"] }]);
});

// A stand-in for item mode's table, as item mode joins in its own change: `j` moves, `<Enter>` opens the item's link, which may wait for the user's own Enter.
const STUB_ITEM = { item: (keymap: CompiledKeymap | undefined) => macro_rows_of(keymap, "item", [["j"], ["<Enter>"]]) };

test("a mode records its Escape leave and its presses, and replays no press that waits for the user's Enter", async () => {
  assert.deepEqual(macro_rows_of(DEFAULT, "item", [["j"], ["<Enter>"]]), { record: [["j"], ["<Enter>"], ["<Escape>"]], replay: [["j"], ["<Escape>"]] });
  const { run, calls, place } = module_world({ hello: MODE_HELLO, mode_tables: STUB_ITEM });
  assert.equal(await run({ id: "page.item_action", args: { action: "open" } }, place()), undefined, "the press goes to the router, which stops the replay");
  assert.deepEqual(calls, []);
  assert.deepEqual(mode_keys_of(DEFAULT, { id: "page.item", args: { direction: "down", hover: true } }, real_check, { item: STUB_ITEM.item(DEFAULT) }), [{ mode: "item", keys: ["j"] }]);
});

test("item mode's real rows record the presses and Escape, and replay only the moves, the focus keys and Escape", () => {
  const rows = macro_mode_rows(DEFAULT, real_check);
  const keys = (list: string[][] | undefined) => (list ?? []).map((each) => each.join(" "));
  for (const mode of ["item", "item_visual"] as const) {
    assert.ok(keys(rows[mode]?.record).includes("<Escape>"), `${mode} records Escape`);
    assert.ok(keys(rows[mode]?.replay).includes("<Escape>"), `${mode} replays Escape`);
  }
  assert.ok(keys(rows.item?.record).includes("<Enter>") && !keys(rows.item?.replay).includes("<Enter>"), "Enter records and never replays");
  assert.ok(keys(rows.item?.record).includes("<Space>") && !keys(rows.item?.replay).includes("<Space>"), "Space records and never replays");
  assert.ok(keys(rows.item?.replay).includes("j"));
  assert.ok(keys(rows.item_visual?.record).includes("<Space>") && !keys(rows.item_visual?.replay).includes("<Space>"), "a range's toggle records and never replays");
  assert.deepEqual(mode_keys_of(DEFAULT, { id: "page.item", args: { direction: "down", hover: true } }, real_check, rows).map(({ mode }) => mode).includes("item"), true);
});

test("the list key of a caret mode is no record row and no replay row", () => {
  const rows = macro_mode_rows(DEFAULT, real_check, undefined, { v: 1, module_version: "1", k: 64 });
  for (const mode of ["caret", "visual", "visual_line"] as const) {
    const keys = [...rows[mode]!.record, ...rows[mode]!.replay].map((each) => each.join(" "));
    assert.ok(keys.includes("j") && !keys.includes("<A-?>"), mode);
  }
});

test("the caret mode record rows follow the row limit of the module's hello, 32 without k and 64 with it", () => {
  const unbound = Object.fromEntries(Object.keys(DEFAULT_KEYMAP.caret!).map((key) => [key, ""]));
  const many = Object.fromEntries(Array.from({ length: 70 }, (_, index) => [`<F${index + 1}>`, { id: "caret.move", args: { unit: "line" } }]));
  const keymap = compiled({ ...empty_config(), keymap: { caret: { ...unbound, ...many } } as never });
  const count_in = (hello?: ModuleHello) => macro_mode_rows(keymap, real_check, undefined, hello).caret!.record.filter((keys) => keys[0]!.startsWith("<F")).length;
  assert.equal(count_in(undefined), 32);
  assert.equal(count_in({ v: 1, module_version: "1", k: 64 }), 64);
});

test("with k 64 a caret key past row 32 records through mode_step and replays through the module, and with no k it does neither", async () => {
  const unbound = Object.fromEntries(Object.keys(DEFAULT_KEYMAP.caret!).map((key) => [key, ""]));
  const many = Object.fromEntries(Array.from({ length: 70 }, (_, index) => [`<F${index + 1}>`, index === 39 ? { id: "caret.move", args: { unit: "word" } } : { id: "caret.move", args: { unit: "line" } }]));
  const keymap = compiled({ ...empty_config(), keymap: { caret: { ...unbound, ...many } } as never });
  const wide: ModuleHello = { ...MODE_HELLO, k: 64 };
  for (const [hello, recorded, rows] of [[wide, 1, "caret:<F40>\nvisual:w\nvisual_line:w"], [MODE_HELLO, 0, "visual:w\nvisual_line:w"]] as const) {
    const values = new Map<string, unknown>();
    const session = {
      get: async (key: string) => (values.has(key) ? { [key]: structuredClone(values.get(key)) } : {}),
      set: async (items: Record<string, unknown>) => void Object.entries(items).forEach(([key, value]) => values.set(key, structuredClone(value))),
      remove: async (key: string) => void values.delete(key),
    } as never;
    const recorder = create_macro_recorder({ session: () => session, tell_tabs: async () => {}, get_command: (id) => registry.get(id), is_replaying: () => false });
    const { mode_step } = create_macro_steps({
      read_keymap: async () => keymap,
      read_hello: async () => hello,
      check_args: real_check,
      read_tab: async () => ({ url: "about:preferences", incognito: false }),
      recording_in: async (is_private) => (await recorder.register_of(is_private)) !== undefined,
      published_address_trees: async () => [],
      record: (steps, tab) => recorder.record_page(steps, { ok: true }, { is_private: tab.incognito, from_addon: false }),
      now: () => 0,
    });
    await recorder.start("a", false);
    await mode_step({ mode: "caret", keys: "<F40>", count: 0, tab_id: LOCKED_TAB });
    const steps = (await recorder.stop(false)).steps;
    assert.equal(steps.length, recorded, `recorded with ${JSON.stringify(hello.k)}`);
    const { run, calls, place } = module_world({ keymap, hello });
    assert.deepEqual(await run({ id: "caret.move", args: { unit: "word" } }, place()), { ok: true });
    assert.deepEqual(calls, [{ tab_id: LOCKED_TAB, rows, count: 0 }], `replayed with ${JSON.stringify(hello.k)}`);
  }
});

test("rows past the request's room stop the replay with a reason and send nothing", async () => {
  // Two-byte characters, so six rows of two full tokens pass the room.
  const long = "é".repeat(24);
  const wide = Object.fromEntries((["caret", "visual", "visual_line", "item", "item_visual", "media"] as const).map((mode) => [mode, () => ({ record: [[long, long]], replay: [[long, long]] })]));
  const mute_at_long_keys: TreeNode = { kind: "branch", children: { [long]: { kind: "branch", children: { [long]: { kind: "leaf", steps: [{ invocation: MUTE }] } } } } } as TreeNode;
  const keymap = { ...MEDIA_MODE_ONLY, mode_parents: undefined, modes: { ...MEDIA_MODE_ONLY.modes, ...Object.fromEntries(["caret", "visual", "visual_line", "item", "item_visual", "media"].map((mode) => [mode, mute_at_long_keys])) } } as unknown as CompiledKeymap;
  const { run, calls, refusals, place } = module_world({ keymap, hello: MODE_HELLO, mode_tables: wide as never });
  assert.equal((await run({ id: "media.act", args: { action: "quality", value: "1080" } }, place())), undefined, "no row picks a quality, so the router keeps it");
  const kept = await run(MUTE, place(LOCKED_TAB, 5));
  assert.equal(kept?.ok, false);
  assert.deepEqual(calls, []);
  assert.deepEqual(refusals, ["Macro stopped at step 5: its mode keys are too long for the browser module"]);
});

test("a media key that found no video stops the replay with the notice's text", async () => {
  const { run, refusals, place } = module_world({ keymap: MEDIA_MODE_ONLY, hello: MODE_HELLO, answer: () => ({ ok: false, error: notice_refusal("media_none") }) });
  assert.equal((await run(MUTE, place()))?.ok, false);
  assert.deepEqual(refusals, ["No video or audio on this page"]);
});
