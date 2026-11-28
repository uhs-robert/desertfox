// The tab range in the vertical tab strip, with real keys: v makes the focused tab the active one and starts the range there. j, k and G extend it through the extension's range commands, an action key acts on the range and ends it, and Escape or a key off the range table ends it.
// Firefox's multiselection is the display. The strip keeps the focus throughout.
import { module_steps } from "./browser_module_steps.mjs";

export const areas = ["keys", "tabs"];

const W = `Services.wm.getMostRecentWindow("navigator:browser")`;
const STATE_KEY = "desertfox_browser_module_state";
const HELPERS = `
  const w = ${W};
  const name = (n) => n ? n.localName + (n.id ? "#" + n.id : "") : null;
`;

export async function run_cases(context) {
  const { run_case, setup, expect, poll_until, press_keys, open_page, on_teardown } = context;
  const steps = module_steps(context);
  const { chrome, session_value, module_status } = steps;

  // The strip as indexes into gBrowser.tabs: the active tab, the selected ones, the one with the strip's focus, and what holds the window's focus.
  const strip = () =>
    chrome(`(async () => { ${HELPERS}
      const tabs = w.gBrowser.tabs;
      const strip = w.gBrowser.tabContainer;
      return { active: tabs.indexOf(w.gBrowser.selectedTab), selected: tabs.filter((tab) => tab.multiselected || tab.selected).map((tab) => tabs.indexOf(tab)), focused: tabs.indexOf(strip.ariaFocusedItem), pinned: tabs.filter((tab) => tab.pinned).length, count: tabs.length, window: name(w.document.commandDispatcher.focusedElement) };
    })()`);
  const explain = async (wait) => {
    try {
      return await wait;
    } catch (error) {
      throw new Error(`${error.message}: ${JSON.stringify({ strip: await strip(), status: await module_status() })}`);
    }
  };
  const expect_selected = (wanted, what) => explain(poll_until(what, async () => JSON.stringify((await strip()).selected) === JSON.stringify(wanted), { timeout_ms: 5000 }));

  // The first tab active alone and holding the focus, nothing pinned. The strip's own focus stays where the last case left it unless it is set too.
  async function fresh() {
    await chrome(`(async () => { const w = ${W}; for (const tab of [...w.gBrowser.tabs]) if (tab.pinned) w.gBrowser.unpinTab(tab); w.gBrowser.selectedTab = w.gBrowser.tabs[0]; w.gBrowser.clearMultiSelectedTabs(); await new Promise((resolve) => setTimeout(resolve, 200)); w.focus(); w.gBrowser.selectedTab.focus(); w.gBrowser.tabContainer.ariaFocusedItem = w.gBrowser.selectedTab; })()`);
    await explain(poll_until("the first tab to take the focus", async () => {
      const now = await strip();
      return now.active === 0 && now.focused === 0 && now.selected.length === 1 && /^tab/.test(now.window ?? "");
    }));
  }

  // j as a plain sidebar key: the strip's focus moves one tab on.
  async function focus_moves(from) {
    await press_keys("j");
    await explain(poll_until("j to move the strip's focus", async () => (await strip()).focused === from + 1));
  }

  await setup("turn the module on, open five pages and turn the strip vertical", async () => {
    await steps.turn_on_module();
    expect((await module_status()).features.includes("desertfox-sidebar.js"), `the sidebar feature is not loaded: ${JSON.stringify(await module_status())}`);
    await open_page("page", "p56r_a", { new_tab: false });
    for (const page of ["p56r_b", "p56r_c", "p56r_d", "p56r_e"]) await open_page("page", page, { new_tab: true });
    await chrome(`(async () => { Services.prefs.setBoolPref("sidebar.verticalTabs", true); })()`);
    on_teardown(() => chrome(`(async () => Services.prefs.clearUserPref("sidebar.verticalTabs"))()`));
    on_teardown(() => chrome(`(async () => { const w = ${W}; for (const tab of [...w.gBrowser.tabs]) if (tab.pinned) w.gBrowser.unpinTab(tab); w.gBrowser.clearMultiSelectedTabs(); })()`));
    await poll_until("the strip to turn vertical", () => chrome(`(async () => ${W}.gBrowser.tabContainer.verticalMode === true)()`));
    await poll_until("the state to carry the range table and v", async () => {
      const state = await session_value(STATE_KEY);
      return (state?.tab_range_keys?.length ?? 0) > 0 && (state?.sidebar_keys ?? []).some((row) => row.id === "sidebar.visual");
    }, { timeout_ms: 5000 });
  });

  await run_case("v selects the focused tab and starts the range there, j, k and G extend it, and p pins the range and ends it", async () => {
    await fresh();
    await focus_moves(0);
    await press_keys("v");
    await explain(poll_until("v to make the focused tab the active one", async () => (await strip()).active === 1));
    await press_keys("j");
    await expect_selected([1, 2], "j to extend the range to the next tab");
    await press_keys("j");
    await expect_selected([1, 2, 3], "a second j to extend the range");
    await press_keys("k");
    await expect_selected([1, 2], "k to shrink the range");
    await press_keys("G");
    await expect_selected([1, 2, 3, 4], "G to extend the range to the last tab");
    const before = await strip();
    expect(before.focused === 1 && /^tab/.test(before.window ?? ""), `the strip lost the focus or moved it: ${JSON.stringify(before)}`);
    await press_keys("p");
    await explain(poll_until("p to pin the range", async () => (await strip()).pinned === 4, { timeout_ms: 5000 }));
    await explain(poll_until("the action to end the range", async () => (await strip()).selected.length === 1, { timeout_ms: 5000 }));
  });

  await run_case("Escape ends the range and keeps the focus in the strip, and j then moves the strip's focus", async () => {
    await fresh();
    await press_keys("v");
    await press_keys("j");
    await expect_selected([0, 1], "j to extend the range");
    await press_keys("-k", "Escape");
    await expect_selected([0], "Escape to end the range");
    const now = await strip();
    expect(/^tab/.test(now.window ?? ""), `Escape took the focus out of the strip: ${JSON.stringify(now)}`);
    await focus_moves(now.focused);
  });

  await run_case("a key off the range table ends the range, and d closes the range", async () => {
    await fresh();
    await press_keys("v");
    await press_keys("j");
    await expect_selected([0, 1], "j to extend the range");
    // l unfolds a group in the strip and is no key of the range.
    await press_keys("l");
    await expect_selected([0], "a key off the table to end the range");
    await fresh();
    const { count } = await strip();
    await press_keys("v");
    await press_keys("j");
    await expect_selected([0, 1], "j to extend the range");
    await press_keys("d");
    await explain(poll_until("d to close the two tabs of the range", async () => (await strip()).count === count - 2, { timeout_ms: 5000 }));
  });
}
