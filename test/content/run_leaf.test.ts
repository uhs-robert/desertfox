import assert from "node:assert/strict";
import { test } from "node:test";
import { create_leaf_order, holds_keys_after, run_leaf } from "../../src/content/run_leaf.ts";
import type { Outcome, RunResponse, TreeLeaf } from "../../src/shared/index.ts";

const step = (id: string, runs_in: "content" | "background") => ({ invocation: { id }, runs_in, count_rule: "repeat" as const });
const leaf_of = (...steps: ReturnType<typeof step>[]): TreeLeaf => ({ kind: "leaf", steps });

function setup(outcome: Outcome = { ok: true }) {
  const sent: unknown[] = [];
  const toasts: string[] = [];
  const send = async (message: unknown) => (sent.push(message), { ok: true as const });
  const run_with = (leaf: TreeLeaf, count: number | undefined, repeat: boolean) =>
    run_leaf(leaf, count, repeat, send, () => "normal", async () => outcome, (message) => void toasts.push(message));
  return { sent, toasts, run_leaf: run_with };
}

test("a leaf of content steps sends its counted steps and outcome once", async () => {
  const { sent, run_leaf } = setup();
  await run_leaf(leaf_of(step("scroll.lines", "content")), 3, false);
  assert.deepEqual(sent, [{ type: "record_step", invocations: [{ id: "scroll.lines", count: 3 }], outcome: { ok: true } }]);
});

test("a held key's repeats send nothing", async () => {
  const { sent, run_leaf } = setup();
  await run_leaf(leaf_of(step("scroll.lines", "content")), undefined, true);
  assert.deepEqual(sent, []);
});

test("a failed leaf shows its toast and still reports the failure", async () => {
  const { sent, toasts, run_leaf } = setup({ ok: false, message: "no" });
  await run_leaf(leaf_of(step("page.follow", "content")), undefined, false);
  assert.deepEqual(toasts, ["no"]);
  assert.deepEqual(sent, [{ type: "record_step", invocations: [{ id: "page.follow" }], outcome: { ok: false, message: "no" } }]);
});

test("a failure with no message shows no toast and still reports the failure", async () => {
  const { sent, toasts, run_leaf } = setup({ ok: false, message: "" });
  await run_leaf(leaf_of(step("hint.run", "content")), undefined, false);
  assert.deepEqual(toasts, []);
  assert.deepEqual(sent, [{ type: "record_step", invocations: [{ id: "hint.run" }], outcome: { ok: false, message: "" } }]);
});

test("a leaf with a background step goes to the router whole and records nothing from the page", async () => {
  const { sent, run_leaf } = setup();
  await run_leaf(leaf_of(step("scroll.lines", "content"), step("tab.next", "background")), 2, false);
  assert.deepEqual(sent, [{ type: "run", invocations: [{ id: "scroll.lines", count: 2 }, { id: "tab.next", count: 2 }], mode: "normal", repeat: false }]);
});

test("a leaf answers true only when the router says it left the tab", async () => {
  const leaf = leaf_of(step("mark.jump", "background"));
  const answer = (response: RunResponse) => run_leaf(leaf, undefined, false, async () => response, () => "normal", async () => ({ ok: true }), () => {});
  assert.equal(await answer({ ok: true, left: true }), true);
  assert.equal(await answer({ ok: false, refusal: { id: "mark.jump", message: "no" }, left: true }), true);
  assert.equal(await answer({ ok: true }), undefined);
  assert.equal(await setup().run_leaf(leaf_of(step("scroll.lines", "content")), undefined, false), undefined);
});

test("only a leaf made of captured-key steps holds the keys after it, and never in a field", () => {
  const captured = { ...step("mark.add", "background"), capture: "key" };
  const hint = step("hint.open", "content");
  assert.equal(holds_keys_after(leaf_of(captured), false), true);
  assert.equal(holds_keys_after(leaf_of(captured, { ...captured }), false), true);
  assert.equal(holds_keys_after(leaf_of(captured, hint), false), false);
  assert.equal(holds_keys_after(leaf_of(hint), false), false);
  assert.equal(holds_keys_after(leaf_of(captured), true), false);
});

