// DesertFox browser module, the context menu: it answers `context_menu.open { tab_id, frame_id, x, y }` by opening Firefox's own context menu at a point of a web page, as a right click does. See docs/design/browser_module.md, "The context menu".
// The point is in CSS px of the frame's own viewport, and the module sends the event in the process that holds that frame. A frame of another site runs in a process of its own, where no frame script of the tab runs, so the module loads a small process script into every content process.
// The event comes from the frame's own window, never from the chrome window: the chrome window's event reaches only the top document's process, which then fires it at the frame element and never into the frame, so the menu would show the top page's items.
// No selector, address or code crosses. The process script's reply is foreign input and is read as one of the fixed words of `ANSWERS`, and only from the process that holds the frame.
// In a window it asks the core to load it into the core sandbox, where it registers its kind once per process.

(function desertfox_browser_module_context_menu(scope) {
  "use strict";
  const core = Services.desertfox_browser_module;
  if (typeof core !== "object" || core === null) return;
  if (typeof scope.gBrowser === "object" && scope.gBrowser !== null) {
    try {
      core.adopt(Components.stack.filename.split(" -> ").pop());
    } catch (error) {
      Components.utils.reportError(`DesertFox browser module: the context menu feature failed to load: ${error}`);
    }
    return;
  }
  // A failed start must not reach the core's `adopt`, which would turn the whole module off. The part stays off in the hello instead, so the extension sends no request.
  try {
    start(core);
  } catch (error) {
    core.log_once(`the context menu feature is off for this session: ${error}`);
  }

  function start(core) {
    const MESSAGE_PREFIX = "desertfox-browser-module:context-menu-";
    const REPLY_MS = 1000;
    // The process stops 100 ms before the parent gives up, so an answer still in flight cannot follow a menu that opens after the refusal.
    const DEADLINE_MARGIN_MS = 100;
    // DesertFox's own pages (the new tab, help) take the menu too. Every other add-on's page stays refused.
    const EXTENSION_ID = "desertfox@uhs-robert";
    const { setTimeout, clearTimeout } = ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs");
    const { ExtensionParent } = ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs");

    const refuse = (error) => ({ ok: false, error });
    // The words the process script may answer with, each with the text the extension sees. Anything else reads as no answer.
    const ANSWERS = {
      sent: undefined,
      gone: "The frame is gone",
      changed: "The frame changed",
      outside: "The point is outside the frame",
      protected: "Firefox protects this page",
      failed: "Firefox did not take the event",
    };
    const is_browser_window = (win) => !!win && !win.closed && win.document?.documentElement?.getAttribute("windowtype") === "navigator:browser" && !!win.gBrowser;
    const is_protected = (principal) => !principal || principal.isSystemPrincipal !== false || (!!principal.addonId && principal.addonId !== EXTENSION_ID);
    const browsing_context_class = () => Components.utils.getGlobalForObject(Services).BrowsingContext;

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

    // The frame of the selected tab the request names, with the document it shows now, or the refusal. Frame 0 is the tab's top frame, any other id must belong to this tab's tree.
    function frame_of(tab_id, frame_id) {
      const found = window_of(tab_id);
      if (!found) return refuse("The tab that asked is gone");
      const { win, tab } = found;
      if (!core.may_act(win)) return refuse("The browser module may not act in this window");
      // A menu opens over the tab the user sees, so a late request never opens one over another tab.
      if (win.gBrowser.selectedTab !== tab) return refuse("The tab that asked is no longer selected");
      const top = tab.linkedBrowser.browsingContext;
      const context = frame_id === 0 ? top : browsing_context_class()?.get(frame_id);
      if (!top || !context || context.isDiscarded || context.top !== top) return refuse(ANSWERS.gone);
      const global = context.currentWindowGlobal;
      if (!global) return refuse(ANSWERS.changed);
      if (is_protected(global.documentPrincipal)) return refuse(ANSWERS.protected);
      return { ok: true, context_id: context.id, inner: global.innerWindowId, pid: global.domProcess?.osPid };
    }

    // The process script's answers, each waiting for one request. Only the process that holds the frame answers, so a request that nobody holds ends at its timer.
    const awaiting = new Map();
    let next_request = 1;
    const is_record = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

    function ask_processes(frame, x, y) {
      const { context_id, inner, pid } = frame;
      const req = next_request++;
      return new Promise((resolve) => {
        const settle = (word) => {
          if (!awaiting.delete(req)) return;
          clearTimeout(timer);
          resolve(word);
        };
        const timer = setTimeout(() => settle(undefined), REPLY_MS);
        awaiting.set(req, { settle, pid });
        try {
          Services.ppmm.broadcastAsyncMessage(MESSAGE_PREFIX + "open", { req, context_id, inner, x, y, until: Date.now() + REPLY_MS - DEADLINE_MARGIN_MS });
        } catch (_) {
          settle(undefined);
        }
      });
    }

    const reply_listener = (message) => {
      try {
        const { data } = message;
        if (!is_record(data) || typeof data.word !== "string") return;
        const asked = awaiting.get(data.req);
        // Only the process that holds the frame may answer for it.
        if (asked && message.target?.osPid === asked.pid) asked.settle(data.word);
      } catch (error) {
        core.log_once(`a context menu reply was dropped after an error: ${error}`);
      }
    };
    // The listener comes after the calls that can throw, so a start that fails leaves nothing registered.
    core.add_process_script(context_menu_process_script);
    Services.ppmm.addMessageListener(MESSAGE_PREFIX + "done", reply_listener);
    core.on_shut_down(() => {
      Services.ppmm.removeMessageListener(MESSAGE_PREFIX + "done", reply_listener);
      for (const asked of [...awaiting.values()]) asked.settle(undefined);
    });

    core.register_kind("context_menu.open", async ({ tab_id, frame_id, x, y }) => {
      const frame = frame_of(tab_id, frame_id);
      if (!frame.ok) return frame;
      const word = await ask_processes(frame, x, y);
      if (word === undefined) {
        // A frame that moved to another process has no holder left to answer, which is a change and no silence.
        const now = browsing_context_class()?.get(frame.context_id)?.currentWindowGlobal?.innerWindowId;
        return refuse(now !== frame.inner ? ANSWERS.changed : "The frame gave no answer");
      }
      if (!Object.hasOwn(ANSWERS, word)) return refuse("The frame gave no answer");
      return word === "sent" ? { ok: true } : refuse(ANSWERS[word]);
    });
    core.set_hello_flag("context-menu", true);
  }

  // Runs in every content process. It answers one message, and only in the process that holds the frame: `docShell` is null for a frame of another process. It runs no page code and sends no text or address.
  function context_menu_process_script() {
    const MESSAGE_PREFIX = "desertfox-browser-module:context-menu-";
    const ENABLED_PREF = "desertfox.browser_module.enabled";
    const EXTENSION_ID = "desertfox@uhs-robert";
    const manager = Services.cpmm;
    manager.addMessageListener(MESSAGE_PREFIX + "open", (message) => {
      let req;
      let holds_frame = false;
      try {
        if (!Services.prefs.getBoolPref(ENABLED_PREF, false)) return;
        const data = message?.data;
        const { context_id, inner, x, y, until } = data ?? {};
        req = data?.req;
        if (![req, context_id, inner].every(Number.isSafeInteger) || ![x, y, until].every(Number.isFinite)) return;
        // The parent has given up on a request past its deadline, so a page that held this process busy never gets a late menu.
        if (Date.now() > until) return;
        const win = BrowsingContext.get(context_id)?.docShell?.domWindow;
        // Not this process, or the frame left it.
        if (!win) return;
        holds_frame = true;
        const answer = (word) => manager.sendAsyncMessage(MESSAGE_PREFIX + "done", { req, word });
        if (win.windowGlobalChild?.innerWindowId !== inner) return answer("changed");
        const principal = win.document?.nodePrincipal;
        if (!principal || principal.isSystemPrincipal !== false || (principal.addonId && principal.addonId !== EXTENSION_ID)) return answer("protected");
        // The frame's own layout viewport in CSS px, so the check holds at any page zoom.
        if (x < 0 || y < 0 || x >= win.innerWidth || y >= win.innerHeight) return answer("outside");
        if (typeof win.synthesizeMouseEvent !== "function") return answer("failed");
        win.synthesizeMouseEvent("contextmenu", x, y, { button: 2, buttons: 0, clickCount: 1, modifiers: 0 }, { isDOMEventSynthesized: false, isWidgetEventSynthesized: false });
        answer("sent");
      } catch (_) {
        try {
          if (holds_frame) manager.sendAsyncMessage(MESSAGE_PREFIX + "done", { req, word: "failed" });
        } catch (__) {
          // The process is going away.
        }
      }
    });
  }
})(this);
