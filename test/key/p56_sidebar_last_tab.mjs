// `d` in the vertical tab strip and the open tabs panel with real keys: the last shown tab of a window that hides a workspace, a held `d`, and a row of another window.
import { module_steps } from "./browser_module_steps.mjs";
import { evaluate_in_background } from "./rdp.mjs";

export const areas = ["keys", "tabs"];

export async function run_cases(context) {
  const { rdp, extension_id, run_case, setup, expect, poll_until, press_keys, barrier, open_page, settle_focus, run_line, events, wait_event, url_of, on_teardown } = context;
  const steps = module_steps(context);
  const { chrome } = steps;
  // Not `in_background`, which turns a script error into undefined.
  const background = (code) => evaluate_in_background(rdp, extension_id, code);

  let main_id;
  // With no main window read, every window looks like another one, and closing them all ends Firefox for the pieces behind this one.
  const close_other_windows = async () => {
    if (main_id === undefined) return;
    await background(`(async () => {
      for (const win of await browser.windows.getAll()) {
        if (win.id === ${main_id}) continue;
        const hidden = (await browser.tabs.query({ windowId: win.id })).filter((tab) => tab.hidden).map((tab) => tab.id);
        if (hidden.length > 0) await browser.tabs.remove(hidden);
        await browser.windows.remove(win.id);
      }
    })()`);
  };
  on_teardown(async () => {
    await close_other_windows();
    await background(`(async () => {
      for (const tab of await browser.tabs.query({})) await browser.sessions.removeTabValue(tab.id, "workspace");
      for (const win of await browser.windows.getAll()) for (const value of ["workspace_active", "workspace_previous", "workspace_left_at"]) await browser.sessions.removeWindowValue(win.id, value);
      await browser.storage.local.remove("desertfox_workspaces");
      await browser.storage.session.remove("desertfox_workspace_seen");
    })()`);
    await chrome(`(async () => Services.prefs.clearUserPref("sidebar.openTabsPanel.enabled"))()`);
  });

  await setup("turn the module on and let Firefox keep hidden tabs hidden", async () => {
    main_id = await background(`browser.windows.getAll().then((windows) => windows[0].id)`);
    await steps.turn_on_module();
    await chrome(`(async () => {
      const { ExtensionSettingsStore } = ChromeUtils.importESModule("resource://gre/modules/ExtensionSettingsStore.sys.mjs");
      await ExtensionSettingsStore.initialize();
      await ExtensionSettingsStore.addSetting("desertfox@uhs-robert", "tabHideNotification", "desertfox@uhs-robert", true, () => false);
      Services.prefs.setBoolPref("sidebar.openTabsPanel.enabled", true);
    })()`);
    await settle_focus();
  });

  const in_window = (window_id, code) =>
    chrome(`(async () => {
      const { ExtensionParent } = ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs");
      const win = ExtensionParent.apiManager.global.windowTracker.getWindow(${window_id}, null);
      ${code}
    })()`);
  async function open_window(id) {
    const mark = events.length;
    const opened = await background(`browser.windows.create({ url: ${JSON.stringify(url_of("page", id))} }).then((win) => ({ tab_id: win.tabs[0].id, window_id: win.id }))`);
    await wait_event(mark, (event) => event.type === "tree_read" && event.page_id === id, `content script ready on ${id}`, 8000);
    await settle_focus({ tab_id: opened.tab_id, keys_page_id: id });
    return opened;
  }
  // The window's tabs by page id as `id`, `id hidden` or `id active`, or "closed".
  const tabs_of = (window_id) =>
    background(`(async () => {
      if (!(await browser.windows.getAll()).some((win) => win.id === ${window_id})) return "closed";
      const tabs = await browser.tabs.query({ windowId: ${window_id} });
      return tabs.map((tab) => (/id=([^&]*)/.exec(tab.url) ?? [, tab.url])[1] + (tab.hidden ? " hidden" : tab.active ? " active" : "")).join(", ");
    })()`);
  const reaches = (window_id, wanted) =>
    poll_until(`the window to hold ${wanted}`, async () => (await tabs_of(window_id)) === wanted, { timeout_ms: 5000 }).catch(async (error) => {
      throw new Error(`${error.message}: it holds ${await tabs_of(window_id)}`);
    });

  // A new window that hides the pages `hidden` in one workspace and shows the pages `shown` in another, with the last of `shown` active.
  async function window_with_workspaces(hidden, shown) {
    const { window_id } = await open_window(hidden[0]);
    for (const id of hidden.slice(1)) await open_page("page", id, { new_tab: true });
    await run_line(`:workspace.new ${shown[0]}_ws`);
    const query = (extra) => `browser.tabs.query({ windowId: ${window_id}, ${extra} })`;
    await poll_until("the first workspace to hide", async () => (await background(`${query("hidden: true")}.then((tabs) => tabs.length)`)) === hidden.length, { timeout_ms: 8000 });
    const blank = await background(`${query("active: true")}.then((tabs) => tabs[0].id)`);
    for (const id of shown) await open_page("page", id, { new_tab: true });
    await background(`browser.tabs.remove(${blank})`);
    await poll_until("the shown pages to join the workspace", async () => (await background(`${query("hidden: false")}.then((tabs) => tabs.length)`)) === shown.length);
    await settle_focus();
    return window_id;
  }

  async function focus_strip(window_id) {
    await chrome(`(async () => Services.prefs.setBoolPref("sidebar.verticalTabs", true))()`);
    await poll_until("the strip to turn vertical", () => in_window(window_id, `return win.gBrowser.tabContainer.verticalMode === true;`));
    await in_window(window_id, `win.focus(); win.gBrowser.selectedTab.focus();`);
    await poll_until("the strip to take the focus", () => in_window(window_id, `const tab = win.document.commandDispatcher.focusedElement; return win === Services.focus.activeWindow && tab === win.gBrowser.selectedTab;`));
  }
  const strip_keeps_focus = (window_id) =>
    poll_until("the strip to keep the focus", () => in_window(window_id, `return win.document.commandDispatcher.focusedElement === win.gBrowser.selectedTab;`));
  async function focus_row(window_id, page_id) {
    await in_window(window_id, `win.focus(); await win.SidebarController.show("viewOpenTabsSidebar");`);
    const row_focused = () =>
      in_window(window_id, `
        const rows = [];
        const walk = (root) => { for (const el of root.querySelectorAll("*")) { if (el.tabElement) rows.push(el); if (el.shadowRoot) walk(el.shadowRoot); } };
        walk(win.SidebarController.browser.contentDocument);
        const row = rows.find((each) => each.tabElement.linkedBrowser?.currentURI.spec.includes(${JSON.stringify(`id=${page_id}`)}));
        if (!row) return false;
        win.SidebarController.browser.focus();
        row.focus();
        let focused = win.SidebarController.browser.contentDocument.activeElement;
        while (focused?.shadowRoot?.activeElement) focused = focused.shadowRoot.activeElement;
        while (focused && focused !== row) focused = focused.parentNode ?? focused.host;
        return win === Services.focus.activeWindow && focused === row;
      `);
    await poll_until(`the panel's row of ${page_id} to take the focus`, row_focused, { timeout_ms: 5000 });
  }
  const last_tab_case = (name, body) =>
    run_case(name, async () => {
      try {
        await body();
      } finally {
        await close_other_windows();
        await steps.turn_vertical_tabs_off();
        await settle_focus();
      }
    });

  await last_tab_case("d on an open tabs row of another window closes that window's tab and leaves this window", async () => {
    const other = await open_window("p56lt_other_a");
    await open_page("page", "p56lt_other_b", { new_tab: true });
    const here = await open_window("p56lt_here");
    await focus_row(here.window_id, "p56lt_other_b");
    await press_keys("d");
    await reaches(other.window_id, "p56lt_other_a active");
    await reaches(here.window_id, "p56lt_here active");
  });

  await last_tab_case("d on the strip's last shown tab shows the other workspace and keeps the window, and a fresh d goes on from there", async () => {
    const window_id = await window_with_workspaces(["p56lt_s1", "p56lt_s2"], ["p56lt_s3"]);
    await focus_strip(window_id);
    await press_keys("d");
    await reaches(window_id, "p56lt_s1, p56lt_s2 active");
    await strip_keeps_focus(window_id);
    await press_keys("d");
    await reaches(window_id, "p56lt_s1 active");
  });

  await last_tab_case("d on the open tabs row of the last shown tab shows the other workspace and keeps the window", async () => {
    const window_id = await window_with_workspaces(["p56lt_p1"], ["p56lt_p2"]);
    await focus_row(window_id, "p56lt_p2");
    await press_keys("d");
    await reaches(window_id, "p56lt_p1 active");
  });

  async function activated_tabs(window_id, body) {
    await background(`(() => {
      globalThis.p56lt_activated = [];
      globalThis.p56lt_note = (info) => info.windowId === ${window_id} && globalThis.p56lt_activated.push(info.tabId);
      browser.tabs.onActivated.addListener(globalThis.p56lt_note);
    })()`);
    try {
      await body();
    } finally {
      await background(`browser.tabs.onActivated.removeListener(globalThis.p56lt_note)`);
    }
    return background(`Promise.all(globalThis.p56lt_activated.map((id) => browser.tabs.get(id))).then((tabs) => tabs.map((tab) => /id=([^&]*)/.exec(tab.url)?.[1]).join(", "))`);
  }
  const pin = (window_id, id) =>
    background(`(async () => {
      const tabs = await browser.tabs.query({ windowId: ${window_id} });
      await browser.tabs.update(tabs.find((tab) => tab.url.includes("id=${id}")).id, { pinned: true });
    })()`);

  await last_tab_case("d on the strip's last unpinned tab beside a pinned one shows the other workspace at once and keeps the strip's focus", async () => {
    const window_id = await window_with_workspaces(["p56lt_n1"], ["p56lt_n2", "p56lt_n3"]);
    await pin(window_id, "p56lt_n2");
    await reaches(window_id, "p56lt_n2, p56lt_n1 hidden, p56lt_n3 active");
    await focus_strip(window_id);
    const activated = await activated_tabs(window_id, async () => {
      await press_keys("d");
      await reaches(window_id, "p56lt_n2, p56lt_n1 active");
      await strip_keeps_focus(window_id);
    });
    expect(activated === "p56lt_n1", `the window selected ${activated}, not the other workspace's tab alone`);
  });

  await last_tab_case("a fresh d on a tab whose page asks whether to leave leaves the question open, and Leave then keeps the window", async () => {
    const window_id = await window_with_workspaces(["p56lt_q1"], ["p56lt_q2"]);
    // A page asks only when it has a handler of its own and a printable key was pressed in it.
    const script = `const added = document.createElement("script"); added.textContent = "addEventListener('beforeunload', (event) => event.preventDefault())"; document.documentElement.append(added); true`;
    const tab_id = await background(`browser.tabs.query({ windowId: ${window_id}, active: true }).then((tabs) => tabs[0].id)`);
    await background(`browser.tabs.executeScript(${tab_id}, { code: ${JSON.stringify(script)} }).then(() => true)`);
    await press_keys("g", "-k", "Escape");
    await barrier("p56lt_q2");
    const in_question = (code) => in_window(window_id, `const dialog = [...win.document.querySelectorAll("browser.dialogFrame")].map((frame) => frame.contentDocument?.getElementById("commonDialog")).find((each) => each?.getButton); if (!dialog) return false; ${code}`);
    await focus_strip(window_id);
    await press_keys("d");
    await poll_until("the question", () => in_question("return true;"));
    await reaches(window_id, "p56lt_q1, p56lt_q2 active");
    await in_window(window_id, `win.gBrowser.selectedTab.focus();`);
    const asks = async () => ((await steps.session_value("desertfox_browser_module_from_module")) ?? []).filter((message) => message.kind === "tab_close.ask").length;
    const before = await asks();
    await press_keys("d");
    await poll_until("the fresh d to ask again", async () => (await asks()) === before + 1);
    expect(await in_question("return true;"), "the fresh d closed the question");
    expect(await in_question(`win.setTimeout(() => dialog.getButton("accept").click(), 0); return true;`), "the question was gone before its answer");
    await reaches(window_id, "p56lt_q1 active");
  });

  // The harness keyboard has no auto-repeat, so a text input processor holds the key: trusted key events, the first one fresh and the rest repeats.
  async function hold_d(window_id) {
    await in_window(window_id, `
      const { setTimeout } = ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs");
      const processor = Components.classes["@mozilla.org/text-input-processor;1"].createInstance(Components.interfaces.nsITextInputProcessor);
      processor.beginInputTransaction(win, () => undefined);
      const key = (repeat) => new win.KeyboardEvent("", { key: "d", code: "KeyD", keyCode: 68, repeat });
      for (let at = 0; at < 30 && !win.closed; at++) {
        processor.keydown(key(at > 0));
        await new Promise((done) => setTimeout(done, 30));
      }
      if (!win.closed) processor.keyup(key(false));
    `);
  }

  // The strip has the focus again after the switch, so an undropped repeat closes a tab of the workspace shown next.
  await last_tab_case("a held d on the strip's last shown tab closes no tab of the workspace shown next", async () => {
    const window_id = await window_with_workspaces(["p56lt_h1", "p56lt_h2", "p56lt_h3"], ["p56lt_h4"]);
    await focus_strip(window_id);
    await hold_d(window_id);
    await reaches(window_id, "p56lt_h1, p56lt_h2, p56lt_h3 active");
  });

  // The close of the selected tab moves the focus to the page, which reads undropped repeats as dd.
  await last_tab_case("a held d on the strip's selected tab ends when its close moves the focus to the page", async () => {
    const window_id = await window_with_workspaces(["p56lt_g1", "p56lt_g2", "p56lt_g3"], ["p56lt_g4", "p56lt_g5", "p56lt_g6"]);
    await focus_strip(window_id);
    await hold_d(window_id);
    await reaches(window_id, "p56lt_g1 hidden, p56lt_g2 hidden, p56lt_g3 hidden, p56lt_g4, p56lt_g5 active");
  });
}
