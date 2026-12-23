// DesertFox's own page code in the PDF viewer and Reader View, which the browser module runs there (browser_module/desertfox-locked-pages.js) while the setting browser_module_pages is on.
// A hint pick, a yank on the PDF viewer, what a page script can see, a late load event, a navigation away and back, a PDF tab moved to another window, page code coming back with the setting and going with it on Back, and about:addons, which never gets page code.
// DESERTFOX_SHOT_DIR also takes shots of the hints on both pages in a light and a dark theme.
import { createServer } from "node:http";
import { appendFileSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { make_article, make_linked_pdf, module_steps, with_large_keymap } from "./browser_module_steps.mjs";

export const areas = ["hints", "caret", "bundles", "ui", "module"];

const W = `Services.wm.getMostRecentWindow("navigator:browser")`;
// LAYERS.hints in src/shared/layers.ts, which the test cannot import.
const HINTS_LAYER = 2147483647 - 4;
const CONFIG_SNAPSHOT_KEY = "desertfox_browser_module_snapshot_config";
const SANDBOX_NAME = "DesertFox page code";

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

// The labels in the hint layer's closed shadow root, each with where it sits.
const HINT_LABELS = `(win) => {
  const host = [...win.document.documentElement.children].find((child) => child.getAttribute("data-desertfox-layer") === "${HINTS_LAYER}");
  const root = host?.openOrClosedShadowRoot;
  return root ? [...root.querySelectorAll(".desertfox-hint")].map((label) => { const box = label.getBoundingClientRect(); return { text: label.textContent, x: box.left, y: box.top }; }) : [];
}`;
// DesertFox's keydown listeners on the page, counted as the module's report counts them: by the add-on id in their sandbox.
const PAGE_CODE_LISTENERS = `(win) => {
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
// What the page's own scripts see of the window: its own properties, through no Xray.
const PAGE_SEES = `(win) => {
  const page = win.wrappedJSObject;
  return { names: Object.getOwnPropertyNames(page).filter((name) => /desertfox|^browser$|locked_transport/.test(name)), host: typeof page.desertfox_host, transport: typeof page.desertfox_locked_transport, browser: typeof page.browser };
}`;
const MODE = `(win) => win.document.querySelector("[data-desertfox-mode]")?.getAttribute("data-desertfox-mode") ?? [...win.document.documentElement.children].map((child) => child.getAttribute("data-desertfox-mode")).find(Boolean) ?? null`;
// The mode the status bar shows first on its left, or null while the bar is hidden or absent.
const BAR_MODE = `(async () => {
  const bar = ${W}.document.getElementById("desertfox-statusbar");
  return bar?.hasAttribute("data-on") ? (bar.querySelector(".dfx-left")?.firstElementChild?.textContent ?? null) : null;
})()`;

// The computed caret-color while the module's sheet hides the browser's caret.
const HIDDEN_CARET = "rgba(0, 0, 0, 0)";
// The long article Reader View takes, with one link to pick.
const linked_article = () => make_article().replace("</article>", `<p>The end: <a href="/target">the target link</a>.</p></article>`);

export async function run_cases(context) {
  const { run_case, setup, expect, poll_until, press_keys, sleep, run_line, take_shot, in_background } = context;
  const steps = module_steps(context);
  const { chrome, open_tab, focus_page, in_selected_page, close_selected_tab, home, selected_spec, set_session_value, session_value } = steps;
  const server = createServer((request, response) => {
    if (request.url === "/linked.pdf") return response.writeHead(200, { "content-type": "application/pdf" }).end(make_linked_pdf(`${origin}/target`), "latin1");
    if (request.url === "/article") return response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(linked_article());
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(`<!doctype html><title>${request.url}</title><p>${request.url}</p>`);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  context.on_teardown(() => new Promise((resolve) => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const files_dir = mkdtempSync(join(tmpdir(), "desertfox-page-code-"));
  writeFileSync(join(files_dir, "linked.pdf"), make_linked_pdf(`${origin}/target`), "latin1");
  const pages = {
    "the PDF viewer": { url: pathToFileURL(join(files_dir, "linked.pdf")).href, ready: `(win) => !!win.document.querySelector(".annotationLayer a[href]") && !!win.document.querySelector(".textLayer span")` },
    "Reader View": { url: `about:reader?url=${encodeURIComponent(`${origin}/article`)}`, ready: `(win) => !!win.document.querySelector('.moz-reader-content a[href$="/target"]')` },
  };

  const page_code_ran = () => in_selected_page(`(win) => win.document.documentElement?.hasAttribute("data-desertfox-tree-read-ms") ?? false`);
  // The browser module's status bar is on by default and takes the corner badge's place, so the mode is read from the bar while it is up.
  const mode_now = async () => (await chrome(BAR_MODE)) ?? in_selected_page(MODE);
  const hint_labels = () => in_selected_page(HINT_LABELS);
  const listeners = () => in_selected_page(PAGE_CODE_LISTENERS);
  // The page code's realms in every process, after a collection, so a realm that is only waiting for one does not count.
  const page_code_realms = () =>
    chrome(`(async () => {
      const manager = Cc["@mozilla.org/memory-reporter-manager;1"].getService(Ci.nsIMemoryReporterManager);
      await new Promise((resolve) => manager.minimizeMemoryUsage(resolve));
      const realms = new Set();
      await new Promise((resolve) => manager.getReports((process, path) => { if (path.startsWith("js-main-runtime-realms/") && path.endsWith("${SANDBOX_NAME}")) realms.add(process + " " + path); }, null, resolve, null, false));
      return [...realms];
    })()`);

  async function open_locked(name) {
    await open_tab(pages[name].url);
    await poll_until(`${name} to draw`, () => in_selected_page(pages[name].ready), { timeout_ms: 10000 });
    await poll_until(`the page code to start on ${name}`, async () => (await page_code_ran()) && (await listeners()) > 0, { timeout_ms: 8000 });
    await focus_page();
  }

  // Types the label of the hint that sits nearest the element `selector` names.
  async function pick_hint_at(selector, what, keys = ["f"]) {
    await in_selected_page(`(win) => { win.document.querySelector(${JSON.stringify(selector)}).scrollIntoView({ block: "center" }); return true; }`);
    await sleep(200);
    await press_keys(...keys);
    await poll_until(`hint labels for ${what}`, async () => (await hint_labels()).length > 0, { timeout_ms: 5000 });
    const labels = await hint_labels();
    const target = await in_selected_page(`(win) => { const box = win.document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: box.left, y: box.top }; }`);
    const nearest = labels.reduce((best, label) => (Math.hypot(label.x - target.x, label.y - target.y) < Math.hypot(best.x - target.x, best.y - target.y) ? label : best));
    await press_keys(nearest.text);
  }

  await setup("turn the module and the page code on", async () => {
    await steps.turn_on_module();
    await run_line(":set browser_module_pages true");
    await poll_until("the config snapshot with the setting on", async () => (await session_value(CONFIG_SNAPSHOT_KEY))?.value?.settings?.browser_module_pages === true);
  });

  for (const [name, selector] of [
    ["the PDF viewer", ".annotationLayer a[href]"],
    ["Reader View", '.moz-reader-content a[href$="/target"]'],
  ]) {
    await run_case(`f shows labels on ${name}, and picking a link's label follows it`, async () => {
      await home(`pc_hints_${name.replace(/\W+/g, "_")}`);
      await open_locked(name);
      await pick_hint_at(selector, name);
      await poll_until(`the pick on ${name} to follow the link`, async () => (await selected_spec()) === `${origin}/target`, { timeout_ms: 5000 });
      await close_selected_tab();
    });
  }

  // The extension sends the keymap gzipped. As plain JSON this one is over the 512 KB cap, which once dropped it and stopped the page code everywhere.
  await run_case("with a keymap over the snapshot cap as plain JSON, f shows labels on the PDF viewer and Reader View", async () => {
    await home("pc_large_keymap");
    await with_large_keymap(context, async () => {
      for (const name of ["the PDF viewer", "Reader View"]) {
        await open_locked(name);
        await press_keys("f");
        await poll_until(`hint labels on ${name}`, async () => (await hint_labels()).length > 0, { timeout_ms: 5000 });
        await press_keys("-k", "Escape");
        await poll_until("the labels to go", async () => (await hint_labels()).length === 0, { timeout_ms: 3000 });
        await close_selected_tab();
      }
    });
  });

  // 2000 site rules take the config snapshot past its 64 KB cap, so the extension drops that part, which stops the page code as a dropped keymap does.
  await run_case("a snapshot part dropped over its cap shows on an open help page, and a config publish keeps it", async () => {
    await home("pc_dropped_part");
    const help_lines = () => context.in_background(`(() => { const view = ${context.extension_view("home.html")}; return view ? [...view.document.querySelectorAll(".desertfox-help-warnings li")].map((item) => item.textContent) : null; })()`);
    const shows_drop = async () => ((await help_lines()) ?? []).some((line) => /^locked pages: the config snapshot is \d+ bytes, over its cap of 65536/.test(line));
    // The page draws once it is shown. Then the web tab takes the front again, because the config reload is a key press there.
    const web_tab = await context.in_background(`browser.tabs.query({ active: true, currentWindow: true }).then(([tab]) => tab.id)`);
    await context.in_background(`browser.tabs.create({ url: browser.runtime.getURL("home.html") }).then(() => true)`);
    await poll_until("the help page to draw", async () => (await context.in_background(`(() => ${context.extension_view("home.html")}?.document.body.textContent.includes("Start here") ?? false)()`)) === true, { timeout_ms: 8000 });
    await context.in_background(`browser.tabs.update(${web_tab}, { active: true }).then(() => true)`);
    await focus_page();
    expect(!(await shows_drop()), "the help page shows a drop before any");
    const dir = context.config_copy();
    appendFileSync(join(dir, "settings.toml"), Array.from({ length: 2000 }, (_, index) => `\n[[site_rules]]\nsite = "https://r${index}.test/*"\npass = "j"\n`).join(""));
    try {
      await context.load_config_dir(dir);
      await poll_until("the open help page to show the dropped config part", shows_drop, { timeout_ms: 10000 }).catch(async (error) => {
        throw new Error(`${error.message}: the drop lines are ${JSON.stringify(await session_value("desertfox_browser_module_snapshot_warnings"))}, the page shows ${JSON.stringify(await help_lines())}}`, { cause: error });
      });
      await run_line(":set which_key_delay_ms 101");
      const delay_setting = () => context.in_background(`browser.storage.local.get("desertfox_config_status").then((stored) => stored.desertfox_config_status?.settings?.which_key_delay_ms ?? null)`);
      await poll_until("the publish to reach the config", async () => (await delay_setting()) === 101, { timeout_ms: 8000 }).catch(async (error) => {
        throw new Error(`${error.message}: the setting is ${await delay_setting()}`, { cause: error });
      });
      await sleep(500);
      expect(await shows_drop(), `after a publish the help page shows ${JSON.stringify(await help_lines())}`);
    } finally {
      await run_line(":unset which_key_delay_ms");
      await context.load_config_dir(context.config_dir);
      await context.close_tabs_with("home.html");
    }
    await poll_until("the line to go once the part fits", async () => (await session_value("desertfox_browser_module_snapshot_warnings"))?.length === 0, { timeout_ms: 10000 });
  });

  await run_case("v v w y on the PDF viewer copies the page's text", async () => {
    await home("pc_yank_pdf");
    await open_locked("the PDF viewer");
    await chrome(set_clipboard("before the yank"));
    // v starts caret mode, and v there starts visual mode.
    await press_keys("v");
    await poll_until("caret mode on the PDF viewer", async () => /caret/i.test(String(await mode_now())), { timeout_ms: 5000 });
    await press_keys("v");
    await poll_until("visual mode on the PDF viewer", async () => /visual/i.test(String(await mode_now())), { timeout_ms: 5000 });
    const selected = () => in_selected_page(`(win) => win.getSelection().toString().length`);
    const before_w = await selected();
    await press_keys("w");
    await poll_until("w to grow the selection on the PDF viewer", async () => (await selected()) > before_w, { timeout_ms: 3000 });
    await press_keys("y");
    await poll_until("the yank on the PDF viewer", async () => !["", "before the yank"].includes(await chrome(clipboard_text)), { timeout_ms: 5000 });
    const copied = (await chrome(clipboard_text)).trim();
    const shown = await in_selected_page(`(win) => win.document.body.textContent.includes(${JSON.stringify(copied.split(/\s+/)[0])})`);
    console.log(`the PDF viewer yank copied ${JSON.stringify(copied.slice(0, 60))}`);
    expect(copied.length > 0 && shown, `the yank on the PDF viewer copied ${JSON.stringify(copied)}, which the page does not show`);
    await close_selected_tab();
  });

  // pdf.js's page number box is a number input, which has no caret API, so vim mode draws its own caret there and the module hides the browser's.
  await run_case("vim mode in the PDF viewer's page number box shows one caret, which comes back when the mode ends and when the page code goes", async () => {
    await home("pc_caret");
    await open_locked("the PDF viewer");
    const caret = () => in_selected_page(`(win) => win.getComputedStyle(win.document.getElementById("pageNumber")).caretColor`);
    const enter_vim = async (what) => {
      expect((await in_selected_page(`(win) => { const box = win.document.getElementById("pageNumber"); box.focus(); return win.document.activeElement?.id; }`)) === "pageNumber", "the page number box did not take the focus");
      await press_keys("-M", "alt", "n", "-m", "alt");
      await poll_until(`VIM [N] in the page number box ${what}`, async () => /VIM \[N\]/.test(String(await mode_now())), { timeout_ms: 5000 });
      await poll_until(`the browser's caret to hide ${what}`, async () => (await caret()) === HIDDEN_CARET, { timeout_ms: 4000 }).catch(async (error) => {
        throw new Error(`${error.message}: it is ${await caret()}`);
      });
    };
    const shown = await caret();
    expect(shown !== HIDDEN_CARET, `the caret is hidden before vim mode: ${shown}`);
    await enter_vim("at first");
    await press_keys("-k", "Escape");
    await poll_until("the caret back once vim mode ends", async () => (await caret()) === shown, { timeout_ms: 4000 });
    await enter_vim("again");
    const snapshot = await session_value(CONFIG_SNAPSHOT_KEY);
    context.on_teardown(() => set_session_value(CONFIG_SNAPSHOT_KEY, snapshot));
    await set_session_value(CONFIG_SNAPSHOT_KEY, { ...snapshot, value: { ...snapshot.value, settings: { ...snapshot.value.settings, browser_module_pages: false } } });
    await poll_until("the page code to go with the setting off", async () => (await listeners()) === 0, { timeout_ms: 5000 });
    await poll_until("the caret back once the page code went", async () => (await caret()) === shown, { timeout_ms: 4000 }).catch(async (error) => {
      throw new Error(`${error.message}: it is ${await caret()}`);
    });
    await set_session_value(CONFIG_SNAPSHOT_KEY, snapshot);
    await close_selected_tab();
  });

  // A text annotation that the user adds with pdf.js's Text tool is a contenteditable box, the one such box of the PDF viewer.
  await run_case("vim mode edits a pdf.js text annotation box: x, the dot, u, <C-r>, cw with typing, and a macro with one u", async () => {
    await home("pc_free_text");
    await open_locked("the PDF viewer");
    // An edited PDF asks before its tab closes, so the tab closes with no ask.
    context.on_teardown(() => chrome(`(async () => { const w = ${W}; for (const tab of [...w.gBrowser.tabs].slice(1)) w.gBrowser.removeTab(tab, { skipPermitUnload: true }); })()`));
    // The toolbar's Text button turns pdf.js's Text tool on. A click on the page then adds a box with the focus in it.
    const tool_state = () => in_selected_page(`(win) => JSON.stringify({ buttons: [...win.document.querySelectorAll("[id^=editor]")].map((each) => each.id + (each.hidden ? ":hidden" : "") + (each.disabled ? ":disabled" : "")).slice(0, 12), layers: [...win.document.querySelectorAll(".annotationEditorLayer")].map((each) => each.className), mode: win.wrappedJSObject.PDFViewerApplication.pdfViewer?.annotationEditorMode })`);
    await poll_until("the Text button", () => in_selected_page(`(win) => { const button = win.document.getElementById("editorFreeTextButton") ?? win.document.getElementById("editorFreeText"); if (!button || button.disabled) return false; button.click(); return true; }`), { timeout_ms: 5000 }).catch(async (error) => {
      throw new Error(`${error.message}: ${await tool_state()}`);
    });
    await poll_until("the Text tool", () => in_selected_page(`(win) => !!win.document.querySelector(".annotationEditorLayer.freetextEditing")`), { timeout_ms: 5000 }).catch(async (error) => {
      throw new Error(`${error.message}: ${await tool_state()}`);
    });
    await in_selected_page(`(win) => {
      const box = win.document.querySelector(".annotationEditorLayer").getBoundingClientRect();
      const [x, y] = [box.left + box.width / 3, box.top + 80];
      for (const type of ["mousedown", "mouseup"]) win.windowUtils.sendMouseEvent(type, x, y, 0, 1, 0);
      return true;
    }`);
    const BOX = `win.document.querySelector(".freeTextEditor .internal")`;
    await poll_until("a text annotation box with the focus", () => in_selected_page(`(win) => !!${BOX} && win.document.activeElement === ${BOX}`), { timeout_ms: 5000 });
    for (const word of ["alpha", "beta", "gamma"]) {
      await press_keys(...word);
      if (word !== "gamma") await press_keys("-k", "space");
    }
    const text = () => in_selected_page(`(win) => ${BOX}.innerText.replaceAll("\u00a0", " ").replace(/\\n+$/, "")`);
    const text_is = (expected, after) =>
      poll_until(`the annotation to hold ${JSON.stringify(expected)} after ${after}`, async () => (await text()) === expected, { timeout_ms: 4000 }).catch(async (error) => {
        throw new Error(`${error.message}: it holds ${JSON.stringify(await text())}, the mode is ${await mode_now()}, ${await in_selected_page(`(win) => win.document.querySelectorAll(".freeTextEditor").length`)} boxes`);
      });
    await text_is("alpha beta gamma", "typing");
    await press_keys("-M", "alt", "n", "-m", "alt");
    await poll_until("VIM [N] in the annotation", async () => /VIM \[N\]/.test(String(await mode_now())), { timeout_ms: 5000 });
    await press_keys("0", "x");
    await text_is("lpha beta gamma", "0 x");
    await press_keys(".");
    await text_is("pha beta gamma", ".");
    await press_keys("u");
    await text_is("lpha beta gamma", "u");
    await press_keys("-M", "ctrl", "r", "-m", "ctrl");
    await text_is("pha beta gamma", "<C-r>");
    await press_keys("c", "w");
    await poll_until("VIM [I] after cw", async () => /VIM \[I\]/.test(String(await mode_now())), { timeout_ms: 5000 });
    await press_keys("X");
    await press_keys("-k", "Escape");
    await text_is("X beta gamma", "cw X Escape");
    await press_keys("u");
    await text_is("pha beta gamma", "u after cw");
    // A macro there is one undo too, in the browser's own history, and pdf.js's stays out of it.
    await in_background(`browser.storage.local.set({ desertfox_register_a: ${JSON.stringify([{ id: "vim.keys", args: { mode: "vim", keys: "0 x i" } }, { id: "vim.keys", args: { mode: "insert", keys: "a b <Backspace> <ArrowLeft> x" } }, { id: "mode.escape", args: {} }, { id: "vim.keys", args: { mode: "vim", keys: "$ x" } }])} })`);
    await press_keys("@", "a");
    await text_is("xaha beta gamm", "@a");
    await poll_until("VIM [N] after the macro", async () => /VIM \[N\]/.test(String(await mode_now())), { timeout_ms: 5000 });
    await sleep(300);
    await press_keys("u");
    await text_is("pha beta gamma", "u after @a");
    expect((await in_selected_page(`(win) => win.document.querySelectorAll(".freeTextEditor").length`)) === 1, "pdf.js's own undo took the annotation away");
    await press_keys("-k", "Escape");
    await chrome(`(async () => { const w = ${W}; w.gBrowser.removeTab(w.gBrowser.selectedTab, { skipPermitUnload: true }); })()`);
  });

  await run_case("a page script on the PDF viewer sees neither desertfox_host, the transport nor the sandbox's browser", async () => {
    await home("pc_hidden_pdf");
    await open_locked("the PDF viewer");
    // A bundle loads too, so its globals are there to leak.
    await press_keys("f");
    await poll_until("hint labels", async () => (await hint_labels()).length > 0, { timeout_ms: 5000 });
    await press_keys("-k", "Escape");
    const seen = await in_selected_page(PAGE_SEES);
    expect(seen.names.length === 0 && seen.host === "undefined" && seen.transport === "undefined" && seen.browser === "undefined", `the page sees ${JSON.stringify(seen)}`);
    await close_selected_tab();
  });

  await run_case("keys still work on the PDF viewer after Firefox's second load event for it", async () => {
    await home("pc_pdf_late");
    await open_locked("the PDF viewer");
    // Firefox reports the PDF loading a second time about 120 ms after its document loads, and complete again about a second later. Neither is a new document.
    await sleep(1500);
    await press_keys("f");
    await poll_until("hint labels 1.5 s after the load", async () => (await hint_labels()).length > 0, { timeout_ms: 5000 });
    await press_keys("-k", "Escape");
    await poll_until("the labels to go", async () => (await hint_labels()).length === 0, { timeout_ms: 3000 });
    await close_selected_tab();
  });

  await run_case("navigating away from the PDF viewer and back leaves one page code and no realm behind", async () => {
    await home("pc_leak");
    await open_locked("the PDF viewer");
    const listeners_first = await listeners();
    console.log(`realms after the first load: ${JSON.stringify(await page_code_realms())}`);
    await chrome(`(async () => { const b = ${W}.gBrowser.selectedBrowser; b.loadURI(Services.io.newURI("${origin}/away"), { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() }); })()`);
    await steps.wait_loaded((spec) => spec.endsWith("/away"));
    console.log(`realms away: ${JSON.stringify(await page_code_realms())}`);
    await chrome(`(async () => ${W}.gBrowser.selectedBrowser.goBack())()`);
    await poll_until("the PDF viewer again", () => in_selected_page(pages["the PDF viewer"].ready), { timeout_ms: 10000 });
    await poll_until("the page code again", async () => (await listeners()) > 0, { timeout_ms: 8000 });
    expect((await listeners()) === listeners_first, `the page code listens ${await listeners()} times after Back, ${listeners_first} before`);
    const back_realms = await page_code_realms();
    expect(back_realms.length === 1, `after Back the page code has ${back_realms.length} realms: ${back_realms.join("; ")}`);
    await focus_page();
    await press_keys("f");
    await poll_until("hint labels after Back", async () => (await hint_labels()).length > 0, { timeout_ms: 5000 });
    expect((await in_selected_page(`(win) => [...win.document.documentElement.children].filter((child) => child.getAttribute("data-desertfox-layer") === "${HINTS_LAYER}").length`)) === 1, "Back left two hint layers");
    await press_keys("-k", "Escape");
    await close_selected_tab();
    await poll_until("no page code realm once the tab closed", async () => (await page_code_realms()).length === 0, { timeout_ms: 8000 });
  });

  await run_case("a PDF tab moved to another window keeps its page code, and a pick still follows its link", async () => {
    await home("pc_moved");
    await open_locked("the PDF viewer");
    context.on_teardown(() => chrome(`(async () => { const w = Services.desertfox_key_test_moved_window; delete Services.desertfox_key_test_moved_window; if (w && !w.closed) w.close(); })()`));
    await chrome(`(async () => {
      const w = ${W}.gBrowser.replaceTabWithWindow(${W}.gBrowser.selectedTab);
      Services.desertfox_key_test_moved_window = w;
      await new Promise((resolve) => Services.obs.addObserver(function seen(subject) { if (subject === w) { Services.obs.removeObserver(seen, "browser-delayed-startup-finished"); resolve(); } }, "browser-delayed-startup-finished"));
    })()`);
    await poll_until("the PDF in the new window", () => in_selected_page(pages["the PDF viewer"].ready), { timeout_ms: 10000 });
    await focus_page();
    await pick_hint_at(".annotationLayer a[href]", "the moved PDF");
    await poll_until("the pick in the moved tab to follow the link", async () => (await selected_spec()) === `${origin}/target`, { timeout_ms: 5000 });
    await chrome(`(async () => ${W}.close())()`);
  });

  await run_case("an open PDF gets its page code back with no reload when the setting or the module pref turns on again", async () => {
    await home("pc_again");
    await open_locked("the PDF viewer");
    const snapshot = await session_value(CONFIG_SNAPSHOT_KEY);
    context.on_teardown(() => set_session_value(CONFIG_SNAPSHOT_KEY, snapshot));
    await set_session_value(CONFIG_SNAPSHOT_KEY, { ...snapshot, value: { ...snapshot.value, settings: { ...snapshot.value.settings, browser_module_pages: false } } });
    await poll_until("the page code to go with the setting off", async () => (await listeners()) === 0, { timeout_ms: 5000 });
    await set_session_value(CONFIG_SNAPSHOT_KEY, snapshot);
    await poll_until("the page code back with the setting on", async () => (await listeners()) > 0, { timeout_ms: 8000 });
    await steps.set_pref(false);
    await poll_until("the page code to go with the pref off", async () => (await listeners()) === 0, { timeout_ms: 5000 });
    await steps.set_pref(true);
    await poll_until("the page code back with the pref on", async () => (await listeners()) > 0, { timeout_ms: 8000 });
    await focus_page();
    await press_keys("f");
    await poll_until("hint labels on the PDF that got its code back", async () => (await hint_labels()).length > 0, { timeout_ms: 5000 });
    await press_keys("-k", "Escape");
    await close_selected_tab();
  });

  await run_case("Back after the setting went off shows the PDF with no page code", async () => {
    await home("pc_back_off");
    await open_locked("the PDF viewer");
    await chrome(`(async () => { const b = ${W}.gBrowser.selectedBrowser; b.loadURI(Services.io.newURI("${origin}/away_off"), { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() }); })()`);
    await steps.wait_loaded((spec) => spec.endsWith("/away_off"));
    const snapshot = await session_value(CONFIG_SNAPSHOT_KEY);
    context.on_teardown(() => set_session_value(CONFIG_SNAPSHOT_KEY, snapshot));
    await set_session_value(CONFIG_SNAPSHOT_KEY, { ...snapshot, value: { ...snapshot.value, settings: { ...snapshot.value.settings, browser_module_pages: false } } });
    await poll_until("no page code realm once the setting went off", async () => (await page_code_realms()).length === 0, { timeout_ms: 8000 });
    await chrome(`(async () => ${W}.gBrowser.selectedBrowser.goBack())()`);
    await poll_until("the PDF viewer again", () => in_selected_page(pages["the PDF viewer"].ready), { timeout_ms: 10000 });
    await sleep(1500);
    expect((await listeners()) === 0, "Back revived page code from before the setting went off");
    await set_session_value(CONFIG_SNAPSHOT_KEY, snapshot);
    await close_selected_tab();
  });

  await run_case("about:addons gets no page code", async () => {
    await home("pc_addons");
    await open_tab("about:addons");
    await poll_until("about:addons to load", () => in_selected_page(`(win) => win.document.readyState === "complete"`));
    await sleep(1500);
    expect((await page_code_ran()) === false, "about:addons ran DesertFox's page code");
    expect((await listeners()) === 0, "DesertFox listens on about:addons");
    const seen = await in_selected_page(`(win) => Object.getOwnPropertyNames(win).filter((name) => /desertfox/.test(name))`);
    expect(seen.length === 0, `about:addons holds ${seen.join(", ")}`);
    await close_selected_tab();
  });

  const shot_dir = process.env.DESERTFOX_SHOT_DIR;
  if (shot_dir) {
    for (const scheme of ["light", "dark"]) {
      for (const name of Object.keys(pages)) {
        await run_case(`shot of the hints on ${name} in the ${scheme} theme`, async () => {
          await home(`pc_shot_${scheme}_${name.replace(/\W+/g, "_")}`);
          await chrome(`(async () => { Services.prefs.setIntPref("layout.css.prefers-color-scheme.content-override", ${scheme === "dark" ? 0 : 1}); Services.prefs.setCharPref("reader.color_scheme", "${scheme}"); Services.prefs.setIntPref("pdfjs.viewerCssTheme", ${scheme === "dark" ? 2 : 1}); })()`);
          context.on_teardown(() => chrome(`(async () => { for (const pref of ["layout.css.prefers-color-scheme.content-override", "reader.color_scheme", "pdfjs.viewerCssTheme"]) Services.prefs.clearUserPref(pref); })()`));
          await open_locked(name);
          await press_keys("f");
          await poll_until("hint labels", async () => (await hint_labels()).length > 0, { timeout_ms: 5000 });
          await sleep(300);
          await take_shot(join(shot_dir, `page-code-${name.replace(/\W+/g, "-").toLowerCase()}-${scheme}.png`));
          await press_keys("-k", "Escape");
          await close_selected_tab();
        });
      }
    }
  }
}
