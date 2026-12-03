// The settings page without a DOM: which control each setting gets, the checks as you type, and the session that sends changes and absorbs refreshes. Tests read this module.

import type { ChangeSetting, ChangeSettingAnswer, ListSettingsAnswer, SettingListRow } from "../shared/messages/page.ts";
import type { Ask, PageRequests } from "../shared/messages/map.ts";
import type { SettingTag } from "../shared/setting_list.ts";
import { BROWSER_MODULE_PROTOCOL_VERSION } from "../shared/browser_module_protocol.ts";
import type { ModuleStatus } from "../shared/browser_module_protocol.ts";
import { MODULE_LEVEL, NEEDED_MODULE_LEVEL } from "../shared/browser_module_levels.ts";
import { SETTING_DOCS, SETTING_HELP } from "../shared/settings_docs.ts";
import { FILE_WRITTEN_SETTINGS, is_setting_name, SETTING_SPECS } from "../shared/settings_schema.ts";

// Shown on a row `:set` refuses.
// `reload_key` is the live key of config.reload. A settings file is a text file in the DesertFox folder, which the Advanced block explains.
export const read_only_note = (reload_key: string): string => `You cannot change this setting here. Edit it in a settings file, a text file in your DesertFox folder, then press ${reload_key}. See Advanced at the bottom of this page.`;

// A group takes the settings whose name starts with one of its prefixes. A setting that matches none lands in the last group. `intro` is the one sentence under the group's heading.
export const GROUPS: { title: string; intro: string; prefixes: string[] }[] = [
  { title: "Appearance", intro: "Colors, the mode badge and the which-key panel.", prefixes: ["theme", "light_", "mode_indicator", "ui_style", "which_key_"] },
  { title: "New tab", intro: "What the new tab page shows.", prefixes: ["newtab_", "new_tab_page", "home_page"] },
  { title: "Search", intro: "Which search engine runs by default and how a search opens.", prefixes: ["default_engine", "search_", "container_"] },
  { title: "Command line and completion", intro: "How the command line looks and what it suggests as you type.", prefixes: ["cmdline_", "completion_", "open_completion", "history_completion_"] },
  { title: "General", intro: "Everything else, such as hints, zoom and site rules, and the desktop link, which needs the native host (an optional small Linux program).", prefixes: [] },
];

export function group_of(name: string): string {
  return (GROUPS.find((group) => group.prefixes.some((prefix) => name.startsWith(prefix))) ?? GROUPS.at(-1)!).title;
}

// `statusbar` is in `off` whenever the bar is turned off, so it is no fault to report.
function matched_module_text(level: number, parts_off: string[]): string {
  const parts = parts_off.join(", ");
  if (level >= NEEDED_MODULE_LEVEL) {
    if (parts_off.length === 0) return `The module (level ${level}) is connected.`;
    // The update page refuses a module newer than this build, so the fix there is a newer DesertFox.
    const fix = level > MODULE_LEVEL ? "update DesertFox" : "run :browser_module.update";
    return `The module (level ${level}) is connected. These parts do not run: ${parts}. Restart Firefox. If they stay off, ${fix} and restart again.`;
  }
  const level_line = level === 0 ? "The module is connected, but it states no level, so most of its features stay off. Run :browser_module.update, then restart Firefox." : `The module (level ${level}) is connected, but DesertFox needs level ${NEEDED_MODULE_LEVEL} for some features. Run :browser_module.update, then restart Firefox.`;
  return parts_off.length === 0 ? level_line : `${level_line} These parts do not run: ${parts}.`;
}

// The line under the browser module row: what became of the module's hello. Nothing before the setting is on.
export function module_status_text(status: ModuleStatus | undefined): string {
  if (status === undefined) return "";
  switch (status.result) {
    case "waiting": return "No module is connected. Run :browser_module.install. If you installed it, restart Firefox and check desertfox.browser_module.enabled in about:config.";
    case "matched": return matched_module_text(status.level ?? 0, (status.off ?? []).filter((part) => part !== "statusbar"));
    case "mismatch": return `The module speaks version ${status.module_v} of the channel, DesertFox speaks version ${BROWSER_MODULE_PROTOCOL_VERSION}. The module stays idle. ${status.module_v < BROWSER_MODULE_PROTOCOL_VERSION ? "Run :browser_module.update, then restart Firefox." : "Update DesertFox."}`;
    case "invalid": return `DesertFox ignored the module's hello: ${status.problem}.`;
  }
}

// What the page draws for a setting.
export type Control =
  | { type: "checkbox" }
  // `options` are typed, so a number or boolean option goes back to the background with its type.
  | { type: "select"; options: unknown[] }
  | { type: "number" }
  // `suggestions` fill a datalist. They are not a limit.
  | { type: "text"; suggestions: string[] }
  | { type: "text_list" }
  // The order of the checked items is the value's order, so each item has up and down buttons.
  | { type: "ordered_list"; items: string[] }
  // A list of links, each a label, an address and an optional group, as `newtab_links` holds them.
  | { type: "link_list" }
  | { type: "read_only" };

