// The row the list shows for a ranked row from the background. The name, positions, tag, reference and boost carry over as they are.

import type { Ranked } from "../score.ts";
import type { WireRow } from "../rank_port.ts";
import type { Row } from "./sources.ts";
import { quote_word } from "./tokenize.ts";

export const row_of_wire = ({ url, score, also_named, ...kept }: WireRow, usage: string): Ranked<Row> => ({ ...kept, insert: `${quote_word(url)} `, description: url, args: "", also_named: also_named ?? [], keywords: [], usage });
