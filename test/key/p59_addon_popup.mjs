// DesertFox's own page code in the toolbar popup of another add-on, which the browser module runs there (browser_module/desertfox-locked-pages.js) while the setting browser_module_addons is on.
// The popup's own keys: scroll, a hint pick and gg run in the popup, and neither the popup's page nor the tab sees them. Escape ends a mode and the next one closes the popup.
import { join } from "node:path";
import { evaluate_in_background, evaluate_in_browsing_context, install_temporary_addon } from "./rdp.mjs";
import { module_steps, NO_EFFECT_MS, with_large_keymap } from "./browser_module_steps.mjs";
import { FIELD_KINDS, vim_steps } from "./addon_vim_steps.mjs";

export const areas = ["hints", "caret", "find", "bundles", "ui", "module", "cmdline", "tabs", "scroll", "vim"];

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

export async function run_cases(context) {
  const { run_case, setup, expect, poll_until, press_keys, sleep, on_teardown, rdp, run_line } = context;
  const steps = module_steps(context);
  const { chrome, in_selected_page, home, session_value } = steps;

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
  const closed = (what) => poll_until(`${what} to close the popup`, async () => (await popup_state()) === "closed", { timeout_ms: 5000 });
  const stays_open = async (what) => {
    await sleep(NO_EFFECT_MS);
    expect((await popup_state()) === "open", `${what} closed the popup`);
  };
  const mode_is = (mode) => poll_until(`${mode} mode in the popup`, async () => new RegExp(mode, "i").test(String(await popup_mode())), { timeout_ms: 5000 });
  const popup_scroll = () => in_popup(`(win) => win.scrollY`);
  const tab_scroll = () => in_selected_page(`(win) => win.scrollY`);
  // A capital's Shift is the page's own key.
  const page_keys = async () => String(await in_popup(`(win) => win.document.documentElement.dataset.keys ?? ""`)).replaceAll("Shift", "");
  const popup_focused = () => chrome(`(async () => { const popup = ${P}; return !!popup && Services.focus.focusedElement === popup; })()`);
  const page_code_runs = () => poll_until("the page code to run in the popup", async () => ((await listeners()) ?? 0) > 0, { timeout_ms: 8000 });
  const live_surfaces = async () => Object.values((await session_value(SURFACES_KEY)) ?? {}).filter((row) => row.document_id !== undefined).length;
  const in_fixture = (code) => evaluate_in_background(rdp, FIXTURE_ID, code);
  const set_popup_page = (file) => in_fixture(`(async () => { await browser.browserAction.setPopup({ popup: browser.runtime.getURL(${JSON.stringify(file)}) }); return true; })()`);
  const close_popup = () => chrome(`(async () => { for (const panel of ${W}.document.querySelectorAll("panel")) if (panel.state !== "closed" && panel.querySelector('browser[webextension-view-type="popup"]')) panel.hidePopup(); })()`);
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
  // Firefox can drop a key that arrives right after a popup loads, with the module off too. This presses F4, a key that does nothing in a popup, until the popup's window hears it, as `wait_takes_keys` does for a tab.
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

  // The extension sends the keymap gzipped. As plain JSON this one is over the 512 KB cap, which once dropped it and left the popup with no DesertFox keys.
  await popup_case("with a keymap over the snapshot cap as plain JSON, j scrolls the popup", async () => {
    await home("pp_large_keymap");
    await with_large_keymap(context, async () => {
      try {
        await open_popup();
        await press_keys("j");
        await poll_until("j to scroll the popup", async () => (await popup_scroll()) > 0, { timeout_ms: 3000 });
      } finally {
        // The config goes back through a key on the tab, which the open popup would take.
        await close_popup();
      }
    });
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

  // ---- Vim mode in the popup's own text boxes.
  const vim = vim_steps(context, {
    in_page: in_popup,
    mode_is: (mode) => poll_until(`exactly ${mode} mode in the popup`, async () => (await popup_mode()) === mode, { timeout_ms: 5000 }).catch(async (error) => { throw new Error(`${error.message}, it is ${await popup_mode()}`); }),
    mode_text: popup_mode,
    is_open: async () => (await popup_state()) === "open",
    refocus: () => in_popup(`(win) => { win.focus(); return true; }`),
  });
  const popup_origin = () => in_popup(`(win) => win.location.origin`);

  await popup_case("vim mode edits the popup's text area, text box and rich text box: dw, x, i then Escape, u, <C-r>, visual, yy then p, the dot and cw; no Escape of the mode closes the popup; the bar says each part", async () => {
    await start("pp_vim");
    const origin = await popup_origin();
    for (const kind of FIELD_KINDS) {
      await vim.edit_in(kind);
      await vim.yank_and_put_in(kind, origin);
      await vim.repeat_and_change_in(kind);
    }
    await vim.labels_in(FIELD_KINDS[0]);
    expect((await page_keys()).replaceAll("Alt", "").replaceAll("Control", "") === "", `the popup's page saw ${await page_keys()}`);
    expect((await popup_state()) === "open", "a key closed the popup");
  });

  await popup_case("vim mode in the popup's email field shows one caret: the browser's hides while the mode draws its own, and comes back when the mode ends", async () => {
    await start("pp_vim_caret");
    await vim.field_caret_in();
    expect((await popup_state()) === "open", "the Escape out of vim mode closed the popup");
  });

  await popup_case("the text yanked in the popup is read by no web page, and the popup's p gives the newest yank", async () => {
    await home("pp_vim_register");
    await vim.set_shared_register("web text");
    await open_popup();
    await vim.focus_field("ta", "alpha beta gamma");
    await press_keys(...vim.ALT_N);
    await vim.mode_is("vim");
    await press_keys("p");
    await vim.text_is("ta", "aweb textlpha beta gamma", "p of the web page's yank");
    await press_keys("0", "y", "y");
    await poll_until("the popup's own yank", async () => Object.keys((await vim.addon_registers())["desertfox_addon_unnamed_registers"] ?? {}).length === 1, { timeout_ms: 4000 });
    const web = await context.in_active_tab(`browser.runtime.sendMessage({ type: "register_read", name: '"' })`);
    expect(JSON.stringify(web?.text ?? null) === JSON.stringify("web text"), `a web page read ${JSON.stringify(web)}`);
    await press_keys("0", "p");
    await poll_until("p to put the popup's own yank", async () => (await vim.text_of("ta")).split("\n").length === 2, { timeout_ms: 4000 });
  });

  await popup_case("with vim_on_escape on, Escape enters VIM [N], i and Escape go to VIM [I] and back, the next Escape ends the mode, and only the one after closes the popup", async () => {
    await home("pp_vim_escape");
    await run_line(":set vim_on_escape true");
    try {
      await open_popup();
      await vim.focus_field("ta", "alpha beta gamma");
      // A field that vim mode takes reads VIM [I] at once once the setting has reached the page, and Escape enters the mode only from then on.
      await vim.mode_is("vim_insert");
      await press_keys("-k", "Escape");
      await vim.mode_is("vim");
      await stays_open("the Escape into VIM [N]");
      await press_keys("i");
      await vim.mode_is("vim_insert");
      await press_keys("Z");
      await vim.text_is("ta", "Zalpha beta gamma", "Z");
      await press_keys("-k", "Escape");
      await vim.mode_is("vim");
      await stays_open("the Escape out of VIM [I]");
      await press_keys("u");
      await vim.text_is("ta", "alpha beta gamma", "u");
      await press_keys("-k", "Escape");
      await vim.mode_is("normal");
      await stays_open("the Escape out of VIM [N]");
      await press_keys("-k", "Escape");
      await closed("the Escape with no mode on");
    } finally {
      await close_popup();
      await chrome(`(async () => ${W}.gBrowser.selectedBrowser.focus())()`);
      await run_line(":set vim_on_escape false");
    }
  });
}
