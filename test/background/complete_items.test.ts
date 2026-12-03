import assert from "node:assert/strict";
import { test } from "node:test";
import { bookmark_usage, bookmark_rows, bookmark_view, create_complete_items, engine_items, folder_items, folder_nodes, listed_windows, read_container_identities, read_containers } from "../../src/background/complete_items.ts";
import { create_last_tab } from "../../src/background/last_tab.ts";
import { held_close } from "../support/held_close.ts";
import type { BeforeClose } from "../../src/background/last_tab.ts";
import { bookmark_items, closed_tab_rows, flatten_bookmarks, listed_favicon, listed_tabs } from "../../src/shared/completion/tab_rows.ts";
import { anything_items, history_items, history_list, OPEN_TAB_BOOST, open_items, reads_history, site_items, usage_boost, usage_by_url } from "../../src/background/completion_rank.ts";
import type { HistoryNode, OpenSettings } from "../../src/background/completion_rank.ts";
import type { RankSource } from "../../src/shared/rank_port.ts";
import { refused_as } from "../../src/shared/swallow.ts";
import { MAX_BOOST } from "../../src/shared/score.ts";
import type { TabActionDeps } from "../../src/background/tab_actions.ts";
import type { AnythingItems, SessionItem } from "../../src/shared/messages/content.ts";
import type { DiscardDeps } from "../../src/background/tab_discard.ts";
import type { FolderNode, WindowLike } from "../../src/background/complete_items.ts";
import type { BookmarkNode, ContainerMarks, LineScope, TabLike } from "../../src/shared/completion/tab_rows.ts";

type TabActions = Pick<TabActionDeps, "set_muted" | "set_pinned" | "remove" | "open_tab" | "join_group">;
const NO_ACTIONS: TabActions = { set_muted: async () => {}, set_pinned: async () => {}, remove: async () => {}, open_tab: async () => 0, join_group: async () => {} };

const tab = (id: number, index: number, window_id: number, incognito: boolean, title = `Tab ${id}`): TabLike => ({ id, index, windowId: window_id, title, url: `https://site${id}.test/`, incognito });
const NORMAL_LINE: LineScope & { tab_id: number; frame_id: number } = { tab_id: 1, frame_id: 3, window_id: 10, incognito: false };
const PRIVATE_LINE = { tab_id: 2, frame_id: 3, window_id: 20, incognito: true };

// Tabs of two normal windows and one private window.
const ALL_TABS = [tab(1, 0, 10, false), tab(2, 1, 10, false), tab(3, 0, 11, false), tab(4, 0, 20, true), tab(5, 1, 20, true)];

const ENGINES = {
  duck: { url: "https://duckduckgo.com/?q={query}", label: "DuckDuckGo" },
  "github.repo": { url: "https://github.com/{repo}", label: "GitHub: this repo", slots: ["repo"] },
  "github.repo.issues": { url: "https://github.com/{repo}/issues?q={query}", label: "GitHub: this repo: issues", slots: ["repo"] },
  "github.repo.fb": { url: "https://github.com/{repo}", label: "GitHub fallback", slots: ["repo"], fallback: "https://github.com/" },
};

const window_of = (id: number, incognito: boolean, title: string, type = "normal"): WindowLike => ({
  id,
  type,
  incognito,
  tabs: [{ active: false, title: "background tab" }, { active: true, title, url: `https://w${id}.test/`, lastAccessed: id }],
});
const CLOSE_STAYS: BeforeClose = (_window_id, tab_ids, close) => close("stays", [...tab_ids]);

// Two normal windows and one private window, in `windows.getAll` order.
const WINDOWS = [window_of(10, false, "Mail"), window_of(20, true, "Secret"), window_of(11, false, "Docs\n tab")];

function make({ openers = [1, 2], tabs = ALL_TABS, bookmarks = [] as BookmarkNode[], fail = false, page = undefined as { url: string } | undefined, frame_url = undefined as string | undefined, history = [] as HistoryNode[], open = { sources: ["bookmarks", "history"], history_max: 10 } as OpenSettings, read_tab = (async () => undefined) as (id: number) => Promise<TabLike | undefined>, discard = {} as DiscardDeps, tab_actions = NO_ACTIONS as TabActions, before_close = CLOSE_STAYS, sessions = [] as SessionItem[], folders = [] as FolderNode[], registers = { normal: [], private: [] } as { normal: SessionItem[]; private: SessionItem[] }, containers = new Map() as ContainerMarks, on_containers = () => {}, list_max = 20, closed = [] as { session_id: string; title: string; url: string }[], quickmark_urls = {} as Record<string, string> } = {}) {
  const view_privacy: boolean[] = [];
  const history_reads: number[] = [];
  const asked: (number | undefined)[] = [];
  const opened = new Set(openers);
  // The rank Worker's history.
  const search_history = async () => {
    history_reads.push(1);
    if (fail) throw new Error("no history");
    return history;
  };
  const service = create_complete_items({
    query_tabs: async (window_id) => {
      asked.push(window_id);
      if (fail) throw new Error("no tabs");
      return tabs.filter((candidate) => window_id === undefined || candidate.windowId === window_id);
    },
    query_windows: async () => {
      if (fail) throw new Error("no windows");
      return WINDOWS;
    },
    sessions: async () => {
      if (fail) throw new Error("no sessions");
      return sessions;
    },
    folders: async () => folders,
    bookmark_view: async (is_private) => {
      view_privacy.push(is_private);
      if (fail) throw new Error("no bookmarks");
      return { rows: bookmark_rows(bookmarks, folders), folders };
    },
    locked_headings: async (tab_id) => {
      if (fail) throw new Error("no headings");
      return tab_id === 1 ? [{ level: 1, text: "Title" }] : undefined;
    },
    registers: async (is_private) => {
      if (fail) throw new Error("no registers");
      return is_private ? registers.private : registers.normal;
    },
    marks: async (url, is_private) => {
      if (fail) throw new Error("no marks");
      return [{ name: is_private ? "p" : "m", description: String(url) }];
    },
    chapters: async (tab_id) => (tab_id === NORMAL_LINE.tab_id ? [{ name: "Intro", description: "0:00" }] : []),
    quality_levels: async (tab_id) => (tab_id === NORMAL_LINE.tab_id ? [{ name: "max", description: "The highest level" }] : []),
    quickmarks: async (is_private) => (is_private ? [{ name: "p", description: "private.test" }] : [{ name: "g", description: "github.com" }]),
    workspaces: async (window_id) => (window_id === 10 ? [{ name: "work", description: "number 1" }] : []),
    here_workspaces: async (window_id) => (window_id === 10 ? [{ name: "here", description: "1 tab" }] : []),
    send_workspaces: async (window_id) => (window_id === 10 ? [{ name: "mail", description: "number 2" }] : []),
    saved_quickmarks: async (is_private) => (is_private ? [{ name: "p", description: "private.test" }] : [{ name: "s", description: "saved.test" }]),
    all_bookmarks: async () => {
      if (fail) throw new Error("no bookmarks");
      return bookmarks;
    },
    is_opener: async (tab_id) => opened.has(tab_id),
    containers: async () => {
      on_containers();
      return containers;
    },
    previous_tab: async () => undefined,
    read_tab,
    discard,
    tab_actions,
    before_close,
    search_engines: async () => ENGINES,
    page_of: async () => page,
    line_frame_url: async () => frame_url,
    open_settings: async () => open,
    history_list_max: async () => list_max,
    closed_tabs: async () => closed,
    quickmark_table: async () => quickmark_urls,
  });
  // What a ranked list holds for the line: the inputs the background reads, joined with the history as the rank Worker joins them.
  const ranked_items = async (source: RankSource, line: typeof NORMAL_LINE = NORMAL_LINE) => {
    const inputs = await service.rank_inputs(source, line);
    const visits = reads_history(inputs) ? await refused_as(search_history(), []) : [];
    return inputs.source === "open" ? open_items(inputs, visits) : inputs.source === "history" ? history_list(inputs, visits) : anything_items(inputs, visits);
  };
  return { service, asked, opened, history_reads, view_privacy, ranked_items };
}

const titles = (answer: Awaited<ReturnType<ReturnType<typeof make>["service"]["answer"]>>) => (answer?.items as { title: string }[]).map((item) => item.title);

