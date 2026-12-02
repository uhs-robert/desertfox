// The tab range in the vertical tab strip, with real keys: v makes the focused tab the active one and starts the range there. j, k and G extend it through the extension's range commands, an action key acts on the range and ends it, and Escape or a key off the range table ends it. wm and wn end the range with its tabs selected and open the command line panel, which sends them to a workspace, also from Space marks.
// Firefox's multiselection is the display. The strip keeps the focus throughout.
import { module_steps, panel_steps } from "./browser_module_steps.mjs";
import { evaluate_in_background } from "./rdp.mjs";

export const areas = ["keys", "tabs"];

const W = `Services.wm.getMostRecentWindow("navigator:browser")`;
const STATE_KEY = "desertfox_browser_module_state";
const CLIPBOARD_TEXT = `(async () => {
  const transferable = Cc["@mozilla.org/widget/transferable;1"].createInstance(Ci.nsITransferable);
  transferable.init(null);
  transferable.addDataFlavor("text/plain");
  Services.clipboard.getData(transferable, Services.clipboard.kGlobalClipboard, null);
  const data = {};
  try { transferable.getTransferData("text/plain", data); } catch { return ""; }
  return data.value.QueryInterface(Ci.nsISupportsString).data;
})()`;
const HELPERS = `
  const w = ${W};
  const name = (n) => n ? n.localName + (n.id ? "#" + n.id : "") : null;
`;

