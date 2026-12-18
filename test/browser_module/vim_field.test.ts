// The module's half of vim mode in the history and bookmarks search boxes (browser_module/desertfox-vim-field.js), with a fake search box: one request at a time, the answer's checks, the timeout, the focus, the ends of a session and the lists that carry the box's text.
import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import * as protocol from "../../src/shared/browser_module_protocol.ts";
import { BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY, BROWSER_MODULE_FROM_MODULE_STORAGE_KEY } from "../../src/shared/config/storage_keys.ts";
import { create_firefox, key_event, source_of } from "./fake_firefox.ts";
import type { FakeEvent } from "./fake_firefox.ts";

const FILE = "desertfox-vim-field.js";
const HISTORY_URL = "chrome://browser/content/sidebar/sidebar-history.html";
const BOOKMARKS_URL = "chrome://browser/content/places/bookmarksSidebar.xhtml";
const MODE_ATTRIBUTE = "desertfox-vim-field";
const KEYS = { escape: true, enter: ["<A-n>"], leave: ["<Escape>", "<C-[>"], chords: ["<C-r>", "<C-v>"] };
const state = (vim_field: unknown = KEYS) => ({ v: 1, enabled: true, keys: [], tabs: {}, insert_keys: [{ key: "<Escape>", id: "mode.escape" }], ...(vim_field !== undefined && { vim_field }) });

type Listener = (event: Record<string, unknown>) => void;
function make_target() {
  const listeners = new Map<string, Set<Listener>>();
  return {
    addEventListener: (type: string, listener: Listener) => void listeners.set(type, (listeners.get(type) ?? new Set()).add(listener)),
    removeEventListener: (type: string, listener: Listener) => void listeners.get(type)?.delete(listener),
    fire: (type: string, event: Record<string, unknown> = {}) => [...(listeners.get(type) ?? [])].forEach((listener) => listener(event)),
    count: () => [...listeners.values()].reduce((sum, set) => sum + set.size, 0),
  };
}

// A search box as Firefox's panels have it: an input in the shadow root of `moz-input-search`. `execCommand` lands an edit over the selection after a cancelable `beforeinput`, as the probe measured.
function make_panel(url: string) {
  const doc_events = make_target();
  const view = make_target();
  const style = new Map<string, string>();
  const input = {
    localName: "input",
    value: "",
    selectionStart: 0,
    selectionEnd: 0,
    selectionDirection: "forward",
    maxLength: -1,
    style: { setProperty: (name: string, value: string) => void style.set(name, value), removeProperty: (name: string) => void style.delete(name) },
    ...make_target(),
    setSelectionRange(start: number, end: number, direction = "forward") {
      input.selectionStart = start;
      input.selectionEnd = end;
      input.selectionDirection = direction;
    },
    getRootNode: () => shadow,
  };
  const host = { localName: "moz-input-search", shadowRoot: undefined as unknown };
  const shadow = { host, activeElement: input as unknown };
  host.shadowRoot = shadow;
  // The bookmarks panel's rename field, in the panel's own document.
  const rename = { localName: "input", className: "tree-input", value: "Name", getRootNode: () => doc };
  const edits: string[] = [];
  const doc = {
    documentURI: url,
    activeElement: host as unknown,
    defaultView: view,
    ...doc_events,
    execCommand(command: string, _ui: boolean, text = "") {
      const event = { inputType: command, defaultPrevented: false, preventDefault: () => void (event.defaultPrevented = true) };
      doc_events.fire("beforeinput", event);
      if (event.defaultPrevented) return false;
      let [start, end] = [input.selectionStart, input.selectionEnd];
      if (command === "delete" && start === end) start = Math.max(0, start - 1);
      if (command === "forwardDelete" && start === end) end = Math.min(input.value.length, end + 1);
      input.value = input.value.slice(0, start) + (command === "insertText" ? text : "") + input.value.slice(end);
      input.setSelectionRange(start + (command === "insertText" ? text.length : 0), start + (command === "insertText" ? text.length : 0));
      edits.push(`${command} ${text}`.trim());
      return true;
    },
  };
  return { doc, input, host, shadow, rename, style, view, edits, focus_box: () => void ((doc.activeElement = host), (shadow.activeElement = input)), focus_rename: () => void (doc.activeElement = rename) };
}

