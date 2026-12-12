// The text window of the visual feature: the text of a parent-process about: page as one string, so the web page's own motions (src/shared/text_motion.ts) run on it, and the way between its indexes and Firefox's selection.
// The string reads as the page shows: text that does not show is left out, blanks collapse as the page renders them, and each block and <br> ends a line with "\n". A TreeWalker does not enter a shadow root, so the text of a shadow tree is not in the window: a motion steps over it, and a caret inside one does not move.
// Firefox's caret is a boundary between two characters, and the web page's caret is the character after it. In visual mode the web page's selection takes both end characters, so a focus after the anchor is the boundary after the caret's character.
import { after_base, base_start } from "../../src/shared/text_motion.ts";


const SHOW_ALL = 0xffffffff;
const ELEMENT_NODE = 1;
const TEXT_NODE = 3;
// A key on a longer page reads only the text around the caret (`text_window_around`), so one key costs at most one walk of this size.
export const MAX_WINDOW_CHARS = 200_000;
// The raw text a walk reads before it gives up, with room for blanks that collapse. A node that would pass it is never scanned.
const MAX_READ_CHARS = 2 * MAX_WINDOW_CHARS;
// How far a window around a point reaches each way, in characters plus one per node, so text with many elements or hidden rows costs no more. Measured on about:config with Show All, a caret key takes 6 to 9 ms at 10,000 and 12 to 16 ms at 20,000.
export const WINDOW_REACH = 10_000;
// The tags the web page's text model (src/content/caret/text_model.ts) leaves out.
const SKIPPED_TAGS = new Set(["script", "style", "noscript", "template", "textarea", "input", "select", "head"]);
const KEEPS_BLANKS = /^(pre|pre-wrap|break-spaces)$/;
const KEEPS_NEWLINES = /^(pre|pre-wrap|pre-line|break-spaces)$/;

const root_of = (doc) => doc.body ?? doc.documentElement;

// An element that hides its whole subtree is skipped whole, so a page of hidden rows (about:config after a search) costs only its shown part. checkVisibility comes first because it is cheaper than a computed style.
const hides_subtree = (view, element) => SKIPPED_TAGS.has(element.localName) || (!element.checkVisibility() && view.getComputedStyle(element).display === "none");

// The window over `doc`, or undefined for a page with no text or more than MAX_WINDOW_CHARS, where `on_over_cap` runs too. `point_at(index)` is the boundary before the character at `index`, and `index_at(node, offset)` the first character at or after a boundary, undefined for one the window cannot place (inside a shadow tree, or outside a window that is a part of the page).
// `rank_at` is `index_at` with a boundary before or after a part as -Infinity or Infinity, so two ends compare though one window holds only one of them. `cuts_line_at(index)` says that the line at `index` goes on outside the window, and `goes_on(direction)` that the page does.
export function text_window_of(doc, on_over_cap = () => {}) {
  return root_of(doc) ? read_window(doc, { on_over_cap }) : undefined;
}

// The window over the part of a long page that reaches WINDOW_REACH each way from a boundary, undefined for a boundary outside the page's own tree. It ends at whole lines, except on a side where the caret's own line or the only other text reaches past the window: a motion has to enter that line, so the window keeps what it read of it.
export function text_window_around(doc, node, offset) {
  const root = root_of(doc);
  if (!root?.contains(node)) return undefined;
  const { start, spent } = walk_back(doc.defaultView, root, node, offset);
  return read_window(doc, { start, budget: spent + WINDOW_REACH, center: { node, offset } });
}

const walk_cost = (node) => 1 + (node.nodeType === TEXT_NODE ? node.length : 0);

// The point WINDOW_REACH before a boundary, and what a forward walk from there to the boundary spends. `start` is undefined at the page's start. Plain sibling and child steps, because a TreeWalker's previousNode enters the subtrees that hide their text.
function walk_back(view, root, node, offset) {
  const deepest_last = (from) => {
    let at = from;
    while (at.lastChild && !hides_subtree(view, at)) at = at.lastChild;
    return at;
  };
  const step_back = (from) => (from.previousSibling ? deepest_last(from.previousSibling) : from.parentNode);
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
  return { start: undefined, spent };
}

