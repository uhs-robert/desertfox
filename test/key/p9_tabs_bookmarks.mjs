// Key test cases of piece P3 PR E (tab and bookmark completion). run.mjs calls run_cases with its helpers.
// The list sits in the extension-origin iframe, so the cases drive it with keys and check what the commands did.
import { evaluate_in_background } from "./rdp.mjs";

const CTRL = (key) => ["-M", "ctrl", key, "-m", "ctrl"];
const ALT = (key) => ["-M", "alt", key, "-m", "alt"];

export const areas = ["cmdline", "tabs"];

export async function run_cases({ rdp, extension_id, run_case, send_keys, sleep, press_keys, open_page, wait_event, wait_cmdline, close_cmdline, close_tabs_with, poll_until, settle_focus, events, expect, url_of, take_shot, type_in_line, complete_in_line, wait_active_tab }) {
  const background = (code) => evaluate_in_background(rdp, extension_id, code);
  // Opens the line on a page that has the keys. The tab before may have been switched or closed by the case before.
  const open_line = async () => {
    await settle_focus();
    await press_keys(":");
    await wait_cmdline((line) => line.ready, "the command line to open");
  };
  // Creates tabs in the background and waits until their content scripts have read them, so the list has them with their titles.
  const create_tabs = async (page_ids) => {
    const mark = events.length;
    const ids = await background(`(async () => {
      const ids = [];
      for (const url of ${JSON.stringify(page_ids.map((page_id) => url_of("page", page_id)))}) ids.push((await browser.tabs.create({ url, active: false })).id);
      return ids;
    })()`);
    for (const page_id of page_ids) await wait_event(mark, (event) => event.type === "tree_read" && event.page_id === page_id, `the content script on ${page_id}`);
    return ids;
  };
  const shows_row = (text) => (line) => line.row_texts.some((row) => row.includes(text));
  // The list draws a status flag on a row once the tab model patch has arrived, so a flag shows that the effect of a key reached the list.
  const row_has_flag = (text, flag) => (line) => line.row_texts.some((row, index) => row.includes(text) && line.row_flags[index].includes(flag));

  await open_page("page", "p9e_one", { new_tab: true });
  await open_page("page", "p9e_two", { new_tab: true });
  await open_page("page", "p9e_three", { new_tab: true });

  await run_case("tab, a typed name, Tab and Enter switch to that tab", async () => {
    await open_line();
    await type_in_line("tab p9e_one", { until: shows_row("p9e_one") });
    await complete_in_line();
    await press_keys("-k", "Return");
    await wait_active_tab("p9e_one", "tab p9e_one after the pick");
  });

  await run_case("bookmark -t lists the bookmarks, and a pick opens it in a new tab", async () => {
    await background(`browser.bookmarks.create({ title: "P9e Zeta bookmark", url: ${JSON.stringify(url_of("page", "p9e_mark"))} })`);
    await open_line();
    const mark = events.length;
    await type_in_line("bookmark -t zeta", { until: shows_row("Zeta bookmark") });
    await complete_in_line();
    await press_keys("-k", "Return");
    await wait_event(mark, (event) => event.type === "tree_read" && event.page_id === "p9e_mark", "the bookmarked page in a new tab");
    await close_tabs_with("id=p9e_mark");
  });

  await run_case("br opens the line filled with the page's bookmark title, and Enter renames it", async () => {
    await open_page("page", "p9e_rename", { new_tab: true });
    const url = url_of("page", "p9e_rename");
    await background(`browser.bookmarks.create({ title: "P9e Old title", url: ${JSON.stringify(url)} })`);
    try {
      await settle_focus();
      await press_keys("br");
      await wait_cmdline((line) => line.open && line.value === "bookmark.rename P9e Old title", "the line to open with the bookmark title");
      await press_keys(...CTRL("u"));
      await wait_cmdline((line) => line.value === "", "Ctrl-u to clear the line");
      await type_in_line("bookmark.rename P9e New title");
      await press_keys("-k", "Return");
      await poll_until("the bookmark to take the new title", async () => (await background(`browser.bookmarks.search({ url: ${JSON.stringify(url)} })`))[0]?.title === "P9e New title");
    } finally {
      await background(`browser.bookmarks.search({ url: ${JSON.stringify(url)} }).then((nodes) => Promise.all(nodes.map((node) => browser.bookmarks.remove(node.id))))`);
      await close_tabs_with("id=p9e_rename");
    }
  });

  // The folder cases make their own folder, so the lists hold one row with "P9f" in it. A folder the case made goes at its end.
  const make_folder = (title) => background(`browser.bookmarks.create({ title: ${JSON.stringify(title)} }).then((node) => node.id)`);
  const parent_of = (url) => background(`browser.bookmarks.search({ url: ${JSON.stringify(url)} }).then((nodes) => nodes[0]?.parentId)`);
  const remove_tree = (folder_id) => background(`browser.bookmarks.removeTree(${JSON.stringify(folder_id)}).catch(() => {})`);
  const remove_at = (url) => background(`browser.bookmarks.search({ url: ${JSON.stringify(url)} }).then((nodes) => Promise.all(nodes.map((node) => browser.bookmarks.remove(node.id))))`);

  // Set DESERTFOX_SHOT_DIR to also save a screenshot of the tab list: a pinned tab with a favicon, a container tab, a muted tab and a discarded tab.
  const shot_dir = process.env.DESERTFOX_SHOT_DIR;
  if (shot_dir) {
    await run_case("screenshot of the tab list with status marks, a container and a favicon", async () => {
      let made;
      try {
      made = await background(`(async () => {
        const fox = await browser.contextualIdentities.create({ name: "Work", color: "orange", icon: "briefcase" });
        const ids = [];
        const open = async (props) => ids.push((await browser.tabs.create({ active: false, ...props })).id);
        await open({ url: ${JSON.stringify(url_of("iconed", "p9e_pinned"))}, pinned: true });
        await open({ url: ${JSON.stringify(url_of("page", "p9e_work"))}, cookieStoreId: fox.cookieStoreId });
        await open({ url: ${JSON.stringify(url_of("iconed", "p9e_muted"))} });
        await browser.tabs.update(ids[2], { muted: true });
        await open({ url: ${JSON.stringify(url_of("page", "p9e_asleep"))} });
        return { ids, container: fox.cookieStoreId };
      })()`);
      await sleep(1500);
      // Go to p9e_one and back, so `#` has a tab to mark.
      await background(`(async () => {
        const [first, third] = ["p9e_one", "p9e_three"].map((id) => browser.tabs.query({ currentWindow: true, url: "*://*/*id=" + id }));
        await browser.tabs.update((await first)[0].id, { active: true });
        await browser.tabs.update((await third)[0].id, { active: true });
      })()`);
      await background(`browser.tabs.discard(${made.ids[3]})`);
      await sleep(500);
      await send_keys(":");
      await sleep(600);
      await send_keys("tab p9e");
      await sleep(900);
      await take_shot(`${shot_dir}/tab-list.png`);
      await send_keys("-k", "Escape");
      await sleep(300);
      await send_keys("-k", "Escape");
      await sleep(400);
      } finally {
        if (made) await background(`(async () => { await browser.tabs.remove(${JSON.stringify(made.ids)}); await browser.contextualIdentities.remove(${JSON.stringify(made.container)}); })()`);
      }
    });
  }

  await run_case("tab list: A-u unloads the highlighted tab, keeps the list open, and A-u again loads it", async () => {
    const [tab_id] = await create_tabs(["p9u_target"]);
    const discarded = () => background(`browser.tabs.get(${tab_id}).then((tab) => tab.discarded)`);
    try {
      await open_line();
      await type_in_line("tab p9u_target", { until: shows_row("p9u_target") });
      await press_keys("-k", "Down");
      await wait_cmdline((line) => line.selected !== null && shows_row("p9u_target")(line), "the p9u_target row to be highlighted");
      await press_keys(...ALT("u"));
      await poll_until("A-u to unload the highlighted tab", async () => (await discarded()) === true);
      await wait_cmdline(row_has_flag("p9u_target", "discarded"), "the list to show the unloaded flag");
      await press_keys(...ALT("u"));
      await poll_until("the second A-u to load the tab again, so the list was kept open", async () => (await discarded()) === false);
    } finally {
      await background(`browser.tabs.remove(${tab_id})`);
      await close_cmdline().catch((error) => console.log(`cleanup: the command line stayed open: ${error.message}`));
    }
  });

  await run_case("tab list: C-Space marks two tabs, A-c opens the container prompt, and Enter reopens them in that container", async () => {
    const made = await background(`(async () => {
      const fox = await browser.contextualIdentities.create({ name: "P9cWork", color: "orange", icon: "briefcase" });
      return { container: fox.cookieStoreId };
    })()`);
    made.ids = await create_tabs(["p9c_one", "p9c_two"]);
    const in_container = () => background(`browser.tabs.query({ cookieStoreId: ${JSON.stringify(made.container)} }).then((tabs) => tabs.filter((tab) => /p9c_/.test(tab.url)).length)`);
    const old_open = () => background(`browser.tabs.query({}).then((tabs) => tabs.filter((tab) => ${JSON.stringify(made.ids)}.includes(tab.id)).length)`);
    const line_tab = await background(`browser.tabs.query({ active: true, currentWindow: true }).then(([tab]) => tab.id)`);
    try {
      await open_line();
      await type_in_line("tab p9c_", { until: shows_row("p9c_") });
      await press_keys("-k", "Down");
      await wait_cmdline((line) => line.selected !== null && shows_row("p9c_")(line), "a p9c_ row to be highlighted");
      await press_keys(...CTRL(" "));
      await wait_cmdline((line) => line.marked === 1, "the first tab to be marked");
      await press_keys(...CTRL(" "));
      await wait_cmdline((line) => line.marked === 2, "the second tab to be marked");
      await press_keys(...ALT("c"));
      await wait_cmdline(shows_row("P9cWork"), "the container prompt to list P9cWork");
      await press_keys("-k", "Escape");
      await wait_cmdline((line) => line.open && shows_row("p9c_")(line) && line.marked === 2, "Escape to bring the tab list back with the marks");
      expect(await in_container() === 0 && await old_open() === 2, "Escape in the container prompt reopened tabs");
      await press_keys(...ALT("c"));
      await wait_cmdline(shows_row("P9cWork"), "the container prompt to list P9cWork again");
      await type_in_line("p9cwork", { until: shows_row("P9cWork") });
      await press_keys("-k", "Tab");
      await wait_cmdline((line) => line.value === "P9cWork", "Tab to complete the container name");
      await press_keys("-k", "Return");
      await poll_until("Enter to reopen both marked tabs in the container", async () => (await in_container()) === 2, { timeout_ms: 8000 });
      await poll_until("the old tabs to close after the reopen", async () => (await old_open()) === 0);
      expect(await background(`browser.tabs.query({ active: true, currentWindow: true }).then(([tab]) => tab.id)`) === line_tab, "a reopened tab took the focus from the line's tab");
    } finally {
      await background(`(async () => {
        const tabs = await browser.tabs.query({ cookieStoreId: ${JSON.stringify(made.container)} });
        await browser.tabs.remove([...tabs.map((tab) => tab.id), ...${JSON.stringify(made.ids ?? [])}]).catch(() => {});
        await browser.contextualIdentities.remove(${JSON.stringify(made.container)});
      })()`);
      await close_cmdline().catch((error) => console.log(`cleanup: the command line stayed open: ${error.message}`));
    }
  });

  // Called straight on the browser, with the index tab.attach uses for a pinned tab: the end of the pinned tabs. Firefox ignores a move of a
  // pinned tab to index -1 and answers with no tab, so the pin must be kept by choosing an index inside the pinned area.
  await run_case("Firefox moves a pinned tab to the end of the pinned tabs of another window and keeps it pinned", async () => {
    await open_page("page", "p9e_attach", { new_tab: true });
    const moved = await background(`(async () => {
      const home = (await browser.windows.getLastFocused()).id;
      const [tab] = await browser.tabs.query({ active: true, windowId: home });
      await browser.tabs.update(tab.id, { pinned: true });
      const other = (await browser.windows.create({ url: "about:blank" })).id;
      const pinned_there = (await browser.tabs.query({ windowId: other, pinned: true })).length;
      await browser.tabs.move(tab.id, { windowId: other, index: pinned_there });
      const after = await browser.tabs.get(tab.id);
      await browser.windows.remove(other);
      await browser.windows.update(home, { focused: true });
      return { in_other_window: after.windowId === other, pinned: after.pinned };
    })()`);
    expect(moved.in_other_window, "the tab did not reach the other window");
    expect(moved.pinned, "the moved tab lost its pin");
  });

  const open_finder = async () => {
    await settle_focus();
    await press_keys(",", ",");
    await wait_cmdline((line) => line.ready, "the finder to open");
  };

  await run_case("the finder: ,, opens it, the first row is highlighted as the user types, and Enter switches to that tab", async () => {
    await open_finder();
    await type_in_line("p9e_two", { until: shows_row("p9e_two") });
    await wait_cmdline((line) => line.selected !== null && shows_row("p9e_two")(line), "the first finder row to be highlighted");
    await press_keys("-k", "Return");
    await wait_active_tab("p9e_two", "the p9e_two tab after Enter in the finder");
  });

  await run_case("the finder: Shift+Enter on a bookmark row opens it in a new tab, Enter on the same row would open it here", async () => {
    const url = url_of("page", "p9z_finder");
    await background(`browser.bookmarks.create({ title: "P9z Finder mark", url: ${JSON.stringify(url)} })`);
    try {
      await open_finder();
      const mark = events.length;
      await type_in_line("p9z finder mark", { until: shows_row("P9z Finder mark") });
      await press_keys("-M", "shift", "-k", "Return", "-m", "shift");
      await wait_event(mark, (event) => event.type === "tree_read" && event.page_id === "p9z_finder", "the bookmarked page in a new tab");
      await wait_active_tab("p9z_finder", "the new tab of Shift+Enter");
    } finally {
      await close_tabs_with("id=p9z_finder");
      await background(`browser.bookmarks.search({ url: ${JSON.stringify(url)} }).then((nodes) => Promise.all(nodes.map((node) => browser.bookmarks.remove(node.id))))`);
    }
  });

  await run_case("open -w from a container tab opens the window in that container", async () => {
    const made = await background(`(async () => {
      const fox = await browser.contextualIdentities.create({ name: "P9wWork", color: "blue", icon: "briefcase" });
      return { container: fox.cookieStoreId };
    })()`);
    const mark = events.length;
    made.tab = await background(`browser.tabs.create({ url: ${JSON.stringify(url_of("page", "p9w_source"))}, cookieStoreId: ${JSON.stringify(made.container)} }).then((tab) => tab.id)`);
    await wait_event(mark, (event) => event.type === "tree_read" && event.page_id === "p9w_source", "the content script in the container tab");
    const windows_before = await background(`browser.windows.getAll().then((windows) => windows.map((window) => window.id))`);
    try {
      await open_line();
      await type_in_line(`open -w ${url_of("page", "p9w_target")}`);
      await press_keys("-k", "Return");
      await poll_until("a window to open in the container", async () => (await background(`browser.tabs.query({ cookieStoreId: ${JSON.stringify(made.container)} }).then((tabs) => tabs.filter((tab) => /p9w_target/.test(tab.url)).length)`)) === 1, { timeout_ms: 8000 });
    } finally {
      await background(`(async () => {
        const windows = await browser.windows.getAll();
        for (const window of windows) if (!${JSON.stringify(windows_before)}.includes(window.id)) await browser.windows.remove(window.id).catch(() => {});
        await browser.tabs.remove(${JSON.stringify(made.tab)}).catch(() => {});
        await browser.contextualIdentities.remove(${JSON.stringify(made.container)});
      })()`);
      await close_cmdline().catch((error) => console.log(`cleanup: the command line stayed open: ${error.message}`));
    }
  });
}
