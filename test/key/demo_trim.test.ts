// The launch video's cuts (demo_trim.mjs): which spans of the take each cut keeps, and where its keys and captions land.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

// The .mjs modules carry no types, so they load through a dynamic import.
const load = (name: string) => import(join(import.meta.dirname, name));
const { cut_filter, plan_cut, shift_clock } = await load("demo_trim.mjs");
const { overlay_filter } = await load("demo_post.mjs");
const { beats } = await load("demo_beats.mjs");

type Row = { name: string; shot: string; start_s: number; end_s: number; caption: string | null; short_cut: boolean; needs_theme: boolean; credit: string | null };
type Filmed = { name: string; start_s: number; end_s?: number };
type Press = { at_s: number; label: string };

const row = (name: string, start_s: number, end_s: number, caption: string | null, short_cut: boolean, theme: Partial<Row> = {}): Row => ({ name, shot: name.split("_")[0]!, start_s, end_s, caption, short_cut, needs_theme: false, credit: null, ...theme });
const ROWS = [
  row("opener_walk", 0, 2, "Move it", true),
  row("opener_walk_more", 2, 4, "Move it", false),
  row("opener_hold", 4, 5, null, false),
  row("looks_theme", 5, 7, "Own look", false, { needs_theme: true, credit: "Theme: Name" }),
  row("vim_escape", 7, 9, "Vim", true),
  row("end_card", 9, 13, "Name: promise", true),
];
const FILMED: Filmed[] = [
  { name: "opener_walk", start_s: 10, end_s: 13 },
  { name: "opener_walk_more", start_s: 13, end_s: 15 },
  { name: "opener_hold", start_s: 15, end_s: 20 },
  { name: "looks_theme", start_s: 20, end_s: 23 },
  { name: "vim_escape", start_s: 23, end_s: 26 },
];
const PRESSES: Press[] = [{ at_s: 11, label: "l" }, { at_s: 14, label: "j" }, { at_s: 24, label: "Esc" }];
const take = (filmed = FILMED) => ({ key_presses: PRESSES, beats: filmed });

test("the main cut keeps every beat whole but cuts a hold to its target length", () => {
  const plan = plan_cut(take(), ROWS, { short: false });
  assert.deepEqual(plan.runs.map((run: { start_s: number; end_s: number }) => [run.start_s, run.end_s]), [[10, 16], [20, 26]]);
  assert.equal(plan.seconds, 6 + 6 + 4);
});

test("the short cut keeps the rows marked for it and moves their keys and captions", () => {
  const plan = plan_cut(take(), ROWS, { short: true });
  assert.deepEqual(plan.runs.flatMap((run: { key_presses: Press[] }) => run.key_presses), [{ label: "l", beat: "opener_walk", at_s: 1 }, { label: "Esc", beat: "vim_escape", at_s: 4 }]);
  assert.deepEqual(plan.captions, [{ text: "Move it", shot: "opener", start_s: 0, end_s: 3 }, { text: "Vim", shot: "vim", start_s: 3, end_s: 6 }]);
});

test("neighbouring beats with one caption show it without a break", () => {
  const plan = plan_cut(take(), ROWS, { short: false });
  assert.deepEqual(plan.captions[0], { text: "Move it", shot: "opener", start_s: 0, end_s: 5 });
});

test("a take without the Firefox theme leaves out its beat and its credit", () => {
  const plan = plan_cut(take(FILMED.filter((beat) => beat.name !== "looks_theme")), ROWS, { short: false });
  assert.deepEqual(plan.captions.map((caption: { text: string }) => caption.text), ["Move it", "Vim"]);
  assert.deepEqual(plan.credits, []);
  assert.deepEqual(plan_cut(take(), ROWS, { short: false }).credits, [{ text: "Theme: Name", start_s: 6, end_s: 9 }]);
});

test("beats that end between two frames are cut on whole frames, so the texts stay with the picture", () => {
  const filmed = [{ name: "opener_walk", start_s: 10.03, end_s: 12.99 }, ...FILMED.slice(1)];
  const plan = plan_cut({ key_presses: [{ at_s: 10.031, label: "l" }], beats: filmed }, ROWS, { short: true });
  assert.deepEqual(plan.runs[0].key_presses, [{ label: "l", beat: "opener_walk", at_s: 0 }], "a key at the very start of a beat stays in it");
  const frames = plan.runs.flatMap((run: { start_s: number; end_s: number; cut_end_s: number }) => [run.start_s, run.end_s, run.cut_end_s]).map((time_s: number) => time_s * 24);
  for (const frame of frames) assert.ok(Math.abs(frame - Math.round(frame)) < 1e-6, `${frame} is no whole frame`);
});

