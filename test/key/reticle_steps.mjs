// Shared steps of the key pieces that take theme and scheme shots: set a theme pair and a ui style, force the page's color scheme and reduced motion, and wait for a page to follow.
// The test Firefox reports light mode. A scheme step sets the pref for the content process and the pieces put it back through `finish`.
import { evaluate_in_background, evaluate_in_chrome } from "./rdp.mjs";

export const SCHEMES = ["dark", "light"];
const SCHEME_PREF = "layout.css.prefers-color-scheme.content-override";
const MOTION_PREF = "ui.prefersReducedMotion";

// `view_code` is an expression for an extension page's view: it sends the setting messages.
export function reticle_steps({ rdp, extension_id }, view_code) {
  const in_background = (code) => evaluate_in_background(rdp, extension_id, code);
  const send_setting = (name, value) =>
    in_background(`(async () => { const view = ${view_code}; const answer = await view.browser.runtime.sendMessage({ type: "change_setting", name: ${JSON.stringify(name)}, action: "set", value: ${JSON.stringify(value)}, layer: "temp" }); return answer.ok; })()`);
  const chrome_pref = (name, value) => evaluate_in_chrome(rdp, `Services.prefs.setIntPref(${JSON.stringify(name)}, ${value})`);

  // Catppuccin has a dark set (Mocha) and a light one (Latte), so one theme serves both schemes.
  // The ui style of the shots and look checks: the default Reticle unless DESERTFOX_UI_STYLE names another, so one run saves the shots of each style.
  async function use_case(scheme, style = process.env.DESERTFOX_UI_STYLE ?? "reticle") {
    await send_setting("theme", "catppuccin");
    if (style !== "reticle") await send_setting("ui_style", style);
    await chrome_pref(SCHEME_PREF, scheme === "dark" ? 0 : 1);
    await new Promise((done) => setTimeout(done, 600));
  }
  const reduce_motion = (on) => chrome_pref(MOTION_PREF, on ? 1 : 0);
  async function finish() {
    for (const name of ["theme", "ui_style"]) await in_background(`${view_code}.browser.runtime.sendMessage({ type: "change_setting", name: ${JSON.stringify(name)}, action: "reset" })`).catch(() => undefined);
    for (const name of [SCHEME_PREF, MOTION_PREF]) await evaluate_in_chrome(rdp, `Services.prefs.clearUserPref(${JSON.stringify(name)})`).catch(() => undefined);
  }
  return { use_case, reduce_motion, finish, send_setting };
}
