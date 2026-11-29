// Frame hints on locked pages (browser_module/desertfox-chrome-hints.js and desertfox-content-hints.js): ;ff focuses a frame, ;hf hovers it and ;yf copies its address, ;of opens the DevTools inspector on it, and gF and ;fF take the focus back.
// On about:addons (a parent-process page) the piece adds a remote <browser> and an iframe to the page, and checks that keys from a focused remote frame still reach the module.
// On a restricted host (offline, a test host that network.dns.localDomains points at this piece's server) the frame is an iframe of the page.
import { createServer } from "node:http";
import { module_steps } from "./browser_module_steps.mjs";
import { evaluate_in_browsing_context } from "./rdp.mjs";

export const areas = ["hints", "keys"];

const W = `Services.wm.getMostRecentWindow("navigator:browser")`;
const SESSION_KEY = "desertfox_chrome_hints";
const HOST = "frames.desertfox.test";
// Another site, so its frame runs in another process.
const FAR_HOST = "embed.cross.test";
const RESTRICTED_PREF = "extensions.webextensions.restrictedDomains";
const WATCHED_EVENTS = ["mouseover", "mousemove", "pointerover", "pointermove", "click", "mousedown"];
const TEST_PREFS = [RESTRICTED_PREF, "network.dns.localDomains", "dom.security.https_first"];
// LABELS_SEEN_MS of the module, with a margin.
const LABELS_SEEN_MS = 400;
const FRAME_ADDRESS = "https://frame.desertfox.test/inner";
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
// Chrome code: the label drawn at the top left of the element of the selected tab's page with this id, in the window's pixels as Firefox reports them, or null.
const label_on_chrome_element = (id) => `(async () => {
  const w = ${W};
  const el = w.gBrowser.selectedBrowser.contentDocument.getElementById(${JSON.stringify(id)});
  if (!el) return null;
  const quad = el.getBoxQuads({ relativeTo: w.document })[0].getBounds();
  const x = Math.max(0, Math.round(quad.left)), y = Math.max(0, Math.round(quad.top));
  let best = null, best_distance = Infinity;
  for (const host of w.document.querySelectorAll(".desertfox-page-hints")) for (const node of host.openOrClosedShadowRoot.querySelectorAll(".desertfox-hint")) {
    const box = node.getBoundingClientRect();
    const distance = Math.abs(box.left - x) + Math.abs(box.top - y);
    if (distance < best_distance) [best, best_distance] = [node.textContent, distance];
  }
  return best_distance <= 3 ? best : null;
})()`;

const outer_page = (far_origin) => `<!doctype html><html><head><meta charset="utf-8"><title>frames</title>
<style>body { margin: 0; font: 16px sans-serif; } iframe { position: absolute; left: 40px; top: 40px; width: 300px; height: 120px; }</style></head><body>
<iframe id="inner" src="/inner" onmouseover="document.title = 'hovered'" onclick="document.title = 'clicked'"></iframe>
<iframe id="far" src="${far_origin}/inner" style="top: 200px"></iframe>
<div style="height: 4000px"></div></body></html>`;
// The frame's own page notes every mouse event it sees, so a hover that reached into it shows.
const INNER = `<!doctype html><html><body><p>inner frame</p><input id="inner_field" type="text">
<script>for (const type of ${JSON.stringify(WATCHED_EVENTS)}) addEventListener(type, () => document.documentElement.setAttribute("data-" + type, "1"), true);</script></body></html>`;

