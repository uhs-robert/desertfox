// Hints in DevTools, the module's half (browser_module/desertfox-devtools.js), against a small stand-in for a toolbox and its panel documents.
// It drives the key flow: the hint key's ask, the letters dropped until the labels show, the collect, the draw, the keys, the pick and each end.
import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import * as protocol from "../../src/shared/browser_module_protocol.ts";
import { BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY, BROWSER_MODULE_FROM_MODULE_STORAGE_KEY } from "../../src/shared/config/storage_keys.ts";
import { COMMANDS_FILE, create_firefox, key_event, source_of } from "./fake_firefox.ts";
import { Node } from "./chrome_dom.ts";
import type { Box } from "./chrome_dom.ts";
import type { FakeEvent } from "./fake_firefox.ts";

const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
const settle = () => new Promise((resolve) => setImmediate(resolve));
// The DevTools hints draw with the drawing chrome hints lend through the core.
const CHROME_HINTS_FILE = "desertfox-chrome-hints.js";
const TABLE = [...protocol.DEVTOOLS_TREE_KEYS, protocol.DEVTOOLS_HINT_KEY, protocol.DEVTOOLS_HINT_SEMICOLON_KEY];
const STATE = { v: 1, enabled: true, keys: [{ key: "J", id: "tab.next", args: {} }], tabs: {} };

// An element of a DevTools document: it records the events dispatched on it and the focus it takes.
class Element extends Node {
  dispatched: string[] = [];
  focused = 0;
  dispatchEvent(event: { type: string }) {
    this.dispatched.push(event.type);
    return true;
  }
  focus() {
    this.focused++;
  }
}

type Doc = ReturnType<typeof make_document>;

// A DevTools document at `url`, in `frame` (a frame element of its parent document, or the docked toolbox's <browser>). The hit test finds the smallest shown element that holds the point.
function make_document(url: string, frame: unknown, docked_in?: unknown) {
  const root = new Node("#root");
  const html = new Element("html");
  root.append(html);
  const view = Object.assign(new Node("#view"), {
    innerWidth: 1000,
    innerHeight: 600,
    frameElement: docked_in ? null : frame,
    browsingContext: { isContent: false, embedderElement: docked_in ?? frame },
    focused: 0,
    focus() {
      view.focused++;
    },
    KeyboardEvent: class {
      type: string;
      constructor(type: string) {
        this.type = type;
      }
    },
    MouseEvent: class {
      type: string;
      constructor(type: string) {
        this.type = type;
      }
    },
    CSSStyleSheet: class {
      text = "";
      replaceSync(text: string) {
        this.text = text;
      }
    },
  });
  const holds = (box: Box, x: number, y: number) => x >= box.left && x <= box.left + box.width && y >= box.top && y <= box.top + box.height;
  const doc = {
    documentURI: url,
    documentElement: html,
    defaultView: view,
    createElementNS: (_ns: string, name: string) => Object.assign(new Element(name), { ownerDocument: doc }),
    querySelectorAll: (selector: string) => html.querySelectorAll(selector),
    elementFromPoint: (x: number, y: number) =>
      html
        .descendants()
        .filter((node) => node.visible && !node.attrs.has("covered") && node.box.width > 0 && holds(node.box, x, y))
        .sort((a, b) => a.box.width * a.box.height - b.box.width * b.box.height)[0] ?? null,
    getElementById: () => null,
  };
  // Adds an element under `parent`, with a box, listed under the `selector` the module asks for.
  const add = (selector: string, box: Box, { parent = html as Node, tag = "div", props = {} as Partial<Element> } = {}) => {
    const element = Object.assign(new Element(tag, { box, ...props }), { ownerDocument: doc });
    parent.append(element);
    html.query[selector] = [...(html.query[selector] ?? []), element];
    return element;
  };
  return { doc, html, view, add };
}

// A panel frame in `parent` that shows `inner`.
function frame_in(parent: Doc, box: Box, inner_url: string | null, { visible = true } = {}) {
  const frame = Object.assign(new Element("iframe", { box, visible }), { ownerDocument: parent.doc, clientLeft: 0, clientTop: 0 });
  parent.html.append(frame);
  const inner = inner_url === null ? null : make_document(inner_url, frame);
  Object.assign(frame, { contentDocument: inner?.doc ?? null });
  return { frame, inner };
}

// A docked toolbox (or the toolbox of a DevTools window) with two tool tabs, the Inspector with a rule view and the markup view with three lines, a hidden Console frame and a frame of another process.
function toolbox_in(win: { document: unknown }, docked: boolean) {
  // The <browser> that docks the toolbox under the page, or the frame of a DevTools window, at the top left of its window.
  const holder = { classList: { contains: (name: string) => docked && name === "devtools-toolbox-iframe" }, ownerDocument: win.document, getBoundingClientRect: () => ({ left: 0, top: 0 }) };
  const toolbox = make_document("about:devtools-toolbox", holder, docked ? holder : undefined);
  const tabs = [0, 1].map((index) => toolbox.add(".devtools-tab", { left: 10 + index * 80, top: 5, width: 70, height: 20 }));
  const { inner } = frame_in(toolbox, { left: 0, top: 30, width: 1000, height: 570 }, "chrome://devtools/content/inspector/index.xhtml");
  const inspector = inner!;
  const rules = inspector.add("#ruleview-container", { left: 600, top: 40, width: 400, height: 500 });
  const search = inspector.add("#inspector-searchbox", { left: 10, top: 5, width: 200, height: 20 }, { tag: "input" });
  const { inner: markup_inner } = frame_in(inspector, { left: 0, top: 30, width: 590, height: 500 }, "chrome://devtools/content/inspector/markup/markup.html");
  const markup = markup_inner!;
  const lines = [0, 1, 2].map((index) => markup.add(".tag-line", { left: 20, top: 10 + index * 20, width: 400, height: 18 }));
  // A twisty inside a line, which is a button of its own: the line's label covers it.
  inspector.add(".devtools-button", { left: 900, top: 5, width: 20, height: 20 });
  markup.add("button, [role=button], [role=tab], [role=treeitem]", { left: 22, top: 12, width: 10, height: 10 }, { parent: lines[0]!, tag: "button" });
  const console_panel = frame_in(toolbox, { left: 0, top: 30, width: 1000, height: 570 }, "chrome://devtools/content/webconsole/index.html", { visible: false });
  const network_panel = frame_in(toolbox, { left: 0, top: 30, width: 1000, height: 570 }, "chrome://devtools/content/netmonitor/index.html", { visible: false });
  const other_panel = frame_in(toolbox, { left: 0, top: 30, width: 1000, height: 570 }, "chrome://devtools/content/accessibility/index.html", { visible: false });
  frame_in(toolbox, { left: 0, top: 30, width: 1000, height: 570 }, null);
  return { toolbox, tabs, inspector, rules, search, markup, lines, console_panel, network_panel, other_panel };
}

