// The link-only hint modes on a host of Firefox's restricted list, where only the browser module runs hints (browser_module/desertfox-content-hints.js, with desertfox-chrome-hints.js drawing and picking): ;l, ;I, ;yI, ;Y and ;rl (rapid), wh, and the which-key panel of the ; group.
// The clipboard is the evidence for every copy, because a wait on a desktop notification times out in the nested session. Offline, with a test host that network.dns.localDomains points at this piece's server, added to the restricted list in the test Firefox only.
import { createServer } from "node:http";
import { module_steps } from "./browser_module_steps.mjs";

export const areas = ["hints", "keys", "whichkey"];

const W = `Services.wm.getMostRecentWindow("navigator:browser")`;
const SESSION_KEY = "desertfox_chrome_hints";
const STATE_KEY = "desertfox_browser_module_state";
const HOST = "linkhints.desertfox.test";
const RESTRICTED_PREF = "extensions.webextensions.restrictedDomains";
const TEST_PREFS = [RESTRICTED_PREF, "network.dns.localDomains", "dom.security.https_first"];
// LABELS_SEEN_MS of the module, with a margin.
const LABELS_SEEN_MS = 400;
// A one pixel PNG.
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

const label_count = `(async () => [...${W}.document.querySelectorAll(".desertfox-page-hints")].reduce((sum, host) => sum + host.openOrClosedShadowRoot.querySelectorAll(".desertfox-hint").length, 0))()`;
const page_layers = `(async () => ${W}.document.querySelectorAll(".desertfox-page-hints").length)()`;
const held_by = `(async () => Services.desertfox_browser_module.keys_held_by(${W}) ?? null)()`;
const tab_count = `(async () => ${W}.gBrowser.tabs.length)()`;
const window_count = `(async () => [...Services.wm.getEnumerator("navigator:browser")].length)()`;
const clipboard_text = `(async () => {
  const transferable = Cc["@mozilla.org/widget/transferable;1"].createInstance(Ci.nsITransferable);
  transferable.init(null);
  transferable.addDataFlavor("text/plain");
  Services.clipboard.getData(transferable, Services.clipboard.kGlobalClipboard, null);
  const data = {};
  try { transferable.getTransferData("text/plain", data); } catch { return ""; }
  return data.value.QueryInterface(Ci.nsISupportsString).data;
})()`;
const panel_now = `(async () => {
  const host = [...${W}.document.documentElement.children].find((child) => child.className === "desertfox-whichkey-host");
  const root = host?.openOrClosedShadowRoot;
  return root ? { title: root.querySelector(".chip")?.textContent ?? "", rows: [...root.querySelectorAll(".row")].map((row) => row.textContent) } : null;
})()`;

const LISTING = `<!doctype html><html><head><meta charset="utf-8"><title>listing</title>
<style>body { margin: 0; font: 16px sans-serif; } .at { position: absolute; }</style></head><body>
<a id="next" class="at" href="/other" style="left: 40px; top: 40px">Next page</a>
<a id="second" class="at" href="/second" style="left: 240px; top: 40px">Second page</a>
<button id="rate" class="at" style="left: 440px; top: 40px">Rate</button>
<img id="pic" class="at" src="/pic.png" width="80" height="60" style="left: 40px; top: 160px">
<div style="height: 4000px"></div></body></html>`;
const OTHER = `<!doctype html><html><head><meta charset="utf-8"><title>other</title></head><body>other</body></html>`;

