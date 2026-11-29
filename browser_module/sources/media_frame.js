// The media feature's frame script, in each tab's process. tools/build_browser_module.ts bundles it with the extension's own scan, chooser and player code into text that browser_module/sources/media.js loads (see docs/design/browser_module.md, "Media on locked pages").
// It answers one message: act on the media of the tab's top frame and reply with the result's numbers and flags. No page text, address or error message goes back.
// The top frame only: an iframe of the page runs in its own document, which a top frame script does not reach.

import { choose_frames } from "../../src/background/media_actions.ts";
import { apply_in_frame, media_in, scan_frame, visible_area } from "../../src/content/media/frame_media.ts";

const MESSAGE_PREFIX = "desertfox-browser-module:media-";
const ENABLED_PREF = "desertfox.browser_module.enabled";
// MODULE_MEDIA_ACTIONS of the protocol, short of `skip`, which chrome answers itself. The values the request may carry, as MODULE_MEDIA_VALUES.
const ACTIONS = ["play_pause", "speed", "volume", "seek", "pip", "fullscreen"];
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

// A page of Firefox's own runs as the system and holds no media of the web. `reader_only` is the Reader View request of the extension, which acts nowhere else.
function acts_on(doc, reader_only) {
  const principal = doc?.nodePrincipal;
  if (!principal || principal.isSystemPrincipal || principal.addonId) return false;
  return !reader_only || String(doc.documentURI ?? "").startsWith("about:reader?");
}

// The frame's media as the extension's media code reads it. A site player is a web page's own (YouTube), and these pages have none.
function frame_view(win) {
  const doc = win.document;
  return {
    players: () => media_in(doc).map((element) => ({ player: element, area: element.localName === "video" ? visible_area(element, win.innerWidth, win.innerHeight) : 0 })),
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

const plain_state = (state) => state && { rate: state.rate, volume: state.volume, muted: state.muted, position: state.position, paused: state.paused, pip: state.pip, fullscreen: state.fullscreen };

addMessageListener(MESSAGE_PREFIX + "act", async ({ data }) => {
  const { req, inner, action, value, times, gesture, reader_only } = data ?? {};
  if (!Number.isSafeInteger(req)) return;
  const reply = (fields) => sendAsyncMessage(MESSAGE_PREFIX + "done", { req, inner, ...fields });
  try {
    const win = content;
    if (!module_on() || win?.windowGlobalChild?.innerWindowId !== inner || !ACTIONS.includes(action) || (value !== undefined && !VALUES.includes(value))) return reply({ error: "changed" });
    if (!acts_on(win.document, reader_only === true)) return reply({ error: "not_here" });
    const view = frame_view(win);
    const [plan] = choose_frames([{ ...scan_frame(view), frame_id: 0 }], action);
    if (!plan) return reply({ result: { acted: 0 } });
    const count = Number.isSafeInteger(times) ? Math.min(Math.max(times, 1), MAX_TIMES) : 1;
    const result = await apply_with_input(win, view, { type: "media_apply", target: plan.target, action, value, times: count }, gesture === true && GESTURE_ACTIONS.includes(action));
    reply({ result: { acted: result.acted, ...(result.state && { state: plain_state(result.state) }), ...(result.error_name !== undefined && { error_name: result.error_name }) } });
  } catch (_) {
    reply({ error: "changed" });
  }
});
