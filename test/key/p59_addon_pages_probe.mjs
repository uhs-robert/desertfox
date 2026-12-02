// What the browser module reaches on the pages of other add-ons as chrome code sees them: a fixture add-on with a tab page, a sidebar panel, a toolbar popup and an options page.
// Each case asserts one Firefox fact a feature on these pages relies on. DesertFox's own page code on the tab page is p59_addon_tab_pages, in the sidebar panel p59_addon_panel and in the popup p59_addon_popup. The measurements and their reading are in docs/firefox-behavior.md, "Pages of other add-ons".
import { join } from "node:path";
import { install_temporary_addon, evaluate_in_background } from "./rdp.mjs";
import { module_steps, NO_EFFECT_MS } from "./browser_module_steps.mjs";

export const areas = ["keys", "tabs", "scroll"];

const W = `Services.wm.getMostRecentWindow("navigator:browser")`;
const FIXTURE_DIR = join(import.meta.dirname, "fixtures/addon_pages");
const FIXTURE_ID = "key-test-addon-pages@desertfox.test";
const DESERTFOX_ID = "desertfox@uhs-robert";

// Chrome code kept on Services for the cases: where each surface's remote browser is, a frame script that runs a probe body in it, and a recorder of the window's keydowns.
const LIBRARY = `(async () => {
  const w = () => ${W};
  const name = (n) => (n ? n.localName + (n.id ? "#" + n.id : "") : null);
  const surfaces = {
    tab: () => w().gBrowser.selectedBrowser,
    sidebar: () => w().SidebarController.browser.contentDocument?.getElementById("webext-panels-browser"),
    popup: () => [...w().document.querySelectorAll('browser[webextension-view-type="popup"]')].find((one) => one.closest("panel")?.state === "open"),
  };
  // The body is the text of an async function that may use \`content\`, \`Services\` and \`Components\`. The frame script sends its value back.
  const ask = (surface, body) =>
    new Promise((resolve) => {
      const browser = surfaces[surface]();
      if (!browser?.messageManager) return resolve({ error: "no browser for " + surface });
      const mm = browser.messageManager;
      const channel = "addon-probe:" + Math.random();
      const hear = (message) => { clearTimeout(timer); mm.removeMessageListener(channel, hear); resolve(message.data); };
      const timer = setTimeout(() => { mm.removeMessageListener(channel, hear); resolve({ error: "no answer in 8 s" }); }, 8000);
      mm.addMessageListener(channel, hear);
      const script = "(async () => { try { const value = await (async () => {" + body + "})(); sendAsyncMessage(" + JSON.stringify(channel) + ", { value }); } catch (error) { sendAsyncMessage(" + JSON.stringify(channel) + ", { error: String(error) + ' ' + (error.stack ?? '') }); } })();";
      mm.loadFrameScript("data:application/javascript;charset=utf-8," + encodeURIComponent(script), false);
    });
  const keys = { log: [], block: new Set() };
  const on_key = (event) => {
    const entry = { key: event.key, trusted: event.isTrusted, target: name(event.target) };
    if (keys.block.has(event.key)) event.preventDefault();
    entry.prevented = event.defaultPrevented;
    keys.log.push(entry);
  };
  w().addEventListener("keydown", on_key, true);
  Services.addon_probe?.stop?.();
  Services.addon_probe = { surfaces, ask, keys, name, stop: () => { w().removeEventListener("keydown", on_key, true); delete Services.addon_probe; } };
})()`;
const PROBE = "Services.addon_probe";

