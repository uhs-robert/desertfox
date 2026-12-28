// The key editor's messages: the binding list, the check of one binding, and one key edit. A key edit goes through `change_layers`, so it shares the queue and rollback of `:set`.

import type { MergedConfig } from "../shared/config.ts";
import type { KeyBinding, BoundInvocation } from "../shared/invocation.ts";
import { mode_in_sentence, type KeymapConfig, type KeymapMode } from "../shared/keymap.ts";
import { KEYMAP_TABLES } from "../shared/window_table.ts";
import { STALE_MOVE_REFUSAL } from "../shared/messages/page.ts";
import type { BindingRow, ChangeKeymap, ChangeKeymapAnswer, CheckBinding, CheckBindingAnswer, ListBindingsAnswer } from "../shared/messages/page.ts";
import { ANY_KEY } from "../shared/prefix_tree.ts";
import type { CompiledKeymap, CompiledModeParent, TreeBranch, TreeLeaf, TreeNode } from "../shared/prefix_tree.ts";
import { parse_sequence, to_firefox_shortcut } from "../shared/keys/index.ts";
import { plan_slots, SLOT_COUNT } from "./slots.ts";
import { resolve_mode_parents, shown_steps, with_resolved_modes } from "../shared/keys/mode_parents.ts";
import type { SlotMap } from "./slots.ts";
import type { EnumSources } from "../shared/registry/check_args.ts";
import type { Registry } from "../shared/registry/index.ts";
import { print_command } from "../shared/registry/print_command.ts";
import { shipped_keymap_for } from "./ctrl_find.ts";
import { config_entry_resolver } from "./compile.ts";
import type { CompileOutput } from "./compile.ts";
import { by_spelling, normalized_keys, spelling_of } from "./edit_layers.ts";
import type { EditLayers, KeymapEdits } from "./edit_layers.ts";

// Read in the change queue. `compile` compiles the config in force under the given layers.
// `slot_map` is the chord-to-slot map in force, so the slot check plans as the next publish will.
export type KeymapState = { config: MergedConfig; layers: EditLayers; slot_map?: SlotMap; compile: (layers: EditLayers) => CompileOutput };

export type KeymapMessageDeps = {
  default_keymap: KeymapConfig;
  registry: Registry;
  read_keymap_state: () => Promise<KeymapState>;
  // `decide` gets the state read in the same queue turn as the change, so no other tab's change lands between them.
  change_layers: (kind: "keymap", decide: (current: KeymapEdits, state: KeymapState) => KeymapEdits | undefined) => Promise<void>;
};

// The text keymap.toml would write for an invocation. A prompted param goes back into the args, and the leading `:` marks the prompt.
function invocation_text(invocation: BoundInvocation, registry: Registry, sources: EnumSources): string {
  const command = registry.get(invocation.id);
  if (!command) return invocation.id;
  const { prompt } = invocation;
  const args = prompt?.prefill === undefined ? (invocation.args ?? {}) : { ...invocation.args, [prompt.param]: prompt.prefill };
  return `${prompt ? ":" : ""}${print_command(command, args, { sources })}`;
}

// A binding of several steps has no one-line form. The steps show joined by `STEP_JOINER`, and the check refuses a text that holds it.
const STEP_JOINER = " ; ";
const binding_text = (binding: KeyBinding, registry: Registry, sources: EnumSources) => [binding].flat().map((step) => invocation_text(step, registry, sources)).join(STEP_JOINER);

// The keys each child mode takes from its parent (`mode_parents`), spelled as the edits spell them, with the text of the command that runs. A child's own keys and the user's unbinds in the child do not count, so a taken key the user removed still has a row to restore.
export type TakenKeys = Partial<Record<KeymapMode, ReadonlyMap<string, string>>>;

export function taken_keys(compiled: CompiledKeymap, default_keymap: KeymapConfig, registry: Registry, sources: EnumSources): TakenKeys {
  const taken: TakenKeys = {};
  for (const [child, link] of Object.entries(compiled.mode_parents ?? {}) as [KeymapMode, CompiledModeParent][]) {
    const default_blocks = Object.entries(default_keymap[child] ?? {}).flatMap(([keys, binding]) => (binding === null ? [parse_sequence(keys).tokens ?? []] : []));
    const parents = { ...compiled.mode_parents, [child]: { ...link, blocked: default_blocks } };
    const tree = resolve_mode_parents({ ...compiled.modes, [child]: undefined }, parents)[child];
    taken[child] = new Map([...leaves_near(tree, [])].map(([keys, leaf]) => [keys, binding_text(shown_steps(leaf).map((step) => step.invocation), registry, sources)]));
  }
  return taken;
}

