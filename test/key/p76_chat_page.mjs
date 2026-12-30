// Vim mode, hints and refused keys in the AI chatbot's page, with real keys, on a local page set as the chatbot's provider. Nothing here talks to the module: DesertFox's own content script asks the background, which finds the page and the module loads the bundles.
// A key is handled once after a navigation, a provider change and a reopen, and yanks follow the web page rule.
import { createServer } from "node:http";
import { evaluate_in_browsing_context } from "./rdp.mjs";
import { module_steps } from "./browser_module_steps.mjs";

export const areas = ["module", "bundles", "vim", "hints", "keys"];

const W = `Services.wm.getMostRecentWindow("navigator:browser")`;
const CONFIG_SNAPSHOT_KEY = "desertfox_browser_module_snapshot_config";
const CHAT_BROWSER = (win) => `(() => [...(${win}.SidebarController.browser.contentDocument?.querySelectorAll("#browser-container > browser") ?? [])][0])()`;
// LAYERS in src/shared/layers.ts, which the test cannot import.
const MAX_Z = 2147483647;
const LAYER = { hints: MAX_Z - 4, toast: MAX_Z - 2 };
const PROVIDER_PAGE = (title) => `<!doctype html><title>${title}</title><p><textarea id="ta" rows="3">alpha beta gamma</textarea></p><div id="rich" contenteditable="true">one two three</div><p><a id="next" href="/chat/next">next</a></p>`;

