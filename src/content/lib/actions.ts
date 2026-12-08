// What a picked hint does to its element.

import { enter_for_click, hover, leave_toward } from "./hover.ts";
import { clip_to, points_to_probe } from "./visible.ts";
import type { Rect } from "./visible.ts";
import { selector_of } from "./selector_of.ts";
import { page_box } from "./page_box.ts";
import type { PageBox } from "./page_box.ts";
import type { ContextMenuAnswer, FrameCue, MediaPin } from "../../shared/messages/content.ts";
import { parent_across_shadow } from "../player_box.ts";
import { enter_fullscreen, leave_fullscreen } from "../fullscreen.ts";
import { best_effort } from "../../shared/swallow.ts";
import { center_of, dispatch_mouse_event } from "../pointer_events.ts";
import type { Hoverable, Point } from "../pointer_events.ts";

declare const browser: MessagingBrowser;

export type HintAction = "here" | "tab" | "background" | "window" | "caret" | "visual" | "copy" | "copy_text" | "copy_image" | "copy_selector" | "copy_html" | "inspect" | "download" | "delete" | "focus" | "hover" | "double_click" | "context_menu" | "play_pause" | "mute" | "fullscreen" | "enter_media" | "enter_item" | "prompt" | "screenshot" | "screenshot_file" | "grab" | "grab_move" | "grab_swipe";

export type Place = "here" | "tab" | "background" | "window";

export const OPEN_PLACES: readonly HintAction[] = ["tab", "background", "window"];

// The actions that hand the pick to a mode bundle: the caret bundle for caret and visual, the grab bundle for the grabs.
export type ModeAction = "caret" | "visual" | "grab" | "grab_move" | "grab_swipe";

export const starts_mode = (action: HintAction): action is ModeAction => /^(?:caret|visual|grab)/.test(action);

// What the background does with a picture or a box of the page. A screenshot goes to the clipboard, and a screenshot file to the downloads folder.
export type ImageRequest = { action: "copy_image" | "download"; address: string } | { action: "screenshot" | "screenshot_file"; rect: PageBox };

export type ActionDeps = {
  // A promise settles when the action is finished, so the sequence that started the hints goes on after it.
  open_link_: (url: string, place: Place) => void | Promise<unknown>;
  // The toast says `Copied <what>` where `what` is given, and quotes the text otherwise.
  copy: (text: string, what?: string) => void | Promise<unknown>;
  // Drops the tracking parameters of an address a copy puts on the clipboard.
  strip_: (address: string) => string;
  // The background fetches the address. The content script never does, because the page's rules would block a picture from another site.
  image_action: (request: ImageRequest) => Promise<unknown>;
  start_mode_: (target: Element, mode: ModeAction) => void | Promise<unknown>;
  // Sends the element to the Inspector through the devtools page. A failed outcome carries the toast text.
  inspect_: (target: Element) => Promise<unknown>;
  // Asks the browser module, through the background, to open Firefox's own menu at a point of this frame's viewport. Absent in tests of the other actions, and then the page's own event is all that is sent.
  context_menu_?: (at: Point) => Promise<ContextMenuAnswer | undefined>;
  // The boxes of the scroll ancestors that clip an element, so a menu point lands on the part that shows. Absent in tests.
  clips_of_?: (target: Element) => Rect[];
  // Draws the shared focus mark on an element that took the focus. Absent in tests of the other actions.
  mark_?: MarkFocus;
};

type Target = Pick<HTMLElement, "click" | "focus" | "remove"> & { dispatchEvent?: (event: Event) => boolean; getBoundingClientRect?: () => { left: number; top: number; width: number; height: number }; getClientRects?: () => ArrayLike<Rect> } & { tabIndex?: number; setAttribute?: (name: string, value: string) => void; style?: CSSStyleDeclaration } & { textContent?: string | null; href?: unknown; localName: string; type?: unknown; isContentEditable?: boolean } & { currentSrc?: string; src?: string; getAttribute?: (name: string) => string | null; ownerDocument?: Document; baseURI?: string };

const NON_TEXT_INPUTS = new Set(["button", "submit", "reset", "checkbox", "radio", "image", "file", "color", "range"]);

// A field takes the focus. Anything else is clicked.
export function takes_typing(target: Target): boolean {
  if (target.localName === "textarea" || target.localName === "select" || target.isContentEditable === true) return true;
  return target.localName === "input" && !NON_TEXT_INPUTS.has(String(target.type));
}

