// Turns the default keymap plus the loaded config into the compiled tree.
// Each binding's args go through the one validator here, so a bad entry is
// skipped with a warning and the content script never sees it.

import { MODES } from "../shared/command.ts";
import type { CommandDef, Mode } from "../shared/command.ts";
import type { MergedConfig, Settings } from "../shared/config.ts";
import type { BindingTable } from "../shared/settings_table.ts";
import type { Keymap, KeymapConfig, KeymapMode, ModeBindings } from "../shared/keymap.ts";
import { spelling_of } from "./edit_layers.ts";
import type { KeymapEdits } from "./edit_layers.ts";
import { capture_branch, LIVE_KEY } from "../shared/prefix_tree.ts";
import type { CompiledKeymap, LeafStep, SiteBind, SiteRule, SiteRuleSource, TreeBranch, TreeLeaf, TreeNode } from "../shared/prefix_tree.ts";
import type { BoundInvocation, Prompt } from "../shared/invocation.ts";
import { captured_key_param, find_param, is_context_source, without_param } from "../shared/registry/params.ts";
import { check_args } from "../shared/registry/check_args.ts";
import type { EnumSources } from "../shared/registry/check_args.ts";
import { DEFAULT_LIGHT_INTENSITY, DEFAULT_THEME, DEFAULT_SETTINGS } from "../shared/config.ts";
import { DESKTOP_THEME, LIGHT_INTENSITIES } from "../shared/theme/roles.ts";
import { load_theme, local_theme_problem } from "../shared/theme/load.ts";
import type { StoredTheme } from "../shared/theme/apply.ts";
import { parse_font_family } from "../shared/theme/font_family.ts";
import type { Registry } from "../shared/registry/index.ts";
import { make_entry_resolver, site_bind_resolver } from "../shared/config_build/resolve_binding.ts";
import { compile_keymap, devtools_key_problem, keeps_empty_root } from "../shared/keys/compiler.ts";
import { resolve_which_key_border } from "../shared/ui_style_borders.ts";
import { COUNT_MODES } from "../shared/keys/matcher.ts";
import { default_rows_left_on } from "./default_site_rows.ts";
import type { DefaultSiteRow } from "./default_site_rows.ts";
import { shipped_keymap_for } from "./ctrl_find.ts";
import { without_hover } from "./item_hover.ts";
import { item_select_keys } from "./item_select.ts";
import { with_item_landings } from "./item_landings.ts";
import { default_layer_of, merge_keymaps } from "./keymap_merge.ts";
import { settle_window_table } from "./window_keys.ts";

export type CompileInput = {
  config: MergedConfig;
  default_keymap: KeymapConfig;
  // The site rows that ship with DesertFox, after the user's rows. Absent means none.
  default_site_rows?: readonly DefaultSiteRow[];
  get_command: (command_id: string) => Pick<CommandDef, "id" | "label" | "params" | "runs_in" | "count" | "modes" | "bundle" | "jumps"> | undefined;
  enum_sources: EnumSources;
  // Parses the text of a site bind or a key edit that a browser edit set, since only a config file goes through the build. Absent means such a bind is skipped with a warning, and the key edits are left out.
  registry?: Registry;
  // The key edits of the settings page. They win over keymap.toml and the defaults.
  keymap_edits?: KeymapEdits;
  // The theme the desktop last pushed. `theme = "desktop"` shows it, or the default while none was pushed.
  desktop_theme?: string | undefined;
};

// The font settings as the `font` field of the stored theme, with only the ones that are set. A value the parser refuses was warned about when the settings were checked, so it reads as unset here.
function stored_font(settings: MergedConfig["settings"]): Pick<StoredTheme, "font"> {
  const family = parse_font_family(settings.font_family);
  const mono = parse_font_family(settings.font_family_mono);
  // The settings check holds the scale to 50-300 before it is stored.
  const percent = settings.font_scale;
  const font = {
    ...(family && { "--desertfox-font-family": family }),
    ...(mono && { "--desertfox-font-family-mono": mono }),
    ...(percent && percent !== 100 && { "--desertfox-font-scale": String(percent / 100) }),
  };
  return Object.keys(font).length > 0 ? { font } : {};
}

export type CompileOutput = { compiled: CompiledKeymap; theme: StoredTheme; warnings: string[] };

