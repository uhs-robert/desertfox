// The print dialog feature (browser_module/desertfox-print-dialog.js) in a fake browser window with a print dialog box: its settings frame and its preview.
// It drives the surface checks that must fail closed, Enter that is never taken, the scroll targets, the stand-backs (a menu, another holder, a field) and the tab's modes.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BROWSER_MODULE_PROTOCOL_VERSION } from "../../src/shared/browser_module_protocol.ts";
import type { ScopeTree } from "../../src/shared/browser_module_protocol.ts";
import { COMMANDS_FILE, CORE_FILE, create_firefox, key_event, source_of } from "./fake_firefox.ts";
import type { FakeEvent } from "./fake_firefox.ts";

const PRINT_FILE = "desertfox-print-dialog.js";
const PAGE_KEYS_FILE = "desertfox-page-keys.js";
const PRINT_URL = "chrome://global/content/print.html";
const LINE_PIXELS = 5;

const TREE: ScopeTree = {
  children: {
    j: { native: "scroll.lines", args: { count: 10 }, count_rule: "repeat" },
    k: { native: "scroll.lines", args: { count: -10 }, count_rule: "repeat" },
    G: { native: "scroll.to", args: { percent: 100, axis: "y" } },
    g: { children: { g: { native: "scroll.to", args: { percent: 0, axis: "y" } }, B: "forward", t: "forward", i: { native: "page.focus_input", args: {} } } },
    "]": { children: { i: { native: "page.focus_field", args: { direction: "next", steps: 1 } }, "]": { native: "page.follow", args: { direction: "next", steps: 1 }, count_rule: { param: "steps" } } } },
    "[": { children: { "[": { native: "page.follow", args: { direction: "prev", steps: 1 }, count_rule: { param: "steps" } } } },
    ",": { children: { b: { native: "page.blur", args: {} } } },
    v: { native: "mode.caret", args: {} },
    i: { native: "mode.insert", args: {} },
    "<C-v>": { native: "mode.pass_next", args: {} },
    "<Enter>": "forward",
    ":": "forward",
    o: "forward",
  },
  hint_keys: ["f"],
  line_keys: [":", "o"],
};
const state = (patch: Record<string, unknown> = {}) => ({ v: BROWSER_MODULE_PROTOCOL_VERSION, enabled: true, keys: [], tabs: {}, tree: TREE, chrome_hint_keys: [[";", "c"]], ...patch });

type Listener = (event: FakeEvent) => void;
type Node = { localName: string; id: string; [name: string]: unknown };
function make_target() {
  const listeners = new Map<string, Set<Listener>>();
  return {
    addEventListener: (type: string, listener: Listener) => void listeners.set(type, (listeners.get(type) ?? new Set()).add(listener)),
    removeEventListener: (type: string, listener: Listener) => void listeners.get(type)?.delete(listener),
    count: (type: string) => listeners.get(type)?.size ?? 0,
    fire: (type: string, event: FakeEvent) => [...(listeners.get(type) ?? [])].forEach((listener) => listener(event)),
  };
}
function make_document(url: string, view: unknown) {
  const nodes: Node[] = [];
  const doc = {
    documentURI: url,
    defaultView: view,
    activeElement: null as Node | null,
    nodes,
    querySelectorAll: (selector: string) => (selector === "*" ? nodes : nodes.filter((node) => selector.split(", ").includes(node.localName))),
  } as Record<string, unknown> & { nodes: Node[]; activeElement: Node | null };
  return doc;
}
function make_node(doc: ReturnType<typeof make_document>, localName: string, more: Record<string, unknown> = {}): Node {
  const classes = new Set((more.classes as string[] | undefined) ?? []);
  const attributes = new Map<string, string>(Object.entries((more.attributes as Record<string, string> | undefined) ?? {}));
  const node: Node = {
    localName,
    id: "",
    ownerDocument: doc,
    parentElement: null,
    classList: { contains: (name: string) => classes.has(name) },
    getAttribute: (name: string) => attributes.get(name) ?? null,
    getRootNode: () => doc,
    children: [],
    ...more,
  };
  doc.nodes.push(node);
  return node;
}

