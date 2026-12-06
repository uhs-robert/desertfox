// The command line's tab list in each ui style, in the dark and light scheme of Catppuccin (Mocha and Latte): the rows and the selection draw. Set DESERTFOX_SHOT_DIR to save a shot of each.
import { evaluate_in_background } from "./rdp.mjs";
import { reticle_steps } from "./reticle_steps.mjs";

export const areas = ["cmdline"];

export async function run_cases({ run_case, press_keys, type_in_line, wait_cmdline, close_cmdline, poll_until, open_page, rdp, extension_id, take_shot, expect, sleep, on_teardown, settle_focus }) {
  const view = `(browser.extension.getViews({ type: "tab" }).find((candidate) => candidate.location.pathname === "/home.html"))`;
  const in_background = (code) => evaluate_in_background(rdp, extension_id, code);
  const reticle = reticle_steps({ rdp, extension_id }, view);
  on_teardown(() => reticle.finish());

  await in_background(`browser.tabs.create({ url: browser.runtime.getURL("home.html"), active: false })`);
  await poll_until("the help page to render", () => in_background(`!!${view}?.document.querySelector("h1")`).catch(() => false), { timeout_ms: 10000 });
  for (const id of ["p61_one", "p61_two", "p61_three"]) await open_page("page", id, { new_tab: true });

  for (const [style, scheme] of ["reticle", "neovim", "terminal", "modern"].flatMap((style) => ["dark", "light"].map((scheme) => [style, scheme]))) {
    await run_case(`the ${style} tab list in the ${scheme} scheme`, async () => {
      await reticle.use_case(scheme, style);
      await sleep(300);
      await settle_focus();
      await press_keys(":");
      await wait_cmdline((line) => line.ready, "the command line to open");
      await type_in_line("tab p61", { until: (state) => state.row_texts.length >= 3 });
      await press_keys("-k", "Down");
      const line = await wait_cmdline((state) => state.row_texts.length >= 3 && state.selected !== null, "a selected row after Down");
      expect(line.row_texts.length >= 3, `the tab list showed ${line.row_texts.length} rows`);
      if (process.env.DESERTFOX_SHOT_DIR) {
        await sleep(700);
        await take_shot(`${process.env.DESERTFOX_SHOT_DIR}/cmdline-tab-list-${style}-${scheme}.png`);
      }
      await close_cmdline();
    });
  }
}
