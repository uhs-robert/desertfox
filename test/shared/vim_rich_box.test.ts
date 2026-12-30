// The box of a contenteditable host: a range with no DOM point refuses the edit and runs no editing command, and a pre-wrap empty line has a point.

import assert from "node:assert/strict";
import { test } from "node:test";
import { create_rich_box, run_command } from "../../src/shared/vim_rich/box.ts";

const commands: string[] = [];
type Change = { type: "childList" | "characterData" | "attributes"; target: unknown };
const changes: Change[] = [];
const observing = new Set<object>();
const selected: unknown[][] = [];
let selected_by: (from: number, to: number) => void = () => {};
// The flat index of each `<br>` of the host in `run_logged`, and whether the last selection holds one.
let breaks: number[] = [];
let holds_break: (at: number) => boolean = () => false;
const refuse: string[] = [];
// A keydown as the page sees it: the init fields and the page's `preventDefault`.
class FakeKey {
  defaultPrevented = false;
  constructor(_type: string, init: KeyboardEventInit) {
    Object.assign(this, init);
  }
  preventDefault(): void {
    this.defaultPrevented = true;
  }
}

// The window the box works against, with only the members it reads.
const win = {
  // Each observer has a queue of its own, and hears of attributes only when it asked for them.
  MutationObserver: class {
    at = 0;
    attributes = false;
    observe(_host: unknown, options: MutationObserverInit) {
      [this.at, this.attributes] = [changes.length, !!options.attributes];
      observing.add(this);
    }
    disconnect() {
      observing.delete(this);
    }
    takeRecords() {
      const taken = changes.slice(this.at).filter(({ type }) => type !== "attributes" || this.attributes);
      this.at = changes.length;
      return taken;
    }
  },
  getSelection: () => ({ anchorNode: null, focusNode: null, setBaseAndExtent: (...args: unknown[]) => (selected.push(args), selected_by(args[1] as number, args[3] as number)), containsNode: ({ at }: { at: number }) => holds_break(at) }),
  getComputedStyle: () => ({ display: "block", whiteSpace: "pre-wrap" }),
  document: { execCommand: (name: string) => (commands.push(name), !refuse.includes(name)) },
  // The Ctrl key tests run as on Linux, whatever the host: on a Mac the redo key is Cmd+Shift+Z.
  navigator: { platform: "Linux x86_64" },
  KeyboardEvent: FakeKey,
} as unknown as Window & typeof globalThis;

const text_node = (data: string) => ({ nodeType: 3, data });
const host_with = (data: string) => {
  const text = text_node(data);
  return { host: { nodeType: 1, localName: "div", childNodes: [text], querySelectorAll: () => [], contains: (node: unknown) => !!node, closest: () => null, getAttribute: () => null } as unknown as HTMLElement, text };
};

test("a range with no DOM point throws nothing and the edit runs no command", () => {
  commands.length = 0;
  const { host } = host_with("ab");
  const box = create_rich_box(win, host);
  box.setSelectionRange(5, 6);
  assert.equal(box.stale_, true);
  assert.equal(run_command(win, host, box, "insertText", "x"), false);
  assert.equal(run_command(win, host, box, "delete"), false);
  assert.deepEqual(commands, []);
});

test("an empty line between two line feeds of preformatted text has a point, so the range is placed", () => {
  commands.length = 0;
  selected.length = 0;
  const { host, text } = host_with("a\n\nb");
  const box = create_rich_box(win, host);
  assert.equal(box.value, "a\n\nb");
  box.setSelectionRange(2, 2);
  assert.equal(box.stale_, false);
  assert.deepEqual(selected[0], [text, 2, text, 2]);
});

test("a multiline insert stops at the first command the page refuses", () => {
  commands.length = 0;
  refuse.push("insertText");
  const { host } = host_with("ab");
  const box = create_rich_box(win, host);
  assert.equal(run_command(win, host, box, "insertText", "x\ny"), false);
  refuse.length = 0;
  assert.deepEqual(commands, ["insertText"]);
});

