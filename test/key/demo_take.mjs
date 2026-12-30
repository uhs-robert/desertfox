// The one take of the launch video, played by demo.mjs in take mode: five shots in a floated 1280x800 window, every key typed by a script at a human pace.
// Each beat of demo_beats.mjs is reported under its name in film.json, and demo_trim.mjs cuts the videos from those. What happens between two shots (new tabs, a page load, the focus) is in the film but in no beat, so the cuts drop it.
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { module_steps } from "./browser_module_steps.mjs";
import { beats } from "./demo_beats.mjs";
import { BOARD_CARD, BOARD_TARGET, DEMO_ADDONS, DEMO_KEYMAP, DEMO_SETTINGS, REPLY_FIELD, start_demo_server, TAB_PATHS, write_demo_addons } from "./demo_fixtures.mjs";
import * as scenes from "./demo_scenes.mjs";
import { create_kit, float_window, hide_debug_stripes, write_demo_config } from "./demo_scenes.mjs";
import { install_temporary_addon } from "./rdp.mjs";

const GRID_URL = "https://search.brave.com/images?q=desertfox&source=web";
const W = `Services.wm.getMostRecentWindow("navigator:browser")`;
// LAYERS.toast in src/shared/layers.ts.
const TOAST_LAYER = "2147483645";
// LABELS_SEEN_MS of browser_module/desertfox-chrome-hints.js, with a margin: a key typed sooner counts toward no label.
const PAGE_LABELS_SEEN_MS = 400;
// The section of Firefox's settings the film opens, and a control that only shows in it. A section, never a toggle.
const SETTINGS_SECTION = "#category-tabs-browsing";
const SECTION_CONTROL = "#ctrlTabRecentlyUsedOrder";
const TABS_TO_CLOSE = 3;
// For a session where the browser module does not work: the take leaves the module off and Firefox's own pages out, and the cuts close the gap.
const SKIPS_FIREFOX_PAGES = process.env.DEMO_SKIP_PAGES === "1";

// A failed take leaves a shot of the screen it stopped on. The server closes on every path, because an open one keeps the process, and with it the key-test lock, alive.
export async function run_take(context) {
  const server = await start_demo_server();
  try {
    await play_take(context, server);
  } catch (error) {
    await context.take_shot(join(process.env.DEMO_DEBUG_DIR ?? tmpdir(), "take_failed.png")).catch(() => undefined);
    throw error;
  } finally {
    await server.close();
  }
}

