import assert from "node:assert/strict";
import { test } from "node:test";
import { run } from "./support/vim_edit_run.ts";

// Cases below were compared with `vim -es` 9.2.
test("~ makes a capital sharp s from ss and leaves a letter whose swap is not one character", () => {
  assert.equal(run("|ßa", "~"), "\\u1E9E|a".replace("\\u1E9E", "ẞ"));
  assert.equal(run("|ŉa", "~"), "ŉ|a");
  assert.equal(run("|ŉß", "V~"), "|ŉẞ");
});
