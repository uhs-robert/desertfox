import assert from "node:assert/strict";
import { test } from "node:test";
import { mark_lock_on_once, remark_after_redraw, remark_lock_on } from "../../src/shared/page/lock_on.ts";

type Box = { top: number; bottom: number; nested?: boolean; marks: Record<string, string>; delay?: string | undefined; animations: { currentTime: number }[] };
const marked_box = (box: Box) => "data-lock-on" in box.marks;

// A root whose boxes sit at the given places in a window of 800 px.
function fake_page(places: Pick<Box, "top" | "bottom" | "nested">[]) {
  // Each box plays two animations, such as its own and a child's, and each starts from its first frame.
  const boxes: Box[] = places.map((place) => ({ ...place, marks: {}, animations: [{ currentTime: 0 }, { currentTime: 0 }] }));
  const nodes = boxes.map((box) => ({
    getBoundingClientRect: () => ({ top: box.top, bottom: box.bottom }),
    parentElement: { closest: () => (box.nested ? {} : null) },
    setAttribute: (name: string, value: string) => { box.marks[name] = value; },
    removeAttribute: (name: string) => { delete box.marks[name]; },
    getAnimations: () => box.animations,
    style: { setProperty: (_name: string, value: string) => { box.delay = value; }, removeProperty: () => { box.delay = undefined; } },
  }));
  Object.assign(globalThis, { window: { innerHeight: 800 } });
  return { boxes, root: { querySelectorAll: () => nodes } as unknown as ParentNode };
}

// The module plays once per page load, so each case loads a fresh copy.
const fresh = async () => (await import(`../../src/shared/page/lock_on.ts?${Math.random()}`)) as { mark_lock_on_once: typeof mark_lock_on_once; remark_lock_on: typeof remark_lock_on; remark_after_redraw: typeof remark_after_redraw };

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

test("a look switch marks again the boxes in view, and drops the mark and the stale delay of a box that left the view", async () => {
  const { mark_lock_on_once: mark, remark_lock_on: remark } = await fresh();
  const page = fake_page([{ top: 0, bottom: 50 }, { top: 60, bottom: 110 }, { top: 900, bottom: 950 }]);
  mark(page.root, ".box");
  assert.deepEqual(page.boxes.map(marked_box), [true, true, false]);
  assert.equal(page.boxes[1]!.delay, "55ms");
  // The page scrolled: the first box left the view and the third entered.
  Object.assign(page.boxes[0]!, { top: -100, bottom: -50 });
  Object.assign(page.boxes[2]!, { top: 100, bottom: 150 });
  remark(page.root, ".box");
  assert.deepEqual(page.boxes.map(marked_box), [false, true, true]);
  assert.equal(page.boxes[0]!.delay, undefined, "the stale delay of the box that left the view is gone");
  assert.deepEqual([page.boxes[1]!.delay, page.boxes[2]!.delay], ["0ms", "55ms"]);
});

test("a switch before the first draw marks nothing and leaves the first intro to the first draw", async () => {
  const { mark_lock_on_once: mark, remark_lock_on: remark } = await fresh();
  const page = fake_page([{ top: 0, bottom: 50 }]);
  remark(page.root, ".box");
  assert.equal(marked_box(page.boxes[0]!), false);
  mark(page.root, ".box");
  assert.equal(marked_box(page.boxes[0]!), true, "the first draw still plays its intro");
});

test("a redraw right after a switch marks its fresh boxes, a redraw long after does not, and each switch opens its own window", async () => {
  const { mark_lock_on_once: mark, remark_lock_on: remark, remark_after_redraw: after } = await fresh();
  const real_now = Date.now;
  let now = 1_000_000;
  Date.now = () => now;
  try {
    const first = fake_page([{ top: 0, bottom: 50 }]);
    mark(first.root, ".box");
    first.boxes[0]!.marks = {};
    after(first.root, ".box", now);
    assert.equal(marked_box(first.boxes[0]!), false, "no switch happened, so a redraw plays nothing");
    remark(first.root, ".box");
    // The redraw that the switch causes swaps in a page with no marks.
    const redrawn = fake_page([{ top: 0, bottom: 50 }]);
    now += 800;
    after(redrawn.root, ".box", now);
    assert.equal(marked_box(redrawn.boxes[0]!), true);
    const late = fake_page([{ top: 0, bottom: 50 }]);
    now += 2000;
    after(late.root, ".box", now);
    assert.equal(marked_box(late.boxes[0]!), false, "the window has closed");
    // Two switches back to back: the second opens a fresh window.
    remark(late.root, ".box");
    now += 1000;
    remark(late.root, ".box");
    now += 1000;
    const again = fake_page([{ top: 0, bottom: 50 }]);
    after(again.root, ".box", now);
    assert.equal(marked_box(again.boxes[0]!), true);
  } finally {
    Date.now = real_now;
  }
});

test("a redraw that starts inside the window and ends after it still marks its boxes", async () => {
  const { mark_lock_on_once: mark, remark_lock_on: remark, remark_after_redraw: after } = await fresh();
  const real_now = Date.now;
  let now = 2_000_000;
  Date.now = () => now;
  try {
    const page = fake_page([{ top: 0, bottom: 50 }]);
    mark(page.root, ".box");
    remark(page.root, ".box");
    const started_at = now + 200;
    const redrawn = fake_page([{ top: 0, bottom: 50 }]);
    now += 5000;
    after(redrawn.root, ".box", started_at);
    assert.equal(marked_box(redrawn.boxes[0]!), true);
  } finally {
    Date.now = real_now;
  }
});

test("the two redraws of one switch carry its intro on from where it is, so it plays once and never starts over", async () => {
  const { mark_lock_on_once: mark, remark_lock_on: remark, remark_after_redraw: after } = await fresh();
  const real_now = Date.now;
  let now = 3_000_000;
  Date.now = () => now;
  try {
    const page = fake_page([{ top: 0, bottom: 50 }]);
    mark(page.root, ".box");
    remark(page.root, ".box");
    const switched_at = now;
    // The status write redraws, then the files config write redraws again, as a real `:set ui_style` does.
    const status_redraw = fake_page([{ top: 0, bottom: 50 }]);
    now = switched_at + 30;
    after(status_redraw.root, ".box", switched_at + 5);
    const files_redraw = fake_page([{ top: 0, bottom: 50 }]);
    now = switched_at + 100;
    after(files_redraw.root, ".box", switched_at + 35);
    assert.equal(marked_box(files_redraw.boxes[0]!), true);
    assert.deepEqual(status_redraw.boxes[0]!.animations.map((animation) => animation.currentTime), [30, 30]);
    assert.deepEqual(files_redraw.boxes[0]!.animations.map((animation) => animation.currentTime), [100, 100], "the last page joins the intro 100 ms in, not at its first frame");
  } finally {
    Date.now = real_now;
  }
});
