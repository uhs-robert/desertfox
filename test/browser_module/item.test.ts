// Item mode on about: pages (browser_module/desertfox-item.js): the row table, the key tables and their claim, the moves, the presses it lends to chrome hints, the box it draws in chrome, and every way out.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";
import { BROWSER_MODULE_PROTOCOL_VERSION, has_hello_feature, ITEM_KEY_MODES, ITEM_KEY_OPS, MAX_KEY_ROWS, validate_module_hello } from "../../src/shared/browser_module_protocol.ts";
import type { ItemKeys } from "../../src/shared/browser_module_protocol.ts";
import { BROWSER_MODULE_FROM_MODULE_STORAGE_KEY } from "../../src/shared/config/storage_keys.ts";
import { step_from } from "../../src/content/item/pick.ts";
import { Node } from "./chrome_dom.ts";
import { create_firefox, key_event, source_of } from "./fake_firefox.ts";

const FILE = "desertfox-item.js";
const VISUAL_FILE = "desertfox-visual.js";

type Core = {
  run_command(id: string, args: Record<string, unknown>, context: Record<string, unknown>): boolean;
  shut_down(): void;
  mode_owner(win: unknown): string | undefined;
  enter_mode(win: unknown, owner: string, leave: () => void): boolean;
  keys_held_by(win: unknown): unknown;
  share_hint_drawing(drawing: unknown): void;
  share_page_hints(entry: unknown): void;
  item_lists(): { lists(doc: unknown): unknown[] } | undefined;
};

const TABLE: ItemKeys = {
  item: [
    { keys: ["j"], op: "down" },
    { keys: ["k"], op: "up" },
    { keys: ["G"], op: "last" },
    { keys: ["g", "g"], op: "first" },
    { keys: ["}"], op: "next_section" },
    { keys: ["{"], op: "prev_section" },
    { keys: ["z", "t"], op: "align_top" },
    { keys: ["<Enter>"], op: "open" },
    { keys: ["<C-Enter>"], op: "open_background" },
    { keys: ["<Space>"], op: "toggle" },
    { keys: ["<Tab>"], op: "focus_next" },
    { keys: ["v"], op: "visual" },
    { keys: ["<C-[>"], op: "escape" },
    { keys: ["x"], op: "none" },
  ],
  item_visual: [
    { keys: ["j"], op: "down" },
    { keys: ["k"], op: "up" },
    { keys: ["o"], op: "other_end" },
    { keys: ["v"], op: "end_visual" },
    { keys: ["<Space>"], op: "toggle_range" },
  ],
};

const rect_of = (box: { left: number; top: number; width: number; height: number }) => ({ ...box, right: box.left + box.width, bottom: box.top + box.height });

// An about: page in this process with one list: `rows` rows 40 px apart, every other one with a toggle, and sections of two rows when `sections` is set. The list's own rows answer `:scope > tr`.
function page(url = "about:config", { rows = 6, sections = false, principal = true } = {}) {
  // about:addons groups its cards in sections, and about:config has none.
  const [list_tag, row_tag] = sections ? ["addon-list", "addon-card"] : ["table", "tr"];
  const listeners = new Map<string, Set<(event?: unknown) => void>>();
  const observers: { callback: () => void; live: boolean }[] = [];
  const resizers: { callback: () => void; live: boolean }[] = [];
  const view = {
    innerWidth: 800,
    innerHeight: 200,
    addEventListener: (type: string, fn: () => void) => void listeners.set(type, (listeners.get(type) ?? new Set()).add(fn)),
    removeEventListener: (type: string, fn: () => void) => void listeners.get(type)?.delete(fn),
    MutationObserver: class {
      record: { callback: () => void; live: boolean };
      constructor(callback: () => void) {
        this.record = { callback, live: true };
        observers.push(this.record);
      }
      observe() {}
      disconnect() {
        this.record.live = false;
      }
    },
    browsingContext: undefined as unknown,
  };
  const holder = Object.assign(new Node("#root"), { nodeType: 9 });
  const html = new Node("html");
  holder.append(html);
  const document: Record<string, unknown> = { documentURI: url, nodePrincipal: { isSystemPrincipal: principal }, defaultView: view, activeElement: null, documentElement: html, querySelectorAll: (selector: string) => holder.querySelectorAll(selector) };
  const list = new Node(list_tag, { id: sections ? "" : "prefs" });
  html.append(list);
  const scrolled: string[] = [];
  const made: Node[] = [];
  const groups: Node[] = [];
  for (let index = 0; index < rows; index++) {
    const row = Object.assign(new Node(row_tag, { box: { left: 0, top: 10 + 40 * index, width: 600, height: 30 }, text: `row ${index}` }), { getBoundingClientRect: () => rect_of(row.box), scrollIntoView: (options: { block: string }) => void scrolled.push(`${index}:${options.block}`) });
    const cell = new Node("td", { className: "cell-edit" });
    const edit = Object.assign(new Node("button", { className: index % 2 === 0 ? "button-toggle" : "button-edit", tabIndex: 0 }), { focus: () => void (document.activeElement = edit) });
    cell.append(edit);
    row.append(cell);
    made.push(row);
    if (sections) {
      if (index % 2 === 0) groups.push(new Node("section"));
      groups.at(-1)!.append(row);
    } else list.append(row);
  }
  list.append(...groups);
  const own = (node: Node) => {
    node.ownerDocument = document as never;
    node.children.forEach(own);
  };
  own(html);
  if (!sections) Object.assign(list, { querySelectorAll: (selector: string) => (selector === ":scope > tr" ? list.children.filter((child) => child.localName === "tr") : Node.prototype.querySelectorAll.call(list, selector)) });
  const fire = (type: string) => [...(listeners.get(type) ?? [])].forEach((fn) => fn());
  const count = () => [...listeners.values()].reduce((sum, set) => sum + set.size, 0);
  const mutate = () => observers.filter((record) => record.live).forEach((record) => record.callback());
  const live_observers = () => observers.filter((record) => record.live).length;
  const resize_observer = class {
    record: { callback: () => void; live: boolean };
    constructor(callback: () => void) {
      this.record = { callback, live: true };
      resizers.push(this.record);
    }
    observe() {}
    disconnect() {
      this.record.live = false;
    }
  };
  // `resize` fires every callback ever made, live or not, so a test sees that a disconnected one draws nothing.
  const resize = () => resizers.forEach((record) => record.callback());
  const live_resizers = () => resizers.filter((record) => record.live).length;
  return { document, view, html, list, rows: made, scrolled, fire, listener_count: count, mutate, live_observers, resize_observer, resize, live_resizers };
}

