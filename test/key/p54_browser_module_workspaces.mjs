// The workspace sheet of the browser module: a tab group whose tabs are all hidden shows no label, on the horizontal and the vertical strip, and the label comes back with a shown tab.
import { module_steps } from "./browser_module_steps.mjs";

export const areas = ["tabs"];

const W = `Services.wm.getMostRecentWindow("navigator:browser")`;

export async function run_cases(context) {
  const { run_case, setup, expect, poll_until, on_teardown } = context;
  const steps = module_steps(context);
  const { chrome, home } = steps;

  await setup("turn the module on", () => steps.turn_on_module());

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
  on_teardown(() => remove_group());
}
