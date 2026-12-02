// The tabs, bookmarks, engines and windows the command line page lists for `tab`, `bookmark`, `search` and `tab.attach`. That page cannot read them itself: only the
// background knows which tab asked, so only it can keep private tabs out of a normal line and refuse a page that never opened a line.
// The pure row readers are in `shared/completion/tab_rows.ts`.

import type { SearchEngine } from "../shared/config.ts";
import type { PageInfo } from "../shared/engines/index.ts";
import type { BookmarkRows, ClosedTabRow, CompleteItemsAnswer, EngineItem, FolderItem, HeadingItem, RegisterItem, SessionItem, TabContainer, TabRowsAction, TabRowsActionAnswer, WindowItem } from "../shared/messages/content.ts";
import { PANEL_FRAME_ID } from "./cmdline_panel.ts";
import { available_engine_names } from "./availability.ts";
import { FOLDER_PATH_SEPARATOR } from "../shared/folder_pick.ts";
import { DEFAULT_COOKIE_STORE_ID } from "../shared/container_store.ts";
import type { BeforeClose } from "./last_tab.ts";
import { close_tabs, reopen_tabs_in_container, set_muted, set_pinned } from "./tab_actions.ts";
import type { TabActionDeps } from "./tab_actions.ts";
import { describe_result, set_unloaded } from "./tab_discard.ts";
import type { DiscardDeps } from "./tab_discard.ts";
import { history_row } from "./history_cache.ts";
import { with_usage, usage_by_url, history_items } from "./completion_rank.ts";
import { bookmark_items, closed_tab_rows, flatten_bookmarks, is_bookmark_node, listed_tabs, one_line } from "../shared/completion/tab_rows.ts";
import type { BookmarkNode, ContainerMarks, LineScope, ListedTab, TabLike } from "../shared/completion/tab_rows.ts";
import type { HistoryNode, OpenSettings, RankInputs, Usage } from "./completion_rank.ts";
import type { RankSource } from "../shared/rank_port.ts";
import { rank_usage_for } from "./rank_service.ts";
import { browser_register_store } from "./register_store.ts";
import { browser_session_storage, make_session_store } from "./session_store.ts";
import { refused_as, warn_and_go } from "../shared/swallow.ts";

export type WindowLike = {
  id?: number | undefined;
  // Only `normal` windows hold movable tabs. Popup, panel and app windows are skipped.
  type?: string | undefined;
  incognito: boolean;
  tabs?: { active?: boolean | undefined; title?: string | undefined; url?: string | undefined; lastAccessed?: number | undefined }[] | undefined;
};

// A window the line can offer. The page gets `WindowItem` only.
export type NumberedWindow = WindowItem & { id: number; incognito: boolean; last_used: number };

// Every normal window with its place in `windows.getAll` (popups still count a place, so numbers stay stable), whatever its privacy: a typed number for a window the list hides still has to be found, to be refused by name.
export function numbered_windows(windows: readonly WindowLike[]): NumberedWindow[] {
  return windows.flatMap((window, place) => {
    if (window.id === undefined || window.type !== "normal") return [];
    const active = window.tabs?.find((tab) => tab.active);
    return [{ id: window.id, incognito: window.incognito, number: place + 1, title: one_line(active?.title || active?.url || ""), last_used: active?.lastAccessed ?? 0 }];
  });
}

// The windows of the line's own privacy, without the line's own window.
export const listed_windows = (windows: readonly WindowLike[], scope: LineScope): NumberedWindow[] =>
  numbered_windows(windows).filter((window) => window.incognito === scope.incognito && window.id !== scope.window_id);

// A folder of the tree with its path from the root, and the bookmarks directly inside it (no subfolders). The titles are display text Firefox localizes, so two folders can share a path.
export type FolderNode = { id: string; path: string; managed: boolean; bookmarks: BookmarkNode[] };

// Every folder below the tree's own root, in tree order. The root has no title and holds the four toolbar, menu, other and mobile folders, which are folders too.
export function folder_nodes(roots: readonly BookmarkNode[]): FolderNode[] {
  const folders: FolderNode[] = [];
  const walk = (nodes: readonly BookmarkNode[], parent_path: string) => {
    for (const node of nodes) {
      if (!node.children || node.id === undefined) continue;
      const title = one_line(node.title ?? "");
      const path = parent_path === "" ? title : `${parent_path}${FOLDER_PATH_SEPARATOR}${title}`;
      folders.push({ id: node.id, path, managed: node.unmodifiable !== undefined, bookmarks: node.children.filter(is_bookmark_node) });
      walk(node.children, path);
    }
  };
  for (const root of roots) walk(root.children ?? [], "");
  return folders;
}

