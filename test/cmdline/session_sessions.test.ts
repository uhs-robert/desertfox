// List mode on session rows: Tab starts it, x deletes the marked rows or the highlighted one, and r renames the highlighted one through the value picker.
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


const SESSIONS = [
  { name: "work", description: "3 tabs" },
  { name: "kt work", description: "2 tabs" },
  { name: "-odd @", description: "1 tab" },
];

test("Tab on a session.rename line starts list mode and x deletes the highlighted session by name", async () => {
  const session = await make("session.rename ", { sessions: SESSIONS });
  session.run("cmdline.next_completion", { into_list: true });
  assert.equal(session.get_prompt(), "session: ");
  assert.equal(session.get_mode(), "list_session");
  const effect = session.run("session.delete", undefined, { param: "name" });
  assert.deepEqual(effect.kind === "run_verb" && effect.invocations, [{ id: "session.delete", args: { name: "work" } }]);
});

test("x deletes every marked session with one call each, and names with spaces or a leading dash pass the schema", async () => {
  const session = await make("session.delete ", { sessions: SESSIONS });
  session.run("cmdline.next_completion", { into_list: true });
  session.run("list.select", { action: "toggle" });
  session.run("list.move", { to: "last" });
  session.run("list.select", { action: "toggle" });
  const effect = session.run("session.delete", undefined, { param: "name" });
  const calls = effect.kind === "run_verb" ? effect.invocations : [];
  assert.deepEqual(calls.map((call) => call.args), [{ name: "work" }, { name: "-odd @" }]);
  for (const call of calls) assert.equal(check_args(registry.get("session.delete")!, call.args ?? {}).ok, true);
});

test("r asks for the new name and renames the highlighted session only, whatever is marked", async () => {
  const session = await make("session.rename ", { sessions: SESSIONS });
  session.run("cmdline.next_completion", { into_list: true });
  session.run("list.select", { action: "toggle" });
  session.run("list.move", { to: "last" });
  session.run("list.select", { action: "toggle" });
  session.run("list.move", { to: "first" });
  session.run("list.move", { to: "next" });
  const opened = session.run("session.rename", undefined, { param: "to" });
  assert.equal(opened.kind, "render");
  assert.equal(session.get_prompt(), "to: ");
  session.edit("my work");
  const effect = session.run("cmdline.submit", undefined);
  const calls = effect.kind === "run_verb" ? effect.invocations : [];
  assert.deepEqual(calls, [{ id: "session.rename", args: { name: "kt work", to: "my work" } }]);
  assert.equal(check_args(registry.get("session.rename")!, calls[0]!.args ?? {}).ok, true);
});

// Renames the second row (`kt work`) through the picker. The store gives the renamed session the last place, which the next answer shows.
const rename_second = async (typed: string, after: { name: string; description: string }[]) => {
  const answers = { sessions: SESSIONS };
  const session = await make("session.rename ", answers);
  session.run("cmdline.next_completion", { into_list: true });
  session.run("list.move", { to: "next" });
  session.run("session.rename", undefined, { param: "to" });
  session.edit(typed);
  session.run("cmdline.submit", undefined);
  answers.sessions = after;
  await session.live.refresh(["sessions"]);
  await new Promise((resolve) => setTimeout(resolve, 0));
  return session;
};

const highlighted_name = (session: Awaited<ReturnType<typeof make>>) => session.get_rows()[session.get_selected()]?.name;

test("after r the cursor lands on the renamed row, found by the name the store keeps", async () => {
  const kept = [SESSIONS[0]!, SESSIONS[2]!, { name: "my work", description: "2 tabs" }];
  const session = await rename_second("  my   work ", kept);
  assert.equal(session.get_prompt(), "session: ");
  assert.equal(highlighted_name(session), "my work");
});

test("after a refused r the cursor stays on the old row", async () => {
  const session = await rename_second("work", SESSIONS);
  assert.equal(session.get_prompt(), "session: ");
  assert.equal(highlighted_name(session), "kt work");
});

test("a key that binds the new name skips the picker and the cursor still follows the stored name", async () => {
  const answers = { sessions: SESSIONS };
  const session = await make("session.rename ", answers);
  session.run("cmdline.next_completion", { into_list: true });
  session.run("list.move", { to: "next" });
  const effect = session.run("session.rename", { to: "  my   work " });
  assert.deepEqual(effect.kind === "run_verb" && effect.invocations, [{ id: "session.rename", args: { to: "  my   work ", name: "kt work" } }]);
  answers.sessions = [SESSIONS[0]!, SESSIONS[2]!, { name: "my work", description: "2 tabs" }];
  await session.live.refresh(["sessions"]);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(highlighted_name(session), "my work");
});
