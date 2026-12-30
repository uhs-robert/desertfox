import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { nudge, press, release, type Direction } from "../../src/content/grab/drag.ts";

// The .mjs modules carry no types, so they load through a dynamic import.
const { BOARD_CARD, GRAB_STEP_PX, REPLY_FIELD, TAB_PATHS, run_board, start_demo_server } = await import(join(import.meta.dirname, "demo_fixtures.mjs"));

const COLUMN_WIDTH = 4 * GRAB_STEP_PX;

class FakeEvent {
  type: string;
  constructor(type: string, init: Record<string, unknown> = {}) {
    this.type = type;
    Object.assign(this, init);
  }
}

// A board of two columns side by side with one card, in a document that hands every event to the listeners of run_board.
function fake_board() {
  const listeners = new Map<string, (event: object) => void>();
  const send = (target: object) => (event: FakeEvent) => {
    listeners.get(event.type)?.(Object.assign(event, { target }));
    return true;
  };
  const make_column = (index: number) => {
    const column = { classes: new Set<string>(), cards: [] as object[], classList: { toggle: (name: string, on: boolean) => void (on ? column.classes.add(name) : column.classes.delete(name)) }, getBoundingClientRect: () => ({ left: index * COLUMN_WIDTH, top: 0, width: COLUMN_WIDTH, height: 400 }), append: (card: object) => void column.cards.push(card) };
    return column;
  };
  const columns = [make_column(0), make_column(1)];
  const document = { body: {}, defaultView: { PointerEvent: FakeEvent, MouseEvent: FakeEvent }, querySelectorAll: () => columns, addEventListener: (type: string, listener: (event: object) => void) => listeners.set(type, listener), elementFromPoint: () => page_body };
  const page_body = { dispatchEvent: (event: FakeEvent) => send(page_body)(event), closest: () => null };
  const card = {
    localName: "div",
    ownerDocument: document,
    style: { transform: "" },
    classList: { toggle: () => undefined },
    querySelector: () => null,
    getAttribute: () => null,
    closest: (selector: string) => (selector === ".card" ? card : null),
    getBoundingClientRect: () => ({ left: 0, top: 100, width: COLUMN_WIDTH, height: 80 }),
    dispatchEvent: (event: FakeEvent) => send(card)(event),
  };
  run_board(document);
  return { card, columns };
}

test("a card on the demo board moves one step with each grab key and lands in the column it was dropped over", () => {
  const { card, columns } = fake_board();
  const held = press(card as unknown as Element, GRAB_STEP_PX)!;
  const walk: Direction[] = ["right", "right", "right", "down", "right"];
  const seen = walk.map((direction) => {
    nudge(held, direction);
    return card.style.transform;
  });
  const at = (right: number, down: number) => `translate(${right * GRAB_STEP_PX}px, ${down * GRAB_STEP_PX}px)`;
  assert.deepEqual(seen, [at(1, 0), at(2, 0), at(3, 0), at(3, 1), at(4, 1)]);
  assert.deepEqual(columns.map((column) => column.classes.has("target")), [false, true]);
  release(held);
  assert.deepEqual(columns.map((column) => column.cards), [[], [card]]);
  assert.equal(card.style.transform, "");
});

test("the demo server serves every page of the film, and closing it frees the port with a connection still open", async () => {
  const server = await start_demo_server();
  const titles = new Set<string>();
  try {
    const parts: [string, string][] = [["/board", `id="${BOARD_CARD.slice(1)}"`], ["/reply", `id="${REPLY_FIELD.slice(1)}"`], ["/notes", `id="${REPLY_FIELD.slice(1)}"`], ...TAB_PATHS.map((path: string): [string, string] => [path, "<h1>"])];
    for (const [path, part] of parts) {
      const response = await fetch(server.url_of(path).replace("localhost", "127.0.0.1"));
      assert.equal(response.status, 200, path);
      const html = await response.text();
      assert.ok(html.includes(part), `${path} lacks ${part}`);
      titles.add(/<title>(.*)<\/title>/.exec(html)![1]!);
    }
    assert.equal(titles.size, parts.length, "two pages share a title");
    assert.equal(TAB_PATHS.length, 8);
    assert.equal((await fetch(server.url_of("/nothing").replace("localhost", "127.0.0.1"))).status, 404);
  } finally {
    await server.close();
  }
});
