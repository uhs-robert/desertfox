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
const { ADDON_PANEL_KEYS, ADDON_POPUP_KEYS, is_own_key } = await import("../../src/shared/key_sets.ts");
const { current_keymap } = await import("../../src/shared/prefix_tree.ts");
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
const on_panel = (prefix: string[]) => ask(prefix, { url: ADDON, frameId: surface_frame_of(42), tab, surface_kind: "sidebar" });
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
const surface_table = (surface_keys: typeof ADDON_PANEL_KEYS | null = ADDON_PANEL_KEYS, addon_popup_keys: typeof ADDON_PANEL_KEYS | null = ADDON_POPUP_KEYS) => {
  const keymap = local.get(COMPILED_KEYMAP_STORAGE_KEY) as never;
  const check = (id: string, args: Record<string, unknown> | undefined) => {
    const command = registry.get(id);
    const checked = command && check_args(command, args);
    return checked?.ok ? checked.args : undefined;
  };
  return which_key_table_of_keymap(keymap, scope_tree_of(keymap, locked_page_command_ids(registry.list()), check)!, (id) => registry.get(id), { links: true, filters: true, states: true, texts: true, frames: true, visuals: true, media: true, inspects: true, grabs: true, media_modes: true, grab_moves: true, items: true }, { mode_rows: { sidebar_keys: [], chrome_hint_keys: [], tab_range_keys: [], ...(surface_keys && { surface_keys }), ...(addon_popup_keys && { addon_popup_keys }) }, max_panels: MAX_WHICH_KEY_PANELS, media_which_key: true, limits: { modes: MAX_WHICH_KEY_KEYMAP_MODES, root_rows: MAX_WHICH_KEY_ROOT_ROWS } })!;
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
  assert.deepEqual(keys([]).sort(), ["#", "$", "*", ",", "/", "0", ":", ";", "?", "<A-?>", "<C-[>", "<C-d>", "<C-f>", "<C-g>", "<C-u>", "<C-v>", "<CS-g>", "<Escape>", "<S-Escape>", "F", "G", "N", "V", "[", "]", "^", "e", "f", "g", "h", "i", "j", "k", "l", "n", "v", "y", "z", "{", "}", "E"].sort());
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

test("a popup's ask for keys answers no rows, as a panel's does", async () => {
  for (const prefix of [[], ["g"], ["e"], ...STORED_PREFIXES]) {
    const answer = await handlers.list_keys.run({ type: "list_keys", mode: "normal", prefix, url: ADDON } as never, { url: ADDON, frameId: surface_frame_of(42), tab, surface_kind: "popup" } as never);
    assert.deepEqual(answer.rows, [], prefix.join(""));
  }
});

test("an add-on's tab page gets no stored row, only one row that says they are hidden, and the keys of the page unchanged elsewhere", async () => {
  const page = { url: ADDON, title: "Vault" };
  for (const prefix of [[], ["g"], ["s", "/"]]) {
    const answer = JSON.stringify(await ask(prefix, { url: ADDON, frameId: 0, tab: { ...tab, ...page } }));
    assert.equal(answer, JSON.stringify(await on_tab_page(prefix, page)), prefix.join(""));
  }
  for (const prefix of ["'", "m", "q", "@", '"'].map((key) => [key]).concat([["g", "o"]])) {
    const answer = await ask(prefix, { url: ADDON, frameId: 0, tab: { ...tab, ...page } });
    assert.ok(!JSON.stringify(answer).includes(STORED), `a stored row reaches the page: ${prefix.join("")}`);
    assert.deepEqual(answer.rows.map((row) => row.command), ["Hidden on add-on pages"], prefix.join(""));
  }
  const workspaces = JSON.stringify(await ask(["w"], { url: ADDON, frameId: 0, tab: { ...tab, ...page } }));
  assert.ok(!workspaces.includes(STORED), workspaces.slice(0, 300));
});

test("a subframe of an add-on's tab page is withheld by its tab's page", async () => {
  const answer = await ask(["'"], { url: "https://frame.test/", frameId: 3, tab: { ...tab, url: ADDON } });
  assert.deepEqual(answer.rows.map((row) => row.command), ["Hidden on add-on pages"]);
});

test("a web page still reads each stored row", async () => {
  for (const prefix of STORED_PREFIXES) assert.ok(JSON.stringify(await ask(prefix, { url: tab.url, frameId: 0, tab })).includes(STORED), prefix.join(""));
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
  const run = (invocations: unknown[]) => content_handlers(deps as never).run.run({ type: "run", mode: "normal", invocations } as never, { url: ADDON, frameId: surface_frame_of(42), tab, surface_kind: "sidebar" } as never);
  assert.deepEqual(await run([site_search]), { ok: true });
  assert.deepEqual(shown, [[7, "No i search for this site", 0]]);
  assert.deepEqual(await run([site_search, { id: "page.item" }]), { ok: true });
  assert.equal(shown.length, 1, "a key that runs nowhere says nothing");
});

// The oracle is the compiled normal tree read against the popup set one invocation at a time, so it shares no walk with the list's builder.
type Node = { kind: "branch"; children: Record<string, Node> } | { kind: "leaf"; steps: { invocation: { id: string; args?: Record<string, unknown>; prompt?: unknown } }[]; otherwise?: Node };
const own_paths = (own: typeof ADDON_PANEL_KEYS, node: Node, path: string[], into: Set<string>): boolean => {
  if (node.kind === "leaf") {
    const runs = (leaf: Node): boolean => leaf.kind === "leaf" && leaf.steps.every(({ invocation }) => is_own_key(own, invocation as never)) && (!leaf.otherwise || runs(leaf.otherwise));
    const ok = runs(node);
    if (ok) into.add(path.join(" "));
    return ok;
  }
  let any = false;
  for (const [token, child] of Object.entries(node.children)) if (own_paths(own, child, [...path, token], into)) any = true;
  if (any && path.length > 0) into.add(path.join(" "));
  return any;
};
const listed_paths = (table: ReturnType<typeof surface_table>, source: "surface" | "addon_popup") => {
  const paths = new Set<string>();
  for (const row of table.keymap_modes?.[source]?.root?.rows ?? []) paths.add(row.keys);
  for (const [prefix, panel] of Object.entries(table.modes?.[source] ?? {})) for (const row of panel.rows) paths.add(`${prefix} ${row.keys}`);
  return paths;
};

test("a popup's list holds exactly the keys of the popup set: none it lacks, and none of its keys left out", () => {
  const table = surface_table();
  const normal = current_keymap(local.get(COMPILED_KEYMAP_STORAGE_KEY) as never)!.modes.normal as unknown as Node;
  for (const [source, own] of [["addon_popup", ADDON_POPUP_KEYS], ["surface", ADDON_PANEL_KEYS]] as const) {
    const expected = new Set<string>();
    own_paths(own, normal, [], expected);
    const listed = listed_paths(table, source);
    // The panel's list also holds the sidebar keys that run on the tab, tested below.
    if (source === "surface") for (const path of ["E", "E b", "E h", "E s", "E o", "E a", "E x"]) expected.add(path);
    assert.deepEqual([...listed].filter((path) => !expected.has(path)).sort(), [], `${source}: a listed key its set lacks`);
    assert.deepEqual([...expected].filter((path) => !listed.has(path)).sort(), [], `${source}: a key of its set that the list lacks`);
  }
  // The popup's list is smaller than the panel's: no `:`, no pane keys, and no pick into a background tab.
  const popup = listed_paths(table, "addon_popup");
  for (const path of [":", "E", "e"]) assert.equal(popup.has(path) && path !== "e", false, path);
  assert.equal(popup.has("F"), false);
  assert.equal(listed_paths(table, "surface").has("F"), true, "the panel keeps F");
  assert.deepEqual([surface_table(ADDON_PANEL_KEYS, null).keymap_modes?.addon_popup, surface_table(ADDON_PANEL_KEYS, null).modes?.addon_popup], [undefined, undefined], "with no popup set there is no popup list");
});

test("a panel's list adds the sidebar keys that run on the tab, picked by command, and no other key of the tab", () => {
  const table = surface_table();
  const paths = listed_paths(table, "surface");
  for (const path of ["E b", "E h", "E s", "E o", "E a", "E x"]) assert.equal(paths.has(path), true, path);
  for (const path of ["E E", "d", "x", "o", "T"]) assert.equal(paths.has(path), false, `${path} shows`);
  assert.equal(listed_paths(table, "addon_popup").has("E"), false, "the popup lists no sidebar key");
  const named = new Map((table.modes?.surface?.E?.rows ?? []).map((row) => [row.keys, row.command]));
  assert.ok(named.get("b"), "the row of Eb names a command");
});

test("a user's own binding of a sidebar command shows in a panel's list, and a key of another command on the same path does not", () => {
  const keymap = structuredClone(local.get(COMPILED_KEYMAP_STORAGE_KEY)) as never as { modes: { normal: { children: Record<string, { kind: string; children?: Record<string, unknown> }> } } };
  const normal = (current_keymap(keymap as never)!.modes.normal as unknown) as { children: Record<string, { children: Record<string, unknown> }> };
  const toggle = normal.children["E"]!.children["b"] as { kind: "leaf" };
  const close = normal.children["E"]!.children["x"];
  normal.children["Z"] = { kind: "branch", children: { z: toggle, q: close } } as never;
  normal.children["Q"] = { kind: "branch", children: { q: normal.children["d"] } } as never;
  const table = which_key_table_of_keymap(keymap as never, scope_tree_of(keymap as never, locked_page_command_ids(registry.list()), (id, args) => {
    const command = registry.get(id);
    const checked = command && check_args(command, args);
    return checked?.ok ? checked.args : undefined;
  })!, (id) => registry.get(id), { links: true, filters: true, states: true, texts: true, frames: true, visuals: true, media: true, inspects: true, grabs: true, media_modes: true, grab_moves: true, items: true }, { mode_rows: { sidebar_keys: [], chrome_hint_keys: [], tab_range_keys: [], surface_keys: ADDON_PANEL_KEYS }, max_panels: MAX_WHICH_KEY_PANELS, media_which_key: true, limits: { modes: MAX_WHICH_KEY_KEYMAP_MODES, root_rows: MAX_WHICH_KEY_ROOT_ROWS } })!;
  const paths = listed_paths(table, "surface");
  assert.deepEqual(["Z z", "Z q"].map((path) => paths.has(path)), [true, true]);
  assert.equal(paths.has("Q q") || paths.has("Q"), false, "a tab key under its own prefix shows");
});

test("a module that does not know the popup source ignores it: the list names are plain, and the new set and list come after the old ones", () => {
  const table = surface_table();
  assert.ok(table.modes?.addon_popup && table.modes.surface, "both sets go out");
  // The module reads only the sources and list names it knows, and the new ones are plain additions after the old ones.
  const names = Object.keys(table.keymap_modes!);
  assert.ok(names.indexOf("addon_popup") > names.indexOf("surface"), "the new list goes after the old ones, so a limit on lists drops it first");
  assert.ok(names.every((name) => /^[a-z][a-z_]{0,23}$/.test(name)), "every list name passes the older module's check");
});
