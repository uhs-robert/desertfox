// The launch video's cuts (demo_trim.mjs): which spans of the take each cut keeps, and what the band shows on each frame.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";

// The .mjs modules carry no types, so they load through a dynamic import.
const load = (name: string) => import(join(import.meta.dirname, name));
const { cut_filter, join_commands, plan_cut, shift_clock } = await load("demo_trim.mjs");
const { band_states, key_rows } = await load("demo_band.mjs");
const { beats } = await load("demo_beats.mjs");

const FRAME_RATE = 24;
type Row = { name: string; start_s: number; end_s: number; caption: string | null; short_cut: boolean; needs_theme: boolean; credit: string | null; title: { name: string } | null; phrase: string };
type Filmed = { name: string; start_s: number; end_s?: number };
type Press = { at_s: number; label: string };
type Text = { text: string; start_frame: number; end_frame: number };

const row = (name: string, start_s: number, end_s: number, caption: string | null, short_cut: boolean, more: Partial<Row> = {}): Row => ({ name, start_s, end_s, caption, short_cut, needs_theme: false, credit: null, title: null, phrase: name, ...more });
const ROWS = [
  row("task_walk", 0, 2, "Move it", true, { phrase: "walk" }),
  row("task_walk_more", 2, 4, "Move it", false, { phrase: "walk" }),
  row("task_hold", 4, 5, null, false, { title: { name: "Name" } }),
  row("looks_theme", 5, 7, "Own look", false, { needs_theme: true, credit: "Theme: Name" }),
  row("vim_escape", 7, 9, "Vim", true),
  row("end_card", 9, 13, null, true),
];
const FILMED: Filmed[] = [
  { name: "task_walk", start_s: 10, end_s: 13 },
  { name: "task_walk_more", start_s: 13, end_s: 15 },
  { name: "task_hold", start_s: 15, end_s: 20 },
  { name: "looks_theme", start_s: 20, end_s: 23 },
  { name: "vim_escape", start_s: 23, end_s: 26 },
];
const PRESSES: Press[] = [{ at_s: 11, label: "l" }, { at_s: 14, label: "l" }, { at_s: 24, label: "Esc" }];
const take = (filmed = FILMED) => ({ key_presses: PRESSES, beats: filmed });
const in_seconds = (texts: Text[]) => texts.map(({ text, start_frame, end_frame }) => [text, start_frame / FRAME_RATE, end_frame / FRAME_RATE]);

test("the main cut keeps every beat whole but cuts a hold to its target length", () => {
  const plan = plan_cut(take(), ROWS, { short: false });
  assert.deepEqual(plan.runs.map((run: { start_frame: number; end_frame: number }) => [run.start_frame / FRAME_RATE, run.end_frame / FRAME_RATE]), [[10, 16], [20, 26]]);
  assert.equal(plan.seconds, 6 + 6 + 4);
});

test("the short cut keeps the rows marked for it and moves their keys and captions", () => {
  const plan = plan_cut(take(), ROWS, { short: true });
  assert.deepEqual(plan.phrases.flatMap((phrase: { key_presses: { label: string; frame: number }[] }) => phrase.key_presses.map(({ label, frame }) => [label, frame / FRAME_RATE])), [["l", 1], ["Esc", 4]]);
  assert.deepEqual(in_seconds(plan.captions), [["Move it", 0, 3], ["Vim", 3, 6]]);
});

test("neighbouring beats share a caption and the keys of a phrase without a break", () => {
  const plan = plan_cut(take(), ROWS, { short: false });
  assert.deepEqual(in_seconds(plan.captions)[0], ["Move it", 0, 5]);
  const { keys } = band_states(plan)[4.5 * FRAME_RATE];
  assert.deepEqual(keys, [{ label: "l", count: 2, opacity: 1 }]);
});

test("the title takes the place of the keys and the caption", () => {
  const states = band_states(plan_cut(take(), ROWS, { short: false }));
  assert.deepEqual(states[5.5 * FRAME_RATE], { title: { name: "Name" }, title_opacity: 1 });
  assert.deepEqual(states[6 * FRAME_RATE + 10], { keys: [], caption: "Own look", caption_opacity: 1, credit: "Theme: Name" });
});

test("a take without the Firefox theme leaves out its beat and its credit", () => {
  const plan = plan_cut(take(FILMED.filter((beat) => beat.name !== "looks_theme")), ROWS, { short: false });
  assert.deepEqual(plan.captions.map((caption: Text) => caption.text), ["Move it", "Vim"]);
  assert.deepEqual(plan.credits, []);
  assert.deepEqual(in_seconds(plan_cut(take(), ROWS, { short: false }).credits), [["Theme: Name", 6, 9]]);
});