// `engines` are the names `default_engine` can take. A value in force that no option names stays selectable, so the control never shows something the setting does not hold.
export function control_of(row: SettingListRow, engines: string[], font_names: readonly string[] = []): Control {
  if (!row.settable) return { type: "read_only" };
  const keep_current = (options: unknown[]) => (row.value === undefined || options.some((option) => option === row.value) ? options : [...options, row.value]);
  switch (row.kind) {
    case "boolean": return { type: "checkbox" };
    case "enum": return { type: "select", options: row.allowed ?? [] };
    case "number": return { type: "number" };
    case "enum_list": return { type: "ordered_list", items: (row.allowed ?? []) as string[] };
    case "text_list": return { type: "text_list" };
    case "table_list": return { type: "link_list" };
    case "custom":
      if (row.name === "theme") return { type: "select", options: keep_current(row.allowed ?? []) };
      return { type: "text", suggestions: row.name === "font_family" || row.name === "font_family_mono" ? [...font_names] : [] };
    case "text":
      return row.name === "default_engine" ? { type: "select", options: keep_current(engines) } : { type: "text", suggestions: [] };
    case "line": return { type: "text", suggestions: (row.allowed ?? []) as string[] };
    case "site_table":
    case "text_table":
    default: return { type: "read_only" };
  }
}

// A text control's raw text as the typed value. A number field's empty or broken text becomes NaN, which the check refuses.
export function value_of_text(control: Control, text: string): unknown {
  if (control.type === "number") return text.trim() === "" ? Number.NaN : Number(text);
  if (control.type === "text_list") return text.split("\n").map((line) => line.trim()).filter((line) => line !== "");
  return text;
}

// The text a text control shows for a value.
export function text_of_value(control: Control, value: unknown): string {
  if (value === undefined) return "";
  if (control.type === "text_list") return Array.isArray(value) ? value.join("\n") : "";
  return String(value);
}

// The error line for a typed value, or undefined when the setting takes it.
export function problem_with(name: string, value: unknown): string | undefined {
  if (!is_setting_name(name)) return `unknown setting ${name}`;
  const spec = SETTING_SPECS[name];
  return spec.check(value) ? undefined : `${name}: expected ${spec.expectation}`;
}

// The tag text for each top layer: a setting shows "changed" or "default". The record type fails the build when a layer is added without a label.
export const LAYER_LABEL: Record<SettingTag | "default", string> = {
  "settings.toml": "changed",
  saved: "changed",
  temp: "changed until restart",
  default: "default",
};

// The tooltip of the tag, which names the layer that sets the value.
export const LAYER_TITLE: Record<SettingTag | "default", string> = {
  "settings.toml": "Changed in a settings file",
  saved: "Changed on this page",
  temp: "Changed until you restart Firefox",
  default: "The built-in default",
};

// A changed setting is one whose value comes from any layer above the built-in default.
export const is_changed = (row: SettingListRow): boolean => row.top_layer !== "default";

export type Field = {
  row: SettingListRow;
  control: Control;
  group: string;
  label: string;
  // The long description, for the closed "More" fold.
  doc: string;
  summary: string;
  // A value the reader typed that the background has not acknowledged. While it is set, a refresh leaves the field alone.
  draft?: { value: unknown };
  // An error from the check or the background, shown under the field.
  error?: string;
  // What `:set` would have toasted, for example a warning that the default engine names nothing.
  note?: string;
};

export type SessionDeps = {
  send: Ask<Pick<PageRequests, "change_setting" | "list_settings" | "list_font_names">>;
  engines: string[];
  // Fills the `{key:name}` marks of the setting prose with the keys of the live keymap.
  resolve_keys: (text: string) => string;
  // Called with the name of a field that changed, or undefined when any field may have.
  on_change: (name: string | undefined) => void;
};

