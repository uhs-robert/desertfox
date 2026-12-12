// Where a motion takes the caret, over the field's logical lines (a line is the text between two line breaks, however the page wraps it).
// Word, word end, character and find steps come from text_motion.ts. This file adds what a field needs on top: the count, the column that `j` and `k` keep, `$`, `gg` and `G`, and the way a motion behaves under an operator.

import { char_class, find_char_hit, move_once } from "../text_motion.ts";
import type { CharFind, TextMotion } from "../text_motion.ts";
import { advance_in_row, after_char, char_start, first_non_blank_in_row, row_count, row_end, row_last, row_of, row_start, start_of_row } from "./lines.ts";
import type { VimState, Operator } from "./types.ts";

export type MotionKind = "exclusive" | "inclusive" | "linewise";
export type MotionSpec = { key: string } | { find: CharFind; again: boolean };
export type MotionContext = { text: string; caret: number; count: number | undefined; operator: Operator | undefined; want: VimState["want"] };
// `whole` marks a range that already follows an operator's special case, so the exclusive-to-linewise rule skips it.
export type Reach = { target: number; kind: MotionKind; want_col?: number; whole?: boolean };

export const MOTION_KEYS: ReadonlySet<string> = new Set(["h", "l", "j", "k", "w", "b", "e", "W", "B", "E", "0", "^", "$", "G", "ge", "gE", "gg"]);

const WORDS: Record<string, { motion: TextMotion; kind: MotionKind }> = {
  w: { motion: { unit: "word", direction: "forward", big: false }, kind: "exclusive" },
  W: { motion: { unit: "word", direction: "forward", big: true }, kind: "exclusive" },
  b: { motion: { unit: "word", direction: "back", big: false }, kind: "exclusive" },
  B: { motion: { unit: "word", direction: "back", big: true }, kind: "exclusive" },
  e: { motion: { unit: "word_end", direction: "forward", big: false }, kind: "inclusive" },
  E: { motion: { unit: "word_end", direction: "forward", big: true }, kind: "inclusive" },
  ge: { motion: { unit: "word_end", direction: "back", big: false }, kind: "inclusive" },
  gE: { motion: { unit: "word_end", direction: "back", big: true }, kind: "inclusive" },
};

// Steps of one motion, never against its direction and stopping where it stops.
// `h` and `l` by whole characters, within the row. `move_once` steps by UTF-16 unit and would stop inside an emoji.
function walk_chars(text: string, from: number, count: number, forward: boolean): number {
  let at = from;
  for (let step = 0; step < count; step++) {
    const next = forward ? advance_in_row(text, at, 1) : at > row_start(text, at) ? char_start(text, at - 1) : at;
    if (next === at || (forward && next >= row_end(text, at))) break;
    at = next;
  }
  return at;
}

function walk(text: string, from: number, motion: TextMotion, count: number): number {
  let at = from;
  for (let step = 0; step < count; step++) {
    const next = move_once(text, at, motion);
    const moved = motion.direction === "forward" ? Math.max(next, at) : Math.min(next, at);
    if (moved === at) break;
    at = moved;
  }
  return at;
}

// `w` found no further word: the text ends first. `text_motion` then stops on the last character, which an operator must also take. Blanks alone on a later row are not part of the word, so the row limit decides there.
function ran_off_the_end(text: string, from: number, next: number, big: boolean): boolean {
  if (next === from) return true;
  if (next !== text.length - 1) return false;
  const own = char_class(text, next, big);
  if (own === 0 && row_of(text, next) > row_of(text, from)) return false;
  return own === 0 || (own > 0 && char_class(text, next - 1, big) === own);
}

// `dw` and `cw` on a blank. The text up to the next word, but never across a line break after the last word: a count of words ends at the end of that word's line.
function word_under_operator(c: MotionContext, motion: TextMotion): Reach {
  let from = c.caret;
  let at = c.caret;
  for (let step = 0; step < (c.count ?? 1); step++) {
    const next = move_once(c.text, at, motion);
    if (ran_off_the_end(c.text, at, next, motion.big)) return { target: c.text.length, kind: "exclusive", whole: true };
    from = at;
    at = next;
  }
  if (row_of(c.text, at) <= row_of(c.text, from)) return { target: at, kind: "exclusive", whole: true };
  // From an empty row the word is the row break itself, so the generic rule for a motion that ends in column 0 decides, and it deletes the row.
  if (row_end(c.text, from) === row_start(c.text, from)) return { target: row_start(c.text, at), kind: "exclusive" };
  return { target: row_end(c.text, from), kind: "exclusive", whole: true };
}

