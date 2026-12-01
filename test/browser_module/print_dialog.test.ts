// The print dialog feature (browser_module/desertfox-print-dialog.js) in a fake browser window with a print dialog box: its settings frame and its preview.
// It drives the surface checks that must fail closed, Enter that is never taken, the scroll targets, the stand-backs (a menu, another holder, a field) and the tab's modes.
// The last tests move the pane focus between the two, with the window keys and the pane calls of desertfox-panes.js.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BROWSER_MODULE_PROTOCOL_VERSION } from "../../src/shared/browser_module_protocol.ts";
import type { ScopeTree } from "../../src/shared/browser_module_protocol.ts";
import { COMMANDS_FILE, CORE_FILE, create_firefox, key_event, source_of } from "./fake_firefox.ts";
import type { FakeEvent } from "./fake_firefox.ts";

const PRINT_FILE = "desertfox-print-dialog.js";
const PANES_FILE = "desertfox-panes.js";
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
function setup({ written = state() as unknown, system = true, dialog_frame = true, remote = true, beside = true, private_window = false, with_page_keys = false, core_patch = (source: string) => source, with_panes = false, private_access = false } = {}) {
  const firefox = create_firefox({ extra_files: { ...(with_panes && { [PANES_FILE]: source_of(PANES_FILE) }), [PRINT_FILE]: source_of(PRINT_FILE), [COMMANDS_FILE]: source_of(COMMANDS_FILE), ...(with_page_keys && { [PAGE_KEYS_FILE]: source_of(PAGE_KEYS_FILE) }) }, patch_source: (name, source) => (name === CORE_FILE ? core_patch(source) : source) });
  firefox.Services.ww = { registerNotification: () => undefined, unregisterNotification: () => undefined };
  firefox.start_extension({ private_access });
  if (written !== null) firefox.write_state(written);
  const fake = firefox.make_window({ private_window });
  const { tab, browser: tab_browser } = fake.add_tab();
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
  return { settings_events, holder, listeners_left, firefox, fake, win, main, settings, frame, preview, pane, picker, field, body, focus, press, type, core, sent, runs, root, print_preview, stack, tab, tab_browser };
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

// The fake window's own files see it through another object than this feature does, which Firefox does not do. The core listens with this feature's.
const CORE_PATCH = (source: string) => source.replace("        listen_window_keys(win);\n", "        listen_window_keys([...Services.wm.getEnumerator(null)][0]);\n");
const WINDOW_KEYS = [["<A-h>", "left"], ["<A-j>", "down"], ["<A-k>", "up"], ["<A-l>", "right"]].map(([key, direction]) => ({ key, op: "pane.focus_toward", direction }));
const OK = { ok: true };
const refused = (error: string) => ({ ok: false, error });

// The dialog of `setup` open over the selected tab: the sidebar panel, the preview and the settings, from left to right. A focus call moves the focus and fires focusin, and a settings document the focus left forgets its control, as in Firefox.
function pane_world(options: Parameters<typeof setup>[0] = {}) {
  const env = setup({ written: state({ window_keys: WINDOW_KEYS }), core_patch: CORE_PATCH, with_panes: true, ...options });
  const { firefox, win, main, settings, body, frame, print_preview, stack, preview, picker, field, tab, tab_browser, root } = env;
  const calls: string[] = [];
  const place = (node: object, left: number, right: number, top = 80) => void Object.assign(node, { getBoundingClientRect: () => ({ left, top, width: right - left, height: 600 }) });
  const take_focus = (node: Node) => {
    if (node.disabled === true) return;
    if (node.ownerDocument === main) settings.activeElement = body;
    env.focus(node);
    root.fire("focusin", key_event("focusin"));
  };
  for (const node of [frame, preview, picker, field]) node.focus = () => take_focus(node);
  const sidebar_box = make_node(main, "vbox");
  const sidebar_browser = make_node(main, "browser", { parentElement: sidebar_box, isRemoteBrowser: true });
  sidebar_browser.focus = () => (calls.push("sidebar"), take_focus(sidebar_browser));
  Object.assign(sidebar_box, { contains: (node: unknown) => node === sidebar_browser });
  Object.assign(print_preview, { contains: (node: unknown) => node === stack || node === preview });
  Object.assign(frame, { closest: (selector: string) => (selector === ".dialogFrame" ? frame : null) });
  Object.assign(tab_browser, { ownerDocument: main, focus: () => (calls.push("page"), take_focus(tab_browser as unknown as Node)) });
  for (const [node, left, right] of [[sidebar_box, 0, 180], [tab_browser, 180, 1720], [print_preview, 190, 1400], [frame, 1400, 1700]] as const) place(node, left, right);
  Object.assign(settings, { getElementById: (id: string) => (id === "printer-picker" ? picker : null) });
  Object.assign(main, { getElementById: (id: string) => (id === "sidebar-box" ? sidebar_box : null) });
  firefox.module_exports = { DevToolsShim: { isInitialized: () => false, getToolboxForTab: () => null } };
  Object.assign(win, { SidebarController: { isOpen: true, launcherVisible: false, browser: sidebar_browser, toggle: async () => undefined }, RTL_UI: false });
  Object.assign((win as { windowUtils: object }).windowUtils, { toScreenRect: (x: number, y: number, width: number, height: number) => ({ x, y, width, height }) });
  (firefox.Services as Record<string, unknown>).focus = { activeWindow: win };
  const dialogs: { _frame: unknown; _isClosing?: boolean }[] = [{ _frame: frame }];
  Object.assign(tab_browser, { tabDialogBox: { getTabDialogManager: () => ({ dialogs }), focus: () => void calls.push("prompt") } });
  tab_browser.setAttribute("tabDialogShowing", "true");
  const close_dialog = () => {
    dialogs.length = 0;
    tab_browser.removeAttribute("tabDialogShowing");
    frame.contentDocument = null;
  };
  const focused = () => (main.commandDispatcher as { focusedElement: Node | null }).focusedElement;
  const alt = (key: string) => env.press(key, { altKey: true });
  // The chord, and where the focus is after it.
  const after = (key: string) => (assert.ok(alt(key).prevented, key), focused());
  let next_id = 0;
  const toward = (direction: string) => ask("pane.focus_toward", { direction });
  const ask = async (kind: string, args: Record<string, unknown>) => {
    const id = `p${next_id++}`;
    firefox.extension_writes("desertfox_browser_module_from_extension", [{ v: 1, id, kind, args, sent_at: Date.now() }]);
    for (let turn = 0; turn < 5; turn++) await new Promise((resolve) => setImmediate(resolve));
    const reply = ((firefox.read_holder("desertfox_browser_module_from_module") ?? []) as { reply_to?: string; ok: boolean; error?: string }[]).find((each) => each.reply_to === id);
    assert.ok(reply, "no reply");
    return { ok: reply.ok, ...(reply.error !== undefined && { error: reply.error }) };
  };
  const notices = () => ((firefox.read_holder("desertfox_browser_module_from_module") ?? []) as { kind?: string; args: { notice: string } }[]).filter(({ kind }) => kind === "notice.show").map(({ args }) => args.notice);
  return { ...env, calls, take_focus, sidebar_box, sidebar_browser, dialogs, close_dialog, focused, alt, after, ask, toward, notices, place };
}

test("the print preview and settings are panes beside the sidebar, for the pane calls and the window keys, and the covered page is none", async () => {
  const called = pane_world();
  for (const [direction, at] of [["left", called.preview], ["left", called.sidebar_browser], ["right", called.preview], ["right", called.picker]] as const) {
    assert.deepEqual(await called.toward(direction), OK);
    assert.equal(called.focused(), at);
  }
  assert.deepEqual(await called.toward("right"), refused("Nothing to focus on the right"));
  assert.deepEqual(await called.toward("down"), refused("Nothing to focus below"));
  const pressed = pane_world();
  assert.deepEqual(["h", "h", "l", "l", "l", "j"].map(pressed.after), [pressed.preview, pressed.sidebar_browser, pressed.preview, pressed.picker, pressed.picker, pressed.picker]);
  assert.deepEqual(pressed.notices(), ["pane_none_right", "pane_none_down"]);
  assert.deepEqual(pressed.calls, ["sidebar"], "no call for the page or a prompt");
});

test("a resize from the print settings, the preview or a toolbar over them is refused, as Firefox fixes their size", async () => {
  const { ask, take_focus, preview, picker, main } = pane_world();
  for (const node of [picker, preview, make_node(main, "toolbarbutton")]) {
    take_focus(node);
    assert.deepEqual(await ask("pane.resize_focused", { axis: "width", steps: 1 }), refused("Firefox fixes this width"));
    assert.deepEqual(await ask("pane.resize_focused", { axis: "height", steps: -1 }), refused("Firefox fixes this height"));
  }
});

test("the settings take the focus on the control that had it last, else on the printer drop-down, else on their frame", () => {
  const world = pane_world();
  const { after, take_focus, field, preview, picker, frame, focused } = world;
  take_focus(field);
  assert.equal(after("h"), preview);
  assert.equal(after("l"), field);
  // A click, and not a pane key, takes the focus to the preview.
  take_focus(picker);
  take_focus(field);
  take_focus(preview);
  assert.equal(after("l"), field);
  after("h");
  field.disabled = true;
  assert.equal(after("l"), picker);
  after("h");
  picker.disabled = true;
  after("l");
  assert.equal(focused(), frame);
  assert.deepEqual(world.notices(), []);
});

test("in a text field of the settings the chord moves and types nothing, and a held chord moves once", () => {
  const { alt, take_focus, field, preview, focused, press } = pane_world();
  take_focus(field);
  const event = alt("h");
  assert.ok(event.prevented && !event.stopped, "the menu bar must see the key");
  assert.equal(focused(), preview);
  assert.ok(press("h", { altKey: true, repeat: true }).prevented);
  assert.equal(focused(), preview);
});

test("a window key ends a half-typed sequence in the dialog and then moves", () => {
  const { press, after, preview, holder, sent } = pane_world();
  press("g");
  assert.equal(holder(), "print_dialog");
  assert.equal(after("h"), preview);
  assert.equal(holder(), undefined);
  press("g");
  assert.deepEqual(sent, [], "the g before the chord still waits");
});

test("a hint session and an open drop-down list keep the window's keys, so the chord is spent and moves nothing", () => {
  const { after, picker, core, win, settings } = pane_world();
  core.hold_keys(win, "chrome_hints");
  assert.equal(after("h"), picker);
  core.release_keys(win, "chrome_hints");
  let labels = true;
  (core as unknown as { on_window_key(fn: () => boolean): void }).on_window_key(() => labels);
  assert.equal(after("h"), picker, "labels over the dialog");
  labels = false;
  make_node(settings, "menupopup", { state: "open", getAttribute: () => null });
  settings.querySelectorAll = (selector: string) => (selector.includes("menupopup") ? settings.nodes.filter((node) => node.localName === "menupopup") : []);
  assert.equal(after("h"), picker, "an open list");
});

test("a dialog that closed or began to close after the key is no pane, and the page is one again", async () => {
  const closed = pane_world();
  closed.take_focus(closed.sidebar_browser);
  closed.calls.length = 0;
  closed.close_dialog();
  assert.deepEqual(await closed.toward("right"), OK);
  assert.deepEqual(closed.calls, ["page"]);
  const closing = pane_world();
  closing.dialogs[0]!._isClosing = true;
  assert.equal(closing.after("h"), closing.picker, "a prompt that closes still spends the chord");
  closing.take_focus(closing.sidebar_browser);
  assert.deepEqual(await closing.toward("right"), OK);
  assert.deepEqual(closing.calls, ["prompt"]);
});

test("a dialog stack that Firefox hid and kept is no pane", async () => {
  const { take_focus, sidebar_browser, tab_browser, toward, calls } = pane_world();
  tab_browser.removeAttribute("tabDialogShowing");
  take_focus(sidebar_browser);
  assert.deepEqual(await toward("right"), OK);
  assert.deepEqual(calls, ["page"]);
});

test("a dialog that closes as the move focuses it refuses, and the error reaches the user", async () => {
  const { take_focus, sidebar_browser, preview, close_dialog, toward, after, notices, dialogs, frame, tab_browser, settings } = pane_world();
  take_focus(sidebar_browser);
  preview.focus = close_dialog;
  assert.deepEqual(await toward("right"), refused("The print dialog did not take the focus"));
  Object.assign(frame, { contentDocument: settings });
  dialogs.push({ _frame: frame });
  tab_browser.setAttribute("tabDialogShowing", "true");
  assert.equal(after("l"), sidebar_browser);
  assert.deepEqual(notices(), ["pane_stayed"]);
});

test("a dialog that is not the print dialog, or waits behind another, gives no pane, and the chord is spent", () => {
  for (const [what, change] of [
    ["a login in front", (world) => void world.dialogs.unshift({ _frame: { contentDocument: { documentURI: "chrome://global/content/commonDialog.xhtml" } } })],
    ["a page's own print.html", (world) => void (world.settings.nodePrincipal = { isSystemPrincipal: false })],
    ["no manager", (world) => void Object.assign(world.tab_browser, { tabDialogBox: {} })],
    ["a window's own prompt", (world) => void Object.assign(world.win, { gDialogBox: { isOpen: true } })],
  ] as [string, (world: ReturnType<typeof pane_world>) => void][]) {
    const world = pane_world();
    change(world);
    assert.equal(world.after("h"), world.picker, what);
    world.take_focus(world.sidebar_browser);
    assert.equal(world.after("l"), world.sidebar_browser, `${what}, from the sidebar`);
  }
});

test("a prompt in the sidebar keeps the chord while the print dialog is open too", () => {
  const { after, focus, main } = pane_world();
  const prompt: Node = make_node(main, "browser", { closest: (selector: string) => (selector === ".dialogFrame" ? prompt : null) });
  focus(prompt);
  // Toward the preview: the move would start at the settings, as the prompt has no place of its own.
  assert.equal(after("h"), prompt);
});

test("a preview of another version or one that does not show yet is no pane, and the settings are one alone", () => {
  for (const change of [(world: ReturnType<typeof pane_world>) => void Object.assign(world.stack, { getAttribute: () => "selection" }), (world: ReturnType<typeof pane_world>) => void (world.stack.children = [])]) {
    const world = pane_world();
    change(world);
    assert.equal(world.after("h"), world.sidebar_browser);
    assert.equal(world.after("l"), world.picker);
  }
});

test("with the focus nowhere the move starts from the settings", () => {
  const { after, focus, preview } = pane_world();
  focus(null);
  assert.equal(after("h"), preview);
});

test("after a switch to another tab its page is the pane, and the dialog of the first tab is none", async () => {
  const { fake, main, take_focus, sidebar_browser, calls, toward, preview, focused, tab } = pane_world();
  const other = fake.add_tab();
  Object.assign(other.browser, { ownerDocument: main, focus: () => void calls.push("other page"), getBoundingClientRect: () => ({ left: 180, top: 80, width: 1540, height: 600 }) });
  fake.select(other.tab);
  take_focus(sidebar_browser);
  calls.length = 0;
  assert.deepEqual(await toward("right"), OK);
  assert.deepEqual(calls, ["other page"]);
  fake.select(tab);
  assert.deepEqual(await toward("right"), OK);
  assert.equal(focused(), preview);
});

test("in a split view the dialog over one tab is beside the page of the other, and a move to it selects its tab", async () => {
  const { fake, win, main, tab, take_focus, place, toward, focused, picker, calls } = pane_world();
  const other = fake.add_tab();
  Object.assign(other.browser, { ownerDocument: main, focus: () => (calls.push("other page"), take_focus(other.browser as unknown as Node)) });
  place(other.browser, 1720, 2400);
  for (const each of [tab, other.tab]) Object.assign(each, { splitview: { tabs: [tab, other.tab] } });
  let selected: unknown = other.tab;
  fake.select(other.tab);
  Object.defineProperty((win as { gBrowser: object }).gBrowser, "selectedTab", { get: () => selected, set: (each: typeof tab) => ((selected = each), fake.select(each)) });
  take_focus(other.browser as unknown as Node);
  assert.deepEqual(await toward("left"), OK);
  assert.equal(focused(), picker);
  assert.equal(selected, tab);
  assert.deepEqual(await toward("right"), OK);
  assert.equal(focused() as unknown, other.browser);
  assert.equal(selected, other.tab);
  assert.deepEqual(calls, ["other page"]);
});

test("the docked DevTools of the tab under the dialog stays a pane below it", async () => {
  const { firefox, main, tab, sidebar_box, take_focus, place, toward, focused, preview, picker } = pane_world();
  const tools = make_node(main, "iframe");
  place(tools, 180, 1720, 680);
  Object.assign(tab, { linkedPanel: "panel-a" });
  const by_id: Record<string, unknown> = { "sidebar-box": sidebar_box, "panel-a": { querySelector: () => tools } };
  Object.assign(main, { getElementById: (id: string) => by_id[id] ?? null });
  firefox.module_exports = { DevToolsShim: { isInitialized: () => true, getToolboxForTab: () => ({ hostType: "bottom", currentToolId: "inspector", focusTool: () => take_focus(tools) }) } };
  // Both lie above DevTools, so the way back goes to the one left last.
  for (const from of [preview, picker]) {
    take_focus(from);
    assert.deepEqual(await toward("down"), OK);
    assert.equal(focused(), tools);
    assert.deepEqual(await toward("up"), OK);
    assert.equal(focused(), from);
  }
});

test("a dialog of another window is no pane of this one, and only the window with the focus moves", async () => {
  const { win, firefox, toward, focused, picker, preview, alt, core } = pane_world();
  const panes = (core as unknown as { print_panes(win: unknown, browser: unknown): unknown[] | undefined }).print_panes;
  const browser = (win as { gBrowser: { selectedBrowser: unknown } }).gBrowser.selectedBrowser;
  assert.equal(panes(win, browser)?.length, 2);
  const other_document = make_document("chrome://browser/content/browser.xhtml", {});
  assert.equal(panes({ ...win, document: other_document }, browser), undefined);
  (firefox.Services as Record<string, unknown>).focus = { activeWindow: null };
  assert.deepEqual(await toward("left"), refused("No Firefox window has the focus"));
  assert.ok(alt("h").prevented);
  assert.equal(focused(), picker);
  (firefox.Services as Record<string, unknown>).focus = { activeWindow: win };
  assert.deepEqual(await toward("left"), OK);
  assert.equal(focused(), preview);
});

test("in a private window the panes move only where DesertFox may run", async () => {
  const barred = pane_world({ private_window: true });
  assert.equal(barred.alt("h").prevented, false);
  assert.deepEqual(await barred.toward("left"), refused("DesertFox may not run in this private window"));
  assert.equal(barred.focused(), barred.picker);
  const allowed = pane_world({ private_window: true, private_access: true });
  assert.equal(allowed.after("h"), allowed.preview);
});

test("the tab's ignore and pass-next modes keep the chord in the dialog, and insert mode does not", () => {
  const ignored = pane_world({ written: state({ window_keys: WINDOW_KEYS, tabs: { 1: { mode: "ignore", live: true } } }) });
  assert.equal(ignored.alt("h").prevented, false);
  ignored.take_focus(ignored.preview);
  assert.equal(ignored.alt("l").prevented, false);
  assert.equal(ignored.focused(), ignored.preview);
  const other_tab = pane_world({ written: state({ window_keys: WINDOW_KEYS, tabs: { 7: { mode: "ignore", live: true } } }) });
  assert.equal(other_tab.after("h"), other_tab.preview);
  const passing = pane_world();
  passing.press("v", { ctrlKey: true });
  assert.equal(passing.alt("h").prevented, false);
  assert.equal(passing.after("h"), passing.preview);
  const inserting = pane_world();
  inserting.press("i");
  assert.equal(inserting.after("h"), inserting.preview);
});

test("a shut down takes the focus listener away", () => {
  const { root, core } = pane_world();
  assert.equal(root.count("focusin"), 1);
  (core as unknown as { shut_down(): void }).shut_down();
  assert.equal(root.count("focusin"), 0);
});

// The print dialog of `setup` with Firefox's paginator beside the preview, over a tab of `principal`, with the page keys loaded. `navigate` is Firefox 161's (printPreviewPagination.js): it moves its own sheet first and then messages the preview browser.
function with_paginator({ principal = "https://example.org/", live = true, sheets = 7, sheet = 1, private_window = false } = {}) {
  const env = setup({ private_window, private_access: private_window, with_page_keys: true });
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
