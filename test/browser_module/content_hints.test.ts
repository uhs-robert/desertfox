// Hints on pages of Firefox's restricted list (browser_module/desertfox-content-hints.js, with the page session of desertfox-chrome-hints.js): the parent and the frame script wired as Firefox wires them, each message a turn later.
// It drives the security rules of the route: the hosts come from the pref and match exactly, both copies of the rule agree, the parent takes only bounded numbers and one checked address from the frame script,
// a control that can change state waits for the user's own Enter and the frame script refuses it without `confirmed: true`, and a page that goes away, swaps process or loses its tab leaves nothing behind.
import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { key_event, source_of } from "./fake_firefox.ts";
import type { FakeEvent } from "./fake_firefox.ts";
import { Node } from "./chrome_dom.ts";
import { box, button, chrome_document, chrome_window, plain, settle, started } from "./chrome_windows.ts";
import type { Firefox } from "./chrome_windows.ts";
import * as protocol from "../../src/shared/browser_module_protocol.ts";

const FILE = "desertfox-content-hints.js";
const LOCKED_FILE = "desertfox-locked-pages.js";
const PREFIX = "desertfox-browser-module:content-hints-";
const ITEM_PREFIX = "desertfox-browser-module:item-";
const ITEM_FILE = "desertfox-item.js";
const RESTRICTED_PREF = "extensions.webextensions.restrictedDomains";
// The pref's default value in Firefox (greprefs.js).
const DEFAULT_HOSTS = "accounts-static.cdn.mozilla.net,accounts.firefox.com,addons.cdn.mozilla.net,addons.mozilla.org,api.accounts.firefox.com,content.cdn.mozilla.net,discovery.addons.mozilla.org,oauth.accounts.firefox.com,profile.accounts.firefox.com,support.mozilla.org,sync.services.mozilla.com";
const PAGE_LAYER = "desertfox-page-hints";
const DWELL_MS = 500;
const SEEN_MS = 300;
// The tab's content area in the window: 80 px down, under the toolbars.
const AREA = box(0, 80, 1200, 700);

type Principal = { isContentPrincipal: boolean; isSystemPrincipal: boolean; addonId: string; asciiHost: string; spec: string; schemeIs(scheme: string): boolean };
const about_principal = (spec: string): Principal => ({ isContentPrincipal: false, isSystemPrincipal: true, addonId: "", asciiHost: "", spec, schemeIs: (name: string) => name === "about" });
const web_principal = (host: string, scheme = "https", patch: Partial<Principal> = {}): Principal => ({ isContentPrincipal: true, isSystemPrincipal: false, addonId: "", asciiHost: host, spec: `${scheme}://${host}/`, schemeIs: (name: string) => name === scheme, ...patch });

type Sent = { name: string; data: Record<string, unknown> };
type Options = { host?: string; scheme?: string; remote_type?: string; principal?: Principal; content_dpr?: number; chrome_dpr?: number; child_remote_type?: string; pref?: string | undefined; about?: string; private_window?: boolean; private_access?: boolean; shared_global?: Record<string, unknown>; parent_tab?: boolean };

// The pointer events the page's window builds.
class PointerLike {
  type: string;
  init: Record<string, unknown>;
  constructor(type: string, init: Record<string, unknown>) {
    this.type = type;
    this.init = init;
  }
}
// An element of the page with a box in the page's own pixels. `dispatched` lists the pointer events it was sent, as `type:detail`.
const el = (local_name: string, left: number, top: number, props: Partial<Node> & Record<string, unknown> = {}, attrs: Record<string, string> = {}) => {
  const node = Object.assign(new Node(local_name, { box: box(left, top) }), { focused: 0, isContentEditable: false, dispatched: [] as string[] }, props);
  Object.assign(node, { dispatchEvent: (event: PointerLike) => (node.dispatched.push(`${event.type}:${event.init.detail ?? 0}`), true) });
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
  return Object.assign(node, { focus: () => void node.focused++ });
};
const link = (href: string, left: number, top: number, attrs: Record<string, string> = {}) => el("a", left, top, { href, pathname: new URL(href).pathname }, { href, ...attrs });

// A mock add-on listing: a link to another page, an install anchor, a rating button, a form with a submit, a search field and a role=button.
function listing() {
  const parts = {
    other: link("https://addons.mozilla.org/en-US/firefox/addon/other/", 20, 20),
    install: link("https://addons.mozilla.org/firefox/downloads/file/1/x.xpi", 200, 20),
    rating: el("button", 400, 20),
    search: el("input", 20, 100, { type: "search" }, { type: "search" }),
    submit: el("button", 300, 100, { type: "submit" }, { type: "submit" }),
    report: el("div", 500, 100, {}, { role: "button" }),
  };
  const form = new Node("form", { box: box(250, 90, 200, 50) });
  form.append(parts.submit);
  return { parts, build: (root: Node) => root.append(parts.other, parts.install, parts.rating, parts.search, form, parts.report) };
}

function restricted_window(firefox: Firefox, options: Options, build: (root: Node) => void) {
  const { host = "addons.mozilla.org", scheme = "https", about, remote_type = about ? "privilegedabout" : "privilegedmozilla", content_dpr = 1, chrome_dpr = 1 } = options;
  const principal = options.principal ?? (about ? about_principal(about) : web_principal(host, scheme));
  const address = about ?? `${scheme}://${host}/`;
  const to_child: Sent[] = [];
  const browser = Object.assign(new Node("browser", { box: AREA }), {
    isRemoteBrowser: true,
    contentPrincipal: principal,
    remoteType: remote_type,
    innerWindowID: 10,
    browsingContext: { currentWindowGlobal: { documentPrincipal: principal, documentURI: { spec: address } } },
    private_browser: options.private_window === true,
    messageManager: { sendAsyncMessage: (name: string, data: Record<string, unknown>) => void to_child.push({ name, data: structuredClone(data) }) },
  });
  const opened: { address: string; options: { inBackground: boolean; triggeringPrincipal: unknown } }[] = [];
  const tabs = {
    selectedTab: { userContextId: 0 } as unknown,
    selectedBrowser: browser as unknown,
    addTab: (address: string, tab_options: (typeof opened)[number]["options"]) => (opened.push({ address, options: tab_options }), { opened: address }),
  };
  const window = chrome_window(firefox, "navigator:browser", (root) => root.append(button("reload-button", 10), browser));
  Object.assign(window.win, { gBrowser: tabs, devicePixelRatio: chrome_dpr, private_window: options.private_window === true });
  const page_root = new Node("html");
  build(page_root);
  const content = { location: { href: about ?? `${scheme}://${host}/addon/one/` }, devicePixelRatio: content_dpr, innerWidth: AREA.width / (content_dpr / chrome_dpr), innerHeight: AREA.height / (content_dpr / chrome_dpr), windowGlobalChild: { innerWindowId: 10 }, MouseEvent: PointerLike, PointerEvent: PointerLike } as Record<string, unknown>;
  const page = chrome_document(page_root, content, address);
  Object.assign(page.document, { nodePrincipal: principal, visibilityState: "visible" });
  page.own();
  content.document = page.document;
  window.own();
  window.focus(browser);
  return { ...window, browser, tabs, opened, page_root, content, page: page.document, to_child };
}

type Chrome = ReturnType<typeof restricted_window>;

// The frame script in the tab, run from the data: URL the core loads. Its messages and the parent's each arrive a turn later, in order.
// The tabs of one process share one global: `shared_global` is that of another tab's child.
function frame_child(firefox: Firefox, chrome: Chrome, { remote_type = "privilegedmozilla", shared_global = undefined as Record<string, unknown> | undefined, parent_tab = false } = {}) {
  const url = firefox.frame_scripts.find((each) => decodeURIComponent(each).includes(PREFIX));
  assert.ok(url, "the content hints feature loads its frame script");
  const message_listeners = new Map<string, ((message: { data: unknown }) => void)[]>();
  const events = new Map<string, Set<(event: unknown) => void>>();
  const timers = new Map<number, () => void>();
  // The repeating timers (the media wake), apart from the one-shot ones so a test that runs every timer once does not tick them.
  const intervals = new Map<number, () => void>();
  let next_timer = 1;
  const sent: Sent[] = [];
  // A test sets this to swap what the frame script says before chrome hears it, as a compromised content process would.
  const tamper = { with: undefined as ((sent: Sent) => Sent | undefined) | undefined };
  const context = shared_global ?? vm.createContext({ TextEncoder, TextDecoder });
  // What a frame script finds in its own tab's scope, over the shared global.
  const tab_scope = {
    // A parent-process tab has no message manager yet while its frame scripts load.
    docShell: { messageManager: parent_tab ? null : ({} as object | null) },
    content: chrome.content,
    Services: { prefs: firefox.Services.prefs, appinfo: { remoteType: remote_type } },
    Components: { interfaces: { nsIImageLoadingContent: { CURRENT_REQUEST: 0 } } },
    ChromeUtils: { importESModule: () => ({ setTimeout: (run: () => void) => (timers.set(next_timer, run), next_timer++), clearTimeout: (id: number) => void timers.delete(id), setInterval: (run: () => void) => (intervals.set(next_timer, run), next_timer++), clearInterval: (id: number) => void intervals.delete(id), ContentDOMReference: { get: (element: Node) => ({ browsingContextId: 7, id: 0.25, element_name: element.localName }) } }) },
    addMessageListener: (name: string, listener: (message: { data: unknown }) => void) => message_listeners.set(name, [...(message_listeners.get(name) ?? []), listener]),
    addEventListener: (type: string, listener: (event: unknown) => void) => events.set(type, (events.get(type) ?? new Set()).add(listener)),
    removeEventListener: (type: string, listener: (event: unknown) => void) => void events.get(type)?.delete(listener),
    sendAsyncMessage: (name: string, data: Record<string, unknown>) => {
      const message = { name, data: structuredClone(data) };
      sent.push(message);
      const delivered = tamper.with ? tamper.with(message) : message;
      if (delivered) setImmediate(() => firefox.emit_message(delivered.name, chrome.browser, delivered.data));
    },
  };
  const run_in_tab = (script_url: string) => void (vm.runInContext(`(function (tab_scope) { with (tab_scope) { ${decodeURIComponent(script_url.slice(script_url.indexOf(",") + 1))} } })`, context) as (scope: unknown) => void)(tab_scope);
  const load = () => run_in_tab(url);
  load();
  // Item mode's frame script shares the tab's global, where it reads this script's page rule.
  const item_url = firefox.frame_scripts.find((each) => decodeURIComponent(each).includes(`"${ITEM_PREFIX}"`));
  if (item_url) run_in_tab(item_url);
  // The parent's messages so far, each delivered a turn later. A message to a tab whose process went away reaches nothing.
  let delivered = 0;
  let alive = true;
  const pump = () => {
    for (; delivered < chrome.to_child.length; delivered++) {
      const message = chrome.to_child[delivered]!;
      if (alive) setImmediate(() => (message_listeners.get(message.name) ?? []).forEach((listener) => listener({ data: structuredClone(message.data) })));
    }
  };
  const fire = (type: string, event: Record<string, unknown> = {}) => [...(events.get(type) ?? [])].forEach((listener) => listener({ type, isTrusted: true, target: chrome.page, ...event }));
  const listening = () => [...events.values()].reduce((sum, set) => sum + set.size, 0);
  // The parent asks the frame script directly, as a parent that skipped its own checks would.
  const ask = (name: string, data: Record<string, unknown>) => (message_listeners.get(PREFIX + name) ?? []).forEach((listener) => listener({ data }));
  // `global` is the frame scripts' shared global. `lend` is what the grab feature's frame script does there: it files its routes under this tab's own message manager.
  const lend = (routes: object) => {
    const shared = context as { desertfox_grab_routes?: WeakMap<object, object> };
    (shared.desertfox_grab_routes ??= new WeakMap()).set(tab_scope.docShell.messageManager as object, routes);
  };
  // What the media feature's frame script does there while its mode runs: it files its routes under this tab's own message manager. `withdraw_media` is the mode's end.
  const lend_media = (routes: object) => {
    const shared = context as { desertfox_media_routes?: WeakMap<object, object> };
    (shared.desertfox_media_routes ??= new WeakMap()).set(tab_scope.docShell.messageManager as object, routes);
  };
  const withdraw_media = () => void (context as { desertfox_media_routes?: WeakMap<object, object> }).desertfox_media_routes?.delete(tab_scope.docShell.messageManager as object);
  return { docShell: tab_scope.docShell, sent, tamper, fire, listening, ask, pump, timers, intervals, lend, lend_media, withdraw_media, load_again: load, global: context as Record<string, unknown>, kill: () => void (alive = false), received: () => chrome.to_child };
}

function start_on(options: Options = {}, build = listing().build, { state_hints = true, files = [] as string[], more_state = {} as Record<string, unknown> } = {}) {
  let chrome!: Chrome;
  const run = started(
    (firefox) => {
      firefox.set_named_pref(RESTRICTED_PREF, options.pref === undefined && !("pref" in options) ? DEFAULT_HOSTS : options.pref);
      chrome = restricted_window(firefox, options, build);
      return chrome;
    },
    { state: { v: 1, enabled: true, keys: [], tabs: {}, ...(state_hints && { page_hints: true }), ...more_state }, files: [FILE, ...files] },
  );
  run.firefox.extension!.privateBrowsingAllowed = options.private_access === true;
  const copied: string[] = [];
  const flags: string[] = [];
  run.firefox.Components.classes["@mozilla.org/widget/clipboardhelper;1"] = { getService: () => ({ copyString: (text: string, _context: unknown, sensitivity: string) => (flags.push(sensitivity), copied.push(text)) }) };
  Object.assign(run.firefox.Services.scriptSecurityManager as object, { createNullPrincipal: (attrs: unknown) => ({ null_principal: attrs }) });
  Object.assign(run.firefox.Services, {
    io: {
      newURI(text: string) {
        const parsed = new URL(text);
        return { spec: parsed.href, schemeIs: (scheme: string) => parsed.protocol === `${scheme}:` };
      },
    },
  });
  const child = frame_child(run.firefox, chrome, { remote_type: options.child_remote_type ?? options.remote_type ?? (options.about ? "privilegedabout" : "privilegedmozilla"), ...(options.shared_global && { shared_global: options.shared_global }), parent_tab: options.parent_tab === true });
  const core = run.firefox.Services.desertfox_browser_module as {
    page_hints(): { handles(browser: unknown): boolean; start(args: unknown): boolean };
    content_pages(): { labels(browser: unknown): string | undefined; refuses(browser: unknown): boolean };
    locked_page_rule(): { hint_notice(browser: unknown, win: unknown): unknown };
  };
  // Lets every message in flight land, both ways.
  const flush = async () => {
    for (let turn = 0; turn < 8; turn++) {
      child.pump();
      await settle();
    }
  };
  const hint_key = (keys = "f", event: FakeEvent = key_event("f")) => core.page_hints().start({ window: chrome.win, browser: chrome.browser, event, keys, count: 0 });
  const wants = () => run.pushes("page_hints.want");
  const collect = async (session: number, action = "follow", start = wants().at(-1)?.start as number, more: Record<string, unknown> = {}) => {
    const id = run.send("page_hints.collect", { session, start, action, colors: "", ...more });
    await flush();
    return run.reply(id);
  };
  const rows = (session: number) => run.pushes("chrome_hints.targets").filter((args) => args.session === session).flatMap((args) => JSON.parse(args.targets as string) as number[][]);
  // The id of the label at the element's place in the window, at a content scale of 1.
  const id_of = (session: number, element: Node) => rows(session).find(([, left, top]) => left === Math.round(element.box.left) && top === Math.round(element.box.top) + AREA.top)?.[0];
  const label_all = async (session: number) => {
    const labelled = rows(session).map(([id], index) => [id!, String.fromCharCode(97 + index)] as [number, string]);
    await run.draw(session, labelled);
    chrome.clock.now += SEEN_MS;
    return new Map(labelled);
  };
  const pick = async (session: number, id: number, more: Record<string, unknown> = {}) => {
    const request = run.send("chrome_hints.pick", { session, id, ...more });
    await flush();
    return run.reply(request);
  };
  const page_layers = () => chrome.root.children.filter((child_node) => child_node.className === PAGE_LAYER);
  const marked = () => page_layers().some((host) => host.shadow!.descendants().some((node) => node.className === "desertfox-confirm"));
  const label_nodes = () => page_layers().flatMap((host) => host.shadow!.descendants().filter((node) => node.className === "desertfox-hint"));
  const child_picks = () => child.received().filter((message) => message.name === `${PREFIX}pick`).map((message) => message.data);
  return { ...run, chrome, child, core, copied, flags, flush, hint_key, wants, collect, rows, id_of, label_all, pick, page_layers, marked, label_nodes, child_picks };
}

type Run = ReturnType<typeof start_on>;

// A session of `action`, labelled, and a pick that types the label of `element` first.
async function labelled(run: Run, session: number, action = "follow", more: Record<string, unknown> = {}) {
  assert.equal(run.hint_key(), true);
  assert.equal((await run.collect(session, action, undefined, more))?.ok, true);
  const labels = await run.label_all(session);
  const pick = async (element: Node, typed = true) => {
    const id = run.id_of(session, element);
    assert.ok(id, `no label on ${element.localName}`);
    if (typed) run.chrome.press(labels.get(id)!);
    return run.pick(session, id);
  };
  return { labels, pick };
}

test("the hosts come from the pref and match exactly, http and https, in a web process; the account and Sync hosts are refused, and a pref change counts at once", () => {
  const kind = (options: Options) => {
    const run = start_on(options);
    return { labels: run.core.content_pages().labels(run.chrome.browser), refuses: run.core.content_pages().refuses(run.chrome.browser), handles: run.core.page_hints().handles(run.chrome.browser) };
  };
  for (const host of ["addons.mozilla.org", "support.mozilla.org", "discovery.addons.mozilla.org", "addons.cdn.mozilla.net"]) {
    for (const scheme of ["https", "http"]) assert.deepEqual(kind({ host, scheme }), { labels: "restricted", refuses: false, handles: true }, `${scheme}://${host}`);
  }
  assert.equal(kind({ host: "ADDONS.mozilla.org" }).labels, "restricted", "the host is not matched without case");
  assert.equal(kind({ pref: " Addons.Mozilla.Org , ,support.mozilla.org" }).labels, "restricted", "spaces and case in the pref broke the match");
  for (const host of ["evil-addons.mozilla.org", "addons.mozilla.org.evil.com", "addons.mozilla.org.", "mozilla.org", "a.addons.mozilla.org", "example.com"]) assert.deepEqual(kind({ host }), { labels: undefined, refuses: false, handles: false }, host);
  for (const host of ["accounts.firefox.com", "api.accounts.firefox.com", "oauth.accounts.firefox.com", "profile.accounts.firefox.com", "sync.services.mozilla.com"]) assert.deepEqual(kind({ host }), { labels: undefined, refuses: true, handles: false }, host);
  // A subdomain of an excluded domain that policy added stays out too.
  assert.equal(kind({ host: "new.accounts.firefox.com", pref: "new.accounts.firefox.com" }).refuses, true);
  for (const options of [{ pref: "" }, { pref: undefined }, { scheme: "ftp" }, { scheme: "moz-extension" }, { remote_type: "privilegedabout" }, { remote_type: "extension" }, { remote_type: "file" }, { principal: web_principal("addons.mozilla.org", "https", { isContentPrincipal: false, isSystemPrincipal: true }) }, { principal: web_principal("addons.mozilla.org", "https", { addonId: "x@y" }) }] as Options[]) {
    assert.equal(kind(options).labels, undefined, JSON.stringify(options));
  }
  for (const remote_type of ["web", "webIsolated=https://mozilla.org", "webCOOP+COEP=https://mozilla.org"]) assert.equal(kind({ remote_type }).labels, "restricted", remote_type);
  const run = start_on();
  run.firefox.set_named_pref(RESTRICTED_PREF, "support.mozilla.org");
  assert.equal(run.core.content_pages().labels(run.chrome.browser), undefined, "a pref change did not count");
  run.chrome.browser.isRemoteBrowser = false;
  run.firefox.set_named_pref(RESTRICTED_PREF, DEFAULT_HOSTS);
  assert.equal(run.core.content_pages().labels(run.chrome.browser), undefined, "a page in the parent process took the content route");
});

test("the frame script's copy of the rule agrees with the parent's on every case", async () => {
  const cases: Options[] = [
    {},
    { scheme: "http" },
    { host: "ADDONS.mozilla.org" },
    { host: "evil-addons.mozilla.org" },
    { host: "addons.mozilla.org." },
    { host: "accounts.firefox.com" },
    { host: "sync.services.mozilla.com" },
    { host: "new.accounts.firefox.com", pref: "new.accounts.firefox.com" },
    { pref: "" },
    { pref: " Addons.Mozilla.Org " },
    { scheme: "ftp" },
    { remote_type: "privilegedabout" },
    { remote_type: "web" },
    { principal: web_principal("addons.mozilla.org", "https", { addonId: "x@y" }) },
  ];
  for (const options of cases) {
    const run = start_on(options);
    const parent = run.core.content_pages().labels(run.chrome.browser) !== undefined;
    run.child.ask("collect", { req: 1, inner: 10, kind: "restricted", action: "follow" });
    const answer = run.child.sent.find((message) => message.name === `${PREFIX}targets`)!.data;
    assert.equal(answer.error !== "not_here", parent, `the copies disagree on ${JSON.stringify(options)}: ${JSON.stringify(answer)}`);
  }
});

