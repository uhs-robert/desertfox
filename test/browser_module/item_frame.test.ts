// Item mode's frame script on a restricted host (browser_module/sources/item_frame.js), run with the content hints frame script in one shared global, as Firefox runs a tab's frame scripts.
// It drives the rules the frame script keeps for a hostile page: the page rule is the content hints script's, chrome gets ids, boxes and checked web addresses only, a press that is no plain link waits for `confirmed: true`, and the element is checked again before it runs.
import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { Node } from "./chrome_dom.ts";
import { create_firefox } from "./fake_firefox.ts";
import { source_of } from "./fake_firefox.ts";

const PREFIX = "desertfox-browser-module:item-";
const HINTS_PREFIX = "desertfox-browser-module:content-hints-";
const RESTRICTED_PREF = "extensions.webextensions.restrictedDomains";
const HOSTS = "addons.mozilla.org,support.mozilla.org,accounts.firefox.com";

type Box = { left: number; top: number; width: number; height: number };
const rect_of = (box: Box) => ({ ...box, right: box.left + box.width, bottom: box.top + box.height });
// An element of the page whose box answers as a DOMRect does.
function el(local_name: string, box: Box, props: Record<string, unknown> = {}, attrs: Record<string, string> = {}) {
  const node = Object.assign(new Node(local_name, { box }), { scrolled: [] as string[], focused: 0 }, props);
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
  return Object.assign(node, {
    getBoundingClientRect: () => rect_of(node.box),
    scrollIntoView: (options: { block: string }) => void node.scrolled.push(options.block),
    focus: () => void node.focused++,
  });
}
const link = (href: string, box: Box) => el("a", box, { href, pathname: new URL(href).pathname }, { href });

type Options = { host?: string; rows?: number; password?: boolean };

// A search results page of addons.mozilla.org: `ul.AddonsCard-list` with rows 100 px apart, each with its add-on link and a button, and an ARIA listbox of two options.
function amo_page({ host = "addons.mozilla.org", rows = 5, password = false }: Options = {}) {
  const root = new Node("html");
  const list = el("ul", { left: 0, top: 50, width: 800, height: 100 * rows });
  const items = [...Array(rows).keys()].map((index) => {
    const item = el("li", { left: 0, top: 50 + 100 * index, width: 800, height: 90 });
    const main = link(`https://${host}/en-US/firefox/addon/a${index}/`, { left: 10, top: 60 + 100 * index, width: 200, height: 20 });
    const rate = el("button", { left: 300, top: 60 + 100 * index, width: 80, height: 20 });
    const toggle = el("button", { left: 400, top: 60 + 100 * index, width: 40, height: 20 }, {}, { role: "switch" });
    item.append(main, rate, toggle);
    item.query["a.SearchResult-link"] = [main];
    item.query["[role=switch], [role=checkbox], [aria-pressed], input[type=checkbox]"] = [toggle];
    return { item, main, rate, toggle };
  });
  list.append(...items.map(({ item }) => item));
  list.query[":scope > li"] = items.map(({ item }) => item);
  const listbox = el("div", { left: 900, top: 50, width: 200, height: 60 }, {}, { role: "listbox" });
  const options = [0, 1].map((index) => el("div", { left: 900, top: 50 + 30 * index, width: 200, height: 30 }, {}, { role: "option" }));
  listbox.append(...options);
  listbox.query["[role=option]"] = options;
  const hidden = el("div", { left: 0, top: 0, width: 10, height: 10 }, { visible: false }, { role: "listbox" });
  root.append(list, listbox, hidden);
  if (password) root.append(el("input", { left: 0, top: 0, width: 100, height: 20 }, { type: "password" }));
  const holder = Object.assign(new Node("#root"), { nodeType: 9 });
  holder.append(root);
  const by_selector: Record<string, Node[]> = { "ul.AddonsCard-list": [list], "[role=listbox]": [listbox, hidden] };
  const document: Record<string, unknown> = {
    documentElement: root,
    visibilityState: "visible",
    activeElement: null,
    nodePrincipal: { isContentPrincipal: true, isSystemPrincipal: false, addonId: "", asciiHost: host, schemeIs: (scheme: string) => scheme === "https" },
    querySelectorAll: (selector: string) => by_selector[selector] ?? holder.querySelectorAll(selector),
  };
  const frames = new Map<number, () => void>();
  let next_frame = 0;
  const observers: (() => void)[] = [];
  const observed: Record<string, unknown>[] = [];
  const content: Record<string, unknown> = {
    document,
    location: { href: `https://${host}/en-US/firefox/search/?q=tab` },
    devicePixelRatio: 1,
    innerWidth: 1200,
    innerHeight: 600,
    windowGlobalChild: { innerWindowId: 10 },
    requestAnimationFrame: (run: () => void) => (frames.set(++next_frame, run), next_frame),
    cancelAnimationFrame: (id: number) => void frames.delete(id),
    MutationObserver: class {
      callback: () => void;
      constructor(callback: () => void) {
        this.callback = callback;
      }
      observe(_node: unknown, options: Record<string, unknown>) {
        observers.push(this.callback);
        observed.push(options);
      }
      disconnect() {
        observers.splice(observers.indexOf(this.callback), 1);
      }
    },
  };
  document.defaultView = content;
  const own = (node: Node) => {
    node.ownerDocument = document as never;
    node.children.forEach(own);
  };
  own(root);
  const paint = () => [...frames.keys()].forEach((id) => (frames.get(id)?.(), frames.delete(id)));
  return { content, document, root, list, items, listbox, options, hidden, paint, observers, observed };
}

