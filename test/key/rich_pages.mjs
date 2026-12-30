// The /rich page: a contenteditable box for the vim_rich pieces. The id names the host, each as a word of the id:
//   plain:  a bare editing host of paragraphs, as the browser edits it with its own undo.
//   model:  a small stand-in for a framework editor such as ProseMirror, with its class. It keeps the text as a list of paragraphs, rebuilds all its DOM from that list after each input, puts the caret back, and keeps its own history on Ctrl+Z and Ctrl+Y, grouping inputs within five seconds. The browser's undo does nothing in it.
//   late:     a small stand-in for Lexical, with its attribute. It cancels each edit but a text typed at a caret, takes it into its own list of paragraphs and draws that in a microtask, or at once on `__lexicalEditor.update` with `discrete`. It keeps its own history on Ctrl+Z, Ctrl+Y and Ctrl+Shift+Z.
//   nobreak:  (with late) it refuses a new paragraph, as a one-line Lexical editor does, and keeps no history, so nothing takes back a part that landed.
//   wrapped: the host is the `.cm-content` of a CodeMirror 6 editor that shows no view, which vim mode leaves alone.
// More words change either kind:
//   item:     (bare host) a list whose second item is empty, then a paragraph.
//   inner:    (bare host) a list whose items each hold a paragraph, between two paragraphs.
//   breaks:   (bare host) rows in one block with a `<br>` between them, as a mail quote has, the fourth with a link and an image. `data-kept` publishes their ids.
//   mail:     (bare host) a plain-text mail reply, named by the next word (`MAIL_ROWS`). Each `<br>` has an id, so the markup shows which one an edit took and which one Firefox made.
//   marks:    (bare host) the rows hold a `<b>` run and a `<span contenteditable="false" data-chip>` chip, and `data-marks` publishes the bold runs and the chip count as JSON.
//   kinds:    (with marks) the second row is a heading, so the rows stand in blocks of two kinds.
//   list:     (bare host) a list of two items between two paragraphs, every row with a link and an image. `data-kept` publishes the ids of the links and images.
//   split:    (stand-in) the history groups only inputs in the same paragraph, as ProseMirror groups only adjacent edits, so an edit that lands row by row is one history entry per row.
//   collapse: the host collapses blanks (`white-space: normal`) in place of `pre-wrap`, so spaces that `A` pads a short row with do not show in the text.
//   pm:       (stand-in) the empty line is `<p><br class="ProseMirror-trailingBreak"></p>`, and on each `selectionchange` the stand-in reads the DOM selection and writes it back the way ProseMirror does: both ends as text positions (a text node and an offset), with the focus end last.
//   keycode:  (stand-in) the history reads the key by its legacy key code and takes redo from Ctrl+Shift+Z alone, as Quill 1 does.
//   shadow:   (bare host) the host is built inside an open shadow root of `#shadow_host`, so `document.activeElement` is that element while the focus sits in the box.
//   scroll:   the host is short and scrolls, over twelve rows.
//   nl:       (bare host) the rows are one paragraph's text joined by line feeds, in a host with `white-space: break-spaces`, the value ProseMirror's own style sheet gives its host. Such a host shows each line feed as a line break.
// The page publishes its state on the body, where the test reads it from outside the page's world: `data-doc` is the paragraphs as JSON (the model's own list for the stand-in), `data-undo-keys` counts the Ctrl+Z and Ctrl+Y keydowns the page saw and `data-native-undo` the beforeinput events of the browser's own history.

