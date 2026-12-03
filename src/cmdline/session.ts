// The state of one open command line, apart from the DOM: the text, the inline message, the completion list and the
// history walk. A key from the keymap arrives as a command id and becomes an effect for the page to carry out.

import { FINDER_PARAM } from "../shared/anything_ref.ts";
import type { Invocation } from "../shared/invocation.ts";
import type { ContainerStore, TabItem } from "../shared/messages/content.ts";
import type { ParseResult } from "../shared/registry/index.ts";
import { rank } from "../shared/score.ts";
import { marks_of } from "../shared/completion/sources.ts";
import { quote_word } from "../shared/completion/tokenize.ts";
import type { Completion, Row, TabMarks } from "../shared/completion/sources.ts";
import { create_history_cursor } from "./history_cursor.ts";

export type Effect =
  | { kind: "render" }
  | { kind: "close" }
  // The text parsed. `text` is what to put in the history.
  | { kind: "submit"; invocation: Invocation; text: string }
  // Enter on a search line: the search keeps its match.
  | { kind: "find_commit" }
  // Open the help page at this command.
  | { kind: "help"; command_id: string }
  // A tab verb on the selected tabs, or the highlighted one: the page runs `tab.act` with `tabs` set to these ids, which the key press fixed, and keeps the line open.
  // The rows change when the model patch arrives, so the ids never follow them.
  | { kind: "run_tab_act"; invocation: Invocation }
  // `list.keys`: the page shows its keys panel. The page closes an open panel itself, before the matcher.
  | { kind: "keys" };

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
  // The tab model's rows, undefined before its first snapshot. The selection is checked against them, hidden tabs included.
  tabs?: () => readonly TabItem[] | undefined;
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
};

// The keymap mode of the row kind the line lists. Tab rows are the only kind. A new kind picks its mode here and the page reads it from here too.
export const LIST_MODE = "list_tab";

const NO_ROWS: Completion["rows"] = [];

// The commands that act on the list's rows, so they can wait for rows on their way (`waits_for_rows`). Enter acts on rows only in the finder, and Up and Down only once the line is edited.
export const ROW_COMMANDS: ReadonlySet<string> = new Set(["cmdline.next_completion", "cmdline.prev_completion", "cmdline.history", "cmdline.submit", "tab.act", "list.select", "list.move"]);

