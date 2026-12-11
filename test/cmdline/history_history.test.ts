// List mode on history rows, end to end through the real ranking: the session, the page's ranked client, the rank service and the Worker's index (`test/support/rank_pipeline.ts`).
// The test stands in for the background's run of `history.delete`: it takes the address out of the history and fires the removal event, as Firefox does.
import assert from "node:assert/strict";
import { test } from "node:test";
import "../../src/background/command_modules.ts";
import { create_session } from "./session_with_list.ts";
import { create_completer } from "../../src/shared/completion/sources.ts";
import type { Row } from "../../src/shared/completion/sources.ts";
import type { Peek } from "../../src/shared/completion/live.ts";
import { create_live_source } from "../../src/shared/completion/live.ts";
import { create_word_lookup } from "../../src/shared/completion/word_lookup.ts";
import { check_args } from "../../src/shared/registry/check_args.ts";
import { parse_command_line } from "../../src/shared/registry/command_line.ts";
import { command_meta } from "../../src/shared/registry/commands_file.ts";
import { registry } from "../../src/shared/registry/builtin.ts";
import type { RankInputs } from "../../src/background/completion_rank.ts";
import type { TabItem } from "../../src/shared/messages/content.ts";
import { rank_pipeline } from "../support/rank_pipeline.ts";
import type { Visit } from "../support/rank_pipeline.ts";

const COMMANDS = registry.list().map(command_meta);
const lookup = create_word_lookup(COMMANDS, {});
const SOURCES = { search_engines: [], containers: [] };
const NOW = Date.now();
const visit = (name: string, age: number): Visit => ({ url: `https://${name}.test/`, title: name, lastVisitTime: NOW - age, visitCount: 1 });

async function make(line: string, history: Visit[], bookmarks: { title: string; url: string }[] = []) {
  const pipeline = rank_pipeline({
    history: () => history,
    inputs: async (source, asker): Promise<RankInputs> =>
      source === "history" ? { source, incognito: asker.incognito, max: 20 } : source === "open" ? { source, incognito: asker.incognito, sources: ["bookmarks", "history"], history_max: 10, bookmarks } : { source, incognito: asker.incognito, quickmarks: {}, bookmarks: [], closed: [], tabs: [], tab_used: {}, history_max: 10 },
  });
  pipeline.service.start();
  await pipeline.settle();
  const port = pipeline.line(() => session.source_ready());
  const live = create_live_source({ ask: async () => ({ items: [] }) as never, tabs: () => [], groups: () => [], all_tabs: () => [], on_ready: () => session.source_ready() });
  const session = create_session({
    history: [],
    parse: (text) => parse_command_line(lookup, text, SOURCES),
    peek: (() => undefined) as Peek,
    complete: create_completer(lookup, COMMANDS, {}, SOURCES, "normal", live, [], port.client),
  });
  session.open(line);
  await pipeline.settle();
  // The background's run of one delete: Firefox drops the address, then fires the removal.
  const run_delete = (url: string) => {
    history.splice(history.findIndex((item) => item.url === url), 1);
    pipeline.service.visit_removed({ allHistory: false, urls: [url] });
  };
  return Object.assign(session, { pipeline, run_delete });
}

type Session = Awaited<ReturnType<typeof make>>;
const names = (session: Session) => session.get_rows().map((row) => row.name);
const highlighted_ref = (session: Session) => session.get_rows()[session.get_selected()]?.row_ref;
const enter_list = (session: Session) => session.run("cmdline.next_completion", { into_list: true });
const delete_verb = (session: Session) => session.run("history.delete", undefined, { param: "url" });
const calls_of = (effect: ReturnType<Session["run"]>) => (effect.kind === "run_verb" ? effect.invocations : []);

test("history rows carry the history kind and their address, and Tab starts list mode on them", async () => {
  const session = await make("history ", [visit("alpha", 1), visit("beta", 2)]);
  assert.deepEqual(session.get_rows().map((row) => [row.kind, row.row_ref]), [["history", "https://alpha.test/"], ["history", "https://beta.test/"]]);
  enter_list(session);
  assert.equal(session.get_mode(), "list_history");
  assert.equal(session.get_prompt(), "history: ");
});

