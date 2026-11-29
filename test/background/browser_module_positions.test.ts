import assert from "node:assert/strict";
import { test } from "node:test";
import { RuntimeRefusal } from "../../src/shared/command.ts";
import { create_page_position } from "../../src/background/browser_module_positions.ts";
import { create_jump_step } from "../../src/background/jump_step.ts";
import { create_jump_store } from "../../src/background/jump_store.ts";
import type { JumpArea } from "../../src/background/jump_store.ts";
import { answer_mark_request, answer_mark_step, create_mark_store } from "../../src/background/mark_store.ts";
import type { MarkArea, MarkSender } from "../../src/background/mark_store.ts";
import { MAX_POSITION_PIXELS, MAX_POSITION_STEPS } from "../../src/shared/browser_module_protocol.ts";
import type { ModuleArgs } from "../../src/shared/browser_module_protocol.ts";

function fake_area() {
  const values = new Map<string, unknown>();
  return {
    get: async (key: string) => Object.fromEntries(values.has(key) ? [[key, structuredClone(values.get(key))]] : []),
    set: async (items: Record<string, unknown>) => void Object.entries(items).forEach(([key, value]) => values.set(key, structuredClone(value))),
    remove: async (key: string) => void values.delete(key),
  };
}

const PAGE = "about:preferences#general";
const tabs = new Map<number, MarkSender>([
  [4, { id: 4, window_id: 1, url: PAGE, incognito: false, frame_id: 0 }],
  [5, { id: 5, window_id: 1, url: "https://web.test/doc", incognito: false, frame_id: 0 }],
  [6, { id: 6, window_id: 2, url: "about:addons", incognito: true, frame_id: 0 }],
  [7, { id: 7, window_id: 1, incognito: false, frame_id: 0 }],
]);

// The real mark store and jump list over fake storage. Only the tab list, the clock and the browser's tab moves are stubs.
function make(same_tab_global_target?: { x: number; y: number }) {
  const local = fake_area();
  const session = fake_area();
  const marks = create_mark_store({ local: () => local as unknown as MarkArea, session: () => session as unknown as MarkArea, now: () => 1 });
  const jumps = create_jump_store({ session: () => session as unknown as JumpArea });
  const refusals: string[] = [];
  const answer_jump = create_jump_step({
    store: jumps,
    list_tabs: async () => [],
    activate_tab: async () => undefined,
    focus_window: async () => undefined,
    navigate: async () => undefined,
    watch: () => ({ navigated: () => false, stop: () => {}, done: new Promise(() => {}) }) as never,
    push_jump: async () => undefined,
    show_refusal: async (_tab_id, message) => void refusals.push(message),
  });
  const global_jumps: string[] = [];
  const handler_pushes: number[] = [];
  const clock = { at: 0 };
  const handler = create_page_position({
    tab_of: async (tab_id) => tabs.get(tab_id),
    answer_mark: (request, tab) => answer_mark_request(marks, request, tab, async (jump) => (global_jumps.push(jump.key), { ok: true, ...same_tab_global_target })),
    answer_step: (request, tab) => answer_mark_step(marks, request, tab),
    answer_jump: (request, tab) => {
      if (request.type === "jump_push") handler_pushes.push(request.y);
      return answer_jump(request, tab);
    },
    now: () => clock.at,
  });
  // The tests say x and y for the offset, and the request names them left and top.
  const named = (args: Partial<Record<string, string | number>>) => {
    const { x, y, ...rest } = args;
    return { ...rest, ...(x !== undefined && { left: x }), ...(y !== undefined && { top: y }) };
  };
  const run = (args: Partial<Record<string, string | number>>): Promise<string | undefined> => handler({ tab_id: 4, left: 0, top: 0, ...named(args) } as ModuleArgs);
  const where = async (args: Partial<Record<string, string | number>>) => {
    const value = await run(args);
    if (value === undefined) return undefined;
    const { left, top } = JSON.parse(value);
    return { x: left, y: top };
  };
  return { run, where, clock, global_jumps, handler_pushes, refusals, marks };
}

test("a mark set and jumped to comes back as the scroll offset, and a jump keeps the place it left as the previous position", async () => {
  const { run, where } = make();
  assert.equal(await run({ op: "mark.set", key: "a", y: 500 }), undefined);
  assert.deepEqual(await where({ op: "mark.jump", key: "a", y: 20 }), { x: 0, y: 500 });
  assert.deepEqual(await where({ op: "mark.jump", key: "'", y: 500 }), { x: 0, y: 20 });
  assert.deepEqual(await where({ op: "mark.jump", key: "`", y: 20 }), { x: 0, y: 500 });
});

test("the address comes from the tab, so a mark belongs to the page and not to the hash", async () => {
  const { run, where, marks } = make();
  await run({ op: "mark.set", key: "b", y: 300, x: 7 });
  assert.deepEqual(await marks.items("about:preferences", false), [{ key: "b", x: 7, y: 300 }]);
  assert.deepEqual(await where({ op: "mark.jump", key: "b" }), { x: 7, y: 300 });
});

test("a mark of a private tab stays in the private store", async () => {
  const { run, marks } = make();
  await run({ tab_id: 6, op: "mark.set", key: "a", y: 40 });
  assert.deepEqual(await marks.items("about:addons", false), []);
  assert.deepEqual(await marks.items("about:addons", true), [{ key: "a", x: 0, y: 40 }]);
});

