// Shared steps of the key pieces that take theme and scheme shots: set a theme pair, force the page's color scheme and reduced motion, and wait for a page to follow.
// The test Firefox reports light mode. A scheme step sets the pref for the content process and the pieces put it back through `finish`.
import { evaluate_in_background, evaluate_in_chrome } from "./rdp.mjs";

export const SCHEMES = ["dark", "light"];
const SCHEME_PREF = "layout.css.prefers-color-scheme.content-override";
const MOTION_PREF = "ui.prefersReducedMotion";

// `view_code` is an expression for an extension page's view: it sends the setting messages.
export function reticle_steps({ rdp, extension_id }, view_code) {
  const in_background = (code) => evaluate_in_background(rdp, extension_id, code);
  // The handler answers { ok: false, message } without rejecting, so a refused setting would leave the previous theme in the shot.
  const send_setting = (name, value) =>
    in_background(`(async () => { const view = ${view_code}; const answer = await view.browser.runtime.sendMessage({ type: "change_setting", name: ${JSON.stringify(name)}, action: "set", value: ${JSON.stringify(value)}, layer: "temp" }); if (!answer.ok) throw new Error("the setting " + ${JSON.stringify(name)} + " was refused: " + answer.message); return true; })()`);
  const chrome_pref = (name, value) => evaluate_in_chrome(rdp, `Services.prefs.setIntPref(${JSON.stringify(name)}, ${value})`);

  // Catppuccin has a dark set (Mocha) and a light one (Latte), so one theme serves both schemes.
  async function use_case(scheme) {
    await send_setting("theme", "catppuccin");
    await chrome_pref(SCHEME_PREF, scheme === "dark" ? 0 : 1);
    await new Promise((done) => setTimeout(done, 600));
  }
  const reduce_motion = (on) => chrome_pref(MOTION_PREF, on ? 1 : 0);
  // Every reset runs even when an earlier one fails, then the failures are thrown together so the harness records them.
  async function finish() {
    const failures = [];
    const attempt = async (what, step) => {
      try {
        await step();
      } catch (error) {
        failures.push(`${what}: ${error.message}`);
      }
    };
    await attempt("theme reset", () => in_background(`${view_code}.browser.runtime.sendMessage({ type: "change_setting", name: "theme", action: "reset" })`));
    for (const name of [SCHEME_PREF, MOTION_PREF]) await attempt(`clearing ${name}`, () => evaluate_in_chrome(rdp, `Services.prefs.clearUserPref(${JSON.stringify(name)})`));
    if (failures.length) throw new Error(`the look test setup was not fully undone: ${failures.join("; ")}`);
  }
  return { use_case, reduce_motion, finish, send_setting };
}
