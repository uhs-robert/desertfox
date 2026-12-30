import assert from "node:assert/strict";
import { test } from "node:test";
import "../../src/background/command_modules.ts";
import { MAX_COUNT } from "../../src/shared/browser_module_protocol.ts";
import { MAX_STEPPED_HISTORY, MODULE_HISTORY_UNANSWERED, make_page_history_handlers } from "../../src/commands/page.ts";
import type { PageHistoryDeps } from "../../src/commands/page.ts";
import type { CommandContext } from "../../src/shared/command.ts";
import { RuntimeRefusal } from "../../src/shared/command.ts";
import { registry } from "../../src/shared/registry/builtin.ts";

const CTX: CommandContext = { tab_id: 7, window_id: 3, frame_id: 0, mode: "normal" };
const counted = (count: number, frame_id = 0): CommandContext => ({ ...CTX, frame_id, count });

function fake(over: Partial<PageHistoryDeps> = {}) {
  const log: string[] = [];
  const deps: PageHistoryDeps = {
    module_can_jump: async () => false,
    module_jump: async (tab_id, steps) => (log.push(`module ${steps} ${tab_id}`), "done" as const),
    step: async (tab_id, direction) => void log.push(`step ${direction} ${tab_id}`),
    can_jump: async () => true,
    jump: async (tab_id, direction, steps) => (log.push(`jump ${direction} ${steps} ${tab_id}`), { ok: true }),
    ...over,
  };
  return { log, handlers: make_page_history_handlers(deps) };
}

test("both commands count themselves", () => {
  for (const id of ["page.back", "page.forward"]) assert.equal(registry.get(id)!.counts_itself, true);
});

test("no count and a count of 1 step once and never ask the page", async () => {
  const { log, handlers } = fake({ can_jump: async () => assert.fail("asked") });
  await handlers.back(CTX);
  await handlers.forward(counted(1));
  assert.deepEqual(log, ["step back 7", "step forward 7"]);
});

test("a count above 1 asks the page for one jump and does not step", async () => {
  const { log, handlers } = fake();
  await handlers.back(counted(3));
  await handlers.forward(counted(4));
  assert.deepEqual(log, ["jump back 3 7", "jump forward 4 7"]);
});

test("a count from a child frame still asks for the tab's jump once", async () => {
  const { log, handlers } = fake();
  await handlers.back(counted(2, 5));
  assert.deepEqual(log, ["jump back 2 7"]);
});

test("a page with no script to take the jump steps once per count", async () => {
  const { log, handlers } = fake({ can_jump: async () => false });
  await handlers.back(counted(3));
  assert.deepEqual(log, ["step back 7", "step back 7", "step back 7"]);
});

test("a huge count steps at most the history cap in the fallback", async () => {
  const { log, handlers } = fake({ can_jump: async () => false });
  await handlers.forward(counted(1_000_000_000));
  assert.equal(log.length, MAX_STEPPED_HISTORY);
});

test("a jump with no answer, because the page left, neither steps nor throws", async () => {
  const { log, handlers } = fake({ jump: async (tab_id, direction, steps) => (log.push(`jump ${direction} ${steps} ${tab_id}`), undefined) });
  await handlers.back(counted(3));
  assert.deepEqual(log, ["jump back 3 7"]);
});

test("a refusal from the page reaches the user and does not step", async () => {
  const { log, handlers } = fake({ jump: async () => ({ ok: false, message: "needs page" }) });
  await assert.rejects(() => handlers.back(counted(3)), (error: unknown) => error instanceof RuntimeRefusal && error.message === "needs page");
  assert.deepEqual(log, []);
});

test("a stepping failure ends the count", async () => {
  let steps = 0;
  const { handlers } = fake({ can_jump: async () => false, step: async () => { if (++steps === 2) throw new Error("no page"); } });
  await assert.rejects(() => handlers.back(counted(5)), /no page/);
  assert.equal(steps, 2);
});

test("a tab id is required", async () => {
  const { handlers } = fake();
  await assert.rejects(() => handlers.back({ ...counted(3), tab_id: undefined }));
});

