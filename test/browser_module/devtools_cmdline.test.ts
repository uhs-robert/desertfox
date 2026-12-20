// The DevTools `:` key (browser_module/desertfox-devtools.js): it asks the extension for the command line panel over the tab that the toolbox inspects.
// A docked toolbox sits in the browser container of that tab. A toolbox opened as a tab names the tab in its address. A DevTools window of its own has neither (measured), so DevToolsShim maps it: its toolbox, then the tab whose toolbox that is.
import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import * as protocol from "../../src/shared/browser_module_protocol.ts";
import { BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY, BROWSER_MODULE_FROM_MODULE_STORAGE_KEY } from "../../src/shared/config/storage_keys.ts";
import { Node } from "./chrome_dom.ts";
import { COMMANDS_FILE, create_firefox, key_event, source_of } from "./fake_firefox.ts";

const settle = () => new Promise((resolve) => setImmediate(resolve));
const STATE = { v: 1, enabled: true, keys: [], tabs: {} };
const TABLE = [...protocol.DEVTOOLS_TREE_KEYS, ...protocol.DEVTOOLS_FLAGGED_KEYS.flatMap(({ keys }) => keys), protocol.DEVTOOLS_CMDLINE_KEY];
const INSPECTED_BROWSER_ID = 55;
const toolbox_address = (id: number, type = "tab") => `about:devtools-toolbox?type=${type}&id=${id}`;
const BARE = "about:devtools-toolbox";

type Host = "docked" | "window" | "tab";

// The toolbox document and the frame above it. Docked, the frame is in the inspected tab's browser container. In a window, it is in a window with no tab list. As a tab, the toolbox is the tab's own document.
function toolbox_document(host: Host, win: { document: unknown }, address: string, container: { contains(node: unknown): boolean; frame?: unknown }) {
  const holder = { classList: { contains: (name: string) => name === "devtools-toolbox-iframe" }, ownerDocument: { defaultView: host === "window" ? {} : win, ...(win.document as object) } };
  if (host === "docked") container.frame = holder;
  const view = Object.assign(new Node("#view"), { frameElement: null, browsingContext: { isContent: false, embedderElement: holder } });
  const doc = { documentURI: address, defaultView: view };
  return (local_name: string) => Object.assign(new Node(local_name), { ownerDocument: doc }) as unknown as Node;
}

