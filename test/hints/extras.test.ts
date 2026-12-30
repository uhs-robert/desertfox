// The hint lifecycle for rapid mode, text, copy and a custom selector, run on a fake page.
import assert from "node:assert/strict";
import { test } from "node:test";
import "../../src/commands/hint.ts";
import { check_args } from "../../src/shared/registry/check_args.ts";
import type { Outcome } from "../../src/shared/messages/content.ts";
import { registry } from "../../src/shared/registry/builtin.ts";
import { KEY_LINE_LABELS, KEY_LINE_TEXT, label_key_line } from "../../src/content/hints/view.ts";
import { is_editable_element } from "../../src/content/editable.ts";

class FakeNode {
  children: FakeNode[] = [];
  parent: FakeNode | undefined;
  style: Record<string, string> = {};
  className = "";
  textContent = "";
  shadow: FakeNode | undefined;
  append(...nodes: FakeNode[]) {
    for (const node of nodes) {
      node.parent = this;
      this.children.push(node);
    }
  }
  prepend(node: FakeNode) {
    node.parent = this;
    this.children.unshift(node);
  }
  replaceChildren(...nodes: FakeNode[]) {
    this.children = [];
    this.append(...nodes);
  }
  remove() {
    if (this.parent) this.parent.children = this.parent.children.filter((child) => child !== this);
    this.parent = undefined;
  }
  get childElementCount() {
    return this.children.length;
  }
  setAttribute() {}
  getAttribute() {
    return null;
  }
  querySelector() {
    return null;
  }
  // Only a class selector, over the children and the shadow tree.
  querySelectorAll(selector: string): FakeNode[] {
    const found: FakeNode[] = [];
    const walk = (node: FakeNode) => {
      if (node.className === selector.slice(1)) found.push(node);
      node.children.forEach(walk);
      if (node.shadow) walk(node.shadow);
    };
    this.children.forEach(walk);
    return found;
  }
  box: { left: number; top: number; right: number; bottom: number } | undefined;
  getBoundingClientRect() {
    return this.box ?? { left: 0, top: 0, right: 0, bottom: 0 };
  }
  before(node: FakeNode) {
    node.remove();
    node.parent = this.parent;
    this.parent!.children.splice(this.parent!.children.indexOf(this), 0, node);
  }
  after(node: FakeNode) {
    node.remove();
    node.parent = this.parent;
    this.parent!.children.splice(this.parent!.children.indexOf(this) + 1, 0, node);
  }
  matches(_selector: string) {
    return false;
  }
  showPopover() {}
  hidePopover() {}
  attachShadow() {
    this.shadow = new FakeNode();
    return this.shadow;
  }
}

type Link = FakeNode & { localName: string; href: string; rect_top: number; on_click: () => void; click: () => void; matches: (selector: string) => boolean };

// Reads a promise without waiting for it: undefined while it is still pending.
async function peek(answer: Outcome | Promise<Outcome>): Promise<Outcome | undefined> {
  return Promise.race([answer, new Promise<undefined>((resolve) => setTimeout(resolve, 20))]);
}

// A text pick waits this long, so the rest of the typed word is dropped (PICK_GRACE_MS in main.ts is 300).
const after_grace = () => new Promise((resolve) => setTimeout(resolve, 350));

// A rapid pick reads the page a second time this long after it (LATE_READ_MS in main.ts is 250).
const after_late_read = async () => {
  await new Promise((resolve) => setTimeout(resolve, 280));
  await settle();
};

const settle = async () => {
  for (let turn = 0; turn < 6; turn++) await new Promise((resolve) => setTimeout(resolve, 0));
};

const FRAME_SELECTOR = "iframe,frame,embed,object";

class FakeHtmlElement {}
class FakeHtmlInputElement extends FakeHtmlElement {}

let import_count = 0;

// The pages share one set of globals, so a run that a test leaves open would act on the page of a later test when one of its timers fires.
let end_page_before = () => {};

// Builds a page of links with the given texts and loads the hints bundle against it.
// `unfocused` is a subframe the user never entered: its content script waits for the first focus, so the host is not there yet.
// `in_readable_frame` is a frame its parent can read (same origin or about:blank), whose `frameElement` is not null.
async function page_with(texts: string[], settings: Record<string, unknown> = {}, { unfocused = false, in_readable_frame = false } = {}) {
  end_page_before();
  let window_focuses = 0;
  let parked_frame = false;
  const document_root = new FakeNode();
  const links: Link[] = [];
  // The page's frame elements: the box each has and the id `runtime.getFrameId` answers for it.
  // `inner` are the frame elements of a frame the page can read.
  type FakeFrameElement = { box: { left: number; top: number; right: number; bottom: number; width: number; height: number }; frame_id: number; inner?: FakeFrameElement[] };
  const frames: FakeFrameElement[] = [];
  // Frame elements inside a closed shadow root of the page.
  const shadow_frames: typeof frames = [];
  const active_listeners = new Set<string>();
  const sent: unknown[] = [];
  const timings: unknown[] = [];
  const repeat_records: unknown[] = [];
  const yanked: unknown[] = [];
  const copied: string[] = [];
  const modes: string[] = [];
  const held_key_batches: string[][] = [];
  let intersecting = true;
  const links_out_of_view = new Set<unknown>();
  let visibility_answers: (() => void)[] | undefined;
  const navigation = new EventTarget();
  let list_regions: () => unknown[] = () => [];
  let list_fills = 0;
  const handlers = new Map<string, (args: Record<string, unknown>) => unknown>();
  let sink: { on_token_: (token: string, physical?: string | null) => string; exit: () => void } | undefined;
  let mode = "normal";
  let sends_held: ((message: unknown) => Promise<unknown>) | undefined;
  let holds = 0;
  // Keys and Escapes that arrived during a hold, in order.
  const held_input: (string | (() => void))[] = [];
  let hint_selectors: Record<string, unknown> | (() => Promise<unknown>) = {};
  // The background's side of hints across frames: its answer to a start, and the listener the bundle registered for what it relays.
  let start_answer: (message: unknown) => unknown = () => undefined;
  const message_listeners: ((message: unknown) => unknown)[] = [];
  let selector_asks = 0;
  const toasts: string[] = [];
  const set_mode = (next: string) => win.desertfox_host.set_mode_(next);
  const replay_held = () => {
    const replayed: string[] = [];
    for (const input of held_input.splice(0)) {
      if (typeof input === "function") input();
      else if (mode === "hint") sink!.on_token_(input);
      else replayed.push(input);
    }
    if (replayed.length > 0) held_key_batches.push(replayed);
  };
  // The text each `cmdline.open` was asked for. The line stays open until `close_line` answers it.
  const lines: string[] = [];
  let close_line: (outcome: Outcome) => void = () => {};

  const win = {
    location: { href: "https://page.test/" },
    navigation,
    performance,
    frameElement: in_readable_frame ? {} : null,
    focus: () => void window_focuses++,
    innerWidth: 800,
    innerHeight: 600,
    getComputedStyle: () => ({ visibility: "visible" }),
    addEventListener: (type: string, _handler: unknown, options?: AddEventListenerOptions) => (active_listeners.add(type), options?.signal?.addEventListener("abort", () => active_listeners.delete(type))),
    desertfox_host: {
      register_sink_: (_mode: string, registered: typeof sink) => void (sink = registered),
      register_handler_: (id: string, handler: (args: Record<string, unknown>) => unknown) => void handlers.set(id, handler),
      // The real host calls the sink's exit when the mode leaves hint.
      set_mode_: (next: string) => {
        modes.push(next);
        const left_hint = mode === "hint" && next !== "hint";
        mode = next;
        if (left_hint) sink?.exit();
      },
      get_mode: () => mode,
      leaf_end_: () => undefined,
      is_editable_: is_editable_element,
      escape_: () => win.desertfox_host.set_mode_("normal"),
      // The caret bundle's `caret.mode` sets the caret mode it is asked for.
      run_command_: async (id: string, _name: string, args: Record<string, unknown>) => {
        if (id === "caret.mode") win.desertfox_host.set_mode_(args.mode as string);
        if (id === "item.lists" && args.take) {
          list_fills++;
          (args.take as (regions: unknown[]) => void)(list_regions());
        }
        if (id === "cmdline.open") {
          lines.push(args.text as string);
          win.desertfox_host.set_mode_("cmdline");
          return new Promise<Outcome>((resolve) => (close_line = resolve));
        }
        return { ok: true };
      },
      show_toast_: (message: string) => void toasts.push(message),
      frame_parked_: () => parked_frame,
      // As the real host: keys typed during a hold wait, and replay in the mode of the moment once no hold is left. An empty batch hands nothing back.
      hold_keys_until_: (handed_back: Promise<string[]>) => {
        holds++;
        void handed_back.then((tokens) => {
          holds--;
          if (tokens.length > 0) held_key_batches.push(tokens);
          if (holds === 0) replay_held();
        });
      },
    },
  };
  const doc = {
    documentElement: document_root,
    defaultView: win,
    createElement: () => new FakeNode(),
    addEventListener: () => {},
    elementFromPoint: () => null,
    querySelectorAll: () => [...links, ...frames.map(frame_element), ...(shadow_frames.length > 0 ? [shadow_host] : [])],
    // Only an unclosed bracket fails to parse here.
    createDocumentFragment: () => ({ querySelector: (selector: string) => { if (selector.includes("[") && !selector.includes("]")) throw new SyntaxError("bad selector"); } }),
  };
  const make_link = (text: string): Link => {
    const node = new FakeNode() as Link;
    Object.assign(node, {
      localName: "a",
      href: `https://example.com/${text.replaceAll(" ", "_")}`,
      textContent: text,
      rect_top: 10,
      ownerDocument: doc,
      on_click: () => {},
      click: () => node.on_click(),
      matches: (selector: string) => {
        if (selector === "a[") throw new SyntaxError("bad selector");
        return selector !== FRAME_SELECTOR;
      },
      getBoundingClientRect: () => ({ left: 0, top: node.rect_top, right: 50, bottom: node.rect_top + 10 }),
      getClientRects: () => [{ left: 0, top: node.rect_top, right: 50, bottom: node.rect_top + 10 }],
      remove: () => void links.splice(links.indexOf(node), 1),
      focus: () => {},
      // Each link is inside a `.text-<its text>` box, for `hint_remove`.
      closest: (selector: string) => (selector.split(", ").includes(`.text-${text}`) ? node : null),
    });
    return node;
  };
  // Only the walk for child frames matches a frame element, and no hint filter does.
  const frame_element = (frame: FakeFrameElement): unknown => ({
    localName: "iframe",
    ownerDocument: doc,
    matches: (selector: string) => selector === FRAME_SELECTOR,
    getBoundingClientRect: () => frame.box,
    frame_id_: frame.frame_id,
    contentDocument: frame.inner && { defaultView: win, documentElement: document_root, querySelectorAll: () => frame.inner!.map(frame_element) },
  });
  const shadow_host = { localName: "div", ownerDocument: doc, matches: () => false, getBoundingClientRect: () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }), openOrClosedShadowRoot: { ownerDocument: doc, querySelectorAll: () => shadow_frames.map(frame_element) } };
  links.push(...texts.map(make_link));
  end_page_before = () => set_mode("normal");
  const globals = globalThis as Record<string, unknown>;
  if (unfocused) {
    const frame = win as Record<string, unknown>;
    const host = frame.desertfox_host;
    delete frame.desertfox_host;
    // As `start_content_once` in `src/content/handlers/focus.ts`: the flag holds the start until the frame starts.
    frame.desertfox_content_loaded = () => {
      frame.desertfox_host = host;
      frame.desertfox_content_loaded = true;
    };
  }
  globals.window = win;
  globals.document = doc;
  // The one-match path asks whether a field has focus, which tests `instanceof HTMLElement` and `HTMLInputElement`.
  globals.HTMLElement = FakeHtmlElement;
  globals.HTMLInputElement = FakeHtmlInputElement;
  globals.requestAnimationFrame = (callback: () => void) => setTimeout(callback, 0);
  globals.IntersectionObserver = class {
    callback: (entries: unknown[]) => void;
    constructor(callback: (entries: unknown[]) => void) {
      this.callback = callback;
    }
    targets: unknown[] = [];
    // One callback with every target, as the browser delivers the first observation.
    observe = (target: unknown) => {
      if (this.targets.push(target) === 1) queueMicrotask(() => {
        const answer = () => this.callback(this.targets.map((each) => ({ isIntersecting: intersecting && !links_out_of_view.has(each), target: each })));
        if (visibility_answers) visibility_answers.push(answer);
        else answer();
      });
    };
    disconnect = () => {};
  };
  globals.browser = { storage: { local: { get: async () => ({ desertfox_config_status: { settings } }) }, onChanged: { addListener: () => {} } }, runtime: { getFrameId: (target: { frame_id_?: number }) => {
    if (target.frame_id_ === undefined) throw new Error("Invalid argument: target is not a valid window or frame element.");
    return target.frame_id_;
  }, onMessage: { addListener: (listener: (message: unknown) => unknown) => void message_listeners.push(listener) }, sendMessage: async (message: unknown) => {
    if ((message as { type?: string }).type === "hint_frames_start") return sent.push(message), start_answer(message);
    if ((message as { type?: string }).type === "register_yank") return void yanked.push(message), { ok: true };
    if ((message as { type?: string }).type === "record_timing") return void timings.push(message);
    if ((message as { type?: string }).type === "read_strip_patterns") return settings.strip_tracking_params ?? ["utm_*"];
    if ((message as { type?: string }).type === "read_hint_selectors") return selector_asks++, typeof hint_selectors === "function" ? hint_selectors() : hint_selectors;
    const is_record = (message as { type?: string }).type === "record_step";
    (is_record ? repeat_records : sent).push(message);
    return is_record ? undefined : sends_held?.(message);
  } } };
  Object.defineProperty(globalThis, "navigator", { value: { clipboard: { writeText: async (text: string) => void copied.push(text) } }, configurable: true });
  await import(`${new URL("../../src/content/hints/main.ts", import.meta.url).href}?extras${import_count++}`);

  const nodes_with_class = (name: string): FakeNode[] => {
    const found: FakeNode[] = [];
    const walk = (node: FakeNode) => {
      if (node.className === name) found.push(node);
      node.children.forEach(walk);
      if (node.shadow) walk(node.shadow);
    };
    walk(document_root);
    return found;
  };
  return {
    links,
    frames,
    shadow_frames,
    sent,
    timings,
    repeat_records,
    yanked,
    copied,
    modes,
    // Each batch of keys that hint mode handed back to the keymap, in order.
    held_key_batches,
    lines,
    close_line: (outcome: Outcome = { ok: true }) => close_line(outcome),
    // The next build finds no candidate in view.
    hide_all: () => void (intersecting = false),
    show_all: () => void (intersecting = true),
    hide_link: (link: Link) => void links_out_of_view.add(link),
    show_link: (link: Link) => void links_out_of_view.delete(link),
    // An element the page brings up later, at the end or before the link at `at`. Each has a row of its own.
    add_link: (text: string, at = links.length): Link => {
      const link = make_link(text);
      link.rect_top = 400 + 10 * links.length;
      links.splice(at, 0, link);
      return link;
    },
    // Visibility reads wait from here on, until the returned call answers them.
    hold_visibility: () => {
      const held: (() => void)[] = (visibility_answers = []);
      return () => {
        visibility_answers = undefined;
        for (const answer of held.splice(0)) answer();
      };
    },
    // The page commits a new address in this document.
    push_address: () => void navigation.dispatchEvent(Object.assign(new Event("currententrychange"), { navigationType: "push" })),
    // As `page_hidden_` of the real host: the sink exits and the mode is normal.
    hide_page: () => set_mode("normal"),
    set_lists: (regions: () => unknown[]) => void (list_regions = regions),
    list_fills: () => list_fills,
    // The next opened link answers when this promise settles.
    refuse_clipboard: () => Object.defineProperty(globalThis, "navigator", { value: { clipboard: { writeText: () => Promise.reject(new Error("denied")) } }, configurable: true }),
    hold_sends: (held: (message: unknown) => Promise<unknown>) => void (sends_held = held),
    // The top frame has heard that a frame of another site was parked.
    park_frame: () => void (parked_frame = true),
    mode: () => mode,
    // Firefox throws on any use of the window of a removed frame. Only this call is faked, so the rest of the page still works.
    lose_window: () => void Object.defineProperty(win, "removeEventListener", { get: () => { throw new TypeError("can't access dead object"); } }),
    active_listeners,
    // What the handler answers: an Outcome now, or a promise that stays pending while hints wait for the user.
    run: (args: Record<string, unknown>) => handlers.get("hint.run")!({ action: "here", filter: "links", rapid: false, ...args }) as Outcome | Promise<Outcome>,
    unhover: () => handlers.get("hint.unhover")!({}),
    type: (token: string, physical?: string | null) => (holds > 0 ? (held_input.push(token), "handled") : sink!.on_token_(token, physical)),
    escape: () => (holds > 0 ? void held_input.push(() => set_mode("normal")) : set_mode("normal")),
    // What the background answers to `read_hint_selectors`.
    // An object answers at once. A function gives the answer as a promise, so a test can reject it or leave it pending.
    set_hint_selectors: (selectors: Record<string, unknown> | (() => Promise<unknown>)) => void (hint_selectors = selectors),
    selector_asks: () => selector_asks,
    answer_start: (answer: (message: unknown) => unknown) => void (start_answer = answer),
    window_focuses: () => window_focuses,
    // A message from the background, as the frame's listener gets it. The answer is the listener's.
    deliver: (message: Record<string, unknown>) => message_listeners.map((listener) => listener(message)).find((answer) => answer !== undefined),
    toasts,
    // The focus event of a field that takes focus.
    enter_insert: () => win.desertfox_host.set_mode_("insert"),
    // The label text of each label that is not hidden by typing.
    labels: () => nodes_with_class("desertfox-hint").filter((node) => node.style.display !== "none").map((node) => node.children.map((part) => part.textContent).join("")),
    label_tops: () => nodes_with_class("desertfox-hint").map((node) => node.style.top),
    nodes_with_class,
    labels_of: (node: FakeNode) => node.children.map((part) => part.textContent).join(""),
    messages: () => nodes_with_class("desertfox-hint-message").map((node) => node.textContent),
    // The backdrop reset style is a child too; only a surface host has a shadow root.
    host_count: () => document_root.children.filter((child) => child.shadow).length,
    caret_target: () => win as unknown as { desertfox_pick_target?: unknown },
  };
}