function started({ table = TABLE as unknown, docked = true, state = {} as Record<string, unknown>, files = [] as string[] } = {}) {
  const firefox = create_firefox({ extra_files: Object.fromEntries([CHROME_HINTS_FILE, ...files].map((file) => [file, source_of(file)])) });
  // Chrome hints watch new windows. None here is one they label.
  Object.assign(firefox.Services, { ww: { registerNotification: () => undefined, unregisterNotification: () => undefined } });
  const extension = firefox.start_extension();
  Object.assign(extension, { baseURI: { resolve: (path: string) => `moz-extension://uuid/${path}` } });
  const browser_window = firefox.make_window();
  browser_window.load();
  browser_window.add_tab();
  const window = docked ? browser_window : firefox.make_window({ devtools_window: true });
  if (!docked) window.open();
  firefox.write_state({ ...STATE, ...state });
  const dom = toolbox_in(window.win, docked);
  let focused: unknown = dom.lines[0];
  Object.assign(window.win.document, { commandDispatcher: { get focusedElement() { return focused; } } });
  const clock = { now: 1000 };
  Object.assign(window.win, { innerWidth: 1200, innerHeight: 800, performance: { timeOrigin: 0, now: () => clock.now } });
  // The window as the module's files see it: a browser window is the global of its context, not the object the context was made from. The core takes a DevTools window as it opens.
  (firefox.Services.focus as { activeWindow: unknown }).activeWindow = docked ? vm.runInContext("globalThis", window.win.context!) : window.win;
  let sent = 0;
  const send = (kind: string, args: Record<string, unknown>, sent_at = Date.now()) => {
    const id = `r${sent++}`;
    const list = (plain(firefox.read_holder(BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY) ?? []) as unknown[]).slice(-10);
    firefox.extension_writes(BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY, [...list, { v: 1, id, kind, args, sent_at }]);
    return id;
  };
  const from_module = () => plain(firefox.read_holder(BROWSER_MODULE_FROM_MODULE_STORAGE_KEY) ?? []) as { kind?: string; args?: Record<string, unknown>; reply_to?: string; ok?: boolean; error?: string; value?: string }[];
  const reply = (id: string) => from_module().find((message) => message.reply_to === id);
  const pushes = (kind: string) => from_module().filter((message) => message.kind === kind).map((message) => message.args!);
  const press = (key: string, patch: Partial<FakeEvent> = {}, target: unknown = focused) => window.press(key_event(key, { target, originalTarget: target, ...patch }));
  const asked = () => pushes("devtools_hints.ask").at(-1)?.ask as number;
  const call = async (kind: string, args: Record<string, unknown>) => {
    const id = send(kind, args);
    await settle();
    return reply(id);
  };
  const collect = (session = 1, ask = asked(), colors = "") => call("devtools_hints.collect", { session, ask, colors });
  const target_rows = () => pushes("chrome_hints.targets").flatMap((args) => JSON.parse(args.targets as string) as number[][]);
  const draw = async (session: number, gen: number, rows: [number, string][], typed = "", extra: Record<string, unknown> = {}) => {
    send("devtools_hints.draw", { session, gen, part: 0, parts: 1, typed, labels: JSON.stringify(rows), ...extra });
    await settle();
  };
  const layers = () => [dom.toolbox, dom.inspector, dom.markup].flatMap(({ html }) => html.children.filter((child) => child.className === "desertfox-devtools-hints"));
  const labels = () =>
    layers().flatMap((host) => host.shadow!.children.find((child) => child.className === "desertfox-hints")!.children.map((node) => ({ text: node.textContent, left: node.style.left, top: node.style.top })));
  // A session drawn with one label per target, "a", "b", ... in target order.
  const drawn = async () => {
    press("f");
    await settle();
    await collect();
    const rows = target_rows().map(([id], index) => [id!, String.fromCharCode(97 + index)] as [number, string]);
    await draw(1, 1, rows);
    return rows;
  };
  const set_focus = (element: unknown) => (focused = element);
  if (table !== null) {
    send("devtools.keys", { keys: table });
  }
  return { clock, firefox, window, dom, send, from_module, reply, pushes, press, asked, call, collect, target_rows, draw, layers, labels, drawn, set_focus };
}

test("the hello says devtools_hints: the devtools part runs, so the extension may push the hint key", async () => {
  const { firefox } = started();
  await settle();
  assert.equal(((firefox.hello() as { off?: string[] }).off ?? []).includes("devtools"), false);
});

test("; asks for hints like f, and stays the page's key when the table has no ; row", async () => {
  const semicolon = started();
  await settle();
  const event = semicolon.press(";");
  assert.ok(event.prevented && event.stopped);
  await settle();
  assert.equal(semicolon.pushes("devtools_hints.ask").length, 1);
  const without = started({ table: TABLE.filter(({ key }) => key !== ";") });
  await settle();
  assert.equal(without.press(";").prevented, false);
  await settle();
  assert.equal(without.pushes("devtools_hints.ask").length, 0);
});

test("f sends one ask and takes the key, and the letters typed before the labels show are dropped, never reaching a DevTools tree", async () => {
  const { press, pushes, dom } = started();
  await settle();
  const event = press("f");
  assert.ok(event.prevented && event.stopped);
  await settle();
  assert.equal(pushes("devtools_hints.ask").length, 1);
  for (const key of ["h", "j", "x", "Backspace"]) assert.ok(press(key).prevented, key);
  assert.deepEqual(dom.lines[0]!.dispatched, [], "a dropped h hid or collapsed the node");
  assert.equal(pushes("chrome_hints.key").length, 0);
  // A key that is no letter, such as an arrow, still reaches DevTools, and ends the ask.
  assert.equal(press("ArrowDown").prevented, false);
  assert.equal(press("x").prevented, false, "the ask outlived the arrow");
});

test("a window key ends the hints and an ask that waits, and moves the focus at once", async () => {
  const { press, drawn, layers, firefox } = started({ state: { window_keys: [{ key: "<A-k>", op: "pane.focus_toward", direction: "up" }] } });
  const core = firefox.Services.desertfox_browser_module as unknown as { define_window_op(op: string, run: (win: unknown, direction: string) => unknown): void };
  const moves: string[] = [];
  core.define_window_op("pane.focus_toward", (_win, direction) => (moves.push(direction), { ok: true }));
  await settle();
  press("f");
  const chord = press("k", { altKey: true });
  assert.ok(chord.prevented && !chord.stopped);
  assert.deepEqual(moves, ["up"]);
  assert.equal(press("x").prevented, false, "the ask outlived the chord");
  await drawn();
  assert.ok(layers().length > 0);
  press("k", { altKey: true });
  assert.deepEqual(moves, ["up", "up"]);
  assert.equal(layers().length, 0);
});

