// The /editor page: a stand-in for a code editor that keeps its own text, for the vim_editor pieces. The id names the stand-in, then words that change it:
//   cm5:      the DOM shape of CodeMirror 5 (a `.CodeMirror` root with a hidden textarea that takes the focus), the instance on the root as its `CodeMirror` property, and the instance's own text, selection and history. It answers only the calls the adapter makes, and a plain object from the extension's content script is refused as the browser refuses it, because the instance is made by the page.
//   vim:      the editor's own vim key map is on (`getOption("keyMap")` answers "vim").
//   readonly: the editor is read-only.
//   shadow:   the editor is built inside an open shadow root of `#shadow_host`.
//   big:      the text is over a million characters.
//   cm6:      the DOM shape of CodeMirror 6 (a `.cm-editor` root with a contenteditable `.cm-content` that takes the focus), the view on the content as `cmTile.view`, and a state that only `dispatch` changes. `old` puts the view at `cmView.view`, as older versions do, and `noinstance` leaves it off. `nohistory` binds no undo key. `long` has 600 lines, of which the DOM holds the eight around the caret. `search` adds the input of a search panel inside the root. `vim` adds the caret layer of the vim add-on.
//   ace:      the DOM shape of Ace (an `.ace_editor` root with a hidden `.ace_text-input` textarea), the instance as `env.editor` on the root, and the calls the adapter makes. `noenv` leaves the instance off the root, as a page that builds its editor by hand does. `vim` sets the vim keyboard handler.
//   monaco:   the DOM shape of Monaco (a `.monaco-editor` root with a hidden `.inputarea` textarea), the `monaco` global with the editor list, and the calls the adapter makes. `two` adds a second editor (its textarea is `input2`) with its own text. `noglobal` leaves the global off, as a bundled page does. `vim` adds the status bar of the Monaco vim add-on.
//   keys:     with any of the four, the editor takes the keys an editor binds itself, on keydown: Backspace (which takes back an empty pair), Left, Right, an Enter that indents as the line above, and `(`, which adds its `)`.
//   slate:    a Slate editor, with words of its own (slate_page.mjs).
//   hint_*:   an id that starts with `hint_` is a stand-in for the hint pieces, with the real hidden-input CSS (editor_hint_pages.mjs).
// The script names its globals apart from the page reporter's (`root` is one), because both share the page's global scope.
// The history merges a typed change into the one before it when both come within a second and a quarter, as CodeMirror's does. A change the extension makes has its own origin and never merges.
// The page publishes its state on the body: `data-doc` is the text as a JSON array of lines, `data-undo-steps` the number of undo steps, and `data-caret` the flat index of the selection head. The second editor of `two` publishes `data-doc-two`.
import { hinted_editor_page } from "./editor_hint_pages.mjs";
import { slate_page } from "./slate_page.mjs";

// The text model that the Ace, Monaco and CodeMirror 6 stand-ins share, as page script: the text, a selection, the history and the state on the body. The history keeps groups, and `edit` joins a change to the open group or starts a new one. `suffix` names the data attributes of a second editor.
const MODEL_SCRIPT = `
  function make_model(start_text, suffix, view) {
    const model = { text: start_text, anchor: 0, head: 0, done: [], undone: [], open: false };
    const lines = () => model.text.split("\\n");
    model.index_of = (row, column) => lines().slice(0, row).reduce((sum, line) => sum + line.length + 1, column);
    model.pos_of = (index) => {
      const before = model.text.slice(0, index).split("\\n");
      return { row: before.length - 1, column: before.at(-1).length };
    };
    model.publish = () => {
      view.textContent = model.text.length > 5000 ? "" : model.text;
      document.body.dataset["doc" + suffix] = JSON.stringify(model.text.length > 5000 ? [] : lines());
      if (!suffix) {
        document.body.dataset.undoSteps = String(model.done.length);
        document.body.dataset.caret = String(model.head);
      }
    };
    const state = () => ({ text: model.text, anchor: model.anchor, head: model.head });
    model.edit = (start, end, insert, joins) => {
      if (insert === "" && start === end) return;
      if (!(joins && model.open && model.done.length > 0)) model.done.push(state());
      model.open = true;
      model.undone = [];
      model.text = model.text.slice(0, start) + insert + model.text.slice(end);
      model.anchor = model.head = start + insert.length;
      model.publish();
    };
    model.step = (from, to) => {
      if (from.length === 0) return;
      to.push(state());
      Object.assign(model, from.pop());
      model.open = false;
      model.publish();
    };
    model.undo = () => model.step(model.done, model.undone);
    model.redo = () => model.step(model.undone, model.done);
    model.publish();
    return model;
  }
`;

