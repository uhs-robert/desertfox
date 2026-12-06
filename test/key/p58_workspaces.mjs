// Key test cases of the workspace commands that need Firefox itself: the first new, which hides the home tab and meets Firefox's hidden tabs panel,
// and the required tabHide permission. A restart of the extension keeps the numbers and the previous workspace. run.mjs calls run_cases with its helpers.

import { evaluate_in_background, evaluate_in_chrome } from "./rdp.mjs";

export const areas = ["tabs", "cmdline"];

export async function run_cases({ rdp, extension_id, run_case, setup, expect, poll_until, open_page, settle_focus, press_keys, run_line, on_teardown, in_background, wait_reinject_report }) {
  // The debugger client does not carry undefined, so a missing value reads null.
  // Not `in_background`, which turns a script error into undefined.
  const read_window = () =>
    evaluate_in_background(rdp, extension_id, `(async () => {
      const [current] = await browser.tabs.query({ active: true, currentWindow: true });
      const tabs = await browser.tabs.query({ windowId: current.windowId });
      const names = ((await browser.storage.local.get("desertfox_workspaces")).desertfox_workspaces?.workspaces ?? []);
      return {
        active: (await browser.sessions.getWindowValue(current.windowId, "workspace_active")) ?? null,
        names: names.map((entry) => entry.name),
        ids: Object.fromEntries(names.map((entry) => [entry.name, entry.id])),
        tabs: await Promise.all(tabs.map(async (tab) => ({ id: tab.id, url: tab.url, hidden: tab.hidden, active: tab.active, workspace: (await browser.sessions.getTabValue(tab.id, "workspace")) ?? null }))),
      };
    })()`);
  // Firefox shows its hidden tabs panel at each hide until the user answers it, and the panel takes the focus from the page.
  // The case answers Keep Tabs Hidden, as a user does once. It reports whether the panel was open.
  const answer_hidden_tabs_notice = () =>
    evaluate_in_chrome(rdp, `(() => {
      const panel = Services.wm.getMostRecentWindow("navigator:browser").document.getElementById("extension-notification-panel");
      if (panel?.state !== "open") return false;
      panel.querySelector("popupnotification:not([hidden])").button.click();
      return true;
    })()`);
  const tab_with = (state, text) => state.tabs.find((tab) => tab.url.includes(text));

  // The teardown shows the hidden tabs, since the window outlives the piece. The values and names go too, so the next piece starts in a plain window.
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

  // An earlier piece in the shard that turned the browser module on stored the choice, and the cases below need Firefox to ask.
  await setup("Firefox has no stored Keep Tabs Hidden choice", () =>
    evaluate_in_chrome(rdp, `(async () => {
      const { ExtensionSettingsStore } = ChromeUtils.importESModule("resource://gre/modules/ExtensionSettingsStore.sys.mjs");
      await ExtensionSettingsStore.initialize();
      ExtensionSettingsStore.removeSetting("desertfox@uhs-robert", "tabHideNotification", "desertfox@uhs-robert");
    })()`));
  await setup("the home page takes keys", () => settle_focus());

  await run_case("the first workspace.new puts the open tab in workspace 1, opens a tab for the new one and hides the home tab", async () => {
    const home_id = tab_with(await read_window(), "home_p58").id;
    await run_line(":workspace.new mail");
    await poll_until("the home tab to hide in workspace 1", async () => {
      const now = await read_window();
      return now.names.join() === "1,mail" && now.tabs.find((tab) => tab.id === home_id)?.hidden === true;
    });
    const state = await read_window();
    await poll_until("Firefox's hidden tabs panel to show", answer_hidden_tabs_notice);
    const home = state.tabs.find((tab) => tab.id === home_id);
    const fresh = state.tabs.find((tab) => tab.active);
    expect(home.workspace === state.ids["1"], `the home tab is in ${home.workspace}`);
    expect(fresh.workspace === state.ids.mail && state.active === state.ids.mail, `the new tab or the window is not in mail: ${JSON.stringify(state)}`);
  });

  // Firefox 161 resolves remove with true for a required permission and still holds it, so nothing can strand the hidden tabs.
  await run_case("permissions.remove of the required tabHide changes nothing", async () => {
    const outcome = await evaluate_in_background(rdp, extension_id, `(async () => {
      let removed;
      try { removed = await browser.permissions.remove({ permissions: ["tabHide"] }); } catch (error) { removed = "rejected: " + error.message; }
      return { removed, held: await browser.permissions.contains({ permissions: ["tabHide"] }) };
    })()`);
    expect(outcome.held === true, `tabHide was removed: ${JSON.stringify(outcome)}`);
  });

  await run_case("after a restart of the extension the numbers and the previous workspace are the same, and wl goes back", async () => {
    const stored = () =>
      in_background(`(async () => {
        const [current] = await browser.tabs.query({ active: true, currentWindow: true });
        return {
          registry: (await browser.storage.local.get("desertfox_workspaces")).desertfox_workspaces,
          shown: (await browser.sessions.getWindowValue(current.windowId, "workspace_active")) ?? null,
          previous: (await browser.sessions.getWindowValue(current.windowId, "workspace_previous")) ?? null,
        };
      })()`);
    // The cases before it are gone, so it makes its own previous workspace: a page in mail, then back to workspace 1.
    await open_page("page", "p58_mail", { new_tab: true });
    await poll_until("the mail page to join mail", async () => {
      const now = await read_window();
      return tab_with(now, "p58_mail")?.workspace === now.ids.mail;
    });
    await run_line(":workspace.switch 1");
    await poll_until("the home tab to come back", async () => {
      const now = await read_window();
      return tab_with(now, "home_p58")?.active === true && now.active === now.ids["1"];
    });
    await settle_focus();
    const before = await stored();
    expect(before.previous !== null && before.previous !== before.shown, `the case needs a previous workspace: ${JSON.stringify(before)}`);
    await in_background(`browser.storage.local.remove("desertfox_reinject_report")`);
    await run_line(":debug.restart");
    await wait_reinject_report();
    await poll_until("the hidden tabs to hide again", async () => {
      const now = await read_window();
      return now.tabs.every((tab) => tab.hidden === (tab.workspace !== null && tab.workspace !== before.shown));
    });
    expect(JSON.stringify(await stored()) === JSON.stringify(before), `the restart changed ${JSON.stringify(before)} to ${JSON.stringify(await stored())}`);
    await settle_focus();
    await press_keys("wl");
    await poll_until("wl to show the previous workspace", async () => (await stored()).shown === before.previous);
    await settle_focus();
  }, { setup: true });
}
