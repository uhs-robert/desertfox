// The code editors: which hidden input stands in for its editor, and which element gives which root. The fakes answer `matches` and `closest` from the selector parts they are given.

import assert from "node:assert/strict";
import { test } from "node:test";
import { editor_root_of, hidden_input_box_of } from "../../src/content/editor_roots.ts";

type Fake = { localName: string; matches: (selector: string) => boolean; closest: (selector: string) => unknown };

const parts_of = (selector: string) => selector.split(",");

const root = { name: "root" };
const input_of = (matching: string[], in_root: unknown = root): Fake => ({
  localName: "textarea",
  matches: (selector) => parts_of(selector).some((part) => matching.includes(part)),
  closest: (selector) => (parts_of(selector).some((part) => [".CodeMirror", ".ace_editor", ".monaco-editor", ".cm-content"].includes(part)) ? in_root : null),
});
const as_element = (fake: Fake) => fake as unknown as Element;

test("the hidden input of Monaco, Ace and CodeMirror 5 gives its editor root", () => {
  for (const matching of [[".monaco-editor .inputarea"], [".ace_editor:not(.ace_autocomplete) .ace_text-input"], [".CodeMirror>div>textarea"]]) {
    assert.equal(hidden_input_box_of(as_element(input_of(matching))), root, matching[0]!);
  }
});

test("a find box, a plain textarea and a CodeMirror 6 content give no stand-in", () => {
  assert.equal(hidden_input_box_of(as_element(input_of([]))), null);
});

test("editor_root_of gives the closest root, or null outside an editor", () => {
  assert.equal(editor_root_of(as_element(input_of([]))), root);
  assert.equal(editor_root_of(as_element(input_of([], null))), null);
});

test("the content of CodeMirror 6 is a root, and the search box beside it in `.cm-editor` is in no editor", () => {
  const inside = (name: string) => ({ closest: (selector: string) => (parts_of(selector).includes(name) ? root : null) }) as unknown as Element;
  assert.equal(editor_root_of(inside(".cm-content")), root);
  assert.equal(editor_root_of(inside(".cm-editor")), null);
});