// `state` answers the text and the caret, and `edit` and `select` change them.
const KEYS_SCRIPT = `
  function bind_editor_keys(input, state, edit, select) {
    input.addEventListener("keydown", (event) => {
      if (event.ctrlKey || event.altKey) return;
      const { text, head } = state();
      const pair = text.slice(head - 1, head + 1) === "()";
      const indent = /^ */.exec(text.slice(text.lastIndexOf("\\n", head - 1) + 1, head))[0];
      const act = {
        Backspace: () => head && edit(head - 1, head + (pair ? 1 : 0), ""),
        ArrowLeft: () => select(Math.max(0, head - 1)),
        ArrowRight: () => select(Math.min(text.length, head + 1)),
        Enter: () => edit(head, head, "\\n" + indent),
        "(": () => (edit(head, head, "()"), select(head + 1)),
      }[event.key];
      if (!act) return;
      event.preventDefault();
      act();
    });
  }
`;
const model_keys = (words) => (words.includes("keys") ? `${KEYS_SCRIPT} bind_editor_keys(document.getElementById("input"), () => ({ text: model.text, head: model.head }), (from, to, text) => model.edit(from, to, text, true), (at) => { model.anchor = model.head = at; model.publish(); });` : "");

// The Ace stand-in. Ace joins an edit to the open group while `session.mergeUndoDeltas` is on, and a timer of its own, a second here, turns it off. An edit that the extension makes turns it off first, so edits that follow each other fast stay separate steps.
function ace_page(words) {
  const html = '<div class="ace_editor" id="root" style="border:1px solid;width:400px;height:6em"><textarea class="ace_text-input" id="input" style="position:absolute;width:10px"></textarea><pre id="view" style="margin:0"></pre></div>';
  const script = `<script>(() => {
    ${MODEL_SCRIPT}
    const root = document.getElementById("root");
    const input = document.getElementById("input");
    const model = make_model(${words.includes("big") ? '"x".repeat(1000001)' : '["one two", "three four", "five"].join("\\n")'}, "", document.getElementById("view"));
    let merging_reset = 0;
    let last_typed = 0;
    const session = {
      mergeUndoDeltas: false,
      doc: {
        positionToIndex: (pos) => model.index_of(pos.row, pos.column),
        indexToPosition: (index) => model.pos_of(index),
      },
      replace: (range, insert) => {
        model.edit(model.index_of(range.start.row, range.start.column), model.index_of(range.end.row, range.end.column), insert, session.mergeUndoDeltas);
        last_typed = 0;
        session.mergeUndoDeltas = true;
        clearTimeout(merging_reset);
        merging_reset = setTimeout(() => (session.mergeUndoDeltas = false), 1000);
      },
    };
    const editor = {
      getValue: () => model.text,
      getReadOnly: () => ${words.includes("readonly")},
      getKeyboardHandler: () => ({ $id: ${words.includes("vim") ? '"ace/keyboard/vim"' : '"ace/keyboard/ace"'} }),
      undo: () => model.undo(),
      redo: () => model.redo(),
      session,
      selection: {
        getSelectionAnchor: () => model.pos_of(model.anchor),
        getSelectionLead: () => model.pos_of(model.head),
        toJSON: () => ({ start: model.pos_of(Math.min(model.anchor, model.head)), end: model.pos_of(Math.max(model.anchor, model.head)), isBackwards: model.head < model.anchor }),
        fromJSON: (data) => {
          const start = model.index_of(data.start.row, data.start.column);
          const end = model.index_of(data.end.row, data.end.column);
          model.anchor = data.isBackwards ? end : start;
          model.head = data.isBackwards ? start : end;
          model.publish();
        },
      },
    };
    if (!${words.includes("noenv")}) root.env = { editor };
    // Typing reaches the hidden textarea as input, and the editor reads it out and clears the textarea.
    input.addEventListener("input", () => {
      const typed = input.value;
      input.value = "";
      if (${words.includes("readonly")} || !typed) return;
      model.edit(Math.min(model.anchor, model.head), Math.max(model.anchor, model.head), typed, Date.now() - last_typed < 1250);
      last_typed = Date.now();
    });
    ${model_keys(words)}
    input.focus();
  })()</script>`;
  return { body: `${html}${script}` };
}

