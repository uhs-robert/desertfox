// Item mode on a host of Firefox's restricted list (browser_module/sources/item_frame.js), where no content script runs: offline, with a test host that network.dns.localDomains points at a server of this piece, added to extensions.webextensions.restrictedDomains in the test Firefox only.
// I starts ITEM at once on a lone card list, j k 3j gg G move the box drawn in the window, Enter on a row's link goes, Space on a toggle marks it and only the user's own Enter clicks it, v j o marks a range and Escape ends it, Ctrl+Enter opens a background tab, and the page navigating ends the mode.
// On a page with a card list and an ARIA listbox, I labels both and a pick starts the mode on the one picked.
// With KEY_TEST_NETWORK=1 it also starts ITEM on a real addons.mozilla.org search page and moves the box. It never presses a control there.
import { createServer } from "node:http";
import { module_steps, NO_EFFECT_MS } from "./browser_module_steps.mjs";

export const areas = ["keys", "ui"];

const W = `Services.wm.getMostRecentWindow("navigator:browser")`;
const HOST = "restricted-item.desertfox.test";
const RESTRICTED_PREF = "extensions.webextensions.restrictedDomains";
const TEST_PREFS = [RESTRICTED_PREF, "network.dns.localDomains", "dom.security.https_first"];
// The grant's dwell of the module, with a margin.
const DWELL_MS = 700;
const AMO_SEARCH = "https://addons.mozilla.org/en-US/firefox/search/?q=tab";

// A card list as addons.mozilla.org draws its search results: rows 80 px apart, each with its link and a switch. Each switch tells the server when it is clicked.
const card = (index) => `<li style="height: 70px; margin-bottom: 10px; border: 1px solid #ccc"><a class="SearchResult-link" href="/other?row=${index}">Add-on ${index}</a> <button role="switch" aria-checked="false" data-row="${index}">on</button></li>`;
const cards = (count) => `<ul class="AddonsCard-list" style="list-style: none; margin: 0; padding: 0; width: 600px">${[...Array(count).keys()].map(card).join("")}</ul>`;
const page = (body) => `<!doctype html><html><head><meta charset="utf-8"><title>cards</title><style>body { margin: 20px; font: 16px sans-serif; }</style></head><body>${body}
<script>
const tell = (what) => navigator.sendBeacon("/event?" + what);
for (const button of document.querySelectorAll("[role=switch]")) button.addEventListener("click", () => tell("toggle" + button.dataset.row));
const nav = new URLSearchParams(location.search).get("nav");
// The timer starts only on the test's word, after ITEM is on, so a slow start cannot navigate first.
if (nav) addEventListener("message", (event) => event.data === "arm_nav" && setTimeout(() => { location.href = "/other?from=timer"; }, Number(nav)));
</script></body></html>`;
const LISTBOX = `<div role="listbox" style="position: absolute; left: 700px; top: 20px; width: 200px">${["one", "two", "three"].map((name) => `<div role="option" style="height: 30px">${name}</div>`).join("")}</div>`;
const OTHER = `<!doctype html><html><head><meta charset="utf-8"><title>other</title></head><body>other</body></html>`;