export function binding_rows(default_keymap: KeymapConfig, file_keymap: KeymapConfig, edits: KeymapEdits, registry: Registry, sources: EnumSources, taken: TakenKeys = {}): BindingRow[] {
  const rows: BindingRow[] = [];
  // The keys each mode lists with a command. The modes come parents first, so a child reads its parent's set.
  const listed = new Map<string, Set<string>>();
  for (const mode of KEYMAP_TABLES) {
    const defaults = default_keymap[mode] ?? {};
    const files = by_spelling(file_keymap[mode] ?? {});
    const edited = edits[mode] ?? {};
    const parent = default_keymap.mode_parents?.[mode]?.parent;
    // A taken key gets a row only when its parent lists it, and shows the text of the command that runs, as a default of the child.
    const inherited = new Map([...(taken[mode] ?? [])].filter(([keys]) => !Object.hasOwn(defaults, keys) && listed.get(parent ?? "")?.has(keys)));
    for (const keys of new Set([...Object.keys(defaults), ...inherited.keys(), ...Object.keys(files), ...Object.keys(edited)])) {
      const shipped = defaults[keys];
      const default_text = shipped ? binding_text(shipped, registry, sources) : inherited.get(keys);
      const replaced_default = default_text === undefined ? {} : { default_text };
      const edit = edited[keys];
      const file = files[keys];
      if (edit !== undefined && edit !== "") rows.push({ mode, keys, text: edit, origin: "edit", ...replaced_default });
      else if (edit === "" || file === null) {
        // An unbind of nothing leaves nothing to show.
        if (default_text !== undefined || (edit === "" && file)) rows.push({ mode, keys, text: "", origin: "removed", ...replaced_default });
      } else if (file) rows.push({ mode, keys, text: binding_text(file, registry, sources), origin: "file", ...replaced_default });
      else if (default_text !== undefined) rows.push({ mode, keys, text: default_text, origin: "default" });
    }
    listed.set(mode, new Set(rows.filter((row) => row.mode === mode && row.text !== "").map((row) => spelling_of(row.keys))));
  }
  return rows;
}

// The capture key of a leaf that waits for a key press sits one level down, so such a branch counts as the leaf.
function as_leaf(node: TreeNode | undefined): TreeLeaf | undefined {
  if (node?.kind === "leaf") return node;
  const captured = node?.children[ANY_KEY];
  return captured?.kind === "leaf" ? captured : undefined;
}

// The leaves a binding on `tokens` can touch: one on a prefix of it, one on it, and every one it would start.
function leaves_near(root: TreeBranch | undefined, tokens: readonly string[]): Map<string, TreeLeaf> {
  const found = new Map<string, TreeLeaf>();
  let node: TreeNode | undefined = root;
  for (let index = 0; index < tokens.length && node?.kind === "branch"; index += 1) {
    node = node.children[tokens[index]!];
    const leaf = as_leaf(node);
    if (leaf) found.set(tokens.slice(0, index + 1).join(""), leaf);
  }
  const walk = (branch: TreeBranch, path: string) => {
    for (const [token, child] of Object.entries(branch.children)) {
      const leaf = as_leaf(child);
      if (leaf) found.set(path + token, leaf);
      else if (child.kind === "branch") walk(child, path + token);
    }
  };
  if (node?.kind === "branch" && !as_leaf(node)) walk(node, tokens.join(""));
  return found;
}

// `text` undefined drops the edit, so the file or default binding shows again.
function with_key_edit(edits: KeymapEdits, mode: KeymapMode, keys: string, text: string | undefined): KeymapEdits {
  const { [keys]: _replaced, ...others } = edits[mode] ?? {};
  const table = text === undefined ? others : { ...others, [keys]: text };
  const { [mode]: _mode, ...modes } = edits;
  return Object.keys(table).length === 0 ? modes : { ...modes, [mode]: table };
}

// The edits with the binding on `keys` gone: a file or default binding takes an empty text, and a key only an edit binds drops the edit.
function without_binding(edits: KeymapEdits, config: MergedConfig, default_keymap: KeymapConfig, taken: TakenKeys, mode: KeymapMode, keys: string): KeymapEdits {
  return with_key_edit(edits, mode, keys, has_underlying(config, default_keymap, taken, mode, keys) ? "" : undefined);
}

