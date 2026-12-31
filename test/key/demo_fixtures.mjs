// What the launch video films besides live sites and the project site (demo_board.mjs): the other pages, the server that gives them all normal addresses, the demo config and the small add-ons that fill about:addons.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as create_tls_server } from "node:https";
import { connect } from "node:net";
import { join } from "node:path";
import { BOARD_PAGES, GRAB_STEP_PX, PROJECT_PATH } from "./demo_board.mjs";

// The browser module's bar shows only in the looks clip, so it starts off. Panels and hint letters at their own size are too small to read on a phone, and above 110 the panel of `;` is taller than the film's window.
export const DEMO_SETTINGS = `newtab_top_sites = false\nnewtab_closed_tabs = false\nui_style = "reticle"\nvim_on_escape = true\nbrowser_bar = false\nfont_scale = 110\ngrab_step_px = ${GRAB_STEP_PX}\n`;
// The shipped keymap names neither group, and which-key would show both without a name.
export const DEMO_KEYMAP = `[group_names]\n";g" = "Grab and drop"\n";G" = "Grab and move"\n`;

// The film shows no notices: "Grab dropped" would stay over the board for several steps, and no setting turns notices off.
export const DEMO_CSS = ".desertfox-toast { display: none; }\n";

const THEME = "body{margin:0;background:#1e1e2e;color:#cdd6f4;font:18px/1.6 system-ui,sans-serif}h1{margin:0 0 8px;font-size:30px;line-height:1.25}p{margin:0 0 14px;color:#a6adc8}";
const icon_link = (color) => `<link rel="icon" href="data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" rx="4" fill="${color}"/></svg>`)}">`;
const page = ({ title, color, style = "", body }) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title>${icon_link(color)}<style>${THEME}${style}</style></head><body>${body}</body></html>`;

const TAB_PAGES = [
  { host: "sourdough", title: "Sourdough starter guide", color: "#fab387", text: "Feed the starter once a day with equal weights of flour and water, and keep it somewhere warm." },
  { host: "trains", title: "Train times to the coast", color: "#f38ba8", text: "Trains leave every half hour in the morning and every hour after noon." },
  { host: "mealplan", title: "Weekly meal plan", color: "#a6e3a1", text: "Soup on Monday, pasta on Tuesday, and whatever is left on Friday." },
  { host: "bikes", title: "Bike repair basics", color: "#89b4fa", text: "Clean the chain first. Most noises are gone after that." },
  { host: "northridge", title: "North Ridge trail map", color: "#94e2d5", text: "The loop is nine kilometres long and climbs four hundred metres." },
  { host: "library", title: "Library opening hours", color: "#cba6f7", text: "Open from nine to six on weekdays and from ten to two on Saturday." },
  { host: "garden", title: "Garden planner", color: "#f9e2af", text: "Sow the beans after the last frost, about a hand apart." },
];
const ARTICLE_STYLE = "main{max-width:720px;margin:0 auto;padding:70px 40px}";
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
  style: "main{max-width:620px;margin:0 0 0 70px;padding:44px 0}h1{font-size:36px;color:#fab387}p{font-size:19px;line-height:1.6;color:#bac2de}",
  body: `<main><h1>The fox with the big ears</h1>${ARTICLE_PARAGRAPHS.map((text) => `<p>${text}</p>`).join("")}</main>`,
});
const tab_page = ({ title, color, text }) => page({ title, color, style: ARTICLE_STYLE, body: `<main><h1>${title}</h1><p>${text}</p></main>` });

export const LIST_FIELD = "#list";
export const LIST_ITEMS = ["buy oat milk", "call the vet", "fix the bike", "water the plants"];
// Spell checking would underline words in red.
const list_page = page({
  title: "Weekend list",
  color: "#cba6f7",
  style: `main{max-width:760px;margin:0 auto;padding:64px 40px}h1{font-size:34px}textarea{box-sizing:border-box;width:100%;height:270px;margin-top:14px;padding:22px 26px;border:2px solid #45475a;border-radius:12px;background:#181825;color:#cdd6f4;font:34px/1.6 system-ui,sans-serif;resize:none;outline:none}textarea:focus{border-color:#cba6f7}`,
  body: `<main><h1>Weekend list</h1><textarea id="${LIST_FIELD.slice(1)}" aria-label="Your list" spellcheck="false" autocomplete="off">${LIST_ITEMS.join("\n")}</textarea></main>`,
});

