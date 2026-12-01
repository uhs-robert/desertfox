// The caret and visual modes in a macro on a locked page: each row they run goes to the extension as `macro.mode_step` while a macro records, and `macro.mode_replay_step` runs a row through the same op table while the module holds the tab in a caret mode.
import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { BROWSER_MODULE_PROTOCOL_VERSION, MODE_REPLAY_NOT_HERE } from "../../src/shared/browser_module_protocol.ts";
import { BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY, BROWSER_MODULE_FROM_MODULE_STORAGE_KEY } from "../../src/shared/config/storage_keys.ts";
import { COMMANDS_FILE, create_firefox, key_event, source_of } from "./fake_firefox.ts";
import { el, text_document } from "./text_dom.ts";

const FILE = "desertfox-visual.js";
const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
const flush = async () => {
  for (let turn = 0; turn < 3; turn++) await new Promise((resolve) => setImmediate(resolve));
};

// A page document whose selection records what the module asks of it. With `text`, the page shows that one paragraph, so the module's text moves have a text window.
function page(text?: string) {
  const selection = {
    rangeCount: 0,
    isCollapsed: true,
    anchorNode: null as unknown,
    anchorOffset: 0,
    focusNode: null as unknown,
    focusOffset: 0,
    calls: [] as string[],
    text: "picked",
    collapse(node: unknown, offset: number) {
      Object.assign(this, { rangeCount: 1, isCollapsed: true, focusNode: node, focusOffset: offset });
      this.calls.push("collapse");
    },
    modify(alter: string, direction: string, granularity: string) {
      this.calls.push(`${alter} ${direction} ${granularity}`);
      if (alter === "extend") this.isCollapsed = false;
    },
    extend() {},
    setBaseAndExtent(_anchor: unknown, _anchor_offset: number, _focus: unknown, _focus_offset: number) {},
    removeAllRanges() {},
    toString() {
      return this.text;
    },
    selectAllChildren() {},
  };
  const view = { innerWidth: 800, innerHeight: 600, scrollBy() {}, getSelection: () => selection, addEventListener() {}, removeEventListener() {} };
  const document: Record<string, unknown> = {
    activeElement: null,
    defaultView: view,
    caretPositionFromPoint: () => ({ offsetNode: { nodeType: 3 }, offset: 0 }),
    createRange: () => ({ setStart() {}, collapse() {}, getClientRects: () => [{ top: 10, bottom: 30 }], getBoundingClientRect: () => ({ top: 10, bottom: 30 }) }),
  };
  if (text !== undefined) {
    const { document: text_doc } = text_document(el("body", el("p", text)));
    Object.assign(document, { body: text_doc.body, documentElement: text_doc.documentElement, createTreeWalker: text_doc.createTreeWalker, createRange: text_doc.createRange });
    Object.assign(view, { getComputedStyle: text_doc.defaultView.getComputedStyle });
  }
  return { document, selection, view, element: { nodeType: 1, ownerDocument: document } };
}

