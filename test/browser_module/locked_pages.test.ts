import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { BROWSER_MODULE_PROTOCOL_VERSION as V, MAX_STATE_SURFACES } from "../../src/shared/browser_module_protocol.ts";
import { BUNDLE_NAMES } from "../../src/shared/bundles.ts";
import {
  BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY,
  BROWSER_MODULE_FROM_MODULE_STORAGE_KEY,
  BROWSER_MODULE_SNAPSHOT_CONFIG_STORAGE_KEY,
  BROWSER_MODULE_SNAPSHOT_KEYMAP_STORAGE_KEY,
  BROWSER_MODULE_SNAPSHOT_THEME_STORAGE_KEY,
  BROWSER_MODULE_SNAPSHOT_WHICH_KEY_STORAGE_KEY,
} from "../../src/shared/config/storage_keys.ts";
import { create_firefox, key_event, source_of } from "./fake_firefox.ts";

const LOCKED_FILE = "desertfox-locked-pages.js";
const CONTENT_HINTS_FILE = "desertfox-content-hints.js";
const source = source_of(LOCKED_FILE);
const plain = (value: unknown) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));
const settle = async () => {
  for (let turn = 0; turn < 10; turn++) await new Promise((resolve) => setImmediate(resolve));
};

const PDF_PRINCIPAL = { spec: "resource://pdf.js/web/viewer.html", isSystemPrincipal: false, addonId: "", originAttributes: { userContextId: 0 } };
const SYSTEM_PRINCIPAL = { spec: "[System Principal]", isSystemPrincipal: true, addonId: "", originAttributes: { userContextId: 0 } };
const ON_CONFIG = { v: V, value: { settings: { browser_module: true, browser_module_pages: true } } };
const KEYMAP = { v: V, value: { format_version: 1, modes: {} } };

type Principal = typeof PDF_PRINCIPAL;
type Page = { principal: Principal; uri: string; inner: number };

const JSON_VIEWER = { ...PDF_PRINCIPAL, spec: "resource://devtools/client/jsonview/" };
const source_of_page = (uri: string): Page => ({ principal: { ...PDF_PRINCIPAL, spec: uri }, uri, inner: 5 });
const blob_of_page = (maker: string, uri: string): Page => ({ principal: { ...PDF_PRINCIPAL, spec: maker }, uri, inner: 5 });
// The page kinds past the PDF viewer and Reader View, as Firefox shows them: view-source: under a principal whose spec is the view-source: address, the JSON viewer under its own principal on the response's address, and a blob: page under its maker's principal.
const PAGE_CODE_KINDS: Page[] = [
  source_of_page("view-source:https://a.test/"),
  source_of_page("view-source:http://a.test/x.json"),
  source_of_page("view-source:file:///tmp/a.html"),
  { principal: JSON_VIEWER, uri: "https://a.test/x.json", inner: 5 },
  { principal: JSON_VIEWER, uri: "http://a.test/x.json", inner: 5 },
  { principal: JSON_VIEWER, uri: "file:///tmp/x.json", inner: 5 },
  blob_of_page("https://a.test/", "blob:https://a.test/0b3c5d7e-0000-4000-8000-000000000001"),
  blob_of_page("http://127.0.0.1:8080/", "blob:http://127.0.0.1:8080/0b3c5d7e-0000-4000-8000-000000000002"),
  blob_of_page("file:///tmp/a.html", "blob:file:///0b3c5d7e-0000-4000-8000-000000000003"),
];
const BLOB_PAGE = PAGE_CODE_KINDS.at(-3)!;
const ADDON_BASE = "moz-extension://0123abcd-0000-4000-8000-00000000cafe/";
const addon_page = (patch: Partial<Principal> = {}, uri = `${ADDON_BASE}vault.html`): Page => ({ principal: { ...PDF_PRINCIPAL, spec: `${ADDON_BASE}vault.html`, addonId: "other@example", ...patch }, uri, inner: 5 });
const ADDON_POLICIES = { getByID: (id: string) => ({ "other@example": { isPrivileged: false }, "built-in@example": { isPrivileged: true }, "desertfox@uhs-robert": { isPrivileged: false } })[id] ?? null };
const ADDONS_ON = { v: V, value: { settings: { browser_module: true, browser_module_pages: true, browser_module_addons: true } } };
const ADDONS_OFF = { v: V, value: { settings: { browser_module: true, browser_module_pages: true, browser_module_addons: false } } };
type FakeSandbox = { Promise: PromiseConstructor; desertfox_locked_transport?: Transport };
type Transport = {
  extension_id: string;
  base_url: string;
  alive: () => boolean;
  call: (text: string) => Promise<string>;
  load_bundle: (name: string) => Promise<{ ok: boolean }>;
  snapshot: (part: string) => unknown;
  on_snapshot: (listener: (part: string) => void) => void;
  on_push: (listener: (text: string) => Promise<string>) => void;
  set_mode_active?: (on: boolean) => void;
  set_field_caret?: (hidden: boolean) => void;
};

// The frame script as Firefox runs it in a tab's process: `content` is the shown page, and its messages go to the parent half through the fake's message manager.
function frame_of(frame_source: string, to_parent: (name: string, data: unknown) => void, { pref = true, already_shown = undefined as Page | undefined } = {}) {
  const listeners = new Map<string, ((message: { data: unknown }) => void)[]>();
  const events = new Map<string, ((event: unknown) => void)[]>();
  const sandboxes: { principal: unknown; options: Record<string, unknown>; global: FakeSandbox }[] = [];
  const nuked: unknown[] = [];
  const loaded: string[] = [];
  const observers = new Set<unknown>();
  const sent: { name: string; data: Record<string, unknown> }[] = [];
  // The listeners each shown page's window got, in the order they were added.
  const page_listeners: ((event: unknown) => void)[] = [];
  const frame = {
    content: undefined as unknown as { windowUtils: unknown; document: { nodePrincipal: Principal; documentURI: string }; windowGlobalChild: { innerWindowId: number }; addEventListener: (type: string, listener: (event: unknown) => void) => void; removeEventListener: (type: string, listener: (event: unknown) => void) => void },
    pref,
  };
  const context = vm.createContext({
    Components: {
      utils: {
        Sandbox(principal: unknown, options: Record<string, unknown>) {
          const global: FakeSandbox = { Promise };
          sandboxes.push({ principal, options, global });
          return global;
        },
        cloneInto: (value: unknown) => value,
        exportFunction: (fn: unknown) => fn,
        waiveXrays: (value: unknown) => value,
        nukeSandbox: (sandbox: unknown) => nuked.push(sandbox),
        reportError: (text: unknown) => assert.fail(`the frame script reported ${String(text)}`),
        getGlobalForObject: () => ({ WebExtensionPolicy: ADDON_POLICIES }),
      },
      interfaces: { nsISupportsPRUint64: {} },
    },
    Services: {
      prefs: { getBoolPref: () => frame.pref },
      scriptSecurityManager: { createContentPrincipal: (uri: { spec: string }) => ({ extension: uri.spec }) },
      io: { newURI: (spec: string) => ({ spec }) },
      obs: { addObserver: (observer: unknown) => observers.add(observer), removeObserver: (observer: unknown) => observers.delete(observer) },
    },
    ChromeUtils: { compileScript: async (url: string) => ({ executeInGlobal: () => void loaded.push(url) }) },
    sendAsyncMessage: (name: string, data: Record<string, unknown>) => {
      sent.push({ name, data: plain(data) });
      to_parent(name, plain(data));
    },
    addMessageListener: (name: string, listener: (message: { data: unknown }) => void) => listeners.set(name, [...(listeners.get(name) ?? []), listener]),
    addEventListener: (type: string, listener: (event: unknown) => void, options?: unknown) => events.set(type, [...(events.get(type) ?? []), Object.assign(listener, { options })]),
  });
  Object.defineProperty(context, "content", { get: () => frame.content });
  // The user sheets each shown page holds, by its inner window id.
  const sheets = new Map<number, string[]>();
  const show = ({ principal, uri, inner }: Page) => {
    page_listeners.length = 0;
    const held = sheets.get(inner) ?? [];
    sheets.set(inner, held);
    const windowUtils = {
      USER_SHEET: 2,
      loadSheetUsingURIString: (sheet: string, type: number) => void (type === 2 && held.push(sheet)),
      removeSheetUsingURIString: (sheet: string, type: number) => void (type === 2 && held.includes(sheet) && held.splice(held.indexOf(sheet), 1)),
    };
    frame.content = { windowUtils, document: { nodePrincipal: principal, documentURI: uri }, windowGlobalChild: { innerWindowId: inner }, addEventListener: (type, listener) => void (type === "keydown" && page_listeners.push(listener)), removeEventListener: (type, listener) => void (type === "keydown" && page_listeners.includes(listener) && page_listeners.splice(page_listeners.indexOf(listener), 1)) };
  };
  if (already_shown) show(already_shown);
  vm.runInContext(frame_source, context);
  const fire = (type: string, persisted = false) => {
    for (const listener of events.get(type) ?? []) listener({ target: frame.content.document, persisted });
  };
  const deliver = (name: string, data: unknown) => {
    for (const listener of listeners.get(name) ?? []) listener({ data: plain(data) });
  };
  const transport = () => sandboxes.at(-1)?.global.desertfox_locked_transport;
  // A key in the tab's process: the frame script's capture listeners, then the page's window unless a listener of the page stopped it first, then the frame script's system group.
  const key = (event: unknown, reaches_page = true) => {
    const all = events.get("keydown") ?? [];
    const system = (listener: unknown) => ((listener as { options?: { mozSystemGroup?: boolean } }).options as { mozSystemGroup?: boolean } | undefined)?.mozSystemGroup === true;
    for (const listener of all.filter((each) => !system(each))) listener(event);
    if (reaches_page) for (const listener of [...page_listeners]) listener(event);
    for (const listener of all.filter(system)) listener(event);
  };
  return { frame, show, fire, deliver, sandboxes, nuked, loaded, observers, sent, transport, key, sheets, page_keydown_count: () => page_listeners.length };
}

// One window, one tab showing a PDF, DesertFox running with both settings on, and the frame script of that tab wired to the parent half. `add_tab` opens one more such tab in the same Firefox.
function locked({ content_hints = true, config = ON_CONFIG as unknown, keymap = KEYMAP as unknown, page = { principal: PDF_PRINCIPAL, uri: "file:///tmp/a.pdf", inner: 5 } as Page, private_browser = false, private_access = false } = {}) {
  // The content hints feature lends the account host test the new kinds ask.
  const firefox = create_firefox({ extra_files: { [LOCKED_FILE]: source, ...(content_hints ? { [CONTENT_HINTS_FILE]: source_of(CONTENT_HINTS_FILE) } : {}) } });
  Object.assign(firefox.Components.utils, { getGlobalForObject: () => ({ WebExtensionPolicy: ADDON_POLICIES }) });
  const extension = firefox.start_extension({ private_access });
  const window = firefox.make_window();
  window.load();
  if (config !== null) firefox.extension_writes(BROWSER_MODULE_SNAPSHOT_CONFIG_STORAGE_KEY, config);
  if (keymap !== null) firefox.extension_writes(BROWSER_MODULE_SNAPSHOT_KEYMAP_STORAGE_KEY, keymap);
  const frame_url = firefox.frame_scripts.find((url) => decodeURIComponent(url).includes("locked_pages_frame_script"));
  assert.ok(frame_url, "the feature adds its frame script");
  const frame_source = decodeURIComponent(frame_url.slice(frame_url.indexOf(",") + 1));
  const add_tab = (shown_first: Page, script_after_load = false) => {
    const { tab } = window.add_tab() as { tab: { linkedBrowser: Record<string, unknown> } };
    const shown = { ...shown_first };
    // The <browser> is ready before its frame script runs, as in Firefox. Its messages reach the frame made below.
    const wire = (browser: Record<string, unknown>) =>
      Object.assign(browser, {
        private_browser,
        browsingContext: { get currentWindowGlobal() { return { innerWindowId: shown.inner, documentPrincipal: shown.principal, documentURI: { spec: shown.uri } }; } },
        // Firefox delivers a message later. The fake delivers at once, except to a frame script that is still starting.
        messageManager: { sendAsyncMessage: (name: string, data: unknown) => (frame ? frame.deliver(name, data) : queueMicrotask(() => frame!.deliver(name, data))) },
      });
    let frame: ReturnType<typeof frame_of> | undefined;
    wire(tab.linkedBrowser);
    // The frame speaks through whichever <browser> shows the tab now, as a frame that moved to another window does.
    frame = frame_of(frame_source, (name, data) => firefox.from_frame(name, tab.linkedBrowser, data), { already_shown: script_after_load ? shown_first : undefined });
    firefox.frames.add(frame.deliver);
    const set_page = (next: Page) => {
      Object.assign(shown, next);
      frame.show(next);
    };
    set_page(shown_first);
    const move_to_another_window = () => firefox.move_tab(tab, wire({ localName: "browser" }));
    const load = async () => {
      frame.fire("DOMContentLoaded");
      await settle();
    };
    return { tab, browser: tab.linkedBrowser, frame, set_page, load, move_to_another_window };
  };
  const first = add_tab(page);
  const from_module = () => (plain(firefox.read_holder(BROWSER_MODULE_FROM_MODULE_STORAGE_KEY)) ?? []) as Record<string, unknown>[];
  const extension_sends = (list: unknown[]) => firefox.extension_writes(BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY, list);
  return { firefox, extension, window, frame_source, ...first, from_module, extension_sends, add_tab };
}

const gone_of = (list: Record<string, unknown>[]) => list.filter((message) => message.kind === "page_gone").map((message) => message.args);
const push_request = (id: string, tab_id: number, message: string, document_id = 1) => ({ v: V, id, kind: "page_push", args: { tab_id, document_id, message }, sent_at: Date.now() });

test("the feature's copies of the snapshot keys, the version and the bundle names equal src/shared, and its two halves name the same messages and page kinds", () => {
  const keys = new Function(`return ${/const SNAPSHOT_KEYS = (\{[^}]*\});/.exec(source)![1]}`)();
  assert.deepEqual(keys, { keymap: BROWSER_MODULE_SNAPSHOT_KEYMAP_STORAGE_KEY, config: BROWSER_MODULE_SNAPSHOT_CONFIG_STORAGE_KEY, theme: BROWSER_MODULE_SNAPSHOT_THEME_STORAGE_KEY, which_key: BROWSER_MODULE_SNAPSHOT_WHICH_KEY_STORAGE_KEY });
  assert.match(source, new RegExp(`const PROTOCOL_VERSION = ${V};`));
  assert.match(source, new RegExp(`const MAX_STATE_SURFACES = ${MAX_STATE_SURFACES};`));
  assert.deepEqual(plain(vm.runInNewContext(/const BUNDLE_NAMES = (\[[^\]]*\]);/.exec(source)![1]!)), [...BUNDLE_NAMES]);
  const message_tables = [...source.matchAll(/const MESSAGE = (\{[^}]*\});/g)].map((match) => plain(vm.runInNewContext(`(${match[1]})`)));
  assert.equal(message_tables.length, 2);
  assert.deepEqual(message_tables[0], message_tables[1]);
  for (const name of ["JSON_VIEWER_PRINCIPAL", "VIEW_SOURCE_OF_PAGE", "JSON_VIEWER_DOCUMENT", "BLOB_OF_PAGE", "BLOB_MAKER_PRINCIPAL", "ADDON_PAGE", "OWN_POPUP_PAGE", "is_addon_page"]) {
    const copies = [...source.matchAll(new RegExp(`const ${name} = (.+);`, "g"))].map((match) => match[1]);
    assert.equal(copies.length, 2, name);
    assert.equal(copies[0], copies[1], `the two halves' ${name}`);
  }
});

