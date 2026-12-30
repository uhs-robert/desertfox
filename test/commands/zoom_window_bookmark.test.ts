import assert from "node:assert/strict";
import { test } from "node:test";
import { apply_count } from "../../src/background/count.ts";
import type { FolderNode } from "../../src/background/complete_items.ts";
import { make_bookmark_handlers, pick_bookmark, pick_folder } from "../../src/commands/bookmark.ts";
import { pick_filter_folder } from "../../src/shared/folder_pick.ts";
import { open_in, open_many } from "../../src/commands/open_target.ts";
import { make_browser_handlers } from "../../src/commands/browser.ts";
import { NEEDS_MODULE } from "../../src/background/browser_module_call.ts";
import type { CallResult } from "../../src/background/browser_module_call.ts";
import { clamp_zoom, make_zoom_handlers, zoom_after_steps, PDF_LARGE_STEPS, PDF_NEEDS_MODULE, PDF_NO_LEVEL, pdf_zoom_by } from "../../src/commands/zoom.ts";
import type { PdfZoom } from "../../src/commands/zoom.ts";
import { MAX_ZOOM_TIMES, ZOOM_NOT_PDF, ZOOM_NOT_SELECTED } from "../../src/shared/browser_module_protocol.ts";
import { parse_command_line } from "../../src/shared/registry/command_line.ts";
import { check_args } from "../../src/shared/registry/check_args.ts";
import { registry } from "../../src/shared/registry/builtin.ts";
import { make_window_handlers } from "../../src/commands/window.ts";
import type { WindowLike } from "../../src/background/complete_items.ts";
import type { CommandContext } from "../../src/shared/command.ts";

const ctx: CommandContext = { tab_id: 7, window_id: 2, frame_id: 0, mode: "normal" };

test("clamp_zoom limits to Firefox bounds and rounds", () => {
  assert.equal(clamp_zoom(0.1), 0.3);
  assert.equal(clamp_zoom(9), 5);
  assert.equal(clamp_zoom(1.1 + 0.1), 1.2);
});

// A web page takes the level that setZoom gives it. The PDF viewer takes none and reads 1.
// A web page has a content script unless `no_content_script` says otherwise.
function zoom_world({ level = 1, pdf = false, no_content_script = false, answer = { ok: false, error: ZOOM_NOT_PDF } as CallResult } = {}) {
  const set: number[] = [];
  const asked: PdfZoom[] = [];
  const handlers = make_zoom_handlers({
    get_zoom: async () => level,
    set_zoom: async (_id, wanted) => {
      set.push(wanted);
      if (!pdf) level = wanted;
    },
    may_be_pdf: async () => pdf || no_content_script,
    zoom_pdf: async (_id, zoom) => {
      asked.push(zoom);
      return answer;
    },
  });
  return { handlers, set, asked };
}

test("zoom.by adds to the current zoom and clamps, and a page that moved asks the module nothing", async () => {
  const { handlers, set, asked } = zoom_world({ level: 4.9 });
  await handlers.by(ctx, { delta: 0.5 });
  await handlers.set(ctx, { level: 0.1 });
  assert.deepEqual(set, [5, 0.3]);
  assert.deepEqual(asked, []);
});

const NO_VERDICTS: CallResult[] = [{ ok: false, error: NEEDS_MODULE }, { ok: false, error: NEEDS_MODULE, unanswered: true }, { ok: false, error: "the kind is not on the allow list" }];

test("a step past the cap asks the module nothing, on a web page and on a page with no content script", async () => {
  for (const no_content_script of [false, true]) {
    for (const [level, delta] of [[5, 0.1], [0.3, -0.1]] as const) {
      const { handlers, asked } = zoom_world({ level, no_content_script });
      for (let step = 0; step < 50; step++) await handlers.by(ctx, { delta });
      await handlers.set(ctx, { level });
      assert.deepEqual(asked, []);
    }
  }
});

test("a reset at 100% asks the module only on a page with no content script, and stays silent whatever it answers", async () => {
  for (const answer of [{ ok: false, error: ZOOM_NOT_PDF } as CallResult, ...NO_VERDICTS]) {
    const web = zoom_world({ answer });
    await web.handlers.set(ctx, { level: 1 });
    assert.deepEqual(web.asked, []);
    const locked = zoom_world({ answer, no_content_script: true });
    await locked.handlers.set(ctx, { level: 1 });
    assert.equal(locked.asked.length, 1);
  }
});

test("two zoom keys that overlap on a web page refuse nothing, though the first reads back the level it started from", async () => {
  for (const first of [(handlers: ReturnType<typeof make_zoom_handlers>) => handlers.set(ctx, { level: 3 }), (handlers: ReturnType<typeof make_zoom_handlers>) => handlers.by(ctx, { delta: 0.1 })]) {
    const { handlers, set, asked } = zoom_world({ answer: { ok: false, error: NEEDS_MODULE } });
    await Promise.all([first(handlers), handlers.set(ctx, { level: 1 })]);
    assert.equal(set.length, 2);
    assert.deepEqual(asked, []);
  }
});

test("on the PDF viewer the zoom keys become steps: one for 0.1, PDF_LARGE_STEPS for 0.5, and a reset for level 1", async () => {
  assert.equal(PDF_LARGE_STEPS, 3);
  const { handlers, asked } = zoom_world({ pdf: true, answer: { ok: true } });
  for (const delta of [0.1, -0.1, 0.5, -0.5]) await handlers.by(ctx, { delta });
  await handlers.set(ctx, { level: 1 });
  assert.deepEqual(asked, [{ step: "in", times: 1 }, { step: "out", times: 1 }, { step: "in", times: 3 }, { step: "out", times: 3 }, { step: "reset", times: 1 }]);
});

test("any delta stays within the times the protocol takes, and a delta of 0 is no step", () => {
  assert.equal(pdf_zoom_by(0), undefined);
  assert.deepEqual(pdf_zoom_by(0.01), { step: "in", times: 1 });
  assert.deepEqual(pdf_zoom_by(-100), { step: "out", times: MAX_ZOOM_TIMES });
  assert.deepEqual(pdf_zoom_by(Infinity), { step: "in", times: MAX_ZOOM_TIMES });
});

test("on the PDF viewer a level is refused and the module is not asked", async () => {
  const { handlers, asked } = zoom_world({ pdf: true, answer: { ok: true } });
  for (const level of [3, 0.3, 1.5]) await assert.rejects(handlers.set(ctx, { level }), { name: "RuntimeRefusal", message: PDF_NO_LEVEL });
  assert.deepEqual(asked, []);
});

test("on the PDF viewer with no module, an old one or no answer, a zoom that stayed is refused", async () => {
  for (const answer of NO_VERDICTS) {
    const { handlers, asked } = zoom_world({ pdf: true, answer });
    await assert.rejects(handlers.by(ctx, { delta: 0.1 }), { name: "RuntimeRefusal", message: PDF_NEEDS_MODULE });
    assert.equal(asked.length, 1, "the request is not sent again");
  }
});

test("a PDF tab that is no longer selected is refused, a reset too", async () => {
  const { handlers } = zoom_world({ pdf: true, answer: { ok: false, error: ZOOM_NOT_SELECTED } });
  await assert.rejects(handlers.by(ctx, { delta: 0.1 }), { message: ZOOM_NOT_SELECTED });
  await assert.rejects(handlers.set(ctx, { level: 1 }), { message: ZOOM_NOT_SELECTED });
});

test("window.new turns an empty url into a blank window", async () => {
  const opened: unknown[] = [];
  const handlers = make_window_handlers({
    create: async (open) => void opened.push(open),
    close: async () => {},
    move_hidden_workspaces_out: async () => {},
    restore_last_closed_window: async () => false,
    record_batch: (_ids, close) => close(),
    windows: async () => [],
    recent_window_ids: async () => [],
    move_tabs_to_window: async () => {},
  });
  await handlers.create({ url: "", private: true });
  await handlers.create({ url: "https://a.test/", private: false });
  assert.deepEqual(opened, [
    { url: undefined, private_window: true },
    { url: "https://a.test/", private_window: false },
  ]);
  await assert.rejects(handlers.undo_close(), /no closed window/);
});

