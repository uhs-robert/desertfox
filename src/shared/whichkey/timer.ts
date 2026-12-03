// Starts the which-key panel after a pause in a half-typed sequence. The next key, a reset or a mode change cancels it.

// What the timer reads of a prefix. The content script passes its `PendingPrefix`, which has more fields.
export type TimedPrefix = { mode?: string; typed_: string[]; held_?: true };

// A prefix shows the panel for it, no prefix hides the panel. `is_current_` turns false once a later key came, because the bundle may answer after that.
// `drawn` tells the timer a nonempty panel is up, so the next prefix key may redraw it without the delay.
export type AskWhichKey<P extends TimedPrefix = TimedPrefix> = (prefix: P | undefined, is_current: () => boolean, drawn: () => void) => unknown;

// `get_delay_ms` returns zero or nothing when which-key is off. `get_skip` lists the typed-key strings whose panel waits for the delay and so never shows by itself: a redraw that is instant (Backspace, or a panel already up) ignores it. Plain arguments rather than an object keep the content script small.
export function create_which_key_timer<P extends TimedPrefix>(get_delay_ms: () => number | undefined, ask: AskWhichKey<P>, get_skip?: () => readonly string[] | undefined): (prefix: P | undefined, at_once?: boolean) => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let epoch = 0;
  // True once a panel is drawn, until a key that leaves the prefix tree. The delay only keeps the panel from flashing at a fast typist, so a panel already up follows the next prefix key at once.
  let shown = false;
  return (prefix, at_once) => {
    clearTimeout(timer);
    const instant = at_once || shown;
    shown = false;
    const mine = ++epoch;
    const is_current = () => mine === epoch;
    const drawn = () => void (shown = is_current());
    ask(undefined, is_current, drawn);
    const delay_ms = get_delay_ms();
    // A bare count (no keys yet) has nothing to list.
    if (prefix?.typed_.length && (delay_ms || prefix.held_) && (instant || !get_skip?.()?.includes(prefix.typed_.join(""))))
      timer = setTimeout(() => ask(prefix, is_current, drawn), instant ? 0 : delay_ms);
  };
}
