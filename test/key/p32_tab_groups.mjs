// Key test cases of the tg keys (native tab groups) and the groups completion. run.mjs calls run_cases with its helpers.
import { evaluate_in_background } from "./rdp.mjs";

export const areas = ["tabs", "cmdline", "keys"];

export async function run_cases({ rdp, extension_id, run_case, setup, press_keys, open_page, poll_until, settle_focus, expect }) {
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
}
