// The background end of keys on a locked page: the module's `run` requests, and the address bar that stands in for the command line there (see docs/design/browser_module.md, "Keys on locked pages").
// A run request is foreign input from chrome code. Its keys are matched again against the stored keymap, and only a leaf of the locked-page set runs, in the active tab.

import type { ModuleArgs } from "../shared/browser_module_protocol.ts";
import { counted_steps, keymap_for_page, line_text_of, prompts_or_opens_find, range_run_of, resolve_run } from "../shared/browser_module_scope.ts";
import type { RangeTree } from "../shared/browser_module_scope.ts";
import type { AddressTree } from "../shared/browser_module_protocol.ts";
import type { BoundInvocation } from "../shared/invocation.ts";
import type { Outcome, Refusal, RunResponse } from "../shared/messages/index.ts";
import type { CompiledKeymap } from "../shared/prefix_tree.ts";
import type { RouteRequest } from "./router.ts";
import type { CallResult } from "./browser_module_call.ts";
import { runs_page_code } from "./browser_module_rpc.ts";
import { RuntimeRefusal } from "../shared/command.ts";
import { keep_chain, warn_and_go } from "../shared/swallow.ts";
import { keymap_while_recording } from "../shared/macro_stop_key.ts";
import { ACTION_WAIT_MS } from "./tab_visual.ts";
import type { DropPlan } from "./strip_drop.ts";

export type ModuleRunDeps = {
  read_keymap: () => Promise<CompiledKeymap | undefined>;
  locked_commands: ReadonlySet<string>;
  // Whether a macro records for the privacy of the active tab, so `q` matches the stop key as the page would. Without it no recording counts.
  recording_in?: (incognito: boolean) => Promise<boolean>;
  run: (request: RouteRequest) => Promise<RunResponse>;
  // With no tab, a refusal shows as a desktop notification.
  show_refusal: (tab_id: undefined, refusal: Refusal) => Promise<unknown>;
  // The command line over the active tab, for a line key (`:`, `tM`): the panel, else the address bar.
  open_line: (text: string) => Promise<unknown>;
  // The active tab's address and whether `browser_module_pages` is on, for the reason a hint key gives.
  active_url: () => Promise<string | undefined>;
  pages_on: () => Promise<boolean>;
  // Ends the module's hold of the keys typed after a one-shot line key from the sidebar, so the module moves the focus to the page, where the line opens. Its text is dropped: a prompt or find line opens with its own text.
  take_held?: () => Promise<unknown>;
  // The active tab's address and privacy, for the site rules of an about: page. Without it no site rule applies.
  active_page?: () => Promise<{ tab_id: number; url: string | undefined; incognito: boolean } | undefined>;
  // The trees last written to the module's state, so the run check and the module agree on which about: pages have site rules. Without it no site rule applies.
  published_address_trees?: () => Promise<readonly AddressTree[]>;
};

