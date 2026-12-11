// The list mode operations that need the kinds table: verbs on the marked rows, marks and ranges, the value picker and the drop of marked rows. They load as a lazy chunk (`cmdline_list.js`) when list mode starts.
// The session owns the state and hands each operation what it needs through `ListCtx`. The operations change it only through that.

import type { Peek } from "../shared/completion/live.ts";
import { kind_of_mark, make_mark_key, mark_key, ref_of_mark } from "../shared/completion/sources.ts";
import type { Completion, Row, RowKind } from "../shared/completion/sources.ts";
import { quote_word } from "../shared/completion/tokenize.ts";
import { plan_drop_place } from "../shared/tab_drop_plan.ts";
import { DEFAULT_LIST_KIND, LIST_KIND_HEADS } from "./list_kind_heads.ts";
import { LIST_KINDS } from "./list_kinds.ts";
import type { Effect, PendingMove, SessionDeps } from "./session.ts";

// The picker for a verb that asks for a value (the container of `c`, the group of `ga`), open over a list. It keeps what the list held, so Esc brings it back, and the row that was highlighted.
// `refs` are the rows the verb acts on, fixed when the key was pressed. `source` says where the rows come from: the line's containers, or the completion of the param as the command line gives it.
export type Picking = { back: { text: string; caret: number }; highlighted_key: string | undefined; kind: RowKind; verb_id: string; refs: string[]; args: Record<string, unknown>; param: string; source: "containers" | "completion" };

// A range in progress (`v`, `V`): the mark key it started on, the marks it started with and whether it unmarks. Each move rebuilds the selection from `base`, so moving back shrinks the range.
export type Range = { anchor: string; base: string[]; unmark: boolean };

// The session's state and steps, as the operations may reach them. The accessors read and write the session's own variables.
export type ListCtx = {
  deps_: SessionDeps;
  peek_: Peek;
  selection_: Set<string>;
  range_: Range | undefined;
  picking_: Picking | undefined;
  cursor_after_close_: string | undefined;
  cursor_after_move_: PendingMove | undefined;
  message_: string | undefined;
  // The page's own ranking of rows, which the chunk would otherwise carry a second copy of.
  rank_: (text: string, rows: Row[]) => Completion["rows"];
  rows_: () => Completion["rows"];
  // The ranked rows, even while the list is closed. Undefined before the first ranking.
  ranked_rows_: () => Completion["rows"] | undefined;
  highlighted_: () => number;
  active_kind_: () => RowKind | undefined;
  on_marked_list_: () => boolean;
  text_: () => string;
  caret_: () => number;
  // The text and caret the list was ranked for, while a row is previewed.
  saved_: () => { text: string; caret: number } | undefined;
  // Puts text in the line, as typing does, and ends the fresh state of the line.
  retype_: (text: string, caret: number) => void;
  // Puts text in the line without ending the fresh state.
  set_line_: (text: string, caret: number) => void;
  refresh_: () => void;
  preview_: (index: number) => void;
  step_next_: () => Effect;
};

export type ListOps = {
  act_on_rows_: (kind: RowKind, verb_id: string, args: Record<string, unknown> | undefined, prompt_param: string | undefined) => Effect;
  toggle_selected_: () => Effect;
  mark_rows_: (action: unknown) => Effect;
  apply_range_: () => void;
  choose_value_: () => Effect;
  leave_picker_: () => void;
  picker_completion_: (at_text: string, at_caret: number) => Completion | undefined;
  land_on_moved_tab_: () => void;
  is_gone_: (key: string) => boolean;
};

export type ListChunkApi = { create_list_ops: (ctx: ListCtx) => ListOps };

