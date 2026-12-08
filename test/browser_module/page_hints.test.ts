// Hints on Firefox's own pages in the parent process (browser_module/desertfox-chrome-hints.js, the page place): about:preferences, about:addons, about:config and the rest of its allowlist.
// It drives the security rules of that place: a session starts only from the user's own hint key (a token used once), a pick runs only when the user's keys spelled its label, a grant and every about:config write wait for the user's Enter,
// the Enter note carries its own look, and a new tab or a copy takes only a web address, which never leaves the module.
import assert from "node:assert/strict";
import { test } from "node:test";
import * as protocol from "../../src/shared/browser_module_protocol.ts";
import { hello_of } from "../support/module_hello.ts";
import { key_event } from "./fake_firefox.ts";
import { Node } from "./chrome_dom.ts";
import { box, browser_with_dialog, button, chrome_document, chrome_window, plain, settle, started } from "./chrome_windows.ts";
import type { Firefox } from "./chrome_windows.ts";

const PAGE_LAYER = "desertfox-page-hints";
// How long a grant's mark shows before an Enter counts: Firefox's `security.notification_enable_delay` when unset.
const DWELL_MS = 500;
// How long after the first labels show a key starts to count toward one.
const SEEN_MS = 300;

type Opened = { address: string; options: { inBackground: boolean; triggeringPrincipal: unknown } };

// A browser window whose selected tab shows `url` in this process, under the system principal. `build` fills the page. The page sits 80 px down, under the toolbars.
function about_page(firefox: Firefox, url: string, build: (root: Node) => void, { remote = false, principal = { isSystemPrincipal: true } as unknown, zoom = 1, browser_box = box(0, 80, 1200, 700) } = {}) {
  const browser = Object.assign(new Node("browser", { box: browser_box }), { isRemoteBrowser: remote, innerWindowID: 10, contentDocument: undefined as unknown });
  const opened: Opened[] = [];
  const tabs = {
    selectedTab: { userContextId: 0 } as unknown,
    selectedBrowser: browser as unknown,
    addTab: (address: string, options: Opened["options"]) => (opened.push({ address, options }), { opened: address }),
  };
  const window = chrome_window(firefox, "navigator:browser", (root) => root.append(button("reload-button", 10), browser));
  Object.assign(window.win, { gBrowser: tabs });
  // The right clicks the page's window was asked to send as a real mouse would, as [type, x, y, event options, widget options].
  const synthesized: unknown[][] = [];
  const page_view = Object.assign(new Node("#pagewindow"), { browsingContext: { embedderElement: browser, fullZoom: zoom }, MouseEvent: PointerLike, PointerEvent: PointerLike, synthesizeMouseEvent: (...args: unknown[]) => void synthesized.push(args) });
  const page_root = new Node("html");
  build(page_root);
  const page = chrome_document(page_root, page_view, url);
  Object.assign(page.document, { nodePrincipal: principal });
  page.own();
  browser.contentDocument = page.document;
  window.own();
  const body = new Node("body");
  window.focus(body);
  Object.assign(body, { ownerDocument: page.document });
  return { ...window, browser, page_root, page_view, page: page.document, tabs, opened, synthesized };
}

// The pointer events the page's window builds: the class name says which constructor made one.
class PointerLike {
  type: string;
  init: Record<string, unknown>;
  constructor(type: string, init: Record<string, unknown>) {
    this.type = type;
    this.init = init;
  }
}
// An element of a page with a box in the page's own pixels. `dispatched` lists the pointer events it was sent, as `type:detail` (the detail is the click count of a mouse event).
const el = (local_name: string, left: number, top: number, props: Partial<Node> & Record<string, unknown> = {}) => {
  const node = Object.assign(new Node(local_name, { box: box(left, top) }), { dispatched: [] as string[] }, props);
  return Object.assign(node, { dispatchEvent: (event: PointerLike) => (node.dispatched.push(`${event.type}:${event.init.detail ?? 0}`), true) });
};
const link = (href: string, left: number, top: number) => el("a", left, top, { href });
const field = (left: number, top: number) => {
  const node = Object.assign(el("input", left, top, { type: "search" }), { focused: 0 });
  return Object.assign(node, { focus: () => void node.focused++ });
};

type Page = ReturnType<typeof about_page>;

function start_on(url: string, build: (root: Node) => void, options: Parameters<typeof about_page>[3] = {}, more_state: Record<string, unknown> = {}) {
  const run = started((firefox) => about_page(firefox, url, build, options), { state: { v: 1, enabled: true, keys: [], tabs: {}, page_hints: true, ...more_state } });
  const chrome = run.chrome as unknown as Page;
  const copied: string[] = [];
  run.firefox.Components.classes["@mozilla.org/widget/clipboardhelper;1"] = { getService: () => ({ copyString: (text: string) => copied.push(text) }) };
  Object.assign(run.firefox.Services.scriptSecurityManager as object, { createNullPrincipal: (attrs: unknown) => ({ null_principal: attrs }) });
  const core = run.firefox.Services.desertfox_browser_module as { page_hints(): { handles(browser: unknown): boolean; start(args: unknown): boolean } | undefined };
  // The key taker's call on the user's hint key, with the key's own event.
  const hint_key = (keys = "f", count = 0, event = key_event("f")) => core.page_hints()!.start({ window: chrome.win, browser: chrome.browser, event, keys, count });
  const wants = () => run.pushes("page_hints.want");
  const collect = async (session: number, action = "follow", start = wants().at(-1)?.start as number, more: Record<string, unknown> = {}) => {
    const id = run.send("page_hints.collect", { session, start, action, colors: "", ...more });
    await settle();
    return run.reply(id);
  };
  // The targets of `session`, by the element each is at.
  const rows = (session: number) => run.pushes("chrome_hints.targets").filter((args) => args.session === session).flatMap((args) => JSON.parse(args.targets as string) as number[][]);
  const id_of = (session: number, element: Node) => rows(session).find(([, left, top]) => left === Math.round(element.box.left) && top === Math.round(element.box.top) + 80)?.[0];
  // Labels the session's targets "a", "b", ... in the order collected.
  const label_all = async (session: number) => {
    const labelled = rows(session).map(([id], index) => [id!, String.fromCharCode(97 + index)] as [number, string]);
    await run.draw(session, labelled);
    chrome.clock.now += SEEN_MS;
    return new Map(labelled);
  };
  const page_layers = () => chrome.root.children.filter((child) => child.className === PAGE_LAYER);
  const marked = () => page_layers().some((host) => host.shadow!.descendants().some((node) => node.className === "desertfox-confirm"));
  return { ...run, chrome, copied, core, hint_key, wants, collect, rows, id_of, label_all, page_layers, marked };
}

// A session of `action` on the page, its targets labelled, and the user's keys for `element` typed so its pick may run.
async function labelled_session(run: ReturnType<typeof start_on>, session: number, action = "follow", more: Record<string, unknown> = {}) {
  assert.equal(run.hint_key(), true);
  assert.equal((await run.collect(session, action, undefined, more))?.ok, true);
  const labels = await run.label_all(session);
  const pick = async (element: Node, typed = true) => {
    const id = run.id_of(session, element);
    assert.ok(id, `no label on ${element.id || element.localName}`);
    if (typed) run.chrome.press(labels.get(id)!);
    return run.pick(session, id);
  };
  return { labels, pick };
}

const preferences = () => {
  const parts = { toggle: el("moz-toggle", 20, 20), search: field(200, 20), learn_more: link("https://support.mozilla.org/kb/x", 20, 100), anchor: link("about:preferences#privacy", 200, 100) };
  return { parts, build: (root: Node) => root.append(...Object.values(parts)) };
};

test("the key taker's start asks the extension once with a token and holds the window's keys, and the collect for it labels the page's controls, links and fields in the page's own layer", async () => {
  const { parts, build } = preferences();
  const run = start_on("about:preferences", build);
  assert.equal(run.core.page_hints()!.handles(run.chrome.browser), true);
  assert.equal(run.hint_key("F", 3), true);
  assert.deepEqual(run.wants().map(({ keys, count }) => ({ keys, count })), [{ keys: "F", count: 3 }]);
  assert.ok(protocol.validate_message_list(run.from_module(), protocol.MODULE_TO_EXTENSION_KINDS, Date.now()).ok);
  assert.equal(run.held(), "chrome_hints");
  assert.deepEqual(await run.collect(5), { v: 1, reply_to: "r0", ok: true });
  assert.equal(run.rows(5).length, 4);
  for (const element of Object.values(parts)) assert.ok(run.id_of(5, element), `${element.localName} got no label`);
  assert.equal(run.page_layers().length, 1, "the labels are not in the window's own page layer");
  assert.equal(run.chrome.page_root.children.length, 4, "a label went into the page's own DOM");
  assert.equal(((run.firefox.hello() as { off?: string[] }).off ?? []).includes("chrome-hints"), false);
});

test("a token works once, only for a page collect, and only while fresh; a chrome collect_here with it opens nothing", async () => {
  const { build } = preferences();
  const run = start_on("about:preferences", build);
  run.hint_key();
  const token = run.wants()[0]!.start as number;
  assert.equal((await run.collect_here(5, token))?.error, "The hint key is stale", "a page token opened a chrome session");
  assert.equal((await run.collect(6, "follow", token))?.error, "The hint key is stale", "the token outlived its refused use");
  run.hint_key();
  const second = run.wants()[1]!.start as number;
  assert.equal((await run.collect(7, "follow", second))?.ok, true);
  assert.equal((await run.collect(8, "follow", second))?.error, "The hint key is stale");
  assert.equal((await run.collect(9, "follow", second + 1))?.error, "The hint key is stale", "a token the module never made opened a session");
  run.send("chrome_hints.clear", { session: 7 });
  await settle();
  run.hint_key();
  run.chrome.fire_timers();
  assert.equal(run.held(), undefined, "an unanswered start kept the window's keys");
  assert.equal((await run.collect(10))?.error, "The hint key is stale");
});

test("no start comes from a key a script made, from a page the module does not label, or from a page another process shows", () => {
  const { build } = preferences();
  const synthetic = start_on("about:preferences", build);
  assert.equal(synthetic.hint_key("f", 0, key_event("f", { isTrusted: false })), false);
  for (const [url, options] of [["about:logins", {}], ["about:preferences", { remote: true }], ["about:preferences", { principal: { isSystemPrincipal: false } }]] as const) {
    const run = start_on(url, preferences().build, options);
    assert.equal(run.core.page_hints()!.handles(run.chrome.browser), false, `${url} ${JSON.stringify(options)}`);
    assert.equal(run.hint_key(), false, `${url} ${JSON.stringify(options)}`);
    assert.deepEqual(run.wants(), []);
    assert.equal(run.held(), undefined);
  }
  assert.deepEqual(synthetic.wants(), []);
});

test("the extension's refusal of the start ends it at once and gives the keys back", async () => {
  const run = start_on("about:preferences", preferences().build);
  run.hint_key("; v");
  const want = run.from_module().find((message) => message.kind === "page_hints.want") as unknown as { id: string };
  const list = (run.firefox.read_holder(protocol.BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY) ?? []) as unknown[];
  run.firefox.extension_writes(protocol.BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY, [...list, { v: 1, reply_to: want.id, ok: false, error: "the request failed" }]);
  await settle();
  assert.equal(run.held(), undefined, "a refused start held the window's keys");
  assert.equal(run.chrome.press("j").prevented, false);
});

test("a pick runs only when the user's own keys spelled its label: a message alone, another label's keys or old keys click nothing", async () => {
  const { parts, build } = preferences();
  const run = start_on("about:preferences", build);
  const { pick } = await labelled_session(run, 5);
  assert.equal((await pick(parts.toggle, false))?.error, "The keys typed do not name this hint");
  assert.equal(parts.toggle.clicks, 0, "an extension's pick with no key clicked");
  assert.equal(run.held(), undefined, "a refused pick left the session holding the keys");

  const other = start_on("about:preferences", preferences().build);
  const second = await labelled_session(other, 6);
  const toggle = other.chrome.page_root.children[0]!;
  const id = other.id_of(6, toggle)!;
  // "b" spells another target's label.
  other.chrome.press(second.labels.get(id) === "a" ? "b" : "a");
  assert.equal((await other.pick(6, id))?.error, "The keys typed do not name this hint");
  assert.equal(toggle.clicks, 0);

  const late = start_on("about:preferences", preferences().build);
  const third = await labelled_session(late, 7);
  const late_toggle = late.chrome.page_root.children[0]!;
  const late_id = late.id_of(7, late_toggle)!;
  late.chrome.press(third.labels.get(late_id)!);
  late.chrome.clock.now += 3000;
  assert.equal((await late.pick(7, late_id))?.error, "The keys typed do not name this hint", "keys typed long before the pick still counted");
  assert.equal(late_toggle.clicks, 0);

  const right = start_on("about:preferences", preferences().build);
  const fourth = await labelled_session(right, 8);
  const right_toggle = right.chrome.page_root.children[0]!;
  assert.equal((await fourth.pick(right_toggle))?.ok, true);
  assert.equal(right_toggle.clicks, 1, "the user's own keys did not click");
});

test("Backspace takes a typed letter back, a letter that continues no label changes nothing, and a later draw may not swap labels", async () => {
  const run = start_on("about:preferences", preferences().build);
  run.hint_key();
  await run.collect(5);
  const rows = run.rows(5);
  const [first, second] = [rows[0]![0]!, rows[1]![0]!];
  await run.draw(5, rows.map(([id], index) => [id!, ["aa", "ab", "ba", "bb"][index]!]));
  run.chrome.clock.now += SEEN_MS;
  for (const key of ["a", "z", "Backspace", "b", "a"]) run.chrome.press(key);
  // Typed now: "ba", the third label. The extension's draw that gives the first target "ba" is dropped.
  await run.draw(5, [[first, "ba"], [second, "aa"]], 2);
  assert.equal((await run.pick(5, first))?.error, "The keys typed do not name this hint");
  const again = start_on("about:preferences", preferences().build);
  again.hint_key();
  await again.collect(6);
  const target = again.rows(6)[2]![0]!;
  await again.draw(6, again.rows(6).map(([id], index) => [id!, ["aa", "ab", "ba", "bb"][index]!]));
  again.chrome.clock.now += SEEN_MS;
  for (const key of ["a", "Backspace", "b", "a"]) again.chrome.press(key);
  assert.equal((await again.pick(6, target))?.ok, true);
});

test("a first draw with two targets under one label, or one label the start of another, shows nothing and picks nothing", async () => {
  for (const labels of [["a", "a", "b", "c"], ["a", "ab", "b", "c"]]) {
    const run = start_on("about:preferences", preferences().build);
    run.hint_key();
    await run.collect(5);
    const rows = run.rows(5);
    await run.draw(5, rows.map(([id], index) => [id!, labels[index]!]));
    const shown = run.page_layers()[0]!.shadow!.children.find((child) => child.className === "desertfox-hints")!.children;
    assert.equal(shown.length, 0, `labels ${labels.join(" ")} were drawn`);
    run.chrome.clock.now += SEEN_MS;
    run.chrome.press("a");
    // The user types "a" on the way to "ab", and the extension names the target of "a".
    assert.equal((await run.pick(5, rows[0]![0]!))?.ok, false, `labels ${labels.join(" ")}`);
    assert.equal(run.chrome.page_root.children[0]!.clicks, 0, `labels ${labels.join(" ")}: the pick clicked`);
  }
});

test("keys typed before the labels showed, or at once after, spell no label", async () => {
  for (const before_draw of [true, false]) {
    const run = start_on("about:preferences", preferences().build);
    run.hint_key();
    await run.collect(5);
    const rows = run.rows(5);
    const labelled = rows.map(([id], index) => [id!, String.fromCharCode(97 + index)] as [number, string]);
    if (before_draw) run.chrome.press("a");
    await run.draw(5, labelled);
    if (!before_draw) run.chrome.press("a");
    assert.equal((await run.pick(5, rows[0]![0]!))?.error, "The keys typed do not name this hint", before_draw ? "a key typed before the first draw counted" : "a key typed as the labels drew counted");
    assert.equal(run.chrome.page_root.children[0]!.clicks, 0);
  }
});

test("a held key or steady taps past the labels' first moments spell nothing; a key after a pause with the labels shown does", async () => {
  for (const kind of ["held", "tapped", "paused"]) {
    const run = start_on("about:preferences", preferences().build);
    run.hint_key();
    await run.collect(5);
    const rows = run.rows(5);
    await run.draw(5, rows.map(([id], index) => [id!, String.fromCharCode(97 + index)] as [number, string]));
    if (kind === "paused") run.chrome.clock.now += SEEN_MS;
    else {
      // A key every 100 ms runs past the first 300 ms after the draw.
      for (let at = 0; at < 4; at++) {
        run.chrome.press("j", { repeat: kind === "held" && at > 0 });
        run.chrome.clock.now += 100;
      }
    }
    run.chrome.press("a", { repeat: kind === "held" });
    const result = await run.pick(5, rows[0]![0]!);
    if (kind === "paused") assert.equal(result?.ok, true, "a key after a pause did not spell");
    else assert.equal(result?.error, "The keys typed do not name this hint", `a ${kind} key spelled a label`);
  }
});