export function rich_page(id) {
  const words = id.split("_");
  const model = words.includes("model");
  const late = words.includes("late");
  const marks = words.includes("marks") && !model;
  const second = words.includes("kinds") ? "h2" : "p";
  const rows = words.includes("scroll") ? Array.from({ length: 12 }, (_, at) => `row ${String(at + 1).padStart(2, "0")} abcdef`) : ["one two", "three four", "five"];
  const host_html = `<div id="box" ${late ? 'data-lexical-editor="true" ' : ""}${model ? 'class="ProseMirror" ' : words.includes("wrapped") ? 'class="cm-content" ' : ""}contenteditable="true" style="white-space:${words.includes("collapse") ? "normal" : words.includes("nl") ? "break-spaces" : "pre-wrap"};border:1px solid;min-height:3em;width:400px${words.includes("scroll") ? ";height:4.5em;overflow:auto" : ""}"></div>`;
  const script = `<script>
    const SHADOW = ${words.includes("shadow")};
    if (SHADOW) document.getElementById("shadow_host").attachShadow({ mode: "open" }).innerHTML = ${JSON.stringify(host_html)};
    const box = (SHADOW ? document.getElementById("shadow_host").shadowRoot : document).getElementById("box");
    const SPLIT = ${words.includes("split")};
    const PM = ${words.includes("pm")};
    const KEYCODE = ${words.includes("keycode")};
    const NL = ${words.includes("nl")};
    const NOBREAK = ${words.includes("nobreak")};
    document.body.dataset.undoKeys = "0";
    document.body.dataset.nativeUndo = "0";
    const count = (name) => (document.body.dataset[name] = String(Number(document.body.dataset[name]) + 1));
    addEventListener("beforeinput", (event) => event.inputType.startsWith("history") && count("nativeUndo"), true);
    const publish = () => {
      document.body.dataset.doc = JSON.stringify(window.rich_lines());
      document.body.dataset.kept = [...box.querySelectorAll("a,img")].map((element) => element.id).join(" ");
      document.body.dataset.marks = JSON.stringify([[...box.querySelectorAll("b")].map((bold) => bold.textContent), box.querySelectorAll("[data-chip]").length]);
    };
    ${late ? LATE_STAND_IN : model ? STAND_IN : 'window.rich_lines = () => (NL ? box.firstElementChild.textContent.split("\\n") : [...box.children].map((paragraph) => paragraph.textContent)); new MutationObserver(publish).observe(box, { subtree: true, childList: true, characterData: true });'}
    window.rich_set = (lines) => {
      ${words.includes("mail") ? `box.innerHTML = ${JSON.stringify(MAIL_ROWS[words[words.indexOf("mail") + 1]])}` : words.includes("inner") ? `box.innerHTML = '${INNER_LIST}'` : words.includes("item") ? `box.innerHTML = '${EMPTY_ITEM}'` : words.includes("breaks") ? `box.innerHTML = '${BREAK_ROWS}'` : words.includes("list") ? `box.innerHTML = '${LIST}'` : marks ? `box.innerHTML = '<p>one <b>two</b></p><${second}>three <span contenteditable="false" data-chip>X</span>four</${second}><p>five</p>'` : model || late ? "set_model(lines)" : 'if (NL) return box.replaceChildren(Object.assign(document.createElement("p"), { textContent: lines.join("\\n") })); box.replaceChildren(...lines.map((line) => { const paragraph = document.createElement("p"); if (line) paragraph.textContent = line; else paragraph.append(Object.assign(document.createElement("br"), { className: PM ? "ProseMirror-trailingBreak" : "" })); return paragraph; }))'};
    };
    window.rich_set(${JSON.stringify(rows)});
    box.focus();
  </script>`;
  const host = words.includes("shadow") ? '<div id="shadow_host"></div>' : host_html;
  return { body: words.includes("wrapped") ? `<div class="cm-editor">${host}</div>${script}` : `${host}${script}` };
}

const linked_row = (n) => `w${n} <a href="#" id="a${n}">l${n}</a> <img id="i${n}" alt=""> t${n}`;
const LIST = `<p>${linked_row(1)}</p><ul><li>${linked_row(2)}</li><li>${linked_row(3)}</li></ul><p>${linked_row(4)}</p>`;

const EMPTY_ITEM = "<ul><li>one</li><li><br></li></ul><p>after</p>";

const BREAK_ROWS = `one<br>two<br>three<br>${linked_row(4)}<br>five<br>six<br>seven`;

// A quote half is a block `<span>` that ends in a `<br>` of its own, as Enter in a quote leaves it.
const quote_half = (rows) => `<span style="display:block">${rows}</span>`;
const MAIL_ROWS = {
  blanks: `<div>On x wrote:<br id="p1"></div>${quote_half('aa<br id="q1">ab<br id="q2">')}<br id="b1"><br id="b2">${quote_half('Body<br id="q3">')}`,
  answer: `${quote_half('ab<br id="q1">')}answer<br id="b1">${quote_half('cd<br id="q2">')}`,
  table: "<p>a</p>text<br><table><tbody><tr><td>x</td><td>y</td></tr></tbody></table><p>b</p>",
  block: "<ul><li>a</li></ul><br><div><br>Body</div><p>b</p>",
  feed: "<p>a</p><pre>b\n</pre>",
  tail: "<p>Intro</p><pre>a\n\nb\n</pre>",
  last: "one<br>two",
  gap: "one<br><br>two",
  link: '<p>one</p><p><a href="#" id="a1">two</a></p>',
  ended: 'one<br><a href="#" id="a1">two</a><br>',
  above: 'one<br><a href="#" id="a1">two</a><br><div>-- <br>me</div>',
  span: "<p>one<br>two</p><p>x<br>y</p>",
};

