// The browser module's insert mode on a page with no DesertFox page code (browser_module/sources/commands.js): `i` starts insert mode, the page gets the keys, Escape leaves it, and the status bar shows the mode.
// The module reads the mode from the attribute `desertfox-module-mode` of the tab's <browser>, which the bar draws and this piece reads.
import { module_steps } from "./browser_module_steps.mjs";

export const areas = ["keys", "tabs"];

const W = `Services.wm.getMostRecentWindow("navigator:browser")`;
const STATE_KEY = "desertfox_browser_module_state";
const MODE_ATTRIBUTE = "desertfox-module-mode";

export async function run_cases(context) {
  const { run_case, setup, expect, poll_until, press_keys, on_teardown, run_line, sleep } = context;
  const steps = module_steps(context);
  const { chrome, session_value, open_tab, focus_page, in_selected_page, close_selected_tab, home, switches_none, switches_one } = steps;

  const module_mode = () => chrome(`(async () => ${W}.gBrowser.selectedBrowser.getAttribute(${JSON.stringify(MODE_ATTRIBUTE)}))()`);
  const bar_mode = () =>
    chrome(`(async () => {
      const bar = ${W}.document.getElementById("desertfox-statusbar");
      return bar?.hasAttribute("data-on") ? bar.querySelector(".dfx-left")?.firstElementChild?.textContent ?? null : null;
    })()`);
  // The keys the page's own listener sees, as "key:trusted", so a key the module took shows nothing.
  const watch_page_keys = () => in_selected_page(`(win) => { win.document.documentElement.dataset.seen = ""; win.addEventListener("keydown", (event) => { win.document.documentElement.dataset.seen += event.key + ":" + event.isTrusted + ":" + event.altKey + " "; }, true); return true; }`);
  const seen_keys = () => in_selected_page(`(win) => win.document.documentElement.dataset.seen`);
  const page_ready = async (page) => {
    await poll_until(`${page} to draw its content`, () => in_selected_page(`(win) => win.document.readyState === "complete" && (win.document.body?.textContent?.length ?? 0) > 20`), { timeout_ms: 8000 });
    await focus_page();
  };

  await setup("turn the module on, with the mode keys in its tree", async () => {
    await steps.turn_on_module();
    await poll_until("the tree to hold the mode keys and the state to hold the insert table", async () => {
      const state = await session_value(STATE_KEY);
      return state?.tree?.children?.i?.native === "mode.insert" && state.insert_keys?.some((row) => row.key === "<Escape>" && row.id === "mode.escape");
    }, { timeout_ms: 8000 });
    const hello = await session_value("desertfox_browser_module_hello");
    expect(hello?.v !== undefined && !(hello.off ?? []).includes("commands"), `the hello says ${JSON.stringify(hello)}`);
  });
  on_teardown(() => run_line(":unset browser_bar"));
  await run_line(":set browser_bar true");

  for (const page of ["about:preferences"]) {
    await run_case(`on ${page}: i gives j to the page, the badge shows INSERT, and Escape leaves it`, async () => {
      await home(`bmm_${page.replace(/\W+/g, "_")}`);
      await open_tab(page);
      await page_ready(page);
      await watch_page_keys();
      await press_keys("j");
      await sleep(300);
      expect(!(await seen_keys()).includes("j:"), "the module took j before insert mode");

      await press_keys("i");
      await poll_until("the attribute to say insert", async () => (await module_mode()) === "insert");
      await poll_until("INSERT in the bar", async () => (await bar_mode()) === "INSERT", { timeout_ms: 5000 });
      await press_keys("j");
      await poll_until("j to reach the page in insert mode", async () => (await seen_keys()).includes("j:true"));
      await switches_none("J in insert mode");

      await press_keys("-k", "Escape");
      await poll_until("the attribute to go", async () => (await module_mode()) === null);
      await poll_until("NORMAL in the bar", async () => (await bar_mode()) === "NORMAL", { timeout_ms: 5000 });
      expect(!(await seen_keys()).includes("Escape:"), `the page saw the Escape that left insert mode: ${await seen_keys()}`);
      await switches_one("J after insert mode ends");
      await close_selected_tab();
      // The piece's teardown opens the line, which needs a DesertFox page in front.
      await home("bmm_end");
    });
  }
}