test("a tab that redeemed no ticket gets nothing and the browser is not asked", async () => {
  const { service, history_reads } = make({ openers: [] });
  assert.equal(await service.answer("bookmarks", NORMAL_LINE), undefined);
  assert.equal(await service.answer("open", NORMAL_LINE), undefined);
  assert.deepEqual(history_reads, []);
});

test("a sender that is not a tab, and an unknown kind, get nothing", async () => {
  const { service } = make();
  assert.equal(await service.answer("bookmarks", undefined), undefined);
  assert.equal(await service.answer("recent", NORMAL_LINE), undefined);
});

test("the tab list is not a fetched kind any more: the tab model serves it", async () => {
  const { service } = make();
  assert.equal(await service.answer("tabs", NORMAL_LINE), undefined);
});

test("a private tab in the line's own window stays out of a normal line", () => {
  const mixed = [tab(1, 0, 10, false), tab(2, 1, 10, true)];
  assert.deepEqual(listed_tabs(mixed, { window_id: 10, incognito: false }).map((item) => item.id), [1]);
  assert.deepEqual(listed_tabs(mixed, { window_id: 10, incognito: true }).map((item) => item.id), [2]);
});

test("the line's window lists first, then the other windows by id", () => {
  const tabs = [tab(1, 0, 10, false), tab(2, 0, 11, false), tab(3, 1, 11, false)];
  assert.deepEqual(listed_tabs(tabs, { window_id: 11, incognito: false }).map((item) => item.id), [2, 3, 1]);
});

test("the number is the place in the tab bar counted from 1, current tab included", () => {
  const [first, second] = listed_tabs([tab(1, 0, 10, false), tab(2, 1, 10, false)], { window_id: 10, incognito: false });
  assert.deepEqual([first!.number, second!.number], [1, 2]);
});

test("a tab with no title shows its address, and a title is cut to one line", () => {
  const listed = listed_tabs([{ id: 1, index: 0, windowId: 1, title: "", url: "https://a.test/", incognito: false }, tab(2, 1, 1, false, "two\n  lines")], { window_id: 1, incognito: false });
  assert.deepEqual(listed.map((item) => item.title), ["https://a.test/", "two lines"]);
});

test("bookmarks drop folders and separators, merge equal addresses and keep the newest first", async () => {
  const bookmarks: BookmarkNode[] = [
    { type: "bookmark", title: "New", url: "https://a.test/" },
    { type: "folder", title: "Folder" },
    { type: "separator" },
    { type: "bookmark", title: "Old copy", url: "https://a.test/" },
    { title: "", url: "https://b.test/" },
  ];
  assert.deepEqual(bookmark_items(bookmarks), [
    { title: "New", url: "https://a.test/" },
    { title: "https://b.test/", url: "https://b.test/" },
  ]);
  const { service } = make({ bookmarks });
  assert.deepEqual(((await service.answer("bookmarks", PRIVATE_LINE))?.items as { rows: unknown[] }).rows.length, 2);
});

test("a failed browser call gives an empty list, not an error", async () => {
  const { service } = make({ fail: true });
  assert.deepEqual(await service.answer("bookmarks", NORMAL_LINE), { items: { rows: [], folders: [] } });
});

test("a tab that navigates or closes while the lookup runs gets nothing", async () => {
  const opened = new Set([1]);
  const service = create_complete_items({
    query_tabs: async () => ALL_TABS,
    query_windows: async () => WINDOWS,
    sessions: async () => [],
    registers: async () => [],
    locked_headings: async () => undefined,
    marks: async () => [],
    chapters: async () => [],
    quality_levels: async () => [],
    quickmarks: async () => [],
    saved_quickmarks: async () => [],
    workspaces: async () => [],
    here_workspaces: async () => [],
    send_workspaces: async () => [],
    folders: async () => [],
    bookmark_view: async () => {
      opened.delete(1);
      return { rows: { rows: [], folders: [] }, folders: [] };
    },
    all_bookmarks: async () => [],
    is_opener: async (tab_id) => opened.has(tab_id),
    containers: async () => new Map(),
    previous_tab: async () => undefined,
    read_tab: async () => undefined,
    discard: {} as DiscardDeps,
    tab_actions: NO_ACTIONS,
    before_close: CLOSE_STAYS,
    search_engines: async () => ENGINES,
    page_of: async () => undefined,
    line_frame_url: async () => undefined,
    open_settings: async () => ({ sources: ["bookmarks", "history"], history_max: 10 }),
    history_list_max: async () => 20,
    closed_tabs: async () => [],
    quickmark_table: async () => ({}),
  });
  assert.equal(await service.answer("bookmarks", NORMAL_LINE), undefined);
});

test("the bookmark tree flattens to every nested bookmark, newest added first, with no cap", () => {
  const tree: BookmarkNode[] = [
    { type: "folder", dateAdded: 1, children: [{ type: "bookmark", title: "Old", url: "https://old.test/", dateAdded: 10 }, { type: "folder", dateAdded: 2, children: [{ type: "bookmark", title: "Deep", url: "https://deep.test/", dateAdded: 30 }] }] },
    { type: "bookmark", title: "Mid", url: "https://mid.test/", dateAdded: 20 },
  ];
  assert.deepEqual(bookmark_items(flatten_bookmarks(tree)).map((item) => item.title), ["Deep", "Mid", "Old"]);
  const many: BookmarkNode[] = Array.from({ length: 12_000 }, (_, index) => ({ type: "bookmark", title: `B${index}`, url: `https://b${index}.test/`, dateAdded: index }));
  assert.equal(bookmark_items(flatten_bookmarks([{ type: "folder", children: many }])).length, 12_000);
});

test("engines come back in config order with a yes or no, and a tab with no marker gets nothing", async () => {
  const page = { url: "https://github.com/acme/widgets" };
  const { service } = make({ page });
  assert.deepEqual((await service.answer("engines", NORMAL_LINE))?.items, [
    { name: "duck", label: "DuckDuckGo", available: true },
    { name: "github.repo", label: "GitHub: this repo", available: true },
    { name: "github.repo.issues", label: "GitHub: this repo: issues", available: true },
    { name: "github.repo.fb", label: "GitHub fallback", available: true },
  ]);
  assert.equal(await make({ openers: [] }).service.answer("engines", NORMAL_LINE), undefined);
});

test("a page that cannot fill a slot marks the engine, a fallback engine stays available, and no URL leaves", async () => {
  const { service } = make({ page: { url: "https://example.com/" } });
  const items = (await service.answer("engines", NORMAL_LINE))!.items as { name: string; available: boolean }[];
  assert.deepEqual(items.map((item) => [item.name, item.available]), [["duck", true], ["github.repo", false], ["github.repo.issues", false], ["github.repo.fb", true]]);
  assert.ok(!JSON.stringify(items).includes("example.com"));
});

test("an engine row carries the keyword only when the engine has one", () => {
  const keyed = { ...ENGINES, duck: { ...ENGINES.duck!, keyword: "d" } };
  const items = engine_items(keyed, undefined);
  assert.equal(items.find((item) => item.name === "duck")?.keyword, "d");
  assert.ok(!("keyword" in items.find((item) => item.name === "github.repo")!));
});

test("a line with no page offers only the engines that need no slot or have a fallback", () => {
  assert.deepEqual(engine_items(ENGINES, undefined).filter((item) => item.available).map((item) => item.name), ["duck", "github.repo.fb"]);
});

test("a normal line lists the other normal windows by their getAll place and active tab title", async () => {
  assert.deepEqual(listed_windows(WINDOWS, NORMAL_LINE).map(({ number, title }) => ({ number, title })), [{ number: 3, title: "Docs tab" }]);
  assert.deepEqual(listed_windows(WINDOWS, { window_id: 11, incognito: false }).map((window) => window.number), [1]);
});

test("a private line lists only private windows, and its own window drops out", async () => {
  assert.deepEqual(listed_windows(WINDOWS, { window_id: 99, incognito: true }).map((window) => window.title), ["Secret"]);
  assert.deepEqual(listed_windows(WINDOWS, { window_id: 20, incognito: true }), []);
});

test("the windows answer holds the number and title only, and a failed call gives an empty list", async () => {
  const { service } = make();
  assert.deepEqual(await service.answer("windows", NORMAL_LINE), { items: [{ number: 3, title: "Docs tab" }] });
  assert.equal(await make({ openers: [] }).service.answer("windows", NORMAL_LINE), undefined);
  assert.deepEqual(await make({ fail: true }).service.answer("windows", NORMAL_LINE), { items: [] });
});

