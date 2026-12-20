// The tab range in the vertical tab strip, with real keys, for what Firefox's own code does: the actions of a range on real tabs (m, r, R, yy, ym, ba, bd, gA, gd, u, U, K and J), ga joining real tab groups, and WD and Wa moving real tabs between windows, with a group and a split view.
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
  // A window that is still opening has no gBrowser yet and can be the newest, so the helpers take the newest one that has it.
  const w = ${W}?.gBrowser ? ${W} : [...Services.wm.getEnumerator("navigator:browser")].find((each) => each.gBrowser && !each.closed);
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

  let web_url;
  await setup("turn the module on, open five pages and turn the strip vertical", async () => {
    // The mark tells the strip's window from the ones WD opens. It comes first: close_other_windows runs even when this setup fails, and a window without the mark is one it closes, which here is the only window and ends Firefox.
    await chrome(`(async () => { ${W}.p56r_main = true; })()`);
    await steps.turn_on_module();
    expect((await module_status()).features.includes("desertfox-sidebar.js"), `the sidebar feature is not loaded: ${JSON.stringify(await module_status())}`);
    await open_page("page", "p56r_a", { new_tab: false });
    web_url = await chrome(`(async () => ${W}.gBrowser.tabs[0].linkedBrowser.currentURI.spec)()`);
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

    // A repeat of u reopens the tab closed last, so a tab is closed first.
    await chrome(`(async () => { const w = ${W}; w.gBrowser.addTab(${JSON.stringify(web_url)}.replace(/id=[^&]*/, "id=p56r_closed"), { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() }); })()`);
    await poll_until("the spare tab to load", () => chrome(`(async () => { const tab = ${W}.gBrowser.tabs.find((each) => each.linkedBrowser.currentURI.spec.endsWith("id=p56r_closed")); return !!tab && !tab.hasAttribute("busy"); })()`), { timeout_ms: 8000 });
    await chrome(`(async () => { const w = ${W}; w.gBrowser.removeTab(w.gBrowser.tabs.find((each) => each.linkedBrowser.currentURI.spec.endsWith("id=p56r_closed"))); })()`);
    await explain(poll_until("Firefox to list the closed tab", () => chrome(`(async () => ${W}.SessionStore.getClosedTabCountForWindow(${W}) > 0)()`), { timeout_ms: 5000 }));
    const pending = () => chrome(`(async () => ${W}.gBrowser.tabs.slice(1, 3).map((tab) => tab.hasAttribute("pending")))()`);
    // Held: once the range is over, a repeat of u must not reopen a closed tab.
    await range_of_two();
    const before_u = (await strip()).count;
    await steps.hold_key("u");
    await explain(poll_until("u to unload both tabs, the active one after the focus left it", async () => (await pending()).every(Boolean), { timeout_ms: 8000 }));
    await ended();
    await count_stays(before_u, "a held u reopened a closed tab after the range ended");
    // Space selects the two unloaded tabs beside the loaded first one, which stays the active tab: v would make an unloaded tab the active one and load it.
    await fresh();
    await focus_moves(0);
    await press_keys("-k", "space");
    await press_keys("j");
    await press_keys("-k", "space");
    await expect_selected([0, 1, 2], "Space to select the two unloaded tabs");
    await press_keys("U");
    await explain(poll_until("U to load both unloaded tabs", async () => (await pending()).every((one) => !one), { timeout_ms: 8000 }));
    await explain(poll_until("U to end the selection", async () => (await strip()).selected.length === 1, { timeout_ms: 5000 }));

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

  // Five fresh web pages in place of the strip's tabs, loaded and known to the module, the first one active, none pinned or grouped. A load under way can take a key from the strip. The pages open from the browser, because a page opened by the harness waits for the focus, which the strip holds.
  async function web_strip(prefix) {
    await chrome(`(async () => {
      const w = ${W};
      const system = Services.scriptSecurityManager.getSystemPrincipal();
      const old = [...w.gBrowser.tabs];
      for (const at of [0, 1, 2, 3, 4]) w.gBrowser.addTab(${JSON.stringify(web_url)}.replace(/id=[^&]*/, "id=${prefix}" + at), { triggeringPrincipal: system });
      w.gBrowser.selectedTab = w.gBrowser.tabs[old.length];
      for (const tab of old) { if (tab.pinned) w.gBrowser.unpinTab(tab); w.gBrowser.removeTab(tab); }
    })()`);
    await explain(poll_until("five web pages", () => chrome(`(async () => { const tabs = ${W}.gBrowser.tabs; return tabs.length === 5 && tabs.every((tab) => tab.linkedBrowser.currentURI.spec.includes("id=${prefix}") && !tab.hasAttribute("busy")); })()`), { timeout_ms: 8000 }));
    // The module takes a key in the strip only for a tab its state knows.
    await explain(poll_until("the module state to know the five tabs", async () => {
      const ids = await background(`(async () => (await browser.tabs.query({ currentWindow: true })).map((tab) => String(tab.id)))()`);
      const known = (await session_value(STATE_KEY))?.tabs ?? {};
      return ids.length === 5 && ids.every((id) => Object.hasOwn(known, id));
    }, { timeout_ms: 8000 }));
  }
  // The page ids of the window's tabs in strip order, `-` for a page of none.
  const ids_in = (window_code) => chrome(`(async () => (${window_code}).gBrowser.tabs.map((tab) => /id=([^&]*)/.exec(tab.linkedBrowser.currentURI.spec)?.[1] ?? "-"))()`);
  const panel_rows = () => panel.in_panel(`(win) => [...win.document.querySelectorAll(".desertfox-cmdline-item")].map((item) => item.textContent)`);
  const range_of = async (keys, wanted) => {
    await fresh();
    await press_keys("v");
    if (keys) await press_keys(keys);
    await expect_selected(wanted, `${keys || "v"} to make the range`);
  };
  // The window that is not the strip's, which WD opens.
  const OTHER = `[...Services.wm.getEnumerator("navigator:browser")].find((each) => !each.p56r_main && !each.closed && each.gBrowser)`;
  // Closing a window of several tabs can ask first, so its tabs close one by one and the last one takes the window.
  const close_other_windows = async () => {
    // A window still opening has no gBrowser, so each round closes the tabs of the windows that have one and waits for the rest.
    await poll_until("one window again", () => chrome(`(async () => { for (const w of [...Services.wm.getEnumerator("navigator:browser")]) if (!w.p56r_main && !w.closed && w.gBrowser) for (const tab of [...w.gBrowser.tabs].reverse()) w.gBrowser.removeTab(tab); return [...Services.wm.getEnumerator("navigator:browser")].filter((w) => !w.closed).length === 1; })()`), { timeout_ms: 8000 });
  };
  on_teardown(close_other_windows);

  const group_of = (at) => chrome(`(async () => ${W}.gBrowser.tabs[${at}].group?.label ?? null)()`);

  await run_case("ga lists the groups here, joins a collapsed one by its name or starts one of a new name with a space, and the range ends with the line, its tabs still selected", async () => {
    await web_strip("p56ga");
    await chrome(`(async () => { const w = ${W}; const group = w.gBrowser.addTabGroup([w.gBrowser.tabs[4]], { label: "p56join" }); group.collapsed = true; })()`);
    await range_of("j", [0, 1]);
    await press_keys("ga");
    await panel.wait_open("ga in the range");
    expect((await panel.line_text()) === 'tab.act --group --group="', `the line holds ${await panel.line_text()}`);
    await expect_selected([0, 1], "the tabs to stay selected under the line");
    await explain(poll_until("the line to list the group of this window", async () => (await panel_rows())?.some((row) => row.includes("p56join")), { timeout_ms: 5000 }));
    await panel.type_in_line("p56join");
    await panel.line_holds('tab.act --group --group="p56join');
    await press_keys("-k", "Return");
    await explain(poll_until("ga to put both tabs in the collapsed group", async () => (await chrome(`(async () => ${W}.gBrowser.tabs.filter((tab) => tab.group?.label === "p56join").length)()`)) === 3, { timeout_ms: 5000 }));
    await explain(poll_until("the strip to keep its focus once the line closes", async () => (await panel.state()).state !== "open" && /^tab/.test((await strip()).window ?? "")));
    await web_strip("p56gb");
    await range_of("j", [0, 1]);
    await press_keys("ga");
    await panel.wait_open("ga for a new group");
    await panel.type_in_line("Read later");
    await panel.line_holds('tab.act --group --group="Read later');
    await press_keys("-k", "Return");
    await explain(poll_until("ga to start a group of the typed name with both tabs", async () => JSON.stringify([await group_of(0), await group_of(1), await group_of(2)]) === JSON.stringify(["Read later", "Read later", null]), { timeout_ms: 5000 }));
  });

  // No pause between the keys: the panel takes tens of milliseconds to open, and a slower pace passes even when the keys typed meanwhile are lost.
  await run_case("ga and the letters a to z typed at once put every letter in the line, in order, on a range and on tabs selected with Space, and none runs in the strip", async () => {
    const letters = "abcdefghijklmnopqrstuvwxyz";
    const select = {
      "a range": () => range_of("j", [0, 1]),
      "a selection": async () => {
        await fresh();
        await focus_moves(0);
        await press_keys("-k", "space");
        await expect_selected([0, 1], "Space to select the second tab beside the active one");
      },
    };
    await web_strip("p56gk");
    const order = JSON.stringify(await ids_in(W));
    for (const [what, select_tabs] of Object.entries(select)) {
      await select_tabs();
      await press_keys(`ga${letters}`);
      await explain(poll_until(`ga on ${what} to open the line`, async () => (await panel.in_panel(`(win) => win.document.title === "1"`)) === true, { timeout_ms: 8000 }));
      await panel.line_holds(`tab.act --group --group="${letters}`);
      await expect_selected([0, 1], `${what} to stay selected under the line`);
      expect(JSON.stringify(await ids_in(W)) === order, `a letter moved or closed a tab of ${what}: ${JSON.stringify(await ids_in(W))}`);
      await press_keys("-k", "Escape");
      await explain(poll_until("the line to close", async () => (await panel.state()).state !== "open"));
    }
  });

  await run_case("WD of two tabs of a group takes them out of it and the rest stays grouped, and WD and Wa of one tab of a split view move the pair whole", async () => {
    await close_other_windows();
    const shape = (code) => chrome(`(async () => (${code}).gBrowser.tabs.map((tab) => [/id=([^&]*)/.exec(tab.linkedBrowser.currentURI.spec)?.[1] ?? "-", tab.group?.label ?? "", tab.splitview ? "split" : ""].filter(Boolean).join(" ")))()`);
    const main = `[...Services.wm.getEnumerator("navigator:browser")].find((w) => w.p56r_main)`;
    // Plain j also stops on a group's label, which is no tab, so it goes on until the tab has the focus.
    const focus_on = async (id) => {
      const at = (await ids_in(W)).indexOf(id);
      await fresh();
      await explain(poll_until(`j to move the strip's focus to ${id}`, async () => {
        if ((await strip()).focused === at) return true;
        await press_keys("j");
        await new Promise((resolve) => setTimeout(resolve, 150));
        return (await strip()).focused === at;
      }, { timeout_ms: 8000 }));
    };
    await web_strip("p56pa");
    await chrome(`(async () => { const w = ${W}; w.gBrowser.addTabGroup(w.gBrowser.tabs.slice(1, 4), { label: "p56part" }); })()`);
    await focus_on("p56pa1");
    await press_keys("v");
    await press_keys("j");
    await press_keys("WD");
    await explain(poll_until("WD to move the two grouped tabs", async () => (await chrome(`(async () => ${OTHER}?.gBrowser.tabs.length ?? 0)()`)) === 2, { timeout_ms: 8000 }));
    const [left, moved] = [await shape(main), await shape(OTHER)];
    expect(JSON.stringify(moved) === JSON.stringify(["p56pa1", "p56pa2"]) && left.includes("p56pa3 p56part"), `the group did not split as Firefox splits it: ${JSON.stringify({ left, moved })}`);
    await close_other_windows();

    // Firefox puts a new split view after the other tabs.
    await web_strip("p56pb");
    await chrome(`(async () => { const w = ${W}; w.gBrowser.addTabSplitView([w.gBrowser.tabs[1], w.gBrowser.tabs[2]]); })()`);
    await explain(poll_until("the split view", async () => (await shape(W)).filter((tab) => tab.endsWith("split")).length === 2));
    await focus_on("p56pb1");
    await press_keys("v");
    await expect_selected([(await ids_in(W)).indexOf("p56pb1")], "a range of one tab of the split view");
    await press_keys("WD");
    await poll_until("WD to move both tabs of the split view, still split", async () => JSON.stringify(await shape(OTHER).catch(() => null)) === JSON.stringify(["p56pb1 split", "p56pb2 split"]), { timeout_ms: 8000 }).catch(async (error) => {
      throw new Error(`${error.message}: ${JSON.stringify({ main: await shape(main), other: await shape(OTHER).catch(() => null) })}`);
    });
    await explain(poll_until("the new window to be the one used last", () => chrome(`(async () => ${W} === ${OTHER})()`), { timeout_ms: 8000 }));
    // A third tab keeps the window open after the pair leaves.
    await chrome(`(async () => { const w = ${W}; w.gBrowser.addTab("about:blank", { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() }); })()`);
    await range_of("", [0]);
    await press_keys("Wa");
    await panel.wait_open("Wa on one tab of a split view");
    await press_keys("-k", "Return");
    await explain(poll_until("Wa to move both tabs of the split view back, still split", async () => JSON.stringify((await shape(main)).slice(-2)) === JSON.stringify(["p56pb1 split", "p56pb2 split"]), { timeout_ms: 8000 }));
    await close_other_windows();
  });

  // Blank tabs never reach Firefox's closed-tab list, so every tab is a web page.
  await run_case("x closes a range of twelve tabs, and one u reopens all twelve", async () => {
    await close_other_windows();
    await chrome(`(async () => {
      const w = ${W};
      const system = Services.scriptSecurityManager.getSystemPrincipal();
      const old = [...w.gBrowser.tabs];
      for (let at = 0; at < 14; at++) w.gBrowser.addTab(${JSON.stringify(web_url)}.replace(/id=[^&]*/, "id=p56x" + at), { triggeringPrincipal: system });
      w.gBrowser.selectedTab = w.gBrowser.tabs[old.length];
      for (const tab of old) { if (tab.pinned) w.gBrowser.unpinTab(tab); w.gBrowser.removeTab(tab); }
    })()`);
    await explain(poll_until("fourteen web pages", () => chrome(`(async () => { const tabs = ${W}.gBrowser.tabs; return tabs.length === 14 && tabs.every((tab) => tab.linkedBrowser.currentURI.spec.includes("id=p56x") && !tab.hasAttribute("busy")); })()`), { timeout_ms: 10000 }));
    await explain(poll_until("the module state to know the fourteen tabs", async () => {
      const ids = await background(`(async () => (await browser.tabs.query({ currentWindow: true })).map((tab) => String(tab.id)))()`);
      const known = (await session_value(STATE_KEY))?.tabs ?? {};
      return ids.length === 14 && ids.every((id) => Object.hasOwn(known, id));
    }, { timeout_ms: 8000 }));
    const before = await ids_in(W);
    const first = (count) => Array.from({ length: count }, (_, at) => at);
    await range_of("", first(1));
    await press_keys("G");
    await expect_selected(first(14), "G to extend the range over every tab");
    await press_keys("k");
    await expect_selected(first(13), "k to take the last tab out");
    await press_keys("k");
    await expect_selected(first(12), "k to leave the first twelve tabs");
    await press_keys("x");
    await explain(poll_until("x to close the twelve tabs", async () => (await strip()).count === 2, { timeout_ms: 8000 }));
    expect(JSON.stringify(await ids_in(W)) === JSON.stringify(before.slice(12)), `x left other tabs: ${JSON.stringify(await ids_in(W))}`);
    await press_keys("u");
    await explain(poll_until("one u to reopen all twelve tabs", async () => (await strip()).count === 14, { timeout_ms: 10000 }));
    const after = await ids_in(W);
    expect(JSON.stringify([...after].sort()) === JSON.stringify([...before].sort()), `u reopened other tabs: ${JSON.stringify({ before, after })}`);
    await count_stays(14, "u reopened more than the batch");
  });

  await run_case("WD moves eleven tabs to a new window in order, pinned first, and refuses a range of every tab, which stays, and Wa there lists the strip's window and moves three back in order", async () => {
    await close_other_windows();
    await web_strip("p56wd");
    await back_to(12);
    await fresh();
    await press_keys("v");
    await press_keys("G");
    await expect_selected([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], "G to extend the range over every tab");
    await press_keys("WD");
    await count_stays(12, "WD moved a range of every tab");
    await expect_selected([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], "the refused WD to keep the range");
    await press_keys("-k", "Escape");
    await fresh();
    await chrome(`(async () => { const w = ${W}; w.gBrowser.pinTab(w.gBrowser.tabs[0]); })()`);
    const before = await ids_in(W);
    await press_keys("v");
    await press_keys("G");
    await press_keys("k");
    await expect_selected([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10], "G and k to make a range of the first eleven tabs");
    await press_keys("WD");
    await explain(poll_until("WD to move the eleven tabs to a new window", async () => (await chrome(`(async () => ${OTHER}?.gBrowser.tabs.length ?? 0)()`)) === 11, { timeout_ms: 8000 }));
    const moved = await ids_in(OTHER);
    expect(JSON.stringify(moved) === JSON.stringify(before.slice(0, 11)), `the new window does not hold the tabs in order: ${JSON.stringify({ before, moved })}`);
    expect((await chrome(`(async () => ${OTHER}.gBrowser.tabs[0].pinned)()`)) === true, "the pinned tab is not pinned first in the new window");
    // The new window has the focus, so the strip there takes the keys and W reads it.
    await explain(poll_until("the new window to be the one used last", () => chrome(`(async () => ${W} === ${OTHER})()`), { timeout_ms: 8000 }));
    await range_of("jj", [0, 1, 2]);
    await press_keys("Wa");
    await panel.wait_open("Wa in the range");
    expect((await panel.line_text()) === 'tab.act --attach --window="', `the line holds ${await panel.line_text()}`);
    await explain(poll_until("the line to list the strip's window alone", async () => (await panel_rows())?.length === 1, { timeout_ms: 5000 }));
    await press_keys("-k", "Tab");
    await explain(poll_until("Tab to take the window row quoted", async () => /^tab\.act --attach --window="\d+ [^"]*" ?$/.test((await panel.line_text()) ?? "")));
    await press_keys("-k", "Return");
    const main = `[...Services.wm.getEnumerator("navigator:browser")].find((w) => w.p56r_main)`;
    await explain(poll_until("Wa to move the three tabs back to the strip's window in order", async () => JSON.stringify(await ids_in(main)) === JSON.stringify([before[11], ...before.slice(0, 3)]), { timeout_ms: 8000 }));
    await close_other_windows();
    // The cleanup of the piece keeps only the first tab, and it looks for a test page there.
    await back_to(5);
    await fresh();
    await turn_vertical_tabs_off();
    await open_page("page", "p56r_end", { new_tab: false });
  });
}