function setup({ url = HISTORY_URL, vim_field = KEYS as unknown, bar = false } = {}) {
  const firefox = create_firefox({ extra_files: { [FILE]: source_of(FILE) } });
  firefox.start_extension();
  firefox.write_state(state(vim_field));
  const fake = firefox.make_window();
  fake.add_tab();
  const panel = make_panel(url);
  const attributes = new Map<string, string>();
  const sidebar = { contentDocument: panel.doc, setAttribute: (name: string, value: string) => void attributes.set(name, value), getAttribute: (name: string) => attributes.get(name) ?? null, removeAttribute: (name: string) => void attributes.delete(name) };
  const bar_state = { on: bar };
  const bar_observers = new Set<() => void>();
  const bar_element = { hasAttribute: (name: string) => bar_state.on && name === "data-on" };
  class BarObserver {
    private readonly run: () => void;
    constructor(run: () => void) {
      this.run = run;
    }
    observe(target: unknown) {
      if (target === bar_element) bar_observers.add(this.run);
    }
    disconnect() {
      bar_observers.delete(this.run);
    }
  }
  const switch_bar = (on: boolean) => {
    bar_state.on = on;
    bar_observers.forEach((run) => run());
  };
  const win = fake.win as unknown as Record<string, unknown>;
  Object.assign(win, { SidebarController: { browser: sidebar }, MutationObserver: BarObserver });
  Object.assign(win.document as object, { getElementById: (id: string) => (id === "desertfox-statusbar" ? bar_element : null) });
  fake.load();
  const core = firefox.Services.desertfox_browser_module as { vim_field(): { key(win: unknown, event: FakeEvent, token: string): boolean } | undefined };
  const press = (token: string, patch: Partial<FakeEvent> = {}): boolean => core.vim_field()!.key(fake.win, key_event(token, patch), token);
  // The module's list, and its requests of vim_field.keys in the order sent.
  const own = (): Record<string, unknown>[] => (firefox.read_holder(BROWSER_MODULE_FROM_MODULE_STORAGE_KEY) as Record<string, unknown>[] | undefined) ?? [];
  const requests = () => own().filter((message) => message.kind === "vim_field.keys") as { id: string; args: Record<string, unknown> }[];
  const ends = () => own().filter((message) => message.kind === "vim_field.end") as { args: { session: number } }[];
  const replies: Record<string, unknown>[] = [];
  // The extension answers a request: its reply goes into the extension's list, which the module hears.
  const answer = (id: string, value: unknown, ok = true) => {
    replies.push({ v: 1, reply_to: id, ok, ...(ok ? { value: typeof value === "string" ? value : JSON.stringify(value) } : { error: String(value) }) });
    firefox.extension_writes(BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY, [...replies]);
  };
  // All the requests the module has sent so far, by id, as the extension would have read them one by one.
  const sent: { id: string; args: Record<string, unknown> }[] = [];
  const next_request = () => {
    const fresh = requests().filter((request) => !sent.some((each) => each.id === request.id));
    sent.push(...fresh);
    return fresh;
  };
  const shown = () => (attributes.has(MODE_ATTRIBUTE) ? (JSON.parse(attributes.get(MODE_ATTRIBUTE)!) as { mode: string; pending: string[]; toast?: { text: string } }) : undefined);
  return { firefox, fake, panel, sidebar, attributes, press, own, requests, ends, answer, next_request, sent, shown, switch_bar, bar_observers };
}

