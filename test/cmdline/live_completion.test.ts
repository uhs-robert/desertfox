import type { Peek } from "../../src/shared/completion/live.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { create_live_source } from "../../src/shared/completion/live.ts";
import { create_completer } from "../../src/shared/completion/sources.ts";
import { create_session } from "./session_with_list.ts";
import type { CommandMeta } from "../../src/shared/command.ts";
import type { BookmarkItem, BookmarkRows, CompleteItemsAnswer, EngineItem, HeadingItem, HistoryItems, OpenItems, SessionItem, WindowItem, TabItem } from "../../src/shared/messages/content.ts";
import type { SourceItems } from "../../src/background/completion_rank.ts";
import { create_ranked_client } from "../../src/shared/completion/ranked_client.ts";
import { reply_for } from "../support/ranked_items.ts";
import { parse_command_line } from "../../src/shared/registry/index.ts";
import { create_word_lookup } from "../../src/shared/completion/word_lookup.ts";

const COMMANDS: CommandMeta[] = [
  { id: "tab.attach", label: "Attach tab", intent: "Attach tab.", params: [{ name: "window", type: "string", rest: true, main: true, default: "", values: { from: "windows" } }] },
  { id: "tab.switch", name: "tab", label: "Switch tab", intent: "Switch tab.", params: [{ name: "tab", type: "string", rest: true, main: true, values: { from: "tabs" } }] },
  {
    id: "bookmark.open",
    name: "bookmark",
    label: "Open bookmark",
    intent: "Open bookmark.",
    params: [
      { name: "bookmark", type: "string", rest: true, main: true, values: { from: "bookmarks" } },
      { name: "folder", type: "string", optional: true, values: { from: "folders" } },
      { name: "where", type: "enum", values: ["here", "tab"], default: "here", short: { tab: "t" }, description: { tab: "Open in a new tab." } },
    ],
  },
  {
    id: "open.search",
    name: "search",
    label: "Search",
    intent: "Search the web.",
    params: [
      { name: "engine", type: "enum", values: { from: "search_engines" }, default: "duck" },
      { name: "query", type: "string", rest: true, main: true },
    ],
  },
  { id: "engine.show", name: "engine.show", label: "Show engine", intent: "Show an engine.", params: [{ name: "engine", type: "enum", values: { from: "search_engines" } }] },
];
COMMANDS.push({ id: "heading.go", name: "heading", label: "Go to heading", intent: "Go to a heading.", params: [{ name: "heading", type: "string", rest: true, main: true, values: { from: "headings" } }] });
COMMANDS.push({ id: "chapter.go", name: "chapter", label: "Go to chapter", intent: "Seek to a chapter.", params: [{ name: "chapter", type: "string", rest: true, main: true, values: { from: "chapters" } }] });
COMMANDS.push({ id: "workspace.open", name: "workspace.open", label: "Open workspace", intent: "Open a workspace.", params: [{ name: "name", type: "string", rest: true, main: true, values: { from: "workspaces" } }] });
COMMANDS.push({ id: "workspace.close", name: "workspace.close", label: "Close workspace", intent: "Close a workspace.", params: [{ name: "name", type: "string", rest: true, main: true, optional: true, values: { from: "here_workspaces" } }] });
COMMANDS.push({ id: "sidebar_panel.toggle", name: "sidebar_panel.toggle", label: "Sidebar panel", intent: "Open a panel.", params: [{ name: "panel", type: "string", main: true, values: { from: "addon_panels" } }] });
COMMANDS.push({ id: "tab.act", name: "tab.act", label: "Act on tabs", intent: "Send tabs.", params: [{ name: "action", type: "enum", values: ["workspace", "workspace_new", "reopen"], default: "workspace" }, { name: "workspace", type: "string", rest: true, main: true, values: { from: "send_workspaces" } }, { name: "container", type: "string", short: "c", values: { from: "containers" }, when: { action: ["reopen"] } }] });
COMMANDS.push({ id: "session.open", name: "session.open", label: "Open tab session", intent: "Open a session.", params: [{ name: "name", type: "string", rest: true, main: true, values: { from: "sessions" } }] });
COMMANDS.push({ id: "mark.list", name: "marks", label: "List marks", intent: "List marks.", params: [{ name: "mark", type: "string", rest: true, main: true, values: { from: "marks" } }] });
COMMANDS.push({ id: "media.act", name: "media", label: "Control media", intent: "Control media.", params: [{ name: "action", type: "string", values: ["speed", "quality"], strict: true }, { name: "value", type: "string", main: true }] });
COMMANDS.push({ id: "quickmark.list", name: "quickmarks", label: "List quickmarks", intent: "List quickmarks.", params: [{ name: "quickmark", type: "string", rest: true, main: true, values: { from: "quickmarks" } }] });
COMMANDS.push({ id: "register.list", name: "registers", label: "List registers", intent: "List registers.", params: [{ name: "name", type: "string", rest: true, main: true, optional: true, values: { from: "registers" } }] });
COMMANDS.push({ id: "bookmark.move", name: "bookmark.move", label: "Move bookmark", intent: "Move.", params: [{ name: "folder", type: "string", rest: true, main: true, values: { from: "folders" } }, { name: "bookmark", type: "string", optional: true, values: { from: "bookmarks" } }] });
COMMANDS.push({ id: "history.open", name: "history", label: "Open history entry", intent: "Open history.", params: [{ name: "entry", type: "string", rest: true, main: true, values: { from: "history" } }] });
COMMANDS.push({ id: "open.url", name: "open", label: "Open URL", intent: "Open a URL.", params: [{ name: "url", type: "string", rest: true, main: true, values: { from: "open" } }] });
const ENGINES: EngineItem[] = [
  { name: "duck", label: "DuckDuckGo", available: true },
  { name: "github.repo", label: "GitHub: this repo", available: false },
  { name: "github.repo.issues", label: "GitHub: this repo: issues", available: false },
  { name: "github.repo.fb", label: "GitHub: this repo, with fallback", available: true },
  { name: "youtube.channel", label: "YouTube: this channel", available: false },
];
// The parser reads the full list, hidden engines included.
const SOURCES = { search_engines: ENGINES.map((engine) => engine.name), containers: [] };
const lookup = create_word_lookup(COMMANDS, {});

const STORES = [
  { name: "default", cookie_store_id: "firefox-default" },
  { name: "Work", cookie_store_id: "firefox-container-1" },
  { name: "Shopping", cookie_store_id: "firefox-container-2" },
  { name: "Work", cookie_store_id: "firefox-container-3" },
];
const TABS: TabItem[] = [
  { id: 11, number: 1, title: "Mail", url: "https://mail.test/" },
  { id: 12, number: 2, title: "GitHub", url: "https://github.com/" },
  { id: 13, number: 3, title: "GitHub Gist", url: "https://gist.github.com/" },
  { id: 14, number: 4, title: "Bob's \"page\"", url: "https://bob.test/" },
];
const BOOKMARKS: BookmarkRows = {
  rows: Array.from({ length: 30 }, (_, index) => ({ title: `Mark ${index}`, url: `https://m${index}.test/`, folders: [index % 3 === 0 ? 1 : 0], id: `mark${String(index).padStart(8, "0")}` })),
  folders: ["Bookmarks Toolbar", "Bookmarks Toolbar / Work", "Other Bookmarks / Work"],
};

// Lets a test shape the rows the completer returns, for example to mute a tab row, which no live row is today.
type Shaped = { rows: { tab?: { id: number } }[] };
const wrap_rows = <Complete extends (...args: never[]) => Shaped | undefined>(complete: Complete, shape: ((rows: Shaped["rows"]) => Shaped["rows"]) | undefined): Complete =>
  shape === undefined ? complete : (((...args: never[]) => {
    const result = complete(...args);
    return result && { ...result, rows: shape(result.rows) };
  }) as Complete);
const mute_tab = (tab_id: number) => (rows: Shaped["rows"]) => rows.map((row) => (row.tab?.id === tab_id ? { ...row, muted: true } : row));

// The background answers when the test says so.
function make(containers: { name: string; cookie_store_id: string }[] = STORES, history: string[] = [], shape_rows?: (rows: Shaped["rows"]) => Shaped["rows"]) {
  const asks: { kind: string; answer: (items: TabItem[] | BookmarkRows | BookmarkItem[] | EngineItem[] | HistoryItems | OpenItems | WindowItem[] | HeadingItem[] | SessionItem[]) => void }[] = [];
  // The tab model has no reply to await. The first read is its cue to connect, and `answer` is the snapshot arriving.
  let tab_items: TabItem[] | undefined;
  let tabs_asked = false;
  const live = create_live_source({
    ask: (kind) => new Promise((resolve) => void asks.push({ kind, answer: (items) => resolve({ items } as CompleteItemsAnswer) })),
    tabs: () => {
      if (!tabs_asked) {
        tabs_asked = true;
        asks.push({
          kind: "tabs",
          answer: (items) => {
            tab_items = items as TabItem[];
            session.source_ready();
          },
        });
      }
      return tab_items;
    },
    groups: () => [],
    all_tabs: () => tab_items,
    on_ready: () => session.source_ready(),
  });
  // The ranked lists ask the background per word. `answer` gives the items the background ranks this word over.
  const ranked = create_ranked_client({
    send: (request) => void asks.push({ kind: request.source, answer: (items) => ranked.receive(reply_for({ source: request.source, items } as SourceItems, request.word, request.over_fetch, request.seq)) }),
    on_ready: () => session.source_ready(),
  });
  const session = create_session({
    history,
    parse: (text) => parse_command_line(lookup, text, SOURCES),
    peek: ((kind) => (kind === "tabs" ? tab_items : undefined)) as Peek,
    containers,
    complete: wrap_rows(create_completer(lookup, COMMANDS, {}, SOURCES, "normal", live, [], ranked), shape_rows),
  });
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  return { session, live, asks, settle, change_tabs: (items: TabItem[]) => { tab_items = items; session.source_ready(); } };
}
const tab_key = (session: ReturnType<typeof make>["session"]) => session.run("cmdline.next_completion", undefined);
const names = (session: ReturnType<typeof make>["session"]) => session.get_rows().map((row) => row.name);

test("the note row reads loading, then the result, and the rows rank the text as it is now", async () => {
  const { session, asks, settle } = make();
  session.edit("tab ");
  assert.equal(session.get_hint(), "loading");
  assert.deepEqual(names(session), []);
  session.edit("tab git");
  asks[0]!.answer(TABS);
  await settle();
  assert.deepEqual(names(session), ["2: GitHub", "3: GitHub Gist"]);
  assert.notEqual(session.get_hint(), "loading");
  assert.equal(asks.length, 1);
});

