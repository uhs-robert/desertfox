import assert from "node:assert/strict";
import { test } from "node:test";
import { bundles } from "../../src/content/bundles.ts";
import type { BundleHostApi } from "../../src/content/bundle_host.ts";
import { content_handlers } from "../../src/content/handler_map.ts";
import { counted_invocations, run_content_invocation, run_content_steps, run_in_order } from "../../src/content/run_content.ts";
import { COUNTS_ITSELF_IN_CONTENT } from "../../src/content/invocation_args.ts";
import { create_key_flow } from "../../src/content/key_flow.ts";
import { create_matcher } from "../../src/shared/keys/index.ts";
import { COMPILED_KEYMAP_VERSION } from "../../src/shared/index.ts";
import type { Outcome } from "../../src/shared/messages/content.ts";

// Test handlers join the real map under ids no command uses.
function install(id: string, run: (args: Record<string, unknown>) => unknown): void {
  content_handlers[id] = { run: run as never };
}

test("a handler that returns nothing is done, and a sync handler runs in the caller's turn", async () => {
  const calls: number[] = [];
  install("t.sync", () => void calls.push(1));
  const answer = run_content_invocation({ id: "t.sync" }, "ignore");
  assert.deepEqual(calls, [1]);
  assert.deepEqual(await answer, { ok: true });
});

test("a throw is failed with its message, and an unknown id is failed", async () => {
  install("t.throws", () => {
    throw new Error("No text field");
  });
  assert.deepEqual(await run_content_invocation({ id: "t.throws" }, "ignore"), { ok: false, message: "No text field" });
  assert.deepEqual(await run_content_invocation({ id: "t.nothing" }, "ignore"), { ok: false, message: "t.nothing cannot run in the page" });
});

test("a promise from the handler is awaited, and its failed or cancelled outcome is the answer", async () => {
  install("t.fails", async () => ({ ok: false, message: "No hints on this page" }));
  install("t.cancels", async () => ({ ok: true, cancelled: true }));
  install("t.rejects", () => Promise.reject(new Error("clipboard")));
  assert.deepEqual(await run_content_invocation({ id: "t.fails" }, "ignore"), { ok: false, message: "No hints on this page" });
  assert.deepEqual(await run_content_invocation({ id: "t.cancels" }, "ignore"), { ok: true, cancelled: true });
  assert.deepEqual(await run_content_invocation({ id: "t.rejects" }, "ignore"), { ok: false, message: "clipboard" });
});

test("a count runs the handler in turn and stops at the first step that is not done", async () => {
  const calls: number[] = [];
  const answers: Outcome[] = [{ ok: true }, { ok: false, message: "second failed" }, { ok: true }];
  install("t.counted", async () => answers[calls.push(1) - 1]);
  assert.deepEqual(await run_content_invocation({ id: "t.counted", count: 3 }, "repeat"), { ok: false, message: "second failed" });
  assert.equal(calls.length, 2);
});

test("a count on a command that counts itself is one run with the count in its args, and a count of 1 or none adds nothing", async () => {
  const seen: Record<string, unknown>[] = [];
  for (const id of COUNTS_ITSELF_IN_CONTENT) install(id, (args) => void seen.push(args));
  await run_content_invocation({ id: "find.next", args: {}, count: 3 }, "repeat");
  await run_content_invocation({ id: "find.next", args: {}, count: 1 }, "repeat");
  await run_content_invocation({ id: "find.prev", args: {} }, "repeat");
  // The router's own message carries the count in the args and none beside them: no second repeat, whatever rule the step has.
  await run_content_invocation({ id: "find.next", args: { count: 3 } }, "repeat");
  await run_in_order([{ id: "find.next", args: { count: 4 } }]);
  assert.deepEqual(seen, [{ count: 3 }, {}, {}, { count: 3 }, { count: 4 }]);
});