type World = ReturnType<typeof setup>;
const reply_for = (args: Record<string, unknown>, more: Record<string, unknown> = {}) => ({ seq: args.seq, used: String(args.keys).split(" ").filter(Boolean).length, start: 0, end: 0, backward: 0, mode: "vim", pending: [], ...more });

// Answers each request as it comes, running `run` on its keys to say what the background did.
function serve(world: World, run: (args: Record<string, unknown>) => Record<string, unknown>, rounds = 50) {
  for (let round = 0; round < rounds; round++) {
    const [request] = world.next_request();
    if (!request) return;
    world.answer(request.id, reply_for(request.args, run(request.args)));
  }
}

test("the module's copies equal the protocol", () => {
  const source = source_of(FILE);
  const constant = (name: string) => vm.runInNewContext(new RegExp(`const ${name} = ([^;]*);`).exec(source)![1]!) as unknown;
  assert.deepEqual(JSON.parse(JSON.stringify(constant("VIM_FIELD_MODES"))), [...protocol.VIM_FIELD_MODES]);
  for (const name of ["MAX_VIM_FIELD_TEXT", "MAX_VIM_FIELD_KEYS", "MAX_VIM_FIELD_NOTE_CHARS", "VIM_FIELD_ANSWER_MS", "MAX_PENDING_KEYS", "MAX_PENDING_TOKEN_CHARS"] as const) assert.equal(constant(name), protocol[name], name);
  assert.deepEqual([...(constant("PLACES") as Map<string, string>).values()].sort(), [...protocol.VIM_FIELD_PLACES, ...protocol.VIM_FIELD_PLACES].sort());
});

test("the part says it runs, and <A-n> or Escape starts a session in the search box with no message", () => {
  const world = setup();
  assert.equal((world.firefox.hello() as { off?: string[] }).off?.includes("vim-field") ?? false, false);
  assert.equal(world.press("<A-n>"), true);
  assert.equal(world.shown()?.mode, "vim");
  assert.equal(world.requests().length, 0);
  assert.equal(world.press("<Escape>"), false, "Escape in VIM [N] with nothing typed ends the session and goes on to the list");
  assert.equal(world.shown(), undefined);
  assert.equal(world.ends().length, 0, "a session that sent nothing has nothing to end in the extension");
  assert.equal(world.press("<Escape>"), true, "with vim_on_escape, Escape starts a session");
});

test("no session starts without the state's keys, in the bookmarks rename field, or with a key that is no entry", () => {
  assert.equal(setup({ vim_field: null }).press("<A-n>"), false, "an extension that writes no keys has no handler");
  const bookmarks = setup({ url: BOOKMARKS_URL });
  bookmarks.panel.focus_rename();
  assert.equal(bookmarks.press("<A-n>"), false);
  bookmarks.panel.focus_box();
  assert.equal(bookmarks.press("x"), false);
  assert.equal(bookmarks.press("<A-n>"), true);
  const off = setup({ vim_field: { ...KEYS, escape: false } });
  assert.equal(off.press("<Escape>"), false, "with vim_on_escape off Escape goes to the list");
});

test("fast typing sends one request at a time, in order, with every key once", () => {
  const world = setup();
  world.panel.input.value = "one two three";
  world.press("<A-n>");
  const typed = "d w x x 2 l d w x u x x x l l h h x x x".split(" ");
  for (const token of typed) assert.equal(world.press(token), true, token);
  let out = world.next_request();
  assert.equal(out.length, 1, "the first key goes out at once and the rest wait for its answer");
  const received: string[] = [];
  for (let round = 0; out.length > 0 && round < 30; round++) {
    assert.equal(out.length, 1, "never two out at once");
    const args = out[0]!.args;
    received.push(...String(args.keys).split(" "));
    assert.equal(args.seq, round + 1);
    world.answer(out[0]!.id, reply_for(args, { start: 0, end: 0 }));
    // A key typed while the answer was out joins the next batch.
    if (round === 0) world.press("j");
    out = world.next_request();
  }
  assert.deepEqual(received, [...typed, "j"]);
  assert.ok(world.sent.length <= 3, "the queue goes out in batches, not a request per key");
});

