// The element filters and the focus keys on a host of Firefox's restricted list, where only the browser module runs hints (browser_module/desertfox-content-hints.js, with desertfox-chrome-hints.js drawing and picking): ;b, ;i, ;t, ;a, ;fh, ;fs.
// Offline, with a test host that network.dns.localDomains points at this piece's server, added to the restricted list in the test Firefox only.
import { createServer } from "node:http";
import { module_steps } from "./browser_module_steps.mjs";

export const areas = ["hints", "keys"];

const W = `Services.wm.getMostRecentWindow("navigator:browser")`;
const SESSION_KEY = "desertfox_chrome_hints";
const STATE_KEY = "desertfox_browser_module_state";
const HOST = "linkhints.desertfox.test";
const RESTRICTED_PREF = "extensions.webextensions.restrictedDomains";
const TEST_PREFS = [RESTRICTED_PREF, "network.dns.localDomains", "dom.security.https_first"];
// LABELS_SEEN_MS of the module, with a margin.
const LABELS_SEEN_MS = 400;
const label_count = `(async () => [...${W}.document.querySelectorAll(".desertfox-page-hints")].reduce((sum, host) => sum + host.openOrClosedShadowRoot.querySelectorAll(".desertfox-hint").length, 0))()`;
const page_layers = `(async () => ${W}.document.querySelectorAll(".desertfox-page-hints").length)()`;
const held_by = `(async () => Services.desertfox_browser_module.keys_held_by(${W}) ?? null)()`;

const LISTING = `<!doctype html><html><head><meta charset="utf-8"><title>filters</title>
<style>body { margin: 0; font: 16px sans-serif; } .at { position: absolute; }</style></head><body>
<a id="next" class="at" href="/other" style="left: 40px; top: 40px">Next page</a>
<button id="rate" class="at" style="left: 240px; top: 40px" onclick="document.title = 'rated'">Rate</button>
<input id="box" class="at" type="text" style="left: 440px; top: 40px">
<h2 id="title" class="at" style="left: 40px; top: 120px; margin: 0">Reviews</h2>
<div id="scroller" class="at" style="left: 40px; top: 200px; width: 300px; height: 100px; overflow: auto"><div style="height: 1200px">long content</div></div>
<div style="height: 4000px"></div></body></html>`;
const OTHER = `<!doctype html><html><head><meta charset="utf-8"><title>other</title></head><body>other</body></html>`;

