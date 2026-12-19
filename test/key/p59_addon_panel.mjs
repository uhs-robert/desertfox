// DesertFox's own page code in the sidebar panel of another add-on, which the browser module runs there (browser_module/desertfox-locked-pages.js) while the setting browser_module_addons is on.
// The panel's own keys, the walk (a key of any other background command, which runs on the selected tab), Escape that leaves the panel to the page, a key that does nothing, J and K that keep the focus in the panel, the split view, the focus keys, and the command line from the panel: the module's line over the page and the keys typed before it has the focus.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { evaluate_in_background, evaluate_in_browsing_context, install_temporary_addon } from "./rdp.mjs";
import { module_steps, NO_EFFECT_MS, panel_steps, TARGET_STATES } from "./browser_module_steps.mjs";
import { FIELD_KINDS, vim_steps } from "./addon_vim_steps.mjs";

export const areas = ["hints", "caret", "find", "bundles", "ui", "module", "cmdline", "tabs", "vim"];

const W = `Services.wm.getMostRecentWindow("navigator:browser")`;
const P = `${W}.SidebarController.browser.contentDocument?.getElementById("webext-panels-browser")`;
const FIXTURE_ID = "key-test-addon-pages@desertfox.test";
const EXTENSION_ID = "desertfox@uhs-robert";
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
// What DesertFox draws on the page, without its style sheets.
const SHOWN_TEXT = `(win) => [...win.document.documentElement.children].flatMap((child) => [...(child.openOrClosedShadowRoot?.children ?? [])]).filter((node) => node.localName !== "style").map((node) => node.textContent).join(" ")`;
export async function run_cases(context) {
  const { run_case, setup, expect, poll_until, press_keys, sleep, on_teardown, rdp, config_copy, load_config_dir, run_line } = context;
  const steps = module_steps(context);
  const { chrome, focus_page, in_selected_page, home, session_value } = steps;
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
  const mode_is = (mode) => poll_until(`${mode} mode in the panel`, async () => new RegExp(mode, "i").test(String(await panel_mode())), { timeout_ms: 5000 });
  const panel_scroll = () => in_panel(`(win) => win.scrollY`);
  const tab_scroll = () => in_selected_page(`(win) => win.scrollY`);
  const panel_text = async () => (await in_panel(SHOWN_TEXT)) ?? "";
  const tab_text = async () => (await in_selected_page(SHOWN_TEXT)) ?? "";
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

  await setup("turn the module on and install the fixture add-on", async () => {
    const dir = config_copy();
    writeFileSync(join(dir, "keymap.d/95-addon-panel.toml"), ["[normal]", '",g" = "scroll.to 100"', ""].join("\n"));
    await load_config_dir(dir);
    await steps.turn_on_module();
    await install_temporary_addon(rdp, join(import.meta.dirname, "fixtures", "addon_pages"));
    on_teardown(() => chrome(`(async () => { const { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs"); await (await AddonManager.getAddonByID("${FIXTURE_ID}"))?.uninstall(); })()`));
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

  await panel_case("a key that is not the panel's and may not walk does nothing: no notice, no line, no mode, no tail, and the panel's page does not see it", async () => {
    await home("ap_dead");
    await add_web_tab("ap_dead_b");
    await show_panel();
    await focus_panel();
    // What records or starts a mode, the content commands outside the set, the keys that ask for a value or open the line with text in it, and a key of the user that mixes both places.
    const dead = [["q", "a"], ["."], ["m", "a"], ["'", "a"], ["p", "C"], ["I"], [";", "C"], [";", "x"], ["a", "a"], ["g", "F"], ["]", "]"], ["o"], ["O"], ["T"], ["t", "t"], ["t", "g", "a"], ["b", "f"], [",", ","], [",", '"'], [",", "m"], ["3", "q", "a"], [";", "u"], [";", ";"], ["A"], ["a", "q"], ["s", "h"], ["t", "M"]];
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
    // The first Escape closes the completion list, as on a web page, and the second ends the line.
    await line.escape_to_close("Escape");
    await panel_takes_keys_again("Escape");
    // Nor do they run once the line has ended.
    expect((await tab_count()) === 2 && (await selected_index()) === 0, "a key typed after : acted on the tabs after the line");
    expect((await chrome(`(async () => ${W}.gBrowser.selectedBrowser.browsingContext.fullZoom)()`)) === 1, "zi zoomed the tab after the line");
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

  for (const state of TARGET_STATES) {
    await panel_case(`J, 3J and gt from the panel onto a ${state} tab keep the focus in the panel`, async () => {
      await home("ap_state");
      await add_web_tab("ap_state_b");
      await show_panel();
      const left = [];
      for (const keys of [["J"], ["3", "J"], ["g", "t"]]) {
        await steps.leave_tab_in_state(state, { target: 1 });
        await focus_panel();
        await steps.press_to_tab(state, 1, keys);
        if (!(await panel_focused())) left.push(`${keys.join("")} left the panel${(await page_focused()) ? " for the page" : ""}`);
      }
      expect(left.length === 0, left.join("; "));
    });
  }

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

  // ---- Vim mode in the panel's own text boxes.
  const sidebar_open = () => chrome(`(async () => ${W}.SidebarController.isOpen)()`);
  const vim = vim_steps(context, {
    in_page: in_panel,
    mode_is: (mode) => poll_until(`exactly ${mode} mode in the panel`, async () => (await panel_mode()) === mode, { timeout_ms: 5000 }).catch(async (error) => { throw new Error(`${error.message}, it is ${await panel_mode()}`); }),
    mode_text: panel_mode,
    is_open: sidebar_open,
    refocus: focus_panel,
  });
  const panel_origin = () => in_panel(`(win) => win.location.origin`);

  await panel_case("vim mode edits the panel's text area, text box and rich text box: dw, x, i then Escape, u, <C-r>, visual, yy then p, the dot and cw; Escape keeps the panel; the bar says each part", async () => {
    await start("ap_vim");
    const origin = await panel_origin();
    for (const kind of FIELD_KINDS) {
      await vim.edit_in(kind);
      await vim.yank_and_put_in(kind, origin);
      await to_normal();
      await vim.repeat_and_change_in(kind);
      await to_normal();
    }
    await vim.labels_in(FIELD_KINDS[0]);
    expect((await page_keys()).replaceAll("Alt", "").replaceAll("Control", "") === "", `the panel's page saw ${await page_keys()}`);
    expect((await tab_count()) === 1, "a key opened a tab");
  });

  await panel_case("vim mode in the panel's email field shows one caret: the browser's hides while the mode draws its own, and comes back when the mode ends", async () => {
    await start("ap_vim_caret");
    await vim.field_caret_in();
  });

  await panel_case("p in the panel puts the newest yank, the web page's or its own, and the text yanked in the panel is read by no web page", async () => {
    await home("ap_vim_register");
    await vim.set_shared_register("web text");
    await show_panel();
    await focus_panel();
    await vim.focus_field("ta", "alpha beta gamma");
    await press_keys(...vim.ALT_N);
    await vim.mode_is("vim");
    await press_keys("p");
    await vim.text_is("ta", "aweb textlpha beta gamma", "p of the web page's yank");
    await press_keys("0", "y", "y");
    await poll_until("the panel's own yank", async () => Object.keys((await vim.addon_registers())["desertfox_addon_unnamed_registers"] ?? {}).length === 1, { timeout_ms: 4000 });
    const web = await context.in_active_tab(`browser.runtime.sendMessage({ type: "register_read", name: '"' })`);
    expect(JSON.stringify(web?.text ?? null) === JSON.stringify("web text"), `a web page read ${JSON.stringify(web)}`);
    await press_keys("0", "p");
    await poll_until("p to put the panel's own yank", async () => (await vim.text_of("ta")).split("\n").length === 2, { timeout_ms: 4000 });
  });

  await panel_case("with vim_on_escape on, Escape enters VIM [N], i and Escape go to VIM [I] and back, the next Escape ends the mode, and the last leaves the panel", async () => {
    await home("ap_vim_escape");
    await run_line(":set vim_on_escape true");
    try {
      await show_panel();
      await focus_panel();
      await vim.focus_field("ta", "alpha beta gamma");
      // A field that vim mode takes reads VIM [I] at once once the setting has reached the page, and Escape enters the mode only from then on.
      await vim.mode_is("vim_insert");
      await press_keys("-k", "Escape");
      await vim.mode_is("vim");
      await press_keys("i");
      await vim.mode_is("vim_insert");
      await press_keys("Z");
      await vim.text_is("ta", "Zalpha beta gamma", "Z");
      await press_keys("-k", "Escape");
      await vim.mode_is("vim");
      await press_keys("u");
      await vim.text_is("ta", "alpha beta gamma", "u");
      await press_keys("-k", "Escape");
      await vim.mode_is("normal");
      expect(await panel_focused(), "the Escape out of VIM [N] left the panel");
      await press_keys("-k", "Escape");
      await poll_until("the last Escape to leave to the page", page_focused, { timeout_ms: 3000 });
    } finally {
      await focus_page();
      await run_line(":set vim_on_escape false");
    }
  });
}