// Firefox's start pages get hints from the module, so a refusal there means this module cannot label the page.
const START_PAGE = /^about:(?:privatebrowsing|home|newtab)(?:[?#]|$)/i;

// The module sends a hint key only from a page kind that gets page code (the PDF viewer, Reader View, view-source:, the JSON viewer and a blob: page), an about: page or another page no page code reaches, and only the first one per document. The PDF viewer and the JSON viewer show the document's own address.
export function hint_refusal_text(url: string | undefined, pages_on: boolean): string {
  if (url !== undefined && START_PAGE.test(url)) return "The browser module cannot label this page yet";
  return url !== undefined && runs_page_code(url) && !pages_on ? "Hints here need :set browser_module_pages true" : "Hints do not run on this page";
}

const REFUSAL_ID = "browser_module.run";
const HANDED_TO_ADDRESS_BAR: Outcome = { ok: true, cancelled: true };

// The handler of the `run` kind. It settles when the router has answered, and throws for a refusal, so the module's reply says the keys did not run.
export function create_module_run(deps: ModuleRunDeps) {
  const refuse = async (message: string, shown: boolean): Promise<never> => {
    if (shown) await deps.show_refusal(undefined, { id: REFUSAL_ID, message });
    throw new Error(message);
  };
  return async (args: ModuleArgs): Promise<void> => {
    // The kind row checked the shapes: `keys` is text and `count` a whole number. `repeat` is 1 for the repeat of a held key, which the router records once, as on a web page.
    const { keys, count, repeat } = args as { keys: string; count: number; repeat?: number };
    // The tab the rules were read for runs the binding, even when the focus moves on before the router reads the active tab. A held key's repeat runs in the active tab instead.
    const page = await deps.active_page?.();
    const keymap = await deps.read_keymap();
    const recording = page !== undefined && (await deps.recording_in?.(page.incognito)) === true;
    const resolved = resolve_run(deps.published_address_trees ? keymap_for_page(keymap, page, await deps.published_address_trees(), recording) : keymap_while_recording(keymap, recording), keys, count, deps.locked_commands);
    if (!resolved.ok && resolved.hint) return refuse(hint_refusal_text(await deps.active_url(), await deps.pages_on()), true);
    if (!resolved.ok) return refuse(resolved.problem, resolved.shown === true);
    const line_text = line_text_of(resolved.leaf, deps.locked_commands);
    if (line_text !== undefined) {
      await deps.open_line(line_text);
      return;
    }
    if (deps.take_held && prompts_or_opens_find(resolved.leaf)) await deps.take_held();
    // The tab is the one the background found active, never one the module names, so a module cannot aim the binding at another tab. The router shows its own refusals, a count over a step's `repeat_limit` among them.
    const response = await deps.run({ invocations: counted_steps(resolved.leaf.steps, resolved.count), mode: "normal", may_prompt: true, ...(page && { sender_tab_id: page.tab_id }), ...(repeat === 1 && { repeat: true as const }) });
    if (!response.ok) throw new Error(response.refusal.message);
  };
}

export type TabRangeRunDeps = Pick<ModuleRunDeps, "read_keymap" | "run"> & {
  // The active tab when its window has a range anchored at that tab, else undefined (`tab_visual.range_anchor`).
  range_anchor: () => Promise<number | undefined>;
  // Opens the command line for a row that ends in a prompt, and shows the notice when it cannot. The answer comes once the line is open, not once it closes.
  open_line: (tab_id: number, invocation: BoundInvocation) => Promise<void>;
  // `sidebar.drop` (`strip_drop`): where the selected tabs land for the focused tab the module named, or the note when no tab is selected. Throws for a bad id.
  plan_drop?: (focus_tab_id: unknown, label?: boolean) => Promise<DropPlan & { tab_id: number }>;
  // Shows a note of the drop as a refusal on that tab.
  show_note?: (tab_id: number, message: string) => Promise<unknown>;
};

// What a range key's reply says, as its `value`: the range goes on, or it is over and the module drops its own.
export const RANGE_ON = "on";
export const RANGE_OFF = "off";
// The reply of a `sidebar.drop` that moved tabs. Every other reply of a drop (a note, a skipped or expired key) moved none, so the module leaves its focus and selection alone.
export const RANGE_DROPPED = "dropped";

// The handlers of `tab_range.start` and `tab_range.key`, the keys of a tab range in the vertical strip. Each throws for a refusal, which keeps the module's range (a refused action, a close over the limit), except a refused start.
// The keys run one at a time in the order they came, so a move typed fast behind `v` never lands before the start. Each waits at most `wait_ms` from its arrival, its time in the queue included. So one stuck run cannot hold every later key.
// How many waits, counted from the arrival, a late run holds later keys back at most.
const LATE_RUN_CEILING_WAITS = 5;

export function create_tab_range_run(deps: TabRangeRunDeps, wait_ms = ACTION_WAIT_MS) {
  let queue: Promise<unknown> = Promise.resolve();
  // The runs past their wait that have not finished. The queue has moved on from them, so a later move or action would overlap one.
  let late_runs = 0;
  // A module of level 29 holds the keys typed after `wn` for the line. The strip still reads them after the hold timed out (1.5 s) and with a module below level 29. The range is over with its tabs selected, so a tab key among them starts a range from those tabs and acts on it.
  // So a start that arrived while a line key ran never runs. The end of the run writes the number of the newest key, and a later key has a higher one, so no exit of the run can leave the strip blocked.
  let arrivals = 0;
  let newest_under_line = 0;
  // The run goes on past the wait, so it asks `expired` before it dispatches: a key the module already counts as refused must not act.
  const within_wait = async <T>(work: (expired: () => boolean) => Promise<T>): Promise<T> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let expired = false;
    const running = work(() => expired);
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        expired = true;
        late_runs += 1;
        // A run that never settles (a page that hangs during `yy`) gives its slot back at the ceiling, or no strip key would run again until the background restarts.
        let freed = false;
        const free = () => {
          if (freed) return;
          freed = true;
          late_runs -= 1;
          clearTimeout(ceiling);
        };
        const ceiling = setTimeout(free, (LATE_RUN_CEILING_WAITS - 1) * wait_ms);
        void keep_chain(running).then(free);
        reject(new Error("The tab range key took too long"));
      }, wait_ms);
    });
    try {
      return await Promise.race([running, late]);
    } finally {
      clearTimeout(timer);
    }
  };
  const run_in = (tree: RangeTree) => (args: ModuleArgs): Promise<string> => {
    // The kind row checked that `keys` is text.
    const { keys: typed, focus_tab_id, focus_label } = args as { keys: string; focus_tab_id?: number; focus_label?: number };
    const keys = typed.split(" ");
    const arrival = ++arrivals;
    const before = queue;
    const turn = within_wait(async (expired) => {
      await before;
      const run = range_run_of(await deps.read_keymap(), tree, keys);
      if (!run) throw new Error(`${keys.join("")} is not a key of the tab range`);
      // A key typed after an action, before its reply, or after a refused start finds no range. It runs nothing, or it would act on the active tab alone. A key behind a run still going past its wait runs nothing either.
      const anchor = run.kind !== "end" && tree === "tab_visual" ? await deps.range_anchor() : undefined;
      if (run.kind !== "end" && (late_runs > 0 || (tree === "tab_visual" && anchor === undefined))) return RANGE_OFF;
      if (expired() || (tree === "sidebar" && arrival <= newest_under_line)) return RANGE_OFF;
      let invocations = run.invocations;
      // The tab the plan read the window from, so the move acts on that window and not on whichever one has the focus when it runs.
      let planned_in: number | undefined;
      // The background read the ids itself, so the move may name them as an open line does.
      if (run.drop) {
        if (!deps.plan_drop || !deps.show_note) throw new RuntimeRefusal("The drop is not set up here");
        const plan = await deps.plan_drop(focus_tab_id, focus_label === 1);
        if (expired()) return RANGE_OFF;
        if (plan.kind === "note") {
          await deps.show_note(plan.tab_id, plan.text);
          return RANGE_OFF;
        }
        invocations = [{ id: "tab.act", args: { action: "move", to: String(plan.to), side: plan.side, tabs: plan.ids.join(" "), ...(plan.outside && { outside: true }) } }];
        planned_in = plan.tab_id;
      }
      // The router pins the first step to the checked anchor, so a tab switch after the check cannot aim the action at another tab or window.
      try {
        const response = await deps.run({ invocations, mode: "normal", may_prompt: false, ...((anchor ?? planned_in) !== undefined && { sender_tab_id: (anchor ?? planned_in)! }), ...(planned_in !== undefined && { from_open_line: true as const, skip_repeat: true }) });
        if (!response.ok) throw new Error(response.refusal.message);
        if (run.line && anchor !== undefined && !expired()) await deps.open_line(anchor, run.line);
      } finally {
        if (run.line) newest_under_line = arrivals;
      }
      return run.kind === "move" ? RANGE_ON : run.drop ? RANGE_DROPPED : RANGE_OFF;
    });
    queue = keep_chain(turn);
    return turn;
  };
  return { "tab_range.start": run_in("sidebar"), "tab_range.key": run_in("tab_visual") };
}

