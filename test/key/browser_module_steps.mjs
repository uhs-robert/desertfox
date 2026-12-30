// Shared steps of the browser module pieces (p54_*). The module runs in chrome, and most of its pages run no content script, so these steps read Firefox from chrome code.
// Every run's Firefox is the private copy with the module in chrome.d (firefox_copy.mjs). The pieces turn the module on for their own cases and leave it off.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { evaluate_in_browsing_context, evaluate_in_chrome } from "./rdp.mjs";

export const MODULE_PREF = "desertfox.browser_module.enabled";
const STATE_KEY = "desertfox_browser_module_state";
const STATUS_KEY = "desertfox_browser_module_status";
const W = `Services.wm.getMostRecentWindow("navigator:browser")`;
// A key the module must not take shows no effect, so the check sits out this long. A taken key switches the tab in about 10 ms.
export const NO_EFFECT_MS = 500;
// The states in which a tab switch can find the tab it goes to. Firefox focuses the page of a tab that is still rendered before it fires TabSelect, and the page of a slow tab long after the key.
export const TARGET_STATES = ["slow", "still rendered"];

// Reads a state for an error message. It never throws and never waits past `ms`: the error it joins can come from a Firefox or a page that is gone.
export async function read_state(read, ms = 3000) {
  let timer;
  try {
    return await Promise.race([Promise.resolve().then(read), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`no answer after ${ms} ms`)), ms); })]);
  } catch (error) {
    return { unreadable: String(error?.message ?? error) };
  } finally {
    clearTimeout(timer);
  }
}