test("a tab pick puts its tab bar number and title in the line, and the number stays while typing", async () => {
  const { session, asks, settle } = make();
  session.edit("tab ");
  asks[0]!.answer(TABS);
  await settle();
  assert.deepEqual(names(session), ["1: Mail", "2: GitHub", "3: GitHub Gist", "4: Bob's \"page\""]);
  session.edit("tab gist");
  assert.deepEqual(names(session), ["3: GitHub Gist"]);
  tab_key(session);
  assert.equal(session.get_text(), "tab 3 GitHub Gist ");
  session.edit("tab 3");
  assert.equal(names(session)[0], "3: GitHub Gist");
});

test("a title with a quote is quoted so the line still parses", async () => {
  const { session, asks, settle } = make();
  session.edit("tab bob");
  asks[0]!.answer(TABS);
  await settle();
  tab_key(session);
  assert.equal(session.get_text(), `tab 4 "Bob's \\"page\\"" `);
  assert.equal(session.run("cmdline.submit", undefined).kind, "submit");
});

test("bookmarks show the 20 newest on an empty word, rank every bookmark for a typed word, and a pick inserts the address", async () => {
  const { session, asks, settle } = make();
  session.edit("bookmark -t ");
  assert.equal(asks.length, 1);
  asks[0]!.answer(BOOKMARKS);
  await settle();
  assert.equal(session.get_rows().length, 20);
  assert.equal(session.get_rows()[0]!.name, "Mark 0");
  session.edit("bookmark -t 27");
  assert.deepEqual(names(session), ["Mark 27"]);
  tab_key(session);
  assert.equal(session.get_text(), "bookmark -t https://m27.test/ ");
});

const tag_of = (session: ReturnType<typeof make>["session"], name: string) => session.get_rows().find((row) => row.name === name)?.tag;

test("bookmark --folder= keeps the rows in that folder and below, and a row shows its newest folder with +N for more", async () => {
  const { session, asks, settle } = make();
  session.edit("bookmark --folder=\"Bookmarks Toolbar\" ");
  asks[0]!.answer({
    rows: [
      { title: "Both", url: "https://both.test/", folders: [2, 1], id: "both0000000" },
      { title: "Work", url: "https://work.test/", folders: [1], id: "work0000000" },
      { title: "Plain", url: "https://plain.test/", folders: [0], id: "plai0000000" },
      { title: "Elsewhere", url: "https://else.test/", folders: [2], id: "else0000000" },
    ],
    folders: BOOKMARKS.folders,
  });
  await settle();
  // The exact path picks "Bookmarks Toolbar", which holds "Bookmarks Toolbar / Work" too.
  assert.deepEqual(names(session), ["Both", "Work", "Plain"]);
  // Under the filter the tag names the newest folder inside it, so "Both" shows Work, not the newer Other Bookmarks / Work.
  assert.equal(tag_of(session, "Both"), "Work +1");
  assert.equal(tag_of(session, "Work"), "Work");
  assert.equal(tag_of(session, "Plain"), "Bookmarks Toolbar");
  session.edit("bookmark --folder=zzzz ");
  assert.deepEqual(names(session), []);
  session.edit("bookmark --folder=work ");
  assert.deepEqual(names(session), [], "a tie lists no row");
  session.edit("bookmark --folder=\"Other Bookmarks / Work\" Both");
  assert.deepEqual(names(session), ["Both"]);
});

test("bookmark --folder= with text that matches a folder and its subfolder keeps the folder, and its tag skips copies outside it", async () => {
  const { session, asks, settle } = make();
  session.edit("bookmark --folder=toolbar ");
  asks[0]!.answer({
    rows: [{ title: "Both", url: "https://both.test/", folders: [2, 0, 1], id: "both0000000" }, { title: "Sub", url: "https://sub.test/", folders: [1], id: "subx0000000" }],
    folders: BOOKMARKS.folders,
  });
  await settle();
  assert.deepEqual(names(session), ["Both", "Sub"]);
  assert.equal(tag_of(session, "Both"), "Bookmarks Toolbar +2");
  assert.equal(tag_of(session, "Sub"), "Work");
});

test("Escape while the fetch is pending closes the line, and the reply that lands after the close changes nothing", async () => {
  const { session, live, asks, settle } = make();
  session.edit("bookmark -t ");
  assert.equal(session.run("mode.escape", undefined).kind, "close");
  live.close();
  asks[0]!.answer(BOOKMARKS);
  await settle();
  assert.deepEqual(names(session), []);
  assert.equal(session.get_text(), "bookmark -t ");
});

test("a reply that lands after Escape closed the list does not reopen it, and typing finds the cache", async () => {
  const { session, asks, settle } = make();
  session.edit("tab ");
  asks[0]!.answer(TABS);
  await settle();
  session.run("mode.escape", undefined);
  assert.deepEqual(names(session), []);
  session.source_ready();
  assert.deepEqual(names(session), []);
  assert.equal(session.get_text(), "tab ");
  session.edit("tab mai");
  assert.deepEqual(names(session), ["1: Mail"]);
  assert.equal(asks.length, 1);
});

test("a reply that lands while a row is previewed changes neither the list nor the preview", async () => {
  const { session, asks, settle } = make();
  session.edit("tab ");
  asks[0]!.answer(TABS);
  await settle();
  tab_key(session);
  const before = { text: session.get_text(), selected: session.get_selected(), rows: names(session) };
  // A second kind finishing late calls source_ready too.
  session.source_ready();
  assert.deepEqual({ text: session.get_text(), selected: session.get_selected(), rows: names(session) }, before);
});

test("a kind still in flight is not asked again when the word goes back to it", async () => {
  const { session, asks, settle } = make();
  session.edit("tab ");
  session.edit("bookmark ");
  session.edit("tab ");
  assert.deepEqual(asks.map((ask) => ask.kind), ["tabs", "bookmarks"]);
  asks[0]!.answer(TABS);
  await settle();
  assert.equal(names(session).length, 4);
});

test("without a live source the tab subject lists nothing and asks nothing", () => {
  const complete = create_completer(lookup, COMMANDS, {}, SOURCES);
  assert.deepEqual(complete("tab ", 4).rows, []);
});

test("an empty engine word lists every engine in config order, dims the hidden ones and marks them unavailable", async () => {
  const { session, asks, settle } = make();
  session.edit("search ");
  assert.equal(session.get_hint(), "loading");
  assert.equal(asks[0]!.kind, "engines");
  asks[0]!.answer(ENGINES);
  await settle();
  assert.deepEqual(names(session), ENGINES.map((engine) => engine.name));
  const rows = session.get_rows();
  assert.deepEqual(rows.map((row) => row.unavailable === true), [false, true, true, false, true]);
  assert.deepEqual(rows.map((row) => row.args), ["", "unavailable", "unavailable", "", "unavailable"]);
  assert.equal(rows[1]!.description, "GitHub: this repo");
});

test("a fuzzy word finds an engine through the dot break", async () => {
  const { session, asks, settle } = make();
  session.edit("search gh");
  asks[0]!.answer(ENGINES);
  await settle();
  assert.ok(names(session).includes("github.repo"));
  assert.ok(!names(session).includes("youtube.channel"));
});

test("a word that ends in a dot lists every engine under the prefix, deeper ones included, and a pick keeps the line parsing", async () => {
  const { session, asks, settle } = make();
  session.edit("search github.");
  asks[0]!.answer(ENGINES);
  await settle();
  assert.deepEqual(names(session).sort(), ["github.repo", "github.repo.fb", "github.repo.issues"]);
  assert.deepEqual(session.get_rows().map((row) => row.unavailable === true).sort(), [false, true, true]);
  tab_key(session);
  assert.equal(session.get_text(), "search github.repo ");
});

test("the engine flag value lists engines too", async () => {
  const { session, asks, settle } = make();
  session.edit("search --engine=yo");
  asks[0]!.answer(ENGINES);
  await settle();
  assert.deepEqual(names(session), ["youtube.channel"]);
});

test("engine.show lists every engine and dims none", async () => {
  const { session, asks, settle } = make();
  session.edit("engine.show ");
  asks[0]!.answer(ENGINES);
  await settle();
  assert.equal(names(session).length, 5);
  assert.ok(session.get_rows().every((row) => row.unavailable === undefined && row.args === ""));
});

test("a hidden engine still parses, and a failed fetch lists no engines", async () => {
  const { session, asks, settle } = make();
  session.edit("search github.repo foo");
  assert.equal(session.run("cmdline.submit", undefined).kind, "submit");
  session.edit("search ");
  asks[0]!.answer(undefined as unknown as EngineItem[]);
  await settle();
  assert.deepEqual(names(session), []);
});

test("after `--` or an `--engine=` flag the first word is the query, so no engine rows show", async () => {
  for (const text of ["search -- github.", "search --engine=duck github."]) {
    const { session, asks, settle } = make();
    session.edit(text);
    await settle();
    assert.equal(asks.length, 0, text);
    assert.deepEqual(names(session), [], text);
  }
});

test("a window pick puts its number and title in the line, and the list is fetched once as the windows kind", async () => {
  const { session, asks, settle } = make();
  session.edit("tab.attach ");
  assert.equal(session.get_hint(), "loading");
  assert.deepEqual(asks.map((ask) => ask.kind), ["windows"]);
  asks[0]!.answer([{ number: 2, title: "Mail", id: 20 }, { number: 3, title: "Docs", id: 30 }]);
  await settle();
  assert.deepEqual(names(session), ["2 Mail", "3 Docs"]);
  session.edit("tab.attach doc");
  tab_key(session);
  assert.equal(session.get_text(), "tab.attach 3 Docs ");
  assert.equal(asks.length, 1);
});

test("a session pick puts the name in the line, and the rows show the tab count and age", async () => {
  const { session, asks, settle } = make();
  session.edit("session.open ");
  assert.deepEqual(asks.map((ask) => ask.kind), ["sessions"]);
  asks[0]!.answer([{ name: "work day", description: "12 tabs, 3d ago" }, { name: "one", description: "1 tab, just now" }]);
  await settle();
  assert.deepEqual(names(session), ["work day", "one"]);
  assert.deepEqual(session.get_rows().map((row) => row.description), ["12 tabs, 3d ago", "1 tab, just now"]);
  session.edit("session.open wor");
  tab_key(session);
  assert.equal(session.get_text(), 'session.open "work day" ');
});

