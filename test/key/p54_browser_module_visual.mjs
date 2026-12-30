// Caret and visual mode on a parent-process about: page through the browser module, on the page's real text and layout: the mode's key list on alt+?, caret motion, line visual mode, a visual mode's column and anchor, ^ and the keys at a soft-wrapped row, the about:config search box, and y in visual mode in a private window.
// The modes' keys, copy, remapping and the over-the-cap text window are covered by test/browser_module/visual.test.ts.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { module_steps, panel_steps } from "./browser_module_steps.mjs";

export const areas = ["ui", "keys"];

const CARET_PREF = "accessibility.browsewithcaret";
const SENTINEL = "desertfox-visual-sentinel";
const CLIPBOARD = `const read_clipboard = () => { const transfer = Cc["@mozilla.org/widget/transferable;1"].createInstance(Ci.nsITransferable); transfer.init(null); transfer.addDataFlavor("text/plain"); Services.clipboard.getData(transfer, Services.clipboard.kGlobalClipboard, null); const data = {}; try { transfer.getTransferData("text/plain", data); } catch (_) { return ""; } return data.value.QueryInterface(Ci.nsISupportsString).data; };`;
const W = `Services.wm.getMostRecentWindow("navigator:browser")`;
const STATE_KEY = "desertfox_browser_module_state";

export async function run_cases(context) {
  const { run_case, setup, poll_until, press_keys, on_teardown, run_line, expect, sleep, config_copy, config_dir, load_config_dir } = context;
  const steps = module_steps(context);
  const panel = panel_steps(context, steps);
  const { chrome, close_private_windows, open_tab, focus_page, close_selected_tab, in_selected_page, page_scroll, session_value } = steps;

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

  await setup("turn the module on and the bar", async () => {
    await steps.turn_on_module();
    await run_line(":set browser_bar true");
    on_teardown(async () => {
      await steps.wait_main_window_focus();
      await run_line(":unset browser_bar");
    });
  });

  // Alt-? in each mode, with the list read from its closed shadow root.
  const LIST_NOW = `(async () => {
    const root = [...${W}.document.documentElement.children].find((child) => child.className === "desertfox-whichkey-host")?.openOrClosedShadowRoot;
    return root ? { title: root.querySelector(".chip")?.textContent ?? "", rows: [...root.querySelectorAll(".row")].map((row) => row.textContent) } : null;
  })()`;
  const list_now = () => chrome(LIST_NOW);
  const list_gone = (what) => poll_until(`the list to go: ${what}`, async () => (await list_now()) === null, { timeout_ms: 3000 });
  const ALT_QUESTION = ["-M", "alt", "?", "-m", "alt"];
  await run_case("alt+? in caret mode on about:support lists the mode's keys, j closes the list and moves, and Escape closes it and ends caret mode or takes a visual mode to caret mode", async () => {
    const [mode, keys, label] = ["caret", ["v"], "CARET"];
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
    await poll_until("the mode to end", async () => (await bar_mode()) === "NORMAL", { timeout_ms: 5000 });
    await poll_until("the pref back", async () => !(await caret_pref()));
    await close_selected_tab();
  });
  await run_case("v and gV over a drag on about:support start visual mode on it", async () => {
    await open_tab("about:support");
    await focus_page();
    const drag_intro = () =>
      in_selected_page(`(win) => {
        const node = [...win.document.querySelectorAll("p, div")].map((element) => element.firstChild).find((child) => child?.nodeType === 3 && /^\\s*This page contains/.test(child.data));
        const start = node.data.search(/\\S/);
        win.getSelection().setBaseAndExtent(node, start, node, start + 9);
        return true;
      }`);
    for (const keys of [["v"], ["g", "V"]]) {
      await drag_intro();
      const dragged = await selection();
      await press_keys(...keys);
      await poll_until(`VISUAL in the bar after ${keys.join("")}`, mode_is("VISUAL"), { timeout_ms: 8000 });
      const kept = await selection();
      expect(kept.text === dragged.text && dragged.text.length === 9, `${keys.join("")} changed the selection from ${JSON.stringify(dragged.text)} to ${JSON.stringify(kept.text)}`);
      await end_mode();
    }
    await close_selected_tab();
  });
  // The module's own command line panel opens over about: pages, so the harness's page line helper does not see it.
  const type_mode_line = async (mode) => {
    await press_keys(":");
    await panel.wait_open(":");
    await panel.type_in_line(`mode ${mode}`);
    await press_keys("-k", "Return");
    await poll_until("Enter to close the panel", async () => (await panel.state()).state === "none", { timeout_ms: 5000 });
  };
  await run_case("a typed :mode caret, :mode visual and :mode visual_line on about:support start that mode, and a typed :mode item stays refused", async () => {
    await open_tab("about:support");
    await focus_page();
    for (const [mode, label] of [["caret", "CARET"], ["visual", "VISUAL"], ["visual_line", "V-LINE"]]) {
      await type_mode_line(mode);
      await poll_until(`${label} in the bar after :mode ${mode}`, mode_is(label), { timeout_ms: 8000 });
      await end_mode();
      await poll_until("the mode to end", mode_is("NORMAL"), { timeout_ms: 5000 });
    }
    await type_mode_line("item");
    // The refusal shows in the bar's message slot, and no mode starts.
    await sleep(500);
    expect((await bar_mode()) === "NORMAL" && !(await caret_pref()), ":mode item started a mode on about:support");
    await close_selected_tab();
  });
  await run_case("a typed :mode.insert on about:support starts insert mode and Escape ends it", async () => {
    await open_tab("about:support");
    await focus_page();
    await press_keys(":");
    await panel.wait_open(":");
    await panel.type_in_line("mode.insert");
    await press_keys("-k", "Return");
    await poll_until("Enter to close the panel", async () => (await panel.state()).state === "none", { timeout_ms: 5000 });
    await poll_until("INSERT in the bar after :mode.insert", mode_is("INSERT"), { timeout_ms: 8000 });
    await press_keys("-k", "Escape");
    await poll_until("the mode to end", mode_is("NORMAL"), { timeout_ms: 5000 });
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