function world({ records_keys = true, private_window = false, caret_keys = undefined as unknown, text = undefined as string | undefined } = {}) {
  const firefox = create_firefox({ extra_files: { [COMMANDS_FILE]: source_of(COMMANDS_FILE), [FILE]: source_of(FILE) } });
  firefox.start_extension({ private_access: private_window });
  const write = () => firefox.write_state({ v: BROWSER_MODULE_PROTOCOL_VERSION, enabled: true, keys: [], tabs: {}, tree: { kind: "branch", children: {}, ...(records_keys && { records_keys: true }) } as never, ...(caret_keys !== undefined && { caret_keys: caret_keys as never }) });
  write();
  const window = firefox.make_window({ private_window });
  const a = window.add_tab();
  const b = window.add_tab();
  window.load();
  write();
  for (const tab of [a.tab, b.tab]) Object.assign(tab, { closing: false });
  const win = vm.runInContext("this", window.win.context!) as unknown;
  const services = firefox.Services as Record<string, unknown>;
  const wm = services.wm as { getEnumerator(type: string | null): unknown[] };
  services.wm = { getEnumerator: (type: string | null) => (type === "navigator:browser" ? [win] : wm.getEnumerator(type)) };
  window.select(a.tab);
  const shown = page(text);
  Object.assign(a.browser, { currentURI: { scheme: "about" }, contentWindow: { document: shown.document } });
  Object.assign(shown.view, { browsingContext: { isContent: true, top: { embedderElement: a.browser } } });
  const core = services["desertfox_browser_module"] as { run_command(id: string, args: Record<string, unknown>, context: Record<string, unknown>): unknown; mode_owner(win: unknown): string | undefined };
  const from_module = () => (firefox.read_holder(BROWSER_MODULE_FROM_MODULE_STORAGE_KEY) ?? []) as { reply_to?: string; kind?: string; args?: unknown }[];
  const reported = () => from_module().filter((each) => each.kind === "macro.mode_step").map((each) => plain((each.args as Record<string, unknown>) ?? {}));
  const reported_keys = () => reported().map(({ mode, keys, count }) => `${mode}:${keys}:${count}`);
  const type = (key: string, patch: Record<string, unknown> = {}) => window.press(key_event(key, { target: shown.element, originalTarget: shown.element, ...patch } as never));
  const run = (id: string, args: Record<string, unknown> = {}) => core.run_command(id, args, { window: win, browser: a.browser, tab: a.tab });
  let next_id = 0;
  async function replay(rows: string, count = 0, tab = a.tab) {
    const id = `r${next_id++}`;
    firefox.extension_writes(BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY, [{ v: 1, id, kind: "macro.mode_replay_step", args: { tab_id: firefox.tab_id_of(tab), rows, count }, sent_at: Date.now() }]);
    await flush();
    const reply = from_module().find((each) => each.reply_to === id);
    return reply && (({ ok, error }) => ({ ok, ...(error !== undefined && { error }) }))(plain(reply));
  }
  return { firefox, window, a, shown, core, win, run, type, reported, reported_keys, replay, b };
}

test("while a macro records, the caret rows the module runs report by the mode they were typed in, with the typed count", () => {
  const w = world();
  w.run("mode.caret");
  w.type("3");
  w.type("l");
  w.type("v");
  w.type("l");
  w.type("y");
  assert.deepEqual(w.reported_keys(), ["caret:l:3", "caret:v:0", "visual:l:0", "visual:y:0"]);
});

test("a two-key row reports both keys by the mode it was typed in, line visual mode as visual_line", () => {
  const w = world({ caret_keys: { visual_line: [{ keys: ["g", "h"], op: "to_visual" }] } });
  w.run("mode.visual", { line: 1 });
  w.type("g");
  w.type("h");
  w.type("2");
  w.type("l");
  assert.deepEqual(w.reported_keys(), ["visual_line:g h:0", "visual:l:2"]);
});

test("Escape from a visual mode goes to caret mode and reports nothing, and the Escape from caret mode reports the mode it ended in", () => {
  const w = world();
  w.run("mode.visual", { line: 0 });
  w.type("l", { repeat: true });
  w.type("q");
  w.type("l", { repeat: true });
  assert.deepEqual(w.reported_keys(), []);
  const escape = () => w.window.press(key_event("Escape", { target: w.shown.element, originalTarget: w.shown.element } as never));
  escape();
  assert.notEqual(w.core.mode_owner(w.win), undefined, "the mode goes to caret");
  assert.deepEqual(w.reported_keys(), [], "the web page records nothing for this Escape either");
  escape();
  assert.equal(w.core.mode_owner(w.win), undefined);
  assert.deepEqual(w.reported_keys(), ["caret:<Escape>:0"]);
});

test("Escape that only drops a waiting find reports no step, in any of the three modes", () => {
  for (const [mode, args] of [["mode.caret", {}], ["mode.visual", { line: 0 }], ["mode.visual", { line: 1 }]] as const) {
    const w = world();
    w.run(mode, args);
    w.type("f");
    w.window.press(key_event("Escape", { target: w.shown.element, originalTarget: w.shown.element } as never));
    assert.notEqual(w.core.mode_owner(w.win), undefined, "the mode stays");
    assert.deepEqual(w.reported_keys(), []);
  }
});

test("a find reports once, after its character lands, with the count typed before it, and a find a key that is no character drops reports nothing", () => {
  const w = world();
  w.run("mode.caret");
  w.type("f");
  assert.deepEqual(w.reported_keys(), [], "nothing before the character");
  w.type("x");
  w.type("3");
  w.type("t");
  w.type(" ");
  w.type("F");
  w.type("Enter");
  w.type(";");
  assert.deepEqual(w.reported_keys(), ["caret:f x:0", "caret:t <Space>:3", "caret:;:0"]);
});

