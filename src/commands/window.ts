import { RuntimeRefusal } from "../shared/command.ts";
import type { CommandContext } from "../shared/command.ts";
import { define } from "../shared/registry/builtin.ts";
import { numbered_windows } from "../background/complete_items.ts";
import type { NumberedWindow, WindowLike } from "../background/complete_items.ts";
import { read_recent_window_ids } from "../background/window_focus.ts";
import { browser_workspaces } from "../background/workspace_browser.ts";
import { clear_close_redo, record_close_batch } from "../background/close_batches.ts";
import type { RecordBatch } from "../background/close_batches.ts";
import { ignore_refusal, warn_and_go } from "../shared/swallow.ts";
import { own_pages_for, typed_url_target } from "./open_target.ts";

export type WindowDeps = {
  create: (open: { url: string | undefined; private_window: boolean }) => Promise<void>;
  close: (window_id: number) => Promise<void>;
  // Sends the window's hidden workspaces to `to`, or else to the window focused last, before a close would take them along.
  move_hidden_workspaces_out: (window_id: number, to?: number) => Promise<void>;
  record_batch: RecordBatch;
  // False when the closed-window list is empty.
  restore_last_closed_window: () => Promise<boolean>;
  windows: () => Promise<WindowLike[]>;
  // Window ids, the one focused last first.
  recent_window_ids: () => Promise<number[]>;
  // Moves the tabs to the end of their kind (pinned or not) in the window, in the given order, then shows the first one there.
  move_tabs_to_window: (tab_ids: number[], window_id: number) => Promise<void>;
};

const LEADING_NUMBER = /^(\d+)(?:\s|$)/;

// A bare attach goes to the window focused last. With no focus record of any candidate it goes to the one whose active tab was touched most recently.
function last_used_other(windows: readonly NumberedWindow[], current: NumberedWindow, recent_ids: readonly number[]): NumberedWindow {
  const others = windows.filter((window) => window.id !== current.id && window.incognito === current.incognito);
  const [first, ...rest] = others;
  if (!first) throw new RuntimeRefusal("No other window to move to");
  const focused = recent_ids.map((id) => others.find((window) => window.id === id)).find((window) => window !== undefined);
  return focused ?? rest.reduce((best, window) => (window.last_used > best.last_used ? window : best), first);
}

// `2 GitHub` is what a completion pick puts in the line. Only the number counts, because the title may have changed since the pick.
function window_by_number(windows: readonly NumberedWindow[], text: string): NumberedWindow {
  const number = LEADING_NUMBER.exec(text)?.[1];
  const found = windows.find((window) => window.number === Number(number));
  if (!found) throw new RuntimeRefusal(`No window ${number}`);
  return found;
}

