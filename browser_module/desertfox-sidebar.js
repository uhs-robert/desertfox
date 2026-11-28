// DesertFox browser module, the sidebar feature: keys in Firefox's own sidebar, the vertical tab strip and the history, bookmarks and open tabs panels. See docs/design/browser_module.md.
// The keys come from the sidebar table in the extension's state (the core's sidebar_row). They act only with the focus in one of those places, never in an add-on's sidebar and never in a text field, except the key that leaves.
// In a panel the moves type arrow keys, so Firefox keeps its own selection and scrolling. In the strip they move the strip's own keyboard focus.
// A `hint.browser` binding (`gB`) typed there starts chrome hints through the start they lend, since this feature takes the `g` first.
// `<A-o>` (`mode.normal_once`) there holds the window's keys for one key sequence of the locked-page tree, which runs as on a locked page. The extension asks for it with `sidebar.normal_once`. `E` there starts the same hold inside the E pane group, so EH, EL and EJ run from the sidebar.
// `v` in the strip starts a tab range at the focused tab, and the range's keys go back to the extension, which runs them.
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
    const missing = ["may_act", "on_shut_down", "sidebar_row", "type_key", "token_of", "is_field", "deep_active", "focused_element", "keys_held_by"].find((name) => typeof core[name] !== "function");
    if (missing) {
      core.log_once(`the core has no ${missing}, so the sidebar keys stay off`);
      return;
    }

    // An older core lacks the calls of the one-shot prefix: the sidebar keys stay, and the prefix stays off.
    const once_missing = ["register_kind", "set_hello_flag", "on_hello", "hold_keys", "release_keys", "scope_tree", "normal_once_keys", "focus_keys", "send", "run_command", "ime_in_field"].find((name) => typeof core[name] !== "function");
    if (once_missing) core.log_once(`the core has no ${once_missing}, so <A-o> stays off in the sidebar`);
    const range_missing = ["tab_range_row", "tab_range_end", "send"].find((name) => typeof core[name] !== "function");
    if (range_missing) core.log_once(`the core has no ${range_missing}, so v starts no tab range in the strip`);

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
    ]);
    const LEAVE = "sidebar.leave";
    const VISUAL = "sidebar.visual";
    const ESCAPE = "<Escape>";
    const { is_field, deep_active } = core;
    const has_function = (object, name) => typeof object?.[name] === "function";

    // ---- Where the key is.

    const sidebar_document = (win) => win.SidebarController?.browser?.contentDocument ?? null;
    const panel_of = (doc) => PANELS.get(String(doc?.documentURI ?? "").replace(/[?#].*$/, ""));
    const vertical_strip = (win) => win.gBrowser?.tabContainer?.verticalMode === true;

    // The place of `element`: a scoped panel, the vertical strip, or undefined anywhere else (the page, the toolbars, an add-on's sidebar).
    // `field` says whether the focus is in a text field there, a field inside a shadow root included.
    function place_of(win, element) {
      const doc = element?.ownerDocument;
      if (!doc) return undefined;
      if (doc === sidebar_document(win)) {
        const panel = panel_of(doc);
        if (!panel) return undefined;
        return { kind: "panel", panel, doc, field: is_field(element) || is_field(deep_active(doc)) };
      }
      if (doc === win.document && vertical_strip(win) && element.closest?.("#tabbrowser-tabs")) return { kind: "strip", field: false };
      return undefined;
    }

    // The popup walk owns the keys while a menu that takes keys or a walking panel is open.
    // As the walk reads it, only `ignorekeys="true"` leaves a menu's keys to its field: Firefox's select popup sets "false" and "shortcuts" and still takes keys.
    function popup_owns_keys(win) {
      for (const popup of win.document.querySelectorAll("menupopup, panel")) {
        if (popup.state !== "open" && popup.state !== "showing") continue;
        if (popup.localName === "menupopup" && popup.getAttribute("ignorekeys") !== "true") return true;
        if (popup.localName === "panel" && (popup.id === "downloadsPanel" || popup.querySelector("panelmultiview"))) return true;
      }
      return false;
    }

    // ---- What a key does. Pure: the place, the key, the key held from before and the table give the choice.

    // Which commands work where. d closes only an open tab, never a bookmark or a history entry. The strip has no search box, so / opens the all tabs panel. A tab range lives in the strip only.
    const runs_in = (id, place) => {
      if (!Object.hasOwn(ACTIONS, id)) return false;
      if (id === "sidebar.close_item") return place.kind === "strip" || place.panel === "opentabs";
      if (id === VISUAL) return place.kind === "strip";
      return true;
    };

    // { take, id?, keys?, pending? }: take the key, run `id` if set, bound to `keys`, and hold `pending` as the first key of a two-key row.
    // A held key and Escape end the sequence. A held key and any other key try the pair, then the second key alone.
    function decide(place, token, pending, row_of) {
      if (pending !== undefined && token === ESCAPE) return { take: true };
      const pair = pending === undefined ? undefined : row_of([pending, token]);
      const row = pair?.id ? pair : row_of([token]);
      if (!row) return { take: false };
      if (row.prefix) return place.field ? { take: false } : { take: true, pending: token };
      if (place.field && row.id !== LEAVE) return { take: false };
      return runs_in(row.id, place) ? { take: true, id: row.id, keys: pair?.id ? [pending, token] : [token] } : { take: false };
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

    function strip_items(win) {
      const strip = win.gBrowser.tabContainer;
      const items = strip.ariaFocusableItems;
      if (!Array.isArray(items) || !("ariaFocusedItem" in strip) || items.length === 0) return undefined;
      const current = strip.ariaFocusedItem ?? win.gBrowser.selectedTab;
      return { strip, items, index: Math.max(0, items.indexOf(current)), current };
    }

    const strip_focus = (pick) => (win) => {
      const where = strip_items(win);
      if (!where) return false;
      where.strip.ariaFocusedItem = where.items[Math.min(where.items.length - 1, Math.max(0, pick(where)))];
      return true;
    };

    const is_tab = (item) => item?.localName === "tab";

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

    function strip_close(win) {
      const where = strip_items(win);
      if (!where || !is_tab(where.current) || !has_function(win.gBrowser, "removeTab")) return false;
      win.gBrowser.removeTab(where.current);
      return true;
    }

    function strip_filter(win) {
      if (!has_function(win.gTabsPanel, "showAllTabsPanel")) return false;
      win.gTabsPanel.showAllTabsPanel(null, "desertfox");
      return true;
    }

    function panel_filter(win, place) {
      const box = search_box_of(place.doc);
      if (!has_function(box, "focus")) return false;
      box.focus();
      return true;
    }

    // An open tabs row holds its tab as `tabElement`.
    function panel_close(win, place) {
      let row = deep_active(place.doc);
      while (row && !row.tabElement) row = composed_parent(row);
      const tab = row?.tabElement;
      if (!tab || !has_function(win.gBrowser, "removeTabs")) return false;
      win.gBrowser.removeTabs([tab]);
      return true;
    }

    // Escape in the search box goes to the list. Anywhere else it goes back to the page region that had the focus before the sidebar.
    // An empty list, or a row that cannot take the focus, leaves the focus in the box, and Firefox does nothing with Escape there. Then it goes to the page too.
    function leave(win, place) {
      if (place.field) {
        const list = list_of(place.doc);
        if (has_function(list, "focus")) {
          list.focus();
          if (!is_field(deep_active(place.doc))) return true;
        }
      }
      return leave_to_page(win);
    }

    const ACTIONS = {
      "sidebar.down": { panel: typed("ArrowDown"), strip: strip_focus(({ index }) => index + 1) },
      "sidebar.up": { panel: typed("ArrowUp"), strip: strip_focus(({ index }) => index - 1) },
      "sidebar.first": { panel: typed("Home"), strip: strip_focus(() => 0) },
      "sidebar.last": { panel: typed("End"), strip: strip_focus(({ items }) => items.length - 1) },
      "sidebar.open": { panel: typed("Enter"), strip: strip_open },
      "sidebar.expand": { panel: typed("ArrowRight"), strip: strip_fold(false) },
      "sidebar.collapse": { panel: typed("ArrowLeft"), strip: strip_fold(true) },
      "sidebar.close_item": { panel: panel_close, strip: strip_close },
      "sidebar.filter": { panel: panel_filter, strip: strip_filter },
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

    // ---- The hint start. Chrome hints lend it (`page_hints().start`), and the sidebar matches the `hint.browser` binding itself: the `g` of `gg` is taken here, so chrome hints never hear a binding that starts with it.

    // { held, done? } for `token` after the `held` keys of a binding: the keys held on, and the whole binding once typed. A key that goes on no binding is tried alone.
    function hint_step(bindings, held, token) {
      const step = (keys) => {
        const going = bindings.filter((binding) => keys.length <= binding.length && keys.every((key, index) => binding[index] === key));
        if (going.some((binding) => binding.length === keys.length)) return { held: [], done: keys };
        return going.length > 0 ? { held: keys } : undefined;
      };
      return step([...held, token]) ?? (held.length > 0 ? step([token]) : undefined) ?? { held: [] };
    }

    // The lent start takes the sidebar's browser as the name of the sidebar region. It labels the panel's rows, or the window's controls from the strip, and never starts from a search box.
    function start_hints(win, event, keys) {
      const lent = typeof core.page_hints === "function" ? core.page_hints() : undefined;
      const browser = win.SidebarController?.browser;
      return has_function(lent, "start") && !!browser && lent.start({ window: win, browser, event, keys: keys.join(" "), count: 0 }) === true;
    }

    // ---- The one-shot normal prefix. The tree is the extension's, read here as data: a child counts only as an own key, a leaf only as "forward" or a native command, which the core checks again.

    const ONCE_OWNER = "sidebar_once";
    // The chord that ends a hold armed by `sidebar.normal_once` from an extension whose state names no chord.
    const ONCE_KEY = "<A-o>";
    // The key of the pane group in the extension's default keymap. A remap of it leaves the group to `<A-o>`.
    const PANE_GROUP = "E";
    // The hold eats every key of the window, so it must end on its own: this long after the prefix and after each key of the sequence.
    const ONCE_IDLE_MS = 3000;
    // Firefox fires the shortcut for the chord's own keydown, so a `sidebar.normal_once` this soon after a chord typed here only confirms it. Else a second chord that ended the hold would start it again.
    const ONCE_CONFIRM_MS = 1000;
    // MAX_SEQUENCE_KEYS and MAX_TREE_BYTES of the protocol, and the count digits of the extension's matcher, which keep a count within MAX_COUNT.
    const MAX_ONCE_KEYS = 8;
    const MAX_TREE_BYTES = 32 * 1024;
    const MAX_COUNT_DIGITS = 6;
    // A count repeats a native command at most this often, as on a locked page.
    const MAX_NATIVE_REPEAT = 100;
    const TREE_TOKEN = /^[^\s\p{Cc}\p{Cf}]{1,24}$/u;
    const is_record = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
    const child_of = (node, token) => (is_record(node?.children) && Object.hasOwn(node.children, token) ? node.children[token] : undefined);
    const is_native = (leaf) => is_record(leaf) && "native" in leaf;

    // validate_scope_tree in src/shared/browser_module_protocol.ts, except that a native leaf's command and args are left to the core, which checks them against the command's own spec before it runs one. test/browser_module/sidebar.test.ts keeps the two in step.
    function tree_fits(tree) {
      let size;
      try {
        size = new TextEncoder().encode(JSON.stringify(tree)).length;
      } catch (_) {
        return false;
      }
      const is_path = (path) => typeof path === "string" && path.split(" ").length <= MAX_ONCE_KEYS && path.split(" ").every((key) => TREE_TOKEN.test(key));
      const paths_fit = (paths) => paths === undefined || (Array.isArray(paths) && paths.every(is_path));
      const native_fits = ({ native, args, count_rule }) => typeof native === "string" && is_record(args) && (count_rule === undefined || count_rule === "repeat" || (is_record(count_rule) && typeof count_rule.param === "string" && Object.hasOwn(args, count_rule.param)));
      const node_fits = (node, depth) =>
        is_record(node) && is_record(node.children) && depth < MAX_ONCE_KEYS && Object.entries(node.children).every(([token, child]) => (token === "" || TREE_TOKEN.test(token)) && (child === "forward" || (is_native(child) ? native_fits(child) : node_fits(child, depth + 1))));
      return size !== undefined && size <= MAX_TREE_BYTES && node_fits(tree, 0) && paths_fit(tree.line_keys) && paths_fit(tree.hint_keys);
    }
    const tree_checks = new WeakMap();
    const checked_tree = (tree) => {
      if (!is_record(tree)) return undefined;
      if (!tree_checks.has(tree)) tree_checks.set(tree, tree_fits(tree));
      return tree_checks.get(tree) ? tree : undefined;
    };

    // Per window: the walk of the one sequence, the element that had the focus and the chords that end it. `waiting` marks the hold after a key that opens the command line.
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
    // The panel document, or "strip", or null outside the sidebar.
    const place_key = (win, element) => {
      const place = place_of(win, element);
      return place ? (place.doc ?? place.kind) : null;
    };

    // A digit starts a count only before the first key, and 0 only after another digit, unless the tree binds it, as in the extension's matcher.
    // { pending } for a key that goes on, else { leaf, keys, count } or {} for a key that binds nothing.
    function once_step(once, token) {
      if (once.keys.length === 0 && /^[0-9]$/.test(token) && once.digits.length < MAX_COUNT_DIGITS && (once.digits !== "" || (token !== "0" && child_of(once.tree, token) === undefined))) {
        once.digits += token;
        return { pending: true };
      }
      const next = child_of(once.node, token);
      once.keys.push(token);
      if (is_record(next) && "children" in next && once.keys.length < MAX_ONCE_KEYS) {
        once.node = next;
        return { pending: true };
      }
      if (next === "forward" || is_native(next)) return { leaf: next, keys: once.keys, count: once.digits === "" ? undefined : Number(once.digits) };
      return {};
    }

    // Each timer knows its turn, so an older one that a later key replaced ends nothing.
    const once_timer = (win, once) => {
      win.clearTimeout?.(once.timer);
      const turn = (once.turn = (once.turn ?? 0) + 1);
      once.timer = win.setTimeout(() => onces.get(win) === once && once.turn === turn && end_once(win), ONCE_IDLE_MS);
    };

    function end_once(win) {
      const once = onces.get(win);
      if (!once) return;
      onces.delete(win);
      win.clearTimeout?.(once.timer);
      core.release_keys(win, ONCE_OWNER);
    }

    // `group` is the token of a prefix the walk starts inside, with its key already typed: the E pane group, which the sidebar holds itself.
    function start_once(win, group) {
      const element = core.focused_element(win);
      if (!place_of(win, element)) return { ok: false, error: "The focus is not in the sidebar" };
      const tree = checked_tree(core.scope_tree(win));
      if (!tree) return { ok: false, error: "DesertFox sent no keys for here" };
      const start_node = group === undefined ? tree : child_of(tree, group);
      if (!is_record(start_node) || !("children" in start_node)) return { ok: false, error: "DesertFox has no such keys here" };
      if (popup_owns_keys(win) || !core.hold_keys(win, ONCE_OWNER)) return { ok: false, error: "Another feature holds the keys" };
      const chords = chords_in(win);
      const once = { tree, node: start_node, keys: group === undefined ? [] : [group], digits: "", element, chords: chords.length > 0 ? chords : [ONCE_KEY], waiting: false };
      onces.set(win, once);
      once_timer(win, once);
      return { ok: true };
    }

    // The extension's ask after the shortcut fired, for an older module path or a chord the keydown did not reach.
    function arm_once() {
      const win = Services.focus?.activeWindow;
      if (!win || win.closed || !attached.has(win) || !core.may_act(win)) return { ok: false, error: "No Firefox window has the focus" };
      if (Date.now() - (chord_at.get(win) ?? Number.NEGATIVE_INFINITY) < ONCE_CONFIRM_MS) return { ok: true };
      return start_once(win);
    }

    // The chord itself, with the focus in a sidebar place: the hold starts before a key typed fast behind it. The key stops here, so the shortcut does not fire too.
    function chord_key(win, token, event) {
      // A held chord's auto-repeat would flip the hold on each keydown.
      if (event.repeat || !chords_in(win).includes(token) || !start_once(win).ok) return false;
      chord_at.set(win, Date.now());
      owe_alt_up(win, event);
      event.preventDefault();
      event.stopPropagation();
      return true;
    }

    // The E pane group in a sidebar place, with no field and no row of the sidebar table on E: the sequence starts inside the group, so EH, EL and EJ reach the extension as `E <key>` and run from the tree. The same hold as `<A-o>`, so it ends the same way.
    function pane_group_key(win, place, token, event) {
      if (token !== PANE_GROUP || once_missing || place.field || event.repeat || event.ctrlKey || event.altKey || event.metaKey || core.sidebar_row(win, [token])) return false;
      if (!start_once(win, PANE_GROUP).ok) return false;
      event.preventDefault();
      event.stopPropagation();
      return true;
    }

    // Every key goes nowhere but the sequence. A key that binds nothing ends it, as in a page, so it never types into a search box.
    function once_key(win, once, event) {
      // A guard the arm passed can fail later: the module or the toolbar switch went off, DesertFox went away, a menu opened. The key then goes on.
      if (!core.may_act(win) || core.keys_held_by(win) !== ONCE_OWNER || popup_owns_keys(win)) return end_once(win);
      const token = core.token_of(event);
      if (!token) return;
      event.preventDefault();
      event.stopPropagation();
      owe_alt_up(win, event);
      // The auto-repeat of the chord that armed the hold ends nothing.
      if (once.chords.includes(token) && event.repeat) return;
      if (once.chords.includes(token)) chord_at.set(win, Date.now());
      if (token === ESCAPE || once.chords.includes(token)) return end_once(win);
      // The command line opens: a key typed meanwhile runs nothing.
      if (once.waiting) return;
      const step = once_step(once, token);
      if (step.pending) return once_timer(win, once);
      if (step.leaf) return run_once(win, once, step, event.repeat === true);
      end_once(win);
      // A key the tree lacks, a hint key or one that needs page code among them, goes out as a `run`, so the extension says why it does not run here.
      const refused = core.send("run", { keys: once.keys.join(" "), count: 0 });
      if (!refused.ok) core.log_once(`a key was not sent to DesertFox: ${refused.problem}`);
    }

    function run_once(win, once, { leaf, keys, count }, repeat) {
      const path = keys.join(" ");
      if (leaf === "forward") {
        // After a key that opens the line, the hold goes on until the extension answers or the focus leaves, so a key typed fast never runs in the sidebar.
        const opens_line = Array.isArray(once.tree.line_keys) && once.tree.line_keys.includes(path);
        const moves_focus = opens_line || core.focus_keys(win).includes(path);
        if (opens_line) once.waiting = true;
        else end_once(win);
        const sent = core.send("run", { keys: path, count: count ?? 0 }, () => {
          if (onces.get(win) === once) end_once(win);
          if (!moves_focus) win.setTimeout(() => focus_back(win, once.element), 0);
        });
        if (!sent.ok) {
          core.log_once(`a key was not sent to DesertFox: ${sent.problem}`);
          if (onces.get(win) === once) end_once(win);
        }
        return;
      }
      end_once(win);
      const { native, args, count_rule } = leaf;
      const counted = count !== undefined && is_record(count_rule) ? { ...args, [count_rule.param]: count } : args;
      const times = count !== undefined && count_rule === "repeat" ? Math.min(count, MAX_NATIVE_REPEAT) : 1;
      const context = { window: win, browser: win.gBrowser.selectedBrowser, tab: win.gBrowser.selectedTab, repeat };
      for (let time = 0; time < times && core.run_command(native, counted, context); time++);
      win.setTimeout(() => focus_back(win, once.element), 0);
    }

    // After the command the focus goes back to the sidebar element that had it, unless the command put it in a text field or the user left the window.
    function focus_back(win, element) {
      if (!element?.isConnected || win.closed || Services.focus?.activeWindow !== win || !core.may_act(win)) return;
      const now = core.focused_element(win);
      if (now === element || core.is_field(now) || core.ime_in_field(win) || !has_function(element, "focus")) return;
      element.focus();
    }

    // ---- The tab range in the strip. Firefox keeps the active tab in every multiselection, so `v` first makes the focused tab the active one, and the range's anchor is that tab.
    // The extension runs every key of the range with its own range commands. The module takes only the keys of the state's range table, and only with the focus in the strip, so it holds no key of the window.

    // Per window while a range runs: { pending }, the first key of a two-key row.
    const ranges = new Map();

    const RANGE_START = "tab_range.start";
    const RANGE_KEY = "tab_range.key";

    // The reply's `value` says when the extension's range is over: after an action, or for a key that came once it was. A refused start leaves no range either. A refused action keeps it.
    const RANGE_OFF = "off";

    function send_range_key(win, range, request, keys) {
      const sent = core.send(request, { keys: keys.join(" ") }, (reply) => {
        if (range === undefined || ranges.get(win) !== range) return;
        if (reply.value === RANGE_OFF || (!reply.ok && request === RANGE_START)) ranges.delete(win);
      });
      if (sent.ok) return;
      core.log_once(`a tab range key was not sent to DesertFox: ${sent.problem}`);
      if (range !== undefined && ranges.get(win) === range) ranges.delete(win);
    }

    function start_range(win, keys) {
      const where = strip_items(win);
      if (range_missing || !where || !is_tab(where.current) || !core.tab_range_end(win)) return false;
      // Firefox moves the focus to the new tab only from the old one. From the strip's container it blurs it, and the focus would leave the strip.
      if (has_function(where.current, "focus")) where.current.focus();
      win.gBrowser.selectedTab = where.current;
      const range = { pending: undefined };
      ranges.set(win, range);
      send_range_key(win, range, RANGE_START, keys);
      return true;
    }

    // `tell` sends the extension the range table's end, for an end the extension did not see: a key off the table, a focus move.
    function end_range(win, tell) {
      if (!ranges.delete(win)) return;
      const keys = tell && !range_missing ? core.tab_range_end(win) : undefined;
      if (keys) send_range_key(win, undefined, RANGE_KEY, keys);
    }

    // True when the range took the key. A key off the table ends the range and goes on as a sidebar key.
    function range_key(win, range, place, token) {
      if (place.kind !== "strip") {
        end_range(win, true);
        return false;
      }
      const pending = range.pending;
      range.pending = undefined;
      const pair = pending === undefined ? undefined : core.tab_range_row(win, [pending, token]);
      const keys = pair?.kind ? [pending, token] : [token];
      const row = pair?.kind ? pair : core.tab_range_row(win, keys);
      if (row?.prefix) {
        range.pending = token;
        return true;
      }
      if (!row?.kind) {
        end_range(win, true);
        return false;
      }
      if (row.kind === "end") ranges.delete(win);
      send_range_key(win, row.kind === "end" ? undefined : range, RANGE_KEY, keys);
      return true;
    }

    // ---- Windows.

    const attached = new Map();
    const loading = new Map();
    let stopped = false;

    function on_key(win, record, event) {
      if (typing || !event.isTrusted || event.defaultPrevented || event.isComposing) return;
      const once = onces.get(win);
      if (once) return once_key(win, once, event);
      const place = place_of(win, event.originalTarget ?? event.target);
      if (!place) {
        record.pending = undefined;
        record.hint_held = [];
        return;
      }
      // Another feature holds the window's keys (a hint session on the chrome): the sidebar claims nothing until it lets go.
      if (core.keys_held_by(win) !== undefined || popup_owns_keys(win) || !core.may_act(win)) return;
      const token = core.token_of(event);
      if (!token) return;
      // A held one-shot hands its keys to normal mode, so a `d` after it must not act on the range.
      if (chord_key(win, token, event)) {
        end_range(win, true);
        return;
      }
      const range = ranges.get(win);
      if (range && range_key(win, range, place, token)) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (record.pending === undefined && pane_group_key(win, place, token, event)) return;
      const choice = decide(place, token, record.pending, (keys) => core.sidebar_row(win, keys));
      record.pending = choice.pending;
      const hint = place.field ? { held: [] } : hint_step(core.chrome_hint_keys(win), record.hint_held, token);
      // A key the sidebar did not take is chrome hints' own to hold, so only a key taken here counts toward the binding.
      record.hint_held = choice.take ? hint.held : [];
      if (hint.done && start_hints(win, event, hint.done)) {
        record.pending = undefined;
        record.hint_held = [];
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (!choice.take) return;
      // The action runs first, so one that refuses or throws leaves the key to Firefox.
      if (choice.id && ACTIONS[choice.id][place.kind](win, place, choice.keys) === false) return;
      event.preventDefault();
      event.stopPropagation();
    }

    function attach(win) {
      if (stopped || attached.has(win) || win.document?.documentElement?.getAttribute("windowtype") !== BROWSER) return;
      const record = { pending: undefined, hint_held: [] };
      const guarded = (handler) => (event) => {
        try {
          handler(event);
        } catch (error) {
          // A Firefox internal that changed lands here: the key goes on as if the feature were not there.
          core.log_once(`a key was left alone after an error in the sidebar keys: ${error}`);
        }
      };
      const keydown = guarded((event) => on_key(win, record, event));
      const keyup = guarded((event) => chord_key_up(win, event));
      const focus = guarded((event) => {
        record.pending = undefined;
        record.hint_held = [];
        // The focus left the place the prefix was typed in: the sequence ends there.
        const once = onces.get(win);
        const here = once && place_key(win, core.focused_element(win));
        if (once && (here === null || here !== place_key(win, once.element))) end_once(win);
        if (ranges.has(win) && place_key(win, core.focused_element(win)) !== "strip") end_range(win, true);
        const region = page_region_of(win, event.originalTarget ?? event.target);
        if (region) last_page_focus.set(win, new WeakRef(region));
      });
      const blur = () => {
        record.pending = undefined;
        record.hint_held = [];
        alt_up_owed.delete(win);
        end_once(win);
      };
      const unload = () => detach(win);
      // A tab switch the range did not make leaves Firefox's own selection, and the range's moves would do nothing.
      const tab_select = () => ranges.delete(win);
      const strip = win.gBrowser?.tabContainer;
      const root = win.windowRoot;
      root.addEventListener("keydown", keydown, true);
      root.addEventListener("keyup", keyup, true);
      win.addEventListener("focus", focus, true);
      win.addEventListener("blur", blur);
      win.addEventListener("unload", unload, { once: true });
      if (has_function(strip, "addEventListener")) strip.addEventListener("TabSelect", tab_select);
      attached.set(win, () => {
        root.removeEventListener("keydown", keydown, true);
        root.removeEventListener("keyup", keyup, true);
        win.removeEventListener("focus", focus, true);
        win.removeEventListener("blur", blur);
        win.removeEventListener("unload", unload);
        if (has_function(strip, "removeEventListener")) strip.removeEventListener("TabSelect", tab_select);
      });
    }

    function detach(win) {
      end_once(win);
      ranges.delete(win);
      attached.get(win)?.();
      attached.delete(win);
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
      if (!once_missing) {
        core.register_kind("sidebar.normal_once", arm_once);
        // A new DesertFox knows nothing of a sequence typed for the one before.
        core.on_hello(() => [...onces.keys()].forEach(end_once));
      }
      // A new DesertFox knows no range of the one before.
      if (!range_missing && typeof core.on_hello === "function") core.on_hello(() => ranges.clear());
      Services.ww.registerNotification(window_watcher);
      for (const win of Services.wm.getEnumerator(BROWSER)) attach_when_loaded(win);
    } catch (error) {
      stop_all();
      throw error;
    }
  }
})(this);
