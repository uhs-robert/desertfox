// The context menu feature (browser_module/desertfox-context-menu.js): which frames the request may name, what it refuses before and after the process answers, and the process script that sends the event.
import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { BROWSER_MODULE_PROTOCOL_VERSION, CONTEXT_MENU_UNCONFIRMED, has_hello_feature } from "../../src/shared/browser_module_protocol.ts";
import { BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY, BROWSER_MODULE_FROM_MODULE_STORAGE_KEY } from "../../src/shared/config/storage_keys.ts";
import { create_firefox, source_of } from "./fake_firefox.ts";

const FILE = "desertfox-context-menu.js";
const PREFIX = "desertfox-browser-module:context-menu-";
type Reply = { ok: boolean; error?: string };
type Principal = { isSystemPrincipal: boolean; addonId?: string | null; spec: string };
type Context = { id: number; top?: Context; isDiscarded: boolean; currentWindowGlobal: { documentPrincipal: Principal | null; innerWindowId: number; domProcess: { osPid: number } } | null };
const HOLDER = { osPid: 4242 };
const OWN_ADDON = { isSystemPrincipal: false, addonId: "desertfox@uhs-robert", spec: "moz-extension://own/newtab.html" };

const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
const web: Principal = { isSystemPrincipal: false, addonId: null, spec: "https://example.test/" };
const SYSTEM: Principal = { isSystemPrincipal: true, addonId: null, spec: "[System Principal]" };
const REFUSED = {
  gone_tab: "The tab that asked is gone",
  not_now: "The browser module may not act in this window",
  switched: "The tab that asked is no longer selected",
  gone_frame: "The frame is gone",
  changed: "The frame changed",
  outside: "The point is outside the frame",
  protected: "Firefox protects this page",
  failed: "Firefox did not take the event",
  silent: CONTEXT_MENU_UNCONFIRMED,
};
const refused = (error: string): Reply => ({ ok: false, error });

function world({ private_window = false, private_access = false } = {}) {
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
  const tracker = (window.win as unknown as { ChromeUtils: { importESModule(url: string): { ExtensionParent: { apiManager: { global: { tabTracker: { getId(tab: unknown): number } } } } } } }).ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs").ExtensionParent.apiManager.global.tabTracker;
  const ids = { a: tracker.getId(a.tab), b: tracker.getId(b.tab) };

  // The browsing contexts Firefox holds, by id. Tab a shows the top context 5 and its frame 9, tab b a context of its own.
  const contexts = new Map<number, Context>();
  const make = (id: number, top: Context | undefined, principal: Principal | null = web, inner = id * 10): Context => {
    const made: Context = { id, isDiscarded: false, currentWindowGlobal: { documentPrincipal: principal, innerWindowId: inner, domProcess: HOLDER } };
    made.top = top ?? made;
    contexts.set(id, made);
    return made;
  };
  const top = make(5, undefined);
  const frame = make(9, top);
  const other_top = make(6, undefined);
  Object.assign(a.browser as object, { browsingContext: top });
  Object.assign(b.browser as object, { browsingContext: other_top });
  Object.assign(firefox.Components.utils, { getGlobalForObject: () => ({ BrowsingContext: { get: (id: number) => contexts.get(id) ?? null } }) });

  let next_id = 0;
  const turns = async () => {
    for (let turn = 0; turn < 5; turn++) await new Promise((resolve) => setImmediate(resolve));
  };
  const broadcasts = () => firefox.process_broadcasts.filter(({ name }) => name === PREFIX + "open").map(({ data }) => data as { req: number; context_id: number; inner: number; x: number; y: number; until: number });
  function ask_later(args: Record<string, unknown>) {
    const id = `r${next_id++}`;
    firefox.extension_writes(BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY, [{ v: 1, id, kind: "context_menu.open", args, sent_at: Date.now() }]);
    const reply = async (): Promise<Reply> => {
      await turns();
      const found = ((firefox.read_holder(BROWSER_MODULE_FROM_MODULE_STORAGE_KEY) ?? []) as (Reply & { reply_to: string })[]).find((each) => each.reply_to === id);
      assert.ok(found, "no reply");
      const { ok, error } = plain(found) as Reply;
      return { ok, ...(error === undefined ? {} : { error }) };
    };
    return { turns, reply };
  }
  const ask = (args: Record<string, unknown>) => ask_later({ tab_id: ids.a, frame_id: 0, x: 10, y: 20, ...args }).reply();
  const answer = (data: unknown, from: unknown = HOLDER) => firefox.emit_message(PREFIX + "done", from, data);
  // Asks, lets the process answer with `word` for the request that went out, and gives the reply.
  async function ask_answered(word: unknown, args: Record<string, unknown> = {}): Promise<Reply> {
    const asked = ask_later({ tab_id: ids.a, frame_id: 0, x: 10, y: 20, ...args });
    await asked.turns();
    answer({ req: broadcasts().at(-1)!.req, word });
    return asked.reply();
  }
  return { firefox, window, a, b, ids, top, frame, other_top, contexts, make, ask, ask_later, ask_answered, answer, broadcasts, turns };
}

