// Key test cases of moving workspaces between windows: ww brings a hidden workspace of another window with its history, values and
// tab group, a brought workspace of unloaded tabs stays whole, wm sends the current tab to a hidden one of another window and steps over the one shown there, a key for a workspace another window shows is refused, Wc moves the hidden workspaces out first, where they arrive hidden, and
// a close of every shown tab (dd, tab.act --close and --close --force on a selection, tgD) shows the window's other workspace and keeps the window. run.mjs calls run_cases with its helpers.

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
  const workspace_id = (name) => background(`browser.storage.local.get("desertfox_workspaces").then((stored) => (stored.desertfox_workspaces?.workspaces ?? []).find((entry) => entry.name === ${JSON.stringify(name)})?.id ?? null)`);
  const shown_in = (window_id) => background(`browser.sessions.getWindowValue(${window_id}, "workspace_active").then((value) => value ?? null)`);
  const window_open = (window_id) => background(`browser.windows.getAll().then((windows) => windows.some((win) => win.id === ${window_id}))`);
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

  await run_case("ww on a workspace another window shows is refused with a notice, makes no focus request and moves nothing", async () => {
    const [shown_tab] = await tabs_with("p58b_mv_shown");
    await settle_focus();
    await press_keys("ww");
    await wait_cmdline((line) => line.open && line.value.startsWith("workspace.open"), "the picker to open");
    await type_in_line("p58b_mv_shown", { until: (line) => line.row_texts.length === 1 && line.row_texts[0].includes("shown in another window"), what: "the row of the other window's workspace" });
    // The test compositor ignores a window's request for the focus, so the case reads the requests DesertFox makes.
    const spied = await background(`(() => {
      const windows = browser.windows;
      globalThis.p58_window_update = windows.update;
      globalThis.p58_focus_calls = [];
      Object.defineProperty(windows, "update", { configurable: true, writable: true, value: (id, info) => (globalThis.p58_focus_calls.push({ id, focused: info?.focused === true }), globalThis.p58_window_update.call(windows, id, info)) });
      return windows.update !== globalThis.p58_window_update;
    })()`);
    on_teardown(() => background(`globalThis.p58_window_update && Object.defineProperty(browser.windows, "update", { configurable: true, writable: true, value: globalThis.p58_window_update })`));
    expect(spied, "the case could not watch windows.update");
    await press_keys("-k", "Return");
    await poll_until("the refusal notice", async () => /is shown in another window/.test(await toast_text()));
    const calls = await background(`globalThis.p58_focus_calls`);
    expect(!calls.some((call) => call.id === side.window_id && call.focused), `a focus request went to the other window: ${JSON.stringify(calls)}`);
    const [after] = await tabs_with("p58b_mv_shown");
    expect(after.window_id === shown_tab.window_id && !after.hidden, `the shown workspace moved: ${JSON.stringify(after)}`);
  });

  await run_case("the w panel lists the workspace another window shows as dim, with the reason in words", async () => {
    await settle_focus({ tab_id: home_tab_id });
    await press_keys("w");
    const text = () => in_active_tab(`((root) => [...(root?.children ?? [])].filter((node) => node.localName !== "style").map((node) => node.textContent).join(""))([...document.documentElement.children].find((child) => child.hasAttribute("data-desertfox-whichkey"))?.openOrClosedShadowRoot)`);
    await poll_until("the panel to say that the other window shows a workspace", async () => /\(\d+\) shown in another window/.test(await text()));
    const dim = await in_active_tab(`[...document.documentElement.children].find((child) => child.hasAttribute("data-desertfox-whichkey"))?.openOrClosedShadowRoot?.querySelectorAll(".row.muted").length ?? 0`);
    expect(dim === 1, `${dim} dim rows`);
    await press_keys("-k", "Escape");
  });

  await run_case("the number key of a workspace another window shows gives the notice, makes no focus request and moves nothing", async () => {
    await poll_until("the earlier notice to go", async () => !/is shown in another window/.test(await toast_text()), { timeout_ms: 15000 });
    await settle_focus({ tab_id: home_tab_id });
    const [shown_tab] = await tabs_with("p58b_mv_shown");
    const num = await background(`browser.storage.local.get("desertfox_workspaces").then((stored) => stored.desertfox_workspaces.workspaces.find((entry) => entry.id === ${JSON.stringify(shown_tab.workspace)}).num)`);
    const shown_here = await shown_in(main_id);
    await background(`globalThis.p58_focus_calls = []`);
    await press_keys(`w${num}`);
    await poll_until("the refusal notice", async () => /Workspace p58b_mv_shown is shown in another window/.test(await toast_text()));
    const calls = await background(`globalThis.p58_focus_calls`);
    expect(!calls.some((call) => call.focused), `a focus request: ${JSON.stringify(calls)}`);
    const [after] = await tabs_with("p58b_mv_shown");
    expect(after.window_id === shown_tab.window_id && !after.hidden && (await shown_in(main_id)) === shown_here, `something moved: ${JSON.stringify(after)}`);
  });

  await run_case("wl goes back and forth in each window and leaves the other window alone", async () => {
    const back_and_forth = async (window_id, other_id, settle) => {
      const previous = await background(`browser.sessions.getWindowValue(${window_id}, "workspace_previous")`);
      const shown = await shown_in(window_id);
      const other = await shown_in(other_id);
      expect(previous && previous !== shown, `the window has no previous workspace: ${previous}`);
      for (const target of [previous, shown]) {
        await settle(target);
        await press_keys("wl");
        await poll_until("wl to show the previous workspace", async () => (await shown_in(window_id)) === target);
      }
      expect((await shown_in(other_id)) === other, "wl changed the other window");
    };
    const settle_active = (window_id) => async () => {
      const [tab] = await background(`browser.tabs.query({ windowId: ${window_id}, active: true }).then((tabs) => tabs.map((tab) => tab.id))`);
      await settle_focus({ tab_id: tab });
    };
    await settle_active(main_id)();
    await back_and_forth(main_id, side.window_id, settle_active(main_id));
    await settle_active(side.window_id)();
    await run_line(":workspace.new p58b_side");
    await poll_until("the side window to show p58b_side", async () => (await shown_in(side.window_id)) === (await workspace_id("p58b_side")));
    await open_page("page", "p58b_side_page", { new_tab: true });
    await back_and_forth(side.window_id, main_id, settle_active(side.window_id));
    await settle_active(main_id)();
  });

  await run_case("wm sends the current tab to a workspace another window hides, steps over the one shown there, and no window takes the focus", async () => {
    const hidden = await background(`(async () => {
      const entries = (await browser.storage.local.get("desertfox_workspaces")).desertfox_workspaces.workspaces;
      return entries.find((entry) => entry.name === "p58b_mv_shown");
    })()`);
    expect((await shown_in(side.window_id)) !== hidden.id, "the case needs p58b_mv_shown hidden in the side window");
    await open_page("page", "p58b_sent", { new_tab: true });
    await settle_focus();
    await background(`globalThis.p58_focus_calls = []`);
    await press_keys("wm");
    const line = await wait_cmdline((now) => now.open && now.value === "tab.act --workspace " && now.row_texts.some((row) => row.includes("p58b_mv_shown")), "the send picker to list the other window's workspaces");
    const muted_at = line.row_texts.findIndex((row) => row.includes("p58b_side"));
    expect(muted_at === line.row_texts.length - 1 && line.row_texts[muted_at].includes("shown in another window"), `the shown one is not the last row: ${JSON.stringify(line.row_texts)}`);
    // With one selectable row, a later Tab may stay on it, so only then the value need not change.
    const selectable_rows = line.row_texts.length - 1;
    let value_before = line.value;
    for (let press = 0; press < line.row_texts.length; press++) {
      await press_keys("-k", "Tab");
      const must_change = press === 0 || selectable_rows > 1;
      const now = await wait_cmdline((after) => after.open && (!must_change || after.value !== value_before), "Tab to move the preview");
      value_before = now.value;
      expect(!now.value.includes("p58b_side"), `Tab took the workspace another window shows: ${now.value}`);
    }
    await press_keys("-k", "Escape");
    await wait_cmdline((now) => !now.open || !now.list_open, "Escape to close the list");
    await press_keys("-k", "Escape");
    await wait_cmdline((now) => !now.open, "the line to close");
    await settle_focus();
    await press_keys("wm");
    await wait_cmdline((now) => now.open && now.value === "tab.act --workspace ", "the send picker");
    await type_in_line("p58b_mv_shown", { until: (now) => now.row_texts.length === 1, what: "the row of the hidden workspace" });
    await press_keys("-k", "Return");
    await poll_until("the tab to arrive hidden in the side window", async () => {
      const sent = await tabs_with("p58b_sent");
      return sent.length === 1 && sent[0].window_id === side.window_id && sent[0].hidden && sent[0].workspace === hidden.id;
    });
    await poll_until("the toast of a send to another window", async () => /Sent 1 tab to p58b_mv_shown in another window/.test(await toast_text()));
    const calls = await background(`globalThis.p58_focus_calls`);
    expect(!calls.some((call) => call.focused), `a focus request: ${JSON.stringify(calls)}`);
    await settle_focus();
  });

  // The main window shows a workspace of its own by now, so the moved tabs must arrive hidden there and stay so.
  await run_case("Wc on a window with a hidden workspace moves it hidden into the window used last", async () => {
    const tag = "p58b_wc";
    const closing = await window_with_hidden_workspace(tag);
    const main_shown = await shown_in(main_id);
    await settle_focus({ keys_page_id: `${tag}_shown` });
    await press_keys("Wc");
    await poll_until("the window to close", async () => !(await window_open(closing.window_id)), { timeout_ms: 8000 }).catch(async (error) => {
      throw new Error(`${error.message}: ${JSON.stringify({ tabs: await tabs_with(tag), windows: await background(`browser.windows.getAll({ populate: true }).then((all) => all.map((win) => ({ id: win.id, tabs: win.tabs.map((tab) => [tab.url.slice(-24), tab.hidden, tab.active]) })))`) })}`);
    });
    const after = await tabs_with(tag);
    const moved = after.filter((tab) => !tab.url.includes("_shown"));
    expect(moved.length === 3, `the main window does not hold the three tabs: ${JSON.stringify(after)}`);
    expect(
      moved.every((tab) => tab.window_id === main_id && tab.hidden && tab.workspace === closing.workspace),
      `a moved tab is shown, elsewhere or lost its value: ${JSON.stringify(moved)}`,
    );
    expect(moved.filter((tab) => tab.group === `${tag}_group`).length === 2, `the group did not move whole: ${JSON.stringify(moved)}`);
    expect((await shown_in(main_id)) === main_shown, "the main window's shown workspace changed");
    expect((await workspace_id(closing.name)) === closing.workspace, `the workspace ${closing.name} lost its name`);
    await settle_focus({ tab_id: (await background(`browser.tabs.query({ active: true, windowId: ${main_id} }).then(([tab]) => tab.id)`)) });
  });

  await run_case("Wc into a window with only a pinned tab keeps that tab selected, opens one tab there without selecting it and moves the workspace hidden", async () => {
    const pinned = await open_window("p58b_pin");
    await background(`browser.tabs.update(${pinned.tab_id}, { pinned: true })`);
    const tag = "p58b_wcpin";
    const closing = await window_with_hidden_workspace(tag);
    await settle_focus({ keys_page_id: `${tag}_shown` });
    await press_keys("Wc");
    await poll_until("the window to close", async () => !(await window_open(closing.window_id)), { timeout_ms: 8000 });
    const moved = (await tabs_with(tag)).filter((tab) => !tab.url.includes("_shown"));
    expect(
      moved.length === 3 && moved.every((tab) => tab.window_id === pinned.window_id && tab.hidden && tab.workspace === closing.workspace),
      `the moved tabs are not whole and hidden in the pinned window: ${JSON.stringify(moved)}`,
    );
    const shown = await shown_in(pinned.window_id);
    expect(shown !== null && shown !== closing.workspace, `the pinned window shows ${shown}`);
    const in_view = await background(`(async () => {
      const tabs = (await browser.tabs.query({ windowId: ${pinned.window_id} })).filter((tab) => !tab.hidden);
      return Promise.all(tabs.map(async (tab) => ({ id: tab.id, active: tab.active, pinned: tab.pinned, workspace: (await browser.sessions.getTabValue(tab.id, "workspace")) ?? null })));
    })()`);
    expect(
      in_view.length === 2 && in_view[0].id === pinned.tab_id && in_view[0].active && in_view[0].pinned && !in_view[1].active && in_view[1].workspace === shown,
      `the window does not show its pinned tab and one new tab: ${JSON.stringify(in_view)}`,
    );
    await background(`browser.windows.remove(${pinned.window_id})`);
    await settle_focus({ tab_id: (await background(`browser.tabs.query({ active: true, windowId: ${main_id} }).then(([tab]) => tab.id)`)) });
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

  // Every shown tab closes: the window stays open and shows its hidden workspace, whose own tabs all come back.
  const last_tab_case = (name, tag, press) =>
    run_case(name, async () => {
      const { window_id, workspace, name: hidden_name } = await window_with_hidden_workspace(tag);
      await settle_focus({ keys_page_id: `${tag}_shown` });
      await press(tag);
      await poll_until("the window to show its other workspace", async () => (await shown_in(window_id)) === workspace && (await tabs_with(`${tag}_shown`)).length === 0, { timeout_ms: 8000 });
      const left = await tabs_with(tag);
      expect(left.length === 3 && left.every((tab) => tab.window_id === window_id && !tab.hidden && tab.workspace === workspace), `the other workspace is not whole and shown: ${JSON.stringify(left)}`);
      await poll_until("the closed workspace's name to drop", async () => (await workspace_id(`${tag}_shown`)) === null);
      expect((await workspace_id(hidden_name)) === workspace, "the shown workspace lost its name");
      await background(`browser.windows.remove(${window_id})`);
    });
  // The second shown tab opens active and the first joins it in Firefox's selection, as a Ctrl-click would. The command line closes the selection, as the strip's `d` and `D` do.
  const selection_close = (flags) => async (tag) => {
    await open_page("page", `${tag}_shown2`, { new_tab: true });
    await background(`browser.tabs.query({ lastFocusedWindow: true }).then((tabs) => Promise.all(tabs.filter((tab) => tab.url.includes("${tag}_shown") && !tab.active).map((tab) => browser.tabs.update(tab.id, { highlighted: true, active: false }))))`);
    await poll_until("both shown tabs selected", async () => (await background(`browser.tabs.query({ lastFocusedWindow: true, highlighted: true }).then((tabs) => tabs.length)`)) === 2);
    await run_line(`:tab.act --close${flags}`);
  };
  await last_tab_case("dd on the last shown tab shows the other workspace and keeps the window", "p58b_dd", () => press_keys("dd"));
  await last_tab_case("3dd ends with the workspace and closes no tab of the one shown next", "p58b_count", () => press_keys("3dd"));
  await last_tab_case("tab.act --close on a selection of every shown tab shows the other workspace and keeps the window", "p58b_gvd", selection_close(""));
  await last_tab_case("tab.act --close --force on a selection of every shown tab shows the other workspace and keeps the window", "p58b_gvs", selection_close(" --force"));
  await last_tab_case("tgD on a group of every shown tab shows the other workspace and keeps the window", "p58b_tgd", async (tag) => {
    const [shown] = await tabs_with(`${tag}_shown`);
    await background(`browser.tabs.group({ tabIds: [${shown.id}], createProperties: { windowId: ${shown.window_id} } })`);
    await settle_focus();
    await press_keys("tgD");
  });
}
