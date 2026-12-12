// What the list offers at the caret: command rows, flag rows of the typed command and value rows. Each row carries
// the text to put in the line, the three list columns and the usage the note row shows.

import type { CommandMeta, Mode, ParamDef } from "../command.ts";
import type { EnumSources } from "../registry/check_shape.ts";
import { tokenize } from "../registry/command_line.ts";
import type { CommandLookup } from "../registry/command_line.ts";
import { first_sentence } from "../registry/summary.ts";
import { flag_alternatives, usage_line } from "../registry/usage.ts";
import { always_default, bare_word_param, default_of, flag_params, is_dynamic_values, positional_params, static_values, subject_param } from "../registry/params.ts";
import { FOLDER_PATH_SEPARATOR, in_folder, pick_filter_folder, rows_in_folder } from "../folder_pick.ts";
import { rank } from "../score.ts";
import type * as setting_completion from "../setting_completion.ts";
import type { SettingCompletion } from "../setting_completion.ts";
import type { Ranked } from "../score.ts";
import type { RankSource } from "../rank_port.ts";
import type { BookmarkItem, BookmarkRows, EngineItem, HeadingItem, SessionItem, TabContainer, TabItem, WindowItem } from "../messages/content.ts";
import { RECENT_BOOKMARKS } from "../rank_port.ts";
import type { LiveKind, LiveSource } from "./live.ts";
import type { anything_ranked } from "./anything.ts";
import { row_of_wire } from "./wire_row.ts";
import type { RankedClient } from "./ranked_client.ts";
import { cursor_context, quote_word } from "./tokenize.ts";
import type { CursorContext } from "./tokenize.ts";

export type TabFlag = "pinned" | "audible" | "muted" | "discarded" | "split";

// What a tab row draws before its name. `status` is `%` for the current tab, `#` for the alternate one and empty otherwise.
// `window_number` is present only when the list spans more than one window.
export type TabMarks = { id: number; status: string; flags: TabFlag[]; favicon?: string; container?: TabContainer; window_number?: number };

// The kinds of row that list mode can mark and act on. A kind adds its name here and registers in `src/cmdline/list_kinds.ts`.
export type RowKind = "tab" | "mark" | "quickmark" | "session" | "workspace" | "bookmark" | "history" | "group" | "window";

export type RowLead = Pick<TabMarks, "status" | "flags" | "favicon"> & { num: number };

export type Row = {
  // The command id of a command row, which the keys column looks up. Flag, value and subject rows have none.
  id?: string;
  // Shown in the first column and matched first.
  name: string;
  // Replaces the word under the caret. It ends in a space unless the line goes on at once, as after `--param=`.
  insert: string;
  description: string;
  // The third column: flag names and the subject of a command, or the short form of a flag.
  args: string;
  // Other names typed for the same row, for example the dotted id behind a family word.
  also_named: string[];
  keywords: string[];
  // The note row shows it while this row is selected.
  usage: string;
  // An engine the line's page cannot fill. The list dims the row.
  unavailable?: boolean;
  // A row the line cannot pick, such as a workspace another window shows. The list dims it and the cursor steps over it.
  muted?: boolean;
  // Where an `open` row came from, drawn as a dim cell: `bm`, `hist` or `site`.
  tag?: string;
  // How much use raises the row's score, see `Candidate.boost`.
  boost?: number;
  // Set on a markable row only, with `row_ref`. List mode marks and acts on rows by them.
  kind?: RowKind;
  // Names the row within its kind and stays the same while the list is re-ranked: the tab id of a tab row. Not the finder's `ref`, which encodes a row of any kind for the `anything` command.
  row_ref?: string;
  // Set on a tab row only. The list draws the cells before the name from it.
  tab?: TabMarks;
  // The row names what the line is about now, such as the container of the tab, and draws like the current tab.
  current?: true;
  // Set on a workspace row only: the cells before the name, drawn like a tab row's.
  lead?: RowLead;
  // Set on a finder row only: the reference the `anything` command acts on, see `shared/anything_ref.ts`.
  ref?: string;
  // Set on a heading row only: how many levels it sits below the shallowest heading of the page. The list pads the name by it.
  indent?: number;
};

