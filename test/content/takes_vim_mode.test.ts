// Which focused elements take vim mode: a contenteditable host (`true` or `plaintext-only`) does, a child of one and a `contenteditable=false` element do not, and the roots of code editors keep their hosts out.

import assert from "node:assert/strict";
import { test } from "node:test";

class FakeTextarea {}
class FakeInput {}
Object.assign(globalThis, { HTMLTextAreaElement: FakeTextarea, HTMLInputElement: FakeInput, getComputedStyle: () => ({ direction: "ltr" }) });
const { takes_vim_mode } = await import("../../src/content/editable.ts");

const host = (init: { editable?: boolean; parent_editable?: boolean; in_editor_root?: boolean } = {}) =>
  ({
    isContentEditable: init.editable ?? true,
    parentElement: { isContentEditable: init.parent_editable ?? false },
    closest: () => (init.in_editor_root ? {} : null),
    getRootNode: () => ({}),
  }) as unknown as Element;

test("the editing host of a contenteditable box takes vim mode", () => {
  assert.equal(takes_vim_mode(host()), true);
});

test("a child inside an editing host and a contenteditable=false element do not", () => {
  assert.equal(takes_vim_mode(host({ parent_editable: true })), false);
  assert.equal(takes_vim_mode(host({ editable: false })), false);
});

test("a host inside a code editor root does not", () => {
  assert.equal(takes_vim_mode(host({ in_editor_root: true })), false);
});

test("nothing focused takes no vim mode", () => {
  assert.equal(takes_vim_mode(null), false);
});
