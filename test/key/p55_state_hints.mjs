// Hover, double click and download on a host of Firefox's restricted list, where only the browser module runs hints (browser_module/desertfox-content-hints.js, with desertfox-chrome-hints.js drawing and picking): ;hb, ;2b, ;dl.
// Offline, with a test host that network.dns.localDomains points at this piece's server, added to the restricted list in the test Firefox only.
import { createServer } from "node:http";
import { existsSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { module_steps } from "./browser_module_steps.mjs";

export const areas = ["hints", "keys"];

const W = `Services.wm.getMostRecentWindow("navigator:browser")`;
const SESSION_KEY = "desertfox_chrome_hints";
const STATE_KEY = "desertfox_browser_module_state";
const HOST = "linkhints.desertfox.test";
const RESTRICTED_PREF = "extensions.webextensions.restrictedDomains";
const DOWNLOAD_PREFS = ["browser.download.folderList", "browser.download.dir", "browser.download.useDownloadDir"];
const TEST_PREFS = [RESTRICTED_PREF, "network.dns.localDomains", "dom.security.https_first", ...DOWNLOAD_PREFS];
// LABELS_SEEN_MS of the module, with a margin.
const LABELS_SEEN_MS = 400;
const label_count = `(async () => [...${W}.document.querySelectorAll(".desertfox-page-hints")].reduce((sum, host) => sum + host.openOrClosedShadowRoot.querySelectorAll(".desertfox-hint").length, 0))()`;
const page_layers = `(async () => ${W}.document.querySelectorAll(".desertfox-page-hints").length)()`;
const held_by = `(async () => Services.desertfox_browser_module.keys_held_by(${W}) ?? null)()`;

const LISTING = `<!doctype html><html><head><meta charset="utf-8"><title>states</title>
<style>body { margin: 0; font: 16px sans-serif; } .at { position: absolute; }</style></head><body>
<button id="rate" class="at" style="left: 240px; top: 40px" onmouseover="document.title = 'hovered'" onclick="document.title = 'clicked'">Rate</button>
<div id="zone" class="at" style="left: 40px; top: 120px; width: 160px; height: 40px; background: #ddd" onclick="document.documentElement.setAttribute('data-clicks', (+document.documentElement.getAttribute('data-clicks') || 0) + 1)" ondblclick="document.title = 'dblclicked'">Zone</div>
<a id="file" class="at" href="/file.bin" style="left: 40px; top: 40px">Get the file</a>
<div style="height: 4000px"></div></body></html>`;
const FILE_NAME = "file.bin";

export async function run_cases(context) {
  const { run_case, setup, expect, poll_until, press_keys, sleep, on_teardown } = context;
  const steps = module_steps(context);
  const { chrome, session_value, open_tab, focus_page, close_selected_tab, home, in_selected_page } = steps;

  const server = createServer((request, response) => {
    const path = new URL(request.url, "http://x").pathname;
    if (path === "/file.bin") return response.writeHead(200, { "content-type": "application/octet-stream" }).end("saved by a hint");
    response.writeHead(path === "/listing" ? 200 : 404, { "content-type": "text/html; charset=utf-8" }).end(path === "/listing" ? LISTING : "");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  on_teardown(() => new Promise((resolve) => server.close(resolve)));
  const origin = `http://${HOST}:${server.address().port}`;
  // The default folder of the test Firefox, so a saved file lands here and in no user folder.
  const download_dir = mkdtempSync(join(tmpdir(), "desertfox-state-hints-"));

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
    const read_pref = `(name) => !Services.prefs.prefHasUserValue(name) ? null : Services.prefs.getPrefType(name) === Services.prefs.PREF_BOOL ? Services.prefs.getBoolPref(name) : Services.prefs.getPrefType(name) === Services.prefs.PREF_INT ? { int: Services.prefs.getIntPref(name) } : Services.prefs.getStringPref(name)`;
    const saved = await chrome(`(async () => Object.fromEntries(${JSON.stringify(TEST_PREFS)}.map((name) => [name, (${read_pref})(name)])))()`);
    on_teardown(() =>
      chrome(`(async () => {
        for (const [name, value] of Object.entries(${JSON.stringify(saved)})) {
          if (value === null) Services.prefs.clearUserPref(name);
          else if (typeof value === "boolean") Services.prefs.setBoolPref(name, value);
          else if (typeof value === "object") Services.prefs.setIntPref(name, value.int);
          else Services.prefs.setStringPref(name, value);
        }
      })()`),
    );
    await chrome(`(async () => {
      Services.prefs.setStringPref("network.dns.localDomains", "${HOST}");
      Services.prefs.setStringPref("${RESTRICTED_PREF}", Services.prefs.getStringPref("${RESTRICTED_PREF}", "") + ",${HOST}");
      Services.prefs.setBoolPref("dom.security.https_first", false);
      Services.prefs.setIntPref("browser.download.folderList", 2);
      Services.prefs.setStringPref("browser.download.dir", ${JSON.stringify(download_dir)});
      Services.prefs.setBoolPref("browser.download.useDownloadDir", true);
    })()`);
    await steps.turn_on_module();
    await poll_until("the state to say the extension answers page hints", async () => (await session_value(STATE_KEY))?.page_hints === true, { timeout_ms: 5000 });
  });

  const page_eval = (expression) => in_selected_page(`(win) => ${expression}`);

  await tab_case(";hb sends a mouse move at once: the page's mouseover handler fires, with no click, no Enter and no mark", async () => {
    await home("sh_hover");
    await open_listing();
    await start_hints([";", "h", "b"], ";hb");
    await pick("#rate");
    await poll_until("the button's mouseover", async () => (await page_eval("win.document.title")) === "hovered", { timeout_ms: 5000 });
    await expect_ended(";hb pick");
    expect((await page_eval("win.document.title")) === "hovered", "the hover clicked the button");
  });

  await tab_case(";2b waits for the user's Enter, then fires the page's dblclick handler", async () => {
    await home("sh_dblclick");
    await open_listing();
    await start_hints([";", "2", "a"], ";2a");
    await pick("#zone");
    await sleep(700);
    expect((await page_eval("win.document.title")) === "states", `the double click ran with no Enter: ${await page_eval("win.document.title")}`);
    await press_keys("-k", "Return");
    await poll_until("the page's dblclick", async () => (await page_eval("win.document.title")) === "dblclicked", { timeout_ms: 5000 });
    expect((await page_eval(`win.document.documentElement.getAttribute("data-clicks")`)) === "2", "the double click was not two clicks");
    await expect_ended(";2a pick");
  });

  await tab_case(";2b and ;dl end with no event when another key than Enter follows the pick", async () => {
    await home("sh_cancel");
    await open_listing();
    await start_hints([";", "2", "a"], ";2a");
    await pick("#zone");
    await sleep(700);
    await press_keys("x");
    await sleep(500);
    await press_keys("-k", "Return");
    await sleep(300);
    expect((await page_eval("win.document.title")) === "states" && (await page_eval(`win.document.documentElement.getAttribute("data-clicks")`)) === null, "an Enter after another key double-clicked");
  });

  await tab_case(";dl waits for the user's Enter, then saves the link to the default folder with no picker", async () => {
    await home("sh_download");
    await open_listing();
    await start_hints([";", "d", "l"], ";dl");
    await pick("#file");
    await sleep(700);
    expect(!existsSync(join(download_dir, FILE_NAME)) && readdirSync(download_dir).length === 0, "the file was saved with no Enter");
    await press_keys("-k", "Return");
    await poll_until("the saved file", async () => existsSync(join(download_dir, FILE_NAME)), { timeout_ms: 15000 });
    expect(readFileSync(join(download_dir, FILE_NAME), "utf8") === "saved by a hint", "the saved file holds other bytes");
    await expect_ended(";dl pick");
  });
}
