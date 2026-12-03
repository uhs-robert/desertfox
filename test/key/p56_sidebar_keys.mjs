// The browser module's sidebar keys with real keys: j, k, Enter, d, / and Escape in the history and open tabs panels and in the vertical tab strip, and ;c over the history rows and the default bookmarks tree.
// The sidebar table is the one the extension builds from the default keymap's sidebar mode.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { module_steps } from "./browser_module_steps.mjs";

export const areas = ["keys", "tabs"];

const W = `Services.wm.getMostRecentWindow("navigator:browser")`;
const STATE_KEY = "desertfox_browser_module_state";
// Names an element for a failure message and for comparing two focus reads.
const HELPERS = `
  const w = ${W};
  const name = (n) => n ? n.localName + (n.id ? "#" + n.id : "") + (n.dataset?.guid ? "@" + n.dataset.guid : "") + (n.getAttribute?.("aria-label") ? "[" + n.getAttribute("aria-label") + "]" : "") : null;
  const deep = (doc) => { let a = doc?.activeElement; while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement; return a; };
`;

export async function run_cases(context) {
  const { run_case, setup, expect, poll_until, press_keys, sleep, open_page, on_teardown, config_copy, load_config_dir, config_dir } = context;
  const steps = module_steps(context);
  const { chrome, turn_vertical_tabs_off, session_value, set_session_value, module_status } = steps;

  // The background writes the table with the state once the module is on.
  async function sidebar_table_ready() {
    await poll_until("the state to carry the sidebar table", async () => ((await session_value(STATE_KEY))?.sidebar_keys?.length ?? 0) === 18, { timeout_ms: 5000 });
  }

  const focus = () =>
    chrome(`(async () => { ${HELPERS}
      const doc = w.SidebarController.browser.contentDocument;
      const panel_focus = deep(doc);
      const input = panel_focus?.localName === "input" ? panel_focus : null;
      const page = w.document.activeElement === w.gBrowser.selectedBrowser;
      return { url: doc?.documentURI ?? null, panel: name(panel_focus), value: input?.value ?? null, window: name(w.document.commandDispatcher.focusedElement), page, in_panel: w.document.activeElement === w.SidebarController.browser };
    })()`);
  const show_panel = async (id) => {
    await chrome(`(async () => { const w = ${W}; w.focus(); await w.SidebarController.show(${JSON.stringify(id)}); })()`);
    await poll_until(`the ${id} search box to take the focus`, async () => (await focus()).value !== null, { timeout_ms: 5000 });
  };
  const hide_panel = () => chrome(`(async () => { const w = ${W}; if (w.SidebarController.isOpen) w.SidebarController.hide(); w.gBrowser.selectedBrowser.focus(); })()`);
  const clear_search = () => chrome(`(async () => { ${HELPERS} const input = deep(w.SidebarController.browser.contentDocument); if (input?.localName === "input") { input.value = ""; input.dispatchEvent(new w.Event("input", { bubbles: true, composed: true })); } })()`);
  // The chrome hint labels that sit over a history row: the label text and the row's address.
  const row_labels = () =>
    chrome(`(async () => { ${HELPERS}
      const frame = w.SidebarController.browser.getBoundingClientRect();
      const rows = [];
      const walk = (root) => { for (const el of root.querySelectorAll("*")) { if (el.localName === "sidebar-tab-row") rows.push(el); if (el.shadowRoot) walk(el.shadowRoot); } };
      walk(w.SidebarController.browser.contentDocument);
      const out = [];
      for (const host of w.document.querySelectorAll(".desertfox-chrome-hints")) {
        for (const node of host.openOrClosedShadowRoot.querySelectorAll(".desertfox-hint")) {
          const box = node.getBoundingClientRect();
          let best = null, distance = Infinity;
          for (const row of rows) {
            const r = row.getBoundingClientRect();
            const off = Math.abs(r.left + frame.left - box.left) + Math.abs(r.top + frame.top - box.top);
            if (off < distance) [best, distance] = [row, off];
          }
          if (distance <= 4) out.push({ text: node.textContent, url: best.url ?? null });
        }
      }
      return out;
    })()`);
  const selected_page = () => chrome(`(async () => ${W}.gBrowser.selectedBrowser.currentURI.spec)()`);
  const tab_count = () => chrome(`(async () => ${W}.gBrowser.tabs.length)()`);
  const debug = async () => JSON.stringify({ focus: await focus(), status: await module_status() });
  const explain = async (wait) => {
    try {
      await wait;
    } catch (error) {
      throw new Error(`${error.message}: ${await debug()}`);
    }
  };

  // Escape takes the focus from the search box to the panel's list, where j and k move it.
  async function into_list() {
    await clear_search();
    await press_keys("-k", "Escape");
    await explain(poll_until("Escape to move the focus from the search box to the list", async () => {
      const now = await focus();
      return now.value === null && now.panel !== null;
    }));
  }

  // Presses `key` and waits for the panel's focus to move off `from`.
  async function moves(key, from) {
    await press_keys(key);
    await explain(poll_until(`${key} to move the focus in the panel`, async () => (await focus()).panel !== from));
    return (await focus()).panel;
  }

  async function to_row(what) {
    let row = (await focus()).panel;
    for (let step = 0; step < 6 && !/row/.test(row ?? ""); step++) row = await moves("j", row);
    expect(/row/.test(row ?? ""), `j found no ${what} row: ${await debug()}`);
  }

  await setup("turn the module on, open two pages and set the sidebar table", async () => {
    await steps.turn_on_module();
    expect((await module_status()).features.includes("desertfox-sidebar.js"), `the sidebar feature is not loaded: ${JSON.stringify(await module_status())}`);
    await open_page("page", "p56_a", { new_tab: false });
    await open_page("page", "p56_b", { new_tab: true });
    on_teardown(hide_panel);
  });

  await run_case("in the history panel a typed j stays text, Escape moves to the list and / focuses the search box", async () => {
    await sidebar_table_ready();
    await show_panel("viewHistorySidebar");
    await press_keys("j");
    await poll_until("j to type into the search box", async () => (await focus()).value === "j");
    await into_list();
    await press_keys("/");
    await explain(poll_until("/ to focus the search box", async () => (await focus()).value !== null));
    await hide_panel();
  });

  await run_case("in the history panel j and k move, Enter opens a page and Escape goes back to the page", async () => {
    await sidebar_table_ready();
    await chrome(`(async () => { const w = ${W}; w.gBrowser.selectedTab = w.gBrowser.tabs[0]; })()`);
    await show_panel("viewHistorySidebar");
    await into_list();
    const start = (await focus()).panel;
    const second = await moves("j", start);
    const back = await moves("k", second);
    expect(back === start, `k went to ${back}, not back to ${start}`);
    // A row of the page the tab already shows would load nothing new, so j goes on to a row of the other page.
    const row_url = () => chrome(`(async () => { ${HELPERS} return deep(w.SidebarController.browser.contentDocument)?.url ?? null; })()`);
    await to_row("history");
    const before = await selected_page();
    for (let step = 0; step < 6 && [null, before].includes(await row_url()); step++) await moves("j", (await focus()).panel);
    const target = await row_url();
    expect(target !== null && target !== before, `j found no history row of another page: ${await debug()}`);
    await press_keys("-k", "Return");
    await explain(poll_until("Enter to load the history row in the tab", async () => (await selected_page()) === target, { timeout_ms: 5000 }));
    await chrome(`(async () => { ${W}.SidebarController.browser.focus(); })()`);
    await press_keys("-k", "Escape");
    await explain(poll_until("Escape to give the focus back to the page", async () => (await focus()).page));
    await hide_panel();
  });

  await run_case("in the history list ;c labels the rows and a row's label opens that page in the tab", async () => {
    await sidebar_table_ready();
    await chrome(`(async () => { const w = ${W}; w.gBrowser.selectedTab = w.gBrowser.tabs[0]; })()`);
    await show_panel("viewHistorySidebar");
    await into_list();
    on_teardown(async () => {
      if ((await row_labels()).length > 0) await press_keys("-k", "Escape");
    });
    const before = await selected_page();
    await press_keys(";", "c");
    await explain(poll_until(";c to label the history rows", async () => (await row_labels()).length > 0, { timeout_ms: 4000 }));
    // A pick counts the label's letters only after the labels have shown a while.
    await sleep(450);
    const labels = await row_labels();
    const pick = labels.find((label) => label.url !== null && label.url !== before);
    expect(pick !== undefined, `no row label names a page other than ${before}: ${JSON.stringify(labels)}`);
    await press_keys(...pick.text.split(""));
    await explain(poll_until("the row's label to open its page in the tab", async () => (await selected_page()) === pick.url, { timeout_ms: 5000 }));
    await hide_panel();
  });

  // The labels over the default bookmarks tree: each label's text with the row it sits on, read as the tree draws the row.
  const tree_labels = () =>
    chrome(`(async () => { ${HELPERS}
      const frame = w.SidebarController.browser.getBoundingClientRect();
      const tree = w.SidebarController.browser.contentDocument.getElementById("bookmarks-view");
      if (!tree) return [];
      const body = tree.treeBody.getBoundingClientRect();
      const column = tree.columns.getFirstColumn();
      const rows = [];
      for (let row = tree.getFirstVisibleRow(); row <= Math.min(tree.getLastVisibleRow(), tree.view.rowCount - 1); row++) {
        const cell = tree.getCoordsForCellItem(row, column, "text");
        const node = tree.view.nodeForTreeIndex(row);
        rows.push({ left: frame.left + body.left + cell.x, top: frame.top + body.top + cell.y, title: node.title, uri: node.uri });
      }
      const out = [];
      for (const host of w.document.querySelectorAll(".desertfox-chrome-hints")) {
        for (const node of host.openOrClosedShadowRoot.querySelectorAll(".desertfox-hint")) {
          const box = node.getBoundingClientRect();
          const row = rows.find((one) => Math.abs(one.left - box.left) + Math.abs(one.top - box.top) <= 4);
          if (row) out.push({ text: node.textContent, title: row.title, uri: row.uri });
        }
      }
      return out;
    })()`);
  // Opens the three root folders of the tree, which holds the seeded bookmarks, from the last row up so the indexes stay put.
  const open_roots = () =>
    chrome(`(async () => {
      const tree = ${W}.SidebarController.browser.contentDocument.getElementById("bookmarks-view");
      for (let row = tree.view.rowCount - 1; row >= 0; row--) {
        if (tree.view.getLevel(row) === 0 && tree.view.isContainer(row) && !tree.view.isContainerOpen(row)) tree.view.toggleOpenState(row);
      }
      return tree.view.rowCount;
    })()`);
  const folder_open = () =>
    chrome(`(async () => { const tree = ${W}.SidebarController.browser.contentDocument.getElementById("bookmarks-view");
      for (let row = 0; row < tree.view.rowCount; row++) if (tree.view.nodeForTreeIndex(row).title === "tree folder") return tree.view.isContainerOpen(row);
      return null;
    })()`);

  await run_case("in the bookmarks tree ;c labels the rows, a bookmark's label opens the page and a folder's label opens the folder", async () => {
    await sidebar_table_ready();
    await chrome(`(async () => {
      const { PlacesUtils } = ChromeUtils.importESModule("resource://gre/modules/PlacesUtils.sys.mjs");
      Services.prefs.setBoolPref("sidebar.updatedBookmarks.enabled", false);
      const mark = await PlacesUtils.bookmarks.insert({ parentGuid: PlacesUtils.bookmarks.unfiledGuid, url: "about:robots", title: "tree mark" });
      const folder = await PlacesUtils.bookmarks.insert({ parentGuid: PlacesUtils.bookmarks.unfiledGuid, type: PlacesUtils.bookmarks.TYPE_FOLDER, title: "tree folder" });
      const inner = await PlacesUtils.bookmarks.insert({ parentGuid: folder.guid, url: "about:mozilla", title: "tree inner" });
      Services.desertfox_key_test_tree_bookmarks = [mark.guid, folder.guid, inner.guid];
      ${W}.gBrowser.selectedTab = ${W}.gBrowser.tabs[0];
    })()`);
    on_teardown(() =>
      chrome(`(async () => {
        const { PlacesUtils } = ChromeUtils.importESModule("resource://gre/modules/PlacesUtils.sys.mjs");
        for (const guid of Services.desertfox_key_test_tree_bookmarks ?? []) await PlacesUtils.bookmarks.remove(guid).catch(() => {});
        delete Services.desertfox_key_test_tree_bookmarks;
        Services.prefs.clearUserPref("sidebar.updatedBookmarks.enabled");
      })()`),
    );
    await show_panel("viewBookmarksSidebar");
    expect((await focus()).url?.endsWith("bookmarksSidebar.xhtml"), `the bookmarks panel is not the tree: ${JSON.stringify(await focus())}`);
    expect((await open_roots()) > 3, "the roots did not open");
    await into_list();
    on_teardown(async () => {
      if ((await tree_labels()).length > 0) await press_keys("-k", "Escape");
    });
    await press_keys(";", "c");
    await explain(poll_until(";c to label the bookmark rows", async () => (await tree_labels()).some((label) => label.title === "tree mark"), { timeout_ms: 4000 }));
    await sleep(450);
    const mark = (await tree_labels()).find((label) => label.title === "tree mark");
    await press_keys(...mark.text.split(""));
    await explain(poll_until("the bookmark's label to open its page in the tab", async () => (await selected_page()) === "about:robots", { timeout_ms: 5000 }));

    // Opening a bookmark moves the focus to the page, as Enter does, so the focus goes back to the tree by hand.
    expect((await folder_open()) === false, "the folder is open before its label was picked");
    await chrome(`(async () => { ${W}.SidebarController.browser.contentDocument.getElementById("bookmarks-view").focus(); })()`);
    await explain(poll_until("the tree to take the focus", async () => /^tree/.test((await focus()).panel ?? "") && (await focus()).in_panel));
    await press_keys(";", "c");
    await explain(poll_until(";c to label the rows again", async () => (await tree_labels()).some((label) => label.title === "tree folder"), { timeout_ms: 4000 }));
    await sleep(450);
    const folder = (await tree_labels()).find((label) => label.title === "tree folder");
    await press_keys(...folder.text.split(""));
    await explain(poll_until("the folder's label to open the folder", async () => (await folder_open()) === true, { timeout_ms: 5000 }));
    await hide_panel();
    // The bookmark's page has no DesertFox page code, so the keys of the cases after this one need the test page back.
    await open_page("page", "p56_a", { new_tab: false });
  });

  await run_case("in the history list e then L moves the sidebar to the right and e then H back, and e in the search box types", async () => {
    await sidebar_table_ready();
    const at_start = () => chrome(`(async () => Services.prefs.getBoolPref("sidebar.position_start", true))()`);
    on_teardown(() => chrome(`(async () => Services.prefs.clearUserPref("sidebar.position_start"))()`));
    await show_panel("viewHistorySidebar");
    await press_keys("e");
    await poll_until("e to type into the search box", async () => (await focus()).value === "e");
    await clear_search();
    await into_list();
    expect(await at_start(), "the sidebar does not start at the start side");
    await press_keys("e", "L");
    await explain(poll_until("eL to move the sidebar to the end", async () => !(await at_start()), { timeout_ms: 5000 }));
    await sleep(500);
    await chrome(`(async () => { ${W}.SidebarController.browser.focus(); })()`);
    await explain(poll_until("the focus to be in the sidebar", async () => (await focus()).in_panel));
    await press_keys("e", "H");
    await explain(poll_until("eH to move the sidebar back", async () => await at_start(), { timeout_ms: 5000 }));
    await hide_panel();
  });

  await run_case("in the history list, with the pane group moved to Q, Q then L moves the sidebar to the right and Q then H back", async () => {
    const dir = config_copy();
    writeFileSync(join(dir, "keymap.d", "90-pane-group.toml"), '[normal]\n"en" = ""\n"eN" = ""\n"eu" = ""\n"ex" = ""\n"e<" = ""\n"e>" = ""\n"e-" = ""\n"e+" = ""\n"e=" = ""\n"eh" = ""\n"el" = ""\n"ek" = ""\n"ee" = ""\n"eD" = ""\n"eH" = ""\n"eL" = ""\n"eJ" = ""\nQH = "pane.move left"\nQL = "pane.move right"\n');
    await load_config_dir(dir);
    try {
      await poll_until("the state to name Q as the pane group", async () => JSON.stringify((await session_value(STATE_KEY))?.pane_groups) === JSON.stringify(["Q"]));
      await sidebar_table_ready();
      const at_start = () => chrome(`(async () => Services.prefs.getBoolPref("sidebar.position_start", true))()`);
      on_teardown(() => chrome(`(async () => Services.prefs.clearUserPref("sidebar.position_start"))()`));
      await show_panel("viewHistorySidebar");
      await clear_search();
      await into_list();
      expect(await at_start(), "the sidebar does not start at the start side");
      await press_keys("Q", "L");
      await explain(poll_until("QL to move the sidebar to the end", async () => !(await at_start()), { timeout_ms: 5000 }));
      await sleep(500);
      await chrome(`(async () => { ${W}.SidebarController.browser.focus(); })()`);
      await explain(poll_until("the focus to be in the sidebar", async () => (await focus()).in_panel));
      await press_keys("Q", "H");
      await explain(poll_until("QH to move the sidebar back", async () => await at_start(), { timeout_ms: 5000 }));
      await hide_panel();

    } finally {
      await load_config_dir(config_dir);
      await poll_until("the state to name e as the pane group again", async () => JSON.stringify((await session_value(STATE_KEY))?.pane_groups) === JSON.stringify(["e"]));
    }
  });

  await run_case("in the open tabs panel d does nothing and x closes the row's tab", async () => {
    await sidebar_table_ready();
    await open_page("page", "p56_close", { new_tab: true });
    await chrome(`(async () => { Services.prefs.setBoolPref("sidebar.openTabsPanel.enabled", true); })()`);
    on_teardown(() => chrome(`(async () => Services.prefs.clearUserPref("sidebar.openTabsPanel.enabled"))()`));
    const before = await tab_count();
    await show_panel("viewOpenTabsSidebar");
    await into_list();
    await to_row("open tabs");
    await press_keys("d");
    await sleep(500);
    expect((await tab_count()) === before, `d in the open tabs panel changed the tab count to ${await tab_count()}`);
    await press_keys("x");
    await explain(poll_until("x to close one tab", async () => (await tab_count()) === before - 1));
    await hide_panel();
  });

  // x, d and D close tabs in normal mode (xx, dd, D), and a row key there must not fall to them.
  await run_case("in the history list x, d and D close no tab", async () => {
    await sidebar_table_ready();
    const before = await tab_count();
    await show_panel("viewHistorySidebar");
    await into_list();
    await to_row("history");
    for (const key of ["x", "x", "d", "d", "D"]) await press_keys(key);
    await sleep(500);
    expect((await tab_count()) === before, `x, d or D in history changed the tab count to ${await tab_count()}`);
    await press_keys("-k", "Escape");
    await hide_panel();
  });

  await run_case("in the vertical tab strip j moves the strip's focus, Enter selects the tab and Escape goes back to the page", async () => {
    await sidebar_table_ready();
    await chrome(`(async () => { Services.prefs.setBoolPref("sidebar.verticalTabs", true); })()`);
    on_teardown(turn_vertical_tabs_off);
    await poll_until("the strip to turn vertical", () => chrome(`(async () => ${W}.gBrowser.tabContainer.verticalMode === true)()`));
    const strip = () =>
      chrome(`(async () => { ${HELPERS} const strip = w.gBrowser.tabContainer; return { focused: strip.ariaFocusableItems.indexOf(strip.ariaFocusedItem), selected: strip.ariaFocusableItems.indexOf(w.gBrowser.selectedTab), count: strip.ariaFocusableItems.length, window: name(w.document.commandDispatcher.focusedElement) }; })()`);
    const strip_wait = async (wait) => {
      try {
        await wait;
      } catch (error) {
        throw new Error(`${error.message}: ${JSON.stringify(await strip())} ${await debug()}`);
      }
    };
    await chrome(`(async () => { const w = ${W}; w.gBrowser.selectedTab = w.gBrowser.tabs[0]; await new Promise((resolve) => setTimeout(resolve, 200)); w.gBrowser.selectedTab.focus(); })()`);
    await strip_wait(poll_until("a tab to take the focus", async () => /^tab/.test((await strip()).window ?? "")));
    const start = await strip();
    expect(start.count >= 2, `the strip has ${start.count} items`);
    await press_keys("j");
    await strip_wait(poll_until("j to move the strip's focus to the next tab", async () => (await strip()).focused === start.selected + 1));
    await press_keys("-k", "Return");
    await strip_wait(poll_until("Enter to select that tab", async () => (await strip()).selected === start.selected + 1));
    await chrome(`(async () => { ${W}.gBrowser.selectedTab.focus(); })()`);
    await strip_wait(poll_until("the selected tab to take the focus", async () => /^tab/.test((await strip()).window ?? "")));
    await press_keys("-k", "Escape");
    await strip_wait(poll_until("Escape to give the focus back to the page", async () => (await focus()).page));
  });

  await run_case("in the history search box <A-?> shows the key list and types nothing", async () => {
    await sidebar_table_ready();
    await poll_until("the state to carry the which-key row", async () => ((await session_value(STATE_KEY))?.insert_keys ?? []).some((row) => row.id === "help.whichkey"), { timeout_ms: 5000 });
    await show_panel("viewHistorySidebar");
    await clear_search();
    await press_keys("-M", "alt", "?", "-m", "alt");
    await explain(poll_until("the which-key panel to show", () => chrome(`(async () => [...${W}.document.documentElement.children].some((child) => child.className === "desertfox-whichkey-host"))()`), { timeout_ms: 5000 }));
    expect((await focus()).value === "", "<A-?> typed into the search box");
    const host_up = () => chrome(`(async () => [...${W}.document.documentElement.children].some((child) => child.className === "desertfox-whichkey-host"))()`);
    expect(await host_up(), "the which-key panel was gone before the next key");
    await press_keys("x");
    await explain(poll_until("the next key to close the which-key panel", async () => !(await host_up()), { timeout_ms: 5000 }));
    await clear_search();
    await hide_panel();
  });

  await run_case("in the history search box <A-?> then Escape closes the which-key panel and moves to the list", async () => {
    await sidebar_table_ready();
    await show_panel("viewHistorySidebar");
    await clear_search();
    const host_up = () => chrome(`(async () => [...${W}.document.documentElement.children].some((child) => child.className === "desertfox-whichkey-host"))()`);
    await press_keys("-M", "alt", "?", "-m", "alt");
    await explain(poll_until("the which-key panel to show", host_up, { timeout_ms: 5000 }));
    await press_keys("-k", "Escape");
    await explain(poll_until("Escape to close the which-key panel", async () => !(await host_up()), { timeout_ms: 5000 }));
    await hide_panel();
  });

  // A module whose sidebar part is off says no strip_tab_keys: the extension sends it d as the close it was. A newer module with an older extension's table closes on d too.
  // strip_find is the sidebar part's last flag, so unsetting it lists the part in the hello's `off`.
  await run_case("d closes the focused strip tab for a module without strip_tab_keys and for an extension that sends the old table, and copies it otherwise", async () => {
    await sidebar_table_ready();
    const core_flag = (on) => chrome(`(async () => Services.desertfox_browser_module.set_hello_flag("strip_find", ${on}))()`);
    const d_row = async () => ((await session_value(STATE_KEY))?.sidebar_keys ?? []).filter((row) => ["d", "D"].includes(row.keys.join(" "))).map((row) => `${row.keys.join(" ")} ${row.id}`).sort().join(", ");
    await chrome(`(async () => { Services.prefs.setBoolPref("sidebar.verticalTabs", true); const w = ${W}; for (let at = 0; at < 3; at++) w.gBrowser.addTab("about:blank", { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() }); })()`);
    on_teardown(turn_vertical_tabs_off);
    on_teardown(() => core_flag(true));
    on_teardown(() => chrome(`(async () => { const w = ${W}; for (const tab of [...w.gBrowser.tabs]) if (tab.linkedBrowser.currentURI.spec === "about:blank" && w.gBrowser.tabs.length > 2) w.gBrowser.removeTab(tab); })()`));
    await poll_until("the strip to turn vertical", () => chrome(`(async () => ${W}.gBrowser.tabContainer.verticalMode === true)()`));
    const focus_last = () => chrome(`(async () => { const w = ${W}; w.gBrowser.selectedTab = w.gBrowser.tabs[0]; await new Promise((resolve) => setTimeout(resolve, 200)); w.focus(); w.gBrowser.selectedTab.focus(); w.gBrowser.tabContainer.ariaFocusedItem = w.gBrowser.tabs.at(-1); return w.document.commandDispatcher.focusedElement?.localName ?? null; })()`);
    const pressed = async (key, count, what) => {
      expect(/^tab/.test((await focus_last()) ?? ""), `the strip has no focus before ${what}`);
      await press_keys(key);
      await explain(poll_until(what, async () => (await tab_count()) === count, { timeout_ms: 5000 }));
    };
    let count = await tab_count();
    await core_flag(false);
    await explain(poll_until("the extension to send d as the close, and D as the row an older module shadows", async () => (await d_row()) === "D sidebar.inert, d sidebar.close_item", { timeout_ms: 5000 }));
    await pressed("d", --count, "d to close the focused tab for a module without strip_tab_keys");
    await core_flag(true);
    await explain(poll_until("the extension to send d as the copy and the D row", async () => (await d_row()) === "D sidebar.inert, d sidebar.duplicate", { timeout_ms: 5000 }));
    await pressed("d", ++count, "d to copy the focused tab");
    const state = await session_value(STATE_KEY);
    const old_table = state.sidebar_keys.filter((row) => !["d", "x", "D"].includes(row.keys.join(" "))).concat([{ keys: ["d"], id: "sidebar.close_item" }]);
    // The extension can still be writing the state of the hello change, so the old table goes in until the module reads it.
    const module_d = () => chrome(`(async () => Services.desertfox_browser_module.sidebar_row(${W}, ["d"])?.id ?? null)()`);
    await explain(poll_until("the module to read the old table", async () => {
      if ((await module_d()) === "sidebar.close_item") return true;
      await set_session_value(STATE_KEY, { ...state, sidebar_keys: old_table });
      await sleep(200);
      return (await module_d()) === "sidebar.close_item";
    }, { timeout_ms: 5000 }));
    await pressed("d", --count, "d to close the focused tab with the old table");
  });

  await run_case("with no sidebar table Escape leaves the focus in the panel's search box", async () => {
    const state = await session_value(STATE_KEY);
    await set_session_value(STATE_KEY, { ...state, sidebar_keys: undefined });
    await show_panel("viewHistorySidebar");
    await press_keys("-k", "Escape");
    await sleep(300);
    const now = await focus();
    expect(now.value !== null, `Escape left the search box with no sidebar table: ${JSON.stringify(now)}`);
    await hide_panel();
  });
}