test("workspaces list as the workspaces kind with their slots, and a pick puts the name in the line", async () => {
  const { session, asks, settle } = make();
  session.edit("workspace.open ");
  assert.deepEqual(asks.map((ask) => ask.kind), ["workspaces"]);
  asks[0]!.answer([{ name: "mail", description: "slot 1" }, { name: "work day", description: "slot 2" }]);
  await settle();
  assert.deepEqual(names(session), ["mail", "work day"]);
  assert.deepEqual(session.get_rows().map((row) => row.description), ["slot 1", "slot 2"]);
  session.edit("workspace.open wor");
  tab_key(session);
  assert.equal(session.get_text(), 'workspace.open "work day" ');
});

test("a word that matches no workspace lists nothing, so Enter takes the typed name", async () => {
  const { session, asks, settle } = make();
  session.edit("workspace.open ");
  asks[0]!.answer([{ name: "mail", description: "slot 1" }]);
  await settle();
  session.edit("workspace.open zzz");
  assert.deepEqual(names(session), []);
});

const OPEN: OpenItems = {
  history_max: 2,
  sites: [],
  rows: [
    ...Array.from({ length: 25 }, (_, index) => ({ title: `Mark ${index}`, url: `https://m${index}.test/`, tag: "bm" as const })),
    ...Array.from({ length: 5 }, (_, index) => ({ title: `Visit ${index}`, url: `https://v${index}.test/`, tag: "hist" as const })),
  ],
};

test("open shows 20 bookmarks and the history cap on an empty word, in the order given, with tags", async () => {
  const { session, asks, settle } = make();
  session.edit("open ");
  assert.equal(session.get_hint(), "loading");
  assert.equal(asks[0]!.kind, "open");
  asks[0]!.answer(OPEN);
  await settle();
  const rows = session.get_rows();
  assert.equal(rows.length, 22);
  assert.deepEqual([rows[0]!.tag, rows[19]!.tag, rows[20]!.tag, rows[21]!.name], ["bm", "bm", "hist", "Visit 1"]);
});

test("open keeps its list and its matches after a space, as the words after the first are more search terms", async () => {
  for (const text of ["open patient ", "open patient c"]) {
    const { session, asks, settle } = make();
    session.edit(text);
    assert.equal(asks.length, 1, text);
    asks[0]!.answer({ history_max: 5, sites: [], rows: [{ title: "Patient chart", url: "https://chart.test/", tag: "bm" }, { title: "Patient list", url: "https://list.test/", tag: "bm" }, { title: "Unrelated", url: "https://x.test/", tag: "bm" }] });
    await settle();
    assert.deepEqual(session.get_rows().map((row) => row.name).sort(), text.endsWith("c") ? ["Patient chart"] : ["Patient chart", "Patient list"], text);
  }
});

test("a typed word ranks every row as one list, the strongest hit first, and a pick inserts the address", async () => {
  const { session, asks, settle } = make();
  session.edit("open git");
  asks[0]!.answer({
    history_max: 1,
    sites: [],
    rows: [
      { title: "Notes on a git hook", url: "https://notes.test/", tag: "bm" },
      { title: "git", url: "https://git.test/", tag: "hist" },
      { title: "Unrelated", url: "https://x.test/", tag: "hist" },
    ],
  });
  await settle();
  // The history row scores higher, so it leads although bookmarks come first in the setting. Rows that do not match drop out, and the cap does not apply to a typed word.
  assert.deepEqual(session.get_rows().map((row) => [row.name, row.tag]), [["git", "hist"], ["Notes on a git hook", "bm"]]);
  tab_key(session);
  assert.equal(session.get_text(), "open https://git.test/ ");
});

test("in open an equal score keeps the group order given, use raises a row, and a visited host offers its site row", async () => {
  const { session, asks, settle } = make();
  session.edit("open git");
  asks[0]!.answer({
    history_max: 1,
    sites: [{ url: "https://github.com/", boost: 0.6 }, { url: "https://digit.test/", boost: 0.5 }],
    rows: [
      { title: "A git page", url: "https://h1.test/", tag: "hist" },
      { title: "B git page", url: "https://h2.test/", tag: "hist", boost: 0.2 },
      { title: "C git page", url: "https://b1.test/", tag: "bm" },
    ],
  });
  await settle();
  // `digit.test` holds `git` but not at the start of a label, so it gets no row.
  assert.deepEqual(session.get_rows().map((row) => [row.name, row.tag]), [["github.com", "site"], ["B git page", "hist"], ["A git page", "hist"], ["C git page", "bm"]]);
});

test("a tab row carries its status, flags, favicon and container from the tab item", async () => {
  const container = { color: "#37adff", icon: "resource://usercontext-content/fingerprint.svg" };
  const { session, asks, settle } = make();
  session.edit("tab ");
  asks[0]!.answer([
    { id: 21, number: 1, title: "Mail", url: "https://m.test/", active: true, pinned: true, favicon: "https://m.test/i.png" },
    { id: 22, number: 2, title: "Docs", url: "https://d.test/", alternate: true, muted: true, container },
    { id: 23, number: 3, title: "Old", url: "https://o.test/", discarded: true },
  ]);
  await settle();
  assert.deepEqual(session.get_rows().map((row) => [row.kind, row.row_ref]), [["tab", "21"], ["tab", "22"], ["tab", "23"]]);
  const marks = session.get_rows().map((row) => row.tab);
  assert.deepEqual(marks, [
    { id: 21, status: "%", flags: ["pinned"], favicon: "https://m.test/i.png" },
    { id: 22, status: "#", flags: ["muted"], container },
    { id: 23, status: "", flags: ["discarded"] },
  ]);
});

test("the window number shows on tab rows only when the list spans more than one window", async () => {
  const one = make();
  one.session.edit("tab ");
  one.asks[0]!.answer([{ ...TABS[0]!, window_number: 1 }, { ...TABS[1]!, window_number: 1 }]);
  await one.settle();
  assert.deepEqual(one.session.get_rows().map((row) => row.tab?.window_number), [undefined, undefined]);
  const two = make();
  two.session.edit("tab ");
  two.asks[0]!.answer([{ ...TABS[0]!, window_number: 1 }, { ...TABS[1]!, window_number: 2 }]);
  await two.settle();
  assert.deepEqual(two.session.get_rows().map((row) => row.tab?.window_number), [1, 2]);
});

type Session = ReturnType<typeof make>["session"];
const act = (session: Session, action: string, extra: Record<string, unknown> = {}) => session.run("tab.act", { action, ...extra });
const unload_key = (session: Session) => act(session, "unload");
// What a verb on tab ids asks the page to run: the keymap's args with the ids the key press fixed.
const ran = (action: string, ids: number[], extra: Record<string, unknown> = {}) => ({ kind: "run_verb", kind_name: "tab", invocations: [{ id: "tab.act", args: { action, ...extra, tabs: ids.join(" ") } }] });
const select_key = (session: Session, action = "toggle") => session.run("list.select", { action });
const selected_tabs = (session: Session) => [...session.get_marks()].map((key) => Number(key.replace("tab:", "")));

test("a verb on a tab row runs on that tab whatever its state, and the list and selection stay", async () => {
  const { session, live, asks, settle } = make();
  session.edit("tab ");
  asks[0]!.answer([...TABS.slice(0, 2), { id: 23, number: 3, title: "Old", url: "https://o.test/", discarded: true }]);
  await settle();
  session.run("cmdline.next_completion", undefined);
  assert.deepEqual(unload_key(session), ran("unload", [11]));
  session.run("cmdline.next_completion", undefined);
  session.run("cmdline.next_completion", undefined);
  assert.deepEqual(act(session, "load"), ran("load", [23]));
  assert.equal(session.get_selected(), 2);
  assert.equal(session.get_rows().length, 3);
  assert.equal(live.read("tabs").loading, false);
});

test("a model change under a previewed tab row rebuilds the rows and keeps the preview on the same tab, with its new number in the line", async () => {
  const { session, asks, settle, change_tabs } = make();
  session.edit("tab ");
  asks[0]!.answer(TABS);
  await settle();
  session.run("cmdline.next_completion", undefined);
  session.run("cmdline.next_completion", undefined);
  assert.equal(session.get_text(), "tab 2 GitHub ");
  change_tabs([{ ...TABS[1]!, number: 1, title: "GitHub renamed", discarded: true }, TABS[2]!, TABS[3]!]);
  assert.deepEqual(names(session), ["1: GitHub renamed", "3: GitHub Gist", "4: Bob's \"page\""]);
  assert.equal(session.get_selected(), 0);
  assert.equal(session.get_text(), "tab 1 GitHub renamed ");
  assert.deepEqual(session.get_rows()[0]!.tab?.flags, ["discarded"]);
});

test("a model change that removes the previewed tab clears the preview and puts the typed text back", async () => {
  const { session, asks, settle, change_tabs } = make();
  session.edit("tab ");
  asks[0]!.answer(TABS);
  await settle();
  session.run("cmdline.next_completion", undefined);
  session.run("cmdline.next_completion", undefined);
  change_tabs([TABS[0]!, TABS[2]!, TABS[3]!]);
  assert.equal(session.get_selected(), -1);
  assert.equal(session.get_text(), "tab ");
  assert.equal(names(session).length, 3);
});

test("a tab row accepted by a click or a single-match Tab keeps its tab: a model change renumbers it, and its removal restores the typed text", async () => {
  const gist = { ...TABS[2]!, number: 2 };
  const shifted = [TABS[1]!, gist, TABS[3]!].map((tab, index) => ({ ...tab, number: index + 1 }));
  const clicked = make();
  clicked.session.edit("tab ");
  clicked.asks[0]!.answer(TABS);
  await clicked.settle();
  clicked.session.pick(2);
  assert.equal(clicked.session.get_text(), "tab 3 GitHub Gist ");
  clicked.change_tabs([TABS[1]!, TABS[2]!, TABS[3]!].map((tab, index) => ({ ...tab, number: index + 1 })));
  assert.equal(clicked.session.get_text(), "tab 2 GitHub Gist ");
  clicked.change_tabs([TABS[1]!, TABS[3]!]);
  assert.equal(clicked.session.get_text(), "tab ");

  const single = make();
  single.session.edit("tab gist");
  single.asks[0]!.answer(TABS);
  await single.settle();
  tab_key(single.session);
  assert.equal(single.session.get_text(), "tab 3 GitHub Gist ");
  single.change_tabs(shifted);
  assert.equal(single.session.get_text(), "tab 2 GitHub Gist ");
  single.session.edit("tab 2 GitHub Gist x");
  single.change_tabs([TABS[0]!]);
  assert.equal(single.session.get_text(), "tab 2 GitHub Gist x");
});

