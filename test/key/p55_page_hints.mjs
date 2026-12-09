// Which Firefox pages the module labels, checked against this Firefox (browser_module/desertfox-chrome-hints.js, the page place): f on about:preferences labels its controls in the window's layer and a label picks, the bar says HINT meanwhile, and on about:addons every link in view gets a label at a page zoom of 1.5.
// Also the allowlist's pages run in the parent process, about:cache and about:cache-entry run under a principal of their own, and every about: page of this Firefox is in the reviewed list of test/key/about_pages.ts.
import { module_steps } from "./browser_module_steps.mjs";
import { CONTENT_PAGES, LEFT_OUT, OTHER_ROUTES, PARENT_PAGES } from "./about_pages.ts";

export const areas = ["hints", "keys"];

const W = `Services.wm.getMostRecentWindow("navigator:browser")`;
const SESSION_KEY = "desertfox_chrome_hints";
const TEST_PREF = "desertfox.key_test.page_hints_flag";
const SORT_PREF = "browser.ctrlTab.sortByRecentlyUsed";
// LABELS_SEEN_MS of the module, with a margin.
const LABELS_SEEN_MS = 400;

// Chrome code: the first element of the selected tab's page that matches `selector`, through the shadow roots, as `find(el)`.
const DEEP_FIND = `const deep_find = (root, selector) => { const hit = root.querySelector(selector); if (hit) return hit; for (const el of root.querySelectorAll("*")) { const shadow = el.openOrClosedShadowRoot; const inner = shadow && deep_find(shadow, selector); if (inner) return inner; } return null; };`;
// Chrome code: the label on the element `pick(doc, deep_find)` gives, matched by its top left corner in the window's pixels, or null.
const label_on = (pick) => `(async () => {
  ${DEEP_FIND}
  const w = ${W};
  const b = w.gBrowser.selectedBrowser;
  const el = (${pick})(b.contentDocument, deep_find);
  if (!el) return null;
  // Firefox's own answer for where the element sits in the window, so the module's zoom math is not checked against itself.
  const quad = el.getBoxQuads({ relativeTo: w.document })[0].getBounds();
  const x = Math.max(0, Math.round(quad.left)), y = Math.max(0, Math.round(quad.top));
  let best = null, best_distance = Infinity;
  for (const host of w.document.querySelectorAll(".desertfox-page-hints")) for (const node of host.openOrClosedShadowRoot.querySelectorAll(".desertfox-hint")) {
    const box = node.getBoundingClientRect();
    const distance = Math.abs(box.left - x) + Math.abs(box.top - y);
    if (distance < best_distance) [best, best_distance] = [node.textContent, distance];
  }
  return best_distance <= 3 ? best : null;
})()`;
const label_count = `(async () => [...${W}.document.querySelectorAll(".desertfox-page-hints")].reduce((sum, host) => sum + host.openOrClosedShadowRoot.querySelectorAll(".desertfox-hint").length, 0))()`;
const page_layers = `(async () => ${W}.document.querySelectorAll(".desertfox-page-hints").length)()`;
const held_by = `(async () => Services.desertfox_browser_module.keys_held_by(${W}) ?? null)()`;

// Chrome code: the clipboard's text.
const clipboard_text = `(async () => {
  const transferable = Cc["@mozilla.org/widget/transferable;1"].createInstance(Ci.nsITransferable);
  transferable.init(null);
  transferable.addDataFlavor("text/plain");
  Services.clipboard.getData(transferable, Services.clipboard.kGlobalClipboard, null);
  const data = {};
  try { transferable.getTransferData("text/plain", data); } catch { return ""; }
  return data.value.QueryInterface(Ci.nsISupportsString).data;
})()`;
// Page code: the links in the first screen of the page, in shadow roots too, in document order.
const VISIBLE_LINKS = `(doc, deep_find) => { const all = []; const walk = (root) => { for (const el of root.querySelectorAll("a[href]")) all.push(el); for (const el of root.querySelectorAll("*")) if (el.openOrClosedShadowRoot) walk(el.openOrClosedShadowRoot); }; walk(doc); return all.filter((a) => a.checkVisibility() && a.getBoundingClientRect().width > 4 && a.getBoundingClientRect().top >= 0 && a.getBoundingClientRect().bottom <= doc.defaultView.innerHeight); }`;


