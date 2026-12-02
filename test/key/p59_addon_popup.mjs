// DesertFox's own page code in the toolbar popup of another add-on, which the browser module runs there (browser_module/desertfox-locked-pages.js) while the setting browser_module_addons is on.
// The popup's own keys, the keys that do nothing, Escape (the first ends a mode, the next closes the popup), find from the line over the page, and the end of the page code: the popup closed mid-key, mid-find and while the line opens, 34 opens, its add-on reloaded and the setting off.
import { join } from "node:path";
import { evaluate_in_background, evaluate_in_browsing_context, install_temporary_addon } from "./rdp.mjs";
import { module_steps, NO_EFFECT_MS, panel_steps } from "./browser_module_steps.mjs";

export const areas = ["hints", "caret", "find", "bundles", "ui", "module", "cmdline", "tabs"];

const W = `Services.wm.getMostRecentWindow("navigator:browser")`;
// The popup's <browser>, once its panel is open.
const P = `[...${W}.document.querySelectorAll('browser[webextension-view-type="popup"]')].find((one) => one.closest("panel")?.state === "open")`;
const FIXTURE_ID = "key-test-addon-pages@desertfox.test";
const CONFIG_SNAPSHOT_KEY = "desertfox_browser_module_snapshot_config";
const SURFACES_KEY = "desertfox_browser_module_surfaces";
const STATE_KEY = "desertfox_browser_module_state";
const EXTENSION_ID = "desertfox@uhs-robert";
// LAYERS.hints in src/shared/layers.ts, which the test cannot import.
const HINTS_LAYER = 2147483647 - 4;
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
const MARKS = `(win) => { const found = []; for (const name of ["oasis-find", "oasis-find-current"]) Components.utils.waiveXrays(win).CSS.highlights.get(name)?.forEach((range) => found.push(range.toString())); return found; }`;

