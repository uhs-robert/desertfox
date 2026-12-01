// The page box feature (browser_module/desertfox-page-box.js): which pages it reads, what it refuses, and the frame script's reply as foreign input.
import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { BROWSER_MODULE_PROTOCOL_VERSION } from "../../src/shared/browser_module_protocol.ts";
import { MAX_PAGE_PX, parse_page_box } from "../../src/shared/browser_module_page_box.ts";
import { BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY, BROWSER_MODULE_FROM_MODULE_STORAGE_KEY } from "../../src/shared/config/storage_keys.ts";
import { create_firefox, source_of } from "./fake_firefox.ts";

const FILE = "desertfox-page-box.js";
const PREFIX = "desertfox-browser-module:page-box-";
type Reply = { ok: boolean; error?: string; value?: string };
type Core = { shut_down(): void; share_content_pages(route: unknown): void };
type Principal = { isSystemPrincipal: boolean; isContentPrincipal?: boolean; addonId?: string | null; spec: string; precursorPrincipal?: Principal | null };
type Page = { principal: Principal | null; uri?: string; tab_uri?: string; inner?: number; global_inner?: number; content_window?: unknown; remote?: boolean };

const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
const content = (spec: string, more: Partial<Principal> = {}): Principal => ({ isSystemPrincipal: false, isContentPrincipal: true, addonId: null, spec, ...more });
const SYSTEM: Principal = { isSystemPrincipal: true, addonId: null, spec: "[System Principal]" };

// A page window whose root is 2000 x 3000 px in an 800 x 600 px view.
const ROOT = { scrollWidth: 2000, scrollHeight: 3000, clientWidth: 800, clientHeight: 600 };
const page_window = ({ direction = "ltr", writingMode = "horizontal-tb", root = ROOT as object | null, principal = content("about:robots") } = {}) => ({
  document: { scrollingElement: root, documentElement: root, body: root && {}, nodePrincipal: principal },
  getComputedStyle: () => ({ direction, writingMode }),
});

const REFUSED = {
  gone: "The tab that asked is gone",
  not_now: "The browser module may not act in this window",
  switched: "The tab that asked is no longer selected",
  changing: "The page is still changing",
  changed: "The page changed while it was read",
  protected: "Firefox protects this page",
  sensitive: "DesertFox takes no full-page screenshot of this page",
  no_size: "The page gave no size",
  element: "This browser module reads no element box",
};
const refused = (error: string) => ({ ok: false, error });
const ACCOUNT_HOST = /(?:^|\.)(?:accounts\.firefox\.com|services\.mozilla\.com)$/;

