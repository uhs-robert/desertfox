// The one mode state of this frame. Handlers and the key listener share it.

import { deepest_focused_element } from "./editable.ts";
import { create_mode_state } from "./mode_state.ts";

export const page_mode = create_mode_state("normal", deepest_focused_element);