const MAX_INLINE_ADDRESS = 8 * 1024;

// Firefox refuses a `data:` URL in `tabs.create` ("Illegal URL"), so an inline address copies but does not open.
export const is_inline = (address: string): boolean => /^data:/i.test(address);

// The first url("...") of a computed `background-image`. Firefox computes it absolute and quoted, so a `)` inside the quotes stays.
const background_url = (target: Target): string | undefined =>
  target.ownerDocument?.defaultView?.getComputedStyle(target as unknown as Element).backgroundImage.match(/url\("(.*?)"\)/)?.[1];

// A lazy loader's attribute is often relative, and the open path would read it as typed text.
const lazy_source = (target: Target): string | undefined => {
  const raw = target.getAttribute?.("data-src");
  return raw && URL.canParse(raw, target.baseURI) ? new URL(raw, target.baseURI).href : undefined;
};

// A lazy image holds a tiny inline placeholder in `src` until a script swaps in the real one, so a web address wins over an inline one.
function image_source(target: Target): string | undefined {
  const sources = [target.currentSrc, target.src, lazy_source(target)].filter((source) => source);
  return sources.find((source) => !is_inline(source!)) ?? sources[0];
}

export const is_image_element = (target: Target): boolean => target.localName === "img" || (target.localName === "input" && target.type === "image");

export const is_frame_element = (target: { localName: string }): boolean => target.localName === "iframe" || target.localName === "frame";

const is_web_address = (address: string | undefined): address is string => address !== undefined && address !== "" && !/^about:/i.test(address);

// A frame from another site throws on `contentDocument`, and a same-site frame that still loads shows `about:blank`. Its `src` stands in for both, which can differ from the page after a redirect. A frame with no address of its own (`about:blank`, `srcdoc`) has none to give.
function frame_address(target: Target): string | undefined {
  if (target.getAttribute?.("srcdoc") != null) return undefined;
  let shown: string | undefined;
  try {
    shown = (target as unknown as HTMLIFrameElement).contentDocument?.URL;
  } catch {
    // Another site: `src` stands in.
  }
  if (is_web_address(shown)) return shown;
  return is_web_address(target.src) ? target.src : undefined;
}

const own_source = (target: Target, with_background: boolean): string | undefined => {
  if (is_frame_element(target)) return frame_address(target);
  if (target.localName === "img") return image_source(target);
  if (target.localName === "input" && target.type === "image") return target.src;
  if (is_media(target)) return target.currentSrc || target.src;
  return with_background ? background_url(target) : undefined;
};

// Where the element itself points: a link's href, an image's picture, a media element's source. Never an ancestor's. A script or `blob:` address is no use outside the page, and an inline `data:` one over 8 KB is too long to copy. `with_background_` is for the images filter: the element then stands for its picture, so a background image wins over the href of a link.
export function element_address(target: Target, with_background = false): string | undefined {
  if (!with_background && typeof target.href === "string" && target.href !== "") return /^javascript:/i.test(target.href) ? undefined : target.href;
  const source = own_source(target, with_background);
  if (!source || /^(javascript|blob):/i.test(source)) return undefined;
  return is_inline(source) && source.length > MAX_INLINE_ADDRESS ? undefined : source;
}

// Whether an element can take the action by its address: an open needs one that can open, and the images filter needs any.
export function has_usable_address(target: Target, with_background: boolean, opens_elsewhere: boolean): boolean {
  const address = element_address(target, with_background);
  return address !== undefined && !(opens_elsewhere && is_inline(address));
}

export const is_media = (target: { localName: string }): boolean => target.localName === "video" || target.localName === "audio";

// The pointer and mouse events of one press and release. A browser skips the mouse events after a cancelled pointerdown and the focus after a cancelled mousedown, and a widget such as Chosen relies on that to keep its own focus.
function press_and_release(target: Target, detail: number): void {
  const pointer_pressed = dispatch_mouse_event(target, "pointerdown", null, undefined, detail);
  if (pointer_pressed && dispatch_mouse_event(target, "mousedown", null, undefined, detail)) target.focus();
  dispatch_mouse_event(target, "pointerup", null, undefined, detail);
  if (pointer_pressed) dispatch_mouse_event(target, "mouseup", null, undefined, detail);
}