export const folder_items = (folders: readonly FolderNode[]): FolderItem[] =>
  folders.map((folder) => ({ name: folder.path, description: `${folder.bookmarks.length} ${folder.bookmarks.length === 1 ? "bookmark" : "bookmarks"}` }));

// The `bookmark` list: `bookmark_items` rows, each with the folders that hold a copy of its address, newest copy first. Every folder is listed, so a row's index is its place in `folders`.
export function bookmark_rows(nodes: readonly BookmarkNode[], folders: readonly FolderNode[], usage: Usage = new Map()): BookmarkRows {
  const copies = new Map<string, { added: number; folder: number }[]>();
  folders.forEach((folder, index) => {
    for (const node of folder.bookmarks) copies.set(node.url as string, [...(copies.get(node.url as string) ?? []), { added: node.dateAdded ?? 0, folder: index }]);
  });
  const rows = with_usage(bookmark_items(nodes), usage).map((item) => ({
    ...item,
    folders: [...new Set((copies.get(item.url) ?? []).sort((a, b) => b.added - a.added).map((copy) => copy.folder))],
  }));
  return { rows, folders: folders.map((folder) => folder.path) };
}

// What a `bookmark` command and the list both read from one `getTree`: the rows with their folder indexes, and the folder nodes (ids included) those indexes point into.
export type BookmarkView = { rows: BookmarkRows; folders: FolderNode[] };

export function bookmark_view(roots: readonly BookmarkNode[], usage: Usage = new Map()): BookmarkView {
  const folders = folder_nodes(roots);
  return { rows: bookmark_rows(flatten_bookmarks(roots), folders, usage), folders };
}

// Each tab of the privacy asked for, with the time it was last active.
export const tab_use_times = (tabs: readonly TabLike[], incognito: boolean): Record<number, number> =>
  Object.fromEntries(tabs.filter((tab) => tab.id !== undefined && tab.incognito === incognito).map((tab) => [tab.id as number, tab.lastAccessed ?? 0]));

// Every engine in config order. The flag says whether the page can fill it, so the list can mark the rest. The page URL is read here and goes no further.
export function engine_items(engines: Record<string, SearchEngine>, page: PageInfo | undefined): EngineItem[] {
  const available = new Set(available_engine_names(engines, page));
  return Object.entries(engines).map(([name, engine]) => ({ name, label: engine.label, available: available.has(name), ...(engine.keyword === undefined ? {} : { keyword: engine.keyword }) }));
}

export type TabQuery = (window_id: number | undefined) => Promise<TabLike[]>;

export const read_tabs = async (query: TabQuery, scope: LineScope, all_windows: boolean, containers?: ContainerMarks, previous_tab_id?: number): Promise<ListedTab[]> =>
  listed_tabs(await query(all_windows ? undefined : scope.window_id), scope, containers, previous_tab_id);

type IdentityLike = { cookieStoreId: string; name: string; colorCode: string; iconUrl: string };
type IdentityQuery = () => Promise<readonly IdentityLike[] | false>;

export type ContainerIdentity = TabContainer & { name: string };

// With containers off the query rejects or answers false, and no tab gets a mark. The default container never appears in the answer.
export async function read_container_identities(query: IdentityQuery): Promise<ReadonlyMap<string, ContainerIdentity>> {
  const identities = await refused_as(Promise.resolve().then(query), false as const);
  return new Map(Array.isArray(identities) ? identities.map((identity) => [identity.cookieStoreId, { name: identity.name, color: identity.colorCode, icon: identity.iconUrl }]) : []);
}

// The marks without the name, which the line's rows do not show.
export async function read_containers(query: IdentityQuery): Promise<ContainerMarks> {
  return new Map([...(await read_container_identities(query))].map(([id, { color, icon }]) => [id, { color, icon }]));
}

const FALLBACK_HISTORY_ROWS = 1000;

// Before the rank Worker's history fill ends, the newest 1,000 come from the browser, so a line never waits. `startTime: 0` reaches all history, since the default is the last day.
export const fallback_history = async (): Promise<HistoryNode[]> => (await browser.history.search({ text: "", startTime: 0, maxResults: FALLBACK_HISTORY_ROWS })).flatMap((visit) => history_row(visit) ?? []);

// The boost of each address, asked of the Worker so the 20000 rows stay there. Before its fill ends the newest 1000 rows give it.
export async function bookmark_usage(urls: readonly string[]): Promise<Usage> {
  const boosts = await rank_usage_for(urls);
  return boosts ? new Map(boosts) : usage_by_url(history_items(await fallback_history()));
}

