// DesertFox browser module, the visual feature: caret and visual mode on a parent-process about: page (about:preferences, about:support, about:addons). See docs/design/browser_module.md, "Caret and visual mode on about: pages".
// It uses Firefox's own caret browsing and selection, and the status bar shows CARET, VISUAL or V-LINE. It runs the native commands `mode.caret {keep?}` and `mode.visual {line?}` that a key leaf of the tree names, and that a later hint pick can call with a `target` element in the run context.
// Inside a mode the user's keys move Firefox's caret, or the focus end of the selection in visual mode, through the core's mode key claim. They come from the state's `caret_keys` tables, and a fixed table of Vim keys stands in for a mode the extension sends none for. Firefox's own arrow keys work too. `y` in a visual mode copies the selection and goes on in caret mode. Escape takes a visual mode back to caret mode and ends caret mode, and a text field taking the focus ends the mode.
// The caret-browsing pref is the user's. It is saved before the first mode takes it and given back on every way out: Escape from caret mode, a tab switch, a page that goes away, a closing window, the window losing the focus, the user changing the setting, the module turning off, and an error here. The saved value also sits in a private pref, so the next start gives it back after a crash.
// In a window it asks the core to load it into the core sandbox, where it defines the commands once per process.
// tools/build_browser_module.ts bundles this file into browser_module/desertfox-visual.js, with the web page's word motions (src/shared/text_motion.ts), its text objects (src/shared/text_object.ts) and the text window they run on (sources/visual_text.js).

