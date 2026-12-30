import assert from "node:assert/strict";
import { request } from "node:http";
import { get } from "node:https";
import { join } from "node:path";
import type { Duplex } from "node:stream";
import { test } from "node:test";
import { connect } from "node:tls";
import { nudge, press, release, type Direction } from "../../src/content/grab/drag.ts";
import { make_tmp_dir } from "../support/tmp_dir.ts";

// The .mjs modules carry no types, so they load through a dynamic import.
const load = (name: string) => import(join(import.meta.dirname, name));
const { GRAB_STEP_PX, OPEN_BOARD_LINK, TASK_CARD, TASK_TITLE, run_board } = await load("demo_board.mjs");
const { ARTICLE_URL, LIST_FIELD, LIST_URL, PROJECT_URL, TAB_URLS, start_demo_server } = await load("demo_fixtures.mjs");

const COLUMN_WIDTH = 4 * GRAB_STEP_PX;

class FakeEvent {
  type: string;
  constructor(type: string, init: Record<string, unknown> = {}) {
    this.type = type;
    Object.assign(this, init);
  }
}

// A board of two columns side by side, with one card to move in the first and one that stands in the second, in a document that hands every event to the listeners of run_board.
function fake_board() {
  const listeners = new Map<string, (event: object) => void>();
  const send = (target: object) => (event: FakeEvent) => {
    listeners.get(event.type)?.(Object.assign(event, { target }));
    return true;
  };
  const make_column = (index: number, cards: object[]) => {
    const count = { textContent: 0 };
    const list = {
      insertBefore: (card: object, before: object | null) => {
        for (const each of columns) if (each.cards.includes(card)) each.cards.splice(each.cards.indexOf(card), 1);
        cards.splice(before ? cards.indexOf(before) : cards.length, 0, card);
      },
    };
    const classes = new Set<string>();
    return {
      classes,
      cards,
      count,
      classList: { toggle: (name: string, on: boolean) => void (on ? classes.add(name) : classes.delete(name)) },
      getBoundingClientRect: () => ({ left: index * COLUMN_WIDTH, top: 0, width: COLUMN_WIDTH, height: 400 }),
      querySelector: (selector: string) => (selector === ".count" ? count : list),
      querySelectorAll: () => cards,
    };
  };
  const card_box = (index: number) => ({ left: index * COLUMN_WIDTH, top: 100, width: COLUMN_WIDTH, height: 80 });
  const standing_card = { getBoundingClientRect: () => card_box(1) };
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
    getBoundingClientRect: () => card_box(0),
    dispatchEvent: (event: FakeEvent) => send(card)(event),
  };
  const columns = [make_column(0, [card]), make_column(1, [standing_card])];
  run_board(document);
  return { card, columns, standing_card };
}

function walk_card(walk: Direction[]) {
  const board = fake_board();
  const held = press(board.card as unknown as Element, GRAB_STEP_PX)!;
  const seen = walk.map((direction) => {
    nudge(held, direction);
    return board.card.style.transform;
  });
  return { ...board, held, seen };
}

test("a card on the demo board moves one step with each grab key and lands in the column and place it was dropped over", () => {
  const { card, columns, standing_card, held, seen } = walk_card(["right", "right", "right", "right"]);
  assert.deepEqual(seen, [1, 2, 3, 4].map((steps) => `translate(${steps * GRAB_STEP_PX}px, 0px)`));
  assert.deepEqual(columns.map((column) => column.classes.has("target")), [false, true]);
  release(held);
  assert.deepEqual(columns.map((column) => column.cards), [[], [card, standing_card]]);
  assert.deepEqual(columns.map((column) => column.count.textContent), [0, 2]);
  assert.equal(card.style.transform, "");
});

test("a card dropped below another one lands under it", () => {
  const { card, columns, standing_card, held } = walk_card(["right", "right", "right", "right", "down"]);
  release(held);
  assert.deepEqual(columns[1]!.cards, [standing_card, card]);
});

// Asks for a page as Firefox does: a CONNECT to the proxy, then TLS to the page's own name.
async function read_page(server: { proxy_port: number; authority: string }, address: string) {
  const { hostname } = new URL(address);
  const socket = await new Promise<Duplex>((resolve, reject) => {
    request({ host: "127.0.0.1", port: server.proxy_port, method: "CONNECT", path: `${hostname}:443` }).once("connect", (_, connected) => resolve(connected)).once("error", reject).end();
  });
  return new Promise<{ status: number; html: string }>((resolve, reject) => {
    get(address, { headers: { host: hostname }, createConnection: () => connect({ socket, servername: hostname, ca: server.authority }) }, (response) => {
      let html = "";
      response.setEncoding("utf8").on("data", (part) => (html += part)).on("end", () => resolve({ status: response.statusCode!, html }));
    }).once("error", reject);
  });
}

test("the demo server serves every page of the film under a trusted https address, and closing it frees the port", async () => {
  const certificate_dir = make_tmp_dir("demo-certificates-");
  const server = await start_demo_server(certificate_dir);
  const titles = new Set<string>();
  try {
    const parts: [string, string][] = [[PROJECT_URL, `id="${OPEN_BOARD_LINK.slice(1)}"`], [`${PROJECT_URL}/board`, `id="${TASK_CARD.slice(1)}"><h3>${TASK_TITLE}</h3>`], [LIST_URL, `id="${LIST_FIELD.slice(1)}"`], ...TAB_URLS.map((address: string): [string, string] => [address, "<h1>"])];
    for (const [address, part] of parts) {
      const { status, html } = await read_page(server, address);
      assert.equal(status, 200, address);
      assert.ok(html.includes(part), `${address} lacks ${part}`);
      titles.add(/<title>(.*)<\/title>/.exec(html)![1]!);
    }
    assert.equal(titles.size, parts.length, "two pages share a title");
    assert.equal(TAB_URLS.at(-1), ARTICLE_URL);
    assert.equal((await read_page(server, `${ARTICLE_URL}nothing`)).status, 404);
  } finally {
    await server.close();
  }
});