// Both frame scripts of a tab in one global, from the data: URLs the core loads. Each message to them runs at once.
function tab(options: Options = {}, { remote_type = "privilegedmozilla" } = {}) {
  const firefox = create_firefox({ extra_files: Object.fromEntries(["desertfox-content-hints.js", "desertfox-item.js"].map((name) => [name, source_of(name)])) });
  firefox.set_named_pref(RESTRICTED_PREF, HOSTS);
  firefox.start_extension();
  firefox.make_window().load();
  const page = amo_page(options);
  const listeners = new Map<string, ((message: { data: unknown }) => void)[]>();
  const events = new Map<string, Set<(event: unknown) => void>>();
  const sent: { name: string; data: Record<string, unknown> }[] = [];
  const context = vm.createContext({
    TextEncoder,
    TextDecoder,
    docShell: { messageManager: {} },
    content: page.content,
    Services: { prefs: firefox.Services.prefs, appinfo: { remoteType: remote_type } },
    Components: { interfaces: {} },
    ChromeUtils: { importESModule: () => ({ setTimeout: () => 0, clearTimeout: () => undefined }) },
    addMessageListener: (name: string, listener: (message: { data: unknown }) => void) => listeners.set(name, [...(listeners.get(name) ?? []), listener]),
    addEventListener: (type: string, listener: (event: unknown) => void) => events.set(type, (events.get(type) ?? new Set()).add(listener)),
    removeEventListener: (type: string, listener: (event: unknown) => void) => void events.get(type)?.delete(listener),
    sendAsyncMessage: (name: string, data: Record<string, unknown>) => void sent.push({ name, data: structuredClone(data) }),
  });
  for (const prefix of [HINTS_PREFIX, PREFIX]) {
    const url = firefox.frame_scripts.find((each) => decodeURIComponent(each).includes(`"${prefix}"`));
    assert.ok(url, `no frame script for ${prefix}`);
    vm.runInContext(decodeURIComponent(url.slice(url.indexOf(",") + 1)), context);
  }
  let req = 0;
  // Asks the item frame script and gives back its answer to that request.
  const ask = (name: string, data: Record<string, unknown> = {}) => {
    const id = ++req;
    (listeners.get(PREFIX + name) ?? []).forEach((listener) => listener({ data: { req: id, inner: 10, ...data } }));
    return sent.find((message) => message.data.req === id)?.data;
  };
  const fire = (type: string, event: Record<string, unknown> = {}) => [...(events.get(type) ?? [])].forEach((listener) => listener({ type, target: page.document, ...event }));
  const gone = () => sent.filter((message) => message.name === `${PREFIX}gone`);
  // `I`, then the pick of the add-on list.
  const begin = () => {
    const listed = ask("lists")!;
    const rows = listed.rows as number[][];
    const state = ask("begin", { session: 7, list: rows[0]![0] });
    return { listed, state };
  };
  const op = (name: string, count = 1) => ask("op", { session: 7, op: name, count })!;
  const listening = () => [...events.values()].reduce((sum, set) => sum + set.size, 0);
  return { firefox, page, ask, op, begin, fire, gone, sent, listening, set_pref: firefox.set_pref };
}

