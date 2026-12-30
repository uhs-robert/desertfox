// The one take of the launch video, played by demo.mjs in take mode, in a floated 1280x800 window: seven fast clips, then the same features slower.
// Each beat of demo_beats.mjs is reported under its name in film.json, and demo_trim.mjs cuts the videos from those. What happens between two clips (new tabs, a page load, the focus) is in the film but in no beat, so the cuts drop it.
// DEMO_THEME_DIR names a folder with a Firefox theme (userChrome.css and what it loads). From the end of the looks clip on, Firefox wears it and has vertical tabs. Without it the take leaves that beat out and stays in plain Firefox.
import { cpSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { module_steps } from "./browser_module_steps.mjs";
import { beats } from "./demo_beats.mjs";
import { ARTICLE_PATH, BOARD_CARD, BOARD_TARGET, DEMO_ADDONS, DEMO_KEYMAP, DEMO_SETTINGS, NOTE_ITEMS, POPUP_SWITCH, REPLY_FIELD, REPLY_SENTENCE, start_demo_server, TAB_PATHS, write_demo_addons } from "./demo_fixtures.mjs";
import * as scenes from "./demo_scenes.mjs";
import { create_kit, float_window, hide_debug_stripes, write_demo_config } from "./demo_scenes.mjs";
import { evaluate_in_browsing_context, install_temporary_addon } from "./rdp.mjs";

// Tried in this order until the walk fits the rows of the grid.
const GRID_URLS = ["desertfox", "fennec+fox", "desert+fox", "sand+fox", "sahara+fox"].map((query) => `https://search.brave.com/images?q=${query}&source=web`);
// The slower clip marks the second to fourth result, and in the first search a block of pictures stands between those.
const FAST_RESULTS_URL = "https://duckduckgo.com/?q=red+fox&ia=web";
const RESULTS_URL = "https://duckduckgo.com/?q=why+do+foxes+have+big+ears&ia=web";
const W = `Services.wm.getMostRecentWindow("navigator:browser")`;
// The <browser> of the toolbar popup that is open.
const OPEN_POPUP = `[...${W}.document.querySelectorAll('browser[webextension-view-type="popup"]')].find((one) => one.closest("panel")?.state === "open" && one.closest("panel")?.id !== "desertfox-cmdline-panel")`;
// LAYERS.toast in src/shared/layers.ts.
const TOAST_LAYER = "2147483645";
// The section of Firefox's settings the film opens, and a control that only shows in it. A section, never a toggle.
const SETTINGS_SECTION = "#category-tabs-browsing";
const SECTION_CONTROL = "#ctrlTabRecentlyUsedOrder";
const TABS_TO_CLOSE = 3;
const STEPS_TO_NEXT_COLUMN = 4;
const RANGE_SIZE = 3;
const COLORSCHEME = "gruvbox";
const DEFAULT_COLORSCHEME = "oasis_moonlight";
// The ids Firefox gives the two toolbar buttons (makeWidgetId in ExtensionCommon.sys.mjs).
const toolbar_button_of = (addon_id) => `${addon_id.toLowerCase().replaceAll(/[^a-z0-9_-]/g, "_")}-browser-action`;

// The beat times and the film's frames can differ by a few frames, so nothing changes on screen this close to a cut.
const CUT_MARGIN_MS = 350;
// A press comes up to this much off its time, so the keys do not tick like a clock.
const PRESS_JITTER_MS = 25;
const LETTER_GAP_S = 0.12;

const ENTER = ["-k", "Return"];
const CTRL_ENTER = ["-M", "ctrl", "-k", "Return", "-m", "ctrl"];
const ESCAPE = ["-k", "Escape"];
const TAB = ["-k", "Tab"];
const SPACE = ["-k", "space"];

// A failed take leaves a shot of the screen it stopped on. The server closes on every path, because an open one keeps the process, and with it the key-test lock, alive.
export async function run_take(context) {
  const server = await start_demo_server();
  const theme = { copy_dir: undefined };
  try {
    await play_take(context, server, theme);
  } catch (error) {
    await context.take_shot(join(process.env.DEMO_DEBUG_DIR ?? tmpdir(), "take_failed.png")).catch(() => undefined);
    throw error;
  } finally {
    if (theme.copy_dir) rmSync(theme.copy_dir, { recursive: true, force: true });
    await server.close();
  }
}

async function play_take(context, server, theme) {
  const { expect, load_config_dir, in_background, in_active_tab, poll_until, press_keys, wait_cmdline, rdp, sleep } = context;
  const kit = create_kit(context);
  const steps = module_steps(context);
  const { chrome, in_selected_page } = steps;
  const web = kit.view_tools((code) => in_active_tab(`(() => { const view = window; ${code} })()`));

  // Plays one beat. `body` gets `at(seconds, keys, what, shown)`: it presses at that time in the beat and waits until `shown` holds. The beat then rests until it is as long as demo_beats.mjs has it.
  async function play(name, body = async () => undefined) {
    const row = beats.find((each) => each.name === name);
    if (!row) throw new Error(`demo_beats.mjs has no beat "${name}"`);
    kit.beat(name);
    const started_ms = Date.now();
    const at = async (at_s, keys, what, shown) => {
      const due_ms = started_ms + at_s * 1000 + (Math.random() * 2 - 1) * PRESS_JITTER_MS;
      await sleep(Math.max(0, due_ms - Date.now()));
      await kit.press(...(Array.isArray(keys) ? keys : [keys]));
      if (shown) await poll_until(what, shown, { step_ms: 15 });
    };
    await body(at);
    const late_ms = Date.now() - started_ms - (row.end_s - row.start_s) * 1000;
    if (late_ms > 0) console.log(`${name} ran ${Math.round(late_ms)} ms over`);
    await sleep(Math.max(0, -late_ms));
  }
  // Ends the running beat, so the next one starts after a cut.
  async function cut() {
    kit.end_beat();
    await sleep(CUT_MARGIN_MS);
  }
  async function press_label(at, at_s, label, what, shown) {
    expect(label, `no letter to press for ${what}`);
    for (const [index, letter] of [...label].entries()) await at(at_s + index * LETTER_GAP_S, letter, what, index === label.length - 1 ? shown : undefined);
  }
  // The strip shows the typed text as one label that grows.
  async function type_text(text, gap_ms) {
    for (const [index, character] of [...text].entries()) {
      const pressed = character === " " ? SPACE : [character];
      await kit.press(...pressed);
      Object.assign(kit.key_presses.at(-1), { label: text.slice(0, index + 1).trimEnd(), grows_label: index > 0 });
      await sleep(gap_ms);
    }
  }

  // Off camera: closes every tab, opens these and selects the last.
  async function open_tabs(urls) {
    const opened = await in_background(`(async () => {
      const old = (await browser.tabs.query({})).map((tab) => tab.id);
      let last;
      for (const url of ${JSON.stringify(urls)}) last = await browser.tabs.create({ url, active: false });
      await browser.tabs.update(last.id, { active: true });
      await browser.tabs.remove(old);
      return true;
    })()`);
    expect(opened === true, `the tabs did not open: ${urls.join(" ")}`);
  }
  const open_local = (...paths) => open_tabs(paths.map((path) => server.url_of(path)));
  const focus_content = () => chrome(`(async () => { ${W}.gBrowser.selectedBrowser.focus(); })()`);
  // The content script answers and the page holds the focus.
  async function page_up() {
    await poll_until("the content script of the page", async () => await kit.key_handler_up().catch(() => false), { timeout_ms: 45000 });
    await focus_content();
    await poll_until("the page to hold the focus", async () => await in_active_tab(`document.hasFocus()`).catch(() => false));
    // Firefox shows a survey bar at times. It moves the page down.
    await chrome(`(async () => { ${W}.gBrowser.getNotificationBox().removeAllNotifications(true); })()`);
  }
  const no_toast = () => in_active_tab(`![...document.documentElement.children].some((child) => child.style.zIndex === "${TOAST_LAYER}")`);
  // A page drops the keys of its first moments, so it is ready once a counted F4 arrives.
  async function wait_ready() {
    await page_up();
    const read_count = () => web.run(`if (!view.desertfox_take_probe) { view.desertfox_take_probe = { count: 0 }; view.addEventListener("keydown", (event) => { if (event.key === "F4") view.desertfox_take_probe.count++; }, true); } return view.desertfox_take_probe.count;`);
    const before = await read_count();
    await poll_until("the page to take keys", async () => {
      await press_keys("-k", "F4");
      await sleep(200);
      return (await read_count()) > before;
    }, { timeout_ms: 8000 });
    await poll_until("the toasts to clear", no_toast, { timeout_ms: 30000 });
    await sleep(500);
  }
  const tab_count = () => in_background(`browser.tabs.query({ currentWindow: true }).then((tabs) => tabs.length)`);

  // The module's bar takes the mode badge off the page, so the mode is read from whichever shows.
  async function read_mode_label() {
    const bar_text = await chrome(`(async () => { const bar = ${W}.document.getElementById("desertfox-statusbar"); return bar?.checkVisibility() ? (bar.openOrClosedShadowRoot ?? bar).textContent : null; })()`);
    return bar_text ?? (await kit.item_badge()) ?? "";
  }
  const mode_reads = (label) => async () => (await read_mode_label()).includes(label);

  // The switch of a setting in DesertFox's popup sends this message. A copy of that page in a frame of the background sends it with no popup and no command line on camera.
  async function set_setting(name, value) {
    const answer = await in_background(`(async () => {
      let frame = document.getElementById("take_settings");
      if (!frame) {
        frame = Object.assign(document.createElement("iframe"), { id: "take_settings", src: browser.runtime.getURL("popup.html") });
        await new Promise((loaded) => { frame.onload = loaded; document.body.append(frame); });
      }
      return await frame.contentWindow.browser.runtime.sendMessage({ type: "change_setting", name: ${JSON.stringify(name)}, action: "set", layer: "file", value: ${JSON.stringify(value)} });
    })()`);
    expect(answer?.ok, `:set ${name} was refused: ${answer?.message}`);
  }

  // Hint letters in the browser window: over Firefox's own controls, and over its own pages, where the module draws them too.
  const nearest_letter = (host_class, target_box) => `(() => {
    const at = ${target_box};
    if (!at) return null;
    const letters = [...${W}.document.querySelectorAll("${host_class}")].flatMap((host) => [...host.openOrClosedShadowRoot.querySelectorAll(".desertfox-hint")]);
    const near = letters.map((letter) => { const box = letter.getBoundingClientRect(); return { text: letter.textContent, far: Math.hypot(box.left - at.left, box.top - at.top) }; }).sort((a, b) => a.far - b.far)[0];
    return near && near.far < 30 ? near.text : null;
  })()`;
  const find_deep = `const find_deep = (root, selector) => { const hit = root.querySelector(selector); if (hit) return hit; for (const element of root.querySelectorAll("*")) { const inner = element.openOrClosedShadowRoot && find_deep(element.openOrClosedShadowRoot, selector); if (inner) return inner; } return null; };`;
  const button_letter = (button_id) => chrome(`(async () => ${nearest_letter(".desertfox-chrome-hints", `(() => { const item = ${W}.document.getElementById(${JSON.stringify(button_id)}); return (item?.querySelector("toolbarbutton") ?? item)?.getBoundingClientRect(); })()`)})()`);
  const page_letter = (selector) => chrome(`(async () => { ${find_deep} return ${nearest_letter(".desertfox-page-hints", `find_deep(${W}.gBrowser.selectedBrowser.contentDocument, ${JSON.stringify(selector)})?.getBoxQuads({ relativeTo: ${W}.document })[0].getBounds()`)}; })()`);
  const page_shows = (selector) => in_selected_page(`(win) => { ${find_deep} return find_deep(win.document, ${JSON.stringify(selector)})?.checkVisibility() ?? false; }`).catch(() => false);

  async function in_popup(code) {
    const where = await chrome(`(async () => { const context = ${OPEN_POPUP}?.browsingContext; return context?.currentWindowGlobal ? { context_id: context.id, pid: context.currentWindowGlobal.domProcess?.osPid ?? null } : null; })()`);
    return where?.pid ? evaluate_in_browsing_context(rdp, where, code) : null;
  }
  const popup_takes_keys = async () => (await in_popup(`(win) => win.document.readyState === "complete" && win.document.documentElement.hasAttribute("data-desertfox-tree-read-ms")`)) === true;
  const popup_letter = (target) => in_popup(`(win) => {
    const at = (${target})(win.document).getBoundingClientRect();
    const letters = [...win.document.documentElement.children].flatMap((child) => [...(child.openOrClosedShadowRoot?.querySelectorAll(".desertfox-hint") ?? [])]).filter((letter) => letter.style.display !== "none");
    const near = letters.map((letter) => { const box = letter.getBoundingClientRect(); return { text: letter.textContent, far: Math.hypot(box.left - at.left, box.top - at.top) }; }).sort((a, b) => a.far - b.far)[0];
    return near && near.far < 30 ? near.text : null;
  }`);
  const popup_checked = (target) => async () => (await in_popup(`(win) => (${target})(win.document).checked`)) === true;
  const close_popup = () => chrome(`(async () => { ${OPEN_POPUP}?.closest("panel").hidePopup(); })()`);
  async function show_toolbar_button(button_id) {
    const shown = await chrome(`(async () => { ${W}.CustomizableUI.addWidgetToArea(${JSON.stringify(button_id)}, "nav-bar"); return !!${W}.document.getElementById(${JSON.stringify(button_id)}); })()`);
    expect(shown, `no toolbar button ${button_id}`);
  }

  const DESERTFOX_BUTTON = toolbar_button_of(context.extension_id);
  const NIGHT_LIGHT_BUTTON = toolbar_button_of(DEMO_ADDONS[0].id);
  const VIM_SWITCH = `(document) => document.querySelector('input[name="vim_on_escape"]')`;
  const VIM_SWITCH_SEGMENT = `(document) => document.querySelector('input[name="vim_on_escape"]').closest("label")`;
  const WARM_SWITCH = `(document) => document.querySelector(${JSON.stringify(POPUP_SWITCH)})`;

  async function setup() {
    const config_dir = write_demo_config(kit, DEMO_SETTINGS);
    writeFileSync(join(config_dir, "keymap.toml"), DEMO_KEYMAP);
    if (process.env.DEMO_THEME_DIR) await copy_theme();
    await kit.set_dark_mode();
    // set_dark_mode reaches web pages only. This darkens the toolbar, about:addons and the settings.
    await chrome(`Services.prefs.setIntPref("ui.systemUsesDarkTheme", 1)`);
    // The filming machine's own policy file would put "Your browser is being managed" over the settings.
    await chrome(`(async () => {
      const sheets = Components.classes["@mozilla.org/content/style-sheet-service;1"].getService(Components.interfaces.nsIStyleSheetService);
      const css = "#policies-container-content { display: none !important; }";
      sheets.loadAndRegisterSheet(Services.io.newURI("data:text/css," + encodeURIComponent(css)), sheets.USER_SHEET);
    })()`);
    // about:addons opens on the list of extensions, with none of Mozilla's recommendations.
    for (const [kind, pref, value] of [["Char", "extensions.ui.lastCategory", "addons://list/extension"], ["Bool", "extensions.getAddons.showPane", false], ["Bool", "extensions.htmlaboutaddons.recommendations.enabled", false]]) {
      await chrome(`Services.prefs.set${kind}Pref(${JSON.stringify(pref)}, ${JSON.stringify(value)})`);
    }
    for (const addon_dir of write_demo_addons(join(scenes.stage_dir, "addons"))) await install_temporary_addon(rdp, addon_dir);
    await open_local(TAB_PATHS[0]);
    await wait_ready();
    await load_config_dir(config_dir);
    await steps.turn_on_module();
    await poll_until("the module to answer hints on Firefox's pages", async () => (await steps.session_value("desertfox_browser_module_state"))?.page_hints === true, { timeout_ms: 8000 });
    for (const button_id of [NIGHT_LIGHT_BUTTON, DESERTFOX_BUTTON]) await show_toolbar_button(button_id);
    await float_window(kit);
    await hide_debug_stripes(kit);
    // Firefox shows its own pages blank while they load, for longer the first time, so each loads once off camera.
    for (const address of ["about:preferences", "about:addons"]) await steps.open_tab(address);
  }

  // The theme goes where Firefox looks for one, in the session's own profile. The error names no path, because the folder can be private and the log is kept.
  async function copy_theme() {
    theme.copy_dir = join(await chrome(`(async () => Services.dirsvc.get("ProfD", Components.interfaces.nsIFile).path)()`), "chrome");
    try {
      if (!readdirSync(process.env.DEMO_THEME_DIR).includes("userChrome.css")) throw new Error("no userChrome.css");
      cpSync(process.env.DEMO_THEME_DIR, theme.copy_dir, { recursive: true, dereference: true });
    } catch (error) {
      throw new Error(`the theme of DEMO_THEME_DIR did not copy: ${error.code ?? "it holds no userChrome.css"}`);
    }
  }
  // Firefox reads a profile's theme only at start, so the running window gets its sheets directly.
  async function wear_theme() {
    await chrome(`(async () => {
      Services.prefs.setBoolPref("svg.context-properties.content.enabled", true);
      Services.prefs.setBoolPref("sidebar.verticalTabs.dragToPinPromo.dismissed", true);
      Services.prefs.setBoolPref("sidebar.revamp", true);
      Services.prefs.setBoolPref("sidebar.verticalTabs", true);
      const w = ${W};
      const theme_file = (name) => { const file = Services.dirsvc.get("ProfD", Components.interfaces.nsIFile); file.append("chrome"); file.append(name); return file; };
      w.windowUtils.loadSheet(Services.io.newFileURI(theme_file("userChrome.css")), w.windowUtils.USER_SHEET);
      const sheets = Components.classes["@mozilla.org/content/style-sheet-service;1"].getService(Components.interfaces.nsIStyleSheetService);
      if (theme_file("userContent.css").exists()) sheets.loadAndRegisterSheet(Services.io.newFileURI(theme_file("userContent.css")), sheets.USER_SHEET);
    })()`);
  }

  // --- Steps that a fast clip and its slower twin share ---

  const card_transform = () => web.run(`return view.document.querySelector(${JSON.stringify(BOARD_CARD)}).style.transform;`);
  const card_has_letter = async () => (await web.label_at(BOARD_CARD)) !== null;
  const card_landed = () => web.run(`return !!view.document.querySelector(${JSON.stringify(`${BOARD_TARGET} ${BOARD_CARD}`)});`);
  async function step_card(at, first_s, gap_s) {
    for (let step = 0; step < STEPS_TO_NEXT_COLUMN; step++) {
      const before = await card_transform();
      await at(first_s + step * gap_s, "l", "the card to follow the key", async () => (await card_transform()) !== before);
    }
  }

  // Item mode starts by itself on both sites. The key probe of wait_ready would end it, so the page only gets the focus.
  async function open_items(url, items_shown) {
    await open_tabs([url]);
    await page_up();
    await poll_until("the items", async () => await in_active_tab(items_shown).catch(() => false), { timeout_ms: 30000 });
    await poll_until("item mode to start by itself", mode_reads("ITEM"), { timeout_ms: 15000 });
    await sleep(2000);
  }
  // Brave's rows change from day to day, and a walk can run into the end of one. So the walk is tried off camera first, and then the box goes back to the first picture.
  async function open_grid(walk) {
    for (const url of GRID_URLS) {
      await load_grid(url);
      for (const key of walk) {
        await press_keys(key);
        await sleep(400);
      }
      const walk_fits = await no_toast();
      await press_keys("gg");
      await poll_until("the toasts to clear", no_toast, { timeout_ms: 30000 });
      await sleep(1000);
      if (walk_fits) return;
      console.log(`the walk ${walk} ran into the edge of ${url}`);
    }
    throw new Error(`the walk ${walk} fits none of the image grids`);
  }
  async function load_grid(url) {
    await open_items(url, `document.querySelectorAll("button.image-result").length > 8`);
    // Brave's notice about its usage metrics slides in over the second row of tiles. It does not always come.
    await poll_until("Brave's notice", () => in_active_tab(`(() => {
      const text = [...document.querySelectorAll("body *")].findLast((element) => element.checkVisibility() && element.textContent.includes("private usage metrics"));
      for (let box = text; box && box.getBoundingClientRect().height < 200; box = box.parentElement) {
        const close = box.querySelector("button");
        if (!close) continue;
        close.click();
        return true;
      }
      return false;
    })()`), { timeout_ms: 5000, expected_timeout: true }).catch(() => console.log("Brave showed no notice"));
    // The box shows from the first move on.
    await press_keys("l");
    await sleep(1000);
  }
  // The first result goes to the top of the view, past an ad that can stand above it, so four of them stand in it and the page keeps still under the walk.
  async function open_results(url) {
    await open_items(url, `document.querySelectorAll("article").length > 5`);
    await in_active_tab(`scrollBy(0, document.querySelector('article:not([data-testid="ad"])').getBoundingClientRect().top - 24)`);
    await sleep(600);
  }
  const range_opened = async () => (await tab_count()) === 1 + RANGE_SIZE;

  const has_page_letter = (selector) => async () => (await page_letter(selector)) !== null;

  async function open_article() {
    await open_local(...TAB_PATHS.slice(3));
    await wait_ready();
  }

  async function open_tab_pages() {
    await open_local(...TAB_PATHS);
    await poll_until("every tab to load", () => in_background(`browser.tabs.query({}).then((tabs) => tabs.every((tab) => tab.status === "complete"))`), { timeout_ms: 15000 });
    await wait_ready();
  }
  // The list is in tab order and Tab starts on its first row, so the last tab is the current one and stays open.
  const tab_list_reads = (check) => async () => {
    await wait_cmdline(check, "the tab list to change");
    return true;
  };
  const list_open = tab_list_reads((line) => line.open && line.focused && line.row_texts.length >= TAB_PATHS.length);
  const list_on_first_row = tab_list_reads((line) => line.prompt === "tab: " && line.selected === "0");
  // Space also moves to the next row.
  async function mark_tabs(at, first_s, gap_s) {
    for (let marked = 1; marked <= TABS_TO_CLOSE; marked++) await at(first_s + (marked - 1) * gap_s, SPACE, `${marked} marked tabs`, tab_list_reads((line) => line.selected_tabs === marked));
  }
  const marked_tabs_closed = async () => (await tab_count()) === TAB_PATHS.length - TABS_TO_CLOSE;
  // Not Escape: with vim_on_escape on, it would start Vim mode in the line.
  async function close_list() {
    await cut();
    await press_keys("q");
    await wait_cmdline((line) => !line.open, "the command line to close");
  }

  const text_of_box = () => web.run(`return view.document.querySelector(${JSON.stringify(REPLY_FIELD)}).value;`);
  const first_line_reads = (text) => async () => (await text_of_box()).split("\n")[0] === text;
  async function open_text_box(path) {
    await open_local(path);
    await wait_ready();
    await web.run(`const box = view.document.querySelector(${JSON.stringify(REPLY_FIELD)}); box.focus(); box.setSelectionRange(0, 0); return true;`);
    await poll_until("typing in the text box", mode_reads("VIM [I]"));
    await sleep(300);
  }

  // --- The fast part ---

  // The keys follow each other faster than the which-key delay (300 ms), so no panel opens.
  async function drag_fast() {
    await play("drag_fast", async (at) => {
      await at(0.15, ";");
      await at(0.28, "G");
      await at(0.41, "g", "a letter on the card", card_has_letter);
      await press_label(at, 0.95, await web.label_at(BOARD_CARD), "the grabbed card", async () => (await web.mode()) === "grab");
      await step_card(at, 1.2, 0.2);
      await at(2.0, ENTER, "the card to land in the next column", card_landed);
    });
  }

  async function grid_fast() {
    const walk = "lljl";
    await open_grid(walk);
    await play("grid_fast", async (at) => {
      for (const [index, key] of [...walk].entries()) await at(0.25 + index * 0.32, key);
    });
  }

  async function results_fast() {
    await open_results(FAST_RESULTS_URL);
    await play("results_fast", async (at) => {
      await at(0.2, "v");
      await at(0.5, "j");
      await at(0.78, "j", "three marked results", mode_reads("VISUAL"));
      await at(1.25, CTRL_ENTER, "the three tabs", range_opened);
    });
  }

  async function settings_fast() {
    await open_local(ARTICLE_PATH);
    await steps.open_tab("about:preferences");
    await steps.focus_page();
    await sleep(1200);
    await play("settings_fast", async (at) => {
      await at(0.15, "f", "letters on the settings", has_page_letter(SETTINGS_SECTION));
      await press_label(at, 0.85, await page_letter(SETTINGS_SECTION), "the section to open", () => page_shows(SECTION_CONTROL));
    });
  }

  async function panel_fast() {
    await open_article();
    await play("panel_fast", async (at) => {
      await at(0.12, ";");
      await at(0.25, "C", "letters on the toolbar", async () => (await button_letter(DESERTFOX_BUTTON)) !== null);
      await press_label(at, 0.75, await button_letter(DESERTFOX_BUTTON), "DesertFox's panel to open", popup_takes_keys);
      await at(1.25, "f", "letters in the panel", async () => (await popup_letter(VIM_SWITCH_SEGMENT)) !== null);
      await press_label(at, 1.8, await popup_letter(VIM_SWITCH_SEGMENT), "the switch to turn on", popup_checked(VIM_SWITCH));
    });
    await cut();
    await close_popup();
  }

  async function tabs_fast() {
    await open_tab_pages();
    await play("tabs_fast", async (at) => {
      await at(0.1, "T", "the tab list to open", list_open);
      await at(0.5, TAB, "the first row", list_on_first_row);
      await mark_tabs(at, 0.72, 0.2);
      await at(1.4, "x", "the marked tabs to close", marked_tabs_closed);
    });
    await close_list();
  }

  async function word_fast() {
    await open_text_box("/reply");
    await press_keys(...ESCAPE);
    await poll_until("Vim normal mode", mode_reads("VIM [N]"));
    for (const key of "0fo") await press_keys(key);
    await sleep(500);
    await play("word_fast", async (at) => {
      await at(0.3, "c");
      await at(0.43, "i");
      await at(0.56, "w", "the word to go", mode_reads("VIM [I]"));
      await sleep(150);
      await type_text("quick", 80);
      await at(1.35, ESCAPE, "the changed word", first_line_reads(REPLY_SENTENCE.replace("slow", "quick")));
    });
  }

  // --- The slower part ---

  // Each look lands off camera and its beat starts once it shows, so the cut changes the look at one frame. A setting change closes the key popup, so it opens again before the beat.
  async function looks() {
    const open_key_popup = async () => {
      await press_keys(";");
      await poll_until("the panel of ; to open", () => web.run(kit.panel_open));
      await sleep(CUT_MARGIN_MS);
    };
    const show_look = async (name, change) => {
      await change();
      await sleep(900);
      await play(name);
      await cut();
    };
    await open_article();
    await show_look("looks_plain", async () => undefined);
    await show_look("looks_status_line", () => set_setting("browser_bar", true));
    await show_look("looks_lualine", () => set_setting("browser_bar_look", "strip"));
    await show_look("looks_popup", open_key_popup);
    await show_look("looks_colorscheme", async () => {
      await set_setting("theme", COLORSCHEME);
      await sleep(400);
      await open_key_popup();
    });
    await press_keys(...ESCAPE);
    await set_setting("theme", DEFAULT_COLORSCHEME);
    if (theme.copy_dir) await show_look("looks_firefox_theme", async () => {
      await wear_theme();
      await sleep(1500);
    });
  }

  // `;`, `G` and `g` one at a time, so the panels show the way to `;Gg`. Then a card follows each key into the next column.
  async function board() {
    await open_local("/board");
    await wait_ready();
    await play("board_popup", (at) => at(0.3, ";", "the panel of ; to open", () => web.run(kit.panel_open)));
    await play("board_popup_hold");
    await play("board_group", (at) => at(0.1, "G"));
    await play("board_group_hold");
    await play("board_letters", (at) => at(0.1, "g", "a letter on the card", card_has_letter));
    await play("board_pick", async (at) => press_label(at, 0.1, await web.label_at(BOARD_CARD), "the grabbed card", async () => (await web.mode()) === "grab"));
    await play("board_walk", (at) => step_card(at, 0.1, 0.45));
    await play("board_drop", (at) => at(0.1, ENTER, "the card to land in the next column", card_landed));
    await play("board_result_hold");
  }

  async function items() {
    const walk = "lljh";
    await open_grid(walk);
    await play("items_grid", async (at) => {
      for (const [index, key] of [...walk].entries()) await at(0.5 + index * 0.6, key);
    });
    await cut();
    await open_results(RESULTS_URL);
    await play("items_list", async (at) => {
      await at(0.4, "j");
      await at(0.95, "j");
    });
    await play("items_mark", async (at) => {
      await at(0.1, "v");
      await at(0.6, "j");
      await at(1.05, "j", "three marked results", mode_reads("VISUAL"));
    });
    await play("items_open", (at) => at(0.1, CTRL_ENTER, "the three tabs", range_opened));
  }

  // Firefox draws these pages itself, so the module puts the letters in the browser window and chrome code reads them there.
  async function pages() {
    // Firefox shows these pages blank for up to a second. So the cut falls on the last key, and the next beat starts on the finished page with the whole sequence in the strip.
    const open_page = async (name, keys, address, selector) => {
      await play(name, async (at) => {
        for (const [index, key] of [...keys.slice(0, -1)].entries()) await at(0.15 + index * LETTER_GAP_S, key);
      });
      kit.end_beat();
      await sleep(100);
      await press_keys(keys.at(-1));
      await poll_until(`${address} to open`, async () => (await steps.selected_spec()).startsWith(address) && (await page_shows(selector)), { timeout_ms: 12000 });
      // The settings put the focus into their search box once they are up, where a hint key would be text.
      await sleep(1000);
      await steps.focus_page();
      await sleep(CUT_MARGIN_MS);
    };
    const show_letters = (name, opened_with, what, selector) => play(name, async (at) => {
      kit.show_label(opened_with);
      await at(0.5, "f", what, has_page_letter(selector));
    });
    const addon_link = `addon-card[addon-id="${DEMO_ADDONS[0].id}"] .addon-name-link`;
    await open_local(ARTICLE_PATH);
    await wait_ready();
    await open_page("pages_addons", ",fa", "about:addons", addon_link);
    await show_letters("pages_addons_letters", ", f a", "letters on the add-ons", addon_link);
    await play("pages_addon_pick", async (at) => press_label(at, 0.05, await page_letter(addon_link), "the add-on's page", () => page_shows("addon-card[expanded]")));
    await open_page("pages_settings", ",fs", "about:preferences", SETTINGS_SECTION);
    await show_letters("pages_settings_letters", ", f s", "letters on the settings", SETTINGS_SECTION);
    await play("pages_section_pick", async (at) => press_label(at, 0.05, await page_letter(SETTINGS_SECTION), "the section to open", () => page_shows(SECTION_CONTROL)));
  }

  async function addon() {
    await open_article();
    await play("addon_toolbar", async (at) => {
      await at(0.3, ";");
      await at(0.5, "C", "letters on the toolbar", async () => (await button_letter(NIGHT_LIGHT_BUTTON)) !== null);
    });
    await play("addon_open", async (at) => press_label(at, 0.05, await button_letter(NIGHT_LIGHT_BUTTON), "the add-on's panel to open", popup_takes_keys));
    await play("addon_letters", (at) => at(0.1, "f", "letters in the panel", async () => (await popup_letter(WARM_SWITCH)) !== null));
    await play("addon_switch", async (at) => press_label(at, 0.05, await popup_letter(WARM_SWITCH), "the switch to turn on", popup_checked(WARM_SWITCH)));
    await cut();
    await close_popup();
  }

  async function batch() {
    await open_tab_pages();
    await play("batch_list", async (at) => {
      await at(0.3, "T", "the tab list to open", list_open);
      await at(1.0, TAB, "the first row", list_on_first_row);
    });
    await play("batch_mark", (at) => mark_tabs(at, 0.15, 0.6));
    await play("batch_close", (at) => at(0.15, "x", "the marked tabs to close", marked_tabs_closed));
    await close_list();
  }

  async function vim() {
    const changed_sentence = REPLY_SENTENCE.replace("slow", "quick");
    const all_items_done = async () => (await text_of_box()) === [changed_sentence, ...NOTE_ITEMS.map((item) => `- [ ] ${item}`)].join("\n");
    await open_text_box("/notes");
    await play("vim_to_word", async (at) => {
      await at(0.4, ESCAPE, "Vim normal mode", mode_reads("VIM [N]"));
      await at(0.95, "0");
      await at(1.3, "f");
      await at(1.5, "o");
    });
    await play("vim_change_word", async (at) => {
      await at(0.1, "c");
      await at(0.32, "i");
      await at(0.54, "w", "the word to go", mode_reads("VIM [I]"));
      await sleep(350);
      await type_text("quick", 130);
      await at(1.9, ESCAPE, "the changed word", first_line_reads(changed_sentence));
    });
    await play("vim_delete_word", async (at) => {
      await at(0.05, "w");
      await at(0.35, "d");
      await at(0.52, "w", "the next word to go", first_line_reads(changed_sentence.replace("red ", "")));
    });
    await play("vim_undo", (at) => at(0.35, "u", "the word to come back", first_line_reads(changed_sentence)));
    await play("vim_record", async (at) => {
      await at(0.1, "j");
      await at(0.45, "q");
      await at(0.62, "a", "the recording", mode_reads("ecording"));
    });
    await play("vim_macro", async (at) => {
      await at(0.05, "I");
      await sleep(200);
      await type_text("- [ ] ", 130);
      await at(1.35, ESCAPE, "Vim normal mode", mode_reads("VIM [N]"));
      await at(1.75, "j");
      await at(2.15, "q");
    });
    await play("vim_replay", async (at) => {
      await at(0.05, "3");
      await at(0.25, "@");
      await at(0.45, "a", "the macro to reach the last line", all_items_done);
    });
  }

  await setup();
  await open_local("/board");
  await wait_ready();
  const film_path = join(scenes.stage_dir, "take.mkv");
  kit.every_frame = true;
  const film = kit.start_film(film_path);
  await sleep(1500);
  const clips = { drag_fast, grid_fast, results_fast, settings_fast, panel_fast, tabs_fast, word_fast, looks, board, items, pages, addon, batch, vim };
  for (const [name, clip] of Object.entries(clips)) {
    console.log(`clip: ${name}`);
    await clip();
    await cut();
  }
  const film_seconds = await kit.stop_film(film, film_path);
  writeFileSync(join(scenes.stage_dir, "film.json"), JSON.stringify({ film_seconds, key_presses: kit.key_presses, beats: kit.beats }));
}