test("the top frame and a frame of the tab are asked for in their processes with the document they show now", async () => {
  const { ask_answered, broadcasts, top, frame } = world();
  assert.deepEqual(await ask_answered("sent", { x: 12.5, y: 30 }), { ok: true });
  assert.deepEqual(plain(broadcasts().map(({ req: _req, until: _until, ...rest }) => rest)), [{ context_id: top.id, inner: 50, x: 12.5, y: 30 }]);
  assert.deepEqual(await ask_answered("sent", { frame_id: frame.id, x: 3, y: 4 }), { ok: true });
  assert.deepEqual(plain(broadcasts().slice(1).map(({ req: _req, until: _until, ...rest }) => rest)), [{ context_id: frame.id, inner: 90, x: 3, y: 4 }]);
});

test("a tab that is gone, not selected or in a private window the module may not act in gets no event", async () => {
  const { ask, ids, broadcasts, firefox } = world();
  assert.deepEqual(await ask({ tab_id: 99999 }), refused(REFUSED.gone_tab));
  assert.deepEqual(await ask({ tab_id: ids.b }), refused(REFUSED.switched));
  const hidden = world({ private_window: true });
  assert.deepEqual(await hidden.ask({}), refused(REFUSED.not_now));
  const allowed = world({ private_window: true, private_access: true });
  assert.deepEqual(await allowed.ask_answered("sent"), { ok: true });
  assert.equal(broadcasts().length + hidden.broadcasts().length, 0);
  assert.equal(firefox.process_broadcasts.length, 0);
});

test("a frame that is not in the tab's tree, is discarded, is unknown or has no document is refused before any process hears of it", async () => {
  const { ask, frame, other_top, make, broadcasts } = world();
  const stranger = make(20, other_top);
  assert.deepEqual(await ask({ frame_id: stranger.id }), refused(REFUSED.gone_frame));
  assert.deepEqual(await ask({ frame_id: 123456 }), refused(REFUSED.gone_frame));
  assert.deepEqual(await ask({ frame_id: other_top.id }), refused(REFUSED.gone_frame));
  frame.isDiscarded = true;
  assert.deepEqual(await ask({ frame_id: frame.id }), refused(REFUSED.gone_frame));
  frame.isDiscarded = false;
  frame.currentWindowGlobal = null;
  assert.deepEqual(await ask({ frame_id: frame.id }), refused(REFUSED.changed));
  assert.equal(broadcasts().length, 0);
});

test("a page with the system principal, an add-on's or none gets no event", async () => {
  const { ask, frame, make, broadcasts } = world();
  for (const principal of [SYSTEM, { isSystemPrincipal: false, addonId: "other@addon.test", spec: "moz-extension://1/" }, null]) {
    frame.currentWindowGlobal = make(30, frame, principal).currentWindowGlobal;
    assert.deepEqual(await ask({ frame_id: frame.id }), refused(REFUSED.protected));
  }
  assert.equal(broadcasts().length, 0);
});

test("each word of a process becomes its fixed refusal, and any other answer reads as none", async () => {
  const { ask_answered, firefox } = world();
  assert.deepEqual(await ask_answered("gone"), refused(REFUSED.gone_frame));
  assert.deepEqual(await ask_answered("changed"), refused(REFUSED.changed));
  assert.deepEqual(await ask_answered("outside"), refused(REFUSED.outside));
  assert.deepEqual(await ask_answered("protected"), refused(REFUSED.protected));
  assert.deepEqual(await ask_answered("failed"), refused(REFUSED.failed));
  for (const word of ["toString", "constructor", "__proto__", "Sent", 7, null, { text: "x" }]) {
    const asked = (world as unknown as () => ReturnType<typeof world>)();
    const pending = asked.ask_later({ tab_id: asked.ids.a, frame_id: 0, x: 1, y: 1 });
    await pending.turns();
    asked.answer({ req: asked.broadcasts().at(-1)!.req, word });
    asked.firefox.run_timers();
    assert.deepEqual(await pending.reply(), refused(REFUSED.silent), String(word));
  }
  assert.equal(firefox.errors.length, 0);
});

