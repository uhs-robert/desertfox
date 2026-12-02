// DesertFox browser module, the media feature: the one-shot media keys (`ap`, `a>`, `al`, `ak`, `aP`, `aF` and the rest) and the media mode (`aa`, `;M`) on locked pages, on the top frame of the selected tab. See docs/design/browser_module.md, "Media on locked pages".
// tools/build_browser_module.ts bundles this file into browser_module/desertfox-media.js, with its frame script (sources/media_frame.js) as text. The frame script holds the extension's own scan, chooser and player code, so the media keys act here as they do on a web page.
// A key runs the native `media.act`. Reader View runs DesertFox's page code, which cannot reach the video, so the extension asks for the same act there through `media.apply`.
// While a macro records, each row the mode runs and its Escape go to the core's `macro_report`, and a replay runs a row of the mode through `define_mode_replay`.
// The media mode takes its keys through the core's mode key claim, from the state's `media_keys` table. The tab's <browser> carries the mode for the status bar, which shows MEDIA. Escape, a tab switch, a load, a closing window, a text field taking the focus and the last video leaving the page end it.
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
  const MODULE_MEDIA_ACTIONS = ["play_pause", "speed", "volume", "seek", "pip", "fullscreen", "skip", "enter", "mute", "loop", "captions", "frame", "info"];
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
  const CAPTIONS = ["none", "on", "off"];
  const MAX_NOTICE_COUNT = 1_000_000;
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
    // A live stream has no length, which the frame script says as null and the info line as 0. The cap is the notice's, as the length only goes there.
    const duration = state.duration ? capped(state.duration, MAX_NOTICE_COUNT) : 0;
    if (rate === undefined || volume === undefined || position === undefined || duration === undefined) return undefined;
    if (![state.muted, state.paused, state.pip, state.fullscreen, state.loop].every((flag) => typeof flag === "boolean") || !CAPTIONS.includes(state.captions)) return undefined;
    return { acted: value.acted, state: { rate, volume, muted: state.muted, position, duration, paused: state.paused, pip: state.pip, fullscreen: state.fullscreen, loop: state.loop, captions: state.captions } };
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
    if (!state || acted === 0) return { notice: action === "pip" || action === "fullscreen" || action === "frame" ? "media_no_video" : "media_none" };
    if (action === "play_pause") return { notice: state.paused ? "media_paused" : "media_playing", n: acted };
    if (action === "speed") return { notice: "media_speed", n: Math.round(state.rate * 100) };
    if (action === "volume") return { notice: state.muted ? "media_volume_muted" : "media_volume", n: Math.round(state.volume * 100) };
    if (action === "seek") return { notice: "media_seek", n: Math.floor(state.position) };
    if (action === "pip") return { notice: state.pip ? "media_pip_on" : "media_pip_off" };
    if (action === "mute") return { notice: state.muted ? "media_muted" : "media_unmuted" };
    if (action === "loop") return { notice: state.loop ? "media_loop_on" : "media_loop_off" };
    if (action === "captions") return { notice: state.captions === "none" ? "media_no_captions" : state.captions === "on" ? "media_captions_on" : "media_captions_off" };
    // The numbers of the info line, with the length 0 for a live stream, as MODULE_NOTICES.media_info reads them. The text is the extension's.
    if (action === "info") return { notice: "media_info", n: Math.min(Math.floor(state.position), MAX_NOTICE_COUNT), ns: [Math.floor(state.duration), Math.round(state.rate * 100), Math.round(state.volume * 100), state.muted + 2 * state.loop + 4 * state.paused, acted] };
    // The web page says the place in hundredths of a second. A place past what a count carries says the whole seconds instead.
    if (action === "frame") return Math.round(state.position * 100) <= MAX_NOTICE_COUNT ? { notice: "media_frame", n: Math.round(state.position * 100) } : { notice: "media_seek", n: Math.floor(state.position) };
    return { notice: state.fullscreen ? "media_fullscreen_on" : "media_fullscreen_off" };
  }

  // A skip needs a site player that offers one, and no page here has one, so it says so as a web page without one does.
  function act(browser, { action, value, times }, options) {
    if (times !== undefined && !COUNTED_VALUES.includes(value)) return Promise.resolve({ notice: "media_count_refused" });
    // A percent has nothing to go to without its count, and the web page refuses it as `missing <times>`.
    if (action === "seek" && value === "percent" && times === undefined) return Promise.resolve({ notice: "media_count_refused" });
    if (action === "skip") return Promise.resolve({ notice: value === "previous" ? "media_no_previous" : "media_no_next" });
    if (action === "quality") return Promise.resolve({ notice: "media_no_quality" });
    return ask_frame_script(browser, { action, value, times, gesture: options.gesture, reader_only: options.reader_only }).then((result) => notice_of(action, result));
  }

  // ---- The key.

  // As the extension shows at most one notice per tab in the gap, a held key sends no more.
  const last_notice_at = new WeakMap();
  // The notice is built by notice_of above: its id and numbers only. The core keeps the fields the kind takes.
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
    const sent = core.send("notice.show", { tab_id, ...notice });
    if (!sent.ok) core.log_once(`a media notice was not sent: ${sent.problem}`);
  }

  // ---- The media mode.

  const MODE_OWNER = "media";
  // The source the core lists in PENDING_SOURCES: its panels are the state's `which_key.keymap_modes.media`.
  const PENDING_SOURCE = "keymap:media";
  // The status bar reads the mode off the tab's <browser>, as it reads the commands feature's insert and ignore modes. The value is the document the mode started in, so a load shows nothing before the mode hears of it.
  const MODE_ATTRIBUTE = "desertfox-module-media";
  const STATE_KEY = "desertfox_browser_module_state";
  // Copies of MEDIA_KEY_ACTIONS, MEDIA_APPLY_NOT_MINE and the table limits of the protocol, which test/browser_module/media_mode.test.ts keeps equal.
  const MEDIA_KEY_ACTIONS = ["play_pause", "speed", "volume", "seek", "pip", "fullscreen", "skip", "mute", "loop", "captions", "frame", "info", "leave", "quality", "which_key"];
  const MAX_MEDIA_KEY_ROWS = 64;
  const MAX_MEDIA_PASS_KEYS = 16;
  const MEDIA_APPLY_NOT_MINE = "The browser module has no media on this page";
  // Copies of MEDIA_REFUSAL_NOTICES and the prefix of `notice_refusal` in the protocol, which test/browser_module/media_macro.test.ts keeps equal.
  const MEDIA_REFUSAL_NOTICES = ["media_none", "media_no_video", "media_play_blocked", "media_pip_refused", "media_fullscreen_refused", "media_failed", "media_no_next", "media_no_previous", "media_count_refused", "media_no_captions", "media_no_quality"];
  const NOTICE_REFUSAL_PREFIX = "notice:";
  const MAX_KEY_TOKENS = 2;
  const MAX_SEQUENCE_KEYS = 8;
  const MAX_COUNT = 999999;
  const KEY_TOKEN = /^[^\s\p{Cc}\p{Cf}]{1,24}$/u;
  // The length is checked apart because KEY_TOKEN counts code points and the protocol counts UTF-16 units.
  const is_token = (key) => typeof key === "string" && key.length <= 24 && KEY_TOKEN.test(key);
  const is_pass_path = (path) => typeof path === "string" && path.split(" ").length <= MAX_SEQUENCE_KEYS && path.split(" ").every(is_token);
  const proper_prefixes_of = (path) => path.split(" ").slice(0, -1).map((_, index, tokens) => tokens.slice(0, index + 1).join(" "));

  // media_keys_of in the protocol: the table came from the extension, so it is checked again here. A bad table is undefined, and then no mode starts. A row with an action or value this file does not know is skipped.
  function table_of(value) {
    if (!is_record(value) || !Array.isArray(value.rows) || value.rows.length > MAX_MEDIA_KEY_ROWS || !Array.isArray(value.pass) || value.pass.length > MAX_MEDIA_PASS_KEYS || !value.pass.every(is_pass_path)) return undefined;
    const rows = new Map();
    const prefixes = new Set();
    for (const row of value.rows) {
      const keys = is_record(row) && Array.isArray(row.keys) ? row.keys : [];
      if (!is_record(row) || typeof row.action !== "string" || keys.length === 0 || keys.length > MAX_KEY_TOKENS || !keys.every(is_token)) return undefined;
      if (!MEDIA_KEY_ACTIONS.includes(row.action) || (row.value !== undefined && !MODULE_MEDIA_VALUES.includes(row.value))) continue;
      const joined = keys.join(" ");
      // One row that begins another would hide it.
      if (rows.has(joined) || prefixes.has(joined) || (keys.length > 1 && rows.has(keys[0]))) return undefined;
      if (keys.length > 1) prefixes.add(keys[0]);
      rows.set(joined, { action: row.action, value: row.value });
    }
    const pass = new Set(value.pass);
    const pass_prefixes = new Set([...pass].flatMap(proper_prefixes_of));
    const is_row_start = (first) => rows.has(first) || prefixes.has(first);
    // One pass path that begins another would hide it, and a first key belongs to the rows or to the pass paths.
    if ([...pass].some((path) => pass_prefixes.has(path) || is_row_start(path.split(" ")[0]))) return undefined;
    // `prefixes` are the half-typed keys the claim holds.
    return { rows, pass, prefixes: new Set([...prefixes, ...pass_prefixes]), pass_prefixes };
  }

  let table;
  // Per window, the tab in the mode: { win, browser, tab, inner, typed, undo }. A count, the half-typed keys (`held`) and the group a Space keeps open (`hold`) sit on the record, so they end with the mode.
  const modes = new Map();

  // Every step runs, so the claim and the badge go even when one throws.
  function leave(win) {
    const record = modes.get(win);
    if (!record) return;
    modes.delete(win);
    core.set_pending_keys?.(win, PENDING_SOURCE, undefined);
    core.leave_mode?.(win, MODE_OWNER);
    for (const undo of record.undo.splice(0)) {
      try {
        undo();
      } catch (error) {
        core.log_once(`a media mode listener was not removed: ${error}`);
      }
    }
    try {
      record.browser.removeAttribute(MODE_ATTRIBUTE);
      record.browser.messageManager.sendAsyncMessage(MESSAGE_PREFIX + "leave", { inner: record.inner });
    } catch (error) {
      core.log_once(`the media mode did not end cleanly: ${error}`);
    }
  }

  const leave_all = () => {
    for (const win of [...modes.keys()]) leave(win);
  };

  function listen(record, target, type, listener) {
    target.addEventListener(type, listener);
    record.undo.push(() => target.removeEventListener(type, listener));
  }

  // The keys the which-key panel lists after: the half-typed keys of a path, else the group a Space holds, which the panel shows at once. An older core refuses the source and the keys then run with no panel.
  function report_pending({ win, typed }) {
    const shown = typed.held ?? typed.hold;
    core.set_pending_keys?.(win, PENDING_SOURCE, shown && shown.path.split(" "), { held: typed.hold !== undefined });
  }

  // Keys held and then broken, or a hold ended, take the count in front of them along, as on a web page.
  function drop_held(record) {
    const { typed } = record;
    if (typed.held || typed.hold) typed.count = 0;
    typed.held = undefined;
    typed.hold = undefined;
    report_pending(record);
  }

  // nsIWebProgressListener.LOCATION_CHANGE_SAME_DOCUMENT: a change within the document, such as a pushState.
  const LOCATION_CHANGE_SAME_DOCUMENT = 1;
  function start_mode(win, browser, tab, inner) {
    leave(win);
    const record = { win, browser, tab, inner, typed: { count: 0, held: undefined, hold: undefined, spent_space: false }, undo: [] };
    modes.set(win, record);
    // Another feature's mode of the window (caret or visual) ends here, and a later one ends this.
    core.enter_mode?.(win, MODE_OWNER, () => leave(win));
    const end = () => leave(win);
    listen(record, win, "unload", end);
    // The claim sees no key typed elsewhere, so half-typed keys would wait there and run a path when the user comes back.
    for (const type of ["deactivate", "focusin"]) listen(record, win, type, () => drop_held(record));
    // Firefox also fires TabSelect for the tab that stays selected (measured in the visual feature), so only a switch to another tab counts.
    listen(record, win.gBrowser.tabContainer, "TabSelect", () => {
      if (win.gBrowser.selectedTab !== record.tab) end();
    });
    // A load ends the mode. An address change the page makes itself keeps it, as on a web page.
    const progress = {
      onLocationChange(changed, _progress, _request, _location, flags) {
        if (changed === browser && (flags & LOCATION_CHANGE_SAME_DOCUMENT) === 0) end();
      },
    };
    if (typeof win.gBrowser.addTabsProgressListener === "function") {
      win.gBrowser.addTabsProgressListener(progress);
      record.undo.push(() => win.gBrowser.removeTabsProgressListener(progress));
    }
    browser.setAttribute(MODE_ATTRIBUTE, String(inner));
  }

  // `aa`, or a `;M` pick with the reference of the picked element (`pin`). The frame script says whether the page holds a video, or pins the element. A start on the tab already in the mode keeps the mode, and a pick moves the pin.
  function enter(win, browser, tab, pin) {
    if (!table) return Promise.resolve({ notice: "media_failed" });
    const inner = browser.innerWindowID;
    return ask_frame_script(browser, { action: "enter", gesture: false, reader_only: false, ...(pin !== undefined && { pin }) }).then((result) => {
      if (!result) return { notice: "media_failed" };
      if (result.acted === 0) return { notice: "media_no_video" };
      // The answer came after a tab switch, a load or the module turning off: no mode starts.
      if (!core.may_act(win) || win.gBrowser?.selectedBrowser !== browser || browser.innerWindowID !== inner) return undefined;
      const held = modes.get(win);
      if (held?.browser !== browser || held.inner !== inner) start_mode(win, browser, tab, inner);
      return undefined;
    });
  }

  // The key the row runs, with the count typed before it. `act` refuses a count on a key with no step word, and a percent with no count has nothing to go to.
  // What an act found, as a command's outcome: a notice that says the act did not happen is a refusal, so a macro replay stops at it as a web replay does. A replayed refusal shows as the replay's stop, not as a notice too.
  function outcome_of(win, tab, notice, replayed) {
    const refused = !!notice && MEDIA_REFUSAL_NOTICES.includes(notice.notice);
    if (notice && !(replayed && refused)) show_notice(win, tab, notice);
    return refused ? { ok: false, error: NOTICE_REFUSAL_PREFIX + notice.notice } : { ok: true };
  }

  // The promise settles with the outcome once the notice went out, so a macro replay's next step waits for it.
  function run_row(record, row, count, replayed = false) {
    if (row.value === "percent" && count === 0) return Promise.resolve({ ok: true });
    const args = { action: row.action, ...(row.value !== undefined && { value: row.value }), ...(count > 0 && { times: count }) };
    return act(record.browser, args, { gesture: !replayed, reader_only: false }).then(
      (notice) => outcome_of(record.win, record.tab, notice, replayed),
      (error) => {
        core.log_once(`a media mode key failed: ${error}`);
        return { ok: false, error: NOTICE_REFUSAL_PREFIX + "media_failed" };
      },
    );
  }

  // A pass path of several keys (`;m`, `;ym`): the claim held the keys before the last, so a normal walk gets all of them here and runs the leaf. The walk ends at once, as the one-shot's does after a leaf.
  function walk_path(win, events) {
    const walk = typeof core.key_walk === "function" && core.key_walk(win, { hint_leaves: true, root_list: false, return_focus_to: core.focused_element?.(win) });
    if (!walk) return true;
    try {
      for (const event of events) walk.feed(event);
    } finally {
      walk.end();
    }
    return true;
  }

  // A digit from 1 to 9, and a 0 after one, is a count. The claim holds a key while the keys typed can still become a row or a path of `pass`, and reports them to the core so the which-key panel of the group opens. A Space after the held keys of a pass group holds the group: its leaves run and the hold stays, a second Space or a key it does not bind ends it. A key that breaks them drops the held keys and counts on its own, as on a web page. A path of `pass` and the one-shot normal chord go to the normal walk, and every other key to the page. The commands of the paths take no count, so a count typed before one is dropped, as on a web page.
  function claim_key({ window: win, browser, token, event }) {
    const record = modes.get(win);
    if (!record || record.browser !== browser) return false;
    if (browser.innerWindowID !== record.inner || !table || record.tab.closing) {
      leave(win);
      return false;
    }
    // Escape leaves whatever the table binds to it, so it records as the table's first leave row, and as nothing when the table has none.
    if (token === "<Escape>") {
      leave(win);
      const leave_keys = [...table.rows].find(([, row]) => row.action === "leave")?.[0];
      if (leave_keys !== undefined) core.macro_report?.(win, browser, MODE_OWNER, leave_keys.split(" "), 0, event);
      return true;
    }
    const typed = record.typed;
    const held = typed.held;
    // The repeats of a Space spent after held keys are spent too, until another key or a new press.
    // The core ended the reported keys before the claim, so they are reported again.
    if (typed.spent_space && event.repeat && token === "<Space>") return report_pending(record), true;
    typed.spent_space = false;
    // The one-shot normal chord arms the commands feature's walk, as it does in the web page's mode.
    if (core.normal_once_keys?.(win).includes(token)) {
      drop_held(record);
      return false;
    }
    // The keys typed so far in a group: the half-typed keys, which a hold may sit under.
    const group = held ?? typed.hold;
    const path = group && `${group.path} ${token}`;
    const row_after_held = held && table.rows.get(path);
    if (group && table.pass.has(path)) {
      const events = [...group.events, event];
      // In a hold the leaf runs and the hold stays, with a sub-prefix back at the hold.
      typed.count = 0;
      typed.held = undefined;
      if (!typed.hold) drop_held(record);
      const done = walk_path(win, events);
      // A leaf that starts a session (hints) takes the window's keys, so the hold ends with it.
      if (typed.hold && core.keys_held_by?.(win) !== undefined) drop_held(record);
      else report_pending(record);
      return done;
    }
    if (group && table.prefixes.has(path)) {
      typed.held = { path, events: [...group.events, event] };
      report_pending(record);
      return true;
    }
    if (row_after_held === undefined) {
      const opens = held && !typed.hold && token === "<Space>" && table.pass_prefixes.has(held.path);
      const opened_hold = opens ? { path: held.path, events: held.events } : undefined;
      const had_group = group !== undefined;
      drop_held(record);
      // A Space after keys held, or in a hold, ends them and plays nothing: on a web page it opens the hold of the group, or ends the hold, and the mode's own Space must not play the video in its place.
      if (had_group && token === "<Space>") {
        typed.spent_space = true;
        typed.hold = opened_hold;
        report_pending(record);
        return true;
      }
      if (/^[1-9]$/.test(token) || (token === "0" && typed.count > 0)) {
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
    typed.held = undefined;
    report_pending(record);
    const row = row_after_held ?? table.rows.get(token);
    if (row === undefined) return table.pass.has(token) ? false : "page";
    if (row.action === "leave") leave(win);
    else if (row.action === "which_key") return core.show_root_list(win, "media") === true ? true : "page";
    else void run_row(record, row, count);
    core.macro_report?.(win, browser, MODE_OWNER, row_after_held === undefined ? [token] : path.split(" "), count, event);
    return true;
  }

  const ended_listener = (message) => {
    try {
      const { target, data } = message;
      for (const [win, record] of modes) if (record.browser === target && is_record(data) && data.inner === record.inner) leave(win);
    } catch (error) {
      core.log_once(`a media mode end was dropped after an error: ${error}`);
    }
  };

  const ACTION_ARG = { type: "enum", values: MODULE_MEDIA_ACTIONS };
  // The core leaves out an arg the leaf does not carry, and an enum that lists undefined takes that.
  const VALUE_ARG = { type: "enum", values: [undefined, ...MODULE_MEDIA_VALUES] };
  const TIMES_ARG = { type: "optional_int" };
  core.define_command("media.act", {
    args: { action: ACTION_ARG, value: VALUE_ARG, times: TIMES_ARG },
    // A play or a picture-in-picture counts as user input only for the user's own key. A replay runs with `instant` and marks none.
    // `pin` comes only from a `;M` pick of chrome hints, which runs the command with the reference its frame script made. No key or request carries one.
    // The promise settles with the outcome once the act is done, so a macro replay's next step (a mode key after `aa`) finds the mode started, and a step that found no video stops the replay. A replay runs with `instant`.
    run({ window: win, browser, tab, args, pin, instant }) {
      if (!core.may_act(win) || win.gBrowser?.selectedBrowser !== browser) return;
      const done = args.action === "enter" ? enter(win, browser, tab, pin) : act(browser, args, { gesture: instant !== true, reader_only: false });
      return done.then(
        (notice) => outcome_of(win, tab, notice, instant === true),
        (error) => {
          core.log_once(`a media key failed: ${error}`);
          return { ok: false, error: NOTICE_REFUSAL_PREFIX + "media_failed" };
        },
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

  // The page code runs the mode in Reader View, so the module only says whether the article holds a video. It reads no page data and starts no mode of its own. The frame script's `enter` starts a watch on the page, so the leave that follows the answer stops it.
  async function reader_has_video(browser) {
    const inner = browser.innerWindowID;
    const result = await ask_frame_script(browser, { action: "enter", gesture: false, reader_only: true });
    browser.messageManager.sendAsyncMessage(MESSAGE_PREFIX + "leave", { inner });
    return { ok: true, value: JSON.stringify({ notice: result && result.acted > 0 ? "media_mode_on" : result ? "media_no_video" : "media_failed" }) };
  }

  core.register_kind("media.apply", async ({ tab_id, action, value, times, gesture }) => {
    const found = window_of(tab_id);
    if (!found) return refuse("The tab that asked is gone");
    const { win, tab } = found;
    if (!core.may_act(win)) return refuse("The browser module may not act in this window");
    // A late request never acts on a page the user switched to.
    if (win.gBrowser.selectedTab !== tab) return refuse("The tab that asked is no longer selected");
    const browser = tab.linkedBrowser;
    const reader = String(browser.currentURI?.spec ?? "").startsWith("about:reader?");
    // The typed line `media` on a restricted host, where the keys are the module's own. Reader View runs DesertFox's page code, which takes the keys, so the mode would have none there.
    const restricted = !reader && core.content_pages?.()?.labels(browser) === "restricted";
    if (!reader && !restricted) return refuse(MEDIA_APPLY_NOT_MINE);
    if (action === "enter") {
      if (reader) return reader_has_video(browser);
      const refused = await enter(win, browser, tab, undefined);
      if (refused) return { ok: true, value: JSON.stringify(refused) };
      return modes.get(win)?.browser === browser ? { ok: true, value: JSON.stringify({ notice: "media_mode_on" }) } : refuse("The tab that asked is no longer selected");
    }
    const notice = await act(browser, { action, value, times }, { gesture: gesture === 1, reader_only: reader });
    return { ok: true, value: JSON.stringify(notice) };
  });

  // The mode runs on a page of a content process, so its claim is made with `remote`. A core without the hand-over runs no media mode, so it keeps the one-shot keys alone.
  const runs_mode = typeof core.claim_mode_keys === "function" && typeof core.enter_mode === "function" && typeof core.watch_session === "function";
  if (runs_mode) {
    core.claim_mode_keys(claim_key, { remote: true });
    // A window key that moves no focus never reaches the claim.
    core.on_window_key?.((win) => void (modes.has(win) && drop_held(modes.get(win))));
    core.watch_session([STATE_KEY], (_key, state) => {
      table = table_of(state?.media_keys);
      if (state?.enabled !== true || !table) leave_all();
    });
    core.on_hello?.(() => {
      table = undefined;
      leave_all();
    });
    // A macro replay runs a row of the mode only while the mode holds the tab, as a typed key does.
    core.define_mode_replay?.(MODE_OWNER, {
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
      },
    });
  }
  Services.mm.addMessageListener(MESSAGE_PREFIX + "done", reply_listener);
  Services.mm.addMessageListener(MESSAGE_PREFIX + "ended", ended_listener);
  core.on_shut_down(() => {
    leave_all();
    Services.mm.removeMessageListener(MESSAGE_PREFIX + "ended", ended_listener);
    Services.mm.removeMessageListener(MESSAGE_PREFIX + "done", reply_listener);
    for (const asked of [...awaiting.values()]) asked.settle(undefined);
  });
  core.add_frame_script_text(FRAME_SCRIPT);
  // Said last, so the extension sends the mode's leaves and table only to a module that runs them.
  if (runs_mode) {
    core.set_hello_flag("hint_media_mode", true);
    core.set_hello_flag("media_which_key", true);
    core.set_hello_flag("media_info", true);
  }
}
