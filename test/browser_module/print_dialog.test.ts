// The print dialog feature (browser_module/desertfox-print-dialog.js) in a fake browser window with a print dialog box: its settings frame and its preview.
// It drives the surface checks that must fail closed, Enter that is never taken, the scroll targets, the stand-backs (a menu, another holder, a field) and the tab's modes.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BROWSER_MODULE_PROTOCOL_VERSION } from "../../src/shared/browser_module_protocol.ts";
import type { ScopeTree } from "../../src/shared/browser_module_protocol.ts";
import { COMMANDS_FILE, create_firefox, key_event, source_of } from "./fake_firefox.ts";
import type { FakeEvent } from "./fake_firefox.ts";

const PRINT_FILE = "desertfox-print-dialog.js";
const PRINT_URL = "chrome://global/content/print.html";
const LINE_PIXELS = 5;

const TREE: ScopeTree = {
  children: {
    j: { native: "scroll.lines", args: { count: 10 }, count_rule: "repeat" },
    k: { native: "scroll.lines", args: { count: -10 }, count_rule: "repeat" },
    G: { native: "scroll.to", args: { percent: 100, axis: "y" } },
    g: { children: { g: { native: "scroll.to", args: { percent: 0, axis: "y" } }, B: "forward", t: "forward" } },
    i: { native: "mode.insert", args: {} },
    "<C-v>": { native: "mode.pass_next", args: {} },
    "<Enter>": "forward",
    ":": "forward",
    o: "forward",
  },
  hint_keys: ["f"],
  line_keys: [":", "o"],
};
const state = (patch: Record<string, unknown> = {}) => ({ v: BROWSER_MODULE_PROTOCOL_VERSION, enabled: true, keys: [], tabs: {}, tree: TREE, chrome_hint_keys: [["g", "B"]], ...patch });

type Listener = (event: FakeEvent) => void;
type Node = { localName: string; id: string; [name: string]: unknown };
function make_target() {
  const listeners = new Map<string, Set<Listener>>();
  return {
    addEventListener: (type: string, listener: Listener) => void listeners.set(type, (listeners.get(type) ?? new Set()).add(listener)),
    removeEventListener: (type: string, listener: Listener) => void listeners.get(type)?.delete(listener),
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
function setup({ written = state() as unknown, system = true, dialog_frame = true, remote = true, beside = true } = {}) {
  const firefox = create_firefox({ extra_files: { [PRINT_FILE]: source_of(PRINT_FILE), [COMMANDS_FILE]: source_of(COMMANDS_FILE) } });
  firefox.Services.ww = { registerNotification: () => undefined, unregisterNotification: () => undefined };
  firefox.start_extension();
  if (written !== null) firefox.write_state(written);
  const fake = firefox.make_window();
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
  return { firefox, fake, win, main, settings, frame, preview, pane, picker, field, body, focus, press, type, core, sent, runs, tab_browser };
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

test("gB and f in the settings call the lent print starts, with a walk and with none, and never reach the extension", () => {
  const walked = setup();
  const started = lend_starts(walked.core);
  assert.ok(walked.type("g", "B").every((event) => event.prevented));
  assert.ok(walked.press("f").prevented);
  assert.deepEqual(started, [{ kind: "print", keys: "g B" }, { kind: "page", keys: "f" }]);
  assert.deepEqual(walked.runs(), []);
  const no_tree = setup({ written: state({ tree: undefined }) });
  const fallback = lend_starts(no_tree.core);
  assert.ok(no_tree.type("g", "B").every((event) => event.prevented));
  assert.deepEqual(fallback, [{ kind: "print", keys: "g B" }]);
  assert.equal(no_tree.press("j").prevented, false, "a key off the binding was taken with no walk");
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