export type Completion = {
  rows: Ranked<Row>[];
  // The span of the saved text that a pick replaces.
  start: number;
  end: number;
  // Shown in the note row when no row is selected.
  usage?: string;
  // Whether a source applies here. An empty list then reads "no match".
  listing: boolean;
  // The rows wait for tabs or bookmarks that are still on their way.
  loading?: boolean;
  // The finder with a query typed: the first row is the highlighted one before any key moves the selection, and Enter opens it.
  highlight_first?: boolean;
};

const NO_COMPLETION: Completion = { rows: [], start: 0, end: 0, listing: false };

type Command = NonNullable<ReturnType<CommandLookup["find"]>>;

type Flag = { long: string; short: string | undefined; description: string; valued: boolean };

// One flag per `--` form that `flag_alternatives` lists, with the short forms before it.
// The value that is the default given the `typed` flags is the state without a flag, so only it is hidden.
function flags_of(command: Command, typed: Record<string, unknown>): (param: ParamDef) => Flag[] {
  return (param) => flags_for_param(param, default_of(command, param, typed));
}

function flags_for_param(param: ParamDef, resolved_default: unknown): Flag[] {
  const values = param.type === "enum" ? static_values(param)?.filter((value) => !always_default(param, value)) : undefined;
  const flags: Flag[] = [];
  let shorts: string[] = [];
  let form_index = 0;
  for (const form of flag_alternatives(param)) {
    if (!form.startsWith("--")) {
      shorts.push(form);
      continue;
    }
    const value = values?.[form_index++];
    if (value !== undefined && value === resolved_default) {
      shorts = [];
      continue;
    }
    const described = value === undefined ? param.description : typeof param.description === "object" ? param.description[value] : undefined;
    flags.push({
      long: form.split("=")[0] as string,
      short: shorts[0]?.split("=")[0],
      description: typeof described === "string" ? described : "",
      valued: form.includes("="),
    });
    shorts = [];
  }
  return flags;
}

function args_of(command: Command): string {
  const bare = bare_word_param(command);
  const subject = subject_param(command);
  const engine = bare && is_dynamic_values(bare.values) ? [`<${bare.name}>`] : [];
  return [...engine, ...flag_params(command).flatMap(flags_of(command, {})).map((flag) => flag.long), ...positional_params(command).map((param) => `<${param.name}>`), ...(subject ? [`<${subject.name}>`] : [])].join(" ");
}

// Whether the list offers the command on a line opened from `opened_from`.
export const is_listed = (command: Pick<CommandMeta, "completion">, opened_from: string): boolean =>
  command.completion === undefined || (command.completion !== "hidden" && command.completion.some((mode: Mode) => mode === opened_from));

export function command_rows(commands: readonly CommandMeta[], command_aliases: Readonly<Record<string, string>> = {}, opened_from = "normal"): Row[] {
  const configured = new Map<string, string[]>();
  for (const [alias, id] of Object.entries(command_aliases)) configured.set(id, [...(configured.get(id) ?? []), alias]);
  return commands
    .filter((command) => is_listed(command, opened_from))
    .map((command): Row => {
      const name = command.name ?? command.id;
      return {
        id: command.id,
        name,
        insert: command.params?.length ? `${name} ` : name,
        description: first_sentence(command.intent),
        args: args_of(command),
        also_named: command.name ? [command.id] : [],
        keywords: [...(command.aliases ?? []), ...(configured.get(command.id) ?? []), command.label],
        usage: usage_line(command),
      };
    })
    .sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
}

function flag_rows(command: Command, typed: Record<string, unknown>): Row[] {
  const usage = usage_line(command);
  return flag_params(command).flatMap(flags_of(command, typed)).map((flag) => {
    const equals = flag.valued ? "=" : "";
    const long = `${flag.long}${equals}`;
    const short = flag.short ? `${flag.short}${equals}` : undefined;
    return {
      // Both forms are the name, so a typed short flag finds its row and an exact one ranks first.
      name: short ? `${long} ${short}` : long,
      insert: flag.valued ? long : `${long} `,
      description: flag.description,
      args: "",
      also_named: short ? [long, short] : [],
      keywords: [],
      usage,
    };
  });
}