// A box whose selection the test sets, and a log of each selection and command in order. A DOM point is a flat index in one text node that no command changes.
function span_box(value: string, start: number, end: number, log: string[]) {
  const node = { nodeType: 3, data: value, length: value.length };
  const setSelectionRange = (from: number, to: number) => log.push(`select ${from}-${to}`);
  selected_by = (from, to) => {
    log.push(`select ${from}-${to}`);
    holds_break = (at) => at >= from && at < to;
  };
  return { value, selectionStart: start, selectionEnd: end, stale_: false, edge_at_: (offset: number) => ({ node, offset }), setSelectionRange } as unknown as ReturnType<typeof create_rich_box>;
}

// `refuse_at` is the 1-based command the page refuses, none by default.
function run_logged(box: ReturnType<typeof create_rich_box>, text: string, log: string[], refuse_at = 0): boolean {
  const document_ = win.document as unknown as { execCommand: (...args: unknown[]) => boolean };
  const original = document_.execCommand;
  let ran = 0;
  document_.execCommand = (name, _ui, data) => (log.push(data === undefined ? `${name}` : `${name} ${JSON.stringify(data)}`), ++ran !== refuse_at);
  try {
    return run_command(win, { contains: () => true, closest: () => null, childNodes: { length: box.value.length + 1 }, querySelectorAll: () => breaks.map((at) => ({ at })) } as unknown as HTMLElement, box, "insertText", text);
  } finally {
    document_.execCommand = original;
  }
}

test("an edit over rows that keeps the row count lands one command per changed row, last row first, with only the changed text", () => {
  const log: string[] = [];
  // Block over columns 1-2 of three rows: "abcd", "efgh", "ijkl".
  const box = span_box("abcd\nefgh\nijkl", 0, 14, log);
  assert.equal(run_logged(box, "ad\neh\nil", log), true);
  assert.deepEqual(log, ["select 11-13", "delete", "select 6-8", "delete", "select 1-3", "delete"]);
});

test("a row that does not change gets no command, and a pure insertion selects nothing to replace", () => {
  const log: string[] = [];
  const box = span_box("ab\ncd\nef", 0, 8, log);
  assert.equal(run_logged(box, "ab\ncXd\nef", log), true);
  assert.deepEqual(log, ["select 4-4", 'insertText "X"']);
});

test("an edit that changes the row count keeps the one spanning insert", () => {
  const log: string[] = [];
  const box = span_box("ab\ncd", 0, 5, log);
  assert.equal(run_logged(box, "x\ny\nz", log), true);
  assert.deepEqual(log, ["select 0-5", 'insertText "x"', "insertParagraph", 'insertText "y"', "insertParagraph", 'insertText "z"']);
});

test("a row the page refuses stops the walk: the rows below stay edited and the rows above are not touched", () => {
  const log: string[] = [];
  const box = span_box("abcd\nefgh\nijkl", 0, 14, log);
  assert.equal(run_logged(box, "ad\neh\nil", log, 2), false);
  assert.deepEqual(log, ["select 11-13", "delete", "select 6-8", "delete"]);
});

test("a stale selection on a later row stops the walk before its command", () => {
  const log: string[] = [];
  const box = span_box("abcd\nefgh", 0, 9, log);
  // No point stands for the second row, so the box is asked, and it finds none either.
  box.edge_at_ = () => undefined;
  box.setSelectionRange = (from: number, to: number) => (log.push(`select ${from}-${to}`), Object.assign(box, { stale_: log.length > 2 }), undefined);
  assert.equal(run_logged(box, "ad\neh", log), false);
  assert.deepEqual(log, ["select 6-8", "delete", "select 1-3"]);
});

test("a row cut never lands inside a surrogate pair: one emoji over another that shares its high surrogate replaces the whole pair", () => {
  const log: string[] = [];
  const box = span_box("a\u{1f600}b\nc", 0, 6, log);
  assert.equal(run_logged(box, "a\u{1f601}b\nc", log), true);
  assert.deepEqual(log, ["select 1-3", 'insertText "\u{1f601}"']);
});

test("a tail that would start inside a pair is cut at the pair", () => {
  const log: string[] = [];
  // The two emoji share their low surrogate (U+DE00 here), so the common tail would start in the middle of the pair.
  const box = span_box("a\u{1f600}\nc", 0, 5, log);
  assert.equal(run_logged(box, "a\u{1f200}\nc", log), true);
  assert.deepEqual(log, ["select 1-3", 'insertText "\u{1f200}"']);
});

