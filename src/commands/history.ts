import { RuntimeRefusal } from "../shared/command.ts";
import type { CommandContext } from "../shared/command.ts";
import { fallback_history } from "../background/complete_items.ts";
import { history_items } from "../background/completion_rank.ts";
import { rank_pick_history } from "../background/rank_service.ts";
import type { PickedHistory } from "../background/rank_index.ts";
import type { HistoryItem } from "../shared/messages/content.ts";
import { define } from "../shared/registry/builtin.ts";
import { open_in, pick_entry, WHERE_PARAM } from "./open_target.ts";
import type { Where } from "./open_target.ts";

export type HistoryDeps = {
  // Newest first, the same list the completion shows. Used when the rank Worker has no answer, so it reads the browser's newest rows and does not wait on the Worker again.
  history: () => Promise<HistoryItem[]>;
  // The row the Worker picked from its own rows, or the reason it picked none. Undefined when the Worker gives no answer.
  pick?: (text: string) => Promise<PickedHistory | undefined>;
  // Firefox records no private visit, so a private tab has no history to open from.
  is_private: (ctx: CommandContext) => Promise<boolean>;
  open: (ctx: CommandContext, url: string, where: Where) => Promise<void>;
  // Whether the history holds a visit to this exact address.
  visited: (url: string) => Promise<boolean>;
  // Removes every visit to the address.
  delete: (url: string) => Promise<void>;
};

export function make_history_handlers(deps: HistoryDeps) {
  return {
    open: async (ctx: CommandContext, args: { entry: string; where: Where }) => {
      if (await deps.is_private(ctx)) throw new RuntimeRefusal("no history in a private window");
      const worker_pick = await deps.pick?.(args.entry);
      if (worker_pick && "refusal" in worker_pick) throw new RuntimeRefusal(worker_pick.refusal);
      const picked = worker_pick ? worker_pick.row : pick_entry(await deps.history(), args.entry, "history entry");
      await deps.open(ctx, picked.url, args.where);
    },
    // Exact address only: a fuzzy pick, as `open` makes, could delete a near match for a typo. `deleteUrl` gives no error for an address it does not hold, so the check comes first.
    delete: async (ctx: CommandContext, args: { url: string }) => {
      if (await deps.is_private(ctx)) throw new RuntimeRefusal("no history in a private window");
      if (!(await deps.visited(args.url))) throw new RuntimeRefusal(`no history entry for ${args.url}`);
      await deps.delete(args.url);
    },
  };
}

export const browser_history_deps: HistoryDeps = {
  history: async () => history_items(await fallback_history()),
  pick: (text) => rank_pick_history(text),
  is_private: async (ctx) => ctx.tab_id !== undefined && (await browser.tabs.get(ctx.tab_id)).incognito,
  open: (ctx, url, where) => open_in(ctx, url, where),
  visited: async (url) => (await browser.history.getVisits({ url })).length > 0,
  delete: (url) => browser.history.deleteUrl({ url }),
};

const handlers = make_history_handlers(browser_history_deps);

define("history.open", {
  name: "history",
  label: "Open history entry",
  intent: "Open a history entry chosen by title or address.",
  params: [{ name: "entry", type: "string", rest: true, main: true, values: { from: "history" } }, WHERE_PARAM],
  bridge: false,
  runs_in: "background",
  run: (ctx, args) => handlers.open(ctx, args),
});

define("history.delete", {
  label: "Delete history entry",
  intent: "Delete every visit to one address from the history. The address must match exactly. A bookmark, quickmark or mark at the address stays.",
  params: [{ name: "url", type: "string", rest: true, main: true, format: "url", values: { from: "history" } }],
  bridge: false,
  runs_in: "background",
  modes: ["normal", "list_history"],
  run: (ctx, args) => handlers.delete(ctx, args),
});
