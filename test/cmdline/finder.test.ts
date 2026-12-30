import type { Peek } from "../../src/shared/completion/live.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { anything_ranked } from "../../src/shared/completion/anything.ts";
import type { FinderInput } from "../../src/shared/completion/anything.ts";
import { ranked_items, reply_for } from "../support/ranked_items.ts";
import { ranking_of } from "../../src/background/completion_rank.ts";
import { RANKED_ROWS } from "../../src/shared/rank_port.ts";
import { create_model_client } from "../../src/shared/completion/model_client.ts";
import { create_live_source } from "../../src/shared/completion/live.ts";
import { create_completer } from "../../src/shared/completion/sources.ts";
import { create_session } from "./session_with_list.ts";
import { decode_ref, FINDER_PARAM } from "../../src/shared/anything_ref.ts";
import type { AnythingRef } from "../../src/shared/anything_ref.ts";
import type { CommandMeta } from "../../src/shared/command.ts";
import type { AnythingItems, CompleteItemsAnswer, EngineItem, TabItem } from "../../src/shared/messages/content.ts";
import { parse_command_line } from "../../src/shared/registry/index.ts";
import { create_word_lookup } from "../../src/shared/completion/word_lookup.ts";
import type { Row } from "../../src/shared/completion/sources.ts";

const LOADED_FINDER = () => ({ ready: true as const, api: { anything_ranked } });

const COMMANDS: CommandMeta[] = [
  {
    id: "open.anything",
    name: "anything",
    label: "Find anything",
    intent: "Find a page.",
    params: [
      { name: "query", type: "string", rest: true, main: true, values: { from: "anything" } },
      { name: "where", type: "enum", values: ["here", "tab", "background", "window"], default: "here", short: { tab: "t", background: "b", window: "w" } },
    ],
  },
  { id: "tab.close", name: "tab.close", label: "Close", intent: "Close." },
];
const lookup = create_word_lookup(COMMANDS, {});
const ENGINES: EngineItem[] = [
  { name: "duck", label: "DuckDuckGo", available: true },
  { name: "github", label: "GitHub", available: true, keyword: "gh" },
  { name: "wiki", label: "Wikipedia", available: false, keyword: "w" },
];

const tab = (id: number, title: string, url: string, extra: Partial<TabItem> = {}): TabItem => ({ id, number: id, title, url, ...extra });
const TABS: TabItem[] = [tab(1, "Current page", "https://current.test/", { active: true }), tab(2, "Alpha notes", "https://alpha.test/"), tab(3, "Beta notes", "https://beta.test/")];
const ITEMS: AnythingItems = {
  tab_used: { 1: 900, 2: 100, 3: 500 },
  tab_boost: {},
  sites: [],
  quickmarks: [
    { key: "a", url: "https://alpha.test/" },
    { key: "n", url: "https://notes.test/" },
  ],
  bookmarks: [
    { title: "Notes bookmark", url: "https://notes.test/" },
    { title: "Other notes", url: "https://other.test/" },
  ],
  history: [
    { title: "History notes", url: "https://history.test/" },
    { title: "Other notes", url: "https://other.test/" },
    { title: "Current page", url: "https://current.test/" },
  ],
  closed: [{ session_id: "s9", title: "Closed notes", url: "https://closed.test/" }],
  history_max: 1,
};

function make(items: AnythingItems = ITEMS) {
  const live = create_live_source({
    ask: async (kind): Promise<CompleteItemsAnswer | undefined> => ({ items: (kind === "engines" ? ENGINES : items) as CompleteItemsAnswer["items"] }),
    tabs: () => TABS,
    groups: () => [],
    all_tabs: () => TABS,
    on_ready: () => {},
  });
  const session = create_session({
    history: [],
    parse: (text) => parse_command_line(lookup, text, { search_engines: [], containers: [] }),
    complete: create_completer(lookup, COMMANDS, {}, { search_engines: [], containers: [] }, "normal", live, [], ranked_items({ anything: items }), [], undefined, undefined, LOADED_FINDER),
    has_param: (command_id, name) => lookup.find(command_id)?.params?.some((param) => param.name === name) === true,
    peek: ((kind) => (kind === "tabs" ? TABS : undefined)) as Peek,
    precheck: () => undefined,
  });
  session.open("anything ");
  const type = async (text: string) => {
    session.edit(`anything ${text}`);
    await new Promise((resolve) => setTimeout(resolve, 0));
    session.source_ready();
  };
  return { session, type };
}

