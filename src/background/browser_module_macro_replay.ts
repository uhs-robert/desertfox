// The browser module's end of a macro replay on a locked page: a step that runs in the page code (a scroll, a mark, a page key) goes to the module as `macro.replay_step` (see docs/design/browser_module.md, "Keys on locked pages", the recording points).
// The request names keys, never a command: the extension finds a key path of its own keymap for the page whose native leaf runs the step, and the module runs only a native leaf of its own tree at those keys.

import type { AddressTree, ModuleArgs, ModuleHello } from "../shared/browser_module_protocol.ts";
import { has_hello_feature, MAX_SEQUENCE_KEYS } from "../shared/browser_module_protocol.ts";
import { keymap_for_page, native_allowed_by, native_leaf, without_list_guard } from "../shared/browser_module_scope.ts";
import type { CheckCommandArgs, NativeAllowed } from "../shared/browser_module_scope.ts";
import type { CommandDef } from "../shared/command.ts";
import type { BoundInvocation } from "../shared/invocation.ts";
import type { Refusal, RunResponse } from "../shared/messages/content.ts";
import { ANY_KEY, current_keymap } from "../shared/prefix_tree.ts";
import type { CompiledKeymap, TreeBranch, TreeNode } from "../shared/prefix_tree.ts";
import { best_effort, refused_as } from "../shared/swallow.ts";
import { MODULE_ANSWER_MS, NEEDS_MODULE } from "./browser_module_call.ts";
import type { CallResult } from "./browser_module_call.ts";
import type { StepPlace } from "./macro_replay.ts";

export const REPLAY_STEP_KIND = "macro.replay_step";
const STOPPED: unique symbol = Symbol("stopped");
// Past the module's worst case for one step: a mark or jump key waits twice on the frame script (`REPLY_MS`, 3 s, in browser_module/desertfox-page-keys.js) and once on the extension's `page_position` answer.
export const REPLAY_STEP_ANSWER_MS = 2 * 3000 + 2 * MODULE_ANSWER_MS;

// Keys sort, so two arg sets that differ only in order or in a default the validator fills compare equal.
const args_text = (args: Record<string, unknown> | undefined): string | undefined => args && JSON.stringify(Object.entries(args).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));

// The shortest key path of the normal tree whose leaf the module runs itself and whose one step is `step`, its count aside. A capture leaf (`m` then a letter) takes the step's typed key as its last token, unless a binding of its own sits at that key. Undefined when no key of the page runs the step natively.
export function native_keys_of(keymap: CompiledKeymap | undefined, step: BoundInvocation, check_args: CheckCommandArgs, allowed: NativeAllowed): string[] | undefined {
  const root = current_keymap(keymap)?.modes.normal;
  const wanted = check_args(step.id, step.args);
  if (!root || !wanted) return undefined;
  const wanted_text = args_text(wanted);
  let level: { node: TreeNode; path: string[]; parent?: TreeBranch }[] = [{ node: root, path: [] }];
  for (let depth = 0; depth <= MAX_SEQUENCE_KEYS && level.length > 0; depth++) {
    const next: typeof level = [];
    for (const { node, path, parent } of level) {
      if (node.kind === "branch") {
        if (depth < MAX_SEQUENCE_KEYS) for (const [token, child] of Object.entries(node.children)) next.push({ node: child, path: [...path, token], parent: node });
        continue;
      }
      const leaf = without_list_guard(node);
      const first = leaf.steps[0];
      if (first?.invocation.id !== step.id || native_leaf(leaf, check_args, allowed) === undefined) continue;
      const { capture } = first;
      const typed = capture === undefined ? undefined : step.args?.[capture];
      if (capture === undefined) {
        if (args_text(check_args(step.id, first.invocation.args)) === wanted_text) return path;
        // The module's matcher takes a binding of its own over the capture key, so `m t` runs `mt` where one is bound.
      } else if (typeof typed === "string" && path.at(-1) === ANY_KEY && !Object.hasOwn(parent?.children ?? {}, typed) && args_text(check_args(step.id, { ...first.invocation.args, [capture]: typed })) === wanted_text) {
        return [...path.slice(0, -1), typed];
      }
    }
    level = next;
  }
  return undefined;
}