// The events a real click gives, so a widget that opens on mousedown or pointerdown opens. The click comes last, from click(), so a link or button acts once. An SVG element has no click(), so it gets a click event.
function click_like_a_mouse(target: Target, pointer_from: Hoverable | undefined): void {
  enter_for_click(target, pointer_from);
  press_and_release(target, 1);
  if (typeof target.click === "function") target.click();
  else dispatch_mouse_event(target, "click", null, undefined, 1);
}

// A hint pick's click, with the pointer coming from the element hovered last. `page.click` uses it as well.
export const click_like_a_hint = (target: Target): void => click_like_a_mouse(target, leave_toward(target));

// What `]]` does with the control it found, like a hint pick of the same place: a link opens elsewhere by its address, anything else gets a click.
export function follow_like_a_hint(place: Place, target: Target, open_link_: ActionDeps["open_link_"]): void | Promise<unknown> {
  const address = place === "here" ? undefined : element_address(target);
  if (address !== undefined) return open_link_(address, place);
  click_like_a_mouse(target, leave_toward(target));
}

// A link is no target: its first click would navigate away before the second press. The climb covers the children of a link, across shadow roots, because their click bubbles to it.
export function is_inside_link(element: Element): boolean {
  for (let up: Element | null = element; up; up = parent_across_shadow(up)) if (up.matches("a[href]")) return true;
  return false;
}

// The word segment that holds the offset, or the one that ends there: the caret lands after the last letter when the point is on its right half. A point between two non-words holds none.
export function word_range_at(text: string, offset: number): [number, number] | undefined {
  let before: [number, number] | undefined;
  for (const part of new Intl.Segmenter(undefined, { granularity: "word" }).segment(text)) {
    const span: [number, number] = [part.index, part.index + part.segment.length];
    if (offset >= span[0] && offset < span[1]) return part.isWordLike ? span : before?.[1] === offset ? before : undefined;
    before = part.isWordLike ? span : undefined;
  }
  return before?.[1] === offset ? before : undefined;
}

// The word under the point, for a text node only. Firefox selects nothing for a synthetic double-click. A field, or an editable child under the point, keeps its own selection rules and is left alone, and a point on a box with no text changes nothing. The range is set directly, because the move and extend by word depend on the platform at a word start.
function select_word_at(target: Target, at: { x: number; y: number }): void {
  const doc = target.ownerDocument;
  const root = (target as unknown as Node).getRootNode?.() as ShadowRoot | undefined;
  const shadow_roots = root?.host ? [root] : [];
  const position = doc?.caretPositionFromPoint?.(at.x, at.y, { shadowRoots: shadow_roots });
  const text = position?.offsetNode as Text | undefined;
  if (!position || text?.nodeType !== Node.TEXT_NODE || takes_typing(target) || text.parentElement?.isContentEditable || !(target as unknown as Node).contains(text)) return;
  const word = word_range_at(text.data, position.offset);
  if (!word) return;
  const range = doc!.createRange();
  range.setStart(text, word[0]);
  range.setEnd(text, word[1]);
  const selection = doc!.defaultView?.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

// Two presses with click counts 1 and 2, a click after each, then dblclick, as a mouse sends them. The clicks are events and not click(), because click() carries no count. A link would act on the first, so links are not offered as targets.
function double_click_like_a_mouse(target: Target, pointer_from: Hoverable | undefined): void {
  enter_for_click(target, pointer_from);
  for (const detail of [1, 2]) {
    press_and_release(target, detail);
    dispatch_mouse_event(target, "click", null, undefined, detail);
  }
  dispatch_mouse_event(target, "dblclick", null, undefined, 2);
  select_word_at(target, center_of(target));
}

type ScreenWindow = Window & { mozInnerScreenX: number; mozInnerScreenY: number };

// A point on the part of the element that shows, in the viewport of its own window: the middle of its first line box that survives the clipping of the scroll boxes around it and the viewport. A point read earlier can lie on a neighbouring link once the page moves, so it is read at pick time. The bounding box is the fallback for a target with no line box.
function visible_center(target: Target, deps: ActionDeps): Point {
  const win = target.ownerDocument?.defaultView;
  const clips = deps.clips_of_?.(target as unknown as Element) ?? [];
  const lines = Array.from(target.getClientRects?.() ?? []).map(({ left, top, right, bottom }) => clip_to({ left, top, right, bottom }, clips));
  return points_to_probe(lines, { width: win?.innerWidth ?? Infinity, height: win?.innerHeight ?? Infinity })[0] ?? center_of(target);
}

// The module takes a point in the viewport of the frame that runs this code. An element of a same-site frame has its own viewport, so the frame's place on the screen is added.
function menu_point(target: Target, at: Point): Point {
  const win = target.ownerDocument?.defaultView as unknown as ScreenWindow | null | undefined;
  if (!win) return at;
  const mine = window as unknown as ScreenWindow;
  if (win === mine) return at;
  return { x: at.x + win.mozInnerScreenX - mine.mozInnerScreenX, y: at.y + win.mozInnerScreenY - mine.mozInnerScreenY };
}

// A right click as a mouse sends it. A page that draws its own menu opens it on the contextmenu event. Firefox's menu cannot open this way.
function right_click_like_a_mouse(target: Target, pointer_from: Hoverable | undefined, at: Point): void {
  enter_for_click(target, pointer_from);
  for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "contextmenu"] as const) dispatch_mouse_event(target, type, null, at, 0, 2);
}

