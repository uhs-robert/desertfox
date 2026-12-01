// The keymap's `window` table: which of its rows stand, and the rows of the browser module's `window_keys`. The module takes a chord of the table ahead of every other key, so a row that does not fit, or that stands over a key the user bound, goes here at the compile and is never sent.

import type { PaneFocusDirection, WindowKeyRow } from "../shared/browser_module_protocol.ts";
import { MAX_WINDOW_KEYS, PANE_FOCUS_DIRECTIONS, window_keys_of } from "../shared/browser_module_protocol.ts";
import type { CheckCommandArgs } from "../shared/browser_module_scope.ts";
import type { KeymapConfig, ModeBindings } from "../shared/keymap.ts";
import { parse_sequence } from "../shared/keys/notation.ts";
import { is_window_chord } from "../shared/keys/window_chord.ts";
import { current_keymap } from "../shared/prefix_tree.ts";
import type { CompiledKeymap, SiteBind, TreeLeaf, TreeNode } from "../shared/prefix_tree.ts";
import { WINDOW_COMMAND_ID } from "../shared/window_table.ts";

const is_direction = (value: unknown): value is PaneFocusDirection => (PANE_FOCUS_DIRECTIONS as readonly unknown[]).includes(value);

// A leaf of one plain step that moves the pane focus, which is all the module runs on a window key.
function direction_of(node: TreeNode | undefined, check_args: CheckCommandArgs): PaneFocusDirection | undefined {
  if (node?.kind !== "leaf" || node.steps.length !== 1 || node.when_focus !== undefined || node.when_present !== undefined || node.otherwise !== undefined || node.otherwise_page !== undefined) return undefined;
  const { invocation, capture, register } = node.steps[0]!;
  if (invocation.id !== WINDOW_COMMAND_ID || invocation.prompt !== undefined || capture !== undefined || register !== undefined) return undefined;
  const direction = check_args(invocation.id, invocation.args)?.["direction"];
  return is_direction(direction) ? direction : undefined;
}

type CountsMode = (mode: string) => boolean;

// The first keys the user bound in the tables that count. A binding counts only when the compile kept it, so a user key it refused never takes a default away.
function table_first_keys(compiled: CompiledKeymap, user_keymap: KeymapConfig, counts: CountsMode): Set<string> {
  const keys = new Set<string>();
  for (const [mode, root] of Object.entries(compiled.modes)) {
    if (!counts(mode)) continue;
    const own = (user_keymap as Record<string, Record<string, unknown> | undefined>)[mode] ?? {};
    for (const [sequence, binding] of Object.entries(own)) {
      const tokens = binding === null ? undefined : parse_sequence(sequence).tokens;
      if (tokens && tokens.reduce<TreeNode | undefined>((node, token) => (node?.kind === "branch" ? node.children[token] : undefined), root)) keys.add(tokens[0]!);
    }
  }
  return keys;
}

// The first keys the user's site rows bind.
function site_first_keys(compiled: CompiledKeymap, counts: CountsMode): Set<string> {
  const keys = new Set<string>();
  const add_binds = (mode: string, binds: Readonly<Record<string, SiteBind>> | undefined): void => {
    if (!counts(mode)) return;
    for (const { tokens } of Object.values(binds ?? {})) if (tokens[0] !== undefined) keys.add(tokens[0]);
  };
  for (const rule of user_rules(compiled)) {
    add_binds("normal", rule.bind);
    Object.entries(rule.keymap ?? {}).forEach(([mode, binds]) => add_binds(mode, binds));
    Object.values(rule.modes ?? {}).forEach((mode) => add_binds("normal", mode.bind));
  }
  return keys;
}

const user_rules = (compiled: CompiledKeymap) => (compiled.site_rules ?? []).filter((rule) => rule.origin === "user");

// The chords the user gave away: the keys a site row passes to its page, and an unbind in the `browser` table, where the window keys' chords had their commands before.
function given_away(compiled: CompiledKeymap, user_keymap: KeymapConfig): string[] {
  const passed = user_rules(compiled).flatMap(({ keys }) => (keys && "pass" in keys ? keys.pass.flatMap((tokens) => tokens.slice(0, 1)) : []));
  const unbound = Object.entries(user_keymap.browser ?? {}).flatMap(([sequence, binding]) => (binding === null ? (parse_sequence(sequence).tokens ?? []) : []));
  return [...passed, ...unbound];
}

const own_tokens = (table: ModeBindings | undefined): Set<string> => new Set(Object.entries(table ?? {}).flatMap(([sequence, binding]) => (binding === null ? [] : (parse_sequence(sequence).tokens?.join("") ?? []))));

// Drops, in place, the rows the module does not run, with a warning, and the default rows on a chord the user bound in another table or gave away, without one: that is the user's choice. The user's own window row stands over every other table.
export function settle_window_table(compiled: CompiledKeymap, user_keymap: KeymapConfig, check_args: CheckCommandArgs, warnings: string[]): void {
  const root = compiled.modes.window;
  if (!root) return;
  const own_keys = own_tokens(user_keymap.window);
  const is_other: CountsMode = (mode) => mode !== "window";
  const taken = new Set([...table_first_keys(compiled, user_keymap, is_other), ...site_first_keys(compiled, is_other), ...given_away(compiled, user_keymap)]);
  let kept = 0;
  for (const [token, node] of Object.entries(root.children)) {
    const reason = node.kind === "branch" ? "a window key is one chord, not a sequence" : !is_window_chord(token) ? "a window key is one chord with Ctrl or Alt" : direction_of(node, check_args) === undefined ? `a window key runs only ${WINDOW_COMMAND_ID}` : undefined;
    const full = reason === undefined && kept === MAX_WINDOW_KEYS ? `the browser module takes at most ${MAX_WINDOW_KEYS} window keys` : undefined;
    if (reason ?? full) warnings.push(`window: skipped "${token}": ${reason ?? full}`);
    if ((reason ?? full) !== undefined || (!own_keys.has(token) && taken.has(token))) delete root.children[token];
    else kept += 1;
  }
  if (Object.keys(root.children).length === 0) delete compiled.modes.window;
}

// The table as the module gets it. Each row is checked again here, since the stored keymap can come from an older version.
export function window_rows_of(keymap: CompiledKeymap | undefined, check_args: CheckCommandArgs): WindowKeyRow[] {
  const rows = Object.entries(current_keymap(keymap)?.modes.window?.children ?? {}).flatMap(([key, node]): WindowKeyRow[] => {
    const direction = is_window_chord(key) ? direction_of(node, check_args) : undefined;
    return direction ? [{ key, op: "pane.focus_toward", direction }] : [];
  });
  return window_keys_of(rows.slice(0, MAX_WINDOW_KEYS)) ?? [];
}

// The leaf of one window key the module may take, for a macro that records it.
export function window_leaf_of(keymap: CompiledKeymap | undefined, key: string, check_args: CheckCommandArgs): TreeLeaf | undefined {
  if (!window_rows_of(keymap, check_args).some((row) => row.key === key)) return undefined;
  const node = current_keymap(keymap)?.modes.window?.children[key];
  return node?.kind === "leaf" ? node : undefined;
}