const VISITS: HistoryNode[] = [
  { title: "Newest", url: "https://new.test/" },
  { title: "about", url: "about:config" },
  { title: "ext", url: "moz-extension://abc/page.html" },
  { title: "data", url: "data:text/html,hi" },
  { title: "Marked\n  page", url: "https://marked.test/" },
  { url: "https://bare.test/" },
];
const MARKS: BookmarkNode[] = [{ type: "bookmark", title: "Marked", url: "https://marked.test/", dateAdded: 5 }, { type: "bookmark", title: "Other", url: "https://other.test/", dateAdded: 4 }];

test("history items drop the skipped schemes, keep the order and one-line the titles", () => {
  assert.deepEqual(history_items(VISITS), [
    { title: "Newest", url: "https://new.test/" },
    { title: "Marked page", url: "https://marked.test/" },
    { title: "https://bare.test/", url: "https://bare.test/" },
  ]);
});

test("open rows list the bookmark once, tag each row and send every row with the cap", async () => {
  const { ranked_items } = make({ bookmarks: MARKS, history: VISITS });
  assert.deepEqual(await ranked_items("open"), {
    history_max: 10,
    rows: [
      { title: "Marked", url: "https://marked.test/", tag: "bm" },
      { title: "Other", url: "https://other.test/", tag: "bm" },
      { title: "Newest", url: "https://new.test/", tag: "hist" },
      { title: "https://bare.test/", url: "https://bare.test/", tag: "hist" },
    ],
    // Each visited host's home page is a row already.
    sites: [],
  });
});

test("the group order follows the setting and the cap setting travels with the rows", async () => {
  const { ranked_items } = make({ bookmarks: MARKS, history: VISITS, open: { sources: ["history", "bookmarks"], history_max: 3 } });
  const answer = (await ranked_items("open")) as { rows: { tag: string }[]; history_max: number };
  assert.equal(answer.history_max, 3);
  assert.deepEqual(answer.rows.map((row) => row.tag), ["hist", "hist", "bm", "bm"]);
});

test("a source left out of the setting is not read", async () => {
  const marks_only = make({ bookmarks: MARKS, history: VISITS, open: { sources: ["bookmarks"], history_max: 10 } });
  assert.equal(((await marks_only.ranked_items("open")) as { rows: unknown[] }).rows.length, 2);
  assert.deepEqual(marks_only.history_reads, []);
  const history_only = make({ bookmarks: MARKS, history: VISITS, open: { sources: ["history"], history_max: 10 } });
  assert.equal(((await history_only.ranked_items("open")) as { rows: { tag: string }[] }).rows.every((row) => row.tag === "hist"), true);
});

test("a private line lists bookmarks and no history, and does not read history", async () => {
  const { ranked_items, history_reads } = make({ bookmarks: MARKS, history: VISITS });
  const answer = (await ranked_items("open", PRIVATE_LINE)) as { rows: { tag: string }[] };
  assert.deepEqual(answer.rows.map((row) => row.tag), ["bm", "bm"]);
  assert.deepEqual(history_reads, []);
});

test("a failed browser call gives no open rows", async () => {
  const { ranked_items } = make({ fail: true });
  assert.deepEqual(await ranked_items("open"), { rows: [], history_max: 10, sites: [] });
});

test("a failed bookmark read leaves the history", async () => {
  const { service } = make({ history: VISITS });
  const failing = create_complete_items({ ...(service as unknown as Record<string, unknown>), all_bookmarks: async () => { throw new Error("no bookmarks"); }, open_settings: async () => ({ sources: ["bookmarks", "history"], history_max: 10 }), is_opener: async () => true } as unknown as Parameters<typeof create_complete_items>[0]);
  const inputs = await failing.rank_inputs("open", NORMAL_LINE);
  assert.deepEqual(inputs.source === "open" && inputs.bookmarks, []);
  assert.equal(reads_history(inputs), true);
});

test("the history kind lists every visit newest first with no dedup against bookmarks, and carries the cap", async () => {
  const { ranked_items } = make({ bookmarks: MARKS, history: VISITS, list_max: 7 });
  assert.deepEqual(await ranked_items("history"), {
    rows: [
      { title: "Newest", url: "https://new.test/" },
      { title: "Marked page", url: "https://marked.test/" },
      { title: "https://bare.test/", url: "https://bare.test/" },
    ],
    max: 7,
  });
});

test("a private line gets no history rows and the history is not read", async () => {
  const { ranked_items, history_reads } = make({ history: VISITS });
  assert.deepEqual(await ranked_items("history", PRIVATE_LINE), { rows: [], max: 20 });
  assert.deepEqual(history_reads, []);
});

const FOX = { color: "#37adff", icon: "resource://usercontext-content/fingerprint.svg" };
const in_window = (id: number, extra: Partial<TabLike>): TabLike => ({ ...tab(id, id - 1, 10, false), ...extra });

test("the alternate tab is the previous tab of the line's window, and the current tab is marked", () => {
  const tabs = [in_window(1, { active: true }), in_window(2, {}), in_window(3, {}), tab(4, 0, 11, false)];
  const listed = listed_tabs(tabs, { window_id: 10, incognito: false }, new Map(), 3);
  assert.deepEqual(listed.map((item) => [item.id, item.active, item.alternate]), [[1, true, undefined], [2, undefined, undefined], [3, undefined, true], [4, undefined, undefined]]);
});

test("a previous tab moved to another window takes no alternate mark in that window's rows", () => {
  const tabs = [in_window(1, { active: true }), tab(3, 0, 11, false)];
  assert.deepEqual(listed_tabs(tabs, { window_id: 10, incognito: false }, new Map(), 3).map((item) => item.alternate), [undefined, undefined]);
});

test("a background tab never takes the alternate mark, and a closed or current previous tab marks nothing", () => {
  const scope = { window_id: 10, incognito: false };
  const opened_later = [in_window(1, { active: true }), in_window(2, {}), in_window(3, {})];
  assert.deepEqual(listed_tabs(opened_later, scope).map((item) => item.alternate), [undefined, undefined, undefined]);
  assert.deepEqual(listed_tabs(opened_later, scope, new Map(), 99).map((item) => item.alternate), [undefined, undefined, undefined]);
  assert.deepEqual(listed_tabs([in_window(1, { active: true })], scope, new Map(), 1).map((item) => item.alternate), [undefined]);
  // Another window's active tab is not the current tab of this line.
  assert.deepEqual(listed_tabs([{ ...tab(4, 0, 11, false), active: true }], scope).map((item) => item.active), [undefined]);
});

test("a muted tab that plays sound shows the muted icon only", () => {
  const [item] = listed_tabs([in_window(1, { audible: true, mutedInfo: { muted: true } })], { window_id: 10, incognito: false });
  assert.deepEqual([item!.audible, item!.muted], [undefined, true]);
});

test("the flags appear only when true", () => {
  const [plain, flagged] = listed_tabs([in_window(1, {}), in_window(2, { pinned: true, audible: true, discarded: true })], { window_id: 10, incognito: false });
  assert.deepEqual(Object.keys(plain!).sort(), ["id", "number", "title", "url", "window_id"]);
  assert.deepEqual([flagged!.pinned, flagged!.audible, flagged!.muted, flagged!.discarded], [true, true, undefined, true]);
  assert.equal(listed_tabs([in_window(1, { mutedInfo: { muted: false } })], { window_id: 10, incognito: false })[0]!.muted, undefined);
});

test("a tab in a split view carries the split flag, a tab with split id -1 does not", () => {
  const [plain, split] = listed_tabs([in_window(1, { splitViewId: -1 }), in_window(2, { splitViewId: 4 })], { window_id: 10, incognito: false });
  assert.deepEqual([plain!.split, split!.split], [undefined, true]);
});

test("only data: favicons up to 32768 characters go on the wire", () => {
  assert.equal(listed_favicon("data:image/png;base64,AAAA"), "data:image/png;base64,AAAA");
  const large = `data:image/png;base64,${"A".repeat(24000 - 22)}`;
  assert.equal(large.length, 24000);
  assert.equal(listed_favicon(large), large);
  assert.equal(listed_favicon(`data:image/png;base64,${"A".repeat(40000 - 22)}`), undefined);
  const at_cap = `data:image/png;base64,${"A".repeat(32768 - 22)}`;
  assert.equal(listed_favicon(at_cap), at_cap);
  assert.equal(listed_favicon(`${at_cap}A`), undefined);
  for (const dropped of ["https://a.test/icon.png", "http://a.test/icon.png", "data:text/html,<p>x</p>", "chrome://mozapps/skin/places/defaultFavicon.svg", "moz-extension://x/icon.png", "file:///a.png", "javascript:alert(1)", "", undefined]) assert.equal(listed_favicon(dropped), undefined);
  const [item] = listed_tabs([in_window(1, { favIconUrl: "chrome://branding/content/icon32.png" })], { window_id: 10, incognito: false });
  assert.equal("favicon" in item!, false);
});

