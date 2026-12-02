// What which-key and a site search show for a panel of another add-on, which can read what DesertFox draws there: the panel's own keys and their labels, listed by the module over the page, and nothing the user stored or of the tab.
import assert from "node:assert/strict";
import { test } from "node:test";

const local = new Map<string, unknown>();
const area = { get: async (key: string) => (local.has(key) ? { [key]: local.get(key) } : {}), set: async () => undefined, remove: async () => undefined };
Object.assign(globalThis, { browser: { storage: { local: area, session: area, onChanged: { addListener: () => undefined } }, runtime: { getURL: (path: string) => `moz-extension://own/${path}`, id: "desertfox@test" } } });

await import("../../src/background/command_modules.ts");
const { requirement_lookup, site_engine_for } = await import("../../src/background/availability.ts");
const { compile_config } = await import("../../src/background/compile.ts");
const { content_handlers } = await import("../../src/background/content_messages.ts");
const { list_keys } = await import("../../src/background/list_keys.ts");
const { browser_mark_store } = await import("../../src/background/mark_store.ts");
const { browser_quickmark_store } = await import("../../src/background/quickmark_store.ts");
const { browser_register_store } = await import("../../src/background/register_store.ts");
const { surface_frame_of } = await import("../../src/background/surfaces.ts");
const { browser_workspaces } = await import("../../src/background/workspace_browser.ts");
const { empty_config } = await import("../../src/shared/config/config_load.ts");
const { DEFAULT_KEYMAP } = await import("../../src/shared/keys/default_keymap.ts");
const { COMPILED_KEYMAP_STORAGE_KEY } = await import("../../src/shared/prefix_tree.ts");
const { registry } = await import("../../src/shared/registry/builtin.ts");
const { check_args } = await import("../../src/shared/registry/check_args.ts");
const { which_key_table_of_keymap } = await import("../../src/background/browser_module.ts");
const { locked_page_command_ids, scope_tree_of } = await import("../../src/shared/browser_module_scope.ts");
const { ADDON_PANEL_KEYS } = await import("../../src/shared/key_sets.ts");
const { MAX_WHICH_KEY_KEYMAP_MODES, MAX_WHICH_KEY_PANELS, MAX_WHICH_KEY_ROOT_ROWS } = await import("../../src/shared/browser_module_protocol.ts");

const STORED = "made-up stored text";
const TAB_SITE = "made-up tab site";
const config = {
  ...empty_config(),
  search_engines: { first: { url: "https://first.test/?q={query}", label: "First", hosts: ["first.test"] }, second: { url: "https://second.test/?q={query}", label: TAB_SITE, hosts: ["second.test"] } },
  keymap: { site_keys: { i: ["first", "second"] } },
};
local.set(COMPILED_KEYMAP_STORAGE_KEY, compile_config({ config: config as never, default_keymap: DEFAULT_KEYMAP, get_command: (id) => registry.get(id), enum_sources: { search_engines: ["first", "second"], containers: [] } }).compiled);
const register_items = async () => [{ name: "a", description: STORED }];
Object.assign(browser_register_store, { items: register_items, macro_items: register_items });
Object.assign(browser_mark_store, { items: async () => [{ key: "A", url: `https://a.test/${STORED}`, title: STORED, x: 0, y: 5 }] });
Object.assign(browser_quickmark_store, { table: async () => ({ g: `https://a.test/${STORED}` }) });
Object.assign(browser_workspaces, { rows: async () => [{ id: "1", num: 1, name: STORED, count: 1, sound: false, here: true, muted: false }, { id: "2", num: 99, name: STORED, count: 1, sound: false, here: true, muted: false }] });

const handlers = content_handlers({ get_config: async () => config } as never);
const ADDON = "moz-extension://vault/panel.html";
const tab = { id: 7, windowId: 1, url: "https://second.test/page", title: "made-up title", incognito: false };
const ask = (prefix: string[], sender: unknown) => handlers.list_keys.run({ type: "list_keys", mode: "normal", prefix, url: ADDON }, sender as never);
const on_panel = (prefix: string[]) => ask(prefix, { url: ADDON, frameId: surface_frame_of(42), tab });
// The prefixes whose rows read a store, and the one that reads the tab's site.
const STORED_PREFIXES = [["g", "o"], ["'"], ["m"], ["q"], ["@"], ["w"], ['"']];

// A tab page's answer with every reader, made without the handler.
const on_tab_page = (prefix: string[], page: { url: string; title: string }) =>
  list_keys(area as never, (id) => registry.get(id), { mode: "normal", prefix }, {
    availability: { page, requirement_of: requirement_lookup(config as never), site_engine_label_of: (invocation) => (config.search_engines as Record<string, { label: string }>)[site_engine_for(config.search_engines as never, invocation.site_search?.engines ?? [], page) ?? ""]?.label },
    addresses: [page.url],
    registers: register_items,
    marks: () => browser_mark_store.items("", false),
    quickmarks: () => browser_quickmark_store.table({}, false),
    macros: register_items,
    workspaces: () => browser_workspaces.rows(1),
  });