export async function run_cases(context) {
  const { run_case, setup, expect, poll_until, press_keys, sleep, run_line, on_teardown, rdp } = context;
  const steps = module_steps(context);
  const { chrome, in_selected_page, home, session_value } = steps;
  const line = panel_steps(context, steps);

  // ---- The popup, read from chrome and from its own process.
  const in_popup = async (code) => {
    const where = await chrome(`(async () => { const context = ${P}?.browsingContext; return context?.currentWindowGlobal ? { context_id: context.id, pid: context.currentWindowGlobal.domProcess?.osPid ?? null } : null; })()`);
    return where?.pid ? evaluate_in_browsing_context(rdp, where, code) : null;
  };
  const popup_state = () => chrome(`(async () => [...${W}.document.querySelectorAll('browser[webextension-view-type="popup"]')].map((one) => one.closest("panel")).find((panel) => panel && panel.state !== "closed")?.state ?? "closed")()`);
  const ignorekeys = () => chrome(`(async () => [...${W}.document.querySelectorAll("panel")].filter((panel) => panel.getAttribute("ignorekeys") === "true" && panel.querySelector('browser[webextension-view-type="popup"]')).map((panel) => panel.id))()`);
  const listeners = () => in_popup(PAGE_CODE_LISTENERS);
  const hint_labels = async () => (await in_popup(HINT_LABELS)) ?? [];
  // The popup draws no badge: its page code reports its mode, which the background keeps in the state under the popup's browser id. No entry is a popup that reported none, so normal.
  const popup_entry = async () =>
    JSON.parse(
      await chrome(`(async () => {
        const { ExtensionParent } = ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs");
        const { extensionStorageSession } = ChromeUtils.importESModule("resource://gre/modules/ExtensionStorage.sys.mjs");
        const holder = extensionStorageSession.get(ExtensionParent.GlobalManager.getExtension("${EXTENSION_ID}"), ["${STATE_KEY}"])["${STATE_KEY}"];
        const state = holder?.deserialize ? holder.deserialize(globalThis, true) : holder;
        return JSON.stringify(state?.surfaces?.[${P}?.browserId] ?? null);
      })()`),
    );
  const popup_mode = async () => (await popup_entry())?.mode ?? "normal";
  const popup_badge = () => in_popup(MODE_LABEL);
  // The module's which-key list over the page, in the browser window's own document.
  const chrome_list = () => chrome(`(async () => { const host = ${W}.document.querySelector(".desertfox-whichkey-host"); return host?.parentNode ? [...host.openOrClosedShadowRoot.children].map((node) => node.textContent).join(" ") : ""; })()`);
  const bar_mode = () => chrome(`(async () => { const bar = ${W}.document.getElementById("desertfox-statusbar"); return bar?.hasAttribute("data-on") ? (bar.querySelector(".dfx-mode")?.textContent ?? "") : null; })()`);
  const mode_is = (mode) => poll_until(`${mode} mode in the popup`, async () => new RegExp(mode, "i").test(String(await popup_mode())), { timeout_ms: 5000 });
  const popup_scroll = () => in_popup(`(win) => win.scrollY`);
  const tab_scroll = () => in_selected_page(`(win) => win.scrollY`);
  const popup_text = async () => (await in_popup(SHOWN_TEXT)) ?? "";
  const tab_text = async () => (await in_selected_page(SHOWN_TEXT)) ?? "";
  const popup_marks = async () => (await in_popup(MARKS)) ?? [];
  const tab_count = () => chrome(`(async () => ${W}.gBrowser.tabs.length)()`);
  // A capital's Shift is the page's own key.
  const page_keys = async () => String(await in_popup(`(win) => win.document.documentElement.dataset.keys ?? ""`)).replaceAll("Shift", "");
  const popup_focused = () => chrome(`(async () => { const popup = ${P}; return !!popup && Services.focus.focusedElement === popup; })()`);
  const page_code_runs = () => poll_until("the page code to run in the popup", async () => ((await listeners()) ?? 0) > 0, { timeout_ms: 8000 });
  const live_surfaces = async () => Object.values((await session_value(SURFACES_KEY)) ?? {}).filter((row) => row.document_id !== undefined).length;
  const no_line = async (what) => {
    const lines = await chrome(`(async () => { const panel = ${W}.document.getElementById("desertfox-cmdline-panel"); return panel && panel.state !== "closed" ? panel.state : ""; })()`);
    expect(lines === "", `${what} drew a line`);
  };

  const in_fixture = (code) => evaluate_in_background(rdp, FIXTURE_ID, code);
  const set_popup_page = (file) => in_fixture(`(async () => { await browser.browserAction.setPopup({ popup: browser.runtime.getURL(${JSON.stringify(file)}) }); return true; })()`);
  const close_popup = () => chrome(`(async () => { for (const panel of ${W}.document.querySelectorAll("panel")) if (panel.state !== "closed" && panel.querySelector('browser[webextension-view-type="popup"]')) panel.hidePopup(); })()`);
  const closed = (what) => poll_until(`${what} to close the popup`, async () => (await popup_state()) === "closed", { timeout_ms: 5000 });
  const stays_open = async (what) => {
    await sleep(NO_EFFECT_MS);
    expect((await popup_state()) === "open", `${what} closed the popup`);
  };
  async function open_popup({ code = true } = {}) {
    await chrome(`(async () => ${W}.focus())()`);
    await in_fixture(`browser.browserAction.openPopup().then(() => true)`);
    await poll_until("the popup to open and load", async () => (await in_popup(`(win) => win.document.readyState + " " + win.location.protocol`)) === "complete moz-extension:", { timeout_ms: 8000 });
    if (!code) return;
    await page_code_runs();
    await poll_until("the popup to hold the focus", popup_focused, { timeout_ms: 3000 });
    await in_popup(`(win) => { win.document.activeElement?.blur?.(); win.focus(); win.getSelection().removeAllRanges(); delete win.document.documentElement.dataset.keys; return true; }`);
    // The mode of a popup that reported none reads as normal, so the key test build's ready mark is what says the page code has read its keys.
    await poll_until("the page code to be ready in the popup", async () => (await in_popup(`(win) => win.document.documentElement.hasAttribute("data-desertfox-tree-read-ms")`)) === true, { timeout_ms: 5000 });
    await poll_until("the popup's row to be live", async () => (await live_surfaces()) >= 1, { timeout_ms: 5000 });
    await wait_takes_keys();
  }
  // Firefox loses a key that arrives soon after a popup's content loads, also with the module off (3-flake-probe.md). This presses F4, a key that does nothing in a popup, until the popup's window hears it, as `wait_takes_keys` does for a tab.
  async function wait_takes_keys() {
    await in_popup(`(win) => { win.__heard = false; win.addEventListener("keydown", (event) => event.key === "F4" && (win.__heard = true), true); return true; }`);
    const until = Date.now() + 5000;
    while (Date.now() < until) {
      await press_keys("-k", "F4");
      await sleep(200);
      if ((await in_popup(`(win) => win.__heard`)) === true) return void (await in_popup(`(win) => { delete win.document.documentElement.dataset.keys; return true; }`));
    }
    expect(false, "the popup took no key within 5 s of its page code");
  }
  // Each case starts from one web tab with no popup, and leaves none for the next.
  const popup_case = (name, body) =>
    run_case(name, async () => {
      try {
        await body();
      } finally {
        await close_popup();
        await chrome(`(async () => { const w = ${W}; w.document.getElementById("desertfox-cmdline-panel")?.hidePopup?.(); w.gBrowser.selectedTab = w.gBrowser.tabs[0]; for (const tab of [...w.gBrowser.tabs].slice(1)) w.gBrowser.removeTab(tab); w.gBrowser.selectedBrowser.focus(); })()`);
      }
    });
  const start = async (id) => {
    await home(id);
    await open_popup();
  };
  async function pick_hint_at(selector, keys) {
    await press_keys(...keys);
    await poll_until("hint labels in the popup", async () => (await hint_labels()).length > 0, { timeout_ms: 5000 });
    const labels = await hint_labels();
    const target = await in_popup(`(win) => { const box = win.document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: box.left, y: box.top }; }`);
    const nearest = labels.reduce((best, label) => (Math.hypot(label.x - target.x, label.y - target.y) < Math.hypot(best.x - target.x, best.y - target.y) ? label : best));
    await press_keys(nearest.text);
  }
  const addons_setting = async (on) => {
    await run_line(`:set browser_module_addons ${on}`);
    await poll_until(`the config snapshot with the setting ${on}`, async () => (await session_value(CONFIG_SNAPSHOT_KEY))?.value?.settings?.browser_module_addons === on, { timeout_ms: 8000 });
  };

  await setup("turn the module on, install the fixture add-on and show the popup page", async () => {
    await steps.turn_on_module();
    await install_temporary_addon(rdp, join(import.meta.dirname, "fixtures", "addon_pages"));
    on_teardown(() => chrome(`(async () => { const { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs"); await (await AddonManager.getAddonByID("${FIXTURE_ID}"))?.uninstall(); })()`));
    on_teardown(close_popup);
    await set_popup_page("popup.html");
    await poll_until("the config snapshot to name the popup", async () => (await session_value(CONFIG_SNAPSHOT_KEY))?.surfaces?.includes("popup") === true, { timeout_ms: 8000 });
  });

  await popup_case("the popup's own keys work there: scroll, a hint pick, gg, and the popup's page sees none of them, nor the tab", async () => {
    await start("pp_keys");
    expect((await ignorekeys()).length === 1, `the popup's panel ignores keys: ${await ignorekeys()}`);
    const before = await tab_scroll();
    await press_keys("j");
    await poll_until("j to scroll the popup", async () => (await popup_scroll()) > 0, { timeout_ms: 3000 });
    expect((await tab_scroll()) === before, "j scrolled the tab");
    await press_keys("g", "g");
    await poll_until("gg to scroll back", async () => (await popup_scroll()) === 0, { timeout_ms: 3000 });
    await pick_hint_at("#copy", ["f"]);
    await poll_until("the popup's Copy button to run", async () => (await in_popup(`(win) => win.document.documentElement.dataset.copied`)) === "yes", { timeout_ms: 3000 });
    await mode_is("normal");
    expect((await popup_state()) === "open", "the pick closed the popup");
    expect((await page_keys()) === "", `the popup's page saw ${await page_keys()}`);
  });

  await popup_case("the popup draws no badge and no list: the status bar shows its mode and the which-key over the page lists its keys", async () => {
    await start("pp_badge");
    await poll_until("the bar to show NORMAL", async () => (await bar_mode()) === "NORMAL", { timeout_ms: 8000 });
    await press_keys("i");
    await mode_is("insert");
    await poll_until("the bar to show the popup's INSERT", async () => (await bar_mode()) === "INSERT", { timeout_ms: 5000 });
    expect((await popup_badge()) === "", `the popup drew a badge: ${await popup_badge()}`);
    await press_keys("-k", "Escape");
    await mode_is("normal");
    await stays_open("the Escape that ended insert");
    await press_keys("g");
    await poll_until("the list of g over the page", async () => /Focus input/.test(await chrome_list()), { timeout_ms: 5000 });
    expect((await in_popup(`(win) => [...win.document.documentElement.children].map((child) => child.getAttribute("data-desertfox-whichkey")).find(Boolean) ?? ""`)) === "", "the popup drew a list");
    // A half-typed key is no mode that Escape ends in a popup (the Escape rule above), so this Escape closes the popup and the list goes with it.
    await press_keys("-k", "Escape");
    await closed("the Escape after a half-typed g");
    await poll_until("the list to go with the popup", async () => (await chrome_list()) === "", { timeout_ms: 3000 });
  });

  await popup_case("caret and visual mode in the popup show no list of keys over the page, and normal mode does", async () => {
    await start("pp_modes_list");
    await press_keys("v");
    await mode_is("caret");
    await press_keys("g");
    await sleep(NO_EFFECT_MS + 600);
    expect((await chrome_list()) === "", `caret mode listed ${await chrome_list()}`);
    await press_keys("-k", "Escape");
    await press_keys("v", "v");
    await mode_is("visual");
    await press_keys("g");
    await sleep(NO_EFFECT_MS + 600);
    expect((await chrome_list()) === "", `visual mode listed ${await chrome_list()}`);
    await press_keys("-k", "Escape");
    await press_keys("-k", "Escape");
    await mode_is("normal");
    await press_keys("g");
    await poll_until("the list of g in normal mode", async () => /Focus input/.test(await chrome_list()), { timeout_ms: 5000 });
  });

  await popup_case("a key outside the popup's set does nothing: no notice, no line, no tab opened or closed, no walk, and the popup's page does not see it", async () => {
    await home("pp_dead");
    await chrome(`(async () => { const w = ${W}; w.gBrowser.addTrustedTab(w.gBrowser.selectedBrowser.currentURI.spec.replace(/id=[^&]*/, "id=pp_dead_b")); })()`);
    await poll_until("the second tab to load", () => chrome(`(async () => !${W}.gBrowser.tabs.at(-1).linkedBrowser.webProgress.isLoadingDocument)()`), { timeout_ms: 8000 });
    await open_popup();
    const tab_before = await tab_text();
    const dead = [["d", "d"], ["z", "i"], ["b", "f"], [":"], ["o"], ["y", "y"], ["J"], ["g", "t"], ["e", "e"], [",", "e"], ["3", "d", "d"], ["q", "a"], [";", "c"]];
    for (const keys of dead) {
      await press_keys(...keys);
      await sleep(120);
      expect((await popup_state()) === "open", `${keys.join("")} closed the popup`);
      expect((await hint_labels()).length === 0, `${keys.join("")} drew hints in the popup`);
    }
    await sleep(NO_EFFECT_MS);
    await no_line("a dead key");
    expect((await tab_count()) === 2 && (await chrome(`(async () => ${W}.gBrowser.tabContainer.selectedIndex)()`)) === 0, "a tab opened, closed or took the selection");
    expect((await tab_text()) === tab_before, `the tab shows ${await tab_text()}`);
    expect(!/does not work|did not run|Needs|refused/i.test(await popup_text()), `the popup shows ${await popup_text()}`);
    expect((await page_keys()) === "", `the popup's page saw ${await page_keys()}`);
    await mode_is("normal");
    await press_keys("j");
    await poll_until("j to scroll the popup after them", async () => (await popup_scroll()) > 0, { timeout_ms: 3000 });
  });

  await popup_case("Escape in the popup: the first ends a hint, insert, caret or visual mode and the next closes the popup; with no mode on, in ignore mode and on a half-typed key the first closes it", async () => {
    await home("pp_escape");
    const modes = [
      ["hint mode", async () => {
        await press_keys("f");
        await poll_until("hint labels in the popup", async () => (await hint_labels()).length > 0, { timeout_ms: 5000 });
      }],
      ["insert mode", async () => {
        await press_keys("i");
        await mode_is("insert");
      }],
      ["a field's insert mode", async () => {
        await press_keys("g", "i");
        await mode_is("insert");
      }],
      ["visual mode", async () => {
        await press_keys("v");
        await mode_is("caret");
        await press_keys("v");
        await mode_is("visual");
      }],
    ];
    for (const [what, enter] of modes) {
      await open_popup();
      await enter();
      await press_keys("-k", "Escape");
      await stays_open(`the Escape that ends ${what}`);
      expect((await hint_labels()).length === 0, `the Escape left the hints of ${what}`);
      await press_keys("-k", "Escape");
      // From visual mode the first Escape steps back to caret mode, which the next one ends.
      if (what === "visual mode" && (await popup_state()) === "open") {
        await mode_is("normal");
        await press_keys("-k", "Escape");
      }
      await closed(`the Escape after ${what}`);
    }
    for (const [what, enter] of [["normal mode", async () => {}], ["ignore mode", async () => { await press_keys("-M", "shift", "-k", "Escape", "-m", "shift"); await mode_is("ignore"); }], ["a half-typed g", () => press_keys("g")]]) {
      await open_popup();
      await enter();
      await press_keys("-k", "Escape");
      await closed(`Escape in ${what}`);
    }
  });

  await popup_case("an add-on that stops Escape before DesertFox hears it gets a popup that closes, also with a mode on", async () => {
    await start("pp_stop");
    await in_popup(`(win) => { win.document.documentElement.dataset.stopEscape = "yes"; return true; }`);
    await press_keys("i");
    await mode_is("insert");
    await press_keys("-k", "Escape");
    await closed("an Escape the add-on stopped");
  });

  await popup_case("/ in the popup searches the popup from the line over the page, which keeps the popup open, and the next Escape closes the popup", async () => {
    await start("pp_find");
    await press_keys("/");
    const shown = await line.wait_open("/ in the popup");
    expect(shown.state === "open" && (await popup_state()) === "open", "the find line closed the popup");
    // Two matches, so the find step after Enter and `n` each move the current one.
    // The harness's type_in_line reads the tab page's line, not the module's line over the page. `wait_open` proved that keys arrive, and `line_holds` waits for the text.
    await press_keys("popupword");
    await line.line_holds("popupword");
    await poll_until("the popup to mark what the line holds", async () => (await popup_marks()).filter((text) => text === "popupword").length >= 2, { timeout_ms: 5000 });
    expect((await popup_state()) === "open", "the find step closed the popup");
    expect(((await in_selected_page(MARKS)) ?? []).length === 0, "the tab holds marks");
    await press_keys("-k", "Return");
    await poll_until("Enter to close the line", async () => (await line.state()).state !== "open", { timeout_ms: 5000 });
    await stays_open("Enter in the find line");
    await poll_until("the popup to hold the focus after Enter", popup_focused, { timeout_ms: 5000 });
    expect((await popup_marks()).includes("popupword"), "Enter dropped the marks");
    const current_top = () => in_popup(`(win) => { let top = null; Components.utils.waiveXrays(win).CSS.highlights.get("oasis-find-current")?.forEach((range) => (top = Math.round(range.getBoundingClientRect().top))); return top; }`);
    const first_top = await current_top();
    await press_keys("n");
    await poll_until("n to move the current match in the popup", async () => { const top = await current_top(); return top !== null && top !== first_top; }, { timeout_ms: 5000 });
    await mode_is("normal");
    await press_keys("-k", "Escape");
    await closed("the Escape after a search");
  });

  await popup_case("the popup closing mid-key, with the find line open and while the line opens leaves no hold, and the next popup takes its keys", async () => {
    await start("pp_ends");
    await press_keys("g");
    await close_popup();
    await open_popup();
    await press_keys("j");
    await poll_until("j to scroll the next popup after a half-typed g", async () => (await popup_scroll()) > 0, { timeout_ms: 3000 });
    await press_keys("/");
    await line.wait_open("/ before the popup closes");
    await close_popup();
    await press_keys("-k", "Escape");
    await poll_until("the line to close", async () => (await line.state()).state !== "open", { timeout_ms: 5000 });
    await open_popup();
    await press_keys("j");
    await poll_until("j to scroll the popup after a closed find", async () => (await popup_scroll()) > 0, { timeout_ms: 3000 });
    // The popup goes in the same task as the key that asks for the line.
    await chrome(`(async () => { const w = ${W}; const panel = ${P}.closest("panel"); w.addEventListener("keydown", (event) => event.key === "/" && setTimeout(() => panel.hidePopup(), 0), { capture: true, once: true }); })()`);
    await press_keys("/");
    await closed("the popup that hid while the line opened");
    await sleep(NO_EFFECT_MS);
    await chrome(`(async () => ${W}.document.getElementById("desertfox-cmdline-panel")?.hidePopup?.())()`);
    await open_popup();
    await press_keys("j");
    await poll_until("j to scroll the popup after a line that opened late", async () => (await popup_scroll()) > 0, { timeout_ms: 3000 });
    await poll_until("one live row", async () => (await live_surfaces()) <= 1, { timeout_ms: 5000 });
  });

  await popup_case("F and ;B do nothing in the popup: no hints, no tab, no notice, and the popup stays open", async () => {
    await start("pp_background");
    const tabs_before = await tab_count();
    for (const keys of [["F"], [";", "B"]]) {
      await press_keys(...keys);
      await sleep(NO_EFFECT_MS);
      expect((await hint_labels()).length === 0, `${keys.join("")} drew hints in the popup`);
      expect((await tab_count()) === tabs_before, `${keys.join("")} opened a tab`);
      expect((await popup_state()) === "open", `${keys.join("")} closed the popup`);
      expect(!/does not work|did not run|Needs|refused/i.test(await popup_text()), `${keys.join("")} showed ${await popup_text()}`);
    }
    await mode_is("normal");
    await press_keys("j");
    await poll_until("j to scroll the popup after them", async () => (await popup_scroll()) > 0, { timeout_ms: 3000 });
  });

  await popup_case("34 opens of the popup leave at most one live row, and j still works", async () => {
    await home("pp_many");
    for (let open = 0; open < 34; open++) {
      await open_popup({ code: open % 11 === 0 });
      await close_popup();
      await closed(`close ${open}`);
    }
    await open_popup();
    await poll_until("one live row", async () => (await live_surfaces()) <= 1, { timeout_ms: 5000 });
    await press_keys("j");
    await poll_until("j to scroll the popup", async () => (await popup_scroll()) > 0, { timeout_ms: 3000 });
  });

  await popup_case("the add-on's reload and the setting off take the page code out of the open popup and give its panel back Firefox's Escape", async () => {
    await start("pp_off");
    await chrome(`(async () => { const { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs"); await (await AddonManager.getAddonByID("${FIXTURE_ID}")).reload(); })()`);
    await poll_until("the reload to end the popup's page code", async () => (await popup_state()) === "closed" || ((await listeners()) ?? 0) === 0, { timeout_ms: 8000 });
    await poll_until("the reloaded add-on to answer", async () => (await in_fixture(`(async () => true)()`).catch(() => false)) === true, { timeout_ms: 8000 });
    await set_popup_page("popup.html");
    await close_popup();
    await open_popup();
    await press_keys("j");
    await poll_until("j to scroll the popup after the reload", async () => (await popup_scroll()) > 0, { timeout_ms: 3000 });
    on_teardown(() => addons_setting(true));
    // A popup has no : line, so the line opens from the page. The popup stays open while the page holds the focus.
    await chrome(`(async () => ${W}.gBrowser.selectedBrowser.focus())()`);
    await addons_setting(false);
    await poll_until("the setting off to take the page code out", async () => (await listeners()) === 0, { timeout_ms: 8000 });
    expect((await ignorekeys()).length === 0, `a panel still ignores keys: ${await ignorekeys()}`);
    await chrome(`(async () => ${P}.focus())()`);
    await poll_until("the popup to hold the focus again", popup_focused, { timeout_ms: 3000 });
    await press_keys("j");
    await poll_until("the popup's page to get j", async () => (await page_keys()).includes("j"), { timeout_ms: 3000 });
    await press_keys("-k", "Escape");
    await closed("Firefox's own Escape");
    await addons_setting(true);
    await open_popup();
  });
}