// Resolves binding text as the config build does, with the config's command aliases and engine names. Each problem goes to `problems`.
export function config_entry_resolver(registry: Registry, config: Pick<MergedConfig, "search_engines" | "command_aliases">, problems: string[]) {
  const { search_engines, command_aliases } = config;
  const aliased: Registry = { ...registry, find: (word) => registry.find(word) ?? (Object.hasOwn(command_aliases, word) && !/\s/.test(word) ? registry.get(command_aliases[word]!) : undefined) };
  return make_entry_resolver(aliased, { search_engines: Object.keys(search_engines) }, problems);
}

// A browser edit saves a bind as typed, so its text resolves here with the parser of the config build. A bad step is a warning and drops that bind.
function with_resolved_binds(rows: Settings["site_rules"], input: CompileInput, warnings: string[]): Settings["site_rules"] {
  if (input.registry === undefined) return rows;
  const resolve_entry = site_bind_resolver(config_entry_resolver(input.registry, input.config, warnings));
  const resolve_table = (table: BindingTable, scope: string, site: string): never => {
    const resolved: Record<string, unknown> = {};
    for (const [sequence, entry] of Object.entries(table)) {
      const step = resolve_entry(entry, `site_rules: ${scope}skipped bind "${sequence}" of "${site}"`);
      if (step !== undefined) resolved[sequence] = step;
    }
    return resolved as never;
  };
  return rows.map((row) => {
    if (row.bind === undefined && row.keymap === undefined && row.modes === undefined) return row;
    const keymap = row.keymap && Object.fromEntries(Object.entries(row.keymap).map(([mode, table]) => [mode, resolve_table(table, `keymap "${mode}" `, row.site)]));
    const modes = row.modes && Object.fromEntries(Object.entries(row.modes).map(([name, mode]) => [name, { ...mode, bind: resolve_table(mode.bind, `mode "${name}" `, row.site) }]));
    return { ...row, ...(row.bind && { bind: resolve_table(row.bind, "", row.site) }), ...(keymap && { keymap }), ...(modes && { modes }) };
  });
}

// The keymap of the files with the key edits on top. A text that does not resolve is a warning and drops that edit, so the file or default binding stays.
function with_keymap_edits(input: CompileInput, warnings: string[]): KeymapConfig {
  const edits = Object.entries(input.keymap_edits ?? {});
  if (edits.length === 0) return input.config.keymap;
  if (input.registry === undefined) {
    warnings.push("keymap edits: skipped, no command list to read them with");
    return input.config.keymap;
  }
  const resolve_entry = config_entry_resolver(input.registry, input.config, warnings);
  const file_keymap: KeymapConfig = { ...input.config.keymap };
  const resolved: Keymap = {};
  for (const [mode, table] of edits) {
    // No prototype, so a `__proto__` sequence is a key and not the inherited setter. The merge spreads it, which copies it as a key.
    const bindings: ModeBindings = Object.create(null);
    for (const [sequence, text] of Object.entries(table ?? {})) {
      // keymap.d writes "" to unbind, and the merge reads null as that.
      const binding = text === "" ? null : resolve_entry(text, `keymap edits: ${mode} skipped "${sequence}"`);
      if (binding !== undefined) bindings[sequence] = binding;
    }
    // The edits are stored under one spelling, and the merge goes by the written key. So a file key spelled another way (`<C-D>` for `<C-d>`) goes, or the compile would keep it over the edit.
    const file_bindings = Object.entries(file_keymap[mode as KeymapMode] ?? {}).filter(([sequence]) => !Object.hasOwn(bindings, spelling_of(sequence)));
    file_keymap[mode as KeymapMode] = Object.fromEntries(file_bindings);
    resolved[mode as KeymapMode] = bindings;
  }
  return merge_keymaps(file_keymap, resolved);
}

