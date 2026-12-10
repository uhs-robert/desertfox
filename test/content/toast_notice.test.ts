// What a toast shows on the tab page of another add-on, whose script reads the closed root that holds it.
import assert from "node:assert/strict";
import { test } from "node:test";

const roots: { textContent: string }[] = [];
const fake_node = (): Record<string, unknown> => ({ style: {}, setAttribute: () => {}, getAttribute: () => "0", attachShadow: () => ({ append: () => {} }), matches: () => false, showPopover: () => {}, hidePopover: () => {}, dispatchEvent: () => true, remove: () => {} });
const document_element = { querySelector: () => ({}), append: () => {}, querySelectorAll: () => [] };
Object.assign(globalThis, {
  browser: { runtime: { in_addon_page: false } },
  document: {
    documentElement: document_element,
    createElement: () => {
      const node = fake_node();
      roots.push(node as never);
      return node;
    },
  },
});
const { show_toast } = await import("../../src/content/toast.ts");
const { plain_notice_text } = await import("../../src/shared/ui/plain_notice.ts");
const runtime = (globalThis as unknown as { browser: { runtime: { in_addon_page: boolean } } }).browser.runtime;

test("a notice keeps its text on a page that is not another add-on's", () => {
  runtime.in_addon_page = false;
  show_toast("Copied secret words", 1000, "success");
  assert.ok(roots.some((node) => node.textContent === "Copied secret words"));
});

test("on an add-on's tab page a copy notice says only the count the caller gives, and every other notice drops its text", () => {
  assert.equal(plain_notice_text("Copied secret words", "success", 12), "Copied 12 characters");
  assert.equal(plain_notice_text("Copied secret words...", "success", 300), "Copied 300 characters", "the count is of the whole text, not of the cut one");
  assert.equal(plain_notice_text("Copied x", "success", 1), "Copied 1 character");
  assert.equal(plain_notice_text("Copied 3 links", "success"), "Done");
  assert.equal(plain_notice_text("Copied secret words", "success"), "Done", "no count, no text");
  assert.equal(plain_notice_text("No mark named secret", "error"), "Failed");
  assert.equal(plain_notice_text("Pasted secret", "info"), "Done");
  assert.equal(plain_notice_text("Not found: secret", "error"), "Failed");
  assert.equal(plain_notice_text("2 of 5, wrapped", "info"), "2 of 5, wrapped");
  runtime.in_addon_page = true;
  show_toast("Copied secret words", 1000, "success", 19);
  assert.ok(roots.some((node) => node.textContent === "Copied 19 characters"));
  assert.ok(!roots.some((node) => String(node.textContent).includes("secret")), "the drawn text still holds the copied words");
});