async function play_take(context, server) {
  const { expect, load_config_dir, in_background, in_active_tab, poll_until, press_keys, wait_cmdline, rdp, sleep: plain_sleep } = context;
  const kit = create_kit(context, { human: true });
  const { press, type, sleep } = kit;
  const steps = module_steps(context);
  const { chrome, in_selected_page } = steps;
  const web = kit.view_tools((code) => in_active_tab(`(() => { const view = window; ${code} })()`));
  const wait_label = (label) => poll_until(`the mode badge ${label}`, async () => (await kit.item_badge()) === label);

  // Plays one beat and holds the screen until the beat is as long as the storyboard has it. A body that needs longer makes the beat longer.
  async function play(name, body = async () => undefined) {
    const row = beats.find((each) => each.name === name);
    if (!row) throw new Error(`demo_beats.mjs has no beat "${name}"`);
    kit.beat(name);
    const ends_at_ms = Date.now() + (row.end_s - row.start_s) * 1000;
    await body(ends_at_ms);
    await plain_sleep(Math.max(0, ends_at_ms - Date.now()));
  }
  // Presses single keys spread over the time the beat has left, and checks what each did.
  async function walk(keys, ends_at_ms, check = async () => undefined) {
    for (const [index, key] of keys.entries()) {
      const gap_ms = (ends_at_ms - Date.now()) / (keys.length - index);
      await press(...key);
      await check(index);
      // The think before the next key takes part of the gap.
      await sleep(Math.max(150, gap_ms * 0.75));
    }
  }
  const letters = (text) => [...text].map((letter) => [letter]);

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
  const focus_content = () => chrome(`(async () => { ${W}.gBrowser.selectedBrowser.focus(); })()`);
  // The content script answers and the page holds the focus.
  async function page_up() {
    await poll_until("the content script of the page", async () => await kit.key_handler_up().catch(() => false), { timeout_ms: 45000 });
    await focus_content();
    await poll_until("the page to hold the focus", async () => await in_active_tab(`document.hasFocus()`).catch(() => false));
    // Firefox shows a survey bar at times. It moves the page down.
    await chrome(`(async () => { ${W}.gBrowser.getNotificationBox().removeAllNotifications(true); })()`);
  }
  // A page drops the keys of its first moments, so it is ready once a counted F4 arrives.
  async function wait_ready() {
    await page_up();
    const read_count = () => web.run(`if (!view.desertfox_take_probe) { view.desertfox_take_probe = { count: 0 }; view.addEventListener("keydown", (event) => { if (event.key === "F4") view.desertfox_take_probe.count++; }, true); } return view.desertfox_take_probe.count;`);
    const before = await read_count();
    await poll_until("the page to take keys", async () => {
      await press_keys("-k", "F4");
      await plain_sleep(200);
      return (await read_count()) > before;
    }, { timeout_ms: 8000 });
    await poll_until("the toasts to clear", () => in_active_tab(`![...document.documentElement.children].some((child) => child.style.zIndex === "${TOAST_LAYER}")`), { timeout_ms: 30000 });
    await plain_sleep(500);
  }

  await setup();
  await open_tabs([server.url_of("/board")]);
  await wait_ready();
  const film_path = join(scenes.stage_dir, "take.mkv");
  kit.every_frame = true;
  const film = kit.start_film(film_path);
  await plain_sleep(1500);

  for (const [name, shot] of Object.entries({ opener: shot_opener, grid: shot_grid, pages: shot_pages, tabs: shot_tabs, vim: shot_vim })) {
    if (name === "pages" && SKIPS_FIREFOX_PAGES) continue;
    console.log(`shot: ${name}`);
    await shot();
    kit.end_beat();
  }

  const film_seconds = await kit.stop_film(film, film_path);
  writeFileSync(join(scenes.stage_dir, "film.json"), JSON.stringify({ film_seconds, key_presses: kit.key_presses, beats: kit.beats }));

  async function setup() {
    const config_dir = write_demo_config(kit, DEMO_SETTINGS);
    writeFileSync(join(config_dir, "keymap.toml"), DEMO_KEYMAP);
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
    await open_tabs([server.url_of(TAB_PATHS[0])]);
    await wait_ready();
    await load_config_dir(config_dir);
    if (!SKIPS_FIREFOX_PAGES) {
      await steps.turn_on_module();
      await poll_until("the module to answer hints on Firefox's pages", async () => (await steps.session_value("desertfox_browser_module_state"))?.page_hints === true, { timeout_ms: 8000 });
    }
    await float_window(kit);
    await hide_debug_stripes(kit);
  }

  // `;`, `G` and `g` one at a time, so the panels show the way to `;Gg`. Then a card follows each key into the next column.
  async function shot_opener() {
    const card_transform = () => web.run(`return view.document.querySelector(${JSON.stringify(BOARD_CARD)}).style.transform;`);
    let last_transform = "";
    const card_moved = () => poll_until("the card to follow the key", async () => {
      const transform = await card_transform();
      if (transform === last_transform) return false;
      last_transform = transform;
      return true;
    });
    await play("opener_still_hold");
    await play("opener_board");
    await play("opener_popup", async () => {
      await press(";");
      await poll_until("the panel of ; to open", () => web.run(kit.panel_open));
    });
    await play("opener_group", () => press("G"));
    await play("opener_letters", async () => {
      await press("g");
      await web.wait_mode("hint");
      await poll_until("a letter on the card", async () => (await web.label_at(BOARD_CARD)) !== null);
    });
    await play("opener_pick", async () => {
      await web.pick(BOARD_CARD);
      await web.wait_mode("grab");
    });
    await play("opener_walk", (ends_at_ms) => walk(letters("lllj"), ends_at_ms, card_moved));
    await play("opener_walk_more", (ends_at_ms) => walk(letters("l"), ends_at_ms, card_moved));
    await play("opener_drop", async () => {
      await press("-k", "Return");
      await poll_until("the card to land in the next column", () => web.run(`return !!view.document.querySelector(${JSON.stringify(`${BOARD_TARGET} ${BOARD_CARD}`)});`));
    });
    await play("opener_result_hold");
  }

  // Item mode starts by itself on this site. The key probe of wait_ready would end it, so the page only gets the focus.
  async function shot_grid() {
    await open_tabs([GRID_URL]);
    await page_up();
    await poll_until("the image results", async () => await in_active_tab(`document.querySelectorAll("button.image-result").length > 8`).catch(() => false), { timeout_ms: 30000 });
    await poll_until("item mode to start by itself", async () => (await kit.item_badge()) === "ITEM", { timeout_ms: 15000 });
    await plain_sleep(2000);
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
    // The box shows from the first move on, and the shot opens with it on the first tile.
    await press_keys("l");
    await plain_sleep(1000);
    await play("grid_start_hold");
    await play("grid_walk", (ends_at_ms) => walk(letters("lljh"), ends_at_ms));
    await play("grid_walk_more", (ends_at_ms) => walk(letters("kl"), ends_at_ms));
    await play("grid_rest_hold");
    expect((await kit.item_badge()) === "ITEM", "item mode ended during the grid walk");
  }

  // Firefox draws these pages itself, so the module puts the labels in the browser window and chrome code reads them there.
  async function shot_pages() {
    const find_deep = `const find_deep = (root, selector) => { const hit = root.querySelector(selector); if (hit) return hit; for (const element of root.querySelectorAll("*")) { const inner = element.openOrClosedShadowRoot && find_deep(element.openOrClosedShadowRoot, selector); if (inner) return inner; } return null; };`;
    const page_labels = `[...${W}.document.querySelectorAll(".desertfox-page-hints")].flatMap((host) => [...host.openOrClosedShadowRoot.querySelectorAll(".desertfox-hint")])`;
    const page_label_at = (selector) => chrome(`(async () => {
      ${find_deep}
      const w = ${W};
      const target = find_deep(w.gBrowser.selectedBrowser.contentDocument, ${JSON.stringify(selector)});
      if (!target) return null;
      const at = target.getBoxQuads({ relativeTo: w.document })[0].getBounds();
      const near = ${page_labels}.map((label) => { const box = label.getBoundingClientRect(); return { text: label.textContent, far: Math.hypot(box.left - at.left, box.top - at.top) }; }).sort((a, b) => a.far - b.far)[0];
      return near && near.far < 30 ? near.text : null;
    })()`);
    const shows = (selector) => in_selected_page(`(win) => { ${find_deep} return find_deep(win.document, ${JSON.stringify(selector)})?.checkVisibility() ?? false; }`).catch(() => false);
    const open_page = async (keys, address, selector) => {
      await press(keys);
      await poll_until(`${address} to open`, async () => (await steps.selected_spec()).startsWith(address), { timeout_ms: 12000 });
      await poll_until(`${selector} on ${address}`, () => shows(selector), { timeout_ms: 10000 });
      await steps.focus_page();
    };
    const show_labels = async () => {
      await press("f");
      await poll_until("the letters on the page", async () => (await chrome(`(async () => ${page_labels}.length)()`)) > 0, { timeout_ms: 5000 });
      await plain_sleep(PAGE_LABELS_SEEN_MS);
    };
    const pick = async (selector, shown_after) => {
      const label = await page_label_at(selector);
      expect(label !== null, `no letter on ${selector}`);
      await press(label);
      await poll_until(`the pick of ${selector} to show ${shown_after}`, () => shows(shown_after), { timeout_ms: 8000 });
    };
    const addon_link = `addon-card[addon-id="${DEMO_ADDONS[0].id}"] .addon-name-link`;

    // Firefox shows its own pages blank while they load, for longer the first time, so each loads once off camera.
    for (const address of ["about:preferences", "about:addons"]) await steps.open_tab(address);
    await open_tabs([server.url_of(TAB_PATHS.at(-1))]);
    await wait_ready();
    await play("pages_addons", () => open_page(",fa", "about:addons", addon_link));
    await play("pages_addons_letters", show_labels);
    await play("pages_addon_pick", () => pick(addon_link, "addon-card[expanded]"));
    await play("pages_settings", () => open_page(",fs", "about:preferences", SETTINGS_SECTION));
    await play("pages_settings_letters", show_labels);
    await play("pages_section_pick", () => pick(SETTINGS_SECTION, SECTION_CONTROL));
    await play("pages_section_hold");
  }

  // The list is in tab order and Tab starts on its first row, so the last tab is the current one and stays open.
  async function shot_tabs() {
    const tab_count = () => in_background(`browser.tabs.query({ currentWindow: true }).then((tabs) => tabs.length)`);
    await open_tabs(TAB_PATHS.map((path) => server.url_of(path)));
    await poll_until("every tab to load", () => in_background(`browser.tabs.query({}).then((tabs) => tabs.every((tab) => tab.status === "complete"))`), { timeout_ms: 15000 });
    await wait_ready();
    await play("tabs_list", async () => {
      await press("T");
      await wait_cmdline((line) => line.open && line.focused && line.row_texts.length >= TAB_PATHS.length, "the tab list to open");
    });
    await play("tabs_rows", async () => {
      await press("-k", "Tab");
      await wait_cmdline((line) => line.prompt === "tab: " && line.selected === "0", "list mode on the first tab");
    });
    // Space also moves to the next row.
    await play("tabs_mark", (ends_at_ms) => walk(Array(TABS_TO_CLOSE).fill(["-k", "space"]), ends_at_ms, (index) => wait_cmdline((line) => line.selected_tabs === index + 1, `${index + 1} marked tabs`)));
    await play("tabs_close", async () => {
      await press("x");
      await poll_until("the marked tabs to close", async () => (await tab_count()) === TAB_PATHS.length - TABS_TO_CLOSE);
      await sleep(700);
      // Not Escape: with vim_on_escape on, it would start Vim mode in the line.
      await press("q");
      await wait_cmdline((line) => !line.open, "the command line to close");
    });
    await play("tabs_strip_hold");
  }

  async function shot_vim() {
    const wait_text = (text) => poll_until(`the reply to read "${text}"`, () => web.run(`return view.document.querySelector(${JSON.stringify(REPLY_FIELD)}).value === ${JSON.stringify(text)};`));
    await open_tabs([server.url_of("/reply")]);
    await wait_ready();
    await play("vim_type", async () => {
      await press("gi");
      await poll_until("the focus on the reply box", () => web.run(`return view.document.activeElement?.matches(${JSON.stringify(REPLY_FIELD)}) ?? false;`));
      await wait_label("VIM [I]");
      await type("The slow red fox jumps", 80);
      await wait_text("The slow red fox jumps");
    });
    await play("vim_escape", async () => {
      await press("-k", "Escape");
      await wait_label("VIM [N]");
    });
    await play("vim_change_word", async () => {
      await press("0");
      await sleep(300);
      await press("w");
      await sleep(400);
      await press("ciw");
      await wait_label("VIM [I]");
      await type("quick", 110);
      await sleep(200);
      await press("-k", "Escape");
      await wait_label("VIM [N]");
      await wait_text("The quick red fox jumps");
    });
    await play("vim_delete_word", async () => {
      await press("w");
      await sleep(500);
      await press("dw");
      await wait_text("The quick fox jumps");
    });
    await play("vim_repeat", async () => {
      await press(".");
      await wait_text("The quick jumps");
    });
    await play("vim_undo", async () => {
      await press("u");
      await wait_text("The quick fox jumps");
    });
  }
}
