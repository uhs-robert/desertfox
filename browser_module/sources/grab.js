// DesertFox browser module, the grab feature: the drag of `;gg` on locked pages. See docs/design/browser_module.md, "Grab on locked pages".
// tools/build_browser_module.ts bundles this file into browser_module/desertfox-grab.js, with the web grab's synthetic drag (src/content/grab/drag.ts) and its frame script (sources/grab_frame.js) as text.
// Chrome hints run both hint passes and hold the source and the target. This file only drags: in chrome on a page of Firefox's own (`core.grab()`), and through its frame script on a page in a content process.

import FRAME_SCRIPT from "./grab_frame.js?frame_script";
import { drag } from "./grab_drag.js";

const scope = globalThis;
const core = Services.desertfox_browser_module;
if (typeof core === "object" && core !== null) {
  if (typeof scope.gBrowser === "object" && scope.gBrowser !== null) {
    try {
      core.adopt(Components.stack.filename.split(" -> ").pop());
    } catch (error) {
      Components.utils.reportError(`DesertFox browser module: the grab feature failed to load: ${error}`);
    }
  } else if (typeof core.add_frame_script_text !== "function" || typeof core.share_grab !== "function") {
    core.log_once("the core cannot lend a grab or load a frame script text, so the grab feature stays off");
  } else {
    // A failed start must not reach the core's `adopt`, which would turn the whole module off. `;gg` then refuses as before.
    try {
      core.share_grab({ drag });
      core.add_frame_script_text(FRAME_SCRIPT);
      core.set_hello_flag("hint_grab", true);
    } catch (error) {
      core.log_once(`the grab feature is off for this session: ${error}`);
    }
  }
}
