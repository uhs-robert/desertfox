// The status bar the browser module draws under the page area: it shows the mode, the half-typed keys and the scroll place of a locked page, it takes the corner badge's place, its ignore text reads against the real bar background, and the focus edge marks real sidebars, split views and TextFox borders.
// Set DESERTFOX_SHOT_DIR to also save screenshots of the bar.
import { createServer } from "node:http";
import { ALT, CTRL } from "./harness.mjs";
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
      const points_right = (node) => node.parentElement.classList.contains("dfx-left");
      const label = (node) => (node.classList.contains("dfx-sep") ? (points_right(node) ? "arrow-right" : "arrow-left") : node.textContent);
      const side = (name) => [...bar.querySelector(".dfx-" + name).children].map(label);
      // The box height of each arrow beside the box height of the section that it joins, in device-independent pixels.
      const arrows = [...bar.querySelectorAll(".dfx-sep")].map((node) => {
        const section = points_right(node) ? node.previousElementSibling : node.nextElementSibling;
        // The height that the arrow draws: the line box of a glyph arrow, or the triangle's own box.
        const drawn = node.textContent !== "" ? (() => { const range = ${W}.document.createRange(); range.selectNodeContents(node); return range.getBoundingClientRect().height; })() : parseFloat(${W}.getComputedStyle(node, "::before").height);
        // The drawn slope at the section's visible edge: the vertical extent of the clip-path polygon on the line x = edge. A slope that starts under the section is already short there.
        const tip = ${W}.getComputedStyle(node, "::before");
        const width = parseFloat(tip.width);
        const height = parseFloat(tip.height);
        const coord = (text, whole) => (text.startsWith("calc(") ? whole - parseFloat(text.split("-")[1]) : text.endsWith("%") ? (parseFloat(text) / 100) * whole : parseFloat(text));
        // A pair is "x y" and either part may be a calc() with spaces, so split on the space that sits outside parentheses.
        const split_outside = (text, separator) => { const parts = []; let depth = 0; let current = ""; for (const char of text) { if (char === "(") depth++; if (char === ")") depth--; if (char === separator && depth === 0) { parts.push(current.trim()); current = ""; } else current += char; } parts.push(current.trim()); return parts.filter((part) => part !== ""); };
        const inside = tip.clipPath.slice(tip.clipPath.indexOf("(") + 1, tip.clipPath.lastIndexOf(")"));
        const points = split_outside(inside, ",").map((pair) => { const [x, y] = split_outside(pair, " "); return [coord(x, width), coord(y, height)]; });
        const edge_x = points_right(node) ? 1 : width - 1;
        const ys = [];
        points.forEach(([x1, y1], at) => {
          const [x2, y2] = points[(at + 1) % points.length];
          if ((x1 - edge_x) * (x2 - edge_x) <= 0) ys.push(x1 === x2 ? y1 : y1 + ((y2 - y1) * (edge_x - x1)) / (x2 - x1), x1 === x2 ? y2 : y1 + ((y2 - y1) * (edge_x - x1)) / (x2 - x1));
        });
        const edge = ys.length ? { top: Math.min(...ys), bottom: Math.max(...ys), height } : { top: NaN, bottom: NaN, height, clip: tip.clipPath };
        return { edge, drawn, arrow: node.getBoundingClientRect().height, section: section.getBoundingClientRect().height, bar: bar.getBoundingClientRect().height, width: node.getBoundingClientRect().width, glyph: node.textContent };
      });
      return { left: side("left"), right: side("right"), arrows, look: bar.getAttribute("data-look"), height: ${W}.document.documentElement.style.getPropertyValue("--desertfox-statusbar-height") };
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

  await run_case("the strip look joins the sections with arrows, follows the mode, and the flat bar returns when it is unset", async () => {
    await home("bm_bar_strip");
    await poll_until("the bar to show NORMAL", left_is("NORMAL"), { timeout_ms: 8000 });
    await line(":set browser_bar_look strip");
    on_teardown(async () => {
      await steps.wait_main_window_focus();
      await line(":unset browser_bar_look");
    });
    await poll_until("the strip look", async () => (await bar_now())?.look === "strip", { timeout_ms: 8000 });
    const strip = await bar_now();
    expect(strip.arrows.length >= 2, `the strip draws ${strip.arrows.length} arrows`);
    for (const arrow of strip.arrows) {
      expect(Math.abs(arrow.arrow - arrow.section) < 0.01 && arrow.arrow >= 24, `an arrow is ${arrow.arrow}px high beside a section of ${arrow.section}px in a bar of ${arrow.bar}px`);
      expect(Math.abs(arrow.drawn - arrow.section) < 0.01, `an arrow draws ${arrow.drawn}px high in a section of ${arrow.section}px`);
      expect(Math.abs(arrow.section - arrow.bar) < 0.01, `a section is ${arrow.section}px high in a bar of ${arrow.bar}px`);
      expect(Math.abs(arrow.edge.top) < 0.01 && Math.abs(arrow.edge.bottom - arrow.edge.height) < 0.01, `an arrow's slope spans ${JSON.stringify(arrow.edge)} at its section's edge, not the full height`);
      expect(arrow.glyph === "", `an arrow draws text: ${JSON.stringify(arrow.glyph)}`);
    }
    expect(strip.left[0] === "NORMAL" && strip.left[1] === "arrow-right", `the strip's left side is ${JSON.stringify(strip.left)}`);
    expect(strip.right[0] === "arrow-left" && /^\[\d+\/\d+\]$/.test(strip.right.at(-1)), `the strip's right side is ${JSON.stringify(strip.right)}`);
    await shot("strip-normal");
    await focus_page();
    await press_keys("i");
    await poll_until("INSERT in the strip", left_is("INSERT"));
    await shot("strip-insert");
    await press_keys("-k", "Escape");
    await poll_until("NORMAL again", left_is("NORMAL"));
    await press_keys("g");
    await poll_until("the pending g in its own section", async () => (await bar_now())?.left.includes("g"));
    expect((await bar_now()).left.at(-1) === "arrow-right", "the inner section ends in an arrow into the bar");
    await shot("strip-pending");
    await press_keys("-k", "Escape");
    await poll_until("the pending keys to clear", async () => !(await bar_now())?.left.includes("g"));
    await line(":unset browser_bar_look");
    await poll_until("the flat bar again", async () => (await bar_now())?.look === "bar", { timeout_ms: 8000 });
  });

  await run_case("the bar names the parts of a vim session: VIM [N], VIM [I] in its insert, VIM [N] again, then NORMAL on leaving", async () => {
    await home("bm_bar_vim");
    await poll_until("the bar to show NORMAL", left_is("NORMAL"), { timeout_ms: 8000 });
    await in_selected_page(`(win) => { const box = win.document.createElement("textarea"); box.id = "bar_vim_box"; win.document.body.append(box); box.focus(); return true; }`);
    await poll_until("INSERT in the bar with the box focused", left_is("INSERT"));
    await press_keys(...ALT("n"));
    await poll_until("VIM [N] in the bar", left_is("VIM [N]"));
    await press_keys("i");
    await poll_until("VIM [I] in the bar", left_is("VIM [I]"));
    await press_keys("-k", "Escape");
    await poll_until("VIM [N] again", left_is("VIM [N]"));
    await press_keys("R");
    await poll_until("VIM [R] in the bar", left_is("VIM [R]"));
    await press_keys("-k", "Escape");
    await poll_until("VIM [N] after Replace", left_is("VIM [N]"));
    await press_keys(...CTRL("v"));
    await poll_until("VIM [VB] in the bar", left_is("VIM [VB]"));
    await press_keys("-k", "Escape");
    await poll_until("VIM [N] after block visual", left_is("VIM [N]"));
    await press_keys("-k", "Escape");
    await poll_until("NORMAL after leaving", left_is("NORMAL"));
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

  await run_case("the bar shows INSERT while a locked page's field has the focus, NORMAL after Escape, and NORMAL on a DesertFox page", async () => {
    await open_tab("about:preferences");
    await poll_until("INSERT in the bar with the search box focused", left_is("INSERT"), { timeout_ms: 8000 });
    await press_keys("-k", "Escape");
    await poll_until("NORMAL after Escape", left_is("NORMAL"));
    await close_selected_tab();
    await poll_until("NORMAL on the DesertFox page", left_is("NORMAL"));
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
    await focus_page();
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

  // The focus edge: the module marks the window root and the one focused region with `desertfox-focus`.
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
