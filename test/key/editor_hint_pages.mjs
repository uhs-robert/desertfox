// The stand-ins of the /editor page for the hint pieces. Unlike the vim stand-ins, the hidden input here has the CSS the real library gives it, because the hints rules read size, clip and cover. The id is `hint_<kind>` plus words:
//   monaco, ace, cm5: the DOM shape and the hidden-input CSS measured on Monaco 0.58, Ace 1.45 and CodeMirror 5.65: Monaco's `.inputarea` at 0 by 0 px and z-index -10, Ace's `.ace_text-input` at 3 by 1 px with no opacity under the later `.ace_content`, CodeMirror 5's 5 by 16 px textarea in a 3 by 0 px wrapper that clips it.
//   find:     a visible find box (a textarea) inside the editor root, which keeps a hint of its own.
//   two:      a second editor of the same kind.
//   before, after: an ordinary input before or after the editor in the document.
//   dialog:   a fixed box over the whole page, with one button, as an open dialog.
//   half:     the page scrolls so that the top half of the editor, and so its hidden input, is out of view.
//   readonly: the hidden input carries `readonly`.
//   popup:    Ace's autocomplete popup: an editor root of its own, with an input of its own that sits off screen, beside the page's editor.
// The page publishes the id of the last focused textarea in `data-focused`, the text typed into the hidden inputs in `data-typed`, and the id of the element a mouse hover last reached on an editor in `data-hover`.

const TEXT = "one two<br>three four";

const find_box = (words, n) => (words.includes("find") ? `<textarea class="find" id="find${n}" style="position:absolute;right:4px;top:4px;width:120px;height:20px;z-index:35"></textarea>` : "");

const EDITORS = {
  monaco: (n, extra, words) =>
    `<div class="monaco-editor" id="root${n}" style="position:relative;width:400px;height:100px;border:1px solid"><div class="overflow-guard" style="position:relative;overflow:hidden;width:100%;height:100%"><div class="view-lines" style="position:absolute;left:0;top:0;right:0;bottom:0">${TEXT}</div><textarea class="inputarea" id="input${n}" ${extra} style="position:absolute;z-index:-10;width:0;height:0;top:0;left:0;min-width:0;min-height:0;margin:0;padding:0;border:none;overflow:hidden;resize:none;color:transparent;background-color:transparent;outline:none"></textarea></div>${find_box(words, n)}</div>`,
  ace: (n, extra, words) =>
    `<div class="ace_editor" id="root${n}" style="position:relative;width:400px;height:100px;border:1px solid;overflow:hidden"><textarea class="ace_text-input" id="input${n}" ${extra} style="position:absolute;z-index:0;width:3px;height:1px;top:0;left:0;margin:0;padding:0;border:0;outline:none;resize:none;background:transparent"></textarea><div class="ace_scroller" style="position:absolute;left:0;top:0;right:0;bottom:0"><div class="ace_content" style="position:absolute;left:0;top:0;right:0;bottom:0">${TEXT}</div></div>${find_box(words, n)}</div>`,
  cm5: (n, extra, words) =>
    `<div class="CodeMirror" id="root${n}" style="position:relative;overflow:hidden;width:400px;height:100px;border:1px solid"><div style="overflow:hidden;position:relative;width:3px;height:0;top:0;left:0"><textarea id="input${n}" ${extra} style="position:absolute;bottom:-1em;padding:0;width:5px;height:16px;outline:none"></textarea></div><div class="CodeMirror-scroll" style="position:absolute;left:0;top:0;right:0;bottom:0"><pre class="CodeMirror-line" style="margin:0">${TEXT}</pre></div>${find_box(words, n)}</div>`,
};

export function hinted_editor_page(id) {
  const words = id.split("_");
  const kind = ["monaco", "ace", "cm5"].find((name) => words.includes(name));
  const extra = words.includes("readonly") ? "readonly" : "";
  const editors = [EDITORS[kind]("1", extra, words), ...(words.includes("two") ? [EDITORS[kind]("2", extra, words)] : [])].join('<div style="height:20px"></div>');
  const side = '<input id="side" style="display:block;width:200px;margin:10px 0">';
  const dialog = words.includes("dialog") ? '<div id="dialog" style="position:fixed;left:0;top:0;right:0;bottom:0;background:#fff;z-index:1000"><button id="ok">OK</button></div>' : "";
  const popup = words.includes("popup") ? '<div class="ace_editor ace_autocomplete" id="popup" style="position:absolute;left:60px;top:40px;width:200px;height:60px;background:#fff;border:1px solid"><textarea class="ace_text-input" id="popup_input" style="position:absolute;left:-80px;top:2px;width:2.5px;height:1px;opacity:0"></textarea><div class="ace_content" style="position:absolute;left:0;top:0;right:0;bottom:0">help<br>hello</div></div>' : "";
  const lead = words.includes("half") ? '<div style="height:600px"></div>' : "";
  const script = `<script>
    document.body.dataset.typed = "";
    for (const input of document.querySelectorAll("textarea")) {
      input.addEventListener("focus", () => (document.body.dataset.focused = input.id));
      input.addEventListener("input", () => { document.body.dataset.typed += input.value; input.value = ""; });
    }
    for (const editor_root of document.querySelectorAll("[id^=root]")) editor_root.addEventListener("mouseover", (event) => (document.body.dataset.hover = event.target.id));
    if (${words.includes("half")}) scrollTo(0, 600 + 50 + 10);
  </script>`;
  return { body: `${lead}${words.includes("before") ? side : ""}${editors}${words.includes("after") ? side : ""}<div style="height:2000px"></div>${dialog}${popup}${script}` };
}
