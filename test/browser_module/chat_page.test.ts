// The chatbot page feature (browser_module/desertfox-chat-page.js): which document it takes for the chatbot's, the bundle loads into Firefox's own content script there, and the caret sheet of its frame script.
import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { BROWSER_MODULE_PROTOCOL_VERSION as V, CHAT_PAGE_NOT_THE_CHAT } from "../../src/shared/browser_module_protocol.ts";
import { BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY, BROWSER_MODULE_FROM_MODULE_STORAGE_KEY, BROWSER_MODULE_SNAPSHOT_CONFIG_STORAGE_KEY } from "../../src/shared/config/storage_keys.ts";
import { create_firefox, source_of } from "./fake_firefox.ts";

const FILE = "desertfox-chat-page.js";
const source = source_of(FILE);
const CARET = "desertfox-browser-module:chat-caret";
const CARET_CLEAR = "desertfox-browser-module:chat-caret-clear";
const CHAT_ADDRESS = "chrome://browser/content/genai/chat.html";
const ON_CONFIG = { v: V, value: { settings: { browser_module: true, browser_module_pages: true } } };
const OFF_CONFIG = { v: V, value: { settings: { browser_module: true, browser_module_pages: false } } };
const ACCOUNT_HOST = /(?:^|\.)(?:accounts\.firefox\.com|services\.mozilla\.com)$/;
const NOT_THE_CHAT = "This is not the AI chatbot's page";
const WINDOW_ID = 7;

type Reply = { ok: boolean; error?: string; value?: string };
type Page = { address?: string; scheme?: string; host?: string; system?: boolean; content?: boolean; addon?: string; process?: string; type?: string; remote?: boolean };
const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
// Firefox's documentId of an inner window, made up but stable.
const document_id = (inner: number) => `${String(inner).padStart(8, "0")}-0000-4000-8000-00000000abcd`;

function chat_browser(browser_id: number, private_browser: boolean) {
  const shown = { inner: 50, page: {} as Page };
  const sent: { name: string; data: unknown }[] = [];
  const browsing_context = {
    get currentWindowGlobal() {
      const { address = "https://chat.test/c/1", scheme = "https", host = "chat.test", system = false, content = true, addon = "" } = shown.page;
      return { innerWindowId: shown.inner, documentURI: { spec: address }, documentPrincipal: { isSystemPrincipal: system, isContentPrincipal: content, addonId: addon, asciiHost: host, schemeIs: (name: string) => name === scheme } };
    },
  };
  const browser = {
    localName: "browser",
    browserId: browser_id,
    private_browser,
    get isRemoteBrowser() {
      return shown.page.remote ?? true;
    },
    get remoteType() {
      return shown.page.process ?? "webIsolated=https://chat.test";
    },
    getAttribute: (name: string) => (name === "type" ? (shown.page.type ?? "content") : null),
    browsingContext: browsing_context,
    messageManager: { sendAsyncMessage: (name: string, data: unknown) => void sent.push({ name, data: plain(data) }) },
  };
  return { browser, shown, sent, browsing_context };
}