test("a global mark needs a web page and a jump to one passes to the global jump", async () => {
  const { run, where, global_jumps } = make();
  await assert.rejects(run({ op: "mark.set", key: "A", y: 5 }), /web page/);
  assert.equal(await run({ tab_id: 5, op: "mark.set", key: "A", y: 5 }), undefined);
  assert.equal(await where({ tab_id: 5, op: "mark.jump", key: "A" }), undefined);
  assert.deepEqual(global_jumps, ["A"]);
});

test("a global mark jump on the same tab leaves the jump record to the global jump", async () => {
  const { run, where, handler_pushes } = make({ x: 0, y: 5 });
  await run({ tab_id: 5, op: "mark.set", key: "A", y: 5 });
  assert.deepEqual(await where({ tab_id: 5, op: "mark.jump", key: "A", y: 40 }), { x: 0, y: 5 });
  assert.deepEqual(handler_pushes, []);
});

test("a step goes to the next or previous mark by position, with a count, and refuses at the end", async () => {
  const { run, where } = make();
  for (const [key, y] of [["a", 100], ["b", 200], ["c", 300]] as const) await run({ op: "mark.set", key, y });
  assert.deepEqual(await where({ op: "mark.next", steps: 1, y: 0 }), { x: 0, y: 100 });
  assert.deepEqual(await where({ op: "mark.next", steps: 2, y: 0 }), { x: 0, y: 200 });
  assert.deepEqual(await where({ op: "mark.prev", steps: 9, y: 400 }), { x: 0, y: 100 });
  await assert.rejects(run({ op: "mark.next", steps: 1, y: 300 }), /No next mark/);
});

test("a mark jump and a mark step record the place they leave, so <C-o> comes back to it", async () => {
  const { run, where } = make();
  await run({ op: "mark.set", key: "a", y: 500 });
  await run({ op: "mark.jump", key: "a", y: 20 });
  assert.deepEqual(await where({ op: "jump.older", steps: 1, y: 500 }), { x: 0, y: 20 });
  await run({ op: "mark.set", key: "b", y: 900 });
  await run({ op: "mark.next", steps: 1, y: 500 });
  assert.deepEqual(await where({ op: "jump.older", steps: 1, y: 900 }), { x: 0, y: 500 });
});

test("a refused mark jump records no place", async () => {
  const { run } = make();
  await assert.rejects(run({ op: "mark.jump", key: "z", y: 20 }), /No mark z/);
  await assert.rejects(run({ op: "jump.older", steps: 1, y: 20 }), /No older jump/);
});

test("a pushed place is what <C-o> goes back to, and <C-i> comes forward again", async () => {
  const { run, where } = make();
  await run({ op: "jump.push", y: 0 });
  await run({ op: "jump.push", y: 400 });
  assert.deepEqual(await where({ op: "jump.older", steps: 1, y: 900 }), { x: 0, y: 400 });
  assert.deepEqual(await where({ op: "jump.older", steps: 1, y: 400 }), { x: 0, y: 0 });
  assert.deepEqual(await where({ op: "jump.newer", steps: 1, y: 0 }), { x: 0, y: 400 });
});

test("the module's fields are checked again, and a bad request touches no store", async () => {
  const { run, marks } = make();
  const bad: [Partial<Record<string, string | number>>, RegExp][] = [
    [{ op: "mark.set", key: "ab" }, /mark key/],
    [{ op: "mark.set", key: "'" }, /mark key/],
    [{ op: "mark.set" }, /mark key/],
    [{ op: "mark.jump", key: "1" }, /mark key/],
    [{ op: "mark.next", steps: 0 }, /step count/],
    [{ op: "mark.next", steps: MAX_POSITION_STEPS + 1 }, /step count/],
    [{ op: "jump.older", steps: 1.5 }, /step count/],
    [{ op: "mark.set", key: "a", x: MAX_POSITION_PIXELS + 1 }, /offset/],
    [{ op: "mark.set", key: "a", y: -MAX_POSITION_PIXELS - 1 }, /offset/],
    [{ op: "mark.set", key: "a", y: 1.5 }, /offset/],
    [{ op: "mark.set", key: "a", y: Number.NaN }, /offset/],
    [{ op: "mark.set", key: "a", tab_id: 99 }, /gone/],
    [{ op: "mark.set", key: "a", tab_id: 7 }, /gone/],
    [{ op: "delete.all" }, /./],
  ];
  for (const [args, problem] of bad) await assert.rejects(run(args), problem, JSON.stringify(args));
  assert.deepEqual(await marks.items(PAGE, false), []);
});

test("requests past the rate are refused until the window passes", async () => {
  const { run, clock } = make();
  for (let each = 0; each < 20; each++) await run({ op: "mark.set", key: "a", y: each * 100 });
  // A refusal, so a macro replay stops with its text and never drops the key in silence.
  await assert.rejects(run({ op: "mark.set", key: "a", y: 5000 }), (error) => error instanceof RuntimeRefusal && /Too many mark and jump keys/.test(error.message));
  assert.equal(await run({ op: "jump.push", y: 5000 }), undefined, "a scroll key's jump has a budget of its own");
  clock.at = 1000;
  assert.equal(await run({ op: "mark.set", key: "a", y: 5000 }), undefined);
});

test("the jumps a scroll key leaves count apart from the mark and jump keys, with a budget of their own", async () => {
  const { run } = make();
  for (let each = 0; each < 100; each++) await run({ op: "jump.push", y: each * 10 });
  await assert.rejects(run({ op: "jump.push", y: 5000 }), (error) => error instanceof RuntimeRefusal && /Too many jumps/.test(error.message));
  assert.equal(await run({ op: "mark.set", key: "a", y: 5 }), undefined, "a mark key still has its budget");
});