test("browser.close_all closes every window", async () => {
  const closed: number[] = [];
  const handlers = make_browser_handlers({
    window_ids: async () => [1, 2, 3],
    close_window: async (id) => void closed.push(id),
    focus_window: async () => {},
    activate_tab: async () => {},
    focus_page_content: async () => {},
  });
  await handlers.close_all();
  assert.deepEqual(closed, [1, 2, 3]);
});

test("browser.focus_page focuses window, tab, then page content", async () => {
  const log: string[] = [];
  const handlers = make_browser_handlers({
    window_ids: async () => [],
    close_window: async () => {},
    focus_window: async (id) => void log.push(`window ${id}`),
    activate_tab: async (id) => void log.push(`tab ${id}`),
    focus_page_content: async (id) => void log.push(`content ${id}`),
  });
  await handlers.focus_page(ctx);
  assert.deepEqual(log, ["window 2", "tab 7", "content 7"]);
});

const UNUSED_REMOVE = {
  nodes_for_url: async () => [],
  tab_url: async () => undefined,
  node_of_id: async () => undefined,
  remove: async () => {},
  update: async () => {},
  move: async () => {},
  folders: async () => [],
  open_many: async () => {},
  toast: async () => {},
};

test("bookmark.add uses the tab title only when the tab shows that url", async () => {
  const created: unknown[] = [];
  const handlers = make_bookmark_handlers({
    tab_title_for_url: async (_id, url) => (url === "https://a.test/" ? "A" : undefined),
    create: async (bookmark) => void created.push(bookmark),
    bookmarks: async () => ({ rows: { rows: [], folders: [] }, folders: [] }),
    open: async () => {},
    ...UNUSED_REMOVE,
  });
  await handlers.add(ctx, { url: "https://a.test/", folder: "" });
  await handlers.add(ctx, { url: "https://b.test/", folder: "" });
  assert.deepEqual(created, [
    { url: "https://a.test/", title: "A" },
    { url: "https://b.test/", title: "https://b.test/" },
  ]);
});

const BOOKMARKS = [
  { title: "Rust book", url: "https://doc.rust-lang.org/book/" },
  { title: "Rust reference", url: "https://doc.rust-lang.org/reference/" },
  { title: "Arch wiki", url: "https://wiki.archlinux.org/" },
];

test("pick_bookmark takes an exact address first, then the best match", () => {
  assert.equal(pick_bookmark(BOOKMARKS, "https://doc.rust-lang.org/reference/").title, "Rust reference");
  assert.equal(pick_bookmark(BOOKMARKS, "arch").title, "Arch wiki");
  assert.equal(pick_bookmark(BOOKMARKS, "rust book").title, "Rust book");
});

test("pick_bookmark refuses an equal tie naming both, and says when nothing matches", () => {
  const twins = [{ title: "Docs", url: "https://a.test/" }, { title: "Docs", url: "https://b.test/" }];
  assert.throws(() => pick_bookmark(twins, "docs"), /"Docs" \(https:\/\/a.test\/\) and "Docs" \(https:\/\/b.test\/\) equally/);
  assert.throws(() => pick_bookmark(BOOKMARKS, "zzzz"), /no bookmark matches "zzzz"/);
});

test("bookmark.open opens the picked address where the flag says, and opens nothing on a refusal", async () => {
  const opened: string[] = [];
  const handlers = make_bookmark_handlers({
    tab_title_for_url: async () => undefined,
    create: async () => {},
    bookmarks: async () => ({ rows: BOOKMARK_ROWS, folders: FOLDERS }),
    open: async (_ctx, url, where) => void opened.push(`${where} ${url}`),
    ...UNUSED_REMOVE,
  });
  await handlers.open(ctx, { bookmark: "arch", folder: "", where: "tab" });
  await assert.rejects(handlers.open(ctx, { bookmark: "zzzz", folder: "", where: "tab" }));
  assert.deepEqual(opened, ["tab https://wiki.archlinux.org/"]);
});

const FOLDERS: FolderNode[] = [
  { id: "f1", path: "Bookmarks Toolbar", managed: false, bookmarks: [] },
  { id: "f2", path: "Bookmarks Toolbar / Work", managed: false, bookmarks: [{ url: "https://w1.test/" }, { url: "place:sort=8" }, { url: "javascript:void(0)" }, { url: "https://w2.test/" }] },
  { id: "f3", path: "Other Bookmarks / Work", managed: false, bookmarks: [] },
  { id: "f4", path: "Managed", managed: true, bookmarks: [{ url: "https://m.test/" }, { url: "about:config" }, { url: "about:blank" }] },
];

// Rust reference is filed twice, newest in "Other Bookmarks / Work", so it has two folders. Arch wiki sits in the toolbar folder, which holds Work as a subfolder.
const BOOKMARK_ROWS = {
  rows: [
    { ...BOOKMARKS[0]!, folders: [1], id: "rustbook0001" },
    { ...BOOKMARKS[1]!, folders: [2, 1], id: "rustref00001" },
    { ...BOOKMARKS[2]!, folders: [0], id: "archwiki0001" },
  ],
  folders: FOLDERS.map((folder) => folder.path),
};

type FakeNode = { id: string; parentId?: string; url?: string; type?: string; unmodifiable?: string };

function remove_fixture(nodes: FakeNode[], tab_url: string | null = "https://a.test/", by_id: Record<string, { url?: string; type?: string }> = {}) {
  const log: string[] = [];
  const asked: string[] = [];
  const handlers = make_bookmark_handlers({
    tab_title_for_url: async () => undefined,
    create: async () => {},
    open: async () => {},
    bookmarks: async () => ({ rows: BOOKMARK_ROWS, folders: FOLDERS }),
    tab_url: async () => tab_url ?? undefined,
    node_of_id: async (id) => by_id[id],
    nodes_for_url: async (url) => (asked.push(url), nodes.map((node) => ({ url, ...node }))),
    remove: async (id) => void log.push(`remove ${id}`),
    update: async (id, changes) => void log.push(`update ${id} ${JSON.stringify(changes)}`),
    move: async (id, parent_id) => void log.push(`move ${id} ${parent_id}`),
    folders: async () => FOLDERS,
    open_many: async (_ctx, urls, where, report) => {
      await report(0);
      log.push(`open ${where} ${urls.join(" ")}`);
    },
    toast: async (_ctx, kind, message) => void log.push(`${kind} ${message}`),
  });
  return { handlers, log, asked };
}

test("bookmark.remove with no argument removes every bookmark for the current page", async () => {
  const one = remove_fixture([{ id: "a", type: "bookmark" }]);
  await one.handlers.remove(ctx, { bookmark: "", folder: "" });
  assert.deepEqual([one.asked, one.log], [["https://a.test/"], ["remove a", "success Removed 1 bookmark"]]);
  const two = remove_fixture([{ id: "a", type: "bookmark" }, { id: "b", type: "bookmark" }]);
  await two.handlers.remove(ctx, { bookmark: "", folder: "" });
  assert.deepEqual(two.log, ["remove a", "remove b", "success Removed 2 bookmarks"]);
});

test("bookmark.remove refuses when the page has no bookmark, and when the tab has no address", async () => {
  const none = remove_fixture([]);
  await assert.rejects(none.handlers.remove(ctx, { bookmark: "", folder: "" }), /No bookmark for this page/);
  const no_url = remove_fixture([{ id: "a", type: "bookmark" }], null);
  await assert.rejects(no_url.handlers.remove(ctx, { bookmark: "", folder: "" }), /No bookmark for this page/);
  assert.deepEqual([none.log, no_url.log], [[], []]);
});