test("the lists pass finds the AMO list and the ARIA list that show, and sends ids and boxes only", () => {
  const run = tab();
  const listed = run.ask("lists")!;
  assert.equal(listed.dpr, 1);
  assert.deepEqual((listed.rows as number[][]).map((row) => row.slice(1)), [
    [0, 50, 800, 500],
    [900, 50, 200, 60],
  ]);
  assert.ok((listed.rows as number[][]).every((row) => row.length === 5 && row.every(Number.isFinite)));
  assert.doesNotMatch(JSON.stringify(listed), /http|mozilla|addon/, "a page string left the frame script");
});

test("the lists pass answers not_here off the restricted list, on an account host and in a process that is no web process, and login_form beside a password", () => {
  assert.equal(tab({ host: "example.com" }).ask("lists")!.error, "not_here");
  assert.equal(tab({ host: "accounts.firefox.com" }).ask("lists")!.error, "not_here");
  assert.equal(tab({}, { remote_type: "privilegedabout" }).ask("lists")!.error, "not_here");
  assert.equal(tab({ password: true }).ask("lists")!.error, "login_form");
  const stale = tab();
  assert.equal(stale.ask("lists", { inner: 11 })!.error, "changed", "a request for another document read the page");
  const off = tab();
  off.set_pref(false);
  assert.equal(off.ask("lists")!.error, "changed", "the module off still read the page");
});

test("begin starts on the first row in view, j and k step with the web's step_from, and a count steps that far", () => {
  const run = tab();
  const { state } = run.begin();
  assert.deepEqual(state!.cursor, [0, 50, 800, 90]);
  assert.deepEqual(run.op("down").cursor, [0, 150, 800, 90]);
  assert.deepEqual(run.op("down", 3).cursor, [0, 450, 800, 90]);
  assert.deepEqual(run.op("down").cursor, [0, 450, 800, 90], "a step past the last row moved");
  assert.deepEqual(run.op("first").cursor, [0, 50, 800, 90]);
  assert.deepEqual(run.op("last").cursor, [0, 450, 800, 90]);
  assert.deepEqual(new Set(run.page.items[4]!.item.scrolled), new Set(["nearest"]));
  run.op("align_top");
  assert.equal(run.page.items[4]!.item.scrolled.at(-1), "start");
});

test("a pick names a list of the last lists pass on the same document only, once", () => {
  const run = tab();
  assert.equal(run.ask("begin", { session: 7, list: (run.ask("lists")!.rows as number[][])[0]![0]! + 999 })!.error, "changed");
  assert.equal(run.ask("begin", { session: 7, list: (run.ask("lists")!.rows as number[][])[0]![0] })!.cursor !== undefined, true);
  const rows = run.ask("lists")!.rows as number[][];
  const again = tab();
  const ids = again.ask("lists")!.rows as number[][];
  (again.page.content.location as { href: string }).href = "https://addons.mozilla.org/en-US/firefox/other/";
  assert.equal(again.ask("begin", { session: 7, list: ids[0]![0] })!.error, "changed", "a list of the page before an in-page route change started");
  assert.equal(run.ask("begin", { session: 7, list: rows[1]![0] })!.cursor !== undefined, true, "the ARIA list did not start");
});

test("in a range the selected boxes are the rows from the anchor to the cursor, at most 200, and other_end swaps the two", () => {
  const run = tab();
  run.begin();
  run.op("visual");
  const ranged = run.op("down", 2);
  assert.deepEqual(ranged.selected, [
    [0, 50, 800, 90],
    [0, 150, 800, 90],
    [0, 250, 800, 90],
  ]);
  assert.deepEqual(run.op("other_end").cursor, [0, 50, 800, 90]);
  assert.deepEqual(run.op("end_visual").selected, []);
});

