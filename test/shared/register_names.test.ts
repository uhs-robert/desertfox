import assert from "node:assert/strict";
import { test } from "node:test";
import { clipboard_register, is_macro_register, REGISTER_KEY, REGISTER_NAME_PATTERN, register_kind, storage_name } from "../../src/shared/register_names.ts";

test("each register name has one kind", () => {
  assert.equal(register_kind("a"), "named");
  assert.equal(register_kind("Z"), "append");
  assert.equal(register_kind('"'), "unnamed");
  assert.equal(register_kind("+"), "clipboard");
  assert.equal(register_kind("*"), "clipboard");
  assert.equal(register_kind("_"), "black_hole");
  assert.equal(register_kind("/"), "search_query");
  assert.equal(register_kind("/:direction"), "search_direction");
  for (const name of ["", "1", "@", "ab", "/:", " a"]) assert.equal(register_kind(name), undefined, name);
});

test("an uppercase name stores in the lowercase register", () => {
  assert.equal(storage_name("A"), "a");
  assert.equal(storage_name("+"), "+");
});

test("* is +, mapped in this one place", () => {
  assert.equal(storage_name("*"), "+");
});

test("the clipboard register is the one last written while the clipboard still holds its text, else the text by its line break", () => {
  const block = { text: "ab\ncd", linewise: false, block: 2 };
  assert.deepEqual(clipboard_register("ab\ncd", block), block);
  assert.deepEqual(clipboard_register("ab\ncd\n", block), { text: "ab\ncd", linewise: true });
  assert.deepEqual(clipboard_register("ab\ncd", undefined), { text: "ab\ncd", linewise: false });
  const lines = { text: "one", linewise: true };
  assert.deepEqual(clipboard_register("one\n", lines), lines);
  assert.deepEqual(clipboard_register("one", lines), { text: "one", linewise: false }, "the line break is part of the written text");
  assert.deepEqual(clipboard_register("ab\r\ncd\r\n", undefined), { text: "ab\ncd", linewise: true }, "CRLF is a line break");
  assert.deepEqual(clipboard_register("ab\r\ncd", block), block, "the compare ignores the kind of line break");
  assert.deepEqual(clipboard_register("", undefined), { text: "", linewise: false });
});

test("a macro target is a letter, and the special registers and the last-played name are reserved", () => {
  assert.ok(is_macro_register("a") && is_macro_register("Q"));
  for (const name of ['"', "/", "/:direction", "+", "_", "@", "1", ""]) assert.ok(!is_macro_register(name), name);
});

test("the schema pattern accepts exactly the register names", () => {
  const pattern = new RegExp(REGISTER_NAME_PATTERN);
  for (const name of ["a", "Z", '"', "+", "*", "_", "/", "/:direction", " a "]) assert.ok(pattern.test(name), name);
  for (const name of ["+", "*"]) assert.ok(REGISTER_KEY.test(name), name);
  for (const name of ["", "ab", "1", "@", "/:dir"]) assert.ok(!pattern.test(name), name);
});
