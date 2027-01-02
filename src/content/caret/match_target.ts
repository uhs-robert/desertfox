// What a page search can click at its match: a link, a button or anything else that `f` labels. It takes the focus, and the next Enter clicks it.

import { RuntimeRefusal } from "../../shared/command.ts";
import type { Mode } from "../../shared/command.ts";
import type { PageHostApi } from "../bundle_host.ts";

const LINK = "a[href]";
// Firefox clicks these on Enter by itself.
const HAS_OWN_ENTER = `${LINK}, button, summary`;
const FOCUS_IN_PLACE = { preventScroll: true, focusVisible: true } as FocusOptions;

type Climbed = HTMLElement & { host?: Element };
// The climb follows what the page shows: text in a slot sits inside the link around that slot, and a shadow root continues at its host.
export function link_around(node: Node | null | undefined): HTMLElement | undefined {
  for (let up = node as Climbed | null | undefined; up; up = (up.assignedSlot ?? up.parentNode ?? up.host) as Climbed | undefined) if (up.matches?.(LINK)) return up;
  return undefined;
}

// The modes whose Enter clicks the target: Firefox's own Enter or the listener below in normal mode, and `page.item_action` in item mode, through `match_target_`.
export const takes_enter = (mode: Mode): boolean => mode === "normal" || mode === "item";

export function create_match_target(host: Pick<PageHostApi, "get_mode" | "focused_" | "pressed_keys_" | "match_target_" | "run_command_">, open_in_background: (url: string) => void) {
  let landed: HTMLElement | undefined;
  // What had the focus before the first of the targets in a row that `n` went through, which in item mode is the current item's link.
  let focused_before: HTMLElement | null;
  let watching = new AbortController();
  const has_focus = (target: Element) => host.focused_() === target;

  const forget = () => {
    watching.abort();
    host.match_target_ = landed = undefined;
  };

  // Enter is the current item's again in item mode, so its ring has to show.
  const leave = () => {
    (host.focused_() as HTMLElement | null)?.blur();
    if (host.get_mode() === "item") focused_before?.focus(FOCUS_IN_PLACE);
  };

  // `click` is for a target that Firefox does not click on Enter.
  function watch(target: HTMLElement, answer: PageHostApi["match_target_"], click?: () => void): void {
    forget();
    const { signal } = (watching = new AbortController());
    landed = target;
    host.match_target_ = answer;
    // Another window or tab blurs the target too, and there it stays the focused element of its page.
    target.addEventListener("blur", () => has_focus(target) || forget(), { signal });
    // Not a keymap row: a row takes its key wherever the focus is, and Shift+Enter on any other link belongs to Firefox.
    // content.js listens on the window first, so a key the user bound never comes here. A capture listener the page put on the window before this one hears the key too.
    window.addEventListener(
      "keydown",
      (event) => {
        // The repeats of a held Enter that ended the search land on the target too, and would click it.
        if (event.key !== "Enter" || !event.isTrusted || event.ctrlKey || event.altKey || event.metaKey || !(event.repeat || (event.shiftKey ? target.matches(LINK) : click)) || !host.match_target_ || !has_focus(target) || !takes_enter(host.get_mode())) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        if (event.repeat) return;
        if (click) return click();
        // An SVG link's `href` is an object, so the attribute is read for both kinds.
        const url = URL.parse(target.getAttribute("href")!, target.baseURI)?.href;
        if (!url || /^javascript:/.test(url)) target.click?.();
        else open_in_background(url);
      },
      { capture: true, signal },
    );
  }

  // Plain boxes take no focus without a tabindex. This one goes again as soon as the focus does.
  function focus_any(target: HTMLElement, focus: (options: FocusOptions) => void): boolean {
    focus(FOCUS_IN_PLACE);
    if (!has_focus(target) && !target.hasAttribute("tabindex")) {
      const clean_up = () => {
        if (has_focus(target)) return;
        target.removeAttribute("tabindex");
        target.removeEventListener("blur", clean_up);
      };
      target.setAttribute("tabindex", "-1");
      target.addEventListener("blur", clean_up);
      focus(FOCUS_IN_PLACE);
      clean_up();
    }
    return has_focus(target);
  }

  // The search stands on a match that starts at `node`, or on none without it. A match outside any link takes the focus off every link, so Enter cannot open one the user has moved past. No match takes it off the target the search still holds only, and so does item mode: there the focus holds the box, and Enter is the item's anyway.
  // A link takes the focus at once, so a quick second Enter finds it. The hints bundle then answers what `f` would click there, which can be another element or, by `hint_remove`, none.
  // `lands_by_enter`: the Enter that closed a search line made this landing, and not a step such as `n`.
  return (node?: Node, may_focus?: () => boolean, lands_by_enter = false): void => {
    // Only after the line: an Enter typed right behind `n` can be read once `n` has landed, and it must click the target.
    const keys_used = lands_by_enter && host.pressed_keys_();
    // Focus in a frame would send the keys to that frame, and its `n` searches the frame alone.
    const own_node = node?.ownerDocument === document ? node : undefined;
    const link = link_around(own_node);
    const held = host.match_target_ && landed;
    if (!held) focused_before = host.focused_() as HTMLElement | null;
    forget();
    link?.focus(FOCUS_IN_PLACE);
    const focused = host.focused_() as HTMLElement | null;
    let asked: Promise<unknown> | undefined;
    let answer_refused = false;
    // What the slot holds as long as nothing newer came: `answer`, or nothing once this match turned out to be plain text.
    let own_slot: PageHostApi["match_target_"];
    const answer = () => {
      // Only repeats came since, which the count leaves out: the Enter that ended the search is still held. A refusal with no message shows nothing.
      if (host.pressed_keys_() === keys_used) throw new RuntimeRefusal("");
      // A removed element loses the focus with no blur, so the focus is read again.
      if (landed) return has_focus(landed) && landed;
      // An Enter pressed for a match that is gone by then does nothing, because `landed` can hold a newer match's target, even when this one was answered first.
      // Thrown here and not in `asked`, which would reject with nobody waiting on it.
      return asked?.then(() => {
        if (answer_refused || host.match_target_ !== own_slot) throw new RuntimeRefusal("");
        return landed;
      });
    };
    if (link && focused === link) watch(link, answer);
    else if ((held && focused === held) || (node && host.get_mode() !== "item" && link_around(focused))) leave();
    if (!own_node) return;

    host.match_target_ = own_slot = answer;
    // After `leave`, which moves the focus itself.
    const focused_at_ask = host.focused_();
    asked = host.run_command_("hint.target", "hints", {
      node: own_node,
      take: (target, focus, click) => {
        // Not when a newer match, a move of the item box, Escape, a new mode or a new focus came first.
        answer_refused = host.match_target_ !== answer || !may_focus?.() || host.focused_() !== focused_at_ask;
        if (answer_refused) {
          // The next Enter is the current item's again.
          if (host.match_target_ === answer && !landed) forget();
        } else if (!target) {
          if (landed) leave();
          forget();
          own_slot = undefined;
        } else if (target !== landed && focus_any(target, focus!)) watch(target, answer, target.matches(HAS_OWN_ENTER) ? undefined : click);
      },
    });
  };
}