function world({ url = "about:config", rows = 6, sections = false, principal = true, files = [] as string[], drawing = true, press = true, table = TABLE as ItemKeys | undefined, links = {} as Record<number, string>, lend = { open_link: true, grants: false as boolean | undefined } } = {}) {
  const firefox = create_firefox({ extra_files: Object.fromEntries([FILE, ...files].map((name) => [name, source_of(name)])) });
  firefox.start_extension();
  const window = firefox.make_window();
  const a = window.add_tab();
  const b = window.add_tab();
  window.load();
  // The extension writes the state after the module's hello, so the features hear it.
  firefox.write_state({ v: BROWSER_MODULE_PROTOCOL_VERSION, enabled: true, keys: [{ key: "J", id: "tab.next", args: {} }], tabs: {}, ...(table && { item_keys: table }) });
  window.select(a.tab);
  const core = firefox.Services.desertfox_browser_module as Core;
  const shown = page(url, { rows, sections, principal });
  Object.assign(a.browser, { currentURI: { scheme: "about" }, isRemoteBrowser: false, contentDocument: shown.document, contentWindow: { document: shown.document }, getBoundingClientRect: () => ({ left: 0, top: 80, right: 800, bottom: 680, width: 800, height: 600 }) });
  shown.view.browsingContext = { isContent: true, top: { embedderElement: a.browser } };
  const key_window = vm.runInContext("this", (window.win as { context: vm.Context }).context) as Record<string, unknown>;
  // Frames run only when the test says so, as the next paint would.
  const frames = new Map<number, () => void>();
  let next_frame = 0;
  const hosts: { removed: boolean; nodes: Record<string, string>[] }[] = [];
  Object.assign(key_window, {
    requestAnimationFrame: (fn: () => void) => (frames.set(++next_frame, fn), next_frame),
    cancelAnimationFrame: (id: number) => void frames.delete(id),
    ResizeObserver: shown.resize_observer,
  });
  Object.assign(key_window.document as object, { documentElement: { ...((key_window.document as { documentElement: object }).documentElement), append: () => undefined }, createElementNS: () => ({ style: {} as Record<string, string> }) });
  const paint = () => [...frames.keys()].forEach((id) => (frames.get(id)?.(), frames.delete(id)));
  if (drawing) {
    core.share_hint_drawing({
      make_layer: () => {
        const host = { removed: false, nodes: [] as Record<string, string>[] };
        hosts.push(host);
        return { host: { remove: () => void (host.removed = true) }, box: { replaceChildren: (...nodes: { style: { cssText: string } }[]) => void (host.nodes = nodes.map((node) => ({ css: node.style.cssText }))) } };
      },
      window_box: (_win: unknown, item: Node) => ({ ...item.box, top: item.box.top + 80 }),
    });
  }
  const pressed: Node[] = [];
  const opened: { href: string; where: string }[] = [];
  for (const [index, href] of Object.entries(links)) {
    const link = Object.assign(new Node("a"), { href });
    shown.rows[Number(index)]!.query["a[href]"] = [link];
  }
  if (press) core.share_page_hints({ press: (_win: unknown, element: Node) => void pressed.push(element), ...(lend.open_link && { open_link: (_win: unknown, element: Node & { href: string }, where: string) => void opened.push({ href: element.href, where }) }), ...(lend.grants !== undefined && { grants: () => lend.grants }) });
  const run = (target: unknown = shown.list, extra: Record<string, unknown> = {}) => core.run_command("mode.item", {}, { window: key_window, browser: a.browser, tab: a.tab, target, ...extra });
  const from_module = () => (firefox.read_holder(BROWSER_MODULE_FROM_MODULE_STORAGE_KEY) ?? []) as { kind?: string; args?: { mode?: string; notice?: string } }[];
  const reported = () => from_module().filter((message) => message.kind === "visual.report").map((message) => message.args!.mode);
  const notices = () => from_module().filter((message) => message.kind === "notice.show").map((message) => message.args!.notice);
  const type = (key: string, patch: Record<string, unknown> = {}) => {
    const target = shown.html;
    const event = window.press(key_event(key, { target, originalTarget: target, ...patch } as never));
    return event.prevented && event.stopped;
  };
  const typed = (...keys: string[]) => keys.map((key) => type(key));
  const cursor = () => shown.rows.findIndex((row) => hosts.at(-1)?.nodes.at(-1)?.["css"]?.includes(`top: ${row.box.top + 80}px`));
  const owner = () => core.mode_owner(key_window);
  return { firefox, window, key_window, a, b, core, shown, run, reported, notices, type, typed, paint, hosts, cursor, pressed, opened, owner };
}