// A browser window with one tab and a print dialog over it. `system`, `dialog_frame` and `remote` break one part of the dialog's structure each, and `beside` drops the settings frame next to the preview.
function setup({ written = state() as unknown, system = true, dialog_frame = true, remote = true, beside = true, private_window = false, with_page_keys = false, core_patch = (source: string) => source } = {}) {
  const firefox = create_firefox({ extra_files: { [PRINT_FILE]: source_of(PRINT_FILE), [COMMANDS_FILE]: source_of(COMMANDS_FILE), ...(with_page_keys && { [PAGE_KEYS_FILE]: source_of(PAGE_KEYS_FILE) }) }, patch_source: (name, source) => (name === CORE_FILE ? core_patch(source) : source) });
  firefox.Services.ww = { registerNotification: () => undefined, unregisterNotification: () => undefined };
  firefox.start_extension({ private_access: private_window });
  if (written !== null) firefox.write_state(written);
  const fake = firefox.make_window({ private_window });
  const { browser: tab_browser } = fake.add_tab();
  const root = make_target();
  const main_view = { getComputedStyle: () => ({}) };
  const main = make_document("chrome://browser/content/browser.xhtml", main_view);
  Object.assign(main, { readyState: "complete", documentElement: { getAttribute: (name: string) => (name === "windowtype" ? "navigator:browser" : null) }, commandDispatcher: { focusedElement: null as Node | null } });
  const settings_events = make_target();
  const settings_view = { ...settings_events, browsingContext: { embedderElement: null as Node | null }, getComputedStyle: (node: Node) => ({ overflowY: node.scrolls ? "auto" : "visible", overflowX: "visible" }) };
  const settings = make_document(PRINT_URL, settings_view);
  if (system) settings.nodePrincipal = { isSystemPrincipal: true };
  const body = make_node(settings, "body");
  Object.assign(settings, { body, documentElement: make_node(settings, "html"), scrollingElement: make_node(settings, "html", { scrollHeight: 100, clientHeight: 100 }) });

  // The dialog box holds the preview element, then the settings frame.
  const dialog_box = make_node(main, "vbox");
  const frame = make_node(main, "browser", { classes: dialog_frame ? ["dialogFrame"] : [], contentDocument: settings, parentElement: dialog_box, isRemoteBrowser: false });
  settings_view.browsingContext.embedderElement = frame;
  const print_preview = make_node(main, "print-preview", { parentElement: dialog_box });
  const stack = make_node(main, "stack", { classes: ["previewStack"], parentElement: print_preview, attributes: { previewtype: "source" } });
  const sent: unknown[] = [];
  const preview = make_node(main, "browser", { classes: ["printPreviewBrowser"], parentElement: stack, isRemoteBrowser: remote, attributes: { previewtype: "source" }, messageManager: { sendAsyncMessage: (name: string, data: unknown) => sent.push({ name, data }) } });
  dialog_box.children = beside ? [print_preview, frame] : [print_preview];
  print_preview.children = [stack];
  stack.children = [preview];

  // The settings pane that scrolls, with the printer drop-down and a text field inside it.
  const pane = make_node(settings, "section", { scrolls: true, scrollTop: 0, scrollHeight: 1000, clientHeight: 200, clientWidth: 300, scrollWidth: 300 });
  Object.assign(pane, {
    scrollBy: ({ top = 0 }: { top?: number }) => void (pane.scrollTop = Math.max(0, Math.min(800, (pane.scrollTop as number) + top))),
    scrollTo: ({ top = 0 }: { top?: number }) => void (pane.scrollTop = top),
  });
  const picker = make_node(settings, "select", { parentElement: pane, value: "pdf" });
  const field = make_node(settings, "input", { type: "number", parentElement: pane });

  const win = fake.win as unknown as Record<string, unknown>;
  Object.assign(win, { windowRoot: root, document: main, location: { href: "chrome://browser/content/browser.xhtml" } });
  firefox.Services.wm = { getEnumerator: () => [win] };
  fake.load();
  // The TabSelect listeners the dialog feature holds, counted through the window's tab container.
  let tab_select_listeners = 0;
  const tab_container = (fake.win as unknown as { gBrowser: { tabContainer: Record<string, (type: string, listener: Listener) => void> } }).gBrowser.tabContainer as Record<"addEventListener" | "removeEventListener", (type: string, listener: Listener) => void>;
  for (const [method, change] of [["addEventListener", 1], ["removeEventListener", -1]] as const) {
    const original = tab_container[method];
    tab_container[method] = (type, listener) => (type === "TabSelect" && (tab_select_listeners += change), original(type, listener));
  }

  const focus = (node: Node | null) => {
    (main.commandDispatcher as { focusedElement: Node | null }).focusedElement = node;
    if (node) (node.ownerDocument as { activeElement: Node | null }).activeElement = node;
  };
  field.blur = () => focus(body);
  focus(picker);
  const press = (key: string, patch: Partial<FakeEvent> = {}) => {
    const target = (main.commandDispatcher as { focusedElement: unknown }).focusedElement;
    const event = key_event(key, { target, originalTarget: target, ...patch });
    root.fire("keydown", event);
    if (!event.stopped) fake.press(event);
    return event;
  };
  const type = (...keys: string[]) => keys.map((key) => press(key));
  const core = firefox.Services.desertfox_browser_module as { hold_keys(win: unknown, owner: string): boolean; release_keys(win: unknown, owner: string): void; keys_held_by(win: unknown): unknown; share_page_hints(entry: object): void };
  const runs = () => ((firefox.read_holder("desertfox_browser_module_from_module") ?? []) as { kind?: string; args?: { keys: string } }[]).filter((message) => message.kind === "run").map((message) => message.args!.keys);
  const holder = () => core.keys_held_by(win);
  const listeners_left = () => ({ mousedown: fake.listener_count("mousedown"), deactivate: fake.listener_count("deactivate"), pagehide: settings_events.count("pagehide"), tab_select: tab_select_listeners });
  return { settings_events, holder, listeners_left, firefox, fake, win, main, settings, frame, preview, pane, picker, field, body, focus, press, type, core, sent, runs, tab_browser };
}

