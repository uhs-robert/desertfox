// DesertFox browser module, the item feature: item mode on Firefox's own about: pages that run in this process (about:addons, about:downloads, about:config, about:processes, about:support, about:profiles, about:policies, about:firefoxview). See docs/design/browser_module.md, "Item mode on about: pages".
// `I` labels the lists of a fixed row table (ITEM_PAGES), and the pick runs `mode.item` with the list as its `target`. One list starts at once. The mode moves a cursor over the list's rows, and the bar shows ITEM, or VISUAL while a range is marked.
// The keys come from the state's `item_keys` tables, through the core's mode key claim. A key with no row runs as in normal mode, as on a web page. Enter and Space press an element of the row through chrome hints' own pick (`press` of the page hint entry), so a control that grants waits for the user's Enter.
// Ctrl+Enter opens the row's web link in a background tab. In a range, Enter opens the first link here and the rest in background tabs, and Space sets every toggle like the anchor's, except where a toggle waits for the user's Enter. Those refuse with a notice.
// The box around the row is drawn in the browser window's own document, never in the page, so the page cannot see or move it. The page is only read. The writes are the focus that Tab moves, the downloads list's own selection and, with no chrome hints to draw with, an outline on the row that goes back at the end.
// The mode ends on Escape, a tab switch, a page that goes away, a closing window, the window losing the focus, a text field taking the focus, the list leaving the page, a new DesertFox, the module or the setting turning off, and an error here.
// In a window it asks the core to load it into the core sandbox, where it defines the command once per process.