test("a container tab carries the container, and the default container, a private tab and an unknown store carry none", () => {
  const containers = new Map([["firefox-container-1", FOX]]);
  const tabs = [in_window(1, { cookieStoreId: "firefox-container-1" }), in_window(2, { cookieStoreId: "firefox-default" }), in_window(3, { cookieStoreId: "firefox-container-9" }), in_window(4, {})];
  assert.deepEqual(listed_tabs(tabs, { window_id: 10, incognito: false }, containers).map((item) => item.container), [FOX, undefined, undefined, undefined]);
  const private_tab = { ...tab(5, 0, 20, true), cookieStoreId: "firefox-private" };
  assert.equal(listed_tabs([private_tab], { window_id: 20, incognito: true }, containers)[0]!.container, undefined);
});

test("the container lookup maps identities, and gives none when containers are off", async () => {
  const identity = { cookieStoreId: "firefox-container-1", name: "Work", colorCode: FOX.color, iconUrl: FOX.icon };
  assert.deepEqual([...(await read_containers(async () => [identity]))], [["firefox-container-1", FOX]]);
  assert.deepEqual([...(await read_container_identities(async () => [identity]))], [["firefox-container-1", { name: "Work", ...FOX }]]);
  assert.equal((await read_container_identities(async () => false)).size, 0);
  assert.equal((await read_containers(async () => { throw new Error("containers are off"); })).size, 0);
  assert.equal((await read_containers(() => { throw new Error("no api"); })).size, 0);
  assert.equal((await read_containers(async () => false)).size, 0);
});

test("the row keeps the new fields and sends a long data: favicon nowhere", () => {
  const long = `data:image/png;base64,${"A".repeat(40000)}`;
  const tabs = [
    in_window(1, { active: true, favIconUrl: long, pinned: true }),
    in_window(2, { favIconUrl: "data:image/png;base64,BBBB", cookieStoreId: "firefox-container-1" }),
  ];
  const listed = listed_tabs(tabs, { window_id: 10, incognito: false }, new Map([["firefox-container-1", FOX]]), 2);
  assert.deepEqual(listed, [
    { id: 1, window_id: 10, number: 1, title: "Tab 1", url: "https://site1.test/", active: true, pinned: true },
    { id: 2, window_id: 10, number: 2, title: "Tab 2", url: "https://site2.test/", favicon: "data:image/png;base64,BBBB", container: FOX, alternate: true },
  ]);
});

test("a private line lists private tabs with their favicon and flags and no container", () => {
  const private_tabs = [{ ...tab(4, 0, 20, true), active: true, favIconUrl: "data:image/png;base64,CCCC", cookieStoreId: "firefox-private" }];
  assert.deepEqual(listed_tabs(private_tabs, { window_id: 20, incognito: true }, new Map([["firefox-container-1", FOX]])), [
    { id: 4, window_id: 20, number: 1, title: "Tab 4", url: "https://site4.test/", favicon: "data:image/png;base64,CCCC", active: true },
  ]);
});

test("a popup window is not listed, and it still counts a place so the numbers stay put", () => {
  const with_popup = [window_of(10, false, "Mail"), window_of(30, false, "Popup", "popup"), window_of(11, false, "Docs")];
  assert.deepEqual(listed_windows(with_popup, NORMAL_LINE).map(({ number, title }) => ({ number, title })), [{ number: 3, title: "Docs" }]);
});

// A tab that Firefox can discard: it keeps what it read before, as a real one does, except a loading tab loses its address.
function discardable(initial: TabLike) {
  let current: TabLike = { ...initial };
  const log: string[] = [];
  const deps: DiscardDeps = {
    read_tab: async () => ({ id: 1, window_id: 10, index: 0, active: !!current.active, audible: !!current.audible, discarded: !!current.discarded }),
    tabs_in_window: async () => [],
    alternate_of: async () => undefined,
    activate: async () => {},
    discard: async () => {
      log.push("discard");
      current = { ...current, discarded: true, url: "about:blank", title: "about:blank" };
    },
    reload: async () => {
      log.push("reload");
      current = { ...current, discarded: false, url: "https://site1.test/", title: "Tab 1" };
    },
  };
  return { deps, log, read_tab: async (id: number) => (id === 1 ? current : id === 4 ? { ...tab(4, 0, 20, true) } : undefined) };
}

// Tabs that exist, as the browser knows them. A call that names a closed tab rejects, after it acted on the others of a list.
function fake_tab_actions(existing: Set<number>) {
  const log: string[] = [];
  const act = (name: string) => async (ids: number[], ...rest: unknown[]) => {
    log.push(`${name} ${ids.join(",")}${rest.length ? ` ${rest.join(",")}` : ""}`);
    if (ids.some((id) => !existing.has(id))) throw new Error("Invalid tab ID");
  };
  const actions: TabActions = { set_muted: act("mute"), set_pinned: act("pin"), remove: async (ids) => void (await act("close")(ids)), open_tab: async (open) => (log.push(`open ${open.url} ${open.cookie_store_id} ${open.active}`), 100), join_group: async (id, group) => void log.push(`join ${id} ${group}`) };
  return { actions, log };
}

const reading = (existing: Set<number>) => async (id: number) => (existing.has(id) ? (id >= 4 ? tab(id, 0, 20, true) : tab(id, 0, 10, false)) : undefined);

test("tab_rows_action closes, mutes and pins the ids it is given, and answers with no refusal", async () => {
  const existing = new Set([1, 2, 3]);
  const fake = fake_tab_actions(existing);
  const { service } = make({ read_tab: reading(existing), tab_actions: fake.actions });
  assert.deepEqual(await service.tab_rows_action("close", [2, 3], NORMAL_LINE), {});
  assert.deepEqual(await service.tab_rows_action("mute", [2, 3], NORMAL_LINE), {});
  assert.deepEqual(await service.tab_rows_action("unmute", [2], NORMAL_LINE), {});
  assert.deepEqual(await service.tab_rows_action("pin", [3], NORMAL_LINE), {});
  assert.deepEqual(await service.tab_rows_action("unpin", [3, 3], NORMAL_LINE), {});
  assert.deepEqual(fake.log, ["close 2", "close 3", "mute 2,3 true", "mute 2 false", "pin 3 true", "pin 3 false"]);
});

test("tab_rows_action skips a selected tab that is already gone and acts on the rest", async () => {
  const existing = new Set([2, 3]);
  const fake = fake_tab_actions(existing);
  const { service } = make({ read_tab: reading(existing), tab_actions: fake.actions });
  assert.deepEqual(await service.tab_rows_action("close", [99, 2, 3], NORMAL_LINE), {});
  assert.deepEqual(fake.log, ["close 2", "close 3"]);
});

test("tab_rows_action closes the rest when one tab closes during the action", async () => {
  const existing = new Set([2, 3]);
  const fake = fake_tab_actions(new Set([3]));
  const { service } = make({ read_tab: reading(existing), tab_actions: fake.actions });
  assert.deepEqual(await service.tab_rows_action("close", [2, 3], NORMAL_LINE), {});
  assert.deepEqual(fake.log, ["close 2", "close 3"]);
});

