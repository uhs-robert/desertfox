// Macro recording: q<reg> starts, the badge says so in the page, q again stops and stores the steps in the register, and qA adds to a stored macro.

export const areas = ["keys", "whichkey"];

export async function run_cases({ run_case, open_page, poll_until, press_keys, hint_label_count, send_keys, sleep, tab_switch_mark, tabs_shown_since, expect, wait_event, events, in_active_tab, badge_is, settle_focus }) {
  const read_register = (name) => in_active_tab(`browser.runtime.sendMessage({ type: "register_read", name: ${JSON.stringify(name)} })`);
  const ids_of = async (name) => (await read_register(name))?.map?.((step) => step.id);

  await run_case("qa shows the recording badge, and q stops it and stores the keys pressed between", async () => {
    await open_page("page", "p9mac_one", { new_tab: true });
    await settle_focus();
    let mark = events.length;
    await press_keys("q", "a");
    await wait_event(mark, badge_is("p9mac_one", "NORMAL recording @a"), "the recording badge after qa");
    await press_keys("j", "G", "k");
    mark = events.length;
    await press_keys("q");
    await wait_event(mark, badge_is("p9mac_one", "NORMAL"), "the plain badge after q");
    await poll_until("register a to hold the two scrolls", async () => JSON.stringify(await ids_of("a")) === JSON.stringify(["scroll.lines", "scroll.to", "scroll.lines"]));
  });

  await run_case("qA adds to macro a, and q q stores an empty macro", async () => {
    let mark = events.length;
    await press_keys("q", "A");
    await wait_event(mark, badge_is("p9mac_one", "NORMAL recording @A"), "the recording badge after qA");
    await press_keys("j");
    mark = events.length;
    await press_keys("q");
    await wait_event(mark, badge_is("p9mac_one", "NORMAL"), "the plain badge after q");
    await poll_until("register a to hold four scrolls", async () => (await ids_of("a"))?.length === 4);
    // The stop key arrives with the tree that the badge comes from, so each q waits for the badge.
    mark = events.length;
    await press_keys("q", "b");
    await wait_event(mark, badge_is("p9mac_one", "NORMAL recording @b"), "the recording badge after qb");
    await press_keys("q");
    await poll_until("register b to hold an empty macro", async () => JSON.stringify(await read_register("b")) === "[]");
  });

  await run_case("Escape ends a hint pick that began while recording, and q still stops", async () => {
    await open_page("hints", "p9mac_hint", { new_tab: true });
    await settle_focus();
    let mark = events.length;
    await press_keys("q", "c");
    await wait_event(mark, badge_is("p9mac_hint", "NORMAL recording @c"), "the recording badge after qc");
    await press_keys("f");
    await poll_until("the hint labels after f", async () => (await hint_label_count()) > 0);
    await press_keys("-k", "Escape");
    await poll_until("the hint labels to go after Escape", async () => (await hint_label_count()) === 0);
    mark = events.length;
    await settle_focus();
    await press_keys("q");
    await wait_event(mark, badge_is("p9mac_hint", "NORMAL"), "the plain badge after q");
  });

  await run_case("a held J records one tab.next, not one per repeat", async () => {
    await open_page("page", "p9mac_held_a", { new_tab: true });
    await open_page("page", "p9mac_held_b", { new_tab: true });
    await settle_focus();
    let mark = events.length;
    await press_keys("q", "h");
    await wait_event(mark, badge_is("p9mac_held_b", "NORMAL recording @h"), "the recording badge after qh");
    const switch_mark = await tab_switch_mark();
    await send_keys("-M", "shift", "-P", "j", "-s", "1000", "-p", "j", "-m", "shift");
    await sleep(400);
    const switched = (await tabs_shown_since(switch_mark)).length;
    expect(switched >= 2, `the held J switched ${switched} times, so no repeat reached the router`);
    await settle_focus();
    await press_keys("q");
    await poll_until("register h to hold the held J", async () => (await read_register("h")) !== undefined);
    const ids = await ids_of("h");
    expect(JSON.stringify(ids) === JSON.stringify(["tab.next"]), `the held J recorded ${JSON.stringify(ids)}`);
  });
}
