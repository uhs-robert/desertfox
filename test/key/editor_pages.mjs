// The /editor page: a stand-in for a code editor that keeps its own text, for the vim_editor pieces. The id names the stand-in, then words that change it:
//   cm5:      the DOM shape of CodeMirror 5 (a `.CodeMirror` root with a hidden textarea that takes the focus), the instance on the root as its `CodeMirror` property, and the instance's own text, selection and history. It answers only the calls the adapter makes, and a plain object from the extension's content script is refused as the browser refuses it, because the instance is made by the page.
//   vim:      the editor's own vim key map is on (`getOption("keyMap")` answers "vim").
//   readonly: the editor is read-only.
//   shadow:   the editor is built inside an open shadow root of `#shadow_host`.
//   big:      the text is over a million characters.
//   cm6:      a `.cm-editor` box with a contenteditable `.cm-content`, which vim mode leaves alone.
// The script names its globals apart from the page reporter's (`root` is one), because both share the page's global scope.
// The history merges a typed change into the one before it when both come within a second and a quarter, as CodeMirror's does. A change the extension makes has its own origin and never merges.
// The page publishes its state on the body: `data-doc` is the text as a JSON array of lines, `data-undo-steps` the number of undo steps, and `data-caret` the flat index of the selection head.

export function editor_page(id) {
  const words = id.split("_");
  const root_html = '<div class="CodeMirror" style="border:1px solid;width:400px;height:6em"><div style="overflow:hidden;position:relative;width:3px;height:0"><textarea id="input" autocapitalize="off" autocorrect="off" spellcheck="false" style="position:absolute;width:1000px"></textarea></div><pre id="view" style="margin:0"></pre></div>';
  const cm6_html = '<div class="cm-editor"><div class="cm-content" id="content" contenteditable="true" style="min-height:3em;border:1px solid;width:400px">one two</div></div>';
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
      publish();
      input.focus();
    } else {
      document.getElementById("content").focus();
    }
  </script>`;
  const body = words.includes("cm6") ? cm6_html : words.includes("shadow") ? '<div id="shadow_host"></div>' : root_html;
  return { body: `${body}${script}` };
}
