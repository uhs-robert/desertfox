// The Slate adapter. The page's editor object holds the document and changes at once, and React draws it later, so the text never comes from the DOM.
// A document is a tree. A block with text in it is a row, an image is a row or a character of its own, and a path is a list of child numbers from the top.

import { ATOMIC_PLACEHOLDER } from "../../shared/vim_rich/text.ts";
import { cuts_for } from "../../shared/vim_rich/box.ts";
import type { Adapter, DomPoint } from "./box.ts";
import { into_page, page_of } from "./page_value.ts";

type SlateNode = { text?: unknown; children?: SlateNode[] };
type Point = { path: number[]; offset: number };
type Slate = {
  children: SlateNode[];
  selection: { anchor: Point; focus: Point } | null;
  // The two lists of the `slate-history` package. Discord keeps a history of another shape.
  history?: { undos?: unknown[]; redos?: unknown[] | undefined };
  isInline: (node: SlateNode) => boolean;
  isVoid: (node: SlateNode) => boolean;
  apply: (operation: object) => void;
  insertText: (text: string) => void;
  insertSoftBreak: () => void;
  deleteFragment: () => void;
  deleteBackward: (unit: "character") => void;
  undo: () => void;
  redo: () => void;
};
// Not all that is called, to save room in the bundle: an object with `insertSoftBreak` is Slate 0.77 or later, and without one of the others the read throws or the edit is refused and taken back. `apply` is asked for because it also places the caret once an edit has landed, where a throw takes nothing back.
const METHODS = ["apply", "insertSoftBreak", "undo"] as const;

type Fiber = { return?: Fiber | null; alternate?: Fiber | null; memoizedProps?: { editor?: Slate } | null };
const MAX_FIBERS = 1000;

const IMAGE_ROW = "No Vim editing in an image row";

// A run is a text node, or an image or a chip that stands for one character.
type Run = { path_: number[]; text_: string; is_void_: boolean };
type Row = { path_: number[]; runs_: Run[]; text_: string; is_void_: boolean };
// `form_` and `parts_` are made when they are asked for. `parts_` holds the elements that draw the runs, in the order of the runs.
// `asked_` is the range last asked for in this document, because an image row has one place in the editor and two in the text.
type Rows = Row[] & { form_?: string; parts_?: Element[] | undefined; asked_?: { selection_: unknown; anchor_: number; head_: number } };

// Slate never changes a document in place, so what was read of one stays true.
const known = new WeakMap<SlateNode[], Rows>();

// Throws on a tree that Slate does not make, which ends the mode or keeps it from starting.
function rows_of(editor: Slate): Rows {
  const { children } = editor;
  let rows = known.get(children);
  if (rows) return rows;
  rows = [];
  const read_runs = (node: SlateNode, path_: number[]): Run[] => {
    if (typeof node.text === "string") return [{ path_, text_: node.text, is_void_: false }];
    return editor.isVoid(node) ? [{ path_, text_: ATOMIC_PLACEHOLDER, is_void_: true }] : [...node.children!].flatMap((child, nth) => read_runs(child, [...path_, nth]));
  };
  const read = (nodes: SlateNode[], path: number[]): void =>
    nodes.forEach((node, nth) => {
      const path_ = [...path, nth];
      const blocks = [...node.children!];
      // A block holds text and inlines, or other blocks, and never nothing.
      const kinds = new Set(blocks.map((child) => child.text !== undefined || !!editor.isInline(child)));
      if (kinds.size !== 1) throw Error("No Slate rows");
      const is_void_ = !!editor.isVoid(node);
      if (!is_void_ && kinds.has(false)) return read(blocks, path_);
      const runs_ = read_runs(node, path_);
      rows!.push({ path_, runs_, text_: runs_.map((run) => run.text_).join(""), is_void_ });
    });
  read([...children], []);
  known.set(children, rows);
  return rows;
}

const text_of = (editor: Slate): string => rows_of(editor).map((row) => row.text_).join("\n");

// The number of the row of a flat index, and the place in that row.
function place_of(rows: Row[], index: number): [nth: number, at: number] {
  let nth = 0;
  while (nth < rows.length - 1 && index > rows[nth]!.text_.length) index -= rows[nth++]!.text_.length + 1;
  return [nth, Math.min(index, rows[nth]!.text_.length)];
}

