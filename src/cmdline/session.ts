// The state of one open command line, apart from the DOM: the text, the inline message, the completion list and the
// history walk. A key from the keymap arrives as a command id and becomes an effect for the page to carry out.

import { FINDER_PARAM } from "../shared/anything_ref.ts";
import type { LIST_KIND_MODES } from "../shared/command.ts";
import type { Invocation } from "../shared/invocation.ts";
import type { LiveKind, Peek } from "../shared/completion/live.ts";
import type { ContainerStore } from "../shared/messages/content.ts";
import type { ParseResult } from "../shared/registry/index.ts";
import { rank } from "../shared/score.ts";
import { kind_of_mark, mark_key } from "../shared/completion/sources.ts";
import type { Completion, RowKind } from "../shared/completion/sources.ts";
import type { ChunkRead } from "./chunk_loader.ts";
import { create_history_cursor } from "./history_cursor.ts";
import { DEFAULT_LIST_KIND, kind_of_verb, LIST_KIND_HEADS } from "./list_kind_heads.ts";
import type { ListChunkApi, ListCtx, ListOps, Picking, Range } from "./list_ops.ts";
import { LIST_OPS_UNAVAILABLE } from "./list_ops_types.ts";

export type Effect =
  | { kind: "render" }
  | { kind: "close" }
  // The text parsed. `text` is what to put in the history.
  | { kind: "submit"; invocation: Invocation; text: string }
  // Enter on a search line: the search keeps its match.
  | { kind: "find_commit" }
  // Open the help page at this command.
  | { kind: "help"; command_id: string }
  // A verb on the marked rows, or the highlighted one: the page runs it with the kind's target args (for tabs, `tabs` set to the ids), which the key press fixed, and keeps the line open. A kind whose command takes one row at a time gives one invocation for each row, and the page runs them in order.
  // The rows change when the source's patch arrives, so the refs never follow them.
  // `kind_name` is the word for the kind's rows in a note. `stale_after_verb` names the fetched sources the page reads again once the verb answers, for a kind that has any.
  // `move` is set for a drop. The page hands it back to `cancel_move` when the answer says no patch will follow.
  | { kind: "run_verb"; kind_name: string; stale_after_verb?: readonly LiveKind[]; invocations: Invocation[]; move?: PendingMove }
  // Escape or `vim.enter` in the typing line: the page starts vim mode, or goes back to it from an insert.
  | { kind: "vim" }
  // `list.keys`: the page shows its keys panel. The page closes an open panel itself, before the matcher.
  | { kind: "keys" };

// A drop that waits for its patch: the key of the row the highlight goes to, the moved refs, and where they must sit once the patch lands.
export type PendingMove = { key: string; refs: readonly string[]; to: string; side: "before" | "after" };

export type SessionDeps = {
  history: readonly string[];
  parse: (text: string) => ParseResult;
  // An error for a parsed command that cannot run yet, for example a required value left out. The line stays open.
  // Undefined when the command is fine. The pre-check must not touch the ticket, the port or `run`.
  precheck?: (invocation: Invocation) => string | undefined;
  // What the list offers for a text and a caret. Without it the line has no list.
  complete?: ((text: string, caret: number) => Completion) | undefined;
  // The line is a page search. Its text is a pattern and no command: Enter commits it, and the history and the list stay off.
  search?: boolean;
  // What the sources hold now, with no fetch. The tab model's rows, hidden tabs included, are undefined before its first snapshot, and the selection is checked against them. Every other kind is undefined until its fetch lands.
  peek?: Peek;
  // Whether a verb of a kind that reads its rows again is still running. Its keys do nothing meanwhile, and the session keeps its state as it was.
  busy?: () => boolean;
  // The containers a tab list can reopen tabs in. Empty on a private line, which has none.
  containers?: readonly ContainerStore[];
  // Whether a command takes a param of this name. Shift+Enter sets `where` on the commands that have one.
  has_param?: (command_id: string, name: string) => boolean;
  // The id of the command a typed word names, for help when no row is selected.
  command_id_of?: (word: string) => string | undefined;
  // Whether the help page has a card for a command. Snippets have none. Without it every command has one.
  has_help?: (command_id: string) => boolean;
  // The label of the key bound to `list.keys` in list mode, which the note names. Undefined when none is bound.
  keys_key?: string | undefined;
  // The list chunk (`cmdline_list.js`): reading it starts the load, and the page completes again when it lands. Without it list keys do nothing.
  list_chunk?: () => ChunkRead<ListChunkApi>;
  // Whether Escape in the typing line enters vim mode. Without it Escape closes the list and then the line.
  vim_escape_?: () => boolean;
  // List mode ended and the user types on. Escape out of list mode does not call it.
  types_again_?: () => void;
};