// The finder's rows as the page builds them from the background's answer for these items.
const finder_rows = ({ items, ...input }: Omit<FinderInput, "reply"> & { items: AnythingItems }) => anything_ranked({ ...input, reply: reply_for({ source: "anything", items }, input.word, new Set(input.tabs.map((tab) => tab.url)).size) });

const names = (rows: readonly Row[]) => rows.map((row) => `${row.tag ?? "tab"}:${row.name}`);
const ref_of = (row: Row | undefined): AnythingRef | undefined => (row?.ref === undefined ? undefined : decode_ref(row.ref));

test("empty query: quickmarks, tabs by last use without the current one, history, closed tabs; no bookmarks or search rows", async () => {
  const { session, type } = make();
  await type("");
  // The history row of an address that is a tab or a quickmark is gone. The history cap is 1.
  assert.deepEqual(names(session.get_rows()), ["qm:n", "tab:3: Beta notes", "tab:2: Alpha notes", "hist:History notes", "closed:Closed notes"]);
  // The alpha quickmark shows as the tab, so no `a` quickmark row.
  assert.equal(session.get_selected(), -1);
});

test("only the tab and history rows carry a list kind, in the empty list and for a typed query", async () => {
  const { session, type } = make();
  const kinds = () => session.get_rows().map((row) => `${row.tag ?? "tab"}:${row.kind ?? "-"}:${row.row_ref ?? "-"}`).filter((cell) => !cell.startsWith("tab:"));
  await type("");
  assert.deepEqual(kinds(), ["qm:-:-", "hist:history:https://history.test/", "closed:-:-"]);
  await type("notes");
  assert.deepEqual(kinds(), ["qm:-:-", "bm:-:-", "hist:history:https://history.test/", "closed:-:-", "search:-:-"]);
  assert.ok(session.get_rows().filter((row) => row.tag === undefined).every((row) => row.kind === "tab"));
});

test("typed query: one ranked list, an equal score keeps the group order, and an address shows once, as the first group that holds it", async () => {
  const { session, type } = make();
  await type("notes");
  // The `n` quickmark hides the "Notes bookmark" row and matches by its title. The equal title hits keep the old order: tabs, quickmarks, bookmarks, history, closed tabs.
  assert.deepEqual(names(session.get_rows()), [
    "tab:3: Beta notes",
    "tab:2: Alpha notes",
    "qm:n",
    "bm:Other notes",
    "hist:History notes",
    "closed:Closed notes",
    "search:Search: notes",
  ]);
});

test("typed query: a strong history hit leads a weak tab hit, and use raises a row past an equal hit", () => {
  const input = { usage: "", engines: ENGINES, tabs: [{ row: { name: "1: Digital tools", insert: "", description: "https://mail.test/", args: "", also_named: [], keywords: [], usage: "" }, url: "https://mail.test/", id: 1, last_used: 0, current: false }] };
  const items: AnythingItems = { ...ITEMS, tab_boost: {}, quickmarks: [], bookmarks: [], closed: [], history: [{ title: "git", url: "https://git.test/" }, { title: "A git page", url: "https://a.test/" }, { title: "B git page", url: "https://b.test/", boost: 0.3 }] };
  assert.deepEqual(names(finder_rows({ ...input, items, word: "git" })), ["hist:git", "hist:B git page", "hist:A git page", "tab:1: Digital tools", "search:Search: git"]);
});

