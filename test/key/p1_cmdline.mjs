// Key test cases of the command line piece. The harness calls run_cases with the piece context.
// Each case runs on its own, so a KEY_TEST_ONLY filter can pick any of them.

const ALT = (key) => ["-M", "alt", key, "-m", "alt"];
const CTRL = (key) => ["-M", "ctrl", key, "-m", "ctrl"];

import { evaluate_in_page_frames } from "./rdp.mjs";

export const areas = ["cmdline"];

export async function run_cases({ rdp, run_case, setup, expect, send_keys, press_keys, settle_focus, wait_tab_quiet, open_page, events, wait_event, wait_cmdline, close_cmdline, poll_until, expect_absent, scroll_report_wait_ms, scroll_of, last_scroll_y, in_background, clear_notices, open_cmdline, type_in_line, run_line, type_in_address_bar }) {
  await setup("open the page the command line cases use", () => open_page("page", "cmd", { new_tab: false }));

  const open_line = async () => {
    await press_keys(":");
    await wait_cmdline((line) => line.ready, "the command line to open");
  };
  const scroll_down_and_wait = async (what) => {
    const mark = events.length;
    await press_keys("j");
    await wait_event(mark, scroll_of("cmd"), what);
  };

  await run_case("colon then a command typed at once, then Enter, runs it with no key lost to the load, and the line is closed after Enter", async () => {
    // Everything arrives within a few milliseconds of the colon, before cmdline.js has loaded.
    const mark = events.length;
    await press_keys(":scroll.pixels --dy=300", "-k", "Return");
    const scrolled = await wait_event(mark, scroll_of("cmd"), "the page to scroll after :scroll.pixels --dy=300", 8000);
    expect(scrolled.y === 300, `scrolled to ${scrolled.y}, expected 300`);
    await wait_cmdline((line) => !line.open, "the line to close after Enter");
    const before = last_scroll_y("cmd");
    await scroll_down_and_wait("j to scroll after the line closed");
    expect(last_scroll_y("cmd") > before, "j did not scroll");
  });

  // The page links its ui style file after the structure sheet and shows only once it has loaded, so the first paint already has the look.
  await run_case("the command line page carries the ui style look from its linked file", async () => {
    await open_line();
    const look = (frame_window) => {
      const document = frame_window.document;
      const link = document.querySelector('link[rel="stylesheet"]');
      const line = frame_window.getComputedStyle(document.querySelector(".desertfox-cmdline"));
      return { loaded: !!link?.sheet, href: link?.getAttribute("href"), border: line.borderTopWidth, background: line.backgroundColor, opacity: frame_window.getComputedStyle(document.documentElement).opacity };
    };
    let state;
    // The reveal can come a moment after the line opens.
    await poll_until("the command line page to be revealed", async () => ((state = (await evaluate_in_page_frames(rdp, "cmdline.html", look.toString()))[0]).opacity === "1"), { timeout_ms: 3000, expected_timeout: true }).catch(() => {});
    expect(state.loaded && state.href === "ui_styles/reticle/cmdline.css", `the look link: ${JSON.stringify(state)}`);
    expect(state.border === "1px" && state.background !== "rgba(0, 0, 0, 0)" && state.opacity === "1", `the page is not dressed: ${JSON.stringify(state)}`);
    await close_cmdline();
  });

  // The terminal look marks the selected row with a >, and a selected row that is also marked with ">+". The structure sheet's marker rule outweighs a plain style rule, so the marked case needs its own check.
  await run_case("the terminal look draws > on the selected row and >+ on a selected row that is also marked", async () => {
    await run_line(":set -t ui_style terminal");
    await poll_until("the stored style to be terminal", async () => (await in_background(`browser.storage.local.get("desertfox_theme").then((got) => got.desertfox_theme.ui_style?.name)`)) === "terminal");
    try {
      const marker = async () => {
        const read = (frame_window) => {
          const row = frame_window.document.querySelector(".desertfox-cmdline-selected");
          if (!row) return null;
          // The marker is absolutely placed, so its right edge is the row's left edge plus its offset and its text width.
          const style = frame_window.getComputedStyle(row, "::before");
          const probe = row.ownerDocument.createElement("span");
          probe.style.cssText = `position: absolute; visibility: hidden; white-space: pre; font: ${style.font}`;
          probe.textContent = style.content.slice(1, -1);
          row.append(probe);
          const marker_width = probe.getBoundingClientRect().width;
          probe.remove();
          const marker_right = row.getBoundingClientRect().left + parseFloat(style.left) + marker_width;
          const first_cell = row.firstElementChild?.getBoundingClientRect().left ?? Infinity;
          return { content: style.content, classes: row.className, marker_right, first_cell };
        };
        return (await evaluate_in_page_frames(rdp, "cmdline.html", read.toString())).find(Boolean);
      };
      await settle_focus();
      await open_line();
      const href_of = (frame_window) => frame_window.document.querySelector('link[rel="stylesheet"]')?.getAttribute("href");
      const hrefs = await evaluate_in_page_frames(rdp, "cmdline.html", href_of.toString());
      expect(hrefs.includes("ui_styles/terminal/cmdline.css"), `the line links ${JSON.stringify(hrefs)}`);
      await type_in_line("tab page cmd", { until: (state) => state.row_texts.some((text) => text.startsWith("1: page cmd")) });
      await press_keys("-k", "Tab");
      await wait_cmdline((state) => state.selected !== null && state.note.startsWith("list:"), "list mode on a row");
      const plain = await marker();
      expect(plain?.content === '">"', `the selected row's marker is ${JSON.stringify(plain)}`);
      await press_keys("-M", "ctrl", "a", "-m", "ctrl");
      await poll_until("the marked selected row", async () => (await marker())?.classes.includes("desertfox-cmdline-item-selected") === true, { timeout_ms: 3000 });
      const marked = await marker();
      expect(marked.marker_right <= marked.first_cell, `the marker ends at ${marked.marker_right}, over the first cell at ${marked.first_cell}`);
      expect(marked.content === '">+"', `the marked selected row's marker is ${JSON.stringify(marked)}`);
    } finally {
      await close_cmdline().catch(() => {});
      await run_line(":set -t ui_style reticle");
    }
  });

  // Race: the key after Enter reaches the frame while the focus moves back to the page, so the frame hands it back before it goes.
  await run_case("Enter and the next key in one press: the key acts on the page once the line has run", async () => {
    await open_cmdline();
    await type_in_line("scroll.pixels --dy=300");
    const before = last_scroll_y("cmd");
    const mark = events.length;
    await press_keys("-k", "Return", "j");
    // The command and j each scroll, in either order, so only both together pass the line's 300 pixels.
    await wait_event(mark, (event) => scroll_of("cmd")(event) && event.y > before + 300, "j after Enter to scroll past the command's 300 pixels").catch((error) => {
      throw new Error(`${error.message}, last scroll ${last_scroll_y("cmd")} from ${before}`);
    });
    await wait_cmdline((line) => !line.open, "the line to close after Enter");
  });

  // Race: the first line's frame outlives its Enter by some milliseconds, and a second `run_line` that took it for an open line would press no ":".
  await run_case("commands run back to back each get a line of their own", async () => {
    const mark = events.length;
    const before = last_scroll_y("cmd");
    for (let round = 0; round < 3; round++) await run_line(":scroll.pixels --dy=20");
    await wait_event(mark, (event) => scroll_of("cmd")(event) && event.y >= before + 60, "all three commands to scroll the page");
  });

  // Race: as above, after the Escape the frame takes as its own key.
  await run_case("Escape and the next key in one press: the key acts on the page", async () => {
    await open_cmdline();
    const before = last_scroll_y("cmd");
    const mark = events.length;
    // The list is open on an empty line, so the first Escape closes it and the second closes the line.
    await press_keys("-k", "Escape", "-k", "Escape", "j");
    await wait_event(mark, (event) => scroll_of("cmd")(event) && event.y > before, "j after Escape to scroll");
    await wait_cmdline((line) => !line.open, "the line to close after Escape");
  });

  // Race: the keys after the first colon of a page wait for cmdline.js, and that wait once dropped every key past the 32nd.
  // Last but one, because it leaves its own tab active.
  await run_case("40 keys typed at once after the first colon of a page all reach the line", async () => {
    await open_page("page", "cmd_first_colon", { new_tab: true });
    const typed = "abcdefghij".repeat(4);
    await press_keys(`:${typed}`);
    await wait_cmdline((line) => line.value === typed, `the line to hold all ${typed.length} keys`, 8000);
    await close_cmdline();
  });

  await run_case("a page with no content script refuses the command line with a notice", async () => {
    // The address bar sends no report when it opens or takes the focus, so these two keep the settle of send_keys.
    await settle_focus();
    await send_keys(...CTRL("t"));
    // Text typed in the same run as Ctrl+L can lose its first character before the address bar has the focus.
    await send_keys(...CTRL("l"));
    await type_in_address_bar("about:license");
    await press_keys("-k", "Return");
    let tab_state;
    await poll_until("about:license to load", async () => (tab_state = await in_background(`browser.tabs.query({ active: true, currentWindow: true }).then(([tab]) => ({ id: tab.id, url: tab.url, status: tab.status }))`))?.url === "about:license" && tab_state.status === "complete", { timeout_ms: 8000 }).catch((error) => { throw new Error(`${error.message} (tab: ${JSON.stringify(tab_state)})`); });
    // The page reports nothing, so the tab age is the only sign that Alt+. will reach Firefox and not the address bar that is giving up the focus.
    await wait_tab_quiet(tab_state.id);
    await clear_notices();
    try {
      await press_keys(...ALT("."));
      let notices = {};
      await poll_until("the refusal notice", async () => Object.keys((notices = await in_background(`browser.notifications.getAll()`) ?? {})).length > 0, { timeout_ms: 3000 });
      expect(Object.values(notices).some((notice) => /needs a page DesertFox runs on/.test(notice.message)), `notices: ${JSON.stringify(notices)}`);
    } finally {
      // Firefox shows the notice in a window of its own (user.js), which holds the focus until it closes, so a failed case clears it too.
      await clear_notices();
    }
  });
}