function world({ private_window = false, private_access = false, hosts = true } = {}) {
  const firefox = create_firefox({ extra_files: { [FILE]: source_of(FILE) } });
  firefox.start_extension({ private_access });
  firefox.write_state({ v: BROWSER_MODULE_PROTOCOL_VERSION, enabled: true, keys: [], tabs: {} });
  const window = firefox.make_window({ private_window });
  const a = window.add_tab();
  const b = window.add_tab();
  window.load();
  for (const tab of [a.tab, b.tab]) Object.assign(tab, { closing: false, ownerGlobal: { closed: false } });
  const services = firefox.Services as Record<string, unknown>;
  const wm = services.wm as { getEnumerator(type: string | null): unknown[] };
  services.wm = { getEnumerator: (type: string | null) => (type === "navigator:browser" ? [window.win] : wm.getEnumerator(type)) };
  window.select(a.tab);
  const core = services.desertfox_browser_module as Core;
  if (hosts) core.share_content_pages({ labels: () => undefined, refuses: () => false, excluded_host: (host: string) => ACCOUNT_HOST.test(host) });
  const tracker = (window.win as unknown as { ChromeUtils: { importESModule(url: string): { ExtensionParent: { apiManager: { global: { tabTracker: { getId(tab: unknown): number } } } } } } }).ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs").ExtensionParent.apiManager.global.tabTracker;
  const ids = { a: tracker.getId(a.tab), b: tracker.getId(b.tab) };
  const show = (tab: { browser: unknown }, { principal, uri = principal?.spec ?? "", tab_uri = uri, inner = 10, global_inner = inner, content_window = null, remote = true }: Page) =>
    Object.assign(tab.browser as object, { currentURI: { spec: tab_uri, scheme: tab_uri.split(":")[0] }, contentWindow: content_window, isRemoteBrowser: remote, innerWindowID: inner, browsingContext: { currentWindowGlobal: { documentPrincipal: principal, documentURI: { spec: uri }, innerWindowId: global_inner } } });
  const show_parent = (tab: { browser: unknown }, content_window: unknown = page_window(), principal = content("about:robots")) => show(tab, { principal, remote: false, content_window });
  const show_web = (tab: { browser: unknown }, spec = "https://addons.mozilla.org/", inner = 10) => show(tab, { principal: content(spec), inner });
  let next_id = 0;
  const turns = async () => {
    for (let turn = 0; turn < 5; turn++) await new Promise((resolve) => setImmediate(resolve));
  };
  function ask_later(args: Record<string, unknown>) {
    const id = `r${next_id++}`;
    firefox.extension_writes(BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY, [{ v: 1, id, kind: "page_box.read", args, sent_at: Date.now() }]);
    const reply = async (): Promise<Reply> => {
      await turns();
      const found = ((firefox.read_holder(BROWSER_MODULE_FROM_MODULE_STORAGE_KEY) ?? []) as (Reply & { reply_to: string })[]).find((each) => each.reply_to === id);
      assert.ok(found, "no reply");
      const { ok, error, value } = plain(found) as Reply;
      return { ok, ...(error === undefined ? {} : { error }), ...(value === undefined ? {} : { value }) };
    };
    return { turns, reply };
  }
  const ask = (args: Record<string, unknown>) => ask_later(args).reply();
  const requests = () => (firefox.sent_to_frames as { browser: unknown; name: string; data: { req: number; inner: number } }[]).filter((each) => each.name === PREFIX + "read");
  const answer = (from: unknown, data: unknown) => firefox.emit_message(PREFIX + "rect", from, data);
  // Asks about the remote page of tab a, and lets `during` run while the frame script has not answered. With no reply from `during` the read ends at its timer.
  async function read_while(during: (req: number) => void): Promise<Reply> {
    const asked = ask_later({ tab_id: ids.a });
    await asked.turns();
    during(requests().at(-1)!.data.req);
    await asked.turns();
    firefox.run_timers();
    return asked.reply();
  }
  return { firefox, core, window, a, b, ids, ask, ask_later, read_while, show, show_parent, show_web, requests, answer };
}

test("a parent-process page with a content principal gives its size, with no message to a frame", async () => {
  const { a, ids, ask, show_parent, requests } = world();
  show_parent(a);
  const reply = await ask({ tab_id: ids.a });
  assert.deepEqual(reply, { ok: true, value: "[0,0,2000,3000]" });
  assert.deepEqual(parse_page_box(reply.value), { x: 0, y: 0, width: 2000, height: 3000 });
  assert.equal(requests().length, 0);
});

test("a page in a content process is read through the frame script", async () => {
  const { a, read_while, show_web, requests, answer } = world();
  const browser = show_web(a);
  assert.deepEqual(await read_while((req) => answer(browser, { req, inner: 10, rect: [0, 0, 1366, 9000.456] })), { ok: true, value: "[0,0,1366,9000.46]" });
  assert.equal(requests()[0]!.browser, browser);
  assert.equal(requests()[0]!.data.inner, 10);
});

test("the rect starts at the corner the page overflows away from, in the parent and in the frame script, as get_page_rect has it", async () => {
  for (const [writingMode, direction, x, y] of [
    ["horizontal-tb", "ltr", 0, 0],
    ["horizontal-tb", "rtl", -1200, 0],
    ["vertical-rl", "ltr", -1200, 0],
    ["vertical-rl", "rtl", -1200, -2400],
    ["vertical-lr", "ltr", 0, 0],
    ["vertical-lr", "rtl", 0, -2400],
    ["sideways-rl", "ltr", -1200, 0],
    ["sideways-rl", "rtl", -1200, -2400],
    ["sideways-lr", "ltr", 0, -2400],
    ["sideways-lr", "rtl", 0, 0],
  ] as const) {
    const { firefox, a, ids, ask, show_parent } = world();
    const win = page_window({ direction, writingMode });
    show_parent(a, win);
    assert.equal((await ask({ tab_id: ids.a })).value, JSON.stringify([x, y, 2000, 3000]), `${writingMode} ${direction}`);
    const child = frame_child(firefox, win);
    child.send({ req: 1, inner: 77 });
    assert.deepEqual(plain(child.sent), [{ name: PREFIX + "rect", data: { req: 1, inner: 77, rect: [x, y, 2000, 3000] } }], `${writingMode} ${direction}`);
  }
});

