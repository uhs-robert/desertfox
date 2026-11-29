// The drag of `;gg` on a locked page, with the web grab's own synthetic input (src/content/grab/drag.ts). Both ends of the grab feature run it: sources/grab.js in chrome for a page of Firefox's own, and sources/grab_frame.js in the tab's process for a page there.

import { center_of, drive, press } from "../../src/content/grab/drag.ts";

// A drive goes straight to its target, so the step of the move keys never counts. Any step on the ladder does.
const STEP_PX = 24;

// Drags `source` onto the middle of `target` and tells whether the page took the drop, by the effect the drag ends with. A drag with no html5 events (a range input or a pointer widget) has no accept to read, so it counts as taken.
export async function drag(source, target) {
  if (source.ownerDocument !== target.ownerDocument) return false;
  const held = press(source, STEP_PX);
  if (!held) return false;
  await drive(held, center_of(target));
  // The release leaves the effect at none when the dragover refused or the page did not cancel the drop, so the final effect is the page's answer, as dragend reads it.
  return held.route !== "html5" || held.data?.dropEffect !== "none";
}