export function create_session(deps: SessionDeps) {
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
  // The tabs selected with `list.select`, by id. Filtering does not touch them. A tab that leaves the model drops out.
  const selection = new Set<number>();
  // A range in progress (`v`, `V`): the tab it started on, the marks it started with and whether it unmarks. Each move rebuilds the selection from `base`, so moving back shrinks the range.
  let range: { anchor: number; base: number[]; unmark: boolean } | undefined;
  // After a close, the tab the highlight moves to once the closed rows are gone from the list.
  let cursor_after_close: number | undefined;
  // The picker for a verb that asks for a value (the container of `c`, the group of `ga`), open over a tab list. It keeps what the list held, so Esc brings it back, and the tab that was highlighted.
  // `ids` are the tabs the verb acts on, fixed when the key was pressed. `source` says where the rows come from: the line's containers, or the completion of the param as the command line gives it.
  let picking: { back: { text: string; caret: number }; highlighted_tab: number | undefined; ids: number[]; args: Record<string, unknown>; param: string; source: "containers" | "completion" } | undefined;
  // List mode: the keys of the `list_tab` tree act on the rows and type nothing. Tab starts it on tab rows. Typing, `i` and Escape end it. A picker, which opens from it, types its own text and brings it back.
  let list_mode = false;
  const in_list_mode = () => list_mode && !picking;
  // The text and caret the list was ranked for. While a row is previewed, `text` differs from it.
  let saved: { text: string; caret: number } | undefined;

  // The text a muted match refused. Enter on it does nothing, so a half name never starts a workspace or moves tabs. Any change of the text ends it, except a history step: a recall of the same line stays refused.
  let refused_text: string | undefined;

  const replace_text = (next: string) => {
    text = next;
    message = undefined;
    refused_text = undefined;
  };

  // The picker lists what the command line would offer for the param, in a line that holds only the value. Any other line ranks as the page's completer does.
  const complete = (at_text: string, at_caret: number): Completion | undefined => {
    if (!picking) return deps.complete?.(at_text, at_caret);
    const usage = `Enter picks the ${picking.param}, Esc goes back`;
    if (picking.source === "containers") return { rows: rank(at_text, container_rows()), start: 0, end: at_text.length, usage, listing: true };
    const lead = picker_lead(picking).length;
    const offered = deps.complete?.(picker_lead(picking) + at_text, lead + at_caret);
    return offered && { ...offered, start: Math.max(0, offered.start - lead), end: Math.max(0, offered.end - lead), usage, listing: true };
  };
  // The command line the picker stands for, up to the value. The open quote lets a typed value hold spaces, as the line of a prompt does.
  const picker_lead = ({ args, param }: { args: Record<string, unknown>; param: string }) => `tab.act --${String(args.action).replaceAll("_", "-")} --${param}="`;
  // Each row carries its store id, which the mark of the tabs' own container reads.
  const container_rows = (): Row[] =>
    (deps.containers ?? []).map((container) => ({ name: container.name, insert: container.name, description: "", args: "", also_named: [], keywords: [], usage: `reopen in ${container.name}`, cookie_store_id: container.cookie_store_id, ...(picking && shared_store_id() === container.cookie_store_id ? { current: true as const } : {}) }));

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
  };

  // The tab row the user accepted (a click, or Tab with one match) and the text before it. The line holds the tab's number, so a model change renumbers it.
  let accepted: { tab_id: number; base: { text: string; caret: number } } | undefined;

  // Takes the previewed row into the line for good and ranks the new text.
  const accept = () => {
    // The rerank below drops the rows the range ran over.
    range = undefined;
    const tab_id = completion?.rows[selected]?.tab?.id;
    const base = saved;
    refresh();
    if (tab_id !== undefined && base) accepted = { tab_id, base };
  };

  // The tab ids of the rows a mark can land on, in list order. Muted rows (tabs of another window) never take a mark.
  const markable_ids = (): number[] => rows().flatMap((row) => (row.tab !== undefined && !row.muted ? [row.tab.id] : []));

  // Marks every markable row from the range's anchor row to the highlighted row, whatever kind that row is. An anchor that left the rows ends the range.
  const apply_range = () => {
    if (!range) return;
    const all = rows();
    const from = all.findIndex((row) => row.tab?.id === range!.anchor);
    if (from < 0) {
      range = undefined;
      return;
    }
    const to = highlighted();
    if (to < 0) return;
    const covered = new Set(all.slice(Math.min(from, to), Math.max(from, to) + 1).flatMap((row) => (row.tab !== undefined && !row.muted ? [row.tab.id] : [])));
    selection.clear();
    for (const id of range.base) selection.add(id);
    for (const id of markable_ids()) {
      if (!covered.has(id)) continue;
      if (range.unmark) selection.delete(id);
      else selection.add(id);
    }
  };

  // The line shows the row in place of the span the list was ranked for.
  const preview = (index: number) => {
    const row = completion?.rows[index];
    if (!completion || !row) return;
    const base = (saved ??= { text, caret });
    // A new preview replaces the accepted row, so a model change follows the preview.
    accepted = undefined;
    selected = index;
    replace_text(base.text.slice(0, completion.start) + row.insert + base.text.slice(completion.end));
    caret = completion.start + row.insert.length;
    apply_range();
  };

  // The accepted tab's row, found again by id in the list ranked for the text before the accept. Its new number goes into the line, or the typed text returns when the tab is gone.
  const follow_accepted = ({ tab_id, base }: NonNullable<typeof accepted>) => {
    const kept_message = message;
    const ranked = complete(base.text, base.caret);
    const row = ranked?.rows.find((candidate) => candidate.tab?.id === tab_id);
    if (ranked && row) {
      replace_text(base.text.slice(0, ranked.start) + row.insert + base.text.slice(ranked.end));
      caret = ranked.start + row.insert.length;
    } else {
      replace_text(base.text);
      caret = base.caret;
    }
    refresh();
    if (row) accepted = { tab_id, base };
    message = kept_message;
  };

  // Shown under a search line in place of the usage.
  let status = "";

  const submit = (where?: unknown): Effect => {
    if (picking) return choose_value();
    if (refused_text === text) {
      message = NOT_PICKABLE;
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
  const refuse_muted = () => {
    message = NOT_PICKABLE;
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

  // Tab and Shift-Tab wrap around and step over muted rows. A single match goes into the line at once, and then the list ranks the new text.
  const cycle = (step: 1 | -1, into_list = false): Effect => {
    fresh = false;
    cursor_after_close = undefined;
    if (!completion) refresh();
    list_shown = true;
    const count = rows().length;
    const target = next_pickable(selected < 0 ? (step === 1 ? -1 : count) : selected, step, true);
    // A finder list mixes rows: only a tab row starts list mode.
    const tab_target = into_list && target !== undefined && rows()[target]?.tab !== undefined;
    if (target === undefined) {
      if (count > 0) refuse_muted();
    } else if (count === 1 && selected < 0 && !tab_target) {
      preview(0);
      accept();
    } else {
      preview(target);
      if (tab_target) list_mode = true;
    }
    return { kind: "render" };
  };

  // Up and Down stop at the ends and step over muted rows. They never leave the list for the history. At the end the highlighted row is
  // previewed again, which is how the finder's first row (highlighted, not selected) takes the line.
  const step_selection = (direction: unknown): Effect => {
    cursor_after_close = undefined;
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

  // The selection, else the highlighted row. A history recall leaves `selected` set with no row behind it, so the row is read, not the index.
  // The selection belongs to a tab list. Any other list hides it, so they neither act nor clear there.
  const on_tab_list = () => rows().some((row) => row.tab);

  const acted_tabs = (): TabMarks[] => {
    if (selection.size > 0 && on_tab_list()) return (deps.tabs?.() ?? []).filter((tab) => selection.has(tab.id)).map(marks_of);
    const highlighted_tab = rows()[highlighted()]?.tab;
    return highlighted_tab ? [highlighted_tab] : [];
  };

  // The first row below the highlight that stays, else the first one above it.
  const row_to_keep = (closing: ReadonlySet<number>): number | undefined => {
    const stays = (index: number) => rows()[index]?.tab && !closing.has(rows()[index]!.tab!.id);
    const at = highlighted();
    if (at < 0) return undefined;
    const indexes = rows().map((_, index) => index);
    const kept = indexes.slice(at).find(stays) ?? indexes.slice(0, at).findLast(stays);
    return kept === undefined ? undefined : rows()[kept]!.tab!.id;
  };

  // The container that every tab the picker acts on still uses, else none. The ids stay as the key press fixed them, and a tab that closed no longer counts for the mark.
  const shared_store_id = (): string | undefined => {
    const store_ids = new Set((deps.tabs?.() ?? []).filter((item) => picking?.ids.includes(item.id)).map((item) => item.cookie_store_id));
    return store_ids.size === 1 ? [...store_ids][0] : undefined;
  };

  const open_picker = (args: Record<string, unknown>, param: string, ids: number[]): Effect => {
    const source = param === "container" ? "containers" : "completion";
    if (source === "containers" && !deps.containers?.length) {
      message = "this line has no containers";
      return { kind: "render" };
    }
    picking = { back: saved ?? { text, caret }, highlighted_tab: rows()[highlighted()]?.tab?.id, ids, args, param, source };
    fresh = false;
    replace_text("");
    caret = 0;
    refresh();
    return { kind: "render" };
  };

  // The picker's rows do not change with the tabs, so ranking the same base again keeps every row, the preview and its insert where they are and only moves the highlight.
  const rerank_picker_rows = () => void (completion = complete(saved?.text ?? text, saved?.caret ?? caret));

  // Back to the tab list as it was: its text and highlighted tab. The selection never left.
  const leave_picker = () => {
    const { back, highlighted_tab } = picking!;
    picking = undefined;
    replace_text(back.text);
    caret = back.caret;
    refresh();
    const index = completion?.rows.findIndex((row) => row.tab?.id === highlighted_tab) ?? -1;
    if (index >= 0) preview(index);
  };

  // The tab ids go with the verb as `tabs`. A value the command still needs shows as the line's note.
  const run_tab_act = (args: Record<string, unknown>, ids: readonly number[]): Effect => {
    const invocation = { id: "tab.act", args: { ...args, tabs: ids.join(" ") } };
    const problem = deps.precheck?.(invocation);
    message = problem;
    return problem === undefined ? { kind: "run_tab_act", invocation } : { kind: "render" };
  };

  // The line the picker stands for, read as a typed command. A row's insert brings its own quotes, and typed text is quoted here by the command line's rules.
  // Two containers with one name give the first, which is the one `tab.act` finds by name, and the note says so.
  const choose_value = (): Effect => {
    const { args, ids, source } = picking!;
    const value = text.trimStart().startsWith('"') ? text : text === "" ? '""' : quote_word(text);
    const parsed = deps.parse(picker_lead(picking!).slice(0, -1) + value);
    if (parsed.kind !== "invocation") {
      message = parsed.kind === "error" ? parsed.error : "pick a value";
      return { kind: "render" };
    }
    const name = text.trim();
    const repeated = source === "containers" && (completion?.rows.filter((row) => row.name === name).length ?? 0) > 1;
    leave_picker();
    const effect = run_tab_act({ ...args, ...parsed.invocation.args }, ids);
    if (repeated && effect.kind !== "render") message = `several containers are named ${name}, used the first`;
    return effect;
  };

  // Mute, pin and the other verbs run on the selected tabs, else the highlighted one, and a verb that asks for a value opens its picker first.
  const act_on_rows = (args: Record<string, unknown> | undefined, prompt_param: string | undefined): Effect => {
    range = undefined;
    const tabs = acted_tabs();
    if (tabs.length === 0) {
      message = "select a tab row first";
      return { kind: "render" };
    }
    const ids = tabs.map((tab) => tab.id);
    if (prompt_param !== undefined) return open_picker(args ?? {}, prompt_param, ids);
    if (args?.action === "close") {
      const closing = new Set(ids);
      const highlighted_tab = rows()[highlighted()]?.tab?.id;
      cursor_after_close = highlighted_tab !== undefined && closing.has(highlighted_tab) ? row_to_keep(closing) : undefined;
    }
    return run_tab_act(args ?? {}, ids);
  };

  // Rows move like Up and Down: they stop at the ends. The first and last row skip muted ones.
  const move_in_list = (to: unknown): Effect => {
    if (to === "next" || to === "prev") return step_selection(to);
    cursor_after_close = undefined;
    const target = to === "first" ? next_pickable(-1, 1, false) : next_pickable(rows().length, -1, false);
    if (target !== undefined) preview(target);
    return { kind: "render" };
  };

  const leave_list = () => {
    list_mode = false;
    range = undefined;
    caret = text.length;
  };

  // Selects or deselects the highlighted tab row, then moves down so a run of keys selects a run of rows.
  const toggle_selected = (): Effect => {
    // In a range Space is `j`: the move extends the range.
    if (range) return step_selection("next");
    const id = rows()[highlighted()]?.tab?.id;
    if (id === undefined) {
      message = "select a tab row first";
      return { kind: "render" };
    }
    if (!selection.delete(id)) selection.add(id);
    return step_selection("next");
  };

  // `v` and `V` start a range at the highlighted tab, or end the one that is on. `all` and `invert` act on the markable rows of the ranking and end any range.
  const mark_rows = (action: unknown): Effect => {
    if (action === "range" || action === "unmark_range") {
      if (range) range = undefined;
      else {
        const anchor = rows()[highlighted()]?.tab?.id;
        if (anchor === undefined) message = "select a tab row first";
        else {
          range = { anchor, base: [...selection], unmark: action === "unmark_range" };
          apply_range();
        }
      }
      return { kind: "render" };
    }
    range = undefined;
    for (const id of markable_ids()) {
      if (action === "all") selection.add(id);
      else if (!selection.delete(id)) selection.add(id);
    }
    return { kind: "render" };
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

  return {
    get_text: () => text,
    get_caret: () => caret,
    get_message: () => message,
    // The prompt text while a picker or list mode is open, else undefined and the page keeps its own.
    get_prompt: (): string | undefined => (picking ? `${picking.param}: ` : list_mode ? "tab: " : undefined),
    // The keymap mode the next key reads: the tab list's letters in list mode, else the typing keys.
    get_mode: (): "cmdline" | typeof LIST_MODE => (in_list_mode() ? LIST_MODE : "cmdline"),
    in_list_mode,
    // The rows to draw: none while the list is closed.
    get_rows: rows,
    get_selected: highlighted,
    // The ids of the selected tabs, which the list draws on their rows.
    get_selected_tabs: (): ReadonlySet<number> => selection,
    // Whether a key would act on rows that are still on their way (from the background, or the tabs, bookmarks or engines they rank): the rows of the text before, or none. The page holds it until they land.
    waits_for_rows: (command_id: string): boolean => {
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
      if (in_list_mode()) return `list: tab  ${range ? (range.unmark ? "unmark  " : "range  ") : ""}${deps.keys_key ? `${deps.keys_key} keys  ` : ""}i type`;
      const row = completion?.rows[highlighted()];
      if (row) return row.usage;
      if (completion?.loading) return "loading";
      return completion?.listing && completion.rows.length === 0 ? "no match" : completion?.usage;
    },
    // The user typed or the page inserted a key: the history walk and any preview start over.
    edit: (next: string, next_caret = next.length) => {
      fresh = false;
      if (!picking) list_mode = false;
      range = undefined;
      replace_text(next);
      caret = next_caret;
      cursor.reset();
      refresh();
    },
    // The text the line opens with, as opposed to typing. The line stays fresh.
    open: (initial: string) => {
      list_mode = false;
      range = undefined;
      replace_text(initial);
      caret = initial.length;
      refresh();
    },
    // Tabs or bookmarks arrived or changed. The list ranks again. A closed list stays closed.
    // A previewed tab row stays on the same tab by id: its number in the line follows the tab, and a tab that is gone ends the preview.
    // Any other previewed row stays as it is.
    source_ready: () => {
      const present = deps.tabs?.();
      if (present) {
        const ids = new Set(present.map((tab) => tab.id));
        for (const id of selection) if (!ids.has(id)) selection.delete(id);
        if (range) range = ids.has(range.anchor) ? { ...range, base: range.base.filter((id) => ids.has(id)) } : undefined;
      }
      if (!completion) return;
      if (picking) return rerank_picker_rows();
      if (accepted) return follow_accepted(accepted);
      if (selected < 0) {
        completion = complete(text, caret);
        return;
      }
      const tab_id = completion.rows[selected]?.tab?.id;
      if (tab_id === undefined || !saved) return;
      const base = saved;
      // The inline note belongs to the last action, not to the text, so the rebuild keeps it.
      const kept_message = message;
      completion = complete(base.text, base.caret);
      const index = completion?.rows.findIndex((row) => row.tab?.id === tab_id) ?? -1;
      const next = index < 0 && cursor_after_close !== undefined ? completion?.rows.findIndex((row) => row.tab?.id === cursor_after_close) ?? -1 : -1;
      if (index < 0) cursor_after_close = undefined;
      if (index >= 0 || next >= 0) preview(index >= 0 ? index : next);
      else {
        selected = -1;
        saved = undefined;
        replace_text(base.text);
        caret = base.caret;
      }
      message = kept_message;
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
        message = NOT_PICKABLE;
        return;
      }
      // A container row stays selected, so Enter reads its store id and not its name, which can repeat.
      if (picking) return preview(index);
      fresh = false;
      cursor_after_close = undefined;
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
          return { kind: "render" };
        case "list.keys":
          return { kind: "keys" };
        case "tab.act":
          return act_on_rows(args, prompt?.param);
        case "list.select":
          if (args?.action === "toggle") return toggle_selected();
          if (args?.action !== "clear") return mark_rows(args?.action);
          range = undefined;
          selection.clear();
          return { kind: "render" };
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
            leave_picker();
            return { kind: "render" };
          }
          if (range) {
            range = undefined;
            return { kind: "render" };
          }
          if (selection.size > 0 && (in_list_mode() || on_tab_list())) {
            selection.clear();
            return { kind: "render" };
          }
          if (in_list_mode()) {
            leave_list();
            return { kind: "render" };
          }
          if (rows().length === 0) return { kind: "close" };
          list_shown = false;
          return { kind: "render" };
        default:
          return { kind: "render" };
      }
    },
  };
}

export type Session = ReturnType<typeof create_session>;