test("rows with bold ab then italic cd, and a chip then efg: deleting column 1 selects only that character in each row", () => {
  const log: string[] = [];
  // The flat text of the two rows. The chip is one placeholder character, and a mark boundary is no character.
  const box = span_box("abcd\n\uFFFCefg", 0, 9, log);
  assert.equal(run_logged(box, "acd\n\uFFFCfg", log), true);
  assert.deepEqual(log, ["select 6-7", "delete", "select 1-2", "delete"], "no range holds the chip, or the edge of the bold and italic runs");
});

test("a shift of one row that holds a chip inserts only the new blanks and leaves the chip alone", () => {
  const log: string[] = [];
  const box = span_box("  \uFFFCefg", 0, 6, log);
  assert.equal(run_logged(box, "      \uFFFCefg", log), true);
  assert.deepEqual(log, ["select 2-2", 'insertText "    "']);
});

test("an edit that only prefixes each row (the same row count) inserts at each row start and touches nothing else", () => {
  const log: string[] = [];
  const box = span_box("ab\ncd", 0, 5, log);
  assert.equal(run_logged(box, "  ab\n  cd", log), true);
  assert.deepEqual(log, ["select 3-3", 'insertText "  "', "select 0-0", 'insertText "  "']);
});

test("edge_at_ gives the DOM point of a flat index, and none past the text", () => {
  const { host, text } = host_with("abcd");
  const box = create_rich_box(win, host);
  assert.deepEqual(box.edge_at_(2), { node: text, offset: 2, block: host });
  assert.equal(box.edge_at_(9), undefined);
});

// An editor with its own history that takes only the keys in `binds`, as Quill on Linux binds redo only to Ctrl+Shift+Z, and changes its text for them. It takes the keys in `swallows` and does nothing with them, and changes only its markup for the keys in `formats`. With `changes_on_key` a page around it changes the text of the host at every key, and with `marks_on_key` an attribute of the host itself. `root` is the marker of the editor.
type EditorHost = { binds?: string[]; swallows?: string[]; formats?: Record<string, Change["type"]>; changes_on_key?: boolean; marks_on_key?: boolean; root?: string };
function editor_host(keys: string[], { binds = [], swallows = [], formats = {}, changes_on_key, marks_on_key, root = ".ql-editor" }: EditorHost) {
  const text = { value: "before" };
  const child = {};
  const host: HTMLElement = {
    closest: (selectors: string) => (selectors.split(",").includes(root) ? {} : null),
    dispatchEvent: (key: FakeKey & KeyboardEventInit) => {
      const name = `${key.ctrlKey ? "C-" : ""}${key.shiftKey ? "S-" : ""}${key.key}`;
      keys.push(name);
      if (changes_on_key) changes.push({ type: "childList", target: child });
      if (marks_on_key) changes.push({ type: "attributes", target: host });
      if (swallows.includes(name)) key.preventDefault();
      if (binds.includes(name)) {
        key.preventDefault();
        text.value = "after";
        changes.push({ type: "characterData", target: child });
      }
      if (formats[name]) {
        key.preventDefault();
        changes.push({ type: formats[name], target: child });
      }
      return true;
    },
  } as unknown as HTMLElement;
  const box = { get value() { return text.value; } } as unknown as ReturnType<typeof create_rich_box>;
  return { host, box };
}

test("the undo and redo keys carry the legacy key code, which Quill 1 reads", () => {
  const codes: (number | undefined)[] = [];
  const host = { closest: () => ({}), dispatchEvent: (key: KeyboardEventInit) => codes.push(key.keyCode) } as unknown as HTMLElement;
  const { box } = editor_host([], {});
  run_command(win, host, box, "undo");
  run_command(win, host, box, "redo");
  assert.deepEqual(codes, [90, 90]);
  codes.length = 0;
  run_command(win, { ...host, closest: () => null } as unknown as HTMLElement, box, "redo");
  assert.deepEqual(codes, [89, 90]);
});

