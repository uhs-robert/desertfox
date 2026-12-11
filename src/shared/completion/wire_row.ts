// The row the list shows for a ranked row from the background. The name, positions, tag, reference and boost carry over as they are.
// A history row (`hist` in a mixed list, every row of the `history` list) takes list mode's history kind, named by its address.

import type { Ranked } from "../score.ts";
import type { WireRow } from "../rank_port.ts";
import type { Row } from "./sources.ts";
import { quote_word } from "./tokenize.ts";

export const row_of_wire = ({ url, score, also_named, ...kept }: WireRow, usage: string, history_list = false): Ranked<Row> => ({ ...kept, ...(history_list || kept.tag === "hist" ? { kind: "history" as const, row_ref: url } : {}), insert: `${quote_word(url)} `, description: url, args: "", also_named: also_named ?? [], keywords: [], usage });