export function compile_config(input: CompileInput): CompileOutput {
  const resolve_warnings: string[] = [];
  const user_keymap = with_keymap_edits(input, resolve_warnings);
  const hover = input.config.settings.item_hover ?? DEFAULT_SETTINGS.item_hover;
  // The shipped item keys ask for the hover like the shipped rows do, and lose the arg together with them.
  const shipped_keymap = shipped_keymap_for(input.default_keymap, input.config.settings);
  const default_keymap = hover || !shipped_keymap.item ? shipped_keymap : { ...shipped_keymap, item: without_hover(shipped_keymap.item) };
  const keymap = merge_keymaps(default_keymap, user_keymap);
  const user_rows = with_resolved_binds(input.config.settings.site_rules ?? DEFAULT_SETTINGS.site_rules, input, resolve_warnings).map(with_item_landings);
  // The shipped rows rank after the user's, so a user row decides each column first.
  const default_rows = default_rows_left_on(input.default_site_rows ?? [], input.config.settings.default_site_rows_off ?? DEFAULT_SETTINGS.default_site_rows_off).map((entry) => ({ ...entry, row: with_item_landings(hover ? entry.row : without_hover(entry.row)) }));
  const settings = { ...input.config.settings, item_navigator: input.config.settings.item_navigator ?? DEFAULT_SETTINGS.item_navigator, site_rules: [...user_rows, ...default_rows.map(({ row }) => row)] };
  const row_sources: SiteRuleSource[] = [...user_rows.map((): SiteRuleSource => ({ origin: "user" })), ...default_rows.map(({ name }): SiteRuleSource => ({ origin: "default", name }))];
  const { compiled, warnings } = compile_keymap(keymap, settings, (command_id) => {
    const command = input.get_command(command_id);
    return command && { runs_in: command.runs_in, ...(command.bundle && { bundle: command.bundle }), label: command.label, count: command.count ?? "ignore", params: command.params ?? [], step_problem: (invocation, mode) => {
      const verdict = step_verdict(mode, command, invocation, input);
      return "problem" in verdict ? verdict.problem : undefined;
    }, accepts_args: (args, prompt) => {
      // A captured key is filled when the key runs, so the rest of the args are checked without it.
      const captured = captured_key_param(command, args);
      const result = check_args(captured ? without_param(command, captured.name) : command, args, input.enum_sources);
      // The prompted param is filled when the key runs, as in keep_node.
      return result.ok || (prompt !== undefined && result.missing_param === prompt.param);
    } };
  }, { engine_labels: Object.fromEntries(Object.entries(input.config.search_engines).flatMap(([name, engine]) => (typeof engine?.label === "string" ? [[name, engine.label]] : []))) }, default_layer_of(default_keymap, user_keymap), row_sources);

  compiled.which_key_border = resolve_which_key_border(input.config.settings.which_key_border ?? DEFAULT_SETTINGS.which_key_border, input.config.settings.ui_style ?? DEFAULT_SETTINGS.ui_style);
  const set_theme_name = input.config.settings.theme ?? DEFAULT_THEME;
  const requested_name = set_theme_name === DESKTOP_THEME ? (input.desktop_theme ?? DEFAULT_THEME) : set_theme_name;
  let light_intensity = input.config.settings.light_intensity ?? DEFAULT_LIGHT_INTENSITY;
  if (!(LIGHT_INTENSITIES as readonly unknown[]).includes(light_intensity)) {
    warnings.push(`settings: light_intensity ${JSON.stringify(light_intensity)} is not 1 to 5, using ${DEFAULT_LIGHT_INTENSITY}`);
    light_intensity = DEFAULT_LIGHT_INTENSITY;
  }
  const requested_theme = load_theme(String(requested_name), light_intensity, input.config.local_themes);
  if (!requested_theme) {
    const local_theme = input.config.local_themes && Object.hasOwn(input.config.local_themes, String(requested_name)) ? input.config.local_themes[String(requested_name)] : undefined;
    const local_problem = local_theme ? local_theme_problem(local_theme) : undefined;
    warnings.push(`settings: theme "${String(requested_name)}" ${local_problem ? `is a local theme with a problem: ${local_problem}` : "names no theme"}, using ${DEFAULT_THEME}`);
  }
  const theme = requested_theme ?? load_theme(DEFAULT_THEME, light_intensity)!;

  for (const [mode, root] of Object.entries(compiled.modes) as [string, TreeBranch][]) {
    check_branch(root, [], mode, input, warnings);
    if (Object.keys(root.children).length === 0 && !keeps_empty_root(mode)) delete compiled.modes[mode as keyof CompiledKeymap["modes"]];
  }
  for (const [child, link] of Object.entries(compiled.mode_parents ?? {})) {
    // The leave step runs in the child mode, before the parent's key.
    if (link.leave && !keep_node({ kind: "leaf", steps: [link.leave] }, [], child, input, warnings)) delete compiled.mode_parents![child as KeymapMode];
  }
  const check_window_args = (id: string, args: Record<string, unknown> | undefined) => {
    const command = input.get_command(id);
    const checked = command && check_args(command, args, input.enum_sources);
    return checked?.ok ? checked.args : undefined;
  };
  for (const rule of compiled.site_rules ?? []) {
    const { site } = rule;
    check_site_binds(rule.bind, `bind or keymap "normal" `, "normal", site, input, warnings);
    for (const [mode, binds] of Object.entries(rule.keymap ?? {})) check_site_binds(binds, `keymap "${mode}" `, mode, site, input, warnings);
    for (const [name, mode] of Object.entries(rule.modes ?? {})) check_site_binds(mode.bind, `mode "${name}" `, "normal", site, input, warnings);
  }
  // After the site binds, so a bind the checks dropped takes no default away.
  settle_window_table(compiled, user_keymap, check_window_args, warnings);
  warn_unknown_modes(compiled.site_rules ?? [], { normal: compiled.modes.normal, browser: compiled.modes.browser }, warnings);
  fill_parent_runs(compiled, input);
  const selects_with_arrows = compiled.frame_site_globals?.item_select === "arrows" || (compiled.site_rules ?? []).some((rule) => rule.values?.["item_select"] === "arrows");
  const select_keys = selects_with_arrows ? item_select_keys(input.get_command, input.enum_sources) : undefined;
  if (select_keys) compiled.item_select_keys = select_keys;
  return { compiled, theme: { dark: theme.dark, light: theme.light, ...stored_font(input.config.settings) }, warnings: [...resolve_warnings, ...warnings] };
}

