// Keeps a video player's controls shown while hint mode labels them. Players hide their bar a few seconds after the last pointer move, and a hidden bar takes no label or gets no picture.

import { collect, is_element_off_screen, query_for } from "../lib/candidates.ts";
import type { PinWindow } from "../lib/actions.ts";
import { center_of, dispatch_mouse_event } from "../pointer_events.ts";

// Under half of the 3 s a player waits to hide its bar, so one late tick still holds it.
export const WAKE_INTERVAL_MS = 500;

// A player ignores a move to the point it saw last, so each tick moves the point by a pixel within this span.
const WIGGLE_PX = 40;

const area = (element: Element) => {
  const { width, height } = element.getBoundingClientRect();
  return width * height;
};

// A pin that the page scrolled away from stays set, so it counts only while it shows.
const in_view = (element: Element) => area(element) > 0 && !is_element_off_screen(element);

// The pinned video of this frame, else the largest video in view in this frame and its same-origin frames.
export function main_video(): HTMLVideoElement | undefined {
  const pinned = (window as unknown as PinWindow).desertfox_pin?.deref();
  if (pinned?.isConnected && in_view(pinned)) return pinned as HTMLVideoElement;
  const videos = collect(document, query_for("media", undefined)).map((item) => item.element).filter((element) => element.localName === "video" && in_view(element));
  return videos.sort((a, b) => area(b) - area(a))[0] as HTMLVideoElement | undefined;
}

// Sends a pointer move and a mouse move at once and on every interval, to the topmost element at the video's middle when it lies in the player (a player that listens on an overlay), else to the video. The returned function stops it. It also stops by itself when the video goes, the page is hidden or the frame unloads, and the timer holds the video only weakly.
export function wake_player(video: Element, player: Element): () => void {
  const weak_video = new WeakRef(video);
  const view = video.ownerDocument.defaultView ?? window;
  let tick = 0;
  const stop = (): void => {
    clearInterval(timer);
    view.removeEventListener("pagehide", stop);
    view.document.removeEventListener("visibilitychange", on_visibility);
  };
  const on_visibility = (): void => {
    if (view.document.hidden) stop();
  };
  const move = (): void => {
    const target = weak_video.deref();
    if (!target?.isConnected || view.document.hidden) return stop();
    const middle = center_of(target);
    const at = { x: middle.x + (tick++ % WIGGLE_PX), y: middle.y };
    const top = view.document.elementFromPoint(at.x, at.y);
    const receiver = top && player.contains(top) ? top : target;
    dispatch_mouse_event(receiver, "pointermove", null, at);
    dispatch_mouse_event(receiver, "mousemove", null, at);
  };
  const timer = setInterval(move, WAKE_INTERVAL_MS);
  view.addEventListener("pagehide", stop);
  view.document.addEventListener("visibilitychange", on_visibility);
  move();
  return stop;
}
