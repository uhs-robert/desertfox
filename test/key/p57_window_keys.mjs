// The window keys (the core's `window_keys`) with real presses: Alt+H, J, K and L move the pane focus from a page, a text field, the address bar, an about: page, the PDF viewer, the sidebar, the strip and DevTools (between its panes and in a window of its own too), and no Help menu, menu bar or tab switch comes with them.
// In the print dialog the chord moves between its settings and its preview. Ignore mode keeps it, and with the module off Alt+J switches tabs as before.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { ALT, SHIFT_ESCAPE } from "./harness.mjs";
import { make_pdf, module_steps } from "./browser_module_steps.mjs";

export const areas = ["keys", "tabs"];

const W = `Services.wm.getMostRecentWindow("navigator:browser")`;
const DEVTOOLS = `const { require } = ChromeUtils.importESModule("resource://devtools/shared/loader/Loader.sys.mjs"); const { gDevTools } = require("devtools/client/framework/devtools");`;

export async function run_cases(context) {
  const { run_case: run_piece_case, setup, expect, poll_until, press_keys, open_page, settle_focus, on_teardown, in_active_tab, sleep, url_of } = context;
  const steps = module_steps(context);
  const { chrome, session_value, module_status, set_pref, open_tab, focus_page, home, switches_one, close_selected_tab, turn_vertical_tabs_off, in_selected_page } = steps;
  const files_dir = mkdtempSync(join(tmpdir(), "desertfox-window-keys-"));
  writeFileSync(join(files_dir, "long.pdf"), make_pdf(6), "latin1");
  on_teardown(() => rmSync(files_dir, { recursive: true, force: true }));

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

  // Where the window's focus is, the open menus and whether the menu bar woke up.
  const now = () =>
    chrome(`(async () => {
      const w = ${W};
      const focused = w.document.commandDispatcher.focusedElement;
      const href = String(w.document.commandDispatcher.focusedWindow?.location?.href ?? "");
      const pane = /devtools/.test(href) ? "devtools" : w.document.activeElement === w.SidebarController.browser ? "panel" : focused?.closest?.("#tabbrowser-tabs") ? "strip" : focused?.closest?.("#urlbar") ? "address bar" : w.document.activeElement === w.gBrowser.selectedBrowser ? "page" : "other";
      return { pane, menus: [...w.document.querySelectorAll("menupopup")].filter((each) => each.state === "open").map((each) => each.id), bar: w.document.getElementById("toolbar-menubar")?.getAttribute("inactive") ?? null, bar_active: w.document.getElementById("main-menubar")?.hasAttribute("_moz-menubaractive") ?? false };
    })()`);
  let bar_before;
  const quiet = async (what) => {
    await sleep(200);
    const seen = await now();
    expect(seen.menus.length === 0 && !seen.bar_active && seen.bar === bar_before, `${what}: a menu opened: ${JSON.stringify(seen)}`);
    return seen;
  };
  // Presses the chord and expects the focus in `pane`, with no tab switch, menu or menu bar.
  const moves = async (key, pane, what) => {
    const tab = await chrome(`(async () => ${W}.gBrowser.tabContainer.selectedIndex)()`);
    const start = await now();
    expect(start.pane !== pane, `Alt+${key} ${what} starts where it must end: ${JSON.stringify(start)}`);
    await press_keys(...ALT(key));
    try {
      await poll_until(`Alt+${key} ${what} to focus ${pane}`, async () => (await now()).pane === pane, { timeout_ms: 5000 });
    } catch (error) {
      throw new Error(`${error.message}: ${JSON.stringify({ now: await now(), status: await module_status() })}`);
    }
    await quiet(`Alt+${key} ${what}`);
    expect((await chrome(`(async () => ${W}.gBrowser.tabContainer.selectedIndex)()`)) === tab, `Alt+${key} ${what} switched the tab`);
  };
  const stays = async (key, pane, what) => {
    await press_keys(...ALT(key));
    const seen = await quiet(`Alt+${key} ${what}`);
    expect(seen.pane === pane, `Alt+${key} ${what} moved the focus: ${JSON.stringify(seen)}`);
  };
  const hide_panel = () => chrome(`(async () => { const w = ${W}; if (w.SidebarController.isOpen) w.SidebarController.hide(); })()`);
  const show_panel = async () => {
    on_case_end(hide_panel);
    await chrome(`(async () => { const w = ${W}; w.focus(); await w.SidebarController.show("viewHistorySidebar"); })()`);
    await focus_page();
    await poll_until("the page to hold the focus beside the panel", async () => (await now()).pane === "page");
  };
  const close_menus = () => chrome(`(async () => { for (const menu of ${W}.document.querySelectorAll("menupopup")) if (menu.state === "open") menu.hidePopup(); })()`);

  await setup("turn the module on", async () => {
    await steps.turn_on_module();
    await poll_until("the state to carry the window keys", async () => ((await session_value("desertfox_browser_module_state"))?.window_keys?.length ?? 0) === 4, { timeout_ms: 5000 });
    bar_before = (await now()).bar;
    on_teardown(async () => {
      await close_menus();
      await hide_panel();
    });
  });

  await run_case("on a web page Alt+H goes to the panel and opens no Help menu, Alt+L goes back, and a side with nothing keeps the focus", async () => {
    await home("wk_page");
    await show_panel();
    await moves("h", "panel", "on a page");
    await moves("l", "page", "from the panel");
    await stays("l", "page", "with nothing on the right");
    await stays("k", "page", "with nothing above");
    await stays("j", "page", "with nothing below");
  });

  await run_case("in a text field of a page Alt+H leaves the field and types nothing", async () => {
    await open_page("field", "wk_field", { new_tab: true });
    on_case_end(close_selected_tab);
    await show_panel();
    await in_active_tab(`document.getElementById("field").focus(); 0`);
    await moves("h", "panel", "in a text field");
    expect((await in_active_tab(`document.getElementById("field").value`)) === "", "the chord typed into the field");
  });

  await run_case("in the address bar Alt+H opens no Help menu and Alt+J goes to the page under it", async () => {
    await home("wk_address");
    await chrome(`(async () => { const w = ${W}; w.focus(); w.gURLBar.focus(); w.gURLBar.view.close(); })()`);
    await stays("h", "address bar", "in the address bar");
    await moves("j", "page", "from the address bar");
  });

  for (const [name, url] of [
    ["about:support", "about:support"],
    ["the PDF viewer", pathToFileURL(join(files_dir, "long.pdf")).href],
  ]) {
    await run_case(`on ${name} Alt+H goes to the panel and Alt+L back`, async () => {
      await home("wk_locked");
      await open_tab(url);
      on_case_end(close_selected_tab);
      await show_panel();
      await moves("h", "panel", `on ${name}`);
      await moves("l", "page", "from the panel");
    });
  }

  await run_case("in the vertical strip Alt+L goes to the page, and Alt+H back", async () => {
    await chrome(`(async () => Services.prefs.setBoolPref("sidebar.verticalTabs", true))()`);
    on_case_end(turn_vertical_tabs_off);
    await poll_until("the strip to turn vertical", () => chrome(`(async () => { const w = ${W}; return w.gBrowser.tabContainer.verticalMode === true && w.SidebarController.launcherVisible === true; })()`));
    await hide_panel();
    await home("wk_strip");
    await moves("h", "strip", "on a page");
    await moves("l", "page", "from the strip");
  });

  await run_case("between the page and DevTools docked below Alt+J and Alt+K move, also from the console's input, and a held e drops", async () => {
    await home("wk_devtools");
    on_case_end(() => chrome(`(async () => { ${DEVTOOLS} for (const tab of ${W}.gBrowser.tabs) await gDevTools.closeToolboxForTab(tab); })()`));
    const open_tool = (id) => chrome(`(async () => { ${DEVTOOLS} void gDevTools.showToolboxForTab(${W}.gBrowser.selectedTab, { toolId: ${JSON.stringify(id)}, hostType: "bottom" }); })()`);
    const tool_ready = (id) => poll_until(`the docked ${id}`, () => chrome(`(async () => { ${DEVTOOLS} const toolbox = gDevTools.getToolboxForTab(${W}.gBrowser.selectedTab); return toolbox?.hostType === "bottom" && toolbox.currentToolId === ${JSON.stringify(id)} && !!toolbox.getPanel(${JSON.stringify(id)}); })()`), { timeout_ms: 20000 });
    await open_tool("inspector");
    await tool_ready("inspector");
    await focus_page();
    await moves("j", "devtools", "on the page");
    await press_keys("e");
    await moves("k", "page", "from DevTools with e held");
    await open_tool("webconsole");
    await tool_ready("webconsole");
    await focus_page();
    await moves("j", "devtools", "on the page");
    await moves("k", "page", "from the console's input");
  });

  // ---- Inside DevTools.

  const TOOLBOX = `${DEVTOOLS} const tb = gDevTools.getToolboxForTab(${W}.gBrowser.selectedTab);`;
  const NETWORK = `${TOOLBOX} const doc = tb.getPanel("netmonitor").panelWin.document;`;
  const CONSOLE = `${TOOLBOX} const ui = tb.getPanel("webconsole").hud.ui; const doc = ui.outputNode.ownerDocument;`;
  const SOURCE = `${TOOLBOX} const doc = tb.getPanel("jsdebugger").panelWin.document;`;
  const INSPECTOR = `${TOOLBOX} const doc = tb.getPanel("inspector").panelDoc;`;
  // Where a DevTools pane of each name is, for the focus and for its place.
  const PANES = {
    markup: "#inspector-main-content",
    rules: "#inspector-rules-container",
    side: "#inspector-sidebar",
    sources: ".sources-panel",
    editor: ".editor-pane",
    "side panes": ".secondary-panes-wrapper",
    search: ".network-action-bar",
    list: ".request-list-container",
    details: ".network-details-bar",
    output: ".webconsole-output",
    input: ".jsterm-input-container",
    object: ".webconsole-app > .sidebar > .sidebar-contents",
  };
  const closes_devtools = () => {
    on_case_end(() => chrome(`(async () => { ${DEVTOOLS} delete Services.desertfox_key_test_host; for (const tab of ${W}.gBrowser.tabs) await gDevTools.closeToolboxForTab(tab); for (const name of ["host", "sidebar.width"]) Services.prefs.clearUserPref("devtools.toolbox." + name); })()`));
  };
  const show_tool = async (id, ready, host = "bottom") => {
    await chrome(`(async () => { ${DEVTOOLS} void gDevTools.showToolboxForTab(${W}.gBrowser.selectedTab, { toolId: ${JSON.stringify(id)}, hostType: ${JSON.stringify(host)} }); })()`);
    await poll_until(`the ${id}`, () => chrome(`(async () => { ${TOOLBOX} return tb?.hostType === ${JSON.stringify(host)} && tb.currentToolId === ${JSON.stringify(id)} && !!tb.getPanel(${JSON.stringify(id)}) && (${ready}); })()`), { timeout_ms: 20000 });
  };
  // The name of the DevTools pane with the focus, read from the focused frames up, "page", or the document's address. The output is the one pane that gets the focus as the focus of its bare document.
  const at = () =>
    chrome(`(async () => {
      const win = Services.focus.activeWindow;
      if (win?.gBrowser && win.document.activeElement === win.gBrowser.selectedBrowser) return "page";
      const focused_window = {};
      Services.focus.getFocusedElementForWindow(win, true, focused_window);
      const doc = focused_window.value?.document;
      for (let node = doc?.activeElement; node; node = node.ownerDocument.defaultView.frameElement) for (const [name, root] of Object.entries(${JSON.stringify(PANES)})) if (node.closest(root)) return name;
      const bare = doc?.activeElement === doc?.body;
      return bare && /webconsole/.test(doc?.documentURI) ? "output" : doc?.documentURI + " " + doc?.activeElement?.className;
    })()`);
  const holds = async (pane, what) => {
    let seen;
    try {
      await poll_until(`${what} to focus ${pane}`, async () => (seen = await at()) === pane, { timeout_ms: 5000 });
    } catch (error) {
      throw new Error(`${error.message}: ${JSON.stringify({ seen, status: await module_status() })}`);
    }
  };
  const lands = async (key, pane, what) => {
    await press_keys(...ALT(key));
    await holds(pane, `Alt+${key} ${what}`);
    await quiet(`Alt+${key} ${what}`);
  };
  // The panes of the tool that show, in the order of one edge.
  const panes_by = (edge, where) =>
    chrome(`(async () => { ${where} return Object.entries(${JSON.stringify(PANES)}).map(([name, root]) => [name, doc.querySelector(root)?.getBoundingClientRect()]).filter(([, box]) => box?.width > 0 && box.height > 0).sort((a, b) => a[1].${edge} - b[1].${edge}).map(([name]) => name); })()`);
  const expect_panes = async (names, edge, where, what) => {
    const seen = await panes_by(edge, where);
    expect(JSON.stringify(seen) === JSON.stringify(names), `${what} has other panes by their ${edge} edge: ${seen}`);
  };
  const show_console = async () => {
    await show_tool("webconsole", "!!tb.getPanel('webconsole').hud.ui.outputNode");
    await in_selected_page(`(win) => { for (let line = 0; line < 3; line++) (win.wrappedJSObject ?? win).console.log("line " + line); return true; }`);
    await poll_until("the console to show the lines", () => chrome(`(async () => { ${CONSOLE} return doc.querySelector(".webconsole-output").getBoundingClientRect().height > 20; })()`), { timeout_ms: 5000 });
    await focus_console_input();
  };
  const focus_console_input = async () => {
    await chrome(`(async () => { ${TOOLBOX} tb.focusTool("webconsole"); tb.getPanel("webconsole").hud.ui.jsterm.focus(); })()`);
    await holds("input", "the console's input");
  };
  const INSPECTOR_READY = "!!tb.getPanel('inspector')?.markup && tb.getPanel('inspector').panelDoc.querySelector('#inspector-sidebar').getBoundingClientRect().width > 0";
  const focus_markup = async (where) => {
    await chrome(`(async () => { ${TOOLBOX} tb.topWindow.focus(); tb.getPanel("inspector").markup.win.focus(); })()`);
    await holds("markup", `the markup ${where}`);
  };

  await run_case("inside DevTools the chords move between the Inspector's and the Console's panes, docked and in a window of its own", async () => {
    await home("wk_devtools_panes");
    closes_devtools();
    const walk_inspector = async (where) => {
      await focus_markup(where);
      const panes = await panes_by("left", INSPECTOR);
      expect(panes[0] === "markup" && panes.length > 1, `the Inspector ${where} is not side by side: ${panes}`);
      for (const pane of panes.slice(1)) await lands("l", pane, `in the Inspector ${where}`);
      for (const pane of panes.slice(0, -1).reverse()) await lands("h", pane, `in the Inspector ${where}`);
    };
    await show_tool("inspector", INSPECTOR_READY);
    await walk_inspector("docked");
    await lands("k", "page", "in the markup");
    await lands("j", "markup", "on the page");
    await show_console();
    await lands("k", "output", "in the console's input");
    await lands("j", "input", "in the console's output");
    await show_tool("inspector", INSPECTOR_READY);
    await chrome(`(async () => { ${TOOLBOX} Services.desertfox_key_test_host = tb.switchHost("window").then(() => "window", (error) => String(error)); })()`);
    await poll_until("the Inspector in the DevTools window", () => chrome(`(async () => { ${TOOLBOX} return tb.hostType === "window" && ${INSPECTOR_READY} && Services.focus.activeWindow === tb.topWindow; })()`), { timeout_ms: 10000 });
    await walk_inspector("in its own window");
  });

  await run_case("in the Inspector docked on the right Alt+J and Alt+K move between the markup and the rules below it", async () => {
    await home("wk_devtools_narrow");
    closes_devtools();
    await chrome(`(async () => Services.prefs.setIntPref("devtools.toolbox.sidebar.width", 500))()`);
    await show_tool("inspector", INSPECTOR_READY, "right");
    await poll_until("the rules to lie below the markup", () => chrome(`(async () => { ${INSPECTOR} const [markup, side] = ["#inspector-main-content", "#inspector-sidebar"].map((root) => doc.querySelector(root).getBoundingClientRect()); return side.top >= markup.bottom - 1; })()`), { timeout_ms: 5000 });
    const below = await chrome(`(async () => { ${INSPECTOR} return ["rules", "side"].map((name) => [name, doc.querySelector(${JSON.stringify(PANES)}[name]).getBoundingClientRect()]).filter(([, box]) => box.width > 0).sort((a, b) => b[1].width - a[1].width).map(([name]) => name); })()`);
    await focus_markup("docked on the right");
    await lands("j", below[0], "in the markup, with the longer edge of the panes under it");
    for (const pane of below.slice(1)) await lands(pane === "rules" ? "h" : "l", pane, "in the panes under the markup");
    await lands("k", "markup", "under the markup");
    await lands("j", below.at(-1), "in the markup, to the pane left last");
    await lands("k", "markup", "under the markup");
    await lands("h", "page", "in the markup");
    await lands("l", "markup", "on the page");
  });

  await run_case("in the Console with an object's sidebar open Alt+J from the page goes back to the pane left last, also with the filter bar in two rows", async () => {
    await home("wk_devtools_sidebar");
    closes_devtools();
    await show_console();
    await in_selected_page(`(win) => { (win.wrappedJSObject ?? win).eval("console.log({ a: 1 })"); return true; }`);
    const open_object = `(async () => { ${CONSOLE} const store = ui.wrapper.getStore(); for (const message of store.getState().messages.mutableMessagesById.values()) for (const front of message.parameters ?? []) if (front?.actorID) { store.dispatch({ type: "SHOW_OBJECT_IN_SIDEBAR", front }); return true; } return false; })()`;
    await poll_until("the logged object to reach the console", () => chrome(open_object), { timeout_ms: 5000 });
    await poll_until("the object's sidebar to open", () => chrome(`(async () => { ${CONSOLE} return !!doc.querySelector(${JSON.stringify(PANES.object)} + " [tabindex='0']"); })()`), { timeout_ms: 5000 });
    const walk = async (what) => {
      await focus_console_input();
      await lands("k", "output", `in the input ${what}`);
      await lands("k", "page", `in the output ${what}`);
      await lands("j", "output", `on the page ${what}`);
      await lands("l", "object", `in the output ${what}`);
      await lands("k", "page", `in the object's sidebar ${what}`);
      await lands("j", "object", `on the page with the sidebar left last ${what}`);
      await lands("h", "output", `in the object's sidebar ${what}`);
    };
    await walk("with one filter row");
    await chrome(`(async () => { ${CONSOLE} doc.querySelector(".webconsole-app > .sidebar").style.width = "70vw"; })()`);
    await poll_until("the filter bar to take two rows", () => chrome(`(async () => { ${CONSOLE} return !!doc.querySelector(".narrow .webconsole-filterbar-secondary"); })()`), { timeout_ms: 5000 });
    await walk("with two filter rows");
  });

  await run_case("in Network the chords move between the search, the list and the details", async () => {
    await home("wk_devtools_network");
    closes_devtools();
    await show_tool("netmonitor", "!!tb.getPanel('netmonitor').panelWin.document.querySelector('.devtools-search-icon')");
    await in_selected_page(`(win) => { win.fetch(${JSON.stringify(url_of("missing", "wk_devtools_network"))}).catch(() => undefined); return true; }`);
    await poll_until("a request row", () => chrome(`(async () => { ${NETWORK} return !!doc.querySelector(".request-list-item"); })()`), { timeout_ms: 10000 });
    await focus_page();
    await lands("j", "list", "on the page");
    await chrome(`(async () => { ${NETWORK} doc.querySelector(".request-list-item").click(); })()`);
    await poll_until("the details to show", async () => (await panes_by("left", NETWORK)).includes("details"), { timeout_ms: 5000 });
    await lands("l", "details", "in the list");
    await lands("h", "list", "in the details");
    await chrome(`(async () => { ${NETWORK} doc.querySelector(".devtools-search-icon").click(); })()`);
    await poll_until("the search to show", async () => (await panes_by("left", NETWORK)).includes("search"), { timeout_ms: 5000 });
    await expect_panes(["search", "list", "details"], "left", NETWORK, "Network");
    await chrome(`(async () => { ${NETWORK} doc.defaultView.focus(); doc.querySelector(".requests-list-row-group").focus(); })()`);
    await holds("list", "the list");
    await lands("h", "search", "in the list");
    await lands("l", "list", "in the search");
    await lands("l", "details", "in the list");
    await lands("k", "page", "in the details");
    await lands("j", "details", "on the page");
  });

  await run_case("over the print dialog Alt+H and Alt+L move between the settings and the preview, from a text field too, and open no Help menu", async () => {
    await home("wk_print");
    on_case_end(() => chrome(`(async () => { const w = ${W}; const box = w.gBrowser.getTabDialogBox(w.gBrowser.selectedBrowser); for (const dialog of [...(box.getTabDialogManager?.()._dialogs ?? [])]) try { dialog.close(); } catch (_) {} })()`));
    // The id of the settings' focused control, "preview", "none" in the settings or null outside the dialog.
    const at = () =>
      chrome(`(async () => {
        const focused = ${W}.document.activeElement;
        if (focused?.classList?.contains("printPreviewBrowser")) return "preview";
        if (focused?.contentDocument?.documentURI !== "chrome://global/content/print.html") return null;
        let inner = focused.contentDocument.activeElement;
        while (inner?.openOrClosedShadowRoot?.activeElement) inner = inner.openOrClosedShadowRoot.activeElement;
        return inner?.id || "none";
      })()`);
    const lands = async (key, where, what) => {
      await press_keys(...ALT(key));
      await poll_until(`Alt+${key} ${what} to land on ${where}`, async () => (await at()) === where, { timeout_ms: 5000 });
      await quiet(`Alt+${key} ${what}`);
      expect((await at()) === where, `Alt+${key} ${what} did not stay on ${where}: ${await at()}`);
    };
    await chrome(`(async () => { const w = ${W}; w.focus(); w.PrintUtils.startPrintWindow(w.gBrowser.selectedBrowser.browsingContext); })()`);
    await poll_until("the printer drop-down to take the focus", async () => (await at()) === "printer-picker", { timeout_ms: 10000 });
    await poll_until("the preview to render", () => chrome(`(async () => !!${W}.document.querySelector(".printPreviewBrowser[sheet-count]") && !${W}.document.querySelector(".previewStack[rendering]"))()`), { timeout_ms: 10000 });
    await lands("h", "preview", "in the settings");
    await lands("l", "printer-picker", "in the preview");
    const in_settings = (code) =>
      chrome(`(async () => {
        const doc = ${W}.document.activeElement.contentDocument;
        const find = (root, selector) => root.querySelector(selector) ?? [...root.querySelectorAll("*")].map((e) => e.openOrClosedShadowRoot && find(e.openOrClosedShadowRoot, selector)).find(Boolean) ?? null;
        const deep = (selector) => find(doc, selector);
        return (${code})(deep);
      })()`);
    await in_settings(`(deep) => { deep("#more-settings").open = true; deep("#percent-scale-choice").click(); return true; }`);
    // Firefox enables the field only after the new setting is stored, not in the click itself.
    await poll_until("the scale field to be enabled", () => in_settings(`(deep) => !deep("#percent-scale").disabled`), { timeout_ms: 5000 });
    await in_settings(`(deep) => { deep("#percent-scale").focus(); return true; }`);
    await poll_until("the scale field to take the focus", async () => (await at()) === "percent-scale", { timeout_ms: 5000 });
    for (const key of ["l", "j", "k"]) await lands(key, "percent-scale", "with nothing on that side");
    await lands("h", "preview", "in the scale field");
    await press_keys("e", "l");
    await poll_until("el in the preview to land on the field left last", async () => (await at()) === "percent-scale", { timeout_ms: 5000 });
    await lands("h", "preview", "in the scale field again");
  });

  await run_case("ignore mode keeps Alt+H for the page, so Firefox's Help menu opens, and leaving it gives the chord back", async () => {
    await home("wk_ignore");
    await show_panel();
    const ignoring = async () => Object.values((await session_value("desertfox_browser_module_state"))?.tabs ?? {}).some((tab) => tab.mode === "ignore");
    on_case_end(async () => {
      await close_menus();
      if (!(await ignoring())) return;
      await focus_page();
      await press_keys(...SHIFT_ESCAPE);
    });
    await press_keys(...SHIFT_ESCAPE);
    await poll_until("the state to hold ignore mode", ignoring, { timeout_ms: 5000 });
    await press_keys(...ALT("h"));
    await poll_until("the Help menu to open", async () => (await now()).menus.includes("menu_HelpPopup"), { timeout_ms: 5000 });
    await close_menus();
    await focus_page();
    await press_keys(...SHIFT_ESCAPE);
    await poll_until("ignore mode to end", async () => !(await ignoring()), { timeout_ms: 5000 });
    await moves("h", "panel", "after ignore mode");
  });

  // Firefox closes a menu on the Alt keydown, before the chord's letter arrives, so a menu cannot hold an Alt chord. The app menu panel stays open under Alt and walks the keys.
  await run_case("an open app menu keeps Alt+H, and nothing moves", async () => {
    await home("wk_menu");
    await show_panel();
    on_case_end(() => chrome(`(async () => { const w = ${W}; w.PanelUI.panel.hidePopup(); })()`));
    await chrome(`(async () => { const w = ${W}; w.PanelUI.show(); })()`);
    await poll_until("the app menu to open", () => chrome(`(async () => ${W}.PanelUI.panel.state === "open")()`), { timeout_ms: 10000 });
    const before = await now();
    await press_keys(...ALT("h"));
    await sleep(200);
    const after = await now();
    expect(after.pane === before.pane && (await chrome(`(async () => ${W}.PanelUI.panel.state === "open")()`)), `the chord moved the focus under the open app menu: ${JSON.stringify({ before, after })}`);
  });

  await run_case("an open context menu closes on Alt, then Alt+H moves the focus as it does with no menu", async () => {
    await home("wk_context_menu");
    await show_panel();
    on_case_end(close_menus);
    await chrome(`(async () => { const w = ${W}; w.document.getElementById("toolbar-context-menu").openPopup(w.document.getElementById("nav-bar")); })()`);
    await poll_until("the menu to open", async () => (await now()).menus.length === 1);
    await press_keys(...ALT("h"));
    await poll_until("the menu to close and the focus to reach the panel", async () => {
      const seen = await now();
      return seen.menus.length === 0 && seen.pane === "panel";
    }, { timeout_ms: 5000 });
  });

  await run_case("with the module's pref off Alt+J and Alt+K switch tabs again, and turned on they stop", async () => {
    await home("wk_off");
    await open_tab("about:support");
    on_case_end(close_selected_tab);
    await focus_page();
    on_case_end(() => set_pref(true));
    await set_pref(false);
    await switches_one("Alt+K with the pref off", ALT("k"));
    await switches_one("Alt+J with the pref off", ALT("j"));
    await set_pref(true);
    await steps.switches_none("Alt+J with the pref on", ALT("j"));
    expect((await module_status()).errors.length === 0, `the module logged: ${(await module_status()).errors.join("; ")}`);
  });

  // Last: after the Debugger, no test page of the next case took the focus (measured in p54_browser_module_devtools_visual).
  await run_case("in the Debugger the chords move between the sources, the editor and the side panes", async () => {
    // The Debugger lists no data: source under a host, so this page comes from the test server under another site name.
    const url = url_of("page", "wk_devtools_debugger").replace("127.0.0.1", "localhost");
    await open_tab(url);
    on_case_end(close_selected_tab);
    closes_devtools();
    await show_tool("jsdebugger", "!!tb.getPanel('jsdebugger').panelWin.document.querySelector('.editor-pane')");
    await chrome(`(async () => { ${TOOLBOX} Services.desertfox_key_test_host = tb.viewSourceInDebugger(${JSON.stringify(url)}, 1, 0).then(() => "shown", (error) => String(error)); })()`);
    await poll_until("the page's source in the editor", () => chrome(`(async () => { ${SOURCE} return doc.querySelector(".editor-mount .cm-content")?.textContent.includes("doctype") ?? false; })()`), { timeout_ms: 15000 });
    await expect_panes(["sources", "editor", "side panes"], "left", SOURCE, "the Debugger");
    await focus_page();
    await chrome(`(async () => { ${SOURCE} tb.topWindow.focus(); doc.defaultView.focus(); doc.querySelector(".editor-mount .cm-content").focus(); })()`);
    await holds("editor", "the editor");
    await lands("h", "sources", "in the editor");
    await lands("l", "editor", "in the sources");
    await lands("l", "side panes", "in the editor");
    await lands("h", "editor", "in the side panes");
    await lands("k", "page", "in the editor");
    await lands("j", "editor", "on the page");
  });
}
