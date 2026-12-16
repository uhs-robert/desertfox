// The box of a contenteditable host: a range with no DOM point refuses the edit and runs no editing command, and a pre-wrap empty line has a point.

import assert from "node:assert/strict";
import { test } from "node:test";
import { create_rich_box, run_command } from "../../src/content/vim_rich/box.ts";

const commands: string[] = [];
const selected: unknown[][] = [];
const refuse: string[] = [];
Object.assign(globalThis, {
  MutationObserver: class {
    observe() {}
    takeRecords() {
      return [];
    }
  },
  getSelection: () => ({ anchorNode: null, focusNode: null, setBaseAndExtent: (...args: unknown[]) => selected.push(args) }),
  getComputedStyle: () => ({ display: "block", whiteSpace: "pre-wrap" }),
  document: { execCommand: (name: string) => (commands.push(name), !refuse.includes(name)) },
});

const text_node = (data: string) => ({ nodeType: 3, data });
const host_with = (data: string) => {
  const text = text_node(data);
  return { host: { nodeType: 1, localName: "div", childNodes: [text], contains: () => true, getAttribute: () => null } as unknown as HTMLElement, text };
};

test("a range with no DOM point throws nothing and the edit runs no command", () => {
  commands.length = 0;
  const { host } = host_with("ab");
  const box = create_rich_box(host);
  box.setSelectionRange(5, 6);
  assert.equal(box.stale_, true);
  assert.equal(run_command(host, box, "insertText", "x"), false);
  assert.equal(run_command(host, box, "delete"), false);
  assert.deepEqual(commands, []);
});

test("an empty line between two line feeds of preformatted text has a point, so the range is placed", () => {
  commands.length = 0;
  selected.length = 0;
  const { host, text } = host_with("a\n\nb");
  const box = create_rich_box(host);
  assert.equal(box.value, "a\n\nb");
  box.setSelectionRange(2, 2);
  assert.equal(box.stale_, false);
  assert.deepEqual(selected[0], [text, 2, text, 2]);
});

test("a multiline insert stops at the first command the page refuses", () => {
  commands.length = 0;
  refuse.push("insertText");
  const { host } = host_with("ab");
  const box = create_rich_box(host);
  assert.equal(run_command(host, box, "insertText", "x\ny"), false);
  refuse.length = 0;
  assert.deepEqual(commands, ["insertText"]);
});

// A box whose selection the test sets, and a log of each selection and command in order.
function span_box(value: string, start: number, end: number, log: string[]) {
  return {
    value,
    selectionStart: start,
    selectionEnd: end,
    stale_: false,
    setSelectionRange: (from: number, to: number) => log.push(`select ${from}-${to}`),
  } as unknown as ReturnType<typeof create_rich_box>;
}

function run_logged(box: ReturnType<typeof create_rich_box>, text: string, log: string[]): boolean {
  const document_ = (globalThis as unknown as { document: { execCommand: (...args: unknown[]) => boolean } }).document;
  const original = document_.execCommand;
  document_.execCommand = (name, _ui, data) => (log.push(data === undefined ? `${name}` : `${name} ${JSON.stringify(data)}`), true);
  try {
    return run_command({} as HTMLElement, box, "insertText", text);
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

test("a change that keeps the row count but moves the edge of a surrogate pair does not split it", () => {
  const log: string[] = [];
  const box = span_box("a\u{1f600}\nb", 0, 5, log);
  assert.equal(run_logged(box, "a\u{1f601}\nb", log), true);
  assert.deepEqual(log, ["select 1-3", 'insertText "\u{1f601}"']);
});

test("an edit that changes the row count keeps the one spanning insert", () => {
  const log: string[] = [];
  const box = span_box("ab\ncd", 0, 5, log);
  assert.equal(run_logged(box, "x\ny\nz", log), true);
  assert.deepEqual(log, ['insertText "x"', "insertParagraph", 'insertText "y"', "insertParagraph", 'insertText "z"']);
});

test("a row the page refuses stops the walk and answers false", () => {
  const log: string[] = [];
  const box = span_box("ab\ncd", 0, 5, log);
  (box as unknown as { stale_: boolean }).stale_ = true;
  assert.equal(run_logged(box, "xb\ncd", log), false);
});