// The starts chrome hints lend, as test doubles: each call is noted, and the matcher is chrome hints' own rule for a held binding.
function lend_starts(core: ReturnType<typeof setup>["core"]) {
  const started: { kind: string; keys: string }[] = [];
  const match_binding = (bindings: string[][], held: string[], event: FakeEvent) => {
    const token = event.key;
    const step = (keys: string[]) => {
      const going = bindings.filter((binding) => keys.length <= binding.length && keys.every((key, index) => binding[index] === key));
      if (going.some((binding) => binding.length === keys.length)) return { take: true, held: [], done: true, keys };
      return going.length > 0 ? { take: true, held: keys } : undefined;
    };
    return step([...held, token]) ?? (held.length > 0 ? step([token]) : undefined) ?? { take: false, held: [] };
  };
  core.share_page_hints({
    match_binding,
    start_print: ({ keys }: { keys: string }) => (started.push({ kind: "print", keys }), true),
    start_print_page: ({ keys }: { keys: string }) => (started.push({ kind: "page", keys }), true),
  });
  return started;
}

test("in the print settings j, 5j, G and gg scroll the pane, and the printer drop-down keeps its value", () => {
  const { press, type, pane, picker } = setup();
  assert.ok(press("j").prevented);
  assert.equal(pane.scrollTop, 10 * LINE_PIXELS);
  type("5", "j");
  assert.equal(pane.scrollTop, 60 * LINE_PIXELS);
  press("G");
  assert.equal(pane.scrollTop, 800);
  assert.ok(type("g", "g").every((event) => event.prevented));
  assert.equal(pane.scrollTop, 0);
  assert.equal(picker.value, "pdf");
});

test("with the preview focused a scroll key goes to the preview's scroll frame script, and the tab under the dialog gets none", () => {
  const { press, focus, preview, sent, firefox, tab_browser } = setup();
  focus(preview);
  assert.ok(press("G").prevented);
  assert.deepEqual(JSON.parse(JSON.stringify(sent)), [{ name: "desertfox-browser-module:scroll", data: { id: "scroll.to", args: { percent: 100, axis: "y" }, repeat: false } }]);
  assert.equal(firefox.sent_to_frames.filter((message) => message.browser === tab_browser).length, 0);
});

