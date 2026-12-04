// What list mode needs to know about each kind of row. A new kind adds its name to `RowKind`, builds `kind` and `row_ref` on its rows and registers here. The session holds no per-kind logic.

import type { RowKind } from "../shared/completion/sources.ts";
import type { LIST_KIND_MODES } from "../shared/command.ts";
import type { TabItem } from "../shared/messages/content.ts";

export type ListKind = {
  // The word in the prompt, the note and "select a ... row first".
  name: string;
  // The keymap mode of the kind's letters.
  mode: (typeof LIST_KIND_MODES)[number];
  // The commands that act on the kind's rows, by command id. `removes` says whether a call takes its rows out of the list, so the cursor moves off them.
  // `drops_at_cursor` says whether a call moves the marked rows beside the highlighted row, which the session passes as `to` and `side`.
  verbs: Record<string, { removes: (verb_args: Record<string, unknown> | undefined) => boolean; drops_at_cursor?: (verb_args: Record<string, unknown> | undefined) => boolean }>;
  // The refs of the rows that still exist, in the order a verb acts on them, or undefined before the kind's source has a snapshot. A mark whose ref is missing here is dropped.
  // Each kind widens the parameter with its own source.
  live_refs: (sources: { tabs?: () => readonly TabItem[] | undefined }) => readonly string[] | undefined;
  // The args that name the rows a verb acts on.
  target: (refs: readonly string[]) => Record<string, unknown>;
};

// The tab ids go with the verb as `tabs`, which the background accepts only from a line that redeemed its ticket.
export const LIST_KINDS: Record<RowKind, ListKind> = {
  tab: {
    name: "tab",
    mode: "list_tab",
    verbs: { "tab.act": { removes: (verb_args) => verb_args?.action === "close", drops_at_cursor: (verb_args) => verb_args?.action === "move" } },
    live_refs: ({ tabs }) => tabs?.()?.map((tab) => String(tab.id)),
    target: (refs) => ({ tabs: refs.join(" ") }),
  },
};

// The kind a verb command belongs to.
export const kind_of_verb = (command_id: string): RowKind | undefined => (Object.keys(LIST_KINDS) as RowKind[]).find((kind) => command_id in LIST_KINDS[kind].verbs);

// The kind whose mode the keys panel and the `?` label show before a list mode starts.
export const DEFAULT_LIST_KIND: RowKind = "tab";
