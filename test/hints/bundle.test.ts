import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";

test("the hints bundle registers a hint sink and hint.run, and registers once", async () => {
  const registered: string[] = [];
  const handlers = new Map<string, (args: Record<string, unknown>) => void>();
  const sinks = new Map<string, { on_token_: (token: string) => string; exit: () => void }>();
  const modes: string[] = [];
  const host = {
    register_sink_: (mode: string, sink: never) => void sinks.set(mode, sink),
    register_handler_: (id: string, handler: never) => {
      registered.push(id);
      handlers.set(id, handler);
    },
    set_mode_: (mode: string) => void modes.push(mode),
    escape_: () => void modes.push("normal"),
  };
  (globalThis as Record<string, unknown>).window = { desertfox_host: host };
  const message_listeners: unknown[] = [];
  (globalThis as Record<string, unknown>).browser = { runtime: { onMessage: { addListener: (listener: unknown) => void message_listeners.push(listener) } } };
  const bundle_url = new URL("../../src/content/hints/main.ts", import.meta.url).href;
  await import(`${bundle_url}?first`);
  await import(`${bundle_url}?second`);
  assert.deepEqual(registered, ["page.focus_field", "page.focus_link", "page.click", "page.heading", "copy.links", "hint.unhover", "hint.key", "hint.target", "heading.list", "heading.go", "heading.clear", "hint.run"]);
  assert.deepEqual([...sinks.keys()], ["hint"]);
  assert.equal(message_listeners.length, 1);
  assert.deepEqual(modes, []);
  assert.equal(sinks.get("hint")!.on_token_("a"), "pass");
  // With no session the keys go on to the page and the keymap, whatever they mean in hint mode.
  for (const token of ["/", "<Tab>", "<S-Tab>", "<Enter>", "<Space>"]) assert.equal(sinks.get("hint")!.on_token_(token), "pass", token);
  sinks.get("hint")!.exit();
});

test("a bundle that runs before the content script's host waits for the host, so a later load still registers", async () => {
  const registered: string[] = [];
  const page: Record<string, unknown> = {};
  (globalThis as Record<string, unknown>).window = page;
  (globalThis as Record<string, unknown>).browser = { runtime: { onMessage: { addListener: () => {} } } };
  const bundle_url = new URL("../../src/content/hints/main.ts", import.meta.url).href;
  await import(`${bundle_url}?no_host`);
  assert.equal(page.desertfox_hints_ready, undefined);
  page.desertfox_host = { register_sink_: () => {}, register_handler_: (id: string) => void registered.push(id), set_mode_: () => {}, escape_: () => {} };
  await import(`${bundle_url}?with_host`);
  assert.equal(page.desertfox_hints_ready, true);
  assert.ok(registered.includes("hint.run"));
});

// A hint session in a bare document: `frames=all_frames` starts one with nothing to label, and a background that never answers the start keeps the session open while the frame waits.
let loads = 0;
// A link at a place on a 100 by 50 page. Its reads are logged, so a test can tell which passes touched it.
const fake_link = (doc: unknown, top: number, reads: string[]) => ({
  localName: "a",
  ownerDocument: doc,
  children: [],
  matches: (selector: string) => {
    if (selector.includes("[[")) throw new SyntaxError("bad selector");
    // Every selector but the hidden input of a code editor.
    return !selector.includes(".inputarea");
  },
  getBoundingClientRect: () => ({ left: 0, top, width: 10, height: 10, right: 10, bottom: top + 10 }),
  getClientRects: () => (reads.push("client_rects"), []),
});