// Whether a file, default or taken binding sits under an edit of `keys`, so unbinding it takes an empty text.
function has_underlying(config: MergedConfig, default_keymap: KeymapConfig, taken: TakenKeys, mode: KeymapMode, keys: string): boolean {
  const file_bindings = by_spelling(config.keymap[mode] ?? {});
  const underlying = Object.hasOwn(file_bindings, keys) ? file_bindings[keys] : default_keymap[mode]?.[keys];
  return Boolean(underlying) || (!Object.hasOwn(file_bindings, keys) && taken[mode]?.has(keys) === true);
}

const is_mode = (mode: unknown): mode is KeymapMode => (KEYMAP_TABLES as readonly unknown[]).includes(mode);

// Diffs a compile with the candidate against one without it, so the answer holds only what this binding adds.
export function check_candidate(state: KeymapState, registry: Registry, request: { mode: unknown; keys: unknown; text: unknown }): { saves: boolean; problems: string[]; warnings: string[]; shadows: { keys: string; text: string }[]; keys?: string } {
  const none = { saves: false, warnings: [], shadows: [] };
  if (!is_mode(request.mode)) return { problems: [`unknown mode ${JSON.stringify(request.mode)}`], ...none };
  if (typeof request.keys !== "string" || typeof request.text !== "string") return { problems: ["the binding needs keys and a command text"], ...none };
  const { mode, text } = request;
  const normalized = normalized_keys(mode, request.keys);
  if ("problem" in normalized) return { problems: [`${mode} "${request.keys}": ${normalized.problem}`], ...none };
  const problems: string[] = [];
  if (text !== "") config_entry_resolver(registry, state.config, problems)(text, `${mode} "${normalized.keys}"`);
  if (text.includes(STEP_JOINER)) problems.push(`${mode} "${normalized.keys}": a binding of several steps is edited in the config files`);
  if (problems.length > 0) return { problems, keys: normalized.keys, ...none };

  const before = state.compile(state.layers);
  const after = state.compile({ ...state.layers, keymap: with_key_edit(state.layers.keymap, mode, normalized.keys, text) });
  const warnings_before = new Set(before.warnings);
  const { tokens } = normalized;
  const near_after = leaves_near(after.compiled.modes[mode], tokens);
  const sources = sources_of(state.config);
  // The shadows count the keys a child mode takes from its parent. Whether the binding lands reads the mode's own keys, since a taken key would stand in for a skipped one.
  const resolved_near_after = leaves_near(with_resolved_modes(after.compiled).modes[mode], tokens);
  const shadows = [...leaves_near(with_resolved_modes(before.compiled).modes[mode], tokens)]
    .filter(([keys, leaf]) => JSON.stringify(resolved_near_after.get(keys)) !== JSON.stringify(leaf))
    .map(([keys, leaf]) => ({ keys, text: binding_text(shown_steps(leaf).map((step) => step.invocation), registry, sources) }));
  const warnings = after.warnings.filter((warning) => !warnings_before.has(warning));
  // An unbind always lands. A binding lands when the compile kept it: a skip leaves its reason in the new warnings.
  let saves = text === "" || near_after.has(normalized.keys);
  if (mode === "browser" && text !== "") {
    // The slots are planned at publish, so a chord past the last free slot would compile and still do nothing.
    const slot_warnings_before = new Set(plan_slots(before.compiled.modes.browser, SLOT_COUNT, state.slot_map).warnings);
    const after_plan = plan_slots(after.compiled.modes.browser, SLOT_COUNT, state.slot_map);
    warnings.push(...after_plan.warnings.filter((warning) => !slot_warnings_before.has(warning)));
    const shortcut = to_firefox_shortcut(normalized.keys).shortcut;
    saves &&= after_plan.assignments.some((assignment) => assignment.shortcut === shortcut);
  }
  return { saves, problems: [], warnings, shadows, keys: normalized.keys };
}

// The edits as the export writes them: only the ones in force, since an import refuses a whole config over one binding the build rejects. `skipped` holds the compile's reason for each one left out.
export function exportable_key_edits(state: KeymapState): { edits: KeymapEdits; skipped: string[] } {
  const compiled = state.compile(state.layers);
  const skipped: string[] = [];
  const edits: KeymapEdits = {};
  for (const [mode, table] of Object.entries(state.layers.keymap) as [KeymapMode, Record<string, string>][]) {
    const kept = Object.entries(table).filter(([keys, text]) => {
      const reason = text === "" ? undefined : skip_reason(mode, keys, compiled);
      if (reason !== undefined) skipped.push(reason);
      return reason === undefined;
    });
    if (kept.length > 0) edits[mode] = Object.fromEntries(kept);
  }
  return { edits, skipped };
}

