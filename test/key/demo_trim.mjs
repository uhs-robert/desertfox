// Cuts the launch video's main and short cuts from one take, sets the band below the browser and adds the end card.
// Usage: node test/key/demo_trim.mjs <dir with take.mkv and film.json>. main.mp4 and short.mp4 land in the same folder.
// Beat order, texts and what the short cut keeps come from demo_beats.mjs. Nothing is sped up: only a beat named *_hold is shortened.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { BROWSER, band_states, render_band, render_end_card } from "./demo_band.mjs";
import { beats, END_CARD_TEXT, PHRASE_COMMANDS } from "./demo_beats.mjs";

const CUTS = [{ name: "main", short: false }, { name: "short", short: true }];
const END_CARD = "end_card";
export const FRAME_RATE = 24;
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

// The cut is made of whole frames, so everything past this point counts in frames.
const to_frame = (time_s) => Math.round(time_s * FRAME_RATE);

// The rows a cut keeps, each with the frames of the take it shows.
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
    return { ...row, start_frame: to_frame(beat.start_s), end_frame: to_frame(end_s) };
  });
}

// Marks every press that goes on with the command of the key before it. Without a list for the phrase, each key is its own command.
export function join_commands(presses, lengths, phrase) {
  if (!lengths) return presses;
  const starts = lengths.map((_, index) => lengths.slice(0, index).reduce((sum, length) => sum + length, 0));
  let key_count = 0;
  const marked = presses.map((press) => {
    if (press.grows_label || starts.includes(key_count++)) return press;
    return { ...press, joins_command: true };
  });
  const listed = lengths.reduce((sum, length) => sum + length, 0);
  if (key_count !== listed) throw new Error(`the take has ${key_count} keys in phrase "${phrase}", and PHRASE_COMMANDS in demo_beats.mjs lists ${listed}`);
  return marked;
}

// One cut: the unbroken runs of the take to join, in frames of the take, and what the band shows, in frames of the cut.
export function plan_cut({ key_presses, beats: filmed }, rows, { short, commands = {} }) {
  const runs = [];
  const texts = { phrases: [], captions: [], credits: [], titles: [] };
  let at_frame = 0;
  for (const span of kept_spans(filmed, rows, short)) {
    const length = span.end_frame - span.start_frame;
    const place = { start_frame: at_frame, end_frame: at_frame + length };
    if (runs.at(-1)?.end_frame === span.start_frame) runs.at(-1).end_frame = span.end_frame;
    else runs.push({ start_frame: span.start_frame, end_frame: span.end_frame });
    const show = (list, text, extra) => {
      const last = texts[list].at(-1);
      if (!text) return undefined;
      if (last?.text === text && last.end_frame === at_frame) last.end_frame += length;
      else texts[list].push({ text, ...place, ...extra });
      return texts[list].at(-1);
    };
    show("captions", span.caption);
    show("credits", span.credit);
    show("titles", span.title);
    const presses = key_presses.map((press) => ({ ...press, take_frame: to_frame(press.at_s) })).filter(({ take_frame }) => take_frame >= span.start_frame && take_frame < span.end_frame);
    show("phrases", span.phrase, { key_presses: [] }).key_presses.push(...presses.map(({ label, grows_label = false, take_frame }) => ({ label, grows_label, frame: take_frame - span.start_frame + at_frame })));
    at_frame += length;
  }
  for (const phrase of texts.phrases) phrase.key_presses = join_commands(phrase.key_presses, commands[phrase.text], phrase.text);
  const card = rows.find((row) => row.name === END_CARD);
  const end_card_frames = to_frame(card.end_s - card.start_s);
  return { runs, ...texts, frame_count: at_frame, end_card_frames, seconds: (at_frame + end_card_frames) / FRAME_RATE };
}