test("a redo that Ctrl+Y does not take goes to Ctrl+Shift+Z, which is the only key for Quill, and one Ctrl+Y takes sends nothing more", () => {
  const quill_keys: string[] = [];
  const quill = editor_host(quill_keys, { binds: ["C-S-Z"] });
  assert.equal(run_command(win, quill.host, quill.box, "redo"), true);
  assert.deepEqual(quill_keys, ["C-S-Z"]);
  const shift_keys: string[] = [];
  const shift = editor_host(shift_keys, { binds: ["C-S-Z"], root: ".ProseMirror" });
  assert.equal(run_command(win, shift.host, shift.box, "redo"), true);
  assert.deepEqual(shift_keys, ["C-y", "C-S-Z"]);
  const prose_keys: string[] = [];
  const prose = editor_host(prose_keys, { binds: ["C-y"], root: ".ProseMirror" });
  assert.equal(run_command(win, prose.host, prose.box, "redo"), true);
  assert.deepEqual(prose_keys, ["C-y"]);
  const undo_keys: string[] = [];
  const none = editor_host(undo_keys, {});
  assert.equal(run_command(win, none.host, none.box, "undo"), false);
  assert.deepEqual(undo_keys, ["C-z"], "an undo has no second key");
});

test("a Ctrl+Y that a handler takes but that changes nothing still goes on to Ctrl+Shift+Z", () => {
  const keys: string[] = [];
  const editor = editor_host(keys, { binds: ["C-S-Z"], swallows: ["C-y"], root: ".ProseMirror" });
  assert.equal(run_command(win, editor.host, editor.box, "redo"), true);
  assert.deepEqual(keys, ["C-y", "C-S-Z"]);
});

test("a redo by Ctrl+Y that only formats is the whole redo, so the step after it stays", () => {
  for (const root of [".ProseMirror", "none"]) {
    const keys: string[] = [];
    const bold = editor_host(keys, { formats: { "C-y": "childList" }, binds: ["C-S-Z"], root });
    assert.equal(run_command(win, bold.host, bold.box, "redo"), true, root);
    assert.deepEqual(keys, ["C-y"], root);
    assert.equal(bold.box.value, "before", root);
  }
});

test("a page that changes itself on every key does not keep a redo from its key", () => {
  // Quill, also where the page takes Ctrl+Y for itself, and an editor that binds Ctrl+Shift+Z alone.
  for (const [root, swallows] of [[".ql-editor", []], [".ql-editor", ["C-y"]], [".ProseMirror", []]] as const) {
    const noisy = editor_host([], { changes_on_key: true, marks_on_key: true, binds: ["C-S-Z"], swallows: [...swallows], root });
    assert.equal(run_command(win, noisy.host, noisy.box, "redo"), true, root);
    assert.equal(noisy.box.value, "after", root);
  }
});

test("an attribute of the editor's own root is no step", () => {
  const keys: string[] = [];
  const marked = editor_host(keys, { marks_on_key: true, swallows: ["C-z", "C-y", "C-S-Z"], root: ".ProseMirror" });
  assert.equal(run_command(win, marked.host, marked.box, "undo"), false);
  assert.equal(run_command(win, marked.host, marked.box, "redo"), false);
  assert.deepEqual(keys, ["C-z", "C-y", "C-S-Z"]);
});

test("a step that only formats is a step, and a key nobody takes is none", () => {
  for (const type of ["childList", "attributes"] as const) {
    const bold = editor_host([], { formats: { "C-z": type, "C-S-Z": type } });
    assert.equal(run_command(win, bold.host, bold.box, "undo"), true, type);
    assert.equal(run_command(win, bold.host, bold.box, "redo"), true, type);
    assert.equal(bold.box.value, "before");
  }
  const none = editor_host([], {});
  assert.equal(run_command(win, none.host, none.box, "undo"), false);
});

test("an undo or redo leaves no observer on the editor", () => {
  const editor = editor_host([], { binds: ["C-z"] });
  const before = observing.size;
  run_command(win, editor.host, editor.box, "undo");
  run_command(win, editor.host, editor.box, "redo");
  assert.equal(observing.size, before);
});

test("a key an editor takes at the end of its history and changes nothing for is no step", () => {
  const quill = editor_host([], { swallows: ["C-z", "C-S-Z"] });
  assert.equal(run_command(win, quill.host, quill.box, "undo"), false);
  assert.equal(run_command(win, quill.host, quill.box, "redo"), false);
});

test("what the page changes on a key that no handler takes is not credited to the next key", () => {
  // Ctrl+Y is not taken and the page changes for it, then Ctrl+Shift+Z is taken with nothing to redo.
  const keys: string[] = [];
  const echo = editor_host(keys, { changes_on_key: true, root: ".ProseMirror" });
  const dispatch = echo.host.dispatchEvent;
  let pressed = 0;
  echo.host.dispatchEvent = (event) => {
    if (++pressed === 1) return dispatch(event);
    event.preventDefault();
    return true;
  };
  assert.equal(run_command(win, echo.host, echo.box, "redo"), false);
});

