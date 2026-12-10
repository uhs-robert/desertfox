// What list mode needs to know about each kind of row. A new kind adds its name to `RowKind`, builds `kind` and `row_ref` on its rows and registers here. The session holds no per-kind logic.

import type { RowKind } from "../shared/completion/sources.ts";
import type { LIST_KIND_MODES } from "../shared/command.ts";
import type { LiveKind, Peek } from "../shared/completion/live.ts";

export type ListKind = {
  // The word in the prompt, the note and "select a ... row first".
  name: string;
  // The keymap mode of the kind's letters.
  mode: (typeof LIST_KIND_MODES)[number];
  // The commands that act on the kind's rows, by command id. `removes` says whether a call takes its rows out of the list, so the cursor moves off them.
  // `drops_at_cursor` says whether a call moves the marked rows beside the highlighted row, which the session passes as `to` and `side`.
  verbs: Record<string, { removes: (verb_args: Record<string, unknown> | undefined) => boolean; drops_at_cursor?: (verb_args: Record<string, unknown> | undefined) => boolean }>;
  // The fetched sources whose rows a verb changes. The page reads them again after the verb answers. A kind whose rows the tab model patches has none.
  stale_after_verb?: readonly LiveKind[];
  // The refs of the rows that still exist, in the order a verb acts on them, or undefined before the kind's source has a snapshot. A mark whose ref is missing here is dropped.
  live_refs: (peek: Peek) => readonly string[] | undefined;
  // The args that name the rows a verb acts on, one record for each call. The page makes the calls in order, one after the other, and each one answers on its own, so a refused row never stops the rest.
  target: (refs: readonly string[]) => Record<string, unknown>[];
};

// The tab ids go with the verb as `tabs`, which the background accepts only from a line that redeemed its ticket.
export const LIST_KINDS: Record<RowKind, ListKind> = {
  tab: {
    name: "tab",
    mode: "list_tab",
    verbs: { "tab.act": { removes: (verb_args) => verb_args?.action === "close", drops_at_cursor: (verb_args) => verb_args?.action === "move" } },
    live_refs: (peek) => peek("tabs")?.map((tab) => String(tab.id)),
    target: (refs) => [{ tabs: refs.join(" ") }],
  },
  // Each key goes with its own call of the delete command, which takes one key.
  mark: {
    name: "mark",
    mode: "list_mark",
    verbs: { "mark.delete": { removes: () => true } },
    stale_after_verb: ["marks"],
    live_refs: (peek) => peek("marks")?.map((item) => item.name),
    target: (refs) => refs.map((key) => ({ mark: key })),
  },
  // The list holds the configured quickmarks too, which the verb refuses with its own message. The rows come from `quickmarks` or `saved_quickmarks`. Either source can be the older snapshot, so the refs of both count. A list of the saved ones never fetches the full table.
  quickmark: {
    name: "quickmark",
    mode: "list_quickmark",
    verbs: { "quickmark.delete": { removes: () => true } },
    stale_after_verb: ["quickmarks", "saved_quickmarks"],
    live_refs: (peek) => {
      const cached = [peek("quickmarks"), peek("saved_quickmarks")].filter((items) => items !== undefined);
      return cached.length === 0 ? undefined : [...new Set(cached.flatMap((items) => items.map((item) => item.name)))];
    },
    target: (refs) => refs.map((key) => ({ quickmark: key })),
  },
};

// The kind a verb command belongs to.
export const kind_of_verb = (command_id: string): RowKind | undefined => (Object.keys(LIST_KINDS) as RowKind[]).find((kind) => command_id in LIST_KINDS[kind].verbs);

// The kind whose mode the keys panel and the `?` label show before a list mode starts.
export const DEFAULT_LIST_KIND: RowKind = "tab";