test("the hello says item_mode, and the copies of the protocol's op and mode lists and row cap are the same", () => {
  const w = world();
  const hello = validate_module_hello(w.firefox.hello());
  assert.ok(hello.ok && has_hello_feature(hello.value, "item_mode") && has_hello_feature(hello.value, "item_keys_2") && has_hello_feature(hello.value, "item_ranges"));
  const source = readFileSync(new URL(`../../browser_module/${FILE}`, import.meta.url), "utf8");
  const list = (name: string) => JSON.parse(new RegExp(`const ${name} = (\\[[^\\]]*\\]);`).exec(source)![1]!);
  assert.deepEqual(list("ITEM_KEY_OPS"), [...ITEM_KEY_OPS]);
  assert.deepEqual(list("ITEM_KEY_MODES"), [...ITEM_KEY_MODES]);
  assert.equal(Number(/const MAX_KEY_ROWS = (\d+);/.exec(source)![1]), MAX_KEY_ROWS);
});

test("the copy of step_from gives the web item mode's answers on a list, a grid and a ragged grid", () => {
  const source = readFileSync(new URL(`../../browser_module/${FILE}`, import.meta.url), "utf8");
  const body = /const middle = [\s\S]*?\n    function step_from[\s\S]*?\n    }\n/.exec(source)![0];
  const copy = vm.runInNewContext(`${body}; step_from`) as typeof step_from;
  const rect = (left: number, top: number, width = 100, height = 30) => ({ left, top, right: left + width, bottom: top + height, width, height, x: left, y: top });
  const shapes = [
    [0, 1, 2, 3].map((row) => rect(0, row * 40)),
    [0, 1, 2].flatMap((row) => [0, 1, 2].map((column) => rect(column * 120, row * 40))),
    [rect(0, 0), rect(120, 8), rect(240, 0, 100, 60), rect(0, 70), rect(130, 72)],
  ];
  for (const boxes of shapes) for (const [from] of boxes.entries()) for (const direction of ["down", "up", "left", "right"] as const) assert.equal(copy(boxes, from, direction), step_from(boxes, from, direction), `${direction} from ${from}`);
});

test("I's lists are the table's lists that show a row, only on Firefox's own pages", () => {
  const w = world();
  const lists = (doc: unknown) => [...w.core.item_lists()!.lists(doc)];
  const found = lists(w.shown.document);
  assert.ok(found.length === 1 && found[0] === w.shown.list);
  assert.equal(lists(page("about:config", { principal: false }).document).length, 0);
  assert.equal(lists(page("about:preferences").document).length, 0);
  assert.equal(lists(page("about:config", { rows: 0 }).document).length, 0);
});

// A page document that answers each root selector with the given roots, and a root that answers its row selector with rows that show or hide.
function table_page(url: string, roots: Record<string, Record<string, boolean[]>>) {
  const made = new Map<string, unknown[]>();
  for (const [root_selector, by_rows] of Object.entries(roots)) {
    made.set(root_selector, [{ root_selector, querySelectorAll: (rows: string) => (by_rows[rows] ?? []).map((shows) => ({ checkVisibility: () => shows })) }]);
  }
  return { documentURI: url, nodePrincipal: { isSystemPrincipal: true }, querySelectorAll: (selector: string) => made.get(selector) ?? [] };
}

test("about:processes, about:support, about:profiles and about:policies list the rows probed on Firefox's own pages, and a list with no row that shows is no list", () => {
  const w = world();
  const lists = (doc: unknown) => [...w.core.item_lists()!.lists(doc)] as { root_selector: string }[];
  const rows_of = (doc: unknown) => lists(doc).map(({ root_selector }) => root_selector);
  assert.deepEqual(rows_of(table_page("about:processes", { "#process-tbody": { ":scope > tr": [true, true] } })), ["#process-tbody"]);
  assert.deepEqual(rows_of(table_page("about:support", { "#contents": { ":scope > table > * > tr": [true, false, true] } })), ["#contents"]);
  assert.deepEqual(rows_of(table_page("about:profiles", { "#profiles": { ":scope > div": [true] } })), ["#profiles"]);
  const policies = table_page("about:policies#active", { "moz-page-nav": { "moz-page-nav-button": [true, true, false] }, "#activeContent": { ":scope > tr": [true] }, "#documentationContent": { ":scope > tbody.collapsible > tr": [true] }, "#errorsContent": { ":scope > tr": [false] } });
  assert.deepEqual(rows_of(policies), ["moz-page-nav", "#activeContent", "#documentationContent"], "the errors list has no row that shows");
  for (const url of ["about:processes", "about:support", "about:profiles", "about:policies"]) assert.equal(lists(table_page(url, {})).length, 0, `${url} listed with no root`);
  assert.equal(lists({ ...table_page("about:processes", { "#process-tbody": { ":scope > tr": [true] } }), nodePrincipal: { isSystemPrincipal: false } }).length, 0, "a page that is not Firefox's own listed");
  assert.equal(lists(table_page("about:telemetry", { "#process-tbody": { ":scope > tr": [true] } })).length, 0, "a page outside the table listed");
});

