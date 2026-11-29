// A small stand-in for the parts of a chrome document the visual feature's text window reads: elements with a display, a white-space and a hidden flag, text nodes, a TreeWalker in document order and a Range that compares boundaries.
// A node outside the document, as a node of a shadow tree is to the page's walker, makes the Range throw, as Firefox's does for another root.

export type FakeText = { nodeType: 3; data: string; parentNode: FakeElement; parentElement: FakeElement };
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
  closest(selector: string): FakeElement | null;
  checkVisibility(): boolean;
};
type Props = { display?: string; white_space?: string; hidden?: boolean; visibility?: string };

const INLINE = new Set(["b", "i", "span", "a", "code", "label", "br"]);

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
    const node = typeof child === "string" ? ({ nodeType: 3, data: child } as FakeText) : child;
    Object.assign(node, { parentNode: element, parentElement: element });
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
    if (target.nodeType === 3) return at * 1e6 + offset + 1;
    const child = target.childNodes[offset];
    return child === undefined ? last_inside(target) * 1e6 + 999_999 : order.get(child)! * 1e6;
  };
  const document = {
    body,
    documentElement: body,
    defaultView: { getComputedStyle: (element: FakeElement) => ({ display: element.display, whiteSpace: element.white_space, visibility: inherited_visibility(element) }) },
    createTreeWalker(root: FakeElement, show: number) {
      const wanted = all.slice(order.get(root)! + 1, last_inside(root) + 1).filter((node) => (node.nodeType === 1 ? show & 1 : show & 4));
      let at = -1;
      const inside = (node: FakeElement | FakeText) => order.get(node)! > order.get(root)! && order.get(node)! <= last_inside(root);
      const move_to = (node: FakeElement | FakeText | null | undefined) => {
        if (!node) return null;
        at = wanted.indexOf(node);
        return node;
      };
      return {
        nextNode: () => wanted[++at] ?? null,
        // Enough of a walker for gg and G, which walk the text alone: a text node has no children, so the root's last child is its last text.
        previousNode: () => (at > 0 ? wanted[--at]! : null),
        lastChild: () => (at < 0 ? move_to(wanted.at(-1)) : null),
        get currentNode() {
          return at < 0 ? root : wanted[at]!;
        },
        nextSibling: () => {
          const node = wanted[at]!;
          const siblings = node.parentNode!.childNodes;
          return move_to(siblings.slice(siblings.indexOf(node) + 1).find((sibling) => wanted.includes(sibling)));
        },
        parentNode: () => {
          const parent = wanted[at]?.parentNode;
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
