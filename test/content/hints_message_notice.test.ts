// What the hints' own message view shows on the tab page of another add-on, whose script reads its closed root.
import assert from "node:assert/strict";
import { test } from "node:test";

type Node = Record<string, unknown> & { textContent: string };
const shown: string[] = [];
const make_node = (): Node => {
  const node: Node = {
    textContent: "",
    style: {},
    setAttribute: () => {},
    getAttribute: () => "0",
    attachShadow: () => ({ append: () => {} }),
    matches: () => false,
    showPopover: () => {},
    hidePopover: () => {},
    dispatchEvent: () => true,
    remove: () => {},
    append: () => {},
    replaceChildren: (note: Node) => void shown.push(note.textContent),
  };
  return node;
};
const document_element = { querySelector: () => ({}), append: () => {}, querySelectorAll: () => [] };
Object.assign(globalThis, { browser: { runtime: { in_addon_page: false } }, document: { documentElement: document_element, createElement: make_node } });
const runtime = (globalThis as unknown as { browser: { runtime: { in_addon_page: boolean } } }).browser.runtime;
const { create_view } = await import("../../src/content/hints/view.ts");

const draw = (message: string, copied_chars?: number, kind?: "error" | "warning"): string => {
  create_view().show_message_(message, copied_chars, kind);
  return shown.at(-1)!;
};

test("a message keeps its text on a page that is not another add-on's", () => {
  runtime.in_addon_page = false;
  assert.equal(draw("Copied secret words", 19), "Copied secret words");
  assert.equal(draw("No hint named secret", undefined, "error"), "No hint named secret");
});

test("on an add-on's tab page a success says its count or Done, and a failure says Failed", () => {
  runtime.in_addon_page = true;
  assert.equal(draw("Copied secret words", 19), "Copied 19 characters");
  assert.equal(draw("Started the download"), "Done");
  assert.equal(draw("No hint named secret", undefined, "error"), "Failed");
  assert.equal(draw("This hint action does not repeat", undefined, "warning"), "Refused");
});
