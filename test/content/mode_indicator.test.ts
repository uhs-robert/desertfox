import assert from "node:assert/strict";
import { test } from "node:test";
import { NEOVIM_PANELS } from "../support/ui_style_files.ts";

// Just enough DOM for the badge: a root that holds the appended hosts, and a host that remembers its attribute.
type FakeNode = {
  style: { cssText: string; pointerEvents: string; setProperty: () => void; removeProperty: () => void };
  className: string;
  textContent: string;
  attributes: Map<string, string>;
  parent: FakeRoot | undefined;
  attachShadow: () => { append: () => void };
  setAttribute: (name: string, value: string) => void;
  removeAttribute: (name: string) => void;
  remove: () => void;
};
type FakeRoot = {
  children: FakeNode[];
  append: (node: FakeNode) => void;
  querySelectorAll: (selector: string) => FakeNode[];
  querySelector: (selector: string) => FakeNode | undefined;
};

function fake_node(): FakeNode {
  const node: FakeNode = {
    style: { cssText: "", pointerEvents: "", setProperty: () => {}, removeProperty: () => {} },
    className: "",
    textContent: "",
    attributes: new Map(),
    parent: undefined,
    attachShadow: () => ({ append: () => {} }),
    setAttribute: (name: string, value: string) =>
      void node.attributes.set(name, value),
    removeAttribute: (name: string) => void node.attributes.delete(name),
    remove: () =>
      void node.parent?.children.splice(node.parent.children.indexOf(node), 1),
  };
  return node;
}

function fake_root(): FakeRoot {
  const root: FakeRoot = {
    children: [],
    append: (node) => {
      node.remove();
      node.parent = root;
      root.children.push(node);
    },
    querySelector: (selector: string) => root.children.find((node) => node.attributes.has(selector.slice(selector.indexOf("[") + 1, -1))),
    querySelectorAll: (selector: string) => {
      // The surface mount also looks up layered hosts to restack them, and the fake page has none.
      if (selector !== ":scope > [data-desertfox-badge]") return [];
      return root.children.filter((node) => node.attributes.has("data-desertfox-badge"));
    },
  };
  return root;
}

function page_with_orphan_badge() {
  const root = fake_root();
  const window_stub = {} as { top?: unknown };
  window_stub.top = window_stub;
  Object.assign(globalThis, { window: window_stub, document: { documentElement: root, createElement: fake_node } });
  const orphan = fake_node();
  orphan.setAttribute("data-desertfox-badge", "");
  orphan.setAttribute("data-desertfox-mode", "visual");
  root.append(orphan);
  return { root, orphan };
}

test("a badge left by an earlier instance is removed when a new instance shows its own", async () => {
  const { root, orphan } = page_with_orphan_badge();
  const { show_mode_label } = await import("../../src/content/mode_indicator.ts");
  show_mode_label("normal");
  show_mode_label("visual");

  assert.equal(root.children.length, 1);
  assert.notEqual(root.children[0], orphan);
});

test("a page element that carries the mode attribute survives the cleanup", async () => {
  const { root } = page_with_orphan_badge();
  const page_owned = fake_node();
  page_owned.setAttribute("data-desertfox-mode", "mine");
  root.append(page_owned);
  const { show_mode_label } = await import("../../src/content/mode_indicator.ts");
  show_mode_label("normal");

  assert.ok(root.children.includes(page_owned));
  // Besides the page element and the new badge, the root holds the backdrop reset style.
  assert.equal(root.children.filter((node) => !node.textContent.includes("::backdrop")).length, 2);
});

test("outside the key-test build the badge host carries no mode attribute a page could read", async () => {
  const { root } = page_with_orphan_badge();
  const { show_mode_label } = await import("../../src/content/mode_indicator.ts");
  show_mode_label("normal", "normal");

  const badge = root.children.find((node) => node.attributes.has("data-desertfox-badge"));
  assert.ok(badge?.attributes.has("data-desertfox-badge"));
  assert.equal(badge?.attributes.has("data-desertfox-mode"), false);
});

test("a new instance with no badge to show still removes the orphan, without loading the ui bundle", async () => {
  const { root } = page_with_orphan_badge();
  const { show_mode_label } = await import("../../src/content/ui_proxy.ts");
  show_mode_label();

  assert.equal(root.children.length, 0);
});

test("the badge style reads the mode tokens and the bg_core text token", async () => {
  page_with_orphan_badge();
  const STYLE = NEOVIM_PANELS;
  for (const mode of ["normal", "insert", "ignore", "caret", "visual", "item", "media"]) assert.match(STYLE, new RegExp(`:where\\(\\.desertfox-mode\\[data-mode="${mode}"\\]\\) \\{ background: var\\(--desertfox-mode-${mode},`));
  assert.match(STYLE, /:where\(\.desertfox-mode\[data-mode="visual_line"\]\) \{ background: var\(--desertfox-mode-visual,/);
  assert.match(STYLE, /:where\(\.desertfox-mode:is\(\[data-mode="normal"\][^)]*\)\) \{ color: var\(--desertfox-bg-core,/);
  assert.doesNotMatch(STYLE, /:where\(\.desertfox-mode\[data-mode\]\) \{ color:/);
});