export async function run_cases(context) {
  const { run_case, setup, expect, poll_until, press_keys, sleep, on_teardown } = context;
  const steps = module_steps(context);
  const { chrome, session_value, open_tab, focus_page, close_selected_tab, home, in_selected_page, selected_spec } = steps;

  const server = createServer((request, response) => {
    const path = new URL(request.url, "http://x").pathname;
    if (path === "/pic.png") return response.writeHead(200, { "content-type": "image/png" }).end(PNG);
    const body = { "/listing": LISTING, "/other": OTHER, "/second": OTHER }[path];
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
    await poll_until("the listing to load", () => in_selected_page(`(win) => win.document.readyState === "complete" && !!win.document.body && win.document.getElementById("pic").complete`), { timeout_ms: 10000 });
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
  // The tab of this address, whether it loaded or still holds the typed address.
  const tab_for = (address) => `(async () => [...${W}.gBrowser.tabs].some((tab) => tab.linkedBrowser.currentURI?.spec === "${address}" || tab.linkedBrowser.userTypedValue === "${address}"))()`;
  const remove_tab_for = (address) => chrome(`(async () => { const w = ${W}; const tab = [...w.gBrowser.tabs].find((each) => each.linkedBrowser.currentURI?.spec === "${address}" || each.linkedBrowser.userTypedValue === "${address}"); if (tab) w.gBrowser.removeTab(tab); })()`);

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

  await tab_case(";l labels the links and no button or image, and a pick clicks the link", async () => {
    await home("lh_links");
    await open_listing();
    await start_hints([";", "l"], ";l");
    expect((await label_on("#next")) !== null && (await label_on("#second")) !== null, ";l left a link unlabelled");
    expect((await label_on("#rate")) === null && (await label_on("#pic")) === null, ";l labelled a button or an image");
    await pick("#next");
    await poll_until("the link to load its page", async () => (await selected_spec()) === `${origin}/other`, { timeout_ms: 5000 });
    await expect_ended(";l pick");
  });

  await tab_case(";I labels the image only and opens its address in a new tab", async () => {
    await home("lh_image");
    await open_listing();
    const before = await chrome(tab_count);
    await start_hints([";", "I"], ";I");
    expect((await label_on("#pic")) !== null, ";I left the image unlabelled");
    expect((await label_on("#next")) === null && (await label_on("#rate")) === null, ";I labelled a link or a button");
    await pick("#pic");
    await poll_until("the image's tab", async () => (await chrome(tab_count)) === before + 1 && (await chrome(tab_for(`${origin}/pic.png`))), { timeout_ms: 5000 });
    await expect_ended(";I pick");
    await remove_tab_for(`${origin}/pic.png`);
  });

  await tab_case(";yI copies the image's address and ;yl a link's, with the session over after one pick", async () => {
    await home("lh_yank");
    await open_listing();
    await start_hints([";", "y", "I"], ";yI");
    await pick("#pic");
    await poll_until("the image address on the clipboard", async () => (await chrome(clipboard_text)) === `${origin}/pic.png`, { timeout_ms: 5000 });
    await expect_ended(";yI pick");
    await focus_page();
    await start_hints([";", "y", "l"], ";yl");
    await pick("#second");
    await poll_until("the link address on the clipboard", async () => (await chrome(clipboard_text)) === `${origin}/second`, { timeout_ms: 5000 });
    await expect_ended(";yl pick");
  });

  await tab_case(";Y stays open after a pick, adds each address to one list on the clipboard, and Escape ends it", async () => {
    await home("lh_rapid_yank");
    await open_listing();
    await start_hints([";", "Y"], ";Y");
    await pick("#next");
    await poll_until("the first address on the clipboard", async () => (await chrome(clipboard_text)) === `${origin}/other`, { timeout_ms: 5000 });
    await poll_until("the labels to come back after the pick", async () => (await chrome(label_count)) >= 2, { timeout_ms: 3000 });
    expect((await chrome(held_by)) === "chrome_hints", "the session let go of the keys after a rapid pick");
    await sleep(LABELS_SEEN_MS);
    await pick("#second");
    await poll_until("both addresses on the clipboard", async () => (await chrome(clipboard_text)) === `${origin}/other\n${origin}/second`, { timeout_ms: 5000 });
    await press_keys("-k", "Escape");
    await expect_ended("Escape after ;Y");
  });

  await tab_case(";rl opens each picked link in a background tab and stays open", async () => {
    await home("lh_rapid_tabs");
    await open_listing();
    const before = await chrome(tab_count);
    const selected = await chrome(`(async () => ${W}.gBrowser.selectedTab._tPos)()`);
    await start_hints([";", "r", "l"], ";rl");
    await pick("#next");
    await poll_until("the first background tab", async () => (await chrome(tab_count)) === before + 1, { timeout_ms: 5000 });
    await poll_until("the labels to come back", async () => (await chrome(label_count)) >= 2, { timeout_ms: 3000 });
    await sleep(LABELS_SEEN_MS);
    await pick("#second");
    await poll_until("the second background tab", async () => (await chrome(tab_count)) === before + 2, { timeout_ms: 5000 });
    expect((await chrome(`(async () => ${W}.gBrowser.selectedTab._tPos)()`)) === selected, "a rapid pick took the focus");
    await press_keys("-k", "Escape");
    await expect_ended("Escape after ;rl");
    await chrome(`(async () => { const w = ${W}; for (const tab of [...w.gBrowser.tabs].slice(${before})) w.gBrowser.removeTab(tab); })()`);
  });

  await tab_case("wh opens the picked link in a new window", async () => {
    await home("lh_window");
    await open_listing();
    const before = await chrome(window_count);
    on_teardown(() => chrome(`(async () => { const all = [...Services.wm.getEnumerator("navigator:browser")]; for (const w of all.slice(${before})) w.close(); })()`));
    await start_hints(["w", "h"], "wh");
    await pick("#next");
    await poll_until("the new window", async () => (await chrome(window_count)) === before + 1, { timeout_ms: 5000 });
    await expect_ended("wh pick");
    await chrome(`(async () => { for (const w of [...Services.wm.getEnumerator("navigator:browser")].slice(${before})) w.close(); })()`);
  });

  await tab_case("the ; key shows the which-key panel with the hint groups", async () => {
    await home("lh_whichkey");
    await open_listing();
    await press_keys(";");
    await poll_until("the panel for ;", async () => ((await chrome(panel_now))?.rows.length ?? 0) > 0, { timeout_ms: 3000 });
    const rows = (await chrome(panel_now)).rows.join("|");
    expect(/l.*Click link/.test(rows) && /I.*image/i.test(rows), `the ; panel is ${rows}`);
    await press_keys("-k", "Escape");
  });

  await tab_case("on about:preferences ;l labels links only and ;Y copies the web address of a pick and stays open", async () => {
    await home("lh_prefs");
    await open_tab("about:preferences");
    await poll_until("about:preferences to draw", () => in_selected_page(`(win) => win.document.readyState === "complete" && (win.document.body?.textContent?.length ?? 0) > 20`), { timeout_ms: 10000 });
    await focus_page();
    const only_links = `(async () => {
      const win = ${W}.gBrowser.selectedBrowser.contentWindow;
      return win.document.querySelectorAll("a[href]").length;
    })()`;
    const links_on_page = await chrome(only_links);
    expect(links_on_page > 0, "about:preferences has no link in this build");
    await start_hints([";", "l"], ";l on about:preferences");
    const links_labelled = await chrome(label_count);
    expect(links_labelled > 0 && links_labelled <= links_on_page, `;l labelled ${links_labelled} of ${links_on_page} links`);
    await press_keys("-k", "Escape");
    await expect_ended("Escape after ;l on about:preferences");
    await focus_page();
    await start_hints([";", "Y"], ";Y on about:preferences");
    const first = await chrome(`(async () => {
      for (const host of ${W}.document.querySelectorAll(".desertfox-page-hints")) for (const node of host.openOrClosedShadowRoot.querySelectorAll(".desertfox-hint")) return node.textContent;
      return null;
    })()`);
    await press_keys(...first.split(""));
    await poll_until("a web address on the clipboard", async () => /^https?:\/\/\S+$/.test(await chrome(clipboard_text)), { timeout_ms: 5000 });
    expect((await chrome(held_by)) === "chrome_hints", "the session let go of the keys after a rapid pick");
    await press_keys("-k", "Escape");
    await expect_ended("Escape after ;Y on about:preferences");
  });

  await tab_case("on about:preferences Space turns rapid on in an F session so two picks open two tabs, and a second Space ends it after the next pick", async () => {
    await home("lh_space_rapid");
    await open_tab("about:preferences");
    await poll_until("about:preferences to draw", () => in_selected_page(`(win) => win.document.readyState === "complete" && (win.document.body?.textContent?.length ?? 0) > 20`), { timeout_ms: 10000 });
    await focus_page();
    const label_texts = `(async () => {
      const texts = [];
      for (const host of ${W}.document.querySelectorAll(".desertfox-page-hints")) for (const node of host.openOrClosedShadowRoot.querySelectorAll(".desertfox-hint")) texts.push(node.textContent);
      return texts;
    })()`;
    // The module draws the Space words from the extension's own state, so the words prove Space reached the extension and came back.
    const key_line_words = `(async () => { for (const host of ${W}.document.querySelectorAll(".desertfox-page-hints")) { const line = host.openOrClosedShadowRoot.querySelector(".desertfox-hint-keys"); if (line) return line.textContent; } return null; })()`;
    const wait_for_words = (words, what) => poll_until(what, async () => ((await chrome(key_line_words)) ?? "").includes(words), { timeout_ms: 5000 });
    const before = await chrome(tab_count);
    await start_hints(["F"], "F on about:preferences");
    await wait_for_words("Space: rapid", "the key line to offer rapid");
    await press_keys("-k", "space");
    await wait_for_words("Space: stop rapid", "the key line to show rapid on");
    expect((await chrome(held_by)) === "chrome_hints", "Space ended the session");
    const first = (await chrome(label_texts))[0];
    await press_keys(...first.split(""));
    await poll_until("the first tab", async () => (await chrome(tab_count)) === before + 1, { timeout_ms: 5000 });
    await poll_until("the labels to come back", async () => (await chrome(label_count)) >= 1, { timeout_ms: 3000 });
    await sleep(LABELS_SEEN_MS);
    expect((await chrome(held_by)) === "chrome_hints", "the first pick ended a session that Space turned rapid");
    // The page has one web link, so both picks name it.
    const second = (await chrome(label_texts))[0];
    await press_keys(...second.split(""));
    await poll_until("the second tab", async () => (await chrome(tab_count)) === before + 2, { timeout_ms: 5000 });
    await poll_until("the labels to come back again", async () => (await chrome(label_count)) >= 1, { timeout_ms: 3000 });
    await sleep(LABELS_SEEN_MS);
    await press_keys("-k", "space");
    await poll_until("the key line to show rapid off", async () => ((await chrome(key_line_words)) ?? "").includes("Space: rapid"), { timeout_ms: 5000 });
    await press_keys(...(await chrome(label_texts))[0].split(""));
    await poll_until("the third tab", async () => (await chrome(tab_count)) === before + 3, { timeout_ms: 5000 });
    await expect_ended("the pick after Space turned rapid off");
    await chrome(`(async () => { const w = ${W}; for (const tab of [...w.gBrowser.tabs].slice(${before})) w.gBrowser.removeTab(tab); })()`);
  });
}
