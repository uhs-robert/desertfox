import assert from "node:assert/strict";
import { test } from "node:test";
import { create_match_link, link_around } from "../../../src/content/caret/match_link.ts";

type FakeNode = { name: string; parentNode?: FakeNode; assignedSlot?: FakeNode; host?: FakeNode; ownerDocument?: unknown; matches?: (selector: string) => boolean };

function fake_page() {
  const own_document = {};
  const calls: string[] = [];
  const opened: string[] = [];
  const facts = { mode: "normal", focused: undefined as unknown, pressed: 0 };
  // Real event targets, so an ended watch takes its listeners with it.
  const window_events = new EventTarget();
  Object.assign(globalThis, { document: own_document, window: window_events });
  const events_of = (target: EventTarget) => ({ addEventListener: target.addEventListener.bind(target), dispatchEvent: target.dispatchEvent.bind(target) });
  const box = (name: string, parentNode?: FakeNode): FakeNode & Record<string, unknown> => ({ name, ...(parentNode && { parentNode }), ownerDocument: own_document, matches: () => false, blur: () => (calls.push(`blur ${name}`), (facts.focused = undefined)) });
  const link = (name: string, href = `/${name}`, { focusable = true, owner = own_document as unknown } = {}) => ({
    ...box(name),
    ...events_of(new EventTarget()),
    ownerDocument: owner,
    baseURI: "https://site.test/",
    matches: () => true,
    getAttribute: () => href,
    click: () => calls.push(`click ${name}`),
    focus: (options: unknown) => (calls.push(`focus ${name} ${JSON.stringify(options)}`), focusable && (facts.focused = found_nodes.get(name))),
  });
  const found_nodes = new Map<string, unknown>();
  const add = <Kind extends { name: string }>(node: Kind) => (found_nodes.set(node.name, node), node);
  const host: Parameters<typeof create_match_link>[0] = { get_mode: () => facts.mode as never, focused_: () => facts.focused as never, pressed_keys_: () => facts.pressed };
  const follow = create_match_link(host, (url) => void opened.push(url));
  // True when the key was taken from the page.
  const press = (fields: Record<string, unknown> = {}): boolean => {
    let taken = 0;
    const event = new Event("keydown");
    for (const [name, value] of Object.entries({ key: "Enter", isTrusted: true, preventDefault: () => taken++, stopImmediatePropagation: () => taken++, ...fields })) Object.defineProperty(event, name, { value });
    window_events.dispatchEvent(event);
    return taken === 2;
  };
  return { box, link: (...args: Parameters<typeof link>) => add(link(...args)), follow: follow as unknown as (node?: unknown) => void, press, host, calls, opened, facts };
}

test("the climb finds a link around the text, around a shadow host and around the slot that shows the text", () => {
  const page = fake_page();
  const link = page.link("a");
  const of = (node: unknown) => link_around(node as Node) as unknown;
  assert.equal(of({ name: "text", parentNode: page.box("b", link) }), link);
  assert.equal(of({ name: "text", parentNode: { name: "root", host: page.box("host", link) } }), link);
  assert.equal(of({ name: "text", parentNode: page.box("host"), assignedSlot: page.box("slot", link) }), link);
  assert.equal(of({ name: "text", parentNode: page.box("p", { name: "document" }) }), undefined);
  assert.equal(of(undefined), undefined);
});

test("a link takes the focus with its ring and no scroll, and a match outside any link blurs it", () => {
  const page = fake_page();
  const link = page.link("a");
  page.follow({ parentNode: link });
  assert.equal(page.facts.focused, link);
  assert.deepEqual(page.calls, ['focus a {"preventScroll":true,"focusVisible":true}']);
  page.follow({ parentNode: page.box("p") });
  assert.equal(page.facts.focused, undefined);
});

test("a link that refuses the focus or sits in a frame leaves no old link focused, and a field keeps the focus", () => {
  for (const next of [{ focusable: false }, { owner: {} }]) {
    const page = fake_page();
    page.follow(page.link("old"));
    page.follow(page.link("next", "/next", next));
    assert.equal(page.facts.focused, undefined);
    assert.equal(page.press({ shiftKey: true }), false);
  }
  const page = fake_page();
  const field = (page.facts.focused = page.box("input"));
  page.follow({ parentNode: page.box("p") });
  assert.equal(page.facts.focused, field);
});

