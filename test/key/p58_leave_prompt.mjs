// Key test cases of a close that takes the last shown tab of a page which asks "Leave this page?": the other workspace stays shown during the question,
// Leave keeps the window and Stay shows the old workspace again. run.mjs calls run_cases with its helpers.
// The question holds the focus, so the cases answer it by a click on its button from chrome code.

import { evaluate_in_background, evaluate_in_chrome } from "./rdp.mjs";

export const areas = ["tabs", "cmdline"];

export async function run_cases({ rdp, extension_id, run_case, setup, expect, poll_until, events, wait_event, url_of, open_page, settle_focus, press_keys, barrier, run_line, on_teardown, in_background }) {
  // Not `in_background`, which turns a script error into undefined.
  const background = (code) => evaluate_in_background(rdp, extension_id, code);
  const chrome = (code) => evaluate_in_chrome(rdp, code);

  // Runs `code` with `dialog`, the open question in the window that holds the tab, and answers null with none. No case opens two in a window.
  const question_of = (tag, code) =>
    chrome(`(async () => {
      for (const w of Services.wm.getEnumerator("navigator:browser")) {
        const tab = w.gBrowser.tabs.find((each) => each.linkedBrowser.currentURI.spec.includes(${JSON.stringify(`id=${tag}`)}));
        if (!tab) continue;
        const dialogs = [...w.document.querySelectorAll("browser.dialogFrame")].map((frame) => frame.contentDocument?.getElementById("commonDialog"));
        const dialog = dialogs.find((each) => each?.getButton);
        if (dialog) { ${code} }
      }
      return null;
    })()`);
  const wait_question = (tag) => poll_until(`the question of ${tag}`, () => question_of(tag, "return true;"));
  const answer = (tag, choice) => question_of(tag, `w.gBrowser.selectedTab = tab; w.setTimeout(() => dialog.getButton(${JSON.stringify(choice === "leave" ? "accept" : "cancel")}).click(), 0); return true;`);

  const opened_windows = [];
  on_teardown(async () => {
    for (const window_id of opened_windows)
      await chrome(`(async () => {
        const { ExtensionParent } = ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs");
        const win = ExtensionParent.apiManager.global.windowTracker.getWindow(${window_id}, null, false);
        if (!win) return;
        for (const tab of [...win.gBrowser.tabs].slice(1)) win.gBrowser.removeTab(tab, { skipPermitUnload: true });
        win.skipNextCanClose = true;
        win.close();
      })()`);
    await chrome(`(async () => {
      const { ExtensionSettingsStore } = ChromeUtils.importESModule("resource://gre/modules/ExtensionSettingsStore.sys.mjs");
      ExtensionSettingsStore.removeSetting("${extension_id}", "tabHideNotification", "${extension_id}");
    })()`);
    await in_background(`(async () => {
      for (const tab of await browser.tabs.query({})) await browser.sessions.removeTabValue(tab.id, "workspace");
      for (const window of await browser.windows.getAll()) for (const value of ["workspace_active", "workspace_previous", "workspace_left_at"]) await browser.sessions.removeWindowValue(window.id, value);
      await browser.storage.local.remove("desertfox_workspaces");
      await browser.storage.session.remove("desertfox_workspace_seen");
    })()`);
  });

  const state_of = (window_id) =>
    background(`(async () => {
      if (!(await browser.windows.getAll()).some((win) => win.id === ${window_id})) return { open: false, shown: null, strip: [], active: null };
      const names = (await browser.storage.local.get("desertfox_workspaces")).desertfox_workspaces?.workspaces ?? [];
      const id = await browser.sessions.getWindowValue(${window_id}, "workspace_active");
      const page = (tab) => tab.url.split("id=")[1] ?? tab.url;
      const strip = (await browser.tabs.query({ windowId: ${window_id} })).filter((tab) => !tab.hidden);
      return { open: true, shown: names.find((entry) => entry.id === id)?.name ?? null, strip: strip.map(page), active: page(strip.find((tab) => tab.active)) };
    })()`);
  const expect_state = async (window_id, what, { shown, strip, active }) => {
    let seen;
    const is_there = async () => {
      seen = await state_of(window_id);
      return seen.shown === shown && seen.strip.join() === strip.join() && seen.active === active;
    };
    await poll_until(what, is_there, { timeout_ms: 4000 }).catch((error) => {
      throw new Error(`${error.message}: ${JSON.stringify(seen)}`);
    });
  };

  const workspace_of = (tab_id) =>
    background(`(async () => {
      const id = await browser.sessions.getTabValue(${tab_id}, "workspace");
      return (await browser.storage.local.get("desertfox_workspaces")).desertfox_workspaces.workspaces.find((entry) => entry.id === id).name;
    })()`);

  // A page asks only when it has a handler of its own and a printable key was pressed in it.
  async function make_ask(tab_id, tag) {
    const script = `const added = document.createElement("script"); added.textContent = "addEventListener('beforeunload', (event) => event.preventDefault())"; document.documentElement.append(added); true`;
    await background(`browser.tabs.executeScript(${tab_id}, { code: ${JSON.stringify(script)} }).then(() => true)`);
    await press_keys("g", "-k", "Escape");
    await barrier(tag);
  }

  // A new window that hides the workspace `old` with the page `<tag>_old` and shows the workspace `<tag>` with these pages, the last one selected.
  async function window_with(tag, pages) {
    const mark = events.length;
    const { tab_id, window_id } = await background(`browser.windows.create({ url: ${JSON.stringify(url_of("page", `${tag}_old`))} }).then((win) => ({ tab_id: win.tabs[0].id, window_id: win.id }))`);
    opened_windows.push(window_id);
    await wait_event(mark, (event) => event.type === "tree_read" && event.page_id === `${tag}_old`, `content script ready on ${tag}_old`, 8000);
    await settle_focus({ tab_id, keys_page_id: `${tag}_old` });
    await run_line(`:workspace.new ${tag}`);
    await poll_until("the first workspace to hide", () => background(`browser.tabs.get(${tab_id}).then((tab) => tab.hidden)`));
    const active_id = () => background(`browser.tabs.query({ windowId: ${window_id}, active: true }).then((tabs) => tabs[0].id)`);
    const blank_id = await active_id();
    const ids = {};
    for (const page of pages) {
      await open_page("page", `${tag}_${page}`, { new_tab: true });
      ids[page] = await active_id();
    }
    await background(`browser.tabs.remove(${blank_id})`);
    await poll_until("only the pages to show", async () => (await state_of(window_id)).strip.length === pages.length);
    await settle_focus();
    return { window_id, ids, old: await workspace_of(tab_id) };
  }

  await setup("Firefox keeps hidden tabs without asking", () =>
    chrome(`(async () => {
      const { ExtensionSettingsStore } = ChromeUtils.importESModule("resource://gre/modules/ExtensionSettingsStore.sys.mjs");
      await ExtensionSettingsStore.initialize();
      await ExtensionSettingsStore.addSetting("${extension_id}", "tabHideNotification", "${extension_id}", true, () => false);
    })()`));
  await setup("the home page takes keys", () => settle_focus());

  await run_case("dd on the last shown tab of a page that asks: Stay shows its workspace again, and Leave keeps the window", async () => {
    const { window_id, ids, old } = await window_with("p58lp", ["ask"]);
    await make_ask(ids.ask, "p58lp_ask");
    for (const choice of ["stay", "leave"]) {
      await press_keys("dd");
      await wait_question("p58lp_ask");
      await expect_state(window_id, `the other workspace beside the tab that asks (${choice})`, { shown: old, strip: ["p58lp_old", "p58lp_ask"], active: "p58lp_ask" });
      await answer("p58lp_ask", choice);
      if (choice === "stay") {
        await expect_state(window_id, "the workspace to show again after Stay", { shown: "p58lp", strip: ["p58lp_ask"], active: "p58lp_ask" });
        await settle_focus({ tab_id: ids.ask, keys_page_id: "p58lp_ask" });
      } else await expect_state(window_id, "the other workspace to stay after Leave", { shown: old, strip: ["p58lp_old"], active: "p58lp_old" });
    }
  });

  await run_case("a key for the workspace whose only tab asks selects that tab and does not go back, and workspace.close leaves that tab open", async () => {
    const { window_id, ids, old } = await window_with("p58lk", ["ask"]);
    await make_ask(ids.ask, "p58lk_ask");
    await press_keys("dd");
    await wait_question("p58lk_ask");
    const old_id = await background(`browser.tabs.query({ windowId: ${window_id} }).then((tabs) => tabs.find((tab) => tab.url.includes("p58lk_old")).id)`);
    await background(`browser.tabs.update(${old_id}, { active: true })`);
    await settle_focus({ tab_id: old_id, keys_page_id: "p58lk_old" });
    await press_keys("wl");
    await expect_state(window_id, "wl to select the tab that asks", { shown: old, strip: ["p58lk_old", "p58lk_ask"], active: "p58lk_ask" });
    await background(`browser.tabs.update(${old_id}, { active: true })`);
    await settle_focus({ tab_id: old_id, keys_page_id: "p58lk_old" });
    await run_line(":workspace.close p58lk");
    await settle_focus({ tab_id: old_id, keys_page_id: "p58lk_old" });
    expect((await question_of("p58lk_ask", "return true;")) === true, "workspace.close answered the question");
    await answer("p58lk_ask", "leave");
    await expect_state(window_id, "the window after Leave", { shown: old, strip: ["p58lk_old"], active: "p58lk_old" });
  });

  await run_case("tab.act --close of every shown tab with one page that asks keeps the window on Leave", async () => {
    const { window_id, ids, old } = await window_with("p58la", ["plain", "ask"]);
    await make_ask(ids.ask, "p58la_ask");
    await background(`browser.tabs.update(${ids.plain}, { highlighted: true, active: false })`);
    await run_line(":tab.act --close");
    await wait_question("p58la_ask");
    await expect_state(window_id, "the other workspace beside the tab that asks", { shown: old, strip: ["p58la_old", "p58la_ask"], active: "p58la_ask" });
    await answer("p58la_ask", "leave");
    await expect_state(window_id, "the other workspace to stay after Leave", { shown: old, strip: ["p58la_old"], active: "p58la_old" });
  });
}
