// Visual item mode, entered with v in item mode. Escape returns to item mode and a second Escape goes to normal mode. Every other key of item mode ends the selection and runs as in item mode: f, gt and the command line, also after a config reload rebinds the item key. The cursor keys move the end of the selection and o swaps the ends. The tab holds the mode: a second frame stays in item mode.
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { read_while_held, start_slow_server } from "./held_key_steps.mjs";

export const areas = ["keys", "tabs", "bundles"];
export async function run_cases({ run_line, config_copy, load_config_dir, run_case, open_page, press_keys, in_active_tab, in_background, hint_label_count, wait_active_tab, open_cmdline, close_cmdline, poll_until, on_teardown, expect, sleep }) {
  const badge = () => in_active_tab(`document.querySelector("[data-desertfox-mode]")?.getAttribute("data-desertfox-mode") ?? null`);
  const expect_badge = (label) => poll_until(`the ${label} badge`, async () => (await badge()) === label);
  // The badge of a tab that is not the active one, found by its page id.
  const badge_in_tab_of = (page_id) => in_background(`(async () => { const [tab] = (await browser.tabs.query({})).filter((tab) => tab.url.includes(${JSON.stringify(`id=${page_id}`)})); return (await browser.tabs.executeScript(tab.id, { code: 'document.querySelector("[data-desertfox-mode]")?.getAttribute("data-desertfox-mode") ?? null' }))[0]; })()`);
  const focused = () => in_active_tab("document.activeElement?.id ?? ''");
  // The badge says how many items the range holds.
  const expect_range = (count) => expect_badge(`VISUAL ${count}`);
  const expect_focus = (wanted) => poll_until(`focus on ${wanted}`, async () => (await focused()) === wanted);
  const toast_text = () => in_active_tab(`[...document.documentElement.children].find((child) => child.style.zIndex === "2147483645")?.openOrClosedShadowRoot?.querySelector(".desertfox-toast")?.textContent ?? ""`);
  const focus_frame = () => in_active_tab(`document.getElementById("inner").contentWindow.focus(); 0`);
  const frame_focused = () => in_active_tab(`document.getElementById("inner").contentDocument.activeElement?.id ?? ""`);
  // Picks the list with I, which lands on the first card, then starts the selection there.
  const start = async (id) => {
    await open_page("item_list", id, { new_tab: true });
    await press_keys("I");
    await expect_badge("ITEM");
    await expect_focus("c0");
    await press_keys("v");
    await expect_range(1);
  };

  await run_case("the cursor keys move the focus, and o swaps the ends so the cursor grows the range the other way", async () => {
    await start("iv_move_dyn");
    await press_keys("jj");
    await expect_focus("c2");
    await expect_range(3);
    await press_keys("k");
    await expect_focus("c1");
    await expect_range(2);
    await press_keys("j", "j");
    await expect_focus("c3");
    await expect_range(4);
    await press_keys("o");
    await expect_focus("c0");
    await expect_range(4);
    await press_keys("j");
    await expect_focus("c1");
    await expect_range(3);
  });

  await run_case("a second frame stays in item mode while the list frame is in visual item mode, and Escape in it ends both", async () => {
    await open_page("item_list", "iv_frame_frame", { new_tab: true });
    await poll_until("the frame to load", async () => (await in_active_tab(`document.getElementById("inner").contentDocument.readyState`)) === "complete");
    await run_line("mode item");
    await expect_badge("ITEM");
    await press_keys("j");
    await expect_focus("c0");
    await press_keys("v");
    await expect_range(1);
    await focus_frame();
    await expect_badge("ITEM");
    await press_keys("j");
    await poll_until("focus in the frame", async () => (await frame_focused()) === "f0");
    await press_keys("-k", "Escape");
    await expect_badge("FRAME");
    await in_active_tab(`window.focus(); document.activeElement?.blur(); 0`);
    await expect_badge("NORMAL");
  });

  // Each frame sends the size of its own range. The top frame keeps one per frame, so the badge shows the range of the frame with the focus.
  await run_case("the badge shows the range of the frame that holds the focus, not the one changed last", async () => {
    await open_page("item_list", "iv_count_frame_frame", { new_tab: true });
    await poll_until("the frame to load", async () => (await in_active_tab(`document.getElementById("inner").contentDocument.readyState`)) === "complete");
    await run_line("mode item");
    await expect_badge("ITEM");
    await press_keys("j");
    await expect_focus("c0");
    await press_keys("v");
    await expect_range(1);
    await focus_frame();
    await expect_badge("ITEM");
    await press_keys("j");
    await poll_until("focus in the frame", async () => (await frame_focused()) === "f0");
    await press_keys("v");
    await expect_range(1);
    await press_keys("j");
    await expect_range(2);
    await in_active_tab(`window.focus(); document.activeElement?.blur(); 0`);
    await expect_range(1);
  });

  const checked_boxes = async () => JSON.parse(await in_active_tab(`JSON.stringify([...document.querySelectorAll("#dyn input:checked")].map((box) => box.id))`));
  const expect_checked = (ids) => poll_until(`boxes ${ids.join(",") || "none"} checked`, async () => (await checked_boxes()).join(",") === ids.join(","));

  await run_case("Space sets every checkbox of the range to the opposite of the anchor's, and says how many it changed", async () => {
    await start("iv_space_dyn");
    await press_keys("jj");
    await expect_range(3);
    await press_keys("-k", "space");
    await expect_checked(["x0", "x1", "x2"]);
    await poll_until("the count", async () => (await toast_text()).includes("3 changed"));
    // The anchor is checked now, so the next Space clears the range, and the mode stays.
    await press_keys("-k", "space");
    await expect_checked([]);
    await expect_range(3);
  });

  await run_case("f leaves the selection, then shows the hints, and Escape returns to item mode", async () => {
    await start("iv_hint_dyn");
    await press_keys("jj");
    await expect_range(3);
    await press_keys("f");
    await poll_until("the hint labels", async () => (await hint_label_count()) > 1);
    expect(!(await badge())?.startsWith("VISUAL"), "the badge still says VISUAL under the hints");
    await press_keys("-k", "Escape");
    await expect_badge("ITEM");
    await poll_until("no hint labels", async () => (await hint_label_count()) === 0);
    // Item mode goes on from the cursor, with no range.
    await press_keys("j");
    await expect_focus("c3");
    await expect_badge("ITEM");
  });

  await run_case("gt shares the g group with the own gg: gg still extends, and gt ends the selection and goes to the next tab", async () => {
    await start("iv_gt_dyn");
    await press_keys("jjj");
    await expect_range(4);
    await press_keys("gg");
    await expect_focus("c0");
    await expect_range(1);
    await press_keys("jj");
    await expect_range(3);
    await press_keys("gt");
    await wait_active_tab((page_id) => page_id !== "iv_gt_dyn", "another tab to be active");
    const mode_there = await badge_in_tab_of("iv_gt_dyn");
    expect(mode_there === "ITEM", `the list tab is in ${mode_there}, not item mode`);
  });

  await run_case("the command line opens from visual item mode, and closing it returns to item mode", async () => {
    await start("iv_cmdline_dyn");
    await press_keys("j");
    await expect_range(2);
    await open_cmdline();
    await close_cmdline();
    await expect_badge("ITEM");
    await press_keys("j");
    await expect_focus("c2");
  });

  // The hashes of the tabs on a page, here included. The test page's cards link to #c<n> on the same address.
  const background_hashes = (page_id) => in_background(`(async () => (await browser.tabs.query({})).filter((tab) => tab.url.includes(${JSON.stringify(`id=${page_id}`)}) && tab.url.includes("#")).sort((a, b) => a.index - b.index).map((tab) => tab.url.slice(tab.url.indexOf("#"))).join(","))()`);
  const here_hash = () => in_active_tab("location.hash");

  await run_case("Enter opens the first selected item here and the rest in background tabs, and ends the selection", async () => {
    await start("iv_open_range_list");
    await press_keys("jj");
    await expect_range(3);
    await press_keys("-k", "Return");
    await poll_until("the first item opened here", async () => (await here_hash()) === "#c0");
    await poll_until("the rest in background tabs", async () => (await background_hashes("iv_open_range_list")).split(",").sort().join(",") === "#c0,#c1,#c2");
    await expect_badge("ITEM");
  });

  // The first item opens in this tab, which ends item mode for a moment, and Firefox would then click the focused last item.
  await run_case("holding Enter on selected items that load slowly asks for each page once, and the first opens here", async () => {
    const slow = await start_slow_server(on_teardown);
    await open_page("item_list", "iv_slow_list", { new_tab: true });
    await in_active_tab(`for (const index of [0, 1, 2]) document.getElementById("c" + index).href = ${JSON.stringify(slow.url_of("/item"))} + index; 0`);
    await press_keys("I");
    await expect_focus("c0");
    await press_keys("v", "jj");
    await expect_range(3);
    const requests = (await read_while_held({ press_keys, sleep }, "Return", () => [...slow.requests])).sort().join(", ");
    expect(requests === "GET /item0, GET /item1, GET /item2", `the held Enter sent ${requests}`);
    await poll_until("the first item to open here", async () => (await in_background(`browser.tabs.query({ active: true, currentWindow: true }).then(([tab]) => tab.url)`)) === slow.url_of("/item0"));
  });

  // The repeats arrive in item mode, where Enter clicks the link of the current item. The range itself opens with no click.
  await run_case("holding Enter opens the selected items and nothing more", async () => {
    await start("iv_open_hold_list");
    await press_keys("jj");
    await expect_range(3);
    await in_active_tab(`document.addEventListener("click", (event) => (document.documentElement.dataset.clicked = (document.documentElement.dataset.clicked ?? "") + event.target.id + " "), true); 0`);
    const [mode, hash, clicked, tabs] = await read_while_held({ press_keys, sleep }, "Return", async () => [await badge(), await here_hash(), await in_active_tab(`document.documentElement.dataset.clicked ?? ""`), await background_hashes("iv_open_hold_list")]);
    expect(mode === "ITEM", `the badge says ${mode}`);
    expect(hash === "#c0", `the held Enter ended on ${hash}`);
    expect(clicked === "", `the held Enter also clicked ${clicked}`);
    expect(tabs.split(",").sort().join(",") === "#c0,#c1,#c2", `the tabs are ${tabs}`);
  });

  // Last, since it rebinds f for the rest of the piece. The page reads the keymap again after the reload, and the background resolves the new item key into visual item mode.
  await run_case("after a config reload rebinds f in item mode, f in visual item mode ends the selection and runs the new binding", async () => {
    const dir = config_copy();
    appendFileSync(join(dir, "keymap.toml"), ["", "[item]", 'f = "page.item --direction=down"', ""].join("\n"));
    // The reload key is a normal mode key, and the case before ends in item mode.
    await press_keys("-k", "Escape");
    await expect_badge("NORMAL");
    await load_config_dir(dir);
    await start("iv_reload_f_dyn");
    await press_keys("j");
    await expect_range(2);
    await press_keys("f");
    await expect_badge("ITEM");
    await expect_focus("c2");
    expect((await hint_label_count()) === 0, "f still shows hints");
    await press_keys("-k", "Escape");
    await expect_badge("NORMAL");
  });
}
