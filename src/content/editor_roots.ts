// The code editors that keep their own text model: where their roots and the hidden inputs that take their typing are named. The vim entry, the hints and `gi` all read them from here.

// The roots of CodeMirror 5, Ace, Monaco and CodeMirror 6. CodeMirror 6 has no hidden input: the contenteditable `.cm-content` takes the focus and the typing. It is the root in place of the `.cm-editor` around it, so the search panel in there stays a field of its own.
export const EDITOR_ROOTS = ".CodeMirror,.ace_editor,.monaco-editor,.cm-content";

// The root of a code editor, or null. `closest` stops at a shadow root, and the hidden input of an editor sits in the same tree as its root.
export const editor_root_of = (element: Element | null): Element | null => element!.closest(EDITOR_ROOTS);

// The editing host of a Slate editor, which takes the focus and the typing itself. It is not in the list above, so a text box inside one of its images stays a field of its own.
export const SLATE_HOST = "[data-slate-editor]";

// The one input each editor types through: Monaco's `inputarea`, Ace's `ace_text-input` and CodeMirror 5's textarea in its off-screen wrapper. The find box of an editor is not here, so it stays a field of its own. Ace's autocomplete popup is an editor of its own with an input of its own, which stays out, so the popup takes no label as an editor.
const HIDDEN_INPUTS = ".monaco-editor .inputarea,.ace_editor:not(.ace_autocomplete) .ace_text-input,.CodeMirror>div>textarea";

// The editor root that stands in for the box of a hidden input, which is 0 to 5 px, clipped or under the text. Null for any other element.
export const hidden_input_box_of = (element: Element): Element | null => (element.localName === "textarea" && element.matches(HIDDEN_INPUTS) ? editor_root_of(element) : null);

// An editor root whose hidden input carries the label, so the root takes none.
export const has_hidden_input = (element: Element): boolean => element.matches(EDITOR_ROOTS) && element.querySelector(HIDDEN_INPUTS) !== null;