test("a request for an element box is refused, so no whole page goes out in its place", async () => {
  const { a, ids, ask, show_parent } = world();
  show_parent(a);
  for (const args of [{ session: 1, id: 2 }, { session: 1 }, { id: 2 }, { session: 0, id: 0 }]) assert.deepEqual(await ask({ tab_id: ids.a, ...args }), refused(REFUSED.element));
});

test("a tab that is gone, not selected or in a private window the module may not act in is not read", async () => {
  const { a, b, ids, ask, show_parent, show_web, requests } = world();
  show_web(a);
  show_parent(b);
  assert.deepEqual(await ask({ tab_id: ids.b }), refused(REFUSED.switched));
  assert.deepEqual(await ask({ tab_id: 99999 }), refused(REFUSED.gone));
  const hidden = world({ private_window: true });
  for (const show of [hidden.show_parent, hidden.show_web]) {
    show(hidden.a);
    assert.deepEqual(await hidden.ask({ tab_id: hidden.ids.a }), refused(REFUSED.not_now));
  }
  assert.equal(requests().length + hidden.requests().length, 0);
  const allowed = world({ private_window: true, private_access: true });
  allowed.show_parent(allowed.a);
  assert.equal((await allowed.ask({ tab_id: allowed.ids.a })).ok, true);
});

test("a page with the system principal, an add-on's or none is not read, in either process", async () => {
  const { a, ids, ask, show, show_parent, requests } = world();
  const addon = content("moz-extension://1234/page.html", { addonId: "other@addon.test" });
  for (const principal of [SYSTEM, addon, null]) {
    for (const remote of [true, false]) {
      show(a, { principal, uri: "about:config", remote, content_window: remote ? null : page_window() });
      assert.deepEqual(await ask({ tab_id: ids.a }), refused(REFUSED.protected));
    }
  }
  // The document in the tab decides too, not only what the tab says of it.
  show_parent(a, page_window({ principal: SYSTEM }));
  assert.deepEqual(await ask({ tab_id: ids.a }), refused(REFUSED.no_size));
  assert.equal(requests().length, 0);
});

test("the saved logins and the account hosts are not read, by any address the document goes by", async () => {
  const { a, ids, ask, show, requests } = world();
  const account = "https://accounts.firefox.com/settings";
  const sandboxed: Principal = { isSystemPrincipal: false, addonId: null, spec: "moz-nullprincipal:{1}", precursorPrincipal: content(account) };
  const pages: Page[] = [
    { principal: content("about:logins") },
    { principal: content("about:logins"), uri: "about:logins?filter=a#b" },
    { principal: content("about:logins"), uri: "ABOUT:LOGINS" },
    { principal: content("about:loginsimportreport") },
    { principal: content(account) },
    { principal: content("http://accounts.firefox.com:8080/") },
    { principal: content("https://user:pw@accounts.firefox.com./") },
    { principal: content("https://oauth.accounts.firefox.com/") },
    { principal: content("https://sync.services.mozilla.com/") },
    { principal: content(`view-source:${account}`) },
    { principal: content(`blob:${account}`) },
    { principal: content("resource://pdf.js/web/viewer.html"), uri: account },
    { principal: content("about:neterror?e=x"), uri: "about:neterror?e=x", tab_uri: account },
    { principal: sandboxed, uri: "about:blank" },
  ];
  for (const page of pages) {
    show(a, page);
    assert.deepEqual(await ask({ tab_id: ids.a }), refused(REFUSED.sensitive), `${page.uri ?? page.principal!.spec}`);
  }
  show(a, { principal: content("about:logins"), remote: false, content_window: page_window() });
  assert.deepEqual(await ask({ tab_id: ids.a }), refused(REFUSED.sensitive));
  assert.equal(requests().length, 0);
});

