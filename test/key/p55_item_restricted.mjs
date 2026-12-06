// Item mode on a host of Firefox's restricted list (browser_module/sources/item_frame.js), where no content script runs: offline, with a test host that network.dns.localDomains points at a server of this piece, added to extensions.webextensions.restrictedDomains in the test Firefox only.
// I starts ITEM at once on a lone card list, and j k 3j gg G move the box drawn in the window, never in the page.
// With KEY_TEST_NETWORK=1 it also starts ITEM on a real addons.mozilla.org search page and moves the box. It never presses a control there.
import { createServer } from "node:http";
import { module_steps } from "./browser_module_steps.mjs";

export const areas = ["keys", "ui"];

const W = `Services.wm.getMostRecentWindow("navigator:browser")`;
const HOST = "restricted-item.desertfox.test";
const RESTRICTED_PREF = "extensions.webextensions.restrictedDomains";
const TEST_PREFS = [RESTRICTED_PREF, "network.dns.localDomains", "dom.security.https_first"];
const AMO_SEARCH = "https://addons.mozilla.org/en-US/firefox/search/?q=tab";

// A card list as addons.mozilla.org draws its search results: rows 80 px apart, each with its link.
const card = (index) => `<li style="height: 70px; margin-bottom: 10px; border: 1px solid #ccc"><a class="SearchResult-link" href="/other?row=${index}">Add-on ${index}</a></li>`;
const CARDS = `<!doctype html><html><head><meta charset="utf-8"><title>cards</title><style>body { margin: 20px; font: 16px sans-serif; }</style></head><body><ul class="AddonsCard-list" style="list-style: none; margin: 0; padding: 0; width: 600px">${[...Array(12).keys()].map(card).join("")}</ul></body></html>`;
const OTHER = `<!doctype html><html><head><meta charset="utf-8"><title>other</title></head><body>other</body></html>`;

export async function run_cases(context) {
  const { run_case, setup, expect, poll_until, press_keys, on_teardown } = context;
  const steps = module_steps(context);
  const { chrome, open_tab, focus_page, close_selected_tab, in_selected_page } = steps;

  const server = createServer((request, response) => {
    const body = { "/cards": CARDS, "/other": OTHER }[new URL(request.url, "http://x").pathname];
    response.writeHead(body ? 200 : 404, { "content-type": "text/html; charset=utf-8" }).end(body ?? "");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  on_teardown(() => new Promise((resolve) => server.close(resolve)));
  const origin = `http://${HOST}:${server.address().port}`;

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
