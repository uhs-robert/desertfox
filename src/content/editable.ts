import type { FrameSiteValues } from "../shared/prefix_tree.ts";
import { EDITOR_ROOTS } from "./editor_roots.ts";
import { shadow_root_of } from "./shadow.ts";

// Which focused elements take typed text, so insert mode can follow focus.

const NON_TEXT_INPUT_TYPES = new Set([
  "button", "checkbox", "radio", "submit", "reset", "image", "file", "color", "range", "hidden",
]);

export function takes_typing(tag_name: string, input_type: string, is_content_editable: boolean): boolean {
  const tag = tag_name.toUpperCase();
  return is_content_editable || tag === "TEXTAREA" || (tag === "INPUT" && !NON_TEXT_INPUT_TYPES.has(input_type.toLowerCase()));
}

// The frame's per-site rules for what counts as a field, set from the page keymap reply. `editable_remove_unsized` limits `editable_remove` to elements with no width: Sheets keeps its cell editor focused while a cell is only selected, parked off screen with no width, and gives it the cell's width for an edit. No focus event marks either end, so the key listeners re-read the focus.
let rules: FrameSiteValues<"editable_add" | "editable_remove" | "editable_remove_unsized" | "vim_on_escape" | "escape_to_page"> = {};

export const set_editable_rules = (values: typeof rules = {}): void => {
  rules = values;
};

// A selector that does not parse matches nothing, so one bad entry leaves the rest working.
const matches_any = (element: Element, selectors: string[] = []): boolean =>
  selectors.some((selector) => {
    try {
      return element.matches(selector);
    } catch {
      return false;
    }
  });

export function is_editable_element(target: EventTarget | Element | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if ((!rules.editable_remove_unsized || target.offsetWidth < 1) && matches_any(target, rules.editable_remove)) return false;
  return matches_any(target, rules.editable_add) || takes_typing(target.tagName, target instanceof HTMLInputElement ? target.type : "", target.isContentEditable);
}

// Focus inside a shadow root shows on the host only, so the walk goes down to the inner element.
// `start` is a parameter so a test can pass stub elements.
export function deepest_focused_element(start: Element | null = document.activeElement): Element | null {
  let focused = start;
  while (focused && shadow_root_of(focused)?.activeElement) focused = shadow_root_of(focused)!.activeElement;
  return focused;
}

// Whether Escape in a field enters vim mode, from the page keymap reply.
export const vim_on_escape = (): boolean => !!rules.vim_on_escape;

// Whether Escape in a fresh field goes on to vim mode: `escape_to_page` hands the key to the page first.
export const escape_enters_vim = (): boolean => vim_on_escape() && !rules.escape_to_page;

type PageRoot = { CodeMirror?: { getOption: (name: string) => unknown }; env?: { editor?: { getKeyboardHandler: () => { $id?: string } } } };

// Whether the focused field sits in a code editor that runs its own vim. Vim mode stays out of it and Escape goes to the editor, so the editor's vim keeps its keys. CodeMirror 5 and Ace are read through the page's own view of the root. Monaco keeps no mark on its editor, so the status bar that its vim add-on writes (`.vim-notification`) stands for it, for every Monaco editor on the page. The vim add-on of CodeMirror 6 draws its caret in a layer of its own (`.cm-vimCursorLayer`) in each of its modes. The search starts at `.cm-editor`, so it covers the add-on's command prompt and looks through no other part of a page.
export const has_own_vim = (element: Element | null): boolean => {
  const root = element?.closest(EDITOR_ROOTS);
  const page = (root as unknown as { wrappedJSObject?: PageRoot } | null | undefined)?.wrappedJSObject;
  const key_map = page?.CodeMirror?.getOption("keyMap") ?? page?.env?.editor?.getKeyboardHandler().$id;
  return !!(/vim/.test(key_map as string) || (root?.matches(".monaco-editor") && document.querySelector(".vim-notification")) || element?.closest(".cm-editor:has(.cm-vimCursorLayer)"));
};

// The editing hosts of Draft.js and Slate. Vim mode's edits lose or damage text there, so it stays out.
const DRAFT_OR_SLATE_HOST = ".public-DraftEditor-content,[data-slate-editor]";

// Which focused elements vim mode can take: the ones with a caret API, email and number, where the `vim_virtual` bundle keeps the caret, and the host of a contenteditable box, which the `vim_rich` bundle reads. The host is the element that takes the focus and the typing, not a child inside it. Dates stay insert only. A disabled box takes no keys.
// A number field that shows text which is no number (`1e`, `-`) reads an empty value, so the mode does not start there. A session keeps it (`in_session`), because typing a number in its insert passes through such text (`-3.5` through `-`).
// An email or number field (no caret API) in a closed shadow root or with right-to-left text stays insert only: the bundle hears none of the closed root's events, and its drawing measures left to right.
export const takes_vim_mode = (element: Element | null, in_session?: boolean): boolean =>
  (((element as HTMLElement | null)?.isContentEditable && !element!.parentElement?.isContentEditable && !element!.matches(DRAFT_OR_SLATE_HOST)) ||
    ((element instanceof HTMLTextAreaElement || (element instanceof HTMLInputElement && /^(?:text|search|url|tel|password|email|number)$/.test(element.type))) && !element.disabled && (in_session || !element.validity.badInput))) &&
  !(has_own_vim(element) || ((element as HTMLInputElement).selectionStart === null && ((element!.getRootNode() as ShadowRoot).mode === "closed" || getComputedStyle(element!).direction === "rtl")));
