// The grab mode of `;Gg` on locked pages (browser_module/sources/grab.js and its frame script, sources/grab_frame.js): the keys, every way out, and the drop on the user's Enter only.
import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { BROWSER_MODULE_PROTOCOL_VERSION, GRAB_KEY_OPS, MAX_GRAB_KEY_ROWS } from "../../src/shared/browser_module_protocol.ts";
import { BROWSER_MODULE_FROM_MODULE_STORAGE_KEY } from "../../src/shared/config/storage_keys.ts";
import { IME_ENABLED, create_firefox, key_event, source_of } from "./fake_firefox.ts";

const FILE = "desertfox-grab.js";
const PREFIX = "desertfox-browser-module:grab-";
const ATTRIBUTE = "desertfox-module-grab";
const plain = (value: unknown) => JSON.parse(JSON.stringify(value));

type Sent = { browser: unknown; name: string; data: Record<string, unknown> };
type Grab = { hold(win: unknown, browser: unknown, element: unknown): { ok: boolean; error?: string }; hold_remote(win: unknown, browser: unknown, inner: number): { ok: boolean; error?: string } };
type Core = { grab(): Grab; mode_owner(win: unknown): string | undefined; enter_mode(win: unknown, owner: string, leave: () => void): boolean; shut_down(): void };

// A page with its own event constructors and two elements, as the grab feature's drag test builds one. Each event the page gets is logged by type.
function page_of() {
  const log: string[] = [];
  const event_class = class {
    type: string;
    constructor(type: string, init: Record<string, unknown> = {}) {
      this.type = type;
      Object.assign(this, init);
    }
  };
  const view = { DragEvent: event_class, PointerEvent: event_class, MouseEvent: event_class, Event: event_class, DataTransfer: class { dropEffect = "none"; effectAllowed = "none"; } };
  const focus_listeners = new Set<(event: unknown) => void>();
  const doc: Record<string, unknown> = {
    defaultView: view,
    addEventListener: (type: string, listener: (event: unknown) => void) => void (type === "focusin" && focus_listeners.add(listener)),
    removeEventListener: (_type: string, listener: (event: unknown) => void) => void focus_listeners.delete(listener),
  };
  const node = (top: number, cancels: boolean) => {
    const element: Record<string, unknown> = {
      localName: "div",
      isConnected: true,
      ownerDocument: doc,
      getAttribute: (name: string) => (name === "draggable" ? "true" : null),
      querySelector: () => null,
      closest: () => element,
      getBoundingClientRect: () => ({ left: 0, top, width: 100, height: 20 }),
      dispatchEvent: (event: { type: string }) => (log.push(event.type), !(cancels && (event.type === "dragover" || event.type === "drop"))),
    };
    return element;
  };
  const source = node(0, false);
  const target = node(100, true);
  doc.elementFromPoint = (_x: number, y: number) => (y >= 50 ? target : source);
  doc.body = source;
  const focus = (element: unknown, composedTarget: unknown = element) => [...focus_listeners].forEach((listener) => listener({ type: "focusin", target: element, composedTarget }));
  return { source, target, log, doc, focus, focus_listeners };
}

const TEXT_FIELD = { localName: "input", type: "text" };
// A field in a shadow root: the document's listener sees the host as the target.
const FIELD_HOST = { localName: "moz-input-text" };