test("rapid: each pick opens its link, keeps hint mode and labels the page again", async () => {
  const page = await page_with(["one", "two", "three"]);
  page.run({ action: "background", rapid: true });
  await settle();
  assert.equal(page.labels().length, 3);
  assert.equal(page.type(page.labels()[0]!.toLowerCase()), "handled");
  await settle();
  assert.equal(page.sent.length, 1);
  assert.equal(page.mode(), "hint");
  assert.equal(page.labels().length, 3);
  assert.equal(page.host_count(), 1);
  page.type(page.labels()[2]!.toLowerCase());
  await settle();
  assert.equal(page.sent.length, 2);
  assert.deepEqual([...page.active_listeners].sort(), ["resize", "scroll"]);
  page.escape();
});

test("rapid delete: the deleted element loses its label and the last pick ends hint mode", async () => {
  const page = await page_with(["one", "two"]);
  page.run({ action: "delete", rapid: true });
  await settle();
  page.type(page.labels()[0]!.toLowerCase());
  await settle();
  assert.equal(page.links.length, 1);
  assert.equal(page.labels().length, 1);
  assert.equal(page.mode(), "hint");
  page.type(page.labels()[0]!.toLowerCase());
  await settle();
  assert.equal(page.links.length, 0);
  assert.equal(page.mode(), "hint", "the run waits for the late read");
  assert.deepEqual(page.messages(), []);
  await after_late_read();
  assert.equal(page.mode(), "normal");
  assert.equal(page.labels().length, 0);
  assert.deepEqual(page.messages(), ["No hints on this page"]);
  assert.equal(page.active_listeners.size, 0);
});

test("rapid here: a click that removes or moves an element is followed by fresh labels", async () => {
  const page = await page_with(["one", "two", "three"]);
  const [removing, moving] = page.links as [Link, Link, Link];
  removing.on_click = () => removing.remove();
  moving.on_click = () => {
    moving.rect_top = 300;
  };
  page.run({ action: "here", rapid: true });
  await settle();
  page.type(page.labels()[0]!.toLowerCase());
  await settle();
  assert.equal(page.labels().length, 2);
  const label_tops = () => page.links.map((link) => link.rect_top);
  page.type(page.labels()[0]!.toLowerCase());
  await settle();
  assert.deepEqual(label_tops(), [300, 10]);
  assert.equal(page.links.includes(removing), false);
  assert.deepEqual(page.label_tops(), ["300px", "10px"]);
  assert.equal(page.labels().length, 2);
  assert.equal(page.mode(), "hint");
  page.escape();
});

test("Escape ends rapid mode: no labels, no listeners, keys pass again", async () => {
  const page = await page_with(["one", "two"]);
  page.run({ action: "background", rapid: true });
  await settle();
  page.type(page.labels()[0]!.toLowerCase());
  await settle();
  page.escape();
  assert.equal(page.labels().length, 0);
  assert.equal(page.host_count(), 0);
  assert.equal(page.active_listeners.size, 0);
  assert.equal(page.type("a"), "pass");
});

test("Escape takes the labels away when the window of a labeled frame is gone", async () => {
  const page = await page_with(["one", "two"]);
  page.run({});
  await settle();
  assert.equal(page.labels().length, 2);
  page.lose_window();
  assert.doesNotThrow(() => page.escape());
  assert.equal(page.labels().length, 0);
  assert.equal(page.host_count(), 0);
  assert.equal(page.active_listeners.size, 0);
});

test("Escape while a rapid rebuild is pending leaves no labels or listeners behind", async () => {
  const page = await page_with(["one", "two"]);
  page.run({ action: "background", rapid: true });
  await settle();
  page.type(page.labels()[0]!.toLowerCase());
  page.escape();
  await settle();
  assert.equal(page.labels().length, 0);
  assert.equal(page.host_count(), 0);
  assert.equal(page.active_listeners.size, 0);
  assert.equal(page.mode(), "normal");
});

test("text keeps links whose text holds it, ignoring case", async () => {
  const page = await page_with(["Alpha one", "Beta", "alpha two"]);
  page.run({ text: "ALPHA" });
  await settle();
  assert.equal(page.labels().length, 2);
  assert.equal(page.mode(), "hint");
  page.escape();
});

test("text with no match shows a notice and stays in normal mode", async () => {
  const page = await page_with(["Alpha", "Beta"]);
  const outcome = page.run({ text: "zzz" });
  await settle();
  assert.deepEqual(await outcome, { ok: false, message: "No link matches zzz" });
  assert.deepEqual(page.messages(), []);
  assert.equal(page.mode(), "normal");
  assert.equal(page.active_listeners.size, 0);
});

test("text with one match runs it at once, also in rapid mode, and ends hint mode", async () => {
  for (const rapid of [false, true]) {
    const page = await page_with(["Alpha", "Beta"]);
    page.run({ text: "bet", action: "background", rapid });
    await settle();
    assert.equal(page.sent.length, 1);
    assert.equal(page.mode(), "normal");
    assert.equal(page.labels().length, 0);
    assert.equal(page.active_listeners.size, 0);
    assert.equal(page.type("a"), "pass");
  }
});

test("rapid with text keeps filtering after each pick", async () => {
  const page = await page_with(["Alpha one", "Alpha two", "Beta"]);
  page.run({ text: "alpha", action: "delete", rapid: true });
  await settle();
  page.type(page.labels()[0]!.toLowerCase());
  await settle();
  assert.equal(page.links.length, 2);
  assert.equal(page.labels().length, 1);
  page.escape();
});

test("/ then text narrows the labels, and one match picks at once", async () => {
  const page = await page_with(["Alpha one", "Alpha two", "Beta"]);
  page.run({ action: "delete" });
  await settle();
  assert.equal(page.type("/"), "handled");
  assert.equal(page.labels().length, 3);
  assert.equal(page.nodes_with_class("desertfox-hint-text").length, 1);
  assert.equal(page.type("e"), "handled");
  assert.equal(page.links.length, 3);
  assert.equal(page.type("t"), "handled");
  await after_grace();
  await settle();
  assert.deepEqual(page.links.map((link) => link.textContent), ["Alpha one", "Alpha two"]);
  assert.equal(page.mode(), "normal");
});

test("the rest of a word typed after the key that made one match is dropped, and the pick runs after the grace", async () => {
  const page = await page_with(["Alpha one", "Alpha two", "Beta"]);
  page.run({ action: "delete" });
  await settle();
  page.type("/");
  page.type("b");
  for (const key of ["e", "j", "<Space>", "<Tab>"]) assert.equal(page.type(key), "handled", key);
  assert.equal(page.links.length, 3);
  assert.equal(page.mode(), "hint");
  await after_grace();
  await settle();
  assert.deepEqual(page.links.map((link) => link.textContent), ["Alpha one", "Alpha two"]);
  assert.equal(page.mode(), "normal");
  assert.deepEqual(page.held_key_batches, []);
});

test("in rapid mode the rest of the word never types a label in the next round", async () => {
  const page = await page_with(["Alpha one", "Alpha two", "Beta"]);
  page.run({ action: "delete", rapid: true });
  await settle();
  page.type("/");
  page.type("b");
  page.type("a");
  page.type("s");
  await after_grace();
  await settle();
  assert.equal(page.links.length, 2);
  assert.equal(page.labels().length, 2);
  page.escape();
});

test("Escape during the grace cancels the pick", async () => {
  const page = await page_with(["Alpha one", "Beta"]);
  page.run({ action: "delete" });
  await settle();
  page.type("/");
  page.type("b");
  page.escape();
  await after_grace();
  assert.equal(page.links.length, 2);
});

test("Tab and Shift-Tab turn the stacking order of labels that overlap, reading the boxes again on each press", async () => {
  const page = await page_with(["one", "two", "three"]);
  page.run({ action: "delete" });
  await settle();
  const [first, second, third] = page.nodes_with_class("desertfox-hint");
  const order = () => page.nodes_with_class("desertfox-hint").map((node) => page.labels_of(node));
  const overlap = { left: 0, top: 0, right: 20, bottom: 10 };
  first!.box = overlap;
  second!.box = { ...overlap, left: 10 };
  third!.box = { left: 100, top: 100, right: 120, bottom: 110 };
  const before = order();
  page.type("<Tab>");
  assert.deepEqual(order(), [before[1], before[0], before[2]]);
  page.type("<Tab>");
  assert.deepEqual(order(), before);
  // A scroll moved the third label onto the others, so all three turn together now.
  third!.box = { ...overlap, left: 5 };
  page.type("<Tab>");
  assert.deepEqual(order(), [before[2], before[0], before[1]]);
  // Shift-Tab is the way back: the bottom label comes to the top.
  page.type("<S-Tab>");
  assert.deepEqual(order(), before);
  page.type("<Tab>");
  // A label hidden by typing is not part of a group.
  first!.style.display = "none";
  page.type("<Tab>");
  assert.deepEqual(order(), [before[1], before[2], before[0]]);
  page.escape();
});

test("text mode swaps the colors of the active hint and shows the typed text, and label mode takes both away", async () => {
  const page = await page_with(["Alpha one", "Alpha two", "Beta"]);
  page.run({ action: "delete" });
  await settle();
  const active_nodes = () => page.nodes_with_class("desertfox-hint").filter((node) => node.style.background === "var(--label-text)");
  assert.equal(active_nodes().length, 0);
  page.type("/");
  page.type("a");
  assert.equal(active_nodes().length, 1);
  assert.equal(page.nodes_with_class("desertfox-hint-text")[0]!.textContent, "text: a");
  page.type("<Tab>");
  assert.equal(active_nodes().length, 1);
  assert.equal(active_nodes()[0]!.style.color, "var(--primary)");
  page.type("<Backspace>");
  page.type("<Backspace>");
  assert.equal(active_nodes().length, 0);
  assert.equal(page.nodes_with_class("desertfox-hint-text").length, 0);
  page.escape();
});

test("the key line shows in label mode, switches its words in text mode and goes with the labels", async () => {
  const page = await page_with(["Alpha one", "Beta"]);
  page.run({ action: "delete" });
  await settle();
  const line = () => page.nodes_with_class("desertfox-hint-keys").map((node) => node.textContent);
  assert.deepEqual(line(), [KEY_LINE_LABELS]);
  // First in the container, so the labels paint over it.
  const [key_line] = page.nodes_with_class("desertfox-hint-keys");
  assert.equal(key_line!.parent!.children[0], key_line);
  page.type("/");
  assert.deepEqual(line(), [KEY_LINE_TEXT]);
  page.type("<Backspace>");
  assert.deepEqual(line(), [KEY_LINE_LABELS]);
  page.escape();
  assert.deepEqual(line(), []);
});

test("hint_key_line off draws no key line", async () => {
  const page = await page_with(["Alpha one", "Beta"], { hint_key_line: false });
  page.run({ action: "delete" });
  await settle();
  assert.equal(page.nodes_with_class("desertfox-hint-keys").length, 0);
  assert.equal(page.labels().length, 2);
  page.escape();
});

test("Space and Enter typed while the hints are found wait and replay in order", async () => {
  const page = await page_with(["Alpha one", "Alpha two", "Beta"]);
  page.run({ action: "delete" });
  for (const key of ["/", "a", "l", "<Space>", "t", "<Enter>"]) assert.equal(page.type(key), "handled", key);
  await settle();
  // "al t" matches both Alpha links ("t" is in "two" only), so "Alpha two" is the one match and picks at once, ahead of the Enter.
  await after_grace();
  await settle();
  assert.deepEqual(page.links.map((link) => link.textContent), ["Alpha one", "Beta"]);
});

test("Tab and Shift-Tab move the active hint and Enter picks it", async () => {
  const page = await page_with(["Alpha one", "Alpha two", "Beta"]);
  page.run({ action: "delete" });
  await settle();
  for (const key of ["/", "a", "l", "p", "<Tab>", "<Tab>", "<S-Tab>", "<Enter>"]) page.type(key);
  await settle();
  assert.deepEqual(page.links.map((link) => link.textContent), ["Alpha one", "Beta"]);
});

test("Backspace on empty text goes back to label mode with the labels typable", async () => {
  const page = await page_with(["Alpha one", "Alpha two", "Beta"]);
  page.run({ action: "delete" });
  await settle();
  page.type("/");
  page.type("a");
  page.type("l");
  page.type("<Backspace>");
  page.type("<Backspace>");
  assert.equal(page.type("<Backspace>"), "handled");
  assert.equal(page.nodes_with_class("desertfox-hint-text").length, 0);
  assert.equal(page.labels().length, 3);
  assert.equal(page.links.length, 3);
  page.type(page.labels()[1]!.toLowerCase());
  await settle();
  assert.deepEqual(page.links.map((link) => link.textContent), ["Alpha one", "Beta"]);
});

test("a rapid rebuild after a text pick is back in label mode", async () => {
  const page = await page_with(["Alpha one", "Alpha two", "Beta"]);
  page.run({ action: "delete", rapid: true });
  await settle();
  for (const key of ["/", "b", "e", "t"]) page.type(key);
  await after_grace();
  await settle();
  assert.equal(page.links.length, 2);
  assert.equal(page.nodes_with_class("desertfox-hint-text").length, 0);
  assert.equal(page.labels().length, 2);
  assert.deepEqual(page.nodes_with_class("desertfox-hint-keys").map((node) => node.textContent), [label_key_line({ rapid: "on" })]);
  page.type(page.labels()[0]!.toLowerCase());
  await settle();
  assert.equal(page.links.length, 1);
  page.escape();
});

