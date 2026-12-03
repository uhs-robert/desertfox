// The many-tab paths `tab.act` reaches: bookmarking a range, moving a range to another window and copying a range.
import assert from "node:assert/strict";
import { test } from "node:test";
import { make_bookmark_handlers } from "../../src/commands/bookmark.ts";
import type { BookmarkDeps } from "../../src/commands/bookmark.ts";
import { make_copy_tabs_handler } from "../../src/commands/copy_tabs.ts";
import type { CopyTabsDeps } from "../../src/commands/copy_tabs.ts";
import { copy_selected_tabs } from "../../src/commands/tab_act.ts";
import { browser_window_deps } from "../../src/commands/window.ts";
import { read_tabs } from "../../src/background/complete_items.ts";
import type { RegisterStore } from "../../src/background/register_store.ts";
import type { CommandContext } from "../../src/shared/command.ts";
import { RuntimeRefusal } from "../../src/shared/command.ts";
import "../../src/background/command_modules.ts";
import type { TextOrigin } from "../../src/background/text_origin.ts";

const ctx = { tab_id: 1, window_id: 5 } as CommandContext;

function bookmark_fake(already: string[] = []) {
  const urls = [...already];
  const toasts: string[] = [];
  const deps = {
    nodes_for_url: async (url: string) => urls.filter((one) => one === url).map((one, at) => ({ id: `${at}`, url: one, type: "bookmark" })),
    create: async (bookmark: { url: string; parent_id?: string }) => void urls.push(bookmark.parent_id === undefined ? bookmark.url : `${bookmark.url} in ${bookmark.parent_id}`),
    folders: async () => [
      { id: "f-dev", path: "Bookmarks Toolbar/Dev", managed: false, bookmarks: [] },
      { id: "f-corp", path: "Bookmarks Toolbar/Corp", managed: true, bookmarks: [] },
    ],
    toast: async (_ctx: CommandContext, _kind: string, message: string) => void toasts.push(message),
  } as unknown as BookmarkDeps;
  return { add_many: make_bookmark_handlers(deps).add_many, urls, toasts };
}

test("bookmarking a range skips pages that are not web pages, already have a bookmark, or repeat an address of the range", async () => {
  const { add_many, urls, toasts } = bookmark_fake(["https://old.test/"]);
  const tabs = [
    { url: "https://a.test/", title: "A" },
    { url: "about:blank", title: "" },
    { url: "https://old.test/", title: "Old" },
    { url: "https://a.test/", title: "A again" },
    { url: "https://b.test/", title: "" },
  ];
  await add_many(ctx, tabs);
  assert.deepEqual(urls, ["https://old.test/", "https://a.test/", "https://b.test/"]);
  assert.deepEqual(toasts, ["Bookmarked 2, skipped 3"]);
});

test("bookmarking a range into a folder files each new page there and names it, and a managed folder refuses before any bookmark", async () => {
  const { add_many, urls, toasts } = bookmark_fake(["https://old.test/"]);
  const tabs = [{ url: "https://a.test/", title: "A" }, { url: "https://old.test/", title: "Old" }];
  await add_many(ctx, tabs, "Bookmarks Toolbar/Dev");
  await assert.rejects(add_many(ctx, [{ url: "https://c.test/", title: "C" }], "Bookmarks Toolbar/Corp"), (error) => error instanceof RuntimeRefusal && error.message === "Bookmarks Toolbar/Corp is managed and cannot be changed");
  assert.deepEqual(urls, ["https://old.test/", "https://a.test/ in f-dev"]);
  assert.deepEqual(toasts, ["Bookmarked 1 in Bookmarks Toolbar/Dev, skipped 1"]);
});

test("bookmarking a range with nothing new refuses and names the skipped count", async () => {
  const { add_many, toasts } = bookmark_fake(["https://old.test/"]);
  await assert.rejects(add_many(ctx, [{ url: "about:blank", title: "" }, { url: "https://old.test/", title: "Old" }]), (error) => error instanceof RuntimeRefusal && error.message === "Nothing to bookmark, 2 skipped");
  assert.deepEqual(toasts, []);
});

