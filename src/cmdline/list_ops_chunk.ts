// Entry of the `cmdline_list.js` chunk: the verbs, marks, picker and drop code of list mode, kept out of the page bundle.

import { create_list_ops } from "./list_ops.ts";
import { LIST_OPS_GLOBAL } from "./list_ops_types.ts";

(globalThis as Record<string, unknown>)[LIST_OPS_GLOBAL] = { create_list_ops };
