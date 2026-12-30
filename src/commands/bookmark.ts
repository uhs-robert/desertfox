import { RuntimeRefusal } from "../shared/command.ts";
import type { CommandContext, ParamDef } from "../shared/command.ts";
import { browser_complete_items_deps } from "../background/complete_items.ts";
import type { BookmarkView, FolderNode } from "../background/complete_items.ts";
import { show_toast_on_tab } from "../background/browser_deps.ts";
import type { BookmarkItem, ToastKind } from "../shared/messages/index.ts";
import { in_folder, pick_filter_folder, pick_folder, rows_in_folder } from "../shared/folder_pick.ts";
import { is_web_address } from "../shared/copy/link_list.ts";
import { define } from "../shared/registry/builtin.ts";
import { refused_as } from "../shared/swallow.ts";
import { is_openable, open_in, open_many, pick_entry, WHERE_PARAM, WHERE_SHORT } from "./open_target.ts";
import type { OpenOptions, Where } from "./open_target.ts";

export type BookmarkDeps = {
  // The title of the tab when it shows this url.
  tab_title_for_url: (tab_id: number | undefined, url: string) => Promise<string | undefined>;
  // `parent_id` is a folder id. Without it Firefox files the bookmark in its default folder.
  create: (bookmark: { url: string; title: string; parent_id?: string }) => Promise<void>;
  // Newest first, the same list the completion shows.
  // One read of the tree, so the rows and the folder ids a command filters by cannot disagree.
  // The rows rank by use only outside a private window, as the list of the same line does.
  bookmarks: (ctx: CommandContext) => Promise<BookmarkView>;
  open: (ctx: CommandContext, url: string, where: Where) => Promise<void>;
  // The nodes Firefox finds for `url`. It ignores case and a trailing slash, so the handler checks the address again.
  nodes_for_url: (url: string) => Promise<{ id: string; parentId?: string | undefined; url?: string | undefined; type?: string | undefined; unmodifiable?: string | undefined }[]>;
  tab_url: (tab_id: number | undefined) => Promise<string | undefined>;
  // The node with this id, or undefined when Firefox has none.
  node_of_id: (id: string) => Promise<{ url?: string | undefined; type?: string | undefined } | undefined>;
  remove: (id: string) => Promise<void>;
  update: (id: string, changes: { title?: string; url?: string }) => Promise<void>;
  move: (id: string, parent_id: string) => Promise<void>;
  folders: () => Promise<FolderNode[]>;
  open_many: (ctx: CommandContext, urls: readonly string[], where: Exclude<Where, "here">, report: (failed: number) => Promise<void>, options: OpenOptions) => Promise<void>;
  toast: (ctx: CommandContext, kind: ToastKind, message: string) => Promise<void>;
};

const ID_PARAM = { name: "id", type: "string", optional: true, pattern: "^[A-Za-z0-9_-]{12}$", description: "Act on this bookmark id and every copy of its address." } as const satisfies ParamDef;

export const pick_bookmark = (bookmarks: readonly BookmarkItem[], text: string): BookmarkItem => pick_entry(bookmarks, text, "bookmark");

export { pick_folder };

