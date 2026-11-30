// The grab keys. ;gg picks (;ga for a source outside the draggable group) an element and a target and drives a drag between them, ;G holds the element and h j k l, Enter and Escape move, drop and cancel it.
// The pages are in drag_pages.mjs. Each keeps its result in the DOM, which the content script world reads.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const areas = ["hints", "keys", "bundles"];

// LAYERS.hints in src/shared/layers.ts, which the test cannot import.
const HINTS_LAYER = 2147483647 - 4;

export async function run_cases({ config_copy, load_config_dir, run_case, open_page, press_keys, in_active_tab, in_background, poll_until, hint_label_count, wait_event, find_event, events, expect, sleep }) {
  // The label nearest to the top-left corner of the element.
  const label_of = (selector) =>
    in_active_tab(`(() => {
      const host = [...document.documentElement.children].find((child) => child.getAttribute("data-desertfox-layer") === "${HINTS_LAYER}");
      const at = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
      let best, nearest = Infinity;
      for (const label of host.openOrClosedShadowRoot.querySelectorAll(".desertfox-hint")) {
        const box = label.getBoundingClientRect();
        const distance = Math.abs(box.left - at.left) + Math.abs(box.top - at.top);
        if (distance < nearest) [best, nearest] = [label.textContent, distance];
      }
      return best;
    })()`);
  const labels_up = (what) => poll_until(what, async () => (await hint_label_count()) > 0);
  const labels_gone = (what) => poll_until(what, async () => (await hint_label_count()) === 0);
  const pick = async (selector) => {
    await labels_up(`labels for ${selector}`);
    const label = await label_of(selector);
    await press_keys(label);
    await labels_gone(`labels gone after ${selector}`);
  };
  const wait_badge = (mark, page_id, label) => wait_event(mark, (event) => event.type === "indicator" && event.page_id === page_id && event.label === label, `the badge ${label}`);
  const read = (code) => in_active_tab(code);
  const thumb_left = async () => parseFloat(await read('document.getElementById("thumb").style.left || "0"'));
  const order_of = (id) => read(`[...document.getElementById("${id}").children].map((child) => child.id).join()`);

  // A copy of the base config with grab_step_px set, loaded as the config. Without a value the setting is its default, 3 px.
  const load_grab_step = async (step_px) => {
    const dir = config_copy();
    if (step_px !== undefined) writeFileSync(join(dir, "settings.toml"), `grab_step_px = ${step_px}\n${readFileSync(join(dir, "settings.toml"), "utf8")}`);
    await load_config_dir(dir);
  };

  // The cases below count in 24 px steps.
  await run_case("grab_step_px = 24 is the step the cases below count in", () => load_grab_step(24), { setup: true });

  await run_case(";g drops a draggable element on a target with DragEvents", async () => {
    await open_page("drag", "h5", { new_tab: true });
    await press_keys(";gg");
    await pick("#src");
    await pick("#dst");
    await poll_until("the drop", async () => (await read('document.getElementById("dst").textContent')) === "dropped:payload");
  });

  await run_case(";g reorders a SortableJS list that runs on pointer events", async () => {
    await open_page("drag", "sortable_fallback", { new_tab: true });
    await press_keys(";ga");
    await pick("#i1");
    await pick("#i3");
    await poll_until("the list order", async () => (await order_of("list")) === "i2,i3,i1", { timeout_ms: 5000 });
    const order = await order_of("list");
    expect(order.split(",")[0] === "i2", `the list is ${order}`);
  });

  await run_case(";g moves a pointer slider thumb to a target", async () => {
    await open_page("drag", "range", { new_tab: true });
    await press_keys(";ga");
    await pick("#thumb");
    await pick("#cv");
    await poll_until("the thumb to move", async () => (await thumb_left()) > 100, { timeout_ms: 5000 });
  });

  await run_case(";g still moves a card when the page's setPointerCapture call fails", async () => {
    await open_page("drag", "ptr_capture_fails", { new_tab: true });
    const mark = events.length;
    await press_keys(";gg");
    await pick("#c1");
    await pick("#b");
    await poll_until("the card in column b", async () => (await order_of("b")) === "c1", { timeout_ms: 5000 });
    expect(!!find_event(mark, (event) => event.type === "drag" && event.ev === "capture_error"), "the page's setPointerCapture call did not fail, so the case proves nothing");
  });

  const label_count = () => hint_label_count();
  await run_case("Tab in the target pass labels every element, and a far zone with no marker is then reachable", async () => {
    await open_page("drag", "farzone", { new_tab: true });
    await press_keys(";gg");
    await pick("#c1");
    await labels_up("labels of the narrowed target pass");
    const narrowed = await label_count();
    // Three cards, two columns, the heading and the aside: the trash has no label of its own.
    expect(narrowed === 7, `the narrowed pass has seven labels, got ${narrowed}`);
    await press_keys("-k", "Tab");
    await poll_until("the labels of every element", async () => (await label_count()) > narrowed);
    await pick("#trash");
    await poll_until("the card in the trash", async () => (await read('document.getElementById("trash").dataset.got')) === "c1", { timeout_ms: 5000 });
  });

  await run_case(";G steps a range input with l, and Enter drops it", async () => {
    const page_id = "range_enter";
    await open_page("drag", "range_enter", { new_tab: true });
    let mark = events.length;
    await press_keys(";Gg");
    await pick("#r");
    await wait_badge(mark, page_id, "GRAB");
    await press_keys("l", "l", "l");
    await poll_until("the value at 3", async () => (await read('document.getElementById("r").value')) === "3");
    mark = events.length;
    await press_keys("-k", "Return");
    await wait_badge(mark, page_id, "NORMAL");
    expect((await read('document.getElementById("r").value')) === "3", "Enter changed the value");
    mark = events.length;
    await press_keys("l");
    await sleep(200);
    expect((await read('document.getElementById("r").value')) === "3", "l still stepped the range after the drop");
  });

  await run_case(";g reorders a SortableJS list in its default, native drag mode", async () => {
    await open_page("drag", "sortable_native", { new_tab: true });
    await press_keys(";ga");
    await pick("#i1");
    await pick("#i3");
    await poll_until("the list order", async () => (await order_of("list")) === "i2,i3,i1", { timeout_ms: 5000 });
  });

  await run_case(";G on the pointer route moves a card into the next column with Enter", async () => {
    const page_id = "ptr_move";
    await open_page("drag", page_id, { new_tab: true });
    let mark = events.length;
    await press_keys(";Gg");
    await pick("#c1");
    await wait_badge(mark, page_id, "GRAB");
    await press_keys("l", "l", "l", "l", "l", "l");
    mark = events.length;
    await press_keys("-k", "Return");
    await wait_badge(mark, page_id, "NORMAL");
    await poll_until("the card in column b", async () => (await order_of("b")) === "c1");
  });

  await run_case("a page that goes hidden during ;G releases the held pointer through the mode exit", async () => {
    await open_page("drag", "range_hidden", { new_tab: true });
    await press_keys(";Ga");
    await pick("#thumb");
    await press_keys("l", "l", "l");
    await poll_until("the thumb to move", async () => (await thumb_left()) >= 72);
    const held_at = await thumb_left();
    await open_page("field", "grab_other", { new_tab: true });
    const in_hidden_tab = (code) =>
      in_background(`(async () => { const [tab] = await browser.tabs.query({ url: "*://*/drag?id=range_hidden*" }); return (await browser.tabs.executeScript(tab.id, { code: ${JSON.stringify(code)} }))[0]; })()`);
    await sleep(500);
    // A pointer still held would drag the thumb on a later move.
    await in_hidden_tab('document.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 400, clientY: 40 })); 0');
    await sleep(200);
    expect(parseFloat(await in_hidden_tab('document.getElementById("thumb").style.left || "0"')) === held_at, "the thumb moved after the page went hidden");
  });

  await run_case(";gg labels the draggable group, one per sign, and not links, plain buttons or a child of a grab cursor", async () => {
    await open_page("drag", "group", { new_tab: true });
    await press_keys(";gg");
    await labels_up("labels of the draggable group");
    expect((await hint_label_count()) === 12, `the draggable group has twelve labels, one per sign, got ${await hint_label_count()}`);
    await press_keys("-k", "Escape");
    await labels_gone("labels gone after Escape");
  });

  await run_case(";ga keeps every element reachable, the link, the button and the plain div too", async () => {
    await open_page("drag", "group_every", { new_tab: true });
    await press_keys(";ga");
    await labels_up("labels of every element");
    expect((await hint_label_count()) >= 5, "every filter labels the link, the button and the div too");
    await press_keys("-k", "Escape");
    await labels_gone("labels gone after the second Escape");
  });

  await run_case(";Gg labels the two touch-action cards, holds one and Escape puts it back", async () => {
    const page_id = "ptr_hold";
    await open_page("drag", page_id, { new_tab: true });
    let mark = events.length;
    await press_keys(";Gg");
    await labels_up("labels of the draggable group");
    expect((await hint_label_count()) === 2, `the two cards are the whole group, got ${await hint_label_count()} labels`);
    await pick("#c1");
    await wait_badge(mark, page_id, "GRAB");
    expect(!!find_event(mark, (event) => event.type === "drag" && (event.ev === "capture_ok" || event.ev === "capture_error")), "the card got no pointerdown, so nothing was held");
    mark = events.length;
    await press_keys("-k", "Escape");
    await wait_badge(mark, page_id, "NORMAL");
    // The page's pointerup appends the dragged card to the column under the pointer, so the card lands last in column a and never in b.
    expect((await order_of("a")) === "c2,c1" && (await order_of("b")) === "", `Escape put the card back in column a, a is ${await order_of("a")} b is ${await order_of("b")}`);
  });

  const attr_of = (id, name) => read(`document.getElementById("${id}").dataset.${name}`);

  await run_case(";s labels the four swipe targets, and l flings a carousel one slide at a time until Escape", async () => {
    const page_id = "swipe_car";
    await open_page("drag", page_id, { new_tab: true });
    let mark = events.length;
    await press_keys(";s");
    await labels_up("labels of the swipeable group");
    expect((await hint_label_count()) === 4, `the snap box, the carousel, the link and the touch-action box are the group, and a page-wide touch-action adds nothing, got ${await hint_label_count()} labels`);
    const label = await label_of("#car");
    await press_keys(label);
    await labels_gone("labels gone after the pick");
    await wait_badge(mark, page_id, "GRAB");
    await press_keys("l");
    await poll_until("slide 1", async () => (await attr_of("car", "index")) === "1", { timeout_ms: 5000 });
    await press_keys("l");
    await poll_until("slide 2", async () => (await attr_of("car", "index")) === "2", { timeout_ms: 5000 });
    await press_keys("h");
    await poll_until("back to slide 1", async () => (await attr_of("car", "index")) === "1", { timeout_ms: 5000 });
    mark = events.length;
    await press_keys("-k", "Escape");
    await wait_badge(mark, page_id, "NORMAL");
    await sleep(200);
    expect((await attr_of("car", "downs")) === (await attr_of("car", "ups")) && (await attr_of("car", "pressed")) === "0", "a press was left down after Escape");
    expect((await attr_of("car", "index")) === "1", "the carousel moved after Escape");
  });

  await run_case(";s on a scroll-snap box lands on the next slide with no pointer press", async () => {
    await open_page("drag", "swipe_snap", { new_tab: true });
    await press_keys(";s");
    await pick("#snap");
    await press_keys("l");
    await poll_until("the box on slide 2", async () => Math.abs(parseFloat(await read('document.getElementById("snap").scrollLeft')) - 300) < 2, { timeout_ms: 5000 });
    await press_keys("h");
    await poll_until("the box back on slide 1", async () => parseFloat(await read('document.getElementById("snap").scrollLeft')) < 2, { timeout_ms: 5000 });
    await press_keys("-k", "Escape");
  });
}
