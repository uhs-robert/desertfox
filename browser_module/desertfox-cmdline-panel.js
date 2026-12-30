// DesertFox browser module, the command line panel: DesertFox's own command line page in a panel over a locked page (about: pages, the PDF viewer, Reader View). See docs/design/browser_module.md, "The command line panel".
// It answers `cmdline_panel.open { tab_id, strip?, place? }`. `place` is `bottom`, `top` or `center` and anything else means the bottom. The panel holds a remote <browser> that loads the fixed page `cmdline.html` of DesertFox, built as Firefox builds an extension's toolbar popup (ExtensionPopups.sys.mjs),
// so the page runs in DesertFox's own process with DesertFox's principal, never the system principal. The extension names only the tab. The address is a constant here, with a random key this file makes.
// The reply carries the key as JSON text. The keys typed since the line was asked for stay in the core's hold until the page can take keys itself, and it asks for them once (`cmdline_panel.take_keys`). The page does the rest through the extension's own messages: the background admits it by its address, key included,
// so no other copy of the page can act as the panel.
// Over DevTools it opens for the tab the toolbox inspects, in the browser window of a docked toolbox or of a toolbox in a tab, anchored to the tab's whole browser container. A toolbox in a tab names the tab in its address, which the core reads (`tab_of_toolbox_address`).
// From a DevTools window of its own it opens over the inspected tab's page, in that tab's browser window, and the focus goes back to the DevTools window when the line closes.
// A line of the vertical tab strip, its find or the line of a tab range (`strip: 1`), opens the same way over the tab in front, and Escape or Enter gives the focus back to the strip item that had it.
// The tab comes from DevToolsShim's public calls, by the window that has the focus, so the request still names nothing but the tab.
// In a window it asks the core to load it into the core sandbox, where it starts once per process.

