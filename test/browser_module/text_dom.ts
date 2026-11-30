// A small stand-in for the parts of a chrome document the visual feature's text window reads: elements with a display, a white-space and a hidden flag, text nodes, a TreeWalker in document order and a Range that compares boundaries.
// A node outside the document, as a node of a shadow tree is to the page's walker, makes the Range throw, as Firefox's does for another root.

export type FakeText = { nodeType: 3; data: string; readonly length: number; substringData(offset: number, count: number): string; previousSibling: FakeElement | FakeText | null; parentNode: FakeElement; parentElement: FakeElement };
export type FakeElement = {
  nodeType: 1;
  localName: string;
  display: string;
  white_space: string;
  hidden: boolean;
  visibility: string | undefined;
  parentNode: FakeElement | null;
  parentElement: FakeElement | null;
  childNodes: (FakeElement | FakeText)[];
  previousSibling: FakeElement | FakeText | null;
  lastChild: FakeElement | FakeText | null;
  contains(node: unknown): boolean;
  closest(selector: string): FakeElement | null;
  checkVisibility(): boolean;
};
type Props = { display?: string; white_space?: string; hidden?: boolean; visibility?: string };

const INLINE = new Set(["b", "i", "span", "a", "code", "label", "br"]);

// `data` is live, so a test can change a page's text between keys.
function text_node(data: string): FakeText {
  return {
    nodeType: 3,
    data,
    get length() {
      return this.data.length;
    },
    substringData(offset: number, count: number) {
      return this.data.slice(offset, offset + count);
    },
  } as FakeText;
}

// A comment, as a child of `el`.
export const comment = (data: string) => ({ ...text_node(data), nodeType: 8 }) as unknown as FakeElement;

// `el("div", "text", el("b", "bold"))`, or with props first: `el("pre", { white_space: "pre" }, "a\nb")`.
export function el(local_name: string, ...rest: (Props | string | FakeElement)[]): FakeElement {
  const props = typeof rest[0] === "object" && !("nodeType" in rest[0]) ? (rest.shift() as Props) : {};
  const element: FakeElement = {
    nodeType: 1,
    localName: local_name,
    display: props.display ?? (INLINE.has(local_name) ? "inline" : "block"),
    white_space: props.white_space ?? "normal",
    hidden: props.hidden ?? false,
    visibility: props.visibility,
    parentNode: null,
    parentElement: null,
    childNodes: [],
    previousSibling: null,
    lastChild: null,
    contains(node) {
      for (let at = node as FakeElement | FakeText | null; at; at = at.parentNode) if (at === this) return true;
      return false;
    },
    closest(selector) {
      const names = selector.split(",");
      for (let at: FakeElement | null = this; at; at = at.parentElement) if (names.includes(at.localName)) return at;
      return null;
    },
    // As in Firefox, an element with no box (`display: contents`) does not count as visible.
    checkVisibility() {
      if (this.display === "contents") return false;
      for (let at: FakeElement | null = this; at; at = at.parentElement) if (at.hidden || at.display === "none") return false;
      return true;
    },
  };
  for (const child of rest as (string | FakeElement)[]) {
    const node = typeof child === "string" ? text_node(child) : child;
    Object.assign(node, { parentNode: element, parentElement: element, previousSibling: element.lastChild });
    element.lastChild = node;
    element.childNodes.push(node);
  }
  return element;
}

const inherited_visibility = (element: FakeElement): string => element.visibility ?? (element.parentElement ? inherited_visibility(element.parentElement) : "visible");

// The document over `body`. `text_nodes()` lists its text nodes in order, so a test can name a boundary.
export function text_document(body: FakeElement) {
  const order = new Map<unknown, number>();
  const all: (FakeElement | FakeText)[] = [];
  const visit = (node: FakeElement | FakeText) => {
    order.set(node, all.length);
    all.push(node);
    if (node.nodeType === 1) node.childNodes.forEach(visit);
  };
  visit(body);
  // DOCUMENT_POSITION_PRECEDING (2) or FOLLOWING (4), as line visual mode asks of its two ends.
  for (const node of all) Object.assign(node, { compareDocumentPosition: (other: unknown) => ((order.get(other) ?? 0) < order.get(node)! ? 2 : 4) });
  const last_inside = (element: FakeElement): number => {
    const last = element.childNodes.at(-1);
    return last === undefined ? order.get(element)! : last.nodeType === 1 ? last_inside(last) : order.get(last)!;
  };
  // One number per boundary, in document order: before a node, then each offset of a text node.
  const key_of = (node: unknown, offset: number): number => {
    const at = order.get(node);
    if (at === undefined) throw new Error("WrongDocumentError");
    const target = all[at]!;
    if (target.nodeType !== 1) return at * 1e6 + offset + 1;
    const child = target.childNodes[offset];
    return child === undefined ? last_inside(target) * 1e6 + 999_999 : order.get(child)! * 1e6;
  };
  const document = {
    body,
    documentElement: body,
    defaultView: { getComputedStyle: (element: FakeElement) => ({ display: element.display, whiteSpace: element.white_space, visibility: inherited_visibility(element) }) },
    createTreeWalker(root: FakeElement, show: number) {
      const shown = (node: FakeElement | FakeText) => (show & (1 << (node.nodeType - 1))) !== 0;
      const inside = (node: FakeElement | FakeText) => order.get(node)! > order.get(root)! && order.get(node)! <= last_inside(root);
      const first = order.get(root)! + 1;
      const end = last_inside(root) + 1;
      // The node the walker is on, which the filter may exclude when the caller set it.
      let current: FakeElement | FakeText = root;
      const move_to = (node: FakeElement | FakeText | null | undefined) => {
        if (node) current = node;
        return node ?? null;
      };
      const step = (by: 1 | -1) => {
        let at = order.get(current)! + by;
        while (at >= first && at < end && !shown(all[at]!)) at += by;
        return at >= first && at < end ? move_to(all[at]) : null;
      };
      return {
        nextNode: () => step(1),
        // Enough of a walker for gg and G, which walk the text alone: a text node has no children, so the root's last child is its last text.
        previousNode: () => step(-1),
        lastChild: () => (current === root ? move_to(all.slice(first, end).findLast(shown)) : null),
        get currentNode() {
          return current;
        },
        set currentNode(node: FakeElement | FakeText) {
          current = node;
        },
        nextSibling: () => {
          if (!current.parentNode || current === root) return null;
          const siblings = current.parentNode.childNodes;
          return move_to(siblings.slice(siblings.indexOf(current) + 1).find(shown));
        },
        parentNode: () => {
          const parent = current.parentNode;
          return parent && inside(parent) ? move_to(parent) : null;
        },
      };
    },
    createRange() {
      let start = 0;
      return {
        setStart(node: unknown, offset: number) {
          start = key_of(node, offset);
        },
        setEnd() {},
        collapse() {},
        getClientRects: () => [{ left: 0, top: 10, bottom: 30 }],
        getBoundingClientRect: () => ({ left: 0, top: 10, bottom: 30 }),
        comparePoint: (node: unknown, offset: number) => Math.sign(key_of(node, offset) - start),
      };
    },
  };
  return { document, text_nodes: () => all.filter((node): node is FakeText => node.nodeType === 3) };
}