test("the content list of commands that count themselves is the registry's", async () => {
  await import("../../src/background/command_modules.ts");
  const { registry } = await import("../../src/shared/registry/builtin.ts");
  const own = registry.list().filter((command) => command.runs_in === "content" && command.counts_itself).map((command) => command.id);
  assert.deepEqual([...COUNTS_ITSELF_IN_CONTENT].sort(), own.sort());
});

test("a list of steps runs one after another and stops at failed or cancelled", async () => {
  const ran: string[] = [];
  let release!: () => void;
  install("t.waits", () => new Promise<void>((resolve) => (release = resolve)).then(() => void ran.push("waited")));
  install("t.after", () => void ran.push("after"));
  install("t.escape", () => ({ ok: true, cancelled: true }));
  install("t.fail", () => ({ ok: false, message: "failed step" }));

  const running = run_in_order([{ id: "t.waits" }, { id: "t.after" }]);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(ran, []);
  release();
  assert.deepEqual(await running, { ok: true });
  assert.deepEqual(ran, ["waited", "after"]);

  ran.length = 0;
  assert.deepEqual(await run_in_order([{ id: "t.escape" }, { id: "t.after" }]), { ok: true, cancelled: true });
  assert.deepEqual(await run_in_order([{ id: "t.fail" }, { id: "t.after" }]), { ok: false, message: "failed step" });
  assert.deepEqual(ran, []);
});

const content_step = (id: string, count_rule: "ignore" | "repeat" = "ignore") => ({ invocation: { id }, runs_in: "content", count_rule }) as const;

test("a content leaf starts each step only after the one before it has finished", async () => {
  const events: string[] = [];
  let finish_first!: () => void;
  install("t.slow", () => new Promise<void>((resolve) => (finish_first = () => (events.push("slow done"), resolve()))));
  install("t.next", () => void events.push("next"));
  const running = run_content_steps([content_step("t.slow"), content_step("t.next")], undefined);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(events, []);
  finish_first();
  assert.deepEqual(await running, { ok: true });
  assert.deepEqual(events, ["slow done", "next"]);
});

test("a content leaf waits for a pick, and stops at a cancelled or failed step", async () => {
  const ran: string[] = [];
  let pick!: (outcome: Outcome) => void;
  install("t.wait", () => new Promise<Outcome>((resolve) => (pick = resolve)));
  install("t.after", () => void ran.push("after"));
  install("t.failing", async () => ({ ok: false, message: "No hints on this page" }));
  const steps = [content_step("t.wait"), content_step("t.after")];
  const picked = run_content_steps(steps, undefined);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(ran, []);
  pick({ ok: true });
  assert.deepEqual(await picked, { ok: true });
  assert.deepEqual(ran, ["after"]);

  ran.length = 0;
  const escaped = run_content_steps(steps, undefined);
  pick({ ok: true, cancelled: true });
  assert.deepEqual(await escaped, { ok: true, cancelled: true });
  assert.deepEqual(await run_content_steps([content_step("t.failing"), content_step("t.after")], undefined), { ok: false, message: "No hints on this page" });
  assert.deepEqual(ran, []);
});

test("the first step of a content leaf runs in the caller's turn, and the typed count reaches every step", async () => {
  const counts: (number | undefined)[] = [];
  install("t.first", () => void counts.push(1));
  const running = run_content_steps([content_step("t.first")], 4);
  assert.deepEqual(counts, [1]);
  await running;
  assert.deepEqual(counted_invocations([content_step("a", "repeat"), content_step("b", "repeat")], 4), [{ id: "a", count: 4 }, { id: "b", count: 4 }]);
  assert.deepEqual(counted_invocations([content_step("a")], undefined), [{ id: "a" }]);
});

test("a step whose count rule is ignore gets no count, and a param step keeps it", () => {
  const param_step = { invocation: { id: "p" }, runs_in: "content", count_rule: { param: "times" } } as const;
  assert.deepEqual(counted_invocations([content_step("a"), param_step], 100), [{ id: "a" }, { id: "p", count: 100 }]);
});

