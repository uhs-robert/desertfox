import type { ContentToBackground, Mode, Outcome, RunResponse, TreeLeaf } from "../shared/index.ts";
import { counted_invocations } from "./run_content.ts";

// A leaf with a background step goes to the router whole: it reads the active tab at each step, so a step after tab.next runs in the new tab.
// A leaf of content steps runs here and shows its own failure.
// Positional arguments, not a deps object: a test passes fakes the same way, and the bundle carries no object of unmangled keys.
// Answers true when the user is in another tab by the end of a leaf that went to the router.
export async function run_leaf(
  { steps }: TreeLeaf,
  count: number | undefined,
  repeat: boolean,
  send: (message: ContentToBackground) => Promise<RunResponse>,
  get_mode: () => Mode,
  run_steps: (steps: TreeLeaf["steps"], count: number | undefined, repeat: boolean) => Promise<Outcome>,
  show_toast: (message: string) => void,
): Promise<true | void> {
  const invocations = counted_invocations(steps, count);
  if (steps.some((step) => step.runs_in === "background" || (step.jump && !repeat))) {
    // The background shows a refusal itself.
    return (await send({ type: "run", invocations, mode: get_mode(), repeat }))?.left;
  }
  const outcome = await run_steps(steps, count, repeat);
  // A failure with no message is no fault to show, such as a load the page left behind (`page_hidden_`).
  if (!outcome.ok && outcome.message) show_toast(outcome.message);
  // A held key sends its first press only.
  if (!repeat) void send({ type: "record_step", invocations, outcome });
}

// While a macro records, a leaf starts after the one before it has ended and sent its step, so a stop key cannot overtake a step still running. A hint pick waits on the user and sends its step when it begins, so the next leaf, which may be the Escape that ends the pick, never waits for it. A replay can wait on a pick too, and its own hold keeps a later stop key behind it. A binding of macro commands alone is not waited for either, since the hold of a record or stop key ends before its reply (`create_leaf_release`). One that also runs another command is, so a stop does not leave that command out of the macro.
export function create_leaf_order() {
  let last_leaf: Promise<unknown> = Promise.resolve();
  return (leaf: TreeLeaf, recording: boolean, run: () => Promise<true | void>): Promise<true | void> => {
    const ran = recording ? last_leaf.then(run) : run();
    if (!(leaf.steps.some((step) => /^(hint\.run|macro\.play)$/.test(step.invocation.id)) || leaf.steps.every((step) => /^macro\./.test(step.invocation.id)))) last_leaf = ran;
    // A recording starts with nothing to wait for, so a slow command from before it cannot hold its keys, the stop key included.
    else if (!recording && leaf.steps.some((step) => step.invocation.id === "macro.record")) last_leaf = Promise.resolve();
    return ran;
  };
}

// Ends the hold behind a leaf when the leaf has run, or sooner when a keymap with another recording state is installed, which is what a record or stop key waits for. Its reply comes later, and a key held in an insert loses its default action (caret moves, deletes).
export function create_leaf_release() {
  let release = () => {};
  return {
    // Answers what the leaf did: true drops the held keys (`run_leaf`).
    after_: (ran: Promise<true | void>): Promise<true | void> => Promise.race([ran, new Promise<void>((resolve) => (release = resolve))]),
    recording_changed_: (): void => release(),
  };
}

// A captured key goes through the router, so the keys after it wait until the leaf has run. Only a leaf made of captured-key steps holds: a step that waits on the user (a hint pick) would never see its keys. Recording starting or stopping holds too, with or without a captured register, because the next key has to read the new keymap. A leaf with a jump step goes to the router whole on a first press, whatever its other steps, so it holds too: hint mode skips the holds, so a pick in it still gets its keys. In a field the held keys go to the page unprocessed, so a hold there skips the Escape that leaves insert mode. Vim mode counts as no field: its keys are held.
// `capture` is a param name, never empty, so its truth is its presence.
export const holds_keys_after = (leaf: TreeLeaf, in_field: boolean): boolean => !in_field && (leaf.steps.some((step) => step.jump) || leaf.steps.every((step) => step.capture || /^macro\.[rs]/.test(step.invocation.id)));