// The row and the run of a flat index, and the place in that run. A caret stands beside a chip in the text next to it, never in the chip.
function run_at(rows: Row[], index: number): [row: Row, run: Run, at: number] {
  const [nth, place] = place_of(rows, index);
  const row = rows[nth]!;
  let at = place;
  const run = row.runs_.find(({ text_, is_void_ }) => row.is_void_ || (!is_void_ && at <= text_.length) || ((at -= text_.length), false))!;
  return [row, run, at];
}

function point_at(editor: Slate, index: number): Point {
  const [row, run, offset] = run_at(rows_of(editor), index);
  return row.is_void_ ? { path: [...row.path_, 0], offset: 0 } : { path: run.path_, offset };
}

const range_at = (editor: Slate, anchor: number, head: number) => ({ anchor: point_at(editor, anchor), focus: point_at(editor, head) });

// Set, not applied as an operation, so the history of an edit holds no selection.
function select(editor: Slate, anchor: number, head: number): void {
  editor.selection = into_page(range_at(editor, anchor, head));
}

function remove(editor: Slate, start: number, end: number): void {
  select(editor, start, end);
  if (end > start) editor.deleteFragment();
}

const node_at = (editor: Slate, path: number[]): SlateNode => path.reduce((node: SlateNode, nth) => node.children![nth]!, editor);

// Whole rows go with their blocks, so the row that stays keeps its kind. The list or the quote around a row goes too when nothing else is in there.
function remove_rows(editor: Slate, rows: Row[]): void {
  for (let { path_: path } of rows.reverse()) {
    for (let above; (above = path.slice(0, -1)).length && node_at(editor, above).children!.length < 2; ) path = above;
    const operation = into_page<{ type: string; path: number[]; node?: SlateNode }>({ type: "remove_node", path });
    operation.node = node_at(editor, path);
    editor.apply(operation);
  }
}

type Cut = ReturnType<typeof cuts_for>[number];

// One cut of an edit. Throws `IMAGE_ROW` for a part of an image row, which goes or stays whole.
function make_cut(editor: Slate, { start_: start, end_: end, insert_: insert }: Cut): void {
  const rows = rows_of(editor);
  const [first, from] = place_of(rows, start);
  const [last, to] = place_of(rows, end);
  const rest = rows[first]!.text_.length - from;
  if (last > first && !insert) {
    if (!from && !to) return remove_rows(editor, rows.slice(first, last));
    if (!rest && to === rows[last]!.text_.length) return remove_rows(editor, rows.slice(first + 1, last + 1));
  }
  if (rows[first]!.is_void_ || rows[last]!.is_void_) throw IMAGE_ROW;
  if (last > first) {
    remove(editor, end - to, end);
    remove(editor, start, start + rest);
    remove_rows(editor, rows.slice(first + 1, last));
    const count = rows_of(editor).length;
    // The page's own Backspace joins the rows. In a heading or a quote it can first make the row a plain one.
    for (let tries = 3; tries-- && rows_of(editor).length === count; ) {
      select(editor, start + 1, start + 1);
      editor.deleteBackward("character");
    }
    end = start;
  }
  remove(editor, start, end);
  // Slate 0.94 leaves the caret inside a chip when a whole run of text in front of it was removed, and no text goes in there.
  select(editor, start, start);
  insert.split("\n").forEach((line, nth) => {
    // The break of Shift+Enter. A chat can send its message on `insertBreak`, the one of Enter.
    if (nth) editor.insertSoftBreak();
    if (line) editor.insertText(line);
  });
}

function index_of(rows: Row[], point: Point | undefined): number {
  let index = 0;
  for (const { runs_ } of rows) {
    for (const { path_, text_, is_void_ } of runs_) {
      if (point && path_.every((nth, at) => point.path[at] === nth)) return index + (is_void_ ? 0 : Math.min(point.offset, text_.length));
      index += text_.length;
    }
    index++;
  }
  return 0;
}