test("on a bare host that changes on every key the browser's undo still runs, and its answer stands", () => {
  const bare = editor_host([], { changes_on_key: true, root: "none" });
  commands.length = 0;
  assert.equal(run_command(win, bare.host, bare.box, "undo"), true);
  assert.deepEqual(commands, ["undo"]);
});

test("Lexical, Draft.js and an editor that is not listed can draw after the key, so a key they take is a step although nothing shows yet", () => {
  for (const root of ["[data-lexical-editor]", ".DraftEditor-root", "none"]) {
    const late = editor_host([], { swallows: ["C-z", "C-y", "C-S-Z"], root });
    assert.equal(run_command(win, late.host, late.box, "undo"), true, root);
    assert.equal(run_command(win, late.host, late.box, "redo"), true, root);
  }
});

test("an editor that is not listed counts as one with its own history once it takes an undo key, and its cuts then count no steps", () => {
  const { host } = host_with("abcd");
  let takes = false;
  Object.assign(host, { closest: () => null, dispatchEvent: (event: Event) => (takes && event.preventDefault(), true) });
  const box = create_rich_box(win, host);
  box.landed_cuts_ = 3;
  run_command(win, host, box, "undo");
  assert.deepEqual([box.own_history_, box.landed_cuts_], [false, 3], "the browser took it");
  takes = true;
  run_command(win, host, box, "undo");
  assert.deepEqual([box.own_history_, box.landed_cuts_], [true, 0]);
});

test("the history key follows the window's platform, not the global navigator", () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "navigator")!;
  Object.defineProperty(globalThis, "navigator", { value: { platform: "MacIntel" }, configurable: true });
  try {
    const keys: string[] = [];
    const prose = editor_host(keys, { binds: ["C-y"], root: ".ProseMirror" });
    assert.equal(run_command(win, prose.host, prose.box, "redo"), true);
    assert.deepEqual(keys, ["C-y"], "the fake window says Linux, so redo is Ctrl+Y");
  } finally {
    Object.defineProperty(globalThis, "navigator", original);
  }
});

test("the last row of a block is emptied before its new text goes in, and any other row is not", () => {
  const block = { localName: "div", closest: () => null };
  const other = { ...block };
  const lands = (value: string, start: number, end: number, text: string, block_at: (offset: number) => unknown) => {
    const log: string[] = [];
    const box = span_box(value, start, end, log);
    const node = { nodeType: 3, data: value, length: value.length };
    box.edge_at_ = ((offset: number) => (offset < 0 || offset > value.length ? undefined : { node, offset, block: block_at(offset) })) as never;
    assert.equal(run_logged(box, text, log), true);
    return log.filter((line) => !line.startsWith("select"));
  };
  assert.deepEqual(lands("one\ntwo", 4, 7, "---", () => block), ["delete", 'insertText "---"']);
  assert.deepEqual(lands("one\ntwo\nz", 4, 7, "---", (at) => (at < 8 ? block : other)), ["delete", 'insertText "---"']);
  assert.deepEqual(lands("one\ntwo\nz", 4, 7, "---", () => block), ['insertText "---"']);
  assert.deepEqual(lands("one\ntwo", 4, 7, "---", (at) => (at < 4 ? other : block)), ['insertText "---"']);
  assert.deepEqual(lands("two", 0, 3, "---", () => block), ['insertText "---"']);
  assert.deepEqual(lands("one\n", 4, 4, "---", () => block), ['insertText "---"']);
  // The row above ends in a `<br>` in each of these, and the last row has one of its own.
  breaks = [3, 7];
  assert.deepEqual(lands("one\ntwo", 4, 7, "---", () => block), ['insertText "---"']);
  assert.deepEqual(lands("one\ntwo\nz", 4, 7, "---", (at) => (at < 8 ? block : other)), ['insertText "---"']);
  breaks = [3];
  assert.deepEqual(lands("one\ntwo", 4, 7, "---", () => block), ["delete", 'insertText "---"']);
  breaks = [];
});

