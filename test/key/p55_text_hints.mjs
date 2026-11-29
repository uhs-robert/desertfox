// Text and picture copies on pages of Firefox's own, where only the browser module runs hints: ;yt, ;yh and ;yc copy a box's text, its markup and its selector into the clipboard, ;yi copies a loaded image as an image, and nothing of it goes to the extension.
// A page of the parent process (about:support) and a host of the restricted list (offline, a test host that network.dns.localDomains points at this piece's server). The PDF viewer and Reader View run the same keys through DesertFox's page code and are checked in p54_browser_module_page_code.
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { promisify } from "node:util";
import { module_steps, panel_steps } from "./browser_module_steps.mjs";

export const areas = ["hints", "keys"];

const W = `Services.wm.getMostRecentWindow("navigator:browser")`;
const SESSION_KEY = "desertfox_chrome_hints";
const STATE_KEY = "desertfox_browser_module_state";
const HOST = "texthints.desertfox.test";
const RESTRICTED_PREF = "extensions.webextensions.restrictedDomains";
const TEST_PREFS = [RESTRICTED_PREF, "network.dns.localDomains", "dom.security.https_first"];
// LABELS_SEEN_MS of the module, with a margin.
const LABELS_SEEN_MS = 400;
const label_count = `(async () => [...${W}.document.querySelectorAll(".desertfox-page-hints")].reduce((sum, host) => sum + host.openOrClosedShadowRoot.querySelectorAll(".desertfox-hint").length, 0))()`;
const page_layers = `(async () => ${W}.document.querySelectorAll(".desertfox-page-hints").length)()`;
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
const set_clipboard = (text) => `(async () => Cc["@mozilla.org/widget/clipboardhelper;1"].getService(Ci.nsIClipboardHelper).copyString(${JSON.stringify(text)}))()`;

const PASSWORD_HINT = "x-kde-passwordManagerHint";
// The targets the clipboard offers, read by a client of the session's own display. Firefox's environment names it.
async function clipboard_targets_of(chrome) {
  const env = await chrome(`(async () => ({ WAYLAND_DISPLAY: Services.env.get("WAYLAND_DISPLAY"), XDG_RUNTIME_DIR: Services.env.get("XDG_RUNTIME_DIR") }))()`);
  try {
    const { stdout } = await promisify(execFile)("wl-paste", ["-l"], { env: { PATH: process.env.PATH, ...env }, timeout: 5000 });
    return stdout.split("\n");
  } catch (error) {
    if (error.code === "ENOENT") throw new Error("wl-paste is not installed: this case needs the wl-clipboard package");
    throw error;
  }
}

const has_image = `(async () => Services.clipboard.hasDataMatchingFlavors(["image/png"], Services.clipboard.kGlobalClipboard))()`;
// One red pixel: a picture the page loads from its own origin, and from another one for the refused copy.
const PIXEL_PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==", "base64");

const NOTE_TEXT = "A paragraph of the listing page that a text copy takes whole, with its words kept in order";
const listing_of = (far_origin) => `<!doctype html><html><head><meta charset="utf-8"><title>texts</title>
<style>body { margin: 0; font: 16px sans-serif; } .at { position: absolute; }</style></head><body>
<div id="listing"><p id="note" class="at" style="left: 40px; top: 60px">${NOTE_TEXT}</p><p class="at" style="left: 40px; top: 140px">another paragraph</p>
<img id="near" class="at" style="left: 40px; top: 220px; width: 80px; height: 60px" src="/pic.png"><img id="far" class="at" style="left: 240px; top: 220px; width: 80px; height: 60px" src="${far_origin}/pic.png"></div>
<div style="height: 4000px"></div></body></html>`;

