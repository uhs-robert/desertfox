// The element that goes fullscreen for a media element. `find_player` names the player and its site fullscreen button, and `player_box` is its fallback. `fullscreen.ts` (the `F` key and the `;F` hint) and the media mode wake of the hints use `find_player`. Both keep a site player's controls.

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

const holds = (ancestor: Element, inner: Element): boolean => {
  for (let up: Element | null = inner; up; up = parent_across_shadow(up)) if (up === ancestor) return true;
  return false;
};

// The innermost matches, since a wrapper whose class names fullscreen holds the button itself. A match inside a control, such as an icon, stands for that control. An SVG has no `click`. A control that wraps the video, such as a link around the whole player, is no fullscreen button.
function fullscreen_controls(scope: ParentNode, video: Element): HTMLElement[] {
  const found = Array.from(scope.querySelectorAll("*")).filter(labelled);
  const innermost = found.filter((element) => !found.some((other) => other !== element && element.contains(other)));
  return innermost.map((match) => match.closest("button, a, [role=button]") ?? match).filter((control): control is HTMLElement => typeof (control as HTMLElement).click === "function" && !holds(control, video));
}

// Outside the player box a label alone is too loose: a modal or a menu class also names fullscreen.
const real_control = (element: Element): boolean => ["button", "a", "input"].includes(element.localName) || element.getAttribute("role") === "button" || element.localName.includes("-");

// A second video that has an area and lies apart from this one is another player. A hidden or overlaid one belongs to this player, as an ad's video does.
function apart_from(other: Element, video: Element): boolean {
  const [a, b] = [other.getBoundingClientRect(), video.getBoundingClientRect()];
  return a.width > 0 && a.height > 0 && (a.right <= b.left || a.left >= b.right || a.bottom <= b.top || a.top >= b.bottom);
}

export type Player = { player: Element; button?: HTMLElement };

// The nearest ancestor of the video that holds a fullscreen button, with that button. The size rule fails where the video sits in a box with no area or in a player wider than the video (theater view). The climb stops below the page body and below an ancestor that holds another player's video. With no button, `player_box` is the player.
export function find_player(video: Element): Player {
  const box = player_box(video);
  const browser_controls = (video as HTMLVideoElement).controls;
  const chain: Element[] = [];
  for (let up = parent_across_shadow(video); up && up !== up.ownerDocument.body && up !== up.ownerDocument.documentElement; up = parent_across_shadow(up)) {
    if (Array.from(up.querySelectorAll("video")).some((other) => other !== video && apart_from(other, video))) break;
    // The browser draws the controls, so only the video's own box can hold its button, and a video with no same-size parent has no box.
    if (browser_controls && !holds(box, up)) break;
    chain.push(up);
  }
  // `querySelectorAll` stops at a shadow root, so each shadow root the chain crosses is searched as well as the light tree under the chain's top.
  const roots = [video, ...chain].map((element) => element.getRootNode()).filter((root): root is ShadowRoot => "host" in root);
  const scopes = new Set<ParentNode>([...roots, ...chain.slice(-1)]);
  const controls = [...scopes].flatMap((scope) => fullscreen_controls(scope, video)).filter((control) => holds(box, control) || real_control(control));
  for (const player of chain) {
    const button = controls.find((control) => holds(player, control));
    if (button) return { player, button };
  }
  return { player: box };
}