test("an answer's edit lands as one execCommand over the span, and its selection is set", () => {
  const world = setup();
  world.panel.input.value = "hello world";
  world.press("<A-n>");
  world.press("d");
  const [request] = world.next_request();
  assert.deepEqual([request!.args.text, request!.args.place, request!.args.op], ["hello world", "history", "keys"]);
  world.answer(request!.id, reply_for(request!.args, { edit: [0, 6, ""], start: 0, end: 0, pending: ["d"] }));
  assert.equal(world.panel.input.value, "world");
  assert.deepEqual(world.panel.edits, ["delete"]);
  assert.deepEqual(world.shown()?.pending, ["d"]);
});

test("a box whose text changed while the request was out keeps its text, and the next request carries it", () => {
  const world = setup();
  world.panel.input.value = "abc";
  world.press("<A-n>");
  world.press("x");
  const [first] = world.next_request();
  world.press("x");
  world.panel.input.value = "typed by a page";
  world.answer(first!.id, reply_for(first!.args, { edit: [0, 1, ""] }));
  assert.equal(world.panel.input.value, "typed by a page");
  const [second] = world.next_request();
  assert.equal(second!.args.text, "typed by a page");
});

test("an answer that fails any check lands nothing and ends the session, and each check agrees with the protocol's", () => {
  const text = "abc";
  const good = { seq: 1, used: 1, start: 0, end: 0, backward: 0, mode: "vim", pending: [] };
  const cases: unknown[] = [good, { ...good, edit: [0, 1, "X"] }, { ...good, note: "Nothing to undo" }, "not json", { ...good, seq: 2 }, { ...good, used: 2 }, { ...good, mode: "insert" }, { ...good, end: 9 }, { ...good, edit: [2, 1, ""] }, { ...good, edit: [0, 4, ""] }, { ...good, edit: [0, 0, "a\nb"] }, { ...good, edit: [0, 0, "a\u0007b"] }, { ...good, edit: [0, 0, "a\tb\u200D"] }, { ...good, edit: [0, 0, "x".repeat(999)] }, { ...good, pending: ["x".repeat(17)] }, { ...good, note: "" }, { ...good, backward: 2 }, { ...good, start: 2, end: 1 }];
  for (const value of cases) {
    const world = setup();
    world.panel.input.value = text;
    world.press("<A-n>");
    world.press("x");
    const [request] = world.next_request();
    world.answer(request!.id, value);
    const ok = protocol.vim_field_answer_of(typeof value === "string" ? value : JSON.stringify(value), { seq: 1, keys: 1, text }) !== undefined;
    assert.equal(world.shown() !== undefined, ok, JSON.stringify(value));
    if (!ok) assert.deepEqual([world.panel.input.value, world.ends().length], [text, 1], `a bad answer lands nothing: ${JSON.stringify(value)}`);
  }
});

test("no answer within a second ends the session, so the box types normally, and a late answer lands nothing", () => {
  const world = setup();
  world.panel.input.value = "abc";
  world.press("<A-n>");
  world.press("x");
  const [request] = world.next_request();
  world.fake.run_timers();
  assert.equal(world.shown(), undefined);
  assert.equal(world.ends().length, 1);
  assert.equal(world.press("x"), false, "the next key types");
  world.answer(request!.id, reply_for(request!.args, { edit: [0, 1, ""] }));
  assert.equal(world.panel.input.value, "abc");
});

test("a refusal ends the session: a stopped or restarted background that cannot store it", () => {
  const world = setup();
  world.press("<A-n>");
  world.press("x");
  const [request] = world.next_request();
  world.answer(request!.id, "The vim session could not be stored", false);
  assert.equal(world.shown(), undefined);
  assert.equal(world.ends().length, 1);
});

