// The one-time intro of the pages: each look's `ui_styles/<look>/pages.css` animates the marked boxes in its own way (Reticle pulls brackets in from the box edges while the content fades up).
// The pages call it after their first draw. Later draws build new boxes, so nothing replays. A change of look calls `remark_lock_on`, and the new look's keyframe names restart the animation.

const STEP_MS = 55;
const MAX_DELAY_MS = 440;

let played = false;

const in_view = (box: Element): boolean => {
  const { top, bottom } = box.getBoundingClientRect();
  return bottom > 0 && top < window.innerHeight;
};

// Marks each outermost box in view and starts them in turn down the page. A box inside another rides along with it, and a box below the fold has nothing to reveal.
export function mark_lock_on_once(root: ParentNode, box_selector: string): void {
  if (played) return;
  played = true;
  mark_boxes(root, box_selector);
}

// Marks the boxes in view again after a look switch. A box that stays marked restarts through the new look's keyframe name, so the unmark and mark here take effect in one style pass and only refresh the delays.
export function remark_lock_on(root: ParentNode, box_selector: string): void {
  played = true;
  for (const box of Array.from(root.querySelectorAll("[data-lock-on]"))) {
    box.removeAttribute("data-lock-on");
    (box as HTMLElement).style.removeProperty("--lock-on-delay");
  }
  mark_boxes(root, box_selector);
}

function mark_boxes(root: ParentNode, box_selector: string): void {
  const boxes = Array.from(root.querySelectorAll(box_selector)).filter((box) => !box.parentElement?.closest(box_selector) && in_view(box));
  boxes.forEach((box, at) => {
    (box as HTMLElement).style.setProperty("--lock-on-delay", `${Math.min(at * STEP_MS, MAX_DELAY_MS)}ms`);
    box.setAttribute("data-lock-on", "");
  });
}
