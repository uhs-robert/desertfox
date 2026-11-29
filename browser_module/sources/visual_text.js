// The text window of the visual feature: the text of a parent-process about: page as one string, so the web page's own motions (src/shared/text_motion.ts) run on it, and the way between its indexes and Firefox's selection.
// The string reads as the page shows: text that does not show is left out, blanks collapse as the page renders them, and each block and <br> ends a line with "\n". A TreeWalker does not enter a shadow root, so the text of a shadow tree is not in the window: a motion steps over it, and a caret inside one does not move.
// Firefox's caret is a boundary between two characters, and the web page's caret is the character after it. In visual mode the web page's selection takes both end characters, so a focus after the anchor is the boundary after the caret's character.

const SHOW_ELEMENT = 1;
const SHOW_TEXT = 4;
const TEXT_NODE = 3;
// A key on a longer page moves nothing, so one key costs at most one walk of this size.
export const MAX_WINDOW_CHARS = 200_000;
// The raw text a walk reads before it gives up, with room for blanks that collapse. A node that would pass it is never scanned.
const MAX_READ_CHARS = 2 * MAX_WINDOW_CHARS;
// The tags the web page's text model (src/content/caret/text_model.ts) leaves out.
const SKIPPED_TAGS = new Set(["script", "style", "noscript", "template", "textarea", "input", "select", "head"]);
const KEEPS_BLANKS = /^(pre|pre-wrap|break-spaces)$/;
const KEEPS_NEWLINES = /^(pre|pre-wrap|pre-line|break-spaces)$/;

// The window over `doc`, or undefined for a page with no text or more than MAX_WINDOW_CHARS, where `on_over_cap` runs too. `point_at(index)` is the boundary before the character at `index`, and `index_at(node, offset)` the first character at or after a boundary, undefined for one the window cannot place (inside a shadow tree).
export function text_window_of(doc, on_over_cap = () => {}) {
  const view = doc.defaultView;
  const root = doc.body ?? doc.documentElement;
  if (!root) return undefined;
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

  // An element that hides its whole subtree is skipped whole, so a page of hidden rows (about:config after a search) costs only its shown part. checkVisibility comes first because it is cheaper than a computed style.
  const hides_subtree = (element) => SKIPPED_TAGS.has(element.localName) || (!element.checkVisibility() && style_of(element).display === "none");
  const walker = doc.createTreeWalker(root, SHOW_ELEMENT | SHOW_TEXT);
  const past_subtree = () => {
    for (;;) {
      const next = walker.nextSibling();
      if (next) return next;
      if (!walker.parentNode()) return null;
    }
  };
  const over_cap = () => void on_over_cap();
  let skip_subtree = false;
  for (let node = walker.nextNode(); node; node = skip_subtree ? past_subtree() : walker.nextNode()) {
    skip_subtree = false;
    if (chars.length > MAX_WINDOW_CHARS) return over_cap();
    if (node.nodeType !== TEXT_NODE) {
      if (hides_subtree(node)) {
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
    if (!parent || node.data.length === 0 || !shows(parent)) continue;
    read += node.data.length;
    if (read > MAX_READ_CHARS) return over_cap();
    const white_space = style_of(parent).whiteSpace;
    const keeps_blanks = KEEPS_BLANKS.test(white_space);
    const keeps_newlines = KEEPS_NEWLINES.test(white_space);
    if (!keeps_blanks && !/\S/.test(node.data) && !(keeps_newlines && node.data.includes("\n"))) {
      if (chars.length > 0 && chars.at(-1) !== " " && chars.at(-1) !== "\n" && block_ancestor(parent) === last_block) push(" ", node, 0);
      continue;
    }
    enter_block_of(parent);
    const data = node.data;
    for (let at = 0; at < data.length; at++) {
      const char = data[at];
      if (char === "\n" && keeps_newlines) {
        if (!keeps_blanks) drop_blank();
        push("\n", node, at);
      } else if (/\s/.test(char) && !keeps_blanks) {
        if (chars.length > 0 && chars.at(-1) !== " " && chars.at(-1) !== "\n") push(" ", node, at);
      } else push(char, node, at);
    }
  }
  while (chars.at(-1) === " " || chars.at(-1) === "\n") for (const list of [chars, nodes, offsets]) list.pop();
  if (chars.length > MAX_WINDOW_CHARS) return over_cap();
  if (chars.length === 0) return undefined;
  const text = chars.join("");
  const end_point = { node: nodes.at(-1), offset: offsets.at(-1) + 1 };

  const point_at = (index) => {
    if (index >= text.length) return end_point;
    const node = nodes[index];
    if (node.nodeType === TEXT_NODE) return { node, offset: offsets[index] };
    return { node: node.parentNode, offset: Array.prototype.indexOf.call(node.parentNode.childNodes, node) };
  };

  function index_at(node, offset) {
    const range = doc.createRange();
    let low = 0;
    let high = text.length;
    try {
      range.setStart(node, offset);
      range.collapse(true);
      while (low < high) {
        const middle = (low + high) >> 1;
        if (range.comparePoint(nodes[middle], offsets[middle]) >= 0) high = middle;
        else low = middle + 1;
      }
    } catch (_) {
      return undefined;
    }
    return low;
  }

  return { text, point_at, index_at };
}

const clamp = (text, index) => Math.min(Math.max(index, 0), text.length - 1);

// The web caret of a caret-mode boundary. A boundary at a line's end, where Firefox lets the caret rest, is on that line's last character, as the web page never rests on a line break but on an empty line.
export function caret_of_boundary(text, boundary) {
  const index = clamp(text, boundary);
  return text[index] === "\n" && index > 0 && text[index - 1] !== "\n" ? index - 1 : index;
}

// The web cursor of a visual selection's boundaries: both end characters are in the selection.
export function cursor_of_boundaries(text, anchor, focus) {
  if (focus > anchor) return { anchor: clamp(text, anchor), caret: clamp(text, focus - 1) };
  if (focus < anchor) return { anchor: clamp(text, anchor - 1), caret: clamp(text, focus) };
  return { anchor: clamp(text, focus), caret: clamp(text, focus) };
}

// The boundaries that select a web cursor: from before the earlier character to after the later one, the focus at the caret's side.
export function boundaries_of_cursor({ anchor, caret }) {
  return caret >= anchor ? { anchor, focus: caret + 1 } : { anchor: anchor + 1, focus: caret };
}