test("the focus leaving the box, a panel that closes and a DesertFox that reloads each end the session", () => {
  const blurred = setup();
  blurred.press("<A-n>");
  blurred.press("x");
  blurred.panel.input.fire("blur");
  assert.equal(blurred.shown(), undefined);
  assert.equal(blurred.ends().length, 1);
  assert.equal(blurred.panel.input.count() + blurred.panel.view.count(), 0, "its listeners go with it");

  const closed = setup();
  closed.press("<A-n>");
  closed.panel.view.fire("pagehide");
  assert.equal(closed.shown(), undefined);

  const reloaded = setup();
  reloaded.press("<A-n>");
  reloaded.firefox.ready_again();
  reloaded.firefox.write_state(state());
  assert.equal(reloaded.press("x"), false, "a new DesertFox knows nothing of the session");
  assert.equal(reloaded.shown(), undefined);

  const moved = setup();
  moved.press("<A-n>");
  moved.panel.focus_rename();
  assert.equal(moved.press("x"), false);
  assert.equal(moved.shown(), undefined);
});

test("the module turning off ends every session", () => {
  const world = setup();
  world.press("<A-n>");
  world.firefox.set_pref(false);
  assert.equal(world.shown(), undefined);
  assert.equal(world.panel.style.size, 0);
});

test("the keys after one that enters an insert are typed, and Escape there goes out alone as back", () => {
  const world = setup();
  world.panel.input.value = "one two";
  world.press("<A-n>");
  for (const token of ["c", "w", "X", "<Space>", "Y"]) world.press(token);
  const [first] = world.next_request();
  world.answer(first!.id, reply_for(first!.args, { pending: ["c"] }));
  const [second] = world.next_request();
  assert.equal(second!.args.keys, "w X <Space> Y");
  world.answer(second!.id, reply_for(second!.args, { used: 1, edit: [0, 3, ""], mode: "vim_insert" }));
  assert.equal(world.panel.input.value, "X Y two", "the edit landed and the keys after the insert's start typed");
  assert.equal(world.shown()?.mode, "vim_insert");
  assert.equal(world.press("z"), false, "Firefox types in the insert");
  assert.equal(world.press("<C-w>"), false);
  assert.equal(world.press("<Escape>"), true);
  const [back] = world.next_request();
  assert.deepEqual([back!.args.op, back!.args.keys], ["back", ""]);
});

test("outside an insert only the module's own edit gets past beforeinput, so a dead key or AltGr types nothing", () => {
  const world = setup();
  world.press("<A-n>");
  const typed = { defaultPrevented: false, preventDefault: () => void (typed.defaultPrevented = true) };
  world.panel.doc.fire("beforeinput", typed);
  assert.equal(typed.defaultPrevented, true);
  world.press("x");
  const [request] = world.next_request();
  world.answer(request!.id, reply_for(request!.args, { mode: "vim_insert" }));
  const in_insert = { defaultPrevented: false, preventDefault: () => void (in_insert.defaultPrevented = true) };
  world.panel.doc.fire("beforeinput", in_insert);
  assert.equal(in_insert.defaultPrevented, false);
});

test("a chord the vim mode does not bind, Tab and a function key stay Firefox's, and a bound chord is taken", () => {
  const world = setup();
  world.press("<A-n>");
  for (const token of ["<C-w>", "<Tab>", "<F5>", "<Home>"]) assert.equal(world.press(token), false, token);
  assert.equal(world.press("<C-r>"), true);
  assert.equal(world.press("<Enter>"), true, "a plain key with no binding is the session's, as in a page field");
});

test("a composing key goes to the IME", () => {
  const world = setup();
  world.press("<A-n>");
  assert.equal(world.press("a", { isComposing: true } as Partial<FakeEvent>), false);
});