test("Tab on a lone history match starts list mode instead of inserting the address", async () => {
  const session = await make("history bet", [visit("alpha", 1), visit("beta", 2)]);
  assert.deepEqual(names(session), ["beta"]);
  enter_list(session);
  assert.equal(session.get_mode(), "list_history");
  assert.equal(session.get_text(), "history https://beta.test/ ");
});

test("x deletes the highlighted row by its address, and each call passes the schema", async () => {
  const session = await make("history ", [visit("alpha", 1), visit("beta", 2)]);
  enter_list(session);
  const calls = calls_of(delete_verb(session));
  assert.deepEqual(calls, [{ id: "history.delete", args: { url: "https://alpha.test/" } }]);
  for (const call of calls) assert.equal(check_args(registry.get("history.delete")!, call.args ?? {}).ok, true);
  session.run_delete("https://alpha.test/");
  await session.pipeline.settle();
  assert.deepEqual(names(session), ["beta"]);
  assert.equal(highlighted_ref(session), "https://beta.test/");
});

test("x on 30 marked rows sends one call each, drops their marks, and the cursor waits on its row, then lands on the next unmarked row", async () => {
  const history = Array.from({ length: 40 }, (_, index) => visit(`page${index}`, index));
  const session = await make("history page", history);
  assert.equal(session.get_rows().length, 40);
  enter_list(session);
  for (let index = 0; index < 30; index++) session.run("list.select", { action: "toggle" });
  session.run("list.move", { to: "first" });
  const first = highlighted_ref(session);
  const kept = session.get_rows()[30]!.row_ref;
  const calls = calls_of(delete_verb(session));
  assert.equal(calls.length, 30);
  assert.deepEqual(new Set(calls.map((call) => call.args?.url)), new Set(session.get_rows().slice(0, 30).map((row) => row.row_ref)));
  assert.deepEqual([...session.get_marks()], []);
  // Each removal re-ranks the list while the next delete is on its way. The cursor never visits a row it does not belong on.
  const seen = new Set<string | undefined>();
  for (const call of calls) {
    session.run_delete(String(call.args?.url));
    await new Promise((resolve) => setImmediate(resolve));
    seen.add(highlighted_ref(session));
  }
  await session.pipeline.settle();
  seen.add(highlighted_ref(session));
  assert.deepEqual([...seen].filter((ref) => ref !== first && ref !== kept), []);
  assert.deepEqual(session.get_rows().map((row) => row.row_ref), history.map((item) => item.url));
  assert.equal(session.get_rows().length, 10);
  assert.equal(highlighted_ref(session), kept);
  assert.equal(session.get_mode(), "list_history");
});

test("a removal from another window takes the row out of an open list, and a visit leaves the list as it is", async () => {
  const history = [visit("alpha", 1), visit("beta", 2), visit("gamma", 3)];
  const session = await make("history ", history);
  enter_list(session);
  session.run("list.move", { to: "next" });
  history.unshift(visit("delta", 0));
  session.pipeline.service.visited(visit("delta", 0));
  await session.pipeline.settle();
  assert.deepEqual(names(session), ["alpha", "beta", "gamma"]);
  session.run_delete("https://gamma.test/");
  await session.pipeline.settle();
  assert.deepEqual(names(session), ["delta", "alpha", "beta"]);
  assert.equal(highlighted_ref(session), "https://beta.test/");
});

test("a history clear empties the list", async () => {
  const history = [visit("alpha", 1), visit("beta", 2)];
  const session = await make("history ", history);
  history.splice(0);
  session.pipeline.service.visit_removed({ allHistory: true, urls: [] });
  await session.pipeline.settle();
  assert.deepEqual(names(session), []);
});

