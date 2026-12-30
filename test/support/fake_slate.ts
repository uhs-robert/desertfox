// A stand-in for a Slate editor object, for the unit tests and for the page of the key test. It answers what the adapter calls, over a tree that is never changed in place, with the history of `slate-history`: an edit joins the step before it while operations wait for the next draw, or where it touches the text of that step.

export type FakeNode = { type?: string; text?: string; children?: FakeNode[]; [mark: string]: unknown };
type FakePoint = { path: number[]; offset: number };
type FakeOperation = { type: string; path?: number[]; offset?: number; text?: string; newProperties?: { anchor: FakePoint; focus: FakePoint } };
type FakeStep = { operations: FakeOperation[]; before: FakeNode[]; after?: FakeNode[]; selection: unknown };
export type FakeSlateOptions = {
  // Throws on an object that the page did not make.
  check_?: (value: object) => void;
  // Runs once after the operations of one turn, as `onChange` does.
  changed_?: () => void;
  // `snapshots` keeps the history in a list of another shape, as Discord does.
  snapshots_?: boolean;
};

// The page of the key test gets the source of this function, so it uses nothing from outside.
export function make_fake_slate(start: FakeNode[], options: FakeSlateOptions = {}) {
  const check = options.check_ ?? (() => {});
  let selection: { anchor: FakePoint; focus: FakePoint } | null = null;
  const is_inline = (node: FakeNode) => node.type === "link" || node.type === "mention";
  const is_void = (node: FakeNode) => node.type === "image" || node.type === "mention";
  const node_at = (path: number[]): FakeNode => path.reduce((node, nth) => node.children![nth]!, editor as FakeNode);
  // A list that loses its last item goes with it.
  const changed_at = (node: FakeNode, path: number[], change: (node: FakeNode) => FakeNode[]): FakeNode[] => {
    if (!path.length) return change(node);
    const children = node.children!.flatMap((child, nth) => (nth === path[0] ? changed_at(child, path.slice(1), change) : [child]));
    return children.length || node === editor ? [{ ...node, children }] : [];
  };
  const compare = (a: number[], b: number[]): number => {
    for (let at = 0; at < Math.min(a.length, b.length); at++) if (a[at] !== b[at]) return a[at]! - b[at]!;
    return 0;
  };
  const same = (a: number[] | undefined, b: number[] | undefined) => String(a) === String(b);
  const holds_text = (node: FakeNode) => is_void(node) || node.children!.some((child) => child.text !== undefined || is_inline(child));
  const blocks_in = (node: FakeNode, path: number[]): number[][] => (path.length && holds_text(node) ? [path] : node.children!.flatMap((child, nth) => blocks_in(child, [...path, nth])));
  const block_of = (path: number[]): number[] => blocks_in(editor, []).find((block) => !compare(block, path))!;
  const first_text = (path: number[]): number[] => (node_at(path).text !== undefined ? path : first_text([...path, 0]));
  const last_text = (path: number[]): number[] => (node_at(path).text !== undefined ? path : last_text([...path, node_at(path).children!.length - 1]));
  const caret_to = (path: number[], offset: number): void => {
    selection = { anchor: { path, offset }, focus: { path, offset } };
  };
  const ends = (): [FakePoint, FakePoint] => {
    const { anchor, focus } = selection!;
    const backward = compare(anchor.path, focus.path) || anchor.offset - focus.offset;
    return backward > 0 ? [focus, anchor] : [anchor, focus];
  };
  // The node with only what stands between two points of it.
  const between = (node: FakeNode, path: number[], from: FakePoint | undefined, to: FakePoint | undefined, keep: boolean): FakeNode[] => {
    const outside = (from && compare(path, from.path) < 0) || (to && compare(path, to.path) > 0);
    if (node.text !== undefined) {
      const low = from && same(from.path, path) ? from.offset : outside ? Infinity : 0;
      const high = to && same(to.path, path) ? to.offset : outside ? 0 : Infinity;
      const inside = node.text.slice(low, Math.max(low, high));
      return [{ ...node, text: keep ? inside : outside ? node.text : node.text.slice(0, low) + node.text.slice(high) }];
    }
    if (is_void(node)) return !outside === keep ? [node] : [];
    return [{ ...node, children: node.children!.flatMap((child, nth) => between(child, [...path, nth], from, to, keep)) }];
  };

  const record = (operation: FakeOperation, change: () => FakeNode[]): void => {
    const before = editor.children;
    const after = change();
    if (after === before) return;
    if (options.snapshots_) {
      editor.history.stack.length = editor.history.index + 1;
      editor.history.stack.push(after);
      editor.history.index++;
    } else {
      const last = editor.history.undos!.at(-1);
      const near = last?.operations.at(-1);
      const touches = near && near.type === operation.type && same(near.path, operation.path) && (operation.type === "insert_text" ? near.offset! + near.text!.length === operation.offset : operation.type === "remove_text" && operation.offset! + operation.text!.length === near.offset);
      if (last && (editor.operations.length || touches)) last.operations.push(operation);
      else editor.history.undos!.push({ operations: [operation], before, selection });
      editor.history.redos = [];
    }
    editor.children = after;
    wait_for_draw(operation);
  };
  const wait_for_draw = (operation: FakeOperation): void => {
    if (!editor.operations.length)
      queueMicrotask(() => {
        editor.operations = [];
        options.changed_?.();
      });
    editor.operations.push(operation);
  };
  const show = (children: FakeNode[], at: unknown): void => {
    editor.children = children;
    if (at) selection = at as typeof selection;
    wait_for_draw({ type: "undo" });
  };

  const editor = {
    children: start,
    operations: [] as FakeOperation[],
    history: (options.snapshots_ ? { index: 0, stack: [start] } : { undos: [], redos: [] }) as { undos?: FakeStep[]; redos?: FakeStep[]; index: number; stack: FakeNode[][] },
    get selection() {
      return selection;
    },
    set selection(value) {
      if (value) check(value);
      selection = value;
    },
    isInline: is_inline,
    isVoid: is_void,
    apply: (operation: FakeOperation): void => {
      check(operation);
      if (operation.type === "set_selection") {
        selection = operation.newProperties!;
        return wait_for_draw(operation);
      }
      if (operation.type !== "remove_node") throw new Error(`no ${operation.type} here`);
      record(operation, () => changed_at(editor, operation.path!, () => [])[0]!.children!);
    },
    deleteFragment: (): void => {
      const [from, to] = ends();
      const block = block_of(from.path);
      if (!same(block, block_of(to.path))) throw new Error("a delete over two blocks");
      const text = same(from.path, to.path) ? node_at(from.path).text!.slice(from.offset, to.offset) : "";
      record({ type: "remove_text", path: from.path, offset: from.offset, text }, () => changed_at(editor, block, (node) => between(node, block, from, to, false))[0]!.children!);
      caret_to(from.path, from.offset);
    },
    insertText: (text: string): void => {
      const [from, to] = ends();
      if (from.offset !== to.offset || !same(from.path, to.path)) editor.deleteFragment();
      const { path, offset } = selection!.anchor;
      if (is_void(node_at(block_of(path)))) return;
      record({ type: "insert_text", path, offset, text }, () => changed_at(editor, path, (node) => [{ ...node, text: node.text!.slice(0, offset) + text + node.text!.slice(offset) }])[0]!.children!);
      caret_to(path, offset + text.length);
    },
    insertSoftBreak: (): void => {
      const at = selection!.anchor;
      const block = block_of(at.path);
      record({ type: "split_node", path: block }, () => changed_at(editor, block, (node) => [...between(node, block, undefined, at, true), ...between(node, block, at, undefined, true)])[0]!.children!);
      caret_to(first_text([...block.slice(0, -1), block.at(-1)! + 1]), 0);
    },
    insertBreak: (): void => editor.insertSoftBreak(),
    // One character, or at the start of a row the break before it. A quote becomes a paragraph first.
    deleteBackward: (_unit: string): void => {
      const { path, offset } = selection!.anchor;
      const block = block_of(path);
      if (offset) {
        selection = { anchor: { path, offset: offset - 1 }, focus: { path, offset } };
        return editor.deleteFragment();
      }
      if (node_at(block).type === "quote") return record({ type: "set_node", path: block }, () => changed_at(editor, block, (node) => [{ ...node, type: "p" }])[0]!.children!);
      const blocks = blocks_in(editor, []);
      const above = blocks[blocks.findIndex((one) => same(one, block)) - 1];
      if (!above || is_void(node_at(above))) return;
      const moved = node_at(block).children!;
      const end = last_text(above);
      const length = node_at(end).text!.length;
      record({ type: "merge_node", path: block }, () => {
        const without = changed_at(editor, block, () => [])[0]!;
        const [joined] = changed_at(without, end, (node) => [{ ...node, text: node.text! + (moved[0]!.text ?? "") }]);
        return changed_at(joined!, above, (node) => [{ ...node, children: [...node.children!, ...moved.slice(moved[0]!.text === undefined ? 0 : 1)] }])[0]!.children!;
      });
      caret_to(end, length);
    },
    undo: (): void => {
      const { history } = editor;
      if (options.snapshots_) return history.index ? show(history.stack[--history.index]!, null) : undefined;
      const step = history.undos!.pop();
      if (!step) return;
      history.redos!.push({ ...step, after: editor.children });
      show(step.before, step.selection);
    },
    redo: (): void => {
      const { history } = editor;
      if (options.snapshots_) return history.index < history.stack.length - 1 ? show(history.stack[++history.index]!, null) : undefined;
      const step = history.redos!.pop();
      if (!step) return;
      history.undos!.push(step);
      show(step.after!, null);
    },
  };
  return editor;
}

