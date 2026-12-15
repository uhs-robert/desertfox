// The box of one editing host for vim mode's direct adapter: the flat text, the selection in flat indexes and the edit commands. Nothing here writes the DOM. Every edit is the page's own editing command, so a framework that owns the DOM (ProseMirror) sees ordinary editing events.

import { build_rich_text } from "./text.ts";
import type { RichText } from "./text.ts";

export type RichBox = {
  readonly value: string;
  readonly selectionStart: number;
  readonly selectionEnd: number;
  readonly selectionDirection: string;
  readonly maxLength: number;
  readonly readOnly: boolean;
  readonly localName: string;
  setSelectionRange: (start: number, end: number, direction?: string) => void;
};

export type RichCommand = "insertText" | "delete" | "undo" | "redo";

export function create_rich_box(host: HTMLElement): RichBox {
  let model: RichText | undefined;
  // A mutation record read here, not in the observer's callback, so a text read right after an edit sees the edit.
  const observer = new MutationObserver(() => (model = undefined));
  observer.observe(host, { subtree: true, childList: true, characterData: true });
  const current = (): RichText => {
    if (observer.takeRecords().length > 0) model = undefined;
    return (model ??= build_rich_text(host));
  };
  // The page can move the selection by itself after an edit, so it is read at each access.
  const ends = () => {
    const selection = getSelection();
    const read = (node: Node | null, offset: number) => (node ? current().index_of_(node, offset) : undefined);
    const anchor = read(selection?.anchorNode ?? null, selection?.anchorOffset ?? 0);
    const focus = read(selection?.focusNode ?? null, selection?.focusOffset ?? 0);
    return { anchor: anchor ?? 0, focus: focus ?? anchor ?? 0 };
  };
  return {
    get value() {
      return current().text;
    },
    get selectionStart() {
      const { anchor, focus } = ends();
      return Math.min(anchor, focus);
    },
    get selectionEnd() {
      const { anchor, focus } = ends();
      return Math.max(anchor, focus);
    },
    get selectionDirection() {
      const { anchor, focus } = ends();
      return focus < anchor ? "backward" : "forward";
    },
    maxLength: -1,
    get readOnly() {
      return host.getAttribute("aria-readonly") === "true";
    },
    localName: "div",
    setSelectionRange: (start, end, direction) => {
      const first = current().edge_at_(start);
      const last = current().edge_at_(end);
      if (!first || !last) return;
      const [from, to] = direction === "backward" ? [last, first] : [first, last];
      getSelection()?.setBaseAndExtent(from.node, from.offset, to.node, to.offset);
    },
  };
}

const KEY_OF = { undo: { key: "z", code: "KeyZ" }, redo: { key: "y", code: "KeyY" } };

// The page's own undo or redo keeps a framework's history right, because the framework hears its key. The browser's undo runs the DOM back and the framework records that as one more edit. So the key goes first, and the browser's undo runs only when no handler took the key. An answer is true when the text changed.
function walk_history(host: HTMLElement, box: RichBox, command: "undo" | "redo"): boolean {
  const before = box.value;
  const key = new KeyboardEvent("keydown", { ...KEY_OF[command], ctrlKey: true, bubbles: true, cancelable: true, composed: true });
  host.dispatchEvent(key);
  if (!key.defaultPrevented) document.execCommand(command);
  return box.value !== before;
}

// One engine edit is one `delete`, or an `insertText` for each line of the text with an `insertParagraph` between them. A "\n" inside `insertText` would make a `<br>` on a bare host and nothing on a framework's.
export function run_command(host: HTMLElement, box: RichBox, command: RichCommand, text = ""): boolean {
  if (command === "undo" || command === "redo") return walk_history(host, box, command);
  if (command === "delete") return document.execCommand("delete");
  let landed = true;
  text.split("\n").forEach((line, at) => {
    if (at > 0) landed = document.execCommand("insertParagraph") && landed;
    if (line !== "") landed = document.execCommand("insertText", false, line) && landed;
  });
  return landed;
}
