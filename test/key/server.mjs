// Test pages for the key test. Each page posts what it sees to /report, and the test reads the event list.
import http from "node:http";
import { readFileSync } from "node:fs";
import { DRAG_PAGES } from "./drag_pages.mjs";
import { editor_page } from "./editor_pages.mjs";
import { hybrid_frame_page, hybrid_frames_page } from "./hybrid_pages.mjs";
import { popup_frame_page, popup_frames_page } from "./popup_pages.mjs";
import { rich_page } from "./rich_pages.mjs";

const REPORTER = `
const page_id = new URLSearchParams(location.search).get("id") ?? "none";
const send = (type, data = {}) => fetch("/report", {
  method: "POST", keepalive: true, headers: { "content-type": "application/json" },
  body: JSON.stringify({ page_id, type, ...data }),
}).catch(() => {});
send("visibility", { state: document.visibilityState });
document.addEventListener("visibilitychange", () => send("visibility", { state: document.visibilityState }));
let scroll_timer;
addEventListener("scroll", () => {
  clearTimeout(scroll_timer);
  scroll_timer = setTimeout(() => send("scroll", {
    y: scrollY, max_y: document.documentElement.scrollHeight - innerHeight,
    field_top: document.getElementById("field")?.getBoundingClientRect().top,
  }), 150);
});
addEventListener("keydown", (event) => send("keydown", { key: event.key, code: event.code }));
// Caret mode draws its cell as a highlight and leaves the selection empty, so a "selection" report covers the selection, else the cell ("oasis-caret" in src/content/caret/find_paint.ts).
const caret_cell = () => CSS.highlights.get("oasis-caret")?.values().next().value;
const shown_range = () => (getSelection().rangeCount ? getSelection().getRangeAt(0) : caret_cell());
// The selection's own text keeps the line breaks between blocks, which a range's text drops.
const report_selection = () => {
  const range = shown_range();
  send("selection", { text: getSelection().rangeCount ? String(getSelection()) : String(range ?? ""), scroll_y: scrollY, pane_top: document.getElementById("pane")?.scrollTop ?? null, top: range ? range.getBoundingClientRect().top : null });
};
// A highlight fires no event, so each frame looks for a new cell. Each paint draws a new range, as each paint of a selection fired a selectionchange.
// With no selection, a cell is reported once, so a key's report does not come again after the next key. Fixtures that act on the caret listen for "caret_cell".
const SELECTED = {};
let reported = null;
const report_change = () => {
  if (getSelection().rangeCount) {
    reported = SELECTED;
    return report_selection();
  }
  const cell = caret_cell() ?? null;
  if (cell === reported) return;
  reported = cell;
  report_selection();
  if (cell) document.dispatchEvent(new Event("caret_cell"));
};
document.addEventListener("selectionchange", report_change);
// A hidden tab runs no animation frames, so the end of the session on a tab switch is checked on the switch itself and once more after it, as the content script may clear the cell after this listener runs.
document.addEventListener("visibilitychange", () => {
  report_change();
  setTimeout(report_change, 0);
});
const watch_cell = () => {
  if (!getSelection().rangeCount) report_change();
  requestAnimationFrame(watch_cell);
};
requestAnimationFrame(watch_cell);
addEventListener("input", (event) => send("input", { value: event.target.value }));
addEventListener("focus", () => send("window_focus"));
const root = document.documentElement;
// The indicator host is in the page, its text is in a closed shadow root, so the label is an attribute.
let last_indicator = "";
// The toast host is found by its layer, because its text sits in a closed shadow root.
// LAYERS.toast in src/shared/layers.ts. The page script cannot import it.
const TOAST_Z_INDEX = "2147483645";
const toast_host = () => [...root.children].find((child) => child.style.zIndex === TOAST_Z_INDEX);
let last_whichkey = "";
let last_whichkey_shape = "";
let toast_shown = false;
new MutationObserver(() => {
  const label = root.querySelector("[data-desertfox-mode]")?.getAttribute("data-desertfox-mode") ?? "";
  if (label !== last_indicator) send("indicator", { label: (last_indicator = label) });
  const whichkey = root.querySelector("[data-desertfox-whichkey]")?.getAttribute("data-desertfox-whichkey") ?? "";
  if (whichkey !== last_whichkey) send("whichkey", { value: (last_whichkey = whichkey) });
  const panel_host = root.querySelector("[data-desertfox-whichkey]");
  const panel_shape = panel_host ? panel_host.getAttribute("data-desertfox-whichkey-dropped") + ":" + panel_host.getAttribute("data-desertfox-whichkey-width") : "";
  if (panel_shape !== last_whichkey_shape) {
    last_whichkey_shape = panel_shape;
    send("whichkey_shape", { dropped: Number(panel_host?.getAttribute("data-desertfox-whichkey-dropped")), width: Number(panel_host?.getAttribute("data-desertfox-whichkey-width") ?? 0), viewport: window.innerWidth });
  }
  const toast_now = Boolean(toast_host());
  if (toast_now !== toast_shown) send(toast_now ? "toast" : "toast_gone");
  toast_shown = toast_now;
}).observe(root, { childList: true });
const report_tree_read = () => {
  const ms = root.getAttribute("data-desertfox-tree-read-ms");
  if (ms === null) return false;
  send("tree_read", { ms: Number(ms), search: location.search });
  return true;
};
if (!report_tree_read()) {
  const observer = new MutationObserver(() => { if (report_tree_read()) observer.disconnect(); });
  observer.observe(root, { attributes: true });
}
`;

const page = (title, body = "", head = "") =>
  `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title>${head}</head><body><h1>${title}</h1>${body}<script>${REPORTER}</script></body></html>`;

const tall_filler = '<div style="height:6000px;background:linear-gradient(#fff,#ccc)"></div>';

// The page still reports each keydown it cancels, so the key probe of the harness works on it. `send` comes from the reporter, which runs later.
const CANCEL_KEYS_IN_CAPTURE = `<script>
  for (const target of [window, document]) for (const type of ["keydown", "keypress", "keyup"])
    target.addEventListener(type, (event) => {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (target === window && type === "keydown" && typeof send === "function") send("keydown", { key: event.key, code: event.code });
    }, true);
</script>`;

const CLIP_WEBM_BASE64 = "GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAAL2EU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHWTbuMU6uEElTDZ1OsggEzTbuMU6uEHFO7a1OsggLg7AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmsCrXsYMPQkBNgIxMYXZmNjMuMS4xMDJXQYxMYXZmNjMuMS4xMDJEiYhA3UwAAAAAABZUrmvYrgEAAAAAAABP14EBc8WIHDcjzCbgU4ucgQAitZyDdW5kiIEAhoVWX1ZQOIOBASPjg4UBKgXyAOCQsIEQuoEQmoECVbCEVbmBAVXugQDsAQAAAAAAAAIAABJUw2f6c3OfY8CAZ8iZRaOHRU5DT0RFUkSHjExhdmY2My4xLjEwMnNz1WPAi2PFiBw3I8wm4FOLZ8igRaOHRU5DT0RFUkSHk0xhdmM2My4xLjEwMiBsaWJ2cHhnyKFFo4hEVVJBVElPTkSHkzAwOjAwOjMwLjAwMDAwMDAwMAAfQ7Z1QSjngQCjvYEAAIDwAgCdASoQABAAAEcIhYWImYSIAgICdaoD+AP6Ag1NtgD+++j//+mTV7YaD/9Mnf/rzAQu4d/660CjrIETiACxAQABEBAAGAAwP/QMAMIA/vvo///pk1e2Gg//TJ3/68wELuHf+utAo6yBJxAAsQEAARAQABgAMD/0DADCAP776P//6ZNXthoP/0yd/+vMBC7h3/rrQKOsgTqYALEBAAEQEAAYADA/9AwAwgD+++j//+mTV7YaD/9Mnf/rzAQu4d/660CjrIFOIACxAQABEBAAGAAwP/QMAMIA/vvo///pk1e2Gg//TJ3/68wELuHf+utAo6yBYagAsQEAARAQABgAMD/0DADCAP776P//6ZNXthoP/0yd/+vMBC7h3/rrQBxTu2uRu4+zgQC3iveBAfGCAbLwgQM=";

// Reports what the media keys change on one video: play and pause, rate, volume, position and picture-in-picture.
const MEDIA_REPORTER = `<script>
function report_media(video, send) {
  const state = () => ({ rate: video.playbackRate, volume: video.volume, muted: video.muted, time: video.currentTime, paused: video.paused });
  for (const type of ["play", "pause", "ratechange", "volumechange", "seeked", "enterpictureinpicture", "leavepictureinpicture"]) video.addEventListener(type, () => send("media_" + type, state()));
  video.textTracks.addEventListener("change", () => send("media_captions", { ...state(), mode: video.textTracks[0]?.mode }));
}
</script>`;

// The reports in arrival order, and a wait that wakes on each new report. A waiter checks the reports and starts
// listening in one synchronous step, and a report is pushed only between steps, so no report falls between the two.
export function create_event_log() {
  const events = [];
  const listeners = new Set();
  function push(event) {
    events.push(event);
    for (const listener of [...listeners]) listener();
  }
  // Resolves with the first report from `mark` on that matches, or with undefined after timeout_ms. A predicate that
  // throws rejects. Every end removes the listener and the timer.
  function wait_for(mark, predicate, timeout_ms) {
    return new Promise((resolve_wait, reject_wait) => {
      let timer;
      const finish = (settle, value) => {
        clearTimeout(timer);
        listeners.delete(look_for_match);
        settle(value);
      };
      function look_for_match() {
        let found;
        try {
          found = events.slice(mark).find(predicate);
        } catch (error) {
          finish(reject_wait, error);
          return;
        }
        if (found) finish(resolve_wait, found);
      }
      listeners.add(look_for_match);
      timer = setTimeout(() => finish(resolve_wait, undefined), timeout_ms);
      look_for_match();
    });
  }
  return { events, push, wait_for };
}

// The font probe page (p63_panel_font_probe): a page script that looks for anything of DesertFox's fonts a page can see, and posts each new view as a font_spy report.
// The scripts are files, not inline, so the page works under a CSP that refuses inline script.
// The policy of each font probe page, by page id.
const FONT_PAGE_POLICIES = { fp_font_src_none: "font-src 'none'", fp_default_self: "default-src 'self'" };
const FONT_SPY = `
const spy_page_id = new URLSearchParams(location.search).get("id") ?? "none";
const fetches = [];
const violations = [];
const font_events = [];
const page_fetch = window.fetch;
window.fetch = function (input, init) { const address = String(input?.url ?? input); if (!address.endsWith("/report")) fetches.push(address); return page_fetch.call(this, input, init); };
document.addEventListener("securitypolicyviolation", (event) => violations.push({ directive: event.violatedDirective, blocked: event.blockedURI, source: event.sourceFile }));
for (const type of ["loading", "loadingdone", "loadingerror"]) document.fonts.addEventListener(type, (event) => font_events.push({ type, families: [...event.fontfaces].map((face) => face.family) }));
const resource_names = [];
new PerformanceObserver((list) => { for (const entry of list.getEntries()) resource_names.push(entry.entryType + " " + entry.initiatorType + " " + entry.name); }).observe({ type: "resource", buffered: true });
const face_view = (face) => {
  const view = {};
  for (let proto = Object.getPrototypeOf(face); proto && proto !== Object.prototype; proto = Object.getPrototypeOf(proto))
    for (const name of Object.getOwnPropertyNames(proto)) { if (name === "constructor") continue; try { const value = face[name]; if (typeof value !== "function" && !(value instanceof Promise)) view[name] = String(value); } catch (error) { view[name] = "throws " + error; } }
  return view;
};
const sheet_view = (sheet) => { let rules; try { rules = [...sheet.cssRules].map((rule) => rule.cssText); } catch (error) { rules = "throws " + error; } return { href: sheet.href, owner: sheet.ownerNode?.nodeName, rules }; };
const snapshot = () => ({
  size: document.fonts.size,
  faces: [...document.fonts].map(face_view),
  check_share_tech: document.fonts.check('14px "Share Tech Mono"'),
  check_jura: document.fonts.check('14px "Jura"'),
  check_absent: document.fonts.check('14px "No Such Face Here"'),
  resources: [...new Set([...resource_names, ...performance.getEntries().map((entry) => entry.entryType + " " + (entry.initiatorType ?? "") + " " + entry.name)])].filter((name) => !name.endsWith("/report")),
  sheets: [...document.styleSheets].map(sheet_view),
  adopted: document.adoptedStyleSheets.length,
  fetches, violations, font_events,
  html_has_extension_address: document.documentElement.outerHTML.includes("moz-extension"),
});
let last_view = "";
const post_view = () => {
  const view = snapshot();
  const text = JSON.stringify(view);
  if (text === last_view) return;
  // Marked sent only after the server took it, so a failed report is tried again at the next tick. A rejection is left to the page console.
  page_fetch("/report", { method: "POST", keepalive: true, headers: { "content-type": "application/json" }, body: JSON.stringify({ page_id: spy_page_id, type: "font_spy", view, text }) }).then((response) => { if (response.ok) last_view = text; });
};
setInterval(post_view, 250);
`;