export function module_steps({ rdp, poll_until, run_line, press_keys, sleep, on_teardown, open_page, expect }) {
  const chrome = async (code) => {
    const value = await evaluate_in_chrome(rdp, code);
    if (value && typeof value === "object" && "error" in value && Object.keys(value).length === 1) throw new Error(`chrome code failed: ${value.error}`);
    return value;
  };
  // The state with its which-key table is longer than the debugger sends whole, so the value comes back as JSON text in slices.
  const SESSION_SLICE_CHARS = 4000;
  let session_reads = 0;
  const session_value = async (key) => {
    const slot = `desertfox_key_test_session_text_${session_reads++}`;
    const length = await chrome(`(async () => {
      const { ExtensionParent } = ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs");
      const { extensionStorageSession } = ChromeUtils.importESModule("resource://gre/modules/ExtensionStorage.sys.mjs");
      const holder = extensionStorageSession.get(ExtensionParent.GlobalManager.getExtension("desertfox@uhs-robert"), [${JSON.stringify(key)}])[${JSON.stringify(key)}];
      Services[${JSON.stringify(slot)}] = JSON.stringify((holder?.deserialize ? holder.deserialize(globalThis, true) : holder) ?? null);
      return Services[${JSON.stringify(slot)}].length;
    })()`);
    let text = "";
    while (text.length < length) text += await chrome(`(async () => Services[${JSON.stringify(slot)}].slice(${text.length}, ${text.length + SESSION_SLICE_CHARS}))()`);
    await chrome(`(async () => { delete Services[${JSON.stringify(slot)}]; })()`);
    return JSON.parse(text);
  };
  const set_session_value = (key, value) =>
    chrome(`(async () => {
      const { ExtensionParent } = ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs");
      const { ExtensionStorage, extensionStorageSession } = ChromeUtils.importESModule("resource://gre/modules/ExtensionStorage.sys.mjs");
      const extension = ExtensionParent.GlobalManager.getExtension("desertfox@uhs-robert");
      const value = ${JSON.stringify(value)};
      if (value === null) extensionStorageSession.remove(extension, [${JSON.stringify(key)}]);
      else extensionStorageSession.set(extension, { [${JSON.stringify(key)}]: ExtensionStorage.serialize("k", "k", value) });
    })()`);
  const module_status = () => chrome(`(async () => { const core = Services.desertfox_browser_module; return typeof core === "object" ? core.status() : core ?? null; })()`);
  const set_pref = (on) => chrome(on === undefined ? `Services.prefs.clearUserPref("${MODULE_PREF}")` : `Services.prefs.setBoolPref("${MODULE_PREF}", ${on})`);

  // The pref, the setting, then the state with J in it and a matched hello. Undone at the piece's end: the pref here, the setting by the harness's `:unset all`.
  async function turn_on_module() {
    on_teardown(() => set_pref(undefined));
    await set_pref(true);
    await run_line(":set browser_module true");
    await poll_until("the module state with J and a matched hello", async () => {
      const [state, status] = [await session_value(STATE_KEY), await session_value(STATUS_KEY)];
      return state?.keys?.some((row) => row.key === "J") && status?.result === "matched";
    }, { timeout_ms: 8000 });
  }

  // Opens `url` in a new selected tab of the most recent window from chrome, as a user would from the address bar, and waits until it has loaded.
  async function open_tab(url, { loaded = (spec) => spec !== "about:blank", wait_load = true } = {}) {
    await chrome(`(async () => { const w = ${W}; w.gBrowser.selectedTab = w.gBrowser.addTrustedTab(${JSON.stringify(url)}); })()`);
    if (wait_load) await wait_loaded(loaded);
  }
  async function wait_loaded(loaded = (spec) => spec !== "about:blank") {
    await poll_until("the tab to load", async () => {
      const { spec, loading } = await chrome(`(async () => { const b = ${W}.gBrowser.selectedBrowser; return { spec: b.currentURI.spec, loading: b.webProgress.isLoadingDocument }; })()`);
      return !loading && loaded(spec);
    }, { timeout_ms: 10000 });
  }
  const selected_spec = () => chrome(`(async () => ${W}.gBrowser.selectedBrowser.currentURI.spec)()`);
  // The document of the selected tab: `code` is a function source taking its window, run in the process that holds it.
  async function in_selected_page(code) {
    const where = await chrome(`(async () => { const b = ${W}.gBrowser.selectedBrowser; return { remote: b.isRemoteBrowser, context_id: b.browsingContext.id, pid: b.browsingContext.currentWindowGlobal?.domProcess?.osPid ?? null }; })()`);
    if (!where.remote) return chrome(`(async () => (${code})(${W}.gBrowser.selectedBrowser.browsingContext.window))()`);
    return evaluate_in_browsing_context(rdp, { context_id: where.context_id, pid: where.pid }, code);
  }
  // The keys go to the page, with no field focused: the browser element takes the focus, then the page drops its own focus.
  async function focus_page() {
    await chrome(`(async () => { const w = ${W}; w.focus(); w.gBrowser.selectedBrowser.focus(); })()`);
    await in_selected_page(`(win) => { win.document.activeElement?.blur?.(); win.focus(); return true; }`);
    await poll_until("the focus to leave every field", () => chrome(`(async () => ${W}.windowUtils.IMEStatus === Components.interfaces.nsIDOMWindowUtils.IME_STATUS_DISABLED)()`));
    // The frame script's report of the blur lands within a frame or two.
    await sleep(100);
  }
  // Every scroll offset of the shown document added up, so a move of the page or of any box in it shows.
  const page_scroll = () => in_selected_page(`(win) => { const doc = win.document; let sum = win.scrollX + win.scrollY; for (const node of doc.querySelectorAll("*")) sum += node.scrollTop + node.scrollLeft; return sum; }`);

  // Counts the tab switches in every browser window from now on.
  async function watch_switches() {
    await chrome(`(async () => {
      Services.desertfox_key_test_unwatch?.();
      let count = 0;
      const on_select = () => count++;
      const windows = [...Services.wm.getEnumerator("navigator:browser")];
      for (const w of windows) w.gBrowser.tabContainer.addEventListener("TabSelect", on_select);
      Services.desertfox_key_test_switches = () => count;
      Services.desertfox_key_test_unwatch = () => { for (const w of windows) if (!w.closed) w.gBrowser.tabContainer.removeEventListener("TabSelect", on_select); };
    })()`);
  }
  const switch_count = () => chrome(`(async () => Services.desertfox_key_test_switches())()`);
  on_teardown(() => chrome(`(async () => { Services.desertfox_key_test_unwatch?.(); delete Services.desertfox_key_test_unwatch; delete Services.desertfox_key_test_switches; })()`));

  // Presses the keys and expects exactly `expected` tab switches.
  async function press_and_count(keys, expected, what) {
    await watch_switches();
    await press_keys(...keys);
    if (expected > 0) await poll_until(`${what}: ${expected} tab switch`, async () => (await switch_count()) >= expected, { timeout_ms: 3000 });
    await sleep(expected > 0 ? 300 : NO_EFFECT_MS);
    const seen = await switch_count();
    expect(seen === expected, `${what}: expected ${expected} tab switch, saw ${seen}`);
  }
  const switches_one = (what, keys = ["J"]) => press_and_count(keys, 1, what);
  const switches_none = (what, keys = ["J"]) => press_and_count(keys, 0, what);

  async function scrolls(key, what, { down = true } = {}) {
    const before = await page_scroll();
    await press_keys(key);
    await poll_until(`${what}: ${key} to scroll`, async () => (down ? (await page_scroll()) > before : (await page_scroll()) < before), { timeout_ms: 3000 });
  }

  const close_selected_tab = () => chrome(`(async () => { const w = ${W}; if (w.gBrowser.tabs.length > 1) w.gBrowser.removeTab(w.gBrowser.selectedTab); })()`);
  // The tab switch keys need a tab to switch to, so every case starts from a DesertFox test page.
  const home = (id) => open_page("page", id, { new_tab: false });

  // A closing window (private or picture-in-picture) leaves the main window without the focus, and the command line and the keys need the window and its page focused. Waits until no private or picture-in-picture window is left and Firefox reports both focused. The error carries the focus state, because the race itself has not been seen to fail twice alike.
  async function wait_main_window_focus() {
    const focus_snapshot = () =>
      chrome(`(async () => {
        const { PrivateBrowsingUtils } = ChromeUtils.importESModule("resource://gre/modules/PrivateBrowsingUtils.sys.mjs");
        const windows = [...Services.wm.getEnumerator(null)].map((w) => ({ type: w.document?.documentElement?.getAttribute("windowtype"), title: w.document.title, private: PrivateBrowsingUtils.isWindowPrivate(w), closed: w.closed, active: w === Services.focus.activeWindow }));
        const element = Services.focus.focusedElement;
        return JSON.stringify({ active_window: Services.focus.activeWindow?.document.title ?? null, focused_element: element ? element.localName + "#" + element.id : null, windows });
      })()`);
    try {
      await poll_until("the private and picture-in-picture windows gone and the main window and its page focused", () =>
        chrome(`(async () => {
          const { PrivateBrowsingUtils } = ChromeUtils.importESModule("resource://gre/modules/PrivateBrowsingUtils.sys.mjs");
          const others = [...Services.wm.getEnumerator(null)].filter((w) => !w.closed && (w.document?.documentElement?.getAttribute("windowtype") === "Toolkit:PictureInPicture" || (w.document?.documentElement?.getAttribute("windowtype") === "navigator:browser" && PrivateBrowsingUtils.isWindowPrivate(w))));
          if (others.length > 0) return false;
          const w = ${W};
          w.focus();
          const page = w.gBrowser.selectedBrowser;
          page.focus();
          return Services.focus.activeWindow === w && (Services.focus.focusedElement === page || Services.focus.focusedWindow === page.contentWindow);
        })()`), { timeout_ms: 8000 });
    } catch (error) {
      throw new Error(`${error.message}, focus state ${await focus_snapshot()}`);
    }
  }

  // The text in the status bar's message slot, or null while the bar is down.
  const bar_message = () => chrome(`(async () => { const bar = ${W}.document.getElementById("desertfox-statusbar"); return bar?.hasAttribute("data-on") ? bar.querySelector(".dfx-message")?.textContent ?? null : null; })()`);

  // Closes every private window without waiting for them to go. With focus_main, the main window takes the focus back, so later cases type into it.
  const close_private_windows = ({ focus_main = false } = {}) =>
    chrome(`(async () => {
      const { PrivateBrowsingUtils } = ChromeUtils.importESModule("resource://gre/modules/PrivateBrowsingUtils.sys.mjs");
      for (const w of [...Services.wm.getEnumerator("navigator:browser")]) if (PrivateBrowsingUtils.isWindowPrivate(w)) w.close();
      if (${focus_main}) [...Services.wm.getEnumerator("navigator:browser")].find((w) => !PrivateBrowsingUtils.isWindowPrivate(w))?.focus();
    })()`);
  // Turns vertical tabs off, hides the launcher and leaves a page focused. Leaving the vertical strip drops the focus it held into the chrome, where no page has it, so the page takes the focus last, once the strip is horizontal. A teardown or case that does other cleanup runs it before this.
  const turn_vertical_tabs_off = async () => {
    await chrome(`(async () => Services.prefs.clearUserPref("sidebar.verticalTabs"))()`);
    await poll_until("the strip to turn horizontal", () => chrome(`(async () => ${W}.gBrowser.tabContainer.verticalMode === false)()`));
    // Firefox leaves the launcher on screen when the strip turns horizontal. `ee` then focuses its buttons and opens no panel, so a later piece that expects a hidden sidebar fails.
    // `launcherVisible` has no setter, so this sets the private field behind it.
    const launcher_field_found = await chrome(`(async () => { const state = ${W}.SidebarController._state; if (!state || !("userLauncherVisible" in state)) return false; state.userLauncherVisible = false; return true; })()`);
    expect(launcher_field_found === true, "Firefox internal broken: SidebarController._state.userLauncherVisible is gone, so the launcher cannot be hidden");
    await poll_until("the launcher to hide", () => chrome(`(async () => ${W}.SidebarController.launcherVisible === false)()`));
    await chrome(`(async () => { const w = ${W}; w.gBrowser.selectedTab = w.gBrowser.tabs[0]; w.focus(); w.gBrowser.selectedBrowser.focus(); })()`);
  };
  // Holds a letter key down in the window `window_id`, or the newest browser window. The harness keyboard has no auto-repeat, so a text input processor sends trusted key events, the first one fresh and the rest repeats, 30 ms apart.
  const hold_key = (key, { window_id, times = 30 } = {}) =>
    chrome(`(async () => {
      const { setTimeout } = ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs");
      const { ExtensionParent } = ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs");
      const win = ${window_id === undefined ? W : `ExtensionParent.apiManager.global.windowTracker.getWindow(${window_id}, null)`};
      const processor = Components.classes["@mozilla.org/text-input-processor;1"].createInstance(Components.interfaces.nsITextInputProcessor);
      processor.beginInputTransaction(win, () => undefined);
      const event = (repeat) => new win.KeyboardEvent("", { key: ${JSON.stringify(key)}, code: ${JSON.stringify(`Key${key.toUpperCase()}`)}, keyCode: ${key.toUpperCase().charCodeAt(0)}, repeat });
      for (let at = 0; at < ${times} && !win.closed; at++) {
        processor.keydown(event(at > 0));
        await new Promise((done) => setTimeout(done, 30));
      }
      if (!win.closed) processor.keyup(event(false));
      return true;
    })()`);
  // Where the focus is: the active window, the focused element and the selected tab. Also the text of each notice window, which holds the focus while it shows.
  const focus_state = () =>
    chrome(`(async () => {
      const w = ${W};
      const b = w.gBrowser?.selectedBrowser;
      return { active_window: String(Services.focus.activeWindow?.location?.href ?? null), focused_window: String(Services.focus.focusedWindow?.location?.href ?? null), focused_element: Services.focus.focusedElement?.localName ?? null, ime: w.windowUtils.IMEStatus, selected: b?.currentURI?.spec ?? null, tabs: w.gBrowser?.tabs?.length ?? null, notices: [...Services.wm.getEnumerator("alert:alert")].map((notice) => notice.document.getElementById("alertTextLabel")?.textContent ?? null) };
    })()`);
  // The selected tab's page where a line did not open: its mode labels (none in normal mode), where its focus is and the frames in it. A line whose page never loaded shows here as a holder with a frame at another address.
  async function line_page_state() {
    const frames = await read_state(() => chrome(`(async () => ${W}.gBrowser.selectedBrowser.browsingContext.children.map((child) => child.currentWindowGlobal?.documentURI?.spec ?? null))()`));
    const page = await read_state(() => in_selected_page(`(win) => { const doc = win.document; return { ready: doc.readyState, has_focus: doc.hasFocus(), active: doc.activeElement?.localName ?? null, modes: [...doc.querySelectorAll("[data-desertfox-mode]")].map((badge) => badge.getAttribute("data-desertfox-mode")), holders: [...doc.querySelectorAll("[data-desertfox-layer]")].map((holder) => holder.getAttribute("data-desertfox-layer")) }; }`));
    return { page, frames };
  }
  // For an error where the command line did not open: the panel as `read_panel` reads it, the focus, the page, the last keydowns that reached a browser window (null without `trace_keys`), the module's last asks and its errors.
  async function cmdline_failure_state(read_panel) {
    const asked = await read_state(async () => ((await session_value("desertfox_browser_module_from_module")) ?? []).filter((message) => /devtools_cmdline|cmdline_panel/.test(message.kind ?? "") || "reply_to" in message).slice(-4));
    return `(panel ${JSON.stringify(await read_state(read_panel))}, focus ${JSON.stringify(await read_state(focus_state))}, page ${JSON.stringify(await line_page_state())}, keydowns ${JSON.stringify(await last_keydowns())}, messages ${JSON.stringify(asked)}, module ${JSON.stringify(await read_state(async () => (await module_status())?.errors))})`;
  }

  // Records the keydowns and tab selections of every browser window from now on, for an error message. The listener only reads, in the capture phase as the module's own does.
  // The module's last frame script report and its inner window id are private to it, so they are not here.
  async function trace_keys() {
    // Registered first: the teardown must find the listeners even when the attach below throws part way.
    on_teardown(() => chrome(`(async () => Services.desertfox_key_test_untrace?.())()`));
    await chrome(`(async () => {
      Services.desertfox_key_test_untrace?.();
      const trace = { keys: [], selects: [] };
      const start = Date.now();
      // The latest 60, so a failure after many keys still shows the ones before it.
      const on_key = (event) => trace.keys.push({ key: event.key, repeat: event.repeat, trusted: event.isTrusted, prevented: event.defaultPrevented, ms: Date.now() - start }) > 60 && trace.keys.shift();
      const on_select = () => trace.selects.push(Date.now() - start);
      const attached = [];
      Services.desertfox_key_test_trace = () => trace;
      Services.desertfox_key_test_untrace = () => { for (const w of attached) if (!w.closed) { w.removeEventListener("keydown", on_key, true); w.gBrowser.tabContainer.removeEventListener("TabSelect", on_select); } delete Services.desertfox_key_test_trace; delete Services.desertfox_key_test_untrace; };
      // A window that is still opening has no gBrowser yet.
      for (const w of Services.wm.getEnumerator("navigator:browser")) {
        if (!w.gBrowser) continue;
        attached.push(w);
        w.addEventListener("keydown", on_key, true);
        w.gBrowser.tabContainer.addEventListener("TabSelect", on_select);
      }
    })()`);
  }
  const last_keydowns = () => read_state(() => chrome(`(async () => Services.desertfox_key_test_trace?.().keys.slice(-8).map(({ key, ms }) => [key, ms]) ?? null)()`));
  const key_trace = () => read_state(() => chrome(`(async () => Services.desertfox_key_test_trace?.() ?? null)()`));

  // Runs `body` with the module blind to the state's devtools rows, as with an extension that sends none, so the pushed table runs. The extension writes the rows back on any sync, so the read is cut and not the state.
  async function without_devtools_rows(body) {
    await chrome(`(async () => { const core = Services.desertfox_browser_module; const read = core.keymap_mode_rows; Services.desertfox_key_test_rows = read; core.keymap_mode_rows = (win, mode) => (mode === "devtools" ? undefined : read(win, mode)); })()`);
    try {
      await body();
    } finally {
      await chrome(`(async () => { Services.desertfox_browser_module.keymap_mode_rows = Services.desertfox_key_test_rows; delete Services.desertfox_key_test_rows; })()`);
    }
  }

  // Selects the tab at `target` and goes back to the tab at `from`, which leaves the target in `state` for the next switch to it.
  // "still rendered": Firefox keeps a tab it left for 300 ms, which is shorter than a panel takes to open, so the pref keeps it for 4 s.
  const UNLOAD_DELAY_PREF = "browser.tabs.remote.unloadDelayMs";
  const UNLOAD_DELAY_MS = 4000;
  const has_layers = (index) => chrome(`(async () => ${W}.gBrowser.tabs[${index}].linkedBrowser.hasLayers)()`);
  const show_tab = async (index) => {
    await chrome(`(async () => { const g = ${W}.gBrowser; g.selectedTab = g.tabs[${index}]; })()`);
    // Firefox moves the focus as it shows the tab, and its switcher lives on until the tab it left unloads.
    await poll_until(`Firefox to show the tab at ${index}`, () => chrome(`(async () => { const g = ${W}.gBrowser; const tab = g.tabs[${index}]; return tab.linkedBrowser.hasLayers && (!g._switcher || g._switcher.visibleTab === tab); })()`), { timeout_ms: 8000 });
  };
  async function leave_tab_in_state(state, { target, from = 0 }) {
    on_teardown(() => chrome(`(async () => Services.prefs.clearUserPref("${UNLOAD_DELAY_PREF}"))()`));
    await chrome(`(async () => Services.prefs.${state === "still rendered" ? `setIntPref("${UNLOAD_DELAY_PREF}", ${UNLOAD_DELAY_MS})` : `clearUserPref("${UNLOAD_DELAY_PREF}")`})()`);
    await show_tab(target);
    await show_tab(from);
    if (state === "slow") await poll_until("the target tab to unload", async () => !(await has_layers(target)) && (await chrome(`(async () => !${W}.gBrowser._switcher)()`)), { timeout_ms: 8000 });
  }
  // Presses the keys that switch to the tab at `target`, in the state leave_tab_in_state gave it, and waits for the switch and for Firefox's page focus after it.
  // "slow": the page's own content process stands still for this long, so the tab cannot render at once, as on a loaded machine.
  const SLOW_TAB_MS = 150;
  async function press_to_tab(state, target, keys) {
    if ((await has_layers(target)) !== (state === "still rendered")) throw new Error(`the target tab is not ${state} before ${keys.join("")}`);
    const pid = state === "slow" ? await content_pid(target) : undefined;
    if (pid !== undefined) process.kill(pid, "SIGSTOP");
    try {
      await press_keys(...keys);
      if (pid !== undefined) await sleep(SLOW_TAB_MS);
    } finally {
      if (pid !== undefined) process.kill(pid, "SIGCONT");
    }
    await poll_until(`${keys.join("")} to select the ${state} tab`, () => chrome(`(async () => { const g = ${W}.gBrowser; return g.selectedTab === g.tabs[${target}]; })()`), { timeout_ms: 5000 });
    await sleep(NO_EFFECT_MS);
  }
  // Only a content process of this key-test session is ever signalled.
  async function content_pid(index) {
    const pid = Number(await chrome(`(async () => ${W}.gBrowser.tabs[${index}].linkedBrowser.browsingContext.currentWindowGlobal.osPid)()`));
    if (!(pid > 1) || !/contentproc/.test(readFileSync(`/proc/${pid}/cmdline`, "utf8")) || !/dfk-/.test(readFileSync(`/proc/${pid}/environ`, "utf8"))) throw new Error(`not a content process of this session: ${pid}`);
    return pid;
  }


  // ---- Events of toolboxes docked in other tabs.

  const DT = `const { require } = ChromeUtils.importESModule("resource://devtools/shared/loader/Loader.sys.mjs"); const { gDevTools } = require("devtools/client/framework/devtools");`;
  // A hidden tab reports the resize of its toolbox 1 to 3 s after the window or a sidebar changed (measured), so a case cannot wait for it. This sends the events itself: `resize` to every document window of each toolbox docked in a tab that is not selected, and `unload` to the frames inside them, which is what an inner frame's unload looks like from the browser window.
  const FIRE_FROM_OTHER_TOOLBOXES = (types) => `const fire = () => {
    const w = ${W};
    let sent = 0;
    const walk = (doc, top) => {
      const view = doc.defaultView;
      for (const type of ${JSON.stringify(types)}) if (type === "resize" || !top) { view.dispatchEvent(new view.Event(type)); sent++; }
      for (const frame of doc.querySelectorAll("iframe")) if (frame.contentDocument) walk(frame.contentDocument, false);
    };
    for (const tab of w.gBrowser.tabs) {
      const other = tab !== w.gBrowser.selectedTab && gDevTools.getToolboxForTab(tab);
      if (other) walk(other.doc, true);
    }
    return sent;
  };`;
  const fire_from_other_toolboxes = (types) => chrome(`(async () => { ${DT} ${FIRE_FROM_OTHER_TOOLBOXES(types)} return fire(); })()`);
  // Repeats the events every 5 ms, so one lands between the ask and the first draw, and more after it. Each call keeps its own window and interval, and returns the function that stops it, which a case calls in a `finally` so a failed case leaves no interval for the next one. Stopping twice is harmless.
  let last_ticker = 0;
  async function keep_firing(types = ["resize"]) {
    const slot = ++last_ticker;
    await chrome(`(async () => { ${DT} ${FIRE_FROM_OTHER_TOOLBOXES(types)} if (fire() === 0) throw new Error("no toolbox in another tab"); const w = ${W}; (Services.desertfox_key_test_tickers ??= {})[${slot}] = { w, id: w.setInterval(fire, 5) }; })()`);
    return () => chrome(`(async () => { const ticker = Services.desertfox_key_test_tickers?.[${slot}]; ticker?.w.clearInterval(ticker.id); delete Services.desertfox_key_test_tickers?.[${slot}]; })()`);
  }
  // Opens a toolbox docked in a tab of its own and selects the tab that was selected before, so the toolbox is hidden.
  async function hide_a_toolbox() {
    on_teardown(() => chrome(`(async () => { ${DT} const w = ${W}; for (const tab of w.gBrowser.tabs) await gDevTools.closeToolboxForTab(tab); delete Services.desertfox_key_test_toolbox; })()`));
    await chrome(`(async () => { ${DT} const w = ${W}; const home = w.gBrowser.selectedTab; w.gBrowser.selectedTab = w.gBrowser.addTrustedTab("about:blank"); Services.desertfox_key_test_toolbox = gDevTools.showToolboxForTab(w.gBrowser.selectedTab, { toolId: "inspector" }).then(() => "open", (error) => String(error)); Services.desertfox_key_test_home_tab = home; })()`);
    await poll_until("the toolbox in the other tab to open", () => chrome(`(async () => { ${DT} const tb = gDevTools.getToolboxForTab(${W}.gBrowser.selectedTab); return tb?.currentToolId === "inspector" && !!tb.getPanel("inspector"); })()`), { timeout_ms: 15000 });
    await chrome(`(async () => { const w = ${W}; w.gBrowser.selectedTab = Services.desertfox_key_test_home_tab; delete Services.desertfox_key_test_home_tab; })()`);
  }

  return { fire_from_other_toolboxes, keep_firing, hide_a_toolbox, leave_tab_in_state, press_to_tab, hold_key, without_devtools_rows, turn_vertical_tabs_off, wait_main_window_focus, bar_message, chrome, close_private_windows, session_value, set_session_value, module_status, set_pref, turn_on_module, open_tab, wait_loaded, selected_spec, in_selected_page, focus_page, page_scroll, watch_switches, switch_count, focus_state, cmdline_failure_state, trace_keys, key_trace, switches_one, switches_none, scrolls, close_selected_tab, home };
}

