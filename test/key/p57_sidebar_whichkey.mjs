// The which-key panel the browser module draws for the sidebar's own prefixes: g in the history list (gg), g, y and w in a tab range of the vertical strip and w after Space marks.
// The sidebar tells the core its held keys (`set_pending_keys`), and the panel lists that table's rows, not the normal Go group. Escape, a second key, a tab switch and closing the sidebar hide it.
import { module_steps } from "./browser_module_steps.mjs";

export const areas = ["whichkey", "keys", "tabs"];

const W = `Services.wm.getMostRecentWindow("navigator:browser")`;
const STATE_KEY = "desertfox_browser_module_state";
const HELPERS = `
  const w = ${W};
  const name = (n) => n ? n.localName + (n.id ? "#" + n.id : "") + (n.dataset?.guid ? "@" + n.dataset.guid : "") : null;
  const deep = (doc) => { let a = doc?.activeElement; while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement; return a; };
`;
// The module's which-key panel in the newest window, read through its closed shadow root, or null while none is up.
const PANEL_NOW = `(async () => {
  const host = [...${W}.document.documentElement.children].find((child) => child.className === "desertfox-whichkey-host");
  const root = host?.openOrClosedShadowRoot;
  if (!root || !host.isConnected) return null;
  return { title: root.querySelector(".chip")?.textContent ?? "", rows: [...root.querySelectorAll(".row")].map((row) => row.textContent) };
})()`;

