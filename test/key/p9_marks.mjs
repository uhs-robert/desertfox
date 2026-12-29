// Local marks: m<a-z> sets, '<key> and the backtick jump, '' toggles with the position the last jump left, and which-key lists the page's marks.
// Global marks: m<A-Z> keeps an address, and '<A-Z> switches to the tab on it or opens it in the current tab, then scrolls.
// Quickmarks: M<key> saves the address, go<key> and gn<key> open it here and in a new tab.
// List mode: `:mark.delete ` and `:quickmark.delete ` list the keys, Tab starts list mode on them, and x deletes the marked rows, or the highlighted one.
// A private window keeps its marks apart from the normal ones, and the harness has no private window or second window helper, so only the unit tests cover those and the tab order across windows.

export const areas = ["scroll", "keys", "whichkey", "tabs", "cmdline"];

export async function run_cases({ run_case, open_page, press_keys, poll_until, events, wait_event, wait_active_tab, scroll_of, last_scroll_y, scroll_delta_by_press, expect, wait_cmdline, close_cmdline, type_in_line, read_cmdline_state, expect_no_scroll, expect_absent, barrier, badge_is, in_active_tab, in_background, which_key_delay_ms, sleep, settle_focus }) {
  const to_y = async (page_id, keys, y, what) => {
    const mark = events.length;
    await press_keys(...keys);
    // A mark keeps whole pixels and a smooth scroll can end between them.
    const near = (at) => Math.abs(at - y) <= 1;
    if (!near(last_scroll_y(page_id))) await wait_event(mark, (event) => scroll_of(page_id)(event) && near(event.y), what);
    expect(near(last_scroll_y(page_id)), `${what}: at ${last_scroll_y(page_id)}, wanted ${y}`);
  };

  const stored_y = (page_id, key) => in_background(`browser.storage.local.get("desertfox_marks").then((stored) => Object.entries(stored.desertfox_marks?.pages ?? {}).filter(([url]) => url.includes("id=${page_id}")).map(([, page]) => page.marks["${key}"]?.[1])[0])`);

  const set_mark = (key) => press_keys("m", key);

  // G scrolls smoothly, so the first report can come mid-way. The bottom is where the last report equals the page's maximum.
  const go_to_bottom = async (page_id) => {
    await press_keys("G");
    await poll_until("the page to reach the bottom", async () => {
      const last = events.filter(scroll_of(page_id)).at(-1);
      return last !== undefined && last.y > 0 && Math.abs(last.y - last.max_y) <= 1;
    });
    return last_scroll_y(page_id);
  };

  await run_case("ma, a scroll away and 'a come back, and the backtick does the same", async () => {
    await open_page("aligned", "p9m_jump", { new_tab: true });
    const bottom = await go_to_bottom("p9m_jump");
    await set_mark("a");
    await scroll_delta_by_press("p9m_jump", ["g", "g"]);
    await poll_until("the page to reach the top", async () => last_scroll_y("p9m_jump") === 0);
    await to_y("p9m_jump", ["'", "a"], bottom, "'a to return to the mark");
    await scroll_delta_by_press("p9m_jump", ["g", "g"]);
    await poll_until("the page to reach the top", async () => last_scroll_y("p9m_jump") === 0);
    await to_y("p9m_jump", ["`", "a"], bottom, "`a to return to the mark");
  });

  await run_case("a mark survives a hash change and a reload of the page", async () => {
    const bottom = last_scroll_y("p9m_jump");
    await in_active_tab(`location.hash = "other"; scrollTo(0, 0)`);
    await poll_until("the page to reach the top", async () => last_scroll_y("p9m_jump") === 0);
    await to_y("p9m_jump", ["'", "a"], bottom, "'a after a hash change");
    const mark = events.length;
    await in_active_tab(`location.reload()`);
    await wait_event(mark, (event) => event.type === "tree_read" && event.page_id === "p9m_jump", "the page to load again");
    await settle_focus();
    await poll_until("the reloaded page to sit at the top", async () => last_scroll_y("p9m_jump") === 0 || events.slice(mark).some(scroll_of("p9m_jump")));
    await to_y("p9m_jump", ["'", "a"], bottom, "'a after a reload");
  });

  await run_case("a mark in a box that left the page still jumps, in the box that scrolls now", async () => {
    await open_page("scrollbox", "p9m_box", { new_tab: true });
    const bottom = await go_to_bottom("p9m_box");
    await set_mark("b");
    // The box goes only after the mark has read it.
    await poll_until("the mark to be stored", async () => (await stored_y("p9m_box", "b")) != null);
    await in_active_tab(`document.getElementById("panel").remove(); scrollTo(0, 0)`);
    await poll_until("the page to reach the top", async () => last_scroll_y("p9m_box") === 0);
    await to_y("p9m_box", ["'", "b"], bottom, "'b to scroll the page");
  });

  await run_case("a jump during a smooth scroll ends it and lands on the mark", async () => {
    await open_page("aligned", "p9m_flight", { new_tab: true });
    await set_mark("t");
    await press_keys("G");
    await poll_until("the smooth scroll to start", async () => (await in_active_tab(`scrollY`)) > 0);
    await press_keys("'", "t");
    await poll_until("the jump to land on the top", async () => (await in_active_tab(`scrollY`)) < 1);
    await sleep(700);
    const after = await in_active_tab(`scrollY`);
    expect(after < 1, `the page moved on after the jump, to ${after}`);
  });

  await run_case("m a g g typed back to back stores the position from before gg", async () => {
    await open_page("aligned", "p9m_fast", { new_tab: true });
    const bottom = await go_to_bottom("p9m_fast");
    await press_keys("m", "a", "g", "g");
    await poll_until("the page to reach the top", async () => (await in_active_tab(`scrollY`)) < 1);
    await poll_until("the mark to be stored", async () => (await stored_y("p9m_fast", "a")) != null);
    const stored = await stored_y("p9m_fast", "a");
    expect(Math.abs(stored - bottom) <= 1, `the mark stored ${stored}, the page was at ${bottom}`);
  });

  const tab_count = () => in_background(`browser.tabs.query({}).then((tabs) => tabs.length)`);
  const global_url = (key) => in_background(`browser.storage.local.get("desertfox_marks").then((stored) => stored.desertfox_marks?.globals?.["${key}"]?.url)`);
  const close_tabs_on = (page_id) => in_background(`(async () => { for (const tab of await browser.tabs.query({})) if (tab.url.includes("id=${page_id}")) await browser.tabs.remove(tab.id); })()`);
  const tab_of = (page_id) => in_background(`browser.tabs.query({}).then((tabs) => tabs.find((tab) => tab.url.includes("id=${page_id}"))?.id)`);

  // The first tab is scrolled to the top after the mark, so the jump has to scroll it.
  await run_case("mA, then 'A from another tab switches back to the first tab without a new tab and scrolls to the mark", async () => {
    await open_page("aligned", "p9g_a", { new_tab: true });
    const bottom = await go_to_bottom("p9g_a");
    await set_mark("A");
    await poll_until("the global mark to be stored", async () => (await global_url("A")) != null);
    await scroll_delta_by_press("p9g_a", ["g", "g"]);
    await poll_until("the page to reach the top", async () => last_scroll_y("p9g_a") === 0);
    await open_page("aligned", "p9g_b", { new_tab: true });
    const tabs_before = await tab_count();
    const mark = events.length;
    await press_keys("'", "A");
    await wait_active_tab("p9g_a", "the first tab to be active after 'A");
    await wait_event(mark, (event) => scroll_of("p9g_a")(event) && Math.abs(event.y - bottom) <= 1, "the first tab to scroll to the mark");
    expect((await tab_count()) === tabs_before, "'A opened a tab");
  });

  await run_case("keys typed behind a 'A that switches away are dropped, and keys typed once the old tab is shown again run", async () => {
    // Straight back from the 'A of the case before, so this 'A also shows that the hold behind that one has ended.
    const second = await tab_of("p9g_b");
    await in_background(`browser.tabs.update(${second}, { active: true })`);
    await wait_active_tab("p9g_b", "the second tab to be active");
    await settle_focus();
    expect(last_scroll_y("p9g_b") === 0, "the second tab did not start at the top");
    // xx would close the tab left behind, which shows from any tab.
    await press_keys("'", "A", "x", "x");
    await wait_active_tab("p9g_a", "the first tab after 'A from the second");
    await sleep(700);
    expect((await tab_of("p9g_b")) === second, "the held xx closed the tab that 'A left");
    await in_background(`browser.tabs.update(${second}, { active: true })`);
    await wait_active_tab("p9g_b", "the second tab to be active again");
    await settle_focus();
    await scroll_delta_by_press("p9g_b", ["j"]);
    expect(last_scroll_y("p9g_b") > 0, "j did not scroll the old tab after 'A switched away");
  });

  await run_case("a key pressed after 'A, while the old tab is still in view, does not run there", async () => {
    const second = await tab_of("p9g_b");
    for (let round = 0; round < 5; round++) {
      await in_background(`browser.tabs.update(${second}, { active: true })`);
      await wait_active_tab("p9g_b", "the second tab to be active");
      await settle_focus();
      const before = last_scroll_y("p9g_b");
      // A press of its own, so it comes after the first one was sent. Firefox may give it to either tab.
      await press_keys("'", "A");
      await press_keys("G");
      await wait_active_tab("p9g_a", "the first tab after 'A");
      await sleep(700);
      expect(last_scroll_y("p9g_b") === before, `G scrolled the tab that 'A left, in round ${round}`);
    }
  });

  const quickmark_url = (key) => in_background(`browser.storage.local.get("desertfox_quickmarks").then((stored) => stored.desertfox_quickmarks?.["${key}"])`);

  // Escape in list mode goes back to typing first, which only changes the prompt, so the steps are pressed here.
  const close_list_line = async () => {
    for (let presses = 0; presses < 3; presses++) {
      const line = await read_cmdline_state();
      if (!line.open || !["mark: ", "quickmark: "].includes(line.prompt)) break;
      await press_keys("-k", "Escape");
      await wait_cmdline((after) => !after.open || after.prompt !== line.prompt || after.selected_tabs !== line.selected_tabs, "Escape to step back out of list mode");
    }
    await close_cmdline();
  };

  await run_case("mark list: Tab starts list mode on the marks and x deletes the highlighted mark", async () => {
    await open_page("aligned", "p9ml_page", { new_tab: true });
    await settle_focus();
    await press_keys("m", "a");
    await press_keys("m", "b");
    await poll_until("both marks to be stored", async () => (await stored_y("p9ml_page", "a")) != null && (await stored_y("p9ml_page", "b")) != null);
    try {
      await press_keys(":");
      await wait_cmdline((line) => line.ready, "the command line to open");
      await type_in_line("mark.delete ", { until: (line) => line.row_texts.length >= 2 });
      await press_keys("-k", "Tab");
      await wait_cmdline((line) => line.prompt === "mark: " && line.selected !== null && line.note.startsWith("list: mark"), "list mode on a mark row");
      await press_keys("x");
      await poll_until("x to delete the highlighted mark", async () => (await stored_y("p9ml_page", "a")) == null);
      expect((await stored_y("p9ml_page", "b")) != null, "x deleted a mark that was not highlighted");
      await wait_cmdline((line) => !line.row_texts.some((text) => text.startsWith("a")), "the deleted mark to leave the list");
    } finally {
      await close_list_line().catch((error) => console.log(`cleanup: the command line stayed open: ${error.message}`));
    }
  });

  await run_case("quickmark list: Space marks two rows and x deletes them, and the rest stays", async () => {
    await in_background(`browser.storage.local.set({ desertfox_quickmarks: { q: "https://q.test/", r: "https://r.test/", s: "https://s.test/" } })`);
    try {
      await settle_focus();
      await press_keys(":");
      await wait_cmdline((line) => line.ready, "the command line to open");
      await type_in_line("quickmark.delete ", { until: (line) => line.row_texts.length >= 3 });
      await press_keys("-k", "Tab");
      await wait_cmdline((line) => line.prompt === "quickmark: " && line.selected !== null && line.note.startsWith("list: quickmark"), "list mode on a quickmark row");
      await press_keys("-k", "space");
      await wait_cmdline((line) => line.selected_tabs === 1, "the first quickmark to be selected");
      await press_keys("-k", "space");
      await wait_cmdline((line) => line.selected_tabs === 2, "the second quickmark to be selected");
      await press_keys("x");
      await poll_until("x to delete both selected quickmarks", async () => (await quickmark_url("q")) == null && (await quickmark_url("r")) == null);
      expect((await quickmark_url("s")) === "https://s.test/", "x deleted a quickmark that was not selected");
      await wait_cmdline((line) => line.row_texts.length === 1, "the deleted quickmarks to leave the list");
    } finally {
      await in_background(`browser.storage.local.remove("desertfox_quickmarks")`);
      await close_list_line().catch((error) => console.log(`cleanup: the command line stayed open: ${error.message}`));
    }
  });
}
