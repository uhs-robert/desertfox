// Entry of the `cmdline_finder.js` chunk: the rows of the finder (`,,`), kept out of the page bundle.

import { anything_ranked } from "../shared/completion/anything.ts";
import { FINDER_GLOBAL } from "./finder_types.ts";

(globalThis as Record<string, unknown>)[FINDER_GLOBAL] = { anything_ranked };
