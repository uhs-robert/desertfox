// List mode on group rows: only the lines of the commands that close or rename a group list them with a kind. x closes the marked groups through `tabgroup.close` with their ids, and r renames the highlighted one through the value picker. The `ga` picker and `tabgroup.add` stay plain.
import assert from "node:assert/strict";
import { test } from "node:test";
import "../../src/background/command_modules.ts";
import { create_session } from "./session_with_list.ts";
import { create_completer } from "../../src/shared/completion/sources.ts";
import type { Peek } from "../../src/shared/completion/live.ts";
import { create_live_source } from "../../src/shared/completion/live.ts";
import { create_word_lookup } from "../../src/shared/completion/word_lookup.ts";
import { check_args } from "../../src/shared/registry/check_args.ts";
import { parse_command_line } from "../../src/shared/registry/command_line.ts";
import { command_meta } from "../../src/shared/registry/commands_file.ts";
import { registry } from "../../src/shared/registry/builtin.ts";
import type { SessionItem } from "../../src/shared/messages/content.ts";

const COMMANDS = registry.list().map(command_meta);
const lookup = create_word_lookup(COMMANDS, {});
const SOURCES = { search_engines: [], containers: [] };

const GROUPS: SessionItem[] = [
  { ref: "7", name: "Work", description: "" },
  { ref: "9", name: "Play #9", description: "collapsed" },
  { ref: "12", name: "Play #12", description: "" },
];

// `groups.items` is what the tab model holds now, so a test closes a group by taking it out.
const make = (line: string, groups: { items: SessionItem[] } = { items: GROUPS }) => {
  const live = create_live_source({ ask: async () => ({ items: [] }) as never, tabs: () => [], groups: () => groups.items, all_tabs: () => [], on_ready: () => session.source_ready() });
  const session = create_session({
    history: [],
    parse: (text) => parse_command_line(lookup, text, SOURCES),
    peek: ((kind) => (kind === "groups" ? groups.items : kind === "tabs" ? undefined : live.peek(kind))) as Peek,
    complete: create_completer(lookup, COMMANDS, {}, SOURCES, "normal", live),
  });
  session.open(line);
  return session;
};

const enter_list = (session: ReturnType<typeof make>) => session.run("cmdline.next_completion", { into_list: true });
const calls_of = (effect: ReturnType<ReturnType<typeof make>["run"]>) => (effect.kind === "run_verb" ? effect.invocations : []);

test("group rows carry the group id as their ref on tabgroup.close and tabgroup.name lines", () => {
  for (const line of ["tabgroup.close ", "tabgroup.name --group="]) {
    const session = make(line);
    assert.deepEqual(session.get_rows().map((row) => [row.kind, row.row_ref]).sort(), [["group", "12"], ["group", "7"], ["group", "9"]], line);
  }
});

test("the ga picker, tabgroup.add and tabgroup.close_others list groups with no kind", () => {
  for (const line of ['tab.act --group --group="', "tabgroup.add ", "tabgroup.close_others "]) {
    const session = make(line);
    assert.equal(session.get_rows().length, 3, line);
    assert.deepEqual(session.get_rows().map((row) => [row.kind, row.row_ref]), [[undefined, undefined], [undefined, undefined], [undefined, undefined]], line);
  }
  const session = make("tabgroup.add ");
  enter_list(session);
  assert.notEqual(session.get_mode(), "list_group");
});

test("Tab on a tabgroup.close line starts list mode and x closes the highlighted group by id", () => {
  const session = make("tabgroup.close ");
  enter_list(session);
  assert.equal(session.get_mode(), "list_group");
  assert.equal(session.get_prompt(), "group: ");
  const calls = calls_of(session.run("tabgroup.close", undefined, { param: "id" }));
  assert.deepEqual(calls, [{ id: "tabgroup.close", args: { id: "7" } }]);
  assert.equal(check_args(registry.get("tabgroup.close")!, calls[0]!.args ?? {}).ok, true);
});

test("x closes each marked group with its own call, and a mark drops when its group closes elsewhere", () => {
  const groups = { items: GROUPS };
  const session = make("tabgroup.close ", groups);
  enter_list(session);
  session.run("list.select", { action: "all" });
  assert.deepEqual(calls_of(session.run("tabgroup.close", undefined, { param: "id" })).map((call) => call.args), [{ id: "7" }, { id: "9" }, { id: "12" }]);
  groups.items = [GROUPS[0]!, GROUPS[2]!];
  assert.deepEqual(calls_of(session.run("tabgroup.close", undefined, { param: "id" })).map((call) => call.args), [{ id: "7" }, { id: "12" }]);
});

test("r asks for the new title and renames the highlighted group only, whatever is marked", () => {
  const session = make("tabgroup.name --group=");
  enter_list(session);
  session.run("list.select", { action: "all" });
  session.run("list.move", { to: "next" });
  assert.equal(session.run("tabgroup.name", undefined, { param: "title" }).kind, "render");
  assert.equal(session.get_prompt(), "title: ");
  session.edit("Reading list");
  const calls = calls_of(session.run("cmdline.submit", undefined));
  assert.deepEqual(calls, [{ id: "tabgroup.name", args: { title: "Reading list", id: "9" } }]);
  assert.equal(check_args(registry.get("tabgroup.name")!, calls[0]!.args ?? {}).ok, true);
});

test("x sends the close of the group that holds the line's tab last, whatever its place in the list", () => {
  const groups = { items: [{ ...GROUPS[0]!, holds_line: true as const }, GROUPS[1]!, GROUPS[2]!] };
  const session = make("tabgroup.close ", groups);
  enter_list(session);
  session.run("list.select", { action: "all" });
  assert.deepEqual(calls_of(session.run("tabgroup.close", undefined, { param: "id" })).map((call) => call.args), [{ id: "9" }, { id: "12" }, { id: "7" }]);
});