test("/ and text typed while the hints are found wait, then switch and filter", async () => {
  const page = await page_with(["Alpha one", "Alpha two", "Beta"]);
  page.run({ action: "delete" });
  for (const key of ["/", "b", "e", "t"]) assert.equal(page.type(key), "handled");
  await after_grace();
  await settle();
  assert.deepEqual(page.links.map((link) => link.textContent), ["Alpha one", "Alpha two"]);
});

test("Tab and Shift-Tab in label mode keep the labels and do not pick", async () => {
  const page = await page_with(["Alpha one", "Alpha two"]);
  page.run({ action: "delete" });
  await settle();
  assert.equal(page.type("<Tab>"), "handled");
  assert.equal(page.type("<S-Tab>"), "handled");
  assert.equal(page.labels().length, 2);
  assert.equal(page.links.length, 2);
  page.escape();
});

test("copy writes the address and copy_text writes the text, rapid keeps the labels", async () => {
  const page = await page_with(["one", "two"]);
  page.run({ action: "copy" });
  await settle();
  page.type(page.labels()[0]!.toLowerCase());
  await settle();
  assert.deepEqual(page.copied, ["https://example.com/one"]);
  assert.equal(page.mode(), "normal");
  const rapid_page = await page_with(["one", "two"]);
  rapid_page.run({ action: "copy_text", rapid: true });
  await settle();
  rapid_page.type(rapid_page.labels()[1]!.toLowerCase());
  await settle();
  assert.deepEqual(rapid_page.copied, ["two"]);
  assert.equal(rapid_page.labels().length, 2);
  assert.match(rapid_page.messages()[0]!, /^Copied 1 text$/);
  rapid_page.escape();
});

test("an invalid custom selector shows a notice instead of throwing", async () => {
  const page = await page_with(["one"]);
  assert.deepEqual(await page.run({ filter: "custom", selector: "a[" }), { ok: false, message: "Invalid selector: a[" });
  assert.deepEqual(page.messages(), []);
  assert.deepEqual(page.modes, []);
});

test("hint.run needs no text: it defaults to empty, which filters nothing", () => {
  const checked = check_args(registry.get("hint.run")!, { action: "here" });
  assert.deepEqual(checked, { ok: true, args: { action: "here", filter: "clickable", text: "", frames: "same_origin", rapid: false, register: "" } });
  assert.equal(check_args(registry.get("hint.run")!, { action: "copy_text", text: "x", rapid: true }).ok, true);
});

test("text keeps links only: a sole matching button is not clicked", async () => {
  const page = await page_with(["Alpha", "Beta"]);
  let clicks = 0;
  const button = page.links[1]!;
  Object.assign(button, { localName: "button", href: undefined, on_click: () => void clicks++ });
  const outcome = page.run({ text: "beta", filter: "clickable" });
  await settle();
  assert.equal(clicks, 0);
  assert.deepEqual(await outcome, { ok: false, message: "No link matches beta" });
  assert.equal(page.mode(), "normal");
});

test("text with no candidate at all shows the no-link notice", async () => {
  const page = await page_with([]);
  assert.deepEqual(await page.run({ text: "zzz" }), { ok: false, message: "No link matches zzz" });
  assert.deepEqual(page.modes, []);
});

test("keys typed while rapid mode builds again wait and replay, also when the first one picks", async () => {
  const page = await page_with(["one", "two"]);
  page.run({ action: "background", rapid: true });
  // Both keys arrive before the first build ends: the first pick starts the next build, and the second key replays there.
  assert.equal(page.type("a"), "handled");
  assert.equal(page.type("s"), "handled");
  await settle();
  assert.equal(page.sent.length, 2);
  assert.equal(page.mode(), "hint");
  assert.equal(page.labels().length, 2);
  // A key typed during a rebuild after a pick waits too.
  page.type("a");
  assert.equal(page.type("s"), "handled");
  await settle();
  assert.equal(page.sent.length, 4);
  page.escape();
});

test("keys typed behind a non-rapid label pick reach normal mode", async () => {
  const page = await page_with(["one", "two"]);
  page.run({ action: "background" });
  page.type("a");
  page.type("j");
  await settle();
  assert.equal(page.sent.length, 1);
  assert.equal(page.mode(), "normal");
  assert.deepEqual(page.held_key_batches, [["j"]]);
});

test("Escape during the build drops the queued keys", async () => {
  const page = await page_with(["one", "two"]);
  page.run({ action: "background" });
  page.type("j");
  page.escape();
  await settle();
  assert.equal(page.sent.length, 0);
  assert.deepEqual(page.held_key_batches, []);
});

// A click that focuses a textarea, as a "Search" link does. `inserted` is what `execCommand("insertText")` received.
async function page_whose_link_focuses_a_field(focuses_field: boolean, field_focused_before = false) {
  const page = await page_with(["Search"]);
  const doc = document as unknown as { activeElement?: unknown; execCommand?: unknown };
  const textarea = Object.assign(new FakeHtmlElement(), { tagName: "TEXTAREA", isContentEditable: false });
  const inserted: string[] = [];
  doc.activeElement = field_focused_before ? textarea : null;
  doc.execCommand = (command: string, _ui: boolean, text: string) => command === "insertText" && inserted.push(text) > 0;
  page.links[0]!.on_click = () => {
    if (!focuses_field) return;
    doc.activeElement = textarea;
    page.enter_insert();
  };
  return { page, inserted };
}

test("a text pick that focuses a field types the keys queued during the build into it", async () => {
  const { page, inserted } = await page_whose_link_focuses_a_field(true);
  page.run({ text: "sear" });
  page.type("a");
  page.type("b");
  await settle();
  assert.deepEqual(inserted, ["a", "b"]);
  assert.deepEqual(page.held_key_batches, []);
});

test("a label pick that focuses a field types the keys queued behind it into it", async () => {
  const { page, inserted } = await page_whose_link_focuses_a_field(true);
  page.run({ action: "here" });
  page.type("a");
  page.type("b");
  await settle();
  assert.deepEqual(inserted, ["b"]);
  assert.deepEqual(page.held_key_batches, []);
});

test("a text pick that focuses no field hands the queued keys back to the keymap", async () => {
  const { page, inserted } = await page_whose_link_focuses_a_field(false);
  page.run({ text: "sear" });
  page.type("a");
  page.type("b");
  await settle();
  assert.deepEqual(inserted, []);
  assert.deepEqual(page.held_key_batches, [["a", "b"]]);
});

test("a text pick that leaves an earlier focused field alone hands the keys back instead of typing into it", async () => {
  const { page, inserted } = await page_whose_link_focuses_a_field(false, true);
  page.run({ text: "sear" });
  page.type("a");
  page.type("b");
  await settle();
  assert.deepEqual(inserted, []);
  assert.deepEqual(page.held_key_batches, [["a", "b"]]);
});

test("caret and visual hand the picked element to the caret bundle and enter that mode, also with rapid", async () => {
  for (const action of ["caret", "visual"]) {
    const page = await page_with(["one", "two"]);
    page.run({ action, rapid: true });
    await settle();
    page.type(page.labels()[1]!.toLowerCase());
    await settle();
    assert.equal(page.caret_target().desertfox_pick_target, page.links[1]);
    assert.equal(page.mode(), action);
    assert.equal(page.labels().length, 0);
  }
});

test("caret with one text match starts at once at that link", async () => {
  const page = await page_with(["one", "two"]);
  page.run({ action: "caret", text: "two" });
  await settle();
  assert.equal(page.caret_target().desertfox_pick_target, page.links[1]);
  assert.equal(page.mode(), "caret");
});

test("a hint pick tells the background what `.` shows again and a macro keeps, and a pick that opens a link is marked from_hints", async () => {
  const page = await page_with(["one", "two"]);
  const args = { action: "tab", filter: "links", text: "", rapid: true };
  page.run(args);
  await settle();
  page.type(page.labels()[0]!.toLowerCase());
  await settle();
  const record = { type: "record_step", invocations: [{ id: "hint.run", args }], outcome: { ok: true }, pick: true };
  assert.deepEqual(page.repeat_records, [record]);
  assert.equal((page.sent.at(-1) as { from_hints?: boolean }).from_hints, true);
});

test("hint.run waits until a label is picked, then answers done and the mode change that follows does not cancel it", async () => {
  const page = await page_with(["one", "two"]);
  const answer = page.run({ action: "background" });
  await settle();
  assert.equal(await peek(answer), undefined);
  page.type(page.labels()[0]!.toLowerCase());
  assert.deepEqual(await answer, { ok: true });
  assert.equal(page.mode(), "normal");
});

test("the first build and a rapid rebuild each report a hint.build time", async () => {
  const page = await page_with(["one", "two"]);
  void page.run({ action: "background", rapid: true });
  await settle();
  assert.equal(page.timings.length, 1);
  const [timing] = page.timings as { type: string; name: string; ms: number }[];
  assert.deepEqual([timing!.type, timing!.name, timing!.ms >= 0], ["record_timing", "hint.build", true]);
  page.type(page.labels()[0]!.toLowerCase());
  await settle();
  assert.equal(page.timings.length, 2);
});

test("hint.run answers cancelled when the mode ends with no pick, and a later exit changes nothing", async () => {
  const page = await page_with(["one", "two"]);
  const answer = page.run({ action: "background" });
  await settle();
  page.escape();
  assert.deepEqual(await answer, { ok: true, cancelled: true });
  assert.equal(page.sent.length, 0);
  page.escape();
  assert.deepEqual(await answer, { ok: true, cancelled: true });
});

test("hint.run answers cancelled while the labels are still being found", async () => {
  const page = await page_with(["one", "two"]);
  const answer = page.run({ action: "background" });
  page.escape();
  assert.deepEqual(await answer, { ok: true, cancelled: true });
});

test("a new hint.run cancels the one before it", async () => {
  const page = await page_with(["one", "two"]);
  const first = page.run({ action: "background" });
  await settle();
  const second = page.run({ action: "background" });
  assert.deepEqual(await first, { ok: true, cancelled: true });
  await settle();
  assert.equal(await peek(second), undefined);
  page.escape();
});

test("a one-match text run answers done without labels", async () => {
  const page = await page_with(["Alpha", "Beta"]);
  const answer = page.run({ text: "bet", action: "background" });
  await settle();
  assert.deepEqual(await answer, { ok: true });
});

test("rapid mode answers done at the first pick and Escape later changes nothing", async () => {
  const page = await page_with(["one", "two"]);
  const answer = page.run({ action: "background", rapid: true });
  await settle();
  page.type(page.labels()[0]!.toLowerCase());
  await settle();
  assert.deepEqual(await answer, { ok: true });
  page.escape();
  assert.deepEqual(await answer, { ok: true });
});

test("Escape or zero candidates stores nothing for `.`, and a pick stores it", async () => {
  const page = await page_with(["one", "two"]);
  const answer = page.run({ action: "background" });
  await settle();
  page.escape();
  await answer;
  assert.deepEqual(page.repeat_records, []);
  const none = await page_with([]);
  none.run({ action: "background" });
  assert.deepEqual(none.repeat_records, []);
  const picked = await page_with(["one", "two"]);
  picked.run({ action: "background" });
  await settle();
  picked.type(picked.labels()[0]!.toLowerCase());
  await settle();
  assert.equal(picked.repeat_records.length, 1);
});

test("hint.run answers done only after the picked link has been opened", async () => {
  const page = await page_with(["one", "two"]);
  let opened!: (value: unknown) => void;
  const held = new Promise((resolve) => (opened = resolve));
  page.hold_sends(() => held);
  const answer = page.run({ action: "background" });
  await settle();
  page.type(page.labels()[0]!.toLowerCase());
  assert.equal(await peek(answer), undefined);
  opened({ ok: true });
  assert.deepEqual(await answer, { ok: true });
});

test("a hint copy leaves the text in the unnamed register, and in the named one a register arg names", async () => {
  const page = await page_with(["one", "two"]);
  const plain = page.run({ action: "copy" });
  await settle();
  page.type(page.labels()[0]!.toLowerCase());
  await plain;
  const named = await page_with(["one", "two"]);
  const answer = named.run({ action: "copy_text", register: "b" });
  await settle();
  named.type(named.labels()[1]!.toLowerCase());
  assert.deepEqual(await answer, { ok: true });
  assert.deepEqual(page.yanked, [{ type: "register_yank", name: "", text: "https://example.com/one", linewise: false, written: true }]);
  assert.deepEqual(named.yanked, [{ type: "register_yank", name: "b", text: "two", linewise: false, written: true }]);
});

test("a hint copy into the black hole copies nothing and shows no message", async () => {
  const page = await page_with(["one", "two"]);
  const answer = page.run({ action: "copy", register: "_" });
  await settle();
  page.type(page.labels()[0]!.toLowerCase());
  assert.deepEqual(await answer, { ok: true });
  assert.deepEqual([page.copied, page.yanked, page.messages()], [[], [], []]);
});

test("a refused hint copy answers failed with one message, and a good copy answers done", async () => {
  const page = await page_with(["one", "two"]);
  page.refuse_clipboard();
  const answer = page.run({ action: "copy" });
  await settle();
  page.type(page.labels()[0]!.toLowerCase());
  await settle();
  assert.deepEqual(await answer, { ok: false, message: "Could not copy to the clipboard" });
  assert.deepEqual(page.messages(), []);

  const good = await page_with(["one", "two"]);
  const done = good.run({ action: "copy" });
  await settle();
  good.type(good.labels()[0]!.toLowerCase());
  assert.deepEqual(await done, { ok: true });
  assert.deepEqual(good.copied, ["https://example.com/one"]);
});

test("a refused open stops the sequence quietly, and a later rapid pick whose open is refused shows nothing", async () => {
  const page = await page_with(["one", "two"]);
  page.hold_sends(async () => ({ ok: false, refusal: { id: "open.url", message: "No such tab" } }));
  const answer = page.run({ action: "background", rapid: true });
  await settle();
  page.type(page.labels()[0]!.toLowerCase());
  await settle();
  assert.deepEqual(await answer, { ok: true, cancelled: true });
  page.type(page.labels()[0]!.toLowerCase());
  await settle();
  assert.deepEqual(page.messages(), []);
  page.escape();
});

test("a pick whose action throws answers failed, and one whose open reply is lost answers cancelled", async () => {
  const thrown = await page_with(["one", "two"]);
  thrown.links[0]!.on_click = () => {
    throw new Error("can't access dead object");
  };
  const failed = thrown.run({ action: "here" });
  await settle();
  thrown.type(thrown.labels()[0]!.toLowerCase());
  assert.deepEqual(await failed, { ok: false, message: "can't access dead object" });

  const lost = await page_with(["one", "two"]);
  lost.hold_sends(() => Promise.reject(new Error("The message channel closed")));
  const cancelled = lost.run({ action: "background" });
  await settle();
  lost.type(lost.labels()[0]!.toLowerCase());
  assert.deepEqual(await cancelled, { ok: true, cancelled: true });
});

test("rapid delete: the keys typed since the last pick are dropped when the page stays empty", async () => {
  const page = await page_with(["one", "two"]);
  page.run({ action: "delete", rapid: true });
  await settle();
  page.type(page.labels()[0]!.toLowerCase());
  await settle();
  page.type(page.labels()[0]!.toLowerCase());
  assert.equal(page.type("j"), "handled");
  await settle();
  assert.equal(page.type("k"), "handled", "a key in the wait for the late read is held");
  assert.deepEqual(page.held_key_batches, []);
  await after_late_read();
  assert.equal(page.mode(), "normal");
  assert.deepEqual(page.held_key_batches, []);
});

test("a first build with nothing in view hands the keys typed meanwhile back", async () => {
  const page = await page_with(["one", "two"]);
  page.hide_all();
  const outcome = page.run({});
  assert.equal(page.type("j"), "handled");
  await settle();
  assert.deepEqual(await outcome, { ok: false, message: "No hints on this page" });
  assert.equal(page.mode(), "normal");
  assert.deepEqual(page.held_key_batches, [["j"]]);
});

