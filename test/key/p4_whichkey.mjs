// Key test cases of piece P4 (which-key). run.mjs finds this file by its name and calls run_cases with its helpers.
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { evaluate_in_background } from "./rdp.mjs";
import { module_steps } from "./browser_module_steps.mjs";

export const areas = ["whichkey", "help", "module"];

export async function run_cases(context) {
  const { config_copy, load_config_dir, setup, rdp, extension_id, take_shot, run_case, send_keys, press_keys, poll_until, open_page, wait_event, events, expect, sleep, settle_focus, close_tabs_with, in_active_tab, which_key_delay_ms, scroll_delta_by_press, scroll_of, run_line, wait_cmdline, hint_label_count  } = context;
  const whichkey_events = (mark, page_id) => events.slice(mark).filter((event) => event.type === "whichkey" && event.page_id === page_id);

  // The status and the compiled keymap are written in one call, but an open page installs the new keymap later: it asks after a tree_updated message, and nothing in the page shows when that reply came. A fresh page asks for the keymap as it starts, and its tree_read event is the proof that it holds the stored one, so each change ends in a new tab on the "wk" page id.
  const config_status = () => evaluate_in_background(rdp, extension_id, `browser.storage.local.get("desertfox_config_status").then((got) => got.desertfox_config_status ?? {})`);
  const effective_settings = async () => (await config_status()).settings ?? {};
  // `landed` reads the whole status, so a temp edit that sets the saved value can still be told from no edit by its name in `temp`.
  const change_temp = async (line, landed) => {
    await run_line(line);
    await poll_until(`"${line}" to land`, async () => landed(await config_status()), { timeout_ms: 8000 });
    await wait_cmdline((state) => !state.open, "the command line to close");
    await open_page("page", "wk", { new_tab: true });
  };
  // A panel delay no loaded machine overruns between the keys of one typed sequence. The cases that prove no panel wait it out after the sequence finished.
  const LONG_DELAY_MS = 1000;

  await open_page("page", "wk", { new_tab: true });

  await run_case("g then a pause shows the which-key panel with the keys that follow", async () => {
    const mark = events.length;
    await press_keys("g");
    const shown = await wait_event(mark, (event) => event.type === "whichkey" && event.page_id === "wk" && event.value !== "", "the which-key panel");
    expect(/^\d+:\d+$/.test(shown.value) && Number(shown.value.split(":")[1]) >= 5, `panel reported "${shown.value}"`);
  });

  await run_case("the next key closes the panel", async () => {
    const mark = events.length;
    await press_keys("-k", "Escape");
    await wait_event(mark, (event) => event.type === "whichkey" && event.page_id === "wk" && event.value === "", "the panel to close");
  });

  await run_case("w then a pause lists the reorder, previous-workspace, new and move keys", async () => {
    await press_keys("w");
    const text = () => in_active_tab(`((root) => [...(root?.children ?? [])].filter((node) => node.localName !== "style").map((node) => node.textContent).join(""))([...document.documentElement.children].find((child) => child.hasAttribute("data-desertfox-whichkey"))?.openOrClosedShadowRoot)`);
    await poll_until("the w panel rows", async () => { const shown = await text(); return ["Move workspace earlier", "Move workspace later", "Give the workspace a number", "Switch to the previous workspace", "New workspace", "Move the tabs to a workspace"].every((label) => shown.includes(label)); }, { timeout_ms: 5000 });
    await press_keys("-k", "Escape");
  });

  // The test build lets the test read the closed root of the panel's host. The root holds the structure sheet, the ui style, the theme and the user sheet, in that order.
  // The sheets come back as summaries: the debugger refuses a result over 10 KB, and the Reticle sheet alone is 8 KB.
  const panel_sheets = () => in_active_tab(`[...([...document.documentElement.children].find((child) => child.hasAttribute("data-desertfox-whichkey"))?.openOrClosedShadowRoot?.querySelectorAll("style") ?? [])].map((sheet) => ({ length: sheet.textContent.length, head: sheet.textContent.slice(0, 80), short: sheet.textContent.length < 200 ? sheet.textContent : null, colors: /(^|[^-])color:/.test(sheet.textContent), primary: sheet.textContent.includes("--desertfox-primary"), where: sheet.textContent.includes(":where(.desertfox-whichkey)") }))`);

  await run_case("the panel draws the stored ui style after its structure sheet, and a changed style restyles the open panel with no reload", async () => {
    await press_keys("g");
    await poll_until("the panel to carry the ui style", async () => (await panel_sheets())[1]?.where === true);
    const [structure, look, theme] = await panel_sheets();
    expect(structure.length > 0, `the first sheet is not the structure sheet: ${structure.head}`);
    expect(!structure.colors, "the structure sheet carries colors");
    expect(theme.primary, "the theme sheet does not follow the ui style");
    const stored = await evaluate_in_background(rdp, extension_id, `browser.storage.local.get("desertfox_theme").then((got) => ({ length: got.desertfox_theme.ui_style.panels.length }))`);
    expect(stored.length === look.length, "the sheet is not the text of the stored record");
    // A republish writes the same record with another style. The open panel must follow it with no reload.
    await evaluate_in_background(rdp, extension_id, `browser.storage.local.get("desertfox_theme").then((got) => browser.storage.local.set({ desertfox_theme: { ...got.desertfox_theme, ui_style: { name: "probe", panels: ":where(.desertfox-whichkey) { --probe: 1; }" } } }))`);
    await poll_until("the open panel to take the new style", async () => (await panel_sheets())[1]?.short === ":where(.desertfox-whichkey) { --probe: 1; }");
    await press_keys("-k", "Escape");
    await run_line(":set ui_style reticle");
    await poll_until("the stored style to be reticle again", async () => (await evaluate_in_background(rdp, extension_id, `browser.storage.local.get("desertfox_theme").then((got) => got.desertfox_theme.ui_style?.name)`)) === "reticle");
    await wait_cmdline((state) => !state.open, "the command line to close");
  });

  await run_case("g? opens the help page", async () => {
    const help_tab_count = `(async () => (await browser.tabs.query({})).filter((tab) => tab.url.includes("/home.html")).length)()`;
    const before = await evaluate_in_background(rdp, extension_id, help_tab_count);
    await press_keys("g?");
    await poll_until("the help tab to open", async () => (await evaluate_in_background(rdp, extension_id, help_tab_count)) === before + 1, { timeout_ms: 8000 });
    await evaluate_in_background(rdp, extension_id, `(async () => { for (const tab of await browser.tabs.query({})) if (tab.url.includes("/home.html")) await browser.tabs.remove(tab.id); })()`);
    await poll_until("the help tab to close", async () => (await evaluate_in_background(rdp, extension_id, help_tab_count)) === before);
    await settle_focus();
  });

  // The page tokens of DesertFox's own pages (--desertfox-font, --desertfox-radius on :root) must not reach the panel: the title chip and the first row sit where they do on a web page.
  const metrics_code = (document_code) => `(() => {
    const host = [...${document_code}.documentElement.children].find((child) => child.hasAttribute("data-desertfox-whichkey"));
    const root = host?.openOrClosedShadowRoot;
    if (!root) return null;
    const chip = root.querySelector(".chip");
    const first_row = root.querySelector(".row");
    const label = root.querySelector(".label");
    const frame = root.querySelector(".frame");
    const round = (value) => Math.round(value * 100) / 100;
    return {
      chip_height: round(chip.getBoundingClientRect().height),
      chip_to_first_row: round(first_row.getBoundingClientRect().top - chip.getBoundingClientRect().bottom),
      row_height: round(first_row.getBoundingClientRect().height),
      chip_font: getComputedStyle(chip).font,
      label_font: getComputedStyle(label).font,
      frame_radius: getComputedStyle(frame).borderTopLeftRadius,
    };
  })()`;
  const home_view = `(browser.extension.getViews({ type: "tab" }).find((candidate) => candidate.location.pathname === "/home.html"))`;
  const temp_ui_style_is = (style) => (status) => status.settings?.ui_style === style && status.temp?.includes("ui_style") === true;
  for (const style of ["reticle", "neovim", "terminal", "modern"]) {
    await run_case(`${style}: the which-key panel on a DesertFox page has the metrics it has on a web page`, async () => {
      await change_temp(`:set -t ui_style ${style}`, temp_ui_style_is(style));
      await press_keys("g");
      await poll_until("the web page panel", async () => (await in_active_tab(metrics_code("document"))) !== null, { timeout_ms: 5000 });
      const on_web_page = await in_active_tab(metrics_code("document"));
      await press_keys("-k", "Escape");
      await press_keys(",h");
      await poll_until("the help page", () => evaluate_in_background(rdp, extension_id, `!!${home_view} && !!${home_view}.document.querySelector("h1")`).catch(() => false), { timeout_ms: 10000 });
      await press_keys("g");
      await poll_until("the panel on the help page", async () => (await evaluate_in_background(rdp, extension_id, metrics_code(`${home_view}.document`))) !== null, { timeout_ms: 5000 });
      const on_home = await evaluate_in_background(rdp, extension_id, metrics_code(`${home_view}.document`));
      await evaluate_in_background(rdp, extension_id, `(async () => { for (const tab of await browser.tabs.query({})) if (tab.url.includes("/home.html")) await browser.tabs.remove(tab.id); })()`);
      await settle_focus();
      expect(JSON.stringify(on_home) === JSON.stringify(on_web_page), `which-key metrics differ: web page ${JSON.stringify(on_web_page)}, DesertFox page ${JSON.stringify(on_home)}`);
    });
  }
  await change_temp(":set -t ui_style reticle", temp_ui_style_is("reticle"));

  // Escape closes the panel, and the report of the closed panel says the key arrived.
  const close_panel = async () => {
    const mark = events.length;
    await press_keys("-k", "Escape");
    await wait_event(mark, (event) => event.type === "whichkey" && event.page_id === "wk" && event.value === "", "the panel to close");
  };

  const close_panel_of = async (page_id) => {
    const mark = events.length;
    await press_keys("-k", "Escape");
    await wait_event(mark, (event) => event.type === "whichkey" && event.page_id === page_id && event.value === "", "the panel to close");
  };

  // The page can read the panel host, so the test sees only numbers: how many groups were dropped from the title, and the panel width.
  const shape_after = async (keys) => {
    const mark = events.length;
    await press_keys(...keys);
    const shown = await wait_event(mark, (event) => event.type === "whichkey_shape" && event.width > 0, "the panel shape");
    // Set DESERTFOX_SHOT_DIR to also save a screenshot of the panel.
    if (process.env.DESERTFOX_SHOT_DIR) { await sleep(300); await take_shot(`${process.env.DESERTFOX_SHOT_DIR}/${keys[0]}-title.png`); }
    await close_panel();
    return shown;
  };

  await run_case("a long group chain widens the panel to fit the title", async () => {
    const shown = await shape_after(["Qab"]);
    expect(shown.dropped === 0, `${shown.dropped} groups dropped from a chain that fits`);
    expect(shown.width > 400 && shown.width <= shown.viewport - 32, `panel width ${shown.width} of ${shown.viewport}`);
  });

  await run_case("a chain past the panel cap drops groups from the start, keeps the deepest and stays in the cap", async () => {
    const shown = await shape_after(["Zabcd"]);
    // Five groups: at least one dropped, and never the deepest, so at most four.
    expect(shown.dropped >= 1 && shown.dropped <= 4, `${shown.dropped} groups dropped from a chain of 5`);
    expect(shown.width <= shown.viewport - 32, `panel width ${shown.width} past the cap of ${shown.viewport - 32}`);
  });

  const panel_value = (mark, predicate, what, page_id = "wk") => wait_event(mark, (event) => event.type === "whichkey" && event.page_id === page_id && predicate(event.value), what);
  const is_panel_of = (rows) => (value) => value.endsWith(`:${rows}`);

  async function open_gx_panel() {
    let mark = events.length;
    await press_keys("g");
    await panel_value(mark, (value) => value !== "" && !is_panel_of(2)(value), "the g panel");
    mark = events.length;
    await press_keys("x");
    await panel_value(mark, is_panel_of(2), "the gx panel");
  }

  // The panel root is closed and the footer text is the user's command, so the page cannot read it: the case saves a shot for a person to look at.
  await run_case("a panel opened after a repeatable step still opens, with the repeat line in its footer", async () => {
    expect(await scroll_delta_by_press("wk", ["j"]) > 0, "j did not scroll the page");
    const mark = events.length;
    await press_keys("g");
    await panel_value(mark, (value) => value !== "", "the g panel");
    if (process.env.DESERTFOX_SHOT_DIR) { await sleep(300); await take_shot(`${process.env.DESERTFOX_SHOT_DIR}/repeat-footer.png`); }
    await close_panel();
  });

  await run_case("a comma then a pause shows the DesertFox panel, and comma then G still scrolls", async () => {
    let mark = events.length;
    await press_keys(",");
    await panel_value(mark, (value) => value !== "", "the comma panel");
    await close_panel();
    expect(await scroll_delta_by_press("wk", [",G"]) > 0, ",G did not scroll the page");
    await scroll_delta_by_press("wk", ["gg"]);
  });

  await run_case("Space reaches the page in normal mode and scrolls it", async () => {
    expect(await scroll_delta_by_press("wk", [" "]) > 0, "Space did not scroll the page");
  });

  // Space inside a group holds it open: each key of the group runs and the panel stays until Escape, a key outside the group or a second Space.
  const in_background = (code) => evaluate_in_background(rdp, extension_id, code);
  const last_panel_value = (page_id = "wk") => whichkey_events(0, page_id).at(-1)?.value;
  const zoom_of_active_tab = () => in_background(`browser.tabs.query({ active: true, currentWindow: true }).then((tabs) => browser.tabs.getZoom(tabs[0].id))`);
  const settle_zoom = async () => {
    await in_background(`browser.tabs.query({ active: true, currentWindow: true }).then((tabs) => browser.tabs.setZoom(tabs[0].id, 1))`);
    await poll_until("the zoom back at 100 percent", async () => (await zoom_of_active_tab()) === 1);
  };

  await run_case("a Space in the a group holds it, and p pauses the video twice", async () => {
    const play_events = (type) => (event) => event.page_id === "wk_media" && event.type === type;
    await open_page("media", "wk_media", { new_tab: true });
    let mark = events.length;
    await press_keys("a", " ");
    await panel_value(mark, (value) => value !== "", "the held a panel", "wk_media");
    await press_keys("p");
    await wait_event(mark, play_events("media_play"), "the video to play");
    mark = events.length;
    await press_keys("p");
    await wait_event(mark, play_events("media_pause"), "the video to pause");
    await close_panel_of("wk_media");
  });

  // <A-?> (Alt+Shift+/) is the default key in every mode. keymap.d adds ,w in normal mode only for the cases that press a short key. Each mode lists its own keys.
  const CHORD = ["-M", "alt", "-M", "shift", "/", "-m", "shift", "-m", "alt"];
  const rows_after = async (keys, mode, page_id = "wk") => {
    const mark = events.length;
    await press_keys(...keys);
    const shown = await panel_value(mark, (value) => value !== "", `the manual panel in ${mode} mode`, page_id);
    return Number(shown.value.split(":")[1]);
  };

  await run_case("the chord shows the panel in insert mode with a field focused and leaves the field and the mode alone", async () => {
    await open_page("page", "wk_insert", { new_tab: true });
    await in_active_tab(`document.body.insertAdjacentHTML("afterbegin", '<input id="wk_input">'); 0`);
    await press_keys("gi");
    await poll_until("the INSERT badge", async () => events.filter((event) => event.type === "indicator" && event.page_id === "wk_insert").at(-1)?.label === "INSERT");
    const rows = await rows_after([...CHORD], "insert", "wk_insert");
    expect(rows > 0, "the insert panel listed no keys");
    expect((await in_active_tab(`document.activeElement.id + "|" + document.activeElement.value`)) === "wk_input|", "the chord moved the focus or typed into the field");
    expect(events.filter((event) => event.type === "indicator" && event.page_id === "wk_insert").at(-1)?.label === "INSERT", "the chord left insert mode");
    await close_panel_of("wk_insert");
  });

  await run_case("the chord shows the panel in hint mode", async () => {
    await open_page("hints", "wk_hint", { new_tab: true });
    await press_keys("f");
    await poll_until("the hint labels", async () => (await hint_label_count()) > 0);
    const rows = await rows_after([...CHORD], "hint", "wk_hint");
    expect(rows > 0, "the hint panel listed no keys");
    expect((await hint_label_count()) > 0, "the panel removed the hint labels");
    await close_panel_of("wk_hint");
  });

  // Set DESERTFOX_SHOT_DIR to also save screenshots of the panel. A raised page zoom shrinks the viewport, which forces the columns.
  const shot_dir = process.env.DESERTFOX_SHOT_DIR;
  if (shot_dir) {
    const set_zoom = (factor) => evaluate_in_background(rdp, extension_id, `(async () => { const [tab] = await browser.tabs.query({ active: true, lastFocusedWindow: true }); await browser.tabs.setZoom(tab.id, ${factor}); })()`);
    for (const [name, zoom] of [["g", 1], ["g-tall", 2.5]]) {
      await run_case(`screenshot of the panel for g (${name})`, async () => {
        await set_zoom(zoom);
        await sleep(500);
        const mark = events.length;
        await send_keys("-k", "Escape");
        await send_keys("g");
        await wait_event(mark, (event) => event.type === "whichkey" && event.page_id === "wk" && event.value !== "", "the which-key panel");
        await sleep(300);
        await take_shot(`${shot_dir}/${name}.png`);
        await send_keys("-k", "Escape");
        await set_zoom(1);
      });
    }
    await run_case("screenshots of the panel and the toast under a non-default theme", async () => {
      await open_page("caret", "wk_theme", { new_tab: true });
      // The surfaces read the stored theme, so a live set changes them. A page's own variables do not reach inside a surface.
      await run_line(":set -t theme oasis_cactus");
      await sleep(900);
      await send_keys("g");
      await sleep(900);
      await take_shot(`${shot_dir}/themed-panel.png`);
      await send_keys("-k", "Escape");
      await send_keys("gV");
      await send_keys("v");
      await send_keys("e");
      const mark = events.length;
      await send_keys("y");
      await wait_event(mark, (event) => event.type === "toast" && event.page_id === "wk_theme", "the copied toast");
      await take_shot(`${shot_dir}/themed-toast.png`);
      await send_keys("-k", "Escape");
      await send_keys("-k", "Escape");
    });
  }

  // A guarded key shows in the panel only where its guard holds when the panel opens. Item mode on the ARIA tree page and on a page with no tree.
  const toml = (value) => (typeof value !== "object" ? JSON.stringify(value) : Array.isArray(value) ? `[${value.map(toml).join(", ")}]` : `{ ${Object.entries(value).map(([key, entry]) => `${JSON.stringify(key)} = ${toml(entry)}`).join(", ")} }`);
  const LIST = "table.list tr.row";
  await setup("load a row whose Q bind needs a list, for the guarded site-row panel pages", async () => {
    const dir = config_copy();
    appendFileSync(join(dir, "settings.toml"), ["", "[[site_rules]]", 'site = "*://127.0.0.1/*?id=wkq_*"', `bind = { X = { run = "page.item --direction=first ${LIST}", when_present = "${LIST}" } }`, ""].join("\n"));
    await load_config_dir(dir);
  });
  const item_panel_rows = async (page, id, keys, with_results = false, in_item_mode = true) => {
    await open_page(page, id, { new_tab: true });
    if (in_item_mode) {
      await run_line("mode item");
      await poll_until("item mode", async () => (await in_active_tab(`document.querySelector("[data-desertfox-mode]")?.getAttribute("data-desertfox-mode")`)) === "ITEM");
    }
    if (with_results) await in_active_tab(`(() => { const search = document.createElement("div"); search.innerHTML = '<table class="list"><tr class="row"><td>row</td></tr></table>'; document.body.prepend(search); document.activeElement?.blur(); return true; })()`);
    const mark = events.length;
    await press_keys(keys);
    const shown = await wait_event(mark, (event) => event.type === "whichkey" && event.page_id === id && event.value !== "", "the panel");
    const rows = Number(shown.value.split(":")[1]);
    await close_panel_of(id);
    return rows;
  };

  // The panel sits above the module status bar, not above the mode badge the bar replaces. Each bar state needs the module on and its hello to say so, and a fresh tab to read the setting.
  const bar_steps = module_steps(context);
  // The hello only says the bar is built. The bar element shows the setting.
  const bar_showing = () => bar_steps.chrome(`(async () => Services.wm.getMostRecentWindow("navigator:browser").document.getElementById("desertfox-statusbar")?.hasAttribute("data-on") === true)()`);
  const set_bar = async (on) => {
    await run_line(`:set browser_bar ${on}`);
    await poll_until(`the status bar to be ${on ? "up" : "down"}`, async () => (await bar_showing()) === on, { timeout_ms: 8000 });
    await poll_until(`browser_bar ${on} to land`, async () => (await effective_settings()).browser_bar === on, { timeout_ms: 8000 });
    await wait_cmdline((state) => !state.open, "the command line to close");
    await open_page("page", "wk", { new_tab: true });
  };
  const panel_with_bar = async (on) => {
    await set_bar(on);
    const mark = events.length;
    await press_keys("g");
    await wait_event(mark, (event) => event.type === "whichkey" && event.page_id === "wk" && event.value !== "", "the which-key panel");
    await sleep(300);
  };
  // The module on turns the status bar into the page's mode display, so the panel drops the room it kept for the badge.
  const panel_bottom = () => in_active_tab(`Number(document.querySelector("[data-desertfox-whichkey]")?.getAttribute("data-desertfox-whichkey-bottom"))`);
  await run_case("the page panel sits 16px above the status bar, and keeps the badge's room with the bar off", async () => {
    await bar_steps.turn_on_module();
    // The bar defaults to on, so `:set browser_bar true` at its default changes nothing and its wait passes before its publish. That publish then drops the half-typed g. Starting with the bar off makes each `:set` a real change.
    await poll_until("the status bar to be up", bar_showing, { timeout_ms: 8000 });
    await panel_with_bar(false);
    const off = await panel_bottom();
    await press_keys("-k", "Escape");
    await panel_with_bar(true);
    const on = await panel_bottom();
    await press_keys("-k", "Escape");
    expect(Math.abs(on - 16) < 1, `with the bar on the panel was ${on}px above the bottom, wanted 16`);
    expect(off > 40, `with the bar off the panel was ${off}px above the bottom, wanted the badge's room of 44px or more`);
  });
  if (process.env.DESERTFOX_SHOT_DIR) {
    await run_case("screenshots of the page panel with the status bar on and off", async () => {
      // A zoom left by an earlier shot case would scale the shot.
      await evaluate_in_background(rdp, extension_id, `(async () => { const [tab] = await browser.tabs.query({ active: true, lastFocusedWindow: true }); await browser.tabs.setZoom(tab.id, 1); })()`);
      for (const [on, name] of [[false, "page-bar-off"], [true, "page-bar-on"]]) {
        await panel_with_bar(on);
        await take_shot(`${process.env.DESERTFOX_SHOT_DIR}/${name}.png`);
        await press_keys("-k", "Escape");
      }
    });
  }
}