// Window 10 shows tabs 1 and 2 and hides 6, window 11 shows tab 3 and hides 7, window 12 shows tab 8 alone, and private window 20 shows 4 and hides 5.
function closing_windows(switch_fails: readonly number[] = []) {
  const windows: Record<number, { shown: number[]; hidden: number[] }> = { 10: { shown: [1, 2], hidden: [6] }, 11: { shown: [3], hidden: [7] }, 12: { shown: [8], hidden: [] }, 20: { shown: [4], hidden: [5] } };
  const log: string[] = [];
  const { before_close } = create_last_tab({
    tabs_of: async (window_id) => [...windows[window_id]!.shown.map((id, at) => ({ id, active: at === 0, hidden: false, pinned: false })), ...windows[window_id]!.hidden.map((id) => ({ id, active: false, hidden: true, pinned: false }))],
    show_another: async (window_id, closing) => {
      log.push(`show another in ${window_id} for ${closing.join(",")}`);
      if (switch_fails.includes(window_id)) throw new Error("the switch failed");
      return window_id !== 20;
    },
    close_ended: async () => undefined,
  });
  const read_tab = async (id: number) => {
    const window_id = Number(Object.keys(windows).find((each) => [...windows[Number(each)]!.shown, ...windows[Number(each)]!.hidden].includes(id)));
    return tab(id, 0, window_id, window_id === 20);
  };
  const tab_actions: TabActions = { ...NO_ACTIONS, remove: async (ids) => void log.push(`close ${ids.join(",")}`) };
  return { log, options: { before_close, read_tab, tab_actions } };
}

test("tab_rows_action close of selected tabs over several windows runs the last tab rule in each window", async () => {
  const { log, options } = closing_windows();
  assert.deepEqual(await make(options).service.tab_rows_action("close", [1, 3, 8], NORMAL_LINE), {});
  assert.deepEqual(log.filter((line) => line.startsWith("show")), ["show another in 11 for 3"], "window 10 keeps tab 2, and window 12 has no other workspace");
  assert.deepEqual(log.filter((line) => line.startsWith("close")).toSorted(), ["close 1", "close 3", "close 8"]);
});

test("tab_rows_action close keeps the tabs of a window whose workspace does not switch, closes the rest, says so and logs the cause", async (t) => {
  const { log, options } = closing_windows([11]);
  const warnings: unknown[][] = [];
  const { warn } = console;
  console.warn = (...parts) => void warnings.push(parts);
  t.after(() => void (console.warn = warn));
  assert.deepEqual(await make(options).service.tab_rows_action("close", [3, 1, 8], NORMAL_LINE), { refusal: "Tabs of 1 window stayed open, showing another workspace failed" });
  assert.deepEqual(log.filter((line) => line.startsWith("close")).toSorted(), ["close 1", "close 8"]);
  assert.deepEqual(warnings.map(([label, error]) => [label, (error as Error).message]), [["desertfox: complete_items.close", "the switch failed"]]);
});

test("tab_rows_action close drops a tab whose close is under way with no refusal, and the tab closes again once that close ended", async () => {
  const { log, options } = closing_windows();
  const { service } = make(options);
  const other = held_close();
  const waiting = options.before_close(12, [8], other.run);
  assert.deepEqual(await service.tab_rows_action("close", [8], NORMAL_LINE), {});
  assert.deepEqual(await service.tab_rows_action("close", [1, 8], NORMAL_LINE), {});
  assert.deepEqual(log, ["close 1"]);
  other.resolve();
  await waiting;
  await service.tab_rows_action("close", [8], NORMAL_LINE);
  assert.deepEqual(log, ["close 1", "close 8"]);
  void options.before_close(11, [3], held_close().run);
  await service.tab_rows_action("close", [7, 3], NORMAL_LINE);
  assert.deepEqual(log.slice(2).filter((line) => line.startsWith("close")), ["close 7"], "the rest of the window's selected tabs close");
});

test("tab_rows_action close from a private line closes the last shown tab of its window, which has no workspaces", async () => {
  const { log, options } = closing_windows();
  assert.deepEqual(await make(options).service.tab_rows_action("close", [4], PRIVATE_LINE), {});
  assert.deepEqual(log, ["show another in 20 for 4", "close 4"]);
});

test("tab_rows_action reports a mute that failed because a tab closed during it", async () => {
  const existing = new Set([2, 3]);
  const fake = fake_tab_actions(new Set([3]));
  const { service } = make({ read_tab: reading(existing), tab_actions: fake.actions });
  assert.deepEqual(await service.tab_rows_action("mute", [2, 3], NORMAL_LINE), { refusal: "a tab changed before the action ran" });
  assert.deepEqual(fake.log, ["mute 2,3 true"]);
});

test("tab_rows_action unloads and loads, and names what Firefox refused", async () => {
  const tab_1 = discardable(tab(1, 0, 10, false));
  const { service } = make({ read_tab: tab_1.read_tab, discard: tab_1.deps });
  assert.deepEqual(await service.tab_rows_action("unload", [1], { ...NORMAL_LINE, tab_id: 2 }), {});
  assert.deepEqual(await service.tab_rows_action("load", [1], { ...NORMAL_LINE, tab_id: 2 }), {});
  assert.deepEqual(tab_1.log, ["discard", "reload"]);
  const playing = discardable({ ...tab(1, 0, 10, false), audible: true });
  const { service: refusing } = make({ read_tab: playing.read_tab, discard: playing.deps });
  assert.deepEqual(await refusing.tab_rows_action("unload", [1], NORMAL_LINE), { refusal: "unloaded 0 tabs, skipped 1 (audible)" });
  assert.deepEqual(playing.log, []);
});

test("tab_rows_action answers nothing for a line without a ticket, and runs nothing", async () => {
  const existing = new Set([2]);
  const fake = fake_tab_actions(existing);
  const { service } = make({ openers: [], read_tab: reading(existing), tab_actions: fake.actions });
  assert.equal(await service.tab_rows_action("close", [2], NORMAL_LINE), undefined);
  assert.equal(await service.tab_rows_action("close", [2], undefined), undefined);
  assert.deepEqual(fake.log, []);
});

test("tab_rows_action refuses a ticket that was used after the line closed", async () => {
  const existing = new Set([2, 3]);
  const fake = fake_tab_actions(existing);
  const { service, opened } = make({ read_tab: reading(existing), tab_actions: fake.actions });
  assert.deepEqual(await service.tab_rows_action("close", [2], NORMAL_LINE), {});
  opened.delete(NORMAL_LINE.tab_id);
  assert.equal(await service.tab_rows_action("close", [3], NORMAL_LINE), undefined);
  assert.deepEqual(fake.log, ["close 2"]);
});

test("tab_rows_action refuses the whole message when one id is a tab of the other privacy", async () => {
  const existing = new Set([2, 4]);
  const fake = fake_tab_actions(existing);
  const { service } = make({ read_tab: reading(existing), tab_actions: fake.actions });
  assert.equal(await service.tab_rows_action("close", [2, 4], NORMAL_LINE), undefined);
  assert.equal(await service.tab_rows_action("mute", [4], NORMAL_LINE), undefined);
  assert.deepEqual(fake.log, []);
  assert.deepEqual(await service.tab_rows_action("close", [4], PRIVATE_LINE), {});
  assert.deepEqual(fake.log, ["close 4"]);
});

test("tab_rows_action refuses a bad action or id list", async () => {
  const existing = new Set([2]);
  const fake = fake_tab_actions(existing);
  const { service } = make({ read_tab: reading(existing), tab_actions: fake.actions });
  for (const [action, ids] of [["bury", [2]], [undefined, [2]], ["close", "2"], ["close", ["2"]], ["close", [1.5]], ["close", Array.from({ length: 5001 }, (_, id) => id)]] as const) {
    assert.equal(await service.tab_rows_action(action, ids, NORMAL_LINE), undefined);
  }
  assert.deepEqual(fake.log, []);
});

test("tab_rows_action refuses when the line loses its ticket while the tabs are read", async () => {
  const existing = new Set([2]);
  const fake = fake_tab_actions(existing);
  let service: ReturnType<typeof make>["service"] | undefined;
  const made = make({
    read_tab: async (id) => {
      made.opened.delete(NORMAL_LINE.tab_id);
      return reading(existing)(id);
    },
    tab_actions: fake.actions,
  });
  service = made.service;
  assert.equal(await service.tab_rows_action("close", [2], NORMAL_LINE), undefined);
  assert.deepEqual(fake.log, []);
});

// Tabs 2 to 5 sit in window 10 with their own addresses. Tab 1 is the line's own.
const in_store = (id: number, store: string | undefined): TabLike => ({ ...tab(id, id, 10, false), cookieStoreId: store });
const READING_STORES = (stores: Record<number, string | undefined>) => async (id: number) => (id in stores ? in_store(id, stores[id]) : undefined);
const WORK = new Map([["firefox-container-1", { color: "blue", icon: "briefcase" }]]);