// `open_cmdline` for the router: a tab with no content script opens the command line through the module instead, with the printed command typed in.
// DesertFox's own line in a panel over the tab comes first. When the module refuses it or has no panel, the address bar takes it, after `df `. A tab with a content script keeps the send's own failure.
export const with_address_bar = (
  open_in_page: (tab_id: number, frame_id: number, text: string) => Promise<unknown>,
  has_content_script: (tab_id: number) => Promise<boolean>,
  open_panel: (tab_id: number, text: string, from_addon?: boolean) => Promise<boolean>,
  call: (kind: string, args: ModuleArgs) => Promise<CallResult>,
) =>
  async (tab_id: number, frame_id: number, text: string, from_addon?: boolean): Promise<unknown> => {
    try {
      return await open_in_page(tab_id, frame_id, text);
    } catch (error) {
      if (await has_content_script(tab_id)) throw error;
      // A panel that broke on our side still leaves the address bar.
      if (!(await open_panel(tab_id, text, from_addon).catch(warn_and_go("open_panel", false)))) {
        const opened = await call("address_bar.open", { text, tab_id });
        if (!opened.ok) throw error;
      }
      // The panel and the bar run the command themselves on Enter and never answer here, so the binding ends as a line the user left does: its later steps must not run while the user still edits.
      return HANDED_TO_ADDRESS_BAR;
    }
  };
