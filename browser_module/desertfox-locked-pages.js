// DesertFox browser module, the locked pages feature: DesertFox's own page code (`content.js` and the bundles) in the PDF viewer, Reader View, view-source:, the JSON viewer, a blob: page shown in its tab and another add-on's page in a tab or a sidebar panel, where no content script runs. See docs/design/browser_module.md.
// Chrome only carries the page code's messages. It hands the JSON text of each one on as it came and never parses it, so no message can pick an action, an address or a selector for chrome code.
// The code runs in a sandbox under the expanded principal [page, extension], as Firefox runs a content script, never under the system principal. Every other page, about:addons and about:preferences included, gets nothing. Chrome hints label a few of those themselves.
//
// Two halves. In the core sandbox (one per parent process): the attach rule, the page calls through the core's `send`, the pushes through `register_kind`, and the snapshots through `watch_session`.
// In each tab (the frame script below): the sandbox, the files it loads from the extension, and the transport the shim (src/content/locked_shim.ts) takes as `desertfox_locked_transport`.

(function desertfox_browser_module_locked_pages(scope) {
  "use strict";
  const core = Services.desertfox_browser_module;
  if (typeof core !== "object" || core === null) return;
  if (typeof scope.gBrowser === "object" && scope.gBrowser !== null) {
    try {
      core.adopt(Components.stack.filename.split(" -> ").pop());
    } catch (error) {
      Components.utils.reportError(`DesertFox browser module: the locked pages feature failed to load: ${error}`);
    }
    return;
  }
  // In the sandbox an error goes on to the core's `adopt`, which turns the module off for the session.
  define(core, scope);

  function define(core, sandbox) {
    // Copies of src/shared: the snapshot keys (config/storage_keys.ts) and the version (browser_module_protocol.ts). test/browser_module/locked_pages.test.ts keeps them equal.
    const EXTENSION_ID = "desertfox@uhs-robert";
    const PROTOCOL_VERSION = 1;
    const SNAPSHOT_KEYS = {
      keymap: "desertfox_browser_module_snapshot_keymap",
      config: "desertfox_browser_module_snapshot_config",
      theme: "desertfox_browser_module_snapshot_theme",
      which_key: "desertfox_browser_module_snapshot_which_key",
    };
    const ENABLED_PREF = "desertfox.browser_module.enabled";
    const MESSAGE = {
      attach: "desertfox-browser-module:locked-attach",
      attached: "desertfox-browser-module:locked-attached",
      detach: "desertfox-browser-module:locked-detach",
      gone: "desertfox-browser-module:locked-gone",
      call: "desertfox-browser-module:locked-call",
      answer: "desertfox-browser-module:locked-answer",
      push: "desertfox-browser-module:locked-push",
      push_answer: "desertfox-browser-module:locked-push-answer",
      snapshot: "desertfox-browser-module:locked-snapshot",
      ask: "desertfox-browser-module:locked-ask",
      escape: "desertfox-browser-module:locked-escape",
    };
    const WENT_AWAY = "the page went away";
    // A leak backstop for a page call whose reply was lost, not a timeout: a call can wait on the user (a prompt, a hint pick, a macro replay), so the bound is long. A push has none, because every teardown path settles it.
    const ANSWER_DEADLINE_MS = 30 * 60 * 1000;
    const NO_ANSWER = "no answer came";

    const { setTimeout, clearTimeout } = ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs");
    const { ExtensionParent } = ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs");
    const { extensionStorageSession } = ChromeUtils.importESModule("resource://gre/modules/ExtensionStorage.sys.mjs");
    const { PrivateBrowsingUtils } = ChromeUtils.importESModule("resource://gre/modules/PrivateBrowsingUtils.sys.mjs");

    const desertfox = () => ExtensionParent.GlobalManager.getExtension(EXTENSION_ID);
    const tab_tracker = () => ExtensionParent.apiManager.global.tabTracker;
    const chrome_global = () => Components.utils.getGlobalForObject(Services);
    const is_record = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
    const module_on = () => {
      try {
        return Services.prefs.getBoolPref(ENABLED_PREF, false);
      } catch (_) {
        return false;
      }
    };

    // Each attach of page code to a document, by its tab's or panel's `browserId`. A tab moved to another window keeps that id under a new <browser>, and no element of a closed window stays held. The id is the page call's `document_id`: one per attach, never reused in the session, so a call from a document a load left is refused and a page Back restores from the cache attaches again.
    const attached = new Map();
    let last_attach_id = 0;
    // The pushes on their way to a page, by push id: the core's reply waits on `resolve`.
    const pushes = new Map();
    let last_push_id = 0;
    // One mark per extension object in this session. A page in the back-forward cache comes back only under the mark it started with, so Back never revives the code of a DesertFox that reloaded or updated since.
    const marks = new WeakMap();
    let last_mark = 0;
    const mark_of = (extension) => marks.get(extension) ?? (marks.set(extension, ++last_mark), last_mark);
    // The core shut down for the session: nothing attaches again.
    let stopped = false;

    const session_value = (extension, key) => {
      const holder = extensionStorageSession.get(extension, [key])[key];
      return typeof holder?.deserialize === "function" ? holder.deserialize(sandbox, true) : holder;
    };
    const snapshots_of = (extension) => Object.fromEntries(Object.entries(SNAPSHOT_KEYS).map(([part, key]) => [part, session_value(extension, key)]));

    const settings_of = (config) => (is_record(config) && config.v === PROTOCOL_VERSION && is_record(config.value) && is_record(config.value.settings) ? config.value.settings : {});

    // The `browser_module_pages` setting, as the extension's config snapshot says. The extension writes the snapshots only while it is on, and removes them when it goes off. A snapshot of another protocol version counts as off, so a mismatched extension gets no page code.
    function pages_on(extension, config = session_value(extension, SNAPSHOT_KEYS.config)) {
      if (stopped || !module_on() || !extension) return false;
      const settings = settings_of(config);
      return settings.browser_module === true && settings.browser_module_pages === true && session_value(extension, SNAPSHOT_KEYS.keymap)?.v === PROTOCOL_VERSION;
    }

    // Whether page code runs on a page of `kind` now. A page of another add-on also needs the `browser_module_addons` setting, which an older extension never writes.
    function kind_on(kind, extension, config = session_value(extension, SNAPSHOT_KEYS.config)) {
      return kind !== undefined && pages_on(extension, config) && (kind !== "addon" || settings_of(config).browser_module_addons === true);
    }

    // A sidebar panel of another add-on is a surface: it has no tab, and the extension names it by its `browserId`. Firefox shows it in a <browser> of its own inside the sidebar's document, and no page code changes either of these two.
    const SIDEBAR_KIND = 1;
    const PANEL_BROWSER_ID = "webext-panels-browser";
    const window_of = (browser) => browser.browsingContext?.topChromeWindow;
    function is_sidebar_panel(browser) {
      if (browser.id !== PANEL_BROWSER_ID || browser.getAttribute?.("webextension-view-type") !== "sidebar") return false;
      const shown = window_of(browser)?.SidebarController?.browser?.contentDocument;
      return !!shown && browser.ownerDocument === shown;
    }
    // A toolbar or address bar popup of another add-on is the other surface. Firefox shows it in a remote <browser> inside a <panel> of the window's own document.
    const POPUP_KIND = 2;
    const SURFACE_NAMES = { [SIDEBAR_KIND]: "sidebar", [POPUP_KIND]: "popup" };
    const panel_of_popup = (browser) => browser.closest?.("panel") ?? undefined;
    // DesertFox's own command line panel builds its <browser> as a popup too (desertfox-cmdline-panel.js). It holds DesertFox's own page, which must never get page code.
    const CMDLINE_PANEL_ID = "desertfox-cmdline-panel";
    function is_popup(browser) {
      if (browser.getAttribute?.("webextension-view-type") !== "popup" || !browser.isRemoteBrowser) return false;
      const win = window_of(browser);
      const panel = panel_of_popup(browser);
      return !!win && browser.ownerDocument === win.document && panel !== undefined && panel.id !== CMDLINE_PANEL_ID;
    }
    const surface_kind_of = (browser) => (is_sidebar_panel(browser) ? SIDEBAR_KIND : is_popup(browser) ? POPUP_KIND : undefined);
    // The <browser> that shows the surface of this id now, as the kind it attached as, or undefined once it hid.
    function surface_element(browser_id) {
      const element = chrome_global().BrowsingContext?.getCurrentTopByBrowserId(browser_id)?.embedderElement;
      const kind = attached.get(browser_id)?.surface_kind;
      return element?.browserId === browser_id && kind !== undefined && surface_kind_of(element) === kind ? element : undefined;
    }
    // Whether the extension takes calls of a kind of surface. An older one names no kind.
    const surface_on = (surface_kind, extension, config = session_value(extension, SNAPSHOT_KEYS.config)) => kind_on("addon", extension, config) && Array.isArray(config.surfaces) && config.surfaces.includes(SURFACE_NAMES[surface_kind]);
    const attach_on = (attach) => (attach.surface_kind === undefined ? kind_on(attach.kind, attach.extension) : surface_on(attach.surface_kind, attach.extension));

    // The JSON viewer's own principal. A page of any address can show it, so the address is no test for it.
    const JSON_VIEWER_PRINCIPAL = "resource://devtools/client/jsonview/";
    // view-source: of a web or file page carries that page's origin. view-source: of another extension's page has an empty addonId, so only these sources count.
    const VIEW_SOURCE_OF_PAGE = /^view-source:(?:https?|file):/;
    // The JSON viewer also renders file: JSON. Any other document under its principal stays out.
    const JSON_VIEWER_DOCUMENT = /^(?:https?|file):/;
    // A blob: document carries the principal of the page that made it, so its address names that page's origin. blob:null (an opaque origin made it) and blob:moz-extension (an extension made it) stay out.
    const BLOB_OF_PAGE = /^blob:(?:https?|file):/;
    // The maker's principal, which a blob: of HTML carries. A blob: of JSON or a PDF shows under its viewer's principal instead: the JSON viewer's stays out, and the PDF viewer's is the "pdf" kind.
    const BLOB_MAKER_PRINCIPAL = /^(?:https?|file):/;

    // A page of another add-on, shown in its tab. DesertFox's own page counts only as the toolbar popup (`in_popup`): its tab pages load content.js themselves. A blob:, about:blank or view-source: document of an add-on has another address and stays out.
    const ADDON_PAGE = /^moz-extension:\/\//;
    // DesertFox's own toolbar popup page (browser_action in src/manifest.json). No other page of ours counts, whatever browser shows it.
    const OWN_POPUP_PAGE = /^moz-extension:\/\/[0-9a-f-]{36}\/popup\.html$/;
    // A privileged add-on's page reaches APIs no other add-on has, so it stays out. An id with no policy counts as privileged.
    const is_privileged_addon = (id) => Components.utils.getGlobalForObject(Services).WebExtensionPolicy.getByID(id)?.isPrivileged !== false;
    const is_addon_page = (principal, address, in_popup) => (principal.addonId !== EXTENSION_ID || (in_popup === true && OWN_POPUP_PAGE.test(address))) && ADDON_PAGE.test(principal.spec) && ADDON_PAGE.test(address) && !is_privileged_addon(principal.addonId);

    // The host of a web address, or of the web page a view-source: or blob: address names, without a final dot.
    const web_host_of = (address) => /^(?:view-source:|blob:)?https?:\/\/(?:[^/?#@]*@)?([^/?#:]*)/i.exec(address)?.[1]?.toLowerCase().replace(/\.$/, "");
    // The account and Sync hosts, which content hints never label, get no page code either, as the source, the JSON or a blob: of one of their pages. The list is the content hints feature's, and without it these kinds stay out.
    function on_account_host(address) {
      const host = web_host_of(address);
      if (host === undefined) return false;
      const excluded_host = core.content_pages?.()?.excluded_host;
      return typeof excluded_host !== "function" || excluded_host(host);
    }

    // The page kinds that get page code, read from the document chrome sees, never from the frame's word. A principal that is the system's is never one of them, and an extension's is only the "addon" kind, which is never DesertFox except in its own toolbar popup.
    // The JSON viewer's sandbox holds the viewer's resource://devtools principal, the one principal that reaches its DOM. That reach can also load devtools files. Page code never loads one: it fetches only its own extension files, and the one address it navigates to is a page link the user asks to follow (`]]`).
    // The frame's copy (`is_locked_page`) has no account host test, because the host list lives here in chrome. Chrome refuses the attach, so the frame starts nothing.
    function page_kind_of(browser, inner) {
      const global = browser.browsingContext?.currentWindowGlobal;
      const principal = global?.documentPrincipal;
      if (!principal || global.innerWindowId !== inner || principal.isSystemPrincipal) return undefined;
      const address = global.documentURI?.spec ?? "";
      if (principal.addonId) return is_addon_page(principal, address, is_popup(browser)) ? "addon" : undefined;
      if (principal.spec.startsWith("resource://pdf.js/")) return "pdf";
      if (principal.spec.startsWith("about:reader?") && address.startsWith("about:reader?")) return "reader";
      if (VIEW_SOURCE_OF_PAGE.test(principal.spec) && VIEW_SOURCE_OF_PAGE.test(address)) return on_account_host(address) ? undefined : "source";
      if (principal.spec === JSON_VIEWER_PRINCIPAL && JSON_VIEWER_DOCUMENT.test(address)) return on_account_host(address) ? undefined : "json";
      if (BLOB_MAKER_PRINCIPAL.test(principal.spec) && BLOB_OF_PAGE.test(address)) return on_account_host(address) ? undefined : "blob";
      return undefined;
    }

    // Why a hint key cannot run on the tab's shown page now, for desertfox-commands.js, which claims the key and has the extension say so: "pages_off" on a page kind that gets page code (`page_kind_of`) while page code is off, "not_here" on an about: page, and on the view-source:, JSON viewer and blob: pages that are no such kind, where page code never runs. Undefined everywhere else, so the key goes on.
    // "page_hints" instead on an about: page that chrome hints label themselves (their own fixed list), once the extension's state says it answers their start. The key taker then starts those hints.
    // An initial about:blank and a srcdoc frame are no page the user sees as Firefox's own. A DevTools toolbox in a tab is DevTools, whose keys stay its own. Firefox matches about: names in any case, so the test does too.
    // `win` is the browser window that shows `browser`.
    function hint_notice_of(browser, win) {
      const global = browser?.browsingContext?.currentWindowGlobal;
      const principal = global?.documentPrincipal;
      if (!principal || principal.addonId) return undefined;
      // A page of Firefox's restricted list, which no content script reaches: hints run there through the content hints route, except on the account and Sync hosts.
      const content_pages = core.content_pages?.();
      if (content_pages?.refuses(browser)) return "not_here";
      if (content_pages?.labels(browser)) return core.page_hints?.()?.handles(browser) && core.page_hints_wanted?.(win) ? "page_hints" : "not_here";
      if (page_kind_of(browser, global.innerWindowId)) return pages_on(desertfox()) ? undefined : "pages_off";
      const address = global.documentURI?.spec ?? "";
      if (JSON_VIEWER_PRINCIPAL === principal.spec || /^(?:view-source|blob):/i.test(address)) return "not_here";
      if (!/^about:(?!(?:blank|srcdoc|reader)\b|devtools)/i.test(address)) return undefined;
      return core.page_hints?.()?.handles(browser) && core.page_hints_wanted?.(win) ? "page_hints" : "not_here";
    }

    const tab_id_of = (browser) => tab_tracker().getBrowserData(browser).tabId;

    function browser_of_tab(tab_id) {
      try {
        return tab_tracker().getTab(tab_id, null)?.linkedBrowser ?? undefined;
      } catch (_) {
        return undefined;
      }
    }

    // False when the message could not go: a tab that closed has no frame to tell.
    const send_to = (browser, name, data) => {
      try {
        if (!browser?.messageManager) return false;
        browser.messageManager.sendAsyncMessage(name, data);
        return true;
      } catch (_) {
        return false;
      }
    };

    // `settle` runs once with the answer, or with an error once the deadline passes.
    function once_within_deadline(settle) {
      let timer = 0;
      const once = (result) => {
        if (timer === null) return;
        clearTimeout(timer);
        timer = null;
        settle(result);
      };
      timer = setTimeout(() => once({ ok: false, error: NO_ANSWER }), ANSWER_DEADLINE_MS);
      return once;
    }

    // The <browser> that shows the attach's page now, or undefined once its tab closed or its surface hid.
    function element_of(browser_id) {
      const attach = attached.get(browser_id);
      if (attach?.surface_kind !== undefined) return surface_element(browser_id);
      const browser = attach && browser_of_tab(attach.tab_id);
      return browser?.browserId === browser_id ? browser : undefined;
    }

    function end_push(push_id, result) {
      const push = pushes.get(push_id);
      pushes.delete(push_id);
      push?.resolve(result);
    }

    function end_pushes(browser_id) {
      for (const [id, push] of [...pushes]) if (browser_id === undefined || push.browser_id === browser_id) end_push(id, { ok: false, error: WENT_AWAY });
    }

    function forget(browser_id) {
      const popup = attached.get(browser_id)?.popup;
      attached.delete(browser_id);
      end_pushes(browser_id);
      drop_panel_keys(browser_id);
      if (popup) release_popup(popup);
    }

    // The extension ends the tab's lock only on this word, because a tab's load events also fire for a document that stays (a PDF reports two).
    function end_attach(browser_id) {
      const attach = attached.get(browser_id);
      if (!attach) return;
      forget(browser_id);
      if (attach.extension === desertfox()) core.send("page_gone", { tab_id: attach.tab_id, document_id: attach.attach_id, ...(attach.surface_kind !== undefined && { surface: browser_id }) });
    }

    // The setting or the pref went off, or DesertFox changed: every page drops its code, and so does every page in the back-forward cache, which no attach names.
    // Each attach ends through `end_attach` first, so the extension hears page_gone while the module can still write it.
    function detach_all() {
      for (const browser_id of [...attached.keys()]) end_attach(browser_id);
      Services.mm.broadcastAsyncMessage(MESSAGE.detach, {});
      end_pushes(undefined);
    }

    // An add-on that is disabled, reloads or goes away: Firefox can leave its tab page open, with no pagehide, so the module takes the page code out itself.
    function on_addon_shutdown(_event, stopped_addon) {
      for (const [browser_id, { addon_id }] of [...attached]) {
        if (!addon_id || addon_id !== stopped_addon?.id) continue;
        const browser = element_of(browser_id);
        end_attach(browser_id);
        send_to(browser, MESSAGE.detach, {});
      }
    }
    ExtensionParent.apiManager.on("shutdown", on_addon_shutdown);

    // `browser_module_addons` is off: the pages of other add-ons drop their code, a cached one too, and every other page keeps it.
    function detach_addons() {
      for (const [browser_id, { kind }] of [...attached]) if (kind === "addon") end_attach(browser_id);
      Services.mm.broadcastAsyncMessage(MESSAGE.detach, { addons_only: true });
    }

    // A surface ends while its <browser> may stay, so its page code goes too.
    function detach_surface(browser_id) {
      const browser = element_of(browser_id);
      end_attach(browser_id);
      send_to(browser, MESSAGE.detach, {});
    }

    // The extension takes no calls of a kind of surface any more. A tab keeps its page code.
    function detach_surfaces_off(extension, config) {
      for (const [browser_id, { surface_kind }] of [...attached]) if (surface_kind !== undefined && !surface_on(surface_kind, extension, config)) detach_surface(browser_id);
    }

    // Firefox sends a surface's document no pagehide when the panel hides, shows another add-on or the popup closes, so the end of its browsing context ends the attach. A reload keeps the context, and its frame reports the old document itself.
    function on_context_discarded(context) {
      if (!context || context.parent) return;
      const { browserId: browser_id } = context;
      const attach = attached.get(browser_id);
      if (attach?.surface_kind === undefined) return;
      // A context that another one replaced, as a process switch does, leaves the surface there.
      const now = chrome_global().BrowsingContext?.getCurrentTopByBrowserId(browser_id);
      const is_there = !!now && now !== context && surface_element(browser_id) !== undefined && now.currentWindowGlobal?.innerWindowId === attach.inner;
      if (!is_there) end_attach(browser_id);
    }
    const context_observer = (subject) => {
      try {
        on_context_discarded(subject);
      } catch (error) {
        core.log_once(`the end of a panel was not read: ${error}`);
      }
    };
    Services.obs.addObserver(context_observer, "browsing-context-discarded");

    // ---- A tab command keeps the focus in its panel. Firefox blurs the sidebar in a tab switch and focuses the page of the new tab when that page can show, then fires TabSwitchDone.
    // Chrome never reads what a panel's call asks for. So a switch while a call of the focused panel is open counts as that panel's, and the panel takes the focus back as soon as that page gets it, before a next key can reach the page, or else at TabSwitchDone. It takes it once, and only from the page of the tab it switched to.
    // A click, a chord or a named key, a key outside the panel and the page, and the window going to the back are the user's own move and end this. Typed text does not: the next `J` of a fast pair can come before the switch ends. A tab that opens keeps the focus Firefox gives it, and so does a command that focuses a page itself (`leave_panel`).
    const SWITCH_DONE_MS = 5000;
    // Their own keydown says nothing yet. The Shift of a `J` comes before the `J`.
    const MODIFIER_KEYS = new Set(["Shift", "Control", "Alt", "AltGraph", "Meta"]);
    // Per window: the newest panel call that can move the focus.
    const focus_turns = new Map();
    // A page of the parent process, such as about:addons, holds the focus and the keys in an element of its own and not in its <browser>.
    const is_in = (element, browser) => element === browser || element?.ownerDocument?.defaultView?.browsingContext?.top?.embedderElement === browser;
    const focus_in = (win, browser) => !!browser && is_in(core.focused_element(win), browser);
    function open_focus_turn(browser, browser_id) {
      const win = window_of(browser);
      if (!win || !focus_in(win, browser)) return () => {};
      if (focus_turns.get(win)?.browser_id !== browser_id) end_focus_turn(win);
      const turn = focus_turns.get(win) ?? start_focus_turn(win, browser_id);
      turn.calls += 1;
      return () => {
        turn.calls -= 1;
        if (turn.calls === 0 && !turn.tab) turn.end();
      };
    }
    const end_focus_turn = (win) => focus_turns.get(win)?.end();
    function start_focus_turn(win, browser_id) {
      const opened = new WeakSet();
      const turn = { browser_id, calls: 0, tab: undefined, timer: 0, end: undefined };
      const on_key = (event) => {
        const is_text = event.key?.length === 1 && !event.ctrlKey && !event.altKey && !event.metaKey;
        const is_ours = event.target === surface_element(browser_id) || is_in(event.target, win.gBrowser.selectedBrowser);
        if (event.isTrusted && !MODIFIER_KEYS.has(event.key) && !(is_text && is_ours)) turn.end();
      };
      const on_open = ({ target }) => opened.add(target);
      const take_back = () => {
        const { tab } = turn;
        const may_take = tab && tab === win.gBrowser.selectedTab && focus_in(win, win.gBrowser.selectedBrowser) && Services.focus?.activeWindow === win && core.may_act(win);
        if (!may_take) return;
        surface_element(browser_id)?.focus();
        turn.tab = undefined;
        clearTimeout(turn.timer);
        if (turn.calls === 0) turn.end();
      };
      const on_select = () => {
        const tab = win.gBrowser.selectedTab;
        clearTimeout(turn.timer);
        turn.tab = opened.has(tab) ? undefined : tab;
        if (!turn.tab) return turn.end();
        turn.timer = setTimeout(turn.end, SWITCH_DONE_MS);
        // A page that can show at once has the focus before Firefox fires TabSelect.
        void Promise.resolve().then(take_back);
      };
      // After Firefox's own focus call has returned.
      const on_focus = ({ target }) => target === win.gBrowser.selectedBrowser && void Promise.resolve().then(take_back);
      const on_done = () => {
        take_back();
        turn.tab = undefined;
        clearTimeout(turn.timer);
        if (turn.calls === 0) turn.end();
      };
      const on_move = (event) => event.isTrusted && turn.end();
      const hooks = [
        [win.windowRoot, "keydown", on_key, true],
        [win.windowRoot, "mousedown", on_move, true],
        [win.windowRoot, "pointerdown", on_move, true],
        [win, "TabOpen", on_open, false],
        [win, "TabSelect", on_select, false],
        [win, "focus", on_focus, true],
        [win, "TabSwitchDone", on_done, false],
        // Not "blur", which the window also gets while the focus moves between it and the sidebar's document.
        [win, "deactivate", on_move, false],
        [win, "unload", () => turn.end(), false],
      ];
      for (const [target, type, listener, capture] of hooks) target.addEventListener(type, listener, capture);
      turn.end = () => {
        clearTimeout(turn.timer);
        turn.tab = undefined;
        if (focus_turns.get(win) === turn) focus_turns.delete(win);
        for (const [target, type, listener, capture] of hooks.splice(0)) target.removeEventListener(type, listener, capture);
      };
      focus_turns.set(win, turn);
      return turn;
    }

    // ---- A popup of another add-on. Firefox loads it in a hidden panel and then moves it into the one it shows, and the move looks like a page that left, so it gets page code only once its panel shows, when chrome asks it again.
    // Firefox closes a popup on Escape whatever its page does. So while page code runs there, its panel ignores keys and chrome decides: the frame says whether the key ended a DesertFox mode, which keeps the popup open. Every other Escape, and one with no word within ESCAPE_WORD_MS, closes it.
    const ESCAPE_WORD_MS = 500;
    // The same test as the frame's, so a key chrome waits on is one the frame answers.
    const is_plain_escape = (event) => event.isTrusted && event.key === "Escape" && !event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey && !event.isComposing;
    // Per window: its listeners for a popup that shows and for Escape.
    const popup_hooks = new Map();
    function hook_popups(win) {
      if (!win || popup_hooks.has(win)) return;
      const on_shown = ({ target }) => {
        const extension = desertfox();
        if (!pages_on(extension)) return;
        for (const browser of target?.querySelectorAll?.('browser[webextension-view-type="popup"]') ?? []) send_to(browser, MESSAGE.ask, { mark: mark_of(extension) });
      };
      const on_key = (event) => {
        if (!is_plain_escape(event)) return;
        const browser_id = event.target?.browserId;
        const attach = attached.get(browser_id);
        if (!attach?.popup || surface_element(browser_id) !== event.target) return;
        // Each Escape waits for its own word, so two typed before the first word comes are two waits. The one timer covers the oldest: a popup whose frame never answers closes.
        clearTimeout(attach.popup.escape_timer);
        attach.popup.escapes_waiting += 1;
        attach.popup.escape_timer = setTimeout(() => close_popup(browser_id), ESCAPE_WORD_MS);
      };
      const hooks = [
        [win, "popupshown", on_shown, false],
        [win.windowRoot, "keydown", on_key, true],
        [win, "unload", () => unhook_popups(win), false],
      ];
      for (const [target, type, listener, capture] of hooks) target.addEventListener(type, listener, capture);
      popup_hooks.set(win, hooks);
    }
    function unhook_popups(win) {
      for (const [target, type, listener, capture] of popup_hooks.get(win) ?? []) target.removeEventListener(type, listener, capture);
      popup_hooks.delete(win);
    }
    function close_popup(browser_id) {
      const browser = surface_element(browser_id);
      if (browser) panel_of_popup(browser)?.hidePopup();
    }
    // The panel is shared by every popup of its button area, so it ignores keys only while this attach lasts, and only when this code set that.
    function hold_popup(browser_id, panel) {
      const sets_ignorekeys = panel.getAttribute("ignorekeys") !== "true";
      if (sets_ignorekeys) panel.setAttribute("ignorekeys", "true");
      const on_hidden = (event) => event.target === panel && detach_surface(browser_id);
      panel.addEventListener("popuphidden", on_hidden);
      return { panel, sets_ignorekeys, on_hidden, escape_timer: undefined, escapes_waiting: 0 };
    }
    function release_popup({ panel, sets_ignorekeys, on_hidden, escape_timer }) {
      clearTimeout(escape_timer);
      panel.removeEventListener("popuphidden", on_hidden);
      if (sets_ignorekeys) panel.removeAttribute("ignorekeys");
    }

    // Each tab asks again for its shown page, so a PDF or Reader View that was open while page code was off gets it with no reload.
    function ask_all(extension) {
      if (pages_on(extension)) Services.mm.broadcastAsyncMessage(MESSAGE.ask, { mark: mark_of(extension) });
    }

    const listeners = [];
    const on = (name, handler) => {
      const listener = (message) => {
        try {
          if (is_record(message.data)) handler(message.target, message.data);
        } catch (error) {
          core.log_once(`a locked page message was dropped after an error: ${error}`);
        }
      };
      Services.mm.addMessageListener(name, listener);
      listeners.push([name, listener]);
    };

    // A refused page drops whatever page code its tab still holds, a cached page included.
    on(MESSAGE.attach, (browser, { inner }) => {
      const extension = desertfox();
      // A surface that went with no word of its own ends through the word, so the extension's row for it goes too.
      for (const [each, { surface_kind }] of [...attached]) if (!element_of(each)) surface_kind === undefined ? forget(each) : end_attach(each);
      const refuse = () => send_to(browser, MESSAGE.detach, {});
      const kind = Number.isSafeInteger(inner) ? page_kind_of(browser, inner) : undefined;
      if (!kind_on(kind, extension)) return refuse();
      const surface_kind = kind === "addon" ? surface_kind_of(browser) : undefined;
      const tab_id = surface_kind === undefined ? tab_id_of(browser) : -1;
      if (surface_kind !== undefined && !surface_on(surface_kind, extension)) return refuse();
      // An add-on's options page in about:addons gets the id of the about:addons tab, whose own <browser> is another one.
      if (surface_kind === undefined && (!Number.isSafeInteger(tab_id) || tab_id < 0 || browser_of_tab(tab_id) !== browser)) return refuse();
      if (PrivateBrowsingUtils.isBrowserPrivate(browser) && !extension.privateBrowsingAllowed) return refuse();
      const popup_panel = surface_kind === POPUP_KIND ? panel_of_popup(browser) : undefined;
      if (popup_panel) hook_popups(window_of(browser));
      if (popup_panel && popup_panel.state !== "open") return refuse();
      const browser_id = browser.browserId;
      const current = attached.get(browser_id);
      // A second ask for the same document, as `ask_all` and the page's own load can both send.
      if (current?.inner === inner && current.extension === extension) return;
      end_attach(browser_id);
      const attach_id = ++last_attach_id;
      const { documentPrincipal, documentURI } = browser.browsingContext.currentWindowGlobal;
      // A PDF that an add-on ships shows under the PDF viewer's principal, so the address decides. A surface's `address` is the add-on's origin alone, with no path of its page.
      const surface = surface_kind !== undefined && { surface_kind, address: `${documentPrincipal.originNoSuffix}/`, ...(popup_panel && { popup: hold_popup(browser_id, popup_panel) }) };
      attached.set(browser_id, { attach_id, inner, extension, tab_id, kind, addon_id: documentPrincipal.addonId, shows_addon: ADDON_PAGE.test(documentURI?.spec ?? ""), ...surface });
      send_to(browser, MESSAGE.attached, { inner, attach_id, mark: mark_of(extension), base_url: extension.baseURI.spec, snapshots: snapshots_of(extension), ...(popup_panel && { popup: true }) });
    });

    // The frame's word on an Escape that chrome waits on: keep the popup open or close it. A word of an older attach, or one with no Escape waiting, changes nothing.
    on(MESSAGE.escape, (browser, { attach_id, keep }) => {
      const attach = attached.get(browser.browserId);
      if (attach?.attach_id !== attach_id || !(attach.popup?.escapes_waiting > 0)) return;
      attach.popup.escapes_waiting -= 1;
      // A word that keeps the popup ends one wait. The timer stays while another Escape waits, and a word that closes ends all of them.
      if (keep === true && attach.popup.escapes_waiting > 0) return;
      clearTimeout(attach.popup.escape_timer);
      attach.popup.escape_timer = undefined;
      attach.popup.escapes_waiting = 0;
      if (keep !== true) close_popup(browser.browserId);
    });

    on(MESSAGE.gone, (browser, { attach_id }) => {
      if (attached.get(browser.browserId)?.attach_id === attach_id) end_attach(browser.browserId);
    });

    // What chrome says of a surface's call, read again for each one: the tab its window shows, which the extension acts on, and its privacy. Undefined when the surface may not call now.
    function surface_facts(browser, browser_id, attach) {
      const selected = window_of(browser)?.gBrowser?.selectedBrowser;
      if (!selected || surface_element(browser_id) !== browser || !attach_on(attach)) return undefined;
      let tab_id;
      try {
        tab_id = tab_id_of(selected);
      } catch (_) {
        return undefined;
      }
      if (!Number.isSafeInteger(tab_id) || tab_id < 0) return undefined;
      return { tab_id, addon: 1, surface: browser_id, surface_kind: attach.surface_kind, surface_private: PrivateBrowsingUtils.isBrowserPrivate(browser) ? 1 : 0, address: attach.address };
    }

    // A page call: its text goes out as it came, with the tab, the attach and whether the document is an add-on's, which chrome knows.
    on(MESSAGE.call, (browser, { attach_id, call_id, message }) => {
      if (!Number.isSafeInteger(call_id)) return;
      const browser_id = browser.browserId;
      const answer = (to, fields) => send_to(to, MESSAGE.answer, { attach_id, call_id, ...fields });
      const attach = attached.get(browser_id);
      if (attach?.attach_id !== attach_id || attach.extension !== desertfox() || typeof message !== "string") return answer(browser, { ok: false, error: WENT_AWAY });
      const is_surface = attach.surface_kind !== undefined;
      const facts = is_surface ? surface_facts(browser, browser_id, attach) : { tab_id: attach.tab_id, ...(attach.shows_addon && { addon: 1 }) };
      if (!facts) return answer(browser, { ok: false, error: WENT_AWAY });
      const close_focus_turn = is_surface ? open_focus_turn(browser, browser_id) : () => {};
      // The frame takes an answer only for an attach it still runs, so the answer goes even after a detach.
      const settle = once_within_deadline((fields) => {
        close_focus_turn();
        const now = is_surface ? browser : browser_of_tab(attach.tab_id);
        answer(now?.browserId === browser_id ? now : browser, fields);
      });
      const sent = core.send("page_call", { document_id: attach_id, message, ...facts }, (reply) =>
        settle(reply.ok && typeof reply.value === "string" ? { ok: true, value: reply.value } : { ok: false, error: reply.error ?? "the call failed" }),
      );
      if (!sent.ok) settle({ ok: false, error: sent.problem });
    });

    // A push: the page's answer text becomes the reply's value, as it came. It goes only to the document the extension named, never to the one that replaced it in the tab.
    core.register_kind("page_push", ({ tab_id, document_id, surface, message }) => {
      const browser = surface === undefined ? browser_of_tab(tab_id) : surface_element(surface);
      const browser_id = browser?.browserId;
      const attach = browser && attached.get(browser_id);
      // A push to a surface names its document, and never goes to a tab.
      if (surface !== undefined && (document_id === undefined || attach?.surface_kind === undefined)) return { ok: false, error: WENT_AWAY };
      // An older extension names no document: the push goes to the tab's page as it is now.
      if (!attach || (document_id !== undefined && attach.attach_id !== document_id) || attach.extension !== desertfox() || !attach_on(attach)) return { ok: false, error: WENT_AWAY };
      const push_id = ++last_push_id;
      return new Promise((resolve) => {
        pushes.set(push_id, { browser_id, resolve });
        if (!send_to(browser, MESSAGE.push, { attach_id: attach.attach_id, push_id, message })) end_push(push_id, { ok: false, error: WENT_AWAY });
      });
    });

    on(MESSAGE.push_answer, (browser, { push_id, ok, text, error }) => {
      const push = pushes.get(push_id);
      if (push?.browser_id !== browser.browserId) return;
      end_push(push_id, ok === true && typeof text === "string" ? { ok: true, value: text } : { ok: false, error: typeof error === "string" ? error : "the page refused the message" });
    });

    // A snapshot changed: each page of this DesertFox gets the new copy, every page drops the code of an older DesertFox, and the open pages ask again.
    core.watch_session(Object.values(SNAPSHOT_KEYS), (key, value) => {
      const extension = desertfox();
      // Without either snapshot the page code cannot run, so it goes, and the next good snapshot attaches it again.
      const config = key === SNAPSHOT_KEYS.config ? value : undefined;
      if (!pages_on(extension, config)) return detach_all();
      if ([...attached.values()].some((attach) => attach.extension !== extension)) detach_all();
      if (key === SNAPSHOT_KEYS.config && !kind_on("addon", extension, config)) detach_addons();
      else if (key === SNAPSHOT_KEYS.config) detach_surfaces_off(extension, config);
      const part = Object.keys(SNAPSHOT_KEYS).find((name) => SNAPSHOT_KEYS[name] === key);
      for (const [browser_id, attach] of [...attached]) send_to(element_of(browser_id), MESSAGE.snapshot, { attach_id: attach.attach_id, part, snapshot: value });
      ask_all(extension);
    });

    // ---- A panel draws no list of keys and no badge. Its page code reports its mode and half-typed keys to the extension, which keeps them in the state by the panel's `browserId` (`surfaces`). The which-key feature lists the keys over the page from what is set here, as for the sidebar's own keys, and the status bar reads the mode itself.
    // The state is foreign input: only the entry of a panel attached here is read, and of it only the keys, which the core checks again, and the count of asks for the root list.
    const STATE_KEY = "desertfox_browser_module_state";
    // Copy of MAX_STATE_SURFACES in src/shared/browser_module_protocol.ts. test/browser_module/locked_pages.test.ts keeps it equal.
    const MAX_STATE_SURFACES = 32;
    // A popup lists the keys of its own set, a panel those of the panel's set.
    const PANEL_KEYS_SOURCE = "surface";
    const POPUP_KEYS_SOURCE = "addon_popup";
    const keys_source_of = (attach) => (attach.surface_kind === POPUP_KIND ? POPUP_KEYS_SOURCE : PANEL_KEYS_SOURCE);
    // Per attached panel or popup (the name says panel, as the state does): its window, the source of its key list, the keys set there as JSON, the asks for the root list seen so far, and whether its root list may still show.
    const panel_keys = new Map();
    function show_panel_keys(state) {
      const extension = desertfox();
      const surfaces = is_record(state) && state.v === PROTOCOL_VERSION && is_record(state.surfaces) && Object.keys(state.surfaces).length <= MAX_STATE_SURFACES ? state.surfaces : {};
      for (const [browser_id, attach] of [...attached]) {
        if (attach.extension !== extension) continue;
        const browser = surface_element(browser_id);
        const win = browser && window_of(browser);
        if (!win) continue;
        const entry = Object.hasOwn(surfaces, browser_id) && is_record(surfaces[browser_id]) ? surfaces[browser_id] : {};
        // The `surface` set holds normal keys, so a panel in caret or visual mode lists none. The one-shot normal prefix reads normal keys in any mode.
        const reads_normal_keys = entry.mode === "normal" || entry.once === true;
        const keys = reads_normal_keys && Array.isArray(entry.pending) && entry.pending.length > 0 ? entry.pending : undefined;
        const list = Number.isSafeInteger(entry.list) && entry.list > 0 ? entry.list : 0;
        // Asks counted before chrome first sees the panel (a module restart, an older document under the same id) are no new ask.
        const source = keys_source_of(attach);
        const shown = panel_keys.get(browser_id) ?? { win, source, keys: "null", list, root: false };
        const now = { win, source, keys: JSON.stringify(keys ?? null), list: Math.max(list, shown.list), root: shown.root };
        panel_keys.set(browser_id, now);
        // Only a change is set, since setting keys resets the window's walk, and the next key the core sees drops them.
        if (now.keys !== shown.keys && !core.set_pending_keys(win, source, keys)) now.keys = "null";
        if (reads_normal_keys && list > shown.list && core.show_root_list(win, `keymap:${source}`)) now.root = true;
      }
    }
    // The end of a panel or popup takes its keys and its root list off the page. The core clears only keys of this source.
    function drop_panel_keys(browser_id) {
      const shown = panel_keys.get(browser_id);
      if (!shown) return;
      panel_keys.delete(browser_id);
      core.set_pending_keys(shown.win, shown.source, undefined);
      if (shown.root) core.hide_root_list(shown.win);
    }
    // The core says each key it sees and each reset. The next key closes the root list, so a later end must not hide a list another feature opened.
    const stop_watching_keys = core.watch_pending((win) => {
      for (const shown of panel_keys.values()) if (win === undefined || shown.win === win) shown.root = false;
    });
    core.watch_session([STATE_KEY], (_key, value) => show_panel_keys(value));

    const on_pref_change = () => (module_on() ? ask_all(desertfox()) : detach_all());
    Services.prefs.addObserver(ENABLED_PREF, on_pref_change);

    // The core turned off for the session after a failure: every page drops its code, and no message, pref change or tab attaches again.
    core.on_shut_down(() => {
      stopped = true;
      for (const [name, listener] of listeners.splice(0)) Services.mm.removeMessageListener(name, listener);
      Services.prefs.removeObserver(ENABLED_PREF, on_pref_change);
      ExtensionParent.apiManager.off("shutdown", on_addon_shutdown);
      Services.obs.removeObserver(context_observer, "browsing-context-discarded");
      for (const win of [...focus_turns.keys()]) end_focus_turn(win);
      for (const win of [...popup_hooks.keys()]) unhook_popups(win);
      detach_all();
      stop_watching_keys();
    });

    if (typeof core.share_locked_page_rule === "function") core.share_locked_page_rule({ hint_notice: hint_notice_of, leave_panel: end_focus_turn });
    core.add_frame_script(locked_pages_frame_script);
  }

  // Runs in each tab, in the tab's process. It asks chrome whether the shown document may get page code, and on yes builds the sandbox and loads the fixed files into it.
  function locked_pages_frame_script() {
    const Cu = Components.utils;
    const EXTENSION_ID = "desertfox@uhs-robert";
    const ENABLED_PREF = "desertfox.browser_module.enabled";
    const MESSAGE = {
      attach: "desertfox-browser-module:locked-attach",
      attached: "desertfox-browser-module:locked-attached",
      detach: "desertfox-browser-module:locked-detach",
      gone: "desertfox-browser-module:locked-gone",
      call: "desertfox-browser-module:locked-call",
      answer: "desertfox-browser-module:locked-answer",
      push: "desertfox-browser-module:locked-push",
      push_answer: "desertfox-browser-module:locked-push-answer",
      snapshot: "desertfox-browser-module:locked-snapshot",
      ask: "desertfox-browser-module:locked-ask",
      escape: "desertfox-browser-module:locked-escape",
    };
    // The only files the sandbox runs, from the extension's own base address: the shim, then content.js, then a bundle when the page code asks for it by name.
    // BUNDLE_NAMES copies src/shared/bundles.ts, and test/browser_module/locked_pages.test.ts keeps it equal.
    const SHIM_FILE = "locked_shim.js";
    const CONTENT_FILE = "content.js";
    const BUNDLE_NAMES = ["hints", "caret", "whichkey", "cmdline", "ui", "page", "text", "editor", "site_actions", "grab", "vim", "item", "item_act", "tree", "next_page", "vim_virtual", "vim_rich", "vim_block", "vim_editor"];
    const SNAPSHOT_PARTS = ["keymap", "config", "theme", "which_key"];
    const BASE_URL = /^moz-extension:\/\/[0-9a-f-]{36}\/$/;
    const WENT_AWAY = "the page went away";
    // Copies of the chrome half's page kind tables, which test/browser_module/locked_pages.test.ts keeps equal.
    const JSON_VIEWER_PRINCIPAL = "resource://devtools/client/jsonview/";
    const VIEW_SOURCE_OF_PAGE = /^view-source:(?:https?|file):/;
    const JSON_VIEWER_DOCUMENT = /^(?:https?|file):/;
    const BLOB_OF_PAGE = /^blob:(?:https?|file):/;
    const BLOB_MAKER_PRINCIPAL = /^(?:https?|file):/;
    const ADDON_PAGE = /^moz-extension:\/\//;
    // DesertFox's own toolbar popup page (browser_action in src/manifest.json). No other page of ours counts, whatever browser shows it.
    const OWN_POPUP_PAGE = /^moz-extension:\/\/[0-9a-f-]{36}\/popup\.html$/;
    const is_privileged_addon = (id) => Cu.getGlobalForObject(Services).WebExtensionPolicy.getByID(id)?.isPrivileged !== false;
    const is_addon_page = (principal, address, in_popup) => (principal.addonId !== EXTENSION_ID || (in_popup === true && OWN_POPUP_PAGE.test(address))) && ADDON_PAGE.test(principal.spec) && ADDON_PAGE.test(address) && !is_privileged_addon(principal.addonId);

    // The page code of each document of this tab, by inner window id: the shown one, and any in the back-forward cache (`suspended`), which Back brings back under a new attach.
    const pages = new Map();
    const page_of_attach = (attach_id) => [...pages.values()].find((each) => each.attach_id === attach_id);
    const is_live = (current) => pages.get(current.inner) === current;
    let last_call_id = 0;

    const module_on = () => {
      try {
        return Services.prefs.getBoolPref(ENABLED_PREF, false);
      } catch (_) {
        return false;
      }
    };
    // The same rule chrome checks again (`page_kind_of`): the PDF viewer, Reader View, view-source: of a web or file page, the JSON viewer on a web or file document, a blob: that a web page made and another add-on's page, never a page under the system principal. DesertFox's own page counts only in its toolbar popup. The frame cannot tell a popup, so it asks for popup.html of ours (`in_popup` true) and for no other page of ours. Chrome decides, and the page code starts only on chrome's word that the browser is a popup's (`popup` in the attach). The setting for add-on pages is chrome's to check.
    function is_locked_page(doc, in_popup) {
      const principal = doc?.nodePrincipal;
      if (!principal || principal.isSystemPrincipal) return false;
      const { spec } = principal;
      const address = doc.documentURI;
      if (principal.addonId) return is_addon_page(principal, address, in_popup);
      return (
        spec.startsWith("resource://pdf.js/") ||
        (spec.startsWith("about:reader?") && address.startsWith("about:reader?")) ||
        (VIEW_SOURCE_OF_PAGE.test(spec) && VIEW_SOURCE_OF_PAGE.test(address)) ||
        (spec === JSON_VIEWER_PRINCIPAL && JSON_VIEWER_DOCUMENT.test(address)) ||
        (BLOB_MAKER_PRINCIPAL.test(spec) && BLOB_OF_PAGE.test(address))
      );
    }
    // The one style sheet this file loads into a page: it hides the browser's caret where vim mode draws its own. The page code says only yes or no. A user sheet is out of the page's sight, wins over its rules and reaches its shadow roots.
    // A copy of HIDDEN_FIELD_CARET_CSS in src/background/content_messages.ts, which test/browser_module/chat_page.test.ts keeps equal.
    const FIELD_CARET_SHEET = `data:text/css;charset=utf-8,${encodeURIComponent("input:is([type=email i], [type=number i]):focus { caret-color: transparent !important; }")}`;
    // Firefox stacks a sheet that loads twice, so it loads only when it is not in. A page that goes into the back-forward cache gives it back, and gets it again when its page code goes on and still wants it.
    function apply_field_caret(current) {
      const hide = current.wants_caret_hidden && !current.suspended && is_live(current);
      if (hide === current.has_caret_sheet) return;
      current.has_caret_sheet = hide;
      try {
        const { windowUtils: utils } = current.win;
        if (hide) utils.loadSheetUsingURIString(FIELD_CARET_SHEET, utils.USER_SHEET);
        else utils.removeSheetUsingURIString(FIELD_CARET_SHEET, utils.USER_SHEET);
      } catch (_) {
        // A dead window took its sheets with it, and a sheet that did not load leaves the second caret.
      }
    }

    const inner_of = (win) => win?.windowGlobalChild?.innerWindowId;
    const is_top_document = (event) => !!content && event.target === content.document;

    // With the pref off, or its add-on stopped, a page Back restores drops the code it held instead of asking.
    function ask_to_attach() {
      if (!is_locked_page(content.document, true)) return drop(pages.get(inner_of(content)));
      if (!module_on()) return drop(pages.get(inner_of(content)));
      sendAsyncMessage(MESSAGE.attach, { inner: inner_of(content) });
    }

    const sandbox_error = (sandbox, text) => Cu.cloneInto(new Error(text), sandbox);
    const sandbox_promise = (sandbox, run) => new sandbox.Promise(Cu.exportFunction((resolve, reject) => run(resolve, reject), sandbox));

    // ChromeUtils.compileScript is how Firefox loads a content script's files: the address names the file in errors, and nothing is read as text here.
    async function run_file(current, file) {
      const script = await ChromeUtils.compileScript(current.base_url + file);
      if (!is_live(current)) throw new Error(WENT_AWAY);
      script.executeInGlobal(current.sandbox);
    }

    function transport_for(current) {
      const { sandbox } = current;
      const usable = () => is_live(current) && !current.suspended && module_on();
      return Cu.cloneInto(
        {
          extension_id: EXTENSION_ID,
          base_url: current.base_url,
          alive: () => usable(),
          // The text goes to chrome as it is. The shim made it and checked its size.
          call: (text) =>
            sandbox_promise(sandbox, (resolve, reject) => {
              if (!usable() || typeof text !== "string") return reject(sandbox_error(sandbox, WENT_AWAY));
              const call_id = ++last_call_id;
              current.calls.set(call_id, { resolve, reject });
              sendAsyncMessage(MESSAGE.call, { attach_id: current.attach_id, call_id, message: text });
            }),
          load_bundle: (name) =>
            sandbox_promise(sandbox, (resolve) => {
              const answer = (ok, message) => resolve(Cu.cloneInto(ok ? { ok: true } : { ok: false, refusal: { id: "load_bundle", message } }, sandbox));
              if (!usable() || !BUNDLE_NAMES.includes(name)) return answer(false, "not a bundle of DesertFox");
              if (current.loaded.has(name)) return answer(true);
              run_file(current, `${name}.js`).then(
                () => (current.loaded.add(name), answer(true)),
                (error) => answer(false, `the bundle did not load: ${error}`.slice(0, 120)),
              );
            }),
          snapshot: (part) => (SNAPSHOT_PARTS.includes(part) && current.snapshots[part] !== undefined ? Cu.cloneInto(current.snapshots[part], sandbox) : undefined),
          on_snapshot: (listener) => void (current.on_snapshot = listener),
          on_push: (listener) => void (current.on_push = listener),
          // Whether a DesertFox mode is on that Escape ends, which keeps a popup open.
          set_mode_active: (on) => void (current.mode_active = on === true),
          // Whether vim mode draws its own caret in an email or number field now.
          set_field_caret: (hidden) => {
            current.wants_caret_hidden = hidden === true && usable();
            apply_field_caret(current);
          },
        },
        sandbox,
        { cloneFunctions: true },
      );
    }

    function start(win, { attach_id, mark, base_url, snapshots, popup }) {
      const page_principal = win.document.nodePrincipal;
      // An expanded principal refuses the system principal, so this sandbox never gets more than the page and the extension's own files.
      const extension_principal = Services.scriptSecurityManager.createContentPrincipal(Services.io.newURI(base_url), page_principal.originAttributes);
      const sandbox = Cu.Sandbox([page_principal, extension_principal], {
        sandboxName: "DesertFox page code",
        sandboxPrototype: win,
        sameZoneAs: win,
        wantXrays: true,
        isWebExtensionContentScript: true,
        wantExportHelpers: true,
        wantGlobalProperties: ["structuredClone"],
        originAttributes: page_principal.originAttributes,
        // The core's report counts a keydown listener of this sandbox as DesertFox's, so the module leaves the keys to the page code.
        metadata: { addonId: EXTENSION_ID, "inner-window-id": inner_of(win) },
      });
      const current = { attach_id, mark, win, inner: inner_of(win), addon: !!page_principal.addonId, popup: popup === true, mode_active: false, escape: undefined, wants_caret_hidden: false, has_caret_sheet: false, base_url, sandbox, snapshots: is_snapshots(snapshots) ? snapshots : {}, calls: new Map(), pushes: new Set(), loaded: new Set(), suspended: false, on_push: null, on_snapshot: null };
      if (pages.size === 0) Services.obs.addObserver(on_window_destroyed, "inner-window-destroyed");
      pages.set(current.inner, current);
      // Waived, so the property lands on the sandbox's own global and not on this script's view of it. The page's window is only the sandbox's prototype and never sees it.
      Cu.waiveXrays(sandbox).desertfox_locked_transport = transport_for(current);
      // Added before the page code's own listeners, on the same target, so it hears an Escape exactly when they can.
      if (current.popup) {
        const hear_escape = (event) => current.escape && is_plain_escape(event) && (current.escape.seen = true);
        win.addEventListener("keydown", hear_escape, true);
        current.stop_hearing = () => win.removeEventListener("keydown", hear_escape, true);
      }
      run_file(current, SHIM_FILE)
        .then(() => run_file(current, CONTENT_FILE))
        .catch((error) => {
          if (is_live(current)) drop(current, `the page code did not load: ${error}`);
        });
    }

    const is_snapshots = (value) => typeof value === "object" && value !== null;

    // Every push and call still open gets its error, so nothing waits on a page that is gone.
    function settle_open(current, why) {
      for (const push_id of current.pushes) sendAsyncMessage(MESSAGE.push_answer, { push_id, ok: false, error: why });
      current.pushes.clear();
      for (const { reject } of current.calls.values()) {
        try {
          reject(sandbox_error(current.sandbox, why));
        } catch (_) {
          // A sandbox already cut off takes no answer.
        }
      }
      current.calls.clear();
    }

    // The page left for good: its sandbox is cut off, so nothing of it runs on (a sandbox left on a dead document ran a content process to full CPU).
    function drop(current, why = WENT_AWAY) {
      if (!current || !is_live(current)) return;
      pages.delete(current.inner);
      apply_field_caret(current);
      settle_open(current, why);
      if (pages.size === 0) Services.obs.removeObserver(on_window_destroyed, "inner-window-destroyed");
      try {
        Cu.nukeSandbox(current.sandbox);
      } catch (_) {
        // A sandbox that is gone already needs nothing.
      }
      try {
        current.stop_hearing?.();
      } catch (_) {
        // The window may be dead by now, and then its listener went with it.
      }
      sendAsyncMessage(MESSAGE.gone, { attach_id: current.attach_id });
    }

    function on_window_destroyed(subject) {
      try {
        drop(pages.get(subject.QueryInterface(Components.interfaces.nsISupportsPRUint64).data));
      } catch (_) {
        // Another window's end.
      }
    }

    addMessageListener(MESSAGE.attached, ({ data }) => {
      try {
        if (!module_on() || inner_of(content) !== data.inner || !BASE_URL.test(data.base_url) || !is_locked_page(content.document, data.popup === true)) return;
        const cached = pages.get(data.inner);
        if (cached?.suspended && cached.mark === data.mark) {
          // Back brought the document out of the cache: the same sandbox goes on under the new attach, with fresh snapshots. Code of a DesertFox that reloaded since has another mark and starts again.
          Object.assign(cached, { attach_id: data.attach_id, suspended: false, snapshots: is_snapshots(data.snapshots) ? data.snapshots : {} });
          apply_field_caret(cached);
          for (const part of SNAPSHOT_PARTS) cached.on_snapshot?.(part);
          return;
        }
        drop(cached);
        start(content, data);
      } catch (error) {
        Cu.reportError(`DesertFox browser module: page code did not start: ${error}`);
      }
    });

    addMessageListener(MESSAGE.detach, ({ data }) => {
      for (const current of [...pages.values()]) if (current.addon || !data.addons_only) drop(current, "DesertFox's page code is off here");
    });

    addMessageListener(MESSAGE.ask, ({ data }) => {
      const current = content && pages.get(inner_of(content));
      if (current && !current.suspended && current.mark === data.mark) return;
      if (content?.document) ask_to_attach();
    });

    addMessageListener(MESSAGE.answer, ({ data }) => {
      const current = page_of_attach(data.attach_id);
      const call = current?.calls.get(data.call_id);
      if (!call) return;
      current.calls.delete(data.call_id);
      if (data.ok && typeof data.value === "string") call.resolve(data.value);
      else call.reject(sandbox_error(current.sandbox, typeof data.error === "string" ? data.error : "the call failed"));
    });

    addMessageListener(MESSAGE.push, ({ data }) => {
      const current = page_of_attach(data.attach_id);
      const refuse = (error) => sendAsyncMessage(MESSAGE.push_answer, { push_id: data.push_id, ok: false, error });
      if (!current || current.suspended || !current.on_push) return refuse(WENT_AWAY);
      if (typeof data.message !== "string") return refuse("a push is text");
      current.pushes.add(data.push_id);
      const answer = (fields) => {
        if (!current.pushes.delete(data.push_id)) return;
        sendAsyncMessage(MESSAGE.push_answer, { push_id: data.push_id, ...fields });
      };
      try {
        current.on_push(data.message).then(
          (text) => answer({ ok: true, text: String(text) }),
          (error) => answer({ ok: false, error: String(error?.message ?? error).slice(0, 120) }),
        );
      } catch (error) {
        answer({ ok: false, error: String(error?.message ?? error).slice(0, 120) });
      }
    });

    addMessageListener(MESSAGE.snapshot, ({ data }) => {
      const current = page_of_attach(data.attach_id);
      if (!current || !SNAPSHOT_PARTS.includes(data.part)) return;
      if (data.snapshot === undefined) delete current.snapshots[data.part];
      else current.snapshots[data.part] = data.snapshot;
      try {
        current.on_snapshot?.(data.part);
      } catch (_) {
        // The page code's own error stays in the page code.
      }
    });

    // Escape in a popup: chrome waits for this frame's word. The flag is read before any listener of the page, which can end the mode. The word goes after every listener, in the system group, which a page cannot stop.
    // The popup stays only when a mode was on and the page code's listeners heard the key: an add-on listener before them can stop it, and a key in a frame of the popup never reaches them.
    const is_plain_escape = (event) => event.isTrusted && event.key === "Escape" && !event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey && !event.isComposing;
    const shown_popup = () => {
      const current = content && pages.get(inner_of(content));
      return current?.popup && !current.suspended ? current : undefined;
    };
    addEventListener(
      "keydown",
      (event) => {
        const current = is_plain_escape(event) ? shown_popup() : undefined;
        if (current) current.escape = { mode_on: current.mode_active, seen: false };
      },
      true,
    );
    addEventListener(
      "keydown",
      (event) => {
        const current = is_plain_escape(event) ? shown_popup() : undefined;
        const escape = current?.escape;
        if (!escape) return;
        current.escape = undefined;
        sendAsyncMessage(MESSAGE.escape, { attach_id: current.attach_id, keep: escape.mode_on && escape.seen });
      },
      { mozSystemGroup: true },
    );

    addEventListener(
      "DOMContentLoaded",
      (event) => {
        if (is_top_document(event)) ask_to_attach();
      },
      true,
    );
    addEventListener(
      "pageshow",
      (event) => {
        if (event.persisted && is_top_document(event)) ask_to_attach();
      },
      true,
    );
    // A page into the cache keeps its sandbox, frozen with it, but answers nothing until Back attaches it again. Any other pagehide ends it.
    addEventListener(
      "pagehide",
      (event) => {
        const current = is_top_document(event) ? pages.get(inner_of(content)) : undefined;
        if (!current) return;
        if (!event.persisted) return drop(current);
        current.suspended = true;
        apply_field_caret(current);
        settle_open(current, WENT_AWAY);
        sendAsyncMessage(MESSAGE.gone, { attach_id: current.attach_id });
      },
      true,
    );
    // A script that loads into a tab whose page already loaded heard no DOMContentLoaded. A second ask for the same page changes nothing.
    if (content?.document) ask_to_attach();
  }
})(this);