// One window with a tab and the chatbot panel open on a web page, DesertFox running with the module and page code on.
function world({ private_window = false, private_access = false, config = ON_CONFIG as unknown, hosts = true } = {}) {
  const firefox = create_firefox({ extra_files: { [FILE]: source } });
  const window = firefox.make_window({ private_window });
  const win = window.win as unknown as Record<string, unknown>;
  const base = firefox.ChromeUtils.importESModule("x") as { ExtensionParent: { apiManager: { global: Record<string, unknown> } & Record<string, unknown> } & Record<string, unknown> };
  firefox.module_exports.ExtensionParent = { ...base.ExtensionParent, apiManager: { ...base.ExtensionParent.apiManager, global: { ...base.ExtensionParent.apiManager.global, windowTracker: { getId: (each: unknown) => (each === win ? WINDOW_ID : -1) } } } };
  firefox.module_exports.ExtensionDocumentId = { getDocumentId: (inner: number) => (inner > 0 ? document_id(inner) : undefined) };
  const extension = firefox.start_extension({ private_access });
  const executed: { tab_context: unknown; active: unknown; background: unknown; details: Record<string, unknown> }[] = [];
  const script = { answer: (): Promise<unknown> => Promise.resolve([null]) };
  const tab_wrapper = {
    browsingContext: "the tab's own",
    hasActiveTabPermission: true,
    executeScript(this: { browsingContext: unknown; hasActiveTabPermission: unknown }, background: unknown, details: Record<string, unknown>) {
      executed.push({ tab_context: this.browsingContext, active: this.hasActiveTabPermission, background, details: plain(details) });
      return script.answer();
    },
  };
  const background = { viewType: "background" };
  Object.assign(extension, { views: new Set([{ viewType: "popup" }, background]), tabManager: { getWrapper: () => tab_wrapper } });
  const { tab } = window.add_tab() as { tab: unknown };
  window.select(tab as never);
  window.load();
  firefox.write_state({ v: V, enabled: true, keys: [], tabs: {} });
  if (config !== null) firefox.extension_writes(BROWSER_MODULE_SNAPSHOT_CONFIG_STORAGE_KEY, config);
  const core = firefox.Services.desertfox_browser_module as { share_content_pages(route: unknown): void };
  if (hosts) core.share_content_pages({ labels: () => undefined, refuses: () => false, excluded_host: (host: string) => ACCOUNT_HOST.test(host) });
  const chat = chat_browser(900, private_window);
  const panel = { documentURI: CHAT_ADDRESS, nodePrincipal: { isSystemPrincipal: true }, browsers: [chat.browser] as unknown[], querySelectorAll: (selector: string) => (selector === "#browser-container > browser" ? panel.browsers : []) };
  const sidebar = { isOpen: true, currentID: "viewGenaiChatSidebar", browser: { contentDocument: panel as unknown } };
  win.SidebarController = sidebar;
  let next_id = 0;
  const turns = async () => {
    for (let turn = 0; turn < 6; turn++) await new Promise((resolve) => setImmediate(resolve));
  };
  async function ask(kind: string, args: Record<string, unknown>): Promise<Reply> {
    const id = `c${next_id++}`;
    firefox.extension_writes(BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY, [{ v: V, id, kind, args, sent_at: Date.now() }]);
    await turns();
    const found = ((firefox.read_holder(BROWSER_MODULE_FROM_MODULE_STORAGE_KEY) ?? []) as (Reply & { reply_to: string })[]).find((each) => each.reply_to === id);
    assert.ok(found, `no reply to ${kind}`);
    const { ok, error, value } = plain(found) as Reply;
    return { ok, ...(error === undefined ? {} : { error }), ...(value === undefined ? {} : { value }) };
  }
  const chat_id = () => document_id(chat.shown.inner);
  const find = (document = chat_id()) => ask("chat_page.find", { document });
  const load = (bundle = "vim", document = chat_id(), retry?: number) => ask("chat_page.load", { document, bundle, ...(retry === undefined ? {} : { retry }) });
  const caret = (hidden: number, document = chat_id()) => ask("chat_page.caret", { document, hidden });
  return { firefox, window, win, extension, tab, chat, panel, sidebar, executed, script, background, tab_wrapper, find, load, caret, ask, chat_id };
}

const refused = (error: string) => ({ ok: false, error });

test("the chatbot's top document is found, with its browser, its window and its privacy, and no address in the answer", async () => {
  const { find, chat } = world();
  const answer = await find();
  assert.equal(answer.ok, true);
  assert.deepEqual(JSON.parse(answer.value!), { surface: chat.browser.browserId, window_id: WINDOW_ID, private: false });
  assert.doesNotMatch(answer.value!, /chat\.test|https?:/);
});

test("an id is compared in either letter case, as Firefox's UUIDs come in lower case", async () => {
  const { find, chat_id } = world();
  assert.equal((await find(chat_id().toUpperCase())).ok, true);
});