export async function run_cases(context) {
  const { run_case, setup, expect, poll_until, press_keys, sleep, on_teardown } = context;
  const steps = module_steps(context);
  const { chrome, session_value, open_tab, focus_page, close_selected_tab, home, in_selected_page } = steps;

  // A second server on another port is another origin: its picture is the one a copy refuses.
  const far_server = createServer((request, response) => response.writeHead(200, { "content-type": "image/png" }).end(PIXEL_PNG));
  await new Promise((resolve) => far_server.listen(0, "127.0.0.1", resolve));
  on_teardown(() => new Promise((resolve) => far_server.close(resolve)));
  const far_origin = `http://${HOST}:${far_server.address().port}`;
  const server = createServer((request, response) => {
    const path = new URL(request.url, "http://x").pathname;
    if (path === "/pic.png") return response.writeHead(200, { "content-type": "image/png" }).end(PIXEL_PNG);
    response.writeHead(path === "/listing" ? 200 : 404, { "content-type": "text/html; charset=utf-8" }).end(path === "/listing" ? listing_of(far_origin) : "");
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
  // The label nearest the top left corner of the element `selector` names in the page, matched in the window's own pixels with Firefox's numbers on both sides, or null. The page reads from its own process.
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
  async function copy_with(keys, selector, what) {
    await chrome(set_clipboard("before the copy"));
    await start_hints(keys, what);
    const label = await label_on(selector);
    expect(label !== null, `${what}: the target got no label`);
    await press_keys(...label.split(""));
    await poll_until(`${what}: the clipboard to change`, async () => (await chrome(clipboard_text)) !== "before the copy", { timeout_ms: 5000 });
    await expect_ended(what);
    return chrome(clipboard_text);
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
    })()`);
    await steps.turn_on_module();
    await poll_until("the state to say the extension answers page hints", async () => (await session_value(STATE_KEY))?.page_hints === true, { timeout_ms: 5000 });
  });


  const note_of = "#note";

  await tab_case(";yt, ;yh and ;yc on a restricted host copy a paragraph's text, its markup and its selector, with no Enter", async () => {
    await home("th_restricted");
    await open_tab(`${origin}/listing`);
    await poll_until("the listing to load", () => in_selected_page(`(win) => win.document.readyState === "complete" && !!win.document.getElementById("note")`), { timeout_ms: 10000 });
    await focus_page();
    const text = await copy_with([";", "y", "t"], note_of, ";yt");
    expect(text.trim() === NOTE_TEXT, `;yt copied ${JSON.stringify(text)}`);
    const html = await copy_with([";", "y", "h"], note_of, ";yh");
    expect(html.startsWith("<p") && html.includes(NOTE_TEXT) && html.endsWith("</p>"), `;yh copied ${JSON.stringify(html)}`);
    const selector = await copy_with([";", "y", "c"], note_of, ";yc");
    const unique = await in_selected_page(`(win) => { const found = win.document.querySelectorAll(${JSON.stringify(selector)}); return found.length === 1 && found[0].id === "note"; }`);
    expect(unique, `;yc copied ${JSON.stringify(selector)}, which does not name the paragraph alone`);
  });

  await tab_case(";yt on a restricted host copies nothing when the label is not typed: another key ends the session", async () => {
    await home("th_untyped");
    await open_tab(`${origin}/listing`);
    await poll_until("the listing to load", () => in_selected_page(`(win) => win.document.readyState === "complete"`), { timeout_ms: 10000 });
    await focus_page();
    await chrome(set_clipboard("before the copy"));
    await start_hints([";", "y", "t"], ";yt");
    await press_keys("-k", "Escape");
    await expect_ended("an Escape in ;yt");
    expect((await chrome(clipboard_text)) === "before the copy", "the clipboard changed with no pick");
  });

  await tab_case(";yt and ;yc on about:support copy the page's own heading and a selector that names it", async () => {
    await home("th_about");
    await open_tab("about:support");
    await poll_until("about:support to load", () => in_selected_page(`(win) => win.document.readyState === "complete" && !!win.document.querySelector("h1")`), { timeout_ms: 10000 });
    await focus_page();
    const heading = "h1";
    const expected = (await in_selected_page(`(win) => win.document.querySelector("h1").textContent`)).trim();
    const text = await copy_with([";", "y", "t"], heading, ";yt on about:support");
    expect(text.trim() === expected, `;yt copied ${JSON.stringify(text)}, not ${JSON.stringify(expected)}`);
    const selector = await copy_with([";", "y", "c"], heading, ";yc on about:support");
    const names_it = await in_selected_page(`(win) => { const found = win.document.querySelectorAll(${JSON.stringify(selector)}); return found.length === 1 && found[0] === win.document.querySelector("h1"); }`);
    expect(names_it, `;yc copied ${JSON.stringify(selector)}, which does not name the heading alone`);
  });

  // A copy of a private window is sensitive data: GTK adds the target `x-kde-passwordManagerHint`, which `wl-paste -l` lists from the nested session's display. A normal copy lists none.
  await run_case(";yt in a private window copies the page's text as private data", async () => {
    const EXTENSION_ID = "desertfox@uhs-robert";
    const set_access = (allowed) =>
      chrome(`(async () => {
        const { ExtensionPermissions } = ChromeUtils.importESModule("resource://gre/modules/ExtensionPermissions.sys.mjs");
        const { extension } = WebExtensionPolicy.getByID("${EXTENSION_ID}");
        const change = { permissions: ["internal:privateBrowsingAllowed"], origins: [] };
        await (${allowed} ? ExtensionPermissions.add("${EXTENSION_ID}", change, extension) : ExtensionPermissions.remove("${EXTENSION_ID}", change, extension));
      })()`);
    const access_before = await chrome(`(async () => WebExtensionPolicy.getByID("${EXTENSION_ID}").privateBrowsingAllowed)()`);
    on_teardown(() => set_access(access_before));
    await set_access(true);
    on_teardown(() => steps.close_private_windows({ focus_main: true }));
    await chrome(`(async () => {
      const w = ${W}.OpenBrowserWindow({ private: true });
      await new Promise((resolve) => Services.obs.addObserver(function seen(subject) { if (subject === w) { Services.obs.removeObserver(seen, "browser-delayed-startup-finished"); resolve(); } }, "browser-delayed-startup-finished"));
    })()`);
    await poll_until("the private window to be the newest", () => chrome(`(async () => { const { PrivateBrowsingUtils } = ChromeUtils.importESModule("resource://gre/modules/PrivateBrowsingUtils.sys.mjs"); return PrivateBrowsingUtils.isWindowPrivate(${W}); })()`), { timeout_ms: 10000 });
    await poll_until("the private window to hold the focus", () => chrome(`(async () => Services.focus.activeWindow === ${W})()`), { timeout_ms: 10000 });
    const clipboard_targets = () => clipboard_targets_of(chrome);
    await open_tab("about:support");
    await poll_until("about:support to load", () => in_selected_page(`(win) => win.document.readyState === "complete" && !!win.document.querySelector("h1")`), { timeout_ms: 10000 });
    await focus_page();
    const expected = (await in_selected_page(`(win) => win.document.querySelector("h1").textContent`)).trim();
    const text = await copy_with([";", "y", "t"], "h1", ";yt in a private window");
    expect(text.trim() === expected, `;yt copied ${JSON.stringify(text)}, not ${JSON.stringify(expected)}`);
    expect((await clipboard_targets()).includes(PASSWORD_HINT), "the private copy did not offer the password manager hint");
    await chrome(set_clipboard("a normal copy"));
    await sleep(300);
    const normal = await clipboard_targets();
    expect(normal.includes("text/plain") && !normal.includes(PASSWORD_HINT), `a normal copy offered ${JSON.stringify(normal)}`);
  });

  // ;u types `hint --custom ` into the command line, and that command needs a page. The module claims no key for it, so nothing opens on a locked page.
  await tab_case(";u on about:support opens no command line panel and starts no hints", async () => {
    await home("th_custom");
    await open_tab("about:support");
    await poll_until("about:support to load", () => in_selected_page(`(win) => win.document.readyState === "complete"`), { timeout_ms: 10000 });
    await focus_page();
    await press_keys(";", "u");
    await sleep(1000);
    const panel = await panel_steps(context, steps).state();
    expect(panel.state !== "open", `;u opened the command line panel: ${JSON.stringify(panel)}`);
    expect((await chrome(page_layers)) === 0 && (await chrome(held_by)) === null, ";u left hint labels or a key hold behind");
  });

  // The picture copy reads pixels the page already holds, so it runs with the page's own images and refuses another origin's, as a page's own canvas would.
  const pictures_loaded = `(win) => ["near", "far"].every((id) => { const image = win.document.getElementById(id); return image && image.complete && image.naturalWidth > 0; })`;
  async function copy_picture_with(selector, what) {
    await chrome(set_clipboard("before the copy"));
    await start_hints([";", "y", "i"], what);
    const label = await label_on(selector);
    expect(label !== null, `${what}: the image got no label`);
    await press_keys(...label.split(""));
    await expect_ended(what);
  }

  await tab_case(";yi on a restricted host copies the page's own image as an image, and an image of another origin copies nothing", async () => {
    await home("th_picture");
    await open_tab(`${origin}/listing`);
    await poll_until("the pictures to load", () => in_selected_page(pictures_loaded), { timeout_ms: 10000 });
    await focus_page();
    await copy_picture_with("#near", ";yi on the page's own image");
    await poll_until(";yi: the clipboard to hold an image", () => chrome(has_image), { timeout_ms: 5000 });
    await copy_picture_with("#far", ";yi on an image of another origin");
    await sleep(1000);
    expect((await chrome(clipboard_text)) === "before the copy" && !(await chrome(has_image)), "a picture of another origin reached the clipboard");
    await copy_picture_with("#near", ";yi again, to paste");
    await poll_until(";yi: the clipboard to hold an image", () => chrome(has_image), { timeout_ms: 5000 });
    // The copy must paste as an image into the page's own editable box, as a copy from Firefox's Copy Image does.
    await in_selected_page(`(win) => {
      const box = win.document.createElement("div");
      box.id = "df_paste";
      box.contentEditable = "true";
      box.style.cssText = "position: absolute; left: 400px; top: 300px; width: 200px; height: 100px";
      win.document.body.append(box);
      box.focus();
      return win.document.activeElement === box;
    }`);
    await press_keys("-M", "ctrl", "v", "-m", "ctrl");
    await poll_until(";yi: the image to paste into an editable box", () => in_selected_page(`(win) => !!win.document.querySelector("#df_paste img")`), { timeout_ms: 5000 });
    await in_selected_page(`(win) => { win.document.getElementById("df_paste").remove(); return true; }`);
  });

  await tab_case(";yi on about:support copies an image of the page as an image", async () => {
    await home("th_picture_about");
    await open_tab("about:support");
    await poll_until("about:support to load", () => in_selected_page(`(win) => win.document.readyState === "complete" && !!win.document.querySelector("h1")`), { timeout_ms: 10000 });
    await focus_page();
    // The page's own content security policy allows chrome: images only, so the picture is one of Firefox's own.
    await in_selected_page(`(win) => {
      const image = win.document.createElement("img");
      image.id = "df_picture";
      image.style.cssText = "position: fixed; left: 200px; top: 200px; width: 80px; height: 60px; z-index: 99999";
      image.src = "chrome://global/skin/icons/info.svg";
      win.document.body.append(image);
      return true;
    }`);
    await poll_until("the picture to load", () => in_selected_page(`(win) => { const image = win.document.getElementById("df_picture"); return image.complete && image.naturalWidth > 0; }`), { timeout_ms: 5000 });
    await copy_picture_with("#df_picture", ";yi on about:support");
    await poll_until(";yi: the clipboard to hold an image", () => chrome(has_image), { timeout_ms: 5000 });
  });
}