// `shim_maps: false` stands for a DevTools window whose toolbox is no tab's, as for a closed tab or a remote target.
function world({ host = "docked" as Host, address = undefined as string | undefined, mapped = true, shim_maps = true, private_window = false, table = TABLE as unknown } = {}) {
  address ??= host === "tab" ? toolbox_address(INSPECTED_BROWSER_ID) : BARE;
  const firefox = create_firefox({ extra_files: { [COMMANDS_FILE]: source_of(COMMANDS_FILE) } });
  firefox.start_extension();
  const inspected = { linkedBrowser: { browsingContext: { browserId: INSPECTED_BROWSER_ID } } };
  const other_tab = { linkedBrowser: { browsingContext: { browserId: 99 } } };
  const browser_window = firefox.make_window({ private_window });
  browser_window.load();
  browser_window.add_tab();
  const container: { contains(node: unknown): boolean; frame?: unknown } = { contains: (node) => node === container.frame };
  const other_container = { contains: () => false };
  Object.assign(browser_window.win.gBrowser, { tabs: mapped ? [other_tab, inspected] : [other_tab], getBrowserContainer: (browser: unknown) => (browser === inspected.linkedBrowser ? container : other_container) });
  // The id the extension's tab tracker gives that tab.
  const tab_id = (browser_window.win as unknown as { ChromeUtils: { importESModule(url: string): { ExtensionParent: { apiManager: { global: { tabTracker: { getId(tab: unknown): number } } } } } } }).ChromeUtils.importESModule("x").ExtensionParent.apiManager.global.tabTracker.getId(inspected);
  const devtools_window = host === "window" ? firefox.make_window({ devtools_window: true }) : undefined;
  if (devtools_window) devtools_window.open();
  // The tab a DevTools window's `:` puts in front. The stand-in's own selectedTab only reads.
  let selected: unknown = other_tab;
  Object.defineProperty(browser_window.win.gBrowser, "selectedTab", { get: () => selected, set: (tab: unknown) => void (selected = tab) });
  const toolbox = { topWindow: devtools_window?.win };
  firefox.module_exports = { DevToolsShim: { isInitialized: () => true, getToolboxes: () => [{ topWindow: browser_window.win }, toolbox], getToolboxForTab: (tab: unknown) => (shim_maps && tab === inspected ? toolbox : null) } };
  const services = firefox.Services as { wm: { getEnumerator: (type: string | null) => unknown[] } };
  const enumerate = services.wm.getEnumerator;
  services.wm.getEnumerator = (type) => (type === "navigator:browser" ? [browser_window.win] : enumerate(type));
  const host_window = devtools_window ?? browser_window;
  firefox.write_state(STATE);
  const make = toolbox_document(host, browser_window.win, address, container);
  const field = make("input");
  const area = make("div");
  if (table !== null) firefox.extension_writes(BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY, [{ v: 1, id: "t0", kind: "devtools.keys", args: { keys: table }, sent_at: Date.now() }]);
  const press = (key: string, target: Node = area, patch = {}) => host_window.press(key_event(key, { target, originalTarget: target, ...patch })).prevented;
  const asks = () => (firefox.read_holder(BROWSER_MODULE_FROM_MODULE_STORAGE_KEY) as { kind?: string; args?: Record<string, unknown> }[] | undefined ?? []).map((message) => JSON.parse(JSON.stringify(message)) as { kind?: string; args?: Record<string, unknown> }).filter((message) => message.kind === "devtools_cmdline.ask").map((message) => message.args);
  const core = firefox.Services.desertfox_browser_module as { take_cancelled_line(win: unknown): boolean };
  // The extension's reply to the newest ask.
  const answer = (reply: Record<string, unknown>) => {
    const ask = (firefox.read_holder(BROWSER_MODULE_FROM_MODULE_STORAGE_KEY) as { id: string; kind?: string }[]).filter(({ kind }) => kind === "devtools_cmdline.ask").at(-1)!;
    firefox.extension_writes(BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY, [{ v: 1, reply_to: ask.id, ...reply }]);
  };
  const cancelled = () => core.take_cancelled_line(devtools_window ? host_window.win : vm.runInContext("globalThis", host_window.win.context!));
  return { firefox, press, asks, answer, cancelled, field, area, tab_id, selected: () => selected, inspected };
}

// A toolbox opened as a tab reaches this claim only once the core treats its document as DevTools (a change of the core's guard that is not in yet). The stand-in gives its frame the toolbox class so the key arrives, and only the address then names the tab.
for (const host of ["docked", "tab"] as const) {
  test(`${host}: : asks for the line over the tab the toolbox inspects, and the key stops in the module`, async () => {
    const env = world({ host });
    await settle();
    assert.equal(env.press(":"), true);
    await settle();
    assert.deepEqual(env.asks(), [{ tab_id: env.tab_id }]);
  });
}

test("a DevTools window of its own asks for the line over the tab whose toolbox it holds, and puts that tab in front first", async () => {
  const env = world({ host: "window" });
  await settle();
  assert.equal(env.press(":"), true);
  await settle();
  assert.deepEqual(env.asks(), [{ tab_id: env.tab_id }]);
  assert.equal(env.selected(), env.inspected);
});

