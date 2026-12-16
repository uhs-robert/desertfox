// The last step of Space in item mode: play or pause the first video or audio of the item that shows.

import { best_effort } from "../../shared/swallow.ts";
import { media_in } from "../lib/media_in.ts";
import { shadow_root_of } from "../shadow.ts";
import { is_shown } from "../shown.ts";

type Playable = Element & { paused: boolean; ended: boolean; play: () => Promise<void>; pause: () => void };

// Pauses the first shown media that plays, else plays the first shown one, so Space stops what the user hears even when a quiet player comes first. A site row's `target` is the one choice, so it skips this step. A refused play() (autoplay policy, a source that fails) is the browser's answer and needs no more than a dropped promise.
export const toggle_media_in = (item: Element, target = ""): boolean => {
  // media_in walks the hosts below its start, so an item that is itself a custom player needs its own root searched too. The media bundle keeps its walk, which starts at the document.
  const own_shadow = shadow_root_of(item);
  const shown = target ? [] : ([...(own_shadow ? media_in(own_shadow) : []), ...media_in(item)].filter(is_shown) as Playable[]);
  const media = shown.find((player) => !player.paused && !player.ended) ?? shown[0];
  if (media) media.paused || media.ended ? void best_effort(media.play()) : media.pause();
  return !!media;
};
