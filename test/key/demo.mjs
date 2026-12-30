// The README demo: plays the scenes of demo_scenes.mjs in a key-test session, burns the key overlay into the film and turns it into a looping GIF.
// Run through `just readme-demo`. The stills and the GIF land in docs/images, or in DEMO_OUT_DIR, and only after the whole run worked.
// With DEMO_TAKE=1 (`just launch-video`) it plays the full take of demo_take.mjs instead and writes take.mp4 and take.json to DEMO_OUT_DIR, which demo_trim.mjs cuts.
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { create_session } from "./harness.mjs";
import { make_firefox_copy } from "./firefox_copy.mjs";
import * as scenes from "./demo_scenes.mjs";
import { run_take } from "./demo_take.mjs";
import { make_run_dir, sweep_dead_run_dirs } from "./session.mjs";
import { create_timings } from "./timings.mjs";

const repo_dir = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const output_dir = process.env.DEMO_OUT_DIR ?? join(repo_dir, "docs", "images");
const STILL_NAMES = ["hints", "drag", "which-key", "command-line", "theme-switch"];
const STILL_SIZE = "1280x800";

const GIF_MAX_BYTES = 5 * 1024 * 1024;
// The board scene alone, for a README section about dragging.
const DRAG_GIF_MAX_BYTES = 2 * 1024 * 1024;
// Each live item mode scene alone, for the README's "What it is" section, and the Vim editing scene, for its own section.
const ITEM_GIF_MAX_BYTES = 2 * 1024 * 1024;
// Tried in order. The frame rate falls before the width, and the first that fits the cap wins.
const GIF_SETTINGS = [{ fps: 12, width: 960 }, { fps: 10, width: 960 }, { fps: 8, width: 960 }, { fps: 10, width: 800 }, { fps: 8, width: 800 }, { fps: 8, width: 640 }];
// A press stays on screen this long, or until the next press, and the overlay shows the last few presses together.
const OVERLAY_HOLD_S = 1.2;
const OVERLAY_KEYS_SHOWN = 5;

function run_tool(tool, args) {
  const result = spawnSync(tool, args, { encoding: "utf8" });
  if (result.status !== 0) throw new Error(`${tool} failed: ${result.stderr}`);
  return result.stdout;
}

// One drawtext per press, in the top right corner under the toolbar. Its span is half open, so no frame draws two presses over each other. The text goes through a file so no key needs escaping.
function overlay_filter(key_presses, stage_dir, file_prefix = "", { font_size = 26, top = 104 } = {}) {
  const stops = key_presses.map((press, index) => Math.min(key_presses[index + 1]?.at_s ?? Infinity, press.at_s + OVERLAY_HOLD_S));
  return key_presses.map((press, index) => {
    const recent = key_presses.slice(0, index + 1).filter((earlier) => press.at_s - earlier.at_s <= OVERLAY_HOLD_S).slice(-OVERLAY_KEYS_SHOWN);
    const text_path = join(stage_dir, `${file_prefix}overlay_${index}.txt`);
    writeFileSync(text_path, recent.map((earlier) => earlier.label).join(" "));
    return `drawtext=textfile=${text_path}:expansion=none:fontfile=${process.env.DEMO_FONT ?? "/usr/share/fonts/TTF/DejaVuSansMono.ttf"}:fontsize=${font_size}:fontcolor=white:box=1:boxcolor=black@0.7:boxborderw=10:x=w-tw-28:y=${top}:enable='gte(t,${press.at_s.toFixed(2)})*lt(t,${stops[index].toFixed(2)})'`;
  }).join(",");
}

// A palette pass keeps the colors for this clip, and the loop count 0 is forever.
function make_gif(film_path, gif_path, max_bytes = GIF_MAX_BYTES, cut = []) {
  for (const { fps, width } of GIF_SETTINGS) {
    const filter = `fps=${fps},scale=${width}:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle`;
    run_tool("ffmpeg", ["-y", "-v", "error", ...cut, "-i", film_path, "-filter_complex", filter, "-loop", "0", gif_path]);
    const bytes = statSync(gif_path).size;
    console.log(`gif ${width} px at ${fps} fps: ${bytes} bytes`);
    if (bytes <= max_bytes) return;
  }
  throw new Error(`no setting fits the ${max_bytes} byte cap`);
}

// A wrong region (the window not floated) gives the wrong size, so the stills are checked before they are kept.
function check_still_size(path) {
  const size = run_tool("ffprobe", ["-v", "error", "-show_entries", "stream=width,height", "-of", "csv=s=x:p=0", path]).trim();
  if (size !== STILL_SIZE) throw new Error(`${path} is ${size}, not ${STILL_SIZE}`);
}

// The film is cut at film_seconds, so a film that is shorter than that is a recorder that stopped early.
const FILM_LENGTH_SLACK_S = 2;
function check_film_length(film_path, film_seconds) {
  const length_s = Number(run_tool("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", film_path]).trim());
  if (!(length_s >= film_seconds - FILM_LENGTH_SLACK_S)) throw new Error(`the film is ${length_s} s long, short of the ${film_seconds.toFixed(1)} s played`);
}

