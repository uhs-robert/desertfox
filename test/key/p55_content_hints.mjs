// Hints on a host of Firefox's restricted list (browser_module/desertfox-content-hints.js), where no content script runs: offline, with a test host that network.dns.localDomains points at a server of this piece, added to extensions.webextensions.restrictedDomains in the test Firefox only.
// f labels the page in the window's layer, a spelled link goes, F and the copy take a link's address, an install link and a button wait for the user's Enter and the page never sees it, a scroll or a navigation ends the session, a closed tab and a process swap leave no hold, and a login page gets the notice. `r` and the late read after a rapid copy label what came after the labels.
// Also the pages of the privilegedabout process. On about:logins, with a seeded login, no label, text, message or stored value holds the password, and Reveal and Copy wait for Enter.
// With KEY_TEST_NETWORK=1 it also labels a real addons.mozilla.org page and marks Add to Firefox, then leaves with Escape. It never confirms an install.
import { createServer } from "node:http";
import { module_steps, NO_EFFECT_MS } from "./browser_module_steps.mjs";

export const areas = ["hints", "keys"];

const W = `Services.wm.getMostRecentWindow("navigator:browser")`;
const SESSION_KEY = "desertfox_chrome_hints";
const HOST = "restricted.desertfox.test";
const RESTRICTED_PREF = "extensions.webextensions.restrictedDomains";
const TEST_PREFS = [RESTRICTED_PREF, "network.dns.localDomains", "dom.security.https_first"];
// LABELS_SEEN_MS of the module, with a margin.
const LABELS_SEEN_MS = 400;
// The grant's dwell of the module, with a margin.
const DWELL_MS = 700;
// A throwaway self-signed certificate.
const CERTIFICATE_PAGE = "about:certificate?cert=" + encodeURIComponent("MIIBZzCCAQ6gAwIBAgIUPWTrZfH+Ho3FWpN0jdLSTf++HbwwCgYIKoZIzj0EAwIwGTEXMBUGA1UEAwwOZGVzZXJ0Zm94LnRlc3QwIBcNMjYxMTMwMTgzODM4WhgPMjEyNjExMDYxODM4MzhaMBkxFzAVBgNVBAMMDmRlc2VydGZveC50ZXN0MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE3INRxU9+K12N6wxXXGONgrSPD9v5qXd4wsFJPfijHyZhoYO49bwNuiarOybAGxEsytLs+e2LdGvgmpjI2BX9LaMyMDAwHQYDVR0OBBYEFP1BMfHEAMBEs0emcsYT67OjvdiVMA8GA1UdEwEB/wQFMAMBAf8wCgYIKoZIzj0EAwIDRwAwRAIgPYBCLA2VsnKx0vXfIhlvmtlJuVHXFsrzXso/818QVN8CIBv7xRjd/qej3WbyNH/erXullGbo22OZThoOp1P05UVu");
const TARGETS_MESSAGE = "desertfox-browser-module:content-hints-targets";
const PICKED_MESSAGE = "desertfox-browser-module:content-hints-picked";
const DEEP_FIND = `const deep_find = (root, selector) => { const hit = root.querySelector(selector); if (hit) return hit; for (const el of root.querySelectorAll("*")) { const shadow = el.openOrClosedShadowRoot; const inner = shadow && deep_find(shadow, selector); if (inner) return inner; } return null; };`;
// TEXT_PICK_GRACE_MS of the module, which holds the keys typed past a text pick, with a margin.
const TEXT_PICK_GRACE_MS = 600;
const NOT_HERE_NOTICE = "Hints do not run on this page";
const AMO_LISTING = "https://addons.mozilla.org/en-US/firefox/addon/ublock-origin/";

const label_count = `(async () => [...${W}.document.querySelectorAll(".desertfox-page-hints")].reduce((sum, host) => sum + host.openOrClosedShadowRoot.querySelectorAll(".desertfox-hint").length, 0))()`;
const page_layers = `(async () => ${W}.document.querySelectorAll(".desertfox-page-hints").length)()`;
const confirm_shown = `(async () => [...${W}.document.querySelectorAll(".desertfox-page-hints")].some((host) => host.openOrClosedShadowRoot.querySelector(".desertfox-confirm")))()`;
const query_box = `(async () => { for (const host of ${W}.document.querySelectorAll(".desertfox-page-hints")) { const box = host.openOrClosedShadowRoot.querySelector(".desertfox-hint-text"); if (box) return box.textContent; } return null; })()`;
const held_by = `(async () => Services.desertfox_browser_module.keys_held_by(${W}) ?? null)()`;
const clipboard_text = `(async () => {
  const transferable = Cc["@mozilla.org/widget/transferable;1"].createInstance(Ci.nsITransferable);
  transferable.init(null);
  transferable.addDataFlavor("text/plain");
  Services.clipboard.getData(transferable, Services.clipboard.kGlobalClipboard, null);
  const data = {};
  try { transferable.getTransferData("text/plain", data); } catch { return ""; }
  return data.value.QueryInterface(Ci.nsISupportsString).data;
})()`;