function value_rows(command: Command, param: ParamDef, sources: EnumSources, current_container?: string): Row[] {
  const values = is_dynamic_values(param.values) ? (param.values.from === "containers" ? (sources.containers ?? []) : []) : (static_values(param) ?? []);
  const usage = usage_line(command);
  return values.map((value) => ({
    name: value,
    insert: `${quote_word(value)} `,
    description: param.value_labels?.[value] ?? "",
    args: "",
    also_named: [],
    keywords: [],
    usage,
    ...(is_dynamic_values(param.values) && param.values.from === "containers" && value === current_container ? { current: true as const } : {}),
  }));
}

// The generated setting rows (`setting_completion.ts`) are about 11 KB, so the command line page loads them on first use instead of bundling them. The completer asks for them by the text it completes: a load that failed is not tried again for the same text, so a refresh after the failure cannot loop.
export type SettingCompletionApi = typeof setting_completion;
export type SettingRead = { ready: true; api: SettingCompletionApi } | { ready: false; failed: boolean };
export type SettingSource = (text: string) => SettingRead;

// The finder's ranking (`anything.ts`) loads the same way, on the first `,,`.
export type FinderApi = { anything_ranked: typeof anything_ranked };
export type FinderSource = (text: string) => { ready: true; api: FinderApi } | { ready: false; failed: boolean };

// `set`, `toggle` and `unset` take setting names first. The words after the name of a setting that lists values offer those values.
function setting_rows(context: Extract<CursorContext, { kind: "subject" }>, text: string, usage: string, theme_names: readonly string[], font_names: readonly string[], settings: SettingSource | undefined): { rows: Row[]; loading?: true } | undefined {
  const command_id = context.command.id;
  if (command_id !== "settings.set" && command_id !== "settings.unset" && command_id !== "settings.toggle") return undefined;
  const read = settings?.(text);
  if (!read) return { rows: [] };
  if (!read.ready) return read.failed ? { rows: [] } : { rows: [], loading: true };
  const { completion_of, is_setting_name, SETTING_COMPLETION } = read.api;
  const row = (name: string, insert: string, description: string): Row => ({ name, insert, description, args: "", also_named: [], keywords: [], usage });
  if (context.position === 0) {
    const wanted = (setting: SettingCompletion) => setting.settable && (command_id !== "settings.toggle" || setting.is_toggle);
    const names = SETTING_COMPLETION.filter(wanted).map((setting) => row(setting.name, `${setting.name} `, setting.expectation));
    return { rows: command_id === "settings.unset" ? [row("all", "all ", "Drop every live change."), ...names] : names };
  }
  const typed = tokenize(text.slice(0, context.start));
  const setting = Array.isArray(typed) ? typed[1]?.text : undefined;
  if (command_id !== "settings.set" || setting === undefined || !is_setting_name(setting)) return { rows: [] };
  const spec = completion_of(setting);
  if (context.position > 1 && !spec.is_list) return { rows: [] };
  const after = tokenize(text.slice(context.end));
  const other_words = [...(Array.isArray(typed) ? typed.slice(2) : []), ...(Array.isArray(after) ? after : [])];
  // Split on whitespace as `parse_setting_text` does: a quoted token can hold several items.
  const already_typed = new Set(other_words.flatMap((token) => token.text.split(/\s+/)));
  // The generated list holds the built-in themes. The config's theme files and imports are known only at runtime, and so are the installed fonts.
  return { rows: spec.values.concat(setting === "theme" ? theme_names : setting.startsWith("font_family") ? font_names : []).filter((value) => !already_typed.has(value)).map((value) => row(value, `${quote_word(value)} `, "")) };
}

const FLAGS: TabFlag[] = ["pinned", "audible", "muted", "discarded", "split"];

const omit_window = ({ window_number, ...marks }: TabMarks): TabMarks => marks;

