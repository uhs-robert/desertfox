// The sand band below the browser in the launch video, and its end card: the only places where the film itself speaks, in the colors of the fox logo, which no DesertFox panel uses.
// `band_states` works out what each frame of a cut shows, and `render_band` draws every different state once, as HTML in a headless Firefox on a throwaway profile. So the layout is CSS, and the keys and captions are measured and never cut off.
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repo_dir = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const FONTS_DIR = join(repo_dir, "src/ui_styles/reticle/fonts");
const LOGO = pathToFileURL(join(repo_dir, "src/icons/desertfox.svg"));

// The layout is made at 1280x720 and drawn 1.5 times as large, as the browser above it is.
export const SCALE = 1.5;
const LAYOUT = { width: 1280, height: 720, band_height: 104 };
export const VIDEO = { width: LAYOUT.width * SCALE, height: LAYOUT.height * SCALE };
export const BROWSER = { width: VIDEO.width, height: (LAYOUT.height - LAYOUT.band_height) * SCALE };
const BAND_HEIGHT = LAYOUT.band_height * SCALE;
// The opacity of a new key, caption or title in its first frames. From then on it is whole.
const ENTRANCE = [0.35, 0.7];
const entrance_at = (frame, start_frame) => ENTRANCE[frame - start_frame] ?? 1;

// Presses of one phrase, each as the key row that it leaves in the band. A repeat counts up, and typed text is one key that grows.
export function key_rows(presses) {
  let row = [];
  return presses.map(({ label, grows_label, frame }) => {
    const last = row.at(-1);
    if (grows_label) row = [...row.slice(0, -1), { ...last, label }];
    else if (last?.label === label) row = [...row.slice(0, -1), { ...last, count: last.count + 1 }];
    else row = [...row, { label, count: 1, since: frame }];
    return row;
  });
}

// What the band shows on each frame of a cut. The presses and texts carry the frame they start on, and the texts the frame they end on.
export function band_states({ frame_count, phrases, captions, credits, titles }) {
  const rows = phrases.map((phrase) => ({ ...phrase, rows: key_rows(phrase.key_presses) }));
  const text_at = (texts, frame) => texts.find((each) => frame >= each.start_frame && frame < each.end_frame);
  return Array.from({ length: frame_count }, (_, frame) => {
    const title = text_at(titles, frame);
    if (title) return { title: title.text, title_opacity: entrance_at(frame, title.start_frame) };
    const phrase = text_at(rows, frame);
    const row = phrase?.rows[phrase.key_presses.findLastIndex((press) => press.frame <= frame)] ?? [];
    const caption = text_at(captions, frame);
    const credit = text_at(credits, frame);
    return {
      keys: row.map(({ label, count, since }) => ({ label, count, opacity: entrance_at(frame, since) })),
      ...(caption && { caption: caption.text, caption_opacity: entrance_at(frame, caption.start_frame) }),
      ...(credit && { credit: credit.text }),
    };
  });
}

const STYLE = `
@font-face{font-family:Jura;font-weight:300 700;src:url(Jura-Variable.woff2)}@font-face{font-family:"Share Tech Mono";src:url(ShareTechMono-Regular.ttf)}
html{zoom:${SCALE}}:root{--sand:#e8c88f;--ink:#22130a;font-synthesis:none}*{box-sizing:border-box;margin:0}html{scrollbar-width:none;background:var(--sand)}
body{color:var(--ink);font-family:Jura;font-weight:700;white-space:nowrap}
.brackets::after{content:"";position:absolute;inset:9px;border:3px solid var(--ink);--arm:18px;
mask:linear-gradient(90deg,#000 var(--arm),transparent 0 calc(100% - var(--arm)),#000 0),linear-gradient(#000 var(--arm),transparent 0 calc(100% - var(--arm)),#000 0);mask-composite:intersect}`;
const BAND_STYLE = `
body{display:grid}.band{position:relative;width:${LAYOUT.width}px;height:${LAYOUT.band_height}px;overflow:hidden;background:var(--sand)}
.band>*{position:absolute;top:50%;translate:0 -50%}
.keys{left:34px;display:flex;gap:10px;align-items:center;font:400 56px/1 "Share Tech Mono"}.key{display:flex;gap:10px;align-items:center}
.keys b{font-weight:400;min-width:66px;height:70px;padding:0 16px 4px;display:grid;place-items:center;background:var(--ink);color:#fff3d6;border-radius:10px;white-space:pre}.keys i{font-style:normal;padding:0 6px}
.text{left:350px;font-size:46px;line-height:1;margin-top:-3px}.text.long{font-size:40px}.credit{right:128px;top:80px!important;font-size:19px;line-height:1}
.fox{right:36px;width:70px}.big{left:32px;width:88px}.name{left:140px;font-size:68px;line-height:1;margin-top:-3px}.sub{left:556px;font-size:40px}`;
const END_CARD_STYLE = `
body{position:relative;width:${LAYOUT.width}px;height:${LAYOUT.height}px;display:grid;place-content:center;justify-items:center}.brackets::after{inset:28px;--arm:44px;border-width:5px}
.top{display:flex;align-items:center;gap:34px}.top img{width:180px}.name{font-size:124px;line-height:1}.promise{margin-top:30px;font-size:40px}
.search{margin-top:52px;padding:20px 30px;border-radius:10px;background:var(--ink);color:#fff3d6;font:400 34px/1 "Share Tech Mono"}`;