test("the surface checks fail closed: no system principal, no dialogFrame, a preview that is not remote or has no print frame beside it", () => {
  for (const [what, options] of [["no system principal", { system: false }], ["no dialogFrame", { dialog_frame: false }]] as const) {
    const { press, pane } = setup(options);
    assert.equal(press("j").prevented, false, what);
    assert.equal(pane.scrollTop, 0, what);
  }
  for (const [what, options] of [["a preview that is not remote", { remote: false }], ["no print frame beside the preview", { beside: false }], ["no system principal beside the preview", { system: false }]] as const) {
    const { press, focus, preview, sent } = setup(options);
    focus(preview);
    assert.equal(press("G").prevented, false, what);
    assert.deepEqual(sent, [], what);
  }
});

test("Enter is never taken, alone, with a modifier or in the middle of a sequence, and a key that binds nothing goes on", () => {
  const { press, type, runs, pane } = setup();
  assert.equal(press("Enter").prevented, false);
  assert.equal(press("Enter", { shiftKey: true }).prevented, false);
  assert.ok(press("g").prevented);
  assert.equal(press("Enter").prevented, false, "Enter in a sequence was taken");
  assert.deepEqual(runs(), [], "Enter went to the extension");
  assert.equal(press("q").prevented, false);
  type("j");
  assert.equal(pane.scrollTop, 10 * LINE_PIXELS, "the sequence Enter ended still held the keys");
});

test("the feature stands back for an open menu, another feature's hold and a module that may not act, and a sequence ends after its idle time", () => {
  const menu = setup();
  make_node(menu.settings as never, "menupopup", { state: "open", getAttribute: () => null });
  assert.equal(menu.press("j").prevented, false, "a key went past an open menu");
  const held = setup();
  held.core.hold_keys(held.win, "chrome_hints");
  assert.equal(held.press("j").prevented, false, "a key went past another feature's hold");
  const off = setup({ written: state({ enabled: false }) });
  assert.equal(off.press("j").prevented, false);
  const idle = setup();
  idle.press("g");
  assert.equal(idle.core.keys_held_by(idle.win), "print_dialog");
  idle.fake.run_timers();
  assert.equal(idle.core.keys_held_by(idle.win), undefined, "the idle time kept the window's keys");
});

test("a text field of the settings types its keys, the first Escape leaves it, and the second goes on to Firefox", () => {
  const { press, focus, field, pane, settings, body } = setup();
  focus(field);
  assert.equal(press("j").prevented, false);
  assert.equal(press("5").prevented, false);
  assert.equal(pane.scrollTop, 0);
  assert.ok(press("Escape").prevented);
  assert.equal(settings.activeElement, body);
  assert.equal(press("Escape").prevented, false, "the second Escape did not reach Firefox's close");
});

test("in the tab's insert mode keys pass to the dialog until Escape, and pass-next lets one key through", () => {
  const { press, pane } = setup();
  assert.ok(press("i").prevented);
  assert.equal(press("j").prevented, false, "j in insert mode was taken");
  assert.equal(pane.scrollTop, 0);
  assert.ok(press("Escape").prevented, "Escape that leaves insert mode went on to close the dialog");
  press("j");
  assert.equal(pane.scrollTop, 10 * LINE_PIXELS);
  assert.ok(press("v", { ctrlKey: true }).prevented);
  assert.equal(press("j").prevented, false);
  assert.equal(pane.scrollTop, 10 * LINE_PIXELS);
  press("j");
  assert.equal(pane.scrollTop, 20 * LINE_PIXELS);
});

test(";c and f in the settings call the lent print starts, with a walk and with none, and never reach the extension", () => {
  const walked = setup();
  const started = lend_starts(walked.core);
  assert.ok(walked.type(";", "c").every((event) => event.prevented));
  assert.ok(walked.press("f").prevented);
  assert.deepEqual(started, [{ kind: "print", keys: "; c" }, { kind: "page", keys: "f" }]);
  assert.deepEqual(walked.runs(), []);
  const no_tree = setup({ written: state({ tree: undefined }) });
  const fallback = lend_starts(no_tree.core);
  assert.ok(no_tree.type(";", "c").every((event) => event.prevented));
  assert.deepEqual(fallback, [{ kind: "print", keys: "; c" }]);
  assert.equal(no_tree.press("j").prevented, false, "a key off the binding was taken with no walk");
});

