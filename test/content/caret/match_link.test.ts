import assert from "node:assert/strict";
import { test } from "node:test";
import { create_match_link, link_around } from "../../../src/content/caret/match_link.ts";

type FakeNode = { name: string; parentNode?: FakeNode; assignedSlot?: FakeNode; host?: FakeNode; ownerDocument?: unknown; matches?: (selector: string) => boolean };

function fake_page() {
  const own_document = {};
  const calls: string[] = [];
  const opened: string[] = [];
  const facts = { mode: "normal", focused: undefined as unknown };
  let listener: ((event: unknown) => void) | undefined;
  Object.assign(globalThis, { document: own_document, window: { addEventListener: (_type: string, added: typeof listener) => (listener = added) } });
  const box = (name: string, parentNode?: FakeNode): FakeNode & Record<string, unknown> => ({ name, ...(parentNode && { parentNode }), ownerDocument: own_document, matches: () => false, blur: () => (calls.push(`blur ${name}`), (facts.focused = undefined)) });
  const link = (name: string, href = `/${name}`, { focusable = true, owner = own_document as unknown } = {}) => ({
    ...box(name),
    ownerDocument: owner,
    baseURI: "https://site.test/",
    matches: () => true,
    getAttribute: () => href,
    click: () => calls.push(`click ${name}`),
    focus: (options: unknown) => (calls.push(`focus ${name} ${JSON.stringify(options)}`), focusable && (facts.focused = found_nodes.get(name))),
  });
  const found_nodes = new Map<string, unknown>();
  const add = <Kind extends { name: string }>(node: Kind) => (found_nodes.set(node.name, node), node);
  const follow = create_match_link({ get_mode: () => facts.mode as never, focused_: () => facts.focused as never }, (url) => void opened.push(url));
  // True when the key was taken from the page.
  const press = (fields: Record<string, unknown> = {}): boolean => {
    let taken = 0;
    listener!({ key: "Enter", isTrusted: true, preventDefault: () => taken++, stopImmediatePropagation: () => taken++, ...fields });
    return taken === 2;
  };
  return { box, link: (...args: Parameters<typeof link>) => add(link(...args)), follow: follow as unknown as (node: unknown) => void, press, calls, opened, facts };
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