// The key a mark is stored under: the kind keeps refs of different kinds apart.
export const make_mark_key = (kind: RowKind, ref: string): string => `${kind}:${ref}`;
export const mark_key = (row: Pick<Row, "kind" | "row_ref">): string | undefined => (row.kind !== undefined && row.row_ref !== undefined ? make_mark_key(row.kind, row.row_ref) : undefined);
export const kind_of_mark = (key: string): RowKind => key.slice(0, key.indexOf(":")) as RowKind;
export const ref_of_mark = (key: string): string => key.slice(key.indexOf(":") + 1);

export const marks_of = (tab: TabItem): TabMarks => ({
  id: tab.id,
  status: tab.active ? "%" : tab.alternate ? "#" : "",
  flags: FLAGS.filter((flag) => tab[flag]),
  ...(tab.favicon ? { favicon: tab.favicon } : {}),
  ...(tab.container ? { container: tab.container } : {}),
  ...(tab.window_number === undefined ? {} : { window_number: tab.window_number }),
});

// The sources whose rows list mode can act on. A key letter names a mark or a quickmark, and a session's name is unique, so each is the row's ref.
const LIST_KIND_OF_SOURCE: Partial<Record<LiveKind, RowKind>> = { marks: "mark", quickmarks: "quickmark", saved_quickmarks: "quickmark", sessions: "session", workspaces: "workspace", here_workspaces: "workspace" };

// The number first, so a typed `3` finds the tab at place 3 of the tab bar. The pick puts the number and title in the
// line and the handler reads the leading number. A title with a quote is quoted whole, or the line would not parse.
function tab_rows(tabs: readonly TabItem[], usage: string): Row[] {
  const spans_windows = new Set(tabs.map((tab) => tab.window_number)).size > 1;
  return tabs.map((tab) => ({
    name: `${tab.number}: ${tab.title}`,
    kind: "tab" as const,
    row_ref: String(tab.id),
    tab: spans_windows ? marks_of(tab) : omit_window(marks_of(tab)),
    insert: `${tab.number} ${/["'\\]/.test(tab.title) ? quote_word(tab.title) : tab.title} `,
    description: tab.url,
    args: "",
    also_named: [],
    keywords: [],
    usage,
  }));
}

// Groups and windows have more than one command that lists them, so the line's command decides whether the rows carry a kind: only the commands that close or rename them do. `ga`, `tga` and `Wa` stay plain lists.
const LIST_KIND_OF_COMMAND: Record<string, RowKind> = { "tabgroup.close": "group", "tabgroup.name": "group", "window.close": "window" };

// The number first, as in a tab row, so the handler reads the leading number and a typed `2` finds window 2. The ref is the window id, not the number: the number shifts when any earlier window closes, also between a mark and the verb.
// A flag value ends at a space, so there the number and title go in quoted whole.
function window_rows(windows: readonly WindowItem[], usage: string, in_flag: boolean, row_kind?: RowKind): Row[] {
  return windows.map((window) => ({
    ...(row_kind === undefined ? {} : { kind: row_kind, row_ref: String(window.id) }),
    name: `${window.number} ${window.title}`,
    insert: in_flag ? `${quote_word(`${window.number} ${window.title}`)} ` : `${window.number} ${/["'\\]/.test(window.title) ? quote_word(window.title) : window.title} `,
    description: "",
    args: "",
    also_named: [],
    keywords: [],
    usage,
  }));
}

// The name is the whole subject, so the handler matches it as typed. Newest first is the order the background sends, and an empty word keeps it.
// An inserted id that starts with `@` or `-` goes in quotes, since bare it reads as a context source or a flag. Mozilla allows both forms.
function name_rows(sessions: readonly SessionItem[], usage: string, row_kind?: RowKind): Row[] {
  return sessions.map((session) => ({
    name: session.name,
    ...(row_kind === undefined ? {} : { kind: row_kind, row_ref: session.ref ?? session.name }),
    insert: `${session.insert !== undefined && /^[@-]/.test(session.insert) ? `"${session.insert}"` : quote_word(session.insert ?? session.name)} `,
    description: session.description,
    args: session.args ?? "",
    also_named: [],
    keywords: [],
    usage,
    ...(session.tag === undefined ? {} : { tag: session.tag }),
    ...(session.muted ? { muted: true as const } : {}),
    ...(session.lead ? { lead: { num: session.lead.num, status: session.lead.current ? "%" : "", flags: session.lead.sound ? ["audible" as const] : [], ...(session.lead.favicon ? { favicon: session.lead.favicon } : {}) } } : {}),
  }));
}