test("a lost ask, which a busy or restarted background never answers, gives the window's keys back after its time", async () => {
  const { press, window, dom, collect } = started();
  await settle();
  press("f");
  await settle();
  window.run_timers();
  assert.equal(press("x").prevented, false);
  assert.ok(press("j").prevented, "j moves the tree again");
  assert.deepEqual(dom.lines[0]!.dispatched, ["keydown"]);
  assert.equal((await collect())?.error, "The hint key is stale", "a collect after the time finds no ask");
});

test("Escape or a click during the ask ends it and the next letter goes to DevTools; a key with Ctrl ends it and goes on", async () => {
  for (const end of ["Escape", "click", "ctrl"]) {
    const { press, window } = started();
    await settle();
    press("f");
    if (end === "Escape") assert.ok(press("Escape").prevented, "Escape went on to open the split console");
    else if (end === "click") window.fire("mousedown");
    else assert.equal(press("c", { ctrlKey: true }).prevented, false);
    assert.equal(press("x").prevented, false, end);
  }
});

test("without the hint key in the table, as from an older extension, f stays DevTools'", async () => {
  const { press, pushes } = started({ table: protocol.DEVTOOLS_TREE_KEYS });
  await settle();
  assert.equal(press("f").prevented, false);
  await settle();
  assert.equal(pushes("devtools_hints.ask").length, 0);
});

test("f in a field types, and f with a modifier is DevTools'", async () => {
  const { press, dom, pushes } = started();
  await settle();
  assert.equal(press("f", {}, dom.search).prevented, false);
  assert.equal(press("f", { ctrlKey: true }).prevented, false);
  await settle();
  assert.equal(pushes("devtools_hints.ask").length, 0);
});

test("a collect for the ask labels the tool tabs, the shown panel, the rule view as an area and one label per markup line, in the top window's pixels", async () => {
  const { press, collect, target_rows, pushes, from_module } = started();
  await settle();
  press("f");
  await settle();
  assert.deepEqual(await collect(), { v: 1, reply_to: "r1", ok: true });
  assert.deepEqual(pushes("chrome_hints.targets").map(({ session, part, parts }) => ({ session, part, parts })), [{ session: 1, part: 0, parts: 1 }]);
  // Two tabs, the toolbar button, the search field, the rule view, three markup lines. The hidden Console, the frame of another process and the twisty inside a line get none.
  assert.deepEqual(
    target_rows().map((row) => row.slice(1)),
    [
      [10, 5, 70, 20],
      [90, 5, 70, 20],
      [900, 35, 20, 20],
      [10, 35, 200, 20],
      [600, 70, 400, 500],
      [20, 70, 400, 18],
      [20, 90, 400, 18],
      [20, 110, 400, 18],
    ],
  );
  assert.ok(protocol.validate_message_list(from_module(), protocol.MODULE_TO_EXTENSION_KINDS, Date.now()).ok);
});

test("a collect is refused for an unknown ask, a second collect with the same ask, the focus outside DevTools, a window not in front, nothing to hint and the pref off", async () => {
  const run = async (setup: (fixture: ReturnType<typeof started>) => void, what: string, error: string, second = false) => {
    const fixture = started();
    await settle();
    fixture.press("f");
    await settle();
    setup(fixture);
    if (second) await fixture.collect();
    assert.equal((await fixture.collect(2, what === "unknown" ? fixture.asked() + 1 : fixture.asked()))?.error, error, what);
    assert.equal(fixture.layers().length, 0);
  };
  await run(() => undefined, "unknown", "The hint key is stale");
  await run(() => undefined, "spent", "The hint key is stale", true);
  await run(({ set_focus, window }) => set_focus({ localName: "input", ownerDocument: window.win.document }), "focus", "The focus left DevTools");
  await run(({ firefox }) => ((firefox.Services.focus as { activeWindow: unknown }).activeWindow = {}), "front", "The window is not in front");
  await run(({ dom }) => [...dom.tabs, ...dom.lines, dom.rules, dom.search, ...dom.inspector.html.query[".devtools-button"]!].forEach((node) => (node.visible = false)), "nothing", "Nothing to hint here");
});

test("a draw puts each label in its own document's layer with the colors and the label rules in a constructed sheet, and letters then go to the extension", async () => {
  const { press, collect, target_rows, draw, layers, labels, pushes } = started();
  await settle();
  press("f");
  await settle();
  await collect(1, undefined, JSON.stringify({ dark: { primary: "#ff0000", bg_core: "url(x)" }, light: {} }));
  const rows = target_rows().map(([id], index) => [id!, `a${String.fromCharCode(97 + index)}`] as [number, string]);
  await draw(1, 1, rows);
  assert.equal(layers().length, 3, "one layer in the toolbox, the Inspector and the markup view");
  const [host] = layers();
  assert.equal(host!.shadow!.descendants().some((node) => node.localName === "link" || node.localName === "style"), false, "a DevTools layer loads a sheet of the extension's");
  const sheet = (host!.shadow as unknown as { adoptedStyleSheets: { text: string }[] }).adoptedStyleSheets[0]!;
  assert.ok(sheet.text.includes(".desertfox-hint { position: fixed;") && sheet.text.includes(".desertfox-hint b {") && sheet.text.includes("padding: 0 2px"), "the label rules are not in the constructed sheet");
  assert.ok(sheet.text.includes("--desertfox-primary: #ff0000;") && !sheet.text.includes("url(x)"), sheet.text);
  assert.equal(labels().length, 8);
  // The labels sit at each box in its own document; the rule view's label sits at its middle.
  assert.deepEqual(labels().find((label) => label.text === "ae"), { text: "ae", left: "800px", top: "290px" });
  assert.deepEqual(labels().find((label) => label.text === "af"), { text: "af", left: "20px", top: "10px" });
  assert.ok(press("a").prevented);
  assert.ok(press("Backspace").prevented);
  assert.deepEqual(pushes("chrome_hints.key").map(({ seq, key }) => [seq, key]), [[1, "a"], [2, "Backspace"]]);
});

test("a bad draw is dropped whole: an id of no target, a long label, a label with a blank, another session", async () => {
  const { press, collect, target_rows, draw, labels } = started();
  await settle();
  press("f");
  await settle();
  await collect();
  const [id] = target_rows()[0]!;
  for (const rows of [[[999999, "a"]], [[id!, "abcdefghijk"]], [[id!, "a b"]]] as [number, string][][]) await draw(1, 1, rows);
  await draw(2, 1, [[id!, "a"]]);
  assert.deepEqual(labels(), []);
});

