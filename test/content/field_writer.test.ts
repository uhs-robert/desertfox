import assert from "node:assert/strict";
import { test } from "node:test";

class FakeHTMLElement {
  tagName = "INPUT";
  localName = "input";
  type = "text";
  isContentEditable = false;
  isConnected = true;
  focused = false;
  // Only the attribute: Firefox's `autocomplete` property answers "" for some tokens.
  attribute: string | null = null;
  getAttribute(name: string) {
    return name === "autocomplete" ? this.attribute : null;
  }
  focus() {
    this.focused = true;
    globals.document = { ...(globals.document as object), activeElement: this };
  }
}
class FakeHTMLInputElement extends FakeHTMLElement {}
class FakeHTMLTextAreaElement extends FakeHTMLElement {
  override localName = "textarea";
}
const globals = globalThis as Record<string, unknown>;
globals.HTMLElement = FakeHTMLElement;
globals.HTMLInputElement = FakeHTMLInputElement;
globals.HTMLTextAreaElement = FakeHTMLTextAreaElement;
const { is_editable_element } = await import("../../src/content/editable.ts");
globals.window = { desertfox_host: { is_editable_: is_editable_element } };
const { write_into_field } = await import("../../src/content/lib/field_writer.ts");
const { is_secret_field } = await import("../../src/content/lib/secret_field.ts");

const field = (type = "text") => Object.assign(new FakeHTMLInputElement(), { type });

function document_with(active: unknown, accepts = true) {
  const typed: string[] = [];
  globals.document = { activeElement: active, execCommand: (command: string, _ui: boolean, text: string) => (command === "insertText" && accepts ? (typed.push(text), true) : false) };
  return typed;
}

test("the text goes into the focused field", () => {
  const typed = document_with(field());
  write_into_field("hello", undefined);
  assert.deepEqual(typed, ["hello"]);
});

test("with no focused field the field the last Escape left takes the text, focused first", () => {
  const typed = document_with(null);
  const left = field();
  write_into_field("again", left as unknown as Element);
  assert.equal(left.focused, true);
  assert.deepEqual(typed, ["again"]);
});

test("with no focused field and none left, it refuses", () => {
  document_with(null);
  assert.throws(() => write_into_field("x", undefined), { name: "RuntimeRefusal" });
  const detached = Object.assign(field(), { isConnected: false });
  assert.throws(() => write_into_field("x", detached as unknown as Element), { name: "RuntimeRefusal" });
  const not_a_field = Object.assign(field("checkbox"), {});
  assert.throws(() => write_into_field("x", not_a_field as unknown as Element), { name: "RuntimeRefusal" });
});

test("a field that does not take the text refuses", () => {
  document_with(field(), false);
  assert.throws(() => write_into_field("x", undefined), { name: "RuntimeRefusal" });
});

test("an autocomplete of a password or a one-time code is secret, and a field once secret stays secret", () => {
  for (const autocomplete of ["current-password", "new-password", "one-time-code", "username current-password", "cc-number", "cc-csc", "cc-exp", "section-pay billing cc-name"]) {
    assert.equal(is_secret_field(Object.assign(field(), { attribute: autocomplete }) as unknown as Element), true, autocomplete);
  }
  assert.equal(is_secret_field(Object.assign(field(), { attribute: "email" }) as unknown as Element), false);
  const toggled = field("password");
  assert.equal(is_secret_field(toggled as unknown as Element), true);
  toggled.type = "text";
  assert.equal(is_secret_field(toggled as unknown as Element), true);
});

test("a bundle that loads after the toggle knows the field is secret", async () => {
  const toggled = field("password");
  is_secret_field(toggled as unknown as Element);
  toggled.type = "text";
  // The query makes a second copy of the module, as each bundle has.
  const later = (await import(`../../src/content/lib/secret_field.ts?${"later"}`)) as { is_secret_field: typeof is_secret_field };
  assert.equal(later.is_secret_field(toggled as unknown as Element), true);
});

test("on real input elements: password type, the three autocomplete tokens, and a toggle back to text stays secret", () => {
  const input = (attributes: Record<string, string>) => Object.assign(new FakeHTMLInputElement(), attributes) as unknown as Element;
  assert.equal(is_secret_field(input({ type: "password" })), true);
  for (const autocomplete of ["current-password", "new-password", "one-time-code", "cc-number", "cc-csc", "cc-exp"]) assert.equal(is_secret_field(input({ type: "text", attribute: autocomplete })), true, autocomplete);
  assert.equal(is_secret_field(input({ type: "text", attribute: "name" })), false);
  const shown = input({ type: "password" }) as unknown as FakeHTMLInputElement;
  assert.equal(is_secret_field(shown as unknown as Element), true);
  shown.type = "text";
  assert.equal(is_secret_field(shown as unknown as Element), true);
});

test("a textarea with a secret autocomplete is secret too", () => {
  const area = Object.assign(new FakeHTMLTextAreaElement(), { attribute: "one-time-code" }) as unknown as Element;
  assert.equal(is_secret_field(area), true);
  assert.equal(is_secret_field(Object.assign(new FakeHTMLTextAreaElement(), { attribute: "off" }) as unknown as Element), false);
});

test("a code field is secret though its autocomplete property is empty, in any letter case and among other tokens", () => {
  for (const attribute of ["one-time-code", "cc-csc", "One-Time-Code", "section-a billing CC-CSC", "username\tCurrent-Password"]) {
    const code_field = () => Object.assign(field(), { autocomplete: "", attribute }) as unknown as Element;
    assert.equal(is_secret_field(code_field()), true, attribute);
    // The content script passes the property it read at the edit.
    assert.equal(is_secret_field(code_field(), "text", ""), true, attribute);
  }
});

test("only a password input is secret", () => {
  assert.equal(is_secret_field(field("password") as unknown as Element), true);
  assert.equal(is_secret_field(field("text") as unknown as Element), false);
  assert.equal(is_secret_field(null), false);
});