// The module's menu comes first. A refusal opened none, so the page's own event follows, except where the module may have opened it already.
function open_context_menu(target: Target, pointer_from: Hoverable | undefined, deps: ActionDeps): void | Promise<unknown> {
  const at = visible_center(target, deps);
  if (!deps.context_menu_) return right_click_like_a_mouse(target, pointer_from, at);
  return deps.context_menu_(menu_point(target, at)).then((answer) => {
    if (answer?.ok === true) return;
    if (answer && !answer.fall_back) return { ok: false, message: answer.message };
    right_click_like_a_mouse(target, pointer_from, at);
  });
}

export type MarkFocus = (target: Element) => void;

// What a person sees of focus: the page restyles these on `:focus` when it draws its own ring. The border is read by its longhands, because the computed `border` shorthand is empty when the sides differ.
const FOCUS_LOOK = ["outline", "box-shadow", "border-color", "border-width", "border-style", "background-color", "color"];

// Computed style is live, so the look is copied to a string before the focus moves.
const look_of = (target: Element): string => {
  const style = target.ownerDocument.defaultView!.getComputedStyle(target);
  return FOCUS_LOOK.map((name) => style.getPropertyValue(name)).join("|");
};

// The page's own style may already show the focus (a native ring, or a color or border change), so the mark comes only when focus changed nothing visible. An element in a frame has coordinates the mark cannot place.
export function focus_and_mark(target: HTMLElement, options: FocusOptions, mark_?: MarkFocus): void {
  const markable = mark_ && target.ownerDocument === document;
  const before = markable ? look_of(target) : "";
  target.focus(options);
  // A page that transitions its focus style still reads the old look right after the focus, but it shows the style soon, so a running animation counts as a visible change.
  if (markable && look_of(target) === before && !target.getAnimations?.().length) mark_(target);
}

// A box that is not focusable (tabIndex below 0) cannot take focus. tabindex=-1 lets a script focus it and leaves the tab order alone. A link, a button or a page tabindex stays as it is.
// The one place the extension tells the background that it is about to focus a frame, so the frame's first focus is not parked. It goes before the focus. A frame that sends it marks itself. The top frame cannot name a frame of another site, so its mark covers the next first focus of any frame.
export const enter_frame = (toast: boolean): void => void best_effort(browser.runtime.sendMessage({ type: "frame_cue", toast } satisfies FrameCue));

function focus_target(target: Target, toast = false, mark_?: MarkFocus): void {
  if (is_frame_element(target)) enter_frame(toast);
  if (!takes_typing(target) && (target.tabIndex ?? 0) < 0) target.setAttribute?.("tabindex", "-1");
  // A field shows its own caret.
  focus_and_mark(target as unknown as HTMLElement, {}, takes_typing(target) ? undefined : mark_);
  // Gecko leaves the focus outside a frame of another site on the element's focus(). Its window's focus() is one of the few calls another site allows, and it enters the frame.
  if (is_frame_element(target)) (target as unknown as HTMLIFrameElement).contentWindow?.focus();
}

// play() and requestFullscreen() need the user activation of the pick keydown. A refusal becomes a failed outcome, because a rejected promise from an action reads as a page that went away and cancels silently.
export type Refusal = { ok: false; message: string };

