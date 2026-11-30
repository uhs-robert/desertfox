// DesertFox browser module, the grab feature: the drag of `;gg` and the grab mode of `;Gg` on locked pages. See docs/design/browser_module.md, "Grab on locked pages".
// tools/build_browser_module.ts bundles this file into browser_module/desertfox-grab.js, with the web grab's synthetic input (src/content/grab/drag.ts) and its frame script (sources/grab_frame.js) as text.
// Chrome hints run the hint passes and hold the picked elements. This file drags: in chrome on a page of Firefox's own (`core.grab()`), and through its frame script on a page in a content process.
// The grab mode takes its keys through the core's mode key claim, from the state's `grab_keys` table, and a fixed table (h j k l move, [ and ] step, Enter drops) stands in when the extension sends none. Escape always cancels. The core hands the claim only trusted keys, so a drop is always a key the user typed. A text field taking the focus ends the mode, and a field that holds the focus at the pick starts none.

import FRAME_SCRIPT from "./grab_frame.js?frame_script";
import { drag } from "./grab_drag.js";
import { abort, nudge, press, release, scale_step } from "../../src/content/grab/drag.ts";
import { DEFAULT_GRAB_STEP_PX } from "../../src/shared/default_settings.ts";
import { GRAB_STEPS_PX } from "../../src/shared/grab_steps.ts";

const scope = globalThis;
const core = Services.desertfox_browser_module;
if (typeof core === "object" && core !== null) {
  if (typeof scope.gBrowser === "object" && scope.gBrowser !== null) {
    try {
      core.adopt(Components.stack.filename.split(" -> ").pop());
    } catch (error) {
      Components.utils.reportError(`DesertFox browser module: the grab feature failed to load: ${error}`);
    }
  } else if (typeof core.add_frame_script_text !== "function" || typeof core.share_grab !== "function") {
    core.log_once("the core cannot lend a grab or load a frame script text, so the grab feature stays off");
  } else {
    // A failed start must not reach the core's `adopt`, which would turn the whole module off. `;gg` then refuses as before.
    try {
      define(core);
    } catch (error) {
      core.log_once(`the grab feature is off for this session: ${error}`);
    }
  }
}