test("bookmark.remove with an argument removes the bookmarks at the picked address, and refuses no match", async () => {
  const picked = remove_fixture([{ id: "x", type: "bookmark" }, { id: "y", type: "bookmark" }]);
  await picked.handlers.remove(ctx, { bookmark: "arch", folder: "" });
  assert.deepEqual([picked.asked, picked.log], [["https://wiki.archlinux.org/"], ["remove x", "remove y", "success Removed 2 bookmarks"]]);
  const missed = remove_fixture([{ id: "x", type: "bookmark" }]);
  await assert.rejects(missed.handlers.remove(ctx, { bookmark: "zzzz", folder: "" }), /no bookmark matches/);
  assert.deepEqual(missed.log, []);
});

test("bookmark.remove never removes a folder", async () => {
  const mixed = remove_fixture([{ id: "dir", type: "folder" }, { id: "a", type: "bookmark" }]);
  await mixed.handlers.remove(ctx, { bookmark: "", folder: "" });
  assert.deepEqual(mixed.log, ["remove a", "success Removed 1 bookmark"]);
  const only_folder = remove_fixture([{ id: "dir", type: "folder" }]);
  await assert.rejects(only_folder.handlers.remove(ctx, { bookmark: "", folder: "" }), /No bookmark/);
  assert.deepEqual(only_folder.log, []);
});

test("bookmark.remove keeps only the exact address, and skips managed and typeless-folder nodes", async () => {
  const fixture = remove_fixture([
    { id: "near", url: "https://A.test" },
    { id: "plain" },
    { id: "managed", unmodifiable: "managed" },
    { id: "sep", type: "separator" },
  ]);
  await fixture.handlers.remove(ctx, { bookmark: "", folder: "" });
  assert.deepEqual(fixture.log, ["remove plain", "success Removed 1 bookmark"]);
});

test("bookmark.remove refuses before removing anything when every match is managed", async () => {
  const fixture = remove_fixture([{ id: "managed", unmodifiable: "managed" }]);
  await assert.rejects(fixture.handlers.remove(ctx, { bookmark: "", folder: "" }), /managed and cannot be removed/);
  assert.deepEqual(fixture.log, []);
});

// Each handler runs the way a typed or keyed call reaches it: through the validator, which fills an omitted optional string with "".
const run_checked = (id: string, args: Record<string, unknown>) => {
  const checked = check_args(registry.get(id)!, args);
  assert.equal(checked.ok, true, JSON.stringify(checked));
  return (checked as unknown as { args: never }).args;
};

test("an omitted id arrives as an empty string and the bookmark commands act on the page or the typed text as before", async () => {
  const cases = [
    ["remove", "bookmark.remove", {}, ["remove a", "success Removed 1 bookmark"]],
    ["rename", "bookmark.rename", { title: "T" }, ['update a {"title":"T"}', "success Renamed 1 bookmark"]],
    ["edit_url", "bookmark.edit_url", { url: "https://new.test/" }, ['update a {"url":"https://new.test/"}', "success Changed the address of 1 bookmark"]],
    ["move", "bookmark.move", { folder: "Other Bookmarks / Work" }, ["move a f3", "success Moved 1 bookmark to Other Bookmarks / Work"]],
  ] as const;
  for (const [verb, id, args, expected] of cases) {
    for (const blank of [undefined, "", "   "]) {
      const fixture = remove_fixture([{ id: "a", type: "bookmark" }]);
      const checked = run_checked(id, { ...args, ...(blank === undefined ? {} : { id: blank }) });
      assert.equal((checked as { id: string }).id, "");
      await (fixture.handlers[verb] as (c: typeof ctx, a: unknown) => Promise<void>)(ctx, checked);
      assert.deepEqual(fixture.log, expected, `${id} with id ${JSON.stringify(blank)}`);
    }
  }
});

test("an id names a bookmark and the command acts on every copy of its address, whatever bookmark text is typed", async () => {
  const by_id = { guid00000001: { url: "https://wiki.archlinux.org/", type: "bookmark" } };
  const nodes: FakeNode[] = [{ id: "x", type: "bookmark" }, { id: "y", type: "bookmark" }, { id: "m", type: "bookmark", unmodifiable: "managed" }];
  const removing = remove_fixture(nodes, "https://a.test/", by_id);
  await removing.handlers.remove(ctx, run_checked("bookmark.remove", { id: "guid00000001", bookmark: "zzzz" }));
  assert.deepEqual([removing.asked, removing.log], [["https://wiki.archlinux.org/"], ["remove x", "remove y", "success Removed 2 bookmarks"]]);
  const renaming = remove_fixture(nodes, "https://a.test/", by_id);
  await renaming.handlers.rename(ctx, run_checked("bookmark.rename", { id: "guid00000001", title: "Wiki" }));
  assert.deepEqual(renaming.log, ['update x {"title":"Wiki"}', 'update y {"title":"Wiki"}', "success Renamed 2 bookmarks"]);
  const editing = remove_fixture(nodes.slice(0, 2), "https://a.test/", by_id);
  await editing.handlers.edit_url(ctx, run_checked("bookmark.edit_url", { id: "guid00000001", url: "https://new.test/" }));
  assert.deepEqual(editing.log.at(-1), "success Changed the address of 2 bookmarks");
  const moving = remove_fixture(nodes, "https://a.test/", by_id);
  await moving.handlers.move(ctx, run_checked("bookmark.move", { id: "guid00000001", folder: "Other Bookmarks / Work" }));
  assert.deepEqual(moving.log, ["move x f3", "move y f3", "success Moved 2 bookmarks to Other Bookmarks / Work"]);
});

test("an id of no bookmark or of a folder is refused, and nothing changes", async () => {
  const fixture = remove_fixture([{ id: "x", type: "bookmark" }], "https://a.test/", { folder000001: { type: "folder" }, noaddress001: { type: "bookmark" } });
  for (const id of ["unknown00001", "folder000001", "noaddress001"]) await assert.rejects(fixture.handlers.remove(ctx, run_checked("bookmark.remove", { id })), /No bookmark with that id/);
  assert.deepEqual(fixture.log, []);
});

test("an id with a folder text removes only the copies in that folder", async () => {
  const fixture = remove_fixture([{ id: "x", type: "bookmark", parentId: "f3" }, { id: "y", type: "bookmark", parentId: "f1" }], "https://a.test/", { guid00000001: { url: "https://wiki.archlinux.org/", type: "bookmark" } });
  await fixture.handlers.remove(ctx, run_checked("bookmark.remove", { id: "guid00000001", folder: "Other Bookmarks / Work" }));
  assert.deepEqual(fixture.log, ["remove x", "success Removed 1 bookmark"]);
});

// Windows in getAll order: 1 normal (the current one), 2 private, 3 normal used long ago, 4 normal used just now.
const attach_windows = (): WindowLike[] => [
  { id: 2, type: "normal", incognito: false, tabs: [{ active: true, title: "Here", lastAccessed: 500 }] },
  { id: 5, type: "normal", incognito: true, tabs: [{ active: true, title: "Secret", lastAccessed: 900 }] },
  { id: 6, type: "normal", incognito: false, tabs: [{ active: true, title: "Old", lastAccessed: 100 }] },
  { id: 7, type: "normal", incognito: false, tabs: [{ active: true, title: "Recent", lastAccessed: 800 }] },
];

test("window.close moves the hidden workspaces out first, and closes also when that move fails", async () => {
  const log: string[] = [];
  const fake = (move: () => Promise<void>) =>
    make_window_handlers({
      create: async () => {},
      close: async (id) => void log.push(`close ${id}`),
      move_hidden_workspaces_out: async (id) => (log.push(`move out ${id}`), move()),
      restore_last_closed_window: async () => false,
      record_batch: (_ids, close) => close(),
      windows: async () => [],
      recent_window_ids: async () => [],
      move_tabs_to_window: async () => {},
    });
  await fake(async () => {}).close(ctx, { window: "", id: "" });
  await fake(async () => Promise.reject(new Error("refused"))).close(ctx, { window: "", id: "" });
  assert.deepEqual(log, ["move out 2", "close 2", "move out 2", "close 2"]);
});