export function make_bookmark_handlers(deps: BookmarkDeps) {
  const bookmarks_at = async (url: string | undefined) => {
    const nodes = url === undefined ? [] : await deps.nodes_for_url(url);
    return nodes.filter((node) => node.url === url && (node.type === undefined || node.type === "bookmark"));
  };

  // The rows a command picks from and, with a `folder` text, the folder it names. An unknown or tied folder is refused here. Rows keep to that folder and its subfolders.
  async function scoped_view(ctx: CommandContext, folder_text: string) {
    const view = await deps.bookmarks(ctx);
    const folder = folder_text.trim() === "" ? undefined : pick_filter_folder(view.folders, folder_text);
    return { view, folder, rows: folder ? rows_in_folder(view.rows, folder.path) : view.rows.rows };
  }

  // The unmanaged bookmarks a command acts on. An empty `bookmark` means the current page. Completion lists one row per address, so a picked row stands for every bookmark with that address.
  // With a `folder`, only the copies filed in it or below it count, so a bookmark kept in two folders loses just the copy there.
  // An `id` wins over `bookmark`: it names one node, and its address stands for every copy. An omitted optional string arrives as "", so a blank `id` counts as omitted.
  async function editable_bookmarks(ctx: CommandContext, bookmark: string, verb: string, folder_text = "", id = ""): Promise<{ id: string }[]> {
    const by_id = id.trim() !== "";
    const needs_view = folder_text.trim() !== "" || (!by_id && bookmark.trim() !== "");
    const { view, folder, rows } = needs_view ? await scoped_view(ctx, folder_text) : { view: undefined, folder: undefined, rows: [] };
    const url = by_id ? await url_of_id(id) : bookmark.trim() === "" ? await deps.tab_url(ctx.tab_id) : pick_bookmark(rows, bookmark).url;
    const copies = await bookmarks_at(url);
    const inside = folder && view ? new Set(view.folders.filter((candidate) => in_folder(candidate.path, folder.path)).map((candidate) => candidate.id)) : undefined;
    const found = inside ? copies.filter((node) => node.parentId !== undefined && inside.has(node.parentId)) : copies;
    return unmanaged_of(found, verb, folder ? `No bookmark for this page in ${folder.path}` : "No bookmark for this page");
  }

  async function url_of_id(id: string): Promise<string> {
    const node = await deps.node_of_id(id);
    if (node?.url === undefined || (node.type !== undefined && node.type !== "bookmark")) throw new RuntimeRefusal("No bookmark with that id");
    return node.url;
  }

  function unmanaged_of<T extends { id: string; unmodifiable?: string | undefined }>(found: T[], verb: string, none_text: string): T[] {
    if (found.length === 0) throw new RuntimeRefusal(none_text);
    // A managed bookmark rejects a change, so it is left out before the first one runs.
    const matches = found.filter((node) => node.unmodifiable === undefined);
    if (matches.length === 0) throw new RuntimeRefusal(`This page's bookmarks are managed and cannot be ${verb}`);
    return matches;
  }

  // A managed folder rejects a new or moved bookmark, so it is refused before anything runs. Opening it is fine.
  async function writable_folder(text: string): Promise<FolderNode> {
    const folder = pick_folder(await deps.folders(), text);
    if (folder.managed) throw new RuntimeRefusal(`${folder.path} is managed and cannot be changed`);
    return folder;
  }

  const count_of = (count: number) => `${count} ${count === 1 ? "bookmark" : "bookmarks"}`;

  return {
    add: async (ctx: CommandContext, args: { url: string; folder: string }) => {
      const filed = args.folder.trim() !== "";
      if ((await bookmarks_at(args.url)).length > 0) throw new RuntimeRefusal(filed ? "Already bookmarked, use bm to move" : "Already bookmarked");
      const parent = filed ? { parent_id: (await writable_folder(args.folder)).id } : {};
      const title = (await deps.tab_title_for_url(ctx.tab_id, args.url)) || args.url;
      await deps.create({ url: args.url, title, ...parent });
    },
    // The selected tabs, filed in `folder` or with an empty one in the default folder. A tab that is not a web page or already has a bookmark is skipped and counted.
    add_many: async (ctx: CommandContext, tabs: readonly { url: string; title: string }[], folder_text = "") => {
      const folder = folder_text.trim() === "" ? undefined : await writable_folder(folder_text);
      let added = 0;
      for (const tab of tabs) {
        if (!is_web_address(tab.url) || (await bookmarks_at(tab.url)).length > 0) continue;
        await deps.create({ url: tab.url, title: tab.title || tab.url, ...(folder && { parent_id: folder.id }) });
        added++;
      }
      const skipped = tabs.length - added;
      if (added === 0) throw new RuntimeRefusal(`Nothing to bookmark, ${skipped} skipped`);
      await deps.toast(ctx, "success", `Bookmarked ${added}${folder ? ` in ${folder.path}` : ""}${skipped > 0 ? `, skipped ${skipped}` : ""}`);
    },
    // The unmanaged bookmarks of each address, once, read from the address the selection holds. A page with none, with only managed ones or that is no web page is skipped and counted once. A search Firefox refuses (a file: page) counts as none, so no page stops the others.
    remove_many: async (ctx: CommandContext, tabs: readonly { id: number; url: string }[]) => {
      const addresses = [...new Set(tabs.map((tab) => tab.url))];
      let removed = 0;
      const refusals: string[] = [];
      for (const url of addresses) {
        try {
          const copies = is_web_address(url) ? await refused_as(bookmarks_at(url), []) : [];
          const matches = unmanaged_of(copies, "removed", "No bookmark for this page");
          for (const { id } of matches) await deps.remove(id);
          removed += matches.length;
        } catch (error) {
          if (!(error instanceof RuntimeRefusal)) throw error;
          refusals.push(error.message);
        }
      }
      if (removed === 0) throw new RuntimeRefusal(addresses.length === 1 ? refusals[0]! : `Nothing to remove, ${refusals.length} skipped`);
      await deps.toast(ctx, "success", `Removed ${count_of(removed)}${refusals.length > 0 ? `, skipped ${refusals.length}` : ""}`);
    },
    move: async (ctx: CommandContext, args: { folder: string; bookmark: string; id?: string }) => {
      const folder = await writable_folder(args.folder);
      const matches = await editable_bookmarks(ctx, args.bookmark, "moved", "", args.id);
      for (const { id } of matches) await deps.move(id, folder.id);
      await deps.toast(ctx, "success", `Moved ${count_of(matches.length)} to ${folder.path}`);
    },
    open_folder: async (ctx: CommandContext, args: { folder: string; where: Exclude<Where, "here"> }) => {
      const folder = pick_folder(await deps.folders(), args.folder);
      const total = folder.bookmarks.length;
      // A smart-bookmark query (`place:`), a bookmarklet or a browser page is skipped and counted, rather than stopping the rest of the folder.
      const openable = folder.bookmarks.flatMap((node) => (node.url && is_openable(node.url) ? [node.url] : []));
      if (openable.length === 0) throw new RuntimeRefusal(`No bookmarks to open in ${folder.path}`);
      const urls = openable;
      // The browser may still refuse an address the filter let through. open_many counts those and calls back before it moves the focus, so one toast carries every count.
      const report = async (failed: number) => {
        if (failed === urls.length) throw new RuntimeRefusal(`None of the bookmarks in ${folder.path} could be opened`);
        const skipped = total - openable.length + failed;
        if (skipped > 0) await deps.toast(ctx, "warning", `Opened ${urls.length - failed} of ${total} bookmarks: ${skipped} cannot be opened`);
      };
      // Only the tab that gets the focus loads, so a big folder costs no memory or network until its tabs are used.
      await deps.open_many(ctx, urls, args.where, report, { unloaded: true });
    },
    open: async (ctx: CommandContext, args: { bookmark: string; folder: string; where: Where }) => {
      const picked = pick_bookmark((await scoped_view(ctx, args.folder)).rows, args.bookmark);
      await deps.open(ctx, picked.url, args.where);
    },
    remove: async (ctx: CommandContext, args: { bookmark: string; folder: string; id?: string }) => {
      const matches = await editable_bookmarks(ctx, args.bookmark, "removed", args.folder, args.id);
      for (const { id } of matches) await deps.remove(id);
      await deps.toast(ctx, "success", `Removed ${count_of(matches.length)}`);
    },
    rename: async (ctx: CommandContext, args: { bookmark: string; title: string; id?: string }) => {
      const matches = await editable_bookmarks(ctx, args.bookmark, "renamed", "", args.id);
      for (const { id } of matches) await deps.update(id, { title: args.title });
      await deps.toast(ctx, "success", `Renamed ${count_of(matches.length)}`);
    },
    edit_url: async (ctx: CommandContext, args: { bookmark: string; url: string; id?: string }) => {
      const matches = await editable_bookmarks(ctx, args.bookmark, "changed", "", args.id);
      // Moving a bookmark onto an address that has one would make the duplicate that add refuses. The same address is a no-op, not a clash.
      const taken = (await bookmarks_at(args.url)).some((node) => !matches.some((match) => match.id === node.id));
      if (taken) throw new RuntimeRefusal("Already bookmarked");
      for (const { id } of matches) await deps.update(id, { url: args.url });
      await deps.toast(ctx, "success", `Changed the address of ${count_of(matches.length)}`);
    },
  };
}