test("typed query: a visited host gives a site row that ranks by its use, unless a tab holds its home page", () => {
  const items: AnythingItems = { ...ITEMS, quickmarks: [], bookmarks: [], closed: [], history: [{ title: "Pull requests", url: "https://github.com/pulls" }], sites: [{ url: "https://github.com/", boost: 0.6 }, { url: "https://www.gitlab.com/", boost: 0.2 }] };
  const input = { usage: "", engines: ENGINES, tabs: [], items };
  const rows = finder_rows({ ...input, word: "git" });
  assert.deepEqual(names(rows), ["site:github.com", "site:www.gitlab.com", "hist:Pull requests", "search:Search: git"]);
  assert.deepEqual(ref_of(rows[0]), { kind: "page", url: "https://github.com/" });
  // One letter is too short for a site row.
  assert.deepEqual(names(finder_rows({ ...input, word: "g" })), ["hist:Pull requests", "search:Search: g"]);
  const tab_row = { name: "1: GitHub", insert: "", description: "https://github.com/", args: "", also_named: [], keywords: [], usage: "" };
  assert.deepEqual(names(finder_rows({ ...input, items: { ...items, tab_boost: { 1: 0.3 } }, tabs: [{ row: tab_row, url: "https://github.com/", id: 1, last_used: 0, current: false }], word: "git" })), ["tab:1: GitHub", "site:www.gitlab.com", "hist:Pull requests", "search:Search: git"]);
});

test("the first row is highlighted as the user types and the last row searches the default engine", async () => {
  const { session, type } = make();
  await type("notes");
  assert.equal(session.get_selected(), 0);
  assert.deepEqual(ref_of(session.get_rows().at(-1)), { kind: "web", query: "notes" });
});

test("Enter submits the highlighted row's reference, and a preview moves it", async () => {
  const { session, type } = make();
  await type("notes");
  let effect = session.run("cmdline.submit", undefined);
  assert.equal(effect.kind, "submit");
  assert.deepEqual(decode_ref((effect as { invocation: { args: Record<string, string> } }).invocation.args[FINDER_PARAM] as string), { kind: "tab", id: 3 });
  session.run("cmdline.history", { direction: "next" });
  assert.equal(session.get_selected(), 1);
  effect = session.run("cmdline.submit", undefined);
  assert.deepEqual(decode_ref((effect as { invocation: { args: Record<string, string> } }).invocation.args[FINDER_PARAM] as string), { kind: "tab", id: 2 });
});

test("Up on the highlighted first row previews it, as on any list", async () => {
  const { session, type } = make();
  await type("notes");
  const typed = session.get_text();
  session.run("cmdline.history", { direction: "prev" });
  assert.notEqual(session.get_text(), typed);
  assert.equal(session.get_selected(), 0);
});

test("Shift+Enter sets where on a command that has it, and Enter keeps the typed one", async () => {
  const { session, type } = make();
  await type("notes");
  const shifted = session.run("cmdline.submit", { where: "tab" });
  assert.equal((shifted as { invocation: { args: Record<string, string> } }).invocation.args.where, "tab");
  // The compiled keymap gives plain Enter an empty where.
  const empty = session.run("cmdline.submit", { where: "" });
  assert.equal((empty as { invocation: { args: Record<string, string> } }).invocation.args.where, undefined);
  const plain = session.run("cmdline.submit", undefined);
  assert.equal((plain as { invocation: { args: Record<string, string> } }).invocation.args.where, undefined);
  session.edit("tab.close");
  const without = session.run("cmdline.submit", { where: "tab" });
  assert.equal((without as { invocation: { args?: Record<string, string> } }).invocation.args?.where, undefined);
});

test("with no query nothing is highlighted and Enter has no row to open", async () => {
  const { session, type } = make();
  await type("");
  const effect = session.run("cmdline.submit", undefined);
  assert.equal((effect as { invocation: { args?: Record<string, string> } }).invocation.args?.[FINDER_PARAM], undefined);
});

test("row keys act on the highlighted tab row", async () => {
  const { session, type } = make();
  await type("alpha");
  assert.equal(session.get_rows()[0]?.tab?.id, 2);
  assert.deepEqual([session.get_rows()[0]?.kind, session.get_rows()[0]?.row_ref], ["tab", "2"]);
  const effect = session.run("tab.act", { action: "close", force: false });
  assert.deepEqual(effect, { kind: "run_verb", kind_name: "tab", invocations: [{ id: "tab.act", args: { action: "close", force: false, tabs: "2" } }] });
});