function world({ step }: { step?: number } = {}) {
  const firefox = create_firefox({ extra_files: { [FILE]: source_of(FILE) } });
  firefox.start_extension();
  const write = (patch: Record<string, unknown> = {}) => firefox.write_state({ v: BROWSER_MODULE_PROTOCOL_VERSION, enabled: true, keys: [], tabs: {}, ...(step !== undefined && { grab_step_px: step }), ...patch });
  write();
  const window = firefox.make_window();
  const a = window.add_tab();
  const b = window.add_tab();
  window.load();
  write();
  for (const tab of [a.tab, b.tab]) Object.assign(tab, { closing: false });
  window.select(a.tab);
  const win = vm.runInContext("this", window.win.context!) as unknown;
  const core = firefox.Services.desertfox_browser_module as unknown as Core;
  const ops = () => (firefox.sent_to_frames as Sent[]).filter((each) => each.name === PREFIX + "op").map((each) => plain(each.data));
  const notices = () => ((firefox.read_holder(BROWSER_MODULE_FROM_MODULE_STORAGE_KEY) ?? []) as { kind?: string; args?: Record<string, unknown> }[]).filter((each) => each.kind === "notice.show").map((each) => plain(each.args).notice as string);
  const type = (key: string, patch: Record<string, unknown> = {}) => window.press(key_event(key, { target: a.browser, originalTarget: a.browser, ...patch } as never));
  const in_mode = () => a.browser.getAttribute(ATTRIBUTE) === "10" && core.mode_owner(win) === "grab";
  const hold_remote = () => core.grab().hold_remote(win, a.browser, 10);
  return { firefox, window, win, a, b, core, write, ops, notices, type, in_mode, hold_remote };
}
type World = ReturnType<typeof world>;

test("a held source in a content process starts the mode: the frame script gets the start step, the bar shows GRAB, and the user reads the keys", () => {
  const w = world({ step: 24 });
  assert.deepEqual(plain(w.hold_remote()), { ok: true });
  assert.ok(w.in_mode());
  assert.deepEqual(w.ops(), [{ inner: 10, op: "start", step: 24 }]);
  assert.deepEqual(w.notices(), ["grab_keys"]);
  // A step off the ladder starts at the default.
  const odd = world({ step: 5 });
  odd.hold_remote();
  assert.deepEqual(odd.ops(), [{ inner: 10, op: "start", step: 3 }]);
});

test("h j k l move, [ and ] step, any other key goes to the page, and Enter drops: the notice waits for the frame script's answer", () => {
  const w = world();
  w.hold_remote();
  for (const key of ["h", "j", "k", "l", "[", "]"]) assert.ok(w.type(key).prevented, key);
  assert.deepEqual(w.ops().slice(1), [
    { inner: 10, op: "move", direction: "left" },
    { inner: 10, op: "move", direction: "down" },
    { inner: 10, op: "move", direction: "up" },
    { inner: 10, op: "move", direction: "right" },
    { inner: 10, op: "finer" },
    { inner: 10, op: "coarser" },
  ]);
  w.firefox.emit_message(PREFIX + "stepped", w.a.browser, { inner: 10, step: 6 });
  w.firefox.emit_message(PREFIX + "stepped", w.a.browser, { inner: 10, step: null });
  // Foreign input: another document, a step off the ladder and another tab show nothing.
  w.firefox.emit_message(PREFIX + "stepped", w.a.browser, { inner: 9, step: 6 });
  w.firefox.emit_message(PREFIX + "stepped", w.a.browser, { inner: 10, step: 7 });
  w.firefox.emit_message(PREFIX + "stepped", w.b.browser, { inner: 10, step: 6 });
  assert.deepEqual(w.notices(), ["grab_keys", "grab_step", "grab_step_range"]);
  assert.equal(w.type("x").prevented, false, "a key that is not the mode's reached the mode");
  assert.ok(w.in_mode());
  assert.ok(w.type("Enter").prevented);
  assert.equal(w.in_mode(), false);
  assert.deepEqual(w.ops().at(-1), { inner: 10, op: "drop" });
  assert.equal(w.notices().includes("grab_dropped"), false, "the notice came before the frame script dropped");
  w.firefox.emit_message(PREFIX + "ended", w.a.browser, { inner: 10, dropped: true });
  assert.equal(w.notices().at(-1), "grab_dropped");
});

