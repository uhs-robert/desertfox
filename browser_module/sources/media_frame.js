// The media feature's frame script, in each tab's process. tools/build_browser_module.ts bundles it with the extension's own scan, chooser and player code into text that browser_module/sources/media.js loads (see docs/design/browser_module.md, "Media on locked pages").
// It answers `act`: act on the media of the tab's top frame and reply with the result's numbers and flags. No page text, address or error message goes back.
// For the media mode, `act` with `enter` checks that the page holds a video (or pins the element a `;M` pick names) and then watches the page: the mode ends when the last video and the pinned element are gone or a text field takes the focus, and `leave` stops the watch.
// The top frame only: an iframe of the page runs in its own document, which a top frame script does not reach.

import { choose_frames } from "../../src/background/media_actions.ts";
import { media_in } from "../../src/content/lib/media_in.ts";
import { apply_in_frame, scan_frame, visible_area } from "../../src/content/media/frame_media.ts";
import { find_player } from "../../src/content/player_box.ts";

const MESSAGE_PREFIX = "desertfox-browser-module:media-";
const ENABLED_PREF = "desertfox.browser_module.enabled";
// MODULE_MEDIA_ACTIONS of the protocol, short of `skip`, which chrome answers itself. The values the request may carry, as MODULE_MEDIA_VALUES.
const ACTIONS = ["play_pause", "speed", "volume", "seek", "pip", "fullscreen", "mute", "loop", "captions", "frame", "info", "enter"];
const VALUES = ["up", "down", "reset", "end", "percent"];
// Firefox lets a play with sound and a picture-in-picture request start only from user input. The other actions need none, fullscreen included, since this code runs as the system.
const GESTURE_ACTIONS = ["play_pause", "pip"];
const MAX_TIMES = 10000;
const MAX_FULLSCREEN_LEVELS = 4;

const module_on = () => {
  try {
    return Services.prefs.getBoolPref(ENABLED_PREF, false);
  } catch (_) {
    return false;
  }
};

// A burst of page changes is read once.
const WATCH_DELAY_MS = 100;
const TEXT_INPUT = /^(?!button$|checkbox$|radio$|submit$|reset$|image$|file$|range$|color$|hidden$)/;
const is_field = (node) => !!node?.localName && (node.isContentEditable || node.localName === "textarea" || node.localName === "select" || (node.localName === "input" && TEXT_INPUT.test(node.type || "text")));

// A page of Firefox's own runs as the system and holds no media of the web. `reader_only` is the Reader View request of the extension, which acts nowhere else.
function acts_on(doc, reader_only) {
  const principal = doc?.nodePrincipal;
  if (!principal || principal.isSystemPrincipal || principal.addonId) return false;
  return !reader_only || String(doc.documentURI ?? "").startsWith("about:reader?");
}

// The frame's media as the extension's media code reads it. A site player is a web page's own (YouTube), and these pages have none.
function frame_view(win) {
  const doc = win.document;
  const pinned = pinned_element(win);
  return {
    players: () => media_in(doc).map((element) => ({ player: element, area: element.localName === "video" ? visible_area(element, win.innerWidth, win.innerHeight) : 0, pinned_: element === pinned })),
    site_player: () => undefined,
    site_controls: () => false,
    pip_element: () => doc.pictureInPictureElement,
    exit_pip: () => doc.exitPictureInPicture(),
    fullscreen_element: () => doc.fullscreenElement,
    toggle_fullscreen: async (player) => {
      if (!doc.fullscreenElement) return player.requestFullscreen();
      for (let level = 0; doc.fullscreenElement && level < MAX_FULLSCREEN_LEVELS; level++) await doc.exitFullscreen();
    },
  };
}

// The apply's first step is synchronous up to its first await, and every play() and picture-in-picture request runs in it. So the user input mark covers that one call and ends before this returns, even when the call throws, and the page keeps no input state of its own.
function apply_with_input(win, view, request, gesture) {
  const input = gesture ? win.windowUtils.setHandlingUserInput(true) : undefined;
  try {
    return apply_in_frame(view, request);
  } finally {
    input?.destruct();
  }
}

// ---- The media mode's watch. One per tab, for the document the mode started in.

let watch;

// The element `;M` pinned, while it is still in the page the mode watches. As on a web page, a pin that left the page acts no more and the plain rule picks again.
function pinned_element(win) {
  const element = watch?.inner === win.windowGlobalChild?.innerWindowId ? watch.pin?.deref() : undefined;
  return element?.isConnected ? element : undefined;
}

// The pinned video while it shows, else the largest video in view, as `main_video` of src/content/hints/wake_player.ts picks on a web page, but from this frame script's own view of the top document.
function main_video(win) {
  const area = (element) => visible_area(element, win.innerWidth, win.innerHeight);
  const pinned = pinned_element(win);
  if (pinned?.localName === "video" && area(pinned) > 0) return pinned;
  return media_in(win.document).filter((element) => element.localName === "video" && area(element) > 0).sort((a, b) => area(b) - area(a))[0];
}