test("text with one match hands the keys typed meanwhile back", async () => {
  const page = await page_with(["Alpha", "Beta"]);
  page.run({ text: "bet", action: "background" });
  assert.equal(page.type("j"), "handled");
  await settle();
  assert.equal(page.sent.length, 1);
  assert.equal(page.mode(), "normal");
  assert.deepEqual(page.held_key_batches, [["j"]]);
});

test("keys handed back keep the order they were typed in", async () => {
  const page = await page_with(["one"]);
  page.hide_all();
  page.run({});
  for (const key of ["j", "k", "a", "j"]) page.type(key);
  await settle();
  assert.deepEqual(page.held_key_batches, [["j", "k", "a", "j"]]);
});

test("no keys typed during a failed build hand nothing back", async () => {
  const page = await page_with(["one"]);
  page.hide_all();
  page.run({});
  await settle();
  assert.deepEqual(page.held_key_batches, []);
});

test("prompt opens the line with the command and the address, and stays pending until the line closes", async () => {
  const page = await page_with(["one", "two"]);
  const answer = page.run({ action: "prompt", command: "open" });
  await settle();
  page.type(page.labels()[1]!.toLowerCase());
  await settle();
  assert.deepEqual(page.lines, ["open https://example.com/two"]);
  assert.equal(page.mode(), "cmdline");
  assert.equal(await peek(answer), undefined);
  page.close_line();
  assert.deepEqual(await answer, { ok: true });
});

test("prompt takes the command the binding names and quotes an address the line would split", async () => {
  const page = await page_with(["a b", "it's", "plain"]);
  page.links[0]!.href = "https://example.com/a b";
  page.links[1]!.href = "https://example.com/it's";
  page.run({ action: "prompt", command: "open --tab" });
  await settle();
  page.type(page.labels()[0]!.toLowerCase());
  await settle();
  assert.deepEqual(page.lines, ["open --tab 'https://example.com/a b'"]);
  page.close_line();
  const second = await page_with(["it's"]);
  second.links[0]!.href = "https://example.com/it's";
  second.run({ action: "prompt", command: "open", text: "it" });
  await settle();
  assert.deepEqual(second.lines, ["open 'https://example.com/it'\\''s'"]);
});

test("prompt on an element with no address refuses and opens no line", async () => {
  const page = await page_with(["one"]);
  page.links[0]!.href = undefined as never;
  const answer = page.run({ action: "prompt", command: "open", filter: "all" });
  await settle();
  page.type(page.labels()[0]!.toLowerCase());
  assert.deepEqual(await answer, { ok: false, message: "This element has no web address" });
  assert.deepEqual(page.lines, []);
});

test("prompt ignores rapid: one pick ends hint mode", async () => {
  const page = await page_with(["one", "two"]);
  page.run({ action: "prompt", command: "open", rapid: true });
  await settle();
  page.type(page.labels()[0]!.toLowerCase());
  await settle();
  assert.equal(page.lines.length, 1);
  assert.equal(page.labels().length, 0);
  assert.equal(page.mode(), "cmdline");
});

test("a key typed while the labels were built is held until the line is up, never run in normal mode", async () => {
  const page = await page_with(["one", "two"]);
  page.run({ action: "prompt", command: "open", text: "two" });
  assert.equal(page.type("x"), "handled");
  await settle();
  assert.deepEqual(page.modes, ["hint", "normal", "cmdline"]);
  assert.deepEqual(page.lines, ["open https://example.com/two"]);
  assert.deepEqual(page.held_key_batches, [["x"]]);
});

test("rapid copy collects the picks into one list without a repeat and rewrites the register each time", async () => {
  const page = await page_with(["one", "two", "three"]);
  page.run({ action: "copy", rapid: true, register: "a" });
  await settle();
  const pick = async (index: number) => {
    page.type(page.labels()[index]!.toLowerCase());
    await settle();
  };
  await pick(0);
  await pick(2);
  await pick(0);
  assert.deepEqual(page.copied, ["https://example.com/one", "https://example.com/one\nhttps://example.com/three", "https://example.com/one\nhttps://example.com/three"]);
  assert.equal(page.yanked.length, 3);
  assert.deepEqual(page.messages().slice(0, 2), ["Copied 1 address", "Copied 2 addresses"]);
  page.escape();
});

test("rapid copy_text collects the texts and a repeat adds nothing", async () => {
  const page = await page_with(["one", "two"]);
  page.run({ action: "copy_text", rapid: true });
  await settle();
  for (const index of [1, 0, 1]) {
    page.type(page.labels()[index]!.toLowerCase());
    await settle();
  }
  assert.deepEqual(page.copied.at(-1), "two\none");
  assert.equal(page.messages().at(-1), "Copied 2 texts");
  page.escape();
});

test("rapid copy_text skips an empty pick, so the list has no blank line", async () => {
  const page = await page_with(["one", "two"]);
  page.links[0]!.textContent = "";
  page.run({ action: "copy_text", rapid: true });
  await settle();
  for (const index of [0, 1]) {
    page.type(page.labels()[index]!.toLowerCase());
    await settle();
  }
  assert.equal(page.copied.at(-1), "two");
  page.escape();
});

test("hint_remove from the background drops its matches, and every run asks again, so an edit applies to the next run", async () => {
  const page = await page_with(["one", "two", "three"]);
  page.set_hint_selectors({ hint_remove: [".text-two"] });
  page.run({ filter: "links" });
  await settle();
  assert.equal(page.labels().length, 2);
  page.escape();
  page.set_hint_selectors({});
  page.run({ filter: "links" });
  await settle();
  assert.equal(page.labels().length, 3);
  assert.equal(page.selector_asks(), 2);
  page.escape();
});

test("a rapid session asks for the selectors once, at its start", async () => {
  const page = await page_with(["one", "two", "three"]);
  page.set_hint_selectors({ hint_remove: [".text-three"] });
  page.run({ action: "background", rapid: true });
  await settle();
  page.type(page.labels()[0]!.toLowerCase());
  await settle();
  assert.equal(page.labels().length, 2);
  assert.equal(page.selector_asks(), 1);
  page.escape();
});

test("a hint selector that does not parse is skipped with one notice, and the others still apply", async () => {
  const page = await page_with(["one", "two", "three"]);
  page.set_hint_selectors({ hint_add: ["a["], hint_remove: ["div[", ".text-one"] });
  page.run({ filter: "links" });
  await settle();
  assert.equal(page.labels().length, 2);
  assert.deepEqual(page.toasts, ["Skipped hint selectors that do not parse: a[, div["]);
  page.escape();
});

test("a second hint.run while the first waits for its selectors cancels the first, and one set of labels shows", async () => {
  const page = await page_with(["one", "two"]);
  const first = page.run({ action: "background" });
  const second = page.run({ action: "background" });
  assert.deepEqual(await first, { ok: true, cancelled: true });
  await settle();
  assert.equal(page.labels().length, 2);
  assert.equal(await peek(second), undefined);
  page.escape();
  assert.deepEqual(await second, { ok: true, cancelled: true });
});

test("hints start with no site selectors when the ask fails", async () => {
  const page = await page_with(["one", "two"]);
  page.set_hint_selectors(() => Promise.reject(new Error("no background")));
  page.run({ filter: "links" });
  await settle();
  assert.equal(page.labels().length, 2);
  page.escape();
});

test("hints start with no site selectors when the background never answers, and keys typed meanwhile reach hint mode", async () => {
  const page = await page_with(["one", "two"]);
  page.set_hint_selectors(() => new Promise(() => {}));
  page.run({ filter: "links" });
  page.type("j");
  await new Promise((resolve) => setTimeout(resolve, 2100));
  await settle();
  assert.equal(page.mode(), "hint");
  assert.equal(page.labels().length, 2);
  assert.deepEqual(page.held_key_batches, []);
  page.escape();
});

// Hints across frames (`frames=all_frames`). The background's answers stand in for `src/background/hint_frames.ts`.
const types_sent = (page: { sent: unknown[] }) => page.sent.map((message) => (message as { type: string }).type);
const across_answer = (labels: string[], own_labels: string[], texts: string[] = labels.map(() => "")) => () => ({ ok: true, session_id: "s1", labels, own_labels, texts });
const typed_relays = (page: { sent: unknown[] }) => page.sent.filter((message) => (message as { type: string }).type === "hint_frames_typed");
const opened = (page: { sent: unknown[] }) => page.sent.flatMap((message) => ((message as { type: string }).type === "run" ? [(message as { invocations: { args: { url: string } }[] }).invocations[0]!.args.url] : []));

test("across frames the keyboard frame sends its count, draws its own share and picks its own label here", async () => {
  const page = await page_with(["one", "two", "three"]);
  page.answer_start(across_answer(["a", "s", "d", "f", "g"], ["s", "d", "f"]));
  void page.run({ action: "background", frames: "all_frames" });
  await settle();
  assert.deepEqual(page.sent[0], { type: "hint_frames_start", letters: "asdfghjkl", args: { action: "background", filter: "links", rapid: false, frames: "all_frames" }, count: 3, texts: ["one", "two", "three"], hidden_frames: [] });
  assert.deepEqual(page.labels(), ["s", "d", "f"]);
  page.type("d");
  await settle();
  assert.deepEqual(opened(page), ["https://example.com/two"]);
  assert.deepEqual(types_sent(page), ["hint_frames_start", "hint_frames_typed", "hint_frames_end", "run"]);
  assert.equal(page.mode(), "normal");
});

// What a sidebar panel or popup of another add-on gets for both (`SURFACE_ROUTES`, "silent").
test("with no answer to its start and none to its step, hints draw this frame's own labels at once and a pick works", async () => {
  const page = await page_with(["one", "two"]);
  page.answer_start(() => undefined);
  void page.run({ action: "background", frames: "all_frames" });
  await settle();
  assert.equal(page.labels().length, 2);
  page.type(page.labels()[1]!.toLowerCase());
  await settle();
  assert.deepEqual(opened(page), ["https://example.com/two"]);
  assert.equal(page.repeat_records.length, 1, "the step was sent, and its missing answer raised no rejection, which would fail this file");
});

test("a parked frame makes the default frames setting hint across frames, and a page with no link of its own still starts", async () => {
  const page = await page_with([]);
  page.park_frame();
  page.answer_start(across_answer(["a", "s"], []));
  void page.run({ action: "here" });
  await settle();
  assert.deepEqual(types_sent(page).slice(0, 1), ["hint_frames_start"], "the start goes to the background");
  assert.equal((page.sent[0] as { count: number }).count, 0);
});

test("without a parked frame the default frames setting stays in this frame", async () => {
  const page = await page_with(["one"]);
  void page.run({ action: "here" });
  await settle();
  assert.equal(types_sent(page).includes("hint_frames_start"), false);
});

test("across frames a label of another frame goes to the background before hint mode ends, and its answer is the pick's", async () => {
  const page = await page_with(["one"]);
  page.answer_start(across_answer(["a", "s"], ["a"]));
  // The typed relay, the pick and the end each wait here, in that order.
  const answers: ((outcome: Outcome) => void)[] = [];
  page.hold_sends(() => new Promise((resolve) => answers.push(resolve)));
  const answer = page.run({ frames: "all_frames" });
  await settle();
  page.type("s");
  await settle();
  assert.deepEqual(types_sent(page), ["hint_frames_start", "hint_frames_typed", "hint_frames_pick", "hint_frames_end"]);
  assert.deepEqual(page.sent[2], { type: "hint_frames_pick", session_id: "s1", label: "s" });
  assert.equal(await peek(answer), undefined);
  answers[1]!({ ok: false, message: "That hint is gone" });
  assert.deepEqual(await answer, { ok: false, message: "That hint is gone" });
});

test("across frames text mode ranks a text another frame owns and picks that frame's label", async () => {
  const page = await page_with(["Alpha", "Beta"]);
  page.answer_start(across_answer(["a", "s", "d"], ["s", "d"], ["Gamma", "Alpha", "Beta"]));
  void page.run({ action: "background", frames: "all_frames" });
  await settle();
  page.type("/");
  page.type("g");
  await after_grace();
  assert.deepEqual(typed_relays(page), [
    { type: "hint_frames_typed", session_id: "s1", typed: "/", matches: ["a", "s", "d"], active: "a" },
    { type: "hint_frames_typed", session_id: "s1", typed: "/", matches: ["a"], active: "a" },
  ]);
  assert.deepEqual(page.sent.find((message) => (message as { type: string }).type === "hint_frames_pick"), { type: "hint_frames_pick", session_id: "s1", label: "a" });
  assert.deepEqual(opened(page), []);
});

test("across frames text mode ranks this frame's own hints from the answer's texts, and Enter picks the active one", async () => {
  const page = await page_with(["Alpha", "Beta"]);
  page.answer_start(across_answer(["a", "s", "d"], ["s", "d"], ["Gamma", "Alpha", "Beta"]));
  void page.run({ action: "background", frames: "all_frames" });
  await settle();
  page.type("/");
  page.type("b");
  await after_grace();
  assert.deepEqual(typed_relays(page).at(-1), { type: "hint_frames_typed", session_id: "s1", typed: "/", matches: ["d"], active: "d" });
  assert.deepEqual(opened(page), ["https://example.com/Beta"]);
});

test("across frames text mode with several matches cycles the active hint with Tab over both frames, and Enter picks the other frame's", async () => {
  const page = await page_with(["Alpha"]);
  page.answer_start(across_answer(["a", "s"], ["s"], ["Alps", "Alpha"]));
  void page.run({ action: "background", frames: "all_frames" });
  await settle();
  page.type("/");
  page.type("a");
  page.type("l");
  await settle();
  assert.deepEqual(typed_relays(page).at(-1), { type: "hint_frames_typed", session_id: "s1", typed: "/", matches: ["a", "s"], active: "a" });
  page.type("<Tab>");
  assert.deepEqual(typed_relays(page).at(-1), { type: "hint_frames_typed", session_id: "s1", typed: "/", matches: ["a", "s"], active: "s" });
  page.type("<Tab>");
  assert.deepEqual(typed_relays(page).at(-1), { type: "hint_frames_typed", session_id: "s1", typed: "/", matches: ["a", "s"], active: "a" });
  page.type("<Enter>");
  await settle();
  assert.deepEqual(page.sent.find((message) => (message as { type: string }).type === "hint_frames_pick"), { type: "hint_frames_pick", session_id: "s1", label: "a" });
});

test("another frame hides the labels outside the text matches and marks the active one", async () => {
  const page = await page_with(["one", "two", "three"]);
  page.deliver({ type: "hint_frames_collect", session_id: "s1", args: { action: "background", filter: "links" } });
  await settle();
  page.deliver({ type: "hint_frames_labels", session_id: "s1", labels: ["a", "s", "d"] });
  page.deliver({ type: "hint_frames_typed", session_id: "s1", typed: "/", matches: ["s", "x"], active: "s" });
  assert.deepEqual(page.labels(), ["s"]);
  page.deliver({ type: "hint_frames_typed", session_id: "s1", typed: "/", matches: [] });
  assert.deepEqual(page.labels(), []);
  page.deliver({ type: "hint_frames_typed", session_id: "s1", typed: "" });
  assert.deepEqual(page.labels(), ["a", "s", "d"]);
});

test("across frames a background that does not answer leaves the frame its own labels", async () => {
  const page = await page_with(["one", "two"]);
  void page.run({ action: "background", frames: "all_frames" });
  await settle();
  assert.deepEqual(page.labels(), ["a", "s"]);
  page.type("s");
  await settle();
  assert.deepEqual(types_sent(page), ["hint_frames_start", "run"]);
});

test("across frames an ended answer cancels the run and draws no labels of its own", async () => {
  const page = await page_with(["one", "two"]);
  page.answer_start(() => ({ ok: false, reason: "ended" }));
  assert.deepEqual(await page.run({ frames: "all_frames" }), { ok: true, cancelled: true });
  assert.equal(page.labels().length, 0);
  assert.equal(page.mode(), "normal");
});