const confirm_shown = `(async () => [...${W}.document.querySelectorAll(".desertfox-page-hints")].some((host) => host.openOrClosedShadowRoot.querySelector(".desertfox-confirm")))()`;

export async function run_cases(context) {
  const { run_case, setup, expect, poll_until, press_keys, sleep, take_shot, run_line, on_teardown, in_background } = context;
  const steps = module_steps(context);
  const { chrome, bar_message, session_value, open_tab, focus_page, close_selected_tab, home, in_selected_page } = steps;
  const bar_mode = () => chrome(`(async () => { const bar = ${W}.document.getElementById("desertfox-statusbar"); return bar?.hasAttribute("data-on") ? bar.querySelector(".dfx-left")?.children[0]?.textContent ?? null : null; })()`);
  const tab_case = (name, body) =>
    run_case(name, async () => {
      try {
        await body();
      } finally {
        await press_keys("-k", "Escape");
        await close_selected_tab();
      }
    });
  async function start_hints(key, what) {
    await press_keys(key);
    await poll_until(`${what}: the labels to show`, async () => (await chrome(label_count)) > 0, { timeout_ms: 5000 });
    // The module counts a key toward a label only from 300 ms after the labels show, so a key typed sooner spells nothing.
    await sleep(LABELS_SEEN_MS);
  }
  async function expect_ended(what) {
    await poll_until(`${what}: the layer to go`, async () => (await chrome(page_layers)) === 0, { timeout_ms: 3000 });
    await poll_until(`${what}: the hold to go`, async () => (await chrome(held_by)) === null, { timeout_ms: 3000 });
    await poll_until(`${what}: the extension to drop its session`, async () => (await session_value(SESSION_KEY)) === null, { timeout_ms: 3000 });
  }
  async function open_page(url, ready) {
    await open_tab(url);
    await poll_until(`${url} to load`, () => in_selected_page(ready), { timeout_ms: 10000 });
    await focus_page();
  }
  const scroll_to = (selector) => in_selected_page(`(win) => { ${DEEP_FIND} const el = deep_find(win.document, ${JSON.stringify(selector)}); el?.scrollIntoView({ block: "center" }); return !!el; }`);

  // The chrome-hints part runs page_hints and cmdline_hints: the hello says it while the part is not in `off`.
  const chrome_hints_on = async () => {
    const hello = await session_value("desertfox_browser_module_hello");
    return hello?.v !== undefined && !(hello.off ?? []).includes("chrome-hints");
  };

  await setup("turn the module on, with the bar", async () => {
    await steps.turn_on_module();
    on_teardown(() => run_line(":unset browser_bar"));
    await run_line(":set browser_bar true");
    await poll_until("the state to say the extension answers page hints", async () => (await session_value("desertfox_browser_module_state"))?.page_hints === true, { timeout_ms: 5000 });
    await poll_until("the hello to say the module runs page hints", chrome_hints_on, { timeout_ms: 5000 });
  });

  await run_case("the allowlist's pages run in the parent process", async () => {
    await home("ph_process");
    const where = {};
    for (const url of ["about:preferences", "about:settings", "about:addons", "about:downloads", "about:config", "about:newtab"]) {
      await open_tab(url);
      await sleep(300);
      where[url] = await chrome(`(async () => { const b = ${W}.gBrowser.selectedBrowser; return { remote: b.isRemoteBrowser, type: b.remoteType ?? null, labelled: Services.desertfox_browser_module.page_hints()?.handles(b) ?? false }; })()`);
      await close_selected_tab();
    }
    console.log(`page processes: ${JSON.stringify(where)}`);
    for (const url of ["about:preferences", "about:settings", "about:addons", "about:downloads", "about:config"]) expect(where[url].remote === false && where[url].labelled === true, `${url} is not a labelled parent-process page: ${JSON.stringify(where[url])}`);
    // The start pages run in a content process and the frame script labels them, so the parent route is not the one that does.
    expect(where["about:newtab"].remote === true && where["about:newtab"].labelled === true, `about:newtab is not a labelled content-process page: ${JSON.stringify(where["about:newtab"])}`);
  });

  await run_case("the later pages of the allowlist run in the parent process, including about:memory, about:crashes and about:profiling, which have the system principal", async () => {
    await home("ph_process_more");
    const where = {};
    for (const url of ["about:firefoxview", "about:policies", "about:unloads", "about:telemetry", "about:support", "about:profiles", "about:processes", "about:debugging", "about:memory", "about:crashes", "about:profiling", "about:networking", "about:webrtc", "about:logging", "about:serviceworkers", "about:about"]) {
      await open_tab(url);
      await sleep(300);
      where[url] = await chrome(`(async () => { const b = ${W}.gBrowser.selectedBrowser; return { remote: b.isRemoteBrowser, system: b.contentPrincipal.isSystemPrincipal, labelled: Services.desertfox_browser_module.page_hints()?.handles(b) ?? false }; })()`);
      await close_selected_tab();
    }
    console.log(`more page processes: ${JSON.stringify(where)}`);
    for (const url of ["about:firefoxview", "about:policies", "about:unloads", "about:telemetry", "about:support", "about:profiles", "about:processes", "about:debugging", "about:memory", "about:crashes", "about:profiling", "about:networking", "about:webrtc", "about:logging", "about:serviceworkers", "about:about"]) expect(where[url].remote === false && where[url].system === true && where[url].labelled === true, `${url} is not a labelled parent-process page with the system principal: ${JSON.stringify(where[url])}`);
  });

  // One way: a name of this Firefox that the reviewed list lacks fails, a name of the list that this Firefox lacks does not (a later Firefox drops pages). Names only, no page opens, so no crash page runs.
  await run_case("every about: page of this Firefox is in the reviewed list", async () => {
    const names = await chrome(`(async () => { const found = []; for (const id in Cc) { const match = /^@mozilla.org\\/network\\/protocol\\/about;1\\?what=(.*)$/.exec(id); if (match) found.push(match[1].toLowerCase()); } return found.sort(); })()`);
    expect(names.length > 40, `the walk found only ${names.length} about: pages`);
    const reviewed = new Set([...PARENT_PAGES, ...CONTENT_PAGES, ...OTHER_ROUTES, ...Object.keys(LEFT_OUT)]);
    const unreviewed = names.filter((name) => !reviewed.has(name));
    expect(unreviewed.length === 0, `about:${unreviewed.join(", about:")} not reviewed: read the page's source in this Firefox, then add the name to test/key/about_pages.ts (a labelled group with its row, or LEFT_OUT with the reason)`);
  });

  await run_case("about:cache and about:cache-entry get labels under their own about: principal, and the other pages of that kind get none", async () => {
    await home("ph_cache_process");
    const where = {};
    for (const url of ["about:cache", "about:cache?storage=memory", "about:cache-entry?storage=memory&context=&eid=&uri=https://key.test/", "about:license", "about:buildconfig", "about:checkerboard", "view-source:about:cache"]) {
      await open_tab(url);
      await sleep(300);
      where[url] = await chrome(`(async () => { const b = ${W}.gBrowser.selectedBrowser; return { remote: b.isRemoteBrowser, own: b.contentPrincipal.isContentPrincipal && b.contentPrincipal.spec === b.contentDocument?.documentURI, labelled: Services.desertfox_browser_module.page_hints()?.handles(b) ?? false }; })()`);
      await close_selected_tab();
    }
    console.log(`cache page principals: ${JSON.stringify(where)}`);
    for (const [url, { remote, own, labelled }] of Object.entries(where)) expect(remote === false && own === true && labelled === url.startsWith("about:cache"), `${url}: ${JSON.stringify(where[url])}`);
  });

  await tab_case("on about:preferences f labels the page in the window's layer, the bar says HINT, a label picks a section and then a checkbox in it", async () => {
    await home("ph_prefs");
    on_teardown(() => chrome(`Services.prefs.clearUserPref("${SORT_PREF}")`));
    const before = await chrome(`(async () => Services.prefs.getBoolPref("${SORT_PREF}"))()`);
    await open_page("about:preferences", `(win) => win.document.readyState === "complete"`);
    await start_hints("f", "about:preferences");
    await poll_until("HINT in the bar", async () => (await bar_mode()) === "HINT", { timeout_ms: 3000 });
    expect((await in_selected_page(`(win) => win.document.querySelectorAll(".desertfox-page-hints, .desertfox-chrome-hints").length`)) === 0, "a label went into the page's own DOM");
    await take_shot("/tmp/desertfox-page-hints-preferences.png");
    const section = await chrome(label_on(`(doc, deep_find) => { const host = doc.getElementById("category-tabs-browsing"); return host ? deep_find(host.openOrClosedShadowRoot ?? host, "button, a") ?? host : null; }`));
    expect(section !== null, "the Tabs and browsing section got no label");
    await press_keys(...section.split(""));
    await expect_ended("a pick of a section");
    const checkbox_shown = `(win) => { ${DEEP_FIND} return deep_find(win.document, "#ctrlTabRecentlyUsedOrder")?.checkVisibility() ?? false; }`;
    await poll_until("the Tabs and browsing section to show", () => in_selected_page(checkbox_shown), { timeout_ms: 5000 });
    expect(await scroll_to("#ctrlTabRecentlyUsedOrder"), "no Ctrl+Tab checkbox on the page");
    await sleep(300);
    await focus_page();
    await start_hints("f", "the Tabs and browsing section");
    const label = await chrome(label_on(`(doc, deep_find) => deep_find(doc, "#ctrlTabRecentlyUsedOrder")`));
    expect(label !== null, "the Ctrl+Tab checkbox got no label");
    await press_keys(...label.split(""));
    await poll_until("the pick to toggle the pref", async () => (await chrome(`(async () => Services.prefs.getBoolPref("${SORT_PREF}"))()`)) !== before, { timeout_ms: 3000 });
    await expect_ended("a pick on about:preferences");
  });


  // Page zoom moves every box in the page, so the labels must follow it.
  const zoom = 1.5;
  await tab_case(`on about:addons every link in view gets a label at zoom ${zoom}, the sidebar's too, and F and the copy take a web link`, async () => {
    await home("ph_addons_links");
    await open_page("about:addons", `(win) => win.document.readyState === "complete" && !!win.gViewController`);
    await in_selected_page(`(win) => (win.gViewController.loadView("addons://discover/"), true)`);
    await sleep(2500);
    await chrome(`(async () => { ${W}.gBrowser.selectedBrowser.fullZoom = ${zoom}; })()`);
    await sleep(500);
    await focus_page();
    const link_count = await in_selected_page(`(win) => { ${DEEP_FIND} return (${VISIBLE_LINKS})(win.document, deep_find).length; }`);
    expect(link_count >= 4, `about:addons shows only ${link_count} links in view`);
    await start_hints("f", `f on about:addons at zoom ${zoom}`);
    const missing = [];
    for (let index = 0; index < link_count; index++) {
      const label = await chrome(label_on(`(doc, deep_find) => (${VISIBLE_LINKS})(doc, deep_find)[${index}]`));
      if (label === null) missing.push(await in_selected_page(`(win) => { ${DEEP_FIND} return (${VISIBLE_LINKS})(win.document, deep_find)[${index}].href; }`));
    }
    expect(missing.length === 0, `links with no label at zoom ${zoom}: ${missing.join(" ")}`);
    await press_keys("-k", "Escape");
    await expect_ended("Escape in the session");
    const web_link = `(doc, deep_find) => (${VISIBLE_LINKS})(doc, deep_find).find((a) => /^https?:/.test(a.href))`;
    const href = await in_selected_page(`(win) => { ${DEEP_FIND} return (${web_link})(win.document, deep_find)?.href ?? null; }`);
    expect(href !== null, "about:addons shows no web link in view");
    await chrome(`(async () => { Services.desertfox_key_test_tabs_before = new Set(${W}.gBrowser.tabs); })()`);
    const tabs_before = await chrome(`(async () => ${W}.gBrowser.tabs.length)()`);
    await start_hints("F", `F on about:addons at zoom ${zoom}`);
    const tab_label = await chrome(label_on(web_link));
    expect(tab_label !== null, "the web link got no F label");
    await press_keys(...tab_label.split(""));
    await poll_until("a new tab", async () => (await chrome(`(async () => ${W}.gBrowser.tabs.length)()`)) === tabs_before + 1, { timeout_ms: 3000 });
    const new_tab = `${W}.gBrowser.tabs.find((tab) => !Services.desertfox_key_test_tabs_before.has(tab))`;
    // The link is a redirect, so its own address shows for 100 to 300 ms at most. Release shows it as the typed value, Beta renamed that to urlbarOverrideValue. The origin holds through the redirect, so it is the fallback.
    const origin_prefix = JSON.stringify(new URL(href).origin + "/");
    await poll_until("the new tab to take the address", async () => (await chrome(`(async () => { const b = (${new_tab})?.linkedBrowser; const typed = b?.urlbarOverrideValue ?? b?.userTypedValue; return b?.currentURI?.spec === ${JSON.stringify(href)} || typed === ${JSON.stringify(href)} || b?.currentURI?.spec?.startsWith(${origin_prefix}) === true; })()`)) === true, { timeout_ms: 5000 });
    await chrome(`(async () => { ${W}.gBrowser.removeTab(${new_tab}); delete Services.desertfox_key_test_tabs_before; })()`);
    await expect_ended("F on about:addons");
    await focus_page();
    await press_keys(";", "y", "l");
    await poll_until(`;yl on about:addons at zoom ${zoom}: the labels to show`, async () => (await chrome(label_count)) > 0, { timeout_ms: 5000 });
    await sleep(LABELS_SEEN_MS);
    const copy_label = await chrome(label_on(web_link));
    expect(copy_label !== null, "the web link got no copy label");
    await press_keys(...copy_label.split(""));
    await poll_until("the copy", async () => (await chrome(clipboard_text)) === href, { timeout_ms: 5000 });
    await poll_until("the unnamed register", async () => (await in_background(`browser.storage.session.get("desertfox_unnamed_register").then((all) => JSON.stringify(Object.values(all)).includes(${JSON.stringify(href)}))`)) === true, { timeout_ms: 5000 });
    // The toast is the last step of the copy. At zoom 1.5 the clipboard and the register already hold this address from zoom 1, so only the toast, in this new tab, tells that the copy is done. A tab closed sooner turns the toast into a desktop notice, whose window keeps the next case's keys.
    await poll_until("the Copied toast", async () => ((await bar_message()) ?? "").includes("Copied 1 link"), { timeout_ms: 5000 });
    await expect_ended(";yl on about:addons");
  });

  await tab_case("on about:firefoxview a row's options button fires the row's secondary action, and its dismiss button waits for Enter and then closes the open tab", async () => {
    await home("ph_fxview");
    const target_url = "data:text/html,<title>df_fxview_target</title>df_fxview_target";
    await chrome(`(async () => { ${W}.gBrowser.addTrustedTab(${JSON.stringify(target_url)}); })()`);
    await open_page("about:firefoxview#opentabs", `(win) => win.document.readyState === "complete"`);
    // The row of the data: tab: its link sits in the row's own shadow root, so the row's other buttons are that root's.
    const row_of = (part) => `(doc, deep_find) => { const walk = (root) => { for (const a of root.querySelectorAll("a[href]")) if (a.href.includes("df_fxview_target")) return a; for (const el of root.querySelectorAll("*")) { const inner = el.openOrClosedShadowRoot && walk(el.openOrClosedShadowRoot); if (inner) return inner; } return null; }; const anchor = walk(doc); const found = anchor?.getRootNode(); return found ? (${part}) : null; }`;
    const dismiss = row_of(`found.querySelector(".dismiss-button")`);
    const options = row_of(`found.querySelector(".options-button")`);
    const main = row_of(`found.querySelector("a[href]")`);
    await poll_until("the open tab's row with its buttons", () => in_selected_page(`(win) => { ${DEEP_FIND} return !!(${dismiss})(win.document, deep_find)?.checkVisibility(); }`), { timeout_ms: 10000 });
    await focus_page();
    const tabs_before = await chrome(`(async () => ${W}.gBrowser.tabs.length)()`);
    await in_selected_page(`(win) => (win.addEventListener("fxview-tab-list-secondary-action", () => { win.desertfox_secondary_seen = true; }, true), true)`);
    await start_hints("f", "about:firefoxview");
    expect((await chrome(label_on(dismiss))) !== null && (await chrome(label_on(options))) !== null && (await chrome(label_on(main))) !== null, "a row's link or buttons got no label");
    const options_label = await chrome(label_on(options));
    await press_keys(...options_label.split(""));
    await expect_ended("a pick of the options button");
    // The row's handler runs only for a click with `detail` 0 (a key) or a real click: a pick's element.click() is the first kind.
    await poll_until("the options button's click to reach the row's secondary action", () => in_selected_page(`(win) => win.desertfox_secondary_seen === true`), { timeout_ms: 3000 });
    await press_keys("-k", "Escape");
    await sleep(300);
    await focus_page();
    await start_hints("f", "about:firefoxview");
    const dismiss_label = await chrome(label_on(dismiss));
    expect(dismiss_label !== null, "the dismiss button got no label");
    await press_keys(...dismiss_label.split(""));
    await poll_until("the Enter mark", () => chrome(confirm_shown), { timeout_ms: 3000 });
    await take_shot("/tmp/desertfox-page-hints-firefoxview-confirm.png");
    expect((await chrome(`(async () => ${W}.gBrowser.tabs.length)()`)) === tabs_before, "the pick closed the tab before Enter");
    await sleep(700);
    await press_keys("-k", "Return");
    await poll_until("Enter to close the open tab (the dismiss button acts on a hint pick, as on a click)", async () => (await chrome(`(async () => ${W}.gBrowser.tabs.length)()`)) === tabs_before - 1, { timeout_ms: 5000 });
    await expect_ended("the dismiss pick");
  });

  await tab_case("on about:config a pref toggle waits for Enter, and the risk warning's button never gets a label", async () => {
    await home("ph_config");
    const warning_before = await chrome(`(async () => Services.prefs.getBoolPref("browser.aboutConfig.showWarning"))()`);
    on_teardown(() => chrome(`(async () => { Services.prefs.clearUserPref("${TEST_PREF}"); Services.prefs.setBoolPref("browser.aboutConfig.showWarning", ${warning_before}); })()`));
    await chrome(`(async () => { Services.prefs.setBoolPref("browser.aboutConfig.showWarning", true); Services.prefs.setBoolPref("${TEST_PREF}", false); })()`);
    await open_page("about:config", `(win) => !!win.document.getElementById("warningButton")?.checkVisibility()`);
    await start_hints("f", "the about:config warning");
    expect((await chrome(label_on(`(doc) => doc.getElementById("warningButton")`))) === null, "the risk warning's button got a label");
    await press_keys("-k", "Escape");
    await expect_ended("Escape on the warning");
    await in_selected_page(`(win) => (win.document.getElementById("warningButton").click(), true)`);
    await poll_until("the search box", () => in_selected_page(`(win) => !!win.document.getElementById("about-config-search")`), { timeout_ms: 5000 });
    await in_selected_page(`(win) => { const search = win.document.getElementById("about-config-search"); search.value = "${TEST_PREF}"; search.dispatchEvent(new win.Event("input", { bubbles: true })); return true; }`);
    const toggle = `(doc) => [...doc.querySelectorAll("#prefs tr")].find((row) => row.textContent.includes("${TEST_PREF}"))?.querySelector(".button-toggle") ?? null`;
    await poll_until("the test pref's row", () => in_selected_page(`(win) => !!(${toggle})(win.document)`), { timeout_ms: 5000 });
    await focus_page();
    await start_hints("f", "about:config");
    const label = await chrome(label_on(toggle));
    expect(label !== null, "the pref's toggle got no label");
    await press_keys(...label.split(""));
    await poll_until("the Enter mark", () => chrome(confirm_shown), { timeout_ms: 3000 });
    expect((await chrome(`(async () => Services.prefs.getBoolPref("${TEST_PREF}"))()`)) === false, "the pick toggled the pref before Enter");
    await sleep(700);
    await press_keys("-k", "Return");
    await poll_until("Enter to toggle the pref", () => chrome(`(async () => Services.prefs.getBoolPref("${TEST_PREF}"))()`), { timeout_ms: 3000 });
  });

}
