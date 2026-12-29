// The link a page search stands on. It takes the focus, so in normal mode Enter and Ctrl+Enter on it are Firefox's own.

import { RuntimeRefusal } from "../../shared/command.ts";
import type { Mode } from "../../shared/command.ts";
import type { PageHostApi } from "../bundle_host.ts";

const LINK = "a[href]";

type Climbed = HTMLAnchorElement & { host?: Element };
// The climb follows what the page shows: text in a slot sits inside the link around that slot, and a shadow root continues at its host.
export function link_around(node: Node | null | undefined): HTMLAnchorElement | undefined {
  for (let up = node as Climbed | null | undefined; up; up = (up.assignedSlot ?? up.parentNode ?? up.host) as Climbed | undefined) if (up.matches?.(LINK)) return up;
  return undefined;
}

// The modes whose Enter opens the link: Firefox's own Enter in normal mode, and `page.item_action` in item mode, through `match_link_`.
export const opens_links = (mode: Mode): boolean => mode === "normal" || mode === "item";

// The search has already placed the page.
const focus_in_place = (target: HTMLElement | null | undefined) => target?.focus({ preventScroll: true, focusVisible: true } as FocusOptions);

export function create_match_link(host: Pick<PageHostApi, "get_mode" | "focused_" | "pressed_keys_" | "match_link_">, open_in_background: (url: string) => void) {
  let landed: HTMLAnchorElement | undefined;
  // What had the focus before the first of the links in a row that `n` went through, which in item mode is the current item's link.
  let focused_before: HTMLElement | null;
  let watching = new AbortController();
  // A call with no node came last: a search line opened, so its Enter makes the next landing.
  let lands_by_enter = false;

  const forget = () => {
    watching.abort();
    host.match_link_ = landed = undefined;
  };

  function watch(link: HTMLAnchorElement): void {
    const { signal } = (watching = new AbortController());
    // Only after the line: an Enter typed right behind `n` can be read once `n` has landed, and it must open the link.
    const keys_at_landing = lands_by_enter && host.pressed_keys_();
    // A removed link loses the focus with no blur, so each reader asks again.
    const has_focus = () => host.focused_() === link;
    landed = link;
    host.match_link_ = () => {
      // Only repeats came since, which the count leaves out: the Enter that ended the search is still held. A refusal with no message shows nothing.
      if (host.pressed_keys_() === keys_at_landing) throw new RuntimeRefusal("");
      return has_focus() ? link : undefined;
    };
    // Another window or tab blurs the link too, and there it stays the focused element of its page.
    link.addEventListener("blur", () => has_focus() || forget(), { signal });
    // Not a keymap row: a row takes its key wherever the focus is, and Shift+Enter on any other link belongs to Firefox.
    // content.js listens on the window first, so a key the user bound never comes here. A capture listener the page put on the window before this one hears the key too.
    window.addEventListener(
      "keydown",
      (event) => {
        // The repeats of a held Enter that ended the search land on the link too, and would open it.
        if (event.key !== "Enter" || !event.isTrusted || event.ctrlKey || event.altKey || event.metaKey || !(event.repeat || event.shiftKey) || !host.match_link_ || !has_focus() || !opens_links(host.get_mode())) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        if (event.repeat) return;
        // An SVG link's `href` is an object, so the attribute is read for both kinds.
        const url = URL.parse(link.getAttribute("href")!, link.baseURI)?.href;
        if (!url || /^javascript:/.test(url)) link.click?.();
        else open_in_background(url);
      },
      { capture: true, signal },
    );
  }

  // The search stands on a match that starts at `node`, or on none without it. A match outside any link takes the focus off every link, so Enter cannot open one the user has moved past. No match takes it off the link the search still holds only, and so does item mode: there the focus holds the box, and Enter is the item's anyway.
  return (node?: Node): void => {
    const around = link_around(node);
    // Focus in a frame would send the keys to that frame, and its `n` searches the frame alone.
    const link = around?.ownerDocument === document ? around : undefined;
    const in_items = host.get_mode() === "item";
    const held = host.match_link_ && landed;
    if (!held) focused_before = host.focused_() as HTMLElement | null;
    forget();
    focus_in_place(link);
    const focused = host.focused_() as HTMLElement | null;
    if (link && focused === link) watch(link);
    else if (node && !in_items ? link_around(focused) : held && focused === held) {
      focused!.blur();
      // Enter is the current item's again, so its ring has to show.
      if (in_items) focus_in_place(focused_before);
    }
    lands_by_enter = !node;
  };
}
