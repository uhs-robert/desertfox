// Generated from browser_module/sources/visual.js by tools/build_browser_module.ts (just browser-module). Do not edit: change the source and build again.
"use strict";
(() => {
  // src/shared/text_motion.ts
  var CLASS_RUNS = [];
  var run_numbers = "ou 2 9 2 cz 2a 16 2 1h 2 2 2 3 2 1c i o 2 f 2 4 2 23 1e 2v 2 18 5u gn i b 2 w4 2 2j 2 b i 4p 6a 14 1e 20 2 5h 2a 4s 2 h2 36 lh i 19 i 27 y 20 i 4e 3m 10 4i 1ky 182 1 6s 1 91 c naq 1 35i 1 1vm 1s 1e x i sj 1ki aq du w 16f 1 16g e9 9khl 2dd 3tx6 6l9 6bd fz i 6p qa 45 6q b 2q r 2a r 4i 157f 7aq c1 cmq 4qp vle 16p eneh x 1i49 cm9 6pl".split(" ").map((number) => parseInt(number, 36));
  for (let at = 0, last = 0; at < run_numbers.length; at += 2) {
    const first = last + run_numbers[at];
    last = first + (run_numbers[at + 1] >> 4);
    CLASS_RUNS.push([first, last, run_numbers[at + 1] & 15]);
  }
  var char_width = (text, index) => text.codePointAt(index) > 65535 ? 2 : 1;
  var char_start = (text, index) => index > 0 && text.codePointAt(index - 1) > 65535 ? index - 1 : index;
  var is_mark_at = (text, index) => text[index - 1] !== "\n" && new RegExp("^\\p{M}", "u").test(text.slice(index, index + 2));
  var marks_of;
  var base_start = (text, index) => {
    if (marks_of?.text === text && index > marks_of.start && index < marks_of.end) return marks_of.start;
    let start = char_start(text, index);
    while (start > 0 && is_mark_at(text, start)) start = char_start(text, start - 1);
    if (start < index) marks_of = { text, start, end: after_base(text, start) };
    return start;
  };
  var after_base = (text, index) => {
    let at = index + char_width(text, index);
    while (is_mark_at(text, at)) at += char_width(text, at);
    return at;
  };
  var char_class = (text, index, big) => {
    const code = text.codePointAt(base_start(text, index));
    if (code === void 0) return 1;
    const char = String.fromCodePoint(code);
    if (char === "\n") return -1;
    if (/[\t-\r \xa0\u1680\u2000-\u200b\u2028\u2029\u202f\u205f\u3000]/.test(char)) return 0;
    if (big) return 1;
    if (code < 256) return /[\w\xb5\xc0-\xff]/.test(char) ? 1 : 2;
    if (new RegExp("\\p{Emoji}", "u").test(char)) return 3;
    return CLASS_RUNS.find(([first, last]) => code >= first && code <= last)?.[2] ?? 1;
  };
  var line_start_of = (text, index) => index <= 0 ? 0 : text.lastIndexOf("\n", index - 1) + 1;
  var line_end_of = (text, index) => {
    const newline = text.indexOf("\n", index);
    const end = newline < 0 ? text.length : newline;
    return Math.max(end - 1, line_start_of(text, index));
  };
  var first_non_blank_of = (text, index) => {
    const end = line_end_of(text, index);
    let at = line_start_of(text, index);
    while (at < end && char_class(text, at, false) === 0) at++;
    return at;
  };
  var is_empty_line = (text, index) => text[index] === "\n" && (index === 0 || text[index - 1] === "\n");
  var is_gap = (text, index, big) => char_class(text, index, big) === 0 || text[index] === "\n" && !is_empty_line(text, index);
  function word_forward(text, from, big) {
    let index = from;
    const own = char_class(text, index, big);
    if (own > 0) while (index < text.length && char_class(text, index, big) === own) index++;
    else if (own < 0) index++;
    while (index < text.length && is_gap(text, index, big)) index++;
    return base_start(text, Math.min(index, text.length - 1));
  }
  function word_back(text, from, big) {
    let index = Math.max(from - 1, 0);
    while (index > 0 && is_gap(text, index, big)) index--;
    if (is_empty_line(text, index)) return index;
    const own = char_class(text, index, big);
    while (index > 0 && char_class(text, index - 1, big) === own) index--;
    return index;
  }
  function word_end_forward(text, from, big) {
    let index = after_base(text, from);
    while (index < text.length && char_class(text, index, big) <= 0) index++;
    if (index >= text.length) return base_start(text, text.length - 1);
    const own = char_class(text, index, big);
    while (index + 1 < text.length && char_class(text, index + 1, big) === own) index++;
    return base_start(text, index);
  }
  function word_end_back(text, from, big) {
    let index = from;
    const own = char_class(text, index, big);
    if (own > 0) while (index > 0 && char_class(text, index, big) === own) index--;
    else if (index > 0) index--;
    while (index > 0 && char_class(text, index, big) <= 0 && !is_empty_line(text, index)) index--;
    return base_start(text, index);
  }
  function move_once(text, from, motion) {
    if (text.length === 0) return 0;
    const forward = motion.direction === "forward";
    switch (motion.unit) {
      case "char": {
        const next = from + (forward ? 1 : -1);
        return next >= 0 && next < text.length && text[next] !== "\n" && text[from] !== "\n" ? next : from;
      }
      case "word":
        return forward ? word_forward(text, from, motion.big) : word_back(text, from, motion.big);
      case "word_end":
        return forward ? word_end_forward(text, from, motion.big) : word_end_back(text, from, motion.big);
      case "start":
        return first_non_blank_of(text, 0);
      case "end":
        return first_non_blank_of(text, text.length - 1);
    }
  }
  function till_stop(text, match, step) {
    const stop = match - step;
    if (text[stop] !== "\n") return stop;
    return step > 0 ? Math.max(stop - 1, 0) : match;
  }
  function find_char_hit(text, from, find, count, again = false) {
    const step = find.direction === "forward" ? 1 : -1;
    let remaining = count;
    for (let at = from + step; at >= 0 && at < text.length; at += step) {
      if (!text.startsWith(find.char, at)) continue;
      const caret = find.till ? till_stop(text, at, step) : at;
      if (again && caret === from) continue;
      if (--remaining === 0) return { caret, match: at };
    }
    return void 0;
  }
  var repeated_find = (last, back) => ({ ...last, direction: back === (last.direction === "back") ? "forward" : "back" });

  // src/shared/text_object.ts
  function word_units(line, offset) {
    const units = [];
    for (let at = 0; at < line.length; ) {
      const kind = char_class(line, at, false);
      let end = at + 1;
      while (end < line.length && char_class(line, end, false) === kind) end++;
      units.push({ from: offset + at, to: offset + end, blank: kind === 0 });
      at = end;
    }
    return units;
  }
  function sentence_units(line, offset) {
    const units = [];
    for (const { index, segment } of new Intl.Segmenter(void 0, { granularity: "sentence" }).segment(line)) {
      const lead = segment.length - segment.trimStart().length;
      const body_end = segment.trimEnd().length;
      const parts = [
        { from: 0, to: lead, blank: true },
        { from: lead, to: body_end, blank: false },
        { from: Math.max(body_end, lead), to: segment.length, blank: true }
      ];
      for (const part of parts) if (part.to > part.from) units.push({ from: offset + index + part.from, to: offset + index + part.to, blank: part.blank });
    }
    return units;
  }
  function around_end(units, at) {
    const next = units[at + 1];
    return (next && (units[at].blank || next.blank) ? next : units[at]).to - 1;
  }
  function pick(units, index, scope) {
    const at = units.findIndex((unit2) => index >= unit2.from && index < unit2.to);
    const unit = units[at];
    if (scope === "inner") return { anchor: unit.from, caret: unit.to - 1 };
    return { anchor: unit.from, caret: around_end(units, at) };
  }
  function grow(units, cursor, scope) {
    const first = Math.min(cursor.anchor, cursor.caret);
    const next = Math.max(cursor.anchor, cursor.caret) + 1;
    const at = units.findIndex((unit) => next >= unit.from && next < unit.to);
    if (at < 0) return void 0;
    return { anchor: first, caret: scope === "inner" ? units[at].to - 1 : around_end(units, at) };
  }
  function with_leading_blank(units, selected, indent_start) {
    const first = Math.min(selected.anchor, selected.caret);
    const last = Math.max(selected.anchor, selected.caret);
    const end_unit = units.find((unit) => last >= unit.from && last < unit.to);
    const before = units[units.findIndex((unit) => first >= unit.from && first < unit.to) - 1];
    if (end_unit.blank || !before?.blank || before.from <= indent_start) return selected;
    return { anchor: before.from, caret: last };
  }
  function select_object(text, cursor, { object, scope }, count = 1) {
    const reach = Math.max(cursor.anchor, cursor.caret);
    if (text[cursor.caret] === "\n" || cursor.anchor !== cursor.caret && text[reach + 1] === "\n") return void 0;
    const start = text.lastIndexOf("\n", cursor.caret - 1) + 1;
    const newline = text.indexOf("\n", cursor.caret);
    const line = text.slice(start, newline < 0 ? text.length : newline);
    const units = (object === "word" ? word_units : sentence_units)(line, start);
    const fresh = cursor.anchor === cursor.caret;
    let selected = fresh ? pick(units, cursor.caret, scope) : grow(units, cursor, scope);
    for (let step = 1; step < count && selected; step++) {
      const grown = grow(units, selected, scope);
      if (!grown) break;
      selected = grown;
    }
    return selected && fresh && scope === "around" ? with_leading_blank(units, selected, object === "word" ? start : -1) : selected;
  }

  // browser_module/sources/visual_text.js
  var SHOW_ALL = 4294967295;
  var ELEMENT_NODE = 1;
  var TEXT_NODE = 3;
  var MAX_WINDOW_CHARS = 2e5;
  var MAX_READ_CHARS = 2 * MAX_WINDOW_CHARS;
  var WINDOW_REACH = 1e4;
  var SKIPPED_TAGS = /* @__PURE__ */ new Set(["script", "style", "noscript", "template", "textarea", "input", "select", "head"]);
  var KEEPS_BLANKS = /^(pre|pre-wrap|break-spaces)$/;
  var KEEPS_NEWLINES = /^(pre|pre-wrap|pre-line|break-spaces)$/;
  var root_of = (doc) => doc.body ?? doc.documentElement;
  var hides_subtree = (view, element) => SKIPPED_TAGS.has(element.localName) || !element.checkVisibility() && view.getComputedStyle(element).display === "none";
  function text_window_of(doc, on_over_cap = () => {
  }) {
    return root_of(doc) ? read_window(doc, { on_over_cap }) : void 0;
  }
  function text_window_around(doc, node, offset) {
    const root = root_of(doc);
    if (!root?.contains(node)) return void 0;
    const { start, spent } = walk_back(doc.defaultView, root, node, offset);
    return read_window(doc, { start, budget: spent + WINDOW_REACH, center: { node, offset } });
  }
  var walk_cost = (node) => 1 + (node.nodeType === TEXT_NODE ? node.length : 0);
  function walk_back(view, root, node, offset) {
    const deepest_last = (from) => {
      let at2 = from;
      while (at2.lastChild && !hides_subtree(view, at2)) at2 = at2.lastChild;
      return at2;
    };
    const step_back = (from) => from.previousSibling ? deepest_last(from.previousSibling) : from.parentNode;
    let spent = 0;
    let at;
    if (node.nodeType === TEXT_NODE) {
      if (offset >= WINDOW_REACH) return { start: { node, offset: offset - WINDOW_REACH }, spent: WINDOW_REACH };
      spent = 1 + offset;
      at = step_back(node);
    } else at = offset > 0 && node.childNodes[offset - 1] ? deepest_last(node.childNodes[offset - 1]) : node;
    for (; at && at !== root; at = step_back(at)) {
      const left = WINDOW_REACH - spent;
      const cost = walk_cost(at);
      if (cost < left) spent += cost;
      else return { start: { node: at, offset: at.nodeType === TEXT_NODE ? Math.max(0, at.length - left) : 0 }, spent: WINDOW_REACH };
    }
    return { start: void 0, spent };
  }
  function read_window(doc, { on_over_cap = () => {
  }, start, budget = Infinity, center }) {
    const view = doc.defaultView;
    const root = root_of(doc);
    const chars = [];
    const nodes = [];
    const offsets = [];
    const block_of = /* @__PURE__ */ new Map();
    const shown_of = /* @__PURE__ */ new Map();
    let last_block;
    let read = 0;
    const push = (char, node, offset) => {
      chars.push(char);
      nodes.push(node);
      offsets.push(offset);
    };
    const drop_blank = () => {
      if (chars.at(-1) === " ") for (const list of [chars, nodes, offsets]) list.pop();
    };
    const end_line = () => {
      drop_blank();
      if (chars.length > 0 && chars.at(-1) !== "\n") push("\n", nodes.at(-1), offsets.at(-1) + 1);
    };
    const style_of = (element) => view.getComputedStyle(element);
    const is_inline = (element) => /^(inline|contents)/.test(style_of(element).display);
    const block_ancestor = (element) => {
      if (!block_of.has(element)) block_of.set(element, element === root || !element.parentElement || !is_inline(element) ? element : block_ancestor(element.parentElement));
      return block_of.get(element);
    };
    const box_of = (element) => style_of(element).display === "contents" && element.parentElement ? box_of(element.parentElement) : element;
    const shows = (element) => {
      if (!shown_of.has(element)) shown_of.set(element, style_of(element).visibility === "visible" && box_of(element).checkVisibility());
      return shown_of.get(element);
    };
    const enter_block_of = (element) => {
      const block = block_ancestor(element);
      if (last_block !== void 0 && block !== last_block) end_line();
      last_block = block;
    };
    const walker = doc.createTreeWalker(root, SHOW_ALL);
    const past_subtree = () => {
      for (; ; ) {
        const next = walker.nextSibling();
        if (next) return next;
        if (!walker.parentNode()) return null;
      }
    };
    const over_cap = () => void on_over_cap();
    if (start) walker.currentNode = start.node;
    let stop;
    let spent = 0;
    let skip_subtree = false;
    for (let node = start?.node ?? walker.nextNode(); node && !stop; node = skip_subtree ? past_subtree() : walker.nextNode()) {
      skip_subtree = false;
      if (spent >= budget) {
        stop = { node, offset: 0 };
        break;
      }
      if (chars.length > MAX_WINDOW_CHARS) return over_cap();
      const read_from = node === start?.node ? start.offset : 0;
      const read_limit = read_from + budget - spent;
      spent += walk_cost(node) - read_from;
      if (node.nodeType !== TEXT_NODE && node.nodeType !== ELEMENT_NODE) continue;
      if (node.nodeType !== TEXT_NODE) {
        if (hides_subtree(view, node)) {
          skip_subtree = true;
          continue;
        }
        if (node.localName === "br" && shows(node)) {
          enter_block_of(node);
          drop_blank();
          push("\n", node, 0);
        }
        continue;
      }
      const parent = node.parentElement;
      const read_to = Math.min(node.length, read_limit);
      if (read_to < node.length) stop = { node, offset: read_to };
      if (!parent || read_to === read_from || !shows(parent)) continue;
      read += read_to - read_from;
      if (read > MAX_READ_CHARS) return over_cap();
      const data = node.substringData(read_from, read_to - read_from);
      const white_space = style_of(parent).whiteSpace;
      const keeps_blanks = KEEPS_BLANKS.test(white_space);
      const keeps_newlines = KEEPS_NEWLINES.test(white_space);
      if (!keeps_blanks && !/\S/.test(data) && !(keeps_newlines && data.includes("\n"))) {
        if (chars.length > 0 && chars.at(-1) !== " " && chars.at(-1) !== "\n" && block_ancestor(parent) === last_block) push(" ", node, read_from);
        continue;
      }
      enter_block_of(parent);
      for (let at = 0; at < data.length; at++) {
        const char = data[at];
        const offset = read_from + at;
        if (char === "\n" && keeps_newlines) {
          if (!keeps_blanks) drop_blank();
          push("\n", node, offset);
        } else if (/\s/.test(char) && !keeps_blanks) {
          if (chars.length > 0 && chars.at(-1) !== " " && chars.at(-1) !== "\n") push(" ", node, offset);
        } else push(char, node, offset);
      }
    }
    const index_of = (node, offset) => {
      const range = doc.createRange();
      let low = 0;
      let high = chars.length;
      range.setStart(node, offset);
      range.collapse(true);
      while (low < high) {
        const middle = low + high >> 1;
        if (range.comparePoint(nodes[middle], offsets[middle]) >= 0) high = middle;
        else low = middle + 1;
      }
      return low;
    };
    const point_of = (index) => ({ node: nodes[index], offset: offsets[index] });
    let before = start;
    let after = stop;
    let cuts_start = start !== void 0;
    let cuts_end = stop !== void 0;
    let center_index = -1;
    if (center) {
      center_index = index_of(center.node, center.offset);
      const has_text = (from, to) => chars.slice(from, to).some((char) => /\S/.test(char));
      const center_line_end = chars.indexOf("\n", center_index);
      const last_break = chars.lastIndexOf("\n");
      if (cuts_end && center_line_end >= 0 && has_text(center_line_end, last_break)) {
        after = point_of(last_break);
        for (const list of [chars, nodes, offsets]) list.length = last_break;
        cuts_end = false;
      }
      const first_break = chars.indexOf("\n");
      const center_line_start = chars.slice(0, center_index).lastIndexOf("\n") + 1;
      if (cuts_start && first_break >= 0 && has_text(first_break, center_line_start)) {
        before = point_of(first_break);
        for (const list of [chars, nodes, offsets]) list.splice(0, first_break + 1);
        center_index -= first_break + 1;
        cuts_start = false;
      }
    }
    const is_trailing = (char) => char === " " || char === "\n";
    while (is_trailing(chars.at(-1)) && (after === void 0 || chars.length - 1 > center_index)) {
      if (after !== void 0) after = point_of(chars.length - 1);
      for (const list of [chars, nodes, offsets]) list.pop();
    }
    if (chars.length > MAX_WINDOW_CHARS) return over_cap();
    if (chars.length === 0) return void 0;
    const text = chars.join("");
    const boundary_of = (index, past) => {
      const node = nodes[index];
      if (node.nodeType === TEXT_NODE) return { node, offset: offsets[index] + past };
      return { node: node.parentNode, offset: Array.prototype.indexOf.call(node.parentNode.childNodes, node) + past };
    };
    const point_at = (index) => index >= text.length ? boundary_of(text.length - 1, 1) : boundary_of(index, 0);
    function rank_at(node, offset) {
      try {
        const range = doc.createRange();
        range.setStart(node, offset);
        range.collapse(true);
        if (before && range.comparePoint(before.node, before.offset) >= 0) return -Infinity;
        if (after && range.comparePoint(after.node, after.offset) <= 0) return Infinity;
        return index_of(node, offset);
      } catch (_) {
        return void 0;
      }
    }
    function index_at(node, offset) {
      const rank = rank_at(node, offset);
      return Number.isFinite(rank) ? rank : void 0;
    }
    const cuts_line_at = (index) => cuts_start && text.lastIndexOf("\n", index - 1) < 0 || cuts_end && text.indexOf("\n", index) < 0;
    const goes_on = (direction) => (direction === "forward" ? after : before) !== void 0;
    return { text, point_at, index_at, rank_at, cuts_line_at, goes_on };
  }
  var clamp = (text, index) => Math.min(Math.max(index, 0), text.length - 1);
  function caret_of_boundary(text, boundary) {
    const index = clamp(text, boundary);
    return text[index] === "\n" && index > 0 && text[index - 1] !== "\n" ? index - 1 : index;
  }
  function cursor_of_boundaries(text, anchor, focus) {
    if (focus > anchor) return { anchor: clamp(text, anchor), caret: base_start(text, clamp(text, focus - 1)) };
    if (focus < anchor) return { anchor: base_start(text, clamp(text, anchor - 1)), caret: clamp(text, focus) };
    return { anchor: clamp(text, focus), caret: clamp(text, focus) };
  }
  function boundaries_of_cursor(text, { anchor, caret }) {
    return caret >= anchor ? { anchor, focus: after_base(text, caret) } : { anchor: after_base(text, anchor), focus: caret };
  }

  // browser_module/sources/visual.js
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
    try {
      start(core);
    } catch (error) {
      core.log_once(`the visual feature is off for this session: ${error}`);
    }
    function start(core2) {
      const missing = ["may_act", "on_shut_down", "on_hello", "watch_session", "send", "deep_active", "is_field", "set_hello_flag", "define_command", "claim_mode_keys", "copy_text"].find((name) => typeof core2[name] !== "function");
      if (missing) throw new Error(`the core has no ${missing}`);
      const CARET_PREF = "accessibility.browsewithcaret";
      const SAVED_PREF = "desertfox.browser_module.caret_saved";
      const ENABLED_PREF = "desertfox.browser_module.enabled";
      const STATE_KEY = "desertfox_browser_module_state";
      const MAX_FRAME_DEPTH = 4;
      const ELEMENT_NODE2 = 1;
      const { ExtensionParent } = ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs");
      const holders = /* @__PURE__ */ new Set();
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
      restore_saved_pref();
      const modes = /* @__PURE__ */ new Map();
      const MODE_OWNER = "visual";
      const tab_id_of = (tab) => {
        try {
          return ExtensionParent.apiManager.global.tabTracker.getId(tab);
        } catch (_) {
          return void 0;
        }
      };
      function page_document(browser) {
        if (browser.currentURI?.scheme !== "about") return void 0;
        return browser.contentWindow?.document ?? void 0;
      }
      function focus_of(doc) {
        let element = core2.deep_active(doc);
        for (let depth = 0; depth < MAX_FRAME_DEPTH; depth++) {
          const inner = element && (element.localName === "iframe" || element.localName === "frame" || element.localName === "browser") ? element.contentDocument : null;
          if (!inner) break;
          doc = inner;
          element = core2.deep_active(inner);
        }
        return { doc, element };
      }
      const is_target = (target) => typeof target === "object" && target !== null && target.nodeType === ELEMENT_NODE2 && !!target.ownerDocument?.defaultView;
      const START_POINTS = [[0.25, 0.25], [0.5, 0.3], [0.3, 0.5], [0.5, 0.5], [0.2, 0.15], [0.6, 0.2], [0.4, 0.7], [0.15, 0.4]];
      function select_for_visual(doc, target, line, started) {
        const selection = doc.defaultView.getSelection();
        if (target) {
          selection.selectAllChildren(target);
          return !selection.isCollapsed;
        }
        if (started && selection.rangeCount > 0) started.caret = { node: selection.focusNode, offset: selection.focusOffset };
        if (selection.rangeCount > 0 && extend_here(selection, line)) return true;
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
      function caret_at_first_text(doc, target) {
        const walker = doc.createTreeWalker(target, SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          if (!/\S/.test(node.data)) continue;
          doc.defaultView.getSelection().collapse(node, node.data.search(/\S/));
          return true;
        }
        return false;
      }
      function extend_here(selection, line) {
        if (line) {
          selection.modify("move", "backward", "lineboundary");
          selection.modify("extend", "forward", "lineboundary");
        } else if (selection.isCollapsed) selection.modify("extend", "forward", "character");
        return !selection.isCollapsed;
      }
      const MOVES = /* @__PURE__ */ new Map([
        ["char_back", ["backward", "character"]],
        ["char_forward", ["forward", "character"]],
        ["line_down", ["forward", "line"]],
        ["line_up", ["backward", "line"]],
        ["word_back", ["backward", "word"]],
        ["line_start", ["backward", "lineboundary"]],
        ["line_end", ["forward", "lineboundary"]],
        // ^ with no text window has no blanks to skip, so it is 0.
        ["line_first", ["backward", "lineboundary"]]
      ]);
      const WHOLE_DOCUMENT_MOVES = /* @__PURE__ */ new Set(["text_start", "text_end"]);
      const TEXT_MOTIONS = /* @__PURE__ */ new Map([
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
        ["line_first", { unit: "line_first" }]
      ]);
      const FIND_CHAR_OPS = /* @__PURE__ */ new Map([
        ["find_char_forward", { direction: "forward", till: false }],
        ["find_char_back", { direction: "back", till: false }],
        ["find_till_forward", { direction: "forward", till: true }],
        ["find_till_back", { direction: "back", till: true }]
      ]);
      const FIND_REPEATS = /* @__PURE__ */ new Map([["find_repeat", false], ["find_repeat_back", true]]);
      const MODE_SWITCHES = /* @__PURE__ */ new Map([["to_caret", "caret"], ["to_visual", "visual"], ["to_visual_line", "visual_line"]]);
      const TEXT_OBJECTS = /* @__PURE__ */ new Map([
        ["object_word", { object: "word", scope: "around" }],
        ["object_word_inner", { object: "word", scope: "inner" }],
        ["object_sentence", { object: "sentence", scope: "around" }],
        ["object_sentence_inner", { object: "sentence", scope: "inner" }]
      ]);
      const MAX_OBJECT_LINE_CHARS = 2e4;
      const ASK_PROMPTS = /* @__PURE__ */ new Map([["ask_summarize", "summarize"], ["ask_explain", "explain"], ["ask_quiz", "quiz"], ["ask_proofread", "proofread"]]);
      const VISUAL_ONLY_OPS = /* @__PURE__ */ new Set(["swap", "yank", "menu", ...ASK_PROMPTS.keys(), ...TEXT_OBJECTS.keys()]);
      const MAX_COUNT = 99;
      const SCROLLS = /^(auto|scroll)$/;
      const SHOW_TEXT = 4;
      const TEXT_NODE2 = 3;
      const same_place = (selection, node, offset) => selection.focusNode === node && selection.focusOffset === offset;
      function next_word_start(selection, alter) {
        selection.modify(alter, "forward", "word");
        const node = selection.focusNode;
        const offset = selection.focusOffset;
        selection.modify(alter, "forward", "word");
        if (same_place(selection, node, offset)) return;
        selection.modify(alter, "backward", "word");
      }
      function document_end(doc, forward) {
        const walker = doc.createTreeWalker(doc.body ?? doc.documentElement, SHOW_TEXT);
        const step = forward ? () => walker.previousNode() : () => walker.nextNode();
        if (forward) while (walker.lastChild()) ;
        for (let node = forward ? walker.currentNode : step(); node; node = step()) {
          if (node.nodeType !== TEXT_NODE2 || !/\S/.test(node.data) || !node.parentElement?.checkVisibility()) continue;
          return { node, offset: forward ? node.data.length : node.data.search(/\S/) };
        }
        return void 0;
      }
      function text_window_once(record) {
        let walked = false;
        let text_window;
        const parts = [];
        return ({ node, offset }) => {
          if (!walked && !record.over_cap) {
            walked = true;
            text_window = text_window_of(record.doc, () => record.over_cap = true);
          }
          if (!record.over_cap) return text_window;
          let part = parts.find((held) => held.index_at(node, offset) !== void 0);
          if (!part) {
            part = text_window_around(record.doc, node, offset);
            if (part) parts.push(part);
          }
          return part;
        };
      }
      const anchor_of = (selection) => ({ node: selection.anchorNode, offset: selection.anchorOffset });
      const focus_of_selection = (selection) => ({ node: selection.focusNode, offset: selection.focusOffset });
      function move_over_text(record, selection, motion, count, page_text) {
        const text_window = page_text(focus_of_selection(selection));
        const focus = text_window?.index_at(selection.focusNode, selection.focusOffset);
        if (focus === void 0) return false;
        const { text } = text_window;
        if (record.mode === "caret") {
          const from2 = caret_of_boundary(text, focus);
          const past_line_end = from2 < focus;
          const steps = past_line_end && motion.unit === "char" && motion.direction === "back" ? count - 1 : count;
          let caret2 = from2;
          for (let step = 0; step < steps; step++) caret2 = step_once(text_window, selection, caret2, motion);
          if (caret2 === from2 && steps === count) return !is_held_at_edge(text_window, motion);
          const place = text_window.point_at(caret2);
          selection.collapse(place.node, place.offset);
          return true;
        }
        const anchor = text_window.rank_at(selection.anchorNode, selection.anchorOffset);
        if (anchor === void 0) return false;
        const caret_at = record.mode === "visual_line" ? caret_of_boundary : clamp_index;
        let caret = caret_at(text, focus);
        for (let step = 0; step < count; step++) caret = visual_step(text_window, selection, caret, motion);
        if (caret === caret_at(text, focus) && is_held_at_edge(text_window, motion)) return false;
        const from = Number.isFinite(anchor) ? text_window.point_at(caret_at(text, anchor)) : anchor_of(selection);
        const to = text_window.point_at(caret);
        selection.setBaseAndExtent(from.node, from.offset, to.node, to.offset);
        return true;
      }
      const is_held_at_edge = (text_window, motion) => motion.unit === "word" && text_window.goes_on(motion.direction);
      function visual_step(text_window, selection, caret, motion) {
        const { text } = text_window;
        const on_line_break = text[caret] === "\n" && caret > 0 && text[caret - 1] !== "\n";
        if (motion.unit === "char" && on_line_break) return motion.direction === "forward" ? Math.min(caret + 1, text.length - 1) : caret - 1;
        return step_once(text_window, selection, caret, motion);
      }
      function step_once(text_window, selection, caret, motion) {
        if (motion.unit === "line_first") return line_first_of(text_window, selection, caret);
        if (motion.unit === "find") return find_char_hit(text_window.text, caret, motion.find, motion.count, motion.again)?.caret ?? caret;
        return move_once(text_window.text, caret, motion);
      }
      function line_first_of(text_window, selection, caret) {
        const { anchorNode, anchorOffset, focusNode, focusOffset } = selection;
        const place = text_window.point_at(caret);
        selection.collapse(place.node, place.offset);
        selection.modify("move", "backward", "lineboundary");
        const line_start = text_window.index_at(selection.focusNode, selection.focusOffset);
        selection.setBaseAndExtent(anchorNode, anchorOffset, focusNode, focusOffset);
        if (line_start === void 0) return caret;
        let index = line_start;
        while (/[ \t]/.test(text_window.text[index])) index++;
        return index;
      }
      function go_to_document_end(record, selection, forward) {
        const place = document_end(record.doc, forward);
        if (!place) return;
        if (record.mode === "caret") selection.collapse(place.node, place.offset);
        else selection.extend(place.node, place.offset);
      }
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
      function start_caret_on_text(record) {
        const selection = record.doc.defaultView.getSelection();
        if (selection.rangeCount > 0 && selection.focusNode?.nodeType !== TEXT_NODE2) selection.removeAllRanges();
        place_caret(record, selection);
      }
      function move(record, op, count, motion = TEXT_MOTIONS.get(op)) {
        const selection = record.doc.defaultView.getSelection();
        if (!place_caret(record, selection)) return;
        const page_text = text_window_once(record);
        sync_visual_ends(record, selection, page_text);
        const exact_lines = record.mode === "visual_line" && record.anchor && record.focus;
        const exact_chars = record.mode === "visual" && record.anchor && record.focus;
        const from_carets = exact_lines || exact_chars;
        if (from_carets) selection.setBaseAndExtent(record.anchor.node, record.anchor.offset, record.focus.node, record.focus.offset);
        const keeps_goal = from_carets && (op === "line_up" || op === "line_down");
        if (keeps_goal) record.goal_x ??= (exact_chars && char_rect(record.doc, record.focus) || focus_rect(record.doc, selection))?.left;
        const alter = record.mode === "caret" ? "move" : "extend";
        const moved_on_text = motion !== void 0 && move_over_text(record, selection, motion, op === "line_first" ? 1 : count, page_text);
        const times = moved_on_text ? 0 : WHOLE_DOCUMENT_MOVES.has(op) ? 1 : count;
        for (let step = 0; step < times; step++) {
          if (WHOLE_DOCUMENT_MOVES.has(op)) go_to_document_end(record, selection, op === "text_end");
          else if (op === "word_forward") next_word_start(selection, alter);
          else if (MOVES.has(op)) {
            const [direction, granularity] = MOVES.get(op);
            selection.modify(alter, direction, granularity);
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
          if (!firefox_moved_chars) record.focus = focus;
          else record.focus = op === "line_end" || op === "text_end" ? caret_before_focus(page_text(focus), focus) : caret_on_char(page_text(focus), focus);
          paint_ends(record, selection, page_text);
        }
        show_focus(record.doc, selection);
      }
      function char_rect(doc, caret) {
        if (caret.node.nodeType !== TEXT_NODE2 || caret.offset >= caret.node.data.length) return void 0;
        const range = doc.createRange();
        range.setStart(caret.node, caret.offset);
        range.setEnd(caret.node, caret.offset + 1);
        return range.getClientRects()[0];
      }
      function focus_rect(doc, selection) {
        if (!selection.focusNode) return void 0;
        const range = doc.createRange();
        range.setStart(selection.focusNode, selection.focusOffset);
        range.collapse(true);
        return range.getClientRects()[0] ?? range.getBoundingClientRect();
      }
      function return_to_goal_column(record, selection) {
        if (record.goal_x === void 0) return;
        const line = focus_rect(record.doc, selection);
        if (!line) return;
        const middle = (line.top + line.bottom) / 2;
        const place = record.doc.caretPositionFromPoint?.(record.goal_x, middle);
        if (place?.offsetNode?.nodeType !== TEXT_NODE2) return;
        const next_row_char = record.mode === "visual" && place.offset > 0 && char_rect(record.doc, { node: place.offsetNode, offset: place.offset })?.top >= line.bottom;
        const offset = next_row_char ? place.offset - 1 : place.offset;
        const firefox_focus = { node: selection.focusNode, offset: selection.focusOffset };
        selection.setBaseAndExtent(record.anchor.node, record.anchor.offset, place.offsetNode, offset);
        const landed = focus_rect(record.doc, selection);
        if (landed && Math.abs((landed.top + landed.bottom) / 2 - middle) <= line.bottom - line.top) return;
        selection.setBaseAndExtent(record.anchor.node, record.anchor.offset, firefox_focus.node, firefox_focus.offset);
      }
      function show_focus(doc, selection) {
        const node = selection.focusNode;
        if (!node) return;
        const range = doc.createRange();
        range.setStart(node, selection.focusOffset);
        range.collapse(true);
        const place = () => range.getClientRects()[0] ?? range.getBoundingClientRect();
        const view = doc.defaultView;
        for (let box = node.nodeType === ELEMENT_NODE2 ? node : node.parentElement; box && box !== doc.documentElement && box !== doc.body; box = box.parentElement) {
          if (box.scrollHeight <= box.clientHeight || !SCROLLS.test(view.getComputedStyle(box).overflowY)) continue;
          const top2 = box.getBoundingClientRect().top + box.clientTop;
          const { top: focus_top, bottom: focus_bottom } = place();
          if (focus_top < top2) box.scrollTop -= top2 - focus_top;
          else if (focus_bottom > top2 + box.clientHeight) box.scrollTop += focus_bottom - top2 - box.clientHeight;
        }
        const { top, bottom } = place();
        if (top < 0) view.scrollBy(0, top);
        else if (bottom > view.innerHeight) view.scrollBy(0, bottom - view.innerHeight);
      }
      function copy_text(record, text) {
        core2.copy_text(text, record.doc.defaultView);
      }
      function open_menu(record) {
        const view = record.doc.defaultView;
        const selection = view.getSelection();
        if (selection.rangeCount === 0 || selection.isCollapsed || typeof view.synthesizeMouseEvent !== "function") return;
        const shown = Array.from(selection.getRangeAt(selection.rangeCount - 1).getClientRects()).map((each) => ({ left: Math.max(each.left, 0), right: Math.min(each.right, view.innerWidth), top: Math.max(each.top, 0), bottom: Math.min(each.bottom, view.innerHeight) })).filter((each) => each.right > each.left && each.bottom > each.top);
        const rect = shown.at(-1);
        if (!rect) return;
        const x = rect.right - Math.min(1, (rect.right - rect.left) / 2);
        const y = (rect.top + rect.bottom) / 2;
        view.synthesizeMouseEvent("contextmenu", x, y, { button: 2, buttons: 0, clickCount: 1, modifiers: 0 }, { isDOMEventSynthesized: false, isWidgetEventSynthesized: false });
        leave(record.win);
      }
      const MAX_COPY_CHARS = 1e6;
      function yank(record) {
        const selection = record.doc.defaultView.getSelection();
        const text = selection.toString();
        if (text.length === 0) return;
        if (text.length > MAX_COPY_CHARS) return core2.log_once(`visual mode copied nothing: the selection is over ${MAX_COPY_CHARS} characters`);
        try {
          copy_text(record, text);
        } catch (error) {
          return core2.log_once(`visual mode copied nothing: ${error}`);
        }
        collapse_to_caret(record, selection, text_window_once(record));
        record.mode = "caret";
        report(record, "caret");
        notify_copied(record, text.length);
      }
      const MAX_CHAT_CHARS = 8192;
      const cleaned_chat_text = (text) => text.replace(/\r\n?|[\u2028\u2029]/g, "\n").replace(/\t/g, " ").replace(/[\p{Cc}\p{Cf}]/gu, (each) => each === "\n" ? each : "").trim();
      function ask_chat(record, prompt) {
        const selection = record.doc.defaultView.getSelection();
        const selected = selection.toString();
        const text = cleaned_chat_text(selected);
        collapse_to_caret(record, selection, text_window_once(record));
        record.mode = "caret";
        report(record, "caret");
        const refuse = (notice, n) => {
          const tab_id = tab_id_of(record.tab);
          if (tab_id !== void 0) core2.send("notice.show", { tab_id, notice, n });
        };
        if (text === "") return refuse("chat_refused", CHAT_NO_TEXT);
        const chars = [...selected].length;
        if (chars > MAX_CHAT_CHARS) return refuse("chat_too_long", chars);
        const ask = core2.chat_ask();
        if (ask === void 0) return refuse("chat_refused", CHAT_UNAVAILABLE);
        ask(prompt, text).then((answer) => answer.ok || refuse("chat_refused", answer.code), () => refuse("chat_refused", CHAT_UNAVAILABLE));
      }
      const CHAT_NO_TEXT = 10;
      const CHAT_UNAVAILABLE = 11;
      const NOTICE_MIN_GAP_MS = 250;
      const last_notice_at = /* @__PURE__ */ new WeakMap();
      function notify_copied(record, count) {
        const tab_id = tab_id_of(record.tab);
        const now = Date.now();
        if (tab_id === void 0 || now - (last_notice_at.get(record.tab) ?? Number.NEGATIVE_INFINITY) < NOTICE_MIN_GAP_MS) return;
        last_notice_at.set(record.tab, now);
        const sent = core2.send("notice.show", { tab_id, notice: "copied_chars", n: count });
        if (!sent.ok) core2.log_once(`the copy notice was not sent: ${sent.problem}`);
      }
      function switch_mode(record, mode, page_text = text_window_once(record)) {
        const from = record.mode;
        if (from === mode) return;
        const selection = record.doc.defaultView.getSelection();
        sync_visual_ends(record, selection, page_text);
        if (mode === "caret") {
          collapse_to_caret(record, selection, page_text);
        } else if (from === "caret") {
          const caret = selection.rangeCount > 0 ? { node: selection.focusNode, offset: selection.focusOffset } : void 0;
          if (!select_for_visual(record.doc, void 0, mode === "visual_line")) return;
          record.anchor = mode === "visual_line" ? caret : void 0;
          record.focus = record.anchor;
        } else if (mode === "visual_line") {
          if (!(record.anchor && record.focus)) [record.anchor, record.focus] = caret_ends_of(page_text, selection) ?? [anchor_of(selection), focus_of_selection(selection)];
          extend_to_lines(selection);
        } else if (record.anchor && record.focus) {
          record.mode = mode;
          [record.anchor, record.focus] = [record.anchor, record.focus].map((caret) => caret_on_char(page_text(caret), caret));
          paint_ends(record, selection, page_text);
        }
        if (mode === "caret" || mode === "visual" && from === "caret") record.anchor = record.focus = record.painted = void 0;
        record.mode = mode;
        report(record, mode);
      }
      function caret_before_focus(text_window, focus) {
        const index = text_window?.index_at(focus.node, focus.offset);
        if (index === void 0) return focus;
        const { text } = text_window;
        return text_window.point_at(index > 0 && text[index - 1] !== "\n" ? index - 1 : clamp_index(text, index));
      }
      function caret_on_char(text_window, caret) {
        const index = text_window?.index_at(caret.node, caret.offset);
        return index === void 0 ? caret : text_window.point_at(caret_of_boundary(text_window.text, index));
      }
      function convert_ends(page_text, anchor, focus, convert) {
        const [focus_window, anchor_window] = [focus, anchor].map(page_text);
        if (!focus_window || !anchor_window) return void 0;
        const converted_in = (text_window) => {
          const [anchor_rank, focus_rank] = [anchor, focus].map(({ node, offset }) => text_window.rank_at(node, offset));
          return anchor_rank === void 0 || focus_rank === void 0 ? void 0 : convert(text_window.text, anchor_rank, focus_rank);
        };
        const at_anchor = converted_in(anchor_window);
        const at_focus = converted_in(focus_window);
        return at_anchor && at_focus && [anchor_window.point_at(at_anchor.anchor), focus_window.point_at(at_focus.focus)];
      }
      function caret_ends_of(page_text, selection) {
        return convert_ends(page_text, anchor_of(selection), focus_of_selection(selection), (text, anchor, focus) => {
          const cursor = cursor_of_boundaries(text, anchor, focus);
          return { anchor: cursor.anchor, focus: cursor.caret };
        });
      }
      const clamp_index = (text, index) => index === Infinity ? index : Math.min(index, text.length - 1);
      const same_ends = (selection, ends) => !!ends && selection.anchorNode === ends.anchor.node && selection.anchorOffset === ends.anchor.offset && selection.focusNode === ends.focus.node && selection.focusOffset === ends.focus.offset;
      function sync_visual_ends(record, selection, page_text) {
        if (record.mode !== "visual" || same_ends(selection, record.painted)) return;
        [record.anchor, record.focus] = caret_ends_of(page_text, selection) ?? [];
        record.painted = void 0;
        record.goal_x = void 0;
      }
      function paint_ends(record, selection, page_text) {
        if (record.mode === "visual_line") return extend_to_lines(selection);
        const [anchor, focus] = selection_ends_of(page_text, record.anchor, record.focus);
        selection.setBaseAndExtent(anchor.node, anchor.offset, focus.node, focus.offset);
        record.painted = { anchor, focus };
      }
      function collapse_to_caret(record, selection, page_text) {
        sync_visual_ends(record, selection, page_text);
        const caret = record.mode === "visual" && record.focus ? record.focus : { node: selection.focusNode, offset: selection.focusOffset };
        selection.collapse(caret.node, caret.offset);
        record.anchor = record.focus = record.painted = void 0;
      }
      function selection_ends_of(page_text, anchor_caret, focus_caret) {
        const ends = convert_ends(page_text, anchor_caret, focus_caret, (text, anchor, focus) => boundaries_of_cursor(text, { anchor: clamp_index(text, anchor), caret: clamp_index(text, focus) }));
        return ends ?? [anchor_caret, focus_caret];
      }
      function extend_to_lines(selection) {
        const { anchorNode, anchorOffset, focusNode, focusOffset } = selection;
        const backward = anchorNode === focusNode ? anchorOffset > focusOffset : (anchorNode.compareDocumentPosition(focusNode) & 2) !== 0;
        const line_end_of2 = (node, offset, direction) => {
          selection.collapse(node, offset);
          selection.modify("move", direction, "lineboundary");
          return { node: selection.focusNode, offset: selection.focusOffset };
        };
        const anchor = line_end_of2(anchorNode, anchorOffset, backward ? "forward" : "backward");
        const focus = line_end_of2(focusNode, focusOffset, backward ? "backward" : "forward");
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
      const KEYS_PAST_READING_MODES = /^<(?:S-)?(?:Tab|F\d+|PageUp|PageDown|Home|End|Escape|ArrowLeft|ArrowRight|ArrowUp|ArrowDown)>$/;
      const is_chord = (token) => /^<[ACM][ACMS]*-/.test(token);
      const cancels_in_reading_mode = (token) => typeof token === "string" && !is_chord(token) && !KEYS_PAST_READING_MODES.test(token);
      const CARET_KEY_OPS = ["char_back", "char_forward", "line_up", "line_down", "word_back", "word_forward", "line_start", "line_end", "text_start", "text_end", "swap", "yank", "to_caret", "to_visual", "to_visual_line", "big_word_back", "big_word_forward", "word_end_back", "word_end_forward", "big_word_end_back", "big_word_end_forward", "line_first", "find_char_forward", "find_char_back", "find_till_forward", "find_till_back", "find_repeat", "find_repeat_back", "object_word", "object_word_inner", "object_sentence", "object_sentence_inner", "which_key", "ask_summarize", "ask_explain", "ask_quiz", "ask_proofread", "menu"];
      const CARET_KEY_MODES = ["caret", "visual", "visual_line"];
      const MAX_CARET_KEY_ROWS = 64;
      const MAX_KEY_TOKENS = 2;
      const KEY_TOKEN = /^[^\s\p{Cc}\p{Cf}]{1,24}$/u;
      const ARROW_KEY = /^<(?:S-)?Arrow(?:Left|Right|Up|Down)>$/;
      const is_reserved_key = (key) => ARROW_KEY.test(key) || key === "<Escape>";
      const is_record = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
      const MOVE_ROWS = [["h", "char_back"], ["l", "char_forward"], ["j", "line_down"], ["k", "line_up"], ["w", "word_forward"], ["b", "word_back"], ["W", "big_word_forward"], ["B", "big_word_back"], ["e", "word_end_forward"], ["E", "big_word_end_forward"], ["g e", "word_end_back"], ["g E", "big_word_end_back"], ["0", "line_start"], ["^", "line_first"], ["$", "line_end"], ["g g", "text_start"], ["G", "text_end"], ["f", "find_char_forward"], ["t", "find_till_forward"], ["F", "find_char_back"], ["T", "find_till_back"], [";", "find_repeat"], [",", "find_repeat_back"]];
      const CARET_ROWS = [...MOVE_ROWS, ["v", "to_visual"], ["V", "to_visual_line"]];
      const VISUAL_ROWS = [...MOVE_ROWS, ["o", "swap"], ["y", "yank"], ["m", "menu"], ["a w", "object_word"], ["i w", "object_word_inner"], ["a s", "object_sentence"], ["i s", "object_sentence_inner"]];
      const fixed_table_of = (pairs) => table_of(pairs.map(([keys, op]) => ({ keys: keys.split(" "), op })));
      const FIXED_TABLES = { caret: fixed_table_of(CARET_ROWS), visual: fixed_table_of([...VISUAL_ROWS, ["V", "to_visual_line"]]), visual_line: fixed_table_of([...VISUAL_ROWS, ["v", "to_visual"], ["V", "to_caret"]]) };
      function table_of(rows) {
        if (!Array.isArray(rows) || rows.length > MAX_CARET_KEY_ROWS) return void 0;
        const ops = /* @__PURE__ */ new Map();
        const prefixes = /* @__PURE__ */ new Set();
        for (const row of rows) {
          const keys = is_record(row) && Array.isArray(row.keys) ? row.keys : [];
          if (!is_record(row) || typeof row.op !== "string" || keys.length === 0 || keys.length > MAX_KEY_TOKENS || !keys.every((key) => typeof key === "string" && KEY_TOKEN.test(key))) return void 0;
          if (!CARET_KEY_OPS.includes(row.op) || keys.some(is_reserved_key)) continue;
          const joined = keys.join(" ");
          if (ops.has(joined) || prefixes.has(joined) || keys.length > 1 && ops.has(keys[0])) return void 0;
          if (keys.length > 1) prefixes.add(keys[0]);
          ops.set(joined, row.op);
        }
        return { ops, prefixes };
      }
      function read_caret_keys(value) {
        const tables = /* @__PURE__ */ new Map();
        if (!is_record(value)) return tables;
        for (const mode of CARET_KEY_MODES) {
          const table = value[mode] === void 0 ? void 0 : table_of(value[mode]);
          if (table) tables.set(mode, table);
        }
        return tables;
      }
      let user_tables = /* @__PURE__ */ new Map();
      const table_for = (mode) => user_tables.get(mode) ?? FIXED_TABLES[mode];
      const last_finds = /* @__PURE__ */ new WeakMap();
      const last_find_of = (browser) => {
        const kept = last_finds.get(browser);
        return kept?.inner_window_id === browser.innerWindowID ? kept.find : void 0;
      };
      function run_find(record, op, count, char) {
        const reverses = FIND_REPEATS.get(op);
        if (reverses === void 0) {
          const search = { char, ...FIND_CHAR_OPS.get(op) };
          last_finds.set(record.browser, { inner_window_id: record.browser.innerWindowID, find: search });
          return move(record, op, 1, { unit: "find", find: search, count, again: false });
        }
        const last = last_find_of(record.browser);
        if (last) move(record, op, count, { unit: "find", find: repeated_find(last, reverses), count: 1, again: true });
      }
      function run_object(record, op, count) {
        const selection = record.doc.defaultView.getSelection();
        const page_text = text_window_once(record);
        if (selection.rangeCount === 0) return;
        if (record.mode === "visual_line") {
          const carets = record.anchor && record.focus ? [record.anchor, record.focus] : [anchor_of(selection), focus_of_selection(selection)];
          const text_window2 = page_text(carets[1]);
          const [anchor_rank, focus_rank] = carets.map(({ node, offset }) => text_window2?.rank_at(node, offset));
          if (anchor_rank === void 0 || focus_rank === void 0) return;
          if (!has_object_line(text_window2, caret_of_boundary(text_window2.text, focus_rank))) return;
          switch_mode(record, "visual", page_text);
        }
        sync_visual_ends(record, selection, page_text);
        if (!(record.anchor && record.focus)) return;
        const text_window = page_text(record.focus);
        const [anchor, caret] = [record.anchor, record.focus].map(({ node, offset }) => text_window?.rank_at(node, offset));
        if (anchor === void 0 || caret === void 0) return;
        const { text } = text_window;
        const at = clamp_index(text, caret);
        const cursor = has_object_line(text_window, at) ? select_object(text, { anchor: clamp_index(text, anchor), caret: at }, TEXT_OBJECTS.get(op), count) : void 0;
        if (!cursor) return;
        if (Number.isFinite(cursor.anchor)) record.anchor = text_window.point_at(cursor.anchor);
        record.focus = text_window.point_at(cursor.caret);
        paint_ends(record, selection, page_text);
        show_focus(record.doc, selection);
      }
      const has_object_line = (text_window, index) => !text_window.cuts_line_at(index) && line_length_at(text_window.text, index) <= MAX_OBJECT_LINE_CHARS;
      function line_length_at(text, index) {
        const line_start = text.lastIndexOf("\n", index - 1) + 1;
        const line_end = text.indexOf("\n", index);
        return (line_end < 0 ? text.length : line_end) - line_start;
      }
      function run_op(record, op, count, char) {
        if (op !== "line_up" && op !== "line_down") record.goal_x = void 0;
        if (FIND_CHAR_OPS.has(op) || FIND_REPEATS.has(op)) run_find(record, op, count, char);
        else if (op === "swap") swap_ends(record);
        else if (op === "yank") yank(record);
        else if (op === "menu") open_menu(record);
        else if (ASK_PROMPTS.has(op)) ask_chat(record, ASK_PROMPTS.get(op));
        else if (TEXT_OBJECTS.has(op)) run_object(record, op, count);
        else if (MODE_SWITCHES.has(op)) switch_mode(record, MODE_SWITCHES.get(op));
        else move(record, op, count);
      }
      const captured_char_of = (token) => token === "<Space>" ? " " : [...token].length === 1 ? token : void 0;
      function claim_key({ window: win, browser, document, token, event }) {
        const record = modes.get(win);
        if (!record || record.browser !== browser || document !== record.doc && document !== record.top_doc) return false;
        if (token === "<Escape>") return false;
        const table = table_for(record.mode);
        const typed = record.typed;
        const pending = typed.pending;
        typed.pending = void 0;
        const char = pending && captured_char_of(token);
        if (char !== void 0) return take(() => {
          run_op(record, pending.op, Math.max(1, pending.count), char);
          core2.macro_report?.(win, browser, record.mode, [...pending.keys, token], pending.count, pending.event);
        });
        const prefix = typed.prefix;
        typed.prefix = void 0;
        const after_prefix = prefix === void 0 ? void 0 : table.ops.get(`${prefix} ${token}`);
        if (after_prefix === void 0) {
          if (/^[1-9]$/.test(token) || token === "0" && typed.count > 0) {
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
        if (op === "which_key" && core2.show_root_list?.(win, `keymap:${record.mode}`) === true) return true;
        if (op === void 0 || op === "which_key" || record.mode === "caret" && VISUAL_ONLY_OPS.has(op)) return cancels_in_reading_mode(token);
        if (FIND_CHAR_OPS.has(op)) {
          typed.pending = { op, keys: after_prefix === void 0 ? [token] : [prefix, token], count: typed_count, event };
          return true;
        }
        const typed_in = record.mode;
        return take(() => {
          run_op(record, op, count);
          core2.macro_report?.(win, browser, typed_in, after_prefix === void 0 ? [token] : [prefix, token], typed_count, event);
        });
        function take(run) {
          try {
            run();
          } catch (error) {
            core2.log_once(`visual mode ended after an error: ${error}`);
            leave(win);
          }
          return true;
        }
      }
      const takes_typing = (element) => core2.is_field(element) || element?.isRemoteBrowser === true;
      function end_on_field_focus(record) {
        if (takes_typing(focus_of(record.top_doc).element) || record.doc !== record.top_doc && takes_typing(core2.deep_active(record.doc))) leave(record.win);
      }
      function report(record, mode) {
        if (!record.tab.parentNode || record.win.closed) return;
        const tab_id = tab_id_of(record.tab);
        if (tab_id === void 0) return core2.log_once("the visual mode was not reported: the tab has no id");
        const sent = core2.send("visual.report", { tab_id, mode });
        if (!sent.ok) core2.log_once(`the visual mode was not reported: ${sent.problem}`);
      }
      function leave(win, { drop_selection = false, quiet = false } = {}) {
        const record = modes.get(win);
        if (!record) return;
        modes.delete(win);
        core2.leave_mode?.(win, MODE_OWNER);
        try {
          for (const undo of record.undo.splice(0)) {
            try {
              undo();
            } catch (error) {
              core2.log_once(`a visual mode listener was not removed: ${error}`);
            }
          }
          if (drop_selection && record.mode !== "caret") {
            try {
              const selection = record.doc.defaultView.getSelection();
              if (selection.rangeCount > 0) selection.collapse(selection.focusNode, selection.focusOffset);
            } catch (error) {
              core2.log_once(`visual mode could not drop its selection: ${error}`);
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
                core2.log_once(`the end of the visual mode was not reported: ${error}`);
              }
            }
          }
        }
      }
      const leave_all = () => {
        for (const win of [...modes.keys()]) leave(win);
        for (const win of [...holders]) give_back_caret_pref(win);
      };
      function listen(record, target, type, listener, capture = false) {
        target.addEventListener(type, listener, capture);
        record.undo.push(() => target.removeEventListener(type, listener, capture));
      }
      const NO_FOCUS_TARGETS = /* @__PURE__ */ new Set(["tabbrowser", "tabpanels", "body", "window"]);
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
        const find_waiting = typed.pending !== void 0;
        typed.count = 0;
        typed.prefix = void 0;
        typed.pending = void 0;
        if (find_waiting) return;
        if (record.mode === "caret") {
          leave(win);
          core2.macro_report?.(win, record.browser, "caret", ["<Escape>"], 0, event);
        } else {
          switch_mode(record, "caret");
        }
      }
      function enter(context, mode) {
        const { window: win, browser, tab, target } = context;
        if (!win || !browser || !tab || !core2.may_act(win) || win.gBrowser?.selectedTab !== tab) return;
        const top_doc = page_document(browser);
        if (!top_doc) return;
        const held = modes.get(win);
        if (held && held.mode === mode && held.browser === browser && !target) return;
        const given = is_target(target) ? target : void 0;
        if (target !== void 0 && !given) return;
        const { doc, element } = given ? { doc: given.ownerDocument, element: void 0 } : focus_of(top_doc);
        if (!given && core2.is_field(element)) return;
        leave(win, { quiet: true });
        const asked_to_keep_selection = mode === "caret" && context.args?.keep === 1;
        if (asked_to_keep_selection && !given) {
          const selection = doc.defaultView.getSelection();
          if (selection.rangeCount > 0 && !selection.isCollapsed) mode = "visual";
        }
        const record = { win, browser, tab, mode, doc, top_doc, undo: [], typed: { count: 0, prefix: void 0, pending: void 0 } };
        modes.set(win, record);
        core2.enter_mode?.(win, MODE_OWNER, () => leave(win), { holds_keys_of: browser });
        try {
          take_caret_pref(win);
          const end = () => leave(win);
          listen(record, win, "keydown", (event) => {
            try {
              on_key(win, event);
            } catch (error) {
              core2.log_once(`visual mode ended after an error: ${error}`);
              leave(win);
            }
          }, true);
          listen(record, win, "unload", end);
          listen(record, win, "deactivate", end);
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
          core2.log_once(`visual mode ended after an error: ${error}`);
          leave(win);
        }
      }
      const run_mode = (context, mode) => {
        try {
          enter(context, mode);
        } catch (error) {
          core2.log_once(`visual mode ended after an error: ${error}`);
          leave_all();
        }
      };
      core2.claim_mode_keys(claim_key);
      core2.define_mode_replay?.(MODE_OWNER, {
        modes: CARET_KEY_MODES,
        run({ window: win, browser, rows, count }) {
          const record = modes.get(win);
          const [first_mode] = rows.keys();
          const name_of = (mode) => mode.replace("_", " ");
          if (!record || record.browser !== browser) return { ok: false, error: `Not in ${name_of(first_mode)} mode` };
          const row = rows.get(record.mode);
          if (row === void 0) return { ok: false, error: `Not in ${name_of(first_mode)} mode` };
          const keys = row.join(" ");
          record.typed.count = 0;
          record.typed.prefix = void 0;
          record.typed.pending = void 0;
          if (keys === "<Escape>") {
            leave(win, { drop_selection: true });
            return { ok: true };
          }
          const table = table_for(record.mode);
          const find_op = row.length > 1 ? table.ops.get(row.slice(0, -1).join(" ")) : void 0;
          const char = FIND_CHAR_OPS.has(find_op) ? captured_char_of(row.at(-1)) : void 0;
          const op = char === void 0 ? table.ops.get(keys) : find_op;
          if (op === void 0 || op === "which_key" || record.mode === "caret" && VISUAL_ONLY_OPS.has(op) || FIND_CHAR_OPS.has(op) && char === void 0) return { ok: false, error: "The keys do not run here" };
          try {
            run_op(record, op, Math.min(MAX_COUNT, Math.max(1, count)), char);
          } catch (error) {
            core2.log_once(`visual mode ended after an error: ${error}`);
            leave(win);
            return { ok: false, error: "The step did not run" };
          }
          return { ok: true };
        }
      });
      core2.define_command("mode.caret", { args: { keep: { type: "optional_int" } }, run: (context) => run_mode(context, "caret") });
      core2.define_command("mode.visual", { args: { line: { type: "optional_int" } }, run: (context) => run_mode(context, context.args.line === 1 ? "visual_line" : "visual") });
      core2.on_hello(() => {
        user_tables = /* @__PURE__ */ new Map();
        leave_all();
      });
      core2.watch_session([STATE_KEY], (_key, state) => {
        user_tables = read_caret_keys(state?.caret_keys);
        if (state?.enabled !== true) leave_all();
      });
      const on_pref = () => {
        if (!Services.prefs.getBoolPref(ENABLED_PREF, false)) leave_all();
      };
      Services.prefs.addObserver(ENABLED_PREF, on_pref);
      const on_caret_pref = () => {
        if (writing || holders.size === 0 || Services.prefs.getBoolPref(CARET_PREF, false) === true) return;
        holders.clear();
        writes(() => Services.prefs.clearUserPref(SAVED_PREF));
        leave_all();
      };
      Services.prefs.addObserver(CARET_PREF, on_caret_pref);
      core2.on_shut_down(() => {
        leave_all();
        Services.prefs.removeObserver(ENABLED_PREF, on_pref);
        Services.prefs.removeObserver(CARET_PREF, on_caret_pref);
      });
      core2.set_hello_flag("visual", true);
    }
  })(globalThis);
})();