// Each parent link's `runs`: of the commands the trees and the site rows use, the ones that run in the mode a taken key runs in. A command with no `modes` runs in normal mode, as `mode_problem` reads it.
function fill_parent_runs(compiled: CompiledKeymap, input: CompileInput): void {
  if (!compiled.mode_parents) return;
  const ids = new Set<string>();
  const add_leaf = (leaf: TreeLeaf): void => {
    for (const step of leaf.steps) ids.add(step.invocation.id);
    if (leaf.otherwise) add_leaf(leaf.otherwise);
  };
  const add_node = (node: TreeNode): void => (node.kind === "leaf" ? add_leaf(node) : Object.values(node.children).forEach(add_node));
  Object.values(compiled.modes).forEach(add_node);
  for (const rule of compiled.site_rules ?? []) {
    for (const { leaf } of [...Object.values(rule.bind ?? {}), ...Object.values(rule.keymap ?? {}).flatMap((binds) => Object.values(binds))]) add_leaf(leaf);
  }
  for (const [child, link] of Object.entries(compiled.mode_parents)) {
    const run_mode = link.leave ? link.parent : child;
    link.runs = [...ids].filter((id) => (input.get_command(id)?.modes ?? ["normal"]).includes(run_mode as Mode)).sort();
  }
}

// Checks the binds of a site row, one of its keymap modes or one of its site modes, and drops the bad ones in place. `mode` is the keymap mode the commands must fit: a site mode lays over normal mode, so its binds run in normal mode.
function check_site_binds(binds: Record<string, SiteBind> | undefined, column_scope: string, mode: string, site: string, input: CompileInput, warnings: string[]): void {
  for (const [key, site_bind] of Object.entries(binds ?? {})) {
    const { tokens, leaf } = site_bind;
    const choices = choices_of(leaf);
    const waits_for_key = choices.some((choice) => choice.steps.some((step) => captured_key_param(input.get_command(step.invocation.id) ?? {}, step.invocation.args)));
    if (waits_for_key) warnings.push(`site_rules: ${column_scope}skipped bind "${tokens.join("")}" of "${site}": a bind cannot wait for a key press`);
    // keep_node words its warnings for a keymap entry, so they are renamed to name the site row.
    const node_warnings: string[] = [];
    const kept = !waits_for_key && choices.every((choice) => keep_node(choice, tokens, mode, input, node_warnings));
    warnings.push(...node_warnings.map((warning) => warning.replace(new RegExp(`^${mode}: skipped "[^"]*"`), `site_rules: ${column_scope}skipped bind "${tokens.join("")}" of "${site}"`)));
    if (waits_for_key || !kept) delete binds![key];
  }
}

// The leaves of a bind: itself, then each further choice of a choice list. The compile runs before the graft, so no replaced leaf sits on the chain yet.
const choices_of = (leaf: TreeLeaf): TreeLeaf[] => (leaf.otherwise ? [leaf, ...choices_of(leaf.otherwise)] : [leaf]);