// Runs in the drawn page. A caption keeps one place for as long as it shows, right of the widest key row beside it. Where a row would push it into the fox, the oldest keys go.
function lay_out_bands() {
  const FOX_LEFT = 1174;
  const GAP = 30;
  // A caption wider than this gets a smaller size, so more than one key fits beside it.
  const LONG_TEXT_PX = 900;
  const places = new Map();
  const right_of = (element) => element.offsetLeft + element.offsetWidth;
  const bands = [...document.querySelectorAll(".band")].filter((band) => band.querySelector(".keys"));
  const with_caption = bands.filter((band) => band.querySelector(".text"));
  for (const band of bands) {
    const [keys, text] = [band.querySelector(".keys"), band.querySelector(".text")];
    text?.classList.toggle("long", text.offsetWidth > LONG_TEXT_PX);
    const text_room = text ? text.offsetWidth + GAP : 0;
    while (keys.children.length > 1 && right_of(keys) + GAP + text_room > FOX_LEFT) keys.firstElementChild.remove();
    if (text) places.set(text.textContent, Math.max(places.get(text.textContent) ?? text.offsetLeft, right_of(keys) + GAP));
  }
  for (const band of with_caption) {
    const text = band.querySelector(".text");
    const free_left = FOX_LEFT - GAP - text.offsetWidth;
    text.style.left = `${Math.min(places.get(text.textContent), free_left)}px`;
  }
}

const escape_html = (text) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll("'", "’");
const key_html = ({ label, count, opacity }) => `<span class="key" style="opacity:${opacity}">${(label.length > 1 && !label.includes(" ") ? label.split("+") : [label]).map((cap) => `<b>${escape_html(cap)}</b>`).join("")}${count > 1 ? `<i>×${count}</i>` : ""}</span>`;
function band_html(state) {
  if (state.title) return `<div class="band brackets"><img class="big" src="${LOGO}" style="opacity:${state.title_opacity}"><div class="name" style="opacity:${state.title_opacity}">${state.title.name}</div><div class="sub" style="opacity:${state.title_opacity}">${state.title.subtitle}</div></div>`;
  return `<div class="band brackets"><div class="keys">${state.keys.map(key_html).join("")}</div>${state.caption ? `<div class="text" style="opacity:${state.caption_opacity}">${escape_html(state.caption)}</div>` : ""}${state.credit ? `<div class="credit">${escape_html(state.credit)}</div>` : ""}<img class="fox" src="${LOGO}"></div>`;
}

function run_tool(tool, args, options = {}) {
  const result = spawnSync(tool, args, { encoding: "utf8", ...options });
  if (result.status !== 0) throw new Error(`${tool} failed: ${result.stderr}`);
}

// Draws one HTML page into a PNG. A headless screenshot takes no pixel ratio, so STYLE zooms the page by SCALE. The fonts lie beside the page, because Firefox loads a font of a file: page only from its own folder.
function draw_page(work_dir, name, { style, body, width, height }) {
  const profile_dir = join(work_dir, "draw_profile");
  mkdirSync(profile_dir, { recursive: true });
  for (const font of ["Jura-Variable.woff2", "ShareTechMono-Regular.ttf"]) copyFileSync(join(FONTS_DIR, font), join(work_dir, font));
  const page_path = join(work_dir, `${name}.html`);
  writeFileSync(page_path, `<!doctype html><meta charset="utf-8"><style>${STYLE}${style}</style>${body}`);
  const picture_path = join(work_dir, `${name}.png`);
  run_tool("firefox", ["--no-remote", "--profile", profile_dir, `--window-size=${width * SCALE},${height * SCALE}`, "--screenshot", picture_path, String(pathToFileURL(page_path))], { env: { ...process.env, MOZ_HEADLESS: "1" }, timeout: 120000 });
  return picture_path;
}

// A screenshot has a largest height, so the bands stand in columns.
const BANDS_ACROSS = 4;
// Writes one PNG per frame of the cut, as `<name>_%05d.png` from 0 on, and returns that pattern.
export function render_band(states, work_dir, name) {
  const drawn = new Map();
  const drawing_of = states.map((state) => {
    const html = band_html(state);
    if (!drawn.has(html)) drawn.set(html, drawn.size);
    return drawn.get(html);
  });
  const rows = Math.ceil(drawn.size / BANDS_ACROSS);
  const sheet_path = draw_page(work_dir, `${name}_sheet`, {
    style: `${BAND_STYLE}body{grid-template-columns:repeat(${BANDS_ACROSS},${LAYOUT.width}px)}`,
    // Reading a width starts the font loads. The load event waits for those, and the screenshot for the load event.
    body: `<body>${[...drawn.keys()].join("")}</body><script>document.body.offsetWidth;addEventListener("load",${lay_out_bands});</script>`,
    width: LAYOUT.width * BANDS_ACROSS,
    height: LAYOUT.band_height * rows,
  });
  run_tool("magick", ["-limit", "thread", "2", sheet_path, "-crop", `${VIDEO.width}x${BAND_HEIGHT}`, "+repage", join(work_dir, `${name}_drawing_%d.png`)]);
  const pattern = join(work_dir, `${name}_%05d.png`);
  for (const [frame, drawing] of drawing_of.entries()) symlinkSync(join(work_dir, `${name}_drawing_${drawing}.png`), pattern.replace("%05d", String(frame).padStart(5, "0")));
  return pattern;
}

export const render_end_card = ({ name, promise, search }, work_dir) => draw_page(work_dir, "end_card", {
  style: END_CARD_STYLE,
  body: `<body class="brackets"><div class="top"><img src="${LOGO}"><div class="name">${name}</div></div><div class="promise">${promise}</div><div class="search">${search}</div></body>`,
  width: LAYOUT.width,
  height: LAYOUT.height,
});
