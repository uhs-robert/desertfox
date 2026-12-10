// The tabs, bookmarks, engines and headings the list offers. The background hands out the bookmarks, engines and windows and the host script the headings, once per kind, and the line keeps them, so
// ranking a keystroke never waits. The lists that rank the history come ranked from the background (`ranked_client.ts`). The tabs are not fetched: the live tab model keeps them current. Pure: the page passes in the asking and the redraw.

import type { BookmarkRows, CompleteItemsAnswer, EngineItem, HeadingItem, FolderItem, RegisterItem, SessionItem, TabItem, WindowItem } from "../messages/content.ts";

export type LiveKind = "tabs" | "bookmarks" | "engines" | "windows" | "headings" | "sessions" | "registers" | "folders" | "marks" | "quickmarks" | "saved_quickmarks" | "quality_levels" | "chapters" | "groups" | "workspaces" | "here_workspaces" | "send_workspaces" | "addon_panels";
export type LiveItems = { tabs: TabItem[]; bookmarks: BookmarkRows; engines: EngineItem[]; windows: WindowItem[]; headings: HeadingItem[]; chapters: SessionItem[]; sessions: SessionItem[]; registers: RegisterItem[]; folders: FolderItem[]; marks: RegisterItem[]; quality_levels: RegisterItem[]; quickmarks: RegisterItem[]; saved_quickmarks: RegisterItem[]; groups: SessionItem[]; workspaces: SessionItem[]; here_workspaces: SessionItem[]; send_workspaces: SessionItem[]; addon_panels: SessionItem[] };
// What a kind holds now, with no fetch, or undefined when it has nothing yet. List mode reads the sources of rows already on the list through it.
export type Peek = <Kind extends LiveKind>(kind: Kind) => LiveItems[Kind] | undefined;
export type LiveRead<Kind extends LiveKind> = { loading: true } | { loading: false; items: LiveItems[Kind] };

type FetchedKind = Exclude<LiveKind, "tabs" | "groups">;

export type LiveDeps = {
  ask: (kind: FetchedKind) => Promise<CompleteItemsAnswer | undefined>;
  // The model's tab rows, undefined until its first snapshot. The first call is the page's cue to connect.
  tabs: () => TabItem[] | undefined;
  // The tab rows of every window of the line's privacy, whatever `completion_all_windows` says. Undefined until the first snapshot.
  all_tabs: () => TabItem[] | undefined;
  // The named groups of the line's window, from the tab model. Undefined until the first snapshot.
  groups: () => SessionItem[] | undefined;
  // A fetch landed and the list can rank it.
  on_ready: () => void;
};

const empty_items = (kind: FetchedKind): CompleteItemsAnswer["items"] => (kind === "bookmarks" ? { rows: [], folders: [] } : []);

export function create_live_source(deps: LiveDeps) {
  const cache: { [Kind in FetchedKind]?: LiveItems[Kind] } = {};
  // Each kind has one fetch in flight at most, so kinds read in one pass do not drop each other. A reply lands only while its own request is the one recorded.
  let latest = 0;
  const pending = new Map<FetchedKind, number>();

  const land = (kind: FetchedKind, request: number, items: CompleteItemsAnswer["items"]) => {
    if (pending.get(kind) !== request) return;
    pending.delete(kind);
    (cache as Record<FetchedKind, unknown>)[kind] = items;
    deps.on_ready();
  };

  const start = (kind: FetchedKind) => {
    const request = ++latest;
    pending.set(kind, request);
    // The background answers nothing for a line it did not open, and a failed call looks the same. Either way the line has no candidates.
    return deps.ask(kind).then(
      (answer) => land(kind, request, answer?.items ?? empty_items(kind)),
      () => land(kind, request, empty_items(kind)),
    );
  };

  return {
    read: <Kind extends LiveKind>(kind: Kind): LiveRead<Kind> => {
      if (kind === "tabs") {
        const tabs = deps.tabs();
        return (tabs ? { loading: false, items: tabs } : { loading: true }) as LiveRead<Kind>;
      }
      if (kind === "groups") {
        const groups = deps.groups();
        return (groups ? { loading: false, items: groups } : { loading: true }) as LiveRead<Kind>;
      }
      const items = cache[kind as FetchedKind] as LiveItems[Kind] | undefined;
      if (items) return { loading: false, items };
      if (!pending.has(kind as FetchedKind)) void start(kind as FetchedKind);
      return { loading: true };
    },
    // What a fetched kind holds now, with no fetch: list mode reads the sources of rows already on the list.
    peek: <Kind extends FetchedKind>(kind: Kind): LiveItems[Kind] | undefined => cache[kind] as LiveItems[Kind] | undefined,
    // Reads these kinds again after a verb changed them. The rows stay as they are until the new ones land, and a kind never read is left alone.
    // The promise settles when every re-read has landed or failed.
    refresh: async (kinds: readonly LiveKind[]): Promise<void> => {
      await Promise.all(kinds.filter((kind) => kind in cache && kind !== "tabs" && kind !== "groups").map((kind) => start(kind as FetchedKind)));
    },
    // The finder lists every window. `tabs` is not fetched, so this is not a kind.
    read_all_tabs: (): TabItem[] | undefined => deps.all_tabs(),
    // The line closed: a reply still on its way lands nowhere.
    close: () => {
      pending.clear();
    },
  };
}

export type LiveSource = ReturnType<typeof create_live_source>;
