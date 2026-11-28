// The keys the sidebar table does not bind fall through to the locked-page tree with the focus in Firefox's sidebar: J, gt and tn change the tab, <C-d> scrolls the page, : and tt open their lines in the page, and the focus stays in the panel.
// A count before j repeats the move, and before a key that falls through it goes into the walk.
// A key that binds nothing there (Y binds nothing in the test keymap) and a mode key (i) stay Firefox's, and in the search box every key types text.
// Set DESERTFOX_SHOT_DIR to also save a screenshot of the t panel over the history list.
import { join } from "node:path";
import { module_steps } from "./browser_module_steps.mjs";

export const areas = ["keys", "tabs", "whichkey"];

const W = `Services.wm.getMostRecentWindow("navigator:browser")`;
const STATE_KEY = "desertfox_browser_module_state";
const HELPERS = `
  const w = ${W};
  const name = (n) => n ? n.localName + (n.id ? "#" + n.id : "") + (n.dataset?.guid ? "@" + n.dataset.guid : "") + (n.getAttribute?.("aria-label") ? "[" + n.getAttribute("aria-label") + "]" : "") : null;
  const deep = (doc) => { let a = doc?.activeElement; while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement; return a; };
`;
const PANEL_NOW = `(async () => {
  const host = [...${W}.document.documentElement.children].find((child) => child.className === "desertfox-whichkey-host");
  const root = host?.openOrClosedShadowRoot;
  if (!root) return null;
  return { title: root.querySelector(".chip")?.textContent ?? "", rows: [...root.querySelectorAll(".row")].length };
})()`;

export async function run_cases(context) {
  const { run_case, setup, expect, poll_until, press_keys, sleep, open_page, on_teardown, events, wait_event, scroll_of, wait_cmdline, close_cmdline, take_shot } = context;
  const steps = module_steps(context);
  const { chrome, session_value } = steps;
  const shot_dir = process.env.DESERTFOX_SHOT_DIR;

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
  const panel_now = () => chrome(PANEL_NOW);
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

  await run_case("gt goes to the next tab though the sidebar holds the g for gg, and gg still goes to the top", async () => {
    const row = await in_list();
    await press_keys("g", "t");
    await tab_becomes(1, "gt in the list to select the second tab");
    await stays_on(row, "gt");
    await press_keys("j");
    await explain(poll_until("j to move the list", async () => (await focus()).panel !== row));
    await press_keys("g", "g");
    await explain(poll_until("gg to go back to the first row", async () => (await focus()).panel === row));
    await hide_panel();
  });

  await run_case("t shows its which-key panel and holds for its next key, and tn goes to the next tab", async () => {
    const row = await in_list();
    await press_keys("t");
    await explain(poll_until("the t panel", async () => (await panel_now())?.rows > 0, { timeout_ms: 3000 }));
    expect((await held()) === "sidebar_once", "t holds no keys");
    if (shot_dir) await take_shot(join(shot_dir, "sidebar-fall-through-t.png"));
    await press_keys("n");
    await tab_becomes(1, "tn in the list to select the second tab");
    await explain(poll_until("the panel to close after tn", async () => (await panel_now()) === null));
    await stays_on(row, "tn");
    await hide_panel();
  });

  await run_case("<C-d> scrolls the selected page and leaves the list where it was", async () => {
    const row = await in_list();
    const mark = events.length;
    await press_keys("-M", "ctrl", "-k", "d", "-m", "ctrl");
    await explain(wait_event(mark, scroll_of("p56f_a"), "<C-d> in the list to scroll the page"));
    await stays_on(row, "<C-d>");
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

  await run_case("a count before j moves the list that many rows, and a count before : still opens the page's line", async () => {
    const row = await in_list();
    await press_keys("j");
    const one_down = (await focus()).panel;
    expect(one_down !== row, "j moved nothing, so the history has too few rows for this case");
    await press_keys("j");
    await explain(poll_until("the second j to move the list", async () => (await focus()).panel !== one_down));
    const two_down = (await focus()).panel;
    expect(two_down !== row, "two j moved nothing, so the history has too few rows for this case");
    await press_keys("g", "g");
    await explain(poll_until("gg to go back to the first row", async () => (await focus()).panel === row));
    await press_keys("2", "j");
    await explain(poll_until("2j to move the list by two rows", async () => (await focus()).panel === two_down));
    await press_keys("3:");
    await explain(wait_cmdline((line) => line.open, "the page's line to open after 3:"));
    await close_cmdline();
    await hide_panel();
  });

  await run_case("a key the tree lacks and the mode key i stay Firefox's, and run nothing", async () => {
    const row = await in_list();
    for (const key of ["Y", "i"]) {
      await press_keys(key);
      await sleep(300);
      expect((await held()) === null, `${key} started a walk`);
      expect((await selected_index()) === 0, `${key} changed the tab`);
    }
    const mode = await chrome(`(async () => ${W}.gBrowser.selectedBrowser.getAttribute("desertfox-module-mode"))()`);
    expect(mode !== "insert", "i put the page in insert mode");
    await press_keys("j");
    await explain(poll_until("j to move the list", async () => (await focus()).panel !== row));
    await hide_panel();
  });

  await run_case("in the history search box J and : type text and fall through to nothing", async () => {
    await select_first_tab();
    await show_history();
    await press_keys("J:");
    await explain(poll_until("J: to reach the search box", async () => (await focus()).value === "J:"));
    expect((await selected_index()) === 0 && (await held()) === null, "a key in the search box ran");
    await hide_panel();
  });
}
