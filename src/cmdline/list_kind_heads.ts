// The part of each row kind's list mode that the page needs before the list chunk loads: the word in the prompt, the keymap mode and the verb command ids. The rest of a kind is in `list_kinds.ts`, inside the chunk, and a test checks that its verbs match these ids. A new kind adds its head here.

import type { LIST_KIND_MODES } from "../shared/command.ts";
import type { RowKind } from "../shared/completion/sources.ts";

export type ListKindHead = {
  // The word in the prompt, the note and "select a ... row first".
  name: string;
  // The keymap mode of the kind's letters.
  mode: (typeof LIST_KIND_MODES)[number];
  // The ids of the commands that act on the kind's rows.
  verbs: readonly string[];
};

export const LIST_KIND_HEADS: Record<RowKind, ListKindHead> = {
  tab: { name: "tab", mode: "list_tab", verbs: ["tab.act"] },
  mark: { name: "mark", mode: "list_mark", verbs: ["mark.delete"] },
  quickmark: { name: "quickmark", mode: "list_quickmark", verbs: ["quickmark.delete"] },
  session: { name: "session", mode: "list_session", verbs: ["session.delete", "session.rename"] },
  workspace: { name: "workspace", mode: "list_workspace", verbs: ["workspace.close", "workspace.rename", "workspace.number"] },
  bookmark: { name: "bookmark", mode: "list_bookmark", verbs: ["bookmark.remove", "bookmark.rename", "bookmark.edit_url", "bookmark.move"] },
  history: { name: "history", mode: "list_history", verbs: ["history.delete"] },
  group: { name: "group", mode: "list_group", verbs: ["tabgroup.close", "tabgroup.name"] },
  window: { name: "window", mode: "list_window", verbs: ["window.close"] },
};

// The kind a verb command belongs to.
export const kind_of_verb = (command_id: string): RowKind | undefined => (Object.keys(LIST_KIND_HEADS) as RowKind[]).find((kind) => LIST_KIND_HEADS[kind].verbs.includes(command_id));

// The kind whose mode the keys panel and the `?` label show before a list mode starts.
export const DEFAULT_LIST_KIND: RowKind = "tab";
