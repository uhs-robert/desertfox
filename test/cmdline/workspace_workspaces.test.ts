// List mode on workspace rows: Tab starts it, x closes the marked rows or the highlighted one, and r and n act on the highlighted one through the value picker. A workspace another window shows stays out of the marks.
import assert from "node:assert/strict";
import { test } from "node:test";
import "../../src/background/command_modules.ts";
import { create_session } from "./session_with_list.ts";
import { create_completer } from "../../src/shared/completion/sources.ts";
import type { Peek } from "../../src/shared/completion/live.ts";
import { create_live_source } from "../../src/shared/completion/live.ts";
import { create_word_lookup } from "../../src/shared/completion/word_lookup.ts";
import { check_args } from "../../src/shared/registry/check_args.ts";
import { check_args_shape } from "../../src/shared/registry/check_shape.ts";
import { parse_command_line } from "../../src/shared/registry/command_line.ts";
import { command_meta } from "../../src/shared/registry/commands_file.ts";
import { registry } from "../../src/shared/registry/builtin.ts";
import type { CompleteItemsAnswer } from "../../src/shared/messages/content.ts";

const COMMANDS = registry.list().map(command_meta);
const lookup = create_word_lookup(COMMANDS, {});
const SOURCES = { search_engines: [], containers: [] };

