// The CodeMirror 6 adapter. Its root is the focused `.cm-content`, which draws only the lines near the view, so the text comes from the editor's state and never from the DOM. The view hangs on that element under a private name that changed between versions.

import type { Adapter } from "./box.ts";
import { into_page, page_of } from "./page_value.ts";

type Doc = { length: number; toString: () => string };
type Range = { anchor: number; head: number };
type Selection = { main: Range; replaceRange: (range: Range) => Selection; constructor: { range: (anchor: number, head: number) => Range } };
type Spec = { selection?: Selection; scrollIntoView?: boolean; changes?: { from: number; to: number; insert: string }; userEvent?: string };
type Cm6 = { state: { doc: Doc; selection: Selection; readOnly: boolean; lineBreak: string }; contentDOM: Element; dispatch: (spec: Spec) => void };

export const cm6: Adapter<Cm6> = {
  // `cmTile` from @codemirror/view 6.39, `cmView` before it.
  find_: (root) => {
    const page = page_of<{ cmTile?: { view?: Cm6 }; cmView?: { view?: Cm6 } }>(root);
    return (page?.cmTile ?? page?.cmView)?.view;
  },
  text_: (editor) => editor.state.doc.toString(),
  selection_: ({ state }) => ({ anchor_: state.selection.main.anchor, head_: state.selection.main.head }),
  // The page's own `replaceRange` keeps the other cursors. Its answer is an instance of a page class, which `cloneInto` would strip to a plain object, so it is set on the copy afterwards. The ends are clamped because CodeMirror throws on a place past the text, where an edit that the page refused can leave them.
  select_: (editor, anchor, head) => {
    const { doc, selection } = editor.state;
    const spec = into_page<Spec>({ scrollIntoView: true });
    spec.selection = selection.replaceRange(selection.constructor.range(Math.min(anchor, doc.length), Math.min(head, doc.length)));
    editor.dispatch(spec);
  },
  // The history joins a change to the one before it when it has no user event, or one of `input.type` or `delete`. Plain `input` keeps each edit a step of its own.
  replace_: (editor, from, to, text) => editor.dispatch(into_page({ changes: { from, to, insert: text.replaceAll("\n", editor.state.lineBreak) }, userEvent: "input" })),
  // The view has no undo to call, so the page's key binding is pressed. The binding can take the key with nothing to undo, and a page with no history ignores it, so only a changed document counts as a step.
  // CodeMirror reads a Shift chord on a Mac by its key code.
  // The key does not bubble, because the page around the editor can bind the same keys to an undo of its own.
  history_: (editor, direction) => {
    const { doc } = editor.state;
    const mac = navigator.platform.startsWith("Mac");
    const z = mac || direction === "undo";
    editor.contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key: z ? "z" : "y", keyCode: z ? 90 : 89, ctrlKey: !mac, metaKey: mac, shiftKey: mac && direction === "redo", cancelable: true }));
    return editor.state.doc !== doc;
  },
  read_only_: (editor) => editor.state.readOnly,
};
