// The browser module's commands feature (browser_module/desertfox-commands.js) on the pages it exists for: key sequences, counts and the command line panel on about:preferences, and zi and : on the PDF viewer and Reader View with the page code on.
// Also the address bar taking the line when the panel is refused, the toolbar switch, a remapped key following, and the ignore toggle giving j back to pdf.js.
import { createServer } from "node:http";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { collapsed_layout_steps, LAYOUTS, SWITCH_KEYS } from "./collapsed_layouts.mjs";
import { make_article, make_pdf, module_steps, NO_EFFECT_MS, panel_steps } from "./browser_module_steps.mjs";

export const areas = ["tabs", "scroll", "keys", "cmdline"];

const W = `Services.wm.getMostRecentWindow("navigator:browser")`;
const STATE_KEY = "desertfox_browser_module_state";
const SHIFT_ESCAPE = ["-M", "shift", "-k", "Escape", "-m", "shift"];
const CONFIG_SNAPSHOT_KEY = "desertfox_browser_module_snapshot_config";
const TOGGLE = ["-M", "ctrl", "-M", "alt", "d", "-m", "alt", "-m", "ctrl"];

export async function run_cases(context) {
  const { run_case, setup, expect, poll_until, press_keys, sleep, on_teardown, run_line, config_copy, config_dir, load_config_dir } = context;
  const steps = module_steps(context);
  const panel = panel_steps(context, steps);
  const { chrome, session_value, open_tab, wait_loaded, focus_page, switches_one, switches_none, selected_spec, in_selected_page, close_selected_tab, home } = steps;
  const layouts = collapsed_layout_steps({ chrome, W, press_keys, focus_page, poll_until, expect, sleep });
  const files_dir = mkdtempSync(join(tmpdir(), "desertfox-module-commands-"));
  writeFileSync(join(files_dir, "long.pdf"), make_pdf(6), "latin1");
  const pdf_url = pathToFileURL(join(files_dir, "long.pdf")).href;
  const article_server = createServer((_request, response) => response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(make_article()));
  await new Promise((resolve) => article_server.listen(0, "127.0.0.1", resolve));
  context.on_teardown(() => new Promise((resolve) => article_server.close(resolve)));
  const reader_url = `about:reader?url=${encodeURIComponent(`http://127.0.0.1:${article_server.address().port}/article`)}`;

  const tab_count = () => chrome(`(async () => ${W}.gBrowser.tabs.length)()`);
  const window_count = () => chrome(`(async () => [...Services.wm.getEnumerator("navigator:browser")].length)()`);
  const selected_index = () => chrome(`(async () => ${W}.gBrowser.tabContainer.selectedIndex)()`);
  const select_index = (index) => chrome(`(async () => { const w = ${W}; w.gBrowser.selectedTab = w.gBrowser.tabs[${index}]; })()`);
  const load_in_tab = async (url) => {
    await chrome(`(async () => ${W}.gBrowser.selectedBrowser.fixupAndLoadURIString(${JSON.stringify(url)}, { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() }))()`);
    await wait_loaded((spec) => spec.startsWith(url.split("?")[0]));
  };
  // The PDF viewer and Reader View fill the page after the load. Every page here needs the keys to reach the page and the module's state to hold the tree.
  const page_ready = async (page) => {
    await poll_until(`${page} to draw its content`, () => in_selected_page(`(win) => win.document.readyState === "complete" && (win.document.body?.textContent?.length ?? 0) > 20`), { timeout_ms: 8000 });
    await focus_page();
  };
  const bar_state = () => chrome(`(async () => { const bar = ${W}.gURLBar; return { focused: bar.focused, value: bar.value }; })()`);
  // Counts the address bar's queries from now on. A query is what reaches the search suggestion providers, so a filled bar must start none.
  const watch_queries = async () => {
    on_teardown(() => chrome(`(async () => { Services.desertfox_key_test_unwatch_queries?.(); delete Services.desertfox_key_test_unwatch_queries; delete Services.desertfox_key_test_queries; })()`));
    await chrome(`(async () => {
      Services.desertfox_key_test_unwatch_queries?.();
      const bar = ${W}.gURLBar;
      Services.desertfox_key_test_queries = 0;
      bar.startQuery = function (...args) { Services.desertfox_key_test_queries++; return Object.getPrototypeOf(bar).startQuery.apply(bar, args); };
      Services.desertfox_key_test_unwatch_queries = () => { delete bar.startQuery; };
    })()`);
  };
  const query_count = () => chrome(`(async () => Services.desertfox_key_test_queries)()`);
  const zoom = () => chrome(`(async () => ${W}.ZoomManager.getZoomForBrowser(${W}.gBrowser.selectedBrowser))()`);

  await setup("turn the module on, with the tree in its state", async () => {
    await steps.turn_on_module();
    await poll_until("the state to hold the key tree", async () => !!(await session_value(STATE_KEY))?.tree?.children?.x);
    const status = await steps.module_status();
    expect(status.features.includes("desertfox-commands.js"), `the module loaded ${status.features.join(", ")}`);
  });

  // These cases cover the module's own key path, so the page code stays off on the PDF viewer and Reader View. The case near the end covers the setting on.
  await setup("turn browser_module_pages off", async () => {
    await run_line(":set browser_module_pages false");
    await poll_until("the config snapshot with the setting off", async () => (await session_value(CONFIG_SNAPSHOT_KEY))?.value?.settings?.browser_module_pages !== true);
  });

  {
    const [page, url] = ["about:preferences", "about:preferences"];
    const id = page.replace(/\W+/g, "_");
    // A page before this one, so H has somewhere to go, and a second tab of the page, so xx leaves the selection on it.
    const two_tabs = async (name) => {
      await home(`bmc_${id}_${name}`);
      await open_tab(url);
      await page_ready(page);
      await open_tab("about:robots");
      await load_in_tab(url);
      await page_ready(page);
    };
    const close_others = () => chrome(`(async () => { const w = ${W}; w.gBrowser.selectedTab = w.gBrowser.tabs[0]; for (const tab of [...w.gBrowser.tabs].slice(1)) w.gBrowser.removeTab(tab); })()`);

    await run_case(`on ${page}: H and L go back and forward, xx closes the tab and u brings it back`, async () => {
      await two_tabs("history");
      await press_keys("H");
      await poll_until(`H to go back to about:robots from ${page}`, async () => (await selected_spec()) === "about:robots");
      await focus_page();
      await press_keys("L");
      await wait_loaded((spec) => spec.startsWith(url.split("?")[0]));
      await page_ready(page);

      const tabs = await tab_count();
      await press_keys("xx");
      await poll_until(`xx to close the tab of ${page}`, async () => (await tab_count()) === tabs - 1);
      await page_ready(page);
      await press_keys("u");
      await poll_until(`u to bring the tab back on ${page}`, async () => (await tab_count()) === tabs);
      await sleep(300);
      expect((await tab_count()) === tabs, `u left ${await tab_count()} tabs, not ${tabs}`);
      await page_ready(page);
      await close_others();
    });

    await run_case(`on ${page}: gt, ]t and 5J switch tabs (5J straight to the target), and << moves the tab`, async () => {
      await two_tabs("switch");
      const here = await selected_index();
      await switches_one(`gt on ${page}`, ["gt"]);
      await select_index(here);
      await focus_page();
      await switches_one(`]t on ${page}`, ["]t"]);
      await select_index(here);
      await focus_page();
      await steps.watch_switches();
      const tab_total = await tab_count();
      await press_keys("5J");
      await poll_until(`5J on ${page} to switch the tab`, async () => (await steps.switch_count()) >= 1);
      await sleep(300);
      expect((await steps.switch_count()) === 1, `5J switched ${await steps.switch_count()} times, not once straight to the target`);
      const target = (here + 5) % tab_total;
      expect((await selected_index()) === target, `5J landed on tab ${await selected_index()}, not tab ${target}`);
      await select_index(here);
      await focus_page();

      await press_keys("<<");
      await poll_until(`<< to move the tab of ${page} left`, async () => (await selected_index()) === here - 1);
      await focus_page();
      await close_others();
    });

    await run_case(`on ${page}: 4J lands where four single J land, past a hidden tab, a split pair and a collapsed group`, async () => {
      await two_tabs("skip");
      // Tabs: 0 home, 1 and 2 the page, then 3 hidden, 4 and 5 a split pair, 6 and 7 a collapsed group, 8 and 9 plain.
      await chrome(`(async () => {
        const w = ${W};
        for (let n = 0; n < 7; n++) w.gBrowser.addTrustedTab("about:blank");
        const tabs = [...w.gBrowser.tabs];
        w.gBrowser.hideTab(tabs[3]);
        w.gBrowser.addTabSplitView([tabs[4], tabs[5]]);
        w.gBrowser.addTabGroup([tabs[6], tabs[7]], { label: "skipped" }).collapsed = true;
        w.gBrowser.selectedTab = tabs[2];
      })()`);
      await focus_page();
      // Firefox's own J, three times, is the oracle for the target.
      const target = await chrome(`(async () => {
        const w = ${W};
        const start = w.gBrowser.selectedTab;
        for (let n = 0; n < 4; n++) w.gBrowser.tabContainer.advanceSelectedTab(1, true);
        const at = w.gBrowser.tabContainer.selectedIndex;
        w.gBrowser.selectedTab = start;
        return at;
      })()`);
      expect(target !== 6 && target !== 7, `the oracle landed on tab ${target}, where a count that takes the hidden tab or the collapsed group for stops lands, so the case proves nothing`);
      await focus_page();
      await steps.watch_switches();
      await press_keys("4J");
      await poll_until(`4J on ${page} to switch the tab`, async () => (await steps.switch_count()) >= 1);
      await sleep(400);
      expect((await steps.switch_count()) === 1, `4J switched ${await steps.switch_count()} times, not once`);
      expect((await selected_index()) === target, `4J landed on tab ${await selected_index()}, four single J land on tab ${target}`);
      await close_others();
    });

    await run_case(`on ${page}: J, 4J, K and 3K skip the tabs of a collapsed group as Firefox's switch does`, async () => {
      for (const name of ["ahead", "current_inside", "between_target", "both_ends", "pinned_wrap", "hidden"]) {
        await two_tabs(`group_${name}`);
        await layouts.keep_current();
        for (const keys of SWITCH_KEYS) await layouts.switches_like_firefox(page, LAYOUTS[name], keys, steps.watch_switches, steps.switch_count);
        await layouts.leave();
      }
    });

    await run_case(`on ${page}: dd and D leave a collapsed group and focus the stop past it`, async () => {
      await two_tabs("group_dd");
      await layouts.keep_current();
      await layouts.closes_to_stop(page, LAYOUTS.just_before, "dd", 1);
      await layouts.leave();
      await two_tabs("group_D");
      await layouts.keep_current();
      await layouts.closes_to_stop(page, LAYOUTS.just_after, "D", -1);
      await layouts.leave();
    });

    await run_case(`on ${page}: zi zooms, Wn opens a window, and : opens the command line panel`, async () => {
      await two_tabs("bar");
      const zoom_before = await zoom();
      on_teardown(() => chrome(`(async () => { for (const w of Services.wm.getEnumerator("navigator:browser")) for (const tab of w.gBrowser.tabs) w.FullZoom.reset(tab.linkedBrowser); })()`));
      await press_keys("zi");
      await poll_until(`zi to zoom in ${page}`, async () => (await zoom()) > zoom_before);
      await chrome(`(async () => ${W}.FullZoom.reset(${W}.gBrowser.selectedBrowser))()`);
      await focus_page();

      const windows = await window_count();
      const first_window = await chrome(`(async () => { Services.desertfox_key_test_first_window = ${W}; return true; })()`);
      expect(first_window, "the window was not kept");
      await press_keys("Wn");
      await poll_until(`Wn on ${page} to open a window`, async () => (await window_count()) === windows + 1);
      await chrome(`(async () => { const first = Services.desertfox_key_test_first_window; delete Services.desertfox_key_test_first_window; for (const w of Services.wm.getEnumerator("navigator:browser")) if (w !== first) w.close(); first.focus(); })()`);
      await poll_until("the new window to close", async () => (await window_count()) === windows);
      await focus_page();

      await press_keys(":");
      await panel.wait_open(`: on ${page}`);
      await steps.watch_switches();
      await press_keys("tab.next");
      await panel.line_holds("tab.next");
      await press_keys("-k", "Return");
      await poll_until(`tab.next in the panel over ${page} to switch the tab and close the panel`, async () => (await steps.switch_count()) === 1 && (await panel.state()).state === "none", { timeout_ms: 5000 });

      await close_others();
    });
  }

  await run_case("when the module refuses the panel, o on about:support fills the address bar with df and the open command, and starts no query", async () => {
    await home("bmc_prompt");
    await open_tab("about:support");
    await focus_page();
    // A stray element under the panel's id: the module refuses a second panel, so the address bar takes the line.
    await chrome(`(async () => { const doc = ${W}.document; const stray = doc.createXULElement("box"); stray.id = "desertfox-cmdline-panel"; stray.dataset.keyTest = "stray"; doc.documentElement.appendChild(stray); })()`);
    on_teardown(() => chrome(`(async () => { for (const w of Services.wm.getEnumerator("navigator:browser")) w.document.querySelector('[data-key-test="stray"]')?.remove(); })()`));
    await watch_queries();
    await press_keys("o");
    await poll_until("o to fill the address bar", async () => {
      const bar = await bar_state();
      return bar.focused && bar.value.startsWith("df ") && bar.value.length > 3;
    });
    await sleep(300);
    expect((await query_count()) === 0, `filling the bar started ${await query_count()} queries`);
    await press_keys("-k", "Escape");
    await chrome(`(async () => ${W}.document.querySelector('[data-key-test="stray"]')?.remove())()`);
    await close_selected_tab();
  });

  await run_case("with the toolbar switch off, xx and : do nothing on about:support", async () => {
    await home("bmc_switch");
    await open_tab("about:support");
    await focus_page();
    on_teardown(async () => {
      if ((await session_value(STATE_KEY))?.enabled === false) await press_keys(...TOGGLE);
    });
    await press_keys(...TOGGLE);
    await poll_until("the state to say off", async () => (await session_value(STATE_KEY))?.enabled === false);
    const tabs = await tab_count();
    await press_keys("xx:");
    await sleep(NO_EFFECT_MS);
    expect((await tab_count()) === tabs && !(await bar_state()).focused && (await panel.state()).state === "none", "a key ran with DesertFox off");
    await press_keys(...TOGGLE);
    await poll_until("the state to say on", async () => (await session_value(STATE_KEY))?.tree !== undefined);
    await close_selected_tab();
  });

  await run_case("in the PDF viewer Shift+Escape gives j and J to pdf.js, and pressing it again takes them back", async () => {
    await home("bmc_ignore");
    await open_tab(pdf_url);
    await poll_until("the PDF to open with its pages", () => in_selected_page(`(win) => (win.wrappedJSObject?.PDFViewerApplication?.pagesCount ?? 0) > 1`), { timeout_ms: 8000 });
    await focus_page();
    const pdf_page = () => in_selected_page(`(win) => win.wrappedJSObject.PDFViewerApplication.page`);
    expect((await pdf_page()) === 1, `the PDF opened on page ${await pdf_page()}`);
    await press_keys(...SHIFT_ESCAPE);
    await sleep(100);
    await press_keys("j");
    await poll_until("pdf.js to take j to the next page", async () => (await pdf_page()) === 2);
    await switches_none("J in ignore mode");
    await press_keys(...SHIFT_ESCAPE);
    await switches_one("J after ignore mode ends");
    await close_selected_tab();
  });

  await run_case("with browser_module_pages on, zi and : still work on the PDF viewer and Reader View", async () => {
    on_teardown(() => chrome(`(async () => { for (const w of Services.wm.getEnumerator("navigator:browser")) for (const tab of w.gBrowser.tabs) w.FullZoom.reset(tab.linkedBrowser); })()`));
    await home("bmc_pages_on_set");
    await run_line(":set browser_module_pages true");
    on_teardown(() => run_line(":set browser_module_pages false"));
    await poll_until("the config snapshot with the setting on", async () => (await session_value(CONFIG_SNAPSHOT_KEY))?.value?.settings?.browser_module_pages === true);
    for (const [page, url] of [["the PDF viewer", pdf_url], ["Reader View", reader_url]]) {
      await home(`bmc_pages_on_${page.replace(/\W+/g, "_")}`);
      await open_tab(url);
      await page_ready(page);
      const zoom_before = await zoom();
      await press_keys("zi");
      if (page === "the PDF viewer") {
        // The browser's zoom does not reach the PDF viewer's own scale, so the case reads the page code's run of zoom.by and DesertFox's answer.
        const sent = async () => ((await session_value("desertfox_browser_module_from_module")) ?? []).find((message) => message.kind === "page_call" && message.args.message.includes("zoom.by"));
        await poll_until("the page code to send zi", async () => !!(await sent()));
        const id = (await sent()).id;
        const reply = async () => ((await session_value("desertfox_browser_module_from_extension")) ?? []).find((message) => message.reply_to === id);
        await poll_until("DesertFox to answer zi", async () => !!(await reply()));
        expect((await reply()).ok === true, `DesertFox refused zi on the PDF viewer: ${JSON.stringify(await reply())}`);
      } else {
        await poll_until(`zi to zoom in ${page}`, async () => (await zoom()) > zoom_before);
      }
      await chrome(`(async () => ${W}.FullZoom.reset(${W}.gBrowser.selectedBrowser))()`);
      await focus_page();
      // With the setting on, the page code draws the command line in the page, not in the module's panel.
      await steps.watch_switches();
      await press_keys(":");
      await press_keys("tab.next");
      await press_keys("-k", "Return");
      await poll_until(`: on ${page} to take a command that switches the tab`, async () => (await steps.switch_count()) === 1, { timeout_ms: 5000 });
      expect((await panel.state()).state === "none", `: on ${page} opened the module's panel`);
      await close_selected_tab();
    }
    await run_line(":set browser_module_pages false");
    await home("bmc_end");
  });

  await run_case("x, a visit to the about:preferences search box, then x closes nothing", async () => {
    await home("bmc_field_reset");
    await open_tab("about:preferences");
    await page_ready("about:preferences");
    const tabs = await tab_count();
    await press_keys("x");
    await in_selected_page(`(win) => { win.document.querySelector("#searchInput")?.focus(); return true; }`);
    await poll_until("the search box to take the focus", () => chrome(`(async () => ${W}.windowUtils.IMEStatus === Components.interfaces.nsIDOMWindowUtils.IME_STATUS_ENABLED)()`));
    await press_keys("a");
    await focus_page();
    await press_keys("x");
    await sleep(NO_EFFECT_MS);
    expect((await tab_count()) === tabs, "the x typed before the field and the x after it closed the tab");
    await close_selected_tab();
  });

  await run_case("last, as the config stays remapped to the end of the piece: a key remapped in the config follows on about:support, and the key it freed leaves the tree", async () => {
    await home("bmc_remap");
    const dir = config_copy();
    writeFileSync(join(dir, "keymap.d", "90-browser-module-commands.toml"), '[normal]\nQ = "tab.duplicate"\nxx = "hint.run"\n');
    on_teardown(() => load_config_dir(config_dir));
    await load_config_dir(dir);
    {
      await poll_until("the tree to hold Q and to have lost xx", async () => {
        const tree = (await session_value(STATE_KEY))?.tree;
        return tree?.children?.Q === "forward" && tree.children.x?.children?.x === undefined;
      });
      await open_tab("about:support");
      await focus_page();
      const tabs = await tab_count();
      await press_keys("Q");
      await poll_until("Q to duplicate the tab", async () => (await tab_count()) === tabs + 1);
      await focus_page();
      await press_keys("xx");
      await sleep(NO_EFFECT_MS);
      expect((await tab_count()) === tabs + 1, "xx still closed a tab after the remap freed it");
      await chrome(`(async () => { const w = ${W}; w.gBrowser.selectedTab = w.gBrowser.tabs[0]; for (const tab of [...w.gBrowser.tabs].slice(1)) w.gBrowser.removeTab(tab); })()`);
    }
  });

}