test("a frame that nobody holds ends at the timer, and an answer for another request or of no shape changes nothing", async () => {
  const { ask_later, answer, broadcasts, firefox, ids } = world();
  const waiting = ask_later({ tab_id: ids.a, frame_id: 0, x: 1, y: 1 });
  await waiting.turns();
  const req = broadcasts().at(-1)!.req;
  answer({ req: req + 1, word: "sent" });
  answer({ word: "sent" });
  answer(null);
  firefox.run_timers();
  assert.deepEqual(await waiting.reply(), refused(REFUSED.silent));
  // A late answer of a request that has ended does nothing.
  answer({ req, word: "sent" });
  assert.equal(firefox.errors.length, 0);
});

test("the hello says context_menu from level 12 on, and not for an older level or with the part off", () => {
  assert.equal(has_hello_feature({ level: 12 }, "context_menu"), true);
  assert.equal(has_hello_feature({ level: 12 }, "hint_context_menu"), true);
  assert.equal(has_hello_feature({ level: 11 }, "context_menu"), false);
  assert.equal(has_hello_feature({ level: 11 }, "hint_context_menu"), false);
  assert.equal(has_hello_feature({ level: 12, off: ["context-menu"] }, "context_menu"), false);
  assert.equal(has_hello_feature({ level: 12, off: ["context-menu"] }, "hint_context_menu"), true);
  assert.equal(has_hello_feature({ level: 12, off: ["chrome-hints"] }, "hint_context_menu"), false);
  assert.equal(has_hello_feature(undefined, "context_menu"), false);
});

test("a start that fails leaves the part off in the hello and the module on", () => {
  const firefox = create_firefox({ extra_files: { [FILE]: source_of(FILE).replace("core.add_process_script(context_menu_process_script);", 'throw new Error("no process scripts");') } });
  firefox.start_extension();
  firefox.write_state({ v: BROWSER_MODULE_PROTOCOL_VERSION, enabled: true, keys: [], tabs: {} });
  firefox.make_window().load();
  assert.ok(((firefox.hello() as { off?: string[] }).off ?? []).includes("context-menu"));
  assert.equal(firefox.errors.filter((line) => line.includes("the context menu feature is off for this session")).length, 1);
  assert.equal(firefox.message_listener_count(), 1, "only the core's report listener remains");
});

// ---- The process script.

type Sent = { name: string; data: { req: number; word: string } };
type FakeWindow = { innerWidth: number; innerHeight: number; windowGlobalChild?: { innerWindowId: number }; document?: { nodePrincipal: Principal | null }; synthesizeMouseEvent?: ((...args: unknown[]) => void) | undefined };
function process_child(firefox: ReturnType<typeof world>["firefox"], contexts: Record<number, { docShell: { domWindow: FakeWindow | null } | null } | null>, { pref = true } = {}) {
  const url = firefox.process_scripts.find((each) => decodeURIComponent(each).includes(PREFIX));
  assert.ok(url, "the context menu feature loads its process script");
  const listeners = new Map<string, (message: { data: unknown }) => void>();
  const sent: Sent[] = [];
  const context = vm.createContext({
    Services: {
      prefs: { getBoolPref: () => pref },
      cpmm: {
        addMessageListener: (name: string, listener: (message: { data: unknown }) => void) => listeners.set(name, listener),
        sendAsyncMessage: (name: string, data: Sent["data"]) => sent.push({ name, data }),
      },
    },
    BrowsingContext: { get: (id: number) => contexts[id] ?? null },
  });
  vm.runInContext(decodeURIComponent(url.slice(url.indexOf(",") + 1)), context);
  return { sent, send: (data: unknown) => listeners.get(PREFIX + "open")?.({ data }) };
}
const live_window = (patch: Partial<FakeWindow> = {}): FakeWindow & { events: unknown[][] } => {
  const events: unknown[][] = [];
  return { innerWidth: 800, innerHeight: 600, windowGlobalChild: { innerWindowId: 90 }, document: { nodePrincipal: web }, synthesizeMouseEvent: (...args: unknown[]) => void events.push(args), events, ...patch };
};
const ask_process = (data: Record<string, unknown> = {}) => ({ req: 1, context_id: 9, inner: 90, x: 10, y: 20, until: Date.now() + 1000, ...data });