import { find_char_hit, move_once, repeated_find } from "../../src/shared/text_motion.ts";
import { select_object } from "../../src/shared/text_object.ts";
import { boundaries_of_cursor, caret_of_boundary, cursor_of_boundaries, text_window_around, text_window_of } from "./visual_text.js";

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
    const missing = ["may_act", "on_shut_down", "on_hello", "watch_session", "send", "deep_active", "is_field", "set_hello_flag", "define_command", "claim_mode_keys", "copy_text"].find((name) => typeof core[name] !== "function");
    if (missing) throw new Error(`the core has no ${missing}`);
    const CARET_PREF = "accessibility.browsewithcaret";
    // "unset", "true" or "false": what the pref was before a mode took it. Empty when no mode holds it.
    const SAVED_PREF = "desertfox.browser_module.caret_saved";
    const ENABLED_PREF = "desertfox.browser_module.enabled";
    const STATE_KEY = "desertfox_browser_module_state";
    const MAX_FRAME_DEPTH = 4;
    const ELEMENT_NODE = 1;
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
    const MODE_OWNER = "visual";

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
    // `started`, when given, receives the caret the selection grew from, so line visual mode can keep its exact character.
    function select_for_visual(doc, target, line, started) {
      const selection = doc.defaultView.getSelection();
      if (target) {
        selection.selectAllChildren(target);
        return !selection.isCollapsed;
      }
      // A caret that sits on no text (about:config leaves it in its toolbar after a search) extends over nothing, so the points below take over.
      if (started && selection.rangeCount > 0) started.caret = { node: selection.focusNode, offset: selection.focusOffset };
      if (selection.rangeCount > 0 && extend_here(selection, line)) return true;
      // No text to extend over: try a few points of the view until one has some.
      const view = doc.defaultView;
      for (const [x, y] of START_POINTS) {
        const place = doc.caretPositionFromPoint?.(view.innerWidth * x, view.innerHeight * y);
        if (!place) continue;
        selection.collapse(place.offsetNode, place.offset);
        if (started) started.caret = { node: place.offsetNode, offset: place.offset };
        if (extend_here(selection, line)) return true;
      }
      return false;
    }

    // Puts the caret at the start of the target's first text, as a hint pick asks. Gives false when the target has none.
    function caret_at_first_text(doc, target) {
      const walker = doc.createTreeWalker(target, SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (!/\S/.test(node.data)) continue;
        doc.defaultView.getSelection().collapse(node, node.data.search(/\S/));
        return true;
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

    // ---- Moves inside a mode. Each is a Selection.modify or a selection set on the page's own window, so the page gets no key event to see or cancel.

    // Op to [direction, granularity]. `word_forward`, `text_start` and `text_end` are moves of their own below, and `swap` and `yank` are no moves. The char and word moves run here only where the page has no text window (TEXT_MOTIONS).
    const MOVES = new Map([
      ["char_back", ["backward", "character"]],
      ["char_forward", ["forward", "character"]],
      ["line_down", ["forward", "line"]],
      ["line_up", ["backward", "line"]],
      ["word_back", ["backward", "word"]],
      ["line_start", ["backward", "lineboundary"]],
      ["line_end", ["forward", "lineboundary"]],
      // ^ with no text window has no blanks to skip, so it is 0.
      ["line_first", ["backward", "lineboundary"]],
    ]);
    const WHOLE_DOCUMENT_MOVES = new Set(["text_start", "text_end"]);
    // Firefox's word moves follow its own rules for punctuation, so the word moves run the web page's motions on the text window instead. h and l run there too, so a selection keeps the web page's ends whatever moved it last.
    const TEXT_MOTIONS = new Map([
      ["char_back", { unit: "char", direction: "back", big: false }],
      ["char_forward", { unit: "char", direction: "forward", big: false }],
      ["word_back", { unit: "word", direction: "back", big: false }],
      ["word_forward", { unit: "word", direction: "forward", big: false }],
      ["big_word_forward", { unit: "word", direction: "forward", big: true }],
      ["big_word_back", { unit: "word", direction: "back", big: true }],
      ["word_end_forward", { unit: "word_end", direction: "forward", big: false }],
      ["word_end_back", { unit: "word_end", direction: "back", big: false }],
      ["big_word_end_forward", { unit: "word_end", direction: "forward", big: true }],
      ["big_word_end_back", { unit: "word_end", direction: "back", big: true }],
      ["line_first", { unit: "line_first" }],
    ]);
    // f t F T find the key typed after them, as the web page's `caret.find` does. The search stays per tab for ; and , (`last_finds`). Its ops are FIND_CHAR_OPS in src/shared/browser_module_protocol.ts, and test/browser_module/visual.test.ts keeps the two equal.
    const FIND_CHAR_OPS = new Map([
      ["find_char_forward", { direction: "forward", till: false }],
      ["find_char_back", { direction: "back", till: false }],
      ["find_till_forward", { direction: "forward", till: true }],
      ["find_till_back", { direction: "back", till: true }],
    ]);
    // ; and , to whether they reverse the last find.
    const FIND_REPEATS = new Map([["find_repeat", false], ["find_repeat_back", true]]);
    const MODE_SWITCHES = new Map([["to_caret", "caret"], ["to_visual", "visual"], ["to_visual_line", "visual_line"]]);
    // aw iw as is select the web page's text objects (`select_object`) on the text window.
    const TEXT_OBJECTS = new Map([
      ["object_word", { object: "word", scope: "around" }],
      ["object_word_inner", { object: "word", scope: "inner" }],
      ["object_sentence", { object: "sentence", scope: "around" }],
      ["object_sentence_inner", { object: "sentence", scope: "inner" }],
    ]);
    // An object cuts the caret's whole line into words or sentences, so a longer line takes no object and one key cannot stall chrome code.
    const MAX_OBJECT_LINE_CHARS = 20_000;
    // The ask of `ga`: the op names the prompt of Firefox's chatbot menu.
    const ASK_PROMPTS = new Map([["ask_summarize", "summarize"], ["ask_explain", "explain"], ["ask_quiz", "quiz"], ["ask_proofread", "proofread"]]);
    const VISUAL_ONLY_OPS = new Set(["swap", "yank", "menu", ...ASK_PROMPTS.keys(), ...TEXT_OBJECTS.keys()]);
    const MAX_COUNT = 99;
    const SCROLLS = /^(auto|scroll)$/;
    const SHOW_TEXT = 4;
    const TEXT_NODE = 3;

    const same_place = (selection, node, offset) => selection.focusNode === node && selection.focusOffset === offset;

    // Vim's w goes to the start of the next word, on a page with no text window. Firefox's forward word stops at the end of a word where `layout.word_select.eat_space_to_next_word` is off (the default outside Windows, measured on Linux), so the move goes two word ends on and back one word start. A second forward move that goes nowhere means the last word, which keeps the first move.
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

    // The text window of one key that holds a boundary. Each is built on first use, so the steps of the key share one walk of the page. On a page over the cap, for the rest of the mode, a boundary gets the part of the page around it: one for the caret, and one each for an anchor or a caret that Firefox moved outside the parts the key already has. The next key builds its parts again, so each follows its caret and the page's text.
    function text_window_once(record) {
      let walked = false;
      let text_window;
      const parts = [];
      return ({ node, offset }) => {
        if (!walked && !record.over_cap) {
          walked = true;
          text_window = text_window_of(record.doc, () => (record.over_cap = true));
        }
        if (!record.over_cap) return text_window;
        let part = parts.find((held) => held.index_at(node, offset) !== undefined);
        if (!part) {
          part = text_window_around(record.doc, node, offset);
          if (part) parts.push(part);
        }
        return part;
      };
    }

    const anchor_of = (selection) => ({ node: selection.anchorNode, offset: selection.anchorOffset });
    const focus_of_selection = (selection) => ({ node: selection.focusNode, offset: selection.focusOffset });

    // `count` steps on the string of the key's text window. False when the window cannot place the ends, so the caret stays or a Selection.modify move takes over.
    function move_over_text(record, selection, motion, count, page_text) {
      const text_window = page_text(focus_of_selection(selection));
      const focus = text_window?.index_at(selection.focusNode, selection.focusOffset);
      if (focus === undefined) return false;
      const { text } = text_window;
      if (record.mode === "caret") {
        const from = caret_of_boundary(text, focus);
        // Firefox lets the caret rest after a line's last character, where the web page's caret is on that character. h from there takes one step onto it, and a move that finds nowhere to go leaves Firefox's caret where it is.
        const past_line_end = from < focus;
        const steps = past_line_end && motion.unit === "char" && motion.direction === "back" ? count - 1 : count;
        let caret = from;
        for (let step = 0; step < steps; step++) caret = step_once(text_window, selection, caret, motion);
        if (caret === from && steps === count) return !is_held_at_edge(text_window, motion);
        const place = text_window.point_at(caret);
        selection.collapse(place.node, place.offset);
        return true;
      }
      const anchor = text_window.rank_at(selection.anchorNode, selection.anchorOffset);
      if (anchor === undefined) return false;
      // The selection holds the two carets here (`move` restores them and paints after), so its ends are the characters after them whichever way it runs. A charwise caret may sit on a line's break, which the selection then holds. Line visual mode reads a caret at a line's end as on its last character.
      const caret_at = record.mode === "visual_line" ? caret_of_boundary : clamp_index;
      let caret = caret_at(text, focus);
      for (let step = 0; step < count; step++) caret = visual_step(text_window, selection, caret, motion);
      if (caret === caret_at(text, focus) && is_held_at_edge(text_window, motion)) return false;
      // An anchor outside the window stays where it is.
      const from = Number.isFinite(anchor) ? text_window.point_at(caret_at(text, anchor)) : anchor_of(selection);
      const to = text_window.point_at(caret);
      selection.setBaseAndExtent(from.node, from.offset, to.node, to.offset);
      return true;
    }

    // A word motion that stays, at an edge where the page goes on, has more elements or hidden rows before it than a window reaches over. w and b go on by Firefox's own moves.
    const is_held_at_edge = (text_window, motion) => motion.unit === "word" && text_window.goes_on(motion.direction);

    // A visual selection can hold a line's break, where Firefox's own selection grows over it. The web page's h and l never move off a break, so from one they step to the next line's start or this line's end.
    function visual_step(text_window, selection, caret, motion) {
      const { text } = text_window;
      const on_line_break = text[caret] === "\n" && caret > 0 && text[caret - 1] !== "\n";
      if (motion.unit === "char" && on_line_break) return motion.direction === "forward" ? Math.min(caret + 1, text.length - 1) : caret - 1;
      return step_once(text_window, selection, caret, motion);
    }

    // One step of a text motion from a caret. ^ needs the page's layout, so it is no motion of the string alone. A find with fewer matches than its count leaves the caret.
    function step_once(text_window, selection, caret, motion) {
      if (motion.unit === "line_first") return line_first_of(text_window, selection, caret);
      if (motion.unit === "find") return find_char_hit(text_window.text, caret, motion.find, motion.count, motion.again)?.caret ?? caret;
      return move_once(text_window.text, caret, motion);
    }

    // ^ goes to the first non-blank of the screen line, as the web page's does (`modify_target` in src/content/caret/screen_line.ts): Firefox finds the start of the line the caret's character shows on, a wrapped row included, and the blanks after it are skipped. A line start the window cannot place (a shadow tree) leaves the caret, as on the web page.
    // The move needs the live selection, so its ends go back after it. A caret move that lands where it started sets no selection of its own.
    function line_first_of(text_window, selection, caret) {
      const { anchorNode, anchorOffset, focusNode, focusOffset } = selection;
      const place = text_window.point_at(caret);
      selection.collapse(place.node, place.offset);
      selection.modify("move", "backward", "lineboundary");
      const line_start = text_window.index_at(selection.focusNode, selection.focusOffset);
      selection.setBaseAndExtent(anchorNode, anchorOffset, focusNode, focusOffset);
      if (line_start === undefined) return caret;
      let index = line_start;
      // Spaces and tabs, as the web page's ^ skips.
      while (/[ \t]/.test(text_window.text[index])) index++;
      return index;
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

    function move(record, op, count, motion = TEXT_MOTIONS.get(op)) {
      const selection = record.doc.defaultView.getSelection();
      if (!place_caret(record, selection)) return;
      const page_text = text_window_once(record);
      sync_visual_ends(record, selection, page_text);
      const exact_lines = record.mode === "visual_line" && record.anchor && record.focus;
      const exact_chars = record.mode === "visual" && record.anchor && record.focus;
      // Both visual modes move their two carets and paint after, so a move that crosses the anchor keeps its character and j and k keep the caret's column.
      const from_carets = exact_lines || exact_chars;
      if (from_carets) selection.setBaseAndExtent(record.anchor.node, record.anchor.offset, record.focus.node, record.focus.offset);
      const keeps_goal = from_carets && (op === "line_up" || op === "line_down");
      if (keeps_goal) record.goal_x ??= ((exact_chars && char_rect(record.doc, record.focus)) || focus_rect(record.doc, selection))?.left;
      const alter = record.mode === "caret" ? "move" : "extend";
      const moved_on_text = motion !== undefined && move_over_text(record, selection, motion, op === "line_first" ? 1 : count, page_text);
      const times = moved_on_text ? 0 : WHOLE_DOCUMENT_MOVES.has(op) ? 1 : count;
      for (let step = 0; step < times; step++) {
        if (WHOLE_DOCUMENT_MOVES.has(op)) go_to_document_end(record, selection, op === "text_end");
        else if (op === "word_forward") next_word_start(selection, alter);
        else if (MOVES.has(op)) {
          const [direction, granularity] = MOVES.get(op);
          selection.modify(alter, direction, granularity);
          // Line visual mode takes whole lines as it grows, though a line above the start takes in only the start's line start.
          if (record.mode === "visual_line" && !exact_lines && granularity === "line") selection.modify(alter, direction, "lineboundary");
        }
      }
      if (keeps_goal) {
        show_focus(record.doc, selection);
        return_to_goal_column(record, selection);
      }
      if (from_carets) {
        const focus = focus_of_selection(selection);
        const firefox_moved_chars = exact_chars && !moved_on_text;
        // A j or k onto a shorter line leaves the focus after the line's last character.
        if (!firefox_moved_chars) record.focus = focus;
        else record.focus = op === "line_end" || op === "text_end" ? caret_before_focus(page_text(focus), focus) : caret_on_char(page_text(focus), focus);
        paint_ends(record, selection, page_text);
      }
      show_focus(record.doc, selection);
    }

    // The box of the character after a caret. At a soft wrap the caret's own boundary draws at the end of the row above, and this box on the row the character is on.
    function char_rect(doc, caret) {
      if (caret.node.nodeType !== TEXT_NODE || caret.offset >= caret.node.data.length) return undefined;
      const range = doc.createRange();
      range.setStart(caret.node, caret.offset);
      range.setEnd(caret.node, caret.offset + 1);
      return range.getClientRects()[0];
    }

    function focus_rect(doc, selection) {
      if (!selection.focusNode) return undefined;
      const range = doc.createRange();
      range.setStart(selection.focusNode, selection.focusOffset);
      range.collapse(true);
      return range.getClientRects()[0] ?? range.getBoundingClientRect();
    }

    // Firefox keeps its x goal only over consecutive `modify` calls, and the restore before and the paint after each press reset it, so the saved x is hit-tested on the new line. A miss (no text there, or a hit more than a line away) keeps Firefox's own answer.
    function return_to_goal_column(record, selection) {
      if (record.goal_x === undefined) return;
      const line = focus_rect(record.doc, selection);
      if (!line) return;
      const middle = (line.top + line.bottom) / 2;
      const place = record.doc.caretPositionFromPoint?.(record.goal_x, middle);
      if (place?.offsetNode?.nodeType !== TEXT_NODE) return;
      // A hit past the end of a soft-wrapped row gives the boundary before the next row's first character. In charwise mode the caret is then the row's last character.
      const next_row_char = record.mode === "visual" && place.offset > 0 && char_rect(record.doc, { node: place.offsetNode, offset: place.offset })?.top >= line.bottom;
      const offset = next_row_char ? place.offset - 1 : place.offset;
      const firefox_focus = { node: selection.focusNode, offset: selection.focusOffset };
      selection.setBaseAndExtent(record.anchor.node, record.anchor.offset, place.offsetNode, offset);
      const landed = focus_rect(record.doc, selection);
      if (landed && Math.abs((landed.top + landed.bottom) / 2 - middle) <= line.bottom - line.top) return;
      selection.setBaseAndExtent(record.anchor.node, record.anchor.offset, firefox_focus.node, firefox_focus.offset);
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

    // A private tab's text goes on as private data: the core's `copy_text` marks it through the clipboard helper's `Sensitive` flag, and it still pastes after the private window closes.
    function copy_text(record, text) {
      core.copy_text(text, record.doc.defaultView);
    }

    // `m`: opens Firefox's own context menu on the last selected character that shows, as a right click on the selection does, then leaves visual mode and keeps the selection, so the menu offers its items. The window sends the event, never the page, as for a hint pick. A selection with no part in view opens nothing and keeps the mode.
    // Only the claim calls this, and it takes no argument.
    function open_menu(record) {
      const view = record.doc.defaultView;
      const selection = view.getSelection();
      if (selection.rangeCount === 0 || selection.isCollapsed || typeof view.synthesizeMouseEvent !== "function") return;
      // Each rect cut to the viewport: the point must lie on the part of the selection that shows.
      const shown = Array.from(selection.getRangeAt(selection.rangeCount - 1).getClientRects())
        .map((each) => ({ left: Math.max(each.left, 0), right: Math.min(each.right, view.innerWidth), top: Math.max(each.top, 0), bottom: Math.min(each.bottom, view.innerHeight) }))
        .filter((each) => each.right > each.left && each.bottom > each.top);
      const rect = shown.at(-1);
      if (!rect) return;
      const x = rect.right - Math.min(1, (rect.right - rect.left) / 2);
      const y = (rect.top + rect.bottom) / 2;
      view.synthesizeMouseEvent("contextmenu", x, y, { button: 2, buttons: 0, clickCount: 1, modifiers: 0 }, { isDOMEventSynthesized: false, isWidgetEventSynthesized: false });
      leave(record.win);
    }

    // A larger copy is refused, so a held key cannot fill the clipboard with megabytes.
    const MAX_COPY_CHARS = 1_000_000;

    // Copies the selection's plain text, then leaves visual mode for caret mode with the caret on the caret's character, as the web page's yank does. An empty or oversize selection copies nothing and keeps the mode, so the user can retry.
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
      collapse_to_caret(record, selection, text_window_once(record));
      record.mode = "caret";
      report(record, "caret");
      notify_copied(record, text.length);
    }

    // The most selected characters one ask takes, MAX_CHAT_TEXT_CHARS of src/shared/browser_module_protocol.ts. The pane feature's ask does not check the length, so this is the only cap on this path. It counts the selection before cleaning, as the extension does.
    const MAX_CHAT_CHARS = 8192;
    // The text as the extension cleans it before an ask (cleaned_chat_text in src/commands/ai_chat.ts): line breaks stay, tabs become spaces, other control and format characters go.
    const cleaned_chat_text = (text) => text.replace(/\r\n?|[\u2028\u2029]/g, "\n").replace(/\t/g, " ").replace(/[\p{Cc}\p{Cf}]/gu, (each) => (each === "\n" ? each : "")).trim();

    // `ga`: the selection goes to the pane feature's ask, the one `ai_chat.ask` runs, so every refusal is the same. Visual mode ends first, as after a copy and as `ga` ends it on a web page, whatever the answer. A refusal shows as a notice with the number of its words.
    function ask_chat(record, prompt) {
      const selection = record.doc.defaultView.getSelection();
      const selected = selection.toString();
      const text = cleaned_chat_text(selected);
      collapse_to_caret(record, selection, text_window_once(record));
      record.mode = "caret";
      report(record, "caret");
      const refuse = (notice, n) => {
        const tab_id = tab_id_of(record.tab);
        if (tab_id !== undefined) core.send("notice.show", { tab_id, notice, n });
      };
      if (text === "") return refuse("chat_refused", CHAT_NO_TEXT);
      // The extension's schema counts the selection as it stands, so this does too.
      const chars = [...selected].length;
      if (chars > MAX_CHAT_CHARS) return refuse("chat_too_long", chars);
      const ask = core.chat_ask();
      if (ask === undefined) return refuse("chat_refused", CHAT_UNAVAILABLE);
      ask(prompt, text).then((answer) => answer.ok || refuse("chat_refused", answer.code), () => refuse("chat_refused", CHAT_UNAVAILABLE));
    }
    // Places in CHAT_REFUSAL_TEXTS of src/shared/browser_module_protocol.ts.
    const CHAT_NO_TEXT = 10;
    const CHAT_UNAVAILABLE = 11;

    // The extension builds the toast from the id and the count, so the copied text stays here. A held y sends at most one per tab per NOTICE_MIN_GAP_MS.
    const NOTICE_MIN_GAP_MS = 250;
    const last_notice_at = new WeakMap();
    function notify_copied(record, count) {
      const tab_id = tab_id_of(record.tab);
      const now = Date.now();
      if (tab_id === undefined || now - (last_notice_at.get(record.tab) ?? Number.NEGATIVE_INFINITY) < NOTICE_MIN_GAP_MS) return;
      last_notice_at.set(record.tab, now);
      const sent = core.send("notice.show", { tab_id, notice: "copied_chars", n: count });
      if (!sent.ok) core.log_once(`the copy notice was not sent: ${sent.problem}`);
    }

    // v and V change the mode on the live record, so the pref stays held and the selection is kept as the web page keeps its cursor: line visual mode paints whole lines from the anchor to the caret, and both ends stay on the characters the user put them on (`record.anchor` and `record.focus`, kept while the mode is line visual), and the selection shows the lines they sit on.
    function switch_mode(record, mode, page_text = text_window_once(record)) {
      const from = record.mode;
      if (from === mode) return;
      const selection = record.doc.defaultView.getSelection();
      sync_visual_ends(record, selection, page_text);
      if (mode === "caret") {
        collapse_to_caret(record, selection, page_text);
      } else if (from === "caret") {
        const caret = selection.rangeCount > 0 ? { node: selection.focusNode, offset: selection.focusOffset } : undefined;
        if (!select_for_visual(record.doc, undefined, mode === "visual_line")) return;
        record.anchor = mode === "visual_line" ? caret : undefined;
        record.focus = record.anchor;
      } else if (mode === "visual_line") {
        if (!(record.anchor && record.focus)) [record.anchor, record.focus] = caret_ends_of(page_text, selection) ?? [anchor_of(selection), focus_of_selection(selection)];
        extend_to_lines(selection);
      } else if (record.anchor && record.focus) {
        record.mode = mode;
        [record.anchor, record.focus] = [record.anchor, record.focus].map((caret) => caret_on_char(page_text(caret), caret));
        paint_ends(record, selection, page_text);
      }
      if (mode === "caret" || (mode === "visual" && from === "caret")) record.anchor = record.focus = record.painted = undefined;
      record.mode = mode;
      report(record, mode);
    }

    // $ and G leave the focus after the character they went to. That holds at a soft wrap too, where the text window has no line break to read. On an empty line the focus is already on its break.
    function caret_before_focus(text_window, focus) {
      const index = text_window?.index_at(focus.node, focus.offset);
      if (index === undefined) return focus;
      const { text } = text_window;
      return text_window.point_at(index > 0 && text[index - 1] !== "\n" ? index - 1 : clamp_index(text, index));
    }

    // A caret at a line's end, after its last character, goes onto that character, as the web page's caret rests on a line break only on an empty line. So v from line visual mode takes that character, not the break. A caret the window cannot place stays.
    function caret_on_char(text_window, caret) {
      const index = text_window?.index_at(caret.node, caret.offset);
      return index === undefined ? caret : text_window.point_at(caret_of_boundary(text_window.text, index));
    }

    // Two ends as each end's own window reads them: `convert` gets that window's text and the two ranks, the other end -Infinity or Infinity where it is outside. Undefined where an end has no window.
    function convert_ends(page_text, anchor, focus, convert) {
      // The focus goes first, so its window reaches as far each way as the next motion needs.
      const [focus_window, anchor_window] = [focus, anchor].map(page_text);
      if (!focus_window || !anchor_window) return undefined;
      const converted_in = (text_window) => {
        const [anchor_rank, focus_rank] = [anchor, focus].map(({ node, offset }) => text_window.rank_at(node, offset));
        return anchor_rank === undefined || focus_rank === undefined ? undefined : convert(text_window.text, anchor_rank, focus_rank);
      };
      const at_anchor = converted_in(anchor_window);
      const at_focus = converted_in(focus_window);
      return at_anchor && at_focus && [anchor_window.point_at(at_anchor.anchor), focus_window.point_at(at_focus.focus)];
    }

    // The carets before a selection's two end characters, or undefined where the page has no text window for them.
    function caret_ends_of(page_text, selection) {
      return convert_ends(page_text, anchor_of(selection), focus_of_selection(selection), (text, anchor, focus) => {
        const cursor = cursor_of_boundaries(text, anchor, focus);
        return { anchor: cursor.anchor, focus: cursor.caret };
      });
    }

    // An end outside the window keeps its infinite rank, so it stays before or after every character.
    const clamp_index = (text, index) => (index === Infinity ? index : Math.min(index, text.length - 1));
    const same_ends = (selection, ends) => !!ends && selection.anchorNode === ends.anchor.node && selection.anchorOffset === ends.anchor.offset && selection.focusNode === ends.focus.node && selection.focusOffset === ends.focus.offset;

    // Charwise visual mode keeps the carets of its two end characters, as line visual mode does, and paints the selection from them. A selection the module did not paint (a drag, a find, a mode just started) gives new carets.
    function sync_visual_ends(record, selection, page_text) {
      if (record.mode !== "visual" || same_ends(selection, record.painted)) return;
      [record.anchor, record.focus] = caret_ends_of(page_text, selection) ?? [];
      record.painted = undefined;
      // New ends, from a drag or a find, start a new column for j and k.
      record.goal_x = undefined;
    }

    // Line visual mode paints whole lines from its carets, and charwise visual mode both end characters.
    function paint_ends(record, selection, page_text) {
      if (record.mode === "visual_line") return extend_to_lines(selection);
      const [anchor, focus] = selection_ends_of(page_text, record.anchor, record.focus);
      selection.setBaseAndExtent(anchor.node, anchor.offset, focus.node, focus.offset);
      record.painted = { anchor, focus };
    }

    // Charwise visual mode that ends in caret mode leaves the caret on its caret's character, as the web page does. Line visual mode keeps the focus end of its lines.
    function collapse_to_caret(record, selection, page_text) {
      sync_visual_ends(record, selection, page_text);
      const caret = record.mode === "visual" && record.focus ? record.focus : { node: selection.focusNode, offset: selection.focusOffset };
      selection.collapse(caret.node, caret.offset);
      record.anchor = record.focus = record.painted = undefined;
    }

    // V to v the other way: the stored carets become a selection that takes both end characters.
    function selection_ends_of(page_text, anchor_caret, focus_caret) {
      const ends = convert_ends(page_text, anchor_caret, focus_caret, (text, anchor, focus) => boundaries_of_cursor(text, { anchor: clamp_index(text, anchor), caret: clamp_index(text, focus) }));
      return ends ?? [anchor_caret, focus_caret];
    }

    // Takes whole lines from the anchor's line to the focus's line, the focus end staying the focus end.
    function extend_to_lines(selection) {
      const { anchorNode, anchorOffset, focusNode, focusOffset } = selection;
      const backward = anchorNode === focusNode ? anchorOffset > focusOffset : (anchorNode.compareDocumentPosition(focusNode) & 2) !== 0;
      const line_end_of = (node, offset, direction) => {
        selection.collapse(node, offset);
        selection.modify("move", direction, "lineboundary");
        return { node: selection.focusNode, offset: selection.focusOffset };
      };
      const anchor = line_end_of(anchorNode, anchorOffset, backward ? "forward" : "backward");
      const focus = line_end_of(focusNode, focusOffset, backward ? "backward" : "forward");
      selection.setBaseAndExtent(anchor.node, anchor.offset, focus.node, focus.offset);
    }

    function swap_ends(record) {
      const selection = record.doc.defaultView.getSelection();
      if (selection.rangeCount === 0) return;
      const page_text = text_window_once(record);
      sync_visual_ends(record, selection, page_text);
      if (record.anchor && record.focus) {
        [record.anchor, record.focus] = [record.focus, record.anchor];
        selection.setBaseAndExtent(record.anchor.node, record.anchor.offset, record.focus.node, record.focus.offset);
        paint_ends(record, selection, page_text);
        return;
      }
      selection.setBaseAndExtent(selection.focusNode, selection.focusOffset, selection.anchorNode, selection.anchorOffset);
    }

    // The web page rule for unbound keys in a caret mode (`cancels_unbound_key` in src/content/key_flow.ts): a reading mode keeps site shortcuts away from the caret. The copy keeps the module free of the key layer's imports, and test/browser_module/visual.test.ts holds the two to the same answers.
    // Focus moves, function keys, page scrolls and Escape reach the page, and so does every chord. The arrow keys are Firefox's own caret moves here, so they pass too.
    const KEYS_PAST_READING_MODES = /^<(?:S-)?(?:Tab|F\d+|PageUp|PageDown|Home|End|Escape|ArrowLeft|ArrowRight|ArrowUp|ArrowDown)>$/;
    const is_chord = (token) => /^<[ACM][ACMS]*-/.test(token);
    const cancels_in_reading_mode = (token) => typeof token === "string" && !is_chord(token) && !KEYS_PAST_READING_MODES.test(token);

    // ---- The key tables. A table maps key tokens (joined by one space) to an op, and its prefixes are the first tokens of its two-token rows.

    // A copy of CARET_KEY_OPS and CARET_KEY_MODES in src/shared/browser_module_protocol.ts. MAX_CARET_KEY_ROWS equals MAX_HELLO_KEY_ROWS there, which the extension sends to a module whose hello says `caret_keys`. test/browser_module/visual.test.ts keeps them equal.
    const CARET_KEY_OPS = ["char_back", "char_forward", "line_up", "line_down", "word_back", "word_forward", "line_start", "line_end", "text_start", "text_end", "swap", "yank", "to_caret", "to_visual", "to_visual_line", "big_word_back", "big_word_forward", "word_end_back", "word_end_forward", "big_word_end_back", "big_word_end_forward", "line_first", "find_char_forward", "find_char_back", "find_till_forward", "find_till_back", "find_repeat", "find_repeat_back", "object_word", "object_word_inner", "object_sentence", "object_sentence_inner", "which_key", "ask_summarize", "ask_explain", "ask_quiz", "ask_proofread", "menu"];
    const CARET_KEY_MODES = ["caret", "visual", "visual_line"];
    const MAX_CARET_KEY_ROWS = 64;
    const MAX_KEY_TOKENS = 2;
    const KEY_TOKEN = /^[^\s\p{Cc}\p{Cf}]{1,24}$/u;
    const ARROW_KEY = /^<(?:S-)?Arrow(?:Left|Right|Up|Down)>$/;
    // is_reserved_caret_key in the protocol: no row takes an arrow, and none takes Escape, which the module always runs itself (a visual mode goes to caret mode, caret mode ends, a waiting find only loses the wait).
    const is_reserved_key = (key) => ARROW_KEY.test(key) || key === "<Escape>";
    const is_record = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

    // The table of a module whose DesertFox sends none, the default keymap's keys.
    const MOVE_ROWS = [["h", "char_back"], ["l", "char_forward"], ["j", "line_down"], ["k", "line_up"], ["w", "word_forward"], ["b", "word_back"], ["W", "big_word_forward"], ["B", "big_word_back"], ["e", "word_end_forward"], ["E", "big_word_end_forward"], ["g e", "word_end_back"], ["g E", "big_word_end_back"], ["0", "line_start"], ["^", "line_first"], ["$", "line_end"], ["g g", "text_start"], ["G", "text_end"], ["f", "find_char_forward"], ["t", "find_till_forward"], ["F", "find_char_back"], ["T", "find_till_back"], [";", "find_repeat"], [",", "find_repeat_back"]];
    const CARET_ROWS = [...MOVE_ROWS, ["v", "to_visual"], ["V", "to_visual_line"]];
    const VISUAL_ROWS = [...MOVE_ROWS, ["o", "swap"], ["y", "yank"], ["m", "menu"], ["a w", "object_word"], ["i w", "object_word_inner"], ["a s", "object_sentence"], ["i s", "object_sentence_inner"]];
    const fixed_table_of = (pairs) => table_of(pairs.map(([keys, op]) => ({ keys: keys.split(" "), op })));
    const FIXED_TABLES = { caret: fixed_table_of(CARET_ROWS), visual: fixed_table_of([...VISUAL_ROWS, ["V", "to_visual_line"]]), visual_line: fixed_table_of([...VISUAL_ROWS, ["v", "to_visual"], ["V", "to_caret"]]) };

    // caret_keys_of in the protocol: the rows came from the extension, so each is checked again here. A bad table is undefined, and its mode keeps the fixed table. A row with an op this file does not know, or with a reserved key, is skipped.
    function table_of(rows) {
      if (!Array.isArray(rows) || rows.length > MAX_CARET_KEY_ROWS) return undefined;
      const ops = new Map();
      const prefixes = new Set();
      for (const row of rows) {
        const keys = is_record(row) && Array.isArray(row.keys) ? row.keys : [];
        if (!is_record(row) || typeof row.op !== "string" || keys.length === 0 || keys.length > MAX_KEY_TOKENS || !keys.every((key) => typeof key === "string" && KEY_TOKEN.test(key))) return undefined;
        if (!CARET_KEY_OPS.includes(row.op) || keys.some(is_reserved_key)) continue;
        const joined = keys.join(" ");
        // One row that begins another would hide it.
        if (ops.has(joined) || prefixes.has(joined) || (keys.length > 1 && ops.has(keys[0]))) return undefined;
        if (keys.length > 1) prefixes.add(keys[0]);
        ops.set(joined, row.op);
      }
      return { ops, prefixes };
    }

    // The tables of the state's `caret_keys`, per mode. A mode with none, or a bad one, keeps the fixed table.
    function read_caret_keys(value) {
      const tables = new Map();
      if (!is_record(value)) return tables;
      for (const mode of CARET_KEY_MODES) {
        const table = value[mode] === undefined ? undefined : table_of(value[mode]);
        if (table) tables.set(mode, table);
      }
      return tables;
    }

    let user_tables = new Map();
    const table_for = (mode) => user_tables.get(mode) ?? FIXED_TABLES[mode];

    // The last f t F T search of each tab, for ; and ,. It holds while the page does, across modes, as the web page's does, and a new page in the tab starts with none.
    const last_finds = new WeakMap();
    const last_find_of = (browser) => {
      const kept = last_finds.get(browser);
      return kept?.inner_window_id === browser.innerWindowID ? kept.find : undefined;
    };

    // f takes its count as the match to go to, in one step, and ; takes it as that many repeats. A repeat skips the match a till find stopped next to, so `t x ;` goes on. Where the page has no text window the caret stays: Firefox has no find of its own to fall back to. A page over the cap is searched as far as its window around the caret.
    function run_find(record, op, count, char) {
      const reverses = FIND_REPEATS.get(op);
      if (reverses === undefined) {
        const search = { char, ...FIND_CHAR_OPS.get(op) };
        last_finds.set(record.browser, { inner_window_id: record.browser.innerWindowID, find: search });
        return move(record, op, 1, { unit: "find", find: search, count, again: false });
      }
      const last = last_find_of(record.browser);
      if (last) move(record, op, count, { unit: "find", find: repeated_find(last, reverses), count: 1, again: true });
    }

    // A text object leaves line visual mode for charwise visual mode first, as on the web page. The count goes to `select_object`, which picks once and grows the rest, as vim does, and keeps what it took at the line's end. A page with no text window, a caret it cannot place or a line over MAX_OBJECT_LINE_CHARS changes nothing.
    function run_object(record, op, count) {
      const selection = record.doc.defaultView.getSelection();
      const page_text = text_window_once(record);
      if (selection.rangeCount === 0) return;
      if (record.mode === "visual_line") {
        // A caret the window cannot place (a shadow tree), or a caret on a line over the cap, refuses here, before the switch, so line visual mode and its selection stay.
        const carets = record.anchor && record.focus ? [record.anchor, record.focus] : [anchor_of(selection), focus_of_selection(selection)];
        const text_window = page_text(carets[1]);
        const [anchor_rank, focus_rank] = carets.map(({ node, offset }) => text_window?.rank_at(node, offset));
        if (anchor_rank === undefined || focus_rank === undefined) return;
        if (!has_object_line(text_window, caret_of_boundary(text_window.text, focus_rank))) return;
        switch_mode(record, "visual", page_text);
      }
      sync_visual_ends(record, selection, page_text);
      if (!(record.anchor && record.focus)) return;
      const text_window = page_text(record.focus);
      const [anchor, caret] = [record.anchor, record.focus].map(({ node, offset }) => text_window?.rank_at(node, offset));
      if (anchor === undefined || caret === undefined) return;
      const { text } = text_window;
      const at = clamp_index(text, caret);
      const cursor = has_object_line(text_window, at) ? select_object(text, { anchor: clamp_index(text, anchor), caret: at }, TEXT_OBJECTS.get(op), count) : undefined;
      if (!cursor) return;
      // An anchor outside the window stays where it is.
      if (Number.isFinite(cursor.anchor)) record.anchor = text_window.point_at(cursor.anchor);
      record.focus = text_window.point_at(cursor.caret);
      paint_ends(record, selection, page_text);
      show_focus(record.doc, selection);
    }

    // An object takes the whole line, so a line that goes on outside the window has none either.
    const has_object_line = (text_window, index) => !text_window.cuts_line_at(index) && line_length_at(text_window.text, index) <= MAX_OBJECT_LINE_CHARS;

    function line_length_at(text, index) {
      const line_start = text.lastIndexOf("\n", index - 1) + 1;
      const line_end = text.indexOf("\n", index);
      return (line_end < 0 ? text.length : line_end) - line_start;
    }

    // `char` is the key typed after a find row, for a find op only.
    function run_op(record, op, count, char) {
      if (op !== "line_up" && op !== "line_down") record.goal_x = undefined;
      if (FIND_CHAR_OPS.has(op) || FIND_REPEATS.has(op)) run_find(record, op, count, char);
      else if (op === "swap") swap_ends(record);
      else if (op === "yank") yank(record);
      else if (op === "menu") open_menu(record);
      else if (ASK_PROMPTS.has(op)) ask_chat(record, ASK_PROMPTS.get(op));
      else if (TEXT_OBJECTS.has(op)) run_object(record, op, count);
      else if (MODE_SWITCHES.has(op)) switch_mode(record, MODE_SWITCHES.get(op));
      else move(record, op, count);
    }

    // The character a find row waits for: one code point, or a space for <Space>, as the web page's key matcher reads it. Any other key is no character. A copy of `captured_char_of` in src/shared/browser_module_scope.ts, which the bundle leaves out for its imports.
    const captured_char_of = (token) => (token === "<Space>" ? " " : [...token].length === 1 ? token : undefined);

    // A count, a half-typed prefix and a find waiting for its character sit on the record, so they end with the mode. A prefix and then a key that ends no row drops the prefix, and the key counts on its own. A find and then a key that is no character drops the find, its count too, and the key counts on its own.
    function claim_key({ window: win, browser, document, token, event }) {
      const record = modes.get(win);
      if (!record || record.browser !== browser || (document !== record.doc && document !== record.top_doc)) return false;
      // Escape is on_key's, which also tells a find that waits for its character from a plain Escape: this claim runs first and would clear that wait.
      if (token === "<Escape>") return false;
      const table = table_for(record.mode);
      const typed = record.typed;
      const pending = typed.pending;
      typed.pending = undefined;
      const char = pending && captured_char_of(token);
      // The find records once, with its character, so a replay sends the two keys together. It reports with the find key's event, so a held f, whose first repeat is the character, still records as a first press.
      if (char !== undefined) return take(() => {
        run_op(record, pending.op, Math.max(1, pending.count), char);
        core.macro_report?.(win, browser, record.mode, [...pending.keys, token], pending.count, pending.event);
      });
      const prefix = typed.prefix;
      typed.prefix = undefined;
      const after_prefix = prefix === undefined ? undefined : table.ops.get(`${prefix} ${token}`);
      if (after_prefix === undefined) {
        if (/^[1-9]$/.test(token) || (token === "0" && typed.count > 0)) {
          typed.count = Math.min(MAX_COUNT, typed.count * 10 + Number(token));
          return true;
        }
        if (ARROW_KEY.test(token)) return false;
        if (table.prefixes.has(token)) {
          typed.prefix = token;
          return true;
        }
      }
      const typed_count = typed.count;
      const count = Math.max(1, typed_count);
      typed.count = 0;
      const op = after_prefix ?? table.ops.get(token);
      // With no list to draw, the key goes on as an unbound one.
      if (op === "which_key" && core.show_root_list?.(win, `keymap:${record.mode}`) === true) return true;
      if (op === undefined || op === "which_key" || (record.mode === "caret" && VISUAL_ONLY_OPS.has(op))) return cancels_in_reading_mode(token);
      if (FIND_CHAR_OPS.has(op)) {
        typed.pending = { op, keys: after_prefix === undefined ? [token] : [prefix, token], count: typed_count, event };
        return true;
      }
      // The row is reported by the mode the key was typed in (`v` in caret mode is a caret row), and only when its op ran: a row that ends the mode in an error records nothing.
      const typed_in = record.mode;
      return take(() => {
        run_op(record, op, count);
        core.macro_report?.(win, browser, typed_in, after_prefix === undefined ? [token] : [prefix, token], typed_count, event);
      });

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

    // The tab or window can close before the mode ends, and a gone tab has no id to report.
    function report(record, mode) {
      if (!record.tab.parentNode || record.win.closed) return;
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
      core.leave_mode?.(win, MODE_OWNER);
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

    // Escape goes no further. In caret mode it ends the mode, in a visual mode it goes to caret mode, as on a web page, and in each mode a find waiting for its character only loses the wait. A key the core or the page already used, such as an Escape that left a field, leaves the mode as it is.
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
      const typed = record.typed;
      const find_waiting = typed.pending !== undefined;
      typed.count = 0;
      typed.prefix = undefined;
      typed.pending = undefined;
      if (find_waiting) return;
      if (record.mode === "caret") {
        leave(win);
        core.macro_report?.(win, record.browser, "caret", ["<Escape>"], 0, event);
      } else {
        switch_mode(record, "caret");
      }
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
      // v and gV over a drag: start visual mode on it, as a web page does. A collapsed selection (a click) stays caret.
      const asked_to_keep_selection = mode === "caret" && context.args?.keep === 1;
      if (asked_to_keep_selection && !given) {
        const selection = doc.defaultView.getSelection();
        if (selection.rangeCount > 0 && !selection.isCollapsed) mode = "visual";
      }
      const record = { win, browser, tab, mode, doc, top_doc, undo: [], typed: { count: 0, prefix: undefined, pending: undefined } };
      modes.set(win, record);
      // Another feature's mode of the window (the media mode) ends here, and a later one ends this.
      core.enter_mode?.(win, MODE_OWNER, () => leave(win), { holds_keys_of: browser });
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
        if (mode === "caret") {
          if (!(given && caret_at_first_text(doc, given))) start_caret_on_text(record);
        } else {
          const started = {};
          if (!select_for_visual(doc, given, mode === "visual_line", started)) return void leave(win);
          if (mode === "visual_line" && started.caret) record.anchor = record.focus = started.caret;
        }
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
    // A macro replay runs a row of the mode the window is in now, through the same op table as a typed key. The extension sends one candidate row per mode, and a row of another mode stops the replay. Escape is the mode's own and not a row.
    core.define_mode_replay?.(MODE_OWNER, {
      modes: CARET_KEY_MODES,
      run({ window: win, browser, rows, count }) {
        const record = modes.get(win);
        const [first_mode] = rows.keys();
        const name_of = (mode) => mode.replace("_", " ");
        if (!record || record.browser !== browser) return { ok: false, error: `Not in ${name_of(first_mode)} mode` };
        const row = rows.get(record.mode);
        if (row === undefined) return { ok: false, error: `Not in ${name_of(first_mode)} mode` };
        const keys = row.join(" ");
        record.typed.count = 0;
        record.typed.prefix = undefined;
        record.typed.pending = undefined;
        if (keys === "<Escape>") {
          leave(win, { drop_selection: true });
          return { ok: true };
        }
        const table = table_for(record.mode);
        // A find row comes with the character typed after it as its last key.
        const find_op = row.length > 1 ? table.ops.get(row.slice(0, -1).join(" ")) : undefined;
        const char = FIND_CHAR_OPS.has(find_op) ? captured_char_of(row.at(-1)) : undefined;
        const op = char === undefined ? table.ops.get(keys) : find_op;
        if (op === undefined || op === "which_key" || (record.mode === "caret" && VISUAL_ONLY_OPS.has(op)) || (FIND_CHAR_OPS.has(op) && char === undefined)) return { ok: false, error: "The keys do not run here" };
        try {
          run_op(record, op, Math.min(MAX_COUNT, Math.max(1, count)), char);
        } catch (error) {
          core.log_once(`visual mode ended after an error: ${error}`);
          leave(win);
          return { ok: false, error: "The step did not run" };
        }
        return { ok: true };
      },
    });
    core.define_command("mode.caret", { args: { keep: { type: "optional_int" } }, run: (context) => run_mode(context, "caret") });
    core.define_command("mode.visual", { args: { line: { type: "optional_int" } }, run: (context) => run_mode(context, context.args.line === 1 ? "visual_line" : "visual") });

    // A new DesertFox, the setting off, the consent setting or the toolbar switch off, and the module shutting down end the modes. None of them sends a key.
    // A new DesertFox writes its own tables, so the last one's go.
    core.on_hello(() => {
      user_tables = new Map();
      leave_all();
    });
    // The extension rewrites the whole state on each sync and on each `visual.report`, so this copy catches up with a keymap change by the time a mode has started.
    core.watch_session([STATE_KEY], (_key, state) => {
      user_tables = read_caret_keys(state?.caret_keys);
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
    core.set_hello_flag("visual", true);
  }
})(globalThis);
