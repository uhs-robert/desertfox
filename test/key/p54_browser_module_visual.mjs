// Caret and visual mode on a parent-process about: page through the browser module: v shows CARET and turns caret browsing on, V shows VISUAL and selects, Escape gives the user's pref back, and a tab switch does too.
// y in visual mode copies the selection's plain text and goes on in caret mode, and about:config takes the modes like any parent-process about: page.
// The moves inside a mode (h j k l w b W B e E ge gE 0 $ gg G, counts, o) move Firefox's caret or the end of the selection, and never scroll the page as normal-mode keys would. A field that takes the focus ends the mode and gets its keys.
// The moves follow the user's keymap: a caret key remapped in keymap.d moves the caret, and the key it replaced moves nothing.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { module_steps } from "./browser_module_steps.mjs";

export const areas = ["ui", "keys"];

const CARET_PREF = "accessibility.browsewithcaret";
const SENTINEL = "desertfox-visual-sentinel";
const CLIPBOARD = `const read_clipboard = () => { const transfer = Cc["@mozilla.org/widget/transferable;1"].createInstance(Ci.nsITransferable); transfer.init(null); transfer.addDataFlavor("text/plain"); Services.clipboard.getData(transfer, Services.clipboard.kGlobalClipboard, null); const data = {}; try { transfer.getTransferData("text/plain", data); } catch (_) { return ""; } return data.value.QueryInterface(Ci.nsISupportsString).data; };`;
const W = `Services.wm.getMostRecentWindow("navigator:browser")`;
const STATE_KEY = "desertfox_browser_module_state";

