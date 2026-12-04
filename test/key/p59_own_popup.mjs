// DesertFox's own page code in its own toolbar popup, which the browser module runs there (browser_module/desertfox-locked-pages.js) while the setting browser_module_addons is on.
// The popup takes the popup key set: hints draw over its rows, a hint pick runs the row's action, Escape ends hint mode and keeps the popup, and `:` does nothing.
import { evaluate_in_background, evaluate_in_browsing_context } from "./rdp.mjs";
import { module_steps, NO_EFFECT_MS } from "./browser_module_steps.mjs";

export const areas = ["hints", "module", "bundles"];

const W = `Services.wm.getMostRecentWindow("navigator:browser")`;
const EXTENSION_ID = "desertfox@uhs-robert";
// The popup's <browser>, once its panel is open.
const P = `[...${W}.document.querySelectorAll('browser[webextension-view-type="popup"]')].find((one) => one.closest("panel")?.state === "open" && one.closest("panel")?.id !== "desertfox-cmdline-panel")`;
// LAYERS.hints in src/shared/layers.ts, which the test cannot import.
const HINTS_LAYER = 2147483647 - 4;
const HINT_LABELS = `(win) => {
  const host = [...win.document.documentElement.children].find((child) => child.getAttribute("data-desertfox-layer") === "${HINTS_LAYER}");
  const root = host?.openOrClosedShadowRoot;
  return root ? [...root.querySelectorAll(".desertfox-hint")].map((label) => { const box = label.getBoundingClientRect(); return { text: label.textContent, x: box.left, y: box.top }; }) : [];
}`;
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
  const { run_case, setup, expect, poll_until, press_keys, sleep, on_teardown, rdp } = context;
  const steps = module_steps(context);
  const { chrome, home } = steps;

  const in_popup = async (code) => {
    const where = await chrome(`(async () => { const context = ${P}?.browsingContext; return context?.currentWindowGlobal ? { context_id: context.id, pid: context.currentWindowGlobal.domProcess?.osPid ?? null } : null; })()`);
    if (!where?.pid) return null;
    return evaluate_in_browsing_context(rdp, where, code);
  };
  const popup_state = () => chrome(`(async () => [...${W}.document.querySelectorAll('browser[webextension-view-type="popup"]')].map((one) => one.closest("panel")).find((panel) => panel && panel.state !== "closed")?.state ?? "closed")()`);
  const hint_labels = async () => (await in_popup(HINT_LABELS)) ?? [];
  const close_popup = () => chrome(`(async () => { for (const panel of ${W}.document.querySelectorAll("panel")) if (panel.state !== "closed" && panel.querySelector('browser[webextension-view-type="popup"]')) panel.hidePopup(); })()`);
  const open_own_popup = async () => {
    await chrome(`(async () => ${W}.focus())()`);
    await evaluate_in_background(rdp, EXTENSION_ID, `browser.browserAction.openPopup().then(() => true)`);
    await poll_until("the popup to open and load", async () => (await in_popup(`(win) => win.document.readyState + " " + win.location.pathname.split("/").pop()`)) === "complete popup.html", { timeout_ms: 8000 });
    await poll_until("the page code to run in the popup", async () => ((await in_popup(PAGE_CODE_LISTENERS)) ?? 0) > 0, { timeout_ms: 8000 });
    await poll_until("the page code to be ready in the popup", async () => (await in_popup(`(win) => win.document.documentElement.hasAttribute("data-desertfox-tree-read-ms")`)) === true, { timeout_ms: 5000 });
  };
  // Firefox can drop a key that arrives right after a popup loads, so F4, a key that does nothing there, is pressed until the popup hears it.
  const wait_takes_keys = async () => {
    await in_popup(`(win) => { win.__heard = false; win.addEventListener("keydown", (event) => event.key === "F4" && (win.__heard = true), true); return true; }`);
    const until = Date.now() + 5000;
    while (Date.now() < until) {
      await press_keys("-k", "F4");
      await sleep(200);
      if ((await in_popup(`(win) => win.__heard`)) === true) return;
    }
    expect(false, "the popup took no key within 5 s of its page code");
  };
  const popup_case = (name, body) =>
    run_case(name, async () => {
      try {
        await body();
      } finally {
        await close_popup();
        await chrome(`(async () => { const w = ${W}; w.document.getElementById("desertfox-cmdline-panel")?.hidePopup?.(); w.gBrowser.selectedTab = w.gBrowser.tabs[0]; for (const tab of [...w.gBrowser.tabs].slice(1)) w.gBrowser.removeTab(tab); w.gBrowser.selectedBrowser.focus(); })()`);
      }
    });

  await setup("turn the module on", async () => {
    await steps.turn_on_module();
    on_teardown(close_popup);
    await poll_until("the config snapshot to name the popup", async () => (await steps.session_value("desertfox_browser_module_snapshot_config"))?.surfaces?.includes("popup") === true, { timeout_ms: 8000 });
  });

  await popup_case("f in DesertFox's own popup draws hints over its rows, and the popup stays open", async () => {
    await home("own_popup_hints");
    await open_own_popup();
    await wait_takes_keys();
    await press_keys("f");
    await poll_until("hint labels in the popup", async () => (await hint_labels()).length > 0, { timeout_ms: 5000 });
    const rows = await in_popup(`(win) => win.document.querySelectorAll("#desertfox-popup button, #desertfox-popup a").length`);
    expect((await hint_labels()).length >= 1 && rows >= 1, `${(await hint_labels()).length} labels for ${rows} rows`);
    expect((await popup_state()) === "open", "f closed the popup");
  });

  await popup_case("a hint pick in DesertFox's own popup runs the row's action: the Keys row opens the commands page in a tab", async () => {
    await home("own_popup_pick");
    await open_own_popup();
    await wait_takes_keys();
    const tabs_before = await chrome(`(async () => ${W}.gBrowser.tabs.length)()`);
    await press_keys("f");
    await poll_until("hint labels in the popup", async () => (await hint_labels()).length > 0, { timeout_ms: 5000 });
    const target = await in_popup(`(win) => { const box = win.document.querySelector('button[data-focus-key="keys"]').getBoundingClientRect(); return { x: box.left, y: box.top }; }`);
    const labels = await hint_labels();
    const nearest = labels.reduce((best, label) => (Math.hypot(label.x - target.x, label.y - target.y) < Math.hypot(best.x - target.x, best.y - target.y) ? label : best));
    await press_keys(nearest.text);
    await poll_until("the pick to open a tab", async () => (await chrome(`(async () => ${W}.gBrowser.tabs.length)()`)) === tabs_before + 1, { timeout_ms: 5000 });
    const url = await chrome(`(async () => ${W}.gBrowser.selectedBrowser.currentURI.spec)()`);
    expect(/^moz-extension:\/\/.*\/home\.html#\/commands$/.test(url), `the pick opened ${url}`);
  });

  await popup_case("Escape ends hint mode and keeps the popup, the next Escape closes it, and `:` opens no line", async () => {
    await home("own_popup_escape");
    await open_own_popup();
    await wait_takes_keys();
    await press_keys("f");
    await poll_until("hint labels in the popup", async () => (await hint_labels()).length > 0, { timeout_ms: 5000 });
    await press_keys("-k", "Escape");
    await poll_until("the hints to go", async () => (await hint_labels()).length === 0, { timeout_ms: 3000 });
    await sleep(NO_EFFECT_MS);
    expect((await popup_state()) === "open", "the Escape that ended hints closed the popup");
    await press_keys(":");
    await sleep(NO_EFFECT_MS);
    const line = await chrome(`(async () => { const panel = ${W}.document.getElementById("desertfox-cmdline-panel"); return panel && panel.state !== "closed" ? panel.state : ""; })()`);
    expect(line === "", `: opened the line (${line})`);
    await press_keys("-k", "Escape");
    await poll_until("the next Escape to close the popup", async () => (await popup_state()) === "closed", { timeout_ms: 5000 });
  });
}
