// The media mode. aa and the ;M hint start it, an element fullscreen starts it too, and it ends on Escape, on the end of the fullscreen and on a page change, in every frame of the tab.
// The page /media_mode has a large video in a player box, a small one, a field and tall filler. Its videos report each change, so a key's effect reads from the page.
// Outside fullscreen the badge reads MEDIA, in fullscreen it hides (a label of ""), and NORMAL is the way out. The mode of a frame also shows in whether j scrolls it.

import { appendFileSync } from "node:fs";
import { join } from "node:path";

export const areas = ["media", "keys", "hints"];

// A site row in the shape of the shipped youtube row, on pages of this piece: `]]` sends Ctrl+Right to the player box, `]s` opens the chapter list, and `/` leaves fullscreen only while the page is in it before it sends the key to the field. The shipped row matches www.youtube.com only.
const player_key = (key, key_code, extra = "") => `page.send_key --key=${key} --key_code=${key_code} ${extra} --target=#player`;
const SITE_ROW = [
  "",
  "[[site_rules]]",
  'site = "*://127.0.0.1/*?id=p29_row*"',
  "[site_rules.keymap.media]",
  `"]]" = "${player_key("ArrowRight", 39, "--ctrl")}"`,
  '"]s" = \'cmdline.open --text="chapter "\'',
  `"/" = [ { run = ["media fullscreen", "${player_key("/", 191)}"], when_present = ":fullscreen" }, { run = "${player_key("/", 191)}" } ]`,
  "[site_rules.bind]",
  `"a/" = [ { run = ["media fullscreen", "${player_key("/", 191)}"], when_present = ":fullscreen" }, { run = "${player_key("/", 191)}" } ]`,
  "",
].join("\n");