const INNER_LIST = `<p>top</p><ul><li><p>one</p></li><li><p>${linked_row(2)}</p></li></ul><p>end</p>`;

const STAND_IN = `
  let doc = [""];
  let undo_stack = [];
  let redo_stack = [];
  const render = () => box.replaceChildren(...doc.map((line) => { const paragraph = document.createElement("p"); if (line) paragraph.textContent = line; else paragraph.append(Object.assign(document.createElement("br"), { className: PM ? "ProseMirror-trailingBreak" : "" })); return paragraph; }));
  const read = () => [...box.children].map((paragraph) => paragraph.textContent.replace(/\\u00a0/g, " "));
  const caret = () => {
    const selection = getSelection();
    const node = selection.anchorNode;
    const paragraph = node === box ? box.children[selection.anchorOffset] : (node.nodeType === 3 ? node.parentNode : node).closest("p");
    return [[...box.children].indexOf(paragraph), node === box ? 0 : selection.anchorOffset];
  };
  const place = (line, offset) => {
    const paragraph = box.children[Math.max(0, Math.min(line, doc.length - 1))];
    getSelection().collapse(paragraph.firstChild?.nodeType === 3 ? paragraph.firstChild : paragraph, paragraph.firstChild?.nodeType === 3 ? Math.min(offset, doc[line].length) : 0);
  };
  const restore = (from, to) => {
    to.push(JSON.stringify(doc));
    doc = JSON.parse(from.pop());
    render();
    place(0, 0);
    publish();
  };
  // Inputs within five seconds share one history entry, as a framework groups typing. With the word "split" an input in another paragraph than the last one starts an entry.
  let last_input_ms = 0;
  let last_line = -1;
  box.addEventListener("input", () => {
    const [line, offset] = caret();
    if (Date.now() - last_input_ms > 5000 || (SPLIT && line !== last_line)) undo_stack.push(JSON.stringify(doc));
    last_input_ms = Date.now();
    last_line = line;
    redo_stack = [];
    doc = read();
    render();
    place(line, offset);
    publish();
  });
  box.addEventListener("keydown", (event) => {
    const is_z = KEYCODE ? (event.which || event.keyCode) === 90 : event.key.toLowerCase() === "z";
    if (!event.ctrlKey || (!is_z && (KEYCODE || event.key !== "y"))) return;
    count("undoKeys");
    // ProseMirror looks a key with Shift up again without the Shift when its first command had nothing to do, so a lowercase z that finds no redo is an undo. A keyboard sends an uppercase Z there.
    const undo = [undo_stack, redo_stack];
    const redo = [redo_stack, undo_stack];
    const commands = is_z && !event.shiftKey ? [undo] : KEYCODE || event.key !== "z" ? [redo] : [redo, undo];
    // A framework takes the key only when it has a step to walk, as ProseMirror's undo command does.
    const walk = commands.find(([from]) => from.length > 0);
    if (!walk) return;
    event.preventDefault();
    restore(...walk);
  });
  // ProseMirror reads the DOM selection into its state and writes the state back as text positions.
  const point_of = (node, offset) => {
    if (node === box) node = box.children[Math.min(offset, box.children.length - 1)], offset = 0;
    const paragraph = (node.nodeType === 3 ? node.parentNode : node).closest("p");
    const text = paragraph.firstChild?.nodeType === 3 ? paragraph.firstChild : null;
    if (!text) return [paragraph, 0];
    return node.nodeType === 3 ? [node, offset] : [text, Math.min(offset ? text.length : 0, text.length)];
  };
  document.addEventListener("selectionchange", () => {
    const selection = getSelection();
    if (!PM || !selection.anchorNode || !box.contains(selection.anchorNode) || !box.contains(selection.focusNode)) return;
    const [anchor_node, anchor_offset] = point_of(selection.anchorNode, selection.anchorOffset);
    const [focus_node, focus_offset] = point_of(selection.focusNode, selection.focusOffset);
    if (anchor_node !== selection.anchorNode || anchor_offset !== selection.anchorOffset || focus_node !== selection.focusNode || focus_offset !== selection.focusOffset) selection.setBaseAndExtent(anchor_node, anchor_offset, focus_node, focus_offset);
  });
  window.rich_lines = () => doc.slice();
  const set_model = (lines) => {
    doc = lines.slice();
    undo_stack = [];
    redo_stack = [];
    last_input_ms = 0;
    last_line = -1;
    render();
    publish();
  };
`;