test("previewing another row after an accept ends the accept: a model change then follows the new preview", async () => {
  const { session, asks, settle, change_tabs } = make();
  const docs: TabItem[] = [
    { id: 31, number: 1, title: "Doc", url: "https://a.test/" },
    { id: 32, number: 11, title: "Doc", url: "https://b.test/" },
  ];
  session.edit("tab ");
  asks[0]!.answer(docs);
  await settle();
  session.pick(0);
  assert.equal(session.get_text(), "tab 1 Doc ");
  assert.deepEqual(names(session), ["1: Doc", "11: Doc"]);
  tab_key(session);
  tab_key(session);
  assert.equal(session.get_text(), "tab 11 Doc ");
  change_tabs([docs[0]!, { ...docs[1]!, number: 12 }]);
  assert.equal(session.get_text(), "tab 12 Doc ");
});

test("a model change under a previewed row that is no tab row leaves the preview alone", async () => {
  const { session, asks, settle, change_tabs } = make();
  session.edit("engine.show ");
  asks[0]!.answer(ENGINES);
  await settle();
  session.run("cmdline.next_completion", undefined);
  const before = session.get_rows();
  change_tabs([]);
  assert.equal(session.get_rows(), before);
});

test("the row key on a command row, an empty selection or a closed list does nothing but show a note", async () => {
  const { session, asks, settle } = make();
  session.edit("ta");
  assert.deepEqual(unload_key(session), { kind: "render" });
  assert.equal(session.get_message(), "select a tab row first");
  session.edit("tab ");
  asks[0]!.answer(TABS);
  await settle();
  assert.deepEqual(unload_key(session), { kind: "render" });
  session.run("cmdline.next_completion", undefined);
  session.run("mode.escape", undefined);
  assert.deepEqual(unload_key(session), { kind: "render" });
});

test("a refusal note is not shown after a later row action succeeds", () => {
  const { session } = make();
  session.set_message("not unloaded: audible");
  session.set_message(undefined);
  assert.equal(session.get_message(), undefined);
});

const HEADINGS: HeadingItem[] = [
  { level: 2, text: "Install" },
  { level: 3, text: "From source" },
  { level: 2, text: "Usage" },
  { level: 3, text: "Install the plugin" },
];

test("headings list in page order with an empty word, indented from the shallowest level, each with a level tag", async () => {
  const { session, asks, settle } = make();
  session.edit("heading ");
  assert.equal(session.get_hint(), "loading");
  assert.deepEqual(asks.map((ask) => ask.kind), ["headings"]);
  asks[0]!.answer(HEADINGS);
  await settle();
  const rows = session.get_rows();
  assert.deepEqual(rows.map((row) => row.name), ["Install", "From source", "Usage", "Install the plugin"]);
  assert.deepEqual(rows.map((row) => row.indent), [0, 1, 0, 1]);
  assert.deepEqual(rows.map((row) => row.description), ["h2", "h3", "h2", "h3"]);
});

test("a page that starts at h3 loses no width to the missing levels", async () => {
  const { session, asks, settle } = make();
  session.edit("heading ");
  asks[0]!.answer([{ level: 3, text: "A" }, { level: 4, text: "B" }]);
  await settle();
  assert.deepEqual(session.get_rows().map((row) => row.indent), [0, 1]);
});

test("typing ranks headings best match first and the highlight positions count the plain text", async () => {
  const { session, asks, settle } = make();
  session.edit("heading ");
  asks[0]!.answer(HEADINGS);
  await settle();
  session.edit("heading plugin");
  const [top] = session.get_rows();
  assert.equal(top!.name, "Install the plugin");
  assert.deepEqual(top!.positions, [12, 13, 14, 15, 16, 17]);
  assert.equal(top!.indent, 1);
});

test("a heading pick puts its place and text in the line, and the list is fetched once", async () => {
  const { session, asks, settle } = make();
  session.edit("heading ");
  asks[0]!.answer(HEADINGS);
  await settle();
  session.edit("heading source");
  tab_key(session);
  assert.equal(session.get_text(), "heading 2 From source ");
  assert.equal(asks.length, 1);
});

const CHAPTERS = [
  { name: "Intro", description: "0:00" },
  { name: "What are neurons?", description: "2:42" },
  { name: "Why layers?", description: "1:02:05" },
];

test("chapters list in play order with their start time, and a pick puts its place and title in the line", async () => {
  const { session, asks, settle } = make();
  session.edit("chapter ");
  assert.deepEqual(asks.map((ask) => ask.kind), ["chapters"]);
  asks[0]!.answer(CHAPTERS);
  await settle();
  const rows = session.get_rows();
  assert.deepEqual(rows.map((row) => row.name), ["Intro", "What are neurons?", "Why layers?"]);
  assert.deepEqual(rows.map((row) => row.description), ["0:00", "2:42", "1:02:05"]);
  session.edit("chapter neur");
  assert.equal(session.get_rows()[0]!.name, "What are neurons?");
  tab_key(session);
  assert.equal(session.get_text(), "chapter 2 \"What are neurons?\" ");
  assert.equal(asks.length, 1);
});

test("a video with no chapters lists one dim row that says so, and no pick takes it", async () => {
  const { session, asks, settle } = make();
  session.edit("chapter ");
  asks[0]!.answer([{ name: "This video has no chapters", description: "", muted: true }]);
  await settle();
  assert.deepEqual(session.get_rows().map((row) => [row.name, row.muted]), [["This video has no chapters", true]]);
});

test("a page with no headings lists nothing and says no match", async () => {
  const { session, asks, settle } = make();
  session.edit("heading ");
  asks[0]!.answer([]);
  await settle();
  assert.deepEqual(session.get_rows(), []);
  assert.equal(session.get_hint(), "no match");
});

async function listed(tabs: TabItem[] = TABS, containers?: { name: string; cookie_store_id: string }[], history?: string[], shape_rows?: Parameters<typeof make>[2]) {
  const made = make(containers, history, shape_rows);
  made.session.edit("tab ");
  made.asks[0]!.answer(tabs);
  await made.settle();
  return made;
}

test("select toggles the highlighted tab row and moves the highlight down", async () => {
  const { session } = await listed();
  session.run("cmdline.next_completion", undefined);
  select_key(session);
  assert.deepEqual(selected_tabs(session), [11]);
  assert.equal(session.get_selected(), 1);
  select_key(session);
  assert.deepEqual(selected_tabs(session), [11, 12]);
  session.run("cmdline.history", { direction: "prev" });
  session.run("cmdline.history", { direction: "prev" });
  select_key(session);
  assert.deepEqual(selected_tabs(session), [12]);
});

test("select on the last row selects it and stays there, and with no highlight it selects nothing", async () => {
  const { session } = await listed();
  assert.equal(select_key(session).kind, "render");
  assert.deepEqual(selected_tabs(session), []);
  assert.equal(session.get_message(), "select a tab row first");
  session.run("cmdline.prev_completion", undefined);
  select_key(session);
  assert.deepEqual(selected_tabs(session), [14]);
  assert.equal(session.get_selected(), 3);
});

test("select on a row that is not a tab selects nothing", () => {
  const { session } = make();
  session.edit("ta");
  session.run("cmdline.next_completion", undefined);
  select_key(session);
  assert.deepEqual(selected_tabs(session), []);
  assert.equal(session.get_message(), "select a tab row first");
});

test("the selection survives a filter, and an action takes the hidden selected tabs too", async () => {
  const { session } = await listed();
  session.run("cmdline.next_completion", undefined);
  select_key(session);
  select_key(session);
  session.edit("tab git");
  assert.deepEqual(names(session), ["2: GitHub", "3: GitHub Gist"]);
  assert.deepEqual(selected_tabs(session), [11, 12]);
  session.run("cmdline.next_completion", undefined);
  session.run("cmdline.next_completion", undefined);
  select_key(session);
  assert.deepEqual(act(session, "close"), ran("close", [11, 12, 13]));
});

test("with a selection the actions ignore the highlighted row, and without one they act on it", async () => {
  const { session } = await listed();
  session.run("cmdline.next_completion", undefined);
  assert.deepEqual(act(session, "pin"), ran("pin", [11]));
  session.run("cmdline.next_completion", undefined);
  select_key(session);
  session.run("cmdline.next_completion", undefined);
  assert.deepEqual(act(session, "pin"), ran("pin", [12]));
});

test("the ids of an action are fixed at the key press: a model patch after it changes nothing in it", async () => {
  const { session, change_tabs } = await listed();
  session.run("cmdline.next_completion", undefined);
  select_key(session);
  select_key(session);
  const effect = act(session, "close");
  change_tabs([TABS[2]!, TABS[3]!]);
  assert.deepEqual(effect, ran("close", [11, 12]));
  assert.deepEqual(selected_tabs(session), []);
  assert.deepEqual(act(session, "close"), ran("close", [13]));
});

test("a patch before the key press decides the ids: a selected tab that closed is not in the action", async () => {
  const { session, change_tabs } = await listed();
  session.run("cmdline.next_completion", undefined);
  select_key(session);
  select_key(session);
  select_key(session);
  change_tabs([TABS[0]!, TABS[2]!, TABS[3]!]);
  assert.deepEqual(selected_tabs(session), [11, 13]);
  assert.deepEqual(act(session, "mute"), ran("mute", [11, 13]));
});

test("a selected tab that leaves the model drops out of the selection, also while it is filtered out", async () => {
  const { session, change_tabs } = await listed();
  session.run("cmdline.next_completion", undefined);
  select_key(session);
  select_key(session);
  session.edit("tab gist");
  change_tabs([TABS[0]!, TABS[2]!, TABS[3]!]);
  assert.deepEqual(selected_tabs(session), [11]);
});