// The command line panel (browser_module/desertfox-cmdline-panel.js) of the most recent window, read from chrome, and its page read in its own process.
export function panel_steps({ rdp, poll_until, press_keys }, { chrome }) {
  const PANEL = `${W}.document.getElementById("desertfox-cmdline-panel")`;
  const state = () =>
    chrome(`(async () => {
      const panel = ${PANEL};
      const browser = panel?.querySelector("browser");
      const principal = browser?.browsingContext?.currentWindowGlobal?.documentPrincipal;
      return {
        state: panel ? panel.state : "none",
        url: browser?.currentURI?.spec ?? null,
        remote_type: browser?.remoteType ?? null,
        system: principal ? principal.isSystemPrincipal : null,
        addon: principal?.addonId ?? null,
        private_id: browser?.browsingContext?.originAttributes?.privateBrowsingId ?? null,
        focused: Services.focus.focusedElement === browser,
        height: browser ? Math.round(browser.getBoundingClientRect().height) : 0,
      };
    })()`);
  async function in_panel(code) {
    const where = await chrome(`(async () => { const context = ${PANEL}?.querySelector("browser")?.browsingContext; return context?.currentWindowGlobal ? { context_id: context.id, pid: context.currentWindowGlobal.domProcess.osPid } : null; })()`);
    return where ? evaluate_in_browsing_context(rdp, where, code) : null;
  }
  const line_text = () => in_panel(`(win) => win.document.querySelector("#line")?.value ?? null`);
  // A key typed just after the panel took the focus can miss the line. A probe key that nothing binds shows when the keys arrive.
  async function keys_arrive(what) {
    const before = await line_text();
    await poll_until(`${what}: the panel to take typed keys`, async () => {
      if ((await line_text()) === before) await press_keys("|");
      return /^\|+$/.test((await line_text())?.slice(before.length) ?? "");
    }, { timeout_ms: 5000 });
    const probes = (await line_text()).length - before.length;
    for (let probe = 0; probe < probes; probe++) await press_keys("-k", "BackSpace");
    await poll_until(`${what}: the probe key to leave the line`, async () => (await line_text()) === before);
  }
  // Open, on DesertFox's own page with its principal, and the line's input holds the focus. The page focuses the input before it has its start text, so the probe key waits for the line to start, or it would race the text the line starts with.
  async function wait_open(what) {
    // The last state a poll saw, which the timeout error names.
    let saw;
    try {
      await poll_until(`${what} to open the command line panel`, async () => {
        const shown = await state();
        const input = shown.state === "open" ? await in_panel(`(win) => ({ has_focus: win.document.hasFocus(), active: win.document.activeElement?.id || win.document.activeElement?.localName || null })`) : null;
        saw = { ...shown, input };
        return /\/cmdline\.html\?panel=[0-9a-f-]{36}$/.test(shown.url ?? "") && shown.focused && input?.has_focus === true && input.active === "line";
      }, { timeout_ms: 8000 });
    } catch (error) {
      throw new Error(`${error.message} (panel: ${JSON.stringify(saw)})`, { cause: error });
    }
    await line_started(what);
    await keys_arrive(what);
    return state();
  }
  // Waits for the line to hold `text`, and names what it holds when it never does.
  async function line_holds(text) {
    try {
      await poll_until(`the panel line to hold ${text}`, async () => (await line_text()) === text);
    } catch (error) {
      throw new Error(`${error.message}: it holds ${JSON.stringify(await line_text())}`, { cause: error });
    }
  }
  // The panel's form of the harness's `type_in_line`: the line holds the focus first, and the text has landed after.
  async function type_in_line(text) {
    await poll_until("the panel line to hold the focus", async () => (await state()).focused && (await in_panel(`(win) => win.document.hasFocus() && win.document.activeElement?.id === "line"`)) === true);
    const before = await line_text();
    await press_keys(text);
    await line_holds(before + text);
  }
  // The page titles its document "1" once its line holds its key handler (src/cmdline/page.ts). Before that an Escape goes to Firefox, which closes the panel.
  // Then the module sees the title and sets `ignorekeys`, and only after that does Escape reach the page, so both are waited for.
  const line_started = async (what) => {
    await poll_until(`${what}: the panel's line to start`, async () => (await in_panel(`(win) => win.document.title === "1"`)) === true, { timeout_ms: 8000 });
    await poll_until(`${what}: the module to let Escape through`, () => chrome(`(async () => ${PANEL}?.getAttribute("ignorekeys") === "true")()`), { timeout_ms: 5000 });
  };
  // Whether the completion list shows, as the harness's `list_open` reads it. Its rows can stay in the DOM while it is hidden.
  const list_open = () => in_panel(`(win) => win.document.querySelector("#list") !== null && !win.document.querySelector("#list").hidden`);
  // Ends a line that is typing, as on a web page: Escape closes an open completion list and keeps the line, or closes the line when no row shows (a list still loading is unhidden with no rows, and the line closes then).
  // So the helper reads no list state before the press. It presses, waits for the panel to close or for the list to go hidden with the panel still open, and presses once more in the second case.
  // The probe key goes first because Firefox can lose the first key after the panel's page takes the focus, Escape included (docs/firefox-behavior.md, "The first key after the command line panel opens").
  // `is_open` says whether the panel is still open. From VIM [N] a single Escape closes the line and leaves the list alone (`in_normal_mode`).
  async function escape_to_close(what, is_open = async () => (await state()).state === "open", { in_normal_mode = false } = {}) {
    await line_started(what);
    if (!in_normal_mode) await keys_arrive(what);
    await press_keys("-k", "Escape");
    if (!in_normal_mode) {
      await poll_until(`${what}: the first Escape to close the panel or the completion list`, async () => !(await is_open()) || (await list_open()) === false);
      if (await is_open()) await press_keys("-k", "Escape");
    }
    await poll_until(`${what}: the Escape to close the line`, async () => !(await is_open()), { timeout_ms: 5000 });
  }
  return { state, in_panel, line_text, line_holds, type_in_line, wait_open, line_started, keys_arrive, list_open, escape_to_close };
}