test("a drop the frame script refused shows nothing, and a dropped answer for another document is dropped", () => {
  const w = world();
  w.hold_remote();
  w.type("Enter");
  w.firefox.emit_message(PREFIX + "ended", w.a.browser, { inner: 9, dropped: true });
  w.firefox.emit_message(PREFIX + "ended", w.a.browser, { inner: 10, dropped: false });
  assert.deepEqual(w.notices(), ["grab_keys"]);
});

test("only Enter drops: a key a script sent is not the user's, so it neither drops nor moves", () => {
  const w = world();
  w.hold_remote();
  const before = w.ops().length;
  for (const key of ["Enter", "j"]) assert.equal(w.type(key, { isTrusted: false }).prevented, false, key);
  assert.equal(w.ops().length, before);
  assert.ok(w.in_mode());
});

test("the copies of the protocol's grab key lists match it", () => {
  const source = source_of("sources/grab.js");
  assert.deepEqual(plain(vm.runInNewContext(/const GRAB_KEY_OPS = (\[[^\]]*\]);/.exec(source)![1]!)), GRAB_KEY_OPS);
  assert.equal(Number(/const MAX_GRAB_KEY_ROWS = (\d+);/.exec(source)![1]), MAX_GRAB_KEY_ROWS);
});

const REMAPPED = [
  { key: "w", op: "up" },
  { key: "a", op: "left" },
  { key: "s", op: "down" },
  { key: "d", op: "right" },
  { key: "-", op: "finer" },
  { key: "<C-m>", op: "drop" },
  { key: "q", op: "cancel" },
];

test("a remapped table from the state runs the mode: its keys move and drop, and the default keys it left out go to the page", () => {
  const w = world();
  w.write({ grab_keys: REMAPPED });
  w.hold_remote();
  for (const key of ["w", "a", "s", "d", "-"]) assert.ok(w.type(key).prevented, key);
  assert.deepEqual(w.ops().slice(1), [
    { inner: 10, op: "move", direction: "up" },
    { inner: 10, op: "move", direction: "left" },
    { inner: 10, op: "move", direction: "down" },
    { inner: 10, op: "move", direction: "right" },
    { inner: 10, op: "finer" },
  ]);
  for (const key of ["h", "j", "[", "Enter"]) assert.equal(w.type(key).prevented, false, `${key} is no longer the mode's`);
  assert.ok(w.in_mode());
  // A script's key is not the user's, so the remapped drop does not drop.
  assert.equal(w.type("m", { ctrlKey: true, isTrusted: false }).prevented, false);
  assert.ok(w.in_mode());
  assert.ok(w.type("m", { ctrlKey: true }).prevented);
  assert.equal(w.in_mode(), false);
  assert.deepEqual(w.ops().at(-1), { inner: 10, op: "drop" });
});

test("a remapped cancel puts the source back, and Escape always cancels", () => {
  for (const key of ["q", "Escape"]) {
    const w = world();
    w.write({ grab_keys: REMAPPED });
    w.hold_remote();
    assert.ok(w.type(key).prevented, key);
    assert.equal(w.in_mode(), false, key);
    assert.deepEqual(w.ops().at(-1), { inner: 10, op: "cancel" }, key);
  }
});

test("a malformed table keeps the fixed keys, and a row with an unknown op is skipped", () => {
  const bad: unknown[] = [
    "h",
    [{ key: "<Escape>", op: "drop" }],
    [{ key: "w", op: "up" }, { key: "w", op: "drop" }],
    [{ key: "a b", op: "up" }],
    [{ key: 5, op: "up" }],
    Array.from({ length: MAX_GRAB_KEY_ROWS + 1 }, (_, index) => ({ key: `<F${index}>`, op: "up" })),
  ];
  for (const grab_keys of bad) {
    const w = world();
    w.write({ grab_keys });
    w.hold_remote();
    assert.equal(w.type("w").prevented, false, JSON.stringify(grab_keys).slice(0, 60));
    assert.ok(w.type("j").prevented, JSON.stringify(grab_keys).slice(0, 60));
    assert.ok(w.type("Enter").prevented);
    assert.deepEqual(w.ops().slice(1), [{ inner: 10, op: "move", direction: "down" }, { inner: 10, op: "drop" }]);
  }
  const w = world();
  w.write({ grab_keys: [{ key: "w", op: "fling" }, { key: "x", op: "drop" }] });
  w.hold_remote();
  assert.equal(w.type("w").prevented, false, "a row with an op this module does not know");
  assert.equal(w.type("j").prevented, false, "a good table replaces the fixed one");
  assert.ok(w.type("x").prevented);
  assert.deepEqual(w.ops().at(-1), { inner: 10, op: "drop" });
});