// A mock add-on listing. Each control the module may click tells the server, so a click shows even after its tab is gone. The install link never loads its file.
const LISTING = `<!doctype html><html><head><meta charset="utf-8"><title>listing</title>
<style>body { margin: 0; font: 16px sans-serif; } .at { position: absolute; }</style></head><body>
<a id="next" class="at" href="/other" style="left: 40px; top: 40px">Next page</a>
<a id="install" class="at" href="/firefox/downloads/file/1/x.xpi" style="left: 240px; top: 40px">Add to Firefox</a>
<button id="rate" class="at" style="left: 440px; top: 40px">Rate</button>
<form class="at" action="/post" method="post" style="left: 40px; top: 120px"><input id="q" name="q"> <button id="send" type="submit">Send</button></form>
<input id="search" class="at" type="search" style="left: 40px; top: 200px">
<div style="height: 4000px"></div>
<script>
const tell = (what) => navigator.sendBeacon("/event?" + what);
addEventListener("keydown", (event) => event.key === "Enter" && tell("enter"), true);
document.getElementById("install").addEventListener("click", (event) => { event.preventDefault(); tell("install"); });
document.getElementById("rate").addEventListener("click", () => tell("rate"));
document.querySelector("form").addEventListener("submit", (event) => { event.preventDefault(); tell("submit"); });
const nav = new URLSearchParams(location.search).get("nav");
if (nav) setTimeout(() => { location.href = "/other?from=timer"; }, Number(nav));
</script></body></html>`;
const OTHER = `<!doctype html><html><head><meta charset="utf-8"><title>other</title></head><body><a href="/listing">back</a></body></html>`;
const LOGIN = `<!doctype html><html><head><meta charset="utf-8"><title>login</title></head><body><a href="/other" style="position: absolute; left: 40px; top: 40px">help</a><form style="position: absolute; left: 40px; top: 100px"><input type="password" name="p"></form></body></html>`;

