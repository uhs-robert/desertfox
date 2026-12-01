// The element that goes fullscreen for a media element. The hint action `fullscreen` uses `player_box`. The `media` command uses `find_player`, which also names the site's own fullscreen button. Both keep a site player's controls.

const SAME_SIZE_PX = 1;

type Climbable = { parentElement: Element | null; parentNode: unknown };

// A custom player keeps its video in a shadow root, so the climb steps from the root to its host.
export const parent_across_shadow = (element: Climbable): Element | null => element.parentElement ?? (element.parentNode as { host?: Element } | null)?.host ?? null;

// The outermost ancestor that is as big as the media element, so a site player keeps its controls and subtitles in fullscreen. The page body is never a player box.
export function player_box(media: Element): Element {
  const size = media.getBoundingClientRect();
  let box = media;
  for (let up = parent_across_shadow(media); up && up !== up.ownerDocument.body && up !== up.ownerDocument.documentElement; up = parent_across_shadow(up)) {
    const outer = up.getBoundingClientRect();
    if (Math.abs(outer.width - size.width) > SAME_SIZE_PX || Math.abs(outer.height - size.height) > SAME_SIZE_PX) break;
    box = up;
  }
  return box;
}

const FULLSCREEN_LABEL = /full[\s_-]?screen/i;

const labelled = (element: Element): boolean => [element.getAttribute("aria-label"), element.getAttribute("title"), element.getAttribute("class")].some((text) => FULLSCREEN_LABEL.test(text ?? ""));

// The innermost matches, since a wrapper whose class names fullscreen holds the button itself. A match inside a control, such as an icon, stands for that control. An SVG has no `click`. A control that wraps the video, such as a link around the whole player, is no fullscreen button.
function fullscreen_controls(scope: ParentNode, video: Element): HTMLElement[] {
  const found = Array.from(scope.querySelectorAll("*")).filter(labelled);
  const innermost = found.filter((element) => !found.some((other) => other !== element && element.contains(other)));
  return innermost.map((match) => match.closest("button, a, [role=button]") ?? match).filter((control): control is HTMLElement => typeof (control as HTMLElement).click === "function" && !control.contains(video));
}

const holds = (ancestor: Element, inner: Element): boolean => {
  for (let up: Element | null = inner; up; up = parent_across_shadow(up)) if (up === ancestor) return true;
  return false;
};

export type Player = { player: Element; button?: HTMLElement };

// The nearest ancestor of the video that holds a fullscreen button, with that button. The size rule fails where the video sits in a box with no area or in a player wider than the video (theater view). The climb stops below the page body and below an ancestor that holds another video, so the button of another player or widget is not taken. With no button, `player_box` is the player.
export function find_player(video: Element): Player {
  const chain: Element[] = [];
  for (let up = parent_across_shadow(video); up && up !== up.ownerDocument.body && up !== up.ownerDocument.documentElement; up = parent_across_shadow(up)) {
    if (Array.from(up.querySelectorAll("video")).some((other) => other !== video)) break;
    chain.push(up);
  }
  // `querySelectorAll` stops at a shadow root, so each stretch of the chain between two shadow roots is searched from its top.
  const controls = chain.filter((up, at) => at === chain.length - 1 || !up.parentElement).flatMap((top) => fullscreen_controls(top, video));
  for (const player of chain) {
    const button = controls.find((control) => holds(player, control));
    if (button) return { player, button };
  }
  const box = player_box(video);
  // The size climb ignores the stops above, so a box past them is cut back to the top of the chain.
  return { player: box === video || chain.includes(box) ? box : (chain.at(-1) ?? video) };
}
