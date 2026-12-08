import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { menu_place, open_menu_at_selection } from "../../../src/content/caret/context_menu.ts";
import type { TextModel } from "../../../src/content/caret/text_model.ts";

type Box = { x: number; y: number; width: number; height: number };
type Sent = { type: string; clientX: number; clientY: number; button: number };

const no_box = undefined as unknown as Box;
const shown = (x: number, y: number): Box => ({ x, y, width: 10, height: 20 });

// A page window and a text node in it, or in a same-site frame, with one box per model index. An index with no box is a line break.
function world({ boxes, frame_at, answer = { ok: true }, shadow }: { boxes: Box[]; frame_at?: { left: number; top: number }; answer?: unknown; shadow?: true }) {
  const scrolls: unknown[] = [];
  const sent: Sent[] = [];
  const asked: unknown[] = [];
  const top_window = { innerWidth: 800, innerHeight: 600, frameElement: null as unknown, scrollBy: (options: unknown) => void scrolls.push(options) };
  const top_document: Record<string, unknown> = { defaultView: top_window, documentElement: {} };
  top_document.body = { ownerDocument: top_document };
  const frame_window = { innerWidth: 800, innerHeight: 600, frameElement: null as unknown, scrollBy: (options: unknown) => void scrolls.push(options) };
  const frame_document: Record<string, unknown> = { defaultView: frame_window, documentElement: {} };
  frame_document.body = { ownerDocument: frame_document };
  if (frame_at) frame_window.frameElement = { getBoundingClientRect: () => ({ left: frame_at.left, top: frame_at.top }), clientLeft: 0, clientTop: 0, ownerDocument: top_document };
  const owner = (frame_at ? frame_document : top_document) as { body: Record<string, unknown> };
  Object.assign(owner.body, { dispatchEvent: (event: Sent) => void sent.push({ type: event.type, clientX: event.clientX, clientY: event.clientY, button: event.button }) });
  Object.assign(owner, {
    createRange: () => {
      let at = 0;
      return {
        setStart: (_node: unknown, offset: number) => void (at = offset),
        setEnd: () => {},
        getBoundingClientRect: () => boxes[at] ?? { x: 0, y: 0, width: 0, height: 0 },
      };
    },
  });
  const model = {
    point_at_: (index: number) => ({ node: { nodeType: 3, length: boxes.length, ownerDocument: owner, parentElement: shadow ? null : owner.body, parentNode: shadow ? { host: owner.body } : owner.body }, offset: index }),
  } as unknown as TextModel;
  class FakeEvent {
    constructor(type: string, init: { clientX: number; clientY: number; button: number }) {
      Object.assign(this, init, { type });
    }
  }
  Object.assign(globalThis, {
    document: top_document,
    window: top_window,
    Node: { TEXT_NODE: 3, ELEMENT_NODE: 1, DOCUMENT_NODE: 9 },
    DOMRect: class {
      constructor(x: number, y: number, width: number, height: number) {
        Object.assign(this, { x, y, width, height, left: x, top: y, right: x + width, bottom: y + height });
      }
    },
    PointerEvent: FakeEvent,
    MouseEvent: FakeEvent,
    browser: { runtime: { sendMessage: (message: unknown) => (asked.push(message), Promise.resolve(answer)) } },
  });
  return { model, scrolls, sent, asked };
}

afterEach(() => {
  for (const name of ["document", "window", "Node", "DOMRect", "PointerEvent", "MouseEvent", "browser"]) delete (globalThis as Record<string, unknown>)[name];
});

test("menu_place takes the center of the last character with a box, past a trailing line break", () => {
  const w = world({ boxes: [shown(0, 0), shown(10, 0), shown(20, 0), no_box] });
  assert.deepEqual(menu_place(w.model, { from: 0, to: 4 })?.at, { x: 25, y: 10 });
});

test("menu_place scrolls instantly, so the point it reads is where the page stands", () => {
  const w = world({ boxes: [shown(0, 0), shown(10, 900)] });
  menu_place(w.model, { from: 0, to: 2 });
  assert.ok(w.scrolls.length > 0);
  for (const options of w.scrolls) assert.equal((options as { behavior: string }).behavior, "instant");
});

test("menu_place finds nothing in a selection with no box", () => {
  const w = world({ boxes: [no_box, no_box] });
  assert.equal(menu_place(w.model, { from: 0, to: 2 }), undefined);
});

const mode = () => {
  const calls: string[] = [];
  return { calls, release_selection_: () => void calls.push("release"), leave_: () => void calls.push("leave") };
};

test("an opened menu releases the selection, leaves the mode and sends the point once", async () => {
  const w = world({ boxes: [shown(10, 20)], answer: { ok: true } });
  const m = mode();
  assert.deepEqual(await open_menu_at_selection(w.model, { from: 0, to: 1 }, m), { ok: true });
  assert.deepEqual(m.calls, ["release", "leave"]);
  assert.deepEqual(w.asked, [{ type: "context_menu_pick", x: 15, y: 30 }]);
  assert.deepEqual(w.sent, []);
});

test("a refusal sends the page's own right-click, and the module's unconfirmed answer sends nothing", async () => {
  const refused = world({ boxes: [shown(10, 20)], answer: { ok: false, message: "Needs the browser module", fall_back: true } });
  assert.deepEqual(await open_menu_at_selection(refused.model, { from: 0, to: 1 }, mode()), { ok: true });
  assert.deepEqual(
    refused.sent.map((event) => [event.type, event.button]),
    [["pointerdown", 2], ["mousedown", 2], ["pointerup", 2], ["mouseup", 2], ["contextmenu", 2]],
  );
  const unconfirmed = world({ boxes: [shown(10, 20)], answer: { ok: false, message: "The frame did not confirm", fall_back: false } });
  assert.deepEqual(await open_menu_at_selection(unconfirmed.model, { from: 0, to: 1 }, mode()), { ok: false, message: "The frame did not confirm" });
  assert.deepEqual(unconfirmed.sent, []);
});

test("a selection in a same-site frame sends the page's events in the frame's own coordinates, and the module the point in this window", async () => {
  const w = world({ boxes: [shown(10, 20)], frame_at: { left: 100, top: 50 }, answer: { ok: false, message: "Needs the browser module", fall_back: true } });
  await open_menu_at_selection(w.model, { from: 0, to: 1 }, mode());
  assert.deepEqual(w.asked, [{ type: "context_menu_pick", x: 115, y: 80 }]);
  assert.deepEqual(w.sent.at(-1), { type: "contextmenu", clientX: 15, clientY: 30, button: 2 });
});

test("a selection with no shown text keeps the mode and the selection and asks for nothing", async () => {
  const w = world({ boxes: [no_box] });
  const m = mode();
  assert.deepEqual(await open_menu_at_selection(w.model, { from: 0, to: 1 }, m), { ok: false, message: "No selected text shows" });
  assert.deepEqual(m.calls, []);
  assert.deepEqual(w.asked, []);
});

test("text directly under a shadow root takes the shadow host as its target", () => {
  const w = world({ boxes: [shown(10, 20)], shadow: true });
  const place = menu_place(w.model, { from: 0, to: 1 });
  assert.equal(place?.target, (w.model.point_at_(0).node as unknown as { parentNode: { host: Element } }).parentNode.host);
});