test("other_end after the page took the anchor away keeps the cursor and leaves a range of its row", () => {
  const run = tab();
  run.begin();
  run.op("visual");
  run.op("down", 2);
  run.page.items[0]!.item.remove();
  run.page.list.query[":scope > li"] = run.page.items.slice(1).map(({ item }) => item);
  const swapped = run.op("other_end");
  assert.deepEqual([swapped.cursor, swapped.selected], [[0, 250, 800, 90], [[0, 250, 800, 90]]]);
  assert.deepEqual(run.op("up").cursor, [0, 150, 800, 90], "the mode did not go on");
});

test("Enter on a row clicks its plain link at once, and the frame script sends no address of it", () => {
  const run = tab();
  run.begin();
  const opened = run.op("open");
  assert.equal(opened.act, "done");
  assert.equal(run.page.items[0]!.main.clicks, 1);
  assert.doesNotMatch(JSON.stringify(opened), /http/);
});

test("a button the focus is on and a toggle only mark: the frame script keeps them and runs one only with confirmed: true", () => {
  const run = tab();
  run.begin();
  const { rate, toggle } = run.page.items[0]!;
  (run.page.document as { activeElement: unknown }).activeElement = rate;
  const marked = run.op("open");
  assert.deepEqual([marked.act, marked.box], ["marked", [300, 60, 80, 20]]);
  assert.equal(rate.clicks, 0);
  assert.equal(run.ask("confirm", { session: 7, pending: marked.pending, confirmed: false })!.error, "needs_enter");
  assert.equal(run.ask("confirm", { session: 7, pending: marked.pending })!.error, "needs_enter");
  assert.equal(run.ask("confirm", { session: 8, pending: marked.pending, confirmed: true })!.error, "gone", "another session confirmed");
  assert.equal(rate.clicks, 0);
  assert.deepEqual(run.ask("confirm", { session: 7, pending: marked.pending, confirmed: true }), { req: 7, inner: 10, ok: true });
  assert.equal(rate.clicks, 1);
  assert.equal(run.ask("confirm", { session: 7, pending: marked.pending, confirmed: true })!.error, "gone", "one Enter clicked twice");
  (run.page.document as { activeElement: unknown }).activeElement = null;
  const switched = run.op("toggle");
  assert.equal(switched.act, "marked");
  assert.equal(run.ask("confirm", { session: 7, pending: switched.pending, confirmed: true })!.ok, true);
  assert.equal(toggle.clicks, 1);
});

test("a marked press is checked again at the Enter: one that moved, changed, left the page, or a key in between runs nothing", () => {
  const case_of = (change: (run: ReturnType<typeof tab>, toggle: Node) => void) => {
    const run = tab();
    run.begin();
    const { pending } = run.op("toggle");
    const toggle = run.page.items[0]!.toggle;
    change(run, toggle);
    return [run.ask("confirm", { session: 7, pending, confirmed: true })!.error, toggle.clicks];
  };
  assert.deepEqual(case_of((_run, toggle) => void (toggle.box = { ...toggle.box, top: toggle.box.top + 3 })), ["moved", 0]);
  assert.deepEqual(case_of((_run, toggle) => toggle.setAttribute("role", "checkbox")), ["changed", 0]);
  assert.deepEqual(case_of((_run, toggle) => toggle.remove()), ["gone", 0]);
  assert.deepEqual(case_of((run) => void run.op("down")), ["gone", 0]);
  assert.deepEqual(case_of((run) => run.ask("drop", { session: 7, pending: 1 })), ["gone", 0]);
  assert.deepEqual(case_of((run) => void ((run.page.content.windowGlobalChild as { innerWindowId: number }).innerWindowId = 11)), ["gone", 0]);
  assert.deepEqual(case_of((run) => void ((run.page.content.location as { href: string }).href += "#top")), ["gone", 0]);
});