test("about:firefoxview finds its tab lists through nested shadow roots, and a list with no row that shows is no list", () => {
  const w = world();
  const lists = (doc: unknown) => [...w.core.item_lists()!.lists(doc)] as unknown[];
  const rows = (...shows: boolean[]) => shows.map((visible) => ({ checkVisibility: () => visible }));
  // A scope answers a selector with its own matches. Its shadow hosts are the elements `*` finds.
  const scope = (matches: Record<string, unknown[]>, hosts: unknown[] = []) => ({ querySelectorAll: (selector: string) => (selector === "*" ? hosts : (matches[selector] ?? [])) });
  const list_selector = "#fxview-tab-list[role=list]";
  const tab_list = { ...scope({ "[role=listitem]": [] }, [{ openOrClosedShadowRoot: scope({ "[role=listitem]": rows(true, true) }) }]) };
  const doc = (inner: unknown, url = "about:firefoxview#recentbrowsing") => ({ documentURI: url, nodePrincipal: { isSystemPrincipal: true }, ...scope({}, [{ openOrClosedShadowRoot: scope({}, [{ openOrClosedShadowRoot: scope({ [list_selector]: [inner] }) }]) }]) });
  assert.deepEqual(lists(doc(tab_list)), [tab_list], "the list two shadow roots down, whose rows sit in a third");
  assert.equal(lists(doc({ ...scope({}, [{ openOrClosedShadowRoot: scope({ "[role=listitem]": rows(false) }) }]) })).length, 0, "a list whose rows are hidden");
  assert.equal(lists(doc(tab_list, "about:firefoxview-nope")).length, 0, "a page outside the table");
});

test("mode.item starts only on a list of the table that the pick named, on the selected tab of a window the module may act in", () => {
  const w = world();
  assert.equal(w.run(w.shown.rows[0]), true);
  assert.equal(w.owner(), undefined, "a row is no list");
  w.run(null);
  w.run(page().list);
  assert.equal(w.owner(), undefined, "another page's list started the mode");
  w.window.select(w.b.tab);
  w.run();
  assert.equal(w.owner(), undefined, "a tab in the back started the mode");
  w.window.select(w.a.tab);
  const foreign = world({ principal: false });
  foreign.run();
  assert.equal(foreign.owner(), undefined, "a page of another principal started the mode");
  w.run();
  assert.equal(w.owner(), "item");
  assert.deepEqual(w.reported(), ["item"]);
});

test("j k G gg and a count move the cursor, the box follows in chrome, and the page scrolls the row into view", () => {
  const w = world();
  w.run();
  w.paint();
  assert.equal(w.cursor(), 0);
  assert.deepEqual(w.typed("j", "j"), [true, true]);
  w.paint();
  assert.equal(w.cursor(), 2);
  w.typed("k");
  w.paint();
  assert.equal(w.cursor(), 1);
  w.typed("G");
  w.paint();
  assert.equal(w.cursor(), 5);
  w.typed("g", "g");
  w.paint();
  assert.equal(w.cursor(), 0);
  w.typed("3", "j");
  w.paint();
  assert.equal(w.cursor(), 3);
  w.typed("9", "9", "j");
  w.paint();
  assert.equal(w.cursor(), 5, "a count past the end stops on the last row");
  assert.equal(w.shown.scrolled.at(-1), "5:nearest");
  w.typed("z", "t");
  assert.equal(w.shown.scrolled.at(-1), "5:start");
  assert.equal(w.hosts.length, 1, "each move redrew one layer");
});

test("the box follows when the browser element moves with no window resize, and a resize after the end draws nothing", () => {
  const w = world();
  w.run();
  w.paint();
  assert.equal(w.hosts[0]!.nodes.length, 1);
  w.hosts[0]!.nodes = [];
  w.shown.resize();
  w.paint();
  assert.equal(w.hosts[0]!.nodes.length, 1, "the observer did not redraw the box");
  assert.equal(w.shown.live_resizers(), 1);
  w.type("Escape");
  assert.equal(w.shown.live_resizers(), 0);
});

test("Escape with a prefix or a count held ends the mode, as it does on a web page", () => {
  for (const held of [["g"], ["3"]]) {
    const w = world();
    w.run();
    w.typed(...held);
    assert.equal(w.type("Escape"), true);
    assert.equal(w.owner(), undefined, `Escape with ${held[0]} held kept the mode`);
  }
});

test("} and { step between sections", () => {
  const w = world({ url: "about:addons", sections: true });
  w.run();
  w.typed("}");
  w.paint();
  assert.equal(w.cursor(), 2);
  w.typed("2", "}");
  w.paint();
  assert.equal(w.cursor(), 4, "a count runs to the last section");
  w.typed("{");
  w.paint();
  assert.equal(w.cursor(), 2);
});

