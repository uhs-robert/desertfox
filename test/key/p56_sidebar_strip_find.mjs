// The find in the vertical tab strip, with real keys: / opens the command line over the strip, each typed key highlights the tabs whose title or address match, Enter focuses the first match,
// n and N move between matches and wrap, and Escape clears the highlight while n and N keep the text.
import { module_steps, panel_steps } from "./browser_module_steps.mjs";

export const areas = ["keys", "tabs", "cmdline"];

const W = `Services.wm.getMostRecentWindow("navigator:browser")`;
const STATE_KEY = "desertfox_browser_module_state";

export async function run_cases(context) {
  const { run_case, setup, expect, poll_until, press_keys, open_page, on_teardown } = context;
  const steps = module_steps(context);
  const { chrome, session_value, module_status } = steps;
  const panel = panel_steps(context, steps);

  // The strip as indexes into gBrowser.tabs: the highlight of each tab, the strip's focus, the window's focused element and whether the line is up.
  const strip = () =>
    chrome(`(async () => {
      const w = ${W};
      const tabs = w.gBrowser.tabs;
      const focused = w.document.commandDispatcher.focusedElement;
      const panel = w.document.getElementById("desertfox-cmdline-panel");
      return { marks: tabs.map((tab) => tab.getAttribute("desertfox-strip-find") ?? ""), focused: tabs.indexOf(w.gBrowser.tabContainer.ariaFocusedItem), window: focused ? focused.localName : null, line: panel ? panel.state : "none", count: tabs.length };
    })()`);
  const explain = async (wait) => {
    try {
      return await wait;
    } catch (error) {
      throw new Error(`${error.message}: ${JSON.stringify({ strip: await strip(), status: await module_status() })}`);
    }
  };
  const marks_are = (wanted, what) => explain(poll_until(what, async () => JSON.stringify((await strip()).marks.map((mark) => mark !== "")) === JSON.stringify(wanted), { timeout_ms: 5000 }));
  const focus_is = (index, what) => explain(poll_until(what, async () => (await strip()).focused === index, { timeout_ms: 5000 }));
  const line_closed = (what) => explain(poll_until(what, async () => (await panel.state()).state === "none", { timeout_ms: 5000 }));
  // The line is up and takes typed keys, then holds `text`.
  async function find_line(text) {
    await press_keys("/");
    await panel.wait_open("/");
    await press_keys(text);
    await panel.line_holds(text);
  }

  async function fresh() {
    await chrome(`(async () => { const w = ${W}; w.gBrowser.selectedTab = w.gBrowser.tabs[0]; await new Promise((resolve) => setTimeout(resolve, 200)); w.focus(); w.gBrowser.selectedTab.focus(); w.gBrowser.tabContainer.ariaFocusedItem = w.gBrowser.selectedTab; })()`);
    await explain(poll_until("the first tab to take the focus", async () => {
      const now = await strip();
      return now.focused === 0 && now.window === "tab";
    }));
  }

  await setup("turn the module on, open three pages and turn the strip vertical", async () => {
    await steps.turn_on_module();
    expect((await module_status()).features.includes("desertfox-sidebar.js"), `the sidebar feature is not loaded: ${JSON.stringify(await module_status())}`);
    await open_page("page", "p56fa", { new_tab: false });
    for (const page of ["p56fb", "p56fc"]) await open_page("page", page, { new_tab: true });
    await chrome(`(async () => { Services.prefs.setBoolPref("sidebar.verticalTabs", true); })()`);
    // Leaving the vertical strip drops the focus it held into the chrome, where no page has it. The page is focused once the strip is horizontal, so the cleanup's key probe finds it.
    on_teardown(async () => {
      await chrome(`(async () => Services.prefs.clearUserPref("sidebar.verticalTabs"))()`);
      await poll_until("the strip to turn horizontal", () => chrome(`(async () => ${W}.gBrowser.tabContainer.verticalMode === false)()`));
      await chrome(`(async () => { const w = ${W}; w.gBrowser.selectedTab = w.gBrowser.tabs[0]; w.focus(); w.gBrowser.selectedBrowser.focus(); })()`);
    });
    await poll_until("the strip to turn vertical", () => chrome(`(async () => ${W}.gBrowser.tabContainer.verticalMode === true)()`));
    await poll_until("the state to carry the n and N rows", async () => (await session_value(STATE_KEY))?.sidebar_keys?.some((row) => row.id === "sidebar.find_next") === true, { timeout_ms: 5000 });
  });

  await run_case("/ opens the line, typing highlights the matching tabs by address, and Enter focuses the first one and gives the strip its focus back", async () => {
    await fresh();
    await find_line("p56fb");
    await marks_are([false, true, false], "the typed text to highlight the second tab alone");
    await press_keys("-k", "Return");
    await line_closed("Enter to close the line");
    await focus_is(1, "Enter to focus the match");
    const now = await strip();
    expect(now.window === "tab", `the strip did not get the focus back: ${JSON.stringify(now)}`);
    expect(now.marks[1] === "current", `the match is not the current one: ${JSON.stringify(now)}`);
  });

  await run_case("n and N move between matches and wrap, and Escape in the strip clears the highlight", async () => {
    await fresh();
    await find_line("p56f");
    await marks_are([true, true, true], "the text to highlight every test tab");
    await press_keys("-k", "Return");
    await line_closed("Enter to close the line");
    await focus_is(0, "Enter to focus the first match");
    await press_keys("n");
    await focus_is(1, "n to move to the next match");
    await press_keys("n");
    await focus_is(2, "a second n");
    await press_keys("n");
    await focus_is(0, "n to wrap to the first match");
    await press_keys("N");
    await focus_is(2, "N to wrap to the last match");
    await press_keys("-k", "Escape");
    await marks_are([false, false, false], "Escape in the strip to clear the highlight");
  });

  await run_case("Escape in the line clears the highlight and keeps the text, so n still moves", async () => {
    await fresh();
    await find_line("p56f");
    await marks_are([true, true, true], "the text to highlight every test tab");
    await press_keys("-k", "Escape");
    await line_closed("Escape to close the line");
    await marks_are([false, false, false], "Escape to clear the highlight");
    await focus_is(0, "the strip's focus to stay");
    await press_keys("n");
    await focus_is(1, "n to move on with the kept text");
  });
}
