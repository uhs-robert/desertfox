import assert from "node:assert/strict";
import { test } from "node:test";

const listeners: ((message: { type: string }) => unknown)[] = [];
const root = { scrollWidth: 2000, scrollHeight: 3000, clientWidth: 800, clientHeight: 600 };
const style = { direction: "ltr", writingMode: "horizontal-tb" };
const page = { location: { href: "https://app.test/" }, document: { hidden: false }, performance: { now: () => 0 }, addEventListener: () => undefined, top: undefined as unknown, desertfox_host: { register_handler_: () => undefined, scroll_box_: () => ({ scrollLeft: 0, scrollTop: 0 }) } };
page.top = page;
Object.assign(globalThis, {
  window: page,
  location: page.location,
  document: { scrollingElement: root, documentElement: root, body: {} },
  getComputedStyle: () => style,
  browser: { runtime: { sendMessage: async () => undefined, onMessage: { addListener: (listener: (message: { type: string }) => unknown) => void listeners.push(listener) } } },
});
await import("../../src/content/page/main.ts");

test("the page rect starts at the corner its writing mode overflows away from", async () => {
  for (const [writingMode, direction, x, y] of [
    ["horizontal-tb", "ltr", 0, 0],
    ["horizontal-tb", "rtl", -1200, 0],
    ["vertical-rl", "ltr", -1200, 0],
    ["vertical-rl", "rtl", -1200, -2400],
    ["vertical-lr", "ltr", 0, 0],
    ["vertical-lr", "rtl", 0, -2400],
    ["sideways-rl", "ltr", -1200, 0],
    ["sideways-rl", "rtl", -1200, -2400],
    ["sideways-lr", "ltr", 0, -2400],
    ["sideways-lr", "rtl", 0, 0],
  ] as const) {
    Object.assign(style, { writingMode, direction });
    assert.deepEqual(await listeners[0]!({ type: "get_page_rect" }), { x, y, width: 2000, height: 3000 }, `${writingMode} ${direction}`);
  }
});
