// Container keys in the vertical tab strip, with real keys: c makes the focused tab the active one and walks the group, so c then a container key reopens that tab in the container. Escape puts the old active tab back. In a range, c and the container key reopen every tab of the range in order.
// The keys come from a config with container_keys, as in a real run: the compiler makes c<k> in normal mode and in the range, and the state names c as a group.
import { module_steps } from "./browser_module_steps.mjs";
import { evaluate_in_background } from "./rdp.mjs";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const areas = ["keys", "tabs"];

const W = `Services.wm.getMostRecentWindow("navigator:browser")`;
const STATE_KEY = "desertfox_browser_module_state";
const CONTAINER = "P56Work";

export async function run_cases(context) {
  const { run_case, setup, expect, poll_until, press_keys, open_page, on_teardown, rdp, extension_id, config_copy, load_config_dir } = context;
  const steps = module_steps(context);
  const { chrome, session_value, module_status } = steps;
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
    on_teardown(() => chrome(`(async () => Services.prefs.clearUserPref("sidebar.verticalTabs"))()`));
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
    await poll_until("the state to name the c group and the range row", async () => {
      const state = await session_value(STATE_KEY);
      return (state?.sidebar_groups ?? []).includes("c") && (state?.tab_range_keys ?? []).some((row) => row.keys.join(" ") === "c w");
    }, { timeout_ms: 8000 });
  });

  await run_case("c in the strip makes the focused tab the active one, and c then w reopens it in the container", async () => {
    await fresh();
    await press_keys("j");
    await explain(poll_until("j to move the strip's focus", async () => (await strip()).focused === 1));
    await press_keys("c");
    await explain(poll_until("c to make the focused tab the active one", async () => (await strip()).active === 1));
    await press_keys("w");
    await explain(poll_until("w to reopen the tab in the container", async () => {
      const now = await strip();
      return now.in_container[1] === true && now.count === 3 && now.urls[1] !== "about:blank";
    }, { timeout_ms: 5000 }));
  });

  await run_case("Escape after c puts the old active tab back", async () => {
    await fresh();
    await press_keys("j");
    await explain(poll_until("j to move the strip's focus", async () => (await strip()).focused === 1));
    await press_keys("c");
    await explain(poll_until("c to make the focused tab the active one", async () => (await strip()).active === 1));
    await press_keys("-k", "Escape");
    await explain(poll_until("Escape to put the old active tab back", async () => (await strip()).active === 0));
  });

  await run_case("a range reopens its tabs in the container in order, keeps the active tab active and leaves a tab outside the range", async () => {
    await fresh();
    await poll_until("the source tabs to hold real addresses", async () => (await strip()).urls.every((url) => url !== "about:blank"));
    const before = await strip();
    await press_keys("v");
    await press_keys("j");
    await explain(poll_until("the range to hold two tabs", async () => (await chrome(`(async () => ${W}.gBrowser.selectedTabs.length)()`)) === 2));
    await press_keys("c", "w");
    // A reopened background tab reports about:blank until its load commits, so the wait covers the addresses too.
    await explain(poll_until(`the range to reopen in the container with the addresses in order ${JSON.stringify(before.urls)}`, async () => {
      const now = await strip();
      return now.count === before.count && now.in_container[0] && now.in_container[1] && JSON.stringify(now.urls) === JSON.stringify(before.urls);
    }, { timeout_ms: 8000 }));
    const after = await strip();
    expect(!after.in_container[2], `the tab outside the range moved: ${JSON.stringify(after)}`);
    expect(after.active === 0, `the active tab changed: ${JSON.stringify(after)}`);
  });

  // Removing a container closes the tabs in it, so the strip leaves it first.
  await run_case("the strip leaves the container before the piece ends", async () => {
    await leave_container();
    await fresh();
    await press_keys("-k", "Escape");
    await explain(poll_until("Escape to give the focus back to the page", () => chrome(`(async () => { const w = ${W}; return w.document.activeElement === w.gBrowser.selectedBrowser; })()`)));
  });
}