test("Escape ends the session, tells the extension and takes every layer and listener away", async () => {
  const { press, pushes, layers, drawn, window } = started();
  await settle();
  const before = window.listener_count("mousedown");
  await drawn();
  assert.equal(layers().length, 3);
  assert.ok(press("Escape").prevented, "Escape went on to open the split console");
  await settle();
  assert.deepEqual(pushes("chrome_hints.end"), [{ session: 1 }]);
  assert.equal(layers().length, 0);
  assert.equal(window.listener_count("mousedown"), before);
  assert.equal(press("x").prevented, false);
});

test("a key the labels pass on (F6, F5, the context menu key, an arrow) ends the session and goes on, and the session holds the window's keys until it ends", async () => {
  for (const key of ["F6", "F5", "ContextMenu", "ArrowDown"]) {
    const { press, pushes, layers, drawn, firefox, window } = started();
    await settle();
    const core = firefox.Services.desertfox_browser_module as { keys_held_by(win: unknown): unknown };
    const seen_window = vm.runInContext("globalThis", window.win.context!);
    await drawn();
    assert.equal(core.keys_held_by(seen_window), "devtools_hints", "the popup walk could take the session's letters");
    assert.equal(press(key).prevented, false, key);
    await settle();
    assert.deepEqual(pushes("chrome_hints.end"), [{ session: 1 }], key);
    assert.equal(layers().length, 0, key);
    assert.equal(core.keys_held_by(seen_window), undefined, key);
    assert.equal(press("x").prevented, false, key);
  }
});

test("while another feature holds the window's keys, f asks for nothing and stays DevTools'", async () => {
  const { press, pushes, firefox, window } = started();
  await settle();
  const core = firefox.Services.desertfox_browser_module as { hold_keys(win: unknown, owner: string): boolean };
  core.hold_keys(vm.runInContext("globalThis", window.win.context!), "popup_walk");
  assert.equal(press("f").prevented, false);
  await settle();
  assert.equal(pushes("devtools_hints.ask").length, 0);
});

test("labels sit clear of what they mark: a markup line's left of the line, an icon button's over its middle, a tool tab's at its corner", async () => {
  const { drawn, layers } = started();
  await settle();
  await drawn();
  const placed = layers().flatMap((host) => host.shadow!.children.find((child) => child.className === "desertfox-hints")!.children);
  const at = (text: string) => {
    const { left, top, transform } = placed.find((node) => node.textContent === text)!.style;
    return { left, top, transform };
  };
  // In target order: two tabs, the toolbar button, the search field, the rule view, the markup lines.
  assert.deepEqual(at("a"), { left: "10px", top: "5px", transform: undefined });
  assert.deepEqual(at("c"), { left: "910px", top: "15px", transform: "translate(-50%, -50%)" });
  assert.deepEqual(at("f"), { left: "20px", top: "10px", transform: "translateX(-100%)" });
});

test("no labels within the time, a click, the pref off, the toolbar switch off and a new hello each end the session", async () => {
  for (const end of ["timer", "click", "pref", "switch", "hello"]) {
    const fixture = started();
    await settle();
    if (end === "timer") {
      fixture.press("f");
      await settle();
      await fixture.collect();
      fixture.window.run_timers();
    } else {
      await fixture.drawn();
      if (end === "click") fixture.window.fire("mousedown");
      if (end === "pref") fixture.firefox.set_pref(false);
      if (end === "switch") fixture.firefox.write_state({ ...STATE, enabled: false });
      if (end === "hello") {
        fixture.firefox.start_extension();
        fixture.firefox.write_state(STATE);
      }
    }
    assert.equal(fixture.layers().length, 0, end);
  }
});

test("a pick runs the target's fixed action: a mouse press on a markup line or a tool tab, a click on a button, the focus into a field or an area, or out of a field for an area that takes none", async () => {
  const pick_label = async (choose: (dom: ReturnType<typeof toolbox_in>) => Node) => {
    const fixture = started();
    await settle();
    await fixture.drawn();
    const element = choose(fixture.dom);
    const order = [...fixture.dom.tabs, fixture.dom.inspector.html.query[".devtools-button"]![0]!, fixture.dom.search, fixture.dom.rules, ...fixture.dom.lines];
    const id = fixture.target_rows()[order.indexOf(element)]![0]!;
    const answer = await fixture.call("devtools_hints.pick", { session: 1, id });
    assert.equal(fixture.layers().length, 0, "the labels outlived the pick");
    return { answer, fixture };
  };
  const line = await pick_label((dom) => dom.lines[1]!);
  assert.equal(line.answer?.ok, true);
  assert.deepEqual((line.fixture.dom.lines[1] as Element).dispatched, ["mousedown", "mouseup", "click"]);
  // A tool tab selects on mousedown, so it gets a press too.
  const tab = await pick_label((dom) => dom.tabs[1]!);
  assert.deepEqual((tab.fixture.dom.tabs[1] as Element).dispatched, ["mousedown", "mouseup", "click"]);
  const button = await pick_label((dom) => dom.inspector.html.query[".devtools-button"]![0]!);
  assert.equal(button.fixture.dom.inspector.html.query[".devtools-button"]![0]!.clicks, 1);
  const field = await pick_label((dom) => dom.search);
  assert.equal((field.fixture.dom.search as Element).focused, 1);
  assert.equal(field.fixture.dom.inspector.view.focused, 1, "the field's document took the focus first");
  const area = await pick_label((dom) => {
    dom.rules.append(Object.assign(new Element("div", { box: { left: 600, top: 40, width: 0, height: 0 } }), { ownerDocument: dom.inspector.doc }));
    dom.rules.query["[tabindex], [contenteditable=true], input, textarea, select, button"] = [dom.rules.children[0]!];
    return dom.rules;
  });
  assert.equal((area.fixture.dom.rules.children[0] as Element).focused, 1, "the area's focusable child took the focus");
  // An area with nothing to focus, as the console output: the field with the focus lets it go, so the next keys reach the area's document.
  let blurred = 0;
  const bare = await pick_label((dom) => {
    Object.assign(dom.inspector.doc, { activeElement: { blur: () => void blurred++ } });
    return dom.rules;
  });
  assert.equal(bare.answer?.ok, true);
  assert.equal(blurred, 1);
});

