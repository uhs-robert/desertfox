// The browser edit layers over the config files, one storage key per kind. Each one wins over the files and survives a reload, an import and a files editor save.
// Saved settings are not in this table: they have their own temp layer, schema and host mirror (`shared/config/config_load.ts`). They share only the change queue and the publish.

import { parse_sequence, to_firefox_shortcut } from "../shared/keys/index.ts";
import type { KeymapMode } from "../shared/keymap.ts";
import { KEYMAP_TABLES } from "../shared/window_table.ts";
import { window_chord_problem } from "../shared/keys/window_chord.ts";
import { ALIAS_EDITS_STORAGE_KEY, ENGINE_EDITS_STORAGE_KEY, KEYMAP_EDITS_STORAGE_KEY } from "../shared/config/storage_keys.ts";

// Mode to key sequence to the command text, as keymap.toml writes it. `""` unbinds a default or file binding.
export type KeymapEdits = Partial<Record<KeymapMode, Record<string, string>>>;

// The search engines and key letters older versions added in the browser, in the shape search_engines.toml and keymap.toml write them, so an export is `stringify` of each part. The Engines page now writes files instead (`engine_file.ts`, `engine_keys_file.ts`).
// `engines` is a table per engine name with child tables inside, and the build is the only judge of the fields. `letters` maps a key letter to an engine name, as `[search_keys]` does: the form's key letter lives and dies with its engine, and keymap.d carries it on export.
export type EngineEdits = { engines?: Record<string, Record<string, unknown>>; letters?: Record<string, string> };

// The command aliases the browser adds, alias name to command id, as command_aliases.toml writes them. The build checks the name and the target.
export type AliasEdits = Record<string, string>;

// A layer with nothing in it is left out of `load_layers` unless it is `keymap`, which every reader already expects.
export type EditLayers = { keymap: KeymapEdits; engines?: EngineEdits; aliases?: AliasEdits };
export type LayerKind = keyof EditLayers;
export type LayerOf<K extends LayerKind> = NonNullable<EditLayers[K]>;

type LayerSpec<K extends LayerKind> = {
  storage_key: string;
  // Keeps what is still valid. A stored value from an older version or a hand edit is dropped, not trusted.
  check: (stored: unknown) => LayerOf<K>;
  optional: boolean;
};

const is_record = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

// A Firefox shortcut takes one chord Firefox accepts, and a window key one chord with Ctrl or Alt, so their keys get those checks, as in the config build.
export function key_problem(mode: KeymapMode, keys: string): string | undefined {
  if (mode === "window") return window_chord_problem(keys);
  return mode === "browser" ? to_firefox_shortcut(keys).error : parse_sequence(keys).error;
}

// The sequence as the compiled tree spells it, so `<A-J>` and `<A-j>` are one edit and replace the default `<A-j>`.
export function normalized_keys(mode: KeymapMode, keys: string): { keys: string; tokens: string[] } | { problem: string } {
  const problem = key_problem(mode, keys);
  if (problem !== undefined) return { problem };
  const tokens = parse_sequence(keys).tokens!;
  return { keys: tokens.join(""), tokens };
}

function checked_keymap_edits(stored: unknown): KeymapEdits {
  if (!is_record(stored)) return {};
  const edits: KeymapEdits = {};
  for (const [mode, table] of Object.entries(stored)) {
    if (!(KEYMAP_TABLES as readonly string[]).includes(mode) || !is_record(table)) continue;
    const kept = Object.entries(table).filter(([keys, text]) => keys !== "" && typeof text === "string" && key_problem(mode as KeymapMode, keys) === undefined);
    if (kept.length > 0) edits[mode as KeymapMode] = by_spelling(Object.fromEntries(kept) as Record<string, string>);
  }
  return edits;
}

// A key that does not parse keeps its spelling. The compile warns about it.
export const spelling_of = (keys: string): string => parse_sequence(keys).tokens?.join("") ?? keys;

