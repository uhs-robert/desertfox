// DesertFox browser module, the chatbot page: the web page that Firefox's AI chatbot sidebar shows. It answers `chat_page.find`, `chat_page.load` and `chat_page.caret`. See docs/design/browser_module.md, "The AI chatbot's page".
// Firefox runs DesertFox's `content.js` there itself, as on any web page, so the module makes no sandbox and starts no second copy. The page is in no tab, so `tabs.executeScript` cannot load a bundle into it. The module asks Firefox to do that for the document it found.
// A request names a document by Firefox's id for it. The module never looks a page up by that id. It finds the chatbot's own <browser> in each window and compares the id with the document shown there.
//
// Two halves. In the core sandbox (one per parent process): the page rule, the loads and the caret's on and off. In each tab and the chatbot's <browser> (the frame script below): the one style sheet that hides the browser's caret.

(function desertfox_browser_module_chat_page(scope) {
  "use strict";
  const core = Services.desertfox_browser_module;
  if (typeof core !== "object" || core === null) return;
  if (typeof scope.gBrowser === "object" && scope.gBrowser !== null) {
    try {
      core.adopt(Components.stack.filename.split(" -> ").pop());
    } catch (error) {
      Components.utils.reportError(`DesertFox browser module: the chatbot page feature failed to load: ${error}`);
    }
    return;
  }
  // A failed start must not reach the core's `adopt`, which would turn the whole module off. The feature stays off instead and the hello never says `chat_page`.
  try {
    start(core, scope);
  } catch (error) {
    core.log_once(`the chatbot page feature is off for this session: ${error}`);
  }

  function start(core, sandbox) {
    const EXTENSION_ID = "desertfox@uhs-robert";
    const ENABLED_PREF = "desertfox.browser_module.enabled";
    // Copies of src/shared: the config snapshot's key (config/storage_keys.ts) and the version (browser_module_protocol.ts). test/browser_module/chat_page.test.ts keeps them equal.
    const CONFIG_SNAPSHOT_KEY = "desertfox_browser_module_snapshot_config";
    const PROTOCOL_VERSION = 1;
    const CARET_MESSAGE = "desertfox-browser-module:chat-caret";
    const CARET_CLEAR_MESSAGE = "desertfox-browser-module:chat-caret-clear";
    const CHAT_PANEL_ID = "viewGenaiChatSidebar";
    const CHAT_PANEL_ADDRESS = "chrome://browser/content/genai/chat.html";
    // One document loads each bundle once at most, and vim mode hides the caret once per field it enters.
    const RATE_WINDOW_MS = 10000;
    const MAX_REQUESTS_PER_WINDOW = 100;

    const { ExtensionParent } = ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs");
    const { ExtensionDocumentId } = ChromeUtils.importESModule("resource://gre/modules/ExtensionDocumentId.sys.mjs");
    const { extensionStorageSession } = ChromeUtils.importESModule("resource://gre/modules/ExtensionStorage.sys.mjs");
    const { PrivateBrowsingUtils } = ChromeUtils.importESModule("resource://gre/modules/PrivateBrowsingUtils.sys.mjs");

    const refuse = (error) => ({ ok: false, error });
    const NOT_THE_CHAT = "This is not the AI chatbot's page";
    const NOT_LOADED = "The bundle did not load";
    const is_record = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
    const desertfox = () => ExtensionParent.GlobalManager.getExtension(EXTENSION_ID);

    // The `browser_module_pages` setting, which the extension writes to the config snapshot. A snapshot of another protocol version counts as off.
    function pages_on(extension) {
      const holder = extension && extensionStorageSession.get(extension, [CONFIG_SNAPSHOT_KEY])[CONFIG_SNAPSHOT_KEY];
      const config = typeof holder?.deserialize === "function" ? holder.deserialize(sandbox, true) : holder;
      if (!is_record(config) || config.v !== PROTOCOL_VERSION || !is_record(config.value)) return false;
      return config.value.settings?.browser_module === true && config.value.settings.browser_module_pages === true;
    }

    // A web content process. "privilegedmozilla" stays out: Firefox runs no content script there.
    const is_web_process = (type) => typeof type === "string" && (type === "web" || /^web[A-Za-z+]*=/.test(type));
    const WEB_ADDRESS = /^https?:\/\//i;

    // The top document of the chatbot's <browser> when it is a web page a content script may run on, else undefined. The account and Sync hosts stay out, and so does every page while the content hints feature, which holds that list, did not load.
    // The address of the chosen provider is no test, because a sign-in leads through other sites in the same <browser>.
    function web_document_of(browser) {
      if (browser.getAttribute("type") !== "content" || browser.isRemoteBrowser !== true || !is_web_process(browser.remoteType)) return undefined;
      const global = browser.browsingContext?.currentWindowGlobal;
      const principal = global?.documentPrincipal;
      if (!principal || principal.isSystemPrincipal || principal.isContentPrincipal !== true || principal.addonId) return undefined;
      if (!(principal.schemeIs("http") || principal.schemeIs("https")) || !WEB_ADDRESS.test(global.documentURI?.spec ?? "")) return undefined;
      const excluded_host = core.content_pages?.()?.excluded_host;
      if (typeof excluded_host !== "function" || excluded_host(String(principal.asciiHost).toLowerCase().replace(/\.$/, ""))) return undefined;
      return global;
    }

    // The <browser> elements Firefox's chatbot panel holds in `win`: one while the panel shows, none otherwise.
    function chat_browsers_of(win) {
      const sidebar = win.SidebarController;
      if (!sidebar?.isOpen || sidebar.currentID !== CHAT_PANEL_ID) return [];
      const panel = sidebar.browser?.contentDocument;
      if (panel?.documentURI !== CHAT_PANEL_ADDRESS || panel.nodePrincipal?.isSystemPrincipal !== true) return [];
      return [...panel.querySelectorAll("#browser-container > browser")];
    }

    // Where the chatbot shows the document of this id now, as { win, browser, global }, or undefined.
    function shown_chat(document_id) {
      for (const win of Services.wm.getEnumerator("navigator:browser")) {
        if (!win || win.closed || !win.gBrowser) continue;
        for (const browser of chat_browsers_of(win)) {
          const global = web_document_of(browser);
          if (global && String(ExtensionDocumentId.getDocumentId(global.innerWindowId)).toLowerCase() === document_id.toLowerCase()) return { win, browser, global };
        }
      }
      return undefined;
    }

    let recent_requests = [];
    function over_rate() {
      const now = ChromeUtils.now();
      recent_requests = recent_requests.filter((at) => now - at < RATE_WINDOW_MS);
      if (recent_requests.length >= MAX_REQUESTS_PER_WINDOW) return true;
      recent_requests.push(now);
      return false;
    }

    // The chatbot page a request may act on now, as `shown_chat` gives it with the running DesertFox, or { error }. Read again for each request.
    function usable_chat(document_id) {
      if (over_rate()) return { error: "Too many requests for the chatbot page at once" };
      const extension = desertfox();
      if (!pages_on(extension)) return { error: "DesertFox's page code is off here" };
      const chat = shown_chat(document_id);
      if (!chat) return { error: NOT_THE_CHAT };
      // The pref, DesertFox running, private window access and the toolbar switch, as for a key.
      if (!core.may_act(chat.win)) return { error: "The browser module may not act in this window" };
      return { ...chat, extension, is_private: PrivateBrowsingUtils.isBrowserPrivate(chat.browser) };
    }

    core.register_kind("chat_page.find", ({ document }) => {
      const { error, win, browser, is_private } = usable_chat(document);
      if (error) return refuse(error);
      const window_id = ExtensionParent.apiManager.global.windowTracker.getId(win);
      return { ok: true, value: JSON.stringify({ surface: browser.browserId, window_id, private: is_private }) };
    });

    // The loads of each document the chatbot's <browser> holds, by bundle name, so a request that repeats after a lost reply never runs a bundle twice. Back restores a document from the back-forward cache with its bundles still loaded, so the record of a document that left stays while the document may come back.
    // A record goes when its document is closed, when DesertFox reloads, and past MAX_DOCUMENT_RECORDS per <browser>, the least recently used first. Firefox keeps at most 8 pages in the cache, so a document that outlives its record has been dropped by Firefox too.
    const MAX_DOCUMENT_RECORDS = 8;
    const records_of = new WeakMap();
    function loads_in({ browser, global, extension }) {
      let records = records_of.get(browser);
      if (!records) records_of.set(browser, (records = new Map()));
      for (const [inner, record] of records) if (record.extension !== extension || record.global.isClosed === true) records.delete(inner);
      const inner = global.innerWindowId;
      const record = records.get(inner) ?? { extension, global, loads: new Map() };
      // Reinserted last, so the oldest use is first in line to go.
      records.delete(inner);
      records.set(inner, record);
      while (records.size > MAX_DOCUMENT_RECORDS) records.delete(records.keys().next().value);
      return record.loads;
    }

    // Firefox's own `tabs.executeScript`, from the tab wrapper of the window's selected tab with the chatbot's browsing context in place of the tab's. Firefox then builds its message to the page's process itself and applies its own host and domain checks.
    // It reads the document in this same turn, so the page cannot change between the check and the load. It rejects when the document left before the script ran. It resolves, and says nothing more, when Firefox skipped the script: the page confirms that its bundle registered (`retry`).
    async function run_bundle({ win, browser, extension }, bundle) {
      const background = [...extension.views].find((view) => view.viewType === "background");
      const tab = extension.tabManager.getWrapper(win.gBrowser.selectedTab);
      if (!background || typeof tab?.executeScript !== "function") throw new Error("this Firefox has no such call");
      // A permission the user gave for the selected tab says nothing about the chatbot.
      const chat = Object.create(tab, { browsingContext: { value: browser.browsingContext }, hasActiveTabPermission: { value: false } });
      // The options `load_bundle` gives for a tab (src/background/browser_deps.ts), in the full form Firefox's schema would fill in.
      await chat.executeScript(background, { file: `${extension.baseURI.spec}${bundle}.js`, code: null, frameId: null, allFrames: false, matchAboutBlank: null, runAt: "document_start", cssOrigin: null });
    }

    // `retry` is the page's word that the answer was ok and the bundle registered nothing: Firefox skips a script whose document entered the back-forward cache while it compiled, and still resolves the call. The record of the bundle then goes, and the bundle runs again in the document that is shown now.
    core.register_kind("chat_page.load", ({ document, bundle, retry }) => {
      if (retry !== undefined && retry !== 0 && retry !== 1) return refuse("retry is 0 or 1");
      const chat = usable_chat(document);
      if (chat.error) return refuse(chat.error);
      const loads = loads_in(chat);
      if (retry === 1) loads.delete(bundle);
      if (!loads.has(bundle)) {
        const answer = run_bundle(chat, bundle).then(
          () => ({ ok: true }),
          (error) => {
            // The next request tries again.
            loads.delete(bundle);
            core.log_once(`a bundle did not load into the chatbot page: ${error?.message ?? error}`);
            return refuse(NOT_LOADED);
          },
        );
        loads.set(bundle, answer);
      }
      return loads.get(bundle);
    });

    // `ok` says the message went to the page's process, which drops it when the document left meanwhile.
    core.register_kind("chat_page.caret", ({ document, hidden }) => {
      if (hidden !== 0 && hidden !== 1) return refuse("hidden is 0 or 1");
      // The caret can always come back, with the setting off and past the rate too.
      const chat = hidden === 1 ? usable_chat(document) : (shown_chat(document) ?? { error: NOT_THE_CHAT });
      if (chat.error) return refuse(chat.error);
      chat.browser.messageManager.sendAsyncMessage(CARET_MESSAGE, { inner: chat.global.innerWindowId, hidden });
      return { ok: true };
    });

    // The page code that would ask for the caret back is gone or no longer heard, so every page gives the sheet back.
    const clear_carets = () => Services.mm.broadcastAsyncMessage(CARET_CLEAR_MESSAGE, {});
    const on_extension_shutdown = (_event, stopped) => stopped?.id === EXTENSION_ID && clear_carets();
    const module_on = () => {
      try {
        return Services.prefs.getBoolPref(ENABLED_PREF, false);
      } catch (_) {
        return false;
      }
    };
    const on_pref_change = () => !module_on() && clear_carets();
    ExtensionParent.apiManager.on("shutdown", on_extension_shutdown);
    Services.prefs.addObserver(ENABLED_PREF, on_pref_change);
    core.watch_session([CONFIG_SNAPSHOT_KEY], () => {
      if (!pages_on(desertfox())) clear_carets();
    });
    core.on_shut_down(() => {
      ExtensionParent.apiManager.off("shutdown", on_extension_shutdown);
      Services.prefs.removeObserver(ENABLED_PREF, on_pref_change);
      clear_carets();
    });
    core.add_frame_script(chat_caret_frame_script);
    core.set_hello_flag("chat-page", true);
  }

  // Runs in each <browser>, in its page's process. Chrome sends the caret message only to the chatbot's.
  function chat_caret_frame_script() {
    const ENABLED_PREF = "desertfox.browser_module.enabled";
    const CARET_MESSAGE = "desertfox-browser-module:chat-caret";
    const CARET_CLEAR_MESSAGE = "desertfox-browser-module:chat-caret-clear";
    // The sheet of desertfox-locked-pages.js, with the reasons there. test/browser_module/chat_page.test.ts keeps the two equal.
    const FIELD_CARET_SHEET = `data:text/css;charset=utf-8,${encodeURIComponent("input:is([type=email i], [type=number i]):focus { caret-color: transparent !important; }")}`;

    // The documents whose page code wants the caret hidden, those in the back-forward cache too.
    let wants_hidden = new WeakSet();
    // The window that holds the sheet now.
    let sheet_window = null;
    const module_on = () => {
      try {
        return Services.prefs.getBoolPref(ENABLED_PREF, false);
      } catch (_) {
        return false;
      }
    };

    // Puts the sheet into `win` and takes it out of any other window. Firefox stacks a sheet that loads twice, so a window that has it keeps it.
    function move_sheet(win) {
      if (win === sheet_window) return;
      const before = sheet_window;
      sheet_window = win;
      try {
        before?.windowUtils.removeSheetUsingURIString(FIELD_CARET_SHEET, before.windowUtils.USER_SHEET);
      } catch (_) {
        // A dead window took its sheets with it.
      }
      try {
        win?.windowUtils.loadSheetUsingURIString(FIELD_CARET_SHEET, win.windowUtils.USER_SHEET);
      } catch (_) {
        sheet_window = null;
      }
    }
    const apply = () => move_sheet(module_on() && wants_hidden.has(content.document) ? content : null);

    addMessageListener(CARET_MESSAGE, ({ data }) => {
      if (!content || content.windowGlobalChild?.innerWindowId !== data.inner) return;
      if (data.hidden === 1) wants_hidden.add(content.document);
      else wants_hidden.delete(content.document);
      apply();
    });
    addMessageListener(CARET_CLEAR_MESSAGE, () => {
      wants_hidden = new WeakSet();
      move_sheet(null);
    });
    const is_top_document = (event) => !!content && event.target === content.document;
    // A page in the back-forward cache holds no sheet. Back gives it again while vim mode still draws its caret there.
    addEventListener("pagehide", (event) => is_top_document(event) && move_sheet(null), true);
    addEventListener("pageshow", (event) => event.persisted && is_top_document(event) && apply(), true);
  }
})(this);
