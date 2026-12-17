// Which focused elements take vim mode: a contenteditable host (`true` or `plaintext-only`) does, a child of one and a `contenteditable=false` element do not, and the roots of code editors with no adapter keep their hosts out.

import assert from "node:assert/strict";
import { test } from "node:test";

class FakeTextarea {}
class FakeInput {}
Object.assign(globalThis, { HTMLTextAreaElement: FakeTextarea, HTMLInputElement: FakeInput, getComputedStyle: () => ({ direction: "ltr" }) });
const { takes_vim_mode } = await import("../../src/content/editable.ts");

const host = (init: { editable?: boolean; parent_editable?: boolean; roots?: string[] } = {}) =>
  ({
    isContentEditable: init.editable ?? true,
    parentElement: { isContentEditable: init.parent_editable ?? false },
    closest: (selector: string) => ((init.roots ?? []).some((root) => selector.split(",").includes(root)) ? {} : null),
    getRootNode: () => ({}),
  }) as unknown as Element;

test("the editing host of a contenteditable box takes vim mode", () => {
  assert.equal(takes_vim_mode(host()), true);
});

test("a child inside an editing host and a contenteditable=false element do not", () => {
  assert.equal(takes_vim_mode(host({ parent_editable: true })), false);
  assert.equal(takes_vim_mode(host({ editable: false })), false);
});

test("a host inside the root of an editor with no adapter does not, and one inside a CodeMirror 5 root does", () => {
  for (const root of [".cm-editor", ".ace_editor", ".monaco-editor"]) assert.equal(takes_vim_mode(host({ roots: [root] })), false, root);
  assert.equal(takes_vim_mode(host({ roots: [".CodeMirror"] })), true);
});

test("nothing focused takes no vim mode", () => {
  assert.equal(takes_vim_mode(null), false);
});
