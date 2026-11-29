// Macro recording on a page the browser module serves (about:preferences): qa starts the recording through the module's key path, the steps the router runs are kept, q stops it, and @a replays them.
// A key the module takes itself (J, j, a native command) reaches the macro through the module's `macro.step`, in the order typed, and a held key records once, a key the module forwards to the router (u) included.
// A replay on such a page runs its page steps (j) through the module's `macro.replay_step`, in order with the router's steps.
// While it runs, the module holds the keys typed on the page, and Escape stops it through `macro.replay_stop`.
import { module_steps } from "./browser_module_steps.mjs";

export const areas = ["keys", "tabs"];

const STATE_KEY = "desertfox_browser_module_state";
const W = `Services.wm.getMostRecentWindow("navigator:browser")`;

export async function run_cases(context) {
  const { run_case, setup, expect, poll_until, press_keys, send_keys, in_background, in_active_tab, on_teardown } = context;
  const steps = module_steps(context);
  const { chrome, in_selected_page, session_value, open_tab, focus_page, home, watch_switches, switch_count, page_scroll, close_selected_tab } = steps;

  const selected_index = () => chrome(`(async () => ${W}.gBrowser.tabContainer.selectedIndex)()`);
  const select_index = (index) => chrome(`(async () => { const w = ${W}; w.gBrowser.selectedTab = w.gBrowser.tabs[${index}]; })()`);
  const recording = () => in_background(`browser.storage.session.get("desertfox_macro_recording").then((items) => items.desertfox_macro_recording?.register ?? null)`);
  const macro_a = () => in_background(`browser.storage.local.get("desertfox_register_a").then((items) => items.desertfox_register_a ?? null)`);
  const tree_q = async () => (await session_value(STATE_KEY))?.tree?.children?.q;

  // A failed wait must not leave a recording on for the pieces after this one.
  on_teardown(() => in_background(`browser.storage.session.remove(["desertfox_macro_recording", "desertfox_private_macro_recording"])`));

  await setup("turn the module on, with the tree in its state", async () => {
    await steps.turn_on_module();
    // An older macro in register a would pass the wait for the new one.
    await in_background(`browser.storage.local.remove("desertfox_register_a")`);
    await poll_until("the state to hold the record key", async () => typeof (await tree_q()) === "object");
  });

  // Starts a recording into `register` on the selected tab and waits for the module's tree to say so.
  const start_recording = async (register) => {
    // The macro of the case before would pass the wait for this one.
    await in_background(`browser.storage.local.remove("desertfox_register_${register}")`);
    await press_keys("q", register);
    await poll_until(`the recording into ${register}`, async () => (await recording()) === register);
    await poll_until("the stop key in the state's tree", async () => (await tree_q()) === "forward");
    await poll_until("the tree to ask for the module's keys", async () => (await session_value(STATE_KEY))?.tree?.records_keys === true);
  };
  const stop_recording = async () => {
    await press_keys("q");
    await poll_until("q to end the recording", async () => (await recording()) === null);
    await poll_until("the record key back in the state's tree", async () => typeof (await tree_q()) === "object");
    // The recording ends before the register is written, so wait for the macro.
    await poll_until("the macro in register a", async () => Array.isArray(await macro_a()));
    return macro_a();
  };

  await run_case("on about:preferences: qa records gt and J in the order typed, q stops, @a replays both", async () => {
    await home("bmm_macro");
    for (const url of ["about:preferences", "about:robots", "about:robots", "about:robots"]) await open_tab(url);
    await select_index(1);
    await focus_page();
    await start_recording("a");
    // gt is forwarded to the router and J is the module's own command. Typed back to back, they must keep their order.
    await press_keys("g", "t", "J");
    await poll_until("gt and J to select tab 3", async () => (await selected_index()) === 3);
    await focus_page();
    const macro = await stop_recording();
    expect(JSON.stringify(macro.map((step) => step.id)) === JSON.stringify(["tab.goto", "tab.next"]), `the macro holds ${JSON.stringify(macro)}, not gt then J`);

    await select_index(1);
    await focus_page();
    await press_keys("@", "a");
    await poll_until("@a to replay gt and J", async () => (await selected_index()) === 3);
    await context.sleep(500);
    expect((await selected_index()) === 3, `the replay left tab ${await selected_index()}, not tab 3`);
  });

  await run_case("a scroll the module runs on about:preferences records and replays on a web page", async () => {
    await home("bmm_macro_scroll");
    await open_tab("about:preferences");
    await focus_page();
    await start_recording("a");
    await press_keys("j");
    const macro = await stop_recording();
    expect(macro[0]?.id?.startsWith("scroll."), `the macro holds ${JSON.stringify(macro)}, not the scroll`);

    await select_index(0);
    await focus_page();
    await press_keys("g", "g");
    await poll_until("the web page at the top", async () => (await in_active_tab("Math.round(scrollY)")) === 0);
    await press_keys("@", "a");
    await poll_until("@a to scroll the web page", async () => (await in_active_tab("Math.round(scrollY)")) > 0);
  });

  await run_case("on about:preferences: @a replays a scroll there through the module, then the tab switch after it", async () => {
    await home("bmm_macro_replay");
    await open_tab("about:preferences");
    await open_tab("about:robots");
    await select_index(1);
    await focus_page();
    await start_recording("a");
    await press_keys("j");
    await poll_until("j to scroll about:preferences", async () => (await page_scroll()) > 0);
    await press_keys("J");
    await poll_until("J to select tab 2", async () => (await selected_index()) === 2);
    await focus_page();
    const macro = await stop_recording();
    expect(JSON.stringify(macro.map((step) => step.id)) === JSON.stringify(["scroll.lines", "tab.next"]), `the macro holds ${JSON.stringify(macro)}, not j then J`);

    await select_index(1);
    await focus_page();
    await press_keys("g", "g");
    await poll_until("about:preferences at the top", async () => (await page_scroll()) === 0);
    await press_keys("@", "a");
    // The switch shows the replay ran through to J; the scroll check below shows j ran through the module.
    await poll_until("@a to replay j and J", async () => (await selected_index()) === 2);
    await select_index(1);
    expect((await page_scroll()) > 0, "the replayed j did not scroll about:preferences");
  });

  await run_case("on about:preferences: Escape stops a long replay, and a key typed during it does not run", async () => {
    await home("bmm_macro_stop");
    await open_tab("about:preferences");
    // The tabs a case before left shift the indices, so the case keeps the one it opened.
    const preferences = await selected_index();
    await open_tab("about:robots");
    await select_index(preferences);
    await focus_page();
    await press_keys("g", "g");
    await poll_until("about:preferences at the top", async () => (await page_scroll()) === 0);
    // j then k keeps the replay near the top: the bottom of the page loads web frames, which run DesertFox's own page code.
    await start_recording("a");
    await press_keys("j");
    await poll_until("j to scroll about:preferences", async () => (await page_scroll()) > 0);
    await press_keys("k");
    await poll_until("k to scroll back", async () => (await page_scroll()) === 0);
    const macro = await stop_recording();
    expect(JSON.stringify(macro.map((step) => step.id)) === JSON.stringify(["scroll.lines", "scroll.lines"]), `the macro holds ${JSON.stringify(macro)}, not j then k`);

    // Near the pass limit, so the replay outlasts the case's own waits.
    await press_keys("9", "9", "9", "9", "@", "a");
    await poll_until("the state to hold the replay's tab", async () => (await session_value(STATE_KEY))?.replay?.tabs?.length === 1);
    // J would select the next tab: held, it waits for the replay's end, and the stop drops it.
    await press_keys("J");
    await context.sleep(300);
    expect((await selected_index()) === preferences, `J ran during the replay and selected tab ${await selected_index()}`);
    const running = (await session_value(STATE_KEY))?.replay;
    expect(running !== undefined && running.finished === undefined, `the replay ended before Escape: ${JSON.stringify(running)}`);
    await press_keys("-k", "Escape");
    await poll_until("Escape to end the replay", async () => (await session_value(STATE_KEY))?.replay === undefined);
    const stopped_at = await page_scroll();
    await context.sleep(500);
    expect((await page_scroll()) === stopped_at, "the replay scrolled on after Escape");
    expect((await selected_index()) === preferences, `the held J ran after the stop and selected tab ${await selected_index()}`);
  });

  await run_case("on about:preferences: a key typed during a replay runs once the replay finished", async () => {
    await home("bmm_macro_finish");
    await open_tab("about:preferences");
    const preferences = await selected_index();
    await open_tab("about:robots");
    await select_index(preferences);
    await focus_page();
    // Register a holds j then k from the case before. Long enough to type into, short enough to finish.
    await press_keys("3", "0", "@", "a");
    await poll_until("the state to hold the replay's tab", async () => (await session_value(STATE_KEY))?.replay?.tabs?.length === 1);
    await press_keys("J");
    await context.sleep(200);
    expect((await selected_index()) === preferences, `J ran during the replay and selected tab ${await selected_index()}`);
    expect((await session_value(STATE_KEY))?.replay !== undefined, "the replay ended before J was typed, so the case proves nothing");
    await poll_until("the replay to finish", async () => (await session_value(STATE_KEY))?.replay === undefined, { timeout_ms: 15000 });
    await poll_until("the held J to run after the replay", async () => (await selected_index()) === preferences + 1);
    await context.sleep(300);
    expect((await selected_index()) === preferences + 1, `the held J ran more than once and selected tab ${await selected_index()}`);
  });

  await run_case("a recording started on a web page ends with q on about:preferences", async () => {
    await home("bmm_macro_web");
    await open_tab("about:preferences");
    await select_index(0);
    await focus_page();
    await press_keys("q", "b");
    await poll_until("the recording into b", async () => (await recording()) === "b");
    await select_index(1);
    await focus_page();
    await poll_until("the stop key in the state's tree", async () => (await tree_q()) === "forward");
    await press_keys("q");
    await poll_until("q on the module page to end the recording", async () => (await recording()) === null);
  });

  await run_case("on about:downloads: j j and Escape in ITEM record, and @a replays them in a new ITEM", async () => {
    await home("bmm_macro_item");
    const box_top = () =>
      chrome(`(async () => {
        for (const host of ${W}.document.documentElement.children) {
          const frame = host.openOrClosedShadowRoot && [...host.openOrClosedShadowRoot.querySelectorAll("div")].find((node) => /solid highlight/i.test(node.style.cssText));
          if (frame) return Math.round(frame.getBoundingClientRect().top);
        }
        return null;
      })()`);
    const row_top = (index) => chrome(`(async () => { const w = ${W}; const row = w.gBrowser.selectedBrowser.contentDocument.querySelectorAll("#downloadsListBox > richlistitem")[${index}]; return row ? Math.round(row.getBoxQuads({ relativeTo: w.document })[0].getBounds().top) : null; })()`);
    const box_on_row = (index) => poll_until(`the box on row ${index}`, async () => Math.abs((await box_top()) - (await row_top(index))) <= 2, { timeout_ms: 5000 });
    const rows = 4;
    await chrome(`(async () => {
      const { Downloads } = ChromeUtils.importESModule("resource://gre/modules/Downloads.sys.mjs");
      const list = await Downloads.getList(Downloads.ALL);
      Services.desertfox_key_test_downloads = [];
      for (let index = 0; index < ${rows}; index++) {
        const download = await Downloads.createDownload({ source: "http://127.0.0.1:9/desertfox-macro-" + index + ".txt", target: PathUtils.join(PathUtils.tempDir, "desertfox-macro-" + index + ".txt") });
        await list.add(download);
        Services.desertfox_key_test_downloads.push(download);
      }
    })()`);
    on_teardown(() => chrome(`(async () => { const { Downloads } = ChromeUtils.importESModule("resource://gre/modules/Downloads.sys.mjs"); const list = await Downloads.getList(Downloads.ALL); for (const download of Services.desertfox_key_test_downloads ?? []) await list.remove(download); delete Services.desertfox_key_test_downloads; })()`));
    await open_tab("about:downloads");
    await poll_until("the download rows", () => in_selected_page(`(win) => win.document.querySelectorAll("#downloadsListBox > richlistitem").length === ${rows}`), { timeout_ms: 8000 });
    await focus_page();
    const start_item = async () => {
      await press_keys("I");
      await poll_until("the item box", async () => (await box_top()) !== null, { timeout_ms: 8000 });
    };
    await start_item();
    await box_on_row(0);
    await start_recording("a");
    await press_keys("j", "j");
    await box_on_row(2);
    const moved = await stop_recording();
    expect(JSON.stringify(moved.map((step) => step.id)) === JSON.stringify(["page.item", "page.item"]), `the macro holds ${JSON.stringify(moved)}, not j j`);
    await press_keys("k", "k");
    await box_on_row(0);
    await press_keys("@", "a");
    await box_on_row(2);
    expect((await box_top()) !== null, "the replay left ITEM");

    // Escape ends ITEM, so a macro of it needs ITEM to start in.
    await start_recording("b");
    await press_keys("-k", "Escape");
    await poll_until("the box gone", async () => (await box_top()) === null, { timeout_ms: 5000 });
    await press_keys("q");
    await poll_until("q to end the recording", async () => (await recording()) === null);
    const escape_macro = () => in_background(`browser.storage.local.get("desertfox_register_b").then((items) => items.desertfox_register_b ?? null)`);
    await poll_until("the macro in register b", async () => Array.isArray(await escape_macro()));
    const escape_ids = (await escape_macro()).map((step) => step.id);
    expect(JSON.stringify(escape_ids) === JSON.stringify(["mode.escape"]), `register b holds ${JSON.stringify(escape_ids)}, not Escape`);
    await start_item();
    await press_keys("@", "b");
    await poll_until("the replayed Escape to end ITEM", async () => (await box_top()) === null, { timeout_ms: 5000 });
  });

  await run_case("a held J on about:preferences records one step", async () => {
    await home("bmm_macro_hold");
    // On a web page DesertFox's content script runs J through the router, which records every repeat, so the held key must stay on module pages: more of them than it repeats.
    const module_tabs = 12;
    await open_tab("about:preferences");
    for (let index = 1; index < module_tabs; index++) await open_tab("about:robots");
    const first = (await selected_index()) - (module_tabs - 1);
    await select_index(first);
    await focus_page();
    await start_recording("a");
    await watch_switches();
    await send_keys("-M", "shift", "-P", "J", "-s", "800", "-p", "J", "-m", "shift");
    await poll_until("the held J to repeat", async () => (await switch_count()) > 1, { timeout_ms: 3000 });
    const switches = await switch_count();
    expect(switches < module_tabs, `the held J switched ${switches} times, past the module pages`);
    await focus_page();
    const kept = await stop_recording();
    expect(kept.length === 1 && kept[0].id === "tab.next", `the held key recorded ${JSON.stringify(kept)} over ${switches} switches, not one J`);
  });

  await run_case("a held forwarded u on about:preferences records one step", async () => {
    await home("bmm_macro_hold_forward");
    // Closed tabs for u to bring back: more of them than the hold repeats.
    const closed = 12;
    for (let index = 0; index < closed; index++) {
      await open_tab("about:robots");
      await close_selected_tab();
    }
    await open_tab("about:preferences");
    await focus_page();
    const tab_count = () => chrome(`(async () => ${W}.gBrowser.tabs.length)()`);
    const before = await tab_count();
    await start_recording("a");
    await send_keys("-P", "u", "-s", "800", "-p", "u");
    await poll_until("the held u to reopen more than one tab", async () => (await tab_count()) > before + 1, { timeout_ms: 3000 });
    const reopened = (await tab_count()) - before;
    expect(reopened < closed, `the held u reopened ${reopened} tabs, all of the closed ones`);
    await focus_page();
    const kept = await stop_recording();
    expect(kept.length === 1 && kept[0].id === "tab.undo_close", `the held forwarded key recorded ${JSON.stringify(kept)} over ${reopened} reopened tabs, not one u`);
  });

  await run_case("caret and visual keys typed on about:preferences record in qa, and @a replays them in the modes on about:support", async () => {
    await home("bmm_macro_caret");
    const clipboard = () => chrome(`(async () => { const transfer = Cc["@mozilla.org/widget/transferable;1"].createInstance(Ci.nsITransferable); transfer.init(null); transfer.addDataFlavor("text/plain"); Services.clipboard.getData(transfer, Services.clipboard.kGlobalClipboard, null); const data = {}; try { transfer.getTransferData("text/plain", data); } catch (_) { return ""; } return data.value.QueryInterface(Ci.nsISupportsString).data; })()`);
    const set_clipboard = (text) => chrome(`(async () => { Cc["@mozilla.org/widget/clipboardhelper;1"].getService(Ci.nsIClipboardHelper).copyString(${JSON.stringify(text)}); })()`);
    const caret_pref = () => chrome(`(async () => Services.prefs.getBoolPref("accessibility.browsewithcaret", false))()`);
    await open_tab("about:preferences");
    await focus_page();
    // The search box takes the focus as the page opens, and a key there types.
    await press_keys("-k", "Escape");
    // Visual mode starts only on text: the caret goes into the first visible run of words, as a click there would.
    const doc_text_caret = (pattern) => in_selected_page(`(win) => { const walker = win.document.createTreeWalker(win.document.body, 4); for (let node = walker.nextNode(); node; node = walker.nextNode()) { if (${pattern}.test(node.data) && node.parentElement?.checkVisibility()) { win.getSelection().collapse(node, node.data.search(/\\S/)); return true; } } return false; }`);
    await poll_until("the caret in text on about:preferences", () => doc_text_caret("/\\S.{12}/"), { timeout_ms: 5000 });
    await start_recording("a");
    // v starts caret mode (a normal key), the second v starts visual mode, l l l extend, y copies and goes on in caret mode, Escape ends it.
    await press_keys("v", "v", "l", "l", "l", "y");
    await press_keys("-k", "Escape");
    await poll_until("caret browsing back to the user's value", async () => !(await caret_pref()), { timeout_ms: 5000 });
    const macro = await stop_recording();
    const ids = macro.map((step) => step.id).join(" ");
    expect(ids === "mode.set mode.set caret.move caret.move caret.move visual.act mode.escape", `the macro holds ${JSON.stringify(macro)}`);

    await open_tab("about:support");
    await focus_page();
    await poll_until("the caret at the intro on about:support", () => doc_text_caret("/^\\s*This page contains/"), { timeout_ms: 5000 });
    await set_clipboard("macro-sentinel");
    await press_keys("@", "a");
    await poll_until("the replayed y to copy the selection", async () => (await clipboard()) !== "macro-sentinel", { timeout_ms: 8000 });
    const copied = await clipboard();
    expect(copied.length >= 4 && /^This/.test(copied), `the replay copied ${JSON.stringify(copied)}, not the text under the caret`);
    await poll_until("the replayed Escape to give the pref back", async () => !(await caret_pref()), { timeout_ms: 5000 });
  });
  await run_case("f a, ; and f Space typed in caret mode on about:support record with their characters in qa, and @a replays them to the same place", async () => {
    await home("bmm_macro_find");
    const caret_pref = () => chrome(`(async () => Services.prefs.getBoolPref("accessibility.browsewithcaret", false))()`);
    // "This page contains": the caret on its T, and where it is now counted from there.
    const intro_caret = () => in_selected_page(`(win) => { const walker = win.document.createTreeWalker(win.document.body, 4); for (let node = walker.nextNode(); node; node = walker.nextNode()) { if (/^\\s*This page contains/.test(node.data) && node.parentElement?.checkVisibility()) { win.getSelection().collapse(node, node.data.search(/\\S/)); return true; } } return false; }`);
    const from_intro = () => in_selected_page(`(win) => { const s = win.getSelection(); return /^\\s*This page contains/.test(s.focusNode?.data ?? "") ? s.focusOffset - s.focusNode.data.search(/\\S/) : -1; }`);
    await open_tab("about:support");
    await focus_page();
    await poll_until("the caret at the intro on about:support", intro_caret, { timeout_ms: 5000 });
    await start_recording("a");
    // v starts caret mode, f a goes to the a of page (6), ; to the a of contains (14), f Space to the space after it (18).
    await press_keys("v", "f", "a", ";", "f");
    await press_keys("-k", "space");
    await poll_until("the typed keys to land after contains", async () => (await from_intro()) === 18, { timeout_ms: 5000 });
    await press_keys("-k", "Escape");
    await poll_until("caret browsing back to the user's value", async () => !(await caret_pref()), { timeout_ms: 5000 });
    const macro = await stop_recording();
    const kept = macro.map((step) => `${step.id}${step.args?.char === undefined ? "" : `:${step.args.char}`}`).join(" ");
    expect(kept === "mode.set caret.find:a caret.move caret.find:  mode.escape", `the macro holds ${JSON.stringify(macro)}`);
    await poll_until("the caret back at the intro", intro_caret, { timeout_ms: 5000 });
    await press_keys("@", "a");
    await poll_until("the replay to land after contains", async () => (await from_intro()) === 18, { timeout_ms: 8000 });
    await poll_until("the replayed Escape to give the pref back", async () => !(await caret_pref()), { timeout_ms: 5000 });
  });

  await run_case("v v i w y typed on about:support record the text object in qa, and @a replays it to copy the same word", async () => {
    await home("bmm_macro_object");
    const caret_pref = () => chrome(`(async () => Services.prefs.getBoolPref("accessibility.browsewithcaret", false))()`);
    const clipboard = () => chrome(`(async () => { const transfer = Cc["@mozilla.org/widget/transferable;1"].createInstance(Ci.nsITransferable); transfer.init(null); transfer.addDataFlavor("text/plain"); Services.clipboard.getData(transfer, Services.clipboard.kGlobalClipboard, null); const data = {}; try { transfer.getTransferData("text/plain", data); } catch (_) { return ""; } return data.value.QueryInterface(Ci.nsISupportsString).data; })()`);
    const set_clipboard = (text) => chrome(`(async () => { Cc["@mozilla.org/widget/clipboardhelper;1"].getService(Ci.nsIClipboardHelper).copyString(${JSON.stringify(text)}); })()`);
    // The caret on the a of "This page contains", so i w takes page.
    const intro_caret = () => in_selected_page(`(win) => { const walker = win.document.createTreeWalker(win.document.body, 4); for (let node = walker.nextNode(); node; node = walker.nextNode()) { if (/^\\s*This page contains/.test(node.data) && node.parentElement?.checkVisibility()) { win.getSelection().collapse(node, node.data.search(/\\S/) + 6); return true; } } return false; }`);
    await open_tab("about:support");
    await focus_page();
    await poll_until("the caret at the intro on about:support", intro_caret, { timeout_ms: 5000 });
    await start_recording("a");
    await set_clipboard("macro-sentinel");
    await press_keys("v", "v", "i", "w", "y");
    await poll_until("y to copy the word i w took", async () => (await clipboard()) === "page", { timeout_ms: 5000 });
    await press_keys("-k", "Escape");
    await poll_until("caret browsing back to the user's value", async () => !(await caret_pref()), { timeout_ms: 5000 });
    const macro = await stop_recording();
    const kept = macro.map((step) => `${step.id}${step.args?.object === undefined ? "" : `:${step.args.object}:${step.args.scope}`}`).join(" ");
    expect(kept === "mode.set mode.set visual.object:word:inner visual.act mode.escape", `the macro holds ${JSON.stringify(macro)}`);
    await poll_until("the caret back at the intro", intro_caret, { timeout_ms: 5000 });
    await set_clipboard("macro-sentinel");
    await press_keys("@", "a");
    await poll_until("the replayed i w y to copy page", async () => (await clipboard()) === "page", { timeout_ms: 8000 });
    await poll_until("the replayed Escape to give the pref back", async () => !(await caret_pref()), { timeout_ms: 5000 });
  });
}