export async function run_cases(context) {
  const { run_case, setup, expect, poll_until, press_keys, sleep, on_teardown, in_background } = context;
  const steps = module_steps(context);
  const { chrome, open_tab, focus_page, close_selected_tab, in_selected_page, selected_spec } = steps;

  const events = [];
  const server = createServer((request, response) => {
    const url = new URL(request.url, "http://x");
    if (url.pathname === "/event") {
      events.push(url.search.slice(1));
      return response.writeHead(204).end();
    }
    const body = { "/cards": page(cards(12)), "/two": page(cards(4) + LISTBOX), "/other": OTHER }[url.pathname];
    response.writeHead(body ? 200 : 404, { "content-type": "text/html; charset=utf-8" }).end(body ?? "");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  on_teardown(() => new Promise((resolve) => server.close(resolve)));
  const origin = `http://${HOST}:${server.address().port}`;
  const count = (what) => events.filter((event) => event === what).length;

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
  // The top of the `index`th card in the window's pixels: its box in the page, scaled by the page's zoom and placed in the tab's area. Firefox's own numbers on both sides.
  async function card_top(index) {
    const where = await in_selected_page(`(win) => { const rect = win.document.querySelectorAll(".AddonsCard-list > li")[${index}]?.getBoundingClientRect(); return rect ? { top: rect.top, dpr: win.devicePixelRatio } : null; }`);
    if (!where) return null;
    return chrome(`(async () => { const w = ${W}; return Math.round(w.gBrowser.selectedBrowser.getBoundingClientRect().top + ${where.top} * ${where.dpr} / w.devicePixelRatio); })()`);
  }
  const box_on_card = (index) =>
    poll_until(`the box on card ${index}`, async () => {
      const [box, row] = [await box_top(), await card_top(index)];
      return box !== null && row !== null && Math.abs(box - row) <= 2;
    }, { timeout_ms: 5000 });
  const page_labels = () => chrome(`(async () => [...${W}.document.querySelectorAll(".desertfox-page-hints")].flatMap((host) => [...host.openOrClosedShadowRoot.querySelectorAll(".desertfox-hint")].map((node) => ({ text: node.textContent, left: Math.round(node.getBoundingClientRect().left) }))))()`);
  const marked = () => chrome(`(async () => [...${W}.document.querySelectorAll(".desertfox-page-hints")].some((host) => host.openOrClosedShadowRoot.querySelector(".desertfox-confirm")))()`);
  const tab_count = () => chrome(`(async () => ${W}.gBrowser.tabs.length)()`);

  const item_case = (name, body) =>
    run_case(name, async () => {
      try {
        await body();
      } finally {
        await press_keys("-k", "Escape", "-k", "Escape");
        await close_selected_tab();
      }
    });
  async function open_cards(path = "/cards") {
    await open_tab(`${origin}${path}`);
    await poll_until(`${path} to load`, () => in_selected_page(`(win) => win.document.readyState === "complete" && !!win.document.body`), { timeout_ms: 10000 });
    await focus_page();
  }
  async function start_item() {
    await press_keys("I");
    await poll_until("ITEM in the bar", mode_is("ITEM"), { timeout_ms: 8000 });
  }

  await setup("turn the module on and the bar, and point the test host at this piece's server as a restricted host", async () => {
    const saved = await chrome(`(async () => Object.fromEntries(${JSON.stringify(TEST_PREFS)}.map((name) => [name, Services.prefs.prefHasUserValue(name) ? Services.prefs.getPrefType(name) === Services.prefs.PREF_BOOL ? Services.prefs.getBoolPref(name) : Services.prefs.getStringPref(name) : null])))()`);
    on_teardown(() =>
      chrome(`(async () => {
        for (const [name, value] of Object.entries(${JSON.stringify(saved)})) {
          if (value === null) Services.prefs.clearUserPref(name);
          else if (typeof value === "boolean") Services.prefs.setBoolPref(name, value);
          else Services.prefs.setStringPref(name, value);
        }
      })()`),
    );
    await chrome(`(async () => {
      Services.prefs.setStringPref("network.dns.localDomains", "${HOST}");
      Services.prefs.setStringPref("${RESTRICTED_PREF}", Services.prefs.getStringPref("${RESTRICTED_PREF}", "") + ",${HOST}");
      Services.prefs.setBoolPref("dom.security.https_first", false);
    })()`);
    await steps.turn_on_module();
    await context.run_line(":set browser_bar true");
    on_teardown(async () => {
      await steps.wait_main_window_focus();
      await context.run_line(":unset browser_bar");
    });
    await poll_until("the state to say the extension answers page hints", async () => (await steps.session_value("desertfox_browser_module_state"))?.page_hints === true, { timeout_ms: 5000 });
  });

  await item_case("I starts ITEM at once on a lone card list, and j k 3j gg G move the box drawn in the window, never in the page", async () => {
    await open_cards();
    expect(await chrome(`(async () => WebExtensionPolicy.isRestrictedURI(Services.io.newURI("${origin}/cards")))()`), "the test host is not on Firefox's restricted list");
    await start_item();
    expect((await page_labels()).length === 0, "a lone list got a label");
    await box_on_card(0);
    await press_keys("j", "j");
    await box_on_card(2);
    await press_keys("k");
    await box_on_card(1);
    await press_keys("3", "j");
    await box_on_card(4);
    await press_keys("G");
    await box_on_card(11);
    await press_keys("g", "g");
    await box_on_card(0);
    expect((await in_selected_page(`(win) => win.document.querySelectorAll("[class*=desertfox], [style*=Highlight]").length`)) === 0, "the box went into the page's DOM");
    await context.take_shot("/tmp/desertfox-item-restricted.png");
    await press_keys("-k", "Escape");
    await poll_until("NORMAL in the bar", mode_is("NORMAL"), { timeout_ms: 5000 });
    expect((await box_top()) === null, "the box stayed after Escape");
  });

  await item_case("qa j j q records the keys on a restricted host, and @a moves the box the same way in a new ITEM", async () => {
    const register_a = () => in_background(`browser.storage.local.get("desertfox_register_a").then((items) => items.desertfox_register_a ?? null)`);
    on_teardown(() => in_background(`browser.storage.session.remove(["desertfox_macro_recording", "desertfox_private_macro_recording"])`));
    await in_background(`browser.storage.local.remove("desertfox_register_a")`);
    await open_cards();
    await start_item();
    await box_on_card(0);
    await press_keys("q", "a");
    await poll_until("the tree to ask for the module's keys", async () => (await steps.session_value("desertfox_browser_module_state"))?.tree?.records_keys === true, { timeout_ms: 5000 });
    await press_keys("j", "j");
    await box_on_card(2);
    await press_keys("q");
    await poll_until("the macro in register a", async () => Array.isArray(await register_a()), { timeout_ms: 5000 });
    const ids = (await register_a()).map((step) => step.id);
    expect(JSON.stringify(ids) === JSON.stringify(["page.item", "page.item"]), `the macro holds ${JSON.stringify(ids)}, not j j`);
    await press_keys("g", "g");
    await box_on_card(0);
    await press_keys("@", "a");
    await box_on_card(2);
    expect(await mode_is("ITEM")(), "the replay left ITEM");
    await in_background(`browser.storage.local.remove("desertfox_register_b")`);
    await press_keys("q", "b");
    await poll_until("the tree to ask for the module's keys", async () => (await steps.session_value("desertfox_browser_module_state"))?.tree?.records_keys === true, { timeout_ms: 5000 });
    await press_keys("-k", "Escape");
    await poll_until("NORMAL in the bar", mode_is("NORMAL"), { timeout_ms: 5000 });
    await press_keys("q");
    await poll_until("the macro in register b", async () => Array.isArray(await in_background(`browser.storage.local.get("desertfox_register_b").then((items) => items.desertfox_register_b ?? null)`)), { timeout_ms: 5000 });
    await start_item();
    await press_keys("@", "b");
    await poll_until("the replayed Escape to end ITEM", mode_is("NORMAL"), { timeout_ms: 5000 });
    expect((await box_top()) === null, "the box stayed after the replayed Escape");
  });

  await item_case("Enter on a card follows its link at once, and the load ends the mode", async () => {
    await open_cards();
    await start_item();
    await press_keys("j", "j");
    await box_on_card(2);
    await press_keys("-k", "Return");
    await poll_until("the card's link to load", async () => (await selected_spec()) === `${origin}/other?row=2`, { timeout_ms: 5000 });
    await poll_until("the mode to end with the page", mode_is("NORMAL"), { timeout_ms: 5000 });
    expect((await box_top()) === null, "the box stayed after the load");
  });

  await item_case("Space on a card's switch only marks it: another key cancels with no click, and the user's Enter clicks once and the mode goes on", async () => {
    await open_cards();
    await start_item();
    await press_keys("j");
    await box_on_card(1);
    await press_keys("-k", "space");
    await poll_until("the Enter mark on the switch", marked, { timeout_ms: 3000 });
    await sleep(NO_EFFECT_MS);
    expect(count("toggle1") === 0, "the switch acted before Enter");
    await press_keys("x");
    await poll_until("x to end the mark", async () => !(await marked()), { timeout_ms: 3000 });
    await sleep(NO_EFFECT_MS);
    expect(count("toggle1") === 0, "a cancelled mark clicked");
    await press_keys("-k", "space");
    await poll_until("the Enter mark again", marked, { timeout_ms: 3000 });
    await sleep(DWELL_MS);
    await press_keys("-k", "Return");
    await poll_until("the switch to be clicked", async () => count("toggle1") === 1, { timeout_ms: 5000 });
    await sleep(NO_EFFECT_MS);
    expect(count("toggle1") === 1, "one Enter clicked more than once");
    expect(await mode_is("ITEM")(), "the mode ended on the confirmed press");
    await press_keys("j");
    await box_on_card(2);
  });

  await item_case("v j o selects a range and swaps its ends, Escape goes back to ITEM, and Ctrl+Enter opens the card in a background tab", async () => {
    await open_cards();
    await start_item();
    await press_keys("v");
    await poll_until("VISUAL in the bar", mode_is("VISUAL"), { timeout_ms: 5000 });
    await press_keys("j", "j");
    await box_on_card(2);
    await press_keys("o");
    await box_on_card(0);
    await press_keys("-k", "Escape");
    await poll_until("ITEM in the bar again", mode_is("ITEM"), { timeout_ms: 5000 });
    const before = await tab_count();
    const selected = await chrome(`(async () => ${W}.gBrowser.selectedTab._tPos)()`);
    await press_keys("-M", "ctrl", "-k", "Return", "-m", "ctrl");
    await poll_until("a background tab", async () => (await tab_count()) === before + 1, { timeout_ms: 5000 });
    expect((await chrome(`(async () => ${W}.gBrowser.selectedTab._tPos)()`)) === selected, "Ctrl+Enter took the focus to the new tab");
    await poll_until("the new tab to take the card's address", () => chrome(`(async () => ${W}.gBrowser.tabs.some((tab) => tab.linkedBrowser.currentURI?.spec === "${origin}/other?row=0" || tab.linkedBrowser.userTypedValue === "${origin}/other?row=0"))()`), { timeout_ms: 5000 });
    await chrome(`(async () => { const w = ${W}; const tab = [...w.gBrowser.tabs].find((each) => each !== w.gBrowser.selectedTab && (each.linkedBrowser.currentURI?.spec === "${origin}/other?row=0" || each.linkedBrowser.userTypedValue === "${origin}/other?row=0")); if (tab) w.gBrowser.removeTab(tab); })()`);
    expect(await mode_is("ITEM")(), "Ctrl+Enter ended the mode");
  });

  await item_case("a hash change keeps the mode, and the page navigating by itself ends it, and no box stays", async () => {
    await open_cards("/cards?nav=300");
    await start_item();
    await in_selected_page(`(win) => ((win.location.hash = "top"), true)`);
    await press_keys("j");
    await box_on_card(1);
    expect(await mode_is("ITEM")(), "a hash change ended the mode");
    await in_selected_page(`(win) => (win.postMessage("arm_nav", "*"), true)`);
    await poll_until("the page to navigate itself", async () => (await selected_spec()) === `${origin}/other?from=timer`, { timeout_ms: 8000 });
    await poll_until("the mode to end", mode_is("NORMAL"), { timeout_ms: 5000 });
    expect((await box_top()) === null, "the box stayed after the page went");
  });

  await item_case("on a page with a card list and an ARIA listbox I labels both, and a pick starts the mode on the listbox", async () => {
    await open_cards("/two");
    await press_keys("I");
    await poll_until("two list labels", async () => (await page_labels()).length === 2, { timeout_ms: 8000 });
    await sleep(500);
    const listbox = (await page_labels()).reduce((right, label) => (label.left > right.left ? label : right));
    await press_keys(...listbox.text.split(""));
    await poll_until("ITEM in the bar", mode_is("ITEM"), { timeout_ms: 8000 });
    const option_top = async (index) => {
      const where = await in_selected_page(`(win) => ({ top: win.document.querySelectorAll("[role=option]")[${index}].getBoundingClientRect().top, dpr: win.devicePixelRatio })`);
      return chrome(`(async () => { const w = ${W}; return Math.round(w.gBrowser.selectedBrowser.getBoundingClientRect().top + ${where.top} * ${where.dpr} / w.devicePixelRatio); })()`);
    };
    await press_keys("j");
    await poll_until("the box on the second option", async () => Math.abs((await box_top()) - (await option_top(1))) <= 2, { timeout_ms: 5000 });
  });

  const online = process.env.KEY_TEST_NETWORK === "1" && (await fetch("https://addons.mozilla.org/", { method: "HEAD", signal: AbortSignal.timeout(3000) }).then((response) => response.ok, () => false));
  if (!online) console.log("item restricted: the real addons.mozilla.org case is skipped (set KEY_TEST_NETWORK=1 with a network)");
  else {
    await item_case("on a real addons.mozilla.org search page I starts ITEM on the results and j moves the box", async () => {
      await open_tab(AMO_SEARCH);
      await poll_until("the search results", () => in_selected_page(`(win) => win.document.querySelectorAll(".AddonsCard-list > li").length > 3`), { timeout_ms: 15000 });
      await focus_page();
      await start_item();
      await box_on_card(0);
      await press_keys("j");
      await box_on_card(1);
      await context.take_shot("/tmp/desertfox-item-restricted-amo.png");
    });
  }
}
