// Key cases of page search: `/`, `?`, `n` and `N`. run.mjs calls run_cases with its helpers.
// /find_page holds "needle" on the page (one, five), in a frame (two), in an open root (three) and in a closed root (four).
// /find_field holds "needle" in two paragraphs and in three fields, which search skips.
// The cases read the highlights from the content script's own world, with tabs.executeScript.

import { mkdirSync } from "node:fs";
import { module_steps, panel_steps } from "./browser_module_steps.mjs";
import { evaluate_in_background } from "./rdp.mjs";

export const areas = ["find", "module"];

export async function run_cases(context) {
  const { rdp, extension_id, run_case, expect, expect_absent, open_page, press_keys, poll_until, barrier, wait_cmdline, read_cmdline_state, scroll_of, scroll_report_wait_ms, sleep, events, wait_event, take_shot, in_active_tab, shown_range_in, badge_is, is_selection_of, press_and_wait_for_move, escape_to_normal, type_in_line } = context;
  const steps = module_steps(context);
  await steps.trace_keys();
  // Read in the page's own world: ranges and sheets that the content script made are not readable from the script that tabs.executeScript runs. The closed root has no sheet count here, since only the content script can reach it.
  const READ_HIGHLIGHTS = `JSON.parse(window.wrappedJSObject.eval(${JSON.stringify(`JSON.stringify((() => {
    const texts = (owner, name) => { const highlight = owner?.defaultView.CSS.highlights.get(name); const found = []; highlight?.forEach((range) => found.push(range.startContainer.data.slice(0, 40))); return found; };
    const frame_document = document.getElementById("frame")?.contentDocument;
    const open = document.getElementById("open_host")?.shadowRoot;
    return {
      top_all: texts(document, "oasis-find"), top_current: texts(document, "oasis-find-current"),
      frame_all: texts(frame_document, "oasis-find"), frame_current: texts(frame_document, "oasis-find-current"),
      sheets: { top: document.adoptedStyleSheets.length, frame: frame_document?.adoptedStyleSheets.length ?? 0, open: open?.adoptedStyleSheets.length ?? 0 },
    };
  })())`)}))`;
  const total_painted = (state) => state.top_all.length + state.top_current.length + state.frame_all.length + state.frame_current.length;
  const current_of = (state) => [...state.top_current, ...state.frame_current].join("|");
  // A page busy with a long scan answers no read, so a failed read counts as "not yet" and the timeout error names the last state or failure.
  async function poll_reads(read, predicate, what, timeout_ms = 6000) {
    let last;
    try {
      await poll_until(what, async () => {
        try {
          last = await read();
        } catch (error) {
          last = `read failed: ${error.message}`;
          return false;
        }
        return predicate(last);
      }, { timeout_ms });
    } catch (error) {
      throw new Error(`${error.message}, last read ${JSON.stringify(last)}`);
    }
    return last;
  }
  const wait_highlights = (predicate, what, timeout_ms) => poll_reads(() => in_active_tab(READ_HIGHLIGHTS), predicate, what, timeout_ms);
  const last_scroll_y = (page_id) => events.filter((event) => event.type === "scroll" && event.page_id === page_id).at(-1)?.y ?? 0;
  // Types a search into the line and waits until the line holds the text. `step` names the search in the error, for a case that types the same one twice.
  // A line that never opened and one that opened and closed both end as a closed line, so the error lists each state the line and the mode badge went through.
  async function type_search(typed, step = "") {
    const mark = events.length;
    const started = Date.now();
    const line_states = [];
    await press_keys(typed);
    const [, text] = /^[/?]?(.*)$/s.exec(typed);
    await wait_cmdline((line) => {
      const state = line.open ? `open ${JSON.stringify(line.value)}` : line.building ? "building" : "closed";
      if (line_states.at(-1)?.[1] !== state) line_states.push([Date.now() - started, state]);
      return line.open && line.value === text;
    }, `the search line to hold ${JSON.stringify(text)}${step}`).catch(async (error) => {
      const badges = events.slice(mark).filter((event) => event.type === "indicator").map((event) => [event.page_id, event.label]);
      throw new Error(`${error.message} (line states by ms ${JSON.stringify(line_states)}, badges since the keys ${JSON.stringify(badges)}) ${await steps.cmdline_failure_state(panel_steps(context, steps).state)}`, { cause: error });
    });
  }
  async function press_enter_and_wait_for_close() {
    await press_keys(...ENTER);
    await wait_cmdline((line) => !line.open, "the search line to close after Enter");
  }
  // The current match as the highlights name it. A key that steps to another match changes it, so the wait is for a new name.
  async function press_and_wait_for_new_current(keys) {
    const before = current_of(await in_active_tab(READ_HIGHLIGHTS));
    await press_keys(keys);
    return wait_highlights((read) => current_of(read) !== before && current_of(read) !== "", `${keys} to make another match current than ${before}`);
  }
  const shot_dir = process.env.DESERTFOX_SHOT_DIR;
  if (shot_dir) mkdirSync(shot_dir, { recursive: true });
  const ENTER = ["-k", "Return"];
  const ESCAPE = ["-k", "Escape"];

  await run_case("/ highlights the matches on the page, in a frame, in an open root and in a closed root", async () => {
    const page_id = "find_all";
    await open_page("find_page", page_id, { new_tab: true });
    await press_keys("/needle");
    const state = await wait_highlights((read) => total_painted(read) === 5, "five matches, four in the top document and one in the frame");
    expect(state.top_all.length + state.top_current.length === 4 && state.frame_all.length + state.frame_current.length === 1, `painted ${JSON.stringify(state)}`);
    expect(state.sheets.frame === 1 && state.sheets.open === 1 && state.sheets.top === 1, `sheets ${JSON.stringify(state.sheets)}`);
    expect(current_of(state) === "needle one", `the current match is ${current_of(state)}, expected needle one`);
    if (shot_dir) await take_shot(`${shot_dir}/find-matches.png`);
    const mark = events.length;
    await press_keys(...ENTER);
    await wait_event(mark, badge_is(page_id, "NORMAL"), "normal mode after Enter");
    const kept = await in_active_tab(READ_HIGHLIGHTS);
    expect(total_painted(kept) === 5, `Enter dropped the highlights: ${JSON.stringify(kept)}`);
  });

  await run_case("n and N step through the matches in order, across the frame and the roots, and wrap", async () => {
    const order = ["needle one", "needle two", "needle three", "needle four", "needle five"];
    const step_to = async (key, expected) => {
      await press_keys(key);
      await wait_highlights((read) => current_of(read) === expected, `${key} to make ${expected} the current match`);
    };
    // The page of the previous case is still the active tab, with the search for "needle" kept.
    for (const expected of order.slice(1)) await step_to("n", expected);
    await step_to("n", "needle one");
    await step_to("N", "needle five");
    await step_to("N", "needle four");
  });

  await run_case("Escape clears every highlight, in the frame and the roots too, and keeps the page where the match put it", async () => {
    const page_id = "find_escape";
    await open_page("find_page", page_id, { new_tab: true });
    await press_keys("/needle");
    await wait_highlights((read) => total_painted(read) === 5, "the matches");
    await press_keys(" five");
    await wait_highlights((read) => current_of(read) === "needle five", "the match far below");
    // A scroll is reported after it ends, so the first report past 500 is the final one.
    await poll_until("the page to report its scroll to the far match", () => last_scroll_y(page_id) > 500);
    const scrolled_to = last_scroll_y(page_id);
    const mark_escape = events.length;
    await press_keys(...ESCAPE);
    // Race: the highlights clear as the line ends, but the frame stays until it hands back its late keys, and the barrier refuses an open line.
    await wait_cmdline((line) => !line.open, "the search line to close after Escape");
    const state = await wait_highlights((read) => total_painted(read) === 0, "every highlight cleared");
    expect(Object.values(state.sheets).every((count) => count === 0), `a sheet was left behind: ${JSON.stringify(state.sheets)}`);
    await expect_absent(mark_escape, page_id, scroll_of(page_id), "the page scrolled back after Escape", { report_delay_ms: scroll_report_wait_ms });
    expect(last_scroll_y(page_id) === scrolled_to, `the page scrolled back to ${last_scroll_y(page_id)}`);
    // The query is kept as the last search, so n paints its one match again.
    await press_keys("n");
    await wait_highlights((read) => current_of(read) === "needle five" && total_painted(read) === 1, "n painting the kept search again");
  });

  await run_case("Enter then / at once starts a new search that finds its matches", async () => {
    const page_id = "find_quick";
    await open_page("find_page", page_id, { new_tab: true });
    await type_search("/needle");
    await wait_highlights((read) => total_painted(read) === 5, "the matches");
    // Race: "/" and some of "four" reach the closing line's frame and come back over its port, the rest wait in the page.
    await press_keys(...ENTER, "/", "four");
    // A lost key leaves the line closed and empty. A product race leaves it open and holding four.
    await wait_highlights((read) => total_painted(read) === 1 && current_of(read) === "needle four", "the second search painting needle four").catch(async (error) => {
      throw new Error(`${error.message}, command line ${JSON.stringify(await read_cmdline_state())}`);
    });
    await press_keys(...ESCAPE);
    await wait_highlights((read) => total_painted(read) === 0, "every highlight cleared");
  });

  // Each current match's box, with the window it sits in and the frame around it, read in the page's own world.
  const READ_CURRENT_BOXES = `JSON.parse(window.wrappedJSObject.eval(${JSON.stringify(`JSON.stringify((() => {
    const box_in = (owner) => {
      const highlight = owner?.defaultView.CSS.highlights.get("oasis-find-current");
      let found;
      highlight?.forEach((range) => { const rect = range.getBoundingClientRect(); found = { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right, view_width: owner.defaultView.innerWidth, view_height: owner.defaultView.innerHeight }; });
      return found;
    };
    const frame = document.getElementById("frame");
    const frame_rect = frame?.getBoundingClientRect();
    return { top: box_in(document), inner: box_in(frame?.contentDocument), frame: frame_rect && { top: frame_rect.top, bottom: frame_rect.bottom }, view_width: innerWidth, view_height: innerHeight };
  })())`)}))`;

  for (const page_id of ["find_scroll", "find_scroll_smooth"]) await run_case(`n and N bring each match fully into view: above, below, in a sideways scroller and in a frame (${page_id})`, async () => {
    await open_page("find_scroll", page_id, { new_tab: true });
    await press_keys("/marker");
    await wait_highlights((read) => current_of(read) !== "", "the first marker painted");
    await press_enter_and_wait_for_close();
    const fully_visible = (boxes) => {
      const outer = boxes.top ?? boxes.inner;
      if (!outer) return "no current match";
      const inside = (box, width, height) => box.top >= 0 && box.bottom <= height && box.left >= 0 && box.right <= width;
      if (boxes.top && !inside(boxes.top, boxes.view_width, boxes.view_height)) return `the page box ${JSON.stringify(boxes.top)} is outside the window`;
      if (boxes.inner) {
        const inner = boxes.inner;
        if (!inside(inner, inner.view_width, inner.view_height)) return `the frame's match ${JSON.stringify(inner)} is outside the frame`;
        if (boxes.frame.top + inner.top < 0 || boxes.frame.top + inner.bottom > boxes.view_height) return `the frame's match is outside the window, frame at ${boxes.frame.top}`;
      }
      return undefined;
    };
    // Around the four matches twice, so each is reached from below and from above.
    // The scroll may still be moving when the match changes, so the box is read until it sits inside the window.
    const step_and_check = async (key, step) => {
      await press_and_wait_for_new_current(key);
      let problem = "not read";
      await poll_until(`the match to sit fully in view after ${key} number ${step + 1}`, async () => !(problem = fully_visible(await in_active_tab(READ_CURRENT_BOXES))), { timeout_ms: 5000 }).catch(() => undefined);
      expect(!problem, `after ${key} number ${step + 1}: ${problem}`);
    };
    for (let step = 0; step < 8; step++) await step_and_check("n", step);
    for (let step = 0; step < 4; step++) await step_and_check("N", step);
  });

  await run_case("a match already visible in a short scrollable frame does not scroll the frame while the line is open or after Enter", async () => {
    const page_id = "find_frame_visible";
    await open_page("find_frame_visible", page_id, { new_tab: true });
    // The frame has no reporter, so a scroll listener in it records any scroll, and a read after the paint and after Enter finds it.
    await in_active_tab(`(() => { const frame = document.getElementById("frame").contentWindow; window.frame_scrolls = 0; frame.addEventListener("scroll", () => window.frame_scrolls++); return true; })()`);
    await press_keys("/marker");
    await wait_highlights((read) => total_painted(read) === 1, "the match in the frame");
    const frame_scroll = () => in_active_tab(`document.getElementById("frame").contentWindow.scrollY`);
    const frame_scroll_events = () => in_active_tab(`window.frame_scrolls`);
    expect((await frame_scroll()) === 0 && (await frame_scroll_events()) === 0, `the frame scrolled to ${await frame_scroll()} while typing`);
    await press_enter_and_wait_for_close();
    await barrier(page_id);
    expect((await frame_scroll()) === 0 && (await frame_scroll_events()) === 0, `the frame scrolled to ${await frame_scroll()} after Enter`);
  });

  const selection_is = (page_id, text) => (event) => event.type === "selection" && event.page_id === page_id && event.text === text;
  const select_in_page = (text) => in_active_tab(`window.find(${JSON.stringify(text)})`);

  await run_case("a frame and a root that leave the page mid-search do not break it, while typing or on n", async () => {
    const page_id = "find_gone";
    await open_page("find_page", page_id, { new_tab: true });
    await press_keys("/needl");
    await wait_highlights((read) => total_painted(read) === 5, "the first matches");
    await in_active_tab(`document.getElementById("frame").remove(); document.getElementById("open_host").remove();`);
    await press_keys("e");
    // one, four and five are left, and the frame's highlight is gone with its document.
    const state = await wait_highlights((read) => read.top_all.length + read.top_current.length === 3, "three matches after the frame and the open root left");
    expect(current_of(state) === "needle one", `the current match is ${current_of(state)}`);
    await press_enter_and_wait_for_close();
    await press_keys("n");
    const after_n = await wait_highlights((read) => current_of(read) === "needle four", "n onto needle four");
    expect(after_n.top_all.length + after_n.top_current.length === 3, `painted ${JSON.stringify(after_n)}`);
  });

  // The toast text sits in a closed shadow root. The extension's own world reads it with openOrClosedShadowRoot.
  const READ_TOAST = `(() => {
    const host = [...document.documentElement.children].find((child) => child.style.zIndex === "2147483645");
    return host ? host.openOrClosedShadowRoot.querySelector(".desertfox-toast")?.textContent ?? "" : "";
  })()`;
  async function wait_toast(pattern, what) {
    const seen = new Set();
    let found;
    try {
      await poll_until(what, async () => {
        const text = await in_active_tab(READ_TOAST);
        if (text) seen.add(text);
        if (pattern.test(text)) found = text;
        return found !== undefined;
      }, { timeout_ms: 5000 });
    } catch (error) {
      throw new Error(`${error.message}, the toasts seen were ${JSON.stringify([...seen])}`);
    }
    return found;
  }
  // The 300 ms limit in find_scan.ts also counts the Worker start and the copy of the page text into it. This measures both on a page at the 4 million character cap.
  await run_case("the find worker starts and takes a 4 million character text well inside the time limit", async () => {
    const timings = await evaluate_in_background(rdp, extension_id, `(async () => {
      const answer_ms = (text) => new Promise((resolve, reject) => {
        const started = performance.now();
        const worker = new Worker(browser.runtime.getURL("find_worker.js"));
        worker.onmessage = () => { worker.terminate(); resolve(performance.now() - started); };
        worker.onerror = (event) => { worker.terminate(); reject(new Error(event.message)); };
        // A sticky regex tries one place only, so the time is the start and the copy, not the scan.
        worker.postMessage({ text, source: "b", flags: "gy" });
      });
      const large = "word ".repeat(800000);
      const median = (runs) => runs.sort((left, right) => left - right)[runs.length >> 1];
      const small_runs = [];
      const large_runs = [];
      for (let run = 0; run < 7; run++) {
        small_runs.push(await answer_ms("x"));
        large_runs.push(await answer_ms(large));
      }
      return { chars: large.length, small_ms: median(small_runs), large_ms: median(large_runs), large_max_ms: Math.max(...large_runs) };
    })()`);
    console.log(`find worker timings ${JSON.stringify(timings)}`);
    expect(timings?.chars === 4000000 && timings.large_ms < 300, `timings ${JSON.stringify(timings)}`);
  });

  await run_case("a regex past the time limit is stopped, Enter searches it as text, and the next search works", async () => {
    const page_id = "find_timeout";
    await open_page("find_page", page_id, { new_tab: true });
    // No match as a regex, and seconds of backtracking over the run of "a" without the limit. As text it finds its own characters at the end.
    await in_active_tab(`document.body.textContent = ${JSON.stringify("a".repeat(60000) + " a.*b.*c(?=Q)")}; true`);
    const started = Date.now();
    await press_keys("/");
    await type_in_line("a.*b.*c(?=Q)");
    const answered = await Promise.race([in_active_tab("document.title").then(() => true), sleep(5000).then(() => false)]);
    expect(answered, "the tab did not answer within 5 seconds of a slow regex");
    let mark = events.length;
    await press_keys(...ENTER);
    await wait_event(mark, badge_is(page_id, "NORMAL"), "normal mode after Enter");
    await wait_highlights((read) => total_painted(read) === 1, "the pattern found as text");
    expect(Date.now() - started < 15000, `the search took ${Date.now() - started} ms`);
    await press_keys("n");
    await wait_toast(/^1 of 1, wrapped \(too slow as a regex, searched as text\)$/, "the toast with the text fallback note");
    await press_keys("/a{3}");
    await wait_cmdline((line) => line.open && line.value === "a{3}", "the search line to hold a{3}");
    mark = events.length;
    await press_keys(...ENTER);
    await wait_event(mark, badge_is(page_id, "NORMAL"), "normal mode after the second Enter");
    await press_keys("n");
    await wait_toast(/ of 20000$/, "the toast of the regex search after the timeout");
    await press_keys(...ESCAPE);
    await wait_highlights((read) => total_painted(read) === 0, "the highlights cleared");
  });

  // The selection, else the caret mode cell from its start to its end.
  const READ_SELECTION = `(() => { const s = getSelection(); const cell = s.rangeCount ? undefined : ${shown_range_in()}; if (cell) return { text: String(cell), anchor: cell.startContainer.data?.slice(0, 20), anchor_offset: cell.startOffset, focus: cell.endContainer.data?.slice(0, 20), focus_offset: cell.endOffset }; return { text: String(s), anchor: s.anchorNode?.data?.slice(0, 20), anchor_offset: s.anchorOffset, focus: s.focusNode?.data?.slice(0, 20), focus_offset: s.focusOffset }; })()`;
  const mode_badge = (page_id) => events.filter((event) => event.type === "indicator" && event.page_id === page_id).at(-1)?.label;
  // Polls the page selection until it passes `predicate`, so the case reads it after the caret has moved and not on a timer.
  const wait_read = (predicate, what) => poll_reads(() => in_active_tab(READ_SELECTION), predicate, what);

  await run_case("visual /foo then Enter grows the selection to the match and keeps the anchor, and Escape on the line leaves selection and mode as they were", async () => {
    const page_id = "find_vis_enter";
    await open_page("caret", page_id, { new_tab: true });
    let mark = events.length;
    await press_keys("V");
    await wait_event(mark, badge_is(page_id, "VISUAL"), "the VISUAL badge");
    await wait_event(mark, selection_is(page_id, "c"), "the selection on the first character");
    const before = await in_active_tab(READ_SELECTION);
    // Escape first: the line closes, the selection and the mode stay.
    await type_search("/foo", ", the search before Escape");
    await press_keys(...ESCAPE);
    await wait_cmdline((line) => !line.open, "the search line to close after Escape");
    await poll_until("the VISUAL badge to return after Escape", () => mode_badge(page_id) === "VISUAL");
    await barrier(page_id);
    const after_escape = await in_active_tab(READ_SELECTION);
    expect(JSON.stringify(after_escape) === JSON.stringify(before), `Escape changed the selection from ${JSON.stringify(before)} to ${JSON.stringify(after_escape)}`);
    // Enter: the caret end goes to the match, the anchor stays.
    await type_search("/foo", ", the search after Escape");
    mark = events.length;
    await press_enter_and_wait_for_close();
    await wait_event(mark, (event) => is_selection_of(page_id)(event) && event.text.startsWith("caret ") && event.text.endsWith("f"), "the selection to grow to the match foo");
    await poll_until("the VISUAL badge to return after Enter", () => mode_badge(page_id) === "VISUAL");
    const grown = await in_active_tab(READ_SELECTION);
    expect(grown.anchor === before.anchor && grown.anchor_offset === before.anchor_offset, `the anchor moved: ${JSON.stringify(before)} then ${JSON.stringify(grown)}`);
    expect(grown.focus?.startsWith("foo bar") && grown.focus_offset <= 1, `the selection does not end on the match foo: ${JSON.stringify(grown)}`);
    expect(grown.text.startsWith("caret ") && grown.text.endsWith("f"), `the selected text is ${JSON.stringify(grown.text)}`);
    await escape_to_normal(page_id);
  });

  await run_case("* and # in normal mode toast N of M and paint the match, and in caret mode the caret moves to the match", async () => {
    const page_id = "find_star";
    await open_page("find_words", page_id, { new_tab: true });
    // With no caret, the word is the first one on the page, the h1 title "find_words". It is on the page four times.
    await press_keys("*");
    await wait_toast(/^2 of 4$/, "the toast for *");
    let state = await wait_highlights((read) => current_of(read) === "find_words aa", "* painting the next match");
    expect(total_painted(state) === 4, `${total_painted(state)} ranges painted, expected 4`);
    await press_keys(...ESCAPE);
    await wait_highlights((read) => total_painted(read) === 0, "the highlights cleared");
    await press_keys("#");
    // After * and Escape the page position is the match aa, so # goes back one match to the title.
    await wait_toast(/^1 of 4$/, "the toast for #");
    await wait_highlights((read) => current_of(read).startsWith("find_words find_star"), "# painting the match before aa, the title");
    await press_keys(...ESCAPE);
    await wait_highlights((read) => total_painted(read) === 0, "the highlights cleared");
    const mark = events.length;
    await press_keys("gV");
    await wait_event(mark, badge_is(page_id, "CARET"), "the CARET badge");
    await wait_event(mark, selection_is(page_id, "f"), "the caret on the h1 title");
    await press_keys("*");
    await wait_toast(/^2 of 4$/, "the toast for * in caret mode");
    await wait_read((read) => read.anchor === "find_words aa" && read.anchor_offset === 0, "the caret on the match aa");
    expect(mode_badge(page_id) === "CARET", `the badge is ${mode_badge(page_id)}, expected CARET`);
    await press_keys(...ESCAPE);
  });

  await run_case("n finds a match that a page script added after the search", async () => {
    const page_id = "find_watch";
    await open_page("find_words", page_id, { new_tab: true });
    await press_keys("/find_words");
    await wait_highlights((read) => total_painted(read) === 4, "the four matches");
    await press_enter_and_wait_for_close();
    await in_active_tab(`const added = document.createElement("p"); added.textContent = "find_words added"; document.body.append(added); true`);
    let reached = false;
    for (let press = 0; press < 5 && !reached; press++) {
      reached = current_of(await press_and_wait_for_new_current("n")) === "find_words added";
    }
    expect(reached, "five presses of n never reached the added match");
    expect(/of 5/.test(await wait_toast(/of 5/, "the toast with five matches")), "the toast does not count five matches");
  });

  // The page /find_words has "find_words" in the h1 title and in the paragraphs aa, bb and cc, in that order.
  const paste_ctrl_v = ["-M", "ctrl", "v", "-m", "ctrl"];
  const collapse_at = async (text) => {
    await select_in_page(text);
    await in_active_tab(`(() => { const s = getSelection(); s.collapse(s.anchorNode, 0); return true; })()`);
  };
  const start_visual = async (page_id) => {
    const mark = events.length;
    await press_keys("V");
    await wait_event(mark, badge_is(page_id, "VISUAL"), "the VISUAL badge");
    await wait_event(mark, selection_is(page_id, "f"), "the selection on the f of find_words");
  };
  // A visual search from the title: the text goes into the line, and Enter moves the caret end to the match.
  const search_in_visual = async (typed) => {
    await type_search(typed);
    await press_enter_and_wait_for_close();
  };
  const on_match = (name) => (read) => read.focus === `find_words ${name}` && read.focus_offset <= 1;

  await run_case("visual n and N move the caret end between matches, keep the anchor and select the match's first character", async () => {
    const page_id = "find_vis_nN";
    await open_page("find_words", page_id, { new_tab: true });
    await start_visual(page_id);
    const anchor_before = await in_active_tab(READ_SELECTION);
    await search_in_visual("/find_words");
    let state = await wait_read(on_match("aa"), "Enter to put the caret end on aa");
    await press_keys("n");
    state = await wait_read(on_match("bb"), "n to put the caret end on bb");
    expect(state.anchor === anchor_before.anchor && state.anchor_offset === anchor_before.anchor_offset, `n moved the anchor: ${JSON.stringify(state)}`);
    expect(state.text.endsWith("f") && state.text.includes("find_words aa"), `the selected text is ${JSON.stringify(state.text)}`);
    expect(mode_badge(page_id) === "VISUAL", `the badge is ${mode_badge(page_id)}`);
    await press_keys("N");
    state = await wait_read((read) => on_match("aa")(read) && read.anchor === anchor_before.anchor, "N to put the caret end back on aa");
    expect(!state.text.includes("find_words bb"), `N left the selection at ${JSON.stringify(state.text)}`);
  });

  await run_case("caret n and N move the caret between matches", async () => {
    const page_id = "find_caret_nN";
    await open_page("find_words", page_id, { new_tab: true });
    const mark = events.length;
    await press_keys("gV");
    await wait_event(mark, selection_is(page_id, "f"), "the caret on the f of find_words");
    await press_keys("/");
    await type_in_line("find_words");
    await press_enter_and_wait_for_close();
    await wait_read(on_match("aa"), "Enter to put the caret on aa");
    await press_keys("n");
    await wait_read(on_match("bb"), "n to put the caret on bb");
    await press_keys("N");
    const state = await wait_read(on_match("aa"), "N to put the caret back on aa");
    expect(state.text === "f", `the caret is on ${JSON.stringify(state.text)}, expected a single character`);
    expect(mode_badge(page_id) === "CARET", `the badge is ${mode_badge(page_id)}`);
    await escape_to_normal(page_id);
  });

  // A count goes straight to the match that many single steps reach: one toast, and none for the matches on the way. The recorder watches the toast's closed root from the extension's world.
  const RECORD_TOASTS = `(() => {
    const host = [...document.documentElement.children].find((child) => child.style.zIndex === "2147483645");
    const root = host.openOrClosedShadowRoot;
    window.__find_toasts = [];
    new MutationObserver(() => { const text = root.querySelector(".desertfox-toast")?.textContent ?? ""; if (text && window.__find_toasts.at(-1) !== text) window.__find_toasts.push(text); }).observe(root, { subtree: true, childList: true, characterData: true });
    return true;
  })()`;
  const READ_RECORDED_TOASTS = `window.__find_toasts`;

  await run_case("3n and 3N go straight to the match three steps on, wrapping at the ends, with one toast", async () => {
    const page_id = "find_count_nN";
    await open_page("find_words", page_id, { new_tab: true });
    await press_keys("/find_words");
    await wait_cmdline((line) => line.open && line.value === "find_words", "the search line to hold find_words");
    await press_enter_and_wait_for_close();
    await press_keys("n");
    await wait_toast(/^2 of 4$/, "n to the second match");
    await in_active_tab(RECORD_TOASTS);
    await press_keys("3n");
    await poll_until("the toast of 3n", async () => (await in_active_tab(READ_RECORDED_TOASTS)).length > 0, { timeout_ms: 5000 });
    await barrier(page_id);
    expect(JSON.stringify(await in_active_tab(READ_RECORDED_TOASTS)) === JSON.stringify(["1 of 4, wrapped"]), `3n toasted ${JSON.stringify(await in_active_tab(READ_RECORDED_TOASTS))}`);
    await wait_highlights((read) => current_of(read).startsWith("find_words find_count"), "the title match current after 3n");
    await in_active_tab(`window.__find_toasts.length = 0; true`);
    await press_keys("3N");
    await poll_until("the toast of 3N", async () => (await in_active_tab(READ_RECORDED_TOASTS)).length > 0, { timeout_ms: 5000 });
    await barrier(page_id);
    expect(JSON.stringify(await in_active_tab(READ_RECORDED_TOASTS)) === JSON.stringify(["2 of 4, wrapped"]), `3N toasted ${JSON.stringify(await in_active_tab(READ_RECORDED_TOASTS))}`);
    await in_active_tab(`window.__find_toasts.length = 0; true`);
    await press_keys("2n");
    await poll_until("the toast of 2n", async () => (await in_active_tab(READ_RECORDED_TOASTS)).length > 0, { timeout_ms: 5000 });
    await barrier(page_id);
    expect(JSON.stringify(await in_active_tab(READ_RECORDED_TOASTS)) === JSON.stringify(["4 of 4"]), `2n toasted ${JSON.stringify(await in_active_tab(READ_RECORDED_TOASTS))}`);
  });

  await run_case("3* goes to the third match from the word", async () => {
    const page_id = "find_count_star";
    await open_page("find_words", page_id, { new_tab: true });
    await press_keys("3*");
    await wait_toast(/^4 of 4$/, "the toast for 3*");
    await wait_highlights((read) => current_of(read) === "find_words cc", "3* painting the last match");
    await press_keys(...ESCAPE);
  });

  await run_case("visual 2n moves the caret end two matches on and keeps the anchor", async () => {
    const page_id = "find_count_visual";
    await open_page("find_words", page_id, { new_tab: true });
    await start_visual(page_id);
    const anchor_before = await in_active_tab(READ_SELECTION);
    await search_in_visual("/find_words");
    await wait_read(on_match("aa"), "Enter to put the caret end on aa");
    await press_keys("2n");
    const state = await wait_read(on_match("cc"), "2n to put the caret end on cc");
    expect(state.anchor === anchor_before.anchor && state.anchor_offset === anchor_before.anchor_offset, `2n moved the anchor: ${JSON.stringify(state)}`);
    expect(mode_badge(page_id) === "VISUAL", `the badge is ${mode_badge(page_id)}`);
  });

  await run_case("visual N with the anchor after the match flips the selection and includes the match's first character, and n wraps with the selection following", async () => {
    const page_id = "find_vis_flip";
    await open_page("find_words", page_id, { new_tab: true });
    await collapse_at("find_words cc");
    await start_visual(page_id);
    await search_in_visual("?find_words");
    // The page selection is always in document order, so a flipped selection reads by its text: the match first, the anchor's first character last.
    await wait_read((read) => read.text === "find_words bb\n\nf", "? Enter to select from bb to the anchor");
    await press_keys("n");
    await wait_read((read) => read.text.startsWith("find_words aa") && read.text.endsWith("f") && read.text.includes("find_words bb"), "n to wrap back to aa");
    await press_keys("N");
    await wait_read((read) => read.text === "find_words bb\n\nf", "N to select from bb to the anchor again");
  });

  await run_case("visual y after n copies the text up to and including the match's first character", async () => {
    const page_id = "find_vis_yank";
    await open_page("find_words", page_id, { new_tab: true });
    await start_visual(page_id);
    await search_in_visual("/find_words");
    await wait_read(on_match("aa"), "Enter to put the caret end on aa");
    await press_keys("n");
    const expected = (await wait_read(on_match("bb"), "n to put the caret end on bb")).text.replace(/\s+/g, " ").trim();
    expect(expected.endsWith("find_words aa f"), `the selection is ${JSON.stringify(expected)}`);
    // The page reports a toast only when one appears, and the toast of n may still be up, so the text is read.
    await press_keys("y");
    await wait_toast(/^Copied /, "the copied toast");
    await escape_to_normal(page_id);
    const mark = events.length;
    await press_keys("gi");
    await wait_event(mark, badge_is(page_id, "INSERT"), "the INSERT badge after gi");
    await press_keys(...paste_ctrl_v);
    const pasted = await wait_event(mark, (event) => event.type === "input" && event.page_id === page_id, "the pasted text");
    expect(pasted.value.replace(/\s+/g, " ").trim() === expected, `y copied ${JSON.stringify(pasted.value)}, expected ${JSON.stringify(expected)}`);
  });

  await run_case("visual n steps from the caret after j moved it past matches, and not back to the last match", async () => {
    const page_id = "find_vis_caret";
    await open_page("find_words", page_id, { new_tab: true });
    await start_visual(page_id);
    await search_in_visual("/find_words");
    let state = await wait_read((read) => read.focus === "find_words aa", "Enter to put the caret end on aa");
    for (const key of ["j", "j", "l"]) await press_and_wait_for_move(page_id, key, `${key} to move the caret`);
    state = await in_active_tab(READ_SELECTION);
    expect(state.focus === "find_words cc", `after j j l ${JSON.stringify(state)}`);
    await press_keys("n");
    await wait_read((read) => read.focus?.startsWith("find_words find_vis_") && read.focus_offset <= 1, "n to wrap to the title and not back to bb");
  });

  await run_case("a click in visual mode ends it at the next key, and n then steps from the click in caret mode", async () => {
    const page_id = "find_vis_click";
    await open_page("find_words", page_id, { new_tab: true });
    await start_visual(page_id);
    await search_in_visual("/find_words");
    await wait_read(on_match("aa"), "Enter to put the caret end on aa");
    // A click collapses the page selection onto the clicked text. The session takes it at the next key, so the wait is for the page's own report of the collapse.
    const mark_click = events.length;
    await in_active_tab(`(() => { const text = [...document.querySelectorAll("p")].find((p) => p.textContent === "find_words bb").firstChild; getSelection().collapse(text, 0); return true; })()`);
    await wait_event(mark_click, (event) => is_selection_of(page_id)(event) && event.text === "", "the page to report the collapsed selection");
    // The click ends visual mode, as in vim, so n runs in caret mode from the click on bb and goes on to cc.
    const mark = events.length;
    await press_keys("n");
    await wait_event(mark, badge_is(page_id, "CARET"), "the CARET badge after the click");
    await wait_read((read) => read.text === "f" && read.anchor === "find_words cc", "n to go from the click on bb to the caret on cc");
  });

  await run_case("/ after a click in visual mode searches in caret mode from the clicked text, not from the caret the session held before", async () => {
    const page_id = "find_vis_open_click";
    await open_page("find_words", page_id, { new_tab: true });
    await start_visual(page_id);
    await in_active_tab(`(() => { const text = [...document.querySelectorAll("p")].find((p) => p.textContent === "find_words cc").firstChild; getSelection().collapse(text, 1); return true; })()`);
    await wait_read((read) => read.focus === "find_words cc", "the page to hold the click");
    const mark = events.length;
    await search_in_visual("/find_words");
    // The / key takes the click first, so the search runs in caret mode.
    await wait_event(mark, badge_is(page_id, "CARET"), "the CARET badge after the click");
    // The caret is one character into cc, so the next match wraps to the title. From the stale caret on the title it would be aa.
    await wait_read((read) => read.focus?.startsWith("find_words find_vis_") && read.focus_offset <= 1, "the search to wrap to the title");
  });

  // Guard: search skips field text and never focuses or selects, so no focus event can switch the mode to insert. Vimium needs PostFindMode for this. A later change that makes fields searchable must keep these asserts.
  const READ_FIELD_STATE = `JSON.stringify({ active: document.activeElement.tagName, selection: getSelection().toString(), input_collapsed: document.getElementById("f").selectionStart === document.getElementById("f").selectionEnd, textarea_collapsed: document.getElementById("t").selectionStart === document.getElementById("t").selectionEnd, input: document.getElementById("f").value, textarea: document.getElementById("t").value, editable: document.getElementById("e").textContent })`;
  const FIELD_STATE_AT_START = JSON.stringify({ active: "BODY", selection: "", input_collapsed: true, textarea_collapsed: true, input: "needle in input", textarea: "needle in textarea", editable: "needle in editable" });
  async function expect_find_leaves_fields_alone(page_id) {
    const mark = events.length;
    await press_keys("/needle");
    const state = await wait_highlights((read) => total_painted(read) === 2, "the two paragraphs painted and no field");
    expect(current_of(state) === "needle one", `the current match is ${current_of(state)}, expected needle one`);
    await press_enter_and_wait_for_close();
    await press_and_wait_for_new_current("n");
    await press_and_wait_for_new_current("N");
    await press_and_wait_for_new_current("n");
    // A hidden badge would pass the scan below, so wait for the NORMAL badge.
    await wait_event(mark, badge_is(page_id, "NORMAL"), "the NORMAL badge after the search");
    expect(await in_active_tab(READ_FIELD_STATE) === FIELD_STATE_AT_START, `a field took focus, selection or text: ${await in_active_tab(READ_FIELD_STATE)}`);
    // An empty label is the badge hiding while the search line is open.
    const switched = events.slice(mark).find((event) => event.type === "indicator" && event.page_id === page_id && event.label !== "NORMAL" && event.label !== "");
    expect(!switched, `the mode left normal during search: ${JSON.stringify(switched)}`);
  }

  await run_case("/, n and N never focus a field or switch to insert mode", async () => {
    const page_id = "find_field_plain";
    await open_page("find_field", page_id, { new_tab: true });
    await expect_find_leaves_fields_alone(page_id);
  });

  await run_case("/, n and N after a field was focused and left leave the fields alone", async () => {
    const page_id = "find_field_after_focus";
    await open_page("find_field", page_id, { new_tab: true });
    const mark = events.length;
    await in_active_tab(`document.getElementById("f").focus()`);
    await wait_event(mark, badge_is(page_id, "INSERT"), "the INSERT badge after the input took focus");
    await escape_to_normal(page_id);
    expect(await in_active_tab(READ_FIELD_STATE) === FIELD_STATE_AT_START, `Escape left the input focused: ${await in_active_tab(READ_FIELD_STATE)}`);
    await expect_find_leaves_fields_alone(page_id);
  });

  // The link that holds the focus, by id, in open and closed roots too, and "" for the page itself.
  const focused_link = () => in_active_tab(`(() => { let at = document.activeElement; while (at?.openOrClosedShadowRoot?.activeElement) at = at.openOrClosedShadowRoot.activeElement; return at?.localName === "a" ? at.id : at === document.body ? "" : at?.localName; })()`);
  const wait_focus = (wanted, what) => poll_reads(focused_link, (read) => read === wanted, what);
  const SHIFT_ENTER = ["-M", "shift", "-k", "Return", "-m", "shift"];
  const CTRL_ENTER = ["-M", "ctrl", "-k", "Return", "-m", "ctrl"];
  const opened = (id) => (event) => event.type === "tree_read" && event.page_id === id;
  const OPEN_SETTLE_MS = 1000;
  const search_for = async (page_id, text) => {
    await open_page("find_link", page_id, { new_tab: true });
    await type_search(`/${text}`);
    await wait_highlights((read) => read.top_current.length === 1, `the match of ${text}`);
  };
  // Nothing opened from the page, here or in a tab, and it is still the page of the active tab.
  const expect_nothing_opened = async (mark, page_id, what) => {
    await sleep(OPEN_SETTLE_MS);
    const other = events.slice(mark).find((event) => event.type === "tree_read" && event.page_id?.startsWith(`${page_id}_`));
    expect(!other, `${what} opened ${other?.page_id}`);
    expect((await in_active_tab("document.title")).includes(page_id), `${what} left the page`);
  };
  const expect_still_active = async (page_id) => expect((await in_active_tab("location.pathname + location.search")).endsWith(`find_link?id=${page_id}`), "the new tab came to the front");

  await run_case("Enter ends a search on a link and focuses it, and a second Enter 100 ms later opens it", async () => {
    const page_id = "find_link_enter";
    await search_for(page_id, "kilo");
    const mark = events.length;
    await press_enter_and_wait_for_close();
    await wait_focus("one", "the link of the match to hold the focus");
    if (shot_dir) await take_shot(`${shot_dir}/find-link-focus.png`);
    await expect_nothing_opened(mark, page_id, "the first Enter");
    await press_keys(...ENTER);
    await wait_event(mark, opened(`${page_id}_one`), "the second Enter to open the link");

    await search_for("find_link_quick", "kilo");
    const mark_quick = events.length;
    await press_keys(...ENTER, "-s", "100", ...ENTER);
    await wait_event(mark_quick, opened("find_link_quick_one"), "a quick second Enter to open the link");
  });

  await run_case("holding the Enter that ends a search does not open the link", async () => {
    const page_id = "find_link_held";
    await search_for(page_id, "kilo");
    const mark = events.length;
    await press_keys("-P", "Return", "-s", "1500", "-p", "Return");
    await wait_focus("one", "the link of the match to hold the focus");
    await expect_nothing_opened(mark, page_id, "the held Enter");
    await press_keys(...ENTER);
    await wait_event(mark, opened(`${page_id}_one`), "a new Enter to open the link");
  });

  await run_case("Shift+Enter on the match's link opens a background tab and the page does not hear it, and Ctrl+Enter stays Firefox's own", async () => {
    const page_id = "find_link_tab";
    await search_for(page_id, "kilo");
    await press_enter_and_wait_for_close();
    await wait_focus("one", "the link of the match to hold the focus");
    const windows = () => evaluate_in_background(rdp, extension_id, "browser.windows.getAll().then((all) => all.length)");
    const windows_before = await windows();
    let mark = events.length;
    await press_keys(...SHIFT_ENTER);
    await wait_event(mark, opened(`${page_id}_one`), "Shift+Enter to open the link");
    await expect_still_active(page_id);
    expect((await windows()) === windows_before, "Shift+Enter opened a window");
    expect((await in_active_tab("document.documentElement.dataset.heard")) === "", "the page heard Shift+Enter");
    mark = events.length;
    await press_keys(...CTRL_ENTER);
    await wait_event(mark, opened(`${page_id}_one`), "Ctrl+Enter to open the link");
    await expect_still_active(page_id);
    expect((await in_active_tab("document.documentElement.dataset.heard")) === "ctrl ", "Ctrl+Enter did not reach the page");
  });

  await run_case("n and N move the focus with the match: off a link, into open and closed roots, not into a frame, and with no scroll of its own", async () => {
    const page_id = "find_link_steps";
    await search_for(page_id, "kilo");
    await press_enter_and_wait_for_close();
    await wait_focus("one", "the first link to hold the focus");
    let mark = events.length;
    await press_keys("n");
    await wait_focus("", "the focus to leave the link at a match outside any link");
    await press_keys(...ENTER);
    await expect_nothing_opened(mark, page_id, "Enter on a match outside any link");
    await press_keys("n");
    await wait_focus("open", "the link in the open root to hold the focus");
    await press_keys("n");
    await wait_focus("closed", "the link in the closed root to hold the focus");
    await press_keys("n");
    await wait_highlights((read) => current_of(read) === "kilo frame", "the match in the frame");
    await wait_focus("", "the focus to stay out of the frame");
    await press_keys("n");
    await wait_focus("far", "the link far below to hold the focus");
    const placed = await in_active_tab(`(() => { const box = document.getElementById("far").getBoundingClientRect(); return box.top >= 0 && box.bottom <= innerHeight; })()`);
    expect(placed, "the link far below is out of view");
    await press_keys("N", "N");
    await wait_focus("closed", "N to go back to the closed root");
    mark = events.length;
    await press_keys(...ENTER);
    await wait_event(mark, opened(`${page_id}_closed`), "Enter to open the link in the closed root");
  });

  await run_case("Enter opens a link in an open shadow root", async () => {
    const page_id = "find_link_root";
    await search_for(page_id, "kilo open");
    await press_enter_and_wait_for_close();
    await wait_focus("open", "the link in the open root to hold the focus");
    const mark = events.length;
    await press_keys(...ENTER);
    await wait_event(mark, opened(`${page_id}_open`), "Enter to open the link in the open root");
  });

  await run_case("a search typed inside a frame, with its line in the top page, focuses the frame's link, and Enter opens it there", async () => {
    const page_id = "find_link_in_frame";
    await open_page("find_link", page_id, { new_tab: true });
    await in_active_tab(`document.getElementById("frame").contentWindow.focus(); 0`);
    await poll_until("the frame to show its FRAME badge", async () => (await in_active_tab(`document.querySelector("[data-desertfox-mode]")?.getAttribute("data-desertfox-mode") ?? ""`)).includes("FRAME"));
    await type_search("/kilo");
    await wait_highlights((read) => read.frame_current.length === 1 && read.top_all.length === 0, "the match of the frame's own search");
    await press_enter_and_wait_for_close();
    const in_frame = (code) => in_active_tab(`(() => { const inner = document.getElementById("frame").contentDocument; return ${code}; })()`);
    await poll_reads(() => in_frame("inner.hasFocus() && inner.activeElement.id"), (read) => read === "frame", "the frame's link to hold the focus");
    await press_keys(...ENTER);
    await poll_reads(() => in_frame("inner.location.search"), (read) => read === `?id=${page_id}_frame`, "Enter to open the link in the frame");
  });

  await run_case("a search for ordinary text focuses nothing, and neither does a match that only ends in a link", async () => {
    const page_id = "find_link_text";
    for (const text of ["kilo plain", "before kilo"]) {
      await search_for(page_id, text);
      const mark = events.length;
      await press_enter_and_wait_for_close();
      await press_keys(...ENTER);
      await expect_nothing_opened(mark, page_id, `Enter after a search for ${text}`);
      expect((await focused_link()) === "", `the search for ${text} moved the focus`);
    }
  });

  await run_case("Escape after the search takes the focus off the link, so Enter opens nothing", async () => {
    const page_id = "find_link_escape";
    await search_for(page_id, "kilo");
    await press_enter_and_wait_for_close();
    await wait_focus("one", "the link of the match to hold the focus");
    const mark = events.length;
    await press_keys(...ESCAPE);
    await wait_focus("", "Escape to take the focus off the link");
    await press_keys(...ENTER);
    await expect_nothing_opened(mark, page_id, "Enter after Escape");
  });

  await run_case("in caret mode a search focuses no link, and Enter opens nothing", async () => {
    const page_id = "find_link_caret";
    await open_page("find_link", page_id, { new_tab: true });
    const mark = events.length;
    await press_keys("v");
    await wait_event(mark, badge_is(page_id, "CARET"), "the CARET badge");
    await type_search("/kilo");
    await press_enter_and_wait_for_close();
    await press_keys("n", "N");
    await wait_highlights((read) => current_of(read).startsWith("kilo"), "the match");
    expect((await focused_link()) === "", "the search took the focus in caret mode");
    await press_keys(...ENTER);
    await expect_nothing_opened(mark, page_id, "Enter in caret mode");
  });

  await run_case("after a search that finds nothing or ends with Escape, and after n once the match left the page, Enter opens no old link", async () => {
    const page_id = "find_link_nowhere";
    await search_for(page_id, "kilo one");
    await press_enter_and_wait_for_close();
    await wait_focus("one", "the link of the match to hold the focus");
    await in_active_tab(`document.getElementById("one").textContent = "gone"; 0`);
    const mark = events.length;
    await press_keys("n");
    await wait_toast(/Not found/, "n to find nothing");
    await wait_focus("", "the focus to leave the old link");
    await press_keys(...ENTER);
    await expect_nothing_opened(mark, page_id, "Enter after n found nothing");
    for (const [text, end] of [["nowhere", ENTER], ["kilo", ESCAPE]]) {
      const frame_page = `find_link_nowhere_${text}`;
      await open_page("find_link", frame_page, { new_tab: true });
      await in_active_tab(`document.getElementById("frame").contentWindow.focus(); 0`);
      await poll_until("the frame to show its FRAME badge", async () => (await in_active_tab(`document.querySelector("[data-desertfox-mode]")?.getAttribute("data-desertfox-mode") ?? ""`)).includes("FRAME"));
      const frame_focus = () => in_active_tab(`(() => { const inner = document.getElementById("frame").contentDocument; return inner.hasFocus() && inner.activeElement.id; })()`);
      await type_search("/kilo");
      await wait_highlights((read) => read.frame_current.length === 1, "the match in the frame");
      await press_enter_and_wait_for_close();
      await poll_reads(frame_focus, (read) => read === "frame", "the frame's link to hold the focus");
      await type_search(`/${text}`);
      await press_keys(...end);
      await wait_cmdline((line) => !line.open, "the search line to close");
      await poll_reads(frame_focus, (read) => read === "", "the frame to hold the focus with no link");
      await press_keys(...ENTER);
      await sleep(OPEN_SETTLE_MS);
      expect((await in_active_tab(`document.getElementById("frame").contentDocument.location.href`)) === "about:srcdoc", `Enter after /${text} opened the old link`);
    }
  });

  await run_case("Shift+Enter stays taken after another tab was shown, and is Firefox's once the focus has left the link and come back", async () => {
    const page_id = "find_link_return";
    await search_for(page_id, "kilo");
    await press_enter_and_wait_for_close();
    await wait_focus("one", "the link of the match to hold the focus");
    const tab_id = await evaluate_in_background(rdp, extension_id, "browser.tabs.query({ active: true, lastFocusedWindow: true }).then(([tab]) => tab.id)");
    const show = (code) => evaluate_in_background(rdp, extension_id, code);
    const other = await show("browser.tabs.create({ url: 'about:blank' }).then((tab) => tab.id)");
    await sleep(500);
    await show(`browser.tabs.update(${tab_id}, { active: true }).then(() => browser.tabs.remove(${other})).then(() => true)`);
    await poll_until("the page to hold the focus again", () => in_active_tab("document.hasFocus() && document.activeElement.id === 'one'"));
    let mark = events.length;
    await press_keys(...SHIFT_ENTER);
    await wait_event(mark, opened(`${page_id}_one`), "Shift+Enter to open the link");
    await expect_still_active(page_id);
    // Stands in for Firefox's new window: the page hears the key only when DesertFox leaves it, and cancels it.
    await in_active_tab(`document.addEventListener("keydown", (event) => event.shiftKey && event.key === "Enter" && event.preventDefault()); document.activeElement.blur(); document.getElementById("one").focus(); 0`);
    mark = events.length;
    await press_keys(...SHIFT_ENTER);
    await poll_until("the page to hear Shift+Enter", async () => (await in_active_tab("document.documentElement.dataset.heard")) === "shift ");
    await expect_nothing_opened(mark, page_id, "Shift+Enter on a link the search no longer holds");
  });

  // Item mode on ten cards, with a second link in card 3 and a link above the list. The box stands on card 0.
  const open_item_page = async (page_id) => {
    await open_page("item_list", page_id, { new_tab: true });
    await in_active_tab(`(() => {
      const add = (id, parent, first) => { const link = Object.assign(document.createElement("a"), { id, href: "#" + id, textContent: "extra " + id }); first ? parent.prepend(link) : parent.append(link); };
      add("side", document.querySelectorAll(".card")[3]);
      add("outside", document.body, true);
      return true;
    })()`);
    await press_keys("I");
    await wait_focus("c0", "the first item to hold the focus");
  };
  const search_in_items = async (text) => {
    await type_search(`/${text}`);
    await wait_highlights((read) => read.top_current.length === 1, `the match of ${text}`);
    await press_enter_and_wait_for_close();
  };
  const hash = () => in_active_tab("location.hash");
  const wait_hash = (wanted, what) => poll_reads(hash, (read) => read === wanted, what);
  const item_badge = () => in_active_tab(`document.querySelector("[data-desertfox-mode]")?.getAttribute("data-desertfox-mode") ?? ""`);

  await run_case("in item mode Enter opens the link the search landed on, in an item or outside every item, and j gives Enter back to the item", async () => {
    await open_item_page("find_item_enter");
    await search_in_items("extra side");
    await wait_focus("side", "the second link of the item to hold the focus");
    expect((await item_badge()) === "ITEM" && (await hash()) === "", "the search left item mode or opened something");
    if (shot_dir) await take_shot(`${shot_dir}/find-link-item.png`);
    await press_keys(...ENTER);
    await wait_hash("#side", "Enter to open the match's link");
    await press_keys("j");
    await wait_focus("c4", "j to go on from the match's item");
    await press_keys(...ENTER);
    await wait_hash("#c4", "Enter to open the item in the box");
    await search_in_items("extra outside");
    await wait_focus("outside", "the link above the list to hold the focus");
    await press_keys(...ENTER);
    await wait_hash("#outside", "Enter to open the link outside every item");
    await search_in_items("number");
    const first = Number((await poll_reads(focused_link, (read) => /^c\d$/.test(read), "the search to land on a title")).slice(1));
    await press_keys("n");
    await wait_focus(`c${first + 1}`, "n to land on the next title");
    await press_keys(...ENTER);
    await wait_hash(`#c${first + 1}`, "Enter to open the title n landed on");
  });

  await run_case("in item mode Shift+Enter and Ctrl+Enter open the match's link in a background tab, and a held Enter opens nothing", async () => {
    const page_id = "find_item_tab";
    await open_item_page(page_id);
    const tab_with = (end) => evaluate_in_background(rdp, extension_id, `browser.tabs.query({}).then((tabs) => tabs.filter((tab) => tab.url.endsWith(${JSON.stringify(end)}) && !tab.active).length)`);
    await type_search("/extra side");
    await wait_highlights((read) => read.top_current.length === 1, "the match");
    await press_keys("-P", "Return", "-s", "1500", "-p", "Return");
    await wait_focus("side", "the match's link to hold the focus");
    await sleep(300);
    expect((await hash()) === "", `the held Enter opened ${await hash()}`);
    for (const [name, keys, count] of [["Shift+Enter", SHIFT_ENTER, 1], ["Ctrl+Enter", CTRL_ENTER, 2]]) {
      await press_keys(...keys);
      await poll_until(`${name} to open the link in a background tab`, async () => (await tab_with(`${page_id}#side`)) === count);
      expect((await hash()) === "" && (await focused_link()) === "side", `${name} changed the page`);
    }
  });

  await run_case("in item mode Enter opens the item when the match is in no link, and after Escape on the line, and Escape after the search ends the mode", async () => {
    await open_item_page("find_item_plain");
    await search_in_items("extra side");
    await wait_focus("side", "the match's link to hold the focus");
    await search_in_items("snippet 5");
    await wait_focus("", "the focus to leave the old link");
    await press_keys(...ENTER);
    await wait_hash("#c0", "Enter to open the last item");
    await press_keys("j");
    await poll_reads(focused_link, (read) => /^c\d$/.test(read), "j to land on an item");
    const boxed = await focused_link();
    await type_search("/extra side");
    await wait_highlights((read) => read.top_current.length === 1, "the match");
    await press_keys(...ESCAPE);
    await wait_cmdline((line) => !line.open, "the search line to close after Escape");
    expect((await item_badge()) === "ITEM", "Escape on the line left item mode");
    await press_keys(...ENTER);
    await wait_hash(`#${boxed}`, "Enter to open the item after Escape on the line");
    await search_in_items("extra side");
    await wait_focus("side", "the match's link to hold the focus");
    await press_keys(...ESCAPE);
    await poll_until("normal mode after Escape", async () => (await item_badge()) !== "ITEM");
    await press_keys(...ENTER);
    await sleep(500);
    expect((await hash()) === `#${boxed}`, `Enter after Escape opened ${await hash()}`);
  });

  // One `n`, told by its toast ("2 of 4"), and the id of the link that holds the focus after it.
  const press_and_wait_for_focus_step = async (seen) => {
    const before = await in_active_tab(READ_TOAST);
    await press_keys("n");
    await poll_until("the toast of the step", async () => (await in_active_tab(READ_TOAST)) !== before);
    seen.push(await focused_link());
  };

  // The number of item boxes on screen, in the closed root of the overlay.
  const boxes_shown = () => in_active_tab(`[...document.documentElement.children].flatMap((child) => [...(child.openOrClosedShadowRoot?.querySelectorAll(".desertfox-item-box") ?? [])]).filter((box) => box.checkVisibility({ visibilityProperty: true }) && box.getBoundingClientRect().width > 0).length`);

  await run_case("in item mode a j that moves no box leaves the box and Enter with the found link below the list", async () => {
    await open_item_page("find_item_footer");
    await in_active_tab(`(() => {
      const gap = Object.assign(document.createElement("div"), { style: "height:3000px" });
      document.body.append(gap, Object.assign(document.createElement("a"), { id: "footer", href: "#footer", textContent: "extra footer" }));
      return true;
    })()`);
    await search_in_items("extra footer");
    await wait_focus("footer", "the footer link to hold the focus");
    await in_active_tab("scrollTo(0, document.documentElement.scrollHeight); 0");
    await press_keys("j");
    await sleep(500);
    expect((await focused_link()) === "footer" && (await boxes_shown()) === 1, "j moved the focus or took the box off the link");
    await press_keys(...ENTER);
    await wait_hash("#footer", "Enter to open the link with the focus ring");
  });

  await run_case("in item mode n onto plain text keeps the box and the focus of the current item, which Enter opens", async () => {
    await open_item_page("find_item_box");
    await search_in_items("snippet");
    await press_keys("j");
    await poll_reads(focused_link, (read) => /^c\d$/.test(read), "j to land on an item");
    const boxed = await focused_link();
    await poll_until("the box to show", async () => (await boxes_shown()) === 1);
    await press_and_wait_for_new_current("n");
    await sleep(500);
    expect((await boxes_shown()) === 1 && (await focused_link()) === boxed, "n took the box or the focus off the item");
    await press_keys(...ENTER);
    await wait_hash(`#${boxed}`, "Enter to open the boxed item");
  });

  await run_case("in item mode n through links and then onto plain text gives the focus back to the current item, which Enter opens", async () => {
    await open_item_page("find_item_through");
    await in_active_tab(`(() => {
      const cards = document.querySelectorAll(".card span");
      cards[1].innerHTML = cards[2].innerHTML = '<a href="#other">tango</a>';
      cards[0].textContent = cards[3].textContent = "tango";
      return true;
    })()`);
    await type_search("/tango");
    await wait_highlights((read) => total_painted(read) === 4, "the four matches");
    await press_enter_and_wait_for_close();
    await press_keys("j");
    await poll_reads(focused_link, (read) => /^c\d$/.test(read), "j to land on an item");
    const item = await focused_link();
    const seen = [];
    for (let step = 0; step < 4; step++) {
      await press_and_wait_for_focus_step(seen);
    }
    expect(seen.join() === `,,${item},${item}`, `the focus went through ${JSON.stringify(seen)}`);
    await press_keys(...ENTER);
    await wait_hash(`#${item}`, "Enter to open the current item");
  });

  const focused_id = () => in_active_tab(`document.activeElement === document.body ? "" : document.activeElement.id`);
  const wait_focused_id = (wanted) => poll_reads(focused_id, (read) => read === wanted, `the focus on ${wanted || "the page"}`);
  const clicked = async () => (await in_active_tab("document.documentElement.dataset.clicked")).trim();
  const CLICK_SETTLE_MS = 400;
  // Searches for "kilo <word>" and ends the line with Enter.
  const search_target = async (word) => {
    await in_active_tab(`document.documentElement.dataset.clicked = ""; 0`);
    await type_search(`/kilo ${word}`);
    await wait_highlights((read) => read.top_current.length === 1, `the match of ${word}`);
    await press_enter_and_wait_for_close();
  };

  await run_case("Enter after a search clicks what f clicks: a button, a summary, a role, a card, the button in it and a label", async () => {
    await open_page("find_target", "find_target_kinds", { new_tab: true });
    for (const [word, target] of [["btn", "btn"], ["sum", "sum"], ["role", "role"], ["tab", "tab"], ["card", "card"], ["inner", "inner"], ["pointer", "pointer"], ["held", "held"], ["label", "label"]]) {
      await search_target(word);
      await wait_focused_id(target);
      await sleep(CLICK_SETTLE_MS);
      expect((await clicked()) === "", `the first Enter clicked ${await clicked()} for ${word}`);
      if (word === "role") {
        if (shot_dir) await take_shot(`${shot_dir}/find-target-role.png`);
        await press_keys(...SHIFT_ENTER);
        await sleep(CLICK_SETTLE_MS);
        expect(!(await clicked()).includes("role"), "Shift+Enter clicked an element that is no link");
        await in_active_tab(`document.documentElement.dataset.clicked = ""; 0`);
      }
      await press_keys(...ENTER);
      await poll_reads(clicked, (read) => read !== "", `Enter to click ${target}`);
      await sleep(CLICK_SETTLE_MS);
      expect((await clicked()) === target, `Enter clicked ${await clicked()} and not ${target} once`);
      if (word !== "label") await press_keys(...ESCAPE);
    }
    expect(await in_active_tab(`document.getElementById("fold").open`), "the summary did not open its details");
    await wait_focused_id("field");
    await press_keys(...ESCAPE);
    await wait_focused_id("");
    expect((await in_active_tab(`document.querySelectorAll('#role[tabindex], #card[tabindex], #pointer[tabindex], #label[tabindex]').length`)) === 0, "a tabindex stayed on the page");
  });

  await run_case("a search on a disabled button, a panel that only takes the focus or a card with its own button focuses and clicks nothing", async () => {
    await open_page("find_target", "find_target_none", { new_tab: true });
    for (const word of ["off", "panel", "loose", "plain"]) {
      await search_target(word);
      await sleep(CLICK_SETTLE_MS);
      expect((await focused_id()) === "", `${word} took the focus`);
      await press_keys(...ENTER);
      await sleep(CLICK_SETTLE_MS);
      expect((await clicked()) === "", `Enter on ${word} clicked ${await clicked()}`);
    }
  });

  await run_case("n goes from a link to a button to plain text, and a held Enter presses no button", async () => {
    await open_page("find_target", "find_target_steps", { new_tab: true });
    await search_target("link");
    await wait_focused_id("link");
    await type_search("/kilo");
    await wait_highlights((read) => read.top_all.length > 5, "the matches");
    await press_enter_and_wait_for_close();
    for (const wanted of ["link", "btn", ""]) {
      if (wanted !== "link" || (await focused_id()) !== "link") await press_keys("n");
      await wait_focused_id(wanted);
    }
    await press_keys(...ENTER);
    await sleep(CLICK_SETTLE_MS);
    expect((await clicked()) === "", `Enter on plain text clicked ${await clicked()}`);
    for (const word of ["btn", "role"]) {
      await type_search(`/kilo ${word}`);
      await sleep(CLICK_SETTLE_MS);
      await press_keys("-P", "Return", "-s", "1500", "-p", "Return");
      await wait_focused_id(word);
      await sleep(CLICK_SETTLE_MS);
      expect((await clicked()) === "", `the held Enter clicked ${await clicked()}`);
    }
  });

  await run_case("a search typed inside a frame, with its line in the top page, marks a clickable box of the frame, and Enter clicks it once", async () => {
    await open_page("find_target", "find_target_frame", { new_tab: true });
    await in_active_tab(`(() => {
      const frame = Object.assign(document.createElement("iframe"), { id: "nested", src: "/find_target?id=find_target_nested", style: "width:700px;height:500px" });
      document.body.prepend(frame);
      return new Promise((resolve) => (frame.onload = () => resolve(true)));
    })()`);
    const in_nested = (code) => in_active_tab(`(() => { const inner = document.getElementById("nested").contentDocument; return ${code}; })()`);
    await in_active_tab(`document.getElementById("nested").contentWindow.focus(); 0`);
    await poll_until("the frame to show its FRAME badge", async () => (await item_badge()).includes("FRAME"));
    await press_keys("/kilo role");
    await sleep(CLICK_SETTLE_MS);
    await press_enter_and_wait_for_close();
    await poll_reads(() => in_nested("inner.hasFocus() && inner.activeElement.id"), (read) => read === "role", "the box in the frame to hold the focus");
    await poll_reads(() => in_nested(`[...inner.documentElement.children].filter((child) => child.openOrClosedShadowRoot?.querySelector(".desertfox-item-box")).length`), (read) => read === 1, "the focus mark in the frame");
    await press_keys(...ENTER);
    await poll_reads(() => in_nested("inner.documentElement.dataset.clicked"), (read) => read === "role ", "Enter to click the box in the frame");
  });

  await run_case("in item mode the box goes to a found button, Enter presses it, and another key under a held Enter does not", async () => {
    await open_item_page("find_item_button");
    await in_active_tab(`(() => {
      const card = document.querySelectorAll(".card")[3];
      card.append(Object.assign(document.createElement("button"), { id: "press", textContent: "extra press", onclick: () => (location.hash = "pressed") }));
      return true;
    })()`);
    const box_is_on = (id) => poll_until(`the box on ${id}`, () => in_active_tab(`(() => {
      const [box] = [...document.documentElement.children].flatMap((child) => [...(child.openOrClosedShadowRoot?.querySelectorAll(".desertfox-item-box") ?? [])]);
      const at = document.getElementById("${id}").getBoundingClientRect();
      const drawn = box?.getBoundingClientRect();
      return !!drawn && Math.abs(drawn.left - at.left) < 2 && Math.abs(drawn.width - at.width) < 2 && Math.abs(drawn.top - at.top) < 2;
    })()`));
    await type_search("/extra press");
    await sleep(CLICK_SETTLE_MS);
    await press_keys("-P", "Return", "-s", "900", "-k", "x", "-s", "900", "-p", "Return");
    await wait_focused_id("press");
    await sleep(CLICK_SETTLE_MS);
    expect((await hash()) === "", `the held Enter opened ${await hash()}`);
    await box_is_on("press");
    if (shot_dir) await take_shot(`${shot_dir}/find-item-button.png`);
    await press_keys(...ENTER);
    await wait_hash("#pressed", "Enter to press the button");
    await press_keys("j");
    await wait_focus("c4", "j to go on from the button's item");
    await press_keys("k");
    await wait_focus("c3", "k to go back");
    await search_in_items("extra side");
    await wait_focus("side", "the second link of the item to hold the focus");
    await box_is_on("side");
  });

  // Reads while the key is still down: under load Firefox can report one more keydown with no repeat flag as the key goes up, which counts as a new press.
  const read_while_enter_is_held = async (read) => {
    const held = press_keys("-P", "Return", "-s", "2500", "-p", "Return");
    await sleep(1500);
    const seen = await read();
    await held;
    await sleep(CLICK_SETTLE_MS);
    return seen;
  };

  await run_case("in item mode holding the Enter that presses a found button presses it once, and a new Enter presses it again", async () => {
    await open_item_page("find_item_hold");
    await in_active_tab(`(() => {
      const root = document.documentElement;
      root.dataset.presses = "0";
      const button = (id) => Object.assign(document.createElement("button"), { id, textContent: "extra " + id, onclick: () => (root.dataset.presses = String(Number(root.dataset.presses) + 1)) });
      document.querySelectorAll(".card")[3].append(button("press"));
      document.body.prepend(button("above"));
      return true;
    })()`);
    const presses = async () => Number(await in_active_tab("document.documentElement.dataset.presses"));
    for (const id of ["press", "above"]) {
      await search_in_items(`extra ${id}`);
      await wait_focused_id(id);
      const before = await presses();
      const held = (await read_while_enter_is_held(presses)) - before;
      expect(held === 1, `${held} presses on ${id} while Enter was held`);
      const after = await presses();
      await press_keys(...ENTER);
      await poll_until(`a new Enter to press ${id}`, async () => (await presses()) === after + 1);
    }
  });

  // A disabled button loses the focus, which takes the found target away while Enter is still down.
  await run_case("in item mode holding the Enter that presses a found button does not open the item when the button disables itself", async () => {
    await open_item_page("find_item_hold_off");
    await in_active_tab(`(() => {
      const press = Object.assign(document.createElement("button"), { id: "press", textContent: "extra press" });
      press.onclick = () => {
        press.disabled = true;
        document.documentElement.dataset.presses = String(Number(document.documentElement.dataset.presses ?? 0) + 1);
      };
      document.querySelectorAll(".card")[3].append(press);
      return true;
    })()`);
    await search_in_items("extra press");
    await wait_focused_id("press");
    const [presses, opened] = await read_while_enter_is_held(async () => [await in_active_tab("document.documentElement.dataset.presses"), await hash()]);
    expect(presses === "1", `${presses} presses while Enter was held`);
    expect(opened === "", `the held Enter also opened ${opened}`);
  });

  await run_case("in item mode a j that scrolls a long item takes the focus back from a found link with the box", async () => {
    await open_item_page("find_item_long");
    await in_active_tab(`document.querySelectorAll(".card")[3].style.height = "3000px"; 0`);
    await search_in_items("extra side");
    await wait_focus("side", "the link in the long item to hold the focus");
    await press_keys("j");
    await wait_focus("c3", "the item's own link to take the focus");
    await press_keys(...ENTER);
    await wait_hash("#c3", "Enter to open the item");
  });
}