// `bookmarks` maps an address to its nodes. A search for an address in `refused_urls` rejects, as Firefox does for a file: page.
function unbookmark_fake(bookmarks: Record<string, { id: string; unmodifiable?: string }[]>, refused_urls: string[] = []) {
  const removed: string[] = [];
  const toasts: string[] = [];
  const searched: string[] = [];
  const deps = {
    nodes_for_url: async (url: string) => {
      searched.push(url);
      if (refused_urls.includes(url)) throw new Error("Type error for parameter query");
      return (bookmarks[url] ?? []).map((node) => ({ ...node, url, type: "bookmark" }));
    },
    remove: async (id: string) => void removed.push(id),
    toast: async (_ctx: CommandContext, _kind: string, message: string) => void toasts.push(message),
  } as unknown as BookmarkDeps;
  return { remove_many: make_bookmark_handlers(deps).remove_many, removed, toasts, searched };
}
const tabs_of = (...ids: number[]) => ids.map((id) => ({ id, url: `https://t${id}.test/` }));

test("removing the bookmarks of a range removes every copy of each page, skips a page with none and a managed one, and counts both", async () => {
  const { remove_many, removed, toasts } = unbookmark_fake({ "https://t1.test/": [{ id: "a" }, { id: "b" }], "https://t3.test/": [{ id: "m", unmodifiable: "managed" }] });
  await remove_many(ctx, tabs_of(1, 2, 3, 4));
  assert.deepEqual(removed, ["a", "b"]);
  assert.deepEqual(toasts, ["Removed 2 bookmarks, skipped 3"]);
});

test("removing the bookmarks of tabs that show one address removes them once, and a managed copy beside an own one is not counted", async () => {
  const { remove_many, removed, toasts } = unbookmark_fake({ "https://t1.test/": [{ id: "a" }, { id: "m", unmodifiable: "managed" }] });
  await remove_many(ctx, [{ id: 1, url: "https://t1.test/" }, { id: 2, url: "https://t1.test/" }]);
  assert.deepEqual(removed, ["a"]);
  assert.deepEqual(toasts, ["Removed 1 bookmark"]);
});

test("a browser page is skipped before any search, and a search Firefox refuses counts as no bookmark, so every other page still loses its bookmarks", async () => {
  const { remove_many, removed, toasts, searched } = unbookmark_fake({ "https://t1.test/": [{ id: "a" }], "https://t3.test/": [{ id: "c" }] }, ["https://t2.test/"]);
  const tabs = [...tabs_of(1, 2, 3), { id: 4, url: "about:preferences" }, { id: 5, url: "about:home" }];
  await remove_many(ctx, tabs);
  assert.deepEqual(removed, ["a", "c"]);
  assert.deepEqual(toasts, ["Removed 2 bookmarks, skipped 3"]);
  assert.ok(!searched.some((url) => url.startsWith("about:")), "no search for a browser page");
});

test("a tab that navigated keeps the bookmarks of its new page: the address read with the selection is the one removed", async () => {
  const { remove_many, removed } = unbookmark_fake({ "https://old.test/": [{ id: "old" }], "https://new.test/": [{ id: "new" }] });
  await remove_many(ctx, [{ id: 1, url: "https://old.test/" }]);
  assert.deepEqual(removed, ["old"]);
});

test("removing the bookmarks of a range with none refuses: a single page says why, many pages count the skips", async () => {
  const none = unbookmark_fake({});
  await assert.rejects(none.remove_many(ctx, tabs_of(1)), (error) => error instanceof RuntimeRefusal && error.message === "No bookmark for this page");
  await assert.rejects(none.remove_many(ctx, tabs_of(1, 2)), (error) => error instanceof RuntimeRefusal && error.message === "Nothing to remove, 2 skipped");
  const browser_page = unbookmark_fake({});
  await assert.rejects(browser_page.remove_many(ctx, [{ id: 1, url: "about:home" }]), (error) => error instanceof RuntimeRefusal && error.message === "No bookmark for this page");
  const managed = unbookmark_fake({ "https://t1.test/": [{ id: "m", unmodifiable: "managed" }] });
  await assert.rejects(managed.remove_many(ctx, tabs_of(1)), (error) => error instanceof RuntimeRefusal && /managed/.test(error.message));
  assert.deepEqual([none.removed, none.toasts, managed.removed], [[], [], []]);
});

