// From a focused element to its editor root and the adapter of its kind.

import assert from "node:assert/strict";
import { test } from "node:test";
import { ace } from "../../src/content/vim_editor/ace.ts";
import { cm5 } from "../../src/content/vim_editor/cm5.ts";
import { cm6 } from "../../src/content/vim_editor/cm6.ts";
import { editor_of } from "../../src/content/vim_editor/find.ts";
import { monaco } from "../../src/content/vim_editor/monaco.ts";

const in_root = (name: string) => {
  const root = { matches: (selector: string) => selector === name };
  return { root, element: { matches: () => false, closest: (selector: string) => (selector.split(",").includes(name) ? root : null) } as unknown as Element };
};
const outside = { matches: () => false, closest: () => null } as unknown as Element;

test("a field inside a CodeMirror 5, Ace or Monaco root finds the root and the adapter of its kind", () => {
  for (const [name, adapter] of [[".CodeMirror", cm5], [".ace_editor", ace], [".monaco-editor", monaco]] as const) {
    const { root, element } = in_root(name);
    const found = editor_of(element);
    assert.equal(found?.root, root, name);
    assert.equal(found?.adapter, adapter as unknown, name);
  }
});

test("the content of CodeMirror 6 is its own root, and a field that a widget draws inside it is in no editor", () => {
  const content = { closest: (selector: string) => (selector.split(",").includes(".cm-content") ? content : null), matches: (selector: string) => selector === ".cm-content" } as unknown as Element;
  assert.equal(editor_of(content)?.root, content);
  assert.equal(editor_of(content)?.adapter, cm6 as unknown);
  assert.equal(editor_of({ matches: () => false, closest: () => content } as unknown as Element), undefined);
});

test("a field outside any editor and nothing focused find none", () => {
  assert.equal(editor_of(outside), undefined);
  assert.equal(editor_of(null), undefined);
});
