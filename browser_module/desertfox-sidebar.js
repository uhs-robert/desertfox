// DesertFox browser module, the sidebar feature: keys in Firefox's own sidebar, the vertical tab strip and the history, bookmarks, open tabs, synced tabs and Customize panels. See docs/design/browser_module.md.
// The keys come from the sidebar table in the extension's state (the core's sidebar_row). They act only with the focus in one of those places, never in an add-on's sidebar and never in a text field, except the key that leaves.
// In a panel the moves type arrow keys, so Firefox keeps its own selection and scrolling. In the strip they move the strip's own keyboard focus.
// A `hint.browser` binding (`gB`) typed in the history, synced tabs and open tabs lists, the bookmarks tree or the strip starts chrome hints through the start they lend. This feature alone matches it there, since it takes the `g` of `gg`.
// A hint key of the page tree (`f`, `F`, `;yl` and the rest) starts the page hint session of chrome hints there, whose action the extension names: a new tab, a background tab, a new window or a copy of a row's address.
// `<A-o>` (`mode.normal_once`) there holds the window's keys for one key sequence of the locked-page tree, which runs as on a locked page. The extension asks for it with `sidebar.normal_once`. The pane group key (`e` by default) there starts the same hold inside the group, so eH, eL and eJ run from the sidebar.
// A key the sidebar table does not bind falls through to that walk when it begins a path of the tree, so `gt`, `J`, `t`, `:` and the scrolls run as on a locked page, with the focus left in the sidebar. A mode key (`i`, `V`) stays Firefox's. In the AI chat's start page the keys only fall through.
// Digits before a key are a count, read here and not by the extension: before j, k, h or l it repeats the move, up to 100 times. Before G, gg and the other rows it is dropped. Before a key that falls through, the digits go into the walk, so `3gt` and `3:` run as on a page. Digits typed in a search box stay text.
// In the search box of the history and bookmarks panels the vim field feature (`desertfox-vim-field.js`) gets each key first, through the core's `vim_field`.
// `/` in the strip opens the extension's command line as a find of the strip's tabs (`strip_find.ask`). Each key, Enter and Escape reach this file as `strip_find.search`, which matches tab titles and addresses and highlights them. n and N move between the matches.
// `v` in the strip starts a tab range at the focused tab, and the range's keys go back to the extension, which runs them.
// Space in the strip selects the focused tab in Firefox's own tab selection, so the tab keys of the range (d, yy, p and the rest) act on the selected tabs with no range, and J and K move the focused tab or the selected tabs. The first Escape clears the selection.
// The first keys of a longer row, of the sidebar table, a `hint.browser` binding or the range, go to the core (`set_pending_keys`), so the which-key panel lists what can follow.
// In a window it asks the core to load it into the core sandbox, where it starts once per process and attaches to every browser window, open or opened later.