test("a key the tables do not bind runs in normal mode, and a none row takes the key and does nothing", () => {
  const w = world();
  w.run();
  assert.equal(w.type("J"), true);
  assert.deepEqual(w.window.tab_moves, [1], "J did not run as in normal mode");
  assert.equal(w.type("q"), false, "a key no table binds was taken");
  assert.equal(w.type("x"), true);
  assert.equal(w.owner(), "item");
});

test("the tables follow the state: a bad table leaves Escape alone, and a row with an unknown op is kept as none", () => {
  const w = world({ table: { item: [{ keys: ["j"], op: "fly" as never }] } });
  w.run();
  assert.equal(w.type("j"), true);
  assert.equal(w.type("k"), false);
  const bad = world({ table: { item: [{ keys: ["g"], op: "down" }, { keys: ["g", "g"], op: "first" }] } });
  bad.run();
  assert.equal(bad.type("g"), false, "a table where one row begins another was read");
  bad.type("Escape");
  assert.equal(bad.owner(), undefined, "Escape did not end the mode");
});

test("Enter presses the row's main element and Space its toggle through chrome hints' press, the focused element first", () => {
  const w = world();
  w.run();
  w.type("Enter");
  const [first_toggle] = w.shown.rows[0]!.querySelectorAll(".cell-edit button");
  assert.ok(w.pressed.length === 1 && w.pressed[0] === first_toggle);
  w.typed("j", " ");
  assert.equal(w.pressed.length, 1, "Space pressed a row with no toggle");
  w.typed("j", " ");
  assert.equal(w.pressed.at(-1), w.shown.rows[2]!.querySelector(".button-toggle"));
  w.type("Tab");
  const focused = w.shown.document.activeElement;
  assert.equal(focused, w.shown.rows[2]!.querySelector("button"), "Tab did not focus the row's button");
  w.type("Enter");
  assert.equal(w.pressed.at(-1), focused);
  assert.equal(w.owner(), "item");
});

test("with no press lent, Enter presses nothing and the mode goes on", () => {
  const w = world({ press: false });
  w.run();
  assert.equal(w.type("Enter"), true);
  assert.equal(w.owner(), "item");
});

test("v marks a range from the anchor, o swaps its ends, v ends it, and a key the range does not bind ends it and runs as in item mode", () => {
  const w = world();
  w.run();
  w.typed("j", "v");
  assert.deepEqual(w.reported(), ["item", "item_visual"]);
  w.typed("j", "j");
  w.paint();
  assert.equal(w.hosts.at(-1)!.nodes.length, 4, "three marks and the cursor");
  assert.equal(w.cursor(), 3);
  w.typed("o");
  w.paint();
  assert.equal(w.cursor(), 1);
  w.typed("v");
  assert.deepEqual(w.reported(), ["item", "item_visual", "item"]);
  w.typed("v", "G");
  assert.deepEqual(w.reported().slice(-2), ["item_visual", "item"], "G did not end the range");
  w.paint();
  assert.equal(w.cursor(), 5);
  assert.equal(w.hosts.at(-1)!.nodes.length, 1);
});

test("Escape ends a range first and then the mode, and a key bound to mode.escape does the same", () => {
  const w = world();
  w.run();
  w.paint();
  w.type("v");
  w.type("Escape");
  assert.deepEqual(w.reported(), ["item", "item_visual", "item"]);
  assert.equal(w.owner(), "item");
  w.type("[", { ctrlKey: true });
  assert.deepEqual(w.reported(), ["item", "item_visual", "item", "normal"]);
  assert.equal(w.owner(), undefined);
  w.paint();
  assert.equal(w.hosts[0]!.removed, true, "the box stayed");
});

// Each way out of the mode, after which no listener, frame, observer or box of it stays.
const ENDS: [string, (w: ReturnType<typeof world>) => void][] = [
  ["Escape twice, the first one ending the range", (w) => (w.type("Escape"), w.type("Escape"))],
  ["a switch to another tab", (w) => (w.window.select(w.b.tab), w.window.fire_tab_select())],
  ["the page going away", (w) => w.shown.fire("pagehide")],
  ["the window losing the focus", (w) => w.window.fire("deactivate")],
  ["the window closing", (w) => w.window.close()],
  ["a field taking the focus", (w) => ((w.shown.document.activeElement = { localName: "input", type: "search", ownerDocument: w.shown.document }), w.shown.fire("focusin"))],
  ["a remote frame taking the focus", (w) => ((w.shown.document.activeElement = { localName: "browser", isRemoteBrowser: true }), w.shown.fire("focusin"))],
  ["the state turning off", (w) => w.firefox.write_state({ v: BROWSER_MODULE_PROTOCOL_VERSION, enabled: false, keys: [], tabs: {} })],
  ["the pref turning off", (w) => w.firefox.set_pref(false)],
  ["a new DesertFox", (w) => w.firefox.start_extension()],
  ["the module shutting down", (w) => w.core.shut_down()],
  ["the list leaving the page, at the next paint", (w) => (w.shown.list.remove(), w.shown.mutate(), w.paint())],
  ["the list leaving the page, at the next key", (w) => (w.shown.list.remove(), w.type("j"))],
  ["the list staying attached but hidden, at the next key", (w) => ((w.shown.list.visible = false), w.type("j"))],
  ["the list staying attached but hidden, at the next paint", (w) => ((w.shown.list.visible = false), w.shown.mutate(), w.paint())],
  ["an error in a move", (w) => ((w.shown.rows[1]!.getBoundingClientRect = () => { throw new Error("layout changed"); }), w.type("j"))],
  ["another feature's mode", (w) => w.core.enter_mode(w.key_window, "media", () => undefined)],
];

