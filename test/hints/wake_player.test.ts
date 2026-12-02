import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { main_video, wake_player, WAKE_INTERVAL_MS } from "../../src/content/hints/wake_player.ts";

class FakeEvent {
  type: string;
  clientX = 0;
  constructor(type: string, init: { clientX?: number } = {}) {
    this.type = type;
    Object.assign(this, init);
  }
}
Object.assign(globalThis, { MouseEvent: FakeEvent, PointerEvent: FakeEvent });

// The player holds the overlay and the video, and nothing else.
const player = { contains: (element: unknown) => element !== undefined && element !== null && (element as { dispatchEvent?: unknown }).dispatchEvent !== undefined };

function page() {
  const listeners = new Map<string, Set<() => void>>();
  const add = (type: string, listener: () => void) => void (listeners.get(type) ?? listeners.set(type, new Set()).get(type)!).add(listener);
  const remove = (type: string, listener: () => void) => void listeners.get(type)?.delete(listener);
  const overlay = { dispatchEvent: (event: FakeEvent) => (overlay_sent.push(event.type), true) };
  const overlay_sent: string[] = [];
  const document = { hidden: false, addEventListener: add, removeEventListener: remove, elementFromPoint: (): unknown => (over.top ? overlay : null) };
  const over = { top: false };
  const view = { document, addEventListener: add, removeEventListener: remove };
  const sent: string[] = [];
  const points: number[] = [];
  const video = { isConnected: true, ownerDocument: { defaultView: view }, getBoundingClientRect: () => ({ left: 0, top: 0, width: 200, height: 100 }), dispatchEvent: (event: FakeEvent) => (sent.push(event.type), points.push(event.clientX), true) };
  const fire = (type: string) => listeners.get(type)?.forEach((listener) => listener());
  const listener_count = () => [...listeners.values()].reduce((sum, set) => sum + set.size, 0);
  return { video, document, sent, points, fire, listener_count, over, overlay_sent };
}

test("the wake sends a pointer move and a mouse move at once and on every interval", () => {
  mock.timers.enable({ apis: ["setInterval"] });
  const { video, sent } = page();
  const stop = wake_player(video as never, player as never);
  assert.deepEqual(sent, ["pointermove", "mousemove"]);
  mock.timers.tick(WAKE_INTERVAL_MS);
  assert.deepEqual(sent, ["pointermove", "mousemove", "pointermove", "mousemove"]);
  stop();
  mock.timers.reset();
});

test("each tick moves the point, because a player ignores a move to the same point", () => {
  mock.timers.enable({ apis: ["setInterval"] });
  const { video, points } = page();
  const stop = wake_player(video as never, player as never);
  mock.timers.tick(WAKE_INTERVAL_MS * 2);
  assert.deepEqual(points.filter((_, index) => index % 2 === 0), [100, 101, 102]);
  stop();
  mock.timers.reset();
});

test("stop ends the events and removes the listeners, and a second stop does nothing more", () => {
  mock.timers.enable({ apis: ["setInterval"] });
  const { video, sent, listener_count } = page();
  const stop = wake_player(video as never, player as never);
  stop();
  stop();
  mock.timers.tick(WAKE_INTERVAL_MS * 4);
  assert.equal(sent.length, 2);
  assert.equal(listener_count(), 0);
  mock.timers.reset();
});

test("a hidden page, an unloading frame and a removed video each end the events", () => {
  for (const ending of ["hidden", "pagehide", "removed"]) {
    mock.timers.enable({ apis: ["setInterval"] });
    const { video, document, sent, fire, listener_count } = page();
    wake_player(video as never, player as never);
    if (ending === "hidden") (document.hidden = true), fire("visibilitychange");
    if (ending === "pagehide") fire("pagehide");
    if (ending === "removed") video.isConnected = false;
    mock.timers.tick(WAKE_INTERVAL_MS * 4);
    assert.equal(sent.length, 2, ending);
    assert.equal(listener_count(), 0, ending);
    mock.timers.reset();
  }
});

test("a page that is hidden at the start gets no events", () => {
  mock.timers.enable({ apis: ["setInterval"] });
  const { video, document, sent, listener_count } = page();
  document.hidden = true;
  wake_player(video as never, player as never);
  mock.timers.tick(WAKE_INTERVAL_MS * 2);
  assert.deepEqual(sent, []);
  assert.equal(listener_count(), 0);
  mock.timers.reset();
});

test("a topmost element in the player gets the events, else the video does", () => {
  mock.timers.enable({ apis: ["setInterval"] });
  const { video, sent } = page();
  const stop = wake_player(video as never, { contains: () => false } as never);
  assert.deepEqual(sent, ["pointermove", "mousemove"]);
  stop();
  const inside = page();
  inside.over.top = true;
  const stop_inside = wake_player(inside.video as never, player as never);
  assert.deepEqual(inside.overlay_sent, ["pointermove", "mousemove"]);
  assert.deepEqual(inside.sent, []);
  stop_inside();
});

// main_video reads the page through these fakes: a document with boxes and a pin on the window.
function video_page(boxes: Record<string, { width: number; height: number; top?: number }>, pin?: string) {
  const videos: Record<string, Record<string, unknown>> = {};
  const document_fake: Record<string, unknown> = { compatMode: "CSS1Compat", documentElement: { clientWidth: 1000, clientHeight: 800 }, body: null, defaultView: { innerWidth: 1000, innerHeight: 800 } };
  for (const [name, { width, height, top = 0 }] of Object.entries(boxes)) {
    videos[name] = { name, localName: "video", ownerDocument: document_fake, isConnected: true, children: [], matches: (selector: string) => selector.includes("video"), getClientRects: () => [], getBoundingClientRect: () => ({ left: 0, top, width, height, right: width, bottom: top + height }) };
  }
  document_fake.querySelectorAll = () => Object.values(videos);
  (globalThis as Record<string, unknown>).document = document_fake;
  (globalThis as Record<string, unknown>).window = { desertfox_pin: pin ? new WeakRef(videos[pin]!) : undefined };
  return videos;
}
const name_of = (video: unknown) => (video as { name?: string } | undefined)?.name;

test("main_video takes the pinned video that shows, else the largest video in view", () => {
  video_page({ small: { width: 100, height: 50 }, big: { width: 400, height: 300 } }, "small");
  assert.equal(name_of(main_video()), "small");
  video_page({ small: { width: 100, height: 50 }, big: { width: 400, height: 300 } });
  assert.equal(name_of(main_video()), "big");
});

test("main_video skips a pin that is gone, off screen or has no box", () => {
  const gone = video_page({ small: { width: 100, height: 50 }, big: { width: 400, height: 300 } }, "small");
  gone.small!.isConnected = false;
  assert.equal(name_of(main_video()), "big");
  video_page({ pinned: { width: 100, height: 50, top: 5000 }, big: { width: 400, height: 300 } }, "pinned");
  assert.equal(name_of(main_video()), "big");
  video_page({ hidden: { width: 0, height: 0 } });
  assert.equal(main_video(), undefined);
});

test("main_video leaves out a video that is off screen", () => {
  video_page({ far: { width: 800, height: 600, top: 5000 }, near: { width: 100, height: 50 } });
  assert.equal(name_of(main_video()), "near");
});
