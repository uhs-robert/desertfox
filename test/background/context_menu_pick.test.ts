import assert from "node:assert/strict";
import { test } from "node:test";
import { open_picked_menu } from "../../src/background/context_menu_pick.ts";
import { CONTEXT_MENU_UNCONFIRMED } from "../../src/shared/browser_module_protocol.ts";
import type { CallResult } from "../../src/background/browser_module_call.ts";

const MODULE = { level: 12, off: [] };

function pick(hello: { level: number; off: string[] } | undefined, result: CallResult) {
  const calls: unknown[] = [];
  const deps = { read_hello: () => Promise.resolve(hello as never), call: (kind: string, args: unknown) => (calls.push([kind, args]), Promise.resolve(result)) };
  return { calls, run: () => open_picked_menu(deps, 7, 3, 10.5, 20) };
}

test("a pick asks the module for the menu at the frame's point and reports an opened menu", async () => {
  const page = pick(MODULE, { ok: true });
  assert.deepEqual(await page.run(), { ok: true });
  assert.deepEqual(page.calls, [["context_menu.open", { tab_id: 7, frame_id: 3, x: 10.5, y: 20 }]]);
});

test("a module that is off or too old gets no request and the page falls back", async () => {
  for (const hello of [undefined, { level: 11, off: [] }, { level: 12, off: ["context-menu"] }]) {
    const page = pick(hello, { ok: true });
    assert.equal(((await page.run()) as { fall_back?: boolean }).fall_back, true);
    assert.deepEqual(page.calls, []);
  }
});

test("a refusal lets the page fall back, and an unanswered request does not", async () => {
  assert.deepEqual(await pick(MODULE, { ok: false, error: "Firefox protects this page" }).run(), { ok: false, message: "Firefox protects this page", fall_back: true });
  assert.deepEqual(await pick(MODULE, { ok: false, error: CONTEXT_MENU_UNCONFIRMED }).run(), { ok: false, message: CONTEXT_MENU_UNCONFIRMED, fall_back: false });
  assert.deepEqual(await pick(MODULE, { ok: false, error: "Needs the browser module", unanswered: true }).run(), { ok: false, message: "Needs the browser module", fall_back: false });
});

test("a message with no tab, frame or number point sends nothing", async () => {
  const calls: unknown[] = [];
  const deps = { read_hello: () => Promise.resolve(MODULE as never), call: () => (calls.push(1), Promise.resolve({ ok: true } as CallResult)) };
  for (const [tab, frame, x, y] of [[undefined, 0, 1, 1], [1, undefined, 1, 1], [1, 0, "1", 1], [1, 0, 1, NaN]] as const) assert.equal((await open_picked_menu(deps, tab, frame, x, y)).ok, false);
  assert.deepEqual(calls, []);
});
