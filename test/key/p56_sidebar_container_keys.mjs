// Container keys in the vertical tab strip, with real keys: c makes the focused tab the active one and walks the group, so c then a container key reopens that tab in a real container.
// The keys come from a config with container_keys, as in a real run: the compiler makes c<k> in normal mode, and the state names c as a group.
import { module_steps } from "./browser_module_steps.mjs";
import { evaluate_in_background } from "./rdp.mjs";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const areas = ["keys", "tabs"];

const W = `Services.wm.getMostRecentWindow("navigator:browser")`;
const STATE_KEY = "desertfox_browser_module_state";
const CONTAINER = "P56Work";

export async function run_cases(context) {
  const { run_case, setup, poll_until, press_keys, open_page, on_teardown, rdp, extension_id, config_copy, load_config_dir } = context;
  const steps = module_steps(context);
  const { chrome, turn_vertical_tabs_off, session_value, module_status } = steps;
  const in_background = (code) => evaluate_in_background(rdp, extension_id, code);
  // Per gBrowser.tabs index: whether the tab sits in a container.
  const strip = () =>
    chrome(`(async () => {
      const w = ${W};
      const tabs = w.gBrowser.tabs;
      return { active: tabs.indexOf(w.gBrowser.selectedTab), focused: tabs.indexOf(w.gBrowser.tabContainer.ariaFocusedItem), count: tabs.length, in_container: tabs.map((tab) => tab.userContextId !== 0), urls: tabs.map((tab) => tab.linkedBrowser.currentURI.spec) };
    })()`);
  const explain = async (wait) => {
    try {
        return await wait;
      } catch (error) {
        throw new Error(`${error.message}: ${JSON.stringify({ strip: await strip(), status: await module_status() })}`);
      }
    };
    // Puts every tab of the strip back in the default container, in place.
    const leave_container = () =>
      in_background(`(async () => {
        for (const tab of await browser.tabs.query({ currentWindow: true })) {
          if (tab.cookieStoreId === "firefox-default") continue;
          await browser.tabs.create({ url: tab.url, index: tab.index, cookieStoreId: "firefox-default", active: false });
          await browser.tabs.remove(tab.id);
        }
        return 0;
      })()`);
    async function fresh() {
      await leave_container();
      await chrome(`(async () => { const w = ${W}; w.gBrowser.selectedTab = w.gBrowser.tabs[0]; w.gBrowser.clearMultiSelectedTabs(); w.gBrowser.tabs[0].focus(); w.gBrowser.tabContainer.ariaFocusedItem = w.gBrowser.tabs[0]; })()`);
      await explain(poll_until("the first tab to take the focus", async () => {
        const now = await strip();
        return now.active === 0 && now.focused === 0;
      }));
    }
  
    await setup("turn the module on, make a container with a container key, open three pages and turn the strip vertical", async () => {
      await steps.turn_on_module();
      await open_page("page", "p56c_a", { new_tab: false });
      for (const page of ["p56c_b", "p56c_c"]) await open_page("page", page, { new_tab: true });
      await chrome(`(async () => { Services.prefs.setBoolPref("sidebar.verticalTabs", true); })()`);
      on_teardown(turn_vertical_tabs_off);
      await poll_until("the strip to turn vertical", () => chrome(`(async () => ${W}.gBrowser.tabContainer.verticalMode === true)()`));
      const made = await in_background(`browser.contextualIdentities.create({ name: ${JSON.stringify(CONTAINER)}, color: "orange", icon: "briefcase" }).then((identity) => identity.cookieStoreId)`);
      on_teardown(() => in_background(`browser.contextualIdentities.remove(${JSON.stringify(made)}).then(() => true)`));
      const dir = config_copy();
      const keymap_file = join(dir, "keymap.toml");
      let text = "";
      try {
        text = readFileSync(keymap_file, "utf8");
      } catch {
        // The base config has no keymap file.
      }
      writeFileSync(keymap_file, `${text}\n[container_keys]\nw = "${CONTAINER}"\n`);
      await load_config_dir(dir);
      await poll_until("the state to name the c group", async () => {
        const state = await session_value(STATE_KEY);
        return (state?.sidebar_groups ?? []).includes("c");
      }, { timeout_ms: 8000 });
    });
  
    // Removing a container closes the tabs in it, so the case leaves it before the piece ends.
    await run_case("c in the strip makes the focused tab the active one, and c then w reopens it in the container", async () => {
      await fresh();
      try {
      await press_keys("j");
      await explain(poll_until("j to move the strip's focus", async () => (await strip()).focused === 1));
      await press_keys("c");
      await explain(poll_until("c to make the focused tab the active one", async () => (await strip()).active === 1));
      await press_keys("w");
      await explain(poll_until("w to reopen the tab in the container", async () => {
        const now = await strip();
        return now.in_container[1] === true && now.count === 3 && now.urls[1] !== "about:blank";
      }, { timeout_ms: 5000 }));
    } finally {
      await leave_container();
    }
  });
}
