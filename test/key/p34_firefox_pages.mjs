// The ,f keys open Firefox's own pages through the native host, which runs the parent Firefox as a remote client.
import { evaluate_in_chrome } from "./rdp.mjs";

export const areas = ["help", "keys"];

export async function run_cases({ rdp, run_case, expect, open_page, press_keys, settle_focus, poll_until, wait_cmdline, type_in_line, in_background }) {
  // The selected tab of the most recent browser window, read from chrome code, because no content script runs on an about: page.
  const selected_address = () => evaluate_in_chrome(rdp, `Services.wm.getMostRecentWindow("navigator:browser").gBrowser.selectedBrowser.currentURI.spec`);
  const window_count = () => evaluate_in_chrome(rdp, `[...Services.wm.getEnumerator("navigator:browser")].length`);
  const close_tabs_at = (prefix) => in_background(`(async () => { for (const tab of await browser.tabs.query({})) if (tab.url.startsWith(${JSON.stringify(prefix)})) await browser.tabs.remove(tab.id); })()`);

  await run_case(",fs opens about:preferences as the selected tab of the same window", async () => {
    try {
      await open_page("page", "ff_settings", { new_tab: true });
      const windows_before = await window_count();
      await press_keys(",fs");
      await poll_until("about:preferences to be the selected tab", async () => (await selected_address()) === "about:preferences", { timeout_ms: 12000 });
      expect((await window_count()) === windows_before, "the host opened a new window instead of a tab");
    } finally {
      await close_tabs_at("about:preferences");
      await settle_focus();
    }
  });

  await run_case(",ff takes a page name and opens it", async () => {
    try {
      await open_page("page", "ff_pick", { new_tab: true });
      await press_keys(",ff");
      await wait_cmdline((line) => line.open && line.focused, "the line to open for the page name");
      await type_in_line("debugging");
      await press_keys("-k", "Return");
      await poll_until("about:debugging to be the selected tab", async () => (await selected_address()).startsWith("about:debugging"), { timeout_ms: 12000 });
    } finally {
      await close_tabs_at("about:debugging");
      await settle_focus();
    }
  });
}
