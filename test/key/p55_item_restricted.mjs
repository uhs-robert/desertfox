// Item mode on a real addons.mozilla.org search page, which sits on Firefox's restricted list (browser_module/sources/item_frame.js), where no content script runs.
// Only with KEY_TEST_NETWORK=1: I starts ITEM on the results and j moves the box. It never presses a control there.
import { module_steps } from "./browser_module_steps.mjs";

export const areas = ["keys", "ui"];

const W = `Services.wm.getMostRecentWindow("navigator:browser")`;
const AMO_SEARCH = "https://addons.mozilla.org/en-US/firefox/search/?q=tab";

export async function run_cases(context) {
  const { run_case, setup, poll_until, press_keys } = context;
  const steps = module_steps(context);
  const { chrome, open_tab, focus_page, close_selected_tab, in_selected_page } = steps;

  const bar_mode = () => chrome(`(async () => ${W}.document.getElementById("desertfox-statusbar")?.querySelector(".dfx-left")?.firstElementChild?.textContent ?? null)()`);
  const mode_is = (label) => async () => (await bar_mode()) === label;
  // The item box in the window's document: the top of its cursor frame, in the window's pixels, or null.
  const box_top = () =>
    chrome(`(async () => {
      for (const host of ${W}.document.documentElement.children) {
        const root = host.openOrClosedShadowRoot;
        const frame = root && [...root.querySelectorAll("div")].find((node) => /solid highlight/i.test(node.style.cssText));
        if (frame) return Math.round(frame.getBoundingClientRect().top);
      }
      return null;
    })()`);
  // The top of the `index`th card in the window's pixels: its box in the page, scaled by the page's zoom and placed in the tab's area. Firefox's own numbers on both sides.
  async function card_top(index) {
    const where = await in_selected_page(`(win) => { const rect = win.document.querySelectorAll(".AddonsCard-list > li")[${index}]?.getBoundingClientRect(); return rect ? { top: rect.top, dpr: win.devicePixelRatio } : null; }`);
    if (!where) return null;
    return chrome(`(async () => { const w = ${W}; return Math.round(w.gBrowser.selectedBrowser.getBoundingClientRect().top + ${where.top} * ${where.dpr} / w.devicePixelRatio); })()`);
  }
  const box_on_card = (index) =>
    poll_until(`the box on card ${index}`, async () => {
      const [box, row] = [await box_top(), await card_top(index)];
      return box !== null && row !== null && Math.abs(box - row) <= 2;
    }, { timeout_ms: 5000 });

  const item_case = (name, body) =>
    run_case(name, async () => {
      try {
        await body();
      } finally {
        await press_keys("-k", "Escape", "-k", "Escape");
        await close_selected_tab();
      }
    });
  async function start_item() {
    await press_keys("I");
    await poll_until("ITEM in the bar", mode_is("ITEM"), { timeout_ms: 8000 });
  }

  await setup("turn the module on and the bar", async () => {
    await steps.turn_on_module();
    await context.run_line(":set browser_bar true");
    context.on_teardown(async () => {
      await steps.wait_main_window_focus();
      await context.run_line(":unset browser_bar");
    });
    await poll_until("the state to say the extension answers page hints", async () => (await steps.session_value("desertfox_browser_module_state"))?.page_hints === true, { timeout_ms: 5000 });
  });

  const online = process.env.KEY_TEST_NETWORK === "1" && (await fetch("https://addons.mozilla.org/", { method: "HEAD", signal: AbortSignal.timeout(3000) }).then((response) => response.ok, () => false));
  if (!online) console.log("item restricted: the real addons.mozilla.org case is skipped (set KEY_TEST_NETWORK=1 with a network)");
  else {
    await item_case("on a real addons.mozilla.org search page I starts ITEM on the results and j moves the box", async () => {
      await open_tab(AMO_SEARCH);
      await poll_until("the search results", () => in_selected_page(`(win) => win.document.querySelectorAll(".AddonsCard-list > li").length > 3`), { timeout_ms: 15000 });
      await focus_page();
      await start_item();
      await box_on_card(0);
      await press_keys("j");
      await box_on_card(1);
      await context.take_shot("/tmp/desertfox-item-restricted-amo.png");
    });
  }
}
