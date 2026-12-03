// The hand-off between the command line page and its lazy setting completion chunk (`setting_completion_chunk.ts`). The chunk is a separate script, so it passes the generated rows through a global of this name.

export const SETTING_COMPLETION_FILE = "cmdline_settings.js";
export const SETTING_COMPLETION_GLOBAL = "desertfox_cmdline_settings";
