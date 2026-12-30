// The browser module's half of the AI chatbot's page (browser_module/desertfox-chat-page.js), on a local page set as the chatbot's provider. Each case writes the request into the module's message list as the extension would and reads the reply. The extension answers the page's own messages meanwhile (p76_chat_page covers that end).
// Which document the module takes, through navigation, a provider change, a close and a reopen; a bundle load into Firefox's own content script there, once per document; and the caret sheet, which goes when the page leaves, the pref goes off or page code goes off.
import { createServer } from "node:http";
import { evaluate_in_browsing_context } from "./rdp.mjs";
import { module_steps } from "./browser_module_steps.mjs";

export const areas = ["module", "bundles", "vim"];

const W = `Services.wm.getMostRecentWindow("navigator:browser")`;
const FROM_EXTENSION_KEY = "desertfox_browser_module_from_extension";
const FROM_MODULE_KEY = "desertfox_browser_module_from_module";
const CONFIG_SNAPSHOT_KEY = "desertfox_browser_module_snapshot_config";
const HIDDEN_CARET = "rgba(0, 0, 0, 0)";
const CHAT_BROWSER = (win) => `(() => [...(${win}.SidebarController.browser.contentDocument?.querySelectorAll("#browser-container > browser") ?? [])][0])()`;
// DesertFox's keydown listeners in the content script of the page: Firefox's content script sandbox names the add-on.
const CONTENT_SCRIPT_LISTENERS = `(win) => {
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
const PROVIDER_PAGE = (title) => `<!doctype html><title>${title}</title><p><textarea id="ta" rows="3">alpha beta gamma</textarea></p><p><input id="em" type="email" value="fox@example.org"></p><p><a id="next" href="/chat/next">next</a></p><iframe id="inner" srcdoc="<p>inner</p>"></iframe>`;

export async function run_cases(context) {
  const { run_case, setup, expect, poll_until, press_keys, sleep, run_line, rdp, on_teardown } = context;
  const steps = module_steps(context);
  const { chrome, home, session_value, set_session_value } = steps;
  const server = createServer((request, response) => response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(PROVIDER_PAGE(request.url)));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  on_teardown(() => new Promise((resolve) => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;

  const chat_where = (win = W) => chrome(`(async () => { const b = ${CHAT_BROWSER(win)}; const g = b?.browsingContext?.currentWindowGlobal; return g ? { context_id: b.browsingContext.id, pid: g.domProcess?.osPid ?? 0, browser_id: b.browserId, inner: g.innerWindowId, spec: g.documentURI.spec } : null; })()`);
  const in_chat = async (code, win = W) => {
    const where = await chat_where(win);
    return where?.pid ? evaluate_in_browsing_context(rdp, where, code) : null;
  };
  // Firefox's documentId of the chatbot's top document, or of its iframe, as the page's own message carries it.
  const document_id = (of_frame = false) =>
    chrome(`(async () => {
      const { ExtensionDocumentId } = ChromeUtils.importESModule("resource://gre/modules/ExtensionDocumentId.sys.mjs");
      const context = ${CHAT_BROWSER(W)}.browsingContext;
      const global = ${of_frame} ? context.children[0]?.currentWindowGlobal : context.currentWindowGlobal;
      return ExtensionDocumentId.getDocumentId(global.innerWindowId);
    })()`);
  const tab_document_id = () => chrome(`(async () => { const { ExtensionDocumentId } = ChromeUtils.importESModule("resource://gre/modules/ExtensionDocumentId.sys.mjs"); return ExtensionDocumentId.getDocumentId(${W}.gBrowser.selectedBrowser.browsingContext.currentWindowGlobal.innerWindowId); })()`);

  let next_request = 0;
  // A request as the extension writes it, then the module's reply to it.
  async function ask(kind, args) {
    const id = `kt_chat_${next_request++}`;
    const list = (await session_value(FROM_EXTENSION_KEY)) ?? [];
    await set_session_value(FROM_EXTENSION_KEY, [...list.slice(-8), { v: 1, id, kind, args, sent_at: Date.now() }]);
    let reply;
    await poll_until(`the module's reply to ${kind}`, async () => (reply = ((await session_value(FROM_MODULE_KEY)) ?? []).find((message) => message.reply_to === id)) !== undefined, { timeout_ms: 8000 });
    return { ok: reply.ok, ...(reply.error === undefined ? {} : { error: reply.error }), ...(reply.value === undefined ? {} : { value: reply.value }) };
  }
  const find = (document) => ask("chat_page.find", { document });
  const load = (document, bundle) => ask("chat_page.load", { document, bundle });
  const caret = (document, hidden) => ask("chat_page.caret", { document, hidden });
  const caret_color = (win = W) => in_chat(`(win) => win.getComputedStyle(win.document.getElementById("em")).caretColor`, win);
  // The email box takes the focus in the chatbot's page, which needs the focus itself for :focus.
  async function focus_email(win = W) {
    await chrome(`(async () => { const w = ${win}; w.focus(); ${CHAT_BROWSER(win)}.focus(); })()`);
    expect((await in_chat(`(win) => { win.focus(); const box = win.document.getElementById("em"); box.focus(); return box.matches(":focus"); }`, win)) === true, "the chatbot page's email box did not take the focus");
  }
  const caret_is = (expected, what, win = W) =>
    poll_until(what, async () => (await caret_color(win)) === expected, { timeout_ms: 4000 }).catch(async (error) => {
      throw new Error(`${error.message}: it is ${await caret_color(win)}`);
    });

  const set_provider = (url) => chrome(`(async () => { Services.prefs.setBoolPref("browser.ml.chat.enabled", true); Services.prefs.setStringPref("browser.ml.chat.provider", ${JSON.stringify(url)}); })()`);
  const hide_chat = (win = W) => chrome(`(async () => { const w = ${win}; if (w.SidebarController.isOpen) w.SidebarController.hide(); })()`);
  async function show_chat(path, win = W) {
    await chrome(`(async () => { await ${win}.SidebarController.show("viewGenaiChatSidebar"); })()`);
    await poll_until(`the chatbot to show ${path}`, async () => (await chat_where(win))?.spec === `${origin}${path}`, { timeout_ms: 10000 });
    await poll_until("DesertFox's content script in the chatbot page", async () => (await in_chat(`(win) => win.document.documentElement.hasAttribute("data-desertfox-tree-read-ms") && !!win.document.getElementById("em")`, win)) === true, { timeout_ms: 10000 });
  }
  const navigate_chat = (path) => chrome(`(async () => { ${CHAT_BROWSER(W)}.loadURI(Services.io.newURI(${JSON.stringify(origin + path)}), { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() }); })()`);
  const wait_chat_at = (path) => poll_until(`the chatbot page at ${path}`, async () => (await chat_where())?.spec === `${origin}${path}` && (await in_chat(`(win) => win.document.readyState === "complete" && win.document.documentElement.hasAttribute("data-desertfox-tree-read-ms")`)) === true, { timeout_ms: 10000 });

  await setup("turn the module and page code on, and set a local page as the chatbot", async () => {
    await steps.turn_on_module();
    await run_line(":set browser_module_pages true");
    await poll_until("the config snapshot with the setting on", async () => (await session_value(CONFIG_SNAPSHOT_KEY))?.value?.settings?.browser_module_pages === true);
    await set_provider(`${origin}/chat/one`);
    on_teardown(() => chrome(`(async () => { Services.prefs.clearUserPref("browser.ml.chat.provider"); Services.prefs.clearUserPref("browser.ml.chat.enabled"); for (const w of Services.wm.getEnumerator("navigator:browser")) if (w.SidebarController?.isOpen) w.SidebarController.hide(); })()`));
    // Firefox may open the chatbot once it is turned on. Each case opens it itself, from a page with the focus.
    await hide_chat();
    await chrome(`(async () => { const w = ${W}; w.focus(); w.gBrowser.selectedBrowser.focus(); })()`);
    const status = await steps.module_status();
    expect(JSON.stringify(status).includes("desertfox-chat-page.js"), `the chatbot page feature did not load: ${JSON.stringify(status).slice(0, 400)}`);
  });

  const chat_case = (name, body) =>
    run_case(name, async () => {
      try {
        await body();
      } finally {
        await hide_chat();
      }
    });

  await chat_case("only the chatbot's top document is found: the page's id passes, a tab's and an iframe's are refused, and the answer names the browser and window only", async () => {
    await home("cp_find");
    await show_chat("/chat/one");
    const answer = await find(await document_id());
    expect(answer.ok, `the chatbot page was refused: ${JSON.stringify(answer)}`);
    const found = JSON.parse(answer.value);
    expect(found.surface === (await chat_where()).browser_id && found.private === false && Number.isInteger(found.window_id), `the answer is ${answer.value}`);
    expect(!answer.value.includes("127.0.0.1"), "the answer carries the page's address");
    for (const [what, id] of [["a tab's document", await tab_document_id()], ["the chatbot page's iframe", await document_id(true)]]) {
      const refused = await find(id);
      expect(!refused.ok && refused.error === "This is not the AI chatbot's page", `${what}: ${JSON.stringify(refused)}`);
    }
  });

  await chat_case("a bundle loads into Firefox's own content script of the chatbot page once: vim mode then edits there, and a second load runs nothing", async () => {
    await home("cp_load");
    await show_chat("/chat/one");
    const id = await document_id();
    const listeners_before = await in_chat(CONTENT_SCRIPT_LISTENERS);
    for (const bundle of ["ui", "text", "vim"]) {
      const answer = await load(id, bundle);
      expect(answer.ok, `${bundle} did not load: ${JSON.stringify(answer)}`);
    }
    const listeners_after = await in_chat(CONTENT_SCRIPT_LISTENERS);
    expect((await load(id, "vim")).ok, "a second load of vim was refused");
    expect((await in_chat(CONTENT_SCRIPT_LISTENERS)) === listeners_after, `a second load of vim added listeners: ${listeners_before}, ${listeners_after}, ${await in_chat(CONTENT_SCRIPT_LISTENERS)}`);
    await chrome(`(async () => { const w = ${W}; w.focus(); ${CHAT_BROWSER(W)}.focus(); })()`);
    await in_chat(`(win) => { win.focus(); const box = win.document.getElementById("ta"); box.focus(); box.setSelectionRange(0, 0); return true; }`);
    await sleep(300);
    await press_keys("-M", "alt", "n", "-m", "alt");
    await sleep(500);
    await press_keys("x");
    const text = () => in_chat(`(win) => win.document.getElementById("ta").value`);
    await poll_until("x of vim mode in the chatbot page", async () => (await text()) === "lpha beta gamma", { timeout_ms: 4000 }).catch(async (error) => {
      throw new Error(`${error.message}: it holds ${JSON.stringify(await text())}`);
    });
    await press_keys("u");
    await poll_until("u of vim mode in the chatbot page", async () => (await text()) === "alpha beta gamma", { timeout_ms: 4000 });
    await press_keys("-k", "Escape");
  });

  await chat_case("the caret sheet hides the email box's caret in the chatbot page and shows it again, and an unknown bundle is refused", async () => {
    await home("cp_caret");
    await show_chat("/chat/one");
    const id = await document_id();
    await focus_email();
    const shown = await caret_color();
    expect(shown !== HIDDEN_CARET, `the caret is hidden before any request: ${shown}`);
    expect((await caret(id, 1)).ok, "the hide was refused");
    await caret_is(HIDDEN_CARET, "the caret to hide");
    expect((await caret(id, 1)).ok, "a second hide was refused");
    expect((await caret(id, 0)).ok, "the show was refused");
    await caret_is(shown, "the caret to come back after one show, so the sheet loaded once");
    const unknown = await load(id, "content");
    expect(!unknown.ok && /wrong shape/.test(unknown.error), `an unknown bundle: ${JSON.stringify(unknown)}`);
  });

  await chat_case("a navigation in the chatbot makes the old id stale and takes the sheet with the old page; Back gives the sheet again while the page still wants it", async () => {
    await home("cp_navigate");
    await show_chat("/chat/one");
    const first = await document_id();
    await focus_email();
    const shown = await caret_color();
    expect((await caret(first, 1)).ok, "the hide was refused");
    await caret_is(HIDDEN_CARET, "the caret to hide");
    await navigate_chat("/chat/next");
    await wait_chat_at("/chat/next");
    const second = await document_id();
    expect(second !== first, "the navigation kept the document id");
    for (const request of [() => find(first), () => load(first, "ui"), () => caret(first, 1)]) {
      const refused = await request();
      expect(!refused.ok && refused.error === "This is not the AI chatbot's page", `a request with the old id: ${JSON.stringify(refused)}`);
    }
    await focus_email();
    expect((await caret_color()) === shown, "the next page got the sheet");
    expect(JSON.parse((await find(second)).value).surface === (await chat_where()).browser_id, "the new document is the same surface");
    await chrome(`(async () => ${CHAT_BROWSER(W)}.goBack())()`);
    await wait_chat_at("/chat/one");
    const back = await document_id();
    await focus_email();
    console.log(`Back ${back === first ? "restored the page from the cache" : "loaded the page again"}`);
    if (back === first) await caret_is(HIDDEN_CARET, "the caret to hide again on Back");
    else expect((await caret_color()) === shown, "a page loaded again got the old sheet");
    expect((await caret(back, 0)).ok, "the show after Back was refused");
    await caret_is(shown, "the caret back");
  });

  await chat_case("a provider change is a new document in the same browser, and a close and reopen is a new browser", async () => {
    await home("cp_provider");
    await show_chat("/chat/one");
    const first = await document_id();
    const surface = (await chat_where()).browser_id;
    await set_provider(`${origin}/chat/two`);
    try {
      await wait_chat_at("/chat/two");
      const second = await document_id();
      expect(!(await find(first)).ok, "the old provider's document is still found");
      const found = await find(second);
      expect(found.ok && JSON.parse(found.value).surface === surface, `the new provider's page: ${JSON.stringify(found)}, surface ${surface}`);
      await focus_email();
      expect((await caret(second, 1)).ok, "the hide was refused");
      await caret_is(HIDDEN_CARET, "the caret to hide");
      await hide_chat();
      await poll_until("the chatbot browser to go", async () => (await chat_where()) === null, { timeout_ms: 5000 });
      const closed = await find(second);
      expect(!closed.ok && closed.error === "This is not the AI chatbot's page", `a closed chatbot: ${JSON.stringify(closed)}`);
      await show_chat("/chat/two");
      const reopened = await find(await document_id());
      expect(reopened.ok && JSON.parse(reopened.value).surface !== surface, `the reopened chatbot: ${JSON.stringify(reopened)}, surface before ${surface}`);
      await focus_email();
      expect((await caret_color()) !== HIDDEN_CARET, "the reopened chatbot holds the old sheet");
    } finally {
      await set_provider(`${origin}/chat/one`);
    }
  });

  await chat_case("the sheet goes when the module pref goes off and when page code goes off, and with page code off nothing is found or loaded", async () => {
    await home("cp_off");
    await show_chat("/chat/one");
    const id = await document_id();
    await focus_email();
    const shown = await caret_color();
    expect((await caret(id, 1)).ok, "the hide was refused");
    await caret_is(HIDDEN_CARET, "the caret to hide");
    try {
      await steps.set_pref(false);
      await caret_is(shown, "the caret back once the pref went off");
    } finally {
      await steps.set_pref(true);
    }
    await poll_until("the module back on", async () => (await session_value("desertfox_browser_module_status"))?.result === "matched", { timeout_ms: 8000 });
    await focus_email();
    expect((await caret(id, 1)).ok, "the hide after the pref came back was refused");
    await caret_is(HIDDEN_CARET, "the caret to hide again");
    const snapshot = await session_value(CONFIG_SNAPSHOT_KEY);
    on_teardown(() => set_session_value(CONFIG_SNAPSHOT_KEY, snapshot));
    try {
      await set_session_value(CONFIG_SNAPSHOT_KEY, { ...snapshot, value: { ...snapshot.value, settings: { ...snapshot.value.settings, browser_module_pages: false } } });
      await caret_is(shown, "the caret back once page code went off");
      const refused = await find(id);
      expect(!refused.ok && refused.error === "DesertFox's page code is off here", `find with page code off: ${JSON.stringify(refused)}`);
      expect((await caret(id, 0)).ok, "a show with page code off was refused");
    } finally {
      await set_session_value(CONFIG_SNAPSHOT_KEY, snapshot);
    }
  });

  await run_case("in a private window without private access the chatbot page is refused", async () => {
    await home("cp_private");
    const opened = await chrome(`(async () => {
      const w = OpenBrowserWindow({ private: true });
      Services.desertfox_key_test_private_chat = w;
      await new Promise((resolve) => Services.obs.addObserver(function seen(subject) { if (subject === w) { Services.obs.removeObserver(seen, "browser-delayed-startup-finished"); resolve(); } }, "browser-delayed-startup-finished"));
      return true;
    })()`);
    expect(opened === true, "no private window");
    on_teardown(() => chrome(`(async () => { const w = Services.desertfox_key_test_private_chat; delete Services.desertfox_key_test_private_chat; if (w && !w.closed) w.close(); })()`));
    const PRIVATE = "Services.desertfox_key_test_private_chat";
    await chrome(`(async () => { await ${PRIVATE}.SidebarController.show("viewGenaiChatSidebar"); })()`);
    const shown = await poll_until("the chatbot in the private window", async () => (await chat_where(PRIVATE))?.spec?.startsWith(origin), { timeout_ms: 8000 }).then(() => true, () => false);
    console.log(`the chatbot ${shown ? "shows" : "does not show"} its page in a private window: ${JSON.stringify(await chat_where(PRIVATE))}`);
    if (!shown) return;
    const id = await chrome(`(async () => { const { ExtensionDocumentId } = ChromeUtils.importESModule("resource://gre/modules/ExtensionDocumentId.sys.mjs"); return ExtensionDocumentId.getDocumentId(${CHAT_BROWSER(PRIVATE)}.browsingContext.currentWindowGlobal.innerWindowId); })()`);
    const refused = await find(id);
    expect(!refused.ok && refused.error === "The browser module may not act in this window", `the private chatbot page: ${JSON.stringify(refused)}`);
    const loaded = await load(id, "ui");
    expect(!loaded.ok, `a load into the private chatbot page: ${JSON.stringify(loaded)}`);
  });
}
