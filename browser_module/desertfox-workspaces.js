// DesertFox browser module, the workspace tab group sheet. Workspaces hide the tabs of the workspaces that are not shown, and Firefox leaves the label of a tab group with no shown tab on the strip. This sheet hides that group.
// It runs in each browser window and never loads into the core's sandbox. The sheet is one fixed string. No state, message or page data reaches it.
// It also pre-accepts Firefox's "Keep Tabs Hidden" notice for DesertFox's own add-on id, because tabs.hide opens that notice at every hide and the notice steals the focus.

(function desertfox_browser_module_workspaces(scope) {
  "use strict";
  if (typeof scope.gBrowser !== "object" || scope.gBrowser === null || typeof Services.desertfox_browser_module !== "object" || Services.desertfox_browser_module === null) return;
  const ENABLED_PREF = "desertfox.browser_module.enabled";
  // The same id as the core's EXTENSION_ID. The core does not export it and a feature file keeps its own copy. It is never read from a message.
  const EXTENSION_ID = "desertfox@uhs-robert";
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
  // The gate is the pref, as for the sheet: the extension's own setting is not visible to this window file. Turning the pref off never undoes this: the setting is Firefox's own and the user may have chosen it by the button too. "tabHideNotification" is a Firefox-internal name, so every call is guarded and a failure leaves Firefox as it is.
  const accept_hidden_tabs_notice = async () => {
    try {
      const { ExtensionControlledPopup } = ChromeUtils.importESModule("resource:///modules/ExtensionControlledPopup.sys.mjs");
      const { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");
      const popup = new ExtensionControlledPopup({ confirmedType: "tabHideNotification" });
      if (popup.userHasConfirmed(EXTENSION_ID)) return;
      // Firefox reads the install date of the add-on, so an add-on that is not installed yet is skipped.
      if (!(await AddonManager.getAddonByID(EXTENSION_ID))) return;
      await popup.setConfirmation(EXTENSION_ID);
    } catch (error) {
      Components.utils.reportError(`DesertFox workspace sheet: did not accept the hidden tabs notice: ${error}`);
    }
  };
  const sync = () => {
    const wanted = consent_on();
    if (wanted === loaded) return;
    if (wanted) {
      utils.loadSheetUsingURIString(sheet_uri, utils.USER_SHEET);
      accept_hidden_tabs_notice();
    } else utils.removeSheetUsingURIString(sheet_uri, utils.USER_SHEET);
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
    // An add-on that installs or is enabled again after the window loaded (a temporary install, a reinstall or a disable and enable that dropped Firefox's choice) gets its notice accepted when it arrives.
    try {
      const { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");
      const accept_for_desertfox = (addon) => {
        if (addon?.id === EXTENSION_ID && consent_on()) accept_hidden_tabs_notice();
      };
      const install_listener = { onInstalled: accept_for_desertfox, onEnabled: accept_for_desertfox };
      AddonManager.addAddonListener(install_listener);
      undo.push(() => AddonManager.removeAddonListener(install_listener));
    } catch (error) {
      Components.utils.reportError(`DesertFox workspace sheet: did not watch installs: ${error}`);
    }
    scope.addEventListener("unload", on_unload, { once: true });
  } catch (error) {
    on_unload();
    Components.utils.reportError(`DesertFox workspace sheet: did not start: ${error}`);
  }
})(this);