// A mode table keyed by `spelling_of`, so a file's `<C-D>` and an edit's `<C-d>` meet. Of two spellings of one key the later wins, as in the compile.
export function by_spelling<V>(table: Record<string, V>): Record<string, V> {
  return Object.fromEntries(Object.entries(table).map(([keys, value]) => [spelling_of(keys), value]));
}

function checked_engine_edits(stored: unknown): EngineEdits {
  if (!is_record(stored)) return {};
  const edits: EngineEdits = {};
  const engines = is_record(stored.engines) ? Object.entries(stored.engines).filter(([name, table]) => name !== "" && !name.includes(".") && is_record(table)) : [];
  if (engines.length > 0) edits.engines = Object.fromEntries(engines) as Record<string, Record<string, unknown>>;
  // One key per letter, as `s` and `S` take it: a letter that is not one key token would bind nothing.
  const letters = is_record(stored.letters) ? Object.entries(stored.letters).filter(([letter, name]) => parse_sequence(letter).tokens?.length === 1 && typeof name === "string" && name !== "") : [];
  if (letters.length > 0) edits.letters = Object.fromEntries(letters) as Record<string, string>;
  return edits;
}

// Only the shape. The build judges the name and the target, and drops an entry it refuses.
function checked_alias_edits(stored: unknown): AliasEdits {
  if (!is_record(stored)) return {};
  return Object.fromEntries(Object.entries(stored).filter(([name, target]) => name !== "" && typeof target === "string" && target !== "")) as AliasEdits;
}

export const EDIT_LAYERS: { [K in LayerKind]: LayerSpec<K> } = {
  keymap: { storage_key: KEYMAP_EDITS_STORAGE_KEY, check: checked_keymap_edits, optional: false },
  engines: { storage_key: ENGINE_EDITS_STORAGE_KEY, check: checked_engine_edits, optional: true },
  aliases: { storage_key: ALIAS_EDITS_STORAGE_KEY, check: checked_alias_edits, optional: true },
};

// The engines layer, empty when none is stored.
export const engine_edits_of = (layers: EditLayers): EngineEdits => layers.engines ?? {};
// The layer without an empty `engines` or `letters`, as `load_layers` reads it back.
export const nonempty_engine_edits = (edits: EngineEdits): EngineEdits => ({
  ...(Object.keys(edits.engines ?? {}).length > 0 && { engines: edits.engines }),
  ...(Object.keys(edits.letters ?? {}).length > 0 && { letters: edits.letters }),
});
export const has_engine_edits = (edits: EngineEdits): boolean => Object.keys(edits.engines ?? {}).length > 0 || Object.keys(edits.letters ?? {}).length > 0;

export const alias_edits_of = (layers: EditLayers): AliasEdits => layers.aliases ?? {};

// The layers the build folds into the config: the ones that are files of the config folder when exported.
export const has_build_edits = (layers: EditLayers): boolean => has_engine_edits(engine_edits_of(layers)) || Object.keys(alias_edits_of(layers)).length > 0;

const KINDS = Object.keys(EDIT_LAYERS) as LayerKind[];

export async function load_layers(): Promise<EditLayers> {
  const stored = await browser.storage.local.get(KINDS.map((kind) => EDIT_LAYERS[kind].storage_key));
  const checked = KINDS.map((kind) => [kind, EDIT_LAYERS[kind].check(stored[EDIT_LAYERS[kind].storage_key])] as const);
  return Object.fromEntries(checked.filter(([kind, layer]) => !EDIT_LAYERS[kind].optional || Object.keys(layer).length > 0)) as EditLayers;
}

// One `set`, so the kinds never part.
export async function store_layers(layers: EditLayers): Promise<void> {
  await browser.storage.local.set(Object.fromEntries(KINDS.map((kind) => [EDIT_LAYERS[kind].storage_key, layers[kind] ?? {}])));
}
