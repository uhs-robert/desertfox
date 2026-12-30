// Random vim commands, pastes, bolds and undos of the page over a modeled history, then random `u` and `<C-r>`. The model knows at which depth of the page's history each command began and ended, so it can tell a walk that stops inside a command or goes too far.
//
// The letters repeat on purpose, so a few walks cannot be told apart by their texts and end in the wrong place. The ceilings hold the search to the numbers it had when they were set. A change to `walk_place` can raise one number and lower another: compare all of them before you move a ceiling.

import assert from "node:assert/strict";
import { test } from "node:test";
import { open_undo_page } from "../support/undo_page.ts";
import type { PageKind } from "../support/undo_page.ts";

const ROUNDS = 1000;
const SEEDS = [3, 8];
const WALKS = 14;
type Tally = { walks: number; stops_inside: number; too_far: number; wrong_message: number };

const COMMANDS = ["x", "x", "dw", "iab", "Ac", "Ad", "Ae", "cwfg", "Rxy", "Rpq<Backspace>", "Rk<Backspace><Backspace>mn", "0Rst", ".", "ARROW", "ARROW", "PASTE", "NATIVE UNDO"];

function random_from(seed: number) {
  let state = seed % 2147483647 || 1;
  const below = (count: number): number => (state = (state * 48271) % 2147483647) % count;
  // The first numbers of near seeds are alike.
  for (let skip = 0; skip < 3; skip++) below(9);
  return { below, pick: <Item>(list: readonly Item[]): Item => list[below(list.length)]! };
}

async function run_round(kind: PageKind, seed: number, tally: Tally): Promise<void> {
  const { below, pick } = random_from(seed);
  const it = open_undo_page(kind, pick(["", "abc def", "aa a"]));
  const has_formats = kind === "bare" || kind === "editor";
  const commands = has_formats ? [...COMMANDS, "BOLD", "BOLD"] : [...COMMANDS, "x", "Af"];
  // The depths at which a command began or ended, and those that only an arrow key or the page's own undo made, where a whole command can go past.
  let bounds = new Set([0]);
  const soft = new Set<number>();
  // A new step ends the history that was left to redo, with all that was known of its depths.
  const cut_at = (depth: number): void => {
    bounds = new Set([...bounds].filter((bound) => bound <= depth));
    for (const bound of soft) if (bound > depth) soft.delete(bound);
  };

  const edit = async (): Promise<void> => {
    const command = pick(commands);
    const before = it.depth();
    Object.assign(it.page, { made_step: false, joined_older: false, mark: before });
    if (!below(2)) it.pause();
    else if (kind === "editor" || kind === "code") it.page.is_fast = true;
    if (command === "NATIVE UNDO") {
      it.native_undo();
      if (!bounds.has(it.depth())) soft.add(it.depth());
    } else if (command === "PASTE") {
      it.paste(pick(["P", "Q"]));
      cut_at(before);
    } else if (command === "BOLD") {
      it.bold();
      cut_at(before);
    } else {
      const [first, last] = command === "ARROW" ? ["im", "n"] : [command, ""];
      await it.press(first);
      if (it.page.made_step) cut_at(before);
      if (it.page.joined_older) bounds.delete(before);
      // A command begins there now, whatever made the depth before.
      else if (it.page.made_step) soft.delete(before);
      if (last) {
        if (!bounds.has(it.depth())) soft.add(it.depth());
        bounds.add(it.depth());
        it.press_left();
        await it.press(last);
      }
      if (/[iAR]|cw/.test(first)) await it.press("<Escape>");
    }
    bounds.add(it.depth());
  };

  for (let count = 3 + below(5); count > 0; count--) await edit();
  for (let count = 0; count < WALKS; count++) {
    if (count && !below(8)) await edit();
    const is_undo = !!below(2);
    const was = it.depth();
    const end = was + it.left_to_redo();
    const next_of = (depths: number[]): number | undefined => (is_undo ? depths.filter((depth) => depth < was && !it.is_same_place(depth, was)).sort((a, b) => b - a)[0] : depths.filter((depth) => depth > was && depth <= end && !it.is_same_place(depth, was)).sort((a, b) => a - b)[0]);
    const goal = next_of([...bounds]);
    const whole_command = next_of([...bounds].filter((depth) => !soft.has(depth)));
    const { ok } = await it.press(is_undo ? "u" : "<C-r>");
    const now = it.depth();
    tally.walks++;
    if (ok === it.is_same_place(now, was)) tally.wrong_message++;
    if (it.is_same_place(now, goal ?? was) || (whole_command !== undefined && it.is_same_place(now, whole_command))) continue;
    if (goal !== undefined && (is_undo ? now > goal : now < goal)) tally.stops_inside++;
    else tally.too_far++;
    // The history is out of step from here on, and the next walks would count the same mistake again.
    return;
  }
}

// One walk in a hundred for an editor, whose merges leave less to go by, and far fewer where the browser keeps the history.
const CEILINGS: Record<PageKind, Omit<Tally, "walks">> = {
  field: { stops_inside: 80, too_far: 5, wrong_message: 0 },
  bare: { stops_inside: 65, too_far: 5, wrong_message: 0 },
  editor: { stops_inside: 215, too_far: 50, wrong_message: 5 },
  code: { stops_inside: 250, too_far: 70, wrong_message: 0 },
};

for (const [kind, ceiling] of Object.entries(CEILINGS) as [PageKind, Omit<Tally, "walks">][]) {
  test(`random walks in a ${kind} box stay under their ceiling of wrong ends`, async () => {
    const tally: Tally = { walks: 0, stops_inside: 0, too_far: 0, wrong_message: 0 };
    for (const seed of SEEDS) for (let round = 0; round < ROUNDS; round++) await run_round(kind, seed * 100_003 + round * 7919, tally);
    if (process.env.SHOW_TALLY) console.log(kind, tally);
    assert.ok(tally.walks > ROUNDS * SEEDS.length * WALKS * 0.8, `only ${tally.walks} walks`);
    for (const key of ["stops_inside", "too_far", "wrong_message"] as const) assert.ok(tally[key] <= ceiling[key], `${key}: ${tally[key]} of ${tally.walks} walks, over ${ceiling[key]}`);
  });
}