test("Shift+Enter opens the link in the background, and every other Enter is Firefox's", () => {
  const page = fake_page();
  page.follow(page.link("a"));
  assert.equal(page.press({ shiftKey: true }), true);
  assert.deepEqual(page.opened, ["https://site.test/a"]);
  for (const fields of [{}, { ctrlKey: true }, { ctrlKey: true, shiftKey: true }, { altKey: true, shiftKey: true }, { metaKey: true, shiftKey: true }, { key: "a", shiftKey: true }, { shiftKey: true, isTrusted: false }]) assert.equal(page.press(fields), false, JSON.stringify(fields));
  assert.equal(page.opened.length, 1);
});

test("the repeats of a held Enter are dropped and open nothing", () => {
  const page = fake_page();
  page.follow(page.link("a"));
  assert.equal(page.press({ repeat: true }), true);
  assert.equal(page.press({ repeat: true, shiftKey: true }), true);
  assert.deepEqual(page.opened, []);
});

test("Shift+Enter stays Firefox's on a link the search did not focus, and in ignore mode", () => {
  const page = fake_page();
  page.follow(page.link("a"));
  page.facts.mode = "ignore";
  assert.equal(page.press({ shiftKey: true }), false);
  page.facts.mode = "normal";
  page.facts.focused = page.link("tabbed");
  assert.equal(page.press({ shiftKey: true }), false);
  assert.deepEqual(page.opened, []);
});

test("Shift+Enter clicks a link with no address to open", () => {
  const page = fake_page();
  page.follow(page.link("a", "javascript:void(0)"));
  assert.equal(page.press({ shiftKey: true }), true);
  assert.deepEqual(page.opened, []);
  assert.equal(page.calls.at(-1), "click a");
});

test("a link that lost its focus for good is forgotten, and one behind another window is not", () => {
  const page = fake_page();
  const link = page.link("a");
  page.follow(link);
  link.dispatchEvent(new Event("blur"));
  assert.equal(page.press({ shiftKey: true }), true, "another window made the link forgotten");
  page.facts.focused = undefined;
  link.dispatchEvent(new Event("blur"));
  page.facts.focused = link;
  assert.equal(page.press({ shiftKey: true }), false);
  assert.equal(page.host.match_link_, undefined);
});

test("no match takes the focus off the search's own link, and off no other", () => {
  const page = fake_page();
  page.follow(page.link("a"));
  page.follow();
  assert.equal(page.facts.focused, undefined);
  assert.equal(page.host.match_link_, undefined);
  const tabbed = (page.facts.focused = page.link("tabbed"));
  page.follow();
  assert.equal(page.facts.focused, tabbed);
});

test("item mode gets the link on a new key press while it has the focus, and nothing from a held Enter", () => {
  const page = fake_page();
  const link = page.link("a");
  page.follow();
  page.follow(link);
  assert.throws(() => page.host.match_link_!(), { message: "" });
  page.facts.pressed++;
  assert.equal(page.host.match_link_!(), link);
  page.facts.mode = "item";
  assert.equal(page.press({ shiftKey: true }), true);
  page.follow(link);
  assert.equal(page.host.match_link_!(), link, "n landed after the Enter behind it was pressed");
  // An item key ran.
  page.host.match_link_ = undefined;
  assert.equal(page.press({ shiftKey: true }), false);
});

test("in item mode a match outside any link blurs only the link the search still holds", () => {
  const page = fake_page();
  page.facts.mode = "item";
  const link = page.link("a");
  const text = { parentNode: page.box("p") };
  page.follow(link);
  page.follow(text);
  assert.equal(page.facts.focused, undefined);
  page.follow(link);
  // A move drew the box on the item of that link.
  page.host.match_link_ = undefined;
  page.follow(text);
  assert.equal(page.facts.focused, link);
  page.facts.mode = "normal";
  page.follow(text);
  assert.equal(page.facts.focused, undefined);
});

test("a second match in the same link keeps it, and arms it again after an item key", () => {
  const page = fake_page();
  const link = page.link("a");
  page.follow(link);
  page.host.match_link_ = undefined;
  page.follow(link);
  assert.equal(page.facts.focused, link);
  assert.equal(page.press({ shiftKey: true }), true);
  assert.equal(page.opened.length, 1, "two listeners answered");
});