// Inputs: 0 the take, 1 the band frame by frame, 2 the end card. The take is resampled to a steady frame rate first, so the trims land on the frames that the plan counted.
export function cut_filter({ runs, end_card_frames }) {
  const { width, height } = BROWSER;
  // Both sides of the stack count time in frames: with rounded times, the stack would hold the last browser frame of a run for one frame too long.
  const in_frames = `settb=1/${FRAME_RATE},setpts=N`;
  const for_player = "scale=out_color_matrix=bt709:out_range=limited,format=yuv420p";
  const source = `[0:v]fps=${FRAME_RATE},scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height},setsar=1,format=gbrp,split=${runs.length}${runs.map((_, index) => `[s${index}]`).join("")}`;
  const trims = runs.map((run, index) => `[s${index}]trim=start_frame=${run.start_frame}:end_frame=${run.end_frame},setpts=PTS-STARTPTS[v${index}]`);
  return [
    source,
    ...trims,
    `${runs.map((_, index) => `[v${index}]`).join("")}concat=n=${runs.length}:v=1:a=0,${in_frames}[browser]`,
    `[1:v]setsar=1,format=gbrp,${in_frames}[band]`,
    `[browser][band]vstack=shortest=1,${for_player}[body]`,
    `[2:v]loop=loop=${end_card_frames - 1}:size=1,${in_frames},setsar=1,format=gbrp,${for_player}[card]`,
    `[body][card]concat=n=2:v=1:a=0[out]`,
  ].join(";");
}

function run_tool(tool, args) {
  const result = spawnSync(tool, args, { encoding: "utf8" });
  if (result.status !== 0) throw new Error(`${tool} failed: ${result.stderr}`);
  return result.stdout;
}

const length_of = (path) => Number(run_tool("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", path]).trim());

function main(dir) {
  const film_path = join(dir, "take.mkv");
  const film_length_s = length_of(film_path);
  const film = JSON.parse(readFileSync(join(dir, "film.json"), "utf8"));
  const take = shift_clock(film, film_length_s);
  // A take of some clips (DEMO_CLIPS) gives cuts of those alone.
  const rows = beats.filter((row) => row.name === END_CARD || film.clips.some((clip) => row.name.startsWith(`${clip}_`)));
  console.log(`clock offset: ${take.offset_s.toFixed(3)} s`);
  const work_dir = mkdtempSync(join(tmpdir(), "desertfox-cut-"));
  try {
    // wf-recorder marks its limited-range picture as full range, which would show white as light gray.
    const film_copy = join(work_dir, "take.mkv");
    run_tool("ffmpeg", ["-v", "error", "-i", film_path, "-c", "copy", "-bsf:v", "h264_metadata=video_full_range_flag=0", film_copy]);
    const card_path = render_end_card(END_CARD_TEXT, work_dir);
    for (const { name, short } of CUTS) {
      const plan = plan_cut(take, rows, { short, commands: PHRASE_COMMANDS });
      const band_pattern = render_band(band_states(plan), work_dir, name);
      const out_path = join(dir, `${name}.mp4`);
      const inputs = ["-i", film_copy, "-framerate", String(FRAME_RATE), "-i", band_pattern, "-framerate", String(FRAME_RATE), "-i", card_path];
      // Few threads: a key test can run beside this.
      run_tool("ffmpeg", ["-y", "-v", "error", "-filter_complex_threads", "2", ...inputs, "-filter_complex", cut_filter(plan), "-map", "[out]", "-c:v", "libx264", "-threads", "4", "-crf", "17", "-preset", "medium", "-pix_fmt", "yuv420p", "-color_range", "tv", "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-movflags", "+faststart", out_path]);
      const cut_length_s = length_of(out_path);
      if (Math.abs(cut_length_s - plan.seconds) > 1 / FRAME_RATE) throw new Error(`${out_path} is ${cut_length_s} s long, not ${plan.seconds.toFixed(3)} s`);
      console.log(`${name}: ${plan.seconds.toFixed(1)} s from ${plan.runs.length} run(s) -> ${out_path}`);
    }
  } finally {
    rmSync(work_dir, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv[2]);
