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
