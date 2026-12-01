// DesertFox's own page code in the sidebar panel of another add-on, which the browser module runs there (browser_module/desertfox-locked-pages.js) while the setting browser_module_addons is on.
// The page keys in the panel, the tab commands on the selected tab, what stays in storage, the focus, and the end of the page code: the panel hidden, its add-on switched, disabled or reloaded, the setting off and the window's privacy.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { evaluate_in_background, evaluate_in_browsing_context, install_temporary_addon } from "./rdp.mjs";
import { module_steps, NO_EFFECT_MS } from "./browser_module_steps.mjs";

export const areas = ["hints", "caret", "find", "bundles", "ui", "module", "cmdline", "tabs"];

const W = `Services.wm.getMostRecentWindow("navigator:browser")`;
const P = `${W}.SidebarController.browser.contentDocument?.getElementById("webext-panels-browser")`;
const FIXTURE_ID = "key-test-addon-pages@desertfox.test";
const SECOND_ID = "key-test-second-panel@desertfox.test";
const EXTENSION_ID = "desertfox@uhs-robert";
const CONFIG_SNAPSHOT_KEY = "desertfox_browser_module_snapshot_config";
const SURFACES_KEY = "desertfox_browser_module_surfaces";
// LAYERS.hints in src/shared/layers.ts, which the test cannot import.
const HINTS_LAYER = 2147483647 - 4;
const ENTRY = "https://example.org/panel-entry";
const CLIPBOARD_BEFORE = "before the command";
const REFUSED_IN_PANEL = "does not work in another add-on's panel or popup";

const clipboard_text = `(async () => {
  const transferable = Cc["@mozilla.org/widget/transferable;1"].createInstance(Ci.nsITransferable);
  transferable.init(null);
  transferable.addDataFlavor("text/plain");
  Services.clipboard.getData(transferable, Services.clipboard.kGlobalClipboard, null);
  const data = {};
  try { transferable.getTransferData("text/plain", data); } catch { return ""; }
  return data.value.QueryInterface(Ci.nsISupportsString).data;
})()`;
const set_clipboard = (text) => `(async () => Cc["@mozilla.org/widget/clipboardhelper;1"].getService(Ci.nsIClipboardHelper).copyString(${JSON.stringify(text)}))()`;
const HINT_LABELS = `(win) => {
  const host = [...win.document.documentElement.children].find((child) => child.getAttribute("data-desertfox-layer") === "${HINTS_LAYER}");
  const root = host?.openOrClosedShadowRoot;
  return root ? [...root.querySelectorAll(".desertfox-hint")].map((label) => { const box = label.getBoundingClientRect(); return { text: label.textContent, x: box.left, y: box.top }; }) : [];
}`;
// DesertFox's keydown listeners on the page, counted as the module's report counts them: by the add-on id in their sandbox.
const PAGE_CODE_LISTENERS = `(win) => {
  const service = Components.classes["@mozilla.org/eventlistenerservice;1"].getService(Components.interfaces.nsIEventListenerService);
  let count = 0;
  for (const target of [win, win.document, win.document.documentElement]) {
    for (const info of service.getListenerInfoFor(target)) {
      if (info.type !== "keydown") continue;
      try { if (Components.utils.getSandboxMetadata(Components.utils.getGlobalForObject(info.listenerObject))?.addonId === "desertfox@uhs-robert") count++; } catch {}
    }
  }
  return count;
}`;
const MODE_LABEL = `(win) => [...win.document.documentElement.children].map((child) => child.getAttribute("data-desertfox-mode")).find(Boolean) ?? ""`;
const SHOWN_TEXT = `(win) => [...win.document.documentElement.children].map((child) => child.openOrClosedShadowRoot?.textContent ?? "").join(" ")`;
const LINE_STATE = `(win) => {
  const line = win.document.getElementById("line");
  if (!line) return { open: false };
  const list = win.document.getElementById("list");
  return { open: true, ready: !list.hidden || line.value !== "", value: line.value, focused: win.document.hasFocus(), rows: [...win.document.querySelectorAll(".desertfox-cmdline-item")].map((item) => item.textContent) };
}`;

