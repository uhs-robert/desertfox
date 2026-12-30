// The which-key panel the browser module draws in chrome (browser_module/desertfox-whichkey.js) on pages where no DesertFox page code runs: about:preferences in the parent process and the PDF viewer with browser_module_pages off.
// Also that it leaves with the keys (a leaf, Escape, a tab switch), that it draws the reticle look from the add-on package, and that with browser_module_pages on the page code's own panel is the only one on the PDF viewer.
// Set DESERTFOX_SHOT_DIR to also save screenshots of the panel.
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { make_pdf, module_steps, NO_EFFECT_MS } from "./browser_module_steps.mjs";

export const areas = ["whichkey", "keys", "ui"];

const W = `Services.wm.getMostRecentWindow("navigator:browser")`;
const STATE_KEY = "desertfox_browser_module_state";
const CONFIG_SNAPSHOT_KEY = "desertfox_browser_module_snapshot_config";
// The panel in the newest window, read through its closed shadow root, or null while none is up.
const PANEL_NOW = `(async () => {
  const host = [...${W}.document.documentElement.children].find((child) => child.className === "desertfox-whichkey-host");
  const root = host?.openOrClosedShadowRoot;
  if (!root) return null;
  const box = root.querySelector(".frame")?.getBoundingClientRect();
  return { title: root.querySelector(".chip")?.textContent ?? "", rows: [...root.querySelectorAll(".row")].map((row) => row.textContent), footer: root.querySelector(".footer")?.textContent ?? "", width: box?.width ?? 0, height: box?.height ?? 0 };
})()`;
// Two computed styles of the panel's parts, which differ between the ui styles: the chip's text case and the frame's background, read through the closed shadow root.
const PANEL_LOOK = `(async () => {
  const host = [...${W}.document.documentElement.children].find((child) => child.className === "desertfox-whichkey-host");
  const root = host?.openOrClosedShadowRoot;
  if (!root) return null;
  const chip = getComputedStyle(root.querySelector(".chip"));
  return { transform: chip.textTransform, chip_radius: chip.borderTopLeftRadius, visibility: host.style.visibility, sheets: root.adoptedStyleSheets.length };
})()`;
// The page code's own panel. The key-test build marks its host.
const PAGE_PANEL = `(win) => [...win.document.documentElement.children].some((child) => child.hasAttribute("data-desertfox-whichkey") && child.isConnected)`;

