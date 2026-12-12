// What list mode needs to know about each kind of row, inside the list chunk. A new kind adds its name to `RowKind`, builds `kind` and `row_ref` on its rows, registers here and adds its head to `list_kind_heads.ts`. The session holds no per-kind logic.

import { normalize_session_name } from "../shared/session_name.ts";
import type { Row, RowKind } from "../shared/completion/sources.ts";
import type { LiveKind, Peek } from "../shared/completion/live.ts";

export type ListKind = {
  // The commands that act on the kind's rows, by command id. `removes` says whether a call takes its rows out of the list, so the cursor moves off them.
  // `drops_at_cursor` says whether a call moves the marked rows beside the highlighted row, which the session passes as `to` and `side`.
  // `highlighted_only` makes a call ignore the marks, for a verb that one value cannot serve for many rows. `lands_on` gives the ref the row has after the call, so the cursor follows a row whose ref changes. `clears_marks` drops every mark when the call runs, for a verb that changes the refs of rows other than its own. `unmarks_acted` drops the marks of the rows it acts on when the call runs, for a kind whose source cannot tell the page that a row is gone. `target_key` is the param that carries the row's ref, where it is not the kind's usual one. `line_arg` is a param name, then the command ids: the param is copied from the typed line when it runs one of them, so a folder filter on the line still limits the verb. `prefill` gives the text the value picker opens with, from the highlighted row.
  verbs: Record<string, { removes: (verb_args: Record<string, unknown> | undefined) => boolean; drops_at_cursor?: (verb_args: Record<string, unknown> | undefined) => boolean; highlighted_only?: true; clears_marks?: true; unmarks_acted?: true; target_key?: string; prefill?: (row: Row) => string; line_arg?: readonly [param: string, ...ids: string[]]; lands_on?: (verb_args: Record<string, unknown>) => string | undefined }>;
  // The fetched sources whose rows a verb changes. The page reads them again after the verb answers. A kind whose rows the tab model patches has none.
  stale_after_verb?: readonly LiveKind[];
  // The refs of the rows that still exist, in the order a verb acts on them, or undefined before the kind's source has a snapshot. A mark whose ref is missing here is dropped. Without a snapshot a verb acts on the marks in the order they were made.
  live_refs: (peek: Peek) => readonly string[] | undefined;
  // The args that name the rows a verb acts on, one record for each call. The page makes the calls in order, one after the other, and each one answers on its own, so a refused row never stops the rest.
  target: (refs: readonly string[], key?: string) => Record<string, unknown>[];
};

