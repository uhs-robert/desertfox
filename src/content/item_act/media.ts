// The last step of Space in item mode: play or pause the first video or audio of the item that shows.

import { best_effort } from "../../shared/swallow.ts";
import { media_in } from "../lib/media_in.ts";
import { is_shown } from "../shown.ts";

type Playable = Element & { paused: boolean; ended: boolean; play: () => Promise<void>; pause: () => void };

// A refused play() (autoplay policy, a source that fails) is the browser's answer and needs no more than a dropped promise.
export const toggle_media_in = (item: Element): boolean => {
  const media = media_in(item).find(is_shown) as Playable | undefined;
  if (media) media.paused || media.ended ? void best_effort(media.play()) : media.pause();
  return !!media;
};
