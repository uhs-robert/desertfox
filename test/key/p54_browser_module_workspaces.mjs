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
  const set_hidden = (hidden) =>
    chrome(`(async () => {
      const w = ${W};
      for (const tab of Services.desertfox_key_test_ws_tabs) ${hidden ? `w.gBrowser.hideTab(tab, "desertfox@uhs-robert")` : `w.gBrowser.showTab(tab)`};
    })()`);
  // The label box of the group, as the strip draws it: its rectangle and its computed display.
  const label_box = () =>
    chrome(`(async () => {
      const group = ${W}.document.querySelector("tab-group");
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

  await group_case("a group whose tabs are all hidden shows no label on the horizontal strip", false);
  await group_case("a group whose tabs are all hidden shows no label on the vertical strip", true);
  on_teardown(() => remove_group());
}
