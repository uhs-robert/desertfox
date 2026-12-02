// Fullscreen for the media key `F` and the hint action `fullscreen`. A site player has its own fullscreen button, and clicking it gives the layout the site made for fullscreen. Without one, the player box goes fullscreen (`find_player`). A second request that steps inward fails: Firefox 160 spends the key press's activation on the first request, even in the same task.

import { find_player } from "./player_box.ts";

const ANSWER_WAIT_MS = 300;

const ANSWERS = ["fullscreenchange", "fullscreenerror"];

// Resolves when a fullscreen change or error arrives, else after the wait.
const fullscreen_answer = () =>
  new Promise<void>((resolve) => {
    const finish = () => {
      for (const type of ANSWERS) document.removeEventListener(type, finish);
      resolve();
    };
    for (const type of ANSWERS) document.addEventListener(type, finish);
    setTimeout(finish, ANSWER_WAIT_MS);
  });

export async function enter_fullscreen(video: Element): Promise<void> {
  const { player, button } = find_player(video);
  if (button) {
    // The key press's activation lasts through this synchronous click, so the site's own handler may request fullscreen.
    const answer = fullscreen_answer();
    try {
      button.click();
    } catch {
      // A site control that throws on click leaves the player request below.
    }
    await answer;
  }
  if (document.fullscreenElement) return;
  try {
    await player.requestFullscreen();
  } catch (error) {
    // The click's own request may land while this one is refused.
    if (!document.fullscreenElement) throw error;
  }
}

// `exitFullscreen` leaves one level, and a nested request stacks levels.
export async function leave_fullscreen(): Promise<void> {
  while (document.fullscreenElement) await document.exitFullscreen();
}