test("the answer's note shows in the status bar's slot, and with the bar off the box shows its mode as an outline", () => {
  const world = setup();
  world.press("<A-n>");
  assert.ok(world.panel.style.get("outline")?.includes("solid"));
  world.press("u");
  const [request] = world.next_request();
  world.answer(request!.id, reply_for(request!.args, { note: "Nothing to undo" }));
  assert.equal(world.shown()?.toast?.text, "Nothing to undo");
  const with_bar = setup({ bar: true });
  with_bar.press("<A-n>");
  assert.equal(with_bar.panel.style.has("outline"), false);
});

test("the module's list drops an answered request in its next write, and every request of the session with the end", () => {
  const world = setup();
  world.panel.input.value = "secret words";
  world.press("<A-n>");
  world.press("x");
  const [first] = world.next_request();
  world.answer(first!.id, reply_for(first!.args));
  world.press("x");
  const [second] = world.next_request();
  assert.deepEqual(world.requests().map((request) => request.id), [second!.id], "the answered request left with the next write");
  world.press("x");
  assert.equal(world.press("<Escape>"), true, "an Escape behind queued keys is the session's");
  assert.equal(world.requests().length, 1, "one request out, the rest wait");
  world.fake.run_timers();
  assert.equal(world.ends().length, 1);
  assert.equal(world.requests().length, 0, "the end takes even the unanswered request with it");
  assert.equal(JSON.stringify(world.own()).includes("secret"), false, "no search text stays in the module's list");
});

test("session numbers only rise, across sessions and a module that restarts", () => {
  const world = setup();
  const numbers: number[] = [];
  for (let round = 0; round < 3; round++) {
    world.press("<A-n>");
    world.press("x");
    numbers.push(world.next_request()[0]!.args.session as number);
    world.fake.run_timers();
  }
  assert.ok(numbers[0]! >= Date.now() - 60_000, "the first number starts at the clock, above any of an earlier run");
  assert.ok(numbers[0]! < numbers[1]! && numbers[1]! < numbers[2]!);
  world.firefox.set_pref(false);
  world.firefox.set_pref(true);
  world.firefox.write_state(state());
  world.press("<A-n>");
  world.press("x");
  assert.ok((world.next_request()[0]!.args.session as number) > numbers[2]!, "a module that turned off and on numbers above its last session");
});

test("a state rewrite while typing (a keymap rebuild) keeps the session, and a state with the module switched off ends it", () => {
  const world = setup();
  world.press("<A-n>");
  world.press("x");
  world.firefox.write_state(state({ ...KEYS, chords: [] }));
  assert.equal(world.press("x"), true, "the session keeps the keys it started with");
  const [request] = world.next_request();
  world.answer(request!.id, reply_for(request!.args));
  assert.deepEqual(world.next_request().map((each) => each.args.keys), ["x"]);
  world.firefox.write_state({ ...state(), enabled: false });
  assert.equal(world.press("x"), false);
  assert.equal(world.shown(), undefined);
});

test("an Escape queued behind keys that ends the session goes on to the list, and an end after an error leaves the focus", () => {
  const world = setup();
  const focused: unknown[] = [];
  (world.firefox.Services.desertfox_browser_module as { share_sidebar_lists(lists: object): void }).share_sidebar_lists({ focus: (win: unknown) => focused.push(win), drop: () => {} });
  world.press("<A-n>");
  world.press("x");
  world.press("<Escape>");
  const [first] = world.next_request();
  world.answer(first!.id, reply_for(first!.args));
  const [second] = world.next_request();
  assert.equal(second!.args.keys, "<Escape>");
  world.answer(second!.id, reply_for(second!.args, { mode: "end" }));
  assert.deepEqual([world.shown(), focused.length], [undefined, 1]);
  world.press("<A-n>");
  world.press("x");
  const [third] = world.next_request();
  world.answer(third!.id, reply_for(third!.args, { mode: "end" }));
  assert.equal(focused.length, 1);
});