test("only the chatbot's top document passes: an old id, a tab's, an iframe's or an unknown one is refused", async () => {
  const { find, load, caret, chat, executed } = world();
  const before = document_id(chat.shown.inner);
  chat.shown.inner = 51;
  for (const [what, id] of [["the document a navigation left", before], ["a tab's document", document_id(10)], ["an iframe's document", document_id(52)], ["a made-up id", "ffffffff-ffff-4fff-8fff-ffffffffffff"]] as const) {
    assert.deepEqual(await find(id), refused(NOT_THE_CHAT), what);
    assert.deepEqual(await load("vim", id), refused(NOT_THE_CHAT), what);
    assert.deepEqual(await caret(1, id), refused(NOT_THE_CHAT), what);
  }
  assert.equal(executed.length, 0);
  assert.equal(chat.sent.length, 0);
  assert.equal((await find()).ok, true, "the new document passes");
});

test("a page that is not a web page a content script runs on is refused, the account and Sync hosts too", async () => {
  const pages: [string, Page][] = [
    ["the system principal", { system: true }],
    ["a principal that is no content principal", { content: false }],
    ["an add-on's page", { addon: "other@example", scheme: "moz-extension", address: "moz-extension://abc/page.html" }],
    ["a file page", { scheme: "file", address: "file:///tmp/a.html" }],
    ["a blob: under a web principal", { address: "blob:https://chat.test/0b3c" }],
    ["about:blank under a web principal", { address: "about:blank" }],
    ["the PDF viewer", { scheme: "resource", address: "https://chat.test/a.pdf", content: true }],
    ["an account page", { host: "accounts.firefox.com", address: "https://accounts.firefox.com/" }],
    ["a Sync page", { host: "token.services.mozilla.com", address: "https://token.services.mozilla.com/" }],
    ["the privileged mozilla process", { process: "privilegedmozilla" }],
    ["the extension process", { process: "extension" }],
    ["a browser of another type", { type: "chrome" }],
    ["a browser that is not remote", { remote: false }],
  ];
  for (const [what, page] of pages) {
    const { find, chat } = world();
    chat.shown.page = page;
    assert.deepEqual(await find(), refused(NOT_THE_CHAT), what);
  }
  const without_hosts = world({ hosts: false });
  assert.deepEqual(await without_hosts.find(), refused(NOT_THE_CHAT), "without the content hints feature's host list nothing passes");
});

test("a browser of another sidebar panel, a closed panel, or a panel page that is not Firefox's own is refused", async () => {
  const cases: [string, (env: ReturnType<typeof world>) => void][] = [
    ["an add-on's sidebar panel", (env) => void (env.sidebar.currentID = "_key-test-addon-pages_desertfox_test_-sidebar-action")],
    ["the history panel", (env) => void (env.sidebar.currentID = "viewHistorySidebar")],
    ["a closed sidebar", (env) => void (env.sidebar.isOpen = false)],
    ["a panel document at another address", (env) => void (env.panel.documentURI = "chrome://browser/content/sidebar/sidebar-history.html")],
    ["chat.html under a principal that is not the system's", (env) => void (env.panel.nodePrincipal = { isSystemPrincipal: false })],
  ];
  for (const [what, change] of cases) {
    const env = world();
    change(env);
    assert.deepEqual(await env.find(), refused(NOT_THE_CHAT), what);
  }
});

test("the chatbot of a second window is found in that window", async () => {
  const env = world();
  const other = env.firefox.make_window();
  const other_chat = chat_browser(901, false);
  other_chat.shown.inner = 70;
  const panel = { documentURI: CHAT_ADDRESS, nodePrincipal: { isSystemPrincipal: true }, querySelectorAll: () => [other_chat.browser] };
  Object.assign(other.win as object, { SidebarController: { isOpen: true, currentID: "viewGenaiChatSidebar", browser: { contentDocument: panel } } });
  const { tab } = other.add_tab() as { tab: unknown };
  other.select(tab as never);
  const answer = await env.find(document_id(70));
  assert.equal(answer.ok, true);
  assert.equal(JSON.parse(answer.value!).surface, 901);
});

test("a private window is refused without private window access, and found as private with it", async () => {
  const without = world({ private_window: true });
  assert.deepEqual(await without.find(), refused("The browser module may not act in this window"));
  assert.deepEqual(await without.load(), refused("The browser module may not act in this window"));
  assert.equal(without.executed.length, 0);
  const allowed = world({ private_window: true, private_access: true });
  const answer = await allowed.find();
  assert.equal(answer.ok, true);
  assert.equal(JSON.parse(answer.value!).private, true);
});