// DesertFox has no private window access here, so a private tab's id stays in the module.
test("a DevTools window whose toolbox is no tab's, or a private tab's, asks without one and selects nothing", async () => {
  for (const options of [{ shim_maps: false }, { private_window: true }]) {
    const env = world({ host: "window", ...options });
    await settle();
    assert.equal(env.press(":"), true, JSON.stringify(options));
    await settle();
    assert.deepEqual(env.asks(), [{}], JSON.stringify(options));
    assert.notEqual(env.selected(), env.inspected, JSON.stringify(options));
  }
});

test(": in an editable DevTools field still types, and a modifier or a frame target passes too", async () => {
  const env = world();
  await settle();
  assert.equal(env.press(":", env.field), false);
  assert.equal(env.press(":", env.area, { ctrlKey: true }), false);
  assert.equal(env.press(":", Object.assign(env.area, { localName: "iframe" })), false);
  assert.deepEqual(env.asks(), []);
});

// `mapped: false` stands for a tab that is not in the toolbox's own window, or for a closed one.
test("a toolbox that maps to no tab asks without one (an other kind, an id of nothing, extra or repeated parameters such as a remote target, a tab of another window)", async () => {
  const cases = [{ host: "tab", address: toolbox_address(INSPECTED_BROWSER_ID, "other") }, { host: "tab", address: toolbox_address(1234) }, { host: "tab", mapped: false }, { host: "tab", address: `${BARE}?type=tab` }, { host: "tab", address: `${BARE}?type=tab&id=x` }, { host: "tab", address: `${BARE}?id=${INSPECTED_BROWSER_ID}&remoteId=abc&type=tab` }, { host: "tab", address: `${BARE}?type=tab&id=${INSPECTED_BROWSER_ID}&id=${INSPECTED_BROWSER_ID}` }, { host: "docked", mapped: false }] as const;
  for (const options of cases) {
    const env = world(options);
    await settle();
    assert.equal(env.press(":"), true, JSON.stringify(options));
    await settle();
    assert.deepEqual(env.asks(), [{}], JSON.stringify(options));
  }
});

test("a table without the row, as from an older extension, leaves : to DevTools", async () => {
  const env = world({ table: protocol.DEVTOOLS_TREE_KEYS });
  await settle();
  assert.equal(env.press(":"), false);
  assert.deepEqual(env.asks(), []);
});

test("keys typed behind : in DevTools are held for the line, and an ask that opened no line gives them back to DevTools", async () => {
  // The extension's handler shows its own notice when no line opens, so its reply is ok then too.
  for (const [host, reply] of [["docked", { ok: true }], ["window", { ok: true }], ["docked", { ok: false, error: "no" }]] as const) {
    const env = world({ host });
    await settle();
    env.press(":");
    assert.ok(["a", "Enter"].every((key) => env.press(key)), host);
    assert.equal(env.press("b", env.field), true, `${host}: a field is no way around the hold`);
    env.answer(reply);
    assert.equal(env.press("b", env.field), false, host);
  }
});

test(": Escape in DevTools cancels the line on its way, until the extension answered the ask", async () => {
  for (const host of ["docked", "window"] as const) {
    const env = world({ host });
    await settle();
    env.press(":");
    assert.equal(env.press("Escape"), true, host);
    assert.deepEqual([env.cancelled(), env.cancelled()], [true, false], host);
    env.press(":");
    env.press("Escape");
    env.answer({ ok: true });
    assert.equal(env.cancelled(), false, host);
  }
});

test("of the DevTools table only : goes out with the line mark", async () => {
  for (const { key, action } of TABLE) {
    const env = world();
    await settle();
    const core = env.firefox.Services.desertfox_browser_module as { send_key(...args: unknown[]): unknown };
    const { send_key } = core;
    const marked: unknown[] = [];
    core.send_key = (...args) => ((args[3] as { opens_line?: boolean } | undefined)?.opens_line === true && marked.push(args[1]), send_key(...args));
    env.press(key);
    assert.deepEqual(marked, action === "cmdline.open" ? ["devtools_cmdline.ask"] : [], key);
  }
});
