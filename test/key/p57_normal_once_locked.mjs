// The one-shot normal prefix <A-o> on pages the browser module handles (browser_module/sources/commands.js): the chord arms one sequence of the locked-page tree, in a text field too.
// In the about:preferences search box and the JSON viewer's filter box, j, 3j and gt run and type nothing, and the field keeps the focus. A key the tree lacks goes nowhere, Escape, a second chord and the idle time end the arm, and the menu bar stays shut.
// In the module's insert and ignore modes the prefix runs one command and the mode stays. After <C-v> the chord goes to the page, as on a web page.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { ALT } from "./harness.mjs";
import { module_steps, panel_steps } from "./browser_module_steps.mjs";

export const areas = ["keys", "tabs"];

const W = `Services.wm.getMostRecentWindow("navigator:browser")`;
const STATE_KEY = "desertfox_browser_module_state";
const MODE_ATTRIBUTE = "desertfox-module-mode";
// The idle time of the arm in commands.js.
const ONCE_IDLE_MS = 3000;
// The module's which-key panel in the newest window, read through its closed shadow root, or null while none is up.
const PANEL_NOW = `(async () => {
  const host = [...${W}.document.documentElement.children].find((child) => child.className === "desertfox-whichkey-host");
  const root = host?.openOrClosedShadowRoot;
  if (!root) return null;
  return { title: root.querySelector(".chip")?.textContent ?? "", rows: [...root.querySelectorAll(".row")].length };
})()`;