// Windows 2 (current), 6 and 7 are normal, 5 and 8 private, 9 a popup. Tab ids are the window id times 10 plus a place. Window 6 hides
// workspace tab 63, which its move sends to the target.
const closing_windows = (): WindowLike[] => [
  { id: 2, type: "normal", incognito: false, tabs: [{ id: 20 }] },
  { id: 5, type: "normal", incognito: true, tabs: [{ id: 50 }] },
  { id: 6, type: "normal", incognito: false, tabs: [{ id: 60 }, { id: 61 }, { id: 63 }] },
  { id: 7, type: "normal", incognito: false, tabs: [{ id: 70 }] },
  { id: 8, type: "normal", incognito: true, tabs: [{ id: 80 }, { id: 81 }] },
  { id: 9, type: "popup", incognito: false, tabs: [{ id: 90 }] },
];

// `stays`: windows whose close a page refuses. `held`: a window whose close waits on that promise, as a page that asks whether to leave.
// `move`: what a move does besides its log line.
function close_others_fake({ stays = [] as number[], held = new Map<number, Promise<void>>(), move = async (_id: number): Promise<void> => {} } = {}) {
  const log: string[] = [];
  let windows = closing_windows();
  const handlers = make_window_handlers({
    create: async () => {},
    close: async (id) => {
      log.push(`close ${id}`);
      await held.get(id);
      if (!stays.includes(id)) windows = windows.filter((window) => window.id !== id);
    },
    move_hidden_workspaces_out: async (id, to) => {
      log.push(`move out ${id} to ${to}`);
      windows = windows.map((window) => (window.id === id ? { ...window, tabs: window.tabs!.filter((tab) => tab.id !== 63) } : window));
      await move(id);
    },
    restore_last_closed_window: async () => false,
    record_batch: async (ids, close, options) => {
      log.push(`batch ${ids.join(",")}${options?.min_tabs === 1 ? " of whole windows" : ""}`);
      return close();
    },
    windows: async () => windows,
    recent_window_ids: async () => [7, 6],
    move_tabs_to_window: async () => {},
  });
  return { handlers, log, open: () => windows.map((window) => window.id) };
}

test("window.close_others moves every hidden workspace here before any close, then closes the other normal windows as one batch", async () => {
  const { handlers, log, open } = close_others_fake();
  await handlers.close_others(ctx);
  // The window focused last (7) is closing, so every move names this window.
  assert.deepEqual(log, ["move out 6 to 2", "move out 7 to 2", "batch 60,61,70 of whole windows", "close 6", "close 7"]);
  assert.deepEqual(open(), [2, 5, 8, 9], "private windows and the popup stay");
});

test("window.close_others from a private window closes only the other private windows", async () => {
  const { handlers, log, open } = close_others_fake();
  await handlers.close_others({ ...ctx, window_id: 5 });
  assert.deepEqual(log, ["move out 8 to 5", "batch 80,81 of whole windows", "close 8"]);
  assert.deepEqual(open(), [2, 5, 6, 7, 9]);
});

test("window.close_others keeps open a window whose workspace move failed, closes the rest, and names the windows a page kept open", async () => {
  const failed = close_others_fake({ move: async (id) => (id === 6 ? Promise.reject(new Error("refused")) : undefined) });
  await assert.rejects(failed.handlers.close_others(ctx), /1 window stayed open: their hidden workspaces could not move here/);
  assert.deepEqual(failed.open(), [2, 5, 6, 8, 9]);
  assert.ok(!failed.log.includes("close 6"));
  const held = close_others_fake({ stays: [6] });
  await assert.rejects(held.handlers.close_others(ctx), /1 window stayed open/);
  assert.deepEqual(held.open(), [2, 5, 6, 8, 9]);
});

test("window.close_others closes the other windows while a page in one of them asks whether to leave", async () => {
  let answer = () => {};
  const asking = new Promise<void>((resolve) => (answer = resolve));
  const { handlers, log, open } = close_others_fake({ held: new Map([[6, asking]]) });
  const running = handlers.close_others(ctx);
  for (let turn = 0; turn < 20; turn += 1) await new Promise<void>((resolve) => setImmediate(resolve));
  assert.ok(log.includes("close 7"), "window 7 closed before the page in window 6 got its answer");
  assert.deepEqual(open(), [2, 5, 6, 8, 9]);
  answer();
  await running;
  assert.deepEqual(open(), [2, 5, 8, 9]);
});

test("window.close_others refuses from a popup and closes nothing", async () => {
  const { handlers, log } = close_others_fake();
  await assert.rejects(handlers.close_others({ ...ctx, window_id: 9 }), /Not a normal window/);
  assert.deepEqual(log, []);
});

test("window.close_others refuses with no other window of its privacy", async () => {
  const { handlers, log } = close_others_fake();
  await handlers.close_others({ ...ctx, window_id: 8 });
  await assert.rejects(handlers.close_others({ ...ctx, window_id: 8 }), /No other window to close/);
  assert.equal(log.filter((line) => line.startsWith("close")).length, 1);
});

function attach_fake(windows: WindowLike[] = attach_windows(), recent_ids: number[] = []) {
  const log: string[] = [];
  const handlers = make_window_handlers({
    create: async () => {},
    close: async () => {},
    move_hidden_workspaces_out: async () => {},
    restore_last_closed_window: async () => false,
    record_batch: (_ids, close) => close(),
    windows: async () => windows,
    recent_window_ids: async () => recent_ids,
    // A move never unpins: the only calls are the move and the focus.
    move_tabs_to_window: async (tab_ids, window_id) => void log.push(`move ${tab_ids.join(",")} to ${window_id}`),
  });
  return { handlers, log };
}

test("tab.attach moves the tab to the numbered window", async () => {
  const { handlers, log } = attach_fake();
  await handlers.attach(ctx, { window: "3 Old" });
  assert.deepEqual(log, ["move 7 to 6"]);
});

test("tab.attach reads the number and ignores a stale title", async () => {
  const { handlers, log } = attach_fake();
  await handlers.attach(ctx, { window: "4 Renamed since" });
  assert.deepEqual(log, ["move 7 to 7"]);
});

test("a bare tab.attach goes to the other window of the same privacy that was used last", async () => {
  const { handlers, log } = attach_fake();
  await handlers.attach(ctx, { window: "" });
  assert.deepEqual(log, ["move 7 to 7"]);
});

test("tab.attach refuses a private window from a normal one, and the reverse", async () => {
  const { handlers, log } = attach_fake();
  await assert.rejects(handlers.attach(ctx, { window: "2" }), /Cannot move a tab between private and normal windows/);
  await assert.rejects(handlers.attach({ ...ctx, window_id: 5 }, { window: "1" }), /Cannot move a tab between private and normal windows/);
  assert.deepEqual(log, []);
});

test("tab.attach refuses with one window, its own window and an unknown number", async () => {
  const only = attach_fake([{ id: 2, type: "normal", incognito: false, tabs: [] }]);
  await assert.rejects(only.handlers.attach(ctx, { window: "" }), /No other window to move to/);
  const no_match = attach_fake([{ id: 2, type: "normal", incognito: false, tabs: [] }, { id: 5, type: "normal", incognito: true, tabs: [] }]);
  await assert.rejects(no_match.handlers.attach(ctx, { window: "" }), /No other window to move to/);
  const { handlers, log } = attach_fake();
  await assert.rejects(handlers.attach(ctx, { window: "1" }), /already in that window/);
  await assert.rejects(handlers.attach(ctx, { window: "9" }), /No window 9/);
  assert.deepEqual(log, []);
});

test("a bare tab.attach never picks a popup window, even the one used last", async () => {
  const windows = [...attach_windows(), { id: 8, type: "popup", incognito: false, tabs: [{ active: true, title: "Pop", lastAccessed: 999 }] }];
  const { handlers, log } = attach_fake(windows, [8]);
  await handlers.attach(ctx, { window: "" });
  assert.deepEqual(log, ["move 7 to 7"]);
  await assert.rejects(handlers.attach(ctx, { window: "5" }), /No window 5/);
});

