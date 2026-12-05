// The pane keys on the browser module (desertfox-panes.js): en opens a split with a new tab, eN splits with the next tab, eu unsplits, e> and e< resize the left pane with the focus in it, e= makes the panes equal, eh and el move between panes, eH and eL swap the panes, e<Space> holds the group, eD and ee focus DevTools and the sidebar, and ex closes both tabs.
// Each key runs in the extension, which sends the request to the module, so every case also crosses the from-extension and from-module lists in a real Firefox.
import { module_steps } from "./browser_module_steps.mjs";
import { evaluate_in_background } from "./rdp.mjs";

export const areas = ["tabs", "keys"];

const W = `Services.wm.getMostRecentWindow("navigator:browser")`;
const DEVTOOLS = `const { require } = ChromeUtils.importESModule("resource://devtools/shared/loader/Loader.sys.mjs"); const { gDevTools } = require("devtools/client/framework/devtools");`;

export async function run_cases(context) {
  const { run_case, setup, expect, poll_until, press_keys, open_page, settle_focus, on_teardown, rdp, extension_id, run_line, events, wait_event, url_of } = context;
  const steps = module_steps(context);
  const { chrome, turn_vertical_tabs_off, module_status } = steps;

  // The tab that shows the test page `id`, as its index in the strip, its split view id (0 for none) and whether it is selected.
  const tab_of = (id) =>
    chrome(`(async () => { const g = ${W}.gBrowser; const tab = g.tabs.find((t) => t.linkedBrowser.currentURI.spec.includes(${JSON.stringify(`id=${id}`)})); return tab ? { index: tab._tPos, split: tab.splitview?.splitViewId ?? 0, selected: tab.selected } : null; })()`);
  const select_page = async (id) => {
    await chrome(`(async () => { const g = ${W}.gBrowser; g.selectedTab = g.tabs.find((t) => t.linkedBrowser.currentURI.spec.includes(${JSON.stringify(`id=${id}`)})); })()`);
    await settle_focus();
  };
  const split_count = () => chrome(`(async () => ${W}.gBrowser.splitViews.length)()`);
  // The first panel's width and the panel area, in CSS pixels, with the first panel's min-width.
  const widths = () =>
    chrome(`(async () => { const w = ${W}; const panels = w.gBrowser.tabpanels; const first = w.document.getElementById(panels.splitViewPanels[0]); return { first: first.getBoundingClientRect().width, area: panels.clientWidth, min: parseFloat(w.getComputedStyle(first).minWidth) || 0 }; })()`);
  // The module answers each request on its own list, so a refusal shows there even though the extension only shows it as a message.
  const last_reply = async () => ((await steps.session_value("desertfox_browser_module_from_module")) ?? []).at(-1) ?? null;

  await setup("turn the module on and open two test pages", async () => {
    await steps.turn_on_module();
    expect((await module_status()).features.includes("desertfox-panes.js"), `the pane feature is not loaded: ${JSON.stringify(await module_status())}`);
    await open_page("page", "p55_a", { new_tab: true });
    await open_page("page", "p55_b", { new_tab: true });
    await select_page("p55_a");
  });

  await run_case("en splits the tab with a new open tabs picker, and eu from the page unsplits and drops the picker", async () => {
    const before = await split_count();
    await press_keys("en");
    await poll_until("a split view with the open tabs picker selected", async () => (await split_count()) === before + 1 && (await steps.selected_spec()) === "about:opentabs");
    const split = (await tab_of("p55_a")).split;
    expect(split > 0, "the page is not in the new split view");
    await select_page("p55_a");
    await press_keys("eu");
    await poll_until("the split view to end", async () => (await split_count()) === before && (await tab_of("p55_a")).split === 0);
    expect((await chrome(`(async () => ${W}.gBrowser.tabs.some((t) => t.linkedBrowser.currentURI.spec === "about:opentabs"))()`)) === false, "the open tabs picker stayed after eu");
  });

  await run_case("eu on a tab that is not in a split view is refused with the module's reason", async () => {
    await select_page("p55_a");
    await press_keys("eu");
    await poll_until("the module's refusal", async () => (await last_reply())?.error === "This tab is not in a split view");
  });

  await run_case("el with no split view and nothing docked on the right is refused, as the sidebar sits on the left", async () => {
    await select_page("p55_a");
    await press_keys("el");
    await poll_until("the module's refusal", async () => (await last_reply())?.error === "Nothing to focus on the right");
  });

  await run_case("eN splits the tab with the tab after it", async () => {
    await select_page("p55_a");
    await press_keys("eN");
    await poll_until("the two pages to share a split view", async () => {
      const [a, b] = [await tab_of("p55_a"), await tab_of("p55_b")];
      return a.split > 0 && a.split === b.split;
    });
    // The resize, focus and close cases act on this split.
  }, { setup: true });

  await run_case("e> widens the left pane by 5 percent of the panel area, e< narrows it back, and a long widen stops at the other pane's min-width", async () => {
    await select_page("p55_a");
    const start = await widths();
    await press_keys("e>");
    await poll_until("the left pane to widen one step", async () => Math.abs((await widths()).first - (start.first + 0.05 * start.area)) <= 2);
    await press_keys("e<");
    await poll_until("the left pane to come back", async () => Math.abs((await widths()).first - start.first) <= 2);
    await press_keys("20e>");
    await poll_until("the left pane to stop at the limit", async () => Math.abs((await widths()).first - (start.area - start.min)) <= 2);
  });

  await run_case("e= gives the two panes equal widths after a resize", async () => {
    await select_page("p55_a");
    const second_width = () => chrome(`(async () => { const w = ${W}; return w.document.getElementById(w.gBrowser.tabpanels.splitViewPanels[1]).getBoundingClientRect().width; })()`);
    const start = await widths();
    // The case before leaves the left pane at its widest, so this one narrows it.
    await press_keys("e<");
    await poll_until("the left pane to narrow", async () => (await widths()).first < start.first - 10);
    await press_keys("e=");
    await poll_until("the panes to have equal widths", async () => Math.abs((await widths()).first - (await second_width())) <= 2);
  });

  await run_case("e<Space> holds the Pane group, so <<< narrows the left pane three steps", async () => {
    await select_page("p55_a");
    const start = await widths();
    on_teardown(() => press_keys("-k", "Escape"));
    await press_keys("e", " ");
    for (let step = 1; step <= 3; step++) {
      await press_keys("<");
      await poll_until(`the left pane to narrow ${step} steps`, async () => Math.abs((await widths()).first - (start.first - step * 0.05 * start.area)) <= 2 * step);
    }
    await press_keys("-k", "Escape");
  });

  await run_case("eh and el move the focus between the split panes", async () => {
    await select_page("p55_a");
    await press_keys("el");
    await poll_until("the right pane to be selected", async () => (await tab_of("p55_b"))?.selected === true);
    await settle_focus();
    await press_keys("eh");
    await poll_until("the left pane to be selected", async () => (await tab_of("p55_a"))?.selected === true);
  });

  // Where the page `id` shows, by its panel's left edge, and whether its <browser> holds the window's focus.
  const pane_of = (id) =>
    chrome(`(async () => { const w = ${W}; const tab = w.gBrowser.tabs.find((t) => t.linkedBrowser.currentURI.spec.includes(${JSON.stringify(`id=${id}`)})); return { left: w.document.getElementById(tab.linkedPanel).getBoundingClientRect().left, selected: tab.selected, focused: w.document.commandDispatcher.focusedElement === tab.linkedBrowser }; })()`);
  const a_is_right = async () => (await pane_of("p55_a")).left > (await pane_of("p55_b")).left;

  await run_case("eL and eH swap the split panes, keep the moved pane selected and focused, and refuse the side it is on", async () => {
    await select_page("p55_a");
    expect(!(await a_is_right()), "the first page does not start on the left");
    const reply_before = (await last_reply())?.reply_to;
    await press_keys("eL");
    await poll_until("the module to answer eL with ok", async () => {
      const reply = await last_reply();
      return reply?.reply_to !== reply_before && reply?.ok === true;
    });
    await poll_until("the first page to show on the right", a_is_right);
    await poll_until("the moved pane to keep the selection and the focus", async () => {
      const a = await pane_of("p55_a");
      return a.selected && a.focused;
    });
    await settle_focus();
    await press_keys("eL");
    await poll_until("the module's refusal", async () => (await last_reply())?.error === "This pane is already on the right");
    await press_keys("eH");
    await poll_until("the first page to show on the left again", async () => !(await a_is_right()));
    expect((await pane_of("p55_a")).focused, "the focus left the moved pane after eH");
  });

  await run_case("e<Space> holds the Pane group, so LH swaps the panes there and back", async () => {
    await select_page("p55_a");
    on_teardown(() => press_keys("-k", "Escape"));
    await press_keys("e", " ");
    await press_keys("L");
    await poll_until("the first page to show on the right", a_is_right);
    await press_keys("H");
    await poll_until("the first page to show on the left again", async () => !(await a_is_right()));
    await press_keys("-k", "Escape");
  });

  await run_case("eD and ej put the focus in the bottom-docked toolbox, ek goes up to the page, and ej refuses with a side dock", async () => {
    await select_page("p55_a");
    on_teardown(() => chrome(`(async () => { ${DEVTOOLS} for (const tab of ${W}.gBrowser.tabs) await gDevTools.closeToolboxForTab(tab); })()`));
    // The first toolbox takes longer than one debugger call may run, so the call starts it and the case waits for it.
    await chrome(`(async () => { ${DEVTOOLS} void gDevTools.showToolboxForTab(${W}.gBrowser.selectedTab, { toolId: "inspector", hostType: "bottom" }); })()`);
    await poll_until("the docked Inspector to open", () => chrome(`(async () => { ${DEVTOOLS} const toolbox = gDevTools.getToolboxForTab(${W}.gBrowser.selectedTab); return toolbox?.hostType === "bottom" && !!toolbox.getPanel("inspector"); })()`), { timeout_ms: 15000 });
    // The Inspector, not the console: the console input takes e as text, so ek would type there. A new toolbox takes the focus, and the key goes to the page.
    await chrome(`(async () => ${W}.gBrowser.selectedBrowser.focus())()`);
    await settle_focus();
    const focused = () => chrome(`(async () => String(${W}.document.commandDispatcher.focusedWindow?.location?.href ?? ""))()`);
    expect(!/devtools/.test(await focused()), `the focus is in DevTools before eD: ${await focused()}`);
    await press_keys("eD");
    await poll_until("the focus to move into DevTools", async () => /devtools/.test(await focused()));
    await press_keys("ek");
    await poll_until("the focus to return to the page", async () => !/devtools/.test(await focused())).catch(async (error) => { throw new Error(`${error.message} (focus ${await focused()}, last reply ${JSON.stringify(await last_reply())})`); });
    const page_has_focus = await chrome(`(async () => { const b = ${W}.gBrowser.selectedBrowser; return ${W}.document.commandDispatcher.focusedElement === b; })()`);
    expect(page_has_focus, "ek left the focus outside the page's browser");
    await press_keys("ej");
    await poll_until("ej to move the focus into DevTools", async () => /devtools/.test(await focused()));
    await press_keys("ek");
    await poll_until("the focus to return to the page after ej", async () => !/devtools/.test(await focused()));
    // A side dock has nothing below the page.
    await chrome(`(async () => { ${DEVTOOLS} await gDevTools.getToolboxForTab(${W}.gBrowser.selectedTab).switchHost("right"); })()`);
    await poll_until("DevTools to dock on the right", () => chrome(`(async () => { ${DEVTOOLS} return gDevTools.getToolboxForTab(${W}.gBrowser.selectedTab)?.hostType === "right"; })()`), { timeout_ms: 10000 });
    await chrome(`(async () => ${W}.gBrowser.selectedBrowser.focus())()`);
    await settle_focus();
    await press_keys("ej");
    await poll_until("the module's refusal", async () => (await last_reply())?.error === "Nothing to focus below");
    expect(!/devtools/.test(await focused()), `ej moved the focus into a side-docked DevTools: ${await focused()}`);
  });

  // The focused element, followed into frames as the module does, as "tag#id[role]@document", and whether it is the Inspector's markup tree (#root > [role=tree]).
  const FOCUS = `const deep = (doc) => { let a = doc?.activeElement; while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement; return a; }; let el = ${W}.document.commandDispatcher.focusedElement ?? deep(${W}.document); while ((el?.localName === "browser" || el?.localName === "iframe") && !el.isRemoteBrowser && el.contentDocument) { const inner = deep(el.contentDocument); if (!inner) break; el = inner; } const described = el ? el.localName + (el.id ? "#" + el.id : "") + (el.getAttribute("role") ? "[" + el.getAttribute("role") + "]" : "") + "@" + String(el.ownerDocument.location?.href).split("/").pop() : "none"; const on_tree = el?.getAttribute("role") === "tree" && el.parentElement?.id === "root";`;
  const focus_now = () => chrome(`(async () => { ${FOCUS} return { described, on_tree }; })()`);
  const tree_has_focus = async () => (await focus_now()).on_tree;
  const TOOLBOX = `${DEVTOOLS} const tb = gDevTools.getToolboxForTab(${W}.gBrowser.selectedTab);`;
  const close_toolboxes = () => chrome(`(async () => { ${DEVTOOLS} for (const tab of ${W}.gBrowser.tabs) await gDevTools.closeToolboxForTab(tab); })()`);
  const open_bottom_toolbox = async (tool) => {
    await close_toolboxes();
    await select_page("p55_a");
    on_teardown(close_toolboxes);
    await chrome(`(async () => { ${DEVTOOLS} void gDevTools.showToolboxForTab(${W}.gBrowser.selectedTab, { toolId: ${JSON.stringify(tool)}, hostType: "bottom" }); })()`);
    await poll_until(`the docked ${tool} to open`, () => chrome(`(async () => { ${TOOLBOX} return tb?.hostType === "bottom" && !!tb.getPanel(${JSON.stringify(tool)}) && tb.currentToolId === ${JSON.stringify(tool)}; })()`), { timeout_ms: 15000 });
    // The Inspector draws its markup frame a moment after the panel exists.
    if (tool === "inspector") await poll_until("the markup tree to draw", () => chrome(`(async () => { ${TOOLBOX} return !!tb.getPanel("inspector").markup?.doc?.querySelector("#root > [role=tree]"); })()`));
  };
  // The node the markup tree has selected, once a key has moved it.
  const selected_name = () => chrome(`(async () => { ${TOOLBOX} return tb.getPanel("inspector").selection.nodeFront?.displayName ?? null; })()`);
  const select_html_node = () =>
    chrome(`(async () => { ${TOOLBOX} const inspector = tb.getPanel("inspector"); const node = await inspector.walker.querySelector(inspector.walker.rootNode, "html"); await inspector.selection.setNodeFront(node, { reason: "test" }); return inspector.selection.nodeFront?.displayName; })()`);

  await run_case("eD with the Inspector leaves the markup tree focused, and j moves the selection", async () => {
    await open_bottom_toolbox("inspector");
    await poll_until("the html node to be selected", async () => (await select_html_node()) === "html");
    await chrome(`(async () => ${W}.gBrowser.selectedBrowser.focus())()`);
    await settle_focus();
    await press_keys("eD");
    await poll_until("the markup tree to hold the focus", tree_has_focus).catch(async (error) => { throw new Error(`${error.message} (focus ${JSON.stringify(await focus_now())})`); });
    await press_keys("j");
    await poll_until("j to move the selection off html", async () => (await selected_name()) !== "html");
  });

  await run_case("selecting the Inspector from the console puts the focus on the markup tree", async () => {
    await open_bottom_toolbox("webconsole");
    await chrome(`(async () => { ${TOOLBOX} await tb.selectTool("inspector"); })()`);
    await poll_until("the markup tree to hold the focus", tree_has_focus).catch(async (error) => { throw new Error(`${error.message} (focus ${JSON.stringify(await focus_now())})`); });
  });

  // Firefox gives a tool's frame back the element the user left in it, so eD on a left search box must not take it away.
  await run_case("eD keeps the search box the user left in the Inspector", async () => {
    await open_bottom_toolbox("inspector");
    await chrome(`(async () => { ${TOOLBOX} const inspector = tb.getPanel("inspector"); inspector.panelWin.focus(); inspector.searchBox.focus(); })()`);
    await poll_until("the search box to hold the focus", async () => (await focus_now()).described.startsWith("input#inspector-searchbox"));
    await chrome(`(async () => ${W}.gBrowser.selectedBrowser.focus())()`);
    await settle_focus();
    await press_keys("eD");
    await poll_until("the focus to move into DevTools", async () => /devtools/.test(await chrome(`(async () => String(${W}.document.commandDispatcher.focusedWindow?.location?.href ?? ""))()`)));
    // Give a late move of the focus time to show.
    await new Promise((resolve) => setTimeout(resolve, 500));
    const now = await focus_now();
    expect(now.described.startsWith("input#inspector-searchbox"), `eD took the focus from the search box: ${JSON.stringify(now)}`);
  });

  await run_case("F12 on a closed toolbox with the Inspector last used puts the focus on the markup tree", async () => {
    await close_toolboxes();
    await chrome(`(async () => { Services.prefs.setCharPref("devtools.toolbox.host", "bottom"); Services.prefs.setCharPref("devtools.toolbox.selectedTool", "inspector"); })()`);
    on_teardown(() => chrome(`(async () => { Services.prefs.clearUserPref("devtools.toolbox.host"); Services.prefs.clearUserPref("devtools.toolbox.selectedTool"); })()`));
    await select_page("p55_a");
    on_teardown(close_toolboxes);
    await chrome(`(async () => ${W}.gBrowser.selectedBrowser.focus())()`);
    await settle_focus();
    await press_keys("-k", "F12");
    await poll_until("the markup tree to hold the focus", tree_has_focus, { timeout_ms: 15000 }).catch(async (error) => { throw new Error(`${error.message} (focus ${JSON.stringify(await focus_now())})`); });
  });

  await run_case("a tab switch with the Inspector open leaves the focus on the page", async () => {
    await open_bottom_toolbox("inspector");
    await select_page("p55_b");
    await select_page("p55_a");
    await new Promise((resolve) => setTimeout(resolve, 500));
    const page_has_focus = await chrome(`(async () => { const w = ${W}; return w.document.commandDispatcher.focusedElement === w.gBrowser.selectedBrowser; })()`);
    expect(page_has_focus, `a tab switch moved the focus off the page: ${JSON.stringify(await focus_now())}`);
  });

  await run_case("ee opens the closed sidebar and puts the focus in it", async () => {
    const sidebar_open = () => chrome(`(async () => ${W}.SidebarController.isOpen)()`);
    on_teardown(() => chrome(`(async () => { const w = ${W}; if (w.SidebarController.isOpen) w.SidebarController.hide(); })()`));
    await chrome(`(async () => { ${DEVTOOLS} for (const tab of ${W}.gBrowser.tabs) await gDevTools.closeToolboxForTab(tab); const w = ${W}; if (w.SidebarController.isOpen) w.SidebarController.hide(); })()`);
    await poll_until("the sidebar to be closed", async () => (await sidebar_open()) === false);
    await select_page("p55_a");
    await press_keys("ee");
    const focus_in_sidebar = () => chrome(`(async () => { const w = ${W}; const active = w.document.activeElement; return !!active && !!w.document.getElementById("sidebar")?.contains(active); })()`);
    await poll_until("the sidebar to open with the focus in it", async () => (await sidebar_open()) && (await focus_in_sidebar()));
    // The sidebar runs no content script and the module takes single keys only, so no e key reaches DesertFox from there. The next case needs the page focused.
    await chrome(`(async () => { const w = ${W}; w.SidebarController.hide(); w.gBrowser.selectedBrowser.focus(); })()`);
  });

  await run_case("ee with vertical tabs and no panel puts the DOM focus on the strip, and j then moves the strip's focus", async () => {
    await chrome(`(async () => { Services.prefs.setBoolPref("sidebar.verticalTabs", true); })()`);
    on_teardown(async () => {
      await chrome(`(async () => { const w = ${W}; if (w.SidebarController.isOpen) w.SidebarController.hide(); })()`);
      await turn_vertical_tabs_off();
    });
    await poll_until("the strip to turn vertical", () => chrome(`(async () => ${W}.gBrowser.tabContainer.verticalMode === true)()`));
    await chrome(`(async () => { const w = ${W}; if (w.SidebarController.isOpen) w.SidebarController.hide(); })()`);
    await poll_until("the sidebar panel to be closed and the launcher to show", () => chrome(`(async () => { const s = ${W}.SidebarController; return !s.isOpen && s.launcherVisible === true; })()`));
    await select_page("p55_a");
    const strip = () =>
      chrome(`(async () => { const w = ${W}; const c = w.gBrowser.tabContainer; const items = c.ariaFocusableItems; const active = w.document.commandDispatcher.focusedElement; return { focused: items.indexOf(c.ariaFocusedItem), selected: items.indexOf(w.gBrowser.selectedTab), count: items.length, dom_in_strip: !!active?.closest?.("#tabbrowser-tabs"), panel_open: w.SidebarController.isOpen }; })()`);
    expect((await strip()).dom_in_strip === false, `the DOM focus starts in the strip: ${JSON.stringify(await strip())}`);
    await press_keys("ee");
    await poll_until("the DOM focus to land on the strip with no panel open", async () => {
      const now = await strip();
      return now.dom_in_strip && !now.panel_open;
    });
    const start = await strip();
    expect(start.count >= 2 && start.focused === start.selected, `the strip focus is not on the selected tab: ${JSON.stringify(start)}`);
    await press_keys("j");
    await poll_until("j to move the strip's focus to the next item", async () => (await strip()).focused === start.selected + 1);
    await press_keys("-k", "Escape");
  });

  await run_case("ex closes both tabs of the split view", async () => {
    await chrome(`(async () => { ${DEVTOOLS} for (const tab of ${W}.gBrowser.tabs) await gDevTools.closeToolboxForTab(tab); })()`);
    await select_page("p55_a");
    await press_keys("ex");
    await poll_until("both pages to close", async () => (await tab_of("p55_a")) === null && (await tab_of("p55_b")) === null);
    expect((await module_status()).errors.length === 0, `the module logged: ${(await module_status()).errors.join("; ")}`);
  });

  await run_case("ex on a split view of every shown tab shows the other workspace, and the window stays", async () => {
    const background = (code) => evaluate_in_background(rdp, extension_id, code);
    const mark = events.length;
    const { window_id, hidden_id } = await background(`browser.windows.create({ url: ${JSON.stringify(url_of("page", "p55_hid"))} }).then((win) => ({ window_id: win.id, hidden_id: win.tabs[0].id }))`);
    on_teardown(async () => {
      await background(`(async () => {
        if ((await browser.windows.getAll()).some((win) => win.id === ${window_id})) await browser.windows.remove(${window_id});
        const tabs = await browser.tabs.query({});
        const hidden = tabs.filter((tab) => tab.hidden).map((tab) => tab.id);
        if (hidden.length > 0) await browser.tabs.show(hidden);
        for (const tab of tabs) await browser.sessions.removeTabValue(tab.id, "workspace");
        for (const win of await browser.windows.getAll()) for (const value of ["workspace_active", "workspace_previous", "workspace_left_at"]) await browser.sessions.removeWindowValue(win.id, value);
        await browser.storage.local.remove("desertfox_workspaces");
        await browser.storage.session.remove("desertfox_workspace_seen");
      })()`);
      await steps.wait_main_window_focus();
    });
    await wait_event(mark, (event) => event.type === "tree_read" && event.page_id === "p55_hid", "content script ready on p55_hid", 8000);
    await settle_focus({ tab_id: hidden_id, keys_page_id: "p55_hid" });
    await run_line(":workspace.new p55_ws");
    await poll_until("the first workspace to hide", () => background(`browser.tabs.get(${hidden_id}).then((tab) => tab.hidden)`));
    const blank_id = await background(`browser.tabs.query({ windowId: ${window_id}, active: true }).then((tabs) => tabs[0].id)`);
    await open_page("page", "p55_c", { new_tab: true });
    await open_page("page", "p55_d", { new_tab: true });
    await background(`browser.tabs.remove(${blank_id})`);
    const shown_ids = () => background(`browser.tabs.query({ windowId: ${window_id}, hidden: false }).then((tabs) => tabs.map((tab) => tab.id))`);
    await poll_until("the pair to be every shown tab", async () => (await shown_ids()).length === 2);
    await chrome(`(async () => { const g = ${W}.gBrowser; const tab = (id) => g.tabs.find((t) => t.linkedBrowser.currentURI.spec.includes("id=" + id)); g.addTabSplitView([tab("p55_c"), tab("p55_d")]); })()`);
    await select_page("p55_c");
    const pair = await shown_ids();
    await press_keys("ex");
    await poll_until("both panes to close", () => background(`browser.tabs.query({}).then((tabs) => !tabs.some((tab) => ${JSON.stringify(pair)}.includes(tab.id)))`));
    const left = await background(`(async () => (await browser.windows.getAll()).some((win) => win.id === ${window_id}) ? (await browser.tabs.query({ windowId: ${window_id} })).map(({ id, hidden, active }) => ({ id, hidden, active })) : null)()`);
    expect(left !== null, "the window closed with its hidden workspace");
    expect(JSON.stringify(left) === JSON.stringify([{ id: hidden_id, hidden: false, active: true }]), `the window holds ${JSON.stringify(left)}`);
    await settle_focus();
  });
}
