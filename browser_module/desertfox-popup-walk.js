// DesertFox browser module, the popup walk feature: in an open menu or panel, the Library, Page Info and Picture-in-Picture, the keys of the keymap's popup mode move as the arrow keys, Home and End do (by default j, k, h, l, G and gg), activate, close and show the which-key list. See docs/design/browser_module.md.
// In the address bar's and the search bar's results, the down, up and last keys move there, once Tab or an arrow key moved into them. In the same state the `hint.browser` bindings and the page hint keys start chrome hints over the results.
// Firefox does all the moving. The feature takes the key and types the matching arrow key, Home, End or Enter into the same window once the key's event is over, so each menu, panel, tree and list handles it as its own key.
// It also closes the Library on Escape when the focus is in one of its trees and the search box is empty, since Firefox binds no Escape there.
// In a window it asks the core to load it into the core sandbox, where it starts once per process and attaches to every chrome window of these types, open or opened later.

(function desertfox_browser_module_popup_walk(scope) {
  "use strict";
  const core = Services.desertfox_browser_module;
  if (typeof core !== "object" || core === null) return;
  if (typeof scope.gBrowser === "object" && scope.gBrowser !== null) {
    try {
      core.adopt(Components.stack.filename.split(" -> ").pop());
    } catch (error) {
      Components.utils.reportError(`DesertFox browser module: the popup walk feature failed to load: ${error}`);
    }
    return;
  }
  // A failed start must not reach the core's `adopt`, which would turn the whole module off. The walk stays off instead, with nothing left registered.
  try {
    start(core);
  } catch (error) {
    core.log_once(`the popup walk is off for this session: ${error}`);
  }

  function start(core) {
    const missing = ["may_act", "on_shut_down", "type_key", "token_of", "chrome_hint_keys", "is_field", "focused_element", "ime_in_field", "keys_held_by", "walking_panel"].find((name) => typeof core[name] !== "function");
    if (missing) throw new Error(`the core has no ${missing}`);
    // The keys come from the state's rows of the keymap mode `popup` (`keymap_mode_rows`), matched by the matcher the commands feature lends (`keymap_modes`). A row names only an op, and this table is the one place that says what each op types, so pushed data never names a key to type.
    const TYPED_BY_OP = { down: "ArrowDown", up: "ArrowUp", left: "ArrowLeft", right: "ArrowRight", first: "Home", last: "End", activate: "Enter" };
    // With no rows or no lent matcher the walk keeps these fixed rows, the mode's default keys less Enter and `?`.
    const FIXED_ROWS = [["j", "down"], ["k", "up"], ["h", "left"], ["l", "right"], ["G", "last"], ["g g", "first"], ["<Escape>", "close"]].map(([keys, op]) => ({ keys: keys.split(" "), op }));
    // Firefox's own Enter and Escape already activate and close, and Escape closes one submenu level at a time. So a row that binds them to those ops leaves the key to Firefox.
    const NATIVE_OPS = { "<Enter>": "activate", "<Escape>": "close" };
    // The keys the walk types come back to it as trusted keys, so a row on one of them would type it again for ever. They stay Firefox's. Enter is typed only for a remapped activate, so a row on Enter cannot loop.
    const TYPED_TOKENS = new Set(Object.values(TYPED_BY_OP).filter((key) => key !== "Enter").map((key) => `<${key}>`));
    // The ops that walk the address bar's results. h and l stay the bar's, for its caret. A longer row never walks there: its first key is the field's letter, and `gB` starts chrome hints there.
    const RESULT_OPS = new Set(["down", "up", "last"]);
    // The popup mode's name for the which-key panel: the source of its half-typed keys and the name of its root list.
    const POPUP_KEYMAP = "keymap:popup";
    const BROWSER = "navigator:browser";
    const LIBRARY = "Places:Organizer";
    // In these windows every list, tree and radio group walks, so no open popup is needed.
    const PAGE_INFO = "Browser:page-info";
    const WALK_WINDOWS = new Set([LIBRARY, PAGE_INFO, "Toolkit:PictureInPicture"]);
    // No DevTools window: the DevTools feature types the arrow keys there, which a context menu open in it takes ahead of the tree.
    const ATTACHED_TYPES = new Set([BROWSER, ...WALK_WINDOWS]);
    const DIALOG_LISTS = new Set(["tree", "richlistbox", "listbox", "radiogroup", "radio"]);

    const attached = new Map();
    const records = new Map();
    const loading = new Map();
    let stopped = false;

    const window_type = (win) => win.document?.documentElement?.getAttribute("windowtype") ?? "";

    // A field of a page in another process is not in this one, so the window's input state stands in for it.
    const field_focused = (win) => core.is_field(core.focused_element(win)) || core.ime_in_field(win);
    const in_field = (win, target) => core.is_field(target) || field_focused(win);

    // ---- What is open. Each window keeps the popups it saw open, checked again against their state on each use.

    const is_open = (popup) => popup.state === "open" || popup.state === "showing";
    // The address bar's and the forms' suggestion lists are panels too, and they own their arrow keys already.
    const is_tracked = (popup) => (popup.localName === "menupopup" || popup.localName === "panel") && popup.getAttribute("type") !== "autocomplete-richlistbox";

    function open_popups(record) {
      for (const popup of record.popups) if (!is_open(popup)) record.popups.delete(popup);
      return [...record.popups];
    }

    // The core holds the rule for which panels walk, and the sidebar feature reads the same one.
    const walking_panel = core.walking_panel;

    // The More tools panel's button group moves on arrow keys only: it ignores Home and End. So G and gg focus its last and first button directly, as the group's own focus handling then tracks it.
    const MORE_TOOLS_ID = "sidebar-tools-overflow";
    function focus_more_tools_end(panel, typed) {
      const group = panel.querySelector("#tools-overflow-list");
      const items = [...(group?.children ?? [])].filter((item) => !item.hidden && !item.disabled && item.localName === "moz-button");
      const target = typed === "Home" ? items[0] : items.at(-1);
      if (!target) return;
      group.activeChild = target;
      target.focus();
    }

    // Another extension's popup is that extension's page: its keys are its own.
    const in_extension_popup = (node) => node?.localName === "browser" && node.isRemoteBrowser && !!node.closest?.("panel");

    // As chrome hints' `chrome_place` reads a panel: the focus can sit in a shadow root inside it, and a subview that slid in can leave nothing focused.
    function holds(root, node) {
      for (let at = node; at; at = at.parentNode ?? at.host) if (at === root) return true;
      return false;
    }

    // A list, tree or radio group with the focus in a dialog that Firefox shows inside the browser window (a settings sub-dialog).
    function dialog_list(win, focused) {
      if (!DIALOG_LISTS.has(focused?.localName)) return undefined;
      const doc = focused.ownerDocument;
      if (doc === win.document) return undefined;
      const frame = doc.defaultView?.browsingContext?.embedderElement;
      return frame?.classList?.contains("dialogFrame") ? focused : undefined;
    }

    // An open menu takes every key from the window, even with the focus in a field or another extension's popup: the field gets no letter meanwhile.
    // A menu that lets keys through to its field is the field's. Firefox reads only `ignorekeys="true"` and "shortcuts" as such, and "shortcuts" (the select popup on Windows) still takes the arrow keys, so only "true" counts.
    const takes_keys = (popup) => popup.localName === "menupopup" && popup.getAttribute("ignorekeys") !== "true";

    // The address bar or the search bar with the focus in it and its results open, else undefined.
    function focused_results(win) {
      const focused = core.focused_element(win);
      const bar = [win.gURLBar, win.document.getElementById("searchbar-new")].find((each) => each?.inputField != null && each.inputField === focused);
      return bar?.view?.isOpen === true ? bar : undefined;
    }
    // Firefox sets `userSelectionBehavior` when Tab or an arrow key moves the selection into the results, and sets it back to "none" on each edit of the text and each opening of the view.
    // So it tells a user who moved into the results from one typing: only the first walks on j and k.
    const MOVED_INTO_RESULTS = new Set(["tab", "arrow"]);
    const moved_into_results = (bar) => MOVED_INTO_RESULTS.has(bar.controller?.userSelectionBehavior);
    // Firefox keeps that state through a caret key (End, Home, Left, Right), Ctrl+A and a click, which hand the text back to the user. So the window also keeps `results_walk`: set by a key that moves the selection, kept by the walk's own j and k, cleared by any other key and any mousedown.
    const SELECTION_KEYS = new Set(["Tab", "ArrowDown", "ArrowUp", "PageDown", "PageUp"]);
    const MODIFIER_KEYS = new Set(["Shift", "Control", "Alt", "Meta", "AltGraph", "CapsLock"]);
    const moves_selection = (win, event) => SELECTION_KEYS.has(event.key) && !event.ctrlKey && !event.altKey && !event.metaKey && focused_results(win) !== undefined;

    // Moves the bar's selection as Firefox's own arrow key does there (`UrlbarChildController.handleKeyNavigation`): it marks an arrow selection, then selects by one.
    // Firefox's own selection call needs no typed key, so the core's field guard stays as it is. Returns false with the results closed.
    // End clears the selection and selects backwards from the end, as Firefox's own Up from no selection does: it skips a last row that arrow keys cannot select, such as a global actions row, which a forward jump would end past.
    function select_result(bar, op) {
      const view = bar.view;
      if (view?.isOpen !== true) return false;
      if (bar.controller) bar.controller.userSelectionBehavior = "arrow";
      if (op === "last") {
        view.clearSelection();
        view.selectBy(1, { reverse: true });
        return true;
      }
      view.selectBy(1, { reverse: op === "up" });
      return true;
    }

    // Whether chrome hints can start here, as they read it. The two files ship together, so no hints lent means no place.
    const hint_place = (win) => core.page_hints?.()?.in_place?.(win) === true;

    // Why the walk takes this key here, or undefined to leave the key alone. `still_holds` must still be true when the arrow key goes out.
    // `menu_owns_keys` marks the open menu that takes the window's keys, a focused field's too.
    // `select` walks the address bar's results through Firefox's own selection for `result_op`, in place of a typed arrow key. `results_walk` is the window's flag as it stood before this key.
    // `in_hint_place` marks a focus where chrome hints can start, as their `in_place` reads it: the Library, Page Info, a dialog frame or inside an open panel. `popup` is the menu or panel the key walks, which the `close` op hides, and `panel` the walking panel alone.
    function walk_reason(win, record, event, result_op, results_walk) {
      const popups = open_popups(record);
      const menu = popups.find(takes_keys);
      if (menu) return { still_holds: () => is_open(menu), menu_owns_keys: true, popup: menu };
      const bar = results_walk && result_op ? focused_results(win) : undefined;
      if (bar && moved_into_results(bar)) return { select: () => (record.results_walk = select_result(bar, result_op)) };
      const focused = core.focused_element(win);
      if (in_field(win, event.originalTarget) || in_extension_popup(event.target) || in_extension_popup(focused)) return undefined;
      const panel = popups.find(walking_panel);
      if (panel) return { panel, popup: panel, still_holds: () => is_open(panel) && !field_focused(win), in_hint_place: hint_place(win) };
      if (WALK_WINDOWS.has(record.type)) return { still_holds: () => !field_focused(win), in_hint_place: hint_place(win) };
      const list = dialog_list(win, focused);
      if (list) return { still_holds: () => core.focused_element(win) === list, in_hint_place: hint_place(win) };
      return undefined;
    }

    // The core types the arrow key once the letter's event is over. A window or popup that closed meanwhile gets none, so it never lands on whatever was under the popup.
    // The same checks and the same delay as the typed key, so a panel that closed meanwhile gets no focus either.
    function walk(win, arrow, reason) {
      const { still_holds, menu_owns_keys = false, panel } = reason;
      if (panel?.id !== MORE_TOOLS_ID || (arrow !== "Home" && arrow !== "End")) return core.type_key(win, arrow, () => !stopped && attached.has(win) && still_holds(), { menu_owns_keys });
      win.setTimeout(() => !stopped && attached.has(win) && !win.closed && still_holds() && focus_more_tools_end(panel, arrow), 0);
      return true;
    }

    const take = (event) => {
      event.preventDefault();
      event.stopPropagation();
    };

    // ---- The key table: the state's popup rows on the lent matcher, else the fixed rows on a matcher of the walk's own. Neither has a wait: a held first key waits for the next key, as on a page.
    const lent_matcher = () => {
      const matcher = core.keymap_modes?.();
      return typeof matcher?.feed === "function" && typeof matcher.reset === "function" ? matcher : undefined;
    };
    function table_of(win, record) {
      const matcher = lent_matcher();
      const rows = matcher && core.keymap_mode_rows?.(win, "popup");
      const reset = () => reset_keys(win, record);
      if (rows) return { rows, lent: true, feed: (event) => matcher.feed(win, "popup", event), reset };
      return { rows: FIXED_ROWS, lent: false, feed: (event) => feed_fixed(record, core.token_of(event)), reset };
    }
    // Both matchers, since the rows can come or go between two keys.
    function reset_keys(win, record) {
      record.fixed_held = undefined;
      lent_matcher()?.reset(win, "popup");
    }
    // As the lent matcher answers: { op } for a row the key ends, { pending: true } for a first key, else undefined. A key that ends no row after a held one starts again on its own.
    function feed_fixed(record, token) {
      const held = record.fixed_held;
      record.fixed_held = undefined;
      const row_of = (keys) => FIXED_ROWS.find((row) => row.keys.join(" ") === keys.join(" "));
      const row = (held !== undefined && row_of([held, token])) || row_of([token]);
      if (row) return { op: row.op };
      if (!FIXED_ROWS.some((each) => each.keys.length > 1 && each.keys[0] === token)) return undefined;
      record.fixed_held = token;
      return { pending: true };
    }
    // The op of a one-key row that walks the address bar's results, else undefined.
    function result_op(table, event) {
      const token = core.token_of(event);
      const op = table.rows.find((row) => row.keys.length === 1 && row.keys[0] === token)?.op;
      return RESULT_OPS.has(op) ? op : undefined;
    }

    // ---- The hint places: the Library, Page Info, a panel with the focus inside it and a list in a dialog. The walk owns the window's keys there (see `claim_places` in chrome hints), so it holds the `g` of `gg` and `gB` itself.
    // A first key of a binding or a longer row is taken and held. A key that ends a row runs its op. One that ends a `hint.browser` binding starts chrome hints through `start_place`. Any other key drops the held keys and goes on.
    const place_starts = () => {
      const lent = typeof core.page_hints === "function" ? core.page_hints() : undefined;
      return typeof lent?.match_binding === "function" && typeof lent.start_place === "function" && typeof lent.in_place === "function" ? lent : undefined;
    };
    function drop_place_held(win, record) {
      if (record.place_held) core.set_pending_keys?.(win, POPUP_KEYMAP, undefined);
      record.place_held = undefined;
    }
    function owns_place(win, record) {
      const focused = core.focused_element(win);
      return walk_reason(win, record, { originalTarget: focused, target: focused }, undefined, false)?.in_hint_place === true;
    }
    // Chrome hints take no key in a place the walk owns once it claims the places. The walk tries at each window and each key until the claim is made, so the order the two files load in does not matter.
    let claimed = false;
    function claim_places() {
      if (claimed) return;
      const lend = core.page_hints?.()?.claim_places;
      if (typeof lend !== "function") return;
      lend((win) => records.has(win) && core.may_act(win) && owns_place(win, records.get(win)));
      claimed = true;
    }
    // True when the key is taken.
    function place_prefix_key(win, record, event, table) {
      claim_places();
      const held_before = record.place_held ?? [];
      drop_place_held(win, record);
      const lent = place_starts();
      if (!lent || core.keys_held_by(win) !== undefined) return false;
      const sequences = table.rows.filter((row) => row.keys.length > 1);
      const step = lent.match_binding([...core.chrome_hint_keys(win), ...sequences.map((row) => row.keys)], held_before, event);
      if (!step.take || !owns_place(win, record)) return false;
      // Before the place sets its own pending keys: the lent matcher's reset clears every key of the popup source.
      table.reset();
      take(event);
      // Chrome hints listen on the window root too, and read this key as theirs when the walk heard it first.
      event.stopImmediatePropagation();
      if (!step.done) {
        record.place_held = step.held;
        // The popup prefix panel lists what can follow. With the fixed rows the extension sends no popup panels.
        if (table.lent) core.set_pending_keys?.(win, POPUP_KEYMAP, step.held);
        return true;
      }
      const keys = step.keys.join(" ");
      const row = sequences.find((each) => each.keys.join(" ") === keys);
      if (!row) {
        lent.start_place({ window: win, event, keys });
        return true;
      }
      const reason = walk_reason(win, record, event, undefined, false);
      if (reason) op_action(win, record, reason, row.op, false)?.act();
      return true;
    }

    // What the walk does with the key, run once it is sure to take it: true when it did, so the key stops. Undefined to leave the key alone.
    // The key reaches the matcher only in `act`, so a key another feature's hold takes (a hint label) holds no prefix and shows no panel.
    function action_for(win, record, event, results_walk, table) {
      const reason = TYPED_TOKENS.has(core.token_of(event)) ? undefined : walk_reason(win, record, event, result_op(table, event), results_walk);
      if (!reason) return void table.reset();
      if (reason.select) return { act: reason.select };
      return {
        act: () => {
          const step = table.feed(event);
          // The first key of a longer row goes on, except in an open menu, where it would start the menu's access key. A panel opened by a click already took the focus in `on_key`, before this runs, so a first key held here is not the page's.
          if (step?.pending) return reason.menu_owns_keys === true;
          const token = core.token_of(event);
          const action = step?.op && op_action(win, record, reason, step.op, Object.hasOwn(NATIVE_OPS, token) && NATIVE_OPS[token] === step.op);
          return action ? action.act() : false;
        },
      };
    }

    // What an op does under `reason`, or undefined to leave the key alone. `native` marks Firefox's own key for the op.
    function op_action(win, record, reason, op, native) {
      if (op === "close") {
        // The Library has no Escape of its own: there the op closes it from a tree with no search text.
        if (!reason.popup) return record.type === LIBRARY && library_closes_on_escape(win, record) ? { act: () => (win.setTimeout(() => win.close(), 0), true) } : undefined;
        return native ? undefined : { act: () => (reason.popup.hidePopup(), true) };
      }
      if (native) return undefined;
      // The which-key panel draws in a browser window only.
      if (op === "which_key") return record.type === BROWSER ? { act: () => (record.root_list = core.show_root_list?.(win, POPUP_KEYMAP) === true) } : undefined;
      return Object.hasOwn(TYPED_BY_OP, op) ? { act: () => walk(win, TYPED_BY_OP[op], reason) } : undefined;
    }

    // ---- Hint keys in the results. The walk owns them there as it owns j and k, so no listener order splits a binding, and chrome hints start through the starts they lend.
    // A binding's first keys wait for the rest. Any key off the binding, a pause or a click in the field types them back into the field at the caret, ahead of that key, so the user loses no letter.
    // A click anywhere else drops them: in the results the typed text would start a new query, and the row under the pointer could change before the release picks it.

    const HINT_KEY_WAIT_MS = 1000;
    const hint_starts = () => {
      const lent = typeof core.page_hints === "function" ? core.page_hints() : undefined;
      return ["match_binding", "start_urlbar", "start_urlbar_page", "sidebar_page_keys"].every((name) => typeof lent?.[name] === "function") ? lent : undefined;
    };

    // Types the held keys back into the field they were taken from, while it still has the focus. A key with no character of its own (a named key in a binding) is dropped.
    function give_back(win, record) {
      const { field, text } = record.hint_held ?? {};
      if (!field) return;
      win.clearTimeout(record.hint_held.timer);
      record.hint_held = undefined;
      if (text !== "" && core.focused_element(win) === field) field.editor?.insertText(text);
    }
    function drop_held(win, record) {
      if (record.hint_held) win.clearTimeout(record.hint_held.timer);
      record.hint_held = undefined;
    }
    const typed_text = (event) => ([...event.key].length === 1 ? event.key : "");

    // True when the key was a hint key of the results and is taken. `results_walk` is the window's flag before this key.
    function results_hint_key(win, record, event, results_walk, table) {
      const held = record.hint_held;
      const bar = focused_results(win);
      const in_state = bar !== undefined && moved_into_results(bar) && (results_walk || (held !== undefined && held.field === bar.inputField));
      const plain = !event.defaultPrevented && !event.isComposing && !event.ctrlKey && !event.altKey && !event.metaKey && result_op(table, event) === undefined;
      const lent = in_state && plain && core.keys_held_by(win) === undefined && core.may_act(win) ? hint_starts() : undefined;
      const browser_keys = lent ? core.chrome_hint_keys(win) : [];
      const held_tokens = held?.tokens ?? [];
      const step = lent ? lent.match_binding([...browser_keys, ...lent.sidebar_page_keys(win)], held_tokens, event) : { take: false };
      const goes_on = step.take && (step.done ? step.keys : step.held).length === held_tokens.length + 1;
      if (held && !goes_on) {
        give_back(win, record);
        return false;
      }
      if (!step.take) return false;
      event.preventDefault();
      // Chrome hints listen on the window root too: once their start holds the window, they would read this key as one typed for the labels.
      event.stopImmediatePropagation();
      const text = (held?.text ?? "") + typed_text(event);
      if (held) win.clearTimeout(held.timer);
      if (!step.done) {
        record.hint_held = { field: bar.inputField, tokens: step.held, text, timer: win.setTimeout(() => give_back(win, record), HINT_KEY_WAIT_MS) };
        return true;
      }
      record.hint_held = undefined;
      const keys = step.keys.join(" ");
      const args = { window: win, event, keys };
      const started = browser_keys.some((binding) => binding.join(" ") === keys) ? lent.start_urlbar(args) : lent.start_urlbar_page({ ...args, count: 0 });
      if (!started && text !== "") bar.inputField.editor?.insertText(text);
      return true;
    }

    function on_key(win, record, event) {
      record.waiting = undefined;
      if (!event.isTrusted || MODIFIER_KEYS.has(event.key)) return;
      // The root list closes on the next key, but a key the walk takes never reaches the list's own close.
      if (record.root_list) core.hide_root_list?.(win);
      record.root_list = false;
      const results_walk = record.results_walk;
      record.results_walk = moves_selection(win, event);
      const table = table_of(win, record);
      // A key the walk does not feed ends a held first key. Rows may bind chords, the fixed rows do not.
      if (results_hint_key(win, record, event, results_walk, table) || event.defaultPrevented || event.isComposing || !core.may_act(win)) return table.reset();
      if (!table.lent && (event.ctrlKey || event.altKey || event.metaKey)) return table.reset();
      focus_panel_from_page(win, record, event, table);
      if (place_prefix_key(win, record, event, table)) return;
      const action = action_for(win, record, event, results_walk, table);
      if (!action) return;
      // A key another feature holds the window for waits: the hold can end within this key.
      if (core.keys_held_by(win) !== undefined) record.waiting = { event, act: action.act };
      else if (action.act()) take(event);
    }

    // A key that waits gets here after the window root's listeners. A feature that takes the key stops it, so it never gets here, and a feature's hold on the window ends the wait.
    function on_key_after_root(win, record, event) {
      const waiting = record.waiting;
      record.waiting = undefined;
      if (waiting?.event !== event || event.defaultPrevented || core.keys_held_by(win) !== undefined) return;
      if (waiting.act()) take(event);
    }

    // Escape in the Library closes it from a tree with no search text. With a menu open, Escape closes the menu as usual.
    function library_closes_on_escape(win, record) {
      if (open_popups(record).length > 0) return false;
      if (core.focused_element(win)?.localName !== "tree") return false;
      const search = win.document.getElementById("searchFilter");
      return !search?.value;
    }

    // ---- Windows.

    // Firefox clears the window's focus when a panel hides with the focus inside it, and no later key reaches the page. The timer lets a menu that opens in the panel's place, or a click, set the focus first.
    function give_page_the_focus(win, record) {
      if (stopped || !attached.has(win) || win.closed || Services.focus?.activeWindow !== win || !core.may_act(win) || open_popups(record).length > 0) return;
      const now = core.focused_element(win);
      if (now && now !== win.document.documentElement && now !== win.document.body) return;
      win.gBrowser?.selectedBrowser?.focus();
    }

    // A panel opened by a click leaves the focus in the page, so the page would hear the g of gg and keep it waiting for a t. The first key of a longer row moves the focus into the panel, so the keys go through the places the walk owns and the page hears none.
    // Not on the show event and not on every key: Firefox focuses some panels itself once their views have slid in, and an earlier or wider move breaks chrome hints in them.
    // The focus stays where it is when a field or another add-on's popup has it. A panel with nothing to focus sends the focus on to the next element of the window, so it goes back to the page.
    function focus_panel_from_page(win, record, event, table) {
      const token = core.token_of(event);
      // Chrome hints or a pending grant that hold the window's keys own this key, and without the lent starts the place path never takes it.
      if (core.keys_held_by(win) !== undefined || !place_starts()) return;
      if (event.ctrlKey || event.altKey || event.metaKey || !table.rows.some((row) => row.keys.length > 1 && row.keys[0] === token)) return;
      const popups = open_popups(record);
      const panel = popups.some(takes_keys) ? undefined : popups.find(walking_panel);
      const focused = core.focused_element(win);
      if (!panel || focused?.localName !== "browser" || in_extension_popup(focused) || field_focused(win)) return;
      win.document.commandDispatcher.advanceFocusIntoSubtree(panel);
      if (holds(panel, core.focused_element(win))) record.panel_focused = panel;
      else win.gBrowser?.selectedBrowser?.focus();
    }

    // The walk ends with the panel still open: the focus goes back to the page, as it does when the panel hides.
    function return_panel_focus(win, record) {
      const panel = record.panel_focused;
      record.panel_focused = undefined;
      if (panel && is_open(panel) && holds(panel, core.focused_element(win))) win.gBrowser?.selectedBrowser?.focus();
    }

    function attach(win) {
      if (stopped || attached.has(win) || !ATTACHED_TYPES.has(window_type(win))) return;
      claim_places();
      const record = { type: window_type(win), popups: new Set(), waiting: undefined, results_walk: false, hint_held: undefined, fixed_held: undefined, place_held: undefined, root_list: false, panel_focused: undefined };
      records.set(win, record);
      for (const popup of win.document.querySelectorAll("menupopup, panel")) if (is_tracked(popup) && is_open(popup)) record.popups.add(popup);
      const guarded = (handler) => (event) => {
        try {
          handler(event);
        } catch (error) {
          // A Firefox internal that changed lands here: the key goes on as if the walk were not there.
          core.log_once(`a key was left alone after an error in the popup walk: ${error}`);
        }
      };
      const keydown = guarded((event) => on_key(win, record, event));
      const keydown_after_root = guarded((event) => on_key_after_root(win, record, event));
      const shown = guarded((event) => {
        const popup = event.originalTarget;
        if (is_tracked(popup)) record.popups.add(popup);
      });
      const hidden = guarded((event) => {
        const popup = event.originalTarget;
        const was_listed = record.popups.delete(popup);
        if (record.panel_focused === popup) record.panel_focused = undefined;
        // A key that came while the panel was hiding already dropped it from the set, so the recovery does not depend on the set.
        if (is_tracked(popup) && walking_panel(popup)) win.setTimeout(() => give_page_the_focus(win, record), 0);
        if (!was_listed) return;
        reset_keys(win, record);
        drop_place_held(win, record);
      });
      const mousedown = guarded((event) => {
        record.results_walk = false;
        reset_keys(win, record);
        drop_place_held(win, record);
        const field = record.hint_held?.field;
        if (field && (event.target === field || holds(field, event.originalTarget))) give_back(win, record);
        else drop_held(win, record);
      });
      const unload = () => detach(win);
      // The window root hears a key before the window's own capture listeners, so the walk goes before the core, which could take the same letter as a scroll key.
      const root = win.windowRoot;
      root.addEventListener("keydown", keydown, true);
      win.addEventListener("keydown", keydown_after_root, true);
      win.addEventListener("popupshown", shown, true);
      win.addEventListener("popuphidden", hidden, true);
      win.addEventListener("mousedown", mousedown, true);
      win.addEventListener("unload", unload, { once: true });
      attached.set(win, () => {
        root.removeEventListener("keydown", keydown, true);
        win.removeEventListener("keydown", keydown_after_root, true);
        win.removeEventListener("popupshown", shown, true);
        win.removeEventListener("popuphidden", hidden, true);
        win.removeEventListener("mousedown", mousedown, true);
        win.removeEventListener("unload", unload);
        record.popups.clear();
        record.waiting = undefined;
        reset_keys(win, record);
        drop_place_held(win, record);
        drop_held(win, record);
        records.delete(win);
        // Last, so a throw from the focus call on a closing window skips none of the cleanup above.
        try {
          return_panel_focus(win, record);
        } catch (error) {
          core.log_once(`the focus was not returned to the page when the popup walk ended: ${error}`);
        }
      });
    }

    function detach(win) {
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
          core.log_once(`the popup walk skipped a window after an error: ${error}`);
        }
      };
      win.addEventListener("load", on_load, { once: true });
      loading.set(win, () => win.removeEventListener("load", on_load));
    }

    const window_watcher = {
      observe(subject, topic) {
        // A window that closes before it loads drops out here: its first about:blank unloads on the way to the real document, so an unload listener cannot tell.
        if (topic === "domwindowclosed") {
          loading.get(subject)?.();
          loading.delete(subject);
          return;
        }
        if (topic !== "domwindowopened") return;
        try {
          attach_when_loaded(subject);
        } catch (error) {
          core.log_once(`the popup walk skipped a window after an error: ${error}`);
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
      if (claimed) core.page_hints?.()?.claim_places?.(null);
      for (const win of [...attached.keys()]) detach(win);
      for (const undo_load of loading.values()) undo_load();
      loading.clear();
      claimed = false;
    }

    try {
      core.on_shut_down(stop_all);
      claim_places();
      Services.ww.registerNotification(window_watcher);
      for (const win of Services.wm.getEnumerator(null)) attach_when_loaded(win);
      core.set_hello_flag("popup-walk", true);
    } catch (error) {
      stop_all();
      throw error;
    }
  }
})(this);
