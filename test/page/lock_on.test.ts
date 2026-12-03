import assert from "node:assert/strict";
import { test } from "node:test";
import { mark_lock_on_once } from "../../src/shared/page/lock_on.ts";

type Box = { top: number; bottom: number; nested?: boolean; marks: Record<string, string>; delay?: string };

// A root whose boxes sit at the given places in a window of 800 px.
function fake_page(places: Pick<Box, "top" | "bottom" | "nested">[]) {
  const boxes: Box[] = places.map((place) => ({ ...place, marks: {} }));
  const nodes = boxes.map((box) => ({
    getBoundingClientRect: () => ({ top: box.top, bottom: box.bottom }),
    parentElement: { closest: () => (box.nested ? {} : null) },
    setAttribute: (name: string, value: string) => { box.marks[name] = value; },
    style: { setProperty: (_name: string, value: string) => { box.delay = value; } },
  }));
  Object.assign(globalThis, { window: { innerHeight: 800 } });
  return { boxes, root: { querySelectorAll: () => nodes } as unknown as ParentNode };
}

// The module plays once per page load, so each case loads a fresh copy.
const fresh = async () => (await import(`../../src/shared/page/lock_on.ts?${Math.random()}`)) as { mark_lock_on_once: typeof mark_lock_on_once };

test("only the outermost boxes in view are marked, in turn down the page, with the delay capped", async () => {
  const { mark_lock_on_once: mark } = await fresh();
  const places = Array.from({ length: 12 }, (_, at) => ({ top: at * 60, bottom: at * 60 + 50 }));
  const { boxes, root } = fake_page([...places, { top: 100, bottom: 150, nested: true }, { top: 900, bottom: 950 }]);
  mark(root, ".box");
  const marked = boxes.filter((box) => "data-lock-on" in box.marks);
  assert.equal(marked.length, 12, "the nested box and the box below the fold stay unmarked");
  assert.deepEqual(marked.slice(0, 3).map((box) => box.delay), ["0ms", "55ms", "110ms"]);
  assert.equal(marked.at(-1)!.delay, "440ms");
});

test("a second call marks nothing, so a redraw plays no reveal", async () => {
  const { mark_lock_on_once: mark } = await fresh();
  const first = fake_page([{ top: 0, bottom: 50 }]);
  mark(first.root, ".box");
  const again = fake_page([{ top: 0, bottom: 50 }]);
  mark(again.root, ".box");
  assert.equal("data-lock-on" in first.boxes[0]!.marks, true);
  assert.equal("data-lock-on" in again.boxes[0]!.marks, false);
});