export type FakeSlate = ReturnType<typeof make_fake_slate>;

// Headings, a list, marks, a link, a mention and an image, one row for each `|`: "Head|item one|item two|a bold b @ c link d|<image>|last row".
export const RICH_CONTENT: FakeNode[] = [
  { type: "h1", children: [{ text: "Head" }] },
  { type: "ul", children: [{ type: "li", children: [{ text: "item one" }] }, { type: "li", children: [{ text: "item two" }] }] },
  { type: "p", children: [{ text: "a " }, { text: "bold", bold: true }, { text: " b " }, { type: "mention", children: [{ text: "" }] }, { text: " c " }, { type: "link", children: [{ text: "link" }] }, { text: " d" }] },
  { type: "image", children: [{ text: "" }] },
  { type: "p", children: [{ text: "last row" }] },
];

export const paragraphs = (...lines: string[]): FakeNode[] => lines.map((text) => ({ type: "p", children: [{ text }] }));

// A document as one line: the kind of each row that is no paragraph, `*` around bold and `[]` around a link.
export function shown(nodes: FakeNode[]): string {
  const text_of = (node: FakeNode): string =>
    node.text !== undefined ? (node.bold ? `*${node.text}*` : node.text) : node.type === "mention" ? "@" : node.type === "link" ? `[${node.children!.map(text_of).join("")}]` : node.type === "image" ? "" : node.type === "ul" ? node.children!.map(row_of).join("|") : node.children!.map(text_of).join("");
  const row_of = (node: FakeNode): string => (node.type === "p" || node.type === "ul" ? "" : `${node.type}:`) + text_of(node);
  return nodes.map(row_of).join("|");
}