export async function run_cases(context) {
  const { run_case, setup, poll_until, press_keys, on_teardown, run_line, expect, sleep, config_copy, config_dir, load_config_dir } = context;
  const steps = module_steps(context);
  const { chrome, close_private_windows, open_tab, focus_page, close_selected_tab, in_selected_page, page_scroll, session_value, set_session_value, watch_switches, switch_count, bar_message } = steps;

  const bar_mode = () => chrome(`(async () => ${W}.document.getElementById("desertfox-statusbar")?.querySelector(".dfx-left")?.firstElementChild?.textContent ?? null)()`);
  const mode_is = (label) => async () => (await bar_mode()) === label;
  // Escape from a visual mode goes to caret mode, as on a web page, and a second one ends it. The bar label can lag the mode, so the helper reads the pref instead: it stays held until the mode ends. The first Escape is for any caller, a search field included.
  const end_mode = async () => {
    for (let escapes = 1; escapes <= 2; escapes++) {
      await press_keys("-k", "Escape");
      try {
        await poll_until("caret browsing back to the user's value", async () => !(await caret_pref()), { timeout_ms: 1000 });
        return;
      } catch {
        // Still held: the Escape went from a visual mode to caret mode.
      }
    }
  };
  const caret_pref = () => chrome(`(async () => Services.prefs.getBoolPref("${CARET_PREF}", false))()`);
  // Puts the caret at the start of about:support's first paragraph, as a click there would.
  const caret_at_intro = () =>
    in_selected_page(`(win) => {
      const node = [...win.document.querySelectorAll("p, div")].map((element) => element.firstChild).find((child) => child?.nodeType === 3 && /^\\s*This page contains/.test(child.data));
      win.getSelection().collapse(node, node.data.search(/\\S/));
      return true;
    }`);
  // Five characters into the paragraph, so a line boundary and the caret's own character differ.
  const caret_mid_intro = () =>
    in_selected_page(`(win) => {
      const node = [...win.document.querySelectorAll("p, div")].map((element) => element.firstChild).find((child) => child?.nodeType === 3 && /^\\s*This page contains/.test(child.data));
      win.getSelection().collapse(node, node.data.search(/\\S/) + 5);
      return true;
    }`);
  const anchor_end = () => in_selected_page(`(win) => { const s = win.getSelection(); return { node: s.anchorNode?.textContent?.slice(0, 40), offset: s.anchorOffset }; }`);
  // Where the selection is: its text, its ends and the text around the focus.
  const selection = () =>
    in_selected_page(`(win) => {
      const s = win.getSelection();
      const data = s.focusNode?.nodeType === 3 ? s.focusNode.data : "";
      return { text: s.toString(), collapsed: s.isCollapsed, focus: s.focusOffset, anchor: s.anchorOffset, before: data.slice(Math.max(0, s.focusOffset - 1), s.focusOffset), after: data.slice(s.focusOffset, s.focusOffset + 8), same_node: s.focusNode === s.anchorNode, line_top: (() => { const r = win.document.createRange(); r.setStart(s.focusNode, s.focusOffset); return Math.round((r.getClientRects()[0] ?? r.getBoundingClientRect()).top); })() };
    }`);
  // The focus end's place in the view, so a move that leaves the view shows it scrolled back in.
  const focus_in_view = () =>
    in_selected_page(`(win) => {
      const s = win.getSelection();
      const range = win.document.createRange();
      range.setStart(s.focusNode, s.focusOffset);
      const rect = range.getClientRects()[0] ?? range.getBoundingClientRect();
      return rect.bottom > 0 && rect.top < win.innerHeight;
    }`);
  const selection_settles = async (what, test) => {
    let last;
    try {
      await poll_until(what, async () => test((last = await selection())), { timeout_ms: 3000 });
    } catch (error) {
      throw new Error(`${error.message}, the selection is ${JSON.stringify(last)}`);
    }
    return last;
  };

  // about:config lists no preference until a search: this fills the box with one that has many rows, so the page has text in view, and takes the focus out of the box.
  const show_config_rows = async () => {
    await in_selected_page(`(win) => {
      const box = win.document.getElementById("about-config-search");
      if (!box) throw new Error("about:config has no search box (its risk warning page may be showing)");
      box.focus();
      box.value = "browser.startup";
      box.dispatchEvent(new win.Event("input", { bubbles: true }));
      return true;
    }`);
    await poll_until("the rows show", () => in_selected_page(`(win) => win.document.body.innerText.includes("browser.startup.page")`), { timeout_ms: 5000 });
    await press_keys("-k", "Escape");
  };

  // The label over about:support's intro paragraph, matched by the paragraph's top left corner in the window's pixels as p55_page_hints does, or null.
  const intro_label = () =>
    chrome(`(async () => {
      const w = ${W};
      const el = [...w.gBrowser.selectedBrowser.contentDocument.querySelectorAll("p, div")].find((element) => element.firstChild?.nodeType === 3 && /^\\s*This page contains/.test(element.firstChild.data));
      if (!el) return null;
      const quad = el.getBoxQuads({ relativeTo: w.document })[0].getBounds();
      const x = Math.max(0, Math.round(quad.left)), y = Math.max(0, Math.round(quad.top));
      let best = null, best_distance = Infinity;
      for (const host of w.document.querySelectorAll(".desertfox-page-hints")) for (const node of host.openOrClosedShadowRoot.querySelectorAll(".desertfox-hint")) {
        const box = node.getBoundingClientRect();
        const distance = Math.abs(box.left - x) + Math.abs(box.top - y);
        if (distance < best_distance) [best, best_distance] = [node.textContent, distance];
      }
      return best_distance <= 3 ? best : null;
    })()`);
  // Starts hints with `keys` on about:support and types the label of the intro paragraph.
  const pick_intro = async (keys) => {
    await open_tab("about:support");
    await focus_page();
    await press_keys(...keys);
    await poll_until("the intro paragraph's label", async () => (await intro_label()) !== null, { timeout_ms: 8000 });
    // Keys typed in the labels' first moments spell no label.
    await sleep(500);
    await press_keys(...(await intro_label()).split(""));
  };

  await setup("turn the module on and the bar", async () => {
    await steps.turn_on_module();
    await run_line(":set browser_bar true");
    on_teardown(async () => {
      await steps.wait_main_window_focus();
      await run_line(":unset browser_bar");
    });
  });

  await run_case("v on about:preferences shows CARET with caret browsing on, and Escape gives the pref back", async () => {
    await open_tab("about:preferences");
    await focus_page();
    // The search box takes the focus as the page opens, and a key there types. Escape takes the focus out.
    await press_keys("-k", "Escape");
    await press_keys("v");
    await poll_until("caret browsing on", caret_pref, { timeout_ms: 5000 });
    await poll_until("CARET in the bar", mode_is("CARET"), { timeout_ms: 8000 });
    await press_keys("-k", "Escape");
    await poll_until("caret browsing back to the user's value", async () => !(await caret_pref()), { timeout_ms: 5000 });
    // The search box takes the focus back as the mode ends, so the bar may say INSERT: it must only stop saying CARET.
    await poll_until("CARET gone from the bar", async () => (await bar_mode()) !== "CARET", { timeout_ms: 5000 });
    await close_selected_tab();
  });

  await run_case("V on about:support shows VISUAL with a selection, and a tab switch ends it and gives the pref back", async () => {
    await open_tab("about:support");
    await focus_page();
    await press_keys("V");
    await poll_until("VISUAL in the bar", mode_is("VISUAL"), { timeout_ms: 8000 });
    await poll_until("a selection in the page", () => in_selected_page(`(win) => win.getSelection().toString().length > 0`));
    await chrome(`(async () => { const g = ${W}.gBrowser; g.selectedTab = g.tabs.find((tab) => tab !== g.selectedTab); })()`);
    await poll_until("the pref back", async () => !(await caret_pref()));
    await chrome(`(async () => { const g = ${W}.gBrowser; g.selectedTab = g.tabs.find((tab) => tab.linkedBrowser.currentURI.spec === "about:support"); })()`);
    await poll_until("NORMAL in the bar", mode_is("NORMAL"), { timeout_ms: 8000 });
    await close_selected_tab();
  });

  for (const [label, keys] of [["VISUAL", ["V"]], ["V-LINE", ["v", "V"]]]) {
    await run_case(`Escape from ${label} on about:support shows CARET with the selection collapsed and the pref held, a find waiting for its character loses only the wait, and a second Escape ends the mode`, async () => {
      await open_tab("about:support");
      await focus_page();
      await caret_mid_intro();
      for (const key of keys) {
        await press_keys(key);
        await poll_until("a mode in the bar", async () => (await bar_mode()) !== "NORMAL", { timeout_ms: 8000 });
        await sleep(300);
      }
      await poll_until(`${label} in the bar`, mode_is(label), { timeout_ms: 8000 });
      await poll_until("a selection in the page", async () => !(await selection()).collapsed);
      await press_keys("f");
      await press_keys("-k", "Escape");
      await sleep(300);
      expect((await bar_mode()) === label, `Escape after f left ${label}: ${await bar_mode()}`);
      await press_keys("-k", "Escape");
      await poll_until("CARET in the bar", mode_is("CARET"), { timeout_ms: 5000 });
      await poll_until("the selection collapsed", async () => (await selection()).collapsed);
      expect(await caret_pref(), "Escape from a visual mode gave the pref back");
      await press_keys("-k", "Escape");
      await poll_until("NORMAL in the bar", mode_is("NORMAL"), { timeout_ms: 5000 });
      await poll_until("the pref back", async () => !(await caret_pref()));
      await close_selected_tab();
    });
  }

  await run_case("Escape from CARET on about:support while f waits for its character drops the wait and stays in CARET, and a second Escape ends the mode", async () => {
    await open_tab("about:support");
    await focus_page();
    await caret_mid_intro();
    await press_keys("v");
    await poll_until("CARET in the bar", mode_is("CARET"), { timeout_ms: 8000 });
    await press_keys("f");
    await press_keys("-k", "Escape");
    await sleep(300);
    expect((await bar_mode()) === "CARET" && (await caret_pref()), "Escape after f left caret mode");
    await press_keys("-k", "Escape");
    await poll_until("NORMAL in the bar", mode_is("NORMAL"), { timeout_ms: 5000 });
    await poll_until("the pref back", async () => !(await caret_pref()));
    await close_selected_tab();
  });

  // The state's copy of the mode trails the module by one report. The case holds that lag open by writing caret back into the state after Escape, so it fails every run on a module that reads the state there.
  await run_case("J right after Escape ends caret mode on about:support switches the tab while the state still says caret", async () => {
    await open_tab("about:support");
    await focus_page();
    await press_keys("v");
    await poll_until("CARET in the bar", mode_is("CARET"), { timeout_ms: 8000 });
    const tabs = async () => (await session_value(STATE_KEY))?.tabs ?? {};
    const in_caret = await tabs();
    const tab_id = Object.keys(in_caret).find((id) => in_caret[id]?.mode === "caret");
    expect(tab_id !== undefined, "the state shows no tab in caret mode");
    await end_mode();
    await poll_until("the state to leave caret mode", async () => (await tabs())[tab_id]?.mode !== "caret", { timeout_ms: 5000 });
    const write_mode = async (mode) => {
      const state = await session_value(STATE_KEY);
      await set_session_value(STATE_KEY, { ...state, tabs: { ...state.tabs, [tab_id]: { ...state.tabs[tab_id], live: false, mode } } });
    };
    try {
      await write_mode("caret");
      await watch_switches();
      expect((await tabs())[tab_id]?.mode === "caret", "the extension wrote the state over the forced caret before J");
      await press_keys("J");
      await poll_until("J to switch the tab", async () => (await switch_count()) === 1, { timeout_ms: 3000 });
    } finally {
      await write_mode("normal");
    }
    await chrome(`(async () => { const g = ${W}.gBrowser; g.selectedTab = g.tabs.find((tab) => tab.linkedBrowser.currentURI.spec === "about:support"); })()`);
    await close_selected_tab();
  });

  // Alt-? in each mode, with the list read from its closed shadow root.
  const LIST_NOW = `(async () => {
    const root = [...${W}.document.documentElement.children].find((child) => child.className === "desertfox-whichkey-host")?.openOrClosedShadowRoot;
    return root ? { title: root.querySelector(".chip")?.textContent ?? "", rows: [...root.querySelectorAll(".row")].map((row) => row.textContent) } : null;
  })()`;
  const list_now = () => chrome(LIST_NOW);
  const list_gone = (what) => poll_until(`the list to go: ${what}`, async () => (await list_now()) === null, { timeout_ms: 3000 });
  const ALT_QUESTION = ["-M", "alt", "?", "-m", "alt"];
  for (const [mode, keys, label] of [["caret", ["v"], "CARET"], ["visual", ["V"], "VISUAL"], ["visual_line", ["v", "V"], "V-LINE"]]) {
    await run_case(`alt+? in ${mode} mode on about:support lists the mode's keys, j closes the list and moves, and Escape closes it and ends caret mode or takes a visual mode to caret mode`, async () => {
      await open_tab("about:support");
      await focus_page();
      await poll_until("the state to hold the mode's list", async () => !!(await session_value(STATE_KEY))?.which_key?.keymap_modes?.[mode]?.root);
      const sent = (await session_value(STATE_KEY)).which_key.keymap_modes[mode].root.rows;
      await caret_mid_intro();
      for (const key of keys) {
        await press_keys(key);
        await poll_until("the mode in the bar", async () => (await bar_mode()) !== "NORMAL", { timeout_ms: 8000 });
        await sleep(300);
      }
      await poll_until(`${label} in the bar`, mode_is(label), { timeout_ms: 8000 });
      const start = await selection();
      const shows_list = async () => {
        await press_keys(...ALT_QUESTION);
        await poll_until("the list", async () => (await list_now())?.rows.length === sent.length, { timeout_ms: 3000 });
        const rows = (await list_now()).rows.join("|");
        for (const { keys: row_keys } of sent) expect(rows.includes(row_keys), `the list lacks ${row_keys}: ${rows}`);
        expect(rows.includes("Show the keys") && !rows.includes("Find forward"), `the list reads ${rows}`);
        expect((await bar_mode()) === label, "the list left the mode");
      };
      await shows_list();
      expect((await selection()).focus === start.focus, "the list moved the caret");
      expect(await chrome(`(async () => ${W}.document.getElementById("toolbar-menubar").hasAttribute("inactive"))()`), "the Alt of the chord opened the menu bar");
      // Long enough for the chord's key releases to close it.
      await sleep(500);
      expect((await list_now())?.rows.length === sent.length, "the list closed on its own");
      if (process.env.DESERTFOX_SHOT_DIR) await context.take_shot(join(process.env.DESERTFOX_SHOT_DIR, `caret-list-${mode}.png`));
      await press_keys("j");
      await list_gone("j");
      await selection_settles("j moved", (now) => now.line_top > start.line_top);
      expect((await bar_mode()) === label, "j ended the mode");
      await shows_list();
      await press_keys("-k", "Escape");
      await list_gone("Escape");
      if (mode !== "caret") {
        await poll_until("a visual mode's Escape to go to caret mode", mode_is("CARET"), { timeout_ms: 5000 });
        await press_keys("-k", "Escape");
      }
      await poll_until("the mode to end", async () => (await bar_mode()) === "NORMAL", { timeout_ms: 5000 });
      await poll_until("the pref back", async () => !(await caret_pref()));
      await close_selected_tab();
    });
  }

  await run_case("v in caret mode on about:support shows VISUAL, and l then extends the selection", async () => {
    await open_tab("about:support");
    await focus_page();
    await press_keys("v");
    await poll_until("CARET in the bar", mode_is("CARET"), { timeout_ms: 8000 });
    await press_keys("v");
    await poll_until("VISUAL in the bar", mode_is("VISUAL"), { timeout_ms: 8000 });
    await press_keys("l");
    await selection_settles("l extends the selection", (now) => !now.collapsed && now.text.length > 1);
    expect((await bar_mode()) === "VISUAL", "the mode stays on");
    await end_mode();
    await poll_until("caret browsing back to the user's value", async () => !(await caret_pref()), { timeout_ms: 5000 });
    await close_selected_tab();
  });

  await run_case("V after v j j j on about:support keeps the anchor and takes whole lines, and V V in line visual mode ends in caret mode with no highlight", async () => {
    await open_tab("about:support");
    await focus_page();
    await press_keys("v");
    await poll_until("CARET in the bar", mode_is("CARET"), { timeout_ms: 8000 });
    await press_keys("v");
    await poll_until("VISUAL in the bar", mode_is("VISUAL"), { timeout_ms: 8000 });
    const anchor_of = () => in_selected_page(`(win) => { const s = win.getSelection(); return { text: s.anchorNode?.textContent?.slice(0, 40), offset: s.anchorOffset, length: s.toString().length, collapsed: s.isCollapsed }; }`);
    const start = await anchor_of();
    await press_keys("j", "j", "j");
    const grown = await selection_settles("j j j grow the selection", (now) => now.text.length > 1);
    await press_keys("V");
    await poll_until("V-LINE in the bar", mode_is("V-LINE"), { timeout_ms: 8000 });
    const lines = await selection_settles("V takes whole lines", (now) => now.text.length >= grown.text.length);
    const after = await anchor_of();
    expect(after.text === start.text, `V moved the anchor from ${JSON.stringify(start)} to ${JSON.stringify(after)}`);
    expect(lines.text.length >= grown.text.length, "V kept the lines the move had covered");
    await press_keys("V");
    await poll_until("CARET in the bar", mode_is("CARET"), { timeout_ms: 8000 });
    const ended = await anchor_of();
    expect(ended.collapsed, `the highlight stayed in caret mode: ${JSON.stringify(ended)}`);
    await end_mode();
    await poll_until("caret browsing back to the user's value", async () => !(await caret_pref()), { timeout_ms: 5000 });
    await close_selected_tab();
  });

  await run_case("o then v in line visual mode on about:support keeps the exact character the caret sat on, as the web does", async () => {
    await open_tab("about:support");
    await focus_page();
    await press_keys("v");
    await poll_until("CARET in the bar", mode_is("CARET"), { timeout_ms: 8000 });
    await caret_mid_intro();
    const start = await selection();
    await press_keys("V");
    await poll_until("V-LINE in the bar", mode_is("V-LINE"), { timeout_ms: 8000 });
    await press_keys("j");
    await selection_settles("j takes a second line", (now) => !now.same_node || now.focus !== now.anchor);
    await press_keys("o");
    const at_line_end = await anchor_end();
    await press_keys("v");
    await poll_until("VISUAL in the bar", mode_is("VISUAL"), { timeout_ms: 8000 });
    const kept = await selection_settles("the selection starts on the character the caret sat on", (now) => !now.collapsed && now.focus === start.focus && now.text.startsWith("page contains"));
    const reached = await anchor_end();
    expect(reached.node !== at_line_end.node || reached.offset !== at_line_end.offset, `v after o put the anchor back on the line end ${JSON.stringify(at_line_end)}, not on the character j reached`);
    expect(kept.focus === start.focus, `v after o left the focus end at ${kept.focus}, not at ${start.focus}`);
    await end_mode();
    await poll_until("caret browsing back to the user's value", async () => !(await caret_pref()), { timeout_ms: 5000 });
    await close_selected_tab();
  });

  await run_case("j across a shorter line in line visual mode keeps the column, so o v selects from the column V started at", async () => {
    await open_tab("about:support");
    await focus_page();
    // Three lines of a pre at the top: 60 characters, a 2 character line, 60 characters. The caret starts 30 characters into the first.
    await in_selected_page(`(win) => {
      const pre = win.document.createElement("pre");
      pre.textContent = ["a".repeat(60), "bb", "c".repeat(60)].join("\\n");
      win.document.body.prepend(pre);
      win.getSelection().collapse(pre.firstChild, 30);
      return true;
    }`);
    await press_keys("v");
    await poll_until("CARET in the bar", mode_is("CARET"), { timeout_ms: 8000 });
    await press_keys("V");
    await poll_until("V-LINE in the bar", mode_is("V-LINE"), { timeout_ms: 8000 });
    await press_keys("j");
    await selection_settles("j takes the short line", (now) => now.text.includes("bb") && !now.text.includes("c"));
    await press_keys("j");
    const taken = await selection_settles("j takes the third line", (now) => now.text.includes("c"));
    await press_keys("o");
    await selection_settles("o swaps the ends", (now) => now.anchor !== taken.anchor || now.focus !== taken.focus);
    await press_keys("v");
    await poll_until("VISUAL in the bar", mode_is("VISUAL"), { timeout_ms: 8000 });
    // The third line starts at offset 64 (60, the newline, bb, the newline), so column 30 there is 94. The selection runs back from there and takes that character, so its anchor sits after it, at 95.
    const reached = await selection_settles("the ends are the characters of column 30", (now) => !now.collapsed && now.anchor === 95);
    expect(reached.focus === 30, `the start moved to ${reached.focus}, not column 30`);
    await end_mode();
    await poll_until("caret browsing back to the user's value", async () => !(await caret_pref()), { timeout_ms: 5000 });
    await close_selected_tab();
  });

  await run_case("line visual mode entered from normal mode, then j o v on about:support, keeps the exact character the caret sat on, as the web does", async () => {
    const dir = config_copy();
    writeFileSync(join(dir, "keymap.d", "90-browser-module-visual-line.toml"), '[normal]\nX = "mode.set --mode=visual_line"\n');
    let tab_open = false;
    try {
      await load_config_dir(dir);
      await poll_until("the module to hold the line visual entry", async () => (await session_value(STATE_KEY))?.tree?.children?.X?.native === "mode.visual", { timeout_ms: 8000 });
      await open_tab("about:support");
      tab_open = true;
      await focus_page();
      await caret_mid_intro();
      const start = await selection();
      await press_keys("X");
      await poll_until("V-LINE in the bar", mode_is("V-LINE"), { timeout_ms: 8000 });
      await press_keys("j");
      await selection_settles("j takes a second line", (now) => !now.same_node || now.focus !== now.anchor);
      await press_keys("o");
      const at_line_end = await anchor_end();
      await press_keys("v");
      await poll_until("VISUAL in the bar", mode_is("VISUAL"), { timeout_ms: 8000 });
      const kept = await selection_settles("the selection starts on the character the caret sat on", (now) => !now.collapsed && now.focus === start.focus && now.text.startsWith("page contains"));
      const reached = await anchor_end();
      expect(reached.node !== at_line_end.node || reached.offset !== at_line_end.offset, `v after o put the anchor back on the line end ${JSON.stringify(at_line_end)}, not on the character j reached`);
      expect(kept.focus === start.focus, `v after o left the focus end at ${kept.focus}, not at ${start.focus}`);
      await end_mode();
      await poll_until("caret browsing back to the user's value", async () => !(await caret_pref()), { timeout_ms: 5000 });
      await close_selected_tab();
      tab_open = false;
    } finally {
      if (tab_open) {
        await end_mode();
        await close_selected_tab();
      }
      await load_config_dir(config_dir);
    }
  });

  await run_case(";V on about:support labels prose, and a pick starts VISUAL with the picked paragraph selected and no Enter", async () => {
    await pick_intro([";", "V"]);
    await poll_until("VISUAL in the bar", mode_is("VISUAL"), { timeout_ms: 8000 });
    await selection_settles("the paragraph selected", (now) => !now.collapsed && now.text.includes("This page contains"));
    expect(await caret_pref(), "caret browsing is off in visual mode");
    await end_mode();
    await poll_until("the pref back", async () => !(await caret_pref()), { timeout_ms: 5000 });
    await poll_until("the selection dropped", async () => (await selection()).collapsed, { timeout_ms: 3000 });
    await close_selected_tab();
  });

  await run_case(";v on about:support: a pick starts CARET with the caret at the start of the picked paragraph, and l then moves it", async () => {
    await pick_intro([";", "v"]);
    await poll_until("CARET in the bar", mode_is("CARET"), { timeout_ms: 8000 });
    const start = await selection_settles("the caret in the paragraph's text", (now) => now.collapsed && now.focus === 0 && now.after.startsWith("This pag"));
    await press_keys("l");
    await selection_settles("l moves the caret one character", (now) => now.collapsed && now.focus === start.focus + 1);
    await end_mode();
    await poll_until("caret browsing back to the user's value", async () => !(await caret_pref()), { timeout_ms: 5000 });
    await close_selected_tab();
  });

  await run_case("caret mode on about:support: h l w b 0 $ and counts move the caret, j k move by line, G and gg go to the ends and keep the caret in view, and no key scrolls as a normal key", async () => {
    await open_tab("about:support");
    await focus_page();
    await press_keys("v");
    await poll_until("CARET in the bar", mode_is("CARET"), { timeout_ms: 8000 });
    await caret_at_intro();
    const start = await selection();
    const scroll = await page_scroll();
    await press_keys("l");
    await selection_settles("l moves one character", (now) => now.collapsed && now.focus === start.focus + 1);
    await press_keys("3l");
    await selection_settles("3l moves three more", (now) => now.collapsed && now.focus === start.focus + 4);
    await press_keys("h");
    await selection_settles("h moves back one", (now) => now.focus === start.focus + 3);
    await press_keys("w");
    const word = await selection_settles("w lands on the next word's start", (now) => now.focus > start.focus + 3 && /\s/.test(now.before) && /^\w/.test(now.after));
    await press_keys("b");
    await selection_settles("b goes back to the start of the word before", (now) => now.focus < word.focus && /^\w/.test(now.after));
    await press_keys("$");
    const end = await selection_settles("$ goes to the line end", (now) => now.focus > word.focus);
    await press_keys("0");
    await selection_settles("0 goes back to the line start", (now) => now.focus < end.focus);
    await press_keys("j");
    // The first line's end and the second line's start are the same offset.
    const below = await selection_settles(`j goes down a line, past ${end.focus}`, (now) => !now.same_node || now.focus >= end.focus);
    await press_keys("k");
    await selection_settles("k comes back up", (now) => now.collapsed && (now.same_node !== below.same_node || now.focus < below.focus));
    expect((await page_scroll()) === scroll, "no move scrolled the page");
    await press_keys("G");
    await poll_until("G goes to the end and shows the caret there", async () => (await page_scroll()) > scroll && (await focus_in_view()), { timeout_ms: 3000 });
    const bottom = await page_scroll();
    // A g followed by another key drops the g, so gg still works after it.
    await press_keys("gx");
    await press_keys("gg");
    // The caret goes to the first text that shows, and the page scrolls just far enough to show it, so a margin above may stay hidden.
    await poll_until("gg goes back to the top and shows the caret there", async () => (await page_scroll()) < bottom / 2 && (await focus_in_view()), { timeout_ms: 3000 });
    expect((await bar_mode()) === "CARET", "the mode stays on through the moves");
    await end_mode();
    await poll_until("caret browsing back to the user's value", async () => !(await caret_pref()), { timeout_ms: 5000 });
    await close_selected_tab();
  });

  // Two paragraphs at the top of about:support, "one two.three" and "four, five", and the caret at `offset` in the first, for the word moves the module runs on its text window.
  const words_at_top = (offset, texts = ["one two.three", "four, five"]) =>
    in_selected_page(`(win) => {
      const box = win.document.createElement("div");
      box.id = "desertfox-words";
      for (const text of ${JSON.stringify(texts)}) box.append(Object.assign(win.document.createElement("p"), { textContent: text }));
      win.document.body.prepend(box);
      win.getSelection().collapse(box.firstChild.firstChild, ${offset});
      return true;
    }`);
  // Which paragraph holds each end of the selection, from 1, or 0 outside them, and the end's offset in it.
  const word_ends = () =>
    in_selected_page(`(win) => {
      const s = win.getSelection();
      const texts = [...win.document.getElementById("desertfox-words").children].map((p) => p.firstChild);
      const which = (node) => texts.indexOf(node) + 1;
      return { focus: [which(s.focusNode), s.focusOffset], anchor: [which(s.anchorNode), s.anchorOffset], text: s.toString() };
    }`);
  // `focus` and `anchor` are [paragraph, offset] pairs, either left out, and `also` any other test of the ends.
  const word_ends_settle = async (what, focus, anchor, also = () => true) => {
    let last;
    const same = (a, b) => a[0] === b[0] && a[1] === b[1];
    try {
      await poll_until(what, async () => {
        last = await word_ends();
        return (focus === undefined || same(last.focus, focus)) && (anchor === undefined || same(last.anchor, anchor)) && also(last);
      }, { timeout_ms: 3000 });
    } catch (error) {
      throw new Error(`${error.message}, the ends are ${JSON.stringify(last)}`);
    }
    return last;
  };

  await run_case("caret mode on about:support: W B E e ge gE and counts move the caret by the web page's word rules, over the line break and from a line's end", async () => {
    await open_tab("about:support");
    await focus_page();
    await press_keys("v");
    await poll_until("CARET in the bar", mode_is("CARET"), { timeout_ms: 8000 });
    await words_at_top(0);
    await press_keys("W");
    await word_ends_settle("W goes to two.three", [1, 4]);
    await press_keys("E");
    await word_ends_settle("E goes to the end of two.three, past the dot", [1, 12]);
    await press_keys("e");
    await word_ends_settle("e goes over the line break to the r of four", [2, 3]);
    await press_keys("ge");
    await word_ends_settle("ge goes back to the end of three", [1, 12]);
    await press_keys("gE");
    await word_ends_settle("gE goes back to the end of one", [1, 2]);
    await press_keys("B");
    await word_ends_settle("B goes to the start of one", [1, 0]);
    await press_keys("2W");
    await word_ends_settle("2W goes to four", [2, 0]);
    await press_keys("e");
    await word_ends_settle("e stops before the comma", [2, 3]);
    await press_keys("E");
    await word_ends_settle("E takes the comma", [2, 4]);
    // Firefox lets the caret rest after a line's last character, where the web page's caret is on that character.
    await in_selected_page(`(win) => { win.getSelection().collapse(win.document.getElementById("desertfox-words").firstChild.firstChild, 13); return true; }`);
    await press_keys("e");
    await word_ends_settle("e from the line's end goes to the r of four", [2, 3]);
    expect((await bar_mode()) === "CARET", "the mode stays on through the moves");
    await end_mode();
    await poll_until("caret browsing back to the user's value", async () => !(await caret_pref()), { timeout_ms: 5000 });
    await close_selected_tab();
  });

  await run_case("visual mode on about:support: e and E take the word end into the selection, and ge and gE back past the anchor keep the anchor's character", async () => {
    await open_tab("about:support");
    await focus_page();
    await press_keys("v");
    await poll_until("CARET in the bar", mode_is("CARET"), { timeout_ms: 8000 });
    await words_at_top(0);
    await press_keys("v");
    await poll_until("VISUAL in the bar", mode_is("VISUAL"), { timeout_ms: 8000 });
    await word_ends_settle("visual mode takes the o", [1, 1], [1, 0]);
    await press_keys("e");
    expect((await word_ends_settle("e takes one", [1, 3], [1, 0])).text === "one", "the selection is one");
    await press_keys("E");
    expect((await word_ends_settle("E takes two.three", [1, 13], [1, 0])).text === "one two.three", "the selection ends at three");
    await press_keys("e");
    expect((await word_ends_settle("e takes four over the line break", [2, 4], [1, 0])).text.endsWith("four"), "the selection ends at four");
    await press_keys("3ge");
    expect((await word_ends_settle("3ge gives back to the o of two", [1, 7], [1, 0])).text === "one two", "the selection is one two");
    await end_mode();
    await poll_until("NORMAL in the bar", mode_is("NORMAL"), { timeout_ms: 8000 });
    await press_keys("v");
    await poll_until("CARET in the bar", mode_is("CARET"), { timeout_ms: 8000 });
    await in_selected_page(`(win) => { win.getSelection().collapse(win.document.getElementById("desertfox-words").firstChild.firstChild, 8); return true; }`);
    await press_keys("v");
    await word_ends_settle("visual mode takes the t of three", [1, 9], [1, 8]);
    await press_keys("ge");
    expect((await word_ends_settle("ge goes back to the dot, and the t stays in", [1, 7], [1, 9])).text === ".t", "the selection is .t");
    await press_keys("gE");
    expect((await word_ends_settle("gE goes back to the end of one", [1, 2], [1, 9])).text === "e two.t", "the selection is e two.t");
    await press_keys("W");
    expect((await word_ends_settle("W goes forward to two, and the t stays in", [1, 4], [1, 9])).text === "two.t", "the selection is two.t");
    await end_mode();
    await poll_until("caret browsing back to the user's value", async () => !(await caret_pref()), { timeout_ms: 5000 });
    await close_selected_tab();
  });

  const start_visual_at = async (paragraph, offset) => {
    await in_selected_page(`(win) => { win.getSelection().collapse(win.document.getElementById("desertfox-words").children[${paragraph}].firstChild, ${offset}); return true; }`);
    await press_keys("v");
    await poll_until("VISUAL in the bar", mode_is("VISUAL"), { timeout_ms: 8000 });
  };
  // Escape takes a visual mode back to caret mode.
  const back_to_caret = async () => {
    await press_keys("-k", "Escape");
    await poll_until("CARET in the bar", mode_is("CARET"), { timeout_ms: 8000 });
  };

  // Monospace paragraphs at the top of about:support, by default "abcdefghij" and "klmnopqrst", so a column is the same offset on each. `width` in ch makes longer ones wrap.
  const columns_at_top = (lines = ["abcdefghij", "klmnopqrst"], width = undefined) =>
    in_selected_page(`(win) => {
      const box = win.document.createElement("div");
      box.id = "desertfox-words";
      Object.assign(box.style, { fontFamily: "monospace", width: ${JSON.stringify(width === undefined ? "" : `${width}ch`)} });
      for (const text of ${JSON.stringify(lines)}) box.append(Object.assign(win.document.createElement("p"), { textContent: text }));
      win.document.body.prepend(box);
      win.getSelection().collapse(box.firstChild.firstChild, 0);
      return true;
    }`);

  await run_case("visual mode on about:support: j and k keep the caret's column across the anchor, and 0 $ gg G from either side keep the anchor's character", async () => {
    await open_tab("about:support");
    await focus_page();
    await press_keys("v");
    await poll_until("CARET in the bar", mode_is("CARET"), { timeout_ms: 8000 });
    await columns_at_top();
    // [paragraph index, offset] to start v on, the keys, then the focus and anchor the selection must end on, as word_ends gives them.
    const rows = [
      ["j from c back to f crosses to m and keeps f", [0, 5], ["h", "h", "h", "j"], [2, 3], [1, 5]],
      ["k from s on from p crosses to i and keeps p", [1, 5], ["l", "l", "l", "k"], [1, 8], [2, 6]],
      ["0 back past f keeps it", [0, 5], ["l", "l", "0"], [1, 0], [1, 6]],
      ["0 from o back to p goes to k", [1, 5], ["h", "0"], [2, 0], [2, 6]],
      ["$ on past f takes j", [0, 5], ["h", "h", "$"], [1, 10], [1, 5]],
      ["$ from n on from m takes t", [1, 2], ["l", "$"], [2, 10], [2, 2]],
      ["gg back past p keeps it", [1, 5], ["l", "l", "g", "g"], [1, 0], [2, 6]],
    ];
    for (const [what, [paragraph, offset], keys, focus, anchor] of rows) {
      await start_visual_at(paragraph, offset);
      await press_keys(...keys);
      await word_ends_settle(what, focus, anchor);
      await back_to_caret();
    }
    // G goes to the page's last text and selects most of the page, so only the anchor's side is read.
    await start_visual_at(0, 5);
    await press_keys("h", "h", "G");
    await poll_until("G on past f keeps it", () => in_selected_page(`(win) => { const s = win.getSelection(); return s.anchorNode === win.document.getElementById("desertfox-words").firstChild.firstChild && s.anchorOffset === 5 && s.toString().startsWith("fghij"); }`), { timeout_ms: 3000 });
    await end_mode();
    await poll_until("caret browsing back to the user's value", async () => !(await caret_pref()), { timeout_ms: 5000 });
    await close_selected_tab();
  });

  await run_case("f t F T ; and , on about:support find the typed character in caret and visual mode, a count picks the match, and a repeated till find goes on", async () => {
    await open_tab("about:support");
    await focus_page();
    await press_keys("v");
    await poll_until("CARET in the bar", mode_is("CARET"), { timeout_ms: 8000 });
    // "one two.three" and "four, five": e at 2, 11 and 12 of the first, the f of four just after the first line's break.
    await words_at_top(0);
    await press_keys("fe");
    await word_ends_settle("f e goes to the e of one", [1, 2]);
    await press_keys("2fe");
    await word_ends_settle("2f e takes the second e after it, the last of three", [1, 12]);
    await press_keys("Fo");
    await word_ends_settle("F o goes back to the o of two", [1, 6]);
    await press_keys("tf");
    await word_ends_settle("t f stops before the f of four, on the first line's end", [1, 12]);
    await press_keys(";");
    await word_ends_settle("; steps past the f of four and stops before the f of five", [2, 5]);
    await press_keys("gg", "te");
    await word_ends_settle("t e stops before the e of one", [1, 1]);
    await press_keys(";");
    await word_ends_settle("; steps past that e to before the e of three", [1, 10]);
    await press_keys(",");
    await word_ends_settle(", goes back to after the e of one", [1, 3]);
    await press_keys("gg", "f");
    await press_keys("-k", "space");
    await word_ends_settle("f Space goes to the space after one", [1, 3]);
    await start_visual_at(0, 8);
    await press_keys("Fo");
    expect((await word_ends_settle("v F o back past the anchor keeps its t", [1, 6], [1, 9])).text === "o.t", "the selection is o.t");
    await press_keys(";");
    expect((await word_ends_settle("; goes on back to the o of one", [1, 0], [1, 9])).text === "one two.t", "the selection is one two.t");
    await end_mode();
    await poll_until("caret browsing back to the user's value", async () => !(await caret_pref()), { timeout_ms: 5000 });
    await close_selected_tab();
  });

  await run_case("^ on about:support goes to the first non-blank of an indented line or a wrapped row, in caret, visual and line visual mode, and stays on an empty line", async () => {
    // One <pre>: "  one two" at 0-8, an empty line at 10, and "three" at 14-18 after a tab and two spaces.
    const indented_at_top = () =>
      in_selected_page(`(win) => {
        const box = win.document.createElement("div");
        box.id = "desertfox-words";
        box.append(Object.assign(win.document.createElement("pre"), { textContent: "  one two\\n\\n\\t  three" }));
        win.document.body.prepend(box);
        return true;
      }`);
    const caret_at = (paragraph, offset) => in_selected_page(`(win) => { win.getSelection().collapse(win.document.getElementById("desertfox-words").children[${paragraph}].firstChild, ${offset}); return true; }`);
    const in_caret_mode = async () => {
      await press_keys("v");
      await poll_until("CARET in the bar", mode_is("CARET"), { timeout_ms: 8000 });
    };
    await open_tab("about:support");
    await focus_page();
    await in_caret_mode();
    await indented_at_top();
    for (const [what, offset, keys, focus] of [
      ["^ from two's t goes to one's o", 6, ["^"], [1, 2]],
      ["3^ from three's e goes to its t once", 17, ["3", "^"], [1, 14]],
      ["^ on the empty line stays", 10, ["^"], [1, 10]],
      ["^ on one's o, the first non-blank, stays", 2, ["^"], [1, 2]],
      ["^ on three's t stays", 14, ["^"], [1, 14]],
    ]) {
      await caret_at(0, offset);
      await press_keys(...keys);
      await word_ends_settle(what, focus, focus);
    }
    for (const [what, offset, keys, focus, anchor] of [
      ["v ^ back past the anchor keeps two's t", 6, ["^"], [1, 2], [1, 7]],
      ["v on three's e, h h, ^ grows back to its t", 17, ["h", "h", "^"], [1, 14], [1, 18]],
      ["v on the indent, l l l l, ^ stops at three's t", 12, ["l", "l", "l", "l", "^"], [1, 15], [1, 12]],
    ]) {
      await start_visual_at(0, offset);
      await press_keys(...keys);
      await word_ends_settle(what, focus, anchor);
      await back_to_caret();
    }
    await caret_at(0, 17);
    await press_keys("V");
    await poll_until("V-LINE in the bar", mode_is("V-LINE"), { timeout_ms: 8000 });
    await press_keys("^", "v");
    await poll_until("VISUAL in the bar", mode_is("VISUAL"), { timeout_ms: 8000 });
    await word_ends_settle("V ^ v selects from three's t to the e V started on", [1, 14], [1, 18]);
    await end_mode();
    await poll_until("caret browsing back to the user's value", async () => !(await caret_pref()), { timeout_ms: 5000 });
    await close_selected_tab();
    await open_tab("about:support");
    await focus_page();
    await in_caret_mode();
    // "klm nopqrstu" wraps after its space at ten columns, so its second row starts at n.
    await columns_at_top(["klm nopqrstu"], 10);
    await caret_at(0, 10);
    await press_keys("^");
    await word_ends_settle("^ from t on the second row goes to n, the row's start", [1, 4], [1, 4]);
    await start_visual_at(0, 10);
    await press_keys("^");
    await word_ends_settle("v ^ from t takes the row back to n", [1, 4], [1, 11]);
    await end_mode();
    await poll_until("caret browsing back to the user's value", async () => !(await caret_pref()), { timeout_ms: 5000 });
    await close_selected_tab();
  });

  await run_case("visual mode on about:support: $ and j stop at a soft-wrapped row's last character, k keeps the column of the next row's first, and j j come back to the column past a shorter line", async () => {
    const visual_rows = async (rows) => {
      for (const [what, [paragraph, offset], keys, focus, anchor] of rows) {
        await start_visual_at(paragraph, offset);
        await press_keys(...keys);
        await word_ends_settle(what, focus, anchor);
        await back_to_caret();
      }
    };
    await open_tab("about:support");
    await focus_page();
    await press_keys("v");
    await poll_until("CARET in the bar", mode_is("CARET"), { timeout_ms: 8000 });
    // "klm nopqrstu" wraps after its space at ten columns.
    await columns_at_top(["abcdefghij", "klm nopqrstu"], 10);
    await visual_rows([
      ["$ stops on the space at the end of the first row", [1, 0], ["$"], [2, 4], [2, 0]],
      ["j from i onto the shorter first row stops on its space", [0, 8], ["j"], [2, 4], [1, 8]],
      ["k from n, the second row's first character, goes to k", [1, 4], ["k"], [2, 0], [2, 5]],
    ]);
    await end_mode();
    await poll_until("caret browsing back to the user's value", async () => !(await caret_pref()), { timeout_ms: 5000 });
    await close_selected_tab();
    await open_tab("about:support");
    await focus_page();
    await press_keys("v");
    await poll_until("CARET in the bar", mode_is("CARET"), { timeout_ms: 8000 });
    await columns_at_top(["abcdefghij", "abc", "klmnopqrst"]);
    await visual_rows([
      ["j from f onto abc takes its c", [0, 5], ["j"], [2, 3], [1, 5]],
      ["j j from f come back to the column at p", [0, 5], ["j", "j"], [3, 6], [1, 5]],
    ]);
    await end_mode();
    await poll_until("caret browsing back to the user's value", async () => !(await caret_pref()), { timeout_ms: 5000 });
    await close_selected_tab();
  });

  await run_case("visual mode on about:support: the anchor's character stays in when j, $ or k cross it after b, h or w", async () => {
    await open_tab("about:support");
    await focus_page();
    await press_keys("v");
    await poll_until("CARET in the bar", mode_is("CARET"), { timeout_ms: 8000 });
    await words_at_top(0);
    for (const [first, what] of [["b", "v b j"], ["h", "v h j"]]) {
      await start_visual_at(0, 8);
      await press_keys(first);
      await word_ends_settle(`${what}: the move back keeps the t`, [1, 7], [1, 9]);
      await press_keys("j");
      const below = await word_ends_settle(`${what}: j goes below the anchor`, undefined, undefined, (now) => now.focus[0] === 2);
      expect(below.anchor[0] === 1 && below.anchor[1] === 8 && below.text.startsWith("three"), `${what} keeps the t of three: ${JSON.stringify(below)}`);
      await back_to_caret();
    }
    await start_visual_at(0, 8);
    await press_keys("b");
    await word_ends_settle("v b: the move back keeps the t", [1, 7], [1, 9]);
    await press_keys("$");
    expect((await word_ends_settle("v b $ keeps the t", undefined, [1, 8], (now) => now.text.startsWith("three"))).text.startsWith("three"), "the selection starts with three");
    await back_to_caret();
    await start_visual_at(1, 2);
    await press_keys("k");
    await word_ends_settle("v k goes above the anchor", undefined, undefined, (now) => now.focus[0] === 1);
    await press_keys("5w");
    expect((await word_ends_settle("5w back past the anchor keeps the u of four and not the o before it", [2, 5], [2, 2])).text === "ur,", "the selection is ur,");
    await end_mode();
    await poll_until("caret browsing back to the user's value", async () => !(await caret_pref()), { timeout_ms: 5000 });
    await close_selected_tab();
  });

  await run_case("caret mode on about:support: after $ the caret takes one h back, and l stays at the line's end", async () => {
    await open_tab("about:support");
    await focus_page();
    await press_keys("v");
    await poll_until("CARET in the bar", mode_is("CARET"), { timeout_ms: 8000 });
    await words_at_top(0);
    await press_keys("$");
    await word_ends_settle("$ goes after three", [1, 13]);
    await press_keys("l");
    await sleep(300);
    await word_ends_settle("l stays at the line's end", [1, 13]);
    await press_keys("h");
    await word_ends_settle("h goes one back, before the last e", [1, 12]);
    await end_mode();
    await poll_until("caret browsing back to the user's value", async () => !(await caret_pref()), { timeout_ms: 5000 });
    await close_selected_tab();
  });

  await run_case("w and b on about:support follow the web page's word rule in caret and visual mode, l after a move back keeps the anchor's character, and V back to v keeps both ends", async () => {
    await open_tab("about:support");
    await focus_page();
    await press_keys("v");
    await poll_until("CARET in the bar", mode_is("CARET"), { timeout_ms: 8000 });
    await words_at_top(4);
    await press_keys("w");
    await word_ends_settle("w stops at the dot of two.three", [1, 7]);
    await press_keys("2w");
    await word_ends_settle("2w goes over three and the line break to four", [2, 0]);
    await press_keys("b");
    await word_ends_settle("b goes back to three", [1, 8]);
    await press_keys("v");
    await word_ends_settle("visual mode takes the t of three", [1, 9], [1, 8]);
    await press_keys("b");
    expect((await word_ends_settle("b goes back to the dot, and the t stays in", [1, 7], [1, 9])).text === ".t", "the selection is .t");
    await press_keys("l");
    await press_keys("l");
    expect((await word_ends_settle("l l come back past the anchor and keep its t", [1, 10], [1, 8])).text === "th", "the selection is th");
    await press_keys("V");
    await poll_until("V-LINE in the bar", mode_is("V-LINE"), { timeout_ms: 8000 });
    await press_keys("v");
    await poll_until("VISUAL in the bar", mode_is("VISUAL"), { timeout_ms: 8000 });
    expect((await word_ends_settle("v keeps both end characters", [1, 10], [1, 8])).text === "th", "the selection is th again");
    await end_mode();
    await poll_until("caret browsing back to the user's value", async () => !(await caret_pref()), { timeout_ms: 5000 });
    await close_selected_tab();
  });

  await run_case("line visual mode on about:support: ge then e, and gE then W, come back to the line V started on, and o keeps the other end", async () => {
    await open_tab("about:support");
    await focus_page();
    await press_keys("v");
    await poll_until("CARET in the bar", mode_is("CARET"), { timeout_ms: 8000 });
    await words_at_top(0);
    await in_selected_page(`(win) => { win.getSelection().collapse(win.document.getElementById("desertfox-words").children[1].firstChild, 0); return true; }`);
    await press_keys("V");
    await poll_until("V-LINE in the bar", mode_is("V-LINE"), { timeout_ms: 8000 });
    const both = (now) => now.text.includes("one") && now.text.includes("four");
    const second_only = (now) => !now.text.includes("one") && now.text.includes("four, five");
    await press_keys("ge");
    await selection_settles("ge takes the line above", both);
    await press_keys("e");
    await selection_settles("e back on four's line leaves only that line", second_only);
    await press_keys("gE");
    await selection_settles("gE takes the line above", both);
    await press_keys("W");
    await selection_settles("W back to four leaves only that line", second_only);
    await press_keys("e");
    await press_keys("o");
    await press_keys("ge");
    await selection_settles("after o, ge takes the line above", both);
    await press_keys("e");
    await selection_settles("and e comes back to four's line only", second_only);
    await end_mode();
    await poll_until("caret browsing back to the user's value", async () => !(await caret_pref()), { timeout_ms: 5000 });
    await close_selected_tab();
  });

  await run_case("aw iw as is on about:support select the word or sentence at the caret, grow on repeat and with a count, and leave line visual mode for visual mode", async () => {
    await open_tab("about:support");
    await focus_page();
    // "one two. Three four.": two at 4-6, its dot at 7, Three at 9-13 and four. at 15-19.
    const at_caret = async (offset) => {
      await press_keys("v");
      await poll_until("CARET in the bar", mode_is("CARET"), { timeout_ms: 8000 });
      await in_selected_page(`(win) => { win.getSelection().collapse(win.document.getElementById("desertfox-words").firstChild.firstChild, ${offset}); return true; }`);
    };
    const leave = async () => {
      await end_mode();
      await poll_until("caret browsing back to the user's value", async () => !(await caret_pref()), { timeout_ms: 5000 });
    };
    await press_keys("v");
    await poll_until("CARET in the bar", mode_is("CARET"), { timeout_ms: 8000 });
    await words_at_top(5, ["one two. Three four.", "five six"]);
    await press_keys("v");
    await poll_until("VISUAL in the bar", mode_is("VISUAL"), { timeout_ms: 8000 });
    await press_keys("iw");
    await word_ends_settle("i w takes two", [1, 7], [1, 4], (now) => now.text === "two");
    await press_keys("iw");
    await word_ends_settle("i w again takes the dot", [1, 8], [1, 4]);
    await press_keys("aw");
    await word_ends_settle("a w takes the space and Three", [1, 14], [1, 4], (now) => now.text === "two. Three");
    await leave();
    await at_caret(1);
    await press_keys("v");
    await poll_until("VISUAL in the bar", mode_is("VISUAL"), { timeout_ms: 8000 });
    await press_keys("2as");
    await word_ends_settle("2 a s takes both sentences of the line", [1, 20], [1, 0], (now) => now.text === "one two. Three four.");
    await leave();
    await at_caret(3);
    await press_keys("v");
    await poll_until("VISUAL in the bar", mode_is("VISUAL"), { timeout_ms: 8000 });
    await press_keys("3iw");
    await word_ends_settle("3 i w from the space takes the space, two and the dot", [1, 8], [1, 3], (now) => now.text === " two.");
    await leave();
    await at_caret(10);
    await press_keys("V");
    await poll_until("V-LINE in the bar", mode_is("V-LINE"), { timeout_ms: 8000 });
    await press_keys("is");
    await poll_until("VISUAL in the bar", mode_is("VISUAL"), { timeout_ms: 8000 });
    await word_ends_settle("i s from line visual mode takes the sentence V started in", [1, 20], [1, 9], (now) => now.text === "Three four.");
    await leave();
    await close_selected_tab();
  });

  await run_case("visual mode on about:support: l and 3l grow the selection, h shrinks it, o swaps its ends so l moves the other end, and Escape drops it", async () => {
    await open_tab("about:support");
    await focus_page();
    await caret_at_intro();
    await press_keys("V");
    await poll_until("VISUAL in the bar", mode_is("VISUAL"), { timeout_ms: 8000 });
    const first = await selection_settles("visual mode selected one character", (now) => now.text.length === 1);
    await press_keys("l");
    await selection_settles("l takes one more character", (now) => now.text.length === 2);
    await press_keys("3l");
    await selection_settles("3l takes three more", (now) => now.text.length === 5);
    await press_keys("h");
    const grown = await selection_settles("h gives one back", (now) => now.text.length === 4);
    await press_keys("o");
    await selection_settles("o swaps the ends", (now) => now.text === grown.text && now.focus === first.anchor && now.anchor === grown.focus);
    // The selection starts a line, and h stays on its line as on a web page, so l shows the move.
    await press_keys("l");
    await selection_settles("a move after o moves the other end", (now) => now.text.length === 3 && grown.text.endsWith(now.text));
    await end_mode();
    await poll_until("the selection dropped", async () => (await selection()).collapsed, { timeout_ms: 3000 });
    await close_selected_tab();
  });

  await run_case("caret mode on about:support cancels x before the page sees it, and Tab still reaches the page and moves the focus", async () => {
    await open_tab("about:support");
    await focus_page();
    await press_keys("v");
    await poll_until("CARET in the bar", mode_is("CARET"), { timeout_ms: 8000 });
    // The page's own key listener writes each key it hears on the root element.
    await in_selected_page(`(win) => {
      const root = win.document.documentElement;
      root.dataset.heard = "";
      win.document.addEventListener("keydown", (event) => (root.dataset.heard += event.key + ","), true);
      return true;
    }`);
    const heard = () => in_selected_page(`(win) => win.document.documentElement.dataset.heard`);
    const focused = () => in_selected_page(`(win) => win.document.activeElement?.localName ?? null`);
    const before = await focused();
    await press_keys("x");
    await press_keys("-k", "Tab");
    await poll_until("the page heard Tab", async () => (await heard()).includes("Tab"), { timeout_ms: 3000 });
    expect(!(await heard()).includes("x"), "the page never heard x");
    await poll_until("Tab moved the focus", async () => (await focused()) !== before, { timeout_ms: 3000 });
    expect((await bar_mode()) === "CARET", "the mode stays on");
    await end_mode();
    await poll_until("caret browsing back to the user's value", async () => !(await caret_pref()), { timeout_ms: 5000 });
    await close_selected_tab();
  });

  await run_case("about:config takes caret mode: j moves the caret, and typing in the search box ends the mode", async () => {
    await open_tab("about:config");
    await focus_page();
    await show_config_rows();
    await press_keys("v");
    await poll_until("CARET in the bar", mode_is("CARET"), { timeout_ms: 8000 });
    const start = await selection();
    await press_keys("j");
    await selection_settles("j moves the caret to another line", (now) => now.collapsed && now.line_top > start.line_top);
    await in_selected_page(`(win) => { win.document.getElementById("about-config-search").focus(); return true; }`);
    await poll_until("caret browsing back to the user's value", async () => !(await caret_pref()), { timeout_ms: 5000 });
    await press_keys("x");
    await poll_until("x typed into the search box", () => in_selected_page(`(win) => win.document.getElementById("about-config-search").value.endsWith("x")`), { timeout_ms: 3000 });
    await poll_until("CARET gone from the bar", async () => (await bar_mode()) !== "CARET", { timeout_ms: 5000 });
    await close_selected_tab();
  });

  await run_case("about:config: after alt+? in caret mode and the key that closes its list, the search box takes the focus and types", async () => {
    await open_tab("about:config");
    await focus_page();
    await show_config_rows();
    await press_keys("v");
    await poll_until("CARET in the bar", mode_is("CARET"), { timeout_ms: 8000 });
    await press_keys(...ALT_QUESTION);
    await poll_until("the list", async () => ((await list_now())?.rows.length ?? 0) > 0, { timeout_ms: 3000 });
    await press_keys("j");
    await list_gone("j");
    await in_selected_page(`(win) => { win.document.getElementById("about-config-search").focus(); return true; }`);
    await poll_until("caret browsing back to the user's value", async () => !(await caret_pref()), { timeout_ms: 5000 });
    await press_keys("x");
    await poll_until("x typed into the search box", () => in_selected_page(`(win) => win.document.getElementById("about-config-search").value.endsWith("x")`), { timeout_ms: 3000 });
    await close_selected_tab();
  });

  await run_case("about:config with Show All, a page over the text window's cap: e E W B ge gE f t F T ; , and aw iw as is run on the part around the caret, and the next key follows a caret that G moved", async () => {
    await open_tab("about:config");
    await focus_page();
    await in_selected_page(`(win) => { win.document.getElementById("show-all").click(); return true; }`);
    await poll_until("thousands of rows", () => in_selected_page(`(win) => win.document.querySelectorAll("#prefs > tr").length > 3000`), { timeout_ms: 20_000 });
    // The search box has the focus, and v there would type.
    await end_mode();
    const shown = await in_selected_page(`(win) => {
      const rows = [...win.document.querySelectorAll("#prefs > tr")].filter((row) => row.getClientRects().length > 0);
      return { rows: rows.length, chars: rows.reduce((sum, row) => sum + row.textContent.replace(/\\s+/g, " ").length, 0), in_search: win.document.activeElement?.id === "about-config-search" };
    }`);
    expect(shown.rows > 3000 && shown.chars > 200_000 && !shown.in_search, `the rows still show, over the cap, and the search box lost the focus: ${JSON.stringify(shown)}`);
    // A row in the middle of the page. Its name's dots are at 7 and 12, the dash at 16 and the last character at 27.
    const NAME = "network.http.max-connections";
    const caret_in_name = (offset) =>
      in_selected_page(`(win) => {
        const th = [...win.document.querySelectorAll("#prefs > tr > th")].find((cell) => cell.textContent.trim() === ${JSON.stringify(NAME)});
        th.scrollIntoView({ block: "center" });
        const walker = win.document.createTreeWalker(th, 4);
        let left = ${offset};
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          if (left <= node.data.length) return win.getSelection().collapse(node, left), true;
          left -= node.data.length;
        }
        return false;
      }`);
    // The focus as an offset in the name, whatever text nodes its cell splits it into, or the text around it elsewhere.
    const name_place = () =>
      in_selected_page(`(win) => {
        const s = win.getSelection();
        const th = s.focusNode?.parentElement?.closest("th");
        if (th?.textContent.trim() !== ${JSON.stringify(NAME)}) return s.focusNode?.textContent?.slice(0, 40);
        const range = win.document.createRange();
        range.setStart(th, 0);
        range.setEnd(s.focusNode, s.focusOffset);
        return range.toString().length;
      }`);
    const name_settles = async (what, offset) => {
      let last;
      try {
        await poll_until(what, async () => (last = await name_place()) === offset, { timeout_ms: 5000 });
      } catch (error) {
        throw new Error(`${error.message}, the caret is at ${JSON.stringify(last)}, not ${offset}`);
      }
    };
    await caret_in_name(0);
    await press_keys("v");
    await poll_until("CARET in the bar", mode_is("CARET"), { timeout_ms: 8000 });
    for (const [from, keys, to] of [
      [0, ["e"], 6], [0, ["E"], 27], [8, ["B"], 0], [13, ["ge"], 12], [14, ["3ge"], 7], [8, ["w"], 12], [8, ["b"], 7],
      [0, ["fh"], 8], [0, ["2ft"], 9], [0, ["th"], 7], [20, ["Fk"], 6], [20, ["Tk"], 7], [0, ["ft", ";"], 9], [0, ["ft", ";", ","], 2],
    ]) {
      await caret_in_name(from);
      await press_keys(...keys);
      await name_settles(`${keys.join(" ")} from ${from}`, to);
    }
    await caret_in_name(0);
    await press_keys("W");
    await poll_until("W leaves the name", async () => typeof (await name_place()) === "string", { timeout_ms: 5000 });
    await press_keys("gE");
    await name_settles("gE goes back to its last character", 27);
    // A character that none of the 600 rows from the name on holds, put after them: a find from the name misses it, so the key read only the part around the caret, and the repeat near it finds it.
    const marker = await in_selected_page(`(win) => {
      const rows = [...win.document.querySelectorAll("#prefs > tr")];
      const at = rows.findIndex((row) => row.querySelector("th").textContent.trim() === ${JSON.stringify(NAME)});
      const text = rows.slice(at, at + 600).map((row) => row.textContent).join("");
      const marker = [..."~^|@#%QZXJ"].find((char) => !text.includes(char));
      if (marker) rows[at + 600].querySelector("th").append(marker);
      return marker ?? null;
    }`);
    expect(marker !== null, "a character that none of those rows holds");
    await caret_in_name(0);
    await press_keys(`f${marker}`, "l");
    await name_settles("the find misses the far character, and l moves from where it was", 1);
    await in_selected_page(`(win) => {
      const rows = [...win.document.querySelectorAll("#prefs > tr")];
      const at = rows.findIndex((row) => row.querySelector("th").textContent.trim() === ${JSON.stringify(NAME)});
      const near = rows[at + 590].querySelector("th");
      near.scrollIntoView({ block: "center" });
      win.getSelection().collapse(win.document.createTreeWalker(near, 4).nextNode(), 0);
      return true;
    }`);
    await press_keys(";");
    await poll_until("the repeat near the character finds it", () => in_selected_page(`(win) => { const s = win.getSelection(); return s.focusNode.data?.[s.focusOffset] === ${JSON.stringify(marker)}; }`), { timeout_ms: 5000 });
    const visual_in_name = async (offset) => {
      await end_mode();
      await poll_until("no mode in the bar", async () => !["VISUAL", "CARET"].includes(await bar_mode()), { timeout_ms: 5000 });
      await caret_in_name(offset);
      await press_keys("v", "v");
      await poll_until("VISUAL in the bar", mode_is("VISUAL"), { timeout_ms: 8000 });
    };
    for (const [keys, offset, text] of [["iw", 9, "http"], ["aw", 9, "http"], ["is", 2, NAME], ["as", 2, NAME]]) {
      await visual_in_name(offset);
      await press_keys(keys);
      await selection_settles(`${keys} selects ${text}`, (now) => now.text.trim() === text);
    }
    await visual_in_name(9);
    await press_keys("G");
    // The selection is too long to send whole.
    const reach = () => in_selected_page(`(win) => { const text = win.getSelection().toString(); return { length: text.length, start: text.slice(0, 19) }; }`);
    const reach_settles = async (what, test) => {
      let last;
      await poll_until(what, async () => test((last = await reach())), { timeout_ms: 5000 });
      return last;
    };
    const grown = await reach_settles("G takes the rest of the page", (now) => now.length > 20_000);
    await press_keys("ge", "ge");
    const shrunk = await reach_settles("ge ge gives some of it back", (now) => now.length < grown.length);
    expect(shrunk.length > 20_000 && shrunk.start === "ttp.max-connections", `the anchor stays: ${JSON.stringify({ grown, shrunk })}`);
    await end_mode();
    await poll_until("caret browsing back to the user's value", async () => !(await caret_pref()), { timeout_ms: 5000 });
    await close_selected_tab();
  });

  await run_case("y in visual mode on about:config copies the selection to the clipboard, shows Copied N characters in the bar and goes on in caret mode, and y in caret mode copies nothing", async () => {
    await open_tab("about:config");
    await focus_page();
    await show_config_rows();
    const clipboard = () => chrome(`(async () => { ${CLIPBOARD} return read_clipboard(); })()`);
    await chrome(`(async () => { Cc["@mozilla.org/widget/clipboardhelper;1"].getService(Ci.nsIClipboardHelper).copyString(${JSON.stringify(SENTINEL)}); })()`);
    await press_keys("V");
    await poll_until("VISUAL in the bar", mode_is("VISUAL"), { timeout_ms: 8000 });
    await press_keys("$");
    const picked = await selection_settles("$ grows the selection to the line end", (now) => now.text.length > 1);
    await press_keys("y");
    await poll_until("the selection on the clipboard", async () => (await clipboard()) === picked.text, { timeout_ms: 3000 });
    const notice = `Copied ${picked.text.length} characters`;
    await poll_until(`"${notice}" in the bar`, async () => (await bar_message()) === notice, { timeout_ms: 3000 });
    await poll_until("CARET in the bar", mode_is("CARET"), { timeout_ms: 5000 });
    expect((await selection()).collapsed, "the selection collapsed to a caret");
    await chrome(`(async () => { Cc["@mozilla.org/widget/clipboardhelper;1"].getService(Ci.nsIClipboardHelper).copyString(${JSON.stringify(SENTINEL)}); })()`);
    await press_keys("y");
    await press_keys("l");
    await selection_settles("l after y moves the caret", (now) => now.collapsed);
    expect((await clipboard()) === SENTINEL, "y in caret mode copied nothing");
    expect((await bar_mode()) === "CARET", "the mode stays on");
    await end_mode();
    await poll_until("caret browsing back to the user's value", async () => !(await caret_pref()), { timeout_ms: 5000 });
    await close_selected_tab();
  });

  await run_case("a field that takes the focus in caret mode on about:config ends the mode, and l types into it", async () => {
    await open_tab("about:config");
    await focus_page();
    // about:config opens with its search box focused, and v there would type.
    await end_mode();
    await press_keys("v");
    await poll_until("CARET in the bar", mode_is("CARET"), { timeout_ms: 8000 });
    await in_selected_page(`(win) => { win.document.getElementById("about-config-search").focus(); return true; }`);
    await poll_until("caret browsing back to the user's value", async () => !(await caret_pref()), { timeout_ms: 5000 });
    await press_keys("l");
    await poll_until("l typed into the search box", () => in_selected_page(`(win) => win.document.getElementById("about-config-search").value.endsWith("l")`), { timeout_ms: 3000 });
    await poll_until("CARET gone from the bar", async () => (await bar_mode()) !== "CARET", { timeout_ms: 5000 });
    await close_selected_tab();
  });

  // The config goes back in the case itself, pass or fail: the private window case after it leaves that window open until the teardown, and a reload pressed then misses the main window.
  await run_case("a remapped caret key on about:support: with j unbound and n bound to a line move, n moves the caret one line down, where the default j goes, and j moves nothing", async () => {
    // The first heading is one short line with the first table below it, so a line move lands in the table and never at a soft wrap of the same text.
    const caret_at_first_heading = () =>
      in_selected_page(`(win) => {
        const node = win.document.querySelector("h2")?.firstChild;
        if (node?.nodeType !== 3) return false;
        win.getSelection().collapse(node, 0);
        return true;
      }`);
    const where = () => in_selected_page(`(win) => { const s = win.getSelection(); return { node: s.focusNode?.textContent?.slice(0, 40) ?? null, offset: s.focusOffset }; }`);
    let mode_tab_open = false;
    const start_caret_mode = async () => {
      await open_tab("about:support");
      mode_tab_open = true;
      await focus_page();
      await press_keys("v");
      await poll_until("CARET in the bar", mode_is("CARET"), { timeout_ms: 8000 });
      expect(await caret_at_first_heading(), "about:support has a heading to start on");
      return selection();
    };
    const end_caret_mode = async () => {
      await end_mode();
      await poll_until("caret browsing back to the user's value", async () => !(await caret_pref()), { timeout_ms: 5000 });
      await close_selected_tab();
      mode_tab_open = false;
    };
    // The default j from the same place gives the line the remapped key must reach.
    const default_start = await start_caret_mode();
    await press_keys("j");
    await selection_settles("the default j goes down a line", (now) => now.collapsed && now.line_top > default_start.line_top);
    const default_below = await where();
    await end_caret_mode();

    const dir = config_copy();
    writeFileSync(join(dir, "keymap.d", "90-browser-module-visual.toml"), '[caret]\nj = ""\nn = "caret.move --unit=line"\n');
    try {
      await load_config_dir(dir);
      await poll_until("the caret table to hold n and not j", async () => {
        const rows = (await session_value(STATE_KEY))?.caret_keys?.caret ?? [];
        return rows.some((row) => row.keys.join(" ") === "n" && row.op === "line_down") && !rows.some((row) => row.keys.join(" ") === "j");
      }, { timeout_ms: 8000 });
      const start = await start_caret_mode();
      await press_keys("j");
      // Nothing to wait for: an unbound key changes nothing, so give a move the time it would take.
      await sleep(300);
      const after_j = await selection();
      expect(after_j.line_top === start.line_top && after_j.focus === start.focus, `j moved the caret: ${JSON.stringify(after_j)}`);
      await press_keys("n");
      await selection_settles("n goes down a line", (now) => now.collapsed && now.line_top > start.line_top);
      const below = await where();
      expect(JSON.stringify(below) === JSON.stringify(default_below), `n went to ${JSON.stringify(below)}, the default j to ${JSON.stringify(default_below)}`);
      expect((await bar_mode()) === "CARET", "the mode stays on");
      await end_caret_mode();
    } finally {
      if (mode_tab_open) {
        await end_mode();
        await close_selected_tab();
      }
      await load_config_dir(config_dir);
      // The next case starts only once the module has the default keys back.
      await poll_until("the caret table to hold j again", async () => ((await session_value(STATE_KEY))?.caret_keys?.caret ?? []).some((row) => row.keys.join(" ") === "j"), { timeout_ms: 8000 });
    }
  });

  await run_case("ga in visual mode on about:config asks Firefox's chatbot, which has no provider here, so the bar says so and the mode goes on in caret mode", async () => {
    await open_tab("about:config");
    await focus_page();
    await show_config_rows();
    await chrome(`(async () => { Services.prefs.setBoolPref("browser.ml.chat.enabled", true); Services.prefs.clearUserPref("browser.ml.chat.provider"); })()`);
    on_teardown(() => chrome(`(async () => Services.prefs.clearUserPref("browser.ml.chat.enabled"))()`));
    await press_keys("V");
    await poll_until("VISUAL in the bar", mode_is("VISUAL"), { timeout_ms: 8000 });
    await press_keys("$");
    await selection_settles("$ grows the selection to the line end", (now) => now.text.length > 1);
    await press_keys("ga");
    await poll_until("the refusal in the bar", async () => (await bar_message()) === "Choose a chatbot in Firefox first", { timeout_ms: 3000 });
    await poll_until("CARET in the bar", mode_is("CARET"), { timeout_ms: 5000 });
    await end_mode();
    await close_selected_tab();
  });

  await run_case("y in visual mode on about:config in a private window copies the selection to the clipboard", async () => {
    const EXTENSION_ID = "desertfox@uhs-robert";
    // The grant is the add-on manager's own switch. The restore is registered first, so a failure after the grant still puts it back.
    const set_access = (allowed) =>
      chrome(`(async () => {
        const { ExtensionPermissions } = ChromeUtils.importESModule("resource://gre/modules/ExtensionPermissions.sys.mjs");
        const { extension } = WebExtensionPolicy.getByID("${EXTENSION_ID}");
        const change = { permissions: ["internal:privateBrowsingAllowed"], origins: [] };
        await (${allowed} ? ExtensionPermissions.add("${EXTENSION_ID}", change, extension) : ExtensionPermissions.remove("${EXTENSION_ID}", change, extension));
      })()`);
    const access_before = await chrome(`(async () => WebExtensionPolicy.getByID("${EXTENSION_ID}").privateBrowsingAllowed)()`);
    on_teardown(() => set_access(access_before));
    await set_access(true);
    // Closes the private window and gives the focus back to the main one, so later cases type into it.
    on_teardown(() => close_private_windows({ focus_main: true }));
    await chrome(`(async () => {
      const w = ${W}.OpenBrowserWindow({ private: true });
      await new Promise((resolve) => Services.obs.addObserver(function seen(subject) { if (subject === w) { Services.obs.removeObserver(seen, "browser-delayed-startup-finished"); resolve(); } }, "browser-delayed-startup-finished"));
    })()`);
    await poll_until("the private window to be the newest", () => chrome(`(async () => { const { PrivateBrowsingUtils } = ChromeUtils.importESModule("resource://gre/modules/PrivateBrowsingUtils.sys.mjs"); return PrivateBrowsingUtils.isWindowPrivate(${W}); })()`), { timeout_ms: 10000 });
    // A key typed before the new window holds the keyboard focus goes to the old one.
    await poll_until("the private window to hold the focus", () => chrome(`(async () => Services.focus.activeWindow === ${W})()`), { timeout_ms: 10000 });
    await open_tab("about:config");
    await focus_page();
    await show_config_rows();
    const clipboard = () => chrome(`(async () => { ${CLIPBOARD} return read_clipboard(); })()`);
    await chrome(`(async () => { Cc["@mozilla.org/widget/clipboardhelper;1"].getService(Ci.nsIClipboardHelper).copyString(${JSON.stringify(SENTINEL)}); })()`);
    await press_keys("V");
    await poll_until("VISUAL in the private window's bar", mode_is("VISUAL"), { timeout_ms: 8000 });
    await press_keys("$");
    const picked = await selection_settles("$ grows the selection to the line end", (now) => now.text.length > 1);
    await press_keys("y");
    await poll_until("the selection on the clipboard", async () => (await clipboard()) === picked.text, { timeout_ms: 3000 });
  });
}
