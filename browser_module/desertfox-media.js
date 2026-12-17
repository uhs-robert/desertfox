// Generated from browser_module/sources/media.js by tools/build_browser_module.ts (just browser-module). Do not edit: change the source and build again.
"use strict";
(() => {
  // frame_script:browser_module/sources/media_frame.js
  var media_frame_default = '"use strict";\n(() => {\n  // browser_module/sources/frame_timers.js\n  var { setTimeout, clearTimeout } = ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs");\n\n  // src/shared/media.ts\n  var SPEED_RULE = { step: 0.05, min: 0.25, max: 4, reset: 1, snap: true };\n  var VOLUME_RULE = { step: 5, min: 0, max: 100, reset: 100 };\n  var FRAME_RULE = { step: 1 / 30, min: 0, max: Infinity, reset: 0 };\n  var SEEK_RULE = { step: 5, min: 0, max: Infinity, reset: 0 };\n  var PLAYING_MIN_SHARE = 0.25;\n\n  // src/background/media_actions.ts\n  function largest_by(scans, measure) {\n    let best;\n    for (const scan of scans) if (measure(scan) > 0 && (!best || measure(scan) > measure(best))) best = scan;\n    return best;\n  }\n  function choose_frames(scans, action, pin_frame) {\n    const pip_window = action === "pip" ? scans.find((scan) => scan.pip_open) : void 0;\n    if (pip_window) return [{ frame_id: pip_window.frame_id, target: "largest" }];\n    if (scans.some((scan) => scan.frame_id === pin_frame && scan.pinned)) return [{ frame_id: pin_frame, target: "pinned" }];\n    const largest_area = Math.max(0, ...scans.map((scan) => scan.video_area));\n    const big_enough = (audio, area) => audio > 0 || area >= largest_area * PLAYING_MIN_SHARE;\n    if (action === "pip" || action === "fullscreen" || action === "frame") {\n      const is_open = (scan) => action === "pip" ? scan.pip_open : action === "fullscreen" && scan.fullscreen_open;\n      const open = scans.find((scan) => is_open(scan) && scan.count > 0) ?? scans.find(is_open);\n      if (open) return [{ frame_id: open.frame_id, target: "largest" }];\n      const audible2 = largest_by(scans, (scan) => scan.audible_video_area);\n      if (audible2 && big_enough(0, audible2.audible_video_area)) return [{ frame_id: audible2.frame_id, target: "audible" }];\n      const playing2 = largest_by(scans, (scan) => scan.playing_video_area);\n      if (playing2 && big_enough(0, playing2.playing_video_area)) return [{ frame_id: playing2.frame_id, target: "playing" }];\n      const shown2 = largest_by(scans, (scan) => scan.video_area);\n      return shown2 ? [{ frame_id: shown2.frame_id, target: "largest" }] : [];\n    }\n    const audible = scans.filter((scan) => scan.audible > 0 && big_enough(scan.audible_audio, scan.audible_video_area));\n    const pauses_all = action === "play_pause" && audible.length > 0;\n    const playing = scans.filter((scan) => scan.playing > 0 && (pauses_all || big_enough(scan.playing_audio, scan.playing_video_area)));\n    if (audible.length > 0 && !pauses_all) return audible.map((scan) => ({ frame_id: scan.frame_id, target: "audible" }));\n    if (playing.length > 0) return playing.map((scan) => ({ frame_id: scan.frame_id, target: "playing" }));\n    const shown = largest_by(scans, (scan) => scan.video_area) ?? scans.find((scan) => scan.count > 0);\n    return shown ? [{ frame_id: shown.frame_id, target: "largest" }] : [];\n  }\n\n  // src/content/shadow.ts\n  var shadow_root_of = (element) => element.openOrClosedShadowRoot ?? element.shadowRoot;\n\n  // src/content/lib/media_in.ts\n  function media_in(root, found = []) {\n    for (const element of Array.from(root.querySelectorAll("*"))) {\n      if (element.localName === "video" || element.localName === "audio") found.push(element);\n      const shadow = shadow_root_of(element);\n      if (shadow) media_in(shadow, found);\n    }\n    return found;\n  }\n\n  // src/content/media/frame_media.ts\n  var without_drift = (value) => Math.round(value * 1e9) / 1e9;\n  function next_level(current, value, times, rule) {\n    if (value === void 0) return current;\n    if ((value === "end" || value === "percent") && !Number.isFinite(rule.max)) return current;\n    const from = (round) => rule.snap ? round(without_drift(current / rule.step)) * rule.step : current;\n    const wanted = value === "up" ? from(Math.floor) + rule.step * times : value === "down" ? from(Math.ceil) - rule.step * times : value === "reset" ? rule.reset : value === "end" ? rule.max : value === "percent" ? rule.min + (rule.max - rule.min) * times / 100 : value.startsWith("+") || value.startsWith("-") ? current + Number(value) : Number(value);\n    return Math.min(Math.max(without_drift(wanted), rule.min), rule.max);\n  }\n  var is_video = (player) => player.localName === "video";\n  var is_playing = (player) => !player.paused && !player.ended;\n  var is_audible = (player) => is_playing(player) && !player.muted && player.volume > 0;\n  var PLAY_GRACE_MS = 300;\n  var within_grace = (pending) => pending && Promise.race([pending, new Promise((resolve) => setTimeout(resolve, PLAY_GRACE_MS))]);\n  function visible_area(element, width, height) {\n    if (element.checkVisibility && !element.checkVisibility({ visibilityProperty: true })) return 0;\n    const box = element.getBoundingClientRect();\n    return Math.max(0, Math.min(box.right, width) - Math.max(box.left, 0)) * Math.max(0, Math.min(box.bottom, height) - Math.max(box.top, 0));\n  }\n  function scan_frame(view) {\n    const found = view.players();\n    const video_areas = (list) => Math.max(0, ...list.map(({ area }) => area));\n    const playing = found.filter(({ player }) => is_playing(player));\n    const audible = found.filter(({ player }) => is_audible(player));\n    return {\n      count: found.length,\n      has_video: found.some(({ player }) => is_video(player)),\n      playing: playing.length,\n      audible: audible.length,\n      playing_audio: playing.filter(({ player }) => !is_video(player)).length,\n      audible_audio: audible.filter(({ player }) => !is_video(player)).length,\n      video_area: video_areas(found),\n      playing_video_area: video_areas(playing),\n      audible_video_area: video_areas(audible),\n      pip_open: !!view.pip_element(),\n      fullscreen_open: !!view.fullscreen_element(),\n      pinned: found.some(({ pinned_ }) => pinned_)\n    };\n  }\n  function largest(found) {\n    let best = found[0];\n    for (const entry of found) if (best && entry.area > best.area) best = entry;\n    return best?.player;\n  }\n  function in_target(player, target) {\n    return target === "audible" ? is_audible(player) : target === "playing" ? is_playing(player) : true;\n  }\n  function targets_of(view, request) {\n    const found = view.players();\n    if (request.target === "pinned") return found.filter(({ pinned_ }) => pinned_).map(({ player }) => player);\n    if (request.action === "pip" || request.action === "fullscreen") {\n      const open = request.action === "pip" ? view.pip_element() : view.fullscreen_element() && found.find(({ player }) => is_video(player))?.player;\n      if (open) return [open];\n      const videos = found.filter(({ player }) => is_video(player) && in_target(player, request.target));\n      const video = largest(videos);\n      return video ? [video] : [];\n    }\n    if (request.target !== "largest") return found.filter(({ player }) => in_target(player, request.target)).map(({ player }) => player);\n    const chosen = largest(found);\n    return chosen ? [chosen] : [];\n  }\n  var caption_tracks = (player) => Array.from(player.textTracks ?? []).filter(({ kind }) => kind === "subtitles" || kind === "captions");\n  function toggle_captions(player) {\n    const tracks = caption_tracks(player);\n    const shown = tracks.filter(({ mode }) => mode === "showing");\n    if (shown.length > 0) for (const track of shown) track.mode = "disabled";\n    else if (tracks[0]) (tracks.find((track) => track === player.querySelector?.("track[default]")?.track) ?? tracks[0]).mode = "showing";\n  }\n  function captions_of(players) {\n    const tracks = players.flatMap(caption_tracks);\n    return tracks.length === 0 ? "none" : tracks.some(({ mode }) => mode === "showing") ? "on" : "off";\n  }\n  var toggled = /* @__PURE__ */ new Map();\n  var site_player_of = (player, view) => view.site_controls(player) ? view.site_player() : void 0;\n  function paused_of(player, view) {\n    const site = site_player_of(player, view);\n    const playing = toggled.get(player) ?? site?.play?.running();\n    return playing === void 0 ? player.paused : !playing;\n  }\n  function state_of(player, view, captions) {\n    return {\n      captions,\n      rate: player.playbackRate,\n      volume: (site_player_of(player, view)?.get() ?? player.volume * 100) / 100,\n      muted: player.muted,\n      position: player.currentTime,\n      duration: Number.isFinite(player.duration) ? player.duration : null,\n      paused: paused_of(player, view),\n      // The document retargets the open element to the shadow host of a video inside a shadow root, so a comparison with the player fails there.\n      pip: !!view.pip_element(),\n      loop: player.loop,\n      fullscreen: !!view.fullscreen_element()\n    };\n  }\n  function change(player, request, view) {\n    const { action, value, times } = request;\n    if (value === void 0 && (action === "speed" || action === "volume" || action === "seek")) return;\n    if (action === "speed") player.playbackRate = next_level(player.playbackRate, value, times, SPEED_RULE);\n    else if (action === "volume") {\n      const site = site_player_of(player, view);\n      const now = site?.get() ?? player.volume * 100;\n      const next = Math.round(next_level(now, value, times, VOLUME_RULE));\n      if (site) site.set(next);\n      else player.volume = next / 100;\n    } else if (action === "seek") player.currentTime = next_level(player.currentTime, value, times, { ...SEEK_RULE, max: Number.isFinite(player.duration) ? player.duration : SEEK_RULE.max });\n    else if (action === "play_pause") {\n      const site = site_player_of(player, view)?.play;\n      if (site) {\n        const playing = !(is_playing(player) || site.running());\n        site.set(playing);\n        return void toggled.set(player, playing);\n      }\n      return is_playing(player) ? player.pause() : within_grace(player.play());\n    } else if (action === "captions") toggle_captions(player);\n    else if (action === "frame") {\n      player.pause();\n      player.currentTime = next_level(player.currentTime, value, times, { ...FRAME_RULE, max: Number.isFinite(player.duration) ? player.duration : Infinity });\n    } else if (action === "mute") player.muted = !player.muted;\n    else if (action === "loop") player.loop = !player.loop;\n    else if (action === "fullscreen") return view.toggle_fullscreen(player);\n    else if (action === "info") return;\n    else if (view.pip_element()) return view.exit_pip();\n    else return player.requestPictureInPicture?.();\n  }\n  async function apply_in_frame(view, request) {\n    toggled.clear();\n    const players = targets_of(view, request).filter((player) => request.action !== "frame" || is_video(player));\n    const settled = await Promise.allSettled(players.map((player) => change(player, request, view)));\n    const failure = settled.find((outcome) => outcome.status === "rejected");\n    if (failure) return refused(failure.reason);\n    const [first] = players;\n    return first ? { acted: players.length, state: state_of(first, view, captions_of(players)) } : { acted: 0 };\n  }\n  function refused(error) {\n    const { name, message } = error ?? {};\n    return { acted: 0, error_name: String(name ?? "Error"), error_message: String(message ?? error) };\n  }\n\n  // src/content/player_box.ts\n  var SAME_SIZE_PX = 1;\n  var parent_across_shadow = (element) => element.parentElement ?? element.parentNode?.host ?? null;\n  function player_box(media) {\n    const size = media.getBoundingClientRect();\n    let box = media;\n    for (let up = parent_across_shadow(media); up && up !== up.ownerDocument.body && up !== up.ownerDocument.documentElement; up = parent_across_shadow(up)) {\n      const outer = up.getBoundingClientRect();\n      if (Math.abs(outer.width - size.width) > SAME_SIZE_PX || Math.abs(outer.height - size.height) > SAME_SIZE_PX) break;\n      box = up;\n    }\n    return box;\n  }\n  var FULLSCREEN_LABEL = /full[\\s_-]?screen/i;\n  var labelled = (element) => [element.getAttribute("aria-label"), element.getAttribute("title"), element.getAttribute("class")].some((text) => FULLSCREEN_LABEL.test(text ?? ""));\n  var holds = (ancestor, inner) => {\n    for (let up = inner; up; up = parent_across_shadow(up)) if (up === ancestor) return true;\n    return false;\n  };\n  function fullscreen_controls(scope, video) {\n    const found = Array.from(scope.querySelectorAll("*")).filter(labelled);\n    const innermost = found.filter((element) => !found.some((other) => other !== element && element.contains(other)));\n    return innermost.map((match) => match.closest("button, a, [role=button]") ?? match).filter((control) => typeof control.click === "function" && !holds(control, video));\n  }\n  var real_control = (element) => ["button", "a", "input"].includes(element.localName) || element.getAttribute("role") === "button" || element.localName.includes("-");\n  function apart_from(other, video) {\n    const [a, b] = [other.getBoundingClientRect(), video.getBoundingClientRect()];\n    return a.width > 0 && a.height > 0 && (a.right <= b.left || a.left >= b.right || a.bottom <= b.top || a.top >= b.bottom);\n  }\n  function find_player(video) {\n    const box = player_box(video);\n    const browser_controls = video.controls;\n    const chain = [];\n    for (let up = parent_across_shadow(video); up && up !== up.ownerDocument.body && up !== up.ownerDocument.documentElement; up = parent_across_shadow(up)) {\n      if (Array.from(up.querySelectorAll("video")).some((other) => other !== video && apart_from(other, video))) break;\n      if (browser_controls && !holds(box, up)) break;\n      chain.push(up);\n    }\n    const roots = [video, ...chain].map((element) => element.getRootNode()).filter((root) => "host" in root);\n    const scopes = /* @__PURE__ */ new Set([...roots, ...chain.slice(-1)]);\n    const controls = [...scopes].flatMap((scope) => fullscreen_controls(scope, video)).filter((control) => holds(box, control) || real_control(control));\n    for (const player of chain) {\n      const button = controls.find((control) => holds(player, control));\n      if (button) return { player, button };\n    }\n    return { player: box };\n  }\n\n  // browser_module/sources/media_frame.js\n  var MESSAGE_PREFIX = "desertfox-browser-module:media-";\n  var ENABLED_PREF = "desertfox.browser_module.enabled";\n  var ACTIONS = ["play_pause", "speed", "volume", "seek", "pip", "fullscreen", "mute", "loop", "captions", "frame", "info", "enter"];\n  var VALUES = ["up", "down", "reset", "end", "percent"];\n  var GESTURE_ACTIONS = ["play_pause", "pip"];\n  var MAX_TIMES = 1e4;\n  var MAX_FULLSCREEN_LEVELS = 4;\n  var module_on = () => {\n    try {\n      return Services.prefs.getBoolPref(ENABLED_PREF, false);\n    } catch (_) {\n      return false;\n    }\n  };\n  var WATCH_DELAY_MS = 100;\n  var TEXT_INPUT = /^(?!button$|checkbox$|radio$|submit$|reset$|image$|file$|range$|color$|hidden$)/;\n  var is_field = (node) => !!node?.localName && (node.isContentEditable || node.localName === "textarea" || node.localName === "select" || node.localName === "input" && TEXT_INPUT.test(node.type || "text"));\n  function acts_on(doc, reader_only) {\n    const principal = doc?.nodePrincipal;\n    if (!principal || principal.isSystemPrincipal || principal.addonId) return false;\n    return !reader_only || String(doc.documentURI ?? "").startsWith("about:reader?");\n  }\n  function frame_view(win) {\n    const doc = win.document;\n    const pinned = pinned_element(win);\n    return {\n      players: () => media_in(doc).map((element) => ({ player: element, area: element.localName === "video" ? visible_area(element, win.innerWidth, win.innerHeight) : 0, pinned_: element === pinned })),\n      site_player: () => void 0,\n      site_controls: () => false,\n      pip_element: () => doc.pictureInPictureElement,\n      exit_pip: () => doc.exitPictureInPicture(),\n      fullscreen_element: () => doc.fullscreenElement,\n      toggle_fullscreen: async (player) => {\n        if (!doc.fullscreenElement) return player.requestFullscreen();\n        for (let level = 0; doc.fullscreenElement && level < MAX_FULLSCREEN_LEVELS; level++) await doc.exitFullscreen();\n      }\n    };\n  }\n  function apply_with_input(win, view, request, gesture) {\n    const input = gesture ? win.windowUtils.setHandlingUserInput(true) : void 0;\n    try {\n      return apply_in_frame(view, request);\n    } finally {\n      input?.destruct();\n    }\n  }\n  var watch;\n  function pinned_element(win) {\n    const element = watch?.inner === win.windowGlobalChild?.innerWindowId ? watch.pin?.deref() : void 0;\n    return element?.isConnected ? element : void 0;\n  }\n  function main_video(win) {\n    const area = (element) => visible_area(element, win.innerWidth, win.innerHeight);\n    const pinned = pinned_element(win);\n    if (pinned?.localName === "video" && area(pinned) > 0) return pinned;\n    return media_in(win.document).filter((element) => element.localName === "video" && area(element) > 0).sort((a, b) => area(b) - area(a))[0];\n  }\n  var this_tab = typeof docShell === "undefined" ? void 0 : docShell?.messageManager;\n  var media_routes = Object.freeze({ main_video, find_player });\n  function lend_routes() {\n    if (this_tab) (globalThis.desertfox_media_routes ??= /* @__PURE__ */ new WeakMap()).set(this_tab, media_routes);\n  }\n  function withdraw_routes() {\n    const lent = globalThis.desertfox_media_routes;\n    if (this_tab && lent?.get(this_tab) === media_routes) lent.delete(this_tab);\n  }\n  function stop_watch() {\n    const ended = watch;\n    watch = void 0;\n    if (!ended) return;\n    withdraw_routes();\n    clearTimeout(ended.timer);\n    ended.observer?.disconnect();\n    for (const [type, listener] of ended.listeners) removeEventListener(type, listener, true);\n  }\n  function end_watch(reason) {\n    const ended = watch;\n    stop_watch();\n    if (ended) sendAsyncMessage(MESSAGE_PREFIX + "ended", { inner: ended.inner, reason });\n  }\n  var holds_media = (win) => pinned_element(win) !== void 0 || media_in(win.document).some((element) => element.localName === "video");\n  function start_watch(win, inner, pin) {\n    stop_watch();\n    const started = { inner, pin: pin && new WeakRef(pin), timer: void 0, observer: void 0, listeners: [] };\n    watch = started;\n    lend_routes();\n    const check = () => {\n      started.timer = void 0;\n      if (watch === started && !holds_media(win)) end_watch("gone");\n    };\n    started.observer = new win.MutationObserver(() => {\n      if (started.timer === void 0) started.timer = setTimeout(check, WATCH_DELAY_MS);\n    });\n    started.observer.observe(win.document, { childList: true, subtree: true });\n    const listen = (type, listener) => {\n      addEventListener(type, listener, true);\n      started.listeners.push([type, listener]);\n    };\n    listen("focusin", (event) => {\n      if (watch === started && is_field(event.target)) end_watch("field");\n    });\n    listen("pagehide", (event) => {\n      if (watch === started && event.target === win.document) end_watch("gone");\n    });\n  }\n  function pick_of(win, ref) {\n    if (typeof ref !== "object" || ref === null || !Number.isSafeInteger(ref.browsingContextId) || typeof ref.id !== "number") return void 0;\n    const { ContentDOMReference } = ChromeUtils.importESModule("resource://gre/modules/ContentDOMReference.sys.mjs");\n    const element = ContentDOMReference.resolve({ browsingContextId: ref.browsingContextId, id: ref.id });\n    return element && element.ownerDocument === win.document && (element.localName === "video" || element.localName === "audio") && element.isConnected ? element : void 0;\n  }\n  function enter(win, inner, ref) {\n    const pin = ref === void 0 ? void 0 : pick_of(win, ref);\n    if (ref !== void 0 && !pin) return { acted: 0 };\n    if (!pin && !media_in(win.document).some((element) => element.localName === "video")) return { acted: 0 };\n    if (watch?.inner === inner && !pin) return { acted: 1 };\n    start_watch(win, inner, pin);\n    return { acted: 1 };\n  }\n  addMessageListener(MESSAGE_PREFIX + "leave", ({ data }) => {\n    if (watch && data?.inner === watch.inner) stop_watch();\n  });\n  var plain_state = (state) => state && { rate: state.rate, volume: state.volume, muted: state.muted, position: state.position, duration: state.duration, paused: state.paused, pip: state.pip, fullscreen: state.fullscreen, loop: state.loop, captions: state.captions };\n  addMessageListener(MESSAGE_PREFIX + "act", async ({ data }) => {\n    const { req, inner, action, value, times, gesture, reader_only } = data ?? {};\n    if (!Number.isSafeInteger(req)) return;\n    const reply = (fields) => sendAsyncMessage(MESSAGE_PREFIX + "done", { req, inner, ...fields });\n    try {\n      const win = content;\n      if (!module_on() || win?.windowGlobalChild?.innerWindowId !== inner || !ACTIONS.includes(action) || value !== void 0 && !VALUES.includes(value)) return reply({ error: "changed" });\n      if (!acts_on(win.document, reader_only === true)) return reply({ error: "not_here" });\n      if (action === "enter") return reply({ result: enter(win, inner, data.pin) });\n      const view = frame_view(win);\n      const [plan] = choose_frames([{ ...scan_frame(view), frame_id: 0 }], action, 0);\n      if (!plan) return reply({ result: { acted: 0 } });\n      const count = Number.isSafeInteger(times) ? Math.min(Math.max(times, 1), MAX_TIMES) : 1;\n      const result = await apply_with_input(win, view, { type: "media_apply", target: plan.target, action, value, times: count }, gesture === true && GESTURE_ACTIONS.includes(action));\n      reply({ result: { acted: result.acted, ...result.state && { state: plain_state(result.state) }, ...result.error_name !== void 0 && { error_name: result.error_name } } });\n    } catch (_) {\n      reply({ error: "changed" });\n    }\n  });\n})();\n';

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
    const MODULE_MEDIA_ACTIONS = ["play_pause", "speed", "volume", "seek", "pip", "fullscreen", "skip", "enter", "mute", "loop", "captions", "frame", "info"];
    const MODULE_MEDIA_VALUES = ["up", "down", "reset", "end", "percent", "next", "previous"];
    const NOTICE_MIN_GAP_MS = 250;
    const COUNTED_VALUES = ["up", "down", "percent"];
    const REPLY_MS = 1500;
    const MAX_PLAYERS = 1e3;
    const MAX_RATE = 16;
    const MAX_SECONDS = 1e7;
    const ERROR_NAMES = ["NotAllowedError", "NotSupportedError", "InvalidStateError", "SecurityError", "AbortError", "TypeError"];
    const CAPTIONS = ["none", "on", "off"];
    const MAX_NOTICE_COUNT = 1e6;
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
      const duration = state.duration ? capped(state.duration, MAX_NOTICE_COUNT) : 0;
      if (rate === void 0 || volume === void 0 || position === void 0 || duration === void 0) return void 0;
      if (![state.muted, state.paused, state.pip, state.fullscreen, state.loop].every((flag) => typeof flag === "boolean") || !CAPTIONS.includes(state.captions)) return void 0;
      return { acted: value.acted, state: { rate, volume, muted: state.muted, position, duration, paused: state.paused, pip: state.pip, fullscreen: state.fullscreen, loop: state.loop, captions: state.captions } };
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
      if (!state || acted === 0) return { notice: action === "pip" || action === "fullscreen" || action === "frame" ? "media_no_video" : "media_none" };
      if (action === "play_pause") return { notice: state.paused ? "media_paused" : "media_playing", n: acted };
      if (action === "speed") return { notice: "media_speed", n: Math.round(state.rate * 100) };
      if (action === "volume") return { notice: state.muted ? "media_volume_muted" : "media_volume", n: Math.round(state.volume * 100) };
      if (action === "seek") return { notice: "media_seek", n: Math.floor(state.position) };
      if (action === "pip") return { notice: state.pip ? "media_pip_on" : "media_pip_off" };
      if (action === "mute") return { notice: state.muted ? "media_muted" : "media_unmuted" };
      if (action === "loop") return { notice: state.loop ? "media_loop_on" : "media_loop_off" };
      if (action === "captions") return { notice: state.captions === "none" ? "media_no_captions" : state.captions === "on" ? "media_captions_on" : "media_captions_off" };
      if (action === "info") return { notice: "media_info", n: Math.min(Math.floor(state.position), MAX_NOTICE_COUNT), ns: [Math.floor(state.duration), Math.round(state.rate * 100), Math.round(state.volume * 100), state.muted + 2 * state.loop + 4 * state.paused, acted] };
      if (action === "frame") return Math.round(state.position * 100) <= MAX_NOTICE_COUNT ? { notice: "media_frame", n: Math.round(state.position * 100) } : { notice: "media_seek", n: Math.floor(state.position) };
      return { notice: state.fullscreen ? "media_fullscreen_on" : "media_fullscreen_off" };
    }
    function act(browser, { action, value, times }, options) {
      if (times !== void 0 && !COUNTED_VALUES.includes(value)) return Promise.resolve({ notice: "media_count_refused" });
      if (action === "seek" && value === "percent" && times === void 0) return Promise.resolve({ notice: "media_count_refused" });
      if (action === "skip") return Promise.resolve({ notice: value === "previous" ? "media_no_previous" : "media_no_next" });
      if (action === "quality") return Promise.resolve({ notice: "media_no_quality" });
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
      const sent = core2.send("notice.show", { tab_id, ...notice });
      if (!sent.ok) core2.log_once(`a media notice was not sent: ${sent.problem}`);
    }
    const MODE_OWNER = "media";
    const PENDING_SOURCE = "keymap:media";
    const MODE_ATTRIBUTE = "desertfox-module-media";
    const STATE_KEY = "desertfox_browser_module_state";
    const MEDIA_KEY_ACTIONS = ["play_pause", "speed", "volume", "seek", "pip", "fullscreen", "skip", "mute", "loop", "captions", "frame", "info", "leave", "quality", "which_key"];
    const MAX_MEDIA_KEY_ROWS = 64;
    const MAX_MEDIA_PASS_KEYS = 16;
    const MEDIA_APPLY_NOT_MINE = "The browser module has no media on this page";
    const MEDIA_REFUSAL_NOTICES = ["media_none", "media_no_video", "media_play_blocked", "media_pip_refused", "media_fullscreen_refused", "media_failed", "media_no_next", "media_no_previous", "media_count_refused", "media_no_captions", "media_no_quality"];
    const NOTICE_REFUSAL_PREFIX = "notice:";
    const MAX_KEY_TOKENS = 2;
    const MAX_SEQUENCE_KEYS = 8;
    const MAX_COUNT = 999999;
    const KEY_TOKEN = /^[^\s\p{Cc}\p{Cf}]{1,24}$/u;
    const is_token = (key) => typeof key === "string" && key.length <= 24 && KEY_TOKEN.test(key);
    const is_pass_path = (path) => typeof path === "string" && path.split(" ").length <= MAX_SEQUENCE_KEYS && path.split(" ").every(is_token);
    const proper_prefixes_of = (path) => path.split(" ").slice(0, -1).map((_, index, tokens) => tokens.slice(0, index + 1).join(" "));
    function table_of(value) {
      if (!is_record(value) || !Array.isArray(value.rows) || value.rows.length > MAX_MEDIA_KEY_ROWS || !Array.isArray(value.pass) || value.pass.length > MAX_MEDIA_PASS_KEYS || !value.pass.every(is_pass_path)) return void 0;
      const rows = /* @__PURE__ */ new Map();
      const prefixes = /* @__PURE__ */ new Set();
      for (const row of value.rows) {
        const keys = is_record(row) && Array.isArray(row.keys) ? row.keys : [];
        if (!is_record(row) || typeof row.action !== "string" || keys.length === 0 || keys.length > MAX_KEY_TOKENS || !keys.every(is_token)) return void 0;
        if (!MEDIA_KEY_ACTIONS.includes(row.action) || row.value !== void 0 && !MODULE_MEDIA_VALUES.includes(row.value)) continue;
        const joined = keys.join(" ");
        if (rows.has(joined) || prefixes.has(joined) || keys.length > 1 && rows.has(keys[0])) return void 0;
        if (keys.length > 1) prefixes.add(keys[0]);
        rows.set(joined, { action: row.action, value: row.value });
      }
      const pass = new Set(value.pass);
      const pass_prefixes = new Set([...pass].flatMap(proper_prefixes_of));
      const is_row_start = (first) => rows.has(first) || prefixes.has(first);
      if ([...pass].some((path) => pass_prefixes.has(path) || is_row_start(path.split(" ")[0]))) return void 0;
      return { rows, pass, prefixes: /* @__PURE__ */ new Set([...prefixes, ...pass_prefixes]), pass_prefixes };
    }
    let table;
    const modes = /* @__PURE__ */ new Map();
    function leave(win) {
      const record = modes.get(win);
      if (!record) return;
      modes.delete(win);
      core2.set_pending_keys?.(win, PENDING_SOURCE, void 0);
      core2.leave_mode?.(win, MODE_OWNER);
      for (const undo of record.undo.splice(0)) {
        try {
          undo();
        } catch (error) {
          core2.log_once(`a media mode listener was not removed: ${error}`);
        }
      }
      try {
        record.browser.removeAttribute(MODE_ATTRIBUTE);
        record.browser.messageManager.sendAsyncMessage(MESSAGE_PREFIX + "leave", { inner: record.inner });
      } catch (error) {
        core2.log_once(`the media mode did not end cleanly: ${error}`);
      }
    }
    const leave_all = () => {
      for (const win of [...modes.keys()]) leave(win);
    };
    function listen(record, target, type, listener) {
      target.addEventListener(type, listener);
      record.undo.push(() => target.removeEventListener(type, listener));
    }
    function report_pending({ win, typed }) {
      const shown = typed.held ?? typed.hold;
      core2.set_pending_keys?.(win, PENDING_SOURCE, shown && shown.path.split(" "), { held: typed.hold !== void 0 });
    }
    function drop_held(record) {
      const { typed } = record;
      if (typed.held || typed.hold) typed.count = 0;
      typed.held = void 0;
      typed.hold = void 0;
      report_pending(record);
    }
    const LOCATION_CHANGE_SAME_DOCUMENT = 1;
    function start_mode(win, browser, tab, inner) {
      leave(win);
      const record = { win, browser, tab, inner, typed: { count: 0, held: void 0, hold: void 0, spent_space: false }, undo: [] };
      modes.set(win, record);
      core2.enter_mode?.(win, MODE_OWNER, () => leave(win));
      const end = () => leave(win);
      listen(record, win, "unload", end);
      for (const type of ["deactivate", "focusin"]) listen(record, win, type, () => drop_held(record));
      listen(record, win.gBrowser.tabContainer, "TabSelect", () => {
        if (win.gBrowser.selectedTab !== record.tab) end();
      });
      const progress = {
        onLocationChange(changed, _progress, _request, _location, flags) {
          if (changed === browser && (flags & LOCATION_CHANGE_SAME_DOCUMENT) === 0) end();
        }
      };
      if (typeof win.gBrowser.addTabsProgressListener === "function") {
        win.gBrowser.addTabsProgressListener(progress);
        record.undo.push(() => win.gBrowser.removeTabsProgressListener(progress));
      }
      browser.setAttribute(MODE_ATTRIBUTE, String(inner));
    }
    function enter(win, browser, tab, pin) {
      if (!table) return Promise.resolve({ notice: "media_failed" });
      const inner = browser.innerWindowID;
      return ask_frame_script(browser, { action: "enter", gesture: false, reader_only: false, ...pin !== void 0 && { pin } }).then((result) => {
        if (!result) return { notice: "media_failed" };
        if (result.acted === 0) return { notice: "media_no_video" };
        if (!core2.may_act(win) || win.gBrowser?.selectedBrowser !== browser || browser.innerWindowID !== inner) return void 0;
        const held = modes.get(win);
        if (held?.browser !== browser || held.inner !== inner) start_mode(win, browser, tab, inner);
        return void 0;
      });
    }
    function outcome_of(win, tab, notice, replayed) {
      const refused = !!notice && MEDIA_REFUSAL_NOTICES.includes(notice.notice);
      if (notice && !(replayed && refused)) show_notice(win, tab, notice);
      return refused ? { ok: false, error: NOTICE_REFUSAL_PREFIX + notice.notice } : { ok: true };
    }
    function run_row(record, row, count, replayed = false) {
      if (row.value === "percent" && count === 0) return Promise.resolve({ ok: true });
      const args = { action: row.action, ...row.value !== void 0 && { value: row.value }, ...count > 0 && { times: count } };
      return act(record.browser, args, { gesture: !replayed, reader_only: false }).then(
        (notice) => outcome_of(record.win, record.tab, notice, replayed),
        (error) => {
          core2.log_once(`a media mode key failed: ${error}`);
          return { ok: false, error: NOTICE_REFUSAL_PREFIX + "media_failed" };
        }
      );
    }
    function walk_path(win, events) {
      const walk = typeof core2.key_walk === "function" && core2.key_walk(win, { hint_leaves: true, root_list: false, return_focus_to: core2.focused_element?.(win) });
      if (!walk) return true;
      try {
        for (const event of events) walk.feed(event);
      } finally {
        walk.end();
      }
      return true;
    }
    function claim_key({ window: win, browser, token, event }) {
      const record = modes.get(win);
      if (!record || record.browser !== browser) return false;
      if (browser.innerWindowID !== record.inner || !table || record.tab.closing) {
        leave(win);
        return false;
      }
      if (token === "<Escape>") {
        leave(win);
        const leave_keys = [...table.rows].find(([, row2]) => row2.action === "leave")?.[0];
        if (leave_keys !== void 0) core2.macro_report?.(win, browser, MODE_OWNER, leave_keys.split(" "), 0, event);
        return true;
      }
      const typed = record.typed;
      const held = typed.held;
      if (typed.spent_space && event.repeat && token === "<Space>") return report_pending(record), true;
      typed.spent_space = false;
      if (core2.normal_once_keys?.(win).includes(token)) {
        drop_held(record);
        return false;
      }
      const group = held ?? typed.hold;
      const path = group && `${group.path} ${token}`;
      const row_after_held = held && table.rows.get(path);
      if (group && table.pass.has(path)) {
        const events = [...group.events, event];
        typed.count = 0;
        typed.held = void 0;
        if (!typed.hold) drop_held(record);
        const done = walk_path(win, events);
        if (typed.hold && core2.keys_held_by?.(win) !== void 0) drop_held(record);
        else report_pending(record);
        return done;
      }
      if (group && table.prefixes.has(path)) {
        typed.held = { path, events: [...group.events, event] };
        report_pending(record);
        return true;
      }
      if (row_after_held === void 0) {
        const opens = held && !typed.hold && token === "<Space>" && table.pass_prefixes.has(held.path);
        const opened_hold = opens ? { path: held.path, events: held.events } : void 0;
        const had_group = group !== void 0;
        drop_held(record);
        if (had_group && token === "<Space>") {
          typed.spent_space = true;
          typed.hold = opened_hold;
          report_pending(record);
          return true;
        }
        if (/^[1-9]$/.test(token) || token === "0" && typed.count > 0) {
          typed.count = Math.min(MAX_COUNT, typed.count * 10 + Number(token));
          return true;
        }
        if (table.prefixes.has(token)) {
          typed.held = { path: token, events: [event] };
          report_pending(record);
          return true;
        }
      }
      const count = typed.count;
      typed.count = 0;
      typed.held = void 0;
      report_pending(record);
      const row = row_after_held ?? table.rows.get(token);
      if (row === void 0) return table.pass.has(token) ? false : "page";
      if (row.action === "leave") leave(win);
      else if (row.action === "which_key") return core2.show_root_list(win, PENDING_SOURCE) === true ? true : "page";
      else void run_row(record, row, count);
      core2.macro_report?.(win, browser, MODE_OWNER, row_after_held === void 0 ? [token] : path.split(" "), count, event);
      return true;
    }
    const ended_listener = (message) => {
      try {
        const { target, data } = message;
        for (const [win, record] of modes) if (record.browser === target && is_record(data) && data.inner === record.inner) leave(win);
      } catch (error) {
        core2.log_once(`a media mode end was dropped after an error: ${error}`);
      }
    };
    const ACTION_ARG = { type: "enum", values: MODULE_MEDIA_ACTIONS };
    const VALUE_ARG = { type: "enum", values: [void 0, ...MODULE_MEDIA_VALUES] };
    const TIMES_ARG = { type: "optional_int" };
    core2.define_command("media.act", {
      args: { action: ACTION_ARG, value: VALUE_ARG, times: TIMES_ARG },
      // A play or a picture-in-picture counts as user input only for the user's own key. A replay runs with `instant` and marks none.
      // `pin` comes only from a `;M` pick of chrome hints, which runs the command with the reference its frame script made. No key or request carries one.
      // The promise settles with the outcome once the act is done, so a macro replay's next step (a mode key after `aa`) finds the mode started, and a step that found no video stops the replay. A replay runs with `instant`.
      run({ window: win, browser, tab, args, pin, instant }) {
        if (!core2.may_act(win) || win.gBrowser?.selectedBrowser !== browser) return;
        const done = args.action === "enter" ? enter(win, browser, tab, pin) : act(browser, args, { gesture: instant !== true, reader_only: false });
        return done.then(
          (notice) => outcome_of(win, tab, notice, instant === true),
          (error) => {
            core2.log_once(`a media key failed: ${error}`);
            return { ok: false, error: NOTICE_REFUSAL_PREFIX + "media_failed" };
          }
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
    async function reader_has_video(browser) {
      const inner = browser.innerWindowID;
      const result = await ask_frame_script(browser, { action: "enter", gesture: false, reader_only: true });
      browser.messageManager.sendAsyncMessage(MESSAGE_PREFIX + "leave", { inner });
      return { ok: true, value: JSON.stringify({ notice: result && result.acted > 0 ? "media_mode_on" : result ? "media_no_video" : "media_failed" }) };
    }
    core2.register_kind("media.apply", async ({ tab_id, action, value, times, gesture }) => {
      const found = window_of(tab_id);
      if (!found) return refuse("The tab that asked is gone");
      const { win, tab } = found;
      if (!core2.may_act(win)) return refuse("The browser module may not act in this window");
      if (win.gBrowser.selectedTab !== tab) return refuse("The tab that asked is no longer selected");
      const browser = tab.linkedBrowser;
      const reader = String(browser.currentURI?.spec ?? "").startsWith("about:reader?");
      const restricted = !reader && core2.content_pages?.()?.labels(browser) === "restricted";
      if (!reader && !restricted) return refuse(MEDIA_APPLY_NOT_MINE);
      if (action === "enter") {
        if (reader) return reader_has_video(browser);
        const refused = await enter(win, browser, tab, void 0);
        if (refused) return { ok: true, value: JSON.stringify(refused) };
        return modes.get(win)?.browser === browser ? { ok: true, value: JSON.stringify({ notice: "media_mode_on" }) } : refuse("The tab that asked is no longer selected");
      }
      const notice = await act(browser, { action, value, times }, { gesture: gesture === 1, reader_only: reader });
      return { ok: true, value: JSON.stringify(notice) };
    });
    const runs_mode = typeof core2.claim_mode_keys === "function" && typeof core2.enter_mode === "function" && typeof core2.watch_session === "function";
    if (runs_mode) {
      core2.claim_mode_keys(claim_key, { remote: true });
      core2.on_window_key?.((win) => void (modes.has(win) && drop_held(modes.get(win))));
      core2.watch_session([STATE_KEY], (_key, state) => {
        table = table_of(state?.media_keys);
        if (state?.enabled !== true || !table) leave_all();
      });
      core2.on_hello?.(() => {
        table = void 0;
        leave_all();
      });
      core2.define_mode_replay?.(MODE_OWNER, {
        modes: [MODE_OWNER],
        run({ window: win, browser, rows, count }) {
          const record = modes.get(win);
          if (!record || record.browser !== browser || browser.innerWindowID !== record.inner || !table) return { ok: false, error: "Not in media mode" };
          const keys = rows.get(MODE_OWNER).join(" ");
          const row = table.rows.get(keys);
          if (!row || row.action === "which_key") return { ok: false, error: "The keys do not run here" };
          if (row.action === "leave") {
            leave(win);
            return { ok: true };
          }
          return run_row(record, row, count, true);
        }
      });
    }
    Services.mm.addMessageListener(MESSAGE_PREFIX + "done", reply_listener);
    Services.mm.addMessageListener(MESSAGE_PREFIX + "ended", ended_listener);
    core2.on_shut_down(() => {
      leave_all();
      Services.mm.removeMessageListener(MESSAGE_PREFIX + "ended", ended_listener);
      Services.mm.removeMessageListener(MESSAGE_PREFIX + "done", reply_listener);
      for (const asked of [...awaiting.values()]) asked.settle(void 0);
    });
    core2.add_frame_script_text(media_frame_default);
    if (runs_mode) core2.set_hello_flag("media", true);
  }
})();
