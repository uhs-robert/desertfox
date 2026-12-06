// How far a view must scroll so a box lies inside it, with a margin past the edge. Zero when it already does.
export type Span = { low: number; high: number };

export const scroll_delta = (box: Span, view: Span, margin: number): number => {
  // Only the room the view has left beside the box, so a tall box is not pushed out at its far edge.
  const room = Math.max(0, Math.min(margin, view.high - view.low - (box.high - box.low)));
  return box.low < view.low ? box.low - view.low - room : box.high > view.high ? box.high - view.high + room : 0;
};
