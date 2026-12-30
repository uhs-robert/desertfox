import type { HistoryDirection } from "../../shared/page_history.ts";

type HistoryLike = { length: number; go: (delta: number) => void };

// One traversal for the whole count. `history.length` counts the entries after the current one too, so it bounds the count and no more: a jump past the end of the history does nothing.
// `history` here is the content script's own view of the page's object, so a page that replaces `go` or `length` changes neither.
export function go_in_history(history: HistoryLike, direction: HistoryDirection, steps: number): void {
  const reach = Math.min(Math.floor(steps), history.length - 1);
  if (!(reach >= 1)) return;
  history.go(direction === "back" ? -reach : reach);
}
