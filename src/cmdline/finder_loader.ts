// The finder chunk's loader: the generic chunk loader with that chunk's file and global.

import type { FinderApi } from "../shared/completion/sources.ts";
import { create_chunk_loader } from "./chunk_loader.ts";
import { FINDER_FILE, FINDER_GLOBAL } from "./finder_types.ts";

export const create_finder_loader = (doc: Document, on_ready: () => void) => create_chunk_loader<FinderApi>(doc, { file: FINDER_FILE, global: FINDER_GLOBAL }, on_ready);