test("a key at the very start of a beat that begins between two frames stays in that beat", () => {
  const filmed = [{ name: "task_walk", start_s: 10.03, end_s: 12.99 }, ...FILMED.slice(1)];
  const plan = plan_cut({ key_presses: [{ at_s: 10.031, label: "l" }], beats: filmed }, ROWS, { short: true });
  assert.deepEqual(plan.phrases[0].key_presses, [{ label: "l", grows_label: false, frame: 0 }]);
});

test("a take with a missing, unfinished or unlisted beat is refused", () => {
  assert.throws(() => plan_cut(take(FILMED.slice(0, -1)), ROWS, { short: false }), /vim_escape/);
  assert.throws(() => plan_cut(take([...FILMED.slice(0, -1), { name: "vim_escape", start_s: 23 }]), ROWS, { short: false }), /vim_escape/);
  assert.throws(() => plan_cut(take([...FILMED, { name: "vim_typo", start_s: 26, end_s: 27 }]), ROWS, { short: false }), /vim_typo/);
});

test("times move back by the length the film lacks, and never below zero", () => {
  const shifted = shift_clock({ film_seconds: 30, key_presses: PRESSES, beats: [{ name: "task_walk", start_s: 0.2, end_s: 13 }] }, 29.5);
  assert.equal(shifted.key_presses[0].at_s, 10.5);
  assert.deepEqual(shifted.beats, [{ name: "task_walk", start_s: 0, end_s: 12.5 }]);
  assert.equal(shift_clock({ film_seconds: 30, key_presses: [], beats: [] }, 30.4).offset_s, 0);
});

test("the real beat list cuts a take filmed at its own times", () => {
  const filmed = beats.filter((each: Row) => each.name !== "end_card");
  const main = plan_cut({ key_presses: [], beats: filmed }, beats, { short: false });
  const short = plan_cut({ key_presses: [], beats: filmed }, beats, { short: true });
  const task_s = beats.filter((each: Row) => each.name.startsWith("task_")).at(-1).end_s;
  assert.ok(task_s >= 15 && task_s <= 16.5, `task ${task_s}`);
  assert.ok(main.seconds >= 52 && main.seconds <= 60, `main ${main.seconds}`);
  assert.ok(short.seconds >= 28 && short.seconds <= 32, `short ${short.seconds}`);
});

test("the cut's filter stacks the band under the browser and appends the end card", () => {
  const filter = cut_filter(plan_cut(take(), ROWS, { short: true }));
  assert.match(filter, /split=2\[s0\]\[s1\];/);
  assert.match(filter, /\[browser\]\[band\]vstack/);
  assert.match(filter, /\[body\]\[card\]concat=n=2:v=1:a=0\[out\]$/);
});

test("typed text is one key that grows, and a repeated key counts up", () => {
  const rows = key_rows([{ frame: 1, label: "I" }, { frame: 2, label: "-" }, { frame: 3, label: "- [", grows_label: true }, { frame: 4, label: "Esc" }, { frame: 5, label: "Esc" }]);
  assert.deepEqual(rows.map((keys: { label: string; count: number }[]) => keys.map(({ label, count }) => `${label} ${count}`)), [["I 1"], ["I 1", "- 1"], ["I 1", "- [ 1"], ["I 1", "- [ 1", "Esc 1"], ["I 1", "- [ 1", "Esc 2"]]);
});

test("the keys of one command are joined, and a take that does not match the list is refused", () => {
  const presses = [{ label: "," }, { label: "f" }, { label: "a" }, { label: "b" }, { label: "br", grows_label: true }, { label: "f" }];
  const joined = join_commands(presses, [3, 1, 1], "pages").map((press: { joins_command?: boolean }) => press.joins_command ?? false);
  assert.deepEqual(joined, [false, true, true, false, false, false]);
  assert.throws(() => join_commands(presses, [3, 1], "pages"), /pages/);
  const phrase = { text: "pages", start_frame: 0, end_frame: 1, key_presses: [{ label: ",", frame: 0 }, { label: "f", frame: 0, joins_command: true }] };
  const [state] = band_states({ frame_count: 1, phrases: [phrase], captions: [], credits: [], titles: [] });
  assert.deepEqual(state.keys.map((key: { joins_command?: boolean }) => key.joins_command ?? false), [false, true]);
});