test("across frames Escape before the labels come ends the session the background then answers", async () => {
  const page = await page_with(["one"]);
  let answer_start!: (answer: unknown) => void;
  page.answer_start(() => new Promise((resolve) => (answer_start = resolve)));
  void page.run({ frames: "all_frames" });
  await settle();
  page.escape();
  answer_start(across_answer(["a"], ["a"])());
  await settle();
  assert.deepEqual(page.sent.at(-1), { type: "hint_frames_end", session_id: "s1" });
  assert.equal(page.labels().length, 0);
});

test("across frames rapid starts a new session after each pick, and the keys and the end go to the new one", async () => {
  const page = await page_with(["one", "two"]);
  let starts = 0;
  page.answer_start(() => ({ ok: true, session_id: `s${++starts}`, labels: ["a", "s", "d"], own_labels: ["a", "s"] }));
  void page.run({ action: "background", rapid: true, frames: "all_frames" });
  await settle();
  page.type("d");
  await settle();
  assert.deepEqual(types_sent(page), ["hint_frames_start", "hint_frames_typed", "hint_frames_pick", "hint_frames_end", "hint_frames_start"]);
  assert.equal(page.mode(), "hint");
  page.type("d");
  await settle();
  assert.deepEqual(page.sent.slice(5, 7), [{ type: "hint_frames_typed", session_id: "s2", typed: "d" }, { type: "hint_frames_pick", session_id: "s2", label: "d" }]);
  page.escape();
  assert.deepEqual(page.sent.at(-1), { type: "hint_frames_end", session_id: "s3" });
});

test("across frames Escape between the drop of the labels and the next start still ends the old session after a rapid pick", async () => {
  const page = await page_with(["one", "two"]);
  let starts = 0;
  page.answer_start(() => ({ ok: true, session_id: `s${++starts}`, labels: ["a", "s", "d"], own_labels: ["a", "s"] }));
  void page.run({ action: "background", rapid: true, frames: "all_frames" });
  await settle();
  const release = page.hold_visibility();
  page.type("d");
  await settle();
  page.escape();
  release();
  await settle();
  assert.equal(starts, 1);
  assert.equal(page.sent.filter((message) => (message as { type: string }).type === "hint_frames_end").length, 1);
  assert.deepEqual(page.sent.at(-1), { type: "hint_frames_end", session_id: "s1" });
  assert.equal(page.mode(), "normal");
});

test("across frames Escape between the drop of the labels and the next start still ends the old session after r", async () => {
  const page = await page_with(["one"]);
  let starts = 0;
  page.answer_start(() => ({ ok: true, session_id: `s${++starts}`, labels: ["a", "s"], own_labels: ["a"] }));
  void page.run({ frames: "all_frames" });
  await settle();
  const release = page.hold_visibility();
  page.type("r");
  await settle();
  page.escape();
  release();
  await settle();
  assert.equal(starts, 1);
  assert.deepEqual(page.sent.at(-1), { type: "hint_frames_end", session_id: "s1" });
  assert.equal(page.mode(), "normal");
});

test("across frames a frame with no hints of its own still asks the other frames, and picks theirs", async () => {
  const page = await page_with([]);
  page.answer_start(across_answer(["a", "s"], []));
  const answer = page.run({ frames: "all_frames" });
  await settle();
  assert.deepEqual(page.sent[0], { type: "hint_frames_start", letters: "asdfghjkl", args: { action: "here", filter: "links", rapid: false, frames: "all_frames" }, count: 0, texts: [], hidden_frames: [] });
  assert.equal(page.mode(), "hint");
  page.type("s");
  await settle();
  assert.deepEqual(page.sent.at(-2), { type: "hint_frames_pick", session_id: "s1", label: "s" });
  assert.deepEqual(await answer, { ok: true });
});

test("across frames with no hints in any frame shows the notice", async () => {
  const page = await page_with([]);
  page.answer_start(across_answer([], []));
  assert.deepEqual(await page.run({ frames: "all_frames" }), { ok: false, message: "No hints on this page" });
  assert.equal(page.mode(), "normal");
});

test("across frames a start the background never answers gives up after its wait, keeps this frame's labels and takes collects again", async () => {
  const page = await page_with(["one", "two"]);
  page.answer_start(() => new Promise(() => {}));
  void page.run({ frames: "all_frames" });
  await settle();
  assert.equal(page.labels().length, 0);
  await new Promise((resolve) => setTimeout(resolve, 2100));
  assert.deepEqual(page.labels(), ["a", "s"]);
  page.escape();
  page.deliver({ type: "hint_frames_collect", session_id: "s9", args: { action: "here", filter: "links" } });
  await settle();
  assert.deepEqual(page.sent.at(-1), { type: "hint_frames_report", session_id: "s9", count: 2, texts: ["one", "two"], hidden_frames: [] });
});

// The fake window is 800 by 600.
const box = (left: number, top: number, width: number, height: number) => ({ left, top, right: left + width, bottom: top + height, width, height });

test("the report and the start name the child frames with no part in view: below, beside, with no area or with no box, and leave out one in view, one partly in view and one not made yet, also inside a shadow root, and none inside a readable frame", async () => {
  const frames = [
    { box: box(0, 0, 300, 200), frame_id: 11 },
    { box: box(0, 3200, 300, 200), frame_id: 12 },
    { box: box(900, 0, 300, 200), frame_id: 13 },
    { box: box(0, 0, 0, 0), frame_id: 14 },
    { box: box(10, 10, 300, 0), frame_id: 15 },
    { box: box(0, 550, 300, 200), frame_id: 16 },
    { box: box(0, 3200, 300, 200), frame_id: -1 },
  ];
  const collected = await page_with(["one"]);
  collected.frames.push(...frames);
  collected.shadow_frames.push({ box: box(0, 3200, 300, 200), frame_id: 21 }, { box: box(0, 0, 300, 200), frame_id: 22 });
  // A readable frame in view whose own off-screen child is left to that frame's report.
  collected.frames.push({ box: box(0, 300, 300, 200), frame_id: 31, inner: [{ box: box(0, 3200, 300, 200), frame_id: 32 }] });
  collected.deliver({ type: "hint_frames_collect", session_id: "s1", args: { action: "here", filter: "links" } });
  await settle();
  assert.deepEqual((collected.sent.at(-1) as { hidden_frames: number[] }).hidden_frames, [12, 13, 14, 15, 21]);
  const keyboard = await page_with(["one"]);
  keyboard.frames.push(...frames);
  keyboard.answer_start(across_answer(["a"], ["a"]));
  void keyboard.run({ action: "background", frames: "all_frames" });
  await settle();
  assert.deepEqual((keyboard.sent[0] as { hidden_frames: number[] }).hidden_frames, [12, 13, 14, 15]);
});

test("a frame the user never entered starts its content script for the bundle, and draws its labels", async () => {
  const page = await page_with(["one", "two"], {}, { unfocused: true });
  page.deliver({ type: "hint_frames_collect", session_id: "s1", args: { action: "here", filter: "links" } });
  await settle();
  assert.deepEqual(page.sent, [{ type: "hint_frames_report", session_id: "s1", count: 2, texts: ["one", "two"], hidden_frames: [] }]);
  page.deliver({ type: "hint_frames_labels", session_id: "s1", labels: ["d", "f"] });
  assert.deepEqual(page.labels(), ["d", "f"]);
});

test("another frame reports its count, takes a prefix before its labels, and runs the pick it owns", async () => {
  const page = await page_with(["one", "two", "three"]);
  page.deliver({ type: "hint_frames_collect", session_id: "s1", args: { action: "background", filter: "links" } });
  await settle();
  assert.deepEqual(page.sent, [{ type: "hint_frames_report", session_id: "s1", count: 3, texts: ["one", "two", "three"], hidden_frames: [] }]);
  page.deliver({ type: "hint_frames_typed", session_id: "s1", typed: "k" });
  page.deliver({ type: "hint_frames_labels", session_id: "s1", labels: ["j", "kj", "kk"] });
  assert.deepEqual(page.labels(), ["kj", "kk"]);
  page.deliver({ type: "hint_frames_typed", session_id: "s1", typed: "kk" });
  assert.deepEqual(page.labels(), ["kk"]);
  assert.equal(page.mode(), "normal");
  assert.deepEqual(await page.deliver({ type: "hint_frames_pick", session_id: "s1", label: "kk" }), { ok: true });
  assert.deepEqual(opened(page), ["https://example.com/three"]);
  assert.equal(page.labels().length, 0);
  assert.equal(page.active_listeners.size, 0);
});

test("a second ask for the session a frame holds sends the same count again and keeps its candidates, and an ask for a newer session recounts", async () => {
  const page = await page_with(["one", "two"]);
  page.deliver({ type: "hint_frames_collect", session_id: "s1", args: { action: "background", filter: "links" } });
  await settle();
  page.links.pop();
  page.deliver({ type: "hint_frames_collect", session_id: "s1", args: { action: "background", filter: "links" } });
  await settle();
  const report = (session_id: string, texts: string[]) => ({ type: "hint_frames_report", session_id, count: texts.length, texts, hidden_frames: [] });
  assert.deepEqual(page.sent, [report("s1", ["one", "two"]), report("s1", ["one", "two"])]);
  page.deliver({ type: "hint_frames_labels", session_id: "s1", labels: ["a", "s"] });
  assert.deepEqual(page.labels(), ["a", "s"]);
  page.deliver({ type: "hint_frames_collect", session_id: "s2", args: { action: "background", filter: "links" } });
  await settle();
  assert.deepEqual(page.sent.at(-1), report("s2", ["one"]));
});

test("another frame copies with the stored strip_tracking_params, not the shipped list", async () => {
  const page = await page_with(["one?utm_source=x"], { strip_tracking_params: [] });
  page.deliver({ type: "hint_frames_collect", session_id: "s1", args: { action: "copy", filter: "links" } });
  await settle();
  page.deliver({ type: "hint_frames_labels", session_id: "s1", labels: ["a"] });
  assert.deepEqual(await page.deliver({ type: "hint_frames_pick", session_id: "s1", label: "a" }), { ok: true, text: "https://example.com/one?utm_source=x" });
});

test("the end of the session the keyboard frame holds leaves hint mode there, and the end of another session does not", async () => {
  const page = await page_with(["one"]);
  page.answer_start(across_answer(["a"], ["a"]));
  void page.run({ frames: "all_frames" });
  await settle();
  page.deliver({ type: "hint_frames_end", session_id: "s0" });
  assert.equal(page.mode(), "hint");
  page.deliver({ type: "hint_frames_end", session_id: "s1" });
  assert.equal(page.mode(), "normal");
  assert.equal(page.labels().length, 0);
});

test("another frame ignores every message of another session, and the end of its own clears its labels", async () => {
  const page = await page_with(["one", "two"]);
  page.deliver({ type: "hint_frames_collect", session_id: "s1", args: { action: "here", filter: "links" } });
  await settle();
  page.deliver({ type: "hint_frames_labels", session_id: "s0", labels: ["a", "s"] });
  assert.equal(page.labels().length, 0);
  page.deliver({ type: "hint_frames_labels", session_id: "s1", labels: ["a", "s"] });
  page.deliver({ type: "hint_frames_typed", session_id: "s0", typed: "a" });
  page.deliver({ type: "hint_frames_end", session_id: "s0" });
  assert.equal(page.deliver({ type: "hint_frames_pick", session_id: "s0", label: "a" }), undefined);
  assert.deepEqual(page.labels(), ["a", "s"]);
  page.deliver({ type: "hint_frames_end", session_id: "s1" });
  assert.equal(page.labels().length, 0);
  assert.equal(page.host_count(), 0);
});

test("a frame that starts hints across frames ignores the collect, because its start carries its count", async () => {
  const page = await page_with(["one"]);
  page.answer_start(() => {
    page.deliver({ type: "hint_frames_collect", session_id: "s1", args: { filter: "links" } });
    return across_answer(["a", "s"], ["a"])();
  });
  void page.run({ frames: "all_frames" });
  await settle();
  assert.deepEqual(types_sent(page), ["hint_frames_start"]);
  assert.deepEqual(page.labels(), ["a"]);
  page.escape();
});

test("across frames a frame its parent can read labels nothing itself, because the parent's walk labels it", async () => {
  const page = await page_with(["one", "two"], {}, { in_readable_frame: true });
  page.deliver({ type: "hint_frames_collect", session_id: "s1", args: { action: "here", filter: "links", frames: "all_frames" } });
  await settle();
  assert.deepEqual(page.sent, [{ type: "hint_frames_report", session_id: "s1", count: 0, texts: [], hidden_frames: [] }]);
});

test("a frame its parent can read labels its own targets when it alone is asked, as a parked frame inside a frame of the same origin is", async () => {
  const page = await page_with(["one", "two"], {}, { in_readable_frame: true });
  page.deliver({ type: "hint_frames_collect", session_id: "s1", args: { action: "here", filter: "links", frames: "same_origin" } });
  await settle();
  assert.deepEqual(page.sent, [{ type: "hint_frames_report", session_id: "s1", count: 2, texts: ["one", "two"], hidden_frames: [] }]);
});

test("across frames a keyboard frame its parent can read sends no count of its own", async () => {
  const page = await page_with(["one", "two"], {}, { in_readable_frame: true });
  page.answer_start(across_answer(["a", "s"], []));
  void page.run({ frames: "all_frames" });
  await settle();
  assert.equal((page.sent[0] as { count: number }).count, 0);
  assert.equal(page.labels().length, 0);
  page.escape();
});

test("another frame focuses its window before a focus pick, and not before a link pick", async () => {
  const page = await page_with(["one", "two"]);
  page.deliver({ type: "hint_frames_collect", session_id: "s1", args: { action: "background", filter: "links" } });
  await settle();
  page.deliver({ type: "hint_frames_labels", session_id: "s1", labels: ["a", "s"] });
  await page.deliver({ type: "hint_frames_pick", session_id: "s1", label: "a" });
  assert.equal(page.window_focuses(), 0);
  page.deliver({ type: "hint_frames_collect", session_id: "s2", args: { action: "focus", filter: "links" } });
  await settle();
  page.deliver({ type: "hint_frames_labels", session_id: "s2", labels: ["a", "s"] });
  await page.deliver({ type: "hint_frames_pick", session_id: "s2", label: "s" });
  assert.equal(page.window_focuses(), 1);
});

test("the frame marks its own entry just before it focuses its window, for a focus pick only", async () => {
  const page = await page_with(["one", "two"]);
  page.deliver({ type: "hint_frames_collect", session_id: "s1", args: { action: "background", filter: "links" } });
  await settle();
  page.deliver({ type: "hint_frames_labels", session_id: "s1", labels: ["a", "s"] });
  await page.deliver({ type: "hint_frames_pick", session_id: "s1", label: "a" });
  assert.deepEqual(types_sent(page).filter((type) => type === "frame_cue"), []);
  page.deliver({ type: "hint_frames_collect", session_id: "s2", args: { action: "focus", filter: "links" } });
  await settle();
  page.deliver({ type: "hint_frames_labels", session_id: "s2", labels: ["a", "s"] });
  await page.deliver({ type: "hint_frames_pick", session_id: "s2", label: "s" });
  assert.deepEqual(page.sent.filter((message) => (message as { type: string }).type === "frame_cue"), [{ type: "frame_cue", toast: false }]);
});

// The background's answer to a pick of the other frame's label: the text its owner handed over.
const answer_picks_with = (page: { hold_sends: (held: (message: unknown) => Promise<unknown>) => void }, answers: Record<string, unknown>) =>
  page.hold_sends(async (message) => ((message as { type: string }).type === "hint_frames_pick" ? answers[(message as { label: string }).label] : undefined));

test("across frames a rapid copy joins the picks of both frames into one list, and the toast draws here", async () => {
  const page = await page_with(["one"]);
  page.answer_start(across_answer(["a", "s"], ["a"]));
  answer_picks_with(page, { s: { ok: true, text: "two" } });
  void page.run({ action: "copy_text", rapid: true, frames: "all_frames" });
  await settle();
  page.type("a");
  await settle();
  assert.deepEqual(page.copied, ["one"]);
  page.type("s");
  await settle();
  assert.deepEqual(page.copied, ["one", "one\ntwo"]);
  assert.deepEqual(page.messages().at(-1), "Copied 2 texts");
  assert.equal(page.mode(), "hint");
  page.type("s");
  await settle();
  assert.equal(page.copied.at(-1), "one\ntwo");
  assert.equal(page.messages().at(-1), "Copied 2 texts");
});

