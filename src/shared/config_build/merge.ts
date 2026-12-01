// Merges the layers of each data kind. `search_keys`, `container_keys` and `site_keys` stay
// as written: the background's keymap compiler expands them.
// A later layer wins per key, except `site_rules`, whose layers add up. Nothing here knows the command list, so binding
// strings stay strings until `resolve_bindings` in check.ts parses them.

import type { SearchEngine, Settings } from "../config.ts";
import { nodes_of_file, resolve_engines } from "../engines/index.ts";
import type { EngineNode } from "../engines/index.ts";
import type { KeymapConfig } from "../keymap.ts";
import { KEYMAP_TABLES } from "../window_table.ts";
import type { SiteRuleRow } from "../match_pattern.ts";
import { MAX_QUICKMARK_URL_CHARS, QUICKMARK_KEY } from "../quickmark_names.ts";
import { is_plain_object } from "./errors.ts";
import { is_setting_name, SETTING_NAMES, SETTING_SPECS, without_retired_values } from "../settings_schema.ts";
import type { DataLayer } from "./source_files.ts";

// Where each merged entry came from, so a later check can name the file and key.
export type Origins = Map<string, string>;

export type MergedData = {
  keymap: KeymapConfig;
  search_engines: Record<string, SearchEngine>;
  command_aliases: Record<string, string>;
  quickmarks: Record<string, string>;
  settings: Partial<Settings>;
  origins: Origins;
};

export function origin_key(section: string, key: string): string {
  return `${section}\u0000${key}`;
}

// The section of the per-row origins of `site_rules`, which concatenates across files. The key is the row's index in the merged list.
export const SITE_RULE_ROW_SECTION = "settings.site_rules";

function merge_map_layers(
  layers: DataLayer[],
  section: string,
  origins: Origins,
  accept: (value: unknown, where: string, key: string) => boolean,
): Record<string, unknown> {
  const merged: Record<string, unknown> = {};
  for (const layer of layers) {
    for (const [key, value] of Object.entries(layer.data)) {
      if (!accept(value, `${layer.file}: ${key}`, key)) continue;
      merged[key] = value;
      origins.set(origin_key(section, key), layer.file);
    }
  }
  return merged;
}

function merge_keymap(layers: DataLayer[], origins: Origins, problems: string[]): KeymapConfig {
  const merged: Record<string, Record<string, unknown>> = {};
  const generator_sections = ["search_keys", "container_keys", "site_keys", "modifiers", "group_names"];

  for (const layer of layers) {
    for (const [section, value] of Object.entries(layer.data)) {
      const is_mode = (KEYMAP_TABLES as readonly string[]).includes(section);
      if (!is_mode && !generator_sections.includes(section)) {
        problems.push(
          `${layer.file}: unknown keymap section "${section}" (known: ${[...KEYMAP_TABLES, ...generator_sections].join(", ")})`,
        );
        continue;
      }
      if (!is_plain_object(value)) {
        problems.push(`${layer.file}: keymap section "${section}" must be an object`);
        continue;
      }
      const target = (merged[section] ??= {});
      for (const [key, entry] of Object.entries(value)) {
        if (key === "") {
          problems.push(`${layer.file}: keymap.${section} has an empty key`);
          continue;
        }
        if (section === "site_keys") {
          if (!Array.isArray(entry) || entry.length === 0 || !entry.every((name) => typeof name === "string" && name !== "")) {
            problems.push(`${layer.file}: site_keys["${key}"] must be a non-empty list of engine names`);
            continue;
          }
          target[key] = entry;
          origins.set(origin_key(`keymap.${section}`, key), layer.file);
          continue;
        }
        if (section === "modifiers") {
          if (!is_plain_object(entry) || Object.keys(entry).length === 0 || !Object.values(entry).every((arg) => ["string", "number", "boolean"].includes(typeof arg))) {
            problems.push(`${layer.file}: modifiers["${key}"] must be a table of args, for example { rapid = true, label = "Rapid" }`);
            continue;
          }
          target[key] = entry;
          origins.set(origin_key(`keymap.${section}`, key), layer.file);
          continue;
        }
        if (generator_sections.includes(section) && (typeof entry !== "string" || entry === "")) {
          problems.push(`${layer.file}: ${section}["${key}"] must be a non-empty string`);
          continue;
        }
        if (!generator_sections.includes(section) && !is_command_text(entry)) {
          problems.push(`${layer.file}: keymap.${section}["${key}"] must be a command string, "" to unbind, a list of command strings, or { run = "...", label = "...", intent = "..." }`);
          continue;
        }
        // TOML has no null: "" is the unbind marker, stored as null.
        target[key] = entry === "" ? null : entry;
        origins.set(origin_key(`keymap.${section}`, key), layer.file);
      }
    }
  }
  return merged as KeymapConfig;
}

