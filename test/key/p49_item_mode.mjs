// Item mode, entered with I and left with Escape: the badge and the walk through a list. The tab holds the mode: a frame that is open or one that loads later takes it, Escape in any frame ends it for all, a reload of the page ends it, a pushState keeps it, the command line opens and closes inside it, and f and ]t, which it takes from normal mode, work in it. f follows a config reload that rebinds f in normal mode.
import { writeFileSync } from "node:fs";
import { join } from "node:path";

export const areas = ["keys", "tabs", "bundles"];

export async function run_cases({ events, wait_event, run_line, config_copy, load_config_dir, open_cmdline, close_cmdline, run_case, open_page, press_keys, in_active_tab, in_background, wait_active_tab, hint_label_count, poll_until, expect, sleep }) {
  const badge = () => in_active_tab(`document.querySelector("[data-desertfox-mode]")?.getAttribute("data-desertfox-mode") ?? null`);
  const expect_badge = (label) => poll_until(`the ${label} badge`, async () => (await badge()) === label);
  const focused = () => in_active_tab("document.activeElement?.id ?? ''");
  const expect_focus = (wanted) => poll_until(`focus on ${wanted}`, async () => (await focused()) === wanted);
  const frame_focused = () => in_active_tab(`document.getElementById("inner").contentDocument.activeElement?.id ?? ""`);
  const expect_frame_focus = (wanted) => poll_until(`focus on ${wanted} in the frame`, async () => (await frame_focused()) === wanted);
  const focus_frame = () => in_active_tab(`document.getElementById("inner").contentWindow.focus(); 0`);
  const open_list = (id) => open_page("item_list", id, { new_tab: true });
  const scrolled = async () => (await in_active_tab("scrollY")) > 0;

  await run_case("I enters item mode, j walks the cards and Escape leaves, after which j scrolls again", async () => {
    await open_list("im_basic");
    await expect_badge("NORMAL");
    await press_keys("I");
    await expect_badge("ITEM");
    // The pick starts the walk and lands on the current item, the first one in view.
    await expect_focus("c0");
    await press_keys("j");
    await expect_focus("c1");
    await press_keys("3j");
    await expect_focus("c4");
    await press_keys("-k", "Escape");
    await expect_badge("NORMAL");
    await press_keys("j");
    await poll_until("the page to scroll", scrolled);
    expect((await focused()) === "", "j moved the focus in normal mode");
  });

  // The test build lets the test read the closed root of the box's host. It holds the structure sheet, the ui style of the stored record and the box.
  // A sheet of the shipped style is about 10 KB, as long as the debugger's reply limit, so the page returns a digest of each sheet and the test compares digests.
  const digest_source = `(text) => { let hash = 0; for (const char of text ?? "") hash = (hash * 31 + char.charCodeAt(0)) | 0; return (text ?? "").length + ":" + hash; }`;
  const box_sheets = () => in_active_tab(`(() => { const digest = ${digest_source}; for (const child of document.documentElement.children) { const root = child.openOrClosedShadowRoot; if (root?.querySelector(".desertfox-item-box")) { const sheets = [...root.querySelectorAll("style")].map((sheet) => sheet.textContent); return { is_structure: sheets[0].includes("position: fixed") && !/border:|box-shadow/.test(sheets[0]), has_ui_style: sheets[1]?.includes(":where(.desertfox-item-box") === true, style_digest: digest(sheets[1]), hidden: getComputedStyle(child).visibility === "hidden" }; } } return null; })()`);

  await run_case("the item box draws the stored ui style after its structure sheet, and a changed style restyles it with no reload", async () => {
    await open_list("im_style");
    await press_keys("I");
    await expect_badge("ITEM");
    await poll_until("the box to carry the ui style", async () => (await box_sheets())?.has_ui_style === true);
    const drawn = await box_sheets();
    expect(drawn.is_structure, "the first sheet is not the structure sheet");
    expect(!drawn.hidden, "the box is hidden after its first read");
    const stored_digest = await in_background(`browser.storage.local.get("desertfox_theme").then((got) => (${digest_source})(got.desertfox_theme.ui_style?.panels))`);
    expect(stored_digest === drawn.style_digest, "the box sheet is not the text of the stored record");
    const probe_digest = await in_background(`(${digest_source})(":where(.desertfox-item-box) { --probe: 1; }")`);
    await in_background(`browser.storage.local.get("desertfox_theme").then((got) => browser.storage.local.set({ desertfox_theme: { ...got.desertfox_theme, ui_style: { name: "probe", panels: ":where(.desertfox-item-box) { --probe: 1; }" } } }))`);
    await poll_until("the open box to take the new style", async () => (await box_sheets())?.style_digest === probe_digest);
    await press_keys("-k", "Escape");
    await expect_badge("NORMAL");
    await run_line(":set ui_style reticle");
  });

  await run_case("a key that item mode does not bind goes to the page", async () => {
    await open_list("im_pass");
    await run_line("mode item");
    await expect_badge("ITEM");
    await in_active_tab(`window.__keys = []; addEventListener("keydown", (event) => window.__keys.push(event.key)); 0`);
    await press_keys("x");
    await poll_until("the page to see x", async () => (await in_active_tab("window.__keys")).includes("x"));
    await expect_badge("ITEM");
  });

  await run_case("]t, a key item mode takes from normal mode, goes to the next tab, and the list tab stays in item mode", async () => {
    await open_list("im_next_tab");
    await run_line("mode item");
    await expect_badge("ITEM");
    await press_keys("]t");
    await wait_active_tab((page_id) => page_id !== "im_next_tab", "another tab to be active");
    const mode_there = await in_background(`(async () => { const [tab] = (await browser.tabs.query({})).filter((tab) => tab.url.includes("id=im_next_tab")); return (await browser.tabs.executeScript(tab.id, { code: 'document.querySelector("[data-desertfox-mode]")?.getAttribute("data-desertfox-mode") ?? null' }))[0]; })()`);
    expect(mode_there === "ITEM", `the list tab is in ${mode_there}, not item mode`);
  });

  await run_case("the command line opens and closes inside item mode", async () => {
    await open_list("im_cmdline");
    await run_line("mode item");
    await expect_badge("ITEM");
    await open_cmdline();
    await poll_until("the mode to leave item", async () => (await badge()) !== "ITEM");
    await close_cmdline();
    await expect_badge("ITEM");
    await press_keys("j");
    await expect_focus("c0");
  });

  await run_case("a frame of the page is in item mode with the tab, and Escape in the frame ends it for the top page too", async () => {
    await open_list("im_frame_join_frame");
    await poll_until("the frame to load", async () => (await in_active_tab(`document.getElementById("inner").contentDocument.readyState`)) === "complete");
    await run_line("mode item");
    await expect_badge("ITEM");
    await focus_frame();
    await expect_badge("ITEM");
    await press_keys("j");
    await expect_frame_focus("f0");
    await press_keys("-k", "Escape");
    await expect_badge("FRAME");
    await in_active_tab(`window.focus(); document.activeElement?.blur(); window.scrollTo(0, 0); 0`);
    await press_keys("j");
    await poll_until("the top page to scroll", scrolled);
    expect((await focused()) === "", "the top page stayed in item mode after the frame left it");
  });

  await run_case("a frame that loads while the mode is held joins it", async () => {
    await open_list("im_late_frame");
    await run_line("mode item");
    await expect_badge("ITEM");
    await in_active_tab(`(() => { const frame = document.createElement("iframe"); frame.id = "inner"; frame.src = "/item_frame?id=im_late_frame_inner"; frame.style.cssText = "display:block;width:560px;height:300px"; document.body.prepend(frame); return 0; })()`);
    await poll_until("the frame to load", async () => (await in_active_tab(`document.getElementById("inner").contentDocument?.readyState`)) === "complete");
    await focus_frame();
    await expect_badge("ITEM");
    await press_keys("j");
    await expect_frame_focus("f0");
  });

  // A link the page follows itself keeps item mode on the new page (p49_item_start), so a reload stands for the load here.
  await run_case("a reload of the page ends item mode, and a pushState keeps it", async () => {
    await open_list("im_nav");
    await run_line("mode item");
    await expect_badge("ITEM");
    await in_active_tab(`history.pushState({}, "", location.pathname + "?id=im_nav_pushed"); 0`);
    await sleep(500);
    await expect_badge("ITEM");
    await press_keys("j");
    await expect_focus("c0");
    // The page reads its id from the address, which the pushState changed. The tab refuses scripts while it reloads, so the poll starts once the new document has read its keys.
    const reload_mark = events.length;
    await in_active_tab(`location.reload(); 0`);
    await wait_event(reload_mark, (event) => event.type === "tree_read" && event.page_id === "im_nav_pushed", "content script ready after the reload", 6000);
    await poll_until("the reload to complete", async () => (await in_active_tab("document.readyState")) === "complete");
    await expect_badge("NORMAL");
    await sleep(500);
    await press_keys("j");
    await poll_until("the new page to scroll", scrolled);
    expect((await focused()) === "", "the new page took j as an item key");
  });

  await run_case("I then j typed together lands one item down, and the key typed behind the pick waits for the landing", async () => {
    await open_list("im_fast");
    await press_keys("I", "j");
    await expect_badge("ITEM");
    await expect_focus("c1");
    await sleep(500);
    expect((await focused()) === "c1", "the key typed after I landed on " + (await focused()));
  });

  const hint_labels = () => in_active_tab(`[...document.documentElement.children].reduce((sum, child) => sum + (child.openOrClosedShadowRoot?.querySelectorAll(".desertfox-hint").length ?? 0), 0)`);

  await run_case("f in item mode with no item moved to yet labels the page", async () => {
    await open_list("im_scope_none");
    await run_line("mode item");
    await expect_badge("ITEM");
    await press_keys("f");
    await poll_until("the page labels", async () => (await hint_labels()) > 1);
    await press_keys("-k", "Escape");
  });

  // Last, since it rebinds f for the rest of the piece. Item mode takes f from normal mode, so the page's next keymap read brings the new binding.
  await run_case("after a config reload rebinds f in normal mode, f in item mode runs the new binding", async () => {
    const dir = config_copy();
    // A file of its own, since keymap.toml already has a [normal] table.
    writeFileSync(join(dir, "keymap.d", "90-item-reload.toml"), ["[normal]", 'f = "page.item --direction=down"', ""].join("\n"));
    // The reload key is a normal mode key, and the case before ends in item mode.
    await press_keys("-k", "Escape");
    await expect_badge("NORMAL");
    await load_config_dir(dir);
    await open_list("im_reload_f");
    await press_keys("I");
    await expect_badge("ITEM");
    await expect_focus("c0");
    await press_keys("f");
    await expect_focus("c1");
    expect((await hint_label_count()) === 0, "f still shows hints");
    await press_keys("-k", "Escape");
    await expect_badge("NORMAL");
  });
}
