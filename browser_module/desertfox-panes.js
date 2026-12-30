// DesertFox browser module, the pane feature: it answers the extension's pane.* requests (split, unsplit, close both, resize the left pane or the pane with the focus, equal widths, focus a region or a side, move what has the focus) and its sidebar_panel.* requests in the focused browser window, and runs the window keys that move the focus. See docs/design/interfaces_tabs.md, "Split view".
// The core (desertfox-browser.js, which sorts first) reads and checks the requests. In a window this file asks the core to load it into the core sandbox, where it registers its kinds once per process.
// Each handler reaches Firefox internals only when it runs and feature-detects each one, so a Firefox that changed them gets a refusal, never a module turned off at start.

(function desertfox_browser_module_panes(scope) {
  "use strict";
  const core = Services.desertfox_browser_module;
  if (typeof core !== "object" || core === null) return;
  if (typeof scope.gBrowser === "object" && scope.gBrowser !== null) {
    try {
      core.adopt(Components.stack.filename.split(" -> ").pop());
    } catch (error) {
      Components.utils.reportError(`DesertFox browser module: the pane feature failed to load: ${error}`);
    }
    return;
  }
  const missing = ["register_kind", "end_focus_turn"].find((name) => typeof core[name] !== "function");
  if (missing) {
    core.log_once(`the core has no ${missing}, so the pane feature stays off`);
    return;
  }
  // In the sandbox an error goes on to the core's `adopt`, which turns the module off for the session.
  register(core);

  function register(core) {
    const EXTENSION_ID = "desertfox@uhs-robert";
    // A resize step, as a share of the area around the box it sizes. pane.resize in src/commands/tab_split.ts says the same.
    const STEP_SHARE = 0.05;
    const DOCKED_HOSTS = ["bottom", "left", "right"];
    // DevTools' switchHost settles on its own "host-changed" event, which never comes when the move fails inside DevTools. The extension stops waiting at 2 s, so this answers first.
    const SWITCH_HOST_WAIT_MS = 1800;

    const NOT_SUPPORTED = "Not supported in this Firefox version";
    const IN_DEVTOOLS_WINDOW = "This pane command needs a browser window";
    const refuse = (error) => ({ ok: false, error });
    const done = () => ({ ok: true });
    const has_function = (object, name) => typeof object?.[name] === "function";
    // undefined when the module or the export is gone.
    const export_of = (url, name) => {
      try {
        return ChromeUtils.importESModule(url)[name];
      } catch (_) {
        return undefined;
      }
    };

    // Only the window with the focus: a request never acts on a window in the background.
    // A private window counts only when DesertFox may run there, as in the core's key guard.
    function focused_window() {
      const win = Services.focus?.activeWindow;
      if (!win || win.closed) return { problem: "No Firefox window has the focus" };
      const window_type = win.document?.documentElement?.getAttribute("windowtype");
      if (window_type === "devtools:toolbox") return { problem: IN_DEVTOOLS_WINDOW };
      if (window_type !== "navigator:browser") return { problem: "No Firefox window has the focus" };
      const private_utils = export_of("resource://gre/modules/PrivateBrowsingUtils.sys.mjs", "PrivateBrowsingUtils");
      if (typeof win.gBrowser !== "object" || win.gBrowser === null || !has_function(private_utils, "isWindowPrivate")) return { problem: NOT_SUPPORTED };
      return private_problem(win, private_utils) ?? { win, gBrowser: win.gBrowser, tab: win.gBrowser.selectedTab };
    }

    function private_problem(win, private_utils) {
      if (!private_utils.isWindowPrivate(win)) return undefined;
      const extension = export_of("resource://gre/modules/ExtensionParent.sys.mjs", "ExtensionParent")?.GlobalManager?.getExtension?.(EXTENSION_ID);
      return extension?.privateBrowsingAllowed ? undefined : { problem: "DesertFox may not run in this private window" };
    }

    // The window a pane move runs in: the focused browser window, or the DevTools window with the focus, whose panes are its own tool's alone. `toolbox_frame` is null while such a window has no toolbox yet.
    function window_of_panes() {
      const where = focused_window();
      if (where.problem !== IN_DEVTOOLS_WINDOW) return where;
      const win = Services.focus.activeWindow;
      const private_utils = export_of("resource://gre/modules/PrivateBrowsingUtils.sys.mjs", "PrivateBrowsingUtils");
      if (!has_function(private_utils, "isWindowPrivate") || !has_function(win.document, "querySelector")) return { problem: NOT_SUPPORTED };
      return private_problem(win, private_utils) ?? { win, devtools_window: true, toolbox_frame: win.document.querySelector(".devtools-toolbox-iframe") };
    }

    // `tab.splitview` is the <tab-split-view-wrapper> of a tab in a split view, else null.
    const split_supported = (tab) => tab !== null && typeof tab === "object" && "splitview" in tab;

    // The selected tab's split view, or a refusal: ops that change a split need the selected tab to be in one.
    function selected_split() {
      const where = focused_window();
      if (where.problem) return where;
      if (!split_supported(where.tab)) return { problem: NOT_SUPPORTED };
      const split = where.tab.splitview;
      if (!split) return { problem: "This tab is not in a split view" };
      return { ...where, split };
    }

    // What Firefox's own addTabSplitView flows check first: they return silently on these.
    function can_start_split(tab) {
      if (!split_supported(tab)) return NOT_SUPPORTED;
      if (tab.splitview) return "This tab is already in a split view";
      if (tab.pinned) return "A pinned tab cannot be in a split view";
      if (tab.hidden) return "A hidden tab cannot be in a split view";
      return undefined;
    }

    // The Firefox flow: a new tab with the open tabs picker beside this one, selected.
    function split_new_tab() {
      const where = focused_window();
      if (where.problem) return refuse(where.problem);
      const problem = can_start_split(where.tab);
      if (problem) return refuse(problem);
      if (!has_function(where.win.BrowserCommands, "addTabSplitView")) return refuse(NOT_SUPPORTED);
      where.win.BrowserCommands.addTabSplitView();
      return where.gBrowser.selectedTab?.splitview ? done() : refuse("Firefox did not make the split view");
    }

    function split_next_tab() {
      const where = focused_window();
      if (where.problem) return refuse(where.problem);
      const problem = can_start_split(where.tab);
      if (problem) return refuse(problem);
      const { gBrowser, tab } = where;
      if (!has_function(gBrowser, "addTabSplitView") || !Array.isArray(gBrowser.visibleTabs)) return refuse(NOT_SUPPORTED);
      const tabs = gBrowser.visibleTabs;
      const next = tabs[tabs.indexOf(tab) + 1];
      if (!next) return refuse("There is no next tab to split with");
      if (next.splitview) return refuse("The next tab is already in a split view");
      return gBrowser.addTabSplitView([tab, next], { insertBefore: tab }) ? done() : refuse("Firefox did not make the split view");
    }

    function unsplit() {
      const where = selected_split();
      if (where.problem) return refuse(where.problem);
      if (!has_function(where.split, "unsplitTabs")) return refuse(NOT_SUPPORTED);
      where.split.unsplitTabs();
      return done();
    }

    function close_both() {
      const where = selected_split();
      if (where.problem) return refuse(where.problem);
      if (!has_function(where.split, "close")) return refuse(NOT_SUPPORTED);
      where.split.close();
      return done();
    }

    // What an extension from before `pane.resize_focused` sends: the left pane, wherever the focus is.
    function resize({ steps }) {
      const where = selected_split();
      if (where.problem) return refuse(where.problem);
      const border = split_border(where);
      return border.problem ? refuse(border.problem) : move_border(border, steps);
    }

    // A border is { size, area, min, max, write }: the size in pixels of the one box it sets, the length a step is a share of, the box's limits, and the write of a new size. A { problem } is a border that cannot move.
    // The splitter between the panes sizes the first panel only, by its `width` attribute and inline width, and the second panel flexes. A key resize writes both as a drag does.
    // The limits are the ones Firefox's splitter keeps: the panel's min-width on either side.
    function split_border(where) {
      const { win, gBrowser, split } = where;
      const tabpanels = gBrowser.tabpanels;
      const panel_ids = tabpanels?.splitViewPanels;
      if (!Array.isArray(panel_ids) || gBrowser.activeSplitView !== split) return { problem: NOT_SUPPORTED };
      const first = panel_ids.length === 2 ? win.document.getElementById(panel_ids[0]) : null;
      if (!first) return { problem: NOT_SUPPORTED };
      const area = tabpanels.clientWidth;
      const min = parseFloat(win.getComputedStyle(first).minWidth) || 0;
      return { size: first.getBoundingClientRect().width, area, min, max: Math.max(min, area - min), write: (width) => set_first_width(where, first, width), panel_ids };
    }

    // A box that a drag left below the least size stays there, so a step that shrinks never grows it.
    function move_border({ size, area, min, max, write }, steps) {
      const wanted = Math.min(Math.max(size + steps * STEP_SHARE * area, min), Math.max(min, max));
      const next = Math.round(steps < 0 ? Math.min(size, wanted) : wanted);
      // Firefox records telemetry at each splitter command, so a key held at a limit writes nothing.
      if (next !== Math.round(size)) write(next);
      return done();
    }

    // Equal widths are half of the two panels together, which leaves the splitter out. The width goes in as a resize writes it, so Firefox keeps it across a tab switch.
    function equalize() {
      const where = selected_split();
      if (where.problem) return refuse(where.problem);
      const { win, gBrowser, split } = where;
      const panel_ids = gBrowser.tabpanels?.splitViewPanels;
      if (!Array.isArray(panel_ids) || panel_ids.length !== 2 || gBrowser.activeSplitView !== split) return refuse(NOT_SUPPORTED);
      const [first, second] = panel_ids.map((id) => win.document.getElementById(id));
      if (!first || !second) return refuse(NOT_SUPPORTED);
      set_first_width(where, first, (first.getBoundingClientRect().width + second.getBoundingClientRect().width) / 2);
      return done();
    }

    function set_first_width({ gBrowser, split }, first, width) {
      const rounded = Math.round(width);
      first.setAttribute("width", String(rounded));
      first.style.setProperty("width", `${rounded}px`);
      if (has_function(split, "resetRightPanelWidth")) split.resetRightPanelWidth();
      const tabpanels = gBrowser.tabpanels;
      if (has_function(tabpanels, "updateSplitterAriaAttributes")) {
        Promise.resolve(tabpanels.updateSplitterAriaAttributes()).catch((error) => core.log_once(`the splitter's aria values were not updated: ${error}`));
      }
    }

    function focus_page() {
      const where = focused_window();
      if (where.problem) return refuse(where.problem);
      return focus_tab_page(where.tab);
    }

    // Selecting the partner tab keeps the split and moves the focus to its page.
    function focus_split() {
      const where = selected_split();
      if (where.problem) return refuse(where.problem);
      const { gBrowser, split, tab } = where;
      const other = Array.isArray(split.tabs) ? split.tabs.find((each) => each !== tab) : undefined;
      if (!other || !has_function(other.linkedBrowser, "focus")) return refuse(NOT_SUPPORTED);
      gBrowser.selectedTab = other;
      return focus_tab_page(other);
    }

    // Focus whatever the sidebar shows, in this order: the open panel, the vertical tab strip, the launcher buttons. Only a sidebar that shows nothing opens, on the panel it showed last.
    async function focus_sidebar() {
      const where = focused_window();
      if (where.problem) return refuse(where.problem);
      const { win } = where;
      const sidebar = win.SidebarController;
      if (typeof sidebar?.isOpen !== "boolean" || !has_function(sidebar, "toggle")) return refuse(NOT_SUPPORTED);
      if (sidebar.isOpen) return focus_panel(win, sidebar);
      if (sidebar.launcherVisible === true) {
        if (win.gBrowser.tabContainer?.verticalMode === true) return focus_strip(win);
        // A false answer means the buttons did not take the focus, so a panel opens instead.
        if (has_function(sidebar.sidebarMain, "focusButtonGroup") && sidebar.sidebarMain.focusButtonGroup() === true) return done();
      }
      return open_last_panel(win, sidebar);
    }

    // Firefox focuses a panel's search box, where j and k type. An add-on's panel has no list DesertFox knows: its page sits in a browser of its own, where Firefox's own focus does not land and no key runs.
    function focus_panel(win, sidebar) {
      if (!has_function(sidebar.browser, "focus")) return refuse(NOT_SUPPORTED);
      sidebar.browser.focus();
      const addon_page = sidebar.browser.contentDocument?.getElementById?.("webext-panels-browser");
      if (has_function(addon_page, "focus")) addon_page.focus();
      core.sidebar_lists?.()?.focus(win);
      if (sidebar.currentID === PANEL_IDS.ai_chat) focus_chat_page(sidebar);
      return done();
    }

    // The chat's page sits in a browser of its own inside the panel. A plain focus of a shown chat stays on the panel's body, where no key runs. The chat moves the focus on the event Firefox's show fires.
    function focus_chat_page(sidebar) {
      const content = sidebar.browser.contentWindow;
      if (has_function(content, "dispatchEvent")) content.dispatchEvent(new content.CustomEvent("SidebarFocused", { bubbles: true }));
    }

    // The strip's own focused item is the selected tab, and the tab holds the DOM focus, which is where the sidebar key mode looks for the strip.
    // The tab gets the focus call itself, so this does not depend on the item setter moving the DOM focus.
    function focus_strip(win) {
      const strip = win.gBrowser.tabContainer;
      const tab = win.gBrowser.selectedTab;
      if (!("ariaFocusedItem" in strip) || !has_function(tab, "focus")) return refuse(NOT_SUPPORTED);
      strip.ariaFocusedItem = tab;
      tab.focus();
      return done();
    }

    // Firefox's own default for a sidebar never opened is the first panel in its table, History. Bookmarks is the plain choice.
    const open_last_panel = (win, sidebar) => open_panel(win, sidebar, typeof sidebar.lastOpenedId === "string" ? sidebar.lastOpenedId : "viewBookmarksSidebar");

    // ---- The sidebar's panels.

    // The fixed table the request's name indexes. An id never crosses the channel.
    const PANEL_IDS = { bookmarks: "viewBookmarksSidebar", history: "viewHistorySidebar", synced_tabs: "viewTabsSidebar", open_tabs: "viewOpenTabsSidebar", ai_chat: "viewGenaiChatSidebar" };
    const PANEL_WORDS = { bookmarks: "bookmarks", history: "history", synced_tabs: "synced tabs", open_tabs: "open tabs", ai_chat: "AI chat" };
    // Firefox settles a show on the panel's own load, which never comes when a hide replaces the panel meanwhile. The extension stops waiting at 2 s, so this answers first.
    const PANEL_WAIT_MS = 1800;
    // Per window, the newest panel request: { id, wanted, loading, answer, stop }. `id` is the panel Firefox was asked for, "" for a close. `wanted` is what a later key made of it meanwhile. An older request that settles later moves no focus.
    const latest_panel = new WeakMap();
    const request_on_its_way = (win) => (latest_panel.get(win)?.loading ? latest_panel.get(win) : undefined);

    function start_request(win, sidebar, id) {
      latest_panel.get(win)?.stop();
      const request = { id, wanted: id, loading: true, answer: undefined, stop: () => undefined };
      latest_panel.set(win, request);
      core.sidebar_lists?.()?.drop(win);
      let timer;
      const gave_up = new Promise((resolve) => {
        timer = win.setTimeout(() => {
          request.loading = false;
          resolve(request.wanted === "" ? end_closed(win, sidebar, request) : refuse("The sidebar is still opening"));
        }, PANEL_WAIT_MS);
      });
      request.answer = Promise.race([land(win, sidebar, request), gave_up]).finally(() => win.clearTimeout?.(timer));
      return request.answer;
    }

    const open_panel = start_request;
    const close_shown = (win, sidebar) => start_request(win, sidebar, "");

    // Until a request lands, Firefox can still report the panel from before it, and its toggle would hide that one or find none to hide. So a key that asks for it, or for a close, changes what the request ends on.
    function redirect(request, wanted) {
      request.wanted = wanted;
      return request.answer;
    }

    // Runs on after the cap gave its answer, so a slow panel still ends where it was wanted.
    async function land(win, sidebar, request) {
      const focused = panel_focused(win, sidebar, request.id);
      request.stop = focused.stop;
      try {
        await Promise.race([sidebar.toggle(request.id === "" ? sidebar.currentID : request.id), focused.moment]);
      } finally {
        request.loading = false;
        focused.stop();
      }
      if (latest_panel.get(win) !== request) return done();
      const { id, wanted } = request;
      if (wanted === "" && !win.closed) return end_closed(win, sidebar, request);
      // The panel loads before the toggle settles, and the user can close or switch windows meanwhile. The focus stays where they put it.
      if (win.closed || Services.focus?.activeWindow !== win) return refuse("The window lost the focus before the sidebar opened");
      if (wanted !== id && sidebar.currentID !== wanted) return open_panel(win, sidebar, wanted);
      // A show Firefox refused leaves the panel that was open. Only an id Firefox no longer has opens another panel in its place.
      if (!sidebar.isOpen || (sidebar.sidebars?.has?.(wanted) && sidebar.currentID !== wanted)) return refuse("The sidebar did not open");
      return focus_panel(win, sidebar);
    }

    function end_closed(win, sidebar, request) {
      if (!sidebar.isOpen) return done();
      return request.id === "" ? refuse("The panel did not close") : close_shown(win, sidebar);
    }

    // `moment` settles as Firefox gives the panel the focus, or at `stop`. Firefox's toggle also waits for the opening animation, and by then the user can have typed or moved the focus.
    // SidebarShown comes just before SidebarFocused, which goes to the panel's own window. The event of a panel that was still loading before this one has another address.
    function panel_focused(win, sidebar, id) {
      const url = sidebar.sidebars?.get?.(id)?.url;
      let stop;
      const moment = new Promise((resolve) => {
        const on_focused = () => resolve();
        const on_shown = () => {
          const content = sidebar.browser?.contentWindow;
          if (content?.location?.href === url) content.addEventListener("SidebarFocused", on_focused, { once: true });
        };
        const listens = has_function(win, "addEventListener") && typeof url === "string";
        if (listens) win.addEventListener("SidebarShown", on_shown);
        stop = () => {
          if (listens) {
            win.removeEventListener("SidebarShown", on_shown);
            // A window that another page replaced took its listener along.
            const content = sidebar.browser?.contentWindow;
            if (has_function(content, "removeEventListener")) content.removeEventListener("SidebarFocused", on_focused);
          }
          resolve();
        };
      });
      return { moment, stop };
    }

    function drop_requests() {
      for (const win of Services.wm.getEnumerator("navigator:browser")) {
        const request = latest_panel.get(win);
        latest_panel.delete(win);
        request?.stop();
      }
    }

    // Firefox's toggle does nothing in Customize mode, and its show does nothing in a popup window, so each gets its own reason here.
    function panel_window() {
      const where = focused_window();
      if (where.problem) return where;
      const { win } = where;
      const sidebar = win.SidebarController;
      if (typeof sidebar?.isOpen !== "boolean" || typeof sidebar.currentID !== "string" || !has_function(sidebar, "toggle") || !has_function(sidebar.sidebars, "get")) return { problem: NOT_SUPPORTED };
      if (sidebar.inSingleTabWindow === true) return { problem: "This window has no sidebar" };
      if (win.document.documentElement.hasAttribute?.("customizing")) return { problem: "The sidebar does not open in Customize mode" };
      return { win, sidebar };
    }

    // A panel that is not shown opens. A shown one takes the focus, and closes only with the focus already in it.
    async function toggle_panel({ panel }) {
      const { win, sidebar, problem } = panel_window();
      if (problem) return refuse(problem);
      const id = PANEL_IDS[panel];
      const entry = sidebar.sidebars.get(id);
      // Firefox keeps a panel whose pref is off in its table, not visible. A panel with no pref has no such field.
      if (!entry || entry.visible === false) return refuse(`The ${PANEL_WORDS[panel]} panel is off in Firefox`);
      return show_or_close(win, sidebar, id);
    }

    // Firefox 161 moved the chatbot code from resource:///modules to moz-src. An export that is gone gives a refusal, as for every Firefox internal here.
    const GENAI_URLS = ["moz-src:///browser/components/genai/GenAI.sys.mjs", "resource:///modules/GenAI.sys.mjs"];
    const NO_CHAT_PROVIDER = "Choose a chatbot in Firefox first";
    const CHAT_OFF = "The chatbot is off in Firefox";
    const CHAT_ASK_BUSY = "The chatbot is still starting";
    // `handleAskChat` has no cancel and settles only when the chatbot page has loaded, so a second press waits for that or for this long.
    const CHAT_ASK_HOLD_MS = 3000;
    // The longest the module waits for Firefox's prompt list. The extension's call waits this long beyond its usual answer time (`CHAT_ASK_ANSWER_MS` in src/commands/ai_chat.ts), so it never gives up before the module has answered.
    const CHAT_PROMPTS_WAIT_MS = 1500;
    const PROMPTS_TIMED_OUT = Symbol("prompts timed out");
    // The one ask that is starting, or null. Each ask frees only its own hold, so a late settle never frees a newer ask.
    let chat_hold = null;
    // The refusals of an ask in the words the user reads, in the order of CHAT_REFUSAL_TEXTS in src/shared/browser_module_protocol.ts, which test/browser_module/core.test.ts keeps equal. The last stands for any other refusal.
    const CHAT_PRIVATE = "Asking the chatbot is off in private windows";
    const CHAT_SMART_WINDOW = "Asking the chatbot is off in a Smart Window";
    const CHAT_NO_PROMPT = "Firefox does not offer that prompt";
    const CHAT_PROMPTS_SLOW = "Firefox took too long to list its prompts";
    const CHAT_CHANGED = "The window or the chatbot changed while the prompt loaded";
    const CHAT_CALL_FAILED = "Firefox could not ask the chatbot";
    // The last two are for the visual part, which refuses an empty selection itself, and for any refusal the list does not name.
    const CHAT_REFUSALS = [CHAT_ASK_BUSY, CHAT_OFF, NO_CHAT_PROVIDER, NOT_SUPPORTED, CHAT_PRIVATE, CHAT_SMART_WINDOW, CHAT_NO_PROMPT, CHAT_PROMPTS_SLOW, CHAT_CHANGED, CHAT_CALL_FAILED, "Select some text first", "The chatbot could not be asked here"];

    // Firefox's own entry points hide while the chatbot is off, but `handleAskChat` checks neither switch.
    const chatbot_is_off = (gen_ai) => gen_ai.isBlocked === true || !Services.prefs.getBoolPref("browser.ml.chat.enabled", true);

    // Hands the selected text to Firefox's chatbot with one of its own prompts. Firefox builds the final prompt and sends it to the provider the user chose. The request answers once the call has started and never awaits it: with no provider Firefox waits for onboarding, which can take forever, so that case is refused first.
    // The hold timer comes from Timer.sys.mjs and not from the window, so closing the window cannot leave the hold on.
    // `tab_id`, when the extension names the tab that asked, must be the selected tab of the focused window, so a selection never goes out after the user switched away. An older extension leaves it out. The ask for a feature names none and takes the tab selected when it starts. Either way the tab is checked again before the call.
    async function ask_chat({ prompt, text, tab_id }) {
      if (chat_hold) return refuse(CHAT_ASK_BUSY);
      const set_timer = export_of("resource://gre/modules/Timer.sys.mjs", "setTimeout");
      const clear_timer = export_of("resource://gre/modules/Timer.sys.mjs", "clearTimeout");
      if (typeof set_timer !== "function" || typeof clear_timer !== "function") return refuse(NOT_SUPPORTED);
      const hold = {};
      chat_hold = hold;
      const release = () => {
        clear_timer(timer);
        if (chat_hold === hold) chat_hold = null;
      };
      const timer = set_timer(release, CHAT_ASK_HOLD_MS);
      let started = false;
      try {
        const { win, problem } = focused_window();
        if (problem) return refuse(problem);
        const asking_tab = win.gBrowser.selectedTab;
        if (tab_id !== undefined) {
          const tracker = export_of("resource://gre/modules/ExtensionParent.sys.mjs", "ExtensionParent")?.apiManager?.global?.tabTracker;
          let selected_id;
          try {
            selected_id = tracker.getId(asking_tab);
          } catch (_) {
            return refuse(NOT_SUPPORTED);
          }
          if (selected_id !== tab_id) return refuse("The tab that asked is no longer selected");
        }
        if (export_of("resource://gre/modules/PrivateBrowsingUtils.sys.mjs", "PrivateBrowsingUtils").isWindowPrivate(win)) return refuse(CHAT_PRIVATE);
        const gen_ai = GENAI_URLS.map((url) => export_of(url, "GenAI")).find((each) => has_function(each, "getContextualPrompts") && has_function(each, "handleAskChat"));
        if (!gen_ai) return refuse(NOT_SUPPORTED);
        if (chatbot_is_off(gen_ai)) return refuse(CHAT_OFF);
        // In a Smart Window `handleAskChat` sends the text to the Smart Window assistant, not to the chatbot the user chose.
        const smart_window = export_of("moz-src:///browser/components/aiwindow/ui/modules/AIWindow.sys.mjs", "AIWindow");
        if (has_function(smart_window, "isAIWindowActive") && smart_window.isAIWindowActive(win)) return refuse(CHAT_SMART_WINDOW);
        const provider = Services.prefs.getStringPref("browser.ml.chat.provider", "");
        if (provider === "") return refuse(NO_CHAT_PROVIDER);
        // The provider is part of Firefox's own context, and its targeting of the quiz prompt reads it. The title and the address are built as Firefox's own menu builds them (`addAskChatItems`): its prompt prefix names the tab title, and in some languages the address, and it sends a missing one as a raw placeholder.
        const page_uri = asking_tab.linkedBrowser?.currentURI;
        const context = {
          contentType: "selection",
          selection: text,
          window: win,
          entry: "shortcuts",
          provider,
          tabTitle: (asking_tab.labelIsContentTitle && asking_tab.label) || "",
          url: page_uri ? page_uri.asciiHost + page_uri.filePath : "",
        };
        const wait = new Promise((resolve) => set_timer(() => resolve(PROMPTS_TIMED_OUT), CHAT_PROMPTS_WAIT_MS));
        const offered = await Promise.race([Promise.resolve(gen_ai.getContextualPrompts(context)), wait]);
        if (offered === PROMPTS_TIMED_OUT) return refuse(CHAT_PROMPTS_SLOW);
        const chosen = Array.isArray(offered) ? offered.find((each) => each?.id === prompt) : undefined;
        if (!chosen) return refuse(CHAT_NO_PROMPT);
        // The list took time. The window may have closed or lost the focus, and the chatbot may have been switched off or moved to another provider. With none, Firefox would wait for onboarding.
        const provider_now = Services.prefs.getStringPref("browser.ml.chat.provider", "");
        if (win.closed || Services.focus?.activeWindow !== win || win.gBrowser.selectedTab !== asking_tab || chatbot_is_off(gen_ai) || provider_now !== provider) return refuse(CHAT_CHANGED);
        started = true;
        try {
          Promise.resolve(gen_ai.handleAskChat(chosen, context)).then(release, release);
        } catch (_) {
          release();
          return refuse(CHAT_CALL_FAILED);
        }
        return done();
      } finally {
        if (!started) release();
      }
    }

    // The same ask for a feature that has the selected text itself: visual mode on a page of the module's own. A refusal carries its place in CHAT_REFUSALS, which the feature shows as a notice.
    async function ask_chat_for_feature(prompt, text) {
      const answer = await ask_chat({ prompt, text });
      if (answer.ok) return answer;
      const place = CHAT_REFUSALS.indexOf(answer.error);
      return { ...answer, code: place === -1 ? CHAT_REFUSALS.length - 1 : place };
    }
    if (has_function(core, "share_chat_ask")) core.share_chat_ask(ask_chat_for_feature);

    // `close_unfocused`: an add-on panel is toggled from the command line, which holds the focus, so a shown one closes whatever has the focus.
    function show_or_close(win, sidebar, id, close_unfocused = false) {
      const on_its_way = request_on_its_way(win);
      if (on_its_way && (on_its_way.id === id || sidebar.currentID === id)) return redirect(on_its_way, close_unfocused ? "" : id);
      if (!sidebar.isOpen || sidebar.currentID !== id) return open_panel(win, sidebar, id);
      return close_unfocused || panel_has_focus(win) ? close_shown(win, sidebar) : focus_panel(win, sidebar);
    }

    // The sidebar's table maps Firefox's panel ids to entries. An add-on's entry has an own `extensionId`. The scan finds the entry by that field alone, so a key without it (a built-in panel, the Customize panel) is never reached, whatever the request says. The request's text is never used as a key of the table.
    function addon_entries(sidebar) {
      const found = [];
      for (const [key, entry] of sidebar.sidebars) {
        if (typeof key === "string" && entry && typeof entry === "object" && Object.hasOwn(entry, "extensionId") && typeof entry.extensionId === "string") found.push({ key, entry });
      }
      return found;
    }

    // The refusal says nothing of the entries, so a request cannot probe which add-ons have a panel or what they call it.
    const NO_ADDON_PANEL = "No sidebar panel of that add-on in this window";

    async function toggle_addon_panel({ addon }) {
      const { win, sidebar, problem } = panel_window();
      if (problem) return refuse(problem);
      if (typeof sidebar.sidebars[Symbol.iterator] !== "function") return refuse(NOT_SUPPORTED);
      const found = addon_entries(sidebar).find((each) => each.entry.extensionId === addon);
      if (!found || found.entry.visible === false) return refuse(NO_ADDON_PANEL);
      return show_or_close(win, sidebar, found.key, true);
    }

    // At most this many add-ons, each with a title cut to this many characters and no control characters. The extension checks again.
    const MAX_ADDON_PANELS = 32;
    // MAX_ADDON_ID_CHARS of src/shared/browser_module_protocol.ts. The extension checks each id against the full pattern.
    const MAX_ADDON_ID_CHARS = 128;
    const MAX_ADDON_PANEL_TITLE_CHARS = 48;

    // The add-ons that have a panel in the focused window, as JSON text [{id, title}]. The title is the add-on's own text.
    async function list_addon_panels() {
      const { sidebar, problem } = panel_window();
      if (problem) return refuse(problem);
      if (typeof sidebar.sidebars[Symbol.iterator] !== "function") return refuse(NOT_SUPPORTED);
      const rows = [];
      for (const { entry } of addon_entries(sidebar)) {
        if (rows.length >= MAX_ADDON_PANELS) break;
        if (entry.visible === false || entry.extensionId.length > MAX_ADDON_ID_CHARS) continue;
        const title = typeof entry.title === "string" ? entry.title : "";
        rows.push({ id: entry.extensionId, title: [...title.replace(/[\p{Cc}\p{Cf}\p{Cs}]/gu, " ").replace(/\s+/g, " ").trim()].slice(0, MAX_ADDON_PANEL_TITLE_CHARS).join("") });
      }
      return { ok: true, value: JSON.stringify(rows) };
    }

    async function close_panel() {
      const { win, sidebar, problem } = panel_window();
      if (problem) return refuse(problem);
      const on_its_way = request_on_its_way(win);
      if (on_its_way) return redirect(on_its_way, "");
      return sidebar.isOpen ? close_shown(win, sidebar) : refuse("No sidebar panel is open");
    }

    // The panel's document, or its header or frame in the window. The launcher and the tab strip are the sidebar but no panel.
    function panel_has_focus(win) {
      const element = has_function(core, "focused_element") ? core.focused_element(win) : undefined;
      if (!element) return false;
      if (element.ownerDocument === win.SidebarController.browser?.contentDocument) return true;
      return element.ownerDocument === win.document && closest_across_shadows(element, "#sidebar-box");
    }

    // DevTools loads on first use. The shim says whether it has, so a call here never loads it: with DevTools never opened there is no toolbox to focus.
    function focus_devtools() {
      const where = focused_window();
      if (where.problem) return refuse(where.problem);
      const { toolbox, problem } = docked_toolbox(where.tab);
      return problem ? refuse(problem) : focus_toolbox(toolbox);
    }

    function docked_toolbox(tab) {
      const shim = export_of("chrome://devtools-startup/content/DevToolsShim.sys.mjs", "DevToolsShim");
      if (!has_function(shim, "isInitialized") || !has_function(shim, "getToolboxForTab")) return { problem: NOT_SUPPORTED };
      const toolbox = shim.isInitialized() ? shim.getToolboxForTab(tab) : null;
      if (!toolbox) return { problem: "DevTools is not open for this tab" };
      if (toolbox.hostType === "window") return { problem: "DevTools is in its own window, so it is not docked here" };
      if (!DOCKED_HOSTS.includes(toolbox.hostType)) return { problem: "DevTools is not docked in this window" };
      return { toolbox };
    }

    function focus_toolbox(toolbox) {
      // focusTool throws while the toolbox closes (its document is gone) or before the tool's frame exists.
      try {
        if (has_function(toolbox, "focusTool") && typeof toolbox.currentToolId === "string") toolbox.focusTool(toolbox.currentToolId);
        else if (has_function(toolbox.win, "focus")) toolbox.win.focus();
        else return refuse(NOT_SUPPORTED);
      } catch (_) {
        return refuse("DevTools is not ready to take the focus");
      }
      settle_quietly(toolbox);
      return done();
    }

    // ---- The Inspector's markup tree takes the focus wherever the Inspector comes up: eD, F12, Ctrl+Shift+I, its tab, gt and gT, Ctrl+Shift+C and the inspect hint. Firefox's own focus call lands on the panel's document, where j and k find no tree line until a click.

    const INSPECTOR_TREE = "#root > [role=tree]";

    // Firefox emits `select` on the toolbox and `toolbox-ready` on DevTools itself, and a handler that throws there would break DevTools' own emit.
    function settle_quietly(toolbox) {
      try {
        settle_inspector_focus(toolbox);
      } catch (error) {
        core.log_once(`the Inspector tree did not take the focus: ${error}`);
      }
    }

    // Moves the focus onto the markup tree when it sits where Firefox leaves it (the toolbox, the panel's frame or document, the markup frame or document, or nowhere), so a rule view, the search box or the split console the user left keeps its focus, and so do the page, the address bar and another window. A tree that is not there yet leaves today's landing: the toolbox takes the focus when its markup view loads.
    function settle_inspector_focus(toolbox) {
      if (toolbox.currentToolId !== "inspector" || !DOCKED_HOSTS.includes(toolbox.hostType) || !has_function(core, "focused_element")) return false;
      const toolbox_document = toolbox.doc;
      const toolbox_frame = toolbox_document?.documentElement ? frame_around(toolbox_document.documentElement) : undefined;
      const win = toolbox_frame?.ownerDocument?.defaultView;
      if (!win || Services.focus?.activeWindow !== win || !core.may_act(win)) return false;
      if (has_function(toolbox_frame, "checkVisibility") && !toolbox_frame.checkVisibility({ visibilityProperty: true })) return false;
      const panel_frame = toolbox_document.getElementById?.("toolbox-panel-iframe-inspector");
      const markup_frame = panel_frame?.contentDocument?.querySelector?.("#markup-box iframe");
      const tree = markup_frame?.contentDocument?.querySelector?.(INSPECTOR_TREE);
      if (!tree) return false;
      const focused = core.focused_element(win);
      const where_firefox_leaves_it = (node) => node === panel_frame || node === markup_frame || [toolbox_document, panel_frame.contentDocument, markup_frame.contentDocument].some((doc) => node.ownerDocument === doc && is_bare(node));
      if (focused && !(holds_focus(toolbox_frame, focused) && where_firefox_leaves_it(focused))) return false;
      return takes_focus(tree);
    }

    // The toolboxes this module listens to, with their handlers.
    const watched_toolboxes = new Map();

    function watch_toolbox(toolbox) {
      if (watched_toolboxes.has(toolbox) || !has_function(toolbox, "on") || !has_function(toolbox, "off")) return;
      const handlers = { select: () => settle_quietly(toolbox), destroy: () => unwatch_toolbox(toolbox) };
      watched_toolboxes.set(toolbox, handlers);
      for (const [event, handler] of Object.entries(handlers)) toolbox.on(event, handler);
    }

    function unwatch_toolbox(toolbox) {
      const handlers = watched_toolboxes.get(toolbox);
      if (!handlers) return;
      watched_toolboxes.delete(toolbox);
      try {
        for (const [event, handler] of Object.entries(handlers)) toolbox.off(event, handler);
      } catch (error) {
        core.log_once(`a toolbox kept its select handler: ${error}`);
      }
    }

    // `select` fires inside the toolbox's own open, before `toolbox-ready`, so a fresh toolbox settles here too. The shim keeps a listener until DevTools loads, so a start before the first toolbox needs no load.
    function listen_for_toolboxes() {
      const shim = export_of("chrome://devtools-startup/content/DevToolsShim.sys.mjs", "DevToolsShim");
      if (!has_function(shim, "on") || !has_function(shim, "off")) return;
      const on_toolbox_ready = (toolbox) => {
        watch_toolbox(toolbox);
        settle_quietly(toolbox);
      };
      shim.on("toolbox-ready", on_toolbox_ready);
      if (has_function(shim, "isInitialized") && shim.isInitialized() && has_function(shim, "getToolboxes")) for (const toolbox of shim.getToolboxes()) watch_toolbox(toolbox);
      if (!has_function(core, "on_shut_down")) return;
      core.on_shut_down(() => {
        shim.off("toolbox-ready", on_toolbox_ready);
        for (const toolbox of [...watched_toolboxes.keys()]) unwatch_toolbox(toolbox);
      });
    }

    // ---- The pane graph: the panes a direction moves between. It is read anew for each move, so a pane that closed or hid since the key is no target.

    // Edges this near, in screen pixels, count as level, and a shared edge this short as none: borders and splitters put a pixel between two panes.
    const EDGE_SLACK = 2;
    const NOTHING_TOWARD = { left: "Nothing to focus on the left", right: "Nothing to focus on the right", up: "Nothing to focus above", down: "Nothing to focus below" };
    // `lies`: the pane starts and ends farther on that side. It can overlap the start, as a launcher that expands on hover lies over the page. `gap` is below 0 then.
    const TOWARD = {
      left: { lies: (from, to) => to.left < from.left && to.right < from.right, gap: (from, to) => from.left - to.right },
      right: { lies: (from, to) => to.left > from.left && to.right > from.right, gap: (from, to) => to.left - from.right },
      up: { lies: (from, to) => to.top < from.top && to.bottom < from.bottom, gap: (from, to) => from.top - to.bottom },
      down: { lies: (from, to) => to.top > from.top && to.bottom > from.bottom, gap: (from, to) => to.top - from.bottom },
    };
    const facing_length = (from, to, direction) =>
      direction === "left" || direction === "right" ? Math.min(from.bottom, to.bottom) - Math.max(from.top, to.top) : Math.min(from.right, to.right) - Math.max(from.left, to.left);

    // When each pane last had the focus at a pane key, by its root element. Weak, so a closed pane's element goes away.
    const last_focused = new WeakMap();
    let focus_count = 0;
    const remember_focus = (pane) => void (pane?.root && last_focused.set(pane.root, ++focus_count));
    // The element of a DevTools pane that had the focus when a pane key left it.
    const last_elements = new WeakMap();

    // Each pane as { root, kind, focus }, the `tab` of a page or its DevTools, the `toolbox` of DevTools and the `in_its_tab` that selects its tab ahead of a focus call, and `printing` for a pane of the print dialog. A page's root is its browser's stack: in Responsive Design Mode the browser has the device's size and scrolls in it. DevTools is one pane here, docked inside the panel of its own tab, and a split view shows the DevTools of both its tabs. An open print dialog covers its tab's page, and its settings and preview are panes in the page's place.
    function open_panes({ win, gBrowser, tab }) {
      const panes = [];
      const partners = Array.isArray(tab.splitview?.tabs) ? tab.splitview.tabs.filter((each) => each !== tab) : [];
      for (const shown of [tab, ...partners]) {
        if (shown.closing) continue;
        const in_its_tab = (focus) => () => {
          if (gBrowser.selectedTab !== shown) gBrowser.selectedTab = shown;
          return focus();
        };
        const print_panes = core.print_panes?.(win, shown.linkedBrowser);
        if (print_panes) panes.push(...print_panes.map(({ root, focus }) => ({ root, kind: "page", tab: shown, printing: true, focus: in_its_tab(() => (focus() ? done() : refuse("The print dialog did not take the focus"))) })));
        else panes.push({ root: page_root(shown), kind: "page", tab: shown, focus: in_its_tab(() => focus_tab_page(shown)) });
        const { toolbox } = docked_toolbox(shown);
        if (toolbox) panes.push({ kind: "devtools", tab: shown, toolbox, root: win.document.getElementById(shown.linkedPanel)?.querySelector?.(".devtools-toolbox-iframe"), in_its_tab, focus: in_its_tab(() => focus_toolbox(toolbox)) });
      }
      const sidebar = win.SidebarController;
      if (sidebar?.isOpen === true) panes.push({ root: win.document.getElementById("sidebar-box"), kind: "sidebar", border: () => panel_border(win), focus: () => focus_panel(win, sidebar) });
      if (sidebar?.launcherVisible === true) panes.push({ root: sidebar.sidebarMain, kind: "sidebar", border: () => launcher_border(win, sidebar), focus: () => focus_launcher(win, sidebar) });
      return panes.filter(({ root }) => root);
    }

    const page_root = (tab) => tab.linkedBrowser?.closest?.(".browserStack") ?? tab.linkedBrowser;

    function focus_launcher(win, sidebar) {
      if (win.gBrowser.tabContainer?.verticalMode === true) return focus_strip(win);
      const took_focus = has_function(sidebar.sidebarMain, "focusButtonGroup") && sidebar.sidebarMain.focusButtonGroup() === true;
      return took_focus ? done() : refuse("The sidebar buttons did not take the focus");
    }

    // The element's rectangle on the screen, or undefined when it does not show.
    function place_on_screen(win, element) {
      if (!has_function(element, "getBoundingClientRect") || (has_function(element, "checkVisibility") && !element.checkVisibility({ visibilityProperty: true }))) return undefined;
      const box = element.getBoundingClientRect();
      if (box.width < 1 || box.height < 1) return undefined;
      const { x, y, width, height } = win.windowUtils.toScreenRect(box.left, box.top, box.width, box.height);
      return { left: x, top: y, right: x + width, bottom: y + height };
    }

    // The element of the window's own document that holds `element`: itself, or the frame it is in. Null and undefined for none.
    function element_in_window(win, element) {
      return [...with_frames(element)].find((node) => node.ownerDocument === win.document);
    }

    const frame_around = (node) => node.ownerDocument?.defaultView?.frameElement ?? node.ownerDocument?.defaultView?.browsingContext?.embedderElement;

    // The element, then each frame around it.
    function* with_frames(element) {
      for (let node = element, depth = 0; node && depth <= 8; node = frame_around(node), depth++) yield node;
    }

    // Across shadow roots: the launcher's buttons sit in the shadow root of <sidebar-main>.
    function within(node, root) {
      for (let depth = 0; node && depth < 8; node = node.getRootNode?.()?.host, depth++) {
        if (node === root || root?.contains?.(node)) return true;
      }
      return false;
    }

    // Undefined with the focus outside every pane (a toolbar, the address bar) or nowhere.
    function pane_with_focus(win, panes) {
      for (const node of with_frames(core.focused_element?.(win))) {
        const pane = panes.find(({ root }) => within(node, root));
        if (pane) return pane;
      }
      return undefined;
    }

    const shown_panes = (where) =>
      open_panes(where)
        .map((pane) => ({ ...pane, at: place_on_screen(where.win, pane.root) }))
        .filter(({ at }) => at);

    // ---- The panes inside DevTools. A focus move sees them in place of the one DevTools pane, which a resize needs.

    // The panes of each tool by the address of its document, the one a focus on the bare document belongs to first. `entries` names what takes the focus in a pane, the best first.
    // The nearest edge wins over the last focus, so the roots of panes beside each other must be level. `bar` names a toolbar above a root whose neighbours reach up beside it. It counts as the edge of that root, and its own buttons still start a move from their place. Class names change between Firefox releases: a root that finds nothing is no pane, and a tool with none is one pane.
    const TAB_STOP = "[tabindex='0']";
    const TOOLS = [
      {
        url: "chrome://devtools/content/inspector/index.xhtml",
        panes: [
          { root: "#inspector-main-content", entries: ["#markup-box iframe"] },
          { root: "#inspector-rules-container", entries: ["#ruleview-container-focusable"] },
          { root: "#inspector-sidebar", entries: ["#ruleview-container-focusable", "#computed-container-focusable", TAB_STOP] },
        ],
      },
      {
        url: "chrome://devtools/content/debugger/index.html",
        panes: [
          { root: ".editor-pane", entries: [".cm-content, .CodeMirror textarea", TAB_STOP] },
          { root: ".sources-panel", entries: [".tree", TAB_STOP] },
          { root: ".secondary-panes-wrapper", entries: [TAB_STOP, "button"] },
        ],
      },
      {
        url: "chrome://devtools/content/netmonitor/index.html",
        panes: [
          { root: ".request-list-container", entries: [".requests-list-row-group", TAB_STOP] },
          { root: ".network-details-bar", entries: [TAB_STOP, "button"] },
          { root: ".network-action-bar", entries: ["input, textarea", TAB_STOP] },
        ],
      },
      {
        url: "chrome://devtools/content/webconsole/index.html",
        panes: [
          { root: ".webconsole-output", bar: ".narrow .webconsole-filterbar-secondary", entries: [] },
          { root: ".jsterm-input-container", entries: [".cm-content, .CodeMirror textarea"] },
          // The sidebar itself starts beside the filter bar, above the output.
          { root: ".webconsole-app > .sidebar > .sidebar-contents", entries: [TAB_STOP] },
        ],
      },
    ];

    // The frames of the tools in the toolbox document, of which the selected tool and the split console show.
    function tool_panes(toolbox_frame) {
      const frames = [...(toolbox_frame?.contentDocument?.querySelectorAll?.(".toolbox-panel-iframe") ?? [])];
      return frames.filter(place_in_devtools).flatMap((frame) => {
        const doc = frame.contentDocument;
        const tool = TOOLS.find(({ url }) => String(doc?.documentURI).startsWith(url));
        const found = (tool?.panes ?? []).map(({ root, bar, entries }) => ({ root: doc.querySelector(root), bar: bar && doc.querySelector(bar), entries })).filter(({ root }) => root && place_in_devtools(root));
        return found.length > 0 ? found : [{ root: frame, entries: [] }];
      }).map(({ root, bar, entries }) => {
        const at = place_in_devtools(root);
        const bar_at = bar && place_in_devtools(bar);
        return { root, kind: "devtools", entries, at, at_with_bar: bar_at ? { ...at, top: Math.min(at.top, bar_at.top) } : at, focus: () => focus_tool_pane(root, entries) };
      });
    }

    // The part of an element that shows through every frame around it. Each document measures its own elements, which puts the zoom of DevTools into the result.
    function place_in_devtools(element) {
      let at;
      for (const node of with_frames(element)) {
        const view = node.ownerDocument?.defaultView;
        const shown = has_function(view?.windowUtils, "toScreenRect") ? place_on_screen(view, node) : undefined;
        if (!shown) return undefined;
        at = at ? { left: Math.max(at.left, shown.left), top: Math.max(at.top, shown.top), right: Math.min(at.right, shown.right), bottom: Math.min(at.bottom, shown.bottom) } : shown;
      }
      return at && at.right - at.left >= 1 && at.bottom - at.top >= 1 ? at : undefined;
    }

    function focus_tool_pane(root, entries) {
      // The tool can close or draw anew while the focus moves.
      try {
        const kept = last_elements.get(root)?.deref();
        const inside = kept && holds_focus(root, kept) ? [kept] : [];
        const entry = (selector) => [...root.querySelectorAll(selector)].find((element) => element.disabled !== true && element.checkVisibility({ visibilityProperty: true }));
        for (const element of [...inside, ...entries.map(entry), root]) if (element && takes_focus(element)) return done();
        // Such a pane, the console's output, is the first of its tool, so the bare document stands for it at the next move.
        const doc = root.ownerDocument;
        doc.defaultView.focus();
        doc.activeElement?.blur?.();
      } catch (_) {
        return refuse("DevTools is not ready to take the focus");
      }
      return done();
    }

    function takes_focus(element) {
      const doc = element.ownerDocument;
      doc.defaultView.focus();
      element.focus();
      return doc.activeElement === element;
    }

    // Through frames, such as the markup view's. A frame that loaded anew has no way up from its old elements.
    const holds_focus = (root, element) => [...with_frames(element)].some((node) => within(node, root));

    const is_bare = (node) => node === node.ownerDocument?.body || node === node.ownerDocument?.documentElement;

    // A toolbar of DevTools starts a move from its own place. The bare document of a tool stands for its first pane, that of the toolbox for the first pane of all.
    function start_in_devtools(focused, panes) {
      if (!is_bare(focused)) return { at: place_in_devtools(focused), kind: "devtools" };
      return panes.find(({ root }) => [...with_frames(root)].some((node) => node.ownerDocument === focused.ownerDocument));
    }

    // What a focus move goes between.
    function focus_panes(where) {
      if (where.devtools_window) return tool_panes(where.toolbox_frame);
      return shown_panes(where).flatMap((pane) => {
        const inner = pane.toolbox ? tool_panes(pane.root) : [];
        return inner.length > 0 ? inner.map((each) => ({ ...each, tab: pane.tab, toolbox: pane.toolbox, focus: pane.in_its_tab(each.focus) })) : [pane];
      });
    }

    // Notes the element with the focus too, so a pane key comes back to it.
    function leave_pane(win, pane) {
      remember_focus(pane);
      const focused = pane?.entries ? core.focused_element?.(win) : undefined;
      if (focused && !is_bare(focused) && holds_focus(pane.root, focused)) last_elements.set(pane.root, new WeakRef(focused));
      else if (pane?.entries) last_elements.delete(pane.root);
    }

    // Where a move starts. A toolbar starts it from its own place. A popup, and a focus that is nowhere, start it from the selected tab's page, or the print dialog over it.
    function start_of({ win, tab, toolbox_frame }, panes) {
      const pane = pane_with_focus(win, panes);
      if (pane) return pane;
      const focused = core.focused_element(win);
      const node = element_in_window(win, focused);
      if (focused && node !== focused && node?.classList?.contains("devtools-toolbox-iframe")) {
        const start = start_in_devtools(focused, panes);
        if (start?.at) return start;
      }
      if (toolbox_frame) return panes[0];
      const nowhere = !node || node === win.document.documentElement || node === win.document.body || !!node.closest?.("panel, menupopup");
      const at = nowhere ? undefined : place_on_screen(win, node);
      return at ? { at } : panes.find((pane) => pane.kind === "page" && pane.tab === tab);
    }

    // The nearest pane on that side that faces the start. Panes level with each other (a page and the DevTools below it, seen from the sidebar) go by the last focus, then by the longer facing edge.
    function neighbour(start, panes, direction) {
      const facing = panes
        .filter(({ at }) => TOWARD[direction].lies(start.at, at))
        .map((pane) => ({ pane, gap: Math.max(0, TOWARD[direction].gap(start.at, pane.at_with_bar ?? pane.at)), length: facing_length(start.at, pane.at, direction), focused: last_focused.get(pane.root) ?? 0 }))
        .filter(({ length }) => length > EDGE_SLACK);
      const nearest = Math.min(...facing.map(({ gap }) => gap));
      const level = facing.filter(({ gap }) => gap <= nearest + EDGE_SLACK);
      return level.sort((a, b) => b.focused - a.focused || b.length - a.length)[0]?.pane;
    }

    // A pane this Firefox shows and the graph cannot see can be nearer than the target: DevTools from a page with no shim, the sidebar on its side with no controller. A page next to a page needs neither.
    function misses_a_pane(where, start, target, direction) {
      if (where.devtools_window || start.kind === "sidebar" || target?.kind === "page") return false;
      if (docked_toolbox(where.tab).problem === NOT_SUPPORTED) return true;
      return !target && typeof where.win.SidebarController?.isOpen !== "boolean" && sidebar_side_of(where.win) === direction;
    }

    // Never opens anything: a pane that does not show is no pane.
    function focus_toward({ direction }) {
      const where = window_of_panes();
      if (where.problem) return refuse(where.problem);
      const { win } = where;
      if (!Object.hasOwn(TOWARD, direction) || !has_function(core, "focused_element") || !has_function(win.windowUtils, "toScreenRect")) return refuse(NOT_SUPPORTED);
      const panes = focus_panes(where);
      if (where.devtools_window && panes.length === 0) return refuse("DevTools is not ready to take the focus");
      const start = start_of(where, panes);
      const target = start && neighbour(start, panes, direction);
      if (start && misses_a_pane(where, start, target, direction)) return refuse(NOT_SUPPORTED);
      if (!target) return refuse(NOTHING_TOWARD[direction]);
      leave_pane(win, start);
      const result = target.focus();
      if (result.ok) remember_focus(target);
      return result;
    }

    // A window key (the state's `window_keys`). The core hears the chord in the active window, a browser's or a DevTools one, and the move runs in no other.
    function window_key_toward(win, direction) {
      if (Services.focus?.activeWindow !== win) return refuse(NOT_SUPPORTED);
      const result = focus_toward({ direction });
      return result.error === NOTHING_TOWARD[direction] ? { ok: false, notice: `pane_none_${direction}` } : result;
    }

    function focus_tab_page(tab) {
      // A prompt over the page takes the focus, as it does when Firefox switches to its tab: keys typed next go to the prompt and not to the page behind it.
      const shown = tab.linkedBrowser?.hasAttribute?.("tabDialogShowing") === true ? tab.linkedBrowser.tabDialogBox : tab.linkedBrowser;
      if (!has_function(shown, "focus")) return refuse(NOT_SUPPORTED);
      core.end_focus_turn(tab.ownerDocument?.defaultView);
      shown.focus();
      return done();
    }

    // There and back. In a split view the selected tab is the pane that had the focus, so the way back needs no memory.
    function toggle_sidebar_focus() {
      const where = focused_window();
      if (where.problem) return refuse(where.problem);
      // A panel on its way decides where the focus ends, from the sidebar as from the page.
      const on_its_way = request_on_its_way(where.win);
      if (on_its_way && on_its_way.wanted !== "") return on_its_way.answer;
      return in_sidebar(where.win, element_in_window(where.win, core.focused_element?.(where.win))) ? focus_page() : focus_sidebar();
    }

    const focus_by_region = { page: focus_page, split: focus_split, sidebar: toggle_sidebar_focus, devtools: focus_devtools };

    function focus_region({ region }) {
      if (!Object.hasOwn(focus_by_region, region)) return refuse(NOT_SUPPORTED);
      // Only a tie between panes reads it, so an error here costs no focus.
      try {
        const where = focused_window();
        if (!where.problem) leave_pane(where.win, pane_with_focus(where.win, focus_panes(where)));
      } catch (error) {
        core.log_once(`the pane with the focus was not noted: ${error}`);
      }
      return focus_by_region[region]();
    }

    // The panes by where they show, so a right-to-left window needs no special case.
    function pane_toward(win, tab, direction) {
      const other = Array.isArray(tab.splitview.tabs) ? tab.splitview.tabs.find((each) => each !== tab) : undefined;
      const left_edge = (each) => win.document.getElementById(each?.linkedPanel)?.getBoundingClientRect?.().left;
      const [own_left, other_left] = [left_edge(tab), left_edge(other)];
      if (typeof own_left !== "number" || typeof other_left !== "number" || !has_function(other.linkedBrowser, "focus")) return { problem: NOT_SUPPORTED };
      const other_is_left = other_left < own_left;
      return (direction === "left") === other_is_left ? { tab: other } : {};
    }

    // Firefox's sidebar sits at the start of the window unless moved to the end, and the start is the right side in a right-to-left window.
    function sidebar_side_of(win) {
      if (typeof win.RTL_UI !== "boolean") return undefined;
      let at_start;
      try {
        at_start = Services.prefs.getBoolPref("sidebar.position_start", true);
      } catch (_) {
        return undefined;
      }
      return at_start !== win.RTL_UI ? "left" : "right";
    }

    // ---- Resizes of the pane with the focus. A pane grows along the border it can move, so the dock side, the sidebar's side and a right-to-left window need no rule of their own.

    const FIXED = { width: "Firefox fixes this width", height: "Firefox fixes this height" };
    const NO_BORDER = { width: "No side border to move here", height: "No border to move up or down here" };
    // For a box with no minimum of its own: Firefox collapses a strip dragged below this. A side dock has its minimum inline, except where Firefox cannot read the DevTools zoom.
    const MIN_BOX_PX = 100;

    function resize_focused({ axis, steps }) {
      const where = focused_window();
      if (where.problem) return refuse(where.problem === IN_DEVTOOLS_WINDOW ? "DevTools is in its own window, which the window manager sizes" : where.problem);
      const { win, tab } = where;
      if (!Object.hasOwn(NO_BORDER, axis) || !has_function(core, "focused_element") || !has_function(win.windowUtils, "toScreenRect")) return refuse(NOT_SUPPORTED);
      const panes = shown_panes(where);
      const pane = pane_with_focus(win, panes) ?? panes.find((each) => each.kind === "page" && each.tab === tab);
      if (!pane) return refuse(NO_BORDER[axis]);
      if (pane.printing) return refuse(FIXED[axis]);
      const { grows = 1, problem, ...border } = axis === "width" ? side_border(where, panes, pane) : height_border(panes, pane);
      return problem ? refuse(problem) : move_border(border, grows * steps);
    }

    // `grows` is -1 where the border sets the size of what lies beside the pane, so the pane grows as that shrinks.
    function side_border(where, panes, pane) {
      if (pane.kind === "sidebar") return pane.border();
      const at_side = pane.toolbox && pane.toolbox.hostType !== "bottom";
      if (at_side) return dock_border(pane, "width");
      const split = pane.tab.splitview;
      if (split) return pane_split_border(where, split, pane.tab);
      if (pane.toolbox) return dock_border(pane, "height");
      const dock = dock_of(panes, pane.tab);
      if (dock.problem) return dock;
      if (dock.toolbox && dock.toolbox.hostType !== "bottom") return { ...dock_border(dock, "width"), grows: -1 };
      if (typeof where.win.SidebarController?.isOpen !== "boolean") return { problem: NOT_SUPPORTED };
      // The panel is the nearer one: the panes list it before the strip. A strip of a fixed width is no border of the page.
      const border = panes.find(({ kind }) => kind === "sidebar")?.border();
      if (!border || border.fixed) return { problem: NO_BORDER.width };
      return { ...border, grows: -1 };
    }

    function height_border(panes, pane) {
      if (pane.kind === "sidebar") return { problem: NO_BORDER.height };
      const dock = pane.toolbox ? pane : dock_of(panes, pane.tab);
      if (dock.problem) return dock;
      if (dock.toolbox?.hostType !== "bottom") return { problem: NO_BORDER.height };
      return { ...dock_border(dock, "height"), grows: dock === pane ? 1 : -1 };
    }

    // The docked DevTools pane of the tab, {} with none that shows, or a { problem } where DevTools' shim is gone, so a dock can be open unseen.
    function dock_of(panes, tab) {
      if (docked_toolbox(tab).problem === NOT_SUPPORTED) return { problem: NOT_SUPPORTED };
      return panes.find((each) => each.kind === "devtools" && each.tab === tab) ?? {};
    }

    function pane_split_border(where, split, tab) {
      const { panel_ids, ...border } = split_border({ ...where, split });
      if (border.problem) return border;
      if (!panel_ids.includes(tab.linkedPanel)) return { problem: NOT_SUPPORTED };
      return { ...border, grows: panel_ids[0] === tab.linkedPanel ? 1 : -1 };
    }

    // A box that Firefox sizes by its inline width or height, with the limits of its computed style.
    function box_border(box, axis, write) {
      const win = box.ownerDocument.defaultView;
      const [min_name, max_name, area_name] = axis === "width" ? ["minWidth", "maxWidth", "clientWidth"] : ["minHeight", "maxHeight", "clientHeight"];
      const area = box.parentElement?.[area_name];
      if (!(area > 0)) return { problem: NOT_SUPPORTED };
      const style = win.getComputedStyle(box);
      return { size: box.getBoundingClientRect()[axis], area, min: parseFloat(style[min_name]) || MIN_BOX_PX, max: Math.min(parseFloat(style[max_name]) || area, area), write };
    }

    // A drag's end fires the splitter's command, from which Firefox updates what it derives from the size.
    function set_box_size(box, axis, size, splitter) {
      box.style.setProperty(axis, `${size}px`);
      if (has_function(splitter, "doCommand")) splitter.doCommand();
    }

    // Firefox reads the frame's inline size into its pref when the toolbox closes.
    function dock_border({ root: frame, toolbox }, axis) {
      if (moving.has(toolbox)) return { problem: "DevTools is still moving" };
      return box_border(frame, axis, (size) => set_box_size(frame, axis, size, frame.parentElement.querySelector?.(":scope > .devtools-toolbox-splitter")));
    }

    function panel_border(win) {
      const box = win.document.getElementById("sidebar-box");
      return box_border(box, "width", (width) => set_box_size(box, "width", width, win.document.getElementById("sidebar-splitter")));
    }

    // Only an expanded vertical strip has a width of its own. While it expands on hover, Firefox hides its splitter.
    function launcher_border(win, sidebar) {
      if (win.gBrowser.tabContainer?.verticalMode !== true) return { problem: FIXED.width, fixed: true };
      const { _state: state, sidebarContainer: box, launcherSplitter: splitter } = sidebar;
      if (typeof state?.launcherExpanded !== "boolean" || !("expandedLauncherWidth" in state) || !box || !has_function(splitter, "checkVisibility")) return { problem: NOT_SUPPORTED };
      if (!state.launcherExpanded) return { problem: "Expand the tab strip first", fixed: true };
      if (!splitter.checkVisibility({ visibilityProperty: true })) return { problem: FIXED.width, fixed: true };
      return box_border(box, "width", (width) => void (state.expandedLauncherWidth = width));
    }

    // ---- Moves. Where the focus is comes from the window when the move runs, never from the request: the focus can change between the key and the move.

    const SIDE_WORDS = { left: "on the left", right: "on the right", down: "at the bottom" };

    async function move({ direction }) {
      const active = Services.focus?.activeWindow;
      if (!active?.closed && active?.document?.documentElement?.getAttribute("windowtype") === "devtools:toolbox") return move_from_devtools_window(active, direction);
      const where = focused_window();
      if (where.problem) return refuse(where.problem);
      const place = focus_place(where);
      if (place.problem) return refuse(place.problem);
      if (place.toolbox) return redock(where.win, place.toolbox, direction);
      if (place.sidebar) return move_sidebar(where.win, direction);
      if (direction === "down") return refuse("Focus DevTools first");
      return swap_pane(where, direction);
    }

    // A DevTools window is no browser window, so the toolbox comes from the shim's list, by the window that holds it. Only its own toolbox moves, and switchHost docks it into the window of its tab.
    function move_from_devtools_window(win, direction) {
      const shim = export_of("chrome://devtools-startup/content/DevToolsShim.sys.mjs", "DevToolsShim");
      if (!has_function(shim, "isInitialized") || !has_function(shim, "getToolboxes")) return refuse(NOT_SUPPORTED);
      const toolbox = shim.isInitialized() ? shim.getToolboxes().find((each) => each.topWindow === win) : undefined;
      if (!toolbox) return refuse("DevTools is not ready to move");
      // The move closes the DevTools window, and a closed window drops its timers, so redock's cap and backstop run on a browser window.
      return redock(Services.wm.getMostRecentWindow("navigator:browser") ?? win, toolbox, direction);
    }

    // { toolbox } with the focus in docked DevTools, { sidebar: true } in the sidebar, {} anywhere else, which moves the selected tab's pane.
    function focus_place({ win, tab }) {
      if (!has_function(core, "focused_element")) return { problem: NOT_SUPPORTED };
      const element = core.focused_element(win);
      if (has_function(core, "toolbox_place") && core.toolbox_place(win, element) === "docked") return docked_toolbox(tab);
      return in_sidebar(win, element) ? { sidebar: true } : {};
    }

    // The sidebar panel's document, the launcher (its buttons sit in a shadow root) or the vertical tab strip.
    function in_sidebar(win, element) {
      if (!element) return false;
      if (element.ownerDocument === win.SidebarController?.browser?.contentDocument) return true;
      if (element.ownerDocument !== win.document) return false;
      const selector = win.gBrowser.tabContainer?.verticalMode === true ? "#sidebar-box, sidebar-main, #tabbrowser-tabs" : "#sidebar-box, sidebar-main";
      return closest_across_shadows(element, selector);
    }

    function closest_across_shadows(element, selector) {
      for (let node = element, depth = 0; node && depth < 8; node = node.getRootNode?.()?.host, depth++) {
        if (node.closest?.(selector)) return true;
      }
      return false;
    }

    // The toolboxes with a switchHost still running. A toolbox leaves the set when that call settles, even after the cap gave its answer, so a second move never overlaps a switch in flight.
    // DevTools' switchHost waits on a "host-changed" event that never comes when the switch fails inside DevTools, so a toolbox also leaves the set when it is destroyed and a while after the cap. A new toolbox starts clean.
    const moving = new WeakSet();
    const BACKSTOP_MS = 10000;

    // DevTools gives the focus back to its tool once the host changed.
    async function redock(win, toolbox, direction) {
      const host = direction === "down" ? "bottom" : direction;
      if (moving.has(toolbox)) return refuse("DevTools is still moving");
      if (toolbox.hostType === host) return refuse(`DevTools is already docked ${SIDE_WORDS[direction]}`);
      if (!has_function(toolbox, "switchHost") || !has_function(win, "setTimeout")) return refuse(NOT_SUPPORTED);
      moving.add(toolbox);
      const release = () => moving.delete(toolbox);
      if (has_function(toolbox, "once")) toolbox.once("destroy", release);
      const switched = (async () => {
        try {
          await toolbox.switchHost(host);
          return {};
        } catch (error) {
          return { error };
        } finally {
          release();
        }
      })();
      let timer;
      const gave_up = new Promise((resolve) =>
        (timer = win.setTimeout(() => {
          win.setTimeout(release, BACKSTOP_MS);
          resolve({ gave_up: true });
        }, SWITCH_HOST_WAIT_MS)),
      );
      const outcome = await Promise.race([switched, gave_up]);
      win.clearTimeout?.(timer);
      if (outcome.error) {
        core.log_once(`DevTools refused to dock ${host}: ${outcome.error}`);
        return refuse(`DevTools could not dock ${SIDE_WORDS[direction]}`);
      }
      // After the cap the switch may still land, so the host decides, read now.
      if (toolbox.hostType === host) return done();
      return refuse(outcome.gave_up ? "DevTools did not finish moving" : `DevTools could not dock ${SIDE_WORDS[direction]}`);
    }

    // reversePosition flips the global pref `sidebar.position_start`, so every window's sidebar moves. Only a focus in the sidebar reaches it.
    function move_sidebar(win, direction) {
      if (direction === "down") return refuse("The sidebar moves only left or right");
      const sidebar = win.SidebarController;
      const side = sidebar_side_of(win);
      if (side === undefined || !has_function(sidebar, "reversePosition")) return refuse(NOT_SUPPORTED);
      if (side === direction) return refuse(`The sidebar is already ${SIDE_WORDS[direction]}`);
      sidebar.reversePosition();
      return sidebar_side_of(win) === direction ? done() : refuse("The sidebar did not move");
    }

    // Firefox's own swap reorders the two tabs and shows the panels again. The selected tab stays selected, and its page gets the focus back.
    function swap_pane({ win, tab }, direction) {
      if (!split_supported(tab)) return refuse(NOT_SUPPORTED);
      const split = tab.splitview;
      if (!split) return refuse("This tab is not in a split view");
      const pane = pane_toward(win, tab, direction);
      if (pane.problem) return refuse(pane.problem);
      if (!pane.tab) return refuse(`This pane is already ${SIDE_WORDS[direction]}`);
      if (!has_function(split, "reverseTabs") || !has_function(tab.linkedBrowser, "focus")) return refuse(NOT_SUPPORTED);
      split.reverseTabs();
      tab.linkedBrowser.focus();
      return pane_toward(win, tab, direction).tab ? refuse("The panes did not swap") : done();
    }

    core.register_kind("pane.split_new_tab", split_new_tab);
    core.register_kind("pane.split_next_tab", split_next_tab);
    core.register_kind("pane.unsplit", unsplit);
    core.register_kind("pane.close_both", close_both);
    core.register_kind("pane.resize", resize);
    core.register_kind("pane.resize_focused", resize_focused);
    core.register_kind("pane.equalize", equalize);
    core.register_kind("pane.focus_toward", focus_toward);
    // What an extension from before `pane.focus_toward` sends.
    core.register_kind("pane.focus_direction", focus_toward);
    core.register_kind("pane.move", move);
    core.register_kind("sidebar_panel.toggle", toggle_panel);
    core.register_kind("sidebar_panel.close", close_panel);
    core.register_kind("sidebar_panel.toggle_addon", toggle_addon_panel);
    core.register_kind("sidebar_panel.list", list_addon_panels);
    core.register_kind("ai_chat.ask", ask_chat);
    if (has_function(core, "on_shut_down")) core.on_shut_down(drop_requests);
    try {
      listen_for_toolboxes();
    } catch (error) {
      core.log_once(`the pane feature does not follow DevTools toolboxes: ${error}`);
    }
    core.register_kind("pane.focus_region", focus_region);
    if (has_function(core, "define_window_op")) core.define_window_op("pane.focus_toward", window_key_toward);
    // An older core has no call for it, and the extension then refuses the move itself.
    if (has_function(core, "set_hello_flag")) core.set_hello_flag("panes", true);
  }
})(this);
