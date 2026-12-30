// The toolbar on/off switch: the Ctrl+Alt+D shortcut, the popup's messages, and what turning off does to open modes and to a restarted background.
// Every case ends with DesertFox on again, because later pieces on the same Firefox need its keys.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { evaluate_in_background } from "./rdp.mjs";

export const areas = ["toolbar", "vim"];

const TOGGLE = ["-M", "ctrl", "-M", "alt", "d", "-m", "alt", "-m", "ctrl"];

export async function run_cases({ config_copy, load_config_dir, config_dir, take_shot, rdp, extension_id, run_case, press_keys, poll_until, open_page, url_of, wait_event, events, expect, sleep, scroll_delta_by_press, expect_no_scroll, hint_label_count, open_cmdline, wait_cmdline, wait_reinject_report, badge_is }) {
  const in_background = (code) => evaluate_in_background(rdp, extension_id, code);
  const flag = () => in_background(`browser.storage.local.get("desertfox_disabled").then((got) => got.desertfox_disabled === true)`);
  const title = () => in_background(`browser.browserAction.getTitle({})`);
  const keymap_is_empty = () => in_background(`browser.storage.local.get("desertfox_compiled_keymap").then((got) => Object.keys(got.desertfox_compiled_keymap?.modes ?? {}).length === 0)`);
  const wait_state = (disabled, what) => poll_until(what, async () => (await flag()) === disabled && (await title()) === (disabled ? "DesertFox (off)" : "DesertFox") && (await keymap_is_empty()) === disabled, { timeout_ms: 8000 });

  // The popup page in a background tab is an extension page, so its messages pass the background's sender check.
  const ask = async (request) => {
    await in_background(`(async () => { if (!browser.extension.getViews({ type: "tab" }).some((view) => view.location.pathname === "/popup.html")) await browser.tabs.create({ url: browser.runtime.getURL("popup.html"), active: false }); })()`);
    await poll_until("the popup page to load", () => in_background(`browser.extension.getViews({ type: "tab" }).some((view) => view.location.pathname === "/popup.html" && view.document.readyState === "complete")`).catch(() => false));
    return in_background(`browser.extension.getViews({ type: "tab" }).find((view) => view.location.pathname === "/popup.html").browser.runtime.sendMessage(${JSON.stringify(request)})`);
  };
  const close_popup = () => in_background(`(async () => { for (const tab of await browser.tabs.query({})) if (tab.url.endsWith("/popup.html")) await browser.tabs.remove(tab.id); })()`);
  const turn_on = async () => {
    if (await flag()) await ask({ type: "toolbar_set_disabled", disabled: false });
    await wait_state(false, "DesertFox to be on");
  };
  const POPUP_VIEW = `browser.extension.getViews({ type: "tab" }).find((view) => view.location.pathname === "/popup.html")`;
  const press_toggle = () => press_keys(...TOGGLE);

  await run_case("the shortcut turns DesertFox off: the flag, title and keymap say off, keys reach the page, the badge goes", async () => {
    await open_page("page", "sw", { new_tab: true });
    try {
      let mark = events.length;
      await press_toggle();
      await wait_state(true, "the shortcut to turn DesertFox off");
      await wait_event(mark, badge_is("sw", ""), "the mode badge to go");
      mark = events.length;
      await press_keys("j");
      await wait_event(mark, (event) => event.type === "keydown" && event.key === "j", "the page to see j while off");
      await expect_no_scroll(mark, "sw");
    } finally {
      await turn_on();
    }
  });

  await run_case("the shortcut works while off, and only the shortcut: it turns DesertFox on and keys scroll again", async () => {
    await open_page("page", "sw_back", { new_tab: true });
    await press_toggle();
    await wait_state(true, "off");
    await press_toggle();
    await wait_state(false, "on again");
    expect((await scroll_delta_by_press("sw_back", ["j"])) > 0, "j did not scroll after the shortcut turned DesertFox on");
  });

  await run_case("turning off ends hint mode and the command line", async () => {
    await open_page("hints", "sw_modes", { new_tab: true });
    try {
      await press_keys("f");
      await poll_until("the hint labels", async () => (await hint_label_count()) > 0);
      await press_toggle();
      await wait_state(true, "off during hints");
      await poll_until("the hint labels to go", async () => (await hint_label_count()) === 0);
      await turn_on();

      await open_cmdline();
      await press_toggle();
      await wait_state(true, "off with the command line open");
      await wait_cmdline((line) => !line.open, "the command line to close");
    } finally {
      await turn_on();
    }
  });

  await run_case("turning off ends insert mode", async () => {
    await open_page("field", "sw_field", { new_tab: true });
    try {
      // The page focuses its field on load, so the badge already read INSERT when the page opened.
      await poll_until("INSERT in the focused field", async () => events.filter((event) => event.type === "indicator" && event.page_id === "sw_field").at(-1)?.label === "INSERT");
      const mark = events.length;
      await press_toggle();
      await wait_state(true, "off in a field");
      await wait_event(mark, badge_is("sw_field", ""), "the INSERT badge to go");
    } finally {
      await turn_on();
    }
  });

  await run_case("a restarted background with the flag set comes back off: title, keymap and keys", async () => {
    await open_page("page", "sw_restart", { new_tab: true });
    try {
      await ask({ type: "toolbar_set_disabled", disabled: true });
      await wait_state(true, "off before the restart");
      await close_popup();
      await in_background(`browser.storage.local.remove("desertfox_reinject_report").then(() => browser.storage.local.set({ desertfox_reload_pending: Date.now() })).then(() => setTimeout(() => browser.runtime.reload(), 50))`);
      await wait_reinject_report();
      await wait_state(true, "off after the restart");
      const mark = events.length;
      await press_keys("j");
      await wait_event(mark, (event) => event.type === "keydown" && event.key === "j", "the page to see j after the restart");
      await expect_no_scroll(mark, "sw_restart");
    } finally {
      await turn_on();
      await close_popup();
    }
  });

  const slot_chord = () => in_background(`browser.commands.getAll().then((all) => all.find((command) => command.name === "slot_1")?.shortcut ?? "")`);
  const click_power = () => in_background(`browser.extension.getViews({ type: "tab" }).find((view) => view.location.pathname === "/popup.html").document.querySelector('input[name=power]:not(:checked)').click()`);
  const power_label = () => in_background(`browser.extension.getViews({ type: "tab" }).find((view) => view.location.pathname === "/popup.html")?.document.querySelector('input[name=power]:checked')?.parentElement.textContent ?? ""`);

  await run_case("clicking the popup switch turns DesertFox off and on, and Firefox releases the slot chords while off", async () => {
    try {
      await ask({ type: "toolbar_set_disabled", disabled: false });
      await poll_until("the popup to show on", async () => (await power_label()) === "On");
      const chord_when_on = await slot_chord();
      expect(chord_when_on !== "", "no slot chord was assigned while on");
      await click_power();
      await wait_state(true, "the switch click to turn DesertFox off");
      await poll_until("the slot chord to be released", async () => (await slot_chord()) === "");
      await poll_until("the popup to show off", async () => (await power_label()) === "Off");
      await click_power();
      await wait_state(false, "the switch click to turn DesertFox on");
      await poll_until("the slot chord to return", async () => (await slot_chord()) === chord_when_on);
    } finally {
      await turn_on();
      await close_popup();
    }
  });

  await run_case("typing in a field after an off and on cycle goes to the field", async () => {
    await open_page("field", "sw_cycle", { new_tab: true });
    try {
      await poll_until("INSERT in the focused field", async () => events.filter((event) => event.type === "indicator" && event.page_id === "sw_cycle").at(-1)?.label === "INSERT");
      await press_toggle();
      await wait_state(true, "off in a field");
      await press_toggle();
      await wait_state(false, "on again in a field");
      await poll_until("INSERT after the cycle", async () => events.filter((event) => event.type === "indicator" && event.page_id === "sw_cycle").at(-1)?.label === "INSERT");
      const mark = events.length;
      await press_keys("j");
      await wait_event(mark, (event) => event.type === "input" && event.value === "j", "the field to hold j");
      await expect_no_scroll(mark, "sw_cycle");
    } finally {
      await turn_on();
    }
  });

  // The theme sheet applies its light set under a prefers-color-scheme media rule, and the test Firefox reports light. The shots set that rule's media list on the parsed sheets, never the machine's scheme.
  const popup_scheme = (target) => in_background(`(() => { const doc = ${POPUP_VIEW}.document; for (const sheet of doc.styleSheets) for (const rule of sheet.cssRules) if (rule instanceof ${POPUP_VIEW}.CSSMediaRule && (rule.media.mediaText.includes("prefers-color-scheme") || rule.media.mediaText === "all" || rule.media.mediaText === "not all")) rule.media.mediaText = ${JSON.stringify(target)}; })()`);
  // The code text runs in the background with the popup's `document` and `popup_browser` in scope, because the pages' CSP blocks eval.
  const popup_eval = (code) => in_background(`(() => { const view = ${POPUP_VIEW}; const document = view.document; const popup_browser = view.browser; return (${code}); })()`);

  await run_case("the popup draws the header, one On/Off radio group moved by the arrow keys, and the site card with its rule line, with shots under DESERTFOX_SHOT_DIR", async () => {
    await open_page("page", "rule_pass_look", { new_tab: true });
    const page_url = url_of("page", "rule_pass_look");
    // The theme pick writes settings.toml, so the case runs on a copy of the config: later pieces start from config_dir as it was.
    // The copy loads with ,r, which needs this page active, so it loads here and config_dir comes back after the popup closes.
    const picked_dir = config_copy();
    try {
      // Inside the try: a load that switches the folder and then fails still gets config_dir back.
      await load_config_dir(picked_dir);
      await close_popup();
      await in_background(`browser.tabs.create({ url: browser.runtime.getURL("popup.html"), active: true })`);
      await poll_until("the popup page to draw", () => in_background(`${POPUP_VIEW}?.document.querySelector(".desertfox-popup-card") !== null`).catch(() => false));
      // The popup reads the active tab, which here is the popup itself, so the test hands it the rule page's address.
      await popup_eval(`(popup_browser.tabs.query = async () => [{ id: 1, url: ${JSON.stringify(page_url)} }], true)`);
      const checked = () => popup_eval(`document.querySelector("input[name=power]:checked").parentElement.textContent`);
      const group_names = () => popup_eval(`[...document.querySelectorAll(".desertfox-popup > fieldset input[type=radio]")].map((input) => input.name).join()`);
      const names = await group_names(); expect(names === "power,power", `the On and Off radios share one name, got ${JSON.stringify(names)}`);
      expect((await popup_eval(`document.querySelector(".desertfox-popup-segments legend").textContent`)) === "DesertFox", "the group label is neutral");
      // An arrow key on the focused radio moves the selection to Off, which a redraw then shows with the host.
      await popup_eval(`document.querySelector("input[name=power]:checked").focus()`);
      // The first key after the tab opens can land before the page takes keys.
      await sleep(500);
      await press_keys("-k", "Right");
      await wait_state(true, "the arrow key to turn DesertFox off");
      await poll_until("Off to be checked", async () => (await checked()) === "Off");
      await poll_until("the site card to name the host and the rule", async () => (await popup_eval(`document.querySelector(".desertfox-popup-host")?.textContent === "127.0.0.1" && document.querySelector(".desertfox-popup-rule .desertfox-popup-detail")?.textContent === "Pass 2 keys"`)) === true);
      // The keys-for-site row sits in the card, and it is grey with its reason while DesertFox is off.
      const keys_row = () => popup_eval(`(() => { const row = document.querySelector(".desertfox-popup-card .desertfox-popup-keys-for-site"); return row ? [row.textContent, row.disabled].join("|") : null; })()`);
      expect((await keys_row()) === "Let this site keep some keys...DesertFox is off|true", `the keys-for-site row while off: ${await keys_row()}`);
      const shot_dir = process.env.DESERTFOX_SHOT_DIR;
      const shoot = async (name) => {
        if (!shot_dir) return;
        const backgrounds = [];
        for (const [scheme, target] of [["dark", "not all"], ["light", "all"]]) {
          await popup_scheme(target);
          await sleep(700);
          backgrounds.push(await popup_eval(`getComputedStyle(document.querySelector(".desertfox-popup")).backgroundColor`));
          await take_shot(`${shot_dir}/popup-${name}-${scheme}.png`);
        }
        // Equal backgrounds mean the scheme switch did not take, and the two shots would be the same picture.
        expect(backgrounds[0] !== backgrounds[1], `the ${name} shots share the background ${backgrounds[0]}`);
      };
      // Top to bottom: the site card, the style, the theme, the notice, one section with Reload config and the page row, then the Support footer.
      const layout = await popup_eval(`[...document.querySelector(".desertfox-popup").children].map((node) => node.className.split(" ").find((name) => name.startsWith("desertfox-popup-") && name !== "desertfox-popup-row") ?? node.className).join()`);
      expect(layout === "desertfox-popup-header,desertfox-popup-segments,desertfox-popup-card,desertfox-popup-switch,desertfox-popup-style,desertfox-popup-theme,desertfox-popup-notice,desertfox-popup-pages,desertfox-popup-support", `the popup layout is ${layout}`);
      const section = await popup_eval(`[...document.querySelector(".desertfox-popup-pages").querySelectorAll("button")].map((button) => button.textContent).join("|")`);
      expect(section === "Reload config|Settings|Help|Keys", `the bottom section holds ${section}`);
      // The Warnings row is absent while the page has no warnings, and Reload config is a button.
      expect((await popup_eval(`[...document.querySelectorAll(".desertfox-popup-row")].some((button) => button.textContent.startsWith("Warnings"))`)) === false, "the Warnings row shows with no warnings");
      expect((await popup_eval(`document.querySelector(".desertfox-popup-action")?.textContent`)) === "Reload config", "Reload config is a button");
      // The Reticle look: the card draws its corner brackets, the wordmark and the state line use the label font, corners are square, and the bundled font has loaded.
      const look = await popup_eval(`(async () => {
        await document.fonts.load('14px "Share Tech Mono"');
        const style = (selector, pseudo) => getComputedStyle(document.querySelector(selector), pseudo);
        return { brackets: style(".desertfox-popup-card", "::after").content, label_font: style(".desertfox-popup-wordmark").fontFamily, corner: style(".desertfox-popup-segments").borderTopLeftRadius, body_font: style(".desertfox-popup").fontFamily, loaded: document.fonts.check('14px "Share Tech Mono"') };
      })()`);
      expect(look.brackets === '""' && look.label_font.includes("Share Tech Mono") && look.corner === "0px" && look.body_font.startsWith('Jura') && look.loaded, `the popup look was ${JSON.stringify(look)}`);
      await shoot("off");
      await ask({ type: "toolbar_set_disabled", disabled: false });
      await wait_state(false, "DesertFox to be on");
      await popup_eval(`document.querySelector("input[name=power]:not(:checked)").click()`);
      await wait_state(false, "the clicks to leave DesertFox on");
      await poll_until("On to be checked", async () => (await checked()) === "On");
      await poll_until("the state line to read enabled", async () => (await popup_eval(`document.querySelector(".desertfox-popup-state")?.textContent`)) === "Enabled on this site");
      expect((await keys_row()) === "Let this site keep some keys...|false", `the keys-for-site row while on: ${await keys_row()}`);
      await shoot("on");
      // The extras: the host dot, the version link, the keys row, and a theme pick that writes settings.toml.
      const manifest_version = await in_background(`browser.runtime.getManifest().version`);
      expect((await popup_eval(`document.querySelector("a.desertfox-popup-version")?.href`)).startsWith("https://github.com/uhs-robert/desertfox/releases"), `the version links to the releases, got ${manifest_version}`);
      expect((await popup_eval(`document.querySelector(".desertfox-popup-host-dot")?.getAttribute("aria-label")`)).startsWith("Native host:"), "the header has a host dot");
      const row_text = () => popup_eval(`[...document.querySelectorAll(".desertfox-popup-row")].map((button) => button.textContent).join("|")`);
      const rows_now = await row_text();
      expect(rows_now.includes("Keys") && !rows_now.includes("Copy rule"), `the popup has the Keys row and no Copy rule row, got ${rows_now}`);
      const settings_text = () => readFileSync(join(picked_dir, "settings.toml"), "utf8");
      const file_before = settings_text();
      const edits = () => in_background(`Promise.all([browser.storage.local.get("desertfox_saved_settings"), browser.storage.session.get("desertfox_temp_settings")]).then(([saved, temp]) => JSON.stringify([saved.desertfox_saved_settings?.theme ?? null, temp.desertfox_temp_settings?.theme ?? null]))`);
      // A theme an older version saved in the browser is dropped by the pick, so it no longer hides the file.
      await in_background(`browser.storage.local.set({ desertfox_saved_settings: { theme: "nord" } }).then(() => true)`);
      await popup_eval(`(() => { const select = document.querySelector(".desertfox-popup-theme-select"); select.value = "catppuccin"; select.dispatchEvent(new Event("change")); return true; })()`);
      const notice = () => popup_eval(`document.querySelector(".desertfox-popup-notice")?.textContent`);
      // The notice comes with the answer, after the file write and the edits clear, so the checks below see the finished pick.
      await poll_until("the pick to finish and say where it went", async () => (await notice()) === 'theme = "catppuccin", saved to settings.toml', { timeout_ms: 8000 });
      const written = settings_text();
      expect(written.replace('theme = "catppuccin"\n', "") === file_before, "the write changed more of settings.toml than the theme line");
      expect((await edits()) === "[null,null]", `the pick left a browser edit of the theme: ${await edits()}`);
      await poll_until("the popup select to show the pick", async () => (await popup_eval(`document.querySelector(".desertfox-popup-theme-select")?.value`)) === "catppuccin");
      await shoot("theme");
      // Back to the desktop entry, which the dropdown always offers. The last pick wins in the file.
      await popup_eval(`(() => { const select = document.querySelector(".desertfox-popup-theme-select"); select.value = "desktop"; select.dispatchEvent(new Event("change")); return true; })()`);
      await poll_until("the desktop pick to finish", async () => (await notice()) === 'theme = "desktop", saved to settings.toml', { timeout_ms: 8000 });
      expect(settings_text().includes('theme = "desktop"') && !settings_text().includes("catppuccin"), `settings.toml after the desktop pick: ${settings_text()}`);
      // A style pick writes settings.toml the same way. The popup itself stays Reticle.
      const styles = await popup_eval(`[...document.querySelectorAll(".desertfox-popup-style-select option")].map((option) => option.value).join()`);
      expect(styles === "reticle,neovim,terminal,modern", `the style list is ${styles}`);
      await popup_eval(`(() => { const select = document.querySelector(".desertfox-popup-style-select"); select.value = "modern"; select.dispatchEvent(new Event("change")); return true; })()`);
      await poll_until("the style pick to finish", async () => (await notice()) === 'ui_style = "modern", saved to settings.toml', { timeout_ms: 8000 });
      expect(settings_text().includes('ui_style = "modern"'), `settings.toml after the style pick: ${settings_text()}`);
      await poll_until("the popup select to show the style pick", async () => (await popup_eval(`document.querySelector(".desertfox-popup-style-select")?.value`)) === "modern");
      expect((await popup_eval(`getComputedStyle(document.querySelector(".desertfox-popup-wordmark")).fontFamily`)).includes("Share Tech Mono"), "the popup left the Reticle look after the style pick");
      await shoot("style");
      // Stub the tab creation so the click proves the URL without opening the Sponsors page. The click closes the popup, so the record lives in the background.
      await popup_eval(`(globalThis.support_tabs = [], popup_browser.tabs.create = async (options) => { globalThis.support_tabs.push(options.url); }, true)`);
      const support = `[...document.querySelectorAll(".desertfox-popup-row")].find((button) => button.textContent === "Support DesertFox")`;
      expect((await popup_eval(`${support} !== undefined`)) === true, "the popup has a Support DesertFox row");
      await popup_eval(`(${support}.click(), true)`);
      await poll_until("the support row to open its page", async () => (await in_background(`globalThis.support_tabs.join()`)) === "https://github.com/sponsors/uhs-robert");
    } finally {
      await turn_on();
      await close_popup();
      await load_config_dir(config_dir);
    }
  });

  // The popup opens as the active tab, so real keys reach its radios. Off is checked at the start, and Left moves the choice to On.
  const press_vim_switch_on = async () => {
    await close_popup();
    await in_background(`browser.tabs.create({ url: browser.runtime.getURL("popup.html"), active: true })`);
    await poll_until("the popup page to draw", () => in_background(`${POPUP_VIEW}?.document.querySelector(".desertfox-popup-switch") != null`).catch(() => false));
    await popup_eval(`document.querySelector("input[name=vim_on_escape]:checked").focus()`);
    // The first key after the tab opens can land before the page takes keys.
    await sleep(500);
    await press_keys("-k", "Left");
  };
  const vim_switch_state = () => popup_eval(`(() => { const group = document.querySelector(".desertfox-popup-switch [role=radiogroup]"); const checked = group.querySelector("input:checked"); return [document.getElementById(group.getAttribute("aria-labelledby")).textContent, checked.parentElement.textContent, document.activeElement === checked].join("|"); })()`);
  const popup_notice = () => popup_eval(`document.querySelector(".desertfox-popup-notice")?.textContent ?? ""`);

  await run_case("the popup's Vim editing switch, moved by the keyboard, makes Escape start Vim editing in a tab that was already open", async () => {
    const written_dir = config_copy();
    const badge = () => events.filter((event) => event.type === "indicator" && event.page_id === "sw_vim").at(-1)?.label;
    try {
      // The copy loads with ,r, which needs a test page active.
      await open_page("page", "sw_vim_load", { new_tab: true });
      await load_config_dir(written_dir);
      await open_page("field", "sw_vim", { new_tab: true });
      await poll_until("INSERT in the focused field", async () => badge() === "INSERT");
      const field_tab = await in_background(`browser.tabs.query({ active: true, lastFocusedWindow: true }).then(([tab]) => tab.id)`);
      await press_vim_switch_on();
      await poll_until("the notice to say the file was written", async () => (await popup_notice()) === "vim_on_escape = true, saved to settings.toml", { timeout_ms: 8000 });
      await poll_until("On to be checked and focused", async () => (await vim_switch_state()) === "Escape starts Vim editing|On|true");
      expect(readFileSync(join(written_dir, "settings.toml"), "utf8").includes("vim_on_escape = true"), "settings.toml does not hold the setting");
      await close_popup();
      await in_background(`browser.tabs.update(${field_tab}, { active: true }).then(() => true)`);
      await poll_until("VIM [I] in the field of the open tab", async () => badge() === "VIM [I]", { timeout_ms: 8000 });
      await press_keys("-k", "Escape");
      await poll_until("Escape to start Vim editing", async () => badge() === "VIM [N]");
    } finally {
      await close_popup();
      await open_page("page", "sw_vim_done", { new_tab: true });
      await load_config_dir(config_dir);
    }
  });

  await run_case("a settings.d file that sets vim_on_escape refuses the popup's switch: the notice names the file and the switch stays off", async () => {
    const held_dir = config_copy();
    mkdirSync(join(held_dir, "settings.d"), { recursive: true });
    writeFileSync(join(held_dir, "settings.d", "50-vim.toml"), "vim_on_escape = false\n");
    try {
      await open_page("page", "sw_held", { new_tab: true });
      await load_config_dir(held_dir);
      await press_vim_switch_on();
      await poll_until("the refusal to name the file", async () => (await popup_notice()).includes("50-vim.toml"), { timeout_ms: 8000 });
      await poll_until("Off to be checked and focused again", async () => (await vim_switch_state()) === "Escape starts Vim editing|Off|true");
    } finally {
      await close_popup();
      await open_page("page", "sw_held_done", { new_tab: true });
      await load_config_dir(config_dir);
    }
  });
}
