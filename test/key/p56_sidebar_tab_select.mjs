// Selection in the vertical tab strip, with real keys, for what Firefox's own code does: d copies a pinned, a grouped and a split view tab where Firefox puts the copy, and d in a private window copies into that window.
import { module_steps } from "./browser_module_steps.mjs";

export const areas = ["keys", "tabs"];

const W = `Services.wm.getMostRecentWindow("navigator:browser")`;
const STATE_KEY = "desertfox_browser_module_state";

export async function run_cases(context) {
  const { run_case, setup, expect, poll_until, press_keys, open_page, on_teardown, sleep } = context;
  const steps = module_steps(context);
  const { chrome, turn_vertical_tabs_off, session_value, module_status } = steps;

  // The strip by the names the setup gave each tab (a to e), in strip order: the order, the active tab, the selected tabs, the tab with the strip's focus, and what holds the window's focus.
  const strip = () =>
    chrome(`(async () => {
      const w = ${W};
      const tabs = [...w.gBrowser.tabs];
      const name = (tab) => tab?.dfname ?? null;
      return { order: tabs.map(name), active: name(w.gBrowser.selectedTab), selected_tabs: tabs.filter((tab) => tab.multiselected && !tab.selected).map(name), focused: name(w.gBrowser.tabContainer.ariaFocusedItem), window: w.document.commandDispatcher.focusedElement?.localName ?? null };
    })()`);
  const explain = async (wait) => {
    try {
      return await wait;
    } catch (error) {
      throw new Error(`${error.message}: ${JSON.stringify({ strip: await strip(), status: await module_status() })}`);
    }
  };
  const expect_now = (what, check) => explain(poll_until(what, async () => check(await strip()), { timeout_ms: 5000 }));
  const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);

  // The names in the first order, the first tab active alone with the strip's focus on `focus_on` and the window's focus on the strip.
  async function fresh(order = ["a", "b", "c", "d", "e"], focus_on = "a") {
    await chrome(`(async () => {
      const w = ${W};
      const by_name = (name) => [...w.gBrowser.tabs].find((tab) => tab.dfname === name);
      w.gBrowser.selectedTab = w.gBrowser.tabs[0];
      w.gBrowser.clearMultiSelectedTabs();
      ${JSON.stringify(order)}.forEach((name, index) => w.gBrowser.moveTabTo(by_name(name), { tabIndex: index }));
      await new Promise((resolve) => setTimeout(resolve, 200));
      w.gBrowser.selectedTab = by_name(${JSON.stringify(order[0])});
      w.focus();
      w.gBrowser.selectedTab.focus();
      w.gBrowser.tabContainer.ariaFocusedItem = by_name(${JSON.stringify(focus_on)});
    })()`);
    await expect_now("the strip to be fresh", (now) => same(now.order, order) && now.active === order[0] && now.selected_tabs.length === 0 && now.focused === focus_on && /^tab/.test(now.window ?? ""));
  }

  await setup("turn the module on, open five pages, name the tabs and turn the strip vertical", async () => {
    await steps.turn_on_module();
    expect((await module_status()).features.includes("desertfox-sidebar.js"), `the sidebar feature is not loaded: ${JSON.stringify(await module_status())}`);
    await open_page("page", "p56m_a", { new_tab: false });
    for (const page of ["p56m_b", "p56m_c", "p56m_d", "p56m_e"]) await open_page("page", page, { new_tab: true });
    await chrome(`(async () => { const w = ${W}; [...w.gBrowser.tabs].forEach((tab, index) => (tab.dfname = "abcde"[index])); Services.prefs.setBoolPref("sidebar.verticalTabs", true); })()`);
    on_teardown(async () => {
      await chrome(`(async () => ${W}.gBrowser.clearMultiSelectedTabs())()`);
      await turn_vertical_tabs_off();
    });
    await poll_until("the strip to turn vertical", () => chrome(`(async () => ${W}.gBrowser.tabContainer.verticalMode === true)()`));
    await poll_until("the state to carry the select rows", async () => {
      const state = await session_value(STATE_KEY);
      return ["sidebar.select", "sidebar.move_down", "sidebar.move_up", "sidebar.drop"].every((id) => (state?.sidebar_keys ?? []).some((row) => row.id === id));
    }, { timeout_ms: 5000 });
  });

  // The copies carry no name, so they read as null in the order.
  const drop_copies = () => chrome(`(async () => { const w = ${W}; for (const tab of [...w.gBrowser.tabs]) if (tab.dfname === undefined) w.gBrowser.removeTab(tab); })()`);

  await run_case("d copies a pinned tab unpinned after the pinned tabs, a grouped tab into its group right after it, and a tab of a split view after the split", async () => {
    on_teardown(drop_copies);
    await fresh(["a", "b", "c", "d", "e"], "a");
    await chrome(`(async () => {
      const w = ${W};
      const by_name = (name) => [...w.gBrowser.tabs].find((tab) => tab.dfname === name);
      w.gBrowser.pinTab(by_name("a"));
      w.gBrowser.addTabGroup([by_name("b"), by_name("c")], { label: "D1" });
      w.gBrowser.addTabSplitView([by_name("d"), by_name("e")]);
      w.gBrowser.selectedTab = by_name("a");
      w.gBrowser.selectedTab.focus();
    })()`);
    const cleanup = () => chrome(`(async () => { const w = ${W}; for (const tab of [...w.gBrowser.tabs]) tab.splitview?.unsplitTabs(); for (const group of [...w.gBrowser.tabGroups]) group.ungroupTabs(); for (const tab of [...w.gBrowser.tabs]) if (tab.pinned) w.gBrowser.unpinTab(tab); })()`);
    on_teardown(cleanup);
    const layout = () => chrome(`(async () => { const w = ${W}; return [...w.gBrowser.tabs].map((tab) => (tab.dfname ?? "copy") + (tab.pinned ? "^" : "") + (tab.group ? "@" + tab.group.label : "") + (tab.splitview ? "|" : "")); })()`);
    const focus_on = (name) => chrome(`(async () => { const w = ${W}; w.gBrowser.tabContainer.ariaFocusedItem = [...w.gBrowser.tabs].find((tab) => tab.dfname === ${JSON.stringify(name)}); })()`);
    const expect_layout = (what, wanted) => explain(poll_until(what, async () => same(await layout(), wanted), { timeout_ms: 5000 }).catch(async (error) => {
      throw new Error(`${error.message}: ${JSON.stringify(await layout())}`);
    }));
    await expect_layout("the pinned tab, the group and the split", ["a^", "b@D1", "c@D1", "d|", "e|"]);
    await focus_on("a");
    await press_keys("d");
    await expect_layout("d to copy the pinned tab unpinned after it", ["a^", "copy", "b@D1", "c@D1", "d|", "e|"]);
    await drop_copies();
    await focus_on("b");
    await press_keys("d");
    await expect_layout("d to copy the grouped tab into its group", ["a^", "b@D1", "copy@D1", "c@D1", "d|", "e|"]);
    await drop_copies();
    await focus_on("d");
    await press_keys("d");
    await expect_layout("d to copy the split's tab after the split", ["a^", "b@D1", "c@D1", "d|", "e|", "copy"]);
    const active = await chrome(`(async () => ${W}.gBrowser.selectedTab.dfname)()`);
    expect(active === "a", `d switched to ${active}`);
    await drop_copies();
    await cleanup();
  });

  await run_case("3J and 3K move the focused tab that many places, across a group edge, and stop at the pinned edge, the group edge and the last place, with the focus on the moved row", async () => {
    await fresh(["a", "d", "e", "b", "c"], "d");
    await chrome(`(async () => {
      const w = ${W};
      const by_name = (name) => [...w.gBrowser.tabs].find((tab) => tab.dfname === name);
      w.gBrowser.pinTab(by_name("a"));
      w.gBrowser.addTabGroup([by_name("b"), by_name("c")], { label: "C1" });
      w.gBrowser.selectedTab = by_name("a");
      w.gBrowser.selectedTab.focus();
      w.gBrowser.tabContainer.ariaFocusedItem = by_name("d");
    })()`);
    on_teardown(() => chrome(`(async () => { const w = ${W}; for (const group of [...w.gBrowser.tabGroups]) group.ungroupTabs(); for (const tab of [...w.gBrowser.tabs]) if (tab.pinned) w.gBrowser.unpinTab(tab); })()`));
    const focus_on = (name) => chrome(`(async () => { const w = ${W}; w.gBrowser.tabContainer.ariaFocusedItem = [...w.gBrowser.tabs].find((tab) => tab.dfname === ${JSON.stringify(name)}); })()`);
    const expect_order = (what, order, focused) => expect_now(what, (now) => same(now.order, order) && now.focused === focused && now.active === "a" && now.selected_tabs.length === 0);
    await expect_order("the pinned tab, d, e and the group", ["a", "d", "e", "b", "c"], "d");

    await press_keys("3", "J");
    await expect_order("3J to move d past e and the group, and stop at the last place", ["a", "e", "b", "c", "d"], "d");
    await focus_on("b");
    await press_keys("3", "K");
    await sleep(300);
    await expect_order("3K at the group's first tab to move nothing", ["a", "e", "b", "c", "d"], "b");
    await focus_on("c");
    await press_keys("3", "J");
    await sleep(300);
    await expect_order("3J at the group's last tab to move nothing", ["a", "e", "b", "c", "d"], "c");
    await focus_on("e");
    await press_keys("3", "K");
    await sleep(300);
    await expect_order("3K at the pinned edge to move nothing", ["a", "e", "b", "c", "d"], "e");
    await focus_on("d");
    await press_keys("3", "K");
    await expect_order("3K to move d over the group and e and stop at the pinned edge", ["a", "d", "e", "b", "c"], "d");
  });

  await run_case("in a private window d copies the focused tab into that window, private", async () => {
    const EXTENSION_ID = "desertfox@uhs-robert";
    const private_access = () => chrome(`(async () => WebExtensionPolicy.getByID("${EXTENSION_ID}").privateBrowsingAllowed)()`);
    const set_private_access = (allowed) =>
      chrome(`(async () => {
        const { ExtensionPermissions } = ChromeUtils.importESModule("resource://gre/modules/ExtensionPermissions.sys.mjs");
        const { extension } = WebExtensionPolicy.getByID("${EXTENSION_ID}");
        const change = { permissions: ["internal:privateBrowsingAllowed"], origins: [] };
        await (${allowed} ? ExtensionPermissions.add("${EXTENSION_ID}", change, extension) : ExtensionPermissions.remove("${EXTENSION_ID}", change, extension));
      })()`);
    const access_before = await private_access();
    on_teardown(() => set_private_access(access_before));
    on_teardown(() => steps.close_private_windows({ focus_main: true }));
    await set_private_access(true);
    await poll_until("DesertFox to gain private window access", async () => (await private_access()) === true);
    await chrome(`(async () => {
      const w = ${W}.OpenBrowserWindow({ private: true });
      await new Promise((resolve) => Services.obs.addObserver(function seen(subject) { if (subject === w) { Services.obs.removeObserver(seen, "browser-delayed-startup-finished"); resolve(); } }, "browser-delayed-startup-finished"));
    })()`);
    const private_strip = () => chrome(`(async () => { const { PrivateBrowsingUtils } = ChromeUtils.importESModule("resource://gre/modules/PrivateBrowsingUtils.sys.mjs"); const w = ${W}; return { private: PrivateBrowsingUtils.isWindowPrivate(w), count: w.gBrowser.tabs.length, vertical: w.gBrowser.tabContainer.verticalMode, all_private: w.gBrowser.tabs.every((tab) => PrivateBrowsingUtils.isBrowserPrivate(tab.linkedBrowser)), focus: w.document.commandDispatcher.focusedElement?.localName ?? null }; })()`);
    await poll_until("the private window with a vertical strip", async () => {
      const now = await private_strip();
      return now.private && now.vertical && now.count === 1;
    }, { timeout_ms: 10000 });
    await chrome(`(async () => { const w = ${W}; w.focus(); w.gBrowser.selectedTab.focus(); w.gBrowser.tabContainer.ariaFocusedItem = w.gBrowser.selectedTab; })()`);
    await poll_until("the private strip to take the focus", async () => (await private_strip()).focus === "tab");
    await press_keys("d");
    await explain(poll_until("d to copy the private tab", async () => {
      const now = await private_strip();
      return now.private && now.count === 2 && now.all_private;
    }, { timeout_ms: 5000 }).catch(async (error) => {
      throw new Error(`${error.message}: ${JSON.stringify(await private_strip())}`);
    }));
    await steps.close_private_windows({ focus_main: true });
  });
}