test("the process script is loaded once, with the core's other scripts, and no frame script comes with it", () => {
  const { firefox } = world();
  assert.equal(firefox.process_scripts.length, 1);
  assert.equal(firefox.frame_scripts.filter((each) => decodeURIComponent(each).includes(PREFIX)).length, 0);
});

test("the process that holds the frame sends one real right click at the point and says sent", () => {
  const { firefox } = world();
  const win = live_window();
  const child = process_child(firefox, { 9: { docShell: { domWindow: win } } });
  child.send(ask_process({ x: 12.5, y: 599.5 }));
  assert.deepEqual(plain(win.events), [["contextmenu", 12.5, 599.5, { button: 2, buttons: 0, clickCount: 1, modifiers: 0 }, { isDOMEventSynthesized: false, isWidgetEventSynthesized: false }]]);
  assert.deepEqual(plain(child.sent), [{ name: PREFIX + "done", data: { req: 1, word: "sent" } }]);
});

test("a point on or past an edge of the frame's viewport is refused, whatever the page zoom makes of the pixel size", () => {
  const { firefox } = world();
  // At a zoom of 1.5 the layout viewport of an 1200 px wide window is 800 CSS px, which is what innerWidth holds.
  const win = live_window({ innerWidth: 800, innerHeight: 600 });
  const child = process_child(firefox, { 9: { docShell: { domWindow: win } } });
  for (const [x, y] of [[-0.1, 5], [5, -1], [800, 5], [5, 600], [1200, 5], [5, 900], [10000, 10000]]) child.send(ask_process({ x, y }));
  assert.deepEqual(child.sent.map(({ data }) => data.word), Array(7).fill("outside"));
  assert.equal(win.events.length, 0);
  child.send(ask_process({ x: 799.9, y: 599.9 }));
  child.send(ask_process({ x: 0, y: 0 }));
  assert.equal(win.events.length, 2);
});

test("a frame that navigated, a protected page and a window that cannot take the event each get their word and no event", () => {
  const { firefox } = world();
  const moved = live_window({ windowGlobalChild: { innerWindowId: 91 } });
  const system = live_window({ document: { nodePrincipal: SYSTEM } });
  const addon = live_window({ document: { nodePrincipal: { isSystemPrincipal: false, addonId: "other@addon.test", spec: "moz-extension://1/" } } });
  const no_principal = live_window({ document: { nodePrincipal: null } });
  const no_call = live_window({ synthesizeMouseEvent: undefined });
  const throws = live_window({ synthesizeMouseEvent: () => { throw new Error("no"); } });
  const words: string[] = [];
  for (const win of [moved, system, addon, no_principal, no_call, throws]) {
    const child = process_child(firefox, { 9: { docShell: { domWindow: win } } });
    child.send(ask_process());
    words.push(child.sent[0]!.data.word);
  }
  assert.deepEqual(words, ["changed", "protected", "protected", "protected", "failed", "failed"]);
  for (const win of [moved, system, addon, no_principal]) assert.equal(win.events.length, 0);
});

test("a process that does not hold the frame, a module that is off and a malformed request stay silent", () => {
  const { firefox } = world();
  const win = live_window();
  const silent = [
    process_child(firefox, {}),
    process_child(firefox, { 9: null }),
    process_child(firefox, { 9: { docShell: null } }),
    process_child(firefox, { 9: { docShell: { domWindow: null } } }),
  ];
  for (const child of silent) child.send(ask_process());
  const off = process_child(firefox, { 9: { docShell: { domWindow: win } } }, { pref: false });
  off.send(ask_process());
  const on = process_child(firefox, { 9: { docShell: { domWindow: win } } });
  for (const data of [undefined, null, {}, "x", ask_process({ req: "1" }), ask_process({ req: 1.5 }), ask_process({ context_id: "9" }), ask_process({ inner: undefined }), ask_process({ x: "10" }), ask_process({ y: Number.NaN }), ask_process({ x: Infinity }), ask_process({ context_id: 2 ** 60 })]) on.send(data);
  assert.deepEqual([...silent, off, on].flatMap((child) => child.sent), []);
  assert.equal(win.events.length, 0);
});

test("a process that throws before it knows it holds the frame says nothing, so it cannot answer for the process that does", () => {
  const { firefox } = world();
  const child = process_child(firefox, { 9: { get docShell(): never { throw new Error("gone"); } } as never });
  child.send(ask_process());
  assert.deepEqual(child.sent, []);
});

