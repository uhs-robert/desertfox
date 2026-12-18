// DesertFox browser module, history: it answers `page_history.go { tab_id, steps }` with a jump through the tab's session history, clamped to its first and last entry. See docs/design/browser_module.md, "Counted back and forward".
// The core has checked the arguments: `steps` is a signed whole number that is not 0. The module takes no address and no entry number from the request, only the distance from the current entry.
// In a window it asks the core to load it into the core sandbox, where it registers its kind once per process.

(function desertfox_browser_module_history(scope) {
  "use strict";
  const core = Services.desertfox_browser_module;
  if (typeof core !== "object" || core === null) return;
  if (typeof scope.gBrowser === "object" && scope.gBrowser !== null) {
    try {
      core.adopt(Components.stack.filename.split(" -> ").pop());
    } catch (error) {
      Components.utils.reportError(`DesertFox browser module: the history feature failed to load: ${error}`);
    }
    return;
  }
  // A failed start must not reach the core's `adopt`, which would turn the whole module off. The feature stays off instead and the extension steps as it does without a module.
  try {
    start(core);
  } catch (error) {
    core.log_once(`the history feature is off for this session: ${error}`);
  }

  function start(core) {
    const { ExtensionParent } = ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs");

    const refuse = (error) => ({ ok: false, error });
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

    core.register_kind("page_history.go", ({ tab_id, steps }) => {
      const found = window_of(tab_id);
      if (!found) return refuse("The tab that asked is gone");
      const { win, tab } = found;
      if (!core.may_act(win)) return refuse("The browser module may not act in this window");
      const browser = tab.linkedBrowser;
      // A discarded or not yet loaded tab has no browsing context, so no history to read in the parent. Loading it would do more than a count asks, so the extension steps instead.
      const history = browser.browsingContext?.sessionHistory;
      if (!history || !Number.isInteger(history.index) || !Number.isInteger(history.count) || history.count < 1) return refuse("The tab has no session history to read");
      // The clamp is here, not in the extension: only this side reads the index and count that hold at the moment of the jump.
      // While an earlier jump is pending, `index` is still the committed entry and `requestedIndex` names the pending one. Firefox applies the number it is given to the pending entry as a distance from the committed one, so the clamp starts at the pending entry and the call carries the distance. A bare target index would drop both jumps when it overshoots.
      const from = history.requestedIndex >= 0 ? history.requestedIndex : history.index;
      const distance = Math.min(Math.max(from + steps, 0), history.count - 1) - from;
      if (distance !== 0) browser.gotoIndex(history.index + distance);
      return { ok: true };
    });
    core.set_hello_flag("history", true);
  }
})(this);
