import assert from "node:assert/strict";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { KEYS_PANEL_GLOBAL } from "../../src/cmdline/keys_panel_types.ts";
import { FIRST_READ_DEADLINE_MS } from "../../src/shared/theme/apply.ts";
import type { KeysPanel, KeysPanelDeps } from "../../src/cmdline/keys_panel_types.ts";
import type { TreeBranch, TreeLeaf } from "../../src/shared/prefix_tree.ts";

const leaf = (id: string, label?: string): TreeLeaf => ({ kind: "leaf", steps: [{ invocation: { id }, runs_in: "content", count_rule: "ignore" }], ...(label && { label }) });
const KIND_TREE: TreeBranch = { kind: "branch", children: { x: leaf("tab.act", "Close the tab"), j: leaf("list.move", "Next row"), g: { kind: "branch", label: "Go", children: { g: leaf("list.move", "First row") } } } };
const SHARED_TREE: TreeBranch = { kind: "branch", children: { j: KIND_TREE.children.j!, g: KIND_TREE.children.g! } };

// Just enough DOM for the panel: elements that keep their children, and a host with a shadow root.
type Fake = { tag: string; className: string; textContent: string; hidden: boolean; title: string; style: Record<string, string>; children: Fake[]; append: (...nodes: (Fake | string)[]) => void; replaceChildren: (...nodes: Fake[]) => void };
function fake_element(tag = "div"): Fake {
  const element: Fake = { tag, className: "", textContent: "", hidden: true, title: "", style: {}, children: [], append: (...nodes) => void element.children.push(...(nodes as Fake[])), replaceChildren: (...nodes) => void (element.children = nodes) };
  return element;
}
// The footer appends bare strings next to its key elements.
const texts_of = (node: Fake | string): string[] => (typeof node === "string" ? [node] : [node.textContent, ...node.children.flatMap(texts_of)]).filter((text) => text !== "");
const rows_of = (surface: Fake) => {
  const frame = surface.children[1]!;
  const body = frame.children[0]!;
  return body.children[0]!.children;
};

async function load_panel(t: TestContext, extra: Partial<KeysPanelDeps> = {}) {
  const shadow = fake_element();
  const host = Object.assign(fake_element(), { attachShadow: () => shadow });
  let resized = 0;
  Object.assign(globalThis, { document: { createElement: fake_element } });
  t.after(() => void delete (globalThis as Record<string, unknown>)[KEYS_PANEL_GLOBAL]);
  await import(`../../src/cmdline/keys_panel.ts?${t.name}`);
  const factory = (globalThis as unknown as Record<string, (deps: KeysPanelDeps) => KeysPanel>)[KEYS_PANEL_GLOBAL]!;
  const deps = { host_: host as never, mode_name_: () => "list_tab", opened_: { commands: [], list_modes: { list_tab: KIND_TREE, list: SHARED_TREE } } as never, keymap_: { which_key_delay_ms: 5 } as never, close_key_: "?", resized_: () => void resized++, ...extra } satisfies KeysPanelDeps;
  const panel = factory(deps);
  return { panel, host, shadow, surface: shadow.children[2]!, resized: () => resized };
}

test("the chunk registers its factory under the name the page reads", async (t) => {
  await load_panel(t);
  assert.equal(typeof (globalThis as Record<string, unknown>)[KEYS_PANEL_GLOBAL], "function");
});

test("show_all draws the kind's keys, a divider and the shared keys, then tells the page the height changed", async (t) => {
  const { panel, host, surface, resized } = await load_panel(t);
  assert.equal(panel.is_open_(), false);
  panel.show_all_();
  assert.equal(panel.is_open_(), true);
  assert.equal(host.hidden, false);
  const rows = rows_of(surface);
  assert.deepEqual(rows.map((row) => row.className), ["row", "row divider", "row", "row group"]);
  assert.deepEqual(texts_of(rows[0]!), ["x", "➜", "Close the tab"]);
  assert.equal(resized(), 1);
  assert.ok(texts_of(surface).includes("tab keys"));
});

test("the footer names the bound key and Escape as the way to close", async (t) => {
  const { panel, surface } = await load_panel(t);
  panel.show_all_();
  assert.deepEqual(texts_of(surface).filter((text) => text === "?" || text === "ESC"), ["?", "ESC"]);
});

test("the sheet takes the panel out of the page flow and gives it no pointer", async (t) => {
  const { shadow } = await load_panel(t);
  const sheet = shadow.children[0]!.textContent;
  assert.match(sheet, /\.desertfox-whichkey \{ position: static;[^}]*pointer-events: none/);
  assert.match(sheet, /\.body \{[^}]*overflow: hidden/);
});

