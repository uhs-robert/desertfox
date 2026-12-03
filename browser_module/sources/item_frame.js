// The item feature's frame script, in each tab's process: item mode on the hosts of Firefox's restricted list (addons.mozilla.org, support.mozilla.org), where no content script runs. See docs/design/browser_module.md, "Item mode on restricted hosts".
// tools/build_browser_module.ts bundles it with the web item mode's step (src/content/item/pick.ts) into text that browser_module/sources/item.js loads.
// The page rule, the plain link rule and a target's identity are the content hints frame script's (desertfox-content-hints.js), lent on the frame scripts' shared global. So the two scripts cannot disagree on which page they serve or what acts at once.
//
// The trust rule: this script holds the lists, the rows and the cursor. Chrome gets ids and boxes in the page's pixels, and for Ctrl+Enter and a range the rows' web addresses.
// Chrome sends ops by name. A plain link and a text field act at once. Any other press waits: this script keeps the element and answers with its box, chrome marks it, and only the user's own Enter in chrome sends `confirmed: true` back.
// Every request names the document it was made for, and this script checks the page rule and the document again before it reads or acts. The mode stays across a change of the address inside the page, as on the web. A pick and a press still need the address they were made at.

import { step_from } from "../../src/content/item/pick.ts";

const MESSAGE_PREFIX = "desertfox-browser-module:item-";
const MAX_LISTS = 32;
const MIN_SIDE_PX = 4;
// The rows of a range that get a selected box, as the about: record caps them.
const MAX_SELECTED = 200;
// A row's step reads the boxes of the rows near the cursor only, as on the about: pages.
const STEP_REACH = 64;
// The addresses of a range stay under chrome's reply limit of 64 KB, with room for MAX_SELECTED selected boxes in the same reply.
const MAX_LINK_BYTES = 44000;
// A press that waits is checked again at the user's Enter: the element moved at most this far.
const MOVED_PX = 2;

// The lists of the restricted hosts. The AMO rows were read from the live pages in Firefox 161. SUMO answers an automated browser with a challenge page, so its rows come from its own templates (mozilla/kitsune). `main` is what Enter presses, else the row's first web link.
const HOST_LISTS = [
  { root: "ul.AddonsCard-list", items: ":scope > li", main: "a.SearchResult-link" },
  { root: "ul.Home-SubjectShelf-list", items: ":scope > li" },
  { root: ".AddonReviewList-reviews-listing .Card-contents > ul", items: ":scope > li", main: "a[href*='/reviews/']" },
  { root: "#search-results .content-box", items: ":scope > article", main: "a.title" },
  { root: "section.topic-doc-list", items: ":scope > article" },
  { root: "section.forum--question-list", items: ":scope > article" },
  { root: ".sumo-card-grid .scroll-wrap", items: ":scope > .card", main: "a.expand-this-link" },
];
// The lists a page names with ARIA roles, so a list a later redesign adds that way works too.
const ARIA_LISTS = [
  { root: "[role=listbox]", items: "[role=option]" },
  { root: "[role=grid], [role=treegrid]", items: "[role=row]" },
  { root: "[role=feed]", items: "[role=article]" },
  { root: "[role=tree]", items: "[role=treeitem]" },
];
const LISTS = [...HOST_LISTS, ...ARIA_LISTS];
const TOGGLE = "[role=switch], [role=checkbox], [aria-pressed], input[type=checkbox]";
const FOCUSABLE = "a[href], button, input, select, textarea, [tabindex]";
const MOVES = ["down", "up", "left", "right"];
const ALIGN = { align_top: "start", align_center: "center", align_bottom: "end" };

const rules = () => globalThis.desertfox_content_page_rules;
const inner_of = (win) => win?.windowGlobalChild?.innerWindowId;

// The page as this process sees it, when item mode may run there: the module on, the document asked about, a restricted host, shown, with no password field.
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

const box_of = (element) => {
  const rect = element.getBoundingClientRect();
  return [rect.left, rect.top, rect.width, rect.height];
};
const items_of = (root, list) => [...root.querySelectorAll(list.items)].filter((item) => item.checkVisibility());
const holds = (outer, node) => !!node && (outer === node || outer.contains(node));
const deep_active = (doc) => {
  let active = doc.activeElement;
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
  return active;
};

