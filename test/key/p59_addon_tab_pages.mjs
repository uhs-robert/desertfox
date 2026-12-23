// DesertFox's own page code on a tab page of another add-on, which the browser module runs there (browser_module/desertfox-locked-pages.js) while the setting browser_module_addons is on.
// The keys of a web page, what the page's own script can reach, and what a restart of DesertFox does to the text kept in memory.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { install_temporary_addon } from "./rdp.mjs";
import { module_steps, NO_EFFECT_MS } from "./browser_module_steps.mjs";
import { vim_steps } from "./addon_vim_steps.mjs";

export const areas = ["hints", "caret", "find", "bundles", "ui", "module", "whichkey", "vim"];

const W = `Services.wm.getMostRecentWindow("navigator:browser")`;
const FIXTURE_DIR = join(import.meta.dirname, "fixtures/addon_pages");
const FIXTURE_ID = "key-test-addon-pages@desertfox.test";
const CONFIG_SNAPSHOT_KEY = "desertfox_browser_module_snapshot_config";
// LAYERS.hints in src/shared/layers.ts, which the test cannot import.
const HINTS_LAYER = 2147483647 - 4;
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
  const { chrome, open_tab, focus_page, in_selected_page, close_selected_tab, home, selected_spec, session_value } = steps;
  const fixture_url = (file) => chrome(`(async () => WebExtensionPolicy.getByID("${FIXTURE_ID}").getURL(${JSON.stringify(file)}))()`);
  const listeners = () => in_selected_page(PAGE_CODE_LISTENERS);
  const hint_labels = () => in_selected_page(HINT_LABELS);
  const mode_is = (mode) => poll_until(`${mode} mode`, async () => new RegExp(mode, "i").test(String(await chrome(BAR_MODE))), { timeout_ms: 5000 });
  const tab_count = () => chrome(`(async () => ${W}.gBrowser.tabs.length)()`);
  const page_code_runs = () => poll_until("the page code to run on the add-on's page", async () => (await listeners()) > 0, { timeout_ms: 8000 });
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
  // What a content script of the web page in the active tab reads.
  const register_value_on_page = (name) => context.in_active_tab(`browser.runtime.sendMessage({ type: "register_read", name: ${JSON.stringify(name)} })`);
  // The text of a text register, as these cases write runs of characters only.
  const register_on_page = async (name) => {
    const value = await register_value_on_page(name);
    return value?.text ?? value;
  };
  const set_register = (name, text) => context.in_background(`(async () => browser.storage.local.set({ ["desertfox_register_" + ${JSON.stringify(name)}]: ${JSON.stringify({ text, linewise: false })} }))()`);

  await setup("turn the module on and install the fixture add-on", async () => {
    const dir = config_copy();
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

  await run_case("on the add-on's tab page the key list shows no stored row and a notice carries no text, while a web page keeps both", async () => {
    const SECRET = "stored-secret-text";
    const HIDDEN = "Hidden on add-on pages";
    await set_register("r", SECRET);
    await context.in_background(`(async () => browser.storage.local.set({ desertfox_quickmarks: { g: "https://example.org/${SECRET}" } }))()`);
    await open_page("at_withheld");
    for (const keys of [["'"], ['"'], ["q"], ["g", "o"]]) {
      await press_keys(...keys);
      await poll_until(`the key list after ${keys.join("")} to say its rows are hidden`, async () => (await shown_text()).includes(HIDDEN), { timeout_ms: 5000 });
      expect(!(await shown_text()).includes(SECRET), `the key list after ${keys.join("")} shows the stored text`);
      await to_normal();
    }
    await chrome(set_clipboard(CLIPBOARD_BEFORE));
    await start_visual();
    await press_keys("y");
    await mode_is("caret");
    const copied = await chrome(clipboard_text);
    expect(copied.startsWith("First"), `the yank copied ${copied}`);
    await poll_until("the notice to say only how many characters", async () => (await shown_text()).includes(`Copied ${copied.length} character`), { timeout_ms: 5000 });
    expect(!(await shown_text()).includes("First"), "the notice shows the copied text");
    await to_normal();
    // A hint pick that copies draws its own notice in the hints' root.
    await chrome(set_clipboard(CLIPBOARD_BEFORE));
    await pick_hint_at("#link", [";", "y", "l"]);
    await poll_until("the hint copy to reach the clipboard", async () => (await chrome(clipboard_text)) !== CLIPBOARD_BEFORE, { timeout_ms: 5000 });
    const hint_copied = await chrome(clipboard_text);
    await poll_until("the hint copy notice to say only how many characters", async () => (await shown_text()).includes(`Copied ${hint_copied.length} character`), { timeout_ms: 5000 });
    expect(!(await shown_text()).includes(hint_copied.slice(0, 12)), `the hint copy notice shows the copied text ${hint_copied}`);
    await to_normal();
    await close_selected_tab();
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

  await run_case("a restart of DesertFox drops the text in memory, the disk's own text is back, and old plain text takes its kind", async () => {
    await home("at_restart");
    await set_register("r", "kept r");
    await set_register('"', "old yank on disk");
    await context.in_background(`(async () => browser.storage.session.set({ desertfox_memory_register_r: { text: "entry", linewise: false } }))()`);
    // Plain text as versions before the register kind stored it, for the start migration.
    await context.in_background(`(async () => browser.storage.local.set({ desertfox_register_q: "old line\\n" }))()`);
    on_teardown(() => context.in_background(`(async () => browser.storage.local.remove("desertfox_register_q"))()`));
    expect((await register_on_page("r")) === "entry", "the text in memory does not win");
    await context.in_background(`(async () => browser.storage.local.remove("desertfox_reinject_report"))()`);
    await run_line(":debug.restart");
    await context.wait_reinject_report();
    await poll_until("a web page to read the disk's text", async () => (await register_on_page("r").catch(() => "")) === "kept r", { timeout_ms: 8000 });
    expect(!(await stored_text()).includes("old yank on disk"), "the start did not remove the old yank from the disk");
    const after = await register_on_page('"');
    expect(after == null, `the old yank is still read: ${JSON.stringify(after)}`);
    const migrated = await register_value_on_page("q");
    expect(migrated?.text === "old line" && migrated?.linewise === true, `old text ending in a line break did not become lines: ${JSON.stringify(migrated)}`);
  });

  const CARET_MODE_LABELS = { vim: "VIM [N]", normal: "NORMAL" };
  // ---- The caret of an email field, on a plain add-on page and on one whose content policy allows no inline style.
  for (const file of ["vault.html", "csp.html"]) {
    await run_case(`vim mode in the email field of the add-on's ${file} shows one caret: the browser's hides while the mode draws its own, and comes back when the mode ends`, async () => {
      await open_page(`at_caret_${file.replace(/\W+/g, "_")}`, file);
      const vim = vim_steps(context, {
        in_page: (code) => in_selected_page(code),
        mode_is: (mode) => poll_until(`${mode} on the bar`, async () => (await chrome(BAR_MODE)) === CARET_MODE_LABELS[mode], { timeout_ms: 5000 }),
        mode_text: () => chrome(BAR_MODE),
        is_open: async () => true,
        refocus: focus_page,
      });
      await vim.field_caret_in();
      await close_selected_tab();
    });
  }

  // ---- The unnamed register of the add-on's own tab page.
  const MODE_LABELS = { vim: "VIM [N]", vim_insert: "VIM [I]", normal: "NORMAL" };
  await run_case("vim mode in the add-on's tab page: yy then p use a register of that add-on, and a web page reads none of it", async () => {
    await open_page("at_vim");
    const vim = vim_steps(context, {
      in_page: (code) => in_selected_page(code),
      mode_is: (mode) => poll_until(`${mode} on the bar`, async () => (await chrome(BAR_MODE)) === MODE_LABELS[mode], { timeout_ms: 5000 }),
      mode_text: () => chrome(BAR_MODE),
      is_open: async () => true,
      refocus: focus_page,
    });
    const origin = await in_selected_page(`(win) => win.location.origin`);
    await vim.set_shared_register("web text");
    await vim.focus_field("ta", "alpha beta gamma");
    await press_keys(...vim.ALT_N);
    await vim.mode_is("vim");
    await press_keys("p");
    await vim.text_is("ta", "aweb textlpha beta gamma", "p of the web page's yank");
    await press_keys("0", "y", "y");
    await poll_until("the page's own yank", async () => Object.keys((await vim.addon_registers()).desertfox_addon_unnamed_registers ?? {}).includes(origin), { timeout_ms: 4000 });
    await to_normal();
    await close_selected_tab();
    await home("at_vim_web");
    const web = await register_value_on_page('"');
    expect(JSON.stringify(web?.text ?? null) === JSON.stringify("web text"), `a web page read ${JSON.stringify(web)}`);
  });

  await run_case("a macro of vim mode in the add-on's tab page replays there with one undo, and stays off the disk with the text typed in it", async () => {
    await open_page("at_vim_macro");
    const vim = vim_steps(context, {
      in_page: (code) => in_selected_page(code),
      mode_is: (mode) => poll_until(`${mode} on the bar`, async () => String(await chrome(BAR_MODE)).includes(MODE_LABELS[mode]), { timeout_ms: 5000 }),
      mode_text: () => chrome(BAR_MODE),
      is_open: async () => true,
      refocus: focus_page,
    });
    const in_session = (code) => context.in_background(`browser.storage.session.get(null).then((items) => (${code})(items))`);
    await vim.focus_field("ta", "alpha beta gamma");
    await press_keys(...vim.ALT_N);
    await vim.mode_is("vim");
    await press_keys("q", "m");
    await poll_until("the recording into m", async () => (await in_session(`(items) => items.desertfox_macro_recording?.register`)) === "m");
    await sleep(200);
    await press_keys("x", "i");
    await vim.mode_is("vim_insert");
    await press_keys("z", "e", "b", "-k", "BackSpace", "-k", "Escape");
    await vim.mode_is("vim");
    await press_keys("q");
    await poll_until("the recording to end", async () => (await in_session(`(items) => items.desertfox_macro_recording ?? null`)) === null);
    const kept = () => in_session(`(items) => JSON.stringify(Object.entries(items).filter(([key]) => /register/.test(key)))`);
    await poll_until("the macro in memory", async () => /z e b <Backspace>/.test(await kept())).catch(async (error) => { throw new Error(`${error.message}: ${await kept()}, on disk ${await stored_text()}`); });
    expect(!/vim\.keys/.test(await stored_text()), `the disk holds ${await stored_text()}`);
    await vim.text_is("ta", "zelpha beta gamma", "the recording");
    await press_keys("0", "2", "@", "m");
    await vim.text_is("ta", "zzeelpha beta gamma", "2@m");
    await sleep(300);
    await press_keys("u");
    await vim.text_is("ta", "zelpha beta gamma", "u");
    await to_normal();
    await close_selected_tab();
  });
}