(function desertfox_browser_module_sidebar(scope) {
  "use strict";
  const core = Services.desertfox_browser_module;
  if (typeof core !== "object" || core === null) return;
  if (typeof scope.gBrowser === "object" && scope.gBrowser !== null) {
    try {
      core.adopt(Components.stack.filename.split(" -> ").pop());
    } catch (error) {
      Components.utils.reportError(`DesertFox browser module: the sidebar feature failed to load: ${error}`);
    }
    return;
  }
  // A failed start must not reach the core's `adopt`, which would turn the whole module off. The sidebar keys stay off instead, with nothing left registered.
  try {
    start(core);
  } catch (error) {
    core.log_once(`the sidebar keys are off for this session: ${error}`);
  }

  function start(core) {
    const missing = ["may_act", "on_shut_down", "sidebar_row", "type_key", "token_of", "is_field", "deep_active", "focused_element", "keys_held_by", "walking_panel"].find((name) => typeof core[name] !== "function");
    if (missing) {
      core.log_once(`the core has no ${missing}, so the sidebar keys stay off`);
      return;
    }

    // An older core lacks the calls of the one-shot prefix: the sidebar keys stay, and the prefix stays off.
    const once_missing = ["register_kind", "on_hello", "hold_keys", "release_keys", "key_walk", "normal_once_keys", "focus_keys", "send", "ime_in_field"].find((name) => typeof core[name] !== "function");
    if (once_missing) core.log_once(`the core has no ${once_missing}, so <A-o> stays off in the sidebar`);
    const range_missing = ["tab_range_row", "tab_range_end", "send"].find((name) => typeof core[name] !== "function");
    if (range_missing) core.log_once(`the core has no ${range_missing}, so v starts no tab range in the strip`);
    // The tab keys act on the selected tabs through a range the module starts itself, which needs the keys of the `v` row.
    const selection_route_missing = range_missing || typeof core.sidebar_keys_for !== "function";

    // The keys of a text field in a panel come from the insert table, as on a page. An older core lacks the calls, and the field keeps only the Escape of the sidebar table.
    const field_keys_missing = ["insert_row", "show_root_list", "hide_root_list"].find((name) => typeof core[name] !== "function");

    const BROWSER = "navigator:browser";
    // The panel pages the keys act in, by the panel each belongs to. The revamped and the older pages both count. An add-on's sidebar loads webext-panels.xhtml, which is not here.
    const PANELS = new Map([
      ["chrome://browser/content/sidebar/sidebar-history.html", "history"],
      ["chrome://browser/content/places/historySidebar.xhtml", "history"],
      ["chrome://browser/content/sidebar/sidebar-bookmarks.html", "bookmarks"],
      ["chrome://browser/content/places/bookmarksSidebar.xhtml", "bookmarks"],
      ["chrome://browser/content/sidebar/sidebar-opentabs.html", "opentabs"],
      ["chrome://browser/content/sidebar/sidebar-syncedtabs.html", "syncedtabs"],
      ["chrome://browser/content/syncedtabs/sidebar.html", "syncedtabs"],
      ["chrome://browser/content/sidebar/sidebar-customize.html", "customize"],
    ]);
    // The AI chat's own page. With no provider chosen it is Firefox's start page, where the keys fall through and no row runs. Else its provider's page takes the keys, in a browser of its own.
    const CHAT_PAGE = "chrome://browser/content/genai/chat.html";
    const CHAT_PROVIDER_PREF = "browser.ml.chat.provider";
    const CHAT_START = "chat_start";
    // The most a count repeats a move. The commands feature caps its native repeats at the same number.
    const MAX_REPEAT = 100;
    const MAX_COUNT_DIGITS = 6;
    const REPEATED = new Set(["sidebar.down", "sidebar.up", "sidebar.expand", "sidebar.collapse", "sidebar.move_down", "sidebar.move_up"]);
    const LEAVE = "sidebar.leave";
    const CLOSE_ITEM = "sidebar.close_item";
    const VISUAL = "sidebar.visual";
    const FIND_NEXT = "sidebar.find_next";
    const FIND_PREV = "sidebar.find_prev";
    const SELECT = "sidebar.select";
    const MOVE_DOWN = "sidebar.move_down";
    const MOVE_UP = "sidebar.move_up";
    const DUPLICATE = "sidebar.duplicate";
    const INERT = "sidebar.inert";
    const DROP = "sidebar.drop";
    // The sidebar rows that run inside a tab range and keep it: they move the selected tabs or do nothing, so the range still holds the same tabs.
    // The drop is the exception that ends it once it is sent: the end key clears the selection, which would take the range's tabs away before the drop read them, so the drop goes first.
    const KEEPS_RANGE = new Set([MOVE_DOWN, MOVE_UP, INERT, DROP]);
    // The rows that mean something in the strip only. Outside it they stay unbound, so J and Space fall through to the page keys.
    const STRIP_ONLY = new Set([FIND_NEXT, FIND_PREV, SELECT, MOVE_DOWN, MOVE_UP, DROP]);
    const ESCAPE = "<Escape>";
    const { is_field, deep_active } = core;
    const has_function = (object, name) => typeof object?.[name] === "function";

    // ---- Where the key is.

    const sidebar_document = (win) => win.SidebarController?.browser?.contentDocument ?? null;
    const page_address = (doc) => String(doc?.documentURI ?? "").replace(/[?#].*$/, "");
    const panel_of = (doc) => PANELS.get(page_address(doc));
    // The start page can show a provider's page as a preview, in a browser that holds its own focus.
    const in_chat_start = (doc, element) => page_address(doc) === CHAT_PAGE && element.localName !== "browser" && Services.prefs.getStringPref(CHAT_PROVIDER_PREF, "") === "";
    const vertical_strip = (win) => win.gBrowser?.tabContainer?.verticalMode === true;

    // The launcher's buttons (in the shadow root of <sidebar-main>) and the panel's header. Only a plain character key acts there, as a group key or a fall-through: Enter, Space, Escape, the arrows and every chord stay Firefox's.
    const BUTTONS = "buttons";
    // An open list of the header's panel switcher picks its items by typed letters, with the focus on the button too.
    const switcher_open = (win) => win.document.getElementById?.("sidebar-panel-header")?.switcher?.panelList?.open === true;
    function on_buttons(win, element) {
      // The panel's own browser is in the header's box.
      if (element.localName === "browser" || is_field(element) || switcher_open(win)) return false;
      for (let node = element, depth = 0; node && depth < 8; node = node.getRootNode?.()?.host, depth++) {
        if (node.closest?.("#sidebar-box, sidebar-main")) return true;
      }
      return false;
    }

    // The place of `element`: a scoped panel, the chat's start page, the vertical strip, the sidebar's buttons, or undefined anywhere else (the page, the toolbars, an add-on's sidebar).
    // `field` says whether the focus is in a text field there, a field inside a shadow root included.
    function place_of(win, element) {
      const doc = element?.ownerDocument;
      if (!doc) return undefined;
      if (doc === sidebar_document(win)) {
        const panel = panel_of(doc);
        const field = is_field(element) || is_field(deep_active(doc));
        if (panel) return { kind: "panel", panel, doc, field };
        return in_chat_start(doc, element) ? { kind: CHAT_START, doc, field } : undefined;
      }
      if (doc === win.document && vertical_strip(win) && element.closest?.("#tabbrowser-tabs")) return { kind: "strip", field: false };
      if (doc === win.document && on_buttons(win, element)) return { kind: BUTTONS, field: false };
      return undefined;
    }

    // The popup walk owns the keys while a menu that takes keys or a walking panel is open.
    // As the walk reads it, only `ignorekeys="true"` leaves a menu's keys to its field: Firefox's select popup sets "false" and "shortcuts" and still takes keys.
    function popup_owns_keys(win) {
      for (const popup of win.document.querySelectorAll("menupopup, panel")) {
        if (popup.state !== "open" && popup.state !== "showing") continue;
        if (popup.localName === "menupopup" && popup.getAttribute("ignorekeys") !== "true") return true;
        if (core.walking_panel(popup)) return true;
      }
      return false;
    }

    // ---- What a key does. Pure: the place, the key, the key held from before and the table give the choice.

    // Which commands work where. x closes only an open tab, never a bookmark or a history entry, and d duplicates only a tab of the strip. The strip has no search box, so / finds tabs on the command line, or opens the all tabs panel for an extension without the strip find. A tab range lives in the strip only.
    const runs_in = (id, place) => {
      if (!Object.hasOwn(ACTIONS, id)) return false;
      if (id === CLOSE_ITEM) return place.kind === "strip" || place.panel === "opentabs";
      if (id === VISUAL || id === DUPLICATE || STRIP_ONLY.has(id)) return place.kind === "strip";
      return true;
    };

    // { take, id?, keys?, pending?, unbound?, held? }: take the key, run `id` if set, bound to `keys`, and hold `pending` as the first key of a two-key row.
    // A held key and Escape end the sequence. A held key and any other key try the pair, then the second key alone.
    // `unbound` says no row binds the key, with or without the held key, which comes back as `held`, so the key may fall through to the walk with it.
    function decide(place, token, pending, row_of) {
      if (pending !== undefined && token === ESCAPE) return { take: true };
      const pair = pending === undefined ? undefined : row_of([pending, token]);
      const row = pair?.id ? pair : row_of([token]);
      if (!row) return { take: false, unbound: true, held: pending };
      if (row.prefix) return place.field ? { take: false } : { take: true, pending: token };
      if (place.field && row.id !== LEAVE) return { take: false };
      if (!runs_in(row.id, place)) {
        // n, N, Space, J and K have no meaning outside the strip, so they stay unbound there and fall through to the page keys, as before the find. Any other row keeps shadowing its key: `x` in history must not fall to `xx` and close a tab.
        return STRIP_ONLY.has(row.id) ? { take: false, unbound: true, held: pending } : { take: false };
      }
      return { take: true, id: row.id, keys: pair?.id ? [pending, token] : [token] };
    }

    // ---- The actions. Each returns false when it cannot act here, and the key then goes on to Firefox.

    const deep_query = (root, test) => {
      const roots = [root];
      while (roots.length > 0) {
        for (const element of roots.shift().querySelectorAll("*")) {
          if (test(element)) return element;
          if (element.shadowRoot) roots.push(element.shadowRoot);
        }
      }
      return null;
    };
    // An element's parent across shadow roots.
    const composed_parent = (node) => node.parentElement ?? node.getRootNode?.().host ?? null;
    const search_box_of = (doc) => deep_query(doc, (element) => element.localName === "moz-input-search" || element.localName === "search-textbox" || element.id === "search-box");
    // The list under the search box: the old places tree, or the revamped panel's tab stop, a row or a group header the tree view keeps focusable.
    const list_of = (doc) => doc.querySelector("tree") ?? deep_query(doc, (element) => element.getAttribute?.("tabindex") === "0" && (element.localName === "summary" || /row$/.test(element.localName)));

    // Typed into the panel, so its own tree view moves, opens and folds. The key goes out only while the window's focus is still in this panel. The panel document keeps its own active element after the focus leaves the sidebar, so that one does not tell.
    // The typed key comes back through this feature's own listener, and a typed Enter would run sidebar.open again. The core types right after `still_holds` says yes, so the key is marked from then to the end of the turn.
    let typing = false;
    const typed = (key) => (win, place) =>
      core.type_key(win, key, () => {
        const holds = place_of(win, core.focused_element(win))?.doc === place.doc && core.may_act(win);
        if (holds) {
          typing = true;
          win.setTimeout(() => (typing = false), 0);
        }
        return holds;
      });

    const is_tab = (item) => item?.localName === "tab";

    // Firefox still lists the label of a group the workspace sheet hides (desertfox-workspaces.js). The sheet is the one rule: the walk asks the style whether the group shows, and never repeats the sheet's selector. With no sheet the label shows and stays in the walk.
    const label_is_shown = (win, item) => {
      const group = item?.group;
      if (is_tab(item) || !group || typeof win.getComputedStyle !== "function") return true;
      try {
        return win.getComputedStyle(group).display !== "none";
      } catch (_) {
        return true;
      }
    };

    function strip_items(win) {
      const strip = win.gBrowser.tabContainer;
      const listed = strip.ariaFocusableItems;
      if (!Array.isArray(listed) || !("ariaFocusedItem" in strip)) return undefined;
      const items = listed.filter((item) => label_is_shown(win, item));
      if (items.length === 0) return undefined;
      // A focus left on a label that is now hidden (a workspace switch, Firefox's own arrows) counts as the selected tab.
      const focused = items.includes(strip.ariaFocusedItem) ? strip.ariaFocusedItem : win.gBrowser.selectedTab;
      return { strip, items, index: Math.max(0, items.indexOf(focused)), current: focused };
    }

    const strip_focus = (pick) => (win) => {
      const where = strip_items(win);
      if (!where) return false;
      where.strip.ariaFocusedItem = where.items[Math.min(where.items.length - 1, Math.max(0, pick(where)))];
      return true;
    };

    function strip_open(win) {
      const where = strip_items(win);
      if (!where) return false;
      if (is_tab(where.current)) win.gBrowser.selectedTab = where.current;
      else if (has_function(where.current, "click")) where.current.click();
      else return false;
      return true;
    }

    // Folds or unfolds the group of the item: a group label, or a tab in a group, whose label then takes the strip's focus.
    const strip_fold = (collapsed) => (win) => {
      const where = strip_items(win);
      const group = where?.current?.group;
      if (!group || typeof group !== "object" || !("collapsed" in group)) return false;
      group.collapsed = collapsed;
      const label = group.labelElement;
      if (collapsed && is_tab(where.current) && label && where.strip.ariaFocusableItems.includes(label)) where.strip.ariaFocusedItem = label;
      return true;
    };

    // ---- The close of `x`. The extension owns the rule of the last shown tab, so it closes the tab whose close can end the shown workspace: Firefox closes the window with the hidden ones, or shows only pinned tabs, which belong to every workspace.

    // Counted as Firefox counts a window's last tab: a hidden tab and a tab already closing do not show. A pinned tab that closes ends no workspace while another tab shows. A private window has no workspaces, and no id of it leaves the module.
    function close_can_end_workspace(win, tab) {
      const others = [...(win.gBrowser.tabs ?? [])].filter((each) => each !== tab && !each.closing);
      const keeps_workspace = (each) => !each.hidden && (tab.pinned || !each.pinned);
      return !tab.closing && others.some((each) => each.hidden) && !others.some(keeps_workspace) && !PrivateBrowsingUtils.isBrowserPrivate(tab.linkedBrowser);
    }

    // Tabs the extension was asked to close. One whose page asks whether to leave stays open with other tabs shown, and Firefox answers a second native close by closing it without the user's answer.
    const asked_tabs = new WeakSet();

    // `keys` are the row's keys, typed in `keys_win`, which can be another window than the tab's `tab_win`. `on_ended` runs once the extension has answered that it closes the tab.
    function close_tab({ keys_win, tab_win, tab, keys, close_natively, on_ended = () => undefined }) {
      const asks = asked_tabs.has(tab) || close_can_end_workspace(tab_win, tab);
      // Before the native close, which can spin the event loop and take the next key inside it.
      records.get(keys_win).held_close = { key: keys.at(-1), spent: asks };
      if (!asks) return close_natively();
      const tab_id = ExtensionParent.apiManager.global.tabTracker.getId(tab);
      const sent = core.send("tab_close.ask", { tab_id }, (reply) => {
        if (reply.ok) return on_ended();
        if (!KIND_UNKNOWN.has(reply.error)) core.log_once(`the close of a last tab was refused: ${reply.error}`);
        else if (tab.isConnected && !tab.closing) close_natively();
      });
      if (!sent.ok) core.log_once(`the close of a last tab was not sent: ${sent.problem}`);
      asked_tabs.add(tab);
    }

    // Firefox hands the strip's focus on when it selects another tab, but only once it has switched. When the closed tab goes first, its focus goes to nothing, and the keys with it.
    function keep_focus_in_strip(win) {
      const { selectedTab } = win.gBrowser;
      // Not the core's `focused_element`, which names the body of a window that has lost its focus.
      if (!win.document.commandDispatcher.focusedElement && has_function(selectedTab, "focus")) selectedTab.focus();
    }

    function strip_close(win, _place, keys) {
      const where = strip_items(win);
      if (!where || !is_tab(where.current) || !has_function(win.gBrowser, "removeTab")) return false;
      const tab = where.current;
      close_tab({ keys_win: win, tab_win: win, tab, keys, close_natively: () => win.gBrowser.removeTab(tab), on_ended: () => keep_focus_in_strip(win) });
      return true;
    }

    // d. The copy opens in the background right after its tab, so no tab switches and the strip's focus stays on the row. Firefox puts the copy of a split view's tab after the split, and the copy of a pinned tab after the pinned tabs, unpinned.
    // Its auto-repeat is spent: a held d makes one copy.
    function strip_duplicate(win, _place, keys) {
      const where = strip_items(win);
      if (!where || !is_tab(where.current) || !has_function(win.gBrowser, "duplicateTab")) return false;
      const tab = where.current;
      win.gBrowser.duplicateTab(tab, true, { inBackground: true, tabIndex: win.gBrowser.tabs.indexOf(tab) + 1 });
      where.strip.ariaFocusedItem = tab;
      records.get(win).spent_key = keys.at(-1);
      return true;
    }

    // ---- The selection. Firefox's own tab selection holds it, so `tab.act` acts on it and the tabs wear the native look. The active tab is always in the selection, so it alone is no selection.

    const selected_tabs = (win) => {
      const tabs = win.gBrowser.selectedTabs;
      return Array.isArray(tabs) && tabs.length > 1 ? tabs : [];
    };

    // Space. A group label cannot be selected. The active tab stays in the selection, since taking it out would switch tabs.
    function strip_select(win) {
      const where = strip_items(win);
      const { gBrowser } = win;
      if (!where || !has_function(gBrowser, "addToMultiSelectedTabs") || !has_function(gBrowser, "removeFromMultiSelectedTabs")) return false;
      const tab = where.current;
      if (!is_tab(tab) || tab === gBrowser.selectedTab) return true;
      if (tab.multiselected) gBrowser.removeFromMultiSelectedTabs(tab);
      else gBrowser.addToMultiSelectedTabs(tab);
      return true;
    }

    // The first Escape clears the selection. Returns whether it did.
    function clear_selection(win) {
      if (selected_tabs(win).length === 0 || !has_function(win.gBrowser, "clearMultiSelectedTabs")) return false;
      win.gBrowser.clearMultiSelectedTabs();
      return true;
    }

    // The moves of `moving` one place on, as { tab, target } steps in the order to run them, or undefined when any tab cannot step.
    // A tab never changes group: it steps over a whole group in its way, and stops at the edge of its own. It never crosses between the pinned and the other tabs.
    // The selected tabs step one by one, the one nearest the end first, so each keeps the gap it had. One that cannot step stops the whole move.
    function plan_move(items, moving, down) {
      const layout = [...items];
      const steps = [];
      for (const tab of down ? [...moving].reverse() : moving) {
        const at = layout.indexOf(tab);
        const next = layout[at + (down ? 1 : -1)];
        if (!next || Boolean(next.pinned) !== Boolean(tab.pinned)) return undefined;
        const group = next.group ?? null;
        // A label of the tab's own group is the edge of that group, which the tab never leaves.
        const same_group = is_tab(next) && group === (tab.group ?? null);
        if (!same_group && tab.group) return undefined;
        layout.splice(at, 1);
        if (same_group) {
          layout.splice(at + (down ? 1 : -1), 0, tab);
          steps.push({ tab, target: next });
          continue;
        }
        const span = layout.map((item, index) => (item.group === group ? index : -1)).filter((index) => index >= 0);
        layout.splice(down ? span.at(-1) + 1 : span[0], 0, tab);
        steps.push({ tab, target: group });
      }
      return steps;
    }

    // J and K: the selected tabs, else the focused tab. The focus stays on the row it had, which moves with its tab.
    const strip_move = (down) => (win) => {
      const where = strip_items(win);
      const { gBrowser } = win;
      if (!where || !has_function(gBrowser, down ? "moveTabsAfter" : "moveTabsBefore")) return false;
      if (!is_tab(where.current)) return true;
      const selected = selected_tabs(win);
      const moving = selected.length > 0 ? where.items.filter((item) => selected.includes(item)) : [where.current];
      const steps = plan_move(where.items, moving, down);
      if (!steps) return true;
      for (const { tab, target } of steps) gBrowser[down ? "moveTabsAfter" : "moveTabsBefore"]([tab], target);
      where.strip.ariaFocusedItem = where.current;
      return true;
    };

    // The tab the extension reads the drop from: the focused tab, or for a group label a tab of that group, with `label` set. The extension picks the side and the edge of the group from the order.
    function drop_destination({ items, current }) {
      if (is_tab(current)) return { tab: current, label: 0 };
      const group = current?.group;
      const member = (Array.isArray(group?.tabs) ? group.tabs : items.filter((item) => item.group === group)).find(is_tab);
      return member ? { tab: member, label: 1 } : undefined;
    }

    // M. The extension reads the selection and the order, picks the side and runs the `tab.act` move, and shows the note when no tab is selected. The module names only the focused row.
    // The reply `dropped` says tabs moved, so the focus goes to the first moved tab and the selection clears. Any other reply moved none and changes nothing, and so does a reply that finds the strip's focus moved or a tab selected that the drop did not take. The range end behind the drop may have cleared tabs by then, which is no change of the user.
    function strip_drop(win, _place, keys) {
      const where = strip_items(win);
      if (!where || range_missing || !has_function(win.gBrowser, "clearMultiSelectedTabs")) return false;
      const selected = selected_tabs(win);
      const drop = drop_destination(where);
      if (!drop) return true;
      const first_moved = where.items.find((item) => selected.includes(item));
      const focused = where.current;
      records.get(win).spent_key = keys.at(-1);
      const focus_tab_id = ExtensionParent.apiManager.global.tabTracker.getId(drop.tab);
      const sent = core.send(RANGE_START, { keys: keys.join(" "), focus_tab_id, ...(drop.label === 1 && { focus_label: 1 }) }, (reply) => {
        if (!reply.ok) return core.log_once(`the drop of the selected tabs was refused: ${reply.error}`);
        if (reply.value !== DROPPED || !first_moved?.isConnected) return;
        const now = strip_items(win);
        const unchanged = now?.current === focused && selected_tabs(win).every((tab) => selected.includes(tab));
        if (!unchanged) return;
        now.strip.ariaFocusedItem = first_moved;
        clear_selection(win);
      });
      if (!sent.ok) core.log_once(`the drop of the selected tabs was not sent: ${sent.problem}`);
      else end_range(win, true);
      return true;
    }

    function all_tabs_panel(win) {
      if (!has_function(win.gTabsPanel, "showAllTabsPanel")) return false;
      win.gTabsPanel.showAllTabsPanel(null, "desertfox");
      return true;
    }

    // ---- The find in the vertical strip. The extension's command line takes the typed text and sends it back as `strip_find.search`. This file holds the text, the matches and the highlight.

    // Without these the find stays off and `/` opens the all tabs panel as before.
    const find_missing = ["register_kind", "send", "set_hello_flag"].find((name) => typeof core[name] !== "function");
    const { ExtensionParent } = ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs");
    const { PrivateBrowsingUtils } = ChromeUtils.importESModule("resource://gre/modules/PrivateBrowsingUtils.sys.mjs");
    // The same cap as the extension's, which cleans the text first.
    const MAX_FIND_CHARS = 256;
    // The Finder's codes, which the extension turns into the page find's toast.
    const FIND_FOUND = 0;
    const FIND_NOT_FOUND = 1;
    const FIND_WRAPPED = 2;
    const FIND_LIMIT = 1000000;
    const FIND_ATTRIBUTE = "desertfox-strip-find";
    // The fill and the ring are inset box-shadows. One measured theme paints container tabs with a more specific background rule and sets no box-shadow on them, so a background color here lost to it. Another theme could set box-shadow too.
    const FIND_SHEET = `data:text/css,${encodeURIComponent(
      `tab[${FIND_ATTRIBUTE}] .tab-background { box-shadow: inset 0 0 0 100vmax color-mix(in srgb, Highlight 45%, transparent) !important; }
tab[${FIND_ATTRIBUTE}="current"] .tab-background { box-shadow: inset 0 0 0 2px Highlight, inset 0 0 0 100vmax color-mix(in srgb, Highlight 45%, transparent) !important; }`,
    )}`;
    // Per window: the last text, the tabs now carrying the attribute and whether the sheet is loaded. The text outlives the highlight, for n and N after Escape.
    const finds = new Map();
    const find_of = (win) => {
      if (!finds.has(win)) finds.set(win, { text: "", shown: new Set(), sheet: false });
      return finds.get(win);
    };

    const cleaned_find_text = (text) => [...String(text).replace(/[\p{Cc}\p{Cf}]/gu, "")].slice(0, MAX_FIND_CHARS).join("");

    // The page find's case rule: a capital letter in the text makes it match case.
    function tab_matches(tab, text) {
      const exact = text !== text.toLowerCase();
      const texts = [tab.label, tab.linkedBrowser?.currentURI?.spec];
      return texts.some((each) => typeof each === "string" && (exact ? each : each.toLowerCase()).includes(exact ? text : text.toLowerCase()));
    }

    // The tabs the strip shows, in its order. A hidden tab and a tab in a collapsed group are skipped, since the strip does not show them.
    const shown_tabs = (items) => items.filter((item) => is_tab(item) && item.hidden !== true && item.closing !== true && item.group?.collapsed !== true);
    const matches_in = (items, text) => (text === "" ? [] : shown_tabs(items).filter((tab) => tab_matches(tab, text)));

    function clear_highlight(win, find) {
      for (const tab of find.shown) {
        try {
          tab.removeAttribute(FIND_ATTRIBUTE);
        } catch (_) {
          // The tab is gone with its window.
        }
      }
      find.shown.clear();
      if (!find.sheet) return;
      find.sheet = false;
      try {
        win.windowUtils.removeSheetUsingURIString(FIND_SHEET, win.windowUtils.USER_SHEET);
      } catch (_) {
        // The window is closing.
      }
    }

    function highlight(win, find, matches, current) {
      clear_highlight(win, find);
      if (matches.length === 0) return;
      win.windowUtils.loadSheetUsingURIString(FIND_SHEET, win.windowUtils.USER_SHEET);
      find.sheet = true;
      for (const tab of matches) {
        tab.setAttribute(FIND_ATTRIBUTE, tab === current ? "current" : "match");
        find.shown.add(tab);
      }
    }

    // Firefox's own focus after the line closes can come after this: the line panel gives the focus back when it hides, so the match is set again then.
    function focus_match(win, tab) {
      const strip = win.gBrowser.tabContainer;
      strip.ariaFocusedItem = tab;
      const line = win.document.getElementById?.(LINE_PANEL_ID);
      if (line?.state === "open" || line?.state === "showing") line.addEventListener("popuphidden", () => tab.isConnected && (strip.ariaFocusedItem = tab), { once: true });
    }

    // A line that closes with no Enter or Escape (a click away, a tab switch) leaves no `end` step, so its panel's hiding clears the highlight. Enter keeps it.
    function clear_when_line_hides(win, find) {
      const line = win.document.getElementById?.(LINE_PANEL_ID);
      if (find.watching || !(line?.state === "open" || line?.state === "showing")) return;
      find.watching = true;
      find.committed = false;
      line.addEventListener(
        "popuphidden",
        () => {
          find.watching = false;
          if (!find.committed) clear_highlight(win, find);
        },
        { once: true },
      );
    }

    const find_reply = (result, current, total) => ({ ok: true, value: JSON.stringify({ result, current, total, limit: FIND_LIMIT }) });

    function find_window_of(tab_id) {
      let tab = null;
      try {
        tab = ExtensionParent.apiManager.global.tabTracker.getTab(tab_id, null);
      } catch (_) {
        tab = null;
      }
      if (!tab || tab.closing) return undefined;
      const win = [...attached.keys()].find((each) => !each.closed && each.gBrowser.getTabForBrowser(tab.linkedBrowser) === tab);
      return win ? { win, tab } : undefined;
    }

    // `step` is 0 for a typed key, 1 for Enter and 2 for Escape. The reply names the first match at Enter.
    function strip_find_search({ tab_id, text, step }) {
      const found = find_window_of(tab_id);
      if (!found) return { ok: false, error: "The tab that asked is gone" };
      const { win, tab } = found;
      if (!core.may_act(win)) return { ok: false, error: "The browser module may not act in this window" };
      if (PrivateBrowsingUtils.isBrowserPrivate(tab.linkedBrowser)) return { ok: false, error: "Find is off in private tabs" };
      const where = vertical_strip(win) ? strip_items(win) : undefined;
      if (!where) return { ok: false, error: "The vertical tab strip is not on" };
      const find = find_of(win);
      if (step === 2) {
        clear_highlight(win, find);
        return find_reply(FIND_FOUND, 0, 0);
      }
      find.text = cleaned_find_text(text);
      const matches = matches_in(where.items, find.text);
      if (step === 0) clear_when_line_hides(win, find);
      if (step === 1) find.committed = true;
      if (step === 1 && matches.length > 0) {
        highlight(win, find, matches, matches[0]);
        focus_match(win, matches[0]);
        return find_reply(FIND_FOUND, 1, matches.length);
      }
      highlight(win, find, matches, undefined);
      return find_reply(matches.length > 0 ? FIND_FOUND : FIND_NOT_FOUND, 0, matches.length);
    }

    // n and N: from the strip's focused item, the next or previous match, round the ends. Escape cleared the highlight, and these show none again.
    const strip_find_again = (reverse) => (win) => {
      if (find_missing) return false;
      const where = strip_items(win);
      if (!where) return false;
      const find = find_of(win);
      const matches = matches_in(where.items, find.text);
      const position = (tab) => where.items.indexOf(tab);
      const ahead = reverse ? matches.filter((tab) => position(tab) < where.index).at(-1) : matches.find((tab) => position(tab) > where.index);
      const target = ahead ?? (reverse ? matches.at(-1) : matches[0]);
      if (target) {
        focus_match(win, target);
        if (find.shown.size > 0) highlight(win, find, matches, target);
      }
      const tab_id = ExtensionParent.apiManager.global.tabTracker.getId(win.gBrowser.selectedTab);
      const wrapped = target !== undefined && ahead === undefined;
      const sent = core.send("strip_find.report", { tab_id, result: target === undefined ? FIND_NOT_FOUND : wrapped ? FIND_WRAPPED : FIND_FOUND, current: target === undefined ? 0 : matches.indexOf(target) + 1, total: matches.length });
      if (!sent.ok) core.log_once(`a strip find report was not sent: ${sent.problem}`);
      return true;
    };

    // The two replies of an extension that does not know the kind: the message list check refuses a kind off its list, and the background answers a listed kind with no handler. Pinned against both sources in test/browser_module/sidebar.test.ts.
    const KIND_UNKNOWN = new Set(["the kind is not on the allow list", "no handler for this kind"]);

    // `/`: the extension opens the line. Only an extension that does not know the kind gets the all tabs panel, since a panel would show beside a command line the extension may have opened. Any other failed reply opens nothing here and the console log holds its error. A send that reached nothing opens the panel too.
    function strip_filter(win) {
      if (find_missing) return all_tabs_panel(win);
      const tab_id = ExtensionParent.apiManager.global.tabTracker.getId(win.gBrowser.selectedTab);
      const sent = core.send("strip_find.ask", { tab_id }, (reply) => {
        if (reply.ok) return;
        if (KIND_UNKNOWN.has(reply.error)) all_tabs_panel(win);
        else core.log_once(`the strip find was refused: ${reply.error}`);
      });
      return sent.ok || all_tabs_panel(win);
    }

    function panel_filter(win, place) {
      const box = search_box_of(place.doc);
      if (!has_function(box, "focus")) return false;
      box.focus();
      return true;
    }

    // The panel lists the tabs of every window. Found through the windows, as desertfox-page-links.js does: `tab.ownerGlobal` hides `gBrowser` from the sandbox on some versions and is undefined on others.
    const window_of = (tab) => [...Services.wm.getEnumerator(BROWSER)].find((each) => !each.closed && has_function(each.gBrowser, "removeTabs") && each.gBrowser.getTabForBrowser(tab.linkedBrowser) === tab);

    // An open tabs row holds its tab as `tabElement`.
    function panel_close(win, place, keys) {
      let row = deep_active(place.doc);
      while (row && !row.tabElement) row = composed_parent(row);
      const tab = row?.tabElement;
      const tab_win = tab && window_of(tab);
      if (!tab_win) return false;
      // `removeTabs` saves the group of a group's only tab. Without the animation, because the extension counts a tab that closes with one as shown, and an `x` on the last one in that moment would take the window.
      close_tab({ keys_win: win, tab_win, tab, keys, close_natively: () => tab_win.gBrowser.removeTabs([tab], { animate: false }) });
      return true;
    }

    // Escape in the search box goes to the list. Anywhere else it goes back to the page region that had the focus before the sidebar.
    // An empty list, or a row that cannot take the focus, leaves the focus in the box, and Firefox does nothing with Escape there. Then it goes to the page too.
    function leave(win, place) {
      // The highlight ends with the strip's Escape too, and the text stays for n and N.
      if (place.kind === "strip" && finds.has(win)) clear_highlight(win, finds.get(win));
      // The selection clears first, and a second Escape leaves.
      if (place.kind === "strip" && clear_selection(win)) return true;
      if (place.field) {
        const list = list_of(place.doc);
        if (has_function(list, "focus")) {
          list.focus();
          if (!is_field(deep_active(place.doc))) return true;
        }
      }
      return leave_to_page(win);
    }

    // ---- The list focus the pane feature borrows, for a panel it just opened or focused.

    // Firefox renders a panel's rows after it loads, so a list that is not there yet is looked for this long.
    const LIST_WAIT_MS = 1500;
    const LIST_STEP_MS = 30;
    // Per window, the wait that is on. A newer one, a drop or the window's end replaces it.
    const list_waits = new Map();

    function focus_list_now(doc) {
      const list = list_of(doc);
      if (!has_function(list, "focus")) return false;
      list.focus();
      return !is_field(deep_active(doc));
    }

    function drop_list_wait(win) {
      const wait = list_waits.get(win);
      list_waits.delete(win);
      if (wait) win.clearTimeout?.(wait.timer);
    }

    // With no list yet the search box lets go of the focus at once, so a key typed fast is a sidebar key and no text. An empty panel keeps the focus on its document, where the keys run too.
    function focus_list(win) {
      drop_list_wait(win);
      const doc = sidebar_document(win);
      const panel = panel_of(doc);
      if (stopped || !panel || panel === "customize") return false;
      if (focus_list_now(doc)) return true;
      const active = deep_active(doc);
      if (is_field(active) && has_function(active, "blur")) active.blur();
      const wait = { doc, steps: Math.ceil(LIST_WAIT_MS / LIST_STEP_MS), timer: undefined };
      list_waits.set(win, wait);
      list_step(win, wait);
      return true;
    }

    function list_step(win, wait) {
      wait.timer = win.setTimeout(() => {
        if (list_waits.get(win) !== wait) return;
        try {
          // A focus that left the panel, or that went back to its search box, is the user's move.
          const place = win.closed || Services.focus?.activeWindow !== win ? undefined : place_of(win, core.focused_element(win));
          const waiting = place?.doc === wait.doc && !place.field && !focus_list_now(wait.doc);
          if (waiting && --wait.steps > 0) list_step(win, wait);
          else list_waits.delete(win);
        } catch (error) {
          list_waits.delete(win);
          core.log_once(`a panel's list did not take the focus: ${error}`);
        }
      }, LIST_STEP_MS);
    }

    // ---- The Customize page. It is a form with no tree view, so arrow keys do nothing there. The moves shift the focus between its controls instead.

    // The controls the Tab key reaches, in document order with a shadow root read where its host stands. Native elements only: a custom element's own input sits in its shadow root.
    const is_control = (element) => {
      if (element.disabled === true || element.getAttribute("tabindex") === "-1") return false;
      if (element.localName === "a") return element.hasAttribute("href");
      if (element.localName === "input") return element.type !== "hidden";
      return element.localName === "button" || element.localName === "select" || element.localName === "textarea";
    };

    function customize_controls(root, found = []) {
      for (const element of root.querySelectorAll("*")) {
        if (is_control(element) && (!has_function(element, "checkVisibility") || element.checkVisibility({ visibilityProperty: true }))) found.push(element);
        if (element.shadowRoot) customize_controls(element.shadowRoot, found);
      }
      return found;
    }

    // Down, up, first and last. From a focus on no control (the page body, a label) down goes to the first and up to the last.
    const customize_focus = (pick) => (win, place) => {
      const controls = customize_controls(place.doc);
      if (controls.length === 0) return false;
      const at = controls.indexOf(deep_active(place.doc));
      const target = controls[Math.min(controls.length - 1, Math.max(0, pick(at, controls.length)))];
      target.focus();
      return true;
    };

    // Enter toggles a checkbox, which Firefox leaves to Space. A link or a button already acts on Enter, so the key goes to Firefox.
    function customize_open(win, place) {
      const control = deep_active(place.doc);
      if (control?.localName !== "input" || control.type !== "checkbox" || !has_function(control, "click")) return false;
      control.click();
      return true;
    }

    // A panel move: the typed arrow key, or the Customize page's own move.
    const in_panel = (customize, others) => (win, place, keys) => (place.panel === "customize" ? customize(win, place, keys) : others(win, place, keys));
    const not_in_customize = (others) => in_panel(() => false, others);

    const ACTIONS = {
      "sidebar.down": { panel: in_panel(customize_focus((at) => at + 1), typed("ArrowDown")), strip: strip_focus(({ index }) => index + 1) },
      "sidebar.up": { panel: in_panel(customize_focus((at, count) => (at === -1 ? count - 1 : at - 1)), typed("ArrowUp")), strip: strip_focus(({ index }) => index - 1) },
      "sidebar.first": { panel: in_panel(customize_focus(() => 0), typed("Home")), strip: strip_focus(() => 0) },
      "sidebar.last": { panel: in_panel(customize_focus((at, count) => count - 1), typed("End")), strip: strip_focus(({ items }) => items.length - 1) },
      "sidebar.open": { panel: in_panel(customize_open, typed("Enter")), strip: strip_open },
      "sidebar.expand": { panel: not_in_customize(typed("ArrowRight")), strip: strip_fold(false) },
      "sidebar.collapse": { panel: not_in_customize(typed("ArrowLeft")), strip: strip_fold(true) },
      [CLOSE_ITEM]: { panel: panel_close, strip: strip_close },
      [DUPLICATE]: { panel: () => false, strip: strip_duplicate },
      [INERT]: { panel: () => true, strip: () => true },
      "sidebar.filter": { panel: not_in_customize(panel_filter), strip: strip_filter },
      [FIND_NEXT]: { panel: () => false, strip: strip_find_again(false) },
      [FIND_PREV]: { panel: () => false, strip: strip_find_again(true) },
      [SELECT]: { panel: () => false, strip: strip_select },
      [MOVE_DOWN]: { panel: () => false, strip: strip_move(true) },
      [MOVE_UP]: { panel: () => false, strip: strip_move(false) },
      [DROP]: { panel: () => false, strip: strip_drop },
      [LEAVE]: { panel: leave, strip: leave },
      [VISUAL]: { panel: () => false, strip: (win, place, keys) => start_range(win, keys) },
    };

    // ---- The way back: the page region that last had the focus in each window, the page, the split partner or a docked DevTools.

    const last_page_focus = new WeakMap();

    function page_region_of(win, element) {
      if (element?.localName === "browser" && win.gBrowser.getTabForBrowser?.(element)) return element;
      if (String(element?.ownerDocument?.documentURI ?? "").startsWith("about:devtools-toolbox")) return element;
      if (element?.localName === "iframe" && /devtools-toolbox/.test(element.className ?? "")) return element;
      return undefined;
    }

    // A remembered page counts while its tab is shown: selected, or the other half of the selected tab's split view.
    // A docked toolbox stays connected while its tab is in the background. It sits in its tab's browser container, so it counts while that tab is shown.
    function still_shown(win, element) {
      if (!element?.isConnected) return false;
      const selected = win.gBrowser.selectedTab;
      if (element.localName === "browser") {
        const tab = win.gBrowser.getTabForBrowser(element);
        return !!tab && (tab === selected || (!!tab.splitview && tab.splitview === selected?.splitview));
      }
      const frame = frame_in_window(win, element);
      const shown_tabs = Array.isArray(selected?.splitview?.tabs) ? selected.splitview.tabs : [selected];
      return shown_tabs.some((tab) => win.gBrowser.getBrowserContainer?.(tab?.linkedBrowser)?.contains?.(frame) === true);
    }

    // The frame in the window's own document that holds `element`, through the frames of a toolbox and its tools.
    function frame_in_window(win, element) {
      let node = element;
      while (node && node.ownerDocument !== win.document) node = node.ownerDocument?.defaultView?.browsingContext?.embedderElement;
      return node;
    }

    function leave_to_page(win) {
      const remembered = last_page_focus.get(win)?.deref();
      const target = still_shown(win, remembered) ? remembered : win.gBrowser.selectedBrowser;
      if (!has_function(target, "focus")) return false;
      target.focus();
      return true;
    }

    // ---- The hint start. In the panels and the strip this listener alone owns the `hint.browser` binding: chrome hints leave those places to it, because the `g` of `gg` is taken here.
    // It matches with the matcher chrome hints lend and calls the start they lend, which labels the panel's rows, or the window's controls from the strip. Never from a search box.

    // The lent calls, or undefined with an older chrome hints file: the binding then starts nothing here.
    const hint_lent = () => {
      const lent = typeof core.page_hints === "function" ? core.page_hints() : undefined;
      return has_function(lent, "start_sidebar") && has_function(lent, "match_binding") ? lent : undefined;
    };
    // The page tree's hint keys, or none with a chrome hints file that lends no page start for the sidebar.
    const page_hint_keys = (win, lent) => (has_function(lent, "start_sidebar_page") && has_function(lent, "sidebar_page_keys") ? lent.sidebar_page_keys(win) : []);
    // A `hint.browser` binding is matched first, so a key path in both lists keeps labelling as gB does.
    function start_hint(win, lent, browser_keys, keys, event) {
      if (browser_keys.some((binding) => binding.join(" ") === keys)) return lent.start_sidebar({ window: win, event, keys });
      return has_function(lent, "start_sidebar_page") && lent.start_sidebar_page({ window: win, event, keys, count: 0 });
    }

    // ---- The one-shot normal prefix. The walk is the commands feature's (`core.key_walk`), the one a locked page runs, so the sidebar holds the keys and the walk matches them.

    const ONCE_OWNER = "sidebar_once";
    // The chord that ends a hold armed by `sidebar.normal_once` from an extension whose state names no chord.
    const ONCE_KEY = "<A-o>";
    // The keys of the pane group: the extension's `pane_groups`, `e` by default or with an older core.
    const pane_groups_of = (win) => {
      const list = core.pane_groups?.(win);
      return Array.isArray(list) && list.length > 0 ? list : ["e"];
    };
    // The keys of the container groups: the extension's `sidebar_groups`, none with an older core or extension.
    const sidebar_groups_of = (win) => {
      const list = core.sidebar_groups?.(win);
      return Array.isArray(list) ? list : [];
    };
    // The hold eats every key of the window, so it must end on its own: this long after the prefix and after each key of the sequence.
    const ONCE_IDLE_MS = 3000;
    // While the which-key panel is up the walk waits for it: it looks again this often, and the idle time starts over once the panel is gone.
    const PANEL_POLL_MS = 250;
    // The panel's host element, which desertfox-whichkey.js puts on the window's root while it shows.
    const which_key_up = (win) => [...(win.document?.documentElement?.children ?? [])].some((child) => child.className === "desertfox-whichkey-host");
    // Firefox fires the shortcut for the chord's own keydown, so a `sidebar.normal_once` this soon after a chord typed here only confirms it. Else a second chord that ended the hold would start it again.
    const ONCE_CONFIRM_MS = 1000;

    // Per window: the walk of the one sequence, the element that had the focus and the chords that end it. `waiting` marks the hold after a key that opens the command line.
    // The walk brings the focus back to that element after the leaf (`return_focus_to`).
    const onces = new Map();
    // Per window, when a chord was last typed here.
    const chord_at = new WeakMap();
    // The windows where the module stopped a key with Alt. Firefox reads the Alt keyup after a stopped keydown as a lone Alt and opens the menu bar, so that keyup stops here too.
    const alt_up_owed = new WeakSet();
    const owe_alt_up = (win, event) => event.altKey && alt_up_owed.add(win);
    function chord_key_up(win, event) {
      if (!alt_up_owed.has(win) || !event.isTrusted || event.key !== "Alt") return;
      alt_up_owed.delete(win);
      event.preventDefault();
      event.stopPropagation();
    }
    const chords_in = (win) => (once_missing ? [] : core.normal_once_keys(win));
    // The panel document, or "strip" or "buttons", or null outside the sidebar.
    const place_key = (win, element) => {
      const place = place_of(win, element);
      return place ? (place.doc ?? place.kind) : null;
    };

    // Each timer knows its turn, so an older one that a later key replaced ends nothing.
    const once_timer = (win, once, panel_was_up = false) => {
      win.clearTimeout?.(once.timer);
      const turn = (once.turn = (once.turn ?? 0) + 1);
      once.timer = win.setTimeout(() => {
        if (onces.get(win) !== once || once.turn !== turn) return;
        if (which_key_up(win)) return once_timer(win, once, true);
        if (panel_was_up) return once_timer(win, once);
        end_once(win);
      }, panel_was_up ? PANEL_POLL_MS : ONCE_IDLE_MS);
    };

    function end_once(win) {
      const once = onces.get(win);
      if (!once) return;
      onces.delete(win);
      win.clearTimeout?.(once.timer);
      once.walk.end();
      core.release_keys(win, ONCE_OWNER);
      undo_selection(win, once);
    }

    // A container group makes the focused tab the active one, because the commands act on the active tab. A sequence that ends with no action puts the tab that was active back, unless it is gone. An action, the command line opening, or a tab switch the user made keeps the choice: each clears `restore`.
    function undo_selection(win, once) {
      const previous = once.restore;
      once.restore = undefined;
      try {
        if (!previous || previous === win.gBrowser.selectedTab || !previous.isConnected || previous.closing) return;
        const in_strip = place_key(win, core.focused_element(win)) === "strip";
        win.gBrowser.selectedTab = previous;
        if (in_strip && has_function(once.element, "focus")) once.element.focus();
      } catch (error) {
        core.log_once(`the active tab was not put back after a container key: ${error}`);
      }
    }

    // After a key that opens the line, the hold goes on until the extension answers or the focus leaves, so a key typed fast never runs in the sidebar.
    // The extension took the held text and opens the line in the page now. Its answer comes only when that line closes, so the hold ends here.
    function line_taken(win, once) {
      if (onces.get(win) !== once || !once.waiting) return;
      end_once(win);
      focus_line(win, once);
    }

    function after_reply(win, once) {
      if (onces.get(win) === once && once.waiting) end_once(win);
    }

    // A line that opens in the page focuses itself inside the page only, and the window's focus would stay in the sidebar, so later keys would miss it. The module's own line panel takes the focus itself.
    const LINE_PANEL_ID = "desertfox-cmdline-panel";
    function focus_line(win, once) {
      const line_panel = win.document.getElementById?.(LINE_PANEL_ID);
      if (line_panel?.state === "open" || line_panel?.state === "showing") return;
      if (place_key(win, core.focused_element(win)) !== place_key(win, once.element)) return;
      win.gBrowser.selectedBrowser.focus();
    }

    // The record of each window's listener, which holds the first key of a row and of a hint binding, and the keys last told the core.
    const records = new Map();
    // A count is the digits typed before a key, kept as plain key objects so a key that falls through can replay them into the walk. It ends with every held key, and with the key it counted.
    // A key that waits for a second one (`g` of `gg`, a hint binding) keeps the count for that second key.
    const snapshot = (event) => ({ key: event.key, code: event.code, shiftKey: event.shiftKey, ctrlKey: event.ctrlKey, altKey: event.altKey, metaKey: event.metaKey });
    function drop_held(record) {
      record.pending = undefined;
      record.selection_held = undefined;
      record.hint_held = [];
      record.hint_events = [];
      record.count = [];
      record.held_event = undefined;
    }
    function forget_held_keys(win) {
      const record = records.get(win);
      if (!record) return;
      drop_held(record);
    }

    // `group` is the token of a prefix the walk starts inside, with its key already typed: a pane group, which the sidebar holds itself.
    // `quiet` keeps the which-key root list down, for a walk the user did not ask for with a chord.
    function start_once(win, group, quiet = false) {
      const element = core.focused_element(win);
      if (!place_of(win, element)) return { ok: false, error: "The focus is not in the sidebar" };
      const holder = core.keys_held_by(win);
      if (popup_owns_keys(win) || (holder !== undefined && holder !== ONCE_OWNER)) return { ok: false, error: "Another feature holds the keys" };
      // A second ask starts the sequence again.
      end_once(win);
      const chords = chords_in(win);
      const once = { element, chords: chords.length > 0 ? chords : [ONCE_KEY], waiting: false, walk: undefined };
      once.walk = core.key_walk(win, { group, once: group === undefined, ...(quiet && { root_list: false }), return_focus_to: element, on_reply: () => after_reply(win, once), on_line_taken: () => line_taken(win, once) });
      if (!once.walk) return { ok: false, error: "DesertFox sent no keys for here" };
      // A key typed before the chord is not the start of a row or a binding typed after the sequence.
      forget_held_keys(win);
      core.hold_keys(win, ONCE_OWNER);
      onces.set(win, once);
      once_timer(win, once);
      // The extension's ask arms the hold with no key of this feature, so the core hears here that the held keys are gone.
      retell_pending(win);
      return { ok: true };
    }

    // The extension's ask after the shortcut fired, for an older module path or a chord the keydown did not reach.
    // A text field takes only the chord's own keydown, so no request alone can start taking the keys typed into it.
    function arm_once() {
      const win = Services.focus?.activeWindow;
      if (!win || win.closed || !attached.has(win) || !core.may_act(win)) return { ok: false, error: "No Firefox window has the focus" };
      if (Date.now() - (chord_at.get(win) ?? Number.NEGATIVE_INFINITY) < ONCE_CONFIRM_MS) return { ok: true };
      if (is_field(core.focused_element(win))) return { ok: false, error: "The focus is in a text field" };
      return start_once(win);
    }

    // The chord itself, with the focus in a sidebar place: the hold starts before a key typed fast behind it. The key stops here, so the shortcut does not fire too.
    function chord_key(win, token, event) {
      // A held chord's auto-repeat would flip the hold on each keydown.
      if (event.repeat || !chords_in(win).includes(token) || !start_once(win).ok) return false;
      chord_at.set(win, Date.now());
      event.preventDefault();
      event.stopPropagation();
      return true;
    }

    // A group key in a sidebar place, with no field and no row of the sidebar table on it: the sequence starts inside the group, so eH, eL and eJ reach the extension as `<group key> <key>` and run from the tree. The same hold as `<A-o>`, so it ends the same way.
    // A container group (`c`, `C`) works in the strip only and acts on the focused tab, which the extension knows as the active one: so the tab becomes active here, and a sequence that ends with no action puts the old one back.
    function group_key(win, place, token, event) {
      const pane = pane_groups_of(win).includes(token);
      const containers = !pane && sidebar_groups_of(win).includes(token);
      if (!(pane || containers) || once_missing || place.field || event.repeat || event.ctrlKey || event.altKey || event.metaKey || core.sidebar_row(win, [token])) return false;
      const target = containers ? strip_items(win)?.current : undefined;
      if (containers && (place.kind !== "strip" || !is_tab(target))) return false;
      const previous = containers ? win.gBrowser.selectedTab : undefined;
      if (containers && target !== previous) {
        // Firefox moves the focus to the new tab only from the old one, as in start_range.
        if (has_function(target, "focus")) target.focus();
        win.gBrowser.selectedTab = target;
      }
      if (!start_once(win, token).ok) {
        if (containers && target !== previous) win.gBrowser.selectedTab = previous;
        return false;
      }
      if (containers && target !== previous) onces.get(win).restore = previous;
      event.preventDefault();
      event.stopPropagation();
      return true;
    }

    // ---- The fall-through: a key no sidebar row binds starts the same walk, as if `<A-o>` came first. It is no chord, so it shows no root list. Its Alt keyup is owed by the keydown wrapper, like every stopped Alt key.
    // Only a key that begins a path of the tree is taken, so a key the tree does not bind (Tab, most function keys, Firefox's shortcuts) stays Firefox's.
    // A mode leaf is never taken: insert, pass-next, ignore, caret and visual mode would act on the page while the focus stays here, where no key leaves them.

    const fall_missing = once_missing || (typeof core.walk_tree !== "function" && typeof core.scope_tree !== "function");
    // The tree the walk reads: the selected tab's site rule tree first. An older core lends only the state's own tree.
    const walk_tree = (win) => (typeof core.walk_tree === "function" ? core.walk_tree(win) : core.scope_tree(win));

    // The node of the walk's tree at `tokens`, read as data.
    function tree_node_at(win, tokens) {
      let node = walk_tree(win);
      for (const token of tokens) {
        const children = node?.children;
        if (typeof children !== "object" || children === null || !Object.hasOwn(children, token)) return undefined;
        node = children[token];
      }
      return node;
    }
    const is_branch = (node) => typeof node?.children === "object" && node.children !== null;
    const asks_key_list = (node) => node?.native === "help.whichkey";
    const is_mode_leaf = (node) => typeof node?.native === "string" && node.native.startsWith("mode.");

    // `held` is the sidebar's held first key of a row (the `g` of `gg`), which the walk reads first, so `gt` and `gT` still run. A held key that begins no path with this one drops, and the key runs alone, as on a page (`gJ` runs `J`).
    // A first key that is a prefix starts the walk inside it, as the pane group does, so the prefix's panel follows at once.
    // A count typed before it replays its digits, then the held key, into the walk, so `3gt` and `3:` run as on a page. The walk then starts outside the prefix, because a count must come before it.
    // `held`: the keys already typed of this sequence (the sidebar's held `g`, or the hint keys held before), with `held_events` for them, the events as typed so a chord or a named key replays as itself. The whole path walks when the tree has it, as `;u` walks `; u`.
    function fall_through(win, place, held, token, event, counted, held_events = []) {
      let count = counted;
      if (fall_missing || place.field) return;
      const path = [...held, token];
      const whole = held.length > 0 ? tree_node_at(win, path) : undefined;
      // A held key that begins no path with this one ends the sequence, and its count with it, as on a page.
      if (held.length > 0 && whole === undefined) count = [];
      const tokens = whole === undefined ? [token] : path;
      const node = whole ?? tree_node_at(win, tokens);
      if (node === undefined || is_mode_leaf(node)) return;
      // The repeat of a held key whose walk ended, as a held e that came here with ee: a new walk would end in ee again and bounce the focus.
      if (event.repeat && is_branch(node)) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (asks_key_list(node) && show_sidebar_list(win, place)) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      const group = count.length === 0 && (tokens.length > 1 || is_branch(node)) ? tokens[0] : undefined;
      if (!start_once(win, group, true).ok) return;
      const once = onces.get(win);
      once.fell = { typed: group === undefined ? [] : [group] };
      // The held keys the walk is still to hear: all of them, or all but the one it started inside.
      const from = group === undefined ? 0 : 1;
      const to_replay = tokens.slice(from, -1);
      if (count.length + to_replay.length > 0 && !replay(win, once, [...count, ...held_events.slice(from, tokens.length - 1)], to_replay)) return;
      if (tokens.length > 1 || group === undefined) return once_key(win, once, event);
      event.preventDefault();
      event.stopPropagation();
    }

    // Feeds keys the sidebar already took into the walk as plain objects, which the walk reads by key and modifiers only. `typed` are the tokens among them that are no count digits.
    // False, with the walk ended, when the walk takes any of them as more than a pending key.
    function replay(win, once, events, typed) {
      for (const replayed of events) {
        if (once.walk.feed(replayed).kind !== "pending") return end_once(win), false;
      }
      once.fell.typed.push(...typed);
      return true;
    }

    // Firefox's tab switch is async: it blurs the sidebar and focuses the new tab's page when the new page can show, which can come after the walk gave the focus back. It fires TabSwitchDone after that focus.
    // So a leaf's own switch takes the focus back at that event, only from the page of the tab it switched to. A key, a click or a blur in between is the user's move and drops it, and so does this much time, a bound for a switch that never finishes.
    const SWITCH_DONE_MS = 5000;
    const focus_after_switch = new Map();
    function switch_done(win) {
      const back = focus_after_switch.get(win);
      if (!back) return;
      focus_after_switch.delete(win);
      const browser = win.gBrowser.selectedBrowser;
      if (Date.now() > back.until || win.gBrowser.selectedTab !== back.tab || core.focused_element(win) !== browser) return;
      if (back.element.isConnected && Services.focus?.activeWindow === win && core.may_act(win)) back.element.focus();
    }

    // Every key goes nowhere but the sequence. A key that binds nothing ends it, as in a page, so it never types into a search box.
    function once_key(win, once, event) {
      // A guard the arm passed can fail later: the module or the toolbar switch went off, DesertFox went away, a menu opened. The key then goes on.
      if (!core.may_act(win) || core.keys_held_by(win) !== ONCE_OWNER || popup_owns_keys(win)) return end_once(win);
      const token = core.token_of(event);
      if (!token) return;
      const fell_to = once.fell && tree_node_at(win, [...once.fell.typed, token]);
      if (is_mode_leaf(fell_to)) return end_once(win);
      event.preventDefault();
      event.stopPropagation();
      // The list is up before the walk ends, so the end's report of no pending keys leaves it.
      // A path of one key asked before the walk began.
      if (once.fell?.typed.length > 0 && asks_key_list(fell_to) && show_sidebar_list(win, place_of(win, once.element))) return end_once(win);
      // The auto-repeat of the chord that armed the hold ends nothing.
      if (once.chords.includes(token) && event.repeat) return;
      if (once.chords.includes(token)) chord_at.set(win, Date.now());
      if (token === ESCAPE || once.chords.includes(token)) return end_once(win);
      // A leaf that switches the tab (`J`, `gt`) fires TabSelect inside the feed, and that switch must not cancel the walk, which then gives the focus back.
      once.feeding = true;
      let step;
      try {
        step = once.walk.feed(event);
      } finally {
        once.feeding = false;
      }
      if (step.kind === "pending") {
        once.fell?.typed.push(token);
        return once_timer(win, once);
      }
      // The command line opens: a key typed meanwhile runs nothing and goes to the line's text.
      if (step.kind === "held") return;
      if (step.kind === "line") {
        once.restore = undefined;
        once.waiting = true;
        return;
      }
      if (step.kind === "ran") {
        once.restore = undefined;
        if (step.held) once_timer(win, once);
        else end_once(win);
        return;
      }
      end_once(win);
      // A key the tree lacks, a hint key or one that needs page code among them, goes out as a `run`, so the extension says why it does not run here.
      // Not from a text field: the key is a character the user typed there, and it must not reach the extension or a refusal toast.
      // Not after a fall-through either: the user asked for no walk, and a key off the tree stays silent, as on a page.
      if (step.kind !== "none" || is_field(once.element) || once.fell) return;
      const refused = core.send("run", { keys: step.keys, count: 0 });
      if (!refused.ok) core.log_once(`a key was not sent to DesertFox: ${refused.problem}`);
    }

    // ---- The tab range in the strip. Firefox keeps the active tab in every multiselection, so `v` first makes the focused tab the active one, and the range's anchor is that tab.
    // The extension runs every key of the range with its own range commands. The module takes only the keys of the state's range table, and only with the focus in the strip, so it holds no key of the window.

    // Per window while a range runs: { pending }, the first key of a two-key row of the range table, and { sidebar_held }, the first key of a two-key sidebar row that keeps the range.
    const ranges = new Map();

    const RANGE_START = "tab_range.start";
    const RANGE_KEY = "tab_range.key";

    // The reply's `value` says when the extension's range is over: after an action, or for a key that came once it was. A refused start leaves no range either. A refused action keeps it.
    const RANGE_OFF = "off";
    // The reply of a drop that moved tabs.
    const DROPPED = "dropped";

    // An `implicit` range is one the module starts for a tab key typed with a selection and no range. It ends with the reply to that key, whether the action ran or not.
    function send_range_key(win, range, request, keys) {
      const sent = core.send(request, { keys: keys.join(" ") }, (reply) => {
        if (range === undefined || ranges.get(win) !== range) return;
        if (reply.value === RANGE_OFF || (!reply.ok && request === RANGE_START) || (range.implicit && request === RANGE_KEY)) {
          ranges.delete(win);
          retell_pending(win);
        }
      });
      if (sent.ok) return;
      core.log_once(`a tab range key was not sent to DesertFox: ${sent.problem}`);
      if (range !== undefined && ranges.get(win) === range) ranges.delete(win);
    }

    function start_range(win, keys) {
      const where = strip_items(win);
      if (range_missing || !where || !is_tab(where.current) || !core.tab_range_end(win)) return false;
      // Firefox moves the focus to the new tab only from the old one. From the strip's container it blurs it, and the focus would leave the strip.
      // The switch clears the selection, so the selected tabs are read first and put back before the start, which keeps the selection as the range's selected tabs.
      const selected = selected_tabs(win);
      if (has_function(where.current, "focus")) where.current.focus();
      win.gBrowser.selectedTab = where.current;
      for (const tab of selected) if (!tab.multiselected && has_function(win.gBrowser, "addToMultiSelectedTabs")) win.gBrowser.addToMultiSelectedTabs(tab);
      const range = { pending: undefined };
      ranges.set(win, range);
      send_range_key(win, range, RANGE_START, keys);
      return true;
    }

    // A tab key of the range table (d, yy, p) typed in the strip with a selection and no range: the module starts a range at the active tab and sends the key behind the start, so the extension's action reads the selection. The first key of a two-key row waits in `record.selection_held`, or in the sidebar's own held key when both tables begin with it (g of gg and ga).
    // True when the key is taken.
    function selection_key(win, record, place, token, event) {
      const held = record.selection_held;
      record.selection_held = undefined;
      if (place.kind !== "strip" || selection_route_missing || record.hint_held.length > 0) return false;
      // The auto-repeat of a held first key keeps it pending, and the repeat of a spent key is spent again.
      if (event.repeat && held !== undefined && token === held) {
        record.selection_held = held;
        return true;
      }
      if (event.repeat && token === record.selection_spent) return true;
      if (!event.repeat) record.selection_spent = undefined;
      const selected = selected_tabs(win);
      // An extension with no select row clears a selection at its range start, so the keys act on the selected tabs only when it sends one.
      const start_keys = selected.length > 0 && core.sidebar_keys_for(win, SELECT) ? core.sidebar_keys_for(win, VISUAL) : undefined;
      if (!start_keys) return false;
      // The sidebar's own held key (g of gg and gt) is a range prefix only when the range table opens a group with it. Its pair is the sidebar's when the sidebar's table binds it (gg), and runs as without a selection when normal mode binds it (gt).
      const sidebar_first = record.pending !== undefined && core.tab_range_row(win, [record.pending])?.prefix ? record.pending : undefined;
      // The repeat of the sidebar's held first key keeps it held, so a held g does not complete gg.
      if (event.repeat && token === sidebar_first) return true;
      const first = record.pending ?? held;
      const pair = first === undefined ? undefined : core.tab_range_row(win, [first, token]);
      const stray = pair?.kind !== "act" && (held !== undefined || (sidebar_first !== undefined && !core.sidebar_row(win, [sidebar_first, token]) && (fall_missing || tree_node_at(win, [sidebar_first, token]) === undefined)));
      if (stray) {
        drop_held(record);
        // With no range, `j` and the rest are the sidebar's, so the list is the sidebar's.
        if (!fall_missing && asks_key_list(tree_node_at(win, [token])) && show_sidebar_list(win, place)) return true;
        record.selection_spent = token;
        return true;
      }
      // A pair the walk's tree binds (gt, gp, gr) runs as without a selection, so its second key does not act on the selected tabs alone.
      if (sidebar_first !== undefined && pair?.kind !== "act") return false;
      const keys = pair?.kind === "act" ? [first, token] : [token];
      const row = pair?.kind === "act" ? pair : core.tab_range_row(win, [token]);
      if (row?.kind === "act") {
        drop_held(record);
        record.spent_key = token;
        const range = { pending: undefined, implicit: true };
        ranges.set(win, range);
        send_range_key(win, range, RANGE_START, start_keys);
        send_range_key(win, range, RANGE_KEY, keys);
        return true;
      }
      if (row?.prefix && !core.sidebar_row(win, [token])) {
        record.selection_held = token;
        return true;
      }
      return false;
    }

    // Whether `first` begins a two-key sidebar row that keeps a range (`zJ` bound to `sidebar.move_down`), so the range waits for the second key.
    const begins_range_keeper = (win, first) =>
      typeof core.sidebar_keys_for === "function" &&
      [...KEEPS_RANGE].some((id) => {
        const keys = core.sidebar_keys_for(win, id);
        return keys?.length === 2 && keys[0] === first;
      });

    // `tell` sends the extension the range table's end, for an end the extension did not see: a key off the table, a focus move.
    function end_range(win, tell) {
      if (!ranges.delete(win)) return;
      const keys = tell && !range_missing ? core.tab_range_end(win) : undefined;
      if (keys) send_range_key(win, undefined, RANGE_KEY, keys);
    }

    // True when the range took the key. A key off the table ends the range and goes on as a sidebar key, unless it asks for the key list, which needs no end.
    function range_key(win, range, place, token, event) {
      if (place.kind !== "strip") {
        end_range(win, true);
        return false;
      }
      // The auto-repeat of a held first key keeps it pending, and the repeat of a spent key is spent again. A held motion key (j) is neither.
      if (event.repeat && (token === range.pending || token === range.spent || token === range.sidebar_held)) return true;
      if (!event.repeat) range.spent = undefined;
      const sidebar_held = range.sidebar_held;
      range.sidebar_held = undefined;
      if (sidebar_held !== undefined) {
        const own = core.sidebar_row(win, [sidebar_held, token]);
        if (KEEPS_RANGE.has(own?.id)) {
          ACTIONS[own.id].strip(win, place, [sidebar_held, token]);
          return true;
        }
        if (token === ESCAPE) return retell_pending(win), true;
        // Any other pair is the sidebar's: the range ends, and the held key goes on as the sidebar's own held key.
        records.get(win).pending = sidebar_held;
        end_range(win, true);
        return false;
      }
      const pending = range.pending;
      range.pending = undefined;
      const pair = pending === undefined ? undefined : core.tab_range_row(win, [pending, token]);
      // A key after a group's first key that the group does not bind is spent: it must not run alone on the range.
      if (pending !== undefined && !pair?.kind) {
        // The key list is no stray key: it ends the pending key in the turn that draws the list.
        if (!fall_missing && asks_key_list(tree_node_at(win, [token])) && show_key_list(win, "range")) return true;
        range.spent = token;
        retell_pending(win);
        return true;
      }
      const keys = pair?.kind ? [pending, token] : [token];
      const row = pair?.kind ? pair : core.tab_range_row(win, keys);
      if (row?.prefix) {
        range.pending = token;
        return true;
      }
      if (!row?.kind) {
        if (!fall_missing && asks_key_list(tree_node_at(win, [token])) && show_key_list(win, "range")) return true;
        const own = core.sidebar_row(win, [token]);
        if (KEEPS_RANGE.has(own?.id)) {
          ACTIONS[own.id].strip(win, place, [token]);
          return true;
        }
        if (own?.prefix && begins_range_keeper(win, token)) {
          range.sidebar_held = token;
          retell_pending(win);
          return true;
        }
        end_range(win, true);
        return false;
      }
      if (row.kind === "end") ranges.delete(win);
      // The range is over once the action runs, and a repeat must not run the key's normal meaning then (u reopens a closed tab).
      if (row.kind === "act") records.get(win).spent_key = token;
      send_range_key(win, row.kind === "end" ? undefined : range, RANGE_KEY, keys);
      return true;
    }

    // ---- The half-typed keys, for the which-key panel. The walk after `<A-o>` and the pane group tells the core its own keys.

    const pending_missing = typeof core.set_pending_keys !== "function";

    function pending_now(win, record) {
      if (onces.has(win)) return undefined;
      const range = ranges.get(win);
      if (range?.pending !== undefined) return { source: "range", keys: [range.pending] };
      if (range?.sidebar_held !== undefined) return { source: "sidebar", keys: [range.sidebar_held] };
      if (record.selection_held !== undefined) return { source: "range", keys: [record.selection_held] };
      // The held keys of a binding such as `g x B` run longer than the sidebar's one held key, which they begin.
      const keys = record.hint_held.length > 0 && !record.hints_inert ? record.hint_held : record.pending === undefined ? [] : [record.pending];
      return keys.length > 0 ? { source: "sidebar", keys: [...keys] } : undefined;
    }

    // The core hears only a change, so a key that holds nothing does not close a list another feature showed.
    function tell_pending(win, record) {
      if (pending_missing) return;
      const now = pending_now(win, record);
      const told = record.told;
      if (told?.source === now?.source && told?.keys.join(" ") === now?.keys.join(" ")) return;
      record.told = now;
      // The core keeps one source a window, so new keys replace the old ones without a clear.
      if (now) core.set_pending_keys(win, now.source, now.keys);
      else if (told) core.set_pending_keys(win, told.source, undefined);
    }
    // For a change with no event of the window: a reply that ended the range.
    const retell_pending = (win) => {
      const record = records.get(win);
      if (record) tell_pending(win, record);
    };

    // ---- Keys of a text field in a panel: the insert table's rows, as in a field on a page. <A-Escape> stays unbound, because a panel has no page to send an Escape to. <C-r> stays Firefox's reload.

    // The windows where a key of this feature drew the root list.
    const lists_up = new WeakSet();

    // Draws the list of one of the sidebar's own modes (WHICH_KEY_ROOT_MODES in the protocol). False with nothing drawn, so an extension that sends no list keeps the normal one, which the walk shows.
    function show_key_list(win, mode) {
      if (field_keys_missing || core.show_root_list(win, `keymap:${mode}`) !== true) return false;
      lists_up.add(win);
      return true;
    }

    // The sidebar's list names the rows of its table, and none of them runs in the chat's start page. The walk shows the normal list there.
    const show_sidebar_list = (win, place) => place?.kind !== CHAT_START && show_key_list(win, "sidebar");

    function field_key(win, place, token) {
      if (field_keys_missing) return false;
      const row = core.insert_row(win, token);
      if (row === "help.whichkey") {
        const drawn = core.show_root_list(win) === true;
        if (drawn) lists_up.add(win);
        return drawn;
      }
      // A plain Escape is the sidebar table's row, so it still does nothing when that table is missing.
      return row === "mode.escape" && token !== ESCAPE && leave(win, place) !== false;
    }

    // ---- Windows.

    const attached = new Map();
    const loading = new Map();
    let stopped = false;

    // A digit with no sidebar row on it starts or goes on a count. A 0 starts none, so it follows the page's rule. Digits past the sixth are taken and dropped, as the matcher does.
    function count_key(win, record, place, token, event) {
      if (place.field || !/^[0-9]$/.test(token) || record.pending !== undefined || record.hint_held.length > 0 || event.repeat) return false;
      if (core.sidebar_row(win, [token])) return false;
      // As on a page, a digit the tree binds at its root runs its binding when no count is typed, and a 0 starts no count.
      if (record.count.length === 0 && (token === "0" || (!fall_missing && tree_node_at(win, [token]) !== undefined))) return false;
      if (record.count.length < MAX_COUNT_DIGITS) record.count.push(snapshot(event));
      event.preventDefault();
      event.stopPropagation();
      return true;
    }

    // A count repeats the moves of a row. The others drop it: `5G` has no page meaning, and `x` must never close many tabs on one key.
    // The first run decides whether the key is taken. A later one that refuses (the focus left) stops the repeat.
    function run_counted(win, place, choice, count) {
      const repeats = count.length === 0 || !REPEATED.has(choice.id) ? 1 : Math.min(Number(count.map((digit) => digit.key).join("")), MAX_REPEAT);
      const act = ACTIONS[choice.id][place.kind];
      for (let done = 0; done < repeats; done++) {
        if (act(win, place, choice.keys) === false) return done > 0;
      }
      return true;
    }

    // The auto-repeat of an `x` that closed a tab goes on closing while its focus stays, as long as it did not end a workspace: it must not close the tabs of the workspace shown next.
    // Firefox moves the focus of the selected tab it closes to the page, where the repeats run as `xx`.
    function close_repeat_is_spent(win, record, event) {
      const held = record.held_close;
      if (!held || core.token_of(event) !== held.key) return false;
      const place = place_of(win, event.originalTarget ?? event.target);
      held.spent ||= !place || place.field || !runs_in(CLOSE_ITEM, place);
      return held.spent;
    }

    function on_key(win, record, event) {
      if (typing || !event.isTrusted || event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      if (!event.repeat) {
        record.held_close = undefined;
        record.spent_key = undefined;
      } else if (core.token_of(event) === record.spent_key || close_repeat_is_spent(win, record, event)) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      // A key after the switch is the user's next move, such as an Escape to the page, which no pull back must undo.
      focus_after_switch.delete(win);
      const once = onces.get(win);
      // The hold owns every key, so a key the sidebar held before it no longer begins a row.
      if (once) {
        drop_held(record);
        return once_key(win, once, event);
      }
      const place = place_of(win, event.originalTarget ?? event.target);
      if (!place) {
        drop_held(record);
        return;
      }
      // Another feature holds the window's keys (a hint session on the chrome): the sidebar claims nothing until it lets go.
      if (core.keys_held_by(win) !== undefined || popup_owns_keys(win) || !core.may_act(win)) return;
      const token = core.token_of(event);
      if (!token) return;
      // A held one-shot hands its keys to normal mode, so a `d` after it must not act on the range.
      if (chord_key(win, token, event)) {
        end_range(win, true);
        drop_held(record);
        return;
      }
      // The sidebar stops the keys it takes, so the which-key panel's own close on the window never hears them. A key that opens the list shows it again below.
      if (lists_up.delete(win)) core.hide_root_list(win);
      // A vim session in the search box of the history or bookmarks panel takes its keys first, the field's Escape and <A-n> among them.
      if (place.kind === "panel" && place.field && core.vim_field?.()?.key(win, event, token) === true) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (place.kind === "panel" && place.field && field_key(win, place, token)) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (place.kind === CHAT_START) return fall_through(win, place, [], token, event, [], []);
      if (place.kind === BUTTONS) return buttons_key(win, place, token, event);
      const range = ranges.get(win);
      if (range && range_key(win, range, place, token, event)) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (selection_key(win, record, place, token, event)) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      // The auto-repeat of a hint key's key on Customize is still that key, so it counts as no key of its own.
      if (place.panel === "customize" && event.repeat && token === record.inert_key) return;
      record.inert_key = undefined;
      // A held hint key goes on first, so the `e` of a hint key `;e` starts no pane group.
      if (record.pending === undefined && record.hint_held.length === 0 && group_key(win, place, token, event)) return;
      if (count_key(win, record, place, token, event)) return;
      const count = record.count;
      const held_event = record.held_event;
      const choice = decide(place, token, record.pending, (keys) => core.sidebar_row(win, keys));
      record.pending = choice.pending;
      record.held_event = choice.pending === undefined ? undefined : snapshot(event);
      const lent = place.field ? undefined : hint_lent();
      const browser_keys = lent ? core.chrome_hint_keys(win) : [];
      const held_before = record.hint_held;
      const hint_keys = lent ? [...browser_keys, ...page_hint_keys(win, lent)] : [];
      const hint = lent ? lent.match_binding(hint_keys, held_before, event) : { take: false, held: [] };
      // A key that goes on with held hint keys is the hint's, even one the sidebar binds alone: the `l` of `;yl` is no expand. Else a sidebar row on the key wins, so a hint key rebound onto `d` still closes the tab.
      const hint_goes_on = held_before.length > 0 && hint.take && (hint.done ? hint.keys.length : hint.held.length) > held_before.length;
      const hint_wins = hint_goes_on || choice.id === undefined;
      // Held keys stay only while no sidebar action ran on the key, so gg then B starts nothing. A key that ends the held keys is tried alone, so gg still works after a failed binding.
      record.hint_held = hint_wins ? hint.held : [];
      // The events of the held hint keys, kept as typed for the walk to hear if the path goes on down the tree.
      const events_before = record.hint_events;
      record.hint_events = record.hint_held.length === held_before.length + 1 ? [...events_before, snapshot(event)] : record.hint_held.length === 1 ? [snapshot(event)] : [];
      if (choice.pending === undefined && record.hint_held.length === 0) record.count = [];
      // A key that ends the held hint keys (`;` or `W`, with no sidebar `g` held) walks the whole path when the command tree has it, as `;u` walks `; u`. With no such path it is dropped and runs nothing, so it is never the command it names alone. The sidebar's own held `g` keeps its retry below.
      if (held_before.length > 0 && !hint_goes_on && !choice.take && choice.unbound && choice.held === undefined) {
        const walked = tree_node_at(win, [...held_before, token]);
        const on_customize = place.panel === "customize";
        // Customize walks nothing, so it follows the path itself: the held keys grow until the path ends.
        record.hint_held = on_customize && is_branch(walked) ? [...held_before, token] : [];
        record.hint_events = record.hint_held.length > 0 ? [...events_before, snapshot(event)] : [];
        record.pending = undefined;
        record.count = [];
        if (on_customize) {
          record.inert_key = token;
          return;
        }
        if (walked !== undefined) return fall_through(win, place, held_before, token, event, count, events_before);
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      // Customize has no hint targets: a hint key is followed to its end there and its keys stay Firefox's. It starts no hints, runs no row, falls to no walk and shows no which-key panel.
      record.hints_inert = place.panel === "customize";
      if (record.hints_inert && hint.take && (hint_goes_on || !choice.take)) {
        record.pending = undefined;
        record.count = [];
        record.inert_key = token;
        return;
      }
      // A refused start on a key that goes on with held hint keys still takes a key the sidebar binds, so the `l` of `;yl` never expands a row. An unbound key goes on to Firefox.
      if (hint.done && hint_wins && !record.hints_inert && (start_hint(win, lent, browser_keys, hint.keys.join(" "), event) || (hint_goes_on && choice.take))) {
        drop_held(record);
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        return;
      }
      // The key of a binding being typed is the sidebar's: no other listener sees half of it.
      if (hint.take && !hint.done && record.hint_held.length > 0 && (hint_goes_on || !choice.take)) {
        if (hint_goes_on) record.pending = undefined;
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        return;
      }
      if (!choice.take) {
        if (choice.unbound && record.hint_held.length === 0) fall_through(win, place, choice.held === undefined ? [] : [choice.held], token, event, count, [held_event]);
        return;
      }
      // The action runs first, so one that refuses or throws leaves the key to Firefox.
      if (choice.id && !run_counted(win, place, choice, count)) return;
      event.preventDefault();
      event.stopPropagation();
    }

    function buttons_key(win, place, token, event) {
      if ([...token].length === 1 && !group_key(win, place, token, event)) fall_through(win, place, [], token, event, [], []);
    }

    function attach(win) {
      if (stopped || attached.has(win) || win.document?.documentElement?.getAttribute("windowtype") !== BROWSER) return;
      const record = { pending: undefined, hint_held: [], hint_events: [], hints_inert: false, inert_key: undefined, count: [], held_event: undefined, told: undefined, held_close: undefined, spent_key: undefined };
      records.set(win, record);
      const guarded = (handler) => (event) => {
        try {
          handler(event);
        } catch (error) {
          // A Firefox internal that changed lands here: the key goes on as if the feature were not there.
          core.log_once(`a key was left alone after an error in the sidebar keys: ${error}`);
        }
        try {
          tell_pending(win, record);
        } catch (error) {
          core.log_once(`the sidebar's half-typed keys were not told: ${error}`);
        }
      };
      // Every stopped Alt key owes its keyup here once, so no path of on_key has to remember it. A key stopped before this handler never reaches it, and one on_key leaves to Firefox needs no keyup.
      const keydown = guarded((event) => {
        const stopped_before = event.defaultPrevented;
        try {
          on_key(win, record, event);
        } finally {
          if (!stopped_before && event.defaultPrevented) owe_alt_up(win, event);
        }
      });
      const keyup = guarded((event) => chord_key_up(win, event));
      const focus = guarded((event) => {
        drop_held(record);
        // The focus left the place the prefix was typed in: the sequence ends there.
        const once = onces.get(win);
        const here = once && place_key(win, core.focused_element(win));
        if (once && (here === null || here !== place_key(win, once.element))) {
          // The user moved the focus on purpose, so the tab choice stays.
          once.restore = undefined;
          end_once(win);
        }
        if (ranges.has(win) && place_key(win, core.focused_element(win)) !== "strip") end_range(win, true);
        const region = page_region_of(win, event.originalTarget ?? event.target);
        if (region) last_page_focus.set(win, new WeakRef(region));
      });
      // Firefox fires SidebarFocused at the page when the user opens a panel, and every other panel moves the focus into itself then. Customize does not, so the focus stays on the launcher button that opened it and the keys never reach the page.
      // The event goes to the panel's own window, which a new page replaces, so the window is hooked on each SidebarShown. Adding the same function twice adds it once.
      const sidebar_focused = guarded(() => {
        const doc = sidebar_document(win);
        if (panel_of(doc) !== "customize" || !core.may_act(win)) return;
        customize_controls(doc)[0]?.focus();
      });
      const sidebar_shown = guarded(() => {
        const content = win.SidebarController?.browser?.contentWindow;
        if (has_function(content, "addEventListener")) content.addEventListener("SidebarFocused", sidebar_focused);
      });
      const pointer_down = (event) => event.isTrusted && focus_after_switch.delete(win);
      const tab_switch_done = guarded(() => switch_done(win));
      const blur = guarded(() => {
        drop_held(record);
        alt_up_owed.delete(win);
        focus_after_switch.delete(win);
        end_once(win);
      });
      const unload = () => detach(win);
      // A tab switch the range did not make leaves Firefox's own selection, and the range's moves would do nothing.
      // A tab switch also ends the one-shot sequence, unless the line is opening or the sequence's own leaf made it, and drops a held first key.
      const tab_select = guarded(() => {
        ranges.delete(win);
        drop_held(record);
        const once = onces.get(win);
        // Firefox can finish the switch inside the leaf, so the pull back is armed here, before TabSwitchDone.
        if (once?.feeding) focus_after_switch.set(win, { element: once.element, tab: win.gBrowser.selectedTab, until: Date.now() + SWITCH_DONE_MS });
        else if (once && !once.waiting) {
          // The user's own switch stays.
          once.restore = undefined;
          end_once(win);
        }
      });
      // A closing tab ends the sequence, unless the sequence's own leaf closed it. Only the old active tab closing drops the restore: any other tab leaves the old one to come back.
      const tab_close = guarded((event) => {
        const once = onces.get(win);
        if (once && event.target === once.restore) once.restore = undefined;
        if (!once?.feeding) end_once(win);
      });
      const strip = win.gBrowser?.tabContainer;
      const root = win.windowRoot;
      root.addEventListener("keydown", keydown, true);
      root.addEventListener("keyup", keyup, true);
      for (const type of ["mousedown", "pointerdown"]) root.addEventListener(type, pointer_down, true);
      win.addEventListener("TabSwitchDone", tab_switch_done);
      win.addEventListener("SidebarShown", sidebar_shown);
      win.addEventListener("focus", focus, true);
      win.addEventListener("blur", blur);
      win.addEventListener("unload", unload, { once: true });
      if (has_function(strip, "addEventListener")) {
        strip.addEventListener("TabSelect", tab_select);
        strip.addEventListener("TabClose", tab_close);
      }
      attached.set(win, () => {
        drop_held(record);
        tell_pending(win, record);
        root.removeEventListener("keydown", keydown, true);
        root.removeEventListener("keyup", keyup, true);
        for (const type of ["mousedown", "pointerdown"]) root.removeEventListener(type, pointer_down, true);
        win.removeEventListener("TabSwitchDone", tab_switch_done);
        win.removeEventListener("SidebarShown", sidebar_shown);
        const content = win.SidebarController?.browser?.contentWindow;
        if (has_function(content, "removeEventListener")) content.removeEventListener("SidebarFocused", sidebar_focused);
        win.removeEventListener("focus", focus, true);
        win.removeEventListener("blur", blur);
        win.removeEventListener("unload", unload);
        if (has_function(strip, "removeEventListener")) {
          strip.removeEventListener("TabSelect", tab_select);
          strip.removeEventListener("TabClose", tab_close);
        }
      });
    }

    function detach(win) {
      if (finds.has(win)) clear_highlight(win, finds.get(win));
      finds.delete(win);
      end_once(win);
      drop_list_wait(win);
      focus_after_switch.delete(win);
      ranges.delete(win);
      attached.get(win)?.();
      attached.delete(win);
      records.delete(win);
    }

    // A window's type is known only once its document has loaded. A window just opened shows a finished about:blank first.
    function attach_when_loaded(win) {
      if (stopped || attached.has(win) || loading.has(win)) return;
      if (win.document?.readyState === "complete" && win.location?.href !== "about:blank") return attach(win);
      const on_load = () => {
        loading.delete(win);
        try {
          attach(win);
        } catch (error) {
          core.log_once(`the sidebar keys skipped a window after an error: ${error}`);
        }
      };
      win.addEventListener("load", on_load, { once: true });
      loading.set(win, () => win.removeEventListener("load", on_load));
    }

    const window_watcher = {
      observe(subject, topic) {
        if (topic === "domwindowclosed") {
          loading.get(subject)?.();
          loading.delete(subject);
          return;
        }
        if (topic !== "domwindowopened") return;
        try {
          attach_when_loaded(subject);
        } catch (error) {
          core.log_once(`the sidebar keys skipped a window after an error: ${error}`);
        }
      },
    };

    function stop_all() {
      if (stopped) return;
      stopped = true;
      try {
        Services.ww.unregisterNotification(window_watcher);
      } catch (_) {
        // It was never registered: the start failed before it.
      }
      for (const win of [...attached.keys()]) detach(win);
      for (const undo_load of loading.values()) undo_load();
      loading.clear();
    }

    try {
      core.on_shut_down(stop_all);
      // A window key drops what the sidebar holds half typed. A key that opens the command line keeps its hold until the line has the focus.
      core.on_window_key?.((win) => {
        const record = records.get(win);
        if (!record) return false;
        if (onces.get(win)?.waiting) return true;
        drop_held(record);
        end_once(win);
        retell_pending(win);
        return false;
      });
      if (!once_missing) {
        core.register_kind("sidebar.normal_once", arm_once);
        // A new DesertFox knows nothing of a sequence typed for the one before.
        core.on_hello(() => [...onces.keys()].forEach(end_once));
      }
      // A new DesertFox knows no range of the one before.
      if (!range_missing && typeof core.on_hello === "function")
        core.on_hello(() => {
          ranges.clear();
          for (const win of records.keys()) retell_pending(win);
        });
      // An older core lends nothing, and ee then leaves the focus where Firefox puts it.
      if (typeof core.share_sidebar_lists === "function") core.share_sidebar_lists({ focus: focus_list, drop: drop_list_wait });
      if (!find_missing) core.register_kind("strip_find.search", strip_find_search);
      Services.ww.registerNotification(window_watcher);
      for (const win of Services.wm.getEnumerator(BROWSER)) attach_when_loaded(win);
      // Said last, so the extension sends the strip rows only to a module whose start went through. A sidebar without the find stays off, as the n and N rows need it.
      if (!find_missing) core.set_hello_flag("sidebar", true);
    } catch (error) {
      stop_all();
      throw error;
    }
  }
})(this);