test("mute, pin, unload and load run on every selected tab, and the command decides what turns on or off", async () => {
  const tabs: TabItem[] = [TABS[0]!, { ...TABS[1]!, muted: true, pinned: true }, { ...TABS[2]!, discarded: true }, { ...TABS[3]!, discarded: true }];
  const { session } = await listed(tabs);
  session.run("cmdline.next_completion", undefined);
  select_key(session);
  select_key(session);
  assert.deepEqual(act(session, "mute"), ran("mute", [11, 12]));
  assert.deepEqual(act(session, "pin"), ran("pin", [11, 12]));
  assert.deepEqual(act(session, "unload"), ran("unload", [11, 12]));
  assert.deepEqual(act(session, "load"), ran("load", [11, 12]));
  select_key(session, "clear");
  session.edit("tab ");
  session.run("cmdline.next_completion", undefined);
  session.run("cmdline.next_completion", undefined);
  assert.deepEqual(act(session, "mute"), ran("mute", [12]));
  assert.deepEqual(act(session, "pin"), ran("pin", [12]));
});

test("escape clears a non-empty selection first, and a second escape does what it does without one", async () => {
  const { session } = await listed();
  session.run("cmdline.next_completion", undefined);
  select_key(session);
  assert.equal(session.run("mode.escape", undefined).kind, "render");
  assert.deepEqual(selected_tabs(session), []);
  assert.equal(session.get_rows().length, 4);
  session.run("mode.escape", undefined);
  assert.equal(session.get_rows().length, 0);
  assert.equal(session.run("mode.escape", undefined).kind, "close");
});

test("list.select clear clears the selection", async () => {
  const { session } = await listed();
  session.run("cmdline.next_completion", undefined);
  select_key(session);
  select_key(session);
  select_key(session, "clear");
  assert.deepEqual(selected_tabs(session), []);
});

test("after a close the highlight goes to the first row below the closed rows, else to the row above", async () => {
  const below = await listed();
  below.session.run("cmdline.next_completion", undefined);
  below.session.run("cmdline.next_completion", undefined);
  select_key(below.session);
  select_key(below.session);
  below.session.run("cmdline.history", { direction: "prev" });
  below.session.run("cmdline.history", { direction: "prev" });
  assert.deepEqual(act(below.session, "close"), ran("close", [12, 13]));
  below.change_tabs([TABS[0]!, TABS[3]!]);
  assert.equal(below.session.get_rows()[below.session.get_selected()]?.tab?.id, 14);

  const above = await listed();
  above.session.run("cmdline.prev_completion", undefined);
  select_key(above.session);
  assert.equal(above.session.get_selected(), 3);
  assert.deepEqual(act(above.session, "close"), ran("close", [14]));
  above.change_tabs([TABS[0]!, TABS[1]!, TABS[2]!]);
  assert.equal(above.session.get_rows()[above.session.get_selected()]?.tab?.id, 13);

  const single = await listed();
  single.session.run("cmdline.next_completion", undefined);
  single.session.run("cmdline.next_completion", undefined);
  assert.deepEqual(act(single.session, "close"), ran("close", [12]));
  single.change_tabs([TABS[0]!, TABS[2]!, TABS[3]!]);
  assert.equal(single.session.get_rows()[single.session.get_selected()]?.tab?.id, 13);
});

test("the selection acts and clears on a tab list only: another list hides it", async () => {
  const { session } = await listed();
  session.run("cmdline.next_completion", undefined);
  select_key(session);
  session.edit("ta");
  assert.ok(session.get_rows().every((row) => !row.tab));
  session.run("cmdline.next_completion", undefined);
  assert.deepEqual(act(session, "close"), { kind: "render" });
  assert.equal(session.get_message(), "select a tab row first");
  assert.equal(session.run("mode.escape", undefined).kind, "render");
  assert.deepEqual(selected_tabs(session), [11]);
  session.edit("tab ");
  assert.equal(act(session, "close").kind, "run_verb");
});

test("a close of other tabs leaves no target behind for a later close of the highlighted tab", async () => {
  const { session, change_tabs } = await listed();
  session.run("cmdline.next_completion", undefined);
  select_key(session);
  session.run("cmdline.history", { direction: "next" });
  session.run("cmdline.history", { direction: "next" });
  session.run("cmdline.history", { direction: "next" });
  assert.equal(session.get_rows()[session.get_selected()]?.tab?.id, 14);
  act(session, "close");
  change_tabs([TABS[1]!, TABS[2]!, TABS[3]!]);
  assert.equal(session.get_rows()[session.get_selected()]?.tab?.id, 14);
  change_tabs([TABS[1]!, TABS[2]!]);
  assert.equal(session.get_selected(), -1);
});

const reopen_key = (session: Session) => session.run("tab.act", { action: "reopen" }, { param: "container" });
const enter = (session: Session) => session.run("cmdline.submit", undefined);

test("the container key opens a container prompt over the tab list, and Enter on a previewed container reopens the selected tabs in it", async () => {
  const { session } = await listed();
  session.run("cmdline.next_completion", undefined);
  select_key(session);
  select_key(session);
  assert.equal(reopen_key(session).kind, "render");
  assert.equal(session.get_prompt(), "container: ");
  assert.equal(session.get_text(), "");
  assert.deepEqual(names(session), ["default", "Work", "Shopping", "Work"]);
  session.edit("shop");
  assert.deepEqual(names(session), ["Shopping"]);
  session.run("cmdline.next_completion", undefined);
  assert.deepEqual(enter(session), ran("reopen", [11, 12], { action: "reopen", container: "Shopping" }));
  assert.equal(session.get_prompt(), undefined);
});

test("the container key's own args, such as force, reach the run with the picked container", async () => {
  const { session } = await listed();
  session.run("cmdline.next_completion", undefined);
  session.run("tab.act", { action: "reopen", force: true }, { param: "container" });
  session.edit("shop");
  session.run("cmdline.next_completion", undefined);
  assert.deepEqual(enter(session), ran("reopen", [11], { force: true, container: "Shopping" }));
});

test("two containers with one name give the first, and the line says so, whether the name is typed or a row is picked", async () => {
  const typed = await listed();
  typed.session.run("cmdline.next_completion", undefined);
  reopen_key(typed.session);
  typed.session.edit("Work");
  assert.deepEqual(enter(typed.session), ran("reopen", [11], { container: "Work" }));
  assert.equal(typed.session.get_message(), "several containers are named Work, used the first");
  const picked = await listed();
  picked.session.run("cmdline.next_completion", undefined);
  reopen_key(picked.session);
  picked.session.edit("work");
  assert.equal(picked.session.get_rows().length, 2);
  picked.session.pick(1);
  assert.deepEqual(enter(picked.session), ran("reopen", [11], { container: "Work" }));
  assert.equal(picked.session.get_message(), "several containers are named Work, used the first");
});

test("a container with a name of its own gives no note", async () => {
  const { session } = await listed();
  session.run("cmdline.next_completion", undefined);
  reopen_key(session);
  session.edit("Shopping");
  assert.deepEqual(enter(session), ran("reopen", [11], { container: "Shopping" }));
  assert.equal(session.get_message(), undefined);
});

test("with nothing selected the prompt reopens the tab that was highlighted, and a typed exact name picks the container", async () => {
  const { session } = await listed();
  session.run("cmdline.next_completion", undefined);
  session.run("cmdline.next_completion", undefined);
  reopen_key(session);
  session.edit("default");
  assert.deepEqual(enter(session), ran("reopen", [12], { container: "default" }));
});

test("Enter on a name that no container has still runs, and the command refuses it with a note on the line", async () => {
  const { session } = await listed();
  session.run("cmdline.next_completion", undefined);
  reopen_key(session);
  session.edit("zzz");
  assert.deepEqual(enter(session), ran("reopen", [11], { container: "zzz" }));
  assert.equal(session.get_prompt(), undefined);
});

test("escape in the prompt returns to the tab list with the selection, the filter and the highlight kept, and the C1 escape order holds after it", async () => {
  const { session } = await listed();
  session.edit("tab git");
  session.run("cmdline.next_completion", undefined);
  select_key(session);
  select_key(session);
  assert.deepEqual(selected_tabs(session), [12, 13]);
  session.run("cmdline.prev_completion", undefined);
  const highlighted = session.get_rows()[session.get_selected()]?.tab?.id;
  reopen_key(session);
  assert.equal(session.run("mode.escape", undefined).kind, "render");
  assert.equal(session.get_prompt(), undefined);
  assert.deepEqual(selected_tabs(session), [12, 13]);
  assert.deepEqual(names(session).length, 2);
  assert.equal(session.get_rows()[session.get_selected()]?.tab?.id, highlighted);
  assert.equal(session.get_text().startsWith("tab "), true);
  assert.equal(session.run("mode.escape", undefined).kind, "render");
  assert.deepEqual(selected_tabs(session), []);
  assert.equal(session.get_rows().length, 2);
  session.run("mode.escape", undefined);
  assert.equal(session.get_rows().length, 0);
  assert.equal(session.run("mode.escape", undefined).kind, "close");
});

test("the ids are fixed when the key is pressed: a tab that closed during the prompt stays in the run, and the background skips it", async () => {
  const selected_case = await listed();
  selected_case.session.run("cmdline.next_completion", undefined);
  select_key(selected_case.session);
  select_key(selected_case.session);
  reopen_key(selected_case.session);
  selected_case.change_tabs([TABS[1]!, TABS[2]!, TABS[3]!]);
  selected_case.session.run("cmdline.next_completion", undefined);
  assert.deepEqual(enter(selected_case.session), ran("reopen", [11, 12], { container: "default" }));

  const single = await listed();
  single.session.run("cmdline.next_completion", undefined);
  reopen_key(single.session);
  single.change_tabs([TABS[1]!, TABS[2]!, TABS[3]!]);
  single.session.run("cmdline.next_completion", undefined);
  assert.deepEqual(enter(single.session), ran("reopen", [11], { container: "default" }));
  assert.equal(single.session.get_prompt(), undefined);
});

test("a line with no containers refuses the prompt, and so does a list with no tab row highlighted", async () => {
  const none = await listed(TABS, []);
  none.session.run("cmdline.next_completion", undefined);
  assert.deepEqual(reopen_key(none.session), { kind: "render" });
  assert.equal(none.session.get_message(), "this line has no containers");
  assert.equal(none.session.get_prompt(), undefined);
  const unselected = await listed();
  assert.deepEqual(reopen_key(unselected.session), { kind: "render" });
  assert.equal(unselected.session.get_message(), "select a tab row first");
  assert.equal(unselected.session.get_prompt(), undefined);
});

test("while the container prompt is open the tab keys do nothing to tabs", async () => {
  const { session } = await listed();
  session.run("cmdline.next_completion", undefined);
  select_key(session);
  reopen_key(session);
  session.run("cmdline.next_completion", undefined);
  assert.deepEqual(act(session, "close"), { kind: "render" });
  assert.deepEqual(select_key(session), { kind: "render" });
  assert.deepEqual(selected_tabs(session), [11]);
});