test("the panel takes its look from the stored ui style and stays hidden until that first read returns", async (t) => {
  let answer: (value: Record<string, unknown>) => void = () => {};
  const listeners: ((changes: Record<string, { newValue?: unknown }>, area: string) => void)[] = [];
  Object.assign(globalThis, { browser: { storage: { local: { get: () => new Promise((resolve) => (answer = resolve)) }, onChanged: { addListener: (listener: (typeof listeners)[number]) => void listeners.push(listener) } } } });
  t.after(() => void delete (globalThis as Record<string, unknown>).browser);
  const { shadow, surface } = await load_panel(t);
  const look = shadow.children[1]!;
  assert.equal(surface.style.visibility, "hidden", "no frame before the look is known");
  assert.equal(look.textContent, "");
  answer({ desertfox_theme: { dark: {}, light: {}, ui_style: { name: "neovim", panels: ".key { color: red }" } } });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(look.textContent, ".key { color: red }");
  assert.equal(surface.style.visibility, "");
  for (const listener of listeners) listener({ desertfox_theme: { newValue: { dark: {}, light: {}, ui_style: { name: "reticle", panels: ".key { color: blue }" } } } }, "local");
  assert.equal(look.textContent, ".key { color: blue }", "a ui_style change restyles the open panel");
});

test("a look read that never returns shows the panel at the deadline", async (t) => {
  Object.assign(globalThis, { browser: { storage: { local: { get: () => new Promise(() => {}) }, onChanged: { addListener: () => {} } } } });
  t.after(() => void delete (globalThis as Record<string, unknown>).browser);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { surface } = await load_panel(t);
  assert.equal(surface.style.visibility, "hidden");
  t.mock.timers.tick(FIRST_READ_DEADLINE_MS);
  assert.equal(surface.style.visibility, "");
});

test("close hides the panel and tells the page", async (t) => {
  const { panel, host, surface, resized } = await load_panel(t);
  panel.show_all_();
  panel.close_();
  assert.equal(panel.is_open_(), false);
  assert.equal(host.hidden, true);
  assert.equal(surface.children.length, 0);
  assert.equal(resized(), 2);
  panel.close_();
  assert.equal(resized(), 2, "closing a closed panel changes nothing");
});

test("a held prefix shows the keys that follow it after the delay, and the next key that ends it hides the panel", async (t) => {
  const { panel, host, surface } = await load_panel(t);
  panel.follow_prefix_(["g"]);
  assert.equal(host.hidden, true, "not before the delay");
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(host.hidden, false);
  assert.equal(panel.is_open_(), false, "a prefix panel is not the full panel");
  assert.deepEqual(rows_of(surface).map((row) => texts_of(row)[0]), ["g"]);
  assert.ok(texts_of(surface).includes("+Go"));
  panel.follow_prefix_(undefined);
  assert.equal(host.hidden, true);
});

test("a prefix that ends before the delay shows no panel", async (t) => {
  const { panel, host } = await load_panel(t);
  panel.follow_prefix_(["g"]);
  panel.follow_prefix_(undefined);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(host.hidden, true);
});

test("a delay of zero or a skipped prefix shows no panel for a held key", async (t) => {
  const off = await load_panel(t, { keymap_: { which_key_delay_ms: 0 } as never });
  off.panel.follow_prefix_(["g"]);
  const skipped = await load_panel(t, { keymap_: { which_key_delay_ms: 5, which_key_skip: ["g"] } as never });
  skipped.panel.follow_prefix_(["g"]);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.deepEqual([off.host.hidden, skipped.host.hidden], [true, true]);
});

test("a prefix that leads nowhere shows no panel", async (t) => {
  const { host, panel } = await load_panel(t);
  panel.follow_prefix_(["z"]);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(host.hidden, true);
});

test("the full panel stays when a key ends a prefix, and goes only on close", async (t) => {
  const { panel } = await load_panel(t);
  panel.show_all_();
  panel.follow_prefix_(undefined);
  assert.equal(panel.is_open_(), true);
  panel.close_();
  assert.equal(panel.is_open_(), false);
});

test("the full panel comes back when a prefix drawn over it ends, and one close still hides it", async (t) => {
  const { panel, host, surface } = await load_panel(t);
  panel.show_all_();
  panel.follow_prefix_(["g"]);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.deepEqual(rows_of(surface).map((row) => texts_of(row)[0]), ["g"], "the prefix panel replaces the full one");
  panel.follow_prefix_(undefined);
  assert.equal(host.hidden, false);
  assert.ok(texts_of(surface).includes("tab keys"));
  assert.equal(panel.is_open_(), true);
  panel.close_();
  assert.deepEqual([panel.is_open_(), host.hidden], [false, true]);
});
