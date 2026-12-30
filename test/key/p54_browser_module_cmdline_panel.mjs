// The command line panel (browser_module/desertfox-cmdline-panel.js): DesertFox's own command line page in a panel over a locked page.
// On about:preferences `:` opens it with DesertFox's principal, Enter runs the line and closes it, Escape closes it and gives the focus back, closing the tab under it closes it, and the module's keys stay out of it.
// A prompt key opens it with the command typed in, and a private window gets a private line.
import { createServer as create_http_server } from "node:http";
import { ALT } from "./harness.mjs";
import { module_steps, NO_EFFECT_MS, panel_steps } from "./browser_module_steps.mjs";

export const areas = ["cmdline", "tabs", "keys"];

const W = `Services.wm.getMostRecentWindow("navigator:browser")`;
const EXTENSION_ID = "desertfox@uhs-robert";

export async function run_cases(context) {
  const { run_case: run_case_of_harness, setup, expect, poll_until, press_keys, sleep, on_teardown, run_line, in_background, take_shot } = context;
  const steps = module_steps(context);
  const panel = panel_steps(context, steps);
  const { chrome, close_private_windows, open_tab, focus_page, home, close_selected_tab, in_selected_page, selected_spec } = steps;
  const tab_count = () => chrome(`(async () => ${W}.gBrowser.tabs.length)()`);
  const close_others = () => chrome(`(async () => { const w = ${W}; w.gBrowser.selectedTab = w.gBrowser.tabs[0]; for (const tab of [...w.gBrowser.tabs].slice(1)) w.gBrowser.removeTab(tab); })()`);
  // A failed case leaves its tabs behind, and the next one would start on the wrong tab; so every case starts with the one tab.
  const run_case = (name, body, ...rest) => run_case_of_harness(name, async () => {
    await close_others();
    return body();
  }, ...rest);
  const bar_state = () => chrome(`(async () => { const bar = ${W}.gURLBar; return { focused: bar.focused, value: bar.value }; })()`);
  // Where the focus is once the panel closed: on the page of the selected tab, not in the browser UI.
  const page_has_focus = () => chrome(`(async () => { const b = ${W}.gBrowser.selectedBrowser; return Services.focus.focusedElement === b || b.contentDocument?.hasFocus?.() === true; })()`);
  const closes = (what) => poll_until(`${what} to close the panel`, async () => (await panel.state()).state === "none", { timeout_ms: 5000 });
  // Escape first closes the completion list, then the line, as on a web page.
  const panel_open = async () => (await panel.state()).state !== "none";
  const escape_until_closed = () => panel.escape_to_close("Escape", panel_open);
  const escape_from_normal_mode = () => panel.escape_to_close("Escape from VIM [N]", panel_open, { in_normal_mode: true });
  // A case that failed with the panel open must not leave it holding the focus for the next case.
  const close_panel = () => chrome(`(async () => { for (const w of Services.wm.getEnumerator("navigator:browser")) w.document.getElementById("desertfox-cmdline-panel")?.hidePopup?.(); })()`);
  // A cleanup step that opens the command line. Its error names the step and shows where the key went.
  const on_teardown_with_line = (step, body) => on_teardown(() => body().catch(async (error) => {
    throw new Error(`${step}: ${error.message} ${await steps.cmdline_failure_state(panel.state)}`, { cause: error });
  }));
  async function prefs_with_tab_after() {
    await close_panel();
    await home("bmp_home");
    await open_tab("about:preferences");
    await open_tab("about:robots");
    await chrome(`(async () => { const w = ${W}; w.gBrowser.selectedTab = w.gBrowser.tabs[1]; })()`);
    await focus_page();
  }

  await setup("turn the module on", () => steps.turn_on_module());


  await run_case("on about:preferences : opens DesertFox's own line with its principal, and tab.next with Enter switches the tab and closes it", async () => {
    await prefs_with_tab_after();
    await press_keys(":");
    const shown = await panel.wait_open(": on about:preferences");
    expect(shown.remote_type === "extension" && shown.system === false && shown.addon === EXTENSION_ID, `the panel page runs as ${JSON.stringify(shown)}`);
    const first_height = shown.height;
    await steps.watch_switches();
    // The panel follows the list: a word with no rows leaves the line alone, and the list comes back with the next word.
    await press_keys("qqqq");
    await poll_until("the panel to shrink to the line", async () => (await panel.state()).height < first_height);
    await press_keys("-k", "BackSpace", "-k", "BackSpace", "-k", "BackSpace", "-k", "BackSpace");
    await panel.line_holds("");
    await press_keys("tab.next");
    await panel.line_holds("tab.next");
    await press_keys("-k", "Return");
    await poll_until("Enter to switch the tab", async () => (await steps.switch_count()) === 1, { timeout_ms: 5000 });
    await closes("Enter");
    expect((await chrome(`(async () => ${W}.gBrowser.selectedBrowser.currentURI.spec)()`)) === "about:robots", "tab.next went elsewhere");
    await close_others();
  });

  // Firefox draws its own frame (border, padding, corners, shadow) on the panel's content part unless the module clears it, and it shows as a second frame behind the page's. Set DESERTFOX_SHOT_DIR to save a shot.
  await run_case("the panel shows no frame of Firefox's own: its content part has no border, padding, corners or shadow and the page fills it", async () => {
    await prefs_with_tab_after();
    await press_keys(":");
    await panel.wait_open(":");
    const frame = await chrome(`(async () => {
      const w = ${W};
      const panel = w.document.getElementById("desertfox-cmdline-panel");
      const content = panel.shadowRoot?.querySelector('[part="content"]');
      if (!content) return null;
      const style = w.getComputedStyle(content);
      const box = content.getBoundingClientRect();
      const inner = panel.querySelector("browser").getBoundingClientRect();
      const page = w.gBrowser.selectedBrowser;
      const line = panel.querySelector("browser");
      // Screen coordinates, since the panel is a window of its own: the line stands exactly under the page's width and bottom.
      const aligned = [line.screenX - page.screenX, line.screenX + line.getBoundingClientRect().width - (page.screenX + page.getBoundingClientRect().width), line.screenY + line.getBoundingClientRect().height - (page.screenY + page.getBoundingClientRect().height)].map(Math.round);
      return { aligned, border: style.borderTopStyle + " " + style.borderTopWidth, padding: style.paddingTop + " " + style.paddingLeft, radius: style.borderTopLeftRadius, shadow: style.boxShadow, inset: [inner.left - box.left, inner.top - box.top, box.right - inner.right, box.bottom - inner.bottom].map(Math.round) };
    })()`);
    if (process.env.DESERTFOX_SHOT_DIR) {
      await sleep(1000);
      await take_shot(`${process.env.DESERTFOX_SHOT_DIR}/cmdline_panel_frame.png`);
    }
    expect(frame !== null, "the panel has no content part");
    expect(frame.border.startsWith("none") && frame.padding === "0px 0px" && frame.radius === "0px" && frame.shadow === "none" && frame.inset.every((each) => each === 0) && frame.aligned.every((each) => Math.abs(each) <= 1), `the panel keeps a frame of Firefox's: ${JSON.stringify(frame)}`);
    await escape_until_closed();
    await close_others();
  });

  // The panel's box against the page's, in screen coordinates (the panel is a window of its own), and the place the line's page drew for.
  const panel_box = () =>
    chrome(`(async () => {
      const w = ${W};
      const line = w.document.getElementById("desertfox-cmdline-panel").querySelector("browser");
      const page = w.gBrowser.selectedBrowser;
      const rect = line.getBoundingClientRect();
      const page_rect = page.getBoundingClientRect();
      return { top: line.screenY - page.screenY, bottom: line.screenY + rect.height - (page.screenY + page_rect.height), left: line.screenX - page.screenX, right: line.screenX + rect.width - (page.screenX + page_rect.width), width: rect.width, page_width: page_rect.width, page_height: page_rect.height };
    })()`);
  const drawn_place = () => panel.in_panel(`(win) => ({ placement: win.document.body.dataset.placement ?? null, placed: win.document.body.dataset.placed !== undefined, opacity: win.getComputedStyle(win.document.querySelector(".desertfox-cmdline")).opacity })`);
  const near = (value, expected, what) => expect(Math.abs(value - expected) <= 2, `${what}: ${value}, expected ${expected}`);
  const set_theme = async (setting, value) => {
    await run_line(`:set -t ${setting} ${value}`);
    await poll_until(`the stored ${setting} to read ${value}`, async () => (await in_background(`browser.storage.local.get("desertfox_theme").then((stored) => (${JSON.stringify(setting)} === "ui_style" ? stored.desertfox_theme?.ui_style?.name : stored.desertfox_theme?.cmdline_position) ?? "style")`)) === value);
  };

  for (const position of ["top", "center", "bottom"]) {
    await run_case(`with cmdline_position ${position} the panel over about:preferences sits at the ${position}, draws for it, and a find line stays at the bottom`, async () => {
      on_teardown_with_line(`cmdline_position back from ${position}`, async () => {
        await close_panel();
        await set_theme("cmdline_position", "style");
      });
      await close_panel();
      await home("bmp_place");
      await set_theme("cmdline_position", position);
      await open_tab("about:preferences");
      await focus_page();
      await press_keys(":");
      await panel.wait_open(`: with ${position}`);
      const box = await panel_box();
      const drawn = await drawn_place();
      if (position === "bottom") near(box.bottom, 0, "the line's bottom edge against the page's");
      else near(box.top, position === "top" ? 0 : box.page_height * 0.2, "the line's top edge against the page's");
      if (position === "center") {
        near(box.width, Math.min(720, box.page_width * 0.92), "the card's width");
        near(box.left, (box.page_width - box.width) / 2, "the card's left edge");
      } else near(box.width, box.page_width, "the line's width");
      expect(drawn.placement === position && drawn.placed && drawn.opacity === "1", `the line's page drew ${JSON.stringify(drawn)}`);
      await escape_until_closed();
      await focus_page();
      await press_keys("/");
      await panel.wait_open("/ with the place set");
      const found = await panel_box();
      near(found.bottom, 0, "the find line's bottom edge against the page's");
      near(found.width, found.page_width, "the find line's width");
      expect((await drawn_place()).placement === "bottom", "the find line's page drew for another place");
      await escape_until_closed();
      await close_others();
    });
  }

  // DESERTFOX_SHOT_DIR set saves the panel at each place in each style, over about:preferences.
  if (process.env.DESERTFOX_SHOT_DIR) {
    for (const style of ["reticle", "neovim", "terminal", "modern"]) {
      for (const position of ["top", "center", "bottom"]) {
        await run_case(`screenshot of the panel at the ${position} in the ${style} style`, async () => {
          on_teardown_with_line(`cmdline_position back from ${position} and ui_style back from ${style}`, async () => {
            await close_panel();
            await set_theme("cmdline_position", "style");
            await set_theme("ui_style", "reticle");
          });
          await close_panel();
          await home("bmp_shot");
          await set_theme("ui_style", style);
          await set_theme("cmdline_position", position);
          await open_tab("about:preferences");
          await focus_page();
          await press_keys(":");
          await panel.wait_open(`: ${style} ${position}`);
          await panel.type_in_line("tab.");
          await sleep(800);
          await take_shot(`${process.env.DESERTFOX_SHOT_DIR}/cmdline_panel_${style}_${position}.png`);
          await escape_until_closed();
          await close_others();
        });
      }
    }
  }

  await run_case("Escape closes the panel and the focus goes back to about:preferences", async () => {
    await prefs_with_tab_after();
    await press_keys(":");
    await panel.wait_open(":");
    await escape_until_closed();
    await poll_until("the focus to return to the page", page_has_focus);
    expect(!(await bar_state()).focused, "the focus went to the address bar");
    // The keys work again at once.
    await steps.switches_one("J after the panel closed");
    await close_others();
  });

  const label = () => panel.in_panel(`(win) => win.document.querySelector("#vim")?.textContent`);
  const wait_label = (expected) => poll_until(`the panel label ${expected}`, async () => (await label()) === expected, { timeout_ms: 8000 }).catch(async (error) => {
    throw new Error(`${error.message}: it shows ${JSON.stringify(await label())}`, { cause: error });
  });
  const set_vim_on_escape = async (on) => {
    await press_keys(":");
    await panel.wait_open(":set");
    await panel.type_in_line(`set -t vim_on_escape ${on}`);
    await press_keys("-k", "Return");
    await closes("the set command");
  };

  await run_case("Alt+N in the panel enters VIM [N], the edits land and the panel closes on Escape with the focus back on the page", async () => {
    await prefs_with_tab_after();
    await press_keys(":");
    await panel.wait_open(": on about:preferences");
    await panel.type_in_line("wrong tab.next");
    await press_keys(...ALT("n"));
    await wait_label("VIM [N]");
    await press_keys("0", "d", "w");
    await panel.line_holds("tab.next");
    expect((await panel.state()).state === "open", "the panel closed while vim mode edited");
    await escape_from_normal_mode();
    await poll_until("the focus to return to the page", page_has_focus);
    await close_others();
  });

  await run_case("a yank and a put in the panel go through the register store, which the panel's page reaches with no tab of its own", async () => {
    await prefs_with_tab_after();
    await press_keys(":");
    await panel.wait_open(": on about:preferences");
    await panel.type_in_line("abc");
    await press_keys(...ALT("n"));
    await wait_label("VIM [N]");
    await press_keys("0", "y", "l", "$", "p");
    await panel.line_holds("abca");
    await escape_from_normal_mode();
    await close_others();
  });

  await run_case("with vim_on_escape on, Escape in the panel enters VIM [N] and keeps the panel, and the second Escape closes it", async () => {
    on_teardown_with_line("vim_on_escape back to false", async () => {
      await close_panel();
      await close_others();
      await focus_page();
      await run_line(":set -t vim_on_escape false", {});
    });
    await prefs_with_tab_after();
    await set_vim_on_escape("true");
    await press_keys(":");
    await panel.wait_open(": with vim_on_escape");
    await panel.type_in_line("tab.next");
    await press_keys("-k", "Escape");
    await wait_label("VIM [N]");
    expect((await panel.state()).state === "open", "the first Escape closed the panel");
    await escape_from_normal_mode();
    await poll_until("the focus to return to the page", page_has_focus);
    // The panel opened again starts as a fresh line: VIM [I], and Escape works the same.
    await press_keys(":");
    await panel.wait_open(": again");
    await wait_label("VIM [I]");
    await press_keys("-k", "Escape");
    await wait_label("VIM [N]");
    await escape_from_normal_mode();
    await set_vim_on_escape("false");
    await close_others();
  });

  await run_case("with vim_on_escape off, the first Escape in the panel still closes it once the list is closed, and an Escape on a panel that has not let keys through closes it too", async () => {
    await prefs_with_tab_after();
    await press_keys(":");
    await panel.wait_open(": plain");
    await escape_until_closed();
    await poll_until("the focus to return to the page", page_has_focus);
    // Before the page says its line started, the panel has no `ignorekeys` and Firefox closes it on Escape. The attribute is taken off a started panel, so the state is the same every run.
    await press_keys(":");
    await panel.wait_open(": early Escape");
    await panel.line_started("early Escape");
    await chrome(`(async () => ${W}.document.getElementById("desertfox-cmdline-panel").removeAttribute("ignorekeys"))()`);
    await press_keys("-k", "Escape");
    await closes("an Escape on a panel that has not let keys through");
    await close_others();
  });

  await run_case("the module's keys do not fire inside the panel: J, xx and gt are typed into the line", async () => {
    await prefs_with_tab_after();
    const tabs = await tab_count();
    await press_keys(":");
    await panel.wait_open(":");
    await steps.watch_switches();
    await press_keys("Jxxgt");
    await panel.line_holds("Jxxgt");
    await sleep(NO_EFFECT_MS);
    expect((await steps.switch_count()) === 0 && (await tab_count()) === tabs, "a module key ran while the panel had the focus");
    await escape_until_closed();
    await close_others();
  });

  // No probe key here: the second key goes out in the same press as `:`, while the panel is still on its way.
  await run_case("keys typed right after : wait for the line: :u reopens no tab and :xx closes none", async () => {
    await prefs_with_tab_after();
    // A closed tab for u to reopen.
    await chrome(`(async () => { const w = ${W}; w.gBrowser.removeTab(w.gBrowser.tabs[2], { animate: false }); w.gBrowser.selectedTab = w.gBrowser.tabs[1]; })()`);
    await poll_until("about:robots to close", async () => (await tab_count()) === 2);
    await focus_page();
    for (const typed of [":u", ":xx"]) {
      await press_keys(typed);
      // A key that ran on the page reopens or closes a tab, and the panel then closes or never opens.
      await poll_until(`${typed} to open the panel or change the tabs`, async () => (await tab_count()) !== 2 || (await panel.state()).state === "open", { timeout_ms: 8000 });
      await sleep(NO_EFFECT_MS);
      const tabs = await tab_count();
      expect(tabs === 2, `${typed} ran a key on the page under the line: ${tabs} tabs, not 2`);
      await escape_until_closed();
      await focus_page();
    }
    await close_others();
  });

  // 60 ms between keys is fast typing, and each opening loads a new page that takes no key for its first 100 ms or more. No wait between the opening key and the rest: that gap is what the case is about.
  const TYPING_PACE_MS = 60;
  const paced = (...keys) => keys.flatMap((key) => ["-s", String(TYPING_PACE_MS), ...[key].flat()]);
  await run_case("letters typed 60 ms apart right after tM all reach the line, in order", async () => {
    await prefs_with_tab_after();
    for (let round = 0; round < 3; round++) {
      await press_keys("tM", ...paced(..."abcdefghijklmnop"));
      await panel.line_holds("tab.move --offset=abcdefghijklmnop");
      await close_panel();
      await closes("the round's end");
      await focus_page();
    }
    await close_others();
  });

  await run_case("a : command typed 60 ms apart with a Backspace in it and ended with Enter runs once", async () => {
    await prefs_with_tab_after();
    await steps.watch_switches();
    await press_keys(":", ...paced(..."tab.nexx", ["-k", "BackSpace"], "t", ["-k", "Return"]));
    await poll_until("the command to switch the tab", async () => (await steps.switch_count()) === 1, { timeout_ms: 5000 });
    await closes("Enter");
    await sleep(NO_EFFECT_MS);
    expect((await steps.switch_count()) === 1, "the command ran more than once");
    expect((await chrome(`(async () => ${W}.gBrowser.selectedBrowser.currentURI.spec)()`)) === "about:robots", "tab.next went elsewhere");
    await close_others();
  });

  // At these paces the Escape comes before the panel exists on some rounds and after it on others.
  await run_case(": Escape : and letters typed fast open one line with the letters, and : Escape alone opens none", async () => {
    await prefs_with_tab_after();
    await steps.watch_switches();
    for (const pace of [10, 20, 40, 60]) {
      const fast = (...keys) => keys.flatMap((key) => ["-s", String(pace), ...[key].flat()]);
      await press_keys(":", ...fast(["-k", "Escape"], ":", ..."abcdefgh"));
      try {
        await panel.line_holds("abcdefgh");
      } catch (error) {
        throw new Error(`${pace} ms apart: ${error.message}, address bar ${JSON.stringify(await bar_state())}`, { cause: error });
      }
      expect((await bar_state()).focused === false, `${pace} ms apart: the address bar took the focus`);
      await close_panel();
      await closes("the round's end");
      await focus_page();
      await press_keys(":", ...fast(["-k", "Escape"]));
      await sleep(NO_EFFECT_MS);
      expect(!(await panel_open()), `${pace} ms apart: : Escape left a line open`);
    }
    // The keys are the page's again.
    await press_keys("J");
    await poll_until("J to switch the tab", async () => (await steps.switch_count()) === 1, { timeout_ms: 5000 });
    await close_others();
  });

  await run_case("w1 on about:preferences switches the window's workspace", async () => {
    const shown_workspace = () =>
      in_background(`(async () => {
        const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
        const names = (await browser.storage.local.get("desertfox_workspaces")).desertfox_workspaces?.workspaces ?? [];
        const id = await browser.sessions.getWindowValue(tab.windowId, "workspace_active");
        return names.find((entry) => entry.id === id)?.name ?? null;
      })()`);
    // Also run when the case fails, so the next case does not start in workspace b with hidden tabs.
    const reset_workspaces = () =>
      in_background(`(async () => {
        const tabs = await browser.tabs.query({});
        const hidden = tabs.filter((tab) => tab.hidden).map((tab) => tab.id);
        if (hidden.length > 0) await browser.tabs.show(hidden);
        for (const tab of tabs) await browser.sessions.removeTabValue(tab.id, "workspace");
        for (const window of await browser.windows.getAll()) for (const value of ["workspace_active", "workspace_previous", "workspace_left_at"]) await browser.sessions.removeWindowValue(window.id, value);
        await browser.storage.local.remove("desertfox_workspaces");
        await browser.storage.session.remove("desertfox_workspace_seen");
      })()`);
    on_teardown(reset_workspaces);
    try {
      await close_panel();
      await home("bmp_ws");
      await run_line(":workspace.new b");
      // The module has answered Firefox's hidden tabs notice, so no panel waits for a click.
      await poll_until("workspace b to show", async () => (await shown_workspace()) === "b");
      // The stored value comes before the tab (so a crash between the two heals), so wait for what the user sees: the new tab on top.
      await poll_until("the tab of workspace b", async () => (await selected_spec()).endsWith("/newtab.html"), { timeout_ms: 8000 });
      await open_tab("about:preferences");
      await focus_page();
      await press_keys("w1");
      await poll_until("w1 to show workspace 1 from about:preferences", async () => (await shown_workspace()) === "1", { timeout_ms: 8000 });
      await poll_until("the page of workspace 1", async () => (await selected_spec()).includes("bmp_ws"), { timeout_ms: 8000 });
      await press_keys("wl");
      await poll_until("wl to go back to workspace b from about:preferences", async () => (await shown_workspace()) === "b", { timeout_ms: 8000 });
      await poll_until("about:preferences again", async () => (await selected_spec()) === "about:preferences", { timeout_ms: 8000 });
      await press_keys("ws");
      await panel.wait_open("ws");
      await poll_until("the line to start with workspace.number", async () => (await panel.line_text())?.startsWith("workspace.number ") === true);
      await escape_until_closed();
    } finally {
      await reset_workspaces();
    }
    await close_others();
  });

  await run_case("tM opens the panel with tab.move --offset= typed in, and sh with heading typed in", async () => {
    await prefs_with_tab_after();
    await press_keys("tM");
    await panel.wait_open("tM");
    await poll_until("the line to start with tab.move --offset=", async () => (await panel.line_text())?.startsWith("tab.move --offset=") === true);
    await escape_until_closed();
    // The heading list comes from the module's page keys frame script (p54_browser_module_page_keys lists it and picks from it).
    await press_keys("sh");
    await panel.wait_open("sh");
    await poll_until("the line to start with heading", async () => (await panel.line_text())?.startsWith("heading ") === true);
    await escape_until_closed();
    await close_others();
  });

  // The panel's own `search` reads @selection from the tab the line opened over, which has no content script. The query goes into a new tab's address.
  const search_tab_address = (word) => chrome(`(async () => { const w = ${W}; return w.gBrowser.tabs.map((tab) => [tab.linkedBrowser.currentURI.spec, tab.linkedBrowser.userTypedValue ?? ""].join(" ")).filter((text) => text.includes(${JSON.stringify(word)})).length; })()`);
  // The parent-process page's own window, as the module reads it: `contentWindow` of the selected browser.
  const in_preferences = (body) =>
    chrome(`(async () => { const b = ${W}.gBrowser.selectedBrowser; const win = b.contentWindow; if (!win) return { problem: JSON.stringify({ remote: b.isRemoteBrowser, spec: b.currentURI.spec }) }; const doc = win.document; ${body} })()`);

  await run_case("a bare :search typed in the panel searches the text selected on about:preferences", async () => {
    await prefs_with_tab_after();
    const picked = await in_preferences(`
      const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const word = /[A-Za-z]{5,}/.exec(node.textContent)?.[0];
        if (!word || !node.parentElement?.checkVisibility?.()) continue;
        const range = doc.createRange();
        range.selectNodeContents(node);
        win.getSelection().removeAllRanges();
        win.getSelection().addRange(range);
        return { word };
      }
      return { problem: "no text on the page" };`);
    expect(picked.word?.length > 0, `nothing was selected on about:preferences: ${picked.problem}`);
    const word = picked.word;
    await press_keys(":");
    await panel.wait_open(":");
    await press_keys("search");
    await panel.line_holds("search");
    await press_keys("-k", "Return");
    await poll_until("the search to open a tab whose address holds the selected text", async () => (await search_tab_address(encodeURIComponent(word))) > 0, { timeout_ms: 10000 });
    await close_others();
  });

  // A page in a content process: about:neterror runs in the web process, and no content script runs there, so the frame script of desertfox-selection.js answers.
  await run_case("a bare :search typed in the panel searches the text selected on an error page in a content process", async () => {
    on_teardown(close_others);
    await close_panel();
    await home("bmp_home");
    const probe = create_http_server();
    const closed_port = await new Promise((resolve) => probe.listen(0, "127.0.0.1", () => resolve(probe.address().port)));
    await new Promise((resolve) => probe.close(resolve));
    await open_tab(`http://127.0.0.1:${closed_port}/`, { loaded: (spec) => spec.includes(String(closed_port)) });
    await poll_until("the error page", () => in_selected_page(`(win) => win.document.documentURI.startsWith("about:neterror")`));
    // The error page keeps its text in the open shadow root of net-error-card. The code has no comment: it travels as one line.
    const pick_text = () => in_selected_page(`(win) => {
      const doc = win.document;
      const root = doc.querySelector("net-error-card")?.shadowRoot ?? doc.body;
      const walker = doc.createTreeWalker(root, win.NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const word = /[A-Za-z]{5,}/.exec(node.textContent)?.[0];
        if (!word || !node.parentElement?.checkVisibility?.()) continue;
        const range = doc.createRange();
        range.selectNodeContents(node);
        win.getSelection().removeAllRanges();
        win.getSelection().addRange(range);
        return JSON.stringify({ word: win.getSelection().toString().match(/[A-Za-z]{5,}/)?.[0] ?? word });
      }
      return JSON.stringify({ problem: "no text on the page" });
    }`);
    // The address comes before the card's text.
    let picked;
    try {
      await poll_until("the error page to hold text", async () => {
        const picked_json = await pick_text();
        picked = typeof picked_json === "string" ? JSON.parse(picked_json) : { problem: `unexpected result ${JSON.stringify(picked_json)}` };
        return picked.word?.length > 0;
      });
    } catch (error) {
      throw new Error(`${error.message} (last read ${JSON.stringify(picked)})`, { cause: error });
    }
    // Count the frame script's replies from the chrome side, so the case passes only when that path answered.
    await chrome(`(async () => { const core = Services.desertfox_key_test_selection ??= { replies: 0 }; core.replies = 0; core.listener ??= () => core.replies++; Services.mm.addMessageListener("desertfox-browser-module:selection-text", core.listener); })()`);
    on_teardown(() => chrome(`(async () => { const spy = Services.desertfox_key_test_selection; if (spy) Services.mm.removeMessageListener("desertfox-browser-module:selection-text", spy.listener); })()`));
    expect(picked.word?.length > 0, `nothing was selected on the error page: ${picked.problem}`);
    await focus_page();
    await press_keys(":");
    await panel.wait_open(":");
    await press_keys("search");
    await panel.line_holds("search");
    await press_keys("-k", "Return");
    await poll_until("the search to open a tab whose address holds the selected text", async () => (await search_tab_address(encodeURIComponent(picked.word))) > 0, { timeout_ms: 10000 });
    expect((await chrome(`(async () => Services.desertfox_key_test_selection.replies)()`)) > 0, "the frame script of the selection feature answered");
    await close_others();
  });

  // Only a request that no page sent opens such an address, so this shows that the panel's line keeps its trust.
  await run_case("the address of DesertFox's own help page typed in the panel opens it", async () => {
    await prefs_with_tab_after();
    const help_url = await chrome(`(async () => WebExtensionPolicy.getByID("${EXTENSION_ID}").getURL("home.html"))()`);
    await press_keys(":");
    await panel.wait_open(":");
    const line = `open ${help_url}`;
    await press_keys(line);
    await panel.line_holds(line);
    await press_keys("-k", "Return");
    await poll_until("the help page to show", async () => (await chrome(`(async () => ${W}.gBrowser.tabs.map((tab) => tab.linkedBrowser.currentURI.spec))()`)).some((spec) => spec.startsWith(help_url)), { timeout_ms: 8000 });
    await closes("Enter");
    await close_others();
  });

  await run_case("in a private window with private access the panel opens a private line", async () => {
    const private_access = () => chrome(`(async () => WebExtensionPolicy.getByID("${EXTENSION_ID}").privateBrowsingAllowed)()`);
    const set_private_access = (allowed) =>
      chrome(`(async () => {
        const { ExtensionPermissions } = ChromeUtils.importESModule("resource://gre/modules/ExtensionPermissions.sys.mjs");
        const { extension } = WebExtensionPolicy.getByID("${EXTENSION_ID}");
        const change = { permissions: ["internal:privateBrowsingAllowed"], origins: [] };
        await (${allowed} ? ExtensionPermissions.add("${EXTENSION_ID}", change, extension) : ExtensionPermissions.remove("${EXTENSION_ID}", change, extension));
      })()`);
    const access_before = await private_access();
    on_teardown(() => set_private_access(access_before));
    on_teardown(close_private_windows);
    await set_private_access(true);
    await poll_until("DesertFox to gain private window access", async () => (await private_access()) === true);
    await chrome(`(async () => {
      const w = Services.wm.getMostRecentWindow("navigator:browser").OpenBrowserWindow({ private: true });
      await new Promise((resolve) => Services.obs.addObserver(function seen(subject) { if (subject === w) { Services.obs.removeObserver(seen, "browser-delayed-startup-finished"); resolve(); } }, "browser-delayed-startup-finished"));
    })()`);
    await poll_until("the private window to show about:privatebrowsing", async () => (await chrome(`(async () => ${W}.gBrowser.selectedBrowser.currentURI.spec)()`)) === "about:privatebrowsing", { timeout_ms: 10000 });
    await focus_page();
    await press_keys(":");
    const shown = await panel.wait_open(": in a private window");
    expect(shown.private_id === 1 && shown.system === false, `the private window's panel runs as ${JSON.stringify(shown)}`);
    await press_keys("tab.");
    await panel.line_holds("tab.");
    await escape_until_closed();
    await close_private_windows();
  });

  await run_case("closing the tab under the panel closes it", async () => {
    await close_panel();
    await home("bmp_last");
    await open_tab("about:support");
    await focus_page();
    await press_keys(":");
    await panel.wait_open(": on about:support");
    await close_selected_tab();
    await closes("closing the tab");
  });

  // Registered last, so it runs first in the cleanup. One trace serves every step: a call to Firefox between two steps would change the timing that a failure depends on.
  on_teardown(() => steps.trace_keys());
}
