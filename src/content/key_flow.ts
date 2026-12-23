// Decides, for one key token, whether the page keeps the key. Holds keys that
// arrive before the compiled keymap is read, while a bundle loads or while the command line hands focus back, and replays them in order once they can run.
// A replayed key the keymap does not take goes back to the page through its `on_replay_pass_`, as a synthetic event that loses its default action. The exception is a printable key held in a field, which types there while that field keeps the focus. That covers a vim start that refused or failed, a session that leaves to insert, and keys held in a field behind `<A-o>` before the first keymap read (see `replay`). During a load only keys that can bind wait, so every other key keeps its default action.

import type { Mode, TreeBranch, TreeLeaf } from "../shared/index.ts";
import type { MatchResult } from "../shared/keys/index.ts";
import type { BundleName } from "../shared/bundles.ts";
import { is_hint_char } from "../shared/hints/hint_keys.ts";
import type { Sink } from "./bundle_host.ts";
import { is_caret_mode } from "../shared/command.ts";
import { is_chord } from "../shared/keys/token.ts";
import { ANY_KEY, LIVE_KEY } from "../shared/prefix_tree.ts";

export type KeyDecision = "cancel" | "pass";

// The chords the default keymap binds in normal mode or the browser table. Content has no keymap before the first read, and a frame outside a field starts in normal mode. The chords Ctrl+F, Ctrl+G and Ctrl+Shift+G stay in the set even when the `ctrl_find` setting is off, because the setting is not known before the first read. A chord outside this set passes at once so Firefox keeps its shortcut (Ctrl+L). A test checks it against DEFAULT_KEYMAP. A chord the user binds beyond the defaults reaches Firefox if typed in the first moments of a page.
export const DEFAULT_CHORDS = /^<(?:C-[adfgioruvx[]|CS-g|A-[,?jkmo])>$/;

// Runs when a held key is replayed and the keymap does not take it, so the page can still get the key.
export type OnReplayPass = () => void;

// A key waiting for replay. Keys handed back by the command line have no way to reach the page again.
type HeldKey = { token_: string; field_?: unknown; on_replay_pass_?: OnReplayPass | undefined; repeat?: boolean | undefined; physical_?: string | null | undefined };

// The keys typed so far in a half-typed sequence. Which-key reads it.
// `held_` marks a group a hold keeps open: the panel shows at once and says how to leave.
// `count_` is a typed count. A bare count has no keys yet, so `typed_` is empty then and which-key has nothing to list.
export type PendingPrefix = { mode: Mode; typed_: string[]; held_?: true; count_?: number };

export type Matcher = {
  feed: (mode: string, token: string) => MatchResult;
  reset: () => void;
  binds_after_: (mode: string, ahead: readonly string[], token: string) => boolean;
  // A site rule hands this key to the page.
  passes_: (mode: string, token: string) => boolean;
};

export type KeyFlowDeps = {
  // The mode the keys read, which is normal while the one-shot normal prefix is armed.
  get_mode_: () => Mode;
  take_pass_next_: () => boolean;
  // Drops the one-shot normal prefix, true when it was armed.
  take_once_: () => boolean;
  // `repeat` is true for an auto-repeat keydown of a held key. Returns true when no leaf ran (every guard failed), so the page keeps the key.
  run_leaf_: (leaf: TreeLeaf, count: number | undefined, repeat: boolean) => boolean | void;
  leave_insert_: () => void;
  in_editable_field_: () => boolean;
  // The deepest focused element. A key held in a field replays as typing only while that same field has the focus.
  focused_: () => unknown;
  // True once a click or a first key of the user's own reached this window.
  user_input_seen_: () => boolean;
  // True while a load or switch blur window is open (blur_on_load or focus_on_load).
  blur_window_open_: () => boolean;
  // True when the site row lets the page keep Escape while a field is focused.
  escape_to_page_: () => boolean;
  // A bundle is loading or the command line is handing focus back, and the mode the keys replay in is not known yet.
  // `taking` is true for a key just typed, false for a held key about to replay.
  is_loading_: (taking?: boolean) => boolean;
  // The loading bundles that register a sink. Their mode may take keys on replay.
  loading_sink_bundles_: () => readonly BundleName[];
  sink_of_: (mode: Mode) => Sink | undefined;
  // Called with the prefix after each key that leaves a sequence half-typed, and with nothing when the sequence ends or resets. `at_once` skips the pause before the panel.
  on_prefix_: (prefix: PendingPrefix | undefined, at_once?: boolean) => void;
  // Types text into the focused field as the user's own input. Absent types nothing.
  type_text_?: (text: string) => void;
};

// Stands in the held keys for a key the page got while a sequence waited. It is empty, so the held key reads as false. It ends that sequence on replay, as the key would have. No binding uses it, so reading ahead through it ends the sequence too.
const SEQUENCE_BREAK = "";

// Insert and ignore mode give keys to the page, and hint and cmdline mode own theirs. Every other mode blocks Quick Find, so a new mode does too.
const MODES_WITHOUT_QUICK_FIND_BLOCK: readonly Mode[] = ["insert", "ignore", "hint", "cmdline"];

// What a caret mode never takes: focus moves, Firefox's function keys and the page scroll keys.
const CARET_PAGE_KEYS = /^<(?:S-)?(?:Tab|F\d+|PageUp|PageDown|Home|End)>$/;

// What a caret mode still lets through: those keys and the way out of a page dialog.
const KEYS_PAST_CARET_MODES = new RegExp(`${CARET_PAGE_KEYS.source}|^<(?:S-)?Escape>$`);

// The modes a sink bundle serves, and for each the keys its sink takes by itself. A key its keymap binds is held too, whoever bound it. Cmdline takes every key.
const MODES_OF_BUNDLE: Partial<Record<BundleName, readonly Mode[]>> = { hints: ["hint"], caret: ["caret", "visual", "visual_line"] };
const sink_takes_by_itself = (bundle: BundleName, token: string): boolean =>
  bundle === "hints" ? is_hint_char(token) : bundle !== "caret" || !CARET_PAGE_KEYS.test(token);

// Whether the mode a sink bundle serves may take the key once the bundle is in. Only such keys wait for the load.
const bundle_may_take = (active: Matcher, held: readonly string[], bundle: BundleName, token: string): boolean =>
  sink_takes_by_itself(bundle, token) || !!MODES_OF_BUNDLE[bundle]?.some((mode) => active.binds_after_(mode, held, token));

// Which unbound keys the page never sees. Firefox starts Quick Find on `/` and `'` in page content, beside DesertFox's own page search. A caret mode is for reading, so a site shortcut there moves the user away from the caret. In a field every key is typing, and a chord stays with Firefox and the page (Ctrl+C copies a selection).
// Vim mode is the exception: no key may type there, so it cancels every plain key, in a field too, but focus moves, function keys and the keys that scroll or move the caret (`CARET_PAGE_KEYS`) pass.
export const cancels_unbound_key = (mode: Mode, token: string, in_field: boolean): boolean => {
  if (mode === "vim") return !is_chord(token) && !CARET_PAGE_KEYS.test(token);
  if (in_field || is_chord(token)) return false;
  if (is_caret_mode(mode)) return !KEYS_PAST_CARET_MODES.test(token);
  return /^[/']$/.test(token) && !MODES_WITHOUT_QUICK_FIND_BLOCK.includes(mode);
};

export function create_key_flow(deps: KeyFlowDeps) {
  let matcher: Matcher | undefined;
  let browser_chords: TreeBranch | undefined;
  const held_keys: HeldKey[] = [];
  let sequence_in_progress = false;
  let typed: string[] = [];
  let keys: string[] = [];
  let register: string | undefined;
  // The sequence waits for one key as an argument: a register name after `"`, or the key a command captures (`f`, `m`, `q`).
  let awaiting_argument = false;
  // A Space in a group keeps it open (see the matcher). Backspace in a hold types the group's keys again without Space, so it ends the hold and keeps the group.
  let holding = false;
  // The walk stands in the held group itself. Backspace there leaves the hold and keeps the group.
  let at_hold = false;

  // What which-key lists: the keys typed in the tree, or `"` while the register name is awaited.
  const listed = (keys: string[]) => (register === '"' ? [register] : keys);

  // What the last report said. Backspace shows it again, so the count its retyped keys left in the matcher stays on show.
  let shown_prefix: PendingPrefix | undefined;
  const show_prefix = (prefix: PendingPrefix | undefined, at_once?: boolean) => {
    shown_prefix = prefix;
    deps.on_prefix_(prefix, at_once);
  };

  // Vim's `timeoutlen`: the keys of a half-typed insert sequence type once this many ms pass with no next key. Absent means they wait (vim's `notimeout`).
  let timeoutlen: number | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop_timer = () => clearTimeout(timer);
  // The token as typed, before the layout fallback swapped in its Latin letter. `held_typed` keeps one per key of the sequence, so a held `о` types `о` and not `j`.
  let typed_now = "";
  let held_typed: string[] = [];
  // An insert sequence that ends without a match types its keys, as in vim, so `jk` bound in insert still lets `ja` type `ja`. A named key or a chord has no text to type.
  // Empty text is skipped, because inserting it deletes a selection. A hold has run a leaf of its group already, so its keys are spent.
  const text_of = (key: string) => (key === "<Space>" ? " " : key[0] === "<" && key.length > 1 ? "" : key);
  const type_held = () => {
    const text = held_typed.map(text_of).join("");
    if (text && !holding && insert_waits() && deps.in_editable_field_()) deps.type_text_?.(text);
  };
  const insert_waits = () => sequence_in_progress && deps.get_mode_() === "insert";
  const reset_sequence_ = () => {
    stop_timer();
    deps.take_once_();
    matcher?.reset();
    typed = [];
    register = undefined;
    sequence_in_progress = awaiting_argument = holding = false;
    show_prefix(undefined);
  };

  // Before the first keymap read, the default prefix stands for any-mode chords, so a field's keys behind it wait too.
  const any_mode_chord = (token?: string) => (browser_chords ? (browser_chords.children[token!] as TreeLeaf | undefined)?.any_mode : token === "<A-o>");
  // The `browser` chords run in normal and insert mode only, and an any-mode chord (the one-shot normal prefix) in every mode. In every other mode the chord is Firefox's.
  const browser_chord_in = (mode: Mode, token: string) => (mode === "normal" || mode === "insert" || any_mode_chord(token) ? browser_chords?.children[token] : undefined);

  // The `browser` chords also have a Firefox shortcut. Cancelling the key stops the shortcut from firing too.
  // A chord ends an armed one-shot normal prefix: another chord runs as the one command, and the prefix chord itself only drops it.
  const run_browser_chord = (token: string): boolean => {
    const node = browser_chord_in(deps.get_mode_(), token);
    if (node?.kind !== "leaf") return false;
    type_held();
    if (deps.take_once_() && node.any_mode) reset_sequence_();
    else {
      reset_sequence_();
      deps.run_leaf_(node, undefined, false);
    }
    return true;
  };

  const held_tokens = () => held_keys.map((held) => held.token_);

  // The typed token, or `physical` when the setting is on and the keymap binds the typed one nowhere here. A sink gets the typed letter, and the physical one beside it for hint labels.
  let layout_fallback = true;
  // `ahead` is the keys the check reads through: the held queue for a key still waiting, none for a key being replayed (the walk is then at that key).
  const layout_token = (token: string, physical: string | null | undefined, ahead: readonly string[] = held_tokens()): string =>
    physical && layout_fallback && matcher && !deps.sink_of_(deps.get_mode_()) && !matcher.binds_after_(deps.get_mode_(), ahead, token) ? physical : token;

  // A held any-mode chord can arm the one-shot normal prefix on replay, and that changes the mode every key after it reads. `token` counts as held too.
  const arm_held = (token?: string) => [...held_tokens(), token].some(any_mode_chord);

  // The held keys are not fed yet, so the check reads ahead through them. It cannot read through Backspace, which edits the sequence, an insert mode Escape, which leaves the mode on replay, or an any-mode chord, so those keys and every key after them wait. The pattern reads the held keys as one text.
  const waits_for_replay = (active: Matcher, mode: Mode, token: string): boolean =>
    deps.loading_sink_bundles_().some((bundle) => bundle_may_take(active, held_tokens(), bundle, token)) ||
    !!deps.sink_of_(mode) ||
    token === "<Backspace>" ||
    (mode === "insert" && token === "<Escape>") ||
    /<(Backspace|Escape)>/.test(held_tokens() as unknown as string) ||
    arm_held() ||
    active.binds_after_(mode, held_tokens(), token);

  // A held key's text repeat in a field is dropped before the keymap reply and while a blur window is open, so a page that focuses its field on load or on a show does not get a letter before the blur runs. The blur alone is not enough: a page that focuses its field before its window has the focus fires no focusin, so the blur never sees it. A real press or click sets user_input_seen_ and ends the window, so a field the user chose keeps its repeats. Cancelling also stops the typed letter.
  // A held browser chord (Ctrl, Alt or Meta, such as Ctrl+Tab) types nothing, so it keeps going to Firefox.
  const drops_repeat = (repeat: boolean | undefined, token: string): boolean => !!repeat && !is_chord(token) && ((!matcher && !deps.user_input_seen_()) || deps.blur_window_open_()) && deps.in_editable_field_();

  const hold = (token: string, on_replay_pass_?: OnReplayPass, repeat?: boolean, physical?: string | null): KeyDecision => {
    const mode = deps.get_mode_();
    const typed_token = token;
    token = layout_token(token, physical);
    // Keys in a field never wait, except in vim mode, in an insert with a sink (a macro plays there), and an any-mode chord with the keys behind it, which it may make normal keys. A chord waits only when the keymap binds it, so a bound chord runs after the load and does not reach Firefox's own shortcut. A waiting key is cancelled, so the page does not act on it twice.
    if ((deps.in_editable_field_() && mode !== "vim" && !deps.sink_of_(mode) && !arm_held(token)) || (is_chord(token) && matcher && !matcher.binds_after_(mode, held_tokens(), token) && !browser_chord_in(mode, token))) return "pass";
    // Before the keymap is read nothing is known to bind, so every key waits, and a default chord such as <C-o> must not reach Firefox's own shortcut (Open File). A chord outside the default keymap passes at once, because a held one replays as a synthetic key and loses its Firefox action.
    if (!matcher && is_chord(token) && !DEFAULT_CHORDS.test(token)) return "pass";
    if (!matcher || browser_chord_in(mode, token) || waits_for_replay(matcher, mode, token)) {
      held_keys.push({ token_: typed_token, field_: deps.in_editable_field_() && deps.focused_(), on_replay_pass_, repeat, physical_: physical });
      return "cancel";
    }
    const last_held = held_keys.at(-1)?.token_;
    if (last_held == null) reset_sequence_();
    else if (last_held) held_keys.push({ token_: SEQUENCE_BREAK });
    return !matcher.passes_(mode, token) && cancels_unbound_key(mode, token, false) ? "cancel" : "pass";
  };

  const step = (active: Matcher, token: string, repeat: boolean): KeyDecision => {
    const mode = deps.get_mode_();
    // With no field focused, insert mode is only a pass-through: the other insert keys (`<C-r>`) are the browser's.
    if (mode === "insert" && token !== "<Escape>" && !deps.in_editable_field_()) return "pass";
    // The page ends its own edit on this Escape. The mode follows the field when the page drops it.
    if (mode === "insert" && token === "<Escape>" && deps.escape_to_page_() && deps.in_editable_field_()) {
      type_held();
      reset_sequence_();
      return "pass";
    }
    const was_in_progress = sequence_in_progress;
    // Backspace drops the last key of a half-typed sequence. The matcher cannot step back, so the shorter prefix is typed again.
    if (was_in_progress && token === "<Backspace>") {
      const kept = at_hold ? keys : keys.slice(0, -1);
      const kept_typed = held_typed.slice(0, kept.length);
      reset_sequence_();
      for (const key of kept) step(active, key, false);
      held_typed = kept_typed;
      show_prefix(shown_prefix, true);
      return "cancel";
    }
    // The auto-repeat of the Space that opened the hold must not end it: only a distinct press does.
    if (repeat && holding && token === "<Space>") return "cancel";
    stop_timer();
    let result = active.feed(mode, token);
    // A key that breaks the sequence makes the matcher start over, so its result holds that key alone, or nothing. A Space that opens a hold keeps the keys before it, and one that ends a hold is spent.
    const broke = was_in_progress && (result.kind_ === "no_match" ? !result.ended_ : result.keys?.length === 1 && !result.held_);
    // Before the breaking key reaches the field, so the text keeps the typed order.
    // A page that moves the focus on the typed text resets the sequence inside `type_held`. The key then starts fresh in the new field, on the reset matcher.
    if (broke && (type_held(), !sequence_in_progress)) result = active.feed(mode, token);
    // A find key waits for its target, unless a find is live: then the same press repeats it.
    if (result.kind_ === "pending" && result.node.children[LIVE_KEY] && deps.sink_of_(mode)?.live_?.()) result = active.feed(mode, LIVE_KEY);
    holding = result.kind_ !== "no_match" && !!result.held_;
    sequence_in_progress = result.kind_ === "pending" || holding;
    if (result.kind_ === "pending") {
      ({ typed_: typed, keys, register_keys_: register } = result);
      // A hold Space stays out of `keys`, so it stays out of `held_typed` too.
      if (keys.at(-1) === token) held_typed = [...held_typed.slice(0, keys.length - 1), typed_now];
    }
    else if (result.kind_ === "match" && holding) keys = result.keys!;
    at_hold = holding && (result.kind_ === "match" || typed.length === (result as { held_: string[] }).held_.length);
    awaiting_argument = result.kind_ === "pending" && (register === '"' || !!result.node.children[ANY_KEY]);
    // A bare count (`3`) has typed nothing yet, so no keys can be listed.
    const listing = listed(typed);
    // A leaf run in a hold leaves the panel up: it shows again once the leaf has run.
    if (!(result.kind_ === "match" && holding)) show_prefix(result.kind_ === "pending" && (listing.length > 0 || result.count) ? { mode, typed_: listing, ...(result.count && { count_: result.count }), ...(holding && { held_: true as const }) } : undefined, holding);
    if (result.kind_ === "match") {
      const passed = deps.run_leaf_(result.leaf, result.count, repeat);
      // A leaf that changed the mode has reset the sequence, so the hold is gone.
      if (holding && sequence_in_progress) show_prefix({ mode, typed_: result.held_!, held_: true }, true);
      return passed ? "pass" : "cancel";
    }
    if (result.kind_ === "no_match" && result.ended_) return "cancel";
    if (result.kind_ === "pending") {
      // Only insert sequences time out. The normal keymap stands in for vim's own commands, which wait, and a which-key group stays open there.
      if (mode === "insert" && timeoutlen != null && !holding)
        timer = setTimeout(() => {
          type_held();
          reset_sequence_();
        }, timeoutlen);
      return "cancel";
    }
    // The page sees this Escape too, so it can close its own dialog.
    if (/insert|vim/.test(mode) && token === "<Escape>") deps.leave_insert_();
    return !active.passes_(mode, token) && cancels_unbound_key(mode, token, deps.in_editable_field_()) ? "cancel" : "pass";
  };

  const decide = (active: Matcher, token: string, repeat: boolean, physical?: string | null): KeyDecision => {
    // Escape drops a waiting argument or the one-shot normal prefix and nothing else, so the mode stays. The sink must not take it: the next Escape does what Escape does.
    if (/^<(Escape|C-\[)>$/.test(token) && (deps.take_once_() || (awaiting_argument && deps.get_mode_() !== "insert"))) {
      reset_sequence_();
      return "cancel";
    }
    // Ahead of the sink, so the one-shot normal prefix reaches hint, caret and command line mode too. The other chords run only in normal and insert mode, which have no sink.
    if (run_browser_chord(token)) return "cancel";
    // A sink takes the token before the keymap, and "pass" lets the keymap see it.
    // The key a command waits for as its argument is the keymap's.
    if (!awaiting_argument && deps.sink_of_(deps.get_mode_())?.on_token_(token, layout_fallback ? physical : null) === "handled") {
      reset_sequence_();
      return "cancel";
    }
    const decision = step(active, token, repeat);
    // The one-shot normal prefix covers one whole sequence, so a count or a group keeps it until the sequence ends. A key it reads that binds nothing goes nowhere, not into the field or the page.
    return !sequence_in_progress && deps.take_once_() ? "cancel" : decision;
  };

  // A replayed key can start another load, and the keys behind it wait for that load too.
  const replay = () => {
    while (matcher && held_keys.length && !deps.is_loading_()) {
      const { token_: token, field_, on_replay_pass_, repeat, physical_ } = held_keys.shift()!;
      typed_now = token;
      if (!token) reset_sequence_();
      else if (decide(matcher, layout_token(token, physical_, []), !!repeat, physical_) === "pass") {
        // A key held in a field (vim mode waiting on its load) that passes after the start refused or failed. A synthetic key event has no default action, so a printable key types through the editing path, in the field it was pressed in. Other held keys keep the synthetic replay.
        const text = text_of(typed_now);
        if (text && field_ === deps.focused_()) deps.type_text_?.(text);
        // Called with the token alone, and only by this line: a key the keymap left, for the sink of an insert during a macro replay.
        else if (deps.sink_of_("insert")?.on_token_(typed_now) !== "handled") on_replay_pass_?.();
      }
    }
  };

  return {
    handle_token_: (token: string, repeat = false, on_replay_pass_?: OnReplayPass, physical?: string | null): KeyDecision => {
      if (deps.take_pass_next_()) {
        reset_sequence_();
        return "pass";
      }
      if (drops_repeat(repeat, token)) return "cancel";
      if (!matcher || deps.is_loading_(true)) return hold(token, on_replay_pass_, repeat, physical);
      typed_now = token;
      return decide(matcher, layout_token(token, physical), repeat, physical);
    },
    reset_sequence_,
    // The caller leaves the press record of a dropped repeat alone: the queued press of the same key still owns it.
    drops_repeat_: drops_repeat,
    // The window lost the focus to another frame or the browser. A hold, an insert sequence and the one-shot normal prefix end there.
    end_hold_: () => (holding || insert_waits() || deps.take_once_()) && reset_sequence_(),
    // The field of an insert sequence lost the focus. Its held keys belong to that field, and manual insert mode keeps the mode, so no mode change drops them.
    field_left_: () => insert_waits() && reset_sequence_(),
    layout_token_: layout_token,
    set_layout_fallback_: (on: boolean) => void (layout_fallback = on),
    set_timeoutlen_: (ms?: number) => void (timeoutlen = ms),
    // The first call also replays the held keys. Later calls swap the keymap.
    set_matcher_: (next: Matcher, next_browser_chords?: TreeBranch) => {
      matcher = next;
      browser_chords = next_browser_chords;
      // A half-typed sequence of the old keymap means nothing in the new one, and neither does its panel.
      reset_sequence_();
      replay();
    },
    release: replay,
    // Keys typed before the ones held, which reached another document: the command line frame hands back the keys it got after the line ended.
    hold_first_: (tokens: readonly string[]) => void held_keys.unshift(...tokens.map((token) => ({ token_: token }))),
    // A macro replay failed or was stopped, so the keys typed during it never run, as vim flushes typeahead.
    drop_held_: () => void (held_keys.length = 0),
  };
}