test("a field that holds the focus at the pick starts no mode, and a field that takes the focus ends it", () => {
  const remote = world();
  remote.window.win.windowUtils.IMEStatus = IME_ENABLED;
  assert.deepEqual(plain(remote.hold_remote()), { ok: false, error: "A text field has the focus" });
  assert.equal(remote.core.mode_owner(remote.win), undefined);
  assert.deepEqual(remote.ops(), [{ inner: 10, op: "cancel" }], "the frame script did not let the source go");

  const local = world();
  const page = page_of();
  Object.assign(local.window.win.document, { activeElement: TEXT_FIELD });
  assert.deepEqual(plain(local.core.grab().hold(local.win, local.a.browser, page.source)), { ok: false, error: "A text field has the focus" });
  assert.deepEqual(page.log, [], "the source was pressed");

  const later = world({ step: 48 });
  const other = page_of();
  later.core.grab().hold(later.win, later.a.browser, other.source);
  other.focus({ localName: "button" });
  assert.ok(later.in_mode(), "a button taking the focus ended the mode");
  other.focus(FIELD_HOST, TEXT_FIELD);
  assert.equal(later.in_mode(), false, "a field in a shadow root did not end the mode");
  assert.equal(other.log.at(-1), "dragend");
  assert.equal(other.log.includes("drop"), false);
  assert.equal(other.focus_listeners.size, 0, "the focus listener is gone");
});

// Every way out ends the claim, the badge and the listeners, and puts the source back.
const EXITS: [string, (w: World) => void][] = [
  ["Escape", (w) => void w.type("Escape")],
  ["<C-[>", (w) => void w.type("[", { ctrlKey: true })],
  ["a tab switch", (w) => (w.window.select(w.b.tab), w.window.fire_tab_select())],
  ["a load in the tab", (w) => w.window.change_location(w.a.browser)],
  ["a new document before the mode heard of it", (w) => (Object.assign(w.a.browser, { innerWindowID: 11 }), void w.type("j"), Object.assign(w.a.browser, { innerWindowID: 10 }))],
  ["the window closing", (w) => w.window.close()],
  ["the state turning the module off", (w) => w.write({ enabled: false })],
  ["a new hello", (w) => w.firefox.start_extension()],
  ["the module shutting down", (w) => w.core.shut_down()],
  ["another mode taking the window", (w) => void w.core.enter_mode(w.win, "media", () => {})],
];
for (const [name, exit] of EXITS) {
  test(`after ${name} the mode takes no key, leaves nothing claimed and the frame script puts the source back`, () => {
    const w = world();
    w.hold_remote();
    exit(w);
    w.window.select(w.a.tab);
    assert.equal(w.a.browser.getAttribute(ATTRIBUTE), null, "the badge is gone");
    assert.notEqual(w.core.mode_owner(w.win), "grab");
    assert.equal(w.window.progress_listener_count(), 0, "the load listener is gone");
    assert.equal(w.ops().filter((op) => op.op === "cancel").length, 1, "the source was not put back once");
    assert.equal(w.ops().some((op) => op.op === "drop"), false);
    const before = w.ops().length;
    for (const key of ["j", "Enter"]) w.type(key);
    assert.equal(w.ops().length, before, "a key reached the ended mode");
  });
}