export async function run_cases(context) {
  const { run_case, setup, expect, poll_until, press_keys, sleep, run_line, on_teardown, rdp, config_copy, load_config_dir } = context;
  const steps = module_steps(context);
  const { chrome, focus_page, in_selected_page, home, session_value, close_private_windows } = steps;

  // ---- The panel, read from chrome and from its own process.
  const where_is = (code) => chrome(`(async () => { const context = (${code})(); return context ? { context_id: context.id, pid: context.currentWindowGlobal?.domProcess?.osPid ?? null } : null; })()`);
  const in_panel = async (code) => {
    const where = await where_is(`() => ${P}?.browsingContext`);
    return where?.pid ? evaluate_in_browsing_context(rdp, where, code) : null;
  };
  const line_state = async () => {
    const where = await where_is(`() => { const found = []; const walk = (context) => { if (context.currentWindowGlobal?.documentURI?.spec.endsWith("/cmdline.html")) found.push(context); for (const child of context.children) walk(child); }; const panel = ${P}; if (panel?.browsingContext) walk(panel.browsingContext); return found[0]; }`);
    return (where?.pid && (await evaluate_in_browsing_context(rdp, where, LINE_STATE))) || { open: false };
  };
  const wait_line = async (check, what, timeout_ms = 5000) => {
    let state;
    try {
      await poll_until(what, async () => check((state = await line_state())), { timeout_ms });
    } catch (error) {
      throw new Error(`${error.message} (the panel's line: ${JSON.stringify(state)})`);
    }
    return state;
  };
  const listeners = () => in_panel(PAGE_CODE_LISTENERS);
  const hint_labels = async () => (await in_panel(HINT_LABELS)) ?? [];
  const panel_mode = () => in_panel(MODE_LABEL);
  const mode_is = (mode) => poll_until(`${mode} mode in the panel`, async () => new RegExp(mode, "i").test(String(await panel_mode())), { timeout_ms: 5000 });
  const panel_scroll = () => in_panel(`(win) => win.scrollY`);
  const tab_scroll = () => in_selected_page(`(win) => win.scrollY`);
  const panel_toast = (text) => poll_until(`the panel to say "${text}"`, async () => ((await in_panel(SHOWN_TEXT)) ?? "").includes(text), { timeout_ms: 5000 });
  const panel_focused = () => chrome(`(async () => Services.focus.focusedElement === ${P})()`);
  const page_keys = () => in_panel(`(win) => win.document.documentElement.dataset.keys ?? ""`);
  const page_code_runs = () => poll_until("the page code to run in the panel", async () => ((await listeners()) ?? 0) > 0, { timeout_ms: 8000 });
  const page_code_gone = (what) => poll_until(`the page code to go with ${what}`, async () => (await listeners()) === 0, { timeout_ms: 8000 });
  const surfaces = async () => Object.values((await session_value(SURFACES_KEY)) ?? {});
  const live_surfaces = async () => (await surfaces()).filter((row) => row.document_id !== undefined).length;

  const in_fixture = (code) => evaluate_in_background(rdp, FIXTURE_ID, code);
  const set_panel_page = (file) => in_fixture(`(async () => { await browser.sidebarAction.setPanel({ panel: browser.runtime.getURL(${JSON.stringify(file)}) }); return true; })()`);
  const open_sidebar_of = (id) =>
    chrome(`(async () => {
      const w = ${W};
      const id = [...w.SidebarController.sidebars.keys()].find((key) => key.includes(${JSON.stringify(id.split("@")[0])}));
      if (!id) throw new Error("no sidebar of the fixture: " + [...w.SidebarController.sidebars.keys()]);
      await w.SidebarController.show(id);
    })()`);
  const hide_sidebar = () => chrome(`(async () => { const w = ${W}; if (w.SidebarController.isOpen) w.SidebarController.hide(); })()`);
  async function show_panel(id = FIXTURE_ID) {
    await chrome(`(async () => ${W}.focus())()`);
    await open_sidebar_of(id);
    await poll_until("the panel to load", async () => (await in_panel(`(win) => win.document.readyState + " " + win.location.protocol`)) === "complete moz-extension:", { timeout_ms: 8000 });
    await page_code_runs();
  }
  // As a click into the panel's page leaves it.
  async function focus_panel() {
    await chrome(`(async () => { const w = ${W}; w.focus(); w.SidebarController.browser.focus(); ${P}.focus(); })()`);
    await in_panel(`(win) => { win.document.activeElement?.blur?.(); win.focus(); return true; }`);
    await poll_until("the panel to hold the focus", panel_focused, { timeout_ms: 3000 }).catch(async (error) => {
      const state = await chrome(`(async () => JSON.stringify({ window: Services.focus.activeWindow?.document.title ?? null, focused: Services.focus.focusedElement?.id || (Services.focus.focusedElement?.localName ?? null), windows: [...Services.wm.getEnumerator(null)].map((w) => w.document.documentElement.getAttribute("windowtype") + " " + w.document.title + " " + (w.document.getElementById("alertTextLabel")?.textContent ?? "")), open: ${W}.SidebarController.isOpen }))()`);
      throw new Error(`${error.message}: ${state}, the line ${JSON.stringify(await line_state())}`);
    });
    await sleep(100);
  }
  const to_normal = async () => {
    for (let press = 0; press < 3; press++) await press_keys("-k", "Escape");
    await focus_panel();
    await mode_is("normal");
  };
  const close_others = () => chrome(`(async () => { const w = ${W}; w.gBrowser.selectedTab = w.gBrowser.tabs[0]; for (const tab of [...w.gBrowser.tabs].slice(1)) w.gBrowser.removeTab(tab); })()`);
  // Each case starts from one web tab with no panel, and leaves none for the next.
  const panel_case = (name, body) =>
    run_case(name, async () => {
      try {
        await body();
      } finally {
        await hide_sidebar();
        await chrome(`(async () => { const w = ${W}; w.gBrowser.selectedBrowser.focus(); })()`);
        await close_others();
      }
    });
  const start = async (id) => {
    await home(id);
    await show_panel();
    await focus_panel();
  };
  const add_web_tab = async (title) => {
    const base = await steps.selected_spec();
    await chrome(`(async () => { const w = ${W}; w.gBrowser.addTrustedTab(${JSON.stringify(base)}.replace(/id=[^&]*/, "id=${title}")); })()`);
    await poll_until("the second tab to load", () => chrome(`(async () => { const tab = ${W}.gBrowser.tabs.at(-1); return tab.linkedBrowser.currentURI.spec.includes("id=${title}") && !tab.linkedBrowser.webProgress.isLoadingDocument; })()`), { timeout_ms: 8000 });
  };
  const selected_index = () => chrome(`(async () => { const g = ${W}.gBrowser; return [...g.tabs].indexOf(g.selectedTab); })()`);
  async function pick_hint_at(selector, keys) {
    await press_keys(...keys);
    await poll_until("hint labels in the panel", async () => (await hint_labels()).length > 0, { timeout_ms: 5000 });
    const labels = await hint_labels();
    const target = await in_panel(`(win) => { const box = win.document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: box.left, y: box.top }; }`);
    const nearest = labels.reduce((best, label) => (Math.hypot(label.x - target.x, label.y - target.y) < Math.hypot(best.x - target.x, best.y - target.y) ? label : best));
    await press_keys(nearest.text);
  }
  const type_in_panel_line = async (text) => {
    const before = await wait_line((state) => state.open && state.focused, "the panel's line to take keys");
    await press_keys(text);
    return wait_line((state) => state.value === before.value + text, `the panel's line to hold "${before.value + text}"`);
  };
  const open_panel_line = async (key) => {
    await press_keys(key);
    return wait_line((state) => state.open && state.focused, `${key} to open the line in the panel`);
  };
  const line_closed = (what) => wait_line((state) => !state.open, `${what} to close the panel's line`);
  const stored_text = () => context.in_background(`(async () => JSON.stringify(Object.entries(await browser.storage.local.get(null)).filter(([key]) => key.startsWith("desertfox_register_") || key === "desertfox_cmdline_history")))()`);
  const addons_setting = async (on) => {
    await run_line(`:set browser_module_addons ${on}`);
    await poll_until(`the config snapshot with the setting ${on}`, async () => (await session_value(CONFIG_SNAPSHOT_KEY))?.value?.settings?.browser_module_addons === on, { timeout_ms: 8000 });
  };

  await setup("turn the module on and install the two fixture add-ons", async () => {
    const dir = config_copy();
    const settings = join(dir, "settings.toml");
    writeFileSync(settings, `toast_ms = 1500\ntoast_error_ms = 1500\n${readFileSync(settings, "utf8")}`);
    writeFileSync(join(dir, "keymap.d/95-addon-panel.toml"), ["[normal]", '",c" = ["bookmark.add", "bookmark.rename @selection"]', '",s" = "set toast_ms 1600"', ""].join("\n"));
    await load_config_dir(dir);
    await steps.turn_on_module();
    for (const [dir_name, id] of [["addon_pages", FIXTURE_ID], ["addon_pages_b", SECOND_ID]]) {
      await install_temporary_addon(rdp, join(import.meta.dirname, "fixtures", dir_name));
      on_teardown(() => chrome(`(async () => { const { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs"); await (await AddonManager.getAddonByID("${id}"))?.uninstall(); })()`));
    }
    on_teardown(hide_sidebar);
    await hide_sidebar();
    await set_panel_page("panel.html");
  });

  await panel_case("the keys of a web page work in the panel: scroll, hints, caret, gi and yl, and the panel's page sees none of them", async () => {
    await start("ap_keys");
    const before = await tab_scroll();
    await press_keys("j");
    await poll_until("j to scroll the panel", async () => (await panel_scroll()) > 0, { timeout_ms: 3000 });
    expect((await tab_scroll()) === before, "j scrolled the tab");
    await press_keys("g", "g");
    await poll_until("gg to scroll back", async () => (await panel_scroll()) === 0, { timeout_ms: 3000 });
    await pick_hint_at("#copy", ["f"]);
    await poll_until("the panel's Copy button to run", async () => (await in_panel(`(win) => win.document.documentElement.dataset.copied`)) === "yes", { timeout_ms: 3000 });
    await to_normal();
    await chrome(set_clipboard(CLIPBOARD_BEFORE));
    await press_keys("y", "l");
    await poll_until("yl to copy the panel's link", async () => (await chrome(clipboard_text)).includes(ENTRY), { timeout_ms: 5000 });
    await press_keys("v");
    await mode_is("caret");
    await press_keys("v");
    await mode_is("visual");
    await to_normal();
    expect((await page_keys()).replaceAll("Escape", "") === "", `the panel's page saw ${await page_keys()}`);
    await press_keys("g", "i");
    await mode_is("insert");
    await press_keys("-k", "End", "Z");
    await poll_until("the field to take a letter", () => in_panel(`(win) => win.document.querySelector("#field").value.endsWith("Z")`), { timeout_ms: 3000 });
    await to_normal();
  });

  await panel_case("i gives the panel its letters and leaves the tab's mode alone, and what records or acts on the wrong page refuses in the panel", async () => {
    await start("ap_insert");
    const tab_modes = () => context.in_background(`(async () => JSON.stringify(Object.entries(await browser.storage.session.get(null)).filter(([key]) => /tab_mode|tab_insert/.test(key)).map(([, value]) => value)))()`);
    const before = await tab_modes();
    await press_keys("i");
    await mode_is("insert");
    await press_keys("j");
    await poll_until("the panel's page to see j", async () => (await page_keys()).endsWith("j"), { timeout_ms: 3000 });
    expect((await tab_modes()) === before, `the tab's mode changed: ${before} to ${await tab_modes()}`);
    expect((await panel_scroll()) === 0, "j scrolled in insert mode");
    await to_normal();
    for (const keys of [["q", "a"], ["."], ["m", "a"], ["p", "C"], [",", '"'], ["g", "v"]]) {
      await press_keys(...keys);
      await panel_toast(REFUSED_IN_PANEL);
      await poll_until("the refusal to go", async () => !((await in_panel(SHOWN_TEXT)) ?? "").includes(REFUSED_IN_PANEL), { timeout_ms: 5000 });
    }
    expect((await session_value("desertfox_macro_recording")) === null, "a macro records");
  });

  await panel_case("J and K from the panel switch the selected tab and keep the focus in the panel, also when a second J comes before the focus is back", async () => {
    await home("ap_tabs");
    await add_web_tab("ap_tabs_b");
    await add_web_tab("ap_tabs_c");
    await show_panel();
    await focus_panel();
    for (const [key, index] of [["J", 1], ["J", 2], ["K", 1]]) {
      await press_keys(key);
      await poll_until(`${key} to select tab ${index}`, async () => (await selected_index()) === index, { timeout_ms: 3000 });
      await poll_until(`the panel to take the focus back after ${key}`, panel_focused, { timeout_ms: 5000 });
    }
    await press_keys("j");
    await poll_until("j to scroll the panel after the switches", async () => (await panel_scroll()) > 0, { timeout_ms: 3000 });
    expect((await tab_scroll()) === 0, "j scrolled the tab");
    await press_keys("K");
    await poll_until("K to select the first tab", async () => (await selected_index()) === 0, { timeout_ms: 3000 });
    await poll_until("the panel to take the focus back", panel_focused, { timeout_ms: 5000 });
    // The second one comes as soon as the tab is selected, when the focus can be in the page still.
    for (const index of [1, 2]) {
      await press_keys("J");
      await poll_until(`J of the pair to select tab ${index}`, async () => (await selected_index()) === index, { timeout_ms: 3000, step_ms: 10 });
    }
    await poll_until("the panel to take the focus back after the pair", panel_focused, { timeout_ms: 5000 });
  });

  await panel_case("J from the panel onto Firefox's own pages keeps the focus in the panel", async () => {
    await home("ap_own");
    const pages = ["about:addons", "about:config", "about:preferences"];
    for (const page of pages) {
      await chrome(`(async () => { ${W}.gBrowser.addTrustedTab("${page}"); })()`);
      await poll_until(`${page} to load`, () => chrome(`(async () => { const browser = ${W}.gBrowser.tabs.at(-1).linkedBrowser; return browser.currentURI.spec.startsWith("${page}") && !browser.webProgress.isLoadingDocument; })()`), { timeout_ms: 8000 });
    }
    await show_panel();
    await focus_panel();
    for (const [index, page] of pages.entries()) {
      await press_keys("J");
      await poll_until(`J to select ${page}`, async () => (await selected_index()) === index + 1, { timeout_ms: 3000 });
      await poll_until(`the panel to take the focus back from ${page}`, panel_focused, { timeout_ms: 5000 });
      await sleep(NO_EFFECT_MS);
      expect(await panel_focused(), `the focus left the panel for ${page}`);
      const before = await panel_scroll();
      await press_keys("j");
      await poll_until(`j to scroll the panel over ${page}`, async () => (await panel_scroll()) > before, { timeout_ms: 3000 });
    }
  });

  await panel_case("ep and gp from the panel move the focus to the other pane of the split view", async () => {
    await home("ap_split");
    await add_web_tab("ap_split_b");
    await chrome(`(async () => { const g = ${W}.gBrowser; g.addTabSplitView([g.tabs[0], g.tabs[1]]); g.selectedTab = g.tabs[0]; })()`);
    await show_panel();
    for (const [keys, index] of [[["e", "p"], 1], [["g", "p"], 0]]) {
      await focus_panel();
      await press_keys(...keys);
      await poll_until(`${keys.join("")} to select the other pane`, async () => (await selected_index()) === index, { timeout_ms: 3000 });
      await poll_until("the page of the other pane to hold the focus", () => chrome(`(async () => Services.focus.focusedElement === ${W}.gBrowser.selectedBrowser)()`), { timeout_ms: 5000 });
      await sleep(NO_EFFECT_MS);
      expect(!(await panel_focused()), `the panel took the focus back from ${keys.join("")}`);
    }
  });

  await panel_case("a tab switch that the user makes while the panel is open leaves the focus where Firefox puts it, and keys in the page stay the page's", async () => {
    await home("ap_user");
    await add_web_tab("ap_user_b");
    await show_panel();
    await focus_panel();
    await press_keys("j");
    await poll_until("j to scroll the panel", async () => (await panel_scroll()) > 0, { timeout_ms: 3000 });
    const scrolled = await panel_scroll();
    await press_keys("-M", "ctrl", "-k", "Tab", "-m", "ctrl");
    await poll_until("Ctrl+Tab to switch the tab", async () => (await selected_index()) === 1, { timeout_ms: 3000 });
    await poll_until("the page to hold the focus", () => chrome(`(async () => Services.focus.focusedElement === ${W}.gBrowser.selectedBrowser)()`), { timeout_ms: 5000 });
    await sleep(NO_EFFECT_MS);
    expect(!(await panel_focused()), "the panel took the focus back from the user's own switch");
    await focus_page();
    await press_keys("j");
    await poll_until("j to scroll the page", async () => (await tab_scroll()) > 0, { timeout_ms: 3000 });
    expect((await panel_scroll()) === scrolled, "j in the page scrolled the panel");
  });

  await panel_case("yy in the panel copies the tab's address, and @selection reads the panel's selection", async () => {
    await start("ap_yank");
    await chrome(set_clipboard(CLIPBOARD_BEFORE));
    await press_keys("y", "y");
    await poll_until("yy to copy the tab's address", async () => (await chrome(clipboard_text)).includes("id=ap_yank"), { timeout_ms: 5000 });
    await panel_toast("Copied");
    expect(!((await in_panel(SHOWN_TEXT)) ?? "").includes("ap_yank"), "the panel's page holds the tab's address");
    await in_panel(`(win) => { win.getSelection().selectAllChildren(win.document.querySelector("h1")); return true; }`);
    await press_keys(",", "c");
    const titles = () => context.in_background(`(async () => (await browser.bookmarks.search({ query: "First panel heading" })).map((each) => each.url).join())()`);
    const bookmarked = async () => `${await context.in_background(`(async () => JSON.stringify((await browser.bookmarks.getRecent(2)).map((each) => [each.title, each.url])))()`)}, the panel says ${await in_panel(SHOWN_TEXT)}, its line ${JSON.stringify(await line_state())}, selected ${await in_panel(`(win) => win.getSelection().toString()`)}`;
    await poll_until("the bookmark with the selection as its title", async () => (await titles()) !== "", { timeout_ms: 5000 }).catch(async (error) => { throw new Error(`${error.message}: ${await bookmarked()}`); });
    expect((await titles()).includes("id=ap_yank"), `the bookmark is of ${await titles()}`);
    await context.in_background(`(async () => { for (const each of await browser.bookmarks.search({ query: "First panel heading" })) await browser.bookmarks.remove(each.id); return true; })()`);
  });

  await panel_case(": opens the line in the panel, its lists show the tabs, Enter runs the command on the selected tab with the focus kept in the panel, and the disk keeps no line", async () => {
    await home("ap_line");
    await add_web_tab("ap_line_b");
    await show_panel();
    await focus_panel();
    await open_panel_line(":");
    expect((await context.read_cmdline_state()).open === false, "a line opened over the tab");
    await type_in_panel_line("tab ");
    await wait_line((state) => state.rows.some((row) => row.includes("ap_line_b")), "the list of tabs in the panel's line");
    for (let press = 0; press < 3 && (await line_state()).open; press++) {
      await press_keys("-k", "Escape");
      await sleep(200);
    }
    await line_closed("Escape");
    await focus_panel();
    await open_panel_line(":");
    await type_in_panel_line("tab.next");
    await press_keys("-k", "Return");
    await poll_until("the command to select the second tab", async () => (await selected_index()) === 1, { timeout_ms: 5000 });
    await line_closed("Enter");
    await poll_until("the panel to take the focus back after the line", panel_focused, { timeout_ms: 5000 });
    await press_keys("j");
    await poll_until("j to scroll the panel after the line", async () => (await panel_scroll()) > 0, { timeout_ms: 3000 });
    expect(!/tab\.next/.test(await stored_text()), `the history holds ${await stored_text()}`);
    // A web page's line is kept, so the check above looks at the right place. In the first tab, which stays: the toast of a line whose tab closes at once becomes a desktop notice.
    await chrome(`(async () => { const w = ${W}; w.gBrowser.selectedTab = w.gBrowser.tabs[0]; })()`);
    await steps.wait_loaded((spec) => spec.includes("id=ap_line"));
    await focus_page();
    await run_line(":set toast_ms 1700");
    await poll_until("a web page's line in the history", async () => (await stored_text()).includes("toast_ms 1700"), { timeout_ms: 5000 });
  });

  await panel_case("/ searches the panel, o opens the line there with its command typed in, and neither draws over the tab", async () => {
    await start("ap_find");
    await open_panel_line("/");
    await type_in_panel_line("zebra");
    await press_keys("-k", "Return");
    await line_closed("Enter");
    await press_keys("n");
    await poll_until("n to show the match's place", async () => /1 of 1/.test((await in_panel(SHOWN_TEXT)) ?? ""), { timeout_ms: 5000 });
    expect((await session_value("desertfox_memory_register_/")) === "zebra" && !/zebra/.test(await stored_text()), "the search is not in memory alone");
    await to_normal();
    for (const key of ["o", "O", "T"]) {
      const { value } = await open_panel_line(key);
      expect(/^(open|tab)/.test(value) && (await context.read_cmdline_state()).open === false, `${key} opened the line with "${value}"`);
      for (let press = 0; press < 3 && (await line_state()).open; press++) {
        await press_keys("-k", "Escape");
        await sleep(200);
      }
      await line_closed("Escape");
      await focus_panel();
    }
  });

  await panel_case("the panel shows no title of a tab in a refusal and no search of a web tab, and a refused tab command says that it did not run", async () => {
    await home("ap_refusal");
    await add_web_tab("ap_refusal");
    await chrome(`(async () => { const w = ${W}; w.gBrowser.selectedTab = w.gBrowser.tabs[0]; })()`);
    await steps.wait_loaded((spec) => spec.includes("id=ap_refusal"));
    await focus_page();
    await press_keys("/");
    await context.wait_cmdline((line) => line.open && line.focused, "the page's search line");
    await press_keys("webonly");
    await context.wait_cmdline((line) => line.value === "webonly", "the page's search line to hold its text");
    await press_keys("-k", "Return");
    await poll_until("the search register to hold the page's search", async () => (await stored_text()).includes("webonly"), { timeout_ms: 5000 });
    await show_panel();
    await focus_panel();
    await press_keys("n");
    await panel_toast("Not found");
    expect(!((await in_panel(SHOWN_TEXT)) ?? "").includes("webonly"), "the panel's page holds the search of the web tab");
    await open_panel_line(":");
    await type_in_panel_line("tab ap_refusal");
    await press_keys("-k", "Return");
    await panel_toast("Switch tab did not run");
    expect(!((await in_panel(SHOWN_TEXT)) ?? "").includes("ap_refusal"), "the panel's page holds the title of a tab");
  });

  await panel_case("another copy of the line page in the panel's page gets no list and no line, while the panel's own line is open, and a hidden panel ends its line", async () => {
    await start("ap_copy");
    const url = await chrome(`(async () => WebExtensionPolicy.getByID("${EXTENSION_ID}").getURL("cmdline.html"))()`);
    const ask_copy = async (message) => {
      const where = await where_is(`() => ${P}?.browsingContext.children.find((each) => each.currentWindowGlobal?.documentURI?.spec.endsWith("?copy"))`);
      return evaluate_in_browsing_context(rdp, where, `(win) => new Promise((resolve) => win.wrappedJSObject.browser.runtime.sendMessage(Components.utils.cloneInto(${JSON.stringify(message)}, win)).then(Components.utils.exportFunction((value) => resolve(JSON.stringify(value ?? null)), win), Components.utils.exportFunction((error) => resolve("error " + error), win)))`);
    };
    // The query tells the copy from the line for this test. A copy at the plain address is another document, which the unit tests cover.
    await in_panel(`(win) => { win.document.documentElement.dataset.frame = ${JSON.stringify(`${url}?copy`)}; return true; }`);
    await open_panel_line(":");
    await poll_until("the copy to load", async () => (await ask_copy({ type: "open_cmdline", ticket: "a guess", mode: "normal" }).catch(() => undefined)) === "null", { timeout_ms: 5000 });
    for (const message of [{ type: "complete_items", kind: "bookmarks" }, { type: "tab_rows_action", action: "close", tab_ids: [1] }]) expect((await ask_copy(message)) === "null", `the copy got an answer to ${message.type}`);
    expect((await line_state()).open, "the panel's own line closed");
    await hide_sidebar();
    await show_panel();
    await focus_panel();
    await open_panel_line(":");
    await type_in_panel_line("tab ");
    await wait_line((state) => state.rows.length > 0, "the list in a line after the panel hid with one open");
  });

  await panel_case("the focus keys land in the panel's page: ee from the tab, and Alt+H, then j scrolls the panel with no click", async () => {
    await start("ap_focus");
    for (const keys of [["e", "e"], ["-M", "alt", "h", "-m", "alt"]]) {
      await focus_page();
      await press_keys(...keys);
      await poll_until(`${keys.join("")} to focus the panel's page`, panel_focused, { timeout_ms: 3000 });
      const before = await panel_scroll();
      await sleep(150);
      await press_keys("j");
      await poll_until("j to scroll the panel", async () => (await panel_scroll()) > before, { timeout_ms: 3000 });
    }
  });

  await panel_case("a hidden panel, another add-on's panel, a reload and a disabled add-on each end the page code there, and the next panel gets its own", async () => {
    await start("ap_life");
    await poll_until("one live panel", async () => (await live_surfaces()) === 1, { timeout_ms: 5000 });
    await show_panel(SECOND_ID);
    await poll_until("one live panel after the switch", async () => (await live_surfaces()) === 1, { timeout_ms: 5000 });
    await focus_panel();
    await press_keys("j");
    await poll_until("j to scroll the second panel", async () => (await panel_scroll()) > 0, { timeout_ms: 3000 });
    await hide_sidebar();
    await poll_until("no live panel once it hid", async () => (await live_surfaces()) === 0, { timeout_ms: 5000 });
    await show_panel();
    await focus_panel();
    await in_panel(`(win) => { win.location.reload(); return true; }`);
    await sleep(300);
    await page_code_runs();
    await poll_until("one live panel after the reload", async () => (await live_surfaces()) === 1, { timeout_ms: 5000 });
    await focus_panel();
    await press_keys("j");
    await poll_until("j to scroll the reloaded panel", async () => (await panel_scroll()) > 0, { timeout_ms: 3000 });
    const addon = (code) => chrome(`(async () => { const { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs"); const addon = await AddonManager.getAddonByID("${SECOND_ID}"); ${code} })()`);
    await show_panel(SECOND_ID);
    await addon("await addon.disable();");
    await poll_until("no live panel once the add-on is disabled", async () => (await live_surfaces()) === 0, { timeout_ms: 5000 });
    await addon("await addon.enable();");
    await poll_until("the add-on to run again", () => chrome(`(async () => WebExtensionPolicy.getByID("${SECOND_ID}")?.active === true)()`), { timeout_ms: 8000 });
  });

  await panel_case("the setting off takes the page code out of the open panel and its keys go to its page, and on again brings it back with no reload", async () => {
    await start("ap_setting");
    await focus_page();
    await addons_setting(false);
    await page_code_gone("the setting off");
    await poll_until("no live panel", async () => (await live_surfaces()) === 0, { timeout_ms: 5000 });
    await focus_panel();
    await press_keys("j");
    await poll_until("the panel's page to see j", async () => (await page_keys()).endsWith("j"), { timeout_ms: 3000 });
    expect((await panel_scroll()) === 0, "j scrolled the panel");
    await focus_page();
    await addons_setting(true);
    await page_code_runs();
    await focus_panel();
    await press_keys("j");
    await poll_until("j to scroll the panel again", async () => (await panel_scroll()) > 0, { timeout_ms: 3000 });
  });

  await panel_case("34 shows of the panel leave one live row, and j still works", async () => {
    await home("ap_shows");
    await show_panel();
    for (let show = 0; show < 33; show++) {
      await hide_sidebar();
      await open_sidebar_of(FIXTURE_ID);
      await poll_until("the panel to load again", async () => ((await listeners().catch(() => 0)) ?? 0) > 0, { timeout_ms: 8000 });
    }
    await poll_until("one live panel", async () => (await live_surfaces()) === 1, { timeout_ms: 5000 });
    await focus_panel();
    await press_keys("j");
    await poll_until("j to scroll the panel", async () => (await panel_scroll()) > 0, { timeout_ms: 3000 });
    await press_keys("y", "y");
  });

  await panel_case("in a private window the panel gets page code only when both add-ons may run there, and what it yanks stays private", async () => {
    const access = (id) => chrome(`(async () => WebExtensionPolicy.getByID("${id}").privateBrowsingAllowed)()`);
    const set_access = async (id, allowed) => {
      await chrome(`(async () => {
        const { ExtensionPermissions } = ChromeUtils.importESModule("resource://gre/modules/ExtensionPermissions.sys.mjs");
        const { extension } = WebExtensionPolicy.getByID("${id}");
        const change = { permissions: ["internal:privateBrowsingAllowed"], origins: [] };
        await (${allowed} ? ExtensionPermissions.add("${id}", change, extension) : ExtensionPermissions.remove("${id}", change, extension));
      })()`);
      await poll_until("the private access to change", async () => (await access(id).catch(() => undefined)) === allowed, { timeout_ms: 5000 });
    };
    const before = await access(EXTENSION_ID);
    on_teardown(() => set_access(EXTENSION_ID, before));
    on_teardown(close_private_windows);
    await home("ap_private");
    await set_access(FIXTURE_ID, true);
    await set_access(EXTENSION_ID, false);
    const open_private = async () => {
      await chrome(`(async () => {
        const w = ${W}.OpenBrowserWindow({ private: true });
        await new Promise((resolve) => Services.obs.addObserver(function seen(subject) { if (subject === w) { Services.obs.removeObserver(seen, "browser-delayed-startup-finished"); resolve(); } }, "browser-delayed-startup-finished"));
        w.focus();
      })()`);
      await poll_until("the private window's panels", () => chrome(`(async () => [...${W}.SidebarController.sidebars.keys()].some((key) => key.includes("key-test-addon-pages")))()`), { timeout_ms: 8000 });
      await open_sidebar_of(FIXTURE_ID);
      await poll_until("the private panel to load", async () => (await in_panel(`(win) => win.document.readyState + " " + win.location.protocol`)) === "complete moz-extension:", { timeout_ms: 8000 });
    };
    await open_private();
    await sleep(1000);
    expect((await listeners()) === 0, "page code runs in a private panel with no private access");
    await close_private_windows({ focus_main: true });
    await steps.wait_main_window_focus();
    await set_access(EXTENSION_ID, true);
    await open_private();
    await page_code_runs();
    await focus_panel();
    await press_keys("j");
    await poll_until("j to scroll the private panel", async () => (await panel_scroll()) > 0, { timeout_ms: 3000 });
    await press_keys("g", "g");
    const stored = await stored_text();
    await press_keys('"', "b", "y", "l");
    await sleep(NO_EFFECT_MS);
    expect((await stored_text()) === stored, `the disk holds ${await stored_text()}`);
    await close_private_windows({ focus_main: true });
    await steps.wait_main_window_focus();
    await set_access(FIXTURE_ID, false).catch(() => undefined);
  });

  await panel_case("a restart of DesertFox with the panel open leaves one page code there, and its keys and its line work again", async () => {
    await start("ap_restart");
    await focus_page();
    await context.in_background(`(async () => browser.storage.local.remove("desertfox_reinject_report"))()`);
    await run_line(":debug.restart");
    await context.wait_reinject_report();
    await poll_until("the module to be matched again", async () => (await session_value("desertfox_browser_module_status"))?.result === "matched", { timeout_ms: 8000 });
    await page_code_runs();
    await focus_panel();
    await press_keys("j");
    await poll_until("j to scroll the panel", async () => (await panel_scroll()) > 0, { timeout_ms: 3000 });
    expect((await panel_scroll()) < 200, `one j scrolled ${await panel_scroll()}`);
    await open_panel_line(":");
    await type_in_panel_line("tab ");
    await wait_line((state) => state.rows.length > 0, "the list in the panel's line");
  });
}
