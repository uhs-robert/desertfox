// From a focused element to its editor root.

import assert from "node:assert/strict";
import { test } from "node:test";
import { editor_of } from "../../src/content/vim_editor/find.ts";

const root = {};
const in_root = { closest: (selector: string) => (selector === ".CodeMirror" ? root : null) } as unknown as Element;
const outside = { closest: () => null } as unknown as Element;

test("a field inside a CodeMirror root finds the root", () => {
  assert.deepEqual(editor_of(in_root), { kind: "cm5", root });
});

test("a field outside any editor and nothing focused find none", () => {
  assert.equal(editor_of(outside), undefined);
  assert.equal(editor_of(null), undefined);
});