// ---- Lists: the `I` pass. The roots of the last pass wait here by id for the pick.

let last_lists = null;
let next_id = 1;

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
    last_lists = { inner, url: content.location.href, by_id: new Map() };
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

// ---- The mode: one record per tab, from `begin` to its end.

let record = null;
let next_pending = 1;
const END_EVENTS = ["pagehide", "visibilitychange", "focusin", "scroll", "resize"];

const same_page = (owner, inner) => !!owner && owner.inner === inner && inner_of(content) === inner;
const list_gone = (owner) => !owner.root.isConnected || !owner.root.checkVisibility();

function end_record(tell) {
  const ended = record;
  if (!ended) return;
  record = null;
  for (const type of END_EVENTS) removeEventListener(type, on_event, true);
  ended.observer?.disconnect();
  if (ended.frame) content?.cancelAnimationFrame?.(ended.frame);
  if (tell) sendAsyncMessage(MESSAGE_PREFIX + "gone", { inner: ended.inner, session: ended.session });
}

// The view chrome draws: the page's zoom, the cursor's box, and in a range the box of each selected row.
function view_of(owner) {
  const items = items_of(owner.root, owner.list);
  let selected = [];
  if (owner.anchor) {
    const [from, to] = [items.indexOf(owner.anchor), items.indexOf(owner.item)].sort((a, b) => a - b);
    if (from >= 0) selected = items.slice(from, Math.min(to + 1, from + MAX_SELECTED)).map(box_of);
  }
  return { dpr: content.devicePixelRatio, cursor: owner.item.isConnected ? box_of(owner.item) : null, selected };
}

// A scroll, a resize or a change of the page moves the rows under chrome's box, so chrome hears the view again, once a frame.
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
  // A frame's own document going away leaves the page in place.
  if (event.type === "pagehide" && event.target !== content?.document) return;
  if (event.type === "visibilitychange" && content?.document?.visibilityState === "visible") return;
  if (event.type === "scroll" || event.type === "resize") return report_later(owner);
  // A text field takes the keys, as on the web: the mode ends.
  if (event.type === "focusin" && !rules()?.text_field(deep_active(content.document) ?? event.target)) return;
  end_record(true);
}

// The row the mode starts on: the one that holds the focus, else the first that shows in the view, else the first.
function start_item(doc, items) {
  const focused = deep_active(doc);
  const view_height = doc.defaultView.innerHeight;
  return (
    items.find((item) => holds(item, focused)) ??
    items.find((item) => {
      const [, top, , height] = box_of(item);
      return top + height > 0 && top < view_height;
    }) ??
    items[0]
  );
}

addMessageListener(MESSAGE_PREFIX + "begin", ({ data }) => {
  const { req, inner, session, list: list_id } = data ?? {};
  if (!Number.isSafeInteger(req)) return;
  const reply = (fields) => sendAsyncMessage(MESSAGE_PREFIX + "state", { req, inner, ...fields });
  try {
    end_record(false);
    const page = page_now(inner);
    if (page.error) return reply({ error: page.error });
    const picked = same_page(last_lists, inner) && content.location.href === last_lists.url ? last_lists.by_id.get(list_id) : undefined;
    last_lists = null;
    if (!picked || !Number.isSafeInteger(session) || list_gone(picked)) return reply({ error: "changed" });
    const items = items_of(picked.root, picked.list);
    if (items.length === 0) return reply({ error: "changed" });
    const item = start_item(page.doc, items);
    record = { session, inner, page: page.page, root: picked.root, list: picked.list, item, index: items.indexOf(item), anchor: undefined, pending: undefined, frame: 0, observer: undefined };
    for (const type of END_EVENTS) addEventListener(type, on_event, true);
    const owner = record;
    owner.observer = new content.MutationObserver(() => report_later(owner));
    // A list hidden in place goes with an attribute, not a child.
    owner.observer.observe(page.doc.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "hidden", "style"] });
    reply(view_of(record));
  } catch (_) {
    end_record(false);
    reply({ error: "changed" });
  }
});

// ---- Moves.

function step(items, from, direction) {
  const low = Math.max(0, from - STEP_REACH);
  const near = items.slice(low, from + STEP_REACH + 1);
  const next = step_from(near.map((item) => item.getBoundingClientRect()), from - low, direction);
  return next === undefined ? undefined : low + next;
}

