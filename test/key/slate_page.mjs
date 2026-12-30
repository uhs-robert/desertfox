// The Slate stand-in of the /editor page: the editor object of `make_fake_slate` behind React's link on the host, drawn a task after the edit, as React draws it. Typing goes to the editor and is cancelled, so no `input` event follows. Words in the id change it:
//   slate:    three paragraphs.
//   rich:     a heading, a list, bold, a mention, a link and an image.
//   wrap:     one long paragraph and a short one in a narrow box.
//   chat:     Enter sends the message and Shift+Enter breaks the line. The editor's own break sends too, and the history has another shape, as Discord's does. ArrowDown, ArrowUp and Tab belong to an open menu.
//   refuse:   the page takes no text that a script puts in.
//   nolink:   no React link on the host.
//   old:      the editor has no `insertSoftBreak`, as before Slate 0.77.
//   table:    the box has a table in it.
//   field:    the image has a text box of its own.
import { make_fake_slate, paragraphs, RICH_CONTENT, shown } from "../support/fake_slate.ts";

function run_page(make_fake_slate, shown, start, words) {
  const host = document.getElementById("input");
  const data = document.body.dataset;
  data.sent = "0";
  const editor = make_fake_slate(start, {
    snapshots_: words.includes("chat"),
    // A plain object of the content script throws here by itself, as it does for every page.
    check_: (value) => value.path ?? value.anchor ?? value.type,
    changed_: () => {
      data.doc = shown(editor.children);
      setTimeout(draw, 15);
    },
  });
  const send = () => (data.sent = String(Number(data.sent) + 1));
  if (words.includes("chat")) editor.insertBreak = send;
  if (words.includes("refuse")) editor.insertText = () => {};
  if (words.includes("old")) delete editor.insertSoftBreak;
  const paths = new WeakMap();
  const make = (tag, attributes, ...children) => {
    const element = document.createElement(tag);
    for (const name in attributes) element.setAttribute(name, attributes[name]);
    element.append(...children);
    return element;
  };
  const draw_text = (node, path) => {
    const inner = node.text ? make("span", { "data-slate-string": "true" }, node.text) : make("span", { "data-slate-zero-width": "n", "data-slate-length": "0" }, "\ufeff", document.createElement("br"));
    const element = make("span", { "data-slate-node": "text" }, make("span", { "data-slate-leaf": "true", style: node.bold ? "font-weight:bold" : "" }, inner));
    paths.set(element, path);
    return element;
  };
  const draw_node = (node, path) => {
    if (node.text !== undefined) return draw_text(node, path);
    const children = node.children.map((child, nth) => draw_node(child, [...path, nth]));
    if (!editor.isVoid(node)) return make({ link: "a", quote: "blockquote" }[node.type] ?? node.type, { "data-slate-node": "element" }, ...children);
    const chip = editor.isInline(node);
    const face = words.includes("field") && !chip ? make("input", { id: "caption", value: "caption" }) : chip ? "@Bob" : "IMAGE";
    return make(chip ? "span" : "div", { "data-slate-node": "element", "data-slate-void": "true", contenteditable: chip ? "false" : "true" }, ...children, make("span", { contenteditable: "false" }, face));
  };
  let drawing = false;
  const point_in = ({ path, offset }) => {
    const element = [...host.querySelectorAll("[data-slate-node=text]")].find((one) => String(paths.get(one)) === String(path));
    const node = element.querySelector("[data-slate-string],[data-slate-zero-width]").firstChild;
    return [node, Math.min(offset, node.length)];
  };
  const draw = () => {
    drawing = true;
    const had_focus = document.activeElement === host;
    if (host.shown !== editor.children) host.replaceChildren(...editor.children.map((node, nth) => draw_node(node, [nth])));
    host.shown = editor.children;
    if (words.includes("table")) host.append(make("table", {}, make("tr", {}, make("td", {}, "cell"))));
    if (had_focus && editor.selection) getSelection().setBaseAndExtent(...point_in(editor.selection.anchor), ...point_in(editor.selection.focus));
    data.caret = JSON.stringify(editor.selection?.focus);
    setTimeout(() => (drawing = false));
  };
  // The caret keys and a click move the page's selection, and the editor follows.
  document.addEventListener("selectionchange", () => {
    if (drawing || host.shown !== editor.children || document.activeElement !== host) return;
    const { anchorNode, anchorOffset, focusNode, focusOffset } = getSelection();
    const read = (node, offset) => {
      const element = node?.parentElement?.closest("[data-slate-node=text]");
      return element && { path: paths.get(element), offset: node.data === "\ufeff" ? 0 : offset };
    };
    const [anchor, focus] = [read(anchorNode, anchorOffset), read(focusNode, focusOffset)];
    if (anchor && focus) editor.selection = { anchor, focus };
  });
  host.addEventListener("beforeinput", (event) => {
    if (event.target !== host) return;
    event.preventDefault();
    if (event.inputType === "insertText") editor.insertText(event.data);
    else if (event.inputType === "deleteContentBackward") editor.deleteBackward("character");
    else if (event.inputType === "insertLineBreak") editor.insertSoftBreak();
    else if (event.inputType === "insertParagraph") editor.insertBreak();
  });
  host.addEventListener("keydown", (event) => {
    if (!words.includes("chat")) return;
    if (/^(ArrowDown|ArrowUp|Tab)$/.test(event.key)) (event.preventDefault(), (data.menu = (data.menu ?? "") + event.key + " "));
    if (event.key === "Enter" && !event.shiftKey) (event.preventDefault(), send());
  });
  if (!words.includes("nolink")) host.__reactFiber$k3x = { memoizedProps: { id: "input" }, return: { memoizedProps: null, return: { memoizedProps: { editor }, return: null } } };
  data.doc = shown(editor.children);
  draw();
  host.focus();
  const first = host.querySelector("[data-slate-string],[data-slate-zero-width]").firstChild;
  getSelection().collapse(first, 0);
}

const LONG = "alpha beta gamma delta epsilon";

export function slate_page(words) {
  const start = words.includes("rich") || words.includes("field") ? RICH_CONTENT : words.includes("wrap") ? paragraphs(LONG, "zeta eta") : paragraphs("one two", "three four", "five");
  const style = words.includes("wrap") ? "font:16px monospace;width:12ch;padding:0;white-space:pre-wrap;overflow-wrap:break-word" : "white-space:pre-wrap;width:400px";
  const script = `(${run_page})(${make_fake_slate}, ${shown}, ${JSON.stringify(start)}, ${JSON.stringify(words)})`;
  return { body: `<style>#input p,#input h1,#input div{margin:0}</style><div id="input" data-slate-editor="true" contenteditable="true" style="${style}"></div><script>${script}</script>` };
}