export async function run_cases(context) {
  const { run_case, setup, expect, poll_until, press_keys, sleep, in_background, clear_notices, on_teardown, run_line } = context;
  const steps = module_steps(context);
  const { chrome, session_value, open_tab, focus_page, in_selected_page, close_selected_tab, home, page_scroll, switches_one } = steps;
  const panel = panel_steps(context, steps);

  const field_focused = () => chrome(`(async () => ${W}.windowUtils.IMEStatus === Components.interfaces.nsIDOMWindowUtils.IME_STATUS_ENABLED)()`);
  const module_mode = () => chrome(`(async () => ${W}.gBrowser.selectedBrowser.getAttribute(${JSON.stringify(MODE_ATTRIBUTE)}))()`);
  const selected_index = () => chrome(`(async () => { const w = ${W}; return w.gBrowser.tabs.indexOf(w.gBrowser.selectedTab); })()`);
  const menu_bar = () => chrome(`(async () => { const w = ${W}; const bar = w.document.getElementById("toolbar-menubar"); return { inactive: bar?.getAttribute("inactive") ?? null, open: [...w.document.querySelectorAll("menupopup")].filter((p) => p.state === "open").length }; })()`);
  const notices = async () => Object.values((await in_background(`browser.notifications.getAll()`)) ?? {}).length;
  // The keys the page's own listener sees, as "key:trusted", so a key the module took shows nothing.
  const watch_page_keys = () => in_selected_page(`(win) => { win.document.documentElement.dataset.seen = ""; win.addEventListener("keydown", (event) => { win.document.documentElement.dataset.seen += event.key + ":" + event.isTrusted + " "; }, true); return true; }`);
  const seen_keys = () => in_selected_page(`(win) => win.document.documentElement.dataset.seen`);

  // A field of the selected page: focus it, read its text and whether it still has the focus.
  const field = (selector) => ({
    focus: async () => {
      await chrome(`(async () => { const w = ${W}; w.focus(); w.gBrowser.selectedBrowser.focus(); })()`);
      await in_selected_page(`(win) => { const box = win.document.querySelector(${JSON.stringify(selector)}); box.value = ""; box.focus(); return true; }`);
      await poll_until(`${selector} to take the focus`, field_focused);
      // The frame script's report of the focus lands within a frame or two.
      await sleep(100);
    },
    state: () => in_selected_page(`(win) => { const box = win.document.querySelector(${JSON.stringify(selector)}); return { value: box?.value ?? null, focused: win.document.activeElement === box }; }`),
  });
  const typed_nothing = async (box, what) => {
    await sleep(300);
    const now = await box.state();
    expect(now.value === "" && now.focused, `${what}: the field reads ${JSON.stringify(now)}`);
  };
  const scrolls_after_chord = async (keys, what) => {
    const before = await page_scroll();
    await press_keys(...ALT("o"), ...keys);
    await poll_until(`${what} to scroll`, async () => (await page_scroll()) > before, { timeout_ms: 3000 });
  };
  const preferences = async (id) => {
    await home(id);
    await open_tab("about:preferences");
    await poll_until("about:preferences to draw its content", () => in_selected_page(`(win) => win.document.readyState === "complete" && (win.document.body?.textContent?.length ?? 0) > 20`), { timeout_ms: 8000 });
    await focus_page();
  };

  await setup("turn the module on and wait for the chord in the state", async () => {
    await steps.turn_on_module();
    await poll_until("the state's chord", async () => (await session_value(STATE_KEY))?.normal_once_keys?.includes("<A-o>"), { timeout_ms: 5000 });
  });

  await run_case("in the about:preferences search box, Alt+O then j and 3j scroll the page, type nothing and keep the focus, and the next j types", async () => {
    await preferences("p57l_scroll");
    const box = field("#searchInput");
    await box.focus();
    await watch_page_keys();
    await scrolls_after_chord(["j"], "j after Alt+O");
    await typed_nothing(box, "j after Alt+O");
    await scrolls_after_chord(["3", "j"], "3j after Alt+O");
    await typed_nothing(box, "3j after Alt+O");
    // The chord's own keydown goes on to the page with its default prevented, the sequence's keys do not.
    expect(!/\b[j3]:/.test(await seen_keys()), `the page saw a key the module took: ${await seen_keys()}`);
    await press_keys("j");
    await poll_until("a plain j to type into the box", async () => (await box.state()).value === "j");
    await close_selected_tab();
  });

  await run_case("in the about:preferences search box, Alt+O shows the root list, gt goes to the next tab and types nothing", async () => {
    await preferences("p57l_gt");
    const box = field("#searchInput");
    await box.focus();
    const start = await selected_index();
    await press_keys(...ALT("o"));
    await poll_until("the root list after Alt+O", async () => (await chrome(PANEL_NOW))?.rows > 0, { timeout_ms: 3000 });
    await press_keys("g", "t");
    await poll_until("gt after Alt+O to select another tab", async () => (await selected_index()) !== start, { timeout_ms: 5000 });
    await chrome(`(async () => { const w = ${W}; w.gBrowser.selectedTab = w.gBrowser.tabs[${start}]; })()`);
    await poll_until("the preferences tab to be selected again", async () => (await selected_index()) === start);
    expect((await box.state()).value === "", "gt typed into the box");
    await close_selected_tab();
  });

  await run_case("in the search box, a key the tree lacks after Alt+O goes nowhere and shows nothing, and Escape, a second chord and the idle time end the arm", async () => {
    await preferences("p57l_end");
    const box = field("#searchInput");
    await box.focus();
    await clear_notices();
    on_teardown(clear_notices);
    await in_background(`(() => { globalThis.p57l_commands = []; browser.commands.onCommand.addListener((name) => globalThis.p57l_commands.push(name)); return true; })()`);
    // `q` is `macro.record` in the module tree, so the unbound `c` stands for a key the tree lacks.
    await press_keys(...ALT("o"), "c");
    await typed_nothing(box, "c after Alt+O");
    await sleep(500);
    expect((await notices()) === 0, "c after Alt+O reached the extension");
    expect((await in_background(`globalThis.p57l_commands.length`)) === 0, "the Firefox shortcut fired for Alt+O too");
    await press_keys(...ALT("o"), "-k", "Escape");
    await typed_nothing(box, "Escape after Alt+O");
    await press_keys(...ALT("o"), ...ALT("o"));
    await typed_nothing(box, "Alt+O twice");
    const bar = await menu_bar();
    expect(bar.open === 0 && bar.inactive === "true", `the chord opened the menu bar: ${JSON.stringify(bar)}`);
    await press_keys("j");
    await poll_until("j after the second chord to type", async () => (await box.state()).value === "j");
    await box.focus();
    await press_keys(...ALT("o"));
    await sleep(ONCE_IDLE_MS + 500);
    await press_keys("j");
    await poll_until("j after the idle time to type", async () => (await box.state()).value === "j");
    await close_selected_tab();
  });

  await run_case("in the search box, Alt+O : and keys typed fast put them in the panel line, and the focus comes back to the box when it closes", async () => {
    await preferences("p57l_line");
    const box = field("#searchInput");
    await box.focus();
    await press_keys(...ALT("o"));
    await press_keys(":abc");
    await panel.wait_open("Alt+O :");
    await panel.line_holds("abc");
    await press_keys("-k", "Escape");
    await poll_until("the focus to come back to the box", async () => (await box.state()).focused && (await field_focused()), { timeout_ms: 3000 });
    expect((await box.state()).value === "", "the line's keys reached the box");
    await close_selected_tab();
  });

  for (const [mode, enter, leave] of [
    ["insert", ["i"], ["-k", "Escape"]],
    ["ignore", ["-M", "shift", "-k", "Escape", "-m", "shift"], ["-M", "shift", "-k", "Escape", "-m", "shift"]],
  ]) {
    await run_case(`in the module's ${mode} mode, Alt+O then j scrolls once, the mode stays and j then goes to the page`, async () => {
      await preferences(`p57l_${mode}`);
      await watch_page_keys();
      await press_keys(...enter);
      await poll_until(`${mode} mode`, async () => (await module_mode()) === mode);
      await scrolls_after_chord(["j"], `j after Alt+O in ${mode} mode`);
      await sleep(300);
      expect((await module_mode()) === mode, `${mode} mode ended after the one-shot`);
      expect(!(await seen_keys()).includes("j:"), `the page saw the j of the one-shot: ${await seen_keys()}`);
      await press_keys("j");
      await poll_until(`j to reach the page in ${mode} mode`, async () => (await seen_keys()).includes("j:true"));
      await press_keys(...leave);
      await poll_until(`${mode} mode to end`, async () => (await module_mode()) === null);
      await close_selected_tab();
    });
  }

  await run_case("after <C-v> Alt+O goes to the page and arms nothing, pass-next ends, and j then scrolls as a plain key", async () => {
    await preferences("p57l_pass");
    await watch_page_keys();
    await press_keys("-M", "ctrl", "v", "-m", "ctrl");
    await poll_until("pass-next", async () => (await module_mode()) === "pass");
    await press_keys(...ALT("o"));
    await poll_until("the page to see the chord", async () => (await seen_keys()).includes("o:true"));
    await poll_until("pass-next to end", async () => (await module_mode()) === null);
    await sleep(300);
    expect((await chrome(PANEL_NOW)) === null, "the chord after <C-v> showed the root list");
    const before = await page_scroll();
    await press_keys("j");
    await poll_until("j to scroll as a plain key", async () => (await page_scroll()) > before, { timeout_ms: 3000 });
    await close_selected_tab();
  });

  await run_case("in the JSON viewer's filter box with browser_module_pages off, a page in a content process, Alt+O then j scrolls and J switches the tab, typing nothing", async () => {
    await home("p57l_json");
    on_teardown(() => run_line(":unset browser_module_pages"));
    await run_line(":set browser_module_pages false");
    await poll_until("browser_module_pages to be off", async () => (await session_value("desertfox_browser_module_snapshot_config"))?.value?.settings?.browser_module_pages !== true);
    const files_dir = mkdtempSync(join(tmpdir(), "desertfox-p57l-"));
    on_teardown(() => rmSync(files_dir, { recursive: true, force: true }));
    const json = join(files_dir, "p57l.json");
    writeFileSync(json, JSON.stringify(Object.fromEntries(Array.from({ length: 300 }, (_, index) => [`key_${index}`, { index, words: "desert fox" }]))));
    await open_tab(pathToFileURL(json).href, { loaded: (spec) => spec.endsWith("p57l.json") });
    try {
      await poll_until("the JSON viewer to draw its rows", () => in_selected_page(`(win) => win.document.querySelectorAll("tr").length > 50`), { timeout_ms: 8000 });
      const box = field(".searchBox");
      await box.focus();
      await poll_until("the module to have the JSON viewer, with no DesertFox page code there", async () => {
        const tabs = (await session_value(STATE_KEY))?.tabs ?? {};
        const id = await in_background(`browser.tabs.query({ active: true, currentWindow: true }).then(([tab]) => tab.id)`);
        return tabs[String(id)]?.live !== true;
      });
      await in_background(`(() => { globalThis.p57l_commands = []; browser.commands.onCommand.addListener((name) => globalThis.p57l_commands.push(name)); return true; })()`);
      await scrolls_after_chord(["j"], "j after Alt+O in the JSON viewer");
      await typed_nothing(box, "j after Alt+O in the JSON viewer");
      await press_keys(...ALT("o"), "c");
      await typed_nothing(box, "c after Alt+O in the JSON viewer");
      expect((await in_background(`globalThis.p57l_commands.length`)) === 0, "the Firefox shortcut fired for Alt+O in a content process too");
      await switches_one("J after Alt+O in the JSON viewer", [...ALT("o"), "J"]);
    } finally {
      // A JSON tab left selected with its filter box focused takes the teardown's `:`, so the command line never opens.
      await chrome(`(async () => { const w = ${W}; w.gBrowser.selectedTab = w.gBrowser.tabs[w.gBrowser.tabs.length - 1]; })()`);
      await close_selected_tab();
    }
  });
}