test("an address change inside the page keeps the mode, its keys and its scroll reports, and a new document ends it", () => {
  const run = tab();
  run.begin();
  (run.page.content.location as { href: string }).href = "https://addons.mozilla.org/en-US/firefox/search/?q=tab&page=2#top";
  assert.deepEqual(run.op("down").cursor, [0, 150, 800, 90]);
  run.fire("scroll");
  run.page.paint();
  assert.equal(run.gone().length, 0);
  assert.equal(run.sent.filter((message) => message.name === `${PREFIX}moved`).length, 1);
  const marked = run.op("toggle");
  assert.equal(run.ask("confirm", { session: 7, pending: marked.pending, confirmed: true })!.ok, true, "a press marked after the change did not run");
  (run.page.content.windowGlobalChild as { innerWindowId: number }).innerWindowId = 11;
  assert.equal(run.op("down").error, "gone");
  run.fire("scroll");
  run.page.paint();
  assert.equal(run.gone().length, 1);
});

test("the links of a range are the rows' web addresses, from the anchor to the cursor", () => {
  const run = tab();
  run.begin();
  run.op("visual");
  run.op("down", 2);
  assert.deepEqual(run.op("links").links, [0, 1, 2].map((index) => `https://addons.mozilla.org/en-US/firefox/addon/a${index}/`));
  run.op("end_visual");
  assert.deepEqual(run.op("links").links, ["https://addons.mozilla.org/en-US/firefox/addon/a2/"]);
});

test("the links of a long range stop at the cap, so the reply with its 200 selected boxes of fractional boxes stays under chrome's 64 KB", () => {
  const run = tab({ rows: 300 });
  const long = "x".repeat(400);
  run.page.items.forEach(({ item, main }, index) => {
    Object.assign(main, { href: `https://addons.mozilla.org/${long}/${index}` });
    item.box = { left: 0.123456789012345, top: 50 + 100 * index + 0.123456789012345, width: 800.123456789012345, height: 90.123456789012345 };
  });
  run.begin();
  run.op("visual");
  run.op("last");
  const reply = run.op("links");
  const links = reply.links as string[];
  assert.equal((reply.selected as unknown[]).length, 200);
  assert.ok(links.length > 50 && links.length < 300, `${links.length} links`);
  assert.ok(new TextEncoder().encode(JSON.stringify(reply)).length < 65536, "the reply passed chrome's limit");
});

test("the page going away, the list leaving it and a text field taking the focus say gone and leave no listener; a scroll reports the view once a frame", () => {
  const ends: [string, (run: ReturnType<typeof tab>) => void][] = [
    ["pagehide", (run) => run.fire("pagehide")],
    ["hidden", (run) => ((run.page.document.visibilityState = "hidden"), run.fire("visibilitychange"))],
    ["field", (run) => run.fire("focusin", { target: el("input", { left: 0, top: 0, width: 10, height: 10 }, { type: "search" }) })],
    ["list gone", (run) => (run.page.list.remove(), run.fire("scroll"), run.page.paint())],
    ["list hidden", (run) => ((run.page.list.visible = false), run.page.observers.forEach((heard) => heard()), run.page.paint())],
  ];
  for (const [name, end] of ends) {
    const run = tab();
    const before = run.listening();
    run.begin();
    end(run);
    assert.equal(run.gone().length, 1, name);
    assert.equal(run.listening(), before, `${name} left a listener`);
    assert.equal(run.op("down").error, "gone", `${name} kept the mode`);
  }
  const run = tab();
  run.begin();
  assert.equal(JSON.stringify(run.page.observed), JSON.stringify([{ childList: true, subtree: true, attributes: true, attributeFilter: ["class", "hidden", "style"] }]), "a list hidden in place is not heard");
  run.fire("pagehide", { target: {} });
  assert.equal(run.gone().length, 0, "a frame's own document going away ended the mode");
  run.fire("scroll");
  run.fire("scroll");
  run.page.paint();
  assert.equal(run.sent.filter((message) => message.name === `${PREFIX}moved`).length, 1);
  run.ask("end", { session: 7 });
  assert.equal(run.op("down").error, "gone");
});

test("every op checks the page rule again, so a pref change or a password field ends what the mode may read", () => {
  const run = tab();
  run.begin();
  run.firefox.set_named_pref(RESTRICTED_PREF, "support.mozilla.org");
  assert.equal(run.op("down").error, "gone");
  const login = tab();
  login.begin();
  login.page.root.append(el("input", { left: 0, top: 0, width: 10, height: 10 }, { type: "password", ownerDocument: login.page.document }));
  assert.equal(login.op("open").error, "gone");
  assert.equal(login.page.items[0]!.main.clicks, 0);
});