export function make_window_handlers(deps: WindowDeps) {
  async function attach_target(ctx: CommandContext, window_text: string): Promise<NumberedWindow> {
    if (ctx.window_id === undefined) throw new RuntimeRefusal("no active window");
    const windows = numbered_windows(await deps.windows());
    const current = windows.find((window) => window.id === ctx.window_id);
    if (!current) throw new RuntimeRefusal("no active window");
    const text = window_text.trim();
    const target = text === "" ? last_used_other(windows, current, await deps.recent_window_ids()) : window_by_number(windows, text);
    if (target.id === current.id) throw new RuntimeRefusal("The tab is already in that window");
    if (target.incognito !== current.incognito) throw new RuntimeRefusal("Cannot move a tab between private and normal windows");
    return target;
  }

  return {
    create: (args: { url: string; private: boolean }) =>
      deps.create({ url: args.url === "" ? undefined : args.url, private_window: args.private }),
    // A window id wins over a typed number. Both refuse a window of the other privacy, and a line whose own window left during the read.
    close: async (ctx: CommandContext, args: { window: string; id: string }) => {
      if (ctx.window_id === undefined) throw new RuntimeRefusal("no active window");
      const id = args.id.trim();
      const text = args.window.trim();
      let closing_id = ctx.window_id;
      if (id !== "" || text !== "") {
        const windows = numbered_windows(await deps.windows());
        const current = windows.find((window) => window.id === ctx.window_id);
        if (!current) throw new RuntimeRefusal("no active window");
        const target = id !== "" ? windows.find((window) => String(window.id) === id) : window_by_number(windows, text);
        if (!target) throw new RuntimeRefusal(`No window with id ${id}`);
        if (target.incognito !== current.incognito) throw new RuntimeRefusal("Cannot close a window of the other privacy");
        closing_id = target.id;
      }
      // A failed move must not keep the window open: the hidden tabs stay with the closed window, which reopens with them. They land in the window the line is in, as `close_others` does, unless that one closes too.
      await deps.move_hidden_workspaces_out(closing_id, closing_id === ctx.window_id ? undefined : ctx.window_id).catch(warn_and_go("window.close workspace move"));
      await deps.close(closing_id);
    },
    // Every other normal window of the same privacy closes as one batch, so one `u` reopens them all. A private window's close is never
    // recorded, so the private windows it closes stay closed.
    close_others: async (ctx: CommandContext) => {
      if (ctx.window_id === undefined) throw new RuntimeRefusal("no active window");
      const current_id = ctx.window_id;
      const windows = await deps.windows();
      const current = windows.find((window) => window.id === current_id);
      if (!current) throw new RuntimeRefusal("no active window");
      // A popup takes no moved workspace, so they would close with their windows.
      if (current.type !== "normal") throw new RuntimeRefusal("Not a normal window");
      const closing_in = (all: readonly WindowLike[]) => all.filter((window) => window.id !== undefined && window.id !== current_id && window.type === "normal" && window.incognito === current.incognito);
      const first_read = closing_in(windows);
      if (first_read.length === 0) throw new RuntimeRefusal("No other window to close");
      // All moves land in this window, which stays: the window focused last can be one that is about to close. One at a time, as each
      // move holds the turns of both windows. A window whose move failed stays open, so its hidden workspaces are not lost.
      const kept_ids = new Set<number>();
      for (const window of first_read) await deps.move_hidden_workspaces_out(window.id!, current_id).catch(() => kept_ids.add(window.id!));
      // Read again, so the batch holds the tabs the windows close with and not the ones the moves took away.
      const closing = closing_in(await deps.windows()).filter((window) => first_read.some((first) => first.id === window.id) && !kept_ids.has(window.id!));
      const closing_ids = new Set(closing.map((window) => window.id!));
      await deps.record_batch(
        closing.flatMap((window) => (window.tabs ?? []).flatMap((tab) => (tab.id === undefined ? [] : [tab.id]))),
        async () => {
          // At once, so a page in one window that asks whether to leave holds no other window's close.
          await Promise.all([...closing_ids].map((id) => ignore_refusal(deps.close(id))));
          const stayed = (await deps.windows()).filter((window) => window.id !== undefined && closing_ids.has(window.id)).length;
          if (stayed > 0) throw new RuntimeRefusal(`${stayed} ${stayed === 1 ? "window" : "windows"} stayed open`);
        },
        { min_tabs: 1 },
      );
      if (kept_ids.size > 0) throw new RuntimeRefusal(`${kept_ids.size} ${kept_ids.size === 1 ? "window stayed" : "windows stayed"} open: their hidden workspaces could not move here`);
    },
    attach: async (ctx: CommandContext, args: { window: string }) => {
      if (ctx.window_id === undefined || ctx.tab_id === undefined) throw new RuntimeRefusal("no active tab");
      await deps.move_tabs_to_window([ctx.tab_id], (await attach_target(ctx, args.window)).id);
    },
    // The window the selected tabs go to, checked before anything moves. An empty text is where a bare `attach` goes.
    attach_target_id: async (ctx: CommandContext, window_text: string): Promise<number> => (await attach_target(ctx, window_text)).id,
    undo_close: async () => {
      if (!(await deps.restore_last_closed_window())) throw new RuntimeRefusal("no closed window to restore");
    },
  };
}

// Moves the tabs to the end of their kind (pinned or not) in the window, in the given order.
async function place_tabs(tab_ids: number[], window_id: number): Promise<void> {
  // Firefox ignores a move of a pinned tab past the pinned area, so pinned tabs go to the end of the pinned tabs instead.
  const tabs = await Promise.all(tab_ids.map((id) => browser.tabs.get(id)));
  const ids_where = (pinned: boolean) => tabs.filter((tab) => tab.pinned === pinned).map((tab) => tab.id!);
  const pinned_ids = ids_where(true);
  if (pinned_ids.length > 0) await browser.tabs.move(pinned_ids, { windowId: window_id, index: (await browser.tabs.query({ windowId: window_id, pinned: true })).length });
  if (pinned_ids.length < tabs.length) await browser.tabs.move(ids_where(false), { windowId: window_id, index: -1 });
}

