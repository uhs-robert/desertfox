import assert from "node:assert/strict";
import { test } from "node:test";
import { create_macro_recorder, MAX_RECORDED_STEPS } from "../../src/background/macro_recorder.ts";
import { MACRO_RECORDING_PRIVATE_STORAGE_KEY, MACRO_RECORDING_STORAGE_KEY } from "../../src/shared/config/storage_keys.ts";
import type { BoundInvocation } from "../../src/shared/invocation.ts";
import { CLICK_KEY } from "../../src/shared/vim_session/vim_insert_record.ts";

function make() {
  const values = new Map<string, unknown>();
  const session = {
    get: async (key: string) => (values.has(key) ? { [key]: structuredClone(values.get(key)) } : {}),
    set: async (items: Record<string, unknown>) => void Object.entries(items).forEach(([key, value]) => values.set(key, structuredClone(value))),
    remove: async (key: string) => void values.delete(key),
  } as never;
  const told = { count: 0 };
  const recorder = create_macro_recorder({ session: () => session, tell_tabs: async () => void told.count++ });
  return { recorder, values, told };
}

const step = (id: string, extra: Partial<BoundInvocation> = {}): BoundInvocation => ({ id, ...extra });
const NORMAL = { is_private: false, from_addon: false };

test("nothing is stored while no macro records", async () => {
  const { recorder, values } = make();
  await recorder.record([step("tab.next")], { ok: true }, NORMAL);
  assert.equal(values.size, 0);
});

test("a recording keeps every step in order, with its args and count", async () => {
  const { recorder } = make();
  await recorder.start("a", false);
  await recorder.record([step("scroll.lines", { args: { count: 10 }, count: 3 })], { ok: true }, NORMAL);
  await recorder.record([step("tab.next"), step("tab.prev")], { ok: true }, NORMAL);
  const stopped = await recorder.stop(false);
  assert.deepEqual(stopped, { register: "a", steps: [{ id: "scroll.lines", args: { count: 10 }, count: 3 }, { id: "tab.next" }, { id: "tab.prev" }] });
});

test("a held key records its press and not its repeats", async () => {
  const { recorder } = make();
  await recorder.start("a", false);
  await recorder.record([step("tab.next")], { ok: true }, NORMAL);
  await recorder.record([step("tab.next")], { ok: true }, { ...NORMAL, held_repeat: true });
  await recorder.record([step("tab.next")], { ok: true }, { ...NORMAL, held_repeat: true });
  assert.deepEqual((await recorder.stop(false)).steps, [{ id: "tab.next" }]);
});

test("a step that failed is kept, and the steps after it in the request are not", async () => {
  const { recorder } = make();
  await recorder.start("a", false);
  await recorder.record([step("tab.next"), step("page.back"), step("tab.prev")], { ok: false, message: "no", failed_step: 1 }, NORMAL);
  assert.deepEqual((await recorder.stop(false)).steps.map((kept) => kept.id), ["tab.next", "page.back"]);
});

test("a page leaf that failed has no index and keeps all its steps", async () => {
  const { recorder } = make();
  await recorder.start("a", false);
  await recorder.record([step("scroll.lines"), step("page.back")], { ok: false, message: "failed" }, NORMAL);
  assert.equal((await recorder.stop(false)).steps.length, 2);
});

test("the macro keys never enter the macro, and macro.play does", async () => {
  const { recorder } = make();
  await recorder.start("a", false);
  await recorder.record([step("macro.record", { args: { reg: "b" } })], { ok: true }, NORMAL);
  await recorder.record([step("macro.play", { args: { reg: "b" } })], { ok: true }, NORMAL);
  await recorder.record([step("macro.stop")], { ok: true }, NORMAL);
  assert.deepEqual((await recorder.stop(false)).steps, [{ id: "macro.play", args: { reg: "b" } }]);
});

test("a prompted request and an address a hint pick opened are not kept", async () => {
  const { recorder } = make();
  await recorder.start("a", false);
  await recorder.record([step("tab.switch")], { ok: true }, { is_private: false, from_addon: false, prompted: true });
  await recorder.record([step("open.url", { args: { url: "https://x.test/" } })], { ok: true }, { is_private: false, from_addon: false, skip_repeat: true });
  assert.deepEqual((await recorder.stop(false)).steps, []);
});