test("a host that only looks like an account host is read, and with no host list no web page is", async () => {
  const { a, read_while, show_web, answer } = world();
  for (const spec of ["https://accounts.firefox.com.evil.test/", "https://evil.test/accounts.firefox.com", "https://myaccounts.firefox.com/"]) {
    const browser = show_web(a, spec);
    assert.equal((await read_while((req) => answer(browser, { req, inner: 10, rect: [0, 0, 5, 5] }))).ok, true, spec);
  }
  const bare = world({ hosts: false });
  bare.show_web(bare.a);
  assert.deepEqual(await bare.ask({ tab_id: bare.ids.a }), refused(REFUSED.sensitive));
  bare.show_parent(bare.a);
  assert.equal((await bare.ask({ tab_id: bare.ids.a })).ok, true);
});

test("a tab whose shown document is not the one its principal belongs to is not read", async () => {
  const { a, ids, ask, show } = world();
  show(a, { principal: content("https://addons.mozilla.org/"), inner: 11, global_inner: 10 });
  assert.deepEqual(await ask({ tab_id: ids.a }), refused(REFUSED.changing));
});

test("a size that is no place on a page is refused", async () => {
  const { a, ids, ask, show_web, show_parent, read_while, answer } = world();
  const browser = show_web(a);
  for (const rect of [
    undefined, null, "0,0,5,5", {}, [], [0, 0, 5], [0, 0, 5, 5, 5], [0, 0, "5", 5], [0, 0, NaN, 5], [0, 0, Infinity, 5], [0, -Infinity, 5, 5], [0, 0, 0, 5], [0, 0, 5, -5], [0, 0, 0.001, 5],
    [0, 0, MAX_PAGE_PX + 1, 5], [-MAX_PAGE_PX - 1, 0, 5, 5], [, , 5, 5], { length: 4, 0: 0, 1: 0, 2: 5, 3: 5 }, Array(100000).fill(1),
  ]) assert.deepEqual(await read_while((req) => answer(browser, { req, inner: 10, rect })), refused(REFUSED.no_size), JSON.stringify(rect)?.slice(0, 40));
  for (const root of [{ ...ROOT, scrollHeight: 0 }, { ...ROOT, scrollWidth: NaN }, { ...ROOT, scrollHeight: MAX_PAGE_PX * 2 }, null]) {
    show_parent(a, page_window({ root }));
    assert.deepEqual(await ask({ tab_id: ids.a }), refused(REFUSED.no_size));
  }
});

test("a reply from another tab, for another document, for another request or that is no table is dropped", async () => {
  const { a, b, read_while, show_web, answer } = world();
  const browser = show_web(a);
  const other = show_web(b);
  const rect = [0, 0, 5, 5];
  for (const make of [
    (req: number) => [other, { req, inner: 10, rect }],
    (req: number) => [browser, { req, inner: 11, rect }],
    (req: number) => [browser, { req: req + 1, inner: 10, rect }],
    (req: number) => [browser, { req: String(req), inner: 10, rect }],
    () => [browser, rect],
    () => [browser, null],
  ]) assert.deepEqual(await read_while((req) => answer(...(make(req) as [unknown, unknown]))), refused(REFUSED.no_size));
});

test("the first reply counts, and one after the timer changes nothing", async () => {
  const { firefox, a, ids, ask_later, read_while, show_web, requests, answer } = world();
  const browser = show_web(a);
  const first = await read_while((req) => {
    answer(browser, { req, inner: 10, rect: [0, 0, 5, 5] });
    answer(browser, { req, inner: 10, rect: [0, 0, 9, 9] });
  });
  assert.equal(first.value, "[0,0,5,5]");
  const asked = ask_later({ tab_id: ids.a });
  await asked.turns();
  firefox.run_timers();
  assert.deepEqual(await asked.reply(), refused(REFUSED.no_size));
  answer(browser, { req: requests().at(-1)!.data.req, inner: 10, rect: [0, 0, 5, 5] });
  assert.deepEqual(await asked.reply(), refused(REFUSED.no_size));
});

