// Hints over Firefox's own UI (browser_module/desertfox-chrome-hints.js, src/background/chrome_hints.ts): ;C labels the toolbar buttons, the tabs, the bookmarks toolbar and the menu bar, a label picks, vertical tabs and tab groups get labels, and an open app menu gets labels inside it.
// Also the cost of the layer: labels sit on their targets at twice the pixel density, and one typed key goes from the keydown in chrome to the narrowed labels in time.
import { module_steps } from "./browser_module_steps.mjs";

export const areas = ["hints", "toolbar", "module"];

const W = `Services.wm.getMostRecentWindow("navigator:browser")`;
const SESSION_KEY = "desertfox_chrome_hints";

// Chrome code: every label of every layer in the window, with the element its top left corner sits on.
const LABELS = `(async () => {
  const w = ${W};
  const doc = w.document;
  const candidates = [...doc.querySelectorAll("toolbarbutton, tab.tabbrowser-tab, menubar > menu, richlistitem, button, moz-button, .tab-group-label")];
  for (const host of doc.querySelectorAll("sidebar-main")) if (host.shadowRoot) candidates.push(...host.shadowRoot.querySelectorAll("moz-button, button"));
  const describe = (el) => el.id || (el.classList.contains("tab-group-label") ? "group-label" : "") || (el.localName === "tab" ? "tab:" + [...w.gBrowser.tabs].indexOf(el) : el.localName + ":" + (el.getAttribute("label") ?? el.textContent.trim().slice(0, 20)));
  const out = [];
  for (const host of doc.querySelectorAll(".desertfox-chrome-hints")) {
    const root = host.openOrClosedShadowRoot;
    for (const node of root.querySelectorAll(".desertfox-hint")) {
      const box = node.getBoundingClientRect();
      let best, best_distance = Infinity;
      for (const el of candidates) {
        const r = el.getBoundingClientRect();
        if (r.width === 0) continue;
        const distance = Math.abs(r.left - box.left) + Math.abs(r.top - box.top);
        if (distance < best_distance) [best, best_distance] = [el, distance];
      }
      // Text mode's active label swaps its colors, so its background leaves its border's color.
      const style = w.getComputedStyle(node);
      out.push({ text: node.textContent, typed: node.querySelector("b")?.textContent ?? "", left: box.left, top: box.top, target: best ? describe(best) : "", off: best_distance, panel: !!host.closest("panel"), styled: style.borderRadius === "3px", active: style.backgroundColor !== style.borderTopColor });
    }
  }
  return out;
})()`;
const LAYER_COUNT = `(async () => ${W}.document.querySelectorAll(".desertfox-chrome-hints").length)()`;

