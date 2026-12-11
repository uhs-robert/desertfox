// The cut plan of demo_trim.mjs: whole beats only, the short cut drops a long rebind beat.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";

// The .mjs modules carry no types, so they load through a dynamic import.
const { plan_cuts, trim_filter } = await import(join(import.meta.dirname, "demo_trim.mjs"));

const NAMES = ["item_ddg", "item_brave", "board", "slider", "which_key", "hints", "cmdline", "rebind", "form_fill", "caret", "grammar", "tab_finder", "theme", "neovim", "shell"];
const beats_with_rebind = (rebind_seconds: number) => {
  let at_s = 0;
  return NAMES.map((name) => {
    const length_s = name === "rebind" ? rebind_seconds : 10;
    const beat = { name, start_s: at_s, end_s: at_s + length_s };
    at_s += length_s;
    return beat;
  });
};

test("the short cut ends before a rebind beat longer than ten seconds", () => {
  const plan = plan_cuts(beats_with_rebind(30));
  assert.deepEqual(plan.short_cut, [[0, 70]]);
});

test("the short cut keeps a rebind beat of ten seconds or less", () => {
  const plan = plan_cuts(beats_with_rebind(8));
  assert.deepEqual(plan.short_cut, [[0, 78]]);
});

test("Cut A and Cut B hold whole beats in the order of the shot list", () => {
  const plan = plan_cuts(beats_with_rebind(30));
  assert.equal(plan.cut_a.length, 6);
  assert.deepEqual(plan.cut_a[0], [0, 10]);
  assert.deepEqual(plan.cut_b[0], [160, 170]);
});

test("a take with an unfinished beat is refused", () => {
  const beats = beats_with_rebind(30);
  delete (beats.find((beat) => beat.name === "shell") as { end_s?: number }).end_s;
  assert.throws(() => plan_cuts(beats), /shell/);
});

test("one segment trims, several segments join", () => {
  assert.match(trim_filter([[0, 5]]).filter, /trim=start=0.000:end=5.000.*\[out\]$/);
  assert.match(trim_filter([[0, 5], [8, 9]]).filter, /concat=n=2:v=1:a=0\[out\]$/);
});