test("rows that run from the last row of one block into the next block are typed over in one edit", () => {
  const block = { localName: "p", closest: () => null, parentNode: null };
  const next = { ...block };
  const value = "one\ntwo\nx\ny";
  const log: string[] = [];
  const box = span_box(value, 4, 9, log);
  box.edge_at_ = ((offset: number) => ({ node: { nodeType: 3, data: value, length: value.length }, offset, block: offset < 8 ? block : next })) as never;
  assert.equal(run_logged(box, "one", log), true);
  assert.deepEqual(log, ["select 4-9", 'insertText "one"']);
});

// A page for the scroll to the caret: elements with a place in the window, and a log of what scrolled. The caret is drawn at `caret_top`.
function scroll_page(caret_top: number) {
  const scrolled: string[] = [];
  const element = (name: string, style: Record<string, string>, { top = 0, height = 600, parent = null as unknown, children = [{ nodeType: 3, data: "a" }] as unknown[] } = {}) => ({
    nodeType: 1,
    localName: "div",
    childNodes: children,
    parentElement: parent,
    style: { display: "block", whiteSpace: "pre-wrap", overflowX: "visible", overflowY: "visible", position: "static", ...style },
    clientTop: 0,
    clientLeft: 0,
    clientWidth: 800,
    clientHeight: height,
    scrollTop: 0,
    scrollLeft: 0,
    contains: () => true,
    closest: () => null,
    getAttribute: () => null,
    getRootNode: () => ({}),
    getBoundingClientRect: () => ({ left: 0, right: 800, top, bottom: top + height }),
    scrollBy: () => void scrolled.push(name),
  });
  const root = element("root", {});
  const reveal = (host: object, scrollingElement: object = root) => {
    const caret = { left: 10, right: 18, top: caret_top, bottom: caret_top + 16, width: 8 };
    const page_win = {
      ...win,
      getComputedStyle: (of: { style: unknown }) => of.style,
      scrollBy: () => void scrolled.push("window"),
      document: { documentElement: root, scrollingElement, createRange: () => ({ setStart() {}, setEnd() {}, getClientRects: () => ((host as { childNodes: { nodeType: number }[] }).childNodes[0]!.nodeType === 3 ? [caret] : []) }) },
    } as unknown as Window & typeof globalThis;
    create_rich_box(page_win, host as unknown as HTMLElement).reveal_!(0);
    return scrolled.splice(0);
  };
  return { element, root, reveal };
}

test("the scroll to the caret throws nothing in a box that holds only a comment", () => {
  const { element, root, reveal } = scroll_page(100);
  const host = element("host", {}, { parent: root, children: [{ nodeType: 8 }] });
  assert.deepEqual(reveal(host), []);
});

test("a scroller that does not move the box is not scrolled for its caret", () => {
  const { element, root, reveal } = scroll_page(500);
  const scroller = element("scroller", { overflowY: "auto" }, { height: 200, parent: root });
  assert.deepEqual(reveal(element("host", {}, { parent: scroller })), ["scroller"]);
  assert.deepEqual(reveal(element("host", { position: "fixed" }, { parent: scroller })), []);
  assert.deepEqual(reveal(element("host", { position: "absolute" }, { parent: scroller })), []);
});

test("the body that scrolls a quirks-mode page is left to the page step", () => {
  const { element, root, reveal } = scroll_page(100);
  // The body's rectangle is the whole page, scrolled far up, and its client height is the window's.
  const body = element("body", { overflowY: "auto" }, { top: -1500, height: 600, parent: root });
  assert.deepEqual(reveal(element("host", {}, { parent: body }), body), []);
});

test("a box counts the edits in the other boxes of the page and none of its own", () => {
  const [first, second] = [host_with("a"), host_with("b")].map(({ host }) => create_rich_box(win, Object.assign(host, { closest: () => null })));
  const [began, other_began] = [first!.turn_, second!.turn_];
  first!.count_edit_();
  first!.count_edit_();
  second!.count_edit_();
  assert.deepEqual([first!.turn_ - began, second!.turn_ - other_began], [1, 2]);
});

