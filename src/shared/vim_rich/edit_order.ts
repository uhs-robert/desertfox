// Which contenteditable box the next step of the browser's undo history belongs to. Firefox keeps one history for all of them, and says only after a step which box it changed.

import type { RichBox } from "./box.ts";

// The edits of one box with none in another box between them.
// `before_` is the markup below the first of them, undefined where nobody read it. `node_` is where the last step stood: the steps on a node that the page took out change nothing.
// `sure_` counts the steps that are surely left to undo, and goes below 0 where typing made more than were counted. `whole_` is that count from before the first undo, so a redo is through once it is back.
type Run = { box_: RichBox; before_?: string | undefined; node_: Node; sure_: number; whole_?: number };

const MAX_RUNS = 100;
// The markup of all runs, in characters. A pasted image can put megabytes into it.
const MAX_CHARS = 8_000_000;

// The next run to walk is the last one. A run with some steps undone is the last of both.
const to_undo: Run[] = [];
const to_redo: Run[] = [];
// Older runs were dropped, so below the first of `to_undo` lies another box.
let is_cut = false;
// The markup from before an edit that begins a run.
let run_start: { box_: RichBox; form_: string } | undefined;
// What made the last step, undefined where the next edit may join it.
let last_maker: string | undefined;

// On while an editing command of vim mode runs. Such a command never joins the step before it.
export const own_edit = { is_on_: false };

const next_of = (runs: Run[]): Run | undefined => runs.at(-1);
const is_next = (runs: Run[], box: RichBox): boolean => next_of(runs)?.box_ === box;
const is_gone = (run: Run | undefined): boolean => run?.node_.isConnected === false;

// For each `beforeinput` event.
export function before_edit(box: RichBox): void {
  run_start = !is_next(to_undo, box) || is_gone(next_of(to_undo)) ? { box_: box, form_: box.form_ } : undefined;
}

// For each `input` event. `caret` is the node the browser left the caret in.
export function after_edit(box: RichBox, input_type: string, caret: Node | null | undefined): void {
  const before = run_start?.box_ === box ? run_start.form_ : undefined;
  run_start = undefined;
  box.count_edit_();
  const node = caret && box.host_.contains(caret) ? caret : box.host_;
  if (/^history/.test(input_type)) return after_walk(box, input_type === "historyUndo", node);
  to_redo.length = 0;
  // A run whose nodes the page took out has nothing left to undo, so the new one takes its place.
  if (before !== undefined && is_next(to_undo, box)) to_undo.pop();
  // Typing joins the typing before it, two new rows at one caret are one step, and other kinds of input are not known well enough. Too low a count can end a run early, and too high a one never ends it.
  const maker = own_edit.is_on_ ? (input_type === "insertParagraph" ? undefined : "own") : /^(insertText|delete(?=Cont|Word|Soft|Hard))/.exec(input_type)?.[0];
  if (!is_next(to_undo, box)) to_undo.push({ box_: box, before_: before, node_: node, sure_: 1 });
  else if (maker && (own_edit.is_on_ || (last_maker && maker !== last_maker))) next_of(to_undo)!.sure_++;
  next_of(to_undo)!.node_ = node;
  last_maker = maker;
  while (to_undo.length > MAX_RUNS || (to_undo.length > 1 && to_undo.reduce((sum, { before_ = "" }) => sum + before_.length, 0) > MAX_CHARS)) is_cut = !!to_undo.shift();
}

function after_walk(box: RichBox, is_undo: boolean, node: Node): void {
  const [from, to] = is_undo ? [to_undo, to_redo] : [to_redo, to_undo];
  last_maker = undefined;
  // Markup that showed too early ended this run before its last step.
  if (!is_next(from, box) && !is_gone(next_of(from)) && is_next(to, box)) from.push(next_of(to)!);
  if (!from.some((run) => run.box_ === box)) {
    // An edit that nobody saw, such as one from before this script loaded. It lies below a run with some steps undone.
    if (next_of(from) === next_of(to)) from.pop();
    from.push({ box_: box, node_: node, sure_: 0 });
  }
  while (!is_next(from, box)) {
    const passed = from.pop()!;
    if (next_of(to) !== passed) to.push(passed);
  }
  const run = next_of(from)!;
  if (next_of(to) !== run) {
    to.push(run);
    if (is_undo) run.whole_ = run.sure_;
  }
  run.sure_ += is_undo ? -1 : 1;
  run.node_ = node;
  // An editor with a history of its own can show the old markup while its steps are still here, so the markup counts only after a step of the browser.
  if (is_undo ? run.sure_ < 1 && box.form_ === run.before_ : run.sure_ === run.whole_) from.pop();
}

// The step of a broken-off undo is still the next one, whatever the markup says and though its node can be gone.
export function keep_broken_step(box: RichBox): void {
  const run = next_of(to_undo);
  if (run?.box_ === box) [run.before_, run.node_] = [undefined, box.host_];
}

// Why the box must not take the next step, "" where it has none of its own left. Undefined where it may: the step is its own, or nobody knows whose it is.
export function step_refusal(box: RichBox, command: "undo" | "redo"): string | undefined {
  const is_undo = command === "undo";
  const live = (is_undo ? to_undo : to_redo).filter((run) => !is_gone(run));
  const is_unknown = is_undo && is_cut;
  if (live.length ? is_next(live, box) : !is_unknown) return undefined;
  return is_unknown || live.some((run) => run.box_ === box) ? "Edits in another box are in the way" : "";
}
