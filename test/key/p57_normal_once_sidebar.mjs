// The one-shot normal prefix <A-o> with the focus in Firefox's sidebar: j and 3j after it scroll the page and leave the focus on the row, after a finished one-shot Firefox's menu bar is not active and the next j reaches the list, and the idle time spares a hold that shows the root list.
// The module takes the chord's own keydown and the Alt keyup that follows it.
import { ALT } from "./harness.mjs";
import { module_steps } from "./browser_module_steps.mjs";

export const areas = ["keys", "tabs"];

const W = `Services.wm.getMostRecentWindow("navigator:browser")`;
const STATE_KEY = "desertfox_browser_module_state";
const HELLO_KEY = "desertfox_browser_module_hello";
const HELPERS = `
  const w = ${W};
  const name = (n) => n ? n.localName + (n.id ? "#" + n.id : "") + (n.dataset?.guid ? "@" + n.dataset.guid : "") + (n.getAttribute?.("aria-label") ? "[" + n.getAttribute("aria-label") + "]" : "") : null;
  const deep = (doc) => { let a = doc?.activeElement; while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement; return a; };
`;
// The module's which-key panel in the newest window, read through its closed shadow root, or null while none is up.
const PANEL_NOW = `(async () => {
  const host = [...${W}.document.documentElement.children].find((child) => child.className === "desertfox-whichkey-host");
  const root = host?.openOrClosedShadowRoot;
  if (!root) return null;
  return { title: root.querySelector(".chip")?.textContent ?? "", rows: [...root.querySelectorAll(".row")].length };
})()`;
// The idle time of the hold in desertfox-sidebar.js, which waits while the which-key panel shows.
const ONCE_IDLE_MS = 3000;

