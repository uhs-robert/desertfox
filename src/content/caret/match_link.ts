// The link a page search stands on. It takes the focus, so Enter and Ctrl+Enter on it are Firefox's own.

import type { PageHostApi } from "../bundle_host.ts";

const LINK = "a[href]";

type Climbed = HTMLAnchorElement & { host?: Element };
// The climb follows what the page shows: text in a slot sits inside the link around that slot, and a shadow root continues at its host.
export function link_around(node: Node | null | undefined): HTMLAnchorElement | undefined {
  for (let up = node as Climbed | null | undefined; up; up = (up.assignedSlot ?? up.parentNode ?? up.host) as Climbed | undefined) if (up.matches?.(LINK)) return up;
  return undefined;
}

export function create_match_link(host: Pick<PageHostApi, "get_mode" | "focused_">, open_in_background: (url: string) => void) {
  let match_link: HTMLAnchorElement | undefined;

  // Not a keymap row: a row takes its key wherever the focus is, and Shift+Enter on any other link belongs to Firefox.
  // On the window, as content.js listens there first, so a key the user bound never comes here and the page's own handlers hear a taken key as little as any DesertFox key.
  const on_keydown = (event: KeyboardEvent) => {
    if (event.key !== "Enter" || !event.isTrusted || event.ctrlKey || event.altKey || event.metaKey || !match_link || host.get_mode() !== "normal" || host.focused_() !== match_link) return;
    // The repeats of a held Enter that ended the search land on the link too, and would open it.
    if (!event.repeat && !event.shiftKey) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.repeat) return;
    // An SVG link's `href` is an object, so the attribute is read for both kinds.
    const url = URL.parse(match_link.getAttribute("href")!, match_link.baseURI)?.href;
    if (!url || /^javascript:/.test(url)) match_link.click?.();
    else open_in_background(url);
  };

  // The search stands on a match that starts at `node`. Outside a link no link keeps the focus, so Enter cannot open one the user has moved past.
  return (node: Node | undefined): void => {
    const link = link_around(node);
    // Focus in a frame would send the keys to that frame, and its `n` searches the frame alone.
    match_link = link?.ownerDocument === document ? link : undefined;
    // The search has already placed the page.
    match_link?.focus({ preventScroll: true, focusVisible: true } as FocusOptions);
    window.addEventListener("keydown", on_keydown, true);
    const focused = host.focused_() as HTMLElement | null;
    if (focused !== match_link && link_around(focused)) focused!.blur();
  };
}
