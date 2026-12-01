// Repositions the labels on the next animation frame after any scroll or resize in the given windows.

export function follow_windows(windows: Window[], reposition: () => void): () => void {
  let frame_requested = false;
  const on_change = () => {
    if (frame_requested) return;
    frame_requested = true;
    requestAnimationFrame(() => {
      frame_requested = false;
      reposition();
    });
  };
  // The window of a removed frame is a dead object, and a removeEventListener on it throws. An abort does not touch it.
  const stop = new AbortController();
  for (const win of windows) {
    win.addEventListener("scroll", on_change, { capture: true, passive: true, signal: stop.signal });
    win.addEventListener("resize", on_change, { passive: true, signal: stop.signal });
  }
  return () => stop.abort();
}