// The full take: one film with the key overlay burned in, and the beat times that demo_trim.mjs cuts at.
async function main_take(session) {
  scenes.set_stage_dir(mkdtempSync(join(tmpdir(), "desertfox-take-")));
  try {
    try {
      await run_take(session.context_for("demo_take.mjs"));
    } finally {
      await session.close();
    }
    const take = JSON.parse(readFileSync(join(scenes.stage_dir, "take.json"), "utf8"));
    check_film_length(join(scenes.stage_dir, "take.mkv"), take.film_seconds);
    const take_path = join(scenes.stage_dir, "take.mp4");
    run_tool("ffmpeg", ["-y", "-v", "error", "-t", String(take.film_seconds), "-i", join(scenes.stage_dir, "take.mkv"), "-vf", overlay_filter(take.key_presses, scenes.stage_dir, "take_", { font_size: 34, top: 150 }), "-c:v", "libx264", "-crf", "18", "-preset", "medium", "-pix_fmt", "yuv420p", "-movflags", "+faststart", take_path]);
    mkdirSync(output_dir, { recursive: true });
    copyFileSync(take_path, join(output_dir, "take.mp4"));
    writeFileSync(join(output_dir, "take.json"), JSON.stringify({ film_seconds: take.film_seconds, beats: take.beats }, null, 2));
    console.log(`take: ${take.film_seconds.toFixed(1)} s in ${output_dir}`);
  } finally {
    rmSync(scenes.stage_dir, { recursive: true, force: true });
  }
}

// The take films Firefox's own pages, which only the browser module reaches, so it runs in the key tests' private Firefox copy that holds this checkout's module.
// The copy, the profile and the film sit in one run folder. It goes when the process exits, after a signal too, and the sweep of the next run takes the folder of a killed one.
async function prepare_take() {
  await sweep_dead_run_dirs();
  const run_dir = make_run_dir();
  process.on("exit", () => rmSync(run_dir, { recursive: true, force: true }));
  process.env.TMPDIR = run_dir;
  // The shot of a failed take must outlive the run folder.
  mkdirSync(output_dir, { recursive: true });
  process.env.DEMO_DEBUG_DIR ??= output_dir;
  process.env.KEY_TEST_FIREFOX ||= make_firefox_copy(run_dir);
}

async function main() {
  if (process.env.DEMO_TAKE) await prepare_take();
  const session = await create_session({ name: `demo${process.pid.toString(36)}`, timings: create_timings(), print_summary: false });
  if (process.env.DEMO_TAKE) {
    await main_take(session);
    return;
  }
  try {
    scenes.set_stage_dir(mkdtempSync(join(tmpdir(), "desertfox-demo-")));
    try {
      await session.run_piece("demo_scenes.mjs", scenes);
    } finally {
      await session.close();
    }
    if (session.results.some((result) => !result.pass)) {
      process.exitCode = 1;
      return;
    }
    const { film_seconds, key_presses, board_scene, item_films, vim_film } = JSON.parse(readFileSync(join(scenes.stage_dir, "film.json"), "utf8"));
    check_film_length(join(scenes.stage_dir, "film.mkv"), film_seconds);
    const burned_path = join(scenes.stage_dir, "film_with_keys.mkv");
    run_tool("ffmpeg", ["-y", "-v", "error", "-t", String(film_seconds), "-i", join(scenes.stage_dir, "film.mkv"), "-vf", overlay_filter(key_presses, scenes.stage_dir), "-c:v", "libx264", "-crf", "14", "-preset", "ultrafast", burned_path]);
    make_gif(burned_path, join(scenes.stage_dir, "demo.gif"));
    make_gif(burned_path, join(scenes.stage_dir, "drag.gif"), DRAG_GIF_MAX_BYTES, ["-ss", String(Math.max(0, board_scene.start_s - 0.3)), "-t", String(board_scene.end_s - board_scene.start_s + 0.3)]);
    const side_gifs = [];
    const side_films = [...item_films.map((film) => ({ ...film, name: `item_${film.name}` })), vim_film];
    for (const side_film of side_films) {
      const side_burned_path = join(scenes.stage_dir, `${side_film.name}_with_keys.mkv`);
      run_tool("ffmpeg", ["-y", "-v", "error", "-t", String(side_film.film_seconds), "-i", join(scenes.stage_dir, `${side_film.name}.mkv`), "-vf", overlay_filter(side_film.key_presses, scenes.stage_dir, `${side_film.name}_`), "-c:v", "libx264", "-crf", "14", "-preset", "ultrafast", side_burned_path]);
      make_gif(side_burned_path, join(scenes.stage_dir, `${side_film.name}.gif`), ITEM_GIF_MAX_BYTES);
      side_gifs.push(`${side_film.name}.gif`);
    }
    for (const name of STILL_NAMES) check_still_size(join(scenes.stage_dir, `${name}.png`));
    mkdirSync(output_dir, { recursive: true });
    for (const file of [...STILL_NAMES.map((name) => `${name}.png`), "demo.gif", "drag.gif", ...side_gifs]) copyFileSync(join(scenes.stage_dir, file), join(output_dir, file));
  } finally {
    rmSync(scenes.stage_dir, { recursive: true, force: true });
  }
}

await main();