// A panel draws no list. The module lists its keys over the page from the state's table, which the keymap alone builds.
const surface_table = (surface_keys: typeof ADDON_PANEL_KEYS | null = ADDON_PANEL_KEYS) => {
  const keymap = local.get(COMPILED_KEYMAP_STORAGE_KEY) as never;
  const check = (id: string, args: Record<string, unknown> | undefined) => {
    const command = registry.get(id);
    const checked = command && check_args(command, args);
    return checked?.ok ? checked.args : undefined;
  };
  return which_key_table_of_keymap(keymap, scope_tree_of(keymap, locked_page_command_ids(registry.list()), check)!, (id) => registry.get(id), true, true, true, true, { sidebar_keys: [], chrome_hint_keys: [], tab_range_keys: [], ...(surface_keys && { surface_keys }) }, true, true, true, true, MAX_WHICH_KEY_PANELS, true, true, true, true, true, { modes: MAX_WHICH_KEY_KEYMAP_MODES, root_rows: MAX_WHICH_KEY_ROOT_ROWS })!;
};

test("a panel's which-key holds no stored text and nothing of the tab, and the background answers a panel's ask with no rows", async () => {
  const table = surface_table();
  const text = JSON.stringify([table.keymap_modes?.surface, table.modes?.surface]);
  for (const secret of [STORED, TAB_SITE, "second.test", "made-up title", "more by name"]) assert.equal(text.includes(secret), false, secret);
  for (const prefix of [[], ...STORED_PREFIXES, ["s", "/"]]) assert.deepEqual((await on_panel(prefix)).rows, [], prefix.join(""));
});

test("a panel's which-key lists the panel's own keys alone, with no empty group, and a group of other keys has no rows", () => {
  const table = surface_table();
  const keys = (prefix: string[]) => (prefix.length === 0 ? table.keymap_modes?.surface?.root : table.modes?.surface?.[prefix.join(" ")])?.rows.map((row) => row.keys) ?? [];
  assert.deepEqual(keys([]).sort(), ["#", "$", "*", ",", "/", ":", ";", "?", "<A-?>", "<C-[>", "<C-b>", "<C-d>", "<C-f>", "<C-u>", "<C-v>", "<Escape>", "<S-Escape>", "F", "G", "N", "V", "[", "]", "^", "e", "f", "g", "h", "i", "j", "k", "l", "n", "v", "y", "z", "{", "}", "E"].sort());
  assert.deepEqual(keys(["g"]).sort(), ["V", "g", "i"]);
  assert.deepEqual(keys(["e"]).sort(), ["D", "e", "h", "j", "k", "l"]);
  assert.deepEqual(keys(["z"]).sort(), ["b", "t", "z"]);
  assert.deepEqual(keys(["y"]).sort(), ["L", "l"]);
  // The keys that open the line with a command typed in do nothing in a panel, so they are not listed.
  for (const prefix of [["a"], ["s"], ["t"], [";", "u"], ["d"], ["w"], ["t", "g"], ["r"], ["b"], ["q"], ["m"], ["g", "o"], ["'"]]) assert.deepEqual(keys(prefix), [], prefix.join(""));
  // With the add-ons setting off no panel can run page code, and the table carries no list of its keys.
  const off = surface_table(null);
  assert.deepEqual([off.keymap_modes?.surface, off.modes?.surface], [undefined, undefined]);
});

test("an add-on's tab page gets the same bytes as before, with each stored row", async () => {
  const page = { url: ADDON, title: "Vault" };
  for (const prefix of [[], ["g"], ...STORED_PREFIXES, ["s", "/"]]) {
    const answer = JSON.stringify(await ask(prefix, { url: ADDON, frameId: 0, tab: { ...tab, ...page } }));
    assert.equal(answer, JSON.stringify(await on_tab_page(prefix, page)), prefix.join(""));
    if (STORED_PREFIXES.includes(prefix)) assert.ok(answer.includes(STORED), `the case reads no store: ${prefix.join("")} ${answer}`);
  }
});

test("a web page that the same keys are asked on still reads its site's label", async () => {
  const answer = JSON.stringify(await Promise.all([["s", "/"]].map((prefix) => ask(prefix, { url: tab.url, frameId: 0, tab }))));
  assert.ok(answer.includes(TAB_SITE), answer.slice(0, 300));
});

test("a site search that the tab's site lacks says so in the tab, and the panel hears nothing of it", async () => {
  const shown: unknown[] = [];
  const deps = {
    get_config: async () => ({ search_engines: {}, settings: {} }),
    is_own_page: () => false,
    macro_replay: { wait_unless_from: async () => undefined },
    cmdline: { opened_on_addon_page: async () => false },
    router_deps: { show_refusal: async (tab_id: unknown, refusal: { message: string }, frame_id: unknown) => void shown.push([tab_id, refusal.message, frame_id]) },
    router: { run: async () => assert.fail("the key ran") },
  };
  const site_search = { id: "open.search", site_search: { letter: "i", engines: ["none"] } };
  const run = (invocations: unknown[]) => content_handlers(deps as never).run.run({ type: "run", mode: "normal", invocations } as never, { url: ADDON, frameId: surface_frame_of(42), tab } as never);
  assert.deepEqual(await run([site_search]), { ok: true });
  assert.deepEqual(shown, [[7, "No i search for this site", 0]]);
  assert.deepEqual(await run([site_search, { id: "page.item" }]), { ok: true });
  assert.equal(shown.length, 1, "a key that runs nowhere says nothing");
});