(function desertfox_browser_module_item(scope) {
  "use strict";
  const core = Services.desertfox_browser_module;
  if (typeof core !== "object" || core === null) return;
  if (typeof scope.gBrowser === "object" && scope.gBrowser !== null) {
    try {
      core.adopt(Components.stack.filename.split(" -> ").pop());
    } catch (error) {
      Components.utils.reportError(`DesertFox browser module: the item feature failed to load: ${error}`);
    }
    return;
  }
  // A failed start must not reach the core's `adopt`, which would turn the whole module off. The feature stays off instead, so the extension sends it no `I`.
  try {
    start(core);
  } catch (error) {
    core.log_once(`the item feature is off for this session: ${error}`);
  }

  function start(core) {
    const missing = ["may_act", "on_shut_down", "on_hello", "watch_session", "send", "deep_active", "is_field", "set_hello_flag", "define_command", "claim_mode_keys", "enter_mode", "leave_mode", "share_item_lists", "page_hints", "hint_drawing"].find((name) => typeof core[name] !== "function");
    if (missing) throw new Error(`the core has no ${missing}`);
    const ENABLED_PREF = "desertfox.browser_module.enabled";
    const STATE_KEY = "desertfox_browser_module_state";
    const MODE_OWNER = "item";
    const { ExtensionParent } = ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs");

    // ---- The row table: per about: page, its lists. `root` finds a list, `items` its rows under the root, `sections` the groups `}` and `{` step between, `main` the element Enter presses and `toggle` the one Space presses.
    // A downloads row has no element of its own to press. `selects` makes each move choose the row, and Enter and Space go on to Firefox's own list, which opens the chosen file or pauses and resumes it under its own rules.
    const ITEM_PAGES = {
      addons: [
        { root: "addon-list", items: "addon-card", sections: "section", main: ".addon-name-link", toggle: "[action=toggle-disabled]" },
        { root: "moz-page-nav", items: "moz-page-nav-button" },
      ],
      downloads: [{ root: "#downloadsListBox", items: ":scope > richlistitem", selects: true }],
      config: [{ root: "#prefs", items: ":scope > tr", main: ".cell-edit button", toggle: ".button-toggle" }],
      processes: [{ root: "#process-tbody", items: ":scope > tr" }],
      // about:support has no stable table ids, so one list takes the rows of every top-level table, and each is a section. A feature row holds nested tables, which stay out of the list.
      support: [{ root: "#contents", items: ":scope > table > * > tr", sections: ":scope > table" }],
      profiles: [{ root: "#profiles", items: ":scope > div" }],
      policies: [
        { root: "moz-page-nav", items: "moz-page-nav-button" },
        { root: "#activeContent", items: ":scope > tr" },
        { root: "#documentationContent", items: ":scope > tbody.collapsible > tr" },
        { root: "#errorsContent", items: ":scope > tr" },
      ],
      // Firefox View keeps each tab list in nested shadow roots, so `deep` finds the root, its rows and the main element through them. A row holds its link in its own shadow root.
      firefoxview: [{ root: "#fxview-tab-list[role=list]", items: "[role=listitem]", main: "#fxview-tab-row-main", deep: true }],
    };
    const ABOUT_NAME = /^about:([a-z]+)(?:[?#]|$)/i;

    // The table's lists for a page document, only for a page of Firefox's own (the system principal).
    function page_lists(doc) {
      if (doc?.nodePrincipal?.isSystemPrincipal !== true) return undefined;
      const name = ABOUT_NAME.exec(String(doc.documentURI ?? ""))?.[1]?.toLowerCase();
      return name !== undefined && Object.hasOwn(ITEM_PAGES, name) ? ITEM_PAGES[name] : undefined;
    }

    // Every match of a fixed selector under `scope`, entering the shadow roots of the page on the way (and the scope's own). Read only, and capped in depth.
    const MAX_SHADOW_DEPTH = 6;
    function deep_all(scope, selector, depth = 0) {
      const found = [...scope.querySelectorAll(selector)];
      if (depth >= MAX_SHADOW_DEPTH) return found;
      for (const host of [scope, ...scope.querySelectorAll("*")]) {
        const shadow = host.openOrClosedShadowRoot;
        if (shadow) found.push(...deep_all(shadow, selector, depth + 1));
      }
      return found;
    }
    const query_all = (list, scope, selector) => (list.deep ? deep_all(scope, selector) : [...scope.querySelectorAll(selector)]);

    const items_of = (root, list) => query_all(list, root, list.items).filter((item) => item.checkVisibility());

    // The roots of the page's lists that hold a row that shows, each with its table row.
    function found_lists(doc) {
      const found = [];
      for (const list of page_lists(doc) ?? []) for (const root of query_all(list, doc, list.root)) if (items_of(root, list).length > 0) found.push({ root, list });
      return found;
    }

    // The tab's page document, only for a page in this process.
    function page_document(browser) {
      if (!browser || browser.isRemoteBrowser || browser.currentURI?.scheme !== "about") return undefined;
      return browser.contentDocument ?? undefined;
    }

    const tab_id_of = (tab) => {
      try {
        return ExtensionParent.apiManager.global.tabTracker.getId(tab);
      } catch (_) {
        return undefined;
      }
    };

    // `node` sits in `outer`, through shadow roots too.
    function holds(outer, node) {
      for (let at = node; at; at = at.parentNode ?? at.host) if (at === outer) return true;
      return false;
    }

    // ---- Moves. step_from is the web item mode's (src/content/item/pick.ts), copied because this file has no build step. test/browser_module/item.test.ts holds the two to the same answers.

    const middle = (low, high) => (low + high) / 2;
    const same_row = (a, b) => Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > Math.min(a.bottom - a.top, b.bottom - b.top) / 2;
    function step_from(boxes, from, direction) {
      const here = boxes[from];
      const sideways = direction === "left" || direction === "right";
      const sign = direction === "right" || direction === "down" ? 1 : -1;
      const extent = (box, across) => (sideways !== across ? [box.left, box.right] : [box.top, box.bottom]);
      const along = (box) => middle(...extent(box, false));
      const overlap = (a, b, across) => Math.min(extent(a, across)[1], extent(b, across)[1]) - Math.max(extent(a, across)[0], extent(b, across)[0]);
      const along_gap = (index) => Math.abs(along(boxes[index]) - along(here));
      const ahead = boxes.map((_, index) => index).filter((index) => sign * (along(boxes[index]) - along(here)) > 0 && (sideways ? overlap(boxes[index], here, true) > 0 : !same_row(here, boxes[index])));
      const aligned = ahead.filter((index) => overlap(boxes[index], here, true) > 0);
      const pool = aligned.length > 0 ? aligned : ahead;
      if (pool.length === 0) return undefined;
      const nearest = boxes[pool.sort((a, b) => along_gap(a) - along_gap(b))[0]];
      const in_row = pool.filter((index) => overlap(boxes[index], nearest, false) > Math.min(...[boxes[index], nearest].map((box) => extent(box, false)[1] - extent(box, false)[0])) / 2);
      return in_row.sort((a, b) => overlap(boxes[b], here, true) - overlap(boxes[a], here, true) || along_gap(a) - along_gap(b))[0];
    }

    // about:config lists about 6000 rows, so a step reads the boxes of the rows near the cursor only. No list of the table is a grid wider than this.
    const STEP_REACH = 64;
    function step(items, from, direction) {
      const low = Math.max(0, from - STEP_REACH);
      const near = items.slice(low, from + STEP_REACH + 1);
      const next = step_from(near.map((item) => item.getBoundingClientRect()), from - low, direction);
      return next === undefined ? undefined : low + next;
    }

    const MOVES = new Set(["down", "up", "left", "right"]);

    function index_after(record, items, op, count) {
      // A row the page took away leaves the cursor at its place in the list.
      const held = items.indexOf(record.item);
      const from = held === -1 ? Math.min(record.index, items.length - 1) : held;
      if (op === "first") return 0;
      if (op === "last") return items.length - 1;
      if (op === "next_section" || op === "prev_section") {
        const starts = record.list.sections ? [...record.root.querySelectorAll(record.list.sections)].map((section) => items.findIndex((item) => section.contains(item))).filter((index) => index >= 0).sort((a, b) => a - b) : [];
        const reached = op === "next_section" ? starts.filter((start) => start > from) : starts.filter((start) => start < from).reverse();
        return reached[count - 1] ?? reached.at(-1) ?? from;
      }
      let index = from;
      for (let done = 0; done < count; done++) {
        const next = step(items, index, op);
        if (next === undefined) break;
        index = next;
      }
      return index;
    }

    function move(record, op, count) {
      const items = items_of(record.root, record.list);
      if (items.length === 0) return;
      record.index = index_after(record, items, op, count);
      put_cursor(record, items[record.index], "nearest");
    }

    function put_cursor(record, item, block) {
      record.item = item;
      if (record.list.selects) {
        record.root.selectedItem = item;
        // A move only keeps the row in view. An align key puts it where it names, which the list's own scroll call cannot do.
        if (block === "nearest") record.root.ensureElementIsVisible?.(item);
        else item.scrollIntoView({ block });
      } else item.scrollIntoView({ block });
      schedule_draw(record);
    }

    // The row the mode starts on: the one that holds the focus, else the first that shows in the view, else the first.
    function start_item(doc, items) {
      const focused = core.deep_active(doc);
      const view_height = doc.defaultView.innerHeight;
      return items.find((item) => holds(item, focused)) ?? items.find((item) => {
        const box = item.getBoundingClientRect();
        return box.bottom > 0 && box.top < view_height;
      }) ?? items[0];
    }

    // ---- Acts. Each goes through chrome hints' own pick of the element, with its checks and its Enter for a control that grants.

    // The focused element inside the row, which Enter and Space press first, as they would with the page's own keys.
    function focused_in(record) {
      const focused = core.deep_active(record.doc);
      return focused && focused !== record.item && holds(record.item, focused) ? focused : undefined;
    }

    // A row of a `selects` list hands Enter and Space on to the list, whose own keypress handler acts on the key this keydown leaves alone. Gecko sends the keypress to the element focused by then.
    function hand_to_list(record) {
      if (!holds(record.root, core.deep_active(record.doc))) record.root.focus();
      record.root.selectedItem = record.item;
      return "page";
    }

    function open(record) {
      const focused = focused_in(record);
      if (record.list.selects && !focused) return hand_to_list(record);
      press(record, focused ?? (record.list.main && query_all(record.list, record.item, record.list.main)[0]) ?? record.item);
    }

    function toggle(record) {
      const focused = focused_in(record);
      if (record.list.selects && !focused) return hand_to_list(record);
      press(record, focused ?? (record.list.toggle ? record.item.querySelector(record.list.toggle) : undefined));
    }

    function press(record, element) {
      if (!element) return;
      const press_entry = core.page_hints()?.press;
      if (typeof press_entry !== "function") return core.log_once("item mode pressed nothing: chrome hints lend no press");
      press_entry(record.win, element);
    }

    const FOCUSABLE = "a[href], button, input, select, textarea, [tabindex], moz-toggle, moz-button, moz-checkbox";
    function step_focus(record, forward) {
      const elements = [...record.item.querySelectorAll(FOCUSABLE)].filter((element) => element.tabIndex >= 0 && !element.disabled && element.checkVisibility());
      if (elements.length === 0) return;
      const focused = core.deep_active(record.doc);
      const at = elements.findIndex((element) => holds(element, focused));
      const next = at === -1 ? (forward ? 0 : elements.length - 1) : (at + (forward ? 1 : -1) + elements.length) % elements.length;
      elements[next].focus();
    }

    // ---- Ranges and background tabs. They run on a page's own rows only, and a range whose toggles wait for the user's Enter is refused.

    const NOTICE_MIN_GAP_MS = 250;
    const last_notice_at = new WeakMap();
    function notify(record, notice) {
      const tab_id = tab_id_of(record.tab);
      const now = Date.now();
      if (tab_id === undefined || now - (last_notice_at.get(record.tab) ?? Number.NEGATIVE_INFINITY) < NOTICE_MIN_GAP_MS) return;
      last_notice_at.set(record.tab, now);
      const sent = core.send("notice.show", { tab_id, notice });
      if (!sent.ok) core.log_once(`the item notice was not sent: ${sent.problem}`);
    }

    // The rows of the visual range, or the cursor's row outside it. Empty when the range reaches a row the page took away.
    function range_rows(record) {
      const items = items_of(record.root, record.list);
      if (record.mode !== "item_visual") return items.includes(record.item) ? [record.item] : [];
      const [from, to] = [items.indexOf(record.anchor), items.indexOf(record.item)].sort((a, b) => a - b);
      return from < 0 ? [] : items.slice(from, to + 1);
    }

    // chrome hints opens the address again and takes a web address only. This pick only chooses which row has a link, so a row with none is skipped, as on the web. A hidden link is no link: every about:addons card holds hidden badge links to a support page.
    const web_link_in = (list, item) => query_all(list, item, "a[href]").find((link) => /^https?:\/\/\S+$/i.test(link.href) && link.checkVisibility() && !link.hidden && link.getAttribute("is") !== "moz-support-link");

    // open_background: every linked row of the range in a background tab. open_range: the first one in this tab, after the rest are in background tabs.
    function open_links(record, op) {
      const rows = range_rows(record);
      const links = rows.map((item) => web_link_in(record.list, item)).filter((link) => link !== undefined);
      const open_link = core.page_hints()?.open_link;
      if (typeof open_link !== "function") return notify(record, "item_range_refused");
      if (links.length === 0) return notify(record, "item_no_link");
      if (record.mode === "item_visual") switch_mode(record, "item");
      const [first, ...rest] = links;
      for (const link of op === "open_range" ? [...rest, first] : links) open_link(record.win, link, op === "open_range" && link === first ? "here" : "background");
    }

    const is_on = (element) => element.pressed === true || element.checked === true || element.getAttribute("aria-checked") === "true" || element.getAttribute("aria-pressed") === "true";

    // Sets every toggle of the range to the opposite of the anchor's, one press each, from the last row to the first. A toggle that waits for the user's Enter (the page hints' `grants`) refuses the whole range before any press, so no write is confirmed in bulk.
    function toggle_range(record) {
      const rows = range_rows(record);
      const toggles = rows.map((item) => (record.list.toggle ? item.querySelector(record.list.toggle) : null));
      const grants = core.page_hints()?.grants;
      const anchor_toggle = toggles[rows.indexOf(record.anchor)];
      if (record.mode !== "item_visual" || !anchor_toggle || typeof grants !== "function" || toggles.some((toggle) => toggle && grants(record.win, toggle))) return notify(record, "item_range_refused");
      const target = !is_on(anchor_toggle);
      for (const toggle of toggles.reverse()) if (toggle && is_on(toggle) !== target) press(record, toggle);
    }

    function switch_mode(record, mode) {
      if (record.mode === mode) return;
      record.mode = mode;
      record.anchor = mode === "item_visual" ? record.item : undefined;
      report(record, mode);
      schedule_draw(record);
    }

    // Escape, and a key bound to `mode.escape`: a range goes back to item mode, and item mode ends.
    function escape(record) {
      if (record.mode === "item_visual") switch_mode(record, "item");
      else leave(record.win);
    }

    // Undefined, or "page" for a key that goes on to the page.
    function run_op(record, op, count) {
      if (MOVES.has(op) || op === "first" || op === "last" || op === "next_section" || op === "prev_section") move(record, op, count);
      else if (op.startsWith("align_")) put_cursor(record, record.item, { align_top: "start", align_center: "center", align_bottom: "end" }[op] ?? "nearest");
      else if (op === "open") return open(record);
      else if (op === "toggle") return toggle(record);
      else if (op === "focus_next" || op === "focus_prev") step_focus(record, op === "focus_next");
      else if (op === "visual") switch_mode(record, "item_visual");
      else if (op === "end_visual") switch_mode(record, "item");
      else if (op === "other_end" && record.anchor) {
        const reached = record.anchor;
        record.anchor = record.item;
        put_cursor(record, reached, "nearest");
      } else if (op === "escape") escape(record);
      else if (op === "open_background" || op === "open_range") open_links(record, op);
      else if (op === "toggle_range") toggle_range(record);
    }

    // ---- The key tables. A table maps key tokens (joined by one space) to an op, and its prefixes are the first tokens of its two-token rows.

    // A copy of ITEM_KEY_OPS, ITEM_KEY_MODES and the row limits in src/shared/browser_module_protocol.ts. test/browser_module/item.test.ts keeps them equal.
    const ITEM_KEY_OPS = ["down", "up", "left", "right", "first", "last", "next_section", "prev_section", "align_top", "align_center", "align_bottom", "open", "open_background", "toggle", "focus_next", "focus_prev", "visual", "end_visual", "other_end", "toggle_range", "open_range", "escape", "none"];
    const ITEM_KEY_MODES = ["item", "item_visual"];
    const MAX_KEY_ROWS = 32;
    const MAX_KEY_TOKENS = 2;
    const MAX_COUNT = 99;
    const KEY_TOKEN = /^[^\s\p{Cc}\p{Cf}]{1,24}$/u;
    const is_record = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
    const EMPTY_TABLE = { ops: new Map(), prefixes: new Set() };

    // item_keys_of in the protocol: the rows came from the extension, so each is checked again here. A bad table is undefined, and its mode takes Escape alone. A row with an op this file does not know runs as `none`, and an Escape row is skipped.
    function table_of(rows) {
      if (!Array.isArray(rows) || rows.length > MAX_KEY_ROWS) return undefined;
      const ops = new Map();
      const prefixes = new Set();
      for (const row of rows) {
        const keys = is_record(row) && Array.isArray(row.keys) ? row.keys : [];
        if (!is_record(row) || typeof row.op !== "string" || keys.length === 0 || keys.length > MAX_KEY_TOKENS || !keys.every((key) => typeof key === "string" && KEY_TOKEN.test(key))) return undefined;
        if (keys.includes("<Escape>")) continue;
        const joined = keys.join(" ");
        // One row that begins another would hide it.
        if (ops.has(joined) || prefixes.has(joined) || (keys.length > 1 && ops.has(keys[0]))) return undefined;
        if (keys.length > 1) prefixes.add(keys[0]);
        ops.set(joined, ITEM_KEY_OPS.includes(row.op) ? row.op : "none");
      }
      return { ops, prefixes };
    }

    function read_item_keys(value) {
      const tables = new Map();
      if (!is_record(value)) return tables;
      for (const mode of ITEM_KEY_MODES) {
        const table = value[mode] === undefined ? undefined : table_of(value[mode]);
        if (table) tables.set(mode, table);
      }
      return tables;
    }

    let user_tables = new Map();
    const table_for = (mode) => user_tables.get(mode) ?? EMPTY_TABLE;

    // The normal walk takes at most this many count digits (MAX_COUNT_DIGITS in desertfox-commands.js).
    const MAX_COUNT_EVENTS = 6;
    const fresh_typed = () => ({ count: 0, count_events: [], prefix: undefined, prefix_event: undefined });

    // The op `token` ends in `table`, after the record's half-typed prefix, or undefined. A count and a prefix sit on the record, so they end with the mode.
    function op_after(record, table, token, event) {
      const typed = record.typed;
      const prefix = typed.prefix;
      typed.prefix = undefined;
      const after_prefix = prefix === undefined ? undefined : table.ops.get(`${prefix} ${token}`);
      if (after_prefix !== undefined) return after_prefix;
      if (/^[1-9]$/.test(token) || (token === "0" && typed.count > 0)) {
        typed.count = Math.min(MAX_COUNT, typed.count * 10 + Number(token));
        if (typed.count_events.length < MAX_COUNT_EVENTS) typed.count_events.push(event);
        return "count";
      }
      if (table.prefixes.has(token)) {
        typed.prefix = token;
        typed.prefix_event = event;
        return "prefix";
      }
      return table.ops.get(token);
    }

    // A held prefix and a key that ends no row of it are a normal key of two (`g` then `t`), so the normal walk gets both keys here and runs the leaf, as the media mode's pass paths do. A count typed before them goes to the walk first, so `3J` moves three tabs as on a web page.
    function walk_path(win, events) {
      const walk = core.key_walk?.(win, { hint_leaves: true, root_list: false, return_focus_to: core.focused_element?.(win) });
      if (!walk) return;
      try {
        for (const event of events) walk.feed(event);
      } finally {
        walk.end();
      }
    }

    // about:policies hides a list in place when its tab changes, so a root that stays attached but shows nothing ends the mode too.
    const list_gone = (record) => !record.root.isConnected || !record.root.checkVisibility();

    function claim_key({ window: win, browser, document, token, event }) {
      const record = modes.get(win);
      if (!record || record.browser !== browser || document !== record.doc) return false;
      if (list_gone(record)) {
        leave(win);
        return false;
      }
      try {
        if (token === "<Escape>") {
          record.typed = fresh_typed();
          escape(record);
          return true;
        }
        const { prefix, prefix_event, count_events } = record.typed;
        let op = op_after(record, table_for(record.mode), token, event);
        // A key that marks no range in item_visual ends the range, and then runs as in item mode.
        if (op === undefined && record.mode === "item_visual") {
          switch_mode(record, "item");
          op = op_after(record, table_for("item"), token, event);
        }
        if (op === "count" || op === "prefix") return true;
        const count = Math.max(1, record.typed.count);
        record.typed.count = 0;
        record.typed.count_events = [];
        if (op === undefined && (prefix !== undefined || count_events.length > 0)) {
          walk_path(win, [...count_events, ...(prefix === undefined ? [] : [prefix_event]), event]);
          return true;
        }
        if (op === undefined) return false;
        return run_op(record, op, count) ?? true;
      } catch (error) {
        // An error ends the mode, so a broken move never keeps keys.
        core.log_once(`item mode ended after an error: ${error}`);
        leave(win);
      }
      return true;
    }

    // ---- The box: the cursor's row, and in item_visual the rows of the range, drawn in the browser window's document over the tab's page.

    const MAX_MARKS = 200;
    const CURSOR_STYLE = "position: fixed; box-sizing: border-box; border: 2px solid Highlight; border-radius: 3px;";
    const MARK_STYLE = "position: fixed; box-sizing: border-box; background: color-mix(in srgb, Highlight 18%, transparent);";

    function schedule_draw(record) {
      if (record.frame || modes.get(record.win) !== record) return;
      record.frame = record.win.requestAnimationFrame(() => {
        record.frame = 0;
        if (modes.get(record.win) !== record) return;
        if (list_gone(record)) return void leave(record.win);
        try {
          draw(record);
        } catch (error) {
          core.log_once(`item mode ended after an error: ${error}`);
          leave(record.win);
        }
      });
    }

    // A box clipped to the tab's page, or undefined where none of it shows.
    function clipped(area, box) {
      const left = Math.max(area.left, box.left);
      const top = Math.max(area.top, box.top);
      const right = Math.min(area.right, box.left + box.width);
      const bottom = Math.min(area.bottom, box.top + box.height);
      return right > left && bottom > top ? { left, top, width: right - left, height: bottom - top } : undefined;
    }

    function box_node(doc, box, style) {
      const node = doc.createElementNS("http://www.w3.org/1999/xhtml", "div");
      node.style.cssText = `${style} left: ${Math.round(box.left)}px; top: ${Math.round(box.top)}px; width: ${Math.round(box.width)}px; height: ${Math.round(box.height)}px;`;
      return node;
    }

    function draw(record) {
      const drawing = core.hint_drawing();
      if (typeof drawing?.make_layer !== "function" || typeof drawing.window_box !== "function") return outline(record);
      const { win } = record;
      if (!record.layer) {
        record.layer = drawing.make_layer(win.document, "", true);
        win.document.documentElement.append(record.layer.host);
      }
      const area = record.browser.getBoundingClientRect();
      const shown = (item) => clipped(area, drawing.window_box(win, item));
      const nodes = [];
      if (record.mode === "item_visual" && record.anchor) {
        const items = items_of(record.root, record.list);
        const [from, to] = [items.indexOf(record.anchor), items.indexOf(record.item)].sort((a, b) => a - b);
        if (from >= 0) for (const item of items.slice(from, Math.min(to + 1, from + MAX_MARKS))) {
          const box = shown(item);
          if (box) nodes.push(box_node(win.document, box, MARK_STYLE));
        }
      }
      const cursor = shown(record.item);
      if (cursor) nodes.push(box_node(win.document, cursor, CURSOR_STYLE));
      record.layer.box.replaceChildren(...nodes);
    }

    // With no drawing lent (chrome hints off), the row gets an outline of its own, and its own value goes back when the cursor moves or the mode ends.
    function outline(record) {
      if (record.outlined?.item === record.item) return;
      restore_outline(record);
      record.outlined = { item: record.item, value: record.item.style.outline };
      record.item.style.outline = "2px solid Highlight";
    }
    function restore_outline(record) {
      if (!record.outlined) return;
      record.outlined.item.style.outline = record.outlined.value;
      record.outlined = undefined;
    }

    // ---- Entering and leaving.

    const modes = new Map();

    function report(record, mode) {
      const tab_id = tab_id_of(record.tab);
      if (tab_id === undefined) return core.log_once("the item mode was not reported: the tab has no id");
      const sent = core.send("visual.report", { tab_id, mode });
      if (!sent.ok) core.log_once(`the item mode was not reported: ${sent.problem}`);
    }

    // `quiet` leaves the report to the mode that replaces this one. Every step runs, so no listener or box stays behind a step that throws.
    function leave(win, { quiet = false } = {}) {
      const record = modes.get(win);
      if (!record) return;
      modes.delete(win);
      core.leave_mode(win, MODE_OWNER);
      const steps = [...record.undo.splice(0), () => record.frame && win.cancelAnimationFrame(record.frame), () => record.layer?.host.remove(), () => restore_outline(record), () => !quiet && report(record, "normal")];
      for (const undo of steps) {
        try {
          undo();
        } catch (error) {
          core.log_once(`an item mode step at its end failed: ${error}`);
        }
      }
    }

    const leave_all = () => {
      for (const win of [...modes.keys()]) leave(win);
    };

    function listen(record, target, type, listener, capture = false) {
      target.addEventListener(type, listener, capture);
      record.undo.push(() => target.removeEventListener(type, listener, capture));
    }

    // A frame of another process (an extension's options in about:addons) may hold a field this process cannot see, so it counts as one.
    const takes_typing = (element) => core.is_field(element) || element?.isRemoteBrowser === true;

    function enter(context) {
      const { window: win, browser, tab, target } = context;
      if (!win || !browser || !tab || !core.may_act(win) || win.gBrowser?.selectedTab !== tab) return;
      const doc = page_document(browser);
      if (!doc) return;
      const found = found_lists(doc).find(({ root }) => root === target);
      if (!found) return;
      // Read before the quiet leave: a throw after it would leave no mode to report the end, and the bar would keep ITEM.
      const item = start_item(doc, items_of(found.root, found.list));
      leave(win, { quiet: true });
      const record = { win, browser, tab, doc, root: found.root, list: found.list, item, index: 0, mode: "item", anchor: undefined, typed: fresh_typed(), undo: [], frame: 0, layer: undefined, outlined: undefined };
      modes.set(win, record);
      // Another feature's mode of the window (caret, visual or the media mode) ends here, and a later one ends this.
      core.enter_mode(win, MODE_OWNER, () => leave(win));
      try {
        const end = () => leave(win);
        const view = doc.defaultView;
        listen(record, win, "unload", end);
        listen(record, win, "deactivate", end);
        // Firefox also fires TabSelect for the tab that stays selected (measured), so only a switch to another tab counts.
        listen(record, win.gBrowser.tabContainer, "TabSelect", () => win.gBrowser.selectedTab !== record.tab && end());
        listen(record, view, "pagehide", end);
        listen(record, view, "focusin", () => takes_typing(core.deep_active(doc)) && end(), true);
        const redraw = () => schedule_draw(record);
        listen(record, view, "scroll", redraw, true);
        listen(record, win, "resize", redraw);
        // A sidebar or a docked DevTools moves the browser element with no window resize.
        const resize_observer = new win.ResizeObserver(redraw);
        resize_observer.observe(browser);
        record.undo.push(() => resize_observer.disconnect());
        // about:addons swaps its list for a detail view in the same document, and the mode ends with its list.
        const observer = new view.MutationObserver(redraw);
        observer.observe(doc.documentElement, { childList: true, subtree: true });
        record.undo.push(() => observer.disconnect());
        if (record.list.selects) put_cursor(record, record.item, "nearest");
        report(record, "item");
        schedule_draw(record);
      } catch (error) {
        core.log_once(`item mode ended after an error: ${error}`);
        leave(win);
      }
    }

    core.claim_mode_keys(claim_key);
    core.define_command("mode.item", {
      args: {},
      run: (context) => {
        try {
          enter(context);
        } catch (error) {
          core.log_once(`item mode ended after an error: ${error}`);
          leave_all();
        }
      },
    });
    core.share_item_lists({ lists: (doc) => found_lists(doc).map(({ root }) => root) });

    // A new DesertFox writes its own tables, so the last one's go. The setting off, the consent setting or the toolbar switch off, and the module shutting down end the modes. None of them sends a key.
    core.on_hello(() => {
      user_tables = new Map();
      leave_all();
    });
    core.watch_session([STATE_KEY], (_key, state) => {
      user_tables = read_item_keys(state?.item_keys);
      if (state?.enabled !== true) leave_all();
    });
    const on_pref = () => {
      if (!Services.prefs.getBoolPref(ENABLED_PREF, false)) leave_all();
    };
    Services.prefs.addObserver(ENABLED_PREF, on_pref);
    core.on_shut_down(() => {
      leave_all();
      Services.prefs.removeObserver(ENABLED_PREF, on_pref);
    });
    // Said last, so the extension sends `I` only to a module that runs it.
    core.set_hello_flag("item_mode", true);
    core.set_hello_flag("item_keys_2", true);
    core.set_hello_flag("item_ranges", true);
  }
})(this);