// The Monaco stand-in. An edit joins the open undo element until `pushUndoStop` closes it, as Monaco's does. `hasTextFocus` is true for the editor whose textarea has the focus.
function monaco_page(words) {
  const two = words.includes("two");
  const root_html = (n, suffix) => '<div class="monaco-editor" id="root' + n + '" style="border:1px solid;width:400px;height:4em"><textarea class="inputarea" id="input' + suffix + '" style="position:absolute;width:10px"></textarea><pre id="view' + n + '" style="margin:0"></pre></div>';
  const status_html = words.includes("vim") ? '<div id="status"><span>--NORMAL--</span><span class="vim-notification"></span></div>' : "";
  const script = `<script>(() => {
    ${MODEL_SCRIPT}
    class Selection {
      constructor(anchor_line, anchor_column, line, column) {
        this.start = { lineNumber: anchor_line, column: anchor_column };
        this.end = { lineNumber: line, column };
      }
      getSelectionStart() { return this.start; }
      getPosition() { return this.end; }
    }
    function make_editor(n, suffix, start_text) {
      const input = document.getElementById("input" + suffix);
      const model = make_model(start_text, suffix === "2" ? "Two" : "", document.getElementById("view" + n));
      const at = (pos) => model.index_of(pos.lineNumber - 1, pos.column - 1);
      const pos_of = (index) => {
        const pos = model.pos_of(index);
        return { lineNumber: pos.row + 1, column: pos.column + 1 };
      };
      input.addEventListener("input", () => {
        const typed = input.value;
        input.value = "";
        if (${words.includes("readonly")} || !typed) return;
        model.edit(Math.min(model.anchor, model.head), Math.max(model.anchor, model.head), typed, true);
      });
      ${model_keys(words)}
      return {
        input,
        hasTextFocus: () => document.activeElement === input,
        getOption: (option) => option === 92 && ${words.includes("readonly")},
        getModel: () => ({ getValue: () => model.text, getOffsetAt: at, getPositionAt: pos_of }),
        getSelections: () => [new Selection(...Object.values(pos_of(model.anchor)), ...Object.values(pos_of(model.head)))],
        setSelections: (selections) => {
          model.anchor = at(selections[0].start);
          model.head = at(selections[0].end);
          model.publish();
        },
        executeEdits: (source, edits) => model.edit(at(edits[0].range.start), at(edits[0].range.end), edits[0].text, true),
        pushUndoStop: () => { model.open = false; },
        trigger: (source, command) => (command === "undo" ? model.undo() : model.redo()),
      };
    }
    const first = make_editor("1", "", ${words.includes("big") ? '"x".repeat(1000001)' : '["one two", "three four", "five"].join("\\n")'});
    const editors = [first];
    if (${two}) editors.push(make_editor("2", "2", ["alpha beta", "gamma"].join("\\n")));
    if (!${words.includes("noglobal")}) window.monaco = { editor: { getEditors: () => editors, EditorOption: { readOnly: 92 } }, Selection, Range: { fromPositions: (start, end) => ({ start, end, startLineNumber: start.lineNumber, startColumn: start.column, endLineNumber: end.lineNumber, endColumn: end.column }) } };
    first.input.focus();
  })()</script>`;
  return { body: `${root_html("1", "")}${two ? root_html("2", "2") : ""}${status_html}${script}` };
}