function is_command_text(entry: unknown): boolean {
  if (typeof entry === "string") return true;
  if (is_plain_object(entry)) {
    const only_known_fields = Object.keys(entry).every((key) => key === "run" || key === "label" || key === "intent");
    const has_run = typeof entry.run === "string" ? entry.run !== "" : Array.isArray(entry.run) && is_command_text(entry.run);
    return only_known_fields && has_run && (entry.label === undefined || typeof entry.label === "string") && (entry.intent === undefined || typeof entry.intent === "string");
  }
  return Array.isArray(entry) && entry.length > 0 && entry.every((item) => typeof item === "string" && item.trim() !== "");
}

// Engines are a tree of tables. A later file replaces the table at the same dotted path and leaves the parent
// and the other children alone, so origins stay per engine.
function merge_search_engines(layers: DataLayer[], origins: Origins, problems: string[]): Record<string, SearchEngine> {
  const by_path = new Map<string, EngineNode>();
  for (const layer of layers) {
    for (const node of nodes_of_file(layer.file, layer.data, problems)) by_path.set(node.path, node);
  }
  const resolved = resolve_engines([...by_path.values()]);
  problems.push(...resolved.problems);
  for (const name of Object.keys(resolved.engines)) {
    // A generated child has no table of its own: it comes from the nearest table above it.
    for (let path = name; path !== ""; path = path.includes(".") ? path.slice(0, path.lastIndexOf(".")) : "") {
      const node = by_path.get(path);
      if (node) {
        origins.set(origin_key("search_engines", name), node.file);
        break;
      }
    }
  }
  return resolved.engines;
}

function merge_command_aliases(layers: DataLayer[], origins: Origins, problems: string[]) {
  return merge_map_layers(layers, "command_aliases", origins, (value, where) => {
    const valid = typeof value === "string" && value !== "";
    if (!valid) problems.push(`${where}: an alias maps to a command id string`);
    return valid;
  }) as Record<string, string>;
}

function merge_quickmarks(layers: DataLayer[], origins: Origins, problems: string[]) {
  return merge_map_layers(layers, "quickmarks", origins, (value, where, key) => {
    const valid_key = QUICKMARK_KEY.test(key);
    if (!valid_key) problems.push(`${where}: a quickmark key is one letter or digit`);
    const valid_url = typeof value === "string" && value !== "" && value.length <= MAX_QUICKMARK_URL_CHARS;
    if (valid_key && !valid_url) problems.push(`${where}: a quickmark maps to an address string of at most ${MAX_QUICKMARK_URL_CHARS} characters`);
    return valid_key && valid_url;
  }) as Record<string, string>;
}

// The `site_rules` rows of settings layers in merge order, each with its file. Layers whose value fails the setting's check add nothing, as in the merge.
// The popup's recheck reads the files through this too, so it judges the list the build produces.
export function site_rule_rows(layers: readonly DataLayer[]): { file: string; row: SiteRuleRow }[] {
  return layers.flatMap((layer) => {
    const rows = without_retired_values(layer.data).site_rules;
    return SETTING_SPECS.site_rules.check(rows) ? (rows as SiteRuleRow[]).map((row) => ({ file: layer.file, row })) : [];
  });
}

// `site_rules` is the one setting whose files add up: settings.toml's rows, then each settings.d file's in name order. The first matching row decides a column, so an earlier file wins, the reverse of a scalar.
// Each row keeps its file in `origins` under its index, so a message names the file of the row.
function merge_settings(layers: DataLayer[], origins: Origins, problems: string[]) {
  const merged = merge_setting_layers(layers, origins, problems);
  const rows = site_rule_rows(layers);
  rows.forEach(({ file }, index) => origins.set(origin_key(SITE_RULE_ROW_SECTION, String(index)), file));
  if (Object.hasOwn(merged, "site_rules")) merged.site_rules = rows.map(({ row }) => row);
  return merged;
}

function merge_setting_layers(layers: DataLayer[], origins: Origins, problems: string[]): Partial<Settings> {
  return merge_map_layers(layers.map((layer) => ({ ...layer, data: without_retired_values(layer.data) })), "settings", origins, (value, where, name) => {
    if (!is_setting_name(name)) {
      problems.push(`${where}: unknown setting (known: ${SETTING_NAMES.join(", ")})`);
      return false;
    }
    const valid = SETTING_SPECS[name].check(value);
    if (!valid) {
      const detail = SETTING_SPECS[name].explain?.(value);
      problems.push(`${where}: expected ${SETTING_SPECS[name].expectation}${detail ? `, but ${detail}` : ""}`);
    }
    return valid;
  }) as Partial<Settings>;
}

export function merge_layers(layers: Record<string, DataLayer[]>, problems: string[]): MergedData {
  const origins: Origins = new Map();
  const keymap = merge_keymap(layers.keymap ?? [], origins, problems);
  const settings = merge_settings(layers.settings ?? [], origins, problems);

  return {
    keymap,
    search_engines: merge_search_engines(layers.search_engines ?? [], origins, problems),
    command_aliases: merge_command_aliases(layers.command_aliases ?? [], origins, problems),
    quickmarks: merge_quickmarks(layers.quickmarks ?? [], origins, problems),
    settings,
    origins,
  };
}
