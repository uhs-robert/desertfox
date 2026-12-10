// List mode on mark and quickmark rows: Tab starts it, and x deletes the marked rows, or the highlighted one, by key letter.
import assert from "node:assert/strict";
import { test } from "node:test";
import "../../src/background/command_modules.ts";
import { create_session } from "../../src/cmdline/session.ts";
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

const make = async (line: string, answers: Record<string, CompleteItemsAnswer["items"]>, { cached_before = [] as ("quickmarks" | "marks")[] } = {}) => {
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
  // A source an earlier list of this line already read, so its snapshot is older than the one the list shows.
  for (const kind of cached_before) live.read(kind);
  await new Promise((resolve) => setTimeout(resolve, 0));
  session.open(line);
  await new Promise((resolve) => setTimeout(resolve, 0));
  return session;
};

const MARKS = [
  { name: "a", description: "top of this page" },
  { name: "b", description: "middle" },
  { name: "C", description: "global" },
];

test("Tab on a mark row starts list mode and x deletes the highlighted mark", async () => {
  const session = await make("mark.delete ", { marks: MARKS });
  session.run("cmdline.next_completion", { into_list: true });
  assert.equal(session.get_prompt(), "mark: ");
  assert.equal(session.get_mode(), "list_mark");
  const effect = session.run("mark.delete", undefined, { param: "mark" });
  assert.deepEqual(effect.kind === "run_verb" && effect.invocations, [{ id: "mark.delete", args: { mark: "a" } }]);
});

test("x deletes every marked mark with one call each, in list order, and each call passes the command's schema", async () => {
  const session = await make("mark.delete ", { marks: MARKS });
  session.run("cmdline.next_completion", { into_list: true });
  session.run("list.select", { action: "toggle" });
  session.run("list.move", { to: "last" });
  session.run("list.select", { action: "toggle" });
  const effect = session.run("mark.delete", undefined, { param: "mark" });
  assert.equal(effect.kind, "run_verb");
  const calls = effect.kind === "run_verb" ? effect.invocations : [];
  assert.deepEqual(calls.map((call) => call.args), [{ mark: "a" }, { mark: "C" }]);
  for (const call of calls) assert.equal(check_args(registry.get("mark.delete")!, call.args ?? {}).ok, true);
});

test("the quickmark list enters its own mode and x names the quickmarks by key", async () => {
  const session = await make("quickmark.delete ", { saved_quickmarks: [{ name: "g", description: "github.com" }, { name: "1", description: "example.org" }] });
  session.run("cmdline.next_completion", { into_list: true });
  assert.equal(session.get_prompt(), "quickmark: ");
  assert.equal(session.get_mode(), "list_quickmark");
  session.run("list.select", { action: "all" });
  const effect = session.run("quickmark.delete", undefined, { param: "quickmark" });
  const calls = effect.kind === "run_verb" ? effect.invocations : [];
  assert.deepEqual(calls.map((call) => call.args), [{ quickmark: "g" }, { quickmark: "1" }]);
  for (const call of calls) assert.equal(check_args(registry.get("quickmark.delete")!, call.args ?? {}).ok, true);
});

test("a source read again drops the deleted marks from the list", async () => {
  const answers: Record<string, CompleteItemsAnswer["items"]> = { marks: MARKS };
  const live_asks: string[] = [];
  const live = create_live_source({
    ask: async (kind) => {
      live_asks.push(kind);
      return { items: answers[kind] ?? [] } as CompleteItemsAnswer;
    },
    tabs: () => [],
    groups: () => [],
    all_tabs: () => [],
    on_ready: () => undefined,
  });
  live.read("marks");
  await new Promise((resolve) => setTimeout(resolve, 0));
  answers.marks = MARKS.slice(1);
  live.refresh(["marks", "saved_quickmarks"]);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(live_asks, ["marks", "marks"], "a kind never read is not fetched");
  const read = live.read("marks");
  assert.deepEqual(read.loading ? [] : read.items.map((item) => item.name), ["b", "C"]);
});

test("an older full quickmark table in the cache does not drop a displayed saved row from the call", async () => {
  const session = await make("quickmark.delete ", { quickmarks: [{ name: "a", description: "a.test" }], saved_quickmarks: [{ name: "a", description: "a.test" }, { name: "b", description: "b.test" }] }, { cached_before: ["quickmarks"] });
  session.run("cmdline.next_completion", { into_list: true });
  session.run("list.select", { action: "all" });
  const effect = session.run("quickmark.delete", undefined, { param: "quickmark" });
  const calls = effect.kind === "run_verb" ? effect.invocations : [];
  assert.deepEqual(calls.map((call) => call.args), [{ quickmark: "a" }, { quickmark: "b" }]);
});