export async function run_cases(context) {
  const { run_case, setup, expect, poll_until, press_keys, sleep, on_teardown } = context;
  const steps = module_steps(context);
  const { chrome, session_value, open_tab, focus_page, close_selected_tab, home, in_selected_page, switches_one } = steps;

  const server = createServer((request, response) => {
    const path = new URL(request.url, "http://x").pathname;
    const body = path === "/outer" ? outer_page(`http://${FAR_HOST}:${server.address().port}`) : path === "/inner" ? INNER : undefined;
    response.writeHead(body === undefined ? 404 : 200, { "content-type": "text/html; charset=utf-8" }).end(body ?? "");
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
  async function pick_chrome_element(id) {
    const label = await chrome(label_on_chrome_element(id));
    expect(label !== null, `${id} got no label`);
    await press_keys(...label.split(""));
  }

  await setup("turn the module on, and point the test host at this piece's server as a restricted host", async () => {
    const read_pref = `(name) => !Services.prefs.prefHasUserValue(name) ? null : Services.prefs.getPrefType(name) === Services.prefs.PREF_BOOL ? Services.prefs.getBoolPref(name) : Services.prefs.getStringPref(name)`;
    const saved = await chrome(`(async () => Object.fromEntries(${JSON.stringify(TEST_PREFS)}.map((name) => [name, (${read_pref})(name)])))()`);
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
      Services.prefs.setStringPref("network.dns.localDomains", "${HOST},${FAR_HOST}");
      Services.prefs.setStringPref("${RESTRICTED_PREF}", Services.prefs.getStringPref("${RESTRICTED_PREF}", "") + ",${HOST}");
      Services.prefs.setBoolPref("dom.security.https_first", false);
    })()`);
    await steps.turn_on_module();
    await poll_until("the state to say the extension answers page hints", async () => (await session_value("desertfox_browser_module_state"))?.page_hints === true, { timeout_ms: 5000 });
  });

  // The page's own document is the chrome document of about:addons. The remote frame is a <browser> in another process, as an add-on's options page is there.
  const add_frames = () =>
    chrome(`(async () => {
      const w = ${W};
      const doc = w.gBrowser.selectedBrowser.contentDocument;
      const remote = doc.createXULElement("browser");
      for (const [name, value] of Object.entries({ type: "content", remote: "true", id: "fh-remote", style: "position: fixed; left: 60px; top: 120px; width: 300px; height: 100px; background: white; z-index: 99999", src: "data:text/html," + encodeURIComponent('<body><p>remote frame</p><input id="f"></body>') })) remote.setAttribute(name, value);
      const inline = doc.createElement("iframe");
      for (const [name, value] of Object.entries({ id: "fh-inline", src: "${FRAME_ADDRESS}", style: "position: fixed; left: 60px; top: 300px; width: 300px; height: 100px; z-index: 99999" })) inline.setAttribute(name, value);
      inline.addEventListener("mouseover", () => inline.setAttribute("data-hovered", "1"));
      inline.addEventListener("click", () => inline.setAttribute("data-clicked", "1"));
      doc.body.append(remote, inline);
      await new Promise((resolve) => w.setTimeout(resolve, 1500));
      return { remote: remote.isRemoteBrowser };
    })()`);
  const addons_state = () =>
    chrome(`(async () => {
      const doc = ${W}.gBrowser.selectedBrowser.contentDocument;
      return { active: doc.activeElement?.id ?? doc.activeElement?.localName, hovered: doc.getElementById("fh-inline")?.getAttribute("data-hovered"), clicked: doc.getElementById("fh-inline")?.getAttribute("data-clicked") };
    })()`);
  async function open_addons() {
    await home("fh_addons");
    await open_tab("about:addons");
    await sleep(1200);
    const added = await add_frames();
    expect(added.remote === true, "the added <browser> is not remote");
    await focus_page();
  }

  await tab_case(";ff on about:addons focuses a remote frame, and keys typed in it still reach the module", async () => {
    await open_addons();
    await start_hints([";", "f", "f"], ";ff");
    await pick_chrome_element("fh-remote");
    await poll_until("the remote frame to hold the focus", async () => (await addons_state()).active === "fh-remote", { timeout_ms: 3000 });
    await expect_ended(";ff pick");
    // A key typed in the remote frame is the module's: J switches the tab.
    await switches_one("J with a remote frame focused");
  });

  await tab_case("a j typed in a field of a focused remote frame types into the field and runs no key of the module", async () => {
    await open_addons();
    await start_hints([";", "f", "f"], ";ff");
    await pick_chrome_element("fh-remote");
    await poll_until("the remote frame to hold the focus", async () => (await addons_state()).active === "fh-remote", { timeout_ms: 3000 });
    const remote_value = async () => {
      const where = await chrome(`(async () => { const b = ${W}.gBrowser.selectedBrowser.contentDocument.getElementById("fh-remote"); return { context_id: b.browsingContext.id, pid: b.browsingContext.currentWindowGlobal?.domProcess?.osPid ?? null }; })()`);
      return evaluate_in_browsing_context(context.rdp, where, `(win) => ({ value: win.document.getElementById("f").value, active: win.document.activeElement?.id ?? null })`);
    };
    const where = await chrome(`(async () => { const b = ${W}.gBrowser.selectedBrowser.contentDocument.getElementById("fh-remote"); return { context_id: b.browsingContext.id, pid: b.browsingContext.currentWindowGlobal?.domProcess?.osPid ?? null }; })()`);
    await evaluate_in_browsing_context(context.rdp, where, `(win) => { win.document.getElementById("f").focus(); return true; }`);
    await poll_until("the remote field to hold the focus", async () => (await remote_value()).active === "f", { timeout_ms: 5000 });
    await steps.watch_switches();
    await press_keys("j", "J");
    await sleep(600);
    expect((await remote_value()).value === "jJ", `the remote field holds ${JSON.stringify((await remote_value()).value)} and not "jJ": the module took the keys`);
    expect((await steps.switch_count()) === 0, "J in the remote field switched the tab");
  });

  for (const keys of [["g", "F"], [";", "f", "F"]]) {
    await tab_case(`${keys.join("")} takes the focus from a remote frame of about:addons`, async () => {
      await open_addons();
      await start_hints([";", "f", "f"], ";ff");
      expect((await chrome(label_on_chrome_element("fh-inline"))) === null, "an iframe of the page's own process got a focus label");
      await pick_chrome_element("fh-remote");
      await poll_until("the remote frame to hold the focus", async () => (await addons_state()).active === "fh-remote", { timeout_ms: 3000 });
      await press_keys(...keys);
      await poll_until(`${keys.join("")} to take the focus from the frame`, async () => (await addons_state()).active !== "fh-remote", { timeout_ms: 3000 });
    });
  }

  await tab_case(";hf on about:addons sends a mouse move to the frame element and clicks nothing, and ;yf copies the frame's address", async () => {
    await open_addons();
    await start_hints([";", "h", "f"], ";hf");
    await pick_chrome_element("fh-inline");
    await poll_until("the iframe's mouseover", async () => (await addons_state()).hovered === "1", { timeout_ms: 5000 });
    await expect_ended(";hf pick");
    expect((await addons_state()).clicked === null, "the hover clicked the frame");
    await chrome(`(async () => { Services.clipboard.emptyClipboard?.(Services.clipboard.kGlobalClipboard); })()`);
    await start_hints([";", "y", "f"], ";yf");
    const labelled = await chrome(label_on_chrome_element("fh-remote"));
    expect(labelled === null, "a remote frame with no web address got a copy label");
    await pick_chrome_element("fh-inline");
    await poll_until("the copy", async () => (await chrome(clipboard_text)) === FRAME_ADDRESS, { timeout_ms: 5000 });
    await expect_ended(";yf pick");
  });

  const frame_state = () => in_selected_page(`(win) => ({ active: win.document.activeElement?.localName, title: win.document.title })`);
  async function open_outer() {
    await home("fh_restricted");
    await open_tab(`${origin}/outer`);
    await poll_until("the page to load", () => in_selected_page(`(win) => win.document.readyState === "complete" && !!win.document.getElementById("inner")`), { timeout_ms: 10000 });
    await focus_page();
  }
  // The label over the page's frame, as p55_state_hints finds it.
  async function pick_page_frame(id = "inner") {
    const where = await in_selected_page(`(win) => { const rect = win.document.getElementById(${JSON.stringify(id)}).getBoundingClientRect(); return { left: rect.left, top: rect.top, dpr: win.devicePixelRatio }; }`);
    const label = await chrome(`(async () => {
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
    expect(label !== null, "the iframe got no label");
    await press_keys(...label.split(""));
  }

  await tab_case(";ff on a restricted host focuses the iframe, J still reaches the module, and gF takes the focus back to the page", async () => {
    await open_outer();
    await start_hints([";", "f", "f"], ";ff");
    await pick_page_frame();
    await poll_until("the iframe to hold the focus", async () => (await frame_state()).active === "iframe", { timeout_ms: 5000 });
    await expect_ended(";ff pick");
    await switches_one("J with the iframe focused");
    await switches_one("K back", ["K"]);
    await press_keys("g", "F");
    await poll_until("gF to take the focus from the iframe", async () => (await frame_state()).active !== "iframe", { timeout_ms: 5000 });
  });

  await tab_case(";ff on a frame of another site focuses it, J still reaches the module, and gF takes the focus back", async () => {
    await open_outer();
    await start_hints([";", "f", "f"], ";ff");
    await pick_page_frame("far");
    await poll_until("the far iframe to hold the focus", async () => (await frame_state()).active === "iframe", { timeout_ms: 5000 });
    await expect_ended(";ff pick");
    expect(await in_selected_page(`(win) => win.document.getElementById("far").contentDocument === null`), "the far frame is not cross-origin");
    await switches_one("J with the far iframe focused");
    await switches_one("K back", ["K"]);
    await press_keys("g", "F");
    await poll_until("gF to take the focus from the far iframe", async () => (await frame_state()).active !== "iframe", { timeout_ms: 5000 });
  });

  await tab_case(";hf on a restricted host hovers the iframe element with no click, and ;yf copies its address", async () => {
    await open_outer();
    await start_hints([";", "h", "f"], ";hf");
    await pick_page_frame();
    await poll_until("the iframe's mouseover", async () => (await frame_state()).title === "hovered", { timeout_ms: 5000 });
    await expect_ended(";hf pick");
    expect((await frame_state()).title === "hovered", "the click handler ran or the title changed");
    const inner_events = await in_selected_page(`(win) => ${JSON.stringify(WATCHED_EVENTS)}.filter((type) => win.document.getElementById("inner").contentDocument.documentElement.hasAttribute("data-" + type))`);
    expect(inner_events.length === 0, `the frame's own document saw ${inner_events.join(", ")}`);
    await chrome(`(async () => { Services.clipboard.emptyClipboard?.(Services.clipboard.kGlobalClipboard); })()`);
    await start_hints([";", "y", "f"], ";yf");
    await pick_page_frame();
    await poll_until("the copy", async () => (await chrome(clipboard_text)) === `${origin}/inner`, { timeout_ms: 5000 });
    await expect_ended(";yf pick");
  });

  // The Inspector's selected node, read in chrome as the frame element's own id. The first toolbox takes longer than one debugger call, so a read only polls.
  const DEVTOOLS = `const { require } = ChromeUtils.importESModule("resource://devtools/shared/loader/Loader.sys.mjs"); const { gDevTools } = require("devtools/client/framework/devtools");`;
  const inspected_id = () => chrome(`(async () => { ${DEVTOOLS} return gDevTools.getToolboxForTab(${W}.gBrowser.selectedTab)?.getPanel("inspector")?.selection?.nodeFront?.id ?? null; })()`);
  const close_toolbox = () => chrome(`(async () => { ${DEVTOOLS} for (const tab of ${W}.gBrowser.tabs) await gDevTools.closeToolboxForTab(tab); })()`);
  async function expect_inspected(id, what) {
    await poll_until(`${what}: the Inspector to select ${id}`, async () => (await inspected_id()) === id, { timeout_ms: 20000 });
    await expect_ended(what);
  }

  await tab_case(";of on about:addons opens the Inspector on the picked iframe and on the picked remote frame", async () => {
    on_teardown(close_toolbox);
    await open_addons();
    for (const id of ["fh-inline", "fh-remote"]) {
      await start_hints([";", "o", "f"], ";of");
      await pick_chrome_element(id);
      await expect_inspected(id, `;of on ${id}`);
      await close_toolbox();
      await focus_page();
    }
  });

  await tab_case(";of on a restricted host opens the Inspector on the picked iframe, from the frame script's reference", async () => {
    on_teardown(close_toolbox);
    await open_outer();
    await start_hints([";", "o", "f"], ";of");
    await pick_page_frame();
    await expect_inspected("inner", ";of on the restricted host");
  });
}
