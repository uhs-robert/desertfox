// The workspace close move of the browser module: closing a window whose workspaces hide tabs moves those tabs into the other window,
// where they stay hidden with their history, their workspace value and their tab group. Closed by windows.remove and by the close command.
// The first close wakes the dormant main window, and the second finds it with a workspace already shown.
import { module_steps } from "./browser_module_steps.mjs";
import { evaluate_in_background } from "./rdp.mjs";

export const areas = ["tabs"];

export async function run_cases(context) {
  const { rdp, extension_id, run_case, setup, expect, poll_until, events, wait_event, url_of, settle_focus, open_page, run_line, in_background, on_teardown } = context;
  const steps = module_steps(context);
  const { chrome } = steps;
  // Not `in_background`, which turns a script error into undefined.
  const background = (code) => evaluate_in_background(rdp, extension_id, code);

  // The teardown shows the hidden tabs before the harness closes them, and drops the values and names, as p58_workspaces does.
  on_teardown(async () => {
    await in_background(`(async () => {
      const tabs = await browser.tabs.query({});
      const hidden = tabs.filter((tab) => tab.hidden).map((tab) => tab.id);
      if (hidden.length > 0) await browser.tabs.show(hidden);
      for (const tab of tabs) await browser.sessions.removeTabValue(tab.id, "workspace");
      for (const window of await browser.windows.getAll()) for (const value of ["workspace_active", "workspace_previous", "workspace_left_at"]) await browser.sessions.removeWindowValue(window.id, value);
      await browser.storage.local.remove("desertfox_workspaces");
      await browser.storage.session.remove("desertfox_workspace_seen");
    })()`);
  });

  await setup("turn the module on", () => steps.turn_on_module());

  // A DesertFox test page in a new window, ready for keys. Returns the tab and window ids.
  async function open_window(id) {
    const mark = events.length;
    const opened = await background(`browser.windows.create({ url: ${JSON.stringify(url_of("page", id))} }).then((win) => ({ tab_id: win.tabs[0].id, window_id: win.id }))`);
    await wait_event(mark, (event) => event.type === "tree_read" && event.page_id === id, `content script ready on ${id}`, 8000);
    await settle_focus({ tab_id: opened.tab_id, keys_page_id: id });
    return opened;
  }
  // Firefox shows its hidden tabs panel at the first hide until the user answers Keep Tabs Hidden. Once answered it stays away.
  const answer_hidden_tabs_notice = () =>
    chrome(`(async () => {
      const panel = Services.wm.getMostRecentWindow("navigator:browser").document.getElementById("extension-notification-panel");
      if (panel?.state !== "open") return false;
      panel.querySelector("popupnotification:not([hidden])").button.click();
      return true;
    })()`);
  // Every tab whose address holds `tag`, read through the extension and from chrome: the window, hidden flags, values, group and history.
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
  // A loaded tab's history is its browser's own, because SessionStore's copy of a moved tab fills in later. A lazy tab has only SessionStore's.
  const chrome_tabs_with = (tag) =>
    chrome(`(async () => {
      const { SessionStore } = ChromeUtils.importESModule("moz-src:///browser/components/sessionstore/SessionStore.sys.mjs");
      const found = [];
      for (const w of Services.wm.getEnumerator("navigator:browser")) {
        for (const tab of w.gBrowser.tabs) {
          const lazy = !tab.linkedPanel;
          const history = lazy ? JSON.parse(SessionStore.getTabState(tab)).entries.length : tab.linkedBrowser.browsingContext?.sessionHistory?.count ?? null;
          const url = lazy ? JSON.parse(SessionStore.getTabState(tab)).entries.at(-1)?.url ?? "" : tab.linkedBrowser.currentURI.spec;
          if (!url.includes(${JSON.stringify(tag)})) continue;
          found.push({ url, lazy, hidden_by: SessionStore.getCustomTabValue(tab, "hiddenBy") || null, history });
        }
      }
      return found;
    })()`);
  const registry_names = () => background(`browser.storage.local.get("desertfox_workspaces").then((stored) => (stored.desertfox_workspaces?.workspaces ?? []).map((entry) => entry.name))`);

  // The main window's shown workspace and its active tab's workspace, null for a dormant window.
  const main_window_state = (main_id) =>
    background(`(async () => {
      const [active] = await browser.tabs.query({ active: true, windowId: ${main_id} });
      return { shown: (await browser.sessions.getWindowValue(${main_id}, "workspace_active")) ?? null, active_tab: (await browser.sessions.getTabValue(active.id, "workspace")) ?? null, active_hidden: active.hidden };
    })()`);

  const window_of = (window_id) => `ExtensionParent.apiManager.global.windowTracker.getWindow(${window_id}, null)`;
  const in_window = (window_id, code) =>
    chrome(`(async () => {
      const { ExtensionParent } = ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs");
      const win = ${window_of(window_id)};
      ${code}
    })()`);

  // A main window that is dormant before the close wakes after it. One that shows a workspace keeps it. The case reads which, so it runs alone too.
  // `discard` unloads the hidden tabs first, so the move takes tabbrowser's lazy-browser branch, as for a tab not loaded since a restart.
  // A new window whose first workspace holds a loose tab with two history entries and a group of two tabs, hidden behind a second workspace.
  async function window_with_hidden_workspace(tag) {
    const { tab_id: loose_id, window_id: closing_id } = await open_window(`${tag}_loose`);
    // A second page in the same tab, so the moved tab has history to keep.
    await open_page("page", `${tag}_loose2`, { new_tab: false });
    await open_page("page", `${tag}_g1`, { new_tab: true });
    await open_page("page", `${tag}_g2`, { new_tab: true });
    await background(`(async () => {
        const tabs = (await browser.tabs.query({ windowId: ${closing_id} })).filter((tab) => /${tag}_g[12]/.test(tab.url)).map((tab) => tab.id);
        const group_id = await browser.tabs.group({ tabIds: tabs, createProperties: { windowId: ${closing_id} } });
        await browser.tabGroups.update(group_id, { title: "${tag}_group" });
      })()`);
    await settle_focus();
    await run_line(`:workspace.new ${tag}_new`);
    await poll_until(
      "the first workspace's three tabs to hide",
      async () => {
        const tabs = await tabs_with(tag);
        return tabs.length === 3 && tabs.every((tab) => tab.hidden && tab.workspace !== null);
      },
      { timeout_ms: 8000 },
    );
    // The panel holds the focus, so it is answered when it shows. A profile that answered it before shows none.
    await poll_until("Firefox's hidden tabs panel", answer_hidden_tabs_notice, {
      timeout_ms: 2000,
      expected_timeout: true,
    }).catch(() => undefined);
    const before = await tabs_with(tag);
    const workspace = before[0].workspace;
    expect(
      before.every((tab) => tab.workspace === workspace),
      `the hidden tabs are in more than one workspace: ${JSON.stringify(before)}`,
    );
    const [workspace_name] = await background(`browser.storage.local.get("desertfox_workspaces").then((stored) => stored.desertfox_workspaces.workspaces.filter((entry) => entry.id === ${JSON.stringify(workspace)}).map((entry) => entry.name))`);
    return { loose_id, closing_id, before, workspace, workspace_name };
  }

  const close_case = (name, tag, close, { discard = false } = {}) =>
    run_case(name, async () => {
      const { loose_id, closing_id, before, workspace, workspace_name } = await window_with_hidden_workspace(tag);
      if (discard) {
        await background(`browser.tabs.discard(${JSON.stringify(before.map((tab) => tab.id))})`);
        await poll_until("the hidden tabs to unload", () => in_window(closing_id, `return win.gBrowser.tabs.filter((tab) => tab.hidden).every((tab) => !tab.linkedPanel);`));
      }

      const main_id = await background(`browser.windows.getAll().then((windows) => windows.find((win) => win.id !== ${closing_id}).id)`);
      const main_before = await main_window_state(main_id);
      await close(closing_id);
      await poll_until("the closed window to go", async () => !(await background(`browser.windows.getAll().then((windows) => windows.some((win) => win.id === ${closing_id}))`)), { timeout_ms: 8000 });
      await steps.wait_main_window_focus();

      const after = await tabs_with(tag);
      expect(after.length === 3, `the main window does not hold the three tabs: ${JSON.stringify(after)}`);
      expect(
        after.every((tab) => tab.window_id === main_id && tab.hidden && tab.workspace === workspace),
        `a moved tab is shown, elsewhere or lost its value: ${JSON.stringify(after)}`,
      );
      expect(!after.some((tab) => tab.id === loose_id), "the moved tab kept its id, so this Firefox moves it another way");
      const groups = after.map((tab) => tab.group);
      expect(groups.filter((group) => group === `${tag}_group`).length === 2 && groups.filter((group) => group === null).length === 1, `the group did not move whole: ${JSON.stringify(after)}`);
      // A lazy tab's history sits in SessionStore's data until it loads, and a loaded tab's in its browser.
      await poll_until("the loose tab's two history entries", async () => (await chrome_tabs_with(tag)).find((tab) => tab.url.includes(`${tag}_loose2`))?.history === 2, { timeout_ms: 3000 }).catch(async (error) => {
        throw new Error(`${error.message}: ${JSON.stringify(await chrome_tabs_with(tag))}`);
      });
      const in_chrome = await chrome_tabs_with(tag);
      expect(
        in_chrome.every((tab) => tab.hidden_by === "desertfox@uhs-robert"),
        `a moved tab is not hidden by DesertFox: ${JSON.stringify(in_chrome)}`,
      );
      if (discard)
        expect(
          in_chrome.every((tab) => tab.lazy),
          `a moved tab loaded: ${JSON.stringify(in_chrome)}`,
        );
      expect((await registry_names()).includes(workspace_name), `the workspace name ${workspace_name} is gone: ${JSON.stringify(await registry_names())}`);
      await poll_until(
        "the main window to show a workspace of its own",
        async () => {
          const now = await main_window_state(main_id);
          return now.shown !== null && now.shown !== workspace && now.active_tab === now.shown && !now.active_hidden;
        },
        { timeout_ms: 8000 },
      );
      const main_after = await main_window_state(main_id);
      if (main_before.shown !== null) expect(main_after.shown === main_before.shown, `the main window's workspace changed: ${JSON.stringify({ main_before, main_after })}`);
      expect(
        (await tabs_with(tag)).every((tab) => tab.hidden && tab.workspace === workspace),
        "the wake showed or retagged a moved tab",
      );
    });

  const remove_window = (window_id) => background(`browser.windows.remove(${window_id})`);
  await close_case("windows.remove of a window with a hidden workspace moves it hidden into the main window, which wakes when dormant", "p54wc_remove", remove_window);
  await close_case("the close window command on a window with a hidden workspace moves it hidden into the main window", "p54wc_command", (window_id) => in_window(window_id, `win.document.getElementById("cmd_closeWindow").doCommand();`));
  await close_case("hidden tabs that were unloaded move as lazy tabs with their values and history", "p54wc_lazy", remove_window, { discard: true });
  // Closing the last shown tab closes the window, and tabbrowser then refuses every adopt out of it, so the hidden tabs stay with the
  // closed window. They must keep their values there, so reopening the window brings the workspace back.
  await run_case("closing the window's last shown tab keeps its hidden workspace, values included, in the closed window", async () => {
    const tag = "p54wc_last_tab";
    const { closing_id, workspace } = await window_with_hidden_workspace(tag);
    // Each refused adopt opens and drops a blank tab in the target, so the move stops at the first one.
    const main_id = await background(`browser.windows.getAll().then((windows) => windows.find((win) => win.id !== ${closing_id}).id)`);
    on_teardown(() => chrome(`(async () => { Services.desertfox_key_test_unwatch_opens?.(); delete Services.desertfox_key_test_unwatch_opens; delete Services.desertfox_key_test_opens; })()`));
    await in_window(main_id, `Services.desertfox_key_test_opens = 0; const count = () => Services.desertfox_key_test_opens++; win.gBrowser.tabContainer.addEventListener("TabOpen", count); Services.desertfox_key_test_unwatch_opens = () => win.gBrowser.tabContainer.removeEventListener("TabOpen", count);`);
    await in_window(closing_id, `win.BrowserCommands.closeTabOrWindow();`);
    await poll_until("the closed window to go", async () => !(await background(`browser.windows.getAll().then((windows) => windows.some((win) => win.id === ${closing_id}))`)), { timeout_ms: 8000 });
    await steps.wait_main_window_focus();
    expect((await tabs_with(tag)).length === 0, "the hidden tabs moved, so this Firefox lets an adopt out of a window closed by its last tab");
    const opens = await chrome(`(async () => Services.desertfox_key_test_opens)()`);
    expect(opens === 1, `the move did not stop at the first refused adopt: ${opens} tabs opened in the main window`);
    await background(`browser.sessions.getRecentlyClosed({ maxResults: 1 }).then(([closed]) => browser.sessions.restore(closed.window.sessionId))`);
    await poll_until(
      "the reopened window's hidden tabs with their workspace",
      async () => {
        const tabs = await tabs_with(tag);
        return tabs.length === 3 && tabs.every((tab) => tab.hidden && tab.workspace === workspace);
      },
      { timeout_ms: 8000 },
    ).catch(async (error) => {
      throw new Error(`${error.message}: ${JSON.stringify(await tabs_with(tag))}`);
    });
    await steps.wait_main_window_focus();
  });
}