export type ModuleReplayDeps = {
  read_hello: () => Promise<ModuleHello | undefined>;
  get_command: (id: string) => Pick<CommandDef, "runs_in"> | undefined;
  is_disabled: () => Promise<boolean>;
  // The tab's top frame has page code. A web frame inside a locked page (about:preferences loads some as it scrolls) runs content.js too, but the step runs in the top frame.
  has_content_script: (tab_id: number) => Promise<boolean>;
  // The tab's address and privacy, read by the extension, or undefined for a tab that is gone.
  read_tab: (tab_id: number) => Promise<{ url: string | undefined; incognito: boolean } | undefined>;
  read_keymap: () => Promise<CompiledKeymap | undefined>;
  published_address_trees: () => Promise<readonly AddressTree[]>;
  check_args: CheckCommandArgs;
  call: (kind: string, args: ModuleArgs, answer_ms: number) => Promise<CallResult>;
  show_refusal: (tab_id: number, refusal: Refusal) => Promise<unknown>;
};

// Runs one replay step through the module, or answers undefined to leave it to the router: a background step, a tab with page code, a module without `macro_replay`, or a step no native key of the page runs. The router then refuses those with "needs a page DesertFox runs on".
// A refusal shows here, as the router shows its own. The module answers a mark or jump step once it moved the page, so the next step never overtakes it. A call that got no answer is not run again some other way, because the module may have run it.
export function create_module_replay_step(deps: ModuleReplayDeps) {
  // `lost_reply` is the replay's own question for a step whose answer was lost: true when the tab navigated, which makes the step done, as on the router path.
  return async (step: BoundInvocation, place: StepPlace, lost_reply?: () => Promise<boolean>): Promise<RunResponse | undefined> => {
    const { tab_id } = place;
    const command = deps.get_command(step.id);
    if (tab_id === undefined || command?.runs_in !== "content") return undefined;
    const hello = await deps.read_hello();
    if (!has_hello_feature(hello, "macro_replay") || (await deps.is_disabled()) || (await deps.has_content_script(tab_id))) return undefined;
    const tab = await deps.read_tab(tab_id);
    if (!tab) return undefined;
    const keymap = keymap_for_page(await deps.read_keymap(), tab, await deps.published_address_trees());
    const keys = native_keys_of(keymap, step, deps.check_args, native_allowed_by(hello));
    if (!keys) return undefined;
    // Escape during the reads above sends nothing.
    if (place.is_stopped?.()) return { ok: true, cancelled: true };
    // Escape ends the replay without the answer, which can take REPLAY_STEP_ANSWER_MS. The step is never sent again, and an answer that comes later finds no replay.
    const ran = await Promise.race([deps.call(REPLAY_STEP_KIND, { tab_id, keys: keys.join(" "), count: step.count ?? 0 }, REPLAY_STEP_ANSWER_MS), ...(place.stopped ? [place.stopped.then((): typeof STOPPED => STOPPED)] : [])]);
    if (ran === STOPPED) return { ok: true, cancelled: true };
    if (ran.ok || (ran.unanswered === true && (await refused_as(lost_reply?.() ?? Promise.resolve(false), false)))) return { ok: true };
    if (ran.error === NEEDS_MODULE && ran.unanswered !== true) return undefined;
    // The module's text as it is, as the router shows a step's own refusal ("No mark a").
    const refusal = { id: step.id, message: ran.unanswered === true ? `Macro stopped at step ${place.step_number}: the browser module did not answer` : ran.error };
    await best_effort(deps.show_refusal(tab_id, refusal));
    return { ok: false, refusal };
  };
}
