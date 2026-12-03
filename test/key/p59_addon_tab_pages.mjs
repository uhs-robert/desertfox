// DesertFox's own page code on a tab page of another add-on, which the browser module runs there (browser_module/desertfox-locked-pages.js) while the setting browser_module_addons is on.
// The keys of a web page, what its text leaves in storage, what the page's own script can reach, and the end of the page code: the setting off, the add-on disabled and reloaded.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { install_temporary_addon } from "./rdp.mjs";
import { module_steps, NO_EFFECT_MS, panel_steps } from "./browser_module_steps.mjs";

export const areas = ["hints", "caret", "find", "bundles", "ui", "module"];

const W = `Services.wm.getMostRecentWindow("navigator:browser")`;
const FIXTURE_DIR = join(import.meta.dirname, "fixtures/addon_pages");
const FIXTURE_ID = "key-test-addon-pages@desertfox.test";
const CONFIG_SNAPSHOT_KEY = "desertfox_browser_module_snapshot_config";
// LAYERS.hints in src/shared/layers.ts, which the test cannot import.
const HINTS_LAYER = 2147483647 - 4;
const ENTRY = "https://example.org/entry";
// What yL copies of it.
const ENTRY_LINE = `- [entry link](${ENTRY})`;
const CLIPBOARD_BEFORE = "before the command";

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
const BAR_MODE = `(async () => {
  const bar = ${W}.document.getElementById("desertfox-statusbar");
  return bar?.hasAttribute("data-on") ? (bar.querySelector(".dfx-left")?.firstElementChild?.textContent ?? null) : null;
})()`;