test("chrome code never reads the page's messages: the feature has no parser, no eval and loads no file but its fixed names", () => {
  // The page code's message text is only ever relayed. A parse in chrome code is how a message could start to pick an action, an address or a selector.
  for (const banned of [/JSON\.parse/, /\beval\(/, /evalInSandbox/, /\bFunction\(/, /loadSubScript/, /loadFrameScript/, /\.innerHTML/]) assert.doesNotMatch(source, banned);
  const files = [...source.matchAll(/run_file\(current, ([^)]+)\)/g)].map((match) => match[1]).filter((name) => name !== "file");
  assert.deepEqual(files, ["`${name}.js`", "SHIM_FILE", "CONTENT_FILE"]);
  assert.match(source, /if \(!usable\(\) \|\| !BUNDLE_NAMES\.includes\(name\)\) return answer\(false/);
});

test("the PDF viewer gets a sandbox under the expanded principal [page, extension] that loads the shim, then content.js", async () => {
  const { frame, load, extension } = locked();
  await load();
  assert.equal(frame.sandboxes.length, 1);
  const [{ principal, options }] = frame.sandboxes as unknown as [{ principal: unknown[]; options: Record<string, unknown> }];
  assert.ok(Array.isArray(principal), "an expanded principal");
  assert.equal(principal.length, 2);
  assert.equal(principal[0], PDF_PRINCIPAL, "the page's own principal first");
  assert.deepEqual(plain(principal[1]), { extension: extension.baseURI.spec }, "then the extension's");
  assert.ok(!principal.includes(SYSTEM_PRINCIPAL));
  assert.equal(options.wantXrays, true);
  assert.equal(options.sandboxPrototype, frame.frame.content);
  assert.deepEqual(plain(options.metadata), { addonId: "desertfox@uhs-robert", "inner-window-id": 5 });
  assert.deepEqual(frame.loaded, [`${extension.baseURI.spec}locked_shim.js`, `${extension.baseURI.spec}content.js`]);
  const transport = frame.transport()!;
  assert.equal(transport.base_url, extension.baseURI.spec);
  assert.equal(transport.alive(), true);
  assert.deepEqual(plain(transport.snapshot("keymap")), KEYMAP);
  assert.equal(transport.snapshot("__proto__"), undefined);
});

test("Reader View gets page code, and no other page does: about: pages, extension pages, web pages, or a document chrome sees differently", async () => {
  const reader = { principal: { ...PDF_PRINCIPAL, spec: "about:reader?url=http%3A%2F%2Fa.test%2F" }, uri: "about:reader?url=http%3A%2F%2Fa.test%2F", inner: 5 };
  const { frame, load } = locked({ page: reader });
  await load();
  assert.equal(frame.sandboxes.length, 1, "Reader View");
  const refused: Page[] = [
    { principal: SYSTEM_PRINCIPAL, uri: "about:addons", inner: 5 },
    { principal: SYSTEM_PRINCIPAL, uri: "about:preferences", inner: 5 },
    // A system principal that claims to be the PDF viewer.
    { principal: { ...SYSTEM_PRINCIPAL, spec: "resource://pdf.js/web/viewer.html" }, uri: "file:///a.pdf", inner: 5 },
    { principal: { ...PDF_PRINCIPAL, spec: "moz-extension://0123abcd-0000-4000-8000-00000000cafe/help.html", addonId: "desertfox@uhs-robert" }, uri: "moz-extension://0123abcd-0000-4000-8000-00000000cafe/help.html", inner: 5 },
    { principal: { ...PDF_PRINCIPAL, spec: "https://a.test/" }, uri: "https://a.test/", inner: 5 },
    { principal: { ...PDF_PRINCIPAL, spec: "about:reader?url=x" }, uri: "about:blank", inner: 5 },
    { principal: { ...PDF_PRINCIPAL, spec: "chrome://browser/content/browser.xhtml" }, uri: "chrome://browser/content/browser.xhtml", inner: 5 },
  ];
  for (const page of refused) {
    const each = locked({ page });
    await each.load();
    assert.equal(each.frame.sandboxes.length, 0, page.uri);
    assert.deepEqual(each.frame.sent, [], `${page.uri} asks nothing`);
  }
  // The frame asks, but chrome sees a document that is not the PDF viewer.
  const lying = locked();
  lying.frame.show({ principal: PDF_PRINCIPAL, uri: "file:///a.pdf", inner: 5 });
  Object.assign(lying.browser, { browsingContext: { currentWindowGlobal: { innerWindowId: 5, documentPrincipal: SYSTEM_PRINCIPAL, documentURI: { spec: "about:addons" } } } });
  await lying.load();
  assert.equal(lying.frame.sandboxes.length, 0, "chrome checks the page itself");
});

test("view-source: of a web or file page, the JSON viewer on a web or file document and a blob: of a web or file address get the sandbox [page, extension], and the frame and chrome agree on every case", async () => {
  for (const page of PAGE_CODE_KINDS) {
    const { frame, load, extension } = locked({ page });
    await load();
    assert.equal(frame.sandboxes.length, 1, page.uri);
    const [{ principal }] = frame.sandboxes as unknown as [{ principal: unknown[] }];
    // The JSON viewer's sandbox holds its resource://devtools principal, because only that principal reaches the viewer's DOM. Page code loads nothing by address, so the reach to devtools files stays unused. A change here is a change to what page code can reach.
    assert.equal(principal.length, 2, page.uri);
    assert.equal(principal[0], page.principal, `${page.uri}: the page's own principal, no other`);
    assert.deepEqual(plain(principal[1]), { extension: extension.baseURI.spec }, page.uri);
    assert.deepEqual(frame.loaded, [`${extension.baseURI.spec}locked_shim.js`, `${extension.baseURI.spec}content.js`], page.uri);
  }
  const other_extension = { ...JSON_VIEWER, addonId: "other@example" };
  const refused: Page[] = [
    { principal: JSON_VIEWER, uri: "moz-extension://0123abcd-0000-4000-8000-00000000cafe/x.json", inner: 5 },
    { principal: JSON_VIEWER, uri: "data:application/json,{}", inner: 5 },
    { principal: JSON_VIEWER, uri: "about:blank", inner: 5 },
    { principal: { ...JSON_VIEWER, spec: "resource://devtools/client/jsonview/x" }, uri: "https://a.test/x.json", inner: 5 },
    { principal: { ...JSON_VIEWER, spec: "resource://devtools/" }, uri: "https://a.test/x.json", inner: 5 },
    { principal: { ...JSON_VIEWER, isSystemPrincipal: true }, uri: "https://a.test/x.json", inner: 5 },
    { principal: other_extension, uri: "https://a.test/x.json", inner: 5 },
    // view-source: of another extension's page carries no addonId, so the source's scheme keeps it out.
    source_of_page("view-source:moz-extension://0123abcd-0000-4000-8000-00000000cafe/x.json"),
    source_of_page("view-source:about:preferences"),
    source_of_page("view-source:data:text/html,hi"),
    source_of_page("view-source:view-source:https://a.test/"),
    { principal: SYSTEM_PRINCIPAL, uri: "view-source:https://a.test/", inner: 5 },
    { principal: { ...PDF_PRINCIPAL, spec: "view-source:https://a.test/", addonId: "other@example" }, uri: "view-source:https://a.test/", inner: 5 },
    // A web page that only names view-source:, and a view-source: address under a principal that is not its own.
    { principal: { ...PDF_PRINCIPAL, spec: "https://a.test/" }, uri: "view-source:https://a.test/", inner: 5 },
    { principal: { ...PDF_PRINCIPAL, spec: "view-source:https://a.test/" }, uri: "https://a.test/", inner: 5 },
    // blob: of an opaque origin, of an extension (its addonId set, or not), under the system principal, and a blob: of JSON under the JSON viewer's principal.
    blob_of_page("moz-nullprincipal:{1}", "blob:null/0b3c5d7e-0000-4000-8000-000000000004"),
    blob_of_page("moz-nullprincipal:{1}", "blob:https://a.test/0b3c5d7e-0000-4000-8000-000000000005"),
    { principal: { ...PDF_PRINCIPAL, spec: "moz-extension://0123abcd-0000-4000-8000-00000000cafe/", addonId: "other@example" }, uri: "blob:moz-extension://0123abcd-0000-4000-8000-00000000cafe/0b3c", inner: 5 },
    blob_of_page("moz-extension://0123abcd-0000-4000-8000-00000000cafe/", "blob:moz-extension://0123abcd-0000-4000-8000-00000000cafe/0b3c"),
    { principal: { ...SYSTEM_PRINCIPAL, spec: "https://a.test/" }, uri: "blob:https://a.test/0b3c", inner: 5 },
    { principal: { ...PDF_PRINCIPAL, spec: "https://a.test/", addonId: "other@example" }, uri: "blob:https://a.test/0b3c", inner: 5 },
    { principal: JSON_VIEWER, uri: "blob:https://a.test/0b3c", inner: 5 },
    blob_of_page("https://a.test/", "blob:view-source:https://a.test/0b3c"),
  ];
  for (const page of refused) {
    const each = locked({ page });
    await each.load();
    assert.equal(each.frame.sandboxes.length, 0, `${page.principal.spec} on ${page.uri}`);
    assert.deepEqual(each.frame.sent, [], `the frame asks nothing for ${page.principal.spec} on ${page.uri}`);
  }
  // The account and Sync hosts, whose pages content hints never label, get no page code as a source or as JSON. The frame still asks, so chrome refuses.
  const account_pages: Page[] = [
    source_of_page("view-source:https://accounts.firefox.com/settings"),
    source_of_page("view-source:https://token.services.mozilla.com/"),
    source_of_page("view-source:https://user@ACCOUNTS.firefox.com:443/"),
    { principal: JSON_VIEWER, uri: "https://accounts.firefox.com/.well-known/openid-configuration", inner: 5 },
    { principal: JSON_VIEWER, uri: "https://sync.services.mozilla.com./x.json", inner: 5 },
    blob_of_page("https://accounts.firefox.com/", "blob:https://accounts.firefox.com/0b3c"),
    blob_of_page("https://user@accounts.firefox.com/", "blob:https://user@Accounts.Firefox.com./0b3c"),
  ];
  for (const page of account_pages) {
    const each = locked({ page });
    await each.load();
    assert.equal(each.frame.sandboxes.length, 0, `${page.principal.spec} on ${page.uri}`);
  }
  // A host that only ends like an account host still counts.
  for (const uri of ["view-source:https://notaccounts.firefox.com.example/", "view-source:https://evilservices.mozilla.com.test/"]) {
    const each = locked({ page: source_of_page(uri) });
    await each.load();
    assert.equal(each.frame.sandboxes.length, 1, uri);
  }
  // Without the content hints feature's host test, the new kinds stay out, and the PDF viewer still gets page code.
  for (const page of [PAGE_CODE_KINDS[0]!, PAGE_CODE_KINDS[3]!, BLOB_PAGE]) {
    const each = locked({ page, content_hints: false });
    await each.load();
    assert.equal(each.frame.sandboxes.length, 0, `${page.uri} with no host test`);
  }
  const pdf = locked({ content_hints: false });
  await pdf.load();
  assert.equal(pdf.frame.sandboxes.length, 1, "the PDF viewer needs no host test");
  // Chrome checks the kind again when the frame asks.
  for (const page of refused) {
    const each = locked({ page: PAGE_CODE_KINDS[0]! });
    Object.assign(each.browser, { browsingContext: { currentWindowGlobal: { innerWindowId: 5, documentPrincipal: page.principal, documentURI: { spec: page.uri } } } });
    await each.load();
    assert.equal(each.frame.sandboxes.length, 0, `chrome refuses ${page.principal.spec} on ${page.uri}`);
  }
});

test("a reload of the JSON viewer and a move between a web page and view-source: and back leave one sandbox each time, and no observer once the tab shows a web page", async () => {
  const json = PAGE_CODE_KINDS.find((page) => page.principal === JSON_VIEWER)!;
  const { frame, set_page, load, from_module } = locked({ page: json });
  await load();
  assert.equal(frame.sandboxes.length, 1);
  // The reload: the old document hides for good, then the new one loads under a new inner window.
  frame.fire("pagehide");
  set_page({ ...json, inner: 6 });
  await load();
  assert.equal(frame.sandboxes.length, 2);
  assert.deepEqual(frame.nuked, [frame.sandboxes[0]!.global], "the old document's sandbox goes");
  assert.equal(frame.observers.size, 1, "one observer for the shown page");
  // A second load event for the same document starts nothing.
  await load();
  assert.equal(frame.sandboxes.length, 2, "a second ask for the same document");
  // Away to a web page, which gets nothing, then to its source, then back to the web page.
  frame.fire("pagehide");
  set_page({ principal: { ...PDF_PRINCIPAL, spec: "https://a.test/" }, uri: "https://a.test/", inner: 7 });
  await load();
  assert.equal(frame.sandboxes.length, 2, "the web page gets no sandbox");
  assert.equal(frame.observers.size, 0, "no observer while no page code runs");
  set_page({ ...source_of_page("view-source:https://a.test/"), inner: 8 });
  await load();
  assert.equal(frame.sandboxes.length, 3, "view-source: attaches");
  frame.fire("pagehide");
  set_page({ principal: { ...PDF_PRINCIPAL, spec: "https://a.test/" }, uri: "https://a.test/", inner: 9 });
  await load();
  assert.equal(frame.sandboxes.length, 3);
  assert.equal(frame.nuked.length, 3, "every sandbox is cut off");
  assert.equal(frame.observers.size, 0);
  assert.deepEqual(gone_of(from_module()).map((args) => (args as { document_id: number }).document_id), [1, 2, 3], "each attach ends once");
});

test("with the setting off, the pref off, another protocol version or a private window without access, nothing loads", async () => {
  const cases = {
    "setting off": locked({ config: null }),
    "pages off": locked({ config: { v: V, value: { settings: { browser_module: true, browser_module_pages: false } } } }),
    "config of another version": locked({ config: { ...ON_CONFIG, v: V + 1 } }),
    "keymap of another version": locked({ keymap: { ...KEYMAP, v: V + 1 } }),
    "no keymap": locked({ keymap: null }),
    "private window": locked({ private_browser: true }),
  };
  for (const [name, each] of Object.entries(cases)) {
    await each.load();
    assert.equal(each.frame.sandboxes.length, 0, name);
  }
  const allowed = locked({ private_browser: true, private_access: true });
  await allowed.load();
  assert.equal(allowed.frame.sandboxes.length, 1, "a private window with private access");
  const pref_off = locked();
  pref_off.frame.frame.pref = false;
  await pref_off.load();
  assert.deepEqual(pref_off.frame.sent, [], "the frame asks nothing with the pref off");
});

test("the rule it lends the key taker: the page kinds that get page code need the setting while it is off, an about: page never runs hints, and every other page gets no notice", () => {
  const OFF_CONFIG = { v: V, value: { settings: { browser_module: true, browser_module_pages: false } } };
  const reader = { principal: { ...PDF_PRINCIPAL, spec: "about:reader?url=http%3A%2F%2Fa.test%2F" }, uri: "about:reader?url=http%3A%2F%2Fa.test%2F", inner: 5 };
  const { firefox, browser, set_page } = locked({ config: OFF_CONFIG, keymap: null });
  const rule = (firefox.Services.desertfox_browser_module as { locked_page_rule(): { hint_notice(browser: unknown): unknown } }).locked_page_rule();
  const notice_on = (page: Page) => (set_page(page), rule.hint_notice(browser));
  assert.equal(notice_on({ principal: PDF_PRINCIPAL, uri: "file:///tmp/a.pdf", inner: 5 }), "pages_off");
  assert.equal(notice_on(reader), "pages_off");
  for (const uri of ["about:preferences", "about:addons", "about:config", "about:Preferences", "about:neterror?e=dnsNotFound"]) assert.equal(notice_on({ principal: SYSTEM_PRINCIPAL, uri, inner: 5 }), "not_here", uri);
  const no_notice: Page[] = [
    { principal: { ...PDF_PRINCIPAL, spec: "https://a.test/" }, uri: "https://a.test/", inner: 5 },
    { principal: { ...PDF_PRINCIPAL, spec: "about:blank" }, uri: "about:blank", inner: 5 },
    // A web page's popup, under the page's principal, in any case Firefox keeps.
    { principal: { ...PDF_PRINCIPAL, spec: "https://a.test/" }, uri: "about:BLANK", inner: 5 },
    { principal: { ...PDF_PRINCIPAL, spec: "https://a.test/" }, uri: "about:srcdoc", inner: 5 },
    { principal: { ...PDF_PRINCIPAL, spec: "https://a.test/" }, uri: "about:SrcDoc", inner: 5 },
    // An about:reader address that chrome does not read as Reader View.
    { principal: { ...PDF_PRINCIPAL, spec: "https://a.test/" }, uri: "about:reader?url=x", inner: 5 },
    // A DevTools toolbox in a tab, from about:debugging.
    { principal: SYSTEM_PRINCIPAL, uri: "about:devtools-toolbox?id=x&type=extension", inner: 5 },
    { principal: SYSTEM_PRINCIPAL, uri: "about:DevTools", inner: 5 },
    { principal: { ...PDF_PRINCIPAL, spec: "moz-extension://0123abcd-0000-4000-8000-00000000cafe/help.html", addonId: "desertfox@uhs-robert" }, uri: "moz-extension://0123abcd-0000-4000-8000-00000000cafe/help.html", inner: 5 },
    // Another add-on's page keeps its own keys, so DesertFox says nothing there.
    { principal: { ...PDF_PRINCIPAL, spec: "moz-extension://0123abcd-0000-4000-8000-00000000cafe/about.html", addonId: "other@example" }, uri: "about:x", inner: 5 },
    { principal: { ...PDF_PRINCIPAL, spec: "moz-extension://0123abcd-0000-4000-8000-00000000cafe/about.html", addonId: "other@example" }, uri: "moz-extension://0123abcd-0000-4000-8000-00000000cafe/about.html", inner: 5 },
    { principal: { ...PDF_PRINCIPAL, spec: "moz-extension://0123abcd-0000-4000-8000-00000000cafe/about.html", addonId: "other@example" }, uri: "view-source:moz-extension://0123abcd-0000-4000-8000-00000000cafe/about.html", inner: 5 },
    { principal: { ...PDF_PRINCIPAL, spec: "moz-extension://0123abcd-0000-4000-8000-00000000cafe/", addonId: "other@example" }, uri: "blob:moz-extension://0123abcd-0000-4000-8000-00000000cafe/1234", inner: 5 },
  ];
  for (const page of no_notice) assert.equal(notice_on(page), undefined, page.uri);
  // Pages no page code reaches yet: the notice says hints do not run there.
  const web = { ...PDF_PRINCIPAL, spec: "https://a.test/" };
  const no_hints: Page[] = [
    { principal: web, uri: "view-source:https://a.test/", inner: 5 },
    { principal: web, uri: "VIEW-SOURCE:https://a.test/", inner: 5 },
    // The JSON viewer on a document that is no web or file page.
    { principal: JSON_VIEWER, uri: "moz-extension://0123abcd-0000-4000-8000-00000000cafe/x.json", inner: 5 },
    // view-source: of a page whose source is no web or file page.
    { principal: { ...PDF_PRINCIPAL, spec: "view-source:moz-extension://0123abcd-0000-4000-8000-00000000cafe/x.json" }, uri: "view-source:moz-extension://0123abcd-0000-4000-8000-00000000cafe/x.json", inner: 5 },
    { principal: SYSTEM_PRINCIPAL, uri: "view-source:about:preferences", inner: 5 },
    { principal: { ...PDF_PRINCIPAL, spec: "moz-nullprincipal:{1}" }, uri: "view-source:data:text/html,hi", inner: 5 },
    // blob: of an opaque origin, of JSON under the viewer, and of an account host.
    { principal: { ...PDF_PRINCIPAL, spec: "moz-nullprincipal:{1}" }, uri: "blob:null/1234", inner: 5 },
    { principal: JSON_VIEWER, uri: "blob:https://a.test/1234", inner: 5 },
    blob_of_page("https://accounts.firefox.com/", "blob:https://accounts.firefox.com/1234"),
  ];
  for (const page of no_hints) assert.equal(notice_on(page), "not_here", page.uri);
  // view-source: of a web or file page, the JSON viewer and a blob: of a web or file address get page code, so with the setting off they say to turn it on.
  for (const page of PAGE_CODE_KINDS) assert.equal(notice_on(page), "pages_off", page.uri);
  // DesertFox's content script runs on a data: page, so its hint keys go on.
  assert.equal(notice_on({ principal: { ...PDF_PRINCIPAL, spec: "moz-nullprincipal:{1}" }, uri: "data:text/html,hi", inner: 5 }), undefined);
  // The test is exact: a page that only mentions these names has no notice.
  for (const uri of ["https://a.test/view-source:x", "https://a.test/?u=data:text/html,x"]) assert.equal(notice_on({ principal: web, uri, inner: 5 }), undefined, uri);
  assert.equal(notice_on({ principal: { ...PDF_PRINCIPAL, spec: "resource://devtools/client/jsonview/x" }, uri: "https://a.test/", inner: 5 }), undefined, "only the exact JSON viewer principal");
  // The setting turns on: the PDF viewer and Reader View step aside for page code at once, and about: pages still say no.
  firefox.extension_writes(BROWSER_MODULE_SNAPSHOT_CONFIG_STORAGE_KEY, ON_CONFIG);
  firefox.extension_writes(BROWSER_MODULE_SNAPSHOT_KEYMAP_STORAGE_KEY, KEYMAP);
  assert.equal(notice_on({ principal: PDF_PRINCIPAL, uri: "file:///tmp/a.pdf", inner: 5 }), undefined);
  assert.equal(notice_on(reader), undefined);
  for (const page of PAGE_CODE_KINDS) assert.equal(notice_on(page), undefined, page.uri);
  assert.equal(notice_on({ principal: SYSTEM_PRINCIPAL, uri: "about:preferences", inner: 5 }), "not_here");
});

test("the rule says page_hints only on a page chrome hints label, once the extension's state says it answers their start, and the notice stays everywhere else", () => {
  const { firefox, browser, set_page } = locked({ config: null, keymap: null });
  const core = firefox.Services.desertfox_browser_module as { locked_page_rule(): { hint_notice(browser: unknown, win: unknown): unknown }; share_page_hints(entry: unknown): void };
  const win = { private_window: false };
  const notice_on = (uri: string) => (set_page({ principal: SYSTEM_PRINCIPAL, uri, inner: 5 }), core.locked_page_rule().hint_notice(browser, win));
  const STATE = { v: V, enabled: true, keys: [], tabs: {} };
  firefox.write_state({ ...STATE, page_hints: true });
  assert.equal(notice_on("about:addons"), "not_here", "a module with no page start lent said page_hints");
  core.share_page_hints({ handles: () => (browser as { handled?: boolean }).handled === true, start: () => false });
  (browser as { handled?: boolean }).handled = true;
  assert.equal(notice_on("about:addons"), "page_hints");
  assert.equal(core.locked_page_rule().hint_notice(browser, undefined), "not_here", "no window, no state to read");
  // An older extension writes no flag, and a page chrome hints do not label keeps the notice.
  firefox.write_state(STATE);
  assert.equal(notice_on("about:addons"), "not_here");
  firefox.write_state({ ...STATE, page_hints: true });
  (browser as { handled?: boolean }).handled = false;
  assert.equal(notice_on("about:logins"), "not_here");
  for (const name of ["firefoxview", "opentabs", "policies", "unloads", "telemetry", "support", "profiles", "processes", "debugging", "memory", "crashes", "profiling"]) {
    (browser as { handled?: boolean }).handled = true;
    assert.equal(notice_on(`about:${name}`), "page_hints", name);
  }
  assert.equal(notice_on("https://a.test/"), undefined);
});

test("a page call goes out as the text it came as, with the tab and attach that chrome knows, and its answer comes back as it came", async () => {
  const { frame, load, from_module, extension_sends } = locked();
  await load();
  // Text that would steer a reader: not JSON, an address, a selector. Chrome hands it on unread.
  const text = 'not json {"type":"run","url":"https://evil.test/","selector":"#x"} ‮';
  const answered = frame.transport()!.call(text);
  const [request] = from_module();
  assert.equal(request!.kind, "page_call");
  assert.deepEqual(request!.args, { tab_id: 1, document_id: 1, message: text });
  const value = '{"value":"<img src=x onerror=1>"} trailing';
  extension_sends([{ v: V, reply_to: request!.id, ok: true, value }]);
  assert.equal(await answered, value);
  // An error reply rejects with its text.
  const refused = frame.transport()!.call("{}");
  extension_sends([{ v: V, reply_to: from_module().at(-1)!.id, ok: false, error: "no such tab" }]);
  await assert.rejects(refused, /no such tab/);
});

test("a push reaches the page code as the text it came as, and the page's answer text is the reply's value", async () => {
  const { frame, load, from_module, extension_sends } = locked();
  await load();
  const heard: string[] = [];
  frame.transport()!.on_push(async (text) => (heard.push(text), 'answer "as is'));
  const text = '{"type":"hint_frames_labels","labels":["<b>"]} \u0000';
  extension_sends([push_request("x1", 1, text)]);
  await settle();
  assert.deepEqual(heard, [text]);
  assert.deepEqual(from_module(), [{ v: V, reply_to: "x1", ok: true, value: 'answer "as is' }]);
  // A push to a tab with no page code gets an error reply at once.
  extension_sends([push_request("x1", 1, text), push_request("x2", 99, text)]);
  await settle();
  assert.deepEqual(from_module().at(-1), { v: V, reply_to: "x2", ok: false, error: "the page went away" });
});

test("pagehide answers every open push with an error and cuts the sandbox off, and the next document attaches under a new id", async () => {
  const { frame, load, from_module, extension_sends, set_page } = locked();
  await load();
  frame.transport()!.on_push(() => new Promise(() => undefined));
  extension_sends([push_request("x1", 1, "{}")]);
  await settle();
  const open_call = assert.rejects(frame.transport()!.call("{}"), /went away/);
  assert.deepEqual(from_module().filter((message) => "reply_to" in message), [], "the push waits on the page");
  frame.fire("pagehide");
  await settle();
  assert.deepEqual(from_module().find((message) => message.reply_to === "x1"), { v: V, reply_to: "x1", ok: false, error: "the page went away" });
  await open_call;
  assert.equal(frame.nuked.length, 1);
  assert.equal(frame.observers.size, 0, "no observer outlives the page");
  assert.deepEqual(gone_of(from_module()), [{ tab_id: 1, document_id: 1 }], "chrome tells the extension the document is gone");
  // The call's late reply finds no page.
  extension_sends([{ v: V, reply_to: from_module().find((message) => message.kind === "page_call")!.id as string, ok: true, value: "{}" }]);
  set_page({ principal: PDF_PRINCIPAL, uri: "file:///tmp/b.pdf", inner: 6 });
  await load();
  assert.equal(frame.sandboxes.length, 2);
  void frame.transport()!.call("{}");
  assert.equal((from_module().at(-1)!.args as { document_id: number }).document_id, 2, "a new attach, a new document_id");
});

test("a page that Back restores from the cache keeps its sandbox and calls under a new document_id", async () => {
  const { frame, load, from_module, extension_sends } = locked();
  await load();
  frame.transport()!.on_push(() => new Promise(() => undefined));
  extension_sends([push_request("x1", 1, "{}")]);
  await settle();
  frame.fire("pagehide", true);
  await settle();
  assert.equal(from_module().find((message) => message.reply_to === "x1")?.ok, false, "the cached page answers its open push");
  assert.equal(frame.nuked.length, 0);
  assert.equal(frame.transport()!.alive(), false, "a cached page sends nothing");
  assert.deepEqual(gone_of(from_module()), [{ tab_id: 1, document_id: 1 }], "a cached document's attach is gone too");
  extension_sends([push_request("x1", 1, "{}"), push_request("x2", 1, "{}")]);
  await settle();
  assert.equal(from_module().find((message) => message.reply_to === "x2")?.ok, false, "nor takes a push");
  frame.fire("pageshow", true);
  await settle();
  assert.equal(frame.sandboxes.length, 1, "the same sandbox");
  assert.equal(frame.transport()!.alive(), true);
  void frame.transport()!.call("{}");
  assert.equal((from_module().at(-1)!.args as { document_id: number }).document_id, 2);
});

test("a new attach in the same tab with no pagehide before it tells the extension the old document is gone", async () => {
  const { frame, load, from_module, set_page } = locked();
  await load();
  set_page({ principal: PDF_PRINCIPAL, uri: "file:///tmp/b.pdf", inner: 6 });
  await load();
  assert.equal(frame.sandboxes.length, 2);
  assert.deepEqual(gone_of(from_module()), [{ tab_id: 1, document_id: 1 }]);
});

test("bundles load by their fixed names only, once each", async () => {
  const { frame, load, extension } = locked();
  await load();
  const transport = frame.transport()!;
  assert.deepEqual(plain(await transport.load_bundle("hints")), { ok: true });
  assert.deepEqual(plain(await transport.load_bundle("hints")), { ok: true });
  for (const name of ["../background", "hints.js", "https://evil.test/x", "__proto__", "content"]) assert.equal((await transport.load_bundle(name)).ok, false, name);
  assert.deepEqual(frame.loaded.slice(2), [`${extension.baseURI.spec}hints.js`]);
});

test("a snapshot change reaches the page code, and the setting going off drops it", async () => {
  const { firefox, frame, load } = locked();
  await load();
  const changed: string[] = [];
  frame.transport()!.on_snapshot((part) => changed.push(part));
  const theme = { v: V, value: { dark: {}, light: {} } };
  firefox.extension_writes(BROWSER_MODULE_SNAPSHOT_THEME_STORAGE_KEY, theme);
  assert.deepEqual(changed, ["theme"]);
  assert.deepEqual(plain(frame.transport()!.snapshot("theme")), theme);
  firefox.extension_writes(BROWSER_MODULE_SNAPSHOT_CONFIG_STORAGE_KEY, { v: V, value: { settings: { browser_module: true, browser_module_pages: false } } });
  assert.equal(frame.nuked.length, 1, "the setting off cuts the sandbox off");
});

test("the module pref going off drops the page code", async () => {
  const { firefox, frame, load } = locked();
  await load();
  firefox.set_pref(false);
  assert.equal(frame.nuked.length, 1);
});

test("a reply to a call the module started reaches its on_reply once, and watch_session hears its keys", async () => {
  const firefox = create_firefox();
  firefox.start_extension();
  firefox.make_window().load();
  const core = firefox.Services.desertfox_browser_module as { send(kind: string, args: unknown, on_reply?: (reply: unknown) => void): { ok: boolean; id: string }; watch_session(keys: string[], fn: (key: string, value: unknown) => void): void };
  const replies: unknown[] = [];
  const sent = core.send("page_call", { tab_id: 1, document_id: 1, message: "{}" }, (reply) => replies.push(plain(reply)));
  assert.ok(sent.ok);
  const reply = { v: V, reply_to: sent.id, ok: true, value: "{}" };
  firefox.extension_writes(BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY, [reply]);
  firefox.extension_writes(BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY, [reply]);
  assert.deepEqual(replies, [{ reply_to: sent.id, ok: true, value: "{}" }]);
  const heard: unknown[] = [];
  core.watch_session(["watched"], (key, value) => heard.push([key, plain(value)]));
  firefox.extension_writes("watched", { a: 1 });
  firefox.extension_writes("other", { a: 2 });
  assert.deepEqual(heard, [["watched", { a: 1 }]]);
});

test("the core's fail-safe shut down drops every page's code, a cached one too, and takes the feature's listeners down", async () => {
  const { firefox, frame, load, add_tab } = locked();
  await load();
  const cached = add_tab({ principal: PDF_PRINCIPAL, uri: "file:///tmp/c.pdf", inner: 7 });
  await cached.load();
  cached.frame.fire("pagehide", true);
  const observers_before = firefox.pref_observer_count();
  (firefox.Services.desertfox_browser_module as { shut_down(): void }).shut_down();
  assert.equal(frame.nuked.length, 1, "the shown page");
  assert.equal(cached.frame.nuked.length, 1, "the cached page");
  assert.equal(firefox.message_listener_count(), 0, "the feature's message listeners are gone, as are the core's");
  assert.ok(firefox.pref_observer_count() < observers_before, "its pref observer is gone");
  const later = add_tab({ principal: PDF_PRINCIPAL, uri: "file:///tmp/d.pdf", inner: 9 });
  await later.load();
  assert.equal(later.frame.sandboxes.length, 0, "no page attaches after the shut down");
});

test("a tab moved to another window keeps its page code: calls, pushes and the end of the attach go through the new <browser>", async () => {
  const { frame, load, move_to_another_window, from_module, extension_sends } = locked();
  await load();
  const heard: string[] = [];
  frame.transport()!.on_push(async (text) => (heard.push(text), "answer"));
  move_to_another_window();
  const answered = frame.transport()!.call("after the move");
  const request = from_module().find((message) => message.kind === "page_call");
  assert.deepEqual(request?.args, { tab_id: 1, document_id: 1, message: "after the move" });
  extension_sends([{ v: V, reply_to: request!.id, ok: true, value: "reached" }]);
  assert.equal(await answered, "reached");
  extension_sends([push_request("x1", 1, "a push")]);
  await settle();
  assert.deepEqual(heard, ["a push"]);
  assert.deepEqual(from_module().find((message) => message.reply_to === "x1"), { v: V, reply_to: "x1", ok: true, value: "answer" });
  frame.fire("pagehide");
  assert.deepEqual(gone_of(from_module()), [{ tab_id: 1, document_id: 1 }]);
});

test("turning the setting or the pref off drops a page in the back-forward cache, so Back never revives it", async () => {
  for (const turn_off of ["setting", "pref"] as const) {
    const { firefox, frame, load } = locked();
    await load();
    frame.fire("pagehide", true);
    if (turn_off === "setting") firefox.extension_writes(BROWSER_MODULE_SNAPSHOT_CONFIG_STORAGE_KEY, { v: V, value: { settings: { browser_module: true, browser_module_pages: false } } });
    else firefox.set_pref(false);
    assert.equal(frame.nuked.length, 1, `the ${turn_off} off nukes the cached page`);
    frame.fire("pageshow", true);
    await settle();
    assert.equal(frame.sandboxes.length, 1, `Back after the ${turn_off} went off starts nothing`);
  }
});

test("Back drops a cached page whose attach is refused, or that the frame finds with the pref off", async () => {
  const refused = locked();
  await refused.load();
  refused.frame.fire("pagehide", true);
  // A config snapshot removed without a watcher's word, as when DesertFox goes away.
  refused.firefox.extension!.bucket.delete(BROWSER_MODULE_SNAPSHOT_CONFIG_STORAGE_KEY);
  refused.frame.fire("pageshow", true);
  await settle();
  assert.equal(refused.frame.nuked.length, 1, "a refused attach drops the cached page");
  const pref_off = locked();
  await pref_off.load();
  pref_off.frame.fire("pagehide", true);
  pref_off.frame.frame.pref = false;
  pref_off.frame.fire("pageshow", true);
  assert.equal(pref_off.frame.nuked.length, 1, "the frame drops it itself with the pref off");
});

test("Back never revives the page code of a DesertFox that reloaded since: the cached sandbox goes and a new one starts", async () => {
  const { firefox, frame, load } = locked();
  await load();
  frame.fire("pagehide", true);
  firefox.start_extension();
  frame.fire("pageshow", true);
  await settle();
  assert.equal(frame.sandboxes.length, 1, "no snapshots yet, so nothing attaches");
  firefox.extension_writes(BROWSER_MODULE_SNAPSHOT_CONFIG_STORAGE_KEY, ON_CONFIG);
  firefox.extension_writes(BROWSER_MODULE_SNAPSHOT_KEYMAP_STORAGE_KEY, KEYMAP);
  await settle();
  assert.equal(frame.nuked.length, 1, "the old code is cut off");
  assert.equal(frame.sandboxes.length, 2, "the new DesertFox's code starts");
});

test("an open PDF gets page code again with no reload once the setting, the pref or DesertFox comes back", async () => {
  const { firefox, frame, load } = locked();
  await load();
  firefox.extension_writes(BROWSER_MODULE_SNAPSHOT_CONFIG_STORAGE_KEY, { v: V, value: { settings: { browser_module: true, browser_module_pages: false } } });
  assert.equal(frame.nuked.length, 1);
  firefox.extension_writes(BROWSER_MODULE_SNAPSHOT_CONFIG_STORAGE_KEY, ON_CONFIG);
  await settle();
  assert.equal(frame.sandboxes.length, 2, "the setting on again");
  // More snapshot writes ask again, and a page that already runs this DesertFox's code keeps it.
  firefox.extension_writes(BROWSER_MODULE_SNAPSHOT_THEME_STORAGE_KEY, { v: V, value: { dark: {}, light: {} } });
  await settle();
  assert.equal(frame.sandboxes.length, 2, "no second sandbox for the same document");
  firefox.set_pref(false);
  firefox.set_pref(true);
  await settle();
  assert.equal(frame.sandboxes.length, 3, "the pref on again");
  firefox.start_extension();
  firefox.extension_writes(BROWSER_MODULE_SNAPSHOT_CONFIG_STORAGE_KEY, ON_CONFIG);
  firefox.extension_writes(BROWSER_MODULE_SNAPSHOT_KEYMAP_STORAGE_KEY, KEYMAP);
  await settle();
  assert.equal(frame.nuked.length, 3, "the reloaded DesertFox's pages drop the old code");
  assert.equal(frame.sandboxes.length, 4, "and get the new one");
  assert.equal(frame.transport()!.base_url, firefox.extension!.baseURI.spec);
});

test("an open PDF that loaded while the setting was off gets page code once it turns on", async () => {
  const { firefox, frame, load } = locked({ config: null });
  await load();
  assert.equal(frame.sandboxes.length, 0);
  firefox.extension_writes(BROWSER_MODULE_SNAPSHOT_CONFIG_STORAGE_KEY, ON_CONFIG);
  await settle();
  assert.equal(frame.sandboxes.length, 1);
});

test("a push for a document that a reload replaced never reaches the new document", async () => {
  const { frame, load, set_page, from_module, extension_sends } = locked();
  await load();
  set_page({ principal: PDF_PRINCIPAL, uri: "file:///tmp/a.pdf", inner: 6 });
  await load();
  const heard: string[] = [];
  frame.transport()!.on_push(async (text) => (heard.push(text), "answer"));
  extension_sends([push_request("old", 1, "for document 1", 1)]);
  await settle();
  assert.deepEqual(heard, []);
  assert.deepEqual(from_module().find((message) => message.reply_to === "old"), { v: V, reply_to: "old", ok: false, error: "the page went away" });
  extension_sends([push_request("new", 1, "for document 2", 2)]);
  await settle();
  assert.deepEqual(heard, ["for document 2"]);
});

test("one tab's frame can neither end another tab's attach, call under it, nor answer its push", async () => {
  const a = locked();
  await a.load();
  const b = a.add_tab({ principal: PDF_PRINCIPAL, uri: "file:///tmp/b.pdf", inner: 8 });
  await b.load();
  a.frame.transport()!.on_push(() => new Promise(() => undefined));
  a.extension_sends([push_request("to_a", 1, "{}", 1)]);
  await settle();
  assert.equal(a.from_module().find((message) => message.reply_to === "to_a"), undefined, "tab A's push waits on its page");
  // Tab B's frame names tab A's attach (1) and push (1).
  a.firefox.from_frame("desertfox-browser-module:locked-push-answer", b.browser, { push_id: 1, ok: true, text: "forged" });
  a.firefox.from_frame("desertfox-browser-module:locked-call", b.browser, { attach_id: 1, call_id: 99, message: "forged call" });
  a.firefox.from_frame("desertfox-browser-module:locked-gone", b.browser, { attach_id: 1 });
  await settle();
  assert.equal(a.from_module().find((message) => message.reply_to === "to_a"), undefined, "B's answer does not settle A's push");
  assert.deepEqual(a.from_module().filter((message) => message.kind === "page_call"), [], "B's call under A's attach goes nowhere");
  assert.deepEqual(gone_of(a.from_module()), [], "B cannot end A's attach");
  void a.frame.transport()!.call("A still calls");
  assert.deepEqual(a.from_module().find((message) => message.kind === "page_call")?.args, { tab_id: 1, document_id: 1, message: "A still calls" }, "A's attach still stands");
});

type Core = { send(kind: string, args: unknown, on_reply?: (reply: { ok: boolean; error?: string }) => void): { ok: boolean; id?: string; problem?: string }; shut_down(): void };
const core_of = (firefox: ReturnType<typeof create_firefox>) => firefox.Services.desertfox_browser_module as Core;

test("the core ends a call that waits past its cap of awaited replies with a failure, never drops it", () => {
  const firefox = create_firefox();
  firefox.start_extension();
  firefox.make_window().load();
  const replies: { ok: boolean; error?: string }[] = [];
  for (let index = 0; index < 257; index++) core_of(firefox).send("page_call", { tab_id: 1, document_id: 1, message: "{}" }, (reply) => replies.push(plain(reply)));
  assert.deepEqual(replies.map((reply) => reply.ok), [false]);
  assert.match(replies[0]!.error!, /too many/);
});

test("a call whose write throws gets a failure and leaves no wait behind", async () => {
  const { frame, load, extension } = locked();
  await load();
  extension.bucket.set = () => {
    throw new Error("over the storage quota");
  };
  await assert.rejects(frame.transport()!.call("{}"), /off/);
});

test("the module pref going off and the core's shut down end every call waiting for a reply, and the shut down takes back the hello", () => {
  for (const end of ["pref", "shut down"] as const) {
    const firefox = create_firefox();
    firefox.start_extension();
    firefox.make_window().load();
    assert.ok(firefox.hello(), "the module said hello");
    const replies: { ok: boolean }[] = [];
    core_of(firefox).send("page_call", { tab_id: 1, document_id: 1, message: "{}" }, (reply) => replies.push(plain(reply)));
    if (end === "pref") firefox.set_pref(false);
    else core_of(firefox).shut_down();
    assert.deepEqual(replies.map((reply) => reply.ok), [false], end);
    assert.equal(firefox.hello(), undefined, `${end}: no hello claims a module`);
  }
});

test("a page call whose reply never comes ends at a 30 min backstop, and a reply in time cancels it", async () => {
  const { firefox, frame, load, from_module, extension_sends } = locked();
  await load();
  const lost = frame.transport()!.call("lost");
  assert.deepEqual(firefox.timer_delays(), [30 * 60 * 1000], "long enough for a prompt, a hint pick or a macro replay");
  firefox.run_timers();
  await assert.rejects(lost, /no answer came/);
  const answered = frame.transport()!.call("answered");
  extension_sends([{ v: V, reply_to: from_module().at(-1)!.id, ok: true, value: "in time" }]);
  assert.equal(await answered, "in time");
  assert.equal(firefox.timer_count(), 0);
});

test("a push that waits on the user has no deadline, and a push to a frame that is gone ends at once", async () => {
  const { firefox, frame, load, from_module, extension_sends, tab } = locked();
  await load();
  frame.transport()!.on_push(() => new Promise(() => undefined));
  extension_sends([push_request("slow", 1, "{}")]);
  await settle();
  assert.equal(firefox.timer_count(), 0, "no timer stands over a push");
  firefox.run_timers();
  await settle();
  assert.equal(from_module().find((message) => message.reply_to === "slow"), undefined, "a hint pick or a prompt still waits");
  tab.linkedBrowser.messageManager = undefined;
  extension_sends([push_request("lost", 1, "{}")]);
  await settle();
  assert.deepEqual(from_module().find((message) => message.reply_to === "lost"), { v: V, reply_to: "lost", ok: false, error: "the page went away" });
  assert.equal(firefox.timer_count(), 0);
});

test("the keymap snapshot going away drops the page code, and a good keymap brings it back", async () => {
  const { firefox, frame, load } = locked();
  await load();
  // The background removes a keymap over the snapshot's cap.
  firefox.extension_writes(BROWSER_MODULE_SNAPSHOT_KEYMAP_STORAGE_KEY, undefined);
  assert.equal(frame.nuked.length, 1);
  firefox.extension_writes(BROWSER_MODULE_SNAPSHOT_KEYMAP_STORAGE_KEY, KEYMAP);
  await settle();
  assert.equal(frame.sandboxes.length, 2);
});

test("a push with no document_id, as an older extension sends it, reaches the tab's page", async () => {
  const { frame, load, from_module, extension_sends } = locked();
  await load();
  const heard: string[] = [];
  frame.transport()!.on_push(async (text) => (heard.push(text), "answer"));
  extension_sends([{ v: V, id: "old", kind: "page_push", args: { tab_id: 1, message: "from an older extension" }, sent_at: Date.now() }]);
  await settle();
  assert.deepEqual(heard, ["from an older extension"]);
  assert.deepEqual(from_module().find((message) => message.reply_to === "old"), { v: V, reply_to: "old", ok: true, value: "answer" });
});

test("turning the setting off tells the extension that each attach ended", async () => {
  const { firefox, frame, load, from_module } = locked();
  await load();
  // Firefox delivers the detach later, after the module forgot its attaches, so the frame's own word comes too late.
  firefox.frames.delete(frame.deliver);
  firefox.extension_writes(BROWSER_MODULE_SNAPSHOT_CONFIG_STORAGE_KEY, { v: V, value: { settings: { browser_module: true, browser_module_pages: false } } });
  assert.deepEqual(gone_of(from_module()), [{ tab_id: 1, document_id: 1 }]);
});

test("a frame script that loads into a tab whose PDF already loaded asks for page code at once", async () => {
  const { add_tab } = locked();
  const late = add_tab({ principal: PDF_PRINCIPAL, uri: "file:///tmp/late.pdf", inner: 11 }, true);
  await settle();
  assert.equal(late.frame.sandboxes.length, 1);
});

test("another add-on's tab page gets the sandbox [page, extension] while browser_module_addons is on, and nothing while it is off, missing or set without the other two", async () => {
  const on = locked({ page: addon_page(), config: ADDONS_ON });
  await on.load();
  assert.equal(on.frame.sandboxes.length, 1);
  const [{ principal }] = on.frame.sandboxes as unknown as [{ principal: unknown[] }];
  assert.deepEqual(plain(principal), [plain(addon_page().principal), { extension: on.extension.baseURI.spec }], "the page's principal and DesertFox's, never the system's");
  const settings_of = (settings: Record<string, unknown>) => ({ v: V, value: { settings } });
  const off = { "off": ADDONS_OFF, "an older extension": ON_CONFIG, "browser_module off": settings_of({ browser_module: false, browser_module_pages: true, browser_module_addons: true }), "pages off": settings_of({ browser_module: true, browser_module_pages: false, browser_module_addons: true }), "not a boolean": settings_of({ browser_module: true, browser_module_pages: true, browser_module_addons: "yes" }) };
  for (const [name, config] of Object.entries(off)) {
    const each = locked({ page: addon_page(), config });
    await each.load();
    assert.equal(each.frame.sandboxes.length, 0, name);
  }
});

test("DesertFox's own page, a privileged add-on, an add-on with no policy and an add-on's other documents get no page code, and neither half takes the other's word", async () => {
  const refused: Page[] = [
    addon_page({ addonId: "desertfox@uhs-robert" }),
    addon_page({ addonId: "built-in@example" }),
    addon_page({ addonId: "gone@example" }),
    addon_page({ isSystemPrincipal: true }),
    addon_page({}, `blob:${ADDON_BASE}0b3c`),
    addon_page({}, "about:blank"),
    addon_page({}, "about:srcdoc"),
    addon_page({}, "data:text/html,hi"),
    addon_page({}, `view-source:${ADDON_BASE}vault.html`),
    addon_page({ spec: `view-source:${ADDON_BASE}vault.html` }),
    addon_page({ spec: "moz-nullprincipal:{1}" }),
    addon_page({ spec: "https://a.test/" }, "https://a.test/"),
    // No addonId: a page that only has an add-on's address.
    addon_page({ addonId: "" }),
  ];
  for (const page of refused) {
    const name = `${page.principal.addonId} ${page.principal.spec} on ${page.uri}`;
    const each = locked({ page, config: ADDONS_ON });
    await each.load();
    assert.deepEqual(each.frame.sent, [], `the frame asks nothing for ${name}`);
    // The frame says it shows an allowed page, and chrome sees another document.
    const lying = locked({ page: addon_page(), config: ADDONS_ON });
    Object.assign(lying.browser, { browsingContext: { currentWindowGlobal: { innerWindowId: 5, documentPrincipal: page.principal, documentURI: { spec: page.uri } } } });
    await lying.load();
    assert.equal(lying.frame.sandboxes.length, 0, `chrome refuses ${name}`);
  }
  // Chrome's yes for another kind starts nothing in a frame that shows a refused document, and a kind the frame names is not read.
  const spoofed = locked({ page: addon_page(), config: ADDONS_OFF });
  spoofed.firefox.from_frame("desertfox-browser-module:locked-attach", spoofed.browser, { inner: 5, kind: "pdf" });
  await settle();
  assert.equal(spoofed.frame.sandboxes.length, 0, "the frame's kind is not read");
});

test("an add-on page in a browser that is no tab's own gets nothing: a popup or panel with no tab id, and the options page about:addons embeds", async () => {
  const { firefox, tab, from_module } = locked({ page: { principal: SYSTEM_PRINCIPAL, uri: "about:addons", inner: 3 }, config: ADDONS_ON });
  const { principal, uri, inner } = addon_page();
  for (const where of ["popup", "options page"]) {
    const told: string[] = [];
    const browser = { localName: "browser", browserId: 91, browsingContext: { currentWindowGlobal: { innerWindowId: inner, documentPrincipal: principal, documentURI: { spec: uri } } }, messageManager: { sendAsyncMessage: (name: string) => told.push(name) } };
    if (where === "options page") firefox.embed_in_tab(tab, browser);
    firefox.from_frame("desertfox-browser-module:locked-attach", browser, { inner });
    assert.deepEqual(told, ["desertfox-browser-module:locked-detach"], where);
  }
  assert.deepEqual(from_module(), []);
});

test("a private window's add-on page needs DesertFox's private access", async () => {
  for (const private_access of [false, true]) {
    const each = locked({ page: addon_page(), config: ADDONS_ON, private_browser: true, private_access });
    await each.load();
    assert.equal(each.frame.sandboxes.length, private_access ? 1 : 0);
  }
});

test("browser_module_addons going off drops the code of a live and of a cached add-on page and tells the extension, keeps the PDF's, refuses a push, and on again attaches with no reload", async () => {
  const { firefox, frame, load, add_tab, from_module, extension_sends } = locked({ page: addon_page(), config: ADDONS_ON });
  await load();
  const cached = add_tab({ ...addon_page(), inner: 7 });
  await cached.load();
  cached.frame.fire("pagehide", true);
  const pdf = add_tab({ principal: PDF_PRINCIPAL, uri: "file:///tmp/c.pdf", inner: 9 });
  await pdf.load();
  const transport = frame.transport()!;
  const late = transport.call("{}").catch(() => "rejected");
  firefox.extension_writes(BROWSER_MODULE_SNAPSHOT_CONFIG_STORAGE_KEY, ADDONS_OFF);
  await settle();
  assert.deepEqual(frame.nuked, [frame.sandboxes[0]!.global], "the live page");
  assert.equal(cached.frame.nuked.length, 1, "the page in the cache");
  assert.equal(pdf.frame.nuked.length, 0, "the PDF keeps its code");
  assert.equal(transport.alive(), false);
  assert.equal(await late, "rejected", "a call on its way settles");
  assert.deepEqual(gone_of(from_module()).filter((args) => (args as { tab_id: number }).tab_id === 1), [{ tab_id: 1, document_id: 1 }]);
  extension_sends([push_request("p1", 1, "a push")]);
  await settle();
  assert.equal(from_module().find((message) => message.reply_to === "p1")?.ok, false);
  cached.frame.fire("pageshow", true);
  await settle();
  assert.equal(cached.frame.sandboxes.length, 1, "Back starts nothing");
  firefox.extension_writes(BROWSER_MODULE_SNAPSHOT_CONFIG_STORAGE_KEY, ADDONS_ON);
  await settle();
  assert.equal(frame.sandboxes.length, 2, "on again, with no reload");
});

test("an add-on that stops with its page left open takes the page code of that page only", async () => {
  const { firefox, frame, load, add_tab, from_module } = locked({ page: addon_page(), config: ADDONS_ON });
  await load();
  const pdf = add_tab({ principal: PDF_PRINCIPAL, uri: "file:///tmp/c.pdf", inner: 9 });
  await pdf.load();
  firefox.stop_addon("another@example");
  assert.equal(frame.nuked.length, 0, "another add-on");
  firefox.stop_addon("other@example");
  assert.equal(frame.nuked.length, 1);
  assert.equal(pdf.frame.nuked.length, 0);
  assert.deepEqual(gone_of(from_module()), [{ tab_id: 1, document_id: 1 }]);
  (firefox.Services.desertfox_browser_module as { shut_down(): void }).shut_down();
  assert.equal(firefox.addon_shutdown_listener_count(), 0);
});

test("a cached page of an add-on that stopped loses its page code when Back restores it", async () => {
  const { firefox, frame, load } = locked({ page: addon_page(), config: ADDONS_ON });
  await load();
  frame.fire("pagehide", true);
  firefox.stop_addon("other@example");
  assert.equal(frame.nuked.length, 0, "no attach names a page in the cache");
  // A stopped add-on has no policy, so its page is no locked page any more.
  frame.show({ ...addon_page({ addonId: "gone@example" }), inner: addon_page().inner });
  frame.fire("pageshow", true);
  await settle();
  assert.equal(frame.nuked.length, 1);
});

test("an add-on page that goes for good ends its sandbox and leaves no observer", async () => {
  for (const end of ["pagehide", "inner-window-destroyed"] as const) {
    const { frame, load, from_module } = locked({ page: addon_page(), config: ADDONS_ON });
    await load();
    if (end === "pagehide") frame.fire("pagehide");
    else for (const observer of [...frame.observers]) (observer as (subject: unknown) => void)({ QueryInterface: () => ({ data: 5 }) });
    assert.equal(frame.nuked.length, 1, end);
    assert.equal(frame.observers.size, 0, end);
    assert.deepEqual(gone_of(from_module()), [{ tab_id: 1, document_id: 1 }], end);
  }
});

test("a page call says it is an add-on's by what chrome read at the attach, for its page and for a PDF it ships, and whatever the page's text says", async () => {
  const pages: [Page, number | undefined][] = [
    [addon_page(), 1],
    [{ principal: PDF_PRINCIPAL, uri: `${ADDON_BASE}manual.pdf`, inner: 5 }, 1],
    [{ principal: PDF_PRINCIPAL, uri: "https://a.test/paper.pdf", inner: 5 }, undefined],
  ];
  for (const [page, addon] of pages) {
    const { frame, load, from_module } = locked({ page, config: ADDONS_ON });
    await load();
    void frame.transport()!.call(JSON.stringify({ type: "register_yank", addon: addon === 1 ? 0 : 1 })).catch(() => undefined);
    assert.equal(from_module()[0]?.kind, "page_call", page.uri);
    assert.equal((from_module()[0]!.args as { addon?: number }).addon, addon, page.uri);
  }
});

// ---- The sidebar panel of another add-on.

const PANELS_ON = { ...ADDONS_ON, surfaces: ["sidebar"] };
const PANEL_ORIGIN = ADDON_BASE.slice(0, -1);
// The suffix a private window's principal carries in `origin`, and the same page's origin without it.
const panel_page = (patch: Partial<Principal> = {}, uri = `${ADDON_BASE}panel/vault.html?item=7#secret`): Page => addon_page({ spec: uri, origin: `${PANEL_ORIGIN}^privateBrowsingId=1`, originNoSuffix: PANEL_ORIGIN, ...patch } as Partial<Principal>, uri);
const PANEL_ID = 900;
type PanelBrowser = Record<string, unknown> & { focused: number };

// A window with a PDF in its first tab and the panel of another add-on in its sidebar. `contexts` is what Firefox finds by browserId, and `focus_holder` is the element with the focus.
function with_panel({ config = PANELS_ON as unknown, page = panel_page(), private_browser = false, private_access = false, broken = {} as Record<string, unknown>, view_type = "sidebar" as string | null } = {}) {
  const env = locked({ config });
  const { firefox, window, frame_source } = env;
  env.extension.privateBrowsingAllowed = private_access;
  const contexts = new Map<number, Record<string, unknown>>();
  Object.assign(firefox.Components.utils, { getGlobalForObject: () => ({ WebExtensionPolicy: ADDON_POLICIES, BrowsingContext: { getCurrentTopByBrowserId: (id: number) => contexts.get(id) ?? null } }) });
  const sidebar_document: Record<string, unknown> = {};
  let focus_holder: unknown;
  const win = window.win as unknown as Record<string, unknown> & { document: Record<string, unknown>; gBrowser: { selectedBrowser: unknown; selectedTab: unknown } };
  win.SidebarController = { browser: { contentDocument: sidebar_document } };
  win.document.commandDispatcher = { get focusedElement() { return focus_holder; } };
  (firefox.Services as { focus: { activeWindow: unknown } }).focus.activeWindow = win;
  Object.assign(firefox.Services.desertfox_browser_module as object, { may_act: () => true });
  const shown = { ...page };
  const make_panel = (browserId = PANEL_ID) => {
    let frame: ReturnType<typeof frame_of> | undefined;
    const browser: PanelBrowser = {
      localName: "browser", id: "webext-panels-browser", browserId, isRemoteBrowser: true, private_browser, ownerDocument: sidebar_document, focused: 0,
      getAttribute: (name: string) => (name === "webextension-view-type" ? view_type : null),
      focus: () => ((browser.focused += 1), (focus_holder = browser)),
      messageManager: { sendAsyncMessage: (name: string, data: unknown) => (frame ? frame.deliver(name, data) : queueMicrotask(() => frame!.deliver(name, data))) },
      ...broken,
    };
    const context: Record<string, unknown> = { browserId, parent: null, embedderElement: browser, topChromeWindow: win, get currentWindowGlobal() { return { innerWindowId: shown.inner, documentPrincipal: shown.principal, documentURI: { spec: shown.uri } }; } };
    browser.browsingContext = context;
    contexts.set(browserId, context);
    frame = frame_of(frame_source, (name, data) => firefox.from_frame(name, browser, data));
    firefox.frames.add(frame.deliver);
    frame.show(shown);
    const load = async () => {
      frame!.fire("DOMContentLoaded");
      await settle();
    };
    const call = (message = "{}") => frame!.transport()!.call(message).catch((error: Error) => `refused: ${error.message}`);
    return { browser, context, frame, load, call };
  };
  const panel = make_panel();
  // The panel hid: Firefox drops its element and tells the observers.
  const discard = (which = panel) => {
    contexts.delete(which.browser.browserId as number);
    which.context.embedderElement = null;
    firefox.observe("browsing-context-discarded", which.context);
  };
  const select = (tab: unknown) => window.select(tab as never);
  return { ...env, ...panel, panel, win, shown, contexts, sidebar_document, make_panel, discard, select, set_focus: (element: unknown) => (focus_holder = element), focus_of: () => focus_holder };
}
const calls_of = (list: Record<string, unknown>[]) => list.filter((message) => message.kind === "page_call").map((message) => message.args as Record<string, unknown>);
const push_to_panel = (id: string, args: Record<string, unknown>) => ({ v: V, id, kind: "page_push", args: { tab_id: -1, message: "a push", ...args }, sent_at: Date.now() });
const FACTS = { addon: 1, surface: PANEL_ID, surface_kind: 1, surface_private: 0, address: ADDON_BASE };

test("the sidebar panel of another add-on gets the sandbox [page, extension], and its call names the panel by what chrome reads", async () => {
  const { frame, load, call, extension, from_module, firefox, tab } = with_panel();
  await load();
  assert.equal(frame.sandboxes.length, 1);
  const [{ principal }] = frame.sandboxes as unknown as [{ principal: unknown[] }];
  assert.deepEqual(plain(principal), [plain(panel_page().principal), { extension: extension.baseURI.spec }]);
  void call(JSON.stringify({ type: "run", surface: 1, address: "moz-extension://evil/", tab_id: 99, surface_private: 1 }));
  const [args] = calls_of(from_module());
  const { message, document_id, ...facts } = args!;
  assert.deepEqual(facts, { tab_id: firefox.tab_id_of(tab), ...FACTS }, "no path, query or fragment of the panel's page, and nothing of the message");
  assert.equal(document_id, 1);
  assert.match(String(message), /evil/, "the text goes as it came");
});

test("each condition of a panel's attach alone refuses it", async () => {
  const settings = ADDONS_ON.value.settings;
  const cases: Record<string, Parameters<typeof with_panel>[0]> = {
    "another id": { broken: { id: "other-browser" } },
    "no id": { broken: { id: "" } },
    "a popup": { view_type: "popup" },
    "a DevTools panel": { view_type: "devtools_panel" },
    "no view type": { view_type: null },
    "another document": { broken: { ownerDocument: {} } },
    "DesertFox's own page": { page: panel_page({ addonId: "desertfox@uhs-robert" }) },
    "a privileged add-on": { page: panel_page({ addonId: "built-in@example" }) },
    "an add-on with no policy": { page: panel_page({ addonId: "gone@example" }) },
    "a web page": { page: { principal: { ...PDF_PRINCIPAL, spec: "https://a.test/" }, uri: "https://a.test/", inner: 5 } },
    "a PDF": { page: { principal: PDF_PRINCIPAL, uri: `${ADDON_BASE}manual.pdf`, inner: 5 } },
    "the add-ons setting off": { config: { ...ADDONS_OFF, surfaces: ["sidebar"] } },
    "pages off": { config: { v: V, value: { settings: { ...settings, browser_module_pages: false } }, surfaces: ["sidebar"] } },
    "an older extension": { config: ADDONS_ON },
    "another kind": { config: { ...ADDONS_ON, surfaces: ["popup"] } },
    "no list": { config: { ...ADDONS_ON, surfaces: "sidebar" } },
    "the field in the settings": { config: { v: V, value: { settings: { ...settings, surfaces: ["sidebar"] }, surfaces: ["sidebar"] } } },
    "another version": { config: { ...PANELS_ON, v: V + 1 } },
    "a private window with no access": { private_browser: true },
  };
  for (const [name, options] of Object.entries(cases)) {
    const each = with_panel(options);
    await each.load();
    assert.equal(each.frame.sandboxes.length, 0, name);
    assert.deepEqual(calls_of(each.from_module()), [], name);
  }
  const moved = with_panel();
  moved.win.SidebarController = { browser: { contentDocument: {} } };
  await moved.load();
  assert.equal(moved.frame.sandboxes.length, 0, "the sidebar shows another document");
  const closed = with_panel();
  closed.win.SidebarController = undefined;
  await closed.load();
  assert.equal(closed.frame.sandboxes.length, 0, "a window with no sidebar");
});

test("each call reads the selected tab, the privacy and the settings again", async () => {
  const { frame, load, call, firefox, tab, add_tab, select, browser, from_module, win, set_focus, sidebar_document, extension, extension_sends } = with_panel();
  await load();
  set_focus(undefined);
  const second = add_tab({ principal: { ...PDF_PRINCIPAL, spec: "https://a.test/" }, uri: "https://a.test/", inner: 12 });
  void call();
  select(second.tab);
  void call();
  browser.private_browser = true;
  void call();
  assert.deepEqual(calls_of(from_module()).map(({ tab_id, surface_private }) => [tab_id, surface_private]), [[firefox.tab_id_of(tab), 0], [firefox.tab_id_of(second.tab), 0], [firefox.tab_id_of(second.tab), 1]]);
  win.SidebarController = { browser: { contentDocument: {} } };
  assert.match(await call(), /^refused/, "the sidebar shows another document now");
  win.SidebarController = { browser: { contentDocument: sidebar_document } };
  firefox.fail_tab_ids = true;
  const before = from_module().length;
  await call();
  firefox.fail_tab_ids = false;
  assert.equal(from_module().length, before, "no tab to act on");
  // The stored settings as they are now, also when no listener heard them change.
  frame.transport()!.on_push(async () => "heard");
  for (const config of [{ ...ADDONS_OFF, surfaces: ["sidebar"] }, ADDONS_ON]) {
    extension.bucket.set(BROWSER_MODULE_SNAPSHOT_CONFIG_STORAGE_KEY, { deserialize: () => config });
    assert.match(await call(), /^refused/);
    extension_sends([push_to_panel(`off${config === ADDONS_ON ? 1 : 0}`, { surface: PANEL_ID, document_id: 1 })]);
    await settle();
    assert.equal(from_module().at(-1)?.ok, false);
  }
  assert.equal(calls_of(from_module()).length, 3);
});

test("a private panel's address is the origin with no suffix, so the background's address rule takes it", async () => {
  const { load, call, from_module } = with_panel({ private_browser: true, private_access: true });
  await load();
  void call();
  const [args] = calls_of(from_module());
  assert.deepEqual([args!.address, args!.surface_private], [ADDON_BASE, 1]);
});

test("a push reaches the panel's document by its surface, and never another document, another surface or a tab", async () => {
  const { firefox, frame, load, extension_sends, from_module, tab, shown } = with_panel();
  await load();
  frame.transport()!.on_push(async (text) => `panel heard ${text}`);
  extension_sends([push_to_panel("p1", { surface: PANEL_ID, document_id: 1 })]);
  await settle();
  assert.deepEqual([from_module().find((each) => each.reply_to === "p1")?.ok, from_module().find((each) => each.reply_to === "p1")?.value], [true, "panel heard a push"]);
  const tab_id = firefox.tab_id_of(tab);
  const tab_browser_id = (tab as unknown as { linkedBrowser: { browserId: number } }).linkedBrowser.browserId;
  const refused: Record<string, Record<string, unknown>> = {
    "no document": { surface: PANEL_ID },
    "another document": { surface: PANEL_ID, document_id: 2 },
    "a surface that is none": { surface: PANEL_ID + 1, document_id: 1 },
    "a tab's browser as a surface": { surface: tab_browser_id, document_id: 1, tab_id },
    "no surface": { document_id: 1 },
    "the panel's document at the tab": { document_id: 1, tab_id },
  };
  for (const [index, [name, args]] of Object.entries(refused).entries()) {
    extension_sends([push_to_panel(`refused${index}`, args)]);
    await settle();
    assert.equal(from_module().find((each) => each.reply_to === `refused${index}`)?.ok, false, name);
  }
  // The panel reloads: same browser, a new document.
  frame.fire("pagehide");
  Object.assign(shown, { inner: 6 });
  frame.show(shown);
  await load();
  frame.transport()!.on_push(async (text) => `the new document heard ${text}`);
  extension_sends([push_to_panel("old", { surface: PANEL_ID, document_id: 1 }), push_to_panel("new", { surface: PANEL_ID, document_id: 2 })]);
  await settle();
  assert.equal(from_module().find((each) => each.reply_to === "old")?.ok, false);
  assert.equal(from_module().find((each) => each.reply_to === "new")?.value, "the new document heard a push");
});

test("a panel that hides ends its attach with its word and settles its pushes, with no pagehide, and only for its own browsing context", async () => {
  const { firefox, frame, load, discard, from_module, extension_sends, context, contexts, panel } = with_panel();
  await load();
  frame.transport()!.on_push(() => new Promise(() => undefined));
  extension_sends([push_to_panel("waits", { surface: PANEL_ID, document_id: 1 })]);
  await settle();
  // A frame inside the panel, another context, and the panel's old context after Firefox put a new one in its place under the same document.
  firefox.observe("browsing-context-discarded", { browserId: PANEL_ID, parent: context });
  firefox.observe("browsing-context-discarded", { browserId: 4, parent: null });
  firefox.observe("browsing-context-discarded", null);
  contexts.set(PANEL_ID, { ...context, embedderElement: panel.browser, get currentWindowGlobal() { return { innerWindowId: 5 }; } });
  firefox.observe("browsing-context-discarded", context);
  assert.deepEqual(gone_of(from_module()), []);
  discard();
  await settle();
  assert.deepEqual(gone_of(from_module()), [{ tab_id: -1, document_id: 1, surface: PANEL_ID }]);
  assert.equal(from_module().find((each) => each.reply_to === "waits")?.ok, false);
  firefox.observe("browsing-context-discarded", context);
  assert.equal(gone_of(from_module()).length, 1, "once");
  assert.deepEqual(firefox.errors, []);
});

test("a discarded context that Firefox still finds by its id ends the attach", async () => {
  const { firefox, load, from_module, context } = with_panel();
  await load();
  firefox.observe("browsing-context-discarded", context);
  assert.deepEqual(gone_of(from_module()), [{ tab_id: -1, document_id: 1, surface: PANEL_ID }]);
});

test("a discarded context whose document another one replaced ends the attach", async () => {
  const { firefox, load, from_module, context, contexts, panel } = with_panel();
  await load();
  contexts.set(PANEL_ID, { ...context, embedderElement: panel.browser, get currentWindowGlobal() { return { innerWindowId: 6 }; } });
  firefox.observe("browsing-context-discarded", context);
  assert.deepEqual(gone_of(from_module()), [{ tab_id: -1, document_id: 1, surface: PANEL_ID }]);
});

test("a panel whose end went unheard is told gone at the next attach, before the new panel can call", async () => {
  const { load, make_panel, contexts, from_module } = with_panel();
  await load();
  contexts.delete(PANEL_ID);
  const next = make_panel(PANEL_ID + 1);
  await next.load();
  void next.call();
  const kinds = from_module().filter((message) => message.kind === "page_gone" || message.kind === "page_call").map((message) => [message.kind, (message.args as { surface: number }).surface]);
  assert.deepEqual(kinds, [["page_gone", PANEL_ID], ["page_call", PANEL_ID + 1]]);
});

test("a reload of a panel keeps its surface under a new document, and its add-on stopping ends it", async () => {
  const { firefox, frame, load, from_module, shown } = with_panel();
  await load();
  frame.fire("pagehide");
  Object.assign(shown, { inner: 6 });
  frame.show(shown);
  await load();
  assert.equal(frame.sandboxes.length, 2);
  firefox.stop_addon("other@example");
  await settle();
  assert.equal(frame.nuked.length, 2);
  assert.deepEqual(gone_of(from_module()).map((args) => plain(args)), [{ tab_id: -1, document_id: 1, surface: PANEL_ID }, { tab_id: -1, document_id: 2, surface: PANEL_ID }]);
});

test("a config snapshot with no sidebar in it, the add-ons setting off and the pref off each take the code out of the panel, and a tab's add-on page keeps its own while only the panels go", async () => {
  for (const [name, config, keeps_tab] of [["an older extension", ADDONS_ON, true], ["the add-ons setting off", { ...ADDONS_OFF, surfaces: ["sidebar"] }, false]] as const) {
    const { firefox, frame, load, add_tab, from_module, call } = with_panel();
    await load();
    const tab_page = add_tab({ ...addon_page(), inner: 30 });
    await tab_page.load();
    assert.equal(tab_page.frame.sandboxes.length, 1);
    firefox.extension_writes(BROWSER_MODULE_SNAPSHOT_CONFIG_STORAGE_KEY, config);
    await settle();
    assert.equal(frame.nuked.length, 1, name);
    assert.equal(tab_page.frame.nuked.length, keeps_tab ? 0 : 1, name);
    assert.match(await call(), /^refused/, name);
    assert.ok(gone_of(from_module()).some((args) => (args as { surface?: number }).surface === PANEL_ID), name);
    firefox.extension_writes(BROWSER_MODULE_SNAPSHOT_CONFIG_STORAGE_KEY, PANELS_ON);
    await settle();
    assert.equal(frame.sandboxes.length, 2, `${name}: on again with no reload`);
  }
});

test("after the core shuts down the panel's end is heard by nobody, and nothing more is sent", async () => {
  const { firefox, frame, load, discard, from_module, call, set_focus, browser, window } = with_panel();
  await load();
  set_focus(browser);
  void call();
  assert.equal(window.listener_count("TabSwitchDone"), 1, "the focus hooks of an open call");
  // A switch that waits for its end outlives the call.
  window.fire("TabSelect");
  (firefox.Services.desertfox_browser_module as { shut_down(): void }).shut_down();
  await settle();
  assert.equal(frame.nuked.length, 1);
  assert.equal(firefox.observer_count("browsing-context-discarded"), 0);
  assert.equal(window.listener_count("TabSwitchDone"), 0);
  const before = JSON.stringify(from_module());
  discard();
  await call();
  assert.equal(JSON.stringify(from_module()), before);
});

// ---- The focus after a tab command from the panel.

test("an older core with no open_focus_turn leaves the module on, the locked pages feature off and one line in the log", () => {
  const firefox = create_firefox({ extra_files: { [LOCKED_FILE]: source }, patch_source: (name, text) => (name === "desertfox-browser.js" ? text.replace("      open_focus_turn,\n", "") : text) });
  firefox.start_extension();
  firefox.make_window().load();
  const core = firefox.Services.desertfox_browser_module as { status(): { active: boolean; errors: string[] }; locked_page_rule(): unknown };
  assert.equal(core.status().active, true);
  assert.equal(core.locked_page_rule(), undefined);
  assert.deepEqual(plain(core.status().errors), ["the core has no open_focus_turn, so the locked pages feature stays off"]);
});

// The panel's frame sends a call with the focus in the panel, and Firefox then switches the tab: it focuses the new tab's page and fires TabSwitchDone.
async function focus_env() {
  const env = with_panel();
  await env.load();
  const second = env.add_tab({ principal: { ...PDF_PRINCIPAL, spec: "https://a.test/" }, uri: "https://a.test/", inner: 12 });
  const third = env.add_tab({ principal: { ...PDF_PRINCIPAL, spec: "https://b.test/" }, uri: "https://b.test/", inner: 13 });
  env.set_focus(env.browser);
  const start_switch = (to: { tab: unknown }) => {
    env.select(to.tab);
    env.window.fire("TabSelect");
  };
  const finish_switch = (to: { browser: unknown }, focus: unknown = to.browser) => {
    env.set_focus(focus);
    env.window.fire("TabSwitchDone");
  };
  return { ...env, second, third, start_switch, finish_switch };
}

test("a tab switch while a call of the focused panel is open gives the panel its focus back, also when the answer came first, and leaves no hook", async () => {
  const { call, start_switch, finish_switch, second, third, browser, focus_of, firefox, from_module, extension_sends, window } = await focus_env();
  const before = window.hook_count();
  void call();
  start_switch(second);
  assert.notEqual(focus_of(), second.browser);
  finish_switch(second);
  assert.equal(focus_of(), browser);
  // The answer comes before Firefox ends the switch.
  const late = call();
  const id = from_module().filter((message) => message.kind === "page_call").at(-1)!.id;
  start_switch(third);
  extension_sends(from_module().filter((message) => message.kind === "page_call").map((message, index) => ({ v: V, id: `r${index}`, reply_to: message.id, ok: true, value: "{}", sent_at: Date.now() })));
  assert.equal(await late, "{}");
  assert.ok(id);
  finish_switch(third);
  assert.equal(focus_of(), browser);
  await settle();
  assert.equal(window.hook_count(), before, "no listener stays once no call is open");
  const plain_call = call();
  extension_sends(from_module().filter((message) => message.kind === "page_call").slice(-1).map((message) => ({ v: V, id: "last", reply_to: message.id, ok: true, value: "{}", sent_at: Date.now() })));
  await plain_call;
  assert.equal(window.hook_count(), before, "nor after a call with no switch");
  assert.deepEqual(firefox.errors, []);
});

test("the panel takes the focus back as soon as the new page gets it, before Firefox ends the switch, and a page the user focused is none of that", async () => {
  const { call, start_switch, second, browser, focus_of, set_focus, window } = await focus_env();
  void call();
  start_switch(second);
  await settle();
  set_focus(second.browser);
  window.fire("focus", second.browser);
  await settle();
  assert.equal(focus_of(), browser);
  // Firefox can focus a page that shows at once before it fires TabSelect. The Shift of a J is no move of the user's.
  const at_once = await focus_env();
  void at_once.call();
  at_once.window.press(key_event("Shift", { target: at_once.browser }));
  at_once.set_focus(at_once.second.browser);
  at_once.start_switch(at_once.second);
  await settle();
  assert.equal(at_once.focus_of(), at_once.browser);
  const idle = await focus_env();
  void idle.call();
  idle.set_focus(idle.tab.linkedBrowser);
  idle.window.fire("focus", idle.tab.linkedBrowser);
  await settle();
  assert.equal(idle.focus_of(), idle.tab.linkedBrowser, "no switch");
});

test("a switch to a page of the parent process gives the panel its focus back, also after a fast second J there", async () => {
  const on_parent_page = async () => {
    const env = await focus_env();
    const element = { localName: "body", ownerDocument: { defaultView: { browsingContext: { top: { embedderElement: env.second.browser } } } } };
    Object.assign(env.second.browser, { isRemoteBrowser: false, contentDocument: { activeElement: element } });
    return { ...env, element };
  };
  const { call, start_switch, finish_switch, second, browser, focus_of } = await on_parent_page();
  void call();
  start_switch(second);
  finish_switch(second);
  assert.equal(focus_of(), browser);
  const fast = await on_parent_page();
  void fast.call();
  fast.start_switch(fast.second);
  fast.window.press(key_event("J", { target: fast.element }));
  fast.start_switch(fast.third);
  fast.finish_switch(fast.third);
  assert.equal(fast.focus_of(), fast.browser, "a fast pair");
});

test("a fast second J that reaches the page before the focus is back still ends in the panel", async () => {
  const { call, start_switch, finish_switch, second, third, browser, focus_of, window } = await focus_env();
  void call();
  start_switch(second);
  window.press(key_event("J", { target: second.browser }));
  start_switch(third);
  finish_switch(third);
  assert.equal(focus_of(), browser);
});

test("the panel takes no focus back from the user's own move, another element, another tab, an opened tab or a window that left the front", async () => {
  const moves: Record<string, (env: Awaited<ReturnType<typeof focus_env>>) => void> = {
    "a chord before the switch": ({ window, browser }) => void window.press(key_event("Tab", { ctrlKey: true, target: browser })),
    "a named key": ({ window, browser }) => void window.press(key_event("F6", { target: browser })),
    "a key in the browser's own UI": ({ window }) => void window.press(key_event("a", { target: { localName: "input" } })),
    "the window going to the back": ({ window }) => void window.fire("deactivate"),
    "a click": ({ window }) => void window.fire_root("mousedown"),
    "a command that focuses the page": ({ firefox, win }) => (firefox.Services.desertfox_browser_module as { end_focus_turn(win: unknown): void }).end_focus_turn(win),
  };
  for (const [name, move] of Object.entries(moves)) {
    for (const when of ["before", "during"]) {
      const env = await focus_env();
      void env.call();
      if (when === "before") move(env);
      env.start_switch(env.second);
      if (when === "during") move(env);
      env.finish_switch(env.second);
      assert.equal(env.focus_of(), env.second.browser, `${name}, ${when} the switch`);
    }
  }
  const urlbar = await focus_env();
  void urlbar.call();
  urlbar.start_switch(urlbar.second);
  const field = { localName: "input" };
  urlbar.finish_switch(urlbar.second, field);
  assert.equal(urlbar.focus_of(), field, "the address bar has the focus");
  const moved_on = await focus_env();
  void moved_on.call();
  moved_on.start_switch(moved_on.second);
  moved_on.select(moved_on.third.tab);
  moved_on.finish_switch(moved_on.third);
  assert.equal(moved_on.focus_of(), moved_on.third.browser, "another tab by now");
  const opened = await focus_env();
  void opened.call();
  opened.window.fire("TabOpen", opened.second.tab);
  opened.start_switch(opened.second);
  opened.finish_switch(opened.second);
  assert.equal(opened.focus_of(), opened.second.browser, "a tab that opened");
  const behind = await focus_env();
  void behind.call();
  behind.start_switch(behind.second);
  (behind.firefox.Services as { focus: { activeWindow: unknown } }).focus.activeWindow = {};
  behind.finish_switch(behind.second);
  assert.equal(behind.focus_of(), behind.second.browser, "another window");
  const off = await focus_env();
  void off.call();
  off.start_switch(off.second);
  Object.assign(off.firefox.Services.desertfox_browser_module as object, { may_act: () => false });
  off.finish_switch(off.second);
  assert.equal(off.focus_of(), off.second.browser, "the module may not act");
  const hid = await focus_env();
  void hid.call();
  hid.start_switch(hid.second);
  hid.discard();
  hid.finish_switch(hid.second);
  assert.equal(hid.browser.focused, 0, "a panel that hid");
});

test("a switch with no call of the panel open, or one it made while the page had the focus, leaves the focus alone", async () => {
  const idle = await focus_env();
  idle.start_switch(idle.second);
  idle.finish_switch(idle.second);
  assert.equal(idle.focus_of(), idle.second.browser);
  const elsewhere = await focus_env();
  elsewhere.set_focus(elsewhere.second.browser);
  void elsewhere.call();
  elsewhere.start_switch(elsewhere.third);
  elsewhere.finish_switch(elsewhere.third);
  assert.equal(elsewhere.focus_of(), elsewhere.third.browser, "the panel called while the focus was in a page");
  const late = await focus_env();
  void late.call();
  late.start_switch(late.second);
  late.firefox.run_timers();
  late.finish_switch(late.second);
  assert.equal(late.focus_of(), late.second.browser, "a switch that took longer than its bound");
});

type PanelKeysCore = { module_pending(win: unknown): unknown; set_pending_keys(win: unknown, source: string, keys: string[] | undefined): boolean; watch_root_list(fn: (win: unknown, shown: boolean, which?: string) => boolean): () => void };
// The panel's keys as the extension keeps them in the state, and every root list the core is asked for.
function with_panel_keys() {
  const env = with_panel();
  const core = env.firefox.Services.desertfox_browser_module as unknown as PanelKeysCore;
  const lists: unknown[] = [];
  core.watch_root_list((target, shown, which) => (lists.push([target === env.win, shown, which]), true));
  const state = (surfaces: unknown) => env.firefox.write_state({ v: V, enabled: true, keys: [], tabs: {}, ...(surfaces !== undefined && { surfaces }) });
  const pending = () => plain(core.module_pending(env.win));
  return { ...env, core, lists, state, pending };
}

test("a panel's half-typed keys in the state reach the core for its window as the source surface, a change at a time, and the panel's end takes them away", async () => {
  const { load, state, pending, discard, firefox, core, win } = with_panel_keys();
  await load();
  state({ [PANEL_ID]: { mode: "normal", pending: ["g"] } });
  await settle();
  assert.deepEqual(pending(), { keys: ["g"], source: "surface" });
  // The entry of no panel attached here, and the same keys again, change nothing. Another feature's newer keys stay.
  core.set_pending_keys(win, "sidebar", ["z"]);
  state({ 901: { mode: "normal", pending: ["d"] }, [PANEL_ID]: { mode: "normal", pending: ["g"] } });
  await settle();
  assert.deepEqual(pending(), { keys: ["z"], source: "sidebar" });
  state({ [PANEL_ID]: { mode: "insert", once: true, pending: [";", "f"] } });
  await settle();
  assert.deepEqual(pending(), { keys: [";", "f"], source: "surface" }, "the one-shot normal prefix reads normal keys");
  discard();
  await settle();
  assert.equal(pending(), undefined);
  assert.deepEqual(firefox.errors, []);
});

test("a state that is foreign input sets no keys: another version, a surfaces table past its cap, a bad entry or keys the core refuses", async () => {
  const { load, state, pending, firefox } = with_panel_keys();
  await load();
  const over_cap = Object.fromEntries(Array.from({ length: MAX_STATE_SURFACES + 1 }, (_, index) => [String(PANEL_ID + index), { mode: "normal", pending: ["g"] }]));
  for (const surfaces of [over_cap, { [PANEL_ID]: "g" }, { [PANEL_ID]: { mode: "normal", pending: "g" } }, { [PANEL_ID]: { mode: "normal", pending: ["a b"] } }, { [PANEL_ID]: { mode: "normal", pending: Array(9).fill("g") } }, []]) {
    state(surfaces);
    await settle();
    assert.equal(pending(), undefined, JSON.stringify(surfaces).slice(0, 80));
  }
  firefox.write_state({ v: V + 1, enabled: true, keys: [], tabs: {}, surfaces: { [PANEL_ID]: { mode: "normal", pending: ["g"] } } });
  await settle();
  assert.equal(pending(), undefined);
  state({ [PANEL_ID]: { mode: "normal", pending: ["g"] } });
  await settle();
  assert.deepEqual(pending(), { keys: ["g"], source: "surface" }, "a good state still sets them");
});

test("a new count of asks shows the panel's root list once, and the panel's end hides it only while no key came since", async () => {
  const { load, state, lists, discard, make_panel, core, win } = with_panel_keys();
  await load();
  state({ [PANEL_ID]: { mode: "normal", pending: [","] } });
  await settle();
  state({ [PANEL_ID]: { mode: "normal", list: 1 } });
  await settle();
  assert.deepEqual(lists, [[true, true, "keymap:surface"]]);
  state({ [PANEL_ID]: { mode: "insert", list: 1 } });
  await settle();
  assert.equal(lists.length, 1, "the same count shows nothing");
  discard();
  await settle();
  assert.deepEqual(lists.at(-1), [true, false, undefined], "the end hides the list it showed");
  // A second panel: a key the core sees after its list, then its end, which must leave a newer list alone.
  const second = make_panel(PANEL_ID + 1);
  await second.load();
  state({ [PANEL_ID + 1]: { mode: "normal" } });
  await settle();
  state({ [PANEL_ID + 1]: { mode: "normal", list: 1 } });
  await settle();
  assert.deepEqual(lists.at(-1), [true, true, "keymap:surface"]);
  core.set_pending_keys(win, "sidebar", ["e"]);
  const before = lists.length;
  discard(second);
  await settle();
  assert.equal(lists.length, before);
});

test("a panel in caret or visual mode sets no keys and shows no root list, as the set holds normal keys, and its asks there show nothing later", async () => {
  const { load, state, pending, lists } = with_panel_keys();
  await load();
  for (const mode of ["caret", "visual", "visual_line", "insert"]) {
    state({ [PANEL_ID]: { mode, pending: ["i"] } });
    await settle();
    assert.equal(pending(), undefined, mode);
  }
  state({ [PANEL_ID]: { mode: "caret", list: 1 } });
  await settle();
  state({ [PANEL_ID]: { mode: "normal", list: 1 } });
  await settle();
  assert.deepEqual(lists, []);
  state({ [PANEL_ID]: { mode: "normal", list: 2 } });
  await settle();
  assert.deepEqual(lists, [[true, true, "keymap:surface"]]);
});

test("asks counted before chrome first sees a panel show no root list, and the next ask shows it", async () => {
  const { load, state, lists } = with_panel_keys();
  await load();
  state({ [PANEL_ID]: { mode: "normal", list: 3 } });
  await settle();
  assert.deepEqual(lists, []);
  state({ [PANEL_ID]: { mode: "normal", list: 4 } });
  await settle();
  assert.deepEqual(lists, [[true, true, "keymap:surface"]]);
});

// ---- The toolbar or address bar popup of another add-on.

const POPUPS_ON = { ...ADDONS_ON, surfaces: ["sidebar", "popup"] };
const POPUP_ID = 950;
type Listener = (event: unknown) => void;

// A window with a PDF in its first tab and an add-on's popup in a <panel> of the window's document. The popup's page has loaded while its panel is still `state`, as in Firefox's hidden preload panel. `show` opens the panel as Firefox does and tells the window.
function with_popup({ config = POPUPS_ON as unknown, state = "closed", private_browser = false, private_access = false, broken = {} as Record<string, unknown>, panel_patch = {} as Record<string, unknown> } = {}) {
  const env = locked({ config });
  const { firefox, window, frame_source } = env;
  env.extension.privateBrowsingAllowed = private_access;
  const contexts = new Map<number, Record<string, unknown>>();
  Object.assign(firefox.Components.utils, { getGlobalForObject: () => ({ WebExtensionPolicy: ADDON_POLICIES, BrowsingContext: { getCurrentTopByBrowserId: (id: number) => contexts.get(id) ?? null } }) });
  const win = window.win as unknown as Record<string, unknown> & { document: Record<string, unknown> };
  const panel_listeners = new Map<string, Set<Listener>>();
  const attributes = new Map<string, string>();
  let frame: ReturnType<typeof frame_of> | undefined;
  const browser: Record<string, unknown> = {
    localName: "browser", browserId: POPUP_ID, isRemoteBrowser: true, private_browser, ownerDocument: win.document,
    getAttribute: (name: string) => (name === "webextension-view-type" ? "popup" : null),
    closest: (selector: string) => (selector === "panel" ? panel : null),
    messageManager: { sendAsyncMessage: (name: string, data: unknown) => (frame ? frame.deliver(name, data) : queueMicrotask(() => frame!.deliver(name, data))) },
    ...broken,
  };
  const panel = {
    localName: "panel", state, closes: 0, attributes,
    getAttribute: (name: string) => attributes.get(name) ?? null,
    setAttribute: (name: string, value: string) => void attributes.set(name, value),
    removeAttribute: (name: string) => void attributes.delete(name),
    addEventListener: (type: string, listener: Listener) => void panel_listeners.set(type, (panel_listeners.get(type) ?? new Set()).add(listener)),
    removeEventListener: (type: string, listener: Listener) => void panel_listeners.get(type)?.delete(listener),
    listener_count: () => [...panel_listeners.values()].reduce((sum, each) => sum + each.size, 0),
    querySelectorAll: (selector: string) => (selector === 'browser[webextension-view-type="popup"]' ? [browser] : []),
    // Firefox fires popuphidden on the panel, then discards the popup's browsing context.
    hidePopup: () => {
      panel.closes += 1;
      panel.state = "closed";
      for (const listener of [...(panel_listeners.get("popuphidden") ?? [])]) listener({ target: panel });
    },
    ...panel_patch,
  };
  const shown = { ...panel_page(), inner: 7 };
  const context: Record<string, unknown> = { browserId: POPUP_ID, parent: null, embedderElement: browser, topChromeWindow: win, get currentWindowGlobal() { return { innerWindowId: shown.inner, documentPrincipal: shown.principal, documentURI: { spec: shown.uri } }; } };
  browser.browsingContext = context;
  contexts.set(POPUP_ID, context);
  frame = frame_of(frame_source, (name, data) => firefox.from_frame(name, browser, data));
  firefox.frames.add(frame.deliver);
  frame.show(shown);
  const load = async () => {
    frame!.fire("DOMContentLoaded");
    await settle();
  };
  const show = async () => {
    panel.state = "open";
    window.fire("popupshown", panel);
    await settle();
  };
  const discard = () => {
    contexts.delete(POPUP_ID);
    context.embedderElement = null;
    firefox.observe("browsing-context-discarded", context);
  };
  const call = (message = "{}") => frame!.transport()!.call(message).catch((error: Error) => `refused: ${error.message}`);
  // Escape as Firefox delivers it to a remote browser: the window's chrome hears it first, then the popup's process.
  const escape = (patch: Record<string, unknown> = {}, reaches_page = true) => {
    const event = key_event("Escape", { target: browser, ...patch });
    window.press(event);
    frame!.key(event, reaches_page);
  };
  const escapes = () => frame!.sent.filter(({ name }) => name === "desertfox-browser-module:locked-escape").map(({ data }) => data);
  return { ...env, win, browser, panel, frame, contexts, context, shown, load, show, discard, call, escape, escapes };
}

test("a popup gets page code only once its panel shows: the page that loads in the hidden panel is refused, and the shown panel asks again", async () => {
  const { frame, load, show, call, from_module, firefox, tab, panel } = with_popup();
  await load();
  assert.equal(frame.sandboxes.length, 0, "the hidden panel");
  assert.equal(panel.getAttribute("ignorekeys"), null);
  await show();
  assert.equal(frame.sandboxes.length, 1);
  assert.equal(panel.getAttribute("ignorekeys"), "true");
  void call();
  const [args] = calls_of(from_module());
  const { message: _, document_id, ...facts } = args!;
  assert.deepEqual(facts, { tab_id: firefox.tab_id_of(tab), ...FACTS, surface: POPUP_ID, surface_kind: 2 });
  assert.equal(document_id, 1);
  // A second popupshown and the page's own ask both meet the same document.
  await show();
  await load();
  assert.equal(frame.sandboxes.length, 1);
  assert.deepEqual(gone_of(from_module()), []);
});

const OWN_ID = "desertfox@uhs-robert";
const OWN_POPUP_ADDRESS = `${ADDON_BASE}popup.html`;
const own_page = (uri = OWN_POPUP_ADDRESS) => panel_page({ addonId: OWN_ID, spec: uri }, uri);
function with_own_popup(options: Parameters<typeof with_popup>[0] = {}) {
  const each = with_popup({ state: "open", ...options });
  Object.assign(each.shown, own_page());
  each.frame.show(each.shown);
  return each;
}

test("DesertFox's own toolbar popup gets page code as a popup surface with the popup's key set, once its panel shows", async () => {
  const each = with_own_popup({ state: "closed" });
  await each.load();
  assert.equal(each.frame.sandboxes.length, 0, "the hidden panel");
  await each.show();
  assert.equal(each.frame.sandboxes.length, 1);
  assert.equal(each.panel.getAttribute("ignorekeys"), "true");
  void each.call();
  const [args] = calls_of(each.from_module());
  assert.equal(args?.surface, POPUP_ID);
  assert.equal(args?.surface_kind, 2);
});

test("DesertFox's own id passes for a popup browser and for nothing else: each condition of the popup alone refuses it", async () => {
  const cases: Record<string, Parameters<typeof with_popup>[0]> = {
    "not remote": { broken: { isRemoteBrowser: false } },
    "no panel": { broken: { closest: () => null } },
    "another document": { broken: { ownerDocument: {} } },
    "another view type": { broken: { getAttribute: (name: string) => (name === "webextension-view-type" ? "tab" : null) } },
    "a sidebar view type": { broken: { getAttribute: (name: string) => (name === "webextension-view-type" ? "sidebar" : null) } },
    "the add-ons setting off": { config: { ...ADDONS_OFF, surfaces: ["sidebar", "popup"] } },
    "the popup surface not listed": { config: { ...ADDONS_ON, surfaces: ["sidebar"] } },
    "a private window with no access": { private_browser: true },
    "a panel still showing": { panel_patch: { state: "showing" } },
    "DesertFox's own command line panel": { panel_patch: { id: "desertfox-cmdline-panel" } },
  };
  for (const [name, options] of Object.entries(cases)) {
    const each = with_own_popup(options);
    await each.load();
    if (name === "a panel still showing") each.panel.state = "showing";
    assert.equal(each.frame.sandboxes.length, 0, name);
    assert.deepEqual(calls_of(each.from_module()), [], name);
  }
});

test("DesertFox's own page in a tab, a sidebar panel or an options page still gets no page code, whatever the frame says", async () => {
  const own = addon_page({ addonId: OWN_ID });
  const own_tab = locked({ page: own, config: ADDONS_ON });
  await own_tab.load();
  assert.deepEqual(own_tab.frame.sent, [], "the frame of a tab asks nothing for help.html");
  assert.deepEqual(calls_of(own_tab.from_module()), []);
  // A frame that claims a popup, for a document that chrome sees in a tab.
  const forged = locked({ page: addon_page(), config: ADDONS_ON });
  Object.assign(forged.browser, { browsingContext: { currentWindowGlobal: { innerWindowId: 5, documentPrincipal: own.principal, documentURI: { spec: own.uri } } } });
  forged.firefox.from_frame("desertfox-browser-module:locked-attach", forged.browser, { inner: 5, popup: true });
  await settle();
  assert.equal(forged.frame.sandboxes.length, 0, "a popup flag in the frame's word is not read");
  const panel = with_panel({ page: own_page() });
  await panel.load();
  assert.equal(panel.frame.sandboxes.length, 0, "a sidebar panel");
  const options = locked({ page: { principal: SYSTEM_PRINCIPAL, uri: "about:addons", inner: 3 }, config: ADDONS_ON });
  const told: string[] = [];
  const browser = { localName: "browser", browserId: 91, browsingContext: { currentWindowGlobal: { innerWindowId: 5, documentPrincipal: own.principal, documentURI: { spec: own.uri } } }, messageManager: { sendAsyncMessage: (name: string) => void told.push(name) } };
  options.firefox.embed_in_tab(options.tab, browser);
  options.firefox.from_frame("desertfox-browser-module:locked-attach", browser, { inner: 5 });
  assert.deepEqual(told, ["desertfox-browser-module:locked-detach"]);
});

test("in a popup only DesertFox's own extension document passes: another add-on's id stays as before, and an own id on a web, blank or system document stays out", async () => {
  const refused = [panel_page({ addonId: "built-in@example" }), panel_page({ addonId: "gone@example" }), addon_page({ addonId: OWN_ID }, "about:blank"), addon_page({ addonId: OWN_ID }, "data:text/html,hi"), addon_page({ addonId: OWN_ID, spec: "https://a.test/" }, "https://a.test/"), addon_page({ addonId: OWN_ID, isSystemPrincipal: true })];
  for (const page of refused) {
    const each = with_popup({ state: "open" });
    Object.assign(each.shown, page);
    each.frame.show(each.shown);
    await each.load();
    assert.equal(each.frame.sandboxes.length, 0, `${page.principal.addonId} ${page.uri}`);
  }
});

test("the frame asks only for popup.html of ours, and starts only when chrome's attach names a popup", async () => {
  const each = with_own_popup({ state: "closed" });
  await each.load();
  assert.equal(each.frame.sandboxes.length, 0, "chrome refused the hidden panel");
  await each.show();
  assert.equal(each.frame.sandboxes.length, 1);
  const tab_page = locked({ page: addon_page({ addonId: OWN_ID, spec: OWN_POPUP_ADDRESS }, OWN_POPUP_ADDRESS), config: ADDONS_ON });
  await tab_page.load();
  assert.equal(tab_page.frame.sandboxes.length, 0, "chrome refuses popup.html in a tab");
  // Chrome's attach for a tab browser carries no popup word, so the frame starts nothing from it.
  tab_page.frame.deliver("desertfox-browser-module:locked-attached", { inner: 5, attach_id: 1, mark: "m", base_url: "moz-extension://0123abcd-0000-4000-8000-00000000cafe/", snapshots: {} });
  await settle();
  assert.equal(tab_page.frame.sandboxes.length, 0, "no popup word");
});

test("another page of ours in another add-on's popup is refused on both sides: the frame asks nothing and chrome attaches nothing", async () => {
  const addresses = ["cmdline.html", "help/home.html", "newtab/newtab.html", "popup.html?x=1", "popup.html#x", "popup.html/", "other/popup.html", "Popup.html", "popup.htm"].map((path) => `${ADDON_BASE}${path}`);
  for (const address of addresses) {
    const frame_side = with_own_popup({ state: "open" });
    Object.assign(frame_side.shown, own_page(address));
    frame_side.frame.show(frame_side.shown);
    await frame_side.load();
    await frame_side.show();
    assert.deepEqual(frame_side.frame.sent, [], `the frame asks nothing for ${address}`);
    assert.equal(frame_side.frame.sandboxes.length, 0, address);
    // The frame says popup.html, and chrome reads another address in the same popup.
    const chrome_side = with_own_popup({ state: "open" });
    const real = own_page(address);
    Object.defineProperty(chrome_side.context, "currentWindowGlobal", { get: () => ({ innerWindowId: chrome_side.shown.inner, documentPrincipal: real.principal, documentURI: { spec: real.uri } }) });
    await chrome_side.load();
    await chrome_side.show();
    assert.equal(chrome_side.frame.sandboxes.length, 0, `chrome refuses ${address}`);
    assert.deepEqual(calls_of(chrome_side.from_module()), [], address);
  }
});

test("the two halves pass the popup test to the one principal check, and the check names DesertFox's own id once", () => {
  assert.match(source, /is_addon_page\(principal, address, is_popup\(browser\)\)/);
  assert.match(source, /is_addon_page\(principal, address, in_popup\)/);
  assert.match(source, /is_locked_page\(content\.document, data\.popup === true\)/);
  assert.equal(source.match(/\(principal\.addonId !== EXTENSION_ID \|\| \(in_popup === true && OWN_POPUP_PAGE\.test\(address\)\)\)/g)?.length, 2);
  assert.equal(source.match(/principal\.addonId !== EXTENSION_ID/g)?.length, 2);
});

test("a popup whose page asks while its panel is already open attaches at once", async () => {
  const { frame, load } = with_popup({ state: "open" });
  await load();
  assert.equal(frame.sandboxes.length, 1);
});

test("each condition of a popup's attach alone refuses it", async () => {
  const settings = ADDONS_ON.value.settings;
  const cases: Record<string, Parameters<typeof with_popup>[0]> = {
    "not remote": { broken: { isRemoteBrowser: false } },
    "no panel": { broken: { closest: () => null } },
    "another document": { broken: { ownerDocument: {} } },
    "another view type": { broken: { getAttribute: (name: string) => (name === "webextension-view-type" ? "tab" : null) } },
    "the add-ons setting off": { config: { ...ADDONS_OFF, surfaces: ["sidebar", "popup"] } },
    "pages off": { config: { v: V, value: { settings: { ...settings, browser_module_pages: false } }, surfaces: ["sidebar", "popup"] } },
    "an extension with panels alone": { config: PANELS_ON },
    "an older extension": { config: ADDONS_ON },
    "a private window with no access": { private_browser: true },
    "a panel still showing": { panel_patch: { state: "showing" } },
  };
  for (const [name, options] of Object.entries(cases)) {
    const each = with_popup({ state: "open", ...options });
    await each.load();
    if (name === "a panel still showing") each.panel.state = "showing";
    assert.equal(each.frame.sandboxes.length, 0, name);
    assert.equal(each.panel.getAttribute("ignorekeys"), null, name);
    assert.deepEqual(calls_of(each.from_module()), [], name);
  }
  for (const page of [panel_page({ addonId: "built-in@example" }), panel_page({ addonId: "gone@example" })]) {
    const each = with_popup({ state: "open" });
    Object.assign(each.shown, page);
    each.frame.show(each.shown);
    await each.load();
    assert.equal(each.frame.sandboxes.length, 0, page.principal.addonId);
  }
  const private_popup = with_popup({ state: "open", private_browser: true, private_access: true });
  await private_popup.load();
  void private_popup.call();
  assert.equal(calls_of(private_popup.from_module())[0]?.surface_private, 1);
});

test("a popup that closes, is discarded, or whose add-on stops ends its attach once, settles its pushes and gives its panel back its own Escape", async () => {
  for (const end of ["hide", "discard", "stop", "setting", "kind off", "shut down"]) {
    const { frame, load, show, panel, discard, from_module, extension_sends, firefox, window } = with_popup();
    await load();
    await show();
    assert.equal(window.listener_count("popupshown"), 1, end);
    frame.transport()!.on_push(() => new Promise(() => undefined));
    extension_sends([push_to_panel("waits", { surface: POPUP_ID, document_id: 1 })]);
    await settle();
    if (end === "hide") panel.hidePopup();
    if (end === "discard") discard();
    if (end === "stop") firefox.stop_addon("other@example");
    if (end === "setting") firefox.extension_writes(BROWSER_MODULE_SNAPSHOT_CONFIG_STORAGE_KEY, { ...ADDONS_OFF, surfaces: ["sidebar", "popup"] });
    if (end === "kind off") firefox.extension_writes(BROWSER_MODULE_SNAPSHOT_CONFIG_STORAGE_KEY, PANELS_ON);
    if (end === "shut down") (firefox.Services.desertfox_browser_module as { shut_down(): void }).shut_down();
    await settle();
    discard();
    await settle();
    assert.deepEqual(gone_of(from_module()), end === "shut down" ? gone_of(from_module()) : [{ tab_id: -1, document_id: 1, surface: POPUP_ID }], end);
    if (end !== "shut down") assert.equal(from_module().find((each) => each.reply_to === "waits")?.ok, false, end);
    assert.equal(panel.getAttribute("ignorekeys"), null, end);
    assert.equal(panel.listener_count(), 0, end);
    assert.equal(firefox.timer_count(), end === "shut down" ? firefox.timer_count() : 0, end);
    if (end === "shut down") assert.deepEqual([window.listener_count("popupshown"), window.listener_count("unload")], [0, 0], "no listener of the window stays");
    if (end !== "hide" && end !== "discard") assert.ok(frame.nuked.length >= 1, `${end}: the sandbox is cut off`);
  }
});

test("a panel whose ignorekeys someone else set keeps it after the popup ends", async () => {
  const { load, show, panel, discard } = with_popup();
  panel.setAttribute("ignorekeys", "true");
  await load();
  await show();
  discard();
  await settle();
  assert.equal(panel.getAttribute("ignorekeys"), "true");
});

test("Escape in a popup: the first one ends a DesertFox mode and keeps the popup, the next closes it", async () => {
  const { load, show, panel, frame, escape, escapes, firefox } = with_popup();
  await load();
  await show();
  const transport = frame.transport()!;
  transport.set_mode_active!(true);
  escape();
  assert.deepEqual(escapes(), [{ attach_id: 1, keep: true }]);
  assert.equal(panel.closes, 0);
  assert.equal(firefox.timer_count(), 0, "the word ends the wait");
  transport.set_mode_active!(false);
  escape();
  assert.deepEqual(escapes().at(-1), { attach_id: 1, keep: false });
  assert.equal(panel.closes, 1);
});

test("the flag is read before the page's listeners, so the key that ends the mode still keeps the popup", async () => {
  const { load, show, panel, frame, escape } = with_popup();
  await load();
  await show();
  const transport = frame.transport()!;
  transport.set_mode_active!(true);
  frame.frame.content.addEventListener("keydown", () => transport.set_mode_active!(false));
  escape();
  assert.equal(panel.closes, 0);
});

test("Escape closes the popup when a mode is on but the page code never heard the key: an add-on listener stopped it, or it went to a frame of the popup", async () => {
  const { load, show, panel, frame, escape, escapes } = with_popup();
  await load();
  await show();
  frame.transport()!.set_mode_active!(true);
  escape({}, false);
  assert.deepEqual(escapes(), [{ attach_id: 1, keep: false }]);
  assert.equal(panel.closes, 1);
});

test("Escape with no word from the frame closes the popup after 500 ms, and a word that comes after that changes nothing", async () => {
  const { load, show, panel, window, firefox, browser, frame } = with_popup();
  await load();
  await show();
  frame.transport()!.set_mode_active!(true);
  window.press(key_event("Escape", { target: browser }));
  assert.deepEqual(firefox.timer_delays(), [500]);
  firefox.run_timers();
  assert.equal(panel.closes, 1);
  firefox.from_frame("desertfox-browser-module:locked-escape", browser, { attach_id: 1, keep: true });
  assert.equal(panel.closes, 1);
});

test("a popup that closes while its Escape waits on a word leaves no timer, so the old timer never closes the next popup", async () => {
  const { load, show, panel, window, firefox, browser, frame } = with_popup();
  await load();
  await show();
  frame.transport()!.set_mode_active!(true);
  window.press(key_event("Escape", { target: browser }));
  assert.equal(firefox.timer_count(), 1);
  panel.hidePopup();
  await settle();
  assert.equal(firefox.timer_count(), 0, "the close ends the wait");
  firefox.run_timers();
  assert.equal(panel.closes, 1, "only the close itself");
});

test("a popup's half-typed keys and root list go to the core for its window as the addon_popup source, and the popup closing takes them away", async () => {
  const { load, show, panel, firefox, win } = with_popup();
  const core = firefox.Services.desertfox_browser_module as unknown as PanelKeysCore;
  const lists: unknown[] = [];
  core.watch_root_list((target, shown, which) => (lists.push([target === win, shown, which]), true));
  await load();
  await show();
  firefox.write_state({ v: 1, enabled: true, keys: [], tabs: {}, surfaces: { [POPUP_ID]: { mode: "normal", pending: ["g"] } } });
  await settle();
  assert.deepEqual(plain(core.module_pending(win)), { keys: ["g"], source: "addon_popup" });
  firefox.write_state({ v: 1, enabled: true, keys: [], tabs: {}, surfaces: { [POPUP_ID]: { mode: "normal", list: 1 } } });
  await settle();
  assert.deepEqual(lists.at(-1), [true, true, "keymap:addon_popup"]);
  panel.hidePopup();
  await settle();
  assert.equal(core.module_pending(win), undefined, "the close takes the keys");
  assert.deepEqual(lists.at(-1), [true, false, undefined], "the close hides the list");
});

test("two Escapes typed before the first word comes each get their own word, so the second can close the popup", async () => {
  const { load, show, panel, window, firefox, browser } = with_popup();
  await load();
  await show();
  window.press(key_event("Escape", { target: browser }));
  window.press(key_event("Escape", { target: browser }));
  firefox.from_frame("desertfox-browser-module:locked-escape", browser, { attach_id: 1, keep: true });
  assert.equal(panel.closes, 0, "the first word keeps the popup");
  assert.equal(firefox.timer_count(), 1, "the second Escape still waits");
  firefox.from_frame("desertfox-browser-module:locked-escape", browser, { attach_id: 1, keep: false });
  assert.equal(panel.closes, 1, "the second word closes it");
  assert.equal(firefox.timer_count(), 0);
});

test("two Escapes with no word at all close the popup once, after the wait", async () => {
  const { load, show, panel, window, firefox, browser } = with_popup();
  await load();
  await show();
  window.press(key_event("Escape", { target: browser }));
  window.press(key_event("Escape", { target: browser }));
  firefox.run_timers();
  assert.equal(panel.closes, 1);
});

test("page code turned off and on again in one popup leaves one Escape listener on its window", async () => {
  const { load, show, frame, firefox } = with_popup();
  await load();
  await show();
  assert.equal(frame.page_keydown_count(), 1, "one after the attach");
  for (let round = 0; round < 3; round++) {
    firefox.extension_writes(BROWSER_MODULE_SNAPSHOT_CONFIG_STORAGE_KEY, { ...ADDONS_OFF, surfaces: ["sidebar", "popup"] });
    await settle();
    assert.equal(frame.page_keydown_count(), 0, `off, round ${round}`);
    firefox.extension_writes(BROWSER_MODULE_SNAPSHOT_CONFIG_STORAGE_KEY, POPUPS_ON);
    await settle();
    assert.equal(frame.page_keydown_count(), 1, `on again, round ${round}`);
  }
});

test("a popup window that is dead when its attach ends still has its sandbox cut off", async () => {
  const { load, show, frame, firefox } = with_popup();
  await load();
  await show();
  frame.frame.content.removeEventListener = () => {
    throw new Error("can't access dead object");
  };
  firefox.extension_writes(BROWSER_MODULE_SNAPSHOT_CONFIG_STORAGE_KEY, { ...ADDONS_OFF, surfaces: ["sidebar", "popup"] });
  await settle();
  assert.equal(frame.nuked.length, 1, "the sandbox is cut off");
});

test("only a plain trusted Escape at the popup waits on a word, the frame answers the same keys, and a word that answers nothing does nothing", async () => {
  const { load, show, panel, window, firefox, browser, escape, escapes, tab } = with_popup();
  await load();
  await show();
  for (const patch of [{ shiftKey: true }, { ctrlKey: true }, { altKey: true }, { metaKey: true }, { isTrusted: false }, { isComposing: true }]) {
    escape(patch);
    assert.equal(firefox.timer_count(), 0, JSON.stringify(patch));
  }
  assert.deepEqual(escapes(), []);
  window.press(key_event("Escape", { target: (tab as unknown as { linkedBrowser: unknown }).linkedBrowser }));
  window.press(key_event("[", { target: browser, ctrlKey: true }));
  assert.equal(firefox.timer_count(), 0, "a key at a tab, and <C-[>");
  for (const word of [{ attach_id: 1, keep: false }, { attach_id: 2, keep: false }]) firefox.from_frame("desertfox-browser-module:locked-escape", browser, word);
  window.press(key_event("Escape", { target: browser }));
  firefox.from_frame("desertfox-browser-module:locked-escape", browser, { attach_id: 2, keep: false });
  assert.equal(panel.closes, 0, "no Escape waited, or the word was an older attach's");
  assert.equal(firefox.timer_count(), 1);
});

test("a tab page and a sidebar panel send no word on Escape, and a tab's mode report changes nothing of a popup", async () => {
  const page = with_panel();
  await page.load();
  page.frame.transport()!.set_mode_active!(true);
  page.frame.key(key_event("Escape", { target: page.browser }));
  assert.deepEqual(page.frame.sent.filter(({ name }) => name.endsWith("locked-escape")), []);
  const tab_page = locked({ page: addon_page(), config: ADDONS_ON });
  await tab_page.load();
  tab_page.frame.key(key_event("Escape", { target: tab_page.browser }));
  assert.deepEqual(tab_page.frame.sent.filter(({ name }) => name.endsWith("locked-escape")), []);
});

// ---- The caret sheet: the page code says only yes or no, and the module loads its own fixed user sheet.

const FIELD_CARET_SHEET = `data:text/css;charset=utf-8,${encodeURIComponent("input:is([type=email i], [type=number i]):focus { caret-color: transparent !important; }")}`;

test("the caret sheet loads once on the first hide and goes when vim mode shows the caret again, and the page code names no sheet", async () => {
  const { frame, load } = locked();
  await load();
  const hide = frame.transport()!.set_field_caret!;
  hide(true);
  hide(true);
  assert.deepEqual(frame.sheets.get(5), [FIELD_CARET_SHEET], "one sheet, loaded once");
  hide(false);
  hide(false);
  assert.deepEqual(frame.sheets.get(5), []);
  for (const junk of ["true", 1, { hidden: true }, undefined]) {
    hide(junk as never);
    assert.deepEqual(frame.sheets.get(5), [], JSON.stringify(junk));
  }
});

test("the caret sheet goes when the page code ends: a pagehide for good, the setting or the pref going off, and the core's shut down", async () => {
  const ends: [string, (env: ReturnType<typeof locked>) => void][] = [
    ["a pagehide for good", (env) => env.frame.fire("pagehide")],
    ["the setting going off", (env) => env.firefox.extension_writes(BROWSER_MODULE_SNAPSHOT_CONFIG_STORAGE_KEY, { v: V, value: { settings: { browser_module: true, browser_module_pages: false } } })],
    ["the pref going off", (env) => env.firefox.set_pref(false)],
    ["the core's shut down", (env) => (env.firefox.Services.desertfox_browser_module as { shut_down(): void }).shut_down()],
    ["the window going away", (env) => [...env.frame.observers].forEach((observer) => (observer as (subject: unknown) => void)({ QueryInterface: () => ({ data: 5 }) }))],
  ];
  for (const [what, end] of ends) {
    const env = locked();
    await env.load();
    env.frame.transport()!.set_field_caret!(true);
    assert.equal(env.frame.sheets.get(5)!.length, 1, what);
    end(env);
    await settle();
    assert.equal(env.frame.nuked.length, 1, `${what} ends the page code`);
    assert.deepEqual(env.frame.sheets.get(5), [], what);
  }
});

test("a page in the back-forward cache holds no caret sheet, and gets it back on Back only while vim mode still wants it", async () => {
  const { frame, load } = locked();
  await load();
  const transport = frame.transport()!;
  transport.set_field_caret!(true);
  frame.fire("pagehide", true);
  await settle();
  assert.deepEqual(frame.sheets.get(5), [], "into the cache");
  frame.fire("pageshow", true);
  await settle();
  assert.deepEqual(frame.sheets.get(5), [FIELD_CARET_SHEET], "Back");
  transport.set_field_caret!(false);
  frame.fire("pagehide", true);
  await settle();
  frame.fire("pageshow", true);
  await settle();
  assert.deepEqual(frame.sheets.get(5), [], "a page whose caret came back gets no sheet on Back");
});

test("page code that may not act loads no caret sheet: the pref off, a page left behind", async () => {
  const { frame, load, firefox } = locked();
  await load();
  const transport = frame.transport()!;
  frame.frame.pref = false;
  transport.set_field_caret!(true);
  assert.deepEqual(frame.sheets.get(5), [], "the pref is off");
  frame.frame.pref = true;
  frame.fire("pagehide");
  await settle();
  transport.set_field_caret!(true);
  assert.deepEqual(frame.sheets.get(5), [], "the page's code ended");
  assert.deepEqual(firefox.errors, []);
});

test("a sheet call that throws, as on a dead window, leaves the page code running and the next end quiet", async () => {
  const { frame, load } = locked();
  await load();
  (frame.frame.content as { windowUtils: unknown }).windowUtils = {
    USER_SHEET: 2,
    loadSheetUsingURIString: () => {
      throw new Error("can't access dead object");
    },
    removeSheetUsingURIString: () => {
      throw new Error("can't access dead object");
    },
  };
  frame.transport()!.set_field_caret!(true);
  assert.equal(frame.transport()!.alive(), true);
  frame.fire("pagehide");
  await settle();
  assert.equal(frame.nuked.length, 1);
});
