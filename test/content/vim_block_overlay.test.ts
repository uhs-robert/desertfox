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

let mirror_writes = 0;
// A style whose cssText write is counted, so a test sees how often the mirror is rebuilt.
const counted_style = (): Record<string, string> => {
  let text = "";
  return {
    get cssText() {
      return text;
    },
    set cssText(next: string) {
      mirror_writes++;
      text = next;
    },
  } as Record<string, string>;
};

function install_fake_page(options: { mirror_height: number; field_width?: number; field_height?: number; transform?: string }) {
  const cells: Record<string, string>[] = [];
  const frames: (() => void)[] = [];
  const node_state = { mirror_height: options.mirror_height };
  let open = false;
  const node = (): Record<string, unknown> => ({
    style: counted_style(),
    textContent: "",
    firstChild: { nodeType: 3 },
    scrollTop: 0,
    scrollLeft: 0,
    get scrollHeight() {
      return node_state.mirror_height;
    },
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
    getComputedStyle: () => ({ getPropertyValue: () => "", transform: options.transform ?? "none", rotate: "none", scale: "none", borderLeftWidth: "1px", borderTopWidth: "1px" }),
    requestAnimationFrame: (callback: () => void) => frames.push(callback),
    cancelAnimationFrame: () => undefined,
  });
  const field = { value: "ab\ncd", isConnected: true, scrollHeight: 20, scrollTop: 0, scrollLeft: 0, clientWidth: 38, clientHeight: 18, offsetWidth: options.field_width ?? 40, offsetHeight: options.field_height ?? 20, getBoundingClientRect: () => ({ left: 10, top: 10, width: 40, height: 20 }) };
  return { cells, frames, node_state, field: field as unknown as HTMLTextAreaElement, is_open: () => open };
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

test("a box turned or stretched in one direction draws nothing", () => {
  const rotated = install_fake_page({ mirror_height: 20, transform: "matrix(-1, 0, 0, -1, 0, 0)" });
  create_block_overlay().show_(rotated.field, [[0, 1]]);
  assert.equal(rotated.is_open(), false);
  const stretched = install_fake_page({ mirror_height: 20, field_height: 40 });
  create_block_overlay().show_(stretched.field, [[0, 1]]);
  assert.equal(stretched.is_open(), false);
});

test("a frame that cannot draw hides the tint and the next frame draws again", () => {
  const page = install_fake_page({ mirror_height: 60 });
  const overlay = create_block_overlay();
  overlay.show_(page.field, [[0, 1]]);
  assert.equal(page.cells.length, 0);
  assert.equal(page.frames.length, 1, "the follow loop is still armed");
  page.node_state.mirror_height = 20;
  page.field.value = "ab\ncde";
  page.frames.shift()!();
  assert.equal(page.cells.length, 1);
  assert.equal(page.is_open(), true);
});

test("a translate or an identity transform still draws, and a box that cannot draw is not rebuilt until it changes", () => {
  for (const transform of ["matrix(1, 0, 0, 1, 0, 8)", "matrix3d(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1)"]) {
    const page = install_fake_page({ mirror_height: 20, transform });
    create_block_overlay().show_(page.field, [[0, 1]]);
    assert.equal(page.is_open(), true, transform);
  }
  const page = install_fake_page({ mirror_height: 60 });
  create_block_overlay().show_(page.field, [[0, 1]]);
  const writes = mirror_writes;
  page.frames.shift()!();
  page.frames.shift()!();
  assert.equal(mirror_writes, writes, "the same failed signature builds no mirror");
  page.field.value = "ab\ncde";
  page.frames.shift()!();
  assert.ok(mirror_writes > writes, "a changed box tries again");
});

// A contenteditable box: the rectangles of each part's DOM range, clipped to the host. The fake page's range gives two rectangles, one inside the host (10,10 to 50,30) and one below it.
function rich_source(connected = { value: true }) {
  const asked: number[] = [];
  const source = {
    host_: {
      get isConnected() {
        return connected.value;
      },
      getBoundingClientRect: () => ({ left: 10, top: 10, right: 50, bottom: 30, width: 40, height: 20 }),
    },
    edge_at_: (index: number) => (asked.push(index), index > 8 ? undefined : { node: {}, offset: index }),
  };
  return { asked, source: source as unknown as Parameters<ReturnType<typeof create_block_overlay>["show_"]>[0], connected };
}

test("a rich box draws each part's range rectangles clipped to its host, so a scrolled-out rectangle draws nothing", () => {
  const page = install_fake_page({ mirror_height: 20 });
  const overlay = create_block_overlay();
  const rich = rich_source();
  overlay.show_(rich.source, [
    [0, 2],
    [6, 6],
    [9, 12],
  ]);
  assert.deepEqual(rich.asked, [0, 2, 9, 12], "an empty part asks for no point");
  assert.equal(page.is_open(), true);
  assert.equal(page.cells.length, 1);
  assert.match(page.cells[0]!.cssText!, /left: 10px; top: 12px; width: 20px; height: 12px/);
  assert.doesNotMatch(page.cells[0]!.cssText!, /opacity/, "the tint is one layer, so overlapping rectangles do not darken");
});

test("a rich box is redrawn each frame and the loop ends when the host is gone", () => {
  const page = install_fake_page({ mirror_height: 20 });
  const overlay = create_block_overlay();
  const rich = rich_source();
  overlay.show_(rich.source, [[0, 2]]);
  assert.equal(page.frames.length, 1);
  page.frames.shift()!();
  assert.equal(page.frames.length, 1, "still following");
  rich.connected.value = false;
  page.frames.shift()!();
  assert.equal(page.frames.length, 0);
  assert.equal(page.is_open(), false);
});