// A workspace row's description lists what it holds, for example the title of its last tab. A typed word means a name or the number in the tag cell: Enter on `workspace.open` shows the top match, so a title must not keep a row in the list.
function rank_by_name(word: string, rows: readonly Row[]): Ranked<Row>[] {
  return rank(word, rows.map((row) => ({ name: row.name, also_named: row.tag ? [row.tag.slice(1)] : [], row }))).map(({ row, positions }) => ({ ...row, positions }));
}

// The place first, as in a tab row, so the handler reads the leading number and the pick still finds the heading after the page changed its text.
// The name is the plain text, because the highlight positions count its letters. Indent counts from the shallowest level on the page, so a page without an h1 loses no width.
function heading_rows(headings: readonly HeadingItem[], usage: string): Row[] {
  const top_level = Math.min(...headings.map((heading) => heading.level));
  return headings.map((heading, index) => ({
    name: heading.text,
    insert: `${index + 1} ${/["'\\]/.test(heading.text) ? quote_word(heading.text) : heading.text} `,
    description: `h${heading.level}`,
    args: "",
    also_named: [],
    keywords: [],
    usage,
    indent: heading.level - top_level,
  }));
}

// The place first, as in a heading row, so a pick keeps its identity when two chapters share a title or a title is only digits. The no-chapters row is muted and no pick takes it.
const chapter_rows = (chapters: readonly SessionItem[], usage: string): Row[] =>
  name_rows(chapters, usage).map((row, index) => (row.muted ? row : { ...row, insert: `${index + 1} ${row.insert}` }));

const bookmark_row = (bookmark: BookmarkItem & { id?: string | undefined }, usage: string): Row => ({ ...(bookmark.id ? { kind: "bookmark" as const, row_ref: bookmark.id } : {}), name: bookmark.title, insert: `${quote_word(bookmark.url)} `, description: bookmark.url, args: "", also_named: [], keywords: [], usage, ...(bookmark.boost ? { boost: bookmark.boost } : {}) });

// The dim cell of a bookmark row: the last part of its newest folder, and how many more folders hold the address. Under a filter the newest folder inside it is the one named.
function folder_tag(answer: BookmarkRows, folders: readonly number[], root_path: string | undefined): string {
  const shown = root_path === undefined ? folders[0] : folders.find((index) => in_folder(answer.folders[index] ?? "", root_path));
  const name = shown === undefined ? undefined : answer.folders[shown]?.split(FOLDER_PATH_SEPARATOR).at(-1);
  return name === undefined ? "" : folders.length > 1 ? `${name} +${folders.length - 1}` : name;
}

// A typed `--folder=` keeps the rows in that folder or below. Text that picks no folder lists no row, so a typo never looks like a filter that worked. The handler refuses it the same way.
function bookmark_folder_rows(answer: BookmarkRows, folder_text: unknown, usage: string): Row[] {
  const root_path = (() => {
    if (typeof folder_text !== "string" || folder_text.trim() === "") return undefined;
    try {
      return pick_filter_folder(answer.folders.map((path) => ({ path })), folder_text).path;
    } catch {
      return null;
    }
  })();
  if (root_path === null) return [];
  const kept = root_path === undefined ? answer.rows : rows_in_folder(answer, root_path);
  return kept.map((row) => ({ ...bookmark_row(row, usage), tag: folder_tag(answer, row.folders, root_path) }));
}

// `engine.show` works on any engine, so only a search marks the ones the page cannot fill.
function engine_rows(engines: readonly EngineItem[], usage: string, marks_unavailable: boolean, word: string): Row[] {
  // A word that ends in a dot names a family, so only its engines are ranked.
  const family = word.endsWith(".") ? engines.filter((engine) => engine.name.startsWith(word)) : engines;
  return family.map((engine) => {
    const unavailable = marks_unavailable && !engine.available;
    return {
      name: engine.name,
      insert: `${quote_word(engine.name)} `,
      description: engine.label,
      args: unavailable ? "unavailable" : "",
      also_named: [],
      keywords: [],
      usage,
      ...(unavailable ? { unavailable } : {}),
    };
  });
}

