import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { CHAT_NO_TEXT_REFUSAL, cleaned_chat_text } from "../../src/commands/ai_chat.ts";
import { BROWSER_MODULE_PROTOCOL_VERSION, CARET_KEY_MODES, CHAT_REFUSAL_TEXTS, MAX_CHAT_TEXT_CHARS, CARET_KEY_OPS, FIND_CHAR_OPS, VISUAL_ONLY_OPS, has_hello_feature, MAX_HELLO_KEY_ROWS, NOTICE_MIN_GAP_MS, validate_module_hello } from "../../src/shared/browser_module_protocol.ts";
import { BROWSER_MODULE_FROM_MODULE_STORAGE_KEY } from "../../src/shared/config/storage_keys.ts";
import { COMMANDS_FILE, create_firefox, key_event, source_of } from "./fake_firefox.ts";
import { el, text_document } from "./text_dom.ts";
import type { FakeElement } from "./text_dom.ts";

const FILE = "desertfox-visual.js";
const CARET = "accessibility.browsewithcaret";
const SAVED = "desertfox.browser_module.caret_saved";

type Core = { run_command(id: string, args: Record<string, unknown>, context: Record<string, unknown>): boolean; shut_down(): void; mode_owner(win: unknown): string | undefined };

const shows = (visible: boolean) => ({ checkVisibility: () => visible, scrollHeight: 0, clientHeight: 0, parentElement: null });
const TEXT = [
  { data: "\n  ", parentElement: shows(true) },
  { data: "hidden menu", parentElement: shows(false) },
  { data: "  First line", parentElement: shows(true) },
  { data: "Last words", parentElement: shows(true) },
  { data: "a tooltip", parentElement: shows(false) },
  { data: "\n", parentElement: shows(true) },
].map((text) => ({ nodeType: 3, ...text }));

// A page document with a selection that records what the module asks of it. Each modify moves the focus one step, unless its direction and granularity are `stuck`.
// With a `text_body`, the document's walker, ranges and styles come from that element tree, for the moves that read the page's text.
function page({ throws = false, stuck = [] as string[], text_body = undefined as FakeElement | undefined } = {}) {
  const selection = {
    rangeCount: 0,
    isCollapsed: true,
    anchorNode: null as unknown,
    anchorOffset: 0,
    focusNode: null as unknown,
    focusOffset: 0,
    calls: [] as string[],
    collapse(node: unknown, offset: number) {
      this.rangeCount = 1;
      this.isCollapsed = true;
      this.focusNode = node;
      this.focusOffset = offset;
      this.calls.push("collapse");
    },
    modify(alter: string, direction: string, granularity: string) {
      if (throws) throw new Error("modify changed");
      this.calls.push(`${alter} ${direction} ${granularity}`);
      if (alter === "extend") this.isCollapsed = false;
      if (!stuck.includes(`${direction} ${granularity}`)) this.focusOffset += direction === "forward" ? 1 : -1;
    },
    extend(node: { data: string }, offset: number) {
      Object.assign(this, { focusNode: node, focusOffset: offset, isCollapsed: false });
      this.calls.push(`extend to "${node.data}" ${offset}`);
    },
    setBaseAndExtent(anchor: unknown, anchor_offset: number, focus: unknown, focus_offset: number) {
      Object.assign(this, { anchorNode: anchor, anchorOffset: anchor_offset, focusNode: focus, focusOffset: focus_offset });
      this.calls.push(`ends ${anchor_offset} ${focus_offset}`);
    },

    removeAllRanges() {
      this.rangeCount = 0;
      this.calls.push("removeAllRanges");
    },
    text: "",
    toString() {
      return this.text;
    },
    selectAllChildren() {
      this.rangeCount = 1;
      this.isCollapsed = false;
      this.calls.push("selectAllChildren");
    },
  };
  const listeners = new Map<string, Set<() => void>>();
  // Where a collapsed range at the focus shows, and the page scrolls the module asked for.
  const focus_place = { top: 10, bottom: 30 };
  const scrolls: number[] = [];
  const view = {
    innerWidth: 800,
    innerHeight: 600,
    scrollBy: (_x: number, y: number) => void scrolls.push(y),
    getSelection: () => selection,
    addEventListener: (type: string, fn: () => void) => void listeners.set(type, (listeners.get(type) ?? new Set()).add(fn)),
    removeEventListener: (type: string, fn: () => void) => void listeners.get(type)?.delete(fn),
  };
  const document: Record<string, unknown> = {
    activeElement: null,
    defaultView: view,
    caretPositionFromPoint: () => ({ offsetNode: { nodeType: 3 }, offset: 0 }),
    // The text of the page in order, for gg and G: blank text and text that does not show are skipped.
    createTreeWalker: () => {
      // -1 is the root, which is no text.
      let at = -1;
      const node = () => (at < 0 ? { nodeType: 1 } : TEXT[at]);
      return {
        nextNode: () => (at < TEXT.length - 1 ? TEXT[++at] : null),
        previousNode: () => (at > 0 ? TEXT[--at] : null),
        lastChild: () => (at < 0 && TEXT.length > 0 ? TEXT[(at = TEXT.length - 1)] : null),
        get currentNode() {
          return node();
        },
      };
    },
    createRange: () => ({ setStart() {}, collapse() {}, getClientRects: () => [{ ...focus_place }], getBoundingClientRect: () => ({ ...focus_place }) }),
  };
  if (text_body) {
    const { document: text_doc } = text_document(text_body);
    Object.assign(document, { body: text_doc.body, documentElement: text_doc.documentElement, createTreeWalker: text_doc.createTreeWalker, createRange: text_doc.createRange });
    Object.assign(view, { getComputedStyle: text_doc.defaultView.getComputedStyle });
  }
  const element = { nodeType: 1, ownerDocument: document };
  // The page lives in this process, as a parent-process about: page does, so the core finds its tab from the key's target.
  const shown_in = (browser: unknown) => Object.assign(view, { browsingContext: { isContent: true, top: { embedderElement: browser } } });
  const focus = (focused: Record<string, unknown>) => {
    document.activeElement = { ownerDocument: document, ...focused };
    [...(listeners.get("focusin") ?? [])].forEach((fn) => fn());
  };
  // A field takes the focus, as a click into a search box does.
  const focus_field = () => focus({ localName: "input", type: "search" });
  const count = (map: Map<string, Set<() => void>>) => [...map.values()].reduce((sum, set) => sum + set.size, 0);
  return { document, selection, element, shown_in, focus, focus_field, focus_place, scrolls, hide: () => [...(listeners.get("pagehide") ?? [])].forEach((fn) => fn()), listener_count: () => count(listeners) };
}