test("an engine keyword with a space and more text puts that engine's row before the default row", () => {
  const input = { usage: "", tabs: [], items: { ...ITEMS, quickmarks: [], bookmarks: [], history: [], closed: [] }, engines: ENGINES };
  const rows = (word: string) => finder_rows({ ...input, word });
  assert.deepEqual(rows("gh some repo").map(ref_of), [
    { kind: "engine", engine: "github", query: "some repo" },
    { kind: "web", query: "gh some repo" },
  ]);
  // Case-sensitive, no text after it, no space, and an engine the page cannot fill give the default row only.
  for (const word of ["GH repo", "gh ", "gh", "w repo"]) assert.deepEqual(rows(word).map(ref_of), [{ kind: "web", query: word.trim() }], word);
  assert.deepEqual(rows(""), []);
});

test("a reference round trips and a plain query is not one", () => {
  const ref: AnythingRef = { kind: "engine", engine: "github", query: "a b" };
  assert.deepEqual(decode_ref(JSON.stringify(ref)), undefined);
  assert.equal(decode_ref("plain text"), undefined);
  assert.equal(decode_ref("\u0001{\"kind\":\"tab\",\"id\":\"x\"}"), undefined);
  assert.equal(decode_ref("\u0001nope"), undefined);
});

test("speed: ranking 1000 history rows, 3000 bookmarks and 300 tabs per key", async () => {
  const many: AnythingItems = {
    ...ITEMS,
    history: Array.from({ length: 1000 }, (_, index) => ({ title: `History page ${index} about topic ${index % 17}`, url: `https://h${index}.example.test/path/${index}` })),
    bookmarks: Array.from({ length: 3000 }, (_, index) => ({ title: `Bookmark ${index} on subject ${index % 23}`, url: `https://b${index}.example.test/read/${index}` })),
  };
  const tabs = Array.from({ length: 300 }, (_, index) => tab(index + 10, `Tab ${index} reading`, `https://t${index}.example.test/`));
  const finder_tabs = tabs.map((found) => ({ row: { name: `${found.number}: ${found.title}`, insert: "", description: found.url, args: "", also_named: [], keywords: [], usage: "" }, url: found.url, id: found.id, last_used: 0, current: false }));
  // The background builds the rows once per line and ranks them per key. The page merges the tabs in.
  const ranking = ranking_of({ source: "anything", items: many });
  const text = "read topic";
  const runs = 20;
  const started = process.cpuUsage();
  for (let run = 0; run < runs; run++) {
    const word = text.slice(0, 1 + (run % 9));
    const { rows, finder } = ranking(word, RANKED_ROWS, tabs.length);
    anything_ranked({ word, usage: "", tabs: finder_tabs, engines: ENGINES, reply: { type: "ranked", seq: run, rows, partial: false, ...(finder ? { finder } : {}) } });
  }
  // CPU time, not wall clock: a loaded machine stretches the wall clock but not the work.
  const used = process.cpuUsage(started);
  const per_key = (used.user + used.system) / 1000 / runs;
  console.log(`finder per-key rank cpu time: ${per_key.toFixed(2)} ms`);
  assert.ok(per_key < 100, `${per_key} ms per key`);
});

test("empty query: only the line's own tab is left out, not the active tab of another window", async () => {
  const base = { favicon_url: "", site: "", pinned: false, muted: false, audible: false, discarded: false, previous: false, container: "", container_name: "", container_color: "", container_icon: "", group_id: -1, split_id: -1, hidden: false };
  const row = (id: number, window_id: number, active: boolean) => ({ ...base, id, window_id, index: 0, title: `Tab ${id}`, url: `https://t${id}.test/`, active, window_number: window_id === 10 ? 1 : 2 });
  const client = create_model_client({ line_window_id: 10, all_windows: false, request_resync: () => {}, on_change: () => {} });
  client.receive({ type: "snapshot", rev: 0, tabs: [row(1, 10, true), row(2, 11, true), row(3, 11, false)], groups: [] });
  const live = create_live_source({
    ask: async (kind): Promise<CompleteItemsAnswer | undefined> => ({ items: (kind === "engines" ? [] : { ...ITEMS, quickmarks: [], bookmarks: [], history: [], closed: [] }) as CompleteItemsAnswer["items"] }),
    tabs: () => client.items(),
    groups: () => [],
    all_tabs: () => client.all_items(),
    on_ready: () => {},
  });
  const complete = create_completer(lookup, COMMANDS, {}, { search_engines: [], containers: [] }, "normal", live, [], ranked_items({ anything: { ...ITEMS, quickmarks: [], bookmarks: [], history: [], closed: [] } }), [], undefined, undefined, LOADED_FINDER);
  complete("anything ", 9);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(complete("anything ", 9).rows.map((found) => found.tab?.id).sort(), [2, 3]);
});