test("hint.run is kept from the pick message only, so a pick is one step", async () => {
  const { recorder } = make();
  await recorder.start("a", false);
  const pick = [step("hint.run", { args: { action: "tab" } })];
  await recorder.record(pick, { ok: true }, { is_private: false, from_addon: false, from_pick: true });
  await recorder.record(pick, { ok: true }, NORMAL);
  await recorder.record([step("hint.run", { args: { action: "tab" } }), step("tab.next")], { ok: true }, NORMAL);
  assert.deepEqual((await recorder.stop(false)).steps.map((kept) => kept.id), ["hint.run", "tab.next"]);
});

test("a second start refuses and keeps the first recording", async () => {
  const { recorder } = make();
  await recorder.start("a", false);
  await assert.rejects(recorder.start("b", false), /Already recording into a/);
  assert.equal(await recorder.register_of(false), "a");
});

test("stop with no recording refuses", async () => {
  const { recorder } = make();
  await assert.rejects(recorder.stop(false), /Not recording/);
});

test("start and stop each tell the tabs, and stop clears the state", async () => {
  const { recorder, told, values } = make();
  await recorder.start("a", false);
  assert.equal(told.count, 1);
  assert.ok(values.has(MACRO_RECORDING_STORAGE_KEY));
  await recorder.stop(false);
  assert.equal(told.count, 2);
  assert.equal(values.size, 0);
  assert.equal(await recorder.register_of(false), undefined);
});

test("a private recording and a normal one are apart", async () => {
  const { recorder, values } = make();
  await recorder.start("p", true);
  await recorder.record([step("tab.next")], { ok: true }, NORMAL);
  assert.equal(await recorder.register_of(false), undefined);
  await recorder.record([step("tab.prev")], { ok: true }, { is_private: true, from_addon: false });
  assert.deepEqual(values.get(MACRO_RECORDING_PRIVATE_STORAGE_KEY), { register: "p", steps: [{ id: "tab.prev" }] });
});

test("the last private window closing drops a private recording only", async () => {
  const { recorder } = make();
  await recorder.start("p", true);
  await recorder.start("n", false);
  await recorder.clear_private_without_window(async () => true);
  assert.equal(await recorder.register_of(true), "p");
  await recorder.clear_private_without_window(async () => false);
  assert.equal(await recorder.register_of(true), undefined);
  assert.equal(await recorder.register_of(false), "n");
});

test("steps that arrive together are all kept", async () => {
  const { recorder } = make();
  await recorder.start("a", false);
  await Promise.all(["a", "b", "c", "d"].map((id) => recorder.record([step(id)], { ok: true }, NORMAL)));
  assert.deepEqual((await recorder.stop(false)).steps.map((kept) => kept.id), ["a", "b", "c", "d"]);
});

test("a dot repeat keeps the steps it ran and not command.repeat, so replay does not double them", async () => {
  const { recorder } = make();
  await recorder.start("a", false);
  await recorder.record([step("tab.close")], { ok: true }, NORMAL);
  await recorder.record([step("tab.close")], { ok: true }, NORMAL);
  await recorder.record([step("command.repeat")], { ok: true }, NORMAL);
  assert.deepEqual((await recorder.stop(false)).steps.map((kept) => kept.id), ["tab.close", "tab.close"]);
});

test("a request that does not fit under the cap is dropped whole, later steps too, and the toast shows once", async () => {
  const values = new Map<string, unknown>();
  const session = {
    get: async (key: string) => (values.has(key) ? { [key]: structuredClone(values.get(key)) } : {}),
    set: async (items: Record<string, unknown>) => void Object.entries(items).forEach(([key, value]) => values.set(key, structuredClone(value))),
    remove: async (key: string) => void values.delete(key),
  } as never;
  const full: boolean[] = [];
  const recorder = create_macro_recorder({ session: () => session, tell_tabs: async () => {}, tell_full: async (is_private) => void full.push(is_private) });
  await recorder.start("a", false);
  for (let index = 0; index < MAX_RECORDED_STEPS - 1; index++) await recorder.record([step("scroll.lines")], { ok: true }, NORMAL);
  await recorder.record([step("tab.new"), step("open.url")], { ok: true }, NORMAL);
  await recorder.record([step("tab.next")], { ok: true }, NORMAL);
  await recorder.record([step("tab.prev"), step("tab.next")], { ok: true }, NORMAL);
  const { steps } = await recorder.stop(false);
  assert.equal(steps.length, MAX_RECORDED_STEPS - 1, "no half binding and nothing after it");
  assert.equal(steps.at(-1)?.id, "scroll.lines");
  assert.deepEqual(full, [false]);
});