test("across frames a copy of another frame goes through this frame's register and names its kind in the toast", async () => {
  const page = await page_with(["one"]);
  page.answer_start(across_answer(["a", "s"], ["a"]));
  answer_picks_with(page, { s: { ok: true, text: "div > a", what: "selector" } });
  void page.run({ action: "copy_selector", frames: "all_frames" });
  await settle();
  page.type("s");
  await settle();
  assert.deepEqual(page.copied, ["div > a"]);
  assert.equal(page.messages().at(-1), "Copied selector");
  assert.equal(page.mode(), "normal");
});

test("across frames prompt opens the line here with the text its owner handed over", async () => {
  const page = await page_with(["one"]);
  page.answer_start(across_answer(["a", "s"], ["a"]));
  answer_picks_with(page, { s: { ok: true, text: "open https://other.test/x" } });
  const answer = page.run({ action: "prompt", frames: "all_frames" });
  await settle();
  page.type("s");
  await settle();
  assert.deepEqual(page.lines, ["open https://other.test/x"]);
  assert.equal(await peek(answer), undefined);
  page.close_line();
  assert.deepEqual(await answer, { ok: true });
});

test("the owner frame answers a copy with its text and copies nothing, tracking parameters stripped", async () => {
  const page = await page_with(["one", "two"]);
  page.links[1]!.href = "https://example.com/two?utm_source=x&id=7";
  const args = { action: "copy", filter: "links" };
  page.deliver({ type: "hint_frames_collect", session_id: "s1", args });
  await settle();
  page.deliver({ type: "hint_frames_labels", session_id: "s1", labels: ["a", "s"] });
  assert.deepEqual(await page.deliver({ type: "hint_frames_pick", session_id: "s1", label: "s" }), { ok: true, text: "https://example.com/two?id=7" });
  assert.deepEqual(page.copied, []);
  assert.deepEqual(page.messages(), []);
});

test("the owner frame answers a prompt with the line and opens nothing", async () => {
  const page = await page_with(["one", "two"]);
  page.deliver({ type: "hint_frames_collect", session_id: "s1", args: { action: "prompt", filter: "links", command: "open --tab" } });
  await settle();
  page.deliver({ type: "hint_frames_labels", session_id: "s1", labels: ["a", "s"] });
  assert.deepEqual(await page.deliver({ type: "hint_frames_pick", session_id: "s1", label: "a" }), { ok: true, text: "open --tab https://example.com/one" });
  assert.deepEqual(page.lines, []);
});

test("the owner frame names an HTML copy for the toast", async () => {
  const page = await page_with(["one"]);
  page.deliver({ type: "hint_frames_collect", session_id: "s1", args: { action: "copy_html", filter: "links" } });
  await settle();
  page.deliver({ type: "hint_frames_labels", session_id: "s1", labels: ["a"] });
  const answer = (await page.deliver({ type: "hint_frames_pick", session_id: "s1", label: "a" })) as { ok: boolean; what?: string };
  assert.equal(answer.what, "HTML");
});

// The keys typed before the labels showed. The first one picks, and the rest wait on the session as the typeahead.
async function pick_with_typeahead(page: Awaited<ReturnType<typeof page_with>>, args: Record<string, unknown>, typed: string[]): Promise<void> {
  let answer_start!: (answer: unknown) => void;
  page.answer_start(() => new Promise((resolve) => (answer_start = resolve)));
  void page.run({ frames: "all_frames", ...args });
  await settle();
  for (const token of typed) page.type(token);
  answer_start(across_answer(["a", "s"], ["a"])());
  await settle();
}

const picks_sent = (page: { sent: unknown[] }) => page.sent.filter((message) => (message as { type: string }).type === "hint_frames_pick");

test("a Cyrillic key typed before the labels show picks its label by the physical letter once they do", async () => {
  const page = await page_with(["one"]);
  answer_picks_with(page, { s: { ok: true, left: [] } });
  let answer_start!: (answer: unknown) => void;
  page.answer_start(() => new Promise((resolve) => (answer_start = resolve)));
  void page.run({ frames: "all_frames" });
  await settle();
  assert.equal(page.type("ы", "s"), "handled");
  answer_start(across_answer(["a", "s"], ["a"])());
  await settle();
  assert.deepEqual(picks_sent(page), [{ type: "hint_frames_pick", session_id: "s1", label: "s" }]);
});

test("two keys typed before the labels show keep their own physical letters: the first fits no label and drops, the second picks", async () => {
  const page = await page_with(["one"]);
  answer_picks_with(page, { s: { ok: true, left: [] } });
  let answer_start!: (answer: unknown) => void;
  page.answer_start(() => new Promise((resolve) => (answer_start = resolve)));
  void page.run({ frames: "all_frames" });
  await settle();
  page.type("ч", "x");
  page.type("ы", "s");
  answer_start(across_answer(["a", "s"], ["a"])());
  await settle();
  assert.deepEqual(picks_sent(page), [{ type: "hint_frames_pick", session_id: "s1", label: "s" }]);
});

test("across frames the keys typed ahead go with the pick of another frame, and what its owner left replays here", async () => {
  const page = await page_with(["one"]);
  answer_picks_with(page, { s: { ok: true, left: ["y"] } });
  await pick_with_typeahead(page, {}, ["s", "x", "y"]);
  assert.deepEqual(picks_sent(page), [{ type: "hint_frames_pick", session_id: "s1", label: "s", keys: ["x", "y"] }]);
  assert.deepEqual(page.held_key_batches, [["y"]]);
});

test("across frames keys typed while a pick is in flight run in normal mode, and the replay holds only what the owner left", async () => {
  const page = await page_with(["one"]);
  let answer!: (reply: unknown) => void;
  page.hold_sends(async (message) => ((message as { type: string }).type === "hint_frames_pick" ? new Promise((resolve) => (answer = resolve)) : undefined));
  await pick_with_typeahead(page, {}, ["s", "x"]);
  assert.equal(page.mode(), "normal");
  assert.equal(page.type("j"), "pass");
  assert.deepEqual(page.held_key_batches, []);
  answer({ ok: true, left: [] });
  await settle();
  assert.deepEqual(page.held_key_batches, []);
});

test("across frames a frame that is gone mid-pick leaves every key typed ahead to replay here", async () => {
  const page = await page_with(["one"]);
  answer_picks_with(page, { s: { ok: false, message: "The frame of that hint is gone" } });
  await pick_with_typeahead(page, {}, ["s", "x", "y"]);
  assert.deepEqual(page.held_key_batches, [["x", "y"]]);
});

test("across frames a pick whose request fails replays the keys typed ahead here", async () => {
  const page = await page_with(["one"]);
  page.hold_sends(async (message) => ((message as { type: string }).type === "hint_frames_pick" ? Promise.reject(new Error("closed")) : undefined));
  await pick_with_typeahead(page, {}, ["s", "x"]);
  assert.deepEqual(page.held_key_batches, [["x"]]);
});

test("across frames a mode that starts in the owner drops the keys typed ahead", async () => {
  const page = await page_with(["one"]);
  answer_picks_with(page, { s: { ok: true, left: ["x"] } });
  await pick_with_typeahead(page, { action: "caret" }, ["s", "x"]);
  assert.deepEqual(page.held_key_batches, []);
});

test("across frames a pick with no keys typed ahead sends none", async () => {
  const page = await page_with(["one"]);
  page.answer_start(across_answer(["a", "s"], ["a"]));
  answer_picks_with(page, { s: { ok: true } });
  void page.run({ frames: "all_frames" });
  await settle();
  page.type("s");
  await settle();
  assert.deepEqual(picks_sent(page), [{ type: "hint_frames_pick", session_id: "s1", label: "s" }]);
});

test("the owner frame hands back the keys typed ahead when its pick focuses no field", async () => {
  const page = await page_with(["one", "two"]);
  page.deliver({ type: "hint_frames_collect", session_id: "s1", args: { action: "here", filter: "links" } });
  await settle();
  page.deliver({ type: "hint_frames_labels", session_id: "s1", labels: ["a", "s"] });
  const answer = await page.deliver({ type: "hint_frames_pick", session_id: "s1", label: "s", keys: ["x", "y"] });
  assert.deepEqual((answer as { left: string[] }).left, ["x", "y"]);
});

test("the owner frame takes the window focus and starts the mode for a caret pick", async () => {
  const page = await page_with(["one", "two"]);
  page.deliver({ type: "hint_frames_collect", session_id: "s1", args: { action: "caret", filter: "links" } });
  await settle();
  page.deliver({ type: "hint_frames_labels", session_id: "s1", labels: ["a", "s"] });
  const focuses = page.window_focuses();
  await page.deliver({ type: "hint_frames_pick", session_id: "s1", label: "s" });
  assert.equal(page.window_focuses(), focuses + 1);
  assert.equal(page.mode(), "caret");
  assert.equal(page.caret_target().desertfox_pick_target, page.links[1]);
});

test("Escape after a hover of another frame releases the hover in every frame", async () => {
  const page = await page_with(["one"]);
  page.answer_start(across_answer(["a", "s"], ["a"]));
  answer_picks_with(page, { s: { ok: true } });
  void page.run({ action: "hover", frames: "all_frames" });
  await settle();
  page.type("s");
  await settle();
  page.unhover();
  await settle();
  assert.deepEqual(types_sent(page).filter((type) => type === "hint_frames_unhover"), ["hint_frames_unhover"]);
  page.unhover();
  await settle();
  assert.equal(types_sent(page).filter((type) => type === "hint_frames_unhover").length, 1);
});

test("Escape that races the hover answer waits for it, so the owner has hovered before it releases", async () => {
  const page = await page_with(["one"]);
  page.answer_start(across_answer(["a", "s"], ["a"]));
  let answer!: (reply: unknown) => void;
  page.hold_sends(async (message) => ((message as { type: string }).type === "hint_frames_pick" ? new Promise((resolve) => (answer = resolve)) : undefined));
  void page.run({ action: "hover", frames: "all_frames" });
  await settle();
  page.type("s");
  await settle();
  page.unhover();
  await settle();
  assert.equal(types_sent(page).includes("hint_frames_unhover"), false);
  answer({ ok: true });
  await settle();
  assert.equal(types_sent(page).at(-1), "hint_frames_unhover");
});

test("a hover of this frame sends no release to the others", async () => {
  const page = await page_with(["one"]);
  page.answer_start(across_answer(["a", "s"], ["a"]));
  void page.run({ action: "hover", frames: "all_frames" });
  await settle();
  page.type("a");
  await settle();
  page.unhover();
  await settle();
  assert.equal(types_sent(page).includes("hint_frames_unhover"), false);
});

test("the frame that holds a hover releases it when the release arrives, with no session", async () => {
  const page = await page_with(["one"]);
  assert.equal(page.deliver({ type: "hint_frames_unhover", session_id: "s1" }), undefined);
});

test("across frames an end that reaches the frame before the start answer ends the run on that session", async () => {
  const page = await page_with(["one"]);
  let answer_start!: (answer: unknown) => void;
  page.answer_start(() => new Promise((resolve) => (answer_start = resolve)));
  const answer = page.run({ frames: "all_frames" });
  await settle();
  page.deliver({ type: "hint_frames_end", session_id: "s1" });
  answer_start(across_answer(["a"], ["a"])());
  await settle();
  assert.equal(page.mode(), "normal");
  assert.equal(page.labels().length, 0);
  assert.deepEqual(await answer, { ok: true, cancelled: true });
});

test("across frames an end for another session does not end the run", async () => {
  const page = await page_with(["one"]);
  let answer_start!: (answer: unknown) => void;
  page.answer_start(() => new Promise((resolve) => (answer_start = resolve)));
  void page.run({ frames: "all_frames" });
  await settle();
  page.deliver({ type: "hint_frames_end", session_id: "s0" });
  answer_start(across_answer(["a"], ["a"])());
  await settle();
  assert.equal(page.mode(), "hint");
  assert.deepEqual(page.labels(), ["a"]);
});

test("across frames a mode that fails to start in the owner leaves the keys typed ahead to replay here", async () => {
  const page = await page_with(["one"]);
  answer_picks_with(page, { s: { ok: false, message: "Could not load caret mode", left: ["x"] } });
  await pick_with_typeahead(page, { action: "caret" }, ["s", "x"]);
  assert.deepEqual(page.held_key_batches, [["x"]]);
});

test("across frames a rapid run with one text match in another frame sends the keys typed ahead and replays what comes back", async () => {
  const page = await page_with(["one"]);
  let answer_start!: (answer: unknown) => void;
  page.answer_start(() => new Promise((resolve) => (answer_start = resolve)));
  answer_picks_with(page, { s: { ok: true, left: ["x", "y"] } });
  void page.run({ frames: "all_frames", rapid: true, text: "two" });
  await settle();
  page.type("x");
  page.type("y");
  answer_start(across_answer(["s"], [])());
  await settle();
  assert.deepEqual(picks_sent(page), [{ type: "hint_frames_pick", session_id: "s1", label: "s", keys: ["x", "y"] }]);
  assert.deepEqual(page.held_key_batches, [["x", "y"]]);
});

test("across frames an end noted during one start does not end a later run that gets the same session id", async () => {
  const page = await page_with(["one"]);
  let answer_start!: (answer: unknown) => void;
  page.answer_start(() => new Promise((resolve) => (answer_start = resolve)));
  void page.run({ frames: "all_frames" });
  await settle();
  page.deliver({ type: "hint_frames_end", session_id: "s0" });
  answer_start({ ...across_answer(["a"], ["a"])(), session_id: "s1" });
  await settle();
  page.escape();
  void page.run({ frames: "all_frames" });
  await settle();
  answer_start({ ...across_answer(["a"], ["a"])(), session_id: "s0" });
  await settle();
  assert.equal(page.mode(), "hint");
  assert.deepEqual(page.labels(), ["a"]);
});

test("across frames Escape releases each pending remote hover with the session of its own pick, once the answer is in", async () => {
  const page = await page_with(["one"]);
  let next = 0;
  page.answer_start(() => ({ ...across_answer(["a", "s"], ["a"])(), session_id: `h${++next}` }));
  const answers: ((reply: unknown) => void)[] = [];
  page.hold_sends(async (message) => ((message as { type: string }).type === "hint_frames_pick" ? new Promise((resolve) => answers.push(resolve)) : undefined));
  void page.run({ action: "hover", rapid: true, frames: "all_frames" });
  await settle();
  page.type("s");
  await settle();
  page.type("s");
  await settle();
  page.unhover();
  answers[1]!({ ok: true });
  await settle();
  const released = () => page.sent.filter((message) => (message as { type: string }).type === "hint_frames_unhover");
  assert.deepEqual(released(), [{ type: "hint_frames_unhover", session_id: "h2" }]);
  answers[0]!({ ok: true });
  await settle();
  assert.deepEqual(released(), [{ type: "hint_frames_unhover", session_id: "h2" }, { type: "hint_frames_unhover", session_id: "h1" }]);
});

test("the owner frame lets go of a hover only for the release that names the pick that made it", async () => {
  const events: string[] = [];
  const stub = class {
    type: string;
    constructor(type: string) {
      this.type = type;
    }
  };
  Object.assign(globalThis, { PointerEvent: stub, MouseEvent: stub });
  try {
    const page = await page_with(["one", "two"]);
    Object.assign(page.links[1]!, { dispatchEvent: (event: { type: string }) => (events.push(event.type), true) });
    page.deliver({ type: "hint_frames_collect", session_id: "s1", args: { action: "hover", filter: "links" } });
    await settle();
    page.deliver({ type: "hint_frames_labels", session_id: "s1", labels: ["a", "s"] });
    await page.deliver({ type: "hint_frames_pick", session_id: "s1", label: "s" });
    assert.ok(events.includes("mouseover"));
    events.length = 0;
    page.deliver({ type: "hint_frames_unhover", session_id: "s0" });
    assert.equal(events.length, 0);
    page.deliver({ type: "hint_frames_unhover", session_id: "s1" });
    assert.ok(events.includes("mouseleave"));
  } finally {
    delete (globalThis as { PointerEvent?: unknown }).PointerEvent;
    delete (globalThis as { MouseEvent?: unknown }).MouseEvent;
  }
});

