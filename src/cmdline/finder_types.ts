// The hand-off between the command line page and its lazy finder chunk (`finder_chunk.ts`). The chunk is a separate script, so it passes the finder's ranking through a global of this name.

export const FINDER_FILE = "cmdline_finder.js";
export const FINDER_GLOBAL = "desertfox_cmdline_finder";