test("the frame script's own end (the page went away, the source left it) ends the mode with no message back, and an end for another tab or document is dropped", () => {
  const w = world();
  w.hold_remote();
  w.firefox.emit_message(PREFIX + "ended", w.b.browser, { inner: 10, dropped: false });
  w.firefox.emit_message(PREFIX + "ended", w.a.browser, { inner: 9, dropped: false });
  w.firefox.emit_message(PREFIX + "ended", w.a.browser, "gone");
  assert.ok(w.in_mode());
  w.firefox.emit_message(PREFIX + "ended", w.a.browser, { inner: 10, dropped: false });
  assert.equal(w.in_mode(), false);
  assert.equal(w.ops().filter((op) => op.op === "cancel").length, 0);
  assert.equal(w.window.progress_listener_count(), 0);
});

test("a hold answered after a tab switch or a load starts no mode and lets the source go", () => {
  const w = world();
  w.window.select(w.b.tab);
  assert.equal(w.hold_remote().ok, false);
  assert.equal(w.core.mode_owner(w.win), undefined);
  assert.deepEqual(w.ops(), [{ inner: 10, op: "cancel" }]);
  const late = world();
  assert.equal(late.core.grab().hold_remote(late.win, late.a.browser, 9).ok, false);
  assert.deepEqual(late.ops(), [{ inner: 9, op: "cancel" }]);
});

test("on a page of this process the mode drives the drag in chrome: the keys move it, Enter drops it where it is, Escape puts it back", () => {
  const w = world({ step: 48 });
  const page = page_of();
  assert.deepEqual(plain(w.core.grab().hold(w.win, w.a.browser, page.source)), { ok: true });
  assert.ok(w.in_mode());
  assert.deepEqual(page.log, ["pointerdown", "mousedown", "dragstart"]);
  w.type("j");
  assert.deepEqual(page.log.slice(3), ["dragenter", "dragover"], "a 48 px step did not reach the target");
  w.type("[");
  assert.deepEqual(w.notices(), ["grab_keys", "grab_step"]);
  w.type("Enter");
  assert.deepEqual(page.log.slice(-2), ["drop", "dragend"]);
  assert.equal(w.notices().at(-1), "grab_dropped");
  assert.equal(w.in_mode(), false);
  assert.deepEqual(w.ops(), [], "a page of this process got a frame script message");

  const back = world({ step: 48 });
  const other = page_of();
  back.core.grab().hold(back.win, back.a.browser, other.source);
  back.type("j");
  back.type("Escape");
  assert.equal(other.log.includes("drop"), false);
  assert.deepEqual(other.log.slice(-2), ["dragleave", "dragend"]);
});

test("on a page of this process the drop checks the source again at the Enter: a source gone from the page is put back with no notice", () => {
  const w = world({ step: 48 });
  const page = page_of();
  w.core.grab().hold(w.win, w.a.browser, page.source);
  w.type("j");
  page.source.isConnected = false;
  w.type("Enter");
  assert.equal(page.log.includes("drop"), false, "a source no longer on the page was dropped");
  assert.equal(w.notices().includes("grab_dropped"), false);
  assert.equal(w.in_mode(), false);
  // A hold on a tab that is no longer selected presses nothing.
  const late = world();
  const late_page = page_of();
  late.window.select(late.b.tab);
  assert.equal(late.core.grab().hold(late.win, late.a.browser, late_page.source).ok, false);
  assert.deepEqual(late_page.log, []);
});

// ---- The frame script, run alone with a page of its own.

