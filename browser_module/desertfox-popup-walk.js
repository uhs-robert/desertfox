// DesertFox browser module, the popup walk feature: in an open menu or panel, the Library, Page Info and Picture-in-Picture, j, k, h and l move as the arrow keys do, G goes to the last item and gg to the first. See docs/design/browser_module.md.
// In the address bar's and the search bar's results, j and k move down and up, G to the last row, once Tab or an arrow key moved into them. In the same state the `hint.browser` bindings and the page hint keys start chrome hints over the results.
// Firefox does all the moving. The feature takes the letter and types the matching arrow key into the same window once the letter's event is over, so each menu, panel, tree and list handles it as its own arrow key.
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
    const missing = ["may_act", "on_shut_down", "type_key", "token_of", "chrome_hint_keys", "is_field", "focused_element", "ime_in_field", "keys_held_by"].find((name) => typeof core[name] !== "function");
    if (missing) throw new Error(`the core has no ${missing}`);
    // The fixed translation, the one place that names the walk's letters. They are the walk's own, not key rows of the extension: a menu has no DesertFox mode or keymap. Moving them onto keymap rows later replaces these two tables only.
    // WALK_KEYS: one key, one typed key. WALK_SEQUENCES: two keys in a row, one typed key. The first key of a sequence is noted (see `note_sequence_start`), so the timing stays apart from this table.
    const WALK_KEYS = { j: "ArrowDown", k: "ArrowUp", h: "ArrowLeft", l: "ArrowRight", G: "End" };
    const WALK_SEQUENCES = { gg: "Home" };
    const SEQUENCE_STARTS = new Set(Object.keys(WALK_SEQUENCES).map((keys) => keys[0]));
    // The typed keys that walk the address bar's results. h and l stay the bar's, for its caret. A sequence never walks there: its first key is the field's letter, and `gB` starts chrome hints there.
    const RESULT_MOVES = new Set(["ArrowDown", "ArrowUp", "End"]);
    const RESULT_KEYS = Object.fromEntries(Object.entries(WALK_KEYS).filter(([, typed]) => RESULT_MOVES.has(typed)));
    // The sequences as token lists for the hint matcher, with what each types. Where chrome hints can start, the walk matches them with the `hint.browser` bindings, so `gg` and `gB` share the held `g`.
    const SEQUENCE_TOKENS = Object.keys(WALK_SEQUENCES).map((keys) => [...keys]);
    const TYPED_BY_TOKENS = Object.fromEntries(Object.entries(WALK_SEQUENCES).map(([keys, typed]) => [[...keys].join(" "), typed]));
    const BROWSER = "navigator:browser";
    const LIBRARY = "Places:Organizer";
    // In these windows every list, tree and radio group walks, so no open popup is needed.
    const PAGE_INFO = "Browser:page-info";
    const WALK_WINDOWS = new Set([LIBRARY, PAGE_INFO, "Toolkit:PictureInPicture"]);
    // The windows chrome hints label as a whole.
    const HINT_WINDOWS = new Set([LIBRARY, PAGE_INFO]);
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

    // A panel walks when it holds a multi-view (the app menu and its subviews, the extensions panel) or is the downloads list.
    // A permission prompt (`#notification-popup`) never does: with the focus in the page, an arrow key goes to the page.
    const walking_panel = (panel) => panel.localName === "panel" && panel.id !== "notification-popup" && (panel.id === "downloadsPanel" || !!panel.querySelector("panelmultiview"));

    // Another extension's popup is that extension's page: its keys are its own.
    const in_extension_popup = (node) => node?.localName === "browser" && node.isRemoteBrowser && !!node.closest?.("panel");

    // As chrome hints' `chrome_place` reads a panel: the focus can sit in a shadow root inside it, and a subview that slid in can leave nothing focused.
    function holds(root, node) {
      for (let at = node; at; at = at.parentNode ?? at.host) if (at === root) return true;
      return false;
    }
    const nothing_focused = (win, focused) => focused === win.document.documentElement || focused === win.document.body;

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
    function select_result(bar, arrow) {
      const view = bar.view;
      if (view?.isOpen !== true) return false;
      if (bar.controller) bar.controller.userSelectionBehavior = "arrow";
      if (arrow === "End") {
        view.clearSelection();
        view.selectBy(1, { reverse: true });
        return true;
      }
      view.selectBy(1, { reverse: arrow === "ArrowUp" });
      return true;
    }

    // Whether chrome hints can start here, as they read it, once they lend that. `own_reading` stands in with an older chrome hints.
    const hint_place = (win, own_reading) => {
      const lent = typeof core.page_hints === "function" ? core.page_hints() : undefined;
      return typeof lent?.in_place === "function" ? lent.in_place(win) === true : own_reading;
    };

    // Why the walk takes this key here, or undefined to leave the key alone. `still_holds` must still be true when the arrow key goes out.
    // `menu_owns_keys` marks the open menu that takes the window's keys, a focused field's too.
    // `select` walks the address bar's results through Firefox's own selection, in place of a typed arrow key. `results_walk` is the window's flag as it stood before this key.
    // `in_hint_place` marks a focus where chrome hints can start, as their `chrome_place` reads it: the Library, Page Info, a dialog frame or inside an open panel.
    function walk_reason(win, record, event, typed, results_walk) {
      const popups = open_popups(record);
      const menu = popups.find(takes_keys);
      if (menu) return { still_holds: () => is_open(menu), menu_owns_keys: true };
      const bar = results_walk && RESULT_MOVES.has(typed) ? focused_results(win) : undefined;
      if (bar && moved_into_results(bar)) return { select: () => (record.results_walk = select_result(bar, typed)) };
      const focused = core.focused_element(win);
      if (in_field(win, event.originalTarget) || in_extension_popup(event.target) || in_extension_popup(focused)) return undefined;
      const panel = popups.find(walking_panel);
      if (panel) return { still_holds: () => is_open(panel) && !field_focused(win), in_hint_place: hint_place(win, nothing_focused(win, focused) || holds(panel, focused)) };
      if (WALK_WINDOWS.has(record.type)) return { still_holds: () => !field_focused(win), in_hint_place: hint_place(win, HINT_WINDOWS.has(record.type)) };
      const list = dialog_list(win, focused);
      if (list) return { still_holds: () => core.focused_element(win) === list, in_hint_place: hint_place(win, true) };
      return undefined;
    }

    // The core types the arrow key once the letter's event is over. A window or popup that closed meanwhile gets none, so it never lands on whatever was under the popup.
    const walk = (win, arrow, { still_holds, menu_owns_keys = false }) => core.type_key(win, arrow, () => !stopped && attached.has(win) && still_holds(), { menu_owns_keys });

    const take = (event) => {
      event.preventDefault();
      event.stopPropagation();
    };

    // ---- Two-key sequences. The note holds the first key for a wait, apart from the table above.
    // It is set when the key arrives, not when the key acts: chrome hints can hold the first key of a binding such as gB and give the window back on the next key, and the walk must still have seen the first key.
    const SEQUENCE_WAIT_MS = 1000;
    function clear_sequence_start(win, record) {
      if (record.sequence_start) win.clearTimeout(record.sequence_start.timer);
      record.sequence_start = undefined;
    }
    function note_sequence_start(win, record, key) {
      clear_sequence_start(win, record);
      record.sequence_start = { key, timer: win.setTimeout(() => (record.sequence_start = undefined), SEQUENCE_WAIT_MS) };
    }
    // The key typed for this key press: a sequence this key ends, else the key's own entry. 
    function typed_key_of(pending, event) {
      const sequence = pending ? pending.key + event.key : undefined;
      if (sequence !== undefined && Object.hasOwn(WALK_SEQUENCES, sequence)) return WALK_SEQUENCES[sequence];
      return Object.hasOwn(WALK_KEYS, event.key) ? WALK_KEYS[event.key] : undefined;
    }

    // ---- The hint places: the Library, Page Info, a panel with the focus inside it and a list in a dialog. The walk owns the window's keys there (see `claim_places` in chrome hints), so it holds the `g` of `gg` and `gB` itself.
    // A first key of a binding is taken and held for the wait. A second key that ends `gg` types Home. One that ends a `hint.browser` binding starts chrome hints through `start_place`. Any other key drops the held keys and goes on.
    const place_starts = () => {
      const lent = typeof core.page_hints === "function" ? core.page_hints() : undefined;
      return typeof lent?.match_binding === "function" && typeof lent.start_place === "function" && typeof lent.in_place === "function" ? lent : undefined;
    };
    function drop_place_held(win, record) {
      if (record.place_held) win.clearTimeout(record.place_held.timer);
      record.place_held = undefined;
    }
    function owns_place(win, record) {
      const focused = core.focused_element(win);
      return walk_reason(win, record, { originalTarget: focused, target: focused }, "End", false)?.in_hint_place === true;
    }
    // True when the key is taken.
    function place_prefix_key(win, record, event) {
      const held_before = record.place_held?.tokens ?? [];
      drop_place_held(win, record);
      const lent = place_starts();
      if (!lent || core.keys_held_by(win) !== undefined) return false;
      const step = lent.match_binding([...core.chrome_hint_keys(win), ...SEQUENCE_TOKENS], held_before, event);
      if (!step.take || !owns_place(win, record)) return false;
      take(event);
      // Chrome hints listen on the window root too, and read this key as theirs when the walk heard it first.
      event.stopImmediatePropagation();
      if (!step.done) {
        record.place_held = { tokens: step.held, timer: win.setTimeout(() => (record.place_held = undefined), SEQUENCE_WAIT_MS) };
        return true;
      }
      const keys = step.keys.join(" ");
      if (Object.hasOwn(TYPED_BY_TOKENS, keys)) {
        const reason = walk_reason(win, record, event, "End", false);
        if (reason) walk(win, TYPED_BY_TOKENS[keys], reason);
      } else {
        lent.start_place({ window: win, event, keys });
      }
      return true;
    }

    // What the walk does with the key, run once it is sure to take it: true when it did, so the key stops. Undefined to leave the key alone.
    function action_for(win, record, event, results_walk, pending) {
      const arrow = typed_key_of(pending, event);
      if (arrow) {
        const reason = walk_reason(win, record, event, arrow, results_walk);
        return reason && { act: () => (reason.select ? reason.select() : walk(win, arrow, reason)), in_hint_place: reason.in_hint_place === true };
      }
      if (SEQUENCE_STARTS.has(event.key) && !event.shiftKey) {
        const reason = walk_reason(win, record, event, undefined, results_walk);
        if (!reason) return undefined;
        note_sequence_start(win, record, event.key);
        // The first key of a sequence goes on, except in an open menu, where it would start the menu's access key. With the focus in the page under a panel the page's content script may need it for its own gB, so it stays there and a gg leaves the page a pending g.
        return { act: () => reason.menu_owns_keys === true, in_hint_place: reason.in_hint_place === true };
      }
      if (event.key !== "Escape" || event.shiftKey || record.type !== LIBRARY) return undefined;
      if (in_field(win, event.originalTarget) || !library_closes_on_escape(win, record)) return undefined;
      return { act: () => (win.setTimeout(() => win.close(), 0), true), in_hint_place: true };
    }

    // Chrome hints match the first key of a `hint.browser` binding on the window root too, and in a window opened after startup they hear it after the walk.
    const may_start_hints = (win, event) => {
      const token = core.token_of(event);
      return core.chrome_hint_keys(win).some((keys) => keys[0] === token);
    };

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
    function results_hint_key(win, record, event, results_walk) {
      const held = record.hint_held;
      const bar = focused_results(win);
      const in_state = bar !== undefined && moved_into_results(bar) && (results_walk || (held !== undefined && held.field === bar.inputField));
      const plain = !event.defaultPrevented && !event.isComposing && !event.ctrlKey && !event.altKey && !event.metaKey && !Object.hasOwn(RESULT_KEYS, event.key);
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
      if (!event.isTrusted) return;
      // Any key but a modifier ends a noted sequence start. `pending` is what this key may finish.
      const pending = record.sequence_start;
      if (!MODIFIER_KEYS.has(event.key)) clear_sequence_start(win, record);
      const results_walk = record.results_walk;
      if (!MODIFIER_KEYS.has(event.key)) {
        record.results_walk = moves_selection(win, event);
        if (results_hint_key(win, record, event, results_walk)) return;
      }
      if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.altKey || event.metaKey) return;
      if (MODIFIER_KEYS.has(event.key) || !core.may_act(win)) return;
      if (place_prefix_key(win, record, event)) return;
      if (!Object.hasOwn(WALK_KEYS, event.key) && !SEQUENCE_STARTS.has(event.key) && event.key !== "Escape") return;
      const action = action_for(win, record, event, results_walk, pending);
      if (!action) return;
      // A hold can end within this key: chrome hints drop a binding's first keys on a key off the binding and leave that key alone.
      const waits = core.keys_held_by(win) !== undefined || (action.in_hint_place && may_start_hints(win, event));
      if (waits) record.waiting = { event, act: action.act };
      else if (action.act()) take(event);
    }

    // A key that waits gets here after the window root's listeners, chrome hints' among them. Chrome hints stop a key they take, so it never gets here, and their first keys hold the window.
    // On a browser window the core's listener runs before this one, so the core's own row for the key comes first. A key waits only where chrome hints can start, so an open menu and a panel the page's focus sits outside of keep the key from the core.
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

    function attach(win) {
      if (stopped || attached.has(win) || !ATTACHED_TYPES.has(window_type(win))) return;
      const record = { type: window_type(win), popups: new Set(), waiting: undefined, results_walk: false, hint_held: undefined, sequence_start: undefined, place_held: undefined };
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
      const hidden = guarded((event) => record.popups.delete(event.originalTarget));
      const mousedown = guarded((event) => {
        record.results_walk = false;
        clear_sequence_start(win, record);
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
        clear_sequence_start(win, record);
        drop_place_held(win, record);
        drop_held(win, record);
        records.delete(win);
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
      core.page_hints?.()?.claim_places?.(null);
      for (const win of [...attached.keys()]) detach(win);
      for (const undo_load of loading.values()) undo_load();
      loading.clear();
    }

    try {
      core.on_shut_down(stop_all);
      core.page_hints?.()?.claim_places?.((win) => records.has(win) && core.may_act(win) && owns_place(win, records.get(win)));
      Services.ww.registerNotification(window_watcher);
      for (const win of Services.wm.getEnumerator(null)) attach_when_loaded(win);
    } catch (error) {
      stop_all();
      throw error;
    }
  }
})(this);