// MAX_SNAPSHOT_BYTES in src/shared/browser_module_protocol.ts, which the test cannot import.
const SNAPSHOT_CAP = 512 * 1024;
// 300 bindings under the prefix \q take the test config's keymap snapshot from about 500 KB to about 550 KB as plain JSON, past the cap, as a user's own keys did. Encoded, the snapshot stays far under it.
const large_keymap_toml = () => {
  const letters = "abcdefghijklmnopqrstuvwxyz";
  const keys = [...letters].flatMap((first) => [...letters].map((second) => first + second)).slice(0, 300);
  return `[normal]\n${keys.map((key, index) => `"\\\\q${key}" = "scroll.pixels --dy=${index + 1}"`).join("\n")}\n`;
};

// Runs `body` with a copy of the test config whose keymap snapshot is over the cap as plain JSON, and puts the test config back after.
export async function with_large_keymap({ config_copy, load_config_dir, config_dir, in_background, poll_until, expect }, body) {
  const dir = config_copy();
  writeFileSync(join(dir, "keymap.d", "90-large.toml"), large_keymap_toml());
  try {
    await load_config_dir(dir);
    // The snapshot's plain size, read back through the same decode the page code runs.
    const sizes = () =>
      in_background(`(async () => {
        const key = "desertfox_browser_module_snapshot_keymap";
        const snapshot = (await browser.storage.session.get(key))[key];
        if (typeof snapshot?.value !== "string") return null;
        const bytes = Uint8Array.from(atob(snapshot.value), (char) => char.charCodeAt(0));
        const text = await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))).text();
        const size = (value) => new TextEncoder().encode(JSON.stringify(value)).length;
        return { encoded: size(snapshot), plain: size({ v: snapshot.v, value: JSON.parse(text) }) };
      })()`);
    let seen;
    await poll_until("the large keymap to reach the keymap snapshot", async () => (seen = await sizes())?.plain > SNAPSHOT_CAP, { timeout_ms: 10000 }).catch((error) => {
      throw new Error(`${error.message}: the snapshot is ${JSON.stringify(seen)}`, { cause: error });
    });
    console.log(`large keymap snapshot: ${seen.plain} bytes as plain JSON, ${seen.encoded} encoded, cap ${SNAPSHOT_CAP}`);
    expect(seen.encoded < SNAPSHOT_CAP, `the encoded snapshot is ${seen.encoded} bytes`);
    await body();
  } finally {
    await load_config_dir(config_dir);
  }
}

