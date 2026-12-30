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

// The span is half open, so no frame draws two texts over each other.
const during = (start_s, stop_s) => `enable='gte(t,${start_s.toFixed(2)})*lt(t,${stop_s.toFixed(2)})'`;

// One drawtext per press, by default in the top right corner under the toolbar. No press stays past end_s. Presses that name a beat share the strip only with that beat's own, so an Esc does not trail the letters typed before it.
export function overlay_filter(key_presses, stage_dir, file_prefix = "", { font_size = 26, x = "w-tw-28", y = "104", end_s = Infinity } = {}) {
  return key_presses.map((press, index) => {
    const stop_s = Math.min(key_presses[index + 1]?.at_s ?? Infinity, press.at_s + OVERLAY_HOLD_S, end_s);
    const recent = key_presses.slice(0, index + 1).filter((earlier) => earlier.beat === press.beat && press.at_s - earlier.at_s <= OVERLAY_HOLD_S).slice(-OVERLAY_KEYS_SHOWN);
    return drawtext(recent.map((earlier) => earlier.label).join(" "), join(stage_dir, `${file_prefix}overlay_${index}.txt`), `fontfile=${MONO_FONT}:fontsize=${font_size}:fontcolor=white:box=1:boxcolor=black@0.7:boxborderw=10:x=${x}:y=${y}:${during(press.at_s, stop_s)}`);
  }).join(",");
}

// The launch video's strip sits at the bottom centre, clear of the hint labels. y_align=font keeps the baseline still while the letters change.
const STRIP_STYLE = { font_size: 34, x: "(w-tw)/2", y: "h-84:y_align=font" };
// Two shots have something at the bottom centre: the which-key panel of the opener, which leaves the left free, and the addresses of the tab list, which leave the right free.
const STRIP_X_OF_SHOT = { opener: "w/5-tw/2", tabs: "3*w/4-tw/2" };
export const strip_style_of = (shot) => ({ ...STRIP_STYLE, x: STRIP_X_OF_SHOT[shot] ?? STRIP_STYLE.x });

export function caption_filter(captions, stage_dir, file_prefix = "") {
  return captions.map(({ text, start_s, end_s }, index) => drawtext(text, join(stage_dir, `${file_prefix}caption_${index}.txt`), `fontfile=${BOLD_FONT}:fontsize=32:fontcolor=white:box=1:boxcolor=black@0.8:boxborderw=9:x=(w-tw)/2:y=98:y_align=font:${during(start_s, end_s)}`)).join(",");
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
