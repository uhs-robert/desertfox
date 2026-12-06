// Key cases of the command line's place: bottom, top and center (`cmdline_position`), the list below the line at the top and the center,
// a subframe's line in the top frame, and a page search that opens at the bottom in each place and keeps its match above the line.
// DESERTFOX_SHOT_DIR set takes the screenshots of each place for the look review.

import { evaluate_in_page_frames } from "./rdp.mjs";

export const areas = ["cmdline", "find"];

// The line's holder is the root child at the command line's layer (src/shared/layers.ts).
const LINE_LAYER = "2147483647";

export async function run_cases({ rdp, run_case, setup, expect, open_page, press_keys, poll_until, run_line, open_cmdline, type_in_line, close_cmdline, wait_cmdline, complete_in_line, in_active_tab, in_background, take_shot, sleep, events, wait_event, badge_is, hint_label_count }) {
  const shot_dir = process.env.DESERTFOX_SHOT_DIR;

  // Read in the content script's world of the top frame. `match` is the box of the current search match, which only the page's own world can read.
  const READ_PAGE = `(() => {
    const holder = [...document.documentElement.children].find((child) => child.style.zIndex === "${LINE_LAYER}");
    const box = holder?.getBoundingClientRect();
    const match = JSON.parse(window.wrappedJSObject.eval(${JSON.stringify(`JSON.stringify((() => { let found = null; CSS.highlights.get("oasis-find-current")?.forEach((range) => { const rect = range.getBoundingClientRect(); found = { top: rect.top, bottom: rect.bottom }; }); return found; })())`)}));
    return { line: box ? { top: box.top, bottom: box.bottom, left: box.left, width: box.width } : null, edges: holder ? { top: holder.style.top, bottom: holder.style.bottom, height: holder.style.height } : null, view_width: innerWidth, view_height: innerHeight, match };
  })()`;
  const read_page = () => in_active_tab(READ_PAGE);

  // Read in the line's own frame: its place, whether it shows, and where the line, the list and the selected row sit.
  const read_frame = async () => {
    const [state] = await evaluate_in_page_frames(rdp, "cmdline.html", ((frame_window) => {
      const document = frame_window.document;
      const box = (element) => {
        if (!element || element.hidden) return null;
        const rect = element.getBoundingClientRect();
        return { top: rect.top, bottom: rect.bottom };
      };
      const panel = document.querySelector(".desertfox-cmdline");
      const style = frame_window.getComputedStyle(panel);
      return { placement: document.body.dataset.placement ?? null, placed: document.body.dataset.placed !== undefined, opacity: style.opacity, animation: style.animationName, row: box(document.querySelector(".desertfox-cmdline-row")), list: box(document.getElementById("list")), first: box(document.querySelector(".desertfox-cmdline-item")), selected: box(document.querySelector(".desertfox-cmdline-selected")) };
    }).toString());
    return state;
  };

  // `:set` publishes the theme record, which the next line reads its place from, so the case waits for the record.
  const set_position = async (position) => {
    await run_line(`:set -t cmdline_position ${position}`);
    await poll_until(`the stored place to read ${position}`, async () => (await in_background(`browser.storage.local.get("desertfox_theme").then((stored) => stored.desertfox_theme?.cmdline_position ?? "style")`)) === position);
  };
  const set_style = async (name) => {
    await run_line(`:set -t ui_style ${name}`);
    await poll_until(`the stored style to read ${name}`, async () => (await in_background(`browser.storage.local.get("desertfox_theme").then((stored) => stored.desertfox_theme?.ui_style?.name)`)) === name);
  };
  const open_list = async () => {
    await open_cmdline();
    return type_in_line("scroll", { until: (line) => line.list_open && line.rows > 2, what: "the list of scroll commands" });
  };
  const near = (value, expected, what) => expect(Math.abs(value - expected) <= 2, `${what}: ${value}, expected ${expected}`);

  await setup("open the page the place cases use", () => open_page("page", "p66_place", { new_tab: true }));

  await run_case("by default the line opens at the bottom with the holder it always had, and shows no place of its own", async () => {
    await open_list();
    const page = await read_page();
    // Firefox reads `all:initial` back as every longhand, so the edges are read one by one.
    expect(page.edges.bottom === "0px" && page.edges.top !== "0px" && page.edges.top !== "20vh", `the holder's edges: ${JSON.stringify(page.edges)}`);
    near(page.line.bottom, page.view_height, "the line's bottom");
    const frame = await read_frame();
    expect(frame.placement === "bottom" && !frame.placed && frame.opacity === "1" && frame.animation === "none", `the frame: ${JSON.stringify(frame)}`);
    expect(frame.list.bottom <= frame.row.top, `the list is not above the line: ${JSON.stringify(frame)}`);
    if (shot_dir) await shot("reticle-bottom");
    await close_cmdline();
  });

  for (const position of ["top", "center"]) {
    await run_case(`at the ${position} the holder sits in its place, the list opens below the line with the best match next to it, Tab moves down, and Escape closes`, async () => {
      await set_position(position);
      await open_list();
      const page = await read_page();
      if (position === "top") {
        near(page.line.top, 0, "the line's top");
        near(page.line.width, page.view_width, "the line's width");
      } else {
        near(page.line.top, page.view_height * 0.2, "the card's top");
        near(page.line.width, Math.min(720, page.view_width * 0.92), "the card's width");
        near(page.line.left, (page.view_width - page.line.width) / 2, "the card's left");
      }
      // `placed` comes two drawn frames after the move, or after the host's timer.
      await poll_until("the line to be placed", async () => (await read_frame())?.placed === true).catch(() => undefined);
      const frame = await read_frame();
      expect(frame.placement === position && frame.placed && frame.opacity === "1", `the frame: ${JSON.stringify(frame)}`);
      expect(frame.row.bottom <= frame.list.top && frame.first.top - frame.row.bottom < 30, `the list is not right below the line: ${JSON.stringify(frame)}`);
      // The slide runs at the top only, and only on open.
      expect(frame.animation === (position === "top" ? "desertfox-cmdline-slide" : "none"), `the animation: ${frame.animation}`);
      await complete_in_line();
      const first = (await read_frame()).selected;
      await complete_in_line();
      const second = (await read_frame()).selected;
      expect(first && second && second.top > first.top, `Tab moved the selection up the screen: ${JSON.stringify([first, second])}`);
      await close_cmdline();
      await wait_cmdline((line) => !line.open, "the line to close");
    });
  }

  await run_case("Enter on a line at the top runs the command, and the next line opens at the top again", async () => {
    await set_position("top");
    await open_cmdline();
    await type_in_line("scroll.pixels --dy=200");
    await press_keys("-k", "Return");
    await wait_cmdline((line) => !line.open, "the line to close after Enter");
    await poll_until("the page to scroll", async () => (await in_active_tab("scrollY")) >= 200);
    await open_cmdline();
    near((await read_page()).line.top, 0, "the second line's top");
    await close_cmdline();
  });

  await run_case("a line for a focused cross-origin frame opens in the top page at the place, and Escape closes it", async () => {
    await set_position("center");
    const top_id = "p66_frames_top";
    await open_page("frames", top_id, { new_tab: true });
    const mark = events.length;
    await press_keys(";ff");
    await poll_until("the hint labels after ;ff", async () => (await hint_label_count()) > 0);
    await press_keys("s");
    await wait_event(mark, badge_is(top_id, "FRAME"), "the badge to show FRAME");
    await open_cmdline();
    const page = await read_page();
    expect(page.line !== null, "the line holder is not in the top page");
    near(page.line.top, page.view_height * 0.2, "the card's top in the top page");
    // `placed` comes two drawn frames after the move.
    await poll_until("the line in the top page to be placed", async () => (await read_frame())?.placed === true);
    await close_cmdline();
  });

  // A search opens at the bottom whatever the place, and keeps its match above the line. "marker two" sits deep in the page: below the view for `/` from the top, above it for `?` from the end.
  for (const position of ["bottom", "top", "center"]) {
    await run_case(`a page search with the place at ${position} opens at the bottom and scrolls its match above the line`, async () => {
      await set_position(position);
      await open_page("find_scroll", `p66_find_${position}`, { new_tab: true });
      if (position !== "bottom") {
        await press_keys("G");
        // G may scroll smoothly, so the search starts only once the page stands still at its end.
        let last = -1;
        await poll_until("the page to stand still at its end", async () => {
          const now = await in_active_tab("scrollY");
          const still = now > 500 && now === last;
          last = now;
          await sleep(100);
          return still;
        });
      }
      await press_keys(position === "bottom" ? "/" : "?");
      await type_in_line("two", { until: (line) => line.note === "1 of 1", what: "the search line to find two" });
      const in_band = (page) => page?.match && page.line && page.match.top >= 0 && page.match.bottom <= page.line.top && Math.abs(page.line.bottom - page.view_height) <= 2;
      let page;
      await poll_until("the match to sit above the line", async () => in_band((page = await read_page())), { timeout_ms: 5000 }).catch(() => undefined);
      expect(in_band(page), `the match and the line: ${JSON.stringify(page)}`);
      const frame = await read_frame();
      expect(frame.placement === "bottom" && !frame.placed && frame.opacity === "1", `the search frame: ${JSON.stringify(frame)}`);
      // It stays there once the note "1 of 1" has grown the line.
      await sleep(300);
      page = await read_page();
      expect(in_band(page), `after the line's note: ${JSON.stringify(page)}`);
      if (position === "center" && shot_dir) await shot("find-center");
      await press_keys("-k", "Escape");
      await wait_cmdline((line) => !line.open, "the search line to close");
      if (position === "bottom") return;
      // The next `:` goes back to the place.
      await open_cmdline();
      await poll_until("the line after the search to be placed", async () => (await read_frame())?.placed === true);
      const after = await read_page();
      near(after.line.top, position === "top" ? 0 : after.view_height * 0.2, "the top of the line after the search");
      await close_cmdline();
      await wait_cmdline((line) => !line.open, "the line after the search to close");
    });
  }

  await run_case("modern opens at the center by default, with rows of its declared height and ten of them, and cmdline_position still overrides it", async () => {
    await set_position("style");
    await set_style("modern");
    await open_page("page", "p66_modern", { new_tab: true });
    await open_list();
    await poll_until("the line to be placed", async () => (await read_frame())?.placed === true);
    const rows_of_frame = async () => {
      const [rows] = await evaluate_in_page_frames(rdp, "cmdline.html", ((frame_window) => [...frame_window.document.querySelectorAll(".desertfox-cmdline-item")].map((item) => item.getBoundingClientRect().height)).toString());
      return rows;
    };
    const frame = await read_frame();
    expect(frame.placement === "center" && frame.opacity === "1", `modern opened at ${frame.placement}`);
    const heights = await rows_of_frame();
    expect(heights.length === 10 && heights.every((height) => Math.abs(height - 34) <= 1), `the rows were ${JSON.stringify(heights)}`);
    if (shot_dir) await shot("modern-default-center");
    await close_cmdline();
    await set_position("bottom");
    await open_list();
    expect((await read_frame()).placement === "bottom", "cmdline_position bottom did not override the style");
    await close_cmdline();
    await set_position("style");
    await set_style("reticle");
  });

  if (shot_dir) {
    await run_case("screenshots of each style at the top and the center with the list open", async () => {
      await open_page("page", "p66_shots", { new_tab: true });
      for (const style of ["reticle", "neovim", "terminal", "modern"]) {
        await set_style(style);
        for (const position of ["top", "center", "bottom"]) {
          await set_position(position);
          await open_list();
          await shot(`${style}-${position}`);
          await close_cmdline();
        }
      }
      await set_style("reticle");
    });
  }

  async function shot(name) {
    // Past the slide and the first paint of the rows.
    await sleep(400);
    await take_shot(`${shot_dir}/${name}.png`);
  }
}
