import assert from "node:assert/strict";
import { test } from "node:test";
import { bundles } from "../../src/content/bundles.ts";
import { content_handlers } from "../../src/content/handler_map.ts";
import { run_content_invocation } from "../../src/content/run_content.ts";

type Scroll = { top: number; left: number };

// A page with one scrolling root. Records the scrolls that content.js makes itself, which is what the item finder's fallback does when the item bundle refuses.
function with_page(load: () => Promise<boolean>, body: (scrolls: Scroll[]) => Promise<void>): Promise<void> {
  const scrolls: Scroll[] = [];
  const root = { scrollTop: 0, scrollWidth: 800, clientWidth: 800, scrollHeight: 4000, clientHeight: 800, scrollBy: (options: Scroll) => void scrolls.push(options) };
  const saved = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", { configurable: true, value: { scrollingElement: root, documentElement: root, body: {}, activeElement: null, querySelectorAll: () => [] } });
  bundles.connect({ request_bundle_: load, on_idle_: () => {}, hold_first_: () => {}, drop_held_: () => {}, set_mode_: () => {}, show_error_: () => {} });
  return body(scrolls).finally(() => {
    if (saved) Object.defineProperty(globalThis, "document", saved);
    else delete (globalThis as { document?: unknown }).document;
  });
}

const item_step = (args: Record<string, unknown>) => run_content_invocation({ id: "page.item", bundle: "item", args }, "repeat");

test("with no selector, a bundle that cannot load scrolls 50 px per count instead of failing", () =>
  with_page(async () => false, async (scrolls) => {
    assert.deepEqual(await item_step({ direction: "down", times: 2 }), { ok: true });
    assert.deepEqual(await item_step({ direction: "up" }), { ok: true });
    assert.deepEqual(scrolls.map((scroll) => scroll.top), [100, -50]);
  }));

test("a bundle that loads but registers no handler scrolls too", () =>
  with_page(async () => true, async (scrolls) => {
    assert.deepEqual(await item_step({ direction: "down" }), { ok: true });
    assert.deepEqual(scrolls.map((scroll) => scroll.top), [50]);
  }));

test("h and l scroll sideways when the bundle cannot load", () =>
  with_page(async () => false, async (scrolls) => {
    assert.deepEqual(await item_step({ direction: "left" }), { ok: true });
    assert.deepEqual(await item_step({ direction: "right", times: 2 }), { ok: true });
    assert.deepEqual(scrolls.map((scroll) => scroll.left), [-50, 100]);
  }));

// Stands in for the scroll.to handler and records the percent and axis it is given.
async function with_scroll_to(body: (calls: unknown[]) => Promise<void>): Promise<void> {
  const calls: unknown[] = [];
  const handler = content_handlers["scroll.to"]!;
  const saved = handler.run;
  handler.run = (args) => void calls.push([args.percent, args.axis]);
  try {
    await body(calls);
  } finally {
    handler.run = saved;
  }
}

test("a row that names a selector keeps the refusal, down and up scroll, and the ends do not", () =>
  with_page(async () => false, async (scrolls) => {
    assert.equal((await item_step({ selector: "li", direction: "down" })).ok, false);
    assert.equal((await item_step({ selector: "li", direction: "first" })).ok, false);
    assert.equal((await item_step({ selector: "li", direction: "last" })).ok, false);
    assert.deepEqual(scrolls, []);
  }));

test("with no selector, first and last scroll to the top and bottom when the bundle cannot load", () =>
  with_page(async () => false, () =>
    with_scroll_to(async (calls) => {
      assert.deepEqual(await item_step({ direction: "first" }), { ok: true });
      assert.deepEqual(await item_step({ direction: "last" }), { ok: true });
      assert.deepEqual(calls, [[0, "y"], [100, "y"]]);
    })));

test("with no selector, first and last scroll when the bundle refuses because it found no item, and not when it lands", () =>
  with_page(async () => true, () =>
    with_scroll_to(async (calls) => {
      bundles.api.register_handler_("page.item", () => ({ ok: false, message: "No item" }));
      assert.deepEqual(await item_step({ direction: "last" }), { ok: true });
      assert.deepEqual(calls, [[100, "y"]]);
      bundles.api.register_handler_("page.item", () => undefined);
      assert.deepEqual(await item_step({ direction: "first" }), { ok: true });
      assert.deepEqual(calls, [[100, "y"]]);
    })));

test("a handler that fails scrolls, and one that finishes does not", () =>
  with_page(async () => true, async (scrolls) => {
    bundles.api.register_handler_("page.item", () => ({ ok: false, message: "No next item" }));
    assert.deepEqual(await item_step({ direction: "down" }), { ok: true });
    assert.deepEqual(scrolls.map((scroll) => scroll.top), [50]);
    bundles.api.register_handler_("page.item", () => undefined);
    assert.deepEqual(await item_step({ direction: "down" }), { ok: true });
    assert.deepEqual(scrolls.map((scroll) => scroll.top), [50]);
  }));
