// The setting completion chunk's loader: the generic chunk loader with that chunk's file and global.

import type { SettingCompletionApi } from "../shared/completion/sources.ts";
import { create_chunk_loader } from "./chunk_loader.ts";
import { SETTING_COMPLETION_FILE, SETTING_COMPLETION_GLOBAL } from "./setting_completion_types.ts";

export const create_setting_completion_loader = (doc: Document, on_ready: () => void) => create_chunk_loader<SettingCompletionApi>(doc, { file: SETTING_COMPLETION_FILE, global: SETTING_COMPLETION_GLOBAL }, on_ready);
