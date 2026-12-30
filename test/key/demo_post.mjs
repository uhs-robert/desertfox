// What the films get drawn on after the take: the key strip, the captions and the end card, each as ffmpeg filters.
// demo.mjs uses the key strip for the README demo, and demo_trim.mjs uses all three for the launch video.
import { writeFileSync } from "node:fs";
import { join } from "node:path";

export const FRAME = { width: 1280, height: 800 };
export const FRAME_RATE = 24;

// A press stays on screen this long, or until the next press, and the strip shows the last few presses together.
const OVERLAY_HOLD_S = 1.2;
const OVERLAY_KEYS_SHOWN = 5;

const MONO_FONT = process.env.DEMO_FONT ?? "/usr/share/fonts/TTF/DejaVuSansMono.ttf";
const BOLD_FONT = process.env.DEMO_BOLD_FONT ?? "/usr/share/fonts/TTF/DejaVuSans-Bold.ttf";

const AMO_ADDRESS = "addons.mozilla.org/firefox/addon/465571e2162d4af9894a/";
const END_CARD_COLOR = "0x16181d";

// The text goes through a file so no key or caption needs escaping.
function drawtext(text, text_path, options) {
  writeFileSync(text_path, text);
  return `drawtext=textfile=${text_path}:expansion=none:${options}`;
}

// The span is half open, so no frame draws two texts over each other. Rounded down: rounded up, a span that ends on a frame's time would also cover that frame, the first of the next clip.
const whole_ms = (time_s) => (Math.floor(time_s * 1000 + 1e-6) / 1000).toFixed(3);
const during = (start_s, stop_s) => `enable='gte(t,${whole_ms(start_s)})*lt(t,${whole_ms(stop_s)})'`;

// One drawtext per press, by default in the top right corner under the toolbar. No press stays past end_s. A press with `grows_label` carries the typed text so far and takes the place of the label before it. Presses that name a beat share the strip only with that beat's own, so an Esc does not trail the letters typed before it.
export function overlay_filter(key_presses, stage_dir, file_prefix = "", { font_size = 26, x = "w-tw-28", y = "104", hold_s = OVERLAY_HOLD_S, end_s = Infinity } = {}) {
  return key_presses.map((press, index) => {
    const stop_s = Math.min(key_presses[index + 1]?.at_s ?? Infinity, press.at_s + hold_s, end_s);
    const recent = key_presses.slice(0, index + 1).filter((earlier, at) => earlier.beat === press.beat && press.at_s - earlier.at_s <= hold_s && !(at < index && key_presses[at + 1].grows_label)).slice(-OVERLAY_KEYS_SHOWN);
    return drawtext(recent.map((earlier) => earlier.label).join(" "), join(stage_dir, `${file_prefix}overlay_${index}.txt`), `fontfile=${MONO_FONT}:fontsize=${font_size}:fontcolor=white:box=1:boxcolor=black@0.7:boxborderw=10:x=${x}:y=${y}:${during(press.at_s, stop_s)}`);
  }).join(",");
}

// The launch video's strip sits at the bottom centre, clear of the hint labels. It holds longer, so a walk at an even pace shows all its keys. y_align=font keeps the baseline still while the letters change.
const STRIP_STYLE = { font_size: 34, x: "(w-tw)/2", y: "h-84:y_align=font", hold_s: 2.2 };
// Shots with something that matters at the bottom centre: the which-key panel leaves the left free, search results and the addresses of the tab list leave the right free.
const STRIP_X_OF_SHOT = { board: "w/4-tw/2", results: "3*w/4-tw/2", items: "5*w/6-tw/2", tabs: "3*w/4-tw/2", batch: "3*w/4-tw/2" };
export const strip_style_of = (shot) => ({ ...STRIP_STYLE, x: STRIP_X_OF_SHOT[shot] ?? STRIP_STYLE.x });

// Small, in the bottom right corner above the status bar.
export const credit_filter = (credits, stage_dir, file_prefix = "") =>
  credits.map(({ text, start_s, end_s }, index) => drawtext(text, join(stage_dir, `${file_prefix}credit_${index}.txt`), `fontfile=${BOLD_FONT}:fontsize=20:fontcolor=white@0.9:box=1:boxcolor=black@0.6:boxborderw=8:x=w-tw-44:y=h-78:y_align=font:${during(start_s, end_s)}`)).join(",");

// Captions lie over the toolbar, so they cover no page. Plain Firefox has its tabs above the toolbar, and the panel of an add-on opens at the right.
const CAPTION_Y = 20;
const CAPTION_PLACE_OF_SHOT = { looks: { y: 54 }, addon: { x: "2*w/5-tw/2" } };

export function caption_filter(captions, stage_dir, file_prefix = "") {
  return captions.map(({ text, shot, start_s, end_s }, index) => drawtext(text, join(stage_dir, `${file_prefix}caption_${index}.txt`), `fontfile=${BOLD_FONT}:fontsize=32:fontcolor=white:box=1:boxcolor=black@0.8:boxborderw=9:x=${CAPTION_PLACE_OF_SHOT[shot]?.x ?? "(w-tw)/2"}:y=${CAPTION_PLACE_OF_SHOT[shot]?.y ?? CAPTION_Y}:y_align=font:${during(start_s, end_s)}`)).join(",");
}

// A whole filtergraph source. The caption "Name: promise" gives the card its two top lines.
export function end_card_source({ caption, seconds }, stage_dir, file_prefix = "") {
  const [name, promise] = caption.split(": ");
  const lines = [
    { text: name, font: BOLD_FONT, font_size: 88, color: "white", y: 270 },
    { text: promise, font: BOLD_FONT, font_size: 36, color: "0xd8dbe2", y: 400 },
    { text: AMO_ADDRESS, font: MONO_FONT, font_size: 28, color: "0xffb454", y: 500 },
  ];
  const drawn = lines.map(({ text, font, font_size, color, y }, index) => drawtext(text, join(stage_dir, `${file_prefix}end_card_${index}.txt`), `fontfile=${font}:fontsize=${font_size}:fontcolor=${color}:x=(w-tw)/2:y=${y}`));
  return [`color=c=${END_CARD_COLOR}:s=${FRAME.width}x${FRAME.height}:r=${FRAME_RATE}:d=${seconds}`, ...drawn, "setsar=1", "format=yuv420p"].join(",");
}
