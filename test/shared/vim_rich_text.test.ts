// The flat text of an editing host: lines per block, breaks, atomic inlines and the map between flat boundaries and DOM points. A fake tree gives the DOM members the walk reads.

import assert from "node:assert/strict";
import { test } from "node:test";
import { ATOMIC_PLACEHOLDER, build_rich_text } from "../../src/shared/vim_rich/text.ts";

type Fake = { nodeType: number; localName?: string; data?: string; display?: string; white_space?: string; isContentEditable?: boolean; parentNode: Fake | null; childNodes: Fake[]; nextSibling: Fake | null };

function node(init: Partial<Fake>, children: Fake[] = []): Fake {
  const made: Fake = { nodeType: 1, parentNode: null, childNodes: children, nextSibling: null, ...init };
  children.forEach((child, at) => {
    child.parentNode = made;
    child.nextSibling = children[at + 1] ?? null;
  });
  return made;
}
const el = (tag: string, children: Fake[] = [], init: Partial<Fake> = {}): Fake => node({ localName: tag, display: ["span", "b", "img", "a"].includes(tag) ? "inline" : "block", ...init }, children);
const txt = (data: string): Fake => node({ nodeType: 3, data });
const br = (): Fake => el("br", [], { display: "inline" });

const path = (target: Fake): number[] => (target.parentNode ? [...path(target.parentNode), target.parentNode.childNodes.indexOf(target)] : []);
// Document order of two points: the path of the node then the offset, shorter first when one is a prefix.
function compare(a: number[], b: number[]): number {
  for (let at = 0; at < Math.min(a.length, b.length); at++) if (a[at] !== b[at]) return a[at]! - b[at]!;
  return a.length - b.length;
}
const contains = (outer: Fake, inner: Fake): boolean => inner === outer || (!!inner.parentNode && contains(outer, inner.parentNode));

const win = {
  getComputedStyle: (element: Fake) => ({ display: element.display ?? "block", whiteSpace: element.white_space ?? "normal" }),
  document: {
    createRange: () => {
      let start: number[] = [];
      return {
        setStart: (target: Fake, offset: number) => void (start = [...path(target), offset]),
        comparePoint: (target: Fake, offset: number) => Math.sign(compare([...path(target), offset], start)),
      };
    },
  },
} as unknown as Window & typeof globalThis;

function host_of(children: Fake[], white_space = "normal") {
  const host = el("div", children, { isContentEditable: true, white_space });
  Object.assign(host, { contains: (other: Fake) => contains(host, other) });
  for (const child of children) wire(child, host);
  return { host, model: build_rich_text(win, host as unknown as HTMLElement) };
}
// A fake `contains` for each node, so the text map can tell a point inside the host.
function wire(target: Fake, host: Fake): void {
  Object.assign(target, { contains: (other: Fake) => contains(target, other) });
  for (const child of target.childNodes) wire(child, host);
}
const point = (model: ReturnType<typeof host_of>["model"], index: number) => {
  const found = model.edge_at_(index) as unknown as { node: Fake; offset: number } | undefined;
  return found && { node: found.node, offset: found.offset };
};

test("each block is one line", () => {
  const one = txt("one");
  const two = txt("two");
  const { model } = host_of([el("p", [one]), el("p", [two])]);
  assert.equal(model.text, "one\ntwo");
  assert.deepEqual(point(model, 3), { node: one, offset: 3 });
  assert.deepEqual(point(model, 4), { node: two, offset: 0 });
  assert.equal(model.index_of_(two as unknown as Node, 1), 5);
});

test("an empty block is an empty line, at its placeholder break", () => {
  const empty = el("p", [br()]);
  const { model } = host_of([el("p", [txt("one")]), empty, el("p", [txt("two")])]);
  assert.equal(model.text, "one\n\ntwo");
  assert.deepEqual(point(model, 4), { node: empty, offset: 0 });
  assert.equal(model.index_of_(empty as unknown as Node, 0), 4);
  assert.equal(model.index_of_(empty as unknown as Node, 1), 4);
});

test("a break between text ends a line and a trailing break does not", () => {
  assert.equal(host_of([el("p", [txt("a"), br(), txt("b")])]).model.text, "a\nb");
  assert.equal(host_of([el("p", [txt("a"), br()])]).model.text, "a");
  assert.equal(host_of([txt("a"), br(), br()]).model.text, "a\n");
  assert.equal(host_of([el("p", [br()])]).model.text, "");
});