test("a pick is refused for a target that moved or is gone, an id of no target and a session that ended", async () => {
  const fixture = started();
  await settle();
  await fixture.drawn();
  const [first, second] = fixture.target_rows();
  fixture.dom.tabs[0]!.box = { left: 50, top: 5, width: 70, height: 20 };
  assert.equal((await fixture.call("devtools_hints.pick", { session: 1, id: first![0] }))?.error, "The hint's target moved");
  assert.deepEqual((fixture.dom.tabs[0] as Element).dispatched, []);
  assert.equal((await fixture.call("devtools_hints.pick", { session: 1, id: second![0] }))?.error, "The hints have ended");
  const gone = started();
  await settle();
  await gone.drawn();
  gone.dom.tabs[0]!.remove();
  assert.equal((await gone.call("devtools_hints.pick", { session: 1, id: gone.target_rows()[0]![0] }))?.error, "The hint's target is gone");
});

test("a clear of the session ends it without telling the extension, and a clear of another session does nothing", async () => {
  const fixture = started();
  await settle();
  await fixture.drawn();
  await fixture.call("devtools_hints.clear", { session: 2 });
  assert.equal(fixture.layers().length, 3);
  await fixture.call("devtools_hints.clear", { session: 1 });
  assert.equal(fixture.layers().length, 0);
  assert.deepEqual(fixture.pushes("chrome_hints.end"), []);
});

test("hints work the same in a DevTools window of its own", async () => {
  const fixture = started({ docked: false });
  await settle();
  const event = fixture.press("f");
  assert.ok(event.prevented);
  await settle();
  assert.equal((await fixture.collect())?.ok, true);
  assert.equal(fixture.target_rows().length, 8);
  await fixture.draw(1, 1, fixture.target_rows().map(([id], index) => [id!, String.fromCharCode(97 + index)] as [number, string]));
  const id = fixture.target_rows()[1]![0]!;
  assert.equal((await fixture.call("devtools_hints.pick", { session: 1, id }))?.ok, true);
  assert.deepEqual((fixture.dom.tabs[1] as Element).dispatched, ["mousedown", "mouseup", "click"]);
});

// ---- Hint mode keys.

const HINT_KEYS = { hint_mode_keys: [{ key: "<C-c>", op: "escape" }, { key: "<F1>", op: "whichkey" }] };

test("with hint mode keys a session sends texts for buttons and tabs, none for markup lines or areas, and Shift-Tab goes with its token", async () => {
  const { press, collect, dom, pushes, target_rows, draw } = started({ state: HINT_KEYS });
  await settle();
  dom.tabs[0]!.attrs.set("title", "Inspector");
  dom.tabs[1]!.text = "Console";
  dom.lines[0]!.text = "secret page text";
  dom.rules.text = "rule view text";
  press("f");
  await settle();
  await collect();
  const texts = pushes("chrome_hints.texts").flatMap((args) => JSON.parse(args.texts as string) as [number, string][]);
  const ids = target_rows().map(([id]) => id!);
  assert.deepEqual(texts, [[ids[0], "Inspector"], [ids[1], "Console"]]);
  await draw(1, 1, ids.map((id, index) => [id, String.fromCharCode(97 + index)] as [number, string]));
  press("Tab", { shiftKey: true });
  assert.deepEqual(pushes("chrome_hints.key").map(({ key, token }) => [key, token]), [["Tab", "<S-Tab>"]]);
});

test("text is opt-in per row: the Console input sends its name only, and request rows and an unknown panel's buttons send none", async () => {
  const { press, collect, dom, pushes } = started({ state: HINT_KEYS });
  await settle();
  for (const panel of [dom.console_panel, dom.network_panel, dom.other_panel]) panel.frame.visible = true;
  dom.console_panel.inner!.add(".jsterm-input-container", { left: 10, top: 500, width: 600, height: 30 }, { props: { text: "fetch(secret_token)", attrs: new Map([["aria-label", "Input"]]) } });
  dom.console_panel.inner!.add(".devtools-togglebutton, .devtools-button", { left: 900, top: 5, width: 20, height: 20 }, { props: { text: "Clear" } });
  dom.network_panel.inner!.add(".request-list-item", { left: 10, top: 40, width: 500, height: 20 }, { props: { text: "200 GET api.example.com/session?token=abc" } });
  dom.other_panel.inner!.add("button, [role=button], [role=tab], [role=treeitem]", { left: 10, top: 40, width: 80, height: 20 }, { props: { text: "page accessible name" } });
  press("f");
  await settle();
  await collect();
  const sent = pushes("chrome_hints.texts").flatMap((args) => JSON.parse(args.texts as string) as [number, string][]).map(([, text]) => text);
  assert.ok(sent.includes("Clear"), "a DevTools button sent no text");
  assert.ok(sent.includes("Input"), "the Console input sent no name");
  for (const text of sent) assert.doesNotMatch(text, /secret_token|api\.example|page accessible/, text);
});

test("without hint mode keys a session sends no texts", async () => {
  const { press, collect, pushes, dom } = started();
  await settle();
  dom.tabs[0]!.text = "Inspector";
  press("f");
  await settle();
  await collect();
  assert.deepEqual(pushes("chrome_hints.texts"), []);
});

test("a text mode draw shows the typed text and the key line in the toolbox layer and marks the active label", async () => {
  const { press, collect, target_rows, draw, layers } = started({ state: HINT_KEYS });
  await settle();
  press("f");
  await settle();
  await collect();
  const rows = target_rows().map(([id], index) => [id!, String.fromCharCode(97 + index)] as [number, string]);
  await draw(1, 1, rows, "", { query: "con", active: rows[1]![0], key_line: 1 });
  const nodes = layers()[0]!.shadow!.children.find((child) => child.className === "desertfox-hints")!.children;
  assert.equal(nodes.find((node) => node.className === "desertfox-hint-text")?.textContent, "text: con");
  assert.match(String(nodes.find((node) => node.className === "desertfox-hint-keys")?.textContent), /Enter: pick/);
  assert.equal(layers().flatMap((host) => host.shadow!.descendants()).filter((node) => node.className === "desertfox-hint desertfox-hint-active").length, 1);
  press("c");
  assert.equal(layers().length, 3);
});

test("Tab in label mode turns overlapping labels and Shift-Tab turns them back, and in text mode Tab only goes to the extension", async () => {
  const { press, collect, target_rows, draw, layers, pushes } = started({ state: HINT_KEYS });
  await settle();
  press("f");
  await settle();
  await collect();
  const rows = target_rows().map(([id], index) => [id!, String.fromCharCode(97 + index)] as [number, string]);
  await draw(1, 1, rows);
  // The markup view's layer holds three labels. The first two overlap.
  const labels = () => layers().map((host) => host.shadow!.children[0]!.children.filter((node) => node.className === "desertfox-hint")).find((nodes) => nodes.length === 3)!;
  const [first, second, third] = labels();
  for (const node of [first!, second!]) Object.assign(node, { box: { left: 10, top: 10, width: 20, height: 14 } });
  Object.assign(third!, { box: { left: 300, top: 10, width: 20, height: 14 } });
  assert.ok(press("Tab").prevented);
  assert.deepEqual(labels(), [second, first, third], "Tab turned no label");
  press("Tab", { shiftKey: true });
  assert.deepEqual(labels(), [first, second, third], "Shift-Tab did not turn it back");
  assert.equal(pushes("chrome_hints.key").length, 2);
  await draw(1, 2, rows, "", { query: "x" });
  const order = labels();
  for (const node of order) Object.assign(node, { box: { left: 10, top: 10, width: 20, height: 14 } });
  press("Tab");
  assert.deepEqual(labels(), order, "Tab in text mode turned labels");
});