// Runs in the frame script of a fixture page. It builds the sandbox the module builds for locked pages (page principal and DesertFox's own), reads the page and scrolls it from there, then tries the shim and content.js.
const sandbox_body = (base_url) => `
  const Cu = Components.utils;
  const out = {};
  const page_principal = content.document.nodePrincipal;
  const extension_principal = Services.scriptSecurityManager.createContentPrincipal(Services.io.newURI(${JSON.stringify(base_url)}), page_principal.originAttributes);
  let sandbox;
  try {
    sandbox = Cu.Sandbox([page_principal, extension_principal], { sandboxName: "probe", sandboxPrototype: content, sameZoneAs: content, wantXrays: true, isWebExtensionContentScript: true, wantExportHelpers: true, wantGlobalProperties: ["structuredClone"], originAttributes: page_principal.originAttributes, metadata: { addonId: "desertfox@uhs-robert", "inner-window-id": content.windowGlobalChild.innerWindowId } });
    out.constructed = true;
  } catch (error) {
    return { constructed: false, error: String(error) };
  }
  try {
    out.title = Cu.evalInSandbox("document.title", sandbox);
    out.password_value = Cu.evalInSandbox("document.querySelector('#secret') ? document.querySelector('#secret').value : null", sandbox);
    out.link_count = Cu.evalInSandbox("document.querySelectorAll('a[href]').length", sandbox);
    const before = content.scrollY;
    Cu.evalInSandbox("document.scrollingElement.scrollTop = 150", sandbox);
    out.scrolled_by_sandbox = content.scrollY - before;
    content.scrollTo(0, 0);
    const transport = { extension_id: "desertfox@uhs-robert", base_url: ${JSON.stringify(base_url)}, alive: () => true, call: () => new Promise(() => {}), load_bundle: () => new Promise(() => {}), snapshot: () => undefined, on_snapshot: () => {}, on_push: () => {} };
    Cu.waiveXrays(sandbox).desertfox_locked_transport = Cu.cloneInto(transport, sandbox, { cloneFunctions: true });
    for (const file of ["locked_shim.js", "content.js"]) {
      try {
        const script = await ChromeUtils.compileScript(${JSON.stringify(base_url)} + file);
        script.executeInGlobal(sandbox);
        out[file] = "ran";
      } catch (error) {
        out[file] = "threw " + String(error).slice(0, 200);
      }
    }
    out.page_attributes = [...content.document.documentElement.attributes].map((attribute) => attribute.name).filter((attribute) => attribute.startsWith("data-desertfox"));
    out.csp = content.document.cspJSON ?? null;
  } catch (error) {
    out.error = String(error);
  } finally {
    Cu.nukeSandbox(sandbox);
  }
  return out;
`;