test("with page code off, the toolbar switch off or no config snapshot, nothing is found or loaded", async () => {
  const off = world({ config: OFF_CONFIG });
  assert.deepEqual(await off.find(), refused("DesertFox's page code is off here"));
  assert.deepEqual(await off.load(), refused("DesertFox's page code is off here"));
  const none = world({ config: null });
  assert.deepEqual(await none.find(), refused("DesertFox's page code is off here"));
  const other_version = world({ config: { ...ON_CONFIG, v: V + 1 } });
  assert.deepEqual(await other_version.find(), refused("DesertFox's page code is off here"));
  const switched = world();
  switched.firefox.write_state({ v: V, enabled: false, keys: [], tabs: {} });
  assert.deepEqual(await switched.find(), refused("The browser module may not act in this window"));
  assert.equal(off.executed.length + none.executed.length + switched.executed.length, 0);
});

test("a malformed document id, an unknown bundle and a hidden that is not 0 or 1 are refused before anything runs", async () => {
  const { ask, executed, chat, chat_id } = world();
  for (const document of ["", "not an id", `${"a".repeat(36)}`, `{${document_id(50)}}`, 50, null, `https://chat.test/`]) {
    assert.equal((await ask("chat_page.find", { document })).error, "chat_page.find document has the wrong shape", String(document));
  }
  for (const bundle of ["content", "locked_shim", "../vim", "vim.js", "https://chat.test/x.js", "__proto__", "", 3]) {
    assert.equal((await ask("chat_page.load", { document: chat_id(), bundle })).error, "chat_page.load bundle has the wrong shape", String(bundle));
  }
  assert.deepEqual(await ask("chat_page.caret", { document: chat_id(), hidden: 2 }), refused("hidden is 0 or 1"));
  assert.equal((await ask("chat_page.caret", { document: chat_id(), hidden: "1" })).error, "chat_page.caret hidden has the wrong shape");
  assert.equal(executed.length, 0);
  assert.equal(chat.sent.length, 0);
});

test("a bundle loads through Firefox's executeScript with the chatbot's browsing context, the extension's own file and no active tab grant", async () => {
  const { load, executed, chat, background, extension } = world();
  assert.deepEqual(await load("vim_rich"), { ok: true });
  assert.equal(executed.length, 1);
  const [run] = executed;
  assert.equal(run!.tab_context, chat.browsing_context, "the chatbot's context, not the tab's");
  assert.equal(run!.active, false);
  assert.equal(run!.background, background);
  assert.deepEqual(run!.details, { file: `${extension.baseURI.spec}vim_rich.js`, code: null, frameId: null, allFrames: false, matchAboutBlank: null, runAt: "document_start", cssOrigin: null });
});

test("a bundle loads once per document: a repeat joins the first load, a new document or a reloaded DesertFox loads again", async () => {
  const env = world();
  let release: (value: unknown) => void = () => undefined;
  env.script.answer = () => new Promise((resolve) => (release = resolve));
  const first = env.load("vim");
  const second = env.load("vim");
  await new Promise((resolve) => setImmediate(resolve));
  release([null]);
  assert.deepEqual(await first, { ok: true });
  assert.deepEqual(await second, { ok: true });
  env.script.answer = () => Promise.resolve([null]);
  assert.deepEqual(await env.load("vim"), { ok: true });
  assert.equal(env.executed.length, 1, "one run for three asks");
  assert.deepEqual(await env.load("ui"), { ok: true });
  assert.equal(env.executed.length, 2, "another bundle runs");
  env.chat.shown.inner = 60;
  assert.deepEqual(await env.load("vim"), { ok: true });
  assert.equal(env.executed.length, 3, "a new document runs it again");
  const reloaded = env.firefox.start_extension();
  Object.assign(reloaded, { views: (env.extension as unknown as { views: unknown }).views, tabManager: { getWrapper: () => env.tab_wrapper } });
  env.firefox.write_state({ v: V, enabled: true, keys: [], tabs: {} });
  env.firefox.extension_writes(BROWSER_MODULE_SNAPSHOT_CONFIG_STORAGE_KEY, ON_CONFIG);
  assert.deepEqual(await env.load("vim"), { ok: true });
  assert.equal(env.executed.length, 4, "a reloaded DesertFox has an empty bundle host");
});

