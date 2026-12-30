// Cuts the launch video's main and short cuts from one take and draws the key strip, the captions and the end card on them.
// Usage: node test/key/demo_trim.mjs <dir with take.mkv and film.json>. main.mp4 and short.mp4 land in the same folder.
// Beat order, captions and what the short cut keeps come from demo_beats.mjs. Nothing is sped up: only a beat named *_hold is shortened.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { beats } from "./demo_beats.mjs";
import { FRAME, FRAME_RATE, caption_filter, credit_filter, end_card_source, overlay_filter, strip_style_of } from "./demo_post.mjs";

const CUTS = [{ name: "main", short: false }, { name: "short", short: true }];
const END_CARD = "end_card";
// Beat edges this close are one unbroken run of the film.
const SAME_EDGE_S = 0.001;

// The take's clock starts when the recorder is spawned, and the film only at its first frame, so every time reads late by the difference in length.
export function shift_clock({ film_seconds, key_presses, beats: filmed }, film_length_s) {
  const offset_s = Math.max(0, film_seconds - film_length_s);
  const shift = (time_s) => Math.max(0, time_s - offset_s);
  return {
    offset_s,
    key_presses: key_presses.map((press) => ({ ...press, at_s: shift(press.at_s) })),
    beats: filmed.map((beat) => ({ ...beat, start_s: shift(beat.start_s), end_s: beat.end_s === undefined ? undefined : shift(beat.end_s) })),
  };
}

// The cut is made of whole frames, so its edges lie on them. Off them, each run would lose part of a frame and the drawn texts would drift behind the picture.
const on_frame = (time_s) => Math.round(time_s * FRAME_RATE) / FRAME_RATE;
// A trim edge a little before its frame, so rounding never drops that frame.
const TRIM_EARLY_S = 0.005;

// The rows a cut keeps, each with the span of the take it shows.
function kept_spans(filmed, rows, short) {
  const unknown = filmed.filter((beat) => !rows.some((row) => row.name === beat.name));
  if (unknown.length) throw new Error(`demo_beats.mjs has no beat ${unknown.map((beat) => `"${beat.name}"`).join(", ")}`);
  const is_filmed = (row) => filmed.some((beat) => beat.name === row.name);
  // A take without the Firefox theme lacks the beats that show it.
  const wanted = rows.filter((row) => row.name !== END_CARD && (!short || row.short_cut) && (!row.needs_theme || is_filmed(row)));
  let previous_end_s = 0;
  return wanted.map((row) => {
    const beat = filmed.find((each) => each.name === row.name);
    if (beat?.end_s === undefined) throw new Error(`the take has no finished beat "${row.name}"`);
    if (beat.start_s < previous_end_s - SAME_EDGE_S) throw new Error(`the take filmed "${row.name}" out of order`);
    previous_end_s = beat.end_s;
    const end_s = row.name.endsWith("_hold") ? Math.min(beat.end_s, beat.start_s + row.end_s - row.start_s) : beat.end_s;
    return { name: row.name, shot: row.shot, start_s: on_frame(beat.start_s), end_s: on_frame(end_s), caption: row.caption, credit: row.credit };
  });
}

