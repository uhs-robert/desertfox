// Container keys in the vertical tab strip, with real keys: c makes the focused tab the active one and walks the group, so c then a container key reopens that tab in the container. Escape puts the old active tab back. In a range, c and the container key reopen every tab of the range in order.
// The rows come from the config in a real run, so the setup writes two key edits (a normal key and a range key, which ends the range itself after an action) through the settings page and removes them at the end.
import { module_steps } from "./browser_module_steps.mjs";
import { evaluate_in_background } from "./rdp.mjs";

export const areas = ["keys", "tabs"];

const W = `Services.wm.getMostRecentWindow("navigator:browser")`;
const STATE_KEY = "desertfox_browser_module_state";
const CONTAINER = "P56Work";

export async function run_cases(context) {
  const { run_case, setup, expect, poll_until, press_keys, open_page, on_teardown, rdp, extension_id } = context;
  const steps = module_steps(context);
  const { chrome, session_value, module_status } = steps;
  const in_background = (code) => evaluate_in_background(rdp, extension_id, code);
  const view = `(browser.extension.getViews({ type: "tab" }).find((candidate) => candidate.location.pathname === "/home.html" && candidate.location.hash === "#/settings"))`;
  const in_page = (code) => evaluate_in_background(rdp, extension_id, `(() => { const view = ${view}; ${code} })()`);
  const edit = (mode, keys, action, text) => in_page(`return view.browser.runtime.sendMessage({ type: "change_keymap", mode: ${JSON.stringify(mode)}, keys: ${JSON.stringify(keys)}, action: ${JSON.stringify(action)}${text === undefined ? "" : `, text: ${JSON.stringify(text)}`} });`);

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
  async function fresh() {
    await chrome(`(async () => { const w = ${W}; w.gBrowser.selectedTab = w.gBrowser.tabs[0]; w.gBrowser.clearMultiSelectedTabs(); w.gBrowser.tabs[0].focus(); w.gBrowser.tabContainer.ariaFocusedItem = w.gBrowser.tabs[0]; })()`);
    await explain(poll_until("the first tab to take the focus", async () => {
      const now = await strip();
      return now.active === 0 && now.focused === 0;
    }));
  }

  await setup("turn the module on, make a container and its keys, open three pages and turn the strip vertical", async () => {
    await steps.turn_on_module();
    await open_page("page", "p56c_a", { new_tab: false });
    for (const page of ["p56c_b", "p56c_c"]) await open_page("page", page, { new_tab: true });
    await chrome(`(async () => { Services.prefs.setBoolPref("sidebar.verticalTabs", true); })()`);
    on_teardown(() => chrome(`(async () => Services.prefs.clearUserPref("sidebar.verticalTabs"))()`));
    await poll_until("the strip to turn vertical", () => chrome(`(async () => ${W}.gBrowser.tabContainer.verticalMode === true)()`));
    const made = await in_background(`browser.contextualIdentities.create({ name: ${JSON.stringify(CONTAINER)}, color: "orange", icon: "briefcase" }).then((identity) => identity.cookieStoreId)`);
    on_teardown(() => in_background(`browser.contextualIdentities.remove(${JSON.stringify(made)}).then(() => true)`));
    await in_background(`browser.tabs.create({ url: browser.runtime.getURL("home.html#/settings"), active: true }).then(() => true)`);
    await poll_until("the settings page", () => in_page(`return !!view && view.document.querySelectorAll(".desertfox-keys-row").length > 20;`).catch(() => false), { timeout_ms: 10000 });
    on_teardown(async () => {
      await in_background(`(async () => { for (const tab of await browser.tabs.query({})) if (tab.url.includes("/home.html")) await browser.tabs.remove(tab.id); })()`);
    });
    const replies = [await edit("normal", "cw", "set", `tab.reopen_in_container ${CONTAINER}`), await edit("tab_visual", "cw", "set", `tab.act --reopen --container=${CONTAINER}`)];
    on_teardown(async () => {
      await in_background(`browser.tabs.create({ url: browser.runtime.getURL("home.html#/settings"), active: true }).then(() => true)`);
      await poll_until("the settings page", () => in_page(`return !!view && view.document.querySelectorAll(".desertfox-keys-row").length > 20;`).catch(() => false), { timeout_ms: 10000 });
      await edit("normal", "cw", "reset");
      await edit("tab_visual", "cw", "reset");
    });
    await in_background(`(async () => { for (const tab of await browser.tabs.query({})) if (tab.url.includes("/home.html")) await browser.tabs.remove(tab.id); })()`);
    try {
      await poll_until("the state to name the c group and the range row", async () => {
        const state = await session_value(STATE_KEY);
        return (state?.sidebar_groups ?? []).includes("c") && (state?.tab_range_keys ?? []).some((row) => row.keys.join(" ") === "c w");
      }, { timeout_ms: 8000 });
    } catch (error) {
      const state = await session_value(STATE_KEY);
      throw new Error(`${error.message}: ${JSON.stringify({ replies, groups: state?.sidebar_groups, rows: state?.tab_range_keys?.length })}`);
    }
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
      return now.in_container[1] === true && now.count === 3;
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

  await run_case("a range reopens each of its tabs in the container, once and in order", async () => {
    await fresh();
    const before = await strip();
    await press_keys("v");
    await press_keys("j");
    await press_keys("j");
    await explain(poll_until("the range to hold three tabs", async () => (await chrome(`(async () => ${W}.gBrowser.selectedTabs.length)()`)) === 3));
    await press_keys("c", "w");
    await explain(poll_until("the range to reopen in the container", async () => {
      const now = await strip();
      return now.count === before.count && now.in_container.every(Boolean);
    }, { timeout_ms: 8000 }));
    const after = await strip();
    expect(JSON.stringify(after.urls) === JSON.stringify(before.urls), `the order changed: ${JSON.stringify({ before: before.urls, after: after.urls })}`);
  });
}