const NO_ROWS: Completion["rows"] = [];

// The commands that act on the list's rows, so they can wait for rows on their way (`waits_for_rows`). Enter acts on rows only in the finder, and Up and Down only once the line is edited.
export const ROW_COMMANDS: ReadonlySet<string> = new Set(["cmdline.next_completion", "cmdline.prev_completion", "cmdline.history", "cmdline.submit", ...Object.values(LIST_KIND_HEADS).flatMap((head) => head.verbs), "list.select", "list.move"]);

// The commands that run in the list chunk. A key for one waits while the chunk loads.
export const LIST_CHUNK_COMMANDS: ReadonlySet<string> = new Set([...Object.values(LIST_KIND_HEADS).flatMap((head) => head.verbs), "list.select"]);

export function create_session(deps: SessionDeps) {
  const peek: Peek = (kind) => deps.peek?.(kind);
  const cursor = create_history_cursor(deps.history);
  let text = "";
  let caret = 0;
  // Shown under the line: a parse error or a warning. Any edit clears it.
  let message: string | undefined;
  // The list for the text the user typed. It stays the same while a row is previewed. Undefined after a history step.
  let completion: Completion | undefined;
  // Escape closes the list and keeps the line. Typing opens it again.
  let list_shown = true;
  // The previewed row, or -1 before the first Tab, Up or Down.
  let selected = -1;
  // True until the user types, clears or uses a completion key. A fresh line keeps Up and Down for the history, so `:` then Up still recalls the last command.
  let fresh = true;
  // The rows marked with `list.select`, by mark key (kind and row ref, see `mark_key`). Filtering does not touch them. A row that leaves its source drops out.
  const selection = new Set<string>();
  // A range in progress (`v`, `V`).
  let range: Range | undefined;
  // After a removing verb, the mark key of the row the highlight moves to once the removed rows are gone from the list.
  let cursor_after_close: string | undefined;
  // After a drop, the mark key of the first moved row and where the moved rows must sit. The highlight goes there once they do.
  let cursor_after_move: PendingMove | undefined;
  // The picker for a verb that asks for a value (the container of `c`, the group of `ga`), open over a list. Only the list chunk opens one, so the chunk is in whenever this is set.
  let picking: Picking | undefined;
  // List mode: the keys of the kind's mode act on the rows and type nothing. Tab starts it on a row of a kind that has one, and `list_kind` is that kind. Typing, `i` and Escape end it. A picker, which opens from it, types its own text and brings it back.
  let list_kind: RowKind | undefined;
  let ops: ListOps | undefined;
  // The list operations, once the chunk is in. Reading starts the load, which the page's `list_chunk` does on its first read.
  const list_ops = (): ListOps | undefined => {
    if (ops) return ops;
    const read = deps.list_chunk?.();
    if (read?.ready) {
      ops = read.api.create_list_ops(ctx);
      // A load that took longer than the hold limit is not a failure.
      if (message === LIST_OPS_UNAVAILABLE) message = undefined;
    }
    return ops;
  };
  const list_chunk_loading = () => {
    if (ops) return false;
    const read = deps.list_chunk?.();
    return read !== undefined && !read.ready && !read.failed;
  };
  // A list key that finds no chunk, because it failed to load or the hold ran out, says so and changes nothing.
  const list_unavailable = (): Effect => {
    message = LIST_OPS_UNAVAILABLE;
    return { kind: "render" };
  };
  const in_list_mode = () => list_kind !== undefined && !picking;
  // The kind the keys act for: the highlighted row's when it has one, else the kind the list mode started with. In a mixed list the mode follows the cursor.
  const active_kind = (): RowKind | undefined => {
    const row_kind = rows()[highlighted()]?.kind;
    return row_kind ?? list_kind;
  };
  // The text and caret the list was ranked for. While a row is previewed, `text` differs from it.
  let saved: { text: string; caret: number } | undefined;

  // The text a muted match refused. Enter on it does nothing, so a half name never starts a workspace or moves tabs. Any change of the text ends it, except a history step: a recall of the same line stays refused.
  let refused_text: string | undefined;

  const replace_text = (next: string) => {
    text = next;
    message = undefined;
    refused_text = undefined;
  };

  // Any line ranks as the page's completer does, and the picker's line as the list chunk does.
  const complete = (at_text: string, at_caret: number): Completion | undefined => {
    return picking ? ops!.picker_completion_(at_text, at_caret) : deps.complete?.(at_text, at_caret);
  };
  const rows = () => (completion && list_shown ? completion.rows : NO_ROWS);

  // The previewed row, else the finder's first row while a query is typed. -1 when no row is highlighted.
  const highlighted = () => (selected >= 0 ? selected : completion?.highlight_first && rows().length > 0 ? 0 : -1);

  // New typed text ends any preview: the list ranks what is now in the line.
  const refresh = () => {
    completion = complete(text, caret);
    list_shown = true;
    selected = -1;
    saved = undefined;
    accepted = undefined;
    cursor_after_close = undefined;
    cursor_after_move = undefined;
  };

  // The row the user accepted (a click, or Tab with one match) by mark key, and the text before it. The line holds a tab's number, so a model change renumbers it.
  let accepted: { key: string; base: { text: string; caret: number } } | undefined;

  // Takes the previewed row into the line for good and ranks the new text.
  const accept = () => {
    // The rerank below drops the rows the range ran over.
    range = undefined;
    const row = completion?.rows[selected];
    const key = row && mark_key(row);
    const base = saved;
    refresh();
    if (key !== undefined && base) accepted = { key, base };
  };

  // A row insert often ends in a space, so a space already after the span would double it. The caret goes past the kept space.
  const apply_pick = (base_text: string, span: { start: number; end: number }, insert: string): number => {
    const tail = base_text.slice(span.end);
    const placed = tail.startsWith(" ") ? insert.replace(/ $/, "") : insert;
    replace_text(base_text.slice(0, span.start) + placed + tail);
    return span.start + insert.length;
  };

  // The line shows the row in place of the span the list was ranked for.
  const preview = (index: number) => {
    const row = completion?.rows[index];
    if (!completion || !row) return;
    const base = (saved ??= { text, caret });
    // A new preview replaces the accepted row, so a model change follows the preview.
    accepted = undefined;
    selected = index;
    // Queued motion replayed after the hold limit must not hide the note that says the key before it did nothing.
    const kept_unavailable = message === LIST_OPS_UNAVAILABLE;
    caret = apply_pick(base.text, completion, row.insert);
    if (kept_unavailable) message = LIST_OPS_UNAVAILABLE;
    if (range) ops!.apply_range_();
  };

  // The accepted row, found again by mark key in the list ranked for the text before the accept. Its new insert goes into the line, or the typed text returns when the row is gone.
  const follow_accepted = ({ key, base }: NonNullable<typeof accepted>) => {
    const kept_message = message;
    const ranked = complete(base.text, base.caret);
    const row = ranked?.rows.find((candidate) => mark_key(candidate) === key);
    if (ranked && row) {
      caret = apply_pick(base.text, ranked, row.insert);
    } else {
      replace_text(base.text);
      caret = base.caret;
    }
    refresh();
    if (row) accepted = { key, base };
    message = kept_message;
  };

  // Shown under a search line in place of the usage.
  let status = "";

  const submit = (where?: unknown): Effect => {
    if (picking) return ops!.choose_value_();
    if (refused_text === text) {
      message = refused_message;
      return { kind: "render" };
    }
    if (deps.search) return text === "" ? { kind: "close" } : { kind: "find_commit" };
    const typed_line = text.replace(/^[\s:]+/, "").trim();
    if (typed_line === "") return { kind: "close" };
    // A prompt opens a flag value in a double quote (`--group="`), so the line closes one left open at its end.
    const line = deps.parse(typed_line).kind === "error" && deps.parse(`${typed_line}"`).kind !== "error" ? `${typed_line}"` : typed_line;
    const parsed = deps.parse(line);
    if (parsed.kind === "error") {
      message = parsed.error;
      return { kind: "render" };
    }
    if (parsed.kind === "help") {
      message = parsed.usage;
      return { kind: "render" };
    }
    let invocation = parsed.invocation;
    // The finder acts on the highlighted row, not on the text: a repeated title or address cannot pick the wrong one.
    const finder_row = completion?.highlight_first ? rows()[highlighted()] : undefined;
    if (finder_row?.ref !== undefined) invocation = { ...invocation, args: { ...invocation.args, [FINDER_PARAM]: finder_row.ref } };
    // Shift+Enter: where the page opens replaces the command's own, on a command that has one. The compiled keymap fills an optional enum with "", so plain Enter arrives with an empty where.
    if (typeof where === "string" && where !== "" && deps.has_param?.(invocation.id, "where")) invocation = { ...invocation, args: { ...invocation.args, where } };
    const problem = deps.precheck?.(invocation);
    if (problem !== undefined) {
      message = problem;
      return { kind: "render" };
    }
    return { kind: "submit", invocation, text: line };
  };

  const NOT_PICKABLE = "shown in another window";
  // A muted row with a tag or a lead stands for something another window shows. Any other muted row is a note whose own text says why, so it gets no message.
  const not_pickable_message = (): string => (rows().some((row) => row.muted && (row.tag !== undefined || row.lead !== undefined)) ? NOT_PICKABLE : "");
  let refused_message = NOT_PICKABLE;
  const refuse_muted = () => {
    refused_message = message = not_pickable_message();
    refused_text = text;
  };

  // The next row that is not muted, `step` rows at a time from `start`. Tab wraps and makes at most one lap, so a list of muted rows selects
  // nothing and ends. Up and Down stop at the ends.
  const next_pickable = (start: number, step: 1 | -1, wrap: boolean): number | undefined => {
    const count = rows().length;
    for (let hop = 1; hop <= count; hop += 1) {
      const index = wrap ? (((start + step * hop) % count) + count) % count : start + step * hop;
      if (index < 0 || index >= count) return undefined;
      if (!rows()[index]!.muted) return index;
    }
    return undefined;
  };

  // Marks belong to one kind of list: starting list mode on another kind drops them. The list chunk starts loading here.
  const enter_list = (kind: RowKind) => {
    for (const key of selection) if (kind_of_mark(key) !== kind) selection.delete(key);
    list_kind = kind;
    list_ops();
  };

  // Tab and Shift-Tab wrap around and step over muted rows. A single match goes into the line at once, and then the list ranks the new text.
  const cycle = (step: 1 | -1, into_list = false): Effect => {
    fresh = false;
    cursor_after_close = undefined;
    cursor_after_move = undefined;
    if (!completion) refresh();
    list_shown = true;
    const count = rows().length;
    const target = next_pickable(selected < 0 ? (step === 1 ? -1 : count) : selected, step, true);
    // A finder list mixes rows: only a row of a kind with a list mode starts it.
    const target_kind = into_list && target !== undefined ? rows()[target]?.kind : undefined;
    if (target === undefined) {
      if (count > 0) refuse_muted();
    } else if (count === 1 && selected < 0 && target_kind === undefined) {
      preview(0);
      accept();
    } else {
      preview(target);
      if (target_kind !== undefined) enter_list(target_kind);
    }
    return { kind: "render" };
  };

  // Up and Down stop at the ends and step over muted rows. They never leave the list for the history. At the end the highlighted row is
  // previewed again, which is how the finder's first row (highlighted, not selected) takes the line.
  const step_selection = (direction: unknown): Effect => {
    cursor_after_close = undefined;
    cursor_after_move = undefined;
    const count = rows().length;
    const at = highlighted();
    const forward = direction === "next";
    const target = next_pickable(forward || at >= 0 ? at : count, forward ? 1 : -1, false);
    if (target !== undefined) preview(target);
    else if (at >= 0 && !rows()[at]?.muted) preview(at);
    else if (count > 0 && rows().every((row) => row.muted)) refuse_muted();
    return { kind: "render" };
  };

  // The selected row decides. With none selected, the command word already typed does.
  const help = (): Effect => {
    const row = completion?.rows[highlighted()];
    const word = text.replace(/^[\s:]+/, "").split(/\s/, 1)[0] ?? "";
    // A history recall leaves `selected` set with no row behind it, so the row decides, not the index.
    const command_id = row ? row.id : deps.command_id_of?.(word);
    if (command_id !== undefined && (deps.has_help?.(command_id) ?? true)) return { kind: "help", command_id };
    message = row ? "this row has no command help" : "no command to show help for";
    return { kind: "render" };
  };

  // Marks belong to their list: a list with no row of a kind hides its marks, so they neither act nor clear there.
  const on_marked_list = () => rows().some((row) => row.kind !== undefined);

  // The picker's rows do not change with the tabs, so ranking the same base again keeps every row, the preview and its insert where they are and only moves the highlight.
  const rerank_picker_rows = () => void (completion = complete(saved?.text ?? text, saved?.caret ?? caret));

  // Rows move like Up and Down: they stop at the ends. The first and last row skip muted ones.
  const move_in_list = (to: unknown): Effect => {
    if (to === "next" || to === "prev") return step_selection(to);
    cursor_after_close = undefined;
    cursor_after_move = undefined;
    const target = to === "first" ? next_pickable(-1, 1, false) : next_pickable(rows().length, -1, false);
    if (target !== undefined) preview(target);
    return { kind: "render" };
  };

  const leave_list = () => {
    list_kind = undefined;
    range = undefined;
    caret = text.length;
  };

  const walk_history = (direction: unknown): Effect => {
    if (deps.search) return { kind: "render" };
    // The picker has no history, so Up and Down with no row to step to must not replace the typed name.
    if (picking && rows().length === 0) return { kind: "render" };
    if (!fresh && rows().length > 0) return step_selection(direction);
    const next = direction === "next" ? cursor.next() : cursor.prev(text);
    if (next !== undefined) {
      text = next;
      message = undefined;
      caret = next.length;
      completion = undefined;
    }
    return { kind: "render" };
  };

  // Tabs or bookmarks arrived or changed. The list ranks again. A closed list stays closed.
  // A previewed marked row stays on the same row by mark key: its number in the line follows the tab, and a row that is gone ends the preview.
  // Any other previewed row stays as it is.
  const rank_for_source = () => {
    // A mark exists only once the chunk is in.
    const gone = (key: string) => ops?.is_gone_(key) === true;
    for (const key of selection) if (gone(key)) selection.delete(key);
    if (range) range = gone(range.anchor) ? undefined : { ...range, base: range.base.filter((key) => !gone(key)) };
    if (!completion) return;
    if (picking) return rerank_picker_rows();
    if (accepted) return follow_accepted(accepted);
    if (selected < 0) {
      completion = complete(text, caret);
      return;
    }
    const selected_row = completion.rows[selected];
    const key = selected_row && mark_key(selected_row);
    if (key === undefined || !saved) return;
    const base = saved;
    // The inline note belongs to the last action, not to the text, so the rebuild keeps it.
    const kept_message = message;
    completion = complete(base.text, base.caret);
    const index = completion?.rows.findIndex((row) => mark_key(row) === key) ?? -1;
    const next = index < 0 && cursor_after_close !== undefined ? completion?.rows.findIndex((row) => mark_key(row) === cursor_after_close) ?? -1 : -1;
    if (index < 0) cursor_after_close = undefined;
    if (index >= 0 || next >= 0) preview(index >= 0 ? index : next);
    else {
      selected = -1;
      saved = undefined;
      replace_text(base.text);
      caret = base.caret;
    }
    message = kept_message;
  };

  const ctx: ListCtx = {
    deps_: deps,
    peek_: peek,
    selection_: selection,
    get range_() {
      return range;
    },
    set range_(next) {
      range = next;
    },
    get picking_() {
      return picking;
    },
    set picking_(next) {
      picking = next;
    },
    get cursor_after_close_() {
      return cursor_after_close;
    },
    set cursor_after_close_(next) {
      cursor_after_close = next;
    },
    get cursor_after_move_() {
      return cursor_after_move;
    },
    set cursor_after_move_(next) {
      cursor_after_move = next;
    },
    get message_() {
      return message;
    },
    set message_(next) {
      message = next;
    },
    rank_: rank,
    rows_: rows,
    ranked_rows_: () => completion?.rows,
    highlighted_: highlighted,
    active_kind_: active_kind,
    on_marked_list_: on_marked_list,
    text_: () => text,
    caret_: () => caret,
    saved_: () => saved,
    retype_: (next, next_caret) => {
      fresh = false;
      replace_text(next);
      caret = next_caret;
    },
    set_line_: (next, next_caret) => {
      replace_text(next);
      caret = next_caret;
    },
    refresh_: refresh,
    preview_: preview,
    step_next_: () => step_selection("next"),
  };

  return {
    get_text: () => text,
    get_caret: () => caret,
    get_message: () => message,
    // The prompt text while a picker or list mode is open, else undefined and the page keeps its own.
    get_prompt: (): string | undefined => (picking ? `${picking.param}: ` : list_kind ? `${LIST_KIND_HEADS[list_kind].name}: ` : undefined),
    // The keymap mode the next key reads: the letters of the highlighted row's kind in list mode, else the typing keys.
    get_mode: (): "cmdline" | (typeof LIST_KIND_MODES)[number] => (in_list_mode() ? LIST_KIND_HEADS[active_kind()!].mode : "cmdline"),
    // The keymap mode of the kind the keys panel shows.
    get_list_mode: (): string => LIST_KIND_HEADS[active_kind() ?? DEFAULT_LIST_KIND].mode,
    in_list_mode,
    // How far the list is open: 2 in list mode (a picker opened from it keeps its kind), 1 for the typing line's rows, 0 once Escape hid them.
    list_stage: (): number => (list_kind !== undefined ? 2 : list_shown ? 1 : 0),
    // The rows to draw: none while the list is closed.
    get_rows: rows,
    get_selected: highlighted,
    // The mark keys of the marked rows, which the list draws on their rows.
    get_marks: (): ReadonlySet<string> => selection,
    // Whether a key would act on rows that are still on their way (from the background, or the tabs, bookmarks or engines they rank): the rows of the text before, or none. The page holds it until they land.
    waits_for_rows: (command_id: string, args?: Record<string, unknown>): boolean => {
      // A list key waits for the chunk that acts on the rows.
      // Clearing the selection needs no chunk, and a leave bound after it must not wait either.
      if (list_kind !== undefined && LIST_CHUNK_COMMANDS.has(command_id) && !(command_id === "list.select" && args?.action === "clear") && list_chunk_loading()) return true;
      if (completion?.loading !== true) return false;
      // Enter submits the finder's highlighted row, so it waits for that row. Any other Enter runs the text.
      if (command_id === "cmdline.submit") return completion.highlight_first === true;
      // A fresh line's Up and Down recall the history, not the list.
      if (command_id === "cmdline.history") return !fresh;
      return ROW_COMMANDS.has(command_id);
    },
    // For the note row: the selected row's usage, else "no match" for an empty list, else the typed command's usage.
    get_hint: (): string | undefined => {
      if (deps.search) return status;
      if (in_list_mode()) return `list: ${LIST_KIND_HEADS[list_kind!].name}  ${range ? (range.unmark ? "unmark  " : "range  ") : ""}${deps.keys_key ? `${deps.keys_key} keys  ` : ""}i type`;
      const row = completion?.rows[highlighted()];
      if (row) return row.usage;
      if (completion?.loading) return "loading";
      return completion?.listing && completion.rows.length === 0 ? "no match" : completion?.usage;
    },
    // The user typed or the page inserted a key: the history walk and any preview start over.
    edit: (next: string, next_caret = next.length) => {
      fresh = false;
      if (!picking) {
        if (list_kind) deps.types_again_?.();
        list_kind = undefined;
      }
      range = undefined;
      replace_text(next);
      caret = next_caret;
      cursor.reset();
      refresh();
    },
    // The text the line opens with, as opposed to typing. The line stays fresh.
    open: (initial: string) => {
      list_kind = undefined;
      range = undefined;
      replace_text(initial);
      caret = initial.length;
      refresh();
    },
    source_ready: () => {
      // The note shows only after a load started, so reading here starts none. It clears in any mode once the chunk is in.
      if (list_kind !== undefined || message === LIST_OPS_UNAVAILABLE) list_ops();
      rank_for_source();
      if (cursor_after_move) ops?.land_on_moved_tab_();
    },
    // Ends the wait of that drop, and of no other: the answer of a refused mute must not end a drop's wait.
    cancel_move: (move: PendingMove | undefined) => {
      if (move !== undefined && move === cursor_after_move) cursor_after_move = undefined;
    },
    set_message: (next: string | undefined) => {
      message = next;
    },
    set_status: (next: string) => {
      status = next;
    },
    // A click on a row: the same as moving to it and pressing Tab, so the line takes the row and the list ranks the new text.
    // `index` counts from the first ranked row, not the first drawn one.
    pick: (index: number) => {
      if (!completion?.rows[index] || !list_shown) return;
      if (completion.rows[index].muted) {
        message = not_pickable_message();
        return;
      }
      // A container row stays selected, so Enter reads its store id and not its name, which can repeat.
      if (picking) return preview(index);
      fresh = false;
      cursor_after_close = undefined;
      cursor_after_move = undefined;
      preview(index);
      accept();
    },
    // The caret moved without a change to the text, for example by an arrow key or a click.
    set_caret: (next_caret: number) => {
      // A caret move in list mode types nothing, and ranking again would drop the highlighted row.
      if (next_caret === caret || in_list_mode()) return;
      caret = next_caret;
      refresh();
    },
    // `command_id` is a leaf of the `cmdline` keymap. Ids this piece does not own do nothing.
    run: (command_id: string, args: Record<string, unknown> | undefined, prompt?: { param: string }): Effect => {
      switch (command_id) {
        case "cmdline.submit":
          return submit(args?.where);
        case "cmdline.close":
          return { kind: "close" };
        case "cmdline.history":
          return walk_history(args?.direction);
        case "cmdline.next_completion":
          return cycle(1, args?.into_list === true);
        case "cmdline.prev_completion":
          return cycle(-1, args?.into_list === true);
        case "list.move":
          return move_in_list(args?.to);
        case "list.leave":
          if (args?.to === "close") return { kind: "close" };
          leave_list();
          deps.types_again_?.();
          return { kind: "render" };
        case "vim.enter":
          return { kind: "vim" };
        case "list.keys":
          return { kind: "keys" };
        case "list.select":
          if (args?.action === "clear") {
            range = undefined;
            selection.clear();
            return { kind: "render" };
          }
          if (args?.action === "toggle") return list_ops()?.toggle_selected_() ?? list_unavailable();
          return list_ops()?.mark_rows_(args?.action) ?? list_unavailable();
        case "cmdline.help":
          return deps.search ? { kind: "render" } : help();
        case "cmdline.clear":
          fresh = false;
          replace_text("");
          caret = 0;
          cursor.reset();
          refresh();
          return { kind: "render" };
        case "mode.escape":
          if (picking) {
            ops!.leave_picker_();
            return { kind: "render" };
          }
          if (range) {
            // As the toggle key does: the range's rows stay marked, and a second Escape clears them.
            range = undefined;
            return { kind: "render" };
          }
          if (selection.size > 0 && (in_list_mode() || on_marked_list())) {
            selection.clear();
            return { kind: "render" };
          }
          if (in_list_mode()) {
            leave_list();
            return { kind: "render" };
          }
          if (deps.vim_escape_?.()) return { kind: "vim" };
          if (rows().length === 0) return { kind: "close" };
          list_shown = false;
          return { kind: "render" };
        default: {
          const verb_kind = kind_of_verb(command_id);
          if (!verb_kind) return { kind: "render" };
          return list_ops()?.act_on_rows_(verb_kind, command_id, args, prompt?.param) ?? list_unavailable();
        }
      }
    },
  };
}

export type Session = ReturnType<typeof create_session>;