test("Back to a cached document keeps its record: a bundle it loaded is not run again", async () => {
  const env = world();
  assert.deepEqual(await env.load("vim"), { ok: true });
  env.chat.shown.inner = 60;
  assert.deepEqual(await env.load("vim"), { ok: true });
  assert.deepEqual(await env.load("ui"), { ok: true });
  assert.equal(env.executed.length, 3);
  env.chat.shown.inner = 50;
  assert.deepEqual(await env.load("vim"), { ok: true });
  env.chat.shown.inner = 60;
  assert.deepEqual(await env.load("ui"), { ok: true });
  assert.equal(env.executed.length, 3, "the records of both documents stayed");
});

test("a document's record goes once its document is closed, and a browser keeps at most 8 documents, the least recently used first", async () => {
  const env = world();
  const globals = new Map<number, { innerWindowId: number; isClosed?: boolean }>();
  // Firefox gives the same object for a document until it is closed.
  const descriptor = Object.getOwnPropertyDescriptor(env.chat.browsing_context, "currentWindowGlobal")!;
  Object.defineProperty(env.chat.browsing_context, "currentWindowGlobal", {
    get() {
      const global = descriptor.get!.call(env.chat.browsing_context) as { innerWindowId: number };
      if (!globals.has(global.innerWindowId)) globals.set(global.innerWindowId, global);
      return globals.get(global.innerWindowId);
    },
  });
  for (let inner = 1; inner <= 9; inner++) {
    env.chat.shown.inner = inner;
    assert.deepEqual(await env.load("vim"), { ok: true });
  }
  assert.equal(env.executed.length, 9);
  env.chat.shown.inner = 9;
  await env.load("vim");
  env.chat.shown.inner = 2;
  await env.load("vim");
  assert.equal(env.executed.length, 9, "the second oldest is still kept");
  env.chat.shown.inner = 1;
  await env.load("vim");
  assert.equal(env.executed.length, 10, "the oldest went past 8 and loads again");
  env.chat.shown.inner = 5;
  await env.load("vim");
  assert.equal(env.executed.length, 10);
  env.chat.shown.inner = 5;
  globals.get(5)!.isClosed = true;
  await env.load("vim");
  assert.equal(env.executed.length, 11, "a closed document's record is dropped, and a reused id starts again");
});

test("a retry says the bundle did not register: the record goes and the bundle runs again", async () => {
  const env = world();
  assert.deepEqual(await env.load("vim"), { ok: true });
  assert.deepEqual(await env.load("vim", env.chat_id(), 0), { ok: true });
  assert.equal(env.executed.length, 1, "retry 0 is a plain ask");
  assert.deepEqual(await env.load("vim", env.chat_id(), 1), { ok: true });
  assert.equal(env.executed.length, 2);
  assert.deepEqual(await env.load("vim"), { ok: true });
  assert.equal(env.executed.length, 2, "the new record holds");
  assert.deepEqual(await env.load("ui", env.chat_id(), 1), { ok: true });
  assert.equal(env.executed.length, 3, "a retry of a bundle with no record is a first load");
  assert.equal((await env.load("vim", env.chat_id(), 2)).ok, false);
  env.chat.shown.inner = 70;
  assert.deepEqual(await env.load("vim", document_id(50), 1), refused(NOT_THE_CHAT), "a retry for a document that left runs nothing");
  assert.equal(env.executed.length, 3);
});

test("a load Firefox refuses, as for a document that left before the script ran, is refused and tried again on the next ask", async () => {
  const env = world();
  env.script.answer = () => Promise.reject({ message: "Missing host permission for the tab" });
  assert.deepEqual(await env.load("vim"), refused("The bundle did not load"));
  env.script.answer = () => Promise.resolve([null]);
  assert.deepEqual(await env.load("vim"), { ok: true });
  assert.equal(env.executed.length, 2);
});

