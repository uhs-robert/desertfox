// The browser module's popup walk with real keys: j, k, h and l in the app menu, a context menu over a page and over a field, the sidebar's More tools panel, a second browser window, and the Library that Show all downloads opens.
// The rest of the walk (gg and G, the address bar's results, select popups, remapped keys, the Library's own keys) is covered by test/browser_module/popup_walk.test.ts.
import { module_steps } from "./browser_module_steps.mjs";

export const areas = ["keys"];

const W = `Services.wm.getMostRecentWindow("navigator:browser")`;
const LIBRARY = `Services.wm.getMostRecentWindow("Places:Organizer")`;

export async function run_cases(context) {
  const { run_case, setup, expect, poll_until, press_keys, sleep } = context;
  const steps = module_steps(context);
  const { chrome, focus_page, home } = steps;

  // The open menu or panel item that has the keyboard's attention, as a short name.
  const app_menu_focus = () =>
    chrome(`(async () => {
      const w = ${W};
      const view = [...w.document.querySelectorAll("panelview")].find((each) => each.hasAttribute("current") || each.getAttribute("visible") === "true");
      const focused = w.document.commandDispatcher.focusedElement;
      return { state: w.PanelUI.panel.state, view: view?.id ?? null, focused: focused?.id || focused?.localName || null };
    })()`);
  const menu_item = (selector) =>
    chrome(`(async () => {
      const popup = ${W}.document.querySelector(${JSON.stringify(selector)});
      const active = popup && [...popup.querySelectorAll("[_moz-menuactive]")].find((item) => item.closest("menupopup") === popup);
      return { state: popup?.state ?? null, active: active?.id || active?.getAttribute("label") || null };
    })()`);
  const close_popups = () => chrome(`(async () => { const w = ${W}; for (const popup of w.document.querySelectorAll("menupopup, panel")) if (popup.state === "open") popup.hidePopup?.(); })()`);
  const close_windows = () => chrome(`(async () => { for (const w of [...Services.wm.getEnumerator("Places:Organizer")]) w.close(); })()`);
  // Every keydown in the chrome windows a case hooks, for a failure message and to count the arrow keys the walk types.
  const record_keys = () => chrome(`(async () => {
    Services.walk_debug_stop?.();
    const log = []; const stops = [];
    const name = (n) => n ? (n.localName + (n.id ? "#" + n.id : "")) : "-";
    const hook = (w) => { const t = w.document.documentElement.getAttribute("windowtype");
      const cap = (e) => log.push(["cap", t, e.key, e.isTrusted, name(e.originalTarget), e.defaultPrevented]);
      const sys = (e) => log.push(["sys", t, e.key, e.isTrusted, name(e.originalTarget), e.defaultPrevented]);
      w.windowRoot.addEventListener("keydown", cap, true); w.addEventListener("keydown", sys, { mozSystemGroup: true });
      stops.push(() => { if (w.closed) return; w.windowRoot.removeEventListener("keydown", cap, true); w.removeEventListener("keydown", sys, { mozSystemGroup: true }); }); };
    for (const w of Services.wm.getEnumerator(null)) hook(w);
    Services.walk_debug = log; Services.walk_debug_hook = hook; Services.walk_debug_stop = () => stops.forEach((f) => f());
  })()`);
  const key_log = () => chrome(`(async () => JSON.stringify(Services.walk_debug ?? []).slice(-3000))()`);
  // Each case leaves no menu or window open behind it, pass or fail, so the next one starts from the page.
  const walk_case = (name, body) =>
    run_case(name, async () => {
      try {
        await record_keys();
        await body();
      } catch (error) {
        throw new Error(`${error.message} KEYS ${await key_log()}`);
      } finally {
        await close_popups();
        await close_windows();
      }
    });

  await setup("turn the module on", () => steps.turn_on_module());

  await walk_case("in the app menu j and k move, l opens a subview and h goes back", async () => {
    await home("pw_app_menu");
    await focus_page();
    await chrome(`(async () => { ${W}.PanelUI.show(); })()`);
    await poll_until("the app menu to open", async () => (await app_menu_focus()).state === "open");
    await sleep(300);
    const seen = [];
    for (let step = 0; step < 3; step++) {
      await press_keys("j");
      await sleep(150);
      seen.push((await app_menu_focus()).focused);
    }
    expect(new Set(seen).size === 3, `j did not move through the app menu: ${seen.join(", ")}`);
    await press_keys("k");
    await sleep(150);
    expect((await app_menu_focus()).focused === seen[1], `k did not move back to ${seen[1]}`);
    // The History item opens a subview.
    for (let step = 0; step < 15 && (await app_menu_focus()).focused !== "appMenu-history-button"; step++) {
      await press_keys("j");
      await sleep(100);
    }
    await press_keys("l");
    await poll_until("l to open the History subview", async () => (await app_menu_focus()).view === "PanelUI-history");
    await sleep(300);
    await press_keys("h");
    await poll_until("h to go back to the main view", async () => (await app_menu_focus()).view === "appMenu-mainView");
    await sleep(300);
    await press_keys("-k", "Escape");
    await poll_until("Escape to close the app menu", async () => (await app_menu_focus()).state === "closed").catch(async (error) => {
      throw new Error(`${error.message}: ${JSON.stringify(await app_menu_focus())} ${JSON.stringify(await steps.module_status())}`);
    });
  });

  // Every injected field and frame sits fixed at the page's top left, so one point reaches it.
  const INJECTED_POINT = [50, 35];
  const at_point = (point, body) =>
    chrome(`(async () => {
      const w = ${W};
      const browser = w.gBrowser.selectedBrowser;
      const box = browser.getBoundingClientRect();
      const [x, y] = [${point[0]}, ${point[1]}];
      ${body}
    })()`);
  // A real press: the page gets trusted events and the field takes the focus as for a user.
  const click_at = (point) =>
    at_point(point, `for (const message of [w.windowUtils.NATIVE_MOUSE_MESSAGE_MOVE, w.windowUtils.NATIVE_MOUSE_MESSAGE_BUTTON_DOWN, w.windowUtils.NATIVE_MOUSE_MESSAGE_BUTTON_UP]) {
      w.windowUtils.sendNativeMouseEvent((w.mozInnerScreenX + box.left + x) * w.devicePixelRatio, (w.mozInnerScreenY + box.top + y) * w.devicePixelRatio, message, 0, 0, browser, null);
      await new Promise((resolve) => w.setTimeout(resolve, 20));
    }`);
  // The native widget has no right button, so the menu comes from a synthesized one: a press and the contextmenu event.
  const right_click_at = (point) =>
    at_point(point, `for (const type of ["mousedown", "contextmenu"]) w.synthesizeMouseEvent(type, box.left + x, box.top + y, { button: 2, buttons: type === "mousedown" ? 2 : 0, clickCount: 1, modifiers: 0 }, { isDOMEventSynthesized: false, isWidgetEventSynthesized: false });`);
  const FIELD_BOX = "position:fixed;left:20px;top:20px;width:200px;height:30px;margin:0;box-sizing:border-box;";
  const FIELD_MARKUP = `<input id="field" type="text" value="helo wrld" style="${FIELD_BOX}">`;

  // What the field holds, read in the page process.
  const field_value = () => steps.in_selected_page(`(win) => win.document.getElementById("field")?.value ?? null`);
  const context_active = async () => (await menu_item("#contentAreaContextMenu")).active;

  // j moves the menu on, and k moves it back one.
  async function walk_context_menu(what) {
    const seen = [await context_active()];
    for (let step = 0; step < 3; step++) {
      await press_keys("j");
      const last = seen.at(-1);
      await poll_until(`j to move the menu over ${what}`, async () => (await context_active()) !== last);
      seen.push(await context_active());
    }
    await press_keys("k");
    await poll_until(`k to move the menu back over ${what}`, async () => (await context_active()) === seen[2]);
  }

  // Right-clicks at `point`, checks that the menu shows `item` (so it is the menu the case means), walks it with j and k and closes it with Escape.
  async function walk_menu_over(name, point, item) {
    await right_click_at(point);
    await poll_until("the context menu to open", async () => (await menu_item("#contentAreaContextMenu")).state === "open");
    expect(await chrome(`(async () => !!${W}.document.querySelector(${JSON.stringify(`#contentAreaContextMenu ${item}:not([hidden])`)}))()`), `the menu over ${name} lacks ${item}`);
    await walk_context_menu(name);
    await press_keys("-k", "Escape");
    await poll_until("Escape to close the context menu", async () => (await menu_item("#contentAreaContextMenu")).state === "closed");
  }

  // Opens the field's context menu as a user would, walks it with j and k, and checks that the field takes no letter.
  await walk_case("a context menu over an input clicked first is walked by j and k and the field gets no letter", async () => {
    await home("pw_field_input_none_click");
    await focus_page();
    await steps.in_selected_page(`(win) => {
      const holder = win.document.createElement("div");
      holder.innerHTML = ${JSON.stringify(FIELD_MARKUP)};
      win.document.body.prepend(holder);
      return true;
    }`);
    await poll_until("the field to be laid out", () => steps.in_selected_page(`(win) => !!win.document.getElementById("field")?.getBoundingClientRect().width`));
    const before = await field_value();
    // A click right after the page loads can land before the window takes it, so the click repeats until the field holds the focus.
    const field_focused = () => chrome(`(async () => ${W}.windowUtils.IMEStatus !== Components.interfaces.nsIDOMWindowUtils.IME_STATUS_DISABLED)()`);
    await poll_until("the click to focus the field", async () => {
      await click_at(INJECTED_POINT);
      return poll_until("the focus to show", field_focused, { timeout_ms: 600, expected_timeout: true }).then(() => true, () => false);
    }, { timeout_ms: 10000 });
    await walk_menu_over("an input clicked first", INJECTED_POINT, "#context-paste");
    expect((await field_value()) === before, `the field changed from ${JSON.stringify(before)} to ${JSON.stringify(await field_value())} while the menu was open`);
  });

  // The page's own context menu in NORMAL mode, with no field focused: Back and Reload.
  await walk_case("the context menu over a plain page is walked by j and k in NORMAL mode", async () => {
    await home("pw_page_menu_back");
    await focus_page();
    await steps.in_selected_page(`(win) => {
      const holder = win.document.createElement("div");
      holder.innerHTML = ${JSON.stringify(`<div id="target" style="${FIELD_BOX}">plain</div>`)};
      win.document.body.prepend(holder);
      return true;
    }`);
    await poll_until("the target to be laid out", () => steps.in_selected_page(`(win) => !!win.document.getElementById("target").getBoundingClientRect().width`));
    await walk_menu_over("a plain page", INJECTED_POINT, "#context-back");
  });

  await walk_case("a second browser window walks its menus with one arrow key per letter", async () => {
    await home("pw_second");
    await chrome(`(async () => {
      const opener = ${W};
      const w = opener.OpenBrowserWindow();
      await new Promise((resolve) => Services.obs.addObserver(function seen(subject) { if (subject === w) { Services.obs.removeObserver(seen, "browser-delayed-startup-finished"); resolve(); } }, "browser-delayed-startup-finished"));
      Services.walk_debug_hook(w);
    })()`);
    try {
      await poll_until("the second window to have the focus", () => chrome(`(async () => Services.focus.activeWindow === ${W} && [...Services.wm.getEnumerator("navigator:browser")].length === 2)()`), { timeout_ms: 8000 });
      await chrome(`(async () => { ${W}.document.getElementById("bookmarksMenu").open = true; })()`);
      await poll_until("the Bookmarks menu to open", async () => (await menu_item("#bookmarksMenuPopup")).state === "open");
      await sleep(300);
      await press_keys("jjj");
      await sleep(400);
      const arrows = await chrome(`(async () => Services.walk_debug.filter(([phase, , key]) => phase === "cap" && key === "ArrowDown").length)()`);
      expect(arrows === 3, `three j made ${arrows} arrow keys`);
    } finally {
      await chrome(`(async () => { const windows = [...Services.wm.getEnumerator("navigator:browser")]; for (const w of windows.slice(1)) w.close(); })()`);
    }
  });

  // Firefox shows More tools only when the launcher's buttons overflow, so the case caps the group's height. It sits in a finally, as the style and the vertical strip outlive a failed body.
  await walk_case("in the sidebar's More tools panel, opened by keyboard, j and k move between the tools, G and gg go to the last and the first, ;c labels them and Escape closes it", async () => {
    await home("pw_more_tools");
    await chrome(`(async () => { Services.prefs.setBoolPref("sidebar.verticalTabs", true); })()`);
    try {
      await poll_until("the strip to turn vertical", () => chrome(`(async () => ${W}.gBrowser.tabContainer.verticalMode === true)()`));
      await chrome(`(async () => { const group = ${W}.document.querySelector("sidebar-main").buttonGroup; group.style.maxHeight = "40px"; group.style.overflow = "hidden"; })()`);
      await poll_until("the More tools button to show", () => chrome(`(async () => { const main = ${W}.document.querySelector("sidebar-main"); return !!main.moreToolsButton && !main.moreToolsButton.hidden; })()`), { timeout_ms: 8000 });
      const state = () =>
        chrome(`(async () => {
          const panel = ${W}.document.getElementById("sidebar-tools-overflow");
          const items = [...panel.querySelectorAll("#tools-overflow-list > moz-button")].filter((each) => !each.hidden);
          return { state: panel.state, count: items.length, at: items.indexOf(panel.ownerDocument.activeElement) };
        })()`);
      const panel_labels = () => chrome(`(async () => [...${W}.document.querySelectorAll("#sidebar-tools-overflow .desertfox-chrome-hints")].reduce((sum, host) => sum + host.openOrClosedShadowRoot.querySelectorAll(".desertfox-hint").length, 0))()`);
      // Click detail 0 is a keyboard open, where Firefox may focus the first tool.
      await chrome(`(async () => { const main = ${W}.document.querySelector("sidebar-main"); main.showOverflowMenu({ detail: 0, target: main.moreToolsButton, preventDefault() {} }); })()`);
      await poll_until("More tools to open", async () => (await state()).state === "open", { timeout_ms: 8000 });
      const { count } = await state();
      expect(count >= 2, `the panel holds ${count} tools, too few to move between`);
      // Firefox focuses the first tool on a keyboard open in only some runs. The case sets it when Firefox did not, so only the keys after the open are under test.
      await poll_until("Firefox to focus the first tool", async () => (await state()).at === 0, { timeout_ms: 1500, expected_timeout: true }).catch(() => undefined);
      if ((await state()).at !== 0) await chrome(`(async () => { const group = ${W}.document.querySelector("#tools-overflow-list"); group.activeChild = group.querySelector("moz-button:not([hidden])"); group.activeChild.focus(); })()`);
      await poll_until("the focus on the first tool", async () => (await state()).at === 0);
      await press_keys("j");
      await poll_until("j to move to the second tool", async () => (await state()).at === 1);
      await press_keys("k");
      await poll_until("k to move back to the first tool", async () => (await state()).at === 0);
      await press_keys("G");
      await poll_until("G to reach the last tool", async () => (await state()).at === count - 1);
      await press_keys("g", "g");
      await poll_until("gg to reach the first tool", async () => (await state()).at === 0);
      await press_keys(";", "c");
      await poll_until(";c to label the tool buttons", async () => (await panel_labels()) === count, { timeout_ms: 5000 });
      await press_keys("-k", "Escape");
      await poll_until("Escape to end the labels", async () => (await panel_labels()) === 0);
      await press_keys("-k", "Escape");
      await poll_until("Escape to close More tools", async () => (await state()).state === "closed");
    } finally {
      await chrome(`(async () => { const group = ${W}.document.querySelector("sidebar-main").buttonGroup; group.style.maxHeight = ""; group.style.overflow = ""; })()`);
      await steps.turn_vertical_tabs_off();
    }
  });

  await walk_case("Show all downloads leaves the Library in front with the focus", async () => {
    await home("pw_downloads_library");
    await focus_page();
    await chrome(`(async () => { const w = ${W}; w.DownloadsPanel.showPanel(); })()`);
    await poll_until("the downloads panel to open", () => chrome(`(async () => ${W}.document.getElementById("downloadsPanel").state === "open")()`), { timeout_ms: 5000 });
    await sleep(300);
    await chrome(`(async () => { ${W}.document.getElementById("downloadsHistory").click(); })()`);
    await poll_until("the Library to be the active window", () => chrome(`(async () => { const lib = ${LIBRARY}; return !!lib && Services.focus.activeWindow === lib; })()`), { timeout_ms: 5000 });
    await sleep(500);
    expect(await chrome(`(async () => Services.focus.activeWindow === ${LIBRARY})()`), "the browser window took the focus back from the Library");
  });
}