// A PDF of `pages` pages of text lines, so the viewer's page box scrolls.
export function make_pdf(pages = 6) {
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "", "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"];
  const kids = [];
  for (let page = 0; page < pages; page++) {
    const lines = Array.from({ length: 40 }, (_, line) => `BT /F1 12 Tf 72 ${760 - line * 18} Td (Page ${page + 1} line ${line + 1}) Tj ET`).join("\n");
    objects.push(`<< /Length ${lines.length} >>\nstream\n${lines}\nendstream`);
    const content = objects.length;
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${content} 0 R >>`);
    kids.push(`${objects.length} 0 R`);
  }
  objects[1] = `<< /Type /Pages /Kids [${kids.join(" ")}] /Count ${pages} >>`;
  let body = "%PDF-1.4\n";
  const offsets = objects.map((object, index) => {
    const offset = body.length;
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("")}`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return body;
}

// An article long enough for Reader View, with its text in paragraphs.
// A PDF with a text line and a link annotation to `href`, which pdf.js draws as a link in its annotation layer.
export function make_linked_pdf(href) {
  const text = "BT /F1 18 Tf 72 700 Td (The desert fox walks at night across the dunes) Tj ET\nBT /F1 18 Tf 72 640 Td (Follow the link below) Tj ET\nBT /F1 18 Tf 72 600 Td (The target link) Tj ET";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [4 0 R] /Count 1 >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents 5 0 R /Annots [6 0 R] >>",
    `<< /Length ${text.length} >>\nstream\n${text}\nendstream`,
    `<< /Type /Annot /Subtype /Link /Rect [70 590 300 620] /Border [0 0 0] /A << /S /URI /URI (${href}) >> >>`,
  ];
  let body = "%PDF-1.4\n";
  const offsets = objects.map((object, index) => {
    const offset = body.length;
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("")}`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return body;
}

export const make_article = () =>
  `<!doctype html><html><head><meta charset="utf-8"><title>A long article</title></head><body><article><h1>A long article</h1>${Array.from({ length: 60 }, (_, index) => `<p>Paragraph ${index + 1}. The desert fox walks at night across the dunes, and the sand keeps the heat of the day for a long time after the sun goes down. It hunts small animals and eats fruit when it finds some.</p>`).join("\n")}</article></body></html>`;