export const browser_window_deps: WindowDeps = {
  create: async ({ url, private_window }) => {
    await browser.windows.create({ ...(url === undefined ? {} : { url }), incognito: private_window });
  },
  close: (window_id) => {
    void clear_close_redo();
    return browser.windows.remove(window_id);
  },
  move_hidden_workspaces_out: (window_id, to) => browser_workspaces.move_out(window_id, to),
  record_batch: record_close_batch,
  windows: () => browser.windows.getAll({ populate: true }),
  recent_window_ids: () => read_recent_window_ids(browser.storage.session),
  move_tabs_to_window: async (tab_ids, window_id) => {
    await place_tabs(tab_ids, window_id);
    await browser.windows.update(window_id, { focused: true });
    await browser.tabs.update(tab_ids[0]!, { active: true });
  },
  restore_last_closed_window: async () => {
    const [closed] = (await browser.sessions.getRecentlyClosed()).filter((item) => item.window);
    if (!closed?.window?.sessionId) return false;
    await browser.sessions.restore(closed.window.sessionId);
    return true;
  },
};

const handlers = make_window_handlers(browser_window_deps);
export const attach_target_id = handlers.attach_target_id;
export const { move_tabs_to_window } = browser_window_deps;

// A new window with the first tab, and the rest after it by the rule of `move_tabs_to_window`. Firefox makes the window of the tab's privacy, focused and showing the first tab.
export async function move_tabs_to_new_window([first, ...rest]: number[]): Promise<void> {
  const pinned = (await browser.tabs.get(first!)).pinned;
  const window = await browser.windows.create({ tabId: first! });
  // Firefox unpins the tab that makes a window.
  if (pinned) await browser.tabs.update(first!, { pinned: true });
  if (rest.length > 0) await place_tabs(rest, window.id!);
}

define("window.new", {
  label: "New window",
  intent: "Open a new window. It is blank unless a url is given. With private on, the window is private.",
  params: [
    { name: "url", type: "string", main: true, optional: true },
    { name: "private", type: "bool", default: false, short: "p", description: "Open a private window." },
  ],
  bridge: false,
  runs_in: "background",
  run: async (ctx, args) => {
    const { url, private: private_window } = args;
    await handlers.create({ url: url.trim() === "" ? "" : await typed_url_target(url, own_pages_for(ctx)), private: private_window });
  },
});

define("window.close", {
  label: "Close window",
  intent: "Close the current window, or the numbered one. All its tabs close with it. The workspaces it hides first move to the normal window you used last, when there is one, or to the current window when another one closes. A window of the other privacy is refused.",
  params: [
    { name: "window", type: "string", rest: true, main: true, optional: true, values: { from: "windows" }, pattern: "^\\s*\\d+(\\s|$)" },
    { name: "id", type: "string", optional: true, pattern: "^\\d+$", description: "Close the window with this id, whatever its number is now." },
  ],
  bridge: false,
  runs_in: "background",
  modes: ["normal", "list_window"],
  run: (ctx, args) => handlers.close(ctx, args),
});

define("window.close_others", {
  label: "Close other windows",
  intent:
    "Close every other window of the same privacy. Their tabs close with them, and one u reopens them all. The workspaces they hide move here first. From a private window it closes the other private windows, and those cannot be reopened. u brings back only the last closed windows Firefox keeps, 3 by default, and the browser.sessionstore.max_windows_undo setting raises the number.",
  bridge: false,
  runs_in: "background",
  run: (ctx) => handlers.close_others(ctx),
});

define("window.undo_close", {
  label: "Reopen closed window",
  intent: "Reopen the last closed window. A count prefix restores that many.",
  bridge: false,
  runs_in: "background",
  count: "repeat",
  run: () => handlers.undo_close(),
});

define("tab.attach", {
  label: "Attach tab to window",
  intent: "Move the current tab to another window of the same privacy. Without a window it goes to the one used last.",
  params: [{ name: "window", type: "string", rest: true, main: true, optional: true, values: { from: "windows" }, pattern: "^\\s*\\d+(\\s|$)" }],
  bridge: false,
  runs_in: "background",
  run: (ctx, args) => handlers.attach(ctx, args),
});