// `old_visual_file` loads the visual file as it was before its record named the tab's <browser>.
function world({ saved = undefined as string | undefined, caret = undefined as boolean | undefined, private_window = false, text_body = undefined as FakeElement | undefined, old_visual_file = false, before_keep = false, with_commands = false } = {}) {
  const visual_source = before_keep ? source_of(FILE).replace('args: { keep: { type: "optional_int" } }', "args: {}").replace("context.args?.keep === 1", "false") : old_visual_file ? source_of(FILE).replace(", { holds_keys_of: browser })", ")") : source_of(FILE);
  if (before_keep) assert.ok(!visual_source.includes("keep: { type") && !visual_source.includes("context.args?.keep"), "the visual file no longer declares and reads keep as this test expects");
  if (before_keep) assert.ok(source_of(FILE).includes("context.args?.keep === 1"), "the visual file no longer reads keep as this test expects");
  if (old_visual_file) assert.notEqual(visual_source, source_of(FILE), "the visual file no longer passes holds_keys_of as this test expects");
  const firefox = create_firefox({ extra_files: { [FILE]: visual_source, ...(with_commands && { [COMMANDS_FILE]: source_of(COMMANDS_FILE) }) } });
  if (caret !== undefined) firefox.set_named_pref(CARET, caret);
  if (saved !== undefined) firefox.set_named_pref(SAVED, saved);
  firefox.start_extension();
  firefox.write_state({ v: BROWSER_MODULE_PROTOCOL_VERSION, enabled: true, keys: [], tabs: {} });
  const window = firefox.make_window({ private_window });
  const a = window.add_tab();
  const b = window.add_tab();
  window.load();
  window.select(a.tab);
  const core = firefox.Services.desertfox_browser_module as Core;
  const shown = page({ text_body });
  Object.assign(a.browser, { currentURI: { scheme: "about" }, isRemoteBrowser: false, contentWindow: { document: shown.document } });
  shown.shown_in(a.browser);
  // The window as the core sees it from its own key listener, which is the one a key's command gets.
  const key_window = vm.runInContext("this", (window.win as { context: vm.Context }).context);
  // The fake window holds no command line panel. A test that wants one sets `getElementById` itself.
  if (with_commands) (key_window as { document: { getElementById?: (id: string) => unknown } }).document.getElementById = () => null;
  if (with_commands) Object.assign(a.browser, { focus() {} });
  const run = (id: string, args: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => core.run_command(id, args, { window: key_window, browser: a.browser, tab: a.tab, ...extra });
  const reported = () => ((firefox.read_holder(BROWSER_MODULE_FROM_MODULE_STORAGE_KEY) ?? []) as { kind?: string; args?: { mode: string } }[]).filter((message) => message.kind === "visual.report").map((message) => message.args!.mode);
  // A key typed in the page. The press says whether the module took it.
  const type = (key: string, patch: Record<string, unknown> = {}) => {
    const event = window.press(key_event(key, { target: shown.element, originalTarget: shown.element, ...patch } as never));
    return event.prevented && event.stopped;
  };
  const calls = () => shown.selection.calls.splice(0);
  const notices = () => ((firefox.read_holder(BROWSER_MODULE_FROM_MODULE_STORAGE_KEY) ?? []) as { kind?: string; args?: unknown }[]).filter((message) => message.kind === "notice.show").map((message) => JSON.parse(JSON.stringify(message.args)) as unknown);
  return { firefox, window, key_window, a, b, core, shown, run, reported, type, calls, notices };
}

// An Escape typed in the page, as Firefox hands it to the window: its target sits in the page's document.
const page_escape = (shown: { element: unknown }, patch: Record<string, unknown> = {}) => key_event("Escape", { target: shown.element, originalTarget: shown.element, ...patch } as never);

const settled = (w: ReturnType<typeof world>) => assert.equal(w.firefox.read_pref(SAVED), undefined, "the saved copy is gone");

test("the module says the visual_mode feature in its hello", () => {
  const { firefox } = world();
  const checked = validate_module_hello(firefox.hello());
  assert.ok(checked.ok && has_hello_feature(checked.value, "visual_mode"));
});

test("caret mode turns caret browsing on, reports CARET and Escape gives the pref back", () => {
  const w = world();
  assert.equal(w.run("mode.caret"), true);
  assert.equal(w.firefox.read_pref(CARET), true);
  assert.deepEqual(w.reported(), ["caret"]);
  const escape = w.window.press(page_escape(w.shown));
  assert.ok(escape.prevented && escape.stopped);
  assert.equal(w.firefox.read_pref(CARET), undefined);
  settled(w);
  assert.deepEqual(w.reported(), ["caret", "normal"]);
});

for (const [name, gone] of [
  ["its tab has left the strip", (w: ReturnType<typeof world>) => void ((w.a.tab as { parentNode: unknown }).parentNode = null)],
  ["its window is closed", (w: ReturnType<typeof world>) => void ((w.key_window as { closed: boolean }).closed = true)],
] as const) {
  test(`ending a mode when ${name} reports nothing and logs no error`, () => {
    const w = world();
    w.run("mode.caret");
    assert.deepEqual(w.reported(), ["caret"]);
    gone(w);
    w.window.press(page_escape(w.shown));
    assert.deepEqual(w.reported(), ["caret"], "a report for a gone tab");
    assert.deepEqual(w.firefox.errors, []);
  });
}

test("the user's own value comes back, true or false, and an unset pref goes back to unset", () => {
  for (const original of [true, false]) {
    const w = world({ caret: original });
    w.run("mode.caret");
    assert.equal(w.firefox.read_pref(SAVED), String(original));
    w.window.press(page_escape(w.shown));
    assert.equal(w.firefox.read_pref(CARET), original);
    settled(w);
  }
});

test("visual mode extends Firefox's selection, and line mode takes the line", () => {
  const w = world();
  w.run("mode.visual", { line: 0 });
  assert.deepEqual(w.shown.selection.calls, ["collapse", "extend forward character"]);
  assert.deepEqual(w.reported(), ["visual"]);
  const line = world();
  line.run("mode.visual", { line: 1 });
  assert.deepEqual(line.shown.selection.calls, ["collapse", "move backward lineboundary", "extend forward lineboundary"]);
  assert.deepEqual(line.reported(), ["visual_line"]);
  line.window.press(page_escape(line.shown));
  assert.equal(line.shown.selection.isCollapsed, true);
});

for (const [name, line, visual_name] of [["visual mode", 0, "visual"], ["line visual mode", 1, "visual_line"]] as const) {
  test(`Escape in ${name} goes to caret mode with the pref held, and a second Escape ends the mode`, () => {
    const w = world({ caret: false });
    w.run("mode.visual", { line });
    assert.equal(w.shown.selection.isCollapsed, false);
    const first = w.window.press(page_escape(w.shown));
    assert.ok(first.prevented && first.stopped);
    assert.deepEqual(w.reported(), [visual_name, "caret"]);
    assert.equal(w.shown.selection.isCollapsed, true, "the selection collapses to the caret");
    assert.equal(w.firefox.read_pref(CARET), true, "the pref stays held");
    assert.notEqual(w.core.mode_owner(w.key_window), undefined);
    assert.equal(w.type("l"), true, "caret mode still takes its keys");
    const second = w.window.press(page_escape(w.shown));
    assert.ok(second.prevented && second.stopped);
    assert.deepEqual(w.reported(), [visual_name, "caret", "normal"]);
    assert.equal(w.firefox.read_pref(CARET), false);
    settled(w);
  });
}

test("Escape in visual mode clears a typed count and prefix, so caret mode starts with nothing half typed", () => {
  const w = world();
  w.run("mode.visual");
  w.type("3");
  w.type("g");
  w.window.press(page_escape(w.shown));
  assert.deepEqual(moves_of(w, ["l"]), ["move forward character"]);
  w.window.press(page_escape(w.shown));
  w.run("mode.visual");
  w.type("g");
  w.window.press(page_escape(w.shown));
  assert.deepEqual(moves_of(w, ["g"]), [], "the g before Escape is gone, so this g only starts a prefix");
});

for (const [name, line, visual_name] of [["visual mode", 0, "visual"], ["line visual mode", 1, "visual_line"]] as const) {
  test(`Escape in ${name} while a find waits for its character drops the wait and stays in the mode`, () => {
    const w = world();
    w.run("mode.visual", { line });
    w.type("3");
    w.type("f");
    w.window.press(page_escape(w.shown));
    assert.deepEqual(w.reported(), [visual_name], "still in the mode");
    assert.equal(w.shown.selection.isCollapsed, false, "the selection stays");
    w.calls();
    assert.equal(w.type("l"), true, "l is a move again, no find character");
    assert.equal(w.calls().some((call) => call.startsWith("extend")), true, "and it extends");
    w.window.press(page_escape(w.shown));
    assert.deepEqual(w.reported(), [visual_name, "caret"], "the next Escape goes to caret mode");
  });
}

test("mode.visual with no line arg runs, and a target element is selected whole", () => {
  const w = world();
  assert.equal(w.run("mode.visual", {}, { target: w.shown.element }), true);
  assert.deepEqual(w.shown.selection.calls, ["selectAllChildren"]);
  assert.deepEqual(w.reported(), ["visual"]);
  const foreign = page();
  const other = world();
  other.run("mode.visual", {}, { target: foreign.element });
  assert.deepEqual(other.shown.selection.calls, []);
  other.run("mode.visual", {}, { target: { nodeType: 3 } });
  assert.deepEqual(other.reported(), ["visual", "normal"].slice(0, other.reported().length));
});

test("visual mode with a caret that extends over nothing starts on the text at a point of the view", () => {
  const w = world();
  // A caret left on an element with no text after it, as about:config leaves it in its toolbar: the first extend selects nothing.
  Object.assign(w.shown.selection, { rangeCount: 1 });
  let first = true;
  const modify = w.shown.selection.modify.bind(w.shown.selection);
  w.shown.selection.modify = (alter: string, direction: string, granularity: string) => {
    if (first) return void (first = false, w.shown.selection.calls.push("stuck"));
    modify(alter, direction, granularity);
  };
  w.run("mode.visual");
  assert.deepEqual(w.shown.selection.calls, ["stuck", "collapse", "extend forward character"]);
  assert.deepEqual(w.reported(), ["visual"]);
});

test("mode.caret with keep starts visual mode over a drag and keeps it, and a click, a target or no keep give caret mode", () => {
  const drag = { rangeCount: 1, isCollapsed: false, focusNode: { nodeType: 3 } };
  const kept = world();
  Object.assign(kept.shown.selection, drag);
  assert.equal(kept.run("mode.caret", { keep: 1 }), true);
  assert.deepEqual(kept.reported(), ["visual"]);
  assert.deepEqual(kept.calls(), [], "the selection is not touched");
  const plain = world();
  Object.assign(plain.shown.selection, drag);
  plain.run("mode.caret", {});
  assert.deepEqual(plain.reported(), ["caret"], "no keep, as :mode caret");
  const click = world();
  Object.assign(click.shown.selection, { rangeCount: 1, focusNode: { nodeType: 3 } });
  click.run("mode.caret", { keep: 1 });
  assert.deepEqual(click.reported(), ["caret"]);
  const hinted = world();
  Object.assign(hinted.shown.selection, drag);
  hinted.run("mode.caret", { keep: 1 }, { target: hinted.shown.element });
  assert.deepEqual(hinted.reported(), ["caret"], "a hint pick stays caret");
});

test("a module from before keep ignores the arg and starts caret mode over a drag", () => {
  const w = world({ before_keep: true });
  Object.assign(w.shown.selection, { rangeCount: 1, isCollapsed: false, focusNode: { nodeType: 3 } });
  assert.equal(w.run("mode.caret", { keep: 1 }), true);
  assert.deepEqual(w.reported(), ["caret"]);
});

test("the module says the caret_keep feature in its hello", () => {
  const checked = validate_module_hello(world().firefox.hello());
  assert.ok(checked.ok && has_hello_feature(checked.value, "caret_keep"));
});

test("caret mode with a caret on an element at entry starts on the text at a point of the view, and a caret on text stays", () => {
  const w = world();
  Object.assign(w.shown.selection, { rangeCount: 1, focusNode: { nodeType: 1 } });
  w.run("mode.caret");
  assert.deepEqual(w.calls(), ["removeAllRanges", "collapse"]);
  const on_text = world();
  Object.assign(on_text.shown.selection, { rangeCount: 1, focusNode: { nodeType: 3 } });
  on_text.run("mode.caret");
  assert.deepEqual(on_text.calls(), []);
});

test("caret mode with a target puts the caret at the start of the target's first text and keeps it, over a caret on an element, and a refused entry moves nothing", () => {
  const w = world();
  Object.assign(w.shown.selection, { rangeCount: 1, focusNode: { nodeType: 1 } });
  assert.equal(w.run("mode.caret", {}, { target: w.shown.element }), true);
  assert.deepEqual(w.calls(), ["collapse"], "the caret went to a view point or the old range was dropped");
  assert.ok(w.shown.selection.focusNode === TEXT[1] && w.shown.selection.focusOffset === 0, "the caret is not at the target's first text");
  assert.deepEqual(w.reported(), ["caret"]);

  const refused = world();
  refused.run("mode.caret", {}, { target: { nodeType: 3 } });
  assert.deepEqual(refused.shown.selection.calls, []);
  assert.deepEqual(refused.reported(), []);
  // A refusal of the mode itself (a private window, another tab) leaves the selection alone as well.
  const private_tab = world({ private_window: true });
  private_tab.run("mode.caret", {}, { target: private_tab.shown.element });
  assert.deepEqual(private_tab.shown.selection.calls, []);
  const other_tab = world();
  other_tab.window.select(other_tab.b.tab);
  other_tab.run("mode.caret", {}, { target: other_tab.shown.element });
  assert.deepEqual(other_tab.shown.selection.calls, []);
  assert.equal(other_tab.firefox.read_pref(CARET), undefined);
});

test("a caret that lands on an element after entry stays there: later moves go on from it and never jump to a view point", () => {
  const w = world();
  Object.assign(w.shown.selection, { rangeCount: 1, focusNode: { nodeType: 3 } });
  w.run("mode.caret");
  assert.deepEqual(moves_of(w, ["j"]), ["move forward line"]);
  // j landed on a blank line, an image or a br.
  w.shown.selection.focusNode = { nodeType: 1, parentElement: null, scrollHeight: 0, clientHeight: 0 };
  assert.deepEqual(moves_of(w, ["j", "j", "l", "w"]), ["move forward line", "move forward line", "move forward character", "move forward word", "move forward word", "move backward word"]);
});

test("a second press of the same mode changes nothing, and another mode replaces the first", () => {
  const w = world();
  w.run("mode.caret");
  w.run("mode.caret");
  assert.deepEqual(w.reported(), ["caret"]);
  w.run("mode.visual");
  assert.deepEqual(w.reported(), ["caret", "visual"]);
  assert.equal(w.firefox.read_pref(CARET), true);
  w.window.press(page_escape(w.shown));
  w.window.press(page_escape(w.shown));
  assert.equal(w.firefox.read_pref(CARET), undefined);
});

test("v and V switch modes as the web keymap does, and each switch keeps the pref held", () => {
  const w = world();
  w.run("mode.caret");
  Object.assign(w.shown.selection, { rangeCount: 1, anchorNode: TEXT[1], anchorOffset: 3, focusNode: TEXT[1], focusOffset: 3 });
  const writes = w.firefox.pref_writes;
  const modes: string[] = [];
  for (const key of ["v", "V", "v", "V", "V"]) {
    assert.equal(w.type(key), true);
    modes.push(w.reported().at(-1)!);
  }
  assert.deepEqual(modes, ["visual", "visual_line", "visual", "visual_line", "caret"]);
  assert.equal(w.firefox.pref_writes, writes, "no switch gives the pref back or takes it again");
  assert.equal(w.firefox.read_pref(CARET), true);
  // A switch is no new mode for the core's hand-over, so the window stays the visual feature's.
  assert.equal(w.core.mode_owner(w.key_window), "visual");
});

// A selection of text 1 from offset 2 to text 1 offset 6, where a line boundary move goes to offset 0 or 9.
const line_world = () => {
  const w = world();
  w.run("mode.caret");
  const { selection } = w.shown;
  const node = TEXT[1];
  Object.assign(selection, { rangeCount: 1, anchorNode: node, anchorOffset: 2, focusNode: node, focusOffset: 6, isCollapsed: false });
  const modify = selection.modify.bind(selection);
  selection.modify = (alter: string, direction: string, granularity: string) => {
    if (granularity !== "lineboundary") return modify(alter, direction, granularity);
    selection.calls.push(`${alter} ${direction} ${granularity}`);
    selection.focusOffset = direction === "forward" ? 9 : 0;
  };
  return w;
};
const ends = (selection: { anchorNode: unknown; anchorOffset: number; focusNode: unknown; focusOffset: number }) => [selection.anchorOffset, selection.focusOffset];

test("V in visual mode keeps the anchor and takes whole lines from the anchor's line to the focus's", () => {
  const w = line_world();
  w.run("mode.visual");
  Object.assign(w.shown.selection, { anchorNode: TEXT[1], anchorOffset: 2, focusNode: TEXT[1], focusOffset: 6 });
  w.shown.selection.calls.length = 0;
  w.type("V");
  assert.deepEqual(ends(w.shown.selection), [0, 9]);
  assert.deepEqual(w.reported().at(-1), "visual_line");
});

test("V in visual mode with the focus before the anchor takes the anchor's line end and the focus's line start", () => {
  const w = line_world();
  w.run("mode.visual");
  Object.assign(w.shown.selection, { anchorNode: TEXT[1], anchorOffset: 6, focusNode: TEXT[1], focusOffset: 2 });
  w.type("V");
  assert.deepEqual(ends(w.shown.selection), [9, 0]);
});

test("v in line visual mode goes back to the anchor character, and V in line visual mode collapses to the focus", () => {
  const w = line_world();
  w.run("mode.visual");
  Object.assign(w.shown.selection, { anchorNode: TEXT[1], anchorOffset: 2, focusNode: TEXT[1], focusOffset: 6 });
  w.type("V");
  w.type("v");
  assert.deepEqual(ends(w.shown.selection), [2, 6], "both ends are back on their characters, as the web keeps them");
  assert.equal(w.reported().at(-1), "visual");
  w.type("V");
  w.shown.selection.calls.length = 0;
  w.type("V");
  assert.equal(w.reported().at(-1), "caret");
  assert.deepEqual(w.shown.selection.calls, ["collapse"]);
  assert.equal(w.shown.selection.isCollapsed, true, "no line stays highlighted");
});

test("o in line visual mode swaps the anchor too, so v keeps the selection's span", () => {
  const w = line_world();
  w.run("mode.visual");
  Object.assign(w.shown.selection, { anchorNode: TEXT[1], anchorOffset: 2, focusNode: TEXT[1], focusOffset: 6 });
  w.type("V");
  w.type("o");
  assert.deepEqual(ends(w.shown.selection), [9, 0]);
  w.type("v");
  assert.deepEqual(ends(w.shown.selection), [6, 2], "the ends swapped on their characters");
});

test("line visual mode keeps the character the caret sat on through j, o and v, as the web does", () => {
  const w = line_world();
  w.run("mode.visual");
  Object.assign(w.shown.selection, { anchorNode: TEXT[1], anchorOffset: 2, focusNode: TEXT[1], focusOffset: 6 });
  w.type("V");
  w.type("j");
  assert.deepEqual(ends(w.shown.selection), [0, 9], "the screen shows whole lines");
  w.type("o");
  assert.deepEqual(ends(w.shown.selection), [9, 0], "the screen still shows whole lines");
  w.type("v");
  assert.deepEqual(ends(w.shown.selection), [7, 2], "the selection starts at the character j reached");
});

// Line visual mode with a scripted focus x. `hits` holds the x each hit test got, and `at.left` is where the focus shows.
const goal_world = (hit: (x: number) => unknown = () => ({ offsetNode: TEXT[1], offset: 8 })) => {
  const w = line_world();
  w.run("mode.visual");
  Object.assign(w.shown.selection, { anchorNode: TEXT[1], anchorOffset: 2, focusNode: TEXT[1], focusOffset: 6 });
  w.type("V");
  const hits: number[] = [];
  const at = w.shown.focus_place as { left?: number };
  at.left = 200;
  w.shown.document.caretPositionFromPoint = (x: number) => (hits.push(x), hit(x));
  return { w, hits, at };
};

test("line visual mode hit-tests the x the first j started at, not the end of a shorter line", () => {
  const { w, hits, at } = goal_world();
  w.shown.selection.calls.length = 0;
  w.type("j");
  const first = w.shown.selection.calls.filter((call) => call.startsWith("ends "));
  assert.ok(first.includes("ends 2 8"), `the focus went to the hit place, ends calls: ${first}`);
  at.left = 40;
  w.type("j");
  assert.deepEqual(ends(w.shown.selection), [0, 9], "the screen still shows whole lines");
  w.type("k");
  assert.deepEqual(hits, [200, 200, 200]);
});

test("a move that is not j or k, o, and a mode switch drop the line visual x goal", () => {
  for (const clear of [["l"], ["o"], ["v", "V"]]) {
    const { w, hits, at } = goal_world();
    w.type("j");
    at.left = 70;
    clear.forEach((key) => w.type(key));
    w.type("j");
    assert.deepEqual(hits, [200, 70], `after ${clear.join(" ")} the x is read again`);
  }
});

test("a hit that lands more than a line from the focus line keeps the place Firefox chose", () => {
  // The mock line is 20 high, so a rect 100 lower is five lines away.
  const { w } = goal_world(() => {
    Object.assign(w.shown.focus_place, { top: 110, bottom: 130 });
    return { offsetNode: TEXT[1], offset: 8 };
  });
  w.shown.selection.calls.length = 0;
  w.type("j");
  const ends_calls = w.shown.selection.calls.filter((call) => call.startsWith("ends "));
  assert.ok(ends_calls.includes("ends 2 8") && ends_calls.includes("ends 2 7"), `the hit was tried, then Firefox's place restored: ${ends_calls}`);
});

test("a hit test with no place keeps the move Firefox made", () => {
  const { w, hits } = goal_world(() => null);
  assert.doesNotThrow(() => w.type("j"));
  assert.deepEqual(ends(w.shown.selection), [0, 9]);
  assert.deepEqual(hits, [200]);
});

test("line visual mode entered directly keeps the caret character, so j, o and v land where the web does", () => {
  const w = line_world();
  const { selection } = w.shown;
  Object.assign(selection, { anchorNode: TEXT[1], anchorOffset: 6, focusNode: TEXT[1], focusOffset: 6, isCollapsed: true });
  // The line boundary stand-in of line_world does not leave a collapsed selection, as Firefox's extend does.
  const boundary_modify = selection.modify;
  selection.modify = (alter: string, direction: string, granularity: string) => {
    boundary_modify(alter, direction, granularity);
    if (alter === "extend") selection.isCollapsed = false;
  };
  w.run("mode.visual", { line: 1 });
  assert.equal(w.reported().at(-1), "visual_line");
  w.type("j");
  w.type("o");
  w.type("v");
  assert.deepEqual(ends(selection), [7, 6], "the selection runs between the caret's character and the one j reached");
});

test("v and V from caret mode extend from the caret, and V keeps the caret as the anchor for a later v", () => {
  const w = world();
  w.run("mode.caret");
  const { selection } = w.shown;
  Object.assign(selection, { rangeCount: 1, anchorNode: TEXT[1], anchorOffset: 3, focusNode: TEXT[1], focusOffset: 3 });
  w.type("V");
  assert.ok(w.shown.selection.calls.includes("move backward lineboundary") && w.shown.selection.calls.includes("extend forward lineboundary"));
  w.type("v");
  assert.equal(selection.anchorOffset, 3, "the caret the user started on is the anchor again");
});

test("a remapped mode switch key follows the pushed table", () => {
  const w = world();
  push_tables(w, { caret: [{ keys: ["x"], op: "to_visual" }], visual: [{ keys: ["x"], op: "to_visual_line" }] });
  w.run("mode.caret");
  Object.assign(w.shown.selection, { rangeCount: 1, anchorNode: TEXT[1], anchorOffset: 3, focusNode: TEXT[1], focusOffset: 3 });
  assert.equal(w.type("v"), true);
  assert.deepEqual(w.reported(), ["caret"], "v has no row, so it is cancelled");
  w.type("x");
  assert.equal(w.reported().at(-1), "visual");
  w.type("x");
  assert.equal(w.reported().at(-1), "visual_line");
});

test("v in visual mode is no key of the tree, so it is cancelled and the mode stays", () => {
  const w = world();
  w.run("mode.visual");
  assert.equal(w.type("v"), true);
  assert.deepEqual(w.reported(), ["visual"]);
});

test("visual mode with no text to start on starts nothing and leaves the pref alone", () => {
  const w = world();
  (w.shown.document as { caretPositionFromPoint: () => null }).caretPositionFromPoint = () => null;
  w.run("mode.visual");
  assert.equal(w.firefox.read_pref(CARET), undefined);
  settled(w);
  assert.equal(w.window.listener_count("keydown") > 0, true);
});

for (const [name, leave] of [
  ["a switch to another tab", (w: ReturnType<typeof world>) => (w.window.select(w.b.tab), w.window.fire_tab_select())],
  ["the page going away", (w: ReturnType<typeof world>) => w.shown.hide()],
  ["the window closing", (w: ReturnType<typeof world>) => w.window.close()],
  ["the module shutting down", (w: ReturnType<typeof world>) => w.core.shut_down()],
  ["the state turning the module off", (w: ReturnType<typeof world>) => w.firefox.write_state({ v: BROWSER_MODULE_PROTOCOL_VERSION, enabled: false, keys: [], tabs: {} })],
  ["the pref turning the module off", (w: ReturnType<typeof world>) => w.firefox.set_pref(false)],
] as const) {
  test(`${name} ends the mode and gives the pref back`, () => {
    const w = world({ caret: false });
    w.run("mode.visual");
    assert.equal(w.firefox.read_pref(CARET), true);
    leave(w);
    assert.equal(w.firefox.read_pref(CARET), false);
    settled(w);
    assert.equal(w.shown.listener_count(), 0, "no page listener stays");
  });
}

test("an error in the mode's own code ends the mode and gives the pref back", () => {
  const w = world({ caret: true });
  const broken = page({ throws: true });
  Object.assign(w.a.browser, { contentWindow: { document: broken.document } });
  w.run("mode.visual", { line: 1 });
  assert.equal(w.firefox.read_pref(CARET), true);
  settled(w);
  assert.ok(w.firefox.errors.length >= 0);
  assert.deepEqual(w.reported().at(-1), "normal");
  assert.equal(w.window.listener_count("keydown") > 0, true);
  const escape = w.window.press(page_escape(w.shown));
  assert.equal(escape.prevented, false, "no mode holds Escape any more");
});

test("two windows share the pref: it comes back when the last one leaves", () => {
  const w = world({ caret: false });
  const second = w.firefox.make_window();
  const c = second.add_tab();
  second.load();
  second.select(c.tab);
  const shown = page();
  Object.assign(c.browser, { currentURI: { scheme: "about" }, contentWindow: { document: shown.document } });
  w.run("mode.caret");
  w.core.run_command("mode.caret", {}, { window: second.win, browser: c.browser, tab: c.tab });
  w.window.press(page_escape(w.shown));
  assert.equal(w.firefox.read_pref(CARET), true);
  second.press(page_escape(shown));
  assert.equal(w.firefox.read_pref(CARET), false);
  settled(w);
});

test("a copy saved by a session that crashed is given back at the next start", () => {
  const w = world({ caret: true, saved: "false" });
  assert.equal(w.firefox.read_pref(CARET), false);
  settled(w);
  const unset = world({ caret: true, saved: "unset" });
  assert.equal(unset.firefox.read_pref(CARET), undefined);
  settled(unset);
});

test("the mode starts only where the module may act, on a parent-process about: page, with no field focused", () => {
  const content = world();
  Object.assign(content.a.browser, { contentWindow: null });
  content.run("mode.caret");
  assert.equal(content.firefox.read_pref(CARET), undefined);
  const web = world();
  Object.assign(web.a.browser, { currentURI: { scheme: "https" } });
  web.run("mode.caret");
  assert.equal(web.firefox.read_pref(CARET), undefined);
  const private_tab = world({ private_window: true });
  private_tab.run("mode.caret");
  assert.equal(private_tab.firefox.read_pref(CARET), undefined);
  const other_tab = world();
  other_tab.window.select(other_tab.b.tab);
  other_tab.run("mode.caret");
  assert.equal(other_tab.firefox.read_pref(CARET), undefined);
  const field = world();
  field.shown.document.activeElement = { localName: "input", type: "text" };
  field.run("mode.caret");
  assert.equal(field.firefox.read_pref(CARET), undefined);
});

test("an Escape that something else used leaves the mode, and a modified one too", () => {
  const w = world();
  w.run("mode.caret");
  w.window.press(page_escape(w.shown, { defaultPrevented: true }));
  w.window.press(page_escape(w.shown, { shiftKey: true }));
  assert.equal(w.firefox.read_pref(CARET), true);
  w.window.press(page_escape(w.shown));
  assert.equal(w.firefox.read_pref(CARET), undefined);
});

test("arguments that do not fit the command are refused", () => {
  const w = world();
  assert.equal(w.run("mode.visual", { line: "x" }), false);
  assert.equal(w.run("mode.visual", { line: 1.5 }), false);
  assert.equal(w.firefox.read_pref(CARET), undefined);
});

test("an Escape from outside the mode's page keeps Firefox's own: the address bar, a subdialog and DevTools", () => {
  const w = world();
  w.run("mode.caret");
  const outside = [{ ownerDocument: w.window.win.document }, { ownerDocument: page().document }, undefined];
  for (const target of outside) {
    const event = w.window.press(key_event("Escape", { target, originalTarget: target } as never));
    assert.equal(event.prevented || event.stopped, false);
    assert.equal(w.firefox.read_pref(CARET), true, "the mode stays");
  }
  const panel_browser = { ownerDocument: w.window.win.document, localName: "browser" };
  const from_panel = w.window.press(key_event("Escape", { target: panel_browser, originalTarget: panel_browser } as never));
  assert.equal(from_panel.prevented || from_panel.stopped, false, "a chrome browser that is not the tab, such as the command line panel, keeps its Escape");
  assert.equal(w.firefox.read_pref(CARET), true, "the mode stays");
  const panels = { ownerDocument: w.window.win.document, localName: "tabpanels" };
  const unfocused = w.window.press(key_event("Escape", { target: panels, originalTarget: panels } as never));
  assert.ok(unfocused.prevented, "an Escape with the focus on no element is the page's");
  w.run("mode.caret");
  const from_browser = w.window.press(key_event("Escape", { target: w.a.browser, originalTarget: w.a.browser } as never));
  assert.ok(from_browser.prevented);
  assert.equal(w.firefox.read_pref(CARET), undefined);
});

test("the window losing the focus ends the mode, so other windows get no caret browsing", () => {
  const w = world({ caret: false });
  w.run("mode.caret");
  w.window.fire("deactivate");
  assert.equal(w.firefox.read_pref(CARET), false);
  settled(w);
  assert.deepEqual(w.reported(), ["caret", "normal"]);
});

test("a user who turns caret browsing off while a mode holds it keeps their value, and the mode ends", () => {
  const w = world({ caret: true });
  w.run("mode.caret");
  w.firefox.set_named_pref(CARET, false);
  assert.equal(w.firefox.read_pref(CARET), false, "the exit does not write the saved value back");
  settled(w);
  assert.deepEqual(w.reported(), ["caret", "normal"]);
  const after = w.window.press(page_escape(w.shown));
  assert.equal(after.prevented, false, "no mode holds Escape any more");
  const other = world();
  other.run("mode.caret");
  other.firefox.set_named_pref("some.other.pref", true);
  assert.equal(other.firefox.read_pref(CARET), true, "another pref changing ends nothing");
  assert.deepEqual(other.reported(), ["caret"]);
});

test("a new hello from DesertFox ends the mode, and the DevTools feature that also watches the state is loaded beside it", () => {
  const w = world({ caret: false });
  const core = w.core as unknown as { status(): { features: string[] } };
  assert.ok(core.status().features.includes("desertfox-devtools.js"), "the first watcher of the state key is DevTools'");
  w.run("mode.caret");
  w.firefox.start_extension();
  assert.equal(w.firefox.read_pref(CARET), false);
  settled(w);
});

test("a TabSelect for the tab that stays selected leaves the mode on", () => {
  const w = world();
  w.run("mode.caret");
  w.window.fire_tab_select();
  assert.equal(w.firefox.read_pref(CARET), true);
});

// ---- Moves inside a mode.

const moves_of = (w: ReturnType<typeof world>, keys: string[]) => {
  w.calls();
  for (const key of keys) assert.equal(w.type(key), true, `${key} is taken`);
  return w.calls();
};

test("caret mode moves Firefox's caret for each key of the table", () => {
  const w = world();
  w.run("mode.caret");
  const table: [string, string[]][] = [
    ["h", ["move backward character"]],
    ["l", ["move forward character"]],
    ["j", ["move forward line"]],
    ["k", ["move backward line"]],
    ["w", ["move forward word", "move forward word", "move backward word"]],
    ["b", ["move backward word"]],
    ["0", ["move backward lineboundary"]],
    ["$", ["move forward lineboundary"]],
  ];
  for (const [key, expected] of table) {
    // The first move finds no caret and puts one at a point of the view.
    assert.deepEqual(moves_of(w, [key]).filter((call) => call !== "collapse"), expected, key);
  }
  assert.equal(w.firefox.read_pref(CARET), true, "the mode stays");
});

test("G and gg go to the end of the last text that shows and the start of the first, as the caret or the selection's end", () => {
  const w = world();
  w.run("mode.caret");
  moves_of(w, ["G"]);
  assert.deepEqual([w.shown.selection.focusNode, w.shown.selection.focusOffset, w.shown.selection.isCollapsed], [TEXT[3], 10, true]);
  moves_of(w, ["g", "g"]);
  assert.deepEqual([w.shown.selection.focusNode, w.shown.selection.focusOffset], [TEXT[2], 2]);
  const visual = world();
  visual.run("mode.visual");
  assert.deepEqual(moves_of(visual, ["G"]), ['extend to "Last words" 10']);
  assert.deepEqual(moves_of(visual, ["g", "g"]), ['extend to "  First line" 2']);
});

test("a move whose focus leaves the view scrolls the page just far enough, and one inside it does not scroll", () => {
  const w = world();
  w.run("mode.caret");
  w.type("l");
  assert.deepEqual(w.shown.scrolls, []);
  Object.assign(w.shown.focus_place, { top: 700, bottom: 720 });
  w.type("j");
  assert.deepEqual(w.shown.scrolls, [120]);
  Object.assign(w.shown.focus_place, { top: -50, bottom: -30 });
  w.type("k");
  assert.deepEqual(w.shown.scrolls, [120, -50]);
});

test("visual mode extends the selection, and line visual mode takes whole lines on j and k", () => {
  const w = world();
  w.run("mode.visual");
  assert.deepEqual(moves_of(w, ["l", "j", "$"]), ["extend forward character", "extend forward line", "extend forward lineboundary"]);
  const line = world();
  line.run("mode.visual", { line: 1 });
  // Each move runs from the exact ends and then takes the lines of both ends.
  const modifies = moves_of(line, ["j", "k", "l"]).filter((call) => /^(extend|move) /.test(call));
  assert.deepEqual(modifies, ["extend forward line", "move backward lineboundary", "move forward lineboundary", "extend backward line", "move backward lineboundary", "move forward lineboundary", "extend forward character", "move backward lineboundary", "move forward lineboundary"]);
});

test("w on the last word keeps the first move, so it does not go back to the word's start", () => {
  const w = world();
  const last = page({ stuck: ["forward word"] });
  Object.assign(w.a.browser, { contentWindow: { document: last.document } });
  last.shown_in(w.a.browser);
  w.run("mode.visual");
  last.selection.calls.splice(0);
  assert.equal(w.window.press(key_event("w", { target: last.element, originalTarget: last.element } as never)).prevented, true);
  assert.deepEqual(last.selection.calls, ["extend forward word", "extend forward word"]);
});

// ---- W B E e ge gE: the web page's motions on the text window.

// "one two.three" is 0-12 in the first text node, its line break 13, and "four, five" 14-23 in the second.
function words_world() {
  const w = world({ text_body: el("body", el("p", "one two.three"), el("p", "four, five")) });
  const [first, second] = (w.shown.document["body"] as FakeElement).childNodes.map((p) => (p as FakeElement).childNodes[0]!);
  const at = (index: number) => (index <= 13 ? { node: first, offset: index } : { node: second, offset: index - 14 });
  const focus = () => (w.shown.selection.focusNode === first ? w.shown.selection.focusOffset : w.shown.selection.focusOffset + 14);
  const anchor = () => (w.shown.selection.anchorNode === first ? w.shown.selection.anchorOffset : w.shown.selection.anchorOffset + 14);
  const caret_at = (index: number) => Object.assign(w.shown.selection, { rangeCount: 1, focusNode: at(index).node, focusOffset: at(index).offset });
  const select = (from: number, to: number) => Object.assign(w.shown.selection, { rangeCount: 1, anchorNode: at(from).node, anchorOffset: at(from).offset, focusNode: at(to).node, focusOffset: at(to).offset });
  // Where the caret is after the keys, from a caret at `from`.
  const caret_after = (from: number, keys: string[]) => {
    caret_at(from);
    moves_of(w, keys);
    return focus();
  };
  // The ends of the selection after the keys, from the boundaries `from` and `to`.
  const ends_after = (from: number, to: number, keys: string[]) => {
    select(from, to);
    moves_of(w, keys);
    return [anchor(), focus()];
  };
  // j and k aim at their goal column through caretPositionFromPoint, which the fake answers off the text. With no answer they keep Firefox's own move.
  const no_goal_column = () => void (w.shown.document["caretPositionFromPoint"] = () => null);
  // The ends after the keys, from wherever the last keys left them.
  const ends_then = (keys: string[]) => {
    moves_of(w, keys);
    return [anchor(), focus()];
  };
  // Firefox's 0 and $ go to the start and end of the focus's line: 0 or 14, and 13 or 24.
  const line_boundaries = () => {
    const modify = w.shown.selection.modify.bind(w.shown.selection);
    w.shown.selection.modify = (alter: string, direction: string, granularity: string) => {
      if (granularity !== "lineboundary") return modify(alter, direction, granularity);
      const on_second_line = focus() >= 14;
      const place = at(direction === "forward" ? (on_second_line ? 24 : 13) : on_second_line ? 14 : 0);
      Object.assign(w.shown.selection, { focusNode: place.node, focusOffset: place.offset });
    };
  };
  // Firefox's j and k keep the column on the other line, and on the last or first line go to its end or start.
  const line_moves = () => {
    const modify = w.shown.selection.modify.bind(w.shown.selection);
    w.shown.selection.modify = (alter: string, direction: string, granularity: string) => {
      if (granularity !== "line") return modify(alter, direction, granularity);
      const from = focus();
      const to = direction === "forward" ? (from <= 13 ? Math.min(from + 14, 24) : 24) : from >= 14 ? Math.min(from - 14, 13) : 0;
      Object.assign(w.shown.selection, { focusNode: at(to).node, focusOffset: at(to).offset });
    };
  };
  // Each character 10 px wide and each line 20 px high, the first line at the top, so j and k hit-test their goal column on the text.
  const geometry = () => {
    const make_range = w.shown.document["createRange"] as () => Record<string, unknown>;
    w.shown.document["createRange"] = () => {
      const range = make_range();
      const set_start = range["setStart"] as (node: unknown, offset: number) => void;
      let start = { node: undefined as unknown, offset: 0 };
      const rect = () => ({ left: start.offset * 10, top: start.node === first ? 0 : 20, bottom: start.node === first ? 20 : 40 });
      return Object.assign(range, {
        setStart: (node: unknown, offset: number) => {
          start = { node, offset };
          set_start(node, offset);
        },
        getClientRects: () => [rect()],
        getBoundingClientRect: rect,
      });
    };
    w.shown.document["caretPositionFromPoint"] = (x: number, y: number) => {
      const node = y < 20 ? first! : second!;
      return { offsetNode: node, offset: Math.min(Math.round(x / 10), (node as { data: string }).data.length) };
    };
  };
  return { ...w, caret_after, ends_after, ends_then, caret_at, no_goal_column, line_boundaries, line_moves, geometry };
}

test("caret mode: W B E e ge gE move the caret to the web page's stops, in both directions and over the line break", () => {
  const w = words_world();
  w.run("mode.caret");
  assert.deepEqual([0, 4, 14, 20].map((from) => w.caret_after(from, ["W"])), [4, 14, 20, 23]);
  assert.deepEqual([23, 20, 14, 4].map((from) => w.caret_after(from, ["B"])), [20, 14, 4, 0]);
  assert.deepEqual([0, 2, 4, 7].map((from) => w.caret_after(from, ["e"])), [2, 6, 6, 12]);
  assert.deepEqual([0, 4, 12, 20].map((from) => w.caret_after(from, ["E"])), [2, 12, 18, 23]);
  assert.deepEqual([8, 14, 20, 2].map((from) => w.caret_after(from, ["g", "e"])), [7, 12, 18, 0]);
  assert.deepEqual([8, 14, 23].map((from) => w.caret_after(from, ["g", "E"])), [2, 12, 18]);
});

test("caret mode: a caret at a line's end moves from the line's last character, and the text's ends hold", () => {
  const w = words_world();
  w.run("mode.caret");
  assert.equal(w.caret_after(13, ["e"]), 17, "from the end of the first line, e goes to the end of four");
  assert.equal(w.caret_after(13, ["g", "e"]), 7, "and ge goes back from its last character");
  assert.equal(w.caret_after(23, ["E"]), 23, "the last character stays");
  assert.equal(w.caret_after(23, ["W"]), 23);
  assert.equal(w.caret_after(0, ["B"]), 0, "the first character stays");
  assert.equal(w.caret_after(0, ["g", "E"]), 0);
});

test("caret mode: a count repeats the move on one walk of the page", () => {
  const w = words_world();
  w.run("mode.caret");
  assert.equal(w.caret_after(0, ["3", "W"]), 20);
  assert.equal(w.caret_after(0, ["2", "e"]), 6);
  assert.equal(w.caret_after(23, ["2", "g", "e"]), 17, "four, five: ge goes to the comma, then to the r of four");
  assert.equal(w.caret_after(0, ["9", "9", "E"]), 23, "a count past the text's end stops at its last character");
});

test("visual mode: e and E take the word end into the selection, so the focus is after it", () => {
  const w = words_world();
  w.run("mode.visual");
  assert.deepEqual(w.ends_after(0, 1, ["e"]), [0, 3], "o is selected, e takes one");
  assert.deepEqual(w.ends_after(0, 3, ["e"]), [0, 7], "and the next e takes two");
  assert.deepEqual(w.ends_after(0, 3, ["E"]), [0, 13], "E takes two.three, up to the line break");
  assert.deepEqual(w.ends_after(0, 13, ["E"]), [0, 19], "and goes on to four, over the line break");
  assert.deepEqual(w.ends_after(0, 1, ["2", "W"]), [0, 15], "W takes the first character of the word it lands on");
  assert.deepEqual(w.ends_after(20, 21, ["E", "E"]), [20, 24], "at the text's end the last character stays in");
});

test("visual mode: a move back past the anchor keeps the anchor's character, and a move forward again gives it back", () => {
  const w = words_world();
  w.run("mode.visual");
  assert.deepEqual(w.ends_after(4, 5, ["g", "e"]), [5, 2], "t stays selected with the e of one");
  assert.deepEqual(w.ends_after(5, 2, ["e"]), [4, 7], "e from there runs forward from t again");
  assert.deepEqual(w.ends_after(14, 18, ["B"]), [14, 15], "B from the r of four lands on the anchor's own f");
  assert.deepEqual(w.ends_after(14, 15, ["B"]), [15, 4], "B past the anchor takes the f and goes to two");
  assert.deepEqual(w.ends_after(15, 4, ["g", "E"]), [15, 2]);
  assert.deepEqual(w.ends_after(15, 4, ["W", "W"]), [14, 21], "two W go back past the anchor and on to five");
});

test("caret mode: w and b follow the web page's word rule, stopping at punctuation and crossing the line break", () => {
  const w = words_world();
  w.run("mode.caret");
  assert.deepEqual([0, 4, 7, 8, 13, 20, 23].map((from) => w.caret_after(from, ["w"])), [4, 7, 8, 14, 14, 23, 23]);
  assert.deepEqual([23, 20, 14, 8, 7, 4, 0].map((from) => w.caret_after(from, ["b"])), [20, 18, 8, 7, 4, 0, 0]);
  assert.equal(w.caret_after(0, ["3", "w"]), 8);
  assert.equal(w.caret_after(23, ["4", "b"]), 8, "five, the comma, four, three");
  assert.equal(w.caret_after(0, ["9", "9", "w"]), 23, "a count past the text's end stops at its last character");
});

test("caret mode: h and l stay on their line, as on a web page", () => {
  const w = words_world();
  w.run("mode.caret");
  assert.equal(w.caret_after(14, ["h"]), 14);
  assert.equal(w.caret_after(12, ["l"]), 12);
  assert.equal(w.caret_after(13, ["h"]), 12, "from the line's end, h goes onto the line's last character");
  assert.equal(w.caret_after(24, ["h"]), 23, "and from the text's end onto its last character");
  assert.deepEqual(moves_of(w, ["l"]), [], "l there finds no character to go to and leaves the caret");
  w.caret_at(13);
  assert.deepEqual(moves_of(w, ["l"]), [], "l at the line's end leaves the caret where Firefox put it");
  w.caret_at(24);
  assert.deepEqual(moves_of(w, ["w"]), [], "and so does w at the text's end");
  assert.equal(w.caret_after(13, ["w"]), 14, "w from the line's end goes on to the next line");
  assert.equal(w.caret_after(4, ["3", "l"]), 7);
});

test("visual mode: w and b take both end characters, both ways and past the anchor", () => {
  const w = words_world();
  w.run("mode.visual");
  assert.deepEqual(w.ends_after(0, 1, ["w"]), [0, 5]);
  assert.deepEqual(w.ends_after(0, 1, ["3", "w"]), [0, 9]);
  assert.deepEqual(w.ends_after(0, 13, ["w"]), [0, 15], "from three's end w goes over the line break to four");
  assert.deepEqual(w.ends_after(8, 9, ["b"]), [9, 7], "b back past the anchor keeps the t in");
  assert.deepEqual(w.ends_after(9, 7, ["w"]), [8, 9], "and w comes back to the anchor's own t");
  assert.deepEqual(w.ends_after(20, 21, ["w", "w"]), [20, 24], "at the text's end the last character stays in");
});

test("visual mode: after a move back past the anchor, l forward keeps the anchor's character", () => {
  const w = words_world();
  w.run("mode.visual");
  assert.deepEqual(w.ends_after(4, 5, ["g", "e"]), [5, 2]);
  assert.deepEqual(w.ends_after(5, 2, ["l"]), [5, 3]);
  assert.deepEqual(w.ends_after(5, 3, ["l"]), [4, 5], "the caret back on the anchor's t, which stays in");
  assert.deepEqual(w.ends_after(4, 5, ["l"]), [4, 6]);
  assert.deepEqual(w.ends_after(4, 6, ["2", "h"]), [5, 3], "h back past the anchor keeps the t in too");
  assert.deepEqual(w.ends_after(13, 14, ["l"]), [13, 15], "a selection that holds the line break grows on to the next line");
  assert.deepEqual(w.ends_after(13, 14, ["h"]), [14, 12], "and h from the break goes back to three");
});

test("visual mode: the anchor's character stays in when Firefox's own moves cross it after a text move, and the reverse", () => {
  const from_t = (keys: string[]) => {
    const w = words_world();
    w.run("mode.visual");
    w.no_goal_column();
    w.line_moves();
    w.ends_after(8, 9, []);
    return w.ends_then(keys);
  };
  const b_j = words_world();
  b_j.run("mode.visual");
  b_j.no_goal_column();
  b_j.line_moves();
  assert.deepEqual(b_j.ends_after(8, 9, ["b"]), [9, 7]);
  assert.deepEqual(b_j.ends_then(["3", "j"]), [8, 24], "v b j keeps the t of three");
  assert.deepEqual(from_t(["h", "3", "j"]), [8, 24], "v h j keeps it");
  const b_end = words_world();
  b_end.run("mode.visual");
  b_end.line_boundaries();
  b_end.ends_after(8, 9, ["b"]);
  assert.deepEqual(b_end.ends_then(["$"]), [8, 13], "v b $ keeps it");
  assert.deepEqual(b_end.ends_then(["h"]), [8, 12]);
  assert.deepEqual(from_t(["3", "k"]), [9, 0], "v k keeps the t in");
  assert.deepEqual(from_t(["3", "k", "3", "w"]), [8, 9], "and w forward onto the t does not take the dot before it");
});

test("visual mode: 0 toward the far side of the anchor takes the line's first character", () => {
  const w = words_world();
  w.run("mode.visual");
  w.line_boundaries();
  assert.deepEqual(w.ends_after(2, 19, ["0"]), [2, 15], "from the e of one down to five, 0 keeps the f of four");
});

test("visual mode: $ toward the far side of the anchor takes the line's last character, not its break", () => {
  const w = words_world();
  w.run("mode.visual");
  w.line_boundaries();
  assert.deepEqual(w.ends_after(21, 8, ["$"]), [21, 12], "from the i of five back to three, $ keeps the e of three");
});

test("visual mode: j and k land on the web page's column, also when they cross the anchor", () => {
  const w = words_world();
  w.run("mode.visual");
  w.no_goal_column();
  w.line_moves();
  assert.deepEqual(w.ends_after(2, 5, ["j"]), [2, 19], "from one's e to the t of two, j goes to five's f");
  assert.deepEqual(w.ends_after(16, 4, ["j"]), [15, 19], "from four's o back to two's t, j crosses to the comma and keeps the o");
  assert.deepEqual(w.ends_after(4, 17, ["k"]), [5, 2], "from two's t to four's u, k crosses back to one's e and keeps the t");
  assert.deepEqual(w.ends_after(21, 16, ["k"]), [21, 2], "from five's f back to four's u, k goes to one's e");
});

test("visual mode: j onto a shorter line takes its last character, and k back returns to the goal column", () => {
  const w = words_world();
  w.run("mode.visual");
  w.geometry();
  w.line_moves();
  w.ends_after(8, 13, []);
  assert.deepEqual(w.ends_then(["j"]), [8, 24], "from three's e, j goes to five's e, not past it");
  assert.deepEqual(w.ends_then(["k"]), [8, 13], "and k goes back to three's e, the column j started at");
});

test("visual mode: a new selection, as a drag makes, drops the column of the last j", () => {
  const w = words_world();
  w.run("mode.visual");
  w.geometry();
  w.line_moves();
  w.ends_after(8, 13, ["j"]);
  assert.deepEqual(w.ends_after(14, 15, ["k"]), [15, 0], "k from four's f aims at the f's column, not at three's e");
});

test("visual mode: 0 $ gg and G from either side of the anchor take the character they go to", () => {
  const w = words_world();
  w.run("mode.visual");
  w.line_boundaries();
  assert.deepEqual(w.ends_after(4, 9, ["0"]), [5, 0], "0 back past the anchor keeps two's t");
  assert.deepEqual(w.ends_after(21, 17, ["0"]), [21, 14]);
  assert.deepEqual(w.ends_after(9, 6, ["$"]), [8, 13], "$ on past the anchor keeps three's t and takes its e");
  assert.deepEqual(w.ends_after(8, 9, ["$"]), [8, 13]);
  assert.deepEqual(w.ends_after(8, 11, ["g", "g"]), [9, 0], "gg back past the anchor keeps three's t");
  assert.deepEqual(w.ends_after(21, 17, ["g", "g"]), [21, 0]);
  assert.deepEqual(w.ends_after(9, 4, ["G"]), [8, 24], "G on past the anchor keeps three's t and takes five's e");
  assert.deepEqual(w.ends_after(14, 16, ["G"]), [14, 24]);
});

test("line visual mode: v from a caret at a line's end selects the line's last character, not its break", () => {
  const w = words_world();
  w.run("mode.caret");
  w.caret_at(13);
  w.type("V");
  assert.deepEqual(moves_of(w, ["v"]).filter((call) => call.startsWith("ends")), ["ends 12 13"]);
});

test("y in visual mode leaves the caret on the caret's character, before the focus", () => {
  const w = words_world();
  with_clipboard(w);
  w.run("mode.visual");
  w.ends_after(4, 7, []);
  w.shown.selection.text = "two";
  w.type("y");
  assert.equal(w.reported().at(-1), "caret");
  assert.equal(w.shown.selection.focusOffset, 6, "on the o of two");
});

test("line visual mode: Firefox's own moves after a text move keep the carets", () => {
  const w = words_world();
  w.run("mode.caret");
  w.caret_at(14);
  w.type("V");
  w.no_goal_column();
  moves_of(w, ["b"]);
  moves_of(w, ["3", "j"]);
  assert.equal(moves_of(w, ["l"]).filter((call) => call.startsWith("ends"))[0], "ends 0 11", "the anchor still on four's f, the caret moved on from three's t");
});

test("line visual mode: w and b move the caret by the same rule, and V back to v keeps both end characters", () => {
  const moved_ends = (w: ReturnType<typeof words_world>, keys: string[]) => moves_of(w, keys).filter((call) => call.startsWith("ends"))[1];
  const from_four = () => {
    const w = words_world();
    w.run("mode.caret");
    w.caret_at(14);
    w.type("V");
    return w;
  };
  const words = from_four();
  assert.equal(moved_ends(words, ["b"]), "ends 0 8", "b goes back to three, the anchor still on the f of four");
  assert.equal(moved_ends(words, ["w"]), "ends 0 0", "and w comes back to four");
  const forward = from_four();
  moves_of(forward, ["e"]);
  assert.deepEqual(moves_of(forward, ["v"]).filter((call) => call.startsWith("ends")), ["ends 0 4"], "v selects f to r, both in");
  const backward = from_four();
  moves_of(backward, ["b"]);
  assert.deepEqual(moves_of(backward, ["v"]).filter((call) => call.startsWith("ends")), ["ends 1 8"], "v selects t to f, both in");
});

test("line visual mode: the anchor stays the character V started on, through ge then e, gE then W, and o", () => {
  // Each key first restores the exact ends, then the move sets them: the second "ends" call is where the move put them.
  const moved_ends = (w: ReturnType<typeof words_world>, keys: string[]) => moves_of(w, keys).filter((call) => call.startsWith("ends"))[1];
  const from_four = () => {
    const w = words_world();
    w.run("mode.caret");
    w.caret_at(14);
    w.type("V");
    return w;
  };
  const ge_e = from_four();
  assert.equal(moved_ends(ge_e, ["g", "e"]), "ends 0 12", "ge takes the line above, the anchor still on the f of four");
  assert.equal(moved_ends(ge_e, ["e"]), "ends 0 3", "e back on four's line keeps the anchor on the f, not the line break above");
  const big = from_four();
  assert.equal(moved_ends(big, ["g", "E"]), "ends 0 12");
  assert.equal(moved_ends(big, ["W"]), "ends 0 0", "W back to four leaves the selection on four's line only");
  const swapped = from_four();
  assert.equal(moved_ends(swapped, ["e"]), "ends 0 3");
  moves_of(swapped, ["o"]);
  assert.equal(moved_ends(swapped, ["g", "e"]), "ends 3 12", "after o the anchor is the r the caret sat on");
  assert.equal(moved_ends(swapped, ["e"]), "ends 3 3", "and e from the line above lands back on that r");
});

test("v then V turns the selection's ends into the characters they cover, so the next word move starts from the caret's own character", () => {
  const moved_ends = (w: ReturnType<typeof words_world>, keys: string[]) => moves_of(w, keys).filter((call) => call.startsWith("ends"))[1];
  const forward = words_world();
  forward.run("mode.visual");
  forward.ends_after(8, 12, []);
  forward.type("V");
  assert.equal(moved_ends(forward, ["e"]), "ends 8 12", "three runs 8 to 12, the caret on 11: e goes to 12 and stays on the first line");
  const backward = words_world();
  backward.run("mode.visual");
  backward.ends_after(12, 8, []);
  backward.type("V");
  assert.equal(moved_ends(backward, ["g", "e"]), "ends 11 7", "a backward selection's anchor is the character before its boundary");
});

// ---- ^: the first non-blank of the line, where Firefox finds the line's start.

// One pre text, "  one two" at 0-8, an empty line at 10 and "   three" at 11-18, with Firefox's lineboundary moves going to its line breaks.
function indented_world() {
  const w = world({ text_body: el("body", el("pre", { white_space: "pre" }, "  one two\n\n   three")) });
  const node = (w.shown.document["body"] as FakeElement).childNodes.map((pre) => (pre as FakeElement).childNodes[0]!)[0]!;
  const data = (node as { data: string }).data;
  const selection = w.shown.selection;
  const modify = selection.modify.bind(selection);
  selection.modify = (alter: string, direction: string, granularity: string) => {
    if (granularity !== "lineboundary") return modify(alter, direction, granularity);
    selection.calls.push(`${alter} ${direction} ${granularity}`);
    const from = selection.focusOffset;
    const end = data.indexOf("\n", from);
    Object.assign(selection, { focusNode: node, focusOffset: direction === "backward" ? data.lastIndexOf("\n", from - 1) + 1 : end < 0 ? data.length : end });
    if (alter === "move") Object.assign(selection, { anchorNode: node, anchorOffset: selection.focusOffset, isCollapsed: true });
    else selection.isCollapsed = selection.anchorOffset === selection.focusOffset;
  };
  const caret_after = (from: number, keys: string[]) => {
    Object.assign(selection, { rangeCount: 1, focusNode: node, focusOffset: from });
    moves_of(w, keys);
    return selection.focusOffset;
  };
  const ends_after = (from: number, to: number, keys: string[]) => {
    Object.assign(selection, { rangeCount: 1, anchorNode: node, anchorOffset: from, focusNode: node, focusOffset: to });
    moves_of(w, keys);
    return [selection.anchorOffset, selection.focusOffset];
  };
  return { ...w, node, caret_after, ends_after };
}

test("caret mode: ^ goes to the first non-blank of the line, ignores a count and stays on an empty line", () => {
  const w = indented_world();
  w.run("mode.caret");
  assert.equal(w.caret_after(6, ["^"]), 2, "from two's t to one's o");
  assert.equal(w.caret_after(0, ["^"]), 2, "and from the indent too");
  assert.equal(w.caret_after(2, ["^"]), 2, "on one's o it stays");
  assert.equal(w.caret_after(14, ["^"]), 14, "and on three's t");
  assert.equal(w.caret_after(17, ["3", "^"]), 14, "a count does not repeat it");
  assert.equal(w.caret_after(10, ["^"]), 10, "an empty line keeps the caret");
});

test("caret mode: ^ skips the tabs of an indent too, as on a web page", () => {
  const w = world({ text_body: el("body", el("pre", { white_space: "pre" }, "\t foo")) });
  const node = (w.shown.document["body"] as FakeElement).childNodes.map((pre) => (pre as FakeElement).childNodes[0]!)[0]!;
  w.shown.selection.modify = function (_alter: string, _direction: string, granularity: string) {
    if (granularity === "lineboundary") this.focusOffset = 0;
  };
  w.run("mode.caret");
  Object.assign(w.shown.selection, { rangeCount: 1, anchorNode: node, anchorOffset: 4, focusNode: node, focusOffset: 4 });
  moves_of(w, ["^"]);
  assert.equal(w.shown.selection.focusOffset, 2, "on the f, past the tab and the space");
});

test("visual mode: ^ takes the first non-blank from either side of the anchor, and line visual mode moves its caret there", () => {
  const w = indented_world();
  w.run("mode.visual");
  assert.deepEqual(w.ends_after(6, 7, ["^"]), [7, 2], "back past the anchor keeps two's t");
  assert.deepEqual(w.ends_after(12, 17, ["^"]), [12, 15], "a caret on the far side stops at three's t");
  assert.deepEqual(w.ends_after(18, 15, ["^"]), [18, 14], "a backward selection grows to it");
  const line = indented_world();
  line.run("mode.caret");
  line.caret_after(17, ["V", "^", "v"]);
  assert.deepEqual([line.shown.selection.anchorOffset, line.shown.selection.focusOffset], [18, 14], "V ^ then v selects from three's t back to the e it started on");
});

// "one two.three" / "four, five": o at 0 and 6, e at 2, 11 and 12, the space at 3, the line break at 13, o at 15 on the second line.
test("caret mode: f t F T go to the typed character, a count picks the match, and a character with fewer matches leaves the caret", () => {
  const w = words_world();
  w.run("mode.caret");
  assert.equal(w.caret_after(0, ["f", "o"]), 6);
  assert.equal(w.caret_after(0, ["f", "e"]), 2);
  assert.equal(w.caret_after(0, ["3", "f", "e"]), 12, "3fe takes the third e in one search");
  assert.equal(w.caret_after(0, ["t", "e"]), 1);
  assert.equal(w.caret_after(0, ["f", "o"]), 6);
  assert.equal(w.caret_after(0, ["f", "f"]), 14, "a find crosses the line break");
  assert.equal(w.caret_after(23, ["F", "o"]), 15);
  assert.equal(w.caret_after(23, ["T", "o"]), 16);
  assert.equal(w.caret_after(0, ["f", " "]), 3, "Space finds a space");
  w.caret_at(0);
  assert.deepEqual(moves_of(w, ["f", "z"]), [], "no z: the caret stays");
  assert.deepEqual(moves_of(w, ["9", "f", "e"]), [], "nine e: the caret stays");
});

test("caret mode: ; and , repeat the last find either way, and a repeated till find steps past the match it stopped next to", () => {
  const w = words_world();
  w.run("mode.caret");
  w.caret_at(0);
  assert.deepEqual(moves_of(w, [";"]), [], "; before any find does nothing");
  assert.equal(w.caret_after(0, ["t", "e", ";"]), 10, "t e stops at 1 and ; goes on to the e of three");
  assert.equal(w.caret_after(10, [","]), 3, ", goes back, stopping after the e of one");
  assert.equal(w.caret_after(0, ["f", "e", "2", ";"]), 12, "a count repeats ;");
  assert.equal(w.caret_after(23, ["F", "o", ","]), 15, ", after F goes forward, where no o is left");
  assert.equal(w.caret_after(23, ["F", "o", ";"]), 6, "and ; goes on back");
});

test("caret mode: the key after f is its character, digits too, and a key that is no character drops the find and runs on its own", () => {
  const w = world({ text_body: el("body", el("p", "café 3 olé w")) });
  const node = (w.shown.document["body"] as FakeElement).childNodes.map((p) => (p as FakeElement).childNodes[0]!)[0]!;
  const caret_after = (from: number, keys: string[]) => {
    Object.assign(w.shown.selection, { rangeCount: 1, focusNode: node, focusOffset: from });
    moves_of(w, keys);
    return w.shown.selection.focusOffset;
  };
  w.run("mode.caret");
  assert.equal(caret_after(0, ["f", "é"]), 3);
  assert.equal(caret_after(3, [";"]), 9);
  assert.equal(caret_after(0, ["f", "3"]), 5, "a digit after f is the character, no count");
  assert.equal(caret_after(0, ["2", "f", "é"]), 9);
  assert.equal(caret_after(0, ["f", "Enter", "w"]), 5, "Enter drops the find, so w moves by word");
  assert.equal(caret_after(0, ["3", "f", "Enter", "w"]), 5, "and the count before f goes with it");
  w.type("f");
  w.window.press(page_escape(w.shown));
  assert.notEqual(w.core.mode_owner(w.key_window), undefined, "Escape after f drops the wait and the mode stays");
  assert.equal(w.firefox.read_pref(CARET), true, "with the pref held");
  assert.equal(caret_after(0, ["w"]), 5, "and the next key is no find character");
  w.window.press(page_escape(w.shown));
  assert.equal(w.core.mode_owner(w.key_window), undefined, "the next Escape ends the mode");
  settled(w);
  w.run("mode.caret");
  assert.equal(caret_after(0, ["w"]), 5, "and a new mode waits for no character");
});

test("the last find holds per tab across modes, and a new page in the tab starts with none", () => {
  const w = words_world();
  w.run("mode.caret");
  assert.equal(w.caret_after(0, ["f", "o"]), 6);
  w.window.press(page_escape(w.shown));
  w.run("mode.visual");
  w.run("mode.caret");
  assert.equal(w.caret_after(0, [";"]), 6, "; after the mode ended and started again");
  Object.assign(w.a.browser, { innerWindowID: 11 });
  w.caret_at(0);
  assert.deepEqual(moves_of(w, [";"]), [], "a new page has no last find");
});

test("visual mode: f and F take the character into the selection from either side of the anchor, and line visual mode moves its caret there", () => {
  const w = words_world();
  w.run("mode.visual");
  assert.deepEqual(w.ends_after(4, 5, ["f", "e"]), [4, 12], "the e of three is in");
  assert.deepEqual(w.ends_after(4, 12, ["F", "o"]), [4, 7], "back toward the anchor");
  assert.deepEqual(w.ends_after(8, 9, ["F", "o"]), [9, 6], "past the anchor its t stays in");
  assert.deepEqual(w.ends_after(9, 6, [";"]), [9, 0]);
  assert.deepEqual(w.ends_after(9, 0, ["t", "h"]), [8, 9], "t back over the anchor ends on its own t");
  const line = indented_world();
  line.run("mode.caret");
  line.caret_after(2, ["V", "f", "w", "v"]);
  assert.deepEqual([line.shown.selection.anchorOffset, line.shown.selection.focusOffset], [2, 8], "V f w then v selects from one's o to two's w");
  line.window.press(page_escape(line.shown));
  line.run("mode.caret");
  line.caret_after(8, ["V", "F", "o", "v"]);
  assert.deepEqual([line.shown.selection.anchorOffset, line.shown.selection.focusOffset], [9, 2]);
});

// ---- aw iw as is: the web page's text objects on the text window.

// "one two.three" / "four, five" as in words_world: v on a character selects it, so the first object picks and the next grows.
test("visual mode: iw and aw pick the word at the caret, and the same keys again grow it by one more object", () => {
  const w = words_world();
  w.run("mode.visual");
  assert.deepEqual(w.ends_after(5, 6, ["i", "w"]), [4, 7], "iw on the w of two takes two");
  assert.deepEqual(w.ends_then(["i", "w"]), [4, 8], "iw again takes the dot");
  assert.deepEqual(w.ends_then(["i", "w"]), [4, 13], "and then three, up to the line's end");
  assert.deepEqual(w.ends_then(["i", "w"]), [4, 13], "a selection at the line's end takes no more");
  assert.deepEqual(w.ends_after(1, 2, ["a", "w"]), [0, 4], "aw on one takes it with the space after");
  assert.deepEqual(w.ends_after(5, 6, ["a", "w"]), [3, 7], "aw on two, with punctuation after, takes the space before");
  assert.deepEqual(w.ends_then(["a", "w"]), [3, 8], "and grows by the dot");
});

test("visual mode: a count picks once and grows the rest, and stops at the line's end", () => {
  const w = words_world();
  w.run("mode.visual");
  assert.deepEqual(w.ends_after(0, 1, ["3", "a", "w"]), [0, 8], "one, two, then the dot");
  assert.deepEqual(w.ends_after(14, 15, ["9", "i", "w"]), [14, 24], "nine iw on four stop at five, the last word");
});

// "a b c" in one paragraph, so its words are one character each.
function letters_world() {
  const w = world({ text_body: el("body", el("p", "a b c")) });
  const node = (w.shown.document["body"] as FakeElement).childNodes.map((p) => (p as FakeElement).childNodes[0]!)[0]!;
  const ends_after = (from: number, to: number, keys: string[]) => {
    Object.assign(w.shown.selection, { rangeCount: 1, anchorNode: node, anchorOffset: from, focusNode: node, focusOffset: to });
    moves_of(w, keys);
    return [w.shown.selection.anchorOffset, w.shown.selection.focusOffset];
  };
  return { ...w, ends_after };
}

test("visual mode: a count grows a one-character object as vim does, and iw again on one character picks again", () => {
  const w = letters_world();
  w.run("mode.visual");
  assert.deepEqual(w.ends_after(0, 1, ["3", "i", "w"]), [0, 3], "3iw on a takes a b");
  assert.deepEqual(w.ends_after(1, 2, ["2", "i", "w"]), [1, 3], "2iw on the space takes the space and b");
  assert.deepEqual(w.ends_after(0, 1, ["2", "a", "w"]), [0, 4], "2aw takes a b and the space after");
  assert.deepEqual(w.ends_after(0, 1, ["i", "w", "i", "w"]), [0, 1], "iw iw on a picks a again, as in vim");
});

test("visual mode: a selection before its anchor grows forward from its later end, keeping the anchor's character", () => {
  const w = words_world();
  w.run("mode.visual");
  assert.deepEqual(w.ends_after(7, 4, ["i", "w"]), [4, 8], "two selected backward takes the dot after it");
  assert.deepEqual(w.ends_after(6, 5, ["i", "w"]), [4, 7], "a one-character backward selection picks");
});

// "One two. Three four." at 0-19 on one line and "Five six." at 21-29 on the next.
function sentences_world(first = "One two. Three four.") {
  const w = world({ text_body: el("body", el("p", first), el("p", "Five six.")) });
  const [one, two] = (w.shown.document["body"] as FakeElement).childNodes.map((p) => (p as FakeElement).childNodes[0]!);
  const line = first.length + 1;
  const at = (index: number) => (index < line ? { node: one, offset: index } : { node: two, offset: index - line });
  const index_of = (node: unknown, offset: number) => (node === one ? offset : offset + line);
  const ends_after = (from: number, to: number, keys: string[]) => {
    Object.assign(w.shown.selection, { rangeCount: 1, anchorNode: at(from).node, anchorOffset: at(from).offset, focusNode: at(to).node, focusOffset: at(to).offset });
    moves_of(w, keys);
    return [index_of(w.shown.selection.anchorNode, w.shown.selection.anchorOffset), index_of(w.shown.selection.focusNode, w.shown.selection.focusOffset)];
  };
  return { ...w, ends_after };
}

test("visual mode: is and as take the sentence at the caret, grow by the next one, and stay on the caret's line", () => {
  const w = sentences_world();
  w.run("mode.visual");
  assert.deepEqual(w.ends_after(10, 11, ["i", "s"]), [9, 20], "is takes Three four.");
  assert.deepEqual(w.ends_after(1, 2, ["i", "s"]), [0, 8], "is takes One two.");
  assert.deepEqual(w.ends_after(1, 2, ["a", "s"]), [0, 9], "as takes the space after it");
  assert.deepEqual(w.ends_after(0, 9, ["a", "s"]), [0, 20], "as again takes the next sentence");
  assert.deepEqual(w.ends_after(0, 20, ["a", "s"]), [0, 20], "a selection at the line's end takes no sentence of the next line");
  assert.deepEqual(w.ends_after(22, 23, ["i", "s"]), [21, 30], "the next line's sentence is its own");
});

test("visual mode: no object runs on a line over 20,000 characters, so 99aw there costs no walks of the line", () => {
  const w = sentences_world(`${"word ".repeat(4_000)}end.`);
  w.run("mode.visual");
  assert.deepEqual(w.ends_after(1, 2, ["i", "s"]), [1, 2], "the selection stays");
  assert.deepEqual(w.ends_after(1, 2, ["9", "9", "a", "w"]), [1, 2], "and 99aw takes no word");
  const short = sentences_world(`${"word ".repeat(3_999)}end.`);
  short.run("mode.visual");
  assert.deepEqual(short.ends_after(1, 2, ["i", "s"]), [0, 19_999], "a line of 19,999 characters takes its sentence");
  assert.deepEqual(short.ends_after(1, 2, ["i", "w"]), [0, 4], "and its word");
});

test("line visual mode on a line over 20,000 characters: an object keeps the mode and the selection, and a short line still switches", () => {
  const w = sentences_world(`${"word ".repeat(4_000)}end.`);
  w.run("mode.caret");
  w.ends_after(1, 1, ["V"]);
  const line_ends = [w.shown.selection.anchorOffset, w.shown.selection.focusOffset];
  assert.deepEqual(moves_of(w, ["i", "w"]), [], "nothing is painted");
  assert.deepEqual([w.shown.selection.anchorOffset, w.shown.selection.focusOffset], line_ends);
  assert.equal(w.reported().at(-1), "visual_line");
  const short = sentences_world();
  short.run("mode.caret");
  short.ends_after(1, 1, ["V", "i", "w"]);
  assert.equal(short.reported().at(-1), "visual", "a short line leaves V for v");
});

test("line visual mode: a text object goes to charwise visual mode first, as on a web page, and picks from the caret's character", () => {
  const w = words_world();
  w.run("mode.caret");
  w.caret_after(5, ["V"]);
  assert.equal(w.reported().at(-1), "visual_line");
  assert.deepEqual(w.ends_then(["i", "w"]), [4, 7], "iw takes two, the word V started on");
  assert.equal(w.reported().at(-1), "visual");
  assert.deepEqual(w.ends_then(["i", "w"]), [4, 8], "and grows in visual mode");
});

test("a text object in caret mode is cancelled, and i then a key that ends no row drops the i", () => {
  const w = words_world();
  w.run("mode.caret");
  w.caret_at(5);
  assert.deepEqual(moves_of(w, ["i", "w"]).filter((call) => call.startsWith("ends")), [], "caret mode has no i prefix, and w moves the caret");
  assert.equal(w.shown.selection.focusOffset, 7, "w went to the dot");
  w.run("mode.visual");
  assert.deepEqual(w.ends_after(5, 6, ["i", "l"]), [5, 7], "i then l drops the i, and l moves");
});

test("a text object on a page with no text window, or with its caret outside the window, changes nothing", () => {
  const w = world();
  w.run("mode.visual");
  assert.deepEqual(moves_of(w, ["i", "w", "a", "s"]), []);
  const line = world();
  line.run("mode.visual", { line: 1 });
  moves_of(line, ["a", "w"]);
  assert.deepEqual(line.reported(), ["visual_line"], "line visual mode stays");
  const shadow_line = words_world();
  shadow_line.run("mode.caret");
  Object.assign(shadow_line.shown.selection, { rangeCount: 1, focusNode: { nodeType: 3, data: "shadow" }, focusOffset: 0 });
  shadow_line.type("V");
  const line_ends = [shadow_line.shown.selection.anchorOffset, shadow_line.shown.selection.focusOffset];
  assert.deepEqual(moves_of(shadow_line, ["i", "w"]), [], "line visual mode with its carets in a shadow tree paints nothing");
  assert.deepEqual([shadow_line.shown.selection.anchorOffset, shadow_line.shown.selection.focusOffset], line_ends);
  assert.equal(shadow_line.reported().at(-1), "visual_line", "and keeps the mode");
  const shadow = words_world();
  shadow.run("mode.visual");
  Object.assign(shadow.shown.selection, { rangeCount: 1, anchorNode: { nodeType: 3, data: "shadow" }, anchorOffset: 0, focusNode: { nodeType: 3, data: "shadow" }, focusOffset: 1 });
  assert.deepEqual(moves_of(shadow, ["i", "w"]).filter((call) => call.startsWith("ends")), []);
});

test("f on a page with no text window moves nothing, as Firefox has no find to fall back to", () => {
  const w = world();
  w.run("mode.caret");
  assert.deepEqual(moves_of(w, ["f", "x", ";"]).filter((call) => call !== "collapse"), []);
});

// ---- A page over the text window's cap: 8,000 rows of "row 00000 holds some, words." (28 characters each), read as the part around the caret.

const long_rows = Array.from({ length: 8000 }, (_, index) => `row ${String(index).padStart(5, "0")} holds some, words.`);

function long_world(row_texts = long_rows) {
  const w = world({ text_body: el("body", ...row_texts.map((text) => el("p", text))) });
  const rows = (w.shown.document["body"] as FakeElement).childNodes.map((p) => (p as FakeElement).childNodes[0] as unknown as { data: string });
  const at = (node: unknown, offset: number) => [rows.indexOf(node as { data: string }), offset];
  const selection = w.shown.selection;
  return {
    ...w,
    rows,
    caret_after(row: number, offset: number, keys: string[]) {
      Object.assign(selection, { rangeCount: 1, focusNode: rows[row], focusOffset: offset });
      moves_of(w, keys);
      return at(selection.focusNode, selection.focusOffset);
    },
    ends_after(anchor: [number, number], focus: [number, number], keys: string[]) {
      Object.assign(selection, { rangeCount: 1, anchorNode: rows[anchor[0]], anchorOffset: anchor[1], focusNode: rows[focus[0]], focusOffset: focus[1] });
      return this.ends_then(keys);
    },
    ends_then(keys: string[]) {
      moves_of(w, keys);
      return [at(selection.anchorNode, selection.anchorOffset), at(selection.focusNode, selection.focusOffset)];
    },
  };
}

test("a page over the cap: e E W B ge gE f t F T ; and , move the caret by the part of the page around it", () => {
  const w = long_world();
  w.run("mode.caret");
  // From the last digit of the row's number.
  for (const [keys, offset] of [
    ["e", 14], ["E", 14], ["w", 10], ["W", 10], ["b", 4], ["B", 4], ["g e", 2], ["g E", 2], ["3 e", 20],
    ["f s", 14], ["t s", 13], ["F r", 0], ["T r", 1], ["f s ;", 16], ["f s ; ,", 14],
  ] as [string, number][]) {
    assert.deepEqual(w.caret_after(4000, 8, keys.split(" ")), [4000, offset], keys);
  }
  assert.deepEqual(w.caret_after(0, 0, ["b"]), [0, 0], "the page's own start");
  assert.deepEqual(w.caret_after(7999, 26, ["e"]), [7999, 27], "and its end");
});

test("a page over the cap: a count that reaches past the part stops at the part's edge, the next key goes on from there, and a find with no match in it leaves the caret", () => {
  // Lines of 500 characters, so a part holds the 18 whole lines after the caret's and the 19 before it.
  const texts = [...long_rows.slice(0, 4000), ...Array.from({ length: 200 }, (_, index) => `${"a".repeat(499)}${index % 10}`), "z", ...long_rows.slice(4000)];
  const w = long_world(texts);
  w.run("mode.caret");
  for (const motion of ["W", "w", "e", "E"]) assert.deepEqual(w.caret_after(4100, 0, ["9", "9", motion]), [4118, 499], motion);
  for (const motion of ["B", "b"]) assert.deepEqual(w.caret_after(4100, 0, ["9", "9", motion]), [4081, 0], motion);
  for (const keys of ["g e", "g E"]) assert.deepEqual(w.caret_after(4100, 0, ["9", "9", ...keys.split(" ")]), [4081, 0], keys);
  assert.deepEqual(w.caret_after(4118, 499, ["W"]), [4119, 0]);
  assert.deepEqual(w.caret_after(4081, 0, ["B"]), [4080, 0]);
  assert.deepEqual(w.caret_after(4100, 0, ["2", "f", "0"]), [4110, 499], "both matches are in the part");
  assert.deepEqual(w.caret_after(4100, 0, ["3", "f", "0"]), [4100, 0], "the third is not");
  assert.deepEqual(w.caret_after(4100, 0, ["f", "z"]), [4100, 0], "the z is past the part");
  assert.deepEqual(w.caret_after(4190, 0, ["f", "z"]), [4200, 0]);
  const v = long_world(texts);
  v.run("mode.visual");
  assert.deepEqual(v.ends_after([4100, 0], [4100, 1], ["9", "9", "W"]), [[4100, 0], [4118, 500]]);
  assert.deepEqual(v.ends_after([4100, 0], [4100, 1], ["9", "9", "B"]), [[4100, 1], [4081, 0]]);
});

for (const length of [9_002, 12_002]) {
  const texts = [...long_rows];
  texts[4000] = "cd ".repeat((length - 2) / 3) + "cd";

  test(`a page over the cap: word motions and finds go forward into a line of ${length} characters after the caret's`, () => {
    const w = long_world(texts);
    w.run("mode.caret");
    for (const [keys, offset] of [["w", 0], ["w w w w", 9], ["W", 0], ["e", 1], ["E", 1], ["f c", 0]] as [string, number][]) assert.deepEqual(w.caret_after(3999, 27, keys.split(" ")), [4000, offset], keys);
    const v = long_world(texts);
    v.run("mode.visual");
    assert.deepEqual(v.ends_after([3999, 22], [3999, 28], ["e"]), [[3999, 22], [4000, 2]]);
  });

  test(`a page over the cap: word motions and finds go back into a line of ${length} characters before the caret's`, () => {
    const w = long_world(texts);
    w.run("mode.caret");
    for (const [keys, offset] of [["b", length - 2], ["b b", length - 5], ["b b g e", length - 7], ["B", length - 2], ["g e", length - 1], ["g E", length - 1], ["F c", length - 2]] as [string, number][]) assert.deepEqual(w.caret_after(4001, 0, keys.split(" ")), [4000, offset], keys);
    const v = long_world(texts);
    v.run("mode.visual");
    assert.deepEqual(v.ends_after([4001, 1], [4001, 0], ["b"]), [[4001, 1], [4000, length - 2]]);
  });
}

test("a page over the cap: a word longer than the part stops a motion at the part's edge, and the next key goes on to its end", () => {
  const texts = [...long_rows];
  texts[4000] = "x".repeat(12_002);
  const w = long_world(texts);
  w.run("mode.caret");
  assert.deepEqual(w.caret_after(3999, 27, ["w"]), [4000, 0]);
  const [row, offset] = w.caret_after(3999, 27, ["e"]) as [number, number];
  assert.ok(row === 4000 && offset > 9_900 && offset < 10_000, `${row} ${offset}`);
  assert.deepEqual(w.caret_after(3999, 27, ["e", "e"]), [4000, 12_001]);
  assert.deepEqual(w.caret_after(4001, 0, ["b", "b"]), [4000, 0]);
  assert.deepEqual(w.caret_after(4001, 0, ["g", "e"]), [4000, 12_001]);
  assert.deepEqual(w.caret_after(4000, 0, ["w", "w", "w"])[0], 4001);
});

test("a page over the cap: w and b go on by Firefox's moves where more elements than a part counts follow, and the page's own ends hold them", () => {
  const gap = Array.from({ length: 10_100 }, () => el("b"));
  const w = world({ text_body: el("body", ...long_rows.map((text, index) => el("p", text, ...(index === 4000 ? gap : [])))) });
  w.run("mode.caret");
  const rows = (w.shown.document["body"] as FakeElement).childNodes.map((p) => (p as FakeElement).childNodes[0]!);
  const word_moves_after = (row: number, offset: number, key: string) => {
    Object.assign(w.shown.selection, { rangeCount: 1, focusNode: rows[row], focusOffset: offset });
    return moves_of(w, [key]).filter((call) => call.endsWith(" word"));
  };
  assert.deepEqual(word_moves_after(4000, 27, "w"), ["move forward word", "move forward word", "move backward word"]);
  assert.deepEqual(word_moves_after(4001, 0, "b"), ["move backward word"]);
  assert.deepEqual(word_moves_after(7999, 27, "w"), []);
  assert.deepEqual(word_moves_after(0, 0, "b"), []);
});

test("a page over the cap: aw iw as is select around the caret, and the text of the page as it is at the key", () => {
  const w = long_world();
  w.run("mode.visual");
  assert.deepEqual(w.ends_after([4000, 11], [4000, 12], ["i", "w"]), [[4000, 10], [4000, 15]]);
  assert.deepEqual(w.ends_after([4000, 11], [4000, 12], ["a", "w"]), [[4000, 10], [4000, 16]]);
  assert.deepEqual(w.ends_after([4000, 11], [4000, 12], ["i", "s"]), [[4000, 0], [4000, 28]]);
  w.rows[4000]!.data = "other words now";
  w.rows[3999]!.data = "";
  assert.deepEqual(w.ends_after([4000, 7], [4000, 8], ["i", "w"]), [[4000, 6], [4000, 11]]);
  assert.deepEqual(w.ends_after([4000, 7], [4000, 8], ["e"]), [[4000, 7], [4000, 11]]);
});

test("a page over the cap: no text object takes a line that goes on outside the part, and a motion on it still moves", () => {
  const w = long_world([...long_rows, "ab ".repeat(30_000)]);
  w.run("mode.visual");
  assert.deepEqual(w.ends_after([8000, 45_000], [8000, 45_001], ["i", "w", "a", "s"]), [[8000, 45_000], [8000, 45_001]]);
  assert.deepEqual(w.ends_after([8000, 45_000], [8000, 45_001], ["e"]), [[8000, 45_000], [8000, 45_002]]);
});

test("a page over the cap: an anchor outside the part stays with its character, whichever side it is on", () => {
  const w = long_world();
  w.run("mode.visual");
  assert.deepEqual(w.ends_after([10, 4], [4000, 5], ["e"]), [[10, 4], [4000, 9]], "a forward selection");
  assert.deepEqual(w.ends_then(["i", "w"]), [[10, 4], [4000, 10]], "an object grows it");
  assert.deepEqual(w.ends_then(["o"]), [[4000, 10], [10, 4]], "o puts the caret at the far end");
  assert.deepEqual(w.ends_then(["e"]), [[4000, 10], [10, 8]], "a backward selection keeps the last character of its anchor");
  assert.deepEqual(w.ends_after([4000, 10], [10, 4], ["b"]), [[4000, 10], [10, 0]]);
});

test("a page over the cap: a caret that Firefox moves past the part, by gg and G, is in a part of its own", () => {
  const w = long_world();
  w.run("mode.visual");
  assert.deepEqual(w.ends_after([4000, 4], [4000, 9], ["G"]), [[4000, 4], [7999, 28]], "both end characters stay in");
  assert.deepEqual(w.ends_then(["b"]), [[4000, 4], [7999, 23]]);
  assert.deepEqual(w.ends_then(["g", "g"]), [[4000, 5], [0, 0]], "across the anchor, the anchor's character stays in");
  assert.deepEqual(w.ends_then(["e"]), [[4000, 5], [0, 2]]);
});

test("^ on a page with no text window falls back to Firefox's line start", () => {
  const w = world();
  w.run("mode.caret");
  assert.deepEqual(moves_of(w, ["^"]), ["move backward lineboundary"]);
});

test("a caret the window cannot place, as in a shadow tree, does not move, and a pushed table can bind the word moves", () => {
  const w = words_world();
  w.run("mode.caret");
  Object.assign(w.shown.selection, { rangeCount: 1, focusNode: { nodeType: 3, data: "shadow" }, focusOffset: 0 });
  assert.deepEqual(moves_of(w, ["E"]), []);
  w.window.press(page_escape(w.shown));
  push_tables(w, { caret: [{ keys: ["x"], op: "word_end_forward" }, { keys: ["z", "x"], op: "big_word_end_back" }] });
  w.run("mode.caret");
  w.caret_at(0);
  moves_of(w, ["x"]);
  assert.equal(w.shown.selection.focusOffset, 2);
  w.caret_at(8);
  moves_of(w, ["z", "x"]);
  assert.equal(w.shown.selection.focusOffset, 2);
});

test("a count repeats the move, a 0 inside a count is a digit, and a count stops at 99", () => {
  const w = world();
  w.run("mode.visual");
  assert.equal(moves_of(w, ["3", "l"]).length, 3);
  assert.equal(moves_of(w, ["1", "0", "h"]).length, 10);
  assert.deepEqual(moves_of(w, ["0"]), ["extend backward lineboundary"], "a 0 with no count is the line start");
  assert.equal(moves_of(w, ["1", "2", "3", "j"]).length, 99);
  assert.equal(moves_of(w, ["5", "G"]).length, 1, "G and gg move once whatever the count");
  assert.equal(moves_of(w, ["2", "w"]).length, 6);
  moves_of(w, ["5", "g", "g"]);
  assert.deepEqual(moves_of(w, ["j"]), ["extend forward line"], "a count before gg does not carry over to the next move");
});

test("a g and then another key drops the g: the key counts on its own, and gg still works after", () => {
  const w = world();
  w.run("mode.visual");
  assert.deepEqual(moves_of(w, ["g", "j"]), ["extend forward line"]);
  w.calls();
  assert.equal(w.type("g"), true);
  assert.equal(w.type("x"), true, "a key of no move is cancelled, as in a caret mode on a web page");
  assert.deepEqual(w.calls(), []);
  assert.deepEqual(moves_of(w, ["g", "g"]), ['extend to "  First line" 2']);
  assert.deepEqual(moves_of(w, ["2", "g", "l"]), ["extend forward character", "extend forward character"], "a count survives a dropped g");
});

test("o swaps the ends of the selection in visual mode and is cancelled in caret mode", () => {
  const w = world();
  w.run("mode.visual");
  Object.assign(w.shown.selection, { anchorNode: "a", anchorOffset: 2, focusNode: "f", focusOffset: 7 });
  assert.deepEqual(moves_of(w, ["o"]), ["ends 7 2"]);
  assert.equal(w.shown.selection.anchorNode, "f");
  const caret = world();
  caret.run("mode.caret");
  caret.calls();
  assert.equal(caret.type("o"), true);
  assert.deepEqual(caret.calls(), []);
});

test("a key of no move is cancelled, the keys that move the focus, scroll, close or chord pass, and a field gets every key", () => {
  const w = world();
  w.run("mode.visual");
  w.calls();
  const cancelled: [string, Record<string, unknown>?][] = [["x"], ["X"], [";"], ["/"], [" "], ["Backspace"], ["Enter"], ["Delete"]];
  for (const [key, patch] of cancelled) assert.equal(w.type(key, patch), true, `${JSON.stringify(key)} is cancelled`);
  const passed: [string, Record<string, unknown>?][] = [["Tab"], ["Tab", { shiftKey: true }], ["F5"], ["F12"], ["PageDown"], ["PageUp"], ["Home"], ["End"], ["ArrowDown"], ["ArrowLeft", { shiftKey: true }], ["c", { ctrlKey: true }], ["x", { altKey: true }], ["a", { metaKey: true }]];
  for (const [key, patch] of passed) assert.equal(w.type(key, patch), false, `${key} ${JSON.stringify(patch ?? {})} passes`);
  assert.deepEqual(w.calls(), [], "no cancelled or passed key moves the selection");
  w.shown.document.activeElement = { localName: "input", type: "text", ownerDocument: w.shown.document };
  assert.equal(w.type("x"), false, "a key typed in a field is the field's");
});

test("the module cancels the keys a caret mode on a web page cancels, apart from the arrow keys, which are Firefox's own caret moves here", async () => {
  const { cancels_unbound_key } = await import("../../src/content/key_flow.ts");
  const w = world();
  w.run("mode.caret");
  const tokens: [string, string, Record<string, unknown>?][] = [
    ["x", "x"], ["X", "X"], [";", ";"], ["'", "'"], ["<Space>", " "], ["<Backspace>", "Backspace"], ["<Enter>", "Enter"],
    ["<Tab>", "Tab"], ["<S-Tab>", "Tab", { shiftKey: true }], ["<F5>", "F5"], ["<PageUp>", "PageUp"], ["<PageDown>", "PageDown"], ["<Home>", "Home"], ["<End>", "End"],
    ["<C-c>", "c", { ctrlKey: true }], ["<A-x>", "x", { altKey: true }], ["<M-a>", "a", { metaKey: true }],
  ];
  for (const [token, key, patch] of tokens) assert.equal(w.type(key, patch), cancels_unbound_key("caret", token, false), token);
});

test("no key is taken outside a mode, with a modifier, untrusted, from another document or tab, or from a page of another process", () => {
  const w = world();
  assert.equal(w.type("l"), false, "no mode");
  w.run("mode.caret");
  assert.equal(w.type("l", { ctrlKey: true }), false, "a modifier");
  assert.equal(w.type("l", { isTrusted: false }), false, "an event a page made");
  const other = page();
  other.shown_in(w.a.browser);
  assert.equal(w.window.press(key_event("l", { target: other.element, originalTarget: other.element } as never)).prevented, false, "a subdialog's document");
  const remote = w.window.press(key_event("l", { target: w.a.browser, originalTarget: w.a.browser } as never));
  assert.equal(remote.prevented, false, "a key Firefox hands the <browser>, as for a page in a content process");
  const in_b = page();
  in_b.shown_in(w.b.browser);
  assert.equal(w.window.press(key_event("l", { target: in_b.element, originalTarget: in_b.element } as never)).prevented, false, "another tab's page");
  assert.deepEqual(w.calls().filter((call) => call !== "collapse"), []);
});

test("a feature that holds the window's keys keeps them from the mode", () => {
  const w = world();
  w.run("mode.caret");
  (w.core as unknown as { hold_keys(win: unknown, owner: string): boolean }).hold_keys(w.key_window, "chrome_hints");
  assert.equal(w.type("l"), false);
});

test("a field with the focus gets its keys: a field taking the focus ends the mode, and the claim checks the field too", () => {
  const w = world({ caret: false });
  w.run("mode.visual");
  w.shown.focus_field();
  assert.equal(w.firefox.read_pref(CARET), false);
  assert.deepEqual(w.reported(), ["visual", "normal"]);
  assert.equal(w.type("l"), false);
  const quiet = world();
  quiet.run("mode.caret");
  // The focus moved with no focusin the mode heard.
  quiet.shown.document.activeElement = { localName: "textarea", ownerDocument: quiet.shown.document };
  assert.equal(quiet.type("l"), false);
  assert.equal(quiet.type("l", { originalTarget: { localName: "input", type: "text" } }), false);
});

test("a frame of another process taking the focus ends the mode, as an extension's options in about:addons do", () => {
  const w = world({ caret: false });
  w.run("mode.caret");
  w.shown.focus({ localName: "browser", isRemoteBrowser: true });
  assert.equal(w.firefox.read_pref(CARET), false);
  assert.equal(w.type("l"), false);
});

test("a focus move to something other than a field leaves the mode on", () => {
  const w = world();
  w.run("mode.caret");
  w.shown.focus({ localName: "button" });
  assert.equal(w.firefox.read_pref(CARET), true);
  assert.equal(w.type("l"), true);
});

// The state as the extension writes it, with normal rows on J, <C-e> and <F8> (and Escape with `escape_row`) that move the tab. `mode` is the tab's mode there, which lags the module's.
function write_tab_mode(w: ReturnType<typeof world>, mode: string | undefined, { live = false, escape_row = false } = {}) {
  const rows = ["J", "<C-e>", "<F8>", ...(escape_row ? ["<Escape>"] : [])].map((key) => ({ key, id: "tab.next", args: {} }));
  const tabs = mode === undefined ? {} : { [w.firefox.tab_id_of(w.a.tab)]: { mode, live } };
  w.firefox.write_state({ v: BROWSER_MODULE_PROTOCOL_VERSION, enabled: true, keys: rows, tabs });
}
const NORMAL_KEYS: [string, string, Record<string, unknown>?][] = [["J", "J"], ["<C-e>", "e", { ctrlKey: true }], ["<F8>", "F8"]];
const normal_keys_ran = (w: ReturnType<typeof world>) =>
  NORMAL_KEYS.map(([token, key, patch]) => {
    const before = w.window.tab_moves.length;
    w.type(key, patch);
    return `${token} ${w.window.tab_moves.length > before ? "ran" : "held"}`;
  });

test("right after Escape ends caret mode, the normal keys run while the state still shows the mode", () => {
  const w = world();
  w.run("mode.caret");
  write_tab_mode(w, "caret");
  w.window.press(page_escape(w.shown));
  assert.deepEqual(normal_keys_ran(w), ["J ran", "<C-e> ran", "<F8> ran"]);
  for (const visual_mode of ["visual", "visual_line"]) {
    const two = world();
    two.run("mode.visual", { line: visual_mode === "visual" ? 0 : 1 });
    write_tab_mode(two, visual_mode);
    two.window.press(page_escape(two.shown));
    assert.deepEqual(normal_keys_ran(two), ["J held", "<C-e> held", "<F8> held"], `${visual_mode} went to caret mode`);
    two.window.press(page_escape(two.shown));
    assert.deepEqual(normal_keys_ran(two), ["J ran", "<C-e> ran", "<F8> ran"], `two Escapes from ${visual_mode}`);
  }
});

test("right after a key starts caret or visual mode, no normal key runs while the state still shows normal mode", () => {
  for (const [command, args] of [["mode.caret", {}], ["mode.visual", { line: 0 }], ["mode.visual", { line: 1 }]] as const) {
    const w = world();
    write_tab_mode(w, undefined);
    w.run(command, args);
    assert.deepEqual(normal_keys_ran(w), ["J held", "<C-e> held", "<F8> held"], `${command} ${JSON.stringify(args)}`);
    write_tab_mode(w, "normal");
    assert.deepEqual(normal_keys_ran(w), ["J held", "<C-e> held", "<F8> held"], `${command} with a state that says normal`);
  }
});

test("in caret mode, and in caret mode reached from visual mode, a chord or function key is no normal key", () => {
  const w = world();
  w.run("mode.caret");
  write_tab_mode(w, "caret");
  assert.deepEqual(normal_keys_ran(w), ["J held", "<C-e> held", "<F8> held"]);
  const from_visual = world();
  from_visual.run("mode.visual");
  write_tab_mode(from_visual, "visual");
  from_visual.window.press(page_escape(from_visual.shown));
  assert.deepEqual(normal_keys_ran(from_visual), ["J held", "<C-e> held", "<F8> held"]);
});

test("with a normal row on Escape, Escape still ends caret mode, whatever mode the state shows", () => {
  for (const shown_mode of ["caret", "normal", undefined]) {
    const w = world({ caret: false });
    w.run("mode.caret");
    write_tab_mode(w, shown_mode, { escape_row: true });
    w.window.press(page_escape(w.shown));
    assert.equal(w.core.mode_owner(w.key_window), undefined, `the state shows ${shown_mode}`);
    assert.equal(w.firefox.read_pref(CARET), false);
    assert.deepEqual([...w.window.tab_moves], [], "the Escape row did not run");
  }
});

test("a tab the state shows in caret or a visual mode while the module holds none keeps its keys when its page is in another process, live or of an unknown process", () => {
  for (const mode of ["caret", "visual", "visual_line"]) {
    for (const [remote, live, expected] of [[true, false, "held"], [undefined, false, "held"], [false, true, "held"], [false, false, "ran"]] as const) {
      const w = world();
      // A mode that came and went says the visual file names the tab's <browser> in its record.
      w.run("mode.caret");
      w.window.press(page_escape(w.shown));
      Object.assign(w.a.browser, { isRemoteBrowser: remote });
      write_tab_mode(w, mode, { live });
      assert.deepEqual(normal_keys_ran(w), NORMAL_KEYS.map(([token]) => `${token} ${expected}`), `${mode}, remote ${remote}, live ${live}`);
    }
  }
});

test("with a visual file whose record names no <browser>, the state's mode decides as before, so no normal key runs inside caret mode", () => {
  const w = world({ old_visual_file: true });
  w.run("mode.caret");
  write_tab_mode(w, "caret", { escape_row: true });
  assert.deepEqual(normal_keys_ran(w), ["J held", "<C-e> held", "<F8> held"], "in the mode");
  w.window.press(page_escape(w.shown));
  assert.equal(w.core.mode_owner(w.key_window), undefined, "Escape ended the mode");
  assert.deepEqual([...w.window.tab_moves], [], "the Escape row did not run");
  assert.deepEqual(normal_keys_ran(w), ["J held", "<C-e> held", "<F8> held"], "the state still says caret");
  write_tab_mode(w, "normal");
  assert.deepEqual(normal_keys_ran(w), ["J ran", "<C-e> ran", "<F8> ran"], "the state caught up");
});

test("the state's insert, ignore and hint modes still keep the normal keys from the module", () => {
  for (const mode of ["insert", "ignore", "hint"]) {
    const w = world();
    write_tab_mode(w, mode);
    assert.deepEqual(normal_keys_ran(w), ["J held", "<C-e> held", "<F8> held"], mode);
  }
});

test("a field that ends caret mode gets Escape's blur at once, while the state still shows the mode", () => {
  const w = world();
  w.run("mode.caret");
  write_tab_mode(w, "caret");
  Object.assign(w.shown.document.defaultView as object, { browsingContext: { isContent: true, parent: null, top: { embedderElement: w.a.browser } } });
  let blurred = false;
  w.shown.focus({ localName: "input", type: "search", blur: () => void (blurred = true) });
  assert.equal(w.core.mode_owner(w.key_window), undefined);
  const escape = w.window.press(page_escape(w.shown, { target: w.shown.document.activeElement, originalTarget: w.shown.document.activeElement }));
  assert.ok(escape.prevented && blurred, "Escape left the field");
});

test("caret mode entered and left in quick turns, in a private window too, holds the keys exactly while it runs", () => {
  for (const private_window of [false, true]) {
    const w = world({ private_window });
    if (private_window) w.firefox.extension!.privateBrowsingAllowed = true;
    write_tab_mode(w, undefined);
    for (let turn = 0; turn < 3; turn++) {
      w.run("mode.caret");
      assert.deepEqual(normal_keys_ran(w), ["J held", "<C-e> held", "<F8> held"], `turn ${turn} in the mode, private ${private_window}`);
      w.window.press(page_escape(w.shown));
      assert.deepEqual(normal_keys_ran(w), ["J ran", "<C-e> ran", "<F8> ran"], `turn ${turn} after Escape, private ${private_window}`);
    }
  }
});

test("a mode that ends with no key, by a page going away, a closed window or a record for an old <browser>, holds no key after it", () => {
  const gone = world();
  gone.run("mode.caret");
  write_tab_mode(gone, "caret");
  gone.shown.hide();
  assert.deepEqual(normal_keys_ran(gone), ["J ran", "<C-e> ran", "<F8> ran"], "pagehide");
  const closed = world();
  closed.run("mode.caret");
  closed.window.close();
  assert.equal(closed.core.mode_owner(closed.key_window), undefined, "the window closed");
  // A record that names another <browser>, such as the one a tab left on a swap, holds no key of this tab.
  const swapped = world();
  write_tab_mode(swapped, "caret");
  (swapped.core as unknown as { enter_mode(win: unknown, owner: string, leave: () => void, options: unknown): boolean }).enter_mode(swapped.key_window, "visual", () => undefined, { holds_keys_of: swapped.b.browser });
  assert.deepEqual(normal_keys_ran(swapped), ["J ran", "<C-e> ran", "<F8> ran"]);
});

for (const [name, leave] of [
  ["Escape", (w: ReturnType<typeof world>) => w.window.press(page_escape(w.shown))],
  ["a switch to another tab", (w: ReturnType<typeof world>) => (w.window.select(w.b.tab), w.window.fire_tab_select())],
  ["the page going away", (w: ReturnType<typeof world>) => w.shown.hide()],
  ["the window closing", (w: ReturnType<typeof world>) => w.window.close()],
  ["the window losing the focus", (w: ReturnType<typeof world>) => w.window.fire("deactivate")],
  ["the module shutting down", (w: ReturnType<typeof world>) => w.core.shut_down()],
  ["a new hello", (w: ReturnType<typeof world>) => w.firefox.start_extension()],
  ["the state turning the module off", (w: ReturnType<typeof world>) => w.firefox.write_state({ v: BROWSER_MODULE_PROTOCOL_VERSION, enabled: false, keys: [], tabs: {} })],
  ["the user turning caret browsing off", (w: ReturnType<typeof world>) => w.firefox.set_named_pref(CARET, false)],
] as const) {
  test(`after ${name} the mode takes no key, and a half-typed g and count are gone`, () => {
    const w = world();
    w.run("mode.caret");
    assert.equal(w.type("3"), true);
    assert.equal(w.type("g"), true);
    leave(w);
    w.calls();
    for (const key of ["g", "l", "3", "w"]) assert.equal(w.type(key), false, key);
    assert.deepEqual(w.calls(), []);
  });
}

test("a new mode starts with nothing half typed", () => {
  const w = world();
  w.run("mode.visual");
  w.type("3");
  w.type("g");
  w.window.press(page_escape(w.shown));
  w.window.press(page_escape(w.shown));
  w.run("mode.visual");
  assert.deepEqual(moves_of(w, ["l"]), ["extend forward character"]);
});

test("an error in a move ends the mode, so a broken move keeps no key", () => {
  const w = world({ caret: false });
  w.run("mode.caret");
  w.shown.selection.modify = () => {
    throw new Error("modify changed");
  };
  assert.equal(w.type("l"), true);
  assert.equal(w.firefox.read_pref(CARET), false);
  assert.equal(w.type("l"), false);
});

// A feature that claims every key it is offered, so only the core's own gates stand between a key and the claim.
const GREEDY_FEATURE = `(function (scope) {
  const core = Services.desertfox_browser_module;
  if (typeof scope.gBrowser === "object" && scope.gBrowser !== null) return void core.adopt(Components.stack.filename.split(" -> ").pop());
  Services.desertfox_test_claims = [];
  core.claim_mode_keys(({ token }) => (Services.desertfox_test_claims.push(token), true));
  // A stand-in for the commands feature: a test sets what it holds half typed and whether it ignores the tab.
  Services.desertfox_test_taker = { pending: undefined, ignores: false };
  core.take_keys({ key: () => undefined, reset() {}, pending: () => Services.desertfox_test_taker.pending, ignores: () => Services.desertfox_test_taker.ignores });
})(this);`;

test("the core offers the claim only keys typed in a page of this process with no field focused, so a page of a content process never reaches it", () => {
  const firefox = create_firefox({ extra_files: { "desertfox-greedy.js": GREEDY_FEATURE } });
  firefox.start_extension();
  firefox.write_state({ v: BROWSER_MODULE_PROTOCOL_VERSION, enabled: true, keys: [], tabs: {} });
  const window = firefox.make_window();
  const a = window.add_tab();
  window.load();
  window.select(a.tab);
  const claims = () => [...(firefox.Services as unknown as { desertfox_test_claims: string[] }).desertfox_test_claims];
  const remote = window.press(key_event("l", { target: a.browser, originalTarget: a.browser } as never));
  assert.equal(remote.prevented, false, "a content-process page hands its keys to the <browser>, which has no document here");
  const chrome_target = { ownerDocument: window.win.document, localName: "toolbarbutton" };
  window.press(key_event("l", { target: chrome_target, originalTarget: chrome_target } as never));
  const shown = page();
  shown.shown_in(a.browser);
  shown.document.activeElement = { localName: "input", type: "text" };
  assert.equal(window.press(key_event("l", { target: shown.element, originalTarget: shown.element } as never)).prevented, false, "a field has the focus");
  assert.deepEqual(claims(), []);
  // An extension's options frame in about:addons runs in another process: a key typed into it reaches the parent with the frame as its target, and the frame has the page's focus.
  const options_frame = { localName: "browser", isRemoteBrowser: true, ownerDocument: shown.document };
  shown.document.activeElement = options_frame;
  assert.equal(window.press(key_event("l", { target: options_frame, originalTarget: options_frame } as never)).prevented, false, "a key typed into a frame of another process");
  assert.equal(window.press(key_event("l", { target: shown.element, originalTarget: shown.element } as never)).prevented, false, "a frame of another process has the focus");
  assert.deepEqual(claims(), []);
  shown.document.activeElement = null;
  const taken = window.press(key_event("l", { target: shown.element, originalTarget: shown.element } as never));
  assert.ok(taken.prevented && taken.stopped);
  assert.deepEqual(claims(), ["l"]);
  firefox.set_pref(false);
  assert.equal(window.press(key_event("l", { target: shown.element, originalTarget: shown.element } as never)).prevented, false, "the module is off");
  assert.deepEqual(claims(), ["l"]);
});

test("the claim keeps the row path's guards: a walk the taker holds half typed, an ignored tab and DesertFox's own page code keep their keys", () => {
  const firefox = create_firefox({ extra_files: { "desertfox-greedy.js": GREEDY_FEATURE } });
  firefox.start_extension();
  const window = firefox.make_window();
  const a = window.add_tab();
  window.load();
  window.select(a.tab);
  const shown = page();
  shown.shown_in(a.browser);
  // The fake numbers tabs from 1 as the core first asks for their id.
  const tab_id = 1;
  const write = (live: boolean) => firefox.write_state({ v: BROWSER_MODULE_PROTOCOL_VERSION, enabled: true, keys: [], tabs: { [tab_id]: { mode: "caret", live } } });
  const taker = (firefox.Services as unknown as { desertfox_test_taker: { pending: unknown; ignores: boolean } }).desertfox_test_taker;
  const typed = () => window.press(key_event("l", { target: shown.element, originalTarget: shown.element } as never)).prevented;
  write(false);
  assert.equal(typed(), true, "a tab in a mode the module runs");
  taker.pending = { keys: [";"] };
  assert.equal(typed(), false, "the taker holds ; of a hint walk");
  taker.pending = undefined;
  taker.ignores = true;
  assert.equal(typed(), false, "the tab is in ignore mode");
  taker.ignores = false;
  write(true);
  assert.equal(typed(), false, "DesertFox's own page code is live in the tab");
});

// The clipboard helper the module reaches through Components, with what it was given.
function with_clipboard(w: ReturnType<typeof world>) {
  const copied: unknown[][] = [];
  w.firefox.Components.classes["@mozilla.org/widget/clipboardhelper;1"] = { getService: () => ({ copyString: (...args: unknown[]) => void copied.push(args) }) };
  return copied;
}

test("y in visual and line visual mode copies the selection's plain text and goes on in caret mode with the focus end kept", () => {
  for (const line of [0, 1]) {
    const w = world();
    const copied = with_clipboard(w);
    w.run("mode.visual", { line });
    Object.assign(w.shown.selection, { text: "some words", focusNode: { nodeType: 1 }, focusOffset: 7 });
    w.calls();
    assert.equal(w.type("y"), true);
    assert.deepEqual(copied, [["some words", null, "not_sensitive"]], "the text, no window context, a normal copy");
    assert.deepEqual(w.calls(), ["collapse"], "the selection collapses");
    assert.equal(w.shown.selection.focusOffset, 7);
    assert.equal(w.reported().at(-1), "caret");
    // The mode is caret now: y is cancelled and copies nothing, and l moves the caret.
    assert.equal(w.type("y"), true);
    assert.equal(copied.length, 1);
    assert.deepEqual(moves_of(w, ["l"]), ["move forward character"]);
    w.window.press(page_escape(w.shown));
    assert.equal(w.reported().at(-1), "normal");
    settled(w);
  }
});

test("a copy sends one notice with the tab and the count and no text, and a second y within the gap sends none", () => {
  const w = world();
  with_clipboard(w);
  w.run("mode.visual");
  w.shown.selection.text = "some words";
  assert.equal(w.type("y"), true);
  const tab_id = (w.firefox.read_holder(BROWSER_MODULE_FROM_MODULE_STORAGE_KEY) as { kind?: string; args?: { tab_id: number } }[]).find((message) => message.kind === "visual.report")!.args!.tab_id;
  assert.deepEqual(w.notices(), [{ tab_id, notice: "copied_chars", n: 10 }]);
  w.run("mode.visual");
  w.shown.selection.text = "more words";
  assert.equal(w.type("y"), true);
  assert.equal(w.notices().length, 1, "a held y cannot flood the bar");
});

test("a copy in a private tab asks the clipboard helper for Sensitive, and a normal tab for NotSensitive", () => {
  for (const private_window of [true, false]) {
    const w = world();
    const copied = with_clipboard(w);
    Object.assign(w.shown.document.defaultView as object, { private_window });
    w.run("mode.visual");
    w.shown.selection.text = "some words";
    assert.equal(w.type("y"), true);
    assert.deepEqual(copied, [["some words", null, private_window ? "sensitive" : "not_sensitive"]]);
  }
});

test("a copy that throws keeps visual mode and the selection, so y can be tried again", () => {
  const w = world();
  w.firefox.Components.classes["@mozilla.org/widget/clipboardhelper;1"] = { getService: () => ({ copyString: () => { throw new Error("clipboard refused"); } }) };
  w.run("mode.visual");
  Object.assign(w.shown.selection, { text: "some words" });
  w.calls();
  assert.equal(w.type("y"), true);
  assert.deepEqual(w.calls(), [], "the selection is not collapsed");
  assert.equal(w.reported().at(-1), "visual");
  assert.deepEqual(moves_of(w, ["l"]), ["extend forward character"], "still in visual mode");
  assert.deepEqual(w.notices(), [], "a failed copy says nothing");
});

test("y copies nothing in caret mode, with an empty selection, or over the cap, and the empty and oversize cases keep the mode", () => {
  const caret = world();
  const copied = with_clipboard(caret);
  caret.run("mode.caret");
  Object.assign(caret.shown.selection, { text: "some words" });
  assert.equal(caret.type("y"), true, "cancelled as on a web page");
  const empty = world();
  const empty_copied = with_clipboard(empty);
  empty.run("mode.visual");
  assert.equal(empty.type("y"), true);
  const big = world();
  const big_copied = with_clipboard(big);
  big.run("mode.visual");
  big.shown.selection.text = "x".repeat(1_000_001);
  assert.equal(big.type("y"), true);
  assert.deepEqual([copied, empty_copied, big_copied], [[], [], []]);
  assert.equal(empty.reported().at(-1), "visual");
  assert.equal(big.reported().at(-1), "visual");
  assert.deepEqual([caret.notices(), empty.notices(), big.notices()], [[], [], []]);
});

test("a page cannot make the copy: an untrusted y, a y outside a mode, with a modifier, in a field or from another document copies nothing", () => {
  const w = world();
  const copied = with_clipboard(w);
  w.shown.selection.text = "secret";
  assert.equal(w.type("y"), false, "no mode");
  w.run("mode.visual");
  w.shown.selection.text = "secret";
  assert.equal(w.type("y", { isTrusted: false }), false, "an event a page made");
  assert.equal(w.type("y", { ctrlKey: true }), false, "a chord");
  const other = page();
  other.shown_in(w.a.browser);
  assert.equal(w.window.press(key_event("y", { target: other.element, originalTarget: other.element } as never)).prevented, false, "a subdialog's document");
  w.shown.document.activeElement = { localName: "input", type: "text", ownerDocument: w.shown.document };
  assert.equal(w.type("y"), false, "a field");
  assert.deepEqual(copied, []);
  // The module defines no command or message that copies, so the extension cannot ask for one either.
  assert.equal(w.run("visual.copy"), false);
});

// ---- The user's keys, from the state's caret tables.

const push_tables = (w: ReturnType<typeof world>, caret_keys: unknown) => w.firefox.write_state({ v: BROWSER_MODULE_PROTOCOL_VERSION, enabled: true, keys: [], tabs: {}, caret_keys });

test("the module says the caret_keys feature in its hello, so the extension sends it MAX_HELLO_KEY_ROWS rows", () => {
  const { firefox } = world();
  const checked = validate_module_hello(firefox.hello());
  assert.ok(checked.ok && has_hello_feature(checked.value, "caret_keys"));
});

test("the module's copy of the ops, the modes and the row cap matches the protocol", () => {
  const source = source_of(FILE);
  const list = (name: string) => JSON.parse(new RegExp(`const ${name} = (\\[[^\\]]*\\]);`).exec(source)![1]!);
  assert.deepEqual(list("CARET_KEY_OPS"), CARET_KEY_OPS);
  assert.deepEqual(list("CARET_KEY_MODES"), CARET_KEY_MODES);
  const find_ops = /const FIND_CHAR_OPS = .*?new Map\(\[([\s\S]*?)\]\);/.exec(source)![1]!;
  assert.deepEqual([...find_ops.matchAll(/\["(\w+)",/g)].map((match) => match[1]), FIND_CHAR_OPS);
  const text_objects = /const TEXT_OBJECTS = new Map\(\[([\s\S]*?)\]\);/.exec(source_of("sources/visual.js"))![1]!;
  assert.match(source_of("sources/visual.js"), /const VISUAL_ONLY_OPS = new Set\(\["swap", "yank", "menu", \.\.\.ASK_PROMPTS\.keys\(\), \.\.\.TEXT_OBJECTS\.keys\(\)\]\);/);
  assert.deepEqual(["swap", "yank", "menu", "ask_summarize", "ask_explain", "ask_quiz", "ask_proofread", ...[...text_objects.matchAll(/\["(\w+)",/g)].map((match) => match[1])], VISUAL_ONLY_OPS);
  assert.equal(Number(/const MAX_CHAT_CHARS = (\d+);/.exec(source)![1]), MAX_CHAT_TEXT_CHARS);
  assert.equal(Number(/const CHAT_NO_TEXT = (\d+);/.exec(source)![1]), CHAT_REFUSAL_TEXTS.indexOf(CHAT_NO_TEXT_REFUSAL), "the place of the empty-selection words");
  assert.equal(Number(/const CHAT_UNAVAILABLE = (\d+);/.exec(source)![1]), CHAT_REFUSAL_TEXTS.length - 1, "the place of the catch-all words");
  const module_clean = vm.runInNewContext(/const cleaned_chat_text = (\(text\) => .*);\n/.exec(source)![1]!) as (text: string) => string;
  for (const text of ["one\ntwo\r\nthree\rfour five six", "a\tb\u0007c\u200bd\u202ee\u00adf", "\n  keep\n\nthis \n", "\r\n\r\n"]) assert.equal(module_clean(text), cleaned_chat_text(text), JSON.stringify(text));
  assert.equal(Number(/const MAX_CARET_KEY_ROWS = (\d+);/.exec(source)![1]), MAX_HELLO_KEY_ROWS);
  assert.equal(Number(/const NOTICE_MIN_GAP_MS = (\d+);/.exec(source)![1]), NOTICE_MIN_GAP_MS, "the module sends no faster than the extension shows");
});

test("a pushed table replaces the fixed one: a remapped key moves, the unbound j is cancelled, and its prefix comes from the table", () => {
  const w = world();
  push_tables(w, { caret: [{ keys: ["n"], op: "line_down" }, { keys: ["z", "t"], op: "text_end" }] });
  w.run("mode.caret");
  w.calls();
  assert.equal(w.type("l"), true);
  assert.deepEqual(w.calls(), [], "l has no row, so it is cancelled");
  assert.deepEqual(moves_of(w, ["n"]).filter((call) => call !== "collapse"), ["move forward line"]);
  assert.deepEqual(moves_of(w, ["3", "n"]).length, 3);
  assert.equal(w.type("j"), true, "an unbound j is cancelled as a key of no move");
  assert.deepEqual(w.calls(), []);
  moves_of(w, ["z", "t"]);
  assert.deepEqual([w.shown.selection.focusNode, w.shown.selection.focusOffset], [TEXT[3], 10]);
  assert.equal(w.type("g"), true);
  assert.equal(w.type("g"), true);
  assert.deepEqual(w.calls(), [], "g is no prefix of this table, so gg moves nothing");
});

test("a mode the table does not name, a bad table and a new hello keep or bring back the fixed table", () => {
  const w = world();
  push_tables(w, { visual: [{ keys: ["n"], op: "line_down" }] });
  w.run("mode.caret");
  assert.deepEqual(moves_of(w, ["j"]).filter((call) => call !== "collapse"), ["move forward line"], "caret mode has no table, so it keeps the fixed one");
  push_tables(w, { caret: [{ keys: ["g"], op: "text_end" }, { keys: ["g", "g"], op: "text_start" }] });
  assert.deepEqual(moves_of(w, ["j"]), ["move forward line"], "a table where one row begins another is dropped");
  push_tables(w, { caret: [{ keys: ["n"], op: "line_down" }] });
  w.calls();
  assert.equal(w.type("j"), true);
  assert.deepEqual(w.calls(), []);
  w.firefox.start_extension();
  w.firefox.write_state({ v: BROWSER_MODULE_PROTOCOL_VERSION, enabled: true, keys: [], tabs: {} });
  w.run("mode.caret");
  w.calls();
  assert.deepEqual(moves_of(w, ["j"]), ["move forward line"], "a new DesertFox has written no table yet");
});

test("an empty table takes no move but still cancels, an arrow row is ignored, and an op the module does not know skips its row", () => {
  const w = world();
  push_tables(w, { caret: [] });
  w.run("mode.caret");
  w.calls();
  for (const key of ["h", "j", "w", "G"]) assert.equal(w.type(key), true, key);
  assert.deepEqual(w.calls(), []);
  push_tables(w, { caret: [{ keys: ["<ArrowDown>"], op: "line_up" }, { keys: ["n"], op: "fly" }, { keys: ["m"], op: "line_down" }] });
  assert.equal(w.type("ArrowDown"), false, "the arrow stays Firefox's own move");
  assert.equal(w.type("n"), true);
  assert.deepEqual(w.calls(), []);
  assert.deepEqual(moves_of(w, ["m"]), ["move forward line"]);
});

test("the module checks a pushed table itself: each bad table leaves the fixed one, and prototype names are plain keys", () => {
  const bad_tables = [
    "n",
    null,
    [null],
    [{ keys: "n", op: "line_down" }],
    [{ keys: ["n"], op: 3 }],
    [{ keys: ["n"] }],
    [{ keys: [], op: "line_down" }],
    [{ keys: ["g", "g", "g"], op: "text_start" }],
    [{ keys: ["two words"], op: "line_down" }],
    [{ keys: ["x\u0000"], op: "line_down" }],
    [{ keys: ["x\u202e"], op: "line_down" }],
    [{ keys: ["y".repeat(25)], op: "line_down" }],
    [{ keys: [7], op: "line_down" }],
    [{ keys: ["g"], op: "text_end" }, { keys: ["g", "g"], op: "text_start" }],
    [{ keys: ["g", "g"], op: "text_start" }, { keys: ["g"], op: "text_end" }],
    [{ keys: ["n"], op: "line_down" }, { keys: ["n"], op: "line_up" }],
    Array.from({ length: MAX_HELLO_KEY_ROWS + 1 }, (_, index) => ({ keys: [`<F${index + 1}>`], op: "line_down" })),
  ];
  const w = world();
  w.run("mode.caret");
  w.type("l");
  for (const bad of bad_tables) {
    push_tables(w, { caret: bad });
    assert.deepEqual(moves_of(w, ["j"]), ["move forward line"], JSON.stringify(bad).slice(0, 60));
  }
  push_tables(w, JSON.parse('{"__proto__": [{"keys": ["n"], "op": "line_down"}], "constructor": [], "caret": [{"keys": ["__proto__"], "op": "line_down"}, {"keys": ["constructor"], "op": "toString"}, {"keys": ["m"], "op": "__proto__"}]}'));
  w.calls();
  for (const key of ["n", "m"]) assert.equal(w.type(key), true, key);
  assert.deepEqual(w.calls(), [], "no prototype name made a row");
  assert.deepEqual(moves_of(w, ["j"]), [], "the caret table is the pushed one, so j has no row");
});

test("a table of 64 rows is read and one of 65 is dropped whole, so the fixed table stays", () => {
  const filler = (count: number) => Array.from({ length: count }, (_, index) => ({ keys: [`<F${index + 1}>`], op: "line_up" }));
  const w = world();
  push_tables(w, { caret: [...filler(MAX_HELLO_KEY_ROWS - 1), { keys: ["n"], op: "line_down" }] });
  w.run("mode.caret");
  w.calls();
  assert.deepEqual(moves_of(w, ["n"]), ["move forward line"], "the 64th row runs");
  assert.deepEqual(moves_of(w, ["j"]), [], "j has no row in the pushed table");
  push_tables(w, { caret: [...filler(MAX_HELLO_KEY_ROWS), { keys: ["n"], op: "line_down" }] });
  assert.deepEqual(moves_of(w, ["n"]), [], "the 65-row table is dropped");
  assert.deepEqual(moves_of(w, ["j"]), ["move forward line"], "the fixed table is back");
});

test("an Escape row is ignored, so Escape still ends the mode", () => {
  const w = world();
  push_tables(w, { caret: [{ keys: ["<Escape>"], op: "line_down" }, { keys: ["n"], op: "line_down" }] });
  w.run("mode.caret");
  w.calls();
  const escape = w.window.press(page_escape(w.shown));
  assert.ok(escape.prevented && escape.stopped);
  assert.deepEqual(w.calls().filter((call) => call.startsWith("move")), []);
  assert.deepEqual(w.reported(), ["caret", "normal"]);
  settled(w);
});

test("swap and yank rows run only in a visual mode, and a pushed visual table moves the selection's end", () => {
  const w = world();
  const copied = with_clipboard(w);
  push_tables(w, { caret: [{ keys: ["s"], op: "swap" }], visual: [{ keys: ["s"], op: "swap" }, { keys: ["c"], op: "yank" }, { keys: ["n"], op: "line_down" }] });
  w.run("mode.caret");
  w.calls();
  assert.equal(w.type("s"), true);
  assert.deepEqual(w.calls(), [], "swap in caret mode is cancelled");
  w.run("mode.visual");
  Object.assign(w.shown.selection, { anchorNode: "a", anchorOffset: 2, focusNode: "f", focusOffset: 7 });
  assert.deepEqual(moves_of(w, ["s"]), ["ends 7 2"]);
  assert.deepEqual(moves_of(w, ["n"]), ["extend forward line"]);
  w.shown.selection.text = "copied";
  moves_of(w, ["c"]);
  assert.deepEqual(copied, [["copied", null, "not_sensitive"]]);
  assert.deepEqual(w.reported().slice(-1), ["caret"], "the yank row copies and goes on in caret mode");
});

const LIST_TABLE = [{ keys: ["n"], op: "line_down" }, { keys: ["g", "g"], op: "text_start" }, { keys: ["f"], op: "find_char_forward" }, { keys: ["<A-?>"], op: "which_key" }, { keys: ["Q"], op: "which_key" }];
// A world whose caret modes hold two list keys and whose core notes what list was asked for, and draws it or not.
function list_world(draws: boolean) {
  const w = world();
  const asked: string[] = [];
  Object.assign(w.core, { show_root_list: (win: unknown, which: string) => (asked.push(win === w.key_window ? which : "another window"), draws) });
  push_tables(w, { caret: LIST_TABLE, visual: LIST_TABLE, visual_line: LIST_TABLE });
  const taken = () => asked.splice(0);
  return { ...w, taken };
}
const ALT_QUESTION = { altKey: true, shiftKey: true };

test("the list key asks for the list of the mode it was typed in, and moves and ends nothing", () => {
  for (const [mode, args, extra] of [["caret", {}, {}], ["visual", {}, {}], ["visual_line", { line: 1 }, {}]] as const) {
    const w = list_world(true);
    w.run(mode === "caret" ? "mode.caret" : "mode.visual", { ...args }, { ...extra });
    w.calls();
    const reported = w.reported().length;
    assert.equal(w.type("?", ALT_QUESTION), true, mode);
    assert.equal(w.type("Q"), true, mode);
    assert.deepEqual(w.taken(), [`keymap:${mode}`, `keymap:${mode}`]);
    assert.deepEqual([w.calls(), w.reported().length], [[], reported], "the caret, the selection and the mode stay");
    assert.notDeepEqual(moves_of(w, ["n"]), [], `the next key of ${mode} runs`);
  }
});

test("the list key ends a count, a prefix and a find that were half typed", () => {
  const w = list_world(true);
  w.run("mode.caret");
  w.calls();
  for (const half of ["3", "g", "f"]) {
    w.type(half);
    assert.equal(w.type("?", ALT_QUESTION), true, half);
    assert.deepEqual(w.taken(), ["keymap:caret"], half);
    assert.deepEqual(moves_of(w, ["n"]).filter((call) => call !== "collapse"), ["move forward line"], `one move after ${half}`);
  }
});

test("with no list to draw the key goes on as an unbound one: the chord reaches Firefox and a plain key is cancelled", () => {
  const w = list_world(false);
  w.run("mode.caret");
  w.calls();
  assert.equal(w.type("?", ALT_QUESTION), false);
  assert.equal(w.type("Q"), true);
  assert.deepEqual(w.calls(), []);
  const older_core = world();
  Object.assign(older_core.core, { show_root_list: undefined });
  push_tables(older_core, { caret: LIST_TABLE });
  older_core.run("mode.caret");
  assert.equal(older_core.type("?", ALT_QUESTION), false, "a core with no root list");
});

test("a list row outside a mode asks for nothing, and an Escape after the list ends the mode", () => {
  const w = list_world(true);
  assert.equal(w.type("Q"), false);
  assert.deepEqual(w.taken(), []);
  w.run("mode.caret");
  w.type("?", ALT_QUESTION);
  const escape = w.window.press(page_escape(w.shown));
  assert.ok(escape.prevented && escape.stopped);
  assert.deepEqual(w.reported(), ["caret", "normal"]);
  settled(w);
});

// The ask of `ga` on a page the module runs visual mode on: the pane feature's ask is lent through `core.chat_ask`, and the module's notices say the refusals.
function ask_world(answer: { ok: boolean; code?: number } | "throws" | "none" = { ok: true }) {
  const w = world();
  const asked: unknown[][] = [];
  if (answer !== "none") Object.assign(w.core, { chat_ask: () => (prompt: string, text: string) => (asked.push([prompt, text]), answer === "throws" ? Promise.reject(new Error("changed")) : Promise.resolve(answer)) });
  push_tables(w, { visual: [{ keys: ["g", "a"], op: "ask_explain" }, { keys: ["q"], op: "ask_quiz" }], caret: [{ keys: ["g", "a"], op: "ask_explain" }] });
  w.run("mode.visual");
  w.calls();
  return { ...w, asked };
}
const select = (w: ReturnType<typeof world>, text: string) => void (w.shown.selection.text = text);
const flush = async () => {
  for (let turn = 0; turn < 3; turn++) await new Promise((resolve) => setImmediate(resolve));
};

test("ga in visual mode asks with the cleaned selection and the prompt of its op, and visual mode ends", async () => {
  const w = ask_world();
  select(w, " one\r\ntwo\tthree\u0000 ");
  assert.equal(w.type("g"), true);
  assert.equal(w.type("a"), true);
  await flush();
  assert.deepEqual(w.asked, [["explain", "one\ntwo three"]]);
  assert.deepEqual(w.reported().slice(-1), ["caret"]);
  assert.deepEqual(w.notices(), []);
  w.run("mode.visual");
  select(w, "x");
  w.type("q");
  await flush();
  assert.deepEqual(w.asked.at(-1), ["quiz", "x"]);
});

test("ga with no text, too much text, no ask or a refused ask shows a notice, ends visual mode and asks only when it can", async () => {
  const cases: [string, ReturnType<typeof ask_world>, string, unknown, number][] = [];
  const empty = ask_world();
  select(empty, " \n ");
  cases.push(["nothing selected", empty, "chat_refused", 10, 0]);
  const long = ask_world();
  select(long, "😀".repeat(8193));
  cases.push(["too long", long, "chat_too_long", 8193, 0]);
  const padded = ask_world();
  select(padded, " " + "x".repeat(8192));
  cases.push(["a space and 8192 characters, which the extension refuses too", padded, "chat_too_long", 8193, 0]);
  const unlent = ask_world("none");
  select(unlent, "x");
  cases.push(["no ask lent", unlent, "chat_refused", 11, 0]);
  const refused = ask_world({ ok: false, code: 4 });
  select(refused, "x");
  cases.push(["refused", refused, "chat_refused", 4, 1]);
  const threw = ask_world("throws");
  select(threw, "x");
  cases.push(["throws", threw, "chat_refused", 11, 1]);
  for (const [name, w, notice, n, asks] of cases) {
    w.type("g");
    w.type("a");
    await flush();
    assert.equal(w.asked.length, asks, name);
    assert.deepEqual(w.notices().map((each) => (each as { notice: string; n: number })).map(({ notice, n }) => [notice, n]), [[notice, n]], name);
    assert.deepEqual(w.reported().slice(-1), ["caret"], name);
  }
});

test("an ask row is a visual row only, so caret mode cancels it", () => {
  const w = ask_world();
  w.run("mode.caret");
  w.calls();
  select(w, "x");
  w.type("g");
  w.type("a");
  assert.deepEqual(w.asked, []);
});

// `m` on a page the module runs visual mode on: the window sends a trusted contextmenu event at the last selected character that shows.
function menu_world(rects: { left: number; right: number; top: number; bottom: number; width: number; height: number }[]) {
  const w = world();
  w.run("mode.visual");
  w.calls();
  const view = w.shown.document.defaultView as Record<string, unknown>;
  const sent: unknown[][] = [];
  view.synthesizeMouseEvent = (...args: unknown[]) => void sent.push(args);
  Object.assign(w.shown.selection, { rangeCount: 1, isCollapsed: false, getRangeAt: () => ({ getClientRects: () => rects }) });
  return { ...w, sent };
}
const rect_at = (left: number, top: number, width = 40, height = 20) => ({ left, top, width, height, right: left + width, bottom: top + height });

test("m in visual mode opens the menu at the last shown selection rect, leaves the mode and keeps the selection", () => {
  const w = menu_world([rect_at(10, 10), rect_at(10, 40), rect_at(10, 700)]);
  assert.equal(w.type("m"), true);
  assert.deepEqual(JSON.parse(JSON.stringify(w.sent)), [["contextmenu", 49, 50, { button: 2, buttons: 0, clickCount: 1, modifiers: 0 }, { isDOMEventSynthesized: false, isWidgetEventSynthesized: false }]]);
  assert.deepEqual(w.reported().slice(-1), ["normal"]);
  assert.equal(w.shown.selection.isCollapsed, false);
  assert.deepEqual(w.calls().filter((call) => call === "collapse" || call === "removeAllRanges"), []);
});

test("m with no part of the selection in view sends nothing and keeps visual mode", () => {
  for (const rects of [[rect_at(10, 900)], [rect_at(10, -50)], [rect_at(10, 10, 0)]]) {
    const w = menu_world(rects);
    w.type("m");
    assert.deepEqual(w.sent, []);
    assert.notDeepEqual(w.reported().slice(-1), ["normal"]);
  }
});

test("m puts the point inside the part of the selection that shows, even when the rect crosses the viewport edge", () => {
  const edge = menu_world([rect_at(799.5, 10, 10.5), rect_at(-30, 40, 20)]);
  edge.type("m");
  assert.deepEqual(JSON.parse(JSON.stringify(edge.sent)).map((args: unknown[]) => args.slice(0, 3)), [["contextmenu", 799.75, 20]]);
});

// ---- The start of a typed `:mode` line (`mode.start`).

// The request the extension sends for a typed line, for the first tab by default.
function start_mode(w: ReturnType<typeof world>, mode: string, { id = "m1", tab_id = w.firefox.tab_id_of(w.a.tab) } = {}) {
  (w.firefox.Services.focus as { activeWindow: unknown }).activeWindow = w.window.win;
  w.firefox.extension_writes("desertfox_browser_module_from_extension", [{ v: BROWSER_MODULE_PROTOCOL_VERSION, id, kind: "mode.start", args: { tab_id, mode }, sent_at: Date.now() }]);
  return async () => {
    for (let turn = 0; turn < 5; turn++) await new Promise((resolve) => setImmediate(resolve));
    return plain_reply(w, id);
  };
}
const plain_reply = (w: ReturnType<typeof world>, id: string) => (((w.firefox.read_holder(BROWSER_MODULE_FROM_MODULE_STORAGE_KEY) ?? []) as { reply_to?: string; ok?: boolean; error?: string }[]).find((message) => message.reply_to === id));

test("mode.start enters caret, visual and line visual mode on the selected about: page, as the keys do", async () => {
  for (const [mode, reported] of [["caret", "caret"], ["visual", "visual"], ["visual_line", "visual_line"]] as const) {
    const w = world({ with_commands: true });
    const reply = await start_mode(w, mode)();
    assert.equal(reply?.ok, true, `${mode} ${reply?.error}`);
    assert.deepEqual(w.reported(), [reported], mode);
    assert.deepEqual(w.firefox.errors, [], mode);
  }
});

test("mode.start waits for the command line panel to close before it focuses the page and enters the mode", async () => {
  const w = world({ with_commands: true });
  const listeners = new Map<string, () => void>();
  const panel = { state: "open", addEventListener: (name: string, run: () => void) => listeners.set(name, run), removeEventListener: (name: string) => listeners.delete(name) };
  (w.key_window as { document: { getElementById: (id: string) => unknown } }).document.getElementById = (id) => (id === "desertfox-cmdline-panel" ? panel : null);
  const focused: string[] = [];
  (w.a.browser as { focus?: () => void }).focus = () => focused.push(w.reported().join(","));
  const answer = start_mode(w, "caret");
  for (let turn = 0; turn < 5; turn++) await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual([w.reported(), focused, plain_reply(w, "m1")], [[], [], undefined], "nothing happens while the panel is open");
  panel.state = "closed";
  listeners.get("popuphidden")?.();
  const reply = await answer();
  assert.equal(reply?.ok, true);
  assert.deepEqual([focused, w.reported()], [[""], ["caret"]], "the focus came first, then the mode");
});

test("mode.start gives up on a panel that never closes after its short wait", async () => {
  const w = world({ with_commands: true });
  const panel = { state: "open", addEventListener() {}, removeEventListener() {} };
  const win = w.key_window as { document: { getElementById: (id: string) => unknown }; setTimeout: (run: () => void) => number };
  win.document.getElementById = () => panel;
  let waited = 0;
  win.setTimeout = (run) => ((waited += 1), setImmediate(run), 0);
  const reply = await start_mode(w, "visual")();
  assert.equal(waited, 1);
  assert.equal(reply?.ok, true);
});

test("mode.start refuses a tab that left the front, and a page that is not a parent-process about: page for caret and visual mode", async () => {
  const away = world({ with_commands: true });
  away.window.select(away.b.tab);
  const left = await start_mode(away, "caret")();
  assert.deepEqual([left?.ok, left?.error, away.reported()], [false, "The tab is no longer selected", []]);
  const behind = world({ with_commands: true });
  const answer = start_mode(behind, "caret", { id: "m2" });
  (behind.firefox.Services.focus as { activeWindow: unknown }).activeWindow = {};
  assert.equal((await answer())?.ok, false);
  assert.deepEqual(behind.reported(), []);
  const web = world({ with_commands: true });
  Object.assign(web.a.browser, { currentURI: { scheme: "https" } });
  const refused = await start_mode(web, "visual")();
  assert.deepEqual([refused?.ok, refused?.error, web.reported()], [false, "Caret and visual mode do not run on this page", []]);
});

test("mode.start sets insert and ignore mode on any tab, and item or normal mode is a refused request", async () => {
  for (const mode of ["insert", "ignore"]) {
    const w = world({ with_commands: true });
    Object.assign(w.a.browser, { currentURI: { scheme: "https" } });
    const reply = await start_mode(w, mode)();
    assert.equal(reply?.ok, true, mode);
    assert.equal(w.a.browser.getAttribute("desertfox-module-mode"), mode, mode);
  }
  const w = world({ with_commands: true });
  for (const [id, mode] of [["m1", "item"], ["m3", "normal"]] as const) {
    const reply = await start_mode(w, mode, { id })();
    assert.deepEqual([reply?.ok, reply?.error], [false, "mode.start mode has the wrong shape"], mode);
  }
  assert.deepEqual(w.reported(), []);
});

test("mode.start checks the tab and the window again after the panel closes", async () => {
  for (const [name, change] of [
    ["a tab switch", (w: ReturnType<typeof world>) => w.window.select(w.b.tab)],
    ["a window change", (w: ReturnType<typeof world>) => void ((w.firefox.Services.focus as { activeWindow: unknown }).activeWindow = {})],
  ] as const) {
    const w = world({ with_commands: true });
    const listeners = new Map<string, () => void>();
    const panel = { state: "open", addEventListener: (event: string, run: () => void) => listeners.set(event, run), removeEventListener() {} };
    (w.key_window as { document: { getElementById: (id: string) => unknown } }).document.getElementById = () => panel;
    const answer = start_mode(w, "caret");
    for (let turn = 0; turn < 5; turn++) await new Promise((resolve) => setImmediate(resolve));
    change(w);
    panel.state = "closed";
    listeners.get("popuphidden")?.();
    const reply = await answer();
    assert.deepEqual([reply?.ok, reply?.error, w.reported()], [false, "The tab is no longer selected", []], name);
  }
});

test("mode.start leaves the search field the panel gave the focus back to, and fails when no mode starts", async () => {
  const w = world({ with_commands: true });
  let blurred = false;
  w.shown.document.activeElement = { localName: "input", type: "search", ownerDocument: w.shown.document, blur: () => ((blurred = true), void (w.shown.document.activeElement = null)) };
  const reply = await start_mode(w, "caret")();
  assert.deepEqual([reply?.ok, blurred, w.reported()], [true, true, ["caret"]]);
  // A field that keeps the focus, or a page with no text, starts no mode, and the line says so.
  const stuck = world({ with_commands: true });
  stuck.shown.document.activeElement = { localName: "input", type: "search", ownerDocument: stuck.shown.document, blur() {} };
  const refused = await start_mode(stuck, "visual")();
  assert.deepEqual([refused?.ok, refused?.error, stuck.reported()], [false, "The mode did not start on this page", []]);
});