async function with_session(opened_from: "normal" | "media" | "item", link_tops: number[] = [], reads: string[] = [], with_video = false) {
  const { create_mode_state } = await import("../../src/content/mode_state.ts");
  const state = create_mode_state(opened_from);
  const exits: string[] = [];
  const modes: string[] = [];
  const commands: string[] = [];
  const current_item: unknown = undefined;
  const failing = { lists: false };
  const handlers = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const sinks = new Map<string, { exit: (next: string) => void }>();
  const navigation = new EventTarget();
  const host = {
    register_sink_: (mode: string, sink: never) => void sinks.set(mode, sink),
    register_handler_: (id: string, handler: never) => void handlers.set(id, handler),
    hold_keys_until_: (held: Promise<unknown>) => void held.catch(() => {}),
    frame_parked_: () => false,
    leaf_end_: () => undefined,
    get_mode: () => state.get_mode_(),
    run_command_: (id: string, bundle: string, args: { take?: (found: unknown) => void }) => {
      commands.push(`${id} ${bundle}`);
      if (id === "item.lists" && failing.lists) return Promise.reject(new Error("lists failed"));
      args.take?.(id === "item.current" ? current_item : []);
      return Promise.resolve({ ok: true });
    },
    set_mode_: (mode: string) => {
      modes.push(mode);
      const left = state.get_mode_();
      state.set_mode_(mode as never);
      if (left === "hint" && mode !== "hint") sinks.get("hint")!.exit(mode);
    },
    escape_: () => {
      const left = state.get_mode_();
      state.escape();
      if (left === "hint") exits.push(state.get_mode_());
      if (left === "hint") sinks.get("hint")!.exit(state.get_mode_());
    },
  };
  const listeners = new Map<string, Set<() => void>>();
  const add_listener = (type: string, listener: () => void) => void (listeners.get(type) ?? listeners.set(type, new Set()).get(type)!).add(listener);
  const remove_listener = (type: string, listener: () => void) => void listeners.get(type)?.delete(listener);
  const events: string[] = [];
  const shape = { left: 0, top: 0, width: 80, height: 40, right: 80, bottom: 40 };
  const player_fake: Record<string, unknown> = { localName: "div", ownerDocument: undefined, parentElement: null, getBoundingClientRect: () => shape, querySelectorAll: () => [], getRootNode: () => document_fake };
  const video_fake = {
    localName: "video", ownerDocument: undefined as unknown, isConnected: true, parentElement: player_fake, children: [], matches: (selector: string) => selector.includes("video"),
    getBoundingClientRect: () => shape, getClientRects: () => [], getRootNode: () => document_fake, dispatchEvent: (event: { type: string }) => (events.push(event.type), true),
  };
  const document_fake: Record<string, unknown> = { hidden: false, querySelectorAll: () => [...link_tops.map((top) => fake_link(document_fake, top, reads)), ...(with_video ? [video_fake] : [])], compatMode: "CSS1Compat", documentElement: { clientWidth: 100, clientHeight: 50 }, body: null, elementFromPoint: () => null, addEventListener: add_listener, removeEventListener: remove_listener, defaultView: { innerWidth: 100, innerHeight: 50, addEventListener: add_listener, removeEventListener: remove_listener, document: undefined as unknown } };
  (document_fake.defaultView as { document: unknown }).document = document_fake;
  video_fake.ownerDocument = document_fake;
  player_fake.ownerDocument = document_fake;
  const page: Record<string, unknown> = { desertfox_host: host, navigation, location: { href: "https://app.test/a" }, document: document_fake, performance: { now: () => 1 }, addEventListener: () => {}, setTimeout, clearTimeout };
  page.top = page;
  const globals = globalThis as Record<string, unknown>;
  globals.window = page;
  globals.document = page.document;
  globals.browser = { runtime: { onMessage: { addListener: () => {} }, sendMessage: (message: { type: string }) => (message.type === "hint_frames_start" ? new Promise(() => {}) : Promise.resolve(undefined)) }, storage: { local: { get: async () => ({}) } } };
  await import(`${new URL("../../src/content/hints/main.ts", import.meta.url).href}?session_${loads++}`);
  const commit = (type: string | null) => navigation.dispatchEvent(Object.assign(new Event("currententrychange"), { navigationType: type }));
  const open = async () => {
    state.set_mode_("hint");
    void handlers.get("hint.run")!({ action: "click", filter: "links", frames: "all_frames" });
    await new Promise((resolve) => setTimeout(resolve, 20));
  };
  const send = (type: string) => listeners.get(type)?.forEach((listener) => listener());
  return { state, exits, commit, open, handlers, modes, commands, failing, events, video: video_fake, document: document_fake, send, listener_count: () => [...listeners.values()].reduce((sum, set) => sum + set.size, 0), sinks };
}

test("a pushState that commits ends the hint session once and returns to normal mode", async () => {
  const { state, exits, commit, open } = await with_session("normal");
  await open();
  commit("push");
  assert.deepEqual(exits, ["normal"]);
  assert.equal(state.get_mode_(), "normal");
  commit("push");
  assert.deepEqual(exits, ["normal"], "a second change finds no session");
});

