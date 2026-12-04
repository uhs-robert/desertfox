// Selection in the vertical tab strip, with real keys: Space selects the focused tab in Firefox's own tab selection, J and K move the focused tab or the selected tabs and the focus follows, the first Escape clears the selection, and a tab key such as x acts on the selected set with no range. d copies the focused tab or the selected set, and D does nothing.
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

  await run_case("Space selects the focused tab and a second Space takes it off, and Space on the active tab does nothing", async () => {
    await fresh();
    await press_keys("j");
    await expect_now("j to move the strip's focus", (now) => now.focused === "b");
    await press_keys("-k", "space");
    await expect_now("Space to select the tab", (now) => same(now.selected_tabs, ["b"]));
    await press_keys("j");
    await press_keys("-k", "space");
    await expect_now("a second Space to select another tab", (now) => same(now.selected_tabs, ["b", "c"]));
    await press_keys("k");
    await press_keys("-k", "space");
    await expect_now("Space to deselect the tab", (now) => same(now.selected_tabs, ["c"]));
    await press_keys("k");
    await press_keys("-k", "space");
    const now = await strip();
    expect(now.active === "a" && same(now.selected_tabs, ["c"]), `Space on the active tab changed the selection or the active tab: ${JSON.stringify(now)}`);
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

  await run_case("J and K move every selected tab one place and keep the gaps, and Escape clears the selection first", async () => {
    await fresh(["a", "b", "c", "d", "e"], "a");
    await press_keys("j");
    await press_keys("j");
    await press_keys("-k", "space");
    await expect_now("Space to select c", (now) => same(now.selected_tabs, ["c"]));
    await press_keys("J");
    await expect_now("J to move the active a and the selected c down", (now) => same(now.order, ["b", "a", "d", "c", "e"]));
    await press_keys("J");
    await expect_now("a second J to move them again", (now) => same(now.order, ["b", "d", "a", "e", "c"]));
    await press_keys("J");
    await press_keys("K");
    await expect_now("K to move them back up, since c at the end stopped J", (now) => same(now.order, ["b", "a", "d", "c", "e"]));
    await press_keys("-k", "Escape");
    await expect_now("the first Escape to clear the selection", (now) => now.selected_tabs.length === 0 && /^tab/.test(now.window ?? ""));
    await press_keys("-k", "Escape");
    await explain(poll_until("the second Escape to leave the strip", async () => !/^tab/.test((await strip()).window ?? "tab")));
  });

  await run_case("a v range with a selection takes both, and Escape ends the range and the selection", async () => {
    await fresh(["a", "b", "c", "d", "e"], "b");
    await press_keys("-k", "space");
    await expect_now("Space to select b", (now) => same(now.selected_tabs, ["b"]));
    await press_keys("j");
    await press_keys("j");
    await expect_now("j to move to d", (now) => now.focused === "d");
    await press_keys("v");
    await expect_now("v to start the range at d with the selection put back", (now) => now.active === "d" && same(now.selected_tabs, ["a", "b"]));
    await press_keys("j");
    await expect_now("j to extend the range to e and keep the selection", (now) => same(now.selected_tabs, ["a", "b", "e"]));
    await press_keys("-k", "Escape");
    await expect_now("Escape to end the range and the selection", (now) => now.selected_tabs.length === 0);
  });

  await run_case("with a pinned tab and real tab groups J and K stop at the pinned edge and at a group's edge, step over a group as a whole and never change a tab's group", async () => {
    // a is pinned, then b, an open group G1 of c and d, e, and a collapsed group G2 of f and g.
    await chrome(`(async () => {
      const w = ${W};
      const by_name = (name) => [...w.gBrowser.tabs].find((tab) => tab.dfname === name);
      for (const name of ["f", "g"]) {
        const tab = w.gBrowser.addTab("about:blank", { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
        tab.dfname = name;
      }
      w.gBrowser.selectedTab = by_name("a");
      w.gBrowser.clearMultiSelectedTabs();
      w.gBrowser.pinTab(by_name("a"));
      ["a", "b", "c", "d", "e", "f", "g"].forEach((name, index) => w.gBrowser.moveTabTo(by_name(name), { tabIndex: index }));
      w.gBrowser.addTabGroup([by_name("c"), by_name("d")], { label: "G1" });
      const closed = w.gBrowser.addTabGroup([by_name("f"), by_name("g")], { label: "G2" });
      w.gBrowser.moveTabBefore(by_name("e"), closed);
      closed.collapsed = true;
      await new Promise((resolve) => setTimeout(resolve, 300));
      w.focus();
      w.gBrowser.selectedTab.focus();
      w.gBrowser.tabContainer.ariaFocusedItem = by_name("b");
    })()`);
    const cleanup = () => chrome(`(async () => { const w = ${W}; for (const group of [...w.gBrowser.tabGroups]) group.ungroupTabs(); for (const tab of [...w.gBrowser.tabs]) if (tab.pinned) w.gBrowser.unpinTab(tab); for (const tab of [...w.gBrowser.tabs]) if (tab.dfname === "f" || tab.dfname === "g") w.gBrowser.removeTab(tab); })()`);
    try {
    // The tabs in strip order with each one's group label, and the tab holding the strip's focus.
    const layout = () =>
      chrome(`(async () => {
        const w = ${W};
        const tabs = [...w.gBrowser.tabs];
        return { order: tabs.map((tab) => tab.dfname + (tab.group ? "@" + tab.group.label : "")), pinned: tabs.filter((tab) => tab.pinned).map((tab) => tab.dfname), focused: w.gBrowser.tabContainer.ariaFocusedItem?.dfname ?? w.gBrowser.tabContainer.ariaFocusedItem?.group?.label ?? null, window: w.document.commandDispatcher.focusedElement?.localName ?? null };
      })()`);
    const expect_layout = (what, order) => explain(poll_until(what, async () => same((await layout()).order, order), { timeout_ms: 5000 }));
    const focus_on = (name) =>
      chrome(`(async () => { const w = ${W}; w.gBrowser.tabContainer.ariaFocusedItem = [...w.gBrowser.tabs].find((tab) => tab.dfname === ${JSON.stringify(name)}); })()`);
    const shown = await chrome(`(async () => {
      const w = ${W};
      const group = [...w.gBrowser.tabGroups].find((each) => each.label === "G2");
      const items = w.gBrowser.tabContainer.ariaFocusableItems;
      return { collapsed: group.collapsed, label: items.includes(group.labelElement), tabs: items.filter((item) => item.localName === "tab" && ["f", "g"].includes(item.dfname)).length };
    })()`);
    expect(shown.collapsed === true && shown.label === true && shown.tabs === 0, `G2 is not one row: ${JSON.stringify(shown)}`);
    const start = ["a", "b", "c@G1", "d@G1", "e", "f@G2", "g@G2"];
    expect((await layout()).window === "tab" && same((await layout()).order, start), `the layout is not as built: ${JSON.stringify(await layout())}`);
    // b sits under the pinned a: K stops at the pinned edge.
    await press_keys("K");
    await sleep(300);
    expect(same((await layout()).order, start), `K crossed the pinned edge: ${JSON.stringify(await layout())}`);
    await press_keys("J");
    await expect_layout("J to step b over the open group", ["a", "c@G1", "d@G1", "b", "e", "f@G2", "g@G2"]);
    await press_keys("J");
    await expect_layout("J to step b past e", ["a", "c@G1", "d@G1", "e", "b", "f@G2", "g@G2"]);
    await press_keys("J");
    await expect_layout("J to step b over the collapsed group as a whole", ["a", "c@G1", "d@G1", "e", "f@G2", "g@G2", "b"]);
    const end = (await layout()).order;
    await press_keys("J");
    await sleep(300);
    expect(same((await layout()).order, end), "J at the end of the strip moved the tab");
    await press_keys("K");
    await expect_layout("K to step b back over the collapsed group", ["a", "c@G1", "d@G1", "e", "b", "f@G2", "g@G2"]);
    // The edges of an open group: c is first and d last, so neither leaves it, and d and c swap inside it.
    await focus_on("c");
    await press_keys("K");
    await sleep(300);
    const after_k = (await layout()).order;
    expect(after_k.includes("c@G1") && after_k.includes("d@G1"), `K changed the group of the first tab of a group: ${JSON.stringify(after_k)}`);
    await focus_on("d");
    await press_keys("J");
    await sleep(300);
    const after_j = (await layout()).order;
    expect(after_j.includes("c@G1") && after_j.includes("d@G1") && after_j.includes("e"), `J changed the group of the last tab of a group: ${JSON.stringify(after_j)}`);
    await focus_on("d");
    await press_keys("K");
    await explain(poll_until("K to swap d above c inside the group", async () => {
      const order = (await layout()).order;
      return order.includes("d@G1") && order.includes("c@G1") && order.indexOf("d@G1") < order.indexOf("c@G1");
    }, { timeout_ms: 5000 }));
    const pinned = await layout();
    expect(same(pinned.pinned, ["a"]), `the pinned tabs changed: ${JSON.stringify(pinned)}`);
    } finally {
      await cleanup();
    }
  });

  await run_case("a key after w or b that the tab keys do not bind does nothing with a selection, so wx, wd and bx close and copy no tab and the selection stays", async () => {
    await fresh(["a", "b", "c", "d", "e"], "b");
    await press_keys("-k", "space");
    await press_keys("jj");
    await expect_now("j to move to d", (now) => now.focused === "d");
    await press_keys("-k", "space");
    await expect_now("two selected tabs", (now) => same(now.selected_tabs, ["b", "d"]));
    await press_keys("wx");
    await press_keys("wd");
    await press_keys("bx");
    await sleep(500);
    await expect_now("no tab closed and the selection kept", (now) => same(now.order, ["a", "b", "c", "d", "e"]) && same(now.selected_tabs, ["b", "d"]));
    await press_keys("-k", "Escape");
    await expect_now("Escape to clear the selection", (now) => now.selected_tabs.length === 0);
  });

  // The copies carry no name, so they read as null in the order.
  const drop_copies = () => chrome(`(async () => { const w = ${W}; for (const tab of [...w.gBrowser.tabs]) if (tab.dfname === undefined) w.gBrowser.removeTab(tab); })()`);

  await run_case("d copies the selected set and the active tab, each right after its tab, and a plain d copies the focused tab with no switch", async () => {
    on_teardown(drop_copies);
    await fresh(["a", "b", "c", "d", "e"], "b");
    await press_keys("-k", "space");
    await press_keys("jj");
    await expect_now("j to move to d", (now) => now.focused === "d");
    await press_keys("-k", "space");
    await expect_now("two selected tabs", (now) => same(now.selected_tabs, ["b", "d"]));
    await press_keys("d");
    await expect_now("d to copy a, b and d", (now) => same(now.order, ["a", null, "b", null, "c", "d", null, "e"]) && now.active === "a");
    await expect_now("the action to end the selection", (now) => now.selected_tabs.length === 0);
    await drop_copies();
    await fresh(["a", "b", "c", "d", "e"], "c");
    await press_keys("d");
    await expect_now("d with no selection to copy the focused tab", (now) => same(now.order, ["a", "b", "c", null, "d", "e"]) && now.active === "a" && now.focused === "c" && /^tab/.test(now.window ?? ""));
    await steps.hold_key("d");
    await sleep(600);
    await expect_now("a held d to copy once", (now) => same(now.order, ["a", "b", "c", null, null, "d", "e"]));
    await drop_copies();
  });

  await run_case("D does nothing with a selection or without, and never closes the active tab", async () => {
    await fresh(["a", "b", "c", "d", "e"], "c");
    await press_keys("D");
    await press_keys("-k", "space");
    await press_keys("D");
    await sleep(500);
    await expect_now("D to close and copy nothing", (now) => same(now.order, ["a", "b", "c", "d", "e"]) && now.active === "a" && same(now.selected_tabs, ["c"]));
    await press_keys("-k", "Escape");
  });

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

  // M drops the tabs selected with Space beside the focused row through the extension's `tab.act` move, so these cases cover the whole route: the key, the module's `tab_range.start` with the focused tab, the extension's side rule and Firefox's own move.
  await run_case("M drops the selected tabs below the focused tab when they sit above it, puts the focus on the first moved tab and clears the selection", async () => {
    await fresh(["a", "b", "c", "d", "e"], "b");
    await press_keys("-k", "space");
    await expect_now("Space to select b", (now) => same(now.selected_tabs, ["b"]));
    await press_keys("j");
    await press_keys("j");
    await expect_now("j to move to d", (now) => now.focused === "d");
    await press_keys("M");
    await expect_now("M to drop the active a and the selected b after d", (now) => same(now.order, ["c", "d", "a", "b", "e"]));
    await expect_now("the focus on the first moved tab and the selection cleared", (now) => now.focused === "a" && now.selected_tabs.length === 0 && /^tab/.test(now.window ?? ""));
  });

  await run_case("M drops the selected tabs above the focused tab when they sit below it", async () => {
    await fresh(["a", "b", "c", "d", "e"], "e");
    // A tab switch clears the selection, so c becomes active first and e joins it.
    await chrome(`(async () => {
      const w = ${W};
      const by_name = (name) => [...w.gBrowser.tabs].find((tab) => tab.dfname === name);
      w.gBrowser.selectedTab = by_name("c");
      w.gBrowser.addToMultiSelectedTabs(by_name("e"));
      w.focus();
      w.gBrowser.selectedTab.focus();
      w.gBrowser.tabContainer.ariaFocusedItem = by_name("a");
    })()`);
    await expect_now("c active, e selected and the focus on a", (now) => now.active === "c" && same(now.selected_tabs, ["e"]) && now.focused === "a");
    await press_keys("M");
    await expect_now("M to drop c and e before a", (now) => same(now.order, ["c", "e", "a", "b", "d"]));
    await expect_now("the focus on the first moved tab", (now) => now.focused === "c" && now.selected_tabs.length === 0);
  });

  await run_case("M with no tab selected moves nothing and keeps the focus", async () => {
    await fresh(["a", "b", "c", "d", "e"], "c");
    await press_keys("M");
    await sleep(500);
    const now = await strip();
    expect(same(now.order, ["a", "b", "c", "d", "e"]) && now.focused === "c" && now.active === "a" && /^tab/.test(now.window ?? ""), `M with no selection changed the strip: ${JSON.stringify(now)}`);
  });

  await run_case("in a range M ends the range and drops its tabs, and the next j extends nothing", async () => {
    await fresh(["a", "b", "c", "d", "e"], "e");
    await press_keys("-k", "space");
    await expect_now("Space to select e", (now) => same(now.selected_tabs, ["e"]));
    await press_keys("k");
    await press_keys("k");
    await press_keys("k");
    await expect_now("k to move to b", (now) => now.focused === "b");
    await press_keys("v");
    await expect_now("v to start the range at b with the selection put back", (now) => now.active === "b" && same(now.selected_tabs, ["a", "e"]));
    await press_keys("j");
    await expect_now("j to extend the range to c", (now) => same(now.selected_tabs, ["a", "c", "e"]));
    await press_keys("M");
    await expect_now("M to gather the range and the selection before d", (now) => same(now.order, ["a", "b", "c", "e", "d"]));
    await expect_now("the selection cleared", (now) => now.selected_tabs.length === 0);
    const focus_before = (await strip()).focused;
    await press_keys("j");
    await expect_now("j to move the focus", (now) => now.focused !== focus_before);
    expect((await strip()).selected_tabs.length === 0, "a range was still running after M");
  });

  await run_case("M on a group label drops the selected tabs after the group, outside it when they sit above it", async () => {
    await fresh(["a", "b", "c", "d", "e"], "b");
    await chrome(`(async () => {
      const w = ${W};
      const by_name = (name) => [...w.gBrowser.tabs].find((tab) => tab.dfname === name);
      w.gBrowser.addTabGroup([by_name("c"), by_name("d")], { label: "G1" });
      await new Promise((resolve) => setTimeout(resolve, 300));
      w.gBrowser.addToMultiSelectedTabs(by_name("e"));
      w.focus();
      w.gBrowser.selectedTab.focus();
      w.gBrowser.tabContainer.ariaFocusedItem = [...w.gBrowser.tabGroups].find((group) => group.label === "G1").labelElement;
    })()`);
    try {
      const layout = () => chrome(`(async () => [...${W}.gBrowser.tabs].map((tab) => tab.dfname + (tab.group ? "@" + tab.group.label : "")))()`);
      await explain(poll_until("e to be selected and the focus on the label", async () => (await strip()).selected_tabs.includes("e") && (await strip()).focused === null, { timeout_ms: 5000 }));
      await press_keys("M");
      await poll_until("M to drop a and e after the group, outside it", async () => same(await layout(), ["b", "c@G1", "d@G1", "a", "e"]), { timeout_ms: 5000 }).catch(async (error) => {
        throw new Error(`${error.message}: ${JSON.stringify(await layout())}`);
      });
    } finally {
      await chrome(`(async () => { for (const group of [...${W}.gBrowser.tabGroups]) group.ungroupTabs(); })()`);
    }
  });

  await run_case("M on a group label drops the selected tabs before the group, outside it, when they sit below it", async () => {
    await fresh(["a", "b", "c", "d", "e"], "b");
    await chrome(`(async () => {
      const w = ${W};
      const by_name = (name) => [...w.gBrowser.tabs].find((tab) => tab.dfname === name);
      const group = w.gBrowser.addTabGroup([by_name("a"), by_name("b")], { label: "G1" });
      // Firefox puts a new group at the end of the strip.
      w.gBrowser.moveTabBefore(group, by_name("c"));
      await new Promise((resolve) => setTimeout(resolve, 300));
      w.gBrowser.selectedTab = by_name("e");
      w.gBrowser.addToMultiSelectedTabs(by_name("d"));
      w.focus();
      w.gBrowser.selectedTab.focus();
      w.gBrowser.tabContainer.ariaFocusedItem = [...w.gBrowser.tabGroups].find((group) => group.label === "G1").labelElement;
    })()`);
    try {
      const layout = () => chrome(`(async () => [...${W}.gBrowser.tabs].map((tab) => tab.dfname + (tab.group ? "@" + tab.group.label : "")))()`);
      await explain(poll_until("d to be selected and the focus on the label", async () => (await strip()).selected_tabs.includes("d") && (await strip()).focused === null, { timeout_ms: 5000 }));
      expect(same(await layout(), ["a@G1", "b@G1", "c", "d", "e"]), `the layout is not as built: ${JSON.stringify(await layout())}`);
      await press_keys("M");
      await poll_until("M to drop d and e before the group, outside it", async () => same(await layout(), ["d", "e", "a@G1", "b@G1", "c"]), { timeout_ms: 5000 }).catch(async (error) => {
        throw new Error(`${error.message}: ${JSON.stringify(await layout())}`);
      });
    } finally {
      await chrome(`(async () => { for (const group of [...${W}.gBrowser.tabGroups]) group.ungroupTabs(); })()`);
    }
  });

  await run_case("M on a group label with the active tab as the group's last member drops beside the group and leaves the staying members whole", async () => {
    await fresh(["a", "b", "c", "d", "e"], "b");
    await chrome(`(async () => {
      const w = ${W};
      const by_name = (name) => [...w.gBrowser.tabs].find((tab) => tab.dfname === name);
      w.gBrowser.addTabGroup([by_name("b"), by_name("c"), by_name("d")], { label: "G1" });
      await new Promise((resolve) => setTimeout(resolve, 300));
      w.gBrowser.selectedTab = by_name("d");
      w.gBrowser.addToMultiSelectedTabs(by_name("a"));
      w.focus();
      w.gBrowser.selectedTab.focus();
      w.gBrowser.tabContainer.ariaFocusedItem = [...w.gBrowser.tabGroups].find((group) => group.label === "G1").labelElement;
    })()`);
    try {
      const layout = () => chrome(`(async () => [...${W}.gBrowser.tabs].map((tab) => tab.dfname + (tab.group ? "@" + tab.group.label : "")))()`);
      // Firefox puts a new group at the end of the strip, so e sits before it.
      expect(same(await layout(), ["a", "e", "b@G1", "c@G1", "d@G1"]), `the layout is not as built: ${JSON.stringify(await layout())}`);
      await press_keys("M");
      await poll_until("M to drop a and d after the staying members, both outside the group", async () => same(await layout(), ["e", "b@G1", "c@G1", "a", "d"]), { timeout_ms: 5000 }).catch(async (error) => {
        throw new Error(`${error.message}: ${JSON.stringify(await layout())}`);
      });
    } finally {
      await chrome(`(async () => { for (const group of [...${W}.gBrowser.tabGroups]) group.ungroupTabs(); })()`);
    }
  });

  await run_case("x closes the selected set, the active tab among it, with no range, and a plain x closes the focused tab", async () => {
    await fresh(["a", "b", "c", "d", "e"], "b");
    await press_keys("-k", "space");
    await expect_now("Space to select b", (now) => same(now.selected_tabs, ["b"]));
    await press_keys("j");
    await expect_now("j to move to c", (now) => now.focused === "c");
    await press_keys("j");
    await expect_now("j to move to d", (now) => now.focused === "d");
    await press_keys("-k", "space");
    await expect_now("two selected tabs", (now) => same(now.selected_tabs, ["b", "d"]));
    await press_keys("x");
    await expect_now("x to close the selected tabs and the active one", (now) => same(now.order, ["c", "e"]));
    await expect_now("the action to end the selection", (now) => now.selected_tabs.length === 0);
    await fresh(["c", "e"], "e");
    await press_keys("x");
    await expect_now("x with no selection to close the focused tab", (now) => same(now.order, ["c"]));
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
