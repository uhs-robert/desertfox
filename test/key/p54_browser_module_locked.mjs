// The browser module (browser_module/) on the pages it exists for: the tab keys and jk on about:preferences, about:addons, the PDF viewer and Reader View, a tab still loading, fields on about:preferences and on a page in a content process, blur_on_load on about:preferences, and a DesertFox page where it must stay out.
// Also its start: the run's Firefox copy holds a drop-in that throws at load before the module (firefox_copy.mjs), and Firefox must still work with the module loaded.
import { createServer } from "node:http";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { make_article, make_pdf, module_steps, read_state } from "./browser_module_steps.mjs";

export const areas = ["tabs", "scroll"];

const CONFIG_SNAPSHOT_KEY = "desertfox_browser_module_snapshot_config";

export async function run_cases(context) {
  const { run_case, setup, expect, poll_until, press_keys, url_of, sleep, in_background, run_line } = context;
  const steps = module_steps(context);
  const { chrome, module_status, open_tab, focus_page, switches_one, switches_none, scrolls, page_scroll, in_selected_page, close_selected_tab, home } = steps;
  // What the page and the window held when a scroll or a switch went wrong. Read after the fact, so it shows the state that outlived the key.
  const scroll_state = () =>
    in_selected_page(`(win) => {
      const doc = win.document;
      const boxes = [...doc.querySelectorAll("*")].filter((node) => node.scrollTop > 0 || node.scrollHeight > node.clientHeight + 200).slice(0, 6).map((node) => ({ node: node.localName + (node.id ? "#" + node.id : ""), top: node.scrollTop, height: node.scrollHeight, client: node.clientHeight }));
      const spacers = [...doc.querySelectorAll("div")].filter((node) => node.style.height === "4000px").map((node) => ({ connected: node.isConnected, offset_height: node.offsetHeight }));
      const scrolling = doc.scrollingElement;
      return { spec: String(win.location), ready: doc.readyState, scroll_y: win.scrollY, scrolling: scrolling ? { top: scrolling.scrollTop, height: scrolling.scrollHeight, client: scrolling.clientHeight } : null, boxes, spacers, active: doc.activeElement?.localName ?? null };
    }`);
  const field_state = async () => ({
    window: await read_state(() => chrome(`(async () => { const w = Services.wm.getMostRecentWindow("navigator:browser"); const b = w.gBrowser.selectedBrowser; return { ime: w.windowUtils.IMEStatus, module_sees_field: Services.desertfox_browser_module?.ime_in_field?.(w) ?? null, selected: b.currentURI.spec, inner_window_id: b.innerWindowID, remote: b.isRemoteBrowser, focused_element: Services.focus.focusedElement?.localName ?? null, focused_window: String(Services.focus.focusedWindow?.location ?? null) }; })()`)),
    page: await read_state(() => in_selected_page(`(win) => ({ active: win.document.activeElement?.id || win.document.activeElement?.localName || null, has_focus: win.document.hasFocus(), value: win.document.getElementById("f")?.value ?? null })`)),
    keys: await steps.key_trace(),
  });
  // A scroll key that did nothing: the offsets before the key and now.
  const scrolls_or_say = async (key, what, options) => {
    const before = await read_state(page_scroll);
    try {
      await scrolls(key, what, options);
    } catch (error) {
      throw new Error(`${error.message} (scroll sum ${JSON.stringify(before)} before the key, ${JSON.stringify(await read_state(page_scroll))} now, ${JSON.stringify(await read_state(scroll_state))})`, { cause: error });
    }
  };
  const files_dir = mkdtempSync(join(tmpdir(), "desertfox-module-pages-"));
  writeFileSync(join(files_dir, "long.pdf"), make_pdf(6), "latin1");
  const file_url = (name) => pathToFileURL(join(files_dir, name)).href;
  // Reader View takes no file: or data: article, so this piece serves its own.
  const article_server = createServer((_request, response) => response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(make_article()));
  await new Promise((resolve) => article_server.listen(0, "127.0.0.1", resolve));
  context.on_teardown(() => new Promise((resolve) => article_server.close(resolve)));
  const article_url = `http://127.0.0.1:${article_server.address().port}/article`;

  await run_case("Firefox starts with a drop-in that throws at load, and the module loads after it into every window, idle with its pref unset", async () => {
    // A Firefox build from the caller has no throwing drop-in, so only the run's own copy checks it.
    if (process.env.KEY_TEST_THROWING_DROP_IN === "1") expect((await chrome(`(async () => Services.desertfox_key_test_throws_loaded ?? 0)()`)) >= 1, "the throwing drop-in never ran, so this case tests nothing");
    const status = await module_status();
    const windows = await chrome(`(async () => [...Services.wm.getEnumerator("navigator:browser")].length)()`);
    expect(status?.windows === windows, `the module holds ${JSON.stringify(status)} for ${windows} windows`);
    // An earlier piece on this Firefox can have turned the module on, which loads its frame scripts for the session. The pref decides each key, so the check below holds either way.
    expect((await chrome(`(async () => Services.prefs.prefHasUserValue("desertfox.browser_module.enabled"))()`)) === false, "the module's pref is set before this piece turned it on");
    expect(status.errors.length === 0, `the module logged: ${status.errors.join("; ")}`);
    await home("bm_start");
    await open_tab("about:support");
    await focus_page();
    await switches_none("J on about:support with the pref unset");
    await close_selected_tab();
  });

  // This piece covers the module's own key path, so the page code stays off on the PDF viewer and Reader View. p54_browser_module_page_code covers it on.
  await setup("turn the module on, with browser_module_pages off", async () => {
    await steps.turn_on_module();
    await run_line(":set browser_module_pages false");
    await poll_until("the config snapshot with the setting off", async () => (await steps.session_value(CONFIG_SNAPSHOT_KEY))?.value?.settings?.browser_module_pages !== true);
  });

  // The list of add-ons is too short to scroll in a test profile, so the case makes it long.
  const lengthen = () => in_selected_page(`(win) => { const spacer = win.document.createElement("div"); spacer.style.height = "4000px"; (win.document.querySelector("#main") ?? win.document.body).append(spacer); return true; }`);
  for (const [page, url, scroll, prepare] of [
    ["about:preferences", "about:preferences", true],
    ["about:addons", "about:addons", true, lengthen],
    ["the PDF viewer", file_url("long.pdf"), true],
    ["Reader View", `about:reader?url=${encodeURIComponent(article_url)}`, true],
  ]) {
    await run_case(`J and K switch exactly one tab on ${page}${scroll ? ", and j and k scroll it" : ""}`, async () => {
      await home(`bm_from_${page.replace(/\W+/g, "_")}`);
      await open_tab(url);
      await prepare?.();
      // The PDF viewer and Reader View fill the page after the load.
      if (scroll) await poll_until(`${page} to have room to scroll`, () => in_selected_page(`(win) => [win.document.scrollingElement, ...win.document.querySelectorAll("*")].some((node) => node && node.scrollHeight > node.clientHeight + 200 && (node === win.document.scrollingElement || /auto|scroll/.test(win.getComputedStyle(node).overflowY)))`), { timeout_ms: 8000 });
      await focus_page();
      if (scroll) {
        await scrolls_or_say("j", page);
        await scrolls_or_say("k", page, { down: false });
        await scrolls_or_say("G", page);
      }
      await switches_one(`J on ${page}`);
      await switches_one(`K back to ${page}`, ["K"]);
      expect((await steps.selected_spec()).startsWith(url.split("?")[0]), `K did not come back to ${page}`);
      await close_selected_tab();
    });
  }

  await run_case("typed text reaches the field on about:preferences, and J there types", async () => {
    await home("bm_prefs_field");
    await open_tab("about:preferences");
    // The search box takes the focus when the page opens.
    await poll_until("the search box to hold the focus", () => chrome(`(async () => Services.wm.getMostRecentWindow("navigator:browser").windowUtils.IMEStatus === Components.interfaces.nsIDOMWindowUtils.IME_STATUS_ENABLED)()`));
    await switches_none("J in the about:preferences search box", ["JjkG"]);
    const typed = await in_selected_page(`(win) => { let node = win.document.activeElement; while (node?.shadowRoot?.activeElement) node = node.shadowRoot.activeElement; return node?.value ?? null; }`);
    expect(typed === "JjkG", `the search box holds ${JSON.stringify(typed)}`);
    await close_selected_tab();
  });

  await run_case("with blur_on_load on, about:preferences loses the search box focus it took on load, so J switches at once", async () => {
    await home("bm_prefs_blur");
    await run_line(":set blur_on_load true");
    try {
      await poll_until("the module state to carry blur_on_load", async () => (await steps.session_value("desertfox_browser_module_state"))?.blur_on_load === true);
      await open_tab("about:preferences");
      // The case before this one shows the page focusing its search box on load. Past the load window the focus must be out of it.
      await poll_until("about:preferences to finish loading", () => in_selected_page(`(win) => win.document.readyState === "complete"`));
      await sleep(1500);
      expect((await chrome(`(async () => Services.wm.getMostRecentWindow("navigator:browser").windowUtils.IMEStatus === Components.interfaces.nsIDOMWindowUtils.IME_STATUS_DISABLED)()`)) === true, "the search box kept the focus with blur_on_load on");
      await switches_one("J on about:preferences just after it opened");
      // A switch back blurs the box the page focuses as it is shown, though a typed key gave the page sticky activation, which the load window refuses.
      const ime_enabled = () => chrome(`(async () => Services.wm.getMostRecentWindow("navigator:browser").windowUtils.IMEStatus === Components.interfaces.nsIDOMWindowUtils.IME_STATUS_ENABLED)()`);
      const select_prefs = (wanted) => chrome(`(async () => { const w = Services.wm.getMostRecentWindow("navigator:browser"); w.gBrowser.selectedTab = w.gBrowser.tabs.find((tab) => tab.linkedBrowser.currentURI.spec.startsWith("about:preferences") === ${wanted}); })()`);
      await select_prefs(true);
      // Past the window this switch opened, which would blur this focus too.
      await sleep(1200);
      await in_selected_page(`(win) => { win.document.getElementById("searchInput").focus(); return true; }`);
      await poll_until("the search box to hold the focus", ime_enabled);
      await press_keys("x");
      await poll_until("x to reach the search box", () => in_selected_page(`(win) => win.document.getElementById("searchInput").value === "x" && win.navigator.userActivation.hasBeenActive`));
      // The page stands in for one that focuses its field on each show, as a chat page does.
      await in_selected_page(`(win) => { win.document.addEventListener("visibilitychange", () => { if (win.document.hidden) return; win.document.getElementById("searchInput").focus(); win.document.documentElement.dataset.p54ShowFocus = String(Number(win.document.documentElement.dataset.p54ShowFocus ?? 0) + 1); }); return true; }`);
      await select_prefs(false);
      await sleep(300);
      await select_prefs(true);
      await poll_until("the page to focus its search box on the show", () => in_selected_page(`(win) => win.document.documentElement.dataset.p54ShowFocus === "1"`), { timeout_ms: 3000 });
      await sleep(300);
      await poll_until("the search box to lose the focus after the switch back", async () => !(await ime_enabled()), { timeout_ms: 3000 });
      await switches_one("J on about:preferences just after a switch back");
      await select_prefs(true);
      await close_selected_tab();
    } finally {
      // The command line opens from a DesertFox page.
      await home("bm_prefs_blur_end");
      await run_line(":set blur_on_load false");
      // The next case opens a page whose field takes the focus as it loads, and that page still blurs it while the setting counts as on. The state leaves the field out once the setting is off.
      await poll_until("the module state to drop blur_on_load", async () => {
        const state = await steps.session_value("desertfox_browser_module_state");
        return state !== null && state !== undefined && state.blur_on_load !== true;
      });
    }
  });

  await run_case("a field on a page in a content process types, even for a key that comes right after the focus", async () => {
    await home("bm_remote_field");
    // DesertFox's content script runs on this data: page too, and the module leaves a key to it while it is live, so the key reaches the page whichever way the module reads the field. The case tests that a key typed into a just focused field stays in it.
    await open_tab(`data:text/html,${encodeURIComponent('<!doctype html><input id="f"><div style="height:4000px"></div>')}`);
    await focus_page();
    await in_selected_page(`(win) => { win.document.getElementById("f").focus(); return true; }`);
    await steps.trace_keys();
    try {
      await switches_none("J in the field", ["Jjk"]);
    } catch (error) {
      throw new Error(`${error.message} (${JSON.stringify(await field_state())})`, { cause: error });
    }
    const typed = await in_selected_page(`(win) => win.document.getElementById("f").value`);
    expect(typed === "Jjk", `the field holds ${JSON.stringify(typed)}`);
    expect((await page_scroll()) === 0, "j or k scrolled the page from the field");
    await close_selected_tab();
  });

  const field_has_focus = () => chrome(`(async () => Services.wm.getMostRecentWindow("navigator:browser").windowUtils.IMEStatus === Components.interfaces.nsIDOMWindowUtils.IME_STATUS_ENABLED)()`);

  await run_case("Escape in the about:preferences search box blurs it and stops the page's own Escape, then J switches one tab", async () => {
    await home("bm_prefs_escape");
    await open_tab("about:preferences");
    await poll_until("the search box to hold the focus", field_has_focus);
    await press_keys("x");
    await press_keys("-k", "Escape");
    await poll_until("the search box to lose the focus", async () => !(await field_has_focus()));
    const typed = await in_selected_page(`(win) => { const box = win.document.getElementById("searchInput"); return box?.value ?? null; }`);
    expect(typed === "x", `the search box holds ${JSON.stringify(typed)}, so the page's Escape ran`);
    await switches_one("J after Escape on about:preferences");
    await close_selected_tab();
  });

  await run_case("Escape in a field in a content process blurs it, and Escape in an ignored tab reaches the page", async () => {
    await home("bm_remote_escape");
    await open_tab(`data:text/html,${encodeURIComponent('<!doctype html><input id="f"><script>window.escapes = 0; document.addEventListener("keydown", (e) => e.key === "Escape" && window.escapes++, true)</script>')}`);
    await focus_page();
    const focus_field = () => in_selected_page(`(win) => { win.document.getElementById("f").focus(); return true; }`);
    await focus_field();
    await poll_until("the field to hold the focus", field_has_focus);
    await press_keys("-k", "Escape");
    await poll_until("the field to lose the focus", async () => !(await field_has_focus()));
    expect((await in_selected_page(`(win) => win.wrappedJSObject.escapes`)) === 0, "the page saw the Escape that blurred its field");
    await switches_one("J after Escape in a content process page");
    await switches_one("K back to the page", ["K"]);
    // Ignore the tab with Shift+Escape: its keys, Escape too, go to the page. The toggle is read only outside a field, so ignore the tab before the field takes the focus.
    await focus_page();
    await press_keys("-M", "shift", "-k", "Escape", "-m", "shift");
    await sleep(100);
    await focus_field();
    await press_keys("-k", "Escape");
    await poll_until("the page to see Escape in an ignored tab", async () => (await in_selected_page(`(win) => win.wrappedJSObject.escapes`)) >= 1);
    expect(await field_has_focus(), "Escape blurred the field in an ignored tab");
    await close_selected_tab();
  });

  await run_case("J in a new tab before its page commits switches exactly one tab", async () => {
    await home("bm_gap");
    const slow = `${new URL(url_of("page", "bm_gap")).origin}/slow_pixel?ms=4000`;
    await open_tab(slow, { wait_load: false });
    await poll_until("the new tab to show its first empty page", async () => (await steps.selected_spec()) === "about:blank");
    await switches_one("J in a tab that has not committed");
    await chrome(`(async () => { const w = Services.wm.getMostRecentWindow("navigator:browser"); const tab = [...w.gBrowser.tabs].find((t) => t.linkedBrowser.currentURI.spec === "about:blank" || t.linkedBrowser.currentURI.spec.includes("slow_pixel")); if (tab) w.gBrowser.removeTab(tab); })()`);
  });

  await run_case("h and l scroll a wide page sideways", async () => {
    await home("bm_wide");
    await open_tab(`data:text/html,${encodeURIComponent('<!doctype html><div style="width:5000px;height:4000px"></div>')}`);
    await focus_page();
    await scrolls("l", "a wide page");
    await scrolls("h", "a wide page", { down: false });
    await close_selected_tab();
  });

  await run_case("on a DesertFox page J switches exactly one tab: DesertFox takes it and the module stays out", async () => {
    await home("bm_df_a");
    await context.open_page("page", "bm_df_b", { new_tab: true });
    // The module claims in the parent's capture phase, so a key it took never reaches the content script. The background times each command it runs, so a tab.next there is DesertFox's.
    // The timings are a ring of the last 300, so a count of it can stand still. The case empties it first, and both switches must land in it.
    const timed_switches = async () => ((await in_background(`browser.storage.session.get("desertfox_timings").then((got) => got.desertfox_timings ?? [])`)) ?? []).filter(([id]) => id === "tab.next").length;
    await in_background(`browser.storage.session.set({ desertfox_timings: [] })`);
    await switches_one("J on a DesertFox page");
    await switches_one("J on a DesertFox page, again");
    await poll_until("the background to time both tab.next runs", async () => (await timed_switches()) === 2);
    await sleep(200);
    expect((await timed_switches()) === 2, `the background timed ${await timed_switches()} tab.next runs, not 2`);
  });
}