test("Up and Down in the container prompt with no matching container leave the typed text alone", async () => {
  const { session } = await listed(TABS, undefined, ["open a", "tab 2"]);
  session.run("cmdline.next_completion", undefined);
  reopen_key(session);
  session.edit("zzz");
  assert.equal(session.get_rows().length, 0);
  session.run("cmdline.history", { direction: "prev" });
  assert.equal(session.get_text(), "zzz");
  session.run("cmdline.history", { direction: "next" });
  assert.equal(session.get_text(), "zzz");
});

const VISITS: HistoryItems = { rows: Array.from({ length: 30 }, (_, index) => ({ title: `Visit ${index}`, url: `https://v${index}.test/` })), max: 5 };

test("history shows the capped newest on an empty word, ranks every row for a typed word, and a pick inserts the address", async () => {
  const { session, asks, settle } = make();
  session.edit("history ");
  assert.equal(asks.length, 1);
  assert.equal(asks[0]!.kind, "history");
  asks[0]!.answer(VISITS);
  await settle();
  assert.deepEqual(names(session), ["Visit 0", "Visit 1", "Visit 2", "Visit 3", "Visit 4"]);
  session.edit("history 27");
  // The rows of the empty word stay drawn while the typed word's rows are on their way.
  assert.deepEqual([names(session).length, session.get_hint()], [5, "loading"]);
  asks[1]!.answer(VISITS);
  await settle();
  assert.deepEqual(names(session), ["Visit 27"]);
  tab_key(session);
  assert.equal(session.get_text(), "history https://v27.test/ ");
});

test("words typed while a rank runs wait for it, and only the newest is asked next", async () => {
  const { session, asks, settle } = make();
  session.edit("history v");
  session.edit("history vi");
  session.edit("history vis");
  assert.deepEqual(asks.map((ask) => ask.kind), ["history"]);
  asks[0]!.answer({ rows: [{ title: "Stale visit", url: "https://stale.test/" }], max: 5 });
  await settle();
  assert.equal(asks.length, 2);
  asks[1]!.answer({ rows: [{ title: "Fresh visit", url: "https://fresh.test/" }], max: 5 });
  await settle();
  assert.deepEqual(names(session), ["Fresh visit"]);
});

test("a private line's empty history lists no rows and the line stays usable", async () => {
  const { session, asks, settle } = make();
  session.edit("history ");
  asks[0]!.answer({ rows: [], max: 20 });
  await settle();
  assert.deepEqual(names(session), []);
  assert.notEqual(session.get_hint(), "loading");
});

test("a register pick puts the name in the line, with the preview in the row", async () => {
  const { session, asks, settle } = make();
  session.edit("registers ");
  assert.deepEqual(asks.map((ask) => ask.kind), ["registers"]);
  asks[0]!.answer([{ name: '"', description: "last yank" }, { name: "a", description: "3 steps" }]);
  await settle();
  assert.deepEqual(names(session), ['"', "a"]);
  assert.deepEqual(session.get_rows().map((row) => row.description), ["last yank", "3 steps"]);
  session.edit("registers a");
  tab_key(session);
  assert.equal(session.get_text(), "registers a ");
});

test("the marks and quickmarks lists show the key with the same text as the which-key rows", async () => {
  const { session, asks, settle } = make();
  session.edit("marks ");
  assert.deepEqual(asks.map((ask) => ask.kind), ["marks"]);
  asks[0]!.answer([{ name: "a", description: "y 40" }, { name: "G", description: "github.com  y 7" }]);
  await settle();
  assert.deepEqual(names(session), ["a", "G"]);
  assert.deepEqual(session.get_rows().map((row) => row.description), ["y 40", "github.com  y 7"]);
  session.edit("quickmarks ");
  assert.equal(asks.at(-1)!.kind, "quickmarks");
  asks.at(-1)!.answer([{ name: "g", description: "github.com" }]);
  await settle();
  assert.deepEqual(names(session), ["g"]);
});

test("media quality lists the levels the player offers behind the fixed words, and no other action asks", async () => {
  const { session, asks, settle } = make();
  session.edit("media speed ");
  assert.equal(asks.length, 0);
  session.edit("media quality ");
  assert.deepEqual(asks.map((ask) => ask.kind), ["quality_levels"]);
  asks[0]!.answer([{ name: "max", description: "The highest level" }, { name: "1080p", description: "Playing now" }, { name: "720p", description: "" }]);
  await settle();
  assert.deepEqual(names(session), ["max", "1080p", "720p"]);
  session.edit("media quality 10");
  assert.deepEqual(names(session), ["1080p"]);
  tab_key(session);
  assert.equal(session.get_text(), "media quality 1080p ");
  // The list lives as long as its line. The next line is a new session that asks again, so a list from an earlier video is never shown.
  const next = make();
  next.session.edit("media quality ");
  assert.deepEqual(next.asks.map((ask) => ask.kind), ["quality_levels"]);
});

test("a folder pick quotes its path, in the main word and in a flag value", async () => {
  const { session, asks, settle } = make();
  session.edit("bookmark.move ");
  assert.deepEqual(asks.map((ask) => ask.kind), ["folders"]);
  asks[0]!.answer([{ name: "Bookmarks Toolbar / Work", description: "2 bookmarks" }, { name: "Other Bookmarks", description: "0 bookmarks" }]);
  await settle();
  assert.deepEqual(names(session), ["Bookmarks Toolbar / Work", "Other Bookmarks"]);
  session.edit("bookmark.move toolbar work");
  tab_key(session);
  assert.equal(session.get_text(), 'bookmark.move "Bookmarks Toolbar / Work" ');
});

const WORKSPACE_ROWS: SessionItem[] = [
  { name: "alpha", description: "3 tabs", tag: "#1" },
  { name: "beta", description: "shown in another window, 2 tabs", tag: "#2", muted: true },
  { name: "gamma", description: "1 tab", tag: "#3" },
  { name: "delta", description: "shown in another window, 5 tabs", tag: "#4", muted: true },
];
test("a workspace row's lead reaches the row with the sound flag and the favicon", async () => {
  const { session, asks, settle } = make();
  session.edit("workspace.open ");
  asks[0]!.answer([{ name: "alpha", description: "3 tabs", tag: "#1", lead: { num: 1, sound: true, favicon: "data:image/png;base64,AA" } }, { name: "beta", description: "1 tab", tag: "#2", lead: { num: 2 } }]);
  await settle();
  assert.deepEqual(session.get_rows().map((row) => row.lead), [{ num: 1, status: "", flags: ["audible"], favicon: "data:image/png;base64,AA" }, { num: 2, status: "", flags: [] }]);
});

const down = (session: ReturnType<typeof make>["session"]) => session.run("cmdline.history", { direction: "next" });
const up = (session: ReturnType<typeof make>["session"]) => session.run("cmdline.history", { direction: "prev" });
const shift_tab_key = (session: ReturnType<typeof make>["session"]) => session.run("cmdline.prev_completion", undefined);
const picked = (session: ReturnType<typeof make>["session"]) => session.get_rows()[session.get_selected()]?.name;

for (const [command, kind] of [["workspace.open", "workspaces"], ["workspace.close", "here_workspaces"], ["tab.act", "send_workspaces"]] as const) {
  test(`${kind} rows keep their tag, args and mute, and Tab, Shift-Tab, Down and Up step over a muted row`, async () => {
    const { session, asks, settle } = make();
    session.edit(`${command} `);
    assert.deepEqual(asks.map((ask) => ask.kind), [kind]);
    asks[0]!.answer(WORKSPACE_ROWS);
    await settle();
    assert.deepEqual(session.get_rows().map((row) => [row.tag, row.muted === true]), [["#1", false], ["#2", true], ["#3", false], ["#4", true]]);
    const walk = [tab_key, tab_key, tab_key, shift_tab_key].map((press) => (press(session), picked(session)));
    assert.deepEqual(walk, ["alpha", "gamma", "alpha", "gamma"]);
    up(session);
    assert.equal(picked(session), "alpha");
    down(session);
    down(session);
    assert.equal(picked(session), "gamma", "Down stops at the last row it can pick");
    up(session);
    up(session);
    assert.equal(picked(session), "alpha", "Up stops at the first row it can pick");
  });
}

test("a click on a muted row says why and previews nothing, and Enter on its exact name still submits", async () => {
  const { session, asks, settle } = make();
  session.edit("workspace.open ");
  asks[0]!.answer(WORKSPACE_ROWS);
  await settle();
  session.pick(1);
  assert.equal(session.get_text(), "workspace.open ");
  assert.match(session.get_message() ?? "", /another window/);
  session.edit("workspace.open beta");
  assert.equal(session.run("cmdline.submit", undefined).kind, "submit");
});

test("one muted match previews nothing", async () => {
  const { session, asks, settle } = make();
  session.edit("workspace.open ");
  asks[0]!.answer(WORKSPACE_ROWS);
  await settle();
  session.edit("workspace.open beta");
  assert.deepEqual(names(session), ["beta"]);
  tab_key(session);
  assert.equal(session.get_text(), "workspace.open beta");
  assert.equal(session.get_selected(), -1);
});

test("after the notice on a muted match Enter does nothing until the text changes", async () => {
  const { session, asks, settle } = make();
  session.edit("workspace.open ");
  asks[0]!.answer(WORKSPACE_ROWS);
  await settle();
  session.edit("workspace.open bet");
  tab_key(session);
  assert.match(session.get_message() ?? "", /another window/);
  assert.equal(session.run("cmdline.submit", undefined).kind, "render");
  session.edit("workspace.open bett");
  assert.equal(session.run("cmdline.submit", undefined).kind, "submit");
});

test("Enter on text that matches no workspace submits it, which starts a workspace of that name", async () => {
  const { session, asks, settle } = make();
  session.edit("workspace.open ");
  asks[0]!.answer(WORKSPACE_ROWS);
  await settle();
  session.edit("workspace.open zzz");
  assert.deepEqual(names(session), []);
  const effect = session.run("cmdline.submit", undefined) as { kind: string; invocation: { args: Record<string, string> } };
  assert.deepEqual([effect.kind, effect.invocation.args.name], ["submit", "zzz"]);
});

test("a typed number finds the workspace with that number", async () => {
  const { session, asks, settle } = make();
  session.edit("workspace.open ");
  asks[0]!.answer(WORKSPACE_ROWS);
  await settle();
  session.edit("workspace.open 3");
  assert.deepEqual(names(session), ["gamma"]);
});