export async function run_cases(context) {
  const { run_case, setup, expect, poll_until, press_keys, sleep, run_line, on_teardown, rdp, config_copy, load_config_dir } = context;
  const steps = module_steps(context);
  const panel = panel_steps(context, steps);
  const { chrome, open_tab, focus_page, in_selected_page, close_selected_tab, home, selected_spec, session_value } = steps;
  const fixture_url = (file) => chrome(`(async () => WebExtensionPolicy.getByID("${FIXTURE_ID}").getURL(${JSON.stringify(file)}))()`);
  const listeners = () => in_selected_page(PAGE_CODE_LISTENERS);
  const hint_labels = () => in_selected_page(HINT_LABELS);
  const mode_is = (mode) => poll_until(`${mode} mode`, async () => new RegExp(mode, "i").test(String(await chrome(BAR_MODE))), { timeout_ms: 5000 });
  const tab_count = () => chrome(`(async () => ${W}.gBrowser.tabs.length)()`);
  const page_code_realms = () =>
    chrome(`(async () => {
      const manager = Cc["@mozilla.org/memory-reporter-manager;1"].getService(Ci.nsIMemoryReporterManager);
      await new Promise((resolve) => manager.minimizeMemoryUsage(resolve));
      const realms = new Set();
      await new Promise((resolve) => manager.getReports((process, path) => { if (path.startsWith("js-main-runtime-realms/") && path.endsWith("DesertFox page code")) realms.add(process + " " + path); }, null, resolve, null, false));
      return realms.size;
    })()`);
  const page_code_runs = () => poll_until("the page code to run on the add-on's page", async () => (await listeners()) > 0, { timeout_ms: 8000 });
  const page_code_gone = (what) => poll_until(`the page code to go with ${what}`, async () => (await listeners()) === 0, { timeout_ms: 8000 });
  const addons_setting = async (on) => {
    await run_line(`:set browser_module_addons ${on}`);
    await poll_until(`the config snapshot with the setting ${on}`, async () => (await session_value(CONFIG_SNAPSHOT_KEY))?.value?.settings?.browser_module_addons === on, { timeout_ms: 8000 });
  };
  async function open_page(id, file = "vault.html") {
    await home(id);
    await open_tab(await fixture_url(file), { loaded: (spec) => spec.startsWith("moz-extension:") });
    await page_code_runs();
    await focus_page();
  }
  const show = async (what) => {
    await in_selected_page(`(win) => { win.document.documentElement.dataset.show = ${JSON.stringify(what)}; return true; }`);
    await sleep(150);
  };
  const to_normal = async () => {
    for (let press = 0; press < 3; press++) await press_keys("-k", "Escape");
    await focus_page();
    await mode_is("normal");
  };
  async function pick_hint_at(selector, keys) {
    await press_keys(...keys);
    await poll_until("hint labels", async () => (await hint_labels()).length > 0, { timeout_ms: 5000 });
    const labels = await hint_labels();
    const target = await in_selected_page(`(win) => { const box = win.document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: box.left, y: box.top }; }`);
    const nearest = labels.reduce((best, label) => (Math.hypot(label.x - target.x, label.y - target.y) < Math.hypot(best.x - target.x, best.y - target.y) ? label : best));
    await press_keys(nearest.text);
  }
  const selected_text = () => in_selected_page(`(win) => win.getSelection().toString()`);
  const start_visual = async () => {
    await press_keys("v");
    await mode_is("caret");
    await press_keys("v");
    await mode_is("visual");
    await press_keys("w");
    await poll_until("w to grow the selection", async () => (await selected_text()).length > 1, { timeout_ms: 3000 });
  };
  async function search_zebra() {
    await press_keys("/");
    await context.wait_cmdline((state) => state.open);
    await context.type_in_line("zebra");
    await press_keys("-k", "Return");
    await context.wait_cmdline((state) => !state.open);
    await press_keys("n");
    await poll_until("n to show the match's place", async () => /1 of 1/.test(await shown_text()), { timeout_ms: 5000 });
  }
  const shown_text = async () =>
    `${await steps.bar_message()} ${await in_selected_page(`(win) => [...win.document.documentElement.children].map((child) => ((root) => [...(root?.children ?? [])].filter((node) => node.localName !== "style").map((node) => node.textContent).join(""))(child.openOrClosedShadowRoot)).join(" ")`)}`;
  // What the disk holds of registers and typed lines.
  const stored_text = () =>
    context.in_background(`(async () => JSON.stringify(Object.entries(await browser.storage.local.get(null)).filter(([key]) => key.startsWith("desertfox_register_") || key === "desertfox_cmdline_history")))()`);
  const unnamed_register = async () => (await session_value("desertfox_unnamed_register")) ?? undefined;
  const memory_register = async (name) => (await session_value(`desertfox_memory_register_${name}`)) ?? undefined;
  // What a content script of the web page in the active tab reads.
  const register_on_page = (name) => context.in_active_tab(`browser.runtime.sendMessage({ type: "register_read", name: ${JSON.stringify(name)} })`);
  const set_register = (name, text) => context.in_background(`(async () => browser.storage.local.set({ ["desertfox_register_" + ${JSON.stringify(name)}]: ${JSON.stringify(text)} }))()`);
  const copies = async (what, wanted, run) => {
    await chrome(set_clipboard(CLIPBOARD_BEFORE));
    await run();
    await poll_until(`${what} to copy`, async () => (await chrome(clipboard_text)).includes(wanted), { timeout_ms: 5000 });
  };

  await setup("turn the module on with the text commands on keys, and install the fixture add-on", async () => {
    const dir = config_copy();
    // A stub editor that appends to the scratch file and quits, so <C-o> ends at once with changed text.
    writeFileSync(join(dir, "editor.toml"), 'argv = ["sh", "-c", "printf \' edited\' >> \\"$0\\"", "{file}"]\n');
    writeFileSync(join(dir, "keymap.d/95-addon-pages.toml"), ["[normal]", '",c" = "page.clipboard --action=copy"', '",1" = "find.page_text --text=zebra"', ""].join("\n"));
    const settings = join(dir, "settings.toml");
    writeFileSync(settings, `toast_ms = 800\ntoast_error_ms = 1500\n${readFileSync(settings, "utf8")}`);
    await load_config_dir(dir);
    await steps.turn_on_module();
    await install_temporary_addon(rdp, FIXTURE_DIR);
    on_teardown(() => chrome(`(async () => { const { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs"); await (await AddonManager.getAddonByID("${FIXTURE_ID}"))?.uninstall(); })()`));
  });

  await run_case("with no setting changed, the keys of a web page work on the add-on's tab page: hints, a Copy button at once, scroll, caret, find, yL, insert mode and the command line", async () => {
    expect((await session_value(CONFIG_SNAPSHOT_KEY))?.value?.settings?.browser_module_addons === true, "the setting is off by default");
    await open_page("at_keys");
    await press_keys("j");
    await poll_until("j to scroll", () => in_selected_page(`(win) => win.scrollY > 0`), { timeout_ms: 3000 });
    await press_keys("g", "g");
    await poll_until("gg to scroll back", () => in_selected_page(`(win) => win.scrollY === 0`), { timeout_ms: 3000 });
    await pick_hint_at("#copy", ["f"]);
    await poll_until("the page's Copy button to run", async () => (await in_selected_page(`(win) => win.document.documentElement.dataset.copied`)) === "yes", { timeout_ms: 3000 });
    await to_normal();
    await chrome(set_clipboard(CLIPBOARD_BEFORE));
    await press_keys("y", "L");
    await poll_until("yL to copy the link", async () => (await chrome(clipboard_text)).includes("https://example.org/entry"), { timeout_ms: 5000 });
    await start_visual();
    await press_keys("y");
    await mode_is("caret");
    expect((await chrome(clipboard_text)).startsWith("First"), `the yank copied ${await chrome(clipboard_text)}`);
    await to_normal();
    await search_zebra();
    await to_normal();
    await pick_hint_at("#field", ["f"]);
    await mode_is("insert");
    await press_keys("-k", "End");
    await press_keys("j");
    await poll_until("j to type in the field", () => in_selected_page(`(win) => win.document.querySelector("#field").value.endsWith("j")`), { timeout_ms: 3000 });
    await to_normal();
    await press_keys("f");
    await poll_until("hint labels", async () => (await hint_labels()).length > 0, { timeout_ms: 5000 });
    await to_normal();
    await close_selected_tab();
  });

  async function open_password_page(id) {
    await open_page(id);
    await show("password");
    await focus_page();
  }

  await run_case("also on a page with a password field, each copy writes the clipboard, a named register holds its text in memory until a web page fills it, and the disk keeps its own text", async () => {
    await context.in_background(`(async () => browser.storage.session.set({ desertfox_unnamed_register: "kept unnamed" }))()`);
    await set_register("a", "kept named");
    await open_password_page("at_store_copies");
    for (const keys of [["y", "L"], ["y", "l"]]) await copies(keys.join(""), "https://example.org/entry", () => press_keys(...keys));
    await copies("yy", "moz-extension:", () => press_keys("y", "y"));
    await copies(";yt", "made-up entry", () => pick_hint_at("#entry", [";", "y", "t"]));
    await to_normal();
    await copies("the visual yank", "First", async () => (await start_visual(), press_keys("y")));
    await to_normal();
    await copies("page.clipboard copy", "First entry", async () => (await in_selected_page(`(win) => { win.getSelection().selectAllChildren(win.document.querySelector("h1")); return true; }`), press_keys(",", "c")));
    for (const [register, held] of [["A", `kept named${ENTRY_LINE}`], ["a", ENTRY_LINE]]) {
      await copies(`"${register}yL`, ENTRY, () => press_keys('"', register, "y", "L"));
      await poll_until(`register ${register} to hold the text in memory`, async () => (await memory_register("a")) === held, { timeout_ms: 5000 });
    }
    const stored = await stored_text();
    expect(stored.includes("kept named") && !stored.includes("kept unnamed") && (await unnamed_register()) === "kept unnamed" && !/made-up|example\.org\/entry|First|moz-extension:/.test(stored), `the registers on disk: ${stored}`);
    await close_selected_tab();
    await home("at_store_read");
    await poll_until("a web page to read the text in memory", async () => (await register_on_page("a")) === ENTRY_LINE, { timeout_ms: 5000 });
    await focus_page();
    await press_keys('"', "a", "y", "y");
    await poll_until("a web page's yank to replace the text in memory", async () => (await memory_register("a")) === undefined && (await register_on_page("a")).includes("at_store_read"), { timeout_ms: 5000 });
    expect((await stored_text()).includes("at_store_read"), "the web page's yank is not on disk");
    await poll_until("the web page's yank to fill the unnamed register in memory", async () => ((await unnamed_register()) ?? "").includes("at_store_read"), { timeout_ms: 5000 });
    expect(!(await stored_text()).includes("desertfox_register_\\\""), "the unnamed register is on disk");
  });

  await run_case("a macro with a step on the add-on's page goes whole to memory and a web page reads it, and one of a web page alone goes to disk", async () => {
    const recorded = (name) => poll_until(`register ${name} to hold the macro`, async () => Array.isArray(await register_on_page(name)), { timeout_ms: 5000 });
    // The pages get the stop key with the recording.
    const recording_shows = async () => {
      await poll_until("the recording to start", async () => (await session_value("desertfox_macro_recording")) !== null, { timeout_ms: 5000 });
      await sleep(NO_EFFECT_MS);
    };
    await home("at_macro_mixed");
    await focus_page();
    await press_keys("q", "m");
    await recording_shows();
    await press_keys("j");
    await open_tab(await fixture_url("vault.html"), { loaded: (spec) => spec.startsWith("moz-extension:") });
    await page_code_runs();
    await focus_page();
    await pick_hint_at("#field", ["f"]);
    await mode_is("insert");
    await press_keys("-k", "End");
    await press_keys("secret");
    await to_normal();
    await press_keys("q");
    await poll_until("the macro to be in memory", async () => JSON.stringify((await memory_register("m")) ?? "").includes("secret"), { timeout_ms: 5000 });
    expect(!/register_m|secret/.test(await stored_text()), `the disk holds ${await stored_text()}`);
    await close_selected_tab();
    await home("at_macro_play");
    await recorded("m");
    await focus_page();
    await press_keys("q", "n");
    await recording_shows();
    await press_keys("j");
    await press_keys("q");
    await recorded("n");
    expect(/register_n/.test(await stored_text()) && (await memory_register("n")) === undefined, "a macro of a web page alone is not on disk");
  });

  await run_case("also on a page with a password field, text hints, the heading list, find and Firefox's Finder search it, its search goes to memory, and neither it nor a line typed there is stored on disk", async () => {
    await set_register("/", "kept search");
    await open_password_page("at_store_search");
    await press_keys("f");
    await poll_until("hint labels", async () => (await hint_labels()).length > 0, { timeout_ms: 5000 });
    await press_keys("/", "c", "o", "p", "y");
    await press_keys("-k", "Return");
    await poll_until("text hints to pick the Copy button", async () => (await in_selected_page(`(win) => win.document.documentElement.dataset.copied`)) === "yes", { timeout_ms: 5000 });
    await to_normal();
    await press_keys("s", "h");
    await context.wait_cmdline((state) => state.open && JSON.stringify(state).includes("First entry heading"), "sh to list the heading");
    await context.type_in_line("First");
    await press_keys("-k", "Return");
    await context.wait_cmdline((state) => !state.open);
    await to_normal();
    await run_line(":heading First");
    await search_zebra();
    await to_normal();
    await press_keys(",", "1");
    await poll_until("Firefox's Finder to search the page", async () => /1\/1/.test(await shown_text()), { timeout_ms: 5000 });
    await sleep(NO_EFFECT_MS);
    const stored = await stored_text();
    expect(stored.includes("kept search") && !/zebra|heading/.test(stored), `the disk holds ${stored}`);
    expect((await memory_register("/")) === "zebra", "the search is not in memory");
    await close_selected_tab();
    await home("at_store_after");
    await run_line(":set toast_ms 900");
    await poll_until("a line typed on a web page to be stored", async () => (await stored_text()).includes("set toast_ms 900"), { timeout_ms: 5000 });
  });

  await run_case("a page that sends DesertFox's message types and types untrusted keys runs nothing, and sees nothing of DesertFox on its window", async () => {
    await open_page("at_hostile");
    const tabs = await tab_count();
    await show("hostile");
    await poll_until("the page to have sent them", async () => (await in_selected_page(`(win) => win.document.documentElement.dataset.hostile`)) === "done", { timeout_ms: 3000 });
    await sleep(NO_EFFECT_MS);
    expect((await tab_count()) === tabs && (await selected_spec()).startsWith("moz-extension:"), "a message of the page ran a command");
    const seen = await in_selected_page(`(win) => win.document.documentElement.dataset.seen`);
    expect(seen === "[]", `the page sees ${seen}`);
    expect(!(await stored_text()).includes("from the page"), "the page wrote a register");
    expect((await listeners()) > 0, "the page code stopped");
    await close_selected_tab();
  });

  await run_case("the setting off drops the page code of the open page and leaves its keys to the module, and on again brings it back with no reload", async () => {
    await open_page("at_off");
    await chrome(`(async () => { Services.desertfox_key_test_addon_tab = ${W}.gBrowser.selectedTab; })()`);
    on_teardown(() => chrome(`(async () => { delete Services.desertfox_key_test_addon_tab; })()`));
    const back_to_addon_tab = () => chrome(`(async () => { const w = ${W}; w.gBrowser.selectedTab = Services.desertfox_key_test_addon_tab; })()`);
    const first_tab = () => chrome(`(async () => { const w = ${W}; w.gBrowser.selectedTab = w.gBrowser.tabs[0]; w.gBrowser.selectedBrowser.focus(); })()`);
    await first_tab();
    await home("at_off_line");
    await addons_setting(false);
    await back_to_addon_tab();
    await page_code_gone("the setting off");
    await focus_page();
    await press_keys("f");
    await sleep(NO_EFFECT_MS);
    expect((await hint_labels()).length === 0, "f still drew labels");
    await steps.switches_one("the module's J on the page");
    await back_to_addon_tab();
    await focus_page();
    const find_zebra = async () => {
      await press_keys("/");
      await panel.wait_open("/");
      await press_keys("zebra");
      await panel.line_holds("zebra");
      await press_keys("-k", "Return");
      await poll_until("Enter to close the panel", async () => (await panel.state()).state === "none", { timeout_ms: 5000 });
    };
    await find_zebra();
    await poll_until("the module's / to find the word", async () => (await selected_text()) === "zebra" && /1\/1/.test(await shown_text()), { timeout_ms: 6000 });
    await sleep(NO_EFFECT_MS);
    expect(!(await stored_text()).includes("zebra"), "the module's search was stored");
    await first_tab();
    await home("at_on_line");
    await addons_setting(true);
    await back_to_addon_tab();
    await page_code_runs();
    await focus_page();
    await press_keys("f");
    await poll_until("hint labels again", async () => (await hint_labels()).length > 0, { timeout_ms: 5000 });
    await to_normal();
    await close_selected_tab();
  });

  await run_case("the external editor's result reaches a field on the add-on's tab page, and the clipboard keeps its own text", async () => {
    await open_page("at_editor");
    await chrome(set_clipboard(CLIPBOARD_BEFORE));
    await pick_hint_at("#field", ["f"]);
    await mode_is("insert");
    await press_keys("-M", "ctrl", "o", "-m", "ctrl");
    await poll_until("the editor's text to reach the field", () => in_selected_page(`(win) => win.document.querySelector("#field").value === "made-up field text edited"`), { timeout_ms: 15000 });
    expect((await chrome(clipboard_text)) === CLIPBOARD_BEFORE, `the clipboard holds ${await chrome(clipboard_text)}`);
    await to_normal();
    await close_selected_tab();
  });

  await run_case("the options page about:addons embeds gets no page code", async () => {
    await home("at_options");
    await open_tab("about:addons");
    await chrome(`(async () => { const b = ${W}.gBrowser.selectedBrowser; await b.contentWindow.loadView("detail/" + encodeURIComponent("${FIXTURE_ID}") + "/preferences"); })()`);
    await poll_until("the options page to show", () => chrome(`(async () => !!${W}.gBrowser.selectedBrowser.contentDocument.getElementById("addon-inline-options")?.currentURI?.spec.startsWith("moz-extension:"))()`), { timeout_ms: 8000 });
    await sleep(1500);
    expect((await page_code_realms()) === 0, "page code runs with only about:addons open");
    await close_selected_tab();
  });

  await run_case("the add-on disabled, enabled and reloaded with its page open leaves no page code behind, and its next page gets it again", async () => {
    const addon = (code) => chrome(`(async () => { const { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs"); const addon = await AddonManager.getAddonByID("${FIXTURE_ID}"); ${code} })()`);
    for (const [what, end] of [["disabled", "await addon.disable();"], ["reloaded", "await addon.reload();"]]) {
      await open_page(`at_${what}`);
      expect((await page_code_realms()) === 1, `one realm before the add-on is ${what}`);
      await addon(end);
      await poll_until(`no page code realm once the add-on is ${what}`, async () => (await page_code_realms()) === 0, { timeout_ms: 10000 });
      if (what === "disabled") await addon("await addon.enable();");
      await poll_until("the add-on to run again", () => chrome(`(async () => WebExtensionPolicy.getByID("${FIXTURE_ID}")?.active === true)()`), { timeout_ms: 8000 });
    }
    await open_page("at_after");
    await close_selected_tab();
    await poll_until("no page code realm once the tab closed", async () => (await page_code_realms()) === 0, { timeout_ms: 8000 });
  });

  await run_case("a restart of DesertFox drops the text in memory, and the disk's own text is back", async () => {
    await home("at_restart");
    await set_register("r", "kept r");
    await set_register('"', "old yank on disk");
    await context.in_background(`(async () => browser.storage.session.set({ desertfox_memory_register_r: "entry" }))()`);
    expect((await register_on_page("r")) === "entry", "the text in memory does not win");
    await context.in_background(`(async () => browser.storage.local.remove("desertfox_reinject_report"))()`);
    await run_line(":debug.restart");
    await context.wait_reinject_report();
    await poll_until("a web page to read the disk's text", async () => (await register_on_page("r").catch(() => "")) === "kept r", { timeout_ms: 8000 });
    expect(!(await stored_text()).includes("old yank on disk"), "the start did not remove the old yank from the disk");
    const after = await register_on_page('"');
    expect(after == null, `the old yank is still read: ${JSON.stringify(after)}`);
  });
}
