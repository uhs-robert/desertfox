// The browser module's chrome hint keys over Firefox's sidebar rows with real keys: ;c labels the history rows and the default bookmarks tree, and a label opens the row's page or a folder.
// The sidebar table is the one the extension builds from the default keymap's sidebar mode.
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
  const { run_case, setup, expect, poll_until, press_keys, sleep, open_page, on_teardown } = context;
  const steps = module_steps(context);
  const { chrome, session_value, module_status } = steps;

  // The background writes the table with the state once the module is on.
  async function sidebar_table_ready() {
    await poll_until("the state to carry the sidebar table", async () => ((await session_value(STATE_KEY))?.sidebar_keys?.length ?? 0) === 19, { timeout_ms: 5000 });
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

  await setup("turn the module on, open two pages and set the sidebar table", async () => {
    await steps.turn_on_module();
    expect((await module_status()).features.includes("desertfox-sidebar.js"), `the sidebar feature is not loaded: ${JSON.stringify(await module_status())}`);
    await open_page("page", "p56_a", { new_tab: false });
    await open_page("page", "p56_b", { new_tab: true });
    on_teardown(hide_panel);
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
    // The folder label opened a page in the tab, and the cleanup of the piece looks for a test page.
    await open_page("page", "p56_end", { new_tab: false });
  });
}
