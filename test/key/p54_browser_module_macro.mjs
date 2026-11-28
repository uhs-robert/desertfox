// Macro recording on a page the browser module serves (about:preferences): qa starts the recording through the module's key path, the steps the router runs are kept, q stops it, and @a replays them.
// A key the module takes itself (J, a native command) never reaches the router, so the macro does not hold it.
import { module_steps } from "./browser_module_steps.mjs";

export const areas = ["keys", "tabs"];

const STATE_KEY = "desertfox_browser_module_state";
const W = `Services.wm.getMostRecentWindow("navigator:browser")`;

export async function run_cases(context) {
  const { run_case, setup, expect, poll_until, press_keys, in_background, on_teardown } = context;
  const steps = module_steps(context);
  const { chrome, session_value, open_tab, focus_page, home } = steps;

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

  await run_case("on about:preferences: qa records, q stops, @a replays the forwarded step and not the module's own key", async () => {
    await home("bmm_macro");
    for (const url of ["about:preferences", "about:robots", "about:robots"]) await open_tab(url);
    await select_index(1);
    await focus_page();

    await press_keys("q", "a");
    await poll_until("the recording into a", async () => (await recording()) === "a");
    await poll_until("the stop key in the state's tree", async () => (await tree_q()) === "forward");
    // gt is forwarded to the router and recorded. J is the module's own command and is not.
    await press_keys("g", "t");
    await poll_until("gt to select the next tab", async () => (await selected_index()) === 2);
    await focus_page();
    await press_keys("J");
    await poll_until("J to select the next tab", async () => (await selected_index()) === 3);
    await focus_page();
    await press_keys("q");
    await poll_until("q to end the recording", async () => (await recording()) === null);
    await poll_until("the record key back in the state's tree", async () => typeof (await tree_q()) === "object");
    // The recording ends before the register is written, so wait for the macro.
    await poll_until("the macro in register a", async () => (await macro_a())?.length === 1);
    const macro = await macro_a();
    expect(Array.isArray(macro) && macro.length === 1, `the macro holds ${JSON.stringify(macro)}, not the one forwarded step`);

    await select_index(1);
    await focus_page();
    await press_keys("@", "a");
    await poll_until("@a to replay the forwarded step", async () => (await selected_index()) === 2);
    await context.sleep(500);
    expect((await selected_index()) === 2, `the replay left tab ${await selected_index()}, so it played the module's key too`);
  });

  await run_case("a recording started on a web page ends with q on about:preferences", async () => {
    await home("bmm_macro_web");
    await open_tab("about:preferences");
    await select_index(0);
    await focus_page();
    await press_keys("q", "b");
    await poll_until("the recording into b", async () => (await recording()) === "b");
    await select_index(1);
    await focus_page();
    await poll_until("the stop key in the state's tree", async () => (await tree_q()) === "forward");
    await press_keys("q");
    await poll_until("q on the module page to end the recording", async () => (await recording()) === null);
  });
}
