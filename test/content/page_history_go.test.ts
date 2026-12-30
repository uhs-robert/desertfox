import assert from "node:assert/strict";
import { test } from "node:test";
import { go_in_history } from "../../src/content/page/history_go.ts";

function history(length: number) {
  const went: number[] = [];
  return { length, go: (delta: number) => void went.push(delta), went };
}

test("back goes one jump of minus the count, forward of plus", () => {
  const view = history(10);
  go_in_history(view, "back", 3);
  go_in_history(view, "forward", 4);
  assert.deepEqual(view.went, [-3, 4]);
});

test("a count past the history shortens to length minus one", () => {
  const view = history(5);
  go_in_history(view, "back", 9);
  go_in_history(view, "forward", 1_000_000_000);
  assert.deepEqual(view.went, [-4, 4]);
});

test("a history of one entry, or a count that is not a count, goes nowhere", () => {
  const view = history(1);
  go_in_history(view, "back", 3);
  const longer = history(5);
  go_in_history(longer, "back", 0);
  go_in_history(longer, "back", Number.NaN);
  go_in_history(longer, "back", undefined as unknown as number);
  assert.deepEqual([...view.went, ...longer.went], []);
});

test("a fraction rounds down", () => {
  const view = history(9);
  go_in_history(view, "back", 2.9);
  assert.deepEqual(view.went, [-2]);
});

test("the page bundle registers the jump on the content script's own history", async () => {
  const handlers: Record<string, (args: Record<string, unknown>) => unknown> = {};
  const view = history(6);
  const page = { location: { href: "https://app.test/" }, addEventListener: () => undefined, top: undefined as unknown, desertfox_host: { register_handler_: (id: string, run: (args: Record<string, unknown>) => unknown) => void (handlers[id] = run), scroll_box_: () => ({}) } };
  page.top = page;
  Object.assign(globalThis, { window: page, location: page.location, history: view, document: {}, browser: { runtime: { sendMessage: async () => undefined, onMessage: { addListener: () => undefined } } } });
  await import("../../src/content/page/main.ts");
  handlers["page.history_go"]!({ direction: "back", steps: 3 });
  assert.deepEqual(view.went, [-3]);
});
