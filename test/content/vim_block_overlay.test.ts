// The drawn block of `vim_block/overlay.ts`: one tinted rectangle per rectangle of each row's text, clipped to the box, and nothing when the mirror does not fit the box.

import assert from "node:assert/strict";
import { test } from "node:test";
import { clip_rect, create_block_overlay } from "../../src/content/vim_block/overlay.ts";

test("a rectangle is cut to the clip and dropped when nothing is left", () => {
  const clip = { left: 10, top: 10, right: 50, bottom: 30 };
  assert.deepEqual(clip_rect({ left: 0, top: 12, right: 20, bottom: 24 }, clip), { left: 10, top: 12, right: 20, bottom: 24 });
  assert.deepEqual(clip_rect({ left: 40, top: 5, right: 80, bottom: 20 }, clip), { left: 40, top: 10, right: 50, bottom: 20 });
  assert.equal(clip_rect({ left: 60, top: 12, right: 80, bottom: 24 }, clip), undefined);
  assert.equal(clip_rect({ left: 10, top: 30, right: 50, bottom: 40 }, clip), undefined);
});

function install_fake_page(options: { mirror_height: number; field_width?: number }) {
  const cells: Record<string, string>[] = [];
  let open = false;
  const node = (): Record<string, unknown> => ({
    style: {} as Record<string, string>,
    textContent: "",
    firstChild: { nodeType: 3 },
    scrollTop: 0,
    scrollLeft: 0,
    scrollHeight: options.mirror_height,
    parentElement: null,
    attachShadow: () => ({ append: () => undefined }),
    setAttribute: () => undefined,
    getAttribute: () => "0",
    getBoundingClientRect: () => ({ left: 10, top: 10, right: 50, bottom: 30, width: 40, height: 20 }),
    matches: () => open,
    showPopover: () => (open = true),
    hidePopover: () => (open = false),
    dispatchEvent: () => undefined,
    replaceChildren: (...children: { style: Record<string, string> }[]) => (cells.length = 0, cells.push(...children.map((child) => child.style))),
  });
  const root = { append: (child: { parentElement?: unknown }) => (child.parentElement = root), querySelector: () => ({}), querySelectorAll: () => (host ? [host] : []) };
  let host: unknown;
  Object.assign(globalThis, {
    document: {
      documentElement: root,
      createElement: () => (host === undefined ? (host = node()) : node()),
      createRange: () => ({ setStart: () => undefined, setEnd: () => undefined, getClientRects: () => [{ left: 5, top: 12, right: 30, bottom: 24 }, { left: 30, top: 40, right: 45, bottom: 52 }] }),
    },
    getComputedStyle: () => ({ getPropertyValue: () => "", borderLeftWidth: "1px", borderTopWidth: "1px" }),
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => undefined,
  });
  const field = { value: "ab\ncd", isConnected: true, scrollHeight: 20, scrollTop: 0, scrollLeft: 0, clientWidth: 38, clientHeight: 18, offsetWidth: options.field_width ?? 40, getBoundingClientRect: () => ({ left: 10, top: 10, width: 40, height: 20 }) };
  return { cells, field: field as unknown as HTMLTextAreaElement, is_open: () => open };
}

test("each row part draws its clipped rectangles over the box, and clear hides them", () => {
  const page = install_fake_page({ mirror_height: 20 });
  const overlay = create_block_overlay();
  overlay.show_(page.field, [[0, 1]]);
  assert.equal(page.is_open(), true);
  assert.equal(page.cells.length, 1, "the second rectangle is below the box and clipped away");
  assert.match(page.cells[0]!.cssText!, /left: 10px; top: 12px; width: 20px; height: 12px/);
  overlay.clear_();
  assert.equal(page.is_open(), false);
  assert.equal(page.cells.length, 0);
});

test("a mirror that wraps to another height and a scaled box draw nothing", () => {
  const wrapped = install_fake_page({ mirror_height: 60 });
  create_block_overlay().show_(wrapped.field, [[0, 1]]);
  assert.equal(wrapped.cells.length, 0);
  assert.equal(wrapped.is_open(), false);
  const scaled = install_fake_page({ mirror_height: 20, field_width: 80 });
  create_block_overlay().show_(scaled.field, [[0, 1]]);
  assert.equal(scaled.is_open(), false);
});