test("a closed tab wins over the history row of its address, in the empty list and with a query", () => {
  const items: AnythingItems = {
    ...ITEMS,
    quickmarks: [],
    bookmarks: [],
    history: [
      { title: "Closed notes", url: "https://closed.test/" },
      { title: "Other history", url: "https://other-history.test/" },
    ],
    history_max: 5,
  };
  for (const word of ["", "notes"]) {
    const rows = finder_rows({ word, usage: "", tabs: [], items, engines: [] });
    const closed = rows.filter((row) => row.tag === "closed");
    assert.equal(closed.length, 1, word);
    assert.deepEqual(ref_of(closed[0]), { kind: "closed", session_id: "s9" });
    assert.equal(rows.filter((row) => row.tag === "hist" && row.description === "https://closed.test/").length, 0, word);
  }
});

test("a keyword query puts the engine row first and highlighted, ahead of a tab and a bookmark that also match", async () => {
  const items: AnythingItems = { ...ITEMS, bookmarks: [{ title: "gh rust bookmark", url: "https://rust-mark.test/" }] };
  const live_tabs = [...TABS, tab(4, "gh rust tab", "https://rust-tab.test/")];
  const live = create_live_source({
    ask: async (kind): Promise<CompleteItemsAnswer | undefined> => ({ items: (kind === "engines" ? ENGINES : items) as CompleteItemsAnswer["items"] }),
    tabs: () => live_tabs,
    groups: () => [],
    all_tabs: () => live_tabs,
    on_ready: () => {},
  });
  const session = create_session({
    history: [],
    parse: (text) => parse_command_line(lookup, text, { search_engines: [], containers: [] }),
    complete: create_completer(lookup, COMMANDS, {}, { search_engines: [], containers: [] }, "normal", live, [], ranked_items({ anything: items }), [], undefined, undefined, LOADED_FINDER),
    has_param: () => true,
    precheck: () => undefined,
  });
  session.open("anything ");
  session.edit("anything gh rust");
  await new Promise((resolve) => setTimeout(resolve, 0));
  session.source_ready();
  const rows = session.get_rows();
  assert.ok(rows.some((row) => row.tab?.id === 4) && rows.some((row) => row.tag === "bm"), "the tab and the bookmark also match");
  assert.deepEqual(ref_of(rows[0]), { kind: "engine", engine: "github", query: "rust" });
  assert.equal(session.get_selected(), 0);
  const effect = session.run("cmdline.submit", undefined) as { invocation: { args: Record<string, string> } };
  assert.deepEqual(decode_ref(effect.invocation.args[FINDER_PARAM] as string), { kind: "engine", engine: "github", query: "rust" });
  assert.deepEqual(ref_of(rows.at(-1)), { kind: "web", query: "gh rust" });
});

test("empty query: a recent page that a hidden group also holds still shows", () => {
  // Ten tabs, so two fall past the 8 shown. The bookmark group is not shown with no query.
  const tabs = Array.from({ length: 10 }, (_, index) => {
    const url = `https://tab${index}.test/`;
    return { row: { name: `${index}`, insert: "", description: url, args: "", also_named: [], keywords: [], usage: "" }, url, id: index + 1, last_used: 100 - index, current: false };
  });
  const items: AnythingItems = {
    ...ITEMS,
    quickmarks: [],
    closed: [],
    bookmarks: [{ title: "Bookmarked", url: "https://bookmarked.test/" }],
    history: [
      { title: "Bookmarked page", url: "https://bookmarked.test/" },
      { title: "Hidden tab page", url: "https://tab9.test/" },
    ],
    history_max: 5,
  };
  const rows = finder_rows({ word: "", usage: "", tabs, items, engines: [] });
  assert.deepEqual(rows.filter((row) => row.tag === "hist").map((row) => row.description), ["https://bookmarked.test/", "https://tab9.test/"]);
  assert.equal(rows.filter((row) => row.ref && decode_ref(row.ref)?.kind === "tab").length, 8);
});