// The tab ids go with the verb as `tabs`, which the background accepts only from a line that redeemed its ticket.
export const LIST_KINDS: Record<RowKind, ListKind> = {
  tab: {
    verbs: { "tab.act": { removes: (verb_args) => verb_args?.action === "close", drops_at_cursor: (verb_args) => verb_args?.action === "move" } },
    live_refs: (peek) => peek("tabs")?.map((tab) => String(tab.id)),
    target: (refs) => [{ tabs: refs.join(" ") }],
  },
  // Each key goes with its own call of the delete command, which takes one key.
  mark: {
    verbs: { "mark.delete": { removes: () => true } },
    stale_after_verb: ["marks"],
    live_refs: (peek) => peek("marks")?.map((item) => item.name),
    target: (refs) => refs.map((key) => ({ mark: key })),
  },
  // The list holds the configured quickmarks too, which the verb refuses with its own message. The rows come from `quickmarks` or `saved_quickmarks`. Either source can be the older snapshot, so the refs of both count. A list of the saved ones never fetches the full table.
  quickmark: {
    verbs: { "quickmark.delete": { removes: () => true } },
    stale_after_verb: ["quickmarks", "saved_quickmarks"],
    live_refs: (peek) => {
      const cached = [peek("quickmarks"), peek("saved_quickmarks")].filter((items) => items !== undefined);
      return cached.length === 0 ? undefined : [...new Set(cached.flatMap((items) => items.map((item) => item.name)))];
    },
    target: (refs) => refs.map((key) => ({ quickmark: key })),
  },
  // Names can hold spaces, so each row goes with its own call and a record, never a joined string. A rename takes one new name, so it acts on the highlighted row only and the cursor follows the row to its new name.
  session: {
    verbs: { "session.delete": { removes: () => true }, "session.rename": { removes: () => false, highlighted_only: true, lands_on: (verb_args) => (typeof verb_args.to === "string" ? normalize_session_name(verb_args.to) : undefined) } },
    stale_after_verb: ["sessions"],
    live_refs: (peek) => peek("sessions")?.map((item) => item.name),
    target: (refs) => refs.map((name) => ({ name })),
  },
  // A workspace's name is unique too. Closing names it in `name`, but rename and number already use `name` or `number` for their value, so they name the row in `workspace`. Both act on the highlighted row only, and a number reorders the rows without changing the ref. A number also swaps the numeric names of two workspaces, so a mark could name another row afterwards, and the call clears every mark.
  workspace: {
    verbs: {
      "workspace.close": { removes: () => true },
      "workspace.rename": { removes: () => false, highlighted_only: true, target_key: "workspace", lands_on: (verb_args) => (typeof verb_args.name === "string" ? normalize_session_name(verb_args.name) : undefined) },
      "workspace.number": { removes: () => false, highlighted_only: true, clears_marks: true, target_key: "workspace" },
    },
    stale_after_verb: ["workspaces", "here_workspaces"],
    live_refs: (peek) => {
      const cached = [peek("workspaces"), peek("here_workspaces")].filter((items) => items !== undefined);
      return cached.length === 0 ? undefined : [...new Set(cached.flatMap((items) => items.map((item) => item.name)))];
    },
    target: (refs, key = "name") => refs.map((name) => ({ [key]: name })),
  },
  // The ref is the guid of the newest copy of an address, which stays when a bookmark is renamed, edited or moved. Each verb acts on every copy of that address, and a remove from a line with `--folder=` only on the copies inside it. Rename and edit act on the highlighted row only, and the edit starts from the row's address, which its description holds.
  bookmark: {
    verbs: {
      "bookmark.remove": { removes: () => true, line_arg: ["folder", "bookmark.open", "bookmark.remove"] },
      "bookmark.rename": { removes: () => false, highlighted_only: true },
      "bookmark.edit_url": { removes: () => false, highlighted_only: true, prefill: (row) => row.description },
      "bookmark.move": { removes: () => false },
    },
    stale_after_verb: ["bookmarks"],
    live_refs: (peek) => peek("bookmarks")?.rows.flatMap((row) => (row.id ? [row.id] : [])),
    target: (refs) => refs.map((id) => ({ id })),
  },
  // The ref is the address. The rows come ranked from the background, not from a fetched source, so there is no snapshot to check marks against: x drops its own marks, and the ranking drops the deleted rows when the history reports their removal.
  history: {
    verbs: { "history.delete": { removes: () => true, unmarks_acted: true } },
    live_refs: () => undefined,
    target: (refs) => refs.map((url) => ({ url })),
  },
  // The ref is the group id, which no rename changes. The line is an iframe in the tab it sits in, so closing the group that holds that tab ends the page that sends the next calls. `live_refs` gives the order a verb acts on the rows, so that group goes last. The tab model patches the rows, so no verb reads them again. Closing a group closes its tabs, and the model drops the row as they go. A rename acts on the highlighted row only.
  group: {
    verbs: { "tabgroup.close": { removes: () => true }, "tabgroup.name": { removes: () => false, highlighted_only: true } },
    live_refs: (peek) => {
      const items = peek("groups");
      return items && [...items.filter((item) => !item.holds_line), ...items.filter((item) => item.holds_line)].flatMap((item) => (item.ref === undefined ? [] : [item.ref]));
    },
    target: (refs) => refs.map((id) => ({ id })),
  },
  // The ref is the browser window id. The number shifts when any earlier window closes, so a mark made on a number could name another window by the time x runs. A mark of a window that closed drops with the next read of the list.
  window: {
    verbs: { "window.close": { removes: () => true } },
    stale_after_verb: ["windows"],
    live_refs: (peek) => peek("windows")?.map((item) => String(item.id)),
    target: (refs) => refs.map((id) => ({ id })),
  },
};