export async function run_cases(context) {
  const { run_case, setup, expect, poll_until, press_keys, sleep, run_line, on_teardown, rdp } = context;
  const steps = module_steps(context);
  const { chrome, open_tab, home } = steps;
  const in_background = (code) => evaluate_in_background(rdp, FIXTURE_ID, code);
  const ask = (surface, body) => chrome(`(async () => ${PROBE}.ask(${JSON.stringify(surface)}, ${JSON.stringify(body)}))()`);
  const fixture_url = (file) => chrome(`(async () => WebExtensionPolicy.getByID("${FIXTURE_ID}").getURL(${JSON.stringify(file)}))()`);
  const key_log = () => chrome(`(async () => JSON.stringify(${PROBE}.keys.log))()`).then(JSON.parse);
  const clear_log = () => chrome(`(async () => { ${PROBE}.keys.log.length = 0; })()`);
  const block_keys = (...keys) => chrome(`(async () => { ${PROBE}.keys.block = new Set(${JSON.stringify(keys)}); })()`);
  const page_keys = async (surface) => (await ask(surface, `return content.document.documentElement.dataset.keys ?? ""`)).value;
  const clear_page_keys = (surface) => ask(surface, `delete content.document.documentElement.dataset.keys; return true`);
  const scroll_of = async (surface) => (await ask(surface, `return content.scrollY`)).value;
  const focus_in = (surface, selector) => ask(surface, `${selector ? `content.document.querySelector(${JSON.stringify(selector)}).focus();` : "content.focus();"} return { focused: content.document.hasFocus(), active: content.document.activeElement?.id || content.document.activeElement?.localName }`);

  // The sidebar panel and the toolbar popup show the page that `page` names. The swap is global, so a case sets it before it opens the surface.
  const set_fixture_page = async (file) => {
    const url = await fixture_url(file);
    await in_background(`(async () => { await browser.sidebarAction.setPanel({ panel: ${JSON.stringify(url)} }); await browser.browserAction.setPopup({ popup: ${JSON.stringify(url)} }); return true; })()`);
  };
  const show_sidebar = async () => {
    await chrome(`(async () => {
      const w = ${W};
      w.focus();
      const id = [...w.SidebarController.sidebars.keys()].find((key) => key.includes("key-test-addon-pages"));
      if (!id) throw new Error("no sidebar for the fixture: " + [...w.SidebarController.sidebars.keys()]);
      await w.SidebarController.show(id);
    })()`);
    on_teardown(() => chrome(`(async () => { const w = ${W}; if (w.SidebarController.isOpen) w.SidebarController.hide(); })()`));
    await poll_until("the fixture panel to load", async () => ((await ask("sidebar", `return content.document.readyState + " " + content.location.protocol`).catch(() => ({}))).value ?? "").startsWith("complete moz-extension"), { timeout_ms: 8000 });
  };
  const hide_sidebar = () => chrome(`(async () => { const w = ${W}; if (w.SidebarController.isOpen) w.SidebarController.hide(); w.gBrowser.selectedBrowser.focus(); })()`);
  const popup_state = () => chrome(`(async () => { const panel = [...${W}.document.querySelectorAll('browser[webextension-view-type="popup"]')].map((one) => one.closest("panel")).find(Boolean); return panel?.state ?? "none"; })()`);
  const open_popup = async () => {
    await in_background(`browser.browserAction.openPopup().then(() => true)`);
    await poll_until("the popup to open and load", async () => ((await ask("popup", `return content.document.readyState + " " + content.location.protocol`).catch(() => ({}))).value ?? "").startsWith("complete moz-extension"), { timeout_ms: 8000 });
  };
  const close_popup = () => chrome(`(async () => { for (const panel of ${W}.document.querySelectorAll("panel")) if (panel.state !== "closed" && panel.querySelector('browser[webextension-view-type="popup"]')) panel.hidePopup(); })()`);
  // A case that fails with a popup, a panel or a tab left open would hold the focus from the next one.
  const surface_case = (name, body) =>
    run_case(name, async () => {
      const tabs_before = await chrome(`(async () => ${W}.gBrowser.tabs.length)()`);
      try {
        await body();
      } finally {
        await close_popup();
        await chrome(`(async () => { const w = ${W}; if (w.SidebarController.isOpen) w.SidebarController.hide(); w.document.getElementById("desertfox-cmdline-panel")?.hidePopup?.(); while (w.gBrowser.tabs.length > ${tabs_before}) w.gBrowser.removeTab(w.gBrowser.tabs.at(-1)); })()`);
      }
    });
  // With page code in a panel or popup DesertFox takes the keys there, the page sees none of them, and Escape is the module's. The harness sets the setting back.
  const page_code_off = async () => {
    await run_line(":set browser_module_addons false");
    await poll_until("the setting to be off", async () => (await steps.session_value("desertfox_browser_module_snapshot_config"))?.value?.settings?.browser_module_addons === false, { timeout_ms: 8000 });
  };
  // Real focus into the surface's remote browser, then the page's own focus on `selector` (or on the document).
  const focus_surface = async (surface, selector) => {
    await chrome(`(async () => {
      const w = ${W};
      w.focus();
      if (${JSON.stringify(surface)} === "sidebar") w.SidebarController.browser.focus();
      ${PROBE}.surfaces[${JSON.stringify(surface)}]().focus();
    })()`);
    await sleep(150);
    return focus_in(surface, selector);
  };

  await setup("turn the module on, install the fixture add-on and hook the window", async () => {
    await steps.turn_on_module();
    await install_temporary_addon(rdp, FIXTURE_DIR);
    on_teardown(() => chrome(`(async () => { const { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs"); await (await AddonManager.getAddonByID("${FIXTURE_ID}"))?.uninstall(); })()`));
    await chrome(LIBRARY);
    on_teardown(() => chrome(`(async () => { ${PROBE}?.stop(); })()`));
    await set_fixture_page("password.html");
  });

  const desertfox_base = () => chrome(`(async () => WebExtensionPolicy.getByID("${DESERTFOX_ID}").getURL(""))()`);
  const parent_pid = () => chrome(`(async () => Services.appinfo.processID)()`);
  // The frame script of the surface's browser reads the login form and scrolls the page. The sandbox of the page's and DesertFox's principals, as the module builds it for a locked page, does the same and runs DesertFox's shim and content.js with a transport that answers nothing.
  async function reaches_page(surface) {
    const frame = (await ask(surface, `const secret = content.document.querySelector("#secret"); const before = content.scrollY; content.scrollTo(0, 120); const moved = content.scrollY - before; content.scrollTo(0, 0); return { remote_type: Services.appinfo.remoteType, pid: Services.appinfo.processID, secret: secret.value, moved }`)).value;
    expect(frame?.remote_type === "extension" && frame.pid !== (await parent_pid()), `${surface}: the frame script ran as ${JSON.stringify(frame)}, not in the extension process`);
    expect(frame.secret === "made-up-secret-0000" && frame.moved === 120, `${surface}: the frame script read or scrolled wrong: ${JSON.stringify(frame)}`);
    const sandboxed = (await ask(surface, sandbox_body(await desertfox_base()))).value;
    expect(sandboxed?.constructed === true && sandboxed.password_value === "made-up-secret-0000" && sandboxed.scrolled_by_sandbox === 150, `${surface}: the sandbox did not read and scroll the page: ${JSON.stringify(sandboxed)}`);
    expect(sandboxed["locked_shim.js"] === "ran" && sandboxed["content.js"] === "ran", `${surface}: DesertFox's files did not run in the sandbox: ${JSON.stringify(sandboxed)}`);
  }

  await surface_case("an add-on's tab page: a frame script and the sandbox read and scroll it, password field and all", async () => {
    await home("p59_tab");
    await open_tab(await fixture_url("password.html"), { loaded: (spec) => spec.startsWith("moz-extension:") });
    await reaches_page("tab");
  });

  await surface_case("an add-on's sidebar panel: the window sees a real key before the panel and can stop it, and a frame script and the sandbox read the panel", async () => {
    await home("p59_side");
    await page_code_off();
    await show_sidebar();
    const places = await chrome(`(async () => ({ outer: ${W}.SidebarController.browser.remoteType ?? null, inner: ${PROBE}.surfaces.sidebar().remoteType }))()`);
    expect(places.outer === null && places.inner === "extension", `the panel's browsers are ${JSON.stringify(places)}`);
    await focus_surface("sidebar");
    await clear_log();
    await clear_page_keys("sidebar");
    await press_keys("x");
    await poll_until("the panel to see x", async () => (await page_keys("sidebar")) === "x", { timeout_ms: 3000 });
    expect((await key_log()).some((entry) => entry.key === "x" && entry.target === "browser#webext-panels-browser"), `the window did not see x: ${JSON.stringify(await key_log())}`);
    await block_keys("y");
    await press_keys("y");
    await sleep(NO_EFFECT_MS);
    expect((await page_keys("sidebar")) === "x" && (await key_log()).some((entry) => entry.key === "y" && entry.prevented), `the window's preventDefault on y did not keep it from the panel: page ${await page_keys("sidebar")}, ${JSON.stringify(await key_log())}`);
    await block_keys();
    await set_fixture_page("password.html");
    await chrome(`(async () => { const w = ${W}; w.SidebarController.hide(); })()`);
    await show_sidebar();
    await reaches_page("sidebar");
  });

  await surface_case("an add-on's toolbar popup stays open when the window takes a key, when a label is added to its page, and when the module's command line panel opens over a locked page", async () => {
    await home("p59_popup");
    await page_code_off();
    await open_tab("about:robots");
    await open_popup();
    expect((await popup_state()) === "open", "the popup did not open");
    await clear_page_keys("popup");
    await block_keys("y");
    await press_keys("y");
    await sleep(NO_EFFECT_MS);
    await block_keys();
    expect((await page_keys("popup")) === "" && (await popup_state()) === "open", `the popup after a key the window took: state ${await popup_state()}, page keys ${await page_keys("popup")}`);
    await ask("popup", `const label = content.document.createElement("div"); label.textContent = "a"; label.style.cssText = "position:fixed;left:150px;top:20px;background:green"; content.document.body.append(label); return true;`);
    await sleep(NO_EFFECT_MS);
    expect((await popup_state()) === "open", "a label added to the popup's page closed it");
    // The focus goes to the locked page under the popup. The popup stays open, and the module's `:` opens its command line panel over it.
    await chrome(`(async () => { ${W}.gBrowser.selectedBrowser.focus(); })()`);
    await sleep(NO_EFFECT_MS);
    expect((await popup_state()) === "open", "moving the focus to the page closed the popup");
    await press_keys(":");
    await poll_until("the command line panel to open", async () => (await chrome(`(async () => ${W}.document.getElementById("desertfox-cmdline-panel")?.state ?? "none")()`)) === "open", { timeout_ms: 5000 });
    expect((await popup_state()) === "open", "the command line panel closed the popup");
    await press_keys("-k", "Escape");
    await chrome(`(async () => { ${W}.document.getElementById("desertfox-cmdline-panel")?.hidePopup?.(); })()`);
    await chrome(`(async () => { const w = ${W}; w.gBrowser.selectedTab = w.gBrowser.tabs[0]; })()`);
    await set_fixture_page("password.html");
    await close_popup();
    await open_popup();
    await reaches_page("popup");
  });

  await surface_case("an add-on's options page in about:addons is a remote extension browser in a parent-process page, and a frame script and the sandbox read it", async () => {
    await home("p59_options");
    await open_tab("about:addons");
    await chrome(`(async () => { const b = ${W}.gBrowser.selectedBrowser; await b.contentWindow.loadView("detail/" + encodeURIComponent("${FIXTURE_ID}") + "/preferences"); })()`);
    await poll_until("the options page to show in about:addons", () => chrome(`(async () => !!${W}.gBrowser.selectedBrowser.contentDocument.getElementById("addon-inline-options")?.currentURI?.spec.startsWith("moz-extension:"))()`), { timeout_ms: 8000 });
    const place = await chrome(`(async () => { const b = ${W}.gBrowser.selectedBrowser; const options = b.contentDocument.getElementById("addon-inline-options"); Services.addon_probe.surfaces.options = () => options; return { page_remote: b.isRemoteBrowser, options_remote_type: options.remoteType }; })()`);
    expect(place.page_remote === false && place.options_remote_type === "extension", `about:addons and its options browser are ${JSON.stringify(place)}`);
    const frame = (await ask("options", `return { remote_type: Services.appinfo.remoteType, addon_id: content.document.nodePrincipal.addonId, url: content.location.href }`)).value;
    expect(frame?.remote_type === "extension" && frame.addon_id === FIXTURE_ID, `the frame script ran as ${JSON.stringify(frame)}`);
  });

  await surface_case("an add-on page that forbids frames still takes an iframe of DesertFox's command line made by a frame script or by the sandbox", async () => {
    await home("p59_csp");
    await open_tab(await fixture_url("csp.html"), { loaded: (spec) => spec.startsWith("moz-extension:") });
    const base = await desertfox_base();
    const made = (host) => `const frame = ${host}.document.createElement("iframe"); frame.id = "p59frame"; frame.src = ${JSON.stringify(base)} + "cmdline.html"; content.document.body.append(frame); await new Promise((resolve) => { frame.addEventListener("load", resolve); content.setTimeout(resolve, 4000); }); return content.document.getElementById("p59frame").contentWindow.location.href;`;
    const by_frame_script = (await ask("tab", made("content"))).value;
    expect(by_frame_script === `${base}cmdline.html`, `the frame script's iframe is at ${by_frame_script}`);
    const by_sandbox = (await ask("tab", `
      const Cu = Components.utils;
      const principal = content.document.nodePrincipal;
      const sandbox = Cu.Sandbox([principal, Services.scriptSecurityManager.createContentPrincipal(Services.io.newURI(${JSON.stringify(base)}), principal.originAttributes)], { sandboxPrototype: content, sameZoneAs: content, wantXrays: true, isWebExtensionContentScript: true, wantExportHelpers: true, originAttributes: principal.originAttributes, metadata: { addonId: "desertfox@uhs-robert" } });
      Cu.evalInSandbox("document.getElementById('p59frame')?.remove(); var frame = document.createElement('iframe'); frame.id = 'p59frame'; frame.src = '" + ${JSON.stringify(base)} + "cmdline.html'; document.body.append(frame);", sandbox);
      await new Promise((resolve) => content.setTimeout(resolve, 2500));
      Cu.nukeSandbox(sandbox);
      return content.document.getElementById("p59frame").contentWindow.location.href;`)).value;
    expect(by_sandbox === `${base}cmdline.html`, `the sandbox's iframe is at ${by_sandbox}`);
  });
}