const live_kind_of = (param: ParamDef | undefined): LiveKind | undefined => {
  if (!param || !is_dynamic_values(param.values)) return undefined;
  const from = param.values.from;
  return from === "tabs" || from === "bookmarks" || from === "windows" || from === "headings" || from === "chapters" || from === "sessions" || from === "registers" || from === "folders" || from === "marks" || from === "quickmarks" || from === "saved_quickmarks" || from === "groups" || from === "workspaces" || from === "here_workspaces" || from === "send_workspaces" || from === "addon_panels" ? from : from === "search_engines" ? "engines" : undefined;
};

// The engine takes the first word of `search`, ahead of the query that follows it.
function first_word_param(command: Command, engine_settled: boolean): ParamDef | undefined {
  const bare = bare_word_param(command);
  if (!engine_settled && bare && is_dynamic_values(bare.values) && bare.values.from === "search_engines") return bare;
  // The positional word comes ahead of the subject, so its fixed list is the first word's (`media ` lists the actions).
  const positional = positional_params(command)[0];
  return positional && static_values(positional) ? positional : (subject_param(command) ?? bare);
}

// The lists the background ranks, because they rank the history.
const ranked_kind_of = (param: ParamDef | undefined): RankSource | undefined => {
  const from = param && is_dynamic_values(param.values) ? param.values.from : undefined;
  return from === "open" || from === "history" || from === "anything" ? from : undefined;
};