test("a jump leaf goes to the router on a first press, and runs in the page on a held key's repeat", async () => {
  const jump = { ...step("scroll.to", "content"), jump: true as const };
  const first = setup();
  await first.run_leaf(leaf_of(jump), undefined, false);
  assert.deepEqual(first.sent, [{ type: "run", invocations: [{ id: "scroll.to" }], mode: "normal", repeat: false }]);
  const repeat = setup();
  await repeat.run_leaf(leaf_of(jump), undefined, true);
  assert.deepEqual(repeat.sent, []);
});

test("a jump leaf holds the keys after it, so a key typed next runs after the jump", () => {
  const jump = { ...step("scroll.to", "content"), jump: true as const };
  assert.equal(holds_keys_after(leaf_of(jump), false), true);
  assert.equal(holds_keys_after(leaf_of(jump), true), false);
});

test("a leaf with a jump step holds the keys after it, even with a plain step beside it", () => {
  const jump = { ...step("scroll.to", "content"), jump: true as const };
  assert.equal(holds_keys_after(leaf_of(jump, step("copy.url", "content")), false), true);
  assert.equal(holds_keys_after(leaf_of(step("copy.url", "content"), jump), false), true);
  assert.equal(holds_keys_after(leaf_of(jump, step("copy.url", "content")), true), false);
});

test("a held key's repeat reaches the router with the repeat flag", async () => {
  const { sent, run_leaf } = setup();
  await run_leaf(leaf_of(step("tab.next", "background")), undefined, true);
  assert.deepEqual(sent, [{ type: "run", invocations: [{ id: "tab.next" }], mode: "normal", repeat: true }]);
});

test("a leaf that starts or stops a recording holds the next keys, with or without a captured register", () => {
  for (const id of ["macro.record", "macro.stop"]) assert.equal(holds_keys_after(leaf_of(step(id, "background")), false), true, id);
  assert.equal(holds_keys_after(leaf_of(step("macro.play", "background")), false), false);
});

test("while a macro records, the keys of a recording do not wait for a command pressed before it", async () => {
  const run_in_order = create_leaf_order();
  const started: string[] = [];
  const leaf = (id: string) => leaf_of(step(id, "background"));
  const press = (id: string, recording: boolean, reply: Promise<void> = Promise.resolve()) => void run_in_order(leaf(id), recording, () => (started.push(id), reply));
  press("host.slow", false, new Promise(() => {}));
  press("macro.record", false);
  press("scroll.lines", true);
  press("macro.stop", true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(started, ["host.slow", "macro.record", "scroll.lines", "macro.stop"]);
});

test("while a macro records, a stop key waits for the step before it, also after a record key that refused", async () => {
  const run_in_order = create_leaf_order();
  const started: string[] = [];
  let end_step = () => {};
  const press = (id: string, reply: Promise<void> = Promise.resolve()) => void run_in_order(leaf_of(step(id, "background")), true, () => (started.push(id), reply));
  press("tab.next", new Promise<void>((resolve) => (end_step = resolve)));
  press("macro.record");
  press("macro.stop");
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(started, ["tab.next"]);
  end_step();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(started, ["tab.next", "macro.record", "macro.stop"]);
});

test("a binding that records or stops and runs another command is waited for, so a stop keeps that command in the macro", async () => {
  for (const [id, recording] of [["macro.record", false], ["macro.stop", true]] as const) {
    const run_in_order = create_leaf_order();
    const started: string[] = [];
    let end_binding = () => {};
    void run_in_order(leaf_of(step(id, "background"), step("scroll.lines", "content")), recording, () => new Promise<void>((resolve) => (end_binding = resolve)));
    void run_in_order(leaf_of(step("macro.stop", "background")), true, async () => void started.push("stop"));
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(started, [], id);
    end_binding();
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(started, ["stop"], id);
  }
});
