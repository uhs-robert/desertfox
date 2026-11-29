// DesertFox browser module, the media feature: the one-shot media keys (`ap`, `as`, `al`, `av`, `aP`, `af` and the rest) on locked pages, on the top frame of the selected tab. See docs/design/browser_module.md, "Media on locked pages".
// tools/build_browser_module.ts bundles this file into browser_module/desertfox-media.js, with its frame script (sources/media_frame.js) as text. The frame script holds the extension's own scan, chooser and player code, so the media keys act here as they do on a web page.
// A key runs the native `media.act`. Reader View runs DesertFox's page code, which cannot reach the video, so the extension asks for the same act there through `media.apply`.
// The frame script's reply is foreign input: it counts only from the browser and document asked, in the fixed shape below, with each number capped. What the user reads is a notice id and a count, whose text the extension holds.

import FRAME_SCRIPT from "./media_frame.js?frame_script";

const scope = globalThis;
const core = Services.desertfox_browser_module;
if (typeof core === "object" && core !== null) {
  if (typeof scope.gBrowser === "object" && scope.gBrowser !== null) {
    try {
      core.adopt(Components.stack.filename.split(" -> ").pop());
    } catch (error) {
      Components.utils.reportError(`DesertFox browser module: the media feature failed to load: ${error}`);
    }
  } else if (typeof core.add_frame_script_text !== "function") {
    core.log_once("the core cannot load a frame script text, so the media feature stays off");
  } else {
    // A failed start must not reach the core's `adopt`, which would turn the whole module off. The media keys then stay the page's.
    try {
      define(core);
    } catch (error) {
      core.log_once(`the media feature is off for this session: ${error}`);
    }
  }
}

