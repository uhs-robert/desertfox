// Key test case of `:help <name>`. run.mjs calls run_cases with its helpers.
import { evaluate_in_background } from "./rdp.mjs";

export const areas = ["help", "cmdline"];

export async function run_cases({ run_case, press_keys, poll_until, rdp, extension_id, open_page, run_line }) {
  const help_urls = () => evaluate_in_background(rdp, extension_id, `(async () => (await browser.tabs.query({})).map((tab) => tab.url).filter((url) => url.includes("/home.html")))()`);
  const close_help_tabs = () => evaluate_in_background(rdp, extension_id, `(async () => { for (const tab of await browser.tabs.query({})) if (tab.url.includes("/home.html")) await browser.tabs.remove(tab.id); })()`);
  const is_help_at_card = (urls) => urls.length === 1 && urls[0].endsWith("/home.html#command=scroll.to");

  await run_case("`:help scroll.to` opens the help page at that command's card", async () => {
    await close_help_tabs();
    await open_page("page", "p13_help", { new_tab: true });
    await run_line(":help scroll.to");
    await poll_until("the help tab at the scroll.to card", async () => is_help_at_card(await help_urls()), { timeout_ms: 8000 });
    await close_help_tabs();
  });
}
