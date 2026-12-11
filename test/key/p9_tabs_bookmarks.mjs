// Key test cases of piece P3 PR E (tab and bookmark completion). run.mjs calls run_cases with its helpers.
// The list sits in the extension-origin iframe, so the cases drive it with keys and check what the commands did.
import { evaluate_in_background } from "./rdp.mjs";

const CTRL = (key) => ["-M", "ctrl", key, "-m", "ctrl"];
const ALT = (key) => ["-M", "alt", key, "-m", "alt"];

export const areas = ["cmdline", "tabs"];

export async function run_cases({ rdp, extension_id, run_case, send_keys, sleep, press_keys, open_page, wait_event, wait_cmdline, read_cmdline_state, close_cmdline, close_tabs_with, poll_until, settle_focus, events, expect, url_of, take_shot, type_in_line, complete_in_line, wait_active_tab }) {
  const background = (code) => evaluate_in_background(rdp, extension_id, code);
  // Escape in list mode clears the selection and then goes back to typing. close_cmdline waits for a change in the text, list or selection, so the steps that only change the prompt are pressed here, also from the container prompt, which Escape turns back into list mode.
  const close_list_line = async () => {
    for (let presses = 0; presses < 4; presses++) {
      const line = await read_cmdline_state();
      if (!line.open || !["tab: ", "container: ", "group: ", "bookmark: ", "title: ", "url: ", "folder: "].includes(line.prompt)) break;
      await press_keys("-k", "Escape");
      await wait_cmdline((after) => !after.open || after.prompt !== line.prompt || after.selected_tabs !== line.selected_tabs, "Escape to step back out of list mode");
    }
    await close_cmdline();
  };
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
  // The reporter sends "toast" when the host appears and "toast_gone" when it leaves, so the last of the two says whether one shows.
  const toast_shows = (page_id) => events.findLast((event) => event.page_id === page_id && (event.type === "toast" || event.type === "toast_gone"))?.type === "toast";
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
    // Tab on a bookmark row starts list mode, and Enter there runs the line with the highlighted row.
    await wait_cmdline((line) => line.prompt === "bookmark: ", "Tab to start list mode on the bookmark row");
    await press_keys("-k", "Return");
    await wait_event(mark, (event) => event.type === "tree_read" && event.page_id === "p9e_mark", "the bookmarked page in a new tab");
    await close_tabs_with("id=p9e_mark");
    // The bookmark would match the fuzzy word of the list case below.
    await background(`browser.bookmarks.search({ url: ${JSON.stringify(url_of("page", "p9e_mark"))} }).then((nodes) => Promise.all(nodes.map((node) => browser.bookmarks.remove(node.id))))`);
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

  // Tab on a bookmark line starts list mode. The case makes its own folders and bookmarks, so it needs no earlier case. Each key waits for its effect in the bookmarks before the next one.
  await run_case("bookmark list: M moves the marked bookmarks, r renames and e edits the highlighted one, and x removes the marked ones", async () => {
    const folders = [await make_folder("P9g Src"), await make_folder("P9g Dest")];
    const address = (name) => url_of("page", `p9g_${name}`);
    const titles = ["Alpha", "Beta", "Gamma"];
    for (const name of titles) await background(`browser.bookmarks.create({ title: ${JSON.stringify(`P9g ${name}`)}, url: ${JSON.stringify(address(name.toLowerCase()))}, parentId: ${JSON.stringify(folders[0])} })`);
    const nodes = () => background(`browser.bookmarks.search("P9g").then((found) => found.filter((node) => node.url).map((node) => [node.title, node.url, node.parentId]))`);
    const prompt_is = (prompt) => (line) => line.prompt === prompt;
    try {
      await open_line();
      await type_in_line("bookmark P9g", { until: (line) => titles.every((name) => shows_row(`P9g ${name}`)(line)) });
      await press_keys("-k", "Tab");
      await wait_cmdline((line) => line.prompt === "bookmark: " && line.selected !== null && line.note.startsWith("list: bookmark"), "list mode on the bookmark rows");
      await press_keys(...CTRL("a"));
      await wait_cmdline((line) => line.selected_tabs === 3, "Ctrl-A to mark the three rows");
      await press_keys("M");
      await wait_cmdline(prompt_is("folder: "), "the folder picker");
      await type_in_line("P9g Dest");
      await press_keys("-k", "Return");
      await poll_until("the three bookmarks to move into the other folder", async () => (await nodes()).length === 3 && (await nodes()).every(([, , parent]) => parent === folders[1]));
      await wait_cmdline(prompt_is("bookmark: "), "list mode back after the move");
      const highlighted = (await read_cmdline_state()).value;
      await press_keys("r");
      await wait_cmdline(prompt_is("title: "), "the rename picker");
      await type_in_line("P9g Renamed");
      await press_keys("-k", "Return");
      await poll_until("only the highlighted bookmark to take the new title", async () => (await nodes()).filter(([title]) => title === "P9g Renamed").length === 1 && highlighted.includes((await nodes()).find(([title]) => title === "P9g Renamed")[1]));
      await wait_cmdline(prompt_is("bookmark: "), "list mode back after the rename");
      await press_keys("e");
      await wait_cmdline(prompt_is("url: "), "the address picker");
      await wait_cmdline((line) => highlighted.includes(line.value) && line.value.startsWith("http"), "the picker to start with the row's address");
      await press_keys(...CTRL("u"));
      await wait_cmdline((line) => line.value === "", "Ctrl-u to clear the address");
      await type_in_line(address("edited"));
      await press_keys("-k", "Return");
      await poll_until("only the highlighted bookmark to take the new address", async () => (await nodes()).filter(([, url]) => url === address("edited")).length === 1);
      await wait_cmdline(prompt_is("bookmark: "), "list mode back after the edit");
      await press_keys("x");
      await poll_until("x to remove the three marked bookmarks", async () => (await nodes()).length === 0);
    } finally {
      for (const folder of folders) await remove_tree(folder);
      await close_list_line();
    }
  });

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

  await run_case("tab list: Tab starts list mode, a letter no key binds does nothing, Space selects, x closes the selected tabs, and i types again at the end of the text", async () => {
    const ids = await create_tabs(["p9l_one", "p9l_two"]);
    const open_count = () => background(`browser.tabs.query({}).then((tabs) => tabs.filter((tab) => ${JSON.stringify(ids)}.includes(tab.id)).length)`);
    try {
      await open_line();
      await type_in_line("tab p9l_", { until: shows_row("p9l_") });
      await press_keys("-k", "Tab");
      const in_list = await wait_cmdline((line) => line.prompt === "tab: " && line.selected !== null && line.note.startsWith("list: tab"), "list mode on a p9l_ row");
      await press_keys("z");
      await sleep(300);
      expect((await read_cmdline_state()).value === in_list.value, "a letter no key binds typed into the line in list mode");
      await press_keys("-k", "space");
      await wait_cmdline((line) => line.selected_tabs === 1, "the first tab to be selected");
      await press_keys("-k", "space");
      await wait_cmdline((line) => line.selected_tabs === 2, "the second tab to be selected");
      await press_keys("x");
      await poll_until("x to close both selected tabs", async () => (await open_count()) === 0);
      await press_keys("i");
      await wait_cmdline((line) => line.prompt !== "tab: ", "i to go back to typing");
      await type_in_line("z");
    } finally {
      await background(`browser.tabs.remove(${JSON.stringify(ids)}).catch(() => {})`);
      await close_list_line().catch((error) => console.log(`cleanup: the command line stayed open: ${error.message}`));
    }
  });

  await run_case("tab list: v with j marks a range, Space extends it, v ends it and keeps the marks, Escape clears them, and x closes them", async () => {
    const ids = await create_tabs(["p9r_one", "p9r_two", "p9r_three", "p9r_four"]);
    const open_count = () => background(`browser.tabs.query({}).then((tabs) => tabs.filter((tab) => ${JSON.stringify(ids)}.includes(tab.id)).length)`);
    try {
      await open_line();
      await type_in_line("tab p9r_", { until: shows_row("p9r_") });
      await press_keys("-k", "Tab");
      await wait_cmdline((line) => line.prompt === "tab: " && line.selected !== null && line.note.startsWith("list: tab"), "list mode on a p9r_ row");
      await press_keys("v");
      await wait_cmdline((line) => line.selected_tabs === 1 && line.note.includes("range"), "v to start a range on the row");
      await press_keys("j");
      await wait_cmdline((line) => line.selected_tabs === 2, "the first j to extend the range");
      await press_keys("j");
      await wait_cmdline((line) => line.selected_tabs === 3, "the range to mark three rows");
      await press_keys("v");
      await wait_cmdline((line) => line.open && line.prompt === "tab: " && line.selected_tabs === 3 && !line.note.includes("range") && line.note.startsWith("list: tab"), "v to end the range and keep the marks");
      await press_keys("-k", "Escape");
      await wait_cmdline((line) => line.open && line.prompt === "tab: " && line.selected_tabs === 0, "Escape to clear the marks");
      await press_keys("v");
      await press_keys("j");
      await wait_cmdline((line) => line.selected_tabs === 2, "a new range to mark two rows");
      await press_keys("v");
      await wait_cmdline((line) => !line.note.includes("range") && line.selected_tabs === 2, "v to end the range");
      await press_keys("x");
      await poll_until("x to close the two marked tabs", async () => (await open_count()) === 2);
    } finally {
      for (const id of ids) await background(`browser.tabs.remove(${id}).catch(() => {})`);
      await close_list_line().catch((error) => console.log(`cleanup: the command line stayed open: ${error.message}`));
    }
  });

  await run_case("tab list: Space in a range moves down and extends it, and Ctrl+A then Ctrl+R mark every row and then none without reloading the page", async () => {
    const ids = await create_tabs(["p9s_one", "p9s_two", "p9s_three"]);
    try {
      await open_line();
      await type_in_line("tab p9s_", { until: shows_row("p9s_") });
      await press_keys("-k", "Tab");
      await wait_cmdline((line) => line.prompt === "tab: " && line.selected !== null, "list mode on a p9s_ row");
      await press_keys("v");
      await wait_cmdline((line) => line.selected_tabs === 1, "v to mark the row");
      await press_keys("-k", "space");
      await wait_cmdline((line) => line.selected_tabs === 2 && line.note.includes("range"), "Space to move down and extend the range");
      await press_keys("-k", "Escape");
      await wait_cmdline((line) => !line.note.includes("range") && line.selected_tabs === 2, "Escape to end the range and keep its marks");
      await press_keys(...CTRL("a"));
      await wait_cmdline((line) => line.selected_tabs === line.rows, "Ctrl+A to mark every row");
      await press_keys(...CTRL("r"));
      await wait_cmdline((line) => line.open && line.prompt === "tab: " && line.selected_tabs === 0, "Ctrl+R to invert to no marks with the line still open");
    } finally {
      await background(`browser.tabs.remove(${JSON.stringify(ids)}).catch(() => {})`);
      await close_list_line().catch((error) => console.log(`cleanup: the command line stayed open: ${error.message}`));
    }
  });

  await run_case("tab list: Tab starts list mode, u unloads the highlighted tab and keeps the list open, and U loads it", async () => {
    const [tab_id] = await create_tabs(["p9u_target"]);
    const discarded = () => background(`browser.tabs.get(${tab_id}).then((tab) => tab.discarded)`);
    try {
      await open_line();
      await type_in_line("tab p9u_target", { until: shows_row("p9u_target") });
      await press_keys("-k", "Tab");
      await wait_cmdline((line) => line.selected !== null && shows_row("p9u_target")(line), "the p9u_target row to be highlighted");
      await press_keys("u");
      await poll_until("u to unload the highlighted tab", async () => (await discarded()) === true);
      await wait_cmdline(row_has_flag("p9u_target", "discarded"), "the list to show the unloaded flag");
      await press_keys("u");
      await wait_cmdline((line) => /already unloaded/.test(line.note), "the second u to be refused, since the tab is already unloaded");
      expect((await discarded()) === true, "a second u loaded the tab again: u only unloads");
      await press_keys("U");
      await poll_until("U to load the tab again, so the list was kept open", async () => (await discarded()) === false);
    } finally {
      await background(`browser.tabs.remove(${tab_id})`);
      await close_list_line().catch((error) => console.log(`cleanup: the command line stayed open: ${error.message}`));
    }
  });

  await run_case("tab list: Space selects two tabs in list mode, p pins both through tab.act, and the line stays open in list mode", async () => {
    const ids = await create_tabs(["p9p_one", "p9p_two"]);
    const pinned = () => background(`browser.tabs.query({}).then((tabs) => tabs.filter((tab) => ${JSON.stringify(ids)}.includes(tab.id) && tab.pinned).length)`);
    try {
      await open_line();
      await type_in_line("tab p9p_", { until: shows_row("p9p_") });
      await press_keys("-k", "Tab");
      await wait_cmdline((line) => line.selected !== null && line.prompt === "tab: " && shows_row("p9p_")(line), "list mode on a p9p_ row");
      await press_keys("-k", "space");
      await wait_cmdline((line) => line.selected_tabs === 1, "the first tab to be selected");
      await press_keys("-k", "space");
      await wait_cmdline((line) => line.selected_tabs === 2, "the second tab to be selected");
      await press_keys("p");
      await poll_until("p to pin both selected tabs", async () => (await pinned()) === 2);
      await wait_cmdline((line) => line.open && line.prompt === "tab: " && line.selected_tabs === 2, "the line to stay open in list mode with the selection");
    } finally {
      await background(`browser.tabs.remove(${JSON.stringify(ids)}).catch(() => {})`);
      await close_list_line().catch((error) => console.log(`cleanup: the command line stayed open: ${error.message}`));
    }
  });

  await run_case("tab list: yy in list mode shows its toast over the page, the line keeps the focus, and p then pins the tab", async () => {
    const [tab_id] = await create_tabs(["p9y_target"]);
    const pinned = () => background(`browser.tabs.get(${tab_id}).then((tab) => tab.pinned)`);
    try {
      await open_line();
      await type_in_line("tab p9y_target", { until: shows_row("p9y_target") });
      await press_keys("-k", "Tab");
      await wait_cmdline((line) => line.selected !== null && line.prompt === "tab: " && shows_row("p9y_target")(line), "list mode on the p9y_target row");
      // The toast host stays up for a while and a new message reuses it, so the toast of a case before must leave first.
      const host_page = new URL(await background(`browser.tabs.query({ active: true, currentWindow: true }).then(([tab]) => tab.url)`)).searchParams.get("id");
      await poll_until("the toast before to leave", () => !toast_shows(host_page), { timeout_ms: 8000 });
      const mark = events.length;
      await press_keys("yy");
      await wait_event(mark, (event) => event.type === "toast" && event.page_id === host_page, "the copy toast in the page that hosts the line");
      await press_keys("p");
      await poll_until("p after yy to pin the tab, so the line kept the focus", async () => (await pinned()) === true);
      await wait_cmdline((line) => line.open && line.prompt === "tab: ", "the line to stay open in list mode");
    } finally {
      await background(`browser.tabs.remove(${tab_id}).catch(() => {})`);
      await close_list_line().catch((error) => console.log(`cleanup: the command line stayed open: ${error.message}`));
    }
  });

  await run_case("tab list: Space selects two tabs in list mode, c opens the container prompt, and Enter reopens them in that container", async () => {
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
      await press_keys("-k", "Tab");
      await wait_cmdline((line) => line.selected !== null && line.prompt === "tab: " && shows_row("p9c_")(line), "list mode on a p9c_ row");
      await press_keys("-k", "space");
      await wait_cmdline((line) => line.selected_tabs === 1, "the first tab to be selected");
      await press_keys("-k", "space");
      await wait_cmdline((line) => line.selected_tabs === 2, "the second tab to be selected");
      await press_keys("c");
      await wait_cmdline(shows_row("P9cWork"), "the container prompt to list P9cWork");
      await press_keys("-k", "Escape");
      await wait_cmdline((line) => line.open && shows_row("p9c_")(line) && line.selected_tabs === 2, "Escape to bring the tab list back with the selection");
      expect(await in_container() === 0 && await old_open() === 2, "Escape in the container prompt reopened tabs");
      await press_keys("c");
      await wait_cmdline(shows_row("P9cWork"), "the container prompt to list P9cWork again");
      await type_in_line("p9cwork", { until: shows_row("P9cWork") });
      await press_keys("-k", "Tab");
      await wait_cmdline((line) => line.value === "P9cWork", "Tab to complete the container name");
      await press_keys("-k", "Return");
      await poll_until("Enter to reopen both selected tabs in the container", async () => (await in_container()) === 2, { timeout_ms: 8000 });
      await poll_until("the old tabs to close after the reopen", async () => (await old_open()) === 0);
      expect(await background(`browser.tabs.query({ active: true, currentWindow: true }).then(([tab]) => tab.id)`) === line_tab, "a reopened tab took the focus from the line's tab");
    } finally {
      await background(`(async () => {
        const tabs = await browser.tabs.query({ cookieStoreId: ${JSON.stringify(made.container)} });
        await browser.tabs.remove([...tabs.map((tab) => tab.id), ...${JSON.stringify(made.ids ?? [])}]).catch(() => {});
        await browser.contextualIdentities.remove(${JSON.stringify(made.container)});
      })()`);
      await close_list_line().catch((error) => console.log(`cleanup: the command line stayed open: ${error.message}`));
    }
  });

  await run_case("tab list: c reopens a whole group's tabs in the container and the new tabs keep the group, their place and their workspace tag", async () => {
    const made = await background(`(async () => {
      const fox = await browser.contextualIdentities.create({ name: "P9gWork", color: "orange", icon: "briefcase" });
      return { container: fox.cookieStoreId };
    })()`);
    made.ids = await create_tabs(["p9g_one", "p9g_two"]);
    const group_id = await background(`browser.tabs.group({ tabIds: ${JSON.stringify(made.ids)} })`);
    const tag_of = (id) => `(async () => (await browser.sessions.getTabValue(${id}, "workspace")) ?? null)()`;
    const old_tags = await Promise.all(made.ids.map((id) => background(tag_of(id))));
    const old_index = await background(`browser.tabs.get(${made.ids[0]}).then((tab) => tab.index)`);
    const new_tabs = () => background(`browser.tabs.query({ cookieStoreId: ${JSON.stringify(made.container)} }).then((tabs) => tabs.filter((tab) => /p9g_/.test(tab.url)).sort((a, b) => a.index - b.index).map((tab) => ({ id: tab.id, url: tab.url, index: tab.index, group_id: tab.groupId })))`);
    try {
      await open_line();
      await type_in_line("tab p9g_", { until: shows_row("p9g_") });
      await press_keys("-k", "Tab");
      await wait_cmdline((line) => line.selected !== null && line.prompt === "tab: " && shows_row("p9g_")(line), "list mode on a p9g_ row");
      await press_keys("-k", "space");
      await wait_cmdline((line) => line.selected_tabs === 1, "the first tab to be selected");
      await press_keys("-k", "space");
      await wait_cmdline((line) => line.selected_tabs === 2, "the second tab to be selected");
      await press_keys("c");
      await wait_cmdline(shows_row("P9gWork"), "the container prompt to list P9gWork");
      await type_in_line("p9gwork", { until: shows_row("P9gWork") });
      await press_keys("-k", "Tab");
      await wait_cmdline((line) => line.value === "P9gWork", "Tab to complete the container name");
      await press_keys("-k", "Return");
      await poll_until("both grouped tabs to reopen in the container", async () => (await new_tabs()).length === 2, { timeout_ms: 8000 });
      await poll_until("the old tabs to close", async () => (await background(`browser.tabs.query({}).then((tabs) => tabs.filter((tab) => ${JSON.stringify(made.ids)}.includes(tab.id)).length)`)) === 0);
      const now = await new_tabs();
      expect(now.every((tab) => tab.group_id === group_id), `the reopened tabs left the group ${group_id}: ${JSON.stringify(now)}`);
      expect(now[0].index === old_index && now[1].index === old_index + 1, `the reopened tabs moved from index ${old_index}: ${JSON.stringify(now)}`);
      expect(/p9g_one/.test(now[0].url) && /p9g_two/.test(now[1].url), `the reopened tabs swapped places: ${JSON.stringify(now)}`);
      const new_tags = await Promise.all(now.map((tab) => background(tag_of(tab.id))));
      expect(JSON.stringify(new_tags) === JSON.stringify(old_tags), `the workspace tags changed from ${JSON.stringify(old_tags)} to ${JSON.stringify(new_tags)}`);
    } finally {
      await background(`(async () => {
        const tabs = await browser.tabs.query({ cookieStoreId: ${JSON.stringify(made.container)} });
        await browser.tabs.remove([...tabs.map((tab) => tab.id), ...${JSON.stringify(made.ids ?? [])}]).catch(() => {});
        await browser.contextualIdentities.remove(${JSON.stringify(made.container)});
      })()`);
      await close_list_line().catch((error) => console.log(`cleanup: the command line stayed open: ${error.message}`));
    }
  });

  await run_case("tab list: c on the first and third tab of a four-tab group keeps all four in the group and in their order", async () => {
    const made = await background(`(async () => {
      const fox = await browser.contextualIdentities.create({ name: "P9hWork", color: "orange", icon: "briefcase" });
      return { container: fox.cookieStoreId };
    })()`);
    made.ids = await create_tabs(["p9h_a", "p9h_b", "p9h_c", "p9h_d"]);
    const group_id = await background(`browser.tabs.group({ tabIds: ${JSON.stringify(made.ids)} })`);
    const first_index = await background(`browser.tabs.get(${made.ids[0]}).then((tab) => tab.index)`);
    const strip = () => background(`browser.tabs.query({ currentWindow: true }).then((tabs) => tabs.filter((tab) => /p9h_/.test(tab.url)).sort((a, b) => a.index - b.index).map((tab) => ({ name: /p9h_(.)/.exec(tab.url)[1], index: tab.index, group_id: tab.groupId, in_container: tab.cookieStoreId === ${JSON.stringify(made.container)} })))`);
    // The selection survives a change of the filter, so each tab is found by its own name and selected alone. Selecting a row previews it in the line, so the line is emptied before the next text.
    const clear_line = async () => {
      // Ctrl+A marks every row in list mode, so `i` goes back to typing first.
      if ((await read_cmdline_state()).prompt === "tab: ") {
        await press_keys("i");
        await wait_cmdline((line) => line.prompt !== "tab: ", "i to go back to typing");
      }
      await press_keys(...CTRL("a"));
      await press_keys("-k", "BackSpace");
      await wait_cmdline((line) => line.value === "", "the line to be empty");
    };
    // The filter is fuzzy and can list another page too, so Tab walks to the row of the named tab. The first Tab starts list mode, and `i` in clear_line ends it.
    const select_by_name = async (letter) => {
      const named = (line, at) => line.row_texts[at]?.includes(`p9h_${letter}`);
      await type_in_line(`tab p9h_${letter}`, { until: (line) => line.row_texts.some((_, at) => named(line, at)) });
      for (let step = 0; step < 4; step++) {
        const line = await wait_cmdline(() => true, "the list");
        if (line.selected !== null && named(line, Number(line.selected))) break;
        await press_keys("-k", "Tab");
        await wait_cmdline((after) => after.selected !== line.selected, "Tab to move the highlight");
      }
      await press_keys("-k", "space");
      await wait_cmdline((line) => line.selected_tabs === 1 && line.selected_texts[0].includes(`p9h_${letter}`), `p9h_${letter} to be selected`);
      await clear_line();
    };
    try {
      await open_line();
      await select_by_name("a");
      await select_by_name("c");
      await type_in_line("tab p9h_", { until: (line) => ["a", "b", "c", "d"].every((letter) => line.row_texts.some((row) => row.includes(`p9h_${letter}`))) });
      await wait_cmdline((line) => line.selected_tabs === 2 && line.selected_texts.some((row) => row.includes("p9h_a")) && line.selected_texts.some((row) => row.includes("p9h_c")), "exactly p9h_a and p9h_c to be selected");
      await press_keys("-k", "Tab");
      await wait_cmdline((line) => line.prompt === "tab: " && line.selected_tabs === 2, "Tab to start list mode with the selection kept");
      await press_keys("c");
      await wait_cmdline(shows_row("P9hWork"), "the container prompt to list P9hWork");
      await type_in_line("p9hwork", { until: shows_row("P9hWork") });
      await press_keys("-k", "Tab");
      await wait_cmdline((line) => line.value === "P9hWork", "Tab to complete the container name");
      await press_keys("-k", "Return");
      await poll_until("two of the four tabs to reopen in the container", async () => (await strip()).filter((tab) => tab.in_container).length === 2, { timeout_ms: 8000 });
      const now = await strip();
      expect(now.length === 4, `a tab was lost: ${JSON.stringify(now)}`);
      expect(now.map((tab) => tab.name).join("") === "abcd", `the tabs changed order: ${JSON.stringify(now)}`);
      expect(now.every((tab, at) => tab.group_id === group_id && tab.index === first_index + at), `the group broke apart: ${JSON.stringify(now)}`);
    } finally {
      await background(`(async () => {
        const tabs = await browser.tabs.query({ cookieStoreId: ${JSON.stringify(made.container)} });
        await browser.tabs.remove([...tabs.map((tab) => tab.id), ...${JSON.stringify(made.ids ?? [])}]).catch(() => {});
        await browser.contextualIdentities.remove(${JSON.stringify(made.container)});
      })()`);
      await close_list_line().catch((error) => console.log(`cleanup: the command line stayed open: ${error.message}`));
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

  await run_case("pT opens the web lines of the clipboard list as unloaded background tabs, in the sender's container, and skips the rest", async () => {
    const made = await background(`(async () => {
      const fox = await browser.contextualIdentities.create({ name: "P9tWork", color: "blue", icon: "briefcase" });
      return { container: fox.cookieStoreId };
    })()`);
    const mark = events.length;
    made.tab = await background(`browser.tabs.create({ url: ${JSON.stringify(url_of("page", "p9t_source"))}, cookieStoreId: ${JSON.stringify(made.container)} }).then((tab) => tab.id)`);
    await wait_event(mark, (event) => event.type === "tree_read" && event.page_id === "p9t_source", "the content script in the container tab");
    const list = [`- [One](${url_of("page", "p9t_one")})`, "javascript:alert(1)", url_of("page", "p9t_two"), `- [One again](${url_of("page", "p9t_one")})`, "file:///etc/hosts"].join("\n");
    try {
      await background(`navigator.clipboard.writeText(${JSON.stringify(list)}).then(() => true)`);
      await settle_focus();
      await press_keys("p", "T");
      const read_new = () => background(`browser.tabs.query({}).then((tabs) => tabs.filter((tab) => /p9t_(one|two)/.test(tab.url)).map((tab) => ({ url: tab.url, discarded: tab.discarded, container: tab.cookieStoreId, active: tab.active })))`);
      await poll_until("two unloaded tabs", async () => (await read_new()).length === 2, { timeout_ms: 8000 });
      const tabs = (await read_new()).sort((a, b) => a.url.localeCompare(b.url));
      expect(tabs.every((tab) => tab.discarded && !tab.active && tab.container === made.container), `both tabs unloaded, in the background, in the container, got ${JSON.stringify(tabs)}`);
    } finally {
      await background(`(async () => {
        for (const tab of await browser.tabs.query({})) if (/p9t_/.test(tab.url)) await browser.tabs.remove(tab.id).catch(() => {});
        await browser.contextualIdentities.remove(${JSON.stringify(made.container)});
      })()`);
    }
  });
}