function define(core) {
  const MESSAGE_PREFIX = "desertfox-browser-module:media-";
  // Copies of MODULE_MEDIA_ACTIONS, MODULE_MEDIA_VALUES and NOTICE_MIN_GAP_MS of the protocol, which test/browser_module/media.test.ts keeps equal. An import would bundle the whole protocol module.
  const MODULE_MEDIA_ACTIONS = ["play_pause", "speed", "volume", "seek", "pip", "fullscreen", "skip"];
  const MODULE_MEDIA_VALUES = ["up", "down", "reset", "end", "percent", "next", "previous"];
  const NOTICE_MIN_GAP_MS = 250;
  // The values that take a count on the web, from the `when` of the `times` param of the media command.
  const COUNTED_VALUES = ["up", "down", "percent"];
  // Above the frame script's play grace and a fullscreen or picture-in-picture change, below the extension's answer time.
  const REPLY_MS = 1500;
  const MAX_PLAYERS = 1000;
  const MAX_RATE = 16;
  const MAX_SECONDS = 10_000_000;
  // A DOMException name the reply may carry. Any other name counts as a plain failure.
  const ERROR_NAMES = ["NotAllowedError", "NotSupportedError", "InvalidStateError", "SecurityError", "AbortError", "TypeError"];
  const READER_ONLY_REFUSAL = "Media runs here only in Reader View";
  const { setTimeout, clearTimeout } = ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs");
  const { ExtensionParent } = ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs");
  const is_record = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
  const refuse = (error) => ({ ok: false, error });

  // ---- The frame script.

  const awaiting = new Map();
  let next_request = 1;

  function ask_frame_script(browser, fields) {
    const inner = browser.innerWindowID;
    const req = next_request++;
    return new Promise((resolve) => {
      const settle = (result) => {
        if (!awaiting.delete(req)) return;
        clearTimeout(timer);
        resolve(result);
      };
      const timer = setTimeout(() => settle(undefined), REPLY_MS);
      awaiting.set(req, { browser, inner, settle });
      try {
        browser.messageManager.sendAsyncMessage(MESSAGE_PREFIX + "act", { req, inner, ...fields });
      } catch (_) {
        settle(undefined);
      }
    });
  }

  const within = (value, max) => typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= max;
  // A real number from the player may pass the cap, and the act did happen, so it is clamped to the cap and not dropped.
  const capped = (value, max) => (within(value, Infinity) ? Math.min(value, max) : undefined);
  // Only the fields read below, each of its type and with each number capped. Anything else is no answer.
  function checked_result(value) {
    if (!is_record(value) || !Number.isInteger(value.acted) || !within(value.acted, MAX_PLAYERS)) return undefined;
    if (value.error_name !== undefined) return { acted: 0, error_name: ERROR_NAMES.includes(value.error_name) ? value.error_name : "Error" };
    if (value.state === undefined) return { acted: value.acted };
    const state = value.state;
    if (!is_record(state)) return undefined;
    const [rate, volume, position] = [capped(state.rate, MAX_RATE), capped(state.volume, 1), capped(state.position, MAX_SECONDS)];
    if (rate === undefined || volume === undefined || position === undefined) return undefined;
    if (![state.muted, state.paused, state.pip, state.fullscreen].every((flag) => typeof flag === "boolean")) return undefined;
    return { acted: value.acted, state: { rate, volume, muted: state.muted, position, paused: state.paused, pip: state.pip, fullscreen: state.fullscreen } };
  }

  const reply_listener = (message) => {
    try {
      const { target, data } = message;
      if (!is_record(data)) return;
      const asked = awaiting.get(data.req);
      // Only the browser asked, for the document asked about and still shown there. Any other reply is dropped and the wait runs on until its timer.
      if (!asked || asked.browser !== target || data.inner !== asked.inner || target.innerWindowID !== asked.inner) return;
      asked.settle(data.error === "not_here" ? { acted: 0 } : checked_result(data.result));
    } catch (error) {
      core.log_once(`a media reply was dropped after an error: ${error}`);
    }
  };

  // ---- What the user reads.

  function notice_of(action, result) {
    if (!result) return { notice: "media_failed" };
    if (result.error_name !== undefined) {
      if (action === "pip") return { notice: "media_pip_refused" };
      if (action === "fullscreen") return { notice: "media_fullscreen_refused" };
      return { notice: result.error_name === "NotAllowedError" ? "media_play_blocked" : "media_failed" };
    }
    const { state, acted } = result;
    if (!state || acted === 0) return { notice: action === "pip" || action === "fullscreen" ? "media_no_video" : "media_none" };
    if (action === "play_pause") return { notice: state.paused ? "media_paused" : "media_playing", n: acted };
    if (action === "speed") return { notice: "media_speed", n: Math.round(state.rate * 100) };
    if (action === "volume") return { notice: state.muted ? "media_volume_muted" : "media_volume", n: Math.round(state.volume * 100) };
    if (action === "seek") return { notice: "media_seek", n: Math.floor(state.position) };
    if (action === "pip") return { notice: state.pip ? "media_pip_on" : "media_pip_off" };
    return { notice: state.fullscreen ? "media_fullscreen_on" : "media_fullscreen_off" };
  }

  // A skip needs a site player that offers one, and no page here has one, so it says so as a web page without one does.
  function act(browser, { action, value, times }, options) {
    if (times !== undefined && !COUNTED_VALUES.includes(value)) return Promise.resolve({ notice: "media_count_refused" });
    if (action === "skip") return Promise.resolve({ notice: value === "previous" ? "media_no_previous" : "media_no_next" });
    return ask_frame_script(browser, { action, value, times, gesture: options.gesture, reader_only: options.reader_only }).then((result) => notice_of(action, result));
  }

  // ---- The key.

  // As the extension shows at most one notice per tab in the gap, a held key sends no more.
  const last_notice_at = new WeakMap();
  function show_notice(win, tab, notice) {
    let tab_id;
    try {
      tab_id = ExtensionParent.apiManager.global.tabTracker.getId(tab);
    } catch (_) {
      return;
    }
    const now = Date.now();
    if (!core.may_act(win) || now - (last_notice_at.get(tab) ?? Number.NEGATIVE_INFINITY) < NOTICE_MIN_GAP_MS) return;
    last_notice_at.set(tab, now);
    const sent = core.send("notice.show", { tab_id, notice: notice.notice, ...(notice.n !== undefined && { n: notice.n }) });
    if (!sent.ok) core.log_once(`a media notice was not sent: ${sent.problem}`);
  }

  const ACTION_ARG = { type: "enum", values: MODULE_MEDIA_ACTIONS };
  // The core leaves out an arg the leaf does not carry, and an enum that lists undefined takes that.
  const VALUE_ARG = { type: "enum", values: [undefined, ...MODULE_MEDIA_VALUES] };
  const TIMES_ARG = { type: "optional_int" };
  core.define_command("media.act", {
    args: { action: ACTION_ARG, value: VALUE_ARG, times: TIMES_ARG },
    // The core runs a command only for the user's own key, so a play or a picture-in-picture may count as user input here.
    run({ window: win, browser, tab, args }) {
      if (!core.may_act(win) || win.gBrowser?.selectedBrowser !== browser) return;
      act(browser, args, { gesture: true, reader_only: false }).then(
        (notice) => show_notice(win, tab, notice),
        (error) => core.log_once(`a media key failed: ${error}`),
      );
    },
  });

  // ---- Reader View.

  const is_browser_window = (win) => !!win && !win.closed && win.document?.documentElement?.getAttribute("windowtype") === "navigator:browser" && !!win.gBrowser;
  // The window that holds the tab, or nothing. Not `tab.ownerGlobal`: the window as the sandbox sees it through that path hides `gBrowser`.
  function window_of(tab_id) {
    let tab = null;
    try {
      tab = ExtensionParent.apiManager.global.tabTracker.getTab(tab_id, null);
    } catch (_) {
      tab = null;
    }
    if (!tab || tab.closing) return undefined;
    const win = [...Services.wm.getEnumerator("navigator:browser")].find((each) => is_browser_window(each) && each.gBrowser.getTabForBrowser(tab.linkedBrowser) === tab);
    return win ? { win, tab } : undefined;
  }

  core.register_kind("media.apply", async ({ tab_id, action, value, times, gesture }) => {
    const found = window_of(tab_id);
    if (!found) return refuse("The tab that asked is gone");
    const { win, tab } = found;
    if (!core.may_act(win)) return refuse("The browser module may not act in this window");
    // A late request never acts on a page the user switched to.
    if (win.gBrowser.selectedTab !== tab) return refuse("The tab that asked is no longer selected");
    const browser = tab.linkedBrowser;
    if (!String(browser.currentURI?.spec ?? "").startsWith("about:reader?")) return refuse(READER_ONLY_REFUSAL);
    const notice = await act(browser, { action, value, times }, { gesture: gesture === 1, reader_only: true });
    return { ok: true, value: JSON.stringify(notice) };
  });

  Services.mm.addMessageListener(MESSAGE_PREFIX + "done", reply_listener);
  core.on_shut_down(() => {
    Services.mm.removeMessageListener(MESSAGE_PREFIX + "done", reply_listener);
    for (const asked of [...awaiting.values()]) asked.settle(undefined);
  });
  core.add_frame_script_text(FRAME_SCRIPT);
}