test("a page that leaves while the frame script answers gives nothing, the one that takes its place is judged anew", async () => {
  for (const [what, next, error] of [
    ["a reload", { principal: content("https://addons.mozilla.org/"), inner: 11 }, REFUSED.changed],
    ["a system page", { principal: SYSTEM, inner: 11, uri: "about:config", remote: false, content_window: page_window() }, REFUSED.protected],
    ["the saved logins", { principal: content("about:logins"), inner: 11 }, REFUSED.sensitive],
    ["an account page", { principal: content("https://accounts.firefox.com/"), inner: 11 }, REFUSED.sensitive],
  ] as [string, Page, string][]) {
    for (const answers_first of [true, false]) {
      const { a, read_while, show, show_web, answer } = world();
      const browser = show_web(a);
      const reply = await read_while((req) => {
        if (answers_first) answer(browser, { req, inner: 10, rect: [0, 0, 5, 5] });
        show(a, next);
        if (!answers_first) answer(browser, { req, inner: 10, rect: [0, 0, 5, 5] });
      });
      assert.deepEqual(reply, refused(error), `${what}, ${answers_first}`);
    }
  }
});

test("a tab switch, a closed tab or the module turned off while the frame script answers gives nothing", async () => {
  const { window, a, b, firefox, read_while, show_web, answer } = world();
  const browser = show_web(a);
  const rect = [0, 0, 5, 5];
  const say = (req: number) => answer(browser, { req, inner: 10, rect });
  assert.deepEqual(await read_while((req) => (window.select(b.tab), say(req))), refused(REFUSED.switched));
  window.select(a.tab);
  assert.deepEqual(await read_while((req) => (firefox.write_state({ v: BROWSER_MODULE_PROTOCOL_VERSION, enabled: false, keys: [], tabs: {} }), say(req))), refused(REFUSED.not_now));
  firefox.write_state({ v: BROWSER_MODULE_PROTOCOL_VERSION, enabled: true, keys: [], tabs: {} });
  assert.deepEqual(await read_while((req) => (Object.assign(a.tab, { closing: true }), say(req))), refused(REFUSED.gone));
});

test("a module that shuts down ends a pending read with no value", async () => {
  const { firefox, core, a, ids, ask_later, show_web } = world();
  show_web(a);
  const asked = ask_later({ tab_id: ids.a });
  await asked.turns();
  core.shut_down();
  await asked.turns();
  const replies = (firefox.read_holder(BROWSER_MODULE_FROM_MODULE_STORAGE_KEY) ?? []) as { value?: string }[];
  assert.ok(replies.every((each) => each.value === undefined));
  assert.equal(firefox.timer_count(), 0);
});

// The frame script in a content process, run from the data: URL the core loads.
function frame_child(firefox: ReturnType<typeof world>["firefox"], win: object, { pref = true } = {}) {
  const url = firefox.frame_scripts.find((each) => decodeURIComponent(each).includes(PREFIX));
  assert.ok(url, "the page box feature loads its frame script");
  const listeners = new Map<string, (message: { data: unknown }) => void>();
  const sent: { name: string; data: Record<string, unknown> }[] = [];
  const context = vm.createContext({
    content: { ...win, windowGlobalChild: { innerWindowId: 77 } },
    Services: { prefs: { getBoolPref: () => pref } },
    addMessageListener: (name: string, listener: (message: { data: unknown }) => void) => listeners.set(name, listener),
    sendAsyncMessage: (name: string, data: Record<string, unknown>) => sent.push({ name, data }),
  });
  vm.runInContext(decodeURIComponent(url.slice(url.indexOf(",") + 1)), context);
  return { sent, send: (data: unknown) => listeners.get(PREFIX + "read")?.({ data }) };
}

test("the frame script answers a request for its own document only, and nothing while the module is off or the page has no root", () => {
  const { firefox } = world();
  const child = frame_child(firefox, page_window());
  for (const data of [undefined, null, {}, { req: 1 }, { req: "1", inner: 77 }, { req: 1, inner: 78 }]) child.send(data);
  const off = frame_child(firefox, page_window(), { pref: false });
  const empty = frame_child(firefox, page_window({ root: null }));
  for (const each of [off, empty]) each.send({ req: 1, inner: 77 });
  assert.deepEqual([child.sent, off.sent, empty.sent].flat(), []);
});
