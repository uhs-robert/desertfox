// Generated from browser_module/sources/media.js by tools/build_browser_module.ts (just browser-module). Do not edit: change the source and build again.
"use strict";
(() => {
  // frame_script:browser_module/sources/media_frame.js
  var media_frame_default = '"use strict";\n(() => {\n  // browser_module/sources/frame_timers.js\n  var { setTimeout, clearTimeout } = ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs");\n\n  // src/shared/media.ts\n  var SPEED_RULE = { step: 0.05, min: 0.25, max: 4, reset: 1, snap: true };\n  var VOLUME_RULE = { step: 5, min: 0, max: 100, reset: 100 };\n  var FRAME_RULE = { step: 1 / 30, min: 0, max: Infinity, reset: 0 };\n  var SEEK_RULE = { step: 5, min: 0, max: Infinity, reset: 0 };\n  var PLAYING_MIN_SHARE = 0.25;\n\n  // src/background/media_actions.ts\n  function largest_by(scans, measure) {\n    let best;\n    for (const scan of scans) if (measure(scan) > 0 && (!best || measure(scan) > measure(best))) best = scan;\n    return best;\n  }\n  function choose_frames(scans, action, pin_frame) {\n    const pip_window = action === "pip" ? scans.find((scan) => scan.pip_open) : void 0;\n    if (pip_window) return [{ frame_id: pip_window.frame_id, target: "largest" }];\n    if (scans.some((scan) => scan.frame_id === pin_frame && scan.pinned)) return [{ frame_id: pin_frame, target: "pinned" }];\n    const largest_area = Math.max(0, ...scans.map((scan) => scan.video_area));\n    const big_enough = (audio, area) => audio > 0 || area >= largest_area * PLAYING_MIN_SHARE;\n    if (action === "pip" || action === "fullscreen" || action === "frame") {\n      const is_open = (scan) => action === "pip" ? scan.pip_open : action === "fullscreen" && scan.fullscreen_open;\n      const open = scans.find((scan) => is_open(scan) && scan.count > 0) ?? scans.find(is_open);\n      if (open) return [{ frame_id: open.frame_id, target: "largest" }];\n      const audible2 = largest_by(scans, (scan) => scan.audible_video_area);\n      if (audible2 && big_enough(0, audible2.audible_video_area)) return [{ frame_id: audible2.frame_id, target: "audible" }];\n      const playing2 = largest_by(scans, (scan) => scan.playing_video_area);\n      if (playing2 && big_enough(0, playing2.playing_video_area)) return [{ frame_id: playing2.frame_id, target: "playing" }];\n      const shown2 = largest_by(scans, (scan) => scan.video_area);\n      return shown2 ? [{ frame_id: shown2.frame_id, target: "largest" }] : [];\n    }\n    const audible = scans.filter((scan) => scan.audible > 0 && big_enough(scan.audible_audio, scan.audible_video_area));\n    const pauses_all = action === "play_pause" && audible.length > 0;\n    const playing = scans.filter((scan) => scan.playing > 0 && (pauses_all || big_enough(scan.playing_audio, scan.playing_video_area)));\n    if (audible.length > 0 && !pauses_all) return audible.map((scan) => ({ frame_id: scan.frame_id, target: "audible" }));\n    if (playing.length > 0) return playing.map((scan) => ({ frame_id: scan.frame_id, target: "playing" }));\n    const shown = largest_by(scans, (scan) => scan.video_area) ?? scans.find((scan) => scan.count > 0);\n    return shown ? [{ frame_id: shown.frame_id, target: "largest" }] : [];\n  }\n\n  // src/content/shadow.ts\n  var shadow_root_of = (element) => element.openOrClosedShadowRoot ?? element.shadowRoot;\n\n  // src/content/media/frame_media.ts\n  var without_drift = (value) => Math.round(value * 1e9) / 1e9;\n  function next_level(current, value, times, rule) {\n    if (value === void 0) return current;\n    if ((value === "end" || value === "percent") && !Number.isFinite(rule.max)) return current;\n    const from = (round) => rule.snap ? round(without_drift(current / rule.step)) * rule.step : current;\n    const wanted = value === "up" ? from(Math.floor) + rule.step * times : value === "down" ? from(Math.ceil) - rule.step * times : value === "reset" ? rule.reset : value === "end" ? rule.max : value === "percent" ? rule.min + (rule.max - rule.min) * times / 100 : value.startsWith("+") || value.startsWith("-") ? current + Number(value) : Number(value);\n    return Math.min(Math.max(without_drift(wanted), rule.min), rule.max);\n  }\n  var is_video = (player) => player.localName === "video";\n  var is_playing = (player) => !player.paused && !player.ended;\n  var is_audible = (player) => is_playing(player) && !player.muted && player.volume > 0;\n  var PLAY_GRACE_MS = 300;\n  var within_grace = (pending) => pending && Promise.race([pending, new Promise((resolve) => setTimeout(resolve, PLAY_GRACE_MS))]);\n  function media_in(root, found = []) {\n    for (const element of Array.from(root.querySelectorAll("*"))) {\n      if (element.localName === "video" || element.localName === "audio") found.push(element);\n      const shadow = shadow_root_of(element);\n      if (shadow) media_in(shadow, found);\n    }\n    return found;\n  }\n  function visible_area(element, width, height) {\n    if (element.checkVisibility && !element.checkVisibility({ visibilityProperty: true })) return 0;\n    const box = element.getBoundingClientRect();\n    return Math.max(0, Math.min(box.right, width) - Math.max(box.left, 0)) * Math.max(0, Math.min(box.bottom, height) - Math.max(box.top, 0));\n  }\n  function scan_frame(view) {\n    const found = view.players();\n    const video_areas = (list) => Math.max(0, ...list.map(({ area }) => area));\n    const playing = found.filter(({ player }) => is_playing(player));\n    const audible = found.filter(({ player }) => is_audible(player));\n    return {\n      count: found.length,\n      has_video: found.some(({ player }) => is_video(player)),\n      playing: playing.length,\n      audible: audible.length,\n      playing_audio: playing.filter(({ player }) => !is_video(player)).length,\n      audible_audio: audible.filter(({ player }) => !is_video(player)).length,\n      video_area: video_areas(found),\n      playing_video_area: video_areas(playing),\n      audible_video_area: video_areas(audible),\n      pip_open: !!view.pip_element(),\n      fullscreen_open: !!view.fullscreen_element(),\n      pinned: found.some(({ pinned_ }) => pinned_)\n    };\n  }\n  function largest(found) {\n    let best = found[0];\n    for (const entry of found) if (best && entry.area > best.area) best = entry;\n    return best?.player;\n  }\n  function in_target(player, target) {\n    return target === "audible" ? is_audible(player) : target === "playing" ? is_playing(player) : true;\n  }\n  function targets_of(view, request) {\n    const found = view.players();\n    if (request.target === "pinned") return found.filter(({ pinned_ }) => pinned_).map(({ player }) => player);\n    if (request.action === "pip" || request.action === "fullscreen") {\n      const open = request.action === "pip" ? view.pip_element() : view.fullscreen_element() && found.find(({ player }) => is_video(player))?.player;\n      if (open) return [open];\n      const videos = found.filter(({ player }) => is_video(player) && in_target(player, request.target));\n      const video = largest(videos);\n      return video ? [video] : [];\n    }\n    if (request.target !== "largest") return found.filter(({ player }) => in_target(player, request.target)).map(({ player }) => player);\n    const chosen = largest(found);\n    return chosen ? [chosen] : [];\n  }\n  var caption_tracks = (player) => Array.from(player.textTracks ?? []).filter(({ kind }) => kind === "subtitles" || kind === "captions");\n  function toggle_captions(player) {\n    const tracks = caption_tracks(player);\n    const shown = tracks.filter(({ mode }) => mode === "showing");\n    if (shown.length > 0) for (const track of shown) track.mode = "disabled";\n    else if (tracks[0]) (tracks.find((track) => track === player.querySelector?.("track[default]")?.track) ?? tracks[0]).mode = "showing";\n  }\n  function captions_of(players) {\n    const tracks = players.flatMap(caption_tracks);\n    return tracks.length === 0 ? "none" : tracks.some(({ mode }) => mode === "showing") ? "on" : "off";\n  }\n  var toggled = /* @__PURE__ */ new Map();\n  var site_player_of = (player, view) => view.site_controls(player) ? view.site_player() : void 0;\n  function paused_of(player, view) {\n    const site = site_player_of(player, view);\n    const playing = toggled.get(player) ?? site?.play?.running();\n    return playing === void 0 ? player.paused : !playing;\n  }\n  function state_of(player, view, captions) {\n    return {\n      captions,\n      rate: player.playbackRate,\n      volume: (site_player_of(player, view)?.get() ?? player.volume * 100) / 100,\n      muted: player.muted,\n      position: player.currentTime,\n      duration: Number.isFinite(player.duration) ? player.duration : null,\n      paused: paused_of(player, view),\n      // The document retargets the open element to the shadow host of a video inside a shadow root, so a comparison with the player fails there.\n      pip: !!view.pip_element(),\n      loop: player.loop,\n      fullscreen: !!view.fullscreen_element()\n    };\n  }\n  function change(player, request, view) {\n    const { action, value, times } = request;\n    if (value === void 0 && (action === "speed" || action === "volume" || action === "seek")) return;\n    if (action === "speed") player.playbackRate = next_level(player.playbackRate, value, times, SPEED_RULE);\n    else if (action === "volume") {\n      const site = site_player_of(player, view);\n      const now = site?.get() ?? player.volume * 100;\n      const next = Math.round(next_level(now, value, times, VOLUME_RULE));\n      if (site) site.set(next);\n      else player.volume = next / 100;\n    } else if (action === "seek") player.currentTime = next_level(player.currentTime, value, times, { ...SEEK_RULE, max: Number.isFinite(player.duration) ? player.duration : SEEK_RULE.max });\n    else if (action === "play_pause") {\n      const site = site_player_of(player, view)?.play;\n      if (site) {\n        const playing = !(is_playing(player) || site.running());\n        site.set(playing);\n        return void toggled.set(player, playing);\n      }\n      return is_playing(player) ? player.pause() : within_grace(player.play());\n    } else if (action === "captions") toggle_captions(player);\n    else if (action === "frame") {\n      player.pause();\n      player.currentTime = next_level(player.currentTime, value, times, { ...FRAME_RULE, max: Number.isFinite(player.duration) ? player.duration : Infinity });\n    } else if (action === "mute") player.muted = !player.muted;\n    else if (action === "loop") player.loop = !player.loop;\n    else if (action === "fullscreen") return view.toggle_fullscreen(player);\n    else if (action === "info") return;\n    else if (view.pip_element()) return view.exit_pip();\n    else return player.requestPictureInPicture?.();\n  }\n  async function apply_in_frame(view, request) {\n    toggled.clear();\n    const players = targets_of(view, request).filter((player) => request.action !== "frame" || is_video(player));\n    const settled = await Promise.allSettled(players.map((player) => change(player, request, view)));\n    const failure = settled.find((outcome) => outcome.status === "rejected");\n    if (failure) return refused(failure.reason);\n    const [first] = players;\n    return first ? { acted: players.length, state: state_of(first, view, captions_of(players)) } : { acted: 0 };\n  }\n  function refused(error) {\n    const { name, message } = error ?? {};\n    return { acted: 0, error_name: String(name ?? "Error"), error_message: String(message ?? error) };\n  }\n\n  // browser_module/sources/media_frame.js\n  var MESSAGE_PREFIX = "desertfox-browser-module:media-";\n  var ENABLED_PREF = "desertfox.browser_module.enabled";\n  var ACTIONS = ["play_pause", "speed", "volume", "seek", "pip", "fullscreen"];\n  var VALUES = ["up", "down", "reset", "end", "percent"];\n  var GESTURE_ACTIONS = ["play_pause", "pip"];\n  var MAX_TIMES = 1e4;\n  var MAX_FULLSCREEN_LEVELS = 4;\n  var module_on = () => {\n    try {\n      return Services.prefs.getBoolPref(ENABLED_PREF, false);\n    } catch (_) {\n      return false;\n    }\n  };\n  function acts_on(doc, reader_only) {\n    const principal = doc?.nodePrincipal;\n    if (!principal || principal.isSystemPrincipal || principal.addonId) return false;\n    return !reader_only || String(doc.documentURI ?? "").startsWith("about:reader?");\n  }\n  function frame_view(win) {\n    const doc = win.document;\n    return {\n      players: () => media_in(doc).map((element) => ({ player: element, area: element.localName === "video" ? visible_area(element, win.innerWidth, win.innerHeight) : 0 })),\n      site_player: () => void 0,\n      site_controls: () => false,\n      pip_element: () => doc.pictureInPictureElement,\n      exit_pip: () => doc.exitPictureInPicture(),\n      fullscreen_element: () => doc.fullscreenElement,\n      toggle_fullscreen: async (player) => {\n        if (!doc.fullscreenElement) return player.requestFullscreen();\n        for (let level = 0; doc.fullscreenElement && level < MAX_FULLSCREEN_LEVELS; level++) await doc.exitFullscreen();\n      }\n    };\n  }\n  function apply_with_input(win, view, request, gesture) {\n    const input = gesture ? win.windowUtils.setHandlingUserInput(true) : void 0;\n    try {\n      return apply_in_frame(view, request);\n    } finally {\n      input?.destruct();\n    }\n  }\n  var plain_state = (state) => state && { rate: state.rate, volume: state.volume, muted: state.muted, position: state.position, paused: state.paused, pip: state.pip, fullscreen: state.fullscreen };\n  addMessageListener(MESSAGE_PREFIX + "act", async ({ data }) => {\n    const { req, inner, action, value, times, gesture, reader_only } = data ?? {};\n    if (!Number.isSafeInteger(req)) return;\n    const reply = (fields) => sendAsyncMessage(MESSAGE_PREFIX + "done", { req, inner, ...fields });\n    try {\n      const win = content;\n      if (!module_on() || win?.windowGlobalChild?.innerWindowId !== inner || !ACTIONS.includes(action) || value !== void 0 && !VALUES.includes(value)) return reply({ error: "changed" });\n      if (!acts_on(win.document, reader_only === true)) return reply({ error: "not_here" });\n      const view = frame_view(win);\n      const [plan] = choose_frames([{ ...scan_frame(view), frame_id: 0 }], action);\n      if (!plan) return reply({ result: { acted: 0 } });\n      const count = Number.isSafeInteger(times) ? Math.min(Math.max(times, 1), MAX_TIMES) : 1;\n      const result = await apply_with_input(win, view, { type: "media_apply", target: plan.target, action, value, times: count }, gesture === true && GESTURE_ACTIONS.includes(action));\n      reply({ result: { acted: result.acted, ...result.state && { state: plain_state(result.state) }, ...result.error_name !== void 0 && { error_name: result.error_name } } });\n    } catch (_) {\n      reply({ error: "changed" });\n    }\n  });\n})();\n';

  // browser_module/sources/media.js
  var scope = globalThis;
  var core = Services.desertfox_browser_module;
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
      try {
        define(core);
      } catch (error) {
        core.log_once(`the media feature is off for this session: ${error}`);
      }
    }
  }
  function define(core2) {
    const MESSAGE_PREFIX = "desertfox-browser-module:media-";
    const MODULE_MEDIA_ACTIONS = ["play_pause", "speed", "volume", "seek", "pip", "fullscreen", "skip"];
    const MODULE_MEDIA_VALUES = ["up", "down", "reset", "end", "percent", "next", "previous"];
    const NOTICE_MIN_GAP_MS = 250;
    const COUNTED_VALUES = ["up", "down", "percent"];
    const REPLY_MS = 1500;
    const MAX_PLAYERS = 1e3;
    const MAX_RATE = 16;
    const MAX_SECONDS = 1e7;
    const ERROR_NAMES = ["NotAllowedError", "NotSupportedError", "InvalidStateError", "SecurityError", "AbortError", "TypeError"];
    const READER_ONLY_REFUSAL = "Media runs here only in Reader View";
    const { setTimeout, clearTimeout } = ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs");
    const { ExtensionParent } = ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs");
    const is_record = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
    const refuse = (error) => ({ ok: false, error });
    const awaiting = /* @__PURE__ */ new Map();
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
        const timer = setTimeout(() => settle(void 0), REPLY_MS);
        awaiting.set(req, { browser, inner, settle });
        try {
          browser.messageManager.sendAsyncMessage(MESSAGE_PREFIX + "act", { req, inner, ...fields });
        } catch (_) {
          settle(void 0);
        }
      });
    }
    const within = (value, max) => typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= max;
    const capped = (value, max) => within(value, Infinity) ? Math.min(value, max) : void 0;
    function checked_result(value) {
      if (!is_record(value) || !Number.isInteger(value.acted) || !within(value.acted, MAX_PLAYERS)) return void 0;
      if (value.error_name !== void 0) return { acted: 0, error_name: ERROR_NAMES.includes(value.error_name) ? value.error_name : "Error" };
      if (value.state === void 0) return { acted: value.acted };
      const state = value.state;
      if (!is_record(state)) return void 0;
      const [rate, volume, position] = [capped(state.rate, MAX_RATE), capped(state.volume, 1), capped(state.position, MAX_SECONDS)];
      if (rate === void 0 || volume === void 0 || position === void 0) return void 0;
      if (![state.muted, state.paused, state.pip, state.fullscreen].every((flag) => typeof flag === "boolean")) return void 0;
      return { acted: value.acted, state: { rate, volume, muted: state.muted, position, paused: state.paused, pip: state.pip, fullscreen: state.fullscreen } };
    }
    const reply_listener = (message) => {
      try {
        const { target, data } = message;
        if (!is_record(data)) return;
        const asked = awaiting.get(data.req);
        if (!asked || asked.browser !== target || data.inner !== asked.inner || target.innerWindowID !== asked.inner) return;
        asked.settle(data.error === "not_here" ? { acted: 0 } : checked_result(data.result));
      } catch (error) {
        core2.log_once(`a media reply was dropped after an error: ${error}`);
      }
    };
    function notice_of(action, result) {
      if (!result) return { notice: "media_failed" };
      if (result.error_name !== void 0) {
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
    function act(browser, { action, value, times }, options) {
      if (times !== void 0 && !COUNTED_VALUES.includes(value)) return Promise.resolve({ notice: "media_count_refused" });
      if (action === "skip") return Promise.resolve({ notice: value === "previous" ? "media_no_previous" : "media_no_next" });
      return ask_frame_script(browser, { action, value, times, gesture: options.gesture, reader_only: options.reader_only }).then((result) => notice_of(action, result));
    }
    const last_notice_at = /* @__PURE__ */ new WeakMap();
    function show_notice(win, tab, notice) {
      let tab_id;
      try {
        tab_id = ExtensionParent.apiManager.global.tabTracker.getId(tab);
      } catch (_) {
        return;
      }
      const now = Date.now();
      if (!core2.may_act(win) || now - (last_notice_at.get(tab) ?? Number.NEGATIVE_INFINITY) < NOTICE_MIN_GAP_MS) return;
      last_notice_at.set(tab, now);
      const sent = core2.send("notice.show", { tab_id, notice: notice.notice, ...notice.n !== void 0 && { n: notice.n } });
      if (!sent.ok) core2.log_once(`a media notice was not sent: ${sent.problem}`);
    }
    const ACTION_ARG = { type: "enum", values: MODULE_MEDIA_ACTIONS };
    const VALUE_ARG = { type: "enum", values: [void 0, ...MODULE_MEDIA_VALUES] };
    const TIMES_ARG = { type: "optional_int" };
    core2.define_command("media.act", {
      args: { action: ACTION_ARG, value: VALUE_ARG, times: TIMES_ARG },
      // The core runs a command only for the user's own key, so a play or a picture-in-picture may count as user input here.
      run({ window: win, browser, tab, args }) {
        if (!core2.may_act(win) || win.gBrowser?.selectedBrowser !== browser) return;
        act(browser, args, { gesture: true, reader_only: false }).then(
          (notice) => show_notice(win, tab, notice),
          (error) => core2.log_once(`a media key failed: ${error}`)
        );
      }
    });
    const is_browser_window = (win) => !!win && !win.closed && win.document?.documentElement?.getAttribute("windowtype") === "navigator:browser" && !!win.gBrowser;
    function window_of(tab_id) {
      let tab = null;
      try {
        tab = ExtensionParent.apiManager.global.tabTracker.getTab(tab_id, null);
      } catch (_) {
        tab = null;
      }
      if (!tab || tab.closing) return void 0;
      const win = [...Services.wm.getEnumerator("navigator:browser")].find((each) => is_browser_window(each) && each.gBrowser.getTabForBrowser(tab.linkedBrowser) === tab);
      return win ? { win, tab } : void 0;
    }
    core2.register_kind("media.apply", async ({ tab_id, action, value, times, gesture }) => {
      const found = window_of(tab_id);
      if (!found) return refuse("The tab that asked is gone");
      const { win, tab } = found;
      if (!core2.may_act(win)) return refuse("The browser module may not act in this window");
      if (win.gBrowser.selectedTab !== tab) return refuse("The tab that asked is no longer selected");
      const browser = tab.linkedBrowser;
      if (!String(browser.currentURI?.spec ?? "").startsWith("about:reader?")) return refuse(READER_ONLY_REFUSAL);
      const notice = await act(browser, { action, value, times }, { gesture: gesture === 1, reader_only: true });
      return { ok: true, value: JSON.stringify(notice) };
    });
    Services.mm.addMessageListener(MESSAGE_PREFIX + "done", reply_listener);
    core2.on_shut_down(() => {
      Services.mm.removeMessageListener(MESSAGE_PREFIX + "done", reply_listener);
      for (const asked of [...awaiting.values()]) asked.settle(void 0);
    });
    core2.add_frame_script_text(media_frame_default);
  }
})();