test("a bare tab.attach goes to the window focused last, ahead of the one touched last", async () => {
  const { handlers, log } = attach_fake(attach_windows(), [2, 6, 7]);
  await handlers.attach(ctx, { window: "" });
  assert.deepEqual(log, ["move 7 to 6"]);
});

test("a bare tab.attach skips a focused window that is closed, private or the current one", async () => {
  const { handlers, log } = attach_fake(attach_windows(), [99, 5, 2, 6]);
  await handlers.attach(ctx, { window: "" });
  assert.deepEqual(log, ["move 7 to 6"]);
});

test("a bare tab.attach falls back to the last touched window when no focused window is a candidate", async () => {
  const { handlers, log } = attach_fake(attach_windows(), [99, 5, 2]);
  await handlers.attach(ctx, { window: "" });
  assert.deepEqual(log, ["move 7 to 7"]);
});

test("the schema refuses a tab.attach pick with no leading number, and lets an empty pick through", () => {
  const attach = registry.get("tab.attach")!;
  assert.equal(check_args(attach, { window: "Old" }, {}).ok, false);
  for (const window of ["", "  ", "2", "2 GitHub", " 2 GitHub"]) assert.equal(check_args(attach, { window }, {}).ok, true, window);
  assert.deepEqual(check_args(attach, undefined, {}), { ok: true, args: { window: "" } });
});

test("bookmark.add refuses an address that already has a bookmark, and creates nothing", async () => {
  const created: unknown[] = [];
  const handlers = make_bookmark_handlers({
    ...UNUSED_REMOVE,
    tab_title_for_url: async () => "A",
    create: async (bookmark) => void created.push(bookmark),
    bookmarks: async () => ({ rows: { rows: [], folders: [] }, folders: [] }),
    open: async () => {},
    nodes_for_url: async (url) => [{ id: "a", url, type: "bookmark" }],
  });
  await assert.rejects(handlers.add(ctx, { url: "https://a.test/", folder: "" }), /Already bookmarked/);
  assert.deepEqual(created, []);
});

test("bookmark.rename renames every bookmark with the page's address and toasts the count", async () => {
  const fixture = remove_fixture([{ id: "a", type: "bookmark" }, { id: "b", type: "bookmark" }, { id: "m", type: "bookmark", unmodifiable: "managed" }]);
  await fixture.handlers.rename(ctx, { bookmark: "", title: "New name" });
  assert.deepEqual(fixture.log, ['update a {"title":"New name"}', 'update b {"title":"New name"}', "success Renamed 2 bookmarks"]);
});

test("bookmark.rename with a picked bookmark renames the ones at its address, and refuses managed-only and none", async () => {
  const picked = remove_fixture([{ id: "x", type: "bookmark" }]);
  await picked.handlers.rename(ctx, { bookmark: "arch", title: "Wiki" });
  assert.deepEqual([picked.asked, picked.log], [["https://wiki.archlinux.org/"], ['update x {"title":"Wiki"}', "success Renamed 1 bookmark"]]);
  const managed = remove_fixture([{ id: "m", type: "bookmark", unmodifiable: "managed" }]);
  await assert.rejects(managed.handlers.rename(ctx, { bookmark: "", title: "x" }), /managed and cannot be renamed/);
  await assert.rejects(remove_fixture([]).handlers.rename(ctx, { bookmark: "", title: "x" }), /No bookmark for this page/);
  assert.deepEqual(managed.log, []);
});

test("bookmark.edit_url changes the address of every bookmark at the page's address", async () => {
  const fixture = remove_fixture([{ id: "a", type: "bookmark" }, { id: "b", type: "bookmark" }]);
  await fixture.handlers.edit_url(ctx, { bookmark: "", url: "https://c.test/" });
  assert.deepEqual(fixture.log, ['update a {"url":"https://c.test/"}', 'update b {"url":"https://c.test/"}', "success Changed the address of 2 bookmarks"]);
});

test("bookmark.edit_url refuses an address another bookmark has, and managed bookmarks", async () => {
  const log: string[] = [];
  const handlers = make_bookmark_handlers({
    ...UNUSED_REMOVE,
    tab_title_for_url: async () => undefined,
    create: async () => {},
    bookmarks: async () => ({ rows: { rows: [], folders: [] }, folders: [] }),
    open: async () => {},
    tab_url: async () => "https://a.test/",
    nodes_for_url: async (url) => [{ id: url === "https://a.test/" ? "a" : "other", url, type: "bookmark" }],
    update: async (id) => void log.push(id),
  });
  await assert.rejects(handlers.edit_url(ctx, { bookmark: "", url: "https://b.test/" }), /Already bookmarked/);
  assert.deepEqual(log, []);
  const managed = remove_fixture([{ id: "m", type: "bookmark", unmodifiable: "managed" }]);
  await assert.rejects(managed.handlers.edit_url(ctx, { bookmark: "", url: "https://c.test/" }), /managed and cannot be changed/);
});

test("bookmark.add with a folder files the bookmark there, and an exact path wins over a fuzzy one", async () => {
  const created: unknown[] = [];
  const handlers = make_bookmark_handlers({
    ...UNUSED_REMOVE,
    folders: async () => FOLDERS,
    tab_title_for_url: async () => "A",
    create: async (bookmark) => void created.push(bookmark),
    bookmarks: async () => ({ rows: { rows: [], folders: [] }, folders: [] }),
    open: async () => {},
  });
  await handlers.add(ctx, { url: "https://a.test/", folder: "Bookmarks Toolbar" });
  await handlers.add(ctx, { url: "https://a.test/", folder: "Other Bookmarks / Work" });
  await handlers.add(ctx, { url: "https://a.test/", folder: "" });
  assert.deepEqual(created, [
    { url: "https://a.test/", title: "A", parent_id: "f1" },
    { url: "https://a.test/", title: "A", parent_id: "f3" },
    { url: "https://a.test/", title: "A" },
  ]);
});

test("bookmark.add with a folder on a bookmarked page points to bm, and an unknown folder creates nothing", async () => {
  const created: unknown[] = [];
  const base = { ...UNUSED_REMOVE, folders: async () => FOLDERS, tab_title_for_url: async () => "A", create: async (bookmark: unknown) => void created.push(bookmark), bookmarks: async () => ({ rows: { rows: [], folders: [] }, folders: [] }), open: async () => {} };
  const bookmarked = make_bookmark_handlers({ ...base, nodes_for_url: async (url) => [{ id: "a", url, type: "bookmark" }] });
  await assert.rejects(bookmarked.add(ctx, { url: "https://a.test/", folder: "Bookmarks Toolbar" }), /Already bookmarked, use bm to move/);
  const fresh = make_bookmark_handlers(base);
  await assert.rejects(fresh.add(ctx, { url: "https://a.test/", folder: "zzzz" }), /no folder matches "zzzz"/);
  assert.deepEqual(created, []);
});

test("a folder path that two folders share, and a fuzzy tie, are refused naming the folders", async () => {
  const twins: FolderNode[] = [{ id: "x", path: "Docs", managed: false, bookmarks: [] }, { id: "y", path: "Docs", managed: false, bookmarks: [] }];
  assert.throws(() => pick_folder(twins, "Docs"), /Two folders match "Docs"/);
  assert.throws(() => pick_folder(FOLDERS, "work"), /"work" matches "Bookmarks Toolbar \/ Work" and "Other Bookmarks \/ Work" equally/);
  assert.equal(pick_folder(FOLDERS, "toolbar work").id, "f2");
});

test("bookmark.move moves every unmanaged bookmark at the address and toasts the count", async () => {
  const fixture = remove_fixture([{ id: "a", type: "bookmark" }, { id: "b", type: "bookmark" }, { id: "m", type: "bookmark", unmodifiable: "managed" }]);
  await fixture.handlers.move(ctx, { folder: "Other Bookmarks / Work", bookmark: "" });
  assert.deepEqual(fixture.log, ["move a f3", "move b f3", "success Moved 2 bookmarks to Other Bookmarks / Work"]);
});

