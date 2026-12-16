import assert from "node:assert/strict";
import { test } from "node:test";
import { run } from "./support/vim_edit_run.ts";

// Cases below were compared with `vim -es` 9.2.
test("~ makes a capital sharp s from ss and leaves a letter whose swap is not one character", () => {
  assert.equal(run("|ßa", "~"), "ẞ|a");
  assert.equal(run("|ŉa", "~"), "ŉ|a");
  assert.equal(run("|ŉß", "V~"), "|ŉẞ");
});

test("u and U in a selection leave a letter whose change is not one character, and U makes ẞ from ß", () => {
  assert.equal(run("|ßŉa", "vllU"), "|ẞŉA");
  assert.equal(run("|ßŉA", "vllu"), "|ßŉa");
});
