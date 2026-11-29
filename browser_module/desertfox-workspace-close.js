// DesertFox browser module, the workspace close move. Before a browser window closes, it moves the tabs DesertFox hid there (the workspaces the window does not show) into the open window used last, and hides them again, so a window close loses no workspace.
// It runs in each browser window and never loads into the core's sandbox. It reads no state, message or page data, only Firefox's own record of which add-on hid a tab. Behavior: docs/design/interfaces_tabs.md, "Workspaces".

(function desertfox_browser_module_workspace_close(scope) {
  "use strict";
  if (typeof scope.gBrowser !== "object" || scope.gBrowser === null || typeof Services.desertfox_browser_module !== "object" || Services.desertfox_browser_module === null) return;
  const ENABLED_PREF = "desertfox.browser_module.enabled";
  const EXTENSION_ID = "desertfox@uhs-robert";
  // The key tabbrowser's hideTab(tab, source) stores its source under, in SessionStore's tab values. Only showTab clears it.
  const HIDDEN_BY_KEY = "hiddenBy";
  const QUIT_GRANTED = "quit-application-granted";
  // Set on a window whose own move has started. Two windows that close at once must not take each other's tabs.
  const CLOSING_MARK = "desertfox_workspace_close_started";
  const LOG_PREFIX = "DesertFox workspace close: ";
  let quit_granted = false;

  // The core sets Services.desertfox_browser_module to a string when it turns itself off for the session. A pref of the wrong type counts as off.
  const consent_on = () => {
    try {
      return typeof Services.desertfox_browser_module === "object" && Services.desertfox_browser_module !== null && Services.prefs.getBoolPref(ENABLED_PREF, false) === true;
    } catch (_) {
      return false;
    }
  };
  const report = (text) => Components.utils.reportError(LOG_PREFIX + text);

  const firefox_modules = () => ({
    SessionStore: ChromeUtils.importESModule("moz-src:///browser/components/sessionstore/SessionStore.sys.mjs").SessionStore,
    RunState: ChromeUtils.importESModule("moz-src:///browser/components/sessionstore/RunState.sys.mjs").RunState,
    BrowserWindowTracker: ChromeUtils.importESModule("resource:///modules/BrowserWindowTracker.sys.mjs").BrowserWindowTracker,
    PrivateBrowsingUtils: ChromeUtils.importESModule("resource://gre/modules/PrivateBrowsingUtils.sys.mjs").PrivateBrowsingUtils,
  });

  // Pinned and selected tabs are never hidden, and a tab another add-on hid is that add-on's.
  const tabs_to_move = (SessionStore) =>
    [...scope.gBrowser.tabs].filter((tab) => {
      try {
        return tab.hidden === true && tab.pinned !== true && tab.closing !== true && SessionStore.getCustomTabValue(tab, HIDDEN_BY_KEY) === EXTENSION_ID;
      } catch (error) {
        report(`could not read a tab: ${error}`);
        return false;
      }
    });

  // The same test as BrowserWindowTracker.getTopWindow: no popup, taskbar tab or mini window. A swap across privacy or Fission settings fails.
  const takes_tabs = (win, PrivateBrowsingUtils, is_private) => {
    const root = win.document?.documentElement;
    return (
      win !== scope &&
      !win.closed &&
      win[CLOSING_MARK] !== true &&
      typeof win.gBrowser === "object" &&
      win.gBrowser !== null &&
      win.toolbar?.visible === true &&
      root?.hasAttribute("taskbartab") === false &&
      root.hasAttribute("mini-window") === false &&
      PrivateBrowsingUtils.isWindowPrivate(win) === is_private &&
      win.gFissionBrowser === scope.gFissionBrowser
    );
  };

  // orderedWindows lists the window focused last first.
  const target_window = ({ BrowserWindowTracker, PrivateBrowsingUtils }) => {
    const is_private = PrivateBrowsingUtils.isWindowPrivate(scope);
    return [...BrowserWindowTracker.orderedWindows].find((win) => takes_tabs(win, PrivateBrowsingUtils, is_private));
  };

  // A tab's own values (hiddenBy, each add-on's sessions values), read before the adopt. SessionStore moves them to the new tab as the
  // adopt starts. For a lazy tab (not loaded since a restart, or discarded) the swap then restores the new tab from the old tab's
  // emptied state and drops them, and a refused swap drops them with the new tab. Firefox 161 does both.
  const values_of = (SessionStore, tab) => {
    try {
      return JSON.parse(SessionStore.getTabState(tab)).extData ?? {};
    } catch (error) {
      report(`could not read a tab's values: ${error}`);
      return {};
    }
  };
  const put_back = (SessionStore, tab, values) => {
    for (const [key, value] of Object.entries(values)) {
      try {
        if (typeof value === "string" && SessionStore.getCustomTabValue(tab, key) === "") SessionStore.setCustomTabValue(tab, key, value);
      } catch (error) {
        report(`could not keep a tab's value: ${error}`);
      }
    }
  };
  const still_here = (tab) => tab.closing !== true && [...scope.gBrowser.tabs].includes(tab);

  // Adopted tabs arrive shown and in their sources' order, so the n-th new tab in the target is the n-th source that left.
  // Reading the new tabs after the adopt, not its return value, also covers the tabs a group adopt moved before it threw.
  // Returns false when nothing moved, which is how Firefox refuses.
  const move_and_hide = (target, SessionStore, sources, adopt, what) => {
    const saved = new Map(sources.map((tab) => [tab, values_of(SessionStore, tab)]));
    const before = new Set(target.gBrowser.tabs);
    try {
      if (adopt() == null) report(`Firefox refused to move ${what}`);
    } catch (error) {
      report(`could not move ${what}: ${error}`);
    }
    const arrived = [...target.gBrowser.tabs].filter((tab) => !before.has(tab));
    const left = sources.filter((tab) => !still_here(tab));
    // A source that stayed closes with the window, so its values go into the window's undo entry.
    for (const tab of sources) if (still_here(tab)) put_back(SessionStore, tab, saved.get(tab));
    // Counts that differ mean some other code opened a tab during the adopt, so the pairing cannot be trusted.
    const paired = arrived.length === left.length;
    arrived.forEach((tab, at) => {
      if (paired) put_back(SessionStore, tab, saved.get(left[at]));
      try {
        if (SessionStore.getCustomTabValue(tab, HIDDEN_BY_KEY) === EXTENSION_ID) target.gBrowser.hideTab(tab, EXTENSION_ID);
      } catch (error) {
        report(`could not hide a moved tab: ${error}`);
      }
    });
    return arrived.length > 0;
  };

  // Everything runs before this returns: SessionStore collects the window right after the event.
  const on_window_closing = () => {
    if (quit_granted || !consent_on()) return;
    let firefox;
    try {
      firefox = firefox_modules();
      // On quit every window is saved for the next start, so nothing moves.
      if (firefox.RunState.isQuitting) return;
      scope[CLOSING_MARK] = true;
    } catch (error) {
      report(`did not start: ${error}`);
      return;
    }
    const moving = tabs_to_move(firefox.SessionStore);
    if (moving.length === 0) return;
    let target;
    try {
      target = target_window(firefox);
    } catch (error) {
      report(`found no window: ${error}`);
      return;
    }
    // The last window of its privacy: session restore keeps the hidden tabs.
    if (target === undefined) return;
    const moving_set = new Set(moving);
    const groups = new Set();
    const loose = [];
    for (const tab of moving) {
      const group = tab.group;
      // A group with a shown tab stays in this window. Its hidden tabs move without it.
      if (group && [...group.tabs].every((member) => moving_set.has(member))) groups.add(group);
      else loose.push(tab);
    }
    const moves = [
      ...[...groups].map((group) => () => move_and_hide(target, firefox.SessionStore, [...group.tabs], () => target.gBrowser.adoptTabGroup(group, { elementIndex: target.gBrowser.tabContainer.dragAndDropElements.length }), "a tab group")),
      ...loose.map((tab) => () => move_and_hide(target, firefox.SessionStore, [tab], () => target.gBrowser.adoptTab(tab, { tabIndex: target.gBrowser.tabs.length }), "a tab")),
    ];
    // A window closed by its last shown tab gives no sign of it here, and tabbrowser refuses every adopt out of it, each one after it
    // opened and dropped a blank tab in the target. So the first move that gets nowhere ends the move, and the rest stay with the
    // closed window, values and all.
    for (const move of moves) {
      if (!move()) {
        report("stopped: Firefox moves no tab out of this window, so its hidden tabs stay with it");
        return;
      }
    }
  };
  const on_quit_granted = () => {
    quit_granted = true;
  };

  // The undo list holds only the steps that ran, so a failed start never removes what it did not add.
  const undo = [];
  const on_unload = () => {
    for (const step of undo.splice(0).reverse()) {
      try {
        step();
      } catch (_) {
        // The window is going away.
      }
    }
  };
  try {
    Services.obs.addObserver(on_quit_granted, QUIT_GRANTED);
    undo.push(() => Services.obs.removeObserver(on_quit_granted, QUIT_GRANTED));
    scope.addEventListener("SSWindowClosing", on_window_closing);
    undo.push(() => scope.removeEventListener("SSWindowClosing", on_window_closing));
    scope.addEventListener("unload", on_unload, { once: true });
  } catch (error) {
    on_unload();
    report(`did not start: ${error}`);
  }
})(this);