test("in the open list only the history rows take a kind, and x on one skips the bookmark rows when the cursor moves on", async () => {
  const session = await make("open ", [visit("alpha", 1), visit("beta", 2), visit("gamma", 3)], [{ title: "Beta mark", url: "https://beta.test/" }, { title: "Zeta mark", url: "https://zeta.test/" }]);
  const tagged = () => session.get_rows().map((row) => [row.tag, row.kind ?? "-"]);
  assert.deepEqual(tagged(), [["bm", "-"], ["bm", "-"], ["hist", "history"], ["hist", "history"]]);
  assert.ok(tagged().some(([tag, kind]) => tag === "hist" && kind === "history"));
  // Tab on a bookmark row previews it, and the next Tab that reaches a history row starts list mode.
  assert.equal(tagged()[0]![0], "bm");
  enter_list(session);
  assert.equal(session.get_mode(), "cmdline");
  enter_list(session);
  enter_list(session);
  assert.equal(session.get_mode(), "list_history");
  const at = highlighted_ref(session);
  const calls = calls_of(delete_verb(session));
  assert.deepEqual(calls.map((call) => call.args?.url), [at]);
  session.run_delete(at!);
  await session.pipeline.settle();
  const highlighted = session.get_rows()[session.get_selected()];
  assert.equal(highlighted?.kind, "history");
  assert.notEqual(highlighted?.row_ref, at);
});

// A finder list as the page builds it: tab rows, a bookmark row and history rows, with the tab model behind the tab rows.
const plain = (name: string, extra: Partial<Row> = {}): Row => ({ name, insert: `${name} `, description: "", args: "", also_named: [], keywords: [], usage: "", ...extra });
const finder_rows: Row[] = [
  plain("T5", { kind: "tab", row_ref: "5", tab: { id: 5, status: "", flags: [] } }),
  plain("Bookmark", { tag: "bm" }),
  plain("alpha", { tag: "hist", kind: "history", row_ref: "https://alpha.test/" }),
  plain("beta", { tag: "hist", kind: "history", row_ref: "https://beta.test/" }),
];

test("in a mixed list x acts on the marked history rows, counts the marked tab as skipped and keeps its mark", () => {
  const session = create_session({
    history: [],
    parse: () => ({ kind: "error", error: "no" }),
    complete: () => ({ rows: finder_rows as never, start: 0, end: 0, listing: true }),
    peek: ((kind) => (kind === "tabs" ? [{ id: 5, number: 1, title: "T5", url: "https://t.test/" } as TabItem] : undefined)) as Peek,
  });
  session.edit("f");
  session.run("cmdline.next_completion", { into_list: true });
  session.run("list.select", { action: "all" });
  assert.deepEqual([...session.get_marks()].sort(), ["history:https://alpha.test/", "history:https://beta.test/", "tab:5"]);
  session.run("list.move", { to: "last" });
  assert.equal(session.get_mode(), "list_history");
  const effect = session.run("history.delete", undefined, { param: "url" });
  assert.deepEqual(calls_of(effect).map((call) => call.args), [{ url: "https://alpha.test/" }, { url: "https://beta.test/" }]);
  assert.equal(session.get_message(), "skipped 1 marked row of another kind");
  assert.deepEqual([...session.get_marks()], ["tab:5"]);
});

test("with only a tab marked, x on a history row runs nothing and asks for a history row", () => {
  const session = create_session({
    history: [],
    parse: () => ({ kind: "error", error: "no" }),
    complete: () => ({ rows: finder_rows as never, start: 0, end: 0, listing: true }),
    peek: ((kind) => (kind === "tabs" ? [{ id: 5, number: 1, title: "T5", url: "https://t.test/" } as TabItem] : undefined)) as Peek,
  });
  session.edit("f");
  session.run("cmdline.next_completion", { into_list: true });
  session.run("list.select", { action: "toggle" });
  session.run("list.move", { to: "last" });
  assert.deepEqual(session.run("history.delete", undefined, { param: "url" }), { kind: "render" });
  assert.equal(session.get_message(), "select a history row first");
  assert.deepEqual([...session.get_marks()], ["tab:5"]);
});