test("moving a range to a window puts its pinned tabs after the pinned tabs there and the rest at the end, then shows the first tab", async () => {
  const pinned = new Set([1, 3]);
  const log: string[] = [];
  const saved = (globalThis as { browser?: unknown }).browser;
  (globalThis as { browser?: unknown }).browser = {
    tabs: {
      get: async (id: number) => ({ id, pinned: pinned.has(id) }),
      query: async (query: { windowId: number; pinned: boolean }) => (query.windowId === 9 && query.pinned ? [{ id: 20 }, { id: 21 }] : []),
      move: async (ids: number[], where: { windowId: number; index: number }) => void log.push(`move ${ids.join(",")} to ${where.windowId} at ${where.index}`),
      update: async (id: number, changes: { active: boolean }) => void log.push(`update ${id} ${JSON.stringify(changes)}`),
    },
    windows: { update: async (id: number, changes: { focused: boolean }) => void log.push(`window ${id} ${JSON.stringify(changes)}`) },
  };
  try {
    await browser_window_deps.move_tabs_to_window([1, 2, 3, 4], 9);
    await browser_window_deps.move_tabs_to_window([6], 9);
  } finally {
    (globalThis as { browser?: unknown }).browser = saved;
  }
  assert.deepEqual(log, [
    "move 1,3 to 9 at 2",
    "move 2,4 to 9 at -1",
    'window 9 {"focused":true}',
    'update 1 {"active":true}',
    "move 6 to 9 at -1",
    'window 9 {"focused":true}',
    'update 6 {"active":true}',
  ]);
});

function copy_fake() {
  const written: string[] = [];
  const yanked: string[] = [];
  const raw = [
    { id: 1, windowId: 5, index: 0, incognito: false, url: "https://a.test/?utm_source=x", title: "A" },
    { id: 2, windowId: 5, index: 1, incognito: false, url: "about:blank", title: "" },
    { id: 3, windowId: 5, index: 2, incognito: false, url: "https://b.test/", title: "B" },
    { id: 4, windowId: 5, index: 3, incognito: true, url: "https://private.test/", title: "P" },
  ] as browser.tabs.Tab[];
  const deps: CopyTabsDeps = {
    tabs: (_ctx, all_windows, incognito) => read_tabs(async () => raw, { window_id: 5, incognito }, all_windows),
    is_private: async () => false,
    strip_patterns: async () => () => ["utm_source"],
    write_clipboard: async (text) => void written.push(text),
    store: { yank: async (register: string, _text: string, { is_private, from_addon }: TextOrigin) => void yanked.push(`${register === "" ? "unnamed" : register} ${is_private} ${from_addon}`) } as unknown as RegisterStore,
    toast: async () => {},
  };
  return { deps, raw, written, yanked };
}

test("copying a range writes the same text as copy.tabs over the same tabs, into the unnamed register, and leaves out tabs of the other privacy", async () => {
  const { deps, raw, written, yanked } = copy_fake();
  await make_copy_tabs_handler(deps)(ctx, { scope: "window", format: "markdown" });
  await copy_selected_tabs(deps, async (id) => raw.find((tab) => tab.id === id)!)(ctx, [1, 2, 3, 4], "markdown");
  assert.equal(written.length, 2);
  assert.equal(written[1], written[0]);
  const text = written[1]!;
  assert.ok(text.includes("b.test") && !text.includes("private.test") && !text.includes("utm_source"), text);
  assert.deepEqual(yanked, ["unnamed false false", "unnamed false false"]);
});