// The completer reads the commands once, so each keystroke only ranks.
// `live` supplies the tabs, bookmarks and engines, and `ranked` the rows the background ranks. Without them those subjects list nothing.
export function create_completer(
  lookup: CommandLookup,
  commands: readonly CommandMeta[],
  command_aliases: Readonly<Record<string, string>>,
  sources: EnumSources,
  opened_from = "normal",
  live?: Pick<LiveSource, "read"> & Partial<Pick<LiveSource, "read_all_tabs">>,
  theme_names: readonly string[] = [],
  ranked?: Pick<RankedClient, "read">,
  font_names: readonly string[] = [],
  current_container?: string,
  settings?: SettingSource,
  finder?: FinderSource,
) {
  const all_commands = command_rows(commands, command_aliases, opened_from);
  // The last ranked list, which stays drawn while the next answer is on its way.
  let shown: { source: RankSource; rows: Ranked<Row>[] } | undefined;
  const ranked_rows = (source: RankSource, text: string, word: string, usage: string): { rows: Ranked<Row>[]; loading?: true } => {
    if (!ranked) return { rows: [] };
    if (source === "anything") {
      const loaded = finder?.(text);
      if (!loaded) return { rows: [] };
      // The reads start before the chunk check, so the first `,,` waits for the slower of the chunk and the rank, not both.
      const engines = live?.read("engines");
      const tabs = live?.read_all_tabs?.();
      const read = tabs && ranked.read({ source, word, over_fetch: new Set(tabs.map((tab) => tab.url)).size });
      // A failed load lists nothing for this text, and the next typed key tries again.
      if (!loaded.ready && loaded.failed) return { rows: [] };
      if (!loaded.ready || !read?.ready || !engines || engines.loading) return { rows: shown?.source === source ? shown.rows : [], loading: true };
      const finder_tabs = tab_rows(tabs!, usage).map((row, index) => ({ row, url: tabs![index]!.url, id: tabs![index]!.id, last_used: read.reply.finder?.tab_used[tabs![index]!.id] ?? 0, current: tabs![index]!.active === true }));
      shown = { source, rows: loaded.api.anything_ranked({ word, usage, tabs: finder_tabs, reply: read.reply, engines: engines.items }) };
      return { rows: shown.rows };
    }
    const read = ranked.read({ source, word, over_fetch: 0 });
    if (!read.ready) return { rows: shown?.source === source ? shown.rows : [], loading: true };
    shown = { source, rows: read.reply.rows.map((wire) => row_of_wire(wire, usage, source === "history")) };
    return { rows: shown.rows };
  };
  return (text: string, caret: number): Completion => {
    const context = cursor_context(text, caret, lookup.find);
    if (context.kind === "none") return NO_COMPLETION;
    const span = { start: context.start, end: context.end };
    if (context.kind === "command") return { ...span, rows: rank(context.word, all_commands, undefined, true), listing: true };
    const usage = usage_line(context.command);
    if (context.kind === "flag") return { ...span, usage, rows: rank(context.word, flag_rows(context.command, context.typed)), listing: true };
    const setting_result = context.kind === "subject" ? setting_rows(context, text, usage, theme_names, font_names, settings) : undefined;
    if (setting_result) return { ...span, usage, rows: rank(context.word, setting_result.rows), listing: setting_result.rows.length > 0 || setting_result.loading === true, ...(setting_result.loading ? { loading: true } : {}) };
    const param = context.kind === "flag_value" ? context.param : context.position === 0 ? first_word_param(context.command, context.engine_settled) : undefined;
    // A new workspace cannot take the name of a listed one.
    const names_new_workspace = context.kind === "subject" && context.typed.action === "workspace_new";
    // `media quality ` lists the levels of the page's player: the first word that is not a flag is the action, and the subject after it is the value.
    const kind = context.kind === "subject" && context.command.id === "media.act" && context.position === 1 && (tokenize(text.slice(0, context.start)) as { text: string }[]).slice(1).find((token) => !token.text.startsWith("-"))?.text === "quality" ? "quality_levels" : names_new_workspace ? undefined : live_kind_of(param);
    const ranked_source = ranked_kind_of(param);
    if (ranked_source) {
      // The finder highlights its first row while a query is typed, also while the rows are on their way, so Enter waits for them.
      const highlight_first = ranked_source === "anything" && context.word.trim() !== "";
      return { ...span, usage, listing: true, ...ranked_rows(ranked_source, text, context.word, usage), ...(highlight_first ? { highlight_first } : {}) };
    }
    if (kind && live) {
      const read = live.read(kind);
      if (read.loading) return { ...span, usage, rows: [], listing: true, loading: true };
      const rows =
        kind === "tabs"
          ? tab_rows(read.items as TabItem[], usage)
          : kind === "engines"
            ? engine_rows(read.items as EngineItem[], usage, context.command.id !== "engine.show", context.word)
            : kind === "windows"
              ? window_rows(read.items as WindowItem[], usage, context.kind === "flag_value", LIST_KIND_OF_COMMAND[context.command.id])
              : kind === "headings"
                ? heading_rows(read.items as HeadingItem[], usage)
                : kind === "bookmarks"
                  ? bookmark_folder_rows(read.items as BookmarkRows, context.kind === "subject" ? context.typed.folder : undefined, usage)
                  : kind === "chapters"
                    ? chapter_rows(read.items as SessionItem[], usage)
                    : name_rows(read.items as SessionItem[], usage, LIST_KIND_OF_SOURCE[kind] ?? (kind === "groups" ? LIST_KIND_OF_COMMAND[context.command.id] : undefined));
      // A muted row of this list is the reason it is empty, so a typed word never filters it out.
      const ranked =
        kind === "addon_panels"
          ? [...rank_by_name(context.word, rows.filter((row) => !row.muted)), ...rows.filter((row) => row.muted).map((row) => ({ ...row, positions: [] }))]
          : kind === "workspaces" || kind === "here_workspaces" || kind === "send_workspaces"
            ? rank_by_name(context.word, rows)
            : rank(context.word, rows);
      return { ...span, usage, rows: kind === "bookmarks" && context.word.trim() === "" ? ranked.slice(0, RECENT_BOOKMARKS) : ranked, listing: true };
    }
    const rows = param ? value_rows(context.command, param, sources, current_container) : [];
    return { ...span, usage, rows: rank(context.word, rows), listing: rows.length > 0 };
  };
}
