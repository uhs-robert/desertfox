// Macro recording on a page the browser module serves (about:preferences): qa starts the recording through the module's key path, the steps the router runs are kept, q stops it, and @a replays them.
// A key the module takes itself (J, a native command) reaches the macro through the module's `macro.step`, in the order typed, and a held key records once.
// A replay on such a page runs the module's steps through its `macro.replay_step`, in order with the router's steps.
import { module_steps, read_state } from "./browser_module_steps.mjs";

export const areas = ["keys", "tabs"];

const STATE_KEY = "desertfox_browser_module_state";
const W = `Services.wm.getMostRecentWindow("navigator:browser")`;

export async function run_cases(context) {
  const { run_case, setup, expect, poll_until, press_keys, send_keys, in_background, on_teardown } = context;
  const steps = module_steps(context);
  const { chrome, session_value, open_tab, focus_page, home, watch_switches, switch_count } = steps;

  const selected_index = () => chrome(`(async () => ${W}.gBrowser.tabContainer.selectedIndex)()`);
  const select_index = (index) => chrome(`(async () => { const w = ${W}; w.gBrowser.selectedTab = w.gBrowser.tabs[${index}]; })()`);
  const recording = () => in_background(`browser.storage.session.get("desertfox_macro_recording").then((items) => items.desertfox_macro_recording?.register ?? null)`);
  const macro_a = () => in_background(`browser.storage.local.get("desertfox_register_a").then((items) => items.desertfox_register_a ?? null)`);
  const tree_q = async () => (await session_value(STATE_KEY))?.tree?.children?.q;

  // A failed wait must not leave a recording on for the pieces after this one.
  on_teardown(() => in_background(`browser.storage.session.remove(["desertfox_macro_recording", "desertfox_private_macro_recording"])`));

  await setup("turn the module on, with the tree in its state", async () => {
    await steps.turn_on_module();
    // An older macro in register a would pass the wait for the new one.
    await in_background(`browser.storage.local.remove("desertfox_register_a")`);
    await poll_until("the state to hold the record key", async () => typeof (await tree_q()) === "object");
  });

  // Starts a recording into `register` on the selected tab and waits for the module's tree to say so.
  const start_recording = async (register) => {
    // The macro of the case before would pass the wait for this one.
    await in_background(`browser.storage.local.remove("desertfox_register_${register}")`);
    await press_keys("q", register);
    await poll_until(`the recording into ${register}`, async () => (await recording()) === register);
    await poll_until("the stop key in the state's tree", async () => (await tree_q()) === "forward");
    await poll_until("the tree to ask for the module's keys", async () => (await session_value(STATE_KEY))?.tree?.records_keys === true);
  };
  const stop_recording = async () => {
    await press_keys("q");
    await poll_until("q to end the recording", async () => (await recording()) === null);
    await poll_until("the record key back in the state's tree", async () => typeof (await tree_q()) === "object");
    // The recording ends before the register is written, so wait for the macro.
    await poll_until("the macro in register a", async () => Array.isArray(await macro_a()));
    return macro_a();
  };

  await run_case("on about:preferences: qa records gt and J in the order typed, q stops, @a replays both", async () => {
    await home("bmm_macro");
    for (const url of ["about:preferences", "about:robots", "about:robots", "about:robots"]) await open_tab(url);
    await select_index(1);
    await focus_page();
    await start_recording("a");
    // gt is forwarded to the router and J is the module's own command. Typed back to back, they must keep their order.
    await press_keys("g", "t", "J");
    await poll_until("gt and J to select tab 3", async () => (await selected_index()) === 3);
    await focus_page();
    const macro = await stop_recording();
    expect(JSON.stringify(macro.map((step) => step.id)) === JSON.stringify(["tab.goto", "tab.next"]), `the macro holds ${JSON.stringify(macro)}, not gt then J`);

    await select_index(1);
    await focus_page();
    await press_keys("@", "a");
    await poll_until("@a to replay gt and J", async () => (await selected_index()) === 3);
    await context.sleep(500);
    expect((await selected_index()) === 3, `the replay left tab ${await selected_index()}, not tab 3`);
  });

  await run_case("on about:preferences: qa 3J q records one tab.next with the count, and @a replays it as one switch each time", async () => {
    await home("bmm_macro_count");
    for (const url of ["about:preferences", "about:robots", "about:robots", "about:robots"]) await open_tab(url);
    await select_index(1);
    await focus_page();
    await start_recording("a");
    await watch_switches();
    await press_keys("3", "J");
    await poll_until("3J to select tab 4", async () => (await selected_index()) === 4);
    await context.sleep(300);
    expect((await switch_count()) === 1, `3J switched ${await switch_count()} times while recording`);
    await select_index(1);
    await focus_page();
    const macro = await stop_recording();
    expect(macro.length === 1 && macro[0].id === "tab.next" && macro[0].count === 3, `the macro holds ${JSON.stringify(macro)}, not one tab.next with count 3`);

    for (const run of [1, 2]) {
      await select_index(1);
      await focus_page();
      await watch_switches();
      await press_keys("@", "a");
      await poll_until(`@a run ${run} to replay 3J`, async () => (await selected_index()) === 4);
      await context.sleep(500);
      expect((await selected_index()) === 4 && (await switch_count()) === 1, `@a run ${run} left tab ${await selected_index()} after ${await switch_count()} switches, not one switch to tab 4`);
    }
  });

  await run_case("a held J on about:preferences records one step", async () => {
    await home("bmm_macro_hold");
    // On a web page DesertFox's content script runs J through the router, which records every repeat, so the held key must stay on module pages: more of them than it repeats.
    const module_tabs = 12;
    await open_tab("about:preferences");
    for (let index = 1; index < module_tabs; index++) await open_tab("about:robots");
    const first = (await selected_index()) - (module_tabs - 1);
    await select_index(first);
    await focus_page();
    await start_recording("a");
    await watch_switches();
    await steps.trace_keys();
    await send_keys("-M", "shift", "-P", "J", "-s", "800", "-p", "J", "-m", "shift");
    await poll_until("the held J to repeat", async () => (await switch_count()) > 1, { timeout_ms: 3000 });
    const switches = await switch_count();
    expect(switches < module_tabs, `the held J switched ${switches} times, past the module pages`);
    await focus_page();
    const kept = await stop_recording();
    if (!(kept.length === 1 && kept[0].id === "tab.next")) {
      // The keydowns the window saw with their repeat mark, and the steps the module sent the extension. The module's own count of the keys it took is private to it.
      const sent = await read_state(async () => ((await session_value("desertfox_browser_module_from_module")) ?? []).filter((message) => message.kind === "macro.step").map(({ args }) => args));
      throw new Error(`the held key recorded ${JSON.stringify(kept)} over ${switches} switches, not one J (keydowns ${JSON.stringify(await steps.key_trace())}, macro.step messages ${JSON.stringify(sent)})`);
    }
  });
}