// `cw` on a word acts as `ce`: it stops at the end of the word and keeps the blanks after it. On the last character of a word the first step stays.
function change_word(c: MotionContext, big: boolean): Reach {
  const motion: TextMotion = { unit: "word_end", direction: "forward", big };
  const own = char_class(c.text, c.caret, big);
  const at_word_end = c.caret + 1 >= c.text.length || char_class(c.text, c.caret + 1, big) !== own;
  const count = c.count ?? 1;
  const target = walk(c.text, c.caret, motion, at_word_end ? count - 1 : count);
  return { target, kind: "inclusive", whole: true };
}

function vertical(c: MotionContext, delta: number): Reach | undefined {
  const row = row_of(c.text, c.caret);
  const next_row = Math.max(0, Math.min(row_count(c.text) - 1, row + delta));
  if (next_row === row) return undefined;
  const col = c.want && c.want.caret === c.caret ? c.want.col : c.caret - row_start(c.text, c.caret);
  const start = start_of_row(c.text, next_row);
  const length = row_end(c.text, start) - start;
  return { target: length === 0 ? start : start + Math.min(col, length - 1), kind: "linewise", want_col: col };
}

// A till find stops next to its match. A stop that lands inside an emoji, before a match or after a two-unit target, moves to the whole character, and a repeat compares those aligned stops. `text_motion.ts` compares the raw ones.
function till_by_character(line: string, from: number, find: CharFind, count: number, again: boolean): number | undefined {
  const forward = find.direction === "forward";
  let remaining = count;
  let match = forward ? line.indexOf(find.char, from + 1) : from > 0 ? line.lastIndexOf(find.char, from - 1) : -1;
  while (match >= 0) {
    const stop = forward ? char_start(line, match - 1) : after_char(line, match);
    if (!(again && stop === from) && --remaining === 0) return stop;
    match = forward ? line.indexOf(find.char, match + 1) : match > 0 ? line.lastIndexOf(find.char, match - 1) : -1;
  }
  return undefined;
}

const HALF_OF_A_PAIR = /[\ud800-\udfff]/;

function find_on_row(c: MotionContext, find: CharFind, again: boolean): Reach | undefined {
  const start = row_start(c.text, c.caret);
  const line = c.text.slice(start, row_end(c.text, c.caret));
  if (find.till && (find.char.length > 1 || HALF_OF_A_PAIR.test(line))) {
    const stop = till_by_character(line, c.caret - start, find, c.count ?? 1, again);
    return stop === undefined ? undefined : { target: start + stop, kind: find.direction === "forward" ? "inclusive" : "exclusive" };
  }
  const hit = find_char_hit(line, c.caret - start, find, c.count ?? 1, again);
  if (!hit) return undefined;
  return { target: start + hit.caret, kind: find.direction === "forward" ? "inclusive" : "exclusive" };
}

// Undefined when the motion has nowhere to go.
export function reach(spec: MotionSpec, c: MotionContext): Reach | undefined {
  if ("find" in spec) return find_on_row(c, spec.find, spec.again);
  const count = c.count ?? 1;
  const { text, caret } = c;
  switch (spec.key) {
    case "h": {
      const target = walk_chars(text, caret, count, false);
      return target === caret ? undefined : { target, kind: "exclusive" };
    }
    case "l": {
      // Under an operator `l` may take the last character of the line, which a plain `l` never rests on.
      if (c.operator) return { target: advance_in_row(text, caret, count), kind: "exclusive" };
      const target = walk_chars(text, caret, count, true);
      return target === caret ? undefined : { target, kind: "exclusive" };
    }
    case "j":
      return vertical(c, count);
    case "k":
      return vertical(c, -count);
    case "0":
      return { target: row_start(text, caret), kind: "exclusive" };
    case "^":
      return { target: first_non_blank_in_row(text, caret), kind: "exclusive" };
    case "$": {
      const row = Math.min(row_of(text, caret) + count - 1, row_count(text) - 1);
      return { target: row_last(text, start_of_row(text, row)), kind: "inclusive", want_col: Infinity };
    }
    case "gg":
    case "G": {
      const rows = row_count(text);
      const row = c.count === undefined ? (spec.key === "gg" ? 0 : rows - 1) : Math.min(c.count, rows) - 1;
      return { target: first_non_blank_in_row(text, start_of_row(text, row)), kind: "linewise" };
    }
  }
  const word = WORDS[spec.key];
  if (!word) return undefined;
  if (c.operator === "c" && (spec.key === "w" || spec.key === "W") && caret < text.length && char_class(text, caret, word.motion.big) > 0) return change_word(c, word.motion.big);
  if (c.operator && (spec.key === "w" || spec.key === "W")) return word_under_operator(c, word.motion);
  const target = walk(text, caret, word.motion, count);
  // An operator on the last character of the text still takes it: `de` there deletes the character.
  if (target === caret) return c.operator && word.motion.unit === "word_end" && word.motion.direction === "forward" ? { target, kind: word.kind } : undefined;
  return { target, kind: word.kind };
}