test("a key bound to mode.escape ends the session and is taken, one bound to help.whichkey ends it and goes on", async () => {
  for (const [key, patch, taken] of [["c", { ctrlKey: true }, true], ["F1", {}, false]] as const) {
    const { press, collect, pushes, layers, drawn } = started({ state: HINT_KEYS });
    await settle();
    await drawn();
    assert.equal(layers().length, 3);
    assert.equal(press(key, patch).prevented, taken, key);
    await settle();
    assert.equal(layers().length, 0, key);
    assert.deepEqual(pushes("chrome_hints.end"), [{ session: 1 }], key);
    void collect;
  }
});

test("letters right after a text pick are dropped for 300 ms, and none after an Enter pick", async () => {
  const picked = async (last_key: string, after_key?: string) => {
    const fixture = started({ state: HINT_KEYS });
    await settle();
    fixture.press("f");
    await settle();
    await fixture.collect();
    const rows = fixture.target_rows().map(([id], index) => [id!, String.fromCharCode(97 + index)] as [number, string]);
    await fixture.draw(1, 1, rows, "", { query: "ins", active: rows[0]![0] });
    fixture.press(last_key);
    if (after_key) fixture.press(after_key);
    await fixture.call("devtools_hints.pick", { session: 1, id: rows[0]![0] });
    return fixture;
  };
  const by_text = await picked("s");
  assert.ok(by_text.press("p").prevented, "the rest of the word reached a DevTools key");
  assert.equal(by_text.press("p", { ctrlKey: true }).prevented, false, "a chord was dropped");
  by_text.clock.now += 301;
  assert.equal(by_text.press("p").prevented, false, "the grace outlived its time");
  const by_enter = await picked("Enter");
  assert.equal(by_enter.press("p").prevented, false);
  // A letter that arrives after Enter but before the pick reply does not turn the Enter pick into a text pick.
  const late = await picked("Enter", "x");
  assert.equal(late.press("p").prevented, false, "an Enter pick started the grace");
});

// ---- The reload (`r`).

const RELOAD = { hint_reload: true, hint_mode_keys: [] };
const LETTERS = "abcdefghijklmnop";
const LINE = { left: 20, top: 70, width: 400, height: 18 };

// A drawn session with the key line, and the parts a reload takes. `at` gives the labels of read `read`.
async function reloadable(options: Parameters<typeof started>[0] = {}, letters: string | string[] = LETTERS) {
  const run = started({ state: RELOAD, ...options });
  await settle();
  run.press("f");
  await settle();
  await run.collect();
  const rows_of = (read?: number) => run.pushes("chrome_hints.targets").filter((args) => args.read === read).flatMap((args) => JSON.parse(args.targets as string) as number[][]);
  const texts_of = (read?: number) => run.pushes("chrome_hints.texts").filter((args) => args.read === read).map((args) => JSON.parse(args.texts as string) as [number, string][]);
  const labelled = (rows: number[][], letters: string | string[] = LETTERS) => rows.map(([id], index) => [id!, letters[index]!] as [number, string]);
  const reload = async (read = 1, session = 1) => {
    const answer = await run.call("devtools_hints.reload", { session, read });
    return answer?.ok ? answer.value : answer?.error;
  };
  const ask = async (read = 1) => {
    run.press("r");
    return reload(read);
  };
  const keys = () => run.pushes("chrome_hints.key").map(({ key, read }) => [key, read]);
  const key_line = () => run.layers().flatMap((host) => host.shadow!.descendants()).find((node) => node.className === "desertfox-hint-keys")?.textContent;
  const texts = () => run.labels().map(({ text }) => text).filter((text) => text.length === 1);
  const first = rows_of();
  await run.draw(1, 1, labelled(first, letters), "", { key_line: 1, reload: 1 });
  const held = () => (run.firefox.Services.desertfox_browser_module as { keys_held_by(win: unknown): unknown }).keys_held_by(run.window.win.context ? vm.runInContext("globalThis", run.window.win.context) : run.window.win);
  return { ...run, first, rows_of, texts_of, labelled, reload, ask, keys, key_line, texts, held };
}
type Reloadable = Awaited<ReturnType<typeof reloadable>>;

test("r reads DevTools again, docked and in a window of its own: an id stays with its element, a new line joins, one that went leaves, and the pick runs on the new labels", async () => {
  for (const docked of [true, false]) {
    const run = await reloadable({ docked });
    assert.match(run.key_line() ?? "", /r: reload$/);
    run.dom.lines[0]!.visible = false;
    const late = run.dom.markup.add(".tag-line", LINE);
    assert.equal(await run.ask(), "sent");
    const rows = run.rows_of(1);
    assert.equal(rows.length, run.first.length);
    const gone = run.first[5]![0];
    assert.deepEqual(rows.map(([id]) => id).filter((id) => run.first.some(([old]) => old === id)), run.first.map(([id]) => id).filter((id) => id !== gone));
    const fresh = rows.find(([id]) => !run.first.some(([old]) => old === id))!;
    assert.equal(fresh[2], 130);
    assert.deepEqual(run.texts(), [...LETTERS.slice(0, 8)], "the labels changed before the draw of the read");
    await run.draw(1, 2, run.labelled(rows, "ABCDEFGH"), "", { key_line: 1, reload: 1, read: 1 });
    assert.deepEqual(run.texts(), [..."ABCDEFGH"]);
    run.press("H");
    assert.deepEqual(run.keys(), [["r", 0], ["H", 1]]);
    assert.equal((await run.call("devtools_hints.pick", { session: 1, id: fresh[0] }))?.ok, true);
    assert.deepEqual((late as Element).dispatched, ["mousedown", "mouseup", "click"]);
  }
});

test("the ids of a read that adds targets are ids of no target of the session", async () => {
  const run = await reloadable();
  for (const top of [60, 80, 100]) run.dom.markup.add(".tag-line", { ...LINE, top });
  await run.ask();
  const ids = run.rows_of(1).map(([id]) => id);
  assert.equal(ids.length, 11);
  assert.equal(new Set(ids).size, 11, "a new target took the id of one that stays");
});

