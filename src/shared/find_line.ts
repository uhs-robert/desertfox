// What the find line of a locked page and the extension agree on: the longest text, the panel mode of each direction and the cleaning of the typed text. The module keeps its own copy of the cap and the cleaning.

export const MAX_FIND_CHARS = 256;
export type FindDirection = "forward" | "backward";
// The panel mode of the strip find line.
export const STRIP_FIND_MODE = "strip_find";
export const find_mode_of = (direction: FindDirection): string => `find_${direction}`;
export const find_direction_of = (mode: string): FindDirection | undefined => (mode === "find_forward" || mode === STRIP_FIND_MODE ? "forward" : mode === "find_backward" ? "backward" : undefined);

// Control and format characters go, then the cut at the cap, so the module never refuses the text on its shape.
export const cleaned_find_text = (text: string): string => [...text.replace(/[\p{Cc}\p{Cf}]/gu, "")].slice(0, MAX_FIND_CHARS).join("");

// The strip find (`/` in the vertical tab strip): the panel mode of its line (a search line that goes forward), and the three steps of the `find.strip` command. The index of a step in the list is the module's `step`.
export const STRIP_FIND_STEPS = ["type", "commit", "end"] as const;
export type StripFindStep = (typeof STRIP_FIND_STEPS)[number];

// The port that the page of a line opened for the keys of another add-on's panel holds while it lives. Its end tells the panel that the line ended, which ends a search there that Escape left open.
export const SURFACE_LINE_PORT_NAME = "desertfox_surface_line";