test(";c and f in the preview call the lent print starts, ;c with a walk and with none, and neither reaches the extension", () => {
  const walked = setup();
  const started = lend_starts(walked.core);
  walked.focus(walked.preview);
  assert.ok(walked.type(";", "c").every((event) => event.prevented));
  assert.ok(walked.press("f").prevented);
  assert.deepEqual(started, [{ kind: "print", keys: "; c" }, { kind: "page", keys: "f" }]);
  assert.deepEqual(walked.runs(), [], "a hint key in the preview went to the extension, which labels the window behind the dialog");
  assert.equal(walked.holder(), undefined, "a whole binding kept the dialog's hold");
  const no_tree = setup({ written: state({ tree: undefined }) });
  const fallback = lend_starts(no_tree.core);
  no_tree.focus(no_tree.preview);
  assert.ok(no_tree.type(";", "c").every((event) => event.prevented));
  assert.deepEqual(fallback, [{ kind: "print", keys: "; c" }]);
});

test("a binding remapped away from ;c starts in the preview too, and ;c is then no start", () => {
  const tree: ScopeTree = { children: { ";": { children: { c: "forward" } }, g: { children: { B: "forward" } } } };
  const env = setup({ written: state({ tree, chrome_hint_keys: [["g", "B"]] }) });
  const started = lend_starts(env.core);
  env.focus(env.preview);
  env.type(";", "c");
  assert.deepEqual(started, []);
  env.type("g", "B");
  assert.deepEqual(started, [{ kind: "print", keys: "g B" }]);
  assert.deepEqual(env.runs(), ["; c"], "the unlisted ;c did not go on to the extension");
});

test("in the preview ;c that starts nothing is spent: a refused start, no lent start, or a register typed before it", () => {
  const refused = setup();
  refused.core.share_page_hints({ start_print: () => false });
  const none = setup();
  for (const [what, env] of [["refused", refused], ["none lent", none]] as const) {
    env.focus(env.preview);
    assert.ok(env.type(";", "c").every((event) => event.prevented), what);
    assert.deepEqual(env.runs(), [], `${what}: ;c went to the extension`);
    assert.equal(env.holder(), undefined, what);
  }
  for (const place of ["preview", "picker"] as const) {
    const env = setup({ written: state({ tree: { ...TREE, register_keys: true } }) });
    const started = lend_starts(env.core);
    env.focus(env[place]);
    assert.ok(env.type('"', "a", ";", "c").every((event) => event.prevented), place);
    assert.deepEqual(env.runs(), [], `${place}: ;c with a register went to the extension`);
    assert.deepEqual(started, [], place);
  }
});

test("with a hint session, a window that may not act, a menu or a broken structure, ;c in the preview starts nothing", () => {
  const held = setup();
  held.core.hold_keys(held.win, "chrome_hints");
  const off = setup({ written: state({ enabled: false }) });
  const menu = setup();
  make_node(menu.settings as never, "menupopup", { state: "open", getAttribute: () => null });
  for (const [what, env] of [["a session", held], ["off", off], ["a menu", menu], ["not remote", setup({ remote: false })], ["no settings beside", setup({ beside: false })], ["no system principal", setup({ system: false })]] as const) {
    const started = lend_starts(env.core);
    env.focus(env.preview);
    env.type(";", "c");
    assert.deepEqual(started, [], what);
  }
});

test("a key that opens the command line is spent and runs nothing, in the settings and the preview, while another forward key still goes out", () => {
  const { press, type, focus, preview, runs } = setup();
  assert.ok(press(":").prevented);
  assert.ok(press("o").prevented);
  focus(preview);
  assert.ok(press(":").prevented);
  assert.deepEqual(runs(), [], "a line key went to the extension");
  assert.ok(type("g", "t").every((event) => event.prevented));
  assert.deepEqual(runs(), ["g t"]);
});

test("a native that would move the focus into the page under the dialog, or start a mode there, is spent and runs nothing", () => {
  const { press, type, firefox, runs, pane, holder } = setup();
  const ran: string[] = [];
  const core = firefox.Services.desertfox_browser_module as { define_command(id: string, spec: object): void };
  for (const [id, args] of [["page.focus_input", {}], ["page.focus_field", { direction: { type: "enum", values: ["next", "prev"] }, steps: { type: "int" } }], ["page.blur", {}], ["mode.caret", {}]] as const) core.define_command(id, { args, run: () => void ran.push(id) });
  assert.ok(type("g", "i").every((event) => event.prevented));
  assert.ok(type("]", "i").every((event) => event.prevented));
  assert.ok(type(",", "b").every((event) => event.prevented));
  assert.ok(press("v").prevented);
  assert.deepEqual(ran, [], "a page native ran against the tab page");
  assert.deepEqual(runs(), []);
  assert.equal(holder(), undefined, "a spent key kept the hold");
  press("j");
  assert.equal(pane.scrollTop, 10 * LINE_PIXELS, "the keys stopped working after a spent native");
});

