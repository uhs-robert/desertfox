// Which focused elements take vim mode: a contenteditable host (`true` or `plaintext-only`) does, a child of one and a `contenteditable=false` element do not, and a code editor takes the mode unless it runs its own vim.

import assert from "node:assert/strict";
import { test } from "node:test";

class FakeTextarea {}
class FakeInput {}
const page_document = { vim_status_bar: false };
Object.assign(globalThis, { HTMLTextAreaElement: FakeTextarea, HTMLInputElement: FakeInput, getComputedStyle: () => ({ direction: "ltr" }), document: { querySelector: (selector: string) => (selector === ".vim-notification" && page_document.vim_status_bar ? {} : null) } });
const { takes_vim_mode } = await import("../../src/content/editable.ts");

type Page = { CodeMirror?: { getOption: () => string }; env?: { editor: { getKeyboardHandler: () => { $id?: string } } } };
// The page's own view of an editor root, by the property each editor library hangs on it.
const page_of_root = (root: string, own: string | undefined): Page | undefined =>
  own === undefined ? undefined : root === ".CodeMirror" ? { CodeMirror: { getOption: () => own } } : root === ".ace_editor" ? { env: { editor: { getKeyboardHandler: () => ({ $id: own }) } } } : undefined;

const host = (init: { editable?: boolean; parent_editable?: boolean; roots?: string[]; own?: string; marker?: string } = {}) =>
  ({
    isContentEditable: init.editable ?? true,
    parentElement: { isContentEditable: init.parent_editable ?? false },
    matches: (selector: string) => !!init.marker && selector.split(",").includes(init.marker),
    closest: (selector: string) => {
      const root = (init.roots ?? []).find((name) => selector.split(",").includes(name));
      return root ? { matches: (own: string) => own === root, wrappedJSObject: page_of_root(root, init.own) } : null;
    },
    getRootNode: () => ({}),
  }) as unknown as Element;

test("the editing host of a contenteditable box takes vim mode", () => {
  assert.equal(takes_vim_mode(host()), true);
});

test("a child inside an editing host and a contenteditable=false element do not", () => {
  assert.equal(takes_vim_mode(host({ parent_editable: true })), false);
  assert.equal(takes_vim_mode(host({ editable: false })), false);
});

test("the host of a Draft.js editor does not, and the host of a Slate editor does", () => {
  assert.equal(takes_vim_mode(host({ marker: ".public-DraftEditor-content" })), false);
  assert.equal(takes_vim_mode(host({ marker: "[data-slate-editor]" })), true);
});

test("a host inside the root of a code editor does", () => {
  for (const root of [".CodeMirror", ".ace_editor", ".monaco-editor", ".cm-content"]) assert.equal(takes_vim_mode(host({ roots: [root] })), true, root);
});

test("a CodeMirror 5 editor with its own vim key map does not, whatever the vim map is called, and one with another map does", () => {
  for (const own of ["vim", "vim-insert", "vim-replace"]) assert.equal(takes_vim_mode(host({ roots: [".CodeMirror"], own })), false, own);
  assert.equal(takes_vim_mode(host({ roots: [".CodeMirror"], own: "default" })), true);
  assert.equal(takes_vim_mode(host({ roots: [".CodeMirror"] })), true, "no instance is the bundle's refusal, not this one");
});

test("an Ace editor with the vim keyboard handler does not, and one with another handler or none does", () => {
  assert.equal(takes_vim_mode(host({ roots: [".ace_editor"], own: "ace/keyboard/vim" })), false);
  for (const own of ["ace/keyboard/emacs", ""]) assert.equal(takes_vim_mode(host({ roots: [".ace_editor"], own })), true, own);
  assert.equal(takes_vim_mode(host({ roots: [".ace_editor"] })), true, "no instance is the bundle's refusal, not this one");
});

test("a Monaco editor does not take the mode while the page shows the status bar of the Monaco vim add-on", () => {
  assert.equal(takes_vim_mode(host({ roots: [".monaco-editor"] })), true);
  page_document.vim_status_bar = true;
  assert.equal(takes_vim_mode(host({ roots: [".monaco-editor"] })), false);
  assert.equal(takes_vim_mode(host({ roots: [".ace_editor"] })), true, "the status bar says nothing about another editor kind");
  page_document.vim_status_bar = false;
});

test("a CodeMirror 6 editor in which the vim add-on draws its caret does not, in the text and in the add-on's prompt", () => {
  assert.equal(takes_vim_mode(host({ roots: [".cm-content", ".cm-editor:has(.cm-vimCursorLayer)"] })), false);
  assert.equal(takes_vim_mode(host({ roots: [".cm-editor:has(.cm-vimCursorLayer)"] })), false);
});

test("nothing focused takes no vim mode", () => {
  assert.equal(takes_vim_mode(null), false);
});
