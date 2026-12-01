// The pane graph of desertfox-panes.js with real keys: eh, ej, ek and el between the page, a split view, docked DevTools, the sidebar panel and the vertical strip, ee there and back from every sidebar place that holds the e group, and e< e> e- e+ on the pane with the focus.
// Where a panel first takes the focus (its search box or its list) is another piece's matter, so a panel's case leaves a search box with Escape first.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { ALT } from "./harness.mjs";
import { module_steps } from "./browser_module_steps.mjs";

export const areas = ["keys", "tabs"];

const W = `Services.wm.getMostRecentWindow("navigator:browser")`;
const DEVTOOLS = `const { require } = ChromeUtils.importESModule("resource://devtools/shared/loader/Loader.sys.mjs"); const { gDevTools } = require("devtools/client/framework/devtools");`;

export async function run_cases(context) {
  const { run_case: run_piece_case, setup, expect, poll_until, press_keys, open_page, settle_focus, on_teardown, in_active_tab, sleep, events, config_dir, config_copy, load_config_dir } = context;
  const steps = module_steps(context);
  const { chrome, turn_vertical_tabs_off, session_value, module_status } = steps;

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
  const refuses = async (keys, error) => {
    const before = (await last_reply())?.reply_to;
    await press_keys(...keys);
    await poll_until(`${keys.join("")} to be refused with "${error}"`, async () => {
      const reply = await last_reply();
      return reply?.reply_to !== before && reply?.error === error;
    });
  };
  const select_page = async (id) => {
    await chrome(`(async () => { const w = ${W}; const g = w.gBrowser; g.selectedTab = g.tabs.find((t) => t.linkedBrowser.currentURI.spec.includes(${JSON.stringify(`id=${id}`)})); w.focus(); g.selectedBrowser.focus(); })()`);
    await settle_focus();
  };
  const hide_panel = () => chrome(`(async () => { const w = ${W}; if (w.SidebarController.isOpen) w.SidebarController.hide(); })()`);
  const close_devtools = () => chrome(`(async () => { ${DEVTOOLS} for (const tab of ${W}.gBrowser.tabs) await gDevTools.closeToolboxForTab(tab); })()`);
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
  // The Inspector, whose markup view takes no text, so e is the group there.
  const open_inspector = async (host) => {
    await chrome(`(async () => { ${DEVTOOLS} void gDevTools.showToolboxForTab(${W}.gBrowser.selectedTab, { toolId: "inspector", hostType: ${JSON.stringify(host)} }); })()`);
    await poll_until("the docked Inspector to open", () => chrome(`(async () => { ${DEVTOOLS} const toolbox = gDevTools.getToolboxForTab(${W}.gBrowser.selectedTab); return toolbox?.hostType === ${JSON.stringify(host)} && !!toolbox.getPanel("inspector"); })()`), { timeout_ms: 15000 });
  };

  await setup("turn the module on and open two test pages", async () => {
    await steps.turn_on_module();
    // The test config binds ,e to a snippet, which runs in no sidebar place, so the default is put back.
    const dir = config_copy();
    writeFileSync(join(dir, "keymap.d", "90-pane-graph.toml"), '[normal]\n",e" = "pane.focus sidebar"\n');
    await load_config_dir(dir);
    on_teardown(() => load_config_dir(config_dir));
    await open_page("page", "p56_graph_a", { new_tab: true });
    await open_page("page", "p56_graph_b", { new_tab: true });
    await poll_until("the state to carry the sidebar table and ,e", async () => {
      const state = await session_value("desertfox_browser_module_state");
      return (state?.sidebar_keys?.length ?? 0) > 0 && state.tree?.children?.[","]?.children?.e !== undefined;
    }, { timeout_ms: 5000 });
    on_teardown(async () => {
      await close_devtools();
      await hide_panel();
      await turn_vertical_tabs_off();
    });
  });

  await run_case("ek with nothing above the page is refused and moves nothing", async () => {
    await select_page("p56_graph_a");
    await refuses(["e", "k"], "Nothing to focus above");
    expect((await now()).pane === "page", `the focus left the page: ${JSON.stringify(await now())}`);
  });

  await run_case("eh goes to the open panel on the left, el back to the page, and eh stops there", async () => {
    on_case_end(hide_panel);
    await select_page("p56_graph_a");
    await show_panel("viewHistorySidebar");
    await press_to(["e", "l"], "page", "p56_graph_a");
    await press_to(["e", "h"], "panel");
    await leave_search_box();
    await press_to(["e", "l"], "page", "p56_graph_a");
  });

  await run_case("a panel moved to the right is reached with el", async () => {
    await select_page("p56_graph_a");
    await chrome(`(async () => Services.prefs.setBoolPref("sidebar.position_start", false))()`);
    on_case_end(async () => {
      await chrome(`(async () => Services.prefs.clearUserPref("sidebar.position_start"))()`);
      await hide_panel();
    });
    await show_panel("viewHistorySidebar");
    await press_to(["e", "h"], "page", "p56_graph_a");
    await press_to(["e", "l"], "panel");
    await leave_search_box();
    await press_to(["e", "h"], "page", "p56_graph_a");
  });

  await run_case("with a bottom dock, ej and ek move between the page and DevTools, and el from the panel goes to the one that had the focus", async () => {
    await select_page("p56_graph_a");
    on_case_end(async () => {
      await close_devtools();
      await hide_panel();
    });
    await open_inspector("bottom");
    await show_panel("viewHistorySidebar");
    await select_page("p56_graph_a");
    await press_to(["e", "j"], "devtools");
    await press_to(["e", "k"], "page", "p56_graph_a");
    await press_to(["e", "j"], "devtools");
    await press_to(["e", "h"], "panel");
    await leave_search_box();
    await press_to(["e", "l"], "devtools");
    await press_to(["e", "e"], "panel");
    await leave_search_box();
    await press_to(["e", "e"], "page", "p56_graph_a");
  });

  await run_case("in a split view with DevTools at the right of the left tab, el and eh walk page, DevTools, page", async () => {
    await select_page("p56_graph_a");
    on_case_end(async () => {
      await close_devtools();
      await chrome(`(async () => { for (const split of ${W}.gBrowser.splitViews) split.unsplitTabs(); })()`);
    });
    await press_keys("e", "N");
    await poll_until("the two pages to share a split view", () => chrome(`(async () => ${W}.gBrowser.splitViews.length === 1)()`));
    await select_page("p56_graph_a");
    await open_inspector("right");
    await select_page("p56_graph_a");
    await press_to(["e", "l"], "devtools");
    await press_to(["e", "l"], "page", "p56_graph_b");
    await press_to(["e", "h"], "devtools");
    expect((await now()).page === "p56_graph_a", `the DevTools of the left tab did not select it: ${JSON.stringify(await now())}`);
    await press_to(["e", "h"], "page", "p56_graph_a");
  });

  // The size of one box, in CSS pixels, with the length that 5 percent is a share of.
  const DOCK = `w.gBrowser.getBrowserContainer(w.gBrowser.selectedBrowser).querySelector(".devtools-toolbox-iframe")`;
  const size_of = (element, axis) =>
    chrome(`(async () => { const w = ${W}; const box = ${element}; return { size: box.getBoundingClientRect().${axis}, area: box.parentElement.${axis === "width" ? "clientWidth" : "clientHeight"} }; })()`);
  // Presses the keys and waits for the box to change by `steps` of 5 percent.
  const resizes = async (keys, element, axis, steps) => {
    const before = await size_of(element, axis);
    const sent_before = (await last_reply())?.id;
    await press_keys(...keys);
    await poll_until(`${keys.join("")} to change the ${axis} by ${steps} steps`, async () => Math.abs((await size_of(element, axis)).size - (before.size + steps * 0.05 * before.area)) <= 2 * Math.abs(steps)).catch(async (error) => {
      throw new Error(`${error.message}: ${JSON.stringify({ before, now: await size_of(element, axis), reply: await last_reply() })}`);
    });
    // The resize comes before the extension's answer, and the module gives the focus back one timer turn after that answer. Return only then, or a select_page right after lands first and the late return takes the focus back.
    const sent = await last_reply();
    if (sent?.id === undefined || sent.id === sent_before) return;
    await poll_until(`the extension to answer ${keys.join("")}`, async () => ((await session_value("desertfox_browser_module_from_extension")) ?? []).some((message) => message.reply_to === sent.id));
    await now();
  };

  await run_case("e> grows the right pane of a split view when it has the focus", async () => {
    await select_page("p56_graph_a");
    on_case_end(() => chrome(`(async () => { for (const split of ${W}.gBrowser.splitViews) split.unsplitTabs(); })()`));
    await press_keys("e", "N");
    await poll_until("the two pages to share a split view", () => chrome(`(async () => ${W}.gBrowser.splitViews.length === 1)()`));
    await select_page("p56_graph_b");
    const first_panel = `w.document.getElementById(w.gBrowser.tabpanels.splitViewPanels[0])`;
    await resizes(["e", ">"], first_panel, "width", -1);
    await resizes(["e", "<"], first_panel, "width", 1);
  });

  await run_case("e- and e+ change a bottom dock from DevTools and from the page, e> grows it too, and e<Space>+++ grows it three steps", async () => {
    await select_page("p56_graph_a");
    on_case_end(close_devtools);
    await open_inspector("bottom");
    await select_page("p56_graph_a");
    await resizes(["e-"], DOCK, "height", 1);
    await press_to(["e", "j"], "devtools");
    await resizes(["e-"], DOCK, "height", -1);
    await resizes(["e", ">"], DOCK, "height", 1);
    await resizes(["e", "<"], DOCK, "height", -1);
    // An Escape with no group held opens the split console in the Inspector, and Firefox keeps it open for later toolboxes.
    let group_held = true;
    on_case_end(async () => {
      if (group_held) await press_keys("-k", "Escape");
    });
    await press_keys("e", " ");
    for (let step = 1; step <= 3; step++) await resizes(["+"], DOCK, "height", 1);
    await press_keys("-k", "Escape");
    group_held = false;
  });

  await run_case("e< and e> change a side dock from DevTools and from the page, and e+ is refused there", async () => {
    await select_page("p56_graph_a");
    on_case_end(close_devtools);
    await open_inspector("right");
    await select_page("p56_graph_a");
    await resizes(["e", "<"], DOCK, "width", 1);
    await press_to(["e", "l"], "devtools");
    await resizes(["e", "<"], DOCK, "width", -1);
    await refuses(["e", "+"], "No border to move up or down here");
  });

  await run_case("e< and e> change the sidebar panel from the panel and from the page, and an expanded strip from the strip", async () => {
    const panel = `w.document.getElementById("sidebar-box")`;
    const strip = `w.SidebarController.sidebarContainer`;
    on_case_end(async () => {
      await hide_panel();
      await turn_vertical_tabs_off();
    });
    await select_page("p56_graph_a");
    await show_panel("viewHistorySidebar");
    await resizes(["e", ">"], panel, "width", 1);
    await select_page("p56_graph_a");
    await resizes(["e", ">"], panel, "width", -1);
    await hide_panel();
    await chrome(`(async () => Services.prefs.setBoolPref("sidebar.verticalTabs", true))()`);
    await poll_until("the strip to turn vertical and expand", () => chrome(`(async () => { const w = ${W}; return w.gBrowser.tabContainer.verticalMode === true && w.SidebarController._state.launcherExpanded === true; })()`));
    await select_page("p56_graph_a");
    await press_to(["e", "e"], "strip");
    await resizes(["e", ">"], strip, "width", 1);
    await resizes(["e", "<"], strip, "width", -1);
    expect((await module_status()).errors.length === 0, `the module logged: ${(await module_status()).errors.join("; ")}`);
  });

  // Escape in a search box with no list below it goes to the page, as with synced tabs signed out, so Tab leaves that box.
  const PANELS = [
    ["viewHistorySidebar", "history"],
    ["viewBookmarksSidebar", "bookmarks"],
    ["viewTabsSidebar", "synced tabs, signed out", ["-k", "Tab"]],
    ["viewOpenTabsSidebar", "open tabs"],
    ["viewCustomizeSidebar", "Customize"],
  ];
  // Prints where the focus is after Alt+, in the panel, and whether the page gets the next key. It checks nothing.
  const print_focus_page_chord = async (words) => {
    await chrome(`(async () => ${W}.SidebarController.browser.focus())()`);
    const start = await now();
    await press_keys(...ALT(","));
    await sleep(500);
    const mark = events.length;
    await press_keys("-k", "F4");
    await sleep(300);
    const page_got_key = events.slice(mark).some((event) => event.type === "keydown" && event.key === "F4" && event.page_id === "p56_graph_a");
    console.log(`Alt+, in the ${words} panel: ${JSON.stringify({ start, end: await now(), page_has_focus: await in_active_tab("document.hasFocus()"), page_got_key })}`);
  };
  for (const [id, words, leave_keys] of PANELS) {
    await run_case(`ee and ,e go back to the page from the ${words} panel, and ee goes there again`, async () => {
      await chrome(`(async () => Services.prefs.setBoolPref("sidebar.openTabsPanel.enabled", true))()`);
      on_case_end(async () => {
        await chrome(`(async () => Services.prefs.clearUserPref("sidebar.openTabsPanel.enabled"))()`);
        await hide_panel();
      });
      await select_page("p56_graph_a");
      await show_panel(id, leave_keys);
      await press_to(["e", "e"], "page", "p56_graph_a");
      await press_to(["e", "e"], "panel");
      expect((await now()).panel === id, `another panel opened: ${JSON.stringify(await now())}`);
      await leave_search_box(leave_keys);
      await press_to([",", "e"], "page", "p56_graph_a");
      await print_focus_page_chord(words).catch((error) => console.log(`Alt+, in the ${words} panel was not read: ${error.message}`));
    });
  }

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

  await run_case("in the vertical strip ee goes there and back, in a split view to the pane that had the focus, and el goes to the pane beside it", async () => {
    await chrome(`(async () => Services.prefs.setBoolPref("sidebar.verticalTabs", true))()`);
    on_case_end(async () => {
      await chrome(`(async () => { for (const split of ${W}.gBrowser.splitViews) split.unsplitTabs(); })()`);
      await turn_vertical_tabs_off();
    });
    await poll_until("the strip to turn vertical", () => chrome(`(async () => { const w = ${W}; return w.gBrowser.tabContainer.verticalMode === true && w.SidebarController.launcherVisible === true; })()`));
    await hide_panel();
    await select_page("p56_graph_a");
    await press_to(["e", "e"], "strip");
    await press_to(["e", "e"], "page", "p56_graph_a");
    await press_keys("e", "N");
    await poll_until("the two pages to share a split view", () => chrome(`(async () => ${W}.gBrowser.splitViews.length === 1)()`));
    await select_page("p56_graph_b");
    await press_to(["e", "e"], "strip");
    await press_to(["e", "e"], "page", "p56_graph_b");
    await press_to(["e", "h"], "page", "p56_graph_a");
    await press_to(["e", "h"], "strip");
    await press_to(["e", "l"], "page", "p56_graph_a");
    expect((await module_status()).errors.length === 0, `the module logged: ${(await module_status()).errors.join("; ")}`);
  });
}
