import assert from "node:assert/strict";
import { test } from "node:test";
import "../../src/background/command_modules.ts";
import { compile_config } from "../../src/background/compile.ts";
import { empty_config } from "../../src/shared/config/config_load.ts";
import { DEFAULT_KEYMAP } from "../../src/shared/keys/default_keymap.ts";
import { first_workspace_notice, send_notice, slot_key } from "../../src/commands/workspace.ts";
import { apply_count } from "../../src/background/count.ts";
import { registry } from "../../src/shared/registry/builtin.ts";
import { check_args } from "../../src/shared/registry/check_args.ts";

test("workspace.close is not repeatable, so a replay never closes the next workspace", () => {
  assert.equal(registry.get("workspace.close")?.repeatable, false);
});

test("workspace.close names no confirmation it does not have", () => {
  assert.doesNotMatch(registry.get("workspace.close")?.intent ?? "", /confirmation/);
});

const keymap_with = (user: Record<string, unknown>) => compile_config({ config: { ...empty_config(), keymap: { normal: user } as never }, default_keymap: DEFAULT_KEYMAP, get_command: (id) => registry.get(id), enum_sources: {} }).compiled;

test("the first workspace of a window names the key bound to its number, and the typed command when none is", () => {
  assert.equal(slot_key(keymap_with({}), registry.list(), 1), "w1");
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

test("what the caller left out turns a plain send into one notice, beside the send's own skips and in another window too", () => {
  assert.equal(send_notice({ ...plain_send, sent: 2 }, "w1", "1 tab in no group"), "Sent 2 tabs to workspace mail, skipped 1 tab in no group");
  assert.equal(send_notice({ ...plain_send, pinned: 1 }, "w1", "1 tab in no group"), "Sent 1 tab to workspace mail, skipped 1 pinned and 1 tab in no group");
  assert.equal(send_notice({ ...plain_send, other_window: { tried: 1 } }, undefined, "2 tabs in no group"), "Sent 1 tab to mail in another window, skipped 2 tabs in no group");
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

test("a send to another window says where the tabs are, how many did not go and what it skipped", () => {
  const away = { ...plain_send, sent: 3, other_window: { tried: 3 } };
  assert.equal(send_notice(away, undefined), "Sent 3 tabs to mail in another window");
  assert.equal(send_notice({ ...away, sent: 1, other_window: { tried: 1 } }, undefined), "Sent 1 tab to mail in another window");
  assert.equal(send_notice({ ...away, other_window: { tried: 5 }, pinned: 1 }, undefined), "Sent 3 of 5 tabs to mail in another window, skipped 1 pinned");
});

test("a count on w> is the steps of one run, where a count on >> repeats a one-place move", () => {
  const shift = apply_count(registry.get("workspace.shift")!, { id: "workspace.shift", args: { direction: "later" }, count: 3 });
  assert.deepEqual(shift, { args: { direction: "later", steps: 3 }, times: 1 });
  assert.equal(apply_count(registry.get("tab.move")!, { id: "tab.move", args: { offset: 1 }, count: 3 }).times, 3);
});

test("the validator keeps the number to 1 through 99 and the steps to 1 or more", () => {
  const number = registry.get("workspace.number")!;
  assert.deepEqual([0, 1, 99, 100].map((value) => check_args(number, { number: value }).ok), [false, true, true, false]);
  const shift = registry.get("workspace.shift")!;
  assert.equal(check_args(shift, { direction: "later", steps: 0 }).ok, false);
  assert.equal(check_args(shift, { direction: "later", steps: 4 }).ok, true);
  assert.equal(check_args(shift, { direction: "sideways" }).ok, false);
});

test("the reorder and previous-workspace commands repeat, and the number key keeps its slot argument", () => {
  for (const id of ["workspace.shift", "workspace.number", "workspace.last"]) assert.notEqual(registry.get(id)?.repeatable, false, id);
  assert.deepEqual(check_args(registry.get("workspace.slot")!, { slot: 3 }).ok, true);
});

test("the validator gives an omitted workspace target as an empty string, which the background reads as the shown workspace", () => {
  assert.deepEqual(check_args(registry.get("workspace.rename")!, { name: "Office" }), { ok: true, args: { name: "Office", workspace: "" } });
  assert.deepEqual(check_args(registry.get("workspace.number")!, { number: 3 }), { ok: true, args: { number: 3, workspace: "" } });
});