test("a replace or a change with no navigation leaves the hint session on", async () => {
  const { state, commit, open } = await with_session("normal");
  await open();
  commit("replace");
  commit(null);
  assert.equal(state.get_mode_(), "hint");
});

test("a session opened from media mode returns to media mode on a committed pushState", async () => {
  const { state, commit, open } = await with_session("media");
  await open();
  assert.equal(state.get_mode_(), "hint");
  commit("push");
  assert.equal(state.get_mode_(), "media");
});

test("a page with no candidate at all ends with the notice and never flips the mode", async () => {
  const { handlers, modes } = await with_session("normal");
  const outcome = await handlers.get("hint.run")!({ action: "click", filter: "links", frames: "same_origin" });
  assert.deepEqual(outcome, { ok: false, message: "No hints on this page" });
  assert.deepEqual(modes, []);
});

test("a page whose candidates are all off-screen still flips to hint mode before the notice, and the walk never reads their boxes", async () => {
  const reads: string[] = [];
  const { handlers, modes } = await with_session("normal", [900, 800], reads);
  const outcome = await handlers.get("hint.run")!({ action: "click", filter: "links", frames: "same_origin" });
  assert.equal(modes[0], "hint");
  assert.deepEqual(outcome, { ok: false, message: "No hints on this page" });
  assert.deepEqual(reads, []);
});

test("copy.links in the viewport scope drops an off-screen link before it reaches the box reads", async () => {
  const reads: string[] = [];
  const { handlers } = await with_session("normal", [900], reads);
  const outcome = await handlers.get("copy.links")!({ scope: "viewport", format: "plain" });
  assert.deepEqual(outcome, { ok: false, message: "No links on this page" });
  assert.deepEqual(reads, []);
});

test("a run in item mode reads item.current once", async () => {
  const { handlers, commands } = await with_session("item", [10, 20]);
  void handlers.get("hint.run")!({ action: "click", filter: "links", frames: "same_origin" });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(commands, ["item.current item"]);
});

test("normal mode and the list pick never call item.current", async () => {
  const normal = await with_session("normal", [10, 20]);
  void normal.handlers.get("hint.run")!({ action: "click", filter: "links", frames: "same_origin" });
  const in_item = await with_session("item", [10, 20]);
  void in_item.handlers.get("hint.run")!({ action: "enter_item", filter: "lists", frames: "same_origin" });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(normal.commands, []);
  assert.deepEqual(in_item.commands.filter((command) => command.startsWith("item.current")), []);
});

// The wake of a player's controls: events at the main video while hint mode started from media mode runs.
const WAKE_TICK_MS = 500;
class FakeMouseEvent {
  type: string;
  constructor(type: string) {
    this.type = type;
  }
}
Object.assign(globalThis, { MouseEvent: FakeMouseEvent, PointerEvent: FakeMouseEvent });
afterEach(() => mock.timers.reset());
const ALL_FRAMES = { action: "click", filter: "links", frames: "all_frames" };
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

async function woken_session(link_tops: number[] = [10]) {
  mock.timers.enable({ apis: ["setInterval"] });
  const session = await with_session("media", link_tops, [], true);
  const run = async (args: Record<string, unknown> = ALL_FRAMES) => {
    const started = session.handlers.get("hint.run")!(args);
    await settle();
    return started;
  };
  // Events that the next ticks add, so a timer that kept running shows up.
  const added_after = (ticks: number) => {
    const before = session.events.length;
    mock.timers.tick(WAKE_TICK_MS * ticks);
    return session.events.length - before;
  };
  return { ...session, run, added_after };
}

test("hints from media mode wake the video at once and every interval", async () => {
  const { events, run, added_after } = await woken_session();
  void run();
  await settle();
  assert.deepEqual(events, ["pointermove", "mousemove"]);
  assert.equal(added_after(1), 2);
});

test("a second start while the first still waits leaves one timer", async () => {
  const { events, handlers, added_after } = await woken_session();
  void handlers.get("hint.run")!(ALL_FRAMES);
  void handlers.get("hint.run")!(ALL_FRAMES);
  await settle();
  assert.equal(events.length, 4, "each start sent its first pair");
  assert.equal(added_after(1), 2, "one pair per tick, so the first timer is gone");
});

