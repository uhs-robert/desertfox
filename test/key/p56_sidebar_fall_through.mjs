// A key the sidebar table does not bind falls through to the locked-page tree with the focus in Firefox's sidebar: J changes the tab, : and tt open their lines in the page, and the focus stays in the panel, also when the tab is slow, still rendered or Firefox's own page.
import { module_steps, TARGET_STATES } from "./browser_module_steps.mjs";

export const areas = ["keys", "tabs"];

const W = `Services.wm.getMostRecentWindow("navigator:browser")`;
const STATE_KEY = "desertfox_browser_module_state";
const HELPERS = `
  const w = ${W};
  const name = (n) => n ? n.localName + (n.id ? "#" + n.id : "") + (n.dataset?.guid ? "@" + n.dataset.guid : "") + (n.getAttribute?.("aria-label") ? "[" + n.getAttribute("aria-label") + "]" : "") : null;
  const deep = (doc) => { let a = doc?.activeElement; while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement; return a; };
`;

export async function run_cases(context) {
  const { run_case, setup, expect, poll_until, press_keys, sleep, open_page, on_teardown, wait_cmdline, close_cmdline } = context;
  const steps = module_steps(context);
  const { chrome, session_value } = steps;

  const focus = () =>
    chrome(`(async () => { ${HELPERS}
      const doc = w.SidebarController.browser.contentDocument;
      const panel_focus = deep(doc);
      const input = panel_focus?.localName === "input" ? panel_focus : null;
      return { panel: name(panel_focus), value: input?.value ?? null, in_panel: w.document.activeElement === w.SidebarController.browser };
    })()`);
  const held = () => chrome(`(async () => Services.desertfox_browser_module.keys_held_by(${W}) ?? null)()`);
  const selected_index = () => chrome(`(async () => { const w = ${W}; return w.gBrowser.tabs.indexOf(w.gBrowser.selectedTab); })()`);
  // Firefox's tab switch is async and ends by focusing the page, so the sidebar takes the focus only once it is done.
  const select_first_tab = async () => {
    await chrome(`(async () => { const w = ${W}; w.gBrowser.selectedTab = w.gBrowser.tabs[0]; })()`);
    await poll_until("the switch to the first tab to finish", () => chrome(`(async () => !${W}.gBrowser._switcher)()`), { timeout_ms: 5000 });
  };
  const explain = async (wait) => {
    try {
      return await wait;
    } catch (error) {
      throw new Error(`${error.message}: ${JSON.stringify({ focus: await focus(), held: await held() })}`);
    }
  };
  const show_history = async () => {
    await chrome(`(async () => { const w = ${W}; w.focus(); await w.SidebarController.show("viewHistorySidebar"); })()`);
    await explain(poll_until("the history search box to take the focus", async () => (await focus()).value !== null, { timeout_ms: 5000 }));
  };
  const hide_panel = () => chrome(`(async () => { const w = ${W}; if (w.SidebarController.isOpen) w.SidebarController.hide(); w.gBrowser.selectedBrowser.focus(); })()`);
  const into_list = async () => {
    await press_keys("-k", "Escape");
    await explain(poll_until("Escape to move the focus from the search box to the list", async () => {
      const now = await focus();
      return now.value === null && now.panel !== null;
    }));
  };
  // The list with the first tab selected, and the row that has the focus.
  const in_list = async () => {
    await select_first_tab();
    await show_history();
    await into_list();
    return (await focus()).panel;
  };
  const stays_on = async (row, what) => {
    await sleep(300);
    const now = await focus();
    expect(now.panel === row && now.in_panel, `${what} moved the focus off ${row}: ${JSON.stringify(now)}`);
  };
  const tab_becomes = (index, what) => explain(poll_until(what, async () => (await selected_index()) === index, { timeout_ms: 5000 }));

  await setup("turn the module on, open two pages and wait for the sidebar table and the tree", async () => {
    await steps.turn_on_module();
    await open_page("page", "p56f_a", { new_tab: false });
    await open_page("page", "p56f_b", { new_tab: true });
    on_teardown(hide_panel);
    await poll_until("the state's sidebar table and tree", async () => {
      const state = await session_value(STATE_KEY);
      return (state?.sidebar_keys?.length ?? 0) > 0 && state?.tree?.children?.J !== undefined;
    }, { timeout_ms: 5000 });
  });

  await run_case("in the history list J goes to the next tab, the focus stays on the row, and j still moves the list", async () => {
    const row = await in_list();
    await press_keys("J");
    await tab_becomes(1, "J in the list to select the second tab");
    await stays_on(row, "J");
    expect((await held()) === null, "the walk outlived the leaf");
    await press_keys("j");
    await explain(poll_until("j to move the list", async () => (await focus()).panel !== row));
    await hide_panel();
  });

  await run_case(": with keys typed fast opens the page's line with them, and tt opens the open prompt", async () => {
    await in_list();
    await press_keys(":abc");
    await explain(wait_cmdline((line) => line.open && line.value === "abc", "the page's line to hold abc"));
    await close_cmdline();
    await in_list();
    await press_keys("t", "t");
    await explain(wait_cmdline((line) => line.open && line.ready, "the prompt of tt to open in the page"));
    await close_cmdline();
    await hide_panel();
  });

  for (const state of TARGET_STATES) {
    await run_case(`in the history list J onto a ${state} tab keeps the focus on the same row`, async () => {
      await hide_panel();
      await steps.leave_tab_in_state(state, { target: 1 });
      await show_history();
      await into_list();
      const row = (await focus()).panel;
      await steps.press_to_tab(state, 1, ["J"]);
      await stays_on(row, `J onto a ${state} tab`);
      await hide_panel();
    });
  }

  await run_case("in the history list J onto about:preferences keeps the focus on the same row, also when its search box had the focus", async () => {
    const PREFERENCES = `${W}.gBrowser.tabs[2].linkedBrowser`;
    await hide_panel();
    await chrome(`(async () => { ${W}.gBrowser.addTrustedTab("about:preferences"); })()`);
    try {
      await poll_until("about:preferences to load", () => chrome(`(async () => { const b = ${PREFERENCES}; return b.currentURI.spec.startsWith("about:preferences") && !b.webProgress.isLoadingDocument; })()`), { timeout_ms: 8000 });
      await chrome(`(async () => { const g = ${W}.gBrowser; g.selectedTab = g.tabs[2]; })()`);
      await poll_until("the search box of about:preferences to take the focus", () => chrome(`(async () => { const b = ${PREFERENCES}; b.focus(); b.contentDocument.querySelector("#searchInput")?.focus(); return Services.desertfox_browser_module.is_field(Services.desertfox_browser_module.focused_element(${W})); })()`), { timeout_ms: 5000 });
      await chrome(`(async () => { const g = ${W}.gBrowser; g.selectedTab = g.tabs[1]; })()`);
      await poll_until("the switch to the second tab to finish", () => chrome(`(async () => !${W}.gBrowser._switcher)()`), { timeout_ms: 5000 });
      await show_history();
      await into_list();
      const row = (await focus()).panel;
      await press_keys("J");
      await tab_becomes(2, "J in the list to select about:preferences");
      await stays_on(row, "J onto about:preferences");
    } finally {
      await hide_panel();
      await chrome(`(async () => { const g = ${W}.gBrowser; g.selectedTab = g.tabs[0]; if (g.tabs[2]) g.removeTab(g.tabs[2]); })()`);
    }
  });
}