// The key edits whose text runs `command_id`, as `mode "keys"`. A snippet they bind must not be removed under them.
export function key_edits_running(command_id: string, state: Pick<KeymapState, "config" | "layers">, registry: Registry): string[] {
  const resolve = config_entry_resolver(registry, state.config, []);
  return (Object.entries(state.layers.keymap) as [KeymapMode, Record<string, string>][]).flatMap(([mode, table]) =>
    Object.entries(table)
      .filter(([, text]) => text !== "" && [resolve(text, "") ?? []].flat().some((step) => step.id === command_id))
      .map(([keys]) => `${mode} "${keys}"`),
  );
}

// Why the compile dropped the edit of a binding (not an unbind) on `keys`, or undefined when it is in force. A text that does not read leaves the binding under it, a skip leaves no leaf.
function skip_reason(mode: KeymapMode, keys: string, compiled: CompileOutput): string | undefined {
  const reason = compiled.warnings.find((warning) => warning.startsWith(`keymap edits: ${mode} skipped "${keys}":`) || warning.startsWith(`${mode}: skipped "${keys}":`));
  const has_leaf = leaves_near(compiled.compiled.modes[mode], parse_sequence(keys).tokens ?? []).has(keys);
  return reason ?? (has_leaf ? undefined : `${mode}: skipped "${keys}": the compile skips it`);
}

// An edit or file binding the compile dropped shows why, instead of showing in force. So does a default window key that gave way to what the user set for its chord.
function with_skipped_rows(rows: BindingRow[], compiled: CompileOutput): BindingRow[] {
  return rows.map((row) => {
    if (row.mode === "window" && row.origin === "default" && !compiled.compiled.modes[row.mode]?.children[row.keys]) return { ...row, skipped: "gives way to what you set for this chord" };
    const reason = row.origin === "edit" || row.origin === "file" ? skip_reason(row.mode, row.keys, compiled) : undefined;
    return reason === undefined ? row : { ...row, skipped: reason };
  });
}

// Why a set would not land, or undefined when it lands. A move checks with its old key freed, so a full set of slots has room for the new chord.
function set_refusal(state: KeymapState, deps: KeymapMessageDeps, request: { mode: KeymapMode; keys: string; text: string; old_keys: string | undefined }): { ok: false; message: string; problems: string[] } | undefined {
  const { mode, keys, old_keys } = request;
  const checked = old_keys === undefined ? state : { ...state, layers: { ...state.layers, keymap: without_binding(state.layers.keymap, state.config, shipped_of(deps, state.config), taken_in(state, shipped_of(deps, state.config), deps.registry), mode, old_keys) } };
  const verdict = check_candidate(checked, deps.registry, request);
  if (verdict.saves) return undefined;
  const problems = [...verdict.problems, ...verdict.warnings];
  return { ok: false, message: `${mode} "${keys}" not saved: ${problems[0] ?? "the compile skips it"}`, problems };
}

// The shipped keys in force: the settings can drop some of them.
const shipped_of = (deps: KeymapMessageDeps, config: MergedConfig): KeymapConfig => shipped_keymap_for(deps.default_keymap, config.settings);

const sources_of = (config: MergedConfig): EnumSources => ({ search_engines: Object.keys(config.search_engines) });

const taken_in = (state: KeymapState, default_keymap: KeymapConfig, registry: Registry): TakenKeys => taken_keys(state.compile(state.layers).compiled, default_keymap, registry, sources_of(state.config));

const failure = (error: unknown): { ok: false; message: string } => ({ ok: false, message: error instanceof Error ? error.message : String(error) });