test("no code of the module writes the restricted pref", () => {
  for (const name of [FILE, "desertfox-chrome-hints.js", LOCKED_FILE, "desertfox-browser.js"]) {
    const source = source_of(name);
    assert.doesNotMatch(source, /\b(?:set|clear)\w*Pref\(\s*RESTRICTED_PREF|restrictedDomains["'`]\s*,\s*["'`]|(?:set|clear|lock)\w*Pref\([^)]*restrictedDomains/, name);
  }
  assert.doesNotMatch(source_of(FILE), /\.(?:set|clear|lock)\w*Pref\(/, "the content hints file calls a pref setter");
});

test("f labels the page in the window's own layer, at the boxes the frame script sent scaled by the page's zoom and placed in the tab's content area", async () => {
  const { parts, build } = listing();
  const run = start_on({ content_dpr: 1.5, chrome_dpr: 1.25 }, build);
  assert.equal(run.hint_key(), true);
  assert.equal(run.held(), "chrome_hints");
  assert.deepEqual(await run.collect(5), { v: 1, reply_to: "r0", ok: true });
  const scale = 1.5 / 1.25;
  const expected = Object.values(parts).map((part) => [Math.round(part.box.left * scale), Math.round(AREA.top + part.box.top * scale)]);
  assert.deepEqual(run.rows(5).map(([, left, top]) => [left, top]).sort(), expected.sort());
  assert.equal(run.label_nodes().length, 0, "labels showed before the draw");
  await run.label_all(5);
  assert.equal(run.label_nodes().length, Object.keys(parts).length);
  assert.equal(run.page_layers().length, 1);
  assert.equal(run.chrome.page_root.descendants().some((node) => node.className.includes("desertfox")), false, "a label went into the page's DOM");
  const collect = run.child.received().find((message) => message.name === `${PREFIX}collect`)!.data;
  assert.deepEqual(Object.keys(collect).sort(), ["action", "inner", "kind", "req"]);
  // The extension sees ids and boxes, no text and no address.
  for (const args of run.pushes("chrome_hints.targets")) assert.doesNotMatch(String(args.targets), /http|mozilla|[a-z]{3}/);
});

test("a plain link and a field act at once on the user's spelled label; a message alone or another label's keys click nothing", async () => {
  const { parts, build } = listing();
  const run = start_on({}, build);
  const { pick } = await labelled(run, 5);
  assert.equal((await pick(parts.other, false))?.error, "The keys typed do not name this hint");
  assert.equal(parts.other.clicks, 0);
  assert.equal(run.child_picks().length, 0, "an unspelled pick reached the frame script");

  const again = start_on({}, listing().build);
  const second = await labelled(again, 6);
  const other = again.chrome.page_root.children[0]!;
  assert.equal((await second.pick(other))?.ok, true);
  assert.equal(other.clicks, 1);
  assert.deepEqual(again.child_picks().map(({ confirmed }) => confirmed), [false]);
  assert.equal(again.held(), undefined);
  assert.equal(again.page_layers().length, 0);

  const field_run = start_on({}, listing().build);
  const third = await labelled(field_run, 7);
  const search = field_run.chrome.page_root.children[3]! as Node & { focused: number };
  assert.equal((await third.pick(search))?.ok, true);
  assert.equal(search.focused, 1);
  assert.equal(search.clicks, 0);
});

test("an install link, a button, a form's submit and a role=button only mark; a key a script made, an early Enter, Shift+Enter and a repeat do nothing; the user's Enter clicks once", async () => {
  for (const index of [1, 2, 4, 5]) {
    const run = start_on({}, listing().build);
    const { pick } = await labelled(run, 5);
    const target = [...run.chrome.page_root.descendants()].filter((node) => node.localName !== "form")[index]!;
    assert.equal((await pick(target))?.ok, true);
    assert.equal(target.clicks, 0, `${target.localName} acted with no Enter`);
    assert.ok(run.marked(), `no mark on ${target.localName}`);
    assert.equal(run.child_picks().length, 0, "the mark asked the frame script before Enter");
    assert.equal(run.held(), "chrome_hints");
    run.chrome.press("Enter", { isTrusted: false });
    run.chrome.press("Enter");
    await run.flush();
    assert.equal(target.clicks, 0, "an Enter inside the dwell clicked");
    assert.equal(run.marked(), false, "an early Enter left the mark");
    // Each refusal below needs a fresh mark.
    for (const patch of [{ shiftKey: true }, { repeat: true }, {}] as Partial<FakeEvent>[]) {
      const each = start_on({}, listing().build);
      const marking = await labelled(each, 6);
      const each_target = [...each.chrome.page_root.descendants()].filter((node) => node.localName !== "form")[index]!;
      await marking.pick(each_target);
      each.chrome.clock.now += DWELL_MS;
      const event = each.chrome.press("Enter", patch);
      assert.ok(event.prevented, "the page saw the Enter");
      await each.flush();
      const confirmed = Object.keys(patch).length === 0;
      assert.equal(each_target.clicks, confirmed ? 1 : 0, `Enter ${JSON.stringify(patch)}`);
      assert.deepEqual(each.child_picks().map(({ confirmed: sent }) => sent), confirmed ? [true] : []);
      // A held key's repeat leaves the mark waiting for a fresh Enter.
      assert.equal(each.held(), patch.repeat ? "chrome_hints" : undefined);
    }
  }
});

test("chrome_hints.pick from the extension never confirms: a second pick of a marked grant finds nothing, and the frame script refuses a grant sent without confirmed", async () => {
  const { parts, build } = listing();
  const run = start_on({}, build);
  const { pick } = await labelled(run, 5);
  await pick(parts.install);
  assert.ok(run.marked());
  assert.equal((await run.pick(5, run.id_of(5, parts.install)!))?.error, "The hints have ended");
  assert.equal(parts.install.clicks, 0);
  assert.equal(run.child_picks().length, 0);

  // A parent that skipped its gate: the frame script itself refuses.
  const direct = start_on({}, listing().build);
  direct.child.ask("collect", { req: 3, inner: 10, kind: "restricted", action: "follow" });
  const rows = (direct.child.sent.at(-1)!.data.rows as number[][]);
  const install_row = rows.find((row) => row[1] === 200 && row[2] === 20)!;
  assert.equal(install_row[5]! & 1, 1, "the install link does not wait for Enter");
  direct.child.ask("pick", { req: 4, inner: 10, session: 3, id: install_row[0], confirmed: false });
  assert.deepEqual(direct.child.sent.at(-1)!.data, { req: 4, inner: 10, ok: false, error: "needs_enter" });
  assert.equal(direct.chrome.page_root.children[1]!.clicks, 0);
});

test("a login form refuses the session with the notice text, and the frame script answers nothing it was not asked", async () => {
  const run = start_on({}, (root) => root.append(link("https://addons.mozilla.org/a", 20, 20), el("input", 20, 100, { type: "password" }, { type: "password" })));
  assert.equal(run.child.sent.length, 0, "the frame script spoke before it was asked");
  assert.equal(run.child.listening(), 0, "the frame script listens to the page before a session");
  run.hint_key();
  assert.equal((await run.collect(5))?.error, "Hints do not run on this page");
  assert.equal(run.held(), undefined);
  assert.equal(run.page_layers().length, 0);
});

test("the frame script in a page that is not on the list answers not_here and keeps nothing, even when the parent asks", async () => {
  const run = start_on({ host: "example.com" });
  assert.equal(run.hint_key(), false, "a page off the list started hints");
  run.child.ask("collect", { req: 1, inner: 10, kind: "restricted", action: "follow" });
  assert.equal(run.child.sent.at(-1)!.data.error, "not_here");
  assert.equal(run.child.listening(), 0);
  run.child.ask("collect", { req: 2, inner: 10, kind: "start", action: "follow" });
  assert.equal(run.child.sent.at(-1)!.data.error, "not_here", "a kind the frame script has no row for opened a session");
  run.child.ask("pick", { req: 3, inner: 10, session: 1, id: 1, confirmed: true });
  assert.equal(run.child.sent.at(-1)!.data.error, "gone");
});

// A reply the parent hears in place of the frame script's own.
async function tampered(change: (data: Record<string, unknown>) => Record<string, unknown> | undefined, options: Options = {}, more_state: Record<string, unknown> = {}) {
  const run = start_on(options, listing().build, { more_state });
  run.child.tamper.with = (message) => {
    if (message.name !== `${PREFIX}targets`) return message;
    const data = change(message.data);
    return data && { name: message.name, data };
  };
  run.hint_key();
  const promise = run.collect(5);
  const result = await promise;
  return { run, result };
}

test("the parent drops a reply from another browser, for another document or request, too big, or with any bad row, and a reply that never comes ends the start", async () => {
  const bad_rows: [string, (rows: number[][]) => unknown][] = [
    ["over 400 rows", (rows) => Array.from({ length: 401 }, (_, index) => [index + 1, 10, 10, 20, 20, 0]).concat(rows)],
    ["NaN", (rows) => [[...rows[0]!.slice(0, 1), NaN, ...rows[0]!.slice(2)]]],
    ["a negative side", (rows) => [[rows[0]![0]!, 10, 10, -20, 20, 0]]],
    ["a tiny side", (rows) => [[rows[0]![0]!, 10, 10, 2, 20, 0]]],
    ["a side over the viewport", (rows) => [[rows[0]![0]!, 0, 0, 5000, 20, 0]]],
    ["a flag of 8", (rows) => [[rows[0]![0]!, 10, 10, 20, 20, 8]]],
    ["a repeated id", (rows) => [rows[0]!, [rows[0]![0]!, 50, 50, 20, 20, 0]]],
    ["a short row", (rows) => [[rows[0]![0]!, 10, 10, 20, 20]]],
    ["a text in a row", (rows) => [[rows[0]![0]!, "10", 10, 20, 20, 0]]],
  ];
  for (const [what, change] of bad_rows) {
    const { run, result } = await tampered((data) => ({ ...data, rows: change(data.rows as number[][]) }));
    assert.equal(result?.error, "The page changed", what);
    assert.equal(run.page_layers().length, 0, what);
    assert.equal(run.held(), undefined, what);
  }
  for (const dpr of [0, -1, 1e9, NaN, "2"]) {
    const { result } = await tampered((data) => ({ ...data, dpr }));
    assert.equal(result?.error, "The page changed", `dpr ${dpr}`);
  }
  const big = await tampered((data) => ({ ...data, padding: "x".repeat(70000) }));
  assert.equal(big.result?.error, "The page changed", "an oversized reply counted");
  const child_error = await tampered((data) => ({ req: data.req, inner: data.inner, error: "<b>the page says</b>" }));
  assert.equal(child_error.result?.error, "The page changed", "an error text of the page's own reached the user");
  for (const [what, change] of [
    ["another request", (data: Record<string, unknown>) => ({ ...data, req: (data.req as number) + 1 })],
    ["another document", (data: Record<string, unknown>) => ({ ...data, inner: 11 })],
  ] as const) {
    const run = start_on();
    run.child.tamper.with = (message) => (message.name === `${PREFIX}targets` ? { name: message.name, data: change(message.data) } : message);
    run.hint_key();
    const id = run.send("page_hints.collect", { session: 5, start: run.wants().at(-1)!.start, action: "follow", colors: "" });
    await run.flush();
    assert.equal(run.reply(id), undefined, `${what} answered the collect`);
    run.firefox.run_timers();
    await run.flush();
    assert.equal(run.reply(id)?.error, "The page changed", what);
    assert.equal(run.held(), undefined, `${what} left the keys held`);
  }
  // Another tab's frame script answers for this one.
  const run = start_on();
  run.child.tamper.with = (message) => {
    if (message.name === `${PREFIX}targets`) setImmediate(() => run.firefox.emit_message(message.name, { innerWindowID: 10 }, message.data));
    return message.name === `${PREFIX}targets` ? undefined : message;
  };
  run.hint_key();
  const id = run.send("page_hints.collect", { session: 5, start: run.wants().at(-1)!.start, action: "follow", colors: "" });
  await run.flush();
  assert.equal(run.reply(id), undefined, "another browser's reply counted");
});

test("every box is clipped to the tab's content area, and a box whose center falls outside it is left out", async () => {
  const { run, result } = await tampered((data) => ({ ...data, rows: [[1, -30, -10, 60, 30, 0], [2, 1160, 690, 60, 20, 0], [3, 10, -40, 20, 30, 0], [4, 100, 100, 40, 20, 0]] }));
  assert.equal(result?.ok, true);
  const rows = run.rows(5).map(([, left, top, width, height]) => [left, top, width, height]);
  assert.deepEqual(rows, [[0, 80, 30, 20], [1160, 770, 40, 10], [100, 180, 40, 20]]);
  await run.label_all(5);
  for (const node of run.label_nodes()) {
    assert.ok(Number.parseInt(node.style.top!) >= AREA.top, `a label sits over the toolbars: ${node.style.top}`);
  }
});

test("a link action takes only a checked web address from the frame script, and opens it with a null principal", async () => {
  const addresses: [string, string | undefined][] = [
    ["https://addons.mozilla.org/x", "https://addons.mozilla.org/x"],
    ["javascript:alert(1)", undefined],
    ["data:text/html,x", undefined],
    ["about:config", undefined],
    ["chrome://browser/content/browser.xhtml", undefined],
    ["file:///etc/passwd", undefined],
    [`https://a.test/${"x".repeat(5000)}`, undefined],
    ["https://a.test/\u0001x", undefined],
    ["https://a.test/ x", undefined],
  ];
  for (const [href, opened] of addresses) {
    const { parts, build } = listing();
    const run = start_on({}, build);
    run.child.tamper.with = (message) => (message.name === `${PREFIX}picked` && message.data.ok === true ? { name: message.name, data: { ...message.data, href } } : message);
    const { pick } = await labelled(run, 5, "tab");
    const result = await pick(parts.other);
    assert.equal(parts.other.clicks, 0, "a link action clicked");
    assert.deepEqual(run.chrome.opened.map((each) => each.address), opened === undefined ? [] : [opened], href.slice(0, 40));
    if (opened === undefined) assert.equal(result?.error, "The link has no web address", href.slice(0, 40));
    else assert.deepEqual(plain(run.chrome.opened[0]!.options.triggeringPrincipal), { null_principal: { userContextId: 0 } });
  }
  const { parts, build } = listing();
  const run = start_on({}, build);
  const { pick } = await labelled(run, 6, "yank");
  assert.equal(run.id_of(6, parts.install), undefined, "a link action labelled an install link");
  assert.equal(run.id_of(6, parts.rating), undefined, "a link action labelled a button");
  assert.equal((await pick(parts.other))?.ok, true);
  assert.deepEqual(run.copied, ["https://addons.mozilla.org/en-US/firefox/addon/other/"]);
});

test("the links filter labels plain links only and a pick clicks one, and the images filter labels web images only, for a tab, a copy and a window", async () => {
  const { parts, build } = listing();
  const run = start_on({}, build);
  const { pick } = await labelled(run, 5, "follow", { filter: "links" });
  assert.deepEqual(run.rows(5).map(([id]) => id), [run.id_of(5, parts.other)], "the links filter labelled an install link or a control");
  assert.equal((await pick(parts.other))?.ok, true);
  assert.equal(parts.other.clicks, 1);

  const pic = el("img", 20, 20, { currentSrc: "https://addons.mozilla.org/p.png" });
  const data = el("img", 200, 20, { currentSrc: "data:image/png;base64,AAAA" });
  const images = start_on({}, (root) => root.append(...Object.values(listing().parts), pic, data));
  const picked = await labelled(images, 6, "tab", { filter: "images" });
  assert.deepEqual(images.rows(6).map(([id]) => id), [images.id_of(6, pic)], "a link, a control or a data: image was labelled");
  assert.equal((await picked.pick(pic))?.ok, true);
  assert.deepEqual(images.chrome.opened.map(({ address }) => address), ["https://addons.mozilla.org/p.png"]);

  const window_run = start_on({}, (root) => root.append(listing().parts.other));
  const opened_in: unknown[][] = [];
  Object.assign(window_run.chrome.win, { openLinkIn: (...args: unknown[]) => void opened_in.push(args) });
  const in_window = await labelled(window_run, 7, "window");
  assert.equal((await in_window.pick(window_run.chrome.page_root.children[0]!))?.ok, true);
  assert.deepEqual(plain(opened_in), [["https://addons.mozilla.org/en-US/firefox/addon/other/", "window", { triggeringPrincipal: { null_principal: { userContextId: 0 } }, userContextId: 0, private: false }]]);
});

test("follow with the images filter is refused by the frame script and clicks nothing, whatever the extension sends", async () => {
  const { parts, build } = listing();
  const pic = el("img", 600, 20, { currentSrc: "https://addons.mozilla.org/p.png" });
  const run = start_on({}, (root) => (build(root), root.append(pic)));
  assert.equal(run.hint_key(), true);
  assert.equal((await run.collect(5, "follow", undefined, { filter: "images" }))?.ok, false);
  assert.equal(run.rows(5).length, 0);
  assert.equal(parts.rating.clicks + parts.other.clicks, 0);
  run.child.ask("collect", { req: 99, inner: 10, kind: "restricted", action: "follow", filter: "images" });
  await run.flush();
  assert.equal(run.child.sent.filter(({ name }) => name === `${PREFIX}targets`).at(-1)?.data.error, "not_here");
});

test("the buttons, inputs, prose and every filters label what they name, a box waits for Enter, and a focus takes a heading through a tabindex that goes on blur", async () => {
  const { parts, build } = listing();
  const buttons = start_on({}, build);
  const picked = await labelled(buttons, 5, "follow", { filter: "buttons" });
  assert.deepEqual(buttons.rows(5).map(([id]) => id).sort(), [buttons.id_of(5, parts.rating)!, buttons.id_of(5, parts.submit)!].sort(), "a link, a field or a role-only box was labelled");
  assert.equal((await picked.pick(parts.rating))?.ok, true);
  assert.equal(parts.rating.clicks, 0);

  const inputs = start_on({}, build);
  const typed = await labelled(inputs, 6, "follow", { filter: "inputs" });
  assert.deepEqual(inputs.rows(6).map(([id]) => id), [inputs.id_of(6, parts.search)]);
  assert.equal((await typed.pick(parts.search))?.ok, true);
  assert.equal(parts.search.focused, 1);

  const note = el("p", 20, 200, { text: "hello" });
  const prose = start_on({}, (root) => (build(root), root.append(note)));
  await labelled(prose, 7, "follow", { filter: "prose" });
  assert.deepEqual(prose.rows(7).map(([id]) => id), [prose.id_of(7, note)], "a control or a box with no own text was labelled");
  assert.equal((prose.child.sent.filter(({ name }) => name === `${PREFIX}targets`).at(-1)!.data.rows as number[][])[0]![5]! & 1, 1, "a box did not wait for Enter");

  const title = el("h2", 20, 300, { innerText: "Reviews" });
  const focus = start_on({}, (root) => (build(root), root.append(title)));
  const focused = await labelled(focus, 8, "focus", { filter: "headings" });
  assert.deepEqual(focus.rows(8).map(([id]) => id), [focus.id_of(8, title)]);
  assert.equal((await focused.pick(title))?.ok, true);
  assert.equal(title.focused, 1);
  assert.equal(title.clicks, 0);
  assert.equal(title.getAttribute("tabindex"), "-1");
  title.fire("blur");
  assert.equal(title.getAttribute("tabindex"), null);
});

test("the frame script labels scroll boxes and scroll-snap boxes for a focus, and the inputs filter takes a checkbox but no hidden input", async () => {
  const scroller = el("div", 20, 20, { scrollHeight: 500, clientHeight: 100 }, { overflow: "auto" });
  const snap = el("div", 20, 200, {}, { snap: "x mandatory" });
  const carousel = el("div", 20, 400, {}, { class: "swiper" });
  const plain = el("div", 20, 600);
  const check = el("input", 300, 20, { type: "checkbox" }, { type: "checkbox" });
  const hidden = el("input", 300, 100, { type: "hidden" }, { type: "hidden" });
  const world = (filter: string, action = "focus") => {
    const run = start_on({}, (root) => root.append(scroller, snap, carousel, plain, check, hidden));
    Object.assign(run.chrome.content, { getComputedStyle: (node: Node) => ({ overflowX: "visible", overflowY: node.getAttribute("overflow") ?? "visible", scrollSnapType: node.getAttribute("snap") ?? "none" }) });
    return { run, labelled: labelled(run, 5, action, { filter }) };
  };
  for (const [filter, expected] of [["scrollable", [scroller]], ["swipeable", [scroller, snap]]] as const) {
    const { run, labelled: started } = world(filter);
    await started;
    assert.deepEqual(run.rows(5).map(([id]) => id).sort(), expected.map((node) => run.id_of(5, node)!).sort(), filter);
  }
  const inputs = world("inputs");
  await inputs.labelled;
  assert.deepEqual(inputs.run.rows(5).map(([id]) => id), [inputs.run.id_of(5, check)]);
});

test("the frame script refuses a filter with an action it does not go with, whatever the extension sends", async () => {
  const run = start_on({}, listing().build);
  for (const [action, filter] of [["focus", "buttons"], ["focus", undefined], ["follow", "headings"], ["follow", "scrollable"], ["tab", "every"], ["hover", undefined], ["hover", "images"], ["double_click", "links"], ["double_click", undefined], ["download", "buttons"], ["download", undefined], ["bogus", "links"]] as const) {
    run.child.ask("collect", { req: 99, inner: 10, kind: "restricted", action, ...(filter !== undefined && { filter }) });
    await run.flush();
    assert.equal(run.child.sent.filter(({ name }) => name === `${PREFIX}targets`).at(-1)?.data.error, "not_here", `${action} ${filter}`);
  }
});

test("a rapid session keeps its frame session and idle timer for the next pick, lists each copy once, and a copy with no filter is the module's own", async () => {
  const { parts, build } = listing();
  const run = start_on({}, build);
  const { pick } = await labelled(run, 5, "yank", { filter: "links", rapid: 1 });
  const timers_before = [...run.child.timers.keys()];
  assert.equal((await pick(parts.other))?.ok, true);
  assert.equal(run.page_layers().length, 1, "a rapid pick ended the session");
  assert.notDeepEqual([...run.child.timers.keys()], timers_before, "the idle timer was not restarted");
  assert.equal(run.child.listening() > 0, true, "the frame script dropped its listeners");
  run.chrome.clock.now += SEEN_MS;
  assert.equal((await pick(parts.other))?.ok, true);
  const core = run.firefox.Services.desertfox_browser_module as { take_picked_links(tag: number, tab?: unknown): unknown };
  assert.deepEqual(plain(core.take_picked_links(5, run.chrome.tabs.selectedTab)), [["https://addons.mozilla.org/en-US/firefox/addon/other/", ""]]);
  assert.deepEqual(run.copied, [], "a copy with a filter went through the clipboard helper");
  assert.equal(run.child_picks().length, 2);

  const older = start_on({}, listing().build);
  const old_pick = await labelled(older, 6, "yank");
  assert.equal((await old_pick.pick(older.chrome.page_root.children[0]!))?.ok, true);
  assert.deepEqual(older.copied, ["https://addons.mozilla.org/en-US/firefox/addon/other/"]);
  assert.equal(older.page_layers().length, 0);
});

test("the frame script ends a tab session at its pick even when a collect says rapid, and keeps a background one", () => {
  for (const [action, stays] of [["tab", false], ["background", true]] as const) {
    const run = start_on({}, listing().build);
    run.child.ask("collect", { req: 3, inner: 10, kind: "restricted", action, filter: "links", rapid: true });
    const row = (run.child.sent.at(-1)!.data.rows as number[][])[0]!;
    run.child.ask("pick", { req: 4, inner: 10, session: 3, id: row[0], confirmed: true });
    assert.equal(run.child.sent.at(-1)!.data.ok, true, action);
    assert.equal(run.child.listening() > 0, stays, `${action}: frame session after the pick`);
  }
});

test("on a content-process page a pick that says rapid keeps the frame session and one that says not rapid clears it, whatever the collect said", async () => {
  const { parts, build } = listing();
  const run = start_on({}, build);
  const { labels } = await labelled(run, 5, "yank", { filter: "links", rapid: 1 });
  const id = run.id_of(5, parts.other)!;
  const pick_saying = async (rapid: number) => {
    run.chrome.clock.now += SEEN_MS;
    run.chrome.press(labels.get(id)!);
    return run.pick(5, id, { rapid });
  };
  assert.equal((await pick_saying(1))?.ok, true);
  assert.equal(run.page_layers().length, 1, "a pick that said rapid ended the session");
  assert.equal(run.child.listening() > 0, true, "the frame script dropped its session");
  assert.equal((await pick_saying(0))?.ok, true);
  assert.equal(run.page_layers().length, 0, "a pick that said not rapid kept the layer");
  await run.flush();
  assert.equal(run.child.listening(), 0, "the frame script kept its session after a pick that said not rapid");
});

test("the frame script checks the target again at its pick: one that moved, changed or went refuses", async () => {
  const changes: [string, (node: Node) => void, string][] = [
    ["moved", (node) => (node.box = box(node.box.left + 10, node.box.top)), "The hint's target moved"],
    ["changed", (node) => node.setAttribute("href", "https://addons.mozilla.org/firefox/downloads/file/2/y.xpi"), "The hint's target changed"],
    ["became a form's", (node) => {
      const form = new Node("form");
      node.parentNode!.append(form);
      form.append(node);
    }, "The hint's target changed"],
    ["gone", (node) => node.remove(), "The hint's target is gone"],
    ["hidden", (node) => (node.visible = false), "The hint's target is gone"],
  ];
  for (const [what, change, error] of changes) {
    const { parts, build } = listing();
    const run = start_on({}, build);
    const { labels } = await labelled(run, 5);
    const id = run.id_of(5, parts.other)!;
    change(parts.other);
    run.chrome.press(labels.get(id)!);
    assert.equal((await run.pick(5, id))?.error, error, what);
    assert.equal(parts.other.clicks, 0, what);
  }
});

test("a click, a scroll, a resize or the page going away in the tab ends the session and the mark, and a later Enter clicks nothing", async () => {
  for (const [type, event] of [["mousedown", {}], ["scroll", {}], ["resize", {}], ["pagehide", {}], ["visibilitychange", {}]] as [string, Record<string, unknown>][]) {
    const run = start_on();
    await labelled(run, 5);
    if (type === "visibilitychange") (run.chrome.page as unknown as { visibilityState: string }).visibilityState = "hidden";
    run.child.fire(type, event);
    await run.flush();
    assert.equal(run.page_layers().length, 0, `${type} left the labels`);
    assert.equal(run.held(), undefined, `${type} left the keys held`);
    assert.deepEqual(run.pushes("chrome_hints.end").map((args) => args.session), [5], type);
    assert.equal(run.child.listening(), 0, `${type} left the frame script listening`);
  }
  const { parts, build } = listing();
  const run = start_on({}, build);
  const { pick } = await labelled(run, 6);
  await pick(parts.install);
  assert.ok(run.marked());
  // A script's mousedown is not the user's click, and a frame's own pagehide leaves the page as it is.
  run.child.fire("mousedown", { isTrusted: false });
  run.child.fire("pagehide", { target: {} });
  await run.flush();
  assert.ok(run.marked(), "a page's own event ended the mark");
  run.child.fire("mousedown");
  await run.flush();
  assert.equal(run.marked(), false);
  run.chrome.clock.now += DWELL_MS;
  run.chrome.press("Enter");
  await run.flush();
  assert.equal(parts.install.clicks, 0);
  assert.equal(run.child_picks().length, 0);
});

test("a navigation while the page answers drops the reply, and the old document's late word ends nothing new", async () => {
  const run = start_on();
  run.hint_key();
  const id = run.send("page_hints.collect", { session: 5, start: run.wants().at(-1)!.start, action: "follow", colors: "" });
  // The parent reads the request and sends it, then the tab shows a new document.
  await settle();
  await settle();
  run.chrome.browser.innerWindowID = 11;
  (run.chrome.content.windowGlobalChild as { innerWindowId: number }).innerWindowId = 11;
  await run.flush();
  run.firefox.run_timers();
  await run.flush();
  assert.equal(run.reply(id)?.error, "The page changed");
  assert.equal(run.page_layers().length, 0);
  assert.equal(run.held(), undefined);
  assert.equal(run.child.listening(), 0, "the frame script kept a session for a document it no longer shows");
});

test("a process swap mid-collect times out with no labels and no hold, and the spent token opens nothing after", async () => {
  // The old process dies with the request in flight, so no answer ever comes.
  const run = start_on();
  run.hint_key();
  const start = run.wants().at(-1)!.start as number;
  run.child.kill();
  const id = run.send("page_hints.collect", { session: 5, start, action: "follow", colors: "" });
  await run.flush();
  assert.equal(run.reply(id), undefined);
  assert.equal(run.held(), "chrome_hints", "the start gave the keys back while the page answered");
  run.chrome.browser.innerWindowID = 12;
  run.firefox.run_timers();
  await run.flush();
  assert.equal(run.reply(id)?.error, "The page changed", "a swap kept the start open");
  assert.equal(run.held(), undefined);
  assert.equal(run.page_layers().length, 0);
  assert.equal((await run.collect(6, "follow", start))?.error, "The hint key is stale");

  // The swap lands while the labels show and the old process says nothing: a pick then reaches no frame script and clicks nothing.
  const { parts, build } = listing();
  const shown = start_on({}, build);
  const { pick } = await labelled(shown, 7);
  shown.child.kill();
  shown.chrome.browser.innerWindowID = 13;
  assert.equal((await pick(parts.other))?.error, "The page changed");
  assert.equal(parts.other.clicks, 0);
  assert.equal(shown.child_picks().length, 0);
  assert.equal(shown.held(), undefined);
});

test("closing the tab mid-confirm ends the mark, so no Enter clicks and nothing stays held", async () => {
  const { parts, build } = listing();
  const run = start_on({}, build);
  const { pick } = await labelled(run, 5);
  await pick(parts.install);
  assert.ok(run.marked());
  run.chrome.win.fire("TabSelect");
  run.child.kill();
  run.chrome.tabs.selectedBrowser = new Node("browser");
  assert.equal(run.marked(), false);
  assert.equal(run.held(), undefined);
  run.chrome.clock.now += DWELL_MS;
  run.chrome.press("Enter");
  await run.flush();
  assert.equal(parts.install.clicks, 0);
  assert.equal(run.child_picks().length, 0);
});

test("a confirm whose tab now shows another document sends nothing on Enter", async () => {
  const { parts, build } = listing();
  const run = start_on({}, build);
  const { pick } = await labelled(run, 5);
  await pick(parts.install);
  run.chrome.browser.innerWindowID = 11;
  run.chrome.clock.now += DWELL_MS;
  run.chrome.press("Enter");
  await run.flush();
  assert.equal(run.child_picks().length, 0);
  assert.equal(parts.install.clicks, 0);
  assert.equal(run.held(), undefined);
});

test("the hint key gets the notice on the account and Sync hosts, and on a listed host while the extension does not answer page hints", () => {
  const notice = (options: Options, state_hints = true) => {
    const run = start_on(options, listing().build, { state_hints, files: [LOCKED_FILE] });
    return run.core.locked_page_rule().hint_notice(run.chrome.browser, run.chrome.win);
  };
  assert.equal(notice({}), "page_hints");
  assert.equal(notice({}, false), "not_here");
  assert.equal(notice({ host: "accounts.firefox.com" }), "not_here");
  assert.equal(notice({ host: "sync.services.mozilla.com" }), "not_here");
  assert.equal(notice({ host: "example.com" }), undefined, "a web page off the list got a notice");
});

test("the idle frame script drops a session nobody picks from, and a clear from chrome drops it at once", async () => {
  const run = start_on();
  await labelled(run, 5);
  assert.ok(run.child.listening() > 0);
  run.send("chrome_hints.clear", { session: 5 });
  await run.flush();
  assert.equal(run.child.listening(), 0, "a clear left the frame script's session");
  const idle = start_on();
  idle.child.ask("collect", { req: 1, inner: 10, kind: "restricted", action: "follow" });
  assert.ok(idle.child.listening() > 0);
  for (const timer of [...idle.child.timers.values()]) timer();
  assert.equal(idle.child.listening(), 0);
});

// The flag masks the frame script gives each element of `build`, in document order.
function masks_of(build: (root: Node) => void) {
  const run = start_on({}, build);
  run.child.ask("collect", { req: 1, inner: 10, kind: "restricted", action: "follow" });
  const rows = run.child.sent.at(-1)!.data.rows as number[][];
  return { run, masks: rows.map((row) => row[5]) };
}

test("a select is a field: it gets no Enter mark, and a pick focuses it at once", async () => {
  const select = el("select", 20, 20);
  const { masks } = masks_of((root) => root.append(select));
  assert.deepEqual(masks, [2], "a select waits for Enter or is no field");
  const choose = el("select", 20, 20);
  const run = start_on({}, (root) => root.append(choose));
  const { pick } = await labelled(run, 5);
  assert.equal((await pick(choose))?.ok, true);
  assert.equal(run.marked(), false);
  assert.equal((choose as Node & { focused: number }).focused, 1);
  assert.equal(choose.clicks, 0);
});

test("a link with a control's role waits for Enter, and only role=link stays a plain link", () => {
  const roles = ["switch", "menuitem", "tab", "checkbox", "link"];
  const { masks } = masks_of((root) => root.append(...roles.map((role, index) => link(`https://addons.mozilla.org/p${index}`, 20, 20 + 40 * index, { role }))));
  assert.deepEqual(masks, [1, 1, 1, 1, 4], roles.join(" "));
});

test("the frame script's idle end tells chrome, so the labels go and a later Enter clicks nothing", async () => {
  const run = start_on();
  await labelled(run, 5);
  for (const timer of [...run.child.timers.values()]) timer();
  await run.flush();
  assert.equal(run.page_layers().length, 0, "the labels outlived the frame script's session");
  assert.equal(run.held(), undefined);
  assert.deepEqual(run.pushes("chrome_hints.end").map((args) => args.session), [5]);
});

test("a route change of the page during the mark refuses the confirmed pick, even when an element alike sits at the same place", async () => {
  const remove = el("button", 20, 20, { id: "remove" });
  const run = start_on({}, (root) => root.append(remove));
  const { pick } = await labelled(run, 5);
  await pick(remove);
  assert.ok(run.marked());
  (run.chrome.content.location as { href: string }).href = "https://addons.mozilla.org/addon/two/";
  run.chrome.clock.now += DWELL_MS;
  run.chrome.press("Enter");
  await run.flush();
  assert.deepEqual(run.child_picks().map(({ confirmed }) => confirmed), [true]);
  assert.equal(remove.clicks, 0, "a button on another route was clicked");
});

// A start page as Firefox shows it: top sites and a learn more link, the search box's handoff button, a field, and the buttons that pin, dismiss, remove and toggle.
function start_page() {
  const parts = {
    top_site: link("https://example.com/", 20, 20, { class: "top-site-button" }),
    learn_more: link("https://support.mozilla.org/kb/private-browsing", 200, 20),
    handoff: el("button", 20, 100, { className: "search-handoff-button" }, { class: "search-handoff-button" }),
    pin: el("button", 400, 20, {}, { class: "context-menu-item" }),
    dismiss: el("button", 500, 20),
    toggle: el("button", 400, 100, {}, { role: "switch" }),
    settings: el("div", 500, 100, {}, { role: "button" }),
    internal: link("about:preferences", 600, 20),
  };
  // Firefox's handoff button holds an invisible input over its whole box, which must get no label of its own.
  const fake_input = el("input", 20, 100, { type: "search" }, { type: "search", class: "fake-editable" });
  parts.handoff.append(fake_input);
  return { parts, fake_input, build: (root: Node) => root.append(...Object.values(parts)) };
}
const START_NAMES = ["about:privatebrowsing", "about:home", "about:newtab"];
const START_KINDS = ["privatebrowsing", "home", "newtab"];

test("each start page is labelled in the privilegedabout process only, by its own about: address, and the new tab override stays with the content script", () => {
  const kind = (options: Options) => {
    const run = start_on(options, start_page().build);
    return { labels: run.core.content_pages().labels(run.chrome.browser), refuses: run.core.content_pages().refuses(run.chrome.browser), handles: run.core.page_hints().handles(run.chrome.browser) };
  };
  START_NAMES.forEach((about, index) => {
    assert.deepEqual(kind({ about }), { labels: START_KINDS[index], refuses: false, handles: true }, about);
    assert.equal(kind({ about: `${about}?x=1` }).labels, START_KINDS[index], `${about} with a query`);
    assert.equal(kind({ about: about.toUpperCase() }).labels, START_KINDS[index], `${about} in capitals`);
  });
  // The override page of a normal window: the address bar says about:newtab, the page is DesertFox's, in the extension's process.
  const override = kind({ about: "moz-extension://0123abcd-0000-4000-8000-00000000cafe/newtab.html", remote_type: "extension" });
  assert.equal(override.labels, undefined, "the override page took the module route");
  for (const options of [
    { about: "about:newtab", remote_type: "extension" },
    { about: "about:newtab", remote_type: "web" },
    { about: "about:home", remote_type: "privilegedmozilla" },
    { about: "about:home", remote_type: "file" },
    { about: "about:privatebrowsingx" },
    { about: "about:blank" },
    { about: "about:home", principal: about_principal("about:home") && { ...about_principal("about:home"), addonId: "x@y" } },
  ] as Options[]) {
    assert.equal(kind(options).labels, undefined, JSON.stringify(options));
  }
  const run = start_on({ about: "about:home" }, start_page().build);
  run.chrome.browser.isRemoteBrowser = false;
  assert.equal(run.core.content_pages().labels(run.chrome.browser), undefined, "a page in the parent process took the content route");
});

test("the frame script's copy of the start page rule agrees with the parent's on every case", () => {
  const cases: [Options, string][] = [
    ...START_NAMES.flatMap((about, index) => [[{ about }, START_KINDS[index]!], [{ about: `${about}#top` }, START_KINDS[index]!]] as [Options, string][]),
    [{ about: "about:newtab", remote_type: "extension" }, "newtab"],
    [{ about: "about:newtab", remote_type: "web" }, "newtab"],
    [{ about: "about:logins" }, "home"],
    [{ about: "about:home" }, "newtab"],
    [{ about: "about:home", principal: { ...about_principal("about:home"), addonId: "x@y" } }, "home"],
    [{}, "home"],
  ];
  for (const [options, asked] of cases) {
    const run = start_on(options, start_page().build);
    const parent = run.core.content_pages().labels(run.chrome.browser) === asked;
    run.child.ask("collect", { req: 1, inner: 10, kind: asked, action: "follow" });
    const answer = run.child.sent.find((message) => message.name === `${PREFIX}targets`)!.data;
    assert.equal(answer.error !== "not_here", parent, `the copies disagree on ${JSON.stringify(options)} as ${asked}: ${JSON.stringify(answer)}`);
  }
  // A page that is not the start page named: the frame script keeps nothing.
  const run = start_on({ about: "about:privatebrowsing" }, start_page().build);
  run.child.ask("collect", { req: 1, inner: 10, kind: "home", action: "follow" });
  assert.equal(run.child.sent.at(-1)!.data.error, "not_here");
  assert.equal(run.child.listening(), 0);
});

test("on a start page a link and the search handoff act at once on the spelled label, and every other control only marks until the user's own Enter", async () => {
  for (const about of START_NAMES) {
    const { parts, build } = start_page();
    const run = start_on({ about }, build);
    const { pick } = await labelled(run, 5);
    assert.equal((await pick(parts.top_site))?.ok, true, `${about} top site`);
    assert.equal(parts.top_site.clicks, 1);
    assert.deepEqual(run.child_picks().map(({ confirmed }) => confirmed), [false]);
    for (const name of ["learn_more", "handoff"] as const) {
      const each = start_page();
      const again = start_on({ about }, each.build);
      const second = await labelled(again, 6);
      assert.equal((await second.pick(each.parts[name]))?.ok, true, `${about} ${name}`);
      assert.equal(each.parts[name].clicks, 1, `${about} ${name} did not act at once`);
    }
    for (const name of ["pin", "dismiss", "toggle", "settings", "internal"] as const) {
      const each = start_page();
      const again = start_on({ about }, each.build);
      const second = await labelled(again, 6);
      const target = each.parts[name];
      assert.equal((await second.pick(target))?.ok, true);
      assert.equal(target.clicks, 0, `${about} ${name} acted with no Enter`);
      assert.ok(again.marked(), `${about} ${name} has no mark`);
      assert.equal(again.child_picks().length, 0);
      again.chrome.press("Enter", { isTrusted: false });
      await again.flush();
      assert.equal(target.clicks, 0, `${about} ${name} took an Enter a script made`);
      again.chrome.clock.now += DWELL_MS;
      again.chrome.press("Enter");
      await again.flush();
      assert.equal(target.clicks, 1, `${about} ${name}: the user's Enter did not click`);
      assert.deepEqual(again.child_picks().map(({ confirmed }) => confirmed), [true]);
    }
  }
});

test("the frame script of a start page refuses a state-changing control sent without confirmed, and an about: link never leaves as an address", async () => {
  const { parts, build } = start_page();
  const run = start_on({ about: "about:home" }, build);
  for (const part of [parts.pin, parts.dismiss, parts.toggle, parts.settings, parts.internal]) {
    // A pick ends its session, so each control gets a fresh one.
    run.child.ask("collect", { req: 3, inner: 10, kind: "home", action: "follow" });
    const rows = run.child.sent.at(-1)!.data.rows as number[][];
    const row = rows.find((each) => each[1] === part.box.left && each[2] === part.box.top)!;
    assert.equal(row[5]! & 1, 1, "a control does not wait for Enter");
    run.child.ask("pick", { req: 4, inner: 10, session: 3, id: row[0], confirmed: false });
    assert.deepEqual(run.child.sent.at(-1)!.data, { req: 4, inner: 10, ok: false, error: "needs_enter" });
  }
  assert.ok([parts.pin, parts.dismiss, parts.toggle, parts.settings, parts.internal].every((part) => part.clicks === 0));
  // A link action labels links to the web only: the about: link has no label.
  const links = start_on({ about: "about:home" }, start_page().build);
  links.child.ask("collect", { req: 5, inner: 10, kind: "home", action: "yank" });
  const link_rows = links.child.sent.at(-1)!.data.rows as number[][];
  assert.equal(link_rows.length, 2, "the link action labelled more than the two web links");
});

test("a start page in a private window gets hints only with the extension's private window access", async () => {
  for (const about of ["about:privatebrowsing", "about:home"]) {
    const without = start_on({ about, private_window: true, private_access: false }, start_page().build, { files: [LOCKED_FILE] });
    assert.equal(without.hint_key(), false, `${about}: hints started in a private window without access`);
    assert.equal(without.core.locked_page_rule().hint_notice(without.chrome.browser, without.chrome.win), "not_here");
    assert.equal(without.page_layers().length, 0);
    assert.equal(without.child.sent.length, 0, "the frame script heard of a refused start");

    const parts = start_page();
    const granted = start_on({ about, private_window: true, private_access: true }, parts.build, { files: [LOCKED_FILE] });
    assert.equal(granted.core.locked_page_rule().hint_notice(granted.chrome.browser, granted.chrome.win), "page_hints");
    const { pick } = await labelled(granted, 5);
    assert.equal((await pick(parts.parts.top_site))?.ok, true, `${about} with access`);
    assert.equal(parts.parts.top_site.clicks, 1);
  }
  const normal = start_on({ about: "about:home" }, start_page().build, { files: [LOCKED_FILE] });
  assert.equal(normal.core.locked_page_rule().hint_notice(normal.chrome.browser, normal.chrome.win), "page_hints", "a normal window needs no access");
});

test("the search handoff button gets one label: the invisible input inside it gets none", () => {
  const { parts, build } = start_page();
  const run = start_on({ about: "about:privatebrowsing" }, build);
  run.child.ask("collect", { req: 1, inner: 10, kind: "privatebrowsing", action: "follow" });
  const rows = run.child.sent.at(-1)!.data.rows as number[][];
  const at_box = rows.filter((row) => row[1] === parts.handoff.box.left && row[2] === parts.handoff.box.top);
  assert.equal(at_box.length, 1, `${at_box.length} targets on the search box`);
  assert.equal(rows.length, Object.keys(parts).length, "a target for the nested input");
});

// ---- Text mode: the frame script reads each target's text, and chrome hints check a text pick against it.

const PICKER_STATE = { hint_mode_keys: [] as unknown[] };
const sent_texts = (run: Run) => new Map(run.pushes("chrome_hints.texts").flatMap((args) => JSON.parse(args.texts as string) as [number, string][]));

test("the frame script sends each target's shown text or name, cut and stripped, and a field's name, never what was typed in it", async () => {
  const { parts, build } = listing();
  parts.other.text = "Other\u202e  add-on\n";
  parts.rating.text = "r".repeat(100);
  Object.assign(parts.search, { value: "my secret" });
  parts.search.setAttribute("aria-label", "Search add-ons");
  const run = start_on({}, build, { more_state: PICKER_STATE });
  run.hint_key();
  assert.equal((await run.collect(5))?.ok, true);
  const texts = sent_texts(run);
  assert.equal(texts.get(run.id_of(5, parts.other)!), "Other add-on");
  assert.equal(texts.get(run.id_of(5, parts.rating)!), "r".repeat(64));
  assert.equal(texts.get(run.id_of(5, parts.search)!), "Search add-ons", "a field's typed text left the page");
  assert.equal(texts.has(run.id_of(5, parts.report)!), false);
});

test("chrome cleans the frame script's texts again and drops a list that does not fit the rows", async () => {
  const long = await tampered((data) => ({ ...data, texts: (data.rows as unknown[]).map(() => "\u0000x\u202e".repeat(80)) }), {}, PICKER_STATE);
  assert.equal(long.result?.ok, true);
  assert.ok([...sent_texts(long.run).values()].every((text) => text === "x ".repeat(32).trim()), "a control or format character, or a text past its length, reached the extension");
  const short = await tampered((data) => ({ ...data, texts: ["one"] }), {}, PICKER_STATE);
  assert.equal(short.result?.ok, true);
  assert.deepEqual(short.run.pushes("chrome_hints.texts"), [], "texts that fit no rows were taken");
});

test("a text pick on a restricted host goes to the frame script only for a target whose text the typed text matches", async () => {
  const { parts, build } = listing();
  parts.other.text = "Other add-on";
  parts.rating.text = "Rate it";
  const run = start_on({}, build, { more_state: PICKER_STATE });
  await labelled(run, 5);
  for (const key of ["/", "o", "t"]) run.chrome.press(key);
  assert.equal((await run.pick(5, run.id_of(5, parts.rating)!))?.error, "The keys typed do not name this hint");
  assert.deepEqual(run.child_picks(), []);

  const again = start_on({}, build, { more_state: PICKER_STATE });
  await labelled(again, 6);
  for (const key of ["/", "o", "t"]) again.chrome.press(key);
  assert.equal((await again.pick(6, again.id_of(6, parts.other)!))?.ok, true);
  assert.equal(parts.other.clicks, 1);
});

// An error page as Firefox shows it in a web process: its own principal is a content principal with the about: scheme, and the remote type names the failed site.
const ERROR_NAMES = ["about:neterror", "about:certerror", "about:httpsonlyerror", "about:blocked"];
const error_address = (name: string) => `${name}?e=nssBadCert&u=https%3A//127.0.0.1%3A1/&c=UTF-8`;
const error_principal = (spec: string, patch: Partial<Principal> = {}): Principal => ({ isContentPrincipal: true, isSystemPrincipal: false, addonId: "", asciiHost: "", spec, schemeIs: (name: string) => name === "about", ...patch });
const error_options = (name = "about:neterror", patch: Options = {}): Options => ({ about: error_address(name), remote_type: "webIsolated=https://127.0.0.1", principal: error_principal(error_address(name)), ...patch });

function error_page() {
  const parts = {
    try_again: el("button", 20, 20, {}, { id: "tryAgainButton" }),
    go_back: el("button", 200, 20, {}, { id: "returnButton" }),
    advanced: el("button", 400, 20, {}, { id: "advanced-button" }),
    accept: el("button", 20, 100, {}, { id: "exception-button" }),
    insecure: el("button", 300, 100, {}, { id: "openInsecure" }),
    learn_more: link("https://support.mozilla.org/kb/connection-not-secure", 500, 100),
  };
  return { parts, build: (root: Node) => root.append(...Object.values(parts)) };
}

test("an error page is labelled by its own about: principal and document address in a web process, and a web page with the same process type is not", () => {
  const kind = (options: Options) => {
    const run = start_on(options, error_page().build);
    return { labels: run.core.content_pages().labels(run.chrome.browser), refuses: run.core.content_pages().refuses(run.chrome.browser), handles: run.core.page_hints().handles(run.chrome.browser) };
  };
  for (const name of ERROR_NAMES) {
    assert.deepEqual(kind(error_options(name)), { labels: "error_page", refuses: false, handles: true }, name);
    assert.equal(kind(error_options(name.toUpperCase())).labels, "error_page", `${name} in capitals`);
  }
  for (const remote_type of ["web", "webCOOP+COEP=https://127.0.0.1", "privilegedmozilla"]) assert.equal(kind(error_options("about:neterror", { remote_type })).labels, "error_page", remote_type);
  const address = error_address("about:neterror");
  for (const options of [
    // The error page's name without its query, or as another page's name.
    { ...error_options(), about: "about:neterror" },
    { ...error_options(), about: "about:neterrorx?e=1" },
    { ...error_options(), about: "about:certificate?e=1" },
    { ...error_options(), about: "about:logins" },
    // Another process: a privileged one, an extension's, the file process.
    error_options("about:neterror", { remote_type: "privilegedabout" }),
    error_options("about:neterror", { remote_type: "extension" }),
    error_options("about:neterror", { remote_type: "file" }),
    // A principal that is the system's, an add-on's, not a content principal, or not an about: one.
    error_options("about:neterror", { principal: error_principal(address, { isSystemPrincipal: true }) }),
    error_options("about:neterror", { principal: error_principal(address, { addonId: "x@y" }) }),
    error_options("about:neterror", { principal: error_principal(address, { isContentPrincipal: false }) }),
    // An ordinary web page, which has the same remote type, whatever its address says.
    error_options("about:neterror", { principal: web_principal("127.0.0.1") }),
    { ...error_options(), principal: web_principal("example.com"), remote_type: "webIsolated=https://example.com", about: address },
  ] as Options[]) {
    assert.notEqual(kind(options).labels, "error_page", JSON.stringify(options));
  }
  const parent = start_on(error_options(), error_page().build);
  parent.chrome.browser.isRemoteBrowser = false;
  assert.equal(parent.core.content_pages().labels(parent.chrome.browser), undefined, "a page in the parent process took the content route");
});

test("the frame script's copy of the error page rule agrees with the parent's on every case", () => {
  const address = error_address("about:certerror");
  const cases: Options[] = [
    ...ERROR_NAMES.map((name) => error_options(name)),
    error_options("about:neterror", { remote_type: "web" }),
    error_options("about:neterror", { remote_type: "privilegedabout" }),
    error_options("about:neterror", { remote_type: "extension" }),
    error_options("about:neterror", { principal: error_principal(address, { addonId: "x@y" }) }),
    error_options("about:neterror", { principal: error_principal(address, { isSystemPrincipal: true }) }),
    error_options("about:neterror", { principal: web_principal("127.0.0.1") }),
    { ...error_options(), about: "about:neterror" },
    { ...error_options(), about: "about:home" },
  ];
  for (const options of cases) {
    const run = start_on(options, error_page().build);
    const parent = run.core.content_pages().labels(run.chrome.browser) === "error_page";
    run.child.ask("collect", { req: 1, inner: 10, kind: "error_page", action: "follow" });
    const answer = run.child.sent.find((message) => message.name === `${PREFIX}targets`)!.data;
    assert.equal(answer.error !== "not_here", parent, `the copies disagree on ${JSON.stringify(options)}: ${JSON.stringify(answer)}`);
  }
  // An ordinary web page asking for the error page row: the frame script keeps nothing.
  const run = start_on({ host: "example.com", remote_type: "webIsolated=https://example.com" }, error_page().build);
  run.child.ask("collect", { req: 1, inner: 10, kind: "error_page", action: "follow" });
  assert.equal(run.child.sent.at(-1)!.data.error, "not_here");
  assert.equal(run.child.listening(), 0);
});

test("on an error page only a plain link acts at once, and Try Again, Go Back, Advanced, Accept the Risk and Continue to HTTP Site wait for the user's own Enter", async () => {
  for (const name of ERROR_NAMES) {
    const link_run = error_page();
    const linked = start_on(error_options(name), link_run.build);
    const first = await labelled(linked, 5);
    assert.equal((await first.pick(link_run.parts.learn_more))?.ok, true);
    assert.equal(link_run.parts.learn_more.clicks, 1, `${name} link did not act at once`);
    assert.deepEqual(linked.child_picks().map(({ confirmed }) => confirmed), [false]);
    for (const part of ["try_again", "go_back", "advanced", "accept", "insecure"] as const) {
      const each = error_page();
      const run = start_on(error_options(name), each.build);
      const { pick } = await labelled(run, 6);
      const target = each.parts[part];
      assert.equal((await pick(target))?.ok, true);
      assert.equal(target.clicks, 0, `${name} ${part} acted with no Enter`);
      assert.ok(run.marked(), `${name} ${part} has no mark`);
      assert.equal(run.child_picks().length, 0);
      run.chrome.press("Enter", { isTrusted: false });
      await run.flush();
      assert.equal(target.clicks, 0, `${name} ${part} took an Enter a script made`);
      run.chrome.clock.now += DWELL_MS;
      run.chrome.press("Enter");
      await run.flush();
      assert.equal(target.clicks, 1, `${name} ${part}: the user's Enter did not click`);
      assert.deepEqual(run.child_picks().map(({ confirmed }) => confirmed), [true]);
    }
  }
});

test("the frame script of an error page refuses Accept the Risk and Continue to HTTP Site sent without confirmed", () => {
  const { parts, build } = error_page();
  const run = start_on(error_options("about:certerror"), build);
  for (const part of [parts.accept, parts.insecure, parts.try_again]) {
    run.child.ask("collect", { req: 3, inner: 10, kind: "error_page", action: "follow" });
    const rows = run.child.sent.at(-1)!.data.rows as number[][];
    const row = rows.find((each) => each[1] === part.box.left && each[2] === part.box.top)!;
    assert.equal(row[5]! & 1, 1, "a button does not wait for Enter");
    run.child.ask("pick", { req: 4, inner: 10, session: 3, id: row[0], confirmed: false });
    assert.deepEqual(run.child.sent.at(-1)!.data, { req: 4, inner: 10, ok: false, error: "needs_enter" });
  }
  assert.ok([parts.accept, parts.insecure, parts.try_again].every((part) => part.clicks === 0));
});

test("the hint key reaches an error page once the extension answers page hints, and keeps the notice before that", () => {
  const notice = (options: Options, state_hints: boolean) => {
    const run = start_on(options, error_page().build, { files: [LOCKED_FILE], state_hints });
    return run.core.locked_page_rule().hint_notice(run.chrome.browser, run.chrome.win);
  };
  for (const name of ERROR_NAMES) {
    assert.equal(notice(error_options(name), true), "page_hints", name);
    assert.equal(notice(error_options(name), false), "not_here", `${name} without page_hints`);
  }
});

// The page links read (desertfox-page-links.js asks the route's frame script for the links of a restricted host, a start page or an error page).
const PAGE_LINKS_FILE = "desertfox-page-links.js";
const NO_LINKS_HERE = "Links cannot be read on this page";

function links_world(options: Options, build: (root: Node) => void, document_url = "https://addons.mozilla.org/en-US/firefox/") {
  const run = start_on(options, build, { files: [PAGE_LINKS_FILE] });
  const { chrome } = run;
  const tab = { closing: false, linkedBrowser: chrome.browser, userContextId: 0 };
  Object.assign(chrome.tabs, { selectedTab: tab, getTabForBrowser: (browser: unknown) => (browser === chrome.browser ? tab : null) });
  Object.assign(chrome.page, { URL: document_url });
  // Any loaded window carries the fake ChromeUtils, which owns the tab ids.
  const carrier = run.firefox.make_window();
  carrier.load();
  const tracker = (carrier.win as unknown as { ChromeUtils: { importESModule(url: string): { ExtensionParent: { apiManager: { global: { tabTracker: { getId(tab: unknown): number } } } } } } }).ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs").ExtensionParent.apiManager.global.tabTracker;
  const tab_id = tracker.getId(tab);
  const ask = async (scope: string) => {
    const id = run.send("page_links.read", { tab_id, scope });
    await run.flush();
    return run.reply(id);
  };
  const pairs = async (scope: "page" | "viewport") => {
    const reply = await ask(scope);
    assert.equal(reply?.ok, true, reply?.error ?? "");
    return JSON.parse((reply as unknown as { value: string }).value) as [string, string][];
  };
  return { ...run, tab, ask, pairs };
}

const with_boxes = (node: Node & Record<string, unknown>) => Object.assign(node, { box: { ...node.box, right: node.box.left + node.box.width, bottom: node.box.top + node.box.height } });
const text_link = (href: string, text: string, left: number, top: number, attrs: Record<string, string> = {}) => with_boxes(Object.assign(link(href, left, top, attrs), { innerText: text }));

test("a restricted host gives its web links by the frame script, with the scope applied there", async () => {
  const run = links_world({}, (root) => root.append(
    text_link("https://addons.mozilla.org/en-US/firefox/addon/one/", "One", 20, 20),
    text_link("https://addons.mozilla.org/en-US/firefox/addon/one/", "One again", 20, 60),
    text_link("mailto:a@b.c", "Mail", 20, 100),
    text_link("https://addons.mozilla.org/en-US/firefox/#top", "Top of this page", 20, 140),
    text_link("https://support.mozilla.org/kb/x", "Support", 20, 180),
    text_link("https://addons.mozilla.org/below/", "Below the fold", 20, 5000),
  ));
  assert.deepEqual(await run.pairs("page"), [
    ["https://addons.mozilla.org/en-US/firefox/addon/one/", "One"],
    ["https://support.mozilla.org/kb/x", "Support"],
    ["https://addons.mozilla.org/below/", "Below the fold"],
  ]);
  assert.deepEqual((await run.pairs("viewport")).map(([address]) => address), ["https://addons.mozilla.org/en-US/firefox/addon/one/", "https://support.mozilla.org/kb/x"]);
});

test("a start page and an error page give their links, and a link with a control character or a long address is dropped", async () => {
  const build = (root: Node) => root.append(text_link("https://a.example/", "A", 20, 20), text_link("https://b.example/x y", "Blank", 20, 60), text_link(`https://c.example/${"x".repeat(2100)}`, "Long", 20, 100), text_link("javascript:alert(1)", "Script", 20, 140));
  for (const options of [{ about: "about:newtab" }, { about: "about:privatebrowsing" }, error_options("about:neterror")] as Options[]) {
    const run = links_world(options, build);
    assert.deepEqual(await run.pairs("page"), [["https://a.example/", "A"]], JSON.stringify(options));
  }
});

// about:protections, about:certificate and about:logins, pages of the privilegedabout process that the route labels beside the start pages.
const LISTED_PAGES = ["protections", "certificate", "logins", "studies", "translations"];
const SECRET = "pw-SENTINEL-unit";

// A control in an open shadow root, as the pages' own components hold it.
function in_shadow(host_name: string, inner: Node, attrs: Record<string, string> = {}) {
  const host = el(host_name, 0, 0, {}, attrs);
  host.box = box(0, 0, 0, 0);
  const root = new Node("#shadow");
  root.host = host;
  root.append(inner);
  host.openOrClosedShadowRoot = root;
  return host;
}
// about:logins with one saved login selected. `revealed` swaps the masked field for the real one, as the page does.
// `display_type` is the type of the masked field, which the page names by its class.
function logins_page({ revealed = false, display_type = "password" } = {}) {
  const parts = {
    filter: el("input", 20, 20, { type: "text", className: "filter", value: SECRET }, { type: "text", placeholder: "Search Passwords" }),
    row: el("li", 20, 60, {}, { role: "option" }),
    origin: el("a", 400, 60, { href: "https://site.example/", text: "https://site.example" }, { href: "https://site.example/", name: "origin", target: "_blank" }),
    username: el("input", 400, 100, { type: "text", value: "ada@site.example" }, { type: "text", name: "username" }),
    reveal: el("input", 600, 140, { type: "checkbox" }, { type: "checkbox", "aria-label": "Show password" }),
    copy_password: el("button", 700, 140, { text: "Copy" }),
    edit: el("button", 400, 180, { text: "Edit" }),
    remove: el("button", 500, 180, { text: "Remove" }),
    export_all: el("button", 600, 20, { text: "Export passwords" }, { role: "menuitem" }),
    import_file: el("button", 600, 60, { text: "Import from a file" }, { role: "menuitem" }),
    help: link("https://support.mozilla.org/kb/passwords", 700, 60),
    account: el("button", 800, 20, { text: "owner@mail.example", className: "ghost-button fxaccounts-avatar-button" }),
    sort: el("select", 20, 200, {}),
    note: el("p", 400, 240, { text: "plain words" }),
  };
  const password = revealed
    ? el("input", 400, 140, { type: "text", value: SECRET }, { type: "text", name: "password" })
    : el("input", 400, 140, { type: display_type, value: "        ", className: "password-display" }, { type: display_type });
  const saved = in_shadow("login-list-item", in_shadow("list-item", parts.row, { title: "site.example", username: "ada@site.example" }), { "data-guid": "{1}" });
  // Firefox selects the login of the outer element only, so a click on the row itself counts for nothing here.
  Object.assign(parts.row, { click: () => assert.fail("the row was clicked, not the saved login around it") });
  Object.assign(saved, { click: () => void parts.row.clicks++ });
  const others = Object.values(parts).filter((part) => part !== parts.row);
  return { parts, password, build: (root: Node) => root.append(saved, password, ...others) };
}
const LOGINS: Options = { about: "about:logins" };

test("about:protections, about:certificate, about:logins, about:studies and about:translations are labelled in the privilegedabout process only, and the two copies of the rule agree", () => {
  for (const name of LISTED_PAGES) {
    const about = `about:${name}`;
    const cases: [Options, boolean][] = [
      [{ about }, true],
      [{ about: `${about}?x=1` }, true],
      [{ about: about.toUpperCase() }, true],
      [{ about: `${about}#%7Bid%7D` }, true],
      [{ about: `${about}x` }, false],
      [{ about: `about:neterror?e=${about}` }, false],
      ...["web", "webIsolated=https://a.example", "extension", "file", "privilegedmozilla"].map((remote_type) => [{ about, remote_type }, false] as [Options, boolean]),
      [{ about, principal: { ...about_principal(about), addonId: "x@y" } }, false],
    ];
    for (const [options, expected] of cases) {
      const run = start_on(options, logins_page().build);
      assert.equal(run.core.content_pages().labels(run.chrome.browser) === name, expected, JSON.stringify(options));
      assert.equal(run.core.page_hints().handles(run.chrome.browser), expected, JSON.stringify(options));
      run.child.ask("collect", { req: 1, inner: 10, kind: name, action: "follow" });
      assert.equal(run.child.sent.at(-1)!.data.error === "not_here", !expected, `the frame script on ${JSON.stringify(options)}`);
    }
    const parent_page = start_on({ about }, logins_page().build);
    parent_page.chrome.browser.isRemoteBrowser = false;
    assert.equal(parent_page.core.content_pages().labels(parent_page.chrome.browser), undefined, `${about} in the parent process`);
  }
});

// The pick of each control of a page, with the user's label keys and then the user's Enter.
async function expect_wait(options: Options, page: () => { parts: Record<string, Node>; build: (root: Node) => void }, at_once: string[], waits: string[]) {
  for (const name of [...at_once, ...waits]) {
    const { parts, build } = page();
    const run = start_on(options, build);
    const { pick } = await labelled(run, 5);
    const target = parts[name]! as Node & { focused: number };
    const acted = () => target.clicks + target.focused;
    assert.equal((await pick(target))?.ok, true, name);
    assert.equal(acted(), at_once.includes(name) ? 1 : 0, `${options.about} ${name} before Enter`);
    if (at_once.includes(name)) continue;
    assert.ok(run.marked(), `${name} has no mark`);
    assert.equal(run.child_picks().length, 0, `${name} reached the page before Enter`);
    run.chrome.press("Enter", { isTrusted: false });
    await run.flush();
    assert.equal(acted(), 0, `${name} took an Enter a script made`);
    run.chrome.clock.now += DWELL_MS;
    run.chrome.press("Enter");
    await run.flush();
    assert.equal(acted(), 1, `${name}: the user's Enter did not act`);
  }
}

test("on about:logins the search box and the list rows act at once, and Copy, Reveal, Edit, Remove, Export, Import, a link and every other control wait for the user's own Enter", () =>
  expect_wait(LOGINS, logins_page, ["filter", "row"], ["copy_password", "reveal", "edit", "remove", "export_all", "import_file", "origin", "help", "username", "sort", "account"]));

test("on about:studies only a plain link acts at once, and on about:translations a field and a select do too, while every button waits", async () => {
  const page = () => {
    const parts = { help: link("https://support.mozilla.org/1/", 20, 20), remove: el("button", 400, 20), copy: el("button", 500, 20), field: el("textarea", 20, 100), picker: el("select", 200, 100) };
    return { parts, build: (root: Node) => root.append(...Object.values(parts)) };
  };
  await expect_wait({ about: "about:studies" }, page, ["help"], ["remove", "copy", "field", "picker"]);
  await expect_wait({ about: "about:translations" }, page, ["help", "field", "picker"], ["remove", "copy"]);
});

test("on about:protections a web link acts at once and a button and the settings link wait, and on about:certificate only a tab acts at once", async () => {
  await expect_wait(
    { about: "about:protections" },
    () => {
      const parts = { help: link("https://support.mozilla.org/1/", 20, 20), close: el("button", 400, 20), manage: el("button", 500, 20), settings: el("p", 20, 100, {}, { role: "link" }) };
      return { parts, build: (root: Node) => root.append(...Object.values(parts)) };
    },
    ["help"],
    ["close", "manage", "settings"],
  );
  await expect_wait(
    { about: "about:certificate?cert=x" },
    () => {
      const parts = { tab: el("button", 20, 20, {}, { role: "tab" }), download: el("a", 200, 20, { href: "data:,-----BEGIN" }, { href: "data:,-----BEGIN", download: "a.pem" }), open: el("a", 400, 20, { href: "about:certificate?cert=y" }, { href: "about:certificate?cert=y" }) };
      return { parts, build: (root: Node) => root.append(...Object.values(parts)) };
    },
    ["tab"],
    ["download", "open"],
  );
  const inner = el("a", 504, 24, { href: "data:,-----BEGIN" }, { href: "data:,-----BEGIN" });
  const run = start_on({ about: "about:certificate" }, (root) => {
    const outer = el("button", 500, 20, { className: "export" });
    outer.append(inner);
    root.append(outer);
  });
  await labelled(run, 6);
  assert.deepEqual(run.rows(6).map(([id]) => id), [run.id_of(6, inner)], "the Export button got a label of its own");
});

const targets_of = (run: Run) => run.child.sent.filter(({ name }) => name === `${PREFIX}targets`).at(-1)!.data;
const every_pair = protocol.PAGE_HINT_ACTIONS.flatMap((action) => [undefined, ...protocol.PAGE_HINT_FILTERS].map((filter) => ({ action, filter })));
const ask_pair = (run: Run, kind: string, { action, filter }: (typeof every_pair)[number]) => {
  run.child.ask("collect", { req: 1, inner: 10, kind, action, ...(filter !== undefined && { filter }) });
  return targets_of(run).error;
};

test("on about:logins the frame script runs only follow and focus, whatever action of the protocol the parent asks", () => {
  const page = (about: string) => {
    const run = start_on({ about }, logins_page().build);
    run.child.lend({ draggable: () => true });
    Object.assign(run.chrome.content, { getComputedStyle: () => ({ overflowX: "auto", overflowY: "auto", scrollSnapType: "x" }) });
    // The password field is the other reason a page is refused.
    for (const node of run.chrome.page_root.children.filter((child) => about !== "about:logins" && child.localName === "input" && child.attrs.get("type") === "password")) node.remove();
    return run;
  };
  const logins = page("about:logins");
  const other = page("about:home");
  const allowed = (run: Run, kind: string) => new Set(every_pair.filter((pair) => ask_pair(run, kind, pair) !== "not_here").map(({ action }) => action));
  assert.deepEqual([...allowed(logins, "logins")].sort(), ["focus", "follow"]);
  const elsewhere = allowed(other, "home");
  for (const action of ["tab", "background", "yank", "window", "hover", "double_click", "download", "copy_text", "copy_html", "copy_selector", "copy_image", "inspect", "grab", "media_mode", "context_menu"]) assert.ok(elsewhere.has(action as never), `${action} runs on no page, so its refusal here shows nothing`);
  for (const action of ["bogus", undefined]) {
    logins.child.ask("collect", { req: 2, inner: 10, kind: "logins", action });
    assert.equal(targets_of(logins).error, "not_here");
  }
});

test("on about:logins an action it does not run opens no session through chrome: a copy, a new tab and a hover label nothing and hold no key", async () => {
  for (const [action, filter] of [["yank", undefined], ["copy_text", "every"], ["copy_html", "every"], ["tab", undefined], ["hover", "buttons"], ["double_click", "buttons"], ["download", "links"]] as const) {
    const run = start_on(LOGINS, logins_page().build);
    run.hint_key();
    assert.equal((await run.collect(5, action, undefined, filter === undefined ? {} : { filter }))?.error, "Hints do not run on this page", action);
    assert.equal(run.page_layers().length, 0);
    assert.equal(run.held(), undefined);
    assert.deepEqual(run.copied, []);
  }
});

test("no password field of about:logins gets a label under any filter, masked or revealed, and no password, email or other page text leaves the frame script", () => {
  for (const shown of [{}, { revealed: true }, { display_type: "text" }]) {
    const { password, build } = logins_page(shown);
    const run = start_on(LOGINS, build);
    Object.assign(run.chrome.content, { getComputedStyle: () => ({ overflowX: "auto", overflowY: "auto", scrollSnapType: "x" }) });
    let labelled_rows = 0;
    for (const pair of every_pair) {
      if (ask_pair(run, "logins", pair) !== undefined) continue;
      const { rows, texts } = targets_of(run) as { rows: number[][]; texts: (string | null)[] };
      labelled_rows += rows.length;
      assert.ok(!rows.some(([, left, top]) => left === password.box.left && top === password.box.top), `${pair.action} ${pair.filter} labelled the password field`);
      for (const text of texts) assert.ok(text === null || ["site.example ada@site.example", "https://site.example", "Search Passwords", "Show password", "Copy", "Edit", "Remove", "Export passwords", "Import from a file"].includes(text), `${pair.action} ${pair.filter} sent ${JSON.stringify(text)}`);
    }
    assert.ok(labelled_rows > 0);
    assert.equal(JSON.stringify(run.child.sent).includes(SECRET), false, "the password left the page");
  }
});

test("on about:logins / finds a row by its site and username, and a pick of a Copy button by its text still waits for Enter", async () => {
  const { parts, build } = logins_page();
  const run = start_on(LOGINS, build, { more_state: PICKER_STATE });
  await labelled(run, 5);
  assert.equal(sent_texts(run).get(run.id_of(5, parts.row)!), "site.example ada@site.example");
  for (const key of ["/", "a", "d", "a"]) run.chrome.press(key);
  assert.equal((await run.pick(5, run.id_of(5, parts.row)!))?.ok, true);
  assert.equal(parts.row.clicks, 1);

  const again = logins_page();
  const copy = start_on(LOGINS, again.build, { more_state: PICKER_STATE });
  await labelled(copy, 6);
  for (const key of ["/", "c", "o", "p"]) copy.chrome.press(key);
  assert.equal((await copy.pick(6, copy.id_of(6, again.parts.copy_password)!))?.ok, true);
  assert.ok(copy.marked());
  assert.equal(again.parts.copy_password.clicks, 0, "a text pick copied with no Enter");
  assert.equal(copy.child_picks().length, 0);
  assert.equal(JSON.stringify(copy.from_module()).includes(SECRET), false);
});

test("a page of the route with a password field is still refused everywhere but on about:logins", () => {
  for (const [about, error] of [["about:home", "login_form"], ["about:protections", "login_form"], ["about:logins", undefined]] as const) {
    const run = start_on({ about }, logins_page().build);
    assert.equal(ask_pair(run, about.slice("about:".length), { action: "follow", filter: undefined }), error, about);
  }
});

test("about:logins, about:protections and about:certificate give no links, whatever scope is asked", async () => {
  for (const name of LISTED_PAGES) {
    const run = links_world({ about: `about:${name}` }, (root) => root.append(text_link("https://saved-site.example/", "Saved", 20, 20)), `about:${name}`);
    for (const scope of ["page", "viewport"]) assert.equal((await run.ask(scope))?.error, NO_LINKS_HERE, `${name} ${scope}`);
    run.child.ask("links", { req: 9, inner: 10, kind: name, scope: "page" });
    assert.deepEqual(run.child.sent.at(-1)!.data, { req: 9, inner: 10, error: "not_here" });
  }
});

test("a mark on Copy of about:logins clicks nothing after the page navigates, the selected login changes or the tab closes", async () => {
  const leaves: Record<string, (run: Run) => void> = {
    navigation: (run) => {
      run.child.fire("pagehide");
      run.chrome.browser.innerWindowID = 11;
      (run.chrome.content.windowGlobalChild as { innerWindowId: number }).innerWindowId = 11;
    },
    // The page names the selected login in its address's fragment.
    "another login": (run) => void ((run.chrome.content.location as { href: string }).href = "about:logins#%7Banother%7D"),
    // A load into another process, whose frame script said nothing.
    "a process change": (run) => {
      run.child.kill();
      run.chrome.browser.innerWindowID = 12;
      run.chrome.browser.fire("DidChangeBrowserRemoteness");
    },
    "a closed tab": (run) => {
      run.chrome.win.fire("TabSelect");
      run.child.kill();
      run.chrome.tabs.selectedBrowser = new Node("browser");
    },
  };
  for (const [what, leave] of Object.entries(leaves)) {
    const { parts, build } = logins_page();
    const run = start_on(LOGINS, build);
    const { pick } = await labelled(run, 5);
    await pick(parts.copy_password);
    assert.ok(run.marked());
    leave(run);
    await run.flush();
    run.chrome.clock.now += DWELL_MS;
    run.chrome.press("Enter");
    await run.flush();
    assert.equal(parts.copy_password.clicks, 0, what);
    assert.equal(run.marked(), false, what);
    assert.equal(run.held(), undefined, what);
  }
  const run = start_on(LOGINS, logins_page().build);
  await labelled(run, 6);
  run.child.kill();
  run.chrome.browser.fire("DidChangeBrowserRemoteness");
  await run.flush();
  assert.equal(run.page_layers().length, 0, "a process change left the labels");
  assert.equal(run.held(), undefined, "a process change left the keys held");
});

test("an older tab of a process still answers a collect, a pick and a links read after a newer tab loaded the script in the same process and closed", async () => {
  const { parts, build } = logins_page();
  const older = start_on(LOGINS, build);
  const links_tab = links_world({}, (root) => root.append(text_link("https://a.example/", "A", 20, 20)));
  const newer = [older, links_tab].map((run) => start_on({ ...LOGINS, shared_global: run.child.global }, logins_page().build));
  for (const run of newer) await labelled(run, 4);
  newer.forEach((run) => run.child.kill());
  const { pick } = await labelled(older, 5);
  assert.equal((await pick(parts.row))?.ok, true);
  assert.equal(parts.row.clicks, 1);
  assert.equal(older.child.listening(), 0);
  assert.deepEqual(await links_tab.pairs("page"), [["https://a.example/", "A"]]);
  // The clear reaches the older tab too.
  older.child.ask("collect", { req: 90, inner: 10, kind: "logins", action: "follow" });
  assert.ok(older.child.listening() > 0);
  older.child.ask("clear", { inner: 10, session: 90 });
  assert.equal(older.child.listening(), 0);
});

test("a frame script that loaded twice in a tab answers once and clicks a pick once", async () => {
  for (const name of ["row", "copy_password"] as const) {
    const { parts, build } = logins_page();
    const run = start_on(LOGINS, build);
    run.child.load_again();
    const { pick } = await labelled(run, 5);
    assert.equal(run.child.sent.filter((message) => message.name === `${PREFIX}targets`).length, 1);
    assert.equal((await pick(parts[name]))?.ok, true);
    run.chrome.clock.now += DWELL_MS;
    if (name === "copy_password") run.chrome.press("Enter");
    await run.flush();
    assert.equal(parts[name].clicks, 1, name);
    assert.equal(run.child.sent.filter((message) => message.name === `${PREFIX}picked`).length, 1);
    assert.equal(run.child.listening(), 0);
  }
});

test("a frame script that loads in a parent-process tab before the tab has a message manager files its page rules and answers nothing, and a reload after the manager appears answers once", async () => {
  const { parts, build } = logins_page();
  const run = start_on({ ...LOGINS, parent_tab: true }, build);
  assert.equal(typeof (run.child.global.desertfox_content_page_rules as { page_of?: unknown } | undefined)?.page_of, "function");
  assert.equal(run.child.listening(), 0);
  // `listening` counts DOM listeners only: the copy still holds its message listeners, so ask it directly and look at what it sent.
  run.child.ask("collect", { req: 1, inner: 10, kind: "logins", action: "follow" });
  await run.flush();
  assert.equal(run.child.sent.length, 0, "a copy loaded before the manager answered");
  run.child.docShell.messageManager = {};
  run.child.load_again();
  const { pick } = await labelled(run, 5);
  assert.equal(run.child.sent.filter((message) => message.name === `${PREFIX}targets`).length, 1);
  assert.equal((await pick(parts.row))?.ok, true);
  assert.equal(parts.row.clicks, 1);
});

// The PDF viewer and Reader View, whose page code is off: no hint row labels them, and the frame script reads their links after it checks the document's own principal.
const viewer_principal = (spec: string): Principal => ({ isContentPrincipal: true, isSystemPrincipal: false, addonId: "", asciiHost: "", spec, schemeIs: () => false });
function viewer_world(kind: "pdf" | "reader", build: (root: Node) => void, patch: { principal?: Principal; address?: string; type?: string } = {}) {
  const reader_address = "about:reader?url=https%3A%2F%2Fa.example%2Fpost";
  const options: Options =
    kind === "pdf"
      ? { remote_type: "file", principal: patch.principal ?? viewer_principal("resource://pdf.js/web/viewer.html") }
      : { about: patch.address ?? reader_address, remote_type: "web", principal: patch.principal ?? viewer_principal(reader_address) };
  const run = links_world(options, build, kind === "pdf" ? "file:///tmp/a.pdf" : (patch.address ?? reader_address));
  Object.assign(run.chrome.browser, kind === "pdf" ? { documentContentType: patch.type ?? "application/pdf", currentURI: { scheme: "file", spec: "file:///tmp/a.pdf" } } : { currentURI: { scheme: "about", spec: patch.address ?? reader_address } });
  return run;
}

test("the PDF viewer gives the links of its annotation layer, and not its toolbar or a link to its own page", async () => {
  const toolbar = text_link("https://support.mozilla.org/kb/pdf", "Learn more", 20, 20);
  const own_page = text_link("file:///tmp/a.pdf#page=2", "Page 2", 20, 60);
  const annotation = text_link("https://example.org/from-the-pdf", "", 20, 100);
  const run = viewer_world("pdf", (root) => {
    const layer = el("div", 0, 90, { className: "annotationLayer" });
    layer.append(own_page, annotation);
    root.append(toolbar, layer);
  });
  assert.deepEqual(await run.pairs("page"), [["https://example.org/from-the-pdf", ""]]);
  assert.deepEqual(await run.pairs("viewport"), [["https://example.org/from-the-pdf", ""]]);
});

test("Reader View gives the links of the article, absolute, without the ones to its own page, a mail link or a repeat", async () => {
  const run = viewer_world("reader", (root) =>
    root.append(text_link("https://a.example/post", "a.example", 20, 20), text_link("https://a.example/more?x=1", "More", 20, 60), text_link("about:reader?url=https%3A%2F%2Fa.example%2Fpost#sec", "Section", 20, 100), text_link("mailto:a@b.c", "Mail", 20, 140), text_link("https://a.example/more?x=1", "More again", 20, 180)),
  );
  assert.deepEqual(await run.pairs("page"), [["https://a.example/post", "a.example"], ["https://a.example/more?x=1", "More"]]);
});

test("a PDF whose browser the restricted list labels still gives its links", async () => {
  const run = links_world({ host: "addons.mozilla.org" }, (root) => root.append(text_link("https://a.example/", "A", 20, 20)));
  Object.assign(run.chrome.browser, { documentContentType: "application/pdf", currentURI: { scheme: "https", spec: "https://addons.mozilla.org/a.pdf" } });
  Object.assign(run.chrome.page, { nodePrincipal: viewer_principal("resource://pdf.js/web/viewer.html") });
  assert.deepEqual(await run.pairs("page"), [], "the frame script found no annotation layer, so no links, and no notice");
});

test("a page that only claims to be the PDF viewer or Reader View gives the notice", async () => {
  const build = (root: Node) => root.append(text_link("https://a.example/", "A", 20, 20));
  const web_pdf = viewer_world("pdf", build, { principal: web_principal("example.com") });
  assert.equal((await web_pdf.ask("page"))?.error, NO_LINKS_HERE, "a web page that sent the PDF content type");
  const system_pdf = viewer_world("pdf", build, { principal: { ...viewer_principal("resource://pdf.js/web/viewer.html"), isSystemPrincipal: true } });
  assert.equal((await system_pdf.ask("page"))?.error, NO_LINKS_HERE, "a system principal");
  const not_pdf = viewer_world("pdf", build, { type: "text/html" });
  assert.equal((await not_pdf.ask("page"))?.error, NO_LINKS_HERE, "a document that is not a PDF");
  const web_reader = viewer_world("reader", build, { principal: web_principal("example.com") });
  assert.equal((await web_reader.ask("page"))?.error, NO_LINKS_HERE, "an about:reader address under a web principal");
  const extension_reader = viewer_world("reader", build, { principal: { ...viewer_principal("about:reader?url=x"), addonId: "other@example" } });
  assert.equal((await extension_reader.ask("page"))?.error, NO_LINKS_HERE, "an extension's principal");
});

test("a page the content route does not label, an account host, a page that changed and a tab that is not selected give the notice or a refusal and no links", async () => {
  const build = (root: Node) => root.append(text_link("https://a.example/", "A", 20, 20));
  assert.deepEqual(await links_world({ host: "example.com" }, build).ask("page"), { v: 1, reply_to: "r0", ok: false, error: NO_LINKS_HERE }, "a web page the route never labels");
  assert.equal((await links_world({ host: "accounts.firefox.com" }, build).ask("page"))?.error, NO_LINKS_HERE);
  assert.equal((await links_world({ about: "about:logins", remote_type: "web" }, build).ask("page"))?.error, NO_LINKS_HERE);
  const run = links_world({}, build);
  run.chrome.browser.innerWindowID = 11;
  assert.equal((await run.ask("page"))?.error, "The page changed", "a document that is not the one the frame script has");
  const other = links_world({}, build);
  Object.assign(other.chrome.tabs, { selectedTab: {} });
  assert.equal((await other.ask("page"))?.error, "The tab that asked is no longer selected");
});

test("a frame script that sends too much, junk or a bad address is capped again by the module", async () => {
  const build = (root: Node) => root.append(text_link("https://a.example/", "A", 20, 20));
  const run = links_world({}, build);
  run.child.tamper.with = (message) => {
    if (message.name !== `${PREFIX}linked`) return message;
    const pairs = [...Array.from({ length: 700 }, (_, index) => [`https://a.example/${index}`, "t"]), ["javascript:alert(1)", "x"], [3, "x"], "junk", ["about:config", "x"]];
    return { name: message.name, data: { ...message.data, pairs } };
  };
  assert.equal((await run.pairs("page")).length, 500);
  run.child.tamper.with = (message) => (message.name === `${PREFIX}linked` ? { name: message.name, data: { ...message.data, pairs: "not a list" } } : message);
  assert.equal((await run.ask("page"))?.error, "The page changed");
  run.child.tamper.with = (message) => (message.name === `${PREFIX}linked` ? { name: message.name, data: { ...message.data, pairs: [["https://a.example/", "x".repeat(100_000)]] } } : message);
  assert.equal((await run.ask("page"))?.error, "The page changed", "a reply over 64 KB counts as no reply");
});

test("the frame script's links reply refuses a page its own copy of the rule does not label", () => {
  const run = start_on({ host: "example.com", remote_type: "web", pref: "" }, (root) => root.append(text_link("https://a.example/", "A", 20, 20)), { files: [PAGE_LINKS_FILE] });
  run.child.ask("links", { req: 1, inner: 10, kind: "restricted", scope: "page" });
  assert.deepEqual(run.child.sent.at(-1)!.data, { req: 1, inner: 10, error: "not_here" });
  run.child.ask("links", { req: 2, inner: 10, kind: "restricted", scope: "everything" });
  assert.deepEqual(run.child.sent.at(-1)!.data, { req: 2, inner: 10, error: "changed" });
  run.child.ask("links", { req: 3, inner: 99, kind: "restricted", scope: "page" });
  assert.deepEqual(run.child.sent.at(-1)!.data, { req: 3, inner: 99, error: "changed" });
});

test("the frame script counts the list in UTF-8 bytes, so a page of wide text stays under chrome's 64 KB reply limit", async () => {
  // 400 links with 80 CJK characters each: about 46,000 UTF-16 units, under 60,000, but about 110,000 UTF-8 bytes.
  const wide = Array.from({ length: 400 }, (_, index) => text_link(`https://a.example/${index}`, "\u6f22".repeat(80), 20, 20));
  const run = links_world({}, (root) => root.append(...wide));
  const pairs = await run.pairs("page");
  assert.ok(pairs.length > 100 && pairs.length < 400, `${pairs.length} links`);
  assert.ok(new TextEncoder().encode(JSON.stringify(run.child.sent.at(-1)!.data)).length <= 65536);
});

// Hover, double click and download (`hx`) on a restricted host.

const saves_of = (run: Run) => {
  const saves: unknown[][] = [];
  Object.assign(run.chrome.win, { saveURL: (...args: unknown[]) => void saves.push(args) });
  return saves;
};

test("a hover on a restricted host sends the pointer events from the frame script at once, with no click, no mark and no Enter, even on a button", async () => {
  const { parts, build } = listing();
  const run = start_on({}, build);
  const { pick } = await labelled(run, 5, "hover", { filter: "buttons" });
  assert.equal((await pick(parts.rating))?.ok, true);
  assert.deepEqual(parts.rating.dispatched, ["pointerover:0", "mouseover:0", "pointerenter:0", "mouseenter:0", "pointermove:0", "mousemove:0"]);
  assert.equal(parts.rating.clicks, 0);
  assert.equal(run.marked(), false, "a hover waited for Enter");
  assert.deepEqual(run.child_picks().map(({ confirmed }) => confirmed), [false]);
  assert.equal(run.held(), undefined);
});

test("a context menu pick on a restricted host sends one real right click from the frame script's window at the center, at once, with no event of the page's own and no Enter", async () => {
  const { parts, build } = listing();
  const run = start_on({}, build);
  const sent: unknown[][] = [];
  Object.assign(run.chrome.content, { synthesizeMouseEvent: (...args: unknown[]) => void sent.push(args) });
  const { pick } = await labelled(run, 5, "context_menu", { filter: "buttons" });
  assert.equal((await pick(parts.rating))?.ok, true);
  const { left, top, width, height } = parts.rating.box;
  assert.deepEqual(JSON.parse(JSON.stringify(sent)), [["contextmenu", left + width / 2, top + height / 2, { button: 2, buttons: 0, clickCount: 1, modifiers: 0 }, { isDOMEventSynthesized: false, isWidgetEventSynthesized: false }]]);
  assert.deepEqual(parts.rating.dispatched, []);
  assert.equal(parts.rating.clicks, 0);
  assert.equal(run.marked(), false, "a menu waited for Enter");
  assert.equal(run.held(), undefined);
});

test("a context menu on the links filter labels an .xpi link too, and the pick opens the menu and follows nothing", async () => {
  const { parts, build } = listing();
  const run = start_on({}, build);
  const sent: unknown[][] = [];
  Object.assign(run.chrome.content, { synthesizeMouseEvent: (...args: unknown[]) => void sent.push(args) });
  const { pick } = await labelled(run, 5, "context_menu", { filter: "links" });
  assert.equal((await pick(parts.install))?.ok, true);
  assert.equal(sent.length, 1);
  assert.equal(parts.install.clicks, 0);
  assert.deepEqual(parts.install.dispatched, []);
  assert.equal(run.marked(), false);
});

test("a context menu pick on a restricted host whose target is covered or whose window cannot send the event says gone and sends nothing", async () => {
  const { parts, build } = listing();
  const run = start_on({}, build);
  const sent: unknown[][] = [];
  Object.assign(run.chrome.content, { synthesizeMouseEvent: (...args: unknown[]) => void sent.push(args) });
  const { pick } = await labelled(run, 5, "context_menu", { filter: "buttons" });
  parts.rating.setAttribute("covered", "");
  assert.equal((await pick(parts.rating))?.ok, false);
  const other = listing();
  const quiet = start_on({}, other.build);
  const second = await labelled(quiet, 6, "context_menu", { filter: "buttons" });
  assert.equal((await second.pick(other.parts.rating))?.ok, false);
  assert.deepEqual(sent, []);
});

test("a double click on a restricted host marks even a field that acts at once, and the frame script sends the two clicks only after the user's own Enter", async () => {
  const { parts, build } = listing();
  const run = start_on({}, build);
  const { pick } = await labelled(run, 5, "double_click", { filter: "inputs" });
  assert.equal((await pick(parts.search))?.ok, true);
  assert.equal(parts.search.dispatched.length, 0);
  assert.ok(run.marked(), "a double click on a field acted at once");
  assert.equal(run.child_picks().length, 0, "the mark asked the frame script before Enter");
  run.chrome.press("Enter", { isTrusted: false });
  run.chrome.clock.now += DWELL_MS;
  run.chrome.press("Enter", { isTrusted: false });
  await run.flush();
  assert.equal(parts.search.dispatched.length, 0);
  run.chrome.press("Enter");
  await run.flush();
  assert.deepEqual(run.child_picks().map(({ confirmed }) => confirmed), [true]);
  assert.deepEqual(parts.search.dispatched, ["pointerover:0", "mouseover:0", "pointerenter:0", "mouseenter:0", "pointerdown:0", "mousedown:1", "pointerup:0", "mouseup:1", "click:1", "pointerdown:0", "mousedown:2", "pointerup:0", "mouseup:2", "click:2", "dblclick:2"]);
  assert.equal(parts.search.clicks, 0);
});

test("the frame script runs a double click or a download only with confirmed: true, whatever chrome sends", () => {
  const { parts, build } = listing();
  for (const [action, filter, part] of [["double_click", "buttons", parts.rating], ["double_click", "inputs", parts.search], ["download", "links", parts.other], ["download", "links", parts.install]] as const) {
    const run = start_on({}, build);
    run.child.ask("collect", { req: 3, inner: 10, kind: "restricted", action, filter });
    const rows = run.child.sent.at(-1)!.data.rows as number[][];
    const row = rows.find((each) => each[1] === part.box.left && each[2] === part.box.top)!;
    assert.ok(row, `${action} ${filter} did not label the target`);
    run.child.ask("pick", { req: 4, inner: 10, session: 3, id: row[0], confirmed: false });
    assert.deepEqual(run.child.sent.at(-1)!.data, { req: 4, inner: 10, ok: false, error: "needs_enter" }, `${action} ${filter}`);
    assert.equal(part.dispatched.length, 0, `${action} ${filter} sent events with no Enter`);
  }
});

test("a download on a restricted host waits for Enter, then saves the address the frame script brings, which takes an install link and a link that downloads, and only a web address", async () => {
  const { parts, build } = listing();
  const run = start_on({}, build);
  const saves = saves_of(run);
  const { pick } = await labelled(run, 5, "download", { filter: "links" });
  assert.ok(run.id_of(5, parts.install), "a link to a file got no label");
  assert.equal(run.id_of(5, parts.rating), undefined, "a button was labelled");
  assert.equal((await pick(parts.install))?.ok, true);
  assert.equal(saves.length, 0, "a download saved before the Enter");
  assert.ok(run.marked());
  run.chrome.clock.now += DWELL_MS;
  run.chrome.press("Enter");
  await run.flush();
  assert.equal(saves.length, 1);
  assert.deepEqual([saves[0]![0], saves[0]![5], saves[0]![9]], ["https://addons.mozilla.org/firefox/downloads/file/1/x.xpi", true, false]);
  assert.deepEqual(plain(saves[0]![10]), { null_principal: { userContextId: 0, privateBrowsingId: 0 } });
  assert.equal(parts.install.clicks, 0, "a download clicked the link");

  for (const href of ["javascript:alert(1)", "data:text/html,x", "about:config", "file:///etc/passwd", "https://a.test/ x"]) {
    const tampered = start_on({}, listing().build);
    const tampered_saves = saves_of(tampered);
    tampered.child.tamper.with = (message) => (message.name === `${PREFIX}picked` && message.data.ok === true ? { name: message.name, data: { ...message.data, href } } : message);
    const picked = await labelled(tampered, 6, "download", { filter: "links" });
    await picked.pick(tampered.chrome.page_root.children[0]!);
    tampered.chrome.clock.now += DWELL_MS;
    tampered.chrome.press("Enter");
    await tampered.flush();
    assert.equal(tampered_saves.length, 0, `${href} was saved`);
  }
});

test("a download of an image takes its web address, and a download saves nothing when the tab shows another page by the Enter", async () => {
  const pic = el("img", 20, 20, { currentSrc: "https://addons.mozilla.org/p.png", src: "https://addons.mozilla.org/p.png" });
  const run = start_on({}, (root) => root.append(pic));
  const saves = saves_of(run);
  const { pick } = await labelled(run, 5, "download", { filter: "images" });
  assert.equal((await pick(pic))?.ok, true);
  run.chrome.clock.now += DWELL_MS;
  run.chrome.press("Enter");
  await run.flush();
  assert.deepEqual(saves.map(([address]) => address), ["https://addons.mozilla.org/p.png"]);
});

test("a download of an image saves nothing when the image swapped its source between the mark and the Enter", async () => {
  const pic = el("img", 20, 20, { currentSrc: "https://addons.mozilla.org/p.png", src: "https://addons.mozilla.org/p.png" });
  const run = start_on({}, (root) => root.append(pic));
  const saves = saves_of(run);
  const { pick } = await labelled(run, 5, "download", { filter: "images" });
  assert.equal((await pick(pic))?.ok, true);
  Object.assign(pic, { currentSrc: "https://addons.mozilla.org/other.png", src: "https://addons.mozilla.org/other.png" });
  run.chrome.clock.now += DWELL_MS;
  run.chrome.press("Enter");
  await run.flush();
  assert.equal(saves.length, 0);
});

// Text copies (`ht`) on a restricted host: the frame script reads the text and chrome copies it, the typed label having been checked in chrome.

const TAIL = "TAIL-OF-THE-PAGE-TEXT";
const LONG_TEXT = `${"a line of the page that is long enough ".repeat(3)}${TAIL}`;
const prose = (left: number, top: number, text = LONG_TEXT, props: Record<string, unknown> = {}) => el("p", left, top, { text, outerHTML: `<p>${text}</p>`, ...props });

test("a text copy on a restricted host reads the text, markup or selector in the frame script, copies it in chrome without Enter, and sends nothing of it to the extension", async () => {
  for (const [action, expected] of [["copy_text", LONG_TEXT], ["copy_html", `<p>${LONG_TEXT}</p>`], ["copy_selector", "#note"]] as const) {
    const note = prose(20, 20, LONG_TEXT, { id: "note" });
    const run = start_on({}, (root) => root.append(note, prose(20, 80, "another box of text")));
    const { pick } = await labelled(run, 5, action, { filter: "every" });
    assert.equal((await pick(note))?.ok, true, action);
    assert.deepEqual(run.copied, [expected], action);
    assert.equal(run.marked(), false, "a copy waited for Enter");
    assert.equal(run.chrome.opened.length, 0);
    assert.equal(JSON.stringify(run.from_module()).includes(TAIL), false, `${action} sent the text to the extension`);
    assert.equal(run.held(), undefined);
  }
});

test("a text copy on a restricted host is refused in chrome without the typed label, and nothing reaches the clipboard", async () => {
  for (const action of ["copy_text", "copy_html", "copy_selector"]) {
    const note = prose(20, 20);
    const run = start_on({}, (root) => root.append(note));
    const { pick } = await labelled(run, 5, action, { filter: "every" });
    const picked = await pick(note, false);
    assert.equal(picked?.ok, false, action);
    assert.equal(picked?.error, "The keys typed do not name this hint");
    assert.deepEqual(run.copied, []);
    assert.equal(run.child_picks().length, 0, "chrome asked the frame script for a pick nobody typed");
  }
});

test("the frame script cuts a copy to 64 KB of UTF-8 at a whole character, and a reply a compromised content process makes too big, empty or not text copies nothing", async () => {
  for (const [text, bytes] of [["x".repeat(100_000), 65536], ["€".repeat(30_000), 65535], ["\u0001".repeat(70_000), 65536]] as const) {
    const big = prose(20, 20, text);
    const run = start_on({}, (root) => root.append(big));
    const { pick } = await labelled(run, 5, "copy_text", { filter: "every" });
    assert.equal((await pick(big))?.ok, true, `${bytes}`);
    assert.equal(new TextEncoder().encode(run.copied[0]!).length, bytes);
  }
  for (const text of ["y".repeat(65537), "", 7, { x: 1 }, ["a"]]) {
    const note = prose(20, 20);
    const run = start_on({}, (root) => root.append(note));
    run.child.tamper.with = (message) => (message.name === `${PREFIX}picked` && message.data.ok === true ? { name: message.name, data: { ...message.data, text } } : message);
    const { pick } = await labelled(run, 6, "copy_text", { filter: "every" });
    const picked = await pick(note);
    assert.equal(picked?.ok, false, JSON.stringify(text).slice(0, 20));
    assert.deepEqual(run.copied, []);
    assert.equal(JSON.stringify(picked).includes("yyyy"), false);
  }
});

test("a box that holds a password field or has no text copies nothing on a restricted host, with a fixed reason, and a text copy goes only with every", async () => {
  const blank = el("div", 20, 100, { text: "   ", outerHTML: "<div>   </div>" });
  const run = start_on({}, (root) => root.append(blank, el("button", 300, 100)));
  const { pick } = await labelled(run, 5, "copy_text", { filter: "every" });
  assert.equal((await pick(blank))?.error, "There is nothing to copy");
  assert.deepEqual(run.copied, []);
  // The collect refuses a page with a password field, so this box is reached by a page that grew one after the collect.
  const target = el("div", 20, 20, { text: "label", outerHTML: '<div><input type="password" value="hunter2"></div>' });
  const grown = start_on({}, (root) => root.append(target));
  const second = await labelled(grown, 6, "copy_html", { filter: "every" });
  target.append(el("input", 20, 40, { type: "password" }, { type: "password" }));
  assert.equal((await second.pick(target))?.error, "This target holds a password field");
  assert.deepEqual(grown.copied, []);

  for (const action of ["copy_text", "copy_html", "copy_selector"]) {
    for (const filter of [undefined, "links", "images", "buttons", "prose", "inputs"]) {
      const refused = start_on({}, (root) => root.append(prose(20, 20), el("button", 200, 20)));
      assert.equal(refused.hint_key(), true);
      assert.equal((await refused.collect(5, action, undefined, filter === undefined ? {} : { filter }))?.ok, false, `${action} ${filter}`);
    }
  }
});

test("on a restricted host a copy of a box with a password field in a template is refused, and the copied text is trimmed", async () => {
  for (const action of ["copy_text", "copy_html"]) {
    const content = new Node("#fragment");
    content.append(el("input", 0, 0, { type: "password" }, { type: "password" }));
    const target = el("div", 20, 20, { text: "label", outerHTML: "<div><template><input type=password></template></div>" });
    const run = start_on({}, (root) => root.append(target));
    const { pick } = await labelled(run, 5, action, { filter: "every" });
    target.append(el("template", 0, 0, { content }));
    assert.equal((await pick(target))?.error, "This target holds a password field", action);
    assert.deepEqual(run.copied, []);
  }
  const padded = prose(20, 20, "  \n a padded box \n ");
  const run = start_on({}, (root) => root.append(padded));
  const { pick } = await labelled(run, 6, "copy_text", { filter: "every" });
  assert.equal((await pick(padded))?.ok, true);
  assert.deepEqual(run.copied, ["a padded box"]);
});

// The picture copy of `ht` on a restricted host: the frame script draws a loaded image of the page's own origin and sends the PNG to chrome, which puts it on the clipboard. Nothing of it goes to the extension.

const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4, 5]);
const OWN_ORIGIN = "https://addons.mozilla.org/";

// An image with the request the frame script reads its origin from. `origin` is where the pixels came from, `cors` is the CORS mode of the request (0 none, 1 anonymous, 2 with credentials).
const picture = (left: number, top: number, { origin = OWN_ORIGIN, cors = 0, redirected = false, ...props }: { origin?: string; cors?: number; redirected?: boolean } & Record<string, unknown> = {}) =>
  el("img", left, top, { currentSrc: `${origin}p.png`, complete: true, naturalWidth: 40, naturalHeight: 30, getRequest: () => ({ CORSMode: cors, hadCrossOriginRedirects: redirected, imagePrincipal: { spec: origin } }), ...props });

// A page document that makes canvases, and a parent that writes images. `drawn` lists the canvases and `written` what reached the clipboard.
function picture_run(build: (root: Node) => void, png: () => Buffer = () => PNG_BYTES, options: Options = {}) {
  const run = start_on(options, build);
  const contexts: unknown[] = [];
  const drawn: { width: number; height: number; from: unknown }[] = [];
  const written: unknown[] = [];
  const decoded: ArrayBuffer[] = [];
  const principal = (run.chrome.page as unknown as { nodePrincipal: Record<string, unknown> }).nodePrincipal;
  principal.subsumes = (other: { spec: string }) => other.spec === principal.spec;
  Object.assign(run.chrome.page, {
    createElement: () => {
      const entry = { width: 0, height: 0, from: undefined as unknown };
      drawn.push(entry);
      return Object.assign(entry, { getContext: () => ({ drawImage: (from: unknown) => void (entry.from = from) }), toDataURL: () => `data:image/png;base64,${png().toString("base64")}` });
    },
  });
  const { classes, interfaces } = run.firefox.Components;
  classes["@mozilla.org/image/tools;1"] = { getService: () => ({ decodeImageFromArrayBuffer: (buffer: ArrayBuffer) => (decoded.push(buffer), { decoded: true, width: 40, height: 30 }) }) };
  classes["@mozilla.org/widget/transferable;1"] = {
    createInstance: () => {
      const transferable = { init: (context: unknown) => void contexts.push(context), addDataFlavor: () => undefined, set: undefined as unknown, setTransferData: (flavor: string, image: unknown) => void (transferable.set = { flavor, image }) };
      return transferable;
    },
  };
  Object.assign(interfaces, { nsITransferable: {}, nsIClipboard: { kGlobalClipboard: 0 }, imgITools: {} });
  Object.assign(run.firefox.Services, { clipboard: { setData: (transferable: { set: unknown }) => void written.push(transferable.set) } });
  return { run, drawn, written, decoded, contexts };
}

test("a picture copy on a restricted host draws the page's own image in the frame script, writes the PNG to the clipboard in chrome, and sends nothing of it to the extension", async () => {
  const own = picture(20, 20);
  const data = picture(200, 20, { currentSrc: "data:image/png;base64,AAAA" });
  const loading = picture(20, 80, { complete: false });
  const { run, drawn, written, decoded } = picture_run((root) => root.append(own, data, loading, el("p", 200, 80, { text: "text" })));
  const { pick } = await labelled(run, 5, "copy_image", { filter: "images" });
  assert.deepEqual(run.rows(5).map(([id]) => id).sort(), [run.id_of(5, own)!, run.id_of(5, data)!].sort(), "an unloaded image or a text box was labelled");
  assert.equal((await pick(own))?.ok, true);
  assert.deepEqual(drawn.map(({ width, height, from }) => [width, height, from === own]), [[40, 30, true]]);
  assert.deepEqual(written, [{ flavor: "image/png", image: { decoded: true, width: 40, height: 30 } }]);
  assert.deepEqual([...Buffer.from(decoded[0]!)], [...PNG_BYTES]);
  assert.deepEqual(run.copied, []);
  assert.equal(run.marked(), false, "a picture copy waited for Enter");
  assert.equal(run.chrome.opened.length, 0);
  assert.equal(JSON.stringify(run.from_module()).includes(PNG_BYTES.toString("base64")), false, "the pixels went to the extension");
  assert.equal(run.held(), undefined);
});

test("a picture copy on a restricted host refuses an image of another site, lets one in that a CORS request let in, and never draws the refused one", async () => {
  for (const [name, props, ok] of [["another site", { origin: "https://cdn.example.test/" }, false], ["CORS anonymous", { origin: "https://cdn.example.test/", cors: 1 }, true], ["CORS with credentials", { origin: "https://cdn.example.test/", cors: 2 }, true], ["a CORS mode this code does not know", { origin: "https://cdn.example.test/", cors: 3 }, false], ["the same site", {}, true], ["the same site after a cross-origin redirect", { redirected: true }, false], ["CORS after a cross-origin redirect", { cors: 1, redirected: true }, true]] as const) {
    const pic = picture(20, 20, props);
    const { run, drawn, written } = picture_run((root) => root.append(pic));
    const { pick } = await labelled(run, 5, "copy_image", { filter: "images" });
    const picked = await pick(pic);
    assert.equal(picked?.ok, ok, name);
    assert.equal(written.length, ok ? 1 : 0, name);
    assert.equal(drawn.length, ok ? 1 : 0, `${name}: the refused image was drawn`);
    if (!ok) assert.equal(picked?.error, "The image is from another site, so it cannot be copied");
  }
  const failing = picture(20, 20, { getRequest: () => null });
  const { run, written } = picture_run((root) => root.append(failing));
  const { pick } = await labelled(run, 6, "copy_image", { filter: "images" });
  assert.equal((await pick(failing))?.ok, false, "an image with no request was drawn");
  assert.deepEqual(written, []);
});

test("a picture copy on a restricted host is refused in chrome without the typed label, goes only with the images filter and never repeats", async () => {
  const pic = picture(20, 20);
  const { run, written } = picture_run((root) => root.append(pic, picture(200, 20)));
  const { pick } = await labelled(run, 5, "copy_image", { filter: "images", rapid: 1 });
  const refused = await pick(pic, false);
  assert.equal(refused?.error, "The keys typed do not name this hint");
  assert.equal(run.child_picks().length, 0, "chrome asked the frame script for a pick nobody typed");
  assert.deepEqual(written, []);

  for (const filter of [undefined, "links", "every", "buttons", "prose"]) {
    const other = picture_run((root) => root.append(picture(20, 20), el("button", 200, 20)));
    assert.equal(other.run.hint_key(), true);
    assert.equal((await other.run.collect(6, "copy_image", undefined, filter === undefined ? {} : { filter }))?.ok, false, `copy_image ${filter}`);
  }
  const single = picture(20, 20);
  const once = picture_run((root) => root.append(single, picture(200, 20)));
  const rapid = await labelled(once.run, 7, "copy_image", { filter: "images", rapid: 1 });
  assert.equal((await rapid.pick(single))?.ok, true);
  assert.equal(once.run.held(), undefined, "a picture copy stayed open as a rapid session");
});

test("the frame script refuses a picture over 16 million pixels or a PNG over 8 MB, and chrome refuses a reply a compromised content process makes too big or not base64", async () => {
  const big = picture(20, 20, { naturalWidth: 5000, naturalHeight: 5000 });
  const huge = picture_run((root) => root.append(big));
  const first = await labelled(huge.run, 5, "copy_image", { filter: "images" });
  assert.equal((await first.pick(big))?.error, "The image is too large to copy");
  assert.deepEqual(huge.drawn, [], "a picture over the pixel cap was drawn");

  const heavy = picture(20, 20);
  const over = picture_run((root) => root.append(heavy), () => Buffer.alloc(8 * 1024 * 1024 + 1, 7));
  const second = await labelled(over.run, 6, "copy_image", { filter: "images" });
  assert.equal((await second.pick(heavy))?.error, "The image is too large to copy");
  assert.deepEqual(over.written, []);

  const exact = picture(20, 20);
  const at_cap = picture_run((root) => root.append(exact), () => Buffer.alloc(8 * 1024 * 1024, 7));
  const third = await labelled(at_cap.run, 7, "copy_image", { filter: "images" });
  assert.equal((await third.pick(exact))?.ok, true, "a PNG of exactly 8 MB was refused");
  assert.equal(at_cap.written.length, 1);

  for (const png of ["x".repeat(11_184_813), "not base64!", "", 7, { x: 1 }]) {
    const pic = picture(20, 20);
    const forged = picture_run((root) => root.append(pic));
    forged.run.child.tamper.with = (message) => (message.name === `${PREFIX}picked` && message.data.ok === true ? { name: message.name, data: { ...message.data, png } } : message);
    const { pick } = await labelled(forged.run, 8, "copy_image", { filter: "images" });
    const picked = await pick(pic);
    assert.equal(picked?.ok, false, JSON.stringify(png).slice(0, 20));
    assert.deepEqual(forged.written, []);
  }
});

// The frames filter of `hint_frames` on a restricted host: the `iframe` elements of the top document. The frame script focuses the frame element, sends the pointer events to it, or hands chrome its `src` once.
const frame_of = (left: number, top: number, src: string) => el("iframe", left, top, { src });

test("on a restricted host the frames filter labels the iframes, a focus lands on the iframe element with no tabindex, and a hover sends the pointer events to the iframe and clicks nothing", async () => {
  const embed = frame_of(20, 20, "https://embed.test/player");
  const blank = frame_of(20, 200, "about:blank");
  const { parts } = listing();
  const build = (root: Node) => root.append(embed, blank, parts.rating);
  const focus_run = start_on({}, build);
  const focusing = await labelled(focus_run, 5, "focus", { filter: "frames" });
  assert.deepEqual(focus_run.rows(5).map(([id]) => id).sort(), [focus_run.id_of(5, embed)!, focus_run.id_of(5, blank)!].sort(), "only the frames got a label");
  assert.equal((await focusing.pick(embed))?.ok, true);
  assert.deepEqual([embed.focused, embed.getAttribute("tabindex"), embed.clicks], [1, null, 0]);

  const hover_run = start_on({}, build);
  const hovering = await labelled(hover_run, 6, "hover", { filter: "frames" });
  assert.equal((await hovering.pick(blank))?.ok, true);
  assert.deepEqual(blank.dispatched, ["pointerover:0", "mouseover:0", "pointerenter:0", "mouseenter:0", "pointermove:0", "mousemove:0"]);
  assert.deepEqual([blank.clicks, hover_run.marked()], [0, false]);
});

test("on a restricted host a copy of a frame labels only the iframes with a web address, hands chrome that address once, and refuses a frame whose address changed after the label", async () => {
  const embed = frame_of(20, 20, "https://embed.test/player");
  const blank = frame_of(20, 200, "about:blank");
  const run = start_on({}, (root) => root.append(embed, blank));
  const { pick } = await labelled(run, 5, "yank", { filter: "frames" });
  assert.deepEqual(run.rows(5).map(([id]) => id), [run.id_of(5, embed)!], "a frame with no web address got a label");
  assert.equal((await pick(embed))?.ok, true);
  assert.deepEqual(run.copied, []);
  const kept = (from: typeof run, tag: number) => (from.firefox.Services.desertfox_browser_module as { take_picked_links(tag: number, tab?: unknown): unknown }).take_picked_links(tag, from.chrome.tabs.selectedTab);
  assert.deepEqual(plain(kept(run, 5)), [["https://embed.test/player", ""]]);

  const swapped = frame_of(20, 20, "https://embed.test/player");
  const other = start_on({}, (root) => root.append(swapped));
  const again = await labelled(other, 6, "yank", { filter: "frames" });
  swapped.src = "https://elsewhere.test/";
  assert.equal((await again.pick(swapped))?.ok, false, "the copy took an address that was not the one labelled");
  assert.equal(kept(other, 6), undefined);
});

test("the frame script takes the frames filter with a focus, a hover and a copy only", async () => {
  const run = start_on({}, (root) => root.append(frame_of(20, 20, "https://embed.test/player")));
  for (const action of ["follow", "tab", "background", "window", "double_click", "download", "copy_text", "copy_html", "copy_selector", "copy_image"]) {
    run.child.ask("collect", { req: 99, inner: 10, kind: "restricted", action, filter: "frames" });
    await run.flush();
    assert.equal(run.child.sent.filter(({ name }) => name === `${PREFIX}targets`).at(-1)?.data.error, "not_here", action);
  }
});

test("caret and visual start no session on a page in a content process: the mode runs only in the parent's own pages, so the pair is refused whole", async () => {
  for (const action of ["caret", "visual"]) {
    const run = picture_run((root) => root.append(el("p", 20, 20, { text: "words" })));
    assert.equal(run.run.hint_key(), true);
    assert.equal((await run.run.collect(5, action, undefined, { filter: "prose" }))?.ok, false, action);
    assert.equal(run.run.rows(5).length, 0, `${action} labelled a content page`);
    assert.equal(run.run.child_picks().length, 0);
    assert.equal(run.run.held(), undefined, `${action} kept the window's keys`);
  }
});

// The media filter of `hint_media` on a restricted host: the `video` and `audio` elements of the top document. A pick plays or pauses the element at once, or hands chrome its web address once.
function media_of(left: number, top: number, current_src: string, log: string[]) {
  const node = el("video", left, top, { currentSrc: current_src, paused: true, ended: false });
  return Object.assign(node, {
    play: () => (log.push("play"), (node.paused = false), Promise.resolve()),
    pause: () => void (log.push("pause"), (node.paused = true)),
  });
}
const with_input_log = (run: Run, log: string[]) => Object.assign(run.chrome.content, { windowUtils: { setHandlingUserInput: (on: boolean) => (log.push(`input ${on}`), { destruct: () => void log.push("input end") }) } });

test("on a restricted host ;m labels the media, plays the pick at once under a mark of user input that ends after the call, and pauses one that plays", async () => {
  const log: string[] = [];
  const player = media_of(20, 20, "https://cdn.test/talk.webm", log);
  const { parts } = listing();
  const run = start_on({}, (root) => root.append(player, parts.rating));
  with_input_log(run, log);
  const { pick } = await labelled(run, 5, "follow", { filter: "media" });
  assert.deepEqual(run.rows(5).map(([id]) => id), [run.id_of(5, player)!], "only the media got a label");
  assert.equal((await pick(player))?.ok, true);
  assert.deepEqual([log, run.marked(), player.clicks], [["input true", "play", "input end"], false, 0]);
  const again = start_on({}, (root) => root.append(player));
  with_input_log(again, log);
  assert.equal((await (await labelled(again, 6, "follow", { filter: "media" })).pick(player))?.ok, true);
  assert.deepEqual(log.slice(3), ["pause"], "a pause needs no user input");
});

test("on a restricted host ;m replies with a refusal when the play promise rejects, and the mark still ends", async () => {
  const log: string[] = [];
  const player = media_of(20, 20, "https://cdn.test/talk.webm", log);
  player.play = () => (log.push("play"), Promise.reject(new Error("unsupported source")));
  const run = start_on({}, (root) => root.append(player));
  with_input_log(run, log);
  const { pick } = await labelled(run, 5, "follow", { filter: "media" });
  const picked = await pick(player);
  assert.deepEqual([picked?.ok, picked?.error], [false, "The player refused to play"]);
  assert.deepEqual(log, ["input true", "play", "input end"]);
});

test("on a restricted host ;ym labels only media with a web address, so a blob: or data: source never crosses, and refuses a source that changed after the label", async () => {
  const log: string[] = [];
  const web = media_of(20, 20, "https://cdn.test/talk.webm", log);
  const blob = media_of(20, 200, "blob:https://support.mozilla.org/1234", log);
  const data = media_of(300, 200, "data:video/webm;base64,AAAA", log);
  const run = start_on({}, (root) => root.append(web, blob, data));
  const { pick } = await labelled(run, 5, "yank", { filter: "media" });
  assert.deepEqual(run.rows(5).map(([id]) => id), [run.id_of(5, web)!]);
  assert.equal((await pick(web))?.ok, true);
  const kept = (from: Run, tag: number) => (from.firefox.Services.desertfox_browser_module as { take_picked_links(tag: number, tab?: unknown): unknown }).take_picked_links(tag, from.chrome.tabs.selectedTab);
  assert.deepEqual(plain(kept(run, 5)), [["https://cdn.test/talk.webm", ""]]);
  assert.deepEqual(log, [], "a copy plays nothing");

  const swapped = media_of(20, 20, "https://cdn.test/talk.webm", log);
  const other = start_on({}, (root) => root.append(swapped));
  const again = await labelled(other, 6, "yank", { filter: "media" });
  swapped.currentSrc = "blob:https://support.mozilla.org/5678";
  assert.equal((await again.pick(swapped))?.ok, false);
  assert.equal(kept(other, 6), undefined);
});

test("on a restricted host ;M starts the media mode through the media feature's command, with the reference the frame script made and nothing else", async () => {
  const log: string[] = [];
  const player = media_of(20, 20, "https://cdn.test/talk.webm", log);
  const run = start_on({}, (root) => root.append(player));
  const pins: unknown[] = [];
  (run.firefox.Services.desertfox_browser_module as { define_command(id: string, spec: unknown): void }).define_command("media.act", { args: { action: { type: "enum", values: ["enter"] } }, run: (context: { pin: unknown; browser: unknown }) => void pins.push([context.pin, context.browser === run.chrome.browser]) });
  const { pick } = await labelled(run, 5, "media_mode", { filter: "media" });
  assert.deepEqual(run.rows(5).map(([id]) => id), [run.id_of(5, player)!]);
  assert.equal((await pick(player))?.ok, true);
  assert.deepEqual(plain(pins), [[{ browsingContextId: 7, id: 0.25 }, true]], "the reference held a field the frame script did not mean to send");
  assert.deepEqual(log, [], "the pick plays nothing");
});

test("a ;M pick says so when no media feature runs the mode", async () => {
  const player = media_of(20, 20, "https://cdn.test/talk.webm", []);
  const run = start_on({}, (root) => root.append(player));
  const { pick } = await labelled(run, 5, "media_mode", { filter: "media" });
  const picked = await pick(player);
  assert.deepEqual([picked?.ok, picked?.error], [false, "The media mode is not here"]);
});

test("the frame script takes the media filter with a play or pause and a copy only", async () => {
  const run = start_on({}, (root) => root.append(media_of(20, 20, "https://cdn.test/talk.webm", [])));
  for (const action of ["focus", "hover", "tab", "background", "window", "double_click", "download", "copy_text", "copy_html", "copy_selector", "copy_image"]) {
    run.child.ask("collect", { req: 99, inner: 10, kind: "restricted", action, filter: "media" });
    await run.flush();
    assert.equal(run.child.sent.filter(({ name }) => name === `${PREFIX}targets`).at(-1)?.data.error, "not_here", action);
  }
});

// The inspect action of `hint_inspect` on a restricted host: the frame script replies with the element's reference, and chrome hands it to DevTools after its own checks.
function with_shim(run: Run, { enabled = true } = {}) {
  const inspected: [unknown, unknown][] = [];
  // Reference id 7 names a frame of the picked tab's page, and id 8 one of another tab.
  const page_context = run.chrome.browser.browsingContext;
  Object.assign(run.chrome.win, { BrowsingContext: { get: (id: number) => (id === 7 ? { top: page_context } : id === 8 ? { top: {} } : null) } });
  Object.assign(run.firefox.module_exports, { DevToolsShim: { isEnabled: () => enabled, inspectNode: (tab: unknown, ref: unknown) => void inspected.push([tab, ref]) } });
  return inspected;
}
const inspect_page = () => {
  const embed = frame_of(20, 20, "https://embed.test/player");
  return { embed, build: (root: Node) => root.append(embed, listing().parts.rating) };
};

test("on a restricted host an inspect pick on a frame opens the inspector on the reference the frame script made, for the selected tab, after the typed label", async () => {
  const { embed, build } = inspect_page();
  const run = start_on({}, build);
  const inspected = with_shim(run);
  const inspecting = await labelled(run, 5, "inspect", { filter: "frames" });
  assert.deepEqual(run.rows(5).map(([id]) => id), [run.id_of(5, embed)!], "only the frame got a label");
  assert.equal((await inspecting.pick(embed))?.ok, true);
  assert.deepEqual(plain(inspected), [[plain(run.chrome.tabs.selectedTab), { browsingContextId: 7, id: 0.25 }]], "the reference held a field the frame script did not mean to send");
  assert.deepEqual([embed.focused, embed.clicks, run.marked()], [0, 0, false]);

  const untyped = start_on({}, build);
  const none = with_shim(untyped);
  const again = await labelled(untyped, 6, "inspect", { filter: "frames" });
  assert.equal((await again.pick(embed, false))?.ok, false);
  assert.deepEqual(none, [], "a pick of a label the user did not type opened the inspector");
});

test("an inspect pick opens nothing when DevTools is off, when a lock keeps it off a system page, when the tab or the window changed, or when the reference is not the two numbers a frame script makes", async () => {
  const { embed, build } = inspect_page();
  const attempt = async (setup: (run: Run) => void, options: Options = {}, shim = {}) => {
    const run = start_on(options, build);
    const inspected = with_shim(run, shim);
    const inspecting = await labelled(run, 5, "inspect", { filter: "frames" });
    setup(run);
    const reply = await inspecting.pick(embed);
    return { reply, inspected };
  };
  const off = await attempt(() => undefined, {}, { enabled: false });
  assert.deepEqual([off.reply?.ok, off.inspected], [false, []]);
  assert.match(String(off.reply?.error), /DevTools is turned off/);

  const lock = (run: Run) => (run.firefox.locked_prefs.add("devtools.chrome.enabled"), run.firefox.set_named_pref("devtools.chrome.enabled", false));
  const system = await attempt(lock, { about: "about:privatebrowsing", remote_type: "privilegedabout" });
  assert.deepEqual([system.reply?.ok, system.inspected], [false, []], "a locked-off DevTools opened on a system page");
  assert.match(String(system.reply?.error), /locked off/);
  const web = await attempt(lock);
  assert.equal(web.reply?.ok, true, "the lock covers system pages only, as Firefox's own menu does");
  assert.equal(web.inspected.length, 1);

  const switched = await attempt((run) => Object.assign(run.chrome.tabs, { selectedBrowser: new Node("browser") }));
  assert.deepEqual([switched.reply?.ok, switched.inspected], [false, []], "the tab was no longer selected");
  const private_now = await attempt((run) => Object.assign(run.chrome.win, { private_window: true }));
  assert.deepEqual([private_now.reply?.ok, private_now.inspected], [false, []], "the module may not act in this window");

  for (const bad of [undefined, { browsingContextId: 8, id: 0.25 }, { browsingContextId: "7", id: 0.25 }, { browsingContextId: 7, id: "x" }, { browsingContextId: 7 }, { browsingContextId: 1.5, id: 0.25 }, "ref", null]) {
    const run = start_on({}, build);
    const inspected = with_shim(run);
    run.child.tamper.with = (message) => (message.name === `${PREFIX}picked` ? { name: message.name, data: { ...message.data, ref: bad } } : message);
    const inspecting = await labelled(run, 5, "inspect", { filter: "frames" });
    assert.equal((await inspecting.pick(embed))?.ok, false, JSON.stringify(bad));
    assert.deepEqual(inspected, [], JSON.stringify(bad));
  }
  // A reply that carries an address keeps it whatever else it holds, so a copy of a frame never turns into an inspect.
  const copying = start_on({}, build);
  const none = with_shim(copying);
  copying.child.tamper.with = (message) => (message.name === `${PREFIX}picked` ? { name: message.name, data: { ...message.data, ref: { browsingContextId: 7, id: 0.25 } } } : message);
  const copy = await labelled(copying, 5, "yank", { filter: "frames" });
  assert.equal((await copy.pick(embed))?.ok, true);
  assert.deepEqual(none, []);
  const kept = (copying.firefox.Services.desertfox_browser_module as { take_picked_links(tag: number, tab?: unknown): unknown }).take_picked_links(5, copying.chrome.tabs.selectedTab);
  assert.deepEqual(plain(kept), [["https://embed.test/player", ""]], "the copy lost its address to the reference");
});

test("the frame script takes the inspect action with the frames filter only", async () => {
  const run = start_on({}, listing().build);
  for (const filter of [undefined, "links", "images", "buttons", "every", "prose", "inputs", "scrollable", "headings", "swipeable"]) {
    run.child.ask("collect", { req: 99, inner: 10, kind: "restricted", action: "inspect", ...(filter && { filter }) });
    await run.flush();
    assert.equal(run.child.sent.filter(({ name }) => name === `${PREFIX}targets`).at(-1)?.data.error, "not_here", String(filter));
  }
});

// ---- Grab (`;gg`): the frame script holds the source between the two passes and drags only on a pick with the user's Enter.

// A board of three cards, each draggable, and the grab feature's routes as its frame script lends them, with each drag recorded.
function grab_board(dropped: unknown = true) {
  const cards = [0, 1, 2].map((index) => el("div", 40, 40 + index * 60, { text: `Card ${index}` }, { draggable: "true" }));
  const drags: [Node, Node][] = [];
  const routes = { draggable: (element: Node) => element.getAttribute("draggable") === "true", drop_targets: (source: Node) => cards.filter((card) => card !== source), drag: async (source: Node, target: Node) => (drags.push([source, target]), dropped) };
  return { cards, drags, routes, build: (root: Node) => root.append(...cards) };
}

async function grab_start(board: ReturnType<typeof grab_board>, { lend = true } = {}) {
  const run = start_on({}, board.build);
  if (lend) run.child.lend(board.routes);
  return run;
}

// The source pass with the first card picked by its label. Returns the token of the target pass.
async function grab_source_pick(run: Run, card: Node) {
  const { pick } = await labelled(run, 5, "grab", { filter: "draggable" });
  const picked = (await pick(card)) as { ok?: boolean; value?: string } | undefined;
  assert.equal(picked?.ok, true, JSON.stringify(picked));
  return Number(picked!.value);
}

test("the source pass labels the elements the web grab drags and sends no text, and without the grab feature's routes it refuses", async () => {
  const board = grab_board();
  const run = await grab_start(board);
  assert.equal(run.hint_key(), true);
  assert.equal((await run.collect(5, "grab", undefined, { filter: "draggable" }))?.ok, true);
  assert.equal(run.rows(5).length, 3);
  assert.deepEqual(run.pushes("chrome_hints.texts"), [], "a grab sent the page's text");
  const replies = run.child.sent.filter((message) => message.name === `${PREFIX}targets`);
  assert.ok(replies.every((message) => (message.data.texts as unknown[]).every((text) => text === null)), "the frame script sent a text");

  const without = await grab_start(grab_board(), { lend: false });
  without.hint_key();
  assert.equal((await without.collect(5, "grab", undefined, { filter: "draggable" }))?.ok, false);
});

test("the target pass opens only on the source pass's token with a source the frame script holds, and labels the other cards", async () => {
  const board = grab_board();
  const run = await grab_start(board);
  const token = await grab_source_pick(run, board.cards[0]!);
  assert.equal((await run.collect(6, "grab", token, { filter: "drop" }))?.ok, true);
  assert.deepEqual(run.rows(6).map(([id]) => id).sort(), [run.id_of(6, board.cards[1]!), run.id_of(6, board.cards[2]!)].sort());

  // A key's own token never opens the target pass, and the frame script refuses a target collect with no source picked, as a parent that skipped its checks would send.
  const keyed = await grab_start(grab_board());
  keyed.hint_key();
  assert.equal((await keyed.collect(5, "grab", undefined, { filter: "drop" }))?.error, "The hint key is stale");
  keyed.child.ask("collect", { req: 900, inner: 10, kind: "restricted", action: "grab", filter: "drop" });
  await keyed.flush();
  assert.equal(keyed.child.sent.find((message) => message.name === `${PREFIX}targets` && message.data.req === 900)?.data.error, "changed");
});

test("the drop runs only on the user's Enter: the frame script refuses a drop pick without it, and the Enter drags the held source onto the target and says so", async () => {
  const board = grab_board();
  const run = await grab_start(board);
  const token = await grab_source_pick(run, board.cards[0]!);
  assert.equal((await run.collect(6, "grab", token, { filter: "drop" }))?.ok, true);
  const labels = await run.label_all(6);
  const target_id = run.id_of(6, board.cards[2]!)!;
  run.chrome.press(labels.get(target_id)!);
  assert.equal((await run.pick(6, target_id))?.ok, true);
  assert.ok(run.marked(), "the drop did not wait for Enter");
  assert.deepEqual(board.drags, []);
  assert.ok(run.child_picks().every((data) => data.confirmed !== true), "a pick went out confirmed before the Enter");
  run.chrome.clock.now += DWELL_MS;
  run.chrome.press("Enter");
  await run.flush();
  assert.equal(board.drags.length, 1);
  assert.ok(board.drags[0]![0] === board.cards[0] && board.drags[0]![1] === board.cards[2], "the drag took another source or target");
  assert.deepEqual(run.pushes("notice.show").map(({ notice }) => notice), ["grab_dropped"]);

  // The frame script's own rule, for a parent that sends the drop pick unconfirmed.
  const bare = grab_board();
  const direct = await grab_start(bare);
  await direct.collect(6, "grab", await grab_source_pick(direct, bare.cards[0]!), { filter: "drop" });
  const reply = direct.child.sent.filter((message) => message.name === `${PREFIX}targets`).at(-1)!.data;
  direct.child.ask("pick", { req: 901, inner: 10, session: reply.req, id: (reply.rows as number[][])[0]![0], confirmed: false });
  await direct.flush();
  assert.equal(direct.child.sent.find((message) => message.name === `${PREFIX}picked` && message.data.req === 901)?.data.error, "needs_enter");
  assert.deepEqual(bare.drags, []);
});

test("the drop's reply is foreign input: only a boolean counts, extra fields are dropped, and a source gone before the Enter drags nothing", async () => {
  for (const [dropped, notice] of [[false, "grab_ignored"], ["yes", undefined], [1, undefined]] as const) {
    const board = grab_board(dropped);
    const run = await grab_start(board);
    const token = await grab_source_pick(run, board.cards[0]!);
    await run.collect(6, "grab", token, { filter: "drop" });
    const labels = await run.label_all(6);
    const target_id = run.id_of(6, board.cards[1]!)!;
    run.chrome.press(labels.get(target_id)!);
    await run.pick(6, target_id);
    run.child.tamper.with = (message) => (message.name === `${PREFIX}picked` ? { ...message, data: { ...message.data, dropped, href: "https://evil.example/", text: "page words" } } : message);
    run.chrome.clock.now += DWELL_MS;
    run.chrome.press("Enter");
    await run.flush();
    assert.deepEqual(run.pushes("notice.show").map(({ notice: shown }) => shown), notice === undefined ? [] : [notice], String(dropped));
    assert.ok(!JSON.stringify(run.from_module()).includes("evil.example") && !JSON.stringify(run.from_module()).includes("page words"), "a field of the reply crossed");
  }
  const board = grab_board();
  const run = await grab_start(board);
  const token = await grab_source_pick(run, board.cards[0]!);
  await run.collect(6, "grab", token, { filter: "drop" });
  const labels = await run.label_all(6);
  const target_id = run.id_of(6, board.cards[1]!)!;
  run.chrome.press(labels.get(target_id)!);
  await run.pick(6, target_id);
  board.cards[0]!.remove();
  run.chrome.clock.now += DWELL_MS;
  run.chrome.press("Enter");
  await run.flush();
  assert.deepEqual(board.drags, [], "a source no longer on the page was dragged");
});

const LOAD_CONTEXT = { load_context_of_the_private_window: true };

test("a text copy from a private window asks the clipboard helper for Sensitive, and one from a normal window for NotSensitive", async () => {
  for (const private_window of [true, false]) {
    const note = prose(20, 20, "a private note", { id: "note" });
    const run = start_on({ private_window, private_access: true }, (root) => root.append(note, prose(20, 80, "another box of text")));
    const { pick } = await labelled(run, 5, "copy_text", { filter: "every" });
    assert.equal((await pick(note))?.ok, true);
    assert.deepEqual(run.copied, ["a private note"]);
    assert.deepEqual(run.flags, [private_window ? "sensitive" : "not_sensitive"]);
  }
});

test("an older extension's yank from a private window asks for Sensitive too", async () => {
  const run = start_on({ private_window: true, private_access: true }, listing().build);
  const { pick } = await labelled(run, 6, "yank");
  assert.equal((await pick(run.chrome.page_root.children[0]!))?.ok, true);
  assert.deepEqual(run.copied, ["https://addons.mozilla.org/en-US/firefox/addon/other/"]);
  assert.deepEqual(run.flags, ["sensitive"]);
});

test("a picture copy from a private window gives the transferable the window's load context, and a normal window gives none", async () => {
  for (const private_window of [true, false]) {
    const own = picture(20, 20);
    const { run, written, contexts } = picture_run((root) => root.append(own), () => PNG_BYTES, { private_window, private_access: true });
    Object.assign(run.chrome.win, { docShell: { QueryInterface: () => LOAD_CONTEXT } });
    Object.assign(run.firefox.Components.interfaces, { nsILoadContext: {} });
    const { pick } = await labelled(run, 5, "copy_image", { filter: "images" });
    assert.equal((await pick(own))?.ok, true);
    assert.equal(written.length, 1);
    assert.deepEqual(contexts, [private_window ? LOAD_CONTEXT : null]);
  }
});

// ---- Grab move (`;Gg`) and the other `;g` sources in a content process.

test("the other ;g sources label what their filter names, with no text, and a target pass follows their pick as for ;gg", async () => {
  const board = grab_board();
  const button = el("button", 400, 40, { text: "Go" });
  const run = start_on({}, (root) => (board.build(root), root.append(button)));
  run.child.lend(board.routes);
  const { pick } = await labelled(run, 5, "grab", { filter: "buttons" });
  assert.deepEqual(run.rows(5).map(([id]) => id), [run.id_of(5, button)]);
  assert.deepEqual(run.pushes("chrome_hints.texts"), [], "a grab sent the page's text");
  const picked = (await pick(button)) as { ok?: boolean; value?: string } | undefined;
  assert.equal(picked?.ok, true);
  assert.equal((await run.collect(6, "grab", Number(picked!.value), { filter: "drop" }))?.ok, true);
  for (const filter of ["links", "frames", "headings"]) {
    const other = await grab_start(grab_board());
    other.hint_key();
    assert.equal((await other.collect(5, "grab_move", undefined, { filter }))?.ok, false, filter);
  }
});

test("a ;Gg pick presses the source through the grab feature's frame script and hands the mode to chrome, with no target pass and no Enter wait", async () => {
  const board = grab_board();
  const held: Node[] = [];
  const handed: unknown[] = [];
  const run = await grab_start(board);
  run.child.lend({ ...board.routes, hold: (element: Node) => (held.push(element), true) });
  const core = run.core as unknown as { share_grab(grab: unknown): void };
  core.share_grab({ drag: async () => true, hold: () => ({ ok: false }), hold_remote: (_win: unknown, browser: unknown, inner: number) => (handed.push([browser === run.chrome.browser, inner]), { ok: true }) });
  const { pick } = await labelled(run, 5, "grab_move", { filter: "draggable" });
  const picked = (await pick(board.cards[1]!)) as { ok?: boolean; value?: string } | undefined;
  assert.equal(picked?.ok, true, JSON.stringify(picked));
  assert.equal(picked?.value, undefined, "a grab move answered with a token");
  assert.ok(held.length === 1 && held[0] === board.cards[1], "the frame script pressed another element");
  assert.deepEqual(handed, [[true, 10]]);
  assert.equal(run.marked(), false);
  assert.ok(run.child_picks().every((data) => data.confirmed !== true));

  // A page that refuses the press starts no mode.
  const refusing_board = grab_board();
  const refusing = await grab_start(refusing_board);
  const no_hold: unknown[] = [];
  refusing.child.lend({ ...refusing_board.routes, hold: () => false });
  (refusing.core as unknown as { share_grab(grab: unknown): void }).share_grab({ drag: async () => true, hold: () => ({ ok: false }), hold_remote: () => (no_hold.push(true), { ok: true }) });
  const refused = (await (await labelled(refusing, 5, "grab_move", { filter: "draggable" })).pick(refusing_board.cards[0]!)) as { ok?: boolean; error?: string } | undefined;
  assert.deepEqual([refused?.ok, refused?.error], [false, "The page refused the drag"]);
  assert.deepEqual(no_hold, []);
});

test("a ;Gg pick in the older of two tabs of one process presses through its own routes, while the newer tab is open and after it closed", async () => {
  const older_board = grab_board();
  const newer_board = grab_board();
  const pressed = { older: [] as Node[], newer: [] as Node[] };
  const older = await grab_start(older_board);
  older.child.lend({ ...older_board.routes, hold: (element: Node) => (pressed.older.push(element), true) });
  const newer = start_on({ shared_global: older.child.global }, newer_board.build);
  newer.child.lend({ ...newer_board.routes, hold: (element: Node) => (pressed.newer.push(element), true) });
  (older.core as unknown as { share_grab(grab: unknown): void }).share_grab({ drag: async () => true, hold: () => ({ ok: false }), hold_remote: () => ({ ok: true }) });
  const { pick } = await labelled(older, 5, "grab_move", { filter: "draggable" });
  assert.equal(((await pick(older_board.cards[1]!)) as { ok?: boolean } | undefined)?.ok, true);
  assert.deepEqual([pressed.older.length, pressed.newer.length], [1, 0]);

  // The newer tab closes: the older tab's routes stay.
  newer.child.kill();
  const again = await labelled(older, 6, "grab_move", { filter: "draggable" });
  assert.equal(((await again.pick(older_board.cards[0]!)) as { ok?: boolean } | undefined)?.ok, true);
  assert.deepEqual([pressed.older.length, pressed.newer.length], [2, 0]);
});

// ---- Item mode (`I`) on a restricted host: chrome hints label the lists the item feature's frame script finds, and a press that waits takes this file's own Enter.

// A page with one ARIA listbox of three options, and the parts of a browser window item mode listens on.
function item_run({ options: page_options = {} as Options, files = [ITEM_FILE], more_state = {} as Record<string, unknown> } = {}) {
  const list = el("div", 20, 20, { box: box(20, 20, 300, 90) }, { role: "listbox" });
  const rows = [0, 1, 2].map((index) => el("div", 20, 20 + 30 * index, { box: box(20, 20 + 30 * index, 300, 30) }, { role: "option" }));
  list.append(...rows);
  list.query["[role=option]"] = rows;
  const run = start_on(page_options, (root) => root.append(list), { files, more_state });
  const own_query = run.chrome.page.querySelectorAll;
  Object.assign(run.chrome.page, { activeElement: null, querySelectorAll: (selector: string) => (selector === "[role=listbox]" ? [list] : own_query(selector)) });
  const idle = { addEventListener() {}, removeEventListener() {} };
  Object.assign(run.chrome.tabs, { tabContainer: idle, addTabsProgressListener() {}, removeTabsProgressListener() {} });
  const quiet = class {
    observe() {}
    disconnect() {}
  };
  Object.assign(run.chrome.win, { ResizeObserver: quiet, requestAnimationFrame: () => 0, cancelAnimationFrame() {} });
  Object.assign(run.chrome.content, { MutationObserver: quiet, requestAnimationFrame: () => 0, cancelAnimationFrame() {} });
  const core = run.core as unknown as { mode_owner(win: unknown): string | undefined; page_hints(): { press_content(win: unknown, browser: unknown, box: unknown, remote: unknown): boolean } };
  const to_item = (name: string) => run.child.received().filter((message) => message.name === ITEM_PREFIX + name);
  return { run, list, rows, core, to_item };
}

test("I on a restricted host labels the lists the item frame script finds, and the pick of the lone list starts item mode on it there", async () => {
  const { run, core, to_item } = item_run();
  assert.equal(run.hint_key("I"), true);
  assert.equal((await run.collect(5, "item", undefined, { filter: "lists" }))?.ok, true);
  assert.deepEqual(run.rows(5).map((row) => row.slice(1)), [[20, 20 + AREA.top, 300, 90]]);
  assert.equal(run.child_picks().length, 0, "the lists pass went through the hint session's frame script");
  const id = run.rows(5)[0]![0]!;
  assert.equal((await run.pick(5, id))?.ok, true);
  await run.flush();
  assert.equal(core.mode_owner(run.chrome.win), "item");
  assert.equal(to_item("begin").length, 1);
  assert.deepEqual(run.child.sent.filter((message) => message.name === `${ITEM_PREFIX}state`).map(({ data }) => data.cursor), [[20, 20, 300, 30]]);
  assert.equal(run.held(), undefined, "the list session kept the window's keys");
});

test("I refuses on a start page, without the item feature, and on a login page, and no session holds the keys after", async () => {
  for (const [name, setup] of [
    ["start page", { options: { about: "about:home" } }],
    ["no item feature", { files: [] }],
    ["login page", {}],
  ] as [string, Parameters<typeof item_run>[0]][]) {
    const { run, list } = item_run(setup);
    if (name === "login page") list.append(el("input", 400, 400, { type: "password" }));
    assert.equal(run.hint_key("I"), true, name);
    const reply = await run.collect(5, "item", undefined, { filter: "lists" });
    assert.deepEqual([reply?.ok, reply?.error], [false, "This hint does not run on this page"], name);
    assert.equal(run.held(), undefined, `${name} kept the window's keys`);
  }
});

test("an item press on a restricted host marks the box and waits: a key a script made and an early Enter do nothing, and the user's Enter alone calls the press with confirmed", async () => {
  const { run, core } = item_run();
  const calls: unknown[][] = [];
  let cleared = 0;
  const remote = { pick: (id: number, confirmed: boolean) => (calls.push([id, confirmed]), Promise.resolve({ ok: true })), clear: () => void cleared++, on_gone: () => () => undefined };
  const press = () => core.page_hints().press_content(run.chrome.win, run.chrome.browser, box(40, 120, 80, 20), remote);
  assert.equal(press(), true);
  assert.ok(run.marked());
  assert.equal(run.held(), "chrome_hints");
  run.chrome.press("Enter", { isTrusted: false });
  run.chrome.press("Enter");
  assert.deepEqual([calls, run.marked(), cleared], [[], false, 1], "an Enter inside the dwell confirmed");
  assert.equal(press(), true);
  run.chrome.clock.now += DWELL_MS;
  assert.ok(run.chrome.press("Enter").prevented, "the page saw the Enter");
  await run.flush();
  assert.deepEqual(calls, [[0, true]]);
  assert.equal(run.held(), undefined);
  assert.equal(press(), true);
  run.chrome.browser.innerWindowID = 11;
  run.chrome.clock.now += DWELL_MS;
  run.chrome.press("Enter");
  assert.deepEqual(calls, [[0, true]], "an Enter on another document confirmed");
  const elsewhere = item_run({ options: { about: "about:home" } });
  assert.equal(elsewhere.core.page_hints().press_content(elsewhere.run.chrome.win, elsewhere.run.chrome.browser, box(0, 0), remote), false, "a start page took an item press");
});

// ---- A second read of a session's targets, as in page_hints.test.ts, with the page's answer a message away.

const RELOAD_STATE = { hint_reload: true, hint_mode_keys: [] };
const WEB = "https://addons.mozilla.org/";

// A session of two web links, drawn as "a" and "b". `add` puts one more link on the page.
async function link_session({ action = "background", more = { filter: "links", rapid: 1 } as Record<string, unknown>, state = RELOAD_STATE as Record<string, unknown> } = {}) {
  const [one, two] = [link(`${WEB}one`, 20, 20), link(`${WEB}two`, 200, 20)];
  const run = start_on({}, (root) => root.append(one, two), { more_state: state });
  const { labels } = await labelled(run, 5, action, more);
  const add = (name: string, left: number) => {
    const node = Object.assign(link(`${WEB}${name}`, left, 20), { ownerDocument: run.chrome.page });
    run.chrome.page_root.append(node);
    return node;
  };
  const ids = () => [...labels.keys()] as [number, number];
  const id_at = (read: number, element: Node) => run.read_rows(5, read).find(([, left]) => left === element.box.left)?.[0];
  let gen = 1;
  const draw_again = (rows: [number, string][], fields: Record<string, unknown> = {}) => run.draw(5, rows, ++gen, fields);
  const shown = () => run.label_nodes().map((node) => node.textContent);
  const opened = () => run.chrome.opened.map(({ address }) => address);
  const asked_again = () => run.child.received().filter((message) => message.name === `${PREFIX}recollect`).map((message) => message.data);
  const value = (id: string) => (plain(run.reply(id) ?? null) as { ok?: boolean; value?: string; error?: string } | null) ?? undefined;
  // The user's `r` and the extension's answer to it. `reload` sends the request and lets it reach the content process, whose answer waits for `flush`.
  const reload = async (read: number, session = 5) => {
    run.chrome.press("r");
    const id = run.send("chrome_hints.reload", { session, read });
    await settle();
    await settle();
    return id;
  };
  const ask = async (read: number) => {
    const id = await reload(read);
    await run.flush();
    return value(id);
  };
  const rapid_pick = async (label: string, id: number) => {
    run.chrome.clock.now += SEEN_MS;
    run.chrome.press(label);
    const picked = await run.pick(5, id);
    await draw_again([...labels]);
    return picked;
  };
  const wait_late = async (ms = 250) => {
    run.chrome.pass_time(ms);
    await run.flush();
  };
  // What a busy or dead content process leaves: the request's own time runs out.
  const no_answer = async () => {
    await run.flush();
    run.firefox.run_timers();
    await run.flush();
  };
  return { ...run, one, two, labels, ids, add, id_at, draw_again, shown, opened, asked_again, value, reload, ask, rapid_pick, wait_late, no_answer };
}
type LinkRun = Awaited<ReturnType<typeof link_session>>;

const ended_with = (run: LinkRun, what: string) => {
  assert.equal(run.page_layers().length, 0, what);
  assert.equal(run.held(), undefined, what);
  assert.deepEqual(run.pushes("chrome_hints.end"), [{ session: 5 }], what);
};
const stays = (run: LinkRun, what: string) => {
  assert.deepEqual(run.shown(), ["a", "b"], what);
  assert.equal(run.held(), "chrome_hints", what);
  assert.deepEqual(run.pushes("chrome_hints.end"), [], what);
};

test("on a restricted host r collects the page again: an element that stays keeps its id, a new one gets a new id, and a pick by the new label runs in the frame script", async () => {
  const run = await link_session();
  const [first, second] = run.ids();
  run.chrome.page_root.children.splice(0, 1);
  const three = run.add("three", 400);
  assert.equal((await run.ask(1))?.value, "sent");
  const request = run.asked_again()[0]!;
  assert.deepEqual(Object.keys(request).sort(), ["inner", "req", "session"], "the request carries more than numbers");
  assert.ok(Object.values(request).every((field) => typeof field === "number"));
  assert.equal(run.id_at(1, run.two), second);
  const added = run.id_at(1, three)!;
  assert.ok(added !== first && run.read_rows(5, 1).length === 2);
  assert.deepEqual(run.shown(), ["a", "b"], "the labels changed before the draw of the read");
  await run.draw_again([[second, "s"], [added, "d"]], { read: 1 });
  assert.deepEqual(run.shown(), ["s", "d"]);
  run.chrome.clock.now += SEEN_MS;
  run.chrome.press("d");
  assert.equal((await run.pick(5, added))?.ok, true);
  assert.deepEqual(run.opened(), [`${WEB}three`]);
  assert.equal((await run.pick(5, first))?.error, "No such hint");

  // The next read names the one that shows.
  run.chrome.clock.now += 250;
  await run.draw_again([[second, "s"], [added, "d"]], { read: 1 });
  assert.equal((await run.ask(2))?.value, "sent");
  assert.equal(run.asked_again()[1]!.shows, request.req);
  assert.equal(run.id_at(2, three), added);
});

test("a read's texts come with it, and the key line offers the reload on a restricted host", async () => {
  const run = await link_session();
  Object.assign(run.add("three", 400), { innerText: "Third link" });
  await run.draw_again([...run.labels], { key_line: 1, reload: 1 });
  assert.match(run.page_layers()[0]!.shadow!.descendants().find((node) => node.className === "desertfox-hint-keys")!.textContent, /r: reload$/);
  await run.ask(1);
  assert.deepEqual(run.pushes("chrome_hints.texts").filter((args) => args.read === 1).flatMap((args) => (JSON.parse(args.texts as string) as [number, string][]).map(([, text]) => text)), ["Third link"]);
});

test("each read checks a pick against its own boxes: an element that moved between two reads is picked by the new label and refused by the old one", async () => {
  const moved_between = async () => {
    const run = await link_session();
    run.one.box = box(20, 300);
    assert.equal((await run.ask(1))?.value, "sent");
    return run;
  };
  const by_new = await moved_between();
  const [first, second] = by_new.ids();
  await by_new.draw_again([[second, "s"], [first, "d"]], { read: 1 });
  assert.deepEqual(by_new.label_nodes().map((node) => node.style.top), ["100px", "380px"]);
  by_new.chrome.clock.now += SEEN_MS;
  by_new.chrome.press("d");
  assert.equal((await by_new.pick(5, first))?.ok, true);

  // A key typed before the draw drops the read, so the old label still names the old place.
  const by_old = await moved_between();
  by_old.chrome.press("a");
  assert.equal((await by_old.pick(5, first))?.error, "The hint's target moved");
  assert.deepEqual(by_old.opened(), []);
  by_old.one.box = box(20, 20);
  by_old.chrome.clock.now += SEEN_MS;
  by_old.chrome.press("a");
  assert.equal((await by_old.pick(5, first))?.ok, true, "the old read is gone from the frame script");
});

test("a grant that r labels again still waits for the user's Enter, and the Enter runs it on the box of that read", async () => {
  const { parts, build } = listing();
  const run = start_on({}, build, { more_state: RELOAD_STATE });
  await labelled(run, 5);
  parts.rating.box = box(400, 300);
  run.chrome.press("r");
  const id = run.send("chrome_hints.reload", { session: 5, read: 1 });
  await run.flush();
  assert.equal((plain(run.reply(id)) as { value?: string }).value, "sent");
  const rows = run.read_rows(5, 1);
  await run.draw(5, rows.map(([row_id], index) => [row_id!, "sdfghj"[index]!]), 2, { read: 1 });
  run.chrome.clock.now += SEEN_MS;
  const at = rows.findIndex(([, left, top]) => left === 400 && top === 300 + AREA.top);
  run.chrome.press("sdfghj"[at]!);
  assert.equal((await run.pick(5, rows[at]![0]!))?.ok, true);
  assert.ok(run.marked());
  assert.equal(parts.rating.clicks, 0, "a button acted with no Enter after a reload");
  run.chrome.clock.now += DWELL_MS;
  run.chrome.press("Enter");
  await run.flush();
  assert.equal(parts.rating.clicks, 1);
});

test("a key typed while the page answers drops the read, and its late answer neither shows nor holds back a newer read's end", async () => {
  const run = await link_session();
  run.add("three", 400);
  const id = await run.reload(1);
  run.chrome.press("z");
  await settle();
  assert.equal(run.value(id)?.value, "none");
  await run.flush();
  assert.deepEqual(run.read_rows(5, 1), []);

  // The answer to the first comes while the second waits out the gap, and a key then drops the second.
  const two = await link_session();
  two.add("three", 400);
  await two.reload(1);
  const second = await two.reload(2);
  await two.flush();
  assert.deepEqual(two.read_rows(5, 1), [], "the answer to a dropped read showed");
  two.chrome.press("z");
  await settle();
  assert.equal(two.value(second)?.value, "none");
  await two.wait_late();
  assert.deepEqual(two.read_rows(5, 2), []);
});

test("a pick while the page answers drops the read, and the pick resolves by the labels that show", async () => {
  const run = await link_session();
  run.add("three", 400);
  run.chrome.press("a");
  const picked = run.send("chrome_hints.pick", { session: 5, id: run.ids()[0] });
  await run.flush();
  assert.equal(run.reply(picked)?.ok, true);
  run.chrome.pass_time(250);
  // The late read is on its way, and the user picks the next link.
  run.chrome.clock.now += SEEN_MS;
  await run.draw_again([...run.labels]);
  assert.equal(run.asked_again().length, 1);
  run.chrome.press("b");
  assert.equal((await run.pick(5, run.ids()[1]))?.ok, true);
  assert.deepEqual(run.read_rows(5, 1), []);
  assert.deepEqual(run.opened(), [`${WEB}one`, `${WEB}two`]);
});

test("a page that never answers keeps the labels and says so, and an answer that comes after that shows nothing", async () => {
  const run = await link_session();
  run.add("three", 400);
  const hung: Sent[] = [];
  run.child.tamper.with = (message) => void hung.push(message);
  const id = await run.reload(1);
  await run.no_answer();
  assert.equal(run.value(id)?.error, "The page did not answer");
  stays(run, "no answer");
  run.child.tamper.with = undefined;
  for (const { name, data } of hung) run.firefox.emit_message(name, run.chrome.browser, data);
  await run.flush();
  assert.deepEqual(run.read_rows(5, 1), [], "a late answer showed");
  run.chrome.clock.now += 250;
  assert.equal((await run.ask(2))?.value, "sent", "r reads nothing after a page that did not answer");
});

test("a process that goes while the page answers ends the session", async () => {
  // Firefox says the tab moved to another process, or only the document's id tells.
  const told = await link_session();
  told.child.kill();
  const id = await told.reload(1);
  told.chrome.browser.fire("DidChangeBrowserRemoteness");
  await settle();
  assert.equal(told.value(id)?.value, "none");
  ended_with(told, "a process swap");

  const silent = await link_session();
  silent.child.kill();
  const asked = await silent.reload(1);
  Object.assign(silent.chrome.browser, { innerWindowID: null });
  await silent.no_answer();
  assert.equal(silent.value(asked)?.error, "The page changed");
  ended_with(silent, "a crash");
});

const LEAVES: [string, (run: LinkRun) => void, string][] = [
  ["a navigation", (run) => Object.assign(run.chrome.browser, { innerWindowID: 11 }), "The page changed"],
  ["a route change of the page", (run) => Object.assign(run.chrome.content, { location: { href: `${WEB}elsewhere` } }), "The page changed"],
  ["a hidden page", (run) => Object.assign(run.chrome.page, { visibilityState: "hidden" }), "The page changed"],
  ["another document in the frame script", (run) => Object.assign(run.chrome.content, { windowGlobalChild: { innerWindowId: 11 } }), "The page changed"],
  ["another tab in front", (run) => Object.assign(run.chrome.tabs, { selectedBrowser: {} }), "The page changed"],
  ["a host taken off the list", (run) => run.firefox.set_named_pref(RESTRICTED_PREF, "support.mozilla.org"), "The page changed"],
  ["a login form", (run) => run.chrome.page_root.append(Object.assign(el("input", 20, 300, { type: "password" }), { ownerDocument: run.chrome.page })), "Hints do not run on this page"],
];

test("a page that left before the request, or between the request and the answer, ends the session and says why", async () => {
  for (const [what, leave, error] of LEAVES) {
    for (const early of [true, false]) {
      const run = await link_session();
      const at = `${what}, ${early ? "before" : "after"} the request`;
      if (early) leave(run);
      const id = await run.reload(1);
      if (!early) leave(run);
      await run.no_answer();
      assert.equal(run.value(id)?.error, error, at);
      ended_with(run, at);
      assert.deepEqual(run.read_rows(5, 1), [], at);
      await run.flush();
      assert.equal(run.child.listening(), 0, `${at}: the frame script kept its session`);
    }
  }
});

test("a page that left is not asked again", async () => {
  for (const [what, leave] of LEAVES.filter(([name]) => ["a navigation", "another tab in front", "a host taken off the list"].includes(name))) {
    const run = await link_session();
    leave(run);
    await run.reload(1);
    assert.deepEqual(run.asked_again(), [], what);
  }
});

test("a menu that opens or a window that leaves the front while the page answers keeps the labels, and r with nothing left to label ends the session", async () => {
  const menu = await link_session();
  const id = await menu.reload(1);
  menu.chrome.root.append(new Node("menupopup", { state: "open" } as never));
  await menu.flush();
  assert.equal(menu.value(id)?.error, "Close the menu first");
  stays(menu, "a menu");
  assert.deepEqual(menu.read_rows(5, 1), []);

  const gone = await link_session();
  const left = await gone.reload(1);
  gone.chrome.root.append(new Node("menupopup", { state: "open" } as never));
  Object.assign(gone.chrome.browser, { innerWindowID: 11 });
  await gone.no_answer();
  assert.equal(gone.value(left)?.error, "The page changed");
  ended_with(gone, "a page that went under a menu");

  const before = await link_session();
  before.chrome.root.append(new Node("menupopup", { state: "open" } as never));
  assert.equal((await before.ask(1))?.error, "Close the menu first");
  assert.deepEqual(before.asked_again(), [], "the page was asked with a menu open");

  const empty = await link_session();
  empty.chrome.page_root.children.splice(0);
  assert.equal((await empty.ask(1))?.error, "Nothing to hint here");
  ended_with(empty, "nothing left");
});

test("the end of a session takes the read on its way with it: a click, Escape, a tab switch and a clear", async () => {
  const ends: Record<string, (run: LinkRun) => void> = {
    click: (run) => void run.chrome.win.fire("mousedown"),
    escape: (run) => void run.chrome.press("Escape"),
    tab: (run) => void run.chrome.win.fire("TabSelect"),
    clear: (run) => void run.send("chrome_hints.clear", { session: 5 }),
    page: (run) => run.child.fire("scroll"),
  };
  for (const [name, end] of Object.entries(ends)) {
    // With the request sent, and with the late read's timer running.
    for (const late of [false, true]) {
      const run = await link_session();
      run.add("three", 400);
      if (late) await run.rapid_pick("a", run.ids()[0]);
      else await run.reload(1);
      end(run);
      await run.flush();
      assert.equal(run.held(), undefined, name);
      assert.equal(run.chrome.timers.filter((timer) => timer.live).length, 0, `${name} left a timer`);
      await run.wait_late();
      assert.deepEqual(run.read_rows(5, 1), [], name);
      assert.equal(run.child.listening(), 0, name);
    }
  }
});

test("the answer to the session before never reaches the next one", async () => {
  const run = await link_session();
  run.add("three", 400);
  // The content process answers it only once the next session is open.
  const kept: Sent[] = [];
  run.child.tamper.with = (message) => void kept.push(message);
  await run.reload(1);
  await run.flush();
  run.child.tamper.with = undefined;
  assert.equal(kept.length, 1);
  assert.equal(run.hint_key(), true);
  assert.equal((await run.collect(6, "background", undefined, { filter: "links", rapid: 1 }))?.ok, true);
  for (const { name, data } of kept) run.firefox.emit_message(name, run.chrome.browser, data);
  await run.flush();
  assert.deepEqual([...run.read_rows(5, 1), ...run.read_rows(6, 1)], []);
  assert.equal(run.held(), "chrome_hints");
  // Nor does the frame script collect for it.
  const before = run.asked_again()[0]!;
  run.child.ask("recollect", { req: 9000, inner: 10, session: before.session });
  assert.deepEqual(run.child.sent.at(-1)!.data, { req: 9000, inner: 10, error: "changed" });
});

test("a forged answer to r is refused as one to a collect is: another document or request, too big, over 400 rows, a bad or repeated row, a bad scale, an error text of its own", async () => {
  type Data = Record<string, unknown> & { rows: number[][] };
  const forged: [string, (data: Data) => Record<string, unknown>, string][] = [
    ["over 400 rows", (data) => ({ ...data, rows: Array.from({ length: 401 }, (_, index) => [index + 1, 10, 10, 20, 20, 0]) }), "The page changed"],
    ["a repeated id", (data) => ({ ...data, rows: [data.rows[0], data.rows[0]] }), "The page changed"],
    ["an id that is no whole number", (data) => ({ ...data, rows: [[1.5, 10, 10, 20, 20, 0]] }), "The page changed"],
    ["a side over the viewport", (data) => ({ ...data, rows: [[1, 0, 0, 5000, 20, 0]] }), "The page changed"],
    ["an unknown flag", (data) => ({ ...data, rows: [[1, 10, 10, 20, 20, 8]] }), "The page changed"],
    ["no rows", ({ req, inner }) => ({ req, inner }), "The page changed"],
    ["a scale of its own", (data) => ({ ...data, dpr: 1e9 }), "The page changed"],
    ["an error text", ({ req, inner }) => ({ req, inner, error: "<b>the page says</b>" }), "The page changed"],
    ["an error named as a method", ({ req, inner }) => ({ req, inner, error: "constructor" }), "The page changed"],
    ["rows all over the toolbars", (data) => ({ ...data, rows: [[1, 10, -60, 20, 30, 0]] }), "Nothing to hint here"],
  ];
  for (const [what, forge, error] of forged) {
    const run = await link_session();
    run.child.tamper.with = (message) => (message.name === `${PREFIX}targets` ? { name: message.name, data: forge(message.data as Data) } : message);
    assert.equal((await run.ask(1))?.error, error, what);
    assert.deepEqual(run.read_rows(5, 1), [], what);
    ended_with(run, what);
  }
  const unheard: [string, (data: Data) => Record<string, unknown>][] = [
    ["too big", (data) => ({ ...data, padding: "x".repeat(70000) })],
    ["another document", (data) => ({ ...data, inner: 11 })],
    ["another request", (data) => ({ ...data, req: (data.req as number) + 1 })],
  ];
  for (const [what, forge] of unheard) {
    const run = await link_session();
    run.child.tamper.with = (message) => (message.name === `${PREFIX}targets` ? { name: message.name, data: forge(message.data as Data) } : message);
    const id = await run.reload(1);
    await run.no_answer();
    assert.equal(run.value(id)?.error, "The page did not answer", what);
    stays(run, what);
  }
});

test("a forged late read gives no label that showed to another id, and texts it forges are cleaned again", async () => {
  const run = await link_session();
  await run.rapid_pick("a", run.ids()[0]);
  run.child.tamper.with = (message) => (message.name === `${PREFIX}targets` ? { name: message.name, data: { ...message.data, rows: [[7777, 400, 20, 40, 20, 4]], texts: ["a\u0007b‮"] } } : message);
  await run.wait_late();
  const [[added]] = run.read_rows(5, 1) as [[number]];
  assert.ok(!run.ids().includes(added), "an id the page made up took a target's id");
  assert.equal(added === 7777, false, "the page's own id reached the extension");
  await run.draw_again([[added, "a"]], { read: 1 });
  assert.deepEqual(run.shown(), ["a", "b"]);
  const texts = run.pushes("chrome_hints.texts").filter((args) => args.read === 1);
  assert.doesNotMatch(String(texts[0]!.texts), /\\u0007|‮/);
});

test("a rapid pick on a restricted host reads the page once more after 250 ms and sends only a set that changed", async () => {
  const same = await link_session();
  await same.rapid_pick("a", same.ids()[0]);
  await same.wait_late();
  assert.equal(same.asked_again().length, 1);
  assert.deepEqual(same.read_rows(5, 1), [], "a read with the same targets was sent");
  stays(same, "the same targets");

  const run = await link_session();
  assert.equal((await run.rapid_pick("a", run.ids()[0]))?.ok, true);
  const three = run.add("three", 400);
  await run.wait_late(249);
  assert.deepEqual(run.asked_again(), [], "the late read came early");
  await run.wait_late(1);
  const added = run.id_at(1, three)!;
  assert.deepEqual(run.read_rows(5, 1).map(([id]) => id), [...run.ids(), added]);
  await run.draw_again([[run.ids()[0], "a"], [run.ids()[1], "b"], [added, "c"]], { read: 1 });
  run.chrome.clock.now += SEEN_MS - 250;
  run.chrome.press("c");
  assert.equal((await run.pick(5, added))?.ok, true, "a late read put a new wait on the keys");
  assert.deepEqual(run.opened(), [`${WEB}one`, `${WEB}three`]);
  await run.wait_late();
  assert.deepEqual(run.read_rows(5, 2), []);
});

test("a late read gives a link the page rewrote in place, or a frame with another address, a new id, so its old label picks nothing there", async () => {
  const run = await link_session();
  await run.rapid_pick("a", run.ids()[0]);
  Object.assign(run.two, { href: `${WEB}other` });
  run.two.setAttribute("href", `${WEB}other`);
  run.add("three", 400);
  await run.wait_late();
  const rewritten = run.id_at(1, run.two)!;
  assert.ok(!run.ids().includes(rewritten), "the rewritten link kept the id of the old one");
  assert.ok(run.read_rows(5, 1).some(([id]) => id === run.ids()[0]), "a link that stayed lost its id");
  await run.draw_again([[run.ids()[0], "a"], [rewritten, "c"]], { read: 1 });
  run.chrome.clock.now += SEEN_MS - 250;
  run.chrome.press("b");
  assert.equal((await run.pick(5, rewritten))?.ok, false);
  assert.deepEqual(run.opened(), [`${WEB}one`]);

  const embed = frame_of(20, 20, "https://embed.test/player");
  const frames = start_on({}, (root) => root.append(embed), { more_state: RELOAD_STATE });
  const { pick } = await labelled(frames, 5, "yank", { filter: "frames", rapid: 1 });
  const id = frames.id_of(5, embed);
  await pick(embed);
  embed.src = "https://elsewhere.test/";
  frames.chrome.pass_time(250);
  await frames.flush();
  const [row] = frames.read_rows(5, 1);
  assert.ok(row && row[0] !== id, "a frame with another address kept its id");
});

test("a late read that finds the same links moved sends their new boxes, and one that moved by a pixel or two sends nothing", async () => {
  const late = async (left: number) => {
    const run = await link_session();
    await run.rapid_pick("a", run.ids()[0]);
    run.two.box = box(left, 20);
    await run.wait_late();
    return run;
  };
  const moved = await late(300);
  assert.deepEqual(moved.read_rows(5, 1).map(([id]) => id), moved.ids());
  await moved.draw_again([...moved.labels], { read: 1 });
  assert.deepEqual(moved.label_nodes().map((node) => node.style.left), ["20px", "300px"]);
  moved.chrome.clock.now += SEEN_MS - 250;
  moved.chrome.press("b");
  assert.equal((await moved.pick(5, moved.ids()[1]))?.ok, true, "a target that moved is not picked");
  assert.deepEqual(moved.opened(), [`${WEB}one`, `${WEB}two`]);
  assert.deepEqual((await late(202)).read_rows(5, 1), []);
});

test("a late read that finds nothing, gets no answer or meets a menu keeps the labels, and one that finds the page gone ends the session", async () => {
  const late = async (change: (run: LinkRun) => void) => {
    const run = await link_session();
    await run.rapid_pick("a", run.ids()[0]);
    change(run);
    run.chrome.pass_time(250);
    await run.no_answer();
    return run;
  };
  stays(await late((run) => void run.chrome.page_root.children.splice(0)), "nothing found");
  stays(await late((run) => run.child.kill()), "no answer");
  stays(await late((run) => void run.chrome.root.append(new Node("menupopup", { state: "open" } as never))), "a menu");
  for (const [what, leave] of LEAVES) ended_with(await late(leave), what);
});

test("a key while the late read is on its way drops it", async () => {
  const run = await link_session();
  await run.rapid_pick("a", run.ids()[0]);
  run.add("three", 400);
  run.chrome.pass_time(250);
  await settle();
  assert.equal(run.asked_again().length, 1);
  run.chrome.press("z");
  await run.flush();
  assert.deepEqual(run.read_rows(5, 1), []);
  stays(run, "a key");
});

test("an answer the module cannot place fails the reload with the labels left, and a late read of it does nothing", async () => {
  const broken = (run: LinkRun) =>
    Object.assign(run.chrome.browser, {
      getBoundingClientRect: () => {
        throw new Error("a dead browser");
      },
    });
  const run = await link_session();
  broken(run);
  assert.equal((await run.ask(1))?.ok, false);
  stays(run, "r");
  const late = await link_session();
  await late.rapid_pick("a", late.ids()[0]);
  broken(late);
  await late.wait_late();
  stays(late, "a late read");
});

test("with an extension that takes no second read the content route asks for none", async () => {
  const run = await link_session({ state: { hint_mode_keys: [] } });
  assert.equal((await run.ask(1))?.value, "none");
  await run.rapid_pick("a", run.ids()[0]);
  await run.wait_late();
  assert.deepEqual(run.asked_again(), []);
});

test("both passes of a grab and an item list on a restricted host never read again", async () => {
  const none = async (run: Run, session: number, what: string) => {
    run.chrome.press("r");
    const id = run.send("chrome_hints.reload", { session, read: 1 });
    await run.flush();
    assert.equal((plain(run.reply(id)) as { value?: string }).value, "none", what);
    assert.deepEqual(run.child.received().filter((message) => message.name === `${PREFIX}recollect`), [], what);
  };
  const board = grab_board();
  const grab = start_on({}, board.build, { more_state: RELOAD_STATE });
  grab.child.lend(board.routes);
  const { pick } = await labelled(grab, 5, "grab", { filter: "draggable" });
  await none(grab, 5, "the source pass");
  const token = Number(((await pick(board.cards[0]!)) as { value?: string }).value);
  assert.equal((await grab.collect(6, "grab", token, { filter: "drop" }))?.ok, true);
  await grab.label_all(6);
  await none(grab, 6, "the target pass");

  const { run: items } = item_run({ more_state: RELOAD_STATE });
  items.hint_key("I");
  assert.equal((await items.collect(5, "item", undefined, { filter: "lists" }))?.ok, true);
  await none(items, 5, "an item list");
});

test("a start page, an error page and about:logins read again, and no password field of about:logins gets a label", async () => {
  const read_again = async (options: Options, build: (root: Node) => void, change: (run: Run) => void) => {
    const run = start_on(options, build, { more_state: RELOAD_STATE });
    run.hint_key();
    assert.equal((await run.collect(5))?.ok, true, String(options.about));
    await run.label_all(5);
    change(run);
    run.chrome.press("r");
    const id = run.send("chrome_hints.reload", { session: 5, read: 1 });
    await run.flush();
    assert.equal((plain(run.reply(id)) as { value?: string }).value, "sent", String(options.about));
    return run;
  };
  const start = await read_again({ about: "about:home" }, (root) => root.append(link(`${WEB}one`, 20, 20)), (run) => run.chrome.page_root.append(Object.assign(link(`${WEB}two`, 200, 20), { ownerDocument: run.chrome.page })));
  assert.deepEqual(start.read_rows(5, 1).map(([, left]) => left), [20, 200]);

  const error = await read_again(error_options(), (root) => root.append(el("button", 20, 20)), () => undefined);
  assert.equal(error.read_rows(5, 1).length, 1);

  const { password, build } = logins_page({});
  const logins = await read_again(LOGINS, build, () => Object.assign(password, { type: "text" }));
  assert.ok(logins.read_rows(5, 1).length > 0);
  assert.ok(!logins.read_rows(5, 1).some(([, left, top]) => left === password.box.left && top === password.box.top + AREA.top), "a revealed password got a label");
  assert.equal(JSON.stringify(logins.child.sent).includes(SECRET), false);
});

test("the frame script answers a recollect only for its own open session, as it was collected", () => {
  const open = () => {
    const run = start_on({}, listing().build);
    run.child.ask("collect", { req: 3, inner: 10, kind: "restricted", action: "background", filter: "links", rapid: true });
    return run;
  };
  const last = (run: Run) => run.child.sent.at(-1)!.data;
  const refused: [string, Record<string, unknown>][] = [["another session", { session: 4 }], ["no session", {}], ["another document", { session: 3, inner: 11 }]];
  for (const [what, fields] of refused) {
    const run = open();
    run.child.ask("recollect", { req: 5, inner: 10, ...fields });
    assert.equal(last(run).error, "changed", what);
    assert.ok(run.child.listening() > 0, `${what} ended the session`);
  }
  const replaced = open();
  Object.assign(replaced.chrome.content, { windowGlobalChild: { innerWindowId: 11 } });
  replaced.child.ask("recollect", { req: 5, inner: 11, session: 3 });
  assert.equal(last(replaced).error, "changed", "a session of the document before");
  const closed = start_on({}, listing().build);
  closed.child.ask("recollect", { req: 5, inner: 10, session: 3 });
  assert.equal(last(closed).error, "changed");
  const off = open();
  off.firefox.set_pref(false);
  off.child.ask("recollect", { req: 5, inner: 10, session: 3 });
  assert.equal(last(off).error, "changed", "the module is off");
  const bad = open();
  const sent = bad.child.sent.length;
  for (const req of ["5", undefined, NaN]) bad.child.ask("recollect", { req, inner: 10, session: 3 });
  assert.equal(bad.child.sent.length, sent, "a request with no number was answered");

  // The request names no action or filter, and one that does changes nothing.
  const run = open();
  const first = last(run).rows as number[][];
  const timers = [...run.child.timers.keys()];
  run.child.ask("recollect", { req: 5, inner: 10, session: 3, action: "follow", filter: "every", kind: "logins" });
  assert.deepEqual(last(run).rows, first);
  assert.equal(run.child.timers.size, 1);
  assert.notDeepEqual([...run.child.timers.keys()], timers, "the idle time did not start over");

  // It keeps the read that shows and the new one, so a page read again and again holds no pile of elements.
  run.child.ask("recollect", { req: 6, inner: 10, session: 3 });
  const pick = (req: number, read?: number) => {
    run.child.ask("pick", { req, inner: 10, session: 3, id: first[0]![0], confirmed: false, ...(read !== undefined && { read }) });
    return last(run).ok === true;
  };
  assert.deepEqual([pick(10), pick(11, 5), pick(12, 6)], [true, false, true]);
  run.child.ask("recollect", { req: 7, inner: 10, session: 3, shows: 6 });
  assert.deepEqual([pick(13), pick(14, 6), pick(15, 7)], [false, true, true]);
  // An element that breaks the read leaves an answer, and the labels that show.
  run.chrome.page.querySelectorAll = () => {
    throw new Error("broken");
  };
  run.child.ask("recollect", { req: 8, inner: 10, session: 3, shows: 7 });
  assert.equal(last(run).error, "changed");
  assert.equal(pick(16, 7), true);
});

// ---- The media mode's wake: `f` in the media mode holds the player's controls shown, labels them first and reads once more.

const MEDIA_MODE_ATTRIBUTE = "desertfox-module-media";
const LATE_READ_MS = 250;

// A page with a link above a player, and the player's play button below the video. `moves` lists the clientX of each pointer event the video was sent.
function media_page({ lent = true, in_mode = true, state = RELOAD_STATE as Record<string, unknown> } = {}) {
  const above = link(`${WEB}above`, 20, 20);
  const video = el("video", 100, 100);
  const play = el("button", 120, 130);
  const player = new Node("div", { box: box(90, 90, 300, 200) });
  player.append(video, play);
  const moves: number[] = [];
  const record = video.dispatchEvent as (event: unknown) => boolean;
  Object.assign(video, { dispatchEvent: (event: PointerLike) => (moves.push(event.init.clientX as number), record(event)) });
  const run = start_on({}, (root) => root.append(above, player), { more_state: state });
  if (in_mode) run.chrome.browser.setAttribute(MEDIA_MODE_ATTRIBUTE, "10");
  if (lent) run.child.lend_media({ main_video: () => video, find_player: () => ({ player }) });
  const targets = () => run.pushes("chrome_hints.targets");
  const collect_asked = () => run.child.received().find((message) => message.name === `${PREFIX}collect`)!.data;
  const recollects = () => run.child.received().filter((message) => message.name === `${PREFIX}recollect`).length;
  const start = async (session = 5) => {
    assert.equal(run.hint_key(), true);
    const reply = await run.collect(session, "follow");
    assert.equal(reply?.ok, true);
  };
  const tick = () => [...run.child.intervals.values()].forEach((each) => each());
  const wait_late = async (ms = LATE_READ_MS) => {
    run.chrome.pass_time(ms);
    await run.flush();
  };
  return { ...run, above, video, play, player, moves, targets, collect_asked, recollects, start, tick, wait_late };
}

test("f in the media mode wakes the player at once and every 500 ms, sends the player's controls first, and sends `first` with the targets", async () => {
  const run = media_page();
  await run.start();
  assert.equal(run.collect_asked().wake, true);
  assert.deepEqual(run.video.dispatched, ["pointermove:0", "mousemove:0"], "the wake did not start with the collect");
  assert.equal(run.child.intervals.size, 1);
  run.tick();
  run.tick();
  assert.equal(run.video.dispatched.length, 6);
  // Each tick moves the point by a pixel, or a player that ignores a repeated point would not wake.
  assert.deepEqual([...new Set(run.moves)].length, 3);
  const [row] = run.targets();
  const rows = JSON.parse(row!.targets as string) as number[][];
  assert.equal(rows.length, 2);
  assert.equal(rows[0]![2], 130 + AREA.top, "the play button did not come first");
  assert.equal(row!.first, 1);
});

test("the wake goes to the control that covers the video's middle when it lies in the player", async () => {
  const run = media_page();
  const cover = el("div", 100, 100, {}, {});
  run.player.append(cover);
  cover.ownerDocument = run.video.ownerDocument;
  await run.start();
  assert.deepEqual(cover.dispatched, ["pointermove:0", "mousemove:0"]);
  assert.deepEqual(run.video.dispatched, []);
});

test("the wake stops at the session's end, at a clear, at a page event and when the media mode leaves", async () => {
  const ended = async (how: (run: Awaited<ReturnType<typeof media_page>>) => unknown) => {
    const run = media_page();
    await run.start();
    assert.equal(run.child.intervals.size, 1);
    await how(run);
    return run;
  };
  const cleared = await ended((run) => run.child.ask("clear", { inner: 10, session: 5 }));
  // The session's tag is the request number the parent minted, not the extension's.
  assert.equal(cleared.child.intervals.size, 1, "a clear of another session stopped the wake");
  const own = await ended((run) => {
    const req = (run.child.received().find((message) => message.name === `${PREFIX}collect`)!.data as { req: number }).req;
    run.child.ask("clear", { inner: 10, session: req });
  });
  assert.equal(own.child.intervals.size, 0, "a clear left the wake running");
  for (const type of ["scroll", "resize", "mousedown", "pagehide"]) {
    const run = await ended((each) => each.child.fire(type, { target: each.chrome.page }));
    assert.equal(run.child.intervals.size, 0, `${type} left the wake running`);
  }
  const idle = await ended((run) => void [...run.child.timers.values()].forEach((timer) => timer()));
  assert.equal(idle.child.intervals.size, 0, "the idle end left the wake running");
  // The mode leaves while the labels show: the routes go, and the next tick stops the wake.
  const left = await ended((run) => run.child.withdraw_media());
  assert.equal(left.child.intervals.size, 1);
  const before = left.video.dispatched.length;
  left.tick();
  assert.equal(left.child.intervals.size, 0, "the wake outlived the mode");
  assert.equal(left.video.dispatched.length, before, "a tick after the mode left still sent events");
  // The video leaves the page, or the page hides.
  const gone = await ended((run) => Object.assign(run.video, { parentNode: null }));
  gone.tick();
  assert.equal(gone.child.intervals.size, 0, "the wake outlived its video");
  const hidden = await ended((run) => Object.assign(run.chrome.page, { hidden: true }));
  hidden.tick();
  assert.equal(hidden.child.intervals.size, 0, "the wake ran on a hidden page");
});

test("a start outside the media mode, or in it with no routes lent, wakes nothing and ranks nothing", async () => {
  for (const [what, options] of [["no mode", { in_mode: false }], ["no routes", { lent: false }]] as [string, Parameters<typeof media_page>[0]][]) {
    const run = media_page(options);
    await run.start();
    assert.equal(run.collect_asked().wake, options?.in_mode === false ? undefined : true, what);
    assert.equal(run.child.intervals.size, 0, what);
    assert.deepEqual(run.video.dispatched, [], what);
    assert.equal("first" in run.targets()[0]!, false, what);
    const rows = JSON.parse(run.targets()[0]!.targets as string) as number[][];
    assert.equal(rows[0]![2], 20 + AREA.top, `${what} changed the order`);
    // No late read either.
    await run.wait_late();
    assert.equal(run.recollects(), 0, `${what} read late`);
  }
  // The mode of another document is no mode here.
  const other = media_page({ in_mode: false });
  other.chrome.browser.setAttribute(MEDIA_MODE_ATTRIBUTE, "9");
  await other.start();
  assert.equal(other.collect_asked().wake, undefined);
});

test("a page with no video in view wakes nothing even in the media mode", async () => {
  const run = media_page();
  run.child.lend_media({ main_video: () => undefined, find_player: () => ({ player: run.player }) });
  await run.start();
  assert.equal(run.child.intervals.size, 0);
  assert.equal("first" in run.targets()[0]!, false);
  await run.wait_late();
  assert.equal(run.recollects(), 0, "a start that woke nothing read late");
});

test("a woken start reads once more after 250 ms, with the player's controls still first, and a start that ended before then reads nothing", async () => {
  const run = media_page();
  await run.start();
  await run.wait_late(LATE_READ_MS - 1);
  assert.equal(run.recollects(), 0, "the late read came early");
  await run.wait_late(1);
  assert.equal(run.recollects(), 1);
  await run.label_all(5);
  await run.wait_late(5000);
  assert.equal(run.recollects(), 1, "the late read ran again");
  // The frame script keeps ranking on a read again, so the new labels keep the controls first.
  const req = (run.collect_asked() as { req: number }).req;
  run.child.ask("recollect", { req: 50, inner: 10, session: req });
  const again = run.child.sent.at(-1)!.data;
  assert.equal(again.first, 1);
  assert.equal((again.rows as number[][])[0]![2], 130);

  const quick = media_page();
  await quick.start();
  quick.child.fire("scroll", { target: quick.chrome.page });
  await quick.flush();
  assert.deepEqual(quick.pushes("chrome_hints.end"), [{ session: 5 }]);
  const asked = quick.recollects();
  await quick.wait_late(LATE_READ_MS * 4);
  assert.equal(quick.recollects(), asked, "a session that ended read the dead page");
  assert.equal(quick.child.intervals.size, 0);
});

test("a late read that finds the controls mounted sends them first with the new read", async () => {
  const run = media_page();
  await run.start();
  const mounted = el("button", 200, 130);
  run.player.append(mounted);
  mounted.ownerDocument = run.video.ownerDocument;
  await run.wait_late();
  const read = run.pushes("chrome_hints.targets").filter((args) => args.read === 1);
  assert.equal(read.length, 1);
  assert.equal(read[0]!.first, 2, "the new control did not join the leading rows");
});

test("a `first` that is missing, negative, fractional, text or past the row count is ignored by the parent", async () => {
  for (const first of [undefined, -1, 0.5, "1", null, 3, 2 ** 40, NaN]) {
    const run = media_page();
    run.child.tamper.with = (sent) => (sent.name === `${PREFIX}targets` && Array.isArray(sent.data.rows) ? { ...sent, data: { ...sent.data, first } } : sent);
    await run.start();
    assert.equal("first" in run.targets()[0]!, false, `first ${String(first)} reached the extension`);
  }
  const run = media_page();
  run.child.tamper.with = (sent) => (sent.name === `${PREFIX}targets` && Array.isArray(sent.data.rows) ? { ...sent, data: { ...sent.data, first: 2 } } : sent);
  await run.start();
  assert.equal(run.targets()[0]!.first, 2, "a first of every row is a valid first");
  // A `woken` that is not true wakes no late read.
  const other = media_page();
  other.child.tamper.with = (sent) => (sent.name === `${PREFIX}targets` && Array.isArray(sent.data.rows) ? { ...sent, data: { ...sent.data, woken: 1 } } : sent);
  await other.start();
  await other.wait_late();
  assert.equal(other.recollects(), 0);
});

test("a woken start with no target stays open for the late read, which labels the controls that mount then, and ends with the nothing notice when that read finds none too", async () => {
  const empty = () => {
    const run = media_page();
    // Only the player's own controls: none yet, since the bar is hidden.
    run.play.checkVisibility = () => false;
    run.above.checkVisibility = () => false;
    return run;
  };
  const mounted = empty();
  await mounted.start();
  assert.equal(mounted.child.intervals.size, 1, "the wake stopped with nothing to label");
  assert.equal(mounted.held(), "chrome_hints");
  assert.deepEqual(mounted.pushes("chrome_hints.end"), []);
  mounted.play.checkVisibility = () => true;
  await mounted.wait_late();
  const read = mounted.pushes("chrome_hints.targets").filter((args) => args.read === 1);
  assert.equal(read.length, 1, "the late read sent no controls");
  assert.equal(read[0]!.first, 1);
  // The extension's draw of that read shows its labels, though the session drew none before.
  const rows = JSON.parse(read[0]!.targets as string) as number[][];
  await mounted.draw(5, rows.map(([id], index) => [id!, "as"[index]!]), 1, { read: 1 });
  assert.equal(mounted.label_nodes().length, rows.length, "the late read's labels did not show");

  const nothing = empty();
  await nothing.start();
  await nothing.wait_late();
  assert.deepEqual(nothing.pushes("chrome_hints.end"), [{ session: 5, empty: 1 }], "the end did not say the read was empty");
  assert.equal(nothing.held(), undefined);
  assert.equal(nothing.child.intervals.size, 0, "the wake outlived the empty session");

  // Without the second read the start says there is nothing, as before, and the frame script's wake goes.
  const plain_start = media_page({ state: {} });
  plain_start.play.checkVisibility = () => false;
  plain_start.above.checkVisibility = () => false;
  assert.equal(plain_start.hint_key(), true);
  assert.equal((await plain_start.collect(5, "follow"))?.ok, false);
  await plain_start.flush();
  assert.equal(plain_start.child.intervals.size, 0);
  assert.equal(plain_start.held(), undefined);
});

test("a read that throws in a woken start answers `changed` and stops the wake", async () => {
  const run = media_page();
  run.chrome.page.querySelectorAll = () => {
    throw new Error("broken");
  };
  assert.equal(run.hint_key(), true);
  assert.equal((await run.collect(5, "follow"))?.ok, false);
  await run.flush();
  assert.equal(run.child.intervals.size, 0, "the wake ran on after a failed start");
  assert.equal(run.child.sent.at(-1)!.data.error, "changed");
});

test("a key typed while a woken start with no target waits is held for the first labels, and the late read still labels the controls that mount", async () => {
  const run = media_page();
  run.play.checkVisibility = () => false;
  run.above.checkVisibility = () => false;
  await run.start();
  assert.equal(run.held(), "chrome_hints");
  // The extension draws nothing for no target, so the key is early and drops no read.
  run.chrome.press("s");
  run.play.checkVisibility = () => true;
  await run.wait_late();
  assert.equal(run.pushes("chrome_hints.targets").filter((args) => args.read === 1).length, 1);
  assert.deepEqual(run.pushes("chrome_hints.end"), []);
  assert.equal(run.held(), "chrome_hints");
});

test("an empty draw from the extension ends a session, so a start with no target must get none", async () => {
  const run = media_page();
  run.play.checkVisibility = () => false;
  run.above.checkVisibility = () => false;
  await run.start();
  await run.draw(5, [], 1);
  assert.deepEqual(run.pushes("chrome_hints.end"), [{ session: 5 }]);
});

test("a late read the page cannot answer ends a woken start with no target and stops the wake, with no notice since the page changed", async () => {
  const run = media_page();
  run.play.checkVisibility = () => false;
  run.above.checkVisibility = () => false;
  await run.start();
  run.chrome.page.querySelectorAll = () => {
    throw new Error("broken");
  };
  await run.wait_late();
  assert.deepEqual(run.pushes("chrome_hints.end"), [{ session: 5 }]);
  assert.equal(run.child.intervals.size, 0);
});

test("a page that mounts a login form while the wake's events run gets no labels, and the wake stops", async () => {
  const run = media_page();
  const record = run.video.dispatchEvent as (event: unknown) => boolean;
  Object.assign(run.video, {
    dispatchEvent: (event: unknown) => {
      const field = el("input", 300, 400, { type: "password" }, { type: "password" });
      field.ownerDocument = run.chrome.page;
      run.chrome.page_root.append(field);
      return record(event);
    },
  });
  assert.equal(run.hint_key(), true);
  const reply = await run.collect(5, "follow");
  assert.equal(reply?.ok, false);
  await run.flush();
  assert.equal(run.child.sent.at(-1)!.data.error, "login_form");
  assert.deepEqual(run.pushes("chrome_hints.targets"), [], "targets of a page the rule refuses left the frame script");
  assert.equal(run.child.intervals.size, 0, "the wake ran on");
  assert.equal(run.held(), undefined);
});