export function create_list_ops(ctx: ListCtx): ListOps {
  const { selection_: selection } = ctx;
  const deps = ctx.deps_;
  const rows = ctx.rows_;
  const highlighted = ctx.highlighted_;

  const note = (text: string): Effect => {
    ctx.message_ = text;
    return { kind: "render" };
  };

  // The mark keys of the rows a mark can land on, in list order. Muted rows (tabs of another window) never take a mark.
  const markable_keys = (): string[] => rows().flatMap((row) => (!row.muted ? mark_key(row) ?? [] : []));

  // Marks every markable row from the range's anchor row to the highlighted row, whatever kind that row is. An anchor that left the rows ends the range.
  const apply_range = () => {
    const range = ctx.range_;
    if (!range) return;
    const all = rows();
    const from = all.findIndex((row) => mark_key(row) === range.anchor);
    if (from < 0) {
      ctx.range_ = undefined;
      return;
    }
    const to = highlighted();
    if (to < 0) return;
    const covered = new Set(all.slice(Math.min(from, to), Math.max(from, to) + 1).flatMap((row) => (!row.muted ? mark_key(row) ?? [] : [])));
    selection.clear();
    for (const key of range.base) selection.add(key);
    for (const key of markable_keys()) {
      if (!covered.has(key)) continue;
      if (range.unmark) selection.delete(key);
      else selection.add(key);
    }
  };

  // The word of the "select a ... row first" note: the kind the keys act for.
  const no_row_note = () => `select a ${LIST_KIND_HEADS[ctx.active_kind_() ?? DEFAULT_LIST_KIND].name} row first`;

  // Selects or deselects the highlighted row, then moves down so a run of keys selects a run of rows.
  const toggle_selected = (): Effect => {
    // In a range Space is `j`: the move extends the range.
    if (ctx.range_) return ctx.step_next_();
    const highlighted_row = rows()[highlighted()];
    const key = highlighted_row && mark_key(highlighted_row);
    if (key === undefined) return note(no_row_note());
    if (!selection.delete(key)) selection.add(key);
    return ctx.step_next_();
  };

  // `v` and `V` start a range at the highlighted row, or end the one that is on. `all` and `invert` act on the markable rows of the ranking and end any range.
  const mark_rows = (action: unknown): Effect => {
    if (action === "range" || action === "unmark_range") {
      if (ctx.range_) ctx.range_ = undefined;
      else {
        const anchor_row = rows()[highlighted()];
        const anchor = anchor_row && mark_key(anchor_row);
        if (anchor === undefined) ctx.message_ = no_row_note();
        else {
          ctx.range_ = { anchor, base: [...selection], unmark: action === "unmark_range" };
          apply_range();
        }
      }
      return { kind: "render" };
    }
    ctx.range_ = undefined;
    for (const key of markable_keys()) {
      if (action === "all") selection.add(key);
      else if (!selection.delete(key)) selection.add(key);
    }
    return { kind: "render" };
  };

  // The marked rows of the kind the keys act for, else the highlighted row. A history recall leaves `selected` set with no row behind it, so the row is read, not the index.
  // Marks belong to their list: a list with no row of a kind hides its marks, so they neither act nor clear there. In a mixed list the verb acts on the marked rows of one kind and the rest is counted as skipped.
  const acted_rows = (kind: RowKind, highlighted_only = false): { refs: string[]; skipped: number } => {
    if (!highlighted_only && selection.size > 0 && ctx.on_marked_list_()) {
      const marked = new Set([...selection].filter((key) => kind_of_mark(key) === kind).map(ref_of_mark));
      const live = LIST_KINDS[kind].live_refs(ctx.peek_);
      return { refs: live ? live.filter((ref) => marked.has(ref)) : [...marked], skipped: [...selection].filter((key) => kind_of_mark(key) !== kind).length };
    }
    const row = rows()[highlighted()];
    return { refs: row?.kind === kind && row.row_ref !== undefined ? [row.row_ref] : [], skipped: 0 };
  };

  // The first row below the highlight that stays, else the first one above it.
  const row_to_keep = (closing: ReadonlySet<string>): string | undefined => {
    const stays = (index: number) => {
      const key = mark_key(rows()[index]!);
      return key !== undefined && !closing.has(key);
    };
    const at = highlighted();
    if (at < 0) return undefined;
    const indexes = rows().map((_, index) => index);
    const kept = indexes.slice(at).find(stays) ?? indexes.slice(0, at).findLast(stays);
    return kept === undefined ? undefined : mark_key(rows()[kept]!);
  };

  // The container that every tab the picker acts on still uses, else none. The ids stay as the key press fixed them, and a tab that closed no longer counts for the mark.
  const shared_store_id = (): string | undefined => {
    const store_ids = new Set((deps.peek?.("tabs") ?? []).filter((item) => ctx.picking_?.refs.includes(String(item.id))).map((item) => item.cookie_store_id));
    return store_ids.size === 1 ? [...store_ids][0] : undefined;
  };

  // The command line the picker stands for, up to the value. The open quote lets a typed value hold spaces, as the line of a prompt does.
  const picker_lead = ({ args, param, verb_id }: { args: Record<string, unknown>; param: string; verb_id: string }) => `${verb_id}${args.action === undefined ? "" : ` --${String(args.action).replaceAll("_", "-")}`} --${param}="`;

  // Each row carries its store id, which the mark of the tabs' own container reads.
  const container_rows = (): Row[] =>
    (deps.containers ?? []).map((container) => ({ name: container.name, insert: container.name, description: "", args: "", also_named: [], keywords: [], usage: `reopen in ${container.name}`, cookie_store_id: container.cookie_store_id, ...(ctx.picking_ && shared_store_id() === container.cookie_store_id ? { current: true as const } : {}) }));

  // The picker lists what the command line would offer for the param, in a line that holds only the value. Any other line ranks as the page's completer does.
  const picker_completion = (at_text: string, at_caret: number): Completion | undefined => {
    const picking = ctx.picking_!;
    const usage = `Enter picks the ${picking.param}, Esc goes back`;
    if (picking.source === "containers") return { rows: ctx.rank_(at_text, container_rows()), start: 0, end: at_text.length, usage, listing: true };
    const lead = picker_lead(picking).length;
    const offered = deps.complete?.(picker_lead(picking) + at_text, lead + at_caret);
    return offered && { ...offered, start: Math.max(0, offered.start - lead), end: Math.max(0, offered.end - lead), usage, listing: true };
  };

  const open_picker = (kind: RowKind, verb_id: string, args: Record<string, unknown>, param: string, refs: string[]): Effect => {
    const source = param === "container" ? "containers" : "completion";
    if (source === "containers" && !deps.containers?.length) return note("this line has no containers");
    const highlighted_row = rows()[highlighted()];
    ctx.picking_ = { back: ctx.saved_() ?? { text: ctx.text_(), caret: ctx.caret_() }, highlighted_key: highlighted_row && mark_key(highlighted_row), kind, verb_id, refs, args, param, source };
    const start = (highlighted_row && LIST_KINDS[kind].verbs[verb_id]!.prefill?.(highlighted_row)) || "";
    ctx.retype_(start, start.length);
    ctx.refresh_();
    return { kind: "render" };
  };

  // Back to the list as it was: its text and highlighted row. The selection never left.
  const leave_picker = () => {
    const { back, highlighted_key } = ctx.picking_!;
    ctx.picking_ = undefined;
    ctx.set_line_(back.text, back.caret);
    ctx.refresh_();
    const index = ctx.ranked_rows_()?.findIndex((row) => mark_key(row) === highlighted_key) ?? -1;
    if (index >= 0) ctx.preview_(index);
  };

  // The kind's target args name the rows. A value the command still needs shows as the line's note, else the count of marked rows of other kinds that the verb skipped.
  const run_verb = (kind: RowKind, verb_id: string, args: Record<string, unknown>, refs: readonly string[], skipped = 0): Effect => {
    const list_kind = LIST_KINDS[kind];
    const verb = list_kind.verbs[verb_id]!;
    const [param, ...ids] = verb.line_arg ?? [];
    const typed = param && deps.parse(ctx.saved_()?.text ?? ctx.text_());
    // A line that does not parse names no folder, and dropping the filter would widen a remove, so nothing runs.
    if (typed && typed.kind !== "invocation") return note(typed.kind === "error" ? typed.error : typed.usage);
    const carried = typed && ids.includes(typed.invocation.id) && typed.invocation.args?.[param!];
    const invocations = list_kind.target(refs, verb.target_key).map((target) => ({ id: verb_id, args: { ...args, ...(carried ? { [param!]: carried } : {}), ...target } }));
    const problem = invocations.map((invocation) => deps.precheck?.(invocation)).find((found) => found !== undefined);
    ctx.message_ = problem ?? (skipped > 0 ? `skipped ${skipped} marked row${skipped === 1 ? "" : "s"} of another kind` : undefined);
    const stale_after_verb = list_kind.stale_after_verb;
    // A verb whose rows change ref (a rename) sets the cursor here, so a key with fixed args and a value from the picker both follow the stored name.
    const lands_on = verb.lands_on?.(args);
    if (problem === undefined && verb.clears_marks) selection.clear();
    if (problem === undefined && verb.unmarks_acted) for (const ref of refs) selection.delete(make_mark_key(kind, ref));
    if (lands_on !== undefined) ctx.cursor_after_close_ = make_mark_key(kind, lands_on);
    return problem === undefined ? { kind: "run_verb", kind_name: LIST_KIND_HEADS[kind].name, invocations, ...(stale_after_verb && { stale_after_verb }) } : { kind: "render" };
  };

  // The line the picker stands for, read as a typed command. A row's insert brings its own quotes, and typed text is quoted here by the command line's rules.
  // Two containers with one name give the first, which is the one `tab.act` finds by name, and the note says so.
  const choose_value = (): Effect => {
    const picking = ctx.picking_!;
    const { args, kind, verb_id, refs, source } = picking;
    const text = ctx.text_();
    const value = text.trimStart().startsWith('"') ? text : text === "" ? '""' : quote_word(text);
    const parsed = deps.parse(picker_lead(picking).slice(0, -1) + value);
    if (parsed.kind !== "invocation") return note(parsed.kind === "error" ? parsed.error : "pick a value");
    const name = text.trim();
    const repeated = source === "containers" && (ctx.ranked_rows_()?.filter((row) => row.name === name).length ?? 0) > 1;
    leave_picker();
    const verb_args = { ...args, ...parsed.invocation.args };
    const effect = run_verb(kind, verb_id, verb_args, refs);
    if (repeated && effect.kind !== "render") ctx.message_ = `several containers are named ${name}, used the first`;
    return effect;
  };

  // M drops the marked rows beside the highlighted row: marks above it land below it, marks below it land above it, and the topmost marked row decides when both sit around it.
  // Only marks count here, never the highlighted row, because the highlighted row is where the marks go.
  const drop_at_cursor = (kind: RowKind, verb_id: string, args: Record<string, unknown> | undefined): Effect => {
    ctx.range_ = undefined;
    const { refs, skipped } = selection.size > 0 && ctx.on_marked_list_() ? acted_rows(ctx.active_kind_() ?? kind) : { refs: [], skipped: 0 };
    const row_refs = rows().map((row) => (row.kind === kind ? row.row_ref : undefined));
    const at = highlighted();
    const destination = row_refs[at];
    if (refs.length === 0) return note(`mark ${LIST_KIND_HEADS[kind].name} rows first, then move to where they go`);
    if (destination === undefined) return note(`select a ${LIST_KIND_HEADS[kind].name} row to drop beside`);
    // A run of split rows pairs up from its start, so each pair is one split view.
    const split_key = (index: number): number | undefined => {
      const split = (at_index: number) => rows()[at_index]?.tab?.flags.includes("split") === true;
      if (!split(index)) return undefined;
      let start = index;
      while (start > 0 && split(start - 1)) start--;
      return start + Math.floor((index - start) / 2) * 2;
    };
    const place = plan_drop_place(row_refs.map((ref, index) => ({ ref, marked: ref !== undefined && refs.includes(ref), ...(split_key(index) !== undefined && { split_key: split_key(index)! }) })), at);
    const target = place && row_refs[place.index];
    const side = place?.side;
    if (target === undefined) return note("every row is marked, nothing to move");
    const effect = run_verb(kind, verb_id, { ...args, to: target, side }, refs, skipped);
    if (effect.kind !== "run_verb") return effect;
    selection.clear();
    const move: PendingMove = { key: make_mark_key(kind, refs[0]!), refs, to: target, side: side as "before" | "after" };
    // Marks that already sit there change no order, so no patch comes and the highlight has nothing to wait for.
    ctx.cursor_after_move_ = undefined;
    if (sits_beside(move)) return effect;
    ctx.cursor_after_move_ = move;
    return { ...effect, move };
  };

  // The moved rows form the run beside the destination on the chosen side. A split row in the run may be the partner of a moved tab, which moves along without being marked.
  const sits_beside = ({ refs, to, side }: PendingMove): boolean => {
    const items = deps.peek?.("tabs") ?? [];
    const at = items.findIndex((item) => String(item.id) === to);
    if (at < 0) return false;
    const step = side === "after" ? 1 : -1;
    const found = new Set<string>();
    for (let index = at + step; index >= 0 && index < items.length; index += step) {
      const item = items[index]!;
      if (refs.includes(String(item.id))) found.add(String(item.id));
      else if (!item.split) break;
    }
    return found.size === refs.length;
  };

  // Once the tabs sit beside the destination, the highlight follows the first of them. Any other order change does not count, and neither does a patch that lacks a moved tab: a tab that crosses windows leaves the model before it arrives in the other one.
  const land_on_moved_tab = () => {
    const move = ctx.cursor_after_move_;
    const ranked = ctx.ranked_rows_();
    if (!move || !ranked || !sits_beside(move)) return;
    const index = ranked.findIndex((row) => mark_key(row) === move.key);
    if (index < 0) return;
    ctx.cursor_after_move_ = undefined;
    const kept_message = ctx.message_;
    ctx.preview_(index);
    ctx.message_ = kept_message;
  };

  // Mute, pin and the other verbs run on the marked rows of the kind, else the highlighted one, and a verb that asks for a value opens its picker first.
  const act_on_rows = (kind: RowKind, verb_id: string, args: Record<string, unknown> | undefined, prompt_param: string | undefined): Effect => {
    if (LIST_KINDS[kind].stale_after_verb !== undefined && deps.busy?.()) return { kind: "render" };
    if (LIST_KINDS[kind].verbs[verb_id]!.drops_at_cursor?.(args)) return drop_at_cursor(kind, verb_id, args);
    ctx.range_ = undefined;
    const { refs, skipped } = acted_rows(ctx.active_kind_() ?? kind, LIST_KINDS[kind].verbs[verb_id]!.highlighted_only);
    if (refs.length === 0) return note(`select a ${LIST_KIND_HEADS[kind].name} row first`);
    // The key binds `prompt` only so it compiles with the param still missing, and the kind's target args fill that param, as the marked keys of a mark.
    if (prompt_param !== undefined && !(prompt_param in LIST_KINDS[kind].target(refs, LIST_KINDS[kind].verbs[verb_id]!.target_key)[0]!)) return open_picker(kind, verb_id, args ?? {}, prompt_param, refs);
    if (LIST_KINDS[kind].verbs[verb_id]!.removes(args)) {
      const closing = new Set(refs.map((ref) => make_mark_key(kind, ref)));
      const highlighted_row = rows()[highlighted()];
      const highlighted_key = highlighted_row && mark_key(highlighted_row);
      ctx.cursor_after_close_ = highlighted_key !== undefined && closing.has(highlighted_key) ? row_to_keep(closing) : undefined;
    }
    return run_verb(kind, verb_id, args ?? {}, refs, skipped);
  };

  return {
    act_on_rows_: act_on_rows,
    toggle_selected_: toggle_selected,
    mark_rows_: mark_rows,
    apply_range_: apply_range,
    choose_value_: choose_value,
    leave_picker_: leave_picker,
    picker_completion_: picker_completion,
    land_on_moved_tab_: land_on_moved_tab,
    is_gone_: (key) => LIST_KINDS[kind_of_mark(key)].live_refs(ctx.peek_)?.includes(ref_of_mark(key)) === false,
  };
}