(function desertfox_browser_module_cmdline_panel(scope) {
  "use strict";
  const core = Services.desertfox_browser_module;
  if (typeof core !== "object" || core === null) return;
  if (typeof scope.gBrowser === "object" && scope.gBrowser !== null) {
    try {
      core.adopt(Components.stack.filename.split(" -> ").pop());
    } catch (error) {
      Components.utils.reportError(`DesertFox browser module: the command line panel failed to load: ${error}`);
    }
    return;
  }
  // A failed start must not reach the core's `adopt`, which would turn the whole module off. The panel stays off instead, and the extension falls back to the address bar.
  try {
    start(core);
  } catch (error) {
    core.log_once(`the command line panel is off for this session: ${error}`);
  }

  function start(core) {
    const EXTENSION_ID = "desertfox@uhs-robert";
    const PAGE = "cmdline.html";
    const PANEL_ID = "desertfox-cmdline-panel";
    // The line alone, until the page says how tall it is.
    const FIRST_HEIGHT_PX = 40;
    // Within the extension's 2 s wait for the reply.
    const ACTIVATE_WAIT_MS = 1000;
    const PLACES = ["bottom", "top", "center"];
    // The center card: the same numbers as CENTER_CARD in src/shared/ui_style_placement.ts and HOLDER_PLACES in src/cmdline/host.ts. A test keeps the three equal.
    const CARD_TOP_FRACTION = 0.2;
    const CARD_WIDTH_PX = 720;
    const CARD_WIDTH_FRACTION = 0.92;
    const BROWSER_CONTENT_SCRIPT = "chrome://extensions/content/ext-browser-content.js";
    const RESIZED_MESSAGE = "Extension:BrowserResized";
    // The title that src/cmdline/page.ts gives its document once the line started. A test keeps the two equal.
    const READY_TITLE = "1";
    const { ExtensionParent } = ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs");

    // Each window's open panel, as { key, close, held }: the key of its page's address, its close function and the hold of the keys typed while it opens.
    const open_panels = new Map();
    // A page that failed to load once fails again, so later requests are refused and the extension opens the address bar instead.
    let load_failed = false;

    const new_panel_key = () => Services.uuid.generateUUID().toString().slice(1, -1);
    const tab_id_of = (tab) => ExtensionParent.apiManager.global.tabTracker.getId(tab);

    // Whether the key's focus is in a docked toolbox of the selected tab: the toolbox frame is in the tab's browser container and the focused element is in a DevTools document.
    function docked_focus(win) {
      const browser = win.gBrowser.selectedBrowser;
      if (!win.gBrowser.getBrowserContainer?.(browser)?.querySelector(".devtools-toolbox-iframe")) return false;
      return /^(about:devtools-toolbox|chrome:\/\/devtools\/)/.test(String(core.focused_element(win)?.ownerDocument?.documentURI));
    }

    // The browser window and tab whose toolbox the DevTools window `devtools_window` holds, or undefined. desertfox-devtools.js maps the `:` key's window the same way.
    function tab_of_devtools_window(devtools_window) {
      let shim;
      try {
        shim = ChromeUtils.importESModule("chrome://devtools-startup/content/DevToolsShim.sys.mjs").DevToolsShim;
      } catch (_) {
        return undefined;
      }
      if (typeof shim?.isInitialized !== "function" || typeof shim.getToolboxes !== "function" || typeof shim.getToolboxForTab !== "function" || !shim.isInitialized()) return undefined;
      const toolbox = shim.getToolboxes().find((each) => each.topWindow === devtools_window);
      if (!toolbox) return undefined;
      for (const win of Services.wm.getEnumerator("navigator:browser")) {
        for (const tab of win.gBrowser?.tabs ?? []) if (shim.getToolboxForTab(tab) === toolbox) return { win, tab };
      }
      return undefined;
    }

    // Where the line may open for `tab_id`, or undefined. `devtools` is true when the line opens over DevTools: the focus is in a docked toolbox, or the selected tab is a toolbox for `tab_id`.
    // `devtools_window` is the DevTools window of its own that has the focus, when the line opens over the page of the tab it inspects. The `:` key put that tab in front before it asked.
    function window_selecting(tab_id) {
      const win = Services.focus?.activeWindow;
      if (!win || win.closed) return undefined;
      if (win.document?.documentElement?.getAttribute("windowtype") === "devtools:toolbox") {
        const found = tab_of_devtools_window(win);
        if (!found || tab_id_of(found.tab) !== tab_id || found.win.gBrowser.selectedTab !== found.tab) return undefined;
        return { win: found.win, tab: found.tab, devtools: false, devtools_window: win };
      }
      if (win.document?.documentElement?.getAttribute("windowtype") !== "navigator:browser" || !win.gBrowser?.selectedTab) return undefined;
      if (tab_id_of(win.gBrowser.selectedTab) === tab_id) return { win, devtools: docked_focus(win) };
      const inspected = core.tab_of_toolbox_address(win.gBrowser.selectedBrowser?.currentURI?.spec, win);
      return inspected && tab_id_of(inspected) === tab_id ? { win, devtools: true } : undefined;
    }

    // The element the line is placed against. Over DevTools it is the tab's whole browser container, so the line sits at the window's bottom below a docked toolbox.
    const anchor_of = (win, devtools) => (devtools ? win.gBrowser.getBrowserContainer?.(win.gBrowser.selectedBrowser) ?? win.gBrowser.selectedBrowser : win.gBrowser.selectedBrowser);

    // The panel keeps Firefox's own frame (a border, padding, rounded corners and a shadow) around its content, which shows as a second frame behind the page's own.
    // `panel-no-padding` is no help: Firefox honors it only on `panel[type="arrow"]`. So the frame is cleared on the content part. The part name is Firefox's, so a Firefox that renames it brings the frame back, and the module logs it once.
    function strip_panel_frame(panel) {
      const content = panel.shadowRoot?.querySelector('[part="content"]');
      if (!content) {
        core.log_once("the command line panel has no content part to clear, so Firefox's frame shows behind it");
        return;
      }
      // border-style, not border-width: a theme's menus.css sets border-width with !important, and style none still computes the width to 0.
      for (const [name, value] of [["border-style", "none"], ["padding", "0"], ["border-radius", "0"], ["box-shadow", "none"]]) content.style.setProperty(name, value, "important");
      // The panel keeps the 4px margin Firefox leaves for the shadow. Firefox then shifts a panel at the screen's edge, so the line sits 4px off the page.
      panel.style.setProperty("--panel-box-shadow-margin", "0px", "important");
    }

    // `from_strip` is a line of the strip, its find or the line of a tab range: the focus goes back to the strip item that had it, as it does to a DevTools element.
    // The panel's box inside the anchor for a place: the left and top offsets, the width and the most height there is room for. A top or center line grows down, a bottom line up.
    function box_for(place, box, height) {
      if (place === "center") {
        const top = Math.round(box.height * CARD_TOP_FRACTION);
        const width = Math.min(CARD_WIDTH_PX, Math.round(box.width * CARD_WIDTH_FRACTION));
        const room = Math.max(1, box.height - top);
        return { left: Math.round((box.width - width) / 2), top, width, height: Math.min(height, room) };
      }
      const fitted = Math.min(height, box.height);
      return { left: 0, top: place === "top" ? 0 : box.height - fitted, width: box.width, height: fitted };
    }

    function open(win, extension, devtools, devtools_window, from_strip = false, place_name = "bottom") {
      const doc = win.document;
      const popup_set = doc.getElementById("mainPopupSet");
      if (load_failed) return { ok: false, error: "The command line page did not load in this session" };
      if (!popup_set) return { ok: false, error: "This Firefox has no place for the panel" };
      if (open_panels.has(win) || doc.getElementById(PANEL_ID)) return { ok: false, error: "The command line is already open" };
      const opener = win.gBrowser.selectedBrowser;
      const opener_tab = win.gBrowser.selectedTab;
      const anchor = anchor_of(win, devtools);
      // Escape gives the focus back to the DevTools element that had it, not to the page.
      const focus_before = devtools || from_strip ? core.focused_element(win) : devtools_window ? core.focused_element(devtools_window) : null;
      const key = new_panel_key();
      const panel = doc.createXULElement("panel");
      panel.id = PANEL_ID;
      panel.setAttribute("noautofocus", "true");
      panel.setAttribute("consumeoutsideclicks", "false");
      const browser = doc.createXULElement("browser");
      browser.setAttribute("type", "content");
      browser.setAttribute("disableglobalhistory", "true");
      browser.setAttribute("messagemanagergroup", "webext-browsers");
      browser.setAttribute("webextension-view-type", "popup");
      browser.setAttribute("initialBrowsingContextGroupId", extension.policy.browsingContextGroupId);
      if (extension.remote) {
        browser.setAttribute("remote", "true");
        browser.setAttribute("remoteType", extension.remoteType);
        browser.setAttribute("maychangeremoteness", "true");
      }
      const page_box = () => anchor.getBoundingClientRect();
      let height = FIRST_HEIGHT_PX;
      const first = box_for(place_name, page_box(), height);
      browser.style.width = `${first.width}px`;
      browser.style.height = `${first.height}px`;
      popup_set.appendChild(panel);
      strip_panel_frame(panel);

      // The line sits where a web page's line does: the bottom grows upward with the list, the top and the center card grow downward.
      const place = () => {
        const at = box_for(place_name, page_box(), height);
        height = at.height;
        browser.style.width = `${at.width}px`;
        browser.style.height = `${height}px`;
        if (panel.state === "open" || panel.state === "showing") panel.moveToAnchor(anchor, "overlap", at.left, at.top);
      };
      // Firefox's own popup content script measures the page and sends this, as for a toolbar popup. The page is DesertFox's, but the number is read as foreign input.
      const on_resized = ({ data }) => {
        const asked = data?.height;
        if (typeof asked !== "number" || !Number.isFinite(asked) || asked <= 0) return;
        height = Math.ceil(asked);
        place();
      };
      // The page sets this title once its line holds its key handler. Only then does Escape go to the page, which closes the panel itself (vim mode needs the key). Before that Escape closes the panel, so a page that never starts cannot trap the user.
      const on_title = () => {
        if (browser.contentTitle !== READY_TITLE) return;
        panel.setAttribute("ignorekeys", "true");
        // No hold outlives a ready page: a page that got no keys to run, as when the background lost its record, would otherwise miss the keys typed until the time limit.
        held.end();
      };
      const close = () => {
        if (panel.state !== "closed") panel.hidePopup();
      };
      const on_tab_select = () => close();
      // The line belongs to the page it opened over, so a load in that tab ends it. A move within the page (a fragment, pushState) does not.
      const on_location = {
        onLocationChange(browser, progress, _request, _location, flags) {
          if (browser === opener && progress.isTopLevel && !(flags & Components.interfaces.nsIWebProgressListener.LOCATION_CHANGE_SAME_DOCUMENT)) close();
        },
      };
      const on_window_close = (event) => {
        // The page's `window.close()`: Enter and Escape end the line this way.
        event.preventDefault();
        close();
      };
      win.gBrowser.tabContainer.addEventListener("TabSelect", on_tab_select);
      win.gBrowser.addTabsProgressListener(on_location);
      browser.addEventListener("DOMWindowClose", on_window_close, true);
      browser.addEventListener("pagetitlechanged", on_title);
      // Firefox gives a new page no key for its first 100 ms and 3 frames, and the panel loads a new page each time, so the hold goes on over the shown panel until the page asks.
      let shown = false;
      const is_for_line = ({ originalTarget, target }) => {
        const element = originalTarget ?? target;
        return !shown || element === browser || element === doc.documentElement || element?.ownerDocument?.defaultView?.browsingContext?.embedderElement === browser;
      };
      const held = core.claim_line_keys(win, { from: devtools_window, on_escape: close, keeps: is_for_line });
      open_panels.set(win, { key, close, held });
      panel.addEventListener(
        "popuphidden",
        () => {
          open_panels.delete(win);
          held.end();
          win.gBrowser.tabContainer.removeEventListener("TabSelect", on_tab_select);
          win.gBrowser.removeTabsProgressListener(on_location);
          browser.removeEventListener("DOMWindowClose", on_window_close, true);
          browser.removeEventListener("pagetitlechanged", on_title);
          browser.messageManager?.removeMessageListener(RESIZED_MESSAGE, on_resized);
          panel.removeAttribute("ignorekeys");
          panel.remove();
          // Back to the DevTools window, after a run too, unless the focus left this window meanwhile.
          if (devtools_window) {
            if (devtools_window.closed || Services.focus?.activeWindow !== win) return;
            devtools_window.focus();
            if (focus_before) give_back_focus(devtools_window, focus_before);
            return;
          }
          // The focus goes back only while the tab the line opened over is still the one shown.
          if (win.gBrowser.selectedBrowser !== opener || opener_tab.closing) return;
          if (focus_before && give_back_focus(win, focus_before)) return;
          opener.focus();
        },
        { once: true },
      );
      const load = () => {
        // The steps of ExtensionPopups' createBrowser for a popup with an address.
        ExtensionParent.apiManager.emit("extension-browser-inserted", browser);
        browser.messageManager.addMessageListener(RESIZED_MESSAGE, on_resized);
        browser.messageManager.loadFrameScript(BROWSER_CONTENT_SCRIPT, false, true);
        browser.messageManager.sendAsyncMessage("Extension:InitBrowser", { allowScriptsToClose: true, fixedWidth: true, maxWidth: 10000, maxHeight: 10000, stylesheets: [] });
        browser.fixupAndLoadURIString(`${extension.baseURI.resolve(PAGE)}?panel=${key}`, { triggeringPrincipal: extension.principal });
      };
      const load_or_close = () => {
        try {
          load();
        } catch (error) {
          core.log_once(`the command line page did not load: ${error}`);
          load_failed = true;
          close();
        }
      };
      // The frame loader exists only after this event, and its message manager one microtask later.
      if (extension.remote) browser.addEventListener("XULFrameLoaderCreated", () => void Promise.resolve().then(load_or_close), { once: true });
      panel.addEventListener(
        "popupshown",
        () => {
          // Appended only now: a remote browser appended before `openPopup` crashed the parent process.
          panel.appendChild(browser);
          if (!extension.remote) load_or_close();
          // The page's input takes the focus from the browser, which must have it first.
          browser.focus();
          shown = true;
        },
        { once: true },
      );
      panel.openPopup(anchor, { position: "overlap", x: first.left, y: first.top });
      return { ok: true, value: JSON.stringify({ key }) };
    }

    // A window raised from another one turns active a moment later (measured), and the line's input takes the focus only in the active window. False when it never did.
    function bring_forward(win) {
      win.focus();
      if (Services.focus?.activeWindow === win) return Promise.resolve(true);
      return new Promise((resolve) => {
        const settle = (active) => {
          win.removeEventListener("activate", on_activate);
          win.clearTimeout(timer);
          resolve(active);
        };
        const on_activate = () => settle(true);
        const timer = win.setTimeout(() => settle(false), ACTIVATE_WAIT_MS);
        win.addEventListener("activate", on_activate);
      });
    }

    // The element that had the focus, if it is still in a live document. The window and its document come first, since a DevTools window or a toolbox tab holds the focus apart from the page.
    function give_back_focus(win, element) {
      try {
        if (win.closed || !element.isConnected) return false;
        element.ownerDocument.defaultView.focus();
        element.focus();
        return true;
      } catch (error) {
        core.log_once(`the focus did not return to DevTools: ${error}`);
        return false;
      }
    }

    core.register_kind("cmdline_panel.open", async ({ tab_id, strip, place }) => {
      // Foreign input: only a name of the list counts.
      const place_name = typeof place === "string" && PLACES.includes(place) ? place : "bottom";
      const found = window_selecting(tab_id);
      if (!found) return { ok: false, error: "The tab that asked is no longer selected" };
      // The pref, DesertFox running, private window access and the toolbar switch, as for a key.
      const { win, tab, devtools, devtools_window } = found;
      if (!core.may_act(win)) return { ok: false, error: "The browser module may not act in this window" };
      const extension = ExtensionParent.GlobalManager.getExtension(EXTENSION_ID);
      if (!extension) return { ok: false, error: "DesertFox is not running" };
      // An ok with the key of a page that never loads: a refusal would make the extension open the address bar or show a notice.
      const cancelled_reply = () => ({ ok: true, value: JSON.stringify({ key: new_panel_key() }) });
      if (core.take_cancelled_line(devtools_window ?? win)) return cancelled_reply();
      if (!devtools_window) return open(win, extension, devtools, undefined, strip === 1, place_name);
      // The keys still go to the DevTools window until the browser window is active, and its own hold would end as it loses the focus.
      let cancelled = false;
      const held = core.claim_line_keys(win, { from: devtools_window, on_escape: () => (cancelled = true) });
      const active = await bring_forward(win);
      if (cancelled) {
        if (!devtools_window.closed) devtools_window.focus();
        return cancelled_reply();
      }
      // The wait gave the user time to close the DevTools window, switch the tab or turn the module off.
      const still_asked = !devtools_window.closed && !win.closed && win.gBrowser.selectedTab === tab && core.may_act(win);
      const opened = !active ? { ok: false, error: "The browser window did not take the focus" } : still_asked ? open(win, extension, devtools, devtools_window, false, place_name) : { ok: false, error: "The tab that asked is no longer selected" };
      if (!opened.ok) held.end();
      if (!opened.ok && !devtools_window.closed) devtools_window.focus();
      return opened;
    });
    // Only the page of an open panel knows the panel's key, and the hold gives its keys once.
    core.register_kind("cmdline_panel.take_keys", ({ panel }) => {
      const asked = [...open_panels.values()].find(({ key }) => key === panel);
      return asked ? { ok: true, value: asked.held.take().join(" ") } : { ok: false, error: "That command line is not open" };
    });
    core.on_shut_down(() => {
      for (const { close } of [...open_panels.values()]) close();
    });
  }
})(this);