export async function run_cases(context) {
  const { run_case, setup, expect, poll_until, press_keys, sleep, open_page, on_teardown, which_key_delay_ms } = context;
  const steps = module_steps(context);
  const { chrome, turn_vertical_tabs_off, session_value } = steps;
  const panel_now = () => chrome(PANEL_NOW);
  const show_ms = Math.max(3000, which_key_delay_ms + 2000);

  const focus = () =>
    chrome(`(async () => { ${HELPERS}
      const doc = w.SidebarController.browser.contentDocument;
      const panel_focus = deep(doc);
      return { panel: name(panel_focus), field: panel_focus?.localName === "input", in_panel: w.document.activeElement === w.SidebarController.browser };
    })()`);
  const explain = async (wait) => {
    try {
      return await wait;
    } catch (error) {
      throw new Error(`${error.message}: ${JSON.stringify({ focus: await focus(), panel: await panel_now() })}`);
    }
  };
  const show_history = async () => {
    await chrome(`(async () => { const w = ${W}; w.focus(); await w.SidebarController.show("viewHistorySidebar"); })()`);
    await explain(poll_until("the history search box to take the focus", async () => (await focus()).field, { timeout_ms: 5000 }));
    await press_keys("-k", "Escape");
    await explain(poll_until("Escape to move the focus from the search box to the list", async () => {
      const now = await focus();
      return !now.field && now.panel !== null;
    }));
  };
  const hide_sidebar = () => chrome(`(async () => { const w = ${W}; if (w.SidebarController.isOpen) w.SidebarController.hide(); w.gBrowser.selectedBrowser.focus(); })()`);
  const select_first_tab = () => chrome(`(async () => { const w = ${W}; w.gBrowser.selectedTab = w.gBrowser.tabs[0]; })()`);
  const shows = async (keys, what, test) => {
    await press_keys(keys);
    await explain(poll_until(what, async () => {
      const now = await panel_now();
      return now !== null && test(now);
    }, { timeout_ms: show_ms }));
    return panel_now();
  };
  const gone = (what) => explain(poll_until(`the panel to go: ${what}`, async () => (await panel_now()) === null, { timeout_ms: 2000 }));
  // The sidebar's g lists gg only, not the Go group.
  const sidebar_g = (panel) => panel.title === "+Go" && panel.rows.length === 1 && panel.rows.some((row) => row.startsWith("g") && row.endsWith("First row"));

  await setup("turn the module on, open two pages and wait for the state's sidebar panels", async () => {
    await steps.turn_on_module();
    await open_page("page", "p57w_a", { new_tab: false });
    await open_page("page", "p57w_b", { new_tab: true });
    on_teardown(hide_sidebar);
    await poll_until("the state's sidebar and range panel sets", async () => {
      const modes = (await session_value(STATE_KEY))?.which_key?.modes;
      return modes?.sidebar?.g !== undefined && modes?.range?.y !== undefined;
    }, { timeout_ms: 5000 });
  });

  await run_case("g in the history list shows the sidebar's g panel, and Escape, gg, a key off the table, a tab switch and closing the sidebar hide it", async () => {
    await select_first_tab();
    await show_history();
    const panel = await shows("g", "the sidebar's g panel", sidebar_g);
    expect(sidebar_g(panel), `the g panel lists ${JSON.stringify(panel)}`);
    await press_keys("-k", "Escape");
    await gone("Escape");
    expect((await focus()).in_panel, "Escape after g left the sidebar");
    await shows("g", "the g panel again", sidebar_g);
    await press_keys("g");
    await gone("gg");
    await shows("g", "the g panel before a key off the table", sidebar_g);
    // Y is no key of the sidebar table or the tree, so a held g with it runs nothing and Y goes on to Firefox.
    await press_keys("Y");
    await gone("a key off the table");
    await shows("g", "the g panel before the focus moves to the page", sidebar_g);
    // The sidebar stays open: only the focus goes, as a click into the page moves it.
    await chrome(`(async () => { ${W}.gBrowser.selectedBrowser.focus(); })()`);
    await gone("the focus moving to the page");
    await hide_sidebar();
    await show_history();
    await shows("g", "the g panel before a tab switch", sidebar_g);
    await chrome(`(async () => { const w = ${W}; w.gBrowser.selectedTab = w.gBrowser.tabs[1]; })()`);
    await gone("a tab switch");
    await select_first_tab();
    await show_history();
    await shows("g", "the g panel before the sidebar closes", sidebar_g);
    await hide_sidebar();
    await gone("the sidebar closing");
    // No stale sidebar g shows over the page: the page's own g lists the Go group.
    await sleep(which_key_delay_ms + 300);
    expect((await panel_now()) === null, "a panel came back after the sidebar closed");
  });

  await run_case("Alt+? in the history list shows the sidebar's own keys, and the next key hides them and runs", async () => {
    await select_first_tab();
    await show_history();
    await press_keys("-M", "alt", "?", "-m", "alt");
    await explain(poll_until("the sidebar's list", async () => (await panel_now()) !== null, { timeout_ms: 3000 }));
    const list = await panel_now();
    const has = (key, label) => list.rows.some((row) => row.startsWith(key) && row.endsWith(label));
    expect(has("j", "Next row") && has("<Space>", "Select the tab") && has("<Escape>", "Leave the sidebar"), `the sidebar's list is ${JSON.stringify(list)}`);
    expect(!list.rows.some((row) => row.startsWith("t➜")), `a normal key is in the sidebar's list: ${JSON.stringify(list)}`);
    expect((await focus()).in_panel, "Alt+? left the sidebar");
    await press_keys("j");
    await gone("j after the list");
    expect((await focus()).in_panel, "j after the list left the sidebar");
    // Each ends a pending key in the same turn that draws the list, and the list stays.
    const stays = async (what) => {
      await explain(poll_until(`the sidebar's list after ${what}`, async () => (await panel_now())?.rows.some((row) => row.endsWith("Next row")) === true, { timeout_ms: 3000 }));
      await sleep(which_key_delay_ms + 300);
      expect((await panel_now())?.rows.some((row) => row.endsWith("Next row")), `the list went after ${what}`);
      await press_keys("j");
      await gone(`j after ${what}`);
    };
    await press_keys("g", "-M", "alt", "?", "-m", "alt");
    await stays("g Alt+?");
    await press_keys(",", "?");
    await stays(", ?");
    await hide_sidebar();
  });

  await run_case("in a tab range of the vertical strip, y, g and w show the range's own panels, also w after Space selects, and Escape and gg hide them", async () => {
    await chrome(`(async () => { Services.prefs.setBoolPref("sidebar.verticalTabs", true); })()`);
    on_teardown(async () => {
      await chrome(`(async () => ${W}.gBrowser.clearMultiSelectedTabs())()`);
      await turn_vertical_tabs_off();
    });
    await poll_until("the strip to turn vertical", () => chrome(`(async () => ${W}.gBrowser.tabContainer.verticalMode === true)()`));
    const in_strip = () => chrome(`(async () => { ${HELPERS} return /^tab/.test(name(w.document.commandDispatcher.focusedElement) ?? ""); })()`);
    const fresh = async () => {
      await chrome(`(async () => { const w = ${W}; w.gBrowser.selectedTab = w.gBrowser.tabs[0]; w.gBrowser.clearMultiSelectedTabs(); await new Promise((resolve) => setTimeout(resolve, 200)); w.focus(); w.gBrowser.selectedTab.focus(); w.gBrowser.tabContainer.ariaFocusedItem = w.gBrowser.selectedTab; })()`);
      await explain(poll_until("the first tab to take the focus", in_strip));
      await press_keys("v");
      await explain(poll_until("v to start the range", () => chrome(`(async () => ${W}.gBrowser.tabs[0].selected)()`)));
    };
    await fresh();
    const copy = await shows("y", "the range's y panel", (now) => now.title === "+Copy");
    expect(copy.rows.length === 4 && copy.rows.some((row) => row.startsWith("y") && row.endsWith("Copy the tabs as plain addresses")) && copy.rows.some((row) => row.startsWith("m") && row.endsWith("Copy the tabs as Markdown")), `the y panel lists ${JSON.stringify(copy)}`);
    await press_keys("-k", "Escape");
    await gone("Escape in the range");
    await fresh();
    const go = await shows("g", "the range's g panel", (now) => now.title === "+Go");
    expect(go.rows.length === 5 && ["A", "a", "d", "w"].every((key) => go.rows.some((row) => row.startsWith(key))) && go.rows.some((row) => row.startsWith("g") && row.endsWith("Extend to the first tab")), `the range's g panel lists ${JSON.stringify(go)}`);
    await press_keys("g");
    await gone("gg in the range");
    await press_keys("g", "-M", "alt", "?", "-m", "alt");
    await explain(poll_until("the range's list", async () => (await panel_now())?.rows.some((row) => row.endsWith("Extend to the next tab")) === true, { timeout_ms: 3000 }));
    await press_keys("-k", "Escape");
    const send_rows = (now) => now.title === "+Workspaces" && now.rows.length === 2 && now.rows.some((row) => row.endsWith("New workspace with the tabs")) && now.rows.some((row) => row.endsWith("Move the tabs to a workspace"));
    await fresh();
    await shows("w", "the range's w panel", send_rows);
    await press_keys("-k", "Escape");
    await gone("Escape after w in the range");
    await fresh();
    await press_keys("-k", "Escape");
    await explain(poll_until("Escape to end the range", () => chrome(`(async () => ${W}.gBrowser.multiSelectedTabsCount === 0)()`)));
    await press_keys("j", "-k", "space");
    await explain(poll_until("Space to select the second tab", () => chrome(`(async () => ${W}.gBrowser.tabs[1].multiselected)()`)));
    await shows("w", "the w panel after selecting", send_rows);
    // The first Escape clears the selection, as with no held key.
    await press_keys("-k", "Escape");
    await gone("Escape after w with a selection");
    await turn_vertical_tabs_off();
  });
}