test("a line key that only a site rule's tree adds is spent too, and the base tree's own natives still run", () => {
  const site_tree: ScopeTree = { children: { ...TREE.children, Q: "forward" }, line_keys: ["Q"] };
  const { press, type, runs, tab_browser, holder, pane } = setup({ written: state({ tree: { ...TREE, line_keys: [] }, address_trees: [{ sites: ["about:config"], tree: site_tree }] }) });
  (tab_browser as { currentURI?: unknown }).currentURI = { spec: "about:config" };
  assert.ok(press("Q").prevented);
  assert.deepEqual(runs(), [], "the site rule's line key went to the extension");
  assert.equal(holder(), undefined, "the site rule's line key held the window's keys");
  assert.ok(press("j").prevented);
  assert.equal(pane.scrollTop, 10 * LINE_PIXELS);
  assert.ok(type("g", "t").every((event) => event.prevented));
  assert.deepEqual(runs(), ["g t"]);
});

test("pagehide, mousedown, TabSelect, deactivate, stop_all and the window's unload each release the dialog's key hold and take the listeners down", () => {
  const ends: [string, (env: ReturnType<typeof setup>) => void][] = [
    ["pagehide", (env) => env.settings_events.fire("pagehide", key_event("pagehide"))],
    ["mousedown", (env) => env.fake.fire("mousedown")],
    ["TabSelect", (env) => env.fake.fire_tab_select()],
    ["deactivate", (env) => env.fake.fire("deactivate")],
    ["stop_all", (env) => (env.firefox.Services.desertfox_browser_module as unknown as { shut_down(): void }).shut_down()],
    ["unload", (env) => env.fake.close()],
  ];
  for (const [what, end] of ends) {
    const env = setup();
    env.press("g");
    assert.equal(env.holder(), "print_dialog", `${what}: no hold to release`);
    assert.deepEqual(env.listeners_left(), { mousedown: 1, deactivate: 1, pagehide: 1, tab_select: 1 }, `${what}: the sequence did not listen`);
    end(env);
    assert.equal(env.holder(), undefined, `${what} kept the key hold`);
    assert.deepEqual(env.listeners_left(), { mousedown: 0, deactivate: 0, pagehide: 0, tab_select: 0 }, `${what} left a listener`);
    env.fake.fire("keydown");
  }
});

test("a register typed before a line key does not open the command line either, and a register before another forward key still goes out", () => {
  const tree: ScopeTree = { ...TREE, register_keys: true };
  const { type, runs, holder } = setup({ written: state({ tree }) });
  for (const keys of [['"', "a", ":"], ['"', "a", "o"]]) {
    assert.ok(type(...keys).every((event) => event.prevented));
    assert.deepEqual(runs(), [], `${keys.join("")} went to the extension`);
    assert.equal(holder(), undefined, `${keys.join("")} held the window's keys`);
  }
  assert.ok(type('"', "a", "g", "t").every((event) => event.prevented));
  assert.deepEqual(runs(), ['" a g t']);
});

test("a window key in the settings or the preview is spent, ends a half-typed sequence and moves nothing, and outside the dialog it moves", () => {
  const window_keys = [{ key: "<A-h>", op: "pane.focus_toward", direction: "left" }];
  // The fake window's own files see it through another object than this feature does, which Firefox does not do. The core listens with this feature's.
  const core_patch = (source: string) => source.replace("        listen_window_keys(win);\n", "        listen_window_keys([...Services.wm.getEnumerator(null)][0]);\n");
  const { press, focus, preview, picker, pane, core, holder, main } = setup({ written: state({ window_keys }), core_patch });
  const moves: string[] = [];
  (core as unknown as { define_window_op(op: string, run: (win: unknown, direction: string) => unknown): void }).define_window_op("pane.focus_toward", (_win, direction) => (moves.push(direction), { ok: true }));
  for (const place of [picker, preview]) {
    focus(place);
    press("g");
    assert.equal(holder(), "print_dialog");
    const event = press("h", { altKey: true });
    assert.ok(event.prevented && !event.stopped);
    assert.equal(holder(), undefined, "the g before the chord still waits");
  }
  focus(picker);
  pane.scrollTop = 100;
  press("h", { altKey: true });
  press("g");
  assert.equal(pane.scrollTop, 100);
  assert.deepEqual(moves, []);
  focus(make_node(main, "input", {}));
  assert.ok(press("h", { altKey: true }).prevented);
  assert.deepEqual(moves, ["left"]);
});