const make = async (line: string, answers: Record<string, CompleteItemsAnswer["items"]>) => {
  const live = create_live_source({
    ask: async (kind) => ({ items: answers[kind] ?? [] }) as CompleteItemsAnswer,
    tabs: () => [],
    groups: () => [],
    all_tabs: () => [],
    on_ready: () => session.source_ready(),
  });
  const session = create_session({
    history: [],
    parse: (text) => parse_command_line(lookup, text, SOURCES),
    peek: ((kind) => (kind === "tabs" || kind === "groups" ? undefined : live.peek(kind))) as Peek,
    complete: create_completer(lookup, COMMANDS, {}, SOURCES, "normal", live),
    precheck: (invocation) => {
      const command = lookup.find(invocation.id);
      const checked = command && check_args_shape(command, invocation.args, SOURCES);
      return checked && !checked.ok && checked.missing_param !== undefined ? checked.error : undefined;
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  session.open(line);
  await new Promise((resolve) => setTimeout(resolve, 0));
  return Object.assign(session, { live });
};


const WORKSPACES = [
  { name: "work", description: "3 tabs", tag: "#1" },
  { name: "kt work", description: "2 tabs", tag: "#2" },
  { name: "shown elsewhere", description: "in another window", tag: "#3", muted: true },
  { name: "-odd @", description: "1 tab", tag: "#4" },
];

test("Tab on a workspace.open line starts list mode, and x closes the highlighted workspace by name", async () => {
  const session = await make("workspace.open ", { workspaces: WORKSPACES });
  session.run("cmdline.next_completion", { into_list: true });
  assert.equal(session.get_prompt(), "workspace: ");
  assert.equal(session.get_mode(), "list_workspace");
  const effect = session.run("workspace.close", undefined, { param: "name" });
  assert.deepEqual(effect.kind === "run_verb" && effect.invocations, [{ id: "workspace.close", args: { name: "work" } }]);
});

test("the close list and the switch list both start list mode", async () => {
  for (const [line, kind] of [["workspace.close ", "here_workspaces"], ["workspace.switch ", "workspaces"]] as const) {
    const session = await make(line, { [kind]: WORKSPACES });
    session.run("cmdline.next_completion", { into_list: true });
    assert.equal(session.get_prompt(), "workspace: ", line);
  }
});

test("x closes every marked workspace with one call each, a muted row never takes a mark and names with a leading dash pass the schema", async () => {
  const session = await make("workspace.close ", { here_workspaces: WORKSPACES });
  session.run("cmdline.next_completion", { into_list: true });
  session.run("list.select", { action: "all" });
  const effect = session.run("workspace.close", undefined, { param: "name" });
  const calls = effect.kind === "run_verb" ? effect.invocations : [];
  assert.deepEqual(calls.map((call) => call.args), [{ name: "work" }, { name: "kt work" }, { name: "-odd @" }]);
  for (const call of calls) assert.equal(check_args(registry.get("workspace.close")!, call.args ?? {}).ok, true);
});

test("Tab and the cursor skip a muted row", async () => {
  const session = await make("workspace.close ", { here_workspaces: WORKSPACES });
  session.run("cmdline.next_completion", { into_list: true });
  session.run("list.move", { to: "next" });
  session.run("list.move", { to: "next" });
  assert.equal(highlighted_name(session), "-odd @");
});

test("r asks for the new name and renames the highlighted workspace only, whatever is marked", async () => {
  const session = await make("workspace.switch ", { workspaces: WORKSPACES });
  session.run("cmdline.next_completion", { into_list: true });
  session.run("list.select", { action: "toggle" });
  session.run("list.move", { to: "last" });
  session.run("list.select", { action: "toggle" });
  session.run("list.move", { to: "first" });
  session.run("list.move", { to: "next" });
  const opened = session.run("workspace.rename", undefined, { param: "name" });
  assert.equal(opened.kind, "render");
  assert.equal(session.get_prompt(), "name: ");
  session.edit("my work");
  const effect = session.run("cmdline.submit", undefined);
  const calls = effect.kind === "run_verb" ? effect.invocations : [];
  assert.deepEqual(calls, [{ id: "workspace.rename", args: { name: "my work", workspace: "kt work" } }]);
  assert.equal(check_args(registry.get("workspace.rename")!, calls[0]!.args ?? {}).ok, true);
});

test("n asks for the number and numbers the highlighted workspace only", async () => {
  const session = await make("workspace.switch ", { workspaces: WORKSPACES });
  session.run("cmdline.next_completion", { into_list: true });
  session.run("list.select", { action: "all" });
  session.run("list.move", { to: "next" });
  session.run("workspace.number", undefined, { param: "number" });
  assert.equal(session.get_prompt(), "number: ");
  session.edit("7");
  const effect = session.run("cmdline.submit", undefined);
  const calls = effect.kind === "run_verb" ? effect.invocations : [];
  assert.deepEqual(calls, [{ id: "workspace.number", args: { number: "7", workspace: "kt work" } }]);
  assert.equal(check_args(registry.get("workspace.number")!, calls[0]!.args ?? {}).ok, true);
});

// Renames the second row through the picker. The registry keeps the order of the numbers, so the renamed row keeps its place.
const rename_second = async (typed: string, after: typeof WORKSPACES) => {
  const answers = { workspaces: WORKSPACES };
  const session = await make("workspace.switch ", answers);
  session.run("cmdline.next_completion", { into_list: true });
  session.run("list.move", { to: "next" });
  session.run("workspace.rename", undefined, { param: "name" });
  session.edit(typed);
  session.run("cmdline.submit", undefined);
  answers.workspaces = after;
  await session.live.refresh(["workspaces"]);
  await new Promise((resolve) => setTimeout(resolve, 0));
  return session;
};

const highlighted_name = (session: Awaited<ReturnType<typeof make>>) => session.get_rows()[session.get_selected()]?.name;

test("after r the cursor lands on the renamed row", async () => {
  const renamed = [WORKSPACES[0]!, { ...WORKSPACES[1]!, name: "my work" }, WORKSPACES[2]!, WORKSPACES[3]!];
  const session = await rename_second("  my   work ", renamed);
  assert.equal(session.get_prompt(), "workspace: ");
  assert.equal(highlighted_name(session), "my work");
});

test("after a refused r the cursor stays on the old row", async () => {
  const session = await rename_second("work", WORKSPACES);
  assert.equal(highlighted_name(session), "kt work");
});

test("after n the rows reorder and the cursor follows the numbered row", async () => {
  const answers = { workspaces: WORKSPACES };
  const session = await make("workspace.switch ", answers);
  session.run("cmdline.next_completion", { into_list: true });
  session.run("workspace.number", undefined, { param: "number" });
  session.edit("5");
  session.run("cmdline.submit", undefined);
  answers.workspaces = [WORKSPACES[1]!, WORKSPACES[2]!, WORKSPACES[3]!, { ...WORKSPACES[0]!, tag: "#5" }];
  await session.live.refresh(["workspaces"]);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(highlighted_name(session), "work");
});

test("n clears every mark, because a swap of numeric names can leave a mark on another workspace", async () => {
  const session = await make("workspace.switch ", { workspaces: WORKSPACES });
  session.run("cmdline.next_completion", { into_list: true });
  session.run("list.select", { action: "all" });
  session.run("list.move", { to: "last" });
  session.run("workspace.number", undefined, { param: "number" });
  session.edit("5");
  const effect = session.run("cmdline.submit", undefined);
  assert.equal(effect.kind, "run_verb");
  const after = session.run("workspace.close", undefined, { param: "name" });
  const calls = after.kind === "run_verb" ? after.invocations : [];
  assert.deepEqual(calls.map((call) => call.args), [{ name: "-odd @" }], "only the highlighted row closes, so no mark is left");
});