test("DesertFox's own add-on pages take the menu, in the parent and in the process, and every other add-on's page stays refused", async () => {
  const { ask_answered, frame, make, ask } = world();
  frame.currentWindowGlobal = make(31, frame, OWN_ADDON).currentWindowGlobal;
  assert.deepEqual(await ask_answered("sent", { frame_id: frame.id }), { ok: true });
  frame.currentWindowGlobal = make(32, frame, { isSystemPrincipal: false, addonId: "other@addon.test", spec: "moz-extension://x/" }).currentWindowGlobal;
  assert.deepEqual(await ask({ frame_id: frame.id }), refused(REFUSED.protected));
  const { firefox } = world();
  const own = live_window({ document: { nodePrincipal: OWN_ADDON } });
  const child = process_child(firefox, { 9: { docShell: { domWindow: own } } });
  child.send(ask_process());
  assert.equal(own.events.length, 1);
});

test("an answer counts only from the process that holds the frame", async () => {
  const { ask_later, answer, broadcasts, firefox, ids, turns } = world();
  const waiting = ask_later({ tab_id: ids.a, frame_id: 0, x: 1, y: 1 });
  await turns();
  const req = broadcasts().at(-1)!.req;
  answer({ req, word: "sent" }, { osPid: 1 });
  answer({ req, word: "sent" }, null);
  firefox.run_timers();
  assert.deepEqual(await waiting.reply(), refused(REFUSED.silent));
});

test("a request carries a deadline, and the process skips one that is past it", () => {
  const { firefox } = world();
  const win = live_window();
  const child = process_child(firefox, { 9: { docShell: { domWindow: win } } });
  child.send(ask_process({ until: Date.now() - 1 }));
  child.send(ask_process({ until: undefined }));
  assert.deepEqual([child.sent, win.events], [[], []]);
});

test("the broadcast names a deadline about a second ahead", async () => {
  const { ask_later, broadcasts, ids, turns } = world();
  const before = Date.now();
  ask_later({ tab_id: ids.a, frame_id: 0, x: 1, y: 1 });
  await turns();
  const { until } = broadcasts().at(-1)!;
  assert.ok(until >= before + 900 && until <= Date.now() + 900);
});

test("a timeout answers that the frame did not confirm, even when the frame shows another document by then", async () => {
  const { ask_later, top, broadcasts, firefox, ids, turns } = world();
  const waiting = ask_later({ tab_id: ids.a, frame_id: 0, x: 1, y: 1 });
  await turns();
  assert.equal(broadcasts().length, 1);
  top.currentWindowGlobal!.innerWindowId = 51;
  firefox.run_timers();
  assert.deepEqual(await waiting.reply(), refused(REFUSED.silent));
});

test("a shut down with a request in flight settles it and takes the reply listener away", async () => {
  const { ask_later, firefox, ids, turns } = world();
  const before = firefox.message_listener_count();
  const waiting = ask_later({ tab_id: ids.a, frame_id: 0, x: 1, y: 1 });
  await turns();
  assert.equal(firefox.timer_count(), 1, "the request waits on its timer");
  (firefox.Services.desertfox_browser_module as { shut_down(): void }).shut_down();
  await turns();
  assert.ok(firefox.message_listener_count() < before);
  assert.equal(firefox.timer_count(), 0, "the request settled and its timer is gone");
  void waiting;
});

test("the process script loads once when the pref turns on, not again after off and on, and a late add_process_script loads at once", () => {
  const firefox = create_firefox({ pref: false, extra_files: { [FILE]: source_of(FILE) } });
  firefox.start_extension();
  firefox.make_window().load();
  assert.deepEqual(firefox.process_scripts, []);
  firefox.set_pref(true);
  assert.equal(firefox.process_scripts.length, 1);
  firefox.set_pref(false);
  firefox.set_pref(true);
  assert.equal(firefox.process_scripts.length, 1);
  const core = firefox.Services.desertfox_browser_module as { add_process_script(fn: unknown): void };
  core.add_process_script(function late() {});
  assert.equal(firefox.process_scripts.length, 2);
  core.add_process_script("not a function");
  assert.equal(firefox.process_scripts.length, 2);
  assert.ok(firefox.errors.some((line) => line.includes("process script that is not a function")));
});

test("the module's unconfirmed word is the one the extension refuses to fall back on", () => {
  const text = source_of(FILE).match(/unconfirmed: "([^"]*)"/)?.[1];
  assert.equal(text, CONTEXT_MENU_UNCONFIRMED);
});