export async function run_cases(context) {
  const { run_case, setup, expect, poll_until, press_keys, sleep, on_teardown } = context;
  const steps = module_steps(context);
  const { chrome, session_value, open_tab, focus_page, close_selected_tab, home, in_selected_page } = steps;

  const server = createServer((request, response) => {
    const path = new URL(request.url, "http://x").pathname;
    const body = { "/listing": LISTING, "/other": OTHER }[path];
    response.writeHead(body ? 200 : 404, { "content-type": "text/html; charset=utf-8" }).end(body ?? "");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  on_teardown(() => new Promise((resolve) => server.close(resolve)));
  const origin = `http://${HOST}:${server.address().port}`;

  const tab_case = (name, body) =>
    run_case(name, async () => {
      try {
        await body();
      } finally {
        await press_keys("-k", "Escape");
        await close_selected_tab();
      }
    });
  async function start_hints(keys, what) {
    await press_keys(...keys);
    await poll_until(`${what}: the labels to show`, async () => (await chrome(label_count)) > 0, { timeout_ms: 5000 });
    await sleep(LABELS_SEEN_MS);
  }
  async function expect_ended(what) {
    await poll_until(`${what}: the layer to go`, async () => (await chrome(page_layers)) === 0, { timeout_ms: 3000 });
    await poll_until(`${what}: the hold to go`, async () => (await chrome(held_by)) === null, { timeout_ms: 3000 });
    await poll_until(`${what}: the extension to drop its session`, async () => (await session_value(SESSION_KEY)) === null, { timeout_ms: 3000 });
  }
  async function open_listing() {
    await open_tab(`${origin}/listing`);
    await poll_until("the listing to load", () => in_selected_page(`(win) => win.document.readyState === "complete" && !!win.document.body`), { timeout_ms: 10000 });
    await focus_page();
  }
  // The label over the page's element, as p55_content_hints finds it: Firefox's own numbers on both sides.
  async function label_on(selector) {
    const where = await in_selected_page(`(win) => { const rect = win.document.querySelector(${JSON.stringify(selector)})?.getBoundingClientRect(); return rect ? { left: rect.left, top: rect.top, dpr: win.devicePixelRatio } : null; }`);
    if (!where) return null;
    return chrome(`(async () => {
      const w = ${W};
      const area = w.gBrowser.selectedBrowser.getBoundingClientRect();
      const scale = ${where.dpr} / w.devicePixelRatio;
      const x = Math.max(area.left, area.left + ${where.left} * scale), y = Math.max(area.top, area.top + ${where.top} * scale);
      let best = null, best_distance = Infinity;
      for (const host of w.document.querySelectorAll(".desertfox-page-hints")) for (const node of host.openOrClosedShadowRoot.querySelectorAll(".desertfox-hint")) {
        const box = node.getBoundingClientRect();
        const distance = Math.abs(box.left - x) + Math.abs(box.top - y);
        if (distance < best_distance) [best, best_distance] = [node.textContent, distance];
      }
      return best_distance <= 3 ? best : null;
    })()`);
  }
  async function pick(selector) {
    const label = await label_on(selector);
    expect(label !== null, `${selector} got no label`);
    await press_keys(...label.split(""));
  }
  await setup("turn the module on, and point the test host at this piece's server as a restricted host", async () => {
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
    await poll_until("the state to say the extension answers page hints", async () => (await session_value(STATE_KEY))?.page_hints === true, { timeout_ms: 5000 });
  });

  const page_eval = (expression) => in_selected_page(`(win) => ${expression}`);
  const labelled = async (...selectors) => Promise.all(selectors.map(async (selector) => (await label_on(selector)) !== null));

  await tab_case(";b labels the button only, and a pick waits for the user's Enter before it clicks", async () => {
    await home("fh_buttons");
    await open_listing();
    await start_hints([";", "b"], ";b");
    expect((await labelled("#rate")).every(Boolean), ";b left the button unlabelled");
    expect(!(await labelled("#next", "#box", "#title")).some(Boolean), ";b labelled a link, a field or a heading");
    await pick("#rate");
    await sleep(700);
    expect((await page_eval("win.document.title")) !== "rated", "the button clicked with no Enter");
    await press_keys("-k", "Return");
    await poll_until("the button's click", async () => (await page_eval("win.document.title")) === "rated", { timeout_ms: 5000 });
    await expect_ended(";b pick");
  });

  await tab_case(";i labels the text field only, and a pick focuses it", async () => {
    await home("fh_inputs");
    await open_listing();
    await start_hints([";", "i"], ";i");
    expect((await labelled("#box")).every(Boolean), ";i left the field unlabelled");
    expect(!(await labelled("#next", "#rate", "#title")).some(Boolean), ";i labelled a link, a button or a heading");
    await pick("#box");
    await poll_until("the field's focus", async () => (await page_eval("win.document.activeElement?.id")) === "box", { timeout_ms: 5000 });
    await expect_ended(";i pick");
  });

  await tab_case(";t labels text boxes and ;a labels every element, each with the button and link inside", async () => {
    await home("fh_prose_every");
    await open_listing();
    await start_hints([";", "t"], ";t");
    expect((await labelled("#title", "#next")).every(Boolean), ";t left the heading or the link text unlabelled");
    await press_keys("-k", "Escape");
    await expect_ended("Escape after ;t");
    await focus_page();
    await start_hints([";", "a"], ";a");
    expect((await labelled("#title", "#next", "#rate", "#box")).every(Boolean), ";a left an element unlabelled");
    await press_keys("-k", "Escape");
    await expect_ended("Escape after ;a");
  });

  await tab_case(";fh focuses a heading through a tabindex that goes on blur", async () => {
    await home("fh_heading");
    await open_listing();
    await start_hints([";", "f", "h"], ";fh");
    expect((await labelled("#title")).every(Boolean) && !(await labelled("#next", "#rate")).some(Boolean), ";fh labelled the wrong elements");
    await pick("#title");
    await poll_until("the heading's focus", async () => (await page_eval("win.document.activeElement?.id")) === "title", { timeout_ms: 5000 });
    expect((await page_eval(`win.document.getElementById("title").getAttribute("tabindex")`)) === "-1", "the heading got no tabindex");
    await expect_ended(";fh pick");
    await page_eval(`(win.document.getElementById("box").focus(), true)`);
    await poll_until("the tabindex to go on blur", async () => (await page_eval(`win.document.getElementById("title").getAttribute("tabindex")`)) === null, { timeout_ms: 3000 });
  });

  await tab_case(";fs focuses a scroll box, and then j scrolls it", async () => {
    await home("fh_scroll");
    await open_listing();
    await start_hints([";", "f", "s"], ";fs");
    expect((await labelled("#scroller")).every(Boolean), ";fs left the scroll box unlabelled");
    await pick("#scroller");
    await poll_until("the box's focus", async () => (await page_eval("win.document.activeElement?.id")) === "scroller", { timeout_ms: 5000 });
    await expect_ended(";fs pick");
    await press_keys("j", "j", "j");
    await poll_until("the focused box to scroll", async () => (await page_eval(`win.document.getElementById("scroller").scrollTop`)) > 0, { timeout_ms: 5000 });
    expect((await page_eval("win.scrollY")) === 0, "j scrolled the page and not the box");
  });
}