for (const [name, end] of ENDS) {
  test(`item mode ends on ${name}, and leaves nothing behind`, () => {
    const w = world();
    const base = { page: w.shown.listener_count(), deactivate: w.window.listener_count("deactivate") };
    w.run();
    w.paint();
    w.type("v");
    assert.ok(w.shown.listener_count() > base.page);
    end(w);
    assert.notEqual(w.owner(), "item", "the mode is still on");
    assert.equal(w.shown.listener_count(), base.page, "a page listener stayed");
    assert.equal(w.shown.live_observers(), 0, "the observer stayed");
    assert.equal(w.shown.live_resizers(), 0, "the resize observer stayed");
    const layers = w.hosts.length;
    w.shown.resize();
    w.paint();
    assert.equal(w.hosts.length, layers, "a resize after the end drew a box");
    assert.equal(w.window.listener_count("deactivate"), base.deactivate, "a window listener stayed");
    assert.equal(w.hosts.every((host) => host.removed), true, "the box stayed");
    assert.equal(w.core.keys_held_by(w.key_window), undefined, "a feature holds the window's keys");
    w.paint();
    assert.equal(w.type("j"), false, "a key was still claimed");
  });
}

test("a second mode.item on the same list starts again quietly, with one set of listeners", () => {
  const w = world();
  w.run();
  w.typed("j", "j");
  const listeners = w.shown.listener_count();
  w.run();
  assert.equal(w.shown.listener_count(), listeners);
  assert.equal(w.shown.live_observers(), 1);
  assert.deepEqual(w.reported(), ["item", "item"]);
  assert.equal(w.hosts.filter((host) => !host.removed).length, 0, "the first box stayed");
  w.paint();
  assert.equal(w.hosts.filter((host) => !host.removed).length, 1);
});

test("a row the page took away leaves the cursor at its place in the list, and the mode goes on from there", () => {
  const w = world();
  w.run();
  w.typed("j", "j", "j");
  w.shown.rows[3]!.remove();
  w.type("k");
  w.paint();
  assert.equal(w.cursor(), 2);
});

test("item mode and caret mode hand the window over to each other", () => {
  const w = world({ files: [VISUAL_FILE] });
  Object.assign(w.shown.view, { getSelection: () => ({ rangeCount: 0, removeAllRanges() {}, collapse() {} }) });
  Object.assign(w.shown.document, { caretPositionFromPoint: () => null, createTreeWalker: () => ({ nextNode: () => null }) });
  w.core.run_command("mode.caret", {}, { window: w.key_window, browser: w.a.browser, tab: w.a.tab });
  assert.equal(w.owner(), "visual");
  w.run();
  assert.equal(w.owner(), "item");
  assert.deepEqual(w.reported(), ["caret", "normal", "item"]);
  w.core.run_command("mode.caret", {}, { window: w.key_window, browser: w.a.browser, tab: w.a.tab });
  assert.equal(w.owner(), "visual");
  assert.deepEqual(w.reported().slice(-1), ["caret"]);
  assert.equal(w.hosts.every((host) => host.removed), true);
});

test("with no drawing lent the row gets an outline, and its own value comes back on a move and at the end", () => {
  const w = world({ drawing: false });
  w.shown.rows[0]!.style.outline = "1px dotted red";
  w.run();
  w.paint();
  assert.equal(w.shown.rows[0]!.style.outline, "2px solid Highlight");
  w.type("j");
  w.paint();
  assert.equal(w.shown.rows[0]!.style.outline, "1px dotted red");
  assert.equal(w.shown.rows[1]!.style.outline, "2px solid Highlight");
  w.type("Escape");
  assert.equal(w.shown.rows[1]!.style.outline ?? "", "");
});

