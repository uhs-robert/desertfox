import assert from "node:assert/strict";
import { test } from "node:test";
import type { BundleHandler } from "../../src/content/bundle_host.ts";

const handlers = new Map<string, BundleHandler>();
const asked: unknown[] = [];
const host: Record<string, unknown> = { register_handler_: (id: string, run: BundleHandler) => handlers.set(id, run), get_mode: () => mode };
const runtime: { in_panel?: boolean; sendMessage: (message: unknown) => Promise<unknown> } = { sendMessage: (message: unknown) => (asked.push(message), new Promise(() => {})) };
let mode = "caret";

test("help.whichkey asks for the keys of the mode the host reports", async () => {
  Object.assign(globalThis, {
    location: { href: "https://a.test/page" },
    window: { addEventListener: () => {}, desertfox_host: host },
    browser: { runtime },
  });
  const fake_window = (globalThis as unknown as { window: { top?: unknown } }).window;
  fake_window.top = fake_window;
  await import("../../src/content/whichkey/main.ts");
  handlers.get("help.whichkey")!({});
  mode = "visual";
  handlers.get("help.whichkey")!({});
  assert.deepEqual(asked, [
    { type: "list_keys", mode: "caret", prefix: [], url: "https://a.test/page" },
    { type: "read_repeat_preview" },
    { type: "list_keys", mode: "visual", prefix: [], url: "https://a.test/page" },
    { type: "read_repeat_preview" },
  ]);
});

test("in another add-on's panel the bundle asks for no list and draws none: a prefix does nothing, and help.whichkey and the one-shot normal prefix ask the module's list over the page and mark it for Escape", async () => {
  asked.length = 0;
  runtime.in_panel = true;
  const relayed = { type: "relay", to: "top", id: "help.whichkey", args: {} };
  handlers.get("whichkey")!({ prefix: { mode: "normal", typed_: ["g"] }, delay_ms: 1, skip: [] });
  handlers.get("whichkey")!({ prefix: { mode: "normal", typed_: [] }, delay_ms: 0, skip: [] });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(asked, [], "a typed prefix, and the root with which-key off");
  handlers.get("help.whichkey")!({});
  assert.deepEqual(asked, [relayed]);
  assert.equal(host.root_listed_, true);
  host.root_listed_ = false;
  handlers.get("whichkey")!({ prefix: { mode: "normal", typed_: [] }, at_once: true, delay_ms: 1, skip: [] });
  assert.deepEqual(asked, [relayed, relayed]);
  assert.equal(host.root_listed_, true);
  delete runtime.in_panel;
});