test("the browser deps ask frame 0 only, and keep a locked or script-less page on stepping", async () => {
  const { browser_page_history_deps: deps } = await import("../../src/commands/page.ts");
  const sent: { message: { type: string; invocations?: unknown[] }; options: unknown }[] = [];
  let ping_ok = true;
  Object.assign(globalThis, {
    browser: {
      tabs: {
        sendMessage: async (_tab: number, message: { type: string; invocations?: unknown[] }, options: unknown) => {
          if (message.type === "ping") {
            if (!ping_ok) throw new Error("no receiver");
            return true;
          }
          sent.push({ message, options });
          return { ok: true };
        },
      },
    },
  });
  assert.equal(await deps.can_jump(7), true);
  assert.deepEqual(await deps.jump(7, "forward", 4), { ok: true });
  assert.deepEqual(sent[0]!.options, { frameId: 0 });
  assert.deepEqual(sent[0]!.message.invocations, [{ id: "page.history_go", args: { direction: "forward", steps: 4 }, bundle: "page" }]);
  ping_ok = false;
  assert.equal(await deps.can_jump(7), false);
  Object.assign(globalThis, { browser: { tabs: { sendMessage: async () => { throw new Error("Message manager disconnected"); } } } });
  assert.equal(await deps.jump(7, "back", 3), undefined);
});

test("with the module's jump, a count above 1 goes through it on every page, signed by direction, and nothing else runs", async () => {
  const { log, handlers } = fake({ module_can_jump: async () => true, can_jump: async () => assert.fail("asked the page"), step: async () => assert.fail("stepped") });
  await handlers.back(counted(3));
  await handlers.forward(counted(4, 5));
  assert.deepEqual(log, ["module -3 7", "module 4 7"]);
});

test("a count of 1 stays on the native step even with the module's jump", async () => {
  const { log, handlers } = fake({ module_can_jump: async () => true });
  await handlers.back(counted(1));
  assert.deepEqual(log, ["step back 7"]);
});

test("a count past MAX_COUNT asks the module for MAX_COUNT, which it clamps to the end", async () => {
  const { log, handlers } = fake({ module_can_jump: async () => true });
  await handlers.back(counted(MAX_COUNT * 5));
  assert.deepEqual(log, [`module -${MAX_COUNT} 7`]);
});

test("a module that refuses leaves the count to the page route, then to stepping", async () => {
  const refused = fake({ module_can_jump: async () => true, module_jump: async () => "refused" });
  await refused.handlers.back(counted(3));
  assert.deepEqual(refused.log, ["jump back 3 7"]);
  const locked = fake({ module_can_jump: async () => true, module_jump: async () => "refused", can_jump: async () => false });
  await locked.handlers.forward(counted(2));
  assert.deepEqual(locked.log, ["step forward 7", "step forward 7"]);
});

test("a module that does not answer ends the count with a refusal and moves nothing else, since its jump may have happened", async () => {
  const { log, handlers } = fake({ module_can_jump: async () => true, module_jump: async () => "unanswered", can_jump: async () => assert.fail("asked the page"), step: async () => assert.fail("stepped") });
  await assert.rejects(() => handlers.back(counted(3)), (error: unknown) => error instanceof RuntimeRefusal && error.message === MODULE_HISTORY_UNANSWERED);
  assert.deepEqual(log, []);
});

test("without the feature in the hello the module is never asked", async () => {
  const { log, handlers } = fake({ module_jump: async () => assert.fail("asked the module") });
  await handlers.back(counted(2));
  assert.deepEqual(log, ["jump back 2 7"]);
});

test("the browser deps ask the module with a signed step count and tell done, refused and unanswered apart", async () => {
  const { browser_page_history_deps: deps } = await import("../../src/commands/page.ts");
  const { browser_module_call } = await import("../../src/background/browser_module_call.ts");
  const calls: unknown[] = [];
  const original = browser_module_call.call;
  try {
    browser_module_call.call = async (kind, args) => (calls.push([kind, args]), { ok: true });
    assert.equal(await deps.module_jump(7, -3), "done");
    browser_module_call.call = async () => ({ ok: false, error: "The tab that asked is gone" });
    assert.equal(await deps.module_jump(7, 2), "refused");
    browser_module_call.call = async () => ({ ok: false, error: "Needs the browser module", unanswered: true });
    assert.equal(await deps.module_jump(7, 2), "unanswered");
  } finally {
    browser_module_call.call = original;
  }
  assert.deepEqual(calls, [["page_history.go", { tab_id: 7, steps: -3 }]]);
});
