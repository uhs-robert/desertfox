// Key test cases of the workspace commands: the first new, a tab opened in a workspace, switch,
// a hidden tab that something else activates, and rename. run.mjs calls run_cases with its helpers.

import { evaluate_in_background, evaluate_in_chrome } from "./rdp.mjs";

export const areas = ["tabs", "cmdline"];

export async function run_cases({ rdp, extension_id, run_case, setup, expect, poll_until, open_page, settle_focus, press_keys, wait_cmdline, type_in_line, close_cmdline, run_line, on_teardown, in_background, in_active_tab, clear_notices }) {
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
  // The toast host can stay from an earlier toast, so a case reads the text, not the host's arrival. It sits in a closed shadow root.
  const toast_text = () => in_active_tab(`[...document.documentElement.children].find((child) => child.style.zIndex === "2147483645")?.openOrClosedShadowRoot?.textContent ?? ""`);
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
      for (const window of await browser.windows.getAll()) await browser.sessions.removeWindowValue(window.id, "workspace_active");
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

  let home_id;
  await run_case("the first workspace.new puts the open tab in workspace 1, opens a tab for the new one and hides the home tab", async () => {
    home_id = tab_with(await read_window(), "home_p58").id;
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
  });

  await run_case("activating a hidden mail tab from outside moves the window to mail and hides workspace 1", async () => {
    const mail_id = tab_with(await read_window(), "p58_mail").id;
    await in_background(`browser.tabs.update(${mail_id}, { active: true })`);
    await poll_until("the window to follow the activated tab", async () => {
      const now = await read_window();
      return now.active === now.ids.mail && now.tabs.find((tab) => tab.id === home_id)?.hidden === true;
    });
    await settle_focus();
  });

  await run_case("workspace.rename renames the shown workspace and refuses a name another workspace holds", async () => {
    await run_line(":workspace.rename work");
    await poll_until("the names to read 1 and work", async () => (await read_window()).names.join() === "1,work");
    await run_line(":workspace.rename 1");
    await poll_until("the refusal toast", async () => /A workspace named "1" exists/.test(await toast_text()));
    expect((await read_window()).names.join() === "1,work", "a refused rename changed the names");
    await clear_notices();
  });

  await run_case("ww opens the picker, which filters as you type, and Enter on a name no workspace holds creates it", async () => {
    await settle_focus();
    await press_keys("ww");
    await wait_cmdline((line) => line.open && line.value.startsWith("workspace.open"), "the picker to open");
    await type_in_line("wo", { until: (line) => line.row_texts.length === 1 && line.row_texts[0].includes("work"), what: "the list to narrow to work" });
    await type_in_line("zz", { until: (line) => line.row_texts.length === 0, what: "the list to empty" });
    await press_keys("-k", "Return");
    await poll_until("the workspace of the typed name", async () => {
      const now = await read_window();
      return now.names.join() === "1,work,wozz" && now.active === now.ids.wozz;
    });
  });

  await run_case("w2 switches to the second workspace by slot, and w1 back", async () => {
    // The new workspace holds a blank tab, which takes no keys, so a page opens in it first.
    await open_page("page", "p58_wozz", { new_tab: true });
    await press_keys("w2");
    await poll_until("the window to show work", async () => {
      const now = await read_window();
      return now.active === now.ids.work && tab_with(now, "p58_mail")?.hidden === false;
    });
    await settle_focus();
    await press_keys("w1");
    await poll_until("the window to show 1", async () => {
      const now = await read_window();
      return now.active === now.ids["1"] && tab_with(now, "home_p58")?.active === true;
    });
    await settle_focus();
  });

  await run_case("ww with a partial match still listed starts a workspace of the typed name", async () => {
    await settle_focus();
    await press_keys("ww");
    await wait_cmdline((line) => line.open && line.value.startsWith("workspace.open"), "the picker to open");
    await type_in_line("wor", { until: (line) => line.row_texts.length === 1 && line.row_texts[0].includes("work"), what: "the list to narrow to work" });
    await press_keys("-k", "Return");
    await poll_until("the workspace wor", async () => {
      const now = await read_window();
      return now.names.includes("wor") && now.active === now.ids.wor;
    });
  });

  await run_case("wn starts a workspace with a default name, wr renames it and wx closes it", async () => {
    await open_page("page", "p58_wor", { new_tab: true });
    await press_keys("wn");
    await poll_until("the workspace 2", async () => {
      const now = await read_window();
      return now.names.includes("2") && now.active === now.ids["2"];
    });
    await open_page("page", "p58_two", { new_tab: true });
    await press_keys("wr");
    await wait_cmdline((line) => line.open && line.value.startsWith("workspace.rename"), "the rename prompt to open");
    await type_in_line("tidy");
    await press_keys("-k", "Return");
    await poll_until("the name tidy", async () => {
      const now = await read_window();
      return now.names.includes("tidy") && !now.names.includes("2") && now.active === now.ids.tidy;
    });
    await settle_focus();
    await press_keys("wx");
    await poll_until("tidy to close and wor to show", async () => {
      const now = await read_window();
      return !now.names.includes("tidy") && now.active === now.ids.wor && !tab_with(now, "p58_two");
    });
    await settle_focus();
  });

  const read_tab = (text) =>
    in_background(`(async () => {
      const found = (await browser.tabs.query({})).find((tab) => tab.url.includes(${JSON.stringify(text)}));
      return { id: found.id, hidden: found.hidden, active: found.active, highlighted: found.highlighted, group: found.groupId ?? -1 };
    })()`);

  await run_case("tab.act --workspace takes a tab out of its group, hides it in the other workspace and stays", async () => {
    await open_page("page", "p58_send", { new_tab: true });
    await in_background(`browser.tabs.group({ tabIds: [${(await read_tab("p58_send")).id}, ${(await read_tab("id=p58_wor")).id}] })`);
    await run_line(":tab.act --workspace 1");
    await poll_until("the tab to hide in workspace 1", async () => {
      const now = await read_window();
      return tab_with(now, "p58_send")?.hidden === true && tab_with(now, "p58_send").workspace === now.ids["1"] && now.active === now.ids.wor && tab_with(now, "id=p58_wor")?.active === true;
    });
    const groups = [(await read_tab("p58_send")).group, (await read_tab("id=p58_wor")).group];
    expect(groups[0] === -1 && groups[1] !== -1, `the groups are ${groups.join()}`);
    await settle_focus();
  });

  await run_case("a send beside a pinned active tab skips the pinned tab, says so and leaves no hidden tab selected", async () => {
    await open_page("page", "p58_second", { new_tab: true });
    await in_background(`browser.tabs.update(${(await read_tab("p58_second")).id}, { pinned: true })`);
    await in_background(`browser.tabs.update(${(await read_tab("id=p58_wor")).id}, { highlighted: true, active: false })`);
    const spare = await in_background(`browser.tabs.create({ active: false }).then((tab) => tab.id)`);
    await settle_focus();
    await run_line(":tab.act --workspace 1");
    await poll_until("the selected tab to hide", async () => (await read_tab("id=p58_wor")).hidden === true);
    await poll_until("the skip toast", async () => /Sent 1 tab to workspace 1, skipped 1 pinned/.test(await toast_text()));
    const [pinned, sent] = [await read_tab("p58_second"), await read_tab("id=p58_wor")];
    expect(pinned.active && !pinned.hidden && !sent.highlighted, `pinned ${JSON.stringify(pinned)}, sent ${JSON.stringify(sent)}, spare ${spare}`);
    await in_background(`browser.tabs.update(${pinned.id}, { pinned: false })`);
    await clear_notices();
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
}
