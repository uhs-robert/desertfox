// DesertFox browser module, the workspace tab group sheet. Workspaces hide the tabs of the workspaces that are not shown, and Firefox leaves the label of a tab group with no shown tab on the strip. This sheet hides that group.
// It runs in each browser window and never loads into the core's sandbox. The sheet is one fixed string. No state, message or page data reaches it.

(function desertfox_browser_module_workspaces(scope) {
  "use strict";
  if (typeof scope.gBrowser !== "object" || scope.gBrowser === null || typeof Services.desertfox_browser_module !== "object" || Services.desertfox_browser_module === null) return;
  const ENABLED_PREF = "desertfox.browser_module.enabled";
  // A descendant test, so a group whose tabs sit in a split view wrapper counts the tabs inside it. A group with no tab at all is hidden too.
  const SHEET_CSS = "tab-group:not(:has(tab:not([hidden]))) { display: none !important; }";
  const sheet_uri = "data:text/css;charset=utf-8," + encodeURIComponent(SHEET_CSS);
  const utils = scope.windowUtils;
  let loaded = false;

  // The core sets Services.desertfox_browser_module to a string when it turns itself off for the session, so the sheet leaves at the next pref change. A pref of the wrong type counts as off.
  const consent_on = () => {
    try {
      return typeof Services.desertfox_browser_module === "object" && Services.desertfox_browser_module !== null && Services.prefs.getBoolPref(ENABLED_PREF, false) === true;
    } catch (_) {
      return false;
    }
  };
  const sync = () => {
    const wanted = consent_on();
    if (wanted === loaded) return;
    if (wanted) utils.loadSheetUsingURIString(sheet_uri, utils.USER_SHEET);
    else utils.removeSheetUsingURIString(sheet_uri, utils.USER_SHEET);
    loaded = wanted;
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
    Services.prefs.addObserver(ENABLED_PREF, sync);
    undo.push(() => Services.prefs.removeObserver(ENABLED_PREF, sync));
    sync();
    undo.push(() => {
      if (loaded) utils.removeSheetUsingURIString(sheet_uri, utils.USER_SHEET);
      loaded = false;
    });
    scope.addEventListener("unload", on_unload, { once: true });
  } catch (error) {
    on_unload();
    Components.utils.reportError(`DesertFox workspace sheet: did not start: ${error}`);
  }
})(this);