test("tab_rows_action reopens the tabs in a container, leaving out the line's own tab and the tabs already there", async () => {
  const fake = fake_tab_actions(new Set([1, 2, 3, 4]));
  const { service } = make({ read_tab: READING_STORES({ 1: undefined, 2: undefined, 3: "firefox-container-1", 4: "firefox-default" }), tab_actions: fake.actions, containers: WORK });
  assert.deepEqual(await service.tab_rows_action("reopen", [1, 2, 3, 4], NORMAL_LINE, "firefox-container-1"), { refusal: "reopened 2, 1 already there, line tab left out" });
  assert.deepEqual(fake.log, ["open https://site2.test/ firefox-container-1 false", "close 2", "open https://site4.test/ firefox-container-1 false", "close 4"]);
});

test("tab_rows_action reopens with no note when every tab moves, into the default store too", async () => {
  const fake = fake_tab_actions(new Set([2, 3]));
  const { service } = make({ read_tab: READING_STORES({ 2: "firefox-container-1", 3: "firefox-container-1" }), tab_actions: fake.actions, containers: WORK });
  assert.deepEqual(await service.tab_rows_action("reopen", [2, 3], NORMAL_LINE, "firefox-default"), {});
  assert.deepEqual(fake.log, ["open https://site2.test/ firefox-default false", "close 2", "open https://site3.test/ firefox-default false", "close 3"]);
});

test("tab_rows_action reopens a grouped tab back into its group before the old tab closes", async () => {
  const fake = fake_tab_actions(new Set([2]));
  const read_tab = async (id: number) => (id === 2 ? { ...(await in_store(id, undefined)), groupId: 7 } : undefined);
  const { service } = make({ read_tab, tab_actions: fake.actions, containers: WORK });
  assert.deepEqual(await service.tab_rows_action("reopen", [2], NORMAL_LINE, "firefox-container-1"), {});
  assert.deepEqual(fake.log, ["open https://site2.test/ firefox-container-1 false", "join 100 7", "close 2"]);
});

test("tab_rows_action goes on past a tab that fails to reopen and counts the rest", async () => {
  const log: string[] = [];
  const actions: TabActions = {
    ...NO_ACTIONS,
    open_tab: async (open) => {
      if (open.url.includes("site3")) throw new Error("privileged page");
      log.push(`open ${open.url} ${open.active}`);
      return 100;
    },
    remove: async (ids) => void log.push(`close ${ids.join(",")}`),
  };
  const { service } = make({ read_tab: READING_STORES({ 2: undefined, 3: undefined, 4: undefined }), tab_actions: actions, containers: WORK });
  assert.deepEqual(await service.tab_rows_action("reopen", [2, 3, 4], NORMAL_LINE, "firefox-container-1"), { refusal: "reopened 2, 1 failed" });
  assert.deepEqual(log, ["open https://site2.test/ false", "close 2", "open https://site4.test/ false", "close 4"]);
});

test("tab_rows_action does not reopen a tab that closed before the message arrived", async () => {
  const fake = fake_tab_actions(new Set([2]));
  const { service } = make({ read_tab: READING_STORES({ 2: undefined }), tab_actions: fake.actions, containers: WORK });
  assert.deepEqual(await service.tab_rows_action("reopen", [2, 99], NORMAL_LINE, "firefox-container-1"), {});
  assert.deepEqual(fake.log, ["open https://site2.test/ firefox-container-1 false", "close 2"]);
});

test("tab_rows_action refuses a reopen with an unknown or missing store id, and runs nothing", async () => {
  const fake = fake_tab_actions(new Set([2]));
  const { service } = make({ read_tab: READING_STORES({ 2: undefined }), tab_actions: fake.actions, containers: WORK });
  assert.equal(await service.tab_rows_action("reopen", [2], NORMAL_LINE, "firefox-container-99"), undefined);
  assert.equal(await service.tab_rows_action("reopen", [2], NORMAL_LINE, undefined), undefined);
  assert.equal(await service.tab_rows_action("reopen", [2], NORMAL_LINE, 7), undefined);
  assert.deepEqual(fake.log, []);
});

test("tab_rows_action refuses a reopen from a ticketless sender, with foreign ids, and from a private line", async () => {
  const fake = fake_tab_actions(new Set([2, 4]));
  const stores = { 2: undefined, 4: undefined };
  const read_tab = async (id: number) => (id === 4 ? { ...tab(4, 0, 20, true) } : id in stores ? in_store(id, undefined) : undefined);
  const { service } = make({ read_tab, tab_actions: fake.actions, containers: WORK });
  assert.equal(await service.tab_rows_action("reopen", [2, 4], NORMAL_LINE, "firefox-container-1"), undefined);
  assert.equal(await service.tab_rows_action("reopen", [4], PRIVATE_LINE, "firefox-default"), undefined);
  const { service: ticketless } = make({ openers: [], read_tab, tab_actions: fake.actions, containers: WORK });
  assert.equal(await ticketless.tab_rows_action("reopen", [2], NORMAL_LINE, "firefox-container-1"), undefined);
  assert.equal(await ticketless.tab_rows_action("reopen", [2], undefined, "firefox-container-1"), undefined);
  assert.deepEqual(fake.log, []);
});

test("tab_rows_action names the tabs that were already there when none moved", async () => {
  const fake = fake_tab_actions(new Set([2, 3]));
  const { service } = make({ read_tab: READING_STORES({ 2: "firefox-container-1", 3: "firefox-container-1" }), tab_actions: fake.actions, containers: WORK });
  assert.deepEqual(await service.tab_rows_action("reopen", [2, 3], NORMAL_LINE, "firefox-container-1"), { refusal: "reopened 0, 2 already there" });
  assert.deepEqual(fake.log, []);
});

test("tab_rows_action refuses a reopen when the line loses its ticket during the container lookup", async () => {
  const fake = fake_tab_actions(new Set([2]));
  let close_line = () => {};
  const { service, opened } = make({ read_tab: READING_STORES({ 2: undefined }), tab_actions: fake.actions, containers: WORK, on_containers: () => close_line() });
  close_line = () => opened.delete(NORMAL_LINE.tab_id);
  assert.equal(await service.tab_rows_action("reopen", [2], NORMAL_LINE, "firefox-container-1"), undefined);
  assert.deepEqual(fake.log, []);
});

test("the sessions list goes to a normal line only, and a failed read gives an empty list", async () => {
  const sessions = [{ name: "work", description: "3 tabs, 1d ago" }];
  const { service } = make({ sessions });
  assert.deepEqual(await service.answer("sessions", NORMAL_LINE), { items: sessions });
  assert.deepEqual(await service.answer("sessions", PRIVATE_LINE), { items: [] });
  assert.deepEqual(await make({ sessions, fail: true }).service.answer("sessions", NORMAL_LINE), { items: [] });
  assert.equal(await make({ sessions, openers: [] }).service.answer("sessions", NORMAL_LINE), undefined);
});

test("the registers list follows the privacy of the line, and a failed read gives an empty list", async () => {
  const registers = { normal: [{ name: "a", description: "hello" }], private: [{ name: "b", description: "secret" }] };
  const { service } = make({ registers });
  assert.deepEqual(await service.answer("registers", NORMAL_LINE), { items: registers.normal });
  assert.deepEqual(await service.answer("registers", PRIVATE_LINE), { items: registers.private });
  assert.deepEqual(await make({ registers, fail: true }).service.answer("registers", NORMAL_LINE), { items: [] });
  assert.equal(await make({ registers, openers: [] }).service.answer("registers", NORMAL_LINE), undefined);
});

const TREE: BookmarkNode[] = [
  {
    id: "root",
    title: "",
    children: [
      { id: "toolbar", title: "Bookmarks Toolbar", children: [{ id: "work", title: "Work", children: [{ id: "docs", title: "Docs", children: [{ id: "d1", type: "bookmark", url: "https://d.test/" }] }, { id: "w1", type: "bookmark", url: "https://w.test/", title: "W" }, { id: "sep", type: "separator" }] }] },
      { id: "other", title: "Other Bookmarks", children: [{ id: "o1", type: "bookmark", url: "https://o.test/" }] },
    ],
  },
];

test("folder_nodes lists every folder below the tree root with its path and its own bookmarks only", () => {
  assert.deepEqual(
    folder_nodes(TREE).map((folder) => [folder.id, folder.path, folder.bookmarks.map((node) => node.id)]),
    [
      ["toolbar", "Bookmarks Toolbar", []],
      ["work", "Bookmarks Toolbar / Work", ["w1"]],
      ["docs", "Bookmarks Toolbar / Work / Docs", ["d1"]],
      ["other", "Other Bookmarks", ["o1"]],
    ],
  );
  assert.deepEqual(folder_items(folder_nodes(TREE)).map((item) => [item.name, item.description]).slice(1, 3), [["Bookmarks Toolbar / Work", "1 bookmark"], ["Bookmarks Toolbar / Work / Docs", "1 bookmark"]]);
});

