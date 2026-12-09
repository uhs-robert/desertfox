// DesertFox browser module, zoom: it answers `zoom.apply { tab_id, step, times }` with the PDF viewer's own zoom on the selected tab. See docs/design/browser_module.md, "Zoom on the PDF viewer".
// `step` picks one of three fixed Firefox messages, and nothing from the request goes into them. The core has checked the arguments.
// In a window it asks the core to load it into the core sandbox, where it registers its kind once per process.

(function desertfox_browser_module_zoom(scope) {
  "use strict";
  const core = Services.desertfox_browser_module;
  if (typeof core !== "object" || core === null) return;
  if (typeof scope.gBrowser === "object" && scope.gBrowser !== null) {
    try {
      core.adopt(Components.stack.filename.split(" -> ").pop());
    } catch (error) {
      Components.utils.reportError(`DesertFox browser module: the zoom feature failed to load: ${error}`);
    }
    return;
  }
  // A failed start must not reach the core's `adopt`, which would turn the whole module off. The feature stays off instead and the extension shows the refusal.
  try {
    start(core);
  } catch (error) {
    core.log_once(`the zoom feature is off for this session: ${error}`);
  }

  function start(core) {
    const { ExtensionParent } = ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs");
    // The pdf.js viewer's principal, as Firefox's own check read it. FullZoom keeps that check and the message sender private from Firefox 163, so both are inlined here.
    const PDF_VIEWER_SPEC = "resource://pdf.js/web/viewer.html";
    const PDF_MESSAGES = new Map([["in", "PDFJS:ZoomIn"], ["out", "PDFJS:ZoomOut"], ["reset", "PDFJS:ZoomReset"]]);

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

    core.register_kind("zoom.apply", ({ tab_id, step, times }) => {
      const found = window_of(tab_id);
      if (!found) return refuse("The tab that asked is gone");
      const { win, tab } = found;
      // The pref, DesertFox running, private window access and the toolbar switch, as for a key.
      if (!core.may_act(win)) return refuse("The browser module may not act in this window");
      const browser = tab.linkedBrowser;
      // Before the selected check: a page with no zoom for the module is the extension's, selected or not.
      if (browser.contentPrincipal.spec !== PDF_VIEWER_SPEC) return refuse("This page is not the PDF viewer");
      if (win.gBrowser.selectedTab !== tab) return refuse("The tab that asked is no longer selected");
      // Not FullZoom.enlarge, reduce and reset: its reset also drops the zoom Firefox saved for the PDF's host.
      for (let sent = 0; sent < times; sent++) browser.sendMessageToActor(PDF_MESSAGES.get(step), {}, "PdfJs");
      return { ok: true };
    });
    core.set_hello_flag("zoom", true);
  }
})(this);
