// Vim mode, entry and exit only: <A-n> or the setting vim_on_escape enters it from insert mode, `i` goes back, and every other key does nothing. The cases walk each way the mode can end.
// The setting is on for pages whose id starts with von_ (a site row) and off elsewhere. A config reload moves it while a page is in the mode.
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { evaluate_in_chrome } from "./rdp.mjs";
import { ALT } from "./harness.mjs";

export const areas = ["keys", "vim"];

export async function run_cases({ config_copy, load_config_dir, setup, on_teardown, run_case, open_page, press_keys, in_background, in_active_tab, wait_event, wait_takes_keys, poll_until, events, expect, sleep, rdp }) {
  const label_of = (page_id) => events.filter((event) => event.type === "indicator" && event.page_id === page_id).at(-1)?.label;
  const wait_label = (page_id, label) => poll_until(`${label} on ${page_id}`, async () => label_of(page_id) === label);
  // The two cases that move the setting on a live page: a fresh field there reads VIM [I] or INSERT by the value in force, and the case proves the change by other labels.
  const wait_fresh = (page_id) => poll_until(`INSERT or VIM [I] on ${page_id}`, async () => ["INSERT", "VIM [I]"].includes(label_of(page_id)));
  const labels_since = (mark, page_id) => events.slice(mark).filter((event) => event.type === "indicator" && event.page_id === page_id).map((event) => event.label);
  const page_sees = (mark, page_id, key) => wait_event(mark, (event) => event.type === "keydown" && event.key === key && event.page_id === page_id, `${page_id} to see ${key}`);
  const focused_id = () => in_active_tab(`document.activeElement?.id ?? ""`);
  const value_of = (id) => in_active_tab(`document.getElementById(${JSON.stringify(id)})?.value ?? null`);
  const add_fields = (html) => in_active_tab(`document.body.insertAdjacentHTML("beforeend", ${JSON.stringify(html)}); 0`);
  const focus_on = (id) => in_active_tab(`document.getElementById(${JSON.stringify(id)}).focus(); document.activeElement?.id ?? ""`);
  const alt_n = () => press_keys(...ALT("n"));
  const escape = () => press_keys("-k", "Escape");

  on_teardown(() => in_background(`browser.storage.session.remove("desertfox_temp_settings").then(() => true)`));
  const with_row = (dir, extra) => appendFileSync(join(dir, "settings.toml"), extra);
  let row_dir;
  await setup("load a config with vim_on_escape on for the von_ pages", async () => {
    row_dir = config_copy();
    appendFileSync(join(row_dir, "keymap.toml"), '\n[insert]\n"<A-e>" = "mode.escape"\n');
    with_row(row_dir, '\n[[site_rules]]\nsite = "*://127.0.0.1/*?id=von_*"\nvim_on_escape = true\n');
    await load_config_dir(row_dir);
  });

  // A page whose field has the focus in insert mode.
  const open_vim_page = async (id) => {
    await open_page("field", id, { new_tab: true });
    await (id.startsWith("von_") ? wait_label(id, "VIM [I]") : id.startsWith("ve_chg_") ? wait_fresh(id) : wait_label(id, "INSERT"));
    await wait_takes_keys(id);
  };

  await run_case("setting off: Escape leaves the field as before, Alt+N enters vim mode and the keys there type nothing", async () => {
    await open_vim_page("ve_off");
    await escape();
    await wait_label("ve_off", "NORMAL");
    expect((await focused_id()) !== "field", "Escape kept the focus in the field");
    await focus_on("field");
    await wait_label("ve_off", "INSERT");
    await alt_n();
    await wait_label("ve_off", "VIM [N]");
    expect((await focused_id()) === "field", "the field lost the focus");
    const mark = events.length;
    await press_keys("Z", "q", "@", "%", "m", "/", "'", "-k", "space", "-k", "BackSpace", "-k", "Return", "-k", "Left");
    // `i` after the batch ends the mode only once every earlier key was handled, so a lost batch cannot pass the checks below.
    await press_keys("i");
    await wait_label("ve_off", "VIM [I]");
    expect((await value_of("field")) === "", `keys typed into the field: "${await value_of("field")}"`);
    // A modifier alone types nothing, so the page may see the Shift of G.
    const seen = events.slice(mark).filter((event) => event.type === "keydown" && !/^(Shift|Control|Alt|Meta)$/.test(event.key));
    expect(seen.length === 0, `the page saw a key: ${JSON.stringify(seen)}`);
  });

  await run_case("i goes back to insert mode in the same field and keys type again, then a click away ends insert mode", async () => {
    await open_vim_page("ve_i");
    await alt_n();
    await wait_label("ve_i", "VIM [N]");
    await press_keys("i");
    await wait_label("ve_i", "VIM [I]");
    const mark = events.length;
    await press_keys("x", "y");
    await page_sees(mark, "ve_i", "x");
    await poll_until("the typed text", async () => (await value_of("field")) === "xy");
    await in_active_tab(`document.getElementById("field").blur(); 0`);
    await wait_label("ve_i", "NORMAL");
  });

  await run_case("setting on: Escape enters vim mode with the focus kept, a second Escape leaves the field", async () => {
    await open_vim_page("von_two");
    await escape();
    await wait_label("von_two", "VIM [N]");
    expect((await focused_id()) === "field", "the first Escape took the focus from the field");
    await escape();
    await wait_label("von_two", "NORMAL");
    expect((await focused_id()) !== "field", "the second Escape kept the focus in the field");
  });

  await run_case("setting off: Escape from the insert of a session returns to vim mode, and only Escape from vim mode leaves the field", async () => {
    await open_vim_page("ve_sticky");
    await alt_n();
    await wait_label("ve_sticky", "VIM [N]");
    for (let round = 0; round < 2; round++) {
      await press_keys("i");
      await wait_label("ve_sticky", "VIM [I]");
      await escape();
      await wait_label("ve_sticky", "VIM [N]");
      expect((await focused_id()) === "field", "the field lost the focus");
    }
    await escape();
    await wait_label("ve_sticky", "NORMAL");
  });

  await run_case("a field focused after the session field was removed starts in plain insert", async () => {
    await open_vim_page("ve_gone");
    await add_fields('<input id="second">');
    await alt_n();
    await wait_label("ve_gone", "VIM [N]");
    await press_keys("i");
    await wait_label("ve_gone", "VIM [I]");
    await in_active_tab(`document.getElementById("field").remove(); document.getElementById("second").focus(); 0`);
    await wait_label("ve_gone", "INSERT");
    await escape();
    await wait_label("ve_gone", "NORMAL");
  });

  await run_case("setting on: a field that takes the mode enters it and a field that does not leaves on the first Escape", async () => {
    await open_vim_page("von_types");
    await add_fields('<textarea id="ta"></textarea><input id="pw" type="password"><input id="se" type="search"><input id="da" type="date"><input id="ti" type="time">');
    for (const id of ["ta", "pw", "se"]) {
      await focus_on(id);
      await wait_label("von_types", "VIM [I]");
      await escape();
      await wait_label("von_types", "VIM [N]");
      expect((await focused_id()) === id, `${id} lost the focus`);
      await press_keys("i");
      await wait_label("von_types", "VIM [I]");
    }
    for (const id of ["da", "ti"]) {
      await focus_on(id);
      await wait_label("von_types", "INSERT");
      const mark = events.length;
      await escape();
      await wait_label("von_types", "NORMAL");
      expect(!labels_since(mark, "von_types").includes("VIM [N]"), `${id} entered vim mode`);
    }
  });

  await run_case("setting off: Alt+N in a textarea enters, and in a date or time field does nothing", async () => {
    await open_vim_page("ve_types");
    await add_fields('<textarea id="ta"></textarea><input id="da" type="date"><input id="ti" type="time">');
    await focus_on("ta");
    await wait_label("ve_types", "INSERT");
    await alt_n();
    await wait_label("ve_types", "VIM [N]");
    await press_keys("i");
    await wait_label("ve_types", "VIM [I]");
    for (const id of ["da", "ti"]) {
      await focus_on(id);
      await wait_label("ve_types", "INSERT");
      const mark = events.length;
      await alt_n();
      await press_keys("q");
      await page_sees(mark, "ve_types", "q");
      expect(!labels_since(mark, "ve_types").includes("VIM [N]"), `${id} entered vim mode`);
    }
  });

  await run_case("no regression with the setting off: unbound keys type in insert mode and Escape leaves", async () => {
    await open_vim_page("ve_plain");
    const mark = events.length;
    await press_keys("a", "j", "w", "-k", "space");
    await page_sees(mark, "ve_plain", "a");
    await poll_until("the typed text", async () => (await value_of("field")) === "ajw ");
    await escape();
    await wait_label("ve_plain", "NORMAL");
    expect(!labels_since(mark, "ve_plain").includes("VIM [N]"), "Escape went through vim mode");
  });

  await run_case("Tab leaves the field and ends the mode, and the key reaches the page", async () => {
    await open_vim_page("ve_tab");
    await add_fields('<input id="other">');
    await alt_n();
    await wait_label("ve_tab", "VIM [N]");
    await press_keys("-k", "Tab");
    await poll_until("the focus to move", async () => (await focused_id()) !== "field");
    await wait_label("ve_tab", "INSERT");
    expect((await focused_id()) === "other", `focus on "${await focused_id()}"`);
  });

  await run_case("the page calling blur() ends the mode", async () => {
    await open_vim_page("ve_blur");
    await alt_n();
    await wait_label("ve_blur", "VIM [N]");
    await in_active_tab(`document.getElementById("field").blur(); 0`);
    await wait_label("ve_blur", "NORMAL");
  });

  // A real mouse press, so the page loses the focus as it does from the user's click.
  const click_at = async (x, y) => {
    await evaluate_in_chrome(rdp, `(async () => {
      const win = Services.wm.getMostRecentWindow("navigator:browser");
      const browser = win.gBrowser.selectedBrowser;
      const box = browser.getBoundingClientRect();
      const at = [(win.mozInnerScreenX + box.left + ${x}) * win.devicePixelRatio, (win.mozInnerScreenY + box.top + ${y}) * win.devicePixelRatio];
      for (const message of [win.windowUtils.NATIVE_MOUSE_MESSAGE_MOVE, win.windowUtils.NATIVE_MOUSE_MESSAGE_BUTTON_DOWN, win.windowUtils.NATIVE_MOUSE_MESSAGE_BUTTON_UP]) {
        win.windowUtils.sendNativeMouseEvent(at[0], at[1], message, 0, 0, browser, null);
        await new Promise((resolve) => win.setTimeout(resolve, 20));
      }
    })()`);
  };

  await run_case("a click elsewhere in the page ends the mode", async () => {
    await open_vim_page("ve_click");
    await alt_n();
    await wait_label("ve_click", "VIM [N]");
    const [x, y] = await in_active_tab(`(() => { const box = document.querySelector("h1").getBoundingClientRect(); return [box.left + 4, box.top + box.height / 2]; })()`);
    for (let attempt = 0; attempt < 6 && label_of("ve_click") === "VIM [N]"; attempt++) {
      await click_at(x, y);
      await sleep(150);
    }
    await wait_label("ve_click", "NORMAL");
  });

  await run_case("switching to another tab and back leaves the page out of vim mode", async () => {
    await open_vim_page("ve_tabs");
    await alt_n();
    await wait_label("ve_tabs", "VIM [N]");
    const tab_id = await in_background(`browser.tabs.query({ active: true, currentWindow: true }).then(([tab]) => tab.id)`);
    await open_page("page", "ve_tabs_other", { new_tab: true });
    const mark = events.length;
    await in_background(`browser.tabs.update(${tab_id}, { active: true }).then(() => true)`);
    await wait_event(mark, (event) => event.type === "visibility" && event.state === "visible" && event.page_id === "ve_tabs", "the first tab to show again");
    await poll_until("the mode to leave VIM", async () => label_of("ve_tabs") !== "VIM [N]");
    await sleep(300);
    expect(label_of("ve_tabs") !== "VIM [N]", `badge ${label_of("ve_tabs")}`);
  });

  await run_case("the page removing the field ends the mode, and the next key is a normal key", async () => {
    await open_vim_page("ve_remove");
    await alt_n();
    await wait_label("ve_remove", "VIM [N]");
    await in_active_tab(`document.getElementById("field").remove(); 0`);
    await press_keys("v");
    await wait_label("ve_remove", "CARET");
    await escape();
    await wait_label("ve_remove", "NORMAL");
  });

  await run_case("the page disabling the field ends the mode, and the field types again once it is enabled and focused", async () => {
    await open_vim_page("ve_disable");
    await alt_n();
    await wait_label("ve_disable", "VIM [N]");
    await in_active_tab(`document.getElementById("field").disabled = true; 0`);
    await escape();
    // Firefox takes the focus from a disabled box, so the focus path ends the mode.
    await wait_label("ve_disable", "NORMAL");
    await in_active_tab(`document.getElementById("field").disabled = false; document.getElementById("field").focus(); 0`);
    await wait_label("ve_disable", "INSERT");
    await press_keys("q");
    await poll_until("the typed text", async () => (await value_of("field")) === "q");
  });

  await run_case("the page changing the field to a type without a caret API puts the frame in insert mode at the next key", async () => {
    await open_vim_page("ve_retype");
    await alt_n();
    await wait_label("ve_retype", "VIM [N]");
    await in_active_tab(`document.getElementById("field").type = "date"; 0`);
    // A date field takes digits only. The first key ends the mode, so it must type as well.
    await press_keys("0");
    await wait_label("ve_retype", "INSERT");
    await press_keys("1", "0", "2", "2", "0", "2", "4");
    await poll_until("the typed date", async () => (await value_of("field")) === "2024-01-02");
  });

  await run_case("Alt+N in a field that cannot take the mode shows a toast", async () => {
    await open_vim_page("ve_toast");
    await add_fields('<input id="da" type="date">');
    await focus_on("da");
    await wait_label("ve_toast", "INSERT");
    const mark = events.length;
    await alt_n();
    await wait_event(mark, (event) => event.type === "toast" && event.page_id === "ve_toast", "the toast of the refused Alt+N");
    expect(label_of("ve_toast") === "INSERT", `badge ${label_of("ve_toast")}`);
  });

  await run_case("Draft.js and Slate hosts stay in plain insert: Alt+N says so, Escape with the setting on says nothing, and typing lands", async () => {
    const hosts = '<div id="draft" class="public-DraftEditor-content" contenteditable="true">d</div><div id="slate" data-slate-editor="true" contenteditable="true">s</div>';
    const toast_of = () => in_active_tab(`[...document.documentElement.children].map((child) => child.openOrClosedShadowRoot?.querySelector(".desertfox-toast")?.textContent).find(Boolean) ?? ""`);
    const text_of = (id) => in_active_tab(`document.getElementById(${JSON.stringify(id)}).textContent`);
    // The setting on first, since the toast of the other half would stay on a page.
    await open_vim_page("von_hosts");
    await add_fields(hosts);
    for (const id of ["draft", "slate"]) {
      await focus_on(id);
      await wait_label("von_hosts", "INSERT");
      const mark = events.length;
      await escape();
      await wait_label("von_hosts", "NORMAL");
      expect(!labels_since(mark, "von_hosts").includes("VIM [N]"), `${id} entered vim mode`);
      expect((await toast_of()) === "", `Escape in ${id} said "${await toast_of()}"`);
    }
    // A page for each host, so the toast of one cannot stand in for the other's.
    for (const id of ["draft", "slate"]) {
      const page_id = `ve_hosts_${id}`;
      await open_vim_page(page_id);
      await add_fields(hosts);
      await focus_on(id);
      await wait_label(page_id, "INSERT");
      const before = await text_of(id);
      const mark = events.length;
      await alt_n();
      await poll_until("the toast", async () => (await toast_of()).includes("No Vim editing in this field"));
      await press_keys("q");
      await poll_until(`the typed letter in ${id}`, async () => (await text_of(id)).length === before.length + 1);
      expect(!labels_since(mark, page_id).includes("VIM [N]"), `${id} entered vim mode`);
    }
  });

  await run_case("setting on: a rebound Escape key enters the mode, and a field in a CodeMirror 6 editor that runs its own vim keeps its Escape", async () => {
    await open_vim_page("von_rebound");
    await press_keys(...ALT("e"));
    await wait_label("von_rebound", "VIM [N]");
    await press_keys("i");
    await wait_label("von_rebound", "VIM [I]");
    await add_fields('<div class="cm-editor"><div class="cm-scroller"><div class="cm-vimCursorLayer"></div></div><textarea id="cm"></textarea></div>');
    await focus_on("cm");
    await wait_label("von_rebound", "INSERT");
    const mark = events.length;
    await escape();
    await wait_event(mark, (event) => event.type === "keydown" && event.key === "Escape" && event.page_id === "von_rebound", "the page to see Escape");
    await sleep(300);
    expect(label_of("von_rebound") === "INSERT", `badge after Escape ${label_of("von_rebound")}`);
  });

  // A typed character reaches the field as a trusted beforeinput of type insertText whatever key made it (AltGr, Option, a dead key), and so does execCommand. The harness has no AltGr or dead key, so the case sends that input from the page.
  await run_case("a typed character is blocked in vim mode, and paste, cut and delete input goes through", async () => {
    await open_vim_page("ve_input");
    await in_active_tab(`document.getElementById("field").value = "abc"; 0`);
    await alt_n();
    await wait_label("ve_input", "VIM [N]");
    await in_active_tab(`document.getElementById("field").select(); document.execCommand("insertText", false, "x")`);
    await sleep(300);
    expect((await value_of("field")) === "abc", `a typed character landed: "${await value_of("field")}"`);
    await in_active_tab(`document.getElementById("field").select(); document.execCommand("delete")`);
    await poll_until("the delete to land", async () => (await value_of("field")) === "");
    await press_keys("i");
    await wait_label("ve_input", "VIM [I]");
    await in_active_tab(`document.execCommand("insertText", false, "y")`);
    await poll_until("the text typed in insert mode", async () => (await value_of("field")) === "y");
  });

  await run_case("the focus moving from one field straight to another ends the mode and the new field types", async () => {
    await open_vim_page("ve_move");
    await add_fields('<input id="second">');
    await alt_n();
    await wait_label("ve_move", "VIM [N]");
    await focus_on("second");
    await wait_label("ve_move", "INSERT");
    const mark = events.length;
    await press_keys("q");
    await page_sees(mark, "ve_move", "q");
    await poll_until("the typed text", async () => (await value_of("second")) === "q");
    expect((await value_of("field")) === "", `the first field took the key: "${await value_of("field")}"`);
  });

  await run_case("the frame of the field going away ends the mode and the page takes keys again", async () => {
    await open_page("frames", "ve_frame", { new_tab: true });
    const frame_id = "ve_frame_same";
    await in_active_tab(`const frame = document.getElementById("same"); frame.contentDocument.body.insertAdjacentHTML("beforeend", '<input id="in_frame">'); frame.contentWindow.focus(); frame.contentDocument.getElementById("in_frame").focus(); 0`);
    await wait_event(0, (event) => event.type === "window_focus" && event.page_id === frame_id, "the frame to take the focus");
    await wait_takes_keys(frame_id);
    await alt_n();
    await wait_label("ve_frame", "VIM [N]");
    // The session insert of a field in a frame shows in the top frame's badge.
    await press_keys("i");
    await wait_label("ve_frame", "VIM [I]");
    await escape();
    await wait_label("ve_frame", "VIM [N]");
    await in_active_tab(`document.getElementById("same").remove(); 0`);
    await wait_label("ve_frame", "NORMAL");
    await press_keys("i");
    await wait_label("ve_frame", "INSERT");
    await escape();
    await wait_label("ve_frame", "NORMAL");
  });

  // A temporary global value, sent from the page as the settings key would send it, so the page keeps its mode. A site row beats it.
  const set_temp = (value) => in_active_tab(`browser.runtime.sendMessage({ type: "run", invocations: [{ id: "settings.set", args: { temp: true, name: "vim_on_escape", value: "${value}" } }], mode: "normal" }).then((answer) => JSON.stringify(answer))`);
  const wait_setting_applied = async (page_id, value) => {
    const result = await set_temp(value);
    expect(!/"ok":false/.test(result), `settings.set failed: ${result}`);
    await sleep(500);
  };

  await run_case("the setting turned on while the page is in vim mode applies to the next Escape in insert mode", async () => {
    await open_vim_page("ve_chg_on");
    await alt_n();
    await wait_label("ve_chg_on", "VIM [N]");
    await wait_setting_applied("ve_chg_on", "true");
    expect(label_of("ve_chg_on") === "VIM [N]", `the change ended the mode: ${label_of("ve_chg_on")}`);
    await press_keys("i");
    await wait_label("ve_chg_on", "VIM [I]");
    await escape();
    await wait_label("ve_chg_on", "VIM [N]");
    expect((await focused_id()) === "field", "the field lost the focus");
    await escape();
    await wait_label("ve_chg_on", "NORMAL");
    // A frame that ignored the update would still be in the session above, so the proof is a plain insert that the new value turns into vim mode.
    await focus_on("field");
    await wait_fresh("ve_chg_on");
    await escape();
    await wait_label("ve_chg_on", "VIM [N]");
    await wait_setting_applied("ve_chg_on", "false");
    await escape();
    await wait_label("ve_chg_on", "NORMAL");
  });

  await run_case("the setting turned off while the page is in vim mode keeps the mode until Escape, and then Escape leaves the field at once", async () => {
    await open_vim_page("ve_chg_off");
    await wait_setting_applied("ve_chg_off", "true");
    await escape();
    await wait_label("ve_chg_off", "VIM [N]");
    await wait_setting_applied("ve_chg_off", "false");
    expect(label_of("ve_chg_off") === "VIM [N]", `the change ended the mode: ${label_of("ve_chg_off")}`);
    await escape();
    await wait_label("ve_chg_off", "NORMAL");
    await focus_on("field");
    await wait_fresh("ve_chg_off");
    const mark = events.length;
    await escape();
    await wait_label("ve_chg_off", "NORMAL");
    expect(!labels_since(mark, "ve_chg_off").includes("VIM [N]"), "Escape entered the mode after the setting went off");
  });

  await run_case("a site row beats the temporary global value, and the row's setting survives a global off", async () => {
    await open_vim_page("von_beats");
    await wait_setting_applied("von_beats", "false");
    await escape();
    await wait_label("von_beats", "VIM [N]");
    await press_keys("i");
    await wait_label("von_beats", "VIM [I]");
  });

  await run_case("a site row switching the setting on applies to that site only", async () => {
    await open_vim_page("ve_other_site");
    await escape();
    await wait_label("ve_other_site", "NORMAL");
    await open_vim_page("von_site");
    await escape();
    await wait_label("von_site", "VIM [N]");
  });

  await run_case("vim mode lists its keys in the which-key panel with Alt+?", async () => {
    await open_vim_page("ve_keys");
    await alt_n();
    await wait_label("ve_keys", "VIM [N]");
    await press_keys(...ALT("?"));
    const panel_text = () => in_active_tab(`((root) => [...(root?.children ?? [])].filter((node) => node.localName !== "style").map((node) => node.textContent).join(""))([...document.documentElement.children].find((child) => child.hasAttribute("data-desertfox-whichkey"))?.openOrClosedShadowRoot)`);
    await poll_until("the which-key panel to list the keys of vim mode", async () => /Back to insert mode/.test(await panel_text()));
  });
}