test("on about:downloads a move chooses the row in the list, and Enter and Space focus the list and go on to it", () => {
  const w = world({ url: "about:downloads" });
  const box = new Node("richlistbox", { id: "downloadsListBox" });
  const rows = [0, 1, 2].map((index) => {
    const row = new Node("richlistitem", { box: { left: 0, top: 10 + 40 * index, width: 600, height: 30 } });
    return Object.assign(row, { getBoundingClientRect: () => rect_of(row.box) });
  });
  box.append(...rows);
  const shown_rows: unknown[] = [];
  const scrolled_rows: string[] = [];
  rows.forEach((row, index) => Object.assign(row, { scrollIntoView: (options: { block: string }) => void scrolled_rows.push(`${index}:${options.block}`) }));
  Object.assign(box, { selectedItem: null, focus: () => void (w.shown.document.activeElement = box), ensureElementIsVisible: (row: unknown) => void shown_rows.push(row), querySelectorAll: (selector: string) => (selector === ":scope > richlistitem" ? box.children : []) });
  w.shown.list.remove();
  w.shown.html.append(box);
  const own = (node: Node) => ((node.ownerDocument = w.shown.document as never), node.children.forEach(own));
  own(box);
  w.run(box);
  assert.equal(w.owner(), "item");
  assert.equal((box as unknown as { selectedItem: unknown }).selectedItem, rows[0]);
  w.type("j");
  assert.equal((box as unknown as { selectedItem: unknown }).selectedItem, rows[1]);
  assert.ok(shown_rows.length === 2 && shown_rows[0] === rows[0] && shown_rows[1] === rows[1]);
  w.typed("z", "t");
  assert.deepEqual(scrolled_rows, ["1:start"], "zt did not align the downloads row");
  assert.equal(shown_rows.length, 2, "zt used the list's keep-in-view call");
  const enter = w.window.press(key_event("Enter", { target: w.shown.html, originalTarget: w.shown.html } as never));
  assert.equal(enter.prevented || enter.stopped, false, "the list's own keypress lost the Enter");
  assert.equal(w.shown.document.activeElement, box, "the list did not get the focus");
  assert.equal((box as unknown as { selectedItem: unknown }).selectedItem, rows[1]);
  assert.deepEqual(w.pressed, [], "Enter pressed the row through chrome hints");
  assert.deepEqual(w.window.tab_moves, [], "the Enter also ran a normal row");
  w.shown.document.activeElement = null;
  const space = w.window.press(key_event(" ", { target: w.shown.html, originalTarget: w.shown.html } as never));
  assert.equal(space.prevented || space.stopped, false, "the list's own keypress lost the Space");
  assert.equal(w.shown.document.activeElement, box, "Space did not focus the list");
  assert.deepEqual(w.pressed, [], "Space pressed the row through chrome hints");
  assert.equal(w.owner(), "item");
});

test("a held prefix and a key that ends no row of it go to the normal walk as one key of two, as g t does on a web page", () => {
  const w = world();
  const fed: string[] = [];
  let ended = 0;
  (w.core as unknown as { take_keys(taker: unknown): void }).take_keys({ key: () => undefined, reset: () => undefined, pending: () => undefined, walk: () => ({ feed: (event: { key: string }) => void fed.push(event.key), end: () => void ended++ }) });
  w.run();
  assert.equal(w.type("g"), true);
  assert.equal(w.type("t"), true);
  assert.deepEqual(fed, ["g", "t"]);
  assert.equal(ended, 1);
  w.typed("g", "g");
  assert.deepEqual(fed, ["g", "t"], "g g ran in the walk");
  assert.equal(w.owner(), "item");
});

test("a count before a key no table binds goes to the normal walk with it, so 3J and 2gt run as on a web page", () => {
  const w = world();
  const fed: string[] = [];
  (w.core as unknown as { take_keys(taker: unknown): void }).take_keys({ key: () => undefined, reset: () => undefined, pending: () => undefined, walk: () => ({ feed: (event: { key: string }) => void fed.push(event.key), end: () => undefined }) });
  w.run();
  assert.deepEqual(w.typed("3", "J"), [true, true]);
  assert.deepEqual(fed, ["3", "J"]);
  assert.deepEqual(w.window.tab_moves, [], "J also ran once as a row");
  w.typed("2", "g", "t");
  assert.deepEqual(fed, ["3", "J", "2", "g", "t"]);
  w.typed("2", "j");
  assert.deepEqual(fed, ["3", "J", "2", "g", "t"], "a count of an item row went to the walk");
  w.type("J");
  assert.deepEqual(fed, ["3", "J", "2", "g", "t"], "the count stayed for the next key");
});

test("a second mode.item that fails to start ends the first with a normal report, so the bar does not keep ITEM", () => {
  const w = world();
  w.run();
  w.shown.rows[0]!.getBoundingClientRect = () => {
    throw new Error("layout changed");
  };
  w.run();
  assert.equal(w.owner(), undefined);
  assert.deepEqual(w.reported(), ["item", "normal"]);
  assert.equal(w.hosts.every((host) => host.removed), true, "the box stayed");
});

test("a tab the state shows in item mode still runs the normal rows, and one in caret mode does not", () => {
  for (const [mode, moves] of [["item", [1]], ["item_visual", [1]], ["caret", []]] as const) {
    const w = world();
    const id = w.firefox.tab_id_of(w.a.tab);
    w.firefox.write_state({ v: BROWSER_MODULE_PROTOCOL_VERSION, enabled: true, keys: [{ key: "J", id: "tab.next", args: {} }], tabs: { [id]: { mode, live: false } }, item_keys: TABLE });
    w.type("J");
    assert.deepEqual([...w.window.tab_moves], moves, mode);
  }
});

const LINK = "https://example.com/";
const BACKGROUND_TABLE: ItemKeys = { item: [{ keys: ["<C-Enter>"], op: "open_background" }, { keys: ["v"], op: "visual" }, { keys: ["j"], op: "down" }], item_visual: [{ keys: ["j"], op: "down" }, { keys: ["<Enter>"], op: "open_range" }, { keys: ["<C-Enter>"], op: "open_background" }, { keys: ["<Space>"], op: "toggle_range" }] };