test("a Firefox with no background view or no executeScript loads nothing and says so", async () => {
  const no_background = world();
  Object.assign(no_background.extension, { views: new Set() });
  assert.deepEqual(await no_background.load(), refused("The bundle did not load"));
  const no_call = world();
  Object.assign(no_call.extension, { tabManager: { getWrapper: () => ({}) } });
  assert.deepEqual(await no_call.load(), refused("The bundle did not load"));
});

test("more than 100 requests in 10 s are refused, and the caret can always come back", async () => {
  const env = world();
  for (let request = 0; request < 100; request++) assert.equal((await env.find()).ok, true, `request ${request}`);
  assert.deepEqual(await env.find(), refused("Too many requests for the chatbot page at once"));
  assert.deepEqual(await env.load(), refused("Too many requests for the chatbot page at once"));
  assert.deepEqual(await env.caret(1), refused("Too many requests for the chatbot page at once"));
  assert.deepEqual(await env.caret(0), { ok: true });
  env.firefox.chrome_now = 10_001;
  assert.equal((await env.find()).ok, true, "a new window of time");
});

test("the caret's word goes to the chatbot's frame with the document's inner window id, and the caret comes back with page code off", async () => {
  const env = world();
  assert.deepEqual(await env.caret(1), { ok: true });
  assert.deepEqual(env.chat.sent, [{ name: CARET, data: { inner: 50, hidden: 1 } }]);
  env.firefox.extension_writes(BROWSER_MODULE_SNAPSHOT_CONFIG_STORAGE_KEY, OFF_CONFIG);
  assert.deepEqual(await env.caret(1), refused("DesertFox's page code is off here"));
  assert.deepEqual(await env.caret(0), { ok: true });
  assert.deepEqual(env.chat.sent.at(-1), { name: CARET, data: { inner: 50, hidden: 0 } });
});

test("every page gives the sheet back when page code goes off, the pref goes off, DesertFox stops or the module shuts down", async () => {
  const clears = (env: ReturnType<typeof world>) => env.firefox.broadcasts.filter((name) => name === CARET_CLEAR).length;
  const setting = world();
  setting.firefox.extension_writes(BROWSER_MODULE_SNAPSHOT_CONFIG_STORAGE_KEY, ON_CONFIG);
  assert.equal(clears(setting), 0, "a config that keeps page code on clears nothing");
  setting.firefox.extension_writes(BROWSER_MODULE_SNAPSHOT_CONFIG_STORAGE_KEY, OFF_CONFIG);
  assert.equal(clears(setting), 1);
  const pref = world();
  pref.firefox.set_pref(false);
  assert.ok(clears(pref) >= 1);
  const stopped = world();
  stopped.firefox.stop_addon("other@example");
  assert.equal(clears(stopped), 0, "another add-on's stop");
  stopped.firefox.stop_addon("desertfox@uhs-robert");
  assert.equal(clears(stopped), 1);
  const shut = world();
  (shut.firefox.Services.desertfox_browser_module as { shut_down(): void }).shut_down();
  assert.ok(clears(shut) >= 1);
  assert.equal(shut.firefox.addon_shutdown_listener_count(), 0, "the shutdown takes its listener down");
});

test("the hello says the part once its start ran, and only this file says it", () => {
  const env = world();
  assert.doesNotMatch(JSON.stringify(env.firefox.hello()), /chat-page/);
  assert.match(source, /core\.set_hello_flag\("chat-page", true\);\n {2}\}\n/);
});

