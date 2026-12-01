// The background end of macro recording on a locked page for the keys the browser module runs itself: the `macro.step` push for a normal key and the `macro.mode_step` push for a key of the module's own mode (see docs/design/browser_module.md, "Keys on locked pages", the recording points).
// The push is foreign input from chrome code. It names keys, a count and a tab, and the steps come from the stored keymap, never from the message, so chrome cannot record a command the user has not bound to those keys.

import type { AddressTree, MacroMode, ModuleArgs, ModuleHello } from "../shared/browser_module_protocol.ts";
import { MAX_COUNT, module_takes_window_keys } from "../shared/browser_module_protocol.ts";
import type { BoundInvocation } from "../shared/invocation.ts";
import type { CompiledKeymap } from "../shared/prefix_tree.ts";
import { counted_steps, is_row_of, keymap_for_page, mode_leaf_at, native_leaf_of } from "../shared/browser_module_scope.ts";
import type { CheckCommandArgs } from "../shared/browser_module_scope.ts";
import { keymap_while_recording } from "../shared/macro_stop_key.ts";
import { keep_chain } from "../shared/swallow.ts";
import { macro_mode_rows } from "./browser_module_macro_modes.ts";
import { window_leaf_of } from "./window_keys.ts";

// How long a step or a run waits on the ones that came before it. A run that hangs (a page that never answers `yy`) then lets the later step record out of order, not never.
export const TURN_WAIT_MS = 5000;

// The order of the module's runs and native steps as they arrived. A forwarded key records when its router run ends and a native key at once, so `gt` then `J` would record as J, gt.
// A step waits for the runs and steps that arrived before it, and a run for the steps before it, so `J` then `q` records J before the stop. A run waits on no run directly, but on one through a step between them, so while a macro records a hung run holds the later keys for the wait. The module's handlers start in arrival order, so a turn begins in that order too.
export function create_module_turns(wait_ms = TURN_WAIT_MS) {
  const runs = new Set<Promise<void>>();
  const steps = new Set<Promise<void>>();
  const settled_or_late = async (pending: readonly Promise<void>[]): Promise<void> => {
    if (pending.length === 0) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([Promise.all(pending), new Promise<void>((resolve) => (timer = setTimeout(resolve, wait_ms)))]);
    } finally {
      clearTimeout(timer);
    }
  };
  const track = <T>(into: Set<Promise<void>>, before: readonly Promise<void>[], work: () => Promise<T>): Promise<T> => {
    const turn = settled_or_late(before).then(work);
    const settled = keep_chain(turn);
    into.add(settled);
    void settled.then(() => into.delete(settled));
    return turn;
  };
  return {
    runs: <T>(handler: (args: ModuleArgs) => Promise<T>) => (args: ModuleArgs): Promise<T> => track(runs, [...steps], () => handler(args)),
    steps: <T>(handler: (args: ModuleArgs) => Promise<T>) => (args: ModuleArgs): Promise<T> => track(steps, [...runs, ...steps], () => handler(args)),
  };
}

export type MacroStepDeps = {
  read_keymap: () => Promise<CompiledKeymap | undefined>;
  read_hello: () => Promise<ModuleHello | undefined>;
  check_args: CheckCommandArgs;
  // The tab's address and privacy, read by the extension, or undefined for a tab that is gone.
  read_tab: (tab_id: number) => Promise<{ url: string | undefined; incognito: boolean } | undefined>;
  // Whether a macro records for that privacy.
  recording_in: (is_private: boolean) => Promise<boolean>;
  published_address_trees: () => Promise<readonly AddressTree[]>;
  record: (steps: Promise<readonly BoundInvocation[] | undefined>, tab: { url: string | undefined; incognito: boolean }) => Promise<void>;
  now: () => number;
};

// The module sends at most 20 a second itself. The extension does not count on that: each step costs a tab read and a write of the whole recording.
const MAX_STEPS = 20;
const WINDOW_MS = 1000;

// The handlers of the `macro.step` and `macro.mode_step` kinds, which share one rate window. They drop what they cannot match in silence: a push has no reply, and the key already ran.
export function create_macro_steps(deps: MacroStepDeps) {
  let window_start = Number.NEGATIVE_INFINITY;
  let in_window = 0;
  const over_rate = (): boolean => {
    const now = deps.now();
    if (now - window_start >= WINDOW_MS) [window_start, in_window] = [now, 0];
    return ++in_window > MAX_STEPS;
  };
  const recording_tab = async (tab_id: number) => {
    const tab = await deps.read_tab(tab_id);
    return tab && (await deps.recording_in(tab.incognito)) ? tab : undefined;
  };
  const step = async (args: ModuleArgs): Promise<void> => {
    if (over_rate()) return;
    // The kind row checked the shapes: `keys` is text, `count` and `tab_id` whole numbers.
    const { keys, count, tab_id } = args as { keys: string; count: number; tab_id: number };
    const tab = await recording_tab(tab_id);
    if (!tab) return;
    const stored = await deps.read_keymap();
    // A window key comes before every other table in the module too, and only a module that takes them means one.
    const window_leaf = count === 0 && module_takes_window_keys(await deps.read_hello()) ? window_leaf_of(stored, keys, deps.check_args) : undefined;
    if (window_leaf) return deps.record(Promise.resolve(counted_steps(window_leaf.steps, undefined)), tab);
    const keymap = keymap_for_page(stored, tab, await deps.published_address_trees(), true);
    const native = native_leaf_of(keymap, keys, count, deps.check_args);
    if (native) await deps.record(Promise.resolve(counted_steps(native.leaf.steps, native.count)), tab);
  };
  // The kind row checked `mode` against MACRO_MODES. The keys must be a record row of that mode (a find row with its character), built from the keymap the state holds while a macro records, so a module records no leaf it never runs and needs no token check of its own.
  // A parent's key that the mode takes carries a leave step, which says how it runs there, not what it does, so it records as the module ran it.
  const mode_step = async (args: ModuleArgs): Promise<void> => {
    if (over_rate()) return;
    const { mode, keys, count, tab_id } = args as { mode: MacroMode; keys: string; count: number; tab_id: number };
    if (count < 0 || count > MAX_COUNT) return;
    const tab = await recording_tab(tab_id);
    if (!tab) return;
    const keymap = keymap_while_recording(await deps.read_keymap(), true);
    const typed = keys.split(" ");
    if (!macro_mode_rows(keymap, deps.check_args, undefined, await deps.read_hello())[mode]?.record.some((row) => is_row_of(row, typed))) return;
    const leaf = mode_leaf_at(keymap, mode, typed);
    if (leaf) await deps.record(Promise.resolve(counted_steps(leaf.steps.filter((each) => !each.leave), count === 0 ? undefined : count)), tab);
  };
  return { step, mode_step };
}
