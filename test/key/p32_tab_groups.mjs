// Key test cases of the tg keys (native tab groups) and the groups completion. run.mjs calls run_cases with its helpers.
import { evaluate_in_background, evaluate_in_chrome } from "./rdp.mjs";
import { collapsed_layout_steps, LAYOUTS, SWITCH_KEYS } from "./collapsed_layouts.mjs";
import { module_steps } from "./browser_module_steps.mjs";

export const areas = ["tabs", "cmdline", "keys"];

export async function run_cases({ rdp, extension_id, run_case, setup, press_keys, open_page, poll_until, settle_focus, expect, sleep, on_teardown, in_background, run_line, wait_cmdline, type_in_line, close_cmdline }) {
  const background = (code) => evaluate_in_background(rdp, extension_id, code);
  const active = () => background(`(async () => { const [tab] = await browser.tabs.query({ active: true, currentWindow: true }); return { id: tab.id, group_id: tab.groupId, pinned: tab.pinned }; })()`);
  // A tab in no group answers `{ id: -1 }`, because the debugger client does not carry undefined.
  const group_of = (id) => background(`(async () => { const tab = await browser.tabs.get(${id}); return tab.groupId === -1 ? { id: -1 } : browser.tabGroups.get(tab.groupId); })()`);
  // The key goes to the background, so a case polls until its effect shows.
  const wait_group = (id, what, check) => poll_until(what, async () => check(await group_of(id)));

  await setup("open the first group page", () => open_page("page", "p31_one", { new_tab: true }));

  // Measured: without the manifest permission "tabGroups" the API is absent, so a build that drops it fails here.
  await run_case("the tabGroups API is there with the manifest permission", async () => {
    expect((await background(`typeof browser.tabGroups.query`)) === "function", "browser.tabGroups.query is missing");
  });

  await run_case("tgA puts the tab in a new untitled group", async () => {
    const first = (await active()).id;
    await press_keys("tgA");
    await wait_group(first, "the tab to join a group", (group) => group.id !== -1);
    expect((await group_of(first)).title === "", "the new group has a title");
  });

  await run_case("tgD closes the group and every tab in it, and Firefox records the close", async () => {
    await open_page("page", "p32_a", { new_tab: true });
    const one = (await active()).id;
    await settle_focus();
    await press_keys("tgA");
    await wait_group(one, "the first tab to join a group", (group) => group.id !== -1);
    await open_page("page", "p32_b", { new_tab: true });
    const two = (await active()).id;
    await settle_focus();
    const group_id = (await group_of(one)).id;
    await background(`browser.tabs.group({ tabIds: [${two}], groupId: ${group_id} })`);
    await wait_group(two, "the second tab to join the group", (group) => group.id === group_id);
    const before = await background(`(async () => (await browser.sessions.getRecentlyClosed()).length)()`);
    // The nearest tab outside the group, a tie going to the tab after. Firefox would choose its own tab when the focus move is missing.
    const expected = await background(`(async () => {
      const tabs = await browser.tabs.query({ currentWindow: true });
      const at = tabs.find((tab) => tab.id === ${two}).index;
      const outside = tabs.filter((tab) => tab.groupId !== ${group_id});
      const distance = (tab) => Math.abs(tab.index - at) * 2 - (tab.index > at ? 1 : 0);
      return outside.sort((a, b) => distance(a) - distance(b))[0].id;
    })()`);
    await press_keys("tgD");
    await poll_until("both tabs to close", async () => (await background(`(async () => (await browser.tabs.query({})).filter((tab) => [${one}, ${two}].includes(tab.id)).length)()`)) === 0);
    await poll_until("focus on the nearest tab outside the group", async () => (await active()).id === expected);
    // Measured probe: how Firefox lists a closed group. The result goes to docs/firefox-behavior.md.
    const closed = await background(`(async () => (await browser.sessions.getRecentlyClosed()).slice(0, 2).map((entry) => Object.keys(entry).filter((key) => entry[key] && typeof entry[key] === "object")))()`);
    console.log("tgD probe: recently closed before", before, "newest entries", JSON.stringify(closed));
  });

  // The teardown shows the hidden tabs and drops the workspace values, since the window outlives the piece.
  on_teardown(async () => {
    await evaluate_in_chrome(rdp, `(async () => {
      const { ExtensionSettingsStore } = ChromeUtils.importESModule("resource://gre/modules/ExtensionSettingsStore.sys.mjs");
      await ExtensionSettingsStore.initialize();
      ExtensionSettingsStore.removeSetting("${extension_id}", "tabHideNotification", "${extension_id}");
    })()`);
    await in_background(`(async () => {
      const tabs = await browser.tabs.query({});
      const hidden = tabs.filter((tab) => tab.hidden).map((tab) => tab.id);
      if (hidden.length > 0) await browser.tabs.show(hidden);
      for (const tab of tabs) await browser.sessions.removeTabValue(tab.id, "workspace");
      for (const window of await browser.windows.getAll()) for (const value of ["workspace_active", "workspace_left_at"]) await browser.sessions.removeWindowValue(window.id, value);
      await browser.storage.local.remove("desertfox_workspaces");
      await browser.storage.session.remove("desertfox_workspace_seen");
    })()`);
  });

  await run_case("tga lists only the groups of the shown workspace, and a name of another workspace's group starts a new group", async () => {
    await open_page("page", "p32_ws", { new_tab: true });
    const first_ws_tab = (await active()).id;
    await run_line(":tabgroup.add Alpha");
    await poll_until("the tab to join Alpha", async () => (await background(`browser.tabGroups.query({ title: "Alpha" })`)).length === 1);
    // Firefox asks once about hidden tabs, and its panel takes the focus until answered. The stored choice makes it open no panel.
    await evaluate_in_chrome(rdp, `(async () => {
      const { ExtensionSettingsStore } = ChromeUtils.importESModule("resource://gre/modules/ExtensionSettingsStore.sys.mjs");
      await ExtensionSettingsStore.initialize();
      await ExtensionSettingsStore.addSetting("${extension_id}", "tabHideNotification", "${extension_id}", true, () => false);
    })()`);
    await run_line(":workspace.new other");
    await poll_until("the first workspace's tab to hide", async () => (await background(`browser.tabs.get(${first_ws_tab})`)).hidden === true);
    await open_page("page", "p32_ws_other", { new_tab: true });
    await settle_focus();
    await press_keys("tga");
    await wait_cmdline((line) => line.open && line.value.startsWith("tabgroup.add"), "the group picker to open");
    await type_in_line("Alpha", { until: (line) => line.row_texts.length === 0, what: "the list to hold no group of the first workspace" });
    await press_keys("-k", "Return");
    await poll_until("a second group titled Alpha", async () => (await background(`browser.tabGroups.query({ title: "Alpha" })`)).length === 2);
    await run_line(":workspace.switch 1");
    await poll_until("the first workspace's page to show", async () => (await active()).id === first_ws_tab);
    await settle_focus();
    await press_keys("tga");
    await wait_cmdline((line) => line.open && line.value.startsWith("tabgroup.add"), "the group picker to open in the first workspace");
    await type_in_line("Alp", { until: (line) => line.row_texts.length === 1 && line.row_texts[0].includes("Alpha"), what: "the list to show Alpha" });
    await close_cmdline();
  });

  // Tab on a tabgroup.close line starts list mode on the groups of this window: x closes the marked groups with their tabs, and r renames the highlighted group through the value picker.
  await run_case("group list: x closes the marked groups and r renames the highlighted group", async () => {
    // The case makes its own groups, so it holds under KEY_TEST_ONLY. A group of the same title would make the rows ambiguous.
    const make_group = async (id, title) => {
      await open_page("page", id, { new_tab: true });
      const tab = (await active()).id;
      await settle_focus();
      await press_keys("tgA");
      await wait_group(tab, `${title}'s tab to join a group`, (group) => group.id !== -1);
      await background(`browser.tabGroups.update(${(await group_of(tab)).id}, { title: ${JSON.stringify(title)} })`);
      await wait_group(tab, `the group ${title} to take its title`, (group) => group.title === title);
      return tab;
    };
    const groups_titled = (prefix) => background(`browser.tabGroups.query({}).then((groups) => groups.filter((group) => group.title.startsWith(${JSON.stringify(prefix)})).map((group) => group.title).sort())`);
    const first = await make_group("p32_lg1", "p32lg_one");
    await make_group("p32_lg2", "p32lg_two");
    const last = await make_group("p32_lg3", "p32lg_three");
    await settle_focus();
    await press_keys(":");
    await wait_cmdline((line) => line.ready, "the line");
    await type_in_line("tabgroup.close p32lg", { until: (line) => line.row_texts.length === 3, what: "the three groups in the list" });
    await press_keys("-k", "Tab");
    await wait_cmdline((line) => line.prompt === "group: " && line.selected !== null && line.note.startsWith("list: group"), "list mode on a group row");
    // r renames the highlighted group, whatever its title, and the list follows the model.
    await press_keys("r");
    await wait_cmdline((line) => line.prompt === "title: ", "the title picker");
    await type_in_line("p32lg_renamed");
    await press_keys("-k", "Return");
    await poll_until("a group to take the new title", async () => (await groups_titled("p32lg_renamed")).length === 1);
    await wait_cmdline((line) => line.prompt === "group: " && line.row_texts.length === 3, "list mode back on the groups");
    await press_keys("-M", "ctrl", "a", "-m", "ctrl");
    await wait_cmdline((line) => line.selected_tabs === 3, "all three groups to be selected");
    await press_keys("x");
    await poll_until("every marked group to close with its tabs", async () => (await groups_titled("p32lg")).length === 0);
    await poll_until("the groups' tabs to close", async () => (await background(`browser.tabs.query({}).then((tabs) => tabs.filter((tab) => [${first}, ${last}].includes(tab.id)).length)`)) === 0);
    await press_keys("-k", "Escape");
    await press_keys("-k", "Escape");
    await wait_cmdline((line) => !line.open, "the line to close");
    await settle_focus();
  });

  // J, K and dd on a web page, with a collapsed group among the tabs. Firefox's own switch is the oracle for the keys, and its stop beside the closing tab for the close.
  const W = `Services.wm.getMostRecentWindow("navigator:browser")`;
  const steps = module_steps({ rdp, poll_until, run_line, press_keys, sleep, on_teardown, open_page, expect });
  const layouts = collapsed_layout_steps({ chrome: steps.chrome, W, press_keys, focus_page: steps.focus_page, poll_until, expect, sleep });
  const own_page = async (name) => {
    await open_page("page", `p32_cg_${name}`, { new_tab: true });
    await settle_focus();
    await layouts.keep_current();
  };

  for (const name of ["ahead", "current_inside", "between_target", "both_ends", "pinned_wrap", "hidden"]) {
    await run_case(`J, 4J, K and 3K skip the tabs of a collapsed group as Firefox's switch does, layout ${name}`, async () => {
      await own_page(name);
      for (const keys of SWITCH_KEYS) await layouts.switches_like_firefox("web page", LAYOUTS[name], keys, steps.watch_switches, steps.switch_count);
      await layouts.leave();
    });
  }

  await run_case("dd leaves a collapsed group after the tab and focuses the tab past it", async () => {
    await own_page("dd");
    await layouts.closes_to_stop("web page", LAYOUTS.just_before, "dd", 1);
    await layouts.leave();
  });

  await run_case("D leaves a collapsed group before the tab and focuses the tab before it", async () => {
    await own_page("D");
    await layouts.closes_to_stop("web page", LAYOUTS.just_after, "D", -1);
    await layouts.leave();
  });
}