test("bookmark.move with a picked bookmark moves the ones at its address, and refuses managed-only, none and an unknown folder", async () => {
  const picked = remove_fixture([{ id: "x", type: "bookmark" }]);
  await picked.handlers.move(ctx, { folder: "Bookmarks Toolbar", bookmark: "arch" });
  assert.deepEqual([picked.asked, picked.log], [["https://wiki.archlinux.org/"], ["move x f1", "success Moved 1 bookmark to Bookmarks Toolbar"]]);
  const managed = remove_fixture([{ id: "m", type: "bookmark", unmodifiable: "managed" }]);
  await assert.rejects(managed.handlers.move(ctx, { folder: "Bookmarks Toolbar", bookmark: "" }), /managed and cannot be moved/);
  await assert.rejects(remove_fixture([]).handlers.move(ctx, { folder: "Bookmarks Toolbar", bookmark: "" }), /No bookmark for this page/);
  const unknown = remove_fixture([{ id: "x", type: "bookmark" }]);
  await assert.rejects(unknown.handlers.move(ctx, { folder: "zzzz", bookmark: "" }), /no folder matches/);
  assert.deepEqual(unknown.log, []);
});

test("bookmark.open_folder opens the folder's own bookmarks, skipping smart queries and script addresses", async () => {
  const fixture = remove_fixture([]);
  await fixture.handlers.open_folder(ctx, { folder: "Bookmarks Toolbar / Work", where: "window" });
  assert.deepEqual(fixture.log, ["warning Opened 2 of 4 bookmarks: 2 cannot be opened", "open window https://w1.test/ https://w2.test/"]);
});

test("bookmark.open_folder refuses an empty folder and an unknown one", async () => {
  const fixture = remove_fixture([]);
  await assert.rejects(fixture.handlers.open_folder(ctx, { folder: "Bookmarks Toolbar", where: "tab" }), /No bookmarks to open in Bookmarks Toolbar/);
  await assert.rejects(fixture.handlers.open_folder(ctx, { folder: "zzzz", where: "tab" }), /no folder matches/);
  assert.deepEqual(fixture.log, []);
});

test("bookmark.open_folder has no cap and opens its tabs unloaded", async () => {
  const many: FolderNode = { id: "big", path: "Big", managed: false, bookmarks: Array.from({ length: 30 }, (_, index) => ({ url: `https://p${index}.test/` })) };
  const log: string[] = [];
  const handlers = make_bookmark_handlers({
    ...UNUSED_REMOVE,
    folders: async () => [many],
    tab_title_for_url: async () => undefined,
    create: async () => {},
    bookmarks: async () => ({ rows: { rows: [], folders: [] }, folders: [] }),
    open: async () => {},
    open_many: async (_ctx, urls, where, report, options) => {
      await report(0);
      log.push(`open ${where} ${urls.length} ${urls[29]} unloaded=${options.unloaded}`);
    },
    toast: async (_ctx, kind, message) => void log.push(`${kind} ${message}`),
  });
  await handlers.open_folder(ctx, { folder: "Big", where: "tab" });
  assert.deepEqual(log, ["open tab 30 https://p29.test/ unloaded=true"]);
});

test("bookmark.open_folder skips browser pages that would stop the rest, and the toast counts them", async () => {
  const fixture = remove_fixture([]);
  await fixture.handlers.open_folder(ctx, { folder: "Managed", where: "tab" });
  assert.deepEqual(fixture.log, ["warning Opened 2 of 3 bookmarks: 1 cannot be opened", "open tab https://m.test/ about:blank"]);
});

test("a managed folder is refused as a target for add and move, and still opens", async () => {
  const fixture = remove_fixture([{ id: "x", type: "bookmark" }]);
  await assert.rejects(fixture.handlers.move(ctx, { folder: "Managed", bookmark: "" }), /Managed is managed and cannot be changed/);
  await assert.rejects(remove_fixture([]).handlers.add(ctx, { url: "https://n.test/", folder: "Managed" }), /Managed is managed and cannot be changed/);
});

const ASKER: CommandContext = { tab_id: 5, window_id: 2, frame_id: 0, mode: "normal" };

// A fake browser that numbers the tabs it makes and refuses the addresses in `refused`.
function fake_browser(refused: string[], calls: string[], sender: object | undefined = undefined) {
  let next_id = 10;
  const refuse = (url: string) => {
    if (refused.includes(url)) throw new Error("Illegal URL");
  };
  (globalThis as unknown as { browser: unknown }).browser = {
    tabs: {
      get: async () => {
        if (sender === undefined) throw new Error("No tab");
        return sender;
      },
      create: async (props: { url: string; active: boolean; openerTabId?: number; windowId?: number; discarded?: boolean }) => {
        refuse(props.url);
        calls.push(`tab ${props.url} active=${props.active} opener=${props.openerTabId ?? "-"} window=${props.windowId}${props.discarded ? " unloaded" : ""}`);
        return { id: next_id++ };
      },
      update: async (id: number, props: object) => void calls.push(`update ${id} ${JSON.stringify(props)}`),
    },
    windows: {
      create: async (props: { url: string }) => {
        refuse(props.url);
        const { url: _url, ...rest } = props;
        calls.push(`window ${props.url}${Object.keys(rest).length === 0 ? "" : ` ${JSON.stringify(rest)}`}`);
        return { id: 99 };
      },
    },
  };
}

test("open_many opens every tab in the background in order, then activates the first, so the strip keeps folder order", async () => {
  const calls: string[] = [];
  fake_browser([], calls);
  try {
    await open_many(ASKER, ["https://a.test/", "https://b.test/", "https://c.test/"], "tab", async (failed) => void calls.push(`report ${failed}`));
  } finally {
    delete (globalThis as unknown as { browser?: unknown }).browser;
  }
  assert.deepEqual(calls, ["tab https://a.test/ active=false opener=5 window=2", "tab https://b.test/ active=false opener=5 window=2", "tab https://c.test/ active=false opener=5 window=2", "report 0", 'update 10 {"active":true}']);
});

test("open_many in the background never activates a tab, and a window holds the tabs that open", async () => {
  const calls: string[] = [];
  fake_browser([], calls);
  try {
    await open_many(ASKER, ["https://a.test/", "https://b.test/"], "background", async () => {});
    await open_many(ASKER, ["https://a.test/", "https://b.test/"], "window", async () => {});
  } finally {
    delete (globalThis as unknown as { browser?: unknown }).browser;
  }
  assert.deepEqual(calls, ["tab https://a.test/ active=false opener=5 window=2", "tab https://b.test/ active=false opener=5 window=2", "window https://a.test/", "tab https://b.test/ active=false opener=- window=99"]);
});

test("open_many with unloaded makes background tabs discarded, loads the tab that gets the focus, and loads about pages", async () => {
  const calls: string[] = [];
  fake_browser([], calls);
  try {
    await open_many(ASKER, ["https://a.test/", "about:blank", "https://c.test/"], "background", async () => {}, { unloaded: true });
    await open_many(ASKER, ["https://a.test/", "https://b.test/"], "window", async () => {}, { unloaded: true });
    await open_many(ASKER, ["https://a.test/", "https://b.test/"], "tab", async () => {}, { unloaded: true });
  } finally {
    delete (globalThis as unknown as { browser?: unknown }).browser;
  }
  assert.deepEqual(calls, [
    "tab https://a.test/ active=false opener=5 window=2 unloaded",
    "tab about:blank active=false opener=5 window=2",
    "tab https://c.test/ active=false opener=5 window=2 unloaded",
    "window https://a.test/",
    "tab https://b.test/ active=false opener=- window=99 unloaded",
    "tab https://a.test/ active=false opener=5 window=2 unloaded",
    "tab https://b.test/ active=false opener=5 window=2 unloaded",
    'update 14 {"active":true}',
  ]);
});