function frame_child(firefox: World["firefox"], { shared_global = undefined as vm.Context | undefined, doc_shell = { messageManager: {} } as unknown } = {}) {
  const url = firefox.frame_scripts.find((each) => decodeURIComponent(each).includes(PREFIX));
  assert.ok(url, "the grab feature loads its frame script as text");
  const listeners = new Map<string, (message: { data: unknown }) => void>();
  const events = new Map<string, Set<(event: unknown) => void>>();
  const timers = new Map<number, () => void>();
  let next_timer = 0;
  const sent: { name: string; data: Record<string, unknown> }[] = [];
  const page = page_of();
  const document = page.doc as Record<string, unknown>;
  Object.assign(document, { visibilityState: "visible" });
  const content = { document, location: { href: "https://support.mozilla.org/list" }, windowGlobalChild: { innerWindowId: 10 } };
  const tab_scope = {
    ...(doc_shell !== undefined && { docShell: doc_shell }),
    content,
    ChromeUtils: { importESModule: () => ({ setTimeout: (run: () => void) => (timers.set(++next_timer, run), next_timer), clearTimeout: (id: number) => void timers.delete(id) }) },
    addMessageListener: (name: string, listener: (message: { data: unknown }) => void) => listeners.set(name, listener),
    sendAsyncMessage: (name: string, data: Record<string, unknown>) => sent.push({ name, data: plain(data) }),
    addEventListener: (type: string, listener: (event: unknown) => void) => (events.get(type) ?? events.set(type, new Set()).get(type)!).add(listener),
    removeEventListener: (type: string, listener: (event: unknown) => void) => void events.get(type)?.delete(listener),
  };
  // The tabs of one process share one global, and each frame script sees its own tab's names over it.
  const context = shared_global ?? vm.createContext({});
  const load = () => vm.runInContext(`(function (tab_scope) { with (tab_scope) { ${decodeURIComponent(url.slice(url.indexOf(",") + 1))} } })`, context)(tab_scope);
  load();
  type Routes = { hold(element: unknown): boolean };
  const filed = () => (context as unknown as { desertfox_grab_routes?: WeakMap<object, Routes> }).desertfox_grab_routes;
  const routes = (doc_shell as { messageManager?: object } | undefined)?.messageManager ? filed()?.get((doc_shell as { messageManager: object }).messageManager)! : (undefined as unknown as Routes);
  const op = (data: Record<string, unknown>) => listeners.get(PREFIX + "op")!({ data: { inner: 10, ...data } });
  const fire = (type: string, target: unknown = document, composedTarget: unknown = target) => [...(events.get(type) ?? [])].forEach((listener) => listener({ type, target, composedTarget }));
  const listening = () => [...events.values()].reduce((sum, set) => sum + set.size, 0);
  const ended = () => sent.filter((each) => each.name === PREFIX + "ended").map((each) => each.data);
  return { routes, context, load, filed, manager: (doc_shell as { messageManager?: object } | null)?.messageManager as object, op, fire, listening, ended, sent, page, content, timers };
}

test("the frame script presses on a hold, waits for chrome's start, then moves, steps and drops on chrome's ops", () => {
  const child = frame_child(world().firefox);
  assert.equal(child.routes.hold(child.page.source), true);
  assert.deepEqual(child.page.log, ["pointerdown", "mousedown", "dragstart"]);
  child.op({ op: "move", direction: "down" });
  assert.equal(child.page.log.length, 3, "a move before the start moved the source");
  child.op({ op: "start", step: 96 });
  child.op({ op: "move", direction: "down" });
  child.op({ op: "move", direction: "sideways" });
  assert.deepEqual(child.page.log.slice(3), ["dragenter", "dragover"]);
  child.op({ op: "finer" });
  assert.deepEqual(child.sent.at(-1), { name: PREFIX + "stepped", data: { inner: 10, step: 48 } });
  child.op({ op: "drop", inner: 9 });
  assert.equal(child.page.log.includes("drop"), false, "an op for another document dropped");
  child.op({ op: "drop" });
  assert.deepEqual(child.page.log.slice(-2), ["drop", "dragend"]);
  assert.deepEqual(child.ended(), [{ inner: 10, dropped: true }]);
  assert.equal(child.listening(), 0);
  assert.equal(child.timers.size, 0);
});