test("an undo is broken off where it changes a bare box, fires no input event and leaves no selection", () => {
  const document_ = win.document as unknown as { execCommand: (name: string) => boolean };
  const { execCommand } = document_;
  const { getSelection } = win;
  // What the page's undo does: change the text, fire `input`, keep a selection.
  const undo_of = (changes_text: boolean, fires_input: boolean, keeps_selection: boolean) => {
    const { host } = host_with("ab");
    const box = create_rich_box(win, Object.assign(host, { closest: () => null, dispatchEvent: () => true }));
    document_.execCommand = () => {
      if (changes_text) changes.push({ type: "childList", target: {} });
      if (fires_input) box.count_edit_();
      return true;
    };
    win.getSelection = () => ({ ...getSelection.call(win)!, rangeCount: keeps_selection ? 1 : 0 });
    return [run_command(win, host, box, "undo"), !!box.undo_broke_off_];
  };
  try {
    assert.deepEqual(undo_of(true, false, false), [false, true]);
    assert.deepEqual(undo_of(true, true, false), [true, false]);
    // A page that writes its own box as it undoes.
    assert.deepEqual(undo_of(true, false, true), [true, false]);
    // The end of the history, in a box that lost its selection before.
    assert.deepEqual(undo_of(false, false, false), [true, false]);
  } finally {
    Object.assign(document_, { execCommand });
    win.getSelection = getSelection;
  }
});

test("a step on nodes that the page took out is passed, with the selection set again, and an undo that belongs to another box runs no command", async () => {
  const { after_edit, before_edit } = await import("../../src/shared/vim_rich/edit_order.ts");
  const document_ = win.document as unknown as { execCommand: (name: string) => boolean };
  const { execCommand } = document_;
  const { getSelection } = win;
  const [here, there] = ["ab", "cd"].map((text) => {
    const { host } = host_with(text);
    Object.assign(host, { isConnected: true, innerHTML: text, closest: () => null, dispatchEvent: () => true });
    return { host, box: create_rich_box(win, host) };
  }) as [{ host: HTMLElement; box: ReturnType<typeof create_rich_box> }, { host: HTMLElement; box: ReturnType<typeof create_rich_box> }];
  const edit = ({ box }: typeof here, node: { isConnected: boolean }) => (before_edit(box), after_edit(box, "deleteContentForward", node as unknown as Node));
  const sent = { isConnected: true };
  const caret = { node: "caret" };
  let has_selection = true;
  let steps: ("dead" | "live")[] = [];
  let taken = 0;
  win.getSelection = () => ({ ...getSelection.call(win)!, anchorNode: has_selection ? caret : null, anchorOffset: 1, get rangeCount() { return Number(has_selection); }, collapse: (node: unknown) => (has_selection = node === caret) }) as unknown as Selection;
  document_.execCommand = () => {
    if (!has_selection || !steps.length) return false;
    taken++;
    if (steps.pop() === "dead") return !(has_selection = false);
    changes.push({ type: "childList", target: {} });
    after_edit(here.box, "historyUndo", null);
    return true;
  };
  try {
    edit(here, { isConnected: true });
    edit(there, sent);
    steps = ["live", "dead", "dead"];
    assert.equal(run_command(win, here.host, here.box, "undo"), false);
    assert.deepEqual([here.box.refusal_, taken], ["Edits in another box are in the way", 0]);
    sent.isConnected = false;
    assert.equal(run_command(win, there.host, there.box, "undo"), false);
    assert.deepEqual([there.box.refusal_, taken], ["", 0]);
    assert.equal(run_command(win, here.host, here.box, "undo"), true);
    assert.deepEqual([taken, has_selection, here.box.undo_broke_off_], [3, true, false]);
  } finally {
    Object.assign(document_, { execCommand });
    win.getSelection = getSelection;
  }
});

test("a command that throws, as in an XHTML page, leaves the next typing to the user", async () => {
  const { own_edit } = await import("../../src/shared/vim_rich/edit_order.ts");
  const document_ = win.document as unknown as { execCommand: () => boolean };
  const { execCommand } = document_;
  const { host } = host_with("ab");
  Object.assign(host, { closest: () => null, dispatchEvent: () => true });
  document_.execCommand = () => {
    assert.ok(own_edit.is_on_);
    throw new Error("InvalidStateError");
  };
  try {
    assert.throws(() => run_command(win, host, create_rich_box(win, host), "undo"), /InvalidStateError/);
    assert.equal(own_edit.is_on_, false);
  } finally {
    document_.execCommand = execCommand;
  }
});
