// Key test cases of the workspace commands that need Firefox itself: the first new, which hides the home tab and meets Firefox's hidden tabs panel,
// a page opened in a workspace, a hidden tab that something else activates, 3w< and 3w>, the required tabHide permission, and a row close of the last shown tab.
// A restart of the extension keeps the numbers and the previous workspace. run.mjs calls run_cases with its helpers.

import { evaluate_in_background, evaluate_in_chrome } from "./rdp.mjs";

export const areas = ["tabs", "cmdline"];

export async function run_cases({ rdp, extension_id, run_case, setup, expect, poll_until, open_page, settle_focus, press_keys, wait_cmdline, type_in_line, run_line, on_teardown, in_background, wait_reinject_report }) {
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
  }, { setup: true });

  await run_case("a page opened in mail joins mail, and workspace.switch 1 goes back to the home tab and hides mail", async () => {
    await open_page("page", "p58_mail", { new_tab: true });
    await poll_until("the mail page to join mail", async () => {
      const now = await read_window();
      return tab_with(now, "p58_mail")?.workspace === now.ids.mail;
    });
    const mail_id = tab_with(await read_window(), "p58_mail").id;
    await run_line(":workspace.switch 1");
    await poll_until("the home tab to come back and mail to hide", async () => {
      const now = await read_window();
      return tab_with(now, "home_p58")?.active === true && now.tabs.find((tab) => tab.id === mail_id)?.hidden === true && now.active === now.ids["1"];
    });
    await settle_focus();
  }, { setup: true });

  await run_case("activating a hidden mail tab from outside moves the window to mail and hides workspace 1", async () => {
    const home_id = tab_with(await read_window(), "home_p58").id;
    const mail_id = tab_with(await read_window(), "p58_mail").id;
    await in_background(`browser.tabs.update(${mail_id}, { active: true })`);
    await poll_until("the window to follow the activated tab", async () => {
      const now = await read_window();
      return now.active === now.ids.mail && now.tabs.find((tab) => tab.id === home_id)?.hidden === true;
    });
    await settle_focus();
  }, { setup: true });

  await run_case("3w< carries the shown workspace past three others in one step, and 3w> carries it back", async () => {
    // Two more workspaces make four, and each new one is shown and numbered last.
    await run_line(":workspace.new p58_a");
    await poll_until("p58_a to show", async () => { const now = await read_window(); return now.active === now.ids.p58_a; });
    await answer_hidden_tabs_notice();
    await open_page("page", "p58_numbers_a", { new_tab: true });
    await run_line(":workspace.new p58_b");
    await poll_until("p58_b to show", async () => { const now = await read_window(); return now.active === now.ids.p58_b; });
    await answer_hidden_tabs_notice();
    await open_page("page", "p58_numbers_b", { new_tab: true });
    const numbers_by_id = () => in_background(`browser.storage.local.get("desertfox_workspaces").then((stored) => Object.fromEntries(stored.desertfox_workspaces.workspaces.map((entry) => [entry.id, entry.num])))`);
    const before = await numbers_by_id();
    const shown = (await read_window()).active;
    const line = Object.keys(before).sort((a, b) => before[a] - before[b]);
    expect(line.length >= 4 && line.at(-1) === shown, `the case needs the shown workspace last of four: ${JSON.stringify(before)}`);
    const carried = line.toSpliced(-1).toSpliced(-3, 0, shown);
    await press_keys("3w<");
    await poll_until("the shown workspace to stand three places earlier", async () => {
      const now = await numbers_by_id();
      return carried.every((id, at) => now[id] === before[line[at]]);
    });
    await press_keys("3w>");
    await poll_until("3w> to undo it", async () => {
      const now = await numbers_by_id();
      return line.every((id) => now[id] === before[id]);
    });
    await run_line(":workspace.switch mail");
    await poll_until("mail to show again", async () => { const now = await read_window(); return now.active === now.ids.mail; });
    await settle_focus();
  }, { setup: true });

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

  await run_case("a row close of the last shown tab shows the workspace used last, and the window stays", async () => {
    await settle_focus();
    await run_line(":workspace.new p58_last");
    await poll_until("the new workspace to show", async () => {
      const now = await read_window();
      return now.ids.p58_last !== undefined && now.active === now.ids.p58_last;
    });
    await open_page("page", "p58_row", { new_tab: true });
    await poll_until("the page to join the new workspace", async () => {
      const now = await read_window();
      return now.active === now.ids.p58_last && tab_with(now, "p58_row")?.workspace === now.ids.p58_last;
    });
    const before = await read_window();
    const row_id = tab_with(before, "p58_row").id;
    const others = before.tabs.filter((tab) => tab.workspace === before.ids.p58_last && tab.id !== row_id).map((tab) => tab.id);
    await in_background(`browser.tabs.remove(${JSON.stringify(others)})`);
    await poll_until("the page to be the only shown tab", async () => (await read_window()).tabs.filter((tab) => !tab.hidden).length === 1);
    const hidden = (await read_window()).tabs.filter((tab) => tab.hidden).map((tab) => tab.id);
    expect(hidden.length > 0, "the case needs a hidden workspace");
    await settle_focus();
    await press_keys(":");
    await wait_cmdline((line) => line.ready, "the line");
    await type_in_line("tab p58_row", { until: (line) => line.row_texts.some((row) => row.includes("p58_row")) });
    await press_keys("-k", "Tab");
    await wait_cmdline((line) => line.prompt === "tab: " && line.selected !== null && line.note.startsWith("list: tab"), "list mode on the highlighted row");
    await press_keys("x");
    await poll_until("the row's tab to close", () => in_background(`browser.tabs.get(${row_id}).then(() => false, () => true)`));
    const open = await in_background(`browser.tabs.query({}).then((tabs) => tabs.map((tab) => tab.id))`);
    expect(hidden.every((id) => open.includes(id)), `the hidden tabs closed too: ${JSON.stringify({ hidden, open })}`);
    await poll_until("another workspace to show", async () => {
      const now = await read_window();
      return now.active !== before.ids.p58_last && now.tabs.some((tab) => tab.active && !tab.hidden && hidden.includes(tab.id));
    });
    await settle_focus();
  });

  // Tab on a workspace line starts list mode: x closes the highlighted workspace, r renames it and n numbers it, through the value picker.
  await run_case("workspace list: x closes, r renames and n numbers the highlighted workspace", async () => {
    const registry = () => in_background(`browser.storage.local.get("desertfox_workspaces").then((stored) => stored.desertfox_workspaces.workspaces.map((entry) => [entry.name, entry.num]))`);
    // Escape goes back to typing, then hides the list, then closes the line. The harness's close_cmdline does not see the first step, because the list and the text stay as they were.
    const leave_line = async () => {
      await press_keys("-k", "Escape");
      const typing = await wait_cmdline((state) => state.prompt !== "workspace: ", "Escape to go back to typing");
      await press_keys("-k", "Escape");
      const next = await wait_cmdline((state) => JSON.stringify(state) !== JSON.stringify(typing), "the second Escape to change the line");
      if (!next.open) return;
      await press_keys("-k", "Escape");
      await wait_cmdline((state) => !state.open, "Escape to close the line");
    };
    const list_on = async (line, word) => {
      await settle_focus();
      await press_keys(":");
      await wait_cmdline((state) => state.ready, "the line");
      await type_in_line(`${line} ${word}`, { until: (state) => state.row_texts.some((row) => row.includes(word)) });
      await press_keys("-k", "Tab");
      await wait_cmdline((state) => state.prompt === "workspace: " && state.selected !== null && state.note.startsWith("list: workspace"), `list mode on ${word}`);
    };
    // The setup cases made p58_a and p58_b (the 3w< case), which hide with a tab each and show in the lists.
    const before = await read_window();
    expect(["p58_a", "p58_b"].every((name) => before.names.includes(name) && before.active !== before.ids[name]), `the case needs p58_a and p58_b hidden: ${JSON.stringify(before.names)}`);
    await list_on("workspace.close", "p58_a");
    await press_keys("x");
    await poll_until("p58_a to close", async () => !(await read_window()).names.includes("p58_a"));
    await leave_line();
    await list_on("workspace.switch", "p58_b");
    await press_keys("r");
    await wait_cmdline((state) => state.prompt === "name: ", "the rename picker");
    await type_in_line("p58_b_renamed");
    await press_keys("-k", "Return");
    await poll_until("p58_b to take the new name", async () => (await read_window()).names.includes("p58_b_renamed") && !(await read_window()).names.includes("p58_b"));
    await wait_cmdline((state) => state.prompt === "workspace: " && state.selected !== null, "list mode back on the renamed row");
    await press_keys("n");
    await wait_cmdline((state) => state.prompt === "number: ", "the number picker");
    await type_in_line("41");
    await press_keys("-k", "Return");
    await poll_until("p58_b_renamed to take number 41", async () => (await registry()).some(([name, num]) => name === "p58_b_renamed" && num === 41));
    await leave_line();
    await settle_focus();
  });
}