test("a held find key reports the find its first repeat ran, as the find key was the first press", () => {
  const w = world();
  w.run("mode.caret");
  w.type("f");
  w.type("f", { repeat: true });
  w.type("f", { repeat: true });
  w.type("f", { repeat: true });
  assert.deepEqual(w.reported_keys(), ["caret:f f:0"], "a find started by a repeat is no first press");
});

test("a key that is typed without the recording or in a private window of another recording reports nothing", () => {
  for (const options of [{ records_keys: false }, { private_window: true }]) {
    const w = world(options);
    w.run("mode.caret");
    w.type("l");
    assert.deepEqual(w.reported(), []);
    assert.equal(w.shown.selection.calls.at(-1), "move forward character", "the key still runs");
  }
});

test("a replayed row runs the mode's op, takes the row of the live mode, and reports nothing", async () => {
  const w = world();
  w.run("mode.caret");
  w.shown.selection.calls.length = 0;
  assert.deepEqual(await w.replay("caret:l\nvisual:l\nvisual_line:l", 3), { ok: true });
  assert.deepEqual(w.shown.selection.calls, ["move forward character", "move forward character", "move forward character"]);
  assert.deepEqual(await w.replay("caret:v\nvisual:v\nvisual_line:v"), { ok: true }, "v starts visual mode");
  assert.deepEqual(await w.replay("visual:l\ncaret:l"), { ok: true });
  assert.deepEqual(await w.replay("visual:y\nvisual_line:y"), { ok: true });
  assert.deepEqual(w.reported(), []);
});

test("a replayed count above the typed maximum runs the op by the maximum", async () => {
  const w = world();
  w.run("mode.caret");
  w.shown.selection.calls.length = 0;
  assert.deepEqual(await w.replay("caret:l", 999999), { ok: true });
  assert.equal(w.shown.selection.calls.length, 99);
});

test("a replay in the wrong live mode refuses and runs nothing", async () => {
  const w = world();
  assert.deepEqual(await w.replay("visual:l"), { ok: false, error: "Not in visual mode" }, "no mode");
  w.run("mode.caret");
  w.shown.selection.calls.length = 0;
  assert.deepEqual(await w.replay("visual:l\nvisual_line:l"), { ok: false, error: "Not in visual mode" });
  assert.deepEqual(await w.replay("visual_line:y"), { ok: false, error: "Not in visual line mode" });
  assert.deepEqual(await w.replay("caret:y"), { ok: false, error: "The keys do not run here" }, "a visual op is no caret row");
  assert.deepEqual(w.shown.selection.calls, []);
});

test("the list key records nothing and a replay refuses it", async () => {
  const w = world({ caret_keys: { caret: [{ keys: ["l"], op: "char_forward" }, { keys: ["Q"], op: "which_key" }] } });
  Object.assign(w.core, { show_root_list: () => true });
  w.run("mode.caret");
  w.type("Q");
  w.type("l");
  assert.deepEqual(w.reported_keys(), ["caret:l:0"]);
  assert.deepEqual(await w.replay("caret:Q"), { ok: false, error: "The keys do not run here" });
});

test("a replay refuses keys that are no row of the table, such as a pending-character key, and the mode stays", async () => {
  const w = world();
  w.run("mode.caret");
  w.shown.selection.calls.length = 0;
  for (const rows of ["caret:f", "caret:f x y", "caret:f <Enter>", "caret:t", "caret:z z z", "caret:<ArrowLeft>", "caret"]) assert.equal((await w.replay(rows))?.ok, false, rows);
  assert.equal((await w.replay("caret:l", -1))?.ok, false);
  assert.equal((await w.replay("caret:l", 0, w.b.tab))?.ok, false, "a tab that is not shown");
  assert.deepEqual(w.shown.selection.calls, []);
  assert.equal(w.core.mode_owner(w.win), "visual");
});