test("a read sends the texts of its own targets, and one with none says so", async () => {
  const run = await reloadable();
  run.dom.tabs[0]!.text = "Inspector";
  await run.ask();
  assert.deepEqual(run.texts_of(1), [[[run.first[0]![0], "Inspector"]]]);
  const bare = await reloadable();
  await bare.ask();
  assert.deepEqual(bare.texts_of(1), [[]]);
});

test("without hint_reload in the state, as from an older extension, no key names a read, the key line offers none, and a reload reads nothing", async () => {
  const run = await reloadable({ state: { hint_mode_keys: [] } });
  assert.doesNotMatch(run.key_line() ?? "", /r: reload/);
  assert.equal(await run.ask(), "none");
  assert.deepEqual(run.keys(), [["r", undefined]]);
  assert.deepEqual(run.rows_of(1), []);
  // An extension that knows no reload here draws without the field.
  const plain_draw = await reloadable();
  await plain_draw.draw(1, 2, plain_draw.labelled(plain_draw.first), "", { key_line: 1 });
  assert.doesNotMatch(plain_draw.key_line() ?? "", /r: reload/);
});

test("a reload with no r, with an r in text mode, after another key, over 2 s old, of another session or of an old read reads nothing", async () => {
  const cases: [string, (run: Reloadable) => Promise<unknown>][] = [
    ["no r", (run) => run.reload()],
    ["text mode", async (run) => {
      run.dom.tabs[0]!.text = "Inspector";
      await run.draw(1, 2, run.labelled(run.first), "", { query: "" });
      return run.ask();
    }],
    ["another key", (run) => (run.press("r"), run.press("z"), run.reload())],
    ["2 s", (run) => (run.press("r"), (run.clock.now += 2001), run.reload())],
    ["session", (run) => (run.press("r"), run.reload(1, 2))],
    ["old read", (run) => (run.press("r"), run.reload(0))],
  ];
  for (const [what, ask] of cases) {
    const run = await reloadable();
    assert.equal(await ask(run), "none", what);
    assert.deepEqual(run.rows_of(1), [], what);
    assert.equal(run.held(), "devtools_hints", `${what} ended the session`);
  }
});

test("an r that continues a label allows no reload, and neither does one typed while / waits for its draw", async () => {
  const run = await reloadable();
  run.dom.tabs[0]!.text = "Inspector";
  assert.equal(await run.ask(), "sent");
  const rows = run.rows_of(1);
  await run.draw(1, 2, rows.map(([id], index) => [id!, ["r", "kr"][index] ?? `k${LETTERS[index]}`]), "", { read: 1 });
  run.clock.now += 300;
  assert.equal(await run.ask(2), "none", "r is a label of its own");
  run.press("k");
  assert.equal(await run.ask(2), "none", "r ended the label kr");
  const start = await reloadable({}, ["kr", ..."abcdefg"]);
  start.press("k");
  assert.equal(await start.ask(), "none", "r ended the label kr of the start");
  const slash = await reloadable();
  slash.dom.tabs[0]!.text = "Inspector";
  await slash.ask();
  await slash.draw(1, 2, slash.labelled(slash.rows_of(1)), "", { read: 1 });
  slash.clock.now += 300;
  slash.press("/");
  assert.equal(await slash.ask(2), "none", "r after / is text");
});

test("one r allows one reload, and a second r within 250 ms waits out the gap unless a key or an end comes first", async () => {
  const run = await reloadable();
  assert.equal(await run.ask(), "sent");
  assert.equal(await run.reload(2), "none", "one r ran two reloads");
  run.clock.now += 100;
  run.press("r");
  const id = run.send("devtools_hints.reload", { session: 1, read: 2 });
  await settle();
  assert.equal(run.reply(id), undefined);
  assert.deepEqual(run.rows_of(2), []);
  run.window.run_timers();
  await settle();
  assert.equal(run.reply(id)?.value, "sent");
  assert.equal(run.rows_of(2).length, run.first.length);

  for (const end of ["z", "Escape"]) {
    const other = await reloadable();
    await other.ask();
    other.press("r");
    const waiting = other.send("devtools_hints.reload", { session: 1, read: 2 });
    await settle();
    other.press(end);
    await settle();
    assert.equal(other.reply(waiting)?.value, "none", end);
    other.window.run_timers();
    await settle();
    assert.deepEqual(other.rows_of(2), [], end);
  }
});

test("a key typed before the draw of a read drops the read, the old labels pick, and a later draw of it shows nothing", async () => {
  const run = await reloadable();
  await run.ask();
  run.press("b");
  await run.draw(1, 2, run.labelled(run.rows_of(1), "ABCDEFGH"), "", { read: 1 });
  assert.deepEqual(run.texts(), [...LETTERS.slice(0, 8)]);
  assert.deepEqual(run.keys(), [["r", 0], ["b", 0]]);
  assert.equal((await run.call("devtools_hints.pick", { session: 1, id: run.first[1]![0] }))?.ok, true);
  assert.deepEqual((run.dom.tabs[1] as Element).dispatched, ["mousedown", "mouseup", "click"]);
});

test("a pick between a read and its draw finds the targets that show, and a target only the read holds cannot be picked", async () => {
  const run = await reloadable();
  run.dom.markup.add(".tag-line", LINE);
  await run.ask();
  const fresh = run.rows_of(1).find(([id]) => !run.first.some(([old]) => old === id))!;
  assert.equal((await run.call("devtools_hints.pick", { session: 1, id: fresh[0] }))?.error, "No such hint");
  assert.equal((await run.call("devtools_hints.pick", { session: 1, id: run.first[0]![0] }))?.ok, true);
  await run.draw(1, 2, run.labelled(run.rows_of(1)), "", { read: 1 });
  assert.equal(run.layers().length, 0, "the draw of a read came after the pick and showed");
});

test("a draw of a read nobody sent, one over 2 s late, one that mixes reads, and one of the old read after the swap show nothing", async () => {
  const run = await reloadable();
  await run.draw(1, 2, run.labelled(run.first, "ABCDEFGH"), "", { read: 1 });
  assert.deepEqual(run.texts(), [...LETTERS.slice(0, 8)], "no read");
  await run.ask();
  const part = async (index: number, rows: [number, string][], read: number) => {
    run.send("devtools_hints.draw", { session: 1, gen: 3, part: index, parts: 2, typed: "", labels: JSON.stringify(rows), ...(read > 0 && { read }) });
    await settle();
  };
  const rows = run.labelled(run.rows_of(1), "ABCDEFGH");
  await part(0, rows.slice(0, 4), 1);
  await part(1, rows.slice(4), 0);
  assert.deepEqual(run.texts(), [...LETTERS.slice(0, 8)], "two reads");
  run.clock.now += 2001;
  await run.draw(1, 4, rows, "", { read: 1 });
  assert.deepEqual(run.texts(), [...LETTERS.slice(0, 8)], "late");
  assert.equal(await run.ask(2), "sent");
  await run.draw(1, 5, run.labelled(run.rows_of(2), "ABCDEFGH"), "", { read: 2 });
  await run.draw(1, 6, run.labelled(run.first), "", {});
  assert.deepEqual(run.texts(), [..."ABCDEFGH"], "the old read");
});

