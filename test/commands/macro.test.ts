import assert from "node:assert/strict";
import { test } from "node:test";
import { create_macro_recorder } from "../../src/background/macro_recorder.ts";
import { create_register_store } from "../../src/background/register_store.ts";
import { check_play_step, KEYMAP_WAIT_MS, make_macro_handlers } from "../../src/commands/macro.ts";
import { create_macro_replay } from "../../src/background/macro_replay.ts";
import type { MacroReplay } from "../../src/background/macro_replay.ts";
import type { RunResponse } from "../../src/shared/messages/content.ts";
import type { CommandContext } from "../../src/shared/command.ts";
import { apply_count } from "../../src/background/count.ts";
import { check_args } from "../../src/shared/registry/check_args.ts";
import { registry } from "../../src/shared/registry/builtin.ts";
import { NORMAL } from "../support/text_origins.ts";
import { charwise } from "../../src/shared/register_names.ts";

const CTX: CommandContext = { tab_id: 1, window_id: 1, frame_id: 0, mode: "normal" };

function make(replay?: MacroReplay, reload_keymap: (tab_id: number, frame_id: number | undefined) => Promise<unknown> = async () => undefined) {
  const values = new Map<string, unknown>();
  const area = {
    get: async (keys?: string | string[] | null) => Object.fromEntries([keys ?? []].flat().filter((key) => values.has(key as string)).map((key) => [key, structuredClone(values.get(key as string))])),
    set: async (items: Record<string, unknown>) => void Object.entries(items).forEach(([key, value]) => values.set(key, structuredClone(value))),
    remove: async (key: string) => void values.delete(key),
  } as never;
  const store = create_register_store({ local: () => area, session: () => area, clipboard: { read: async () => "", write: async () => undefined } });
  const recorder = create_macro_recorder({ session: () => area, tell_tabs: async () => undefined });
  const toasts: string[] = [];
  const handlers = make_macro_handlers({ recorder, store, is_private: async () => false, toast: async (_ctx, _kind, message) => void toasts.push(message), reload_keymap, replay: () => replay });
  const press = (id: string) => recorder.record([{ id }], { ok: true }, { is_private: false, from_addon: false });
  return { handlers, store, recorder, toasts, press };
}

test("a recording stores its steps in the register on stop", async () => {
  const { handlers, store, press, toasts } = make();
  await handlers.record(CTX, { reg: "a" });
  await press("tab.next");
  await press("tab.prev");
  await handlers.stop(CTX);
  assert.deepEqual(await store.read("a", false), [{ id: "tab.next" }, { id: "tab.prev" }]);
  assert.deepEqual(toasts, ["Recorded 2 steps into a"]);
});

// A reload the test answers by hand, and what each one asked for.
function held_reloads() {
  const asked: (number | undefined)[][] = [];
  const answers: (() => void)[] = [];
  const reload = (tab_id: number, frame_id: number | undefined) => new Promise<void>((resolve) => (asked.push([tab_id, frame_id]), answers.push(resolve)));
  return { asked, answers, reload };
}
const turns = () => new Promise((resolve) => setImmediate(resolve));
const ended_flag = (run: Promise<unknown>) => {
  const flag = { ended: false };
  void run.then(() => (flag.ended = true));
  return flag;
};

test("record and stop end only once the frame of the key press has the new keymap", async () => {
  const { asked, answers, reload } = held_reloads();
  const { handlers, toasts } = make(undefined, reload);
  const frame = { ...CTX, tab_id: 4, frame_id: 7 };
  for (const [step, run] of [() => handlers.record(frame, { reg: "a" }), () => handlers.stop(frame)].entries()) {
    const flag = ended_flag(run());
    await turns();
    assert.equal(flag.ended, false);
    answers[step]!();
    await turns();
    assert.equal(flag.ended, true);
  }
  assert.deepEqual(asked, [[4, 7], [4, 7]]);
  assert.equal(toasts.length, 1);
});

test("a frame that closes or navigates during the wait fails neither command, and the macro is kept", async () => {
  const { handlers, store, press, toasts } = make(undefined, async () => { throw new Error("Could not establish connection"); });
  await handlers.record(CTX, { reg: "a" });
  await press("tab.next");
  await handlers.stop(CTX);
  assert.deepEqual(await store.read("a", false), [{ id: "tab.next" }]);
  assert.deepEqual(toasts, ["Recorded 1 step into a"]);
});

test("a frame that never answers holds record and stop no longer than the timeout, with the macro stored first", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { handlers, store, press } = make(undefined, () => new Promise(() => {}));
  const record = ended_flag(handlers.record(CTX, { reg: "a" }));
  await turns();
  t.mock.timers.tick(KEYMAP_WAIT_MS - 1);
  await turns();
  assert.equal(record.ended, false);
  t.mock.timers.tick(1);
  await turns();
  assert.equal(record.ended, true);
  await press("tab.next");
  const stop = ended_flag(handlers.stop(CTX));
  await turns();
  assert.deepEqual(await store.read("a", false), [{ id: "tab.next" }]);
  assert.equal(stop.ended, false);
  t.mock.timers.tick(KEYMAP_WAIT_MS);
  await turns();
  assert.equal(stop.ended, true);
});

test("a second start or stop during the wait is judged by the stored recording and is not queued behind it", async () => {
  const { answers, reload } = held_reloads();
  const { handlers, store, recorder } = make(undefined, reload);
  const first = handlers.record(CTX, { reg: "a" });
  await turns();
  await assert.rejects(handlers.record({ ...CTX, tab_id: 2 }, { reg: "b" }), /Already recording into a/);
  const stop = handlers.stop({ ...CTX, tab_id: 2 });
  await turns();
  assert.equal(await recorder.register_of(false), undefined);
  assert.deepEqual(await store.read("a", false), []);
  await assert.rejects(handlers.stop(CTX), /Not recording/);
  answers.forEach((answer) => answer());
  await Promise.all([first, stop]);
});

