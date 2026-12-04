// M in the command line's tab list: SPACE marks tabs, j and k move the highlight to the destination, M drops the marks there. Each case checks the real order of the tabs in Firefox, where hidden tabs, the pinned boundary, split views and a second window decide the index.
import { evaluate_in_background, evaluate_in_chrome } from "./rdp.mjs";

export const areas = ["cmdline", "tabs"];

const MAIN_IDS = ["pm_a", "pm_b", "pm_c", "pm_d", "pm_e", "pm_f"];
const OTHER_IDS = ["pm_g", "pm_h"];

export async function run_cases({ rdp, extension_id, run_case, setup, expect, poll_until, press_keys, open_page, settle_focus, close_cmdline, wait_cmdline, type_in_line, run_line, sleep, events, wait_event, url_of, on_teardown }) {
  const background = (code) => evaluate_in_background(rdp, extension_id, code);
  let main_window_id;
  let other_window_id;

  // The page ids of a window's tabs in strip order, each with `!` when hidden, `^` when pinned and `=n` when in split view n.
  const strip = (window_id) =>
    background(`browser.tabs.query({ windowId: ${window_id} }).then((tabs) => tabs.sort((a, b) => a.index - b.index).map((tab) => (/id=(pm_\\w)/.exec(tab.url) ?? [])[1] ? /id=(pm_\\w)/.exec(tab.url)[1] + (tab.hidden ? "!" : "") + (tab.pinned ? "^" : "") + (tab.splitViewId > 0 ? "=" + tab.splitViewId : "") : null).filter(Boolean).join(" "))`);
  const reaches = (window_id, wanted) =>
    poll_until(`window ${window_id} to hold ${wanted}`, async () => (await strip(window_id)) === wanted, { timeout_ms: 5000 }).catch(async (error) => {
      throw new Error(`${error.message}: it holds ${await strip(window_id)}`);
    });
  const without_split_ids = (text) => text.replace(/=\d+/g, "=");

  // Every test tab back in its own window, unpinned, shown and in the base order at the end of the strip. A split view stays whole, because a move of one tab moves the pair.
  async function reset() {
    await background(`(async () => {
      const by_page = async (id) => (await browser.tabs.query({})).find((tab) => tab.url.includes("id=" + id));
      const homes = ${JSON.stringify(MAIN_IDS.map((id) => [id, "main"]))};
      for (const [id] of homes) {
        const tab = await by_page(id);
        if (tab.pinned) await browser.tabs.update(tab.id, { pinned: false });
        if (tab.hidden) await browser.tabs.show([tab.id]);
      }
      for (const [id] of homes) await browser.tabs.move((await by_page(id)).id, { windowId: ${main_window_id}, index: -1 });
    })()`);
  }

  const rows_of = (line) => line.row_texts.map((text) => (/id=(pm_\w)/.exec(text) ?? [])[1]);
  async function open_list(row_count = MAIN_IDS.length) {
    await settle_focus();
    await press_keys("T");
    await wait_cmdline((line) => line.open && line.focused, "the tab list to open");
    const line = await type_in_line("pm_", { until: (state) => rows_of(state).filter(Boolean).length >= row_count, what: "the rows of the test tabs" });
    return line;
  }
  async function enter_list_mode() {
    await press_keys("-k", "Tab");
    return wait_cmdline((line) => line.prompt === "tab: " && line.selected !== null, "list mode on a row");
  }
  const selected_id = (line) => rows_of(line)[Number(line.selected)];
  // The highlight moves one row at a time with j and k and waits for each step.
  async function highlight(page_id) {
    let line = await wait_cmdline((state) => state.selected !== null, "a highlighted row");
    for (let step = 0; step < 16 && selected_id(line) !== page_id; step++) {
      const target = rows_of(line).indexOf(page_id);
      expect(target >= 0, `no row for ${page_id}: ${JSON.stringify(rows_of(line))}`);
      const before = line.selected;
      await press_keys(target > Number(before) ? "j" : "k");
      line = await wait_cmdline((state) => state.selected !== before, `the highlight to leave row ${before}`);
    }
    expect(selected_id(line) === page_id, `the highlight is on ${selected_id(line)}, not ${page_id}`);
  }
  async function mark(...page_ids) {
    for (const page_id of page_ids) {
      await highlight(page_id);
      const before = (await wait_cmdline((state) => state.selected !== null, "a row")).selected_tabs;
      await press_keys("-k", "space");
      await wait_cmdline((state) => state.selected_tabs === before + 1, `the mark of ${page_id}`);
    }
  }
  // Marks `marked`, moves the highlight to `destination` and presses M.
  async function drop(marked, destination, row_count) {
    await open_list(row_count);
    await enter_list_mode();
    await mark(...marked);
    await highlight(destination);
    await press_keys("M");
  }
  // The first Escape leaves list mode and only changes the prompt, so the shared close helper would wait for more.
  async function leave_line() {
    for (let presses = 0; presses < 3 && (await wait_cmdline(() => true, "the line")).prompt === "tab: "; presses++) {
      await press_keys("-k", "Escape");
      await wait_cmdline(() => true, "the line").then(() => sleep(200));
    }
    await wait_cmdline((line) => line.prompt !== "tab: ", "Escape to leave list mode");
    await close_cmdline();
  }
  const cursor_lands_on = (page_id) => wait_cmdline((line) => selected_id(line) === page_id && line.selected_tabs === 0, `the highlight on ${page_id} with no marks`);

  await setup("open the test tabs", async () => {
    main_window_id = await background(`browser.windows.getLastFocused().then((win) => win.id)`);
    for (const id of MAIN_IDS) await open_page("page", id, { new_tab: true });
  });
  on_teardown(async () => {
    if (other_window_id !== undefined) await background(`browser.windows.remove(${other_window_id}).catch(() => {})`);
  });
  // The place the base order starts at is not zero: the harness tab and the test tabs of earlier pieces come first, so the cases read only the test pages.
  const base = MAIN_IDS.join(" ");
  const activate_first = async () => {
    await background(`browser.tabs.query({ windowId: ${main_window_id} }).then((tabs) => browser.tabs.update(tabs.find((tab) => tab.url.includes("id=pm_a")).id, { active: true }))`);
    await settle_focus({ keys_page_id: "pm_a" });
  };

  await run_case("M drops marks that sit below the highlight above it, and the highlight goes to the first moved tab", async () => {
    await reset();
    await activate_first();
    await reaches(main_window_id, base);
    await drop(["pm_d", "pm_e"], "pm_b");
    await reaches(main_window_id, "pm_a pm_d pm_e pm_b pm_c pm_f");
    await cursor_lands_on("pm_d");
    await leave_line();
  });

  await run_case("M drops marks that sit above the highlight below it", async () => {
    await reset();
    await activate_first();
    await drop(["pm_b", "pm_c"], "pm_e");
    await reaches(main_window_id, "pm_a pm_d pm_e pm_b pm_c pm_f");
    await cursor_lands_on("pm_b");
    await leave_line();
  });

  await run_case("M with the highlighted row marked gathers the marks into one block at its place", async () => {
    await reset();
    await activate_first();
    await drop(["pm_b", "pm_d"], "pm_d");
    await reaches(main_window_id, "pm_a pm_c pm_b pm_d pm_e pm_f");
    await cursor_lands_on("pm_b");
    await leave_line();
  });

  await run_case("a visual range turns into marks on its toggle key, and Escape ends a range the same way, then clears the marks", async () => {
    await reset();
    await activate_first();
    await open_list();
    await enter_list_mode();
    await highlight("pm_b");
    await press_keys("v");
    await press_keys("j");
    await press_keys("j");
    await wait_cmdline((line) => line.selected_tabs === 3, "the range to mark three rows");
    await press_keys("v");
    await highlight("pm_f");
    await wait_cmdline((line) => line.selected_tabs === 3, "the marks to stay after the range ends");
    await press_keys("M");
    await reaches(main_window_id, "pm_a pm_e pm_f pm_b pm_c pm_d");
    await cursor_lands_on("pm_b");
    await press_keys("v");
    await press_keys("j");
    await wait_cmdline((line) => line.selected_tabs === 2, "a new range to mark two rows");
    await press_keys("-k", "Escape");
    await wait_cmdline((line) => line.selected_tabs === 2 && line.prompt === "tab: " && !line.note.includes("range"), "Escape to end the range and keep its marks");
    await press_keys("-k", "Escape");
    await wait_cmdline((line) => line.selected_tabs === 0 && line.prompt === "tab: ", "the second Escape to clear the marks and stay in list mode");
    await leave_line();
  });

  await run_case("M with no marks shows a note and moves nothing", async () => {
    await reset();
    await activate_first();
    await open_list();
    await enter_list_mode();
    await press_keys("M");
    await wait_cmdline((line) => /mark tab rows first/.test(line.note), "the note about marking rows");
    await reaches(main_window_id, base);
    await leave_line();
  });

  await run_case("the place counts a hidden tab between the marks and the destination", async () => {
    await reset();
    await activate_first();
    await background(`browser.tabs.query({ windowId: ${main_window_id} }).then((tabs) => browser.tabs.hide([tabs.find((tab) => tab.url.includes("id=pm_c")).id]))`);
    await reaches(main_window_id, "pm_a pm_b pm_c! pm_d pm_e pm_f");
    await drop(["pm_a"], "pm_d", 5);
    await reaches(main_window_id, "pm_b pm_c! pm_d pm_a pm_e pm_f");
    await cursor_lands_on("pm_a");
    await leave_line();
    await reset();
    await drop(["pm_f"], "pm_b");
    await reaches(main_window_id, "pm_a pm_f pm_b pm_c pm_d pm_e");
    await leave_line();
  });

  await run_case("an unpinned tab stays behind the pinned tabs, and a pinned tab stays among them", async () => {
    await reset();
    await activate_first();
    await background(`browser.tabs.query({ windowId: ${main_window_id} }).then((tabs) => browser.tabs.update(tabs.find((tab) => tab.url.includes("id=pm_a")).id, { pinned: true }))`);
    await reaches(main_window_id, "pm_a^ pm_b pm_c pm_d pm_e pm_f");
    await drop(["pm_e"], "pm_a");
    await reaches(main_window_id, "pm_a^ pm_e pm_b pm_c pm_d pm_f");
    await leave_line();
    await reset();
    await background(`browser.tabs.query({ windowId: ${main_window_id} }).then((tabs) => browser.tabs.update(tabs.find((tab) => tab.url.includes("id=pm_a")).id, { pinned: true }))`);
    await drop(["pm_a"], "pm_f");
    await reaches(main_window_id, "pm_a^ pm_b pm_c pm_d pm_e pm_f");
    await leave_line();
  });

  await run_case("a split view moves whole and a drop beside it lands outside the pair", async () => {
    await reset();
    await evaluate_in_chrome(rdp, `(() => { const g = Services.wm.getMostRecentWindow("navigator:browser").gBrowser; const pick = (id) => g.tabs.find((tab) => tab.linkedBrowser.currentURI.spec.includes("id=" + id)); g.addTabSplitView([pick("pm_c"), pick("pm_d")]); })()`);
    await poll_until("the two tabs to share a split view", async () => /pm_c=\d+ pm_d=\d+/.test(await strip(main_window_id)));
    await reset();
    await activate_first();
    const before = without_split_ids(await strip(main_window_id));
    expect(/pm_c= pm_d=/.test(before), `the pair is whole: ${before}`);
    await drop(["pm_c"], "pm_f");
    await poll_until("the pair to land after pm_f", async () => /pm_f pm_c= pm_d=$/.test(without_split_ids(await strip(main_window_id))));
    await leave_line();
    await drop(["pm_a"], "pm_d");
    await poll_until("pm_a to land after the pair", async () => /pm_c= pm_d= pm_a/.test(without_split_ids(await strip(main_window_id))));
    await leave_line();
  });

  await run_case("tabs of another window drop into the destination's window", async () => {
    await reset();
    await run_line(":set -t completion_all_windows true");
    const mark_at = events.length;
    const opened = await background(`browser.windows.create({ url: ${JSON.stringify(url_of("page", OTHER_IDS[0]))} }).then((win) => ({ tab_id: win.tabs[0].id, window_id: win.id }))`);
    other_window_id = opened.window_id;
    await wait_event(mark_at, (event) => event.type === "tree_read" && event.page_id === OTHER_IDS[0], "content script ready on the second window", 8000);
    await settle_focus({ tab_id: opened.tab_id, keys_page_id: OTHER_IDS[0] });
    await background(`browser.tabs.create({ windowId: ${other_window_id}, url: ${JSON.stringify(url_of("page", OTHER_IDS[1]))}, active: false })`);
    await poll_until("the second window to hold both pages", async () => (await strip(other_window_id)) === "pm_g pm_h");
    // The marks sit in another window, so they are below the highlight in the list and land before it.
    await drop(["pm_b", "pm_e"], "pm_g", 8);
    await poll_until("the marked tabs to land before pm_g", async () => without_split_ids(await strip(other_window_id)) === "pm_b pm_e pm_g pm_h");
    await poll_until("the main window to keep the rest", async () => without_split_ids(await strip(main_window_id)) === "pm_a pm_c= pm_d= pm_f");
    await cursor_lands_on("pm_b");
    await leave_line();
    await reset();
    await background(`browser.windows.remove(${other_window_id})`);
    other_window_id = undefined;
    await poll_until("the main window to hold every page again", async () => without_split_ids(await strip(main_window_id)) === "pm_a pm_b pm_c= pm_d= pm_e pm_f");
  });
}
