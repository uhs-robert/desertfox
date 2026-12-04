// What list mode needs to know about each kind of row. A new kind adds its name to `RowKind`, builds `kind` and `row_ref` on its rows and registers here. The session holds no per-kind logic.

import type { RowKind } from "../shared/completion/sources.ts";
import type { LIST_KIND_MODES } from "../shared/command.ts";
import type { TabItem } from "../shared/messages/content.ts";

export type ListKind = {
  // The word in the prompt, the note and "select a ... row first".
  name: string;
  // The keymap mode of the kind's letters.
  mode: (typeof LIST_KIND_MODES)[number];
  // The command every verb of the kind runs through. The keymap binds its letters to it.
  verb_id: string;
  // The refs of the rows that still exist, in the order a verb acts on them, or undefined before the kind's source has a snapshot. A mark whose ref is missing here is dropped.
  live_refs: (sources: { tabs?: () => readonly TabItem[] | undefined }) => readonly string[] | undefined;
  // The args that name the rows a verb acts on.
  target: (refs: readonly string[]) => Record<string, unknown>;
  // Whether the verb takes its rows out of the list, so the cursor moves off them.
  removes: (verb_args: Record<string, unknown> | undefined) => boolean;
};

// The tab ids go with the verb as `tabs`, which the background accepts only from a line that redeemed its ticket.
export const LIST_KINDS: Record<RowKind, ListKind> = {
  tab: {
    name: "tab",
    mode: "list_tab",
    verb_id: "tab.act",
    live_refs: ({ tabs }) => tabs?.()?.map((tab) => String(tab.id)),
    target: (refs) => ({ tabs: refs.join(" ") }),
    removes: (verb_args) => verb_args?.action === "close",
  },
};

// The kind a verb command belongs to.
export const kind_of_verb = (command_id: string): RowKind | undefined => (Object.keys(LIST_KINDS) as RowKind[]).find((kind) => LIST_KINDS[kind].verb_id === command_id);

// The kind whose mode the keys panel and the `?` label show before a list mode starts.
export const DEFAULT_LIST_KIND: RowKind = "tab";