test("open_many with unloaded opens an address loaded when Firefox refuses it unloaded", async () => {
  const calls: string[] = [];
  fake_browser([], calls);
  const browser_ref = (globalThis as unknown as { browser: { tabs: { create: (props: { url: string; discarded?: boolean }) => Promise<unknown> } } }).browser;
  const create = browser_ref.tabs.create;
  browser_ref.tabs.create = async (props) => {
    if (props.discarded && props.url === "https://odd.test/") throw new Error("Cannot create discarded");
    return create(props);
  };
  const reports: number[] = [];
  try {
    await open_many(ASKER, ["https://odd.test/", "https://b.test/"], "background", async (failed) => void reports.push(failed), { unloaded: true });
  } finally {
    delete (globalThis as unknown as { browser?: unknown }).browser;
  }
  assert.deepEqual(calls, ["tab https://odd.test/ active=false opener=5 window=2", "tab https://b.test/ active=false opener=5 window=2 unloaded"]);
  assert.deepEqual(reports, [0]);
});

test("open_in unloaded affects only a background tab", async () => {
  const calls: string[] = [];
  fake_browser([], calls);
  try {
    for (const where of ["background", "tab"] as const) await open_in(ASKER, "https://a.test/", where, undefined, { unloaded: true });
  } finally {
    delete (globalThis as unknown as { browser?: unknown }).browser;
  }
  assert.deepEqual(calls, ["tab https://a.test/ active=false opener=5 window=2 unloaded", "tab https://a.test/ active=true opener=5 window=2"]);
});

test("open_many skips an address the browser refuses, counts it, and still opens the window and the later tabs", async () => {
  const tabs: string[] = [];
  fake_browser(["file:///x.html"], tabs);
  const reports: number[] = [];
  try {
    await open_many(ASKER, ["file:///x.html", "https://b.test/", "https://c.test/"], "tab", async (failed) => void reports.push(failed));
    await open_many(ASKER, ["file:///x.html", "https://b.test/", "file:///x.html", "https://c.test/"], "window", async (failed) => void reports.push(failed));
  } finally {
    delete (globalThis as unknown as { browser?: unknown }).browser;
  }
  assert.deepEqual(reports, [1, 2]);
  assert.deepEqual(tabs.filter((call) => call.startsWith("window")), ["window https://b.test/"]);
  assert.ok(tabs.includes('update 10 {"active":true}'));
});

async function with_sender<T>(sender: object | undefined, run: () => Promise<T>): Promise<string[]> {
  const calls: string[] = [];
  fake_browser([], calls, sender);
  try {
    await run();
  } catch (error) {
    calls.push(`error ${(error as Error).message}`);
  } finally {
    delete (globalThis as unknown as { browser?: unknown }).browser;
  }
  return calls;
}

const IN_WORK = { cookieStoreId: "firefox-container-3", incognito: false };
const PRIVATE = { cookieStoreId: "firefox-private", incognito: true };
const PLAIN = { cookieStoreId: "firefox-default", incognito: false };

test("a window opened by open_many keeps the sender's container and private state", async () => {
  const urls = ["https://a.test/", "https://b.test/"];
  const many = (sender: object | undefined, ctx_in: CommandContext = ASKER) => with_sender(sender, () => open_many(ctx_in, urls, "window", async () => {}));
  assert.equal((await many(IN_WORK))[0], 'window https://a.test/ {"cookieStoreId":"firefox-container-3"}');
  assert.equal((await many(PRIVATE))[0], 'window https://a.test/ {"incognito":true}');
  assert.equal((await many(PLAIN))[0], "window https://a.test/");
  assert.equal((await many(undefined))[0], "window https://a.test/");
  assert.equal((await many(IN_WORK, { ...ASKER, tab_id: undefined }))[0], "window https://a.test/");
});

test("open_in a window keeps the sender's container and private state unless the command names a container", async () => {
  const one = (sender: object | undefined, container?: string, ctx_in = ASKER) => with_sender(sender, async () => {
    (globalThis as unknown as { browser: { contextualIdentities: unknown } }).browser.contextualIdentities = { query: async () => [{ name: "Work", cookieStoreId: "firefox-container-3" }] };
    await open_in(ctx_in, "https://a.test/", "window", container);
  });
  assert.deepEqual(await one(IN_WORK), ['window https://a.test/ {"cookieStoreId":"firefox-container-3"}']);
  assert.deepEqual(await one(IN_WORK, "default"), ['window https://a.test/ {"cookieStoreId":"firefox-default"}']);
  assert.deepEqual(await one(PLAIN, "Work"), ['window https://a.test/ {"cookieStoreId":"firefox-container-3"}']);
  assert.deepEqual(await one(PRIVATE), ['window https://a.test/ {"incognito":true}']);
  assert.deepEqual(await one(PRIVATE, "Work"), ["error A private window has no containers"]);
  assert.deepEqual(await one(PRIVATE, "default"), ["error A private window has no containers"]);
  assert.deepEqual(await one(IN_WORK, undefined, { ...ASKER, tab_id: undefined }), ["window https://a.test/"]);
});

test("bookmark.open_folder refuses when the browser refuses every address", async () => {
  const handlers = make_bookmark_handlers({
    ...UNUSED_REMOVE,
    folders: async () => [{ id: "z", path: "Z", managed: false, bookmarks: [{ url: "https://z.test/" }] }],
    tab_title_for_url: async () => undefined,
    create: async () => {},
    bookmarks: async () => ({ rows: { rows: [], folders: [] }, folders: [] }),
    open: async () => {},
    open_many: async (_ctx, urls, _where, report) => report(urls.length),
  });
  await assert.rejects(handlers.open_folder(ctx, { folder: "Z", where: "tab" }), /None of the bookmarks in Z could be opened/);
});

test("bookmark.open with a folder picks among the rows filed there or in a subfolder, and refuses an unknown folder", async () => {
  const opened: string[] = [];
  const handlers = make_bookmark_handlers({
    ...UNUSED_REMOVE,
    folders: async () => FOLDERS,
    tab_title_for_url: async () => undefined,
    create: async () => {},
    bookmarks: async () => ({ rows: BOOKMARK_ROWS, folders: FOLDERS }),
    open: async (_ctx, url) => void opened.push(url),
  });
  await handlers.open(ctx, { bookmark: "rust", folder: "Other Bookmarks / Work", where: "here" });
  await handlers.open(ctx, { bookmark: "arch", folder: "Bookmarks Toolbar", where: "here" });
  await assert.rejects(handlers.open(ctx, { bookmark: "arch", folder: "Other Bookmarks / Work", where: "here" }), /no bookmark matches "arch"/);
  await assert.rejects(handlers.open(ctx, { bookmark: "arch", folder: "zzzz", where: "here" }), /no folder matches "zzzz"/);
  await assert.rejects(handlers.open(ctx, { bookmark: "arch", folder: "work", where: "here" }), /equally/);
  assert.deepEqual(opened, ["https://doc.rust-lang.org/reference/", "https://wiki.archlinux.org/"]);
});

test("bookmark.remove with a folder removes only the copies in it and below it", async () => {
  const nodes = [{ id: "in_work", parentId: "f2", type: "bookmark" }, { id: "in_other", parentId: "f3", type: "bookmark" }];
  const exact = remove_fixture(nodes);
  await exact.handlers.remove(ctx, { bookmark: "reference", folder: "Other Bookmarks / Work" });
  assert.deepEqual(exact.log, ["remove in_other", "success Removed 1 bookmark"]);
  const subtree = remove_fixture(nodes);
  await subtree.handlers.remove(ctx, { bookmark: "", folder: "Bookmarks Toolbar" });
  assert.deepEqual(subtree.log, ["remove in_work", "success Removed 1 bookmark"]);
  const outside = remove_fixture([{ id: "elsewhere", parentId: "f4", type: "bookmark" }]);
  await assert.rejects(outside.handlers.remove(ctx, { bookmark: "", folder: "Bookmarks Toolbar" }), /No bookmark for this page in Bookmarks Toolbar/);
  await assert.rejects(outside.handlers.remove(ctx, { bookmark: "", folder: "zzzz" }), /no folder matches "zzzz"/);
  assert.deepEqual(outside.log, []);
});