export async function run_cases({ close_cmdline, config_copy, load_config_dir, setup, run_case, open_page, press_keys, wait_event, expect_absent, wait_cmdline, events, expect, in_active_tab, poll_until, in_background, hint_label_count, scroll_delta_by_press, scroll_of, wait_takes_keys }) {
  await setup("load a config with a media-mode row that sends keys to the player", async () => {
    const dir = config_copy();
    appendFileSync(join(dir, "settings.toml"), SITE_ROW);
    await load_config_dir(dir);
  });

  const indicator = (page_id, label) => (event) => event.type === "indicator" && event.page_id === page_id && event.label === label;
  const media = (page_id, type, video, check = () => true) => (event) => event.page_id === page_id && event.type === `media_${type}` && event.video === video && check(event);
  const read_toast = () =>
    in_active_tab(`(() => {
      const host = [...document.documentElement.children].find((child) => child.style.zIndex === "2147483645");
      return host ? host.openOrClosedShadowRoot.querySelector(".desertfox-toast")?.textContent ?? "" : "";
    })()`);
  // The matched toast is removed, so the next wait cannot match it again.
  const clear_toast = () => in_active_tab('[...document.documentElement.children].find((child) => child.style.zIndex === "2147483645")?.remove(); 0');
  const wait_toast = async (pattern) => {
    await poll_until(`the notice ${pattern}`, async () => pattern.test(await read_toast()));
    await clear_toast();
  };
  const hidden = (mark, page_id) => wait_event(mark, indicator(page_id, ""), `the badge of ${page_id} to hide`);
  const shown = (mark, page_id) => wait_event(mark, indicator(page_id, "MEDIA"), `the badge of ${page_id} to read MEDIA`);
  const normal = (mark, page_id) => wait_event(mark, indicator(page_id, "NORMAL"), `the badge of ${page_id} to read NORMAL`);
  // j changes the volume of the main video in the media mode and scrolls the page in normal mode.
  const j_is_media = async (page_id, volume) => {
    const mark = events.length;
    await press_keys("j");
    await wait_event(mark, media(page_id, "volumechange", "big", (event) => Math.abs(event.volume - volume) < 0.001), `the volume at ${volume}`);
  };
  const j_scrolls = async (page_id) => expect((await scroll_delta_by_press(page_id, ["j"])) > 0, `j did not scroll ${page_id}`);
  // The panel of the media keys opens by itself on entry. Waiting for it keeps a late bundle load from holding the next key.
  const panel_up = (what) => poll_until(what, async () => await in_active_tab('[...document.documentElement.children].some((c) => c.getAttribute("data-desertfox-layer") === "2147483646" && c.matches(":popover-open"))'));
  const open_media_page = async (id) => {
    await open_page("media_mode", id, { new_tab: true });
    const mark = events.length;
    await press_keys("a", "a");
    await shown(mark, id);
    await panel_up(`the media panel of ${id}`);
  };
  const focus_frame = async (host_id, element_id = "frame", page_id = `${host_id}_inner`) => {
    const mark = events.length;
    const before_focus = mark;
    await in_active_tab(`document.getElementById("${element_id}").contentWindow.focus(); 0`);
    await wait_event(mark, (event) => event.type === "window_focus" && event.page_id === page_id, `${page_id} to take the focus`);
    // A first script focus into a frame of another site parks it unless the frame has had a click or key (src/background/tab_modes.ts). The decision is in the record once the frame is parked or holds the focus. A parked frame gets its focus a second time, after the top page took the focus back.
    if (element_id === "slow") {
      const record = () => in_background(`browser.tabs.query({ active: true, currentWindow: true }).then(async ([tab]) => (await browser.storage.local.get("desertfox_tab_mode_" + tab.id))["desertfox_tab_mode_" + tab.id] ?? {})`);
      await poll_until("the background to decide the first focus of the frame", async () => {
        const { parked, focused_child } = await record();
        return parked !== undefined || focused_child !== undefined;
      });
      if ((await record()).parked !== undefined) {
        await wait_event(before_focus, (event) => event.type === "window_focus" && event.page_id === host_id, "the top page to take the focus back from the parked frame");
        const again = events.length;
        await in_active_tab(`document.getElementById("${element_id}").contentWindow.focus(); 0`);
        await wait_event(again, (event) => event.type === "window_focus" && event.page_id === page_id, `${page_id} to take the focus again`);
      }
    }
    await wait_takes_keys(page_id);
  };
  const focus_top = async (host_id) => {
    const mark = events.length;
    await in_active_tab('document.getElementById("frame").blur(); window.focus(); 0');
    await wait_event(mark, (event) => event.type === "window_focus" && event.page_id === host_id, `${host_id} to take the focus`);
    await wait_takes_keys(host_id);
  };

  await run_case("aa enters the mode with no fullscreen and the badge reads MEDIA, and every key changes the main video", async () => {
    const id = "p29_keys";
    await open_page("media_mode", id, { new_tab: true });
    const start = events.length;
    await press_keys("a", "a");
    await shown(start, id);
    let mark = events.length;
    await press_keys("l");
    await wait_event(mark, media(id, "seeked", "big", (event) => Math.round(event.time) === 5), "the large video at 5 s");
    mark = events.length;
    await press_keys("3", "j");
    await wait_event(mark, media(id, "volumechange", "big", (event) => Math.abs(event.volume - 0.85) < 0.001), "three steps down, 85 percent");
    mark = events.length;
    await press_keys("k");
    await wait_event(mark, media(id, "volumechange", "big", (event) => Math.abs(event.volume - 0.9) < 0.001), "90 percent");
    mark = events.length;
    await press_keys("m");
    await wait_event(mark, media(id, "volumechange", "big", (event) => event.muted === true), "muted");
    await press_keys("m");
    await wait_event(mark, media(id, "volumechange", "big", (event) => event.muted === false), "unmuted");
    mark = events.length;
    await press_keys(">");
    await wait_event(mark, media(id, "ratechange", "big", (event) => event.rate === 1.05), "1.05x");
    mark = events.length;
    await press_keys("<");
    await wait_event(mark, media(id, "ratechange", "big", (event) => event.rate === 1), "1x");
    await press_keys(">");
    mark = events.length;
    await press_keys("=");
    await wait_event(mark, media(id, "ratechange", "big", (event) => event.rate === 1), "reset to 1x");
    mark = events.length;
    await press_keys("0");
    await wait_event(mark, media(id, "seeked", "big", (event) => event.time < 0.5), "0 goes to the start");
    mark = events.length;
    await press_keys("5", "0", "%");
    await wait_event(mark, media(id, "seeked", "big", (event) => Math.round(event.time) === 15), "50% goes to the middle");
    mark = events.length;
    await press_keys("$");
    await wait_event(mark, media(id, "seeked", "big", (event) => event.time > 29 || event.time < 1), "$ goes to the end");
    // The fixture videos start with loop on.
    await press_keys("r");
    await wait_toast(/^Loop off$/);
    await press_keys("r");
    await wait_toast(/^Loop on$/);
    await press_keys("i");
    await wait_toast(/loop/);
    await press_keys("L");
    await wait_toast(/^No next video$/);
    await press_keys("H");
    await wait_toast(/^No previous video$/);
    mark = events.length;
    await press_keys("-k", "space");
    await wait_event(mark, media(id, "play", "big"), "Space plays the video");
    mark = events.length;
    await press_keys("p");
    await wait_event(mark, media(id, "pause", "big"), "p pauses the video");
    mark = events.length;
    await press_keys("p");
    await wait_event(mark, media(id, "play", "big"), "p plays the video");
    await expect_absent(mark, id, (event) => event.type === "media_fullscreen", "a key fullscreened the video");
    await expect_absent(start, id, (event) => event.type === "media_fullscreen", "entering the mode fullscreened the video");
  });

  await run_case("in the mode t, s, W and a reach the page, and ;m, a broken ;l and : act", async () => {
    const id = "p29_site_keys";
    await open_media_page(id);
    await in_active_tab('document.documentElement.dataset.seen = ""; window.addEventListener("keydown", (event) => { if (!event.repeat && event.key !== "Shift") document.documentElement.dataset.seen += event.key; }); 0');
    await press_keys("t", "M", "s", "W", "a", "a", "[", "v");
    await poll_until("the page to get the keys", async () => (await in_active_tab("document.documentElement.dataset.seen")) === "tMsWaa[v");
    const mark = events.length;
    await press_keys(";", "l");
    await wait_event(mark, media(id, "seeked", "big", (event) => Math.round(event.time) === 5), "l to seek, since ;l is not in the mode");
    await press_keys(";m");
    await poll_until("the hint labels", async () => (await hint_label_count()) === 2);
    await press_keys("-k", "Escape");
    await poll_until("the labels gone", async () => (await hint_label_count()) === 0);
    await j_is_media(id, 0.95);
    await press_keys(":");
    await wait_cmdline((line) => line.open, "the line to open");
    await press_keys("-k", "Escape");
  });

  await run_case(";M pins the hinted video, the keys act on it until the mode ends, and a new start drops the pin", async () => {
    const id = "p29_pin";
    await open_page("media_mode", id, { new_tab: true });
    await press_keys(";M");
    await poll_until("the hint labels", async () => (await hint_label_count()) === 2);
    await press_keys("s");
    await poll_until("the labels gone", async () => (await hint_label_count()) === 0);
    let mark = events.length;
    await press_keys("m");
    await wait_event(mark, media(id, "volumechange", "small", (event) => event.muted === true), "the small video muted");
    await expect_absent(mark, id, media(id, "volumechange", "big"), "the large video changed");
    mark = events.length;
    await press_keys("-k", "Escape");
    await normal(mark, id);
    mark = events.length;
    await press_keys("a", "a");
    await shown(mark, id);
    mark = events.length;
    await press_keys("m");
    await wait_event(mark, media(id, "volumechange", "big", (event) => event.muted === true), "the large video muted after a new start");
    await expect_absent(mark, id, media(id, "volumechange", "small"), "the small video changed after a new start");
  });

  await run_case("keys typed right behind aa do not break the mode", async () => {
    const id = "p29_early";
    await open_page("media_mode", id, { new_tab: true });
    const start = events.length;
    await press_keys("a", "a", "l");
    await shown(start, id);
    const mark = events.length;
    await press_keys("0");
    await wait_event(mark, media(id, "seeked", "big", (event) => event.time < 0.5), "0 goes to the start, so the mode holds");
  });

  await run_case("F fullscreens the player box and the mode stays, and F again leaves it and the mode returns to normal at once", async () => {
    const id = "p29_f";
    await open_media_page(id);
    let mark = events.length;
    await press_keys("F");
    const entered = await wait_event(mark, (event) => event.page_id === id && event.type === "media_fullscreen" && event.element === "player", "fullscreen to start");
    expect(entered.element === "player", "the player box did not go fullscreen");
    await expect_absent(mark, id, indicator(id, "NORMAL"), "the mode left when the fullscreen started");
    await j_is_media(id, 0.95);
    mark = events.length;
    await press_keys("F");
    await wait_event(mark, (event) => event.page_id === id && event.type === "media_fullscreen" && event.element === "", "fullscreen to end");
    await normal(mark, id);
    await j_scrolls(id);
  });

  // The shape of YouTube: the video sits under a box with no height, inside a player that is wider than the video and holds the site's own fullscreen button.
  await run_case("F in a player whose video sits under a box with no area clicks the site's button, and `f` then labels it", async () => {
    const id = "p29_f_site_button";
    await open_page("media_mode", id, { new_tab: true });
    await in_active_tab(`(() => {
      const player = document.getElementById("player");
      const site = document.createElement("div");
      site.id = "site_player";
      site.style.cssText = "position:relative;width:480px;height:240px;background:#111";
      const no_area = document.createElement("div");
      no_area.style.cssText = "width:320px;height:0";
      const button = document.createElement("button");
      button.className = "site-fullscreen-button";
      button.textContent = "full";
      button.style.cssText = "position:absolute;right:4px;bottom:4px;z-index:2";
      button.addEventListener("click", () => site.requestFullscreen());
      player.before(site);
      site.append(no_area, button);
      no_area.append(player);
      return 0;
    })()`);
    let mark = events.length;
    await press_keys("a", "a");
    await shown(mark, id);
    await panel_up(`the media panel of ${id}`);
    mark = events.length;
    await press_keys("F");
    await wait_event(mark, (event) => event.page_id === id && event.type === "media_fullscreen" && event.element === "site_player", "the site's player to go fullscreen");
    await expect_absent(mark, id, indicator(id, "NORMAL"), "the mode left when the fullscreen started");
    await j_is_media(id, 0.95);
    // The site's button sits over the player, so `f` finds it: the bare video in full screen left no hints.
    await press_keys("f");
    await poll_until("hint labels over the fullscreen player", async () => (await hint_label_count()) > 0);
  });

  const fade_player = `(() => {
      const player = document.getElementById("player");
      const site = document.createElement("div");
      site.id = "site_player";
      site.style.cssText = "position:relative;width:480px;height:240px;background:#111";
      const early = document.createElement("a");
      early.href = "#early";
      early.textContent = "early link";
      early.style.cssText = "display:block";
      const bar = document.createElement("div");
      bar.style.cssText = "position:absolute;left:0;right:0;bottom:0;height:40px;opacity:0;pointer-events:none";
      const button = document.createElement("button");
      button.id = "fade_button";
      button.textContent = "settings";
      // The site's own fullscreen button marks the box as the player.
      const full = document.createElement("button");
      full.className = "site-fullscreen-button";
      full.textContent = "full";
      bar.append(button, full);
      site.append(bar);
      player.before(early, site);
      site.append(player);
      const state = document.documentElement.dataset;
      state.moves = "0";
      state.shown = "0";
      let last_x = null;
      let hide_timer;
      site.addEventListener("mousemove", (event) => {
        state.moves = String(Number(state.moves) + 1);
        if (event.clientX === last_x) return;
        last_x = event.clientX;
        // A player that mounts its controls a moment after the move sets a delay.
        setTimeout(() => {
          bar.style.display = "";
          bar.style.cssText = bar.style.cssText.replace("opacity:0;pointer-events:none", "opacity:1;pointer-events:auto");
        }, Number(state.delay || 0));
        state.shown = "1";
        clearTimeout(hide_timer);
        hide_timer = setTimeout(() => {
          bar.style.cssText = bar.style.cssText.replace("opacity:1;pointer-events:auto", "opacity:0;pointer-events:none");
          state.shown = "0";
        }, 1500);
      });
      // The page replaces its player box on a click when swap is set, as a site does when it rebuilds its player.
      button.addEventListener("click", () => {
        if (state.swap !== "1") return;
        const fresh = site.cloneNode(false);
        fresh.append(...site.childNodes);
        site.replaceWith(fresh);
      });
      return 0;
    })()`;

  // A player whose bar fades with pointer-events none and ignores a move to the point it saw last, as YouTube does. A link before the player in document order shows that the player's controls take the first label.
  await run_case("`f` in the mode wakes a faded bar, keeps it shown, labels the player's controls first, and Escape stops the events", async () => {
    const id = "p29_wake";
    await open_page("media_mode", id, { new_tab: true });
    await in_active_tab(fade_player);
    const read = (name) => in_active_tab(`document.documentElement.dataset.${name}`);
    const mark = events.length;
    await press_keys("a", "a");
    await shown(mark, id);
    await panel_up(`the media panel of ${id}`);
    // No hint was asked for yet, so no event reached the page.
    expect((await read("moves")) === "0", "the page got a move before any hint started");
    await press_keys("f");
    await poll_until("the hint labels over the woken bar", async () => (await hint_label_count()) >= 3);
    // The label of the bar's button sits first: it is the first label of the set, and the early link comes after.
    const first_label_at_button = await in_active_tab(`(() => {
      const host = [...document.documentElement.children].find((child) => child.getAttribute("data-desertfox-layer") === "2147483643");
      const first = host.openOrClosedShadowRoot.querySelector(".desertfox-hint").getBoundingClientRect();
      const button = document.getElementById("fade_button").getBoundingClientRect();
      const all = [...host.openOrClosedShadowRoot.querySelectorAll(".desertfox-hint")].map((label) => label.textContent + "@" + Math.round(label.getBoundingClientRect().left) + "," + Math.round(label.getBoundingClientRect().top));
      return Math.abs(first.left - button.left) < 60 && Math.abs(first.top - button.top) < 60 ? true : all.join(" ") + " button@" + Math.round(button.left) + "," + Math.round(button.top);
    })()`);
    expect(first_label_at_button === true, `the first label is not on the player's bar button: ${first_label_at_button}`);
    // The page's own timer hides the bar after 1.5 s, so a bar still shown after 3 s was held by the repeat.
    await new Promise((resolve) => setTimeout(resolve, 3000));
    expect((await read("shown")) === "1", "the bar faded while the labels were up");
    await press_keys("-k", "Escape");
    await poll_until("the labels gone", async () => (await hint_label_count()) === 0);
    const after_escape = await read("moves");
    await new Promise((resolve) => setTimeout(resolve, 1200));
    expect((await read("moves")) === after_escape, "moves went on after Escape");
    await poll_until("the page's own timer to hide the bar", async () => (await read("shown")) === "0");
    await j_is_media(id, 0.95);
  });

  await run_case("`f` labels controls that the player mounts 150 ms after the wake from display none, with no key between", async () => {
    const id = "p29_wake_late";
    await open_page("media_mode", id, { new_tab: true });
    await in_active_tab(fade_player);
    await in_active_tab('document.documentElement.dataset.delay = "150"; document.getElementById("site_player").firstChild.style.display = "none"; 0');
    const mark = events.length;
    await press_keys("a", "a");
    await shown(mark, id);
    await panel_up(`the media panel of ${id}`);
    await press_keys("f");
    await poll_until("the first label on the bar button after the late read", async () => await in_active_tab(`(() => {
      const host = [...document.documentElement.children].find((child) => child.getAttribute("data-desertfox-layer") === "2147483643");
      const first = host?.openOrClosedShadowRoot?.querySelector(".desertfox-hint")?.getBoundingClientRect();
      const button = document.getElementById("fade_button").getBoundingClientRect();
      return !!first && Math.abs(first.left - button.left) < 60 && Math.abs(first.top - button.top) < 60;
    })()`));
    await press_keys("-k", "Escape");
    await poll_until("the labels gone", async () => (await hint_label_count()) === 0);
  });

  await run_case("a rapid pick that rebuilds the player's box keeps the new player's controls first", async () => {
    const id = "p29_wake_rapid";
    await open_page("media_mode", id, { new_tab: true });
    await in_active_tab(fade_player);
    await in_active_tab('document.documentElement.dataset.swap = "1"; 0');
    const mark = events.length;
    await press_keys("a", "a");
    await shown(mark, id);
    await panel_up(`the media panel of ${id}`);
    const first_label = (host_layer) => in_active_tab(`(() => {
      const host = [...document.documentElement.children].find((child) => child.getAttribute("data-desertfox-layer") === "${host_layer}");
      const labels = host?.openOrClosedShadowRoot?.querySelectorAll(".desertfox-hint") ?? [];
      if (labels.length === 0) return "";
      const first = labels[0].getBoundingClientRect();
      const button = document.getElementById("fade_button").getBoundingClientRect();
      return Math.abs(first.left - button.left) < 60 && Math.abs(first.top - button.top) < 60 ? labels[0].textContent : "off:" + labels[0].textContent;
    })()`);
    await press_keys("f");
    await poll_until("the hint labels", async () => (await hint_label_count()) >= 3);
    const typed = await first_label(2147483643);
    expect(typed !== "" && !typed.startsWith("off:"), `the first label is not on the bar button: ${typed}`);
    await press_keys(" ");
    await press_keys(...typed.toLowerCase().split(""));
    // The click swapped the player box. The late read labels again, and the first label must sit on the same button in the new box.
    await poll_until("the page to swap its player", async () => (await in_active_tab('document.getElementById("site_player") !== null && document.getElementById("fade_button").parentElement.parentElement !== null ? "ok" : ""')) === "ok");
    await poll_until("the labels after the rebuild", async () => (await hint_label_count()) >= 3);
    await poll_until("the first label on the bar button after the rebuild", async () => {
      const label = await first_label(2147483643);
      return label !== "" && !label.startsWith("off:");
    });
    await press_keys("-k", "Escape");
    await poll_until("the labels gone", async () => (await hint_label_count()) === 0);
  });

  await run_case("an element fullscreen the site's own key starts enters the mode, and Escape leaves both", async () => {
    const id = "p29_site_escape";
    await open_page("media_mode", id, { new_tab: true });
    let mark = events.length;
    await press_keys("X");
    await wait_event(mark, (event) => event.page_id === id && event.type === "media_fullscreen" && event.element === "player", "fullscreen to start");
    await hidden(mark, id);
    await j_is_media(id, 0.95);
    mark = events.length;
    await press_keys("-k", "Escape");
    await wait_event(mark, (event) => event.page_id === id && event.type === "media_fullscreen" && event.element === "", "fullscreen to end");
    await normal(mark, id);
    await j_scrolls(id);
  });

  await run_case("Escape on the line in fullscreen ends the fullscreen and closes the line, and the mode stays", async () => {
    const id = "p29_line_escape";
    await open_media_page(id);
    let mark = events.length;
    await press_keys("F");
    await wait_event(mark, (event) => event.page_id === id && event.type === "media_fullscreen" && event.element === "player", "fullscreen to start");
    await press_keys(":");
    await wait_cmdline((line) => line.open, "the line to open");
    mark = events.length;
    await press_keys("-k", "Escape");
    await wait_event(mark, (event) => event.page_id === id && event.type === "media_fullscreen" && event.element === "", "fullscreen to end");
    await wait_cmdline((line) => !line.open, "the line to close with the fullscreen");
    await expect_absent(mark, id, indicator(id, "NORMAL"), "the mode ended with the fullscreen");
    await j_is_media(id, 0.95);
  });

  await run_case("the site's own key that leaves the fullscreen returns the mode to normal, and the key reaches the page in the mode", async () => {
    const id = "p29_site_exit";
    await open_page("media_mode", id, { new_tab: true });
    await press_keys("X");
    let mark = events.length;
    await hidden(0, id);
    await press_keys("X");
    await wait_event(mark, (event) => event.page_id === id && event.type === "media_fullscreen" && event.element === "", "the page's own exit");
    await normal(mark, id);
    await j_scrolls(id);
  });

  // The site key enters and leaves fullscreen in one frame while a second frame is busy, so the second frame takes the step on after the mode ended. Its report of the mode must start nothing.
  await run_case("a fullscreen that ends before a second frame takes its step on leaves every frame in normal mode", async () => {
    const id = "p29_pair_late_step";
    const slow_id = `${id}_slow`;
    await open_page("media_mode_pair", id, { new_tab: true });
    // Each frame starts its content script on its first focus.
    await focus_frame(id, "slow", slow_id);
    const stored_child = () =>
      in_background(`browser.tabs.query({ active: true, currentWindow: true }).then(async ([tab]) => {
        const key = "desertfox_tab_mode_" + tab.id;
        return (await browser.storage.local.get(key))[key]?.focused_child ?? null;
      })`);
    let slow_frame_id;
    await poll_until("the record to name the slow frame as the focused child", async () => (slow_frame_id = (await stored_child())?.frame_id) > 0);
    await focus_frame(id);
    const busy_mark = events.length;
    let mark = busy_mark;
    await in_active_tab('document.getElementById("slow").contentWindow.postMessage({ busy: 3000 }, "*"); 0');
    await press_keys("X");
    await wait_event(mark, (event) => event.page_id === `${id}_inner` && event.type === "media_fullscreen" && event.element === "player", "the framed player to go fullscreen");
    mark = events.length;
    await press_keys("X");
    await wait_event(mark, (event) => event.page_id === `${id}_inner` && event.type === "media_fullscreen" && event.element === "", "the framed fullscreen to end");
    await wait_event(busy_mark, (event) => event.page_id === slow_id && event.type === "busy_done", "the busy frame to run again", 8000);
    await focus_frame(id, "slow", slow_id);
    // The step off may still be on its way, and j in the media mode changes the volume instead of scrolling. The inner frame is normal too, so the record must name the slow frame.
    await poll_until("the busy frame to be in normal mode", async () => {
      const child = await stored_child();
      return child?.frame_id === slow_frame_id && child.mode === "normal";
    });
    await j_scrolls(slow_id);
    await focus_frame(id);
    await j_scrolls(`${id}_inner`);
    await focus_top(id);
    await j_scrolls(id);
  });

  await run_case("aa in the top frame starts the mode in a frame that runs DesertFox, j there acts on its video, and Escape in the top frame ends it there", async () => {
    const id = "p29_host_escape";
    await open_page("media_mode_host", id, { new_tab: true });
    // The frame starts its content script on its first focus.
    await focus_frame(id);
    await focus_top(id);
    let mark = events.length;
    await press_keys("a", "a");
    await shown(mark, id);
    await focus_frame(id);
    await j_is_media(`${id}_inner`, 0.95);
    await focus_top(id);
    mark = events.length;
    await press_keys("-k", "Escape");
    await normal(mark, id);
    await j_scrolls(id);
    await focus_frame(id);
    mark = events.length;
    await press_keys("j");
    await wait_event(mark, scroll_of(`${id}_inner`), "j to scroll the frame, which the mode left");
    await expect_absent(mark, `${id}_inner`, (event) => event.page_id === `${id}_inner` && event.type === "media_volumechange", "the frame still took media keys");
  });

  await run_case("a frame first focused after aa joins the mode, a media key acts there, and Escape ends it", async () => {
    const id = "p29_host_late";
    await open_page("media_mode_host", id, { new_tab: true });
    const mark = events.length;
    await press_keys("a", "a");
    await shown(mark, id);
    await focus_frame(id);
    await j_is_media(`${id}_inner`, 0.95);
    const escape_mark = events.length;
    await press_keys("-k", "Escape");
    // The frame keeps the focus in normal mode, so the badge reads FRAME.
    await wait_event(escape_mark, indicator(id, "FRAME"), `the badge of ${id} to read FRAME`);
    await j_scrolls(`${id}_inner`);
    await focus_top(id);
    await j_scrolls(id);
  });

  await run_case("F in the top frame fullscreens a video in a frame, and the end of the fullscreen returns every frame to normal", async () => {
    const id = "p29_host_full";
    await open_page("media_mode_host", id, { new_tab: true });
    await focus_frame(id);
    await focus_top(id);
    let mark = events.length;
    await press_keys("a", "a");
    await shown(mark, id);
    mark = events.length;
    await press_keys("F");
    await wait_event(mark, (event) => event.page_id === `${id}_inner` && event.type === "media_fullscreen" && event.element === "player", "the framed player to go fullscreen");
    mark = events.length;
    await press_keys("-k", "Escape");
    await wait_event(mark, (event) => event.page_id === `${id}_inner` && event.type === "media_fullscreen" && event.element === "", "the framed fullscreen to end");
    await normal(mark, id);
    await j_scrolls(id);
    await focus_frame(id);
    mark = events.length;
    await press_keys("j");
    await wait_event(mark, scroll_of(`${id}_inner`), "j to scroll the frame, which the mode left");
  });

  // The fullscreen ends in both frames. The frame without the line reports normal, which must not end the mode the line returns to.
  const line_escape_in_framed_fullscreen = async (id, line_frame) => {
    await open_page("media_mode_host", id, { new_tab: true });
    await focus_frame(id);
    await focus_top(id);
    let mark = events.length;
    await press_keys("a", "a");
    await shown(mark, id);
    if (line_frame === "frame") await focus_frame(id);
    mark = events.length;
    await press_keys("F");
    await wait_event(mark, (event) => event.page_id === `${id}_inner` && event.type === "media_fullscreen" && event.element === "player", "the framed player to go fullscreen");
    await press_keys(":");
    await wait_cmdline((line) => line.open && line.ready, "the line to open");
    mark = events.length;
    await press_keys("-k", "Escape");
    await wait_event(mark, (event) => event.page_id === `${id}_inner` && event.type === "media_fullscreen" && event.element === "", "the framed fullscreen to end");
    await wait_cmdline((line) => !line.open, "the line to close with the fullscreen");
    // The barrier key reaches the frame that holds the focus, and the top frame draws the badge.
    await expect_absent(mark, line_frame === "frame" ? `${id}_inner` : id, indicator(id, "NORMAL"), "the mode ended with the fullscreen");
    // The focus stays in the frame of the line, so the other frame takes the second key.
    await j_is_media(`${id}_inner`, 0.95);
    await (line_frame === "frame" ? focus_top : focus_frame)(id);
    await j_is_media(`${id}_inner`, 0.9);
  };

  await run_case("Escape on the line of the framed player's frame in fullscreen keeps the mode in every frame", () => line_escape_in_framed_fullscreen("p29_host_line_frame", "frame"));

  await run_case("Escape on the line of the top frame while a framed player is fullscreen keeps the mode in every frame", () => line_escape_in_framed_fullscreen("p29_host_line_top", "top"));

  // The page stands in for YouTube: it records the keys the player box gets, and a "/" focuses the field only outside fullscreen, as YouTube's search key does.
  const watch_player = (id) =>
    in_active_tab(`(() => {
      document.documentElement.dataset.p29Keys = "";
      document.getElementById("player").addEventListener("keydown", (event) => {
        document.documentElement.dataset.p29Keys += event.key + (event.ctrlKey ? "+ctrl" : "") + ",";
        if (event.key === "/" && !document.fullscreenElement) document.getElementById("typing").focus();
      });
      return ${JSON.stringify(id)};
    })()`);
  const player_keys = () => in_active_tab("document.documentElement.dataset.p29Keys");
  const typing_has_focus = () => in_active_tab('document.activeElement?.id === "typing"');

  await run_case("a row's media key sends its key to the player and the mode stays", async () => {
    const id = "p29_row_key";
    await open_media_page(id);
    await watch_player(id);
    await press_keys("]", "]");
    await poll_until("Ctrl+ArrowRight at the player", async () => (await player_keys()) === "ArrowRight+ctrl,");
    expect(!(await typing_has_focus()), "the chapter key moved the focus");
    await j_is_media(id, 0.95);
  });

  // The page stands in for YouTube's chapter panels: each chapter sits in two lists, as on the real page, and a row of another video is there too.
  const add_chapter_rows = (id) =>
    in_active_tab(`(() => {
      const row = (video, start, title) => '<ytd-macro-markers-list-item-renderer><a href="/watch?v=' + video + (start ? '&t=' + start + 's' : '') + '"><div id="details">\\n ' + title + '\\n ' + title + '\\n 0:0' + start + '\\n</div></a></ytd-macro-markers-list-item-renderer>';
      const list = [row("stale_video", 3, "Left over"), row("${id}", 0, "Opening"), row("${id}", 12, "Middle part"), row("${id}", 20, "Closing")].join("");
      history.replaceState(null, "", location.search + "&v=${id}");
      document.body.insertAdjacentHTML("beforeend", list + list);
      return 0;
    })()`);

  await run_case("a row's ]s lists the chapters of the video, and a pick seeks the video to it", async () => {
    const id = "p29_row_chapters";
    await open_page("media_mode", id, { new_tab: true });
    const mark = events.length;
    await press_keys("a", "a");
    await shown(mark, id);
    await panel_up(`the media panel of ${id}`);
    await add_chapter_rows(id);
    await press_keys("]", "s");
    const listed = await wait_cmdline((line) => line.open && line.focused && line.value === "chapter " && line.rows === 3, "the line to list the three chapters");
    expect(listed.row_texts[1].includes("Middle part") && listed.row_texts[1].includes("0:12"), `the chapter rows are ${JSON.stringify(listed.row_texts)}`);
    await press_keys("clo");
    await wait_cmdline((line) => line.value === "chapter clo" && line.rows === 1, "the typed text to narrow the list to one chapter");
    await press_keys("-k", "Return");
    await wait_cmdline((line) => !line.open, "the line to close after the pick");
    await poll_until("the video to sit at the chapter start", async () => Math.abs((await in_active_tab('document.getElementById("big").currentTime')) - 20) < 1);
    await j_is_media(id, 0.95);
  });

  await run_case("a row's ]s on a video with no chapters lists a dim row that says so", async () => {
    const id = "p29_row_no_chapters";
    await open_media_page(id);
    await press_keys("]", "s");
    const listed = await wait_cmdline((line) => line.open && line.value === "chapter " && line.rows === 1, "the line to list the one row");
    expect(listed.row_texts[0].includes("no chapters"), `the row is ${JSON.stringify(listed.row_texts)}`);
    await close_cmdline();
  });

  await run_case("a row's / leaves fullscreen first when the player is in it, then the field takes the focus", async () => {
    const id = "p29_row_slash_full";
    await open_media_page(id);
    await watch_player(id);
    const mark = events.length;
    await press_keys("F");
    await wait_event(mark, (event) => event.page_id === id && event.type === "media_fullscreen" && event.element === "player", "fullscreen to start");
    await press_keys("/");
    await wait_event(mark, (event) => event.page_id === id && event.type === "media_fullscreen" && event.element === "", "fullscreen to end");
    await poll_until("the field to take the focus after the fullscreen ended", typing_has_focus);
    expect((await player_keys()) === "/,", `the player got ${await player_keys()}`);
  });

  await run_case("a row's / in a window with no fullscreen sends the key and starts no fullscreen", async () => {
    const id = "p29_row_slash_window";
    await open_media_page(id);
    await watch_player(id);
    const mark = events.length;
    await press_keys("/");
    await poll_until("the field to take the focus", typing_has_focus);
    await expect_absent(mark, id, (event) => event.type === "media_fullscreen", "the search key started a fullscreen");
  });

  await run_case("a row's / leaves a fullscreen of the whole page, and the field takes the focus", async () => {
    const id = "p29_row_slash_html";
    await open_media_page(id);
    await watch_player(id);
    const mark = events.length;
    // A script call has no key press to spend, so the page asks for fullscreen on Y, as its own key does.
    await in_active_tab('addEventListener("keydown", (event) => { if (event.key === "Y") document.documentElement.requestFullscreen(); }); 0');
    await press_keys("Y");
    await poll_until("the page to be fullscreen", async () => await in_active_tab("document.fullscreenElement === document.documentElement"));
    await press_keys("/");
    await wait_event(mark, (event) => event.page_id === id && event.type === "media_fullscreen" && event.element === "", "fullscreen to end");
    await poll_until("the field to take the focus", typing_has_focus);
  });

  // YouTube keeps its class on the player for a while after the exit. The guard reads the document, so a key right after the exit must not enter fullscreen again.
  await run_case("a/ right after fullscreen ended sends the key and starts no fullscreen, though the page still marks the player", async () => {
    const id = "p29_row_slash_late";
    await open_media_page(id);
    await watch_player(id);
    await in_active_tab(`(() => {
      const player = document.getElementById("player");
      document.addEventListener("fullscreenchange", () => {
        if (document.fullscreenElement) player.classList.add("ytp-fullscreen");
        else setTimeout(() => player.classList.remove("ytp-fullscreen"), 3000);
      });
      return 0;
    })()`);
    let mark = events.length;
    await press_keys("F");
    await wait_event(mark, (event) => event.page_id === id && event.type === "media_fullscreen" && event.element === "player", "fullscreen to start");
    mark = events.length;
    await press_keys("F");
    await wait_event(mark, (event) => event.page_id === id && event.type === "media_fullscreen" && event.element === "", "fullscreen to end");
    await normal(mark, id);
    mark = events.length;
    await press_keys("a", "/");
    await poll_until("the field to take the focus", typing_has_focus);
    await expect_absent(mark, id, (event) => event.type === "media_fullscreen", "a/ started a fullscreen");
  });
}