test("when every row is muted, Tab and the arrows select nothing and end", async () => {
  const { session, asks, settle } = make();
  session.edit("workspace.open ");
  asks[0]!.answer(WORKSPACE_ROWS.map((row) => ({ ...row, muted: true as const })));
  await settle();
  for (const press of [tab_key, shift_tab_key, down, up]) press(session);
  assert.equal(session.get_selected(), -1);
  assert.equal(session.get_text(), "workspace.open ");
});

test("a typed word matches a workspace's name and not the titles in its row", async () => {
  const { session, asks, settle } = make();
  session.edit("workspace.open ");
  asks[0]!.answer([{ name: "alpha", description: '3 tabs, last "zebra crossing"', tag: "#1" }]);
  await settle();
  session.edit("workspace.open zebra");
  assert.deepEqual(names(session), []);
  session.edit("workspace.open alp");
  assert.deepEqual(session.get_rows().map((row) => row.description), ['3 tabs, last "zebra crossing"']);
});

test("the Enter lock after a muted match ends with an edit, also one that goes back to the same text", async () => {
  const { session, asks, settle } = make();
  session.edit("workspace.open ");
  asks[0]!.answer(WORKSPACE_ROWS);
  await settle();
  session.edit("workspace.open bet");
  tab_key(session);
  assert.equal(session.run("cmdline.submit", undefined).kind, "render");
  session.edit("workspace.open bett");
  session.edit("workspace.open bet");
  assert.equal(session.run("cmdline.submit", undefined).kind, "submit");
});

test("a recall of a history line equal to the refused text stays refused, another recalled line runs, and typing ends the lock", async () => {
  const { session, asks, settle } = make(STORES, ["workspace.open zzz", "workspace.open bet"]);
  const submit = () => session.run("cmdline.submit", undefined).kind;
  session.edit("workspace.open ");
  asks[0]!.answer(WORKSPACE_ROWS);
  await settle();
  session.edit("workspace.open bet");
  tab_key(session);
  session.run("mode.escape", undefined);
  up(session);
  assert.equal(session.get_text(), "workspace.open bet");
  assert.equal(submit(), "render");
  assert.match(session.get_message() ?? "", /another window/);
  up(session);
  assert.equal(session.get_text(), "workspace.open zzz");
  assert.equal(session.get_message(), undefined);
  assert.equal(submit(), "submit");
  down(session);
  assert.equal(submit(), "render", "the line was recalled again");
  down(session);
  assert.equal(session.get_text(), "workspace.open bet");
  assert.equal(submit(), "render", "the draft is the refused text");
  session.edit("workspace.open bet");
  assert.equal(submit(), "submit");
});

test("the name of a new workspace lists no workspace, and Enter takes the typed text or none", async () => {
  const { session, asks, settle } = make();
  session.edit("tab.act --workspace-new ");
  await settle();
  assert.deepEqual([asks, session.get_rows()], [[], []]);
  for (const name of ["", "read later"]) {
    session.edit(`tab.act --workspace-new ${name}`);
    const effect = session.run("cmdline.submit", undefined) as { kind: string; invocation: { args: Record<string, string> } };
    assert.deepEqual([effect.kind, effect.invocation.args.workspace ?? ""], ["submit", name]);
  }
});

const current_names = (session: Session) => session.get_rows().filter((row) => row.current).map((row) => (row as unknown as { cookie_store_id: string }).cookie_store_id);
const in_store = (store_ids: string[]): TabItem[] => TABS.map((tab, index) => ({ ...tab, cookie_store_id: store_ids[index % store_ids.length]! }));

test("the container prompt highlights the container the highlighted tab already uses, by store id", async () => {
  const { session } = await listed(in_store(["firefox-container-3"]));
  session.run("cmdline.next_completion", undefined);
  reopen_key(session);
  assert.deepEqual(current_names(session), ["firefox-container-3"]);
});

test("the container prompt highlights the container every selected tab uses, and nothing for mixed containers", async () => {
  const same = await listed(in_store(["firefox-container-2"]));
  same.session.run("cmdline.next_completion", undefined);
  select_key(same.session);
  select_key(same.session);
  reopen_key(same.session);
  assert.deepEqual(current_names(same.session), ["firefox-container-2"]);
  const mixed = await listed(in_store(["firefox-container-1", "firefox-container-2"]));
  mixed.session.run("cmdline.next_completion", undefined);
  select_key(mixed.session);
  select_key(mixed.session);
  reopen_key(mixed.session);
  assert.deepEqual(current_names(mixed.session), []);
});

test("the container prompt highlights nothing when the tab list carries no store ids", async () => {
  const { session } = await listed();
  session.run("cmdline.next_completion", undefined);
  reopen_key(session);
  assert.deepEqual(current_names(session), []);
});

test("the container prompt highlights the container of the selected tabs, not the one of the highlighted tab", async () => {
  const { session } = await listed(in_store(["firefox-container-1", "firefox-container-2"]));
  session.run("cmdline.next_completion", undefined);
  select_key(session);
  session.run("cmdline.prev_completion", undefined);
  session.run("cmdline.next_completion", undefined);
  const first_selected = selected_tabs(session);
  assert.equal(first_selected.length, 1);
  const selected_store = in_store(["firefox-container-1", "firefox-container-2"]).find((tab) => tab.id === first_selected[0])!.cookie_store_id;
  // Highlight a tab of the other container, which the selection must outrank.
  while (in_store(["firefox-container-1", "firefox-container-2"]).find((tab) => tab.id === session.get_rows()[session.get_selected()]?.tab?.id)?.cookie_store_id === selected_store) session.run("cmdline.next_completion", undefined);
  reopen_key(session);
  assert.deepEqual(current_names(session), [selected_store]);
});

test("a selected tab that closes while the container prompt is open leaves the shared container of the others selected", async () => {
  const stores = ["firefox-container-1", "firefox-container-2"];
  const { session, change_tabs } = await listed(in_store(stores));
  session.run("cmdline.next_completion", undefined);
  select_key(session);
  select_key(session);
  const [first, second] = selected_tabs(session);
  reopen_key(session);
  assert.deepEqual(current_names(session), []);
  session.run("cmdline.next_completion", undefined);
  const previewed = (session.get_rows()[session.get_selected()] as unknown as { cookie_store_id: string }).cookie_store_id;
  change_tabs(in_store(stores).filter((tab) => tab.id !== second));
  assert.deepEqual(selected_tabs(session), [first]);
  assert.deepEqual(current_names(session), [in_store(stores).find((tab) => tab.id === first)!.cookie_store_id]);
  assert.equal((session.get_rows()[session.get_selected()] as unknown as { cookie_store_id: string }).cookie_store_id, previewed);
});

const enter_list = (session: Session) => session.run("cmdline.next_completion", { into_list: true });

test("Tab with into_list starts list mode on tab rows and selects the first row, while a plain Tab or other rows only select", async () => {
  const { session } = await listed();
  session.run("cmdline.next_completion", undefined);
  assert.equal(session.in_list_mode(), false);
  assert.equal(session.get_mode(), "cmdline");
  enter_list(session);
  assert.equal(session.in_list_mode(), true);
  assert.equal(session.get_mode(), "list_tab");
  assert.equal(session.get_prompt(), "tab: ");
  assert.equal(session.get_hint(), "list: tab  i type");
  const commands = make();
  commands.session.edit("tab.sw");
  enter_list(commands.session);
  assert.equal(commands.session.in_list_mode(), false, "command rows have no actions");
});

test("a single tab match starts list mode too, and a plain Tab still takes it into the line", async () => {
  const one = await listed([TABS[0]!]);
  enter_list(one.session);
  assert.equal(one.session.in_list_mode(), true);
  assert.equal(one.session.get_selected(), 0);
  assert.deepEqual(act(one.session, "close"), ran("close", [11]));
  const plain = await listed([TABS[0]!]);
  plain.session.run("cmdline.next_completion", undefined);
  assert.equal(plain.session.in_list_mode(), false);
});

test("list.move steps without wrapping and jumps to the first and last row", async () => {
  const { session } = await listed();
  enter_list(session);
  session.run("list.move", { to: "next" });
  assert.equal(session.get_selected(), 1);
  session.run("list.move", { to: "last" });
  assert.equal(session.get_selected(), 3);
  session.run("list.move", { to: "next" });
  assert.equal(session.get_selected(), 3, "the last row holds");
  session.run("list.move", { to: "first" });
  assert.equal(session.get_selected(), 0);
  session.run("list.move", { to: "prev" });
  assert.equal(session.get_selected(), 0);
});

test("Escape in list mode clears the selection, then returns to typing with the text and list kept, and a second Escape hides the list", async () => {
  const { session } = await listed();
  enter_list(session);
  select_key(session);
  select_key(session);
  assert.deepEqual(selected_tabs(session), [11, 12]);
  const row_text = session.get_text();
  session.run("mode.escape", undefined);
  assert.deepEqual(selected_tabs(session), []);
  assert.equal(session.in_list_mode(), true);
  session.run("mode.escape", undefined);
  assert.equal(session.in_list_mode(), false);
  assert.equal(session.get_text(), row_text);
  assert.equal(session.get_rows().length, 4);
  session.run("mode.escape", undefined);
  assert.equal(session.get_rows().length, 0);
  assert.equal(session.run("mode.escape", undefined).kind, "close");
});

test("i returns to typing with the selection kept, q closes, and typing or a new line ends list mode", async () => {
  const { session } = await listed();
  enter_list(session);
  select_key(session);
  session.run("list.leave", { to: "type" });
  assert.equal(session.in_list_mode(), false);
  assert.deepEqual(selected_tabs(session), [11]);
  assert.equal(session.get_caret(), session.get_text().length);
  enter_list(session);
  assert.equal(session.run("list.leave", { to: "close" }).kind, "close");
  session.edit("tab g");
  assert.equal(session.in_list_mode(), false, "an edit ends list mode");
  enter_list(session);
  assert.equal(session.in_list_mode(), true);
  session.open("tab ");
  assert.equal(session.in_list_mode(), false);
});

test("x acts in list mode on the selected tabs, and c opens the container prompt, which Escape leaves back into list mode", async () => {
  const { session } = await listed();
  enter_list(session);
  session.run("list.move", { to: "next" });
  select_key(session);
  assert.deepEqual(act(session, "close"), ran("close", [12]));
  reopen_key(session);
  assert.equal(session.get_mode(), "cmdline", "the container prompt types its own text");
  assert.equal(session.get_prompt(), "container: ");
  session.edit("Pers");
  assert.equal(session.in_list_mode(), false);
  session.run("mode.escape", undefined);
  assert.equal(session.in_list_mode(), true);
  assert.equal(session.get_mode(), "list_tab");
  assert.equal(session.get_prompt(), "tab: ");
});

