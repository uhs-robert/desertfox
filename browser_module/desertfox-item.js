// Generated from browser_module/sources/item.js by tools/build_browser_module.ts (just browser-module). Do not edit: change the source and build again.
"use strict";
(() => {
  // frame_script:browser_module/sources/item_frame.js
  var item_frame_default = `"use strict";
(() => {
  // browser_module/sources/frame_timers.js
  var { setTimeout, clearTimeout } = ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs");

  // src/content/item/pick.ts
  var middle = (low, high) => (low + high) / 2;
  var same_row = (a, b) => Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > Math.min(a.bottom - a.top, b.bottom - b.top) / 2;
  function step_from(boxes, from, direction) {
    const here = boxes[from];
    const sideways = direction === "left" || direction === "right";
    const sign = direction === "right" || direction === "down" ? 1 : -1;
    const extent = (box, across) => sideways !== across ? [box.left, box.right] : [box.top, box.bottom];
    const along = (box) => middle(...extent(box, false));
    const overlap = (a, b, across) => Math.min(extent(a, across)[1], extent(b, across)[1]) - Math.max(extent(a, across)[0], extent(b, across)[0]);
    const along_gap = (index) => Math.abs(along(boxes[index]) - along(here));
    const ahead = boxes.map((_, index) => index).filter((index) => sign * (along(boxes[index]) - along(here)) > 0 && (sideways ? overlap(boxes[index], here, true) > 0 : !same_row(here, boxes[index])));
    const aligned = ahead.filter((index) => overlap(boxes[index], here, true) > 0);
    const pool = aligned.length > 0 ? aligned : ahead;
    const nearest = boxes[pool.sort((a, b) => along_gap(a) - along_gap(b))[0]];
    const in_row = pool.filter((index) => overlap(boxes[index], nearest, false) > Math.min(...[boxes[index], nearest].map((box) => extent(box, false)[1] - extent(box, false)[0])) / 2);
    return in_row.sort((a, b) => overlap(boxes[b], here, true) - overlap(boxes[a], here, true) || along_gap(a) - along_gap(b))[0];
  }

  // browser_module/sources/item_frame.js
  var MESSAGE_PREFIX = "desertfox-browser-module:item-";
  var MAX_LISTS = 32;
  var MIN_SIDE_PX = 4;
  var MAX_SELECTED = 200;
  var STEP_REACH = 64;
  var MAX_LINK_BYTES = 44e3;
  var MOVED_PX = 2;
  var HOST_LISTS = [
    { root: "ul.AddonsCard-list", items: ":scope > li", main: "a.SearchResult-link" },
    { root: "ul.Home-SubjectShelf-list", items: ":scope > li" },
    { root: ".AddonReviewList-reviews-listing .Card-contents > ul", items: ":scope > li", main: "a[href*='/reviews/']" },
    { root: "#search-results .content-box", items: ":scope > article", main: "a.title" },
    { root: "section.topic-doc-list", items: ":scope > article" },
    { root: "section.forum--question-list", items: ":scope > article" },
    { root: ".sumo-card-grid .scroll-wrap", items: ":scope > .card", main: "a.expand-this-link" }
  ];
  var ARIA_LISTS = [
    { root: "[role=listbox]", items: "[role=option]" },
    { root: "[role=grid], [role=treegrid]", items: "[role=row]" },
    { root: "[role=feed]", items: "[role=article]" },
    { root: "[role=tree]", items: "[role=treeitem]" }
  ];
  var LISTS = [...HOST_LISTS, ...ARIA_LISTS];
  var TOGGLE = "[role=switch], [role=checkbox], [aria-pressed], input[type=checkbox]";
  var FOCUSABLE = "a[href], button, input, select, textarea, [tabindex]";
  var MOVES = ["down", "up", "left", "right"];
  var ALIGN = { align_top: "start", align_center: "center", align_bottom: "end" };
  var rules = () => globalThis.desertfox_content_page_rules;
  var inner_of = (win) => win?.windowGlobalChild?.innerWindowId;
  function page_now(inner) {
    const lent = rules();
    const win = content;
    if (!lent || !lent.module_on() || inner_of(win) !== inner) return { error: "changed" };
    const doc = win.document;
    const page = lent.page_of("restricted", doc);
    if (!page) return { error: "not_here" };
    if (doc.visibilityState !== "visible") return { error: "changed" };
    if (lent.holds_password(doc)) return { error: "login_form" };
    return { win, doc, page, lent };
  }
  var box_of = (element) => {
    const rect = element.getBoundingClientRect();
    return [rect.left, rect.top, rect.width, rect.height];
  };
  var items_of = (root, list) => [...root.querySelectorAll(list.items)].filter((item) => item.checkVisibility());
  var holds = (outer, node) => !!node && (outer === node || outer.contains(node));
  var deep_active = (doc) => {
    let active = doc.activeElement;
    while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
    return active;
  };
  var last_lists = null;
  var next_id = 1;
  function find_lists(win, doc) {
    const roots = [];
    for (const list of LISTS) {
      for (const root of doc.querySelectorAll(list.root)) {
        if (roots.length >= MAX_LISTS) return roots;
        if (roots.some((one) => one.root === root) || !root.checkVisibility() || items_of(root, list).length === 0) continue;
        const [left, top, width, height] = box_of(root);
        const shown_left = Math.max(0, left);
        const shown_top = Math.max(0, top);
        const shown = [shown_left, shown_top, Math.min(win.innerWidth, left + width) - shown_left, Math.min(win.innerHeight, top + height) - shown_top];
        if (shown[2] >= MIN_SIDE_PX && shown[3] >= MIN_SIDE_PX) roots.push({ root, list, shown });
      }
    }
    return roots;
  }
  addMessageListener(MESSAGE_PREFIX + "lists", ({ data }) => {
    const { req, inner } = data ?? {};
    if (!Number.isSafeInteger(req)) return;
    const reply = (fields) => sendAsyncMessage(MESSAGE_PREFIX + "listed", { req, inner, ...fields });
    last_lists = null;
    try {
      const page = page_now(inner);
      if (page.error) return reply({ error: page.error });
      const roots = find_lists(page.win, page.doc);
      if (roots.length === 0) return reply({ error: "nothing" });
      last_lists = { inner, url: content.location.href, by_id: /* @__PURE__ */ new Map() };
      const rows = [];
      for (const { root, list, shown } of roots) {
        const id = next_id++;
        last_lists.by_id.set(id, { root, list });
        rows.push([id, ...shown]);
      }
      reply({ dpr: page.win.devicePixelRatio, rows });
    } catch (_) {
      last_lists = null;
      reply({ error: "changed" });
    }
  });
  var record = null;
  var next_pending = 1;
  var END_EVENTS = ["pagehide", "visibilitychange", "focusin", "scroll", "resize"];
  var same_page = (owner, inner) => !!owner && owner.inner === inner && inner_of(content) === inner;
  var list_gone = (owner) => !owner.root.isConnected || !owner.root.checkVisibility();
  function end_record(tell) {
    const ended = record;
    if (!ended) return;
    record = null;
    for (const type of END_EVENTS) removeEventListener(type, on_event, true);
    ended.observer?.disconnect();
    if (ended.frame) content?.cancelAnimationFrame?.(ended.frame);
    if (tell) sendAsyncMessage(MESSAGE_PREFIX + "gone", { inner: ended.inner, session: ended.session });
  }
  function view_of(owner) {
    const items = items_of(owner.root, owner.list);
    let selected = [];
    if (owner.anchor) {
      const [from, to] = [items.indexOf(owner.anchor), items.indexOf(owner.item)].sort((a, b) => a - b);
      if (from >= 0) selected = items.slice(from, Math.min(to + 1, from + MAX_SELECTED)).map(box_of);
    }
    return { dpr: content.devicePixelRatio, cursor: owner.item.isConnected ? box_of(owner.item) : null, selected };
  }
  function report_later(owner) {
    if (owner.frame) return;
    owner.frame = content.requestAnimationFrame(() => {
      owner.frame = 0;
      if (record !== owner) return;
      if (!same_page(owner, owner.inner) || list_gone(owner)) return end_record(true);
      sendAsyncMessage(MESSAGE_PREFIX + "moved", { inner: owner.inner, session: owner.session, ...view_of(owner) });
    });
  }
  function on_event(event) {
    const owner = record;
    if (!owner) return;
    if (event.type === "pagehide" && event.target !== content?.document) return;
    if (event.type === "visibilitychange" && content?.document?.visibilityState === "visible") return;
    if (event.type === "scroll" || event.type === "resize") return report_later(owner);
    if (event.type === "focusin" && !rules()?.text_field(deep_active(content.document) ?? event.target)) return;
    end_record(true);
  }
  function start_item(doc, items) {
    const focused = deep_active(doc);
    const view_height = doc.defaultView.innerHeight;
    return items.find((item) => holds(item, focused)) ?? items.find((item) => {
      const [, top, , height] = box_of(item);
      return top + height > 0 && top < view_height;
    }) ?? items[0];
  }
  addMessageListener(MESSAGE_PREFIX + "begin", ({ data }) => {
    const { req, inner, session, list: list_id } = data ?? {};
    if (!Number.isSafeInteger(req)) return;
    const reply = (fields) => sendAsyncMessage(MESSAGE_PREFIX + "state", { req, inner, ...fields });
    try {
      end_record(false);
      const page = page_now(inner);
      if (page.error) return reply({ error: page.error });
      const picked = same_page(last_lists, inner) && content.location.href === last_lists.url ? last_lists.by_id.get(list_id) : void 0;
      last_lists = null;
      if (!picked || !Number.isSafeInteger(session) || list_gone(picked)) return reply({ error: "changed" });
      const items = items_of(picked.root, picked.list);
      if (items.length === 0) return reply({ error: "changed" });
      const item = start_item(page.doc, items);
      record = { session, inner, page: page.page, root: picked.root, list: picked.list, item, index: items.indexOf(item), anchor: void 0, pending: void 0, frame: 0, observer: void 0 };
      for (const type of END_EVENTS) addEventListener(type, on_event, true);
      const owner = record;
      owner.observer = new content.MutationObserver(() => report_later(owner));
      owner.observer.observe(page.doc.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "hidden", "style"] });
      reply(view_of(record));
    } catch (_) {
      end_record(false);
      reply({ error: "changed" });
    }
  });
  function step(items, from, direction) {
    const low = Math.max(0, from - STEP_REACH);
    const near = items.slice(low, from + STEP_REACH + 1);
    const next = step_from(near.map((item) => item.getBoundingClientRect()), from - low, direction);
    return next === void 0 ? void 0 : low + next;
  }
  function move(owner, items, op, count) {
    const held = items.indexOf(owner.item);
    let index = held === -1 ? Math.min(owner.index, items.length - 1) : held;
    if (op === "first") index = 0;
    else if (op === "last") index = items.length - 1;
    else if (MOVES.includes(op)) {
      for (let done = 0; done < count; done++) {
        const next = step(items, index, op);
        if (next === void 0) break;
        index = next;
      }
    }
    owner.index = index;
    owner.item = items[index];
    owner.item.scrollIntoView({ block: "nearest" });
  }
  function focused_in(owner) {
    const focused = deep_active(content.document);
    return focused && focused !== owner.item && holds(owner.item, focused) ? focused : void 0;
  }
  var first_shown = (scope, selector) => [...scope.querySelectorAll(selector)].find((element) => element.checkVisibility());
  var web_link_in = (item) => [...item.querySelectorAll("a[href]")].find((link) => rules().web_href(link) !== void 0 && link.checkVisibility());
  var main_of = (owner) => (owner.list.main ? first_shown(owner.item, owner.list.main) : void 0) ?? web_link_in(owner.item) ?? owner.item;
  function run_now(element) {
    if (rules().text_field(element)) element.focus();
    else element.click();
  }
  function press(owner, element) {
    if (!element || !element.checkVisibility()) return { act: "nothing" };
    if (owner.page.acts_at_once(element)) {
      run_now(element);
      return { act: "done" };
    }
    const box = box_of(element);
    owner.pending = { id: next_pending++, element, box, url: content.location.href, identity: rules().identity_of(element, owner.page) };
    return { act: "marked", pending: owner.pending.id, box };
  }
  function step_focus(owner, forward) {
    const elements = [...owner.item.querySelectorAll(FOCUSABLE)].filter((element) => element.tabIndex >= 0 && !element.disabled && element.checkVisibility());
    if (elements.length === 0) return;
    const focused = deep_active(content.document);
    const at = elements.findIndex((element) => holds(element, focused));
    const next = at === -1 ? forward ? 0 : elements.length - 1 : (at + (forward ? 1 : -1) + elements.length) % elements.length;
    elements[next].focus();
  }
  function range_links(owner, items) {
    const [from, to] = owner.anchor ? [items.indexOf(owner.anchor), items.indexOf(owner.item)].sort((a, b) => a - b) : [items.indexOf(owner.item), items.indexOf(owner.item)];
    if (from < 0) return [];
    const links = [];
    let bytes = 0;
    for (const item of items.slice(from, to + 1)) {
      const link = (owner.list.main ? first_shown(item, owner.list.main) : void 0) ?? web_link_in(item);
      const href = link ? rules().web_href(link) : void 0;
      if (href === void 0) continue;
      bytes += href.length + 3;
      if (bytes > MAX_LINK_BYTES) break;
      links.push(href);
    }
    return links;
  }
  function run_op(owner, op, count) {
    const items = items_of(owner.root, owner.list);
    if (items.length === 0) return void 0;
    if (!items.includes(owner.item) && op !== "redraw") move(owner, items, "stay", 1);
    if (MOVES.includes(op) || op === "first" || op === "last") move(owner, items, op, count);
    else if (Object.hasOwn(ALIGN, op)) owner.item.scrollIntoView({ block: ALIGN[op] });
    else if (op === "visual") owner.anchor = owner.item;
    else if (op === "end_visual") owner.anchor = void 0;
    else if (op === "other_end" && owner.anchor && !items.includes(owner.anchor)) owner.anchor = owner.item;
    else if (op === "other_end" && owner.anchor) {
      [owner.anchor, owner.item] = [owner.item, owner.anchor];
      owner.index = items.indexOf(owner.item);
      owner.item.scrollIntoView({ block: "nearest" });
    } else if (op === "focus_next" || op === "focus_prev") step_focus(owner, op === "focus_next");
    else if (op === "open") return press(owner, focused_in(owner) ?? main_of(owner));
    else if (op === "toggle") return press(owner, focused_in(owner) ?? first_shown(owner.item, TOGGLE));
    else if (op === "links") return { links: range_links(owner, items) };
    return {};
  }
  addMessageListener(MESSAGE_PREFIX + "op", ({ data }) => {
    const { req, inner, session, op, count } = data ?? {};
    if (!Number.isSafeInteger(req)) return;
    const reply = (fields) => sendAsyncMessage(MESSAGE_PREFIX + "state", { req, inner, ...fields });
    const owner = record;
    try {
      if (!owner || owner.session !== session || !same_page(owner, inner) || page_now(inner).error) return reply({ error: "gone" });
      owner.pending = void 0;
      if (list_gone(owner)) {
        end_record(false);
        return reply({ error: "gone" });
      }
      const done = run_op(owner, typeof op === "string" ? op : "redraw", Number.isSafeInteger(count) && count > 0 ? Math.min(count, 99) : 1);
      if (!done) {
        end_record(false);
        return reply({ error: "gone" });
      }
      reply({ ...view_of(owner), ...done });
    } catch (_) {
      end_record(false);
      reply({ error: "gone" });
    }
  });
  addMessageListener(MESSAGE_PREFIX + "confirm", ({ data }) => {
    const { req, inner, session, pending: pending_id, confirmed } = data ?? {};
    if (!Number.isSafeInteger(req)) return;
    const reply = (fields) => sendAsyncMessage(MESSAGE_PREFIX + "confirmed", { req, inner, ...fields });
    const owner = record;
    const pending = owner?.pending;
    try {
      if (!owner || owner.session !== session || !same_page(owner, inner) || page_now(inner).error || !pending || pending.id !== pending_id || content.location.href !== pending.url) return reply({ ok: false, error: "gone" });
      if (confirmed !== true) return reply({ ok: false, error: "needs_enter" });
      owner.pending = void 0;
      const { element } = pending;
      if (!element.isConnected || !element.checkVisibility()) return reply({ ok: false, error: "gone" });
      const [left, top] = box_of(element);
      if (Math.abs(left - pending.box[0]) > MOVED_PX || Math.abs(top - pending.box[1]) > MOVED_PX) return reply({ ok: false, error: "moved" });
      if (rules().identity_of(element, owner.page) !== pending.identity) return reply({ ok: false, error: "changed" });
      run_now(element);
      reply({ ok: true });
    } catch (_) {
      reply({ ok: false, error: "gone" });
    }
  });
  addMessageListener(MESSAGE_PREFIX + "drop", ({ data }) => {
    if (record && record.session === data?.session && record.pending?.id === data?.pending) record.pending = void 0;
  });
  addMessageListener(MESSAGE_PREFIX + "end", ({ data }) => {
    if (record && record.session === data?.session) end_record(false);
  });
})();
`;

  // src/content/item/pick.ts
  var middle = (low, high) => (low + high) / 2;
  var same_row = (a, b) => Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > Math.min(a.bottom - a.top, b.bottom - b.top) / 2;
  function step_from(boxes, from, direction) {
    const here = boxes[from];
    const sideways = direction === "left" || direction === "right";
    const sign = direction === "right" || direction === "down" ? 1 : -1;
    const extent = (box, across) => sideways !== across ? [box.left, box.right] : [box.top, box.bottom];
    const along = (box) => middle(...extent(box, false));
    const overlap = (a, b, across) => Math.min(extent(a, across)[1], extent(b, across)[1]) - Math.max(extent(a, across)[0], extent(b, across)[0]);
    const along_gap = (index) => Math.abs(along(boxes[index]) - along(here));
    const ahead = boxes.map((_, index) => index).filter((index) => sign * (along(boxes[index]) - along(here)) > 0 && (sideways ? overlap(boxes[index], here, true) > 0 : !same_row(here, boxes[index])));
    const aligned = ahead.filter((index) => overlap(boxes[index], here, true) > 0);
    const pool = aligned.length > 0 ? aligned : ahead;
    const nearest = boxes[pool.sort((a, b) => along_gap(a) - along_gap(b))[0]];
    const in_row = pool.filter((index) => overlap(boxes[index], nearest, false) > Math.min(...[boxes[index], nearest].map((box) => extent(box, false)[1] - extent(box, false)[0])) / 2);
    return in_row.sort((a, b) => overlap(boxes[b], here, true) - overlap(boxes[a], here, true) || along_gap(a) - along_gap(b))[0];
  }

  // browser_module/sources/item.js
  var scope = globalThis;
  var core = Services.desertfox_browser_module;
  if (typeof core === "object" && core !== null) {
    if (typeof scope.gBrowser === "object" && scope.gBrowser !== null) {
      try {
        core.adopt(Components.stack.filename.split(" -> ").pop());
      } catch (error) {
        Components.utils.reportError(`DesertFox browser module: the item feature failed to load: ${error}`);
      }
    } else {
      try {
        start(core);
      } catch (error) {
        core.log_once(`the item feature is off for this session: ${error}`);
      }
    }
  }
  function start(core2) {
    const missing = ["may_act", "on_shut_down", "on_hello", "watch_session", "send", "deep_active", "is_field", "set_hello_flag", "define_command", "claim_mode_keys", "enter_mode", "leave_mode", "share_item_lists", "page_hints", "hint_drawing", "add_frame_script_text"].find((name) => typeof core2[name] !== "function");
    if (missing) throw new Error(`the core has no ${missing}`);
    const ENABLED_PREF = "desertfox.browser_module.enabled";
    const STATE_KEY = "desertfox_browser_module_state";
    const MODE_OWNER = "item";
    const { ExtensionParent } = ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs");
    const ITEM_PAGES = {
      addons: [
        { root: "addon-list", items: "addon-card", sections: "section", main: ".addon-name-link", toggle: "[action=toggle-disabled]" },
        { root: "moz-page-nav", items: "moz-page-nav-button" }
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
        { root: "#errorsContent", items: ":scope > tr" }
      ],
      // Firefox View keeps each tab list in nested shadow roots, so `deep` finds the root, its rows and the main element through them. A row holds its link in its own shadow root.
      firefoxview: [{ root: "#fxview-tab-list[role=list]", items: "[role=listitem]", main: "#fxview-tab-row-main", deep: true }]
    };
    const ABOUT_NAME = /^about:([a-z]+)(?:[?#]|$)/i;
    function page_lists(doc) {
      if (doc?.nodePrincipal?.isSystemPrincipal !== true) return void 0;
      const name = ABOUT_NAME.exec(String(doc.documentURI ?? ""))?.[1]?.toLowerCase();
      return name !== void 0 && Object.hasOwn(ITEM_PAGES, name) ? ITEM_PAGES[name] : void 0;
    }
    const MAX_SHADOW_DEPTH = 6;
    function deep_all(scope2, selector, depth = 0) {
      const found = [...scope2.querySelectorAll(selector)];
      if (depth >= MAX_SHADOW_DEPTH) return found;
      for (const host of [scope2, ...scope2.querySelectorAll("*")]) {
        const shadow = host.openOrClosedShadowRoot;
        if (shadow) found.push(...deep_all(shadow, selector, depth + 1));
      }
      return found;
    }
    const query_all = (list, scope2, selector) => list.deep ? deep_all(scope2, selector) : [...scope2.querySelectorAll(selector)];
    const items_of = (root, list) => query_all(list, root, list.items).filter((item) => item.checkVisibility());
    function found_lists(doc) {
      const found = [];
      for (const list of page_lists(doc) ?? []) for (const root of query_all(list, doc, list.root)) if (items_of(root, list).length > 0) found.push({ root, list });
      return found;
    }
    function page_document(browser) {
      if (!browser || browser.isRemoteBrowser || browser.currentURI?.scheme !== "about") return void 0;
      return browser.contentDocument ?? void 0;
    }
    const tab_id_of = (tab) => {
      try {
        return ExtensionParent.apiManager.global.tabTracker.getId(tab);
      } catch (_) {
        return void 0;
      }
    };
    function holds(outer, node) {
      for (let at = node; at; at = at.parentNode ?? at.host) if (at === outer) return true;
      return false;
    }
    const STEP_REACH = 64;
    function step(items, from, direction) {
      const low = Math.max(0, from - STEP_REACH);
      const near = items.slice(low, from + STEP_REACH + 1);
      const next = step_from(near.map((item) => item.getBoundingClientRect()), from - low, direction);
      return next === void 0 ? void 0 : low + next;
    }
    const MOVES = /* @__PURE__ */ new Set(["down", "up", "left", "right"]);
    function index_after(record, items, op, count) {
      const held = items.indexOf(record.item);
      const from = held === -1 ? Math.min(record.index, items.length - 1) : held;
      if (op === "first") return 0;
      if (op === "last") return items.length - 1;
      if (op === "next_section" || op === "prev_section") {
        const starts = record.list.sections ? [...record.root.querySelectorAll(record.list.sections)].map((section) => items.findIndex((item) => section.contains(item))).filter((index2) => index2 >= 0).sort((a, b) => a - b) : [];
        const reached = op === "next_section" ? starts.filter((start2) => start2 > from) : starts.filter((start2) => start2 < from).reverse();
        return reached[count - 1] ?? reached.at(-1) ?? from;
      }
      let index = from;
      for (let done = 0; done < count; done++) {
        const next = step(items, index, op);
        if (next === void 0) break;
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
        if (block === "nearest") record.root.ensureElementIsVisible?.(item);
        else item.scrollIntoView({ block });
      } else item.scrollIntoView({ block });
      schedule_draw(record);
    }
    function start_item(doc, items) {
      const focused = core2.deep_active(doc);
      const view_height = doc.defaultView.innerHeight;
      return items.find((item) => holds(item, focused)) ?? items.find((item) => {
        const box = item.getBoundingClientRect();
        return box.bottom > 0 && box.top < view_height;
      }) ?? items[0];
    }
    function focused_in(record) {
      const focused = core2.deep_active(record.doc);
      return focused && focused !== record.item && holds(record.item, focused) ? focused : void 0;
    }
    function hand_to_list(record) {
      if (!holds(record.root, core2.deep_active(record.doc))) record.root.focus();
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
      press(record, focused ?? (record.list.toggle ? record.item.querySelector(record.list.toggle) : void 0));
    }
    function press(record, element) {
      if (!element) return;
      const press_entry = core2.page_hints()?.press;
      if (typeof press_entry !== "function") return core2.log_once("item mode pressed nothing: chrome hints lend no press");
      press_entry(record.win, element);
    }
    const CONTROLS = "a[href], button, input, select, textarea, moz-toggle, moz-button, moz-checkbox";
    const FOCUSABLE = `${CONTROLS}, [tabindex]`;
    const tab_stop = (list, element) => element.tabIndex >= 0 || list.deep && element.tabIndex === -1 && element.matches(CONTROLS);
    function step_focus(record, forward) {
      const stops = query_all(record.list, record.item, FOCUSABLE).filter((element) => tab_stop(record.list, element) && !element.disabled && element.checkVisibility());
      const elements = stops.filter((element) => !stops.some((outer) => outer !== element && holds(outer, element)));
      if (elements.length === 0) return;
      const focused = core2.deep_active(record.doc);
      const at = elements.findIndex((element) => holds(element, focused));
      const next = at === -1 ? forward ? 0 : elements.length - 1 : (at + (forward ? 1 : -1) + elements.length) % elements.length;
      elements[next].focus();
    }
    const NOTICE_MIN_GAP_MS = 250;
    const last_notice_at = /* @__PURE__ */ new WeakMap();
    function notify(record, notice) {
      const tab_id = tab_id_of(record.tab);
      const now = Date.now();
      if (tab_id === void 0 || now - (last_notice_at.get(record.tab) ?? Number.NEGATIVE_INFINITY) < NOTICE_MIN_GAP_MS) return;
      last_notice_at.set(record.tab, now);
      const sent = core2.send("notice.show", { tab_id, notice });
      if (!sent.ok) core2.log_once(`the item notice was not sent: ${sent.problem}`);
    }
    function range_rows(record) {
      const items = items_of(record.root, record.list);
      if (record.mode !== "item_visual") return items.includes(record.item) ? [record.item] : [];
      const [from, to] = [items.indexOf(record.anchor), items.indexOf(record.item)].sort((a, b) => a - b);
      return from < 0 ? [] : items.slice(from, to + 1);
    }
    const web_link_in = (list, item) => query_all(list, item, "a[href]").find((link) => /^https?:\/\/\S+$/i.test(link.href) && link.checkVisibility() && !link.hidden && link.getAttribute("is") !== "moz-support-link");
    function open_links(record, op) {
      const rows = range_rows(record);
      const links = rows.map((item) => web_link_in(record.list, item)).filter((link) => link !== void 0);
      const open_link = core2.page_hints()?.open_link;
      if (typeof open_link !== "function") return notify(record, "item_range_refused");
      if (links.length === 0) return notify(record, "item_no_link");
      if (record.mode === "item_visual") switch_mode(record, "item");
      const [first, ...rest] = links;
      for (const link of op === "open_range" ? [...rest, first] : links) open_link(record.win, link, op === "open_range" && link === first ? "here" : "background");
    }
    const is_on = (element) => element.pressed === true || element.checked === true || element.getAttribute("aria-checked") === "true" || element.getAttribute("aria-pressed") === "true";
    function toggle_range(record) {
      const rows = range_rows(record);
      const toggles = rows.map((item) => record.list.toggle ? item.querySelector(record.list.toggle) : null);
      const grants = core2.page_hints()?.grants;
      const anchor_toggle = toggles[rows.indexOf(record.anchor)];
      if (record.mode !== "item_visual" || !anchor_toggle || typeof grants !== "function" || toggles.some((toggle2) => toggle2 && grants(record.win, toggle2))) return notify(record, "item_range_refused");
      const target = !is_on(anchor_toggle);
      for (const toggle2 of toggles.reverse()) if (toggle2 && is_on(toggle2) !== target) press(record, toggle2);
    }
    function switch_mode(record, mode) {
      if (record.mode === mode) return;
      record.mode = mode;
      if (record.content) content_op(record, mode === "item_visual" ? "visual" : "end_visual", 1);
      else record.anchor = mode === "item_visual" ? record.item : void 0;
      report(record, mode);
      schedule_draw(record);
    }
    function escape(record) {
      if (record.mode === "item_visual") switch_mode(record, "item");
      else leave(record.win);
    }
    function run_op(record, op, count) {
      if (record.content) return run_content_op(record, op, count);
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
    const ITEM_KEY_OPS = ["down", "up", "left", "right", "first", "last", "next_section", "prev_section", "align_top", "align_center", "align_bottom", "open", "open_background", "toggle", "focus_next", "focus_prev", "visual", "end_visual", "other_end", "toggle_range", "open_range", "escape", "none"];
    const ITEM_KEY_MODES = ["item", "item_visual"];
    const MAX_KEY_ROWS = 32;
    const MAX_KEY_TOKENS = 2;
    const MAX_COUNT = 99;
    const KEY_TOKEN = /^[^\s\p{Cc}\p{Cf}]{1,24}$/u;
    const is_record = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
    const EMPTY_TABLE = { ops: /* @__PURE__ */ new Map(), prefixes: /* @__PURE__ */ new Set() };
    function table_of(rows) {
      if (!Array.isArray(rows) || rows.length > MAX_KEY_ROWS) return void 0;
      const ops = /* @__PURE__ */ new Map();
      const prefixes = /* @__PURE__ */ new Set();
      for (const row of rows) {
        const keys = is_record(row) && Array.isArray(row.keys) ? row.keys : [];
        if (!is_record(row) || typeof row.op !== "string" || keys.length === 0 || keys.length > MAX_KEY_TOKENS || !keys.every((key) => typeof key === "string" && KEY_TOKEN.test(key))) return void 0;
        if (keys.includes("<Escape>")) continue;
        const joined = keys.join(" ");
        if (ops.has(joined) || prefixes.has(joined) || keys.length > 1 && ops.has(keys[0])) return void 0;
        if (keys.length > 1) prefixes.add(keys[0]);
        ops.set(joined, ITEM_KEY_OPS.includes(row.op) ? row.op : "none");
      }
      return { ops, prefixes };
    }
    function read_item_keys(value) {
      const tables = /* @__PURE__ */ new Map();
      if (!is_record(value)) return tables;
      for (const mode of ITEM_KEY_MODES) {
        const table = value[mode] === void 0 ? void 0 : table_of(value[mode]);
        if (table) tables.set(mode, table);
      }
      return tables;
    }
    let user_tables = /* @__PURE__ */ new Map();
    const table_for = (mode) => user_tables.get(mode) ?? EMPTY_TABLE;
    const MAX_COUNT_EVENTS = 6;
    const fresh_typed = () => ({ count: 0, count_events: [], prefix: void 0, prefix_event: void 0, row_keys: void 0 });
    function op_after(record, table, token, event) {
      const typed = record.typed;
      const prefix = typed.prefix;
      typed.prefix = void 0;
      const after_prefix = prefix === void 0 ? void 0 : table.ops.get(`${prefix} ${token}`);
      typed.row_keys = after_prefix === void 0 ? [token] : [prefix, token];
      if (after_prefix !== void 0) return after_prefix;
      if (/^[1-9]$/.test(token) || token === "0" && typed.count > 0) {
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
    function walk_path(win, events) {
      const walk = core2.key_walk?.(win, { hint_leaves: true, root_list: false, return_focus_to: core2.focused_element?.(win) });
      if (!walk) return;
      try {
        for (const event of events) walk.feed(event);
      } finally {
        walk.end();
      }
    }
    function shows_key_list(win, record, token) {
      const keys = core2.walk_tree?.(win)?.children;
      return is_record(keys) && Object.hasOwn(keys, token) && keys[token]?.native === "help.whichkey" && core2.show_root_list?.(win, `keymap:${record.mode}`) === true;
    }
    const list_gone = (record) => !record.root.isConnected || !record.root.checkVisibility();
    function claim_key({ window: win, browser, document: document2, token, event }) {
      const record = modes.get(win);
      if (!record || record.browser !== browser || (document2 ?? null) !== record.doc) return false;
      if (record.content ? browser.innerWindowID !== record.inner : list_gone(record)) {
        leave(win);
        return false;
      }
      try {
        if (token === "<Escape>") {
          const escaped_mode = record.mode;
          record.typed = fresh_typed();
          escape(record);
          core2.macro_report?.(win, browser, escaped_mode, [token], 0, event);
          return true;
        }
        const { prefix, prefix_event, count_events } = record.typed;
        let op = op_after(record, table_for(record.mode), token, event);
        if (op === void 0 && shows_key_list(win, record, token)) {
          record.typed = fresh_typed();
          return true;
        }
        if (op === void 0 && record.mode === "item_visual") {
          switch_mode(record, "item");
          op = op_after(record, table_for("item"), token, event);
        }
        if (op === "count" || op === "prefix") return true;
        const typed_count = record.typed.count;
        const count = Math.max(1, typed_count);
        record.typed.count = 0;
        record.typed.count_events = [];
        if (op === void 0 && (prefix !== void 0 || count_events.length > 0)) {
          walk_path(win, [...count_events, ...prefix === void 0 ? [] : [prefix_event], event]);
          return true;
        }
        if (op === void 0) return false;
        const row_mode = record.mode;
        const row_keys = record.typed.row_keys;
        const ran = run_op(record, op, count) ?? true;
        if (op !== "none") core2.macro_report?.(win, browser, row_mode, row_keys, typed_count, event);
        return ran;
      } catch (error) {
        core2.log_once(`item mode ended after an error: ${error}`);
        leave(win);
      }
      return true;
    }
    const REFUSED_ON_REPLAY = ["open", "open_background", "toggle", "toggle_range", "open_range"];
    function replay_row(record, keys, count) {
      const row_keys = keys.join(" ");
      if (row_keys === "<Escape>") {
        record.typed = fresh_typed();
        escape(record);
        return { ok: true };
      }
      const op = table_for(record.mode).ops.get(row_keys);
      if (op === void 0 || op === "none") return { ok: false, error: "The keys do not run here" };
      if (REFUSED_ON_REPLAY.includes(op)) return { ok: false, error: "A macro cannot press a page control" };
      run_op(record, op, Math.min(MAX_COUNT, Math.max(1, count)));
      return { ok: true };
    }
    const MAX_SELECTED = 200;
    const CURSOR_STYLE = "position: fixed; box-sizing: border-box; border: 2px solid Highlight; border-radius: 3px;";
    const SELECTED_STYLE = "position: fixed; box-sizing: border-box; background: color-mix(in srgb, Highlight 18%, transparent);";
    function schedule_draw(record) {
      if (record.frame || modes.get(record.win) !== record) return;
      record.frame = record.win.requestAnimationFrame(() => {
        record.frame = 0;
        if (modes.get(record.win) !== record) return;
        if (!record.content && list_gone(record)) return void leave(record.win);
        try {
          if (record.content) draw_boxes(record, content_boxes(record));
          else draw(record);
        } catch (error) {
          core2.log_once(`item mode ended after an error: ${error}`);
          leave(record.win);
        }
      });
    }
    function clipped(area, box) {
      const left = Math.max(area.left, box.left);
      const top = Math.max(area.top, box.top);
      const right = Math.min(area.right, box.left + box.width);
      const bottom = Math.min(area.bottom, box.top + box.height);
      return right > left && bottom > top ? { left, top, width: right - left, height: bottom - top } : void 0;
    }
    function box_node(doc, box, style) {
      const node = doc.createElementNS("http://www.w3.org/1999/xhtml", "div");
      node.style.cssText = `${style} left: ${Math.round(box.left)}px; top: ${Math.round(box.top)}px; width: ${Math.round(box.width)}px; height: ${Math.round(box.height)}px;`;
      return node;
    }
    function draw(record) {
      const drawing = core2.hint_drawing();
      if (typeof drawing?.make_layer !== "function" || typeof drawing.window_box !== "function") return outline(record);
      const { win } = record;
      const area = record.browser.getBoundingClientRect();
      const shown = (item) => clipped(area, drawing.window_box(win, item));
      const selected = [];
      if (record.mode === "item_visual" && record.anchor) {
        const items = items_of(record.root, record.list);
        const [from, to] = [items.indexOf(record.anchor), items.indexOf(record.item)].sort((a, b) => a - b);
        if (from >= 0) for (const item of items.slice(from, Math.min(to + 1, from + MAX_SELECTED))) selected.push(shown(item));
      }
      draw_boxes(record, { cursor: shown(record.item), selected });
    }
    function draw_boxes(record, { cursor, selected }) {
      const { win } = record;
      if (!record.layer) {
        record.layer = core2.hint_drawing().make_layer(win.document, "", true);
        win.document.documentElement.append(record.layer.host);
      }
      const nodes = selected.filter(Boolean).map((box) => box_node(win.document, box, SELECTED_STYLE));
      if (cursor) nodes.push(box_node(win.document, cursor, CURSOR_STYLE));
      record.layer.box.replaceChildren(...nodes);
    }
    function outline(record) {
      if (record.outlined?.item === record.item) return;
      restore_outline(record);
      record.outlined = { item: record.item, value: record.item.style.outline };
      record.item.style.outline = "2px solid Highlight";
    }
    function restore_outline(record) {
      if (!record.outlined) return;
      record.outlined.item.style.outline = record.outlined.value;
      record.outlined = void 0;
    }
    const MESSAGE_PREFIX = "desertfox-browser-module:item-";
    const { setTimeout, clearTimeout } = ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs");
    const REPLY_MS = 1500;
    const MAX_REPLY_BYTES = 65536;
    const MAX_LISTS = 32;
    const MAX_PIXEL_RATIO = 16;
    const MAX_PAGE_PX = 1e7;
    const MIN_SIDE_PX = 4;
    const LIST_ERRORS = { not_here: "This hint does not run on this page", login_form: "This hint does not run on this page", changed: "The page changed", nothing: "Nothing to hint here" };
    const PRESS_ACTS = ["done", "nothing", "marked"];
    const json_bytes = (value) => {
      try {
        return new TextEncoder().encode(JSON.stringify(value)).length;
      } catch (_) {
        return Infinity;
      }
    };
    let next_request = 1;
    let next_session = 1;
    const awaiting = /* @__PURE__ */ new Map();
    const message_listeners = [];
    function on_message(name, handler) {
      const listener = (message) => {
        try {
          if (is_record(message.data)) handler(message.target, message.data);
        } catch (error) {
          core2.log_once(`an item mode message was dropped after an error: ${error}`);
        }
      };
      Services.mm.addMessageListener(MESSAGE_PREFIX + name, listener);
      message_listeners.push([MESSAGE_PREFIX + name, listener]);
    }
    function send_to(browser, name, data) {
      try {
        browser.messageManager.sendAsyncMessage(MESSAGE_PREFIX + name, data);
        return true;
      } catch (_) {
        return false;
      }
    }
    function ask(browser, inner, name, fields, expects) {
      const req = next_request++;
      return new Promise((resolve) => {
        const timer = setTimeout(() => settle(void 0), REPLY_MS);
        const settle = (data) => {
          if (!awaiting.delete(req)) return;
          clearTimeout(timer);
          resolve(data);
        };
        awaiting.set(req, { browser, inner, expects, settle });
        if (!send_to(browser, name, { req, inner, ...fields })) settle(void 0);
      });
    }
    for (const expects of ["listed", "state", "confirmed"]) {
      on_message(expects, (browser, data) => {
        const asked = awaiting.get(data.req);
        if (!asked || asked.expects !== expects || asked.browser !== browser || data.inner !== asked.inner || browser.innerWindowID !== asked.inner) return;
        asked.settle(json_bytes(data) > MAX_REPLY_BYTES ? void 0 : data);
      });
    }
    const content_record_of = (browser, data) => [...modes.values()].find((record) => record.content && record.browser === browser && data.inner === record.inner && data.session === record.session);
    on_message("gone", (browser, data) => {
      const record = content_record_of(browser, data);
      if (record) leave_record(record);
    });
    on_message("moved", (browser, data) => {
      const record = content_record_of(browser, data);
      if (!record || json_bytes(data) > MAX_REPLY_BYTES) return;
      const view = checked_view(data);
      if (!view) return leave_record(record);
      record.view = view;
      schedule_draw(record);
    });
    const leave_record = (record) => modes.get(record.win) === record && leave(record.win);
    function checked_box(value) {
      if (!Array.isArray(value) || value.length !== 4 || !value.every((number) => typeof number === "number" && Number.isFinite(number) && Math.abs(number) <= MAX_PAGE_PX)) return void 0;
      const [left, top, width, height] = value;
      return width >= 0 && height >= 0 ? { left, top, width, height } : void 0;
    }
    function checked_view({ dpr, cursor, selected }) {
      if (typeof dpr !== "number" || !(dpr > 0 && dpr <= MAX_PIXEL_RATIO) || !Array.isArray(selected) || selected.length > MAX_SELECTED) return void 0;
      const cursor_box = cursor === null ? null : checked_box(cursor);
      const selected_boxes = selected.map(checked_box);
      if (cursor_box === void 0 || selected_boxes.includes(void 0)) return void 0;
      return { dpr, cursor: cursor_box, selected: selected_boxes };
    }
    function window_box_of(win, browser, dpr, box) {
      const rect = browser.getBoundingClientRect();
      const area = { left: rect.left, top: rect.top, right: rect.left + rect.width, bottom: rect.top + rect.height };
      const scale = dpr / (win.devicePixelRatio || 1);
      return clipped(area, { left: area.left + box.left * scale, top: area.top + box.top * scale, width: box.width * scale, height: box.height * scale });
    }
    function content_boxes(record) {
      const { view } = record;
      if (!view) return { cursor: void 0, selected: [] };
      const mapped = (box) => window_box_of(record.win, record.browser, view.dpr, box);
      return { cursor: view.cursor && mapped(view.cursor), selected: record.mode === "item_visual" ? view.selected.map(mapped) : [] };
    }
    async function content_lists(win, browser) {
      if (core2.content_pages?.()?.labels(browser) !== "restricted") return { error: LIST_ERRORS.not_here };
      const inner = browser.innerWindowID;
      const data = await ask(browser, inner, "lists", {}, "listed");
      if (!data || browser.innerWindowID !== inner) return { error: LIST_ERRORS.changed };
      if (data.error !== void 0) return { error: (typeof data.error === "string" && Object.hasOwn(LIST_ERRORS, data.error) ? LIST_ERRORS[data.error] : void 0) ?? LIST_ERRORS.changed };
      const { dpr, rows } = data;
      if (!Array.isArray(rows) || rows.length > MAX_LISTS || typeof dpr !== "number" || !(dpr > 0 && dpr <= MAX_PIXEL_RATIO)) return { error: LIST_ERRORS.changed };
      const seen = /* @__PURE__ */ new Set();
      const targets = [];
      for (const row of rows) {
        const box = Array.isArray(row) && row.length === 5 ? checked_box(row.slice(1)) : void 0;
        if (!box || !Number.isSafeInteger(row[0]) || seen.has(row[0])) return { error: LIST_ERRORS.changed };
        seen.add(row[0]);
        const shown = window_box_of(win, browser, dpr, box);
        if (shown && shown.width >= MIN_SIDE_PX && shown.height >= MIN_SIDE_PX) targets.push({ remote_id: row[0], box: shown, place: "window" });
      }
      return targets.length > 0 ? { targets } : { error: LIST_ERRORS.nothing };
    }
    function content_request(record, name, fields, then) {
      record.chain = record.chain.then(async () => {
        if (modes.get(record.win) !== record) return;
        if (record.browser.innerWindowID !== record.inner) return leave_record(record);
        for (const heard of [...record.mark_ends]) heard();
        const data = await ask(record.browser, record.inner, name, { session: record.session, ...fields }, "state");
        if (modes.get(record.win) !== record) return;
        const view = data && data.error === void 0 ? checked_view(data) : void 0;
        if (!view) return leave_record(record);
        record.view = view;
        schedule_draw(record);
        then?.(data);
      }).catch((error) => {
        core2.log_once(`item mode ended after an error: ${error}`);
        leave_record(record);
      });
    }
    const content_op = (record, op, count, then) => content_request(record, "op", { op, count }, then);
    function marked_press(record, pending) {
      return {
        pick(_id, confirmed) {
          if (modes.get(record.win) !== record || record.browser.innerWindowID !== record.inner) return Promise.resolve({ ok: false, error: "The page changed" });
          return ask(record.browser, record.inner, "confirm", { session: record.session, pending, confirmed: confirmed === true }, "confirmed").then((data) => data?.ok === true ? { ok: true } : { ok: false, error: "The row's target changed" });
        },
        clear: () => void send_to(record.browser, "drop", { inner: record.inner, session: record.session, pending }),
        on_gone(heard) {
          record.mark_ends.add(heard);
          return () => record.mark_ends.delete(heard);
        }
      };
    }
    function press_marked(record, data) {
      if (!PRESS_ACTS.includes(data.act)) return leave_record(record);
      if (data.act !== "marked") return;
      const box = checked_box(data.box);
      const press_content = core2.page_hints()?.press_content;
      if (!box || !Number.isSafeInteger(data.pending)) return leave_record(record);
      if (typeof press_content !== "function") return core2.log_once("item mode pressed nothing: chrome hints lend no content press");
      const shown = window_box_of(record.win, record.browser, record.view.dpr, box);
      if (shown) press_content(record.win, record.browser, shown, marked_press(record, data.pending));
    }
    function open_content_links(record, op, data) {
      const open2 = core2.page_hints()?.open_content_link;
      const web_address = core2.content_pages?.()?.web_address;
      if (!Array.isArray(data.links) || !data.links.every((link) => typeof link === "string")) return leave_record(record);
      if (typeof open2 !== "function" || typeof web_address !== "function") return notify(record, "item_range_refused");
      const links = data.links.filter((link) => web_address(link) !== void 0);
      if (links.length === 0) return notify(record, "item_no_link");
      if (record.mode === "item_visual") switch_mode(record, "item");
      if (op === "open_background") return void links.forEach((link) => open2(record.win, record.browser, link, "background"));
      const [first, ...rest] = links;
      for (const link of rest) open2(record.win, record.browser, link, "background");
      open2(record.win, record.browser, first, "here");
    }
    function run_content_op(record, op, count) {
      if (op === "toggle_range") return notify(record, "item_range_refused");
      if (op === "escape") return escape(record);
      if (op === "visual") return switch_mode(record, "item_visual");
      if (op === "end_visual") return switch_mode(record, "item");
      if (op === "other_end" && record.mode !== "item_visual") return;
      if (op === "open" || op === "toggle") return content_op(record, op, 1, (data) => press_marked(record, data));
      if (op === "open_background" || op === "open_range") return content_op(record, "links", 1, (data) => open_content_links(record, op, data));
      if (op === "none") return;
      content_op(record, op, count);
    }
    function enter_content(context) {
      const { window: win, browser, tab, target } = context;
      if (win.gBrowser.selectedBrowser !== browser || browser.isRemoteBrowser !== true || core2.content_pages?.()?.labels(browser) !== "restricted") return;
      if (typeof core2.hint_drawing()?.make_layer !== "function" || target.inner !== browser.innerWindowID) return;
      leave(win, { quiet: true });
      const record = { content: true, win, browser, tab, doc: null, inner: browser.innerWindowID, session: next_session++, mode: "item", typed: fresh_typed(), undo: [], frame: 0, layer: void 0, view: void 0, chain: Promise.resolve(), mark_ends: /* @__PURE__ */ new Set() };
      modes.set(win, record);
      core2.enter_mode(win, MODE_OWNER, () => leave(win));
      try {
        const end = () => leave(win);
        listen(record, win, "unload", end);
        listen(record, win, "deactivate", end);
        listen(record, win.gBrowser.tabContainer, "TabSelect", () => win.gBrowser.selectedTab !== record.tab && end());
        const progress = {
          onLocationChange(changed, web_progress, _request, _location, flags) {
            if (changed === browser && web_progress?.isTopLevel !== false && !(flags & Components.interfaces.nsIWebProgressListener.LOCATION_CHANGE_SAME_DOCUMENT)) end();
          }
        };
        win.gBrowser.addTabsProgressListener(progress);
        record.undo.push(() => win.gBrowser.removeTabsProgressListener(progress));
        const redraw = () => schedule_draw(record);
        listen(record, win, "resize", redraw);
        const resize_observer = new win.ResizeObserver(redraw);
        resize_observer.observe(browser);
        record.undo.push(() => resize_observer.disconnect());
        record.undo.push(() => [...record.mark_ends].forEach((heard) => heard()));
        record.undo.push(() => send_to(browser, "end", { inner: record.inner, session: record.session }));
        report(record, "item");
        content_request(record, "begin", { list: target.content_list });
      } catch (error) {
        core2.log_once(`item mode ended after an error: ${error}`);
        leave(win);
      }
    }
    const modes = /* @__PURE__ */ new Map();
    function report(record, mode) {
      const tab_id = tab_id_of(record.tab);
      if (tab_id === void 0) return core2.log_once("the item mode was not reported: the tab has no id");
      const sent = core2.send("visual.report", { tab_id, mode });
      if (!sent.ok) core2.log_once(`the item mode was not reported: ${sent.problem}`);
    }
    function leave(win, { quiet = false } = {}) {
      const record = modes.get(win);
      if (!record) return;
      modes.delete(win);
      core2.leave_mode(win, MODE_OWNER);
      const steps = [...record.undo.splice(0), () => record.frame && win.cancelAnimationFrame(record.frame), () => record.layer?.host.remove(), () => restore_outline(record), () => !quiet && report(record, "normal")];
      for (const undo of steps) {
        try {
          undo();
        } catch (error) {
          core2.log_once(`an item mode step at its end failed: ${error}`);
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
    const takes_typing = (element) => core2.is_field(element) || element?.isRemoteBrowser === true;
    function enter(context) {
      const { window: win, browser, tab, target } = context;
      if (!win || !browser || !tab || !core2.may_act(win) || win.gBrowser?.selectedTab !== tab) return;
      if (is_record(target) && Number.isSafeInteger(target.content_list)) return enter_content(context);
      const doc = page_document(browser);
      if (!doc) return;
      const found = found_lists(doc).find(({ root }) => root === target);
      if (!found) return;
      const item = start_item(doc, items_of(found.root, found.list));
      leave(win, { quiet: true });
      const record = { win, browser, tab, doc, root: found.root, list: found.list, item, index: 0, mode: "item", anchor: void 0, typed: fresh_typed(), undo: [], frame: 0, layer: void 0, outlined: void 0 };
      modes.set(win, record);
      core2.enter_mode(win, MODE_OWNER, () => leave(win));
      try {
        const end = () => leave(win);
        const view = doc.defaultView;
        listen(record, win, "unload", end);
        listen(record, win, "deactivate", end);
        listen(record, win.gBrowser.tabContainer, "TabSelect", () => win.gBrowser.selectedTab !== record.tab && end());
        listen(record, view, "pagehide", end);
        listen(record, view, "focusin", () => takes_typing(core2.deep_active(doc)) && end(), true);
        const redraw = () => schedule_draw(record);
        listen(record, view, "scroll", redraw, true);
        listen(record, win, "resize", redraw);
        const resize_observer = new win.ResizeObserver(redraw);
        resize_observer.observe(browser);
        record.undo.push(() => resize_observer.disconnect());
        const observer = new view.MutationObserver(redraw);
        observer.observe(doc.documentElement, { childList: true, subtree: true });
        record.undo.push(() => observer.disconnect());
        if (record.list.selects) put_cursor(record, record.item, "nearest");
        report(record, "item");
        schedule_draw(record);
      } catch (error) {
        core2.log_once(`item mode ended after an error: ${error}`);
        leave(win);
      }
    }
    core2.claim_mode_keys(claim_key, { remote: true });
    core2.define_command("mode.item", {
      args: {},
      run: (context) => {
        try {
          enter(context);
        } catch (error) {
          core2.log_once(`item mode ended after an error: ${error}`);
          leave_all();
        }
      }
    });
    core2.define_mode_replay?.(MODE_OWNER, {
      modes: ITEM_KEY_MODES,
      async run({ window: win, browser, rows, count }) {
        const record = modes.get(win);
        if (!record || record.browser !== browser) return { ok: false, error: "Not in item mode" };
        try {
          if (record.content) await record.chain;
          if (modes.get(win) !== record) return { ok: false, error: "Not in item mode" };
          if (record.content ? browser.innerWindowID !== record.inner : list_gone(record)) {
            leave(win);
            return { ok: false, error: "Not in item mode" };
          }
          const keys = rows.get(record.mode);
          if (!keys) return { ok: false, error: `Not in ${[...rows.keys()][0].replace("_", " ")} mode` };
          const done = replay_row(record, keys, count);
          if (!done.ok || !record.content || modes.get(win) !== record) return done;
          await record.chain;
          return modes.get(win) === record ? done : { ok: false, error: "The step did not run" };
        } catch (error) {
          core2.log_once(`item mode ended after an error: ${error}`);
          leave(win);
          return { ok: false, error: "The step did not run" };
        }
      }
    });
    core2.share_item_lists({ lists: (doc) => found_lists(doc).map(({ root }) => root), content_lists });
    core2.add_frame_script_text(item_frame_default);
    core2.on_hello(() => {
      user_tables = /* @__PURE__ */ new Map();
      leave_all();
    });
    core2.watch_session([STATE_KEY], (_key, state) => {
      user_tables = read_item_keys(state?.item_keys);
      if (state?.enabled !== true) leave_all();
    });
    const on_pref = () => {
      if (!Services.prefs.getBoolPref(ENABLED_PREF, false)) leave_all();
    };
    Services.prefs.addObserver(ENABLED_PREF, on_pref);
    core2.on_shut_down(() => {
      leave_all();
      Services.prefs.removeObserver(ENABLED_PREF, on_pref);
      for (const [name, listener] of message_listeners.splice(0)) Services.mm.removeMessageListener(name, listener);
      for (const asked of [...awaiting.values()]) asked.settle(void 0);
    });
    core2.set_hello_flag("item_mode", true);
    core2.set_hello_flag("item_keys_2", true);
    core2.set_hello_flag("item_ranges", true);
  }
})();
