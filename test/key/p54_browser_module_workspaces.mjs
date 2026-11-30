// The workspace sheet of the browser module: a tab group whose tabs are all hidden shows no label, on the horizontal and the vertical strip, and the label comes back with a shown tab.
// On a locked page a workspace key that is refused says why.
import { module_steps, panel_steps } from "./browser_module_steps.mjs";
import { evaluate_in_background } from "./rdp.mjs";

export const areas = ["tabs"];

const W = `Services.wm.getMostRecentWindow("navigator:browser")`;

export async function run_cases(context) {
  const { run_case, setup, expect, poll_until, on_teardown, rdp, press_keys } = context;
  const steps = module_steps(context);
  const { chrome, home } = steps;

  await setup("turn the module on", () => steps.turn_on_module());

  // Before the strip cases, which leave the focus in the strip.
  await run_case("on about:preferences a refused number key, wl and ws each say why", async () => {
    const panel = panel_steps(context, steps);
    await home("ws_refusals");
    await steps.open_tab("about:preferences");
    // No page code runs there, so the refusal shows in the status bar.
    const says = async (press, text) => {
      await steps.focus_page();
      await press();
      await poll_until(`the refusal "${text}"`, async () => ((await steps.bar_message()) ?? "").startsWith(text), { timeout_ms: 8000 });
    };
    try {
      // The number key stands between the two refusals of one text, so each message replaces another.
      await says(() => press_keys("wl"), "This window has no workspaces");
      await says(() => press_keys("w9"), "No workspace with number 9");
      await says(async () => {
        await press_keys("ws");
        await panel.wait_open("ws");
        await press_keys("9");
        await panel.line_holds("workspace.number 9");
        await press_keys("-k", "Return");
      }, "This window has no workspaces");
    } finally {
      await steps.close_selected_tab();
    }
  });

  // Makes the group "WS" of two new tabs while the selected tab stays outside it.
  const make_group = () =>
    chrome(`(async () => {
      const w = ${W};
      const tabs = [w.gBrowser.addTrustedTab("about:blank"), w.gBrowser.addTrustedTab("about:blank")];
      w.gBrowser.addTabGroup(tabs, { label: "WS" });
      Services.desertfox_key_test_ws_tabs = tabs;
    })()`);
  // Hides or shows the first `count` tabs of the group.
  const set_hidden = (hidden, count = 2) =>
    chrome(`(async () => {
      const w = ${W};
      for (const tab of Services.desertfox_key_test_ws_tabs.slice(0, ${count})) ${hidden ? `w.gBrowser.hideTab(tab, "desertfox@uhs-robert")` : `w.gBrowser.showTab(tab)`};
    })()`);
  const set_collapsed = (collapsed) => chrome(`(async () => { ${W}.document.querySelector('tab-group[label="WS"]').collapsed = ${collapsed}; })()`);
  // The label box of the group, as the strip draws it: its rectangle and its computed display.
  const label_box = () =>
    chrome(`(async () => {
      const group = ${W}.document.querySelector('tab-group[label="WS"]');
      const box = group?.querySelector(".tab-group-label-container");
      if (!box) return null;
      const rect = box.getBoundingClientRect();
      return { width: rect.width, height: rect.height, display: ${W}.getComputedStyle(group).display };
    })()`);
  const shown = (box) => box !== null && box.width > 0 && box.height > 0;
  const remove_group = () =>
    chrome(`(async () => {
      const w = ${W};
      for (const tab of Services.desertfox_key_test_ws_tabs ?? []) w.gBrowser.removeTab(tab);
      Services.desertfox_key_test_ws_tabs = undefined;
    })()`);

  const group_case = (name, vertical) =>
    run_case(name, async () => {
      await home("ws_group_css");
      if (vertical) {
        await chrome(`(async () => Services.prefs.setBoolPref("sidebar.verticalTabs", true))()`);
        await poll_until("the strip to turn vertical", () => chrome(`(async () => ${W}.gBrowser.tabContainer.verticalMode === true)()`));
      }
      try {
        await make_group();
        await poll_until("the group label to show", async () => shown(await label_box()), { timeout_ms: 8000 });
        await set_hidden(true);
        await poll_until("the label of the all-hidden group to go", async () => !shown(await label_box()), { timeout_ms: 8000 });
        expect((await label_box()).display === "none", "the group is hidden by display none");
        await set_hidden(false);
        await poll_until("the label to come back with the tabs", async () => shown(await label_box()), { timeout_ms: 8000 });
      } finally {
        await remove_group();
        if (vertical) await steps.turn_vertical_tabs_off();
      }
    });

  // The cases that guard a label the user needs: a rule that hid on any hidden tab, on a collapse or past the setting would pass the cases above.
  const keep_case = (name, body) =>
    run_case(name, async () => {
      await home("ws_group_css_keep");
      try {
        await make_group();
        await poll_until("the group label to show", async () => shown(await label_box()), { timeout_ms: 8000 });
        await body();
      } finally {
        await remove_group();
      }
    });
  const stays_shown = async (what) => {
    await steps.chrome(`(async () => new Promise((resolve) => ${W}.setTimeout(resolve, 600)))()`);
    expect(shown(await label_box()), `the label is gone with ${what}`);
  };

  await keep_case("a group with one of two tabs hidden keeps its label", async () => {
    await set_hidden(true, 1);
    await stays_shown("one tab hidden");
  });
  await keep_case("a collapsed group keeps its label", async () => {
    await set_collapsed(true);
    await stays_shown("the group collapsed");
  });
  await keep_case("the label of an all-hidden group comes back when the module setting turns off", async () => {
    await set_hidden(true);
    await poll_until("the label to go", async () => !shown(await label_box()), { timeout_ms: 8000 });
    await steps.set_pref(false);
    try {
      await poll_until("the label to come back with the tabs still hidden", async () => shown(await label_box()), { timeout_ms: 8000 });
    } finally {
      await steps.set_pref(true);
    }
  });

  await group_case("a group whose tabs are all hidden shows no label on the horizontal strip", false);
  await group_case("a group whose tabs are all hidden shows no label on the vertical strip", true);

  // Firefox lists the hidden label in its focus list, so the vertical strip's j and k must walk past it. The group sits between the selected tab and a tab after it.
  await run_case("in the vertical strip j and k pass the label of an all-hidden group", async () => {
    await home("ws_walk_hidden_label");
    await poll_until("the state to carry the sidebar table", async () => ((await steps.session_value("desertfox_browser_module_state"))?.sidebar_keys?.length ?? 0) > 0, { timeout_ms: 5000 });
    await chrome(`(async () => Services.prefs.setBoolPref("sidebar.verticalTabs", true))()`);
    on_teardown(steps.turn_vertical_tabs_off);
    await poll_until("the strip to turn vertical", () => chrome(`(async () => ${W}.gBrowser.tabContainer.verticalMode === true)()`));
    const strip = () =>
      chrome(`(async () => {
        const w = ${W};
        const strip = w.gBrowser.tabContainer;
        const items = strip.ariaFocusableItems;
        const label = w.document.querySelector('tab-group[label="WS"]')?.labelElement;
        return { focused: items.indexOf(strip.ariaFocusedItem), label: items.indexOf(label), selected: items.indexOf(w.gBrowser.selectedTab), window: w.document.commandDispatcher.focusedElement?.localName ?? null, count: items.length };
      })()`);
    try {
      await make_group();
      await chrome(`(async () => { Services.desertfox_key_test_ws_after = ${W}.gBrowser.addTrustedTab("about:blank"); })()`);
      await set_hidden(true);
      await poll_until("the label of the all-hidden group to go", async () => !shown(await label_box()), { timeout_ms: 8000 });
      await chrome(`(async () => { const w = ${W}; w.gBrowser.selectedTab = w.gBrowser.tabs[0]; await new Promise((resolve) => setTimeout(resolve, 200)); w.gBrowser.selectedTab.focus(); })()`);
      await poll_until("a tab to take the focus", async () => (await strip()).window === "tab");
      const start = await strip();
      expect(start.label === start.selected + 1, `the hidden label is not next in Firefox's list: ${JSON.stringify(start)}`);
      await press_keys("j");
      await poll_until("j to move the strip's focus past the label", async () => (await strip()).focused === start.selected + 2, { timeout_ms: 4000 });
      await press_keys("k");
      await poll_until("k to move the strip's focus back past the label", async () => (await strip()).focused === start.selected, { timeout_ms: 4000 });
      // With the tabs shown again the label is in the walk, so a walk that drops every label fails here.
      await set_hidden(false);
      await poll_until("the label to come back", async () => shown(await label_box()), { timeout_ms: 8000 });
      await chrome(`(async () => { const w = ${W}; w.gBrowser.selectedTab.focus(); w.gBrowser.tabContainer.ariaFocusedItem = w.gBrowser.selectedTab; })()`);
      await press_keys("j");
      await poll_until("j to land on the label of the shown group", async () => {
        const now = await strip();
        return now.label >= 0 && now.focused === now.label;
      }, { timeout_ms: 4000 });
    } finally {
      await chrome(`(async () => { const tab = Services.desertfox_key_test_ws_after; if (tab) ${W}.gBrowser.removeTab(tab); Services.desertfox_key_test_ws_after = undefined; })()`);
      await remove_group();
    }
  });

  on_teardown(() => remove_group());
  // The module stores Firefox's choice when the pref turns on and keeps it when the pref turns off, so the teardown removes it for the next piece.
  on_teardown(() =>
    chrome(`(async () => {
      const { ExtensionSettingsStore } = ChromeUtils.importESModule("resource://gre/modules/ExtensionSettingsStore.sys.mjs");
      await ExtensionSettingsStore.initialize();
      ExtensionSettingsStore.removeSetting("desertfox@uhs-robert", "tabHideNotification", "desertfox@uhs-robert");
    })()`));

  // With the module on, Firefox's "Keep Tabs Hidden" notice is already accepted for DesertFox and for no other id, so tabs.hide opens no notice panel.
  // The case checks the stored choice Firefox reads before it opens the panel, then hides a tab through the real tabs.hide.
  await run_case("with the module on, tabs.hide from DesertFox opens no notice panel", async () => {
    const confirmed = (id) =>
      chrome(`(async () => {
        const { ExtensionControlledPopup } = ChromeUtils.importESModule("resource:///modules/ExtensionControlledPopup.sys.mjs");
        return new ExtensionControlledPopup({ confirmedType: "tabHideNotification" }).userHasConfirmed(${JSON.stringify(id)});
      })()`);
    await poll_until("the notice to be accepted for DesertFox", () => confirmed("desertfox@uhs-robert"), { timeout_ms: 8000 });
    expect(!(await confirmed("someone.else@example.test")), "another id is not accepted");
    expect((await evaluate_in_background(rdp, "desertfox@uhs-robert", `typeof browser.tabs.hide`)) === "function", "tabs.hide is available to DesertFox");
    const tab_id = await chrome(`(async () => {
      const w = ${W};
      const tab = w.gBrowser.addTrustedTab("about:blank");
      Services.desertfox_key_test_hide_tab = tab;
      const { ExtensionParent } = ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs");
      return ExtensionParent.apiManager.global.tabTracker.getId(tab);
    })()`);
    try {
      const hidden = await evaluate_in_background(rdp, "desertfox@uhs-robert", `browser.tabs.hide(${tab_id})`);
      expect(Array.isArray(hidden) && hidden.includes(tab_id), "the tab was hidden");
      await steps.chrome(`(async () => new Promise((resolve) => ${W}.setTimeout(resolve, 600)))()`);
      const state = await chrome(`(async () => ${W}.document.getElementById("extension-notification-panel")?.state ?? null)()`);
      expect(state !== "open" && state !== "showing", `the notice panel is ${state}`);
    } finally {
      await chrome(`(async () => { const w = ${W}; w.gBrowser.removeTab(Services.desertfox_key_test_hide_tab); Services.desertfox_key_test_hide_tab = undefined; })()`);
    }
  });
}