export const slate: Adapter<Slate> = {
  // React hangs its tree on each element it draws, as `__reactFiber$` or `__reactInternalInstance$` with a random end. The component around the host has the editor as a property.
  // A table is left to the page: its cells are rows here, and `dd` would take one out of the table.
  // React keeps two copies of a component, and the link can point at the older one, with the editor of the render before. Where the two differ, an edit could land in a document that is no longer shown.
  find_: (root) => {
    const page = page_of<Record<string, Fiber>>(root)!;
    let fiber: Fiber | null | undefined = page[Object.keys(page).find((name) => /^__react[FI]/.test(name))!];
    for (let left = MAX_FIBERS; fiber && left--; fiber = fiber.return) {
      const editor = fiber.memoizedProps?.editor;
      if (editor?.children?.[0]) return (fiber.alternate?.memoizedProps?.editor ?? editor) === editor && METHODS.every((name) => typeof editor[name] === "function") && !root.querySelector("td,th") ? editor : undefined;
    }
    return undefined;
  },
  text_: text_of,
  selection_: (editor) => {
    const { selection } = editor;
    const rows = rows_of(editor);
    if (rows.asked_ && rows.asked_.selection_ === selection) return rows.asked_;
    return { anchor_: index_of(rows, selection?.anchor), head_: index_of(rows, selection?.focus) };
  },
  select_: (editor, anchor_, head_) => {
    editor.apply(into_page({ type: "set_selection", properties: null, newProperties: range_at(editor, anchor_, head_) }));
    rows_of(editor).asked_ = { selection_: editor.selection, anchor_, head_ };
  },
  replace_: (editor, start, end, text) => {
    const before = text_of(editor);
    const history = editor.history ?? {};
    const { undos, redos } = history;
    const has_lists = Array.isArray(undos);
    // With an empty list the history has no step to join the edit to. So each edit is a step of its own, and a refused one can be taken back alone.
    if (has_lists) history.undos = into_page([]);
    let refusal: string | undefined = "";
    try {
      for (const cut of cuts_for(before.slice(start, end), text, start).reverse()) make_cut(editor, cut);
      if (text_of(editor) === before.slice(0, start) + text + before.slice(end)) refusal = undefined;
    } catch (error) {
      if (error === IMAGE_ROW) refusal = IMAGE_ROW;
    }
    // In a history of another shape the session takes the edit back, one step at a time.
    if (!has_lists) return refusal;
    try {
      if (refusal !== undefined) {
        for (let left = history.undos!.length; left--; ) editor.undo();
        history.redos = redos;
      }
    } finally {
      undos.push(...history.undos!);
      history.undos = undos;
      // `slate-history` holds 100 steps, and trims only a list it adds to itself.
      if (refusal === undefined) undos.splice(0, undos.length - 100);
    }
    return refusal;
  },
  history_: (editor, direction) => {
    const { children } = editor;
    const was = text_of(editor);
    editor[direction]();
    // The selection that a history gives back can be that of an edit before, or of the middle of one.
    const change = cuts_for(was, text_of(editor), 0)[0];
    if (change) slate.select_(editor, change.start_, change.start_);
    return editor.children !== children;
  },
  form_: (editor) => (rows_of(editor).form_ ??= JSON.stringify(editor.children)),
  // The end of the character before the index, or the start of the row. Undefined where the page has not drawn the document yet.
  edge_at_: (editor, root, index): DomPoint | undefined => {
    const rows = rows_of(editor);
    // Kept for one turn, since a motion asks for each character of a row.
    if (!rows.parts_) queueMicrotask(() => (rows.parts_ = undefined));
    const parts = (rows.parts_ ??= Array.from(root.querySelectorAll("[data-slate-void],[data-slate-node=text]:not([data-slate-void] *)")));
    const runs = rows.flatMap((row) => row.runs_);
    const [row, run, place] = run_at(rows, index);
    const part = parts[runs.indexOf(run)];
    if (!part || parts.length !== runs.length) return undefined;
    if (row.is_void_ || !run.text_) return { node: part, offset: place && part.childNodes.length };
    let at = place;
    const strings = Array.from(part.querySelectorAll("[data-slate-string]"), (string) => string.firstChild as Text);
    // Slate draws one more line feed after a text that ends in one.
    const node = part.textContent!.startsWith(run.text_) && strings.find(({ length }) => at <= length || ((at -= length), false));
    return node ? { node, offset: at } : undefined;
  },
  typing_refusal_: (editor, index) => (run_at(rows_of(editor), index)[0].is_void_ && IMAGE_ROW),
};