test("a take with a missing, unfinished or unlisted beat is refused", () => {
  assert.throws(() => plan_cut(take(FILMED.slice(0, -1)), ROWS, { short: false }), /vim_escape/);
  assert.throws(() => plan_cut(take([...FILMED.slice(0, -1), { name: "vim_escape", start_s: 23 }]), ROWS, { short: false }), /vim_escape/);
  assert.throws(() => plan_cut(take([...FILMED, { name: "vim_typo", start_s: 26, end_s: 27 }]), ROWS, { short: false }), /vim_typo/);
});

test("times move back by the length the film lacks, and never below zero", () => {
  const shifted = shift_clock({ film_seconds: 30, key_presses: PRESSES, beats: [{ name: "opener_walk", start_s: 0.2, end_s: 13 }] }, 29.5);
  assert.equal(shifted.key_presses[0].at_s, 10.5);
  assert.deepEqual(shifted.beats, [{ name: "opener_walk", start_s: 0, end_s: 12.5 }]);
  assert.equal(shift_clock({ film_seconds: 30, key_presses: [], beats: [] }, 30.4).offset_s, 0);
});

test("the real beat list cuts a take filmed at its own times", () => {
  const filmed = beats.filter((each: Row) => each.name !== "end_card");
  const main = plan_cut({ key_presses: [], beats: filmed }, beats, { short: false });
  const short = plan_cut({ key_presses: [], beats: filmed }, beats, { short: true });
  const intro_s = beats.filter((each: Row) => each.name.endsWith("_fast")).at(-1).end_s;
  assert.ok(intro_s >= 14.5 && intro_s <= 15.5, `intro ${intro_s}`);
  assert.ok(main.seconds >= 68 && main.seconds <= 73, `main ${main.seconds}`);
  assert.ok(short.seconds >= 29 && short.seconds <= 31, `short ${short.seconds}`);
});

test("the cut's filter draws keys and captions and appends the end card", () => {
  const work_dir = mkdtempSync(join(tmpdir(), "desertfox-trim-test-"));
  try {
    const filter = cut_filter(plan_cut(take(), ROWS, { short: true }), work_dir);
    assert.match(filter, /split=2\[s0\]\[s1\];/);
    assert.match(filter, /concat=n=2:v=1:a=0,drawtext/);
    assert.match(filter, /\[body\]\[card\]concat=n=2:v=1:a=0\[out\]$/);
    assert.equal(readFileSync(join(work_dir, "end_card_1.txt"), "utf8"), "promise");
  } finally {
    rmSync(work_dir, { recursive: true, force: true });
  }
});

test("typed text shows as one label that grows", () => {
  const work_dir = mkdtempSync(join(tmpdir(), "desertfox-trim-test-"));
  try {
    overlay_filter([{ at_s: 1, label: "I" }, { at_s: 1.2, label: "-" }, { at_s: 1.3, label: "- [", grows_label: true }, { at_s: 1.6, label: "Esc" }], work_dir);
    assert.deepEqual([0, 1, 2, 3].map((index) => readFileSync(join(work_dir, `overlay_${index}.txt`), "utf8")), ["I", "I -", "I - [", "I - [ Esc"]);
  } finally {
    rmSync(work_dir, { recursive: true, force: true });
  }
});

test("the README demo's key overlay stays in the top right corner", () => {
  const work_dir = mkdtempSync(join(tmpdir(), "desertfox-trim-test-"));
  try {
    const filter = overlay_filter([{ at_s: 1, label: "f" }], work_dir);
    assert.equal(filter, `drawtext=textfile=${join(work_dir, "overlay_0.txt")}:expansion=none:fontfile=${process.env.DEMO_FONT ?? "/usr/share/fonts/TTF/DejaVuSansMono.ttf"}:fontsize=26:fontcolor=white:box=1:boxcolor=black@0.7:boxborderw=10:x=w-tw-28:y=104:enable='gte(t,1.000)*lt(t,2.200)'`);
  } finally {
    rmSync(work_dir, { recursive: true, force: true });
  }
});