// A pick and Escape both leave hint mode, which runs the sink's exit.
test("hint mode ending stops the events", async () => {
  const { events, run, added_after, state, sinks } = await woken_session();
  void run();
  await settle();
  assert.equal(state.get_mode_(), "hint");
  sinks.get("hint")!.exit("media");
  const sent = events.length;
  assert.equal(added_after(4), 0);
  assert.equal(events.length, sent);
});

test("a run with no candidate stops the events", async () => {
  const { events, handlers, added_after } = await woken_session([]);
  const outcome = await handlers.get("hint.run")!({ action: "click", filter: "links", frames: "same_origin" });
  assert.deepEqual(outcome, { ok: false, message: "No hints on this page" });
  assert.equal(events.length, 2);
  assert.equal(added_after(4), 0);
});

test("an invalid selector stops the events", async () => {
  const { events, handlers, added_after } = await woken_session([10]);
  const outcome = await handlers.get("hint.run")!({ action: "click", filter: "custom", selector: "[[", frames: "same_origin" });
  assert.deepEqual(outcome, { ok: false, message: "Invalid selector: [[" });
  assert.equal(events.length, 2);
  assert.equal(added_after(4), 0);
});

test("the frame going away or the page being hidden stops the events", async () => {
  for (const ending of ["pagehide", "hidden"]) {
    const { events, run, added_after, send, document, listener_count } = await woken_session();
    void run();
    await settle();
    if (ending === "hidden") (document.hidden = true), send("visibilitychange");
    else send("pagehide");
    const sent = events.length;
    assert.equal(added_after(4), 0, ending);
    assert.equal(events.length, sent);
    assert.equal(listener_count(), 0, ending);
    mock.timers.reset();
  }
});

test("a removed video ends the events", async () => {
  const { run, added_after, video, listener_count } = await woken_session();
  void run();
  await settle();
  video.isConnected = false;
  assert.equal(added_after(2), 0);
  assert.equal(listener_count(), 0);
});

test("no video, or a mode other than media, sends no events", async () => {
  mock.timers.enable({ apis: ["setInterval"] });
  const bare = await with_session("media", [10], [], false);
  void bare.handlers.get("hint.run")!(ALL_FRAMES);
  await settle();
  mock.timers.tick(WAKE_TICK_MS * 4);
  assert.deepEqual(bare.events, []);
  assert.equal(bare.listener_count(), 0);
  for (const mode of ["normal", "item"] as const) {
    const other = await with_session(mode, [10], [], true);
    void other.handlers.get("hint.run")!(ALL_FRAMES);
    await settle();
    mock.timers.tick(WAKE_TICK_MS * 4);
    assert.deepEqual(other.events, [], mode);
    assert.equal(other.listener_count(), 0, mode);
  }
});

test("media mode ending while the start waits stops the events", async () => {
  const { events, handlers, state, added_after } = await woken_session();
  void handlers.get("hint.run")!(ALL_FRAMES);
  state.set_mode_("normal");
  await settle();
  const sent = events.length;
  assert.equal(added_after(4), 0);
  assert.equal(events.length, sent);
});

test("a start that throws after the wake began stops the events", async () => {
  const { events, handlers, failing, added_after, state } = await woken_session();
  failing.lists = true;
  await assert.rejects(handlers.get("hint.run")!({ action: "click", filter: "lists", frames: "same_origin" }), /lists failed/);
  assert.equal(events.length, 2);
  assert.equal(added_after(4), 0);
  assert.equal(state.get_mode_(), "media");
});

test("a woken run on a page with no candidate opens hint mode, reads again late, then gives the notice and stops the events", async () => {
  const { events, handlers, modes, added_after } = await woken_session([]);
  const answer = handlers.get("hint.run")!({ action: "click", filter: "links", frames: "same_origin" });
  await settle();
  assert.deepEqual(modes, ["hint"]);
  assert.equal(added_after(1), 2, "the wake still runs while the late read waits");
  assert.deepEqual(await answer, { ok: false, message: "No hints on this page" });
  const sent = events.length;
  assert.equal(added_after(4), 0);
  assert.equal(events.length, sent);
});