test("Ctrl+Enter opens the row's web link in a background tab, and a row with no web link says so and opens nothing", () => {
  const w = world({ table: BACKGROUND_TABLE, links: { 0: LINK, 1: "javascript:alert(1)", 2: "about:config", 3: "http://example.org/x" } });
  w.run();
  w.type("Enter", { ctrlKey: true });
  assert.deepEqual(w.opened.map((tab) => [tab.href, tab.where]), [[LINK, "background"]]);
  for (const _ of [1, 2]) {
    w.typed("j");
    w.type("Enter", { ctrlKey: true });
  }
  assert.equal(w.opened.length, 1, "a javascript: or about: link was handed to chrome");
  assert.deepEqual(w.notices(), ["item_no_link"]);
  assert.equal(w.owner(), "item");
});

test("Ctrl+Enter opens a Firefox View row's link, which sits in the row's own shadow root", () => {
  const w = world({ url: "about:firefoxview#opentabs", table: BACKGROUND_TABLE });
  const { list, rows, html } = w.shown;
  html.parentNode!.query["#fxview-tab-list[role=list]"] = [list];
  list.query["[role=listitem]"] = rows;
  rows.forEach((row, index) => {
    const link = Object.assign(new Node("a"), { href: `https://example.com/${index}` });
    row.openOrClosedShadowRoot = new Node("#shadow-root", { query: { "a[href]": [link] } });
  });
  w.run();
  w.type("Enter", { ctrlKey: true });
  assert.deepEqual(w.opened.map((tab) => [tab.href, tab.where]), [["https://example.com/0", "background"]]);
  assert.deepEqual(w.notices(), []);
});

test("a range opens its first link here after the rest in background tabs, skips rows with no web link, and goes back to item mode", () => {
  const w = world({ table: BACKGROUND_TABLE, links: { 0: LINK, 2: "http://example.org/two", 3: "https://example.net/three" } });
  w.run();
  w.typed("v", "j", "j", "j");
  w.type("Enter");
  assert.deepEqual(w.opened.map((tab) => [tab.href, tab.where]), [["http://example.org/two", "background"], ["https://example.net/three", "background"], [LINK, "here"]]);
  assert.deepEqual(w.reported().slice(-2), ["item_visual", "item"]);
  const background = world({ table: BACKGROUND_TABLE, links: { 0: LINK, 2: "http://example.org/two" } });
  background.run();
  background.typed("v", "j", "j");
  background.type("Enter", { ctrlKey: true });
  assert.deepEqual(background.opened.map((tab) => [tab.href, tab.where]), [[LINK, "background"], ["http://example.org/two", "background"]]);
});

test("a hidden link, and a support link of a card, are no link of the row, and with no open_link lent the key says it does not run", () => {
  const w = world({ table: BACKGROUND_TABLE, links: { 0: LINK, 1: LINK } });
  const [first] = [0, 1].map((index) => w.shown.rows[index]!);
  const hidden = Object.assign(new Node("a"), { href: "https://support.example.com/badge", hidden: true, visible: false });
  const support = Object.assign(new Node("a"), { href: "https://support.example.com/more" });
  support.attrs.set("is", "moz-support-link");
  const shown = first!.query["a[href]"]![0]!;
  first!.query["a[href]"] = [hidden, support, shown];
  w.run();
  w.type("Enter", { ctrlKey: true });
  assert.deepEqual(w.opened.map((tab) => tab.href), [LINK], "a hidden or support link opened");
  const none = world({ table: BACKGROUND_TABLE, links: { 0: LINK }, lend: { open_link: false, grants: false } });
  none.run();
  none.type("Enter", { ctrlKey: true });
  assert.deepEqual(none.notices(), ["item_range_refused"]);
});

test("a long range opens every linked row, as the web does", () => {
  const w = world({ rows: 30, table: BACKGROUND_TABLE, links: Object.fromEntries(Array.from({ length: 30 }, (_, index) => [index, LINK])) });
  w.run();
  w.typed("v", "2", "5", "j");
  w.type("Enter", { ctrlKey: true });
  assert.equal(w.opened.length, 26);
  assert.deepEqual(w.notices(), []);
});

test("Space in a range sets every toggle to the opposite of the anchor's, one press each from the last row, and presses a toggle that already matches no more", () => {
  const w = world({ rows: 5, table: BACKGROUND_TABLE });
  const toggles = [0, 2, 4].map((index) => w.shown.rows[index]!.querySelector(".button-toggle")! as Node & { pressed: boolean });
  toggles[0]!.pressed = false;
  toggles[1]!.pressed = true;
  toggles[2]!.pressed = false;
  w.run();
  w.typed("v", "j", "j", "j", "j");
  w.type(" ");
  assert.deepEqual(w.pressed, [toggles[2]!, toggles[0]!], "the toggle already on was pressed, or the order is not last to first");
  assert.deepEqual(w.notices(), []);
  assert.equal(w.owner(), "item");
});

test("a range toggle where a toggle waits for the user's Enter, outside a range or with no grants lent presses nothing", () => {
  const waits = world({ rows: 5, table: BACKGROUND_TABLE, lend: { open_link: true, grants: true } });
  waits.run();
  waits.typed("v", "j", "j");
  waits.type(" ");
  assert.equal(waits.pressed.length, 0);
  assert.deepEqual(waits.notices(), ["item_range_refused"]);
  const unknown = world({ rows: 5, table: BACKGROUND_TABLE, lend: { open_link: true, grants: undefined } });
  unknown.run();
  unknown.typed("v", "j", "j");
  unknown.type(" ");
  assert.deepEqual([unknown.pressed.length, unknown.notices()], [0, ["item_range_refused"]]);
});
