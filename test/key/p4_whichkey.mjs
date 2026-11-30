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
  const effective_settings = () => evaluate_in_background(rdp, extension_id, `browser.storage.local.get("desertfox_config_status").then((got) => got.desertfox_config_status?.settings ?? {})`);
  const change_temp = async (line, landed) => {
    await run_line(line);
    await poll_until(`"${line}" to land`, async () => landed(await effective_settings()), { timeout_ms: 8000 });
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

  await run_case("gg typed at once shows no panel", async () => {
    // The page scrolls first, so gg has a scroll to report: that proves the sequence finished. The timer then runs out with no panel.
    // The delay is long so that a slow gap between the two g keys on a loaded machine cannot run the timer out.
    await change_temp(`:set -t which_key_delay_ms ${LONG_DELAY_MS}`, (settings) => settings.which_key_delay_ms === LONG_DELAY_MS);
    try {
      await scroll_delta_by_press("wk", ["j"]);
      const mark = events.length;
      await press_keys("gg");
      await wait_event(mark, scroll_of("wk"), "gg to scroll to the top");
      await sleep(LONG_DELAY_MS + 300);
      expect(whichkey_events(mark, "wk").length === 0, "a panel showed for a finished sequence");
    } finally {
      await change_temp(":unset -t which_key_delay_ms", (settings) => settings.which_key_delay_ms === which_key_delay_ms);
    }
  });

  await run_case("a prefix on the skip list waits past the delay and shows no panel", async () => {
    await change_temp(":set -t which_key_skip g", (settings) => String(settings.which_key_skip ?? "").includes("g"));
    try {
      const mark = events.length;
      await press_keys("g");
      await sleep(which_key_delay_ms + 400);
      expect(whichkey_events(mark, "wk").length === 0, "a panel showed for a skipped prefix");
      await press_keys("-k", "Escape");
    } finally {
      await change_temp(":unset -t which_key_skip", (settings) => !String(settings.which_key_skip ?? "").includes("g"));
    }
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

  await run_case("gx then Backspace shows the g panel", async () => {
    await open_gx_panel();
    const mark = events.length;
    await press_keys("-k", "BackSpace");
    await panel_value(mark, (value) => value !== "" && !is_panel_of(2)(value), "the g panel again");
    await close_panel();
  });

  // The redraw timing is held by the timer unit test, with a controlled clock. Here the child panel must appear.
  await run_case("gx shows the child panel after the g panel", async () => {
    await open_gx_panel();
    await close_panel();
  });

  await run_case("g then Backspace closes the panel", async () => {
    let mark = events.length;
    await press_keys("g");
    await panel_value(mark, (value) => value !== "", "the g panel");
    mark = events.length;
    await press_keys("-k", "BackSpace");
    await panel_value(mark, (value) => value === "", "the panel to close");
    mark = events.length;
    await sleep(which_key_delay_ms + 200);
    expect(whichkey_events(mark, "wk").length === 0, "the panel came back after Backspace");
  });

  await run_case("gx then Escape closes the panel", async () => {
    await open_gx_panel();
    const mark = events.length;
    await press_keys("-k", "Escape");
    await panel_value(mark, (value) => value === "", "the panel to close");
    await sleep(which_key_delay_ms + 200);
    expect(whichkey_events(mark, "wk").every((event) => event.value === ""), "the panel came back after Escape");
  });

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

  await run_case("z Space i i i zooms three steps, the panel stays up, and Escape closes it", async () => {
    try {
      let mark = events.length;
      await press_keys("z", " ");
      await panel_value(mark, (value) => value !== "", "the held z panel");
      if (process.env.DESERTFOX_SHOT_DIR) { await sleep(300); await take_shot(`${process.env.DESERTFOX_SHOT_DIR}/held-panel.png`); }
      // zoom.by reads the zoom and writes it back in the background, so a press waits for the one before it.
      for (const step of [1.1, 1.2, 1.3]) {
        await press_keys("i");
        await poll_until(`the zoom at ${step}`, async () => Math.abs((await zoom_of_active_tab()) - step) < 0.001);
      }
      expect(last_panel_value() !== "", "the panel closed while the hold was on");
      await close_panel();
      mark = events.length;
      await press_keys("i");
      await sleep(300);
      expect(Math.abs((await zoom_of_active_tab()) - 1.3) < 0.001, "i after Escape zoomed again, so the hold outlived Escape");
    } finally {
      await settle_zoom();
      await press_keys("-k", "Escape");
    }
  });

  await run_case("a key outside the held group runs as a first key and ends the hold", async () => {
    let mark = events.length;
    await press_keys("z", " ");
    await panel_value(mark, (value) => value !== "", "the held z panel");
    mark = events.length;
    expect(await scroll_delta_by_press("wk", ["j"]) > 0, "j did not scroll the page from the hold");
    await panel_value(mark, (value) => value === "", "the panel to close");
    await scroll_delta_by_press("wk", ["gg"]);
  });

  await run_case("a second Space ends the hold and does not scroll", async () => {
    let mark = events.length;
    await press_keys("z", " ");
    await panel_value(mark, (value) => value !== "", "the held z panel");
    mark = events.length;
    await press_keys(" ");
    await panel_value(mark, (value) => value === "", "the panel to close");
    await sleep(300);
    expect(await scroll_delta_by_press("wk", [" "]) > 0, "Space after the hold did not scroll the page again");
  });

  await run_case("Backspace in a hold leaves the hold and keeps the z panel", async () => {
    try {
      let mark = events.length;
      await press_keys("z", " ", "i");
      await panel_value(mark, (value) => value !== "", "the held z panel");
      mark = events.length;
      await press_keys("-k", "BackSpace");
      await panel_value(mark, (value) => value !== "", "the z panel after Backspace");
      await press_keys("i");
      await poll_until("the zoom step", async () => (await zoom_of_active_tab()) > 1);
      await press_keys("i");
      await sleep(300);
      expect(Math.abs((await zoom_of_active_tab()) - 1.2) < 0.001, "Backspace kept the hold, so a second i zoomed again");
    } finally {
      await settle_zoom();
      await press_keys("-k", "Escape");
    }
  });

  await run_case("m Space does not hold: the key is refused as a mark name and j scrolls", async () => {
    await press_keys("m", " ");
    await sleep(which_key_delay_ms + 300);
    expect(last_panel_value() === "" || last_panel_value() === undefined, "a panel stayed up after m Space");
    expect(await scroll_delta_by_press("wk", ["j"]) > 0, "j did not scroll after m Space");
    await scroll_delta_by_press("wk", ["gg"]);
  });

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

  await run_case("help.whichkey lists the keys of the current mode", async () => {
    await open_page("caret", "wk", { new_tab: true });
    const badge_of_page = () => events.filter((event) => event.type === "indicator" && event.page_id === "wk").at(-1)?.label;
    const press_for_badge = async (keys, label) => {
      await press_keys(...keys);
      await poll_until(`the ${label} badge`, async () => badge_of_page() === label);
    };
    const normal_rows = await rows_after([",w"], "normal");
    await close_panel();
    await press_for_badge(["gV"], "CARET");
    const caret_rows = await rows_after([...CHORD], "caret");
    // Escape closes the panel and also leaves caret mode, so V starts caret mode again before v.
    await press_keys("-k", "Escape");
    await poll_until("the NORMAL badge after Escape", async () => badge_of_page() === "NORMAL");
    await press_for_badge(["gV"], "CARET");
    await press_for_badge(["v"], "VISUAL");
    const visual_rows = await rows_after([...CHORD], "visual");
    await press_keys("-k", "Escape", "-k", "Escape");
    await poll_until("the NORMAL badge after two Escapes", async () => badge_of_page() === "NORMAL");
    expect(caret_rows !== normal_rows, `caret mode listed ${caret_rows} rows, the same as normal mode`);
    expect(visual_rows !== normal_rows, `visual mode listed ${visual_rows} rows, the same as normal mode`);
  });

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

  // keymap.d binds zq in insert mode. The first z is a half-typed sequence, which must not open the panel after the delay.
  await run_case("a half-typed insert sequence shows no panel after the pause", async () => {
    // The Escape of the case before left insert mode.
    await press_keys("gi");
    await poll_until("the INSERT badge", async () => events.filter((event) => event.type === "indicator" && event.page_id === "wk_insert").at(-1)?.label === "INSERT");
    const mark = events.length;
    await press_keys("z");
    await sleep(which_key_delay_ms * 3);
    expect(whichkey_events(mark, "wk_insert").every((event) => event.value === ""), "the pause panel opened in insert mode");
    await press_keys("x");
    await press_keys("-k", "Escape");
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
  await run_case("the z panel in item mode hides za zc zo off a tree and lists them in a focused tree", async () => {
    const off_tree = await item_panel_rows("page", "wk_notree", "z");
    expect(off_tree === 3, `a page with no tree listed ${off_tree} rows under z, wanted zt zz zb`);
    await open_page("aria_tree", "wk_tree", { new_tab: true });
    await run_line("mode item");
    await poll_until("item mode", async () => (await in_active_tab(`document.querySelector("[data-desertfox-mode]")?.getAttribute("data-desertfox-mode")`)) === "ITEM");
    await press_keys("I");
    await poll_until("the focus in the tree", async () => (await in_active_tab(`document.activeElement?.closest("[role=tree]") !== null`)) === true);
    const mark = events.length;
    await press_keys("z");
    const shown = await wait_event(mark, (event) => event.type === "whichkey" && event.page_id === "wk_tree" && event.value !== "", "the z panel");
    expect(Number(shown.value.split(":")[1]) === 6, `a focused tree listed ${shown.value} under z, wanted 6 rows`);
    await close_panel_of("wk_tree");
  });
  await run_case("a site-row bind with no default shows in the first-key panel only while its guard holds", async () => {
    const without = await item_panel_rows("controls", "wkq_none", ",w", false, false);
    const with_list = await item_panel_rows("controls", "wkq_list", ",w", true, false);
    expect(with_list === without + 1, `the panel had ${without} rows with no list and ${with_list} with one, wanted one more for X`);
  });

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
    await panel_with_bar(true);
    const on = await panel_bottom();
    await press_keys("-k", "Escape");
    await panel_with_bar(false);
    const off = await panel_bottom();
    await press_keys("-k", "Escape");
    expect(Math.abs(on - 16) < 1, `with the bar on the panel was ${on}px above the bottom, wanted 16`);
    expect(off > 40, `with the bar off the panel was ${off}px above the bottom, wanted the badge's room of 44px or more`);
  });
  if (process.env.DESERTFOX_SHOT_DIR) {
    await run_case("screenshots of the page panel with the status bar on and off", async () => {
      // A zoom left by an earlier shot case would scale the shot.
      await evaluate_in_background(rdp, extension_id, `(async () => { const [tab] = await browser.tabs.query({ active: true, lastFocusedWindow: true }); await browser.tabs.setZoom(tab.id, 1); })()`);
      for (const [on, name] of [[true, "page-bar-on"], [false, "page-bar-off"]]) {
        await panel_with_bar(on);
        await take_shot(`${process.env.DESERTFOX_SHOT_DIR}/${name}.png`);
        await press_keys("-k", "Escape");
      }
    });
  }
}