function define(core) {
  const MESSAGE_PREFIX = "desertfox-browser-module:grab-";
  const MODE_OWNER = "grab";
  // The status bar reads the mode off the tab's <browser>, as it reads the media mode. The value is the document the mode started in.
  const MODE_ATTRIBUTE = "desertfox-module-grab";
  const STATE_KEY = "desertfox_browser_module_state";
  // Copies of GRAB_KEY_OPS and MAX_GRAB_KEY_ROWS of the protocol, which test/browser_module/grab_mode.test.ts keeps equal. An import would bundle the whole protocol module.
  const GRAB_KEY_OPS = ["left", "down", "up", "right", "finer", "coarser", "drop", "cancel", "which_key"];
  const MAX_GRAB_KEY_ROWS = 32;
  const FIXED_KEYS = new Map([["h", "left"], ["j", "down"], ["k", "up"], ["l", "right"], ["[", "finer"], ["]", "coarser"], ["<Enter>", "drop"], ["<C-[>", "cancel"]]);
  const DIRECTIONS = ["left", "down", "up", "right"];
  const FIELD_FOCUSED = "A text field has the focus";
  const KEY_TOKEN = /^[^\s\p{Cc}\p{Cf}]{1,24}$/u;
  const REFUSED = "The page refused the drag";
  const PAGE_CHANGED = "The page changed";
  const is_record = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
  const { ExtensionParent } = ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs");

  let start_step = DEFAULT_GRAB_STEP_PX;
  let key_ops = FIXED_KEYS;

  // grab_keys_of in the protocol: the table came from the extension, so it is checked again here. A bad table keeps the fixed one. A row with an op this file does not know is skipped.
  function key_ops_of(value) {
    if (!Array.isArray(value) || value.length > MAX_GRAB_KEY_ROWS) return FIXED_KEYS;
    const table = new Map();
    for (const row of value) {
      if (!is_record(row) || typeof row.key !== "string" || !KEY_TOKEN.test(row.key) || row.key === "<Escape>" || typeof row.op !== "string" || table.has(row.key)) return FIXED_KEYS;
      if (GRAB_KEY_OPS.includes(row.op)) table.set(row.key, row.op);
    }
    return table;
  }
  // Per window, the tab in the grab mode: { win, browser, tab, inner, held?, doc?, undo }. `held` is the drag on a page of this process. A page in a content process has none here: its frame script holds the drag.
  const modes = new Map();
  // A drop sent to a frame script, until it answers whether the source was still there: the tab to tell, per <browser>.
  const drops = new WeakMap();

  function tell(win, tab, notice, n) {
    let tab_id;
    try {
      if (win.gBrowser.selectedTab !== tab) return;
      tab_id = ExtensionParent.apiManager.global.tabTracker.getId(tab);
    } catch (_) {
      return;
    }
    if (!core.may_act(win)) return;
    const sent = core.send("notice.show", { tab_id, notice, ...(n !== undefined && { n }) });
    if (!sent.ok) core.log_once(`a grab notice was not sent: ${sent.problem}`);
  }

  const op = (record, fields) => record.browser.messageManager.sendAsyncMessage(MESSAGE_PREFIX + "op", { inner: record.inner, ...fields });

  // Still the element the hint labelled, on the page the mode started on, which is still the selected tab's.
  const holds_here = (record) => record.win.gBrowser?.selectedBrowser === record.browser && record.browser.innerWindowID === record.inner && record.held.source.isConnected && record.held.source.ownerDocument === record.doc;

  // Every way out comes here, so the claim, the badge and the listeners go whatever ended the mode. Only `drop` releases the drag where it is. Every other end puts it back, as the web's Escape does.
  function leave(win, how = "cancel") {
    const record = modes.get(win);
    if (!record) return;
    modes.delete(win);
    core.leave_mode?.(win, MODE_OWNER);
    for (const undo of record.undo.splice(0)) {
      try {
        undo();
      } catch (error) {
        core.log_once(`a grab mode listener was not removed: ${error}`);
      }
    }
    try {
      record.browser.removeAttribute(MODE_ATTRIBUTE);
      if (record.held) end_local(record, how);
      else if (how !== "ended") {
        if (how === "drop") drops.set(record.browser, { win, tab: record.tab, inner: record.inner });
        op(record, { op: how === "drop" ? "drop" : "cancel" });
      }
    } catch (error) {
      core.log_once(`the grab mode did not end cleanly: ${error}`);
    }
  }

  // The drop checks the source again at the user's Enter. A source gone from the page is put back, with no notice, as a gone target of `;gg` is.
  function end_local(record, how) {
    if (how === "drop" && holds_here(record)) {
      release(record.held);
      return tell(record.win, record.tab, "grab_dropped");
    }
    if (how === "drop") core.log_once("a grab was put back: the page changed");
    abort(record.held);
  }

  const leave_all = () => {
    for (const win of [...modes.keys()]) leave(win);
  };

  function listen(record, target, type, listener) {
    target.addEventListener(type, listener);
    record.undo.push(() => target.removeEventListener(type, listener));
  }

  // nsIWebProgressListener.LOCATION_CHANGE_SAME_DOCUMENT: a change within the document, such as a pushState.
  const LOCATION_CHANGE_SAME_DOCUMENT = 1;
  function start_mode(win, browser, fields) {
    leave(win);
    const record = { win, browser, tab: win.gBrowser.selectedTab, inner: browser.innerWindowID, undo: [], ...fields };
    modes.set(win, record);
    // Another feature's mode of the window (caret, visual, media) ends here, and a later one ends this.
    core.enter_mode?.(win, MODE_OWNER, () => leave(win));
    const end = () => leave(win);
    listen(record, win, "unload", end);
    // Firefox also fires TabSelect for the tab that stays selected, so only a switch to another tab counts.
    listen(record, win.gBrowser.tabContainer, "TabSelect", () => {
      if (win.gBrowser.selectedTab !== record.tab) end();
    });
    const progress = {
      onLocationChange(changed, _progress, _request, _location, flags) {
        if (changed === browser && (flags & LOCATION_CHANGE_SAME_DOCUMENT) === 0) end();
      },
    };
    if (typeof win.gBrowser.addTabsProgressListener === "function") {
      win.gBrowser.addTabsProgressListener(progress);
      record.undo.push(() => win.gBrowser.removeTabsProgressListener(progress));
    }
    // A page in a content process has no document here: its frame script ends the drag when a field takes the focus there. A field in a shadow root reaches the listener as its host, so the deep target is tested.
    if (record.doc)
      listen(record, record.doc, "focusin", (event) => {
        if (core.is_field?.(event.composedTarget ?? event.target) === true) end();
      });
    browser.setAttribute(MODE_ATTRIBUTE, String(record.inner));
    tell(win, record.tab, "grab_keys");
    return record;
  }

  const may_hold = (win, browser) => core.may_act(win) && win.gBrowser?.selectedBrowser === browser;
  // The core gives a mode no key while a field holds the focus, so the field would type the mode's keys and Enter would submit its form. The window's input state covers a field in a content process.
  const field_focused = (win) => core.is_field?.(core.focused_element?.(win)) === true || core.ime_in_field?.(win) === true;

  // The pick of `;Gg` on a page of Firefox's own. Chrome hints checked that `element` is the one labelled, on the selected tab's page.
  function hold(win, browser, element) {
    if (!may_hold(win, browser)) return { ok: false, error: PAGE_CHANGED };
    if (field_focused(win)) return { ok: false, error: FIELD_FOCUSED };
    const held = press(element, start_step);
    if (!held) return { ok: false, error: REFUSED };
    start_mode(win, browser, { held, doc: element.ownerDocument });
    return { ok: true };
  }

  // The pick of `;Gg` on a page in a content process, after its frame script pressed the source. A pick answered after a tab switch or a load starts no mode and lets the source go.
  function hold_remote(win, browser, inner) {
    if (!may_hold(win, browser) || browser.innerWindowID !== inner) {
      browser.messageManager.sendAsyncMessage(MESSAGE_PREFIX + "op", { inner, op: "cancel" });
      return { ok: false, error: PAGE_CHANGED };
    }
    if (field_focused(win)) {
      browser.messageManager.sendAsyncMessage(MESSAGE_PREFIX + "op", { inner, op: "cancel" });
      return { ok: false, error: FIELD_FOCUSED };
    }
    op(start_mode(win, browser, {}), { op: "start", step: start_step });
    return { ok: true };
  }

  const show_step = (record, px) => (px === undefined ? tell(record.win, record.tab, "grab_step_range") : tell(record.win, record.tab, "grab_step", px));

  function move(win, record, direction) {
    if (!record.held) return op(record, { op: "move", direction });
    if (!holds_here(record)) return leave(win);
    nudge(record.held, direction);
  }

  function step(win, record, finer) {
    if (!record.held) return op(record, { op: finer ? "finer" : "coarser" });
    if (!holds_here(record)) return leave(win);
    show_step(record, scale_step(record.held, finer ? 0.5 : 2));
  }

  // A key that is not the mode's goes to the page, as in the web's grab mode.
  function claim_key({ window: win, browser, token }) {
    const record = modes.get(win);
    if (!record || record.browser !== browser) return false;
    if (browser.innerWindowID !== record.inner || record.tab.closing) {
      leave(win);
      return false;
    }
    const key_op = token === "<Escape>" ? "cancel" : key_ops.get(token);
    if (key_op === "cancel") leave(win);
    else if (key_op === "drop") leave(win, "drop");
    else if (DIRECTIONS.includes(key_op)) move(win, record, key_op);
    else if (key_op === "finer" || key_op === "coarser") step(win, record, key_op === "finer");
    else if (key_op === "which_key") return core.show_root_list?.(win, "keymap:grab") === true ? true : "page";
    else return "page";
    return true;
  }

  // The frame script's answers are foreign input: they count only from the browser and document of the mode, in the fixed shape below.
  const stepped_listener = ({ target, data }) => {
    for (const record of modes.values()) {
      if (record.held || record.browser !== target || !is_record(data) || data.inner !== record.inner) continue;
      if (data.step === null) show_step(record, undefined);
      else if (GRAB_STEPS_PX.includes(data.step)) show_step(record, data.step);
    }
  };
  // The frame script ended the drag itself (the page went away, or the source left it), or answered a drop.
  const ended_listener = ({ target, data }) => {
    if (!is_record(data)) return;
    const dropping = drops.get(target);
    if (dropping && dropping.inner === data.inner) {
      drops.delete(target);
      if (data.dropped === true) tell(dropping.win, dropping.tab, "grab_dropped");
    }
    for (const [win, record] of modes) if (!record.held && record.browser === target && data.inner === record.inner) leave(win, "ended");
  };

  core.share_grab({ drag, hold, hold_remote });
  core.add_frame_script_text(FRAME_SCRIPT);
  core.set_hello_flag("hint_grab", true);
  // A core without the claim list and the hand-over runs no grab mode, so it keeps `;gg` alone.
  if (typeof core.claim_mode_keys !== "function" || typeof core.enter_mode !== "function" || typeof core.watch_session !== "function") return;
  core.claim_mode_keys(claim_key, { remote: true });
  core.watch_session([STATE_KEY], (_key, state) => {
    start_step = GRAB_STEPS_PX.includes(state?.grab_step_px) ? state.grab_step_px : DEFAULT_GRAB_STEP_PX;
    key_ops = key_ops_of(state?.grab_keys);
    if (state?.enabled !== true) leave_all();
  });
  core.on_hello?.(leave_all);
  Services.mm.addMessageListener(MESSAGE_PREFIX + "stepped", stepped_listener);
  Services.mm.addMessageListener(MESSAGE_PREFIX + "ended", ended_listener);
  core.on_shut_down(() => {
    leave_all();
    Services.mm.removeMessageListener(MESSAGE_PREFIX + "stepped", stepped_listener);
    Services.mm.removeMessageListener(MESSAGE_PREFIX + "ended", ended_listener);
  });
  core.set_hello_flag("hint_grab_move", true);
}
