// The right click that a hint pick and a visual selection share: the module's menu first, and the page's own `contextmenu` event where the module opened none.

import type { ContextMenuAnswer, ContextMenuPick } from "../../shared/messages/content.ts";
import { ignore_refusal } from "../../shared/swallow.ts";
import { dispatch_mouse_event } from "../pointer_events.ts";
import type { Hoverable, Point } from "../pointer_events.ts";

declare const browser: MessagingBrowser;

// The presses and the `contextmenu` event of a right click, at a point of the target's own window. A page that draws its own menu opens it on the event. Firefox's menu cannot open this way.
export function send_right_click(target: Hoverable, at: Point): void {
  for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "contextmenu"] as const) dispatch_mouse_event(target, type, null, at, 0, 2);
}

// The point goes at once, so a page that moved meanwhile cannot send the menu to a neighbour. It is in the sender frame's own viewport, in CSS px. No answer means the background had none to give.
export const ask_for_context_menu = (at: Point): Promise<ContextMenuAnswer | undefined> => ignore_refusal(browser.runtime.sendMessage({ type: "context_menu_pick", x: at.x, y: at.y } satisfies ContextMenuPick));

// A refusal opened no menu, so the page's own event follows, except where the module may have opened one already.
export const open_menu_or_fall_back = (ask: (at: Point) => Promise<ContextMenuAnswer | undefined>, at: Point, fall_back: () => void) =>
  ask(at).then((answer) => (answer?.ok ? void 0 : answer && !answer.fall_back ? { ok: false, message: answer.message } : void fall_back()));
