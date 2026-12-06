// What the browser module does around its start and its keymap: the hello it sends, a remapped key, a config reload, and a second window that gets it once and loses it on close.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { module_files } from "./firefox_copy.mjs";
import { module_steps } from "./browser_module_steps.mjs";
import { MODULE_LEVEL } from "../../src/shared/browser_module_levels.ts";

export const areas = ["tabs", "keys", "toolbar"];

const STATE_KEY = "desertfox_browser_module_state";
const MODULE_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../../browser_module");
const W = `Services.wm.getMostRecentWindow("navigator:browser")`;

export async function run_cases(context) {
  const { run_case, setup, expect, poll_until, press_keys, on_teardown, config_copy, config_dir, load_config_dir, sleep, in_background, clear_notices } = context;
  const steps = module_steps(context);
  const { chrome, session_value, module_status, open_tab, focus_page, switches_one, close_selected_tab, home } = steps;
  const state_now = () => session_value(STATE_KEY);
  const selected_index = () => chrome(`(async () => ${W}.gBrowser.tabContainer.selectedIndex)()`);
  const select_index = (index) => chrome(`(async () => { const w = ${W}; w.gBrowser.selectedTab = w.gBrowser.tabs[${index}]; })()`);

  await setup("turn the module on", () => steps.turn_on_module());

  // The pref goes on after Firefox started, so every part has run by then. This case checks that each part says it runs in a real Firefox. The start with the pref already on is core.test.ts's.
  await run_case("the hello DesertFox matched says the module level, lists no part as off and holds nothing else", async () => {
    const hello = await session_value("desertfox_browser_module_hello");
    const fields = Object.keys(hello ?? {}).sort().join(" ");
    expect(hello?.level === MODULE_LEVEL && fields === "level module_version v", `the hello says ${JSON.stringify(hello)}`);
  });

  await run_case("the module follows a remapped J and a key bound to tab.next", async () => {
    await home("bm_remap");
    const dir = config_copy();
    writeFileSync(join(dir, "keymap.d", "90-browser-module.toml"), '[normal]\nJ = "tab.prev"\nL = "tab.next"\n');
    on_teardown(() => load_config_dir(config_dir));
    await load_config_dir(dir);
    await poll_until("the state to hold the remap", async () => {
      const keys = (await state_now())?.keys ?? [];
      return keys.some((row) => row.key === "J" && row.id === "tab.prev") && keys.some((row) => row.key === "L" && row.id === "tab.next");
    });
    await open_tab("about:support");
    await open_tab("about:license");
    await select_index(1);
    await focus_page();
    await switches_one("the remapped J");
    expect((await selected_index()) === 0, `J went to tab ${await selected_index()}, not back to the test page`);
    await select_index(1);
    await focus_page();
    await switches_one("L bound to tab.next", ["L"]);
    expect((await selected_index()) === 2, `L went to tab ${await selected_index()}, not on to about:license`);
    await chrome(`(async () => { const w = ${W}; w.gBrowser.selectedTab = w.gBrowser.tabs[0]; for (const tab of [...w.gBrowser.tabs].slice(1)) w.gBrowser.removeTab(tab); })()`);
  });

  await run_case("a config reload keeps the module on: the state stays whole, and ;V on about:support right after it shows labels and no notice", async () => {
    await home("bm_reload");
    on_teardown(clear_notices);
    on_teardown(() => in_background(`browser.storage.onChanged.removeListener(window.desertfox_key_test_watch_state)`));
    await in_background(`(() => {
      window.desertfox_key_test_gaps = [];
      window.desertfox_key_test_watch_state = (changes, area) => {
        const change = area === "session" && changes.${STATE_KEY};
        if (change && !change.newValue?.caret_keys) window.desertfox_key_test_gaps.push(change.newValue ? "no caret keys" : "no state");
      };
      browser.storage.onChanged.addListener(window.desertfox_key_test_watch_state);
    })()`);
    await poll_until("the state to hold caret keys before the reload", async () => !!(await state_now())?.caret_keys);
    await load_config_dir(config_dir);
    await load_config_dir(config_dir);
    const gaps = JSON.parse(await in_background(`JSON.stringify(window.desertfox_key_test_gaps)`));
    await open_tab("about:support");
    await focus_page();
    await press_keys(";", "V");
    let notices = [];
    const labels = () => chrome(`(async () => [...${W}.document.querySelectorAll(".desertfox-page-hints")].flatMap((host) => [...host.openOrClosedShadowRoot.querySelectorAll(".desertfox-hint")]).length)()`);
    await poll_until("labels or a notice after ;V", async () => {
      notices = JSON.parse(await in_background(`browser.notifications.getAll().then((all) => JSON.stringify(Object.values(all).map((notice) => notice.message)))`));
      return notices.length > 0 || (await labels()) > 0;
    });
    expect(gaps.length === 0 && notices.length === 0, `state gaps ${JSON.stringify(gaps)}, notices ${JSON.stringify(notices)}`);
    await press_keys("-k", "Escape");
    await close_selected_tab();
  });

  await run_case("a second window gets the module once, and closing it takes its listener away", async () => {
    await home("bm_windows");
    // Each names the module's message prefix, but the grab frame script sends no message and names only the global it lends.
    const frame_scripts = () => chrome(`(async () => Services.mm.getDelayedFrameScripts().filter(([url]) => /desertfox-browser-module|desertfox_grab_routes/.test(decodeURIComponent(url))).length)()`);
    const scripts_before = await frame_scripts();
    // The core's report script, and one per feature file that adds its own, as a function or as text.
    // A generated file names the core `core2`, as the bundler renames the shadowed name.
    const expected = 1 + module_files().filter((name) => /\bcore\d*\.add_frame_script(?:_text)?\(/.test(readFileSync(join(MODULE_DIR, name), "utf8"))).length;
    expect(scripts_before === expected, `the module registered ${scripts_before} frame scripts, not ${expected}`);
    const windows_before = (await module_status()).windows;
    await chrome(`(async () => { const w = ${W}.OpenBrowserWindow(); await new Promise((resolve) => Services.obs.addObserver(function seen(subject) { if (subject === w) { Services.obs.removeObserver(seen, "browser-delayed-startup-finished"); resolve(); } }, "browser-delayed-startup-finished")); })()`);
    await poll_until("the new window to get the module", async () => (await module_status()).windows === windows_before + 1);
    expect((await frame_scripts()) === scripts_before, "a second window registered the frame scripts again");
    await chrome(`(async () => { const w = ${W}; w.gBrowser.selectedTab = w.gBrowser.addTrustedTab("about:support"); })()`);
    await poll_until("about:support in the new window", async () => (await steps.selected_spec()) === "about:support");
    await focus_page();
    await switches_one("J in the second window");
    await chrome(`(async () => ${W}.close())()`);
    await poll_until("the closed window to lose the module", async () => (await module_status()).windows === windows_before);
    await sleep(100);
  });
}