test("the filter prefers a folder over its own subfolders on a fuzzy tie, and filing still refuses the tie", () => {
  const tree: FolderNode[] = [
    { id: "r", path: "Other Bookmarks", managed: false, bookmarks: [] },
    { id: "w", path: "Other Bookmarks / Work", managed: false, bookmarks: [] },
    { id: "x", path: "Other Bookmarks / Work / Reports", managed: false, bookmarks: [] },
  ];
  assert.equal(pick_filter_folder(tree, "work").id, "w");
  assert.equal(pick_filter_folder(tree, "other").id, "r");
  assert.throws(() => pick_folder(tree, "work"), /equally/);
  // Siblings of one name stay a tie, since neither holds the other.
  assert.throws(() => pick_filter_folder(FOLDERS, "work"), /equally/);
});

test("bookmark.remove with a folder refuses when the copy inside it is managed, and never touches the unmanaged copy outside", async () => {
  const fixture = remove_fixture([{ id: "managed_in", parentId: "f2", type: "bookmark", unmodifiable: "managed" }, { id: "plain_out", parentId: "f3", type: "bookmark" }]);
  await assert.rejects(fixture.handlers.remove(ctx, { bookmark: "", folder: "Bookmarks Toolbar / Work" }), /managed and cannot be removed/);
  assert.deepEqual(fixture.log, []);
});

test("the filter tie rule takes a folder over several child siblings, and refuses when the tie has no single ancestor", () => {
  const folder = (id: string, path: string): FolderNode => ({ id, path, managed: false, bookmarks: [] });
  const with_siblings = [folder("w", "Work"), folder("a", "Work / A"), folder("b", "Work / B")];
  assert.equal(pick_filter_folder(with_siblings, "work").id, "w");
  // A / Work is no ancestor of B / Work, so the tie has no single ancestor.
  assert.throws(() => pick_filter_folder([folder("a", "A / Work"), folder("b", "B / Work"), folder("c", "B / Work / C")], "work"), /equally/);
  // Two folders that share the ancestor's path are refused, because the text cannot say which one is meant.
  assert.throws(() => pick_filter_folder([folder("w1", "Work"), folder("w2", "Work"), folder("a", "Work / A")], "work"), /equally/);
});

test("window.close with a window number closes that window and moves its hidden workspaces to the line's window", async () => {
  const { handlers, log, open } = close_others_fake();
  await handlers.close(ctx, { window: "3", id: "" });
  assert.deepEqual(log, ["move out 6 to 2", "close 6"]);
  assert.deepEqual(open(), [2, 5, 7, 8, 9]);
  const text = close_others_fake();
  await text.handlers.close(ctx, { window: "  3 Old title ", id: "" });
  assert.deepEqual(text.log, ["move out 6 to 2", "close 6"]);
});

test("window.close with a blank window, or the line's own number, closes the line's window", async () => {
  const blank = close_others_fake();
  await blank.handlers.close(ctx, { window: "   ", id: "" });
  assert.deepEqual(blank.log, ["move out 2 to undefined", "close 2"]);
  const own = close_others_fake();
  await own.handlers.close(ctx, { window: "1", id: "" });
  assert.deepEqual(own.log, ["move out 2 to undefined", "close 2"]);
});

test("window.close refuses an unknown window and a window of the other privacy, and closes nothing", async () => {
  const { handlers, log } = close_others_fake();
  await assert.rejects(handlers.close(ctx, { window: "8", id: "" }), /No window 8/);
  await assert.rejects(handlers.close(ctx, { window: "2", id: "" }), /other privacy/);
  assert.deepEqual(log, []);
});

test("window.close params pass the schema with the window omitted, blank or numbered", () => {
  const command = registry.get("window.close")!;
  for (const args of [{}, { window: "" }, { window: "2" }, { window: "2 GitHub" }]) assert.equal(check_args(command, args, { search_engines: [], containers: [] }).ok, true, JSON.stringify(args));
  assert.equal(check_args(command, { window: "two" }, { search_engines: [], containers: [] }).ok, false);
});

test("zoom.by with a count writes the zoom once and equals that many single steps", async () => {
  for (const [level, delta, count] of [[1, 0.1, 3], [1, -0.1, 4], [1.1, 0.25, 5], [0.7, -0.1, 2], [1, 0.1, 999999], [1, 0.003, 7]] as const) {
    const counted = zoom_world({ level });
    await counted.handlers.by({ ...ctx, count }, { delta });
    const single = zoom_world({ level });
    for (let step = 0; step < Math.min(count, 100); step++) await single.handlers.by(ctx, { delta });
    assert.equal(counted.set.length, 1, `one write for ${delta} x ${count}`);
    assert.equal(counted.set[0], single.set.at(-1), `${delta} x ${count} from ${level}`);
  }
  assert.equal(zoom_after_steps(1, 0.1, 3), 1.3);
});

test("a zoom count stops at both limits, and a count at a limit changes nothing", async () => {
  const top = zoom_world({ level: 4.5 });
  await top.handlers.by({ ...ctx, count: 50 }, { delta: 0.1 });
  assert.deepEqual(top.set, [5]);
  const bottom = zoom_world({ level: 0.5 });
  await bottom.handlers.by({ ...ctx, count: 50 }, { delta: -0.1 });
  assert.deepEqual(bottom.set, [0.3]);
  const at_top = zoom_world({ level: 5 });
  await at_top.handlers.by({ ...ctx, count: 999999 }, { delta: 0.1 });
  assert.deepEqual(at_top.asked, []);
});

test("on the PDF viewer a zoom count is that many steps, at most MAX_ZOOM_TIMES a request", async () => {
  const small = zoom_world({ pdf: true, answer: { ok: true } });
  await small.handlers.by({ ...ctx, count: 3 }, { delta: 0.1 });
  await small.handlers.by({ ...ctx, count: 2 }, { delta: -0.5 });
  assert.deepEqual(small.asked, [{ step: "in", times: 3 }, { step: "out", times: 6 }]);
  const large = zoom_world({ pdf: true, answer: { ok: true } });
  await large.handlers.by({ ...ctx, count: 25 }, { delta: 0.1 });
  assert.deepEqual(large.asked, [{ step: "in", times: 10 }, { step: "in", times: 10 }, { step: "in", times: 5 }]);
  const huge = zoom_world({ pdf: true, answer: { ok: true } });
  await huge.handlers.by({ ...ctx, count: 999999 }, { delta: 0.1 });
  assert.equal(huge.asked.reduce((sum, ask) => sum + ask.times, 0), 60);
  const refused = zoom_world({ pdf: true, answer: { ok: false, error: NEEDS_MODULE } });
  await assert.rejects(refused.handlers.by({ ...ctx, count: 25 }, { delta: 0.1 }), { name: "RuntimeRefusal" });
  assert.equal(refused.asked.length, 1, "a refusal stops the chunks");
});

test("zoom.by takes the whole count in one run and keeps its bare delta", () => {
  const command = registry.get("zoom.by")!;
  assert.equal(command.counts_itself, true);
  assert.equal(apply_count(command, { id: "zoom.by", args: { delta: 0.1 }, count: 3 }).times, 3);
  assert.deepEqual(command.params?.map((param) => param.name), ["delta"]);
});

test("the bare line zoom.by 0.1 still parses to a delta, with or without a count", () => {
  const parsed = parse_command_line(registry, "zoom.by 0.1");
  assert.equal(parsed.kind, "invocation");
  const args = parsed.kind === "invocation" ? parsed.invocation.args : undefined;
  assert.deepEqual(check_args(registry.get("zoom.by")!, args), { ok: true, args: { delta: 0.1 } });
});