// The CodeMirror 6 stand-in. Its history joins a change to the one before it as `history()` of @codemirror/commands does: within half a second, with no user event or one of `input.type` or `delete`, and with no selection move between them. Its undo binding takes the key with nothing to undo too, as `historyKeymap` does.
function cm6_page(words) {
  const search_html = words.includes("search") ? '<div class="cm-panels"><input id="search" value="find me"></div>' : "";
  const vim_html = words.includes("vim") ? '<div class="cm-cursorLayer cm-vimCursorLayer"></div>' : "";
  const html = `<div class="cm-editor"><div class="cm-scroller"><div class="cm-content" id="input" contenteditable="true" style="white-space:pre;min-height:3em;border:1px solid;width:400px"></div>${vim_html}</div>${search_html}</div>`;
  const text = words.includes("big") ? '"x".repeat(1000001)' : words.includes("long") ? 'Array.from({ length: 600 }, (_, at) => "l" + (at + 1)).join("\\n")' : '["one two", "three four", "five"].join("\\n")';
  const script = `<script>(() => {
    ${MODEL_SCRIPT}
    const content = document.getElementById("input");
    let model;
    const draw = () => {
      if (!model || model.text.length > 5000) return;
      const { row, column } = model.pos_of(model.head);
      const first = Math.max(0, row - 4);
      content.replaceChildren(...model.text.split("\\n").slice(first, first + 8).map((line) => {
        const element = Object.assign(document.createElement("div"), { className: "cm-line", textContent: line });
        if (!line) element.append(document.createElement("br"));
        return element;
      }));
      const line = content.children[row - first];
      if (document.activeElement === content) getSelection().collapse(line.firstChild.nodeType === 3 ? line.firstChild : line, line.firstChild.nodeType === 3 ? column : 0);
    };
    model = make_model(${text}, "", { set textContent(_text) { draw(); } });
    class EditorSelection {
      static range(anchor, head) { return { anchor, head }; }
      constructor(ranges) { this.ranges = ranges; }
      get main() { return this.ranges[0]; }
      replaceRange(range) { return new EditorSelection([range, ...this.ranges.slice(1)]); }
    }
    // As in the real state, the document is the same object until a change makes a new one.
    let doc = { length: 0, text: null };
    const doc_now = () => (doc.text === model.text ? doc : (doc = { length: model.text.length, text: model.text, toString() { return this.text; } }));
    let last_change = 0;
    let moved = false;
    const view = {
      contentDOM: content,
      get state() {
        return { doc: doc_now(), selection: new EditorSelection([{ anchor: model.anchor, head: model.head }]), readOnly: ${words.includes("readonly")}, lineBreak: "\\n" };
      },
      dispatch: ({ changes, selection, userEvent }) => {
        if (changes) {
          model.edit(changes.from, changes.to, changes.insert, !moved && Date.now() - last_change < 500 && (!userEvent || /^(input\\.type|delete)($|\\.)/.test(userEvent)));
          last_change = Date.now();
          moved = false;
        }
        if (!selection) return;
        if (!(selection instanceof EditorSelection)) throw new TypeError("no EditorSelection");
        if (Math.max(selection.main.anchor, selection.main.head) > model.text.length) throw new RangeError("Selection points outside of document");
        model.anchor = selection.main.anchor;
        model.head = selection.main.head;
        moved = true;
        model.publish();
      },
    };
    if (!${words.includes("noinstance")}) content.${words.includes("old") ? "cmView" : "cmTile"} = { view };
    // Any input that reaches the DOM would be lost from the model, so typing goes to the state and the rest is refused.
    content.addEventListener("beforeinput", (event) => {
      event.preventDefault();
      if (view.state.readOnly || event.inputType !== "insertText") return;
      view.dispatch({ changes: { from: Math.min(model.anchor, model.head), to: Math.max(model.anchor, model.head), insert: event.data }, userEvent: "input.type" });
    });
    content.addEventListener("keydown", (event) => {
      if (!event.ctrlKey || (event.key !== "z" && event.key !== "y") || ${words.includes("nohistory")}) return;
      event.preventDefault();
      if (event.key === "z") model.undo();
      else model.redo();
    });
    ${model_keys(words)}
    content.focus();
    draw();
  })()</script>`;
  return { body: `${html}${script}` };
}