test("an AltGr character typed while a request is out queues behind the keys before it, so an insert types them in order", () => {
  const world = setup();
  world.panel.input.value = "one two";
  world.press("<A-n>");
  world.press("c");
  const [first] = world.next_request();
  const altgr = { key: "@", ctrlKey: true, altKey: true, getModifierState: (name: string) => name === "AltGraph" } as Partial<FakeEvent>;
  for (const [token, patch] of [["w", {}], ["f", {}], ["<AC-@>", altgr], ["o", {}]] as const) assert.equal(world.press(token, patch), true, token);
  world.answer(first!.id, reply_for(first!.args, { pending: ["c"] }));
  const [second] = world.next_request();
  assert.equal(second!.args.keys, "w f @ o");
  world.answer(second!.id, reply_for(second!.args, { used: 1, edit: [0, 3, ""], mode: "vim_insert" }));
  assert.equal(world.panel.input.value, "f@o two");
});

test("outside an insert the keys after one that vim mode left to Firefox are sent again, and that key goes", () => {
  const world = setup();
  world.panel.input.value = "abc";
  world.press("<A-n>");
  world.press("x");
  const [first] = world.next_request();
  for (const token of ["<C-r>", "x", "l"]) world.press(token);
  world.answer(first!.id, reply_for(first!.args));
  const [second] = world.next_request();
  assert.equal(second!.args.keys, "<C-r> x l");
  // A keymap rebuilt while the keys waited no longer binds <C-r>.
  world.answer(second!.id, reply_for(second!.args, { used: 0 }));
  const [third] = world.next_request();
  assert.equal(third?.args.keys, "x l");
});

test("a held key while a request is out stops queueing at one full batch", () => {
  const world = setup();
  world.panel.input.value = "abc def";
  world.press("<A-n>");
  world.press("l");
  const [first] = world.next_request();
  for (let repeat = 0; repeat < 100; repeat++) assert.equal(world.press("l", { repeat: true }), true, "a dropped repeat is still the session's, so Firefox does not move the caret");
  world.answer(first!.id, reply_for(first!.args));
  const [second] = world.next_request();
  assert.equal(String(second!.args.keys).split(" ").length, protocol.MAX_VIM_FIELD_KEYS);
  world.answer(second!.id, reply_for(second!.args));
  assert.deepEqual(world.next_request(), [], "nothing more waited");
});

test("DesertFox switched off or emptied in VIM [N] frees the box, though the sidebar hands over no key", () => {
  const type = (world: World) => {
    const typed = { defaultPrevented: false, preventDefault: () => void (typed.defaultPrevented = true) };
    world.panel.doc.fire("beforeinput", typed);
    return typed.defaultPrevented;
  };
  const switched_off = setup();
  switched_off.press("<A-n>");
  assert.equal(type(switched_off), true);
  switched_off.firefox.write_state({ ...state(), enabled: false });
  assert.equal(switched_off.shown(), undefined, "the mode mark goes at once");
  assert.equal(type(switched_off), false);
  // A reload empties the state with no change the module hears.
  const reloaded = setup();
  reloaded.press("<A-n>");
  reloaded.firefox.start_extension();
  assert.equal(type(reloaded), false);
  assert.equal(reloaded.shown(), undefined);
});

test("queued keys that edit text do so in the insert they were typed for", () => {
  for (const [keys, text] of [
    ["a b <Backspace> c", "ac two"],
    ["a b <S-Backspace> c", "ac two"],
    ["a <S-Space> b <Space> c", "a b c two"],
    ["a <Delete> b", "abtwo"],
  ] as const) {
    const world = setup();
    world.panel.input.value = "one two";
    world.press("<A-n>");
    world.press("c");
    const [first] = world.next_request();
    for (const token of ["w", ...keys.split(" ")]) assert.equal(world.press(token), true, token);
    world.answer(first!.id, reply_for(first!.args, { pending: ["c"] }));
    const [second] = world.next_request();
    world.answer(second!.id, reply_for(second!.args, { used: 1, edit: [0, 3, ""], mode: "vim_insert" }));
    assert.equal(world.panel.input.value, text, keys);
  }
});

