// The E keys of the sidebar's panels: each opens its panel with the focus on the list and closes it from inside, Ex closes any panel, ee lands on the list too, the AI chat's provider page and its start page run them, Ex right behind a panel key closes it, and the keys run on a locked page.
import { NO_EFFECT_MS, module_steps } from "./browser_module_steps.mjs";
import { evaluate_in_browsing_context } from "./rdp.mjs";

export const areas = ["keys", "tabs"];

const W = `Services.wm.getMostRecentWindow("navigator:browser")`;

export async function run_cases(context) {
  const { run_case, setup, expect, poll_until, press_keys, open_page, settle_focus, sleep, on_teardown, rdp } = context;
  const steps = module_steps(context);
  const { chrome, module_status, session_value } = steps;

  // Where the focus is: which panel shows, whether the panel's document holds the window's focus, the element with it there and the text of a field.
  const now = () =>
    chrome(`(async () => {
      const w = ${W};
      const s = w.SidebarController;
      const doc = s.browser.contentDocument;
      let active = doc?.activeElement;
      while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
      return { panel: s.currentID, in_panel: w.document.activeElement === s.browser, on: active?.localName ?? null, key: active ? (active.url ?? "") + (active.textContent ?? "").trim().slice(0, 40) + (active.id ?? "") : null, value: active?.localName === "input" ? active.value : null, page: w.document.activeElement === w.gBrowser.selectedBrowser };
    })()`);
  const explain = async (wait) => {
    try {
      await wait;
    } catch (error) {
      throw new Error(`${error.message}: ${JSON.stringify({ now: await now(), status: await module_status() })}`);
    }
  };
  const replies = async () => (await session_value("desertfox_browser_module_from_module")) ?? [];
  const last_reply = async () => (await replies()).at(-1) ?? null;
  const on_list = async (id) => {
    const at = await now();
    return at.panel === id && at.in_panel && (at.on === "tree" || at.on === "summary" || /row$/.test(at.on ?? ""));
  };
  const opens_on_list = async (keys, id) => {
    await press_keys(...keys);
    await explain(poll_until(`${keys.join("")} to open ${id} with the focus on its list`, () => on_list(id), { timeout_ms: 5000 }));
  };
  const closes = async (keys) => {
    await press_keys(...keys);
    await explain(poll_until(`${keys.join("")} to close the panel and focus the page`, async () => (await now()).panel === "" && (await now()).page, { timeout_ms: 5000 }));
  };
  const focus_test_page = async () => {
    await chrome(`(async () => { const w = ${W}; if (w.SidebarController.isOpen) w.SidebarController.hide(); w.focus(); w.gBrowser.selectedBrowser.focus(); })()`);
    await settle_focus();
  };

  await setup("turn the module on and open two pages, so history has rows", async () => {
    await steps.turn_on_module();
    await open_page("page", "p56_panel_a", { new_tab: false });
    await open_page("page", "p56_panel_b", { new_tab: true });
    await poll_until("the state to carry the sidebar table", async () => ((await session_value("desertfox_browser_module_state"))?.sidebar_keys?.length ?? 0) > 0, { timeout_ms: 5000 });
    on_teardown(() => chrome(`(async () => { const w = ${W}; if (w.SidebarController.isOpen) w.SidebarController.hide(); w.gBrowser.selectedBrowser.focus(); })()`));
  });

  await run_case("Eh opens history on its list, j moves there and types nothing, and Eh from inside closes it", async () => {
    await focus_test_page();
    await opens_on_list(["E", "h"], "viewHistorySidebar");
    const start = (await now()).key;
    await press_keys("j");
    await explain(poll_until("j to move in the list", async () => (await now()).key !== start && (await on_list("viewHistorySidebar"))));
    await closes(["E", "h"]);
  });

  await run_case("Eh on a shown panel takes the focus and leaves it open, and Ex from inside closes it", async () => {
    await focus_test_page();
    await opens_on_list(["E", "h"], "viewHistorySidebar");
    await chrome(`(async () => { ${W}.gBrowser.selectedBrowser.focus(); })()`);
    await settle_focus();
    await opens_on_list(["E", "h"], "viewHistorySidebar");
    await closes(["E", "x"]);
  });

  await run_case("E h E x in one burst ends closed, and E h E x E h ends on history", async () => {
    await focus_test_page();
    for (let turn = 0; turn < 3; turn++) {
      const answered = new Set((await replies()).map(({ reply_to }) => reply_to));
      await press_keys("E", "h", "E", "x");
      // Long enough for a show that lost the race to open the panel.
      await sleep(NO_EFFECT_MS);
      await explain(poll_until("the burst to end closed, with the focus in the page", async () => (await now()).panel === "" && (await now()).page, { timeout_ms: 5000 }));
      const answers = (await replies()).filter(({ reply_to }) => !answered.has(reply_to));
      expect(answers.length > 0 && answers.every(({ ok }) => ok === true), `the burst was refused: ${JSON.stringify(answers)}`);
    }
    await opens_on_list(["E", "h", "E", "x", "E", "h"], "viewHistorySidebar");
    await sleep(NO_EFFECT_MS);
    expect(await on_list("viewHistorySidebar"), "history did not stay open");
    await closes(["E", "x"]);
  });

  await run_case("from a panel's list another panel's key switches to it, on its list, and Ex from the page closes it", async () => {
    await focus_test_page();
    await opens_on_list(["E", "h"], "viewHistorySidebar");
    await opens_on_list(["E", "b"], "viewBookmarksSidebar");
    await chrome(`(async () => { ${W}.gBrowser.selectedBrowser.focus(); })()`);
    await settle_focus();
    await closes(["E", "x"]);
  });

  await run_case("Es opens synced tabs, which has no list without an account, with the focus out of its search box, and Es from inside closes it", async () => {
    await focus_test_page();
    await press_keys("E", "s");
    await explain(poll_until("synced tabs to hold the focus", async () => (await now()).panel === "viewTabsSidebar" && (await now()).in_panel && (await now()).value === null, { timeout_ms: 5000 }));
    await closes(["E", "s"]);
  });

  await run_case("Eo is refused while Firefox has the open tabs panel off, and opens it on its list when on", async () => {
    await focus_test_page();
    await press_keys("E", "o");
    await poll_until("the module's refusal", async () => (await last_reply())?.error === "The open tabs panel is off in Firefox");
    await chrome(`(async () => { Services.prefs.setBoolPref("sidebar.openTabsPanel.enabled", true); })()`);
    on_teardown(() => chrome(`(async () => Services.prefs.clearUserPref("sidebar.openTabsPanel.enabled"))()`));
    await opens_on_list(["E", "o"], "viewOpenTabsSidebar");
    await closes(["E", "x"]);
  });

  await run_case("ee on a closed sidebar and on a shown search box lands on the list", async () => {
    await focus_test_page();
    await chrome(`(async () => { ${W}.SidebarController.lastOpenedId = "viewHistorySidebar"; })()`);
    const launcher = await chrome(`(async () => ${W}.SidebarController.launcherVisible === true)()`);
    if (!launcher) await opens_on_list(["e", "e"], "viewHistorySidebar");
    else await opens_on_list(["E", "h"], "viewHistorySidebar");
    await press_keys("/");
    await explain(poll_until("/ to focus the search box", async () => (await now()).value !== null));
    await chrome(`(async () => { ${W}.gBrowser.selectedBrowser.focus(); })()`);
    await settle_focus();
    await opens_on_list(["E", "e"], "viewHistorySidebar");
    await closes(["E", "x"]);
  });

  // The provider's page in the chat's own nested browser runs the content script, which says when it is ready.
  const provider_ready = async () => {
    const where = await chrome(`(async () => { const doc = ${W}.SidebarController.browser.contentDocument; const b = [...(doc?.querySelectorAll("browser") ?? [])].find((each) => each.isRemoteBrowser && each.currentURI.spec.startsWith("http")); const global = b?.browsingContext.currentWindowGlobal; return { context_id: b?.browsingContext.id ?? 0, pid: global?.domProcess?.osPid ?? 0 }; })()`);
    return where.context_id !== 0 && where.pid !== 0 && (await evaluate_in_browsing_context(rdp, where, `(win) => win.document.documentElement.hasAttribute("data-desertfox-tree-read-ms")`)) === true;
  };
  const chat_focused = async () => (await now()).panel === "viewGenaiChatSidebar" && (await now()).in_panel && (await now()).on === "browser";

  await run_case("Ea opens the AI chat, from its provider's page Ea and Ex close it, and from the page Ea focuses it again", async () => {
    const url = await chrome(`(async () => ${W}.gBrowser.selectedBrowser.currentURI.spec)()`);
    await chrome(`(async () => { Services.prefs.setBoolPref("browser.ml.chat.enabled", true); Services.prefs.setStringPref("browser.ml.chat.provider", ${JSON.stringify(url)}); })()`);
    on_teardown(() => chrome(`(async () => { Services.prefs.clearUserPref("browser.ml.chat.provider"); Services.prefs.clearUserPref("browser.ml.chat.enabled"); })()`));
    await focus_test_page();
    for (const key of ["a", "x"]) {
      await press_keys("E", "a");
      await explain(poll_until("the AI chat to show with the focus in it", chat_focused, { timeout_ms: 5000 }));
      await explain(poll_until("the provider's page to run DesertFox", provider_ready, { timeout_ms: 8000 }));
      await chrome(`(async () => { ${W}.gBrowser.selectedBrowser.focus(); })()`);
      await settle_focus();
      await press_keys("E", "a");
      await explain(poll_until("Ea from the page to focus the chat", chat_focused, { timeout_ms: 5000 }));
      await closes(["E", key]);
    }
  });

  await run_case("with no provider chosen Ea, Ex and Eh run from the AI chat's start page", async () => {
    await chrome(`(async () => { Services.prefs.setBoolPref("browser.ml.chat.enabled", true); Services.prefs.clearUserPref("browser.ml.chat.provider"); })()`);
    on_teardown(() => chrome(`(async () => Services.prefs.clearUserPref("browser.ml.chat.enabled"))()`));
    const on_start_page = async () => {
      const at = await now();
      const start = await chrome(`(async () => !!${W}.SidebarController.browser.contentDocument?.getElementById("multi-stage-message-root"))()`);
      return at.panel === "viewGenaiChatSidebar" && at.in_panel && at.on !== "browser" && start;
    };
    for (const key of ["a", "x"]) {
      await focus_test_page();
      await press_keys("E", "a");
      await explain(poll_until("the start page to hold the focus", on_start_page, { timeout_ms: 5000 }));
      await closes(["E", key]);
    }
    await press_keys("E", "a");
    await explain(poll_until("the start page to hold the focus again", on_start_page, { timeout_ms: 5000 }));
    await opens_on_list(["E", "h"], "viewHistorySidebar");
    await closes(["E", "x"]);
  });

  await run_case("on a locked page Eh opens history on its list, and Eh from inside closes it", async () => {
    await focus_test_page();
    await steps.open_tab("about:support");
    on_teardown(() => steps.close_selected_tab());
    await steps.focus_page();
    await opens_on_list(["E", "h"], "viewHistorySidebar");
    await closes(["E", "h"]);
  });
}