test("a repeat flag reaches the handler as given, and a run with none reaches it as false", async () => {
  const seen: unknown[] = [];
  content_handlers["t.repeat"] = { run: ((_args: unknown, repeat: unknown) => void seen.push(repeat)) as never };
  await run_content_steps([content_step("t.repeat")], undefined, true);
  await run_content_steps([content_step("t.repeat")], undefined);
  await run_content_invocation({ id: "t.repeat" }, "ignore");
  await run_in_order([{ id: "t.repeat" }]);
  assert.deepEqual(seen, [true, false, false, false]);
});

// Each run of a bundle command in this file records the repeat flag its handler gets.
const bundle_step = (id: string) => ({ invocation: { id, args: {} }, bundle: "item_act", runs_in: "content", count_rule: "ignore" }) as const;
const api = bundles.api as BundleHostApi;

test("the keys held while a bundle loads keep their own repeat flag: the press first, then its repeats, then a new press", async () => {
  let finish_load!: (loaded: boolean) => void;
  const seen: unknown[] = [];
  const flow = create_key_flow({
    focused_: () => ({}),
    user_input_seen_: () => false,
    blur_window_open_: () => false,
    get_mode_: () => "item",
    take_pass_next_: () => false,
    take_once_: () => false,
    in_editable_field_: () => false,
    escape_to_page_: () => false,
    is_loading_: bundles.is_loading_,
    loading_sink_bundles_: bundles.loading_sink_bundles_,
    sink_of_: bundles.sink_of_,
    on_prefix_: () => {},
    leave_insert_: () => {},
    run_leaf_: (leaf, count, repeat) => void run_content_steps(leaf.steps, count, repeat),
  });
  bundles.connect({ request_bundle_: () => new Promise<boolean>((resolve) => (finish_load = resolve)), on_idle_: flow.release, hold_first_: flow.hold_first_, drop_held_: flow.drop_held_, show_error_: assert.fail, set_mode_: () => {} });
  flow.set_matcher_(
    create_matcher({
      format_version: COMPILED_KEYMAP_VERSION, mode_indicator: "always", which_key_delay_ms: 0, toast_ms: 3000, toast_error_ms: 6000,
      modes: { item: { kind: "branch", children: { "<Enter>": { kind: "leaf", steps: [bundle_step("t.bundled")] } } } },
    }),
  );
  for (const repeat of [false, true, true, false]) flow.handle_token_("<Enter>", repeat);
  assert.equal(seen.length, 0);
  api.register_handler_("t.bundled", (_args, repeat) => void seen.push(repeat));
  finish_load(true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(seen, [false, true, true, false]);
});

test("a bundle command gets the repeat flag of its own run, and a run with none gets false", async () => {
  const seen: unknown[] = [];
  api.register_handler_("t.flagged", (_args, repeat) => void seen.push(repeat));
  await run_content_steps([bundle_step("t.flagged")], undefined, true);
  await run_in_order([{ id: "t.flagged", bundle: "item_act" }]);
  await run_in_order([{ id: "t.flagged", bundle: "item_act" }], true);
  await run_content_steps([bundle_step("t.flagged")], undefined);
  assert.deepEqual(seen, [true, false, true, false]);
});

// A binding with a background step reaches the page through the router, which does not hold the repeats behind the press.
test("a routed press and its repeat that wait for the same bundle each keep their own flag", async () => {
  let finish_load!: (loaded: boolean) => void;
  const seen: unknown[] = [];
  bundles.connect({ request_bundle_: () => new Promise<boolean>((resolve) => (finish_load = resolve)), on_idle_: () => {}, hold_first_: () => {}, drop_held_: () => {}, show_error_: assert.fail, set_mode_: () => {} });
  const routed = [undefined, true, undefined].map((repeat) => run_in_order([{ id: "t.routed", bundle: "site_actions" }], repeat));
  api.register_handler_("t.routed", (_args, repeat) => void seen.push(repeat));
  finish_load(true);
  await Promise.all(routed);
  assert.deepEqual(seen, [false, true, false]);
});
