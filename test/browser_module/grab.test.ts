// The grab feature (browser_module/sources/grab.js and its frame script): the drag of `;gg` on locked pages, with the web grab's own synthetic input built from the page's own window.
import assert from "node:assert/strict";
import { test } from "node:test";

// The source is plain JS with no types, so it loads by a path the typecheck does not follow.
const GRAB_DRAG = "../../browser_module/sources/grab_drag.js";
const { drag } = (await import(GRAB_DRAG)) as { drag(source: unknown, target: unknown): Promise<boolean> };

type Logged = { type: string; realm: string; drop_effect?: string };

// A page window with its own event constructors, apart from this realm's globals, and two elements on it. The target cancels dragover when `accepts` says so, as a sortable list does.
function page(accepts: boolean, cancels_drop = accepts) {
  const log: Logged[] = [];
  const realm_event = (realm: string) =>
    class {
      type: string;
      realm = realm;
      dataTransfer?: { dropEffect: string };
      defaultPrevented = false;
      constructor(type: string, init: Record<string, unknown> = {}) {
        this.type = type;
        Object.assign(this, init);
      }
    };
  const view = { DragEvent: realm_event("page"), PointerEvent: realm_event("page"), MouseEvent: realm_event("page"), Event: realm_event("page"), DataTransfer: class { dropEffect = "none"; effectAllowed = "none"; realm = "page"; } };
  const doc: Record<string, unknown> = { defaultView: view };
  const element = (top: number, on_drag: (type: string) => boolean = () => true) => {
    const node: Record<string, unknown> = {
      localName: "div",
      ownerDocument: doc,
      getAttribute: (name: string) => (name === "draggable" ? "true" : null),
      querySelector: () => null,
      closest: () => node,
      getBoundingClientRect: () => ({ left: 0, top, width: 100, height: 20 }),
      dispatchEvent: (event: { type: string; realm: string; dataTransfer?: { dropEffect: string } }) => (log.push({ type: event.type, realm: event.realm }), on_drag(event.type)),
    };
    return node;
  };
  const source = element(0);
  const target = element(100, (type) => !((type === "dragover" && accepts) || (type === "drop" && cancels_drop)));
  doc.elementFromPoint = (_x: number, y: number) => (y >= 100 ? target : source);
  doc.body = source;
  return { source, target, log };
}

test("the drag builds every event with the page window's own constructors, and says whether the page took the drop", async () => {
  for (const name of ["DragEvent", "PointerEvent", "MouseEvent", "DataTransfer"]) assert.equal((globalThis as Record<string, unknown>)[name], undefined, `${name} is a global here, so the test proves nothing`);
  const taken = page(true);
  assert.equal(await drag(taken.source, taken.target), true);
  assert.ok(taken.log.every((entry) => entry.realm === "page"), "an event came from another realm");
  assert.deepEqual([taken.log[0]!.type, taken.log.find((entry) => entry.type.startsWith("drag"))!.type, taken.log.at(-2)!.type, taken.log.at(-1)!.type], ["pointerdown", "dragstart", "drop", "dragend"]);
  const ignored = page(false);
  assert.equal(await drag(ignored.source, ignored.target), false);
  assert.ok(!ignored.log.some((entry) => entry.type === "drop"), "a drop went to a page that refused the dragover");
  // A page that accepts the dragover but leaves the drop uncancelled ends the drag at effect none.
  const half = page(true, false);
  assert.equal(await drag(half.source, half.target), false, "an uncancelled drop counted as taken");
});

test("a drag across documents is refused before any event", async () => {
  const one = page(true);
  const other = page(true);
  assert.equal(await drag(one.source, other.target), false);
  assert.deepEqual([...one.log, ...other.log], []);
});