export async function run_cases(context) {
  const { run_case, setup, expect, poll_until, press_keys, sleep, open_page, on_teardown, events, wait_event, scroll_of, in_background, clear_notices } = context;
  const steps = module_steps(context);
  const { chrome, session_value } = steps;

  const focus = () =>
    chrome(`(async () => { ${HELPERS}
      const doc = w.SidebarController.browser.contentDocument;
      const panel_focus = deep(doc);
      const input = panel_focus?.localName === "input" ? panel_focus : null;
      return { panel: name(panel_focus), value: input?.value ?? null, page: w.document.activeElement === w.gBrowser.selectedBrowser, in_panel: w.document.activeElement === w.SidebarController.browser };
    })()`);
  const held = () => chrome(`(async () => Services.desertfox_browser_module.keys_held_by(${W}) ?? null)()`);
  const menu_bar = () => chrome(`(async () => { const bar = ${W}.document.getElementById("toolbar-menubar"); return { window_active: Services.focus.activeWindow === ${W}, inactive: bar?.getAttribute("inactive") ?? null, open: [...${W}.document.querySelectorAll("menupopup")].filter((p) => p.state === "open").length }; })()`);
  const debug = async () => JSON.stringify({ focus: await focus(), held: await held(), menu_bar: await menu_bar() });
  const explain = async (wait) => {
    try {
      return await wait;
    } catch (error) {
      throw new Error(`${error.message}: ${await debug()}`);
    }
  };
  const show_history = async () => {
    await chrome(`(async () => { const w = ${W}; w.focus(); await w.SidebarController.show("viewHistorySidebar"); })()`);
    await explain(poll_until("the history search box to take the focus", async () => (await focus()).value !== null, { timeout_ms: 5000 }));
  };
  const hide_panel = () => chrome(`(async () => { const w = ${W}; if (w.SidebarController.isOpen) w.SidebarController.hide(); w.gBrowser.selectedBrowser.focus(); })()`);
  const into_list = async () => {
    await press_keys("-k", "Escape");
    await explain(poll_until("Escape to move the focus from the search box to the list", async () => {
      const now = await focus();
      return now.value === null && now.panel !== null;
    }));
  };
  const arm = async () => {
    await press_keys(...ALT("o"));
    await explain(poll_until("Alt+O to hold the window's keys", async () => (await held()) === "sidebar_once", { timeout_ms: 3000 }));
  };
  const select_first_tab = () => chrome(`(async () => { const w = ${W}; w.gBrowser.selectedTab = w.gBrowser.tabs[0]; })()`);

  await setup("turn the module on, open two pages and wait for the hello", async () => {
    await steps.turn_on_module();
    await open_page("page", "p57s_a", { new_tab: false });
    await open_page("page", "p57s_b", { new_tab: true });
    on_teardown(hide_panel);
    await poll_until("the hello and the state's chord", async () => (await session_value(HELLO_KEY))?.module_version !== undefined && (await session_value(STATE_KEY))?.normal_once_keys?.includes("<A-o>"), { timeout_ms: 5000 });
  });

  await run_case("in the history list, Alt+O then j and 3j scroll the page, the focus stays on the row, and the next j moves the list", async () => {
    await select_first_tab();
    await show_history();
    await into_list();
    const row = (await focus()).panel;
    let mark = events.length;
    await arm();
    await press_keys("j");
    await explain(wait_event(mark, scroll_of("p57s_a"), "j after Alt+O to scroll the page"));
    await explain(poll_until("the hold to end after the leaf", async () => (await held()) === null));
    mark = events.length;
    await arm();
    await press_keys("3", "j");
    await explain(wait_event(mark, scroll_of("p57s_a"), "3j after Alt+O to scroll the page"));
    const now = await focus();
    expect(now.panel === row && now.in_panel, `the focus left the row ${row}: ${JSON.stringify(now)}`);
    await press_keys("j");
    await explain(poll_until("a plain j to move the list again", async () => (await focus()).panel !== row));
    await hide_panel();
  });

  await run_case("after a finished one-shot in the history list, Firefox's menu bar is not active and a plain j reaches the list", async () => {
    await select_first_tab();
    await show_history();
    await into_list();
    const row = (await focus()).panel;
    const mark = events.length;
    await arm();
    await press_keys("j");
    await explain(wait_event(mark, scroll_of("p57s_a"), "j after Alt+O to scroll the page"));
    await explain(poll_until("the hold to end after the leaf", async () => (await held()) === null));
    await sleep(300);
    const bar = await menu_bar();
    expect(bar.inactive === "true" && bar.open === 0, `the menu bar is active after the one-shot: ${JSON.stringify(bar)}`);
    await press_keys("j");
    await explain(poll_until("a plain j to move the list", async () => (await focus()).panel !== row));
    await hide_panel();
  });

  await run_case("in the history list, Alt+O then 3J switches the tab and the focus ends where a single J leaves it", async () => {
    const selected = () => chrome(`(async () => ${W}.gBrowser.tabContainer.selectedIndex)()`);
    const after = async (keys, what) => {
      await select_first_tab();
      await show_history();
      await into_list();
      await arm();
      await press_keys(...keys);
      await explain(poll_until(`${what} to switch to the second tab`, async () => (await selected()) === 1, { timeout_ms: 5000 }));
      await explain(poll_until("the hold to end after the leaf", async () => (await held()) === null));
      await sleep(500);
      const now = await focus();
      await hide_panel();
      return now;
    };
    const single = await after(["J"], "J");
    const counted = await after(["3", "J"], "3J");
    expect(JSON.stringify(counted) === JSON.stringify(single), `3J left the focus at ${JSON.stringify(counted)}, a single J at ${JSON.stringify(single)}`);
  });

  await run_case("Escape and a key the tree lacks end the hold and run nothing, and the idle time spares a hold that shows the root list", async () => {
    await select_first_tab();
    await show_history();
    await into_list();
    const row = (await focus()).panel;
    await arm();
    await press_keys("-k", "Escape");
    await explain(poll_until("Escape to end the hold", async () => (await held()) === null));
    expect((await focus()).panel === row, "Escape after Alt+O left the list");
    await arm();
    // f starts hints, which need page code, so the tree has no f. The extension says why in a desktop notification, which can take the focus from the window.
    await clear_notices();
    on_teardown(clear_notices);
    await press_keys("f");
    await explain(poll_until("f to end the hold", async () => (await held()) === null));
    const notices = async () => Object.values((await in_background(`browser.notifications.getAll()`)) ?? {}).length;
    await explain(poll_until("f after Alt+O to show why it does not run", async () => (await notices()) > 0, { timeout_ms: 5000 }));
    await clear_notices();
    await chrome(`(async () => { ${W}.focus(); })()`);
    await explain(poll_until("the window to have the focus again", () => chrome(`(async () => Services.focus.activeWindow === ${W})()`)));
    expect((await focus()).panel === row, "f after Alt+O moved the focus");
    await arm();
    await sleep(ONCE_IDLE_MS + 500);
    expect((await held()) !== null, "the idle time ended a hold whose root list is on screen");
    expect((await chrome(PANEL_NOW)) !== null, "the root list went");
    await press_keys("-k", "Escape");
    await explain(poll_until("Escape to end the hold that outlived the idle time", async () => (await held()) === null));
    await press_keys("j");
    await explain(poll_until("j after the idle end to move the list", async () => (await focus()).panel !== row));
    await hide_panel();
  });
}
