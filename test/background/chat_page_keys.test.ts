// What the chatbot's page reads of the background: its keymap cut to its own keys, and a key list that holds nothing of a store or the tab.
import assert from "node:assert/strict";
import { test } from "node:test";

const local = new Map<string, unknown>();
const area = { get: async (key: string) => (local.has(key) ? { [key]: local.get(key) } : {}), set: async () => undefined, remove: async () => undefined };
Object.assign(globalThis, { browser: { storage: { local: area, session: area, onChanged: { addListener: () => undefined } }, runtime: { getURL: (path: string) => `moz-extension://own/${path}`, id: "desertfox@test" } } });

await import("../../src/background/command_modules.ts");
const { compile_config } = await import("../../src/background/compile.ts");
const { content_handlers } = await import("../../src/background/content_messages.ts");
const { surface_frame_of } = await import("../../src/background/surfaces.ts");
const { empty_config } = await import("../../src/shared/config/config_load.ts");
const { DEFAULT_KEYMAP } = await import("../../src/shared/keys/default_keymap.ts");
const { COMPILED_KEYMAP_STORAGE_KEY } = await import("../../src/shared/prefix_tree.ts");
const { registry } = await import("../../src/shared/registry/builtin.ts");
const { browser_mark_store } = await import("../../src/background/mark_store.ts");
const { browser_macro_recorder } = await import("../../src/background/macro_recorder.ts");

const config = empty_config();
local.set(COMPILED_KEYMAP_STORAGE_KEY, compile_config({ config: config as never, default_keymap: DEFAULT_KEYMAP, get_command: (id) => registry.get(id), enum_sources: { search_engines: [], containers: [] } }).compiled);
Object.assign(browser_mark_store, { items: async () => [{ key: "A", url: "https://a.test/made-up-stored-text", title: "made-up-stored-text", x: 0, y: 5 }] });

const handlers = content_handlers({ get_config: async () => config, browser_module: { bar_active: async () => true }, macro_replay: { holds_tab: () => false } } as never);
const CHAT = "https://chat.test/c/1";
const tab = { id: 7, windowId: 1, url: "moz-extension://vault/list.html", title: "made-up title", incognito: false };
const sender = { url: CHAT, frameId: surface_frame_of(900), tab, surface_kind: "chat", documentId: "doc" } as never;
type Leaf = { kind: "leaf"; steps: { invocation: { id: string }; runs_in: string }[] };
type Branch = { kind: "branch"; children: Record<string, Leaf | Branch> };
const leaf_at = (tree: Branch, ...tokens: string[]): Leaf => tokens.reduce<Leaf | Branch>((node, token) => (node as Branch).children[token]!, tree) as Leaf;

test("the chatbot's keymap keeps its own keys, and sends any other leaf whole to the background to run on the tab or be refused", async () => {
  const reply = await handlers.read_keymap.run({ type: "read_keymap", url: CHAT } as never, sender);
  const page = JSON.parse(reply as string) as { keymap: { modes: { normal: Branch } }; bar?: boolean };
  const normal = page.keymap.modes.normal;
  assert.equal(leaf_at(normal, "j").steps[0]!.runs_in, "content", "scroll is the page's own");
  for (const token of [":", "/"]) assert.deepEqual([leaf_at(normal, token).steps[0]!.runs_in], ["background"], `${token} reaches the background, which refuses it with a toast`);
  assert.equal(leaf_at(normal, "g", "a").steps.length >= 1, true);
  assert.deepEqual(leaf_at(normal, "g", "a").steps.map((step) => step.runs_in), ["background"], "ga would ask the chatbot about its own page");
  assert.notEqual(page.bar, true, "the page draws its own badge");
});

test("the same read for a tab's frame is not cut", async () => {
  const reply = await handlers.read_keymap.run({ type: "read_keymap", url: CHAT } as never, { url: CHAT, frameId: 0, tab: { ...tab, url: CHAT } } as never);
  const page = JSON.parse(reply as string) as { keymap: { modes: { normal: Branch } } };
  assert.equal(leaf_at(page.keymap.modes.normal, ":").steps[0]!.runs_in, "content");
});

test("the chatbot's key list holds its own keys, and no row of a store and nothing of the tab", async () => {
  const root = await handlers.list_keys.run({ type: "list_keys", mode: "normal", prefix: [], url: CHAT } as never, sender);
  const keys = root.rows.map((row) => row.keys);
  assert.ok(keys.includes("j") && keys.includes("f"), keys.join(" "));
  assert.ok(!keys.includes(":") && !keys.includes("/"), "the keys that draw the line are not listed");
  for (const prefix of [["m"], ["'"], ["q"], ["@"], ["w"], ['"']]) {
    const answer = await handlers.list_keys.run({ type: "list_keys", mode: "normal", prefix, url: CHAT } as never, sender);
    const text = JSON.stringify(answer);
    for (const secret of ["made-up-stored-text", "made-up title", "vault"]) assert.equal(text.includes(secret), false, `${prefix.join("")} ${secret}`);
  }
});

test("the chatbot's key list also shows the keys that run on the tab its window shows", async () => {
  const list = async (prefix: string[]) => (await handlers.list_keys.run({ type: "list_keys", mode: "normal", prefix, url: CHAT } as never, sender)).rows.map((row) => row.keys);
  const root = await list([]);
  for (const key of ["E", "J", "K"]) assert.ok(root.includes(key), `${key} in ${root.join(" ")}`);
  const sidebar = await list(["E"]);
  for (const key of ["a", "x"]) assert.ok(sidebar.includes(key), `E${key} in ${sidebar.join(" ")}`);
  assert.ok(!root.includes("m") && !root.includes(":"), "a key that runs nowhere is not listed");
});

test("a panel's key list is still empty", async () => {
  const answer = await handlers.list_keys.run({ type: "list_keys", mode: "normal", prefix: [], url: "moz-extension://vault/panel.html" } as never, { url: "moz-extension://vault/panel.html", frameId: surface_frame_of(42), tab, surface_kind: "sidebar" } as never);
  assert.deepEqual(answer.rows, []);
});

test("a macro being recorded on a tab is not sent to the chatbot's page, which would draw a badge it cannot clear, but is sent to the tab's frame", async () => {
  Object.assign(browser_macro_recorder, { register_of: async () => "a" });
  try {
    const keymap_of = async (from: unknown) => JSON.parse((await handlers.read_keymap.run({ type: "read_keymap", url: CHAT } as never, from as never)) as string) as { recording?: string };
    assert.equal((await keymap_of(sender)).recording, undefined);
    assert.equal((await keymap_of({ url: CHAT, frameId: 0, tab: { ...tab, url: CHAT } })).recording, "a");
  } finally {
    delete (browser_macro_recorder as { register_of?: unknown }).register_of;
  }
});
