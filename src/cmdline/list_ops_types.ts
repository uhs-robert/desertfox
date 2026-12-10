// The hand-off between the command line page and its lazy list chunk (`list_ops_chunk.ts`). The chunk is a separate script, so it passes the list operations through a global of this name.

export const LIST_OPS_FILE = "cmdline_list.js";
export const LIST_OPS_GLOBAL = "desertfox_cmdline_list";
// The note of a list key pressed while the chunk is missing or failed to load.
export const LIST_OPS_UNAVAILABLE = "list keys unavailable";
