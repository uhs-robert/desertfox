// The shipped result-page rows (google here) on a test address with the site pattern swapped: j and k focus the result links one by one, Enter opens one, a count walks several, and the box DesertFox draws follows the item and clears on blur, Escape, a click, a mode change and the item leaving the page. A page script that moves the focus (a stand-in loader) keeps the box, which follows the focus to the result the page picks.
// The box sits in a closed shadow root. The extension's own world reads it with openOrClosedShadowRoot.
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_SITE_ROWS } from "../../src/background/default_site_rows.ts";
import { click_element } from "./native_click.mjs";

export const areas = ["keys", "config", "bundles"];

const toml = (value) => (typeof value !== "object" ? JSON.stringify(value) : Array.isArray(value) ? `[${value.map(toml).join(", ")}]` : `{ ${Object.entries(value).map(([key, entry]) => `${JSON.stringify(key)} = ${toml(entry)}`).join(", ")} }`);
const ITEMS = 12;

export async function run_cases({ run_line, config_copy, load_config_dir, setup, run_case, open_page, press_keys, in_active_tab, poll_until, expect, sleep, rdp }) {
  // The command line enters item mode on any page, with or without a list. The key after it lands in item mode once the badge says ITEM.
  const enter_item_mode = async () => {
    await run_line("mode item");
    await poll_until("item mode", async () => (await in_active_tab(`document.querySelector("[data-desertfox-mode]")?.getAttribute("data-desertfox-mode")`)) === "ITEM");
  };
  let config_dir;
  await setup("load the shipped google row for the item_ pages the hackernews row for the hn_ pages and the ddg row for the ddg_ pages and the ddg_images row for the img_ pages and the google_videos row for the gvid_ pages and the ddg_videos row for the dvid_ pages", async () => {
    const dir = config_dir = config_copy();
    const lines = [];
    for (const [name, id] of [["google", "item"], ["hackernews", "hn"], ["ddg", "ddg"], ["ddg_images", "img"], ["google_videos", "gvid"], ["ddg_videos", "dvid"]]) {
      const shipped = DEFAULT_SITE_ROWS.find((entry) => entry.name === name)?.row;
      if (!shipped) throw new Error(`no shipped site row named ${name}`);
      const { site: _site, ...columns } = shipped;
      lines.push("", "[[site_rules]]", `site = "*://127.0.0.1/*?id=${id}_*"`, ...Object.entries(columns).map(([column, value]) => `${column} = ${toml(value)}`));
    }
    // The rows the address-change cases need: one that turns the page off and one with a site mode that has a label.
    lines.push("", "[[site_rules]]", 'site = "*://127.0.0.1/*?id=off_*"', "off = true");
    lines.push("", "[[site_rules]]", 'site = "*://127.0.0.1/*?id=mode_*"', 'bind = { v = "mode.site spy" }', 'modes.spy = { label = "SPY", bind = { x = { id = "mode.site", args = { name = "off" } } } }');
    appendFileSync(join(dir, "settings.toml"), [...lines, ""].join("\n"));
    await load_config_dir(dir);
  });

  // The stand-in results: a block per result with a title link (an h3 inside the anchor) and an address and snippet beside it, as Google's result blocks have. The h3 has no margin, so the content fits the block and the box, which covers what pokes out, matches the block. A People also ask question sits among them, with an h3 link but outside any result block, and the row must skip it.
  const open_results = async (id, first_height = 60) => {
    await open_page("controls", `item_${id}`, { new_tab: true });
    await enter_item_mode();
    await in_active_tab(`(() => {
      const search = document.createElement("div");
      search.id = "search";
      search.innerHTML = ${JSON.stringify(Array.from({ length: ITEMS }, (_, index) => `<div class="MjjYud" style="height:${index === 0 ? first_height : 60}px;margin:0 0 40px 20px;width:300px"><a id="r${index}" href="#r${index}" style="display:block"><h3 style="margin:0">result ${index}</h3></a><span>example.org snippet ${index}</span></div>` + (index === 1 ? '<div class="related-question-pair"><a id="paa" href="#paa"><h3>a question</h3></a></div>' : "")).join(""))};
      document.body.prepend(search);
      document.activeElement?.blur();
      window.scrollTo(0, 0);
      return true;
    })()`);
  };
  const focused = () => in_active_tab("document.activeElement?.id ?? ''");
  const expect_focus = (wanted) => poll_until(`focus on ${wanted}`, async () => (await focused()) === wanted);
  const READ_BOX = `(() => {
    for (const child of document.documentElement.children) {
      const box = child.openOrClosedShadowRoot?.querySelector(".desertfox-item-box");
      if (!box) continue;
      const rect = box.getBoundingClientRect();
      return child.isConnected && box.style.visibility !== "hidden" ? { left: rect.left, top: rect.top, width: rect.width, height: rect.height } : null;
    }
    return null;
  })()`;
  const box = () => in_active_tab(READ_BOX);
  const link_rect = () => in_active_tab(`(() => { const r = (document.activeElement.closest(".MjjYud") ?? document.activeElement).getBoundingClientRect(); return { left: r.left, top: r.top, width: r.width, height: r.height }; })()`);
  const near = (a, b) => ["left", "top", "width", "height"].every((key) => Math.abs(a[key] - b[key]) < 1.5);
  const expect_box_on_focus = (what) => poll_until(what, async () => { const drawn = await box(); return drawn !== null && near(drawn, await link_rect()); });
  const expect_box_on = (id, what) => poll_until(what, async () => { const drawn = await box(); return drawn !== null && near(drawn, await in_active_tab(`(() => { const r = document.getElementById(${JSON.stringify(id)}).getBoundingClientRect(); return { left: r.left, top: r.top, width: r.width, height: r.height }; })()`)); });
  const expect_no_box = (what) => poll_until(what, async () => (await box()) === null);

  await run_case("j focuses the first result in view and k goes back, one result each, and the page does not scroll by line", async () => {
    await open_results("walk");
    await press_keys("j");
    await expect_focus("r0");
    await press_keys("jj");
    await expect_focus("r2");
    await press_keys("k");
    await expect_focus("r1");
    expect((await in_active_tab("scrollY")) === 0, "j or k scrolled by line instead of moving to the result");
  });

  await run_case("gg scrolls to the page top and boxes the first result, G scrolls to the page bottom and boxes the last, neither pulls the result into view", async () => {
    await open_results("ends");
    // A header that leaves the first result half under the fold, and a footer taller than the view that leaves the last result above it at the bottom.
    await in_active_tab(`(() => {
      const search = document.getElementById("search");
      const header = document.createElement("div");
      header.style.height = (innerHeight - 30) + "px";
      const footer = document.createElement("div");
      footer.style.height = (innerHeight + 100) + "px";
      search.before(header);
      search.after(footer);
      return true;
    })()`);
    await press_keys("G");
    await expect_focus("r11");
    await expect_box_on_focus("the box on the last result");
    const bottom = await in_active_tab("document.scrollingElement.scrollHeight - innerHeight");
    expect((await in_active_tab("scrollY")) >= bottom - 1, "G did not leave the page at its bottom");
    await press_keys("gg");
    await expect_focus("r0");
    await expect_box_on_focus("the box on the first result");
    expect((await in_active_tab("scrollY")) === 0, `gg left the page at scrollY ${await in_active_tab("scrollY")}, not the top`);
  });

  await run_case("after gg with the first result off screen j boxes the second, after G with the last result off screen k boxes the one before it", async () => {
    await open_results("endstep");
    await in_active_tab(`(() => {
      const search = document.getElementById("search");
      const header = document.createElement("div");
      header.style.height = (innerHeight + 100) + "px";
      const footer = document.createElement("div");
      footer.style.height = (innerHeight + 100) + "px";
      search.before(header);
      search.after(footer);
      return true;
    })()`);
    await press_keys("G");
    await expect_focus("r11");
    await press_keys("k");
    await expect_focus("r10");
    await press_keys("gg");
    await expect_focus("r0");
    await press_keys("j");
    await expect_focus("r1");
    await expect_box_on_focus("the box on the second result");
  });

  await run_case("the box sits on the focused result and moves with it", async () => {
    await open_results("box");
    await press_keys("j");
    await expect_box_on_focus("the box on the first result");
    await press_keys("j");
    await expect_box_on_focus("the box on the second result");
  });

  await run_case("Enter opens the focused result", async () => {
    await open_results("enter");
    await press_keys("jj");
    await expect_focus("r1");
    await press_keys("-k", "Return");
    await poll_until("the address to name the second result", async () => (await in_active_tab("location.hash")) === "#r1");
  });

  await run_case("the box follows a scroll and a resize", async () => {
    await open_results("follow");
    await press_keys("j");
    await expect_box_on_focus("the box on the first result");
    await in_active_tab("window.scrollBy(0, 30); 0");
    await expect_box_on_focus("the box after a scroll");
    await in_active_tab(`(() => { document.getElementById("r0").closest(".MjjYud").style.marginLeft = "120px"; window.dispatchEvent(new Event("resize")); return 0; })()`);
    await expect_box_on_focus("the box after a resize");
  });

  await run_case("the box follows a layout shift that fires no scroll or resize", async () => {
    await open_results("shift");
    await press_keys("j");
    await expect_box_on_focus("the box on the first result");
    await in_active_tab(`document.getElementById("r0").closest(".MjjYud").style.marginLeft = "150px"; 0`);
    await expect_box_on_focus("the box after the shift");
  });

  await run_case("focus leaving the result clears the box", async () => {
    await open_results("blur");
    await press_keys("j");
    await expect_box_on_focus("the box on the first result");
    await in_active_tab("document.activeElement.blur(); 0");
    await expect_no_box("the box to clear on blur");
  });

  // The More results button loads in two steps, a spinner first and the results 300 ms later, and drops the first result as a virtualized list does, so the old count is no longer the index of the first new result.
  await run_case("on ddg, after ]] loads more results the box moves to the first new one", async () => {
    await open_page("controls", "ddg_more", { new_tab: true });
    await in_active_tab(`(() => {
      const result = (index) => '<li><article data-testid="result" style="height:60px;margin-bottom:40px"><a data-testid="result-title-a" id="d' + index + '" href="#d' + index + '">result ' + index + '</a><p>snippet</p></article></li>';
      const list = document.createElement("ol");
      list.innerHTML = [0, 1, 2, 3].map(result).join("");
      const more = document.createElement("button");
      more.textContent = "More results";
      more.addEventListener("click", () => {
        list.firstElementChild.remove();
        const spinner = document.createElement("div");
        spinner.textContent = "loading";
        more.before(spinner);
        setTimeout(() => (spinner.remove(), list.insertAdjacentHTML("beforeend", [4, 5, 6].map(result).join(""))), 300);
      });
      document.body.prepend(list, more);
      document.activeElement?.blur();
      return true;
    })()`);
    await enter_item_mode();
    await press_keys("jj");
    await expect_focus("d1");
    await press_keys("-k", "bracketright", "-k", "bracketright");
    await expect_focus("d4");
    await in_active_tab(`document.getElementById("d4").closest("article").id = "a4"; 0`);
    await expect_box_on("a4", "the box on the first new result");
  });

  // The Google Videos shape: every video sits in one result block, each in its own data-hveid block inside the block's own data-hveid. The box must sit on one video, never on the block.
  await run_case("on google videos, j walks the videos one by one inside the one result block and the box spans a single video", async () => {
    await open_page("controls", "gvid_list", { new_tab: true });
    await enter_item_mode();
    await in_active_tab(`(() => {
      const column = document.createElement("div");
      column.id = "center_col";
      const block = (indexes) => '<div class="MjjYud"><div data-hveid="group">' + indexes.map((index) => '<div><div data-hveid="v' + index + '" id="video' + index + '" style="height:80px;width:300px;margin-bottom:30px"><div><a id="v' + index + '" href="#v' + index + '"><h3>video ' + index + '</h3></a><span>youtube.com snippet</span></div></div></div>').join("") + '</div></div>';
      column.innerHTML = '<div id="search">' + block([0, 1, 2, 3]) + '</div><div id="next_page">' + block([4, 5]) + '</div>';
      document.body.prepend(column);
      document.activeElement?.blur();
      window.scrollTo(0, 0);
      return true;
    })()`);
    await press_keys("j");
    await expect_focus("v0");
    await expect_box_on("video0", "the box on the first video alone");
    await press_keys("j");
    await expect_focus("v1");
    await expect_box_on("video1", "the box on the second video alone");
    await press_keys("G");
    await expect_focus("v5");
    await expect_box_on("video5", "the box on the last video, in the next-page block below #search");
    await press_keys("k");
    await expect_focus("v4");
    await press_keys("k");
    await expect_focus("v3");
    await press_keys("-k", "Return");
    await poll_until("the address to name the fourth video", async () => (await in_active_tab("location.hash")) === "#v3");
  });

  // The DuckDuckGo Videos shape: a grid of links, each around an article, so the link is the item and takes the focus itself.
  await run_case("on ddg videos, hjkl walk the grid of video links and Enter opens one", async () => {
    await open_page("controls", "dvid_grid", { new_tab: true });
    await enter_item_mode();
    await in_active_tab(`(() => {
      const videos = document.createElement("div");
      videos.dataset.testid = "zci-videos";
      videos.innerHTML = '<ol style="list-style:none;margin:0;padding:0;display:grid;grid-template-columns:repeat(3,200px);gap:12px">' + [0, 1, 2, 3, 4, 5].map((index) => '<li><a id="d' + index + '" href="#d' + index + '" style="display:block"><article style="height:100px">video ' + index + '</article></a></li>').join("") + '</ol>';
      document.body.prepend(videos);
      document.activeElement?.blur();
      window.scrollTo(0, 0);
      return true;
    })()`);
    await press_keys("j");
    await expect_focus("d0");
    await press_keys("l");
    await expect_focus("d1");
    await press_keys("j");
    await expect_focus("d4");
    await press_keys("h");
    await expect_focus("d3");
    await press_keys("k");
    await expect_focus("d0");
    await press_keys("G");
    await expect_focus("d5");
    await press_keys("-k", "Return");
    await poll_until("the address to name the last video", async () => (await in_active_tab("location.hash")) === "#d5");
  });

  // A page of one site that lists both result shapes: ddg articles and image tiles. Which one j walks depends on the row the address matches.
  const open_both_shapes = async (id) => {
    await open_page("controls", id, { new_tab: true });
    await enter_item_mode();
    await in_active_tab(`(() => {
      const list = document.createElement("ol");
      list.innerHTML = [0, 1].map((index) => '<li><article data-testid="result" style="height:60px;margin-bottom:40px"><a data-testid="result-title-a" id="d' + index + '" href="#d' + index + '">result ' + index + '</a></article></li>').join("") + '<li style="display:flex;gap:10px"><figure style="margin:0;width:120px;height:80px"><a id="t0" href="#t0">tile</a></figure></li>';
      document.body.prepend(list);
      document.activeElement?.blur();
      window.scrollTo(0, 0);
      return true;
    })()`);
  };
  const badge = () => in_active_tab(`document.querySelector("[data-desertfox-mode]")?.getAttribute("data-desertfox-mode") ?? null`);
  const expect_badge = (label) => poll_until(`the ${label} badge`, async () => (await badge()) === label);
  const push_to = (id) => in_active_tab(`history.pushState({}, "", location.pathname + "?id=${id}"); 0`);
  const blur_and_top = () => in_active_tab("document.activeElement?.blur(); window.scrollTo(0, 0); 0");

  await run_case("a pushState from the ddg row to the images row switches the row, and history.back switches it back", async () => {
    await open_both_shapes("ddg_spa");
    await press_keys("j");
    await expect_focus("d0");
    await push_to("img_spa");
    // The reply lands a moment after the address change.
    await sleep(500);
    await blur_and_top();
    await press_keys("j");
    await expect_focus("t0");
    await in_active_tab("history.back(); 0");
    await sleep(500);
    await blur_and_top();
    await press_keys("j");
    await expect_focus("d0");
  });

  await run_case("a keymap update ends a running site mode even when the page's answer is unchanged", async () => {
    await open_page("controls", "mode_update", { new_tab: true });
    await press_keys("v");
    await expect_badge("SPY");
    await load_config_dir(config_dir);
    await expect_badge("NORMAL");
  });

  // A stand-in for Google's loading bar: its script focuses a progressbar when a load starts, then hands the focus to a result. in_active_tab runs as a script, so the box reads these moves as the page's, not the user's.
  const steal_focus = () => in_active_tab(`(() => {
    let loader = document.getElementById("loader");
    if (!loader) {
      loader = Object.assign(document.createElement("div"), { id: "loader", tabIndex: -1, textContent: "Loading..." });
      loader.setAttribute("role", "progressbar");
      document.body.append(loader);
    }
    loader.focus({ preventScroll: true });
    return document.activeElement === loader;
  })()`);
  const page_focuses = (id) => in_active_tab(`document.getElementById(${JSON.stringify(id)}).focus(); 0`);
  const item_rect_of = (id) => in_active_tab(`(() => { const r = document.getElementById(${JSON.stringify(id)}).closest(".MjjYud").getBoundingClientRect(); return { left: r.left, top: r.top, width: r.width, height: r.height }; })()`);
  const expect_box_stays_on_item_of = async (id, what) => {
    const drawn = await box();
    expect(drawn !== null && near(drawn, await item_rect_of(id)), `${what}: the box is ${JSON.stringify(drawn)}`);
  };
  // Shorter than the grace a page-made focus move gets, so a box gone by then was cleared at once.
  const AT_ONCE_MS = 400;

  await run_case("a page script that moves the focus to a loader keeps the box, and the box follows the focus to the result the page picks", async () => {
    await open_results("loader");
    await press_keys("j");
    await expect_box_on_focus("the box on the first result");
    expect(await steal_focus(), "the loader did not take the focus");
    await sleep(300);
    await expect_box_stays_on_item_of("r0", "the box left the result when the loader took the focus");
    await page_focuses("r3");
    await expect_box_on_focus("the box on the result the page focused");
  });

  await run_case("after Escape, a j that only scrolls redraws the box, and a click beside the results then clears it at once", async () => {
    await open_results("tall_redraw_click", 3000);
    await press_keys("j");
    await expect_box_on_focus("the box on the tall result");
    await press_keys("-k", "Escape");
    await expect_no_box("the box to clear on Escape");
    await enter_item_mode();
    await press_keys("j");
    await poll_until("the box back on the tall result", async () => (await box()) !== null);
    // Beside the tall result, below the top of the view, which the scroll moved past the top of #search.
    await click_element(rdp, in_active_tab, "r0", 400, 200);
    await sleep(AT_ONCE_MS);
    expect((await box()) === null, "the redrawn box outlived a click elsewhere");
  });

  // The session delivers a pointer move only with a press, so a click on the focused title link puts the pointer over its result without moving the focus. A click beside the results takes the pointer away again.
  const hover_title = (id) => click_element(rdp, in_active_tab, id, 5, 5);
  const hover_away = () => click_element(rdp, in_active_tab, "search", 400, 30);
  const rect_of = (expression) => in_active_tab(`(() => { const r = (${expression}).getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }; })()`);

  await run_case("under the pointer, the box on the focused result covers a part of the result that grows past it", async () => {
    await open_results("overflow");
    await press_keys("j");
    await expect_box_on_focus("the box on the first result");
    // As a hover zoom does: a child that pokes out past the right and bottom edges.
    await in_active_tab(`(() => { const item = document.getElementById("r0").closest(".MjjYud"); item.id = "item0"; item.append(Object.assign(document.createElement("div"), { id: "zoomed", style: "position:relative;left:250px;width:100px;height:20px;top:20px" })); return 0; })()`);
    await hover_title("r0");
    await poll_until("the box to cover the zoomed part", async () => {
      const drawn = await box();
      const item = await rect_of(`document.getElementById("item0")`);
      const zoomed = await rect_of(`document.getElementById("zoomed")`);
      const union = { left: Math.min(item.left, zoomed.left), top: Math.min(item.top, zoomed.top), width: Math.max(item.right, zoomed.right) - Math.min(item.left, zoomed.left), height: Math.max(item.bottom, zoomed.bottom) - Math.min(item.top, zoomed.top) };
      return drawn !== null && near(drawn, union);
    });
    expect((await focused()) === "r0", `the click moved the focus to ${await focused()}`);
    await hover_away();
  });

  // As a Google Shopping tile does: its image grows when the tile holds the focus, which j gives it with no pointer event.
  await run_case("on a tile whose image grows while the tile holds the focus, j draws the box over the grown image", async () => {
    await open_results("focus_zoom");
    await in_active_tab(`(() => {
      const style = document.createElement("style");
      style.textContent = "#focus_img { width: 100px; height: 20px; } .MjjYud:focus-within #focus_img { width: 400px; height: 120px; }";
      document.head.append(style);
      document.getElementById("r0").closest(".MjjYud").append(Object.assign(document.createElement("div"), { id: "focus_img" }));
      return 0;
    })()`);
    await press_keys("j");
    await expect_focus("r0");
    await poll_until("the box to cover the grown image", async () => {
      const drawn = await box();
      const item = await rect_of(`document.getElementById("r0").closest(".MjjYud")`);
      const image = await rect_of(`document.getElementById("focus_img")`);
      const union = { left: Math.min(item.left, image.left), top: Math.min(item.top, image.top), width: Math.max(item.right, image.right) - Math.min(item.left, image.left), height: Math.max(item.bottom, image.bottom) - Math.min(item.top, image.top) };
      return drawn !== null && union.width > item.right - item.left && near(drawn, union);
    });
  });

  await run_case("under the pointer, the box ignores hidden, transparent, off-screen and clipped children", async () => {
    await open_results("unseen_children");
    await in_active_tab(`(() => {
      const item = document.getElementById("r0").closest(".MjjYud");
      item.id = "item0";
      const poke = "position:relative;left:250px;width:100px;height:20px;";
      const add = (style, parent = item) => parent.append(Object.assign(document.createElement("div"), { style }));
      add(poke + "visibility:hidden");
      add(poke + "opacity:0");
      add("position:absolute;left:-9999px;width:100px;height:20px");
      const clipper = document.createElement("div");
      clipper.style.cssText = "overflow:hidden;height:10px";
      add("width:900px;height:200px", clipper);
      item.append(clipper);
      return 0;
    })()`);
    await press_keys("j");
    await expect_focus("r0");
    await hover_title("r0");
    expect(await in_active_tab(`document.getElementById("item0").matches(":hover")`), "the pointer is not over the item");
    await sleep(300);
    await expect_box_stays_on_item_of("r0", "the box stretched over a child that is not seen");
    await hover_away();
  });
}