// A `mode.site` bind that names a mode no site row defines does nothing on any page. Rows merge by mode name across sites, so the check is over every row, and it only warns. The keymap's normal mode is checked too, because a key there can start a mode as well.
function warn_unknown_modes(rules: readonly SiteRule[], trees: Record<string, TreeBranch | undefined>, warnings: string[]): void {
  const defined = new Set(rules.flatMap((rule) => Object.keys(rule.modes ?? {})));
  const check = (owner: string, tokens: readonly string[], leaf: TreeLeaf) => {
    for (const { invocation } of leaf.steps) {
      const name = invocation.id === "mode.site" ? invocation.args?.name : undefined;
      if (typeof name === "string" && name !== "off" && !defined.has(name)) warnings.push(`${owner}: bind "${tokens.join("")}" starts the site mode "${name}", which no site row defines`);
    }
  };
  const walk = (owner: string, node: TreeNode, tokens: readonly string[]) => {
    if (node.kind === "leaf") check(owner, tokens, node);
    else for (const [token, child] of Object.entries(node.children)) walk(owner, child, [...tokens, token]);
  };
  for (const [owner, tree] of Object.entries(trees)) if (tree) walk(owner, tree, []);
  for (const rule of rules) {
    for (const { tokens, leaf } of [...Object.values(rule.bind ?? {}), ...Object.values(rule.keymap ?? {}).flatMap((binds) => Object.values(binds)), ...Object.values(rule.modes ?? {}).flatMap((mode) => Object.values(mode.bind))]) for (const choice of choices_of(leaf)) check("site_rules", tokens, choice);
  }
}

// Checks and prunes in place.
function check_branch(branch: TreeBranch, path: string[], mode: string, input: CompileInput, warnings: string[]): void {
  for (const [token, node] of Object.entries(branch.children)) {
    if (!keep_node(node, [...path, token], mode, input, warnings)) {
      delete branch.children[token];
      continue;
    }
    // The step a guarded default key falls back to is checked like the key itself.
    if (node.kind === "leaf" && node.otherwise && !keep_node(node.otherwise, [...path, token], mode, input, warnings)) delete node.otherwise;
    // A leaf that waits for a key press moves under a branch of its own, so the matcher reaches it through one more key.
    if (node.kind === "leaf" && node.steps.some((step) => step.capture)) branch.children[token] = capture_branch(node, live_repeat_child(node, input));
  }
}

// While a find is live its key repeats it, as `;` for a forward binding and `,` (the reverse) for a backward one, whatever way the find started. It derives from the binding, so a remapped key follows.
function live_repeat_child(captured: TreeLeaf, input: CompileInput): Record<string, TreeLeaf> {
  const find = captured.steps.find((step) => step.capture && step.invocation.id === "caret.find");
  const move = input.get_command("caret.move");
  if (!find || !move) return {};
  const direction = find.invocation.args?.direction === "back" ? "back" : "forward";
  const step: LeafStep = { invocation: { id: "caret.move", args: { unit: "find_repeat", direction, big: false } }, runs_in: move.runs_in, count_rule: move.count ?? "ignore", ...(move.bundle && { bundle: move.bundle }) };
  return { [LIVE_KEY]: { kind: "leaf", label: "Repeat the character find", steps: [step] } };
}

// Only the router reads the offset a jump leaves, so a first press of a content command that moves the view goes to the router.
const moves_view = (command: Pick<CommandDef, "jumps">, args: Record<string, unknown>): boolean => (typeof command.jumps === "function" ? command.jumps(args) : command.jumps === true);

// What keep_node does with one step: refuse it with a problem, or accept it in one of four ways. The keymap compile asks the same question through `step_problem` before it drops a default key for a user key, so a refused key never unbinds one.
type StepVerdict = { problem: string } | { kind: "prompt" } | { kind: "capture"; param: string } | { kind: "count"; args: Record<string, unknown> } | { kind: "plain"; args: Record<string, unknown> };