const LATE_STAND_IN = `
  let doc = [""];
  const undo_stack = [];
  const redo_stack = [];
  // The caret to draw, while a change of the list is not drawn yet.
  let pending;
  const flush = () => {
    if (!pending) return;
    const [line, offset] = pending;
    pending = undefined;
    box.replaceChildren(...doc.map((text) => { const paragraph = document.createElement("p"); if (text) paragraph.textContent = text; else paragraph.append(document.createElement("br")); return paragraph; }));
    const paragraph = box.children[line];
    getSelection().collapse(paragraph.firstChild.nodeType === 3 ? paragraph.firstChild : paragraph, offset);
    publish();
  };
  const draw_later = (caret) => {
    pending = caret;
    queueMicrotask(flush);
  };
  const point_of = (node, offset) => {
    const paragraph = node === box ? box.children[Math.min(offset, box.children.length - 1)] : (node.nodeType === 3 ? node.parentNode : node).closest("p");
    const line = Math.min([...box.children].indexOf(paragraph), doc.length - 1);
    return [line, node.nodeType === 3 ? Math.min(offset, doc[line].length) : offset ? doc[line].length : 0];
  };
  box.addEventListener("beforeinput", (event) => {
    if (event.inputType.startsWith("history")) return event.preventDefault();
    if (NOBREAK && event.inputType === "insertParagraph") return event.preventDefault();
    const selection = getSelection();
    const [from, to] = [point_of(selection.anchorNode, selection.anchorOffset), point_of(selection.focusNode, selection.focusOffset)].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const collapsed = from[0] === to[0] && from[1] === to[1];
    if (!NOBREAK) undo_stack.push(JSON.stringify(doc));
    redo_stack.length = 0;
    // The browser draws this one itself, as Lexical lets it.
    if (event.inputType === "insertText" && collapsed && !pending) return;
    event.preventDefault();
    if (collapsed && event.inputType === "deleteContentBackward") {
      if (from[1]) from[1]--;
      else if (from[0]) from.splice(0, 2, from[0] - 1, doc[from[0] - 1].length);
    }
    const head = doc[from[0]].slice(0, from[1]);
    const tail = doc[to[0]].slice(to[1]);
    const typed = event.inputType === "insertText" ? event.data : "";
    const split = event.inputType === "insertParagraph";
    doc.splice(from[0], to[0] - from[0] + 1, ...(split ? [head, tail] : [head + typed + tail]));
    draw_later(split ? [from[0] + 1, 0] : [from[0], from[1] + typed.length]);
  });
  box.addEventListener("input", () => {
    doc = [...box.children].map((paragraph) => paragraph.textContent.replace(/\\u00a0/g, " "));
    publish();
  });
  box.addEventListener("keydown", (event) => {
    const key = event.key.toLowerCase();
    if (!event.ctrlKey || (key !== "z" && key !== "y")) return;
    const [from, to] = key === "y" || event.shiftKey ? [redo_stack, undo_stack] : [undo_stack, redo_stack];
    if (!from.length) return;
    event.preventDefault();
    to.push(JSON.stringify(doc));
    doc = JSON.parse(from.pop());
    draw_later([0, 0]);
  });
  box.__lexicalEditor = {
    update: (change, options) => {
      change();
      if (options?.discrete) flush();
    },
  };
  window.rich_lines = () => doc.slice();
  const set_model = (lines) => {
    doc = lines.slice();
    undo_stack.length = 0;
    redo_stack.length = 0;
    draw_later([0, 0]);
    flush();
  };
`;
