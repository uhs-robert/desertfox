// Key cases of piece P6 (hint extras): copy, rapid mode and the `sh` headings list. run.mjs calls run_cases with its helpers.
// The fixture page /hints has a hidden link and a covered link before the visible links "one" and "two", labelled "a" and "s".
import { evaluate_in_background } from "./rdp.mjs";

export const areas = ["hints", "scroll"];

export async function run_cases({ rdp, extension_id, run_case, send_keys, press_keys, poll_until, barrier, expect_absent, hint_label_count, wait_cmdline, close_cmdline, scroll_report_wait_ms, open_page, wait_event, find_event, events, expect, sleep, scroll_delta_by_press, take_shot, in_active_tab, type_in_line, tab_switch_mark, expect_no_tab_shown }) {
  const background = (code) => evaluate_in_background(rdp, extension_id, code);
  const tab_count = () => background(`(async () => (await browser.tabs.query({})).length)()`);
  const close_tabs_with = (text) => background(`(async () => { for (const tab of await browser.tabs.query({})) if (tab.url.includes(${JSON.stringify(text)})) await browser.tabs.remove(tab.id); })()`);
  const loaded = (page_id) => (event) => event.type === "tree_read" && event.page_id === page_id;
  const paste_ctrl_v = ["-M", "ctrl", "v", "-m", "ctrl"];
  const wait_for_labels = (what) => poll_until(`the hint labels after ${what}`, async () => (await hint_label_count()) > 0);
  const wait_for_label_count = (count, what) => poll_until(`${count} hint labels ${what}`, async () => (await hint_label_count()) === count);
  const hint_labels_in_order = () => in_active_tab(`[...document.documentElement.children].map((child) => [...(child.openOrClosedShadowRoot?.querySelectorAll(".desertfox-hint") ?? [])].map((node) => node.textContent).join(",")).join("")`);
  const text_box_text = () => in_active_tab(`[...document.documentElement.children].map((child) => child.openOrClosedShadowRoot?.querySelector(".desertfox-hint-text")?.textContent ?? "").join("")`);
  const wait_for_tab_count = (count, what) => poll_until(what, async () => (await tab_count()) === count);

  const run_hint = (args) => in_active_tab(`browser.runtime.sendMessage({ type: "run", invocations: [{ id: "hint.run", args: ${JSON.stringify(args)} }], mode: "normal" }); 0`);
  const link_count = async () => await in_active_tab(`document.querySelectorAll("a[href]").length`);
  const wait_for_link_count = (count, what) => poll_until(what, async () => (await link_count()) === count);
  const notice_text = () => in_active_tab(`[...document.documentElement.children].map((child) => child.openOrClosedShadowRoot?.querySelector(".desertfox-toast, .desertfox-hint-message")?.textContent ?? "").join("")`);
  // With the module off no menu of Firefox's own can open, so the pick sends the page's own right-click sequence, which a page-drawn menu listens for.
  await run_case(";cl a sends the page a right-click sequence on the link, with the module off", async () => {
    await open_page("hints", "p6_context_menu", { new_tab: true });
    await in_active_tab(`for (const type of ["mousedown", "contextmenu"]) document.addEventListener(type, (event) => { if (event.button === 2 && event.target.closest("a[href]")) document.documentElement.setAttribute("data-cm-" + type, event.target.closest("a[href]").getAttribute("href")); event.preventDefault(); }, true); 0`);
    await press_keys(";cl");
    await wait_for_labels(";cl");
    await press_keys("a");
    await wait_for_label_count(0, "gone after the pick");
    for (const type of ["mousedown", "contextmenu"]) await poll_until(`the ${type} of button 2 on the link`, async () => (await in_active_tab(`document.documentElement.getAttribute("data-cm-${type}") ?? ""`)).endsWith("hint_one"));
  });

  // A copy has no report of its own. The labels go when the pick is handled, and opening the paste page takes longer than the copy.

  await run_case(";yl a copies the link address", async () => {
    await open_page("hints", "p6_copy", { new_tab: true });
    await press_keys(";yl");
    await wait_for_labels(";yl");
    await press_keys("a");
    await wait_for_label_count(0, "gone after the pick");
    await open_page("field", "p6_paste", { new_tab: true });
    const mark = events.length;
    await press_keys(...paste_ctrl_v);
    const pasted = await wait_event(mark, (event) => event.type === "input" && event.page_id === "p6_paste", "the pasted address");
    expect(pasted.value.endsWith("/page?id=hint_one"), `;yl copied "${pasted.value}"`);
  });

  // The yank keys label elements by page order. ;yt uses the all filter: the heading "a" and the paragraph "s" (the spans sit in a wrapper that the all filter drops). ;yc and ;yh use the every filter, which labels the heading, the card, its spans and the paragraph. The paste shows what the key copied.
  const yank_and_paste = async (keys, label, page_id) => {
    await open_page("prose", `${page_id}`, { new_tab: true });
    await press_keys(keys);
    await wait_for_labels(keys);
    await press_keys(label);
    await wait_for_label_count(0, "gone after the pick");
    await open_page("field", `${page_id}_paste`, { new_tab: true });
    const mark = events.length;
    await press_keys(...paste_ctrl_v);
    return (await wait_event(mark, (event) => event.type === "input" && event.page_id === `${page_id}_paste`, "the pasted text")).value;
  };

  await run_case(";u opens the command line with the selector prompt, and a typed selector labels its matches", async () => {
    await open_page("hints", "p6_selector_prompt", { new_tab: true });
    await press_keys(";u");
    await wait_cmdline((line) => line.open && line.value === "hint --custom ", "the line to open with the prefilled prompt");
    await type_in_line("a[href]");
    await press_keys("-k", "Return");
    await wait_for_label_count(2, "on the two visible links");
  });

  // A key test cannot see the toolbox, and none is open here. The pick then waits, so the page shows the element on `__desertfox_pick` and the "press F12" toast.
  await run_case(";ol a leaves the picked element on the page and toasts press F12 while DevTools is closed", async () => {
    await open_page("hints", "p6_inspect", { new_tab: true });
    await press_keys(";ol");
    await wait_for_labels(";ol");
    await press_keys("a");
    await wait_for_label_count(0, "gone after the pick");
    await poll_until("the pick on the page", async () => (await in_active_tab(`window.wrappedJSObject.__desertfox_pick?.localName ?? ""`)) === "a");
    await poll_until("the press F12 toast", async () => (await notice_text()).includes("F12"));
  });

  await run_case("f opens a dropdown that opens on mousedown, with one click after the mouse events", async () => {
    await open_page("chosen", "p6_chosen", { new_tab: true });
    const mark = events.length;
    await press_keys("f");
    await wait_for_labels("f");
    await press_keys("a");
    await wait_event(mark, (event) => event.type === "chosen_open" && event.page_id === "p6_chosen", "the dropdown to open on mousedown");
    await wait_event(mark, (event) => event.type === "chosen_click" && event.page_id === "p6_chosen", "the click after the mouse events");
    // A second click would arrive before the barrier key does.
    await barrier("p6_chosen");
    const order = (await in_active_tab(`window.wrappedJSObject.chosen_order.join(",")`));
    expect(order === "chosen_pointerdown,chosen_mousedown,chosen_mouseup,chosen_click", `the page saw ${order}`);
    const focused = await in_active_tab(`document.activeElement.id`);
    expect(focused === "search", `the focus is on ${focused}, not the search field the page chose`);
  });

  const panel_tabindex = async () => await in_active_tab(`document.getElementById("panel").getAttribute("tabindex")`);

  await run_case(";fs focuses a scroll box, then j scrolls the box and not the page", async () => {
    // The only scroll box is the side panel, so it gets the label "a". The page root is left out.
    await open_page("scrollbox", "p6_scrollbox", { new_tab: true });
    await press_keys(";fs");
    await wait_for_labels(";fs");
    await press_keys("a");
    await poll_until("the box to take the focus", async () => (await in_active_tab(`document.activeElement.id`)) === "panel");
    const mark = events.length;
    await press_keys("j");
    const moved = await wait_event(mark, (event) => event.type === "panel_scroll" && event.page_id === "p6_scrollbox", "the panel to scroll after j");
    expect(moved.top > 0, `the panel is at ${moved.top} after j`);
    // The fixture reports a page scroll 150 ms after it settles.
    await expect_absent(mark, "p6_scrollbox", (event) => event.type === "scroll" && event.page_id === "p6_scrollbox", "the page scrolled with the panel", { report_delay_ms: scroll_report_wait_ms });
    expect((await panel_tabindex()) === "-1", "the focused box has no tabindex=-1");
  });

  await run_case(";fs focuses a scroll box inside a shadow root, then j scrolls that box and not the page", async () => {
    await open_page("shadowbox", "p6_shadowbox", { new_tab: true });
    await press_keys(";fs");
    await wait_for_labels(";fs");
    await press_keys("a");
    // The label is gone once the box has the focus.
    await wait_for_label_count(0, "gone after the pick");
    const mark = events.length;
    await press_keys("j");
    const moved = await wait_event(mark, (event) => event.type === "panel_scroll" && event.page_id === "p6_shadowbox", "the shadow panel to scroll after j");
    expect(moved.top > 0, `the shadow panel is at ${moved.top} after j`);
    await expect_absent(mark, "p6_shadowbox", (event) => event.type === "scroll" && event.page_id === "p6_shadowbox", "the page scrolled with the shadow panel", { report_delay_ms: scroll_report_wait_ms });
  });

  await run_case(";fl focuses a link without following it", async () => {
    await open_page("hints", "p6_focus_link", { new_tab: true });
    const tabs_before = await tab_count();
    await press_keys(";fl");
    await wait_for_labels(";fl");
    await press_keys("a");
    await wait_for_label_count(0, "gone after the pick");
    await poll_until("the link to hold the focus", async () => (await in_active_tab(`document.activeElement.getAttribute("href")`)) === "/page?id=hint_one");
    expect((await tab_count()) === tabs_before, "the pick opened a tab");
    expect((await in_active_tab(`location.search`)) === "?id=p6_focus_link", "the pick followed the link");
  });

  await run_case(";fh focuses a heading by hint and leaves the page where it is", async () => {
    // The labels run in document order: the title "a", Intro "s".
    await open_page("headings", "p6_focus_heading", { new_tab: true });
    await press_keys(";fh");
    await wait_for_labels(";fh");
    await press_keys("s");
    await wait_for_label_count(0, "gone after the pick");
    await poll_until("the heading to hold the focus", async () => (await in_active_tab(`document.activeElement.id`)) === "intro");
    expect((await in_active_tab(`window.scrollY`)) === 0, "focusing a heading that is already in view scrolled the page");
  });

  // / inside hint mode switches from typing a label to typing the link text. The fixture links are "one" (label a) and "two" (label s).
  const text_box_shown = () => in_active_tab(`[...document.documentElement.children].some((child) => child.openOrClosedShadowRoot?.querySelector(".desertfox-hint-text"))`);

  await run_case("/ typed right after the hint key on a fresh page switches to text and never reaches the page", async () => {
    await open_page("hints", "p6_text_first", { new_tab: true });
    const mark = events.length;
    // F opens the pick in a background tab, so this page stays to report what it saw.
    await press_keys("F", "/", "t", "w");
    await wait_event(mark, loaded("hint_two"), "the only match to load");
    await expect_absent(mark, "p6_text_first", (event) => event.type === "keydown" && event.key === "/", "/ reached the page while the hints bundle loaded", { report_delay_ms: scroll_report_wait_ms });
    await close_tabs_with("hint_two");
  });

  // The line reads the top page's closed shadow roots, as the other hint probes do. Its box is measured in the page's own pixels.
  const key_line_state = () => in_active_tab(`(() => { const node = [...document.documentElement.children].map((child) => child.openOrClosedShadowRoot?.querySelector(".desertfox-hint-keys")).find(Boolean); if (!node) return null; const box = node.getBoundingClientRect(); return { text: node.textContent, right_gap: innerWidth - box.right, bottom_gap: innerHeight - box.bottom, top_gap: innerHeight - box.top }; })()`);

  // A button above the links, labelled "a" in `f`, so the links are "s" and "d". Its click runs `effect` 120 ms later, as a slow page does.
  const add_slow_button = (effect) => in_active_tab(`(() => { const button = document.createElement("button"); button.textContent = "more"; button.onclick = () => setTimeout(() => { ${effect} }, 120); document.body.prepend(button); })(); 0`);
  const prepend_link = `const link = document.createElement("a"); link.href = "/page?id=hint_late"; link.textContent = "late"; document.body.prepend(link);`;
  const late_link_there = () => in_active_tab(`document.querySelector("a[href*=hint_late]") !== null`);
  const start_rapid_on = async (page_id, effect) => {
    await open_page("hints", page_id, { new_tab: true });
    await add_slow_button(effect);
    await press_keys("f");
    await wait_for_label_count(3, "on the button and the two links");
    await press_keys("-k", "space");
    await poll_until("rapid mode", async () => (await key_line_state())?.text?.includes("stop rapid"));
  };

  await run_case("rapid: a link that comes 120 ms after a pick gets a label, the others keep theirs, and its label opens it", async () => {
    await start_rapid_on("p6_late", prepend_link);
    await press_keys("a");
    await wait_for_label_count(4, "with the late link");
    const labels = (await hint_labels_in_order()).toLowerCase();
    expect(labels === "f,a,s,d", `the labels are ${labels}`);
    const mark = events.length;
    await press_keys("f");
    await wait_event(mark, loaded("hint_late"), "the late link to open");
  });

  await run_case("rapid: a key typed after a pick keeps its labels when a late link comes", async () => {
    await start_rapid_on("p6_late_typed", prepend_link);
    await press_keys("a", "-k", "Tab");
    await poll_until("the late link", late_link_there);
    await sleep(400);
    expect((await hint_label_count()) === 3, "the labels were drawn again after a key");
    await press_keys("r");
    await wait_for_label_count(4, "after r");
    await press_keys("-k", "Escape");
  });

  await run_case("rapid: Escape inside the wait for late elements leaves no labels", async () => {
    await start_rapid_on("p6_late_escape", prepend_link);
    await press_keys("a", "-k", "Escape");
    await poll_until("the late link", late_link_there);
    await sleep(400);
    expect((await hint_label_count()) === 0, "labels came back after Escape");
    expect((await scroll_delta_by_press("p6_late_escape", ["j"])) > 0, "keys did not work after Escape");
  });

  await run_case("rapid: a same-origin frame that goes 120 ms after a pick takes its label with it, and the others keep theirs", async () => {
    await open_page("hints", "p6_late_frame", { new_tab: true });
    await add_slow_button(`document.querySelector("iframe").remove();`);
    await in_active_tab(`(() => { const frame = document.createElement("iframe"); document.body.prepend(frame); const link = frame.contentDocument.createElement("a"); link.href = "#in_frame"; link.textContent = "in frame"; frame.contentDocument.body.append(link); })(); 0`);
    await run_hint({ action: "here", filter: "custom", selector: "button, a[href]", rapid: true });
    await wait_for_label_count(4, "on the button, the two links and the link in the frame");
    const before = (await hint_labels_in_order()).toLowerCase().split(",");
    const button_index = await in_active_tab(`(() => { const top = document.querySelector("button").getBoundingClientRect().top; const nodes = [...document.documentElement.children].flatMap((child) => [...(child.openOrClosedShadowRoot?.querySelectorAll(".desertfox-hint") ?? [])]); return nodes.findIndex((node) => Math.abs(parseFloat(node.style.top) - top) < 2); })()`);
    await press_keys(before[button_index]);
    await wait_for_label_count(3, "once the frame is gone");
    const after = (await hint_labels_in_order()).toLowerCase().split(",");
    expect(after.every((label) => before.includes(label)), `the labels went from ${before} to ${after}`);
    await press_keys("-k", "Escape");
  });

  await run_case("r in f reads the page again and labels a link that came after the labels", async () => {
    await open_page("hints", "p6_reload", { new_tab: true });
    await press_keys("f");
    await wait_for_label_count(2, "on the two links");
    await in_active_tab(`(() => { ${prepend_link} })(); 0`);
    await press_keys("r");
    await wait_for_label_count(3, "with the late link");
    const mark = events.length;
    await press_keys("a");
    await wait_event(mark, loaded("hint_late"), "the late link to open");
  });

  // `sh` opens the command line with `heading ` typed. The list lives in the extension's frame, which the page cannot read, so these cases check what a pick does to the page.
  const toast_layer = 2147483647 - 2;
  const toast_text = async () => await in_active_tab(`(() => { const host = [...document.documentElement.children].find((child) => child.style.zIndex === "${toast_layer}"); return ((root) => [...(root?.children ?? [])].filter((node) => node.localName !== "style").map((node) => node.textContent).join(""))(host?.openOrClosedShadowRoot); })()`);
  const scroll_y = async () => await in_active_tab(`Math.round(scrollY)`);
  const top_of = async (id) => await in_active_tab(`Math.round(document.getElementById(${JSON.stringify(id)}).getBoundingClientRect().top)`);
  const tab_key = ["-k", "Tab"];
  const enter_key = ["-k", "Return"];
  // A Tab before the list holds its rows is lost, so the line counts as open once the rows are in.
  const open_headings_line = async (row_count) => {
    await press_keys("sh");
    await wait_cmdline((line) => line.open && line.rows === row_count, `the headings line to open with ${row_count} rows`);
  };
  // The third Tab selects the third row, which is the row index 2.
  const tab_to_third_row = async () => {
    await press_keys(...tab_key, ...tab_key, ...tab_key);
    await wait_cmdline((line) => line.selected === "2", "the third row to be selected");
  };
  // The /headings page lists the title, Intro, Below the fold and Last. The hidden, closed and screen-reader-only headings are not rows.
  const run_heading = (heading) => in_active_tab(`browser.runtime.sendMessage({ type: "run", invocations: [{ id: "heading.go", args: { heading: ${JSON.stringify(heading)} } }], mode: "normal" }); 0`);

  await run_case("sh lists the headings in page order and Tab then Enter scrolls to one below the screen", async () => {
    await open_page("headings", "p6_headings", { new_tab: true });
    await open_headings_line(4);
    // With no text typed the rows keep page order: the third row is "Below the fold".
    await tab_to_third_row();
    const delta = await scroll_delta_by_press("p6_headings", enter_key);
    expect(delta > 0, `the page did not scroll, delta ${delta}`);
    const top = await top_of("below");
    expect(Math.abs(top) <= 2, `Below the fold sits ${top}px from the top`);
    expect((await scroll_delta_by_press("p6_headings", ["j"])) > 0, "keys did not work again after the jump");
  });

  await run_case("]h and [h move heading by heading from the view, 3]h takes a count, and the ends show a notice", async () => {
    await open_page("headings", "p6_heading_steps", { new_tab: true });
    // 3]h from the top is the third heading in page order: the title, Intro, then Below the fold.
    await press_keys("3]h");
    await poll_until("Below the fold at the top", async () => Math.abs(await top_of("below")) <= 2);
    await press_keys("]h");
    await poll_until("Last at the top", async () => Math.abs(await top_of("last")) <= 2);
    await press_keys("[h");
    await poll_until("Below the fold at the top again", async () => Math.abs(await top_of("below")) <= 2);
    await press_keys("2[h");
    await poll_until("the title at the top, which is a little below the page top for its margin", async () => (await scroll_y()) < 100 && (await top_of("intro")) > 0);
    await press_keys("[h");
    await poll_until("the notice before the first heading", async () => (await toast_text()).includes("No previous heading"));
    await press_keys("9]h");
    await poll_until("Last at the top after a count past the end", async () => Math.abs(await top_of("last")) <= 2);
    await press_keys("]h");
    await poll_until("the notice past the last heading", async () => (await toast_text()).includes("No next heading"));
  });

  await run_case("} and { jump paragraph and heading on an article, skip page chrome, stop with a notice at the end, and j still scrolls", async () => {
    await open_page("article", "p6_article", { new_tab: true });
    await press_keys("2}");
    await poll_until("p1 at the top", async () => Math.abs(await top_of("p1")) <= 2);
    await press_keys("}");
    await poll_until("p2 at the top", async () => Math.abs(await top_of("p2")) <= 2);
    await press_keys("{");
    await poll_until("p1 at the top again", async () => Math.abs(await top_of("p1")) <= 2);
    await press_keys("2}");
    await poll_until("the h2 at the top", async () => Math.abs(await top_of("sec")) <= 2);
    await press_keys("9}");
    await poll_until("p3 at the top, the footer paragraph skipped", async () => Math.abs(await top_of("p3")) <= 2);
    await press_keys("}");
    await poll_until("the notice past the last section", async () => (await toast_text()).includes("No next section"));
    expect((await scroll_delta_by_press("p6_article", ["j"])) > 0, "j did not scroll the article");
  });

  await run_case("} and { land below a sticky bar in a div scroller, and { passes the block it just placed", async () => {
    await open_page("article_scroller", "p6_article_scroller", { new_tab: true });
    const below_bar = async (id) => Math.abs((await top_of(id)) - 70) <= 3;
    await press_keys("}");
    await poll_until("p2 below the bar", async () => await below_bar("p2"));
    await press_keys("}");
    await poll_until("p3 below the bar", async () => await below_bar("p3"));
    await press_keys("{");
    await poll_until("p2 below the bar again", async () => await below_bar("p2"));
    await press_keys("{");
    await poll_until("p1 below the bar", async () => await below_bar("p1"));
    await press_keys("{");
    await poll_until("the notice before the first section", async () => (await toast_text()).includes("No previous section"));
  });

  await run_case("} reaches a block far below the visible bottom of a scrolling div", async () => {
    await open_page("article_scroller_deep", "p6_article_scroller_deep", { new_tab: true });
    await press_keys("2}");
    await poll_until("far at the top", async () => Math.abs(await top_of("far")) <= 3);
  });

  await run_case("} in a scrolled div below the window top skips blocks scrolled above its edge", async () => {
    await open_page("article_scroller_low", "p6_article_scroller_low", { new_tab: true });
    await in_active_tab(`document.getElementById("box").scrollTop = 100`);
    await press_keys("}");
    await poll_until("b at the div top", async () => Math.abs((await top_of("b")) - 300) <= 3);
  });

  await run_case("]h reaches a heading in an overflow-visible box below the window top", async () => {
    await open_page("scroll_box_edges", "p6_scroll_box_edges", { new_tab: true });
    await press_keys("]h");
    await poll_until("vh at the top", async () => Math.abs(await top_of("vh")) <= 3);
  });

  await run_case("]h from the page top skips the first heading of an unscrolled auto box, which already sits at its edge", async () => {
    await open_page("scroll_box_unscrolled", "p6_scroll_box_unscrolled", { new_tab: true });
    await press_keys("]h");
    await poll_until("the box scrolled down to second", async () => (await in_active_tab(`document.getElementById("first").parentElement.scrollTop`)) >= 500);
  });

  await run_case("} lands below a bar that sticks only once the page has scrolled, from the page top", async () => {
    await open_page("article_late_bar", "p6_article_late_bar", { new_tab: true });
    await press_keys("}");
    await poll_until("p1 below the bar", async () => Math.abs((await top_of("p1")) - 60) <= 3);
    await press_keys("}");
    await poll_until("p2 below the bar", async () => Math.abs((await top_of("p2")) - 60) <= 3);
    await press_keys("{");
    await poll_until("p1 below the bar again", async () => Math.abs((await top_of("p1")) - 60) <= 3);
  });

  await run_case("sh jumps to a heading in a same-origin frame, skips one in a hidden frame, and scrolls the frame too", async () => {
    await open_page("headings_frames", "p6_headings_frames", { new_tab: true });
    await open_headings_line(3);
    // The rows are the title, Top and "In frame". The heading in the hidden frame is no row.
    await tab_to_third_row();
    const delta = await scroll_delta_by_press("p6_headings_frames", enter_key);
    expect(delta > 0, `the page did not scroll, delta ${delta}`);
    const top = (await in_active_tab(`(() => { const frame = document.getElementById("shown"); return Math.round(frame.getBoundingClientRect().top + frame.contentDocument.getElementById("in_frame").getBoundingClientRect().top); })()`));
    expect(Math.abs(top) <= 2, `the heading in the frame sits ${top}px from the top of the view`);
  });

  await run_case("sh closes on Escape without moving, and keys work again", async () => {
    await open_page("headings", "p6_headings_close", { new_tab: true });
    await open_headings_line(4);
    await press_keys(...tab_key);
    await wait_cmdline((line) => line.selected !== null, "a row to be selected");
    // The list is open, so the first Escape closes it and the second closes the line.
    await close_cmdline();
    expect((await scroll_y()) === 0, "Escape moved the page");
    expect((await scroll_delta_by_press("p6_headings_close", ["j"])) > 0, "keys did not work again after Escape");
  });

  // The selector keeps the labels fixed: #card is "a", #other is "s".
  const hover_pick = async (label, selector = "#card, #other") => {
    await run_hint({ action: "hover", filter: "custom", selector });
    await wait_for_labels("the hover hint");
    await press_keys(label);
  };
  const hover_events = (mark, page_id) => events.slice(mark).filter((event) => event.page_id === page_id && event.type.startsWith("hover_")).map((event) => `${event.type}:${event.box}`);
  const hover_in_of = (page_id, box) => (event) => event.type === "hover_in" && event.box === box && event.page_id === page_id;

  await run_case("hover opens a mouseenter-only preview and Escape closes it", async () => {
    await open_page("hoverbox", "p6_hover", { new_tab: true });
    const mark = events.length;
    await hover_pick("a");
    await wait_event(mark, hover_in_of("p6_hover", "card"), "mouseenter on the card");
    await press_keys("-k", "Escape");
    await wait_event(mark, (event) => event.type === "hover_out" && event.page_id === "p6_hover", "mouseleave after Escape");
    await barrier("p6_hover");
    expect(hover_events(mark, "p6_hover").join(",") === "hover_in:card,hover_out:card", `the page saw ${hover_events(mark, "p6_hover")}`);
  });

  // The prompt action (;:) puts the address of the pick in the command line, as `open <url>`, for editing. On /hints the label a is "one" and s is "two".
  const link_line = (id) => (line) => line.open && line.value.startsWith("open ") && line.value.endsWith(`/page?id=${id}`);

  await run_case(";:l a opens the command line holding open and the address, and Enter opens it", async () => {
    await open_page("hints", "p6_prompt_enter", { new_tab: true });
    await press_keys(";:l");
    await wait_for_labels(";:l");
    await press_keys("a");
    await wait_cmdline(link_line("hint_one"), "the line to hold the open command and the address");
    const mark = events.length;
    await press_keys("-k", "Return");
    await wait_event(mark, loaded("hint_one"), "Enter to open the address in this tab");
    await close_tabs_with("hint_one");
  });

  await run_case("the key line shows bottom right, below the toast and which-key spots, and its words follow the mode", async () => {
    await open_page("hints", "p6_key_line", { new_tab: true });
    await press_keys(";l");
    await wait_for_labels(";l");
    await poll_until("the label mode line", async () => (await key_line_state())?.text?.startsWith("/: type text"));
    const state = await key_line_state();
    // The toast and the which-key panel start 48 and 44 px above the bottom edge, and the line must end below both.
    expect(state.right_gap >= 0 && state.right_gap <= 32 && state.top_gap < 44, `the key line sits at ${JSON.stringify(state)}`);
    await press_keys("/", "o");
    await poll_until("the text mode line", async () => (await key_line_state())?.text?.startsWith("Enter: pick"));
    await press_keys("-k", "Escape");
    await poll_until("the line to go", async () => (await key_line_state()) === null);
  });

  // Set DESERTFOX_SHOT_DIR to also save the two screenshots.
  const shot_dir = process.env.DESERTFOX_SHOT_DIR;
  if (shot_dir) {
    await run_case("screenshot of rapid mode after a pick", async () => {
      await open_page("hints", "p6_shot_rapid", { new_tab: true });
      await send_keys(";rl");
      await send_keys("a");
      await sleep(800);
      await take_shot(`${shot_dir}/p6_rapid_after_pick.png`);
      await send_keys("-k", "Escape");
      await close_tabs_with("hint_one");
      await sleep(300);
    });

    await run_case("screenshot of the key line in label mode and text mode", async () => {
      await open_page("hints", "p6_shot_key_line", { new_tab: true });
      await press_keys(";l");
      await wait_for_labels(";l");
      await sleep(400);
      await take_shot(`${shot_dir}/p6_key_line_labels.png`);
      await press_keys("/", "o");
      await sleep(400);
      await take_shot(`${shot_dir}/p6_key_line_text.png`);
      await press_keys("-k", "Escape");
      await sleep(300);
    });

    await run_case("screenshot of a label in the bottom right corner over the key line", async () => {
      await open_page("hints", "p6_shot_corner", { new_tab: true });
      await in_active_tab(`Object.assign(document.querySelector("a[href*=hint_]").style, { position: "fixed", right: "60px", bottom: "12px", display: "block" }); 0`);
      await press_keys(";l");
      await wait_for_labels(";l");
      await sleep(400);
      await take_shot(`${shot_dir}/p6_key_line_corner.png`);
      await press_keys("-k", "Escape");
      await sleep(300);
    });

    await run_case("screenshot of the headings list", async () => {
      await open_page("headings", "p6_shot_headings", { new_tab: true });
      await send_keys("sh");
      await sleep(900);
      await take_shot(`${shot_dir}/p6_headings_list.png`);
      await send_keys("-k", "Escape");
      await send_keys("-k", "Escape");
      await sleep(300);
    });

    await run_case("screenshot of the no-match notice", async () => {
      await open_page("hints", "p6_shot_notice", { new_tab: true });
      await run_hint({ filter: "links", text: "zzz" });
      await sleep(400);
      await take_shot(`${shot_dir}/p6_no_match_notice.png`);
      await sleep(1500);
    });
  }
}