const url_on = (name, path = "/") => `https://${name}.example.com${path}`;
export const PROJECT_URL = url_on("northlane", PROJECT_PATH);
export const LIST_URL = url_on("notes");
export const ARTICLE_URL = url_on("fennec");
// The article is the last tab, so the tab list's clip ends on a full page.
export const TAB_URLS = [...TAB_PAGES.map(({ host }) => url_on(host)), ARTICLE_URL];
const PAGES = new Map([
  ...[...BOARD_PAGES].map(([path, html]) => [url_on("northlane", path), html]),
  [LIST_URL, list_page],
  [ARTICLE_URL, article_page],
  ...TAB_PAGES.map((each) => [url_on(each.host), tab_page(each)]),
]);

// A throwaway authority and one certificate for every name of the film, valid for a day. The film's profile trusts the authority, so the address bar shows the plain name with no warning.
function make_certificates(dir) {
  const path_of = (name) => join(dir, name);
  const make = (name, subject, ...extensions) => execFileSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-days", "1", "-subj", `/CN=${subject}`, "-keyout", path_of(`${name}.key`), "-out", path_of(`${name}.pem`), ...extensions.flatMap((each) => ["-addext", each]), ...(name === "site" ? ["-CA", path_of("authority.pem"), "-CAkey", path_of("authority.key")] : [])], { stdio: "pipe" });
  make("authority", "Film authority", "basicConstraints=critical,CA:TRUE");
  make("site", "example.com", "subjectAltName=DNS:*.example.com", "basicConstraints=critical,CA:FALSE");
  return { authority: readFileSync(path_of("authority.pem"), "utf8"), key: readFileSync(path_of("site.key")), cert: readFileSync(path_of("site.pem")) };
}

const listening = (server) => new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", () => resolve(server.address().port)));

// Serves the pages under their https addresses. `proxy_script_url` sends Firefox here for example.com and leaves every other site alone, and `authority` is what Firefox has to trust. `certificate_dir` is an empty folder that the caller removes.
export async function start_demo_server(certificate_dir) {
  const { authority, key, cert } = make_certificates(certificate_dir);
  const pages = create_tls_server({ key, cert }, (request, response) => {
    const html = PAGES.get(`https://${request.headers.host}${request.url}`);
    response.writeHead(html ? 200 : 404, { "content-type": "text/html; charset=utf-8" });
    response.end(html ?? "");
  });
  const pages_port = await listening(pages);
  const sockets = new Set();
  const proxy = createServer().on("connect", (_, client, head) => {
    const page_socket = connect(pages_port, "127.0.0.1", () => {
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      page_socket.write(head);
      page_socket.pipe(client).pipe(page_socket);
    });
    for (const [socket, other] of [[client, page_socket], [page_socket, client]]) {
      sockets.add(socket);
      socket.on("error", () => other.destroy()).on("close", () => { sockets.delete(socket); other.destroy(); });
    }
  });
  const proxy_port = await listening(proxy);
  const script = `function FindProxyForURL(url, host) { return dnsDomainIs(host, ".example.com") ? "PROXY 127.0.0.1:${proxy_port}" : "DIRECT"; }`;
  return {
    authority,
    proxy_port,
    proxy_script_url: `data:application/x-ns-proxy-autoconfig,${encodeURIComponent(script)}`,
    // Firefox keeps its connections open, and one of them would keep this process alive.
    close: async () => {
      for (const socket of sockets) socket.destroy();
      pages.closeAllConnections();
      await Promise.all([pages, proxy].map((server) => new Promise((resolve) => server.close(resolve))));
    },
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