// The print dialog of `setup` with Firefox's paginator beside the preview, over a tab of `principal`, with the page keys loaded. `navigate` is Firefox 161's (printPreviewPagination.js): it moves its own sheet first and then messages the preview browser.
function with_paginator({ principal = "https://example.org/", live = true, sheets = 7, sheet = 1, private_window = false } = {}) {
  const env = setup({ private_window, with_page_keys: true });
  Object.assign(env.tab_browser, { browsingContext: { currentWindowGlobal: { documentPrincipal: { spec: principal } } } });
  if (live) env.firefox.report(env.tab_browser, { inner: env.tab_browser.innerWindowID, listeners: 1, field: false });
  const asked: unknown[][] = [];
  const stack = env.preview.parentElement as Node;
  const paginator = make_node(env.main as never, "printpreview-pagination", { parentElement: stack, previewBrowser: env.preview, sheetCount: sheets, currentSheet: sheet });
  env.preview.isConnected = true;
  paginator.navigate = (...args: [number, number, unknown]) => {
    asked.push(args);
    paginator.currentSheet = Math.min(Math.max(1, (paginator.currentSheet as number) + args[0]), paginator.sheetCount as number);
    if (paginator.previewBrowser === undefined) throw new TypeError("this.previewBrowser is undefined");
  };
  (stack.children as Node[]).push(paginator);
  const set_rendering = (rendering: boolean) => void (stack.hasAttribute = (name: string) => name === "rendering" && rendering);
  set_rendering(false);
  const notices = () => ((env.firefox.read_holder("desertfox_browser_module_from_module") ?? []) as { kind?: string }[]).filter((message) => message.kind === "notice.show");
  const page_moves = () => env.firefox.sent_to_frames.filter(({ name }) => name.endsWith(":page-key") || name.endsWith(":position"));
  const focused = () => (env.main.commandDispatcher as { focusedElement: unknown }).focusedElement;
  return { ...env, paginator, stack, asked, set_rendering, notices, page_moves, focused };
}

test("]] and [[ move one sheet and a count moves that many, from the settings and the preview, over a web page, a locked page and the PDF viewer, and nothing else changes", () => {
  for (const [principal, live] of [["https://example.org/", true], ["about:support", false], ["resource://pdf.js/web/viewer.html", true], ["resource://pdf.js/web/viewer.html", false]] as const) {
    for (const place of ["picker", "preview"] as const) {
      const what = `${place} over ${principal}, live ${live}`;
      const env = with_paginator({ principal, live });
      env.focus(env[place]);
      assert.ok(env.type("]", "]").every((event) => event.prevented), what);
      assert.equal(env.paginator.currentSheet, 2, what);
      env.type("3", "]", "]");
      assert.equal(env.paginator.currentSheet, 5, what);
      env.type("2", "[", "[");
      assert.equal(env.paginator.currentSheet, 3, what);
      env.type("[", "[");
      assert.equal(env.paginator.currentSheet, 2, what);
      assert.deepEqual(env.asked, [...Array(4).fill([1, 0, 0]), ...Array(3).fill([-1, 0, 0])], what);
      assert.equal(env.focused(), env[place], `${what}: the focus moved`);
      assert.deepEqual([env.picker.value, env.pane.scrollTop, env.sent], ["pdf", 0, []], what);
      assert.deepEqual([env.notices(), env.runs(), env.page_moves()], [[], [], []], what);
      assert.equal(env.holder(), undefined, `${what}: the window's keys stay held`);
    }
  }
});

