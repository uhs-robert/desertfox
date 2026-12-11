// Cuts the short cut, Cut A and Cut B out of the full take, as launch/posts/video-shot-list.md describes them.
// Usage: node test/key/demo_trim.mjs <dir with take.mp4 and take.json>. The cuts land in the same folder.
// A cut is whole beats from the same film, joined in order. No beat is cut inside and nothing is sped up.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

// The short cut is the first 45 to 60 seconds. The rebind beat stays in only while it runs no longer than this.
export const SHORT_CUT_REBIND_MAX_S = 10;
const SHORT_CUT_BEATS = ["item_ddg", "item_brave", "board", "slider", "which_key", "hints", "cmdline"];
const CUT_BEATS = {
  cut_a: ["item_ddg", "item_brave", "board", "grammar", "caret", "neovim"],
  cut_b: ["shell", "cmdline", "item_ddg", "item_brave", "board", "neovim"],
};

const beat_named = (beats, name) => {
  const beat = beats.find((each) => each.name === name);
  if (!beat || beat.end_s === undefined) throw new Error(`the take has no finished beat "${name}"`);
  return beat;
};

// Every cut as a list of [start_s, end_s] segments in the film.
export function plan_cuts(beats) {
  const rebind = beat_named(beats, "rebind");
  const short_names = rebind.end_s - rebind.start_s <= SHORT_CUT_REBIND_MAX_S ? [...SHORT_CUT_BEATS, "rebind"] : SHORT_CUT_BEATS;
  const segments_of = (names) => names.map((name) => beat_named(beats, name)).map((beat) => [beat.start_s, beat.end_s]);
  // The short cut is one run from the start of the film, so it holds the beats between as they play.
  const short_end_s = beat_named(beats, short_names.at(-1)).end_s;
  return { short_cut: [[0, short_end_s]], cut_a: segments_of(CUT_BEATS.cut_a), cut_b: segments_of(CUT_BEATS.cut_b) };
}

export function trim_filter(segments) {
  const trims = segments.map(([start_s, end_s], index) => `[0:v]trim=start=${start_s.toFixed(3)}:end=${end_s.toFixed(3)},setpts=PTS-STARTPTS[v${index}]`);
  if (segments.length === 1) return { filter: trims[0].replace("[v0]", "[out]"), map: "[out]" };
  return { filter: `${trims.join(";")};${segments.map((_, index) => `[v${index}]`).join("")}concat=n=${segments.length}:v=1:a=0[out]`, map: "[out]" };
}

function main(dir) {
  const { beats } = JSON.parse(readFileSync(join(dir, "take.json"), "utf8"));
  for (const [name, segments] of Object.entries(plan_cuts(beats))) {
    const { filter, map } = trim_filter(segments);
    const out_path = join(dir, `${name}.mp4`);
    const result = spawnSync("ffmpeg", ["-y", "-v", "error", "-i", join(dir, "take.mp4"), "-filter_complex", filter, "-map", map, "-c:v", "libx264", "-crf", "18", "-preset", "medium", "-pix_fmt", "yuv420p", "-movflags", "+faststart", out_path], { encoding: "utf8" });
    if (result.status !== 0) throw new Error(`ffmpeg failed for ${name}: ${result.stderr}`);
    const seconds = segments.reduce((total, [start_s, end_s]) => total + end_s - start_s, 0);
    console.log(`${name}: ${seconds.toFixed(1)} s from ${segments.length} segment(s) -> ${out_path}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv[2]);