test("an empty line between two breaks has a point at its own break", () => {
  const second = br();
  const paragraph = el("p", [txt("a"), br(), second, txt("b")]);
  const { model } = host_of([paragraph]);
  assert.equal(model.text, "a\n\nb");
  assert.deepEqual(point(model, 2), { node: paragraph, offset: 2 });
  assert.equal(model.index_of_(paragraph as unknown as Node, 2), 2);
});

test("an atomic inline is one placeholder character with a point on each side", () => {
  const image = el("img");
  const first = txt("a");
  const second = txt("b");
  const paragraph = el("p", [first, image, second]);
  const { model } = host_of([paragraph]);
  assert.equal(model.text, `a${ATOMIC_PLACEHOLDER}b`);
  assert.deepEqual(point(model, 1), { node: first, offset: 1 });
  assert.deepEqual(point(model, 2), { node: paragraph, offset: 2 });
  assert.equal(model.index_of_(paragraph as unknown as Node, 1), 1);
  assert.equal(model.index_of_(paragraph as unknown as Node, 2), 2);
  assert.equal(model.index_of_(paragraph as unknown as Node, 3), 3);
});

test("a non-editable island inside the host is atomic too", () => {
  const { model } = host_of([el("p", [txt("a"), el("span", [txt("chip")], { isContentEditable: false }), txt("b")])]);
  assert.equal(model.text, `a${ATOMIC_PLACEHOLDER}b`);
});

test("blanks collapse as the page shows them, and a no-break space is a space that stays", () => {
  assert.equal(host_of([el("p", [txt("a   b\n c")])]).model.text, "a b c");
  assert.equal(host_of([el("p", [txt("a  b")])]).model.text, "a  b");
  assert.equal(host_of([txt("  "), el("p", [txt("a")]), txt("\n  "), el("p", [txt("b")])]).model.text, "a\nb");
});

test("a preformatted host keeps its blanks", () => {
  assert.equal(host_of([el("p", [txt("a   b")], { white_space: "pre-wrap" })], "pre-wrap").model.text, "a   b");
});

test("a point at the end of a block is the end of its line, and between blocks the start of the next", () => {
  const one = el("p", [txt("one")]);
  const two = el("p", [txt("two")]);
  const { host, model } = host_of([one, two]);
  assert.equal(model.index_of_(one as unknown as Node, 1), 3);
  assert.equal(model.index_of_(host as unknown as Node, 1), 4);
  assert.equal(model.index_of_(host as unknown as Node, 2), 7);
});

test("a point outside the host has no index", () => {
  const { model } = host_of([el("p", [txt("one")])]);
  assert.equal(model.index_of_(el("p") as unknown as Node, 0), undefined);
});

test("an inline wrapper keeps its line, and the point after the last character of a run is the end of that run", () => {
  const first = txt("ab");
  const bold = txt("cd");
  const { model } = host_of([el("p", [first, el("b", [bold])])]);
  assert.equal(model.text, "abcd");
  assert.deepEqual(point(model, 2), { node: first, offset: 2 });
  assert.deepEqual(point(model, 4), { node: bold, offset: 2 });
});

test("an empty host has the point at its start", () => {
  const { host, model } = host_of([]);
  assert.deepEqual(point(model, 0), { node: host, offset: 0 });
  assert.equal(model.index_of_(host as unknown as Node, 0), 0);
});

test("a break before a hidden element is still the trailing break", () => {
  const { model } = host_of([el("p", [txt("a"), br(), el("span", [], { display: "none" })])]);
  assert.equal(model.text, "a");
});

test("the end of preformatted text that ends in a line feed has a point", () => {
  const data = txt("a\n");
  const { model } = host_of([el("p", [data], { white_space: "pre-wrap" })], "pre-wrap");
  assert.equal(model.text, "a\n");
  assert.deepEqual(point(model, 2), { node: data, offset: 2 });
});

test("break-spaces, which ProseMirror's own sheet sets, keeps spaces and line feeds like pre-wrap", () => {
  const { model } = host_of([el("p", [txt("a  b\nc")], { white_space: "break-spaces" })], "break-spaces");
  assert.equal(model.text, "a  b\nc");
});