export async function run_cases(context) {
  const { run_case, setup, expect, poll_until, press_keys, sleep, run_line, on_teardown, take_shot } = context;
  const steps = module_steps(context);
  const { chrome, session_value, open_tab, focus_page, in_selected_page, close_selected_tab, home } = steps;
  const shot_dir = process.env.DESERTFOX_SHOT_DIR;
  const shot = async (name) => {
    if (!shot_dir) return;
    await sleep(300);
    await take_shot(join(shot_dir, `whichkey-${name}.png`));
  };
  const files_dir = mkdtempSync(join(tmpdir(), "desertfox-module-whichkey-"));
  writeFileSync(join(files_dir, "long.pdf"), make_pdf(6), "latin1");
  const pdf_url = pathToFileURL(join(files_dir, "long.pdf")).href;

  const panel_now = () => chrome(PANEL_NOW);
  let g_rows = 0;
  const shows_g = async (where) => {
    await press_keys("g");
    await poll_until(`the which-key panel for g on ${where}`, async () => (await panel_now())?.rows.length === g_rows, { timeout_ms: 3000 });
    const panel = await panel_now();
    expect(panel.title === "+Go", `the title on ${where} is ${panel.title}`);
    expect(panel.footer === "ESCclose", `the footer on ${where} is ${panel.footer}`);
  };
  const gone = (what) => poll_until(`the panel to go: ${what}`, async () => (await panel_now()) === null, { timeout_ms: 2000 });
  const pages_setting_on = async () => (await session_value(CONFIG_SNAPSHOT_KEY))?.value?.settings?.browser_module_pages === true;
  const pages_setting = async (on) => {
    await home(`wk_pages_${on}`);
    await run_line(`:set browser_module_pages ${on}`);
    await poll_until(`the config snapshot with the setting ${on ? "on" : "off"}`, async () => (await pages_setting_on()) === on);
  };
  const ready = async (what) => {
    await poll_until(`${what} to draw`, () => in_selected_page(`(win) => win.document.readyState === "complete" && (win.document.body?.textContent?.length ?? 0) > 20`), { timeout_ms: 10000 });
    await focus_page();
  };

  await setup("turn the module on, with the which-key table in its state", async () => {
    await steps.turn_on_module();
    // The state from before the module's hello already holds a g panel, without the V row the hello adds. Wait for that row, or the count read below is one short.
    await poll_until("the state to hold the which-key table after the hello", async () => (await session_value(STATE_KEY))?.which_key?.panels?.g?.rows.some((row) => row.keys === "V"));
    g_rows = (await session_value(STATE_KEY)).which_key.panels.g.rows.length;
    const status = await steps.module_status();
    expect(status.features.includes("desertfox-commands.js"), `the module loaded ${status.features.join(", ")}`);
  });

  await run_case("on about:preferences g shows the panel, gg runs and hides it, and Escape and a tab switch hide it", async () => {
    await home("wk_prefs");
    await open_tab("about:preferences");
    await ready("about:preferences");
    await shows_g("about:preferences");
    await shot("about-preferences");
    await press_keys("g");
    await gone("gg ran");
    await shows_g("about:preferences");
    await press_keys("-k", "Escape");
    await gone("Escape");
    await shows_g("about:preferences");
    await chrome(`(async () => { const w = ${W}; w.gBrowser.selectedTab = w.gBrowser.tabs[0]; })()`);
    await gone("a tab switch");
    await chrome(`(async () => { const w = ${W}; w.gBrowser.selectedTab = w.gBrowser.tabs.at(-1); })()`);
    await focus_page();
    await sleep(NO_EFFECT_MS);
    expect((await panel_now()) === null, "the panel came back with the tab");
    await close_selected_tab();
  });

  // The module reads the stored style's `panels.css` from the add-on package for its panel. Reticle sets the chip in capitals with square corners.
  await run_case("on about:preferences the panel draws the reticle look, in the dark and the light scheme", async () => {
    await home("wk_style_reticle");
    await run_line(":set -t ui_style reticle");
    await poll_until("the state to name reticle", async () => (await session_value(STATE_KEY))?.ui_style === "reticle");
    on_teardown(() => chrome(`(async () => Services.prefs.clearUserPref("ui.systemUsesDarkTheme"))()`));
    for (const scheme of ["dark", "light"]) {
      await chrome(`(async () => Services.prefs.setIntPref("ui.systemUsesDarkTheme", ${scheme === "dark" ? 1 : 0}))()`);
      await open_tab("about:preferences");
      await ready("about:preferences");
      await shows_g("about:preferences");
      await poll_until("the reticle look to show", async () => (await chrome(PANEL_LOOK))?.visibility === "", { timeout_ms: 3000 });
      const look = await chrome(PANEL_LOOK);
      expect(look.transform === "uppercase" && look.chip_radius === "0px", `the reticle panel drew ${JSON.stringify(look)}`);
      await shot(`reticle-${scheme}`);
      await press_keys("-k", "Escape");
      await gone("Escape");
      await close_selected_tab();
    }
  });

  // The terminal look sizes each key box to its own key inside a slot of one shared width, so the labels share one column, and it draws a > on the current row.
  await run_case("on about:preferences the terminal panel fits each key box to its key, keeps one label column and marks the current row with >", async () => {
    await home("wk_style_terminal");
    await run_line(":set -t ui_style terminal");
    await poll_until("the state to name terminal", async () => (await session_value(STATE_KEY))?.ui_style === "terminal");
    await open_tab("about:preferences");
    await ready("about:preferences");
    await shows_g("about:preferences");
    await poll_until("the terminal look to show", async () => (await chrome(PANEL_LOOK))?.visibility === "", { timeout_ms: 3000 });
    const measured = await chrome(`(() => {
  const w = ${W};
  const host = [...w.document.documentElement.children].find((child) => child.className === "desertfox-whichkey-host");
  const root = host.openOrClosedShadowRoot;
  const rows = [...root.querySelectorAll(".row:not(.divider)")];
  rows[2].classList.add("current");
  const view = root.querySelector(".row").ownerDocument.defaultView;
  const keys = rows.map((row) => row.querySelector(".key").getBoundingClientRect().width);
  const slots = rows.map((row) => row.querySelector(".key-slot").getBoundingClientRect().width);
  const first_column = rows.filter((row) => Math.abs(row.getBoundingClientRect().left - rows[0].getBoundingClientRect().left) < 2);
  return {
    keys, slots,
    label_lefts: first_column.map((row) => Math.round(row.querySelector(".label").getBoundingClientRect().left)),
    current: view.getComputedStyle(rows[2], "::before").content,
    other: view.getComputedStyle(rows[1], "::before").content,
  };
})()`);
    const widest = Math.max(...measured.keys);
    expect(widest > Math.min(...measured.keys) + 2 || measured.keys.every((width) => width < measured.slots[0]), `the key boxes are all the same width: ${JSON.stringify(measured)}`);
    expect(measured.keys.every((width) => width < measured.slots[0] - 2), `a key box fills its slot: ${JSON.stringify(measured)}`);
    expect(new Set(measured.label_lefts).size === 1, `the labels do not share one column: ${JSON.stringify(measured)}`);
    expect(measured.current === '">"' && measured.other !== '">"', `the current row's marker is ${measured.current} and another row's is ${measured.other}`);
    await press_keys("-k", "Escape");
    await gone("Escape");
    await close_selected_tab();
    await run_line(":set -t ui_style reticle");
  });

  await run_case("on the PDF viewer with browser_module_pages off g shows the panel and Escape hides it", async () => {
    await pages_setting(false);
    on_teardown(async () => {
      if (await pages_setting_on()) return;
      await pages_setting(true);
    });
    await open_tab(pdf_url);
    await ready("the PDF viewer with browser_module_pages off");
    await shows_g("the PDF viewer with browser_module_pages off");
    await shot("the-pdf-viewer-with-browser-module-pages-off");
    await press_keys("-k", "Escape");
    await gone("Escape on the PDF viewer with browser_module_pages off");
    await close_selected_tab();
    await pages_setting(true);
  });

  await run_case("with browser_module_pages on, the PDF viewer shows only the page code's panel", async () => {
    const page = "the PDF viewer";
    await home("wk_pages_on_the_PDF_viewer");
    expect(await pages_setting_on(), "browser_module_pages is off, so this case tests nothing");
    await open_tab(pdf_url);
    await ready(page);
    await poll_until(`the page code on ${page}`, () => in_selected_page(`(win) => win.document.documentElement.hasAttribute("data-desertfox-tree-read-ms")`), { timeout_ms: 8000 });
    await focus_page();
    await press_keys("g");
    await poll_until(`the page code's panel on ${page}`, () => in_selected_page(PAGE_PANEL), { timeout_ms: 3000 });
    await sleep(NO_EFFECT_MS);
    expect((await panel_now()) === null, `the module drew a second panel on ${page}`);
    await shot("the-pdf-viewer-pages-on");
    await press_keys("-k", "Escape");
    await close_selected_tab();
  });
}