test("the folders kind answers the folder rows for an opener, and nothing for a stranger", async () => {
  const folders = folder_nodes(TREE);
  assert.deepEqual((await make({ folders }).service.answer("folders", NORMAL_LINE))?.items, folder_items(folders));
  assert.equal(await make({ folders, openers: [] }).service.answer("folders", NORMAL_LINE), undefined);
});

test("the marks list reads the page of the line's tab and follows its privacy", async () => {
  const { service } = make({ page: { url: "https://w.test/" } });
  assert.deepEqual(await service.answer("marks", NORMAL_LINE), { items: [{ name: "m", description: "https://w.test/" }] });
  assert.deepEqual(await service.answer("marks", PRIVATE_LINE), { items: [{ name: "p", description: "https://w.test/" }] });
  assert.deepEqual(await service.answer("quickmarks", NORMAL_LINE), { items: [{ name: "g", description: "github.com" }] });
  assert.deepEqual(await service.answer("quickmarks", PRIVATE_LINE), { items: [{ name: "p", description: "private.test" }] });
  assert.deepEqual(await service.answer("saved_quickmarks", NORMAL_LINE), { items: [{ name: "s", description: "saved.test" }] });
  assert.deepEqual(await service.answer("saved_quickmarks", PRIVATE_LINE), { items: [{ name: "p", description: "private.test" }] });
  assert.deepEqual(await make({ fail: true }).service.answer("marks", NORMAL_LINE), { items: [] });
  assert.equal(await make({ openers: [] }).service.answer("quickmarks", NORMAL_LINE), undefined);
});

test("a line that acts in a subframe lists the marks of that frame's page, where its local marks sit", async () => {
  const { service } = make({ page: { url: "https://w.test/" }, frame_url: "https://inner.test/" });
  assert.deepEqual(await service.answer("marks", NORMAL_LINE), { items: [{ name: "m", description: "https://inner.test/" }] });
});

test("bookmark_rows lists each address once with its folders newest copy first, and the folder paths once", () => {
  const folders: FolderNode[] = [
    { id: "a", path: "A", managed: false, bookmarks: [{ url: "https://x.test/", dateAdded: 1 }, { url: "https://y.test/", dateAdded: 5 }] },
    { id: "b", path: "A / B", managed: false, bookmarks: [{ url: "https://x.test/", dateAdded: 9, title: "X" }] },
  ];
  const nodes: BookmarkNode[] = [{ url: "https://x.test/", dateAdded: 9, title: "X" }, { url: "https://y.test/", dateAdded: 5, title: "Y" }, { url: "https://x.test/", dateAdded: 1 }];
  assert.deepEqual(bookmark_rows(nodes, folders), {
    rows: [{ title: "X", url: "https://x.test/", folders: [1, 0] }, { title: "Y", url: "https://y.test/", folders: [0] }],
    folders: ["A", "A / B"],
  });
});

test("the bookmarks kind answers rows with folder indexes", async () => {
  const folders: FolderNode[] = [{ id: "a", path: "A", managed: false, bookmarks: [{ url: "https://x.test/", dateAdded: 1 }] }];
  const { service } = make({ bookmarks: [{ type: "bookmark", url: "https://x.test/", title: "X", dateAdded: 1 }], folders });
  assert.deepEqual((await service.answer("bookmarks", NORMAL_LINE))?.items, { rows: [{ title: "X", url: "https://x.test/", folders: [0] }], folders: ["A"] });
});

test("bookmark_rows orders each row's folders newest copy first and lists a folder once", () => {
  const folders: FolderNode[] = [
    { id: "a", path: "A", managed: false, bookmarks: [{ url: "https://x.test/", dateAdded: 5 }] },
    { id: "b", path: "B", managed: false, bookmarks: [{ url: "https://x.test/", dateAdded: 9 }, { url: "https://x.test/", dateAdded: 1 }] },
    { id: "c", path: "C", managed: false, bookmarks: [{ url: "https://x.test/", dateAdded: 7 }] },
  ];
  const { rows } = bookmark_rows([{ type: "bookmark", url: "https://x.test/", title: "X", dateAdded: 9 }], folders);
  assert.deepEqual(rows, [{ title: "X", url: "https://x.test/", folders: [1, 2, 0] }]);
});

test("the finder list holds quickmarks, bookmarks, history, closed tabs and the tab use times, and a private line gets quickmarks and bookmarks only", async () => {
  const closed = [{ session_id: "s1", title: "Closed", url: "https://closed.test/" }];
  const used_tabs = [
    { id: 1, index: 0, windowId: 10, incognito: false, lastAccessed: 500 },
    { id: 2, index: 0, windowId: 20, incognito: true, lastAccessed: 700 },
  ];
  const { ranked_items } = make({
    tabs: used_tabs,
    closed,
    quickmark_urls: { b: "https://b.test/", a: "https://a.test/" },
    bookmarks: [{ type: "bookmark", title: "Mark", url: "https://mark.test/" }],
    history: [{ title: "Seen", url: "https://seen.test/" }],
  });
  const normal = (await ranked_items("anything")) as AnythingItems;
  assert.deepEqual(normal.quickmarks, [{ key: "a", url: "https://a.test/" }, { key: "b", url: "https://b.test/" }]);
  assert.deepEqual(normal.bookmarks, [{ title: "Mark", url: "https://mark.test/" }]);
  assert.deepEqual(normal.history, [{ title: "Seen", url: "https://seen.test/" }]);
  assert.deepEqual(normal.closed, closed);
  assert.deepEqual(normal.tab_used, { 1: 500 });
  assert.equal(normal.history_max, 10);
  const private_items = (await ranked_items("anything", { ...NORMAL_LINE, incognito: true })) as AnythingItems;
  assert.equal(private_items.quickmarks.length, 2);
  assert.equal(private_items.bookmarks.length, 1);
  assert.deepEqual([private_items.history, private_items.closed], [[], []]);
  assert.deepEqual(private_items.tab_used, { 2: 700 });
});

test("an error in the history_max mapper is not swallowed with the read", async () => {
  const broken = { sources: [], get history_max(): number { throw new Error("mapper bug"); } } as OpenSettings;
  const { service } = make({ open: broken, quickmark_urls: { a: "https://a.test/" } });
  await assert.rejects(service.rank_inputs("anything", NORMAL_LINE), /mapper bug/);
});

const DAY = 24 * 60 * 60 * 1000;
const NOW = 1000 * DAY;

test("the usage boost grows with visits and recency, stays within the cap, and is 0 for an unknown visit", () => {
  assert.equal(usage_boost(0, 0, NOW), 0);
  assert.ok(usage_boost(10, 0, NOW) > usage_boost(2, 0, NOW));
  assert.ok(usage_boost(1, NOW - DAY, NOW) > usage_boost(1, NOW - 30 * DAY, NOW));
  // Two weeks halve the recency part.
  assert.equal(usage_boost(0, NOW - 14 * DAY, NOW), Math.round((MAX_BOOST / 4) * 100) / 100);
  assert.equal(usage_boost(10_000, NOW, NOW), MAX_BOOST);
  // A last visit in the future, from a clock set back, counts as now.
  assert.equal(usage_boost(1, NOW + DAY, NOW), usage_boost(1, NOW, NOW));
});

test("history rows carry their boost, and a row with none sends no field", () => {
  const items = history_items([{ title: "Daily", url: "https://daily.test/", visit_count: 40, last_visit: NOW }, { title: "Once", url: "https://once.test/" }], NOW);
  assert.deepEqual(items, [{ title: "Daily", url: "https://daily.test/", boost: usage_boost(40, NOW, NOW) }, { title: "Once", url: "https://once.test/" }]);
  assert.deepEqual([...usage_by_url(items)], [["https://daily.test/", usage_boost(40, NOW, NOW)]]);
});

