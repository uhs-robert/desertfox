// Shared steps of the key pieces that check the Reticle look: set the look and a theme pair, force the page's color scheme and reduced motion, and wait for a page to follow.
// The test Firefox reports light mode. A scheme step sets the pref for the content process and the pieces put it back through `finish`.
import { evaluate_in_background, evaluate_in_chrome } from "./rdp.mjs";

export const LOOK_CASES = [["classic", "dark"], ["classic", "light"], ["reticle", "dark"], ["reticle", "light"]];
const SCHEME_PREF = "layout.css.prefers-color-scheme.content-override";
const MOTION_PREF = "ui.prefersReducedMotion";

// `view_code` is an expression for an extension page's view: it sends the setting messages and shows the page the look is read on.
export function reticle_steps({ rdp, extension_id, poll_until }, view_code) {
  const in_background = (code) => evaluate_in_background(rdp, extension_id, code);
  const send_setting = (name, value) =>
    in_background(`(async () => { const view = ${view_code}; const answer = await view.browser.runtime.sendMessage({ type: "change_setting", name: ${JSON.stringify(name)}, action: "set", value: ${JSON.stringify(value)}, layer: "temp" }); return answer.ok; })()`);
  const look_of_page = () => in_background(`${view_code}.document.documentElement.getAttribute("data-look")`).catch(() => undefined);
  const chrome_pref = (name, value) => evaluate_in_chrome(rdp, `Services.prefs.setIntPref(${JSON.stringify(name)}, ${value})`);

  // Catppuccin has a dark set (Mocha) and a light one (Latte), so one theme serves both schemes.
  async function use_case(look, scheme) {
    await send_setting("theme", "catppuccin");
    await send_setting("look", look);
    await chrome_pref(SCHEME_PREF, scheme === "dark" ? 0 : 1);
    await poll_until(`the page to show the ${look} look`, async () => (await look_of_page()) === (look === "reticle" ? "reticle" : null), { timeout_ms: 8000 });
  }
  const reduce_motion = (on) => chrome_pref(MOTION_PREF, on ? 1 : 0);
  async function finish() {
    for (const name of ["theme", "look"]) await in_background(`${view_code}.browser.runtime.sendMessage({ type: "change_setting", name: ${JSON.stringify(name)}, action: "reset" })`).catch(() => undefined);
    for (const name of [SCHEME_PREF, MOTION_PREF]) await evaluate_in_chrome(rdp, `Services.prefs.clearUserPref(${JSON.stringify(name)})`).catch(() => undefined);
  }
  return { use_case, reduce_motion, finish, look_of_page, send_setting };
}