test("tabs of one process each file their own routes, a second load replaces only that tab's, and a tab with no docShell files none", () => {
  const first_tab = frame_child(world().firefox);
  const shared = first_tab.context;
  const newer_tab = frame_child(world().firefox, { shared_global: shared });
  const older_routes = first_tab.routes;
  assert.equal(first_tab.filed()!.get(first_tab.manager), older_routes, "a newer tab dropped the older tab's routes");
  assert.notEqual(older_routes, newer_tab.routes, "the newer tab overwrote the older tab's routes");
  // The older tab still holds its own page after the newer one loaded, and after the newer one closed.
  assert.equal(older_routes.hold(first_tab.page.source), true);
  assert.equal(newer_tab.routes.hold(first_tab.page.source), false, "a tab pressed an element of another tab's page");
  first_tab.op({ op: "cancel" });
  // A double load of the same tab files fresh routes under the same key.
  first_tab.load();
  assert.notEqual(first_tab.filed()!.get(first_tab.manager), older_routes);
  // A docShell-less tab files nothing and throws nothing.
  const lost = frame_child(world().firefox, { shared_global: shared, doc_shell: null });
  assert.equal(lost.routes, undefined);
});

test("the frame script puts the source back on a cancel, a page that hides or goes away, a source that left the page and a start that never came", () => {
  const ends: [string, (child: ReturnType<typeof frame_child>) => void][] = [
    ["a cancel", (child) => child.op({ op: "cancel" })],
    ["a page hide", (child) => child.fire("pagehide")],
    ["a hidden page", (child) => ((child.page.doc as Record<string, unknown>).visibilityState = "hidden", child.fire("visibilitychange"))],
    ["a source that left the page", (child) => ((child.page.source.isConnected = false), child.op({ op: "drop" }))],
    ["a new document", (child) => ((child.content.windowGlobalChild.innerWindowId = 11), child.op({ op: "drop" }))],
    ["a start that never came", (child) => [...child.timers.values()][0]!()],
    ["a text field taking the focus", (child) => (child.fire("focusin", { localName: "button" }), child.fire("focusin", FIELD_HOST, TEXT_FIELD))],
  ];
  for (const [name, end] of ends) {
    const child = frame_child(world().firefox);
    child.routes.hold(child.page.source);
    if (name !== "a start that never came") child.op({ op: "start", step: 3 });
    end(child);
    assert.equal(child.page.log.includes("drop"), false, name);
    assert.equal(child.page.log.at(-1), "dragend", name);
    assert.deepEqual(child.ended(), [{ inner: 10, dropped: false }], name);
    assert.equal(child.listening(), 0, name);
    child.op({ op: "drop" });
    assert.equal(child.ended().length, 1, `${name}: an op after the end acted`);
  }
  // A frame's own page hide leaves the drag.
  const child = frame_child(world().firefox);
  child.routes.hold(child.page.source);
  child.fire("pagehide", {});
  assert.deepEqual(child.ended(), []);
});

test("the frame script holds only an element of its own page", () => {
  const child = frame_child(world().firefox);
  const stranger = { ...page_of().source };
  assert.equal(child.routes.hold(stranger), false);
  assert.equal(child.listening(), 0);
});

test("a which_key row shows the grab list and the mode goes on, and the key goes to the page when nothing draws or no row names it", () => {
  for (const draws of [true, false]) {
    const w = world();
    const asked: unknown[] = [];
    (w.core as unknown as { watch_root_list(fn: (win: unknown, shown: boolean, which?: string) => boolean): void }).watch_root_list((_win, shown, which) => (shown && asked.push(which), draws));
    w.write({ grab_keys: [...REMAPPED, { key: "?", op: "which_key" }] });
    w.hold_remote();
    assert.equal(w.type("?").prevented, draws);
    assert.deepEqual(asked, ["keymap:grab"]);
    assert.ok(w.in_mode());
  }
  const older = world();
  older.hold_remote();
  assert.equal(older.type("?").prevented, false);
});
