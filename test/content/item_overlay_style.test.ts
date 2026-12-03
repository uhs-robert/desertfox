import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { create_item_overlay } from "../../src/content/item/overlay.ts";
import { THEME_STORAGE_KEY } from "../../src/shared/theme/apply.ts";

type Node = { textContent: string; style: { cssText: string; visibility?: string }; isConnected: boolean; remove: () => void; attachShadow: () => { append: (...nodes: Node[]) => void } };
type Listener = (changes: Record<string, { newValue?: unknown }>, area: string) => void;

// Builds the overlay over a fake page. The overlay makes the host, the box, the structure sheet and the look sheet in that order.
function build(read: () => Promise<Record<string, unknown>>) {
  const made: Node[] = [];
  const listeners: Listener[] = [];
  const element = (): Node => {
    const node: Node = { textContent: "", style: { cssText: "" }, isConnected: false, remove: () => {}, attachShadow: () => ({ append: () => {} }) };
    made.push(node);
    return node;
  };
  Object.assign(globalThis, {
    document: { createElement: element, documentElement: { append: () => {} } },
    browser: { storage: { local: { get: read }, onChanged: { addListener: (listener: Listener) => void listeners.push(listener) } } },
  });
  create_item_overlay(() => "item", () => ({ left_: () => false, stop_: () => {} }), () => {}, () => undefined, () => {});
  const [host, , structure, look] = made as [Node, Node, Node, Node];
  return { host, structure, look, listeners };
}

const record = (panels: string) => ({ [THEME_STORAGE_KEY]: { dark: {}, light: {}, ui_style: { name: "neovim", panels } } });
const settle = () => new Promise((resolve) => setImmediate(resolve));

test("the item box draws the ui style of the stored record after its structure sheet, and follows a change with no reload", async (t) => {
  t.after(() => mock.timers.reset());
  mock.timers.enable({ apis: ["setTimeout"] });
  const { structure, look, listeners } = build(async () => record(":where(.desertfox-item-box) { border: 2px solid red }"));
  assert.match(structure.textContent, /position: fixed;[^}]*pointer-events: none/);
  assert.doesNotMatch(structure.textContent, /border:|border-radius|box-shadow/, "the structure sheet draws no look");
  assert.equal(look.textContent, "", "no look before the read returns");
  await settle();
  assert.equal(look.textContent, ":where(.desertfox-item-box) { border: 2px solid red }");
  for (const listener of listeners) listener({ [THEME_STORAGE_KEY]: { newValue: record(":where(.desertfox-item-box) { border: 2px solid blue }")[THEME_STORAGE_KEY] } }, "local");
  assert.match(look.textContent, /blue/);
});

test("the item host is hidden until the first read returns", async (t) => {
  t.after(() => mock.timers.reset());
  mock.timers.enable({ apis: ["setTimeout"] });
  const { host } = build(async () => record(""));
  assert.match(host.style.cssText, /visibility: hidden/);
  assert.equal(host.style.visibility, undefined, "hidden at the start");
  await settle();
  assert.equal(host.style.visibility, "", "shown by the first read");
});

test("a read that fails or never returns does not hide the box for good", async (t) => {
  t.after(() => mock.timers.reset());
  mock.timers.enable({ apis: ["setTimeout"] });
  const failed = build(() => Promise.reject(new Error("storage closed")));
  await settle();
  assert.equal(failed.host.style.visibility, "");
  const hung = build(() => new Promise(() => {}));
  await settle();
  assert.equal(hung.host.style.visibility, undefined);
  mock.timers.tick(1000);
  assert.equal(hung.host.style.visibility, "");
});