test("]] and [[ stop at the last and the first sheet, do nothing on one sheet, and a count calls the paginator 1,000 times at most", () => {
  const ends = with_paginator();
  ends.type("[", "[");
  assert.deepEqual(ends.asked, [], "[[ on the first sheet called the paginator");
  ends.type("2", "0", "]", "]");
  assert.equal(ends.paginator.currentSheet, 7);
  assert.equal(ends.asked.length, 6);
  ends.type("]", "]");
  assert.equal(ends.asked.length, 6, "]] on the last sheet called the paginator");
  const one = with_paginator({ sheets: 1 });
  one.type("]", "]", "[", "[");
  assert.deepEqual(one.asked, []);
  const many = with_paginator({ sheets: 5000 });
  many.type("9", "9", "9", "9", "]", "]");
  assert.equal(many.paginator.currentSheet, 1001);
  for (const env of [ends, one, many]) assert.deepEqual(env.notices(), []);
});

test("]] is spent and calls nothing while the preview is not there, not loaded, rendering, removed or of another shape, and an error in the paginator ends the sequence", () => {
  const breaks: [string, (env: ReturnType<typeof with_paginator>) => void][] = [
    ["no print-preview", (env) => void ((env.frame.parentElement as Node).children = [env.frame])],
    ["no paginator", (env) => void (env.stack.children = [env.preview])],
    ["no preview browser yet", (env) => void (env.paginator.previewBrowser = undefined)],
    ["a first render", (env) => (env.set_rendering(true), void (env.paginator.previewBrowser = undefined))],
    ["a render after a settings change", (env) => env.set_rendering(true)],
    ["a removed preview browser", (env) => void (env.preview.isConnected = false)],
    ["no sheet numbers", (env) => void Object.assign(env.paginator, { currentSheet: undefined, sheetCount: undefined })],
  ];
  for (const [what, break_it] of breaks) {
    const env = with_paginator();
    break_it(env);
    assert.ok(env.type("]", "]").every((event) => event.prevented), what);
    assert.deepEqual([env.asked, env.notices(), env.runs(), env.page_moves(), env.firefox.errors], [[], [], [], [], []], what);
    assert.equal(env.holder(), undefined, `${what}: the window's keys stay held`);
  }
  const renders = with_paginator();
  renders.set_rendering(true);
  renders.type("]", "]");
  renders.set_rendering(false);
  renders.type("]", "]");
  assert.equal(renders.paginator.currentSheet, 2, "a key after the render did not move");
  const throws = with_paginator();
  throws.paginator.navigate = () => {
    throw new Error("actor is gone");
  };
  assert.ok(throws.type("]", "]").every((event) => event.prevented));
  assert.equal(throws.holder(), undefined, "an error in the paginator kept the window's keys");
});

test("]] in a text field of the print settings types, and a dialog that closes or a tab that is switched to between its keys moves nothing", () => {
  const env = with_paginator();
  env.focus(env.field);
  assert.ok(env.type("]", "]").every((event) => !event.prevented));
  for (const [what, end] of [["dialog closing", () => env.settings_events.fire("pagehide", key_event("pagehide"))], ["tab switch", () => env.fake.fire_tab_select()]] as const) {
    env.focus(env.picker);
    env.press("]");
    end();
    assert.equal(env.holder(), undefined, what);
    env.focus(null);
    env.press("]");
    assert.deepEqual(env.asked, [], what);
  }
});

test("]] moves the dialog of its own window only, and in a private window too, where nothing is recorded", () => {
  const first = with_paginator();
  const second = with_paginator();
  first.type("]", "]");
  assert.deepEqual([first.asked.length, second.asked.length], [1, 0]);
  // A settings document whose frame sits in another window is no print dialog of this window.
  first.focus(null);
  (first.main.commandDispatcher as { focusedElement: unknown }).focusedElement = second.picker;
  assert.ok(first.type("]", "]").every((event) => !event.prevented));
  assert.deepEqual([first.asked.length, second.asked.length], [1, 0]);
  const hidden = with_paginator({ private_window: true });
  hidden.type("]", "]");
  assert.equal(hidden.paginator.currentSheet, 2);
  assert.deepEqual(((hidden.firefox.read_holder("desertfox_browser_module_from_module") ?? []) as { kind?: string }[]).filter((message) => ["macro.step", "notice.show", "run"].includes(message.kind ?? "")), []);
});