test("an uppercase register adds to the macro, and a lowercase one replaces it", async () => {
  const { handlers, store, press } = make();
  await store.write("a", [{ id: "tab.next" }], NORMAL);
  await handlers.record(CTX, { reg: "A" });
  await press("tab.prev");
  await handlers.stop(CTX);
  assert.deepEqual(await store.read("a", false), [{ id: "tab.next" }, { id: "tab.prev" }]);
  await handlers.record(CTX, { reg: "a" });
  await press("page.back");
  await handlers.stop(CTX);
  assert.deepEqual(await store.read("a", false), [{ id: "page.back" }]);
});

test("an empty recording clears the register, as q a q does in vim", async () => {
  const { handlers, store } = make();
  await store.write("a", [{ id: "tab.next" }], NORMAL);
  await handlers.record(CTX, { reg: "a" });
  await handlers.stop(CTX);
  assert.deepEqual(await store.read("a", false), []);
});

test("appending to a text register refuses before the recording starts", async () => {
  const { handlers, store, recorder } = make();
  await store.write("a", charwise("text"), NORMAL);
  await assert.rejects(handlers.record(CTX, { reg: "A" }), /holds text/);
  assert.equal(await recorder.register_of(false), undefined);
});

test("record while recording and stop while idle refuse", async () => {
  const { handlers } = make();
  await assert.rejects(handlers.stop(CTX), /Not recording/);
  await handlers.record(CTX, { reg: "a" });
  await assert.rejects(handlers.record(CTX, { reg: "b" }), /Already recording/);
});

test("the register key takes a letter and refuses the special registers", () => {
  const command = registry.get("macro.record")!;
  for (const reg of ["a", "Z"]) assert.ok(check_args(command, { reg }, {}).ok, reg);
  for (const reg of ['"', "+", "_", "/", "@", "1"]) assert.ok(!check_args(command, { reg }, {}).ok, reg);
});

test("the macro commands stay out of the dot slot", () => {
  assert.equal(registry.get("macro.record")!.repeatable, false);
  assert.equal(registry.get("macro.stop")!.repeatable, false);
  assert.equal(registry.get("macro.play")!.repeatable, false);
});

function make_replay(steps: Record<string, (() => Promise<RunResponse>) | undefined>) {
  const played: string[] = [];
  const replay = create_macro_replay({
    read_macro: async (register) => (register === "a" ? { steps: Object.keys(steps).map((id) => ({ id })), from_addon: false } : undefined),
    run_step: async (step) => (played.push(step.id), (await steps[step.id]?.()) ?? { ok: true }),
    active_tab_id: async () => 1,
    is_loading: async () => false,
    watch: () => ({ navigated: () => false, done: async () => "ready", stop: () => undefined }),
    hold_keys: async () => undefined,
    show_refusal: async () => undefined,
    check_play: check_play_step,
    last_played: { read: async () => undefined, write: async () => undefined },
  });
  return { replay, played };
}

test("@A plays macro a, and a replay that stops ends quietly as cancelled, since the failed step showed its own refusal", async () => {
  const { replay, played } = make_replay({ "tab.next": undefined });
  assert.equal(await make(replay).handlers.play(CTX, { reg: "A", count: 1 }), undefined);
  assert.deepEqual(played, ["tab.next"]);
  const failing = make_replay({ "tab.next": async () => ({ ok: false, refusal: { id: "tab.next", message: "no" } }) });
  assert.deepEqual(await make(failing.replay).handlers.play(CTX, { reg: "a", count: 1 }), { ok: true, cancelled: true });
  await assert.rejects(make(replay).handlers.play(CTX, { reg: "b", count: 1 }), /Register b holds no macro/);
});

test("recording refuses while a macro plays", async () => {
  let finish!: (response: RunResponse) => void;
  const { replay } = make_replay({ slow: () => new Promise((resolve) => (finish = resolve)) });
  const { handlers, recorder } = make(replay);
  const played = handlers.play(CTX, { reg: "a", count: 1 });
  await new Promise((resolve) => setImmediate(resolve));
  await assert.rejects(handlers.record(CTX, { reg: "b" }), /A macro is playing/);
  assert.equal(await recorder.register_of(false), undefined);
  finish({ ok: true });
  await played;
});

test("the count reaches macro.play as a param, so the router starts one play and not one per count", () => {
  const command = registry.get("macro.play")!;
  assert.deepEqual(command.count, { param: "count" });
  assert.deepEqual(apply_count(command, { id: "macro.play", args: { reg: "q" }, count: 5 }), { args: { reg: "q", count: 5 }, times: 1 });
  assert.ok(check_args(command, { reg: "q", count: 5 }, {}).ok);
  assert.ok(!check_args(command, { reg: "q", count: 0 }, {}).ok);
  assert.ok(!check_args(command, { reg: "q", count: -2 }, {}).ok);
});

test("macro.play takes @ for the last register played, and still refuses the other special registers", () => {
  const command = registry.get("macro.play")!;
  for (const reg of ["a", "Z", "@"]) assert.ok(check_args(command, { reg }, {}).ok, reg);
  for (const reg of ['"', "+", "_", "/", "1"]) assert.ok(!check_args(command, { reg }, {}).ok, reg);
});

test("the handler hands the count on, so 3@a plays the macro three times in one replay", async () => {
  const { replay, played } = make_replay({ "tab.next": undefined });
  await make(replay).handlers.play(CTX, { reg: "a", count: 3 });
  assert.deepEqual(played, ["tab.next", "tab.next", "tab.next"]);
});