test("site rows sum the visits of each web host, keep the newest page's scheme, skip listed home pages, busiest first", () => {
  const nodes = [
    { url: "https://github.com/a", visit_count: 3, last_visit: NOW },
    { url: "http://old.test/x", visit_count: 1, last_visit: NOW - 90 * DAY },
    { url: "https://github.com/b", visit_count: 30, last_visit: NOW - DAY },
    { url: "https://listed.test/page", visit_count: 50, last_visit: NOW },
    { url: "file:///home/notes.txt", visit_count: 50, last_visit: NOW },
  ];
  assert.deepEqual(site_items(nodes, new Set(["https://listed.test/"]), NOW), [
    { url: "https://github.com/", boost: usage_boost(33, NOW, NOW) },
    { url: "http://old.test/", boost: usage_boost(1, NOW - 90 * DAY, NOW) },
  ]);
});

test("the http and https pages of one host give one site row, at the newest page's scheme, and a listed home page at either scheme hides it", () => {
  const nodes = [
    { url: "http://moved.test/old", visit_count: 4, last_visit: NOW - 10 * DAY },
    { url: "https://Moved.test/new", visit_count: 2, last_visit: NOW },
    { url: "http://plain.test/a", visit_count: 1, last_visit: NOW },
    { url: "http://hidden.test/a", visit_count: 1, last_visit: NOW },
  ];
  assert.deepEqual(site_items(nodes, new Set(["https://hidden.test/"]), NOW), [
    { url: "https://moved.test/", boost: usage_boost(6, NOW, NOW) },
    { url: "http://plain.test/", boost: usage_boost(1, NOW, NOW) },
  ]);
});

test("the bookmark list ranks by use on a normal line only, and its reader is told the line's privacy", async () => {
  const { service, view_privacy } = make();
  await service.answer("bookmarks", NORMAL_LINE);
  await service.answer("bookmarks", PRIVATE_LINE);
  assert.deepEqual(view_privacy, [false, true]);
  const history_searches: unknown[] = [];
  (globalThis as { browser?: unknown }).browser = {
    bookmarks: { getTree: async () => [{ children: [{ type: "bookmark", title: "Daily", url: "https://daily.test/" }] }] },
    history: { search: async (query: unknown) => (history_searches.push(query), [{ url: "https://daily.test/", title: "Daily", visitCount: 40, lastVisitTime: Date.now() }]) },
  };
  const { browser_complete_items_deps } = await import("../../src/background/complete_items.ts");
  try {
    // A private read asks no history, so the row has no boost. A normal read goes through the module's history cache, which other tests share, so it is not checked here.
    assert.equal((await browser_complete_items_deps.bookmark_view(true)).rows.rows[0]?.boost, undefined);
    assert.deepEqual(history_searches, []);
  } finally {
    delete (globalThis as { browser?: unknown }).browser;
  }
});

test("a bookmark takes the boost of its address's history, in open, the finder and the bookmark list", async () => {
  const history = [{ title: "Marked page", url: "https://marked.test/", visit_count: 20, last_visit: Date.now() }];
  const boost = usage_boost(20, Date.now(), Date.now());
  const { ranked_items } = make({ bookmarks: MARKS, history });
  const open = (await ranked_items("open")) as { rows: { url: string; boost?: number }[] };
  assert.deepEqual(open.rows.map((row) => [row.url, row.boost]), [["https://marked.test/", boost], ["https://other.test/", undefined]]);
  const finder = (await ranked_items("anything")) as AnythingItems;
  assert.equal(finder.bookmarks.find((row) => row.url === "https://marked.test/")?.boost, boost);
  const view = bookmark_view([{ children: [{ type: "bookmark", title: "Marked", url: "https://marked.test/" }] }], usage_by_url(history_items(history)));
  assert.equal(view.rows.rows[0]?.boost, boost);
});

test("the finder sends each tab its open-tab boost plus its page's use, and a private line gets no site rows", async () => {
  const history = [{ title: "Repo", url: "https://code.test/repo", visit_count: 50, last_visit: Date.now() }];
  const tabs = [
    { id: 1, index: 0, windowId: 10, incognito: false, url: "https://code.test/repo" },
    { id: 2, index: 1, windowId: 10, incognito: false, url: "https://fresh.test/" },
  ];
  const { ranked_items } = make({ tabs, history });
  const normal = (await ranked_items("anything")) as AnythingItems;
  assert.deepEqual(normal.tab_boost, { 1: MAX_BOOST, 2: OPEN_TAB_BOOST });
  assert.deepEqual(normal.sites.map((site) => site.url), ["https://code.test/"]);
  const private_items = (await ranked_items("anything", PRIVATE_LINE)) as AnythingItems;
  assert.deepEqual(private_items.sites, []);
  const private_open = (await ranked_items("open", PRIVATE_LINE)) as { sites: unknown[] };
  assert.deepEqual(private_open.sites, []);
});

test("the chapters kind asks for the tab of the line, and nothing for a stranger", async () => {
  const { service } = make({});
  assert.deepEqual(await service.answer("chapters", NORMAL_LINE), { items: [{ name: "Intro", description: "0:00" }] });
  assert.equal(await make({ openers: [] }).service.answer("chapters", NORMAL_LINE), undefined);
});

test("the quality_levels kind asks for the tab of the line, and nothing for a stranger", async () => {
  const { service } = make({});
  assert.deepEqual(await service.answer("quality_levels", NORMAL_LINE), { items: [{ name: "max", description: "The highest level" }] });
  assert.equal(await make({ openers: [] }).service.answer("quality_levels", NORMAL_LINE), undefined);
});

test("closed_tab_rows never lists a private tab, which getRecentlyClosed returns while its window is open", () => {
  const sessions = [{ tab: { sessionId: "1", title: "Secret", url: "https://secret.example/", incognito: true } }, { tab: { sessionId: "2", title: "Open", url: "https://open.example/" } }];
  assert.deepEqual(closed_tab_rows(sessions).map((row) => row.session_id), ["2"]);
});

test("the bookmark use boost reads the browser's newest rows while no rank Worker answers", async () => {
  const when = Date.now();
  (globalThis as { browser?: unknown }).browser = { history: { search: async () => [{ url: "https://daily.test/", title: "Daily", visitCount: 40, lastVisitTime: when }] } };
  try {
    assert.deepEqual(await bookmark_usage(["https://daily.test/", "https://other.test/"]), usage_by_url(history_items([{ url: "https://daily.test/", title: "Daily", visit_count: 40, last_visit: when }])));
  } finally {
    delete (globalThis as { browser?: unknown }).browser;
  }
});

test("the heading list comes from the browser module for the command line panel and from nothing else", async () => {
  const { service } = make({});
  const panel = { ...NORMAL_LINE, frame_id: -1 };
  assert.deepEqual(await service.answer("headings", panel), { items: [{ level: 1, text: "Title" }] });
  assert.deepEqual(await service.answer("headings", NORMAL_LINE), { items: [] }, "a line in a page reads its own headings");
  assert.equal(await service.answer("headings", { ...panel, tab_id: 9 }), undefined, "a tab that opened no line gets nothing");
});

test("the workspaces list is the line's window's, and a private line gets none", async () => {
  const { service } = make();
  assert.deepEqual(await service.answer("workspaces", NORMAL_LINE), { items: [{ name: "work", description: "number 1" }] });
  assert.deepEqual(await service.answer("workspaces", PRIVATE_LINE), { items: [] });
  assert.deepEqual(await service.answer("here_workspaces", NORMAL_LINE), { items: [{ name: "here", description: "1 tab" }] });
  assert.deepEqual(await service.answer("here_workspaces", PRIVATE_LINE), { items: [] });
  assert.deepEqual(await service.answer("send_workspaces", NORMAL_LINE), { items: [{ name: "mail", description: "number 2" }] });
  assert.deepEqual(await service.answer("send_workspaces", PRIVATE_LINE), { items: [] });
});

test("the number counts the tabs the window shows, and a hidden tab is not listed", () => {
  const hidden = (id: number, index: number, window_id: number, flags: { hidden?: boolean; active?: boolean } = {}): TabLike => ({ ...tab(id, index, window_id, false), ...flags });
  const tabs = [hidden(1, 0, 10), hidden(2, 1, 10, { hidden: true }), hidden(3, 2, 10), hidden(4, 3, 10, { hidden: true, active: true }), hidden(5, 0, 11, { hidden: true }), hidden(6, 1, 11)];
  const listed = listed_tabs(tabs, { window_id: 10, incognito: false });
  assert.deepEqual(listed.map((item) => [item.id, item.number]), [[1, 1], [3, 2], [4, 3], [6, 1]]);
});