test("a page's labels take no sheet and no theme from the extension: each is styled inline in a layer with no link", async () => {
  const run = start_on("about:preferences", preferences().build);
  run.hint_key();
  run.send("page_hints.collect", { session: 5, start: run.wants()[0]!.start, action: "follow", colors: JSON.stringify({ dark: { primary: "#ff0000" } }) });
  await settle();
  await run.label_all(5);
  const host = run.page_layers()[0]!;
  const parts = host.shadow!.descendants();
  assert.equal(parts.filter((node) => node.localName === "link").length, 0, "the page layer links the extension's sheet");
  assert.equal((host.shadow as unknown as { adoptedStyleSheets?: unknown[] }).adoptedStyleSheets, undefined, "the page layer took the theme");
  const label = parts.find((node) => node.className === "desertfox-hint")!;
  assert.match(String(label.style.cssText), /position: fixed;.*background: #7fa3c9;/);
});

test("a field pick focuses it and ends the session, so the bar can say INSERT and Escape is #1027's again; while the session runs, Escape ends it here", async () => {
  const { parts, build } = preferences();
  const run = start_on("about:preferences", build);
  const { pick } = await labelled_session(run, 5);
  assert.equal((await pick(parts.search))?.ok, true);
  assert.equal(parts.search.focused, 1);
  assert.equal(run.held(), undefined);
  assert.equal(run.page_layers().length, 0, "the page layer outlived the pick, so the bar keeps HINT");

  const escape = start_on("about:preferences", preferences().build);
  await labelled_session(escape, 6);
  const event = escape.chrome.press("Escape");
  assert.ok(event.prevented && event.stopped, "the session's Escape went on to the core, which would blur a field");
  assert.equal(escape.held(), undefined);
  assert.equal(escape.page_layers().length, 0);
  assert.deepEqual(escape.pushes("chrome_hints.end").map((args) => args.session), [6]);
});

test("a click on the page, a tab switch and the page going away each end the start and the session", async () => {
  for (const end of ["mousedown", "pagehide", "TabSelect"]) {
    for (const phase of ["start", "session"]) {
      const run = start_on("about:preferences", preferences().build);
      run.hint_key();
      if (phase === "session") assert.equal((await run.collect(5))?.ok, true);
      if (end === "TabSelect") run.chrome.win.fire(end);
      else run.chrome.page_view.fire(end);
      assert.equal(run.held(), undefined, `${end} during the ${phase}`);
      assert.equal(run.page_layers().length, 0, `${end} during the ${phase}`);
    }
  }
});

test("a collect for a page that changed since the key opens nothing", async () => {
  const run = start_on("about:preferences", preferences().build);
  run.hint_key();
  run.chrome.browser.innerWindowID = 11;
  assert.equal((await run.collect(5))?.error, "The page changed");
  assert.equal(run.page_layers().length, 0);
});

test("on about:addons a grant control and Remove only mark the control, and the user's own Enter in that window clicks it", async () => {
  const permission = el("moz-toggle", 20, 20);
  permission.setAttribute("permission-key", "history");
  const private_allow = el("input", 20, 60, { type: "radio", name: "private-browsing" });
  private_allow.setAttribute("type", "radio");
  const remove = el("panel-item", 20, 100);
  remove.setAttribute("action", "remove");
  const remove_button = el("button", 20, 100);
  remove.openOrClosedShadowRoot = Object.assign(new Node("#shadow"), { host: remove });
  remove.openOrClosedShadowRoot.append(remove_button);
  const plain_toggle = el("moz-toggle", 20, 140);
  // Enabling an add-on again, undoing its removal and always activating a plugin.
  const [enable, undo, activate] = ["toggle-disabled", "undo", "always-activate"].map((action, index) => {
    const control = el("moz-button", 300, 20 + 40 * index);
    control.setAttribute("action", action);
    return control;
  });
  const parts = { permission, private_allow, remove_button, plain_toggle };
  const build = (root: Node) => root.append(permission, private_allow, remove, plain_toggle, enable!, undo!, activate!);
  for (const target of [permission, private_allow, remove_button, enable!, undo!, activate!]) {
    const run = start_on("about:addons", build);
    const { pick } = await labelled_session(run, 5);
    assert.equal((await pick(target))?.ok, true);
    assert.equal(target.clicks, 0, `a pick of ${target.localName} ${target.getAttribute("action") ?? ""} granted with no Enter`);
    assert.ok(run.marked(), `no mark on ${target.localName}`);
    run.chrome.press("Enter", { isTrusted: false });
    assert.equal(target.clicks, 0, "a synthetic Enter granted");
    run.chrome.clock.now += DWELL_MS;
    assert.ok(run.chrome.press("Enter").prevented);
    assert.equal(target.clicks, 1, `the user's Enter did not click ${target.localName}`);
    assert.equal(run.held(), undefined);
    target.clicks = 0;
  }
  const run = start_on("about:addons", build);
  const { pick } = await labelled_session(run, 6);
  assert.equal((await pick(parts.plain_toggle))?.ok, true);
  assert.equal(plain_toggle.clicks, 1, "a toggle that grants nothing waited for Enter");
});

test("a click in the page or the page going away ends a grant's mark, so a later Enter grants nothing", async () => {
  for (const end of ["mousedown", "pagehide"]) {
    const permission = el("moz-toggle", 20, 20);
    permission.setAttribute("permission-key", "history");
    const run = start_on("about:addons", (root) => root.append(permission));
    const { pick } = await labelled_session(run, 5);
    await pick(permission);
    assert.ok(run.marked());
    run.chrome.page_view.fire(end);
    assert.equal(run.marked(), false, `${end} left the mark`);
    assert.equal(run.held(), undefined, `${end} left the keys held`);
    run.chrome.clock.now += DWELL_MS;
    run.chrome.press("Enter");
    assert.equal(permission.clicks, 0, `an Enter after ${end} granted`);
  }
});

test("the Enter note takes no sheet and no theme from the extension: its layer holds only the mark, styled inline", async () => {
  const permission = el("moz-toggle", 20, 20);
  permission.setAttribute("permission-key", "history");
  const run = start_on("about:addons", (root) => root.append(permission));
  const { pick } = await labelled_session(run, 5);
  await pick(permission);
  const host = run.page_layers()[0]!;
  const parts = host.shadow!.descendants();
  assert.equal(parts.filter((node) => node.localName === "link").length, 0, "the mark's layer links the extension's sheet");
  const note = parts.find((node) => node.className === "desertfox-hint")!;
  assert.equal(note.textContent, "Enter");
  assert.match(String(note.style.cssText), /background: #ffd000; color: #000000;.*visibility: visible; display: block;/);
  assert.equal(String(note.style.cssText).includes("var("), false, "the note reads a theme variable");
});

test("on about:config every write waits for Enter, the search box and the filter do not, and the risk warning's button never gets a label", async () => {
  const prefs = el("table", 0, 200, { id: "prefs" });
  const toggle = el("button", 20, 220, { className: "button-toggle" });
  const reset = el("button", 100, 220, { className: "button-reset" });
  const add = el("button", 180, 220, { className: "button-add" });
  prefs.append(toggle, reset, add);
  const search = field(20, 20);
  const only_modified = el("input", 300, 20);
  only_modified.setAttribute("type", "checkbox");
  Object.assign(only_modified, { type: "checkbox" });
  const warning = el("button", 400, 20, { id: "warningButton" });
  const build = (root: Node) => root.append(search, only_modified, warning, prefs);
  const run = start_on("about:config", build);
  assert.equal(run.hint_key(), true);
  await run.collect(5);
  assert.equal(run.id_of(5, warning), undefined, "the risk warning's button got a label");
  run.send("chrome_hints.clear", { session: 5 });
  await settle();
  for (const target of [toggle, reset, add]) {
    const each = start_on("about:config", build);
    const { pick } = await labelled_session(each, 6);
    assert.equal((await pick(target))?.ok, true);
    assert.equal(target.clicks, 0, `${target.className} wrote with no Enter`);
    assert.ok(each.marked());
    each.chrome.clock.now += DWELL_MS;
    each.chrome.press("Enter");
    assert.equal(target.clicks, 1, `${target.className} did not run on Enter`);
  }
  const free = start_on("about:config", build);
  const { pick } = await labelled_session(free, 7);
  assert.equal((await pick(only_modified))?.ok, true);
  assert.equal(only_modified.clicks, 1, "the filter checkbox waited for Enter");
});

test("a tab, a background tab and a copy label only links to the web, take the address from the page, and open it with a null principal", async () => {
  const { parts, build } = preferences();
  for (const action of ["tab", "background", "yank"]) {
    const run = start_on("about:preferences", build);
    const { pick } = await labelled_session(run, 5, action);
    assert.deepEqual(run.rows(5).map(([id]) => id), [run.id_of(5, parts.learn_more)], `${action} labelled a control or an about: link`);
    assert.equal((await pick(parts.learn_more))?.ok, true);
    assert.equal(parts.learn_more.clicks, 0);
    if (action === "yank") {
      assert.deepEqual(run.copied, ["https://support.mozilla.org/kb/x"]);
      assert.deepEqual(run.chrome.opened, []);
    } else {
      assert.deepEqual(plain(run.chrome.opened.map(({ address, options }) => ({ address, background: options.inBackground, principal: options.triggeringPrincipal }))), [{ address: "https://support.mozilla.org/kb/x", background: action === "background", principal: { null_principal: { userContextId: 0 } } }]);
      assert.deepEqual((run.chrome.tabs.selectedTab as { opened?: string }).opened, action === "tab" ? "https://support.mozilla.org/kb/x" : undefined);
    }
    // No address went out: the module's messages hold ids, boxes and keys only.
    assert.equal(JSON.stringify(run.from_module()).includes("support.mozilla.org"), false, "the address crossed to the extension");
  }
  const none = start_on("about:preferences", (root) => root.append(link("about:preferences#privacy", 20, 20), link("javascript:alert(1)", 20, 60)));
  none.hint_key();
  assert.equal((await none.collect(5, "yank"))?.error, "Nothing to hint here");
});

test("a rapid tab pick opens one tab and ends the session, and a rapid background pick keeps it", async () => {
  for (const [action, stays] of [["tab", false], ["background", true]] as const) {
    const run = start_on("about:preferences", (root) => root.append(link("https://one.test/", 20, 20), link("https://two.test/", 200, 20)));
    const [one] = run.chrome.page_root.children as [Node];
    const { pick } = await labelled_session(run, 5, action, { filter: "links", rapid: 1 });
    assert.equal((await pick(one))?.ok, true);
    assert.deepEqual(run.chrome.opened.map(({ address }) => address), ["https://one.test/"]);
    assert.equal(run.page_layers().length, stays ? 1 : 0, `${action}: layers after the pick`);
    assert.equal(run.held() !== undefined, stays, `${action}: keys after the pick`);
  }
});

const image = (src: string, left: number, top: number) => el("img", left, top, { currentSrc: src, src });

test("the links filter labels links only and a pick clicks one, and the images filter labels images only and opens or copies their web address", async () => {
  const { parts, build } = preferences();
  const run = start_on("about:preferences", build);
  const { pick } = await labelled_session(run, 5, "follow", { filter: "links" });
  assert.deepEqual(run.rows(5).map(([id]) => id).sort(), [run.id_of(5, parts.learn_more)!, run.id_of(5, parts.anchor)!].sort(), "the links filter labelled a control");
  assert.equal((await pick(parts.learn_more))?.ok, true);
  assert.equal(parts.learn_more.clicks, 1);

  const pic = image("https://example.test/a.png", 20, 200);
  const data = image("data:image/png;base64,AAAA", 200, 200);
  for (const [action, where] of [["tab", "tab"], ["background", "background"]] as const) {
    const images = start_on("about:preferences", (root) => root.append(...Object.values(preferences().parts), pic, data));
    const picked = await labelled_session(images, 6, action, { filter: "images" });
    assert.deepEqual(images.rows(6).map(([id]) => id), [images.id_of(6, pic)], "a control, a link or a data: image was labelled");
    assert.equal((await picked.pick(pic))?.ok, true);
    assert.deepEqual(images.chrome.opened.map(({ address, options }) => [address, options.inBackground]), [["https://example.test/a.png", where === "background"]]);
  }
  const copy = start_on("about:preferences", (root) => root.append(pic));
  const copied = await labelled_session(copy, 7, "yank", { filter: "images" });
  assert.equal((await copied.pick(pic))?.ok, true);
  assert.deepEqual(copy.copied, [], "a copy with a filter went through the clipboard helper");
  const core = copy.firefox.Services.desertfox_browser_module as { take_picked_links(tag: number, tab?: unknown): unknown };
  assert.equal(core.take_picked_links(7, {}), undefined, "another tab read the picks");
  assert.deepEqual(plain(core.take_picked_links(7, copy.chrome.tabs.selectedTab)), [["https://example.test/a.png", ""]]);
  assert.equal(core.take_picked_links(7, copy.chrome.tabs.selectedTab), undefined, "the picks stayed after a read");
});

test("follow with the images filter is refused, since a click on an image lands on the control around it", async () => {
  const { parts } = preferences();
  const pic = image("https://example.test/a.png", 20, 200);
  const run = start_on("about:preferences", (root) => root.append(parts.toggle, pic));
  assert.equal(run.hint_key(), true);
  const refused = await run.collect(5, "follow", undefined, { filter: "images" });
  assert.equal(refused?.ok, false);
  assert.equal(run.rows(5).length, 0);
  assert.equal(parts.toggle.clicks, 0);
  assert.equal(run.held(), undefined, "the refusal kept the window's keys");
});

test("the window action opens the link in a new window with a null principal and the window's privacy, and a rapid copy keeps its session and its list", async () => {
  const { parts, build } = preferences();
  const run = start_on("about:preferences", build);
  const opened_in: unknown[][] = [];
  Object.assign(run.chrome.win, { openLinkIn: (...args: unknown[]) => void opened_in.push(args) });
  const { pick } = await labelled_session(run, 5, "window");
  assert.equal((await pick(parts.learn_more))?.ok, true);
  assert.deepEqual(plain(opened_in), [["https://support.mozilla.org/kb/x", "window", { triggeringPrincipal: { null_principal: { userContextId: 0 } }, userContextId: 0, private: false }]]);
  assert.deepEqual(run.chrome.opened, []);

  const two = start_on("about:preferences", (root) => root.append(link("https://one.test/", 20, 20), link("https://two.test/", 200, 20)));
  const [one, second] = two.chrome.page_root.children as [Node, Node];
  const rapid = await labelled_session(two, 6, "yank", { filter: "links", rapid: 1 });
  const core = two.firefox.Services.desertfox_browser_module as { take_picked_links(tag: number, tab?: unknown): unknown };
  const take = () => plain(core.take_picked_links(6, two.chrome.tabs.selectedTab));
  assert.equal((await rapid.pick(one))?.ok, true);
  assert.equal(two.page_layers().length, 1, "a rapid pick ended the session");
  assert.notEqual(two.held(), undefined, "a rapid pick gave the keys back");
  assert.deepEqual(take(), [["https://one.test/", ""]]);
  // A key that spells no label does not end it either, and the labels shown stay.
  two.chrome.clock.now += SEEN_MS;
  assert.equal((await rapid.pick(second, false))?.error, "The keys typed do not name this hint");
  assert.equal(two.page_layers().length, 1);
  two.chrome.clock.now += SEEN_MS;
  assert.equal((await rapid.pick(second))?.ok, true);
  assert.deepEqual(take(), [["https://one.test/", ""], ["https://two.test/", ""]]);
  // The same link picked twice is listed once.
  two.chrome.clock.now += SEEN_MS;
  assert.equal((await rapid.pick(second))?.ok, true);
  assert.deepEqual(take(), [["https://one.test/", ""], ["https://two.test/", ""]]);
  assert.deepEqual(two.copied, []);
});

test("a pick that says rapid keeps a copy session and a pick that says not rapid ends it and still joins its list, whatever the collect said", async () => {
  const two = start_on("about:preferences", (root) => root.append(link("https://one.test/", 20, 20), link("https://two.test/", 200, 20), link("https://three.test/", 20, 200)));
  const [one, second, third] = two.chrome.page_root.children as [Node, Node, Node];
  const session = await labelled_session(two, 7, "yank", { filter: "links", rapid: 1 });
  const core = two.firefox.Services.desertfox_browser_module as { take_picked_links(tag: number, tab?: unknown): unknown };
  const take = () => plain(core.take_picked_links(7, two.chrome.tabs.selectedTab));
  const pick_saying = async (element: Node, rapid: number) => {
    two.chrome.clock.now += SEEN_MS;
    two.chrome.press(session.labels.get(two.id_of(7, element)!)!);
    return two.pick(7, two.id_of(7, element)!, { rapid });
  };
  assert.equal((await pick_saying(one, 1))?.ok, true);
  assert.equal(two.page_layers().length, 1, "a pick that said rapid ended the session");
  assert.deepEqual(take(), [["https://one.test/", ""]]);
  assert.equal((await pick_saying(second, 0))?.ok, true);
  assert.equal(two.page_layers().length, 0, "a pick that said not rapid kept the session");
  assert.deepEqual(take(), [["https://one.test/", ""], ["https://two.test/", ""]], "the last pick replaced the list");
  assert.equal((await pick_saying(third, 1))?.ok, false, "a pick after the session ended ran");

  for (const [session_number, collect_rapid, first_says, stays] of [[8, 1, 0, false], [9, undefined, 1, true]] as const) {
    const run = start_on("about:preferences", (root) => root.append(link("https://one.test/", 20, 20), link("https://two.test/", 200, 20)));
    const [a] = run.chrome.page_root.children as [Node, Node];
    const started = await labelled_session(run, session_number, "yank", { filter: "links", ...(collect_rapid !== undefined && { rapid: collect_rapid }) });
    run.chrome.clock.now += SEEN_MS;
    run.chrome.press(started.labels.get(run.id_of(session_number, a)!)!);
    assert.equal((await run.pick(session_number, run.id_of(session_number, a)!, { rapid: first_says }))?.ok, true);
    assert.equal(run.page_layers().length, stays ? 1 : 0, `a collect that said ${collect_rapid} and a pick that said ${first_says}`);
    const core_of_run = run.firefox.Services.desertfox_browser_module as { take_picked_links(tag: number, tab?: unknown): unknown };
    assert.deepEqual(plain(core_of_run.take_picked_links(session_number, run.chrome.tabs.selectedTab)), [["https://one.test/", ""]]);
  }
});

test("the hint key list in a rapid session shows over the labels, and the session stays rapid and picks on", async () => {
  const two = start_on("about:preferences", (root) => root.append(link("https://one.test/", 20, 20), link("https://two.test/", 200, 20)), {}, { hint_mode_keys: [{ key: "<F1>", op: "whichkey" }] });
  const [one, second] = two.chrome.page_root.children as [Node, Node];
  const rapid = await labelled_session(two, 6, "yank", { filter: "links", rapid: 1 });
  const core = two.firefox.Services.desertfox_browser_module as { take_picked_links(tag: number, tab?: unknown): unknown; watch_root_list(fn: (win: unknown, shown: boolean, which?: string) => void): () => void };
  const calls: [boolean, string | undefined][] = [];
  core.watch_root_list((_win, shown, which) => calls.push([shown, which]));
  assert.equal((await rapid.pick(one))?.ok, true);
  two.chrome.press("F1");
  assert.deepEqual(calls, [[true, "hint"]]);
  assert.equal(two.page_layers().length, 1, "the list ended the rapid session");
  two.chrome.clock.now += SEEN_MS;
  assert.equal((await rapid.pick(second))?.ok, true);
  assert.deepEqual(plain(core.take_picked_links(6, two.chrome.tabs.selectedTab)), [["https://one.test/", ""], ["https://two.test/", ""]]);
  assert.equal(two.page_layers().length, 1, "the session stopped being rapid");
});

test("about:downloads rows only get chosen, as in the Library, and the page's other actions follow the downloads list's own rules", async () => {
  const list = el("richlistbox", 0, 100, { id: "downloadsListBox" });
  const row = el("richlistitem", 10, 110);
  const main_area = el("div", 10, 110, { className: "downloadMainArea" });
  row.append(main_area);
  list.append(row);
  Object.assign(list, { selectedItem: null as unknown, focus: () => undefined, ensureElementIsVisible: () => undefined });
  const run = start_on("about:downloads", (root) => root.append(list));
  run.hint_key();
  await run.collect(5);
  const id = run.id_of(5, row)!;
  assert.ok(id, "the download row got no label");
  const labels = await run.label_all(5);
  run.chrome.press(labels.get(id)!);
  assert.equal((await run.pick(5, id))?.ok, true);
  assert.equal(run.marked(), false, "a row pick waits for Enter as in the downloads panel");
  assert.equal((list as unknown as { selectedItem: unknown }).selectedItem, row);
  assert.equal(main_area.clicks, 0, "a row pick opened the file");
});

test("on a zoomed page a label sits on its link in the window's pixels, and a link the zoom pushes out of the window gets none", async () => {
  const near = link("https://example.com/near", 100, 100);
  const far = link("https://example.com/far", 100, 500);
  // At 1.5 the page's 500 px is 750 px under the page's own top at 80, past the 800 px window.
  const run = start_on("about:addons", (root) => root.append(near, far), { zoom: 1.5 });
  assert.equal(run.hint_key(), true);
  assert.equal((await run.collect(5))?.ok, true);
  const [row, ...rest] = run.rows(5);
  assert.deepEqual(rest, [], "the link past the window got a label");
  assert.deepEqual([row![1], row![2]], [150, 230], "the label is not at the zoomed place of the link");
});

test("a page beside vertical tabs keeps its labels on the links", async () => {
  const link_in_page = link("https://example.com/a", 100, 100);
  const run = start_on("about:addons", (root) => root.append(link_in_page), { browser_box: box(220, 80, 980, 700) });
  assert.equal(run.hint_key(), true);
  assert.equal((await run.collect(5))?.ok, true);
  assert.deepEqual(run.rows(5).map((row) => [row[1], row[2]]), [[320, 180]]);
});

test("a settings sub-dialog in a page zoomed to 1.5 scales its boxes once, since the dialog shares the page's zoom", async () => {
  const run = started((firefox) => browser_with_dialog(firefox, { nested: true }));
  const chrome = run.chrome as unknown as { dialog_view: { browsingContext: { fullZoom?: number } }; frame: { ownerDocument: { defaultView: { browsingContext: { fullZoom?: number } } } } };
  chrome.dialog_view.browsingContext.fullZoom = 1.5;
  chrome.frame.ownerDocument.defaultView.browsingContext.fullZoom = 1.5;
  run.type_binding();
  assert.equal((await run.collect_here(5))?.ok, true);
  // The accept button is at (200, 150) in the dialog, the dialog at (300, 200) in the page, the page at (0, 80) in the window.
  assert.deepEqual(run.target_rows()[0]!.slice(1, 3), [Math.round((200 + 300) * 1.5), Math.round((150 + 200) * 1.5 + 80)]);
});

test("a link whose text sits in a slot of its host's shadow root is labelled, as a nav link of about:addons is", async () => {
  const host = new Node("moz-page-nav-button", { box: box(40, 300, 200, 40) });
  const shadow = new Node("#shadow");
  const nav_link = el("a", 40, 300, { href: "about:preferences" });
  nav_link.box = box(40, 300, 200, 40);
  const slot = new Node("slot");
  nav_link.append(slot);
  shadow.append(nav_link);
  host.openOrClosedShadowRoot = shadow;
  shadow.host = host;
  const text = Object.assign(new Node("span", { box: box(40, 300, 200, 40) }), { assignedSlot: slot });
  host.append(text);
  // The page's hit test finds the slotted text, as Firefox does, not the link under it.
  nav_link.setAttribute("covered", "");
  const run = start_on("about:addons", (root) => root.append(host));
  assert.equal(run.hint_key(), true);
  assert.equal((await run.collect(5))?.ok, true);
  assert.equal(run.rows(5).length, 1, "the nav link got no label");
});

// ---- Hint mode keys: text mode (`/`), Tab, Enter, the key line and the remapped keys, with an extension whose state says it runs them.

const PICKER_STATE = { hint_mode_keys: [] as unknown[] };
const GRACE_MS = 300;

// Four controls with texts: "Dark mode", "Privacy", "Print" and "Learn more".
function texted() {
  const parts = { dark: el("moz-toggle", 20, 20, { text: "Dark mode" }), privacy: link("about:preferences#privacy", 200, 20), print: el("button", 400, 20, { text: "Print" }), learn: link("https://support.mozilla.org/kb/x", 20, 100) };
  parts.privacy.text = "Privacy";
  parts.learn.text = "Learn more";
  return { parts, build: (root: Node) => root.append(...Object.values(parts)) };
}

async function text_mode_run(more_state: Record<string, unknown> = PICKER_STATE) {
  const { parts, build } = texted();
  const run = start_on("about:preferences", build, {}, more_state);
  const { labels, pick } = await labelled_session(run, 5);
  const type = (...keys: string[]) => keys.forEach((key) => run.chrome.press(key));
  const pick_id = (element: Node) => run.pick(5, run.id_of(5, element)!);
  const layer_box = () => run.page_layers()[0]!.shadow!.children[0]!;
  // A draw of `shown`, each with its label of the first draw.
  const draw_text = async (gen: number, shown: Node[], fields: Record<string, unknown>) => {
    const rows = shown.map((element) => [run.id_of(5, element)!, labels.get(run.id_of(5, element)!)!]);
    run.send("chrome_hints.draw", { session: 5, gen, part: 0, parts: 1, typed: "", labels: JSON.stringify(rows), ...fields });
    await settle();
  };
  return { ...run, parts, labels, pick, type, pick_id, layer_box, draw_text };
}

test("with hint mode keys each target's text goes out cut and stripped, a field gives its name only, and an extension without them gets no texts", async () => {
  const save = el("button", 20, 20, { text: "  Save\u202e   changes\n" });
  const long = el("button", 200, 20, { text: "x".repeat(100) });
  const search = Object.assign(field(400, 20), { value: "my secret" });
  search.setAttribute("placeholder", "Search settings");
  const blank = el("moz-toggle", 20, 100);
  const build = (root: Node) => root.append(save, long, search, blank);
  const run = start_on("about:preferences", build, {}, PICKER_STATE);
  run.hint_key();
  await run.collect(5);
  const texts = run.pushes("chrome_hints.texts");
  for (const message of run.from_module()) assert.ok(protocol.validate_message(message, protocol.MODULE_TO_EXTENSION_KINDS).ok, `a ${(message as { kind?: string }).kind} message failed the extension's check`);
  assert.deepEqual(texts.map(({ part, parts }) => [part, parts]), [[0, 1]]);
  const by_id = new Map(JSON.parse(texts[0]!.texts as string) as [number, string][]);
  assert.equal(by_id.get(run.id_of(5, save)!), "Save changes");
  assert.equal(by_id.get(run.id_of(5, long)!), "x".repeat(protocol.CHROME_HINT_TEXT_CHARS));
  assert.equal(by_id.get(run.id_of(5, search)!), "Search settings", "a field's typed text left the page");
  assert.equal(by_id.has(run.id_of(5, blank)!), false);
  assert.ok(protocol.has_hello_feature(run.firefox.hello() as protocol.ModuleHello, "hint_mode_keys"));
  assert.ok(protocol.has_hello_feature(run.firefox.hello() as protocol.ModuleHello, "hint_frames"));
  assert.ok(protocol.has_hello_feature(run.firefox.hello() as protocol.ModuleHello, "hint_media"));
  assert.ok(protocol.validate_module_hello(run.firefox.hello()).ok);

  const older = start_on("about:preferences", build);
  older.hint_key();
  await older.collect(5);
  assert.deepEqual(older.pushes("chrome_hints.texts"), [], "texts went to an extension that does not run text mode");
});

test("Shift-Tab goes out as its own token beside the event's key, and Space as <Space>", async () => {
  const run = await text_mode_run();
  run.chrome.press("Tab", { shiftKey: true });
  run.chrome.press(" ");
  assert.deepEqual(run.pushes("chrome_hints.key").map(({ key, token }) => [key, token]), [["Tab", "<S-Tab>"], [" ", "<Space>"]]);
});

test("a text mode pick runs only on a target whose own text matches the typed text, after Enter or a character that left it the one match", async () => {
  const enter = await text_mode_run();
  enter.type("/", "p", "r");
  await enter.draw_text(2, [enter.parts.print, enter.parts.privacy], { query: "pr", active: enter.id_of(5, enter.parts.print)! });
  enter.type("Enter");
  assert.equal((await enter.pick_id(enter.parts.print))?.ok, true);
  assert.equal(enter.parts.print.clicks, 1, "Enter on a match did not pick it");

  const no_enter = await text_mode_run();
  no_enter.type("/", "p", "r");
  assert.equal((await no_enter.pick_id(no_enter.parts.print))?.error, "The keys typed do not name this hint", "a pick of one of two matches ran with no Enter");
  assert.equal(no_enter.parts.print.clicks, 0);

  const unique = await text_mode_run();
  unique.type("/", "p", "r", "i", "n");
  assert.equal((await unique.pick_id(unique.parts.print))?.ok, true);

  const other = await text_mode_run();
  other.type("/", "p", "r", "i", "n");
  assert.equal((await other.pick_id(other.parts.dark))?.error, "The keys typed do not name this hint", "a target the typed text does not match was clicked");
  assert.equal(other.parts.dark.clicks, 0);

  const wrong_enter = await text_mode_run();
  wrong_enter.type("/", "p", "r", "Enter");
  assert.equal((await wrong_enter.pick_id(wrong_enter.parts.learn))?.error, "The keys typed do not name this hint");

  const back = await text_mode_run();
  back.type("/", "Backspace");
  const label = back.labels.get(back.id_of(5, back.parts.print)!)!;
  back.type(label);
  assert.equal((await back.pick_id(back.parts.print))?.ok, true, "Backspace on empty text did not go back to labels");

  const no_table = await text_mode_run({});
  no_table.type("/", "p", "r", "i", "n");
  assert.equal((await no_table.pick_id(no_table.parts.print))?.error, "The keys typed do not name this hint", "an older extension's label pick after / was taken as text");
});

test("an Enter pick in text mode runs only on the match drawn active when Enter came, even after a later draw moves it", async () => {
  // `/` and Enter on empty text, with Print drawn active at Enter and Privacy after it. A pick ends the session, so each pick gets its own.
  const after_enter = async () => {
    const run = await text_mode_run();
    run.type("/");
    await run.draw_text(2, [run.parts.print, run.parts.privacy], { query: "", active: run.id_of(5, run.parts.print)! });
    run.type("Enter");
    await run.draw_text(3, [run.parts.print, run.parts.privacy], { query: "", active: run.id_of(5, run.parts.privacy)! });
    return run;
  };
  for (const name of ["privacy", "dark"] as const) {
    const run = await after_enter();
    assert.equal((await run.pick_id(run.parts[name]))?.error, "The keys typed do not name this hint", `${name}, a match the user did not see active, was picked`);
    assert.equal(run.parts[name].clicks, 0);
  }
  const run = await after_enter();
  assert.equal((await run.pick_id(run.parts.print))?.ok, true);
  assert.equal(run.parts.print.clicks, 1, "the match drawn active was refused");
});

test("a text mode pick of a control that grants still waits for the user's Enter", async () => {
  const permission = el("moz-toggle", 20, 20, { text: "History" });
  permission.setAttribute("permission-key", "history");
  const other = el("moz-toggle", 200, 20, { text: "Other" });
  const run = start_on("about:addons", (root) => root.append(permission, other), {}, PICKER_STATE);
  await labelled_session(run, 5);
  for (const key of ["/", "h", "i"]) run.chrome.press(key);
  assert.equal((await run.pick(5, run.id_of(5, permission)!))?.ok, true);
  assert.equal(permission.clicks, 0, "a unique text match granted with no Enter");
  assert.ok(run.marked());
  run.chrome.clock.now += DWELL_MS;
  run.chrome.press("Enter");
  assert.equal(permission.clicks, 1);
});

test("letters right after a character's pick are dropped for a moment, and none after an Enter pick", async () => {
  const run = await text_mode_run();
  run.type("/");
  await run.draw_text(2, [run.parts.print], { query: "" });
  run.type("p", "r", "i", "n");
  await run.pick_id(run.parts.print);
  assert.ok(run.chrome.press("t").prevented, "the rest of the word went to the page");
  assert.equal(run.chrome.press("t", { ctrlKey: true }).prevented, false, "a chord was dropped");
  run.chrome.clock.now += GRACE_MS + 1;
  assert.equal(run.chrome.press("j").prevented, false, "the grace outlived its time");

  const enter = await text_mode_run();
  enter.type("/");
  await enter.draw_text(2, [enter.parts.print], { query: "", active: enter.id_of(5, enter.parts.print)! });
  enter.type("p", "r", "Enter");
  await enter.pick_id(enter.parts.print);
  assert.equal(enter.chrome.press("j").prevented, false, "an Enter pick dropped the next key");
});

test("a text mode draw shows the typed text, swaps the active label's colors and shows the key line, all inline and as text", async () => {
  const run = await text_mode_run();
  const print = run.id_of(5, run.parts.print)!;
  await run.draw_text(2, [run.parts.print, run.parts.privacy], { query: "<b>pr", active: print, key_line: 1 });
  const nodes = run.layer_box().children;
  const query = nodes.find((node) => node.className === "desertfox-hint-text")!;
  assert.equal(query.textContent, "text: <b>pr");
  assert.equal(query.children.length, 0, "the typed text became markup");
  assert.equal(nodes.find((node) => node.className === "desertfox-hint-keys")!.textContent, "Enter: pick \u00b7 Tab: next \u00b7 Backspace: labels");
  const labels = nodes.filter((node) => node.className === "desertfox-hint");
  assert.match(String(labels[0]!.style.cssText), /background: #0c0e13; color: #7fa3c9;$/);
  assert.doesNotMatch(String(labels[1]!.style.cssText), /background: #0c0e13/);
  for (const node of nodes) assert.equal(String(node.style.cssText).replaceAll("var(--desertfox-statusbar-height", "").includes("var("), false, "a page's text mode reads a theme variable");
  await run.draw_text(3, [run.parts.print, run.parts.privacy], { key_line: 1 });
  assert.equal(run.layer_box().children.find((node) => node.className === "desertfox-hint-keys")!.textContent, "/: type text \u00b7 Tab: turn labels");
  assert.equal(run.layer_box().children.some((node) => node.className === "desertfox-hint-text"), false);
  for (const [fields, why] of [[{ query: "a\u202eb" }, "a format character"], [{ query: "q".repeat(65) }, "a long query"], [{ active: 999999 }, "an active id of no target"], [{ key_line: 2 }, "a key line value"], [{ key_line: 1, rapid: 2 }, "a rapid value"]] as const) {
    await run.draw_text(4, [run.parts.print], fields);
    assert.equal(run.layer_box().children.filter((node) => node.className === "desertfox-hint").length, 2, `a draw with ${why} showed`);
  }
  const words = async (gen: number, fields: Record<string, unknown>) => {
    await run.draw_text(gen, [run.parts.print, run.parts.privacy], { key_line: 1, ...fields });
    return run.layer_box().children.find((node) => node.className === "desertfox-hint-keys")!.textContent;
  };
  assert.equal(await words(5, { rapid: 0 }), "/: type text \u00b7 Space: rapid \u00b7 Tab: turn labels");
  assert.equal(await words(6, { rapid: 1 }), "/: type text \u00b7 Space: stop rapid \u00b7 Tab: turn labels");
  assert.equal(await words(7, {}), "/: type text \u00b7 Tab: turn labels", "a draw with no rapid showed the Space words");
  assert.equal(await words(8, { query: "pr", rapid: 1 }), "Enter: pick \u00b7 Tab: next \u00b7 Backspace: labels", "text mode showed the Space words");
});

test("Tab in label mode turns overlapping labels here, Shift-Tab back, and in text mode Tab only goes to the extension", async () => {
  const run = await text_mode_run();
  const labels = () => run.layer_box().children.filter((node) => node.className === "desertfox-hint");
  const [first, second, third] = labels();
  for (const node of [first!, second!]) node.box = box(10, 10, 20, 14);
  third!.box = box(300, 10, 20, 14);
  run.chrome.press("Tab");
  assert.deepEqual(labels().slice(0, 3), [second, first, third]);
  run.chrome.press("Tab", { shiftKey: true });
  assert.deepEqual(labels().slice(0, 3), [first, second, third]);
  assert.equal(run.pushes("chrome_hints.key").length, 2, "Tab did not also go to the extension");
  run.type("/");
  await run.draw_text(2, [run.parts.dark, run.parts.privacy], { query: "" });
  const order = labels();
  for (const node of order) node.box = box(10, 10, 20, 14);
  run.chrome.press("Tab");
  assert.deepEqual(labels(), order, "Tab in text mode turned labels");
});

test("a key the hint keymap binds to mode.escape ends the session, one bound to help.whichkey is taken, an unbound chord ends it and goes on, and plain Escape always ends", async () => {
  const state = { hint_mode_keys: [{ key: "<C-c>", op: "escape" }, { key: "<F1>", op: "whichkey" }] };
  const remapped = await text_mode_run(state);
  const f1 = remapped.chrome.press("F1");
  assert.ok(f1.prevented && f1.stopped, "the which-key key went on");
  assert.equal(remapped.page_layers().length, 1, "the which-key key ended the session");
  assert.deepEqual(remapped.pushes("chrome_hints.key"), [], "the which-key key went to the extension as a hint key");
  const escape = remapped.chrome.press("c", { ctrlKey: true });
  assert.ok(escape.prevented, "the remapped Escape went on");
  assert.equal(remapped.page_layers().length, 0);
  assert.deepEqual(remapped.pushes("chrome_hints.end"), [{ session: 5 }]);
  assert.equal(remapped.held(), undefined);

  const chord = await text_mode_run(state);
  assert.equal(chord.chrome.press("x", { ctrlKey: true }).prevented, false, "an unbound chord was taken");
  assert.equal(chord.page_layers().length, 0);

  const plain_escape = await text_mode_run({ hint_mode_keys: [] });
  assert.ok(plain_escape.chrome.press("Escape").prevented);
  assert.equal(plain_escape.page_layers().length, 0, "plain Escape left the session with no Escape row");
});

test("a key bound to help.whichkey in a page session shows the hint key list, any next key closes it with the key still handled, and the end of the session closes it too", async () => {
  const state = { hint_mode_keys: [{ key: "<F1>", op: "whichkey" }] };
  const run = await text_mode_run(state);
  const core = run.firefox.Services.desertfox_browser_module as { watch_root_list(fn: (win: unknown, shown: boolean, which?: string) => void): () => void };
  const calls: [boolean, string | undefined][] = [];
  core.watch_root_list((_win, shown, which) => calls.push([shown, which]));
  run.chrome.press("F1");
  assert.deepEqual(calls, [[true, "hint"]]);
  assert.equal(run.page_layers().length, 1, "the labels stayed");
  assert.deepEqual(run.pushes("chrome_hints.key"), [], "the which-key key went to the extension");
  run.chrome.press("Tab");
  assert.deepEqual(calls, [[true, "hint"], [false, undefined]]);
  assert.equal(run.pushes("chrome_hints.key").length, 1, "the key that closed the list was handled");
  calls.length = 0;
  run.chrome.press("F1");
  run.chrome.press("Escape");
  assert.deepEqual(calls, [[true, "hint"], [false, undefined]]);
  assert.equal(run.page_layers().length, 0);
});

// A row of Firefox View: its link and its buttons sit in the open shadow root of the row, and a moz-button carries its class on the host.
function view_row(top: number, href: string) {
  const row = el("fxview-tab-row", 20, top);
  const shadow = Object.assign(new Node("#shadow"), { host: row });
  const main = link(href, 20, top);
  const options = el("moz-button", 300, top, { className: "fxview-tab-row-button options-button" });
  const dismiss = el("moz-button", 340, top, { className: "fxview-tab-row-button dismiss-button" });
  shadow.append(main, options, dismiss);
  row.openOrClosedShadowRoot = shadow;
  return { row, main, options, dismiss };
}

test("the pages of the allowlist's later rows are labelled in the parent process and only there", () => {
  for (const url of ["about:firefoxview", "about:firefoxview#history", "about:opentabs", "about:policies", "about:unloads", "about:telemetry", "about:support", "about:profiles", "about:processes", "about:debugging", "about:debugging#/runtime/this-firefox", "about:memory", "about:crashes", "about:profiling", "about:networking", "about:networking#dns", "about:webrtc", "about:logging", "about:serviceworkers", "about:about"]) {
    const run = start_on(url, () => {});
    assert.equal(run.core.page_hints()!.handles(run.chrome.browser), true, url);
    for (const options of [{ remote: true }, { principal: { isSystemPrincipal: false } }]) {
      const other = start_on(url, () => {}, options);
      assert.equal(other.core.page_hints()!.handles(other.chrome.browser), false, `${url} ${JSON.stringify(options)}`);
    }
  }
});

test("on about:firefoxview a row's link and options button click at once, its dismiss button waits for Enter, and F and the copy take only a web link", async () => {
  const web = view_row(100, "https://a.test/x");
  const internal = view_row(160, "about:preferences");
  const build = (root: Node) => root.append(web.row, internal.row);
  // A pick that clicks ends its session, so each target gets its own.
  for (const target of [web.main, web.options]) {
    const run = start_on("about:firefoxview", build);
    const { pick } = await labelled_session(run, 5);
    assert.equal(run.rows(5).length, 6, "a row's link or buttons got no label");
    assert.equal((await pick(target))?.ok, true);
    assert.equal(target.clicks, 1, `a pick of ${target.localName} waited`);
  }
  const run = start_on("about:firefoxview", build);
  const { pick } = await labelled_session(run, 5);
  assert.equal((await pick(web.dismiss))?.ok, true);
  assert.equal(web.dismiss.clicks, 0, "a dismiss button clicked with no Enter");
  assert.ok(run.marked(), "no mark on the dismiss button");
  run.chrome.clock.now += DWELL_MS;
  assert.ok(run.chrome.press("Enter").prevented);
  assert.equal(web.dismiss.clicks, 1, "the user's Enter did not dismiss");

  for (const action of ["background", "yank"]) {
    const links = start_on("about:firefoxview", build);
    links.hint_key();
    assert.equal((await links.collect(6, action))?.ok, true);
    assert.deepEqual(links.rows(6).map(([id]) => id), [links.id_of(6, web.main)], `${action} labelled a control or an about: link`);
  }
});

test("on about:firefoxview Enter on the button inside a dismiss button waits for the user's Enter, as the dismiss button does", () => {
  const web = view_row(100, "https://a.test/x");
  // The focus of a moz-button sits on the button in its own shadow root, and the class stays on the host.
  const inner = el("button", 340, 100);
  web.dismiss.openOrClosedShadowRoot = Object.assign(new Node("#shadow"), { host: web.dismiss });
  web.dismiss.openOrClosedShadowRoot.append(inner);
  const run = start_on("about:firefoxview", (root) => root.append(web.row));
  const lent = run.core.page_hints() as unknown as { press(win: unknown, element: Node): boolean };
  assert.equal(lent.press(run.chrome.win, inner), true);
  assert.equal(inner.clicks, 0, "the inner button of a dismiss button clicked with no Enter");
  assert.ok(run.marked(), "no mark on the dismiss button");
  run.chrome.clock.now += DWELL_MS;
  assert.ok(run.chrome.press("Enter").prevented);
  assert.equal(inner.clicks, 1, "the user's Enter did not press it");
});

test("on about:unloads the Unload button waits for Enter and the rest of the allowlist's new pages click at once", async () => {
  const unload = el("button", 20, 20, { id: "button-unload" });
  const run = start_on("about:unloads", (root) => root.append(unload));
  const { pick } = await labelled_session(run, 5);
  assert.equal((await pick(unload))?.ok, true);
  assert.equal(unload.clicks, 0, "Unload ran with no Enter");
  assert.ok(run.marked());
  for (const url of ["about:opentabs", "about:policies", "about:telemetry"]) {
    const row = view_row(100, "https://a.test/");
    const target = row.main;
    const plain_run = start_on(url, (root) => root.append(row.row));
    const session = await labelled_session(plain_run, 6);
    assert.equal((await session.pick(target))?.ok, true);
    assert.equal(target.clicks, 1, `${url}: a pick waited`);
  }
});

const checkbox = (left: number, top: number) => {
  const box_node = el("input", left, top, { type: "checkbox" });
  box_node.setAttribute("type", "checkbox");
  return box_node;
};
// The fake DOM's selectors know no [role=...], so a role=button span answers that one selector itself. `.hasKids` marks a memory tree row, which a span with the role alone does not have.
const role_button_span = (left: number, top: number, class_name: string) => {
  const span = el("span", left, top, { className: class_name, text: "https://secret.test/ (tab)" });
  return Object.assign(span, { matches: (selector: string) => selector.split(",").some((part) => part.trim() === "[role=button]" || (part.trim().startsWith(".") && span.classList.contains(part.trim().slice(1)))) });
};

test("on about:memory, about:crashes and about:profiling every control waits for Enter except a tree row, checkbox, field or plain web link", async () => {
  const waiting = (url: string) => ({
    button: el("button", 20, 20, { text: "Measure" }),
    moz_button: el("moz-button", 120, 20),
    other_role_button: role_button_span(220, 20, "plain"),
    ...(url === "about:profiling" ? { panel_item: el("panel-item", 320, 20, { text: "Restart Firefox with startup profiling enabled" }) } : {}),
  });
  const at_once = (url: string) => ({
    checkbox: checkbox(420, 20),
    field: field(520, 20),
    link: link("https://crash-stats.mozilla.org/report/index/x", 620, 20),
    ...(url === "about:memory" ? { tree_row: role_button_span(720, 20, "hasKids") } : {}),
  });
  for (const url of ["about:memory", "about:crashes", "about:profiling"]) {
    const names = [...Object.keys(waiting(url)), ...Object.keys(at_once(url))];
    for (const name of names) {
      const parts = { ...waiting(url), ...at_once(url) } as Record<string, Node>;
      const target = parts[name]!;
      const waits = name in waiting(url);
      const run = start_on(url, (root) => root.append(...Object.values(parts)));
      const { pick } = await labelled_session(run, 5);
      assert.equal((await pick(target))?.ok, true, `${url} ${name}`);
      if (waits) {
        assert.equal(target.clicks, 0, `${url}: a pick of the ${name} ran with no Enter`);
        assert.ok(run.marked(), `${url}: no mark on the ${name}`);
        run.chrome.clock.now += DWELL_MS;
        assert.ok(run.chrome.press("Enter").prevented);
      }
      // A field takes the focus, as a click on it would.
      const ran = name === "field" ? (target as Node & { focused: number }).focused : target.clicks;
      assert.equal(ran, 1, `${url}: the ${name} ${waits ? "did not run on Enter" : "waited"}`);
    }
  }
});

test("on about:webrtc, about:logging, about:serviceworkers and about:networking a button waits for Enter and a checkbox or field runs at once, and a section tab of about:networking and a fold of about:webrtc run at once", async () => {
  for (const url of ["about:webrtc", "about:logging", "about:serviceworkers", "about:networking"]) {
    const parts = { button: el("button", 20, 20, { text: "Save Page" }), checkbox: checkbox(120, 20), field: field(220, 20), ...(url === "about:networking" ? { tab: el("div", 320, 20, { className: "category" }) } : {}), ...(url === "about:webrtc" ? { fold: el("div", 320, 20, { className: "fold-trigger" }) } : {}) } as Record<string, Node>;
    for (const [name, target] of Object.entries(parts)) {
      const waits = name === "button";
      const run = start_on(url, (root) => root.append(...Object.values(parts)));
      const { pick } = await labelled_session(run, 5);
      assert.equal((await pick(target))?.ok, true, `${url} ${name}`);
      if (waits) {
        assert.equal(target.clicks, 0, `${url}: a pick of the button ran with no Enter`);
        run.chrome.clock.now += DWELL_MS;
        assert.ok(run.chrome.press("Enter").prevented);
      }
      const ran = name === "field" ? (target as Node & { focused: number }).focused : target.clicks;
      assert.equal(ran, 1, `${url}: the ${name} ${waits ? "did not run on Enter" : "waited"}`);
    }
  }
});

test("about:about labels its links to pages and no link to a page that crashes a process", async () => {
  // The fake DOM keeps an attribute apart from the property, and the row reads the attribute as the page wrote it.
  const written = (href: string, left: number, top: number) => {
    const anchor = link(href, left, top);
    anchor.setAttribute("href", href);
    return anchor;
  };
  const preferences = written("about:preferences", 20, 20);
  const crash_links = ["about:crashparent", "about:crashcontent", "about:crashgpu", "about:crashextensions", "about:CRASHGPU?x=1"].map((href, index) => written(href, 20, 100 + index * 40));
  const crashes = written("about:crashes", 400, 20);
  const run = start_on("about:about", (root) => root.append(preferences, crashes, ...crash_links), {}, PICKER_STATE);
  run.hint_key();
  await run.collect(5, "follow");
  assert.ok(run.id_of(5, preferences), "about:preferences got no label");
  assert.ok(run.id_of(5, crashes), "about:crashes got no label");
  for (const crash of crash_links) assert.equal(run.id_of(5, crash), undefined, `${crash.href} got a label`);
});

test("about:serviceworkers and about:logging send no link text, since a link there is a worker's script address or an uploaded profile's address", async () => {
  for (const url of ["about:serviceworkers", "about:logging"]) {
    const unregister = el("button", 20, 20, { text: "Unregister" });
    const worker = el("a", 200, 20, { href: "https://secret.test/sw.js", text: "https://secret.test/sw.js" });
    const run = start_on(url, (root) => root.append(unregister, worker), {}, PICKER_STATE);
    run.hint_key();
    await run.collect(5, "follow");
    const by_id = new Map(run.pushes("chrome_hints.texts").flatMap((push) => JSON.parse(push.texts as string) as [number, string][]));
    assert.ok(run.id_of(5, worker), `${url}: the link got no label`);
    assert.equal(by_id.has(run.id_of(5, worker)!), false, `${url}: the text of the link left the module`);
    assert.equal(by_id.get(run.id_of(5, unregister)!), "Unregister");
  }
});

test("about:memory sends the text of a button and of no other target, under every filter", async () => {
  const measure = el("button", 20, 20, { text: "Measure" });
  const row = role_button_span(200, 20, "hasKids");
  const entry = el("a", 400, 20, { href: "#start3", className: "treemapEntry", text: "webIsolated=secret.test" });
  const name_span = el("span", 600, 20, { className: "mrName", text: "https://secret.test/ (tab)" });
  const run = start_on("about:memory", (root) => root.append(measure, row, entry, name_span), {}, PICKER_STATE);
  for (const [session, filter] of [[5, undefined], [6, "every"], [7, "prose"]] as const) {
    run.hint_key();
    await run.collect(session, "follow", undefined, filter ? { filter } : {});
    const by_id = new Map(run.pushes("chrome_hints.texts").filter((push) => push.session === session || push.session === undefined).flatMap((push) => JSON.parse(push.texts as string) as [number, string][]));
    for (const other of [row, entry, name_span]) {
      const id = run.id_of(session, other);
      if (id !== undefined) assert.equal(by_id.has(id), false, `${filter ?? "follow"}: the text of ${other.localName} ${other.className} left the module`);
    }
    if (filter === undefined) {
      for (const other of [row, entry]) assert.ok(run.id_of(session, other), `${other.className} got no label`);
      assert.equal(by_id.get(run.id_of(session, measure)!), "Measure");
    }
  }
});

test("on about:support, about:profiles, about:processes and about:debugging every pick waits for Enter, whatever the element, and another key cancels it", async () => {
  for (const url of ["about:support", "about:profiles", "about:processes", "about:debugging#/runtime/this-firefox"]) {
    const make = () => ({ button: el("button", 20, 20), plain_link: link("https://a.test/", 100, 20), box: el("div", 200, 20, { className: "plain" }), input: el("input", 300, 20, { type: "checkbox" }) });
    for (const name of ["button", "plain_link", "box", "input"] as const) {
      const parts = make();
      const target = parts[name];
      const run = start_on(url, (root) => root.append(...Object.values(parts)));
      const { pick } = await labelled_session(run, 5, "follow", { filter: "every" });
      assert.equal((await pick(target))?.ok, true, `${url} ${name}`);
      assert.equal(target.clicks, 0, `${url}: a pick of the ${name} ran with no Enter`);
      assert.ok(run.marked(), `${url}: no mark on the ${name}`);
      run.chrome.clock.now += DWELL_MS;
      assert.ok(run.chrome.press("Enter").prevented);
      assert.equal(target.clicks, 1, `${url}: the user's Enter did not run the ${name}`);
    }
    const cancelled = make();
    const run = start_on(url, (root) => root.append(...Object.values(cancelled)));
    const { pick } = await labelled_session(run, 6, "follow", { filter: "every" });
    assert.equal((await pick(cancelled.button))?.ok, true);
    run.chrome.clock.now += DWELL_MS;
    run.chrome.press("j");
    assert.equal(cancelled.button.clicks, 0, `${url}: a key other than Enter ran the pick`);
    assert.equal(run.marked(), false, `${url}: the mark stayed after another key`);
  }
});

test("on about:processes a rewrite of the kill button's class to the same value keeps the Enter mark, and a different value ends it", async () => {
  for (const [value, kept] of [["action-icon", true], ["action-icon close-icon", false]] as const) {
    const kill = el("button", 20, 20, { className: "action-icon" });
    kill.setAttribute("class", "action-icon");
    const run = start_on("about:processes", (root) => root.append(kill));
    const { pick } = await labelled_session(run, 5);
    assert.equal((await pick(kill))?.ok, true);
    assert.ok(run.marked());
    run.chrome.mutate(kill, "class", value);
    assert.equal(run.marked(), kept, `class written as "${value}"`);
  }
});

test("on about:firefoxview the sync button, a history or chat delete item and a send to device item wait for Enter, and another menu item clicks at once", async () => {
  // A menu item holds its button in its own shadow root.
  const item = (top: number, attributes: Record<string, string>) => {
    const panel_item = el("panel-item", 20, top);
    for (const [name, value] of Object.entries(attributes)) panel_item.setAttribute(name, value);
    const inner = el("button", 20, top);
    panel_item.openOrClosedShadowRoot = Object.assign(new Node("#shadow"), { host: panel_item });
    panel_item.openOrClosedShadowRoot.append(inner);
    return { panel_item, inner };
  };
  const sync = el("moz-button", 20, 20);
  sync.setAttribute("data-action", "sync-tabs-disabled");
  const sign_in = el("moz-button", 20, 60);
  sign_in.setAttribute("data-action", "sign-in");
  const delete_item = item(100, { "data-l10n-id": "firefoxview-history-context-delete" });
  const device_item = item(140, { "device-id": "d1" });
  const chat_item = item(220, { "data-l10n-id": "firefoxview-chat-context-delete" });
  const other_item = item(180, { "data-l10n-id": "fxviewtabrow-open-in-new-window" });
  const build = (root: Node) => root.append(sync, sign_in, delete_item.panel_item, device_item.panel_item, other_item.panel_item, chat_item.panel_item);
  for (const target of [sync, delete_item.inner, device_item.inner, chat_item.inner]) {
    const run = start_on("about:firefoxview", build);
    const { pick } = await labelled_session(run, 5);
    assert.equal((await pick(target))?.ok, true);
    assert.equal(target.clicks, 0, `a pick of ${target.localName} acted with no Enter`);
    assert.ok(run.marked(), `no mark on ${target.localName}`);
    run.chrome.clock.now += DWELL_MS;
    assert.ok(run.chrome.press("Enter").prevented);
    assert.equal(target.clicks, 1, `the user's Enter did not click ${target.localName}`);
  }
  for (const target of [sign_in, other_item.inner]) {
    const run = start_on("about:firefoxview", build);
    const { pick } = await labelled_session(run, 6);
    assert.equal((await pick(target))?.ok, true);
    assert.equal(target.clicks, 1, `a pick of ${target.localName} waited`);
  }
});

// The filters and the focus action of a module with `hf`. The request names a filter and the module holds its selectors.
const heading = (text: string, left: number, top: number) => el("h2", left, top, { text });
const scroll_box = (left: number, top: number, overflow = "auto") => el("div", left, top, { scrollHeight: 500, clientHeight: 100, attrs: new Map([["overflow", overflow]]) });
const with_styles = (run: ReturnType<typeof start_on>) =>
  Object.assign(run.chrome.page_view, { getComputedStyle: (node: Node) => ({ overflowX: "visible", overflowY: node.getAttribute("overflow") ?? "visible", scrollSnapType: node.getAttribute("snap") ?? "none", touchAction: "auto" }) });

test("the buttons filter labels buttons only, and the inputs filter labels text fields only, each picked as a click or a focus", async () => {
  const { parts, build } = preferences();
  const button_part = el("button", 200, 200);
  const run = start_on("about:preferences", (root) => (build(root), root.append(button_part)));
  const { pick } = await labelled_session(run, 5, "follow", { filter: "buttons" });
  assert.deepEqual(run.rows(5).map(([id]) => id), [run.id_of(5, button_part)], "a toggle, a link or a field was labelled");
  assert.equal((await pick(button_part))?.ok, true);
  assert.equal(button_part.clicks, 1);

  const inputs = start_on("about:preferences", (root) => (build(root), root.append(button_part)));
  const picked = await labelled_session(inputs, 6, "follow", { filter: "inputs" });
  assert.deepEqual(inputs.rows(6).map(([id]) => id), [inputs.id_of(6, parts.search)]);
  assert.equal((await picked.pick(parts.search))?.ok, true);
  assert.equal((parts.search as unknown as { focused: number }).focused, 1);
});

test("the every and prose filters label boxes that are no control, and a box that holds a grant waits for Enter like the grant", async () => {
  const text = el("p", 20, 20, { text: "hello" });
  const wrapper = el("div", 20, 60, { text: "row" });
  const remove = el("button", 20, 60);
  remove.setAttribute("action", "remove");
  wrapper.append(remove);
  const empty = el("div", 300, 300);
  const run = start_on("about:addons", (root) => root.append(text, wrapper, empty));
  const { pick } = await labelled_session(run, 5, "follow", { filter: "prose" });
  assert.deepEqual(run.rows(5).map(([id]) => id).sort(), [run.id_of(5, text)!, run.id_of(5, wrapper)!].sort(), "a box with no own text was labelled");
  assert.equal((await pick(text))?.ok, true);
  assert.equal(text.clicks, 1);

  const every = start_on("about:addons", (root) => root.append(text, wrapper, empty));
  const picked = await labelled_session(every, 6, "follow", { filter: "every" });
  assert.equal((await picked.pick(wrapper))?.ok, true);
  assert.equal(wrapper.clicks, 0, "a box holding Remove clicked with no Enter");
  assert.ok(every.marked());
  every.chrome.clock.now += DWELL_MS;
  every.chrome.press("Enter");
  assert.equal(wrapper.clicks, 1);
});

test("the focus action focuses a heading or a scroll box through a tabindex that goes on blur, and only a focus filter goes with it", async () => {
  const title = heading("Privacy", 20, 20);
  const box_part = scroll_box(20, 100);
  const plain_box = el("div", 20, 300);
  const slider = el("div", 300, 100);
  slider.setAttribute("snap", "x mandatory");
  // A carousel that moves by transform has no scroll for j and k, so the swipeable filter leaves it out.
  const carousel = el("div", 300, 300, { className: "swiper" });
  const run = start_on("about:preferences", (root) => root.append(title, box_part, plain_box, slider, carousel));
  with_styles(run);
  const headings = await labelled_session(run, 5, "focus", { filter: "headings" });
  assert.deepEqual(run.rows(5).map(([id]) => id), [run.id_of(5, title)]);
  title.focus = () => void (title.focused = ((title.focused as number | undefined) ?? 0) + 1);
  assert.equal((await headings.pick(title))?.ok, true);
  assert.equal(title.getAttribute("tabindex"), "-1");
  assert.equal(title.clicks, 0, "a focus clicked");
  title.fire("blur");
  assert.equal(title.getAttribute("tabindex"), null);

  const scroll = start_on("about:preferences", (root) => root.append(title, box_part, plain_box, slider, carousel));
  with_styles(scroll);
  assert.equal(scroll.hint_key(), true);
  assert.equal((await scroll.collect(6, "focus", undefined, { filter: "scrollable" }))?.ok, true);
  assert.deepEqual(scroll.rows(6).map(([id]) => id), [scroll.id_of(6, box_part)]);
  const swipe = start_on("about:preferences", (root) => root.append(title, box_part, plain_box, slider, carousel));
  with_styles(swipe);
  assert.equal(swipe.hint_key(), true);
  assert.equal((await swipe.collect(7, "focus", undefined, { filter: "swipeable" }))?.ok, true);
  assert.deepEqual(swipe.rows(7).map(([id]) => id).sort(), [swipe.id_of(7, box_part)!, swipe.id_of(7, slider)!].sort());

  // A focus with no focus filter, a click filter or the images filter is refused whole, and so is a click filter on a link action.
  for (const [action, filter] of [["focus", undefined], ["focus", "buttons"], ["focus", "links"], ["follow", "scrollable"], ["follow", "headings"], ["tab", "buttons"], ["yank", "every"]] as const) {
    const refused = start_on("about:preferences", (root) => root.append(title, box_part));
    assert.equal(refused.hint_key(), true);
    assert.equal((await refused.collect(8, action, undefined, filter === undefined ? {} : { filter }))?.ok, false, `${action} ${filter}`);
    assert.equal(refused.rows(8).length, 0);
  }
});

test("the every and prose filters wait for Enter when the target sits inside a grant control or in a label whose control grants", async () => {
  // about:addons: the private windows choice is a label around a radio and a span of text.
  const radio = el("input", 20, 20, { type: "radio", name: "private-browsing" });
  const words = el("span", 60, 20, { text: "Allow" });
  const choice = el("label", 20, 20, { control: radio });
  choice.append(radio, words);
  for (const filter of ["prose", "every"]) {
    const run = start_on("about:addons", (root) => root.append(choice));
    const { pick } = await labelled_session(run, 5, "follow", { filter });
    assert.equal((await pick(words))?.ok, true);
    assert.equal(words.clicks, 0, `${filter}: the label's text clicked with no Enter`);
    assert.ok(run.marked(), `${filter}: no mark`);
    run.chrome.clock.now += DWELL_MS;
    run.chrome.press("Enter");
    assert.equal(words.clicks, 1, `${filter}: the user's Enter did not click`);
    words.clicks = 0;
  }
  // about:firefoxview: the dismiss button is a host with the class and a button in its shadow root.
  const inner = el("button", 20, 20);
  const dismiss = el("moz-button", 20, 20, { className: "dismiss-button" });
  dismiss.openOrClosedShadowRoot = Object.assign(new Node("#shadow"), { host: dismiss });
  dismiss.openOrClosedShadowRoot.append(inner);
  const run = start_on("about:firefoxview", (root) => root.append(dismiss));
  const { pick } = await labelled_session(run, 6, "follow", { filter: "every" });
  assert.equal((await pick(inner))?.ok, true);
  assert.equal(inner.clicks, 0, "the dismiss button's inner button clicked with no Enter");
  assert.ok(run.marked());
});

test("the inputs filter labels every input but a hidden one, and a focus pick takes a checkbox, a field or a select", async () => {
  const text = el("input", 20, 20, { type: "text" });
  text.setAttribute("type", "text");
  const hidden = el("input", 200, 20, { type: "hidden" });
  hidden.setAttribute("type", "hidden");
  const check = el("input", 20, 60, { type: "checkbox", focused: 0 });
  check.setAttribute("type", "checkbox");
  // A file picker opens at once and a range has no focus to take, and `f` leaves both out, so `;i` does too.
  const file = el("input", 200, 60, { type: "file" });
  file.setAttribute("type", "file");
  const range = el("input", 200, 100, { type: "range" });
  range.setAttribute("type", "range");
  const run = start_on("about:preferences", (root) => root.append(text, hidden, check, file, range));
  Object.assign(check, { focus: () => void (check.focused = ((check.focused as number | undefined) ?? 0) + 1) });
  const { pick } = await labelled_session(run, 5, "focus", { filter: "inputs" });
  assert.deepEqual(run.rows(5).map(([id]) => id).sort(), [run.id_of(5, text)!, run.id_of(5, check)!].sort());
  assert.equal((await pick(check))?.ok, true);
  assert.equal(check.focused, 1);
  assert.equal(check.clicks, 0, "a focus clicked");
});

test("a slotted box inside a grant control and a box in the shadow root of a host inside a label whose control grants both wait for Enter", async () => {
  // A light child of a host sits in a slot of a grant control in the host's shadow root.
  const slotted = el("span", 20, 20, { text: "Remove" });
  const host = new Node("div");
  const control = Object.assign(new Node("button"), { className: "dismiss-button" });
  const slot = new Node("slot");
  control.append(slot);
  host.openOrClosedShadowRoot = Object.assign(new Node("#shadow"), { host });
  host.openOrClosedShadowRoot.append(control);
  host.append(slotted);
  Object.assign(slotted, { assignedSlot: slot });
  const first = start_on("about:firefoxview", (root) => root.append(host));
  const slotted_pick = await labelled_session(first, 5, "follow", { filter: "prose" });
  assert.equal((await slotted_pick.pick(slotted))?.ok, true);
  assert.equal(slotted.clicks, 0, "a slotted box clicked with no Enter");
  assert.ok(first.marked());

  // A light label around a host: the click on a box in the host's shadow root activates the label's control.
  const radio = el("input", 300, 20, { type: "radio", name: "private-browsing" });
  const words = el("span", 20, 100, { text: "Allow" });
  const wrap = el("div", 20, 100);
  wrap.openOrClosedShadowRoot = Object.assign(new Node("#shadow"), { host: wrap });
  wrap.openOrClosedShadowRoot.append(words);
  const label = el("label", 20, 100, { control: radio });
  label.append(wrap);
  const second = start_on("about:addons", (root) => root.append(radio, label));
  const label_pick = await labelled_session(second, 6, "follow", { filter: "prose" });
  assert.equal((await label_pick.pick(words))?.ok, true);
  assert.equal(words.clicks, 0, "a box under a label clicked with no Enter");
  assert.ok(second.marked());
});

// Hover, double click and download (`hx`).

// The saves the window was asked for: `saveURL(address, original, file name, picker key, bypass cache, skip prompt, referrer, cookies, document, private, principal)`.
const saves_of = (run: ReturnType<typeof start_on>) => {
  const saves: unknown[][] = [];
  Object.assign(run.chrome.win, { saveURL: (...args: unknown[]) => void saves.push(args) });
  return saves;
};

test("a hover sends the pointer events of a mouse entering and moving, at once, with no click, no mark and no press, and hovers a control that grants too", async () => {
  const hovered = el("button", 100, 40);
  const permission = el("moz-toggle", 300, 40);
  permission.setAttribute("permission-key", "history");
  const run = start_on("about:addons", (root) => root.append(hovered, permission));
  const { pick } = await labelled_session(run, 5, "hover", { filter: "buttons" });
  assert.equal((await pick(hovered))?.ok, true);
  assert.deepEqual(hovered.dispatched, ["pointerover:0", "mouseover:0", "pointerenter:0", "mouseenter:0", "pointermove:0", "mousemove:0"]);
  assert.equal(hovered.clicks, 0);
  assert.equal(run.marked(), false, "a hover waited for Enter");
  assert.equal(run.held(), undefined);

  const grant = start_on("about:addons", (root) => root.append(hovered, permission));
  const grant_pick = await labelled_session(grant, 6, "hover", { filter: "every" });
  assert.equal((await grant_pick.pick(permission))?.ok, true);
  assert.deepEqual(permission.dispatched, ["pointerover:0", "mouseover:0", "pointerenter:0", "mouseenter:0", "pointermove:0", "mousemove:0"], "a hover on a grant control sent more than a move");
  assert.equal(permission.clicks, 0);
});

test("a hover on links takes web links only, and a hover whose target is covered or whose keys are not typed sends nothing", async () => {
  const web = link("https://example.test/x", 20, 20);
  const local = link("about:preferences#privacy", 200, 20);
  const run = start_on("about:preferences", (root) => root.append(web, local));
  const { pick } = await labelled_session(run, 5, "hover", { filter: "links" });
  assert.deepEqual(run.rows(5).map(([id]) => id), [run.id_of(5, web)]);
  assert.equal((await pick(web, false))?.error, "The keys typed do not name this hint");
  assert.equal(web.dispatched.length, 0);

  const covered = link("https://example.test/y", 20, 20);
  const again = start_on("about:preferences", (root) => root.append(covered));
  const second = await labelled_session(again, 6, "hover", { filter: "links" });
  covered.setAttribute("covered", "");
  assert.equal((await second.pick(covered))?.ok, false);
  assert.equal(covered.dispatched.length, 0, "a covered target got a hover");
});

const RIGHT_CLICK_OPTIONS = [{ button: 2, buttons: 0, clickCount: 1, modifiers: 0 }, { isDOMEventSynthesized: false, isWidgetEventSynthesized: false }];

test("a context menu pick sends one real right click from the page's window at the target's center, at once, and no pointer event of the page's own", async () => {
  for (const [filter, target] of [["links", link("https://example.test/x", 20, 20)], ["buttons", el("button", 100, 40)], ["inputs", field(200, 20)]] as const) {
    const run = start_on("about:preferences", (root) => root.append(target));
    const { pick } = await labelled_session(run, 5, "context_menu", { filter });
    assert.equal((await pick(target))?.ok, true, filter);
    assert.deepEqual(plain(run.chrome.synthesized), [["contextmenu", target.box.left + target.box.width / 2, target.box.top + target.box.height / 2, ...RIGHT_CLICK_OPTIONS]], filter);
    assert.deepEqual(target.dispatched, [], `${filter}: the page's own script saw an event`);
    assert.equal(run.marked(), false, `${filter}: a menu waited for Enter`);
    assert.equal(run.held(), undefined);
  }
});

test("an unfiltered context menu labels buttons as well as links, as an unfiltered follow does", async () => {
  const [button, anchor] = [el("button", 100, 40), link("https://example.test/x", 20, 20)];
  const run = start_on("about:preferences", (root) => root.append(button, anchor));
  const { pick } = await labelled_session(run, 5, "context_menu");
  assert.ok(run.id_of(5, anchor), "no label on the link");
  assert.equal((await pick(button))?.ok, true);
  assert.equal(run.chrome.synthesized.length, 1);
  const lone = el("button", 100, 40);
  const only_controls = start_on("about:preferences", (root) => root.append(lone));
  await labelled_session(only_controls, 5, "context_menu");
  assert.ok(only_controls.id_of(5, lone), "a page with no link got no label");
});

test("a context menu pick whose keys are not typed, whose target is covered or whose window cannot send the event sends nothing", async () => {
  const typed = link("https://example.test/x", 20, 20);
  const run = start_on("about:preferences", (root) => root.append(typed));
  const first = await labelled_session(run, 5, "context_menu", { filter: "links" });
  assert.equal((await first.pick(typed, false))?.error, "The keys typed do not name this hint");
  const covered = link("https://example.test/y", 20, 20);
  const second_run = start_on("about:preferences", (root) => root.append(covered));
  const second = await labelled_session(second_run, 6, "context_menu", { filter: "links" });
  covered.setAttribute("covered", "");
  assert.equal((await second.pick(covered))?.ok, false);
  const quiet = link("https://example.test/z", 20, 20);
  const third_run = start_on("about:preferences", (root) => root.append(quiet));
  const third = await labelled_session(third_run, 7, "context_menu", { filter: "links" });
  Object.assign(third_run.chrome.page_view, { synthesizeMouseEvent: undefined });
  assert.equal((await third.pick(quiet))?.ok, false);
  assert.deepEqual([run.chrome.synthesized, second_run.chrome.synthesized], [[], []]);
});

test("a context menu runs only with the filters of its own list", async () => {
  const run = start_on("about:preferences", (root) => root.append(link("https://example.test/x", 20, 20)));
  const started = async (session: number, filter?: string) => {
    assert.equal(run.hint_key(), true);
    const reply = await run.collect(session, "context_menu", undefined, filter === undefined ? {} : { filter });
    return reply?.error !== "This hint does not run on this page";
  };
  const refused = ["frames", "media", "scrollable", "headings", "swipeable", "draggable", "drop", "lists"];
  for (const [index, filter] of refused.entries()) assert.equal(await started(5 + index, filter), false, filter);
  for (const [index, filter] of [undefined, "links", "images", "buttons", "every", "prose", "inputs"].entries()) assert.equal(await started(20 + index, filter), true, String(filter));
});

test("a double click never runs at once: even on a plain button it marks the target, and only the user's own Enter sends the two clicks of a mouse", async () => {
  const plain_button = el("button", 100, 40);
  const run = start_on("about:preferences", (root) => root.append(plain_button));
  const { pick } = await labelled_session(run, 5, "double_click", { filter: "buttons" });
  assert.equal((await pick(plain_button))?.ok, true);
  assert.equal(plain_button.dispatched.length, 0, "the pick double-clicked with no Enter");
  assert.ok(run.marked(), "no mark on a plain button");
  assert.equal(run.held(), "chrome_hints");
  run.chrome.press("Enter", { isTrusted: false });
  run.chrome.clock.now += DWELL_MS;
  run.chrome.press("Enter", { isTrusted: false });
  assert.equal(plain_button.dispatched.length, 0, "a synthetic Enter double-clicked");
  assert.ok(run.chrome.press("Enter").prevented);
  assert.deepEqual(plain_button.dispatched, ["pointerover:0", "mouseover:0", "pointerenter:0", "mouseenter:0", "pointerdown:0", "mousedown:1", "pointerup:0", "mouseup:1", "click:1", "pointerdown:0", "mousedown:2", "pointerup:0", "mouseup:2", "click:2", "dblclick:2"]);
  assert.equal(plain_button.clicks, 0, "a double click called click()");
  assert.equal(run.held(), undefined);
  assert.equal(run.marked(), false);
});

test("another key, a click in the page or an Enter before the mark's delay cancels a double click, and a pick with no typed key is refused before any mark", async () => {
  for (const cancel of ["x", "mousedown"]) {
    const target = el("button", 100, 40);
    const run = start_on("about:preferences", (root) => root.append(target));
    const { pick } = await labelled_session(run, 5, "double_click", { filter: "buttons" });
    await pick(target);
    assert.ok(run.marked());
    if (cancel === "mousedown") run.chrome.page_view.fire("mousedown");
    else run.chrome.press(cancel);
    assert.equal(run.marked(), false, `${cancel} left the mark`);
    run.chrome.clock.now += DWELL_MS;
    run.chrome.press("Enter");
    assert.equal(target.dispatched.length, 0, `an Enter after ${cancel} double-clicked`);
  }
  const target = el("button", 100, 40);
  const run = start_on("about:preferences", (root) => root.append(target));
  const { pick } = await labelled_session(run, 6, "double_click", { filter: "buttons" });
  assert.equal((await pick(target, false))?.error, "The keys typed do not name this hint");
  assert.equal(run.marked(), false);
  assert.equal(target.dispatched.length, 0);
});

test("a double click whose target a page then covers sends no event after the Enter", async () => {
  const target = el("button", 100, 40);
  const run = start_on("about:preferences", (root) => root.append(target));
  const { pick } = await labelled_session(run, 5, "double_click", { filter: "buttons" });
  await pick(target);
  target.setAttribute("covered", "");
  run.chrome.clock.now += DWELL_MS;
  run.chrome.press("Enter");
  assert.equal(target.dispatched.length, 0);
});

test("a download waits for the user's Enter on a plain link, then saves the link's web address to the default folder with no prompt and a null principal", async () => {
  const web = link("https://example.test/file.zip", 20, 20);
  const local = link("about:preferences#privacy", 200, 20);
  const script = link("javascript:alert(1)", 300, 20);
  const run = start_on("about:preferences", (root) => root.append(web, local, script));
  const saves = saves_of(run);
  const { pick } = await labelled_session(run, 5, "download", { filter: "links" });
  assert.deepEqual(run.rows(5).map(([id]) => id), [run.id_of(5, web)], "a link that is no web address was labelled");
  assert.equal((await pick(web))?.ok, true);
  assert.equal(saves.length, 0, "a download saved before the Enter");
  assert.ok(run.marked());
  run.chrome.clock.now += DWELL_MS;
  run.chrome.press("Enter");
  assert.equal(saves.length, 1);
  const [address, original, file_name, picker_key, bypass_cache, skip_prompt, referrer, , source_document, is_private, principal] = saves[0]!;
  assert.deepEqual([address, original, file_name, picker_key, bypass_cache, skip_prompt, referrer, source_document, is_private], ["https://example.test/file.zip", null, null, null, true, true, null, null, false]);
  assert.deepEqual(plain(principal), { null_principal: { userContextId: 0, privateBrowsingId: 0 } });
  assert.equal(web.clicks, 0, "a download clicked the link");
  assert.equal(JSON.stringify(run.from_module()).includes("example.test"), false, "the address crossed to the extension");
});

test("a download of an image takes the image's own web address, and the address is checked again at the save: a link turned into a file address after the mark saves nothing", async () => {
  const pic = image("https://example.test/a.png", 20, 20);
  const data = image("data:image/png;base64,AAAA", 200, 20);
  const run = start_on("about:preferences", (root) => root.append(pic, data));
  const saves = saves_of(run);
  const { pick } = await labelled_session(run, 5, "download", { filter: "images" });
  assert.deepEqual(run.rows(5).map(([id]) => id), [run.id_of(5, pic)]);
  await pick(pic);
  assert.equal(saves.length, 0);
  run.chrome.clock.now += DWELL_MS;
  run.chrome.press("Enter");
  assert.deepEqual(saves.map(([address]) => address), ["https://example.test/a.png"]);

  const web = link("https://example.test/file.zip", 20, 20);
  const swapped = start_on("about:preferences", (root) => root.append(web));
  const swapped_saves = saves_of(swapped);
  const second = await labelled_session(swapped, 6, "download", { filter: "links" });
  await second.pick(web);
  web.href = "file:///etc/passwd";
  swapped.chrome.clock.now += DWELL_MS;
  swapped.chrome.press("Enter");
  assert.equal(swapped_saves.length, 0, "a file: address was saved");
});

test("a window without saveURL refuses the download and saves nothing", async () => {
  const web = link("https://example.test/file.zip", 20, 20);
  const run = start_on("about:preferences", (root) => root.append(web));
  const { pick } = await labelled_session(run, 5, "download", { filter: "links" });
  await pick(web);
  run.chrome.clock.now += DWELL_MS;
  run.chrome.press("Enter");
  assert.equal(run.chrome.opened.length, 0, "the download opened a tab");
  assert.equal(run.held(), undefined);
});

test("each action of hx goes only with its own filters: any other pair, or no filter, is refused whole and sends nothing", async () => {
  const pairs: [string, string | undefined][] = [["hover", undefined], ["hover", "images"], ["hover", "scrollable"], ["double_click", undefined], ["double_click", "links"], ["double_click", "images"], ["download", undefined], ["download", "buttons"], ["download", "every"], ["tab", "buttons"], ["focus", "links"]];
  for (const [action, filter] of pairs) {
    const target = link("https://example.test/x", 20, 20);
    const run = start_on("about:preferences", (root) => root.append(target, el("button", 200, 20), image("https://example.test/a.png", 300, 20)));
    const saves = saves_of(run);
    assert.equal(run.hint_key(), true);
    assert.equal((await run.collect(5, action, undefined, filter === undefined ? {} : { filter }))?.ok, false, `${action} ${filter}`);
    assert.equal(run.rows(5).length, 0);
    assert.deepEqual([target.dispatched, saves, run.chrome.opened], [[], [], []]);
    assert.equal(run.held(), undefined);
  }
});

test("the new actions are in the protocol's list and hint_states is a feature of the chrome-hints part", () => {
  for (const action of ["hover", "double_click", "download", "context_menu"]) assert.ok(protocol.PAGE_HINT_ACTIONS.includes(action as never), action);
  assert.ok(protocol.has_hello_feature(hello_of(), "hint_states"));
  assert.ok(protocol.has_hello_feature(hello_of(), "hint_context_menu"));
  assert.equal(protocol.has_hello_feature(hello_of({ off: ["chrome-hints"] }), "hint_context_menu"), false);
  assert.equal(protocol.has_hello_feature(hello_of({ off: ["chrome-hints"] }), "hint_states"), false);
});

test("a download saves nothing when the link's address changed between the mark and the Enter, even to another web address", async () => {
  const web = link("https://example.test/file.zip", 20, 20);
  const run = start_on("about:preferences", (root) => root.append(web));
  const saves = saves_of(run);
  const { pick } = await labelled_session(run, 5, "download", { filter: "links" });
  await pick(web);
  web.href = "https://example.test/other.zip";
  run.chrome.clock.now += DWELL_MS;
  run.chrome.press("Enter");
  assert.equal(saves.length, 0);
});

test("a download from a private window gives its null principal the private browsing id", async () => {
  const web = link("https://example.test/file.zip", 20, 20);
  const run = start_on("about:preferences", (root) => root.append(web));
  Object.assign(run.chrome.win, { private_window: true });
  Object.assign(run.firefox.extension!, { privateBrowsingAllowed: true });
  const saves = saves_of(run);
  const { pick } = await labelled_session(run, 5, "download", { filter: "links" });
  await pick(web);
  run.chrome.clock.now += DWELL_MS;
  run.chrome.press("Enter");
  assert.equal(saves.length, 1);
  assert.equal(saves[0]![9], true);
  assert.deepEqual(plain(saves[0]![10]), { null_principal: { userContextId: 0, privateBrowsingId: 1 } });
});

// Text copies (`ht`): the module puts the text, markup or selector of one box on the clipboard and tells the extension nothing.

// A paragraph with a tail past the 64 characters the target texts of the draw carry, so a leak of the copy shows in what the module sent.
const TAIL = "TAIL-OF-THE-PAGE-TEXT";
const LONG_TEXT = `${"a line of the page that is long enough ".repeat(3)}${TAIL}`;
const prose = (left: number, top: number, text = LONG_TEXT, props: Record<string, unknown> = {}) => el("p", left, top, { text, outerHTML: `<p>${text}</p>`, ...props });

test("a text copy puts the box's text, its markup or its selector on the clipboard, fills no register, and sends nothing of it to the extension", async () => {
  for (const [action, expected] of [["copy_text", LONG_TEXT], ["copy_html", `<p>${LONG_TEXT}</p>`], ["copy_selector", "#note"]] as const) {
    const note = prose(20, 20, LONG_TEXT, { id: "note" });
    const run = start_on("about:preferences", (root) => root.append(note, prose(20, 80, "another box of text")));
    const { pick } = await labelled_session(run, 5, action, { filter: "every" });
    assert.equal((await pick(note))?.ok, true, action);
    assert.deepEqual(run.copied, [expected], action);
    assert.equal(run.chrome.opened.length, 0);
    assert.equal(JSON.stringify(run.from_module()).includes(TAIL), false, `${action} sent the text to the extension`);
    assert.equal(run.held(), undefined, "the session stayed open");
  }
});

test("a copy is refused unless the user's own typed label named the box, and then nothing reaches the clipboard", async () => {
  for (const action of ["copy_text", "copy_html", "copy_selector", "yank"]) {
    const note = prose(20, 20);
    const web = link("https://example.test/x", 20, 80);
    const run = start_on("about:preferences", (root) => root.append(note, web));
    const { pick } = await labelled_session(run, 5, action, action === "yank" ? { filter: "links" } : { filter: "every" });
    const picked = await pick(action === "yank" ? web : note, false);
    assert.equal(picked?.ok, false, action);
    assert.equal(picked?.error, "The keys typed do not name this hint");
    assert.deepEqual(run.copied, [], `${action} copied with no typed label`);
  }
  // The label of another box does not count either.
  const note = prose(20, 20);
  const other = prose(20, 80, "another box of text");
  const run = start_on("about:preferences", (root) => root.append(note, other));
  const { labels } = await labelled_session(run, 6, "copy_text", { filter: "every" });
  run.chrome.press(labels.get(run.id_of(6, other)!)!);
  assert.equal((await run.pick(6, run.id_of(6, note)!))?.ok, false);
  assert.deepEqual(run.copied, []);
});

test("a copy is cut to 64 KB of UTF-8 at a whole character, and an empty box or a box with a password field copies nothing and names a fixed reason", async () => {
  for (const [text, bytes] of [["x".repeat(100_000), 65536], ["€".repeat(30_000), 65535], ["\u{1F600}".repeat(20_000), 65536]] as const) {
    const big = prose(20, 20, text);
    const run = start_on("about:preferences", (root) => root.append(big));
    const { pick } = await labelled_session(run, 5, "copy_text", { filter: "every" });
    assert.equal((await pick(big))?.ok, true);
    assert.equal(new TextEncoder().encode(run.copied[0]!).length, bytes);
    assert.ok(!run.copied[0]!.includes("�"), "the cut split a character");
  }
  const secret = el("div", 20, 80, { text: "label", outerHTML: '<div><input type="password" value="hunter2"></div>' });
  const password = el("input", 20, 100, { type: "password" });
  password.setAttribute("type", "password");
  secret.append(password);
  const run = start_on("about:preferences", (root) => root.append(secret));
  const first = await labelled_session(run, 5, "copy_html", { filter: "every" });
  assert.equal((await first.pick(secret))?.error, "This target holds a password field");
  assert.deepEqual(run.copied, []);
  const blank = el("div", 20, 20, { text: "   ", outerHTML: "<div>   </div>" });
  const again = start_on("about:preferences", (root) => root.append(blank, el("button", 200, 20)));
  const second = await labelled_session(again, 6, "copy_text", { filter: "every" });
  assert.equal((await second.pick(blank))?.error, "There is nothing to copy");
  assert.deepEqual(again.copied, []);
});

test("a clipboard that fails gives a fixed error that echoes none of the page's text", async () => {
  const note = prose(20, 20);
  const run = start_on("about:preferences", (root) => root.append(note));
  run.firefox.Components.classes["@mozilla.org/widget/clipboardhelper;1"] = {
    getService: () => ({
      copyString: () => {
        throw new Error(`no clipboard for ${LONG_TEXT}`);
      },
    }),
  };
  const { pick } = await labelled_session(run, 5, "copy_text", { filter: "every" });
  const result = await pick(note);
  assert.equal(result?.ok, false);
  assert.equal(result?.error, "Could not copy");
  assert.equal(JSON.stringify(run.from_module()).includes(TAIL), false);
});

test("a text copy goes only with the every filter and never repeats", async () => {
  for (const action of ["copy_text", "copy_html", "copy_selector"]) {
    for (const filter of [undefined, "links", "images", "buttons", "prose", "inputs", "scrollable"]) {
      const run = start_on("about:preferences", (root) => root.append(prose(20, 20), el("button", 200, 20)));
      assert.equal(run.hint_key(), true);
      assert.equal((await run.collect(5, action, undefined, filter === undefined ? {} : { filter }))?.ok, false, `${action} ${filter}`);
      assert.equal(run.rows(5).length, 0);
      assert.equal(run.held(), undefined);
    }
    // A rapid flag from a compromised extension does not keep the session open after the copy.
    const note = prose(20, 20);
    const run = start_on("about:preferences", (root) => root.append(note, prose(20, 80, "more text")));
    const { pick } = await labelled_session(run, 6, action, { filter: "every", rapid: 1 });
    assert.equal((await pick(note))?.ok, true);
    assert.equal(run.held(), undefined, `${action} stayed open as a rapid session`);
  }
});

test("the text copy actions are in the protocol's list and hint_texts is a feature of the chrome-hints part", () => {
  for (const action of ["copy_text", "copy_html", "copy_selector"]) assert.ok(protocol.PAGE_HINT_ACTIONS.includes(action as never), action);
  assert.ok(protocol.PAGE_HINT_ACTIONS.includes("copy_image"));
  assert.ok(protocol.has_hello_feature(hello_of(), "hint_texts"));
  assert.equal(protocol.has_hello_feature(hello_of({ off: ["chrome-hints"] }), "hint_texts"), false);
});

test("a text or markup copy of a box with a password field in a template is refused, as the markup carries the template, and the copied text is trimmed", async () => {
  for (const action of ["copy_text", "copy_html"]) {
    const field_in_template = el("input", 0, 0, { type: "password" });
    field_in_template.setAttribute("type", "password");
    const content = new Node("#fragment");
    content.append(field_in_template);
    const holder = el("div", 20, 20, { text: "label", outerHTML: "<div><template><input type=password value=hunter2></template></div>" });
    holder.append(el("template", 0, 0, { content }));
    const run = start_on("about:preferences", (root) => root.append(holder));
    const { pick } = await labelled_session(run, 5, action, { filter: "every" });
    assert.equal((await pick(holder))?.error, "This target holds a password field", action);
    assert.deepEqual(run.copied, []);
  }
  const padded = prose(20, 20, "  \n a padded box \n ");
  const run = start_on("about:preferences", (root) => root.append(padded));
  const { pick } = await labelled_session(run, 6, "copy_text", { filter: "every" });
  assert.equal((await pick(padded))?.ok, true);
  assert.deepEqual(run.copied, ["a padded box"]);
});

// The picture copy of `ht`: a loaded image drawn on a canvas, put on the clipboard as a PNG, and nothing of it sent to the extension.

const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4, 5]);
const PNG_PREFIX = "data:image/png;base64,";

// Stand-ins for the canvas, the image decoder, the transferable and the clipboard. `drawn` lists the canvases, `written` each image that reached the clipboard with its flavor. `install` puts the decoder and the clipboard in a run.
function picture_world(png: () => Buffer = () => PNG_BYTES) {
  const drawn: { width: number; height: number; from: unknown }[] = [];
  const written: { flavor: string; image: unknown }[] = [];
  const decoded: ArrayBuffer[] = [];
  // The size the decoder reports for the PNG, which a test sets to what a forged PNG declares.
  const decoded_size = { width: 40, height: 30 };
  const canvas = () => {
    const entry = { width: 0, height: 0, from: undefined as unknown };
    drawn.push(entry);
    return Object.assign(entry, { getContext: () => ({ drawImage: (from: unknown) => void (entry.from = from) }), toDataURL: (type: string) => `${type === "image/png" ? PNG_PREFIX : "data:image/jpeg;base64,"}${png().toString("base64")}` });
  };
  const make = { canvas };
  const page_image = (left: number, top: number, props: Record<string, unknown> = {}) => el("img", left, top, { currentSrc: "chrome://browser/skin/x.png", src: "chrome://browser/skin/x.png", complete: true, naturalWidth: 40, naturalHeight: 30, ...props });
  const install = (run: ReturnType<typeof start_on>) => {
    Object.assign(run.chrome.page, { createElementNS: (_ns: string, name: string) => (name === "canvas" ? make.canvas() : new Node(name)) });
    const { classes, interfaces } = run.firefox.Components;
    classes["@mozilla.org/image/tools;1"] = { getService: () => ({ decodeImageFromArrayBuffer: (buffer: ArrayBuffer, type: string) => (decoded.push(buffer), { decoded_as: type, ...decoded_size }) }) };
    classes["@mozilla.org/widget/transferable;1"] = {
      createInstance: () => {
        const transferable = { init: () => undefined, addDataFlavor: () => undefined, set: undefined as { flavor: string; image: unknown } | undefined, setTransferData: (flavor: string, image: unknown) => void (transferable.set = { flavor, image }) };
        return transferable;
      },
    };
    Object.assign(interfaces, { nsITransferable: {}, nsIClipboard: { kGlobalClipboard: 0 }, imgITools: {} });
    Object.assign(run.firefox.Services, { clipboard: { setData: (transferable: { set?: { flavor: string; image: unknown } }) => void written.push(transferable.set!) } });
  };
  return { drawn, written, decoded, decoded_size, page_image, install, make };
}

test("a picture copy draws a loaded image on a canvas of its own size, puts the PNG on the clipboard as an image, and sends nothing of it to the extension", async () => {
  const world = picture_world();
  const pic = world.page_image(20, 20);
  const run = start_on("about:preferences", (root) => root.append(pic, prose(20, 100)));
  world.install(run);
  const { pick } = await labelled_session(run, 5, "copy_image", { filter: "images" });
  assert.deepEqual(run.rows(5).map(([id]) => id), [run.id_of(5, pic)], "only the image was labelled, and a chrome: image counts");
  assert.equal((await pick(pic))?.ok, true);
  assert.deepEqual(world.drawn.map(({ width, height, from }) => [width, height, from === pic]), [[40, 30, true]]);
  assert.deepEqual(world.written, [{ flavor: "image/png", image: { decoded_as: "image/png", width: 40, height: 30 } }]);
  assert.deepEqual([...Buffer.from(world.decoded[0]!)], [...PNG_BYTES]);
  assert.deepEqual(run.copied, [], "the image went through the text clipboard helper");
  assert.equal(run.chrome.opened.length, 0);
  assert.equal(JSON.stringify(run.from_module()).includes(PNG_BYTES.toString("base64")), false, "the pixels went to the extension");
  assert.equal(run.held(), undefined);
});

test("a picture copy labels only images that are loaded, takes the user's typed label, never repeats and goes only with the images filter", async () => {
  const world = picture_world();
  const loaded = world.page_image(20, 20);
  const data = world.page_image(200, 20, { currentSrc: "data:image/png;base64,AAAA", src: "data:image/png;base64,AAAA" });
  const loading = world.page_image(20, 80, { complete: false });
  const broken = world.page_image(200, 80, { naturalWidth: 0 });
  const run = start_on("about:preferences", (root) => root.append(loaded, data, loading, broken, prose(20, 140)));
  world.install(run);
  const { pick } = await labelled_session(run, 5, "copy_image", { filter: "images", rapid: 1 });
  assert.deepEqual(run.rows(5).map(([id]) => id).sort(), [run.id_of(5, loaded)!, run.id_of(5, data)!].sort(), "an unloaded, broken or non-image box was labelled");
  assert.equal((await pick(loaded, false))?.error, "The keys typed do not name this hint");
  assert.deepEqual(world.written, [], "an untyped pick wrote an image");

  const second = picture_world();
  const one = second.page_image(20, 20);
  const again = start_on("about:preferences", (root) => root.append(one, second.page_image(200, 20)));
  second.install(again);
  const picked = await labelled_session(again, 6, "copy_image", { filter: "images", rapid: 1 });
  assert.equal((await picked.pick(one))?.ok, true);
  assert.equal(again.held(), undefined, "a picture copy stayed open as a rapid session");
  assert.equal(second.written.length, 1);

  for (const filter of [undefined, "links", "every", "buttons", "prose"]) {
    const refused = start_on("about:preferences", (root) => root.append(picture_world().page_image(20, 20)));
    assert.equal(refused.hint_key(), true);
    assert.equal((await refused.collect(7, "copy_image", undefined, filter === undefined ? {} : { filter }))?.ok, false, `copy_image ${filter}`);
  }
});

test("a picture copy refuses an image that stopped being loaded, one over 16 million pixels and a PNG over 8 MB, each with a fixed error, and writes nothing", async () => {
  const cases: [string, (pic: Node) => void, () => Buffer, string][] = [
    ["not loaded", (pic) => void Object.assign(pic, { complete: false }), () => PNG_BYTES, "The image is not loaded"],
    ["too many pixels", (pic) => void Object.assign(pic, { naturalWidth: 5000, naturalHeight: 5000 }), () => PNG_BYTES, "The image is too large to copy"],
    ["PNG over 8 MB", () => undefined, () => Buffer.alloc(8 * 1024 * 1024 + 1, 7), "The image is too large to copy"],
    ["empty PNG", () => undefined, () => Buffer.alloc(0), "Could not copy"],
    ["a PNG that declares 30000 by 30000", () => undefined, () => PNG_BYTES, "The image is too large to copy"],
  ];
  for (const [name, change, png, error] of cases) {
    const world = picture_world(png);
    const pic = world.page_image(20, 20);
    const run = start_on("about:preferences", (root) => root.append(pic));
    world.install(run);
    if (name.startsWith("a PNG that declares")) Object.assign(world.decoded_size, { width: 30000, height: 30000 });
    const { pick } = await labelled_session(run, 5, "copy_image", { filter: "images" });
    change(pic);
    const picked = await pick(pic);
    assert.equal(picked?.ok, false, name);
    assert.equal(picked?.error, error, name);
    assert.deepEqual(world.written, [], name);
    if (name === "too many pixels" || name === "not loaded") assert.deepEqual(world.drawn, [], `${name} drew a canvas`);
  }
  const world = picture_world();
  const pic = world.page_image(20, 20);
  world.make.canvas = () => {
    throw new Error("no canvas for chrome://browser/skin/x.png");
  };
  const run = start_on("about:preferences", (root) => root.append(pic));
  world.install(run);
  const { pick } = await labelled_session(run, 5, "copy_image", { filter: "images" });
  const result = await pick(pic);
  assert.equal(result?.error, "Could not copy");
  assert.deepEqual(world.written, []);
  assert.equal(JSON.stringify(run.from_module()).includes("x.png"), false);
});

// The frames filter of `hint_frames`: the page's `iframe` and `<browser>` elements. A pick focuses the frame element, sends the pointer events to that element only, or keeps the frame's own web address for a copy.
const frame_element = (local_name: string, left: number, top: number, props: Record<string, unknown> = {}) => {
  const node = Object.assign(el(local_name, left, top, { focused: 0, ...props }), { focused: 0 });
  return Object.assign(node, { focus: () => void node.focused++ });
};

test("the frames filter labels the iframe and browser elements, a focus puts the focus on the frame element with no tabindex and no click, and a hover sends pointer events to the element and clicks nothing", async () => {
  const remote = frame_element("browser", 20, 100, { currentURI: { spec: "https://example.test/options" } });
  const inline = frame_element("iframe", 20, 300, { src: "about:blank" });
  const button = el("button", 300, 40);
  const build = (root: Node) => root.append(remote, inline, button);
  const focus_run = start_on("about:addons", build);
  const focusing = await labelled_session(focus_run, 5, "focus", { filter: "frames" });
  assert.deepEqual(focus_run.rows(5).map(([id]) => id), [focus_run.id_of(5, remote)!], "only a <browser> gets a focus label: the module sees no key typed in an iframe of its own process");
  assert.equal((await focusing.pick(remote))?.ok, true);
  assert.deepEqual([remote.focused, remote.getAttribute("tabindex"), remote.clicks], [1, null, 0]);

  const hover_run = start_on("about:addons", build);
  const hovering = await labelled_session(hover_run, 6, "hover", { filter: "frames" });
  assert.equal((await hovering.pick(inline))?.ok, true);
  assert.deepEqual(inline.dispatched, ["pointerover:0", "mouseover:0", "pointerenter:0", "mouseenter:0", "pointermove:0", "mousemove:0"]);
  assert.deepEqual([inline.clicks, hover_run.marked()], [0, false], "a hover clicked the frame or waited for Enter");
});

test("a copy of a frame labels only the frames with a web address and keeps that address for the extension, never through the clipboard helper", async () => {
  const remote = frame_element("browser", 20, 100, { currentURI: { spec: "https://example.test/options" } });
  const inline = frame_element("iframe", 20, 300, { src: "https://frame.test/page" });
  const blank = frame_element("iframe", 20, 500, { src: "about:blank" });
  const own = frame_element("browser", 300, 100, { currentURI: { spec: "chrome://browser/content/x.xhtml" } });
  const run = start_on("about:addons", (root) => root.append(remote, inline, blank, own));
  const copying = await labelled_session(run, 7, "yank", { filter: "frames" });
  assert.deepEqual(run.rows(7).map(([id]) => id).sort(), [run.id_of(7, remote)!, run.id_of(7, inline)!].sort(), "a frame with no web address got a label");
  assert.equal((await copying.pick(inline))?.ok, true);
  assert.deepEqual(run.copied, []);
  const core = run.firefox.Services.desertfox_browser_module as { take_picked_links(tag: number, tab?: unknown): unknown };
  assert.deepEqual(plain(core.take_picked_links(7, run.chrome.tabs.selectedTab)), [["https://frame.test/page", ""]]);
});

test("the frames filter goes with a focus, a hover and a copy only, and every other action on frames is refused whole", async () => {
  const remote = frame_element("browser", 20, 100, { currentURI: { spec: "https://example.test/options" } });
  for (const action of ["follow", "tab", "background", "window", "double_click", "download", "copy_text", "copy_html", "copy_selector", "copy_image"]) {
    const run = start_on("about:addons", (root) => root.append(remote));
    assert.equal(run.hint_key(), true);
    assert.equal((await run.collect(8, action, undefined, { filter: "frames" }))?.ok, false, action);
    assert.equal(run.rows(8).length, 0, action);
  }
  assert.equal(remote.focused, 0);
});

// The module's own caret and visual commands, as the pick calls them. `started` records each call's args and context.
function visual_commands(run: ReturnType<typeof start_on>) {
  const calls: { id: string; args: Record<string, unknown>; target: unknown; tab: unknown; window: unknown }[] = [];
  const core = run.firefox.Services.desertfox_browser_module as { define_command(id: string, command: unknown): void };
  for (const id of ["mode.caret", "mode.visual"]) core.define_command(id, { args: id === "mode.visual" ? { line: { type: "optional_int" } } : {}, run: (context: { args: Record<string, unknown>; target: unknown; tab: unknown; window: unknown }) => calls.push({ id, args: context.args, target: context.target, tab: context.tab, window: context.window }) });
  return { calls };
}

test("a prose pick of visual runs mode.visual with the picked element as the target and line 0, a caret pick runs mode.caret with the element as the target, and neither waits for Enter or sends text", async () => {
  const words = el("p", 40, 40, { text: "  Some words" });
  const plain_box = el("div", 300, 40);
  const run = start_on("about:preferences", (root) => root.append(words, plain_box));
  const { calls } = visual_commands(run);
  const visual = await labelled_session(run, 5, "visual", { filter: "prose" });
  assert.deepEqual(run.rows(5).map(([id]) => id), [run.id_of(5, words)], "a box with no text of its own got a label");
  assert.equal((await visual.pick(words))?.ok, true);
  assert.equal(calls.length, 1);
  assert.deepEqual(plain([calls[0]!.id, calls[0]!.args]), ["mode.visual", { line: 0 }]);
  assert.ok(calls[0]!.target === words && calls[0]!.tab === run.chrome.tabs.selectedTab, "the mode got another element or tab");
  assert.equal(run.marked(), false, "a pick waited for Enter");
  assert.equal(run.held(), undefined);

  const second = start_on("about:preferences", (root) => root.append(words));
  const seen = visual_commands(second);
  const caret = await labelled_session(second, 6, "caret", { filter: "prose" });
  assert.equal((await caret.pick(words))?.ok, true);
  assert.deepEqual(plain(seen.calls.map(({ id, args }) => [id, args])), [["mode.caret", {}]]);
  assert.ok(seen.calls[0]!.target === words);
});

test("a pick of visual does nothing when the keys typed do not name the hint, or when the page changed since the labels", async () => {
  const words = el("p", 40, 40, { text: "Some words" });
  const run = start_on("about:preferences", (root) => root.append(words));
  const { calls } = visual_commands(run);
  const untyped = await labelled_session(run, 5, "visual", { filter: "prose" });
  assert.equal((await untyped.pick(words, false))?.error, "The keys typed do not name this hint");
  assert.deepEqual(calls, []);

  const again = start_on("about:preferences", (root) => root.append(words));
  const seen = visual_commands(again);
  const typed = await labelled_session(again, 6, "caret", { filter: "prose" });
  Object.assign(again.chrome.browser, { contentDocument: {} });
  assert.equal((await typed.pick(words))?.error, "The page changed");
  assert.deepEqual(seen.calls, []);

  // The element sits in another document than the labelled page.
  const third = start_on("about:preferences", (root) => root.append(words));
  const unmoved = visual_commands(third);
  const stray = await labelled_session(third, 7, "visual", { filter: "prose" });
  Object.assign(words, { ownerDocument: Object.create(third.chrome.page) });
  assert.equal((await stray.pick(words))?.error, "The page changed");
  assert.deepEqual(unmoved.calls, []);
});

test("caret and visual take the prose filter only, and any other filter or none is refused whole", async () => {
  for (const [action, filter] of [["caret", undefined], ["caret", "every"], ["caret", "links"], ["visual", undefined], ["visual", "buttons"], ["visual", "inputs"], ["visual", "images"]] as const) {
    const run = start_on("about:preferences", (root) => root.append(el("p", 20, 20, { text: "words" })));
    const { calls } = visual_commands(run);
    assert.equal(run.hint_key(), true);
    assert.equal((await run.collect(5, action, undefined, filter === undefined ? {} : { filter }))?.ok, false, `${action} ${filter}`);
    assert.equal(run.rows(5).length, 0);
    assert.deepEqual(calls, []);
    assert.equal(run.held(), undefined, `${action} ${filter}`);
  }
});

test("caret and visual are in the protocol's action list and need the visual part beside the chrome hints", () => {
  for (const action of ["caret", "visual"]) assert.ok(protocol.PAGE_HINT_ACTIONS.includes(action as never), action);
  assert.equal(protocol.module_runs_visual_hints(hello_of()), true);
  assert.equal(protocol.module_runs_visual_hints(hello_of({ off: ["visual"] })), false);
  assert.equal(protocol.module_runs_visual_hints(hello_of({ off: ["chrome-hints"] })), false);
});

// ---- The start of a typed `hint` line (`page_hints.start_line`).

// A line start for a tab, the reply, and the token as a number.
function line_start(run: ReturnType<typeof start_on>, tab_id: number | undefined = undefined) {
  const tabs = run.chrome.tabs as unknown as { selectedTab: object; selectedBrowser: unknown; getTabForBrowser?: (browser: unknown) => unknown };
  const tab = tabs.selectedTab;
  Object.assign(tab, { linkedBrowser: run.chrome.browser });
  tabs.getTabForBrowser = (browser) => (browser === run.chrome.browser ? tab : null);
  const selected_id = run.firefox.tab_id_of(tab);
  return async () => {
    const id = run.send("page_hints.start_line", { tab_id: tab_id ?? selected_id });
    await settle();
    const reply = run.reply(id) as { ok?: boolean; error?: string; value?: string } | undefined;
    return { reply, token: reply?.ok === true ? Number(reply.value) : undefined, selected_id };
  };
}

test("a line start mints a token for the selected tab with no key and no push, and the one collect for it labels the page", async () => {
  const { build } = preferences();
  const run = start_on("about:preferences", build);
  const { reply, token } = await line_start(run)();
  assert.equal(reply?.ok, true);
  assert.ok(Number.isSafeInteger(token) && token! > 0 && token! <= 0x7ffffffe, String(reply?.value));
  assert.deepEqual(run.wants(), [], "the module asked the extension nothing");
  assert.equal(run.held(), "chrome_hints", "the window's keys are held until the session");
  assert.equal((await run.collect(5, "follow", token))?.ok, true);
  assert.ok(run.rows(5).length > 0);
  assert.equal((await run.collect(6, "follow", token))?.error, "The hint key is stale", "the token works once");
});

test("a line start refuses a tab that is gone or not selected, a window not in front, a page the hints do not label and a window the module may not act in", async () => {
  const gone = start_on("about:preferences", preferences().build);
  const gone_start = line_start(gone, 987_654);
  const wrong = await gone_start();
  assert.equal(wrong.reply?.error, "The tab that asked is gone");
  assert.equal(gone.held(), undefined);

  const behind = start_on("about:preferences", preferences().build);
  const behind_start = line_start(behind);
  (behind.firefox.Services.focus as { activeWindow: unknown }).activeWindow = {};
  assert.equal((await behind_start()).reply?.error, "The tab that asked is no longer selected");
  assert.equal(behind.held(), undefined);

  const another = start_on("about:preferences", preferences().build);
  const another_start = line_start(another);
  (another.chrome.tabs as { selectedTab: unknown }).selectedTab = { userContextId: 0 };
  assert.equal((await another_start()).reply?.error, "The tab that asked is no longer selected");
  assert.equal(another.held(), undefined);

  for (const url of ["about:logins", "about:protections"]) {
    const unlabeled = start_on(url, preferences().build);
    assert.equal((await line_start(unlabeled)()).reply?.error, "Hints do not run on this page", url);
    assert.equal(unlabeled.held(), undefined, url);
  }

  const off = start_on("about:preferences", preferences().build, {}, { enabled: false });
  assert.equal((await line_start(off)()).reply?.ok, false);
  assert.equal(off.held(), undefined);
});

test("a line start token is spent by time too: after its few seconds the collect finds it stale", async () => {
  const run = start_on("about:preferences", preferences().build);
  const { token } = await line_start(run)();
  run.chrome.fire_timers();
  assert.equal(run.held(), undefined);
  assert.equal((await run.collect(5, "follow", token))?.error, "The hint key is stale");
});

test("the hello says cmdline_hints once the chrome hints file loaded", () => {
  const run = start_on("about:preferences", preferences().build);
  assert.equal(protocol.has_hello_feature(protocol.validate_module_hello(run.firefox.hello()).ok ? (protocol.validate_module_hello(run.firefox.hello()) as { ok: true; value: protocol.ModuleHello }).value : undefined, "cmdline_hints"), true);
});

// The inspect action of `hint_inspect` on a parent-process about: page: chrome makes the reference itself and hands it to DevTools after its own checks.
function with_devtools(run: ReturnType<typeof start_on>, { enabled = true } = {}) {
  const inspected: [unknown, unknown][] = [];
  const asked: unknown[] = [];
  // Reference id 3 names a frame of the picked tab's page, and id 4 one of another tab.
  const page_context = {};
  Object.assign(run.chrome.browser, { browsingContext: page_context });
  Object.assign(run.chrome.win, { BrowsingContext: { get: (id: number) => (id === 3 ? { top: page_context } : id === 4 ? { top: {} } : null) } });
  Object.assign(run.firefox.module_exports, {
    ContentDOMReference: { get: (element: Node) => (asked.push(element), { browsingContextId: (run.chrome.win as unknown as { ref_context?: number }).ref_context ?? 3, id: 0.5 }) },
    DevToolsShim: { isEnabled: () => enabled, inspectNode: (tab: unknown, ref: unknown) => void inspected.push([tab, ref]) },
  });
  return { inspected, asked };
}

test("an inspect pick on a frame of about:addons opens the inspector on a reference chrome made for that element, after the typed label and with no Enter", async () => {
  const remote = frame_element("browser", 20, 100, { currentURI: { spec: "https://example.test/options" } });
  const inline = frame_element("iframe", 20, 300, { src: "about:blank" });
  const build = (root: Node) => root.append(remote, inline, el("button", 300, 40));
  const run = start_on("about:addons", build);
  const shim = with_devtools(run);
  const inspecting = await labelled_session(run, 5, "inspect", { filter: "frames" });
  assert.deepEqual(run.rows(5).map(([id]) => id).sort(), [run.id_of(5, remote)!, run.id_of(5, inline)!].sort(), "the frames got a label, a button did not");
  assert.equal((await inspecting.pick(inline))?.ok, true);
  assert.deepEqual(shim.asked, [inline]);
  assert.deepEqual(plain(shim.inspected), [[plain(run.chrome.tabs.selectedTab), { browsingContextId: 3, id: 0.5 }]]);
  assert.deepEqual([inline.focused, inline.clicks, run.marked()], [0, 0, false]);

  const untyped = start_on("about:addons", build);
  const none = with_devtools(untyped);
  const again = await labelled_session(untyped, 6, "inspect", { filter: "frames" });
  assert.equal((await again.pick(remote, false))?.ok, false);
  assert.deepEqual(none.inspected, [], "a pick of a label the user did not type opened the inspector");
});

test("an inspect pick on about:addons opens nothing when DevTools is off or locked off for the system page, when the tab changed or the window may not act, or after a page change", async () => {
  const remote = frame_element("browser", 20, 100, { currentURI: { spec: "https://example.test/options" } });
  const attempt = async (setup: (run: ReturnType<typeof start_on>) => void, shim = {}) => {
    const run = start_on("about:addons", (root) => root.append(remote));
    const devtools = with_devtools(run, shim);
    const inspecting = await labelled_session(run, 5, "inspect", { filter: "frames" });
    setup(run);
    return { reply: await inspecting.pick(remote), inspected: devtools.inspected };
  };
  const off = await attempt(() => undefined, { enabled: false });
  assert.deepEqual([off.reply?.ok, off.inspected], [false, []]);
  assert.match(String(off.reply?.error), /DevTools is turned off/);
  const locked = await attempt((run) => (run.firefox.locked_prefs.add("devtools.chrome.enabled"), run.firefox.set_named_pref("devtools.chrome.enabled", false)));
  assert.deepEqual([locked.reply?.ok, locked.inspected], [false, []]);
  assert.match(String(locked.reply?.error), /locked off/);
  const free = await attempt((run) => run.firefox.set_named_pref("devtools.chrome.enabled", false));
  assert.equal(free.reply?.ok, true, "only a lock refuses: Firefox opens the inspector on a page of its own with the pref at its default");
  const switched = await attempt((run) => Object.assign(run.chrome.tabs, { selectedBrowser: new Node("browser") }));
  assert.deepEqual([switched.reply?.ok, switched.inspected], [false, []]);
  const foreign = await attempt((run) => Object.assign(run.chrome.win, { ref_context: 4 }));
  assert.deepEqual([foreign.reply?.ok, foreign.inspected], [false, []], "a reference to another tab's frame opened the inspector");
  const no_inspector = await attempt((run) => run.firefox.set_named_pref("devtools.inspector.enabled", false));
  assert.deepEqual([no_inspector.reply?.ok, no_inspector.inspected], [false, []], "the inspector is turned off");
  const private_now = await attempt((run) => Object.assign(run.chrome.win, { private_window: true }));
  assert.deepEqual([private_now.reply?.ok, private_now.inspected], [false, []]);
  const navigated = await attempt((run) => Object.assign(run.chrome.browser, { contentDocument: undefined }));
  assert.deepEqual([navigated.reply?.ok, navigated.inspected], [false, []]);
});

test("the inspect action goes with the frames filter only, on a page of Firefox's own", async () => {
  for (const filter of [undefined, "links", "images", "buttons", "every", "prose", "inputs", "scrollable", "headings", "swipeable"]) {
    const run = start_on("about:addons", (root) => root.append(frame_element("browser", 20, 100, { currentURI: { spec: "https://example.test/o" } }), el("button", 300, 40), link("https://example.test/", 300, 200)));
    with_devtools(run);
    assert.equal(run.hint_key(), true);
    assert.equal((await run.collect(8, "inspect", undefined, filter === undefined ? {} : { filter }))?.ok, false, String(filter));
    assert.equal(run.rows(8).length, 0, String(filter));
  }
});

test("a module says hint_inspect in its hello", () => {
  const run = start_on("about:addons", () => undefined);
  assert.ok(protocol.has_hello_feature(run.firefox.hello() as protocol.ModuleHello, "hint_inspect"));
});

// ---- Grab (`;gg`): the source pass, then the target pass on the token the source pick answers with, and the drop on the user's Enter.

// A `moz-reorderable-list` of three items, as about:preferences draws its search engines: each item's drag handle sits in its shadow root, marked draggable by the list.
function reorder_list() {
  const list = el("moz-reorderable-list", 20, 40);
  list.setAttribute("itemselector", "moz-box-item");
  list.setAttribute("dragselector", ".handle");
  const items = [0, 1, 2].map((index) => el("moz-box-item", 40, 40 + index * 40, { text: `Engine ${index}` }));
  const handles = items.map((item, index) => {
    const handle = el("span", 24, 44 + index * 40, { className: "handle" });
    handle.setAttribute("draggable", "true");
    const shadow = Object.assign(new Node("#shadow"), { host: item });
    shadow.append(handle);
    item.openOrClosedShadowRoot = shadow;
    return handle;
  });
  list.append(...items);
  return { list, items, handles };
}

// The grab feature's drag, recorded. `dropped` is what the page answers.
function lend_grab(run: ReturnType<typeof start_on>, dropped = true) {
  const drags: [Node, Node][] = [];
  const core = run.firefox.Services.desertfox_browser_module as { share_grab(grab: unknown): void };
  core.share_grab({ drag: async (source: Node, target: Node) => (drags.push([source, target]), dropped) });
  return drags;
}

// The source pass labelled and the first handle picked by its typed label. Returns the target pass's token.
async function grab_source(run: ReturnType<typeof start_on>, handle: Node) {
  const { pick } = await labelled_session(run, 5, "grab", { filter: "draggable" });
  const picked = (await pick(handle)) as { ok?: boolean; value?: string } | undefined;
  assert.equal(picked?.ok, true);
  assert.match(picked!.value ?? "", /^\d+$/, "the source pick's answer is not a token");
  return Number(picked!.value);
}

async function grab_target(run: ReturnType<typeof start_on>, token: number) {
  assert.equal((await run.collect(6, "grab", token, { filter: "drop" }))?.ok, true);
  const labels = await run.label_all(6);
  return async (element: Node, typed = true) => {
    const id = run.id_of(6, element)!;
    if (typed) run.chrome.press(labels.get(id)!);
    return run.pick(6, id);
  };
}

test("the source pass of a grab labels the drag handles of a reorderable list only and sends no text, and a page with no such list refuses with a notice", async () => {
  const { list, handles } = reorder_list();
  const plain_button = el("button", 300, 300);
  const run = start_on("about:preferences", (root) => root.append(list, plain_button), {}, { hint_keys: true });
  run.hint_key();
  assert.equal((await run.collect(5, "grab", undefined, { filter: "draggable" }))?.ok, true);
  assert.deepEqual(run.rows(5).map(([id]) => id).sort(), handles.map((handle) => run.id_of(5, handle)).sort());
  assert.deepEqual(run.pushes("chrome_hints.texts"), [], "a grab sent the page's text");

  const addons = start_on("about:addons", (root) => root.append(el("addon-card", 20, 40), el("button", 300, 300)));
  addons.hint_key();
  assert.equal((await addons.collect(5, "grab", undefined, { filter: "draggable" }))?.error, "This page ignores a synthetic drag");
  assert.equal(addons.held(), undefined, "the refusal left the keys held");
});

test("the source pick holds the element in the module and answers with a token that opens only the target pass, which labels the list's other items", async () => {
  const { list, items, handles } = reorder_list();
  const run = start_on("about:preferences", (root) => root.append(list));
  const token = await grab_source(run, handles[0]!);
  assert.equal(run.held(), "chrome_hints", "the target pass's start does not hold the keys");
  assert.ok(!JSON.stringify(run.from_module()).includes("Engine"), "the source's text left the module");
  assert.equal((await run.collect(6, "grab", token, { filter: "draggable" }))?.error, "The hint key is stale", "the minted token opened a source pass");

  const second = start_on("about:preferences", (root) => root.append(reorder_list().list));
  const minted = await grab_source(second, second.chrome.page_root.children[0]!.children[0]!.openOrClosedShadowRoot!.children[0]!);
  assert.equal((await second.collect(6, "follow", minted))?.error, "The hint key is stale", "the minted token opened a click session");

  const third = start_on("about:preferences", (root) => root.append(list));
  const target_token = await grab_source(third, handles[0]!);
  await grab_target(third, target_token);
  assert.deepEqual(third.rows(6).map(([id]) => id).sort(), [third.id_of(6, items[1]!), third.id_of(6, items[2]!)].sort(), "the target pass labelled the source's own item or a handle");
  assert.equal(third.marked(), false);
});

test("a page's own key cannot open the target pass: a key's token with the drop filter is refused", async () => {
  const { list } = reorder_list();
  const run = start_on("about:preferences", (root) => root.append(list));
  run.hint_key();
  assert.equal((await run.collect(5, "grab", undefined, { filter: "drop" }))?.error, "The hint key is stale");
  assert.equal(run.held(), undefined);
  assert.equal(run.hint_key("; g g", 0, key_event("g", { isTrusted: false })), false, "a key a script made started a grab");
});

test("the drop waits for the user's Enter: a target pick only marks, a synthetic Enter drags nothing, and the user's Enter drags the source onto the target and says so", async () => {
  const { list, items, handles } = reorder_list();
  const run = start_on("about:preferences", (root) => root.append(list));
  const drags = lend_grab(run);
  const pick_target = await grab_target(run, await grab_source(run, handles[0]!));
  assert.equal((await pick_target(items[2]!, false))?.error, "The keys typed do not name this hint");
  assert.deepEqual(drags, []);

  const ready = start_on("about:preferences", (root) => root.append(list));
  const ready_drags = lend_grab(ready);
  const pick = await grab_target(ready, await grab_source(ready, handles[0]!));
  assert.equal((await pick(items[2]!))?.ok, true);
  assert.ok(ready.marked(), "the drop did not wait for Enter");
  assert.deepEqual(ready_drags, [], "the target pick dragged with no Enter");
  ready.chrome.clock.now += DWELL_MS;
  ready.chrome.press("Enter", { isTrusted: false });
  assert.deepEqual(ready_drags, [], "a synthetic Enter dragged");
  ready.chrome.press("Enter");
  await settle();
  assert.equal(ready_drags.length, 1);
  assert.ok(ready_drags[0]![0] === handles[0] && ready_drags[0]![1] === items[2], "the drag took another source or target");
  assert.deepEqual(ready.pushes("notice.show").map(({ notice }) => notice), ["grab_dropped"]);
});

test("a drop the page ignores says so, and a source gone before the Enter drags nothing", async () => {
  const { list, items, handles } = reorder_list();
  const run = start_on("about:preferences", (root) => root.append(list));
  lend_grab(run, false);
  const pick = await grab_target(run, await grab_source(run, handles[0]!));
  await pick(items[1]!);
  run.chrome.clock.now += DWELL_MS;
  run.chrome.press("Enter");
  await settle();
  assert.deepEqual(run.pushes("notice.show").map(({ notice }) => notice), ["grab_ignored"]);

  const other = reorder_list();
  const gone = start_on("about:preferences", (root) => root.append(other.list));
  const drags = lend_grab(gone);
  const pick_gone = await grab_target(gone, await grab_source(gone, other.handles[0]!));
  await pick_gone(other.items[1]!);
  other.handles[0]!.remove();
  gone.chrome.clock.now += DWELL_MS;
  gone.chrome.press("Enter");
  await settle();
  assert.deepEqual(drags, [], "a source no longer on the page was dragged");
  assert.deepEqual(gone.pushes("notice.show"), []);
});

// ---- Grab move (`;Gg`) and the other `;g` sources on a page of Firefox's own.

test("the ;Gg pick of a handle hands it to the grab mode at once, with no target pass and no Enter wait, and only for a typed label", async () => {
  const { list, handles } = reorder_list();
  const held: Node[] = [];
  const holding = () => {
    const run = start_on("about:preferences", (root) => root.append(list));
    const core = run.firefox.Services.desertfox_browser_module as { share_grab(grab: unknown): void };
    core.share_grab({ drag: async () => true, hold: (_win: unknown, _browser: unknown, element: Node) => (held.push(element), { ok: true }), hold_remote: () => ({ ok: false }) });
    return run;
  };
  const untyped = holding();
  assert.equal((await (await labelled_session(untyped, 5, "grab_move", { filter: "draggable" })).pick(handles[1]!, false))?.ok, false, "a pick with no typed label held the source");
  assert.deepEqual(held, []);
  const run = holding();
  const { pick } = await labelled_session(run, 5, "grab_move", { filter: "draggable" });
  assert.deepEqual(run.pushes("chrome_hints.texts"), [], "a grab sent the page's text");
  const typed = (await pick(handles[1]!)) as { ok?: boolean; value?: string } | undefined;
  assert.equal(typed?.ok, true);
  assert.equal(typed?.value, undefined, "a grab move answered with a token");
  assert.ok(held.length === 1 && held[0] === handles[1], "the mode got another element");
  assert.equal(run.marked(), false, "the move waited for Enter: the mode's own Enter drops");
});

test("on a page of Firefox's own only the handles of a reorderable list take a drag, so the other ;g and ;G sources refuse with the notice, and a link never is a source", async () => {
  for (const action of ["grab", "grab_move"]) {
    for (const filter of ["buttons", "every", "prose", "inputs", "images", "media"]) {
      const run = start_on("about:preferences", (root) => root.append(reorder_list().list, el("button", 300, 300)));
      run.hint_key();
      assert.equal((await run.collect(5, action, undefined, { filter }))?.error, "This page ignores a synthetic drag", `${action} ${filter}`);
      assert.equal(run.held(), undefined, `${action} ${filter}: the refusal left the keys held`);
    }
    for (const filter of ["links", "drop", "frames", undefined]) {
      if (action === "grab" && filter === "drop") continue;
      const run = start_on("about:preferences", (root) => root.append(reorder_list().list));
      run.hint_key();
      assert.equal((await run.collect(5, action, undefined, filter === undefined ? {} : { filter }))?.ok, false, `${action} ${filter}`);
      assert.equal(run.rows(5).length, 0, `${action} ${filter}`);
    }
  }
});

// The item feature's part: its lists for `I`, and its command, which records each start.
function item_feature(run: ReturnType<typeof start_on>, lists: Node[]) {
  const starts: { target: unknown; tab: unknown }[] = [];
  const core = run.firefox.Services.desertfox_browser_module as { define_command(id: string, command: unknown): void; share_item_lists(lent: unknown): void };
  core.share_item_lists({ lists: () => lists });
  Object.assign(run.chrome.page_view, { innerWidth: 1200, innerHeight: 700 });
  core.define_command("mode.item", { args: {}, run: (context: { target: unknown; tab: unknown }) => void starts.push({ target: context.target, tab: context.tab }) });
  return { starts };
}

test("I labels the item feature's lists on the part of each that shows, and a pick starts item mode on the list it names", async () => {
  // A list that runs far below the view, as about:config's does, and a short one.
  const long = el("table", 0, 100, { box: box(0, 100, 900, 9000) });
  const nav = el("nav", 950, 40, { box: box(950, 40, 200, 300) });
  const run = start_on("about:config", (root) => root.append(long, nav));
  const { starts } = item_feature(run, [long, nav]);
  const { labels } = await labelled_session(run, 5, "item", { filter: "lists" });
  const rows = run.rows(5);
  assert.equal(rows.length, 2);
  const long_row = rows.find(([, left]) => left === 0)!;
  assert.deepEqual(long_row.slice(1), [0, 180, 900, 600], "the long list's label is not on the part in view");
  run.chrome.press(labels.get(long_row[0]!)!);
  assert.equal((await run.pick(5, long_row[0]!))?.ok, true);
  assert.ok(starts.length === 1 && starts[0]!.target === long && starts[0]!.tab === run.chrome.tabs.selectedTab);
  assert.equal(run.held(), undefined, "the session kept the keys");
  assert.equal(run.marked(), false);
});

test("a lone list starts at once with no label typed, and with two lists a pick must name the list the keys spelled", async () => {
  const long = el("table", 0, 100, { box: box(0, 100, 900, 400) });
  const lone = start_on("about:config", (root) => root.append(long));
  const one = item_feature(lone, [long]);
  assert.equal(lone.hint_key("I"), true);
  assert.equal((await lone.collect(5, "item", undefined, { filter: "lists" }))?.ok, true);
  assert.equal((await lone.pick(5, lone.rows(5)[0]![0]!))?.ok, true);
  assert.equal(one.starts.length, 1);

  const nav = el("nav", 950, 40, { box: box(950, 40, 200, 300) });
  const two = start_on("about:config", (root) => root.append(long, nav));
  const both = item_feature(two, [long, nav]);
  await labelled_session(two, 6, "item", { filter: "lists" });
  assert.equal((await two.pick(6, two.rows(6)[0]![0]!))?.ok, false, "a pick with no keys typed started the mode");
  assert.equal(both.starts.length, 0);
});

test("the lists filter goes with the item action only, and item mode does not start on a page of another process", async () => {
  const long = el("table", 0, 100, { box: box(0, 100, 900, 400) });
  for (const [action, filter] of [["follow", "lists"], ["item", undefined], ["item", "links"]] as const) {
    const run = start_on("about:config", (root) => root.append(long));
    item_feature(run, [long]);
    assert.equal(run.hint_key(), true);
    assert.equal((await run.collect(5, action, undefined, filter ? { filter } : {}))?.ok, false, `${action} with ${filter}`);
  }
});

test("item mode's press clicks a plain control at once and marks one that grants, which only the user's own Enter then clicks", async () => {
  const prefs = el("table", 0, 200, { id: "prefs" });
  const toggle = el("button", 20, 220, { className: "button-toggle" });
  prefs.append(toggle);
  const filter = el("input", 300, 20);
  Object.assign(filter, { type: "checkbox" });
  const run = start_on("about:config", (root) => root.append(filter, prefs));
  const press = (run.core.page_hints() as unknown as { press(win: unknown, element: unknown): boolean }).press;
  assert.equal(press(run.chrome.win, filter), true);
  assert.equal(filter.clicks, 1);
  assert.equal(press(run.chrome.win, toggle), true);
  assert.equal(toggle.clicks, 0, "a pref write ran with no Enter");
  assert.ok(run.marked());
  assert.ok(run.held(), "the mark does not hold the window's keys");
  run.chrome.press("Enter", { isTrusted: false });
  assert.equal(toggle.clicks, 0, "a script's Enter wrote the pref");
  assert.equal(press(run.chrome.win, toggle), true);
  run.chrome.clock.now += DWELL_MS;
  run.chrome.press("Enter");
  assert.equal(toggle.clicks, 1);
  assert.equal(run.held(), undefined, "the keys stayed held after the Enter");
  // Any other key ends the mark, and its keys go back.
  press(run.chrome.win, toggle);
  run.chrome.clock.now += DWELL_MS;
  run.chrome.press("j");
  assert.equal(toggle.clicks, 1);
  assert.equal(run.held(), undefined, "the keys stayed held after another key");
});

test("item mode's press does nothing on a page outside the allowlist, on a gone element or where the module may not act", () => {
  const button_node = el("button", 20, 20);
  const run = start_on("about:logins", (root) => root.append(button_node));
  const press = (run.core.page_hints() as unknown as { press(win: unknown, element: unknown): boolean }).press;
  assert.equal(press(run.chrome.win, button_node), false);
  assert.equal(button_node.clicks, 0);
  const allowed = start_on("about:config", (root) => root.append(button_node));
  const allowed_press = (allowed.core.page_hints() as unknown as { press(win: unknown, element: unknown): boolean }).press;
  button_node.remove();
  assert.equal(allowed_press(allowed.chrome.win, button_node), false);
  assert.equal(allowed_press(allowed.chrome.win, null), false);
});

test("on about:addons item mode's press clicks a category button at once, and marks an add-on's enable toggle until the user's own Enter", () => {
  const category = new Node("moz-page-nav-button", { box: box(20, 40, 200, 40) });
  const card = el("addon-card", 300, 40, { box: box(300, 40, 600, 80) });
  const enable = el("moz-toggle", 820, 60);
  enable.setAttribute("action", "toggle-disabled");
  card.append(enable);
  const run = start_on("about:addons", (root) => root.append(category, card));
  const press = (run.core.page_hints() as unknown as { press(win: unknown, element: unknown): boolean }).press;
  assert.equal(press(run.chrome.win, category), true);
  assert.equal(category.clicks, 1, "the category button waited");
  assert.equal(press(run.chrome.win, enable), true);
  assert.equal(enable.clicks, 0, "the add-on turned on or off with no Enter");
  assert.ok(run.marked());
  run.chrome.press("Enter", { isTrusted: false });
  assert.equal(enable.clicks, 0, "a script's Enter turned the add-on on or off");
  run.chrome.clock.now += DWELL_MS;
  run.chrome.press("Enter");
  assert.equal(enable.clicks, 1);
  assert.equal(run.held(), undefined, "the keys stayed held after the Enter");
});

test("item mode's open_link opens only the web address of a link on an allowlisted page of the system principal, in a background tab or here, and refuses every other address, page and place", () => {
  const parts = { web: link("https://example.com/a", 20, 20), plain: link("http://example.org/b", 20, 60), about: link("about:config", 20, 100), file: link("file:///etc/passwd", 20, 140), script: link("javascript:alert(1)", 20, 180), button: el("button", 20, 220, { href: "https://example.com/c" }) };
  const build = (root: Node) => root.append(...Object.values(parts));
  const open_link = (run: ReturnType<typeof start_on>, element: Node, where: string) => (run.core.page_hints() as unknown as { open_link(win: unknown, element: Node, where: string): boolean }).open_link(run.chrome.win, element, where);
  const run = start_on("about:preferences", build);
  const opened_in: unknown[][] = [];
  Object.assign(run.chrome.win, { openLinkIn: (...args: unknown[]) => void opened_in.push(args) });
  assert.equal(open_link(run, parts.web, "background"), true);
  assert.equal(open_link(run, parts.plain, "background"), true);
  assert.deepEqual(run.chrome.opened.map(({ address, options }) => [address, options.inBackground]), [["https://example.com/a", true], ["http://example.org/b", true]]);
  assert.equal(open_link(run, parts.web, "here"), true);
  assert.deepEqual(opened_in.map(([address, where]) => [address, where]), [["https://example.com/a", "current"]]);
  assert.deepEqual(plain((opened_in[0]![2] as { triggeringPrincipal: unknown }).triggeringPrincipal), { null_principal: { userContextId: 0 } }, "the page was not opened with a null principal");
  for (const refused of [parts.about, parts.file, parts.script, parts.button]) for (const where of ["background", "here"]) assert.equal(open_link(run, refused, where), false, `${String(refused.href)} ${where}`);
  assert.equal(open_link(run, parts.web, "tab"), false, "a foreground tab was opened");
  assert.equal(open_link(run, parts.web, "window"), false, "a window was opened");
  assert.equal(run.chrome.opened.length, 2);
  assert.equal(opened_in.length, 1);
  for (const [url, options] of [["about:logins", {}], ["about:preferences", { principal: { isSystemPrincipal: false } }]] as const) {
    const other = start_on(url, build, options);
    assert.equal(open_link(other, parts.web, "background"), false, `${url} opened a tab`);
    assert.equal(other.chrome.opened.length, 0);
  }
});

// Firefox runs about:cache with a content principal of the page's own address.
const own_principal = (spec: string, over: Record<string, unknown> = {}) => ({ isSystemPrincipal: false, isContentPrincipal: true, isNullPrincipal: false, spec, schemeIs: (scheme: string) => spec.toLowerCase().startsWith(`${scheme}:`), ...over });
const ENTRY_LINK = "about:cache-entry?storage=disk&uri=https://secret.test/";
const CACHE_PAGES = ["about:cache", "about:cache?storage=disk", "about:CACHE#x", "about:cache-entry?storage=disk&context=&eid=&uri=https://secret.test/"];

test("about:cache and about:cache-entry are labelled only in the parent process, under the principal of that same page", () => {
  for (const url of CACHE_PAGES) {
    const run = start_on(url, () => {}, { principal: own_principal(url) });
    assert.equal(run.core.page_hints()!.handles(run.chrome.browser), true, url);
    const others = [
      { principal: own_principal(url), remote: true },
      { principal: undefined },
      { principal: { isSystemPrincipal: true } },
      { principal: { isSystemPrincipal: false, isContentPrincipal: false, isNullPrincipal: true, spec: "moz-nullprincipal:{x}", schemeIs: () => false } },
      { principal: own_principal(url, { isContentPrincipal: false, isNullPrincipal: true }) },
      { principal: own_principal("https://a.test/") },
      { principal: own_principal(`https://a.test/${url}`) },
      { principal: own_principal(url, { schemeIs: () => false }) },
      { principal: own_principal("about:license") },
      { principal: own_principal("about:cachex") },
      { principal: own_principal(`view-source:${url}`) },
      { principal: own_principal(url, { addonId: "x@test" }) },
      { principal: own_principal(url.includes("entry") ? "about:cache" : "about:cache-entry") },
    ];
    for (const options of others) {
      const other = start_on(url, () => {}, options);
      assert.equal(other.core.page_hints()!.handles(other.chrome.browser), false, `${url} ${JSON.stringify(options)}`);
    }
  }
  for (const url of ["about:cachex", "about:cache-", "about:-cache", "about:cache--entry", "about:cache-entry-x", "about:cache-entryx", "about:cacheentry", "about:cache_entry", "about:cache/x", "about:blank#about:cache", "https://a.test/about:cache", "view-source:about:cache", "about:preferences"]) {
    const other = start_on(url, () => {}, { principal: own_principal(url) });
    assert.equal(other.core.page_hints()!.handles(other.chrome.browser), false, url);
  }
});

test("on about:cache a link to the cache pages clicks at once, any other control waits for Enter, and no target sends text under any filter", async () => {
  for (const url of CACHE_PAGES) {
    const parts = { entry: el("a", 20, 20, { href: ENTRY_LINK, getAttribute: (name: string) => (name === "href" ? ENTRY_LINK : null), text: "https://secret.test/" }), web: link("https://secret.test/", 220, 20), clear: el("button", 420, 20, { text: "Clear" }) };
    for (const [name, waits] of [["entry", false], ["web", false], ["clear", true]] as const) {
      const run = start_on(url, (root) => root.append(...Object.values(parts)), { principal: own_principal(url) });
      const { pick } = await labelled_session(run, 5);
      const before = parts[name].clicks;
      assert.equal((await pick(parts[name]))?.ok, true);
      assert.equal(parts[name].clicks - before, waits ? 0 : 1, `${url} ${name}`);
    }
    // A cache link sits in a table cell of a page whose plain boxes all wait, and `every` (`;a`) and `prose` (`;t`) test the boxes around a target too.
    for (const [filter, waits] of [[undefined, false], ["links", false], ["every", true], ["prose", true]] as const) {
      for (const typed of [true, false]) {
        const cell_link = el("a", 20, 20, { href: ENTRY_LINK, getAttribute: (name: string) => (name === "href" ? ENTRY_LINK : null), text: "https://secret.test/" });
        const cell = el("td", 20, 60);
        cell.append(cell_link);
        const run = start_on(url, (root) => root.append(cell), { principal: own_principal(url) });
        const { pick } = await labelled_session(run, 5, "follow", filter ? { filter } : {});
        assert.equal((await pick(cell_link, typed))?.ok, typed, `${url} ${filter} typed ${typed}`);
        assert.equal(cell_link.clicks, typed && !waits ? 1 : 0, `${url} ${filter} typed ${typed}: clicks`);
        assert.equal(run.marked(), typed && waits, `${url} ${filter} typed ${typed}: the Enter mark`);
      }
    }
    const heading = el("h2", 20, 200, { text: "https://secret.test/heading" });
    const all = (root: Node) => root.append(...Object.values(parts), heading, el("input", 220, 200, { type: "text", placeholder: "secret" }), el("img", 420, 200, { currentSrc: "https://secret.test/x.png", title: "secret" }));
    // The same controls on a page whose row sends texts, so the silence below is the row's.
    const loud = start_on("about:support", all, {}, PICKER_STATE);
    loud.hint_key();
    await loud.collect(4);
    assert.ok(loud.pushes("chrome_hints.texts").some((push) => String(push.texts).includes("secret.test")), "the control page sent no text");
    const quiet = start_on(url, all, { principal: own_principal(url) }, PICKER_STATE);
    const starts = protocol.PAGE_HINT_ACTIONS.flatMap((action) => [undefined, ...protocol.PAGE_HINT_FILTERS].map((filter) => [action, filter] as const));
    const labelled = new Set<string>();
    for (const [index, [action, filter]] of starts.entries()) {
      quiet.hint_key();
      await quiet.collect(5 + index, action, undefined, filter ? { filter } : {});
      if (quiet.rows(5 + index).length > 0) labelled.add(`${action} ${filter}`);
      // Read at each start, because the message list drops its oldest messages.
      assert.equal(quiet.pushes("chrome_hints.texts").length, 0, `${url} ${action} ${filter}: a text left the module`);
      assert.ok(!JSON.stringify(quiet.pushes("chrome_hints.targets")).includes("secret"), `${url} ${action} ${filter}: an address left the module`);
    }
    for (const start of ["follow undefined", "follow links", "follow every", "follow prose", "follow buttons", "hover every", "focus headings", "background undefined", "yank images", "copy_text every", "visual prose"]) assert.ok(labelled.has(start), `${url}: ${start} labelled nothing`);
  }
});

// ---- A second read of a session's targets: the user's `r` (chrome_hints.reload) and the late read after a rapid pick.

const RELOAD_STATE = { hint_reload: true, hint_mode_keys: [] };
const RELOAD_GAP_MS = 250;
const LETTERS = "abcdefgh";

// A session of two web links on a page the module may read again, drawn as "a" and "b". `add` puts one more link on the page.
async function link_session({ action = "background", more = { filter: "links", rapid: 1 } as Record<string, unknown>, state = RELOAD_STATE as Record<string, unknown> } = {}) {
  const run = start_on("about:preferences", (root) => root.append(link("https://one.test/", 20, 20), link("https://two.test/", 200, 20)), {}, state);
  const [one, two] = run.chrome.page_root.children as [Node, Node];
  const { labels } = await labelled_session(run, 5, action, more);
  let gen = 1;
  const add = (href: string, left: number) => {
    const node = link(href, left, 20);
    Object.assign(node, { ownerDocument: run.chrome.page });
    run.chrome.page_root.append(node);
    return node;
  };
  const ids = () => [...labels.keys()] as [number, number];
  const id_at = (read: number, element: Node) => run.read_rows(5, read).find(([, left]) => left === element.box.left)?.[0];
  const draw_again = (rows: [number, string][], fields: Record<string, unknown> = {}) => run.draw(5, rows, ++gen, fields);
  const shown = () => run.page_layers().flatMap((host) => host.shadow!.descendants().filter((node) => node.className === "desertfox-hint").map((node) => node.textContent));
  const opened = () => run.chrome.opened.map(({ address }) => address);
  // The user's `r`, the extension's answer to it and what the module replied.
  const ask = (read: number) => {
    run.chrome.press("r");
    return run.reload(5, read);
  };
  // A rapid pick of the label and the draw of every label that follows it.
  const rapid_pick = async (label: string, id: number) => {
    run.chrome.clock.now += SEEN_MS;
    run.chrome.press(label);
    const picked = await run.pick(5, id);
    await draw_again([...labels]);
    return picked;
  };
  const wait_late = async (ms = 250) => {
    run.chrome.pass_time(ms);
    await settle();
  };
  return { ...run, one, two, labels, ids, add, id_at, draw_again, shown, opened, ask, rapid_pick, wait_late };
}

test("r reads the page again: an element that stays keeps its id, a new one gets a new id, and the labels change with the draw that names the read", async () => {
  const run = await link_session();
  const [first, second] = run.ids();
  run.chrome.page_root.children.splice(0, 1);
  const three = run.add("https://three.test/", 400);
  assert.deepEqual(plain(await run.ask(1)).value, "sent");
  assert.equal(run.id_at(1, run.two), second);
  const added = run.id_at(1, three)!;
  assert.ok(added > second && run.read_rows(5, 1).length === 2);
  assert.deepEqual(run.shown(), ["a", "b"], "the labels changed before the draw of the read");
  await run.draw_again([[second, "a"], [added, "b"]], { read: 1 });
  assert.deepEqual(run.shown(), ["a", "b"]);
  run.chrome.clock.now += SEEN_MS;
  run.chrome.press("b");
  assert.equal(run.pushes("chrome_hints.key").at(-1)!.read, 1, "the key does not say which read shows");
  assert.equal((await run.pick(5, added))?.ok, true);
  assert.deepEqual(run.opened(), ["https://three.test/"]);
  assert.equal((await run.pick(5, first))?.error, "No such hint", "a target of the read before was picked");
});

test("a read's texts come with it, and the keys count only once the new labels showed a while", async () => {
  const run = await link_session();
  const three = Object.assign(run.add("https://three.test/", 400), { innerText: "Third link" });
  await run.ask(1);
  const texts = run.pushes("chrome_hints.texts").filter((args) => args.read === 1).flatMap((args) => JSON.parse(args.texts as string) as [number, string][]);
  assert.deepEqual(texts, [[run.id_at(1, three), "Third link"]]);
  await run.draw_again([[run.ids()[0], "b"], [run.ids()[1], "a"]], { read: 1 });
  run.chrome.press("a");
  assert.equal((await run.pick(5, run.ids()[1]))?.error, "The keys typed do not name this hint", "a key typed as the labels changed picked");
});

test("only the user's own r reads again: not a request alone, after another key, in text mode, for another session or for a read that came", async () => {
  const run = await link_session();
  const none = async (what: string, reply: Promise<{ value?: string } | undefined>) => assert.equal((await reply)?.value, "none", what);
  const reload = (session: number, read: number) => run.reload(session, read) as Promise<{ value?: string } | undefined>;
  await none("no key", reload(5, 1));
  run.chrome.press("r");
  run.chrome.press("b");
  await none("another key came after r", reload(5, 1));
  await run.draw_again([...run.labels], { query: "" });
  run.chrome.press("r");
  await none("r in text mode", reload(5, 1));
  assert.deepEqual(run.read_rows(5, 1), []);

  const other = await link_session();
  other.chrome.press("r");
  await none("another session", other.reload(6, 1) as Promise<{ value?: string } | undefined>);
  assert.equal((await other.reload(5, 1) as { value?: string }).value, "sent");
  other.chrome.clock.now += RELOAD_GAP_MS;
  other.chrome.press("r");
  await none("a read that came", other.reload(5, 1) as Promise<{ value?: string } | undefined>);
  await none("a read before it", other.reload(5, 0) as Promise<{ value?: string } | undefined>);
  assert.equal((await other.reload(5, 4) as { value?: string }).value, "sent", "a lost read number keeps r from working");
});

test("a key typed before the draw of a read drops it: the old labels stay, the draw shows nothing, and the pick finds the target the key named", async () => {
  const run = await link_session();
  run.chrome.page_root.children.reverse();
  await run.ask(1);
  run.chrome.clock.now += SEEN_MS;
  run.chrome.press("b");
  assert.equal("read" in run.pushes("chrome_hints.key").at(-1)!, false);
  await run.draw_again([[run.ids()[1], "a"], [run.ids()[0], "b"]], { read: 1 });
  assert.equal((await run.pick(5, run.ids()[1]))?.ok, true);
  assert.deepEqual(run.opened(), ["https://two.test/"]);
});

test("a draw of a read shows only whole, and a draw that mixes two reads or names one the module does not hold shows nothing", async () => {
  const run = await link_session();
  const three = run.add("https://three.test/", 400);
  await run.ask(1);
  const added = run.id_at(1, three)!;
  const [first, second] = run.ids();
  const part = async (gen: number, index: number, rows: [number, string][], fields: Record<string, unknown>) => {
    run.send("chrome_hints.draw", { session: 5, gen, part: index, parts: 2, typed: "", labels: JSON.stringify(rows), ...fields });
    await settle();
  };
  await part(20, 0, [[first, "s"]], { read: 1 });
  assert.deepEqual(run.shown(), ["a", "b"], "half a draw showed");
  await part(20, 1, [[second, "d"]], {});
  assert.deepEqual(run.shown(), ["a", "b"], "a draw of two reads showed");
  for (const fields of [{ read: 2 }, { read: -1 }, {}]) await run.draw(5, [[added, "s"]], 21, fields);
  assert.deepEqual(run.shown(), ["a", "b"]);
  await run.draw(5, [[first, "s"], [second, "ss"], [added, "d"]], 22, { read: 1 });
  assert.deepEqual(run.shown(), ["a", "b"], "a label that starts another showed");
  await part(23, 0, [[first, "s"]], { read: 1 });
  await part(23, 1, [[second, "d"], [added, "f"]], { read: 1 });
  assert.deepEqual(run.shown(), ["s", "d", "f"]);
  await run.draw(5, [[first, "d"], [second, "s"], [added, "f"]], 24, { read: 1 });
  assert.deepEqual(run.shown(), ["s", "d", "f"], "a later draw of the read changed its labels");
});

test("a second r inside the gap reads the page when the gap ends, a held r reads it once a gap, and a key meanwhile drops it", async () => {
  const run = await link_session();
  await run.ask(1);
  const three = run.add("https://three.test/", 400);
  for (const read of [2, 3, 4]) run.chrome.press("r");
  for (const read of [2, 3, 4]) assert.equal(plain((await run.reload(5, read)) ?? null), null, "a reload inside the gap was answered at once");
  await run.wait_late(RELOAD_GAP_MS - 1);
  assert.deepEqual([2, 3, 4].flatMap((read) => run.read_rows(5, read)), []);
  await run.wait_late(1);
  assert.deepEqual([2, 3].flatMap((read) => run.read_rows(5, read)), []);
  assert.ok(run.id_at(4, three), "the last r read nothing");

  await run.ask(5);
  run.chrome.press("b");
  await run.wait_late();
  assert.deepEqual(run.read_rows(5, 5), [], "a read went on after a key");
});

test("a reload that finds nothing or a page that went ends the session and says why, and one that cannot run now keeps the labels", async () => {
  const empty = await link_session();
  empty.chrome.page_root.children.splice(0);
  assert.equal((await empty.ask(1))?.error, "Nothing to hint here");
  assert.equal(empty.page_layers().length, 0);
  assert.equal(empty.held(), undefined);
  assert.deepEqual(empty.pushes("chrome_hints.end"), [{ session: 5 }]);

  const moved = await link_session();
  moved.chrome.browser.innerWindowID = 11;
  assert.equal((await moved.ask(1))?.ok, false);
  assert.equal(moved.held(), undefined);

  const menu = await link_session();
  const open_menu = new Node("menupopup", { state: "open" } as never);
  menu.chrome.root.append(open_menu);
  assert.equal((await menu.ask(1))?.error, "Close the menu first");
  assert.deepEqual(menu.shown(), ["a", "b"]);
  assert.equal(menu.held(), "chrome_hints");
});

test("a read that waits ends with its session: a click, Escape, a tab switch and the pref off leave no timer that reads", async () => {
  const ends: Record<string, (run: Awaited<ReturnType<typeof link_session>>) => void> = {
    click: (run) => void run.chrome.win.fire("mousedown"),
    escape: (run) => void run.chrome.press("Escape"),
    tab: (run) => void run.chrome.win.fire("TabSelect"),
    clear: (run) => void run.send("chrome_hints.clear", { session: 5 }),
  };
  for (const [name, end] of Object.entries(ends)) {
    const run = await link_session();
    await run.rapid_pick("a", run.ids()[0]);
    run.add("https://three.test/", 400);
    end(run);
    await settle();
    assert.equal(run.held(), undefined, name);
    assert.equal(run.chrome.timers.filter((timer) => timer.live).length, 0, `${name} left a timer`);
    await run.wait_late();
    assert.deepEqual(run.read_rows(5, 1), [], name);
    run.chrome.press("r");
    assert.equal((await run.reload(5, 1) as { value?: string }).value, "none", name);
  }
});

test("a new session never hears the read of the one before", async () => {
  const run = await link_session();
  await run.rapid_pick("a", run.ids()[0]);
  run.add("https://three.test/", 400);
  assert.equal(run.hint_key(), true);
  assert.equal((await run.collect(6, "background", undefined, { filter: "links" }))?.ok, true);
  await run.wait_late();
  assert.deepEqual([...run.read_rows(5, 1), ...run.read_rows(6, 1)], []);
});

test("a rapid pick reads the page once more after 250 ms and sends only a set that changed", async () => {
  const same = await link_session();
  await same.rapid_pick("a", same.ids()[0]);
  await same.wait_late();
  assert.deepEqual(same.read_rows(5, 1), [], "a read with the same targets was sent");

  const run = await link_session();
  assert.equal((await run.rapid_pick("a", run.ids()[0]))?.ok, true);
  const three = run.add("https://three.test/", 400);
  await run.wait_late(249);
  assert.deepEqual(run.read_rows(5, 1), [], "the late read came early");
  await run.wait_late(1);
  const added = run.id_at(1, three)!;
  assert.deepEqual(run.read_rows(5, 1).map(([id]) => id), [...run.ids(), added]);
  await run.draw_again([[run.ids()[0], "a"], [run.ids()[1], "b"], [added, "c"]], { read: 1 });
  run.chrome.clock.now += SEEN_MS;
  run.chrome.press("c");
  assert.equal((await run.pick(5, added))?.ok, true);
  await run.draw_again([[run.ids()[0], "a"], [run.ids()[1], "b"], [added, "c"]], { read: 1 });
  assert.deepEqual(run.opened(), ["https://one.test/", "https://three.test/"]);
  await run.wait_late();
  assert.deepEqual(run.read_rows(5, 2), []);
});

test("a late read that finds another page shown ends the session", async () => {
  const run = await link_session();
  await run.rapid_pick("a", run.ids()[0]);
  run.chrome.browser.innerWindowID = 11;
  await run.wait_late();
  assert.equal(run.page_layers().length, 0);
  assert.equal(run.held(), undefined);
  assert.deepEqual(run.pushes("chrome_hints.end"), [{ session: 5 }]);
});

test("a key, or the pick of the next label, before the late read drops it, and the pick resolves", async () => {
  const key = await link_session();
  await key.rapid_pick("a", key.ids()[0]);
  key.add("https://three.test/", 400);
  key.chrome.press("z");
  await key.wait_late();
  assert.deepEqual(key.read_rows(5, 1), []);

  const racing = await link_session();
  await racing.rapid_pick("a", racing.ids()[0]);
  racing.add("https://three.test/", 400);
  await racing.wait_late();
  assert.ok(racing.read_rows(5, 1).length === 3);
  // The read went out and its draw has not come. The user picks by the labels that show.
  assert.equal((await racing.rapid_pick("b", racing.ids()[1]))?.ok, true);
  assert.deepEqual(racing.opened(), ["https://one.test/", "https://two.test/"]);
  await racing.draw_again([[racing.ids()[1], "a"]], { read: 1 });
  assert.deepEqual(racing.shown(), ["a", "b"], "the draw of a dropped read showed");
  // The pick after it plans its own.
  await racing.wait_late();
  assert.equal(racing.read_rows(5, 2).length, 3);
});

test("a late read never gives a label that showed to another target", async () => {
  const run = await link_session();
  await run.rapid_pick("a", run.ids()[0]);
  const three = run.add("https://three.test/", 400);
  run.chrome.page_root.children.splice(0, 1);
  await run.wait_late();
  const added = run.id_at(1, three)!;
  await run.draw_again([[added, "a"], [run.ids()[1], "b"]], { read: 1 });
  assert.deepEqual(run.shown(), ["a", "b"]);
  run.chrome.clock.now += SEEN_MS;
  run.chrome.press("a");
  assert.equal((await run.pick(5, added))?.error, "No such hint", "the extension moved a label the user knew to a new target");
  await run.wait_late();
});

test("no late read runs after a pick that ends the session or in a session that is not rapid", async () => {
  const run = await link_session({ more: { filter: "links" } });
  run.chrome.press("a");
  assert.equal((await run.pick(5, run.ids()[0]))?.ok, true);
  run.add("https://three.test/", 400);
  await run.wait_late();
  assert.deepEqual(run.read_rows(5, 1), []);
});

test("with an extension that takes no second read there is no reload, no late read, no read number and no reload in the key line", async () => {
  const run = await link_session({ state: { hint_mode_keys: [] } });
  await run.draw_again([...run.labels], { key_line: 1, reload: 1 });
  const line = () => run.page_layers()[0]!.shadow!.descendants().find((node) => node.className === "desertfox-hint-keys")!.textContent;
  assert.equal(line(), "/: type text \u00b7 Tab: turn labels");
  assert.equal((await run.ask(1) as { value?: string }).value, "none");
  await run.rapid_pick("a", run.ids()[0]);
  run.add("https://three.test/", 400);
  await run.wait_late();
  assert.deepEqual(run.read_rows(5, 1), []);
});

test("the key line offers the reload where the extension says r is free and the session reads again", async () => {
  const run = await link_session();
  const line = () => run.page_layers()[0]!.shadow!.descendants().find((node) => node.className === "desertfox-hint-keys")!.textContent;
  await run.draw_again([...run.labels], { key_line: 1, reload: 1 });
  assert.equal(line(), "/: type text \u00b7 Tab: turn labels \u00b7 r: reload");
  await run.draw_again([...run.labels], { key_line: 1 });
  assert.equal(line(), "/: type text \u00b7 Tab: turn labels");
  await run.draw_again([...run.labels], { key_line: 1, reload: 2 });
  assert.equal(line(), "/: type text \u00b7 Tab: turn labels");
});

test("each r allows one reload, and only within 2 s", async () => {
  const run = await link_session();
  const value = async (read: number) => plain(await run.reload(5, read)).value as string;
  run.chrome.press("r");
  assert.equal(await value(1), "sent");
  run.chrome.clock.now += 5000;
  assert.equal(await value(2), "none", "a second reload ran on the same r");
  run.chrome.press("r");
  run.chrome.clock.now += 2001;
  assert.equal(await value(2), "none", "a reload ran on an old r");
  run.chrome.press("r");
  run.chrome.press("r");
  assert.equal(await value(2), "sent");
  run.chrome.clock.now += RELOAD_GAP_MS;
  assert.equal(await value(3), "sent");
  run.chrome.clock.now += RELOAD_GAP_MS;
  assert.equal(await value(4), "none");
});

test("the draw of a read shows only within 2 s of the read", async () => {
  const run = await link_session();
  const [first, second] = run.ids();
  await run.ask(1);
  run.chrome.clock.now += 2001;
  await run.draw_again([[first, "b"], [second, "a"]], { read: 1 });
  run.chrome.clock.now += SEEN_MS;
  run.chrome.press("a");
  assert.equal("read" in run.pushes("chrome_hints.key").at(-1)!, false, "labels changed long after the r");
  assert.equal((await run.pick(5, first))?.ok, true);
});

test("an r inside a label, and one that a label starts with, is no reload", async () => {
  for (const [rows, keys] of [[["ar", "s"], ["a", "r"]], [["as", "s"], ["a", "r"]], [["rs", "s"], ["r"]]] as const) {
    const run = start_on("about:preferences", (root) => root.append(link("https://one.test/", 20, 20), link("https://two.test/", 200, 20)), {}, RELOAD_STATE);
    run.hint_key();
    await run.collect(5, "background", undefined, { filter: "links", rapid: 1 });
    await run.draw(5, run.rows(5).map(([id], index) => [id!, rows[index]!]));
    for (const key of keys) run.chrome.press(key);
    assert.equal(plain(await run.reload(5, 1)).value, "none", `${rows[0]} and ${keys.join("")}`);
    if (rows[0] !== "as") continue;
    run.chrome.press("Backspace");
    run.chrome.press("r");
    assert.equal(plain(await run.reload(5, 1)).value, "sent", "r after Backspace took the label back");
  }
  const typed = start_on("about:preferences", (root) => root.append(Object.assign(link("https://one.test/", 20, 20), { innerText: "One" })), {}, RELOAD_STATE);
  await labelled_session(typed, 5, "background", { filter: "links", rapid: 1 });
  typed.chrome.press("/");
  typed.chrome.press("r");
  assert.equal(plain(await typed.reload(5, 1)).value, "none", "an r typed before the draw of text mode counted");
  for (const key of ["o", "Backspace", "r"]) typed.chrome.press(key);
  assert.equal(plain(await typed.reload(5, 1)).value, "none", "an r typed as text after Backspace counted");
});

test("after a rapid pick in text mode r reads again", async () => {
  const run = start_on("about:preferences", (root) => root.append(Object.assign(link("https://one.test/", 20, 20), { innerText: "One" }), Object.assign(link("https://two.test/", 200, 20), { innerText: "Two" })), {}, RELOAD_STATE);
  const { labels } = await labelled_session(run, 5, "background", { filter: "links", rapid: 1 });
  const [first] = [...labels.keys()];
  run.chrome.clock.now += SEEN_MS;
  for (const key of ["/", "o", "n"]) run.chrome.press(key);
  assert.equal((await run.pick(5, first!))?.ok, true);
  await run.draw(5, [...labels], 2);
  run.chrome.press("r");
  assert.equal(plain(await run.reload(5, 1)).value, "sent");
});

test("r takes the late read's timer away, so the read r asked for shows", async () => {
  const run = await link_session();
  run.chrome.clock.now += SEEN_MS;
  run.chrome.press("a");
  // The r comes before the pick reaches the module.
  run.chrome.press("r");
  await run.pick(5, run.ids()[0]);
  const three = run.add("https://three.test/", 400);
  assert.equal(plain(await run.reload(5, 1)).value, "sent");
  run.add("https://four.test/", 600);
  await run.wait_late();
  assert.deepEqual(run.read_rows(5, 2), [], "the late read replaced the read r asked for");
  await run.draw_again([[run.ids()[0], "s"], [run.ids()[1], "d"], [run.id_at(1, three)!, "f"]], { read: 1 });
  assert.deepEqual(run.shown(), ["s", "d", "f"]);
});

test("a late read gives no target a label that starts one that showed, also two reads before, and a longer label may take the place of a split one", async () => {
  const run = await link_session();
  const [first, second] = run.ids();
  await run.ask(1);
  await run.draw_again([[first, "aa"], [second, "as"]], { read: 1 });
  const late = async (label: string, id: number, href: string, left: number, read: number) => {
    run.chrome.clock.now += SEEN_MS;
    for (const key of label) run.chrome.press(key);
    await run.pick(5, id);
    const node = run.add(href, left);
    await run.wait_late();
    return run.id_at(read, node)!;
  };
  const three = await late("aa", first, "https://three.test/", 400, 2);
  for (const rows of [[[first, "a"], [second, "s"], [three, "d"]], [[second, "s"], [three, "a"]]] as [number, string][][]) {
    await run.draw_again(rows, { read: 2 });
    assert.deepEqual(run.shown(), ["aa", "as"]);
  }
  await run.draw_again([[three, "d"]], { read: 2 });
  assert.deepEqual(run.shown(), ["d"]);
  const four = await late("d", three, "https://four.test/", 600, 3);
  await run.draw_again([[four, "a"], [three, "d"]], { read: 3 });
  assert.deepEqual(run.shown(), ["d"], "a label that starts one that showed two reads before was drawn");
  await run.draw_again([[three, "ds"], [four, "da"]], { read: 3 });
  assert.deepEqual(run.shown(), ["ds", "da"]);
});

test("a late read puts no new wait on the keys, and a label of ten letters fits", async () => {
  const run = await link_session();
  await run.rapid_pick("a", run.ids()[0]);
  const three = run.add("https://three.test/", 400);
  run.chrome.clock.now += SEEN_MS - 250;
  await run.wait_late();
  const added = run.id_at(1, three)!;
  await run.draw_again([[run.ids()[0], "a"], [run.ids()[1], "b"], [added, "abcdefghij"]], { read: 1 });
  assert.deepEqual(run.shown(), ["a", "b"], "a label that another one starts showed");
  await run.draw_again([[run.ids()[0], "a"], [run.ids()[1], "b"], [added, "sbcdefghij"]], { read: 1 });
  assert.deepEqual(run.shown(), ["a", "b", "sbcdefghij"]);
  run.chrome.press("b");
  assert.equal((await run.pick(5, run.ids()[1]))?.ok, true, "a label that stayed did not pick at once");
});

test("a read with no text sends an empty text part, and the start's does not", async () => {
  const run = await link_session();
  assert.deepEqual(run.pushes("chrome_hints.texts"), []);
  await run.ask(1);
  assert.deepEqual(run.pushes("chrome_hints.texts"), [{ session: 5, part: 0, parts: 1, texts: "[]", read: 1 }]);
});

test("a window that left the front, the pref off and a window the module may not act in read nothing", async () => {
  const back = await link_session();
  back.chrome.press("r");
  (back.firefox.Services.focus as { activeWindow: unknown }).activeWindow = {};
  assert.equal((await back.reload(5, 1))?.ok, false);
  const off = await link_session();
  off.chrome.press("r");
  off.firefox.set_pref(false);
  await off.reload(5, 1);
  assert.deepEqual(off.read_rows(5, 1), []);
  assert.deepEqual(back.read_rows(5, 1), []);
  const barred = await link_session();
  barred.chrome.press("r");
  barred.firefox.write_state({ v: 1, enabled: false, keys: [], tabs: {} });
  await barred.reload(5, 1);
  assert.deepEqual(barred.read_rows(5, 1), []);
});

test("an item list session and both passes of a grab never read again", async () => {
  const none = async (run: ReturnType<typeof start_on>, session: number, what: string) => {
    run.chrome.press("r");
    assert.equal(plain(await run.reload(session, 1)).value, "none", what);
    assert.deepEqual(run.read_rows(session, 1), [], what);
  };
  const [long, nav] = [el("table", 0, 100, { box: box(0, 100, 900, 400) }), el("nav", 950, 40, { box: box(950, 40, 200, 300) })];
  const items = start_on("about:config", (root) => root.append(long, nav), {}, RELOAD_STATE);
  item_feature(items, [long, nav]);
  await labelled_session(items, 5, "item", { filter: "lists" });
  await none(items, 5, "an item list");

  const { list } = reorder_list();
  const source = start_on("about:preferences", (root) => root.append(list), {}, RELOAD_STATE);
  await labelled_session(source, 5, "grab", { filter: "draggable" });
  await none(source, 5, "the source pass");

  const other = reorder_list();
  const target = start_on("about:preferences", (root) => root.append(other.list), {}, RELOAD_STATE);
  await grab_target(target, await grab_source(target, other.handles[0]!));
  await none(target, 6, "the target pass");
});
