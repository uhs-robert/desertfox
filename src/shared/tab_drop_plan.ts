// Where the marked tabs of a list land beside a highlighted row. One rule for the command line's tab list (src/cmdline/session.ts) and the browser module's vertical strip (src/background/strip_drop.ts).

// `ref` is undefined for a row that is no tab. Rows that share a `split_key` are one split view, which moves whole.
export type DropRow = { ref: string | undefined; marked: boolean; hidden?: boolean; split_key?: string | number };

// `index` is the row the tabs land beside, `side` which side of it. `undefined` means every row moves, so nothing can land.
export type DropPlace = { index: number; side: "before" | "after" } | undefined;

// Marks above the row at `at` land after it, marks below land before it, and the topmost mark decides when both sit around it.
// A row that moves itself (marked, or the partner of a marked split view) is no place to land beside: the block takes its place among the rows that stay, before the next one that stays, else after the last one before it. A hidden row never counts as one that stays.
export function plan_drop_place(rows: readonly DropRow[], at: number): DropPlace {
  const moving_splits = new Set(rows.filter((row) => row.marked && row.split_key !== undefined).map((row) => row.split_key));
  const moves = (row: DropRow) => row.marked || (row.split_key !== undefined && moving_splits.has(row.split_key));
  if (!moves(rows[at]!)) return { index: at, side: rows.findIndex((row) => row.marked) > at ? "before" : "after" };
  const stays = (row: DropRow) => row.ref !== undefined && !moves(row) && !row.hidden;
  const next = rows.findIndex((row, index) => index > at && stays(row));
  if (next >= 0) return { index: next, side: "before" };
  const previous = rows.findLastIndex((row, index) => index < at && stays(row));
  return previous >= 0 ? { index: previous, side: "after" } : undefined;
}