// Space turns rapid mode on and off in label mode (the `rapid` outcome of the picker).
test("Space turns rapid on, so a pick keeps hint mode and labels again, and a second Space turns it off", async () => {
  const page = await page_with(["one", "two", "three"]);
  page.run({ action: "background" });
  await settle();
  assert.deepEqual(page.nodes_with_class("desertfox-hint-keys").map((node) => node.textContent), [KEY_LINE_LABELS]);
  assert.equal(page.type("<Space>"), "handled");
  assert.deepEqual(page.nodes_with_class("desertfox-hint-keys").map((node) => node.textContent), [KEY_LINE_LABELS.replace("Space: rapid", "Space: stop rapid")]);
  page.type(page.labels()[0]!.toLowerCase());
  await settle();
  assert.equal(page.mode(), "hint");
  assert.equal(page.labels().length, 3);
  // The next build draws the key line with the state.
  assert.match(page.nodes_with_class("desertfox-hint-keys")[0]!.textContent, /Space: stop rapid/);
  page.type("<Space>");
  page.type(page.labels()[1]!.toLowerCase());
  await settle();
  assert.equal(page.mode(), "normal");
  assert.equal(page.labels().length, 0);
});

test("Space on a mode action shows the refusal, keeps hint mode and the labels, and the pick still happens once", async () => {
  const page = await page_with(["one", "two"]);
  page.run({ action: "visual" });
  await settle();
  assert.equal(page.nodes_with_class("desertfox-hint-keys")[0]!.textContent, "/: type text \u00b7 Tab: turn labels \u00b7 r: reload");
  assert.equal(page.type("<Space>"), "handled");
  assert.deepEqual(page.messages(), ["This hint action does not repeat"]);
  assert.equal(page.mode(), "hint");
  assert.equal(page.labels().length, 2);
  page.type(page.labels()[0]!.toLowerCase());
  await settle();
  assert.notEqual(page.mode(), "hint");
});

test("Space on prompt, enter_item and enter_media refuses too", async () => {
  for (const action of ["prompt", "enter_item", "enter_media"]) {
    const page = await page_with(["one", "two"]);
    page.run({ action, command: "open" });
    await settle();
    page.type("<Space>");
    assert.deepEqual(page.messages(), ["This hint action does not repeat"], action);
    page.escape();
  }
});

test("Space-set rapid follows a pick that removes or moves its element", async () => {
  const page = await page_with(["one", "two", "three"]);
  const [removing, moving] = page.links as [Link, Link, Link];
  removing.on_click = () => removing.remove();
  moving.on_click = () => {
    moving.rect_top = 300;
  };
  page.run({ action: "here" });
  await settle();
  page.type("<Space>");
  page.type(page.labels()[0]!.toLowerCase());
  await settle();
  assert.equal(page.labels().length, 2);
  page.type(page.labels()[0]!.toLowerCase());
  await settle();
  assert.deepEqual(page.label_tops(), ["300px", "10px"]);
  assert.equal(page.mode(), "hint");
  page.escape();
});

test("a pick that leaves nothing to label after Space-set rapid ends hint mode with the notice", async () => {
  const page = await page_with(["one"]);
  page.run({ action: "delete" });
  await settle();
  page.type("<Space>");
  page.type(page.labels()[0]!.toLowerCase());
  await after_late_read();
  assert.equal(page.mode(), "normal");
  assert.deepEqual(page.messages(), ["No hints on this page"]);
});

test("a pick that focuses a field ends rapid mode, from --rapid and from Space", async () => {
  for (const space of [false, true]) {
    const page = await page_with(["one", "two"]);
    Object.assign(page.links[0]!, { localName: "input", type: "text" });
    page.run({ action: "here", rapid: !space });
    await settle();
    if (space) page.type("<Space>");
    page.type(page.labels()[0]!.toLowerCase());
    await settle();
    assert.equal(page.mode(), "normal", space ? "space" : "rapid arg");
    assert.equal(page.labels().length, 0);
    assert.equal(page.active_listeners.size, 0);
  }
});

test("a pick on a checkbox in rapid mode keeps hint mode", async () => {
  const page = await page_with(["one", "two"]);
  Object.assign(page.links[0]!, { localName: "input", type: "checkbox" });
  page.run({ action: "here", rapid: true });
  await settle();
  page.type(page.labels()[0]!.toLowerCase());
  await settle();
  assert.equal(page.mode(), "hint");
  assert.equal(page.labels().length, 2);
  page.escape();
});

test("across frames Space-set rapid in the keyboard frame picks a label of another frame, then labels again", async () => {
  const page = await page_with(["one", "two"]);
  let starts = 0;
  page.answer_start(() => ({ ok: true, session_id: `s${++starts}`, labels: ["a", "s", "d"], own_labels: ["a", "s"] }));
  void page.run({ action: "background", frames: "all_frames" });
  await settle();
  assert.equal(page.type("<Space>"), "handled");
  page.type("<Tab>");
  page.type("d");
  await settle();
  // No typed-ahead keys go with a rapid pick, and the keyboard frame keeps hint mode with a fresh session.
  assert.deepEqual(page.sent.find((message) => (message as { type: string }).type === "hint_frames_pick"), { type: "hint_frames_pick", session_id: "s1", label: "d" });
  assert.equal(starts, 2);
  assert.equal(page.mode(), "hint");
  assert.equal(page.labels().length, 2);
  page.escape();
  assert.deepEqual(page.sent.at(-1), { type: "hint_frames_end", session_id: "s2" });
});

test("rapid set in the keyboard frame keeps the collected copy list across the frames' picks", async () => {
  const page = await page_with(["one", "two"]);
  let starts = 0;
  page.answer_start(() => ({ ok: true, session_id: `s${++starts}`, labels: ["a", "s", "d"], own_labels: ["a", "s"] }));
  void page.run({ action: "copy", frames: "all_frames" });
  await settle();
  page.type("<Space>");
  page.type("a");
  await settle();
  page.type("s");
  await settle();
  assert.equal(page.copied.at(-1), "https://example.com/one\nhttps://example.com/two");
  page.escape();
});

test("a copy list started in rapid mode keeps collecting after Space turns rapid off", async () => {
  const page = await page_with(["one", "two", "three"]);
  page.run({ action: "copy" });
  await settle();
  page.type("<Space>");
  page.type(page.labels()[0]!.toLowerCase());
  await settle();
  page.type(page.labels()[1]!.toLowerCase());
  await settle();
  page.type("<Space>");
  page.type(page.labels()[2]!.toLowerCase());
  await settle();
  assert.equal(page.copied.at(-1), "https://example.com/one\nhttps://example.com/two\nhttps://example.com/three");
});

// Which element each label sits on, by the row the label is drawn at. Every link has a row of its own.
const rows = (page: Awaited<ReturnType<typeof page_with>>) => page.links.forEach((link, index) => (link.rect_top = 10 + 20 * index));
const label_map = (page: Awaited<ReturnType<typeof page_with>>): Record<string, string> =>
  Object.fromEntries(page.nodes_with_class("desertfox-hint").map((node) => [page.labels_of(node), page.links.find((link) => `${link.rect_top}px` === node.style.top)?.textContent ?? "gone"]));
const label_nodes = (page: Awaited<ReturnType<typeof page_with>>) => page.nodes_with_class("desertfox-hint");

// A rapid run that has just picked its first label, so the late read is ahead.
async function page_after_rapid_pick(texts: string[], settings: Record<string, unknown> = {}, args: Record<string, unknown> = {}) {
  const page = await page_with(texts, settings);
  rows(page);
  void page.run({ action: "background", rapid: true, ...args });
  await settle();
  page.type(page.labels()[0]!);
  await settle();
  assert.equal(page.mode(), "hint");
  return page;
}

// The same, stopped inside the late read: the timer fired and the visibility answer is held.
async function page_in_late_read(texts: string[], change: (page: Awaited<ReturnType<typeof page_with>>) => void) {
  const page = await page_after_rapid_pick(texts);
  change(page);
  const answer = page.hold_visibility();
  await after_late_read();
  return { page, answer };
}

const ten_links = ["l0", "l1", "l2", "l3", "l4", "l5", "l6", "l7", "l8", "l9"];

test("late read: an element that comes after a rapid pick gets a label, and the others keep theirs", async () => {
  const page = await page_after_rapid_pick(["one", "two"]);
  page.add_link("late", 0);
  assert.equal(page.labels().length, 2);
  await after_late_read();
  assert.deepEqual(label_map(page), { a: "one", s: "two", d: "late" });
  assert.equal(page.host_count(), 1);
  assert.equal(page.active_listeners.size, 2);
  page.type("d");
  await settle();
  assert.deepEqual(opened(page).slice(-1), ["https://example.com/late"]);
  assert.equal(page.mode(), "hint");
});

test("late read: the same set leaves every label node as it is, also in another order", async () => {
  for (const change of [() => {}, (links: Link[]) => void links.reverse()]) {
    const page = await page_after_rapid_pick(["one", "two", "three"]);
    const before = label_nodes(page);
    const drawn = page.timings.length;
    change(page.links);
    await after_late_read();
    assert.deepEqual(label_nodes(page).map((node, index) => node === before[index]), [true, true, true]);
    assert.equal(page.timings.length, drawn);
  }
});

test("late read: an element that was there and shows only now gets a label, and one that hides loses its label", async () => {
  const page = await page_with(["one", "two", "menu"]);
  rows(page);
  page.hide_link(page.links[2]!);
  void page.run({ action: "background", rapid: true });
  await settle();
  page.type("a");
  await settle();
  assert.equal(page.labels().length, 2);
  page.show_link(page.links[2]!);
  page.hide_link(page.links[0]!);
  await after_late_read();
  assert.deepEqual(label_map(page), { s: "two", d: "menu" });
});

test("late read: no old label goes to a new element, so a key for a label that is gone picks nothing", async () => {
  const page = await page_after_rapid_pick(["one", "two", "three"]);
  page.links[1]!.remove();
  page.add_link("new", 0);
  await after_late_read();
  assert.deepEqual(label_map(page), { a: "one", d: "three", f: "new" });
  page.type("s");
  await settle();
  assert.equal(opened(page).length, 1);
  page.type("d");
  await settle();
  assert.deepEqual(opened(page).slice(-1), ["https://example.com/three"]);
});

test("late read: a label the larger set splits picks nothing by itself, and the rest keep theirs", async () => {
  const page = await page_after_rapid_pick(ten_links.slice(0, 9));
  const before = label_map(page);
  page.add_link("late", 0);
  await after_late_read();
  const after = label_map(page);
  for (const label of Object.keys(before).slice(1)) assert.equal(after[label], before[label], label);
  assert.equal(after.a, undefined);
  assert.deepEqual(Object.entries(after).filter(([label]) => label.length === 2).map(([, text]) => text).sort(), ["l0", "late"]);
  page.type("a");
  await settle();
  assert.equal(opened(page).length, 1);
});

test("late read: a smaller set gives no shorter label that an old one starts with", async () => {
  const page = await page_after_rapid_pick(ten_links);
  const before = label_map(page);
  assert.equal(before.aa, "l8");
  page.links[0]!.remove();
  await after_late_read();
  const after = label_map(page);
  assert.equal(Object.keys(after).length, 9);
  for (const [label, text] of Object.entries(after)) assert.equal(text, before[label]);
  page.type("a");
  page.type("a");
  await settle();
  assert.deepEqual(opened(page).slice(-1), ["https://example.com/l8"]);
});

test("late read: a key typed since the labels were drawn cancels it", async () => {
  for (const keys of [["a"], ["<Space>"], ["<Tab>"], ["<S-Tab>"], ["/"], ["<C-d>"], ["x"], ["a", "<Backspace>"]]) {
    const page = await page_after_rapid_pick(ten_links);
    const before = label_nodes(page);
    page.add_link("late");
    for (const key of keys) page.type(key);
    const texts = before.map((node) => node.style.display);
    await after_late_read();
    assert.deepEqual(label_nodes(page).map((node) => before.includes(node)), before.map(() => true), keys.join(" "));
    assert.deepEqual(before.map((node) => node.style.display), texts);
    assert.equal(page.mode(), "hint");
  }
});

test("late read: a key typed while it waits for the visibility answer cancels it, and the label typed is the one shown", async () => {
  const { page, answer } = await page_in_late_read(ten_links, (opening) => void opening.add_link("late", 0));
  const before = label_map(page);
  assert.equal(page.type("a"), "handled");
  answer();
  await settle();
  assert.equal(label_nodes(page).length, 10, "the labels were not drawn again under a half-typed label");
  page.type("s");
  await settle();
  assert.deepEqual(opened(page).slice(-1), [`https://example.com/${before.as}`]);
});

test("late read: a pick while it waits for the visibility answer wins, and one set of labels shows", async () => {
  const { page, answer } = await page_in_late_read(["one", "two"], (opening) => void opening.add_link("late", 0));
  page.type("s");
  answer();
  await settle();
  assert.deepEqual(opened(page).slice(-1), ["https://example.com/two"]);
  assert.deepEqual(label_map(page), { a: "late", s: "one", d: "two" });
  assert.equal(page.host_count(), 1);
  const drawn = page.timings.length;
  await after_late_read();
  assert.equal(page.timings.length, drawn, "the late read of the second pick found the same set");
});

test("late read: two of them in flight draw once, the newer one", async () => {
  const { page, answer } = await page_in_late_read(["one", "two"], (opening) => void opening.add_link("late", 0));
  page.type("s");
  await settle();
  // The round of the second pick waits for its own visibility answer behind the late read of the first.
  const drawn = page.timings.length;
  page.add_link("later");
  answer();
  await settle();
  assert.equal(page.timings.length, drawn + 1);
  assert.equal(label_nodes(page).length, 3);
  await after_late_read();
  assert.equal(page.timings.length, drawn + 2, "only the late read of the second pick draws");
  assert.equal(label_nodes(page).length, 4);
  assert.equal(page.host_count(), 1);
});

test("late read: Escape, a new address, a hidden page or a new run leaves no redraw, before the timer and inside the read", async () => {
  type Page = Awaited<ReturnType<typeof page_with>>;
  const ends: Record<string, (page: Page) => void> = { escape: (page) => page.escape(), push: (page) => page.push_address(), hide: (page) => page.hide_page(), run: (page) => void page.run({ action: "background" }) };
  for (const [name, end] of Object.entries(ends)) {
    const { page: inside, answer } = await page_in_late_read(["one", "two"], (opening) => void opening.add_link("late", 0));
    end(inside);
    answer();
    await after_late_read();
    assert.equal(inside.mode(), name === "run" ? "hint" : "normal", name);
    assert.equal(label_nodes(inside).length, name === "run" ? 3 : 0, name);
    assert.equal(inside.active_listeners.size, name === "run" ? 2 : 0, name);
    const waiting = await page_after_rapid_pick(["one", "two"]);
    waiting.add_link("late", 0);
    end(waiting);
    await after_late_read();
    assert.equal(waiting.mode(), name === "run" ? "hint" : "normal", name);
    assert.equal(label_nodes(waiting).length, name === "run" ? 3 : 0, name);
    assert.deepEqual(waiting.messages(), [], name);
  }
});

test("late read: one read per pick, and none without a rapid pick", async () => {
  const page = await page_after_rapid_pick(["one"]);
  page.add_link("late");
  await after_late_read();
  assert.equal(label_nodes(page).length, 2);
  page.add_link("later");
  await after_late_read();
  assert.equal(label_nodes(page).length, 2);
  const single = await page_with(["one"]);
  void single.run({});
  await settle();
  single.add_link("late");
  await after_late_read();
  assert.equal(label_nodes(single).length, 1);
});

