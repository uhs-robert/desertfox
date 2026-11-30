import assert from "node:assert/strict";
import { test } from "node:test";
import "../../src/background/command_modules.ts";
import { compile_config } from "../../src/background/compile.ts";
import { empty_config } from "../../src/shared/config/config_load.ts";
import { DEFAULT_KEYMAP } from "../../src/shared/keys/default_keymap.ts";
import { first_workspace_notice, send_notice, slot_key } from "../../src/commands/workspace.ts";
import { registry } from "../../src/shared/registry/builtin.ts";

test("workspace.close is not repeatable, so a replay never closes the next workspace", () => {
  assert.equal(registry.get("workspace.close")?.repeatable, false);
});

test("workspace.close names no confirmation it does not have", () => {
  assert.doesNotMatch(registry.get("workspace.close")?.intent ?? "", /confirmation/);
});

const keymap_with = (user: Record<string, unknown>) => compile_config({ config: { ...empty_config(), keymap: { normal: user } as never }, default_keymap: DEFAULT_KEYMAP, get_command: (id) => registry.get(id), enum_sources: {} }).compiled;

test("the first workspace of a window names the key bound to its slot, and the typed command when none is", () => {
  assert.equal(slot_key(keymap_with({}), registry.list(), 1), "w1");
  // After a move into a dormant window the old tabs' workspace is newer than the moved one, so it holds slot 2.
  assert.equal(slot_key(keymap_with({}), registry.list(), 2), "w2");
  assert.equal(slot_key(keymap_with({ w1: "", "<A-1>": { id: "workspace.slot", args: { slot: 1 } } }), registry.list(), 1), "<A-1>");
  assert.equal(slot_key(keymap_with({ w1: "" }), registry.list(), 1), undefined);
  assert.equal(first_workspace_notice("1", "w1"), "Your other tabs are in workspace 1. w1 shows them");
  assert.equal(first_workspace_notice("1", undefined), "Your other tabs are in workspace 1. :workspace.switch 1 shows them");
});

const plain_send = { name: "mail", started: false, sent: 1, pinned: 0, already_there: 0, first: undefined, stayed: true };

test("a plain send says nothing", () => {
  assert.equal(send_notice(plain_send, "w1"), undefined);
});

test("a send to a new name says it started that workspace", () => {
  assert.equal(send_notice({ ...plain_send, started: true }, "w1"), "Sent 1 tab to new workspace mail");
});

test("a dormant send of every tab says it started the workspace", () => {
  assert.equal(send_notice({ ...plain_send, started: true, sent: 2, stayed: false }, "w1"), "Sent 2 tabs to new workspace mail");
});

test("a dormant send that leaves tabs says where they are, with the key back when they are out of view", () => {
  const start = { ...plain_send, started: true, first: "1" };
  assert.equal(send_notice(start, "w1"), "Sent 1 tab to new workspace mail. Your other tabs are in workspace 1");
  assert.equal(send_notice({ ...start, stayed: false }, "w1"), "Sent 1 tab to new workspace mail. Your other tabs are in workspace 1. w1 shows them");
});

test("a send that skips pinned tabs says how many", () => {
  assert.equal(send_notice({ ...plain_send, sent: 2, pinned: 1 }, "w1"), "Sent 2 tabs to workspace mail, skipped 1 pinned");
});

test("a send that skips tabs already there says how many, also beside pinned ones", () => {
  assert.equal(send_notice({ ...plain_send, already_there: 2 }, "w1"), "Sent 1 tab to workspace mail, skipped 2 already there");
  assert.equal(send_notice({ ...plain_send, pinned: 1, already_there: 2 }, "w1"), "Sent 1 tab to workspace mail, skipped 1 pinned and 2 already there");
});
