// What the launch video films besides live sites: the pages, their server, the demo config and the small add-ons that fill about:addons.
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";

// One grab key moves a card this far. Four steps right carry a card into the next column.
export const GRAB_STEP_PX = 96;
const COLUMN_GAP_PX = 28;
// Less than the four steps, so the board also fits beside a sidebar of vertical tabs. The card still hangs over the next column when it drops.
const COLUMN_PITCH_PX = 328;
const CARD_GAP_PX = 12;

// The film turns `vim_on_escape` on itself, in DesertFox's popup, and later shows the browser module's bar, so both start off. Panels and hint letters at their own size are too small to read in a 1280 px video on a phone.
export const DEMO_SETTINGS = `newtab_top_sites = false\nnewtab_closed_tabs = false\nui_style = "reticle"\nvim_on_escape = false\nbrowser_bar = false\nfont_scale = 130\ngrab_step_px = ${GRAB_STEP_PX}\n`;
// The shipped keymap names neither group, and which-key would show both without a name.
export const DEMO_KEYMAP = `[group_names]\n";g" = "Grab and drop"\n";G" = "Grab and move"\n`;

const THEME = "body{margin:0;background:#1e1e2e;color:#cdd6f4;font:18px/1.6 system-ui,sans-serif}h1{margin:0 0 8px;font-size:30px;line-height:1.25}p{margin:0 0 14px;color:#a6adc8}";
const icon_link = (color) => `<link rel="icon" href="data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" rx="4" fill="${color}"/></svg>`)}">`;
const page = ({ title, color, style = "", body }) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title>${icon_link(color)}<style>${THEME}${style}</style></head><body>${body}</body></html>`;

// Runs in the page, so it uses nothing from this module. `;G` presses a card with no `draggable` through synthetic pointer events: one pointermove a key, sent to whatever lies under the pointer, so the document listens. No setPointerCapture: Firefox can refuse it for a pointer that is not real.
export function run_board(document) {
  let held;
  let grabbed_at;
  const columns = [...document.querySelectorAll(".column")];
  const column_at = (x) => columns.find((column) => {
    const box = column.getBoundingClientRect();
    return x >= box.left && x < box.left + box.width;
  });
  const mark_target = (target) => {
    for (const column of columns) column.classList.toggle("target", column === target);
  };
  document.addEventListener("pointerdown", (event) => {
    held = event.target.closest(".card") ?? undefined;
    grabbed_at = { x: event.clientX, y: event.clientY };
    held?.classList.toggle("held", true);
  });
  document.addEventListener("pointermove", (event) => {
    if (!held) return;
    held.style.transform = `translate(${event.clientX - grabbed_at.x}px, ${event.clientY - grabbed_at.y}px)`;
    mark_target(column_at(event.clientX));
  });
  document.addEventListener("pointerup", (event) => {
    if (!held) return;
    column_at(event.clientX)?.append(held);
    held.classList.toggle("held", false);
    held.style.transform = "";
    held = undefined;
    mark_target(undefined);
  });
}

export const BOARD_CARD = "#fix-the-bug";
export const BOARD_TARGET = "#doing";
const BOARD_COLUMNS = [
  { id: "to-do", name: "To do", color: "#f9e2af", cards: ["Write the post", "Fix the bug", "Plan the demo"] },
  { id: "doing", name: "Doing", color: "#89b4fa", cards: ["Review the PR", "Update the docs"] },
  { id: "done", name: "Done", color: "#a6e3a1", cards: ["Ship it"] },
];
// The captions cover the top of the page and the key strip its bottom, so the board keeps clear of both.
const BOARD_STYLE = `
.board{display:flex;gap:${COLUMN_GAP_PX}px;justify-content:center;padding-top:96px}
.column{box-sizing:border-box;width:${COLUMN_PITCH_PX - COLUMN_GAP_PX}px;height:440px;padding:18px;border:2px solid #313244;border-radius:16px;background:#181825}
.column.target{border-color:#89b4fa}
.column h2{margin:0 0 14px;font-size:22px;line-height:32px}
.card{box-sizing:border-box;height:${GRAB_STEP_PX - CARD_GAP_PX}px;margin-bottom:${CARD_GAP_PX}px;padding:0 20px;border-left:6px solid;border-radius:10px;background:#313244;color:#cdd6f4;font-size:22px;line-height:${GRAB_STEP_PX - CARD_GAP_PX}px;cursor:grab;position:relative}
.card.held{z-index:1;background:#45475a;box-shadow:0 14px 32px #000a;cursor:grabbing;transition:transform 140ms ease-out}`;
const board_page = page({
  title: "Team board",
  color: "#89b4fa",
  style: BOARD_STYLE,
  body: `<main class="board">${BOARD_COLUMNS.map(({ id, name, color, cards }) => `<section class="column" id="${id}"><h2 style="color:${color}">${name}</h2>${cards.map((card) => `<div class="card" id="${card.toLowerCase().replaceAll(" ", "-")}" style="border-color:${color}">${card}</div>`).join("")}</section>`).join("")}</main><script>(${run_board})(document);</script>`,
});

const TAB_PAGES = [
  { title: "Sourdough starter guide", color: "#fab387", text: "Feed the starter once a day with equal weights of flour and water, and keep it somewhere warm." },
  { title: "Train times to the coast", color: "#f38ba8", text: "Trains leave every half hour in the morning and every hour after noon." },
  { title: "Weekly meal plan", color: "#a6e3a1", text: "Soup on Monday, pasta on Tuesday, and whatever is left on Friday." },
  { title: "Bike repair basics", color: "#89b4fa", text: "Clean the chain first. Most noises are gone after that." },
  { title: "North Ridge trail map", color: "#94e2d5", text: "The loop is nine kilometres long and climbs four hundred metres." },
  { title: "Library opening hours", color: "#cba6f7", text: "Open from nine to six on weekdays and from ten to two on Saturday." },
  { title: "Garden planner", color: "#f9e2af", text: "Sow the beans after the last frost, about a hand apart." },
];
const ARTICLE_STYLE = "main{max-width:720px;margin:0 auto;padding:110px 40px}";
// The page behind the popup panels and the changing looks. The panels open at the right, so the text keeps to the left.
const ARTICLE_PARAGRAPHS = [
  "The fennec is the smallest fox in the world. It weighs less than a house cat and lives in the sand of the Sahara, where the ground can reach seventy degrees at noon.",
  "Its ears are the first thing anybody sees. They are up to fifteen centimetres long, and they give off heat all day. At night they hear a beetle walk under the sand.",
  "Thick fur covers the soles of its feet, so it can run over hot dunes and does not sink in. Pale fur on its back throws the sunlight off again.",
  "A family digs its den in firm sand, often under a bush. Ten foxes can share one, with many doors, and they sleep there until the sun is low.",
];
const article_page = page({
  title: "The fox with the big ears",
  color: "#fab387",
  style: "main{max-width:620px;margin:0 0 0 70px;padding:56px 0}h1{font-size:36px;color:#fab387}p{font-size:19px;line-height:1.6;color:#bac2de}",
  body: `<main><h1>The fox with the big ears</h1>${ARTICLE_PARAGRAPHS.map((text) => `<p>${text}</p>`).join("")}</main>`,
});
const tab_page = ({ title, color, text }) => page({ title, color, style: ARTICLE_STYLE, body: `<main><h1>${title}</h1><p>${text}</p></main>` });

export const REPLY_FIELD = "#reply";
export const REPLY_SENTENCE = "The slow red fox jumps";
export const NOTE_ITEMS = ["buy oat milk", "call the vet", "fix the bike", "water the plants"];
// Spell checking would underline half-typed words in red.
const text_box_page = ({ title, hint, text, box_height_px }) => page({
  title,
  color: "#cba6f7",
  style: `${ARTICLE_STYLE}textarea{box-sizing:border-box;width:100%;height:${box_height_px}px;margin-top:10px;padding:18px 22px;border:2px solid #45475a;border-radius:12px;background:#181825;color:#cdd6f4;font:30px/1.5 system-ui,sans-serif;resize:none;outline:none}textarea:focus{border-color:#cba6f7}`,
  body: `<main><h1>${title}</h1><p>${hint}</p><textarea id="reply" aria-label="Your text" spellcheck="false" autocomplete="off">${text}</textarea></main>`,
});

export const ARTICLE_PATH = "/article";
// The article is the last tab, so the tab list's shots end on a full page.
export const TAB_PATHS = [...TAB_PAGES.map((_, index) => `/tab/${index + 1}`), ARTICLE_PATH];
const PAGES = new Map([
  ["/board", board_page],
  ["/reply", text_box_page({ title: "What does the fox do?", hint: "One sentence is enough.", text: REPLY_SENTENCE, box_height_px: 190 })],
  ["/notes", text_box_page({ title: "Weekend notes", hint: "Everything for Saturday.", text: [REPLY_SENTENCE, ...NOTE_ITEMS].join("\n"), box_height_px: 270 })],
  [ARTICLE_PATH, article_page],
  ...TAB_PAGES.map((each, index) => [TAB_PATHS[index], tab_page(each)]),
]);

export async function start_demo_server() {
  const server = createServer((request, response) => {
    const html = PAGES.get(request.url);
    response.writeHead(html ? 200 : 404, { "content-type": "text/html; charset=utf-8" });
    response.end(html ?? "");
  });
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  return {
    // The address bar is in the film, and localhost reads better there than 127.0.0.1.
    url_of: (path) => `http://localhost:${server.address().port}${path}`,
    // Firefox keeps its connections open, and one of them would keep this process alive.
    close: () => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }),
  };
}

export const DEMO_ADDONS = [
  { id: "night-light@demo.invalid", name: "Night Light", description: "Dims bright pages after sunset.", has_popup: true },
  { id: "reading-list@demo.invalid", name: "Reading List", description: "Keeps pages for later.", color: "#a6e3a1" },
  { id: "tidy-tabs@demo.invalid", name: "Tidy Tabs", description: "Sorts tabs by site.", color: "#89b4fa" },
];

// The switch the film flips in the popup of Night Light. It recolors the whole panel, so the flip shows in a small video.
export const POPUP_SWITCH = "#warm";
const POPUP_STYLE = `
html{color-scheme:dark}body{margin:0;width:330px;background:#1b1d2a;color:#e6e6f0;font:16px/1.4 system-ui,sans-serif;transition:background .25s}
header{display:flex;align-items:center;gap:12px;padding:18px 20px;background:#24273a;font-size:20px;font-weight:700;transition:background .25s}
header i{width:28px;height:28px;border-radius:50%;box-shadow:inset -9px -3px 0 0 #f9e2af;transition:box-shadow .25s,background .25s}
label{display:flex;justify-content:space-between;align-items:center;padding:15px 20px;border-bottom:1px solid #2c3046}
input{appearance:none;width:50px;height:28px;margin:0;border-radius:14px;background:#4a4f6a;position:relative;transition:background .2s}
input::after{content:"";position:absolute;left:3px;top:3px;width:22px;height:22px;border-radius:50%;background:#fff;transition:left .2s}
input:checked{background:#f5a742}input:checked::after{left:25px}
.strength{display:flex;gap:8px;padding:16px 20px 46px}button{flex:1;padding:10px;border:0;border-radius:9px;background:#313650;color:inherit;font:inherit}button.chosen{background:#f5a742;color:#1b1d2a;font-weight:700}
body.warm{background:#33230f}body.warm header{background:#4a3112}body.warm header i{background:#f9e2af;box-shadow:0 0 18px #f5a742}`;
const POPUP_HTML = `<!doctype html><html><head><meta charset="utf-8"><style>${POPUP_STYLE}</style></head><body><header><i></i>Night Light</header>
<label>Warm colors<input type="checkbox" id="warm"></label><label>Dim bright pages<input type="checkbox" checked></label><label>Only after sunset<input type="checkbox" checked></label>
<div class="strength"><button>Low</button><button class="chosen">Medium</button><button>High</button></div><script src="popup.js"></script></body></html>`;
const POPUP_SCRIPT = `document.querySelector("${POPUP_SWITCH}").addEventListener("change", (event) => document.body.classList.toggle("warm", event.target.checked));\n`;

const MOON_ICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><path fill="#f9e2af" d="M40 4a29 29 0 1 0 20 38A24 24 0 0 1 40 4z"/></svg>`;

// A fresh profile lists only DesertFox on about:addons. Apart from the popup, these do nothing. Returns the folder of each.
export function write_demo_addons(dir) {
  return DEMO_ADDONS.map(({ id, name, description, color, has_popup }) => {
    const addon_dir = join(dir, id);
    mkdirSync(addon_dir, { recursive: true });
    writeFileSync(join(addon_dir, "icon.svg"), has_popup ? MOON_ICON : `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="${color}"/></svg>`);
    if (has_popup) {
      writeFileSync(join(addon_dir, "popup.html"), POPUP_HTML);
      writeFileSync(join(addon_dir, "popup.js"), POPUP_SCRIPT);
    }
    const popup = has_popup ? { browser_action: { default_title: name, default_icon: "icon.svg", default_popup: "popup.html", default_area: "navbar" } } : {};
    writeFileSync(join(addon_dir, "manifest.json"), JSON.stringify({ manifest_version: 2, name, description, version: "1.0", icons: { 64: "icon.svg" }, browser_specific_settings: { gecko: { id } }, ...popup }));
    return addon_dir;
  });
}