test("a request that fills the cap exactly is kept", async () => {
  const { recorder } = make();
  await recorder.start("a", false);
  for (let index = 0; index < MAX_RECORDED_STEPS - 2; index++) await recorder.record([step("scroll.lines")], { ok: true }, NORMAL);
  await recorder.record([step("tab.new"), step("open.url")], { ok: true }, NORMAL);
  assert.equal((await recorder.stop(false)).steps.length, MAX_RECORDED_STEPS);
});

test("keys of a vim session join into one step, and the commands of those keys are dropped", async () => {
  const { recorder } = make();
  const keys = (text: string) => step("vim.keys", { args: { mode: "vim", keys: text } });
  await recorder.start("a", false);
  await recorder.record([step("vim.enter")], { ok: true }, NORMAL);
  await recorder.record([step("vim.operator", { args: { operator: "delete" } })], { ok: true }, NORMAL);
  await recorder.record([keys("d w")], { ok: true }, NORMAL);
  await recorder.record([step("vim.find", { args: { char: "s" } }), step("vim.replace", { args: { char: "s" } })], { ok: true }, NORMAL);
  await recorder.record([keys("x")], { ok: true }, NORMAL);
  await recorder.record([step("mode.escape")], { ok: true }, NORMAL);
  await recorder.record([keys("x")], { ok: true }, NORMAL);
  assert.deepEqual((await recorder.stop(false)).steps, [step("vim.enter"), keys("d w x"), step("mode.escape"), keys("x")]);
});

test("a step still being checked when the stop arrives is stored, in the order the keys came", async () => {
  const { recorder } = make();
  const keys = (text: string) => step("vim.keys", { args: { mode: "vim", keys: text } });
  await recorder.start("a", false);
  let checked: (steps: BoundInvocation[]) => void = () => {};
  const slow = recorder.record_page(new Promise((resolve) => void (checked = resolve)), { ok: true }, NORMAL);
  const fast = recorder.record_page(Promise.resolve([keys("x")]), { ok: true }, NORMAL);
  const stopped = recorder.stop(false);
  checked([keys("d w")]);
  await Promise.all([slow, fast]);
  assert.deepEqual((await stopped).steps, [keys("d w x")]);
});

test("an insert of a vim session is recorded once: its keys, and neither its text nor the command of a register paste", async () => {
  const { recorder } = make();
  const keys = (text: string) => step("vim.keys", { args: { mode: "insert", keys: text } });
  const typed = step("text.insert", { args: { text: "ab" } });
  await recorder.start("a", false);
  await recorder.record([keys("a")], { ok: true }, NORMAL);
  await recorder.record([step("register.paste", { args: { name: "a" } })], { ok: true }, NORMAL);
  await recorder.record([keys("b")], { ok: true }, NORMAL);
  await recorder.record([typed], { ok: true }, { ...NORMAL, vim_insert: true });
  await recorder.record([typed], { ok: true }, NORMAL);
  assert.deepEqual((await recorder.stop(false)).steps, [keys("a b"), typed], "text typed outside a vim session stays");
});

test("a click in an insert is told while a macro records, and is no step", async () => {
  const told: boolean[] = [];
  const values = new Map<string, unknown>();
  const session = {
    get: async (key: string) => (values.has(key) ? { [key]: values.get(key) } : {}),
    set: async (items: Record<string, unknown>) => void Object.entries(items).forEach(([key, value]) => values.set(key, value)),
    remove: async (key: string) => void values.delete(key),
  } as never;
  const recorder = create_macro_recorder({ session: () => session, tell_tabs: async () => {}, tell_click: async (is_private) => void told.push(is_private) });
  const click = step("vim.keys", { args: { mode: "insert", keys: CLICK_KEY } });
  await recorder.record([click], { ok: true }, NORMAL);
  assert.deepEqual(told, []);
  await recorder.start("a", false);
  await recorder.record([click], { ok: true }, NORMAL);
  assert.deepEqual([told, (await recorder.stop(false)).steps], [[false], []]);
});
