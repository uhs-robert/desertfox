// The browser module in a private window that DesertFox may run in, on about:privatebrowsing, about:newtab and about:home. The idle module without that access is covered by test/browser_module/core.test.ts.
import { evaluate_in_chrome } from "./rdp.mjs";
import { module_steps } from "./browser_module_steps.mjs";

export const areas = ["tabs"];

const EXTENSION_ID = "desertfox@uhs-robert";
const PRIVATE_PAGES = ["about:privatebrowsing", "about:newtab", "about:home"];

export async function run_cases(context) {
  const { run_case, setup, expect, poll_until, on_teardown, rdp, sleep } = context;
  const steps = module_steps(context);
  const { chrome, close_private_windows, focus_page, switches_one, selected_spec } = steps;
  const private_access = () => chrome(`(async () => WebExtensionPolicy.getByID("${EXTENSION_ID}").privateBrowsingAllowed)()`);
  // The add-on manager's own switch for "Run in Private Windows", which also tells the running extension.
  const set_private_access = (allowed) =>
    chrome(`(async () => {
      const { ExtensionPermissions } = ChromeUtils.importESModule("resource://gre/modules/ExtensionPermissions.sys.mjs");
      const { extension } = WebExtensionPolicy.getByID("${EXTENSION_ID}");
      const change = { permissions: ["internal:privateBrowsingAllowed"], origins: [] };
      await (${allowed} ? ExtensionPermissions.add("${EXTENSION_ID}", change, extension) : ExtensionPermissions.remove("${EXTENSION_ID}", change, extension));
    })()`);

  // One private window with one tab per page, the first selected.
  async function open_private_window() {
    await chrome(`(async () => {
      const opener = Services.wm.getMostRecentWindow("navigator:browser");
      const w = opener.OpenBrowserWindow({ private: true });
      await new Promise((resolve) => Services.obs.addObserver(function seen(subject) { if (subject === w) { Services.obs.removeObserver(seen, "browser-delayed-startup-finished"); resolve(); } }, "browser-delayed-startup-finished"));
      for (const url of ${JSON.stringify(PRIVATE_PAGES.slice(1))}) w.gBrowser.addTrustedTab(url);
      w.gBrowser.selectedTab = w.gBrowser.tabs[0];
    })()`);
    on_teardown(close_private_windows);
    await poll_until("the private window to be the newest and show about:privatebrowsing", async () => (await chrome(`(async () => { const w = Services.wm.getMostRecentWindow("navigator:browser"); return w.gBrowser.tabs.length; })()`)) === PRIVATE_PAGES.length && (await selected_spec()) === "about:privatebrowsing", { timeout_ms: 10000 });
  }
  const select = (url) => chrome(`(async () => { const w = Services.wm.getMostRecentWindow("navigator:browser"); w.gBrowser.selectedTab = [...w.gBrowser.tabs].find((tab) => tab.linkedBrowser.currentURI.spec === ${JSON.stringify(url)}); })()`);

  await setup("turn the module on", () => steps.turn_on_module());
  const access_before = await private_access();
  on_teardown(() => set_private_access(access_before));

  await run_case("with private window access 2J on about:privatebrowsing switches once, straight to the third tab", async () => {
    await set_private_access(true);
    await poll_until("DesertFox to gain private window access", async () => (await private_access()) === true);
    await open_private_window();
    await select("about:privatebrowsing");
    await focus_page();
    await steps.watch_switches();
    await context.press_keys("2", "J");
    await poll_until("2J to switch the private tab", async () => (await steps.switch_count()) >= 1, { timeout_ms: 5000 });
    await sleep(400);
    expect((await steps.switch_count()) === 1, `2J switched ${await steps.switch_count()} times, not once`);
    expect((await selected_spec()) === "about:home", `2J landed on ${await selected_spec()}, not about:home`);
    await close_private_windows();
  });

  await run_case("with private window access J switches exactly one tab on about:privatebrowsing, about:newtab and about:home", async () => {
    await set_private_access(true);
    await poll_until("DesertFox to gain private window access", async () => (await private_access()) === true);
    await open_private_window();
    for (const page of PRIVATE_PAGES) {
      await select(page);
      await focus_page();
      await switches_one(`J on ${page} in a private window`);
    }
    await close_private_windows();
    await sleep(200);
    expect((await evaluate_in_chrome(rdp, `(async () => Services.desertfox_browser_module.status().windows)()`)) >= 1, "the module lost the normal window");
  });
}
