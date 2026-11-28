// DesertFox browser module, the visual feature: caret and visual mode on a parent-process about: page (about:preferences, about:support, about:addons). See docs/design/browser_module.md, "Caret and visual mode on about: pages".
// It uses Firefox's own caret browsing and selection, and the status bar shows CARET, VISUAL or V-LINE. It runs the native commands `mode.caret` and `mode.visual {line?}` that a key leaf of the tree names, and that a later hint pick can call with a `target` element in the run context.
// Inside a mode a fixed table of Vim keys moves Firefox's caret, or the focus end of the selection in visual mode, through the core's mode key claim. Firefox's own arrow keys work too. `y` in a visual mode copies the selection and goes on in caret mode. Escape ends the mode, and so does a text field taking the focus.
// The caret-browsing pref is the user's. It is saved before the first mode takes it and given back on every way out: Escape, a tab switch, a page that goes away, a closing window, the window losing the focus, the user changing the setting, the module turning off, and an error here. The saved value also sits in a private pref, so the next start gives it back after a crash.
// In a window it asks the core to load it into the core sandbox, where it defines the commands once per process.

(function desertfox_browser_module_visual(scope) {
  "use strict";
  const core = Services.desertfox_browser_module;
  if (typeof core !== "object" || core === null) return;
  if (typeof scope.gBrowser === "object" && scope.gBrowser !== null) {
    try {
      core.adopt(Components.stack.filename.split(" -> ").pop());
    } catch (error) {
      Components.utils.reportError(`DesertFox browser module: the visual feature failed to load: ${error}`);
    }
    return;
  }
  // A failed start must not reach the core's `adopt`, which would turn the whole module off. The feature stays off instead, so the extension sends it no leaf.
  try {
    start(core);
  } catch (error) {
    core.log_once(`the visual feature is off for this session: ${error}`);
  }

  function start(core) {
    const missing = ["may_act", "on_shut_down", "on_hello", "watch_session", "send", "deep_active", "is_field", "set_hello_flag", "define_command", "claim_mode_keys"].find((name) => typeof core[name] !== "function");
    if (missing) throw new Error(`the core has no ${missing}`);
    const CARET_PREF = "accessibility.browsewithcaret";
    // "unset", "true" or "false": what the pref was before a mode took it. Empty when no mode holds it.
    const SAVED_PREF = "desertfox.browser_module.caret_saved";
    const ENABLED_PREF = "desertfox.browser_module.enabled";
    const STATE_KEY = "desertfox_browser_module_state";
    const MAX_FRAME_DEPTH = 4;
    const ELEMENT_NODE = 1;
    const { PrivateBrowsingUtils } = ChromeUtils.importESModule("resource://gre/modules/PrivateBrowsingUtils.sys.mjs");
    const { ExtensionParent } = ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs");

    // ---- The caret-browsing pref. Windows hold it together: the first takes and saves it, the last gives it back.

    const holders = new Set();
    // True while this file writes the prefs, so its own change does not look like the user's.
    let writing = false;
    const writes = (write) => {
      writing = true;
      try {
        write();
      } finally {
        writing = false;
      }
    };

    function restore_saved_pref() {
      const saved = Services.prefs.getStringPref(SAVED_PREF, "");
      if (saved === "") return;
      writes(() => {
        try {
          if (saved === "unset") Services.prefs.clearUserPref(CARET_PREF);
          else Services.prefs.setBoolPref(CARET_PREF, saved === "true");
        } finally {
          Services.prefs.clearUserPref(SAVED_PREF);
        }
      });
    }

    function take_caret_pref(win) {
      if (holders.size === 0) {
        const was_set = Services.prefs.prefHasUserValue(CARET_PREF);
        // Saved first: a crash after the next line still leaves the way back.
        writes(() => {
          Services.prefs.setStringPref(SAVED_PREF, was_set ? String(Services.prefs.getBoolPref(CARET_PREF, false)) : "unset");
          Services.prefs.setBoolPref(CARET_PREF, true);
        });
      }
      holders.add(win);
    }

    function give_back_caret_pref(win) {
      if (holders.delete(win) && holders.size === 0) restore_saved_pref();
    }

    // A start after a crash in an earlier session gives back what that session took.
    restore_saved_pref();

    // ---- The page of a mode.

    const modes = new Map();

    const tab_id_of = (tab) => {
      try {
        return ExtensionParent.apiManager.global.tabTracker.getId(tab);
      } catch (_) {
        return undefined;
      }
    };

    // The page document of a tab, only for a parent-process about: page. A page in a content process has no window here.
    function page_document(browser) {
      if (browser.currentURI?.scheme !== "about") return undefined;
      return browser.contentWindow?.document ?? undefined;
    }

    // The focused element and its document, followed through the frames that hold the focus.
    function focus_of(doc) {
      let element = core.deep_active(doc);
      for (let depth = 0; depth < MAX_FRAME_DEPTH; depth++) {
        const inner = element && (element.localName === "iframe" || element.localName === "frame" || element.localName === "browser") ? element.contentDocument : null;
        if (!inner) break;
        doc = inner;
        element = core.deep_active(inner);
      }
      return { doc, element };
    }

    const is_target = (target) => typeof target === "object" && target !== null && target.nodeType === ELEMENT_NODE && !!target.ownerDocument?.defaultView;

    // Fractions of the view, tried in turn for text to start visual mode on.
    const START_POINTS = [[0.25, 0.25], [0.5, 0.3], [0.3, 0.5], [0.5, 0.5], [0.2, 0.15], [0.6, 0.2], [0.4, 0.7], [0.15, 0.4]];

    // Puts Firefox's own selection where visual mode starts: the target's contents, the selection that exists, or the text at a point of the view. Gives false when there is none, so no mode starts.
    function select_for_visual(doc, target, line) {
      const selection = doc.defaultView.getSelection();
      if (target) {
        selection.selectAllChildren(target);
        return !selection.isCollapsed;
      }
      // A caret that sits on no text (about:config leaves it in its toolbar after a search) extends over nothing, so the points below take over.
      if (selection.rangeCount > 0 && extend_here(selection, line)) return true;
      // No text to extend over: try a few points of the view until one has some.
      const view = doc.defaultView;
      for (const [x, y] of START_POINTS) {
        const place = doc.caretPositionFromPoint?.(view.innerWidth * x, view.innerHeight * y);
        if (!place) continue;
        selection.collapse(place.offsetNode, place.offset);
        if (extend_here(selection, line)) return true;
      }
      return false;
    }

    // Takes the line, or one character, from the caret. A collapsed selection stays collapsed where there is no text.
    function extend_here(selection, line) {
      if (line) {
        selection.modify("move", "backward", "lineboundary");
        selection.modify("extend", "forward", "lineboundary");
      } else if (selection.isCollapsed) selection.modify("extend", "forward", "character");
      return !selection.isCollapsed;
    }

    // ---- Moves inside a mode. Each is a Selection.modify on the page's own window, so the page gets no key event to see or cancel.

    // Key token to [direction, granularity]. `w`, `gg` and `G` are moves of their own below.
    const MOVES = new Map([
      ["h", ["backward", "character"]],
      ["l", ["forward", "character"]],
      ["j", ["forward", "line"]],
      ["k", ["backward", "line"]],
      ["b", ["backward", "word"]],
      ["0", ["backward", "lineboundary"]],
      ["$", ["forward", "lineboundary"]],
    ]);
    const WHOLE_DOCUMENT_MOVES = new Set(["G", "gg"]);
    const MAX_COUNT = 99;
    const SCROLLS = /^(auto|scroll)$/;
    const SHOW_TEXT = 4;
    const TEXT_NODE = 3;

    const same_place = (selection, node, offset) => selection.focusNode === node && selection.focusOffset === offset;

    // Vim's w goes to the start of the next word. Firefox's forward word stops at the end of a word where `layout.word_select.eat_space_to_next_word` is off (the default outside Windows, measured on Linux), so the move goes two word ends on and back one word start. A second forward move that goes nowhere means the last word, which keeps the first move.
    function next_word_start(selection, alter) {
      selection.modify(alter, "forward", "word");
      const node = selection.focusNode;
      const offset = selection.focusOffset;
      selection.modify(alter, "forward", "word");
      if (same_place(selection, node, offset)) return;
      selection.modify(alter, "backward", "word");
    }

    // Firefox's Selection.modify takes no "documentboundary" (measured: the caret stays), so gg and G go to the first and last text that shows. G walks back from the end, so it stops at the first text it finds.
    function document_end(doc, forward) {
      const walker = doc.createTreeWalker(doc.body ?? doc.documentElement, SHOW_TEXT);
      const step = forward ? () => walker.previousNode() : () => walker.nextNode();
      if (forward) while (walker.lastChild());
      for (let node = forward ? walker.currentNode : step(); node; node = step()) {
        if (node.nodeType !== TEXT_NODE || !/\S/.test(node.data) || !node.parentElement?.checkVisibility()) continue;
        return { node, offset: forward ? node.data.length : node.data.search(/\S/) };
      }
      return undefined;
    }

    function go_to_document_end(record, selection, forward) {
      const place = document_end(record.doc, forward);
      if (!place) return;
      if (record.mode === "caret") selection.collapse(place.node, place.offset);
      else selection.extend(place.node, place.offset);
    }

    // A mode with no caret starts on the text at a point of the view.
    function place_caret(record, selection) {
      if (selection.rangeCount > 0) return true;
      const view = record.doc.defaultView;
      for (const [x, y] of START_POINTS) {
        const place = record.doc.caretPositionFromPoint?.(view.innerWidth * x, view.innerHeight * y);
        if (!place) continue;
        selection.collapse(place.offsetNode, place.offset);
        return true;
      }
      return false;
    }

    // Caret mode starts on text. A caret on an element, as about:config leaves it in its toolbar after a search, does not move by line. This runs once, at entry: a later move that lands on a blank line or an image leaves the caret there.
    function start_caret_on_text(record) {
      const selection = record.doc.defaultView.getSelection();
      if (selection.rangeCount > 0 && selection.focusNode?.nodeType !== TEXT_NODE) selection.removeAllRanges();
      place_caret(record, selection);
    }

    function move(record, token, count) {
      const selection = record.doc.defaultView.getSelection();
      if (!place_caret(record, selection)) return;
      const alter = record.mode === "caret" ? "move" : "extend";
      const times = WHOLE_DOCUMENT_MOVES.has(token) ? 1 : count;
      for (let step = 0; step < times; step++) {
        if (WHOLE_DOCUMENT_MOVES.has(token)) go_to_document_end(record, selection, token === "G");
        else if (token === "w") next_word_start(selection, alter);
        else {
          const [direction, granularity] = MOVES.get(token);
          selection.modify(alter, direction, granularity);
          // Line visual mode takes whole lines as it grows, though a line above the start takes in only the start's line start.
          if (record.mode === "visual_line" && granularity === "line") selection.modify(alter, direction, "lineboundary");
        }
      }
      show_focus(record.doc, selection);
    }

    // Selection.modify leaves the view where it is (measured), so the focus end is brought into view here: each box that scrolls, from the inside out, then the page. The selection's own scrollIntoView is not there for chrome code (measured).
    function show_focus(doc, selection) {
      const node = selection.focusNode;
      if (!node) return;
      const range = doc.createRange();
      range.setStart(node, selection.focusOffset);
      range.collapse(true);
      const place = () => range.getClientRects()[0] ?? range.getBoundingClientRect();
      const view = doc.defaultView;
      for (let box = node.nodeType === ELEMENT_NODE ? node : node.parentElement; box && box !== doc.documentElement && box !== doc.body; box = box.parentElement) {
        if (box.scrollHeight <= box.clientHeight || !SCROLLS.test(view.getComputedStyle(box).overflowY)) continue;
        const top = box.getBoundingClientRect().top + box.clientTop;
        const { top: focus_top, bottom: focus_bottom } = place();
        if (focus_top < top) box.scrollTop -= top - focus_top;
        else if (focus_bottom > top + box.clientHeight) box.scrollTop += focus_bottom - top - box.clientHeight;
      }
      const { top, bottom } = place();
      if (top < 0) view.scrollBy(0, top);
      else if (bottom > view.innerHeight) view.scrollBy(0, bottom - view.innerHeight);
    }

    // A private tab's text goes on as private data: Firefox keeps it off disk and, on GTK, adds the password-manager hint so clipboard managers that honour it leave it out of their history. It still pastes after the private window closes. The load context given to `init` makes it private (`isPrivateData` is read-only). The clipboard helper's own document argument made the copy fail here (measured), so a private copy sets the transferable itself.
    function copy_text(record, text) {
      if (!PrivateBrowsingUtils.isBrowserPrivate(record.browser)) {
        Components.classes["@mozilla.org/widget/clipboardhelper;1"].getService(Components.interfaces.nsIClipboardHelper).copyString(text);
        return;
      }
      const transfer = Components.classes["@mozilla.org/widget/transferable;1"].createInstance(Components.interfaces.nsITransferable);
      transfer.init(record.doc.defaultView.docShell.QueryInterface(Components.interfaces.nsILoadContext));
      transfer.addDataFlavor("text/plain");
      const string = Components.classes["@mozilla.org/supports-string;1"].createInstance(Components.interfaces.nsISupportsString);
      string.data = text;
      transfer.setTransferData("text/plain", string);
      Services.clipboard.setData(transfer, null, Services.clipboard.kGlobalClipboard);
    }

    // A larger copy is refused, so a held key cannot fill the clipboard with megabytes.
    const MAX_COPY_CHARS = 1_000_000;

    // Copies the selection's plain text, then leaves visual mode for caret mode with the caret where the focus end was, as the web page's yank does. An empty or oversize selection copies nothing and keeps the mode, so the user can retry.
    // Only the claim calls this, and it takes no argument: a page cannot make it run, and it reads no text but the selection's.
    function yank(record) {
      const selection = record.doc.defaultView.getSelection();
      const text = selection.toString();
      if (text.length === 0) return;
      if (text.length > MAX_COPY_CHARS) return core.log_once(`visual mode copied nothing: the selection is over ${MAX_COPY_CHARS} characters`);
      // A refused copy keeps the mode and the selection, so the user can retry.
      try {
        copy_text(record, text);
      } catch (error) {
        return core.log_once(`visual mode copied nothing: ${error}`);
      }
      selection.collapse(selection.focusNode, selection.focusOffset);
      record.mode = "caret";
      report(record, "caret");
    }

    function swap_ends(record) {
      const selection = record.doc.defaultView.getSelection();
      if (selection.rangeCount === 0) return;
      selection.setBaseAndExtent(selection.focusNode, selection.focusOffset, selection.anchorNode, selection.anchorOffset);
    }

    // The web page rule for unbound keys in a caret mode (`cancels_unbound_key` in src/content/key_flow.ts): a reading mode keeps site shortcuts away from the caret. This file has no build step to import it, so test/browser_module/visual.test.ts holds the two to the same answers.
    // Focus moves, function keys, page scrolls and Escape reach the page, and so does every chord. The arrow keys are Firefox's own caret moves here, so they pass too.
    const KEYS_PAST_READING_MODES = /^<(?:S-)?(?:Tab|F\d+|PageUp|PageDown|Home|End|Escape|ArrowLeft|ArrowRight|ArrowUp|ArrowDown)>$/;
    const is_chord = (token) => /^<[ACM][ACMS]*-/.test(token);
    const cancels_in_reading_mode = (token) => typeof token === "string" && !is_chord(token) && !KEYS_PAST_READING_MODES.test(token);

    const is_move_key = (token) => MOVES.has(token) || token === "w" || token === "G";

    // A count and a half-typed g sit on the record, so they end with the mode. A g and then another key drops the g, and the key counts on its own.
    function claim_key({ window: win, browser, document, token }) {
      const record = modes.get(win);
      if (!record || record.browser !== browser || (document !== record.doc && document !== record.top_doc)) return false;
      const typed = record.typed;
      const after_g = typed.g;
      typed.g = false;
      if (after_g && token === "g") {
        typed.count = 0;
        return take(() => move(record, "gg", 1));
      }
      if (/^[1-9]$/.test(token) || (token === "0" && typed.count > 0)) {
        typed.count = Math.min(MAX_COUNT, typed.count * 10 + Number(token));
        return true;
      }
      if (token === "g") {
        typed.g = true;
        return true;
      }
      const count = Math.max(1, typed.count);
      typed.count = 0;
      if (token === "o" && record.mode !== "caret") return take(() => swap_ends(record));
      if (token === "y" && record.mode !== "caret") return take(() => yank(record));
      if (!is_move_key(token)) return cancels_in_reading_mode(token);
      return take(() => move(record, token, count));

      // An error here ends the mode, so a broken move never keeps keys.
      function take(run) {
        try {
          run();
        } catch (error) {
          core.log_once(`visual mode ended after an error: ${error}`);
          leave(win);
        }
        return true;
      }
    }

    // A frame of another process (an extension's options in about:addons) may hold a field this process cannot see, so it counts as one.
    const takes_typing = (element) => core.is_field(element) || element?.isRemoteBrowser === true;

    // A text field that takes the focus ends the mode, so the field gets its keys and the bar stops saying CARET.
    function end_on_field_focus(record) {
      if (takes_typing(focus_of(record.top_doc).element) || (record.doc !== record.top_doc && takes_typing(core.deep_active(record.doc)))) leave(record.win);
    }

    // ---- Entering and leaving.

    function report(record, mode) {
      const tab_id = tab_id_of(record.tab);
      if (tab_id === undefined) return core.log_once("the visual mode was not reported: the tab has no id");
      const sent = core.send("visual.report", { tab_id, mode });
      if (!sent.ok) core.log_once(`the visual mode was not reported: ${sent.problem}`);
    }

    // `quiet` leaves the report to the mode that replaces this one. Every step runs, so the pref goes back even when a step throws.
    function leave(win, { drop_selection = false, quiet = false } = {}) {
      const record = modes.get(win);
      if (!record) return;
      modes.delete(win);
      try {
        for (const undo of record.undo.splice(0)) {
          try {
            undo();
          } catch (error) {
            core.log_once(`a visual mode listener was not removed: ${error}`);
          }
        }
        if (drop_selection && record.mode !== "caret") {
          try {
            const selection = record.doc.defaultView.getSelection();
            if (selection.rangeCount > 0) selection.collapse(selection.focusNode, selection.focusOffset);
          } catch (error) {
            core.log_once(`visual mode could not drop its selection: ${error}`);
          }
        }
      } finally {
        try {
          give_back_caret_pref(win);
        } finally {
          if (!quiet) {
            try {
              report(record, "normal");
            } catch (error) {
              core.log_once(`the end of the visual mode was not reported: ${error}`);
            }
          }
        }
      }
    }

    const leave_all = () => {
      for (const win of [...modes.keys()]) leave(win);
      // A holder whose record is gone would keep the pref taken.
      for (const win of [...holders]) give_back_caret_pref(win);
    };

    function listen(record, target, type, listener, capture = false) {
      target.addEventListener(type, listener, capture);
      record.undo.push(() => target.removeEventListener(type, listener, capture));
    }

    // Escape ends the mode and goes no further. A key the core or the page already used, such as an Escape that left a field, leaves the mode as it is.
    // The key came from the mode's own page: its document, or the tab's <browser> when no document has the focus. The address bar, the find bar, DevTools, a subdialog and a menu keep their own Escape.
    // With the focus on no element of the page, the key targets the <browser> or the window's own frame.
    const NO_FOCUS_TARGETS = new Set(["tabbrowser", "tabpanels", "body", "window"]);
    const from_page = (record, event) => {
      const target = event.originalTarget ?? event.target;
      if (target === record.browser || target?.ownerDocument === record.doc || target?.ownerDocument === record.top_doc) return true;
      return target?.ownerDocument === record.win.document && (target === record.win.document.documentElement || NO_FOCUS_TARGETS.has(target?.localName));
    };

    function on_key(win, event) {
      const record = modes.get(win);
      if (!record || !from_page(record, event) || event.key !== "Escape" || event.defaultPrevented || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return;
      event.preventDefault();
      event.stopPropagation();
      leave(win, { drop_selection: true });
    }

    function enter(context, mode) {
      const { window: win, browser, tab, target } = context;
      if (!win || !browser || !tab || !core.may_act(win) || win.gBrowser?.selectedTab !== tab) return;
      const top_doc = page_document(browser);
      if (!top_doc) return;
      const held = modes.get(win);
      if (held && held.mode === mode && held.browser === browser && !target) return;
      const given = is_target(target) ? target : undefined;
      if (target !== undefined && !given) return;
      const { doc, element } = given ? { doc: given.ownerDocument, element: undefined } : focus_of(top_doc);
      // A key typed into a field is the field's.
      if (!given && core.is_field(element)) return;
      leave(win, { quiet: true });
      const record = { win, browser, tab, mode, doc, top_doc, undo: [], typed: { count: 0, g: false } };
      modes.set(win, record);
      try {
        take_caret_pref(win);
        const end = () => leave(win);
        listen(record, win, "keydown", (event) => {
          try {
            on_key(win, event);
          } catch (error) {
            core.log_once(`visual mode ended after an error: ${error}`);
            leave(win);
          }
        }, true);
        listen(record, win, "unload", end);
        // The pref is global, so a mode left on in a window in the back would turn caret browsing on in every other window.
        listen(record, win, "deactivate", end);
        // Firefox also fires TabSelect for the tab that stays selected (measured), so only a switch to another tab counts.
        listen(record, win.gBrowser.tabContainer, "TabSelect", () => {
          if (win.gBrowser.selectedTab !== record.tab) end();
        });
        listen(record, top_doc.defaultView, "pagehide", end);
        if (doc !== top_doc) listen(record, doc.defaultView, "pagehide", end);
        const focus_moved = () => end_on_field_focus(record);
        listen(record, top_doc.defaultView, "focusin", focus_moved, true);
        if (doc !== top_doc) listen(record, doc.defaultView, "focusin", focus_moved, true);
        if (mode === "caret") start_caret_on_text(record);
        else if (!select_for_visual(doc, given, mode === "visual_line")) return void leave(win);
        report(record, mode);
      } catch (error) {
        core.log_once(`visual mode ended after an error: ${error}`);
        leave(win);
      }
    }

    // An error in the mode's own code ends every mode, so the pref goes back.
    const run_mode = (context, mode) => {
      try {
        enter(context, mode);
      } catch (error) {
        core.log_once(`visual mode ended after an error: ${error}`);
        leave_all();
      }
    };

    core.claim_mode_keys(claim_key);
    core.define_command("mode.caret", { args: {}, run: (context) => run_mode(context, "caret") });
    core.define_command("mode.visual", { args: { line: { type: "optional_int" } }, run: (context) => run_mode(context, context.args.line === 1 ? "visual_line" : "visual") });

    // A new DesertFox, the setting off, the consent setting or the toolbar switch off, and the module shutting down end the modes. None of them sends a key.
    core.on_hello(leave_all);
    core.watch_session([STATE_KEY], (_key, state) => {
      if (state?.enabled !== true) leave_all();
    });
    const on_pref = () => {
      if (!Services.prefs.getBoolPref(ENABLED_PREF, false)) leave_all();
    };
    Services.prefs.addObserver(ENABLED_PREF, on_pref);
    // The user (about:config, F7) turned caret browsing off while a mode held it. The mode ends, and their value stays as it is.
    const on_caret_pref = () => {
      if (writing || holders.size === 0 || Services.prefs.getBoolPref(CARET_PREF, false) === true) return;
      holders.clear();
      writes(() => Services.prefs.clearUserPref(SAVED_PREF));
      leave_all();
    };
    Services.prefs.addObserver(CARET_PREF, on_caret_pref);
    core.on_shut_down(() => {
      leave_all();
      Services.prefs.removeObserver(ENABLED_PREF, on_pref);
      Services.prefs.removeObserver(CARET_PREF, on_caret_pref);
    });
    // Said last, so the extension sends the mode leaves only to a module that runs them.
    core.set_hello_flag("visual_mode", true);
  }
})(this);