export function create_settings_session(deps: SessionDeps) {
  const fields = new Map<string, Field>();
  // The font setting's suggestions. Read once per load, so a slow host never holds up the list.
  let font_names: string[] = [];
  // Bumped when a field's own edit starts and when its answer lands. A refresh that began before a bump is stale for that field.
  const touched = new Map<string, number>();
  const bump = (name: string) => touched.set(name, (touched.get(name) ?? 0) + 1);
  let refresh_running = false;
  let refresh_again = false;

  const new_field = (row: SettingListRow): Field => ({
    row,
    control: control_of(row, deps.engines, font_names),
    group: group_of(row.name),
    doc: deps.resolve_keys(SETTING_DOCS[row.name as keyof typeof SETTING_DOCS] ?? ""),
    label: SETTING_HELP[row.name as keyof typeof SETTING_HELP]?.label ?? row.name,
    summary: deps.resolve_keys(SETTING_HELP[row.name as keyof typeof SETTING_HELP]?.summary ?? ""),
  });

  function take_row(name: string, row: SettingListRow): void {
    const field = fields.get(name);
    if (field) Object.assign(field, new_field(row));
    else fields.set(name, new_field(row));
  }

  // A rejected send, for example while the background restarts, reads as a refusal.
  async function ask_for_list(): Promise<ListSettingsAnswer> {
    try {
      return await deps.send({ type: "list_settings" });
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
  }

  // Names are only suggestions, so a failed ask leaves the field with none.
  async function ask_for_font_names(): Promise<string[]> {
    try {
      const names = await deps.send({ type: "list_font_names" });
      return Array.isArray(names) ? names.filter((name): name is string => typeof name === "string") : [];
    } catch {
      return [];
    }
  }

  async function refresh_once(): Promise<void> {
    const seen = new Map(touched);
    const answer = await ask_for_list();
    if (!answer.ok) return;
    for (const row of answer.settings) {
      const field = fields.get(row.name);
      if (field && (field.draft !== undefined || (touched.get(row.name) ?? 0) !== (seen.get(row.name) ?? 0))) continue;
      take_row(row.name, row);
    }
    deps.on_change(undefined);
  }

  // Many storage events arrive for one change, so overlapping calls share one more pass.
  async function refresh(): Promise<void> {
    if (refresh_running) {
      refresh_again = true;
      return;
    }
    refresh_running = true;
    try {
      do {
        refresh_again = false;
        await refresh_once();
      } while (refresh_again);
    } finally {
      refresh_running = false;
    }
  }

  // Marks the reader's typing: the check runs, nothing is sent.
  function draft(name: string, value: unknown): void {
    const field = fields.get(name);
    if (!field || field.control.type === "read_only") return;
    field.draft = { value };
    const problem = problem_with(name, value);
    if (problem === undefined) delete field.error;
    else field.error = problem;
    delete field.note;
    deps.on_change(name);
  }

  async function answered(name: string, field: Field, sequence: number, request: Omit<ChangeSetting, "type" | "name">, answer: ChangeSettingAnswer): Promise<void> {
    // A later edit of this field is in flight. Its answer decides.
    if (touched.get(name) !== sequence) return;
    bump(name);
    // The reader typed again while the save was in flight. That draft and its check result stay.
    const typed_since = field.draft !== undefined && (request.action === "reset" || JSON.stringify(field.draft.value) !== JSON.stringify(request.value));
    if (answer.ok) {
      Object.assign(field, new_field(answer.setting));
      field.note = answer.message;
      if (!typed_since) {
        delete field.draft;
        delete field.error;
      }
    } else if (!typed_since) {
      field.error = answer.message;
    }
    deps.on_change(name);
  }

  async function send_change(name: string, request: Omit<ChangeSetting, "type" | "name">): Promise<void> {
    const field = fields.get(name);
    if (!field) return;
    bump(name);
    const sequence = touched.get(name)!;
    let answer: ChangeSettingAnswer;
    try {
      answer = await deps.send({ type: "change_setting", name, ...request });
    } catch (error) {
      answer = { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
    await answered(name, field, sequence, request, answer);
  }

  // Saves at once, like `:set`, unless the check refuses the value. A consent setting goes into the saved edits, every other one into settings.toml.
  async function commit(name: string, value: unknown): Promise<void> {
    draft(name, value);
    if (fields.get(name)?.error !== undefined) return;
    await send_change(name, { action: "set", value, ...(FILE_WRITTEN_SETTINGS.has(name) && { layer: "file" as const }) });
  }

  // Drops the saved and the temp edit and, for a setting written to settings.toml, removes it there, so the default shows. Also discards a draft.
  async function reset(name: string): Promise<void> {
    const field = fields.get(name);
    if (!field) return;
    delete field.draft;
    delete field.error;
    await send_change(name, { action: "reset", ...(FILE_WRITTEN_SETTINGS.has(name) && { layer: "file" as const }) });
  }

  return {
    fields: () => [...fields.values()],
    field: (name: string) => fields.get(name),
    load: async (): Promise<boolean> => {
      let answer: ListSettingsAnswer;
      [font_names, answer] = await Promise.all([ask_for_font_names(), ask_for_list()]);
      if (!answer.ok) return false;
      fields.clear();
      for (const row of answer.settings) take_row(row.name, row);
      deps.on_change(undefined);
      return true;
    },
    refresh,
    draft,
    commit,
    reset,
  };
}

export type SettingsSession = ReturnType<typeof create_settings_session>;

// Whether Reset has something to undo: a browser edit, or a value in the config files that a reset removes from settings.toml.
// A value from a `settings.d` file shows the same tag, and its reset answers with that file's name.
export function can_reset(row: SettingListRow): boolean {
  return row.top_layer === "saved" || row.top_layer === "temp" || (row.top_layer === "settings.toml" && FILE_WRITTEN_SETTINGS.has(row.name));
}