export const NO_WEB_ADDRESS: Refusal = { ok: false, message: "This element has no web address" };

const refusal_as_outcome = (pending: Promise<unknown>): Promise<unknown> =>
  pending.then(() => undefined, (error: unknown) => ({ ok: false, message: String((error as Error)?.message ?? error) }));

function act_on_media(action: "play_pause" | "mute" | "fullscreen", target: Target): void | Refusal | Promise<unknown> {
  // The schema cannot tie these actions to the media filter, so `--links` or `--all` can pick any element.
  if (!is_media(target)) return { ok: false, message: "Not a media element" };
  const media = target as unknown as HTMLMediaElement;
  if (action === "mute") {
    media.muted = !media.muted;
    return;
  }
  if (action === "play_pause") return media.paused ? refusal_as_outcome(media.play()) : media.pause();
  const doc = media.ownerDocument;
  return refusal_as_outcome(doc.fullscreenElement ? leave_fullscreen() : enter_fullscreen(media));
}

// The pin is a weak reference, so a video the page drops is not held. `media.js` of this frame reads it, and the background learns which frame holds it. The mode is the caller's to start.
export type PinWindow = { desertfox_pin?: WeakRef<Element> };

function pin_media(target: Target): void | Refusal {
  // The media mode is for video, and the `media` hint filter offers audio too.
  if (target.localName !== "video") return { ok: false, message: "Not a video" };
  // The pin lives in the frame of the video, and only that frame's own `;M` can set it.
  if (target.ownerDocument !== document) return { ok: false, message: "Start media mode in that frame first" };
  (window as unknown as PinWindow).desertfox_pin = new WeakRef(target as unknown as Element);
  void best_effort(browser.runtime.sendMessage({ type: "media_pin" } satisfies MediaPin));
}

export function perform(action: HintAction, target: Target, deps: ActionDeps, with_background = false): void | Refusal | Promise<unknown> {
  const pointer_from = action === "hover" ? undefined : leave_toward(target);
  if (action === "delete") return target.remove();
  if (action === "focus") {
    // Only `;ff` says where the keys went: a click or a `here` pick on a frame is a gesture the user can see.
    focus_target(target, true, deps.mark_);
    return;
  }
  if (action === "hover") return hover(target);
  if (action === "double_click") return double_click_like_a_mouse(target, pointer_from);
  if (action === "context_menu") return open_context_menu(target, pointer_from, deps);
  if (action === "play_pause" || action === "mute" || action === "fullscreen") return act_on_media(action, target);
  if (action === "enter_media") return pin_media(target);
  if (starts_mode(action)) return deps.start_mode_(target as unknown as Element, action);
  if (action === "screenshot" || action === "screenshot_file") {
    const rect = page_box(target as unknown as Element);
    return rect ? deps.image_action({ action, rect }) : { ok: false, message: "Not in a frame of another site" };
  }
  const address = element_address(target, with_background);
  // A copy of the address falls back to the text for an element that has none, except a picture, whose text is empty.
  if (action === "copy") return address === undefined && (is_image_element(target) || is_media(target) || is_frame_element(target)) ? NO_WEB_ADDRESS : deps.copy(address === undefined ? (target.textContent ?? "").trim() : deps.strip_(address));
  if (action === "copy_image" || action === "download") return address === undefined ? NO_WEB_ADDRESS : deps.image_action({ action, address });
  if (action === "copy_text") return is_frame_element(target) ? { ok: false, message: "A frame has no text" } : deps.copy((target.textContent ?? "").trim());
  if (action === "copy_selector") {
    const element = target as unknown as Element;
    return deps.copy(selector_of(element, (selector) => (element.getRootNode() as ParentNode).querySelectorAll(selector).length), "selector");
  }
  if (action === "inspect") return deps.inspect_(target as unknown as Element);
  if (action === "copy_html") return deps.copy((target as unknown as Element).outerHTML, "HTML");
  if (action === "tab" || action === "background" || action === "window") {
    // A click on a frame does nothing, so it must not stand in for an open.
    if (address === undefined) return is_frame_element(target) ? NO_WEB_ADDRESS : click_like_a_mouse(target, pointer_from);
    return deps.open_link_(address, action);
  }
  if (takes_typing(target)) return target.focus();
  if (is_frame_element(target)) return focus_target(target);
  click_like_a_mouse(target, pointer_from);
}
