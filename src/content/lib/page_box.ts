// Where an element sits on the top page, for a screenshot of it.

export type PageBox = { x: number; y: number; width: number; height: number };

type ScreenWindow = Window & { mozInnerScreenX: number; mozInnerScreenY: number };

// The box is in CSS px from the top document's origin, so a scrolled page and a frame count. Firefox gives each window's place on the screen, which holds a frame's border, padding and every frame between. A frame of another site refuses to tell the top window's place, and then no box comes back.
export function page_box(element: Element): PageBox | undefined {
  const box: PageBox = element.getBoundingClientRect().toJSON();
  const win = element.ownerDocument.defaultView as unknown as ScreenWindow;
  try {
    const page = win.top as ScreenWindow;
    box.x += win.mozInnerScreenX - page.mozInnerScreenX + page.scrollX;
    box.y += win.mozInnerScreenY - page.mozInnerScreenY + page.scrollY;
    return box;
  } catch {
    return undefined;
  }
}
