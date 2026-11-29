// Marks in the vertical tab strip, with real keys: Space marks the focused tab in Firefox's own tab selection, J and K move the focused tab or the marked tabs and the focus follows, the first Escape clears the marks, and a tab key such as d acts on the marked set with no range.
import { module_steps } from "./browser_module_steps.mjs";

export const areas = ["keys", "tabs"];

const W = `Services.wm.getMostRecentWindow("navigator:browser")`;
const STATE_KEY = "desertfox_browser_module_state";

export async function run_cases(context) {
  const { run_case, setup, expect, poll_until, press_keys, open_page, on_teardown } = context;
  const steps = module_steps(context);
  const { chrome, session_value, module_status } = steps;

  // The strip by the names the setup gave each tab (a to e), in strip order: the order, the active tab, the marked tabs, the tab with the strip's focus, and what holds the window's focus.
  const strip = () =>
    chrome(`(async () => {
      const w = ${W};
      const tabs = [...w.gBrowser.tabs];
      const name = (tab) => tab?.dfname ?? null;
      return { order: tabs.map(name), active: name(w.gBrowser.selectedTab), marked: tabs.filter((tab) => tab.multiselected && !tab.selected).map(name), focused: name(w.gBrowser.tabContainer.ariaFocusedItem), window: w.document.commandDispatcher.focusedElement?.localName ?? null };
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
    await expect_now("the strip to be fresh", (now) => same(now.order, order) && now.active === order[0] && now.marked.length === 0 && now.focused === focus_on && /^tab/.test(now.window ?? ""));
  }

  await setup("turn the module on, open five pages, name the tabs and turn the strip vertical", async () => {
    await steps.turn_on_module();
    expect((await module_status()).features.includes("desertfox-sidebar.js"), `the sidebar feature is not loaded: ${JSON.stringify(await module_status())}`);
    await open_page("page", "p56m_a", { new_tab: false });
    for (const page of ["p56m_b", "p56m_c", "p56m_d", "p56m_e"]) await open_page("page", page, { new_tab: true });
    await chrome(`(async () => { const w = ${W}; [...w.gBrowser.tabs].forEach((tab, index) => (tab.dfname = "abcde"[index])); Services.prefs.setBoolPref("sidebar.verticalTabs", true); })()`);
    on_teardown(() => chrome(`(async () => Services.prefs.clearUserPref("sidebar.verticalTabs"))()`));
    on_teardown(() => chrome(`(async () => { ${W}.gBrowser.clearMultiSelectedTabs(); })()`));
    await poll_until("the strip to turn vertical", () => chrome(`(async () => ${W}.gBrowser.tabContainer.verticalMode === true)()`));
    await poll_until("the state to carry the mark rows", async () => {
      const state = await session_value(STATE_KEY);
      return ["sidebar.mark", "sidebar.move_down", "sidebar.move_up"].every((id) => (state?.sidebar_keys ?? []).some((row) => row.id === id));
    }, { timeout_ms: 5000 });
  });

  await run_case("Space marks the focused tab and a second Space takes the mark off, and Space on the active tab does nothing", async () => {
    await fresh();
    await press_keys("j");
    await expect_now("j to move the strip's focus", (now) => now.focused === "b");
    await press_keys("-k", "space");
    await expect_now("Space to mark the tab", (now) => same(now.marked, ["b"]));
    await press_keys("j");
    await press_keys("-k", "space");
    await expect_now("a second Space to mark another tab", (now) => same(now.marked, ["b", "c"]));
    await press_keys("k");
    await press_keys("-k", "space");
    await expect_now("Space to unmark the tab", (now) => same(now.marked, ["c"]));
    await press_keys("k");
    await press_keys("-k", "space");
    const now = await strip();
    expect(now.active === "a" && same(now.marked, ["c"]), `Space on the active tab changed the marks or the active tab: ${JSON.stringify(now)}`);
    expect(/^tab/.test(now.window ?? ""), `Space took the focus out of the strip: ${JSON.stringify(now)}`);
  });

  await run_case("J and K move the focused tab one place and the focus follows it, and the ends stop the move", async () => {
    await fresh(["a", "b", "c", "d", "e"], "b");
    await press_keys("J");
    await expect_now("J to move b down", (now) => same(now.order, ["a", "c", "b", "d", "e"]) && now.focused === "b");
    await press_keys("K");
    await press_keys("K");
    await expect_now("K to move b up to the start", (now) => same(now.order, ["b", "a", "c", "d", "e"]) && now.focused === "b");
    await press_keys("K");
    const now = await strip();
    expect(same(now.order, ["b", "a", "c", "d", "e"]) && now.focused === "b" && now.active === "a", `K at the start changed the strip: ${JSON.stringify(now)}`);
  });

  await run_case("J and K move every marked tab one place and keep the gaps, and Escape clears the marks first", async () => {
    await fresh(["a", "b", "c", "d", "e"], "a");
    await press_keys("j");
    await press_keys("j");
    await press_keys("-k", "space");
    await expect_now("Space to mark c", (now) => same(now.marked, ["c"]));
    await press_keys("J");
    await expect_now("J to move the active a and the marked c down", (now) => same(now.order, ["b", "a", "d", "c", "e"]));
    await press_keys("J");
    await expect_now("a second J to move them again", (now) => same(now.order, ["b", "d", "a", "e", "c"]));
    await press_keys("J");
    await press_keys("K");
    await expect_now("K to move them back up, since c at the end stopped J", (now) => same(now.order, ["b", "a", "d", "c", "e"]));
    await press_keys("-k", "Escape");
    await expect_now("the first Escape to clear the marks", (now) => now.marked.length === 0 && /^tab/.test(now.window ?? ""));
    await press_keys("-k", "Escape");
    await explain(poll_until("the second Escape to leave the strip", async () => !/^tab/.test((await strip()).window ?? "tab")));
  });

  await run_case("a v range with marks takes both, and Escape ends the range and the marks", async () => {
    await fresh(["a", "b", "c", "d", "e"], "b");
    await press_keys("-k", "space");
    await expect_now("Space to mark b", (now) => same(now.marked, ["b"]));
    await press_keys("j");
    await press_keys("j");
    await expect_now("j to move to d", (now) => now.focused === "d");
    await press_keys("v");
    await expect_now("v to start the range at d with the marks put back", (now) => now.active === "d" && same(now.marked, ["a", "b"]));
    await press_keys("j");
    await expect_now("j to extend the range to e and keep the marks", (now) => same(now.marked, ["a", "b", "e"]));
    await press_keys("-k", "Escape");
    await expect_now("Escape to end the range and the marks", (now) => now.marked.length === 0);
  });

  await run_case("d closes the marked set, the active tab among it, with no range, and a plain d closes the focused tab", async () => {
    await fresh(["a", "b", "c", "d", "e"], "b");
    await press_keys("-k", "space");
    await expect_now("Space to mark b", (now) => same(now.marked, ["b"]));
    await press_keys("j");
    await expect_now("j to move to c", (now) => now.focused === "c");
    await press_keys("j");
    await expect_now("j to move to d", (now) => now.focused === "d");
    await press_keys("-k", "space");
    await expect_now("two marks", (now) => same(now.marked, ["b", "d"]));
    await press_keys("d");
    await expect_now("d to close the marked tabs and the active one", (now) => same(now.order, ["c", "e"]));
    await expect_now("the action to end the marks", (now) => now.marked.length === 0);
    await fresh(["c", "e"], "e");
    await press_keys("d");
    await expect_now("d with no marks to close the focused tab", (now) => same(now.order, ["c"]));
  });
}