export async function run_cases(context) {
  const { rdp, extension_id, run_case, setup, expect, poll_until, press_keys, open_page, on_teardown } = context;
  const steps = module_steps(context);
  const { chrome, turn_vertical_tabs_off, session_value, module_status } = steps;
  const panel = panel_steps(context, steps);
  const background = (code) => evaluate_in_background(rdp, extension_id, code);

  // The strip as indexes into gBrowser.tabs: the active tab, the selected ones, the one with the strip's focus, and what holds the window's focus.
  const strip = () =>
    chrome(`(async () => { ${HELPERS}
      const tabs = w.gBrowser.tabs;
      const strip = w.gBrowser.tabContainer;
      return { active: tabs.indexOf(w.gBrowser.selectedTab), selected: tabs.filter((tab) => tab.multiselected || tab.selected).map((tab) => tabs.indexOf(tab)), focused: tabs.indexOf(strip.ariaFocusedItem), pinned: tabs.filter((tab) => tab.pinned).length, count: tabs.length, window: name(w.document.commandDispatcher.focusedElement) };
    })()`);
  const explain = async (wait) => {
    try {
      return await wait;
    } catch (error) {
      throw new Error(`${error.message}: ${JSON.stringify({ strip: await strip(), status: await module_status() })}`);
    }
  };
  const expect_selected = (wanted, what) => explain(poll_until(what, async () => JSON.stringify((await strip()).selected) === JSON.stringify(wanted), { timeout_ms: 5000 }));

  // The first tab active alone and holding the focus, nothing pinned. The strip's own focus stays where the last case left it unless it is set too.
  async function fresh() {
    await chrome(`(async () => { const w = ${W}; for (const tab of [...w.gBrowser.tabs]) if (tab.pinned) w.gBrowser.unpinTab(tab); w.gBrowser.selectedTab = w.gBrowser.tabs[0]; w.gBrowser.clearMultiSelectedTabs(); await new Promise((resolve) => setTimeout(resolve, 200)); w.focus(); w.gBrowser.selectedTab.focus(); w.gBrowser.tabContainer.ariaFocusedItem = w.gBrowser.selectedTab; })()`);
    await explain(poll_until("the first tab to take the focus", async () => {
      const now = await strip();
      return now.active === 0 && now.focused === 0 && now.selected.length === 1 && /^tab/.test(now.window ?? "");
    }));
  }

  // Closes the tabs past `count` from the end, or adds blank tabs up to it.
  async function back_to(count) {
    await chrome(`(async () => { const w = ${W}; while (w.gBrowser.tabs.length > ${count}) w.gBrowser.removeTab(w.gBrowser.tabs.at(-1)); while (w.gBrowser.tabs.length < ${count}) w.gBrowser.addTab("about:blank", { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() }); })()`);
    await explain(poll_until(`${count} tabs again`, async () => (await strip()).count === count));
  }
  const count_stays = async (count, what) => {
    await new Promise((resolve) => setTimeout(resolve, 600));
    const now = await strip();
    expect(now.count === count, `${what}: ${JSON.stringify(now)}`);
  };

  // j as a plain sidebar key: the strip's focus moves one tab on.
  async function focus_moves(from) {
    await press_keys("j");
    await explain(poll_until("j to move the strip's focus", async () => (await strip()).focused === from + 1));
  }

  await setup("turn the module on, open five pages and turn the strip vertical", async () => {
    await steps.turn_on_module();
    expect((await module_status()).features.includes("desertfox-sidebar.js"), `the sidebar feature is not loaded: ${JSON.stringify(await module_status())}`);
    await open_page("page", "p56r_a", { new_tab: false });
    for (const page of ["p56r_b", "p56r_c", "p56r_d", "p56r_e"]) await open_page("page", page, { new_tab: true });
    await chrome(`(async () => { Services.prefs.setBoolPref("sidebar.verticalTabs", true); })()`);
    on_teardown(turn_vertical_tabs_off);
    on_teardown(() => chrome(`(async () => { const w = ${W}; for (const tab of [...w.gBrowser.tabs]) if (tab.pinned) w.gBrowser.unpinTab(tab); w.gBrowser.clearMultiSelectedTabs(); })()`));
    await poll_until("the strip to turn vertical", () => chrome(`(async () => ${W}.gBrowser.tabContainer.verticalMode === true)()`));
    await poll_until("the state to carry the range table and v", async () => {
      const state = await session_value(STATE_KEY);
      return (state?.tab_range_keys?.length ?? 0) > 0 && (state?.sidebar_keys ?? []).some((row) => row.id === "sidebar.visual");
    }, { timeout_ms: 5000 });
  });

  await run_case("v selects the focused tab and starts the range there, j, k and G extend it, and p pins the range and ends it", async () => {
    await fresh();
    await focus_moves(0);
    await press_keys("v");
    await explain(poll_until("v to make the focused tab the active one", async () => (await strip()).active === 1));
    await press_keys("j");
    await expect_selected([1, 2], "j to extend the range to the next tab");
    await press_keys("j");
    await expect_selected([1, 2, 3], "a second j to extend the range");
    await press_keys("k");
    await expect_selected([1, 2], "k to shrink the range");
    await press_keys("G");
    await expect_selected([1, 2, 3, 4], "G to extend the range to the last tab");
    const before = await strip();
    expect(before.focused === 1 && /^tab/.test(before.window ?? ""), `the strip lost the focus or moved it: ${JSON.stringify(before)}`);
    await press_keys("p");
    await explain(poll_until("p to pin the range", async () => (await strip()).pinned === 4, { timeout_ms: 5000 }));
    await explain(poll_until("the action to end the range", async () => (await strip()).selected.length === 1, { timeout_ms: 5000 }));
  });

  await run_case("Escape ends the range and keeps the focus in the strip, and j then moves the strip's focus", async () => {
    await fresh();
    await press_keys("v");
    await press_keys("j");
    await expect_selected([0, 1], "j to extend the range");
    await press_keys("-k", "Escape");
    await expect_selected([0], "Escape to end the range");
    const now = await strip();
    expect(/^tab/.test(now.window ?? ""), `Escape took the focus out of the strip: ${JSON.stringify(now)}`);
    await focus_moves(now.focused);
  });

  // The workspaces of the window's tabs by name, and whether each is hidden, in strip order.
  const workspaces = () =>
    background(`(async () => {
      const tabs = await browser.tabs.query({ currentWindow: true });
      const entries = (await browser.storage.local.get("desertfox_workspaces")).desertfox_workspaces?.workspaces ?? [];
      const name_of = (tab) => entries.find((entry) => entry.id === tab.workspace)?.name ?? null;
      const tagged = await Promise.all(tabs.map(async (tab) => ({ ...tab, workspace: await browser.sessions.getTabValue(tab.id, "workspace") })));
      return tagged.map((tab) => ({ name: name_of(tab), hidden: tab.hidden }));
    })()`);
  const names_in_strip = async () => (await workspaces()).map(({ name, hidden }) => `${name ?? "-"}${hidden ? " hidden" : ""}`);
  const expect_workspaces = (what, wanted) => explain(poll_until(what, async () => JSON.stringify(await names_in_strip()) === JSON.stringify(wanted), { timeout_ms: 5000 }).catch(async (error) => { throw new Error(`${error.message}: ${JSON.stringify(await names_in_strip())}`); }));
  // Every tab loose and shown in a window with no workspace.
  const no_workspaces = async () => {
    await background(`(async () => {
      const tabs = await browser.tabs.query({});
      const hidden = tabs.filter((tab) => tab.hidden).map((tab) => tab.id);
      if (hidden.length > 0) await browser.tabs.show(hidden);
      for (const tab of tabs) await browser.sessions.removeTabValue(tab.id, "workspace");
      for (const window of await browser.windows.getAll()) for (const value of ["workspace_active", "workspace_previous", "workspace_left_at"]) await browser.sessions.removeWindowValue(window.id, value);
      await browser.storage.local.remove("desertfox_workspaces");
      await browser.storage.session.remove(["desertfox_workspace_seen", "desertfox_workspace_moving"]);
    })()`);
  };
  on_teardown(no_workspaces);

  await run_case("wm in the strip's range opens the line over the kept tabs: Escape sends nothing and gives the strip its focus, w m on them again and Enter sends both once", async () => {
    await no_workspaces();
    await fresh();
    await press_keys("v");
    await press_keys("j");
    await expect_selected([0, 1], "j to extend the range");
    await press_keys("wm");
    await panel.wait_open("wm in the range");
    expect((await panel.line_text()) === "tab.act --workspace ", `the line holds ${await panel.line_text()}`);
    await expect_selected([0, 1], "the tabs to stay selected under the line");
    await press_keys("-k", "Escape");
    await explain(poll_until("Escape to close the line and give the strip its focus", async () => (await panel.state()).state !== "open" && /^tab/.test((await strip()).window ?? "")));
    await expect_selected([0, 1], "Escape to leave the tabs selected");
    expect((await names_in_strip()).every((name) => name === "-"), `Escape sent something: ${await names_in_strip()}`);
    await press_keys("wm");
    await panel.wait_open("wm on the kept tabs");
    await press_keys("strip new");
    await panel.line_holds("tab.act --workspace strip new");
    await press_keys("-k", "Return");
    await expect_workspaces("both tabs to hide in the new workspace", ["strip new hidden", "strip new hidden", "1", "1", "1"]);
  });

  await run_case("wn after Space marks asks for a name and sends the active tab and the marks, and an empty line makes an unnamed workspace", async () => {
    await no_workspaces();
    await fresh();
    await focus_moves(0);
    await press_keys("j");
    await explain(poll_until("j to reach the third tab", async () => (await strip()).focused === 2));
    await press_keys("-k", "space");
    await expect_selected([0, 2], "Space to mark the third tab");
    await press_keys("wn");
    await panel.wait_open("wn after marks");
    expect((await panel.line_text()) === "tab.act --workspace-new ", `the line holds ${await panel.line_text()}`);
    await press_keys("-k", "Return");
    await expect_workspaces("the two marked tabs to hide in an unnamed workspace", ["2 hidden", "1", "2 hidden", "1", "1"]);
  });

  await run_case("a tab switch while the line of wm is open closes it, clears the selection and sends nothing", async () => {
    await no_workspaces();
    await fresh();
    await press_keys("v");
    await press_keys("j");
    await expect_selected([0, 1], "j to extend the range");
    await press_keys("wm");
    await panel.wait_open("wm before a tab switch");
    await chrome(`(async () => { const w = ${W}; w.gBrowser.selectedTab = w.gBrowser.tabs[3]; })()`);
    await explain(poll_until("the line to close", async () => (await panel.state()).state !== "open"));
    await expect_selected([3], "the selection to go with the tab switch");
    expect((await names_in_strip()).every((name) => name === "-"), `the tab switch sent something: ${await names_in_strip()}`);
  });

  await run_case("a selected tab that closes while the line of wm is open is left out, and the rest goes", async () => {
    await no_workspaces();
    await fresh();
    await press_keys("v");
    await press_keys("jj");
    await expect_selected([0, 1, 2], "jj to extend the range");
    await press_keys("wm");
    await panel.wait_open("wm before a tab closes");
    await chrome(`(async () => { const w = ${W}; w.gBrowser.removeTab(w.gBrowser.tabs[1]); })()`);
    await explain(poll_until("the tab to close", async () => (await strip()).count === 4));
    await press_keys("rest");
    await panel.line_holds("tab.act --workspace rest");
    await press_keys("-k", "Return");
    await expect_workspaces("the two tabs left to hide", ["rest hidden", "rest hidden", "1", "1"]);
    await no_workspaces();
    await chrome(`(async () => { const w = ${W}; w.gBrowser.addTab("about:blank", { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() }); })()`);
    await explain(poll_until("five tabs again", async () => (await strip()).count === 5));
  });

  await run_case("a key after w that the range does not bind does nothing, so wx closes and wd copies no tab, the range goes on and Escape after w keeps it", async () => {
    await fresh();
    const { count } = await strip();
    await press_keys("v");
    await press_keys("j");
    await expect_selected([0, 1], "j to extend the range");
    await press_keys("w");
    await press_keys("x");
    await press_keys("w");
    await press_keys("d");
    await press_keys("j");
    await expect_selected([0, 1, 2], "j after wx and wd to extend the range, so neither ended it");
    await press_keys("w");
    await press_keys("-k", "Escape");
    await press_keys("j");
    await expect_selected([0, 1, 2, 3], "j after w and Escape to extend the range, so Escape dropped only the w");
    expect((await strip()).count === count, "wx or wd closed or copied tabs");
  });

  await run_case("a key off the range table ends the range, D does nothing and keeps it, d copies the range and ends it, and x closes the range", async () => {
    await fresh();
    await press_keys("v");
    await press_keys("j");
    await expect_selected([0, 1], "j to extend the range");
    // l unfolds a group in the strip and is no key of the range.
    await press_keys("l");
    await expect_selected([0], "a key off the table to end the range");
    await fresh();
    const { count } = await strip();
    await press_keys("v");
    await press_keys("j");
    await expect_selected([0, 1], "j to extend the range");
    await press_keys("D");
    await count_stays(count, "D closed a tab");
    await press_keys("j");
    await expect_selected([0, 1, 2], "j after D to extend the range, so D did not end it");
    await press_keys("d");
    await explain(poll_until("d to copy the three tabs of the range", async () => (await strip()).count === count + 3, { timeout_ms: 5000 }));
    const copies = await chrome(`(async () => { const tabs = ${W}.gBrowser.tabs; const spec = (at) => tabs[at].linkedBrowser.currentURI.spec; return [spec(0) === spec(1), spec(2) === spec(3), spec(4) === spec(5)]; })()`);
    expect(JSON.stringify(copies) === "[true,true,true]", `the copies are not each right after their tab: ${JSON.stringify(copies)}`);
    await explain(poll_until("d to end the range with the first tab still the active one", async () => {
      const now = await strip();
      return now.active === 0 && now.selected.length === 1;
    }, { timeout_ms: 5000 }));
    await back_to(count);
    await fresh();
    await press_keys("v");
    await press_keys("j");
    await expect_selected([0, 1], "j to extend the range");
    await press_keys("x");
    await explain(poll_until("x to close the two tabs of the range", async () => (await strip()).count === count - 2, { timeout_ms: 5000 }));
  });

  // The harness keyboard has no auto-repeat, so these hold the key through a text input processor.
  await run_case("a held d copies a range once, and a held x closes the range and then no focused tab", async () => {
    await back_to(5);
    await fresh();
    await press_keys("v");
    await press_keys("j");
    await expect_selected([0, 1], "j to extend the range");
    await steps.hold_key("d");
    await count_stays(7, "a held d did not copy the two tabs once");
    await back_to(5);
    await fresh();
    await focus_moves(0);
    await press_keys("v");
    await press_keys("j");
    await expect_selected([1, 2], "j to extend the range");
    await steps.hold_key("x");
    await count_stays(3, "a held x did not close the two tabs alone");
    await back_to(5);
  });

  // The actions that run Firefox's own tab, bookmark and clipboard code, which the unit tests of tab.act fake. Each runs on a range of the second and third tab.
  await run_case("m, r, R, yy, ym, ba, bd, gA, gd, u and U act on the two tabs of a range and end it, K moves them and J moves the focused tab", async () => {
    // The blank tab goes, so the second and third tab are web pages and yy and b have two addresses to act on.
    // It opens from the browser, because a page opened by the harness waits for the focus, which the strip holds.
    await chrome(`(async () => { const w = ${W}; const web = w.gBrowser.tabs.map((tab) => tab.linkedBrowser.currentURI.spec).find((spec) => spec.startsWith("http")); w.gBrowser.addTab(web.replace(/id=[^&]*/, "id=p56r_w1"), { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() }); })()`);
    await poll_until("the web page to load", () => chrome(`(async () => ${W}.gBrowser.tabs.some((tab) => tab.linkedBrowser.currentURI.spec.endsWith("id=p56r_w1")))()`));
    await chrome(`(async () => { const w = ${W}; for (const tab of w.gBrowser.tabs.filter((each) => each.linkedBrowser.currentURI.spec === "about:blank")) w.gBrowser.removeTab(tab); })()`);
    on_teardown(() => chrome(`(async () => { const w = ${W}; for (const tab of w.gBrowser.tabs.filter((each) => /p56r_w1/.test(each.linkedBrowser.currentURI.spec))) w.gBrowser.removeTab(tab); })()`));
    const range_of_two = async () => {
      await fresh();
      await focus_moves(0);
      await press_keys("v");
      await explain(poll_until("v to make the focused tab the active one", async () => (await strip()).active === 1));
      await press_keys("j");
      await expect_selected([1, 2], "j to extend the range to the next tab");
    };
    const ended = () => explain(poll_until("the action to end the range", async () => (await strip()).selected.length === 1, { timeout_ms: 5000 }));
    const tab_urls = () => chrome(`(async () => ${W}.gBrowser.tabs.slice(1, 3).map((tab) => tab.linkedBrowser.currentURI.spec))()`);
    const windows = () => chrome(`(async () => ${W}.gBrowser.tabs.slice(1, 3).map((tab) => tab.linkedBrowser.browsingContext.currentWindowGlobal.innerWindowId))()`);

    await range_of_two();
    await press_keys("m");
    await explain(poll_until("m to mute both tabs", async () => (await chrome(`(async () => ${W}.gBrowser.tabs.slice(1, 3).every((tab) => tab.linkedBrowser.audioMuted))()`)) === true, { timeout_ms: 5000 }));
    await ended();
    await chrome(`(async () => { for (const tab of ${W}.gBrowser.tabs.slice(1, 3)) tab.toggleMuteAudio(); })()`);

    await range_of_two();
    const before = await windows();
    await press_keys("r");
    await explain(poll_until("r to reload both tabs", async () => (await windows()).every((id, at) => id !== before[at]), { timeout_ms: 8000 }));
    await ended();

    await range_of_two();
    await chrome(`(async () => { Cc["@mozilla.org/widget/clipboardhelper;1"].getService(Ci.nsIClipboardHelper).copyString("before"); })()`);
    await press_keys("y", "y");
    const urls = await tab_urls();
    expect(urls.length === 2 && urls.every((url) => url.startsWith("http")), `the range does not hold two web pages: ${JSON.stringify(urls)}`);
    await explain(poll_until("yy to copy both tabs as plain addresses", async () => JSON.stringify((await chrome(CLIPBOARD_TEXT)).trim().split("\n")) === JSON.stringify(urls), { timeout_ms: 5000 }));
    await ended();

    await range_of_two();
    await chrome(`(async () => { Cc["@mozilla.org/widget/clipboardhelper;1"].getService(Ci.nsIClipboardHelper).copyString("before"); })()`);
    await press_keys("y", "m");
    await explain(poll_until("ym to copy both tabs as Markdown", async () => {
      const text = await chrome(CLIPBOARD_TEXT);
      return text.split("\n").filter((line) => line.startsWith("- [")).length === 2 && urls.every((url) => text.includes(url));
    }, { timeout_ms: 5000 }));
    await ended();

    await range_of_two();
    const marked = await tab_urls();
    expect(marked.length === 2 && marked.every((url) => url.startsWith("http")), `the range does not hold two web pages: ${JSON.stringify(marked)}`);
    const bookmarked = (url) => chrome(`(async () => { const { PlacesUtils } = ChromeUtils.importESModule("resource://gre/modules/PlacesUtils.sys.mjs"); return (await PlacesUtils.bookmarks.fetch({ url: ${JSON.stringify(url)} })) !== null; })()`);
    on_teardown(() => chrome(`(async () => { const { PlacesUtils } = ChromeUtils.importESModule("resource://gre/modules/PlacesUtils.sys.mjs"); for (const url of ${JSON.stringify(marked)}) { const found = await PlacesUtils.bookmarks.fetch({ url }); if (found) await PlacesUtils.bookmarks.remove(found); } })()`));
    await press_keys("b", "a");
    await explain(poll_until("ba to bookmark both tabs", async () => (await Promise.all(marked.map(bookmarked))).every(Boolean), { timeout_ms: 5000 }));
    await ended();

    await range_of_two();
    await press_keys("b", "d");
    await explain(poll_until("bd to remove both bookmarks", async () => (await Promise.all(marked.map(bookmarked))).every((found) => !found), { timeout_ms: 5000 }));
    await ended();

    await range_of_two();
    await press_keys("g", "A");
    await explain(poll_until("gA to put both tabs in one new group", async () => (await chrome(`(async () => { const [first, second] = ${W}.gBrowser.tabs.slice(1, 3); return first.group !== null && first.group === second.group; })()`)) === true, { timeout_ms: 5000 }));
    await ended();
    await chrome(`(async () => { const w = ${W}; for (const tab of w.gBrowser.tabs.slice(1, 3)) w.gBrowser.ungroupTab(tab); })()`);

    // The last two tabs in a group, and the range that G, v and k make from the last row: gd takes both out.
    const last_two_grouped = () => chrome(`(async () => { const [first, second] = ${W}.gBrowser.tabs.slice(-2); return first.group !== null && first.group === second.group; })()`);
    await chrome(`(async () => { const w = ${W}; w.gBrowser.addTabGroup(w.gBrowser.tabs.slice(-2)); })()`);
    await explain(poll_until("the last two tabs to join a group", async () => (await last_two_grouped()) === true, { timeout_ms: 5000 }));
    await fresh();
    await press_keys("G");
    await explain(poll_until("G to move the strip's focus to the last tab", async () => (await strip()).focused === (await strip()).count - 1));
    await press_keys("v");
    await press_keys("k");
    await explain(poll_until("the range to hold the two grouped tabs", async () => JSON.stringify((await strip()).selected) === JSON.stringify([(await strip()).count - 2, (await strip()).count - 1])));
    await press_keys("g", "d");
    const last_two_loose = () => chrome(`(async () => ${W}.gBrowser.tabs.slice(-2).every((tab) => tab.group === null))()`);
    await explain(poll_until("gd to take both tabs out of the group", async () => (await last_two_loose()) === true, { timeout_ms: 5000 }));
    await ended();

    const pending = () => chrome(`(async () => ${W}.gBrowser.tabs.slice(1, 3).map((tab) => tab.hasAttribute("pending")))()`);
    // Held: once the range is over, a repeat of u must not reopen a closed tab. The earlier cases closed some.
    await range_of_two();
    const before_u = (await strip()).count;
    await steps.hold_key("u");
    await explain(poll_until("u to unload both tabs, the active one after the focus left it", async () => (await pending()).every(Boolean), { timeout_ms: 8000 }));
    await ended();
    await count_stays(before_u, "a held u reopened a closed tab after the range ended");
    // Space marks the two unloaded tabs beside the loaded first one, which stays the active tab: v would make an unloaded tab the active one and load it.
    await fresh();
    await focus_moves(0);
    await press_keys("-k", "space");
    await press_keys("j");
    await press_keys("-k", "space");
    await expect_selected([0, 1, 2], "Space to mark the two unloaded tabs");
    await press_keys("U");
    await explain(poll_until("U to load both unloaded tabs", async () => (await pending()).every((one) => !one), { timeout_ms: 8000 }));
    await explain(poll_until("U to end the marks", async () => (await strip()).selected.length === 1, { timeout_ms: 5000 }));

    await range_of_two();
    const before_hard = await windows();
    await press_keys("R");
    await explain(poll_until("R to reload both tabs", async () => (await windows()).every((id, at) => id !== before_hard[at]), { timeout_ms: 8000 }));
    await ended();

    // K and J move the range's tabs as a block and keep the range, so j still extends it. With no range J moves the focused tab alone.
    const urls_at = (from, to) => chrome(`(async () => ${W}.gBrowser.tabs.slice(${from}, ${to}).map((tab) => tab.linkedBrowser.currentURI.spec))()`);
    await range_of_two();
    const order_before = await tab_urls();
    await press_keys("K");
    await explain(poll_until("K to move both tabs one place up", async () => JSON.stringify(await urls_at(0, 2)) === JSON.stringify(order_before), { timeout_ms: 5000 }));
    await expect_selected([0, 1], "K to keep the range on the two moved tabs");
    await press_keys("J");
    await explain(poll_until("J to move both tabs back down", async () => JSON.stringify(await urls_at(1, 3)) === JSON.stringify(order_before), { timeout_ms: 5000 }));
    await expect_selected([1, 2], "J to keep the range on the two moved tabs");
    await press_keys("j");
    await expect_selected([1, 2, 3], "j after K and J to extend the range");
    await press_keys("-k", "Escape");
    await fresh();
    // Earlier cases leave copies with the same address, so the tab carries a mark of its own.
    await chrome(`(async () => { const w = ${W}; for (const tab of w.gBrowser.tabs) delete tab.p56r_first; w.gBrowser.tabs[0].p56r_first = true; })()`);
    await press_keys("J");
    await explain(poll_until("J to move the focused tab one place down", () => chrome(`(async () => ${W}.gBrowser.tabs[1].p56r_first === true)()`), { timeout_ms: 5000 }));
  });

  await run_case("x refuses a range of more than 10 tabs and closes none, and X closes them", async () => {
    await back_to(12);
    await fresh();
    await focus_moves(0);
    await press_keys("v");
    await press_keys("G");
    await expect_selected([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], "G to extend the range to the last tab");
    await press_keys("x");
    await count_stays(12, "x closed tabs of a range of 11");
    await expect_selected([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], "the refused x to keep the range");
    await press_keys("X");
    await explain(poll_until("X to close the 11 tabs", async () => (await strip()).count === 1, { timeout_ms: 8000 }));
    await back_to(5);
  });
}
