import assert from "node:assert/strict";
import { test } from "node:test";
import "../../src/background/command_modules.ts";
import { first_workspace_notice } from "../../src/commands/workspace.ts";
import { registry } from "../../src/shared/registry/builtin.ts";

test("workspace.close is not repeatable, so a replay never closes the next workspace", () => {
  assert.equal(registry.get("workspace.close")?.repeatable, false);
});

test("workspace.close names no confirmation it does not have", () => {
  assert.doesNotMatch(registry.get("workspace.close")?.intent ?? "", /confirmation/);
});

test("the first workspace of a window says where the old tabs went and which key returns", () => {
  assert.equal(first_workspace_notice("1"), "Your other tabs are in workspace 1. w1 shows them");
});
