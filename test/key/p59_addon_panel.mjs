// DesertFox's own page code in the sidebar panel of another add-on, which the browser module runs there (browser_module/desertfox-locked-pages.js) while the setting browser_module_addons is on.
// The panel's own keys, the walk (a key of any other background command, which runs on the selected tab and shows its notice there), the keys that do nothing, Escape that leaves, which-key, what stays in storage, the focus, and the end of the page code: the panel hidden, its add-on switched, disabled or reloaded, the setting off and the window's privacy.
// The command line and find from the panel: the module's line over the page, the keys typed before it has the focus, and the end of the line.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { evaluate_in_background, evaluate_in_browsing_context, install_temporary_addon } from "./rdp.mjs";
import { ALT } from "./harness.mjs";
import { module_steps, NO_EFFECT_MS, panel_steps } from "./browser_module_steps.mjs";

export const areas = ["hints", "caret", "find", "bundles", "ui", "module", "cmdline", "tabs"];

const W = `Services.wm.getMostRecentWindow("navigator:browser")`;
const P = `${W}.SidebarController.browser.contentDocument?.getElementById("webext-panels-browser")`;
const FIXTURE_ID = "key-test-addon-pages@desertfox.test";
const SECOND_ID = "key-test-second-panel@desertfox.test";
const EXTENSION_ID = "desertfox@uhs-robert";
const CONFIG_SNAPSHOT_KEY = "desertfox_browser_module_snapshot_config";
const SURFACES_KEY = "desertfox_browser_module_surfaces";
const STATE_KEY = "desertfox_browser_module_state";
// LAYERS.hints in src/shared/layers.ts, which the test cannot import.
const HINTS_LAYER = 2147483647 - 4;
const ENTRY = "https://example.org/panel-entry";
const CLIPBOARD_BEFORE = "before the command";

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
// What DesertFox draws on the page, without its style sheets.
const SHOWN_TEXT = `(win) => [...win.document.documentElement.children].flatMap((child) => [...(child.openOrClosedShadowRoot?.children ?? [])]).filter((node) => node.localName !== "style").map((node) => node.textContent).join(" ")`;
export async function run_cases(context) {
  const { run_case, setup, expect, poll_until, press_keys, sleep, run_line, type_in_line, complete_in_line, wait_cmdline, on_teardown, rdp, config_copy, load_config_dir } = context;
  const steps = module_steps(context);
  const { chrome, focus_page, in_selected_page, home, session_value, close_private_windows } = steps;
  const line = panel_steps(context, steps);

  // ---- The panel, read from chrome and from its own process.
  const where_is = (code) => chrome(`(async () => { const context = (${code})(); return context ? { context_id: context.id, pid: context.currentWindowGlobal?.domProcess?.osPid ?? null } : null; })()`);
  const in_panel = async (code) => {
    const where = await where_is(`() => ${P}?.browsingContext`);
    return where?.pid ? evaluate_in_browsing_context(rdp, where, code) : null;
  };
  const listeners = () => in_panel(PAGE_CODE_LISTENERS);
  const hint_labels = async () => (await in_panel(HINT_LABELS)) ?? [];
  // The panel draws no badge: its page code reports its mode, which the background keeps in the state under the panel's browser id. No entry is a panel that reported none, so normal.
  const panel_entry = async () =>
    JSON.parse(
      await chrome(`(async () => {
        const { ExtensionParent } = ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs");
        const { extensionStorageSession } = ChromeUtils.importESModule("resource://gre/modules/ExtensionStorage.sys.mjs");
        const holder = extensionStorageSession.get(ExtensionParent.GlobalManager.getExtension("${EXTENSION_ID}"), ["${STATE_KEY}"])["${STATE_KEY}"];
        const state = holder?.deserialize ? holder.deserialize(globalThis, true) : holder;
        return JSON.stringify(state?.surfaces?.[${P}?.browserId] ?? null);
      })()`),
    );
  const panel_mode = async () => (await panel_entry())?.mode ?? "normal";
  const panel_badge = () => in_panel(MODE_LABEL);
  // The module's which-key list over the page, in the browser window's own document.
  const chrome_list = () => chrome(`(async () => { const host = ${W}.document.querySelector(".desertfox-whichkey-host"); return host?.parentNode ? [...host.openOrClosedShadowRoot.children].map((node) => node.textContent).join(" ") : ""; })()`);
  const bar_mode = () => chrome(`(async () => { const bar = ${W}.document.getElementById("desertfox-statusbar"); return bar?.hasAttribute("data-on") ? (bar.querySelector(".dfx-mode")?.textContent ?? "") : null; })()`);
  const held_keys = () => chrome(`(async () => JSON.stringify(Services.desertfox_browser_module.module_pending(${W}) ?? null))()`).then(JSON.parse);
  const mode_is = (mode) => poll_until(`${mode} mode in the panel`, async () => new RegExp(mode, "i").test(String(await panel_mode())), { timeout_ms: 5000 });
  const panel_scroll = () => in_panel(`(win) => win.scrollY`);
  const tab_scroll = () => in_selected_page(`(win) => win.scrollY`);
  const panel_text = async () => (await in_panel(SHOWN_TEXT)) ?? "";
  const tab_text = async () => (await in_selected_page(SHOWN_TEXT)) ?? "";
  const says = (what, read, text) => poll_until(`${what} to say "${text}"`, async () => (await read()).includes(text), { timeout_ms: 5000 });
  const panel_toast = (text) => says("the panel", panel_text, text);
  // A notice of a walked key: in the tab's page, and never in the panel.
  const tab_toast = async (text) => {
    await says("the tab", tab_text, text);
    expect(!(await panel_text()).includes(text), `the panel's page holds "${text}"`);
  };
  const page_focused = () => chrome(`(async () => Services.focus.focusedElement === ${W}.gBrowser.selectedBrowser)()`);
  const tab_count = () => chrome(`(async () => ${W}.gBrowser.tabs.length)()`);
  // The marks of a page search, by text, which the page's own add-on can read too.
  const MARKS = `(win) => { const found = []; for (const name of ["oasis-find", "oasis-find-current"]) Components.utils.waiveXrays(win).CSS.highlights.get(name)?.forEach((range) => found.push(range.toString())); return found; }`;
  const panel_marks = async () => (await in_panel(MARKS)) ?? [];
  const star_marks = async () => {
    await press_keys("*");
    await poll_until("* to mark its word in the panel", async () => (await panel_marks()).length > 0, { timeout_ms: 5000 }).catch(async (error) => { throw new Error(`${error.message}: it shows ${await panel_text()}`); });
  };
  const no_line = async (what) => {
    const lines = await chrome(`(async () => { const panel = ${W}.document.getElementById("desertfox-cmdline-panel"); return panel && panel.state !== "closed" ? panel.state : ""; })()`);
    const frames = `(win) => [...win.document.documentElement.children].flatMap((child) => [...(child.openOrClosedShadowRoot?.querySelectorAll("iframe") ?? [])]).length + win.document.querySelectorAll("iframe").length`;
    expect(lines === "" && (await in_panel(frames)) === 0 && (await in_selected_page(frames)) === 0, `${what} drew a line`);
  };
  const panel_focused = () => chrome(`(async () => Services.focus.focusedElement === ${P})()`);
  // A capital's Shift is the page's own key.
  const page_keys = async () => String(await in_panel(`(win) => win.document.documentElement.dataset.keys ?? ""`)).replaceAll("Shift", "");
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
      const state = await chrome(`(async () => JSON.stringify({ window: Services.focus.activeWindow?.document.title ?? null, focused: Services.focus.focusedElement?.id || (Services.focus.focusedElement?.localName ?? null), windows: [...Services.wm.getEnumerator(null)].map((w) => w.document.documentElement.getAttribute("windowtype") + " " + w.document.title), open: ${W}.SidebarController.isOpen }))()`);
      throw new Error(`${error.message}: ${state}`);
    });
    await sleep(100);
  }
  // One Escape at a time, as one with nothing to end leaves the panel.
  const to_normal = async () => {
    for (let press = 0; press < 3 && !/normal/i.test(String(await panel_mode())); press++) {
      await press_keys("-k", "Escape");
      await sleep(150);
    }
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
  const stored_text = () => context.in_background(`(async () => JSON.stringify(Object.entries(await browser.storage.local.get(null)).filter(([key]) => key.startsWith("desertfox_register_") || key === "desertfox_cmdline_history")))()`);
  const addons_setting = async (on) => {
    await run_line(`:set browser_module_addons ${on}`);
    await poll_until(`the config snapshot with the setting ${on}`, async () => (await session_value(CONFIG_SNAPSHOT_KEY))?.value?.settings?.browser_module_addons === on, { timeout_ms: 8000 });
  };

  await setup("turn the module on and install the two fixture add-ons", async () => {
    const dir = config_copy();
    const settings = join(dir, "settings.toml");
    writeFileSync(settings, `toast_ms = 1500\ntoast_error_ms = 1500\n${readFileSync(settings, "utf8")}`);
    writeFileSync(join(dir, "keymap.d/95-addon-panel.toml"), ["[normal]", '",c" = ["bookmark.add", "bookmark.rename @selection"]', '",s" = "set toast_ms 1600"', '",g" = "scroll.to 100"', '",m" = ["scroll.to 100", "tab.next"]', ""].join("\n"));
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
    await press_keys(",", "g");
    await poll_until("a rebound key of a panel command to scroll the panel", async () => (await panel_scroll()) > 0, { timeout_ms: 3000 });
    expect((await tab_scroll()) === before, "the rebound key scrolled the tab");
    await press_keys("g", "g");
    await press_keys("g", "i");
    await mode_is("insert");
    await press_keys("-k", "End", "Z");
    await poll_until("the field to take a letter", () => in_panel(`(win) => win.document.querySelector("#field").value.endsWith("Z")`), { timeout_ms: 3000 });
    await to_normal();
  });

  await panel_case("i gives the panel its letters and leaves the tab's mode alone", async () => {
    await start("ap_insert");
    const tab_modes = () => context.in_background(`(async () => JSON.stringify(Object.entries(await browser.storage.session.get(null)).filter(([key]) => /tab_mode|tab_insert/.test(key)).map(([, value]) => value)))()`);
    const before = await tab_modes();
    await press_keys("i");
    await mode_is("insert");
    await press_keys("j");
    await poll_until("the panel's page to see j", async () => (await page_keys()).endsWith("j"), { timeout_ms: 3000 });
    expect((await tab_modes()) === before, `the tab's mode changed: ${before} to ${await tab_modes()}`);
    expect((await panel_scroll()) === 0, "j scrolled in insert mode");
  });

  await panel_case("a key that is not the panel's and may not walk does nothing: no notice, no line, no mode, no tail, and the panel's page does not see it", async () => {
    await home("ap_dead");
    await add_web_tab("ap_dead_b");
    await show_panel();
    await focus_panel();
    // What records or starts a mode, the content commands outside the set, the keys that ask for a value or open the line with text in it, and a key of the user that mixes both places.
    const dead = [["q", "a"], ["."], ["m", "a"], ["'", "a"], ["p", "C"], ["I"], [";", "c"], [";", "x"], ["a", "a"], ["g", "F"], ["]", "]"], ["o"], ["O"], ["T"], ["t", "t"], ["t", "g", "a"], ["b", "f"], [",", ","], [",", '"'], [",", "m"], ["3", "q", "a"], [";", "u"], [";", ";"], ["A"], ["a", "q"], ["s", "h"], ["t", "M"]];
    const tab_before = await tab_text();
    for (const keys of dead) {
      await press_keys(...keys);
      await sleep(120);
      expect(await panel_focused(), `${keys.join("")} moved the focus`);
      expect((await hint_labels()).length === 0, `${keys.join("")} drew hints in the panel`);
    }
    await sleep(NO_EFFECT_MS);
    await no_line("a dead key");
    expect((await session_value("desertfox_macro_recording")) === null, "a macro records");
    expect((await tab_count()) === 2 && (await selected_index()) === 0, "a tab opened, closed or took the selection");
    expect((await tab_text()) === tab_before, `the tab shows ${await tab_text()}`);
    expect(!/does not work|did not run|Needs|refused/i.test(await panel_text()), `the panel shows ${await panel_text()}`);
    expect((await page_keys()) === "", `the panel's page saw ${await page_keys()}`);
    expect((await panel_scroll()) === 0, "a dead key scrolled the panel");
    await mode_is("normal");
    await press_keys("j");
    await poll_until("j to scroll the panel after them", async () => (await panel_scroll()) > 0, { timeout_ms: 3000 });
  });

  await panel_case("any other background command walks: gt with a count, gJ, zi and dd act on the selected tab, gg stays the panel's, and the focus stays in the panel", async () => {
    await home("ap_walk");
    for (const id of ["ap_walk_b", "ap_walk_c", "ap_walk_d"]) await add_web_tab(id);
    await show_panel();
    await focus_panel();
    for (const [keys, index] of [[["g", "t"], 1], [["3", "g", "t"], 2], [["g", "J"], 3]]) {
      await press_keys(...keys);
      await poll_until(`${keys.join("")} to select tab ${index}`, async () => (await selected_index()) === index, { timeout_ms: 3000 });
      await poll_until(`the panel to take the focus back after ${keys.join("")}`, panel_focused, { timeout_ms: 5000 });
    }
    await press_keys("j");
    await poll_until("j to scroll the panel", async () => (await panel_scroll()) > 0, { timeout_ms: 3000 });
    await press_keys("g", "g");
    await poll_until("gg to scroll the panel back", async () => (await panel_scroll()) === 0, { timeout_ms: 3000 });
    expect((await selected_index()) === 3, "gg moved the tab");
    const zoom = () => chrome(`(async () => ${W}.gBrowser.selectedBrowser.browsingContext.fullZoom)()`);
    await press_keys("z", "i");
    await poll_until("zi to zoom the tab", async () => (await zoom()) > 1.05, { timeout_ms: 3000 });
    await press_keys("z", "=");
    await poll_until("z= to reset the zoom", async () => Math.abs((await zoom()) - 1) < 0.01, { timeout_ms: 3000 });
    await press_keys("d", "d");
    await poll_until("dd to close the selected tab", async () => (await tab_count()) === 3, { timeout_ms: 3000 });
    await poll_until("the panel to keep the focus after dd", panel_focused, { timeout_ms: 5000 });
    expect((await page_keys()) === "", `the panel's page saw ${await page_keys()}`);
  });

  await panel_case("a walked key shows its notice in the tab's page and not in the panel, one that fails too", async () => {
    await start("ap_notice");
    await press_keys(",", "s");
    await tab_toast("toast_ms");
    await press_keys("t", "a");
    await tab_toast("no tab is playing sound");
    await press_keys("b", "d");
    await tab_toast("No bookmark for this page");
    expect(!/did not run|Done/.test(await panel_text()), `the panel shows ${await panel_text()}`);
    await in_selected_page(`(win) => { win.document.title = "made-up tab title"; return true; }`);
    await press_keys("y", "t");
    await poll_until("yt to copy the tab's title", async () => (await chrome(clipboard_text)).includes("made-up tab title"), { timeout_ms: 5000 });
    await tab_toast("made-up tab title");
  });

  await panel_case("which-key lists the panel's own keys and the sidebar keys over the page, the panel draws no list and no badge, and a group of other keys shows no list", async () => {
    await start("ap_whichkey");
    const rows = () => in_panel(`(win) => [...win.document.documentElement.children].map((child) => child.getAttribute("data-desertfox-whichkey")).find(Boolean) ?? ""`);
    await press_keys(",", "?");
    await poll_until("the list of the keys over the page", async () => (await chrome_list()) !== "", { timeout_ms: 5000 });
    const listed = await chrome_list();
    for (const label of ["Scroll left", "Click element", "Pane", "Command line", "Find forward"]) expect(listed.includes(label), `the list lacks ${label}: ${listed}`);
    for (const label of ["Close tab", "Reload", "Bookmark", "Workspace", "Macro", "Windows"]) expect(!listed.includes(label), `the list holds ${label}`);
    expect((await rows()) === "" && !(await panel_text()).includes("Scroll left"), "the panel drew a list");
    expect((await panel_badge()) === "", `the panel drew a badge: ${await panel_badge()}`);
    // Escape closes the list and keeps the panel's focus.
    await press_keys("-k", "Escape");
    await poll_until("the list to close", async () => (await chrome_list()) === "", { timeout_ms: 3000 });
    await sleep(NO_EFFECT_MS);
    expect(await panel_focused(), "the Escape that closed the list left the panel");
    for (const key of ["d", "w"]) {
      await press_keys(key);
      await sleep(NO_EFFECT_MS);
      expect((await chrome_list()) === "" && (await rows()) === "", `${key} shows a list`);
      await press_keys("-k", "Escape");
      await sleep(100);
      expect(await panel_focused(), `the Escape that ended ${key} left the panel`);
    }
    const before = Date.now();
    await press_keys("g");
    await poll_until("the list of g over the page", async () => /Focus input/.test(await chrome_list()), { timeout_ms: 5000 });
    console.log(`p59: g in the panel to the list over the page: ${Date.now() - before} ms`);
    expect(!/Next tab|quickmark/i.test(await chrome_list()), `g lists ${await chrome_list()}`);
    expect((await rows()) === "", "the panel drew the g list");
    await press_keys("g");
    await poll_until("the list to close after gg", async () => (await chrome_list()) === "", { timeout_ms: 3000 });
    // `E` lists the six sidebar keys, which run in the panel on the tab. `EE` prompts, so it runs nowhere and stays off, and so do the other keys of the tab.
    await press_keys("E");
    await poll_until("the list of E over the page", async () => /Bookmarks/.test(await chrome_list()), { timeout_ms: 5000 });
    const sidebar_list = await chrome_list();
    for (const label of ["Bookmarks", "History", "Synced tabs", "Open tabs", "AI chat", "Close the panel"]) expect(sidebar_list.includes(label), `E lacks ${label}: ${sidebar_list}`);
    for (const label of ["Add-on panel", "Close tab", "Reload"]) expect(!sidebar_list.includes(label), `E lists ${label}: ${sidebar_list}`);
    await press_keys("-k", "Escape");
    await poll_until("the list of E to close", async () => (await chrome_list()) === "", { timeout_ms: 3000 });
    await sleep(NO_EFFECT_MS);
    expect(await panel_focused(), "the Escape that closed the E list left the panel");
  });

  await panel_case("the status bar shows the panel's mode and keys while the panel has the focus, the tab's once the page has it, and the panel's again on its return", async () => {
    await start("ap_bar");
    await poll_until("the bar to show NORMAL", async () => (await bar_mode()) === "NORMAL", { timeout_ms: 8000 });
    await press_keys("i");
    await poll_until("the bar to show the panel's INSERT", async () => (await bar_mode()) === "INSERT", { timeout_ms: 5000 });
    expect((await panel_badge()) === "", "the panel drew a badge");
    await focus_page();
    await poll_until("the bar to show the tab's NORMAL", async () => (await bar_mode()) === "NORMAL", { timeout_ms: 5000 });
    await focus_panel();
    await poll_until("the bar to show the panel's INSERT again", async () => (await bar_mode()) === "INSERT", { timeout_ms: 5000 });
    await press_keys("-k", "Escape");
    await poll_until("the bar to show NORMAL after Escape", async () => (await bar_mode()) === "NORMAL", { timeout_ms: 5000 });
    expect(await panel_focused(), "the Escape that ended insert left the panel");
  });

  await panel_case("keys half typed in the panel go with the panel hidden, with a tab switch, and a walk held on a locked tab gives way to the panel's keys", async () => {
    await start("ap_held");
    await press_keys("g");
    await poll_until("g held for the panel", async () => (await held_keys())?.source === "surface", { timeout_ms: 5000 });
    await hide_sidebar();
    await poll_until("the panel's keys to go with the panel", async () => (await held_keys()) === null && (await chrome_list()) === "", { timeout_ms: 5000 });
    await show_panel();
    await focus_panel();
    await add_web_tab("ap_held_second");
    await chrome(`(async () => { const w = ${W}; w.gBrowser.selectedTab = w.gBrowser.tabs[0]; })()`);
    await focus_panel();
    await press_keys("z");
    await poll_until("z held for the panel", async () => (await held_keys())?.source === "surface", { timeout_ms: 5000 });
    await chrome(`(async () => { const w = ${W}; w.gBrowser.selectedTab = w.gBrowser.tabs[1]; })()`);
    await poll_until("the list to go with the tab switch", async () => (await held_keys()) === null && (await chrome_list()) === "", { timeout_ms: 5000 });
    await chrome(`(async () => { const w = ${W}; w.gBrowser.selectedTab = w.gBrowser.tabs[0]; })()`);
    await focus_panel();
    await press_keys("-k", "Escape");
    // A walk half typed on Firefox's own page, then a click into the panel: the panel's own keys win.
    await chrome(`(async () => { const w = ${W}; w.gBrowser.selectedTab = w.gBrowser.addTrustedTab("about:robots"); })()`);
    await poll_until("about:robots to load", () => chrome(`(async () => { const b = ${W}.gBrowser.selectedBrowser; return b.currentURI.spec === "about:robots" && !b.webProgress.isLoadingDocument; })()`), { timeout_ms: 8000 });
    await focus_page();
    await press_keys("g");
    await poll_until("the module's walk to hold g on the page", async () => (await held_keys())?.keys?.[0] === "g" && (await held_keys())?.source === undefined, { timeout_ms: 5000 });
    await focus_panel();
    await press_keys("z");
    await poll_until("the panel's z over the walk", async () => (await held_keys())?.source === "surface" && /Align focus/.test(await chrome_list()), { timeout_ms: 5000 });
    await press_keys("-k", "Escape");
  });

  await panel_case("keys half typed in the panel end when the focus moves into the page, as the sidebar's do, and <A-o> in the panel lists its keys over the page", async () => {
    await start("ap_focus_move");
    await press_keys("g");
    await poll_until("the list of g over the page", async () => (await held_keys())?.source === "surface" && /Focus input/.test(await chrome_list()), { timeout_ms: 5000 });
    await focus_page();
    await poll_until("the panel's g to end with the focus move", async () => (await held_keys()) === null && (await chrome_list()) === "" && (await panel_entry())?.pending === undefined, { timeout_ms: 5000 });
    // A g the panel still held would make this g into gg, which lists nothing.
    await focus_panel();
    await press_keys("g");
    await poll_until("a new list of g over the page", async () => /Focus input/.test(await chrome_list()), { timeout_ms: 5000 });
    await press_keys("-k", "Escape");
    await poll_until("the list to close", async () => (await chrome_list()) === "", { timeout_ms: 3000 });
    await press_keys(...ALT("o"));
    await poll_until("the panel's root list over the page", async () => /Scroll left/.test(await chrome_list()), { timeout_ms: 5000 });
    expect(!/Close tab/.test(await chrome_list()), `<A-o> lists ${await chrome_list()}`);
    await press_keys("-k", "Escape");
    await poll_until("the list to close after Escape", async () => (await chrome_list()) === "", { timeout_ms: 3000 });
    expect(await panel_focused(), "the Escape that ended <A-o> left the panel");
  });

  await panel_case("Escape with nothing to end leaves the panel to the page, and one that ends a search, a mode or a field's focus stays", async () => {
    await start("ap_leave");
    await in_panel(`(win) => { win.getSelection().removeAllRanges(); return true; }`);
    await star_marks();
    const ends = [
      ["the search", async () => undefined, async () => (await panel_marks()).length === 0],
      ["caret mode", async () => (await press_keys("v"), await mode_is("caret")), async () => /normal/i.test(String(await panel_mode()))],
      ["insert mode", async () => (await press_keys("i"), await mode_is("insert")), async () => /normal/i.test(String(await panel_mode()))],
      ["a field's focus", async () => (await press_keys("g", "i"), await mode_is("insert")), async () => /normal/i.test(String(await panel_mode()))],
      ["hints", async () => (await press_keys("f"), await poll_until("hint labels", async () => (await hint_labels()).length > 0, { timeout_ms: 5000 })), async () => (await hint_labels()).length === 0],
    ];
    for (const [what, begin, ended] of ends) {
      await begin();
      await press_keys("-k", "Escape");
      await poll_until(`Escape to end ${what}`, ended, { timeout_ms: 3000 });
      await sleep(NO_EFFECT_MS);
      expect(await panel_focused(), `the Escape that ended ${what} left the panel`);
    }
    await press_keys("-k", "Escape");
    await poll_until("Escape to leave to the page", page_focused, { timeout_ms: 3000 });
    const scrolled = await panel_scroll();
    await focus_page();
    await press_keys("j");
    await poll_until("j to scroll the page", async () => (await tab_scroll()) > 0, { timeout_ms: 3000 });
    expect((await panel_scroll()) === scrolled, "j in the page scrolled the panel");
  });

  await panel_case("each panel keeps its own last search: n finds none of a web tab's there, and the panel's goes to no register", async () => {
    await start("ap_search");
    const register = () => context.in_background(`(async () => JSON.stringify(Object.entries({ ...(await browser.storage.local.get(null)), ...(await browser.storage.session.get(null)) }).filter(([key]) => key.startsWith("desertfox_register_") && key.includes("/"))))()`);
    await focus_page();
    await press_keys("/");
    await wait_cmdline((line) => line.open, "the find line to open");
    await type_in_line("panelword");
    await press_keys("-k", "Return");
    await poll_until("the page's search to be kept", async () => (await register()).includes("panelword"), { timeout_ms: 5000 });
    const kept = await register();
    await focus_panel();
    await press_keys("n");
    await panel_toast("No previous search");
    expect((await panel_marks()).length === 0, `the panel marks ${await panel_marks()}`);
    await star_marks();
    await press_keys("n");
    await sleep(NO_EFFECT_MS);
    expect(!(await panel_marks()).includes("panelword"), "the panel marks the page's search");
    expect((await register()) === kept, `the registers hold ${await register()}`);
  });

  // ---- The line over the page.
  const line_closed = (what) => poll_until(`${what} to close the line`, async () => (await line.state()).state !== "open", { timeout_ms: 5000 });
  const LINE_FRAMES = `(win) => [...win.document.documentElement.children].flatMap((child) => [...(child.openOrClosedShadowRoot?.querySelectorAll("iframe") ?? [])]).length + win.document.querySelectorAll("iframe").length`;
  // The panel's hold is over: normal mode, the focus back in the panel, and j scrolls it.
  const panel_takes_keys_again = async (what) => {
    await mode_is("normal");
    await poll_until(`the panel to hold the focus after ${what}`, panel_focused, { timeout_ms: 5000 });
    const before = await panel_scroll();
    await press_keys("j");
    await poll_until(`j to scroll the panel after ${what}`, async () => (await panel_scroll()) > before, { timeout_ms: 3000 });
  };

  await panel_case(": in the panel opens the line over the page and draws nothing in the panel, keys typed at once after it act nowhere, and Escape gives the panel back its keys", async () => {
    await home("ap_line");
    await add_web_tab("ap_line_b");
    await show_panel();
    await focus_panel();
    // Measured before the hold: `:J` switched the tab and `:bd` removed the tab's bookmark.
    await press_keys(":", "d", "d", "J", "z", "i");
    const shown = await line.wait_open(": typed fast in the panel");
    expect(shown.addon === EXTENSION_ID && shown.system === false, `the line runs as ${JSON.stringify(shown)}`);
    expect((await in_panel(LINE_FRAMES)) === 0, "the panel holds a frame");
    expect((await tab_count()) === 2 && (await selected_index()) === 0, "a key typed after : acted on the tabs");
    expect((await chrome(`(async () => ${W}.gBrowser.selectedBrowser.browsingContext.fullZoom)()`)) === 1, "zi zoomed the tab");
    expect((await page_keys()) === "", `the panel's page saw ${await page_keys()}`);
    await press_keys("-k", "Escape");
    await line_closed("Escape");
    await panel_takes_keys_again("Escape");
    // Nor do they run once the line has ended.
    expect((await tab_count()) === 2 && (await selected_index()) === 0, "a key typed after : acted on the tabs after the line");
    expect((await chrome(`(async () => ${W}.gBrowser.selectedBrowser.browsingContext.fullZoom)()`)) === 1, "zi zoomed the tab after the line");
  });

  await panel_case(": from the panel runs its command on the tab, which shows the notice, keeps no history and gives the focus back to the panel", async () => {
    await start("ap_line_run");
    await press_keys(":");
    await line.wait_open(": in the panel");
    await press_keys("set toast_ms 1700");
    await line.line_holds("set toast_ms 1700");
    await press_keys("-k", "Return");
    await line_closed("Enter");
    await tab_toast("toast_ms");
    expect(!(await stored_text()).includes("toast_ms 1700"), `the history holds ${await stored_text()}`);
    await panel_takes_keys_again("Enter");
  });

  await panel_case("/ in the panel searches the panel from the line over the page: Enter keeps the marks there and none in the tab or a register, and Escape in a find line clears them", async () => {
    await start("ap_line_find");
    const tab_marks = async () => (await in_selected_page(MARKS)) ?? [];
    const register = () => context.in_background(`(async () => JSON.stringify(Object.entries({ ...(await browser.storage.local.get(null)), ...(await browser.storage.session.get(null)) }).filter(([key]) => key.startsWith("desertfox_register_") && key.includes("/"))))()`);
    await in_panel(`(win) => { win.getSelection().removeAllRanges(); return true; }`);
    await press_keys("/");
    const shown = await line.wait_open("/ in the panel");
    expect(shown.state === "open", "no find line");
    await press_keys("zebra");
    await line.line_holds("zebra");
    await poll_until("the panel to mark what the line holds", async () => (await panel_marks()).includes("zebra"), { timeout_ms: 5000 });
    expect((await tab_marks()).length === 0, `the tab marks ${await tab_marks()}`);
    await press_keys("-k", "Return");
    await line_closed("Enter");
    await mode_is("normal");
    await poll_until("the panel to hold the focus after Enter", panel_focused, { timeout_ms: 5000 });
    expect((await panel_marks()).includes("zebra"), "Enter dropped the marks");
    expect(!(await register()).includes("zebra"), `a register holds ${await register()}`);
    await press_keys("?");
    await line.wait_open("? in the panel");
    await press_keys("made");
    await poll_until("the panel to mark made", async () => (await panel_marks()).includes("made"), { timeout_ms: 5000 });
    await press_keys("-k", "Escape");
    await line_closed("Escape");
    await poll_until("the end of the line to clear the marks", async () => (await panel_marks()).length === 0, { timeout_ms: 5000 });
    await panel_takes_keys_again("Escape in the find line");
  });

  await panel_case("the panel lets its keys go when the line cannot open, when a tab switch closes it, and when the panel hid while it was open", async () => {
    await home("ap_line_end");
    await add_web_tab("ap_line_end_b");
    await show_panel();
    await focus_panel();
    // A box with the line's id: the module refuses a second line.
    await chrome(`(async () => { const doc = ${W}.document; const stray = doc.createXULElement("box"); stray.id = "desertfox-cmdline-panel"; doc.documentElement.appendChild(stray); })()`);
    try {
      await press_keys(":");
      await sleep(NO_EFFECT_MS);
      await panel_takes_keys_again("a line the module refused");
    } finally {
      await chrome(`(async () => ${W}.document.getElementById("desertfox-cmdline-panel")?.remove())()`);
    }
    await press_keys(":");
    await line.wait_open(": before a tab switch");
    await chrome(`(async () => { const w = ${W}; w.gBrowser.selectedTab = w.gBrowser.tabs[1]; })()`);
    await line_closed("the tab switch");
    await mode_is("normal");
    await focus_panel();
    await panel_takes_keys_again("the tab switch");
    await press_keys(":");
    await line.wait_open(": before the panel hides");
    await hide_sidebar();
    await press_keys("-k", "Escape");
    await line_closed("Escape with no panel");
    await show_panel();
    await focus_panel();
    await panel_takes_keys_again("a new panel");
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
    await tab_toast("ap_yank");
    await in_panel(`(win) => { win.getSelection().selectAllChildren(win.document.querySelector("h1")); return true; }`);
    await press_keys(",", "c");
    const titles = () => context.in_background(`(async () => (await browser.bookmarks.search({ query: "First panel heading" })).map((each) => each.url).join())()`);
    const bookmarked = async () => `${await context.in_background(`(async () => JSON.stringify((await browser.bookmarks.getRecent(2)).map((each) => [each.title, each.url])))()`)}, the panel says ${await in_panel(SHOWN_TEXT)}, selected ${await in_panel(`(win) => win.getSelection().toString()`)}`;
    await poll_until("the bookmark with the selection as its title", async () => (await titles()) !== "", { timeout_ms: 5000 }).catch(async (error) => { throw new Error(`${error.message}: ${await bookmarked()}`); });
    expect((await titles()).includes("id=ap_yank"), `the bookmark is of ${await titles()}`);
    await context.in_background(`(async () => { for (const each of await browser.bookmarks.search({ query: "First panel heading" })) await browser.bookmarks.remove(each.id); return true; })()`);
  });

  await panel_case("the focus keys land in the panel's page and leave it: ee from the tab, and Alt+H, then j scrolls the panel with no click, and ee from the panel goes to the page", async () => {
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
    for (const keys of [["e", "e"], ["E", "e"], ["e", "l"]]) {
      await focus_panel();
      await press_keys(...keys);
      await poll_until(`${keys.join("")} in the panel to focus the page`, page_focused, { timeout_ms: 3000 }).catch(async (error) => { throw new Error(`${error.message}: the panel has the focus ${await panel_focused()}, shows ${await panel_text()}, the page shows ${await tab_text()}`); });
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

  // The panel that is open now, by the id of the add-on that owns it.
  const shown_addon = () => chrome(`(async () => { const sidebar = ${W}.SidebarController; return sidebar.isOpen ? (sidebar.sidebars.get(sidebar.currentID)?.extensionId ?? "") : ""; })()`);

  await panel_case("sidebar_panel.toggle opens the panel of an add-on by its id, and an id nobody owns refuses", async () => {
    await home("ap_toggle_id");
    await chrome(`(async () => ${W}.focus())()`);
    await run_line(`:sidebar_panel.toggle ${FIXTURE_ID}`);
    await poll_until("the fixture's panel to open", async () => (await shown_addon()) === FIXTURE_ID, { timeout_ms: 8000 });
    await page_code_runs();
    await hide_sidebar();
    await focus_page();
    await run_line(":sidebar_panel.toggle nobody@desertfox.test");
    await poll_until("the refusal", async () => (await tab_text()).includes("No sidebar panel of that add-on in this window"), { timeout_ms: 5000 });
    expect((await shown_addon()) === "", "an id nobody owns opened a panel");
  });

  await panel_case("EE opens the line with sidebar_panel.toggle typed in, completion lists the add-ons with a panel by name, and a pick opens the panel", async () => {
    await home("ap_toggle_ee");
    await chrome(`(async () => ${W}.focus())()`);
    await press_keys("E", "E");
    const opened = await wait_cmdline((line) => line.open && line.focused && line.value === "sidebar_panel.toggle ", "the line to open with the command typed in");
    expect(opened.value === "sidebar_panel.toggle ", `the line holds ${opened.value}`);
    const listed = await wait_cmdline((line) => line.row_texts.length > 0 && line.row_texts.some((text) => text.includes("Fixture panel")), "the add-on panels to list");
    expect(listed.row_texts.every((text) => !text.includes(FIXTURE_ID)), `a row shows the id: ${listed.row_texts}`);
    expect(listed.row_texts.every((text) => !/bookmarks|history|synced|open tabs|AI chat/i.test(text)), `a built-in panel is listed: ${listed.row_texts}`);
    await type_in_line("fixt", { until: (line) => line.row_texts[0]?.startsWith("Fixture panel") === true, what: "the list to rank the fixture panel first" });
    const picked = await complete_in_line();
    expect(picked.value === `sidebar_panel.toggle ${FIXTURE_ID} `, `the pick inserted ${picked.value}`);
    await press_keys("-k", "Return");
    await poll_until("the pick to open the fixture's panel", async () => (await shown_addon()) === FIXTURE_ID, { timeout_ms: 8000 });
  });

  await panel_case("a restart of DesertFox with the panel open leaves one page code there, and its keys work again", async () => {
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
  });
}