test("a toolbox that the focus left or that moved to another window, and one with nothing left to label, ends the session with a reason", async () => {
  const run = async (setup: (fixture: Reloadable) => void, error: string) => {
    const fixture = await reloadable();
    fixture.press("r");
    setup(fixture);
    assert.equal(await fixture.reload(), error);
    assert.equal(fixture.held(), undefined, error);
    assert.equal(fixture.layers().length, 0, error);
    await settle();
    assert.deepEqual(fixture.pushes("chrome_hints.end"), [{ session: 1 }]);
  };
  await run(({ set_focus, window }) => set_focus({ localName: "browser", ownerDocument: window.win.document }), "The focus left DevTools");
  await run(({ set_focus, window }) => set_focus(toolbox_in(window.win, true).lines[0]), "The focus left DevTools");
  await run(({ dom }) => [...dom.tabs, ...dom.lines, dom.rules, dom.search, ...dom.inspector.html.query[".devtools-button"]!].forEach((node) => (node.visible = false)), "Nothing to hint here");
  // The same while an r waits out the gap.
  const waiting = await reloadable();
  await waiting.ask();
  waiting.press("r");
  const id = waiting.send("devtools_hints.reload", { session: 1, read: 2 });
  await settle();
  waiting.set_focus({ localName: "browser", ownerDocument: waiting.window.win.document });
  waiting.window.run_timers();
  await settle();
  assert.equal(waiting.reply(id)?.error, "The focus left DevTools");
  assert.equal(waiting.held(), undefined);
});

test("a window that is not in front refuses the reload and keeps the labels", async () => {
  const run = await reloadable();
  run.press("r");
  (run.firefox.Services.focus as { activeWindow: unknown }).activeWindow = {};
  assert.equal(await run.reload(), "The window is not in front");
  assert.deepEqual(run.rows_of(1), []);
  assert.equal(run.layers().length, 3);
});

test("a tool that changed before the read gets the labels, the old tool's layer is empty, and the new panel's pagehide ends the session", async () => {
  for (const drawn of [false, true]) {
    const run = await reloadable();
    (run.dom.inspector.view.frameElement as unknown as Node).visible = false;
    run.dom.console_panel.frame.visible = true;
    run.dom.console_panel.inner!.add(".jsterm-input-container", { left: 10, top: 500, width: 600, height: 30 });
    assert.equal(await run.ask(), "sent");
    const rows = run.rows_of(1);
    assert.deepEqual(rows.map((row) => row.slice(1, 3)), [[10, 5], [90, 5], [10, 530]]);
    if (drawn) {
      await run.draw(1, 2, run.labelled(rows), "", { read: 1 });
      assert.deepEqual(run.texts(), ["a", "b"], "a label of the old tool stayed");
    }
    run.dom.console_panel.inner!.view.fire("pagehide");
    assert.equal(run.held(), undefined, `drawn: ${drawn}`);
    await run.draw(1, 3, run.labelled(rows), "", { read: 1 });
    assert.equal(run.layers().length, 0);
  }
});

test("a reload that comes in one write with the session's end sends nothing and leaves no listener on a newly shown panel", async () => {
  for (const kind of ["devtools_hints.clear", "devtools_hints.pick"]) {
    const run = await reloadable();
    run.dom.console_panel.frame.visible = true;
    run.dom.console_panel.inner!.add(".jsterm-input-container", { left: 10, top: 500, width: 600, height: 30 });
    run.press("r");
    const message = (id: string, message_kind: string, args: object) => ({ v: 1, id, kind: message_kind, args: { session: 1, ...args }, sent_at: Date.now() });
    run.firefox.extension_writes(BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY, [message("both1", "devtools_hints.reload", { read: 1 }), message("both2", kind, kind === "devtools_hints.pick" ? { id: run.first[0]![0] } : {})]);
    await settle();
    assert.equal(run.held(), undefined, kind);
    assert.equal(run.reply("both1")?.value, "none", kind);
    assert.deepEqual(run.rows_of(1), [], kind);
    assert.equal(run.dom.console_panel.inner!.view.listeners.get("pagehide")?.size ?? 0, 0, kind);
  }
});

test("a toolbox that closes between the read and its draw ends the session", async () => {
  const run = await reloadable();
  await run.ask();
  run.dom.toolbox.view.fire("pagehide");
  assert.equal(run.held(), undefined);
  await run.draw(1, 2, run.labelled(run.rows_of(1)), "", { read: 1 });
  assert.equal(run.layers().length, 0);
});

test("the keymap mode's own r row moves the tree before and after the hints, and never while they show", async () => {
  const run = await reloadable({ files: [COMMANDS_FILE], state: { ...RELOAD, keymap_modes: { devtools: [{ keys: ["f"], op: "hints" }, { keys: ["r"], op: "down" }] } } });
  assert.deepEqual(run.dom.lines[0]!.dispatched, []);
  assert.equal(await run.ask(), "sent");
  assert.deepEqual(run.dom.lines[0]!.dispatched, [], "the r of the hints moved the tree");
  run.press("Escape");
  assert.ok(run.press("r").prevented);
  assert.deepEqual(run.dom.lines[0]!.dispatched, ["keydown"]);
  assert.equal(await run.reload(2), "none");
});

test("after the swap narrowing draws of the read show, and a session after it starts at read 0", async () => {
  const run = await reloadable();
  await run.ask();
  const rows = run.labelled(run.rows_of(1), "ABCDEFGH");
  await run.draw(1, 2, rows, "", { read: 1 });
  await run.draw(1, 3, rows.slice(0, 2), "", { read: 1 });
  assert.deepEqual(run.texts(), ["A", "B"]);
  run.press("Escape");
  run.press("f");
  await settle();
  await run.collect(2);
  const again = run.pushes("chrome_hints.targets").filter((args) => args.session === 2);
  assert.deepEqual(again.map((args) => args.read), [undefined]);
  await run.draw(2, 1, run.labelled(JSON.parse(again[0]!.targets as string) as number[][]));
  run.press("z");
  assert.deepEqual(run.keys().at(-1), ["z", 0]);
});