export async function run_cases(context) {
  const { run_case, setup, expect, poll_until, press_keys, sleep, run_line, rdp, on_teardown, in_background } = context;
  const steps = module_steps(context);
  const { chrome, home, session_value, set_session_value } = steps;
  const server = createServer((request, response) => response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(PROVIDER_PAGE(request.url)));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  on_teardown(() => new Promise((resolve) => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;

  const chat_where = () => chrome(`(async () => { const b = ${CHAT_BROWSER(W)}; const g = b?.browsingContext?.currentWindowGlobal; return g ? { context_id: b.browsingContext.id, pid: g.domProcess?.osPid ?? 0, browser_id: b.browserId, inner: g.innerWindowId, spec: g.documentURI.spec } : null; })()`);
  const in_chat = async (code) => {
    const where = await chat_where();
    return where?.pid ? evaluate_in_browsing_context(rdp, where, code) : null;
  };
  const set_provider = (url) => chrome(`(async () => { Services.prefs.setBoolPref("browser.ml.chat.enabled", true); Services.prefs.setStringPref("browser.ml.chat.provider", ${JSON.stringify(url)}); })()`);
  const hide_chat = () => chrome(`(async () => { const w = ${W}; if (w.SidebarController.isOpen) w.SidebarController.hide(); })()`);
  async function show_chat(path) {
    await chrome(`(async () => { await ${W}.SidebarController.show("viewGenaiChatSidebar"); })()`);
    await poll_until(`the chatbot to show ${path}`, async () => (await chat_where())?.spec === `${origin}${path}`, { timeout_ms: 10000 });
    await poll_until("DesertFox's content script in the chatbot page", async () => (await in_chat(`(win) => win.document.documentElement.hasAttribute("data-desertfox-tree-read-ms") && !!win.document.getElementById("ta")`)) === true, { timeout_ms: 10000 });
  }
  const focus_box = async (id) => {
    await chrome(`(async () => { const w = ${W}; w.focus(); ${CHAT_BROWSER(W)}.focus(); })()`);
    await in_chat(`(win) => { win.focus(); const box = win.document.getElementById(${JSON.stringify(id)}); box.focus(); if (box.setSelectionRange) box.setSelectionRange(0, 0); return true; }`);
    await sleep(300);
  };
  // The page's text, and the host DesertFox draws on the page in a layer.
  const text_of = (id) => in_chat(`(win) => { const box = win.document.getElementById(${JSON.stringify(id)}); return box.value ?? box.textContent; }`);
  const layer_host = (layer) => in_chat(`(win) => [...win.document.documentElement.children].some((child) => child.getAttribute("data-desertfox-layer") === "${layer}")`);
  const mode_badge = () => in_chat(`(win) => [...win.document.documentElement.children].map((child) => child.getAttribute("data-desertfox-mode")).find((label) => label) ?? ""`);
  const enter_vim = async () => {
    await press_keys("-M", "alt", "n", "-m", "alt");
    await poll_until("vim mode in the chatbot page", async () => /VIM/.test(await mode_badge()), { timeout_ms: 6000 }).catch(async (error) => {
      const rows = await session_value("desertfox_browser_module_chat_pages");
      const hello = await session_value("desertfox_browser_module_hello");
      const status = await session_value("desertfox_browser_module_status");
      const attrs = await in_chat(`(win) => [...win.document.documentElement.attributes].map((a) => a.name + "=" + a.value).join(" ") + " | " + [...win.document.documentElement.children].map((c) => c.tagName + ":" + (c.getAttribute("data-desertfox-layer") ?? "")).join(",")`);
      throw new Error(`${error.message}: the badge reads ${JSON.stringify(await mode_badge())}; rows ${JSON.stringify(rows)}; hello ${JSON.stringify(hello)?.slice(0, 200)}; status ${JSON.stringify(status)?.slice(0, 200)}; page ${attrs}`);
    });
  };
  const text_is = (id, expected, what) =>
    poll_until(what, async () => (await text_of(id)) === expected, { timeout_ms: 4000 }).catch(async (error) => {
      throw new Error(`${error.message}: it holds ${JSON.stringify(await text_of(id))}`);
    });

  await setup("turn the module and page code on, and set a local page as the chatbot", async () => {
    await steps.turn_on_module();
    await run_line(":set browser_module_pages true");
    await poll_until("the config snapshot with the setting on", async () => (await session_value(CONFIG_SNAPSHOT_KEY))?.value?.settings?.browser_module_pages === true);
    await set_provider(`${origin}/chat/one`);
    on_teardown(() => chrome(`(async () => { Services.prefs.clearUserPref("browser.ml.chat.provider"); Services.prefs.clearUserPref("browser.ml.chat.enabled"); for (const w of Services.wm.getEnumerator("navigator:browser")) if (w.SidebarController?.isOpen) w.SidebarController.hide(); })()`));
    await hide_chat();
    await chrome(`(async () => { const w = ${W}; w.focus(); w.gBrowser.selectedBrowser.focus(); })()`);
  });

  const chat_case = (name, body) =>
    run_case(name, async () => {
      try {
        await body();
      } finally {
        await hide_chat();
      }
    });

  await chat_case("vim mode edits a text area in the chatbot page, one key once: x, u, then yy and p", async () => {
    await home("chat_vim");
    await show_chat("/chat/one");
    await focus_box("ta");
    await enter_vim();
    await press_keys("x");
    await text_is("ta", "lpha beta gamma", "x to delete one character");
    await press_keys("u");
    await text_is("ta", "alpha beta gamma", "u to bring it back");
    await press_keys("y", "y");
    await poll_until("the yank to reach the unnamed register", async () => JSON.stringify((await in_background(`browser.storage.session.get("desertfox_unnamed_register")`))?.desertfox_unnamed_register ?? "").includes("alpha beta gamma"), { timeout_ms: 4000 });
    await press_keys("p");
    await text_is("ta", "alpha beta gamma\nalpha beta gamma", "yy then p to copy the line below");
    await press_keys("-k", "Escape");
  });

  await chat_case("vim mode edits a rich box in the chatbot page", async () => {
    await home("chat_rich");
    await show_chat("/chat/one");
    await focus_box("rich");
    await enter_vim();
    await press_keys("x");
    await text_is("rich", "ne two three", "x to delete one character of the rich box");
    await press_keys("u");
    await text_is("rich", "one two three", "u to undo it");
    await press_keys("-k", "Escape");
  });

  await chat_case("hints open in the chatbot page and end with Escape", async () => {
    await home("chat_hints");
    await show_chat("/chat/one");
    await chrome(`(async () => { const w = ${W}; w.focus(); ${CHAT_BROWSER(W)}.focus(); })()`);
    await in_chat(`(win) => { win.focus(); win.document.activeElement?.blur?.(); return true; }`);
    await sleep(300);
    await press_keys("f");
    await poll_until("hint labels in the chatbot page", async () => (await layer_host(LAYER.hints)) === true, { timeout_ms: 8000 });
    await press_keys("-k", "Escape");
    await poll_until("the hint labels to go", async () => (await layer_host(LAYER.hints)) === false, { timeout_ms: 4000 });
  });

  await chat_case("Ea and Ex walk to the tab: Ex closes the chatbot and Ea opens it again", async () => {
    await home("chat_walk");
    await show_chat("/chat/one");
    await chrome(`(async () => { const w = ${W}; w.focus(); ${CHAT_BROWSER(W)}.focus(); })()`);
    await in_chat(`(win) => { win.focus(); win.document.activeElement?.blur?.(); return true; }`);
    await sleep(300);
    await press_keys("E", "x");
    await poll_until("Ex to close the sidebar", async () => (await chat_where()) === null, { timeout_ms: 8000 });
    await press_keys("E", "a");
    await poll_until("Ea to open the chatbot again", async () => (await chat_where())?.spec?.startsWith(origin) === true, { timeout_ms: 10000 });
  });

  await chat_case("Back to a cached page: hints work again, and vim mode works after a vim load the navigation cut off", async () => {
    await home("chat_back");
    await show_chat("/chat/one");
    const navigate = async (path) => {
      await chrome(`(async () => { ${CHAT_BROWSER(W)}.loadURI(Services.io.newURI(${JSON.stringify(origin + path)}), { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() }); })()`);
      await poll_until(`the chatbot page at ${path}`, async () => (await chat_where())?.spec === `${origin}${path}` && (await in_chat(`(win) => win.document.readyState === "complete" && win.document.documentElement.hasAttribute("data-desertfox-tree-read-ms")`)) === true, { timeout_ms: 10000 });
    };
    // Hints load into the first page, so its record in the module is what Back must find.
    await chrome(`(async () => { const w = ${W}; w.focus(); ${CHAT_BROWSER(W)}.focus(); })()`);
    await in_chat(`(win) => { win.focus(); win.document.activeElement?.blur?.(); return true; }`);
    await sleep(300);
    await press_keys("f");
    await poll_until("hint labels before the navigation", async () => (await layer_host(LAYER.hints)) === true, { timeout_ms: 8000 });
    await press_keys("-k", "Escape");
    await poll_until("the hint labels to go", async () => (await layer_host(LAYER.hints)) === false, { timeout_ms: 4000 });
    // Escape at once and navigate: the page leaves while vim.js still loads, and the answer to that load never reaches it.
    await focus_box("ta");
    await enter_vim();
    await press_keys("-k", "Escape");
    await navigate("/chat/next");
    await chrome(`(async () => ${CHAT_BROWSER(W)}.goBack())()`);
    await poll_until("the first page again", async () => (await chat_where())?.spec === `${origin}/chat/one` && (await in_chat(`(win) => win.document.readyState === "complete" && !!win.document.getElementById("ta")`)) === true, { timeout_ms: 10000 });
    await sleep(500);
    await chrome(`(async () => { const w = ${W}; w.focus(); ${CHAT_BROWSER(W)}.focus(); })()`);
    await in_chat(`(win) => { win.focus(); win.document.activeElement?.blur?.(); return true; }`);
    await sleep(300);
    await press_keys("f");
    await poll_until("hint labels after Back", async () => (await layer_host(LAYER.hints)) === true, { timeout_ms: 8000 });
    await press_keys("-k", "Escape");
    await focus_box("ta");
    await enter_vim();
    await press_keys("x");
    await text_is("ta", "lpha beta gamma", "x after Back deletes one character");
    await press_keys("-k", "Escape");
  });

  await chat_case("a key that cannot work there, the command line, shows a toast", async () => {
    await home("chat_toast");
    await show_chat("/chat/one");
    await chrome(`(async () => { const w = ${W}; w.focus(); ${CHAT_BROWSER(W)}.focus(); })()`);
    await in_chat(`(win) => { win.focus(); win.document.activeElement?.blur?.(); return true; }`);
    await sleep(300);
    expect((await layer_host(LAYER.toast)) === false, "a toast is already up");
    await press_keys("-k", "colon");
    await poll_until("the toast of a refused key", async () => (await layer_host(LAYER.toast)) === true, { timeout_ms: 8000 });
  });

  await chat_case("a navigation, a provider change and a close and reopen each leave one copy that handles a key once", async () => {
    await home("chat_lifecycle");
    await show_chat("/chat/one");
    await focus_box("ta");
    await enter_vim();
    await press_keys("x");
    await text_is("ta", "lpha beta gamma", "x on the first page");
    await press_keys("-k", "Escape");
    await chrome(`(async () => { ${CHAT_BROWSER(W)}.loadURI(Services.io.newURI(${JSON.stringify(`${origin}/chat/next`)}), { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() }); })()`);
    await poll_until("the chatbot page at /chat/next", async () => (await chat_where())?.spec === `${origin}/chat/next` && (await in_chat(`(win) => win.document.readyState === "complete" && win.document.documentElement.hasAttribute("data-desertfox-tree-read-ms")`)) === true, { timeout_ms: 10000 });
    await focus_box("ta");
    await enter_vim();
    await press_keys("x");
    await text_is("ta", "lpha beta gamma", "x on the next page deletes one character, not two");
    await press_keys("-k", "Escape");
    await set_provider(`${origin}/chat/two`);
    try {
      await poll_until("the chatbot page at /chat/two", async () => (await chat_where())?.spec === `${origin}/chat/two` && (await in_chat(`(win) => win.document.documentElement.hasAttribute("data-desertfox-tree-read-ms")`)) === true, { timeout_ms: 10000 });
      await focus_box("ta");
      await enter_vim();
      await press_keys("x");
      await text_is("ta", "lpha beta gamma", "x after a provider change deletes one character");
      await press_keys("-k", "Escape");
      await hide_chat();
      await poll_until("the chatbot browser to go", async () => (await chat_where()) === null, { timeout_ms: 5000 });
      await show_chat("/chat/two");
      await focus_box("ta");
      await enter_vim();
      await press_keys("x");
      await text_is("ta", "lpha beta gamma", "x after a reopen deletes one character");
      await press_keys("-k", "Escape");
    } finally {
      await set_provider(`${origin}/chat/one`);
    }
  });

  await chat_case("with page code off the chatbot page takes no vim mode, and the key types as before", async () => {
    await home("chat_off");
    const snapshot = await session_value(CONFIG_SNAPSHOT_KEY);
    on_teardown(() => set_session_value(CONFIG_SNAPSHOT_KEY, snapshot));
    try {
      await set_session_value(CONFIG_SNAPSHOT_KEY, { ...snapshot, value: { ...snapshot.value, settings: { ...snapshot.value.settings, browser_module_pages: false } } });
      await show_chat("/chat/one");
      await focus_box("ta");
      await press_keys("-M", "alt", "n", "-m", "alt");
      await sleep(800);
      expect(!/VIM/.test(await mode_badge()), `vim mode started with page code off: ${await mode_badge()}`);
    } finally {
      await set_session_value(CONFIG_SNAPSHOT_KEY, snapshot);
    }
  });
}
