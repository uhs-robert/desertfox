// The pane graph of desertfox-panes.js with real keys, where Firefox itself handles the key: Enter on a launcher button still opens a tool after ee, eh, el and ,e moved the focus there, and Space on the panel header's close button still closes the panel after ee left it.
// Where a panel first takes the focus (its search box or its list) is another piece's matter, so a panel's case leaves a search box with Escape first.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { module_steps } from "./browser_module_steps.mjs";

export const areas = ["keys", "tabs"];

const W = `Services.wm.getMostRecentWindow("navigator:browser")`;

export async function run_cases(context) {
  const { run_case: run_piece_case, setup, expect, poll_until, press_keys, open_page, settle_focus, on_teardown, sleep, config_dir, config_copy, load_config_dir } = context;
  const steps = module_steps(context);
  const { chrome, session_value, module_status } = steps;

  // on_teardown runs at the end of the piece, so a case puts back what it changed here, also when it fails. Then the page takes the focus, where the next case starts.
  let case_undos = [];
  const on_case_end = (undo) => case_undos.push(undo);
  const run_case = (name, body) =>
    run_piece_case(name, async () => {
      const undos = (case_undos = []);
      const failures = [];
      await body().catch((error) => failures.push(error));
      for (const undo of [focus_selected_page, ...undos].reverse()) await undo().catch((error) => failures.push(error));
      if (failures.length > 0) throw failures[0];
    });
  const focus_selected_page = () => chrome(`(async () => { const w = ${W}; w.focus(); w.gBrowser.selectedBrowser.focus(); })()`);

  // Which pane holds the window's focus, the selected test page and the text of a focused panel field.
  const now = () =>
    chrome(`(async () => {
      const w = ${W};
      const g = w.gBrowser;
      const focused = w.document.commandDispatcher.focusedElement;
      const href = String(w.document.commandDispatcher.focusedWindow?.location?.href ?? "");
      const doc = w.SidebarController.browser.contentDocument;
      let active = doc?.activeElement;
      while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
      const in_part = (part) => { for (let node = focused; node; node = node.getRootNode()?.host) if (node.closest?.(part)) return true; return false; };
      const pane = /devtools/.test(href) ? "devtools" : w.document.activeElement === w.SidebarController.browser ? "panel" : focused?.closest?.("#tabbrowser-tabs") ? "strip" : in_part("sidebar-main") ? "launcher" : in_part("#sidebar-box") ? "header" : focused === g.selectedBrowser ? "page" : "other";
      return { pane, page: /id=(\\w+)/.exec(g.selectedBrowser.currentURI.spec)?.[1] ?? null, panel: w.SidebarController.currentID, field: pane === "panel" && active?.localName === "input" && active.type === "search" };
    })()`);
  const last_reply = async () => ((await session_value("desertfox_browser_module_from_module")) ?? []).at(-1) ?? null;
  const reaches = async (what, pane, page) => {
    try {
      await poll_until(`${what} to focus ${pane}${page ? ` ${page}` : ""}`, async () => {
        const at = await now();
        return at.pane === pane && (page === undefined || at.page === page);
      }, { timeout_ms: 5000 });
    } catch (error) {
      throw new Error(`${error.message}: ${JSON.stringify({ now: await now(), reply: await last_reply(), status: await module_status() })}`);
    }
    // The settle reads the page and presses keys until the page has the focus, so in any other pane it moves the focus away.
    if (pane === "page") await settle_focus();
  };
  const press_to = async (keys, pane, page) => {
    const start = await now();
    expect(start.pane !== pane || (page !== undefined && start.page !== page), `${keys.join("")} starts where it must end: ${JSON.stringify(start)}`);
    await press_keys(...keys);
    await reaches(keys.join(""), pane, page);
  };
  const select_page = async (id) => {
    await chrome(`(async () => { const w = ${W}; const g = w.gBrowser; g.selectedTab = g.tabs.find((t) => t.linkedBrowser.currentURI.spec.includes(${JSON.stringify(`id=${id}`)})); w.focus(); g.selectedBrowser.focus(); })()`);
    await settle_focus();
  };
  const hide_panel = () => chrome(`(async () => { const w = ${W}; if (w.SidebarController.isOpen) w.SidebarController.hide(); })()`);
  // Opens the panel with the focus in it and out of a search box.
  const show_panel = async (id, leave_keys) => {
    await chrome(`(async () => { const w = ${W}; w.focus(); await w.SidebarController.show(${JSON.stringify(id)}); w.SidebarController.browser.focus(); })()`);
    await reaches(`the ${id} panel`, "panel");
    // A search box takes the focus some time after the panel loads, and a key pressed before that has another target.
    await sleep(300);
    await leave_search_box(leave_keys);
  };
  const leave_search_box = async (leave_keys = ["-k", "Escape"]) => {
    if (!(await now()).field) return;
    await press_keys(...leave_keys);
    await poll_until(`${leave_keys.join(" ")} to move the focus from the search box to the rest of the panel`, async () => {
      const at = await now();
      return at.pane === "panel" && !at.field;
    });
  };

  await setup("turn the module on and open a test page", async () => {
    await steps.turn_on_module();
    // The test config binds ,e to a snippet, which runs in no sidebar place, so the default is put back.
    const dir = config_copy();
    writeFileSync(join(dir, "keymap.d", "90-pane-graph.toml"), '[normal]\n",e" = "pane.focus sidebar"\n');
    await load_config_dir(dir);
    on_teardown(() => load_config_dir(config_dir));
    await open_page("page", "p56_graph_a", { new_tab: true });
    await poll_until("the state to carry the sidebar table and ,e", async () => {
      const state = await session_value("desertfox_browser_module_state");
      return (state?.sidebar_keys?.length ?? 0) > 0 && state.tree?.children?.[","]?.children?.e !== undefined;
    }, { timeout_ms: 5000 });
    on_teardown(hide_panel);
  });

  // Escape in a search box with no list below it goes to the page, as with synced tabs signed out, so Tab leaves that box.
  await run_case("ee and ,e go back to the page from the synced tabs, signed out panel, and ee goes there again", async () => {
    await chrome(`(async () => Services.prefs.setBoolPref("sidebar.openTabsPanel.enabled", true))()`);
    on_case_end(async () => {
      await chrome(`(async () => Services.prefs.clearUserPref("sidebar.openTabsPanel.enabled"))()`);
      await hide_panel();
    });
    await select_page("p56_graph_a");
    await show_panel("viewTabsSidebar", ["-k", "Tab"]);
    await press_to(["e", "e"], "page", "p56_graph_a");
    await press_to(["e", "e"], "panel");
    expect((await now()).panel === "viewTabsSidebar", `another panel opened: ${JSON.stringify(await now())}`);
    await leave_search_box(["-k", "Tab"]);
    await press_to([",", "e"], "page", "p56_graph_a");
  });

  await run_case("ee lands on the launcher buttons with no panel, ee, ,e and el go back, and Enter there still opens a tool", async () => {
    await hide_panel();
    const launcher_visible = () => chrome(`(async () => ${W}.SidebarController.launcherVisible === true)()`);
    const toggle_launcher = () => chrome(`(async () => ${W}.SidebarController.handleToolbarButtonClick())()`);
    const visible_before = await launcher_visible();
    if (!visible_before) await toggle_launcher();
    on_case_end(async () => {
      await hide_panel();
      if (!visible_before && (await launcher_visible())) await toggle_launcher();
    });
    expect(await launcher_visible(), "the launcher does not show, so the case has no buttons to focus");
    await select_page("p56_graph_a");
    await press_to(["e", "e"], "launcher");
    await press_to(["e", "e"], "page", "p56_graph_a");
    await press_to(["e", "h"], "launcher");
    await press_to([",", "e"], "page", "p56_graph_a");
    await press_to(["e", "h"], "launcher");
    await press_to(["e", "l"], "page", "p56_graph_a");
    await press_to(["e", "e"], "launcher");
    await press_keys("-k", "Return");
    await poll_until("Enter on a launcher button to open its tool", () => chrome(`(async () => ${W}.SidebarController.isOpen)()`));
  });

  await run_case("from the panel header's close button ee goes back to the page, and Space there still closes the panel", async () => {
    on_case_end(hide_panel);
    await select_page("p56_graph_a");
    await show_panel("viewHistorySidebar");
    const focus_close = async () => {
      await chrome(`(async () => ${W}.document.getElementById("sidebar-panel-header").closeButton.focus())()`);
      await reaches("the close button", "header");
    };
    await focus_close();
    await press_to(["e", "e"], "page", "p56_graph_a");
    await focus_close();
    await press_keys(" ");
    await poll_until("Space on the close button to close the panel", () => chrome(`(async () => ${W}.SidebarController.isOpen === false)()`));
  });

}