export const browser_complete_items_deps = {
  query_tabs: ((window_id) => browser.tabs.query(window_id === undefined ? {} : { windowId: window_id })) as TabQuery,
  query_windows: (async () => browser.windows.getAll({ populate: true })) as () => Promise<WindowLike[]>,
  all_bookmarks: async (): Promise<BookmarkNode[]> => flatten_bookmarks(await browser.bookmarks.getTree()),
  folders: async (): Promise<FolderNode[]> => folder_nodes(await browser.bookmarks.getTree()),
  // A private line reads no history, so its rows rank by text alone. The `bookmark` command passes the privacy of its tab, so its Enter ranks as the list does.
  bookmark_view: async (is_private: boolean): Promise<BookmarkView> => {
    const roots = await browser.bookmarks.getTree();
    const usage = is_private ? new Map() : await refused_as(bookmark_usage(bookmark_items(flatten_bookmarks(roots)).map((item) => item.url)), new Map());
    return bookmark_view(roots, usage);
  },
  containers: (): Promise<ContainerMarks> => read_containers(() => browser.contextualIdentities.query({})),
  sessions: (): Promise<SessionItem[]> => make_session_store(browser_session_storage).items(),
  registers: (is_private: boolean): Promise<RegisterItem[]> => browser_register_store.items(is_private),
  closed_tabs: async (): Promise<ClosedTabRow[]> => closed_tab_rows(await browser.sessions.getRecentlyClosed()),
};

export type CompleteItemsDeps = typeof browser_complete_items_deps & {
  // Whether the frame of the tab redeemed a ticket, and the tab has not closed or navigated since.
  is_opener: (tab_id: number, frame_id: number) => Promise<boolean>;
  // The tab the line's window was on before its current one.
  previous_tab: (window_id: number) => Promise<number | undefined>;
  search_engines: () => Promise<Record<string, SearchEngine>>;
  // The headings of the line's tab read by the browser module, for a line over a locked page. Undefined when the module cannot read them.
  locked_headings: (tab_id: number) => Promise<HeadingItem[] | undefined>;
  // The chapters of the video in the line's tab, in play order, as name rows with the start time in the description. Empty when the page has none or does not answer.
  chapters: (tab_id: number) => Promise<SessionItem[]>;
  // The page of the line's tab, undefined when it has none.
  page_of: (tab_id: number) => Promise<PageInfo | undefined>;
  // The address of the subframe the line acts in, or undefined when the line acts in the top frame. A subframe's local marks sit under its own address.
  line_frame_url: (tab_id: number) => Promise<string | undefined>;
  // The marks of the page at `url` then the global ones, and the quickmarks, as list rows: the key and the text the which-key rows show.
  marks: (url: string | undefined, is_private: boolean) => Promise<RegisterItem[]>;
  quickmarks: (is_private: boolean) => Promise<RegisterItem[]>;
  // The levels the site player of the line's tab offers now, behind the fixed words.
  quality_levels: (tab_id: number) => Promise<RegisterItem[]>;
  // Only the quickmarks this window may delete.
  saved_quickmarks: (is_private: boolean) => Promise<RegisterItem[]>;
  // Every workspace by number, as name rows. A row another window shows is muted.
  workspaces: (window_id: number) => Promise<SessionItem[]>;
  // Only the workspaces this window holds.
  here_workspaces: (window_id: number) => Promise<SessionItem[]>;
  // Where tabs can be sent: the window's rows without the shown workspace, then those other windows hide, then the muted rows they show.
  send_workspaces: (window_id: number) => Promise<SessionItem[]>;
  // The quickmarks this window opens, key to full address.
  quickmark_table: (is_private: boolean) => Promise<Record<string, string>>;
  open_settings: () => Promise<OpenSettings>;
  history_list_max: () => Promise<number>;
  read_tab: (tab_id: number) => Promise<TabLike | undefined>;
  discard: DiscardDeps;
  tab_actions: Pick<TabActionDeps, "set_muted" | "set_pinned" | "remove" | "open_tab" | "join_group">;
  before_close: BeforeClose;
};

const TAB_ROWS_ACTIONS: readonly string[] = ["close", "unload", "load", "mute", "unmute", "pin", "unpin", "reopen"] satisfies TabRowsAction[];
const is_tab_rows_action = (action: unknown): action is TabRowsAction => typeof action === "string" && TAB_ROWS_ACTIONS.includes(action);
// A bound on one message, far above any real tab count.
const MAX_ACTION_TABS = 5000;

export type Asker = LineScope & { tab_id: number; frame_id: number };

