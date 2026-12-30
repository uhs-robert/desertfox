// The relative tab numbers of the browser module: the count beside a tab's icon reaches that tab with J or K, hidden and collapsed tabs get none, and the setting takes the numbers away again. Behavior: docs/design/browser_module.md.
// Set DESERTFOX_SHOT_DIR to also save screenshots of the strip.
import { module_steps } from "./browser_module_steps.mjs";

export const areas = ["tabs"];

const W = `Services.wm.getMostRecentWindow("navigator:browser")`;

export async function run_cases(context) {
  const { run_case, setup, expect, poll_until, press_keys, on_teardown, run_line, take_shot, sleep } = context;
  const steps = module_steps(context);
  const { chrome, home } = steps;
  const shot_dir = process.env.DESERTFOX_SHOT_DIR;
  const shot = async (name) => {
    if (!shot_dir) return;
    await sleep(500);
    await take_shot(`${shot_dir}/tab-numbers-${name}.png`);
  };

  // Each tab's number, "" for none, and which tab is selected.
  const strip = () =>
    chrome(`(async () => {
      const w = ${W};
      return { selected: w.gBrowser.tabs.indexOf(w.gBrowser.selectedTab), numbers: w.gBrowser.tabs.map((tab) => tab.querySelector(".tab-content").getAttribute("desertfox-tab-number") ?? "") };
    })()`);
  const poll_numbers = async (what, expected) => {
    let seen;
    await poll_until(`${what}: the numbers ${JSON.stringify(expected)}`, async () => {
      seen = (await strip()).numbers;
      return JSON.stringify(seen) === JSON.stringify(expected);
    }, { timeout_ms: 5000 }).catch((error) => {
      throw new Error(`${error.message}, saw ${JSON.stringify(seen)}`);
    });
  };
  // What Firefox draws on the tab at `index`, so a sheet that did not load or no longer matches the markup fails.
  const drawn = (index) => chrome(`(async () => ${W}.getComputedStyle(${W}.gBrowser.tabs[${index}].querySelector(".tab-content"), "::before").content)()`);
  const tabs = (code) => chrome(`(async () => { const w = ${W}; const tabs = w.gBrowser.tabs; ${code} })()`);
  const close_other_tabs = () => tabs(`for (const tab of tabs.slice(1)) w.gBrowser.removeTab(tab);`);

  await setup("turn the module and the numbers on", async () => {
    await steps.turn_on_module();
    await home("tab_numbers");
    await run_line(":set browser_relative_tab_numbers true");
    on_teardown(() => close_other_tabs());
    await tabs(`for (let i = 0; i < 5; i++) w.gBrowser.addTrustedTab("about:blank");`);
  });

  await run_case("each tab shows the count that J or K needs to reach it", async () => {
    await poll_numbers("the first tab selected", ["", "1", "2", "3", "4", "5"]);
    expect((await drawn(3)) === '"3"', `the tab three away draws ${await drawn(3)}`);
    // One step from the first tab: J goes to the next tab, and K wraps to the last.
    for (const [key, target] of [["J", 1], ["K", 5]]) {
      await tabs(`w.gBrowser.selectedTab = tabs[0];`);
      await poll_numbers("back on the first tab", ["", "1", "2", "3", "4", "5"]);
      await press_keys("1", key);
      await poll_until(`${key} to reach tab ${target}`, async () => (await strip()).selected === target, { timeout_ms: 3000 });
    }
    await tabs(`w.gBrowser.selectedTab = tabs[0];`);
    await home("tab_numbers_count");
    await poll_numbers("the first tab selected again", ["", "1", "2", "3", "4", "5"]);
    await press_keys("3", "J");
    await poll_until("3J to reach the tab that showed 3", async () => (await strip()).selected === 3, { timeout_ms: 3000 });
    await poll_numbers("the numbers to count from the new tab", ["3", "2", "1", "", "1", "2"]);
  });

  await run_case("hidden and collapsed tabs have no number and are not counted", async () => {
    await tabs(`w.gBrowser.selectedTab = tabs[0]; w.gBrowser.hideTab(tabs[1], "desertfox@uhs-robert");`);
    await poll_numbers("a hidden tab", ["", "", "1", "2", "3", "4"]);
    await tabs(`w.gBrowser.addTabGroup([tabs[3], tabs[4]], { label: "TN", insertBefore: tabs[3] }).collapsed = true;`);
    await poll_numbers("a collapsed group", ["", "", "1", "", "", "2"]);
    await tabs(`w.gBrowser.showTab(tabs[1]); w.document.querySelector('tab-group[label="TN"]').collapsed = false; w.document.querySelector('tab-group[label="TN"]').ungroupTabs();`);
    await poll_numbers("all tabs back", ["", "1", "2", "3", "4", "5"]);
    await tabs(`w.gBrowser.pinTab(tabs[5]);`);
    await poll_numbers("a tab pinned to the front", ["1", "", "1", "2", "3", "4"]);
    await tabs(`w.gBrowser.unpinTab(tabs[0]); w.gBrowser.moveTabTo(w.gBrowser.tabs[0], { tabIndex: w.gBrowser.tabs.length - 1 });`);
  });

  await run_case("the setting off takes the numbers away, and on brings them back", async () => {
    await home("tab_numbers_off");
    await run_line(":set browser_relative_tab_numbers false");
    await poll_until("no number on any tab", async () => (await strip()).numbers.every((number) => number === ""), { timeout_ms: 5000 });
    expect((await drawn(3)) === "none", `a tab still draws ${await drawn(3)}`);
    await run_line(":set browser_relative_tab_numbers true");
    await poll_until("the numbers to come back", async () => (await strip()).numbers.some((number) => number !== ""), { timeout_ms: 5000 });
  });

  await run_case("the vertical strip shows them expanded and collapsed", async () => {
    on_teardown(steps.turn_vertical_tabs_off);
    await chrome(`(async () => Services.prefs.setBoolPref("sidebar.verticalTabs", true))()`);
    await poll_until("the strip to turn vertical", () => chrome(`(async () => ${W}.gBrowser.tabContainer.verticalMode === true)()`));
    await tabs(`w.gBrowser.selectedTab = tabs[2];`);
    for (const expanded of [true, false]) {
      await chrome(`(async () => { ${W}.SidebarController._state.launcherExpanded = ${expanded}; })()`);
      await poll_until(`the strip to ${expanded ? "expand" : "collapse"}`, () => chrome(`(async () => ${W}.gBrowser.tabContainer.hasAttribute("expanded") === ${expanded})()`));
      await poll_numbers("the vertical strip", ["2", "1", "", "1", "2", "3"]);
      expect((await drawn(0)) === '"2"', `the vertical strip draws ${await drawn(0)}`);
      await shot(expanded ? "vertical-expanded" : "vertical-collapsed");
    }
  });

  await run_case("no number covers an audio icon or takes a click, in the expanded and the icon-only strip", async () => {
    on_teardown(steps.turn_vertical_tabs_off);
    await chrome(`(async () => Services.prefs.setBoolPref("sidebar.verticalTabs", true))()`);
    await poll_until("the strip to turn vertical", () => chrome(`(async () => ${W}.gBrowser.tabContainer.verticalMode === true)()`));
    // Enough tabs for two digits, each with one of the three audio icons.
    await tabs(`for (let i = 0; i < 8; i++) w.gBrowser.addTrustedTab("about:blank"); w.gBrowser.selectedTab = w.gBrowser.tabs[0];`);
    // A load that finishes takes a tab's audio attributes away, so they are set once every tab has loaded.
    await poll_until("the new tabs to load", () => tabs(`return tabs.every((tab) => !tab.linkedBrowser.webProgress?.isLoadingDocument && !tab.hasAttribute("busy"));`), { timeout_ms: 8000 });
    await sleep(500);
    await tabs(`w.gBrowser.tabs.slice(1).forEach((tab, at) => tab.setAttribute(["soundplaying", "muted", "activemedia-blocked"][at % 3], "true"));`);
    await poll_until("a two digit number", async () => (await strip()).numbers.includes("13"), { timeout_ms: 5000 });
    for (const expanded of [true, false]) {
      const where = expanded ? "expanded" : "collapsed";
      await chrome(`(async () => { ${W}.SidebarController._state.launcherExpanded = ${expanded}; })()`);
      await poll_until(`the strip to be ${where}`, () => chrome(`(async () => ${W}.gBrowser.tabContainer.hasAttribute("expanded") === ${expanded})()`));
      await sleep(300);
      // The box of each number from its computed style, beside the boxes of the audio icon over the tab's icon and of the audio button after it.
      const numbers = await tabs(`return tabs.slice(1).map((tab) => {
        const content = tab.querySelector(".tab-content");
        const style = w.getComputedStyle(content, "::before");
        const box = content.getBoundingClientRect();
        const px = (value) => parseFloat(value) || 0;
        const height = px(style.height);
        const left = box.x + px(style.left) + px(style.marginLeft);
        const top = box.y + px(style.top) - (style.transform === "none" ? 0 : height / 2);
        const right = left + px(style.width) + px(style.paddingLeft) + px(style.paddingRight);
        const audio = [".tab-icon-overlay", ".tab-audio-button"].map((selector) => tab.querySelector(selector)?.getBoundingClientRect()).filter((rect) => rect?.width > 0);
        const icon = tab.querySelector(".tab-icon-stack").getBoundingClientRect();
        return { number: content.getAttribute("desertfox-tab-number"), shown: audio.length > 0, hit: audio.some((rect) => left < rect.right && right > rect.left && top < rect.bottom && top + height > rect.top), on_icon: right > icon.left + 1, events: style.pointerEvents };
      });`);
      expect(numbers.every((each) => each.shown), `${where}: a tab shows no audio icon: ${JSON.stringify(numbers)}`);
      expect(numbers.every((each) => !each.hit), `${where}: a number covers an audio icon: ${JSON.stringify(numbers)}`);
      expect(numbers.every((each) => each.events === "none"), `${where}: a number takes clicks: ${JSON.stringify(numbers)}`);
      // Expanded, one digit stands before the icon and two sit on its corner.
      if (expanded) expect(numbers.every((each) => each.on_icon === each.number.length > 1), `expanded: a number is in the wrong place: ${JSON.stringify(numbers)}`);
      await shot(`vertical-${where}-audio`);
    }
    await close_other_tabs();
  });
}