// Lent to the content hints frame script (browser_module/desertfox-content-hints.js) on the frame scripts' shared global, by tab, as grab_frame.js lends its drag. Only privileged code reaches the global. The routes exist only while the media mode runs, so the hints wake of a player ends with the mode.
const this_tab = typeof docShell === "undefined" ? undefined : docShell?.messageManager;
const media_routes = Object.freeze({ main_video, find_player });
function lend_routes() {
  if (this_tab) (globalThis.desertfox_media_routes ??= new WeakMap()).set(this_tab, media_routes);
}
// A copy of this script that a later load of the tab replaced leaves the newer copy's routes alone.
function withdraw_routes() {
  const lent = globalThis.desertfox_media_routes;
  if (this_tab && lent?.get(this_tab) === media_routes) lent.delete(this_tab);
}

function stop_watch() {
  const ended = watch;
  watch = undefined;
  if (!ended) return;
  withdraw_routes();
  clearTimeout(ended.timer);
  ended.observer?.disconnect();
  for (const [type, listener] of ended.listeners) removeEventListener(type, listener, true);
}

function end_watch(reason) {
  const ended = watch;
  stop_watch();
  if (ended) sendAsyncMessage(MESSAGE_PREFIX + "ended", { inner: ended.inner, reason });
}

const holds_media = (win) => pinned_element(win) !== undefined || media_in(win.document).some((element) => element.localName === "video");

function start_watch(win, inner, pin) {
  stop_watch();
  const started = { inner, pin: pin && new WeakRef(pin), timer: undefined, observer: undefined, listeners: [] };
  watch = started;
  lend_routes();
  const check = () => {
    started.timer = undefined;
    if (watch === started && !holds_media(win)) end_watch("gone");
  };
  started.observer = new win.MutationObserver(() => {
    if (started.timer === undefined) started.timer = setTimeout(check, WATCH_DELAY_MS);
  });
  started.observer.observe(win.document, { childList: true, subtree: true });
  const listen = (type, listener) => {
    addEventListener(type, listener, true);
    started.listeners.push([type, listener]);
  };
  listen("focusin", (event) => {
    if (watch === started && is_field(event.target)) end_watch("field");
  });
  listen("pagehide", (event) => {
    if (watch === started && event.target === win.document) end_watch("gone");
  });
}

// The element a `;M` pick names, from the reference the hints frame script made. It must be a video or audio element of the top document.
function pick_of(win, ref) {
  if (typeof ref !== "object" || ref === null || !Number.isSafeInteger(ref.browsingContextId) || typeof ref.id !== "number") return undefined;
  const { ContentDOMReference } = ChromeUtils.importESModule("resource://gre/modules/ContentDOMReference.sys.mjs");
  const element = ContentDOMReference.resolve({ browsingContextId: ref.browsingContextId, id: ref.id });
  return element && element.ownerDocument === win.document && (element.localName === "video" || element.localName === "audio") && element.isConnected ? element : undefined;
}

// The mode starts only on a page with a video, as on a web page, or on the element a pick names. A start on a page that already has the mode keeps its watch and takes the new pin.
function enter(win, inner, ref) {
  const pin = ref === undefined ? undefined : pick_of(win, ref);
  if (ref !== undefined && !pin) return { acted: 0 };
  if (!pin && !media_in(win.document).some((element) => element.localName === "video")) return { acted: 0 };
  if (watch?.inner === inner && !pin) return { acted: 1 };
  start_watch(win, inner, pin);
  return { acted: 1 };
}

addMessageListener(MESSAGE_PREFIX + "leave", ({ data }) => {
  if (watch && data?.inner === watch.inner) stop_watch();
});

const plain_state = (state) => state && { rate: state.rate, volume: state.volume, muted: state.muted, position: state.position, duration: state.duration, paused: state.paused, pip: state.pip, fullscreen: state.fullscreen, loop: state.loop, captions: state.captions };

addMessageListener(MESSAGE_PREFIX + "act", async ({ data }) => {
  const { req, inner, action, value, times, gesture, reader_only } = data ?? {};
  if (!Number.isSafeInteger(req)) return;
  const reply = (fields) => sendAsyncMessage(MESSAGE_PREFIX + "done", { req, inner, ...fields });
  try {
    const win = content;
    if (!module_on() || win?.windowGlobalChild?.innerWindowId !== inner || !ACTIONS.includes(action) || (value !== undefined && !VALUES.includes(value))) return reply({ error: "changed" });
    if (!acts_on(win.document, reader_only === true)) return reply({ error: "not_here" });
    if (action === "enter") return reply({ result: enter(win, inner, data.pin) });
    const view = frame_view(win);
    // The pinned element acts for every key of the mode, as `pin_of` makes it act on a web page.
    const [plan] = choose_frames([{ ...scan_frame(view), frame_id: 0 }], action, 0);
    if (!plan) return reply({ result: { acted: 0 } });
    const count = Number.isSafeInteger(times) ? Math.min(Math.max(times, 1), MAX_TIMES) : 1;
    const result = await apply_with_input(win, view, { type: "media_apply", target: plan.target, action, value, times: count }, gesture === true && GESTURE_ACTIONS.includes(action));
    reply({ result: { acted: result.acted, ...(result.state && { state: plain_state(result.state) }), ...(result.error_name !== undefined && { error_name: result.error_name }) } });
  } catch (_) {
    reply({ error: "changed" });
  }
});