export function editor_page(id) {
  const words = id.split("_");
  if (id.startsWith("hint_")) return hinted_editor_page(id);
  if (words.includes("ace")) return ace_page(words);
  if (words.includes("monaco")) return monaco_page(words);
  if (words.includes("cm6")) return cm6_page(words);
  if (words.includes("slate")) return slate_page(words);
  const root_html = '<div class="CodeMirror" style="border:1px solid;width:400px;height:6em"><div style="overflow:hidden;position:relative;width:3px;height:0"><textarea id="input" autocapitalize="off" autocorrect="off" spellcheck="false" style="position:absolute;width:1000px"></textarea></div><pre id="view" style="margin:0"></pre></div>';
  const script = `<script>
    const text_lines = ["one two", "three four", "five"];
    const SHADOW = ${words.includes("shadow")};
    const holder = document.getElementById("shadow_host");
    if (SHADOW) holder.attachShadow({ mode: "open" }).innerHTML = ${JSON.stringify(root_html)};
    const scope = SHADOW ? holder.shadowRoot : document;
    const editor_root = scope.querySelector(".CodeMirror");
    if (editor_root) {
      const view = scope.getElementById("view");
      const input = scope.getElementById("input");
      let text = ${words.includes("big") ? '"x".repeat(1000001)' : 'text_lines.join("\\n")'};
      let anchor = 0;
      let head = 0;
      let done = [];
      let undone = [];
      let last_origin = "";
      let last_time = 0;
      const lines = () => text.split("\\n");
      const index_of = (pos) => lines().slice(0, pos.line).reduce((sum, line) => sum + line.length + 1, pos.ch);
      const pos_of = (index) => {
        const before = text.slice(0, index).split("\\n");
        return { line: before.length - 1, ch: before.at(-1).length };
      };
      const publish = () => {
        view.textContent = text.length > 5000 ? "" : text;
        document.body.dataset.doc = JSON.stringify(text.length > 5000 ? [] : lines());
        document.body.dataset.undoSteps = String(done.length);
        document.body.dataset.caret = String(head);
      };
      const state = () => ({ text, anchor, head });
      const restore = (entry) => ({ text, anchor, head } = entry);
      const READONLY = ${words.includes("readonly")};
      const editor = {
        getValue: () => text,
        listSelections: () => [{ anchor: pos_of(anchor), head: pos_of(head) }],
        indexFromPos: (pos) => index_of(pos),
        posFromIndex: (index) => pos_of(index),
        getCursor: (which) => pos_of(which === "anchor" ? anchor : head),
        setSelections: (ranges, primary) => {
          anchor = index_of(ranges[primary].anchor);
          head = index_of(ranges[primary].head);
          publish();
        },
        replaceRange: (insert, from, to, origin) => {
          const start = index_of(from);
          const end = index_of(to);
          if (insert === "" && start === end) return;
          const now = Date.now();
          const merges = origin.startsWith("+") && origin === last_origin && now - last_time < 1250 && done.length > 0;
          if (!merges) done.push(state());
          undone = [];
          last_origin = origin;
          last_time = now;
          text = text.slice(0, start) + insert + text.slice(end);
          anchor = head = start + insert.length;
          publish();
        },
        undo: () => {
          if (done.length === 0) return;
          undone.push(state());
          restore(done.pop());
          last_origin = "";
          publish();
        },
        redo: () => {
          if (undone.length === 0) return;
          done.push(state());
          restore(undone.pop());
          last_origin = "";
          publish();
        },
        getOption: (name) => (name === "readOnly" ? READONLY : name === "keyMap" ? ${words.includes("vim") ? '"vim"' : '"default"'} : undefined),
      };
      editor_root.CodeMirror = editor;
      // Typing reaches the hidden textarea as input, and the editor reads it out and clears the textarea, as CodeMirror does.
      input.addEventListener("input", () => {
        const typed = input.value;
        input.value = "";
        if (READONLY || !typed) return;
        const from = Math.min(anchor, head);
        const to = Math.max(anchor, head);
        editor.replaceRange(typed, pos_of(from), pos_of(to), "+input");
      });
      ${words.includes("keys") ? `${KEYS_SCRIPT} bind_editor_keys(input, () => ({ text, head }), (from, to, typed) => editor.replaceRange(typed, pos_of(from), pos_of(to), "+input"), (at) => { anchor = head = at; publish(); });` : ""}
      publish();
      input.focus();
    }
  </script>`;
  const body = words.includes("shadow") ? '<div id="shadow_host"></div>' : root_html;
  return { body: `${body}${script}` };
}
