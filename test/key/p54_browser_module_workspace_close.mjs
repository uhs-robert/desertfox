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
      for (const window of await browser.windows.getAll()) await browser.sessions.removeWindowValue(window.id, "workspace_active");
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
  // The history is the swapped browser's own. SessionStore's copy of a moved tab fills in later.
  const chrome_tabs_with = (tag) =>
    chrome(`(async () => {
      const { SessionStore } = ChromeUtils.importESModule("moz-src:///browser/components/sessionstore/SessionStore.sys.mjs");
      const found = [];
      for (const w of Services.wm.getEnumerator("navigator:browser")) {
        for (const tab of w.gBrowser.tabs) {
          if (!tab.linkedBrowser.currentURI.spec.includes(${JSON.stringify(tag)})) continue;
          found.push({ url: tab.linkedBrowser.currentURI.spec, hidden_by: SessionStore.getCustomTabValue(tab, "hiddenBy") || null, history: tab.linkedBrowser.browsingContext?.sessionHistory?.count ?? null });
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

  // `main_dormant`: the main window has no workspace before the close, so the move wakes it.
  const close_case = (name, tag, close, { main_dormant }) =>
    run_case(name, async () => {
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
      await poll_until("the first workspace's three tabs to hide", async () => {
        const tabs = await tabs_with(tag);
        return tabs.length === 3 && tabs.every((tab) => tab.hidden && tab.workspace !== null);
      }, { timeout_ms: 8000 });
      // The panel holds the focus, so it is answered when it shows. A profile that answered it before shows none.
      await poll_until("Firefox's hidden tabs panel", answer_hidden_tabs_notice, { timeout_ms: 2000, expected_timeout: true }).catch(() => undefined);
      const before = await tabs_with(tag);
      const workspace = before[0].workspace;
      expect(before.every((tab) => tab.workspace === workspace), `the hidden tabs are in more than one workspace: ${JSON.stringify(before)}`);
      const [workspace_name] = await background(`browser.storage.local.get("desertfox_workspaces").then((stored) => stored.desertfox_workspaces.workspaces.filter((entry) => entry.id === ${JSON.stringify(workspace)}).map((entry) => entry.name))`);

      const main_id = await background(`browser.windows.getAll().then((windows) => windows.find((win) => win.id !== ${closing_id}).id)`);
      const main_before = await main_window_state(main_id);
      expect((main_before.shown === null) === main_dormant, `the main window is ${main_dormant ? "not dormant" : "dormant"} before the close: ${JSON.stringify(main_before)}`);
      await close(closing_id);
      await poll_until("the closed window to go", async () => !(await background(`browser.windows.getAll().then((windows) => windows.some((win) => win.id === ${closing_id}))`)), { timeout_ms: 8000 });
      await steps.wait_main_window_focus();

      const after = await tabs_with(tag);
      expect(after.length === 3, `the main window does not hold the three tabs: ${JSON.stringify(after)}`);
      expect(after.every((tab) => tab.window_id === main_id && tab.hidden && tab.workspace === workspace), `a moved tab is shown, elsewhere or lost its value: ${JSON.stringify(after)}`);
      expect(!after.some((tab) => tab.id === loose_id), "the moved tab kept its id, so this Firefox moves it another way");
      const groups = after.map((tab) => tab.group);
      expect(groups.filter((group) => group === `${tag}_group`).length === 2 && groups.filter((group) => group === null).length === 1, `the group did not move whole: ${JSON.stringify(after)}`);
      const in_chrome = await chrome_tabs_with(tag);
      expect(in_chrome.every((tab) => tab.hidden_by === "desertfox@uhs-robert"), `a moved tab is not hidden by DesertFox: ${JSON.stringify(in_chrome)}`);
      const loose = in_chrome.find((tab) => tab.url.includes(`${tag}_loose2`));
      expect(loose?.history === 2, `the loose tab lost its history: ${JSON.stringify(in_chrome)}`);
      expect((await registry_names()).includes(workspace_name), `the workspace name ${workspace_name} is gone: ${JSON.stringify(await registry_names())}`);
      // The reconcile after the close wakes a dormant main window: its own tabs become a shown workspace of their own.
      await poll_until("the main window to show a workspace of its own", async () => {
        const now = await main_window_state(main_id);
        return now.shown !== null && now.shown !== workspace && now.active_tab === now.shown && !now.active_hidden;
      }, { timeout_ms: 8000 });
      const main_after = await main_window_state(main_id);
      if (!main_dormant) expect(main_after.shown === main_before.shown, `the main window's workspace changed: ${JSON.stringify({ main_before, main_after })}`);
      expect((await tabs_with(tag)).every((tab) => tab.hidden && tab.workspace === workspace), "the wake showed or retagged a moved tab");
    });

  await close_case("windows.remove of a window with a hidden workspace moves it hidden into the dormant main window, which wakes", "p54wc_remove", (window_id) => background(`browser.windows.remove(${window_id})`), { main_dormant: true });
  await close_case("the close window command on a window with a hidden workspace moves it hidden into the main window, whose workspace stays", "p54wc_command", (window_id) =>
    chrome(`(async () => {
      const { ExtensionParent } = ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs");
      const win = ExtensionParent.apiManager.global.windowTracker.getWindow(${window_id}, null);
      win.document.getElementById("cmd_closeWindow").doCommand();
    })()`),
    { main_dormant: false },
  );
}
