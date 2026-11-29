// The grab feature's frame script, in each tab's process. tools/build_browser_module.ts bundles it with the web grab's drag, source test and drop target guess into text that browser_module/sources/grab.js loads.
// It answers no message. It lends three pure functions to the content hints frame script (desertfox-content-hints.js), which holds the session and its elements: the frame scripts of a tab share one global, and a page reaches none of it.

import { drag } from "./grab_drag.js";
import { is_draggable } from "../../src/content/lib/candidates.ts";
import { drop_targets_of, keeps_narrowing } from "../../src/content/lib/drop_targets.ts";

// The drop targets of the web's target pass, or undefined when they are too few to narrow, and the caller labels every element.
function drop_targets(source) {
  const found = drop_targets_of(source);
  return found && keeps_narrowing(found.size) ? [...found] : undefined;
}

// A later load of the module defines it again, so it stays configurable. The property is configurable, and only privileged code can redefine it, which a page cannot reach.
Object.defineProperty(globalThis, "desertfox_grab_routes", { value: Object.freeze({ draggable: (element) => is_draggable(element), drop_targets, drag }), configurable: true });