test("late read: a set that became empty ends hint mode with the notice", async () => {
  const page = await page_after_rapid_pick(["one", "two"]);
  page.hide_all();
  await after_late_read();
  assert.equal(page.mode(), "normal");
  assert.deepEqual(page.messages(), ["No hints on this page"]);
});

// A rapid click that empties the page, so the run waits for the late read with no labels up.
async function page_in_empty_wait(args: Record<string, unknown> = {}, across?: unknown[]) {
  const page = await page_with(["one"]);
  rows(page);
  if (across) page.answer_start(() => across.shift());
  void page.run({ action: "delete", rapid: true, ...args });
  await settle();
  page.type("a");
  await settle();
  assert.equal(page.mode(), "hint");
  assert.equal(label_nodes(page).length, 0);
  return page;
}

test("empty wait: the page that fills again gets labels, and the keys held since the pick type them", async () => {
  const page = await page_in_empty_wait();
  assert.equal(page.type("s"), "handled");
  page.add_link("new one");
  page.add_link("new two");
  page.add_link("new three");
  await after_late_read();
  assert.equal(page.mode(), "hint");
  assert.deepEqual(page.links.map((link) => link.textContent), ["new one", "new three"], "the held s picked the second label");
  assert.equal(label_nodes(page).length, 2);
  assert.deepEqual(page.messages(), []);
});

test("empty wait: a page that stays empty drops every held key, so a reload or a label letter never runs in normal mode", async () => {
  for (const keys of [["r", "r"], ["R"], ["d"], ["/", "d", "<Enter>"]]) {
    const page = await page_in_empty_wait();
    for (const key of keys) assert.equal(page.type(key), "handled");
    await after_late_read();
    assert.equal(page.mode(), "normal", keys.join(" "));
    assert.deepEqual(page.messages(), ["No hints on this page"]);
    assert.deepEqual(page.held_key_batches, [], keys.join(" "));
  }
});

test("empty wait: the pick that follows it hands its keys on as any pick does", async () => {
  const page = await page_in_empty_wait();
  for (const key of ["<Space>", "a", "j"]) page.type(key);
  page.add_link("new");
  await after_late_read();
  assert.equal(page.mode(), "normal", "the held Space turned rapid off, so the pick ended the run");
  assert.deepEqual(page.links, []);
  assert.deepEqual(page.held_key_batches, [["j"]]);
});

test("empty wait across frames: a page that stays empty, or a run that another frame ends, drops every held key", async () => {
  const empty = (id: string) => ({ ok: true, session_id: id, labels: [], own_labels: [] });
  for (const second of [empty("s3"), { ok: false, reason: "ended" }]) {
    const page = await page_in_empty_wait({ frames: "all_frames" }, [{ ok: true, session_id: "s1", labels: ["a"], own_labels: ["a"] }, empty("s2")]);
    let answer!: (start: unknown) => void;
    page.answer_start(() => new Promise((resolve) => (answer = resolve)));
    for (const key of ["r", "r"]) page.type(key);
    await after_late_read();
    assert.equal(page.mode(), "hint", "the second read waits for the frames");
    for (const key of ["R", "d"]) assert.equal(page.type(key), "handled");
    answer(second);
    await settle();
    assert.equal(page.mode(), "normal");
    assert.deepEqual(page.held_key_batches, []);
  }
});

test("late read across frames: a read that finds nothing to label drops the keys typed while the frames answer", async () => {
  const labels = (id: string) => ({ ok: true, session_id: id, labels: ["a"], own_labels: ["a"] });
  const page = await page_with(["one"]);
  rows(page);
  page.answer_start(() => labels("s1"));
  void page.run({ action: "background", rapid: true, frames: "all_frames" });
  await settle();
  page.answer_start(() => labels("s2"));
  page.type("a");
  await settle();
  assert.equal(label_nodes(page).length, 1);
  let answer!: (start: unknown) => void;
  page.answer_start(() => new Promise((resolve) => (answer = resolve)));
  page.hide_all();
  await after_late_read();
  assert.equal(label_nodes(page).length, 0, "the labels went and the frames have not answered");
  for (const key of ["r", "r"]) assert.equal(page.type(key), "handled");
  answer({ ok: true, session_id: "s3", labels: [], own_labels: [] });
  await settle();
  assert.equal(page.mode(), "normal");
  assert.deepEqual(page.held_key_batches, []);
});

test("empty wait across frames: Escape while the second read waits for the frames ends at once and hands no key on", async () => {
  const page = await page_in_empty_wait({ frames: "all_frames" }, [{ ok: true, session_id: "s1", labels: ["a"], own_labels: ["a"] }, { ok: true, session_id: "s2", labels: [], own_labels: [] }]);
  let answer!: (start: unknown) => void;
  page.answer_start(() => new Promise((resolve) => (answer = resolve)));
  await after_late_read();
  page.type("d");
  page.escape();
  assert.equal(page.mode(), "normal");
  answer({ ok: true, session_id: "s3", labels: [], own_labels: [] });
  await settle();
  assert.deepEqual(page.held_key_batches, []);
  assert.deepEqual(page.messages(), []);
});

test("empty wait: a session ended inside it draws nothing, shows nothing and hands no key on", async () => {
  type Page = Awaited<ReturnType<typeof page_with>>;
  const ends: ((page: Page) => void)[] = [(page) => page.escape(), (page) => page.push_address(), (page) => page.hide_page()];
  for (const end of ends) {
    const page = await page_in_empty_wait();
    page.type("j");
    end(page);
    assert.equal(page.mode(), "normal");
    assert.equal(page.type("j"), "pass");
    page.add_link("new");
    await after_late_read();
    assert.equal(page.mode(), "normal");
    assert.equal(label_nodes(page).length, 0);
    assert.deepEqual(page.messages(), []);
    assert.deepEqual(page.held_key_batches, []);
  }
});

test("empty wait: a new run inside it owns the labels, and the old wait draws nothing", async () => {
  const page = await page_in_empty_wait();
  page.type("j");
  page.add_link("new");
  void page.run({ action: "background" });
  await settle();
  assert.equal(label_nodes(page).length, 1);
  const drawn = page.timings.length;
  await after_late_read();
  assert.equal(page.timings.length, drawn);
  assert.equal(label_nodes(page).length, 1);
  assert.equal(page.host_count(), 1);
});

test("empty wait: r typed inside it reloads the labels that come, and runs behind them in order", async () => {
  const page = await page_in_empty_wait();
  page.type("r");
  page.type("a");
  page.add_link("new one");
  page.add_link("new two");
  await after_late_read();
  assert.deepEqual(page.links.map((link) => link.textContent), ["new two"]);
});

test("empty wait across frames: an end of its session ends the run, and the old id does not end the one after it", async () => {
  const start = (id: string, count: number) => ({ ok: true, session_id: id, labels: ["a", "s"].slice(0, count), own_labels: ["a", "s"].slice(0, count) });
  const ended = await page_in_empty_wait({ frames: "all_frames" }, [start("s1", 1), start("s2", 0), start("s3", 0)]);
  ended.deliver({ type: "hint_frames_end", session_id: "s2" });
  assert.equal(ended.mode(), "normal");
  await after_late_read();
  assert.deepEqual(types_sent(ended).filter((type) => type === "hint_frames_start").length, 2);
  const filled = await page_in_empty_wait({ frames: "all_frames" }, [start("s1", 1), start("s2", 0)]);
  filled.add_link("new");
  // The background ends the session it replaces before it answers the new start.
  filled.answer_start(() => (filled.deliver({ type: "hint_frames_end", session_id: "s2" }), start("s3", 1)));
  await after_late_read();
  assert.equal(filled.mode(), "hint");
  assert.equal(label_nodes(filled).length, 1);
});

const starts_of = (page: { sent: unknown[] }) => types_sent(page).filter((type) => type === "hint_frames_start").length;

async function across_after_rapid_pick(readable = false) {
  const page = await page_with(["one", "two"], {}, { in_readable_frame: readable });
  rows(page);
  let starts = 0;
  page.answer_start(() => ({ ok: true, session_id: `s${++starts}`, labels: ["a", "s", "d", "f"], own_labels: readable ? [] : ["a", "s", "d"].slice(0, page.links.length) }));
  void page.run({ action: "background", rapid: true, frames: "all_frames" });
  await settle();
  page.type("f");
  await settle();
  assert.equal(starts_of(page), 2);
  return page;
}

test("late read across frames: the same set starts no new session, a changed one starts one, and the end of the old one does not end hint mode", async () => {
  for (const readable of [false, true]) {
    const same = await across_after_rapid_pick(readable);
    await after_late_read();
    assert.equal(starts_of(same), 2);
    const page = await across_after_rapid_pick(readable);
    page.add_link("late");
    await after_late_read();
    assert.equal(starts_of(page), 3);
    page.deliver({ type: "hint_frames_end", session_id: "s2" });
    assert.equal(page.mode(), "hint");
    assert.equal(label_nodes(page).length, readable ? 0 : 3);
    page.escape();
    assert.deepEqual(page.sent.at(-1), { type: "hint_frames_end", session_id: "s3" });
  }
});

test("late read across frames: a run that another frame starts while the read waits ends this one", async () => {
  const page = await across_after_rapid_pick();
  page.add_link("late");
  const answer = page.hold_visibility();
  await after_late_read();
  page.deliver({ type: "hint_frames_end", session_id: "s2" });
  assert.equal(page.mode(), "normal");
  answer();
  await settle();
  assert.equal(starts_of(page), 2);
  assert.equal(label_nodes(page).length, 0);
});

test("late read across frames: Escape while the new session is asked for leaves no labels and ends that session", async () => {
  const page = await across_after_rapid_pick();
  page.add_link("late");
  let answer!: (start: unknown) => void;
  page.answer_start(() => new Promise((resolve) => (answer = resolve)));
  await after_late_read();
  assert.equal(label_nodes(page).length, 0);
  page.escape();
  answer({ ok: true, session_id: "s3", labels: ["a", "s", "d"], own_labels: ["a", "s", "d"] });
  await settle();
  assert.equal(label_nodes(page).length, 0);
  assert.deepEqual(page.sent.at(-1), { type: "hint_frames_end", session_id: "s3" });
});

test("late read: an element whose frame goes while the read waits gets no label", async () => {
  const { page, answer } = await page_in_late_read(["one", "two"], (opening) => {
    opening.add_link("late");
    opening.add_link("in a frame");
  });
  page.hide_link(page.links[3]!);
  page.links[3]!.remove();
  answer();
  await settle();
  assert.deepEqual(label_map(page), { a: "one", s: "two", d: "late" });
});

test("r reads the page again in page order, in a run of one pick and in rapid mode, and plans no late read", async () => {
  const page = await page_with(["one", "two"]);
  rows(page);
  void page.run({ action: "background" });
  await settle();
  page.add_link("late", 0);
  assert.equal(page.type("r"), "handled");
  await settle();
  assert.deepEqual(label_map(page), { a: "late", s: "one", d: "two" });
  page.add_link("later");
  await after_late_read();
  assert.equal(label_nodes(page).length, 3);
  page.type("a");
  await settle();
  assert.equal(page.mode(), "normal", "a run of one pick stays one");
  assert.deepEqual(opened(page), ["https://example.com/late"]);

  const rapid = await page_after_rapid_pick(["one", "two"]);
  rapid.add_link("late", 0);
  rapid.type("R");
  await settle();
  const drawn = rapid.timings.length;
  assert.deepEqual(label_map(rapid), { a: "late", s: "one", d: "two" });
  await after_late_read();
  assert.equal(rapid.timings.length, drawn, "the late read of the pick ended with the r");
  rapid.type("a");
  await settle();
  assert.equal(rapid.mode(), "hint");
});

test("r while the late read waits for its answer draws once", async () => {
  const { page, answer } = await page_in_late_read(["one", "two"], (opening) => void opening.add_link("late", 0));
  const drawn = page.timings.length;
  page.type("r");
  answer();
  await settle();
  assert.equal(page.timings.length, drawn + 1);
  assert.deepEqual(label_map(page), { a: "late", s: "one", d: "two" });
  assert.equal(page.host_count(), 1);
});

test("keys typed behind r wait for its labels, and Escape behind it leaves none", async () => {
  const page = await page_with(["one", "two"]);
  void page.run({ action: "background" });
  await settle();
  page.type("r");
  page.type("s");
  await settle();
  assert.deepEqual(opened(page), ["https://example.com/two"]);
  const left = await page_with(["one", "two"]);
  void left.run({});
  await settle();
  left.type("r");
  left.escape();
  await settle();
  assert.equal(label_nodes(left).length, 0);
  assert.equal(left.active_listeners.size, 0);
});

test("r typed while the first labels are found runs on them", async () => {
  const page = await page_with(["one", "two"]);
  void page.run({});
  assert.equal(page.type("r"), "handled");
  await settle();
  assert.equal(label_nodes(page).length, 2);
  assert.equal(page.mode(), "hint");
});

test("r with nothing left to label ends hint mode with one notice, and the answer carries it when nothing was picked", async () => {
  const page = await page_with(["one"]);
  const outcome = page.run({});
  await settle();
  page.hide_all();
  page.type("r");
  await settle();
  assert.equal(page.mode(), "normal");
  assert.deepEqual(await outcome, { ok: false, message: "No hints on this page" });
  assert.deepEqual(page.messages(), [], "the caller shows the notice");
});

test("r that finds nothing to label drops the keys typed behind it", async () => {
  const page = await page_with(["one", "two"]);
  void page.run({ action: "background" });
  await settle();
  page.hide_all();
  for (const key of ["r", "r"]) assert.equal(page.type(key), "handled");
  await settle();
  assert.equal(page.mode(), "normal");
  assert.deepEqual(page.held_key_batches, []);
});

test("r keeps the collected copy list", async () => {
  const page = await page_with(["one", "two"]);
  void page.run({ action: "copy", rapid: true });
  await settle();
  page.type("a");
  await settle();
  page.type("r");
  await settle();
  page.type("s");
  await settle();
  assert.equal(page.copied.at(-1), "https://example.com/one\nhttps://example.com/two");
});

test("r across frames starts a new session, and the end of the old one does not end hint mode", async () => {
  const page = await page_with(["one"]);
  let starts = 0;
  page.answer_start(() => ({ ok: true, session_id: `s${++starts}`, labels: ["a", "s"], own_labels: ["a"] }));
  void page.run({ frames: "all_frames" });
  await settle();
  page.type("r");
  page.deliver({ type: "hint_frames_end", session_id: "s1" });
  await settle();
  assert.equal(starts, 2);
  assert.equal(page.mode(), "hint");
  assert.equal(label_nodes(page).length, 1);
});

test("r in a list pick finds the lists again", async () => {
  const page = await page_with(["one", "two"]);
  for (const link of page.links) Object.assign(link, { contains: () => true, getRootNode: () => ({ elementFromPoint: () => link }) });
  Object.assign(globalThis, { innerWidth: 800, innerHeight: 600 });
  page.set_lists(() => page.links.map((link) => ({ items: [link], links: new Map() })));
  void page.run({ filter: "lists", action: "enter_item" });
  await settle();
  assert.equal(label_nodes(page).length, 2);
  const fills = page.list_fills();
  page.links[0]!.remove();
  page.type("r");
  await settle();
  assert.equal(page.list_fills(), fills + 1);
});

test("r is a letter like the others when hint_letters holds it, and the key line does not offer the reload", async () => {
  const page = await page_with(["one", "two"], { hint_letters: "ars" });
  rows(page);
  void page.run({ action: "background", rapid: true });
  await settle();
  assert.deepEqual(page.nodes_with_class("desertfox-hint-keys").map((node) => node.textContent), [label_key_line({ rapid: "on", reloads_: false })]);
  const before = label_nodes(page);
  page.links.pop();
  page.type("a");
  await settle();
  assert.equal(opened(page).length, 1);
  // One target is left and it is labeled "a", so no label starts with r. It still does not reload.
  const left = label_nodes(page);
  page.add_link("late");
  page.type("r");
  await settle();
  assert.deepEqual(label_nodes(page), left);
  assert.notDeepEqual(before, left);
});