// The text from `start` (the page's start without one) until the walk spends `budget`, which is the whole page without one. `center` is the boundary a part is read around.
function read_window(doc, { on_over_cap = () => {}, start, budget = Infinity, center }) {
  const view = doc.defaultView;
  const root = root_of(doc);
  const chars = [];
  const nodes = [];
  const offsets = [];
  const block_of = new Map();
  const shown_of = new Map();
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
  // The line break of a block end sits right after the line's last character.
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
  // A `display: contents` element has no box, so the check asks the nearest ancestor with one. Visibility is inherited, so the element's own computed value says whether its text shows.
  const box_of = (element) => (style_of(element).display === "contents" && element.parentElement ? box_of(element.parentElement) : element);
  const shows = (element) => {
    if (!shown_of.has(element)) shown_of.set(element, style_of(element).visibility === "visible" && box_of(element).checkVisibility());
    return shown_of.get(element);
  };
  const enter_block_of = (element) => {
    const block = block_ancestor(element);
    if (last_block !== undefined && block !== last_block) end_line();
    last_block = block;
  };

  const walker = doc.createTreeWalker(root, SHOW_ALL);
  const past_subtree = () => {
    for (;;) {
      const next = walker.nextSibling();
      if (next) return next;
      if (!walker.parentNode()) return null;
    }
  };
  const over_cap = () => void on_over_cap();
  if (start) walker.currentNode = start.node;
  // Where a part of the page stops being read.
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
    // A comment holds no text, but it counts, as `walk_back` counts it.
    if (node.nodeType !== TEXT_NODE && node.nodeType !== ELEMENT_NODE) continue;
    if (node.nodeType !== TEXT_NODE) {
      if (hides_subtree(view, node)) {
        skip_subtree = true;
        continue;
      }
      // A block that holds only a <br> still makes its empty line. The point (br, 0) sorts right after the boundary before the <br>, and `point_at` gives that boundary.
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
      const middle = (low + high) >> 1;
      if (range.comparePoint(nodes[middle], offsets[middle]) >= 0) high = middle;
      else low = middle + 1;
    }
    return low;
  };
  const point_of = (index) => ({ node: nodes[index], offset: offsets[index] });

  // A part holds its center and the boundaries between `before` and `after`.
  let before = start;
  let after = stop;
  let cuts_start = start !== undefined;
  let cuts_end = stop !== undefined;
  // The trims below never reach it.
  let center_index = -1;
  if (center) {
    center_index = index_of(center.node, center.offset);
    // A cut line goes only where other text stays between it and the center's line. Without that, the trim would give every key the same part, with the motion's target outside it.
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
  while (is_trailing(chars.at(-1)) && (after === undefined || chars.length - 1 > center_index)) {
    if (after !== undefined) after = point_of(chars.length - 1);
    for (const list of [chars, nodes, offsets]) list.pop();
  }
  if (chars.length > MAX_WINDOW_CHARS) return over_cap();
  if (chars.length === 0) return undefined;
  const text = chars.join("");

  // The boundary before the character at `index`, or `past` characters after that. A <br>'s is in its parent.
  const boundary_of = (index, past) => {
    const node = nodes[index];
    if (node.nodeType === TEXT_NODE) return { node, offset: offsets[index] + past };
    return { node: node.parentNode, offset: Array.prototype.indexOf.call(node.parentNode.childNodes, node) + past };
  };
  const point_at = (index) => (index >= text.length ? boundary_of(text.length - 1, 1) : boundary_of(index, 0));

  function rank_at(node, offset) {
    try {
      const range = doc.createRange();
      range.setStart(node, offset);
      range.collapse(true);
      if (before && range.comparePoint(before.node, before.offset) >= 0) return -Infinity;
      if (after && range.comparePoint(after.node, after.offset) <= 0) return Infinity;
      return index_of(node, offset);
    } catch (_) {
      return undefined;
    }
  }

  function index_at(node, offset) {
    const rank = rank_at(node, offset);
    return Number.isFinite(rank) ? rank : undefined;
  }

  const cuts_line_at = (index) => (cuts_start && text.lastIndexOf("\n", index - 1) < 0) || (cuts_end && text.indexOf("\n", index) < 0);

  const goes_on = (direction) => (direction === "forward" ? after : before) !== undefined;

  return { text, point_at, index_at, rank_at, cuts_line_at, goes_on };
}

const clamp = (text, index) => Math.min(Math.max(index, 0), text.length - 1);

// The web caret of a caret-mode boundary. A boundary at a line's end, where Firefox lets the caret rest, is on that line's last character, as the web page never rests on a line break but on an empty line.
export function caret_of_boundary(text, boundary) {
  const index = clamp(text, boundary);
  return text[index] === "\n" && index > 0 && text[index - 1] !== "\n" ? index - 1 : index;
}

// The web cursor of a visual selection's boundaries: both end characters are in the selection.
export function cursor_of_boundaries(text, anchor, focus) {
  if (focus > anchor) return { anchor: clamp(text, anchor), caret: base_start(text, clamp(text, focus - 1)) };
  if (focus < anchor) return { anchor: base_start(text, clamp(text, anchor - 1)), caret: clamp(text, focus) };
  return { anchor: clamp(text, focus), caret: clamp(text, focus) };
}

// The boundaries that select a web cursor: from before the earlier character to after the later one, the focus at the caret's side. A character is a whole emoji or a base with its marks.
export function boundaries_of_cursor(text, { anchor, caret }) {
  return caret >= anchor ? { anchor, focus: after_base(text, caret) } : { anchor: after_base(text, anchor), focus: caret };
}