test("a caret move in list mode does not rank the list again", async () => {
  const { session } = await listed();
  enter_list(session);
  const row = session.get_selected();
  session.set_caret(1);
  assert.equal(session.get_selected(), row);
  assert.equal(session.in_list_mode(), true);
});

const range_key = (session: Session, action = "range") => session.run("list.select", { action });
const move = (session: Session, to: string) => session.run("list.move", { to });

test("v starts a range that marks as the highlight moves, and moving back shrinks it", async () => {
  const { session } = await listed();
  enter_list(session);
  range_key(session);
  assert.deepEqual(selected_tabs(session), [11]);
  move(session, "next");
  move(session, "next");
  assert.deepEqual(selected_tabs(session).sort(), [11, 12, 13]);
  move(session, "prev");
  assert.deepEqual(selected_tabs(session).sort(), [11, 12]);
  range_key(session);
  move(session, "next");
  assert.deepEqual(selected_tabs(session).sort(), [11, 12], "a second v ended the range");
});

test("a range upward keeps the marks it started with", async () => {
  const { session } = await listed();
  enter_list(session);
  move(session, "next");
  select_key(session);
  assert.deepEqual(selected_tabs(session), [12]);
  range_key(session);
  move(session, "prev");
  move(session, "prev");
  assert.deepEqual(selected_tabs(session).sort(), [11, 12, 13]);
  move(session, "next");
  assert.deepEqual(selected_tabs(session).sort(), [12, 13]);
});

test("V unmarks only the marks it covers", async () => {
  const { session } = await listed();
  enter_list(session);
  select_key(session);
  select_key(session);
  select_key(session);
  assert.deepEqual(selected_tabs(session), [11, 12, 13]);
  move(session, "first");
  move(session, "next");
  range_key(session, "unmark_range");
  assert.deepEqual(selected_tabs(session).sort(), [11, 13]);
  move(session, "next");
  assert.deepEqual(selected_tabs(session), [11]);
});

test("all and invert act on the rows the filter shows, keep marks on hidden rows and return to the start when run twice", async () => {
  const { session } = await listed();
  enter_list(session);
  select_key(session);
  session.edit("tab git");
  enter_list(session);
  range_key(session, "all");
  assert.deepEqual(selected_tabs(session).sort(), [11, 12, 13]);
  range_key(session, "invert");
  assert.deepEqual(selected_tabs(session), [11]);
  range_key(session, "invert");
  assert.deepEqual(selected_tabs(session).sort(), [11, 12, 13]);
  range_key(session, "invert");
  assert.deepEqual(selected_tabs(session), [11]);
});

test("Escape ends a range and keeps its rows as marks, as the range key does, then clears them, then leaves list mode", async () => {
  const { session } = await listed();
  enter_list(session);
  session.run("list.select", { action: "toggle" });
  assert.deepEqual(selected_tabs(session), [11]);
  range_key(session);
  move(session, "next");
  assert.equal(session.get_hint()?.startsWith("list: tab  range"), true);
  assert.deepEqual(selected_tabs(session).sort(), [11, 12, 13]);
  session.run("mode.escape", undefined);
  assert.deepEqual(selected_tabs(session).sort(), [11, 12, 13]);
  assert.equal(session.get_hint()?.includes("range"), false);
  move(session, "next");
  assert.deepEqual(selected_tabs(session).sort(), [11, 12, 13], "the range is over");
  session.run("mode.escape", undefined);
  assert.deepEqual(selected_tabs(session), []);
  assert.equal(session.in_list_mode(), true);
  session.run("mode.escape", undefined);
  assert.equal(session.in_list_mode(), false);
});

test("Escape in a range that unmarks keeps the rows it unmarked as unmarked", async () => {
  const { session } = await listed();
  enter_list(session);
  session.run("list.select", { action: "all" });
  const all = selected_tabs(session).sort();
  assert.ok(all.length >= 3);
  range_key(session, "unmark_range");
  move(session, "next");
  const left = selected_tabs(session).sort();
  assert.ok(left.length < all.length);
  session.run("mode.escape", undefined);
  assert.deepEqual(selected_tabs(session).sort(), left);
  session.run("mode.escape", undefined);
  assert.deepEqual(selected_tabs(session), []);
});

test("the range key ends a range and keeps its rows as marks that M can then drop", async () => {
  const { session } = await listed();
  enter_list(session);
  range_key(session);
  move(session, "next");
  range_key(session);
  assert.deepEqual(selected_tabs(session).sort(), [11, 12]);
  move(session, "next");
  assert.deepEqual(selected_tabs(session).sort(), [11, 12], "the ended range no longer grows");
  const effect = session.run("tab.act", { action: "move" });
  assert.equal(effect.kind, "run_verb");
});

test("the hint names a range that unmarks", async () => {
  const { session } = await listed();
  enter_list(session);
  range_key(session, "unmark_range");
  assert.equal(session.get_hint()?.startsWith("list: tab  unmark"), true);
});

test("a range ends on i, edit, open, a verb, and when its first tab closes", async () => {
  const still_marks = async (end: (made: Awaited<ReturnType<typeof listed>>) => void) => {
    const made = await listed();
    enter_list(made.session);
    range_key(made.session);
    end(made);
    assert.equal(made.session.get_hint()?.includes("range"), false);
    // Back in list mode, a move must not mark.
    if (!made.session.in_list_mode()) enter_list(made.session);
    const before = selected_tabs(made.session).length;
    move(made.session, "last");
    return selected_tabs(made.session).length === before;
  };
  assert.equal(await still_marks(({ session }) => session.run("list.leave", { to: "type" })), true, "i");
  assert.equal(await still_marks(({ session }) => session.edit("tab ")), true, "edit");
  assert.equal(await still_marks(({ session }) => session.open("tab ")), true, "open");
  assert.equal(await still_marks(({ session }) => act(session, "pin")), true, "a verb");
  assert.equal(await still_marks(({ change_tabs }) => change_tabs([TABS[1]!, TABS[2]!, TABS[3]!])), true, "the anchor closes");
});

test("Space in a range moves down and extends it", async () => {
  const { session } = await listed();
  enter_list(session);
  range_key(session);
  select_key(session);
  assert.deepEqual(selected_tabs(session).sort(), [11, 12]);
  assert.equal(session.get_selected(), 1);
  assert.equal(session.get_hint()?.includes("range"), true);
});

test("a click on a row ends the range", async () => {
  const { session } = await listed();
  enter_list(session);
  range_key(session);
  session.pick(2);
  assert.equal(session.get_hint()?.includes("range"), false);
});

test("range, all and invert skip a muted row", async () => {
  const { session } = await listed(TABS, undefined, undefined, mute_tab(12));
  enter_list(session);
  range_key(session);
  move(session, "last");
  assert.deepEqual(selected_tabs(session).sort(), [11, 13, 14], "range");
  session.run("mode.escape", undefined);
  session.run("mode.escape", undefined);
  range_key(session, "all");
  assert.deepEqual(selected_tabs(session).sort(), [11, 13, 14], "all");
  range_key(session, "invert");
  assert.deepEqual(selected_tabs(session), [], "invert");
});

test("a range that moves onto a row that is not a tab marks only the tabs between, so the tab it left is unmarked", async () => {
  const history_row = { name: "history", insert: "x", description: "", args: "", also_named: [], keywords: [], usage: "" };
  const { session } = await listed(TABS, undefined, undefined, (rows) => [...rows.slice(0, 2), history_row as never, ...rows.slice(2)]);
  enter_list(session);
  range_key(session);
  move(session, "next");
  move(session, "next");
  assert.deepEqual(selected_tabs(session).sort(), [11, 12]);
  move(session, "next");
  assert.deepEqual(selected_tabs(session).sort(), [11, 12, 13]);
  move(session, "prev");
  assert.deepEqual(selected_tabs(session).sort(), [11, 12], "on the history row");
  move(session, "prev");
  assert.deepEqual(selected_tabs(session).sort(), [11, 12]);
  move(session, "prev");
  assert.deepEqual(selected_tabs(session), [11]);
});

test("add-on panels list by name, a pick inserts the id, and a typed word matches the name", async () => {
  const { session, asks, settle } = make();
  session.edit("sidebar_panel.toggle ");
  assert.deepEqual(asks.map((ask) => ask.kind), ["addon_panels"]);
  asks[0]!.answer([{ name: "Bitwarden", insert: "{446900e4-71c2-419f-a6a7-df9c091e268b}", description: "" }, { name: "Tree Style Tab", insert: "treestyletab@piro.sakura.ne.jp", description: "" }]);
  await settle();
  assert.deepEqual(names(session), ["Bitwarden", "Tree Style Tab"]);
  session.edit("sidebar_panel.toggle bit");
  tab_key(session);
  assert.equal(session.get_text(), "sidebar_panel.toggle {446900e4-71c2-419f-a6a7-df9c091e268b} ");
});

test("the note that says why the add-on panel list is empty stays in view whatever is typed", async () => {
  const { session, asks, settle } = make();
  session.edit("sidebar_panel.toggle ");
  asks[0]!.answer([{ name: "Needs the browser module", description: "", muted: true }]);
  await settle();
  assert.deepEqual(names(session), ["Needs the browser module"]);
  session.edit("sidebar_panel.toggle bit");
  assert.deepEqual(names(session), ["Needs the browser module"]);
  assert.equal(session.get_rows()[0]!.muted, true);
});

test("an add-on id that starts with @ or - is inserted in quotes, so it reads as text and not a source or a flag", async () => {
  const { session, asks, settle } = make();
  session.edit("sidebar_panel.toggle ");
  asks[0]!.answer([{ name: "At", insert: "@at", description: "" }]);
  await settle();
  tab_key(session);
  assert.equal(session.get_text(), 'sidebar_panel.toggle "@at" ');
});

test("Tab on the note that says why the add-on panel list is empty shows no other-window message", async () => {
  const { session, asks, settle } = make();
  session.edit("sidebar_panel.toggle ");
  asks[0]!.answer([{ name: "Needs the browser module", description: "", muted: true }]);
  await settle();
  tab_key(session);
  assert.ok(!/another window/.test(session.get_message() ?? ""), session.get_message() ?? "");
});