// One cut: the unbroken runs of the take to join, each with its presses, then the captions, the credits and the end card. All times but a run's own edges are times in the cut.
export function plan_cut({ key_presses, beats: filmed }, rows, { short }) {
  const runs = [];
  const captions = [];
  const credits = [];
  let at_s = 0;
  for (const span of kept_spans(filmed, rows, short)) {
    const length_s = span.end_s - span.start_s;
    const run = runs.at(-1);
    const joins = run && Math.abs(run.end_s - span.start_s) < SAME_EDGE_S;
    const presses = key_presses.filter((press) => on_frame(press.at_s) >= span.start_s && on_frame(press.at_s) < span.end_s).map((press) => ({ ...press, beat: span.name, at_s: on_frame(press.at_s) - span.start_s + at_s }));
    if (joins) {
      run.end_s = span.end_s;
      run.key_presses.push(...presses);
      run.cut_end_s += length_s;
    } else {
      runs.push({ shot: span.shot, start_s: span.start_s, end_s: span.end_s, cut_end_s: at_s + length_s, key_presses: presses });
    }
    const caption = captions.at(-1);
    if (span.caption && caption?.text === span.caption && Math.abs(caption.end_s - at_s) < SAME_EDGE_S) caption.end_s += length_s;
    else if (span.caption) captions.push({ text: span.caption, shot: span.shot, start_s: at_s, end_s: at_s + length_s });
    if (span.credit) credits.push({ text: span.credit, start_s: at_s, end_s: at_s + length_s });
    at_s += length_s;
  }
  const card = rows.find((row) => row.name === END_CARD);
  const end_card = { caption: card.caption, seconds: Number((card.end_s - card.start_s).toFixed(3)) };
  return { runs, captions, credits, end_card, seconds: at_s + end_card.seconds };
}

// The take is resampled to a steady frame rate first, so the trims and the drawn times land on the same frames.
export function cut_filter({ runs, captions, credits, end_card }, work_dir, file_prefix = "") {
  const source = `[0:v]fps=${FRAME_RATE},scale=${FRAME.width}:${FRAME.height}:force_original_aspect_ratio=increase,crop=${FRAME.width}:${FRAME.height},setsar=1,format=yuv420p,split=${runs.length}${runs.map((_, index) => `[s${index}]`).join("")}`;
  const trims = runs.map((run, index) => `[s${index}]trim=start=${Math.max(0, run.start_s - TRIM_EARLY_S).toFixed(3)}:end=${(run.end_s - TRIM_EARLY_S).toFixed(3)},setpts=PTS-STARTPTS[v${index}]`);
  const drawn = [
    ...runs.map((run, index) => overlay_filter(run.key_presses, work_dir, `${file_prefix}run_${index}_`, { ...strip_style_of(run.shot), end_s: run.cut_end_s })),
    caption_filter(captions, work_dir, file_prefix),
    credit_filter(credits, work_dir, file_prefix),
  ].filter(Boolean).join(",") || "null";
  const joined = `${runs.map((_, index) => `[v${index}]`).join("")}concat=n=${runs.length}:v=1:a=0,${drawn}[body]`;
  return [source, ...trims, joined, `${end_card_source(end_card, work_dir, file_prefix)}[card]`, "[body][card]concat=n=2:v=1:a=0[out]"].join(";");
}

function run_tool(tool, args) {
  const result = spawnSync(tool, args, { encoding: "utf8" });
  if (result.status !== 0) throw new Error(`${tool} failed: ${result.stderr}`);
  return result.stdout;
}

function main(dir) {
  const film_path = join(dir, "take.mkv");
  const film_length_s = Number(run_tool("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", film_path]).trim());
  const take = shift_clock(JSON.parse(readFileSync(join(dir, "film.json"), "utf8")), film_length_s);
  console.log(`clock offset: ${take.offset_s.toFixed(3)} s`);
  const work_dir = mkdtempSync(join(tmpdir(), "desertfox-cut-"));
  try {
    for (const { name, short } of CUTS) {
      const plan = plan_cut(take, beats, { short });
      const out_path = join(dir, `${name}.mp4`);
      run_tool("ffmpeg", ["-y", "-v", "error", "-i", film_path, "-filter_complex", cut_filter(plan, work_dir, `${name}_`), "-map", "[out]", "-c:v", "libx264", "-crf", "18", "-preset", "medium", "-pix_fmt", "yuv420p", "-movflags", "+faststart", out_path]);
      console.log(`${name}: ${plan.seconds.toFixed(1)} s from ${plan.runs.length} run(s) -> ${out_path}`);
    }
  } finally {
    rmSync(work_dir, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv[2]);