test("a replayed find runs with the character and count of its row, ; after it repeats it, and the half-typed find before it is dropped", async () => {
  // x at 2 and 6, a space at 3.
  const w = world({ text: "abx dex x" });
  const node = (w.shown.document["body"] as { childNodes: { childNodes: unknown[] }[] }).childNodes[0]!.childNodes[0];
  const caret_at = (offset: number) => Object.assign(w.shown.selection, { rangeCount: 1, focusNode: node, focusOffset: offset });
  w.run("mode.caret");
  caret_at(0);
  w.type("f");
  assert.deepEqual(await w.replay("caret:f x", 2), { ok: true });
  assert.equal(w.shown.selection.focusOffset, 6, "the second x");
  caret_at(0);
  assert.deepEqual(await w.replay("caret:f <Space>"), { ok: true });
  assert.equal(w.shown.selection.focusOffset, 3, "the space");
  assert.deepEqual(await w.replay("caret:;"), { ok: true });
  assert.equal(w.shown.selection.focusOffset, 7, "; finds the next space");
  assert.deepEqual(w.reported(), []);
  w.type("l");
  assert.equal(w.shown.selection.focusOffset, 8, "the replay dropped the half-typed find, so l moves");
});
test("v i w records as two rows, i w by visual mode, and a replayed i w picks the word and then grows it", async () => {
  // "one two.three": two at 4-6, the dot at 7.
  const w = world({ text: "one two.three" });
  const node = (w.shown.document["body"] as { childNodes: { childNodes: unknown[] }[] }).childNodes[0]!.childNodes[0];
  const ends: number[][] = [];
  w.shown.selection.setBaseAndExtent = function (anchor: unknown, anchor_offset: number, focus: unknown, focus_offset: number) {
    Object.assign(this, { anchorNode: anchor, anchorOffset: anchor_offset, focusNode: focus, focusOffset: focus_offset });
    ends.push([anchor_offset, focus_offset]);
  };
  w.run("mode.caret");
  w.type("v");
  w.type("i");
  w.type("w");
  assert.deepEqual(w.reported_keys(), ["caret:v:0", "visual:i w:0"]);
  Object.assign(w.shown.selection, { rangeCount: 1, anchorNode: node, anchorOffset: 5, focusNode: node, focusOffset: 6 });
  ends.length = 0;
  assert.deepEqual(await w.replay("visual:i w\nvisual_line:i w"), { ok: true });
  assert.deepEqual(ends.at(-1), [4, 7], "iw takes two");
  assert.deepEqual(await w.replay("visual:i w\nvisual_line:i w", 2), { ok: true });
  assert.deepEqual(ends.at(-1), [4, 13], "a count of 2 grows by the dot and three");
  assert.deepEqual(await w.replay("caret:i w"), { ok: false, error: "Not in caret mode" });
});

test("a replayed 3iw on a one-letter word grows it by the count, as vim does", async () => {
  const w = world({ text: "a b c" });
  const node = (w.shown.document["body"] as { childNodes: { childNodes: unknown[] }[] }).childNodes[0]!.childNodes[0];
  const ends: number[][] = [];
  w.shown.selection.setBaseAndExtent = function (anchor: unknown, anchor_offset: number, focus: unknown, focus_offset: number) {
    Object.assign(this, { anchorNode: anchor, anchorOffset: anchor_offset, focusNode: focus, focusOffset: focus_offset });
    ends.push([anchor_offset, focus_offset]);
  };
  w.run("mode.caret");
  w.type("v");
  Object.assign(w.shown.selection, { rangeCount: 1, anchorNode: node, anchorOffset: 0, focusNode: node, focusOffset: 1 });
  assert.deepEqual(await w.replay("visual:i w\nvisual_line:i w", 3), { ok: true });
  assert.deepEqual(ends.at(-1), [0, 3], "a b");
});

test("a replayed Escape ends the mode, and a replayed row clears a half-typed prefix and count", async () => {
  const w = world();
  w.run("mode.caret");
  w.type("g");
  w.type("5");
  w.shown.selection.calls.length = 0;
  assert.deepEqual(await w.replay("caret:l"), { ok: true });
  assert.deepEqual(w.shown.selection.calls, ["move forward character"], "the typed prefix and count do not carry in");
  assert.deepEqual(await w.replay("caret:<Escape>"), { ok: true });
  assert.equal(w.core.mode_owner(w.win), undefined);
  assert.deepEqual(w.reported(), []);
});

test("a replayed Escape ends a visual mode in one step, as the web page's mode.escape does", async () => {
  const w = world();
  w.run("mode.visual", { line: 0 });
  assert.deepEqual(await w.replay("visual:<Escape>"), { ok: true });
  assert.equal(w.core.mode_owner(w.win), undefined);
});

test("a step for a mode no feature replays is still answered so the extension stops at the router", async () => {
  const w = world();
  assert.deepEqual(await w.replay("item:j"), { ok: false, error: MODE_REPLAY_NOT_HERE });
});