export async function run_cases(context) {
  const { run_case, setup, expect, poll_until, press_keys, sleep, on_teardown, in_background, clear_notices, take_shot } = context;
  const steps = module_steps(context);
  const { chrome, close_private_windows, bar_message, session_value, open_tab, focus_page, close_selected_tab, home, in_selected_page, selected_spec } = steps;

  const events = [];
  const server = createServer((request, response) => {
    const url = new URL(request.url, "http://x");
    if (url.pathname === "/event") {
      events.push(url.search.slice(1));
      return response.writeHead(204).end();
    }
    const body = { "/listing": LISTING, "/other": OTHER, "/login": LOGIN }[url.pathname];
    response.writeHead(body ? 200 : 404, { "content-type": "text/html; charset=utf-8" }).end(body ?? "");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  on_teardown(() => new Promise((resolve) => server.close(resolve)));
  const port = server.address().port;
  const origin = `http://${HOST}:${port}`;
  const other_site = `http://127.0.0.1:${port}`;
  const count = (what) => events.filter((event) => event === what).length;

  const notices = async () => Object.values((await in_background(`browser.notifications.getAll()`)) ?? {}).map((notice) => notice.message);
  const tab_case = (name, body) =>
    run_case(name, async () => {
      try {
        await body();
      } finally {
        await press_keys("-k", "Escape");
        await close_selected_tab();
      }
    });
  async function start_hints(key, what) {
    await press_keys(key);
    await poll_until(`${what}: the labels to show`, async () => (await chrome(label_count)) > 0, { timeout_ms: 5000 });
    await sleep(LABELS_SEEN_MS);
  }
  async function expect_ended(what) {
    await poll_until(`${what}: the layer to go`, async () => (await chrome(page_layers)) === 0, { timeout_ms: 3000 });
    await poll_until(`${what}: the hold to go`, async () => (await chrome(held_by)) === null, { timeout_ms: 3000 });
    await poll_until(`${what}: the extension to drop its session`, async () => (await session_value(SESSION_KEY)) === null, { timeout_ms: 3000 });
  }
  async function open_listing(path = "/listing") {
    await open_tab(`${origin}${path}`);
    await poll_until(`${path} to load`, () => in_selected_page(`(win) => win.document.readyState === "complete" && !!win.document.body`), { timeout_ms: 10000 });
    await focus_page();
  }
  // The label over the page's element: its box in the page, scaled by the page's zoom and placed in the tab's area. Firefox's own numbers on both sides, so the module's math is not checked against itself.
  async function label_on(selector) {
    const where = await in_selected_page(`(win) => { ${DEEP_FIND} const rect = deep_find(win.document, ${JSON.stringify(selector)})?.getBoundingClientRect(); return rect ? { left: rect.left, top: rect.top, dpr: win.devicePixelRatio } : null; }`);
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
    await poll_until("the state to say the extension answers page hints", async () => (await session_value("desertfox_browser_module_state"))?.page_hints === true, { timeout_ms: 5000 });
  });

  await tab_case("the test host resolves offline and is restricted, so no content script runs there, and f labels it in the window's layer and a spelled link goes", async () => {
    await home("ch_follow");
    expect(await chrome(`(async () => WebExtensionPolicy.isRestrictedURI(Services.io.newURI("${origin}/listing")))()`), "the test host is not on Firefox's restricted list");
    await open_listing();
    expect((await in_selected_page(`(win) => win.document.title`)) === "listing", "the test host did not reach the piece's server");
    await sleep(500);
    expect((await in_selected_page(`(win) => win.document.documentElement.hasAttribute("data-desertfox-tree-read-ms")`)) === false, "DesertFox's content script runs on a restricted host");
    expect(await chrome(`(async () => Services.desertfox_browser_module.page_hints()?.handles(${W}.gBrowser.selectedBrowser) ?? false)()`), "the module does not label the restricted page");
    await start_hints("f", "f on the restricted page");
    const shown = await chrome(label_count);
    expect(shown >= 6, `only ${shown} labels on the listing`);
    expect((await in_selected_page(`(win) => win.document.querySelectorAll("[class*=desertfox]").length`)) === 0, "a label went into the page's DOM");
    await take_shot("/tmp/desertfox-content-hints-listing.png");
    await pick("#next");
    await poll_until("the link to load its page", async () => (await selected_spec()) === `${origin}/other`, { timeout_ms: 5000 });
    await expect_ended("a pick of a link");
  });

  await tab_case("F opens a link in a background tab and the copy takes its address, read from the page; neither labels the install link or a button", async () => {
    await home("ch_links");
    await open_listing();
    const tabs_before = await chrome(`(async () => ${W}.gBrowser.tabs.length)()`);
    const selected_before = await chrome(`(async () => ${W}.gBrowser.selectedTab._tPos)()`);
    await start_hints("F", "F on the restricted page");
    expect((await label_on("#install")) === null && (await label_on("#rate")) === null, "F labelled a control that is no plain link");
    await pick("#next");
    await poll_until("a new tab", async () => (await chrome(`(async () => ${W}.gBrowser.tabs.length)()`)) === tabs_before + 1, { timeout_ms: 3000 });
    expect((await chrome(`(async () => ${W}.gBrowser.selectedTab._tPos)()`)) === selected_before, "F took the focus to the new tab");
    await poll_until("the new tab to take the link's address", () => chrome(`(async () => ${W}.gBrowser.tabs.some((tab) => { const b = tab.linkedBrowser; return b.currentURI?.spec === "${origin}/other" || b.userTypedValue === "${origin}/other"; }))()`), { timeout_ms: 5000 });
    await chrome(`(async () => { const w = ${W}; const tab = [...w.gBrowser.tabs].find((each) => each !== w.gBrowser.selectedTab && (each.linkedBrowser.currentURI?.spec === "${origin}/other" || each.linkedBrowser.userTypedValue === "${origin}/other")); if (tab) w.gBrowser.removeTab(tab); })()`);
    await expect_ended("F on the restricted page");
    await focus_page();
    await press_keys(";", "y", "l");
    await poll_until(";yl: the labels to show", async () => (await chrome(label_count)) > 0, { timeout_ms: 5000 });
    await sleep(LABELS_SEEN_MS);
    await pick("#next");
    await poll_until("the copy", async () => (await chrome(clipboard_text)) === `${origin}/other`, { timeout_ms: 5000 });
    await expect_ended(";yl on the restricted page");
  });

  // Page code: puts a web link on the page, with no click handler of its own.
  const add_link = (id, left) => in_selected_page(`(win) => { ${link_code(id, left)} return true; }`);
  // The page adds the link itself, so a slow call of the harness cannot come after the late read.
  const add_link_soon = (id, left) => in_selected_page(`(win) => { win.setTimeout(() => { ${link_code(id, left)} }, 50); return true; }`);
  const link_code = (id, left) => `const a = win.document.createElement("a"); a.id = ${JSON.stringify(id)}; a.href = "/" + a.id; a.textContent = a.id; a.className = "at"; a.style.cssText = "left: ${left}px; top: 280px; background: white"; win.document.body.append(a);`;
  const shown_read = async () => (await session_value(SESSION_KEY))?.read ?? 0;

  await tab_case("r on a restricted page labels a link that came after the labels, two quick r stay in step, and its pick copies it", async () => {
    await home("ch_reload");
    await open_listing();
    await press_keys(";", "y", "l");
    await poll_until("the labels to show", async () => (await label_on("#next")) !== null, { timeout_ms: 5000 });
    await add_link("late", 240);
    await sleep(300);
    expect((await label_on("#late")) === null, "the late link got a label with no reload");
    await press_keys("r");
    await poll_until("r to label the late link", async () => (await label_on("#late")) !== null, { timeout_ms: 3000 });
    await add_link("later", 440);
    await press_keys("r", "r");
    await poll_until("the second r to label the later link", async () => (await label_on("#later")) !== null && (await shown_read()) > 1, { timeout_ms: 3000 });
    await sleep(LABELS_SEEN_MS + 300);
    await pick("#later");
    await poll_until("the copy of the later link", async () => (await chrome(clipboard_text)) === `${origin}/later`, { timeout_ms: 5000 });
    await expect_ended("the pick after a reload");
  });

  await tab_case("after a rapid pick on a restricted page a link that comes a moment later gets a label, the others keep theirs, and Escape leaves no read behind", async () => {
    await home("ch_late");
    await open_listing();
    await add_link("first", 240);
    await press_keys(";", "Y");
    await poll_until("the labels to show", async () => (await label_on("#first")) !== null && (await label_on("#next")) !== null, { timeout_ms: 5000 });
    await sleep(LABELS_SEEN_MS);
    const [first, next] = [await label_on("#first"), await label_on("#next")];
    await add_link_soon("late", 440);
    await press_keys(...first.split(""));
    await poll_until("the late read to label the new link", async () => (await label_on("#late")) !== null, { timeout_ms: 3000 });
    const late = await label_on("#late");
    expect((await label_on("#first")) === first && (await label_on("#next")) === next && late !== first && late !== next, `the late read moved labels: ${JSON.stringify({ first, next, now: [await label_on("#first"), await label_on("#next"), late] })}`);
    await sleep(LABELS_SEEN_MS);
    await press_keys(...late.split(""));
    await poll_until("the copy of both links", async () => (await chrome(clipboard_text)) === `${origin}/first\n${origin}/late`, { timeout_ms: 5000 });
    await press_keys("-k", "Escape");
    await expect_ended("Escape in a rapid session");
    await sleep(400);
    expect((await chrome(page_layers)) === 0, "a late read drew after the session ended");
  });

  await tab_case("an install link and a button only mark; another key cancels with no click, and the user's Enter clicks once and never reaches the page", async () => {
    await home("ch_grant");
    await open_listing();
    for (const [selector, event] of [["#install", "install"], ["#rate", "rate"], ["#send", "submit"]]) {
      await start_hints("f", `f for ${selector}`);
      await pick(selector);
      await poll_until(`the Enter mark on ${selector}`, () => chrome(confirm_shown), { timeout_ms: 3000 });
      if (selector === "#install") await take_shot("/tmp/desertfox-content-hints-confirm.png");
      expect((await chrome(held_by)) === "chrome_hints", "the mark does not hold the window's keys");
      await sleep(NO_EFFECT_MS);
      expect(count(event) === 0, `${selector} acted before Enter`);
      await press_keys("j");
      await poll_until("j to end the mark", async () => !(await chrome(confirm_shown)), { timeout_ms: 3000 });
      await sleep(NO_EFFECT_MS);
      expect(count(event) === 0, `j clicked ${selector}`);
      await focus_page();
      await start_hints("f", `f again for ${selector}`);
      await pick(selector);
      await poll_until(`the Enter mark on ${selector} again`, () => chrome(confirm_shown), { timeout_ms: 3000 });
      await sleep(DWELL_MS);
      await press_keys("-k", "Return");
      await poll_until(`Enter to click ${selector}`, async () => count(event) === 1, { timeout_ms: 3000 });
      await poll_until("Enter to give the keys back", async () => (await chrome(held_by)) === null, { timeout_ms: 3000 });
      await sleep(NO_EFFECT_MS);
      expect(count(event) === 1, `${selector} was clicked ${count(event)} times`);
      expect(count("enter") === 0, "the page saw the Enter");
      await focus_page();
    }
  });

  await tab_case("a scroll in the page ends the session, and so does a navigation the page starts while the labels show", async () => {
    await home("ch_gone");
    const seen_before = events.length;
    await open_listing();
    await start_hints("f", "f before a scroll");
    await in_selected_page(`(win) => (win.scrollBy(0, 60), true)`);
    await expect_ended("a scroll in the page");
    await in_selected_page(`(win) => (win.scrollTo(0, 0), true)`);
    await open_listing("/listing?nav=2500");
    await start_hints("f", "f before the page's own navigation");
    await poll_until("the page to navigate itself", async () => (await selected_spec()) === `${origin}/other?from=timer`, { timeout_ms: 5000 });
    await expect_ended("a navigation mid-session");
    expect(events.length === seen_before, `the page saw ${JSON.stringify(events.slice(seen_before))}`);
  });

  await run_case("a tab closed mid-confirm leaves no mark, no hold and no click", async () => {
    await home("ch_close");
    await open_listing();
    const before = count("install");
    await start_hints("f", "f before the close");
    await pick("#install");
    await poll_until("the Enter mark", () => chrome(confirm_shown), { timeout_ms: 3000 });
    await close_selected_tab();
    await poll_until("the mark to go with its tab", async () => !(await chrome(confirm_shown)), { timeout_ms: 3000 });
    await poll_until("the hold to go with its tab", async () => (await chrome(held_by)) === null, { timeout_ms: 3000 });
    await sleep(DWELL_MS);
    await press_keys("-k", "Return");
    await sleep(NO_EFFECT_MS);
    expect(count("install") === before, "the install link was clicked after its tab closed");
  });

  await tab_case("a navigation to another site (a process swap) with the labels shown, then a mark shown, leaves no stale labels, mark or hold", async () => {
    await home("ch_swap");
    await open_listing();
    const pid_before = await chrome(`(async () => ${W}.gBrowser.selectedBrowser.browsingContext.currentWindowGlobal?.domProcess?.osPid ?? null)()`);
    await start_hints("f", "f before the swap");
    await in_selected_page(`(win) => { win.location.href = "${other_site}/other"; return true; }`);
    await poll_until("the other site to load", async () => (await selected_spec()) === `${other_site}/other`, { timeout_ms: 5000 });
    await expect_ended("a process swap mid-session");
    const pid_after = await chrome(`(async () => ${W}.gBrowser.selectedBrowser.browsingContext.currentWindowGlobal?.domProcess?.osPid ?? null)()`);
    console.log(`content hints swap: pid ${pid_before} -> ${pid_after}`);
    await open_listing();
    const before = count("install");
    await start_hints("f", "f before the swap with a mark");
    await pick("#install");
    await poll_until("the Enter mark", () => chrome(confirm_shown), { timeout_ms: 3000 });
    await in_selected_page(`(win) => { win.location.href = "${other_site}/other"; return true; }`);
    await poll_until("the mark to go with the page", async () => !(await chrome(confirm_shown)), { timeout_ms: 5000 });
    await poll_until("the hold to go with the page", async () => (await chrome(held_by)) === null, { timeout_ms: 3000 });
    expect(count("install") === before, "the swap clicked the install link");
  });

  await tab_case("a login page on a restricted host gets the notice and no labels", async () => {
    await home("ch_login");
    await open_listing("/login");
    await clear_notices();
    on_teardown(clear_notices);
    await press_keys("f");
    // With the bar up the refusal shows in its message slot and no desktop notice goes out.
    await poll_until("the notice on the login page", async () => ((await bar_message()) ?? "").includes(NOT_HERE_NOTICE), { timeout_ms: 5000 });
    expect((await notices()).length === 0, `the login page showed a desktop notice: ${JSON.stringify(await notices())}`);
    expect((await chrome(page_layers)) === 0, "the login page got labels");
    await poll_until("the start to give the keys back", async () => (await chrome(held_by)) === null, { timeout_ms: 3000 });
    await clear_notices();
  });

  // Firefox's start pages run in the privilegedabout process, which the route labels by the page's own about: address.
  const EXTENSION_ID = "desertfox@uhs-robert";
  const route_kind = `(async () => Services.desertfox_browser_module.content_pages()?.labels(${W}.gBrowser.selectedBrowser) ?? null)()`;
  // The text of the label highest in the window, which is the search box on about:privatebrowsing.
  const top_label = `(async () => {
    let best = null;
    for (const host of ${W}.document.querySelectorAll(".desertfox-page-hints")) for (const node of host.openOrClosedShadowRoot.querySelectorAll(".desertfox-hint")) {
      const top = node.getBoundingClientRect().top;
      if (best === null || top < best.top) best = { top, text: node.textContent };
    }
    return best?.text ?? null;
  })()`;
  async function expect_start_page_labels(page, kind, shot, { labels, picks_search_box = false } = {}) {
    await poll_until(`${page} to be the selected page in privilegedabout`, async () => (await chrome(`(async () => { const b = ${W}.gBrowser.selectedBrowser; return b.currentURI.spec === "${page}" && b.remoteType === "privilegedabout"; })()`)), { timeout_ms: 10000 });
    await focus_page();
    expect((await chrome(route_kind)) === kind, `${page} is not a ${kind} page of the route`);
    await start_hints("f", `f on ${page}`);
    const shown = await chrome(label_count);
    expect(shown >= 1, `${page} got no labels`);
    if (labels !== undefined) expect(shown === labels, `${page} got ${shown} labels, not ${labels}`);
    await take_shot(shot);
    if (picks_search_box) {
      const label = await chrome(top_label);
      expect(label !== null, "no label on the search box");
      await press_keys(...label.split(""));
      await poll_until("the pick of the search box to hand the typing to the address bar", () => chrome(`(async () => ${W}.gURLBar.focused)()`), { timeout_ms: 5000 });
      await expect_ended(`the pick on ${page}`);
      return;
    }
    await press_keys("-k", "Escape");
    await expect_ended(`Escape on ${page}`);
  }

  await tab_case("about:home in a normal window gets module labels in the window's layer", async () => {
    await home("ch_home");
    await open_tab("about:home");
    await expect_start_page_labels("about:home", "home", "/tmp/desertfox-content-hints-about-home.png");
  });

  await run_case("about:privatebrowsing in a private window gets module labels when the extension may run there", async () => {
    const policy = `WebExtensionPolicy.getByID("${EXTENSION_ID}")`;
    const was_allowed = await chrome(`(async () => ${policy}.privateBrowsingAllowed)()`);
    const set_access = (allowed) =>
      chrome(`(async () => {
        const { ExtensionPermissions } = ChromeUtils.importESModule("resource://gre/modules/ExtensionPermissions.sys.mjs");
        const { extension } = ${policy};
        const change = { permissions: ["internal:privateBrowsingAllowed"], origins: [] };
        await (${allowed} ? ExtensionPermissions.add("${EXTENSION_ID}", change, extension) : ExtensionPermissions.remove("${EXTENSION_ID}", change, extension));
      })()`);
    on_teardown(close_private_windows);
    on_teardown(() => set_access(was_allowed));
    await set_access(true);
    await poll_until("DesertFox to gain private window access", async () => (await chrome(`(async () => ${policy}.privateBrowsingAllowed)()`)) === true);
    await chrome(`(async () => {
      const w = Services.wm.getMostRecentWindow("navigator:browser").OpenBrowserWindow({ private: true });
      await new Promise((resolve) => Services.obs.addObserver(function seen(subject) { if (subject === w) { Services.obs.removeObserver(seen, "browser-delayed-startup-finished"); resolve(); } }, "browser-delayed-startup-finished"));
    })()`);
    await poll_until("the private window to show about:privatebrowsing", async () => (await selected_spec()) === "about:privatebrowsing", { timeout_ms: 10000 });
    await expect_start_page_labels("about:privatebrowsing", "privatebrowsing", "/tmp/desertfox-content-hints-about-privatebrowsing.png", { labels: 2, picks_search_box: true });
    await close_private_windows();
  });

  // about:protections, about:certificate and about:logins run in the privilegedabout process too.
  const at_page = (selector) => `(win) => { ${DEEP_FIND} return deep_find(win.document, ${JSON.stringify(selector)}); }`;
  const on_page = (selector, code) => in_selected_page(`(win) => { const el = (${at_page(selector)})(win); return (${code})(el); }`);
  const shown_on_page = (selector) => on_page(selector, "(el) => el?.checkVisibility() ?? false");
  async function open_listed(url, ready) {
    await open_tab(url);
    await poll_until(`${url.slice(0, 30)} to load`, () => shown_on_page(ready), { timeout_ms: 10000 });
    // The page moves the focus and sets its address's fragment after its first draw.
    await sleep(500);
    // about:logins focuses its search box, in a shadow root that focus_page does not reach.
    if (url === "about:logins") await press_keys("-k", "Escape");
    await focus_page();
  }

  await run_case("about:protections, about:certificate and about:logins run in privilegedabout under a principal of their own, and the route labels them", async () => {
    await home("ch_listed");
    for (const [url, kind, ready] of [["about:protections", "protections", "#manage-passwords-button, #save-passwords-button"], [CERTIFICATE_PAGE, "certificate", "button[role=tab]"], ["about:certificate", "certificate", "button[role=tab]"], ["about:logins", "logins", "input.filter"], ["about:studies", "studies", "#app *"], ["about:translations", "translations", "textarea, moz-select"]]) {
      await open_listed(url, ready);
      const where = await chrome(`(async () => { const b = ${W}.gBrowser.selectedBrowser; const p = b.browsingContext.currentWindowGlobal.documentPrincipal; return { remote: b.isRemoteBrowser, type: b.remoteType, content: p.isContentPrincipal, system: p.isSystemPrincipal, about: p.schemeIs("about"), addon: p.addonId }; })()`);
      expect(where.remote === true && where.type === "privilegedabout" && where.content === true && where.system === false && where.about === true && where.addon === "", `${kind} is elsewhere: ${JSON.stringify(where)}`);
      expect((await chrome(route_kind)) === kind, `${url.slice(0, 30)} is not a ${kind} page of the route`);
      await start_hints("f", `f on ${kind}`);
      await take_shot(`/tmp/desertfox-content-hints-${url.length > 40 ? "one-" : ""}${kind}.png`);
      await press_keys("-k", "Escape");
      await expect_ended(`Escape on ${kind}`);
      await close_selected_tab();
    }
  });

  await tab_case("on about:certificate a Download link only marks, and on about:protections Manage passwords does", async () => {
    await home("ch_listed_wait");
    await open_listed(CERTIFICATE_PAGE, "a.download-link");
    await on_page("a.download-link", `(el) => (el.scrollIntoView({ block: "center" }), el.addEventListener("click", (event) => { event.preventDefault(); el.ownerDocument.documentElement.dataset.clicks = "1"; }), true)`);
    await sleep(300);
    await start_hints("f", "f on the certificate");
    await pick("a.download-link");
    await poll_until("the Enter mark", () => chrome(confirm_shown), { timeout_ms: 3000 });
    await sleep(NO_EFFECT_MS);
    expect((await on_page("html", "(el) => el.dataset.clicks ?? null")) === null, "the Download link ran before Enter");
    await press_keys("-k", "Escape");
    await close_selected_tab();
    await open_listed("about:protections", "#manage-passwords-button, #save-passwords-button");
    const passwords = (await shown_on_page("#manage-passwords-button")) ? "#manage-passwords-button" : "#save-passwords-button";
    await on_page(passwords, `(el) => (el.scrollIntoView({ block: "center" }), true)`);
    await sleep(300);
    const tabs = await chrome(`(async () => ${W}.gBrowser.tabs.length)()`);
    await start_hints("f", "f on the protections page");
    await pick(passwords);
    await poll_until("the Enter mark on the passwords button", () => chrome(confirm_shown), { timeout_ms: 3000 });
    await sleep(NO_EFFECT_MS);
    expect((await chrome(`(async () => ${W}.gBrowser.tabs.length)()`)) === tabs, "the passwords button opened its tab before Enter");
  });

  const pid = () => chrome(`(async () => ${W}.gBrowser.selectedBrowser.browsingContext.currentWindowGlobal.osPid)()`);
  const keep_tab = (name) => chrome(`(async () => { (Services.desertfox_key_test_tabs ??= {}).${name} = ${W}.gBrowser.selectedTab; })()`);
  const select_tab = (name) => chrome(`(async () => { ${W}.gBrowser.selectedTab = Services.desertfox_key_test_tabs.${name}; })()`);
  // A pick runs in the first tab with the second tab of its process open, and again after the second one closed.
  for (const [what, open_first, open_second, control] of [
    ["about: pages", () => open_listed("about:certificate", "button[role=tab]"), () => open_listed("about:protections", "#manage-passwords-button, #save-passwords-button"), "button[role=tab]"],
    ["web pages of a restricted host", () => open_listing(), () => open_listing("/listing?second"), "#search"],
  ]) {
    await run_case(`with two ${what} in one process a pick still runs in the first tab, with the second one open and after it closed`, async () => {
      await home("ch_two_tabs");
      on_teardown(() => chrome(`(async () => { Services.prefs.clearUserPref("dom.ipc.processCount.webIsolated"); delete Services.desertfox_key_test_tabs; })()`));
      // Two tabs of a site then share its one process.
      await chrome(`(async () => Services.prefs.setIntPref("dom.ipc.processCount.webIsolated", 1))()`);
      const watch_control = `(el) => { el.ownerDocument.documentElement.dataset.acted = ""; for (const type of ["click", "focus"]) el.addEventListener(type, () => { el.ownerDocument.documentElement.dataset.acted = type; }); return true; }`;
      try {
        await open_first();
        await on_page(control, watch_control);
        await keep_tab("first");
        const first_pid = await pid();
        await open_second();
        await keep_tab("second");
        expect((await pid()) === first_pid, `the second of the ${what} runs in another process`);
        await start_hints("f", "f in the second tab");
        await press_keys("-k", "Escape");
        await expect_ended("Escape in the second tab");
        const pick_in_first = async (when) => {
          await focus_page();
          await start_hints("f", `f in the first tab ${when}`);
          await pick(control);
          await poll_until(`the pick in the first tab ${when}`, async () => (await on_page("html", "(el) => el.dataset.acted")) !== "", { timeout_ms: 3000 });
          await expect_ended(`the pick ${when}`);
          await on_page("html", `(el) => { el.dataset.acted = ""; return true; }`);
          await press_keys("-k", "Escape");
        };
        await select_tab("first");
        await pick_in_first("with the second one open");
        await select_tab("second");
        await close_selected_tab();
        await select_tab("first");
        await pick_in_first("after the second one closed");
      } finally {
        await close_selected_tab();
      }
    });
  }

  await tab_case("a tab that loaded the frame script twice clicks a pick once", async () => {
    await home("ch_twice");
    await open_listing();
    const loaded = await chrome(`(async () => {
      const source = await IOUtils.readUTF8(PathUtils.join(Services.dirsvc.get("GreD", Ci.nsIFile).path, "chrome.d", "desertfox-content-hints.js"));
      const script = source.slice(source.indexOf("function content_hints_frame_script()"), source.lastIndexOf("})(this);")).trim();
      ${W}.gBrowser.selectedBrowser.messageManager.loadFrameScript("data:application/javascript;charset=utf-8," + encodeURIComponent("(" + script + ")();"), false);
      return script.length;
    })()`);
    expect(loaded > 1000, "the frame script's text was not found");
    const before = count("rate");
    await start_hints("f", "f with the script loaded twice");
    await pick("#rate");
    await poll_until("the Enter mark", () => chrome(confirm_shown), { timeout_ms: 3000 });
    await sleep(DWELL_MS);
    await press_keys("-k", "Return");
    await poll_until("the click", async () => count("rate") > before, { timeout_ms: 3000 });
    await sleep(NO_EFFECT_MS);
    expect(count("rate") === before + 1, `one pick clicked ${count("rate") - before} times`);
  });

  // Two saved logins. The password must stay in the page: it is looked for in all of the extension's session storage, in each message of the frame script and in the console.
  const SITE = "https://sentinel-site.example";
  const USER = "sentinel-user";
  const PASSWORD = `pw-SENTINEL-${Date.now()}`;
  const UNUSED_CLIPBOARD = "desertfox key test clipboard";
  await setup("save two logins and listen to what the frame script sends", async () => {
    on_teardown(() => chrome(`(async () => { await Services.logins.removeAllUserFacingLoginsAsync(); Services.mm.removeMessageListener("${TARGETS_MESSAGE}", Services.desertfox_key_test_heard.targets); Services.mm.removeMessageListener("${PICKED_MESSAGE}", Services.desertfox_key_test_heard.picked); delete Services.desertfox_key_test_heard; })()`));
    await chrome(`(async () => {
      for (const [site, user] of [["${SITE}", "${USER}"], ["https://a-first.example", "first-user"]]) {
        const info = Cc["@mozilla.org/login-manager/loginInfo;1"].createInstance(Ci.nsILoginInfo);
        info.init(site, site, null, user, "${PASSWORD}", "", "");
        await Services.logins.addLoginAsync(info);
      }
      const heard = { messages: [] };
      heard.targets = heard.picked = (message) => { heard.messages.push(JSON.stringify(message.data)); };
      Services.desertfox_key_test_heard = heard;
      Services.mm.addMessageListener("${TARGETS_MESSAGE}", heard.targets);
      Services.mm.addMessageListener("${PICKED_MESSAGE}", heard.picked);
    })()`);
  });
  const password_found = () =>
    chrome(`(async () => {
      const { ExtensionParent } = ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs");
      const { extensionStorageSession } = ChromeUtils.importESModule("resource://gre/modules/ExtensionStorage.sys.mjs");
      const places = [];
      const held = extensionStorageSession.get(ExtensionParent.GlobalManager.getExtension("${EXTENSION_ID}"), null);
      const entries = Object.entries(held);
      for (const [key, holder] of entries) if (JSON.stringify(holder?.deserialize ? holder.deserialize(globalThis, true) : holder)?.includes("${PASSWORD}")) places.push("session storage " + key);
      const heard = Services.desertfox_key_test_heard.messages;
      if (heard.some((text) => text.includes("${PASSWORD}"))) places.push("a frame script message");
      if (Services.console.getMessageArray().some((message) => String(message).includes("${PASSWORD}"))) places.push("the console");
      return { places, keys: entries.length, messages: heard.length };
    })()`);
  async function expect_no_password(what) {
    const found = await password_found();
    expect(found.keys > 0 && found.messages > 0, `${what}: nothing was read: ${JSON.stringify(found)}`);
    expect(found.places.length === 0, `${what}: the password is in ${found.places.join(", ")}`);
  }
  const set_clipboard = (text) => chrome(`(async () => Cc["@mozilla.org/widget/clipboardhelper;1"].getService(Ci.nsIClipboardHelper).copyString(${JSON.stringify(text)}))()`);
  const revealed = () => on_page("input[name=password]", `(el) => (el?.isConnected && el.type === "text" ? el.value : null)`);
  // The button sits in the shadow root of its own element, whose box is the button's.
  const pick_copy_password = () => pick("copy-password-button");
  const open_logins = () => open_listed("about:logins", "list-item[username]");

  await tab_case("on about:logins the labels, the search text, the messages and the storage never hold the password, and Reveal and Copy wait for the user's Enter", async () => {
    await home("ch_logins");
    await open_logins();
    await start_hints("f", "f on about:logins");
    await take_shot("/tmp/desertfox-content-hints-logins.png");
    expect((await label_on("input.password-display")) === null, "the password field got a label");
    const texts = JSON.stringify(await session_value(SESSION_KEY));
    expect(texts.includes("sentinel-site.example sentinel-user") && texts.includes("a-first.example first-user"), "the session does not hold the sites and usernames text mode searches");
    await expect_no_password("the labels");

    await pick(".reveal-password-checkbox");
    await poll_until("the Enter mark on Reveal", () => chrome(confirm_shown), { timeout_ms: 3000 });
    await sleep(NO_EFFECT_MS);
    expect((await revealed()) === null, "Reveal ran before Enter");
    await press_keys("j");
    await poll_until("j to end the mark", async () => !(await chrome(confirm_shown)), { timeout_ms: 3000 });
    await sleep(NO_EFFECT_MS);
    expect((await revealed()) === null, "j revealed the password");
    await focus_page();
    await start_hints("f", "f again for Reveal");
    await pick(".reveal-password-checkbox");
    await poll_until("the Enter mark on Reveal again", () => chrome(confirm_shown), { timeout_ms: 3000 });
    await sleep(DWELL_MS);
    await press_keys("-k", "Return");
    await poll_until("Enter to reveal the password", async () => (await revealed()) === PASSWORD, { timeout_ms: 3000 });

    await focus_page();
    await start_hints("f", "f with the password shown");
    expect((await label_on("input[name=password]")) === null, "the revealed password got a label");
    await press_keys("/");
    await poll_until("the typed text box", async () => (await chrome(query_box)) === "text: ", { timeout_ms: 3000 });
    await press_keys("s", "e");
    await poll_until("the typed text", async () => (await chrome(query_box)) === "text: se", { timeout_ms: 3000 });
    await expect_no_password("the revealed password");
    // Only the second row holds it, and text that fits one target picks it.
    await press_keys("n");
    await expect_ended("a text pick of a row");
    await poll_until("the row's login to show", async () => (await on_page("a.origin-input", "(el) => el?.textContent ?? null")) === SITE, { timeout_ms: 3000 });

    await set_clipboard(UNUSED_CLIPBOARD);
    await focus_page();
    await sleep(TEXT_PICK_GRACE_MS);
    await start_hints("f", "f for Copy");
    await pick_copy_password();
    await poll_until("the Enter mark on Copy", () => chrome(confirm_shown), { timeout_ms: 3000 });
    await sleep(NO_EFFECT_MS);
    expect((await chrome(clipboard_text)) === UNUSED_CLIPBOARD, "Copy ran before Enter");
    await sleep(DWELL_MS);
    await press_keys("-k", "Return");
    await poll_until("Enter to copy the password", async () => (await chrome(clipboard_text)) === PASSWORD, { timeout_ms: 3000 });
    await expect_no_password("the copied password");
    await set_clipboard(UNUSED_CLIPBOARD);
  });

  await tab_case("on about:logins a text pick of a Copy button waits for Enter, the search box takes the focus at once, and a copy or a new tab of hints is refused", async () => {
    await home("ch_logins_refused");
    await open_logins();
    await set_clipboard(UNUSED_CLIPBOARD);
    await start_hints("f", "f for a text pick");
    await press_keys("/", ..."copy");
    await poll_until("the typed text", async () => (await chrome(query_box)) === "text: copy", { timeout_ms: 3000 });
    await take_shot("/tmp/desertfox-content-hints-logins-text.png");
    await press_keys("-k", "Return");
    await poll_until("the Enter mark of a text pick", () => chrome(confirm_shown), { timeout_ms: 3000 });
    await sleep(NO_EFFECT_MS);
    expect((await chrome(clipboard_text)) === UNUSED_CLIPBOARD, "a text pick copied with one Enter");
    await press_keys("-k", "Escape");
    for (const keys of [["F"], [";", "y", "l"], [";", "y", "t"], [";", "y", "h"], [";", "h", "b"]]) {
      await focus_page();
      await poll_until("the last refusal to leave the bar", async () => !((await bar_message()) ?? "").includes(NOT_HERE_NOTICE), { timeout_ms: 8000 });
      await press_keys(...keys);
      await poll_until(`the refusal of ${keys.join("")}`, async () => ((await bar_message()) ?? "").includes(NOT_HERE_NOTICE), { timeout_ms: 5000 });
      expect((await chrome(page_layers)) === 0, `${keys.join("")} labelled about:logins`);
      expect((await chrome(clipboard_text)) === UNUSED_CLIPBOARD, `${keys.join("")} changed the clipboard`);
    }
    await focus_page();
    await start_hints("f", "f for the search box");
    await pick("input.filter");
    await poll_until("the search box to take the focus", () => on_page("input.filter", "(el) => el.matches(':focus')"), { timeout_ms: 3000 });
    await expect_no_password("the refused actions");
  });

  await run_case("a navigation and a closed tab while about:logins shows its labels or a mark leave no label, no hold and no copy", async () => {
    await home("ch_logins_gone");
    await set_clipboard(UNUSED_CLIPBOARD);
    for (const marked of [false, true]) {
      for (const leave of [`${other_site}/other`, "about:protections", "close"]) {
        await open_logins();
        await start_hints("f", `f before the ${leave}`);
        if (marked) {
          await pick_copy_password();
          await poll_until("the Enter mark on Copy", () => chrome(confirm_shown), { timeout_ms: 3000 });
        }
        if (leave === "close") await close_selected_tab();
        else await chrome(`(async () => { ${W}.gBrowser.selectedBrowser.fixupAndLoadURIString("${leave}", { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() }); })()`);
        await poll_until(`the ${leave} to end the mark`, async () => !(await chrome(confirm_shown)), { timeout_ms: 5000 });
        await expect_ended(`the ${leave}`);
        await sleep(DWELL_MS);
        await press_keys("-k", "Return");
        await sleep(NO_EFFECT_MS);
        expect((await chrome(clipboard_text)) === UNUSED_CLIPBOARD, `Enter after the ${leave} copied the password`);
        if (leave !== "close") await close_selected_tab();
      }
    }
    await expect_no_password("the page that went");
  });

  const online = process.env.KEY_TEST_NETWORK === "1" && (await fetch(AMO_LISTING, { method: "HEAD", signal: AbortSignal.timeout(3000) }).then((response) => response.ok, () => false));
  if (!online) console.log("content hints: the real addons.mozilla.org case is skipped (set KEY_TEST_NETWORK=1 with a network)");
  else {
    await tab_case("on a real addons.mozilla.org listing f labels the page and a pick of Add to Firefox only marks it", async () => {
      await home("ch_amo");
      await open_tab(AMO_LISTING);
      const install = `(win) => [...win.document.querySelectorAll("a, button")].find((el) => /add to firefox/i.test(el.textContent) && el.checkVisibility())`;
      await poll_until("the listing's Add to Firefox", () => in_selected_page(`(win) => !!(${install})(win)`), { timeout_ms: 15000 });
      await focus_page();
      await start_hints("f", "f on addons.mozilla.org");
      expect((await chrome(label_count)) > 5, "addons.mozilla.org got few labels");
      await in_selected_page(`(win) => { (${install})(win).id ||= "desertfox-key-test-install"; return true; }`);
      await pick("#desertfox-key-test-install");
      await poll_until("the Enter mark on Add to Firefox", () => chrome(confirm_shown), { timeout_ms: 3000 });
      await take_shot("/tmp/desertfox-content-hints-amo.png");
      await press_keys("-k", "Escape");
      await poll_until("Escape to end the mark", async () => !(await chrome(confirm_shown)), { timeout_ms: 3000 });
    });
  }
}
