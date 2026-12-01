// DesertFox browser module, the page box: it answers `page_box.read { tab_id }` with the size of a page where DesertFox's own page code does not run, for `pC`. See docs/design/browser_module.md, "Full-page screenshots on locked pages".
// The reply value is JSON text of four numbers, the rect of the whole page in CSS px of the top document. No text, address or selector crosses, and the module draws no image: the extension captures through Firefox's own `captureTab`.
// A page in the parent process (about:robots) is read here. A page in a content process has no window in the parent, so the module asks its own small frame script. The reply is foreign input.
// In a window it asks the core to load it into the core sandbox, where it registers its kind once per process.

(function desertfox_browser_module_page_box(scope) {
  "use strict";
  const core = Services.desertfox_browser_module;
  if (typeof core !== "object" || core === null) return;
  if (typeof scope.gBrowser === "object" && scope.gBrowser !== null) {
    try {
      core.adopt(Components.stack.filename.split(" -> ").pop());
    } catch (error) {
      Components.utils.reportError(`DesertFox browser module: the page box feature failed to load: ${error}`);
    }
    return;
  }
  // A failed start must not reach the core's `adopt`, which would turn the whole module off. The feature stays off instead and pC refuses on these pages.
  try {
    start(core);
  } catch (error) {
    core.log_once(`the page box feature is off for this session: ${error}`);
  }

  function start(core) {
    const MESSAGE_PREFIX = "desertfox-browser-module:page-box-";
    const REPLY_MS = 1000;
    // Firefox lays out no page past this many CSS px. The extension keeps the same cap (src/shared/browser_module_page_box.ts, which a test holds equal).
    const MAX_PAGE_PX = 17895700;
    const { setTimeout, clearTimeout } = ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs");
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

    const is_protected = (principal) => !principal || principal.isSystemPrincipal !== false || !!principal.addonId;

    // about:logins and its import report can show passwords and logins.
    const LOGINS_ADDRESS = /^(?:view-source:)?about:logins/i;
    // The host of a web address, and of the page behind a view-source: or blob: address, after any user and password.
    const web_host_of = (address) => /^(?:view-source:|blob:)?https?:\/\/(?:[^/?#@]*@)?([^/?#:]*)/i.exec(address)?.[1]?.toLowerCase().replace(/\.$/, "");
    // The list is the content hints feature's. Without it no web page is known to be safe, so every one counts as sensitive.
    function on_account_host(address) {
      const host = web_host_of(address);
      if (host === undefined) return false;
      const excluded_host = core.content_pages?.()?.excluded_host;
      return typeof excluded_host !== "function" || excluded_host(host);
    }
    // Every address the document goes by, because an error page, the source view and the PDF viewer each keep the account page's address in another one of them. A sandboxed document has a null principal whose precursor is the site.
    function is_sensitive(browser, global) {
      const principal = global.documentPrincipal;
      const addresses = [global.documentURI?.spec, browser.currentURI?.spec, principal.spec, principal.precursorPrincipal?.spec].map((address) => String(address ?? ""));
      return addresses.some((address) => LOGINS_ADDRESS.test(address) || on_account_host(address));
    }

    // The page the request may read now, or the refusal. `inner` names its document.
    function readable_page(tab_id) {
      const found = window_of(tab_id);
      if (!found) return refuse("The tab that asked is gone");
      const { win, tab } = found;
      // The pref, DesertFox running, private window access and the toolbar switch, as for a key.
      if (!core.may_act(win)) return refuse("The browser module may not act in this window");
      // A late request never reads a page the user switched to.
      if (win.gBrowser.selectedTab !== tab) return refuse("The tab that asked is no longer selected");
      const browser = tab.linkedBrowser;
      const global = browser.browsingContext?.currentWindowGlobal;
      const inner = browser.innerWindowID;
      // The principal checked is the one of the document read.
      if (!global || global.innerWindowId !== inner) return refuse("The page is still changing");
      if (is_protected(global.documentPrincipal)) return refuse("Firefox protects this page");
      if (is_sensitive(browser, global)) return refuse("DesertFox takes no full-page screenshot of this page");
      return { ok: true, browser, inner };
    }

    // The page's rect as `get_page_rect` gives it (src/content/page/main.ts). The frame script holds the same function, because it is one stringified function that cannot import. A test holds the three equal.
    function page_rect_of(win) {
      const doc = win.document;
      const root = doc.scrollingElement ?? doc.documentElement;
      const { scrollWidth: width, scrollHeight: height } = root;
      // The page scrolls into negative x or y when its lines or their letters run from the right or the bottom. Firefox takes both from the body.
      const { direction, writingMode } = win.getComputedStyle(doc.body ?? root);
      const is_rtl = direction === "rtl";
      const is_vertical = !writingMode.startsWith("h");
      const from_right = is_vertical ? writingMode.endsWith("rl") : is_rtl;
      const from_bottom = is_vertical && is_rtl !== (writingMode === "sideways-lr");
      return [from_right ? root.clientWidth - width : 0, from_bottom ? root.clientHeight - height : 0, width, height];
    }

    // The reply value, or undefined for anything but four numbers that can be a place on a page.
    function value_of(rect) {
      if (!Array.isArray(rect) || rect.length !== 4) return undefined;
      const fits = (n) => typeof n === "number" && Number.isFinite(n) && Math.abs(n) <= MAX_PAGE_PX;
      if (!Array.from(rect).every(fits)) return undefined;
      const rounded = Array.from(rect, (n) => Math.round(n * 100) / 100);
      return rounded[2] > 0 && rounded[3] > 0 ? JSON.stringify(rounded) : undefined;
    }

    // The frame script's replies, each waiting for one browser and one document of it.
    const awaiting = new Map();
    let next_request = 1;
    const is_record = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

    function ask_frame_script(browser, inner) {
      const req = next_request++;
      return new Promise((resolve) => {
        const settle = (rect) => {
          if (!awaiting.delete(req)) return;
          clearTimeout(timer);
          resolve(rect);
        };
        const timer = setTimeout(() => settle(undefined), REPLY_MS);
        awaiting.set(req, { browser, inner, settle });
        try {
          browser.messageManager.sendAsyncMessage(MESSAGE_PREFIX + "read", { req, inner });
        } catch (_) {
          settle(undefined);
        }
      });
    }

    const reply_listener = (message) => {
      try {
        const { target, data } = message;
        if (!is_record(data)) return;
        const asked = awaiting.get(data.req);
        // Only the browser asked, for the document asked about and still shown there. A reply of any other sender or document is dropped and the wait runs on until its timer.
        if (!asked || asked.browser !== target || data.inner !== asked.inner || target.innerWindowID !== asked.inner) return;
        asked.settle(data.rect);
      } catch (error) {
        core.log_once(`a page box reply was dropped after an error: ${error}`);
      }
    };
    Services.mm.addMessageListener(MESSAGE_PREFIX + "rect", reply_listener);
    core.on_shut_down(() => {
      Services.mm.removeMessageListener(MESSAGE_PREFIX + "rect", reply_listener);
      for (const asked of [...awaiting.values()]) asked.settle(undefined);
    });
    core.add_frame_script(page_box_frame_script);

    function parent_rect(browser) {
      const win = browser.contentWindow;
      if (!win?.document || is_protected(win.document.nodePrincipal)) return undefined;
      try {
        return page_rect_of(win);
      } catch (_) {
        // A document with no root element.
        return undefined;
      }
    }

    core.register_kind("page_box.read", async ({ tab_id, session, id }) => {
      // The two args name the box of one hint target, which this module cannot read. The size of the page in its place is a wrong answer that the extension cannot tell apart.
      if (session !== undefined || id !== undefined) return refuse("This browser module reads no element box");
      const page = readable_page(tab_id);
      if (!page.ok) return page;
      const { browser, inner } = page;
      const rect = browser.isRemoteBrowser === true ? await ask_frame_script(browser, inner) : parent_rect(browser);
      // The user may have turned the module off, switched tabs or left the page while the frame script answered.
      const after = readable_page(tab_id);
      if (!after.ok) return after;
      if (after.browser !== browser || after.inner !== inner) return refuse("The page changed while it was read");
      const value = value_of(rect);
      return value === undefined ? refuse("The page gave no size") : { ok: true, value };
    });
  }

  // Runs in each tab, in the tab's process. It answers one message with four numbers. It runs no page code and sends no text or address.
  function page_box_frame_script() {
    const MESSAGE_PREFIX = "desertfox-browser-module:page-box-";
    const ENABLED_PREF = "desertfox.browser_module.enabled";
    function page_rect_of(win) {
      const doc = win.document;
      const root = doc.scrollingElement ?? doc.documentElement;
      const { scrollWidth: width, scrollHeight: height } = root;
      const { direction, writingMode } = win.getComputedStyle(doc.body ?? root);
      const is_rtl = direction === "rtl";
      const is_vertical = !writingMode.startsWith("h");
      const from_right = is_vertical ? writingMode.endsWith("rl") : is_rtl;
      const from_bottom = is_vertical && is_rtl !== (writingMode === "sideways-lr");
      return [from_right ? root.clientWidth - width : 0, from_bottom ? root.clientHeight - height : 0, width, height];
    }
    addMessageListener(MESSAGE_PREFIX + "read", (message) => {
      try {
        if (!Services.prefs.getBoolPref(ENABLED_PREF, false)) return;
        const { req, inner } = message?.data ?? {};
        // A message for a page that has left never reads the next one.
        if (!Number.isInteger(req) || !content?.document || content.windowGlobalChild.innerWindowId !== inner) return;
        sendAsyncMessage(MESSAGE_PREFIX + "rect", { req, inner, rect: page_rect_of(content) });
      } catch (_) {
        // No reply: the parent times out and refuses.
      }
    });
  }
})(this);