export const browser_bookmark_deps: BookmarkDeps = {
  tab_title_for_url: async (tab_id, url) => {
    if (tab_id === undefined) return undefined;
    const tab = await browser.tabs.get(tab_id);
    return tab.url === url ? tab.title : undefined;
  },
  create: async ({ url, title, parent_id }) => void (await browser.bookmarks.create({ url, title, ...(parent_id === undefined ? {} : { parentId: parent_id }) })),
  bookmarks: async (ctx) => browser_complete_items_deps.bookmark_view(ctx.tab_id !== undefined && (await browser.tabs.get(ctx.tab_id)).incognito),
  open: (ctx, url, where) => open_in(ctx, url, where),
  nodes_for_url: (url) => browser.bookmarks.search({ url }),
  tab_url: async (tab_id) => (tab_id === undefined ? undefined : (await browser.tabs.get(tab_id)).url),
  node_of_id: (id) => refused_as(browser.bookmarks.get(id).then((nodes) => nodes[0]), undefined),
  remove: (id) => browser.bookmarks.remove(id),
  update: async (id, changes) => void (await browser.bookmarks.update(id, changes)),
  move: async (id, parent_id) => void (await browser.bookmarks.move(id, { parentId: parent_id })),
  folders: browser_complete_items_deps.folders,
  open_many,
  toast: (ctx, kind, message) => show_toast_on_tab(ctx, "bookmark", message, kind),
};

const handlers = make_bookmark_handlers(browser_bookmark_deps);
export const add_many_bookmarks = handlers.add_many;
export const remove_many_bookmarks = handlers.remove_many;

