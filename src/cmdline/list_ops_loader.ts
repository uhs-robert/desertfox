// The list chunk's loader: the generic chunk loader with that chunk's file and global.

import { create_chunk_loader } from "./chunk_loader.ts";
import type { ListChunkApi } from "./list_ops.ts";
import { LIST_OPS_FILE, LIST_OPS_GLOBAL } from "./list_ops_types.ts";

export const create_list_ops_loader = (doc: Document, on_ready: () => void) => create_chunk_loader<ListChunkApi>(doc, { file: LIST_OPS_FILE, global: LIST_OPS_GLOBAL }, on_ready);
