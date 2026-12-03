// Item mode on about: pages through the browser module: I labels the lists of about:addons and a pick starts ITEM there, one list starts at once on about:downloads and about:config, j k G and a count move the box, Enter opens an add-on's details and the mode ends with its list, and Enter on a download row goes on to Firefox's list.
// On about:config a Space on a boolean marks its toggle and writes nothing until the user's own Enter, J still switches tabs, and v j o Escape Escape select a range and end it.
// On about:firefoxview I starts at once on the open-tabs list, found through its shadow roots, j moves the box between its rows and Enter on a row opens that tab.
// On about:processes and about:support I starts at once, and an Enter on a process row marks it and writes nothing until the user's own Enter.
import { module_steps } from "./browser_module_steps.mjs";

export const areas = ["ui", "keys"];

const W = `Services.wm.getMostRecentWindow("navigator:browser")`;
const PREFS = ["desertfox.itemtest.a", "desertfox.itemtest.b", "desertfox.itemtest.c", "desertfox.itemtest.d", "desertfox.itemtest.e"];
// How long a grant's mark shows before an Enter counts: Firefox's `security.notification_enable_delay` when unset, with a margin.
const DWELL_MS = 700;

export async function run_cases(context) {
  const { run_case, setup, poll_until, press_keys, on_teardown, expect, sleep } = context;
  const steps = module_steps(context);
  const { chrome, open_tab, focus_page, close_selected_tab, in_selected_page } = steps;

  const bar_mode = () => chrome(`(async () => ${W}.document.getElementById("desertfox-statusbar")?.querySelector(".dfx-left")?.firstElementChild?.textContent ?? null)()`);
  const mode_is = (label) => async () => (await bar_mode()) === label;
  // The item box in the window's document: the top of its cursor frame, in the window's pixels, or null.
  const box_top = () =>
    chrome(`(async () => {
      for (const host of ${W}.document.documentElement.children) {
        const root = host.openOrClosedShadowRoot;
        const frame = root && [...root.querySelectorAll("div")].find((node) => /solid highlight/i.test(node.style.cssText));
        if (frame) return Math.round(frame.getBoundingClientRect().top);
      }
      return null;
    })()`);
  // The top of the `index`th row matching `selector` on the page, in the window's pixels.
  const row_top = (selector, index) =>
    chrome(`(async () => {
      const w = ${W};
      const row = w.gBrowser.selectedBrowser.contentDocument.querySelectorAll(${JSON.stringify(selector)})[${index}];
      return row ? Math.round(row.getBoxQuads({ relativeTo: w.document })[0].getBounds().top) : null;
    })()`);
  const box_on_row = async (selector, index) => {
    await poll_until(`the box on row ${index}`, async () => {
      const [box, row] = [await box_top(), await row_top(selector, index)];
      return box !== null && Math.abs(box - row) <= 2;
    }, { timeout_ms: 5000 });
  };
  // The labels drawn over the page, with their place in the window's pixels.
  const page_labels = () =>
    chrome(`(async () => {
      const found = [];
      for (const host of ${W}.document.querySelectorAll(".desertfox-page-hints")) for (const node of host.openOrClosedShadowRoot.querySelectorAll(".desertfox-hint")) {
        const box = node.getBoundingClientRect();
        found.push({ text: node.textContent, left: Math.round(box.left), top: Math.round(box.top) });
      }
      return found;
    })()`);
  const marked = () => chrome(`(async () => [...${W}.document.querySelectorAll(".desertfox-page-hints")].some((host) => host.openOrClosedShadowRoot.querySelector(".desertfox-confirm")))()`);

  await setup("turn the module on and the bar", async () => {
    await steps.turn_on_module();
    await context.run_line(":set browser_bar true");
    on_teardown(async () => {
      await steps.wait_main_window_focus();
      await context.run_line(":unset browser_bar");
    });
  });

  await run_case("I on about:addons labels its two lists, a pick starts ITEM, j k G move the box, and Enter on an add-on opens its details and ends the mode", async () => {
    await open_tab("about:addons");
    await chrome(`(async () => { await ${W}.gBrowser.selectedBrowser.contentWindow.gViewController.loadView("addons://list/extension"); })()`);
    await poll_until("the add-on cards", () => in_selected_page(`(win) => win.document.querySelectorAll("addon-list addon-card").length > 0`), { timeout_ms: 8000 });
    await focus_page();
    await press_keys("I");
    await poll_until("two list labels", async () => (await page_labels()).length === 2, { timeout_ms: 8000 });
    await sleep(500);
    // The category buttons are the list on the left.
    const labels = await page_labels();
    const nav = labels.reduce((left, label) => (label.left < left.left ? label : left));
    await press_keys(...nav.text.split(""));
    await poll_until("ITEM in the bar", mode_is("ITEM"), { timeout_ms: 8000 });
    const buttons = "moz-page-nav > moz-page-nav-button";
    await box_on_row(buttons, 0);
    await press_keys("j", "j");
    await box_on_row(buttons, 2);
    await press_keys("k");
    await box_on_row(buttons, 1);
    await press_keys("-k", "Escape");
    await poll_until("NORMAL in the bar", mode_is("NORMAL"), { timeout_ms: 5000 });
    expect((await box_top()) === null, "the box stayed after Escape");

    await press_keys("I");
    await poll_until("two list labels again", async () => (await page_labels()).length === 2, { timeout_ms: 8000 });
    await sleep(500);
    const cards = (await page_labels()).reduce((right, label) => (label.left > right.left ? label : right));
    await press_keys(...cards.text.split(""));
    await poll_until("ITEM in the bar", mode_is("ITEM"), { timeout_ms: 8000 });
    await press_keys("G");
    await box_on_row("addon-list addon-card", (await in_selected_page(`(win) => win.document.querySelectorAll("addon-list addon-card").length`)) - 1);
    await press_keys("g", "g");
    await box_on_row("addon-list addon-card", 0);
    await press_keys("-k", "Return");
    await poll_until("the add-on's details", () => in_selected_page(`(win) => win.document.querySelector("addon-card[expanded]") !== null`), { timeout_ms: 8000 });
    await poll_until("the mode ended with its list", mode_is("NORMAL"), { timeout_ms: 5000 });
    expect((await box_top()) === null, "the box stayed after the list left");
    await close_selected_tab();
  });

  await run_case("I on about:downloads starts ITEM at once on its one list and chooses the row, and Enter and Space go on to the list", async () => {
    await chrome(`(async () => {
      const { Downloads } = ChromeUtils.importESModule("resource://gre/modules/Downloads.sys.mjs");
      const list = await Downloads.getList(Downloads.ALL);
      const download = await Downloads.createDownload({ source: "http://127.0.0.1:9/desertfox-item.txt", target: PathUtils.join(PathUtils.tempDir, "desertfox-item.txt") });
      await list.add(download);
      Services.desertfox_key_test_download = download;
    })()`);
    on_teardown(() => chrome(`(async () => { const { Downloads } = ChromeUtils.importESModule("resource://gre/modules/Downloads.sys.mjs"); const download = Services.desertfox_key_test_download; delete Services.desertfox_key_test_download; if (download) await (await Downloads.getList(Downloads.ALL)).remove(download); })()`));
    await open_tab("about:downloads");
    await poll_until("the download row", () => in_selected_page(`(win) => win.document.querySelectorAll("#downloadsListBox > richlistitem").length === 1`), { timeout_ms: 8000 });
    await focus_page();
    await press_keys("I");
    await poll_until("ITEM in the bar", mode_is("ITEM"), { timeout_ms: 8000 });
    expect((await page_labels()).length === 0, "a lone list got a label");
    await poll_until("the row chosen", () => in_selected_page(`(win) => win.document.getElementById("downloadsListBox").selectedItem !== null`));
    await box_on_row("#downloadsListBox > richlistitem", 0);
    // The page's first listener takes the Enter's and the Space's keypress, so the list's own handler never opens or pauses anything here.
    await in_selected_page(`(win) => {
      win.document.addEventListener("keypress", (event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        win[event.key === " " ? "desertfox_item_space" : "desertfox_item_enter"] = { target: event.target.id, prevented: event.defaultPrevented, trusted: event.isTrusted };
        event.preventDefault();
        event.stopImmediatePropagation();
      }, true);
      return true;
    }`);
    await press_keys("-k", "Return");
    await poll_until("the Enter's keypress on the list", () => in_selected_page(`(win) => win.desertfox_item_enter !== undefined`), { timeout_ms: 5000 });
    const enter = await in_selected_page(`(win) => win.desertfox_item_enter`);
    expect(enter.target === "downloadsListBox" && enter.prevented === false && enter.trusted === true, `the Enter did not reach the list as the user's own key: ${JSON.stringify(enter)}`);
    expect(await mode_is("ITEM")(), "the mode ended on Enter");
    await press_keys("-k", "space");
    await poll_until("the Space's keypress on the list", () => in_selected_page(`(win) => win.desertfox_item_space !== undefined`), { timeout_ms: 5000 });
    const space = await in_selected_page(`(win) => win.desertfox_item_space`);
    expect(space.target === "downloadsListBox" && space.prevented === false && space.trusted === true, `the Space did not reach the list as the user's own key: ${JSON.stringify(space)}`);
    expect(await mode_is("ITEM")(), "the mode ended on Space");
    await press_keys("-k", "Escape");
    await poll_until("NORMAL in the bar", mode_is("NORMAL"), { timeout_ms: 5000 });
    await close_selected_tab();
  });

  // about:config filtered to five test prefs of its own, so the rows are known. The page adds a sixth row that would add a pref of the searched name.
  const config_rows = async () => {
    await chrome(`(async () => { for (const name of ${JSON.stringify(PREFS)}) Services.prefs.setBoolPref(name, false); })()`);
    on_teardown(() => chrome(`(async () => { for (const name of ${JSON.stringify(PREFS)}) Services.prefs.clearUserPref(name); })()`));
    await open_tab("about:config");
    await focus_page();
    const search = () =>
      in_selected_page(`(win) => {
        const box = win.document.getElementById("about-config-search");
        if (!box) throw new Error("about:config has no search box (its risk warning page may be showing)");
        box.focus();
        box.value = "desertfox.itemtest";
        box.dispatchEvent(new win.Event("input", { bubbles: true }));
        return true;
      }`);
    // The five rows of the prefs and the row that adds a pref of the searched name.
    const five = () => in_selected_page(`(win) => win.document.querySelectorAll("#prefs > tr").length === 6`);
    // The page filters a moment after the typing stops, and may not listen to its box yet right after the load, so the search is typed again once.
    await search();
    try {
      await poll_until("the five rows", five, { timeout_ms: 3000, expected_timeout: true });
    } catch {
      await search();
      await poll_until("the five rows", five, { timeout_ms: 5000 });
    }
    await focus_page();
  };
  const pref = (index) => chrome(`(async () => Services.prefs.getBoolPref(${JSON.stringify(PREFS[index])}, false))()`);

  await run_case("on about:config I starts at once, 3j moves three rows, and Space on a boolean marks its toggle and writes only on the user's Enter", async () => {
    await config_rows();
    await press_keys("I");
    await poll_until("ITEM in the bar", mode_is("ITEM"), { timeout_ms: 8000 });
    await box_on_row("#prefs > tr", 0);
    await press_keys("3", "j");
    await box_on_row("#prefs > tr", 3);
    await press_keys("-k", "space");
    await poll_until("the toggle marked", marked, { timeout_ms: 5000 });
    await sleep(DWELL_MS);
    expect((await pref(3)) === false, "Space wrote the pref with no Enter");
    await press_keys("-k", "Return");
    await poll_until("Enter wrote the pref", () => pref(3), { timeout_ms: 5000 });
    expect((await pref(0)) === false && (await pref(2)) === false, "another row's pref changed");
    expect(await mode_is("ITEM")(), "the mode ended after the write");
    await press_keys("-k", "Escape");
    await poll_until("NORMAL in the bar", mode_is("NORMAL"), { timeout_ms: 5000 });
    await close_selected_tab();
  });

  const listed_labels = () =>
    chrome(`(async () => {
      const host = [...${W}.document.documentElement.children].find((child) => child.className === "desertfox-whichkey-host");
      return host?.openOrClosedShadowRoot ? [...host.openOrClosedShadowRoot.querySelectorAll(".row .label")].map((label) => label.textContent) : [];
    })()`);

  await run_case("in item mode on about:config Alt+? lists the item keys, then the range's keys in a range, and keeps the mode", async () => {
    await config_rows();
    await press_keys("I");
    await poll_until("ITEM in the bar", mode_is("ITEM"), { timeout_ms: 8000 });
    await press_keys("-M", "alt", "?", "-m", "alt");
    await poll_until("the item list", async () => (await listed_labels()).includes("Select a range of items"), { timeout_ms: 3000 });
    await press_keys("j");
    await box_on_row("#prefs > tr", 1);
    await poll_until("the list to close on j", async () => (await listed_labels()).length === 0, { timeout_ms: 3000 });
    await press_keys("v");
    await poll_until("VISUAL in the bar", mode_is("VISUAL"), { timeout_ms: 5000 });
    await press_keys("-M", "alt", "?", "-m", "alt");
    await poll_until("the range's list", async () => (await listed_labels()).includes("Swap the ends of the selection"), { timeout_ms: 3000 });
    expect(await mode_is("VISUAL")(), "Alt+? ended the range");
    await press_keys("-k", "Escape");
    await poll_until("ITEM in the bar", mode_is("ITEM"), { timeout_ms: 5000 });
    await press_keys("-k", "Escape");
    await poll_until("NORMAL in the bar", mode_is("NORMAL"), { timeout_ms: 5000 });
    await close_selected_tab();
  });

  await run_case("in item mode on about:config J switches tabs, which ends the mode, and v j o Escape Escape select a range and end it", async () => {
    await config_rows();
    await press_keys("I");
    await poll_until("ITEM in the bar", mode_is("ITEM"), { timeout_ms: 8000 });
    await press_keys("j", "v");
    await poll_until("VISUAL in the bar", mode_is("VISUAL"), { timeout_ms: 5000 });
    await press_keys("j", "j");
    await box_on_row("#prefs > tr", 3);
    await press_keys("o");
    await box_on_row("#prefs > tr", 1);
    await press_keys("-k", "Escape");
    await poll_until("ITEM in the bar", mode_is("ITEM"), { timeout_ms: 5000 });
    await press_keys("-k", "Escape");
    await poll_until("NORMAL in the bar", mode_is("NORMAL"), { timeout_ms: 5000 });
    await press_keys("I");
    await poll_until("ITEM in the bar again", mode_is("ITEM"), { timeout_ms: 8000 });
    await steps.switches_one("J in item mode");
    await poll_until("the box gone with the tab switch", async () => (await box_top()) === null, { timeout_ms: 5000 });
    await chrome(`(async () => { const g = ${W}.gBrowser; g.selectedTab = g.tabs.find((tab) => tab.linkedBrowser.currentURI.spec === "about:config"); })()`);
    await poll_until("NORMAL back on about:config", mode_is("NORMAL"), { timeout_ms: 5000 });
    await close_selected_tab();
  });

  const zoom = () => chrome(`(async () => ${W}.ZoomManager.zoom)()`);
  // The left edge of the item box and of the `index`th row matching `selector`, in the window's pixels.
  const box_left = () =>
    chrome(`(async () => {
      for (const host of ${W}.document.documentElement.children) {
        const root = host.openOrClosedShadowRoot;
        const frame = root && [...root.querySelectorAll("div")].find((node) => /solid highlight/i.test(node.style.cssText));
        if (frame) return Math.round(frame.getBoundingClientRect().left);
      }
      return null;
    })()`);
  const row_left = (selector, index) =>
    chrome(`(async () => {
      const w = ${W};
      const row = w.gBrowser.selectedBrowser.contentDocument.querySelectorAll(${JSON.stringify(selector)})[${index}];
      return row ? Math.round(row.getBoxQuads({ relativeTo: w.document })[0].getBounds().left) : null;
    })()`);

  await run_case("on about:config g Escape ends the mode as on a web page, za zc zo take the key and zoom nothing, and the box follows when a sidebar opens", async () => {
    await config_rows();
    await press_keys("I");
    await poll_until("ITEM in the bar", mode_is("ITEM"), { timeout_ms: 8000 });
    await box_on_row("#prefs > tr", 0);
    await press_keys("g");
    await press_keys("-k", "Escape");
    await poll_until("NORMAL in the bar after g Escape, as on a web page", mode_is("NORMAL"), { timeout_ms: 5000 });
    await press_keys("I");
    await poll_until("ITEM in the bar again", mode_is("ITEM"), { timeout_ms: 8000 });
    await box_on_row("#prefs > tr", 0);
    const before = await zoom();
    await press_keys("z", "o", "z", "c", "z", "a");
    // The j after the tree keys shows that they were taken, so the zoom read below comes after any zoom they would have run.
    await press_keys("j");
    await box_on_row("#prefs > tr", 1);
    expect((await zoom()) === before, "a tree key zoomed the page");
    expect(await mode_is("ITEM")(), "a tree key ended the mode");
    const left = await box_left();
    await chrome(`(async () => { await ${W}.SidebarController.show("viewBookmarksSidebar"); })()`);
    on_teardown(() => chrome(`(async () => { ${W}.SidebarController.hide(); })()`));
    await poll_until("the box moved with the browser", async () => {
      const [box, row] = [await box_left(), await row_left("#prefs > tr", 1)];
      return box !== null && box !== left && Math.abs(box - row) <= 2;
    }, { timeout_ms: 5000 });
    await chrome(`(async () => { ${W}.SidebarController.hide(); })()`);
    await focus_page();
    await press_keys("-k", "Escape");
    await poll_until("NORMAL in the bar", mode_is("NORMAL"), { timeout_ms: 5000 });
    await close_selected_tab();
  });

  await run_case("on about:processes I starts at once, j and G move the box, and Enter on a row marks it, clicks nothing and waits for the user's Enter", async () => {
    await open_tab("about:processes");
    await poll_until("the process rows", () => in_selected_page(`(win) => win.document.querySelectorAll("#process-tbody > tr").length > 2`), { timeout_ms: 10000 });
    // The page moves and drops rows every 2 s unless the mouse moved in the last 5 s.
    const freeze_rows = () => in_selected_page(`(win) => { win.document.getElementById("process-tbody").dispatchEvent(new win.MouseEvent("mousemove", { bubbles: true })); return true; }`);
    await freeze_rows();
    await focus_page();
    await press_keys("I");
    await poll_until("ITEM in the bar", mode_is("ITEM"), { timeout_ms: 8000 });
    expect((await page_labels()).length === 0, "a lone list got a label");
    const rows = "#process-tbody > tr";
    await box_on_row(rows, 0);
    await press_keys("j");
    await box_on_row(rows, 1);
    await freeze_rows();
    await press_keys("G");
    await box_on_row(rows, (await in_selected_page(`(win) => win.document.querySelectorAll("#process-tbody > tr").length`)) - 1);
    const selected_rows = () => in_selected_page(`(win) => win.document.querySelectorAll("#process-tbody > tr[selected]").length`);
    await press_keys("-k", "Return");
    await poll_until("the row marked for the user's Enter", marked, { timeout_ms: 5000 });
    await sleep(DWELL_MS);
    expect((await selected_rows()) === 0, "the press clicked the row before the user's Enter");
    await press_keys("-k", "Escape");
    await poll_until("the mark gone", async () => !(await marked()), { timeout_ms: 5000 });
    expect(await mode_is("ITEM")(), "the first Escape ended the mode and not the mark");
    await press_keys("-k", "Escape");
    await poll_until("NORMAL in the bar", mode_is("NORMAL"), { timeout_ms: 5000 });
    await close_selected_tab();
  });

  await run_case("on about:support I starts at once on the rows of the top-level tables, j moves the box one row at a time and } jumps to the next table", async () => {
    await open_tab("about:support");
    await poll_until("the support tables", () => in_selected_page(`(win) => win.document.querySelectorAll("#contents > table tr").length > 50`), { timeout_ms: 15000 });
    await focus_page();
    await press_keys("I");
    await poll_until("ITEM in the bar", mode_is("ITEM"), { timeout_ms: 8000 });
    expect((await page_labels()).length === 0, "a lone list got a label");
    const rows = "#contents > table > * > tr";
    await box_on_row(rows, 0);
    await press_keys("j");
    await box_on_row(rows, 1);
    await press_keys("j");
    await box_on_row(rows, 2);
    // The index of the first row of each top-level table among the shown rows, and the shown rows' index of the second table's first row.
    const second_table_first = await in_selected_page(`(win) => {
      const shown = [...win.document.querySelectorAll("#contents > table > * > tr")].filter((row) => row.checkVisibility());
      const tables = [...win.document.querySelectorAll("#contents > table")].filter((table) => table.checkVisibility());
      return shown.indexOf(tables[1].querySelector(":scope > * > tr"));
    }`);
    await press_keys("}");
    // The page's own row list holds hidden rows too, so the box is matched on the shown rows only.
    await poll_until("the box on the next table's first row", async () => {
      const box = await box_top();
      const top = await chrome(`(async () => {
        const w = ${W};
        const shown = [...w.gBrowser.selectedBrowser.contentDocument.querySelectorAll("#contents > table > * > tr")].filter((row) => row.checkVisibility());
        return Math.round(shown[${second_table_first}].getBoxQuads({ relativeTo: w.document })[0].getBounds().top);
      })()`);
      return box !== null && Math.abs(box - top) <= 2;
    }, { timeout_ms: 5000 });
    await press_keys("-k", "Escape");
    await poll_until("NORMAL in the bar", mode_is("NORMAL"), { timeout_ms: 5000 });
    await close_selected_tab();
  });

  await run_case("on about:support Ctrl+Enter opens the row's web link in a background tab and leaves the selected tab, and a row with no link opens nothing", async () => {
    await open_tab("about:support");
    await poll_until("the support tables", () => in_selected_page(`(win) => win.document.querySelectorAll("#contents > table tr").length > 50`), { timeout_ms: 15000 });
    // The page holds no web link in its first rows, so the first row gets one, and the second one about: link.
    await in_selected_page(`(win) => {
      const [first, second] = win.document.querySelectorAll("#contents > table > * > tr");
      for (const [row, href] of [[first, "https://example.com/"], [second, "about:config"]]) {
        const link = win.document.createElement("a");
        link.href = href;
        link.textContent = href;
        row.querySelector("td")?.append(link);
      }
      return true;
    }`);
    const tab_count = () => chrome(`(async () => ${W}.gBrowser.tabs.length)()`);
    const [tabs_before, selected_before] = [await tab_count(), await steps.selected_spec()];
    await focus_page();
    await press_keys("I");
    await poll_until("ITEM in the bar", mode_is("ITEM"), { timeout_ms: 8000 });
    await press_keys("-M", "ctrl", "-k", "Return", "-m", "ctrl");
    await poll_until("the background tab", async () => (await tab_count()) === tabs_before + 1, { timeout_ms: 8000 });
    expect((await steps.selected_spec()) === selected_before, "the selected tab changed");
    // The new tab shows about:blank until its load starts.
    const newest_spec = () => chrome(`(async () => ${W}.gBrowser.tabs[${W}.gBrowser.tabs.length - 1].linkedBrowser.currentURI.spec)()`);
    await poll_until("the new tab on the row's link", async () => (await newest_spec()).startsWith("https://example.com"), { timeout_ms: 8000 });
    await press_keys("j");
    await press_keys("-M", "ctrl", "-k", "Return", "-m", "ctrl");
    await sleep(500);
    expect((await tab_count()) === tabs_before + 1, "an about: link opened a tab");
    expect(await mode_is("ITEM")(), "the key ended the mode");
    await press_keys("-k", "Escape");
    await poll_until("NORMAL in the bar", mode_is("NORMAL"), { timeout_ms: 5000 });
    await chrome(`(async () => { const w = ${W}; w.gBrowser.removeTab(w.gBrowser.tabs[w.gBrowser.tabs.length - 1]); })()`);
    await close_selected_tab();
  });

  await run_case("on about:support Enter on a range opens the first link in this tab and the rest in background tabs", async () => {
    await open_tab("about:support");
    await poll_until("the support tables", () => in_selected_page(`(win) => win.document.querySelectorAll("#contents > table tr").length > 50`), { timeout_ms: 15000 });
    await in_selected_page(`(win) => {
      const [first, second] = win.document.querySelectorAll("#contents > table > * > tr");
      for (const [row, href] of [[first, "https://example.com/one"], [second, "https://example.com/two"]]) {
        const link = win.document.createElement("a");
        link.href = href;
        link.textContent = href;
        row.querySelector("td")?.append(link);
      }
      return true;
    }`);
    const tab_count = () => chrome(`(async () => ${W}.gBrowser.tabs.length)()`);
    const tab_specs = () => chrome(`(async () => [...${W}.gBrowser.tabs].map((tab) => tab.linkedBrowser.currentURI.spec))()`);
    const tabs_before = await tab_count();
    await focus_page();
    await press_keys("I");
    await poll_until("ITEM in the bar", mode_is("ITEM"), { timeout_ms: 8000 });
    await press_keys("v", "j");
    await poll_until("VISUAL in the bar", mode_is("VISUAL"), { timeout_ms: 5000 });
    await press_keys("-k", "Return");
    await poll_until("the background tab and this tab on the links", async () => {
      const specs = await tab_specs();
      return specs.length === tabs_before + 1 && specs.at(-1).startsWith("https://example.com/two") && specs.some((spec, at) => at < specs.length - 1 && spec.startsWith("https://example.com/one"));
    }, { timeout_ms: 10000 });
    await chrome(`(async () => { const w = ${W}; w.gBrowser.removeTab(w.gBrowser.tabs[w.gBrowser.tabs.length - 1]); })()`);
    await close_selected_tab();
  });

  await run_case("on about:firefoxview I starts at once on the tab list in its shadow roots, j moves the box down its rows, and Enter on the second row opens that tab", async () => {
    await open_tab("about:logo");
    await open_tab("about:firefoxview#opentabs");
    // The list and its rows sit in nested shadow roots, so the page's own query cannot reach them. Production finds the list first and then its rows beneath it, and so does this.
    const shown_rows = `(doc) => {
      const walk = (scope, selector, depth) => {
        const found = [...scope.querySelectorAll(selector)];
        if (depth < 6) for (const host of [scope, ...scope.querySelectorAll("*")]) if (host.openOrClosedShadowRoot) found.push(...walk(host.openOrClosedShadowRoot, selector, depth + 1));
        return found;
      };
      return walk(doc, "#fxview-tab-list[role=list]", 0).flatMap((list) => walk(list, "[role=listitem]", 0)).filter((row) => row.checkVisibility());
    }`;
    await poll_until("two open-tab rows", () => in_selected_page(`(win) => (${shown_rows})(win.document).length >= 2`), { timeout_ms: 15000 });
    await focus_page();
    await press_keys("I");
    await poll_until("ITEM in the bar", mode_is("ITEM"), { timeout_ms: 8000 });
    expect((await page_labels()).length === 0, "a lone list got a label");
    const top_of = (index) => chrome(`(async () => {
      const w = ${W};
      const row = (${shown_rows})(w.gBrowser.selectedBrowser.contentDocument)[${index}];
      return row ? Math.round(row.getBoxQuads({ relativeTo: w.document })[0].getBounds().top) : null;
    })()`);
    const box_on = (index) => poll_until(`the box on row ${index}`, async () => {
      const [box, row] = [await box_top(), await top_of(index)];
      return box !== null && row !== null && Math.abs(box - row) <= 2;
    }, { timeout_ms: 5000 });
    await box_on(0);
    // The row's controls sit in its shadow root at tabindex -1, so Tab must still reach them, one stop per control, and wrap to the row link.
    const focused_in_row = (index) => chrome(`(async () => {
      const w = ${W};
      const row = (${shown_rows})(w.gBrowser.selectedBrowser.contentDocument)[${index}];
      let active = w.gBrowser.selectedBrowser.contentDocument.activeElement;
      while (active?.openOrClosedShadowRoot?.activeElement) active = active.openOrClosedShadowRoot.activeElement;
      let at = active;
      while (at && at !== row) at = at.parentNode ?? at.host;
      if (at !== row || active === row) return null;
      let host = active;
      while (host.getRootNode().host && host.getRootNode().host !== row) host = host.getRootNode().host;
      return { name: host.id || host.localName, dismiss: host.classList.contains("dismiss-button") };
    })()`);
    const tab_stops = [];
    for (let step = 0; step < 6; step++) {
      await press_keys("-k", "Tab");
      await poll_until(`the focus on a control of the first row after Tab ${step + 1}`, async () => (await focused_in_row(0)) !== null, { timeout_ms: 5000 });
      tab_stops.push(await focused_in_row(0));
      if (tab_stops.length > 1 && tab_stops.at(-1).name === tab_stops[0].name) break;
    }
    expect(tab_stops.length >= 3 && tab_stops.at(-1).name === tab_stops[0].name, `Tab did not wrap to the row link: ${JSON.stringify(tab_stops)}`);
    expect(new Set(tab_stops.slice(0, -1).map((stop) => stop.name)).size === tab_stops.length - 1, `Tab stopped twice on one control: ${JSON.stringify(tab_stops)}`);
    // Enter on the dismiss button waits for the user's Enter, so the row stays.
    const dismiss_at = tab_stops.findIndex((stop) => stop.dismiss);
    expect(dismiss_at >= 0, `no dismiss button among the Tab stops: ${JSON.stringify(tab_stops)}`);
    // Back on the row link after the wrap, so each Tab goes one stop on.
    for (let step = 0; step < dismiss_at; step++) await press_keys("-k", "Tab");
    await poll_until("the focus on the dismiss button", async () => (await focused_in_row(0))?.dismiss === true, { timeout_ms: 5000 });
    const row_count = () => chrome(`(async () => (${shown_rows})(${W}.gBrowser.selectedBrowser.contentDocument).length)()`);
    const rows_before = await row_count();
    await press_keys("-k", "Return");
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect((await row_count()) === rows_before, "Enter on the dismiss button removed the row with no confirm");
    await press_keys("-k", "Escape");
    await poll_until("the row's link back in focus after the confirm", async () => (await focused_in_row(0)) !== null, { timeout_ms: 3000 });
    await press_keys("j");
    await box_on(1);
    // Enter presses the row's link in its shadow root, which switches to that tab and ends the mode.
    await press_keys("-k", "Return");
    await poll_until("the selected tab to leave Firefox View", async () => !(await steps.selected_spec()).startsWith("about:firefoxview"), { timeout_ms: 8000 });
    await poll_until("NORMAL in the bar", mode_is("NORMAL"), { timeout_ms: 5000 });
    await close_selected_tab();
    await chrome(`(async () => { const w = ${W}; for (const tab of [...w.gBrowser.tabs]) if (tab.linkedBrowser?.currentURI.spec.startsWith("about:firefoxview")) w.gBrowser.removeTab(tab); })()`);
  });
}