export function create_complete_items(deps: CompleteItemsDeps) {
  // What `rank_service.ts` sends the rank Worker for a line's list, all but the history. Each source that fails leaves the others.
  // A private line gets quickmarks and bookmarks only: the closed tabs and sessions are hidden there as in `session`.
  const rank_inputs = async (source: RankSource, asker: Asker): Promise<RankInputs> => {
    const { incognito } = asker;
    if (source === "history") return { source, incognito, max: await refused_as(deps.history_list_max(), 0) };
    if (source === "open") {
      const { sources, history_max } = await refused_as(deps.open_settings(), { sources: [], history_max: 0 } as OpenSettings);
      return { source, incognito, sources, history_max, bookmarks: sources.includes("bookmarks") ? bookmark_items(await refused_as(deps.all_bookmarks(), [])) : [] };
    }
    const [quickmarks, bookmarks, closed, tabs, history_max] = await Promise.all([
      refused_as(deps.quickmark_table(incognito), {} as Record<string, string>),
      refused_as(deps.all_bookmarks(), []).then(bookmark_items),
      incognito ? [] : refused_as(deps.closed_tabs(), [] as ClosedTabRow[]),
      refused_as(deps.query_tabs(undefined), [] as TabLike[]),
      refused_as(deps.open_settings(), undefined).then((settings) => (settings ? settings.history_max : 0)),
    ]);
    const own = tabs.filter((tab) => tab.id !== undefined && tab.incognito === incognito);
    return { source, incognito, quickmarks, bookmarks, closed, tabs: own.map((tab) => ({ id: tab.id as number, url: tab.url ?? "" })), tab_used: tab_use_times(tabs, incognito), history_max };
  };

  const fetch_items = async (kind: "bookmarks" | "engines" | "windows" | "sessions" | "registers" | "folders" | "marks" | "quickmarks" | "saved_quickmarks" | "quality_levels" | "headings" | "chapters" | "workspaces" | "here_workspaces" | "send_workspaces", asker: Asker): Promise<CompleteItemsAnswer["items"]> => {
    // The set is read once per line. The line is modal over one tab, so the page cannot change under it.
    if (kind === "engines") return engine_items(await deps.search_engines(), await deps.page_of(asker.tab_id));
    // A private line lists no sessions, as the commands refuse there.
    if (kind === "sessions") return asker.incognito ? [] : deps.sessions();
    if (kind === "registers") return deps.registers(asker.incognito);
    if (kind === "marks") return deps.marks((await deps.line_frame_url(asker.tab_id)) ?? (await deps.page_of(asker.tab_id))?.url, asker.incognito);
    if (kind === "quality_levels") return deps.quality_levels(asker.tab_id);
    // Only the line over a locked page asks the background. A line in a page reads its own headings.
    if (kind === "headings") return asker.frame_id === PANEL_FRAME_ID ? ((await deps.locked_headings(asker.tab_id)) ?? []) : [];
    if (kind === "chapters") return deps.chapters(asker.tab_id);
    if (kind === "quickmarks") return deps.quickmarks(asker.incognito);
    if (kind === "workspaces") return asker.incognito ? [] : deps.workspaces(asker.window_id);
    if (kind === "here_workspaces") return asker.incognito ? [] : deps.here_workspaces(asker.window_id);
    if (kind === "send_workspaces") return asker.incognito ? [] : deps.send_workspaces(asker.window_id);
    if (kind === "saved_quickmarks") return deps.saved_quickmarks(asker.incognito);
    if (kind === "folders") return folder_items(await deps.folders());
    if (kind === "windows") return listed_windows(await deps.query_windows(), asker).map(({ number, title }) => ({ number, title }));
    return (await deps.bookmark_view(asker.incognito)).rows;
  };

  // Each window closes on its own, so one whose workspace does not switch keeps its tabs and the rest close.
  const close_by_window = async (found: readonly { id: number; tab: TabLike | undefined }[]): Promise<TabRowsActionAnswer> => {
    const by_window = new Map<number, number[]>();
    for (const { id, tab } of found) if (tab?.windowId !== undefined) by_window.set(tab.windowId, [...(by_window.get(tab.windowId) ?? []), id]);
    const close_in = async (window_id: number, ids: number[]): Promise<boolean> => {
      await deps.before_close(window_id, ids, (_outcome, fresh_ids) => close_tabs(deps.tab_actions, fresh_ids));
      return true;
    };
    const closes = await Promise.all([...by_window].map(([window_id, ids]) => close_in(window_id, ids).catch(warn_and_go("complete_items.close", false))));
    const failed = closes.filter((closed) => !closed).length;
    return failed === 0 ? {} : { refusal: `Tabs of ${failed} ${failed === 1 ? "window" : "windows"} stayed open, showing another workspace failed` };
  };

  return {
    rank_inputs,
    // Runs a row key on the tab ids the page captured at the key press. Undefined for a sender that is not an opener, for a bad argument and when
    // any id names a tab of the other privacy: nothing runs then. An id with no tab is skipped, also one that closes while the action runs.
    // `reopen` also needs `cookie_store_id`, a container the browser lists or the default store. A private line, a tab id of the other privacy and an unknown store give nothing.
    // It leaves out the line's own tab, because closing it ends the line, and tabs already in the container. The answer names what moved and what was skipped when some tabs stayed.
    tab_rows_action: async (action: unknown, tab_ids: unknown, asker: Asker | undefined, cookie_store_id?: unknown): Promise<TabRowsActionAnswer | undefined> => {
      if (!is_tab_rows_action(action) || !Array.isArray(tab_ids) || tab_ids.length > MAX_ACTION_TABS || !tab_ids.every(Number.isInteger) || !asker || !(await deps.is_opener(asker.tab_id, asker.frame_id))) return undefined;
      const unique_ids = [...new Set(tab_ids as number[])];
      const found = await Promise.all(unique_ids.map(async (id) => ({ id, tab: await deps.read_tab(id) })));
      // The reads take time: the line may have lost its ticket meanwhile.
      if (found.some(({ tab }) => tab && tab.incognito !== asker.incognito) || !(await deps.is_opener(asker.tab_id, asker.frame_id))) return undefined;
      const ids = found.filter(({ tab }) => tab).map(({ id }) => id);
      if (action === "reopen") {
        if (asker.incognito || typeof cookie_store_id !== "string" || !(cookie_store_id === DEFAULT_COOKIE_STORE_ID || (await deps.containers()).has(cookie_store_id))) return undefined;
        if (!(await deps.is_opener(asker.tab_id, asker.frame_id))) return undefined;
        const movable = found.flatMap(({ id, tab }) =>
          tab && id !== asker.tab_id && tab.windowId !== undefined ? [{ id, window_id: tab.windowId, index: tab.index, pinned: tab.pinned === true, url: tab.url, cookie_store_id: tab.cookieStoreId, group_id: tab.groupId ?? -1 }] : [],
        );
        const { reopened, group_lost } = await reopen_tabs_in_container(deps.tab_actions, movable, cookie_store_id);
        const left_out = ids.includes(asker.tab_id) ? 1 : 0;
        const already_there = movable.filter((tab) => tab.cookie_store_id === cookie_store_id).length;
        const failed = ids.length - reopened.length - left_out - already_there;
        const skipped = [already_there > 0 ? `${already_there} already there` : "", left_out > 0 ? "line tab left out" : "", failed > 0 ? `${failed} failed` : "", group_lost.length > 0 ? `${group_lost.length} lost their group` : ""].filter(Boolean);
        return skipped.length === 0 ? {} : { refusal: [`reopened ${reopened.length}`, ...skipped].join(", ") };
      }
      try {
        if (action === "close") return await close_by_window(found);
        if (action === "mute" || action === "unmute") await set_muted(deps.tab_actions, ids, action === "mute");
        else if (action === "pin" || action === "unpin") await set_pinned(deps.tab_actions, ids, action === "pin");
        else {
          const result = await set_unloaded(deps.discard, ids, action === "unload");
          return result.skipped.length > 0 ? { refusal: describe_result(action === "unload" ? "unloaded" : "loaded", result) } : {};
        }
      } catch {
        return { refusal: "a tab changed before the action ran" };
      }
      return {};
    },
    // Undefined for a sender that is not a tab, for a tab that opened no line and for a tab that closed or navigated
    // while the lookup ran. A failed browser call gives an empty list.
    answer: async (kind: unknown, asker: Asker | undefined): Promise<CompleteItemsAnswer | undefined> => {
      if ((kind !== "bookmarks" && kind !== "engines" && kind !== "windows" && kind !== "sessions" && kind !== "registers" && kind !== "folders" && kind !== "marks" && kind !== "quickmarks" && kind !== "saved_quickmarks" && kind !== "quality_levels" && kind !== "headings" && kind !== "chapters" && kind !== "workspaces" && kind !== "here_workspaces" && kind !== "send_workspaces") || !asker || !(await deps.is_opener(asker.tab_id, asker.frame_id))) return undefined;
      const items = await fetch_items(kind, asker).catch(warn_and_go("complete_items.fetch", kind === "bookmarks" ? { rows: [], folders: [] } : []));
      return (await deps.is_opener(asker.tab_id, asker.frame_id)) ? { items } : undefined;
    },
  };
}