export async function run_cases(context) {
  const { run_case, setup, expect, poll_until, press_keys, sleep, on_teardown, take_shot, spawn_client } = context;
  const steps = module_steps(context);
  const { chrome, turn_vertical_tabs_off, session_value, focus_page, home } = steps;
  const labels_now = () => chrome(LABELS);
  const layers = () => chrome(LAYER_COUNT);
  // The page's blocked pop-up count goes to Firefox's own handler as the content process would send it, so Firefox builds the popup-blocked bar and its Options menu itself. A real window.open from the test page is not blocked here: the debugger's script counts as allowed.
  const in_selected_page_open_popups = () =>
    chrome(`(async () => {
      const w = ${W};
      const browser = w.gBrowser.selectedBrowser;
      const blocker = browser.popupAndRedirectBlocker;
      blocker.getBlockedPopupCount = () => 2;
      blocker.isRedirectBlocked = () => false;
      // Firefox reads both before it awaits anything, and a later navigation of this browser must not bring the bar back.
      try {
        browser.dispatchEvent(new w.CustomEvent("DOMUpdateBlockedPopups", { bubbles: true }));
      } finally {
        delete blocker.getBlockedPopupCount;
        delete blocker.isRedirectBlocked;
      }
    })()`);
  // A grant surface counts a typed key only once its labels have shown a while, as a user's first key comes after reading them.
  const labels_seen = () => sleep(450);
  const label_of = (labels, target) => labels.find((label) => label.target === target)?.text;

  // A group around the last tab, which a test folds through its label. Any earlier group is dissolved first, and the teardown dissolves this one.
  async function make_group() {
    const ungroup_all = () => chrome(`(async () => { for (const group of [...${W}.gBrowser.tabGroups]) group.ungroupTabs(); })()`);
    on_teardown(ungroup_all);
    await ungroup_all();
    await chrome(`(async () => { const w = ${W}; w.gBrowser.addTabGroup([w.gBrowser.tabs.at(-1)], { label: "desertfox group" }); })()`);
    await poll_until("the group label to show", () => chrome(`(async () => [...${W}.document.querySelectorAll(".tab-group-label")].some((e) => e.checkVisibility()))()`), { timeout_ms: 5000 });
  }
  const group_collapsed = () => chrome(`(async () => ${W}.gBrowser.tabGroups[0]?.collapsed === true)()`);

  async function start_hints(what) {
    // A case that fails with labels up would leave the keys with the session.
    on_teardown(async () => {
      if ((await layers()) > 0) await press_keys("-k", "Escape");
    });
    // A loading page shows the stop button in place of reload.
    await steps.wait_loaded();
    await focus_page();
    await press_keys(";", "C");
    await poll_until(`${what}: the labels to show`, async () => (await labels_now()).length > 0, { timeout_ms: 4000 });
    await labels_seen();
    return labels_now();
  }
  async function expect_no_layer(what) {
    await poll_until(`${what}: the layer to go`, async () => (await layers()) === 0, { timeout_ms: 3000 });
    await poll_until(`${what}: the extension to drop its session`, async () => (await session_value(SESSION_KEY)) === null, { timeout_ms: 3000 });
  }
  // A key the session no longer holds reaches the page again: j scrolls the test page.
  async function keys_reach_page(what) {
    const before = await steps.page_scroll();
    await press_keys("j");
    await poll_until(`${what}: j to scroll the page`, async () => (await steps.page_scroll()) > before, { timeout_ms: 3000 });
  }

  // ---- Resizes of a toolbox docked in another tab.

  // A tab that is not selected reports the resize of its docked toolbox late (1 to 3 s after a change of the window), so a case sends the events itself: `resize` to every document window of each toolbox in a tab that is not selected, every 5 ms while the case runs.
  const DT = `const { require } = ChromeUtils.importESModule("resource://devtools/shared/loader/Loader.sys.mjs"); const { gDevTools } = require("devtools/client/framework/devtools");`;
  const FIRE_FROM_OTHER_TOOLBOXES = `const fire = () => {
    const w = ${W};
    let sent = 0;
    const walk = (doc) => {
      doc.defaultView.dispatchEvent(new doc.defaultView.Event("resize"));
      sent++;
      for (const frame of doc.querySelectorAll("iframe")) if (frame.contentDocument) walk(frame.contentDocument);
    };
    for (const tab of w.gBrowser.tabs) {
      const other = tab !== w.gBrowser.selectedTab && gDevTools.getToolboxForTab(tab);
      if (other) walk(other.doc);
    }
    return sent;
  };`;
  const stop_firing = () => chrome(`(async () => { ${W}.clearInterval(Services.desertfox_key_test_ticker); delete Services.desertfox_key_test_ticker; })()`);
  // Opens a toolbox docked in a tab of its own and selects the tab that was selected before, so the toolbox is hidden.
  async function hide_a_toolbox() {
    on_teardown(() => chrome(`(async () => { ${DT} const w = ${W}; for (const tab of w.gBrowser.tabs) await gDevTools.closeToolboxForTab(tab); delete Services.desertfox_key_test_toolbox; })()`));
    await chrome(`(async () => { ${DT} const w = ${W}; const home = w.gBrowser.selectedTab; w.gBrowser.selectedTab = w.gBrowser.addTrustedTab("about:blank"); Services.desertfox_key_test_toolbox = gDevTools.showToolboxForTab(w.gBrowser.selectedTab, { toolId: "inspector" }).then(() => "open", (error) => String(error)); Services.desertfox_key_test_home_tab = home; })()`);
    await poll_until("the toolbox in the other tab to open", () => chrome(`(async () => { ${DT} const tb = gDevTools.getToolboxForTab(${W}.gBrowser.selectedTab); return tb?.currentToolId === "inspector" && !!tb.getPanel("inspector"); })()`), { timeout_ms: 15000 });
    await chrome(`(async () => { const w = ${W}; w.gBrowser.selectedTab = Services.desertfox_key_test_home_tab; delete Services.desertfox_key_test_home_tab; })()`);
  }
  async function keep_firing() {
    await chrome(`(async () => { ${DT} ${FIRE_FROM_OTHER_TOOLBOXES} if (fire() === 0) throw new Error("no toolbox in another tab"); Services.desertfox_key_test_ticker = ${W}.setInterval(fire, 5); })()`);
    on_teardown(() => stop_firing());
  }

  await setup("turn the module on and show the bookmarks toolbar and the menu bar", async () => {
    await steps.turn_on_module();
    on_teardown(() =>
      chrome(`(async () => {
        const { PlacesUtils } = ChromeUtils.importESModule("resource://gre/modules/PlacesUtils.sys.mjs");
        for (const guid of Services.desertfox_key_test_bookmarks ?? []) await PlacesUtils.bookmarks.remove(guid).catch(() => {});
        delete Services.desertfox_key_test_bookmarks;
        Services.prefs.clearUserPref("browser.toolbars.bookmarks.visibility");
        const w = ${W};
        w.setToolbarVisibility(w.document.getElementById("toolbar-menubar"), false);
        w.setToolbarVisibility(w.document.getElementById("PersonalToolbar"), false);
      })()`),
    );
    await chrome(`(async () => {
      const { PlacesUtils } = ChromeUtils.importESModule("resource://gre/modules/PlacesUtils.sys.mjs");
      const mark = await PlacesUtils.bookmarks.insert({ parentGuid: PlacesUtils.bookmarks.toolbarGuid, url: "about:robots", title: "robots mark" });
      const folder = await PlacesUtils.bookmarks.insert({ parentGuid: PlacesUtils.bookmarks.toolbarGuid, type: PlacesUtils.bookmarks.TYPE_FOLDER, title: "folder mark" });
      await PlacesUtils.bookmarks.insert({ parentGuid: folder.guid, url: "about:mozilla", title: "inner mark" });
      Services.desertfox_key_test_bookmarks = [mark.guid, folder.guid];
      Services.prefs.setStringPref("browser.toolbars.bookmarks.visibility", "always");
      const w = ${W};
      w.setToolbarVisibility(w.document.getElementById("toolbar-menubar"), true);
      w.setToolbarVisibility(w.document.getElementById("PersonalToolbar"), true);
    })()`);
    await poll_until("the bookmarks toolbar and the menu bar to show", () =>
      chrome(`(async () => { const d = ${W}.document; return [...d.querySelectorAll("#PersonalToolbar toolbarbutton.bookmark-item")].some((e) => e.checkVisibility() && e.label === "folder mark") && d.querySelector("#main-menubar > menu").checkVisibility(); })()`),
      { timeout_ms: 10000 },
    );
  });

  await run_case(";C labels the nav bar, the tabs, the bookmarks toolbar and the menu bar with the hint style, and Escape takes the layer away", async () => {
    await home("ch_labels");
    const labels = await start_hints(";C");
    const targets = labels.map((label) => label.target);
    for (const id of ["back-button", "reload-button", "unified-extensions-button", "PanelUI-menu-button", "tab:0"]) expect(targets.includes(id), `no label on ${id}: ${targets.join(", ")}`);
    expect(targets.some((target) => target.endsWith(":folder mark")) && targets.some((target) => target.endsWith(":robots mark")), `no label on the bookmarks: ${targets.join(", ")}`);
    expect(targets.includes("file-menu"), `no label on the File menu: ${targets.join(", ")}`);
    expect(labels.every((label) => label.off <= 2), `a label sits away from its target: ${JSON.stringify(labels.filter((label) => label.off > 2))}`);
    expect(labels.every((label) => label.styled), "a label lacks the hint sheet's style");
    expect(new Set(labels.map((label) => label.text)).size === labels.length, "two labels share a text");
    await take_shot("/tmp/desertfox-chrome-hints-toolbar.png");
    await press_keys("-k", "Escape");
    await expect_no_layer("Escape");
    await keys_reach_page("after Escape");
  });

  await run_case(";C hints stay up while a toolbox docked in another tab reports a resize, from before the first draw on, and a real resize of the window still ends them", async () => {
    await home("ch_other_toolbox");
    await hide_a_toolbox();
    await keep_firing();
    const labels = await start_hints(";C with resizes from another tab's toolbox");
    expect(labels.length > 0, "no labels");
    await sleep(700);
    expect((await layers()) > 0 && (await session_value(SESSION_KEY)) !== null, "the resize of another tab's toolbox ended the hints");
    await stop_firing();
    // A real resize: the window floats and shrinks by 100 px, then goes back.
    const window_size = () => chrome(`(async () => ${W}.innerWidth + "x" + ${W}.innerHeight)()`);
    const hyprctl = (script) => new Promise((resolve, reject) => spawn_client(["sh", "-c", `out=$(${script}); echo "$out"; case "$out" in *ok*) exit 0 ;; *) exit 1 ;; esac`], "hyprctl.log").once("exit", (code) => (code === 0 ? resolve() : reject(new Error("hyprctl failed")))));
    const [width, height] = await chrome(`(async () => [${W}.outerWidth, ${W}.outerHeight])()`);
    const size_before = await window_size();
    await hyprctl(`hyprctl dispatch 'hl.dsp.window.float({ action = "enable" })'`);
    on_teardown(() => hyprctl(`hyprctl dispatch 'hl.dsp.window.float({ action = "disable" })'`));
    await hyprctl(`hyprctl dispatch 'hl.dsp.window.resize({ x = ${width - 100}, y = ${height}, exact = true })'`);
    await poll_until("the window to change its size", async () => (await window_size()) !== size_before, { timeout_ms: 3000, step_ms: 20 });
    await expect_no_layer("a real resize of the browser window");
    await hyprctl(`hyprctl dispatch 'hl.dsp.window.resize({ x = ${width}, y = ${height}, exact = true })'`);
    await poll_until("the window to get its size back", async () => (await window_size()) === size_before, { timeout_ms: 3000, step_ms: 20 });
    await sleep(500);
    await keys_reach_page("after the window resize");
  });

  await run_case("a label picks: reload, a tab, a bookmarks folder and a menu bar menu", async () => {
    await home("ch_pick");
    const reloads = () => chrome(`(async () => ${W}.gBrowser.selectedBrowser.innerWindowID)()`);
    const before = await reloads();
    let labels = await start_hints("reload");
    await press_keys(...label_of(labels, "reload-button").split(""));
    await poll_until("the reload pick to reload the page", async () => (await reloads()) !== before, { timeout_ms: 5000 });
    await expect_no_layer("a pick");

    await context.open_page("page", "ch_pick_two", { new_tab: true });
    labels = await start_hints("a tab");
    await press_keys(...label_of(labels, "tab:0").split(""));
    await poll_until("the tab pick to select the first tab", () => chrome(`(async () => ${W}.gBrowser.tabContainer.selectedIndex === 0)()`));

    labels = await start_hints("a folder");
    await press_keys(...labels.find((label) => label.target.endsWith(":folder mark")).text.split(""));
    await poll_until("the folder pick to open its menu", () => chrome(`(async () => [...${W}.document.querySelectorAll("#PersonalToolbar toolbarbutton[type=menu]")].some((e) => e.label === "folder mark" && e.open))()`));
    await press_keys("-k", "Escape");

    labels = await start_hints("the File menu");
    await press_keys(...label_of(labels, "file-menu").split(""));
    await poll_until("the File pick to open the menu", () => chrome(`(async () => ${W}.document.getElementById("file-menu").open)()`));
    await press_keys("-k", "Escape");
    await press_keys("-k", "Escape");
    await poll_until("the File menu to close", async () => !(await chrome(`(async () => ${W}.document.getElementById("file-menu").open)()`)));
  });

  await run_case(";C labels a tab group's label in the horizontal strip, and a pick folds the group", async () => {
    try {
      await home("ch_group_h");
      await make_group();
      const labels = await start_hints("a tab group label");
      await press_keys(...label_of(labels, "group-label").split(""));
      await poll_until("the group label pick to fold the group", group_collapsed, { timeout_ms: 5000 });
      await expect_no_layer("a group label pick");
    } finally {
      await chrome(`(async () => { for (const group of [...${W}.gBrowser.tabGroups]) group.ungroupTabs(); })()`);
      if ((await layers()) > 0) await press_keys("-k", "Escape");
    }
  });

  await run_case("with vertical tabs ;C labels each tab and the tab group's label, a tab label selects the tab and the group label folds the group", async () => {
    await home("ch_vertical");
    await chrome(`(async () => { Services.prefs.setBoolPref("sidebar.verticalTabs", true); })()`);
    // Cleared here and not in a teardown, which runs at the end of the piece, so a failing case does not leave the strip vertical for the cases after it.
    try {
      await poll_until("the strip to turn vertical", () => chrome(`(async () => ${W}.gBrowser.tabContainer.verticalMode === true)()`));
      await context.open_page("page", "ch_vertical_two", { new_tab: true });
      await make_group();
      let labels = await start_hints("vertical tabs");
      const tab_count = await chrome(`(async () => ${W}.gBrowser.tabs.length)()`);
      for (let index = 0; index < tab_count; index++) expect(labels.some((label) => label.target === "tab:" + index), `no label on tab ${index}: ${labels.map((label) => label.target).join(", ")}`);
      expect(labels.some((label) => label.target === "group-label"), "no label on the tab group label");
      expect(labels.every((label) => label.styled), "a label lacks the hint sheet's style");
      await take_shot("/tmp/desertfox-chrome-hints-vertical.png");
      await press_keys(...label_of(labels, "group-label").split(""));
      await poll_until("the group label pick to fold the group", group_collapsed, { timeout_ms: 5000 });
      await expect_no_layer("the group label pick");
      // The folded group keeps only the selected tab showing, so the last tab is selected and the first one is picked.
      await chrome(`(async () => { ${W}.gBrowser.selectedTab = ${W}.gBrowser.tabs.at(-1); })()`);
      labels = await start_hints("vertical tabs, second start");
      await press_keys(...label_of(labels, "tab:0").split(""));
      await poll_until("the tab pick to select the first tab", () => chrome(`(async () => ${W}.gBrowser.tabContainer.selectedIndex === 0)()`));
    } finally {
      await turn_vertical_tabs_off();
    }
  });

  await run_case("with the app menu open, ;C labels its rows inside the panel, and a pick runs the row", async () => {
    await home("ch_appmenu");
    let labels = await start_hints("the app menu button");
    await press_keys(...label_of(labels, "PanelUI-menu-button").split(""));
    await poll_until("the app menu to open", () => chrome(`(async () => ${W}.PanelUI.panel.state === "open")()`));
    on_teardown(() => chrome(`(async () => ${W}.PanelUI.hide())()`));
    await sleep(300);
    const focus = await chrome(`(async () => { const f = Services.focus.focusedElement; return f ? f.localName + "#" + f.id : "none"; })()`);
    labels = await start_hints(`;C in the app menu (focus ${focus})`);
    console.log(`app menu labels: ${labels.map((label) => label.text + "=" + label.target).join(", ")}`);
    expect(labels.length > 3 && labels.every((label) => label.panel), `the labels are not in the panel: ${JSON.stringify(labels.slice(0, 4))}`);
    expect(labels.every((label) => label.off <= 2), `a panel label sits away from its row: ${JSON.stringify(labels.filter((label) => label.off > 2))}`);
    await take_shot("/tmp/desertfox-chrome-hints-appmenu.png");
    const new_window_row = label_of(labels, "appMenu-new-window-button2");
    expect(new_window_row !== undefined, `no label on New window: ${labels.map((label) => label.target).join(", ")}`);
    const windows = () => chrome(`(async () => [...Services.wm.getEnumerator("navigator:browser")].length)()`);
    const before = await windows();
    on_teardown(() => chrome(`(async () => { const all = [...Services.wm.getEnumerator("navigator:browser")]; for (const w of all.slice(${before})) w.close(); })()`));
    await press_keys(...new_window_row.split(""));
    await poll_until("the New window row to open a window", async () => (await windows()) > before, { timeout_ms: 5000 });
    await chrome(`(async () => { const all = [...Services.wm.getEnumerator("navigator:browser")]; for (const w of all.slice(${before})) w.close(); all[0].focus(); })()`);
    await expect_no_layer("a panel pick");
  });

  // ---- Notification bars.

  const BAR_BUTTON = `const bar = [...${W}.document.querySelectorAll("notification-message")].find((one) => one.getAttribute("value") === VALUE); const button = bar?.querySelector(".notification-button");`;
  const rect_of = (expression) => `(async () => { const r = (${expression})?.getBoundingClientRect(); return r ? { left: r.left, top: r.top } : null; })()`;
  const remove_bars = () => chrome(`(async () => { const box = ${W}.gBrowser.getNotificationBox(); for (const bar of [...box.allNotifications]) box.removeNotification(bar, true); ${W}.document.getElementById("blockedPopupOptions")?.hidePopup(); })()`);
  const hide_panel = (id) => chrome(`(async () => { ${W}.document.getElementById(${JSON.stringify(id)})?.hidePopup(); })()`);
  // The harness runs on_teardown once per piece, so a case that fails with a bar, a panel or a layer up would leave it for the next case. Each case that opens one cleans up when it ends, pass or fail.
  const clean_case = (name, body) =>
    run_case(name, async () => {
      try {
        await body();
      } finally {
        await remove_bars();
        for (const panel of ["unified-extensions-panel", "customizationui-widget-panel", "trustpanel-popup", "permission-popup", "editBookmarkPanel"]) await hide_panel(panel);
        await chrome(`(async () => { ${W}.gBrowser.tabGroupMenu?.panel?.hidePopup?.(); })()`);
        if ((await layers()) > 0) await press_keys("-k", "Escape");
      }
    });
  // Firefox keeps a new bar's buttons disabled for a moment.
  const wait_bar_ready = (value) =>
    poll_until(`the ${value} bar's button to be enabled`, () => chrome(`(async () => { const VALUE = ${JSON.stringify(value)}; ${BAR_BUTTON} return !!button && !button.disabled && button.checkVisibility() && button.getBoundingClientRect().width > 0; })()`), { timeout_ms: 8000 });
  const label_on = (labels, spot) => labels.find((label) => Math.abs(label.left - spot.left) + Math.abs(label.top - spot.top) <= 2)?.text;

  await clean_case(";C labels the popup-blocked bar's Options button and its close button, and a pick of Options waits for Enter, which then opens the menu", async () => {
    await home("ch_bar_popup");
    on_teardown(remove_bars);
    await in_selected_page_open_popups();
    await poll_until("the popup-blocked bar to show", () => chrome(`(async () => { const VALUE = "popup-blocked"; ${BAR_BUTTON} return !!button; })()`), { timeout_ms: 8000 });
    await wait_bar_ready("popup-blocked");
    const labels = await start_hints("the popup-blocked bar");
    const options = await chrome(rect_of(`(() => { const VALUE = "popup-blocked"; ${BAR_BUTTON} return button; })()`));
    const close = await chrome(rect_of(`(() => { const VALUE = "popup-blocked"; ${BAR_BUTTON} return bar.openOrClosedShadowRoot.querySelector(".close"); })()`));
    const options_label = label_on(labels, options);
    expect(options_label !== undefined, `no label on the Options button: ${JSON.stringify({ options, labels })}`);
    expect(label_on(labels, close) !== undefined, `no label on the bar's close button: ${JSON.stringify({ close, labels })}`);
    const menu_open = () => chrome(`(async () => ${W}.document.getElementById("blockedPopupOptions").state === "open")()`);
    await press_keys(...options_label.split(""));
    await poll_until("the mark to show on Options", () => chrome(`(async () => [...${W}.document.querySelectorAll(".desertfox-chrome-hints")].some((host) => host.openOrClosedShadowRoot.querySelector(".desertfox-confirm")))()`), { timeout_ms: 4000 });
    expect(!(await menu_open()), "the Options pick opened the menu with no Enter");
    await sleep(700);
    await press_keys("-k", "Return");
    await poll_until("Enter to open the blocked popup menu", menu_open, { timeout_ms: 5000 });
    await remove_bars();
    await expect_no_layer("the Options pick");
  });

  await clean_case("a pick of the button of another bar marks it and runs nothing until Enter", async () => {
    await home("ch_bar_other");
    on_teardown(remove_bars);
    on_teardown(() => chrome(`(async () => { delete Services.desertfox_key_test_bar_ran; })()`));
    await chrome(`(async () => {
      const box = ${W}.gBrowser.getNotificationBox();
      await box.appendNotification("desertfox-test-bar", { label: "A test bar", priority: box.PRIORITY_INFO_MEDIUM }, [{ label: "Do it", callback: () => { Services.desertfox_key_test_bar_ran = true; return true; } }]);
    })()`);
    await wait_bar_ready("desertfox-test-bar");
    const labels = await start_hints("another bar");
    const spot = await chrome(rect_of(`(() => { const VALUE = "desertfox-test-bar"; ${BAR_BUTTON} return button; })()`));
    const text = label_on(labels, spot);
    expect(text !== undefined, `no label on the bar's button: ${JSON.stringify({ spot, labels })}`);
    await press_keys(...text.split(""));
    await poll_until("the mark to show on the bar's button", () => chrome(`(async () => [...${W}.document.querySelectorAll(".desertfox-chrome-hints")].some((host) => host.openOrClosedShadowRoot.querySelector(".desertfox-confirm")))()`), { timeout_ms: 4000 });
    expect(!(await chrome(`(async () => !!Services.desertfox_key_test_bar_ran)()`)), "the pick ran the bar's button");
    await sleep(700);
    await press_keys("-k", "Return");
    await poll_until("Enter to run the bar's button", () => chrome(`(async () => !!Services.desertfox_key_test_bar_ran)()`), { timeout_ms: 4000 });
    await expect_no_layer("the confirmed pick");
  });

  // ---- Panels.

  const panel_open = (id) => chrome(`(async () => ${W}.document.getElementById(${JSON.stringify(id)})?.state === "open")()`);
  // A case that failed with a panel open must not leave it holding the focus for the next.
  const panels_home = async (id) => {
    for (const panel of ["unified-extensions-panel", "customizationui-widget-panel", "trustpanel-popup", "permission-popup", "editBookmarkPanel"]) await hide_panel(panel);
    await chrome(`(async () => { ${W}.gBrowser.tabGroupMenu?.panel?.hidePopup?.(); })()`);
    await home(id);
  };
  const open_panel = async (id, opener) => {
    on_teardown(() => hide_panel(id));
    await chrome(`(async () => { const w = ${W}; ${opener} })()`);
    await poll_until(`the ${id} panel to open`, () => panel_open(id), { timeout_ms: 8000 });
    // The panel's own views finish sliding in before their rows have a box.
    await sleep(400);
  };
  // The label on the element that `expression` names, read from chrome.
  const label_of_element = async (labels, expression) => label_on(labels, await chrome(rect_of(expression)));
  const confirm_mark_shows = (what) => poll_until(`the mark to show on ${what}`, () => chrome(`(async () => [...${W}.document.querySelectorAll(".desertfox-chrome-hints")].some((host) => host.openOrClosedShadowRoot.querySelector(".desertfox-confirm")))()`), { timeout_ms: 4000 });
  // The ;C the user types with the focus inside an open panel: no page focus first, which would close it.
  async function hints_in_panel(what) {
    on_teardown(async () => {
      if ((await layers()) > 0) await press_keys("-k", "Escape");
    });
    await press_keys(";", "C");
    await poll_until(`${what}: the labels to show`, async () => (await labels_now()).length > 0, { timeout_ms: 4000 });
    await labels_seen();
    return labels_now();
  }

  const permission_state = (permission) => chrome(`(async () => Services.perms.testPermissionFromPrincipal(${W}.gBrowser.contentPrincipal, ${JSON.stringify(permission)}))()`);
  const in_dialog = (url, code) =>
    chrome(`(async () => {
      const w = ${W};
      const frame = [...w.document.querySelectorAll(".dialogFrame")].find((f) => f.contentDocument?.documentURI.startsWith(${JSON.stringify(url)}) && f.contentDocument.readyState === "complete");
      if (!frame) return null;
      const doc = frame.contentDocument;
      const find = (root, selector) => root.querySelector(selector) ?? [...root.querySelectorAll("*")].map((e) => e.openOrClosedShadowRoot && find(e.openOrClosedShadowRoot, selector)).find(Boolean) ?? null;
      const deep = (selector) => find(doc, selector);
      const rect = (el) => { const r = el.getBoundingClientRect(); const f = frame.getBoundingClientRect(); return { left: r.left + f.left + frame.clientLeft, top: r.top + f.top + frame.clientTop }; };
      return (${code})({ w, doc, deep, rect });
    })()`);
  const dialog_shows = (url) => poll_until(`the ${url} dialog to load`, async () => (await in_dialog(url, `({ deep }) => !!deep("button, checkbox")`)) === true, { timeout_ms: 10000 });
  const spot_in = (url, selector) => in_dialog(url, `({ deep, rect }) => { const el = deep(${JSON.stringify(selector)}); return el ? rect(el) : null; }`);
  // The labels after the user types ;C with the focus in the dialog, and the label text on each of `selectors`.
  async function dialog_labels(what, url, selectors) {
    on_teardown(async () => {
      if ((await layers()) > 0) await press_keys("-k", "Escape");
    });
    await press_keys(";", "C");
    await poll_until(`${what}: the labels to show`, async () => (await labels_now()).length > 0, { timeout_ms: 4000 });
    await labels_seen();
    const labels = await labels_now();
    const found = {};
    for (const selector of selectors) found[selector] = label_on(labels, await spot_in(url, selector));
    return found;
  }
  const history_has = (url) => chrome(`(async () => { const { PlacesUtils } = ChromeUtils.importESModule("resource://gre/modules/PlacesUtils.sys.mjs"); return !!(await PlacesUtils.history.fetch(${JSON.stringify(url)})); })()`);
  const close_dialogs = () =>
    chrome(`(async () => {
      const w = ${W};
      try { w.gDialogBox?._dialog?.close?.(); } catch (_) {}
      const box = w.gBrowser.getTabDialogBox(w.gBrowser.selectedBrowser);
      for (const manager of [box.getTabDialogManager?.(), box.getContentDialogManager?.()]) for (const dialog of [...(manager?._dialogs ?? [])]) try { dialog.close(); } catch (_) {}
    })()`);

  const SANITIZE = "chrome://browser/content/sanitize_v2.xhtml";
  const BOOKMARK_PROPERTIES = "chrome://browser/content/places/bookmarkProperties.xhtml";

  await clean_case("with the extensions panel open, ;C labels its buttons inside the panel, and a pick of Manage extensions opens the add-ons page at once", async () => {
    try {
      await panels_home("ch_ext_panel");
      await open_panel("unified-extensions-panel", `await w.gUnifiedExtensions.togglePanel();`);
      const labels = await start_hints("the extensions panel");
      expect(labels.length > 0 && labels.every((label) => label.panel), `a label is outside the panel: ${JSON.stringify(labels.slice(0, 4))}`);
      const manage = await label_of_element(labels, `${W}.document.getElementById("unified-extensions-manage-extensions")`);
      expect(manage !== undefined, `no label on Manage extensions: ${JSON.stringify(labels)}`);
      await press_keys(...manage.split(""));
      await poll_until("Manage extensions to open the add-ons page", () => chrome(`(async () => ${W}.gBrowser.currentURI.spec.startsWith("about:addons"))()`), { timeout_ms: 8000 });
      await expect_no_layer("the Manage extensions pick");
    } finally {
      await chrome(`(async () => { const w = ${W}; for (const tab of [...w.gBrowser.tabs]) if (tab.linkedBrowser.currentURI.spec.startsWith("about:addons") && w.gBrowser.tabs.length > 1) w.gBrowser.removeTab(tab); })()`);
    }
  });

  await clean_case("with the all-tabs panel open, ;C labels its rows inside the panel, and a pick of a tab's row selects the tab", async () => {
    await panels_home("ch_alltabs");
    await context.open_page("page", "ch_alltabs_two", { new_tab: true });
    await chrome(`(async () => { const w = ${W}; w.gBrowser.selectedTab = w.gBrowser.tabs[0]; })()`);
    await open_panel("customizationui-widget-panel", `w.gTabsPanel.showAllTabsPanel();`);
    const labels = await start_hints("the all-tabs panel");
    expect(labels.length > 2 && labels.every((label) => label.panel), `a label is outside the panel: ${JSON.stringify(labels.slice(0, 4))}`);
    const row = await label_of_element(labels, `[...${W}.document.querySelectorAll("#allTabsMenu-allTabsView-tabs .all-tabs-button")][1]`);
    expect(row !== undefined, `no label on the second tab's row: ${JSON.stringify(labels)}`);
    await press_keys(...row.split(""));
    await poll_until("the row's pick to select the second tab", () => chrome(`(async () => ${W}.gBrowser.selectedTab === ${W}.gBrowser.tabs[1])()`), { timeout_ms: 5000 });
    await expect_no_layer("the all-tabs row pick");
  });

  await clean_case("with the site panel open, ;C labels it, a pick of the tracking protection toggle marks it and only Enter runs it", async () => {
    await panels_home("ch_site_panel");
    on_teardown(() => chrome(`(async () => Services.perms.removeFromPrincipal(${W}.gBrowser.contentPrincipal, "trackingprotection"))()`));
    try {
      await open_panel("trustpanel-popup", `await w.gTrustPanelHandler.showPopup();`);
      const toggle = `${W}.document.getElementById("trustpanel-toggle")`;
      let labels = await start_hints("the site panel");
      expect(labels.every((label) => label.panel), `a label is outside the panel: ${JSON.stringify(labels.slice(0, 4))}`);
      let text = await label_of_element(labels, toggle);
      expect(text !== undefined, `no label on the tracking protection toggle: ${JSON.stringify(labels)}`);
      await press_keys(...text.split(""));
      await confirm_mark_shows("the toggle");
      expect((await permission_state("trackingprotection")) === 0 && (await panel_open("trustpanel-popup")), "the pick ran the toggle with no Enter");
      // A key that is not Enter cancels the wait, and the panel stays.
      await press_keys("x");
      await poll_until("the mark to go", () => chrome(`(async () => ![...${W}.document.querySelectorAll(".desertfox-chrome-hints")].some((host) => host.openOrClosedShadowRoot.querySelector(".desertfox-confirm")))()`), { timeout_ms: 4000 });
      expect((await permission_state("trackingprotection")) === 0, "a key other than Enter turned protection off");
      await expect_no_layer("the cancelled wait");
      labels = await start_hints("the site panel, second start");
      text = await label_of_element(labels, toggle);
      await press_keys(...text.split(""));
      await confirm_mark_shows("the toggle, second pick");
      await sleep(700);
      await press_keys("-k", "Return");
      // The toggle's handler closes the panel. Whether it adds or removes the site's exception depends on the profile's protection level.
      await poll_until("Enter to run the toggle and close the panel", async () => !(await panel_open("trustpanel-popup")), { timeout_ms: 5000 });
    } finally {
      await chrome(`(async () => Services.perms.removeFromPrincipal(${W}.gBrowser.contentPrincipal, "trackingprotection"))()`);
    }
  });

  await clean_case("with the permission panel open, a pick of a permission's remove button marks it, and only Enter clears the permission", async () => {
    await panels_home("ch_perm_panel");
    const principal = `${W}.gBrowser.contentPrincipal`;
    try {
      await chrome(`(async () => { const { SitePermissions } = ChromeUtils.importESModule("resource:///modules/SitePermissions.sys.mjs"); SitePermissions.setForPrincipal(${principal}, "camera", SitePermissions.ALLOW); })()`);
      await open_panel("permission-popup", `w.gPermissionPanel.openPopup();`);
      const remove = `${W}.document.querySelector("#permission-popup .permission-popup-permission-remove-button")`;
      await poll_until("the permission row to show", async () => (await chrome(rect_of(remove))) !== null, { timeout_ms: 5000 });
      const labels = await start_hints("the permission panel");
      const text = await label_of_element(labels, remove);
      expect(text !== undefined, `no label on the remove button: ${JSON.stringify(labels)}`);
      await press_keys(...text.split(""));
      await confirm_mark_shows("the remove button");
      expect((await permission_state("camera")) !== 0, "the pick cleared the permission with no Enter");
      await sleep(700);
      await press_keys("-k", "Return");
      await poll_until("Enter to clear the permission", async () => (await permission_state("camera")) === 0, { timeout_ms: 5000 });
    } finally {
      await chrome(`(async () => { const { SitePermissions } = ChromeUtils.importESModule("resource:///modules/SitePermissions.sys.mjs"); SitePermissions.removeFromPrincipal(${principal}, "camera"); })()`);
    }
  });

  await clean_case("with the bookmark panel open, ;C labels it, and its Remove bookmark button waits for Enter", async () => {
    await panels_home("ch_bookmark_panel");
    const url = await chrome(`(async () => ${W}.gBrowser.currentURI.spec)()`);
    on_teardown(() => chrome(`(async () => { const { PlacesUtils } = ChromeUtils.importESModule("resource://gre/modules/PlacesUtils.sys.mjs"); const found = await PlacesUtils.bookmarks.fetch({ url: ${JSON.stringify(url)} }); if (found) await PlacesUtils.bookmarks.remove(found); })()`));
    const bookmarked = () => chrome(`(async () => { const { PlacesUtils } = ChromeUtils.importESModule("resource://gre/modules/PlacesUtils.sys.mjs"); return !!(await PlacesUtils.bookmarks.fetch({ url: ${JSON.stringify(url)} })); })()`);
    // A page that is already bookmarked gets the edit panel with no auto close, which Firefox gives only a new bookmark.
    await chrome(`(async () => { const { PlacesUtils } = ChromeUtils.importESModule("resource://gre/modules/PlacesUtils.sys.mjs"); await PlacesUtils.bookmarks.insert({ parentGuid: PlacesUtils.bookmarks.unfiledGuid, url: ${JSON.stringify(url)}, title: "panel mark" }); })()`);
    await poll_until("the bookmark to be made", bookmarked, { timeout_ms: 5000 });
    await open_panel("editBookmarkPanel", `await w.PlacesCommandHook.bookmarkPage();`);
    await chrome(`(async () => { ${W}.document.getElementById("editBookmarkPanelDoneButton").focus(); })()`);
    const labels = await hints_in_panel("the bookmark panel");
    expect(labels.every((label) => label.panel), `a label is outside the panel: ${JSON.stringify(labels.slice(0, 4))}`);
    const text = await label_of_element(labels, `${W}.document.getElementById("editBookmarkPanelRemoveButton")`);
    expect(text !== undefined, `no label on Remove bookmark: ${JSON.stringify(labels)}`);
    await press_keys(...text.split(""));
    await confirm_mark_shows("Remove bookmark");
    expect(await bookmarked(), "the pick removed the bookmark with no Enter");
    await sleep(700);
    await press_keys("-k", "Return");
    await poll_until("Enter to remove the bookmark", async () => !(await bookmarked()), { timeout_ms: 5000 });
  });

  await clean_case("with the tab group editor open, ;C labels it, a swatch picks at once and Delete group waits for Enter", async () => {
    await panels_home("ch_group_editor");
    await make_group();
    on_teardown(() => chrome(`(async () => { ${W}.gBrowser.tabGroupMenu?.panel?.hidePopup?.(); })()`));
    await chrome(`(async () => { const w = ${W}; w.gBrowser.tabGroupMenu.openEditModal(w.gBrowser.tabGroups[0]); })()`);
    const editor = `${W}.document.querySelector("#tab-group-editor > panel.tab-group-editor-panel")`;
    await poll_until("the tab group editor to open", () => chrome(`(async () => ${editor}?.state === "open")()`), { timeout_ms: 8000 });
    await sleep(400);
    await chrome(`(async () => { ${W}.document.getElementById("tabGroupEditor_addNewTabInGroup").focus(); })()`);
    const labels = await hints_in_panel("the tab group editor");
    expect(labels.every((label) => label.panel), `a label is outside the panel: ${JSON.stringify(labels.slice(0, 4))}`);
    const SWATCH = `(${W}.document.querySelector("moz-visual-picker-item#tab-group-editor-swatch-red") ?? [...${W}.document.querySelectorAll("#tab-group-editor label.tab-group-editor-swatch")].find((label) => label.htmlFor === "tab-group-editor-swatch-red"))`;
    const swatch = await label_of_element(labels, SWATCH);
    const delete_row = await label_of_element(labels, `${W}.document.getElementById("tabGroupEditor_deleteGroup")`);
    expect(swatch !== undefined && delete_row !== undefined, `no label on the red swatch or Delete group: ${JSON.stringify(labels)}`);
    await press_keys(...delete_row.split(""));
    await confirm_mark_shows("Delete group");
    expect(await chrome(`(async () => ${W}.gBrowser.tabGroups.length === 1)()`), "the pick deleted the group with no Enter");
    await press_keys("x");
    await expect_no_layer("the cancelled Delete group wait");
    await chrome(`(async () => { ${W}.document.getElementById("tabGroupEditor_addNewTabInGroup").focus(); })()`);
    const again = await hints_in_panel("the tab group editor, second start");
    const red = await label_of_element(again, SWATCH);
    await press_keys(...red.split(""));
    await poll_until("the swatch pick to color the group red", () => chrome(`(async () => ${W}.gBrowser.tabGroups[0]?.color === "red")()`), { timeout_ms: 5000 });
  });

  await run_case("labels sit on their targets at twice the pixel density", async () => {
    await home("ch_hidpi");
    on_teardown(() => chrome(`(async () => Services.prefs.clearUserPref("layout.css.devPixelsPerPx"))()`));
    await chrome(`(async () => Services.prefs.setCharPref("layout.css.devPixelsPerPx", "2"))()`);
    await sleep(800);
    const labels = await start_hints("HiDPI");
    expect(labels.length > 3 && labels.every((label) => label.off <= 2), `a label sits away from its target at 2x: ${JSON.stringify(labels.filter((label) => label.off > 2).slice(0, 3))}`);
    await press_keys("-k", "Escape");
    await expect_no_layer("Escape at 2x");
  });

  await run_case("the round trip of one typed key, from the keydown in chrome to the narrowed labels", async () => {
    await home("ch_latency");
    // More targets than letters, so labels of two letters exist and one letter narrows.
    await chrome(`(async () => { const w = ${W}; for (let i = 0; i < 10; i++) w.gBrowser.addTrustedTab("about:blank", { inBackground: true }); })()`);
    on_teardown(() => chrome(`(async () => { const w = ${W}; for (const tab of [...w.gBrowser.tabs]) if (tab.linkedBrowser.currentURI.spec === "about:blank" && !tab.selected) w.gBrowser.removeTab(tab); })()`));
    // The module stamps each key push with the time it took the keydown. Each change of the labels marks a draw.
    await chrome(`(async () => { Services.desertfox_key_test_marks = { draws: [] }; })()`);
    on_teardown(() => chrome(`(async () => { Services.desertfox_key_test_unmark?.(); delete Services.desertfox_key_test_unmark; delete Services.desertfox_key_test_marks; })()`));
    const labels = await start_hints("latency");
    const long_label = labels.find((label) => label.text.length >= 2);
    expect(long_label !== undefined, "no label of two letters to narrow");
    await chrome(`(async () => {
      const w = ${W};
      const host = w.document.querySelector(".desertfox-chrome-hints");
      const box = host.openOrClosedShadowRoot.querySelector(".desertfox-hints");
      const observer = new w.MutationObserver(() => Services.desertfox_key_test_marks.draws.push(Date.now()));
      observer.observe(box, { childList: true });
      Services.desertfox_key_test_unmark = () => observer.disconnect();
    })()`);
    const first = long_label.text[0];
    for (let round = 0; round < 10; round++) {
      const draws = (await chrome(`(async () => Services.desertfox_key_test_marks.draws.length)()`)) + 1;
      await press_keys(...(round % 2 === 0 ? [first] : ["-k", "BackSpace"]));
      await poll_until(`draw ${draws}`, async () => (await chrome(`(async () => Services.desertfox_key_test_marks.draws.length)()`)) >= draws, { timeout_ms: 3000 });
      await sleep(150);
    }
    const draws = (await chrome(`(async () => Services.desertfox_key_test_marks)()`)).draws;
    const session = (await session_value(SESSION_KEY)).session;
    const keys = ((await session_value("desertfox_browser_module_from_module")) ?? []).filter((message) => message.kind === "chrome_hints.key" && message.args.session === session).map((message) => message.sent_at);
    const trips = keys.slice(-10).map((at, index) => draws.slice(-keys.slice(-10).length)[index] - at);
    const sorted = [...trips].sort((a, b) => a - b);
    console.log(`chrome hints key round trip ms: ${trips.join(", ")} (median ${sorted[5]}, max ${sorted.at(-1)})`);
    expect(sorted[5] < 200, `the median round trip is ${sorted[5]} ms`);
    await press_keys("-k", "Escape");
    await expect_no_layer("Escape after the timing");
  });
  await clean_case("with Clear recent history open, ;C labels its checkboxes at once and its Clear button waits for Enter, which a key other than Enter cancels", async () => {
    try {
      await panels_home("ch_sanitize");
      const visited = "https://desertfox-clear-mark.test/";
      on_teardown(async () => {
        await close_dialogs();
        await chrome(`(async () => { const { PlacesUtils } = ChromeUtils.importESModule("resource://gre/modules/PlacesUtils.sys.mjs"); await PlacesUtils.history.remove(${JSON.stringify(visited)}); })()`);
      });
      await chrome(`(async () => { const { PlacesUtils } = ChromeUtils.importESModule("resource://gre/modules/PlacesUtils.sys.mjs"); await PlacesUtils.history.insert({ url: ${JSON.stringify(visited)}, visits: [{ date: new Date() }] }); })()`);
      expect(await history_has(visited), "the test visit was not stored");
      await chrome(`(async () => { const w = ${W}; w.Sanitizer.showUI(w); })()`);
      await dialog_shows(SANITIZE);
      await sleep(500);
      const focus_clear = () => in_dialog(SANITIZE, `({ doc }) => { doc.querySelector("dialog").getButton("accept").focus(); return true; }`);
      const checked = () => in_dialog(SANITIZE, `({ deep }) => deep("#browsingHistoryAndDownloads").checked`);
      await focus_clear();
      let found = await dialog_labels("Clear recent history", SANITIZE, ["#browsingHistoryAndDownloads", "#sanitizeDurationChoice", "dialog button[dlgtype=cancel], button[dlgtype=cancel]"]);
      expect(found["#browsingHistoryAndDownloads"] !== undefined && found["#sanitizeDurationChoice"] !== undefined, `no label on a checkbox or the time range: ${JSON.stringify(found)}`);
      const before = await checked();
      await press_keys(...found["#browsingHistoryAndDownloads"].split(""));
      await poll_until("the checkbox pick to flip it", async () => (await checked()) !== before, { timeout_ms: 5000 });
      await expect_no_layer("the checkbox pick");
      await focus_clear();
      found = await dialog_labels("Clear recent history, second start", SANITIZE, ["button[dlgtype=accept]"]);
      expect(found["button[dlgtype=accept]"] !== undefined, `no label on Clear: ${JSON.stringify(found)}`);
      await press_keys(...found["button[dlgtype=accept]"].split(""));
      await confirm_mark_shows("Clear");
      await sleep(300);
      expect(await history_has(visited), "the pick of Clear deleted history with no Enter");
      await press_keys("x");
      await expect_no_layer("the cancelled Clear wait");
      expect(await history_has(visited), "a key other than Enter cleared history");
    } finally {
      await close_dialogs();
    }
  });

  await clean_case("with bookmark properties open, ;C labels its buttons once the focus leaves the name field, and a pick of Cancel closes it", async () => {
    try {
      await panels_home("ch_bm_props");
      on_teardown(close_dialogs);
      await chrome(`(async () => { const w = ${W}; w.PlacesUIUtils.showBookmarkDialog({ action: "add", type: "bookmark", uri: Services.io.newURI("https://desertfox-props-mark.test/"), title: "props mark", hiddenRows: [] }, w); })()`);
      await dialog_shows(BOOKMARK_PROPERTIES);
      await sleep(600);
      // The dialog opens with its name field focused, where ;C is text.
      await press_keys(";", "C");
      await sleep(500);
      expect((await layers()) === 0, ";C typed in the name field showed labels");
      await in_dialog(BOOKMARK_PROPERTIES, `({ doc }) => { doc.querySelector("dialog").getButton("cancel").focus(); return true; }`);
      const found = await dialog_labels("bookmark properties", BOOKMARK_PROPERTIES, ["button[dlgtype=cancel]", "button[dlgtype=accept]", "#editBMPanel_foldersExpander"]);
      expect(Object.values(found).every((text) => text !== undefined), `a control got no label: ${JSON.stringify(found)}`);
      await press_keys(...found["button[dlgtype=cancel]"].split(""));
      await poll_until("the Cancel pick to close the dialog", async () => (await in_dialog(BOOKMARK_PROPERTIES, `() => true`)) === null, { timeout_ms: 5000 });
    } finally {
      await close_dialogs();
    }
  });

}