export function create_keymap_messages(deps: KeymapMessageDeps) {
  const rows_of = (config: MergedConfig, edits: KeymapEdits, taken: TakenKeys) => binding_rows(shipped_of(deps, config), config.keymap, edits, deps.registry, sources_of(config), taken);

  async function list(): Promise<ListBindingsAnswer> {
    try {
      const state = await deps.read_keymap_state();
      const compiled = state.compile(state.layers);
      return { ok: true, bindings: with_skipped_rows(rows_of(state.config, state.layers.keymap, taken_keys(compiled.compiled, shipped_of(deps, state.config), deps.registry, sources_of(state.config))), compiled) };
    } catch (error) {
      return failure(error);
    }
  }

  async function check(request: CheckBinding): Promise<CheckBindingAnswer> {
    try {
      let state = await deps.read_keymap_state();
      const from = is_mode(request.mode) && typeof request.move_from === "string" ? normalized_keys(request.mode, request.move_from) : undefined;
      // A move frees the old key first, so a full set of slots has room for the new chord.
      if (from && !("problem" in from) && is_mode(request.mode)) state = { ...state, layers: { ...state.layers, keymap: without_binding(state.layers.keymap, state.config, shipped_of(deps, state.config), taken_in(state, shipped_of(deps, state.config), deps.registry), request.mode, from.keys) } };
      return { ok: true, ...check_candidate(state, deps.registry, request) };
    } catch (error) {
      return failure(error);
    }
  }

  async function change(request: ChangeKeymap): Promise<ChangeKeymapAnswer> {
    const { mode, action } = request;
    if (action !== "set" && action !== "remove" && action !== "reset") return { ok: false, message: `unknown action ${JSON.stringify(action)}` };
    if (!is_mode(mode)) return { ok: false, message: `unknown mode ${JSON.stringify(mode)}` };
    if (typeof request.keys !== "string") return { ok: false, message: "the edit names no keys" };
    const normalized = normalized_keys(mode, request.keys);
    if ("problem" in normalized) return { ok: false, message: `${mode} "${request.keys}": ${normalized.problem}` };
    const { keys } = normalized;
    // A move: the set also frees the key the row had, in the same change.
    let old_keys: string | undefined;
    if (action === "set" && typeof request.move_from === "string") {
      const from = normalized_keys(mode, request.move_from);
      if ("problem" in from) return { ok: false, message: `${mode} "${request.move_from}": ${from.problem}` };
      if (from.keys !== keys) old_keys = from.keys;
    }
    try {
      if (action === "set") {
        if (typeof request.text !== "string" || request.text.trim() === "") return { ok: false, message: "the edit names no command" };
        // A fast path only: another tab can take the last free slot before the change runs, so the change checks again in its own turn.
        const early = set_refusal(await deps.read_keymap_state(), deps, { mode, keys, text: request.text, old_keys });
        if (early) return early;
      }
      let row: BindingRow | undefined;
      let changed = false;
      let already_unbound = false;
      let refused: ReturnType<typeof set_refusal>;
      await deps.change_layers("keymap", (current, state) => {
        const { config } = state;
        // A key only an edit binds is unbound by dropping the edit. Unbinding a file or default binding takes an empty text.
        const taken = taken_in(state, shipped_of(deps, state.config), deps.registry);
        const underlying = has_underlying(config, shipped_of(deps, config), taken, mode, keys);
        already_unbound = action === "remove" && underlying && current[mode]?.[keys] === "";
        const text = action === "set" ? request.text : action === "remove" && underlying ? "" : undefined;
        if (old_keys !== undefined && typeof request.move_from_text === "string") {
          const shown = rows_of(config, current, taken).find((candidate) => candidate.mode === mode && candidate.keys === old_keys)?.text ?? "";
          if (shown !== request.move_from_text) throw new Error(`${old_keys} ${STALE_MOVE_REFUSAL}`);
        }
        if (action === "set" && text !== undefined) {
          refused = set_refusal(state, deps, { mode, keys, text, old_keys });
          if (refused) return undefined;
        }
        const set = with_key_edit(current, mode, keys, text);
        const next = old_keys === undefined ? set : without_binding(set, config, shipped_of(deps, config), taken, mode, old_keys);
        row = rows_of(config, next, taken).find((candidate) => candidate.mode === mode && candidate.keys === keys);
        changed = JSON.stringify(next) !== JSON.stringify(current);
        return changed ? next : undefined;
      });
      if (refused) return refused;
      // A key only a generator binds (`search_keys` and the like), or bound nowhere, has nothing here to change.
      if (!changed) return { ok: false, message: `Nothing to change: ${{ set: "it already runs that text", remove: already_unbound ? "it is already unbound" : "no file or default binding to remove", reset: "no edit to reset" }[action]} on ${mode} "${keys}".` };
      const where = mode_in_sentence(mode);
      const done = { set: old_keys === undefined ? `Bound ${keys} in ${where}` : `Moved ${old_keys} to ${keys} in ${where}`, remove: `Unbound ${keys} in ${where}`, reset: `Reset ${keys} in ${where}` }[action];
      return { ok: true, ...(row && { row }), message: done };
    } catch (error) {
      return failure(error);
    }
  }

  return { list, check, change };
}