export function start_server() {
  const event_log = create_event_log();
  const { events } = event_log;
  const server = http.createServer((request, response) => {
    const url = new URL(request.url, "http://x");
    if (url.pathname === "/report" && request.method === "POST") {
      let text = "";
      request.on("data", (chunk) => (text += chunk));
      request.on("end", () => {
        event_log.push({ at_ms: Date.now(), ...JSON.parse(text) });
        if (process.env.KEY_TEST_LOG_REPORTS) { const { page_id, type } = events.at(-1); console.log(`report ${events.at(-1).at_ms} ${page_id} ${type}`); }
        response.writeHead(204).end();
      });
      return;
    }
    if (url.pathname === "/icon.svg") {
      response.writeHead(200, { "content-type": "image/svg+xml" });
      return response.end('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="7" fill="#e8a33d"/><path d="M5 8l2 2 4-4" fill="none" stroke="#fff" stroke-width="2"/></svg>');
    }
    // A second icon with its own bytes and a wide shape, for the key case that checks the favicon save path.
    if (url.pathname === "/icon_card.svg") {
      response.writeHead(200, { "content-type": "image/svg+xml" });
      return response.end('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 12"><rect width="24" height="12" rx="3" fill="#2a7fb8"/></svg>');
    }
    if (url.pathname === "/captions.vtt") {
      response.writeHead(200, { "content-type": "text/vtt" });
      return response.end("WEBVTT\n\n00:00:00.000 --> 00:00:20.000\nA caption\n");
    }
    if (url.pathname === "/tone.wav") {
      // Thirty seconds of silence at 8 kHz, 8 bit mono, so a media element has a source that plays with no network.
      const samples = 8000 * 30;
      const header = Buffer.alloc(44);
      header.write("RIFF", 0); header.writeUInt32LE(36 + samples, 4); header.write("WAVEfmt ", 8); header.writeUInt32LE(16, 16);
      header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22); header.writeUInt32LE(8000, 24); header.writeUInt32LE(8000, 28);
      header.writeUInt16LE(1, 32); header.writeUInt16LE(8, 34); header.write("data", 36); header.writeUInt32LE(samples, 40);
      response.writeHead(200, { "content-type": "audio/wav" });
      return response.end(Buffer.concat([header, Buffer.alloc(samples, 0x80)]));
    }
    if (url.pathname === "/reporter.js" || url.pathname === "/font_spy.js") {
      response.writeHead(200, { "content-type": "text/javascript" });
      return response.end(url.pathname === "/reporter.js" ? REPORTER : FONT_SPY);
    }
    if (url.pathname === "/font_page.css") {
      response.writeHead(200, { "content-type": "text/css" });
      return response.end('body { margin: 0; } .mono { font: 20px "Share Tech Mono", serif; } .sans { font: 20px "Jura", serif; }');
    }
    if (url.pathname === "/font_page") {
      const policy = FONT_PAGE_POLICIES[url.searchParams.get("id")];
      response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", ...(policy && { "content-security-policy": policy }) });
      const id = url.searchParams.get("id") ?? "none";
      const samples = '<p class="mono">Page text naming Share Tech Mono 0123456789</p><p class="sans">Page text naming Jura 0123456789</p>';
      return response.end(`<!doctype html><html><head><meta charset="utf-8"><title>font_page ${id}</title><link rel="stylesheet" href="/font_page.css"><script src="/font_spy.js"></script></head><body><h1>font_page ${id}</h1><p>csp: ${policy ?? "none"}</p>${samples}<script src="/reporter.js"></script></body></html>`);
    }
    if (url.pathname === "/sortable.js") {
      response.writeHead(200, { "content-type": "text/javascript" });
      return response.end(readFileSync(new URL("./vendor/Sortable.min.js", import.meta.url)));
    }
    if (url.pathname === "/clip.webm") {
      // Thirty seconds of a 16 px orange square, one frame per 5 s and no sound: a video track for picture-in-picture, which refuses audio alone. Made with ffmpeg from the lavfi color source.
      response.writeHead(200, { "content-type": "video/webm" });
      return response.end(Buffer.from(CLIP_WEBM_BASE64, "base64"));
    }
    // A `cacheable` page may enter the back-forward cache, which Firefox keeps a no-store page out of.
    response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": url.searchParams.has("cacheable") ? "no-cache" : "no-store" });
    const id = url.searchParams.get("id") ?? "none";
    if (url.pathname === "/drag") return response.end(page(`drag ${id}`, DRAG_PAGES[id.split("_")[0]] ?? ""));
    if (url.pathname === "/popup_frames" || url.pathname === "/popup_frame") {
      const { body, head } = url.pathname === "/popup_frames" ? popup_frames_page(id, request.socket.localPort) : popup_frame_page();
      return response.end(page(`${url.pathname.slice(1)} ${id}`, body, head));
    }
    if (url.pathname === "/hybrid_frames" || url.pathname === "/hybrid_frame") {
      const { body, head } = url.pathname === "/hybrid_frames" ? hybrid_frames_page(id, request.socket.localPort) : hybrid_frame_page(url.searchParams.get("kind"));
      return response.end(page(`${url.pathname.slice(1)} ${id}`, body + tall_filler, head));
    }
    if (url.pathname === "/field") {
      return response.end(page(`field ${id}`, '<input id="field" autofocus>', "<script>addEventListener('load', () => document.getElementById('field').focus())</script>"));
    }
    // A page with no doctype, which Firefox lays out in quirks mode.
    if (url.pathname === "/quirks") return response.end(page(`quirks ${id}`).replace("<!doctype html>", ""));
    if (url.pathname === "/rich") return response.end(page(`rich ${id}`, rich_page(id).body));
    if (url.pathname === "/editor") return response.end(page(`editor ${id}`, editor_page(id).body));
    if (url.pathname === "/switch_field") {
      // A field the page focuses as it loads and each time its tab is shown, as a chat page focuses its prompt. F2 focuses it too, as a page shortcut would.
      // The show listener sits on the document after DesertFox's, so it runs second. With `_early` in the id it is a window capture listener, which runs first. `_delay` focuses 300 ms after the show and `_late` 1500 ms after.
      // An `_outer` id focuses nothing itself and holds a same-origin frame of this page with `_inner` in place of `_outer`, which focuses its own field. The page reports each focus, and where the focus is after each show focus.
      const delay_ms = id.includes("_late") ? 1500 : id.includes("_delay") ? 300 : 0;
      const frame = id.includes("_outer") ? `<iframe id="inner" src="/switch_field?id=${id.replace("_outer", "_inner")}" style="display:block;width:300px;height:200px"></iframe>` : "";
      const script = `<script>
        const focus_field = () => ${id.includes("_outer") ? "undefined" : 'document.getElementById("field").focus()'};
        const show_focus = () => (focus_field(), send("show_focused", { id: document.activeElement?.id }));
        const on_show = () => document.hidden || (${delay_ms} ? setTimeout(show_focus, ${delay_ms}) : show_focus());
        ${id.includes("_early") ? 'addEventListener("visibilitychange", on_show, true)' : 'document.addEventListener("visibilitychange", on_show)'};
        addEventListener("load", focus_field);
        addEventListener("keydown", (event) => event.key === "F2" && focus_field());
        addEventListener("focusin", (event) => send("focused", { id: event.target.id }));
      </script>`;
      return response.end(page(`switch_field ${id}`, `<input id="field">${frame}${tall_filler}${script}`));
    }
    if (url.pathname === "/refocus") {
      // A field the page fights to keep focused, as a login form or a chat prompt does. The id picks the ways it refocuses, each a word in the id:
      // `auto` an autofocus attribute, `login` a sign-in form with autocomplete, `vis` a focus on each show and on window focus,
      // `blur` a focus inside the field's own blur handler, `blurt` the same a tick later.
      // `ce` a contenteditable prompt in place of the input, as a chat page has, and `heavy` 40 ms of work per refocus, as a large app renders.
      // `window.refocus_count` counts the focus calls, so a test can see a blur and refocus loop.
      const has = (word) => id.split("_").includes(word);
      const field = has("login")
        ? `<form id="login" action="/page" onsubmit="return false"><input id="field" name="email" type="email" autocomplete="username" ${has("auto") ? "autofocus" : ""}><input id="password" name="password" type="password" autocomplete="current-password"><button>Sign in</button></form>`
        : has("ce")
          ? `<div id="field" contenteditable="true" ${has("auto") ? "autofocus" : ""} style="min-height:2em;border:1px solid"></div>`
          : `<input id="field" ${has("auto") ? "autofocus" : ""}>`;
      const script = `<script>
        window.refocus_count = 0;
        const field = document.getElementById("field");
        const refocus = () => {
          window.refocus_count++;
          ${has("heavy") ? "for (const until = performance.now() + 40; performance.now() < until; );" : ""}
          field.focus();
        };
        ${has("vis") ? 'document.addEventListener("visibilitychange", () => document.hidden || refocus()); addEventListener("focus", refocus);' : ""}
        ${has("blur") ? 'field.addEventListener("blur", refocus);' : ""}
        ${has("blurt") ? 'field.addEventListener("blur", () => setTimeout(refocus));' : ""}
        addEventListener("focusin", (event) => send("focused", { id: event.target.id }));
      </script>`;
      return response.end(page(`refocus ${id}`, `${field}${tall_filler}${script}`));
    }
    if (url.pathname === "/aligned") {
      return response.end(page(`aligned ${id}`, `${tall_filler}<input id="field">${tall_filler}`));
    }
    if (url.pathname === "/controls") {
      // A text field and a checkbox up top, a control in a disabled fieldset that ]i skips, and a text field far below. The page reports each focus.
      const controls = '<input id="first"><input type="checkbox" id="box"><fieldset disabled><input id="off"></fieldset>' + tall_filler + '<input id="last">';
      // A `_boxfocus` id has the page focus the checkbox as it parses, so a load window opens on a focus that is no field and takes none for its focus_on_load target.
      const self_focus = id.includes("_boxfocus") ? "<script>document.getElementById('box').focus()</script>" : "";
      return response.end(page(`controls ${id}`, controls + self_focus, "<script>addEventListener('focusin', (event) => send('focused', { id: event.target.id }))</script>"));
    }
    if (url.pathname === "/item_covered") {
      // Ten rows of a link each, 100 px high, or a quarter of the window in the `_bar` page so that it scrolls at any window size. A `_scroll` id puts them in a 300 px box with its own scroll above a text block, so the lower rows are inside the window but clipped by the box edge. A `_bar` id puts them in the page under a fixed bar that covers the top 45% of the window.
      const row_height = id.includes("_scroll") ? "100px" : "25vh";
      const rows = Array.from({ length: 10 }, (_, index) => `<div class="row" style="height:${row_height};margin:0 0 0 20px;width:500px"><a id="r${index}" href="#r${index}">Row ${index} title</a></div>`).join("");
      const body = id.includes("_scroll")
        ? `<div id="sc" style="height:300px;overflow-y:auto;width:560px">${rows}</div><p style="height:600px">Text under the box.</p>`
        : `<div id="bar" style="position:fixed;top:0;left:0;right:0;height:45vh;background:#ccc;z-index:10">bar</div><div style="margin-top:45vh">${rows}</div><p style="height:600px">Text under the rows.</p>`;
      return response.end(page(`item_covered ${id}`, body, "<script>addEventListener('focusin', (event) => send('focused', { id: event.target.id }))</script>"));
    }
    if (url.pathname === "/item_list" || url.pathname === "/item_frame") {
      // Ten cards with a title link each, which the item finder takes for a list. The list is in the markup, so a page that starts in item mode finds it when it loads. A `_frame` id adds a same-origin frame with a list of its own, and a `_field` id a text field.
      const prefix = url.pathname === "/item_list" ? "c" : "f";
      // A `_boxes` id gives the first four cards a native checkbox, a role=checkbox div, a plain span that a site row would name (`.star`) and nothing. Each click on one is recorded in the `toggled` data attribute of the root element.
      // A `_switch` id swaps them for a role=switch that carries aria-pressed (a like button, never pressed) and a plain role=switch.
      const switches = ['<button role="switch" aria-pressed="false" aria-checked="false" id="box0">like</button>', '<button role="switch" aria-checked="false" id="box1">notify</button>'];
      // A `_mixed` id gives the first three cards an unchecked native checkbox, an unchecked role=switch and a checked role=switch. A switch flips its own aria-checked when clicked.
      const flip = `onclick="this.setAttribute('aria-checked', String(this.getAttribute('aria-checked') !== 'true'))"`;
      const mixed = ['<input type="checkbox" id="box0">', `<button role="switch" aria-checked="false" id="box1" ${flip}>a</button>`, `<button role="switch" aria-checked="true" id="box2" ${flip}>b</button>`];
      // A `_hidden` id gives the first three cards an opacity:0 checkbox inside a label, a checked one with a `label[for]` and one with no label.
      const hidden = ['<label><input type="checkbox" id="box0" style="opacity:0;position:absolute">first</label>', '<input type="checkbox" id="box1" checked style="opacity:0;position:absolute"><label for="box1">second</label>', '<input type="checkbox" id="box2" style="opacity:0;position:absolute">'];
      const boxes = id.includes("_hidden") ? hidden : id.includes("_mixed") ? mixed : id.includes("_switch") ? switches : ['<input type="checkbox" id="box0">', '<div role="checkbox" aria-checked="false" id="box1" tabindex="0">box</div>', '<span class="star" id="box2">star</span>', ""];
      // A `_tfield` id puts a text field in the sixth card.
      // A `_fold` id gives card 0 a details with a summary and card 1 an aria-expanded button that flips its own state when clicked.
      const folds = ['<details id="fold0"><summary>more</summary>hidden text</details>', `<button id="exp1" aria-expanded="false" onclick="this.setAttribute('aria-expanded', String(this.getAttribute('aria-expanded') !== 'true'))">more</button>`];
      // A `_media` id gives card 0 a source-less video, whose play() flips `paused` at once, and card 1 the same video behind a details, which Space folds first.
      const video = (name) => `<video id="${name}" muted style="width:40px;height:20px"></video>`;
      const medias = [video("vid0"), `<details id="mfold1"><summary>more</summary>text</details>${video("vid1")}`];
      const extra = (index) => (id.includes("_media") ? (medias[index] ?? "") : id.includes("_boxes") ? (boxes[index] ?? "") : id.includes("_fold") ? (folds[index] ?? "") : id.includes("_tfield") && index === 5 ? '<input id="in5">' : "");
      const record = id.includes("_boxes") ? "<script>document.documentElement.dataset.toggled = ''; document.addEventListener('click', (event) => { if (event.target.id?.startsWith('box')) document.documentElement.dataset.toggled += (document.documentElement.dataset.toggled ? ',' : '') + event.target.id; });</script>" : "";
      const cards_html = Array.from({ length: id.includes("_sections") ? 6 : 10 }, (_, index) => `<div class="card" style="height:100px;margin:0 0 20px 20px;width:500px"><h3 style="margin:0"><a id="${prefix}${index}" href="#${prefix}${index}">Result number ${index} title</a></h3><span>snippet ${index}</span>${extra(index)}</div>`);
      // A `_dyn` id draws the cards from a script, each with a native checkbox `x<n>`, counts its draws in the `drawn` data attribute, and, with `_nobox`, leaves the box out of card 2, with `_vanish` removes a card when its box is clicked, with `_even` the even cards carry the class `even` for a site row, with `_redraw` draws the list again on each click on a box, and draws them again when a test sets the `draw` data attribute of the root element to the card numbers: every node is new, the checked boxes stay checked, and a number left out is a removed card. A `_dynbare` id gives every card the same link address and a `_noid` id leaves `data-id` out, so the rows are told apart by their place only.
      const dyn_script = `<div id="dyn"></div><script>
        const dyn = document.getElementById("dyn");
        const bare = ${id.includes("_dynbare")};
        const nobox = ${id.includes("_nobox")};
        const noid = ${id.includes("_noid")};
        const vanish = ${id.includes("_vanish")};
        let shown = [];
        const card = (number) => '<div class="card' + (number % 2 === 0 ? " even" : "") + '"' + (noid ? "" : ' data-id="d' + number + '"') + ' style="height:100px;margin:0 0 20px 20px;width:500px"><h3 style="margin:0"><a id="c' + number + '" href="' + (bare ? "#same" : "#c" + number) + '">Result number ' + number + ' title</a></h3><span>snippet ' + number + '</span>' + (nobox && number === 2 ? "" : '<input type="checkbox" id="x' + number + '">') + '</div>';
        const draw = (numbers) => {
          shown = numbers;
          const checked = new Set([...dyn.querySelectorAll("input:checked")].map((box) => box.id));
          dyn.innerHTML = numbers.map(card).join("");
          for (const box of dyn.querySelectorAll("input")) box.checked = checked.has(box.id);
          document.documentElement.dataset.drawn = String(Number(document.documentElement.dataset.drawn ?? 0) + 1);
        };
        draw([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
        // A \`_redraw\` id draws the list again on every click on a checkbox, as a page that re-renders its list on a change.
        if (${id.includes("_redraw")}) dyn.addEventListener("click", (event) => { if (event.target.matches?.("input")) draw(shown); });
        // A \`_vanish\` id removes a card when its box is clicked, as a filtered task list does.
        if (vanish) dyn.addEventListener("click", (event) => { if (event.target.matches?.("input")) draw(shown.filter((number) => "x" + number !== event.target.id)); });
        new MutationObserver(() => draw(document.documentElement.dataset.draw.split(",").filter(Boolean).map(Number))).observe(document.documentElement, { attributes: true, attributeFilter: ["data-draw"] });
      </script>`;
      const cards = id.includes("_dyn") ? dyn_script : (id.includes("_sections") ? "" : cards_html.join("")) + record;
      // A `_sections` id puts the first six cards in three sections of two, each with a heading, which the item finder nests into a list with sections.
      const section_cards = id.includes("_sections") ? Array.from({ length: 3 }, (_, section) => `<section class="sec" style="width:540px"><h2 style="margin:0 0 0 20px">Section ${section}</h2>${cards_html.slice(section * 2, section * 2 + 2).join("")}</section>`).join("") : "";
      const frame = url.pathname === "/item_list" && id.includes("_frame") ? `<iframe id="inner" src="/item_frame?id=${id}_inner" style="display:block;width:560px;height:300px"></iframe>` : "";
      const field = id.includes("_field") ? '<input id="q">' : "";
      // A `_slow` id holds the load open for 2.5 s with an image, so a key can land before the load completes.
      const slow = id.includes("_slow") ? '<img src="/slow_pixel?ms=2500">' : "";
      return response.end(page(`${url.pathname.slice(1)} ${id}`, field + slow + frame + section_cards + cards, "<script>addEventListener('focusin', (event) => send('focused', { id: event.target.id }))</script>"));
    }
    if (url.pathname === "/hn_thread") {
      // A stand-in for Hacker News. The thread is a story row and seven comments (k0 to k6) as `tr.athing.comtr` with the depth in `td.ind[indent]`: k0 holds k1 (which holds k2) and k3, k4 holds k5, k6 stands alone. Clicking an `a.togg` folds like the site: the row gets `coll`, the rows below it that are deeper get `noshow`, and each click is recorded in the `clicks` data attribute of the root element.
      const depths = [0, 1, 2, 1, 0, 1, 0];
      const story = '<tr class="athing" id="story"><td><span class="titleline"><a href="#story_link">The story</a></span></td></tr>';
      const comment = (depth, index) => `<tr class="athing comtr" id="k${index}"><td><table><tbody><tr><td class="ind" indent="${depth}"><img src="s.gif" height="1" width="${depth * 40}"></td><td><span class="comhead"><a class="togg clicky" href="javascript:void(0)">[-]</a></span><div class="comment" style="height:40px">comment k${index}</div></td></tr></tbody></table></td></tr>`;
      const rows = story + depths.map(comment).join("");
      const script = `<style>.noshow { display: none }</style><script>
        document.documentElement.dataset.clicks = "";
        const depth_of = (row) => Number(row.querySelector("td.ind").getAttribute("indent"));
        document.addEventListener("click", (event) => {
          const row = event.target.closest?.("a.togg")?.closest("tr.comtr");
          if (!row) return;
          const folded = row.classList.toggle("coll");
          row.querySelector(".comment").classList.toggle("noshow", folded);
          // Opening a row keeps the replies of a descendant that is still folded hidden, as the site does.
          let folded_depth = Infinity;
          for (let next = row.nextElementSibling; next && depth_of(next) > depth_of(row); next = next.nextElementSibling) {
            const depth = depth_of(next);
            if (depth <= folded_depth) folded_depth = Infinity;
            const under_fold = depth > folded_depth;
            next.classList.toggle("noshow", folded || under_fold);
            if (!folded && !under_fold && next.classList.contains("coll")) folded_depth = depth;
          }
          document.documentElement.dataset.clicks += row.id + ",";
        });
      </script>`;
      return response.end(page(`${url.pathname.slice(1)} ${id}`, `<table><tbody>${rows}</tbody></table>${tall_filler}`, script));
    }
    if (url.pathname === "/reddit_thread") {
      // A stand-in for a Reddit thread: `shreddit-comment[depth] > details > summary` with the replies nested in `div#comment-children`. The summary ids are k0 to k6: k0 holds k1 (which holds k2) and k3, k4 holds k5, k6 stands alone. The native `details` folds on a click of its summary. Closed replies keep their boxes, as on the site, and only `checkVisibility()` tells. k4 starts folded. Each click is recorded in the `clicks` data attribute of the root element.
      // An id with `_long` builds the live markup: the text is `div > div > [slot=comment]` under the details, with the replies beside it, and k0's text is 3000 px tall, taller than the window. The text elements have ids `t<index>` so a test can tell a reply's text from the parent's. k1 has no text of its own, as a deleted comment has none, while its reply k2 has.
      const body = (index) => (id.includes("_long") ? index === 1 ? "" : `<div><div><div slot="comment" id="t${index}" style="height:${index === 0 ? 3000 : 30}px">body k${index}</div></div></div>` : `<div style="height:30px">body k${index}</div>`);
      const comment = (index, children = "", open = true) => `<shreddit-comment depth="${{ 0: 0, 1: 1, 2: 2, 3: 1, 4: 0, 5: 1, 6: 0 }[index]}" style="display:block"><details${open ? " open" : ""}><summary id="k${index}" style="height:36px;display:block">author k${index}</summary>${body(index)}<div id="comment-children">${children}</div></details></shreddit-comment>`;
      const tree = comment(0, comment(1, comment(2)) + comment(3)) + comment(4, comment(5), false) + comment(6);
      const script = `<script>
        document.documentElement.dataset.clicks = "";
        document.addEventListener("click", (event) => {
          const head = event.target.closest?.("summary");
          if (head) document.documentElement.dataset.clicks += head.id + ",";
        });
      </script>`;
      return response.end(page(`reddit_thread ${id}`, `<shreddit-comment-tree><section>${tree}</section></shreddit-comment-tree>${tall_filler}`, script));
    }
    if (url.pathname === "/old_reddit") {
      // A stand-in for an old.reddit.com thread (markup and the collapse CSS after reddit-archive/reddit): `div.thing.comment` holds `div.entry` with a tagline `a.expand`, and the replies sit in a sibling `div.child`. A collapsed comment hides its text, buttons (the permalink sits there) and child, as the site's CSS does. o0 holds the reply o1, o2 stands alone and o3 starts collapsed. Each vote arrow counts its clicks, and a click on `a.expand` flips `collapsed` as the site's togglecomment does.
      const comment = (index, children = "", collapsed = false) => `<div class="thing comment ${collapsed ? "collapsed" : "noncollapsed"}" id="o${index}" style="display:block"><div class="midcol"><div class="arrow up" id="up${index}" style="width:10px;height:10px"></div></div><div class="entry" id="e${index}"><p class="tagline"><a href="javascript:void(0)" class="expand" id="exp${index}">[${collapsed ? "+" : "-"}]</a> user${index}</p><div class="usertext" style="height:30px">body o${index}</div><ul class="buttons"><li><a class="bylink" id="link${index}" href="#o${index}">permalink</a></li></ul></div><div class="child"><div class="sitetable">${children}</div></div></div>`;
      const style = "<style>.collapsed .usertext, .collapsed .buttons, .collapsed .child { display: none }</style>";
      const script = `<script>
        document.documentElement.dataset.clicks = "";
        document.addEventListener("click", (event) => {
          const arrow = event.target.closest?.(".arrow");
          if (arrow) document.documentElement.dataset.clicks += arrow.id + ",";
          const head = event.target.closest?.("a.expand");
          if (!head) return;
          const thing = head.closest(".thing");
          const folded = thing.classList.toggle("collapsed");
          thing.classList.toggle("noncollapsed", !folded);
          head.textContent = folded ? "[+]" : "[-]";
          document.documentElement.dataset.clicks += head.id + ",";
        });
      </script>`;
      return response.end(page(`old_reddit ${id}`, `${style}<div class="thing link"><a class="title" id="post" href="#post">post</a></div>${comment(0, comment(1))}${comment(2)}${comment(3, comment(4), true)}${tall_filler}`, script));
    }
    if (url.pathname === "/aria_tree") {
      // A stand-in for an ARIA tree widget, as GitHub's file tree and Microsoft Learn's contents build one: nested `role=treeitem` with `aria-level` and `aria-expanded`, the children in a `role=group`, and a `role=none` wrapper between a group and its treeitem. The treeitems are t0 to t6: t0 holds t1 (which holds t2) and t3, t4 holds t5 and starts folded, t6 stands alone. The tree folds on ArrowLeft and ArrowRight and reads `keyCode` alone, as Learn does. Each key is recorded in the `keys` data attribute of the root element as its key code and the treeitem it reached. An id with `_ad` makes the tree itself focusable and moves its focus by `aria-activedescendant`, an id with `_lazy` shows a branch's children only 600 ms after it opens, and an id with `_nolevel` leaves out the `aria-level` attributes.
      const item = (index, level, children = "", open) => `<div role="treeitem" id="t${index}" ${id.includes("_nolevel") ? "" : `aria-level="${level}" `}tabindex="-1"${open === undefined ? "" : ` aria-expanded="${open}"`}><div class="label" style="height:36px">item t${index}</div>${children && `<div role="group" style="${open ? "" : "display:none"}">${children}</div>`}</div>`;
      const wrapped = (inner) => `<div role="none">${inner}</div>`;
      const tree = item(0, 1, wrapped(item(1, 2, wrapped(item(2, 3)), true)) + wrapped(item(3, 2)), true) + item(4, 1, wrapped(item(5, 2)), false) + item(6, 1);
      const script = `<script>
        document.documentElement.dataset.keys = "";
        document.addEventListener("keydown", (event) => {
          const item = event.target.closest?.("[role=treeitem]");
          if (!item || (event.keyCode !== 37 && event.keyCode !== 39)) return;
          document.documentElement.dataset.keys += event.keyCode + ":" + item.id + ",";
          const expanded = item.getAttribute("aria-expanded");
          if (expanded === null) return;
          const open = event.keyCode === 39;
          if (open === (expanded === "true")) return;
          item.setAttribute("aria-expanded", String(open));
          const group = item.querySelector(":scope > [role=group]");
          // A \`_lazy\` id sets aria-expanded at once and adds the children 600 ms later, as a tree that loads them on demand does.
          if (open && ${id.includes("_lazy")}) setTimeout(() => (group.style.display = ""), 600);
          else group.style.display = open ? "" : "none";
        });
      </script>`;
      const active = id.includes("_ad") ? ' aria-activedescendant="t0" tabindex="0"' : "";
      return response.end(page(`aria_tree ${id}`, `<div role="tree" style="width:400px"${active}>${tree}</div>${tall_filler}`, script));
    }
    if (url.pathname === "/links") {
      // Two links up top, an anchor without href that ]l skips, and a link far below. The page reports each focus.
      const links = '<a href="#a" id="first">one</a> <a id="bare">bare</a> <a href="#b" id="second">two</a>' + tall_filler + '<a href="#c" id="last">three</a>';
      return response.end(page(`links ${id}`, links, "<script>addEventListener('focusin', (event) => send('focused', { id: event.target.id })); addEventListener('hashchange', () => send('hash', { hash: location.hash }))</script>"));
    }
    if (url.pathname === "/clipboard") {
      // A stand-in for the Sheets grid editor: a parked, empty, focused box that records the clipboard events it gets (and cancels them when the id has "cancel", as Sheets does, and stops their propagation when it has "stop") (type, whether the browser sent it, and the text it carries) in a data attribute.
      const editor = '<div style="position:absolute;top:-10000px;left:0"><div id="waffle-rich-text-editor" contenteditable="true" style="outline:0"></div></div>';
      const record = `<script>
        const editor = document.getElementById("waffle-rich-text-editor");
        document.documentElement.dataset.clip = "";
        const cancels = location.search.includes("cancel");
        const stops = location.search.includes("stop");
        for (const type of ["cut", "copy", "paste"]) editor.addEventListener(type, (event) => { if (cancels) event.preventDefault(); if (stops) event.stopImmediatePropagation(); document.documentElement.dataset.clip += type + ":" + event.isTrusted + ":" + (event.clipboardData?.getData("text/plain") ?? "") + ","; });
        editor.focus();
      </script>`;
      return response.end(page(`clipboard ${id}`, editor + record));
    }
    if (url.pathname === "/closed_field") {
      // A field inside a closed root and a plain button outside. F9 focuses the inner field and F2 the outer one (not F10, whose key-up moves Firefox focus to the menu bar), because the test cannot reach into a closed root. With autofocus in the id, the inner field takes the focus at load. A button sits after the field in the root, so Tab moves focus inside it; "open" in the id makes the root open.
      const build = `<div id="host"></div><button id="outside">outside</button><script>
        const inner = document.getElementById("host").attachShadow({ mode: location.search.includes("open") ? "open" : "closed" });
        inner.innerHTML = '<input id="inner"><button id="inner_button">inner</button>';
        addEventListener("keydown", (event) => {
          if (event.key === "F9") inner.getElementById("inner").focus();
          if (event.key === "F2") document.getElementById("outside").focus();
        });
        if (location.search.includes("autofocus")) addEventListener("load", () => inner.getElementById("inner").focus());
      </script>`;
      return response.end(page(`closed_field ${id}`, build));
    }
    if (url.pathname === "/framed") {
      const frame = '<iframe id="inner" src="/page?id=inner" style="width:300px;height:200px"></iframe>';
      return response.end(page(`framed ${id}`, frame, "<script>addEventListener('load', () => document.getElementById('inner').contentWindow.focus())</script>"));
    }
    if (url.pathname === "/frame_inner") return response.end(page(`frame_inner ${id}`, tall_filler));
    if (url.pathname === "/frames") {
      // A same-origin frame, a frame from another origin (localhost is not 127.0.0.1), and a 10 px tracking frame from another origin too. The top page is tall, so a scroll of it shows where the keys went.
      const port = request.socket.localPort;
      const frames = `<iframe id="same" src="/frame_inner?id=${id}_same" style="display:block;width:300px;height:200px"></iframe><iframe id="cross" src="http://localhost:${port}/frame_inner?id=${id}_cross" style="display:block;width:300px;height:200px"></iframe><iframe id="tiny" src="http://localhost:${port}/frame_inner?id=${id}_tiny" style="display:block;width:10px;height:10px"></iframe>`;
      return response.end(page(`frames ${id}`, frames + tall_filler));
    }
    if (url.pathname === "/frame_links") return response.end(page(`frame_links ${id}`, `<a href="/page?id=${id}_one">one</a> <a href="/page?id=${id}_two">two</a>`));
    if (url.pathname === "/frames_hints") {
      // A link in the top page, a same-origin frame and an about:blank frame the top page reads into, a frame of another origin with two links in view, and a second such frame 3000 px down, outside the first viewport.
      // Each frame is 200 px tall, so the links at about 131 px down show. The about:blank frame gets its one link from the top page's script.
      const port = request.socket.localPort;
      const frame = (name, origin, extra_style) => `<iframe id="${name}" src="${origin}/frame_links?id=${id}_${name}" style="display:block;width:300px;height:200px;${extra_style}"></iframe>`;
      const blank = `<iframe id="blank" style="display:block;width:300px;height:60px"></iframe><script>document.getElementById("blank").contentDocument.body.innerHTML = '<a href="/page?id=${id}_blank">blank</a>';</script>`;
      return response.end(page(`frames_hints ${id}`, `<a href="/page?id=${id}_top">top</a>${frame("same", "", "")}${blank}${frame("cross", `http://localhost:${port}`, "")}${frame("below", `http://localhost:${port}`, "margin-top:3000px")}` + tall_filler));
    }
    if (url.pathname === "/frame_field") return response.end(page(`frame_field ${id}`, `<input id="cross_field" type="text"> <p id="cross_text">words in a frame</p>`));
    if (url.pathname === "/frames_field") {
      // A text field and a paragraph in a frame of another origin, for picks across frames that focus a field or start the caret.
      const port = request.socket.localPort;
      return response.end(page(`frames_field ${id}`, `<iframe id="cross" src="http://localhost:${port}/frame_field?id=${id}_cross" style="display:block;width:300px;height:200px"></iframe>` + tall_filler));
    }
    if (url.pathname === "/hidden_input_frame") {
      // A stand-in for the Google Docs editor: on load the page writes a contenteditable into an offscreen same-origin frame and focuses it.
      // The frame is made the way Docs makes it, with `src="javascript:undefined"`, so its content script starts in the written document.
      // A frame with no src gets its script in the first about:blank document, and `document.open` then removes that script's listeners.
      // The frame's box is the one measured on Docs (625 by 1 at top -10000), and its document is taller than the frame, so a scroll key that lands in the frame shows as a scroll of it.
      // With keyup_refocus in the id, the page focuses the editor again on an Escape keyup in the top document, as Docs does (measured on a real document).
      // With shift_moves_focus in the id, a Shift keydown in the frame moves the focus to the title field, so the keydown and the keyup of one press land in two frames.
      // The top page and the frame report each keyup they get, so a case can tell which half of a press a page saw.
      // With refocus_field in the id, the page puts the focus back in the editor whenever the frame loses it, as an editor that insists on the focus does. With refocus_frame it focuses the frame element, which leaves the frame in normal mode.
      const script = `<script>addEventListener("load", () => {
        const frame = document.createElement("iframe");
        frame.id = "input_frame";
        frame.tabIndex = -1;
        frame.src = "javascript:undefined";
        frame.style.cssText = "position:absolute;top:-10000px;left:0;width:625px;height:1px;border:0;opacity:0";
        document.body.append(frame);
        const inner = frame.contentDocument;
        inner.open();
        inner.write('<!doctype html><body><div id="editor" contenteditable="true"></div><div style="height:400px"></div></body>');
        inner.close();
        const editor = inner.getElementById("editor");
        // The frame reports its keys under its own id, so the key probe can tell that the frame takes them.
        inner.defaultView.addEventListener("keydown", (event) => fetch("/report", {
          method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ page_id: page_id + "_frame", type: "keydown", key: event.key, code: event.code }),
        }));
        inner.defaultView.addEventListener("keyup", (event) => fetch("/report", {
          method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ page_id: page_id + "_frame", type: "keyup", key: event.key, code: event.code }),
        }));
        addEventListener("keyup", (event) => send("keyup", { key: event.key, code: event.code }));
        // How often the frame's window took the focus, on the body so an extension script can read it. A hand-off loop shows as a count that keeps growing.
        let frame_focuses = 0;
        inner.defaultView.addEventListener("focus", () => (document.body.dataset.frameFocuses = ++frame_focuses));
        // Docs focuses its editor on a mouse press anywhere in the document.
        addEventListener("mousedown", () => editor.focus());
        if (page_id.includes("refocus_field")) inner.defaultView.addEventListener("blur", () => setTimeout(() => editor.focus()));
        if (page_id.includes("refocus_frame")) inner.defaultView.addEventListener("blur", () => setTimeout(() => frame.focus()));
        if (page_id.includes("keyup_refocus")) addEventListener("keyup", (event) => {
          if (event.key === "Escape") { inner.defaultView.focus(); editor.focus(); }
        });
        if (page_id.includes("shift_moves_focus")) inner.defaultView.addEventListener("keydown", (event) => {
          if (event.key === "Shift") document.getElementById("title").focus();
        });
        editor.focus();
      })</script>`;
      // With title_input in the id, the page shows a field of its own above the document, as Docs does with its title.
      const title_input = id.includes("title_input") ? '<input id="title">' : "";
      return response.end(page(`hidden_input_frame ${id}`, title_input + tall_filler, script));
    }
    // A frame whose whole document is the editor, as an iframe rich-text editor makes it: the body is contenteditable, or the document is in designMode. The body takes the focus and cannot be blurred.
    if (url.pathname === "/body_editor_frame" || url.pathname === "/design_mode_frame") {
      const turn_on = url.pathname === "/design_mode_frame" ? 'document.designMode = "on"' : 'document.body.contentEditable = "true"';
      const frame = `<iframe id="inner" src="/body_editor?id=${id}_frame&turn_on=${encodeURIComponent(turn_on)}" style="width:300px;height:200px"></iframe>`;
      const focus_body = "<script>addEventListener('load', () => { const inner = document.getElementById('inner'); inner.contentWindow.focus(); inner.contentDocument.body.focus(); })</script>";
      return response.end(page(`body_editor_frame ${id}`, frame + focus_body));
    }
    if (url.pathname === "/body_editor") return response.end(page(`body_editor ${id}`, `${tall_filler}<script>${url.searchParams.get("turn_on")}</script>`));
    if (url.pathname === "/cell_editor" || url.pathname === "/grid") {
      // /grid is the same page that also records, in `data-grid`, the key code of each arrow keydown the editor gets, with an s after it when Shift was held, so a test sees what a site mode sent.
      // A stand-in for the Google Sheets cell editor: one contenteditable that holds the focus from load on. While a cell is only selected it is parked off screen, empty and with no width.
      // Enter starts an edit, which moves the box over a cell and gives it a width, and Enter again or Escape ends it. A plain input sits below, for the sites that turn escape_to_page on. A double-click on the cell starts an edit with no key, and a click on it ends one.
      const editor = '<div id="cell" style="position:fixed;top:100px;left:100px;width:114px;height:20px"></div><div id="box" style="position:absolute;top:-10000px;left:0"><div id="waffle-rich-text-editor" contenteditable="true" style="outline:0"></div></div><input id="plain" style="position:fixed;top:200px;left:100px">';
      const script = `<script>
        const box = document.getElementById("box");
        const editor = document.getElementById("waffle-rich-text-editor");
        let editing = false;
        function start_edit() { editing = true; box.style.cssText = "position:fixed;top:100px;left:100px;min-width:114px;background:#fff"; }
        function end_edit() { editing = false; box.style.cssText = "position:absolute;top:-10000px;left:0"; editor.textContent = ""; }
        addEventListener("keydown", (event) => {
          // Escape cancels an edit, as Sheets does. It leaves the key alone, so a swallowed Escape shows as an edit that never ends.
          if (event.key === "Escape") return void (editing && end_edit());
          if (event.key !== "Enter") return;
          event.preventDefault();
          if (editing) end_edit(); else start_edit();
        });
        const cell = document.getElementById("cell");
        cell.addEventListener("dblclick", start_edit);
        cell.addEventListener("click", end_edit);
        document.documentElement.dataset.grid = "";
        editor.addEventListener("keydown", (event) => { if (event.keyCode >= 37 && event.keyCode <= 40) document.documentElement.dataset.grid += event.keyCode + (event.shiftKey ? "s" : "") + ","; });
        editor.focus();
      </script>`;
      return response.end(page(`cell_editor ${id}`, editor + tall_filler + script));
    }
    // The head and the open body tag at once, the content after `ms`: a page whose height and width arrive late. Firefox hands no key to a document that has no body yet, so the body tag must come first.
    if (url.pathname === "/slow_body") {
      const [head, rest] = page(`slow_body ${id}`, tall_filler + '<div style="width:3000px;height:1px"></div>').split("<h1>");
      response.write(head);
      // With `tail_ms` the page also holds its last script, so the content is in while the document still loads.
      const tail_ms = Number(url.searchParams.get("tail_ms") ?? 0);
      const script_at = tail_ms ? rest.lastIndexOf("<script>") : rest.length;
      return void setTimeout(() => {
        response.write("<h1>" + rest.slice(0, script_at));
        setTimeout(() => response.end(rest.slice(script_at)), tail_ms);
      }, Number(url.searchParams.get("ms")));
    }
    // Answers after `ms`, so a page that embeds it stays in its load that long.
    if (url.pathname === "/slow_pixel") return void setTimeout(() => response.end(), Number(url.searchParams.get("ms")));
    if (url.pathname === "/hints") {
      const covered = '<div style="position:relative;width:200px"><a href="/page?id=hint_covered">covered</a><div style="position:absolute;inset:0;background:#fff"></div></div>';
      const links = `<a href="/page?id=hint_hidden" style="display:none">hidden</a>${covered}<p><a href="/page?id=hint_one">one</a></p><p><a href="/page?id=hint_two">two</a></p>`;
      return response.end(page(`hints ${id}`, links + tall_filler));
    }
    if (url.pathname === "/follow_text") {
      // Both links sit below a tall filler, because a next link is usually off-screen.
      const links = '<a href="/page?id=follow_text_prev">Previous</a> <a href="/page?id=follow_text_next">Next</a>';
      return response.end(page(`follow_text ${id}`, tall_filler + links));
    }
    if (url.pathname === "/follow_load") {
      // A list with a load control right after its last item and no next word on the page. An id ending in `_scroll` has no control and adds items when the reader reaches the end, one ending in `_dead` adds nothing.
      const mode = id.endsWith("_scroll") ? "scroll" : id.endsWith("_dead") ? "dead" : "button";
      const items = (from, count) => Array.from({ length: count }, (_, at) => `<li class="item" style="height:80px;width:600px">Item ${from + at}</li>`).join("");
      const control = mode === "button" ? '<button id="load">Load more</button>' : "";
      const script = `<script>
        const list = document.getElementById("list");
        const add = () => { list.insertAdjacentHTML("beforeend", ${JSON.stringify(items(100, 5))}); send("loaded", { count: list.children.length }); };
        document.getElementById("load")?.addEventListener("click", add);
        if (${JSON.stringify(mode)} === "scroll") addEventListener("scroll", () => { if (scrollY + innerHeight >= document.documentElement.scrollHeight - 50) add(); });
      </script>`;
      return response.end(page(`follow_load ${id}`, `<ul id="list" style="margin:0;padding:0;list-style:none">${items(1, 30)}</ul>${control}${script}`));
    }
    if (url.pathname === "/media") {
      // A video in a player box of its own size, under an overlay that catches the pointer as a site's controls do, and a hidden audio.
      const player = '<div id="player" style="position:relative;width:320px;height:180px;background:#222"><video id="video" src="/tone.wav" loop style="width:320px;height:180px"></video><div style="position:absolute;inset:0"></div></div>';
      const hidden_audio = '<audio id="hidden_audio" src="/tone.wav"></audio>';
      const script = `<script>const video = document.getElementById("video");
video.addEventListener("play", () => send("media_play"));
document.getElementById("hidden_audio").addEventListener("play", () => send("audio_play"));
video.addEventListener("pause", () => send("media_pause"));
video.addEventListener("volumechange", () => send("media_volume", { muted: video.muted }));
document.addEventListener("fullscreenchange", () => send("media_fullscreen", { element: document.fullscreenElement ? document.fullscreenElement.id : "" }));</script>`;
      return response.end(page(`media ${id}`, player + hidden_audio + script));
    }
    if (url.pathname === "/media_host") {
      // A same-origin frame holds the media page, so the key's activation reaches its requestFullscreen.
      return response.end(page(`media_host ${id}`, `<iframe src="/media?id=${id}_inner" style="width:340px;height:200px"></iframe>`));
    }
    if (url.pathname === "/media_mode") {
      // A large video in a player box, a small one beside it, a field and tall filler. Each video reports its own events. The key e enters or leaves element fullscreen as a site's own button does, and the key is unbound in the media mode, so the page sees it there.
      const videos = '<div id="player" style="position:relative;width:320px;height:180px;background:#222"><video id="big" src="/tone.wav" loop style="width:320px;height:180px"><track kind="subtitles" src="/captions.vtt" srclang="en"></video></div><video id="small" src="/tone.wav" loop style="display:block;width:160px;height:90px"></video><input id="typing" style="display:block"><button id="noop" style="display:block">noop</button>';
      const script = `<script>
        for (const video of document.querySelectorAll("video")) report_media(video, (type, data) => send(type, { ...data, video: video.id }));
        document.addEventListener("fullscreenchange", () => send("media_fullscreen", { element: document.fullscreenElement?.id ?? "" }));
        addEventListener("keydown", (event) => { if (event.key === "X") document.fullscreenElement ? document.exitFullscreen() : document.getElementById("player").requestFullscreen(); });
        // A message { busy: ms } blocks this frame's thread, so a message from the background waits until the block ends.
        addEventListener("message", (event) => {
          if (!event.data?.busy) return;
          const end_ms = Date.now() + event.data.busy;
          while (Date.now() < end_ms);
          send("busy_done");
        });
      </script>`;
      return response.end(page(`media_mode ${id}`, videos + tall_filler + script, MEDIA_REPORTER));
    }
    if (url.pathname === "/media_mode_host") {
      // The /media_mode page in a same-origin frame under tall filler, so the mode of each frame shows in whether j scrolls it.
      return response.end(page(`media_mode_host ${id}`, `<iframe id="frame" src="/media_mode?id=${id}_inner" style="display:block;width:340px;height:300px"></iframe>${tall_filler}`));
    }
    if (url.pathname === "/media_mode_pair") {
      // The /media_mode page twice: a same-origin frame, and a frame from another origin (localhost is not 127.0.0.1), which runs in a process of its own, so blocking its thread leaves the first frame running.
      const frame = (element_id, origin, suffix) => `<iframe id="${element_id}" src="${origin}/media_mode?id=${id}_${suffix}" style="display:block;width:340px;height:300px"></iframe>`;
      return response.end(page(`media_mode_pair ${id}`, frame("frame", "", "inner") + frame("slow", `http://localhost:${request.socket.localPort}`, "slow") + tall_filler));
    }
    if (url.pathname === "/media_frames") {
      // A large paused video on top, and a frame from another origin (localhost is not 127.0.0.1) whose small muted video plays in a closed shadow root. Beside them a sandboxed frame and an about:blank frame, where a script may be refused.
      // "audible" or "clip" in the id leaves out the top video and makes the framed one paused, with sound or with a picture.
      const framed_only = id.includes("audible") || id.includes("clip");
      const top_video = framed_only ? "" : '<video id="video" src="/clip.webm" loop style="display:block;width:320px;height:180px"></video>';
      const frame = `<iframe id="frame" src="http://localhost:${request.socket.localPort}/media_inner?id=${id}_inner" style="display:block;width:220px;height:240px"></iframe>`;
      const refusing = '<iframe sandbox srcdoc="<video src=/tone.wav></video>" style="width:50px;height:30px"></iframe><iframe src="about:blank" style="width:50px;height:30px"></iframe>';
      const watch_top = framed_only ? "" : '<script>addEventListener("DOMContentLoaded", () => report_media(document.getElementById("video"), send));</script>';
      return response.end(page(`media_frames ${id}`, top_video + frame + refusing, MEDIA_REPORTER + watch_top));
    }
    if (url.pathname === "/media_inner") {
      const attributes = id.includes("audible") ? 'src="/tone.wav"' : id.includes("clip") ? 'src="/clip.webm"' : 'src="/tone.wav" muted autoplay';
      // `send` comes from the reporter, which runs after this script, so the call looks it up at each event.
      const build = `<div id="host"></div><script>
        const closed_root = document.getElementById("host").attachShadow({ mode: "closed" });
        closed_root.innerHTML = '<video ${attributes} loop style="width:160px;height:90px"></video>';
        report_media(closed_root.querySelector("video"), (type, data) => send(type, data));
      </script>`;
      return response.end(page(`media_inner ${id}`, build, MEDIA_REPORTER));
    }
    if (url.pathname === "/quality_frame") {
      // The /quality player inside a same-origin frame, so the rule's start reaches a child frame and resolves against the frame's own address.
      return response.end(page(`quality_frame ${id}`, `<iframe id="inner" src="/quality?id=${id}_yt_inner" style="display:block;width:320px;height:200px"></iframe>`, MEDIA_REPORTER));
    }
    if (url.pathname === "/quality") {
      // A video beside a fake site player, defined on the page's own objects as the sites do. "yt" gives a #movie_player with the unofficial quality calls, "hls" a html5player.hlsobj with the hls.js level calls, and "slow" a YouTube player that answers "unknown" until a test sets data-ready on the document element. The #replace button swaps in a second player with other levels, and #navigate pushes a new address and resets the player to its start level 800 ms later, as YouTube does on in-site navigation. Each call the extension makes reports back.
      const buttons = '<button id="replace">replace</button><button id="navigate">navigate</button>';
      // "lazy": the video and its player appear 4 s after the load, as on a page that builds its player late.
      const video = id.includes("lazy") ? buttons : '<video id="video" src="/tone.wav" loop style="display:block;width:160px;height:90px"></video>' + buttons;
      const script = `<script>
const kind = ${JSON.stringify(id)};
const is_ready = () => !kind.includes("slow") || document.documentElement.dataset.ready === "1";
function make_movie_player(levels, start) {
  let current = start;
  const player = document.createElement("div");
  player.id = "movie_player";
  player.getAvailableQualityLevels = () => levels.map((entry) => entry[0]);
  player.getAvailableQualityData = () => levels.map(([quality, qualityLabel]) => ({ quality, qualityLabel, isPlayable: true }));
  player.getPlaybackQuality = () => (is_ready() ? current : "unknown");
  player.setPlaybackQualityRange = (low, high) => { current = low; document.documentElement.dataset.level = low; send("quality_set", { low, high }); };
  player.toggleSubtitles = () => send("quality_captions", {});
  player.nextVideo = () => send("quality_skip", { to: "next" });
  player.previousVideo = () => send("quality_skip", { to: "previous" });
  // "late": a video id the rule can tell videos apart by, and a site that resets the level 6 s after a navigation.
  if (kind.includes("late")) player.getVideoData = () => ({ video_id: "same_video" });
  player.start_over = () => { current = start; document.documentElement.dataset.level = start; };
  return player;
}
function add_movie_player() { document.body.append(make_movie_player([["hd1080", "1080p60"], ["hd720", "720p"], ["large", "480p"]], "hd720")); }
if (kind.includes("shadow")) {
  // The video comes inside an open shadow root at 4 s, where no media event reaches the document. The site player comes at 12.5 s, after the look-again time of a frame with no video has run out, so only a poll that the shadow-root hit started at about 4 s still finds it.
  setTimeout(() => {
    const host = document.createElement("x-player");
    const video = document.createElement("video");
    video.src = "/tone.wav";
    video.loop = true;
    host.attachShadow({ mode: "open" }).append(video);
    document.body.append(host);
  }, 4000);
  setTimeout(add_movie_player, 12500);
} else if (kind.includes("lazy")) {
  setTimeout(() => {
    const video = document.createElement("video");
    video.src = "/tone.wav";
    video.loop = true;
    document.body.append(video);
    add_movie_player();
  }, 4000);
} else if (kind.includes("yt") || kind.includes("slow") || kind.includes("late")) add_movie_player();
// "blank": the player lives in a frame with no address, as on some hls.js-based sites.
if (kind.includes("blank")) {
  const blank = document.createElement("iframe");
  document.body.append(blank);
  blank.contentDocument.body.append(make_movie_player([["hd1080", "1080p60"], ["hd720", "720p"], ["large", "480p"]], "hd720"));
}
// An in-site navigation: the address changes first, and the next video starts at the site's own level 800 ms later.
document.getElementById("navigate").addEventListener("click", () => {
  history.pushState({}, "", location.pathname + location.search + "&next=" + Date.now());
  setTimeout(() => document.getElementById("movie_player")?.start_over(), kind.includes("late") ? 6000 : 800);
});
document.getElementById("replace").addEventListener("click", () => {
  document.getElementById("movie_player")?.remove();
  document.body.append(make_movie_player([["hd2160", "2160p"], ["hd1080", "1080p"]], "hd1080"));
});
if (kind.includes("hls")) {
  const hls = { levels: [{ height: 240 }, { height: 480 }, { height: 720 }], level: 1 };
  // Like a player that has buffered nothing yet: currentLevel reads -1, and a write to it flushes the buffer, so the page reports it.
  Object.defineProperty(hls, "currentLevel", { get: () => -1, set: (value) => send("quality_set", { current: value }) });
  Object.defineProperty(hls, "loadLevel", { get: () => hls.level });
  Object.defineProperty(hls, "nextLevel", { get: () => hls.level, set: (value) => { hls.level = value; send("quality_set", { next: value }); } });
  window.html5player = { hlsobj: hls };
}
</script>`;
      return response.end(page(`quality ${id}`, video + script, MEDIA_REPORTER));
    }
    if (url.pathname === "/hoverbox") {
      // Plain divs with a mouseenter listener only, no click role and no CSS :hover rule. The page reports each enter and leave.
      const boxes = '<div id="card" style="width:200px;height:60px;background:#eee">card</div><div id="other" style="width:200px;height:60px;background:#ddd">other</div><div id="menu" style="width:200px;height:80px;background:#ccc">menu<div id="item" style="width:100px;height:30px;background:#bbb">item</div></div>';
      const script = `<script>for (const box of document.querySelectorAll("#card, #other, #menu, #item")) {
  box.addEventListener("mouseenter", () => send("hover_in", { box: box.id }));
  box.addEventListener("mouseleave", () => send("hover_out", { box: box.id }));
}</script>`;
      return response.end(page(`hoverbox ${id}`, boxes + script));
    }
    if (url.pathname === "/chosen") {
      // A custom dropdown that opens on mousedown, as Chosen does: mousedown cancels the default and focuses its own search field. Its click handler only cancels the default. The page reports each mouse event it receives and keeps their order in `chosen_order`, because reports sent within a millisecond can reach the server out of order.
      const widget = '<div id="c"><a id="single" href="javascript:void(0)" tabindex="-1">Select</a><ul id="drop" style="position:absolute;left:-9000px"><li><input id="search"></li></ul></div>';
      const script = `<script>const c = document.getElementById("c");
window.chosen_order = [];
for (const name of ["pointerdown", "mousedown", "mouseup", "click"]) c.addEventListener(name, (event) => { if (name === "click") event.preventDefault(); window.chosen_order.push("chosen_" + name); send("chosen_" + name); });
c.addEventListener("mousedown", (event) => { event.preventDefault(); document.getElementById("drop").style.left = "0"; document.getElementById("search").focus(); send("chosen_open"); })</script>`;
      return response.end(page(`chosen ${id}`, widget + tall_filler + script));
    }
    if (url.pathname === "/scrollbox") {
      // A side panel that scrolls, no tabindex, and a tall page. The box reports its own scrollTop.
      const lines = Array.from({ length: 60 }, (_, index) => `<p>line ${index}</p>`).join("");
      const panel = `<div id="panel" style="position:fixed;right:0;top:0;width:200px;height:200px;overflow:auto;background:#eee">${lines}</div>`;
      const report = '<script>document.getElementById("panel").addEventListener("scroll", () => send("panel_scroll", { top: document.getElementById("panel").scrollTop }))</script>';
      return response.end(page(`scrollbox ${id}`, panel + tall_filler + report));
    }
    if (url.pathname === "/shadowbox") {
      // The same side panel, but inside an open shadow root. After a pick the page sees only the host as focused.
      const lines = Array.from({ length: 60 }, (_, index) => `<p>line ${index}</p>`).join("");
      const host = '<div id="host"></div>';
      const build = `<script>const shadow = document.getElementById("host").attachShadow({ mode: "open" });
shadow.innerHTML = '<div id="panel" style="position:fixed;right:0;top:0;width:200px;height:200px;overflow:auto;background:#eee">${lines}</div>';
shadow.getElementById("panel").addEventListener("scroll", () => send("panel_scroll", { top: shadow.getElementById("panel").scrollTop }))</script>`;
      return response.end(page(`shadowbox ${id}`, host + tall_filler + build));
    }
    if (url.pathname === "/caret_editable_shadow") {
      const build = '<div id="host"></div><script>document.getElementById("host").attachShadow({ mode: "open" }).innerHTML = \'<div id="editable" contenteditable="true">hello world</div>\'</script>';
      return response.end(page(`caret_editable_shadow ${id}`, "<p>foo bar.baz</p>" + build));
    }
    if (url.pathname === "/headings") {
      // In document order the labels are: the title h1 "a", Intro "s", Below "d", Last "f". The three hidden headings get none, so "d" is Below only when they are dropped.
      const dropped = '<h2 style="visibility:hidden">Hidden</h2><details><summary>More</summary><h3>Closed</h3></details><h2 style="position:absolute;width:1px;height:1px;overflow:hidden">Screen reader only</h2>';
      const filler = '<div style="height:3000px;background:linear-gradient(#fff,#ccc)"></div>';
      const body = `<h2 id="intro">Intro</h2>${dropped}${filler}<div id="below" role="heading" aria-level="2">Below the fold</div>${filler}<h3 id="last">Last</h3>${filler}`;
      return response.end(page(`headings ${id}`, body));
    }
    if (url.pathname === "/article") {
      // In block order: the title, p1, p2, the h2 "sec", p3. The banner, nav and footer paragraphs are page chrome and get no stop. The filler lets p3 reach the top.
      const text = (name) => `<p id="${name}" style="min-height:700px;margin:0">Paragraph ${name} holds enough running text to be a stop for the brace keys.</p>`;
      const chrome = (tag, name) => `<${tag}><p id="${name}">This paragraph sits in page chrome and is long enough to count if it were not.</p></${tag}>`;
      const body = `${chrome("header", "banner")}${chrome("nav", "menu")}${text("p1")}${text("p2")}<h2 id="sec" style="margin:0">Section</h2>${text("p3")}<div style="height:3000px"></div>${chrome("footer", "foot")}`;
      return response.end(page(`article ${id}`, body));
    }
    if (url.pathname === "/article_scroller") {
      // The page does not scroll: a div does, and a 70px bar sticks to its top. The title is hidden so the blocks are p1 to p4.
      const text = (name) => `<p id="${name}" style="min-height:600px;margin:0">Paragraph ${name} holds enough running text to be a stop for the brace keys.</p>`;
      const body = `<div style="position:fixed;inset:0;overflow:auto"><div style="position:sticky;top:0;height:70px;background:#468;z-index:2">Bar</div>${text("p1")}${text("p2")}${text("p3")}${text("p4")}<div style="height:2000px"></div></div>`;
      return response.end(page(`article_scroller ${id}`, body, "<style>h1{display:none}body{overflow:hidden}</style>"));
    }
    if (url.pathname === "/article_scroller_deep") {
      // A div scrolls and the page does not. "far" sits 4000px down, well below the bottom of the div's visible box.
      const body = `<div style="position:fixed;inset:0;overflow:auto"><p id="p1" style="min-height:300px;margin:0">Paragraph p1 holds enough running text to be a stop for the brace keys.</p><div style="height:4000px"></div><h2 id="far" style="margin:0">Far section</h2><div style="height:2000px"></div></div>`;
      return response.end(page(`article_scroller_deep ${id}`, body, "<style>h1{display:none}body{overflow:hidden}</style>"));
    }
    if (url.pathname === "/article_scroller_low") {
      // The div sits 300px below the window top. The test scrolls it 100px, so "early" and "a" are above its scrollport while their window tops are still positive.
      const text = (name, height) => `<p id="${name}" style="min-height:${height}px;margin:0">Paragraph ${name} holds enough running text to be a stop for the brace keys.</p>`;
      const body = `<div id="box" style="position:fixed;inset:300px 0 0 0;overflow:auto"><h2 id="early" style="margin:0;height:50px">Early</h2>${text("a", 500)}${text("b", 500)}<div style="height:2000px"></div></div>`;
      return response.end(page(`article_scroller_low ${id}`, body, "<style>h1{display:none}body{overflow:hidden}</style>"));
    }
    if (url.pathname === "/scroll_box_edges") {
      // The window scrolls. "vh" sits in a 100px box with overflow visible that its content overflows, 300px down: that box is no scroll box, so ]h from the top must still reach "vh".
      const body = `<div style="height:300px"></div><div style="height:100px"><h2 id="vh" style="margin:0;height:50px">Visible overflow heading</h2><div style="height:400px"></div></div><div style="height:3000px"></div>`;
      return response.end(page(`scroll_box_edges ${id}`, body, "<style>h1{display:none}</style>"));
    }
    if (url.pathname === "/scroll_box_unscrolled") {
      // The window scrolls. "first" is the first heading of an unscrolled auto box 300px down, at its top. "second" is below the box's visible part.
      const body = `<div style="height:300px"></div><div style="height:200px;overflow:auto"><h2 id="first" style="margin:0;height:50px">First</h2><div style="height:600px"></div><h2 id="second" style="margin:0;height:50px">Second</h2><div style="height:600px"></div></div><div style="height:3000px"></div>`;
      return response.end(page(`scroll_box_unscrolled ${id}`, body, "<style>h1{display:none}</style>"));
    }
    if (url.pathname === "/article_late_bar") {
      // A 40px banner scrolls away, and the 60px bar under it sticks to the top only once the page has scrolled past the banner, so a read at the top edge before the jump finds nothing.
      const text = (name) => `<p id="${name}" style="min-height:700px;margin:0">Paragraph ${name} holds enough running text to be a stop for the brace keys.</p>`;
      const body = `<div style="height:40px">Banner</div><div style="position:sticky;top:0;height:60px;background:#468;z-index:2">Bar</div>${text("p1")}${text("p2")}${text("p3")}<div style="height:2000px"></div>`;
      return response.end(page(`article_late_bar ${id}`, body, "<style>h1{display:none}</style>"));
    }
    if (url.pathname === "/headings_many") {
      // Sixty headings, more than the panel shows. "Section 59" is the last row, so its label is below the panel's edge.
      const sections = Array.from({ length: 60 }, (_, index) => `<h2 id="section_${index}">Section ${index}</h2><div style="height:200px"></div>`).join("");
      return response.end(page(`headings_many ${id}`, sections));
    }
    if (url.pathname === "/headings_frames") {
      // Rows: the title, Top and "In frame". The heading in the hidden frame gets none. "In frame" sits low inside a frame that is itself below the top view.
      const inner = '<div style="height:900px"></div><h3 id="in_frame">In frame</h3><div style="height:900px"></div>';
      const frames = `<div style="height:2000px"></div><iframe id="shown" style="display:block;width:400px;height:300px" srcdoc='${inner}'></iframe><iframe id="hidden_frame" style="visibility:hidden;width:400px;height:100px" srcdoc="<h3>Hidden frame</h3>"></iframe><div style="height:3000px"></div>`;
      return response.end(page(`headings_frames ${id}`, `<h2>Top</h2>${frames}`));
    }
    if (url.pathname === "/prose") {
      // The heading, two spans in a wrapper div and a paragraph hold text of their own. The wrapper holds only blanks and children, so it gets no label.
      const body = '<div id="card"> <span>alpha text</span> <span>beta text</span> </div><p>gamma <b>bold</b></p>';
      return response.end(page(`prose ${id}`, body + tall_filler));
    }
    if (url.pathname === "/caret") {
      const text = "<p>foo bar.baz</p><p>second line here</p>";
      return response.end(page(`caret ${id}`, `${text}<input id="paste_target">`));
    }
    if (url.pathname === "/caret_editable") {
      return response.end(page(`caret_editable ${id}`, '<p>foo bar.baz</p><div id="editable" contenteditable="true">hello world</div>'));
    }
    if (url.pathname === "/caret_hint") {
      // The hint targets: a paragraph, an image and a field, each followed by text, and an image with no text after it.
      const body = '<p>alpha one</p><p id="pick">beta two</p><img id="pic" alt="" width="20" height="20" src="data:image/gif;base64,R0lGODlhAQABAAAAACw="><p>gamma three</p><input id="field"><p>omega four</p><iframe id="frame" srcdoc="<p id=inner>inner text</p>"></iframe><img id="last" alt="" width="20" height="20" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=">';
      return response.end(page(`caret_hint ${id}`, body));
    }
    if (url.pathname === "/caret_shadow") {
      // An open root, a closed root and an open root inside the closed one. With remove_host in the id, the open host leaves the page a second after the caret first enters it.
      const roots = `<script>
        const open_root = document.getElementById("open_host").attachShadow({ mode: "open" });
        open_root.innerHTML = '<p id="open_text">beta two</p>';
        const closed_root = document.getElementById("closed_host").attachShadow({ mode: "closed" });
        closed_root.innerHTML = '<p id="closed_text">gamma three</p><div id="nested_host"></div>';
        closed_root.getElementById("nested_host").attachShadow({ mode: "open" }).innerHTML = '<p id="nested_text">delta four</p>';
        if (location.search.includes("remove_host")) {
          const watch = () => {
            if (shown_range()?.startContainer.getRootNode() !== open_root) return;
            document.removeEventListener("caret_cell", watch);
            setTimeout(() => document.getElementById("open_host").remove(), 1000);
          };
          document.addEventListener("caret_cell", watch);
        }
      </script>`;
      return response.end(page(`caret_shadow ${id}`, `<p id="before">alpha one</p><div id="open_host"></div><div id="closed_host"></div><p>omega five</p>${roots}`));
    }
    if (url.pathname === "/caret_frames") {
      // A same-origin frame holding another, then a frame from another origin: localhost is not 127.0.0.1.
      // With remove_frame in the id, the frame removes itself (see /caret_frame_inner).
      const inner = `/caret_frame_inner?id=${id}_inner`;
      const frames = `<iframe id="frame" src="${inner}" style="width:400px;height:160px"></iframe><p id="tail">top tail</p><iframe id="xframe" src="http://localhost:${request.socket.localPort}/page?id=${id}_cross" style="width:200px;height:60px"></iframe>`;
      return response.end(page(`caret_frames ${id}`, `<p id="head">top head</p>${frames}`));
    }
    if (url.pathname === "/caret_tall_frame") {
      // A tall same-origin frame below a spacer, with the page scrolled so the frame's text sits on screen. In the frame's own coordinates that text is far below the page's viewport edge, so a wrong space shows as a scroll.
      // The frame reports its keydowns only, as ${id}_frame, so the key probe of the harness can see that keys reach it.
      const report_keys = `<script>addEventListener('keydown', (event) => fetch('/report', { method: 'POST', body: JSON.stringify({ page_id: '${id}_frame', type: 'keydown', key: event.key, code: event.code }) }))</script>`;
      const inner = `<body style='margin:0'><div style='height:1200px'></div><p>target words</p>${report_keys}</body>`;
      const frame = `<div style="height:600px"></div><iframe id="tall" srcdoc="${inner}" style="width:400px;height:3000px;border:0;display:block"></iframe>`;
      return response.end(page(`caret_tall_frame ${id}`, frame, "<script>addEventListener('load', () => { scrollTo(0, 1500); document.getElementById('tall').contentWindow.focus(); })</script>"));
    }
    if (url.pathname === "/caret_frame_inner") {
      // With remove_frame in the id, the frame takes itself off its parent a second after the caret first lands in it.
      const remove = id.includes("remove_frame")
        ? `<script>document.addEventListener("caret_cell", () => setTimeout(() => frameElement.remove(), 1000), { once: true });</script>`
        : "";
      const deep = `<iframe id="deep" srcdoc="<p id=deep_text>deep words</p>" style="width:300px;height:50px"></iframe>`;
      return response.end(page(`inner ${id}`, `<p id="inner_text">inner words here</p>${deep}${remove}`));
    }
    if (url.pathname === "/caret_added") {
      // The text arrives after the caret session has read the page, so it is newer than the session's model.
      const added = `<script>document.addEventListener("caret_cell", () => setTimeout(() => { if (document.getElementById("added")) return; document.body.insertAdjacentHTML("beforeend", "<p id=added>zebra words</p>"); send("text_added"); }, 500), { once: true });</script>`;
      return response.end(page(`caret_added ${id}`, `<p>foo bar</p>${added}`));
    }
    if (url.pathname === "/caret_replaced") {
      // After the first caret the page swaps its text for new text and reports text_replaced. With replace_paragraph in the id only the heading, which holds the caret, is swapped.
      const swap = id.includes("replace_paragraph")
        ? `document.querySelector("h1").replaceWith(Object.assign(document.createElement("h1"), { textContent: "fresh heading" }));`
        : `document.querySelectorAll("h1, p").forEach((node) => node.remove()); document.body.insertAdjacentHTML("afterbegin", "<p>quartz words</p><p>zebra stripes</p>");`;
      const replace = `<script>document.addEventListener("caret_cell", () => setTimeout(() => { ${swap} send("text_replaced"); }, 500), { once: true });</script>`;
      return response.end(page(`caret_replaced ${id}`, `<p>foo bar</p>${replace}`));
    }
    if (url.pathname === "/caret_ticking") {
      // A clock below the text changes every 50 ms, as a timer or a feed does, so each key meets a page that changed since the last one.
      const tick = `<script>let ticks = 0; setInterval(() => { document.getElementById("clock").textContent = String(++ticks); }, 50);</script>`;
      return response.end(page(`caret_ticking ${id}`, `<p>alpha beta gamma</p><p>delta epsilon</p><p>clock <span id="clock">0</span></p>${tick}`));
    }
    if (url.pathname === "/caret_nav_frame") {
      // A same-origin frame that the test navigates to new text under an open session.
      const frame = `<iframe id="nav" srcdoc="<p>first inner</p>" style="width:300px;height:60px"></iframe>`;
      return response.end(page(`caret_nav_frame ${id}`, `<p>top words</p>${frame}<p>bottom words</p>`));
    }
    if (url.pathname === "/caret_clip_frame") {
      // The frame is 100px tall. "zebra hidden" sits 300px down in it, outside the frame's own viewport but inside the top one. The page is scrolled so its title is off screen and the frame is the first text in view.
      const inner = "<body style='margin:0'><p>shown words</p><div style='height:300px'></div><p id='hidden_text'>zebra hidden</p></body>";
      const frame = `<div style="height:600px"></div><iframe id="clip" srcdoc="${inner}" style="width:400px;height:100px;border:0;display:block"></iframe><div style="height:2000px"></div>`;
      return response.end(page(`caret_clip_frame ${id}`, frame, "<script>addEventListener('load', () => scrollTo(0, 500))</script>"));
    }
    if (url.pathname === "/caret_wrap") {
      // Each word fills a screen line: the column is 6 characters wide and the words are 3.
      return response.end(page(`caret_wrap ${id}`, '<p style="width:6ch;font-family:monospace">abc def ghi jkl</p><input id="paste_target">'));
    }
    if (url.pathname === "/caret_inline_host") {
      // An inline host in the middle of a wrapped paragraph: "aaa mid bbb " fills the first screen line and "ccc ddd eee" the second.
      const root = '<script>document.getElementById("host").attachShadow({ mode: "closed" }).innerHTML = "mid";</script>';
      return response.end(page(`caret_inline_host ${id}`, `<p id="first" style="width:12ch;font-family:monospace">aaa <span id="host"></span> bbb ccc ddd eee</p>${root}`));
    }
    if (url.pathname === "/find_page") {
      // Five matches of "needle": on the page, in a same-origin frame, in an open root, in a closed root, and far below the first screen.
      const roots = `<script>
        document.getElementById("open_host").attachShadow({ mode: "open" }).innerHTML = '<p>needle three</p>';
        document.getElementById("closed_host").attachShadow({ mode: "closed" }).innerHTML = '<p>needle four</p>';
      </script>`;
      const body = `<p id="one">needle one</p><iframe id="frame" srcdoc="<p>needle two</p>" style="width:300px;height:60px"></iframe><div id="open_host"></div><div id="closed_host"></div><div style="height:1800px"></div><p id="five">needle five</p>${roots}`;
      return response.end(page(`find_page ${id}`, body));
    }
    if (url.pathname === "/find_field") {
      // "needle" in two paragraphs and in an input, a textarea and a contenteditable. Search leaves the three fields out, so only the paragraphs match.
      const body = '<p id="a">needle one</p><input id="f" value="needle in input"><textarea id="t">needle in textarea</textarea><div id="e" contenteditable>needle in editable</div><p id="z">needle two</p>';
      return response.end(page(`find_field ${id}`, body));
    }
    if (url.pathname === "/find_link") {
      // "kilo" in a link, in plain text, in a link of an open root, of a closed root and of a same-origin frame, and in a link far below. Each link goes to `/page` with its own id. The page keeps the Enter keydowns it hears in the `heard` data attribute of the root element.
      const link = (name) => `<a id="${name}" href="/page?id=${id}_${name}">kilo ${name}</a>`;
      const roots = `<script>
        document.getElementById("open_host").attachShadow({ mode: "open" }).innerHTML = '<p>${link("open")}</p>';
        document.getElementById("closed_host").attachShadow({ mode: "closed" }).innerHTML = '<p>${link("closed")}</p>';
        document.documentElement.dataset.heard = "";
        addEventListener("load", () => document.addEventListener("keydown", (event) => { if (event.key === "Enter") document.documentElement.dataset.heard += event.shiftKey ? "shift " : event.ctrlKey ? "ctrl " : "plain "; }));
      </script>`;
      const body = `<p>before ${link("one")} after</p><p>kilo plain</p><div id="open_host"></div><div id="closed_host"></div><iframe id="frame" srcdoc='<p>${link("frame")}</p>' style="width:300px;height:60px"></iframe><div style="height:1800px"></div><p>${link("far")}</p><div style="height:1800px"></div>${roots}`;
      return response.end(page(`find_link ${id}`, body));
    }
    if (url.pathname === "/find_target") {
      // One of each thing `f` can click, each with the word of its id in the text, and text in nothing clickable. Every click adds the id of the element it was made on to the `clicked` data attribute of the root element. The page hides its focus rings, as many do.
      const body = `<style>:focus { outline: none }</style>
        <p>kilo lead</p><p><a id="link" href="#link">kilo link</a></p><p><button id="btn">kilo btn</button></p><p>kilo plain</p>
        <details id="fold"><summary id="sum">kilo sum</summary>inside</details>
        <div id="role" role="button">kilo role</div><div id="tab" role="tab" tabindex="-1">kilo tab</div>
        <div id="card" onclick="0"><p>kilo card</p><button id="inner">kilo inner</button><button id="off" disabled>kilo off</button></div>
        <div id="pointer" style="cursor:pointer">kilo pointer</div>
        <div id="loose" style="cursor:pointer">kilo loose <button id="held">kilo held</button></div>
        <div id="panel" tabindex="0">kilo panel</div><div id="added">kilo added</div>
        <label for="field" id="label">kilo label</label><input id="field">
        <script>document.documentElement.dataset.clicked = "";
          document.addEventListener("click", (event) => { if (event.target.closest("[id]") && event.target.id !== "field") document.documentElement.dataset.clicked += event.target.closest("[id]").id + " "; });
          document.getElementById("role").addEventListener("keydown", () => { document.documentElement.dataset.clicked += "key "; });</script>`;
      return response.end(page(`find_target ${id}`, body));
    }
    if (url.pathname === "/find_scroll") {
      // Four matches of "marker": one at the top, one far below, one inside a box that scrolls sideways, and one at the bottom of a frame that scrolls itself.
      const inner = "<body style='margin:0'><div style='height:1500px'></div><p>marker four</p></body>";
      const body = `<p id="m1">marker one</p><div style="width:4000px;height:30px"><span style="margin-left:3500px">marker five</span></div><div style="height:2500px"></div><p id="m6" style="width:3ch;word-break:break-all;font-family:monospace">marker</p><div style="height:2500px"></div><p id="m2">marker two</p><div style="height:2500px"></div><div id="wide" style="width:300px;overflow-x:scroll;white-space:nowrap;border:1px solid"><span style="display:inline-block;width:2000px"></span>marker three</div><div style="height:2500px"></div><iframe id="frame" srcdoc="${inner}" style="width:400px;height:200px;display:block"></iframe><div style="height:800px"></div>`;
      // With smooth in the id the page asks for animated scrolls, as many sites do.
      const smooth = id.includes("smooth") ? "<style>html, #wide { scroll-behavior: smooth }</style>" : "";
      return response.end(page(`find_scroll ${id}`, body, smooth));
    }
    if (url.pathname === "/find_frame_visible") {
      // A short frame that scrolls, with its one match in the last 56 pixels of the frame: visible, but under where the command line would sit if the frame were the top window.
      const inner = "<body style='margin:0'><div style='height:150px'></div><p style='margin:0'>marker low</p><div style='height:1500px'></div></body>";
      return response.end(page(`find_frame_visible ${id}`, `<iframe id="frame" srcdoc="${inner}" style="width:400px;height:200px;display:block"></iframe>`));
    }
    if (url.pathname === "/find_words") {
      // The title in the h1 is the first word on the page, and "find_words" is in three more places. "quick" is a word once, then the start of "quickly" and a word again.
      return response.end(page(`find_words ${id}`, '<p>find_words aa</p><p>find_words bb</p><p>find_words cc</p><p>quick fox</p><p>quickly now</p><p>a quick one</p><input id="paste_target">'));
    }
    if (url.pathname === "/caret_ft") {
      // Forty rows of 100 pixels, each with one "x" and no other: a screen holds a few, and the rest lie below it.
      const rows = Array.from({ length: 40 }, (_, index) => `<p style="margin:0;height:100px">row ${index} x</p>`).join("");
      return response.end(page(`caret_ft ${id}`, rows));
    }
    if (url.pathname === "/caret_columns") {
      // The middle line is short: j over it must still come back to the column the caret left.
      return response.end(page(`caret_columns ${id}`, '<p style="font-family:monospace">abcdefghij<br>ab<br>abcdefghij</p>'));
    }
    if (url.pathname === "/caret_long_columns") {
      // Far more lines than the screen holds, a long line then a short one, so j crosses the bottom edge many times.
      return response.end(page(`caret_long_columns ${id}`, `<p style="font-family:monospace">${"abcdefghij<br>ab<br>".repeat(120)}</p>`));
    }
    if (url.pathname === "/caret_nested") {
      const lines = Array.from({ length: 100 }, (_, index) => `<div>line ${index}</div>`).join("");
      return response.end(page(`caret_nested ${id}`, `<div id="pane" style="height:200px;width:300px;overflow:auto;font-family:monospace">${lines}</div>`));
    }
    if (url.pathname === "/caret_scrolled") {
      const words = Array.from({ length: 1500 }, (_, index) => `w${String(index).padStart(4, "0")}`).join(" ");
      return response.end(page(`caret_scrolled ${id}`, `<p style="width:30ch;font-family:monospace">${words}</p><script>addEventListener("load", () => scrollTo(0, 3000))</script>`));
    }
    if (url.pathname === "/caret_bug_lines") {
      const kind = (url.searchParams.get("id") ?? "").replace(/^lines_/, "");
      const bodies = {
        blocks: "<p>one two</p><p>three four</p><p>five six</p><p>seven</p>",
        empty_line: '<p style="font-family:monospace">abc<br><br>def<br><br><br>ghi</p>',
        links: '<p>some <a href="/x">link text</a> more</p><p>next <b>bold</b> line</p><p>last</p>',
        pre: "<pre>abc\n\ndef\n  ghi\n\njkl</pre>",
        lists: "<ul><li>alpha</li><li>beta <em>gamma</em></li><li>delta</li></ul><p>tail</p>",
        wrapped_blocks: '<p style="width:8ch;font-family:monospace">aaa bbb ccc ddd</p><p style="width:8ch;font-family:monospace">eee fff ggg</p>',
      };
      return response.end(page(`caret_bug_lines ${id}`, bodies[kind] ?? ""));
    }
    if (url.pathname === "/caret_bug_find") {
      const filler = Array.from({ length: 60 }, (_, index) => `<p>filler line ${index} with some text</p>`).join("");
      return response.end(page(`caret_bug_find ${id}`, `<p>start of page</p>${filler}<p>the needle sits here</p>${filler}`));
    }
    if (url.pathname === "/iconed_card") return response.end(page(`iconed_card ${id}`, "", '<link rel="icon" href="/icon_card.svg">'));
    if (url.pathname === "/iconed") return response.end(page(`iconed ${id}`, "", '<link rel="icon" href="/icon.svg">'));
    if (url.pathname === "/swallow") return response.end(page(`swallow ${id}`, tall_filler, CANCEL_KEYS_IN_CAPTURE));
    response.end(page(`page ${id}`, tall_filler));
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve({ events, wait_for_event: event_log.wait_for, port: server.address().port, close: () => server.close() });
    });
  });
}