function step_verdict(mode: string, command: Pick<CommandDef, "id" | "params" | "modes" | "count">, invocation: BoundInvocation, input: CompileInput): StepVerdict {
  const mode_error = mode_problem(mode, command);
  if (mode_error) return { problem: mode_error };
  const prompt_error = prompt_problem(invocation.prompt, command);
  if (prompt_error) return { problem: prompt_error };
  if (invocation.prompt) {
    // The fixed args must be good. Only the prompted param may be left out.
    const fixed = check_args(command, invocation.args, input.enum_sources);
    if (!fixed.ok && fixed.missing_param === undefined) return { problem: fixed.error };
    return { kind: "prompt" };
  }
  const captured = captured_key_param(command, invocation.args);
  if (captured) {
    if (mode === "browser") return { problem: "a Firefox shortcut cannot wait for a key press" };
    const rest = check_args(without_param(command, captured.name), invocation.args, input.enum_sources);
    if (!rest.ok) return { problem: rest.error };
    return { kind: "capture", param: captured.name };
  }
  const result = check_args(command, invocation.args, input.enum_sources);
  if (result.ok) return { kind: "plain", args: result.args };
  if (COUNT_MODES.includes(mode) && result.missing_param !== undefined && typeof command.count === "object" && result.missing_param === command.count.param) {
    // The typed count fills this param when the key runs (`50%`), and a key with no count is refused then. A stand-in count lets every other arg get its check. A Firefox shortcut takes no count, so it gets no such pass.
    const stand_in = check_args(command, { ...invocation.args, [result.missing_param]: 1 }, input.enum_sources);
    return stand_in.ok ? { kind: "count", args: stand_in.args } : { problem: stand_in.error };
  }
  return { problem: result.error };
}

function keep_node(node: TreeNode, path: string[], mode: string, input: CompileInput, warnings: string[]): boolean {
  if (node.kind === "branch") {
    check_branch(node, path, mode, input, warnings);
    return Object.keys(node.children).length > 0;
  }
  const own_key_problem = mode === "devtools" ? devtools_key_problem(path) : undefined;
  if (own_key_problem !== undefined) {
    warnings.push(`devtools: skipped "${path.join("")}": ${own_key_problem}`);
    return false;
  }
  for (const step of node.steps) {
    const command = input.get_command(step.invocation.id);
    if (!command) continue;
    if (find_param(command, "register")?.type === "string") step.register = true;
    const verdict = step_verdict(mode, command, step.invocation, input);
    if ("problem" in verdict) {
      warnings.push(`${mode}: skipped "${path.join("")}": ${verdict.problem}`);
      return false;
    }
    if (verdict.kind === "prompt") {
      // Only the router can open the command line with the typed text, so the step goes to the background.
      step.runs_in = "background";
    } else if (verdict.kind === "capture") {
      // The key press fills the param once the key flow has it. Only the router can check and fill defaults then, so the step goes to the background.
      step.capture = verdict.param;
      step.runs_in = "background";
    } else if (verdict.kind === "count") {
      step.runs_in = "background";
      if (moves_view(command, verdict.args)) step.jump = true;
    } else {
      // Defaults filled in, so a content-side leaf runs without the registry.
      step.invocation = { ...step.invocation, args: verdict.args };
      if (moves_view(command, verdict.args)) step.jump = true;
    }
  }
  if (mode === "browser" && node.steps.every((step) => runs_in_every_mode(input.get_command(step.invocation.id)))) node.any_mode = true;
  return true;
}

const runs_in_every_mode = (command: Pick<CommandDef, "modes"> | undefined): boolean => MODES.every((mode) => command?.modes?.includes(mode));

// Firefox shortcuts fire in the tab's normal mode, so a `browser` binding needs a command that runs there. `window` is no mode either, and its one command names none.
function mode_problem(keymap_mode: string, command: Pick<CommandDef, "id" | "modes">): string | undefined {
  const runtime_mode = keymap_mode === "browser" || keymap_mode === "window" ? "normal" : keymap_mode;
  const allowed = command.modes ?? ["normal"];
  if (allowed.includes(runtime_mode as Mode)) return undefined;
  return `${command.id} runs in ${allowed.join(", ")} mode, not ${runtime_mode}`;
}

function prompt_problem(prompt: Prompt | undefined, command: Pick<CommandDef, "id" | "params">): string | undefined {
  if (!prompt) return undefined;
  if (!find_param(command, prompt.param)) return `prompt names "${prompt.param}", which is not a param of ${command.id}`;
  if (prompt.prefill !== undefined && !is_context_source(prompt.prefill)) return `prompt prefill is not a known context source`;
  return undefined;
}