define("bookmark.add", {
  label: "Add bookmark",
  intent: "Bookmark a page. The url defaults to the current page, titled with the page title. Without a folder Firefox files it in its default folder. A page that already has a bookmark refuses with a folder too, so move it with bookmark.move.",
  params: [
    { name: "url", type: "string", main: true, format: "url", default: { from: "current_url" } },
    { name: "folder", type: "string", optional: true, values: { from: "folders" }, description: "File the bookmark in this folder." },
  ],
  bridge: false,
  runs_in: "background",
  run: (ctx, args) => handlers.add(ctx, args),
});

define("bookmark.open", {
  name: "bookmark",
  label: "Open bookmark",
  intent: "Open a bookmark chosen by title or address. With a folder, choose among the bookmarks filed in it or in its subfolders. The folder matches as bookmark.add does.",
  params: [
    { name: "bookmark", type: "string", rest: true, main: true, values: { from: "bookmarks" } },
    { name: "folder", type: "string", optional: true, values: { from: "folders" }, description: "Only bookmarks in this folder or its subfolders." },
    WHERE_PARAM,
  ],
  bridge: false,
  runs_in: "background",
  run: (ctx, args) => handlers.open(ctx, args),
});

define("bookmark.remove", {
  label: "Remove bookmark",
  intent: "Remove the current page's bookmarks. With an argument, remove the bookmark chosen by title or address. With a folder, remove only the copies filed in it or in its subfolders.",
  params: [
    { name: "bookmark", type: "string", rest: true, main: true, optional: true, values: { from: "bookmarks" } },
    { name: "folder", type: "string", optional: true, values: { from: "folders" }, description: "Only copies in this folder or its subfolders." },
    ID_PARAM,
  ],
  bridge: false,
  runs_in: "background",
  modes: ["normal", "list_bookmark"],
  run: (ctx, args) => handlers.remove(ctx, args),
});

define("bookmark.rename", {
  label: "Rename bookmark",
  intent: "Rename the current page's bookmarks. With a bookmark, rename the one chosen by title or address.",
  params: [
    { name: "title", type: "string", rest: true, main: true },
    { name: "bookmark", type: "string", optional: true, values: { from: "bookmarks" }, description: "Rename this bookmark, not the current page's." },
    ID_PARAM,
  ],
  bridge: false,
  runs_in: "background",
  modes: ["normal", "list_bookmark"],
  run: (ctx, args) => handlers.rename(ctx, args),
});

define("bookmark.edit_url", {
  label: "Edit bookmark address",
  intent: "Change the address of the current page's bookmarks. With a bookmark, change the one chosen by title or address.",
  params: [
    { name: "url", type: "string", main: true, format: "url" },
    { name: "bookmark", type: "string", optional: true, values: { from: "bookmarks" }, description: "Change this bookmark, not the current page's." },
    ID_PARAM,
  ],
  bridge: false,
  runs_in: "background",
  modes: ["normal", "list_bookmark"],
  run: (ctx, args) => handlers.edit_url(ctx, args),
});

define("bookmark.move", {
  label: "Move bookmark to folder",
  intent: "Move the current page's bookmarks into a folder. With a bookmark, move the one chosen by title or address. Every bookmark with that address moves.",
  params: [
    { name: "folder", type: "string", rest: true, main: true, values: { from: "folders" } },
    { name: "bookmark", type: "string", optional: true, values: { from: "bookmarks" }, description: "Move this bookmark, not the current page's." },
    ID_PARAM,
  ],
  bridge: false,
  runs_in: "background",
  modes: ["normal", "list_bookmark"],
  run: (ctx, args) => handlers.move(ctx, args),
});

// `here` is left out, since a folder is many pages. There is no default: no one value fits, and the shared -t -b -w letters stay.
const OPEN_FOLDER_WHERE_PARAM = {
  name: "where",
  type: "enum",
  values: ["tab", "background", "window"],
  short: WHERE_SHORT,
  value_labels: { tab: "in new tabs", background: "in background tabs", window: "in new window" },
  description: { tab: "Open in new tabs, the first one active.", background: "Open all in background tabs.", window: "Open all in a new window." },
} as const satisfies ParamDef;

define("bookmark.open_folder", {
  label: "Open bookmark folder",
  intent: `Open the bookmarks of a folder, not those of its subfolders. Tabs open unloaded and load when you select them. The first tab of a new tab or window loads at once, and so does an address that Firefox cannot open unloaded.`,
  params: [
    { name: "folder", type: "string", rest: true, main: true, values: { from: "folders" } },
    OPEN_FOLDER_WHERE_PARAM,
  ],
  bridge: false,
  runs_in: "background",
  run: (ctx, args) => handlers.open_folder(ctx, args),
});