function move(owner, items, op, count) {
  // A row the page took away leaves the cursor at its place in the list.
  const held = items.indexOf(owner.item);
  let index = held === -1 ? Math.min(owner.index, items.length - 1) : held;
  if (op === "first") index = 0;
  else if (op === "last") index = items.length - 1;
  else if (MOVES.includes(op)) {
    for (let done = 0; done < count; done++) {
      const next = step(items, index, op);
      if (next === undefined) break;
      index = next;
    }
  }
  owner.index = index;
  owner.item = items[index];
  owner.item.scrollIntoView({ block: "nearest" });
}

// ---- Acts.

function focused_in(owner) {
  const focused = deep_active(content.document);
  return focused && focused !== owner.item && holds(owner.item, focused) ? focused : undefined;
}

const first_shown = (scope, selector) => [...scope.querySelectorAll(selector)].find((element) => element.checkVisibility());
const web_link_in = (item) => [...item.querySelectorAll("a[href]")].find((link) => rules().web_href(link) !== undefined && link.checkVisibility());
const main_of = (owner) => (owner.list.main ? first_shown(owner.item, owner.list.main) : undefined) ?? web_link_in(owner.item) ?? owner.item;

function run_now(element) {
  if (rules().text_field(element)) element.focus();
  else element.click();
}

// A plain link or a text field acts now. Anything else waits here for the user's Enter, which chrome sends as `confirmed`.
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
  const next = at === -1 ? (forward ? 0 : elements.length - 1) : (at + (forward ? 1 : -1) + elements.length) % elements.length;
  elements[next].focus();
}

// The web addresses of the range's rows, or of the cursor's row outside one, in order. A row with no web link is skipped, as on the web.
function range_links(owner, items) {
  const [from, to] = owner.anchor ? [items.indexOf(owner.anchor), items.indexOf(owner.item)].sort((a, b) => a - b) : [items.indexOf(owner.item), items.indexOf(owner.item)];
  if (from < 0) return [];
  const links = [];
  let bytes = 0;
  for (const item of items.slice(from, to + 1)) {
    const link = (owner.list.main ? first_shown(item, owner.list.main) : undefined) ?? web_link_in(item);
    const href = link ? rules().web_href(link) : undefined;
    if (href === undefined) continue;
    bytes += href.length + 3;
    if (bytes > MAX_LINK_BYTES) break;
    links.push(href);
  }
  return links;
}

function run_op(owner, op, count) {
  const items = items_of(owner.root, owner.list);
  if (items.length === 0) return undefined;
  if (!items.includes(owner.item) && op !== "redraw") move(owner, items, "stay", 1);
  if (MOVES.includes(op) || op === "first" || op === "last") move(owner, items, op, count);
  else if (Object.hasOwn(ALIGN, op)) owner.item.scrollIntoView({ block: ALIGN[op] });
  else if (op === "visual") owner.anchor = owner.item;
  else if (op === "end_visual") owner.anchor = undefined;
  // An anchor the page took away leaves a range of the cursor's row.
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
    // A key after a press drops what waits for Enter, so a later Enter never acts on a row the cursor left.
    owner.pending = undefined;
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

// The press a row's mark waits on, run only with `confirmed: true` and only on the element marked: still in the page, where it was, and the same as at the mark.
addMessageListener(MESSAGE_PREFIX + "confirm", ({ data }) => {
  const { req, inner, session, pending: pending_id, confirmed } = data ?? {};
  if (!Number.isSafeInteger(req)) return;
  const reply = (fields) => sendAsyncMessage(MESSAGE_PREFIX + "confirmed", { req, inner, ...fields });
  const owner = record;
  const pending = owner?.pending;
  try {
    if (!owner || owner.session !== session || !same_page(owner, inner) || page_now(inner).error || !pending || pending.id !== pending_id || content.location.href !== pending.url) return reply({ ok: false, error: "gone" });
    if (confirmed !== true) return reply({ ok: false, error: "needs_enter" });
    owner.pending = undefined;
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
  if (record && record.session === data?.session && record.pending?.id === data?.pending) record.pending = undefined;
});

addMessageListener(MESSAGE_PREFIX + "end", ({ data }) => {
  if (record && record.session === data?.session) end_record(false);
});