test("an edit with a tab or a joined emoji lands", () => {
  const world = setup();
  world.press("<A-n>");
  world.press("p");
  const [request] = world.next_request();
  const text = "a\tb \u{1F469}\u200D\u{1F4BB}";
  world.answer(request!.id, reply_for(request!.args, { edit: [0, 0, text] }));
  assert.equal(world.panel.input.value, text);
  assert.equal(world.shown()?.mode, "vim");
});

test("the module's pref going off takes the search text out of its list and still tells the extension of the end", () => {
  const world = setup();
  world.panel.input.value = "secret words";
  world.press("<A-n>");
  world.press("x");
  assert.equal(JSON.stringify(world.own()).includes("secret"), true);
  world.firefox.set_pref(false);
  assert.equal(JSON.stringify(world.own()).includes("secret"), false);
  assert.equal(world.ends().length, 1);
});

test("the outline follows the status bar as it turns off and on in a session, and nothing watches the bar after the end", () => {
  const world = setup({ bar: true });
  world.press("<A-n>");
  assert.equal(world.panel.style.has("outline"), false);
  world.switch_bar(false);
  assert.equal(world.panel.style.has("outline"), true);
  world.switch_bar(true);
  assert.equal(world.panel.style.has("outline"), false);
  world.press("<Escape>");
  assert.equal(world.bar_observers.size, 0);
});

test("a selection the user moved while the request was out stays on its text, and an unmoved one takes the answer's", () => {
  for (const [moved_to, edit, caret, text] of [
    [undefined, undefined, 1, "abcdef"],
    [4, undefined, 4, "abcdef"],
    [4, [0, 1, ""], 3, "bcdef"],
    [4, [0, 0, "xy"], 6, "xyabcdef"],
    [2, [3, 5, ""], 2, "abcf"],
    [4, [3, 5, "x"], 4, "abcxf"],
  ] as const) {
    const world = setup();
    const { input } = world.panel;
    input.value = "abcdef";
    world.press("<A-n>");
    world.press("l");
    const [request] = world.next_request();
    if (moved_to !== undefined) input.setSelectionRange(moved_to, moved_to);
    world.answer(request!.id, reply_for(request!.args, { start: 1, end: 1, ...(edit && { edit }) }));
    assert.deepEqual([input.value, input.selectionStart, input.selectionEnd], [text, caret, caret], JSON.stringify([moved_to, edit]));
    world.press("x");
    assert.equal(world.next_request()[0]!.args.start, caret);
  }
});

test("with a full batch waiting, a held key that is not the session's still reaches Firefox", () => {
  const world = setup();
  world.press("<A-n>");
  for (let key = 0; key <= protocol.MAX_VIM_FIELD_KEYS; key++) world.press("l");
  for (const token of ["<Home>", "<C-w>"]) assert.equal(world.press(token, { repeat: true }), false, token);
  assert.equal(world.press("l", { repeat: true }), true);
});

test("Escape from an insert past the text limit is left to the sidebar, and at the limit it goes out as back", () => {
  for (const [length, taken] of [[protocol.MAX_VIM_FIELD_TEXT, true], [protocol.MAX_VIM_FIELD_TEXT + 1, false]] as const) {
    const world = setup();
    world.press("<A-n>");
    world.press("i");
    const [request] = world.next_request();
    world.answer(request!.id, reply_for(request!.args, { mode: "vim_insert" }));
    world.panel.input.value = "w".repeat(length);
    assert.equal(world.press("<Escape>"), taken, String(length));
    assert.deepEqual(world.next_request().map((each) => each.args.op), taken ? ["back"] : []);
    assert.equal(world.shown() !== undefined, taken);
  }
});