test("a start that fails leaves the part off in the hello and the rest of the module on", () => {
  // The first Firefox import the start makes throws, as a Firefox without that module would.
  const broken = source.replace('const { ExtensionDocumentId } = ChromeUtils.importESModule("resource://gre/modules/ExtensionDocumentId.sys.mjs");', 'throw new Error("no ExtensionDocumentId");');
  assert.notEqual(broken, source);
  const firefox = create_firefox({ extra_files: { [FILE]: broken } });
  firefox.start_extension();
  firefox.make_window().load();
  const core = firefox.Services.desertfox_browser_module as { set_hello_flag(part: string, on: boolean): boolean };
  assert.equal(core.set_hello_flag("devtools", true), true, "the core still takes its parts");
  const off = (plain(firefox.hello()) as { off?: string[] }).off ?? [];
  assert.ok(off.includes("chat-page"), `the hello's off is ${JSON.stringify(off)}`);
  assert.ok(firefox.errors.some((line) => line.includes("the chatbot page feature is off for this session")), firefox.errors.join("; "));
  assert.equal(firefox.frame_scripts.some((url) => decodeURIComponent(url).includes("chat_caret_frame_script")), false, "no frame script of a part that did not start");
});

test("chrome code never runs page text: no parser, no eval, and the only file it loads is a bundle by its checked name", () => {
  for (const banned of [/JSON\.parse/, /\beval\(/, /evalInSandbox/, /\bFunction\(/, /loadSubScript/, /\.innerHTML/, /\bcode: (?!null)/]) assert.doesNotMatch(source, banned);
  assert.deepEqual([...source.matchAll(/file: ([^,]+),/g)].map((match) => match[1]), ["`${extension.baseURI.spec}${bundle}.js`"]);
});

// ---- The frame script.

function caret_frame(firefox: ReturnType<typeof world>["firefox"], { pref = true } = {}) {
  const url = firefox.frame_scripts.find((each) => decodeURIComponent(each).includes("chat_caret_frame_script"));
  assert.ok(url, "the feature adds its frame script");
  const listeners = new Map<string, ((message: { data: unknown }) => void)[]>();
  const events = new Map<string, ((event: unknown) => void)[]>();
  const sheets: string[] = [];
  const make_page = (inner: number) => {
    const page = {
      document: { inner },
      windowGlobalChild: { innerWindowId: inner },
      sheets: 0,
      windowUtils: {
        USER_SHEET: 2,
        loadSheetUsingURIString: (uri: string, type: number) => (assert.equal(type, 2), (page.sheets += 1), sheets.push(`load ${inner}`), uri),
        removeSheetUsingURIString: (uri: string, type: number) => (assert.equal(type, 2), (page.sheets -= 1), sheets.push(`remove ${inner}`), uri),
      },
    };
    return page;
  };
  const state = { content: make_page(50), pref };
  const context = vm.createContext({
    Services: { prefs: { getBoolPref: () => state.pref } },
    addMessageListener: (name: string, listener: (message: { data: unknown }) => void) => listeners.set(name, [...(listeners.get(name) ?? []), listener]),
    addEventListener: (type: string, listener: (event: unknown) => void) => events.set(type, [...(events.get(type) ?? []), listener]),
  });
  Object.defineProperty(context, "content", { get: () => state.content });
  vm.runInContext(decodeURIComponent(url.slice(url.indexOf(",") + 1)), context);
  const deliver = (name: string, data: unknown = {}) => listeners.get(name)?.forEach((listener) => listener({ data }));
  const fire = (type: string, persisted: boolean, target = state.content.document) => events.get(type)?.forEach((listener) => listener({ target, persisted }));
  return { state, make_page, sheets, deliver, fire };
}

test("the frame script loads the sheet once for the shown document and takes it out when the caret comes back", () => {
  const { firefox } = world();
  const frame = caret_frame(firefox);
  frame.deliver(CARET, { inner: 50, hidden: 1 });
  frame.deliver(CARET, { inner: 50, hidden: 1 });
  assert.equal(frame.state.content.sheets, 1, "loaded once");
  frame.deliver(CARET, { inner: 99, hidden: 0 });
  assert.equal(frame.state.content.sheets, 1, "a word for another document changes nothing");
  frame.deliver(CARET, { inner: 50, hidden: 0 });
  frame.deliver(CARET, { inner: 50, hidden: 0 });
  assert.equal(frame.state.content.sheets, 0);
  assert.deepEqual(frame.sheets, ["load 50", "remove 50"]);
});

test("the back-forward cache gives the sheet back, and Back brings it again while the page still wants it", () => {
  const { firefox } = world();
  const frame = caret_frame(firefox);
  const first = frame.state.content;
  frame.deliver(CARET, { inner: 50, hidden: 1 });
  frame.fire("pagehide", true);
  assert.equal(first.sheets, 0, "into the cache");
  frame.state.content = frame.make_page(60);
  frame.fire("pageshow", false);
  assert.equal(frame.state.content.sheets, 0, "the next page gets none");
  frame.fire("pagehide", false);
  frame.state.content = first;
  frame.fire("pageshow", true);
  assert.equal(first.sheets, 1, "Back");
  frame.deliver(CARET, { inner: 50, hidden: 0 });
  frame.fire("pagehide", true);
  frame.fire("pageshow", true);
  assert.equal(first.sheets, 0, "a page that showed its caret again gets no sheet on Back");
});

test("a pagehide for good, a frame's own pagehide and the clear word: only the top document's end or the clear take the sheet", () => {
  const { firefox } = world();
  const frame = caret_frame(firefox);
  frame.deliver(CARET, { inner: 50, hidden: 1 });
  frame.fire("pagehide", false, { inner: 77 } as never);
  assert.equal(frame.state.content.sheets, 1, "an iframe's pagehide");
  frame.fire("pagehide", false);
  assert.equal(frame.state.content.sheets, 0, "the top document's");
  frame.fire("pageshow", true);
  assert.equal(frame.state.content.sheets, 1);
  frame.deliver(CARET_CLEAR);
  assert.equal(frame.state.content.sheets, 0, "the clear");
  frame.fire("pagehide", true);
  frame.fire("pageshow", true);
  assert.equal(frame.state.content.sheets, 0, "the clear forgets what each page wanted");
});

test("with the module pref off the frame script loads no sheet", () => {
  const { firefox } = world();
  const frame = caret_frame(firefox, { pref: false });
  frame.deliver(CARET, { inner: 50, hidden: 1 });
  assert.equal(frame.state.content.sheets, 0);
});

test("a dead window's sheet calls throw, and the frame script keeps going", () => {
  const { firefox } = world();
  const frame = caret_frame(firefox);
  frame.deliver(CARET, { inner: 50, hidden: 1 });
  frame.state.content.windowUtils.removeSheetUsingURIString = () => {
    throw new Error("can't access dead object");
  };
  frame.fire("pagehide", false);
  const next = frame.make_page(60);
  frame.state.content = next;
  frame.deliver(CARET, { inner: 60, hidden: 1 });
  assert.equal(next.sheets, 1);
});

test("the feature's copies equal src/shared and the extension: the config key, the version and the caret sheet, in both halves and in the locked pages file", async () => {
  assert.match(source, new RegExp(`const CONFIG_SNAPSHOT_KEY = "${BROWSER_MODULE_SNAPSHOT_CONFIG_STORAGE_KEY}";`));
  assert.match(source, new RegExp(`const PROTOCOL_VERSION = ${V};`));
  assert.match(source, new RegExp(`const NOT_THE_CHAT = ${JSON.stringify(CHAT_PAGE_NOT_THE_CHAT)};`));
  const background = source_of("../src/background/content_messages.ts");
  const css = /const HIDDEN_FIELD_CARET_CSS = ("[^"]+");/.exec(background)![1]!;
  const sheets = [...source.matchAll(/const FIELD_CARET_SHEET = (.+);/g), ...source_of("desertfox-locked-pages.js").matchAll(/const FIELD_CARET_SHEET = (.+);/g)].map((match) => match[1]);
  assert.equal(sheets.length, 2);
  for (const sheet of sheets) assert.equal(sheet, `\`data:text/css;charset=utf-8,\${encodeURIComponent(${css})}\``);
  const messages = [...source.matchAll(/const (CARET(?:_CLEAR)?_MESSAGE) = ("[^"]+");/g)].map((match) => `${match[1]} ${match[2]}`);
  assert.deepEqual(messages, [`CARET_MESSAGE "${CARET}"`, `CARET_CLEAR_MESSAGE "${CARET_CLEAR}"`, `CARET_MESSAGE "${CARET}"`, `CARET_CLEAR_MESSAGE "${CARET_CLEAR}"`]);
});
