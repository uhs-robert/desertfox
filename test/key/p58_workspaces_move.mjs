// Key test cases of moving workspaces between windows: ww brings a hidden workspace of another window with its history, values and
// tab group, and a brought workspace of unloaded tabs stays whole. run.mjs calls run_cases with its helpers.

import { evaluate_in_background, evaluate_in_chrome } from "./rdp.mjs";

export const areas = ["tabs", "cmdline"];

export async function run_cases({ rdp, extension_id, run_case, setup, expect, poll_until, events, wait_event, url_of, open_page, settle_focus, press_keys, wait_cmdline, type_in_line, run_line, on_teardown, in_background, in_active_tab }) {
  // Not `in_background`, which turns a script error into undefined.
  const background = (code) => evaluate_in_background(rdp, extension_id, code);
  const chrome = (code) => evaluate_in_chrome(rdp, code);

  on_teardown(async () => {
    await in_background(`(async () => {
      const tabs = await browser.tabs.query({});
      const hidden = tabs.filter((tab) => tab.hidden).map((tab) => tab.id);
      if (hidden.length > 0) await browser.tabs.show(hidden);
      for (const tab of tabs) await browser.sessions.removeTabValue(tab.id, "workspace");
      for (const window of await browser.windows.getAll()) for (const value of ["workspace_active", "workspace_previous", "workspace_left_at"]) await browser.sessions.removeWindowValue(window.id, value);
      await browser.storage.local.remove("desertfox_workspaces");
      await browser.storage.session.remove(["desertfox_workspace_seen", "desertfox_workspace_moving"]);
    })()`);
  });

  // Every tab whose address holds `tag`: its window, hidden flag, value and group title.
  const tabs_with = (tag) =>
    background(`(async () => {
      const found = (await browser.tabs.query({})).filter((tab) => tab.url.includes(${JSON.stringify(tag)}));
      return Promise.all(found.map(async (tab) => ({
        id: tab.id,
        url: tab.url,
        window_id: tab.windowId,
        hidden: tab.hidden,
        group: tab.groupId === -1 ? null : (await browser.tabGroups.get(tab.groupId)).title,
        workspace: (await browser.sessions.getTabValue(tab.id, "workspace")) ?? null,
      })));
    })()`);
  const shown_in = (window_id) => background(`browser.sessions.getWindowValue(${window_id}, "workspace_active").then((value) => value ?? null)`);
  // The history length of the loaded tab whose address holds `tag`, read from its browser.
  const history_of = (tag) =>
    chrome(`(async () => {
      for (const w of Services.wm.getEnumerator("navigator:browser"))
        for (const tab of w.gBrowser.tabs) if (tab.linkedBrowser.currentURI.spec.includes(${JSON.stringify(tag)})) return tab.linkedBrowser.browsingContext?.sessionHistory?.count ?? null;
      return null;
    })()`);
  // Firefox shows its hidden tabs panel at a hide until the user answers it, and the panel holds the focus. A profile that answered it before shows none.
  const answer_hidden_tabs_notice = () =>
    poll_until(
      "Firefox's hidden tabs panel",
      () =>
        chrome(`(async () => {
          for (const w of Services.wm.getEnumerator("navigator:browser")) {
            const panel = w.document.getElementById("extension-notification-panel");
            if (panel?.state !== "open") continue;
            panel.querySelector("popupnotification:not([hidden])").button.click();
            return true;
          }
          return false;
        })()`),
      { timeout_ms: 2000, expected_timeout: true },
    ).catch(() => undefined);

  // The toast sits in a closed shadow root.
  const toast_text = () => in_active_tab(`((root) => [...(root?.children ?? [])].filter((node) => node.localName !== "style").map((node) => node.textContent).join(""))([...document.documentElement.children].find((child) => child.style.zIndex === "2147483645")?.openOrClosedShadowRoot)`);

  // A DesertFox test page in a new window, ready for keys.
  async function open_window(id) {
    const mark = events.length;
    const opened = await background(`browser.windows.create({ url: ${JSON.stringify(url_of("page", id))} }).then((win) => ({ tab_id: win.tabs[0].id, window_id: win.id }))`);
    await wait_event(mark, (event) => event.type === "tree_read" && event.page_id === id, `content script ready on ${id}`, 8000);
    await settle_focus({ tab_id: opened.tab_id, keys_page_id: id });
    return opened;
  }

  // A window whose first workspace holds a loose tab with two history entries and a group of two tabs, hidden behind a second
  // workspace that shows one test page. Returns the window id and the name of the hidden workspace.
  async function window_with_hidden_workspace(tag) {
    const { window_id } = await open_window(`${tag}_loose`);
    await open_page("page", `${tag}_loose2`, { new_tab: false });
    await open_page("page", `${tag}_g1`, { new_tab: true });
    await open_page("page", `${tag}_g2`, { new_tab: true });
    await background(`(async () => {
      const tabs = (await browser.tabs.query({ windowId: ${window_id} })).filter((tab) => /${tag}_g[12]/.test(tab.url)).map((tab) => tab.id);
      const group_id = await browser.tabs.group({ tabIds: tabs, createProperties: { windowId: ${window_id} } });
      await browser.tabGroups.update(group_id, { title: "${tag}_group" });
    })()`);
    await settle_focus();
    await run_line(`:workspace.new ${tag}_shown`);
    await poll_until("the first workspace's three tabs to hide", async () => {
      const tabs = await tabs_with(tag);
      return tabs.length === 3 && tabs.every((tab) => tab.hidden && tab.workspace !== null);
    });
    await answer_hidden_tabs_notice();
    // The new workspace's blank tab keeps the focus in the address bar even after it loads a page, so a test page opens in a tab of its
    // own and the blank tab closes. The test page is then the workspace's only shown tab, as the close by d needs.
    const [blank] = await background(`browser.tabs.query({ windowId: ${window_id}, active: true }).then((tabs) => tabs.map((tab) => tab.id))`);
    await open_page("page", `${tag}_shown`, { new_tab: true });
    await background(`browser.tabs.remove(${blank})`);
    await settle_focus();
    const [hidden] = await tabs_with(tag);
    const name = await background(`browser.storage.local.get("desertfox_workspaces").then((stored) => stored.desertfox_workspaces.workspaces.find((entry) => entry.id === ${JSON.stringify(hidden.workspace)}).name)`);
    return { window_id, name, workspace: hidden.workspace };
  }

  let main_id;
  let home_tab_id;
  await setup("the home page takes keys", async () => {
    await settle_focus();
    ({ main_id, home_tab_id } = await background(`browser.tabs.query({ active: true, lastFocusedWindow: true }).then(([tab]) => ({ main_id: tab.windowId, home_tab_id: tab.id }))`));
  });

  let side;
  await run_case("ww in a dormant window brings another window's hidden workspace with its history, values and group, and shows it", async () => {
    side = await window_with_hidden_workspace("p58b_mv");
    await settle_focus({ tab_id: home_tab_id });
    await press_keys("ww");
    await wait_cmdline((line) => line.open && line.value.startsWith("workspace.open"), "the picker to open");
    await type_in_line(side.name, { until: (line) => line.row_texts.some((row) => row.includes("in another window")), what: "the other window's workspace in the list" });
    await press_keys("-k", "Return");
    await poll_until("the three tabs to arrive shown in the main window", async () => {
      const tabs = await tabs_with("p58b_mv_");
      const moved = tabs.filter((tab) => !tab.url.includes("_shown"));
      return moved.length === 3 && moved.every((tab) => tab.window_id === main_id && !tab.hidden) && (await shown_in(main_id)) === side.workspace;
    });
    await poll_until("the toast to name the key that holds the old tabs", async () => /w\d shows them/.test(await toast_text()));
    await answer_hidden_tabs_notice();
    const moved = (await tabs_with("p58b_mv_")).filter((tab) => !tab.url.includes("_shown"));
    expect(moved.every((tab) => tab.workspace === side.workspace), `a moved tab lost its workspace: ${JSON.stringify(moved)}`);
    expect(moved.filter((tab) => tab.group === "p58b_mv_group").length === 2, `the group did not move whole: ${JSON.stringify(moved)}`);
    expect((await history_of("p58b_mv_loose2")) === 2, `the loose tab's history is ${await history_of("p58b_mv_loose2")}`);
    const home = await background(`browser.tabs.get(${home_tab_id}).then(async (tab) => ({ hidden: tab.hidden, workspace: (await browser.sessions.getTabValue(tab.id, "workspace")) ?? null }))`);
    expect(home.hidden && home.workspace !== null && home.workspace !== side.workspace, `the home tab did not go to a workspace of its own: ${JSON.stringify(home)}`);
    const [kept] = await tabs_with("p58b_mv_shown");
    expect(kept.window_id === side.window_id && !kept.hidden && (await shown_in(side.window_id)) === kept.workspace, `the other window lost its own workspace: ${JSON.stringify(kept)}`);
    const moving = await background(`browser.storage.session.get("desertfox_workspace_moving").then((stored) => Object.keys(stored.desertfox_workspace_moving ?? {}).length)`);
    expect(moving === 0, `${moving} moving entries stayed`);
  });

  // The unload itself runs on a timer of a minute, so the case unloads the tabs by the same call.
  await run_case("ww brings a hidden workspace of unloaded tabs from another window whole, and only the tab it selects loads", async () => {
    const tag = "p58b_un";
    const { window_id, name, workspace } = await window_with_hidden_workspace(tag);
    const left_at = await background(`browser.sessions.getWindowValue(${window_id}, "workspace_left_at")`);
    expect(Object.keys(left_at ?? {}).join() === workspace && left_at[workspace] > 0, `the window did not store when it left the workspace: ${JSON.stringify(left_at)}`);
    const before = (await tabs_with(tag)).filter((tab) => !tab.url.includes("_shown"));
    const unloaded = () => background(`Promise.all(${JSON.stringify(before.map((tab) => tab.id))}.map((id) => browser.tabs.get(id))).then((tabs) => tabs.filter((tab) => tab.discarded).length)`);
    await background(`browser.tabs.discard(${JSON.stringify(before.map((tab) => tab.id))})`);
    await poll_until("the three hidden tabs to unload", async () => (await unloaded()) === 3);
    expect((await tabs_with(tag)).filter((tab) => tab.hidden && tab.workspace === workspace).length === 3, "an unloaded tab lost its value or shows");
    await settle_focus({ tab_id: (await background(`browser.tabs.query({ active: true, windowId: ${main_id} }).then(([tab]) => tab.id)`)) });
    await press_keys("ww");
    await wait_cmdline((line) => line.open && line.value.startsWith("workspace.open"), "the picker to open");
    await type_in_line(name, { until: (line) => line.row_texts.some((row) => row.includes("in another window")), what: "the other window's workspace in the list" });
    await press_keys("-k", "Return");
    await poll_until("the three tabs to arrive shown in the main window", async () => {
      const moved = (await tabs_with(tag)).filter((tab) => !tab.url.includes("_shown"));
      return moved.length === 3 && moved.every((tab) => tab.window_id === main_id && !tab.hidden) && (await shown_in(main_id)) === workspace;
    });
    const moved = (await tabs_with(tag)).filter((tab) => !tab.url.includes("_shown"));
    const kept = ({ id, url, workspace: value }) => `${id} ${url} ${value}`;
    expect(JSON.stringify(moved.map(kept).sort()) === JSON.stringify(before.map(kept).sort()), `a tab lost its id, address or value: ${JSON.stringify(moved)}`);
    expect(moved.filter((tab) => tab.group === `${tag}_group`).length === 2, `the group did not move whole: ${JSON.stringify(moved)}`);
    await poll_until("the selected tab to load and the others to stay unloaded", async () => (await unloaded()) === 2);
    const loose = moved.find((tab) => tab.url.includes("_loose2"));
    await background(`browser.tabs.update(${loose.id}, { active: true })`);
    await poll_until("the loose tab to load with its history", async () => (await history_of(`${tag}_loose2`)) === 2);
    await background(`browser.windows.remove(${window_id})`);
    await settle_focus();
  });

  // Tab on a window.close line starts list mode on the other windows, and x closes the marked ones, highest number first. Closing 2 first would turn the old 3 into 2, so the windows that stay prove the order.
  await run_case("window list: x on two marked windows closes those two and no other", async () => {
    const window_ids = () => background(`browser.windows.getAll().then((windows) => windows.filter((window) => window.type === "normal" && !window.incognito).map((window) => window.id))`);
    // Windows left by the cases before are not under test, and a leftover would take a number.
    await background(`(async () => { for (const window of await browser.windows.getAll()) if (window.id !== ${main_id}) await browser.windows.remove(window.id); })()`);
    await poll_until("the other windows to close", async () => (await window_ids()).length === 1);
    const opened = [];
    for (const id of ["p58b_win_a", "p58b_win_b", "p58b_win_c"]) opened.push((await open_window(id)).window_id);
    await poll_until("windows 2, 3 and 4 to exist", async () => (await window_ids()).length === 4);
    const numbers = await window_ids();
    expect(JSON.stringify(numbers) === JSON.stringify([main_id, ...opened]), `the windows are not numbered in the order they opened: ${JSON.stringify([numbers, main_id, opened])}`);
    // The line sits in window 4, so it lists windows 1, 2 and 3. Windows 2 and 3 get the marks: closing 2 first would turn the old 3 into 2 and leave a window the case did not mark.
    await press_keys(":");
    await wait_cmdline((line) => line.ready, "the line");
    await type_in_line("window.close ", { until: (line) => line.row_texts.length === 3, what: "the three other windows in the list" });
    await press_keys("-k", "Tab");
    await wait_cmdline((line) => line.prompt === "window: " && line.selected !== null && line.note.startsWith("list: window"), "list mode on a window row");
    await press_keys("-k", "Down");
    await wait_cmdline((line) => String(line.selected) === "1", "the cursor on window 2");
    await press_keys("-k", "space");
    await wait_cmdline((line) => line.selected_tabs === 1, "window 2 to be selected");
    await press_keys("-k", "space");
    await wait_cmdline((line) => line.selected_tabs === 2, "window 3 to be selected");
    await press_keys("x");
    await poll_until("the two marked windows to close", async () => (await window_ids()).length === 2);
    expect(JSON.stringify(await window_ids()) === JSON.stringify([main_id, opened[2]]), `the wrong windows stayed: ${JSON.stringify(await window_ids())}`);
    // Closing window 4 takes its command line along.
    await background(`browser.windows.remove(${opened[2]})`);
    await poll_until("the last helper window to close", async () => (await window_ids()).length === 1);
    await settle_focus({ tab_id: home_tab_id });
  });
}
