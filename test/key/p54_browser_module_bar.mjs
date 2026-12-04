// The status bar the browser module draws under the page area: it shows the mode, the half-typed keys and the scroll place of a locked page, it takes the corner badge's place, and it leaves with its setting.
// Set DESERTFOX_SHOT_DIR to also save screenshots of the bar.
import { createServer } from "node:http";
import { ALT } from "./harness.mjs";
import { module_steps } from "./browser_module_steps.mjs";

export const areas = ["ui", "keys"];

const HELLO_KEY = "desertfox_browser_module_hello";
// Whether a hello says that a part runs: the module writes it, and the part is not in `off`.
const says_part = (hello, part) => hello?.v !== undefined && !(hello.off ?? []).includes(part);
const W = `Services.wm.getMostRecentWindow("navigator:browser")`;

export async function run_cases(context) {
  const { run_case: run_bare_case, setup, expect, poll_until, press_keys, on_teardown, run_line, close_cmdline, take_shot, sleep } = context;
  const steps = module_steps(context);
  const { chrome, close_private_windows, session_value, open_tab, focus_page, close_selected_tab, home, in_selected_page } = steps;
  // The command line opens from the page, and a case that failed with the line open would leave it open for every case behind. So each case closes it when it ends, pass or fail.
  const run_case = (name, body) =>
    run_bare_case(name, async () => {
      try {
        await body();
      } finally {
        await close_cmdline().catch(() => {});
      }
    });
  // Puts the focus on the page, then runs the line: the line takes keys only from a focused page.
  const line = async (text) => {
    await focus_page();
    await run_line(text);
  };
  const shot_dir = process.env.DESERTFOX_SHOT_DIR;
  const shot = async (name) => {
    if (!shot_dir) return;
    await sleep(300);
    await take_shot(`${shot_dir}/bar-${name}.png`);
  };
  // What the bar shows in the newest window, or null while it is hidden or absent.
  const bar_now = () =>
    chrome(`(async () => {
      const bar = ${W}.document.getElementById("desertfox-statusbar");
      if (!bar || !bar.hasAttribute("data-on")) return null;
      const side = (name) => [...bar.querySelector(".dfx-" + name).children].map((node) => node.textContent);
      return { left: side("left"), right: side("right"), height: ${W}.document.documentElement.style.getPropertyValue("--desertfox-statusbar-height") };
    })()`);
  const left_is = (first) => async () => (await bar_now())?.left[0] === first;
  // The corner badge lives in the page. The key-test build marks its host.
  const badge_present = () => in_selected_page(`(win) => !!win.document.querySelector("[data-desertfox-mode]")`);

  await setup("turn the module on", () => steps.turn_on_module());
  on_teardown(async () => {
    await steps.wait_main_window_focus();
    await line(":unset browser_bar");
  });
  await line(":set browser_bar true");

  await run_case("the bar says in the hello that it is built, and shows NORMAL on a DesertFox page", async () => {
    await home("bm_bar");
    await poll_until("the statusbar part on in the hello", async () => says_part(await session_value(HELLO_KEY), "statusbar"));
    await poll_until("the bar to show NORMAL", left_is("NORMAL"), { timeout_ms: 8000 });
    const bar = await bar_now();
    expect(parseFloat(bar.height) > 0, `the height token is ${bar.height}`);
    expect(bar.right.some((text) => /^\[\d+\/\d+\]$/.test(text)), `the tab place is missing: ${bar.right}`);
    await shot("normal");
  });

  await run_case("the bar follows insert mode and shows a half-typed key, and the corner badge is gone", async () => {
    await focus_page();
    await press_keys("i");
    await poll_until("INSERT in the bar", left_is("INSERT"));
    await shot("insert");
    await press_keys("-k", "Escape");
    await poll_until("NORMAL again", left_is("NORMAL"));
    await press_keys("g");
    await poll_until("the pending g in the bar", async () => (await bar_now())?.left.includes("g"));
    await shot("pending");
    await press_keys("-k", "Escape");
    await poll_until("the pending keys to clear", async () => !(await bar_now())?.left.includes("g"));
    expect(!(await badge_present()), "the corner badge is still on the page while the bar is up");
  });

  await run_case("a locked page shows its scroll place, which moves with j", async () => {
    await open_tab("about:support");
    await focus_page();
    await poll_until("Top in the bar", async () => (await bar_now())?.right.includes("Top"), { timeout_ms: 8000 });
    await press_keys("j");
    await poll_until("a percent in the bar", async () => (await bar_now())?.right.some((text) => /^\d+%$/.test(text)));
    await shot("locked-scroll");
    await close_selected_tab();
  });

  await run_case("the JSON viewer shows its scroll place in the bar", async () => {
    const server = createServer((_request, response) => response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(Object.fromEntries(Array.from({ length: 400 }, (_, index) => [`row_${index}`, index])))));
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    on_teardown(() => new Promise((resolve) => server.close(resolve)));
    await open_tab(`http://127.0.0.1:${server.address().port}/data.json`);
    await poll_until("Top in the bar on the JSON viewer", async () => (await bar_now())?.right.includes("Top"), { timeout_ms: 8000 });
    // The JSON panel to its end, then another viewer tab by a click from a sandbox with the page's own principal, which is untrusted like DesertFox's own hint click. in_selected_page runs with the system principal, so a click from it would be trusted. The bar then shows the other panel's place.
    await in_selected_page(`(win) => { const panel = win.document.querySelector(".jsonPanelBox .panelContent"); panel.scrollTop = panel.scrollHeight; return true; }`);
    await poll_until("Bot in the bar after the JSON panel scrolled", async () => (await bar_now())?.right.includes("Bot"), { timeout_ms: 8000 });
    await in_selected_page(`(win) => { const sandbox = Components.utils.Sandbox(win.document.nodePrincipal, { sandboxPrototype: win, wantXrays: false }); Components.utils.evalInSandbox('[...document.querySelectorAll(".tabs-menu a, .tabs a")].find((link) => /raw data/i.test(link.textContent)).click()', sandbox); return true; }`);
    await poll_until("the Raw Data panel's place (All or Top, not Bot) in the bar", async () => {
      const right = (await bar_now())?.right ?? [];
      return right.includes("All") || right.includes("Top");
    }, { timeout_ms: 8000 });
    await close_selected_tab();
  });

  await run_case("<A-o> on a DesertFox page shows the return mode in parentheses until its command runs", async () => {
    await focus_page();
    await press_keys(...ALT("o"));
    await poll_until("(NORMAL) in the bar while <A-o> waits", left_is("(NORMAL)"), { timeout_ms: 5000 });
    await press_keys("j");
    await poll_until("NORMAL once the command ran", left_is("NORMAL"));
    await press_keys("i");
    await poll_until("INSERT in the bar", left_is("INSERT"));
    await press_keys(...ALT("o"));
    await poll_until("(INSERT) in the bar while <A-o> waits", left_is("(INSERT)"), { timeout_ms: 5000 });
    await press_keys("-k", "Escape");
    await poll_until("INSERT after the wait was cancelled", left_is("INSERT"));
    await press_keys("-k", "Escape");
    await poll_until("NORMAL after Escape", left_is("NORMAL"));
  });

  await run_case("the bar shows INSERT while a locked page's field has the focus, NORMAL after Escape, and NORMAL on a DesertFox page", async () => {
    await open_tab("about:preferences");
    await poll_until("INSERT in the bar with the search box focused", left_is("INSERT"), { timeout_ms: 8000 });
    await press_keys("-k", "Escape");
    await poll_until("NORMAL after Escape", left_is("NORMAL"));
    await close_selected_tab();
    await poll_until("NORMAL on the DesertFox page", left_is("NORMAL"));
  });

  await run_case("turning the setting off removes the bar and brings the corner badge back", async () => {
    await line(":set browser_bar false");
    await poll_until("the bar to hide", async () => (await bar_now()) === null);
    expect((await chrome(`(async () => ${W}.document.documentElement.style.getPropertyValue("--desertfox-statusbar-height"))()`)) === "0px", "the height token stays up");
    await poll_until("the corner badge", badge_present, { timeout_ms: 8000 });
    await line(":set browser_bar true");
    await poll_until("the bar again", left_is("NORMAL"), { timeout_ms: 8000 });
    await poll_until("the badge to leave", async () => !(await badge_present()));
  });

  await run_case("the mode is colored text with dashes by default and a colored box with browser_bar_mode_style badge, and its text is the same", async () => {
    on_teardown(() => line(":unset browser_bar_mode_style"));
    // The ::before content is the dash text of the text style, and the computed background is the box of the badge.
    const mode_look = () =>
      chrome(`(async () => {
        const bar = ${W}.document.getElementById("desertfox-statusbar");
        const mode = bar && bar.querySelector(".dfx-mode");
        if (!mode) return null;
        const style = ${W}.getComputedStyle(mode);
        return { text: mode.textContent, before: ${W}.getComputedStyle(mode, "::before").content, box: style.backgroundColor, style: bar.getAttribute("data-mode-style") };
      })()`);
    const look_is = (style) => async () => {
      const look = await mode_look();
      return look?.style === style && look.text === "NORMAL";
    };
    await line(":unset browser_bar_mode_style");
    await poll_until("the text style", look_is("text"), { timeout_ms: 8000 });
    const text = await mode_look();
    expect(text.text === "NORMAL" && text.before === '"-- "' && text.box === "rgba(0, 0, 0, 0)", `the text style looks like ${JSON.stringify(text)}`);
    await shot("mode-text");
    await line(":set browser_bar_mode_style badge");
    await poll_until("the badge style", look_is("badge"), { timeout_ms: 8000 });
    const badge = await mode_look();
    expect(badge.text === "NORMAL" && badge.before === "none" && badge.box !== "rgba(0, 0, 0, 0)", `the badge style looks like ${JSON.stringify(badge)}`);
    await shot("mode-badge");
    await line(":unset browser_bar_mode_style");
    await poll_until("the text style again", look_is("text"), { timeout_ms: 8000 });
  });

  await run_case("the text style of ignore mode reads at 4.5 against the real bar background", async () => {
    const channels = (text) => {
      const match = /^rgba?\((\d+(?:\.\d+)?),\s*(\d+(?:\.\d+)?),\s*(\d+(?:\.\d+)?)(?:,\s*([\d.]+))?\)$/.exec(text);
      expect(match !== null && (match[4] === undefined || Number(match[4]) === 1), `a color the check cannot read or a translucent one: ${text}`);
      return match.slice(1, 4).map(Number);
    };
    const luminance = (rgb) => {
      const [r, g, b] = rgb.map((channel) => ((channel / 255) <= 0.03928 ? channel / 255 / 12.92 : (((channel / 255) + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    await press_keys("-M", "shift", "-k", "Escape", "-m", "shift");
    await poll_until("IGNORE in the bar", left_is("IGNORE"), { timeout_ms: 8000 });
    const drawn = await chrome(`(async () => {
      const bar = ${W}.document.getElementById("desertfox-statusbar");
      return { ink: ${W}.getComputedStyle(bar.querySelector(".dfx-mode")).color, background: ${W}.getComputedStyle(bar).backgroundColor };
    })()`);
    const [high, low] = [luminance(channels(drawn.ink)), luminance(channels(drawn.background))].sort((a, b) => b - a);
    const ratio = (high + 0.05) / (low + 0.05);
    expect(ratio >= 4.5, `the ignore text ${drawn.ink} on ${drawn.background} has contrast ${ratio.toFixed(2)}`);
    await press_keys("-M", "shift", "-k", "Escape", "-m", "shift");
    await poll_until("NORMAL again", left_is("NORMAL"), { timeout_ms: 8000 });
  });

  await run_case("the bar corner draws one shape for each border setting, with and without TextFox variables", async () => {
    const root_vars = (set) =>
      chrome(`(async () => {
        const root = ${W}.document.documentElement;
        const vars = { "--tf-bg": "#1c1c24", "--tf-border": "#7fa3c9", "--tf-border-width": "2px", "--tf-rounding": "0px" };
        for (const [name, value] of Object.entries(vars)) ${set} ? root.style.setProperty(name, value) : root.style.removeProperty(name);
      })()`);
    on_teardown(() => root_vars(false));
    on_teardown(() => line(":unset browser_bar_border"));
    const corner_is = (corner) => async () =>
      (await chrome(`(async () => ${W}.document.getElementById("desertfox-statusbar").getAttribute("data-corner"))()`)) === corner;
    for (const [textfox, label] of [[false, "plain"], [true, "textfox"]]) {
      await root_vars(textfox);
      for (const border of ["none", "chamfer", "square", "round"]) {
        await line(`:set browser_bar_border ${border}`);
        await poll_until(`the ${border} corner`, corner_is(border), { timeout_ms: 8000 });
        await shot(`corner-${border}-${label}`);
      }
    }
    await root_vars(false);
  });

  // The focus edge: the module marks the window root and the one focused region with `desertfox-focus`.
  const DEVTOOLS = `const { require } = ChromeUtils.importESModule("resource://devtools/shared/loader/Loader.sys.mjs"); const { gDevTools } = require("devtools/client/framework/devtools");`;
  const edge_now = () =>
    chrome(`(async () => {
      const d = ${W}.document;
      const region = d.querySelector("[desertfox-focus]:not(:root)");
      const look = region ? ${W}.getComputedStyle(region) : null;
      return { place: d.documentElement.getAttribute("desertfox-focus"), frame: d.documentElement.hasAttribute("desertfox-focus-frame"), count: d.querySelectorAll("[desertfox-focus]").length, docked: !!${W}.gBrowser.getBrowserContainer(${W}.gBrowser.selectedBrowser)?.querySelector(".devtools-toolbox-iframe"), focused: String(d.commandDispatcher.focusedElement?.localName), region: region ? region.localName + "#" + region.id : null, outline: look && [look.outlineStyle, look.outlineWidth, look.outlineColor].join(" "), border_color: look && look.borderTopColor, bevel: look && look.getPropertyValue("--tf-bevel-line").trim() };
    })()`);
  const edge_is = (place) => async () => (await edge_now()).place === place;
  const sidebar_is_open = () => chrome(`(async () => ${W}.SidebarController.isOpen)()`);
  // Focus moves into the sidebar only once it is open and the window is the active one.
  const open_sidebar_focused = async () => {
    await chrome(`(async () => { await ${W}.SidebarController.show("viewBookmarksSidebar"); })()`);
    await poll_until("the sidebar to open", sidebar_is_open, { timeout_ms: 8000 });
    await poll_until("the window to be active", () => chrome(`(async () => Services.focus.activeWindow === ${W})()`), { timeout_ms: 8000 });
    await chrome(`(async () => ${W}.SidebarController.browser.focus())()`);
  };
  const hide_sidebar = async () => {
    await chrome(`(async () => { const w = ${W}; if (w.SidebarController.isOpen) w.SidebarController.hide(); })()`);
    await poll_until("the sidebar to close", async () => !(await sidebar_is_open()), { timeout_ms: 8000 });
  };
  const focus_selected_page = () => chrome(`(async () => ${W}.gBrowser.selectedBrowser.focus())()`);

  await run_case("the focus edge marks the sidebar and then the page beside it, and both leave when the sidebar closes", async () => {
    on_teardown(hide_sidebar);
    await focus_selected_page();
    await poll_until("no edge on a lone page", edge_is(null));
    await open_sidebar_focused();
    await poll_until("the sidebar edge", edge_is("sidebar"), { timeout_ms: 8000 });
    const sidebar = await edge_now();
    expect(sidebar.count === 2 && sidebar.region === "vbox#sidebar-box" && /^solid /.test(sidebar.outline), `the sidebar edge is ${JSON.stringify(sidebar)}`);
    await shot("edge-sidebar");
    await focus_selected_page();
    await poll_until("the page edge while the sidebar is open", edge_is("page"));
    expect((await edge_now()).region === "browser#", `the page edge sits on ${(await edge_now()).region}`);
    await shot("edge-sidebar-page");
    await hide_sidebar();
    await poll_until("the edge gone with the sidebar", async () => (await edge_now()).count === 0);
  });

  await run_case("the setting browser_focus_edge off takes the edge away, and on brings it back", async () => {
    on_teardown(hide_sidebar);
    // The command line opens from the page, so the teardown puts the focus there first.
    on_teardown(async () => {
      await hide_sidebar();
      await focus_selected_page();
      await line(":unset browser_focus_edge");
    });
    await open_sidebar_focused();
    await poll_until("the sidebar edge", edge_is("sidebar"), { timeout_ms: 8000 });
    // The command line opens from the page, so the focus leaves the sidebar for it. The page beside an open sidebar has the edge too.
    await focus_selected_page();
    await poll_until("the page edge", edge_is("page"), { timeout_ms: 8000 });
    await line(":set browser_focus_edge false");
    await poll_until("no edge with the setting off", async () => (await edge_now()).count === 0, { timeout_ms: 8000 });
    await line(":unset browser_focus_edge");
    await focus_selected_page();
    await poll_until("the edge again", edge_is("page"), { timeout_ms: 8000 });
    await hide_sidebar();
  });

  await run_case("the focus edge marks docked DevTools and the page above it, and leaves when DevTools closes", async () => {
    on_teardown(() => chrome(`(async () => { ${DEVTOOLS} for (const tab of ${W}.gBrowser.tabs) await gDevTools.closeToolboxForTab(tab); })()`));
    await focus_selected_page();
    // The first toolbox takes longer than one debugger call may run, so the call starts it and the case waits for it.
    await chrome(`(async () => { ${DEVTOOLS} void gDevTools.showToolboxForTab(${W}.gBrowser.selectedTab, { toolId: "webconsole", hostType: "bottom" }); })()`);
    await poll_until("the docked console", () => chrome(`(async () => { ${DEVTOOLS} const toolbox = gDevTools.getToolboxForTab(${W}.gBrowser.selectedTab); return toolbox?.hostType === "bottom" && !!toolbox.getPanel("webconsole"); })()`), { timeout_ms: 15000 });
    await poll_until("the DevTools edge", edge_is("devtools"), { timeout_ms: 8000 });
    const devtools = await edge_now();
    expect(devtools.count === 2 && /devtools-toolbox-iframe|^browser#/.test(devtools.region) && /^solid /.test(devtools.outline), `the DevTools edge is ${JSON.stringify(devtools)}`);
    await shot("edge-devtools");
    await focus_selected_page();
    await poll_until("the page edge above DevTools", edge_is("page"));
    await shot("edge-devtools-page");
    await chrome(`(async () => { ${DEVTOOLS} for (const tab of ${W}.gBrowser.tabs) await gDevTools.closeToolboxForTab(tab); })()`);
    await poll_until("the edge gone with DevTools", async () => (await edge_now()).count === 0, { timeout_ms: 8000 }).catch(async (error) => {
      throw new Error(`${error.message}: ${JSON.stringify(await edge_now())}`);
    });
  });

  await run_case("a pane of a split view gets no edge of ours, because Firefox marks the active pane itself", async () => {
    on_teardown(() => chrome(`(async () => { const g = ${W}.gBrowser; for (const tab of g.tabs) tab.splitview?.unsplitTabs(); while (g.tabs.length > 1 && g.tabs.at(-1).linkedBrowser.currentURI.spec === "about:blank") g.removeTab(g.tabs.at(-1)); })()`));
    await chrome(`(async () => { const g = ${W}.gBrowser; g.selectedTab = g.tabs.at(-1); const first = g.selectedTab; const second = g.addTab("about:blank", { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() }); g.addTabSplitView([first, second]); g.selectedTab = first; g.selectedBrowser.focus(); })()`);
    await poll_until("a split view", () => chrome(`(async () => ${W}.gBrowser.splitViews.length)()`).then((count) => count > 0));
    const own_mark = () => chrome(`(async () => { const w = ${W}; const g = w.gBrowser; const color = (tab) => w.getComputedStyle(g.getBrowserContainer(tab.linkedBrowser)).borderTopColor; const [a, b] = g.selectedTab.splitview.tabs; return { selected: color(g.selectedTab), other: color(a === g.selectedTab ? b : a) }; })()`);
    await poll_until("Firefox's mark on the focused pane", async () => {
      const mark = await own_mark();
      return mark.selected !== mark.other;
    }, { timeout_ms: 8000 });
    expect((await edge_now()).count === 0, `a split pane got our edge: ${JSON.stringify(await edge_now())}`);
    await shot("edge-split");
  });

  await run_case("with a TextFox style the sidebar edge beats TextFox's important border, and the outline stays off", async () => {
    // A user sheet is the origin of userChrome.css, so this is what TextFox's rule competes as.
    const TEXTFOX = encodeURIComponent(":root { --tf-bg: #101010; --tf-accent: rgb(255, 0, 0); --tf-border: rgb(1, 2, 3); --tf-border-width: 2px; } #sidebar-box { border: var(--tf-border-width) solid var(--tf-border) !important; --tf-bevel-line: var(--tf-border) !important; } #sidebar-box:hover { border-color: var(--tf-accent) !important; --tf-bevel-line: var(--tf-accent) !important; }");
    const sheet = `data:text/css;charset=utf-8,${TEXTFOX}`;
    on_teardown(() => chrome(`(async () => { const w = ${W}; w.windowUtils.removeSheetUsingURIString(${JSON.stringify(sheet)}, w.windowUtils.USER_SHEET); })()`));
    on_teardown(hide_sidebar);
    await chrome(`(async () => { const w = ${W}; w.windowUtils.loadSheetUsingURIString(${JSON.stringify(sheet)}, w.windowUtils.USER_SHEET); })()`);
    await open_sidebar_focused();
    await poll_until("the framed sidebar edge", async () => {
      const edge = await edge_now();
      return edge.place === "sidebar" && edge.frame;
    }, { timeout_ms: 8000 });
    const framed = await edge_now();
    expect(framed.border_color === "rgb(255, 0, 0)" && framed.bevel === "rgb(255, 0, 0)" && /^none /.test(framed.outline), `the framed edge is ${JSON.stringify(framed)}`);
    await shot("edge-sidebar-textfox");
    await focus_selected_page();
    await poll_until("the sidebar back to TextFox's own border", () => chrome(`(async () => ${W}.getComputedStyle(${W}.document.getElementById("sidebar-box")).borderTopColor === "rgb(1, 2, 3)")()`), { timeout_ms: 8000 });
    await hide_sidebar();
  });

  await run_case("a locked page's half-typed key shows in the bar, and Escape clears it", async () => {
    // Registered first, so a failed poll leaves no held g and no open tab.
    on_teardown(async () => {
      await focus_page();
      await press_keys("-k", "Escape");
      if ((await chrome(`(async () => ${W}.gBrowser.selectedBrowser.currentURI.spec)()`)) === "about:support") await close_selected_tab();
    });
    await open_tab("about:support");
    await focus_page();
    await poll_until("NORMAL on the locked page", left_is("NORMAL"), { timeout_ms: 8000 });
    await press_keys("g");
    await poll_until("the module's pending g in the bar", async () => (await bar_now())?.left.includes("g"));
    expect(says_part(await session_value(HELLO_KEY), "statusbar"), "the hello lost the statusbar part while a key was pending");
    await shot("locked-pending");
    await press_keys("-k", "Escape");
    await poll_until("the pending g to clear", async () => !(await bar_now())?.left.includes("g"));
    await close_selected_tab();
  });

  await run_case("the bar in a private window with private access", async () => {
    const EXTENSION_ID = "desertfox@uhs-robert";
    // The grant is the add-on manager's own switch. The restore is registered first, so a failure after the grant still puts it back.
    const set_access = (allowed) =>
      chrome(`(async () => {
        const { ExtensionPermissions } = ChromeUtils.importESModule("resource://gre/modules/ExtensionPermissions.sys.mjs");
        const { extension } = WebExtensionPolicy.getByID("${EXTENSION_ID}");
        const change = { permissions: ["internal:privateBrowsingAllowed"], origins: [] };
        await (${allowed} ? ExtensionPermissions.add("${EXTENSION_ID}", change, extension) : ExtensionPermissions.remove("${EXTENSION_ID}", change, extension));
      })()`);
    const access_before = await chrome(`(async () => WebExtensionPolicy.getByID("${EXTENSION_ID}").privateBrowsingAllowed)()`);
    on_teardown(() => set_access(access_before));
    await set_access(true);
    on_teardown(close_private_windows);
    await chrome(`(async () => {
      const w = ${W}.OpenBrowserWindow({ private: true });
      await new Promise((resolve) => Services.obs.addObserver(function seen(subject) { if (subject === w) { Services.obs.removeObserver(seen, "browser-delayed-startup-finished"); resolve(); } }, "browser-delayed-startup-finished"));
    })()`);
    await poll_until("the private window's bar", left_is("NORMAL"), { timeout_ms: 10000 });
    await shot("private");
  });
}
